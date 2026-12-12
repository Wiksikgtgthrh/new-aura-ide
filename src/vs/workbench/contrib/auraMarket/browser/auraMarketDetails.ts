/*---------------------------------------------------------------------------------------------
 *  Market details and guide navigation.
 *--------------------------------------------------------------------------------------------*/
import { $, append, addDisposableListener, EventType } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import type { IAuraMarketItem } from '../common/auraMarketCatalog.js';
import { marketGuide, searchMarketGuide } from '../common/auraMarketGuides.js';
import type { AuraResolvedLanguage } from '../../auraI18n/common/auraLanguage.js';

export type MarketTab = 'overview' | 'guide' | 'versions';
export interface IMarketPageState {
	readonly itemId: string;
	tab: MarketTab;
	section?: string;
	query?: string;
}

export const marketOpenCommands = new Map<string, string>([
	['api-keys', 'apiKeys.openManager'], ['aura-kotlin', 'auraKotlin.androidDoctor'], ['aura-team', 'auraTeam.open'],
	['aura-serverkit', 'auraServerkit.openDashboard'], ['aura-orca', 'auraOrca.open'],
	['langgraph-orchestrator', 'auraOrchestrator.open'], ['aura-harness', 'auraHarness.status'],
]);

export class AuraMarketDetails extends Disposable {
	private readonly view = this._register(new DisposableStore());
	private readonly results = this._register(new DisposableStore());

	constructor(private readonly page: HTMLElement, private readonly copy: (text: string) => Promise<void>, private readonly remember: () => void) { super(); }

	clear(): void {
		this.view.clear();
		this.results.clear();
		this.page.replaceChildren();
	}

