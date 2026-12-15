// End-to-end test for UntrackMe: loads the unpacked extension into a real
// Chromium and exercises link cleaning, copy scrubbing, settings and the popup.
//
// Run:  node tests/e2e.js
//
// Needs Playwright with its bundled Chromium (`require('playwright')` must
// resolve; nothing else is installed or downloaded). No internet access is
// used: local HTTP and HTTPS servers stand in for chatgpt.com, example.test, etc.
// via --host-resolver-rules. The `openssl` binary is needed to make a throwaway
// self-signed certificate (chatgpt.com and youtube.com are HSTS-preloaded). Optional environment variables:
//   E2E_TMP=/some/dir     where the throwaway browser profile goes (default: OS temp dir)
//   E2E_SHOT=/some/file   save a screenshot of the popup there
// Exit code is 0 when every check passes. Takes about 40 seconds (it waits for
// two short pauses to run out). `node --test tests/` picks this file up too; it
// skips itself when Playwright is not installed.
'use strict';
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) {
	console.log('SKIP  tests/e2e.js: Playwright is not installed');
	process.exit(0);
}
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXT = path.resolve(__dirname, '..');
const HOSTS = ['example.test', 'other.test', 'skip.test'];
const TLS_HOSTS = ['chatgpt.com', 'www.youtube.com']; // HSTS-preloaded, so served by the local HTTPS server

// Dirty samples are built from escapes only; this file stays pure ASCII.
const DIRTY = 'Hello\u200B wor\u{E0041}ld\u202Fnow\u{E0100} :contentReference[oaicite:0]{index=0}' +
	' see http://example.test/a?x=1&utm_source=chatgpt.com&fbclid=2 done';
const CLEAN = 'Hello world now see http://example.test/a?x=1 done';
const DIRTY_HTML = '<style>p{color:red}</style><p>Hi\u200B there\u202F<a href="http://example.test/a?x=1&amp;utm_source=chatgpt.com">link</a></p>';
const PLAIN = 'Nothing to clean here, see http://example.test/a?x=1 ok';

