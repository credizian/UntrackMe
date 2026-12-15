'use strict';
const UM = globalThis.UntrackMe;
const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ['<all_urls>'] };

let settings = UM.withDefaults({});
let tab = null;
let host = '';
let scrubbed = '';

const NAMES = {
	0x00A0: 'NBSP', 0x00AD: 'SHY', 0x200B: 'ZWSP', 0x200C: 'ZWNJ', 0x200D: 'ZWJ', 0x200E: 'LRM', 0x200F: 'RLM',
	0x2011: 'NB-HYPHEN', 0x202F: 'NNBSP', 0x2060: 'WJ', 0xFEFF: 'BOM'
};
function charName(ch) {
	const cp = ch.codePointAt(0);
	if (NAMES[cp]) return NAMES[cp];
	if (cp >= 0xE0000 && cp <= 0xE007F) return 'TAG';
	if (cp >= 0xE0100 && cp <= 0xE01EF) return 'VS';
	if (cp >= 0x2000 && cp <= 0x200A) return 'SPACE';
	return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

async function refresh() {
	settings = UM.withDefaults(await chrome.storage.sync.get(null));
	const { stats, pausedUntil = 0 } = await chrome.storage.local.get(['stats', 'pausedUntil']);
	const paused = pausedUntil > Date.now();

	$('enabled').checked = settings.enabled;
	$('nLinks').textContent = ((stats && stats.links) || 0).toLocaleString();
	$('nCopies').textContent = ((stats && stats.copies) || 0).toLocaleString();

	const status = $('status');
	status.textContent = '';
	if (!settings.enabled) {
		status.textContent = 'Turned off. Nothing is being cleaned.';
	} else if (paused) {
		const time = new Date(pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		status.append('Paused until ' + time + '. ');
		const resume = document.createElement('a');
		resume.href = '#';
		resume.textContent = 'Resume now';
		resume.addEventListener('click', (e) => { e.preventDefault(); chrome.storage.local.remove('pausedUntil'); });
		status.append(resume);
	} else {
		const copy = { off: 'copy scrubbing off', ai: 'scrubbing copies on AI sites', all: 'scrubbing copies on all sites' }[settings.copyMode];
		status.textContent = (settings.stripParams ? 'Cleaning links, ' : 'Link cleaning off, ') + copy + '.';
	}

	$('pause5').disabled = $('pause60').disabled = !settings.enabled;
	$('skipSite').checked = !!host && settings.allowSites.some((d) => UM.hostMatches(host, d));
	$('perm').hidden = await chrome.permissions.contains(ALL_SITES);

	const recent = chrome.storage.session ? (await chrome.storage.session.get('recent')).recent || [] : [];
	$('recentBox').hidden = !recent.length;
	$('recent').replaceChildren(...recent.map((r) => {
		const li = document.createElement('li');
		const b = document.createElement('b');
		b.textContent = r.host || (r.kind === 'copy' ? 'copy' : 'link');
		li.append(b, ' ' + (r.kind === 'copy' ? 'copy: ' : 'link: ') + r.what);
		return li;
	}));
}

function flash(button, text) {
	const old = button.textContent;
	button.textContent = text;
	setTimeout(() => { button.textContent = old; }, 1200);
}

function pause(minutes) {
	chrome.storage.local.set({ pausedUntil: Date.now() + minutes * 60000 });
}

function renderScrub() {
	const input = $('scrubIn').value;
	$('scrubOut').hidden = !input;
	if (!input) return;
	const r = UM.cleanText(input, UM.textOpts(settings));
	scrubbed = r.text;
	const found = UM.describe(r.counts);
	$('scrubReport').textContent = found ? 'Found ' + found + '.' : 'Nothing hidden in this text.';
	$('scrubCopy').disabled = false;

	// Show where the invisible characters sit in the original.
	const reveal = $('reveal');
	const sample = input.slice(0, 1500);
	const nodes = [];
	let last = 0;
	for (const m of sample.matchAll(UM.SUSPICIOUS)) {
		if (m.index > last) nodes.push(sample.slice(last, m.index));
		const mark = document.createElement('mark');
		mark.textContent = charName(m[0]);
		mark.title = 'U+' + m[0].codePointAt(0).toString(16).toUpperCase();
		nodes.push(mark);
		last = m.index + m[0].length;
	}
	nodes.push(sample.slice(last) + (input.length > sample.length ? '…' : ''));
	reveal.replaceChildren(...nodes);
	reveal.hidden = !r.counts.hidden && !r.counts.spaces;
}

document.addEventListener('DOMContentLoaded', async () => {
	await migrateLegacy();
	$('version').textContent = 'v' + chrome.runtime.getManifest().version;

	[tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	try {
		const u = new URL(tab.url);
		if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/^www\./, '');
	} catch (e) { /* no readable URL for this tab */ }
	$('site').hidden = !host;
	$('host').textContent = host;

	$('enabled').addEventListener('change', (e) => chrome.storage.sync.set({ enabled: e.target.checked }));
	$('pause5').addEventListener('click', () => pause(5));
	$('pause60').addEventListener('click', () => pause(60));
	$('skipSite').addEventListener('change', (e) => {
		const rest = settings.allowSites.filter((d) => !UM.hostMatches(host, d));
		chrome.storage.sync.set({ allowSites: e.target.checked ? rest.concat(host) : rest });
	});
	$('copyLink').addEventListener('click', async () => {
		const r = UM.cleanUrl(tab.url, { customParams: settings.customParams });
		await navigator.clipboard.writeText(r.url);
		flash($('copyLink'), r.removed.length ? 'Copied, ' + r.removed.length + ' removed' : 'Copied');
	});
	$('grant').addEventListener('click', () => chrome.permissions.request(ALL_SITES).then(refresh));
	$('options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

	$('scrubIn').addEventListener('input', renderScrub);
	$('scrubCopy').addEventListener('click', async () => {
		await navigator.clipboard.writeText(scrubbed);
		flash($('scrubCopy'), 'Copied');
	});
	$('scrubClear').addEventListener('click', () => { $('scrubIn').value = ''; renderScrub(); $('scrubIn').focus(); });

	chrome.storage.onChanged.addListener(refresh);
	refresh();
});
