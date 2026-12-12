/*---------------------------------------------------------------------------------------------
 *  API Keys — файловые инструменты для чат-агента.
 *  Без них BYOK-модель может только писать код текстом в чат: здесь она получает
 *  возможность читать, создавать и перезаписывать файлы внутри рабочей папки.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { CountTokensCallback, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../../chat/common/tools/languageModelToolsService.js';

export const AURA_READ_FILE_TOOL_ID = 'aura_readFile';
export const AURA_WRITE_FILE_TOOL_ID = 'aura_writeFile';
export const AURA_LIST_FILES_TOOL_ID = 'aura_listFiles';
export const AURA_OPEN_PROJECT_TOOL_ID = 'aura_openProject';
export const AURA_SEARCH_TEXT_TOOL_ID = 'aura_searchText';
export const AURA_EDIT_FILE_TOOL_ID = 'aura_editFile';
export const AURA_HARNESS_TOOL_ID = 'aura_harness';

/** Инструменты не должны выходить за пределы рабочих папок и тонуть в служебных каталогах. */
const IGNORED_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.vscode-test']);
const MAX_FILE_READ_BYTES = 100 * 1024;
const MAX_SEARCH_RESULTS = 300;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_LIST_ENTRIES = 400;

/** Резолвит относительный путь модели в URI внутри рабочей папки. Пути вне workspace запрещены. */
function resolveWorkspacePath(workspaceContext: IWorkspaceContextService, rawPath: unknown): URI {
	const folders = workspaceContext.getWorkspace().folders;
	if (!folders.length) {
		throw new Error(localize('apiKeys.tools.noWorkspace', "В окне не открыта рабочая папка — инструменты файлов недоступны."));
	}
	if (typeof rawPath !== 'string' || !rawPath.trim()) {
		throw new Error(localize('apiKeys.tools.noPath', "Параметр path обязателен."));
	}
	const path = rawPath.trim().replace(/^[\\/]+/, '');
	const target = URI.joinPath(folders[0].uri, path);
	const root = folders[0].uri;
	// Защита от выхода за пределы workspace через ../
	if (!(target.scheme === root.scheme && target.authority === root.authority && (target.path === root.path || target.path.startsWith(root.path.endsWith('/') ? root.path : root.path + '/')))) {
		throw new Error(localize('apiKeys.tools.outsideWorkspace', "Путь «{0}» вне рабочей папки — доступ запрещён.", path));
	}
	return target;
}

export class AuraReadFileTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_READ_FILE_TOOL_ID,
		toolReferenceName: 'read_file',
		displayName: localize('apiKeys.tools.readFile', "Read File"),
		userDescription: localize('apiKeys.tools.readFileUser', "Читает файл из рабочей папки"),
		modelDescription: 'Read a text file from the workspace. Always read a file before modifying it, so edits are based on the real current content. Paths are relative to the workspace root.',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Path to the file, relative to the workspace root (e.g. "src/app.ts").' },
			},
			required: ['path'],
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const uri = resolveWorkspacePath(this.workspaceContext, (invocation.parameters as { path?: string }).path);
		const stat = await this.fileService.resolve(uri).catch(() => undefined);
		if (!stat) {
			throw new Error(localize('apiKeys.tools.fileNotFound', "Файл не найден: {0}", (invocation.parameters as { path?: string }).path));
		}
		if (stat.isDirectory) {
			throw new Error(localize('apiKeys.tools.isDirectory', "«{0}» — это папка, а не файл. Используйте list_files.", (invocation.parameters as { path?: string }).path));
		}
		const content = await this.fileService.readFile(uri);
		let text = content.value.toString();
		if (content.value.byteLength > MAX_FILE_READ_BYTES) {
			text = text.slice(0, MAX_FILE_READ_BYTES) + `\n… [обрезано: файл ${content.value.byteLength} байт, показаны первые ${MAX_FILE_READ_BYTES}]`;
		}
		return { content: [{ kind: 'text', value: text }] };
	}
}

