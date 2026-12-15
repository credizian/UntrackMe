// UntrackMe background worker (Chrome service worker / Firefox event page).
// Everything here is event driven: no polling and no network requests.
'use strict';

if (typeof importScripts === 'function') importScripts('core.js');
const UM = globalThis.UntrackMe;

const SCRIPT_IDS = ['untrackme-content', 'untrackme-hook'];
const COLOR_ON = '#EA1B64';
const COLOR_OFF = '#8A8F98';

// ------------------------------------------------------------------ state

let settingsCache = null;

async function getSettings() {
	if (!settingsCache) settingsCache = UM.withDefaults(await chrome.storage.sync.get(null));
	return settingsCache;
}

async function isPaused() {
	const { pausedUntil = 0 } = await chrome.storage.local.get('pausedUntil');
	return pausedUntil > Date.now();
}

async function isActive() {
	return (await getSettings()).enabled && !(await isPaused());
}

// ------------------------------------------------------------------- sync

let syncChain = Promise.resolve();
function syncAll() {
	syncChain = syncChain.then(doSync).catch((e) => console.warn('UntrackMe sync failed', e));
	return syncChain;
}

async function doSync() {
	settingsCache = null;
	const s = await getSettings();
	const active = await isActive();

	// The browser can drop alarms when it restarts, so the one that ends a
	// pause is set again here; a pause that already ran out is cleared.
	const { pausedUntil } = await chrome.storage.local.get('pausedUntil');
	if (pausedUntil > Date.now()) await chrome.alarms.create('resume', { when: pausedUntil });
	else if (pausedUntil) await chrome.storage.local.remove('pausedUntil');

	const old = await chrome.declarativeNetRequest.getDynamicRules();
	await chrome.declarativeNetRequest.updateDynamicRules({
		removeRuleIds: old.map((r) => r.id),
		addRules: active ? UM.buildRules(s) : []
	});

	await syncContentScripts(s);
	await syncMenus(s);
	await updateBadge();
}

async function syncContentScripts(s) {
	const wanted = UM.copyMatches(s);
	let registered = [];
	try { registered = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS }); } catch (e) { /* none */ }
	const current = registered.length === SCRIPT_IDS.length ? registered[0].matches || [] : null;
	if (current && current.length === wanted.length && current.every((m) => wanted.includes(m))) return;

	if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: registered.map((r) => r.id) });
	if (!wanted.length) return;
	const common = { matches: wanted, runAt: 'document_start', allFrames: true, persistAcrossSessions: true };
	await chrome.scripting.registerContentScripts([
		Object.assign({ id: SCRIPT_IDS[0], js: ['js/core.js', 'js/content.js'] }, common),
		Object.assign({ id: SCRIPT_IDS[1], js: ['js/hook.js'], world: 'MAIN' }, common)
	]);
}

async function syncMenus(s) {
	await chrome.contextMenus.removeAll();
	if (!s.enabled || !s.contextMenu) return;
	const add = (id, title, contexts) => chrome.contextMenus.create({ id, title, contexts }, () => void chrome.runtime.lastError);
	add('link', 'Copy clean link', ['link']);
	add('selection', 'Copy selection as clean text', ['selection']);
	add('page', 'Copy clean link to this page', ['page']);
}

// ------------------------------------------------------------------ stats

