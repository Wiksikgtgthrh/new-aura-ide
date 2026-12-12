/*---------------------------------------------------------------------------------------------
 *  Aura Market — центральная вкладка: поиск, сегмент-фильтр, карточки с документацией,
 *  установка/отключение/удаление плагинов (живое, без перезагрузки окна).
 *--------------------------------------------------------------------------------------------*/

import './media/auraMarket.css';
import './media/auraMarketDetails.css';
import { $, append, addDisposableListener, EventType, Dimension, getWindow } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { AuraMarketDetails, IMarketPageState, MarketTab, marketOpenCommands } from './auraMarketDetails.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IConfigurationService, ConfigurationTarget } from '../../../../platform/configuration/common/configuration.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { AuraMarketEditorInput } from './auraMarketEditorInput.js';
import { AuraMarketFilter, IAuraMarketItem, auraMarketInstalledKey, auraMarketDisabledKey } from '../common/auraMarketCatalog.js';
import { IAuraMarketText, auraMarketItems, auraMarketText } from '../common/auraMarketI18n.js';
import { marketGuide, searchMarketGuide } from '../common/auraMarketGuides.js';
import { AURA_LANGUAGES, AURA_LANGUAGE_LABELS, AURA_LANGUAGE_SETTING, AuraLanguage, IAuraLanguageService, normalizeAuraLanguage } from '../../auraI18n/common/auraLanguage.js';
import { ILanguagePackService } from '../../../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService } from '../../../services/localization/common/locale.js';
import { IAuraPluginService } from '../common/auraPluginService.js';

/** Длительности/изинг — токены auraTokens.css (--dur-2/--dur-3, --ease-out). */
const UNDO_TOAST_MS = 5000;
const LEAVE_ANIMATION_MS = 240;
const MARKET_PAGE_KEY = 'auraMarket.documentation.page';

function prefersReducedMotion(node: HTMLElement): boolean {
	const win = getWindow(node);
	return typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
}



export class AuraMarketEditorPane extends EditorPane {

	static readonly ID = AuraMarketEditorInput.ID;

