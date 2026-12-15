// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
require('../js/core.js');
const UM = globalThis.UntrackMe;

const url = (u, o) => UM.cleanUrl(u, o).url;
const txt = (t, o) => UM.cleanText(t, o).text;

test('strips campaign parameters and keeps the rest untouched', () => {
	assert.equal(url('https://example.com/a?utm_source=chatgpt.com'), 'https://example.com/a');
	assert.equal(url('https://example.com/a?id=5&utm_medium=x&q=a%20b+c&fbclid=1#top'), 'https://example.com/a?id=5&q=a%20b+c#top');
	assert.equal(url('https://example.com/?utm_anything_new=1&b=2'), 'https://example.com/?b=2');
	assert.equal(url('https://example.com/a?b=1'), 'https://example.com/a?b=1');
	assert.equal(url('not a url'), 'not a url');
	assert.equal(url('mailto:a@b.c?utm_source=x'), 'mailto:a@b.c?utm_source=x');
});

test('site-specific parameters only apply on their site', () => {
	assert.equal(url('https://www.youtube.com/watch?v=abc&si=XYZ&t=42'), 'https://www.youtube.com/watch?v=abc&t=42');
	assert.equal(url('https://x.com/u/status/1?s=20&t=abc'), 'https://x.com/u/status/1');
	assert.equal(url('https://example.com/?si=1&t=2&s=3'), 'https://example.com/?si=1&t=2&s=3');
	assert.equal(url('https://www.amazon.com/dp/B000/ref=sr_1_1?crid=1&th=1&pd_rd_r=x'), 'https://www.amazon.com/dp/B000?th=1');
});

test('unwraps click-logging redirectors', () => {
	assert.equal(url('https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fp%3Fa%3D1%26utm_source%3Dg&sa=D'), 'https://example.com/p?a=1');
	assert.equal(url('https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2F%3Ffbclid%3Dabc&h=x'), 'https://example.com/');
	assert.equal(url('https://www.google.com/url?q=/relative'), 'https://www.google.com/url?q=/relative');
	assert.equal(url('https://www.google.com/url?q=javascript%3Aalert(1)'), 'https://www.google.com/url?q=javascript%3Aalert(1)');
});

test('custom parameters and allow-listed sites', () => {
	assert.equal(url('https://example.com/?zz=1&a=2', { customParams: ['zz'] }), 'https://example.com/?a=2');
	assert.equal(url('https://sub.example.com/?utm_source=1', { allowSites: ['example.com'] }), 'https://sub.example.com/?utm_source=1');
});

test('diffRemoved recognises only pure tracker removals', () => {
	assert.deepEqual(UM.diffRemoved('https://a.com/p?x=1&utm_source=n&fbclid=2', 'https://a.com/p?x=1'), ['utm_source', 'fbclid']);
	assert.deepEqual(UM.diffRemoved('https://a.com/p?x=1', 'https://a.com/p'), []);
	assert.deepEqual(UM.diffRemoved('https://a.com/p?utm_source=n', 'https://a.com/other'), []);
	assert.deepEqual(UM.diffRemoved('https://a.com/p?utm_source=n', 'https://a.com/p?y=2'), []);
	// Chrome's removeParams turns a bare "x" into "x=" and an empty pair into "="
	assert.deepEqual(UM.diffRemoved('https://a.com/p?x&utm_source&y=', 'https://a.com/p?x=&y='), ['utm_source']);
	assert.deepEqual(UM.diffRemoved('https://a.com/p?a=1&&b=2&fbclid=3', 'https://a.com/p?a=1&=&b=2'), ['fbclid']);
	assert.deepEqual(UM.diffRemoved('https://a.com/p?x&utm_source=n', 'https://a.com/p?z='), []);
});

test('removes invisible characters', () => {
	assert.equal(txt('he\u200Bllo\u2060 wor\uFEFFld\u00AD'), 'hello world');
	assert.equal(txt('a\u200Db\u200Cc'), 'abc');
	// ASCII smuggled in Unicode tag characters
	assert.equal(txt('hi' + String.fromCodePoint(0xE0068, 0xE0069) + '!'), 'hi!');
	// bytes hidden in variation selectors after an emoji
	assert.equal(txt('\u{1F600}' + String.fromCodePoint(0xE0101, 0xE0102, 0xE0103)), '\u{1F600}');
	assert.equal(txt('a\uFE01\uFE02\uFE03b'), 'ab');
	assert.equal(txt('abc\u202Edef'), 'abcdef');
});

test('keeps characters that carry meaning', () => {
	const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
	const rainbow = '\u{1F3F3}\uFE0F\u200D\u{1F308}';
	const scotland = '\u{1F3F4}' + String.fromCodePoint(0xE0067, 0xE0062, 0xE0073, 0xE0063, 0xE0074, 0xE007F);
	const persian = '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645';
	const hindi = '\u0915\u094D\u200D\u0937';
	for (const s of [family, rainbow, scotland, persian, hindi, '\u2764\uFE0F', 'plain text\nwith lines']) {
		assert.equal(txt(s), s);
		assert.equal(UM.cleanText(s).changed, false);
	}
	assert.equal(txt('\u05E9\u05DC\u05D5\u05DD\u200F!'), '\u05E9\u05DC\u05D5\u05DD\u200F!'); // RTL mark in RTL text
});