export class AuraWriteFileTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_WRITE_FILE_TOOL_ID,
		toolReferenceName: 'write_file',
		displayName: localize('apiKeys.tools.writeFile', "Write File"),
		userDescription: localize('apiKeys.tools.writeFileUser', "Создаёт или перезаписывает файл в рабочей папке"),
		modelDescription: 'Create a new file or fully overwrite an existing file in the workspace with the given content. Missing parent directories are created automatically. Use this instead of printing code in chat — the user expects real files. For large edits to existing files prefer writing the complete new file content.',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Path to the file, relative to the workspace root.' },
				content: { type: 'string', description: 'Full file content to write.' },
			},
			required: ['path', 'content'],
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { path?: string; content?: string };
		const uri = resolveWorkspacePath(this.workspaceContext, params.path);
		await this.fileService.createFolder(dirname(uri));
		await this.fileService.writeFile(uri, VSBuffer.fromString(params.content ?? ''));
		return { content: [{ kind: 'text', value: localize('apiKeys.tools.wroteFile', "Файл записан: {0} ({1} байт)", params.path ?? '', (params.content ?? '').length) }] };
	}
}

/**
 * Открыть проект рабочей папкой окна.
 *
 * Зачем отдельный инструмент: `write_file` работает только внутри открытой папки,
 * а чат часто просят «сделай сайт», когда папки нет вовсе. Раньше модель создавала
 * файлы командой в терминале — проект появлялся на диске, но в проводнике его не
 * было. Теперь путь один: создать папку и открыть её, а дальше писать файлы в неё.
 */
