/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { FastifyInstance } from 'fastify';
import { createReadStream, createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { mapAccessError, requireRole, userId } from '../access.js';
import { config } from '../config.js';
import { audit, database } from '../database.js';
import { id } from '../security.js';
import { broadcast } from '../realtime.js';
import { asciiFallbackName } from './archives.js';

interface TeamFileRow { id: string; name: string; path: string; bytes: number; mime: string; created_by: string; recipient_id: string | null }

// Видимость файла: общий (без получателя) — всей команде; адресный — только отправителю и получателю.
const VISIBLE = '(f.recipient_id IS NULL OR f.recipient_id = @user OR f.created_by = @user)';

export async function fileRoutes(app: FastifyInstance): Promise<void> {
	app.get<{ Params: { teamId: string } }>('/v1/teams/:teamId/files', async request => {
		const user = await userId(request);
		try { requireRole(user, request.params.teamId, 'viewer'); } catch (error) { mapAccessError(error); }
		const rows = database.prepare(`
			SELECT f.id, f.name, f.bytes, f.mime, f.note, f.created_at AS createdAt, f.expires_at AS expiresAt,
				f.created_by AS createdById, cu.display_name AS createdByName,
				f.recipient_id AS recipientId, ru.display_name AS recipientName
			FROM team_files f
			LEFT JOIN users cu ON cu.id = f.created_by
			LEFT JOIN users ru ON ru.id = f.recipient_id
			WHERE f.team_id = @team AND f.expires_at > @now AND ${VISIBLE}
			ORDER BY f.created_at DESC, f.rowid DESC
		`).all({ team: request.params.teamId, now: new Date().toISOString(), user }) as Array<{ id: string; name: string; bytes: number; mime: string; note: string; createdAt: string; expiresAt: string; createdById: string; createdByName: string | null; recipientId: string | null; recipientName: string | null }>;
		return rows.map(row => ({
			id: row.id, name: row.name, bytes: row.bytes, mime: row.mime, note: row.note, createdAt: row.createdAt, expiresAt: row.expiresAt,
			createdBy: { id: row.createdById, name: row.createdByName ?? '' },
			recipient: row.recipientId ? { id: row.recipientId, name: row.recipientName ?? '' } : null
		}));
	});

	app.post<{ Params: { teamId: string }; Querystring: { recipientId?: string; note?: string } }>('/v1/teams/:teamId/files', async (request, reply) => {
		const user = await userId(request);
		try { requireRole(user, request.params.teamId, 'dev'); } catch (error) { mapAccessError(error); }
		const recipientId = request.query.recipientId?.trim() || null;
		// Получателя проверяем до чтения тела: файл не должен лечь на диск ради отказа.
		if (recipientId && !database.prepare('SELECT 1 FROM memberships WHERE user_id=? AND team_id=?').get(recipientId, request.params.teamId)) {
			return reply.badRequest('Recipient must belong to this team');
		}
		const note = (request.query.note ?? '').trim().slice(0, 500);
		const part = await request.file({ limits: { fileSize: config.archiveMaxBytes, files: 1 } });
		if (!part || !part.filename) { return reply.badRequest('A file with a name is required'); }
		const name = part.filename.replace(/[\\/]/g, '_').trim().slice(0, 200) || 'file';
		const safeName = name.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'file';
		const mime = part.mimetype?.slice(0, 120) || 'application/octet-stream';
		const fileId = id();
		const directory = join(config.dataDir, 'files');
		mkdirSync(directory, { recursive: true });
		const path = join(directory, `${fileId}__${safeName}`);
		try {
			await pipeline(part.file, createWriteStream(path, { flags: 'wx' }));
			if (part.file.truncated) { throw Object.assign(new Error('File exceeds the configured size limit'), { statusCode: 413 }); }
			const bytes = part.file.bytesRead;
			const now = new Date().toISOString();
			const expiresAt = new Date(Date.now() + config.archiveTtlDays * 24 * 60 * 60_000).toISOString();
			database.transaction(() => {
				database.prepare('INSERT INTO team_files(id,team_id,name,path,bytes,mime,note,recipient_id,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
					.run(fileId, request.params.teamId, name, path, bytes, mime, note, recipientId, user, now, expiresAt);
				audit(user, 'file.upload', request.params.teamId, 'file', fileId, { name, bytes, recipientId });
			})();
			broadcast(request.params.teamId, 'file.changed');
			return reply.code(201).send({ id: fileId, name, bytes, expiresAt });
		} catch (error) {
			rmSync(path, { force: true });
			throw error;
		}
	});

	app.get<{ Params: { teamId: string; fileId: string } }>('/v1/teams/:teamId/files/:fileId', async (request, reply) => {
		const user = await userId(request);
		try { requireRole(user, request.params.teamId, 'viewer'); } catch (error) { mapAccessError(error); }
		const row = database.prepare(`SELECT f.id, f.name, f.path, f.bytes, f.mime, f.created_by, f.recipient_id FROM team_files f
			WHERE f.id = @id AND f.team_id = @team AND f.expires_at > @now AND ${VISIBLE}`).get({ id: request.params.fileId, team: request.params.teamId, now: new Date().toISOString(), user }) as TeamFileRow | undefined;
		// Чужой адресный файл — тот же 404, что и несуществующий: его наличие не раскрываем.
		if (!row) { return reply.notFound(); }
		return reply
			.header('content-disposition', `attachment; filename="${asciiFallbackName(row.name)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`)
			.header('content-length', String(row.bytes))
			.type(row.mime || 'application/octet-stream')
			.send(createReadStream(row.path));
	});

	// Удаление: отправитель или maintainer+.
	app.delete<{ Params: { teamId: string; fileId: string } }>('/v1/teams/:teamId/files/:fileId', async (request, reply) => {
		const user = await userId(request);
		try { requireRole(user, request.params.teamId, 'viewer'); } catch (error) { mapAccessError(error); }
		const row = database.prepare('SELECT id, path, created_by, recipient_id FROM team_files WHERE id=? AND team_id=?').get(request.params.fileId, request.params.teamId) as Pick<TeamFileRow, 'id' | 'path' | 'created_by' | 'recipient_id'> | undefined;
		if (!row) { return reply.notFound(); }
		if (row.created_by !== user) {
			try { requireRole(user, request.params.teamId, 'maintainer'); } catch (error) { mapAccessError(error); }
		}
		rmSync(row.path, { force: true });
		database.prepare('DELETE FROM team_files WHERE id=?').run(row.id);
		audit(user, 'file.delete', request.params.teamId, 'file', row.id);
		broadcast(request.params.teamId, 'file.changed');
		return { ok: true };
	});
}

export function cleanupFiles(): number {
	const rows = database.prepare('SELECT id,path FROM team_files WHERE expires_at<=?').all(new Date().toISOString()) as { id: string; path: string }[];
	const remove = database.prepare('DELETE FROM team_files WHERE id=?');
	database.transaction(() => rows.forEach(row => { rmSync(row.path, { force: true }); remove.run(row.id); }))();
	return rows.length;
}
