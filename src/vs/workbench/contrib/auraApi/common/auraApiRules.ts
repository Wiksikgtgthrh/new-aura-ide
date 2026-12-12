/*---------------------------------------------------------------------------------------------
 *  API Keys — правила для чат-агента из файлов.
 *  Модель должна работать так же, как она работает у пользователя в соседних агентах:
 *  видеть правила проекта (AGENTS.md / .github/copilot-instructions.md), личные правила
 *  из домашней папки и ядро установленного Agent Harness (core.txt или AGENTS.md поставки).
 *  Модуль чистый: никаких сервисов и DOM — пути приходят снаружи, чтение через IFileService
 *  в вызове, всё склеивание и обрезка — здесь, чтобы покрывалось mocha-тестами.
 *--------------------------------------------------------------------------------------------*/

/** Сколько символов правил максимум уходит в системный промпт одного запроса. */
export const MAX_RULES_CHARS = 24000;

/** Как называть правило в заголовке перед текстом: чтобы модель видела источник. */
export interface IRulesSource {
	/** Человеческое имя источника: «проект: AGENTS.md», «харнесс: core.txt». */
	label: string;
	text: string;
}

/**
 * Склеивает источники в один текст. Порядок сохраняется (проект → дом → харнесс),
 * пустые источники выбрасываются, а общий размер ограничен: большой AGENTS.md не
 * должен выедать контекст модели целиком.
 */
export function composeRules(sources: readonly IRulesSource[], limit: number = MAX_RULES_CHARS): string {
	const parts: string[] = [];
	let used = 0;
	for (const source of sources) {
		const text = (source.text ?? '').trim();
		if (!text) {
			continue;
		}
		const head = `### ${source.label}\n`;
		if (used + head.length >= limit) {
			break;
		}
		const room = limit - used - head.length;
		const body = text.length > room ? `${text.slice(0, Math.max(0, room - 60))}\n… [обрезано: ${text.length} символов, показано ${Math.max(0, room - 60)}]` : text;
		parts.push(head + body);
		used += head.length + body.length;
	}
	return parts.join('\n\n');
}

/**
 * Пути, которые стоит прочитать для проекта. Порядок = приоритет:
 * корневой AGENTS.md, затем штатный copilot-instructions.md — тот же набор,
 * что читает штатный чат VS Code.
 */
export function projectRulesCandidates(workspaceFolderPath: string | undefined): string[] {
	if (!workspaceFolderPath) {
		return [];
	}
	const base = workspaceFolderPath.replace(/[\\/]+$/, '');
	return [`${base}/AGENTS.md`, `${base}/.github/copilot-instructions.md`];
}

/**
 * Пути ядра харнесса. У поставки Aura Harness файла `harness/core.txt` может не быть:
 * тогда ядром служит AGENTS.md из каталога установки ~/.agent-harness.
 */
export function harnessCoreCandidates(harnessRoot: string | undefined): string[] {
	if (!harnessRoot) {
		return [];
	}
	const base = harnessRoot.replace(/[\\/]+$/, '');
	return [`${base}/harness/core.txt`, `${base}/AGENTS.md`];
}

/**
 * Личные правила владельца: `~/AGENTS.md` рядом с домашней папкой. Именно этот файл
 * задаёт стиль обращения и рабочие привычки — его модель обязана видеть.
 */
export function homeRulesCandidates(homeDir: string | undefined): string[] {
	if (!homeDir) {
		return [];
	}
	return [`${homeDir.replace(/[\\/]+$/, '')}/AGENTS.md`];
}
