/*---------------------------------------------------------------------------------------------
 *  Aura Market — регистрация: иконка магазина слева, вкладка по центру.
 *  Клик по иконке слева сразу открывает центральную вкладку (сайдбар закрывается).
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { IEditorFactoryRegistry, EditorExtensions } from '../../../common/editor.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAuraPluginService } from '../common/auraPluginService.js';
import { AURA_MARKET_ITEMS } from '../common/auraMarketCatalog.js';
import { AuraMarketEditorPane } from './auraMarketEditorPane.js';
import { AuraMarketEditorInput, AuraMarketEditorInputSerializer } from './auraMarketEditorInput.js';

export const AURA_MARKET_OPEN_COMMAND_ID = 'auraMarket.open';
export const AURA_MARKET_VIEW_CONTAINER_ID = 'workbench.view.auraMarket';
const AURA_MARKET_LAUNCHER_VIEW_ID = 'auraMarket.launcher';

// Иконка магазина (упаковка/витрина)
export const auraMarketViewIcon = registerIcon('aura-market-view-icon', Codicon.package, localize('auraMarketViewIcon', 'View icon of the Market view container.'));

// --- Центральная вкладка ---
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AuraMarketEditorPane, AuraMarketEditorPane.ID, localize('auraMarketEditor', "Маркет")),
	[new SyncDescriptor(AuraMarketEditorInput)]
);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(AuraMarketEditorInput.ID, AuraMarketEditorInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: AURA_MARKET_OPEN_COMMAND_ID,
			title: localize2('auraMarket.open', "Маркет: Открыть маркет"),
			category: localize2('auraMarket.category', "Маркет"),
			f1: true,
		});
	}
	override run(accessor: ServicesAccessor): void {
		const editorService = accessor.get(IEditorService);
		const instantiationService = accessor.get(IInstantiationService);
		void editorService.openEditor(instantiationService.createInstance(AuraMarketEditorInput), { pinned: true });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'auraMarket.openGuide', title: localize2('auraMarket.openGuide', 'Open Market Guide'), f1: false });
	}
	override async run(accessor: ServicesAccessor, itemId?: unknown, section?: unknown): Promise<void> {
		if (typeof itemId !== 'string' || !AURA_MARKET_ITEMS.some(item => item.id === itemId)) { return; }
		const editor = accessor.get(IEditorService);
		const instantiation = accessor.get(IInstantiationService);
		const pane = await editor.openEditor(instantiation.createInstance(AuraMarketEditorInput), { pinned: true });
		if (pane instanceof AuraMarketEditorPane) { pane.openGuide(itemId, 'guide', typeof section === 'string' ? section : undefined); }
	}
});

// --- Иконка слева: клик = сразу открыть вкладку и закрыть пустой сайдбар ---
class AuraMarketLauncherViewPane extends ViewPane {
	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ICommandService private readonly commandService: ICommandService,
		@IViewsService private readonly viewsService: IViewsService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		// Сразу открываем вкладку маркета и закрываем пустой сайдбар
		void this.commandService.executeCommand(AURA_MARKET_OPEN_COMMAND_ID);
		void this.viewsService.closeViewContainer(AURA_MARKET_VIEW_CONTAINER_ID);
	}
}

const auraMarketContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer({
	id: AURA_MARKET_VIEW_CONTAINER_ID,
	title: localize2('auraMarket', "Маркет"),
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [AURA_MARKET_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	icon: auraMarketViewIcon,
	hideIfEmpty: false,
	order: 6,
}, ViewContainerLocation.Sidebar, { doNotRegisterOpenCommand: true });

Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry).registerViews([{
	id: AURA_MARKET_LAUNCHER_VIEW_ID,
	name: localize2('auraMarket.launcher', "Маркет"),
	containerIcon: auraMarketViewIcon,
	ctorDescriptor: new SyncDescriptor(AuraMarketLauncherViewPane),
	canToggleVisibility: true,
	canMoveView: true,
}], auraMarketContainer);

/**
 * Context keys `auraPlugin.<id>.enabled` привязываются с раннего старта: на них
 * завязаны when-клаузы вьюх плагинов-расширений (например aura-kotlin), поэтому
 * иконка такого плагина скрывается/возвращается при отключении/включении
 * без перезагрузки окна. Без привязки ключ был бы undefined и вьюха пропадала бы
 * даже у включённого плагина.
 */
class AuraMarketPluginKeysContribution extends Disposable {

	static readonly ID = 'workbench.contrib.auraMarketPluginKeys';

	constructor(
		@IAuraPluginService pluginService: IAuraPluginService,
	) {
		super();
		for (const item of AURA_MARKET_ITEMS) {
			pluginService.enabledWhen(item.id);
		}
	}
}

registerWorkbenchContribution2(AuraMarketPluginKeysContribution.ID, AuraMarketPluginKeysContribution, WorkbenchPhase.BlockRestore);