	private searchText = '';
	private activeFilter: AuraMarketFilter = 'all';
	private searchGuides = false;
	private searchMode!: HTMLButtonElement;
	private rootEl!: HTMLElement;
	private listEl!: HTMLElement;
	private segEl!: HTMLElement;
	private segPillEl!: HTMLElement;
	private toastEl!: HTMLElement;
	private subtitleEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private langLabelEl!: HTMLElement;
	private langSelectEl!: HTMLSelectElement;
	private readonly segButtons = new Map<AuraMarketFilter, HTMLButtonElement>();
	private toastTimer: ReturnType<typeof setTimeout> | undefined;
	private localeChangeSequence = 0;
	private catalog!: HTMLElement;
	private detailsPage!: HTMLElement;
	private details!: AuraMarketDetails;
	private pageState?: IMarketPageState;
	private catalogScroll = 0;
	private returnControl?: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	private readonly toastDisposables = this._register(new DisposableStore());


	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly marketStorage: IStorageService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAuraPluginService private readonly pluginService: IAuraPluginService,
		@IAuraLanguageService private readonly languageService: IAuraLanguageService,
		@ILanguagePackService private readonly languagePackService: ILanguagePackService,
		@ILocaleService private readonly localeService: ILocaleService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(AuraMarketEditorPane.ID, group, telemetryService, themeService, marketStorage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.rootEl = append(parent, $('.aura-market-tab.aura'));

		const scroll = this.catalog = append(this.rootEl, $('.aura-market-scroll'));
		this.detailsPage = append(this.rootEl, $('section.aura-market-scroll.market-details-page'));
		this.detailsPage.hidden = true;
		this.details = this._register(new AuraMarketDetails(this.detailsPage, value => this.clipboardService.writeText(value), () => this.rememberPage()));

		const text = this.text;
		const header = append(scroll, $('.aura-market-tab-header'));
		append(header, $('h2.aura-market-tab-title')).textContent = text.title;
		this.subtitleEl = append(header, $('p.aura-market-tab-subtitle'));
		this.subtitleEl.textContent = text.subtitle;
		this.renderLanguageSwitcher(header);

		const searchWrap = append(scroll, $('.aura-market-search'));
		const search = append(searchWrap, $('input.aura-market-search-input')) as HTMLInputElement;
		this.searchEl = search;
		search.setAttribute('aria-label', text.searchAriaLabel);
		search.type = 'text';
		search.placeholder = text.searchPlaceholder;
		this._register(addDisposableListener(search, EventType.INPUT, () => {
			this.searchText = search.value.trim().toLowerCase();
			this.renderList();
		}));

		this.searchMode = append(searchWrap, $('button.aura-market-btn-ghost.market-doc-search-toggle')) as HTMLButtonElement;
		this._register(addDisposableListener(this.searchMode, EventType.CLICK, () => {
			this.searchGuides = !this.searchGuides;
			this.syncSearchMode();
			this.renderList();
			search.focus();
		}));
		this.syncSearchMode();

		// Сегмент-контрол: активный сегмент подсвечен подложкой, которая едет FLIP-анимацией.
		this.segEl = append(scroll, $('.aura-market-seg'));
		this.segPillEl = append(this.segEl, $('span.aura-market-seg-pill'));
		const segments: Array<{ filter: AuraMarketFilter; label: string }> = [
			{ filter: 'all', label: text.segmentAll },
			{ filter: 'plugin', label: text.segmentPlugins },
			{ filter: 'skillset', label: text.segmentSkillsets },
		];
		for (const seg of segments) {
			const el = append(this.segEl, $('button.aura-market-seg-btn')) as HTMLButtonElement;
			el.textContent = seg.label;
			el.dataset.filter = seg.filter;
			this.segButtons.set(seg.filter, el);
			if (seg.filter === this.activeFilter) { el.classList.add('active'); }
			this._register(addDisposableListener(el, EventType.CLICK, () => {
				if (this.activeFilter === seg.filter) { return; }
				this.activeFilter = seg.filter;
				for (const other of Array.from(this.segEl.querySelectorAll('.aura-market-seg-btn'))) {
					(other as HTMLElement).classList.toggle('active', (other as HTMLElement).dataset.filter === seg.filter);
				}
				this.moveSegmentPill(el);
				this.renderList();
			}));
		}

		this.listEl = append(scroll, $('.aura-market-tab-list'));

		// Undo-тост удаления: запрос на удаление уходит только после истечения тоста.
		this.toastEl = append(this.rootEl, $('.aura-market-toast'));
		this.toastEl.style.display = 'none';

		this._register(this.pluginService.onDidChangeEnablement(() => { this.renderList(); this.renderDetails(false, true); }));
		// Язык меняется на лету: шапка, фильтры и карточки перерисовываются без перезагрузки окна.
		this._register(this.languageService.onDidChange(() => this.applyLanguage()));

		this.renderList();
		const saved = this.marketStorage.get(MARKET_PAGE_KEY, StorageScope.PROFILE);
		if (saved) {
			try {
				const data = JSON.parse(saved) as Partial<IMarketPageState> | null;
				if (data && typeof data.itemId === 'string' && auraMarketItems(this.languageService.language).some(item => item.id === data.itemId)) {
					this.openGuide(data.itemId, data.tab === 'guide' || data.tab === 'versions' ? data.tab : 'overview', typeof data.section === 'string' ? data.section : undefined, false);
				}
			} catch { /* Ignore malformed state. */ }
		}
		getWindow(this.rootEl).requestAnimationFrame(() => this.moveSegmentPill(undefined, false));
	}

	/** Строки интерфейса: набор ru/en выбирает сервис, 'auto' он же и разрешает. */
	private get text(): IAuraMarketText {
		return auraMarketText(this.languageService.language);
	}