export class AuraOpenProjectTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_OPEN_PROJECT_TOOL_ID,
		toolReferenceName: 'open_project',
		displayName: localize('apiKeys.tools.openProject', "Open Project"),
		userDescription: localize('apiKeys.tools.openProjectUser', "Создаёт папку проекта и открывает её в проводнике"),
		modelDescription: 'Create a project folder (if it does not exist) and open it in the current window so it shows up in the Explorer. Call this FIRST when the user asks to build a new project and no folder is open: write_file only writes paths inside an opened folder. Prefer editing the folder that is already open — call this tool only when a new project is genuinely needed. Opening a folder reloads the window, so call it once, at the very beginning, and then write files. Pass an absolute path (Windows "C:\\Users\\me\\site", POSIX "/home/me/site") or a path relative to the open workspace root (relative paths need an open folder).',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Project folder: absolute path, or relative to the open workspace root.' },
			},
			required: ['path'],
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
		@ICommandService private readonly commandService: ICommandService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const raw = (invocation.parameters as { path?: string }).path;
		const uri = this.resolve(raw);
		await this.fileService.createFolder(uri);
		// Папка уже открыта (или лежит внутри открытой) — окно не трогаем: новый проект
		// просто окажется внутри текущего, и писать в него можно сразу.
		const folders = this.workspaceContext.getWorkspace().folders;
		if (folders.some(folder => this.contains(folder.uri, uri))) {
			return { content: [{ kind: 'text', value: localize('apiKeys.tools.projectInsideWorkspace', "Папка уже в рабочей области: {0}. Пишите файлы путями относительно открытой папки.", uri.fsPath) }] };
		}
		// Папки нет — открываем штатной командой IDE: она сама переиспользует окно,
		// а проект сразу появляется в проводнике. Менять рабочую область «тихо» нельзя:
		// без перезагрузки окна новая папка не становится корнем Explorer'а.
		await this.commandService.executeCommand('vscode.openFolder', uri, { forceReuseWindow: true });
		return { content: [{ kind: 'text', value: localize('apiKeys.tools.openedProject', "Проект открывается в этом окне: {0}. После перезагрузки пишите файлы путями относительно этой папки.", uri.fsPath) }] };
	}

	/** Приводит аргумент модели к URI: абсолютный путь или относительный от корня/домашней папки. */
	private resolve(raw: unknown): URI {
		if (typeof raw !== 'string' || !raw.trim()) {
			throw new Error(localize('apiKeys.tools.noProjectPath', "Параметр path обязателен."));
		}
		const value = raw.trim().replace(/^["']|["']$/g, '');
		// Абсолютный путь: Windows «C:\...» / UNC «\\server\share», POSIX «/...».
		if (/^[A-Za-z]:[\\/]/.test(value) || /^(\/|\\\\)/.test(value)) {
			return URI.file(value);
		}
		// Относительный считаем от открытой папки: без неё у нас нет надёжной базы,
		// а угадывать домашний каталог нельзя — модель просто обязана дать абсолютный.
		const folders = this.workspaceContext.getWorkspace().folders;
		if (!folders.length) {
			throw new Error(localize('apiKeys.tools.projectPathAbsolute', "Рабочая папка не открыта — передайте абсолютный путь к папке проекта (например, «C:\\Users\\me\\site»)."));
		}
		return joinPath(folders[0].uri, ...value.replace(/^[\\/]+/, '').split(/[\\/]+/));
	}

	/** target внутри root (или совпадает) — открывать заново не нужно. */
	private contains(root: URI, target: URI): boolean {
		if (root.scheme !== target.scheme || root.authority !== target.authority) { return false; }
		const base = root.path.endsWith('/') ? root.path : `${root.path}/`;
		return target.path === root.path || target.path.startsWith(base);
	}
}

export class AuraListFilesTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_LIST_FILES_TOOL_ID,
		toolReferenceName: 'list_files',
		displayName: localize('apiKeys.tools.listFiles', "List Files"),
		userDescription: localize('apiKeys.tools.listFilesUser', "Показывает структуру папки в рабочей области"),
		modelDescription: 'List files and directories inside a workspace folder (non-recursive). Use it to explore the project structure before reading or writing files. Paths are relative to the workspace root; omit path to list the root.',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Folder path relative to the workspace root. Omit for the root.' },
			},
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const uri = resolveWorkspacePath(this.workspaceContext, (invocation.parameters as { path?: string }).path ?? '.');
		// resolve({ resolveMetadata: false }) отдаёт список детей: у простого resolve()
		// children нет, и листинг всегда приходил пустым даже для папки с файлами.
		const stat = await this.fileService.resolve(uri, { resolveMetadata: false }).catch(() => undefined);
		if (!stat?.isDirectory) {
			throw new Error(localize('apiKeys.tools.dirNotFound', "Папка не найдена: {0}", (invocation.parameters as { path?: string }).path ?? '.'));
		}
		const lines: string[] = [];
		for (const child of stat.children ?? []) {
			if (lines.length >= MAX_LIST_ENTRIES) { lines.push('… [обрезано]'); break; }
			if (child.isDirectory && IGNORED_DIRS.has(child.name)) { lines.push(`${child.name}/ [skipped]`); continue; }
			lines.push(child.isDirectory ? `${child.name}/` : child.name);
		}
		return { content: [{ kind: 'text', value: lines.join('\n') || '(пустая папка)' }] };
	}
}

/**
 * Поиск по тексту проекта: без него модель либо «угадывает» путь к файлу, либо
 * просит открыть настройки грипом из терминала — а на большом проекте и то и другое дорого.
 * Отдаёт `path:line: текст` по совпадениям, с ограничением числа результатов.
 */
