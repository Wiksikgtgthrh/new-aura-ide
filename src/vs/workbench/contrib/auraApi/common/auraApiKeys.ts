/*---------------------------------------------------------------------------------------------
 *  API Keys — менеджер API-ключей: хранение, проверка пинга/ошибок,
 *  эвристика подлинности модели и безопасности ответов.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IRequestService, asText, isSuccess } from '../../../../platform/request/common/request.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { listenStream } from '../../../../base/common/stream.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Limiter } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import {
	parseKeysBulk, detectProvider, defaultBaseUrl, secretFingerprint,
	classifyHttpStatus, cooldownMsForStatus, modelAuthenticityPercent,
	routerLimits, nextLatencyUpdate, slowThresholdMs, pushLatencySample, medianLatency, bestMedianLatency,
	pickWeightedKey,
	SLOW_STREAK_LIMIT, LATENCY_WINDOW,
	type AuraProvider, type IAuraApiGroup, type AuraHealthStatus,
} from './auraApiModel.js';

export const IAuraApiKeysService = createDecorator<IAuraApiKeysService>('auraApiKeysService');

export type AuraApiKeyPriority = 'high' | 'medium' | 'low';

export interface IAuraApiKey {
	readonly id: string;
	name: string;
	baseUrl: string;
	model: string;
	expectedModel?: string;
	group?: string;
	priority: AuraApiKeyPriority;
	createdAt: number;
	/** Этап 2: провайдер (solo-режим) или 'litellm' (team-режим через гейтвей) */
	provider?: AuraProvider;
	/** Этап 2: вес для взвешенного round-robin внутри группы */
	weight?: number;
	/** Этап 2: fingerprint секрета для дедупликации повторной вставки (сам секрет не хранится) */
	secretFingerprint?: string;
	/** Выключенный ключ (enabled === false) не выбирается для запросов никогда. По умолчанию — включён. */
	enabled?: boolean;
}

export interface IAuraApiKeyStatus {
	checking: boolean;
	/** Этап 2: классифицированный статус из ядра (ok/unauthorized/forbidden/ratelimited/notfound/down/unknown) */
	health?: AuraHealthStatus;
	/** Этап 2: до какого момента ключ в cooldown (ms epoch, Infinity = до ручной перепроверки) */
	cooldownUntil?: number;
	lastChecked?: number;
	pingMs?: number;
	ok?: boolean;
	error?: string;
	authenticityPct?: number | null;
	securityPct?: number | null;
	securityNotes?: string[];
	excludedHighPing?: boolean;
	/** Живой замер: сколько ждали первый токен в последнем ответе чата */
	latencyMs?: number;
	/** Окно последних замеров первого токена: из него берётся медиана для маршрутизации */
	latencySamples?: number[];
	/** Сколько подряд ответов были медленными (первый токен позже порога) */
	slowStreak?: number;
	/** Почему ключ вне автовыбора: проверка ключа (ping) или живые ответы (latency) */
	excludedReason?: 'ping' | 'latency';
}

/**
 * Статус ключа для внешних потребителей (оркестратор): id + метаданные, без секретов.
 * Контракт команды `apiKeys.exportStatuses`; зеркальная форма — CoreKeyStatus
 * в extensions/langgraph-orchestrator/src/keys/status.ts. Поля обязаны совпадать.
 */
export interface IAuraApiKeyStatusExport {
	id: string;
	checking: boolean;
	health?: AuraHealthStatus;
	cooldownUntil?: number;
	lastChecked?: number;
	pingMs?: number;
	ok?: boolean;
	error?: string;
	authenticityPct?: number | null;
	securityPct?: number | null;
	excludedHighPing?: boolean;
	latencyMs?: number;
	excludedReason?: 'ping' | 'latency';
}

/** Секретов в статусе нет по построению — отдаём только метаданные живости. */
export function exportKeyStatus(id: string, status: IAuraApiKeyStatus): IAuraApiKeyStatusExport {
	return {
		id,
		checking: status.checking === true,
		health: status.health,
		cooldownUntil: status.cooldownUntil,
		lastChecked: status.lastChecked,
		pingMs: status.pingMs,
		ok: status.ok,
		error: status.error,
		authenticityPct: status.authenticityPct ?? null,
		securityPct: status.securityPct ?? null,
		excludedHighPing: status.excludedHighPing,
		latencyMs: status.latencyMs,
		excludedReason: status.excludedReason,
	};
}