	/**
	 * Переключатель языка прямо в шапке маркета — тот же выбор, что и индикатор
	 * в статус-баре, только на виду: язык маркета меняется одним кликом, без
	 * похода в настройки. Пишется в user-настройки: язык — свойство пользователя.
	 */
	private renderLanguageSwitcher(header: HTMLElement): void {
		const wrap = append(header, $('.aura-market-lang'));
		this.langLabelEl = append(wrap, $('span.aura-market-lang-label'));
		const select = append(wrap, $('select.aura-market-lang-select')) as HTMLSelectElement;
		this.langSelectEl = select;
		select.setAttribute('aria-label', this.text.languageLabel);
		for (const language of AURA_LANGUAGES) {
			const option = append(select, $('option')) as HTMLOptionElement;
			option.value = language;
		}
		this._register(addDisposableListener(select, EventType.CHANGE, () => {
			const picked = normalizeAuraLanguage(select.value);
			if (picked === this.languageService.setting) { return; }
			void this.configurationService.updateValue(AURA_LANGUAGE_SETTING, picked, ConfigurationTarget.USER);
			// Полный русский (меню, проводник, «Открыть папку») — это локаль ядра,
			// а не aura.language. Поэтому заодно переключаем язык самого IDE.
			void this.applyIdeLocale(picked);
		}));
		this.syncLanguageSwitcher();
	}

	/**
	 * Заодно переключить язык самого IDE: строки VS Code (проводник, «Открыть папку»,
	 * меню) живут в языковых пакетах и никак не зависят от aura.language. Без этого
	 * «русский в маркете» оставлял оболочку английской.
	 * Отсутствующий пакет берём из доступных: setLocale штатно установит его из
	 * галереи и спросит про перезапуск — без него смена локали не применяется.
	 */
	private async applyIdeLocale(language: AuraLanguage): Promise<void> {
		const sequence = ++this.localeChangeSequence;
		if (language === 'auto') { return; }
		try {
			const installed = await this.languagePackService.getInstalledLanguages();
			if (sequence !== this.localeChangeSequence) { return; }
			let pack = installed?.find(item => item.id === language);
			if (!pack) {
				const available = await this.languagePackService.getAvailableLanguages();
				if (sequence !== this.localeChangeSequence) { return; }
				pack = available.find(item => item.id === language);
			}
			if (!pack) {
				this.notificationService.warn(this.text.languagePackUnavailable);
				return;
			}
			await this.localeService.setLocale(pack);
		} catch {
			if (sequence === this.localeChangeSequence) {
				this.notificationService.warn(this.text.languagePackUnavailable);
			}
		}
	}

	/** Подписи вариантов — всегда на текущем языке интерфейса, значение — из настройки. */
	private syncLanguageSwitcher(): void {
		this.langLabelEl.textContent = this.text.languageLabel;
		this.langSelectEl.setAttribute('aria-label', this.text.languageLabel);
		const language = this.languageService.language;
		Array.from(this.langSelectEl.options).forEach((option, index) => {
			option.textContent = AURA_LANGUAGE_LABELS[AURA_LANGUAGES[index]][language];
		});
		this.langSelectEl.value = this.languageService.setting;
	}

	/** Смена языка на лету: шапка, поиск, фильтры и карточки — всё на новом языке. */
	private applyLanguage(): void {
		const text = this.text;
		this.subtitleEl.textContent = text.subtitle;
		this.syncSearchMode();
		this.segButtons.forEach((button, filter) => {
			button.textContent = filter === 'all' ? text.segmentAll : filter === 'plugin' ? text.segmentPlugins : text.segmentSkillsets;
		});
		this.syncLanguageSwitcher();
		this.moveSegmentPill(undefined, false);
		this.renderList();
		this.renderDetails(false, true);
	}

	private isInstalled(item: IAuraMarketItem): boolean {
		return this.marketStorage.get(auraMarketInstalledKey(item.id), StorageScope.APPLICATION, 'false') === 'true'
			|| (!this.marketStorage.get(auraMarketInstalledKey(item.id), StorageScope.APPLICATION) && this.pluginService.isInstalled(item.id));
	}

	/** Плагин установлен, но временно отключён. */
	private isDisabled(item: IAuraMarketItem): boolean {
		return this.marketStorage.get(auraMarketDisabledKey(item.id), StorageScope.APPLICATION, 'false') === 'true';
	}

	private async install(item: IAuraMarketItem, btn: HTMLButtonElement): Promise<void> {
		// Тяжёлый toolchain — предупреждение в диалоге подтверждения, а не в мета-строке.
		if (!this.isInstalled(item) && item.sizeNote) {
			const choice = await this.dialogService.confirm({
				type: 'warning',
				title: item.name,
				message: this.text.confirmInstall(item.name, item.sizeNote),
				primaryButton: this.text.install,
				cancelButton: this.text.cancel
			});
			if (!choice.confirmed) { return; }
		}
		if (!item.builtinId) {
			this.notificationService.info(this.text.notBundled(item.name));
			return;
		}
		this.setBusy(btn, true, this.text.busyInstalling);
		this.pluginService.setInstalled(item.id, true);
		this.notificationService.notify({ severity: Severity.Info, message: this.text.installed(item.name) });
		this.renderList();
	}

