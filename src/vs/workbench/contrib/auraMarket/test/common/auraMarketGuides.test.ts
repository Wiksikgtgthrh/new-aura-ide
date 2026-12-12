import assert from 'assert';
import { AURA_MARKET_ITEMS } from '../../common/auraMarketCatalog.js';
import { marketGuide, searchMarketGuide } from '../../common/auraMarketGuides.js';
import { auraMarketItems } from '../../common/auraMarketI18n.js';

suite('Market documentation', () => {
	test('all catalog items have stable unique section IDs in RU and EN', () => {
		for (const item of AURA_MARKET_ITEMS) {
			const translated = auraMarketItems('en').find(entry => entry.id === item.id)!;
			const ru = marketGuide(item, 'ru');
			const en = marketGuide(translated, 'en');
			assert.ok(!ru.fallback && !en.fallback, item.id);
			const ids = ru.sections.map(section => section.id);
			assert.strictEqual(ids[0], 'quick-start', item.id);
			assert.strictEqual(new Set(ids).size, ids.length, item.id);
			assert.deepStrictEqual(ids, en.sections.map(section => section.id), item.id);
			assert.ok([...ru.sections, ...en.sections].every(section => section.title.trim() && section.markdown.trim() && /^[a-z][a-z0-9-]*$/.test(section.id)));
		}
	});

	test('401 is discoverable and the import example is valid JSON', () => {
		const item = AURA_MARKET_ITEMS.find(entry => entry.id === 'api-keys')!;
		for (const lang of ['ru', 'en'] as const) {
			const { sections } = marketGuide(item, lang);
			assert.deepStrictEqual(searchMarketGuide(sections, '401').map(match => match.section.id), ['troubleshooting']);
			assert.deepStrictEqual(searchMarketGuide(sections, '  '), []);
			const sample = /```json\s+([^`]+)```/.exec(sections.find(section => section.id === 'import')!.markdown);
			assert.ok(sample);
			assert.strictEqual(JSON.parse(sample[1])[0].key, 'YOUR_KEY_HERE');
		}
	});

	test('unmigrated items fall back and empty items stay empty', () => {
		const item = { id: 'legacy', name: 'Legacy', kind: 'plugin' as const, description: '' };
		assert.deepStrictEqual(marketGuide(item, 'en').sections, []);
		const legacy = marketGuide({ ...item, docs: 'First\\nSecond' }, 'en');
		assert.strictEqual(legacy.fallback, true);
		assert.strictEqual(legacy.sections[0].markdown, 'First\nSecond');
	});
});
