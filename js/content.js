// UntrackMe content script: scrubs text on its way to the clipboard.
// Only registered on the sites chosen in the options (AI chat sites by default).
(() => {
	'use strict';
	if (globalThis.__untrackmeContent) return;
	globalThis.__untrackmeContent = true;

	const UM = globalThis.UntrackMe;
	const MAX_LENGTH = 2000000;
	let cfg = null;
	let pausedUntil = 0;

	function load() {
		try {
			chrome.storage.sync.get(null, (s) => { cfg = UM.withDefaults(s || {}); });
			chrome.storage.local.get('pausedUntil', (r) => { pausedUntil = (r && r.pausedUntil) || 0; });
		} catch (e) { /* extension was reloaded */ }
	}
	load();
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area === 'sync' || 'pausedUntil' in changes) load();
	});

	const active = () => !!cfg && pausedUntil <= Date.now() && UM.copyApplies(cfg, location.hostname);

	function addCounts(into, from) {
		for (const k of Object.keys(from)) into[k] += from[k];
	}

	function cleanHtml(html, opts) {
		const counts = UM.zeroCounts();
		let doc;
		try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { return { html, changed: false, counts }; }
		let changed = false;
		const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
		for (let node; (node = walker.nextNode());) {
			const r = UM.cleanText(node.nodeValue, opts);
			if (!r.changed) continue;
			node.nodeValue = r.text;
			addCounts(counts, r.counts);
			changed = true;
		}
		if (opts.links !== false) {
			for (const a of doc.body.querySelectorAll('a[href]')) {
				const r = UM.cleanUrl(a.getAttribute('href'), opts);
				if (!r.changed) continue;
				a.setAttribute('href', r.url);
				counts.links++;
				changed = true;
			}
		}
		return { html: changed ? doc.head.innerHTML + doc.body.innerHTML : html, changed, counts };
	}

	// Returns { out: { text?, html? }, counts } or null when nothing needed cleaning.
	function scrub(text, html) {
		const opts = UM.textOpts(cfg);
		const out = {};
		let counts = null;
		if (typeof text === 'string' && text && text.length < MAX_LENGTH) {
			const r = UM.cleanText(text, opts);
			if (r.changed) { out.text = r.text; counts = r.counts; }
		}
		if (typeof html === 'string' && html && html.length < MAX_LENGTH) {
			const r = cleanHtml(html, opts);
			if (r.changed) { out.html = r.html; counts = counts || r.counts; }
		}
		return counts ? { out, counts } : null;
	}

	function report(counts) {
		try { chrome.runtime.sendMessage({ type: 'copyCleaned', counts }, () => void chrome.runtime.lastError); } catch (e) { /* ignore */ }
		if (cfg.copyToast) toast('UntrackMe removed ' + (UM.describe(counts) || 'tracking'));
	}

	// ------------------------------------------------- "Copy" buttons (hook.js)

	document.addEventListener('untrackme:req', (e) => {
		if (!active()) return;
		let msg;
		try { msg = JSON.parse(e.detail); } catch (err) { return; }
		if (!msg || typeof msg.id !== 'string') return;
		const res = scrub(msg.text, msg.html);
		if (!res) return;
		report(res.counts);
		document.dispatchEvent(new CustomEvent('untrackme:res:' + msg.id, { detail: JSON.stringify(res.out) }));
	}, true);

	// ------------------------------------------------------- Ctrl+C / Cmd+C

	const WRAPPERS = ['PRE', 'CODE', 'OL', 'UL', 'TABLE', 'TBODY', 'TR', 'BLOCKQUOTE'];

	function selectionData() {
		const el = document.activeElement;
		if (el && typeof el.selectionStart === 'number' && typeof el.value === 'string' && el.selectionEnd > el.selectionStart) {
			return { text: el.value.slice(el.selectionStart, el.selectionEnd), html: '' };
		}
		const sel = getSelection();
		if (!sel || sel.isCollapsed || !sel.rangeCount) return { text: '', html: '' };
		const box = document.createElement('div');
		for (let i = 0; i < sel.rangeCount; i++) box.appendChild(sel.getRangeAt(i).cloneContents());
		// Keep the structure a partial selection sits in (a code block, a list...).
		let node = sel.getRangeAt(0).commonAncestorContainer;
		let html = box.innerHTML;
		for (node = node.nodeType === 1 ? node : node.parentElement; node && node !== document.body; node = node.parentElement) {
			if (WRAPPERS.includes(node.tagName)) {
				const tag = node.tagName.toLowerCase();
				html = '<' + tag + '>' + html + '</' + tag + '>';
			}
		}
		return { text: sel.toString(), html };
	}

	function onCopy(e) {
		if (!active() || !e.clipboardData) return;
		// If the page already put its own data on the clipboard, clean that;
		// otherwise clean what the browser was about to copy.
		const custom = e.defaultPrevented;
		const data = custom
			? { text: e.clipboardData.getData('text/plain'), html: e.clipboardData.getData('text/html') }
			: selectionData();
		const res = scrub(data.text, data.html);
		if (!res) return; // nothing to clean: leave the copy completely untouched
		const text = res.out.text !== undefined ? res.out.text : data.text;
		const html = res.out.html !== undefined ? res.out.html : data.html;
		if (text) e.clipboardData.setData('text/plain', text);
		if (html) e.clipboardData.setData('text/html', html);
		e.preventDefault();
		report(res.counts);
	}
	// Re-added during the capture phase of every copy, so it runs after any
	// handler the page has put on window in the meantime and sees its data.
	window.addEventListener('copy', () => {
		window.removeEventListener('copy', onCopy);
		window.addEventListener('copy', onCopy);
	}, true);

	// ------------------------------------------------------------------ toast

	let toastEl = null;
	let toastTimer = 0;
	function toast(message) {
		if (window !== window.top || !document.documentElement) return;
		if (toastEl) toastEl.remove();
		clearTimeout(toastTimer);
		const el = toastEl = document.createElement('div');
		el.setAttribute('role', 'status');
		el.textContent = message;
		// Styled through the CSSOM so strict page CSPs do not block it.
		const st = el.style;
		st.setProperty('all', 'initial');
		st.position = 'fixed';
		st.zIndex = '2147483647';
		st.right = '16px';
		st.bottom = '16px';
		st.maxWidth = '340px';
		st.padding = '9px 13px';
		st.borderRadius = '8px';
		st.borderLeft = '3px solid #EA1B64';
		st.background = '#1D1F24';
		st.color = '#FFFFFF';
		st.font = '13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif';
		st.boxShadow = '0 4px 16px rgba(0,0,0,.28)';
		st.pointerEvents = 'none';
		st.opacity = '0';
		st.transition = 'opacity .15s ease';
		document.documentElement.appendChild(el);
		requestAnimationFrame(() => { st.opacity = '1'; });
		toastTimer = setTimeout(() => {
			st.opacity = '0';
			setTimeout(() => { el.remove(); if (toastEl === el) toastEl = null; }, 200);
		}, 2600);
	}
})();