	private async disable(item: IAuraMarketItem, btn: HTMLButtonElement): Promise<void> {
		this.setBusy(btn, true);
		this.pluginService.setEnabled(item.id, false);
		this.renderList();
	}

	private async enable(item: IAuraMarketItem, btn: HTMLButtonElement): Promise<void> {
		this.setBusy(btn, true);
		this.pluginService.setEnabled(item.id, true);
		this.renderList();
	}

	/** Удаление: карточка уезжает и схлопывается, запрос уходит после истечения undo-тоста. */
	private async uninstall(item: IAuraMarketItem, card: HTMLElement): Promise<void> {
		const choice = await this.dialogService.confirm({
			type: 'question',
			title: item.name,
			message: this.text.confirmUninstall(item.name),
			primaryButton: this.text.uninstall,
			cancelButton: this.text.cancel
		});
		if (!choice.confirmed) { return; }

		card.classList.add('is-leaving');
		card.style.height = `${card.offsetHeight}px`;
		void card.offsetWidth; // фиксируем высоту до схлопывания
		card.classList.add('is-collapsing');

		setTimeout(() => {
			card.remove();
			this.showUndoToast(item);
		}, prefersReducedMotion(card) ? 1 : LEAVE_ANIMATION_MS);
	}

	private showUndoToast(item: IAuraMarketItem): void {
		if (this.toastTimer) { clearTimeout(this.toastTimer); }
		this.toastDisposables.clear();
		this.toastEl.textContent = '';
		append(this.toastEl, $('span')).textContent = this.text.removed(item.name);
		const undoBtn = append(this.toastEl, $('button.aura-market-toast-undo')) as HTMLButtonElement;
		undoBtn.textContent = this.text.undo;
		this.toastDisposables.add(addDisposableListener(undoBtn, EventType.CLICK, () => {
			if (this.toastTimer) { clearTimeout(this.toastTimer); this.toastTimer = undefined; }
			this.toastEl.style.display = 'none';
			this.renderList(); // флаг не трогали — карточка возвращается
		}));
		this.toastEl.style.display = '';
		this.toastTimer = setTimeout(() => {
			this.toastTimer = undefined;
			this.toastEl.style.display = 'none';
			this.pluginService.uninstall(item.id);
		}, UNDO_TOAST_MS);
	}

	/** Занятое состояние кнопки: disabled + спиннер, ширина зафиксирована CSS (min-width). */
	private setBusy(btn: HTMLButtonElement, busy: boolean, label?: string): void {
		btn.disabled = busy;
		btn.classList.toggle('is-busy', busy);
		if (busy) {
			btn.textContent = '';
			append(btn, $('span.codicon.codicon-loading.codicon-modifier-spin'));
			if (label) { append(btn, $('span')).textContent = label; }
		}
	}

	/** FLIP: подложка сегмент-контрола едет к активной кнопке за 240ms. */
	private moveSegmentPill(target?: HTMLButtonElement, animate = true): void {
		if (!this.segEl) { return; }
		const active = target ?? this.segEl.querySelector<HTMLButtonElement>('.aura-market-seg-btn.active') ?? undefined;
		if (!active) { return; }
		const pill = this.segPillEl;
		const first = pill.getBoundingClientRect();
		pill.style.left = `${active.offsetLeft}px`;
		pill.style.width = `${active.offsetWidth}px`;
		if (!animate || prefersReducedMotion(active) || first.width === 0) { pill.style.transform = ''; return; }
		const last = pill.getBoundingClientRect();
		const dx = first.left - last.left;
		const sx = last.width > 0 ? first.width / last.width : 1;
		if (Math.abs(dx) < 1 && Math.abs(sx - 1) < 0.01) { return; }
		pill.style.transition = 'none';
		pill.style.transformOrigin = 'left center';
		pill.style.transform = `translateX(${dx}px) scaleX(${sx})`;
		void pill.offsetWidth;
		pill.style.transition = 'transform var(--dur-3, 240ms) var(--ease-out, cubic-bezier(.2,0,0,1))';
		pill.style.transform = '';
	}

