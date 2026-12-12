// Дымовая проверка нового API на боевом auraide.xyz двумя временными аккаунтами.
// Аккаунты/команда удаляются после проверки отдельной командой на VPS.
const B = process.env.ZT_BACKEND ?? 'https://auraide.xyz';
const stamp = Date.now().toString(36);
const results = [];
const check = (n, ok, x = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`);
};
const call = async (method, path, { auth, body, form } = {}) => {
  const headers = {};
  if (auth) headers.authorization = `Bearer ${auth}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const r = await fetch(B + path, { method, headers, body: payload });
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { s: r.status, j };
};
const user = async (tag) => {
  const email = `smoke-${tag}-${stamp}@example.invalid`;
  await call('POST', '/v1/auth/register', { body: { email, password: 'smoke-test-password', displayName: `Smoke ${tag}` } });
  const l = await call('POST', '/v1/auth/login', { body: { email, password: 'smoke-test-password' } });
  return { email, token: l.j.accessToken };
};

const a = await user('a');
const b = await user('b');
check('регистрация и вход', Boolean(a.token && b.token));
const prof = await call('PATCH', '/v1/me', { auth: a.token, body: { displayName: 'Smoke A', bio: 'проверка', avatarColor: '#22c55e', status: 'busy' } });
check('PATCH /v1/me', prof.s === 200 && prof.j.avatarColor === '#22c55e', String(prof.s));
const team = await call('POST', '/v1/teams', { auth: a.token, body: { name: `smoke-${stamp}` } });
const T = team.j.id;
check('команда', team.s === 201);
const ren = await call('PATCH', `/v1/teams/${T}`, { auth: a.token, body: { name: `smoke-renamed-${stamp}` } });
check('переименование команды', ren.s === 200, String(ren.s));
const inv = await call('POST', `/v1/teams/${T}/invites`, { auth: a.token, body: { role: 'dev' } });
const acc = await call('POST', '/v1/invites/accept', { auth: b.token, body: { code: inv.j.code } });
check('приглашение + вступление', acc.s === 200);
const task = await call('POST', `/v1/teams/${T}/tasks`, { auth: a.token, body: { title: 'smoke', priority: 'urgent', labels: ['smoke'], dueAt: '2026-12-01T00:00:00.000Z' } });
check('задача с приоритетом и метками', task.s === 201 && task.j.priority === 'urgent' && task.j.labels?.[0] === 'smoke');
const clr = await call('PATCH', `/v1/teams/${T}/tasks/${task.j.id}`, { auth: a.token, body: { dueAt: null, status: 'doing' } });
check('сброс дедлайна', clr.s === 200 && clr.j.due_at === null);
const board = await call('GET', `/v1/teams/${T}/board`, { auth: b.token });
const bId = board.j.members.find((m) => m.displayName === 'Smoke b')?.id;
check('доска с новыми полями участников', board.s === 200 && 'avatarColor' in board.j.members[0] && 'dailyQuota' in board.j.members[0]);
const q = await call('PUT', `/v1/teams/${T}/members/${bId}/quota`, { auth: a.token, body: { dailyRequests: 25 } });
check('квота участника', q.s === 200 && q.j.dailyRequests === 25, String(q.s));
const key = await call('POST', `/v1/teams/${T}/keys`, { auth: a.token, body: { provider: 'openai', value: 'sk-smoke-0000000000000000', models: ['gpt-x'], dailyLimit: 10, label: 'smoke' } });
const keys = await call('GET', `/v1/teams/${T}/keys`, { auth: b.token });
check('ключ с моделями и лимитом', key.s === 201 && keys.j[0]?.dailyLimit === 10 && keys.j[0]?.models?.[0] === 'gpt-x');
const tok = await call('POST', `/v1/teams/${T}/proxy-tokens`, { auth: b.token, body: { provider: 'openai', model: '*' } });
const toks = await call('GET', `/v1/teams/${T}/proxy-tokens`, { auth: b.token });
check('прокси-токен «любая модель» и список', tok.s === 201 && toks.j.length === 1 && !JSON.stringify(toks.j).includes('aura_pt_'));
const denied = await call('POST', `/v1/teams/${T}/proxy/openai/v1/chat/completions`, { auth: tok.j.token, body: { model: 'other-model', messages: [] } });
check('прокси отклоняет модель вне списка ключа', denied.s === 403, String(denied.s));
const fd = new FormData();
fd.append('file', new Blob(['смоук-файл']), 'отчёт.txt');
const up = await call('POST', `/v1/teams/${T}/files?recipientId=${bId}&note=smoke`, { auth: a.token, form: fd });
const files = await call('GET', `/v1/teams/${T}/files`, { auth: b.token });
check('передача файла адресату', up.s === 201 && files.j.some((f) => f.name === 'отчёт.txt'));
const dl = await fetch(`${B}/v1/teams/${T}/files/${up.j.id}`, { headers: { authorization: `Bearer ${b.token}` } });
check('скачивание файла', dl.status === 200 && (await dl.text()) === 'смоук-файл');
const del = await call('DELETE', `/v1/teams/${T}/files/${up.j.id}`, { auth: a.token });
check('удаление файла', del.s === 200);
const leave = await call('POST', `/v1/teams/${T}/leave`, { auth: b.token });
const ownerLeave = await call('POST', `/v1/teams/${T}/leave`, { auth: a.token });
check('выход из команды (владелец не может)', leave.s === 204 && ownerLeave.s === 400);

console.log(JSON.stringify({ team: T, emails: [a.email, b.email] }));
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