function compact(n) {
	if (n < 1000) return String(n);
	if (n < 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
	if (n < 1e6) return Math.floor(n / 1000) + 'k';
	return Math.floor(n / 1e5) / 10 + 'M';
}

async function updateBadge() {
	const s = await getSettings();
	const active = await isActive();
	const { stats } = await chrome.storage.local.get('stats');
	const total = stats ? (stats.links || 0) + (stats.copies || 0) : 0;
	let text = '';
	if (!active) text = 'off';
	else if (s.showBadge && total) text = compact(total);
	await chrome.action.setBadgeBackgroundColor({ color: active ? COLOR_ON : COLOR_OFF });
	if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
	await chrome.action.setBadgeText({ text });
}

let statChain = Promise.resolve();
function bumpStats(change) {
	statChain = statChain.then(async () => {
		const { stats } = await chrome.storage.local.get('stats');
		const st = Object.assign({ links: 0, copies: 0, params: {}, since: Date.now() }, stats);
		change(st);
		await chrome.storage.local.set({ stats: st });
		await updateBadge();
	}).catch((e) => console.warn('UntrackMe stats failed', e));
	return statChain;
}

// Short activity list for the popup. Kept in session storage only, so it is
// gone when the browser closes and never touches disk or sync.
async function remember(entry) {
	if (!chrome.storage.session) return;
	const { recent = [] } = await chrome.storage.session.get('recent');
	recent.unshift(Object.assign({ t: Date.now() }, entry));
	await chrome.storage.session.set({ recent: recent.slice(0, 12) });
}

// The browser applies the redirect rules itself; this only observes the
// result so cleaned links can be counted.
chrome.webRequest.onBeforeRedirect.addListener(async (details) => {
	const s = await getSettings();
	const removed = UM.diffRemoved(details.url, details.redirectUrl, s.customParams);
	if (!removed.length) return;
	let host = '';
	try { host = new URL(details.url).hostname; } catch (e) { /* ignore */ }
	bumpStats((st) => {
		st.links++;
		for (const p of removed) st.params[p] = (st.params[p] || 0) + 1;
	});
	remember({ kind: 'link', host, what: removed.join(', ') });
}, { urls: ['<all_urls>'], types: UM.NAV_TYPES });

function recordCopy(counts, host) {
	bumpStats((st) => { st.copies++; });
	remember({ kind: 'copy', host: host || '', what: UM.describe(counts) || 'cleaned' });
}

// -------------------------------------------------------- clean-copy actions

// Runs inside the page (isolated world) after core.js has been injected.
async function pageCopy(kind, url, opts) {
	const UM = globalThis.UntrackMe;
	let out, counts = null;
	if (kind === 'selection') {
		let text = String(getSelection());
		const el = document.activeElement;
		if (!text && el && typeof el.selectionStart === 'number') text = el.value.slice(el.selectionStart, el.selectionEnd);
		const r = UM.cleanText(text, opts);
		out = r.text;
		counts = r.counts;
	} else {
		out = UM.cleanUrl(url || location.href, opts).url;
	}
	if (!out) return null;
	try {
		await navigator.clipboard.writeText(out);
	} catch (e) {
		const ta = document.createElement('textarea');
		ta.value = out;
		ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
		document.documentElement.appendChild(ta);
		ta.select();
		const ok = document.execCommand('copy');
		ta.remove();
		if (!ok) return null;
	}
	return { counts };
}

async function copyClean(tab, frameId, kind, url) {
	if (!tab || tab.id == null) return;
	const s = await getSettings();
	const target = { tabId: tab.id, frameIds: [frameId || 0] };
	let ok = false;
	try {
		await chrome.scripting.executeScript({ target, files: ['js/core.js'] });
		const [res] = await chrome.scripting.executeScript({ target, func: pageCopy, args: [kind, url || '', UM.textOpts(s)] });
		ok = !!(res && res.result);
		if (ok && kind === 'selection' && res.result.counts) {
			let host = '';
			try { host = new URL(tab.url).hostname; } catch (e) { /* ignore */ }
			if (UM.describe(res.result.counts)) recordCopy(res.result.counts, host);
		}
	} catch (e) { /* pages the browser does not let extensions touch */ }
	await chrome.action.setBadgeText({ tabId: tab.id, text: ok ? '\u2713' : '!' });
	await new Promise((r) => setTimeout(r, 1200));
	await chrome.action.setBadgeText({ tabId: tab.id, text: null }).catch(() => {});
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
	if (info.menuItemId === 'link') copyClean(tab, info.frameId, 'url', info.linkUrl);
	else if (info.menuItemId === 'selection') copyClean(tab, info.frameId, 'selection');
	else if (info.menuItemId === 'page') copyClean(tab, 0, 'url', info.pageUrl);
});

chrome.commands.onCommand.addListener(async (command) => {
	if (command !== 'copy-clean-url') return;
	const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
	if (tab) copyClean(tab, 0, 'url', tab.url);
});

// ----------------------------------------------------------------- events

chrome.runtime.onMessage.addListener((msg, sender) => {
	if (msg && msg.type === 'copyCleaned' && msg.counts) {
		let host = '';
		try { host = new URL(sender.url || (sender.tab && sender.tab.url)).hostname; } catch (e) { /* ignore */ }
		recordCopy(msg.counts, host);
	}
});

chrome.storage.onChanged.addListener((changes, area) => {
	if (area === 'sync') return void syncAll();
	if (area !== 'local') return;
	if ('pausedUntil' in changes) {
		const until = changes.pausedUntil.newValue || 0;
		if (until > Date.now()) chrome.alarms.create('resume', { when: until });
		else chrome.alarms.clear('resume');
		syncAll();
	} else if ('stats' in changes && !changes.stats.newValue) {
		updateBadge();
	}
});

chrome.alarms.onAlarm.addListener((alarm) => {
	if (alarm.name === 'resume') chrome.storage.local.remove('pausedUntil').then(syncAll);
});

chrome.runtime.onInstalled.addListener(syncAll);
chrome.runtime.onStartup.addListener(syncAll);
if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(syncAll);