	private syncSearchMode(): void {
		const ru = this.languageService.language === 'ru';
		this.searchMode.textContent = ru ? 'По документации' : 'Search guides';
		this.searchMode.setAttribute('aria-pressed', String(this.searchGuides));
		this.searchEl.placeholder = this.searchGuides ? (ru ? 'Раздел, команда или ошибка…' : 'Section, command or error…') : this.text.searchPlaceholder;
		this.searchEl.setAttribute('aria-label', this.searchGuides ? (ru ? 'Поиск по документации Маркета' : 'Search Market documentation') : this.text.searchAriaLabel);
	}

	private renderList(): void {
		if (!this.listEl) { return; }
		this.renderDisposables.clear();

		// FLIP: запоминаем позиции существующих карточек перед перестроением сетки.
		const firstRects = new Map<string, DOMRect>();
		if (!prefersReducedMotion(this.listEl)) {
			for (const el of Array.from(this.listEl.querySelectorAll<HTMLElement>('.aura-market-card'))) {
				if (el.dataset.itemId) { firstRects.set(el.dataset.itemId, el.getBoundingClientRect()); }
			}
		}

		this.listEl.textContent = '';
		if (this.searchGuides) {
			const lang = this.languageService.language;
			if (!this.searchText) {
				append(this.listEl, $('.aura-market-empty')).textContent = lang === 'ru' ? 'Введите запрос для поиска по руководствам.' : 'Enter a query to search the guides.';
				return;
			}
			for (const item of auraMarketItems(lang)) {
				if (this.activeFilter !== 'all' && item.kind !== this.activeFilter) { continue; }
				const sections = marketGuide(item, lang).sections.map(section => ({ ...section, title: `${item.name} · ${section.title}` }));
				for (const result of searchMarketGuide(sections, this.searchText)) {
					const button = append(this.listEl, $('button.aura-market-btn-ghost.market-doc-search-result')) as HTMLButtonElement;
					button.dataset.guideResult = `${item.id}/${result.section.id}`;
					button.textContent = result.section.title;
					append(button, $('small')).textContent = result.excerpt;
					this.renderDisposables.add(addDisposableListener(button, EventType.CLICK, () => { this.returnControl = button; this.openGuide(item.id, 'guide', result.section.id); }));
				}
			}
			if (!this.listEl.children.length) { append(this.listEl, $('.aura-market-empty')).textContent = this.text.empty; }
			return;
		}

		const items = auraMarketItems(this.languageService.language).filter(item => {
			if (this.activeFilter !== 'all' && item.kind !== this.activeFilter) { return false; }
			if (this.searchText) {
				const haystack = `${item.name} ${item.description} ${item.author ?? ''}`.toLowerCase();
				return haystack.includes(this.searchText);
			}
			return true;
		});

		if (items.length === 0) {
			append(this.listEl, $('.aura-market-empty')).textContent = this.text.empty;
			return;
		}

		for (const item of items) {
			this.renderCard(item);
		}

		// FLIP: существующие карточки доезжают до новых позиций, новые появляются без анимации.
		for (const el of Array.from(this.listEl.querySelectorAll<HTMLElement>('.aura-market-card'))) {
			const id = el.dataset.itemId;
			const first = id ? firstRects.get(id) : undefined;
			if (!first) { continue; }
			const last = el.getBoundingClientRect();
			const dx = first.left - last.left;
			const dy = first.top - last.top;
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1) { continue; }
			el.style.transition = 'none';
			el.style.transform = `translate(${dx}px, ${dy}px)`;
			void el.offsetWidth;
			el.style.transition = 'transform var(--dur-3, 240ms) var(--ease-out, cubic-bezier(.2,0,0,1))';
			el.style.transform = '';
			setTimeout(() => { el.style.transition = ''; }, 300);
		}
	}

	private renderItemIcon(parent: HTMLElement, item: IAuraMarketItem, large = false): void {
		const icon = append(parent, $('span.aura-market-item-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.classList.toggle('large', large);
		const isApi = item.id === 'api-keys';
		icon.classList.toggle('api', isApi);
		const glyph = isApi ? 'key' : item.kind === 'plugin' ? 'extensions' : 'library';
		append(icon, $(`span.codicon.codicon-${glyph}`));
	}

	private renderCard(item: IAuraMarketItem): void {
		const installed = this.isInstalled(item);
		const disabled = this.isDisabled(item);

		const card = append(this.listEl, $('.aura-market-card'));
		card.dataset.itemId = item.id;
		if (installed && disabled) { card.classList.add('is-disabled'); }

		const headerRow = append(card, $('.aura-market-card-header'));
		this.renderItemIcon(headerRow, item);
		const identity = append(headerRow, $('.aura-market-card-identity'));
		const name = append(append(identity, $('h3.aura-market-card-name')), $('button.market-card-open'));
		name.textContent = item.name;
		name.title = item.name;
		this.renderDisposables.add(addDisposableListener(name, EventType.CLICK, () => { this.returnControl = name; this.openGuide(item.id, 'overview'); }));
		append(identity, $('.aura-market-card-meta')).textContent =
			[item.author, item.version ? `v${item.version}` : undefined, item.size].filter(Boolean).join(' · ');
		if (installed) {
			const status = append(headerRow, $('span.aura-market-card-status'));
			status.classList.toggle('enabled', !disabled);
			const glyph = append(status, $(disabled ? 'span.codicon.codicon-circle-slash' : 'span.codicon.codicon-check'));
			glyph.setAttribute('aria-hidden', 'true');
			append(status, $('span')).textContent = disabled ? this.text.statusDisabled : this.text.statusInstalled;
		}
		// Бейдж «Плагин» бесполезен (одинаков у всех) — оставляем только у наборов скилов.
		if (item.kind !== 'plugin') {
			const badge = append(headerRow, $('span.aura-market-item-badge'));
			badge.textContent = this.text.skillsetBadge;
			badge.classList.add('badge-skillset');
		}

		append(card, $('.aura-market-card-desc')).textContent = item.description;

		const actions = append(card, $('.aura-market-card-actions'));
		if (!installed) {
			const installBtn = append(actions, $('button.aura-market-install')) as HTMLButtonElement;
			installBtn.textContent = this.text.install;
			this.renderDisposables.add(addDisposableListener(installBtn, EventType.CLICK, () => { void this.install(item, installBtn); }));
		} else if (disabled) {
			const enableBtn = append(actions, $('button.aura-market-install')) as HTMLButtonElement;
			enableBtn.textContent = this.text.enable;
			this.renderDisposables.add(addDisposableListener(enableBtn, EventType.CLICK, () => { void this.enable(item, enableBtn); }));
			const uninstallBtn = append(actions, $('button.aura-market-btn-ghost.aura-market-btn-danger')) as HTMLButtonElement;
			uninstallBtn.textContent = this.text.uninstall;
			this.renderDisposables.add(addDisposableListener(uninstallBtn, EventType.CLICK, () => { void this.uninstall(item, card); }));
		} else {
			const disableBtn = append(actions, $('button.aura-market-btn-ghost')) as HTMLButtonElement;
			disableBtn.textContent = this.text.disable;
			this.renderDisposables.add(addDisposableListener(disableBtn, EventType.CLICK, () => { void this.disable(item, disableBtn); }));
			const uninstallBtn = append(actions, $('button.aura-market-btn-ghost.aura-market-btn-danger')) as HTMLButtonElement;
			uninstallBtn.textContent = this.text.uninstall;
			this.renderDisposables.add(addDisposableListener(uninstallBtn, EventType.CLICK, () => { void this.uninstall(item, card); }));
		}

		if (item.docs || marketOpenCommands.has(item.id)) {
			const docsBtn = append(actions, $('button.aura-market-btn-ghost')) as HTMLButtonElement;
			append(docsBtn, $('span.codicon.codicon-book'));
			append(docsBtn, $('span')).textContent = this.text.docs;
			docsBtn.classList.add('market-card-docs');
			this.renderDisposables.add(addDisposableListener(docsBtn, EventType.CLICK, () => { this.returnControl = docsBtn; this.openGuide(item.id, 'guide'); }));
		}

	}

	private rememberPage(): void {
		const state = this.pageState;
		this.marketStorage.store(MARKET_PAGE_KEY, state ? JSON.stringify({ itemId: state.itemId, tab: state.tab, section: state.section }) : undefined, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	openGuide(itemId: string, tab: MarketTab = 'guide', section?: string, focus = true): void {
		if (!this.rootEl || !auraMarketItems(this.languageService.language).some(item => item.id === itemId)) { return; }
		if (!this.pageState) { this.catalogScroll = this.catalog.scrollTop; }
		this.pageState = { itemId, tab, section };
		this.catalog.hidden = true;
		this.detailsPage.hidden = false;
		this.detailsPage.scrollTop = 0;
		this.renderDetails(focus, Boolean(section));
		this.rememberPage();
	}

	private closeGuide(): void {
		const id = this.pageState?.itemId;
		const previous = this.returnControl;
		this.pageState = undefined;
		this.returnControl = undefined;
		this.rememberPage();
		this.details.clear();
		this.detailsPage.hidden = true;
		this.catalog.hidden = false;
		this.catalog.scrollTop = this.catalogScroll;
		this.moveSegmentPill(undefined, false);
		const card = Array.from(this.listEl.children).find(el => (el as HTMLElement).dataset.itemId === id);
		const result = previous?.dataset.guideResult && Array.from(this.listEl.querySelectorAll<HTMLElement>('[data-guide-result]')).find(el => el.dataset.guideResult === previous.dataset.guideResult);
		const control = previous?.isConnected ? previous : result || card?.querySelector<HTMLElement>(previous?.classList.contains('market-card-docs') ? '.market-card-docs' : '.market-card-open');
		(control ?? this.searchEl).focus({ preventScroll: true });
	}

	private renderDetails(focus = false, restore = false): void {
		const state = this.pageState;
		const lang = this.languageService.language;
		const item = state && auraMarketItems(lang).find(candidate => candidate.id === state.itemId);
		if (!state || !item) { return; }
		const t = (ru: string, en: string) => lang === 'ru' ? ru : en;
		this.details.render(item, lang, state, {
			back: () => this.closeGuide(), icon: host => this.renderItemIcon(host, item, true), focus, restore,
			language: (host, listen) => {
				const select = append(host, $('select.aura-market-lang-select')) as HTMLSelectElement;
				select.setAttribute('aria-label', t('Язык руководства', 'Guide language'));
				for (const code of AURA_LANGUAGES) {
					const option = append(select, $('option')) as HTMLOptionElement;
					option.value = code; option.textContent = AURA_LANGUAGE_LABELS[code][lang];
				}
				select.value = this.languageService.setting;
				listen.add(addDisposableListener(select, EventType.CHANGE, () => { void this.configurationService.updateValue(AURA_LANGUAGE_SETTING, normalizeAuraLanguage(select.value), ConfigurationTarget.USER); }));
			},
			actions: (host, listen) => {
				const installed = this.isInstalled(item);
				const disabled = this.isDisabled(item);
				const command = marketOpenCommands.get(item.id);
				const add = (label: string, primary: boolean, action: (btn: HTMLButtonElement) => void) => {
					const btn = append(host, $(primary ? 'button.aura-market-install' : 'button.aura-market-btn-ghost')) as HTMLButtonElement;
					btn.textContent = label;
					listen.add(addDisposableListener(btn, EventType.CLICK, () => action(btn)));
				};
				if (!installed) { add(this.text.install, true, btn => { void this.install(item, btn); }); }
				else if (disabled) { add(this.text.enable, true, btn => { void this.enable(item, btn); }); }
				else if (command) {
					const label = item.id === 'aura-kotlin' ? 'Android Doctor' : item.id === 'aura-harness' ? t('Статус установки', 'Installation status') : t('Открыть', 'Open');
					add(label, true, () => { void this.commandService.executeCommand(command).catch(() => this.notificationService.warn(t('Действие недоступно в этой сборке.', 'This action is unavailable in this build.'))); });
				}
				if (installed) {
					const status = append(host, $('span.market-details-meta'));
					status.textContent = disabled ? this.text.statusDisabled : this.text.statusInstalled;
					if (!disabled) { add(this.text.disable, false, btn => { void this.disable(item, btn); }); }
				}
			},
		});
	}

	override layout(dimension: Dimension): void {
		// Сетка резиновая; переставляем только подложку сегмент-контрола без анимации.
		void dimension;
		this.moveSegmentPill(undefined, false);
	}
}