	render(item: IAuraMarketItem, lang: AuraResolvedLanguage, state: IMarketPageState, options: {
		back: () => void; icon: (host: HTMLElement) => void; actions: (host: HTMLElement, listen: DisposableStore) => void;
		language: (host: HTMLElement, listen: DisposableStore) => void; focus?: boolean; restore?: boolean;
	}): void {
		this.view.clear();
		this.results.clear();
		this.page.replaceChildren();
		const t = (ru: string, en: string) => lang === 'ru' ? ru : en;
		const { sections, fallback } = marketGuide(item, lang);
		const button = (host: HTMLElement, label: string, action: () => void, store = this.view): HTMLButtonElement => {
			const el = append(host, $('button.aura-market-btn-ghost')) as HTMLButtonElement;
			el.type = 'button';
			el.textContent = label;
			store.add(addDisposableListener(el, EventType.CLICK, action));
			return el;
		};
		const top = append(this.page, $('.market-details-top'));
		button(top, t('← Каталог', '← Catalog'), options.back);
		options.language(top, this.view);
		const header = append(this.page, $('header.market-details-header'));
		options.icon(header);
		const identity = append(header, $('.market-details-identity'));
		const title = append(identity, $('h1'));
		title.textContent = item.name;
		title.tabIndex = -1;
		append(identity, $('p.market-details-meta')).textContent = [item.author, item.version && `${t('Версия в Маркете', 'Market version')} ${item.version}`, item.size].filter(Boolean).join(' · ');
		const actions = append(this.page, $('.market-details-actions'));
		options.actions(actions, this.view);
		const navigation = append(this.page, $('nav.market-details-tabs'));
		navigation.setAttribute('aria-label', t('Страница плагина', 'Plugin page'));
		const tabs: [MarketTab, string][] = [['overview', t('Обзор', 'Overview')], ['guide', t('Руководство', 'Guide')]];
		if (item.versions?.length) { tabs.push(['versions', t('Что нового', 'What’s new')]); }
		if (!tabs.some(([id]) => id === state.tab)) { state.tab = 'overview'; }
		const openTab = (tab: MarketTab): void => {
			if (tab === state.tab) { return; }
			state.tab = tab;
			this.remember();
			this.render(item, lang, state, { ...options, focus: true, restore: false });
		};
		for (const [id, label] of tabs) {
			const tab = button(navigation, label, () => openTab(id));
			if (state.tab === id) { tab.setAttribute('aria-current', 'page'); }
		}
		if (options.focus) { this.page.scrollTop = 0; title.focus({ preventScroll: true }); }

		if (state.tab === 'overview') {
			const body = append(this.page, $('article.market-details-article'));
			append(body, $('p')).textContent = item.description;
			if (item.sizeNote) { append(body, $('p.market-details-note')).textContent = item.sizeNote; }
			if (sections.length) { button(body, t('Читать руководство', 'Read the guide'), () => openTab('guide')); }
			return;
		}
		if (state.tab === 'versions') {
			const versions = append(this.page, $('article.market-details-article'));
			for (const release of item.versions ?? []) {
				const block = append(versions, $('section.aura-market-version'));
				const head = append(block, $('.aura-market-version-head'));
				append(head, $('h2.aura-market-version-num')).textContent = `v${release.version}`;
				if (release.version === item.version) { append(head, $('span.aura-market-version-latest')).textContent = t('последняя', 'latest'); }
				append(head, $('span.aura-market-version-date')).textContent = release.date;
				const notes = append(block, $('ul.aura-market-version-log'));
				for (const entry of release.changelog) { append(notes, $('li')).textContent = entry; }
			}
			return;
		}
		if (!sections.length) { append(this.page, $('p')).textContent = t('Руководства пока нет.', 'No guide is available yet.'); return; }
		const grid = append(this.page, $('.market-guide-grid'));
		const sidebar = append(grid, $('aside.market-guide-side'));
		const search = append(sidebar, $('input.aura-market-search-input.market-guide-search')) as HTMLInputElement;
		search.type = 'search';
		search.value = state.query ?? '';
		search.placeholder = t('Поиск в руководстве', 'Search this guide');
		search.setAttribute('aria-label', search.placeholder);
		const results = append(sidebar, $('.market-guide-results'));
		const status = append(results, $('p.market-guide-status'));
		status.setAttribute('role', 'status');
		const matches = append(results, $('.market-guide-matches'));
		const toc = append(sidebar, $('details.market-guide-toc')) as HTMLDetailsElement;
		append(toc, $('summary')).textContent = t('Разделы', 'Contents');
		const syncToc = () => {
			const value = grid.clientWidth >= 650;
			if (toc.dataset.wide !== String(value)) { toc.dataset.wide = String(value); toc.open = value; }
		};
		syncToc();
		const resize = new ResizeObserver(syncToc);
		resize.observe(this.page);
		this.view.add({ dispose: () => resize.disconnect() });
		const article = append(grid, $('article.market-details-article'));
		if (fallback) { append(article, $('p.market-details-note')).textContent = t('Исходная документация; язык зависит от доступного перевода.', 'Original documentation; language depends on translation availability.'); }
		const headings = new Map<string, HTMLElement>();
		const links = new Map<string, HTMLButtonElement>();
		const mark = (id: string): void => {
			if (state.section !== id) { state.section = id; this.remember(); }
			for (const [key, link] of links) { if (key === id) { link.setAttribute('aria-current', 'location'); } else { link.removeAttribute('aria-current'); } }
		};
		let jumpScrollTop: number | undefined;
		const jump = (id: string, focus = true): void => {
			const heading = headings.get(id);
			if (!heading) { return; }
			if (focus && toc.dataset.wide === 'false') { toc.open = false; }
			this.page.scrollTop += heading.getBoundingClientRect().top - this.page.getBoundingClientRect().top - 20;
			jumpScrollTop = this.page.scrollTop;
			mark(id);
			if (focus) { heading.focus({ preventScroll: true }); }
		};
		for (const section of sections) {
			links.set(section.id, button(toc, section.title, () => jump(section.id)));
			const block = append(article, $('section.market-guide-section'));
			const heading = append(block, $('h2'));
			heading.tabIndex = -1;
			heading.textContent = section.title;
			heading.dataset.section = section.id;
			headings.set(section.id, heading);
			const content = append(block, $('.aura-market-docs-body.rendered-markdown'));
			this.view.add(renderMarkdown(new MarkdownString(section.markdown, { isTrusted: false }), { actionHandler: href => {
				if (href.startsWith('#')) { jump(href.slice(1)); }
			} }, content));
			for (const pre of content.querySelectorAll('pre')) {
				const snippet = pre.querySelector('code')?.textContent ?? pre.textContent ?? '';
				const copied = t('Скопировано', 'Copied');
				const control = button(block, t('Копировать', 'Copy'), () => { void this.copy(snippet.trimEnd()).then(() => { control.textContent = copied; }, () => { control.textContent = t('Не удалось скопировать', 'Copy failed'); }); });
				control.classList.add('market-guide-copy');
				pre.before(control);
			}
		}
		this.view.add(addDisposableListener(this.page, EventType.SCROLL, () => {
			if (this.page.scrollTop === jumpScrollTop) { return; }
			jumpScrollTop = undefined;
			const top = this.page.getBoundingClientRect().top + 22;
			let current = sections[0].id;
			for (const [id, heading] of headings) { if (heading.getBoundingClientRect().top <= top) { current = id; } }
			if (this.page.scrollTop > 0 && this.page.scrollHeight - this.page.clientHeight - this.page.scrollTop < 2) { current = sections[sections.length - 1].id; }
			mark(current);
		}));
		const updateResults = () => {
			this.results.clear();
			matches.replaceChildren();
			state.query = search.value;
			results.hidden = !search.value.trim();
			const found = searchMarketGuide(sections, search.value);
			status.textContent = results.hidden ? '' : found.length ? t(`Найдено: ${found.length}`, `${found.length} matches`) : t('Ничего не найдено', 'No matches');
			for (const result of found) {
				const link = button(matches, result.section.title, () => jump(result.section.id), this.results);
				append(link, $('small')).textContent = result.excerpt;
			}
		};
		this.view.add(addDisposableListener(search, EventType.INPUT, updateResults));
		updateResults();
		const selected = state.section && headings.has(state.section) ? state.section : sections[0].id;
		mark(selected);
		if (options.restore && state.section) { jump(selected, options.focus); }
	}
}
