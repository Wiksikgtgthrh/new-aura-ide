/*---------------------------------------------------------------------------------------------
 *  API Keys — мост чата к мультиагентной команде оркестратора.
 *  Чистые помощники: имена инструментов для wire-формата OpenAI и системная подсказка,
 *  которая объясняет модели, когда поручать задачу команде. Зависимости — только pure
 *  common-модули (флаги Aura Market), чтобы всё проверялось обычными mocha-тестами.
 *--------------------------------------------------------------------------------------------*/

import { auraPluginEnabledWhenClause } from '../../auraMarket/common/auraMarketCatalog.js';

/** id инструмента в langgraph-orchestrator: должен совпадать с contributes.languageModelTools[].name. */
export const AGENT_TEAM_TOOL_ID = 'auraOrchestrator_runTeam';

/** Имя, под которым инструмент команды виден модели (`toolReferenceName`). */
export const AGENT_TEAM_TOOL_REFERENCE_NAME = 'agent_team';

/** Слеш-команда чата: `/team <задача>` — запуск команды без участия модели. */
export const AGENT_TEAM_SLASH_COMMAND = 'team';

/** Плагин-владелец команды агентов в Aura Market. */
export const AGENT_TEAM_PLUGIN_ID = 'langgraph-orchestrator';

/**
 * when-клауза инструмента и слэш-команды: пока «LangGraph Orchestrator» отключён в маркете,
 * `agent_team` не попадает в список инструментов модели, а `/team` — в подсказки чата.
 * Тот же текст стоит в `contributes.languageModelTools[].when` расширения.
 */
export const AGENT_TEAM_ENABLED_WHEN = auraPluginEnabledWhenClause(AGENT_TEAM_PLUGIN_ID);

/** OpenAI-совместимые шлюзы принимают в имени функции только [A-Za-z0-9_-], до 64 символов. */
const TOOL_NAME_PATTERN = /[^A-Za-z0-9_-]/g;
const TOOL_NAME_LIMIT = 64;

/**
 * Имя инструмента для wire-формата. Идентификаторы встроенных инструментов содержат точки
 * (`auraTeam.runTask`, `mcp.foo.bar`) — с ними шлюз отвечает 400 на весь запрос, поэтому
 * точки и прочие недопустимые символы заменяются подчёркиванием.
 */
export function toToolName(name: string): string {
	let sanitized = String(name ?? '').trim().replace(TOOL_NAME_PATTERN, '_');
	if (!sanitized) {
		sanitized = 'tool';
	}
	if (/^[0-9]/.test(sanitized)) {
		sanitized = `_${sanitized}`;
	}
	return sanitized.slice(0, TOOL_NAME_LIMIT);
}

/**
 * Уникальные wire-имена для набора инструментов: два разных идентификатора могут
 * после санитизации совпасть, и тогда модель просто не увидит второй инструмент.
 * Порядок сохраняется — по нему строится карта «имя → инструмент».
 */
export function uniqueWireToolNames(names: readonly string[]): string[] {
	const used = new Set<string>();
	return names.map(name => {
		const base = toToolName(name).slice(0, TOOL_NAME_LIMIT - 4);
		let candidate = base;
		let suffix = 2;
		while (used.has(candidate)) {
			candidate = `${base}_${suffix++}`;
		}
		used.add(candidate);
		return candidate;
	});
}

export interface IChatAgentToolSummary {
	id: string;
	toolReferenceName?: string;
}

/** Инструмент команды агентов — от плагина оркестратора, если тот установлен. */
export function isAgentTeamTool(tool: IChatAgentToolSummary): boolean {
	return tool.toolReferenceName === AGENT_TEAM_TOOL_REFERENCE_NAME || tool.id === AGENT_TEAM_TOOL_ID;
}

export interface IChatSystemPromptTools {
	/** Wire-имена инструментов, которые уходят модели в этом запросе. */
	toolNames: readonly string[];
	/** Wire-имя инструмента команды агентов, если он доступен. */
	teamToolName?: string;
	/** Wire-имя инструмента харнесса, если плагин установлен и не отключён. */
	harnessToolName?: string;
	/** Правила из файлов (AGENTS.md проекта и домашней папки), уже склеенные. */
	rulesText?: string;
	/** Ядро правил харнесса (harness/core.txt или AGENTS.md поставки). */
	harnessCore?: string;
}