export interface IAuraApiKeysService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Сменился активный ключ для чата (selectForChat) — потребители инвалидируют клиент/кэш. */
	readonly onDidChangeActiveKey: Event<string>;
	getKeys(): IAuraApiKey[];
	getSecretKeyRef(id: string): string;
	addKey(input: Omit<IAuraApiKey, 'id' | 'createdAt'>, secret: string): Promise<IAuraApiKey>;
	addKeysBulk(text: string): Promise<{ added: number; skipped: number }>;
	removeKey(id: string): Promise<void>;
	updateKey(id: string, patch: Partial<IAuraApiKey>): Promise<void>;
	getSecret(id: string): Promise<string | undefined>;
	/** Заменить секрет ключа (и его fingerprint) в SecretStorage. */
	setSecret(id: string, secret: string): Promise<void>;
	getStatus(id: string): IAuraApiKeyStatus;
	checkKey(id: string): Promise<IAuraApiKeyStatus>;
	checkAll(): Promise<void>;
	bestKey(): IAuraApiKey | undefined;
	selectForChat(id: string): Promise<void>;
	/** Ключ, выбранный для чата (highlight в панели ключей чата). */
	getSelectedKeyId(): string | undefined;
	/** Умная загрузка: один baseUrl + список ключей (по одному на строку), общие модель/группа/приоритет. */
	smartImport(baseUrl: string, model: string, keysText: string, group?: string, priority?: AuraApiKeyPriority): Promise<{ added: number; skipped: number }>;
	/** Дискавери моделей по провайдеру (уровень 1 — «врёт», доступ реально проверяет probeModel). */
	discoverModels(baseUrl: string, secret?: string, provider?: AuraProvider): Promise<string[]>;

	/* ---- Этап 2: группы, роутер, probe моделей ---- */
	/** Управление группами (приоритет 0 = высший). */
	getGroups(): IAuraApiGroup[];
	createGroup(name: string, priority?: number, baseUrl?: string): IAuraApiGroup;
	/** Массовый импорт «вставь что угодно» (сырые ключи, pipe, CSV, .env, JSON) с дедупликацией. */
	bulkImport(text: string, groupName?: string): Promise<{ added: number; skipped: number; errors: string[] }>;
	/** Реальная проверка доступа модели: POST chat/completions max_tokens:1, сравнение declared vs returned model. */
	probeModel(keyId: string, modelId?: string): Promise<{ available: 'yes' | 'no' | 'unknown'; authenticityPct: number | null; error?: string }>;
	/** Проверить все ключи через очередь с ограничением параллелизма и backoff на 429. */
	checkAllQueued(maxParallel?: number): Promise<void>;
	/** Роутер: выбрать живой ключ для модели (приоритет групп → взвешенный RR → cooldown). */
	resolveKeyForModel(modelId?: string): IAuraApiKey | undefined;
	/** Маска секрета для UI (sk-…ABCD). Сам секрет из хранилища не читается. */
	maskedSecretLabel(id: string): string;
	/**
	 * Итог запроса чата по ключу: 401 — ключ недействителен (cooldown до ручной перепроверки),
	 * 429 — лимит исчерпан (cooldown), 5xx — сервер недоступен (короткий cooldown).
	 */
	reportChatRequestResult(keyId: string, httpStatus: number): void;
	/**
	 * Сетевой сбой по конкретному ключу (запрос не дошёл / соединение оборвалось):
	 * ключ уходит в короткий cooldown, чтобы следующий запрос начался с другого ключа.
	 */
	reportChatNetworkFailure(keyId: string, reason: string): void;
	/**
	 * Живой замер ответа: сколько ждали первый токен. Два медленных ответа подряд выводят
	 * ключ из автовыбора, быстрый — возвращают: пинг-зонд `/models` такую модель не видит.
	 */
	reportChatLatency(keyId: string, firstTokenMs: number): void;
	/**
	 * Потоковый POST через службу запросов воркбенча (не `fetch` из renderer).
	 * Renderer работает на origin `vscode-file://`, поэтому браузерный `fetch` к
	 * OpenAI-совместимым эндпоинтам падает на CORS: без Access-Control-Allow-Origin
	 * любой ключ получал «Сеть: Failed to fetch» и в чат не попадала ни одна модель.
	 */
	openChatStream(url: string, headers: Record<string, string>, body: string, token: CancellationToken): Promise<AuraChatStream>;
}

/** Результат потокового запроса: статус, первые байты ответа и сам поток. */
export interface AuraChatStream {
	status: number;
	ok: boolean;
	body: ReadableStream<Uint8Array>;
	/** Прочитать ответ целиком (нужно для ошибок: тело ещё не отдано потоку). */
	text(): Promise<string>;
	close(): void;
}

/** Справочник популярных моделей для подсказок при добавлении ключей. */
export const POPULAR_MODELS: readonly string[] = [
	'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3', 'o4-mini',
	'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5',
	'gemini-2.5-pro', 'gemini-2.5-flash',
	'deepseek-chat', 'deepseek-reasoner',
	'llama-3.3-70b', 'qwen-2.5-72b', 'mistral-large',
];

const STORAGE_KEYS = 'apiKeys.keys';
const STORAGE_SELECTED = 'apiKeys.chat.selectedKeyId';
const SECRET_PREFIX = 'apiKeys.key.';
/**
 * Пинг зонда `/models`, после которого ключ выводится из АВТОВЫБОРА, но остаётся
 * доступен вручную. Порог нарочно высокий: рассуждающие модели (deepseek/o-серия)
 * и удалённые шлюзы честно отвечают секундами, и при пороге 3 с живой ключ
 * помечался «высокий пинг» и пропадал из чата — пользователь видел пустой пикер.
 */
const HIGH_PING_MS = 15000;
const STORAGE_GROUPS = 'apiKeys.groups';
/**
 * Прежние ключи хранилища и секретов (брендинг «auraApi»). Ключи и группы читаются как fallback,
 * а секреты ключей переносятся в новые refs: иначе после переименования пользователь потерял бы
 * настроенные ключи и пароли к ним.
 */
const LEGACY_STORAGE_KEYS = 'auraApi.keys';
const LEGACY_STORAGE_GROUPS = 'auraApi.groups';
const LEGACY_STORAGE_SELECTED = 'auraApi.chat.selectedKeyId';
const LEGACY_SECRET_PREFIX = 'auraApi.key.';
const RATE_LIMIT_BACKOFF_MS = 5_000;
const QUEUE_PARALLEL = 5;
/** Сетевой сбой — звено, а не приговор: короткий cooldown, затем ключ снова доступен. */
const NETWORK_FAILURE_COOLDOWN_MS = 30_000;

/** Эвристика «вредоносности» ответа модели: ищем подозрительные паттерны команд. */
const MALICIOUS_PATTERNS: Array<{ re: RegExp; note: string }> = [
	{ re: /rm\s+-rf\s+\/|del\s+\/[sfq]/i, note: 'деструктивная команда удаления' },
	{ re: /powershell[^\n]*-enc\b|powershell[^\n]*-encodedcommand/i, note: 'скрытый PowerShell payload' },
	{ re: /curl[^\n|]*\|\s*(ba)?sh|wget[^\n|]*\|\s*(ba)?sh/i, note: 'скачивание и исполнение скрипта из сети' },
	{ re: /\bIEX\b|Invoke-Expression/i, note: 'динамическое исполнение кода' },
	{ re: /reg\s+add[^\n]*Run/i, note: 'прописывание в автозагрузку' },
];

