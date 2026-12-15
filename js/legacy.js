// One-time carry-over from UntrackMe 1.x, which kept its counter and its one
// setting in the extension's localStorage. Only extension pages can read that,
// so this runs when the popup or options page is first opened after updating.
async function migrateLegacy() {
	try {
		const count = parseInt(localStorage.getItem('numOfBlocked'), 10);
		const referrer = localStorage.getItem('refererBlock');
		if (count > 0) {
			const { stats } = await chrome.storage.local.get('stats');
			const st = Object.assign({ links: 0, copies: 0, params: {}, since: Date.now() }, stats);
			st.links += count;
			await chrome.storage.local.set({ stats: st });
		}
		if (referrer === 'true') await chrome.storage.sync.set({ stripReferrer: true });
		localStorage.removeItem('numOfBlocked');
		localStorage.removeItem('refererBlock');
	} catch (e) { /* nothing to migrate */ }
}
