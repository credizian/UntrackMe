// UntrackMe options page. Every control carries data-key="<setting name>" and
// is bound generically: checkboxes are booleans, radios are a string choice,
// textareas with data-list are lists. Each change is saved straight away; the
// background worker picks it up from the storage change event.
'use strict';
(() => {
	const UM = globalThis.UntrackMe;
	const $ = (id) => document.getElementById(id);
	const NORMALIZE = { params: UM.normalizeParams, hosts: UM.normalizeHosts };
	const TYPING_DELAY = 700;

	let settings = UM.withDefaults({});
	let savedTimer = 0;
	const typingTimers = new Map();

	const controls = () => Array.from(document.querySelectorAll('[data-key]'))
		.filter((el) => el.dataset.key in UM.DEFAULTS);
	const same = (a, b) => Array.isArray(a)
		? Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
		: a === b;

	function flash(message) {
		const el = $('saved');
		el.textContent = message;
		el.classList.add('show');
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => el.classList.remove('show'), message === 'Saved' ? 1400 : 5000);
	}

	// ------------------------------------------------------------- controls

	function entries(el) {
		return el.value.split(/[\s,]+/).filter(Boolean);
	}

	function read(el) {
		if (el.type === 'checkbox') return el.checked;
		if (el.type === 'radio') return el.value;
		return NORMALIZE[el.dataset.list](entries(el));
	}

	function show(el) {
		const value = settings[el.dataset.key];
		if (el.type === 'checkbox') el.checked = value === true;
		else if (el.type === 'radio') el.checked = el.value === value;
		else el.value = value.join('\n');
	}

	async function save(key, value) {
		if (same(settings[key], value)) return true;
		const before = settings[key];
		settings[key] = value;
		try {
			await chrome.storage.sync.set({ [key]: value });
			return true;
		} catch (e) {
			settings[key] = before;
			flash('Could not save: ' + ((e && e.message) || 'storage error'));
			return false;
		}
	}

	// tidy: the user has finished with the field, so show the normalised list.
	async function commit(el, tidy) {
		if (el.type === 'radio' && !el.checked) return;
		clearTimeout(typingTimers.get(el));
		typingTimers.delete(el);
		const key = el.dataset.key;
		const value = read(el);
		const changed = !same(settings[key], value);
		const dropped = el.dataset.list && tidy ? new Set(entries(el)).size - value.length : 0;
		if (!(await save(key, value))) return;
		if (el.dataset.list && tidy) show(el);
		if (dropped > 0) flash('Saved. ' + dropped + (dropped === 1 ? ' entry was not valid and was removed.' : ' entries were not valid and were removed.'));
		else if (changed) flash('Saved');
	}

	// ------------------------------------------------------------ statistics

	async function renderStats() {
		const { stats } = await chrome.storage.local.get('stats');
		const st = stats && typeof stats === 'object' ? stats : {};
		$('nLinks').textContent = (Number(st.links) || 0).toLocaleString();
		$('nCopies').textContent = (Number(st.copies) || 0).toLocaleString();
		$('since').textContent = st.since
			? 'Since ' + new Date(st.since).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
			: 'Nothing counted yet.';

		const top = Object.entries(st.params && typeof st.params === 'object' ? st.params : {})
			.filter((e) => Number(e[1]) > 0)
			.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
			.slice(0, 10);
		$('topBox').hidden = !top.length;
		$('top').replaceChildren(...top.map(([name, count]) => {
			const li = document.createElement('li');
			const b = document.createElement('b');
			b.textContent = Number(count).toLocaleString();
			li.append(b, ' ' + name);
			return li;
		}));
		$('reset').disabled = !stats;
	}

	// ------------------------------------------------------------------ init

	async function loadSettings() {
		settings = UM.withDefaults(await chrome.storage.sync.get(null));
		for (const el of controls()) {
			// Do not overwrite a list the user is in the middle of editing.
			if (el.dataset.list && (el === document.activeElement || typingTimers.has(el))) continue;
			show(el);
		}
	}

	document.addEventListener('DOMContentLoaded', async () => {
		$('version').textContent = chrome.runtime.getManifest().version;
		$('aiSummary').textContent = 'Built-in AI sites (' + UM.AI_SITES.length + ')';
		$('aiBuiltin').textContent = UM.AI_SITES.join(', ');

		await migrateLegacy();
		await loadSettings();
		await renderStats();

		document.addEventListener('change', (e) => {
			const el = e.target;
			if (el.dataset && el.dataset.key in UM.DEFAULTS) commit(el, true);
		});
		// Lists are also saved shortly after typing stops, in case the tab is
		// closed before the field loses focus.
		document.addEventListener('input', (e) => {
			const el = e.target;
			if (!el.dataset || !el.dataset.list || !(el.dataset.key in UM.DEFAULTS)) return;
			clearTimeout(typingTimers.get(el));
			typingTimers.set(el, setTimeout(() => commit(el, false), TYPING_DELAY));
		});

		$('reset').addEventListener('click', async () => {
			await chrome.storage.local.remove('stats');
			renderStats();
		});

		chrome.storage.onChanged.addListener((changes, area) => {
			if (area === 'sync') loadSettings();
			else if (area === 'local' && 'stats' in changes) renderStats();
		});
	});
})();