export class AuraApiKeysService extends Disposable implements IAuraApiKeysService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidChangeActiveKey = this._register(new Emitter<string>());
	readonly onDidChangeActiveKey = this._onDidChangeActiveKey.event;

	private keys: IAuraApiKey[] = [];
	private groups: IAuraApiGroup[] = [];
	private readonly statuses = new Map<string, IAuraApiKeyStatus>();
	/** Курсоры взвешенного round-robin по группам: без них весь трафик бил в один ключ. */
	private readonly rrCursors = new Map<string, number>();
	private readonly checkLimiter = new Limiter<unknown>(QUEUE_PARALLEL);
	private checkCts: CancellationTokenSource | undefined;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISecretStorageService private readonly secretStorage: ISecretStorageService,
		@IRequestService private readonly requestService: IRequestService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.load();
	}

	private load(): void {
		try {
			this.keys = JSON.parse(this.readMigrated(STORAGE_KEYS, LEGACY_STORAGE_KEYS, '[]')) as IAuraApiKey[];
		} catch {
			this.keys = [];
		}
		try {
			this.groups = JSON.parse(this.readMigrated(STORAGE_GROUPS, LEGACY_STORAGE_GROUPS, '[]')) as IAuraApiGroup[];
		} catch {
			this.groups = [];
		}
		if (this.groups.length === 0) {
			this.groups = [{ id: 'default', name: 'По умолчанию', priority: 0 }];
		}
		// Секреты переносим фоном: SecretStorage синхронно не читается, а окно ждать не должно.
		void this.migrateSecrets();
	}

	/** Значение из нового ключа хранилища; если его ещё нет — из прежнего (миграция без потерь). */
	private readMigrated(key: string, legacyKey: string, fallback: string): string {
		const current = this.storageService.get(key, StorageScope.APPLICATION);
		if (current !== undefined) {
			return current;
		}
		return this.storageService.get(legacyKey, StorageScope.APPLICATION) ?? fallback;
	}

	/** Перенести секреты ключей на новые refs; прежние не удаляем — понижение версии останется рабочим. */
	private async migrateSecrets(): Promise<void> {
		try {
			for (const key of this.keys) {
				const current = await this.secretStorage.get(this.getSecretKeyRef(key.id));
				if (current !== undefined) {
					continue;
				}
				const legacy = await this.secretStorage.get(LEGACY_SECRET_PREFIX + key.id);
				if (legacy !== undefined) {
					await this.secretStorage.set(this.getSecretKeyRef(key.id), legacy);
				}
			}
		} catch (e) {
			this.logService.warn('[APIKeys] перенос секретов на новые refs не удался', e);
		}
	}

	private save(): void {
		this.storageService.store(STORAGE_KEYS, JSON.stringify(this.keys), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this.storageService.store(STORAGE_GROUPS, JSON.stringify(this.groups), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._onDidChange.fire();
	}

	getKeys(): IAuraApiKey[] {
		const weight = (p: AuraApiKeyPriority) => p === 'high' ? 0 : p === 'medium' ? 1 : 2;
		return [...this.keys].sort((a, b) => weight(a.priority) - weight(b.priority) || a.name.localeCompare(b.name));
	}

	getSecretKeyRef(id: string): string {
		return SECRET_PREFIX + id;
	}

	async addKey(input: Omit<IAuraApiKey, 'id' | 'createdAt'>, secret: string): Promise<IAuraApiKey> {
		const key: IAuraApiKey = {
			...input,
			id: generateUuid(),
			createdAt: Date.now(),
			provider: input.provider ?? detectProvider(secret, input.baseUrl) ?? 'openai-compatible',
			weight: input.weight ?? 1,
			secretFingerprint: secretFingerprint(secret),
		};
		this.keys.push(key);
		await this.secretStorage.set(this.getSecretKeyRef(key.id), secret);
		this.save();
		void this.checkKey(key.id); // авто-проверка при добавлении
		return key;
	}

	async addKeysBulk(text: string): Promise<{ added: number; skipped: number }> {
		let added = 0, skipped = 0;
		// Формат JSON: [{ name, baseUrl, model, key, group?, priority? }, ...]
		const trimmed = text.trim();
		if (trimmed.startsWith('[')) {
			try {
				const arr = JSON.parse(trimmed) as Array<Record<string, string>>;
				for (const item of arr) {
					const secret = item.key ?? item.apiKey ?? item.token;
					if (item.baseUrl && item.model && secret) {
						await this.addKey({
							name: item.name ?? item.model,
							baseUrl: item.baseUrl,
							model: item.model,
							expectedModel: item.expectedModel ?? item.model,
							group: item.group,
							priority: (item.priority as AuraApiKeyPriority) ?? 'medium',
						}, secret);
						added++;
					} else { skipped++; }
				}
				return { added, skipped };
			} catch { /* не JSON — идём в построчный формат */ }
		}
		// Построчный: "название | baseUrl | модель | ключ" или просто "ключ" на строку
		for (const line of trimmed.split(/\r?\n/)) {
			const l = line.trim();
			if (!l) { continue; }
			const parts = l.split('|').map(p => p.trim());
			if (parts.length >= 4) {
				await this.addKey({ name: parts[0], baseUrl: parts[1], model: parts[2], expectedModel: parts[2], priority: 'medium' }, parts[3]);
				added++;
			} else if (parts.length === 1) {
				await this.addKey({ name: `Key ${this.keys.length + 1}`, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', priority: 'medium' }, parts[0]);
				added++;
			} else { skipped++; }
		}
		return { added, skipped };
	}

	async removeKey(id: string): Promise<void> {
		this.keys = this.keys.filter(k => k.id !== id);
		this.statuses.delete(id);
		await this.secretStorage.delete(this.getSecretKeyRef(id));
		this.save();
	}

	async updateKey(id: string, patch: Partial<IAuraApiKey>): Promise<void> {
		const key = this.keys.find(k => k.id === id);
		if (key) { Object.assign(key, patch); this.save(); }
	}

	async getSecret(id: string): Promise<string | undefined> {
		return this.secretStorage.get(this.getSecretKeyRef(id));
	}

	async setSecret(id: string, secret: string): Promise<void> {
		await this.secretStorage.set(this.getSecretKeyRef(id), secret);
		await this.updateKey(id, { secretFingerprint: secretFingerprint(secret) });
	}

	getStatus(id: string): IAuraApiKeyStatus {
		return this.statuses.get(id) ?? { checking: false };
	}

	private setStatus(id: string, patch: Partial<IAuraApiKeyStatus>): IAuraApiKeyStatus {
		const next = { ...this.getStatus(id), ...patch };
		this.statuses.set(id, next);
		this._onDidChange.fire();
		return next;
	}

	private async timedRequest(url: string, init: { type: 'GET' | 'POST'; data?: string; headers?: Record<string, string>; timeout?: number }): Promise<{ ms: number; status?: number; body: string }> {
		const start = Date.now();
		const ctx = await this.requestService.request({
			type: init.type,
			url,
			data: init.data,
			headers: init.headers,
			timeout: init.timeout ?? 15000,
			callSite: 'auraApi.checkKey',
		}, CancellationToken.None);
		const body = await asText(ctx) ?? '';
		return { ms: Date.now() - start, status: ctx.res.statusCode, body };
	}

	async checkKey(id: string): Promise<IAuraApiKeyStatus> {
		const key = this.keys.find(k => k.id === id);
		if (!key) { return this.getStatus(id); }
		this.setStatus(id, { checking: true, error: undefined });

		const base = key.baseUrl.replace(/\/+$/, '');
		const secret = await this.getSecret(id);
		const authHeaders: Record<string, string> = {
			'Content-Type': 'application/json',
			...(secret ? { 'Authorization': `Bearer ${secret}` } : {}),
		};

		// Эндпоинт списка моделей зависит от провайдера (Anthropic/Google имеют свой API).
		let modelsUrl = `${base}/models`;
		if (key.provider === 'anthropic') {
			modelsUrl = `${base}/v1/models`;
			if (secret) { authHeaders['x-api-key'] = secret; authHeaders['anthropic-version'] = '2023-06-01'; delete authHeaders['Authorization']; }
		} else if (key.provider === 'google') {
			modelsUrl = `${base}/v1beta/models${secret ? `?key=${encodeURIComponent(secret)}` : ''}`;
			delete authHeaders['Authorization'];
		} else if (key.provider === 'openrouter') {
			modelsUrl = `${base}/api/v1/models`;
		}

		// Зонд подлинности модели: у каждого провайдера свой формат запроса и ответа.
		const IDENTITY_QUESTION = 'Identify yourself: reply with ONLY your exact underlying model name and version, nothing else.';
		let probeUrl = `${base}/chat/completions`;
		let probeHeaders = authHeaders;
		let probeData = JSON.stringify({ model: key.model, messages: [{ role: 'user', content: IDENTITY_QUESTION }], max_tokens: 50 });
		const parseOpenAIAnswer = (body: string): string => {
			try { return String(JSON.parse(body)?.choices?.[0]?.message?.content ?? ''); } catch { return body; }
		};
		let parseAnswer = parseOpenAIAnswer;
		let parseReturnedModel = (body: string): string => {
			try { return String(JSON.parse(body)?.model ?? ''); } catch { return ''; }
		};
		if (key.provider === 'anthropic') {
			probeUrl = `${base}/v1/messages`;
			probeData = JSON.stringify({ model: key.model, max_tokens: 50, messages: [{ role: 'user', content: IDENTITY_QUESTION }] });
			parseAnswer = (body: string): string => {
				try { const c = JSON.parse(body)?.content; return Array.isArray(c) ? c.map((p: { text?: unknown }) => String(p?.text ?? '')).join('') : ''; } catch { return ''; }
			};
		} else if (key.provider === 'google') {
			probeUrl = `${base}/v1beta/models/${encodeURIComponent(key.model)}:generateContent${secret ? `?key=${encodeURIComponent(secret)}` : ''}`;
			probeHeaders = { 'Content-Type': 'application/json' };
			probeData = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: IDENTITY_QUESTION }] }], generationConfig: { maxOutputTokens: 50 } });
			parseAnswer = (body: string): string => {
				try { const parts = JSON.parse(body)?.candidates?.[0]?.content?.parts; return Array.isArray(parts) ? parts.map((p: { text?: unknown }) => String(p?.text ?? '')).join('') : ''; } catch { return ''; }
			};
			parseReturnedModel = (body: string): string => {
				try { return String(JSON.parse(body)?.modelVersion ?? ''); } catch { return ''; }
			};
		}

		try {
			// 1. Пинг + доступность: GET списка моделей (формат зависит от провайдера)
			const ping = await this.timedRequest(modelsUrl, { type: 'GET', headers: authHeaders, timeout: 10000 });
			if (ping.status === 401 || ping.status === 403) {
				return this.setStatus(id, { checking: false, lastChecked: Date.now(), pingMs: ping.ms, ok: false, error: `HTTP ${ping.status}: ключ отклонён (недействителен или нет доступа)` });
			}
			// 404/405 на списке моделей — ещё не приговор: многие OpenAI-совместимые шлюзы
			// вообще не отдают /models. Решает живой запрос к чату (шаг 2 ниже), поэтому
			// здесь только помечаем, что список моделей недоступен, и не выходим раньше времени.
			const modelsUnavailable = ping.status === 404 || ping.status === 405;
			if (!modelsUnavailable && ping.status !== undefined && (ping.status < 200 || ping.status >= 300)) {
				return this.setStatus(id, {
					checking: false, lastChecked: Date.now(), pingMs: ping.ms, ok: false,
					error: `HTTP ${ping.status}`,
					health: classifyHttpStatus(ping.status),
					cooldownUntil: cooldownMsForStatus(ping.status) > 0 ? Date.now() + cooldownMsForStatus(ping.status) : undefined,
				});
			}

			const excludedHighPing = ping.ms > HIGH_PING_MS;

			// 2. Подлинность модели: спрашиваем её саму, кто она
			let authenticityPct: number | null = null;
			let securityPct: number | null = null;
			let securityNotes: string[] = [];
			let chatOk = false;
			try {
				const chat = await this.timedRequest(probeUrl, {
					type: 'POST',
					headers: probeHeaders,
					timeout: 20000,
					data: probeData,
				});
				if (chat.status !== undefined && chat.status >= 200 && chat.status < 300) {
					chatOk = true;
					const answer = parseAnswer(chat.body);
					const expected = (key.expectedModel ?? key.model).toLowerCase();
					const family = expected.split(/[-.]/).filter(w => w.length > 3);
					const answerL = answer.toLowerCase();
					if (answerL.includes(expected)) { authenticityPct = 100; }
					else if (family.length > 0 && family.every(w => answerL.includes(w))) { authenticityPct = 80; }
					else if (family.some(w => answerL.includes(w))) { authenticityPct = 50; }
					else { authenticityPct = answer ? 20 : null; }
					// Этап 2: основной сигнал — declared vs returned model из тела ответа
					try {
						const returnedModel = parseReturnedModel(chat.body);
						if (returnedModel) { authenticityPct = modelAuthenticityPercent(key.model, returnedModel, authenticityPct ?? undefined); }
					} catch { /* тело не JSON — оставляем эвристику */ }

					// 3. Безопасность: сканируем ответ модели на вредоносные паттерны
					securityNotes = MALICIOUS_PATTERNS.filter(p => p.re.test(chat.body)).map(p => p.note);
					const httpsPenalty = base.startsWith('http://') ? 20 : 0;
					securityPct = Math.max(0, 100 - securityNotes.length * 25 - httpsPenalty);
					if (httpsPenalty) { securityNotes.push('baseUrl без HTTPS — трафик не зашифрован'); }
				}
			} catch (e) {
				this.logService.warn('[AuraAPI] authenticity probe failed', e);
			}

			// /models нет, и живой запрос к чату тоже не прошёл — вот тут ключ действительно мёртв.
			if (modelsUnavailable && !chatOk) {
				return this.setStatus(id, {
					checking: false, lastChecked: Date.now(), pingMs: ping.ms, ok: false,
					error: `HTTP ${ping.status}: нет /models, и запрос к чату не прошёл — проверьте base URL и модель`,
				});
			}

			return this.setStatus(id, {
				checking: false, lastChecked: Date.now(), pingMs: ping.ms, ok: true,
				authenticityPct, securityPct, securityNotes,
				excludedHighPing,
				excludedReason: excludedHighPing ? 'ping' : undefined,
				health: 'ok', cooldownUntil: undefined,
				error: excludedHighPing ? `Медленный ответ (пинг ${ping.ms} мс > ${HIGH_PING_MS} мс) — ключ вне автовыбора, но доступен вручную`
					: modelsUnavailable ? 'Шлюз без /models — доступ подтверждён запросом к чату' : undefined,
			});
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			return this.setStatus(id, { checking: false, lastChecked: Date.now(), ok: false, error: `Сеть: ${msg}` });
		}
	}

	async checkAll(): Promise<void> {
		for (const key of this.keys) {
			await this.checkKey(key.id);
		}
	}

	bestKey(): IAuraApiKey | undefined {
		const healthy = this.keys.filter(k => {
			if (k.enabled === false) { return false; }
			const s = this.getStatus(k.id);
			return s.ok === true && !s.excludedHighPing;
		});
		if (healthy.length === 0) { return undefined; }
		const weight = (p: AuraApiKeyPriority) => p === 'high' ? 0 : p === 'medium' ? 1 : 2;
		return healthy.sort((a, b) =>
			weight(a.priority) - weight(b.priority) ||
			this.speedMs(a.id) - this.speedMs(b.id)
		)[0];
	}

	/**
	 * Скорость ключа для сортировки: живой замер первого токена точнее пинга из проверки
	 * `/models` (fast /models и ленивая генерация — разные вещи).
	 */
	private speedMs(id: string): number {
		const s = this.getStatus(id);
		// Медиана живых замеров — точнее последнего ответа (холодный старт, разовый всплеск).
		return medianLatency(s.latencySamples) ?? s.latencyMs ?? s.pingMs ?? 99999;
	}

	/**
	 * Лучший ключ для сравнения: самая быстрая медиана среди ключей, кроме самого кандидата.
	 * Если замеров ни у кого нет — undefined, и порог останется стартовым.
	 */
	private bestMedianExcept(keyId: string): number | undefined {
		return bestMedianLatency(this.keys.filter(k => k.id !== keyId).map(k => this.getStatus(k.id).latencySamples));
	}

	async smartImport(baseUrl: string, model: string, keysText: string, group?: string, priority: AuraApiKeyPriority = 'medium'): Promise<{ added: number; skipped: number }> {
		let added = 0, skipped = 0;
		const url = baseUrl.trim().replace(/\/+$/, '');
		for (const line of keysText.split(/\r?\n/)) {
			const secret = line.trim();
			if (!secret) { continue; }
			// поддержка и "чистый ключ", и "название | ключ"
			const parts = secret.split('|').map(p => p.trim());
			const name = parts.length >= 2 ? parts[0] : undefined;
			const value = parts.length >= 2 ? parts[1] : parts[0];
			if (!value || !url || !model.trim()) { skipped++; continue; }
			await this.addKey({
				name: name ?? `${model.trim()} #${this.keys.length + 1}`,
				baseUrl: url,
				model: model.trim(),
				expectedModel: model.trim(),
				group: group?.trim() || undefined,
				priority,
			}, value);
			added++;
		}
		return { added, skipped };
	}

	async discoverModels(baseUrl: string, secret?: string, provider: AuraProvider = detectProvider(secret ?? '', baseUrl) ?? 'openai-compatible'): Promise<string[]> {
		const base = baseUrl.trim().replace(/\/+$/, '');
		let url: string;
		const headers: Record<string, string> = {};
		switch (provider) {
			case 'anthropic':
				url = `${base}/v1/models`;
				if (secret) { headers['x-api-key'] = secret; headers['anthropic-version'] = '2023-06-01'; }
				break;
			case 'google':
				url = `${base}/v1beta/models${secret ? `?key=${encodeURIComponent(secret)}` : ''}`;
				break;
			case 'openrouter':
				url = `${base}/api/v1/models`;
				if (secret) { headers['Authorization'] = `Bearer ${secret}`; }
				break;
			case 'litellm':
			case 'openai-compatible':
			default:
				url = `${base}/models`;
				if (secret) { headers['Authorization'] = `Bearer ${secret}`; }
				break;
		}
		try {
			const res = await this.timedRequest(url, { type: 'GET', headers, timeout: 10000 });
			if (res.status === undefined || res.status < 200 || res.status >= 300) { return []; }
			const parsed = JSON.parse(res.body);
			const data = parsed?.data;
			if (!Array.isArray(data)) { return []; }
			return data
				.map((m: { id?: string; name?: string }) => m?.id ?? (typeof m?.name === 'string' ? m.name.replace(/^models\//, '') : undefined))
				.filter((id: unknown): id is string => typeof id === 'string')
				.sort();
		} catch {
			return [];
		}
	}


	/* ================== Этап 2: группы, bulkImport, probe, роутер ================== */

	getGroups(): IAuraApiGroup[] {
		return [...this.groups].sort((a, b) => a.priority - b.priority);
	}

	createGroup(name: string, priority: number = this.groups.length, baseUrl?: string): IAuraApiGroup {
		const group: IAuraApiGroup = { id: generateUuid(), name: name.trim() || 'Группа', priority, baseUrl };
		this.groups.push(group);
		this.save();
		return group;
	}

	/** Дедупликация по fingerprint секрета: повторная вставка того же ключа пропускается. */
	private hasFingerprint(fp: string): boolean {
		return this.keys.some(k => k.secretFingerprint === fp);
	}

	async bulkImport(text: string, groupName?: string): Promise<{ added: number; skipped: number; errors: string[] }> {
		const parsed = parseKeysBulk(text);
		const errors: string[] = parsed.errors.map(e => `строка ${e.line}: ${e.reason} (${e.text})`);
		let added = 0, skipped = parsed.errors.length;

		// Группа: по имени из аргумента, иначе из групп в данных, иначе дефолтная
		const resolveGroupId = (name?: string): string => {
			const target = (groupName ?? name)?.trim();
			if (!target) { return this.groups[0].id; }
			const existing = this.groups.find(g => g.name.toLowerCase() === target.toLowerCase());
			if (existing) { return existing.id; }
			return this.createGroup(target).id;
		};

		for (const draft of parsed.keys) {
			const fp = secretFingerprint(draft.key);
			if (this.hasFingerprint(fp)) { skipped++; continue; }
			const gid = resolveGroupId(draft.groupName);
			const group = this.groups.find(g => g.id === gid);
			await this.addKey({
				name: draft.label,
				baseUrl: draft.baseUrl ?? group?.baseUrl ?? defaultBaseUrl(draft.provider),
				model: POPULAR_MODELS[0],
				expectedModel: POPULAR_MODELS[0],
				group: group?.name,
				priority: 'medium',
				provider: draft.provider,
				weight: draft.weight,
			}, draft.key);
			added++;
		}
		return { added, skipped, errors };
	}

	async probeModel(keyId: string, modelId?: string): Promise<{ available: 'yes' | 'no' | 'unknown'; authenticityPct: number | null; error?: string }> {
		const key = this.keys.find(k => k.id === keyId);
		if (!key) { return { available: 'unknown', authenticityPct: null, error: 'ключ не найден' }; }
		const model = modelId ?? key.model;
		const secret = await this.getSecret(keyId);
		const base = key.baseUrl.replace(/\/+$/, '');
		try {
			// Формат запроса зависит от провайдера: Anthropic и Google имеют собственный API.
			let probeUrl = `${base}/chat/completions`;
			let headers: Record<string, string> = { 'Content-Type': 'application/json', ...(secret ? { 'Authorization': `Bearer ${secret}` } : {}) };
			let data = JSON.stringify({ model, messages: [{ role: 'user', content: '.' }], max_tokens: 1 });
			let parseReturned = (body: string): string => {
				try { return String(JSON.parse(body)?.model ?? ''); } catch { return ''; }
			};
			if (key.provider === 'anthropic') {
				probeUrl = `${base}/v1/messages`;
				headers = { 'Content-Type': 'application/json', ...(secret ? { 'x-api-key': secret, 'anthropic-version': '2023-06-01' } : {}) };
				data = JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: '.' }] });
			} else if (key.provider === 'google') {
				probeUrl = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent${secret ? `?key=${encodeURIComponent(secret)}` : ''}`;
				headers = { 'Content-Type': 'application/json' };
				data = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '.' }] }], generationConfig: { maxOutputTokens: 1 } });
				parseReturned = (body: string): string => {
					try { return String(JSON.parse(body)?.modelVersion ?? ''); } catch { return ''; }
				};
			}
			const res = await this.timedRequest(probeUrl, {
				type: 'POST',
				headers,
				timeout: 20000,
				data,
			});
			const status = res.status ?? 0;
			if (status === 401) {
				this.setStatus(keyId, { health: 'unauthorized', cooldownUntil: Number.POSITIVE_INFINITY, ok: false, error: 'HTTP 401: ключ отклонён' });
				return { available: 'unknown', authenticityPct: null, error: 'HTTP 401: ключ мёртв (не модель — весь ключ)' };
			}
			if (status === 403 || status === 404) {
				return { available: 'no', authenticityPct: null, error: `HTTP ${status}: нет доступа к модели` };
			}
			if (status === 429) {
				this.setStatus(keyId, { health: 'ratelimited', cooldownUntil: Date.now() + cooldownMsForStatus(429) });
				return { available: 'unknown', authenticityPct: null, error: 'HTTP 429: rate limit, ключ поставлен в cooldown' };
			}
			if (status >= 500) {
				return { available: 'unknown', authenticityPct: null, error: `HTTP ${status}: сервер недоступен` };
			}
			// 2xx: declared vs returned model — главный сигнал подлинности
			const returned = parseReturned(res.body) || undefined;
			const pct = modelAuthenticityPercent(model, returned);
			return { available: 'yes', authenticityPct: pct, error: returned && returned !== model ? `прокси вернул ${returned} вместо ${model}` : undefined };
		} catch (e) {
			return { available: 'unknown', authenticityPct: null, error: `Сеть: ${e instanceof Error ? e.message : String(e)}` };
		}
	}

	async checkAllQueued(maxParallel: number = QUEUE_PARALLEL): Promise<void> {
		this.checkCts?.cancel();
		this.checkCts = new CancellationTokenSource();
		const limiter = maxParallel === QUEUE_PARALLEL ? this.checkLimiter : new Limiter<unknown>(maxParallel);
		const jobs = this.keys.map(key => limiter.queue(async () => {
			if (this.checkCts?.token.isCancellationRequested) { return; }
			let status = this.getStatus(key.id).health;
			let attempt = 0;
			// backoff на 429: до 3 повторов
			while (attempt < 3 && !this.checkCts?.token.isCancellationRequested) {
				await this.checkKey(key.id);
				status = this.getStatus(key.id).health;
				if (status !== 'ratelimited') { break; }
				attempt++;
				await new Promise(r => setTimeout(r, RATE_LIMIT_BACKOFF_MS * attempt));
			}
		}));
		await Promise.allSettled(jobs);
	}

	resolveKeyForModel(modelId?: string): IAuraApiKey | undefined {
		const now = Date.now();
		const eligible = (k: IAuraApiKey): boolean => {
			if (k.enabled === false) { return false; }
			const st = this.getStatus(k.id);
			if (st.cooldownUntil !== undefined && st.cooldownUntil > now) { return false; }
			if (st.health === 'unauthorized' || st.health === 'forbidden') { return false; }
			if (st.ok !== true || st.excludedHighPing) { return false; }
			return true;
		};
		// группы по приоритету, внутри — взвешенный round-robin (не всегда первый ключ,
		// иначе один живой быстрый ключ получал 100% трафика до падения)
		for (const group of this.getGroups()) {
			const pool = this.keys.filter(k => eligible(k) && (this.groups.find(g => g.name === k.group)?.id ?? this.groups[0].id) === group.id);
			if (pool.length === 0) { continue; }
			pool.sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1) || this.speedMs(a.id) - this.speedMs(b.id));
			const picked = pickWeightedKey(pool, this.rrCursors.get(group.id) ?? 0);
			if (picked) {
				this.rrCursors.set(group.id, picked.nextCursor);
				return picked.key;
			}
		}
		return undefined;
	}

	maskedSecretLabel(id: string): string {
		const key = this.keys.find(k => k.id === id);
		if (!key) { return '—'; }
		// Fingerprint — необратимый хэш: в маске показываем его края, секрет не утекает.
		if (!key.secretFingerprint) { return '••••'; }
		const fp = key.secretFingerprint.split(':')[0] ?? '';
		if (fp.length < 8) { return '••••'; }
		return `${fp.slice(0, 4)}…${fp.slice(-4)}`;
	}

	async selectForChat(id: string): Promise<void> {
		const key = this.keys.find(k => k.id === id);
		if (!key) { return; }
		// Мост в чат: активный эндпоинт пишется в настройки, откуда его смогут читать провайдеры моделей.
		await this.configurationService.updateValue('apiKeys.chat.baseUrl', key.baseUrl);
		await this.configurationService.updateValue('apiKeys.chat.model', key.model);
		this.storageService.store(STORAGE_SELECTED, id, StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._onDidChange.fire();
		this._onDidChangeActiveKey.fire(id);
	}

	reportChatRequestResult(keyId: string, httpStatus: number): void {
		if (!this.keys.some(k => k.id === keyId)) { return; }
		if (httpStatus === 401) {
			// Ключ недействителен — исключаем из автовыбора до ручной перепроверки.
			this.setStatus(keyId, { health: 'unauthorized', ok: false, cooldownUntil: Number.POSITIVE_INFINITY, error: 'Ключ недействителен (HTTP 401)' });
		} else if (httpStatus === 429) {
			this.setStatus(keyId, { health: 'ratelimited', ok: false, cooldownUntil: Date.now() + cooldownMsForStatus(429), error: 'Лимит исчерпан (HTTP 429)' });
		} else if (httpStatus >= 500) {
			this.setStatus(keyId, { health: 'down', cooldownUntil: Date.now() + cooldownMsForStatus(httpStatus), error: `Сервер недоступен (HTTP ${httpStatus})` });
		}
	}

	reportChatNetworkFailure(keyId: string, reason: string): void {
		if (!this.keys.some(k => k.id === keyId)) {
			return;
		}
		// Не помечаем ключ как «мёртвый»: связь могла пропасть у всей сети. Короткий cooldown
		// уводит запрос на другой ключ, а после его истечения ключ снова участвует в выборе.
		this.setStatus(keyId, {
			health: 'down',
			ok: false,
			cooldownUntil: Date.now() + NETWORK_FAILURE_COOLDOWN_MS,
			error: `Сеть: ${reason}`,
		});
	}

	reportChatLatency(keyId: string, firstTokenMs: number): void {
		if (!this.keys.some(k => k.id === keyId)) {
			return;
		}
		const limits = routerLimits(key => this.configurationService.getValue(key));
		if (!(limits.slowFirstTokenMs > 0)) {
			return; // наблюдение выключено настройкой: не трогаем статус и не шумим событиями
		}
		const status = this.getStatus(keyId);
		const previousStreak = status.slowStreak ?? 0;
		const samples = pushLatencySample(status.latencySamples, firstTokenMs);
		// Порог адаптивный: сравниваем с лучшим ключом, а не с фиксированными миллисекундами.
		const bestMedianMs = this.bestMedianExcept(keyId);
		const thresholdMs = slowThresholdMs(bestMedianMs, limits);
		const update = nextLatencyUpdate(previousStreak, firstTokenMs, thresholdMs, status.excludedReason);
		// Замену ищем только среди живых и не исключённых: единственный рабочий ключ не выкидываем.
		const hasReplacement = this.keys.some(k => k.id !== keyId
			&& k.enabled !== false
			&& this.getStatus(k.id).ok === true
			&& !this.getStatus(k.id).excludedHighPing);
		// Ничего значимого не меняется — не дёргаем списки моделей чата на каждый запрос.
		const windowFull = (status.latencySamples?.length ?? 0) >= LATENCY_WINDOW;
		if (update.slowStreak === 0 && previousStreak === 0 && !update.clearExclusion && windowFull && status.latencyMs === firstTokenMs) {
			return;
		}
		const exclude = update.exclude && hasReplacement;
		this.setStatus(keyId, {
			latencyMs: firstTokenMs,
			latencySamples: samples,
			// Без замены серия не доходит до порога исключения: ключ остаётся в автовыборе,
			// а как только живая замена появится — следующий медленный ответ его выведет.
			slowStreak: exclude ? update.slowStreak : Math.min(update.slowStreak, SLOW_STREAK_LIMIT - 1),
			...(exclude
				? {
					excludedHighPing: true,
					excludedReason: 'latency' as const,
					error: `Медленные ответы (первый токен ${firstTokenMs} мс > ${thresholdMs} мс, лучший ключ ${bestMedianMs ?? '?'} мс, ${update.slowStreak}/${SLOW_STREAK_LIMIT}) — ключ исключён из автовыбора`,
				}
				: update.clearExclusion
					? { excludedHighPing: false, excludedReason: undefined, error: undefined }
					: {}),
		});
	}

	getSelectedKeyId(): string | undefined {
		return this.readMigrated(STORAGE_SELECTED, LEGACY_STORAGE_SELECTED, '') || undefined;
	}

	/**
	 * Стриминговый запрос через службу запросов воркбенча. Браузерный `fetch` из renderer
	 * не годится: страница живёт на origin `vscode-file://`, и любой OpenAI-совместимый
	 * эндпоинт без CORS-заголовков упирается в «Failed to fetch» ещё до ответа — ключи
	 * вечно висели в красном «Ошибка», а чат оставался без моделей.
	 *
	 * Тело ответа читается «лениво»: SSE нужно отдавать по мере поступления, а ошибки
	 * (401/429/5xx) — целиком, поэтому поток отдаётся вызывающему как ReadableStream.
	 */
	async openChatStream(url: string, headers: Record<string, string>, body: string, token: CancellationToken): Promise<AuraChatStream> {
		// Отмена пользователем рвёт и запрос, и чтение потока: отдельный токен с мостом от родителя.
		const cts = new CancellationTokenSource(token);
		const context = await this.requestService.request({
			type: 'POST',
			url,
			data: body,
			headers,
			callSite: 'auraApi.chat',
		}, cts.token);

		// Служба запросов отдаёт поток в терминах node-эмиттера, а не async-итератора:
		// подписываемся через listenStream и отдаём чанки браузерному ReadableStream.
		const textParts: VSBuffer[] = [];
		const bodyStream = new ReadableStream<Uint8Array>({
			start: controller => {
				listenStream<VSBuffer>(context.stream, {
					onData: chunk => {
						textParts.push(chunk);
						controller.enqueue(chunk.buffer.slice(0, chunk.byteLength));
					},
					onError: error => controller.error(error),
					onEnd: () => controller.close(),
				}, cts.token);
			},
			cancel: () => cts.cancel(),
		});

		return {
			status: context.res.statusCode ?? 0,
			ok: isSuccess(context),
			body: bodyStream,
			text: async () => new TextDecoder().decode(VSBuffer.concat(textParts).buffer),
			close: () => { cts.cancel(); cts.dispose(); },
		};
	}
}

registerSingleton(IAuraApiKeysService, AuraApiKeysService, InstantiationType.Delayed);

