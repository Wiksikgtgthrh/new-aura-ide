/*---------------------------------------------------------------------------------------------
 *  Aura Team v2: профиль, переименование/выход из команды, приоритет и метки задач,
 *  ограничения общих ключей (модели, дневной лимит), личная квота, прокси-токен '*'
 *  и передача файлов внутри команды.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.AURA_DATA_DIR = mkdtempSync(join(tmpdir(), 'aura-team-v2-'));
process.env.AURA_MASTER_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.AURA_JWT_SECRET = 'test-only-jwt-secret-with-at-least-32-characters';

const setup = async () => {
	const [{ createServer }, { database }, { accessToken }, { hash }] = await Promise.all([
		import('../src/server.js'), import('../src/database.js'), import('../src/security.js'), import('@node-rs/argon2')
	]);
	const app = await createServer();
	const password = await hash('long-test-password');
	const makeUser = async (id: string, displayName: string) => {
		database.prepare('INSERT INTO users(id,email,display_name,password_hash,verified_at,created_at) VALUES(?,?,?,?,?,?)')
			.run(id, `${id}@example.com`, displayName, password, 'now', '2026-01-01T00:00:00.000Z');
		return `Bearer ${await accessToken(id)}`;
	};
	const makeTeam = async (authorization: string, name: string) => (await app.inject({ method: 'POST', url: '/v1/teams', headers: { authorization }, payload: { name } })).json().id as string;
	const addMember = (userId: string, teamId: string, role: string) => database.prepare('INSERT INTO memberships(user_id,team_id,role) VALUES(?,?,?)').run(userId, teamId, role);
	return { app, database, makeUser, makeTeam, addMember };
};

test('PATCH /v1/me: валидация и профиль в ответе и в GET /v1/me', async () => {
	const { app, makeUser, makeTeam, addMember } = await setup();
	const me = await makeUser('me-user', 'Me');
	const mate = await makeUser('me-mate', 'Mate');
	const teamId = await makeTeam(me, 'Profile Team');
	addMember('me-mate', teamId, 'dev');
	const patch = (payload: unknown) => app.inject({ method: 'PATCH', url: '/v1/me', headers: { authorization: me }, payload: payload as object });

	const badName = await patch({ displayName: '   ' });
	const longName = await patch({ displayName: 'x'.repeat(61) });
	const badColor = await patch({ avatarColor: 'red' });
	const badStatus = await patch({ status: 'sleeping' });
	const longBio = await patch({ bio: 'b'.repeat(281) });
	const ok = await patch({ displayName: '  Новое имя  ', bio: 'Пишу код', avatarColor: '#A1b2C3', status: 'busy' });
	const cleared = await patch({ avatarColor: null, status: '' });
	const got = (await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: me } })).json();
	const board = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/board`, headers: { authorization: mate } })).json();
	const boardMe = board.members.find((member: { id: string }) => member.id === 'me-user');

	assert.deepEqual({
		badName: badName.statusCode, longName: longName.statusCode, badColor: badColor.statusCode, badStatus: badStatus.statusCode, longBio: longBio.statusCode,
		ok: ok.statusCode,
		okUser: ok.json(),
		cleared: { avatarColor: cleared.json().avatarColor, status: cleared.json().status, bio: cleared.json().bio },
		getUser: got.user,
		teams: got.teams,
		boardMe: { displayName: boardMe.displayName, bio: boardMe.bio, avatarColor: boardMe.avatarColor, status: boardMe.status, dailyQuota: boardMe.dailyQuota },
	}, {
		badName: 400, longName: 400, badColor: 400, badStatus: 400, longBio: 400,
		ok: 200,
		okUser: { id: 'me-user', email: 'me-user@example.com', displayName: 'Новое имя', bio: 'Пишу код', avatarColor: '#A1b2C3', status: 'busy', createdAt: '2026-01-01T00:00:00.000Z' },
		cleared: { avatarColor: null, status: '', bio: 'Пишу код' },
		getUser: { id: 'me-user', email: 'me-user@example.com', displayName: 'Новое имя', bio: 'Пишу код', avatarColor: null, status: '', createdAt: '2026-01-01T00:00:00.000Z' },
		teams: [{ id: teamId, name: 'Profile Team', role: 'owner', memberCount: 2 }],
		boardMe: { displayName: 'Новое имя', bio: 'Пишу код', avatarColor: null, status: '', dailyQuota: null },
	});
	await app.close();
});

test('команда: переименование maintainer+, выход участника, владелец выйти не может', async () => {
	const { app, database, makeUser, makeTeam, addMember } = await setup();
	const owner = await makeUser('tm-owner', 'Owner');
	const maint = await makeUser('tm-maint', 'Maint');
	const dev = await makeUser('tm-dev', 'Dev');
	const teamId = await makeTeam(owner, 'Old name');
	addMember('tm-maint', teamId, 'maintainer');
	addMember('tm-dev', teamId, 'dev');

	const devRename = await app.inject({ method: 'PATCH', url: `/v1/teams/${teamId}`, headers: { authorization: dev }, payload: { name: 'Hack' } });
	const emptyRename = await app.inject({ method: 'PATCH', url: `/v1/teams/${teamId}`, headers: { authorization: maint }, payload: { name: '  ' } });
	const longRename = await app.inject({ method: 'PATCH', url: `/v1/teams/${teamId}`, headers: { authorization: maint }, payload: { name: 'n'.repeat(81) } });
	const rename = await app.inject({ method: 'PATCH', url: `/v1/teams/${teamId}`, headers: { authorization: maint }, payload: { name: '  New name ' } });
	const ownerLeave = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/leave`, headers: { authorization: owner } });
	const devLeave = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/leave`, headers: { authorization: dev } });
	const devLeaveAgain = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/leave`, headers: { authorization: dev } });
	const devTeams = (await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: dev } })).json().teams;

	assert.deepEqual({
		devRename: devRename.statusCode, emptyRename: emptyRename.statusCode, longRename: longRename.statusCode,
		rename: rename.statusCode, renamed: rename.json(),
		audited: Boolean(database.prepare("SELECT 1 FROM audit_log WHERE action='team.rename' AND team_id=?").get(teamId)),
		ownerLeave: ownerLeave.statusCode, ownerLeaveMessage: ownerLeave.json().message,
		devLeave: devLeave.statusCode, devLeaveAgain: devLeaveAgain.statusCode, devTeams,
	}, {
		devRename: 403, emptyRename: 400, longRename: 400,
		rename: 200, renamed: { id: teamId, name: 'New name' },
		audited: true,
		ownerLeave: 400, ownerLeaveMessage: 'Owner cannot leave; transfer ownership first',
		devLeave: 204, devLeaveAgain: 403, devTeams: [],
	});
	await app.close();
});

test('задачи: priority, labels, сброс dueAt через null и пустое описание', async () => {
	const { app, makeUser, makeTeam } = await setup();
	const owner = await makeUser('task-owner', 'Owner');
	const teamId = await makeTeam(owner, 'Tasks');
	const url = `/v1/teams/${teamId}/tasks`;

	const badPriority = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'T', priority: 'asap' } });
	const tooManyLabels = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'T', labels: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] } });
	const longLabel = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'T', labels: ['x'.repeat(25)] } });
	const emptyLabel = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'T', labels: ['  '] } });
	const plain = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'Plain' } });
	const created = await app.inject({ method: 'POST', url, headers: { authorization: owner }, payload: { title: 'Rich', description: 'desc', priority: 'high', labels: [' ui ', 'bug'], dueAt: '2026-12-01T00:00:00.000Z' } });
	const taskId = created.json().id as string;
	const badPatch = await app.inject({ method: 'PATCH', url: `${url}/${taskId}`, headers: { authorization: owner }, payload: { labels: 'ui' } });
	const kept = await app.inject({ method: 'PATCH', url: `${url}/${taskId}`, headers: { authorization: owner }, payload: { title: 'Rich 2' } });
	const patched = await app.inject({ method: 'PATCH', url: `${url}/${taskId}`, headers: { authorization: owner }, payload: { priority: 'urgent', labels: ['release'], dueAt: null, description: '' } });
	const board = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/board`, headers: { authorization: owner } })).json();
	const onBoard = board.tasks.find((task: { id: string }) => task.id === taskId);
	const c = created.json();
	const p = patched.json();

	assert.deepEqual({
		badPriority: badPriority.statusCode, tooManyLabels: tooManyLabels.statusCode, longLabel: longLabel.statusCode, emptyLabel: emptyLabel.statusCode,
		plainDefaults: { priority: plain.json().priority, labels: plain.json().labels },
		created: { status: created.statusCode, priority: c.priority, labels: c.labels, snakeDue: c.due_at, snakeTeam: c.team_id, createdBy: c.createdBy, hasCamel: typeof c.createdAt === 'string' && typeof c.updatedAt === 'string' },
		badPatch: badPatch.statusCode,
		kept: { due: kept.json().due_at, priority: kept.json().priority, labels: kept.json().labels },
		patched: { status: patched.statusCode, priority: p.priority, labels: p.labels, due: p.due_at, description: p.description, title: p.title },
		board: { priority: onBoard.priority, labels: onBoard.labels, dueAt: onBoard.dueAt, description: onBoard.description, createdBy: onBoard.createdBy, hasDates: Boolean(onBoard.createdAt && onBoard.updatedAt), assigneeName: onBoard.assigneeName },
	}, {
		badPriority: 400, tooManyLabels: 400, longLabel: 400, emptyLabel: 400,
		plainDefaults: { priority: 'normal', labels: [] },
		created: { status: 201, priority: 'high', labels: ['ui', 'bug'], snakeDue: '2026-12-01T00:00:00.000Z', snakeTeam: teamId, createdBy: 'task-owner', hasCamel: true },
		badPatch: 400,
		kept: { due: '2026-12-01T00:00:00.000Z', priority: 'high', labels: ['ui', 'bug'] },
		patched: { status: 200, priority: 'urgent', labels: ['release'], due: null, description: '', title: 'Rich 2' },
		board: { priority: 'urgent', labels: ['release'], dueAt: null, description: '', createdBy: 'task-owner', hasDates: true, assigneeName: 'Owner' },
	});
	await app.close();
});

test('общие ключи: модели и дневной лимит, выбор ключа в прокси, квота участника, токен "*"', async () => {
	const seen: Array<{ auth: string; url: string; model?: string }> = [];
	const upstream = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
		let raw = '';
		req.on('data', chunk => { raw += chunk; });
		req.on('end', () => {
			let model: string | undefined;
			try { model = raw ? JSON.parse(raw).model : undefined; } catch { model = undefined; }
			seen.push({ auth: String(req.headers.authorization ?? ''), url: String(req.url), model });
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, auth: req.headers.authorization }));
		});
	});
	await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
	const baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
	const { app, makeUser, makeTeam, addMember } = await setup();
	const owner = await makeUser('key-owner', 'Owner');
	const dev = await makeUser('key-dev', 'Dev');
	const teamId = await makeTeam(owner, 'Keys');
	addMember('key-dev', teamId, 'dev');
	const keys = `/v1/teams/${teamId}/keys`;
	const chat = `/v1/teams/${teamId}/proxy/openai/v1/chat/completions`;

	const badModels = await app.inject({ method: 'POST', url: keys, headers: { authorization: owner }, payload: { provider: 'openai', value: 'sk-bad', models: 'gpt' } });
	const badLimit = await app.inject({ method: 'POST', url: keys, headers: { authorization: owner }, payload: { provider: 'openai', value: 'sk-bad', dailyLimit: 0 } });
	const keyA = await app.inject({ method: 'POST', url: keys, headers: { authorization: owner }, payload: { provider: 'openai', value: 'sk-key-a-value', label: 'A', priority: 1, baseUrl, models: ['model-a'], dailyLimit: 1 } });
	const keyB = await app.inject({ method: 'POST', url: keys, headers: { authorization: owner }, payload: { provider: 'openai', value: 'sk-key-b-value', label: 'B', priority: 2, baseUrl, models: ['model-b', 'model-b'] } });
	const keyAId = keyA.json().id as string;
	const keyBId = keyB.json().id as string;

	const firstA = await app.inject({ method: 'POST', url: chat, headers: { authorization: owner }, payload: { model: 'model-a', messages: [] } });
	const secondA = await app.inject({ method: 'POST', url: chat, headers: { authorization: owner }, payload: { model: 'model-a', messages: [] } });
	const toB = await app.inject({ method: 'POST', url: chat, headers: { authorization: owner }, payload: { model: 'model-b', messages: [] } });
	const unknownModel = await app.inject({ method: 'POST', url: chat, headers: { authorization: owner }, payload: { model: 'model-c', messages: [] } });
	// GET не смотрит на модель, но лимит ключа A уже исчерпан — уходит через B.
	const models = await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/proxy/openai/v1/models`, headers: { authorization: owner } });

	const anyToken = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/proxy-tokens`, headers: { authorization: owner }, payload: { provider: 'openai', model: '*' } });
	const emptyToken = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/proxy-tokens`, headers: { authorization: dev }, payload: { provider: 'openai' } });
	const viaAnyToken = await app.inject({ method: 'POST', url: chat, headers: { authorization: `Bearer ${anyToken.json().token}` }, payload: { model: 'model-b', messages: [] } });

	const listedOwner = (await app.inject({ method: 'GET', url: keys, headers: { authorization: owner } })).json() as Array<{ id: string; models: string[]; dailyLimit: number | null; usedToday: number; usedTodayTotal: number }>;
	const patchKey = await app.inject({ method: 'PATCH', url: `${keys}/${keyAId}`, headers: { authorization: owner }, payload: { models: [], dailyLimit: null } });
	const badPatchKey = await app.inject({ method: 'PATCH', url: `${keys}/${keyAId}`, headers: { authorization: owner }, payload: { dailyLimit: 1.5 } });

	// Личная квота dev: 1 запрос в день, второй — 429 от общего счётчика участника.
	const devQuotaDenied = await app.inject({ method: 'PUT', url: `/v1/teams/${teamId}/members/key-owner/quota`, headers: { authorization: dev }, payload: { dailyRequests: 5 } });
	const badQuota = await app.inject({ method: 'PUT', url: `/v1/teams/${teamId}/members/key-dev/quota`, headers: { authorization: owner }, payload: { dailyRequests: -1 } });
	const quota = await app.inject({ method: 'PUT', url: `/v1/teams/${teamId}/members/key-dev/quota`, headers: { authorization: owner }, payload: { dailyRequests: 1 } });
	const boardQuota = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/board`, headers: { authorization: owner } })).json().members.find((member: { id: string }) => member.id === 'key-dev').dailyQuota;
	const devFirst = await app.inject({ method: 'POST', url: chat, headers: { authorization: dev }, payload: { model: 'model-b', messages: [] } });
	const devSecond = await app.inject({ method: 'POST', url: chat, headers: { authorization: dev }, payload: { model: 'model-b', messages: [] } });
	const quotaCleared = await app.inject({ method: 'PUT', url: `/v1/teams/${teamId}/members/key-dev/quota`, headers: { authorization: owner }, payload: { dailyRequests: null } });
	const devAfterClear = await app.inject({ method: 'POST', url: chat, headers: { authorization: dev }, payload: { model: 'model-b', messages: [] } });
	const listedDev = (await app.inject({ method: 'GET', url: keys, headers: { authorization: dev } })).json() as Array<{ id: string; usedToday: number; usedTodayTotal: number }>;

	const tokensOwner = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/proxy-tokens`, headers: { authorization: owner } }));
	const tokensDev = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/proxy-tokens`, headers: { authorization: dev } })).json() as Array<{ userId: string; model: string }>;
	const usageDev = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/usage`, headers: { authorization: dev } }));
	const usageOwner = (await app.inject({ method: 'GET', url: `/v1/teams/${teamId}/usage`, headers: { authorization: owner } })).json();
	upstream.close();
	await app.close();

	const byId = (rows: Array<{ id: string }>, keyId: string) => rows.find(row => row.id === keyId) as Record<string, unknown>;
	const a = byId(listedOwner, keyAId);
	const b = byId(listedOwner, keyBId);
	assert.deepEqual({
		badModels: badModels.statusCode, badLimit: badLimit.statusCode,
		keyA: { status: keyA.statusCode, models: keyA.json().models, dailyLimit: keyA.json().dailyLimit },
		keyBModelsDeduped: keyB.json().models,
		firstA: [firstA.statusCode, firstA.json().auth],
		secondA: [secondA.statusCode, secondA.json().message],
		toB: [toB.statusCode, toB.json().auth],
		unknownModel: [unknownModel.statusCode, unknownModel.json().message],
		models: [models.statusCode, models.json().auth],
		anyToken: anyToken.statusCode, emptyToken: emptyToken.statusCode,
		viaAnyToken: [viaAnyToken.statusCode, viaAnyToken.json().auth],
		listA: { models: a.models, dailyLimit: a.dailyLimit, usedToday: a.usedToday, usedTodayTotal: a.usedTodayTotal },
		listB: { models: b.models, dailyLimit: b.dailyLimit, usedToday: b.usedToday, usedTodayTotal: b.usedTodayTotal },
		patchKey: patchKey.statusCode, badPatchKey: badPatchKey.statusCode,
		devQuotaDenied: devQuotaDenied.statusCode, badQuota: badQuota.statusCode,
		quota: quota.json(), boardQuota,
		devFirst: devFirst.statusCode, devSecond: devSecond.statusCode,
		quotaCleared: quotaCleared.json(), devAfterClear: devAfterClear.statusCode,
		// После PATCH ключ A снят с ограничений и по приоритету 1 забирает запросы dev.
		devListA: { usedToday: byId(listedDev, keyAId).usedToday, usedTodayTotal: byId(listedDev, keyAId).usedTodayTotal },
		devListB: { usedToday: byId(listedDev, keyBId).usedToday, usedTodayTotal: byId(listedDev, keyBId).usedTodayTotal },
		tokensOwnerCount: tokensOwner.json().length,
		tokensLeakSecret: tokensOwner.body.includes(anyToken.json().token),
		tokensDev: tokensDev.map(row => [row.userId, row.model]),
		usageDev: { status: usageDev.statusCode, perUser: usageDev.json().perUser.map((row: { userId: string }) => row.userId) },
		usageOwnerUsers: usageOwner.perUser.map((row: { userId: string }) => row.userId).sort(),
		upstreamUrls: [...new Set(seen.map(entry => entry.url))].sort(),
	}, {
		badModels: 400, badLimit: 400,
		keyA: { status: 201, models: ['model-a'], dailyLimit: 1 },
		keyBModelsDeduped: ['model-b'],
		firstA: [200, 'Bearer sk-key-a-value'],
		secondA: [429, 'Daily limit for this key is reached'],
		toB: [200, 'Bearer sk-key-b-value'],
		unknownModel: [403, 'Model is not allowed by team keys'],
		models: [200, 'Bearer sk-key-b-value'],
		anyToken: 201, emptyToken: 201,
		viaAnyToken: [200, 'Bearer sk-key-b-value'],
		listA: { models: ['model-a'], dailyLimit: 1, usedToday: 1, usedTodayTotal: 1 },
		listB: { models: ['model-b'], dailyLimit: null, usedToday: 3, usedTodayTotal: 3 },
		patchKey: 200, badPatchKey: 400,
		devQuotaDenied: 403, badQuota: 400,
		quota: { ok: true, dailyRequests: 1 }, boardQuota: 1,
		devFirst: 200, devSecond: 429,
		quotaCleared: { ok: true, dailyRequests: null }, devAfterClear: 200,
		devListA: { usedToday: 2, usedTodayTotal: 3 },
		devListB: { usedToday: 0, usedTodayTotal: 3 },
		tokensOwnerCount: 2,
		tokensLeakSecret: false,
		tokensDev: [['key-dev', '*']],
		usageDev: { status: 200, perUser: ['key-dev'] },
		usageOwnerUsers: ['key-dev', 'key-owner'],
		upstreamUrls: ['/v1/chat/completions', '/v1/models'],
	});
});

function multipart(filename: string, content: Buffer, contentType = 'text/plain') {
	const boundary = `----aura-test-${Date.now()}`;
	const payload = Buffer.concat([
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8'),
		content,
		Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
	]);
	return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

test('файлы: загрузка любого типа, видимость адресных, скачивание и удаление', async () => {
	const { app, makeUser, makeTeam, addMember } = await setup();
	const owner = await makeUser('file-owner', 'Owner');
	const alice = await makeUser('file-alice', 'Alice');
	const bob = await makeUser('file-bob', 'Bob');
	const viewer = await makeUser('file-viewer', 'Viewer');
	await makeUser('file-outsider', 'Outsider');
	const teamId = await makeTeam(owner, 'Files');
	addMember('file-alice', teamId, 'dev');
	addMember('file-bob', teamId, 'dev');
	addMember('file-viewer', teamId, 'viewer');
	const url = `/v1/teams/${teamId}/files`;
	const upload = (authorization: string, query: string, name: string, body: string, type?: string) => {
		const form = multipart(name, Buffer.from(body, 'utf8'), type);
		return app.inject({ method: 'POST', url: `${url}${query}`, headers: { authorization, ...form.headers }, payload: form.payload });
	};

	const publicFile = await upload(owner, '?note=' + encodeURIComponent('для всех'), 'отчёт.pdf', 'PDF-CONTENT', 'application/pdf');
	await new Promise(resolve => setTimeout(resolve, 5));
	const privateFile = await upload(alice, '?recipientId=file-bob&note=secret', 'notes.txt', 'hello bob');
	const outsiderTarget = await upload(alice, '?recipientId=file-outsider', 'x.txt', 'x');
	const viewerUpload = await upload(viewer, '', 'v.txt', 'v');
	const publicId = publicFile.json().id as string;
	const privateId = privateFile.json().id as string;

	const list = async (authorization: string) => (await app.inject({ method: 'GET', url, headers: { authorization } })).json() as Array<{ id: string; name: string; bytes: number; mime: string; note: string; createdBy: { id: string; name: string }; recipient: { id: string; name: string } | null }>;
	const ownerList = await list(owner);
	const aliceList = await list(alice);
	const bobList = await list(bob);
	const viewerList = await list(viewer);

	const bobDownload = await app.inject({ method: 'GET', url: `${url}/${privateId}`, headers: { authorization: bob } });
	const ownerDownloadPrivate = await app.inject({ method: 'GET', url: `${url}/${privateId}`, headers: { authorization: owner } });
	const viewerDownloadPublic = await app.inject({ method: 'GET', url: `${url}/${publicId}`, headers: { authorization: viewer } });

	const bobDeletesPublic = await app.inject({ method: 'DELETE', url: `${url}/${publicId}`, headers: { authorization: bob } });
	const aliceDeletesOwn = await app.inject({ method: 'DELETE', url: `${url}/${privateId}`, headers: { authorization: alice } });
	const ownerDeletesPublic = await app.inject({ method: 'DELETE', url: `${url}/${publicId}`, headers: { authorization: owner } });
	const filesLeft = readdirSync(join(process.env.AURA_DATA_DIR!, 'files'));
	const afterDelete = await list(owner);
	await app.close();

	assert.deepEqual({
		publicFile: { status: publicFile.statusCode, name: publicFile.json().name, bytes: publicFile.json().bytes, hasExpiry: typeof publicFile.json().expiresAt === 'string' },
		privateFile: privateFile.statusCode,
		outsiderTarget: outsiderTarget.statusCode,
		viewerUpload: viewerUpload.statusCode,
		ownerSees: ownerList.map(file => file.id),
		aliceSees: aliceList.map(file => file.id),
		bobSees: bobList.map(file => file.id),
		viewerSees: viewerList.map(file => file.id),
		privateEntry: (({ createdAt: _c, expiresAt: _e, ...rest }) => rest)(bobList.find(file => file.id === privateId) as unknown as Record<string, unknown>),
		publicEntry: { mime: ownerList.find(file => file.id === publicId)?.mime, note: ownerList.find(file => file.id === publicId)?.note, recipient: ownerList.find(file => file.id === publicId)?.recipient },
		bobDownload: { status: bobDownload.statusCode, body: bobDownload.body, disposition: bobDownload.headers['content-disposition'] },
		ownerDownloadPrivate: ownerDownloadPrivate.statusCode,
		viewerDownloadPublic: { status: viewerDownloadPublic.statusCode, body: viewerDownloadPublic.body, type: viewerDownloadPublic.headers['content-type'], disposition: viewerDownloadPublic.headers['content-disposition'] },
		bobDeletesPublic: bobDeletesPublic.statusCode,
		aliceDeletesOwn: aliceDeletesOwn.json(),
		ownerDeletesPublic: ownerDeletesPublic.json(),
		filesLeft,
		afterDelete,
		privateGoneFromDisk: !existsSync(join(process.env.AURA_DATA_DIR!, 'files', `${privateId}__notes.txt`)),
	}, {
		publicFile: { status: 201, name: 'отчёт.pdf', bytes: 11, hasExpiry: true },
		privateFile: 201,
		outsiderTarget: 400,
		viewerUpload: 403,
		ownerSees: [publicId],
		aliceSees: [privateId, publicId],
		bobSees: [privateId, publicId],
		viewerSees: [publicId],
		privateEntry: {
			id: privateId, name: 'notes.txt', bytes: 9, mime: 'text/plain', note: 'secret',
			createdBy: { id: 'file-alice', name: 'Alice' }, recipient: { id: 'file-bob', name: 'Bob' }
		},
		publicEntry: { mime: 'application/pdf', note: 'для всех', recipient: null },
		bobDownload: { status: 200, body: 'hello bob', disposition: `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt` },
		ownerDownloadPrivate: 404,
		viewerDownloadPublic: { status: 200, body: 'PDF-CONTENT', type: 'application/pdf', disposition: `attachment; filename="_____.pdf"; filename*=UTF-8''${encodeURIComponent('отчёт.pdf')}` },
		bobDeletesPublic: 403,
		aliceDeletesOwn: { ok: true },
		ownerDeletesPublic: { ok: true },
		filesLeft: [],
		afterDelete: [],
		privateGoneFromDisk: true,
	});
});

test('cleanupFiles удаляет просроченные файлы с диска и из базы', async () => {
	const { app, database, makeUser, makeTeam } = await setup();
	const { cleanupFiles } = await import('../src/routes/files.js');
	const owner = await makeUser('clean-owner', 'Owner');
	const teamId = await makeTeam(owner, 'Cleanup');
	const form = multipart('old.bin', Buffer.from([0, 1, 2, 3]), 'application/octet-stream');
	const uploaded = await app.inject({ method: 'POST', url: `/v1/teams/${teamId}/files`, headers: { authorization: owner, ...form.headers }, payload: form.payload });
	const fileId = uploaded.json().id as string;
	const path = (database.prepare('SELECT path FROM team_files WHERE id=?').get(fileId) as { path: string }).path;
	const existedBefore = existsSync(path);
	database.prepare('UPDATE team_files SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', fileId);
	const removed = cleanupFiles();
	await app.close();
	assert.deepEqual({ uploaded: uploaded.statusCode, existedBefore, removed, onDisk: existsSync(path), inDb: Boolean(database.prepare('SELECT 1 FROM team_files WHERE id=?').get(fileId)) },
		{ uploaded: 201, existedBefore: true, removed: 1, onDisk: false, inDb: false });
});
