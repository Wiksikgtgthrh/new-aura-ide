/*---------------------------------------------------------------------------------------------
 *  API Keys — тесты правил для чат-агента.
 *  Правила склеиваются в один системный промпт: проект, дом, ядро харнесса.
 *  Проверяем порядок, обрезку по лимиту и стиль обращения «сэр».
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { composeRules, homeRulesCandidates, harnessCoreCandidates, projectRulesCandidates, MAX_RULES_CHARS } from '../../common/auraApiRules.js';
import { buildChatSystemPrompt } from '../../common/auraApiChatTools.js';

suite('auraApi — правила для чата', () => {

	test('склейка сохраняет порядок и подписи источников', () => {
		const text = composeRules([
			{ label: 'проект: AGENTS.md', text: 'правила проекта' },
			{ label: 'личные правила владельца (~/AGENTS.md)', text: 'правила дома' },
		]);

		assert.ok(text.indexOf('правила проекта') < text.indexOf('правила дома'), 'проект идёт перед домом');
		assert.match(text, /### проект: AGENTS\.md/);
		assert.match(text, /### личные правила владельца/);
	});

	test('пустые источники выбрасываются', () => {
		const text = composeRules([
			{ label: 'a', text: '   ' },
			{ label: 'b', text: 'есть текст' },
			{ label: 'c', text: '' },
		]);

		assert.ok(text.includes('есть текст'));
		assert.ok(!text.includes('### a'));
		assert.ok(!text.includes('### c'));
	});

	test('большой файл обрезается по лимиту и говорит об этом', () => {
		const huge = 'x'.repeat(MAX_RULES_CHARS * 2);
		const text = composeRules([{ label: 'проект: AGENTS.md', text: huge }]);

		assert.ok(text.length <= MAX_RULES_CHARS + 200, `лимит не превышен: ${text.length}`);
		assert.match(text, /обрезано/);
	});

	test('пути кандидатов: проект, дом и харнесс', () => {
		assert.deepEqual(projectRulesCandidates('C:\\proj'), ['C:\\proj/AGENTS.md', 'C:\\proj/.github/copilot-instructions.md']);
		assert.deepEqual(projectRulesCandidates(undefined), []);
		assert.deepEqual(harnessCoreCandidates('C:\\Users\\me\\.agent-harness'), ['C:\\Users\\me\\.agent-harness/harness/core.txt', 'C:\\Users\\me\\.agent-harness/AGENTS.md']);
		assert.deepEqual(homeRulesCandidates('C:\\Users\\me'), ['C:\\Users\\me/AGENTS.md']);
	});

	test('промпт начинается со стиля «сэр» и включает правила', () => {
		const prompt = buildChatSystemPrompt({
			toolNames: ['read_file'],
			rulesText: '### проект: AGENTS.md\nне создавай README',
			harnessCore: 'веб-ресёрч первым',
		});

		assert.ok(prompt.indexOf('«сэр»') >= 0, 'стиль обращения задан');
		assert.ok(prompt.indexOf('«сэр»') < prompt.indexOf('Правила харнесса'), 'стиль стоит раньше правил');
		assert.match(prompt, /Правила харнесса/);
		assert.match(prompt, /веб-ресёрч первым/);
		assert.match(prompt, /Правила пользователя \(AGENTS\.md\)/);
		assert.match(prompt, /не создавай README/);
	});
});
