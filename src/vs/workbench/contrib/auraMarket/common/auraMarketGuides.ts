/*---------------------------------------------------------------------------------------------
 *  Market guides. Section IDs stay the same in every language.
 *--------------------------------------------------------------------------------------------*/

import type { AuraResolvedLanguage } from '../../auraI18n/common/auraLanguage.js';
import type { IAuraMarketItem } from './auraMarketCatalog.js';

export interface IMarketGuideSection { readonly id: string; readonly title: string; readonly markdown: string; }
type Translation = readonly [title: string, markdown: string];
type Section = readonly [id: string, ru: Translation, en: Translation];
export const marketGuideSections: Readonly<Record<string, readonly Section[]>> = {
	'api-keys': [
		['quick-start', ['Быстрый старт', 'Понадобятся Base URL, имя модели и ключ от провайдера.\n\n1. Откройте **API Keys** и нажмите **Добавить ключ**. Заполните название, Base URL, модель и ключ.\n2. Нажмите **Проверить** в строке и дождитесь статуса проверки.\n3. Нажмите **В чат**. Откройте чат и убедитесь, что выбрана нужная модель.'], ['Quick start', 'Have your provider’s base URL, model name and API key ready.\n\n1. Open **API Keys**, select **Add key** and enter the name, base URL, model and key.\n2. Select **Check** in the row and wait for the result.\n3. Select **Use in chat**. Open chat and confirm the expected model is active.']],
		['import', ['Массовый импорт', 'Выберите **Массовый импорт**. Вставьте строки или JSON-массив. Замените все демонстрационные значения; не сохраняйте реальные ключи в репозитории.\n\n```text\nDemo | https://api.example.com/v1 | example-model | YOUR_KEY_HERE\n```\n\n```json\n[{"name":"Demo","baseUrl":"https://api.example.com/v1","model":"example-model","key":"YOUR_KEY_HERE"}]\n```'], ['Bulk import', 'Select **Bulk import**. Paste lines or a JSON array. Replace all example values; never commit real keys.\n\n```text\nDemo | https://api.example.com/v1 | example-model | YOUR_KEY_HERE\n```\n\n```json\n[{"name":"Demo","baseUrl":"https://api.example.com/v1","model":"example-model","key":"YOUR_KEY_HERE"}]\n```']],
		['troubleshooting', ['Ошибки 401, 404 и таймауты', '**401:** проверьте ключ, срок действия и права у провайдера. **404:** сверьте Base URL с документацией провайдера, включая нужный префикс вроде `/v1`. **Таймаут:** проверьте доступность провайдера и повторите проверку одного ключа.'], ['401, 404 and timeouts', '**401:** check the key, its expiry and permissions with the provider. **404:** verify the provider base URL and any required prefix such as `/v1`. **Timeout:** check the provider status and retry a single key.']],
		['routing', ['Группы, приоритеты и проверки', 'Группы помогают фильтровать ключи. Приоритет учитывается при выборе маршрута. GET `/models` измеряет доступность и задержку, а время до первого токена измеряется на реальном ответе. Оценки модели и безопасности эвристические: они не подтверждают личность модели и не гарантируют безопасный ответ.'], ['Groups, priority and checks', 'Groups help filter keys. Priority influences routing. GET `/models` measures reachability and latency; time to first token comes from actual responses. Model and safety scores are heuristics, not guarantees of identity or a safe response.']],
	],
	'aura-kotlin': [
		['quick-start', ['Быстрый старт', '1. Откройте папку Android-проекта с Gradle Wrapper.\n2. В палитре команд запустите **Android Doctor** и проверьте Android SDK и JDK, совместимый с Gradle и AGP проекта.\n3. Подключите телефон с разрешённой USB-отладкой или запустите эмулятор. Выберите устройство в панели Android.\n4. Используйте команду запуска, доступную в вашей сборке. Если отдельной кнопки запуска нет, соберите APK через Gradle и используйте установку APK из панели Android.'], ['Quick start', '1. Open the Android project folder containing its Gradle Wrapper.\n2. Run **Android Doctor** from the Command Palette and check the Android SDK and JDK against the project’s Gradle and AGP requirements.\n3. Connect a phone with USB debugging authorized or start an emulator. Select the device in the Android panel.\n4. Use the run command available in your build. If there is no standalone Run button, build the APK with Gradle and use the Android panel to install it.']],
		['build', ['Gradle и сборка', 'Для стандартного debug-варианта в PowerShell из корня проекта запустите:\n\n```powershell\n.\\gradlew.bat assembleDebug\n```\n\nЕсли файла нет, проверьте, что открыли корень проекта и что wrapper создан полностью. Для проектов с модулями и вариантами смотрите задачи Gradle и путь выходного APK.'], ['Gradle and builds', 'For a standard debug variant, run from the project root in PowerShell:\n\n```powershell\n.\\gradlew.bat assembleDebug\n```\n\nIf the file is missing, make sure the project root is open and the wrapper is complete. For projects with modules or variants, check Gradle tasks and the APK output path.']],
		['troubleshooting', ['Устройство, Logcat и F5', 'Если телефон не виден, разблокируйте его, подтвердите USB-отладку и снова откройте список устройств. Logcat помогает увидеть падение приложения: выберите устройство и фильтр приложения. Для отладки используйте Android-конфигурацию F5; убедитесь, что собирается debug-вариант и подключается нужное устройство.'], ['Devices, Logcat and F5', 'If a phone is missing, unlock it, authorize USB debugging and reopen the device list. To see crashes, open Logcat on the selected device and filter for the app. For debugging, use an Android F5 configuration and confirm the build is debuggable and uses the correct device.']],
	],
	'aura-team': [
		['quick-start', ['Быстрый старт', '1. Откройте **Team** и войдите. Выберите команду или примите приглашение.\n2. В разделе проектов откройте локальную папку или клонируйте репозиторий.\n3. Откройте доску команды. Выберите карточку, чтобы увидеть описание, исполнителя и подзадачи.'], ['Quick start', '1. Open **Team** and sign in. Select a team or accept an invitation.\n2. In Projects, open the local folder or clone the repository.\n3. Open the team board and select a card to see its description, assignee and subtasks.']],
		['board', ['Канбан и права', 'Перетаскивайте карточку для смены статуса. Если перенос не принимается, проверьте права и лимит задач в целевой колонке. Подзадачи отмечаются в карточке и в списке «Мои задачи». Роли команды влияют на доступные операции.'], ['Board and permissions', 'Drag a card to change its status. If a move is rejected, check your role and the destination column’s work-in-progress limit. Mark subtasks in the card or in My tasks. Your team role determines which actions are available.']],
		['troubleshooting', ['Проект есть, а файлов нет', 'Запись проекта на сервере сама по себе не открывает папку. Откройте существующий клон через **Файл → Открыть папку** или клонируйте Git URL проекта. В Проводнике IDE должен появиться корень репозитория.'], ['Project exists but files are missing', 'A server-side project record does not open a folder. Open an existing clone with **File → Open Folder**, or clone the project Git URL. The IDE Explorer should show the repository root.']],
	],
	'aura-serverkit': [
		['quick-start', ['Быстрый старт', 'Нужен доступный экземпляр ServerKit. Откройте панель ServerKit, нажмите **Открыть панель управления** и проверьте, что приложение загрузилось во вкладке IDE.'], ['Quick start', 'You need a reachable ServerKit instance. Open ServerKit, select **Open Dashboard** and confirm the app loads in the IDE tab.']],
		['troubleshooting', ['Адрес и доступность', 'Если панель не загружается, проверьте `auraServerkit.serverUrl`, сеть и доступ к `/api/health`. Сам сервер не поставляется вместе с плагином.'], ['URL and connectivity', 'If the dashboard does not load, check `auraServerkit.serverUrl`, your network and access to `/api/health`. The plugin does not bundle a server.']],
	],
	'aura-orca': [
		['quick-start', ['Быстрый старт', '1. Откройте Git-репозиторий и панель Orca.\n2. В настройках CLI выберите инструмент и проверьте, что он установлен и авторизован.\n3. Запустите одну задачу в интерактивном режиме. Проверьте вывод во вкладке терминала.'], ['Quick start', '1. Open a Git repository and the Orca panel.\n2. Choose a CLI in its settings and check that it is installed and authenticated.\n3. Start one interactive task and check the terminal tab for output.']],
		['worktrees', ['Изоляция и проверка изменений', 'Выберите отдельный worktree для независимой работы агента. Перед слиянием откройте дифф и проверьте изменения. Если CLI не найден, проверьте путь к бинарнику и кнопку проверки в его настройках.'], ['Isolation and review', 'Choose a separate worktree for isolated agent work. Open the diff and review changes before merging. If a CLI is missing, check its executable path and the validation control in its settings.']],
	],
	'langgraph-orchestrator': [
		['quick-start', ['Быстрый старт', '1. Откройте рабочую папку и панель оркестратора. Проверьте доступность ключей в командном банке.\n2. Задайте небольшую задачу с понятным результатом.\n3. Откройте журнал выполнения; проверьте план, результаты воркеров и изменения перед применением.'], ['Quick start', '1. Open your workspace and the orchestrator panel. Check that team key bank credentials are available.\n2. Submit a small task with a clear outcome.\n3. Open the run log and review the plan, worker results and changes before applying them.']],
		['troubleshooting', ['Ключи и подтверждения', 'При 401/403 проверьте доступ и права ключа, при 429 — лимиты провайдера. Параллелизм и подтверждения проверяйте в настройках `langgraphOrchestrator`. Если запуск из чата недоступен, начните из панели.'], ['Keys and approvals', 'For 401/403, check key access and permissions. For 429, check provider limits. Review parallelism and approvals in `langgraphOrchestrator` settings. If chat launch is unavailable, start from the panel.']],
	],
	'aura-harness': [
		['quick-start', ['Быстрый старт', '1. Откройте палитру команд и найдите **Harness: Статус установки**.\n2. Если установка не готова, используйте команду установки или обновления.\n3. Запустите **Harness: Проверить окружение (doctor)** и откройте результат диагностики.'], ['Quick start', '1. Open the Command Palette and find the **Harness** installation status command.\n2. If it is not ready, use the install or update command.\n3. Run the **Harness** doctor command and read the diagnostics.']],
		['troubleshooting', ['Установка и интеграции', 'Проверьте список обнаруженных целей и папку `~/.agent-harness`. Настройка `auraHarness.autoInstall` отвечает за автоустановку. Если агент не видит скилы, сначала проверьте его в списке целей, затем перезапустите агент.'], ['Installation and integrations', 'Check the detected targets and `~/.agent-harness`. The `auraHarness.autoInstall` setting controls auto-installation. If an agent does not see its skills, first check the detected target list, then restart the agent.']],
	],
};