test('normalises odd spaces and hyphens', () => {
	assert.equal(txt('10\u202Fkm and\u00A0more\u2009here non\u2011breaking'), '10 km and more here non-breaking');
	assert.equal(txt('a\u00A0b', { spaces: false }), 'a\u00A0b');
});

test('removes leaked citation markers', () => {
	assert.equal(txt('Fact one. :contentReference[oaicite:0]{index=0}'), 'Fact one.');
	assert.equal(txt('Fact two \u30104\u2020source\u3011.'), 'Fact two.');
	assert.equal(txt('Fact \uE200cite\uE202turn0search1\uE202turn0news2\uE201 here'), 'Fact  here');
	assert.equal(txt('Fact citeturn0search1turn0news2.'), 'Fact.');
	assert.equal(txt('[cite_start]Gemini says so [cite: 1, 2].'), 'Gemini says so.');
	assert.equal(txt('Deep [citation:3] seek'), 'Deep seek');
	assert.equal(txt('Claims <cite index="1-2">the sky is blue</cite>.'), 'Claims the sky is blue.');
	assert.equal(txt('Grok <grok:render type="render_inline_citation"><argument name="citation_id">1</argument></grok:render>.'), 'Grok .');
	assert.equal(txt('It grows [1][2]. Next [3, 4]', { numeric: true }), 'It grows. Next');
	assert.equal(txt('It grows [1].'), 'It grows [1].');
});

test('cleans links inside text', () => {
	assert.equal(txt('See https://example.com/a?utm_source=chatgpt.com.'), 'See https://example.com/a.');
	assert.equal(txt('[doc](https://example.com/a?x=1&utm_source=chatgpt.com)'), '[doc](https://example.com/a?x=1)');
	assert.equal(txt('https://en.wikipedia.org/wiki/A_(b)?utm_source=openai'), 'https://en.wikipedia.org/wiki/A_(b)');
	const r = UM.cleanText('a https://a.com/?fbclid=1 b https://b.com/?gclid=2');
	assert.equal(r.counts.links, 2);
});

test('plain punctuation is opt-in', () => {
	assert.equal(txt('\u201CHi\u201D \u2014 it\u2019s\u2026'), '\u201CHi\u201D \u2014 it\u2019s\u2026');
	assert.equal(txt('\u201CHi\u201D\u2014it\u2019s\u2026', { punct: true }), '"Hi" - it\'s...');
});

test('cleaning is idempotent and reports counts', () => {
	const dirty = 'A\u200B b\u202Fc :contentReference[oaicite:1]{index=1} https://a.com/?utm_source=x';
	const once = UM.cleanText(dirty);
	assert.deepEqual(once.counts, { hidden: 1, spaces: 1, citations: 1, links: 1, punct: 0 });
	assert.equal(UM.cleanText(once.text).changed, false);
	assert.equal(UM.describe(once.counts), '1 hidden character, 1 odd space, 1 citation marker, 1 tracked link');
});

test('settings are normalised', () => {
	const s = UM.withDefaults({ enabled: 'yes', copyMode: 'bogus', allowSites: ['https://www.Example.com/path', 'bad host'], customParams: ['foo=1', 'a b'] });
	assert.equal(s.enabled, true);
	assert.deepEqual(UM.withDefaults({ customParams: { a: 1 }, allowSites: 'x' }).customParams, []);
	assert.equal(s.copyMode, 'ai');
	assert.deepEqual(s.allowSites, ['example.com']);
	assert.deepEqual(s.customParams, ['foo']);
	assert.equal(UM.copyApplies(s, 'chatgpt.com'), true);
	assert.equal(UM.copyApplies(s, 'news.example.org'), false);
	assert.equal(UM.copyApplies(UM.withDefaults({ copyMode: 'all' }), 'news.example.org'), true);
});

test('builds valid-looking network rules', () => {
	const rules = UM.buildRules(UM.withDefaults({ stripReferrer: true, sendGPC: true, blockPings: true, allowSites: ['example.com'], customParams: ['zz'] }));
	const ids = rules.map((r) => r.id);
	assert.equal(new Set(ids).size, ids.length);
	assert.equal(rules.length, 1 + UM.SITE_RULES.length + 3);
	assert.ok(rules[0].action.redirect.transform.queryTransform.removeParams.includes('zz'));
	assert.deepEqual(rules[0].condition.excludedRequestDomains, ['example.com']);
	assert.deepEqual(UM.buildRules(UM.withDefaults({ stripParams: false })), []);
});