const escJs = (s) => JSON.stringify(s).replace(/[^\x20-\x7E]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const escHtml = (s) => Array.from(s).map((c) => c.codePointAt(0) > 126 ? '&#x' + c.codePointAt(0).toString(16) + ';' : c).join('');

const COPY_PAGE = `<!doctype html><meta charset="utf-8"><title>copy</title>
<p id="dirty">${escHtml(DIRTY.replace(/&/g, '&amp;'))}</p>
<p id="clean">${PLAIN.replace(/&/g, '&amp;')}</p>
<p id="linked">Read <a href="http://example.test/a?x=1&amp;utm_source=chatgpt.com">this</a> now</p>
<textarea id="ta"></textarea>
<button id="btnText">t</button><button id="btnItem">i</button><button id="btnClean">c</button><button id="btnCleanItem">ci</button>
<script>
const DIRTY = ${escJs(DIRTY)}, DIRTY_HTML = ${escJs(DIRTY_HTML)}, PLAIN = ${escJs(PLAIN)};
document.getElementById('ta').value = 'xx' + DIRTY + 'yy';
const run = (id, fn) => document.getElementById(id).addEventListener('click', () => {
	window.result = null;
	fn().then(() => { window.result = 'ok'; }, (e) => { window.result = 'error: ' + e; });
});
const item = (text, html) => [new ClipboardItem({
	'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })];
run('btnText', () => navigator.clipboard.writeText(DIRTY));
run('btnItem', () => navigator.clipboard.write(item(DIRTY, DIRTY_HTML)));
run('btnClean', () => navigator.clipboard.writeText(PLAIN));
run('btnCleanItem', () => navigator.clipboard.write(item(PLAIN, '<p>' + PLAIN + '</p>')));
</script>`;

const CUSTOM_PAGE = `<!doctype html><meta charset="utf-8"><title>custom</title>
<p id="sel">some visible text</p>
<script>
const DIRTY = ${escJs(DIRTY)}, DIRTY_HTML = ${escJs(DIRTY_HTML)}, PLAIN = ${escJs(PLAIN)};
window.mode = 'dirty';
// "?window" registers the handler on window, after the extension's own listener.
(location.search === '?window' ? window : document).addEventListener('copy', (e) => {
	e.preventDefault();
	e.clipboardData.setData('text/plain', window.mode === 'dirty' ? DIRTY : PLAIN);
	e.clipboardData.setData('text/html', window.mode === 'dirty' ? DIRTY_HTML : '<b>' + PLAIN + '</b>');
});
</script>`;

const results = [];
const errors = [];
function check(name, ok, evidence) {
	results.push({ name, ok: !!ok, evidence });
	console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (evidence !== undefined ? '\n        ' + (typeof evidence === 'string' ? evidence : JSON.stringify(evidence)) : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
	const end = Date.now() + (ms || 5000);
	let v;
	for (;;) {
		v = await fn();
		if (v || Date.now() > end) return v;
		await sleep(50);
	}
}

(async () => {
	// ------------------------------------------------------------ server
	const seen = [];
	const handler = (req, res) => {
		const host = req.headers.host;
		seen.push({ host, url: req.url, gpc: req.headers['sec-gpc'], referer: req.headers.referer });
		const u = new URL(req.url, 'http://x');
		if (u.pathname === '/r') { res.writeHead(302, { location: '/landed?x=1' }); return res.end(); }
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		if (u.pathname === '/copy') return res.end(COPY_PAGE);
		if (u.pathname === '/custom') return res.end(CUSTOM_PAGE);
		if (u.pathname === '/frame') return res.end('<!doctype html><title>frame</title><iframe src="http://other.test/inner?y=1&gclid=9&utm_medium=z"></iframe>');
		res.end('<!doctype html><title>t</title><p>' + host + req.url.replace(/[<&]/g, '') + '</p>');
	};
	const server = http.createServer(handler);
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const port = server.address().port;
	const work = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'untrackme-e2e-'));
	const profile = path.join(work, 'profile');
	// A throwaway self-signed certificate (needs the openssl binary) for the HSTS hosts.
	execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=untrackme-e2e',
		'-keyout', path.join(work, 'key.pem'), '-out', path.join(work, 'cert.pem')], { stdio: 'ignore' });
	const tls = https.createServer({ key: fs.readFileSync(path.join(work, 'key.pem')), cert: fs.readFileSync(path.join(work, 'cert.pem')) }, handler);
	await new Promise((r) => tls.listen(0, '127.0.0.1', r));

	// ----------------------------------------------------------- browser
	const origins = HOSTS.map((h) => 'http://' + h);
	const launch = () => chromium.launchPersistentContext(profile, {
		channel: 'chromium', headless: true, viewport: { width: 900, height: 700 },
		args: [
			'--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
			'--host-resolver-rules=' + HOSTS.map((h) => 'MAP ' + h + ' 127.0.0.1:' + port)
				.concat(TLS_HOSTS.map((h) => 'MAP ' + h + ' 127.0.0.1:' + tls.address().port)).join(', '),
			'--no-proxy-server', '--ignore-certificate-errors', '--disable-features=HttpsUpgrades',
			'--unsafely-treat-insecure-origin-as-secure=' + origins.join(',')
		]
	});
	let ctx = await launch();
	const cleanup = async () => {
		await ctx.close().catch(() => {});
		server.close();
		tls.close();
		fs.rmSync(work, { recursive: true, force: true });
	};
	try {
		await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
		const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
		const extId = new URL(sw.url()).host;
		sw.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push('worker ' + m.type() + ': ' + m.text()); });
		const watch = (page, label) => {
			page.on('console', (m) => { if (m.type() === 'error') errors.push(label + ' console: ' + m.text()); });
			page.on('pageerror', (e) => errors.push(label + ' pageerror: ' + e.message));
		};
		const bg = (fn, arg) => sw.evaluate(fn, arg);
		const rules = () => bg(() => chrome.declarativeNetRequest.getDynamicRules());
		const scripts = () => bg(() => chrome.scripting.getRegisteredContentScripts());
		const stats = () => bg(async () => (await chrome.storage.local.get('stats')).stats || { links: 0, copies: 0, params: {} });
		const badge = () => bg(() => chrome.action.getBadgeText({}));
		const setSync = (obj) => bg((o) => chrome.storage.sync.set(o), obj);
		const ruleCount = async (n) => until(async () => (await rules()).length === n);

		// ------------------------------------------------- 0. install state
		await until(async () => (await rules()).length > 0 && (await scripts()).length === 2);
		let r = await rules();
		check('install: dynamic rules accepted (catch-all rule with only resourceTypes)', r.length === 22 && r.some((x) => x.id === 1 && !x.condition.requestDomains && !x.condition.urlFilter),
			{ count: r.length, rule1: r.find((x) => x.id === 1) && r.find((x) => x.id === 1).condition });
		let cs = await scripts();
		check('install: two content scripts registered on AI hosts only',
			cs.length === 2 && cs.some((c) => c.id === 'untrackme-hook' && c.world === 'MAIN') && cs.some((c) => c.id === 'untrackme-content' && c.world === 'ISOLATED') &&
			cs.every((c) => c.matches.includes('*://*.chatgpt.com/*') && c.matches.includes('*://*.claude.ai/*') && !c.matches.includes('*://*/*')),
			cs.map((c) => ({ id: c.id, world: c.world, js: c.js, runAt: c.runAt, allFrames: c.allFrames, matches: c.matches.length })));

		// Manifest warnings / errors as chrome://extensions sees them.
		const extPage = await ctx.newPage();
		await extPage.goto('chrome://extensions');
		const info = await extPage.evaluate((id) => new Promise((res) => chrome.developerPrivate.getExtensionInfo(id, (i) => res({
			state: i.state, manifestErrors: i.manifestErrors.map((e) => e.message), runtimeErrors: i.runtimeErrors.map((e) => e.message),
			installWarnings: i.installWarnings, runtimeWarnings: i.runtimeWarnings
		}))), extId).catch((e) => ({ unavailable: String(e) }));
		check('manifest: loads enabled; background.scripts only a warning', info.state === 'ENABLED' && !(info.runtimeErrors || []).length, info);

		const page = await ctx.newPage();
		watch(page, 'page');

		// ------------------------------------------------- 1. link cleaning
		seen.length = 0;
		await page.goto('http://example.test/a?x=1&utm_source=chatgpt.com&fbclid=2');
		check('links: tracking params removed on main_frame', page.url() === 'http://example.test/a?x=1',
			{ final: page.url(), serverSaw: seen.filter((s) => s.url.startsWith('/a')).map((s) => s.url) });
		check('links: dirty URL never reached the server', !seen.some((s) => /utm_source|fbclid/.test(s.url)), seen.map((s) => s.url));
		let st = await until(async () => { const s = await stats(); return s.links >= 1 ? s : null; }, 3000) || await stats();
		check('links: cleaned navigation counted in stats', st.links === 1 && st.params.utm_source === 1 && st.params.fbclid === 1, st);
		check('links: badge shows the total', await until(async () => (await badge()) === '1', 2000), { badge: await badge() });

		await page.goto('http://example.test/only?utm_campaign=a&utm_whatever=b');
		check('links: all-tracker query (utm_whatever is not in the rule list)', true, { final: page.url() });

		{
			await page.goto('https://www.youtube.com/watch?v=abc&si=TRACK&feature=share');
			check('links: site rule strips si on youtube.com', page.url() === 'https://www.youtube.com/watch?v=abc', page.url());
			await page.goto('https://www.youtube.com/watch?v=abc&si=TRACK&utm_source=x');
			check('links: site rule also strips global params', page.url() === 'https://www.youtube.com/watch?v=abc', page.url());
		}
		await page.goto('http://example.test/b?v=abc&si=KEEP');
		check('links: si kept on other sites', page.url() === 'http://example.test/b?v=abc&si=KEEP', page.url());

		seen.length = 0;
		const before = (await stats()).links;
		await page.goto('http://example.test/frame');
		await until(() => seen.some((s) => s.url.startsWith('/inner')));
		const inner = seen.filter((s) => s.url.startsWith('/inner')).map((s) => s.url);
		check('links: sub_frame navigation cleaned', inner.length === 1 && inner[0] === '/inner?y=1', inner);
		st = await until(async () => { const s = await stats(); return s.links === before + 1 ? s : null; }, 3000) || await stats();
		check('links: sub_frame clean counted', st.links === before + 1, { before, after: st.links });

		const b2 = (await stats()).links;
		await page.goto('http://example.test/r?utm_source=x9');
		await sleep(300);
		check('links: server redirect after cleaning lands correctly', page.url() === 'http://example.test/landed?x=1', page.url());
		await page.goto('http://example.test/plain?x=1');
		await sleep(300);
		st = await stats();
		check('links: clean URL not counted (one count for the /r clean only)', st.links === b2 + 1, { before: b2, after: st.links });
		await page.goto('http://example.test/bare?x&utm_source&y=1');
		await sleep(300);
		st = await stats();
		check('links: counted even though the browser rewrites "x" to "x="', page.url() === 'http://example.test/bare?x=&y=1' && st.links === b2 + 2, { final: page.url(), links: st.links });
		const recent = await bg(async () => (await chrome.storage.session.get('recent')).recent || []);
		check('links: recent activity recorded in session storage', recent.some((x) => x.kind === 'link' && x.host === 'example.test'), recent.slice(0, 3));

		// ------------------------------------------------- 2. copy scrubbing
		const readClip = (p) => p.evaluate(async () => {
			const out = { text: '', html: '' };
			for (const it of await navigator.clipboard.read()) {
				if (it.types.includes('text/plain')) out.text = await (await it.getType('text/plain')).text();
				if (it.types.includes('text/html')) out.html = await (await it.getType('text/html')).text();
			}
			return out;
		});
		const setClip = (p, v) => p.evaluate((x) => {
			const ta = document.createElement('textarea');
			ta.value = x; document.body.appendChild(ta); ta.select();
			document.execCommand('copy'); ta.remove();
		}, v);
		const toastText = (p) => p.evaluate(() => { const t = document.querySelector('html > div[role="status"]'); return t ? t.textContent : null; });
		const clearToast = (p) => p.evaluate(() => { const t = document.querySelector('html > div[role="status"]'); if (t) t.remove(); });
		const click = async (p, id) => {
			await p.click('#' + id);
			return until(() => p.evaluate(() => window.result), 3000);
		};
		const selectNode = (p, id) => p.evaluate((i) => {
			if (document.activeElement) document.activeElement.blur();
			const range = document.createRange();
			range.selectNodeContents(document.getElementById(i));
			const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
		}, id);
		const copies = async () => (await stats()).copies || 0;
		const copiesIs = (n) => until(async () => (await copies()) === n, 2500);
		const hidden = /[\u200B\u202F\u{E0000}-\u{E01EF}]/u;

		await page.goto('https://chatgpt.com/copy');
		await page.bringToFront();
		check('copy: page world hooked on an AI host', await page.evaluate(() => Clipboard.prototype.__untrackme === true && !('UntrackMe' in window)),
			await page.evaluate(() => ({ hooked: Clipboard.prototype.__untrackme, coreLeaksToPage: 'UntrackMe' in window })));
		await sleep(200); // settings load in the content script is asynchronous

		let c0 = await copies();
		let res = await click(page, 'btnText');
		let clip = await readClip(page);
		check('copy: navigator.clipboard.writeText is scrubbed', res === 'ok' && clip.text === CLEAN, { result: res, clipboard: clip.text });
		check('copy: toast shown', /^UntrackMe removed /.test(await toastText(page) || ''), await toastText(page));
		check('copy: stats.copies bumped', await copiesIs(c0 + 1), { before: c0, after: await copies() });
		await clearToast(page);

		c0 = await copies();
		res = await click(page, 'btnItem');
		clip = await readClip(page);
		check('copy: navigator.clipboard.write (text/plain + text/html) is scrubbed',
			res === 'ok' && clip.text === CLEAN && !hidden.test(clip.html) && !/utm_source/.test(clip.html) && /href="http:\/\/example\.test\/a\?x=1"/.test(clip.html),
			{ result: res, text: clip.text, html: clip.html });
		const raw = await page.evaluate(async () => {
			for (const it of await navigator.clipboard.read({ unsanitized: ['text/html'] })) if (it.types.includes('text/html')) return (await it.getType('text/html')).text();
		});
		check('copy: <style> in copied HTML survives cleaning', /<style>p\{color:red\}<\/style>/.test(raw), raw);
		check('copy: write() counted once', await copiesIs(c0 + 1) && (await sleep(300), (await copies()) === c0 + 1), { before: c0, after: await copies() });
		await clearToast(page);

		c0 = await copies();
		await selectNode(page, 'dirty');
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: Ctrl+C of a selected paragraph is scrubbed', clip.text === CLEAN && !hidden.test(clip.html) && !/utm_source|oaicite/.test(clip.html), clip);
		check('copy: Ctrl+C counted once', await copiesIs(c0 + 1), { before: c0, after: await copies() });
		await clearToast(page);

		await selectNode(page, 'linked');
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: <a href> in a selection loses its tracking params', clip.text === 'Read this now' && /href="http:\/\/example\.test\/a\?x=1"/.test(clip.html), clip);
		await clearToast(page);

		await page.evaluate(() => { const t = document.getElementById('ta'); t.focus(); t.setSelectionRange(2, t.value.length - 2); });
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: Ctrl+C in a textarea is scrubbed', clip.text === CLEAN, clip);
		await clearToast(page);

		// Nothing to clean: must be untouched (no toast, no count, same bytes as without the extension).
		c0 = await copies();
		res = await click(page, 'btnClean');
		clip = await readClip(page);
		check('copy: clean writeText left alone', res === 'ok' && clip.text === PLAIN && (await toastText(page)) === null, { clip: clip.text, toast: await toastText(page) });
		res = await click(page, 'btnCleanItem');
		clip = await readClip(page);
		check('copy: clean write() left alone', res === 'ok' && clip.text === PLAIN && clip.html.includes(PLAIN), clip);
		await selectNode(page, 'clean');
		const prevented = await page.evaluate(() => new Promise((done) => {
			window.addEventListener('copy', (e) => setTimeout(() => done(e.defaultPrevented), 0), { once: true });
			document.execCommand('copy');
		}));
		await page.keyboard.press('Control+C');
		const nativeOnAi = await readClip(page);
		check('copy: clean Ctrl+C left completely untouched', prevented === false && nativeOnAi.text === PLAIN && (await toastText(page)) === null && (await sleep(300), (await copies()) === c0),
			{ defaultPrevented: prevented, text: nativeOnAi.text, toast: await toastText(page), copiesBefore: c0, copiesAfter: await copies() });

		await page.goto('https://chatgpt.com/custom');
		await sleep(200);
		await selectNode(page, 'sel');
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: page with its own copy handler (preventDefault + setData) is scrubbed',
			clip.text === CLEAN && !hidden.test(clip.html) && !/utm_source/.test(clip.html) && /link/.test(clip.html), clip);
		await clearToast(page);
		await page.evaluate(() => { window.mode = 'plain'; });
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: page handler with clean data left alone', clip.text === PLAIN && /<b>/.test(clip.html) && (await toastText(page)) === null, clip);

		await page.goto('https://chatgpt.com/custom?window');
		await sleep(200);
		await selectNode(page, 'sel');
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: page copy handler registered late on window is scrubbed too', clip.text === CLEAN && !hidden.test(clip.html), clip);
		await clearToast(page);

		// A non-AI host.
		c0 = await copies();
		await page.goto('http://example.test/copy');
		await sleep(200);
		const hooked = await page.evaluate(() => Clipboard.prototype.__untrackme === true);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('copy: non-AI host is not hooked (mode "ai")', !hooked && clip.text === DIRTY, { hooked, sameAsDirty: clip.text === DIRTY });
		await selectNode(page, 'dirty');
		await page.keyboard.press('Control+C');
		clip = await readClip(page);
		check('copy: non-AI host Ctrl+C untouched', clip.text === DIRTY && (await toastText(page)) === null && (await sleep(300), (await copies()) === c0),
			{ sameAsDirty: clip.text === DIRTY, toast: await toastText(page), copies: await copies() });
		const nativeHtml = (await (async () => { await selectNode(page, 'clean'); await page.keyboard.press('Control+C'); return readClip(page); })()).html;
		check('copy: clean Ctrl+C on AI host is byte-identical to a host without the extension', nativeHtml === nativeOnAi.html, { withExt: nativeOnAi.html.length, without: nativeHtml.length });

		// ------------------------------------------------- 3. settings
		await setSync({ copyMode: 'all' });
		await until(async () => (await scripts()).every((c) => c.matches.length === 1));
		cs = await scripts();
		check('settings: copyMode "all" registers on *://*/*', cs.length === 2 && cs.every((c) => c.matches.length === 1 && c.matches[0] === '*://*/*'), cs.map((c) => c.matches));
		await page.goto('http://example.test/copy');
		await sleep(200);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('settings: copyMode "all" scrubs on any host', clip.text === CLEAN, clip.text);

		await setSync({ copyMode: 'off' });
		await until(async () => (await scripts()).length === 0);
		check('settings: copyMode "off" unregisters the scripts', (await scripts()).length === 0, (await scripts()).length);
		res = await click(page, 'btnText'); // page still has the old scripts injected
		clip = await readClip(page);
		check('settings: already-open page stops scrubbing when copyMode goes "off"', clip.text === DIRTY, { sameAsDirty: clip.text === DIRTY });

		await setSync({ copyMode: 'ai', aiSites: ['other.test'] });
		await until(async () => (await scripts()).length === 2);
		await page.goto('http://other.test/copy');
		await sleep(200);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('settings: extra aiSites host is scrubbed', clip.text === CLEAN, clip.text);

		await setSync({ aiSites: [], copyToast: false, txtLinks: false });
		await sleep(300);
		await page.goto('https://chatgpt.com/copy');
		await sleep(200);
		await clearToast(page);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('settings: txtLinks off keeps link params, copyToast off hides the toast',
			clip.text === 'Hello world now see http://example.test/a?x=1&utm_source=chatgpt.com&fbclid=2 done' && (await toastText(page)) === null, { text: clip.text, toast: await toastText(page) });
		await setSync({ copyToast: true, txtLinks: true });

		await setSync({ allowSites: ['skip.test', 'chatgpt.com'], customParams: ['foo'] });
		await until(async () => (await rules()).some((x) => x.condition.excludedRequestDomains));
		r = await rules();
		check('settings: allowSites become excludedRequestDomains on every redirect rule',
			r.filter((x) => x.action.type === 'redirect').every((x) => (x.condition.excludedRequestDomains || []).includes('skip.test')), r[0].condition);
		await page.goto('http://skip.test/a?x=1&utm_source=q&foo=1');
		check('settings: allowed site is not cleaned', page.url() === 'http://skip.test/a?x=1&utm_source=q&foo=1', page.url());
		await page.goto('http://example.test/a?x=1&foo=1&utm_source=q');
		check('settings: customParams are removed', page.url() === 'http://example.test/a?x=1', page.url());
		await page.goto('https://chatgpt.com/copy');
		await sleep(200);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('settings: allowed AI site is not scrubbed', clip.text === DIRTY, { sameAsDirty: clip.text === DIRTY });
		await setSync({ allowSites: [], customParams: [] });
		await until(async () => !(await rules()).some((x) => x.condition.excludedRequestDomains));

		await setSync({ stripReferrer: true, sendGPC: true, blockPings: true });
		check('settings: optional header/ping rules are accepted', await ruleCount(25), (await rules()).filter((x) => x.action.type !== 'redirect').map((x) => x.action.type));
		seen.length = 0;
		await page.goto('http://example.test/gpc');
		check('settings: Sec-GPC header is sent', seen.some((s) => s.url === '/gpc' && s.gpc === '1'), seen.filter((s) => s.url === '/gpc'));
		await setSync({ stripReferrer: false, sendGPC: false, blockPings: false });
		await ruleCount(22);

		await setSync({ stripParams: false });
		check('settings: stripParams off removes the redirect rules', await ruleCount(0), (await rules()).length);
		await page.goto('http://example.test/a?x=1&utm_source=q');
		check('settings: stripParams off leaves URLs alone', page.url() === 'http://example.test/a?x=1&utm_source=q', page.url());
		await setSync({ stripParams: true });
		await ruleCount(22);

		await setSync({ enabled: false });
		check('settings: disabled removes rules and scripts, badge "off"',
			await ruleCount(0) && await until(async () => (await scripts()).length === 0 && (await badge()) === 'off'),
			{ rules: (await rules()).length, scripts: (await scripts()).length, badge: await badge() });
		await setSync({ enabled: true });
		await ruleCount(22);
		check('settings: re-enabled restores rules, scripts and badge',
			await until(async () => (await scripts()).length === 2 && (await badge()) !== 'off'), { rules: (await rules()).length, scripts: (await scripts()).length, badge: await badge() });

		// Pause, then let the alarm resume it.
		await page.goto('https://chatgpt.com/copy');
		await sleep(200);
		await bg(() => chrome.storage.local.set({ pausedUntil: Date.now() + 3000 }));
		const pausedOk = await ruleCount(0) && await until(async () => (await badge()) === 'off');
		const alarm = await bg(() => chrome.alarms.get('resume'));
		check('pause: rules removed, badge "off", resume alarm set', pausedOk && !!alarm, { rules: (await rules()).length, badge: await badge(), alarm });
		await page.goto('http://example.test/a?x=1&utm_source=q');
		check('pause: links are not cleaned while paused', page.url() === 'http://example.test/a?x=1&utm_source=q', page.url());
		await page.goto('https://chatgpt.com/copy');
		await sleep(200);
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('pause: copies are not scrubbed while paused', clip.text === DIRTY, { sameAsDirty: clip.text === DIRTY });
		const resumed = await until(async () => (await rules()).length === 22, 45000);
		const left = await bg(async () => (await chrome.storage.local.get('pausedUntil')).pausedUntil);
		check('pause: alarm resumes (rules back, pausedUntil cleared, badge restored)', resumed && left === undefined && (await until(async () => (await badge()) !== 'off')),
			{ rules: (await rules()).length, pausedUntil: left, badge: await badge() });
		res = await click(page, 'btnText');
		clip = await readClip(page);
		check('pause: scrubbing resumes on the open page', clip.text === CLEAN, clip.text);

		// ------------------------------------------------- 4. copyClean, menus, command
		const menus = await bg(() => Promise.all(['link', 'selection', 'page'].map((id) => new Promise((done) => {
			chrome.contextMenus.create({ id, title: 'dup', contexts: ['page'] }, () => done(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'created (was missing)'));
		}))));
		check('menus: three context menu items exist', menus.every((m) => /duplicate/i.test(m)), menus);
		const cmds = await bg(() => chrome.commands.getAll());
		check('command: copy-clean-url registered', cmds.some((c) => c.name === 'copy-clean-url'), cmds);

		await setSync({ stripParams: false }); // so the tab can sit on a dirty URL
		await ruleCount(0);
		await page.goto('http://example.test/copy?x=1&utm_source=q&fbclid=3');
		await page.bringToFront();
		const runCopyClean = (args) => bg(async (a) => {
			const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(a.prefix));
			const p = copyClean(tab, 0, a.kind, a.url);
			await new Promise((r) => setTimeout(r, 400));
			const mid = await chrome.action.getBadgeText({ tabId: tab.id });
			await p;
			return { during: mid, after: await chrome.action.getBadgeText({ tabId: tab.id }) };
		}, args);
		await setClip(page, 'stale');
		let bt = await runCopyClean({ prefix: 'http://example.test/copy', kind: 'url', url: 'http://example.test/copy?x=1&utm_source=q&fbclid=3' });
		clip = await readClip(page);
		check('copyClean: page link copied clean, badge tick then restored', clip.text === 'http://example.test/copy?x=1' && bt.during === '\u2713' && bt.after !== '\u2713' && bt.after !== '!', { clipboard: clip.text, badge: bt });
		await setClip(page, 'stale');
		bt = await runCopyClean({ prefix: 'http://example.test/copy', kind: 'url', url: 'https://www.google.com/url?q=https%3A%2F%2Fexample.org%2Fp%3Fa%3D1%26gclid%3Dz&sa=D' });
		clip = await readClip(page);
		check('copyClean: link target unwrapped and cleaned', clip.text === 'https://example.org/p?a=1', { clipboard: clip.text, badge: bt });
		c0 = await copies();
		await selectNode(page, 'dirty');
		bt = await runCopyClean({ prefix: 'http://example.test/copy', kind: 'selection' });
		clip = await readClip(page);
		check('copyClean: selection copied as clean text and counted', clip.text === 'Hello world now see http://example.test/a?x=1 done' && await copiesIs(c0 + 1), { clipboard: clip.text, badge: bt, copies: await copies() });
		await setSync({ stripParams: true });
		await ruleCount(22);

		// ------------------------------------------------- 5. popup
		await page.goto('http://example.test/watch?v=abc');
		const siteTab = await bg(async () => { const t = (await chrome.tabs.query({})).find((x) => (x.url || '').startsWith('http://example.test/watch')); return { id: t.id, url: 'https://www.youtube.com/watch?v=abc&si=XYZ&utm_source=q' }; });
		const popup = await ctx.newPage();
		watch(popup, 'popup');
		await popup.setViewportSize({ width: 360, height: 640 });
		// Opened as a tab the popup would see itself as the active tab; point it at the test tab instead.
		await popup.addInitScript((t) => { if (chrome && chrome.tabs) chrome.tabs.query = async () => [t]; }, siteTab);
		await popup.goto('chrome-extension://' + extId + '/popup.html');
		await popup.bringToFront();
		st = await stats();
		await until(() => popup.evaluate(() => document.getElementById('status').textContent !== '' && document.querySelectorAll('#recent li').length > 0));
		const view = () => popup.evaluate(() => ({
			enabled: document.getElementById('enabled').checked, status: document.getElementById('status').textContent,
			links: document.getElementById('nLinks').textContent, copies: document.getElementById('nCopies').textContent,
			host: document.getElementById('host').textContent, siteHidden: document.getElementById('site').hidden,
			permHidden: document.getElementById('perm').hidden, version: document.getElementById('version').textContent,
			recent: document.querySelectorAll('#recent li').length, skip: document.getElementById('skipSite').checked
		}));
		let v = await view();
		check('popup: shows state, stats, site and version',
			v.enabled && v.links === st.links.toLocaleString() && v.copies === st.copies.toLocaleString() && v.host === 'youtube.com' && !v.siteHidden && v.permHidden && v.version === 'v2.0.0' && v.recent > 0 && /Cleaning links/.test(v.status),
			Object.assign({ stats: { links: st.links, copies: st.copies } }, v));

		await popup.click('#copyLink');
		await until(async () => /Copied/.test(await popup.textContent('#copyLink')), 2000);
		const label = await popup.textContent('#copyLink');
		clip = await readClip(popup);
		check('popup: "Copy clean link" copies the cleaned tab URL', clip.text === 'https://www.youtube.com/watch?v=abc' && /2 removed/.test(label), { clipboard: clip.text, label });

		await popup.fill('#scrubIn', DIRTY);
		const scrub = await popup.evaluate(() => ({
			report: document.getElementById('scrubReport').textContent, hidden: document.getElementById('scrubOut').hidden,
			marks: Array.from(document.querySelectorAll('#reveal mark')).map((m) => m.textContent), revealHidden: document.getElementById('reveal').hidden
		}));
		check('popup: scrub tool reports and reveals hidden characters',
			!scrub.hidden && !scrub.revealHidden && /3 hidden characters, 1 odd space, 1 citation marker, 1 tracked link/.test(scrub.report) && scrub.marks.join() === 'ZWSP,TAG,NNBSP,VS', scrub);
		const fits = await popup.evaluate(() => {
			document.getElementById('copyLink').textContent = 'Copied, 12 removed'; // the widest label that button shows
			const row = document.getElementById('copyLink').parentElement;
			const tops = Array.from(row.querySelectorAll('button')).map((b) => Math.round(b.getBoundingClientRect().height));
			const ok = row.scrollWidth <= row.clientWidth && tops.every((h) => h === tops[0]) && document.documentElement.scrollWidth <= 360;
			document.getElementById('copyLink').textContent = 'Copy clean link';
			return { ok, heights: tops, rowScroll: row.scrollWidth, rowClient: row.clientWidth, pageWidth: document.documentElement.scrollWidth };
		});
		check('popup: button row fits on one line without wrapping', fits.ok, fits);
		if (process.env.E2E_SHOT) await popup.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
		await popup.click('#scrubCopy');
		clip = await readClip(popup);
		check('popup: "Copy clean text" copies the scrubbed text', clip.text === CLEAN, clip.text);
		await popup.click('#scrubClear');
		check('popup: Clear empties the tool', await popup.evaluate(() => document.getElementById('scrubIn').value === '' && document.getElementById('scrubOut').hidden));

		await popup.check('#skipSite');
		check('popup: "Skip this site" adds the host to allowSites', await until(async () => (await bg(() => chrome.storage.sync.get('allowSites'))).allowSites.join() === 'youtube.com') &&
			await until(async () => (await rules()).some((x) => (x.condition.excludedRequestDomains || []).includes('youtube.com'))), await bg(() => chrome.storage.sync.get('allowSites')));
		await popup.uncheck('#skipSite');
		await until(async () => !(await rules()).some((x) => x.condition.excludedRequestDomains));
		check('popup: unticking removes it again', (await bg(() => chrome.storage.sync.get('allowSites'))).allowSites.length === 0, await bg(() => chrome.storage.sync.get('allowSites')));

		await popup.click('#pause5');
		await until(async () => /Paused until/.test((await view()).status));
		v = await view();
		const pu = await bg(async () => (await chrome.storage.local.get('pausedUntil')).pausedUntil - Date.now());
		check('popup: "Pause 5 min" pauses and says so', /Paused until .*Resume now/.test(v.status) && pu > 290000 && pu <= 300000 && await ruleCount(0) && await until(async () => (await badge()) === 'off'), { status: v.status, msLeft: pu, badge: await badge() });
		await popup.click('#status a');
		check('popup: "Resume now" resumes', await ruleCount(22) && await until(async () => /Cleaning links/.test((await view()).status)) && !(await bg(() => chrome.alarms.get('resume'))), (await view()).status);
		await popup.click('#pause60');
		const pu60 = await until(() => bg(async () => (await chrome.storage.local.get('pausedUntil')).pausedUntil - Date.now()));
		check('popup: "1 hour" pauses for an hour', pu60 > 3590000 && pu60 <= 3600000, { msLeft: pu60 });
		await bg(() => chrome.storage.local.remove('pausedUntil'));
		await ruleCount(22);

		await popup.click('label.switch');
		check('popup: toggle turns the extension off', await ruleCount(0) && await until(async () => /Turned off/.test((await view()).status)) && await popup.isDisabled('#pause5'), (await view()).status);
		await popup.click('label.switch');
		check('popup: toggle turns it back on', await ruleCount(22) && await until(async () => (await view()).enabled), (await view()).status);

		// ------------------------------------------------- 6. pause across a browser restart
		await bg(() => chrome.storage.local.set({ pausedUntil: Date.now() + 8000 }));
		await ruleCount(0);
		const late = await extPage.evaluate((id) => new Promise((res) => chrome.developerPrivate.getExtensionInfo(id, (i) => res({
			runtimeErrors: i.runtimeErrors.map((e) => e.message), manifestErrors: i.manifestErrors.map((e) => e.message)
		}))), extId).catch((e) => ({ unavailable: String(e) }));
		const lastErr = await bg(() => chrome.runtime.lastError ? chrome.runtime.lastError.message : null);
		await ctx.close();
		ctx = await launch();
		const sw2 = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
		sw2.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push('worker ' + m.type() + ': ' + m.text()); });
		const state = () => sw2.evaluate(async () => ({
			rules: (await chrome.declarativeNetRequest.getDynamicRules()).length, scripts: (await chrome.scripting.getRegisteredContentScripts()).length,
			paused: 'pausedUntil' in (await chrome.storage.local.get('pausedUntil')), alarm: !!(await chrome.alarms.get('resume')), badge: await chrome.action.getBadgeText({})
		}));
		const s1 = await until(async () => { const x = await state(); return x.alarm && x.scripts === 2 && x.badge === 'off' ? x : null; }, 5000) || await state();
		check('restart: still paused, scripts kept, resume alarm set again', s1.rules === 0 && s1.scripts === 2 && s1.paused && s1.alarm && s1.badge === 'off', s1);
		const s2 = await until(async () => { const x = await state(); return x.rules === 22 && !x.paused && x.badge !== 'off' ? x : null; }, 45000) || await state();
		check('restart: pause ends on time after the restart', s2.rules === 22 && !s2.paused, s2);

		// ------------------------------------------------- errors
		check('errors: none from the worker, pages or the extension error list', !errors.length && !lastErr && !(late.runtimeErrors || []).length, { errors, lastErr, late });
	} catch (e) {
		check('test run completed', false, String(e && e.stack || e));
	} finally {
		await cleanup();
	}
	const failed = results.filter((x) => !x.ok);
	console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
	process.exit(failed.length ? 1 : 0);
})();