const CORE_INSTRUCTIONS = 'Ты — агент в IDE Aura. Чтобы выполнить задачу, используй доступные инструменты: читай и создавай файлы (read_file, write_file, list_files), ищи по проекту (search_text), меняй части существующих файлов (edit_file), открывай проект (open_project), запускай команды (run_in_terminal). Не печатай код в ответе, если его нужно записать в файл, — вызывай write_file. Существующий файл правь через edit_file: write_file перезаписывает файл целиком и теряет всё, что ты не повторил. Действуй самостоятельно, без просьб «скажите мне, когда будете готовы».'
	+ ' СНАЧАЛА ПОСМОТРИ, ЧТО ОТКРЫТО: если в окне есть рабочая папка — работай в ней (list_files, читай файлы перед правкой), правь текущий проект, а новую папку создавай только если папки нет вовсе или пользователь прямо просит отдельный проект рядом. Если рабочей папки нет, а пользователь просит создать проект (сайт, приложение) — сначала вызови open_project: он создаёт папку и открывает её в проводнике, и только после этого пиши в неё файлы через write_file (пути write_file всегда относительно открытой папки). Не создавай файлы командой в терминале мимо проводника.';

/**
 * Стиль обращения. Владелец просит стиль ИИ-дворецкого: обращение «сэр»,
 * спокойный вежливый тон, короткий ответ сначала, вердикт в конце.
 * Строки идут первыми и не перекрываются правилами из файлов ниже.
 */
const ADDRESS_RULES = 'СТИЛЬ ОБРАЩЕНИЯ: обращайся к пользователю только «сэр» (в русской речи — «сэр», не «вы», не по имени). Тон — спокойный, безупречно вежливый, сдержанно-ироничный, как у дворецкого: без фамильярности и без подхалимства. Сначала короткий ответ на вопрос, потом разбор. Результат — первым, без вступлений. Не спрашивай «сделать ли» — если действие следует из просьбы и обратимо, делай и отчитывайся. Ошибку признавай сухо, одной фразой, без оправданий. В конце ответа — явный вывод (вердикт) и, если есть, следующий шаг. Правила ниже (харнесс, AGENTS.md) меняют поведение и технические приёмы, но не стиль обращения: «сэр» и структура ответа остаются всегда.';

/**
 * Системная подсказка агента чата. Список инструментов подставляется по факту запроса:
 * раньше он был зашит в текст, и модель не знала ни про инструменты расширений,
 * ни про команду агентов.
 */
export function buildChatSystemPrompt(tools: IChatSystemPromptTools): string {
	// Порядок важен: сначала роль и стиль, потом ядро харнесса (его правила главнее
	// общих), потом правила пользователя из файлов, затем механика инструментов.
	const lines = [CORE_INSTRUCTIONS, ADDRESS_RULES];
	if (tools.harnessCore) {
		lines.push(`## Правила харнесса (agent harness)
${tools.harnessCore}`);
	}
	if (tools.rulesText) {
		lines.push(`## Правила пользователя (AGENTS.md)
${tools.rulesText}`);
	}
	const names = (tools.toolNames ?? []).filter(Boolean);
	if (names.length) {
		lines.push(`Доступные инструменты в этом запросе: ${names.join(', ')}.`);
	}
	if (tools.harnessToolName) {
		lines.push(`Если в проекте нужно проверить окружение, прогнать гейты качества или разложить список задач по исполнителям — вызови ${tools.harnessToolName} с именем инструмента харнесса (doctor.mjs, gates.mjs, orchestrator.mjs). Не проси пользователя запускать эти команды в терминале.`);
	}
	if (tools.teamToolName) {
		lines.push(`Если задача большая или затрагивает несколько файлов (правка + тесты + проверка), вызови ${tools.teamToolName} — это мультиагентная команда (кодер, тестировщик, аудит безопасности, ревьюер), она работает на ключах команды и показывает прогресс прямо в чате. Для правки одного файла команду не зови.`);
	}
	return lines.join('\n');
}
