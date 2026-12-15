// UntrackMe page hook. Runs in the page's own JavaScript world so it can see
// "Copy" buttons that write to the clipboard directly. It contains no cleaning
// logic and no settings: it hands the text to the content script and writes
// back whatever comes out. If nothing answers, the original is written as is.
(() => {
	'use strict';
	if (typeof Clipboard === 'undefined' || Clipboard.prototype.__untrackme) return;
	const proto = Clipboard.prototype;
	const writeText = proto.writeText;
	const write = proto.write;
	let seq = 0;

	function ask(payload) {
		const id = Date.now().toString(36) + '-' + (++seq);
		let answer = null;
		const onAnswer = (e) => { answer = e.detail; };
		document.addEventListener('untrackme:res:' + id, onAnswer, true);
		try {
			document.dispatchEvent(new CustomEvent('untrackme:req', { detail: JSON.stringify(Object.assign({ id }, payload)) }));
		} finally {
			document.removeEventListener('untrackme:res:' + id, onAnswer, true);
		}
		return typeof answer === 'string' ? JSON.parse(answer) : null;
	}

	async function rewrite(items) {
		const out = [];
		let touched = false;
		for (const item of items) {
			const read = async (type) => item.types.includes(type) ? (await item.getType(type)).text() : undefined;
			const text = await read('text/plain');
			const html = await read('text/html');
			const res = text === undefined && html === undefined ? null : ask({ text, html });
			if (!res) { out.push(item); continue; }
			const data = {};
			for (const type of item.types) {
				if (type === 'text/plain' && typeof res.text === 'string') data[type] = new Blob([res.text], { type });
				else if (type === 'text/html' && typeof res.html === 'string') data[type] = new Blob([res.html], { type });
				else data[type] = await item.getType(type);
			}
			out.push(new ClipboardItem(data));
			touched = true;
		}
		return touched ? out : items;
	}

	if (writeText) {
		proto.writeText = function (text) {
			let res = null;
			try { res = ask({ text: String(text) }); } catch (e) { /* fall through */ }
			return writeText.call(this, res && typeof res.text === 'string' ? res.text : text);
		};
	}
	if (write && typeof ClipboardItem !== 'undefined') {
		proto.write = async function (items) {
			let next = items;
			try { next = await rewrite(Array.from(items)); } catch (e) { next = items; }
			return write.call(this, next);
		};
	}
	Object.defineProperty(proto, '__untrackme', { value: true });
})();