export function marketGuide(item: IAuraMarketItem, language: AuraResolvedLanguage): { sections: readonly IMarketGuideSection[]; fallback: boolean } {
	const guide = marketGuideSections[item.id];
	if (guide) {
		return { sections: guide.map(([id, ru, en]) => { const [title, markdown] = language === 'ru' ? ru : en; return { id, title, markdown }; }), fallback: false };
	}
	const title = language === 'ru' ? 'Руководство' : 'Guide';
	return { sections: item.docs ? [{ id: 'guide', title, markdown: item.docs.replace(/\\n/g, '\n') }] : [], fallback: Boolean(item.docs) };
}

export function searchMarketGuide(sections: readonly IMarketGuideSection[], query: string): { section: IMarketGuideSection; excerpt: string }[] {
	const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (!terms.length) { return []; }
	return sections.flatMap(section => {
		const text = section.markdown.replace(/[`*_#]/g, '').replace(/\s+/g, ' ').trim();
		const haystack = (section.title + ' ' + text).toLowerCase();
		if (!terms.every(term => haystack.includes(term))) { return []; }
		const position = Math.max(0, text.toLowerCase().indexOf(terms[0]) - 35);
		return [{ section, excerpt: (position ? '…' : '') + text.slice(position, position + 145) + (text.length > position + 145 ? '…' : '') }];
	});
}