export class AuraSearchTextTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_SEARCH_TEXT_TOOL_ID,
		toolReferenceName: 'search_text',
		displayName: localize('apiKeys.tools.searchText', "Search Text"),
		userDescription: localize('apiKeys.tools.searchTextUser', "Ищет строку или регулярку по файлам проекта"),
		modelDescription: 'Search for a literal string or regular expression across text files in the workspace. Use it to find where something is defined or used before reading or editing files. Returns matches as "path:line: text". Skips node_modules, .git, build outputs and binary files. Limit results with "max_results" (default 60).',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Text to find. Plain text by default; set is_regex to use a JavaScript regular expression.' },
				is_regex: { type: 'boolean', description: 'Treat query as a regular expression (case-insensitive).' },
				path: { type: 'string', description: 'Optional subfolder to search in, relative to the workspace root.' },
				max_results: { type: 'number', description: 'Maximum number of matches to return (default 60, max 300).' },
			},
			required: ['query'],
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { query?: string; is_regex?: boolean; path?: string; max_results?: number };
		const query = (params.query ?? '').trim();
		if (!query) {
			throw new Error(localize('apiKeys.tools.noQuery', "Параметр query обязателен."));
		}
		const limit = Math.min(Math.max(params.max_results ?? MAX_SEARCH_RESULTS, 1), MAX_SEARCH_RESULTS);
		let matcher: (line: string) => boolean;
		try {
			const re = params.is_regex ? new RegExp(query, 'i') : undefined;
			matcher = re ? (line => re.test(line)) : (line => line.toLowerCase().includes(query.toLowerCase()));
		} catch (error) {
			throw new Error(localize('apiKeys.tools.badRegex', "Некорректная регулярка «{0}»: {1}", query, error instanceof Error ? error.message : String(error)));
		}

		const root = resolveWorkspacePath(this.workspaceContext, params.path ?? '.');
		const results: string[] = [];
		let scanned = 0;
		let truncated = false;

		// Обход вручную: SearchService в воркбенче завязан на провайдеры и индексы,
		// а агенту нужен предсказуемый ответ даже на папке без индексации.
		const queue: URI[] = [root];
		while (queue.length > 0 && !truncated) {
			const dir = queue.shift()!;
			const stat = await this.fileService.resolve(dir, { resolveMetadata: false }).catch(() => undefined);
			if (!stat?.isDirectory) { continue; }
			for (const child of stat.children ?? []) {
				if (truncated) { break; }
				if (child.isDirectory) {
					if (!IGNORED_DIRS.has(child.name)) { queue.push(child.resource); }
					continue;
				}
				// Бинарные и огромные файлы пропускаем: поиск по ним — пустая трата контекста.
				const size = (child as { size?: number }).size ?? 0;
				if (size > MAX_SEARCH_FILE_BYTES) { continue; }
				scanned++;
				const text = await this.fileService.readFile(child.resource).then(c => c.value.toString()).catch(() => undefined);
				if (text === undefined || text.includes('\u0000')) { continue; }
				const relative = child.resource.path.replace(root.path.endsWith('/') ? root.path : `${root.path}/`, '');
				const lines = text.split(/\r?\n/);
				for (let i = 0; i < lines.length; i++) {
					if (!matcher(lines[i])) { continue; }
					results.push(`${relative}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
					if (results.length >= limit) { truncated = true; break; }
				}
			}
		}

		if (!results.length) {
			return { content: [{ kind: 'text', value: localize('apiKeys.tools.noMatches', "Совпадений не найдено (просмотрено файлов: {0}).", scanned) }] };
		}
		const tail = truncated ? `\n… [остановлено на ${limit} совпадениях — сузьте запрос или папку]` : '';
		return { content: [{ kind: 'text', value: results.join('\n') + tail }] };
	}
}

/**
 * Точечная правка файла. `write_file` перезаписывает файл целиком — на 800-строчном
 * файле модель норовит «дописать» по памяти и потерять остальное. Здесь меняется
 * ровно указанный фрагмент, а несовпадение честно сообщается модели, чтобы она
 * перечитала файл, а не гадала.
 */
export class AuraEditFileTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_EDIT_FILE_TOOL_ID,
		toolReferenceName: 'edit_file',
		displayName: localize('apiKeys.tools.editFile', "Edit File"),
		userDescription: localize('apiKeys.tools.editFileUser', "Меняет фрагмент файла, не переписывая его целиком"),
		modelDescription: 'Replace an exact fragment of an existing file. Provide "old_text" copied from the current file content (read_file first) and "new_text" to put in its place. old_text must occur exactly once — include surrounding lines to make it unique. Use this for edits to existing files; use write_file only to create files or fully rewrite very small ones.',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'File path relative to the workspace root.' },
				old_text: { type: 'string', description: 'Exact fragment to replace, copied verbatim from the file.' },
				new_text: { type: 'string', description: 'Replacement text. Empty string deletes the fragment.' },
			},
			required: ['path', 'old_text', 'new_text'],
		},
	};

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { path?: string; old_text?: string; new_text?: string };
		if (!params.old_text) {
			throw new Error(localize('apiKeys.tools.noOldText', "Параметр old_text обязателен: скопируйте точный фрагмент из файла (сначала read_file)."));
		}
		const uri = resolveWorkspacePath(this.workspaceContext, params.path);
		const content = await this.fileService.readFile(uri).catch(() => undefined);
		if (!content) {
			throw new Error(localize('apiKeys.tools.fileNotFound', "Файл не найден: {0}", params.path ?? ''));
		}
		const text = content.value.toString();
		const matches = text.split(params.old_text).length - 1;
		if (matches === 0) {
			throw new Error(localize('apiKeys.tools.oldTextMissing', "Фрагмент old_text не найден в «{0}». Перечитайте файл (read_file) и скопируйте текст дословно.", params.path ?? ''));
		}
		if (matches > 1) {
			throw new Error(localize('apiKeys.tools.oldTextAmbiguous', "Фрагмент old_text встречается {0} раз в «{1}» — добавьте соседние строки, чтобы он стал уникальным.", matches, params.path ?? ''));
		}
		const updated = text.replace(params.old_text, () => params.new_text ?? '');
		await this.fileService.writeFile(uri, VSBuffer.fromString(updated));
		return { content: [{ kind: 'text', value: localize('apiKeys.tools.editedFile', "Файл обновлён: {0} (было {1} байт, стало {2})", params.path ?? '', content.value.byteLength, VSBuffer.fromString(updated).byteLength) }] };
	}
}

/**
 * Доступ к установленному Agent Harness: модель может сама прогнать doctor,
 * gates и оркестратор задач, вместо того чтобы просить пользователя лезть в терминал.
 * Инструмент зарегистрирован ядром, но работает только если расширение
 * aura-harness установлено и активно: путь берётся из его публичного API.
 */
export class AuraHarnessTool implements IToolImpl {
	static readonly data: IToolData = {
		id: AURA_HARNESS_TOOL_ID,
		toolReferenceName: 'harness',
		displayName: localize('apiKeys.tools.harness', "Agent Harness"),
		userDescription: localize('apiKeys.tools.harnessUser', "Запускает инструменты Agent Harness (doctor, gates, оркестратор)"),
		modelDescription: 'Run an Agent Harness tool installed in this editor (doctor.mjs, gates.mjs, orchestrator.mjs, skills.mjs, ...). Use it to check the environment, run quality gates or delegate a queue of tasks to the harness orchestrator instead of asking the user to type commands. Arguments are passed to the tool verbatim; cwd defaults to the workspace root.',
		source: ToolDataSource.Internal,
		canBeReferencedInPrompt: true,
		inputSchema: {
			type: 'object',
			properties: {
				tool: { type: 'string', description: 'Harness tool file name, e.g. "doctor.mjs" or "gates.mjs".' },
				args: { type: 'array', items: { type: 'string' }, description: 'Command line arguments for the tool.' },
			},
			required: ['tool'],
		},
	};

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { tool?: string; args?: string[] };
		const tool = (params.tool ?? '').trim();
		if (!/^[\w.-]+\.mjs$/.test(tool)) {
			throw new Error(localize('apiKeys.tools.harnessBadTool', "Ожидается имя файла инструмента харнесса, например doctor.mjs (получено «{0}»).", tool));
		}
		const cwd = this.workspaceContext.getWorkspace().folders[0]?.uri.fsPath;
		// Расширение — единственный владелец путей и запуска: своего знания о ~/.agent-harness
		// у ядра нет, а расширение уже умеет запускать инструменты через ELECTRON_RUN_AS_NODE.
		const result = await this.commandService.executeCommand('auraHarness.runTool', tool, params.args ?? [], cwd) as
			{ code: number; stdout: string; stderr: string } | undefined;
		if (!result) {
			throw new Error(localize('apiKeys.tools.harnessUnavailable', "Agent Harness недоступен: плагин aura-harness не установлен или отключён."));
		}
		const body = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
		return { content: [{ kind: 'text', value: `exit ${result.code}\n${body || '(пустой вывод)'}` }], toolResultError: result.code !== 0 ? `exit ${result.code}` : undefined };
	}
}
