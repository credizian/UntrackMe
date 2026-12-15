// UntrackMe core: tracker lists, URL cleaning, AI-text scrubbing, rule building.
// Pure functions with no browser-extension APIs, so the same file runs in the
// background worker, content scripts, the popup/options pages and Node tests.
(function (root) {
	'use strict';

	// ---------------------------------------------------------------- lists

	// Parameters that are safe to remove on any site. Affiliate tags are left
	// alone on purpose: removing them breaks cashback and creator revenue.
	const GLOBAL_PARAMS = [
		// Urchin / Google Analytics campaign tags (the copy features also catch any other utm_* by prefix)
		'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
		'utm_name', 'utm_cid', 'utm_reader', 'utm_viz_id', 'utm_pubreferrer', 'utm_swu',
		'utm_social', 'utm_social-type', 'utm_brand', 'utm_source_platform',
		'utm_creative_format', 'utm_marketing_tactic', 'utm_referrer',
		// Google
		'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid',
		'srsltid', '_ga', '_gl', 'ga_source', 'ga_medium', 'ga_campaign', 'ga_term', 'ga_content',
		// Meta
		'fbclid', 'fb_action_ids', 'fb_action_types', 'fb_source', 'fb_ref',
		'action_object_map', 'action_type_map', 'action_ref_map', 'mibextid', 'igshid', 'igsh',
		// Microsoft, X, TikTok, LinkedIn, Pinterest, Snapchat, Yandex
		'msclkid', 'twclid', 'ttclid', 'li_fat_id', 'epik', 'ScCid', 'yclid', 'ysclid', '_openstat',
		// Email / marketing automation
		'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', '__hssc', '__hstc', '__hsfp', 'hsCtaTracking',
		'hsa_acc', 'hsa_ad', 'hsa_cam', 'hsa_grp', 'hsa_kw', 'hsa_mt', 'hsa_net', 'hsa_src', 'hsa_tgt', 'hsa_ver',
		'vero_id', 'vero_conv', 'oly_enc_id', 'oly_anon_id', '_ke', '_kx', 'dm_i', 'vgo_ee',
		'ml_subscriber', 'ml_subscriber_hash', 'trk_contact', 'trk_msg', 'trk_module', 'trk_sid',
		'bsft_uid', 'bsft_clkid', 'bsft_eid', 'bsft_mid', 'bsft_aaid', 'ss_email_id',
		'oft_id', 'oft_k', 'oft_lk', 'oft_d', 'oft_c', 'oft_ck', 'oft_ids', 'oft_sk',
		// Analytics suites
		'pk_campaign', 'pk_kwd', 'pk_source', 'pk_medium', 'pk_content', 'pk_cid',
		'piwik_campaign', 'piwik_kwd', 'matomo_campaign', 'matomo_kwd',
		'mtm_campaign', 'mtm_keyword', 'mtm_source', 'mtm_medium', 'mtm_content', 'mtm_cid',
		'mtm_group', 'mtm_placement', 'at_medium', 'at_campaign', 's_kwcid', 'ef_id',
		// Misc click ids
		'rb_clickid', 'wickedid', 'irclickid', '_branch_match_id', '_branch_referrer',
		'guce_referrer', 'guce_referrer_sig', 'ref_src', 'ref_url', 'mbid', 'ncid', 'sr_share'
	];

	// Parameters that are only tracking on particular sites.
	const AMAZON = ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.es',
		'amazon.ca', 'amazon.co.jp', 'amazon.in', 'amazon.com.au', 'amazon.com.mx', 'amazon.com.br',
		'amazon.nl', 'amazon.se', 'amazon.pl', 'amazon.sg', 'amazon.ae', 'amazon.sa', 'amazon.com.tr',
		'amazon.eg', 'amazon.com.be'];
	const SITE_RULES = [
		{ domains: AMAZON, params: ['pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pd_rd_i', 'pf_rd_p', 'pf_rd_r', 'pf_rd_s',
			'pf_rd_t', 'pf_rd_i', 'pf_rd_m', 'ref_', 'content-id', 'qid', 'sr', 'sprefix', 'crid', 'dib', 'dib_tag'] },
		{ domains: ['youtube.com', 'youtu.be'], params: ['si', 'pp', 'feature'] },
		{ domains: ['spotify.com'], params: ['si', 'nd', 'dl_branch'] },
		{ domains: ['x.com', 'twitter.com'], params: ['s', 't'] },
		{ domains: ['tiktok.com'], params: ['_r', '_t', 'is_from_webapp', 'sender_device', 'sender_web_id',
			'is_copy_url', 'share_app_id', 'share_link_id', 'share_item_id', 'tt_from', 'u_code', 'checksum',
			'social_sharing', 'enter_from', 'enter_method'] },
		{ domains: ['linkedin.com'], params: ['trk', 'trackingId', 'refId', 'lipi', 'trkInfo', 'trkEmail', 'midToken', 'midSig'] },
		{ domains: ['reddit.com'], params: ['share_id', 'rdt', 'ref', 'ref_source', 'correlation_id'] },
		{ domains: ['facebook.com'], params: ['__tn__', '__cft__[0]', '__xts__[0]', 'hc_ref', 'hc_location', 'fref',
			'refsrc', 'rdid', 'sfnsn', 'extid', 'paipv', 'eav'] },
		{ domains: ['ebay.com', 'ebay.co.uk', 'ebay.de', 'ebay.fr', 'ebay.it', 'ebay.es', 'ebay.ca', 'ebay.com.au'],
			params: ['mkevt', 'mkcid', 'mkrid', 'toolid', 'customid', '_trkparms', '_trksid', '_from', 'amdata'] },
		{ domains: ['aliexpress.com', 'aliexpress.us'], params: ['spm', 'scm', 'pvid', 'algo_pvid', 'algo_expid',
			'algo_exp_id', 'btsid', 'ws_ab_test', 'gps-id', 'utparam-url', 'curPageLogUid', 'pdp_npi', 'pdp_ext_f'] },
		{ domains: ['google.com', 'google.co.uk', 'google.de', 'google.fr', 'google.ca', 'google.com.au',
			'google.co.in', 'google.co.jp', 'google.es', 'google.it', 'google.com.br', 'google.nl'],
			params: ['ei', 'ved', 'sxsrf', 'gs_lcp', 'gs_lp', 'gs_l', 'sca_esv', 'sca_upv', 'uact', 'sclient',
				'iflsig', 'aqs', 'sourceid', 'rlz', 'bih', 'biw', 'dpr'] },
		{ domains: ['bing.com'], params: ['cvid', 'refig'] },
		{ domains: ['nytimes.com'], params: ['smid', 'smtyp', 'referringSource'] },
		{ domains: ['medium.com'], params: ['source'] },
		{ domains: ['substack.com'], params: ['r'] },
		{ domains: ['imdb.com'], params: ['ref_', 'pf_rd_p', 'pf_rd_r', 'pf_rd_s', 'pf_rd_t', 'pf_rd_i', 'pf_rd_m'] },
		{ domains: ['walmart.com'], params: ['athcpid', 'athpgid', 'athcgid', 'athznid', 'athieid', 'athstid',
			'athguid', 'athancid', 'athena'] },
		{ domains: ['etsy.com'], params: ['click_key', 'click_sum', 'organic_search_click', 'ref', 'pro', 'frs', 'sts'] },
		{ domains: ['twitch.tv'], params: ['tt_medium', 'tt_content'] },
		{ domains: ['bilibili.com'], params: ['spm_id_from', 'from_source', 'vd_source', 'share_source', 'share_medium',
			'share_plat', 'share_session_id', 'share_tag', 'unique_k', 'buvid', 'is_story_h5', 'plat_id', 'bbid'] },
		{ domains: ['github.com'], params: ['email_token', 'email_source'] }
	];

	// Sites where copied text is scrubbed in the default "AI sites" mode.
	const AI_SITES = [
		'chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'aistudio.google.com',
		'notebooklm.google.com', 'copilot.microsoft.com', 'm365.cloud.microsoft', 'perplexity.ai',
		'grok.com', 'meta.ai', 'chat.deepseek.com', 'chat.mistral.ai', 'poe.com', 'you.com',
		'duck.ai', 'duckduckgo.com', 'kagi.com', 'phind.com', 'pi.ai', 't3.chat', 'openrouter.ai',
		'lmarena.ai', 'huggingface.co', 'chat.qwen.ai', 'kimi.com', 'doubao.com'
	];

	// Link wrappers that only exist to log the click: [host, path, params holding the real URL].
	const REDIRECTORS = [
		[/(^|\.)google\.[a-z.]{2,6}$/, /^\/url$/, ['q', 'url']],
		[/(^|\.)youtube\.com$/, /^\/redirect$/, ['q']],
		[/^(lm?\.facebook|l\.instagram|l\.messenger)\.com$/, /^\/(l\.php)?$/, ['u']],
		[/^out\.reddit\.com$/, /./, ['url']],
		[/(^|\.)steamcommunity\.com$/, /^\/linkfilter\/?$/, ['u', 'url']],
		[/^t\.umblr\.com$/, /^\/redirect$/, ['z']],
		[/(^|\.)vk\.com$/, /^\/away\.php$/, ['to']],
		[/(^|\.)duckduckgo\.com$/, /^\/l\/?$/, ['uddg']],
		[/(^|\.)slack-redir\.net$/, /^\/link$/, ['url']],
		[/(^|\.)linkedin\.com$/, /^\/(redir\/redirect|safety\/go)\/?$/, ['url']],
		[/\.safelinks\.protection\.outlook\.com$/, /./, ['url']],
		[/(^|\.)medium\.com$/, /^\/r\/?$/, ['url']],
		[/(^|\.)getpocket\.com$/, /^\/redirect$/, ['url']],
		[/(^|\.)tiktok\.com$/, /^\/link\/v2$/, ['target']],
		[/(^|\.)bing\.com$/, /^\/ck\/a$/, ['u']]
	];

	const DEFAULTS = {
		enabled: true,
		stripParams: true,      // clean links while browsing
		customParams: [],       // extra parameter names to remove everywhere
		allowSites: [],         // sites whose links and copies are left alone
		copyMode: 'ai',         // scrub copied text: 'off' | 'ai' | 'all'
		aiSites: [],            // extra hosts treated as AI sites
		txtHidden: true,        // invisible / watermark characters
		txtSpaces: true,        // exotic spaces and hyphens -> plain ones
		txtCitations: true,     // leaked citation markers
		txtLinks: true,         // tracking parameters in copied links
		txtNumeric: false,      // [1] style reference markers
		txtPunct: false,        // curly quotes, em dashes, ellipsis -> plain
		copyToast: true,
		stripReferrer: false,   // hide Referer on cross-site navigation
		sendGPC: false,         // Global Privacy Control header
		blockPings: false,      // <a ping> and sendBeacon
		contextMenu: true,
		showBadge: true
	};

	// -------------------------------------------------------------- helpers

	const GLOBAL_SET = new Set(GLOBAL_PARAMS);
	const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
	const uniq = (a) => Array.from(new Set(a));

	function hostMatches(host, domain) {
		return host === domain || host.endsWith('.' + domain);
	}

	// Accepts hosts or pasted URLs, returns clean lowercase hostnames.
	function normalizeHosts(list) {
		return uniq((list || []).map((h) => String(h).trim().toLowerCase()
			.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/?#:].*$/, ''))
			.filter((h) => HOST_RE.test(h)));
	}

	function normalizeParams(list) {
		return uniq((list || []).map((p) => String(p).trim().replace(/=.*$/, ''))
			.filter((p) => p && p.length <= 64 && !/[\s&?#]/.test(p)));
	}

	function withDefaults(stored) {
		const s = Object.assign({}, DEFAULTS);
		for (const k of Object.keys(DEFAULTS)) {
			const v = stored ? stored[k] : undefined;
			if (v !== undefined && typeof v === typeof DEFAULTS[k] && Array.isArray(v) === Array.isArray(DEFAULTS[k])) s[k] = v;
		}
		s.customParams = normalizeParams(s.customParams);
		s.allowSites = normalizeHosts(s.allowSites);
		s.aiSites = normalizeHosts(s.aiSites);
		if (!['off', 'ai', 'all'].includes(s.copyMode)) s.copyMode = DEFAULTS.copyMode;
		return s;
	}

	function siteParams(host) {
		const out = [];
		for (const rule of SITE_RULES) {
			if (rule.domains.some((d) => hostMatches(host, d))) out.push(...rule.params);
		}
		return out;
	}

	function isTracker(name, host, custom) {
		return GLOBAL_SET.has(name) || /^utm_/i.test(name) ||
			(custom && custom.includes(name)) || siteParams(host).includes(name);
	}

	function pairKey(pair) {
		const eq = pair.indexOf('=');
		const key = eq < 0 ? pair : pair.slice(0, eq);
		try { return decodeURIComponent(key.replace(/\+/g, ' ')); } catch (e) { return key; }
	}

	// Removes matching key=value pairs without re-encoding the ones that stay.
	function filterPairs(str, isBad, removed) {
		if (!str) return str;
		return str.split('&').filter((pair) => {
			if (!pair) return true;
			const key = pairKey(pair);
			if (!isBad(key)) return true;
			removed.push(key);
			return false;
		}).join('&');
	}

	function unwrap(u) {
		for (const [hostRe, pathRe, keys] of REDIRECTORS) {
			if (!hostRe.test(u.hostname) || !pathRe.test(u.pathname)) continue;
			for (const key of keys) {
				let v = u.searchParams.get(key);
				if (!v) continue;
				if (/^a1[A-Za-z0-9_-]+$/.test(v)) { // Bing: "a1" + base64url
					try { v = atob(v.slice(2).replace(/-/g, '+').replace(/_/g, '/')); } catch (e) { continue; }
				}
				try {
					const t = new URL(v);
					if (/^https?:$/.test(t.protocol)) return t;
				} catch (e) { /* not a URL */ }
			}
		}
		return null;
	}

	// ----------------------------------------------------------- URL cleaning

	// opts: { customParams, allowSites, unwrap }
	function cleanUrl(input, opts) {
		opts = opts || {};
		const res = { url: input, removed: [], unwrapped: false, changed: false };
		let u;
		try { u = new URL(input); } catch (e) { return res; }
		if (!/^https?:$/.test(u.protocol)) return res;

		if (opts.unwrap !== false) {
			for (let i = 0; i < 3; i++) {
				const t = unwrap(u);
				if (!t) break;
				u = t;
				res.unwrapped = true;
			}
		}

		const host = u.hostname;
		const skip = (opts.allowSites || []).some((d) => hostMatches(host, d));
		let query = u.search.slice(1);
		let hash = u.hash.slice(1);
		let path = u.pathname;
		if (!skip) {
			const site = siteParams(host);
			const custom = opts.customParams || [];
			const isBad = (k) => GLOBAL_SET.has(k) || /^utm_/i.test(k) || site.includes(k) || custom.includes(k);
			query = filterPairs(query, isBad, res.removed);
			if (hash.includes('=') && !hash.startsWith(':~:') && !hash.includes('/')) {
				hash = filterPairs(hash, isBad, res.removed);
			}
			if (AMAZON.some((d) => hostMatches(host, d)) && /\/ref=[^/]*$/.test(path)) {
				path = path.replace(/\/ref=[^/]*$/, '');
				res.removed.push('ref');
			}
		}
		if (!res.removed.length && !res.unwrapped) return res;

		const auth = u.username ? u.username + (u.password ? ':' + u.password : '') + '@' : '';
		res.url = u.protocol + '//' + auth + u.host + path + (query ? '?' + query : '') + (hash ? '#' + hash : '');
		res.changed = res.url !== input;
		return res;
	}

	// Which parameters did a redirect from `from` to `to` drop? Empty unless the
	// redirect did nothing else, so server-side redirects are not miscounted.
	function diffRemoved(from, to, custom) {
		let a, b;
		try { a = new URL(from); b = new URL(to); } catch (e) { return []; }
		if (a.origin !== b.origin || a.pathname !== b.pathname) return [];
		// The browser rewrites what it keeps: "x" comes back as "x=" and "&&" as "&=&".
		const pairs = (u) => u.search.slice(1).split('&').map((p) => p.includes('=') ? p : p + '=').filter((p) => p !== '=');
		const left = pairs(b);
		const removed = [];
		for (const pair of pairs(a)) {
			const i = left.indexOf(pair);
			if (i >= 0) left.splice(i, 1); else removed.push(pairKey(pair));
		}
		if (left.length || !removed.every((k) => isTracker(k, a.hostname, custom))) return [];
		return removed;
	}

	// ---------------------------------------------------------- text scrubbing

	const zeroCounts = () => ({ hidden: 0, spaces: 0, citations: 0, links: 0, punct: 0 });
	const cpLen = (s) => Array.from(s).length;

	const CITATIONS = [
		/\uE200[^\uE201]{0,400}\uE201/g,                           // ChatGPT private-use citation blocks
		/[\uE200-\uE206]/g,
		/[ \t]?:contentReference\[oaicite:\d+\]\{index=\d+\}/g,   // ChatGPT
		/[ \t]?\u3010[^\u3010\u3011\n]{0,120}\u2020[^\u3010\u3011\n]{0,200}\u3011/g,              // ChatGPT \u30104\u2020source\u3011
		/[ \t]?\[oai_citation[:_][^\]\n]*\](?:\([^)\s]*\))?/g,
		/[ \t]?\b(?:file)?cite(?:turn\d+[a-z]+\d+)+/g,           // "citeturn0search1" after the glyphs were lost
		/[ \t]?\bturn\d+(?:search|news|view|image|file|fetch|open|click|product|finance)\d+\b/g,
		/\[cite_start\]/g,                                        // Gemini
		/[ \t]?\[cite:\s*[\d,\s-]+\]/g,
		/[ \t]?\[citation:\d+\]/g,                                // DeepSeek
		/<grok:render[\s\S]{0,600}?<\/grok:render>/g              // Grok
	];
	const CLAUDE_CITE = /<((?:antml:)?cite)\s+index="[^"\n]{0,100}"\s*>([\s\S]{0,2000}?)<\/\1>/g;
	const NUMERIC_CITE = /(?<=[\p{L}\p{N}.,;:!?"'\u201D\u2019)\]])[ \t]?\[\d{1,3}(?:\s?[,\u2013-]\s?\d{1,3})*\](?=[\s.,;:!?)\[]|$)/gu;

	const ALWAYS_HIDDEN = /[\u00AD\u034F\u180E\u200B\u2060-\u2064\uFEFF\uFFF9-\uFFFB]/g;
	const TAGS = /(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|[\u{E0000}-\u{E007F}]+/gu; // keep subdivision flags
	const VS_SUPPLEMENT = /(\p{Script=Han})?([\u{E0100}-\u{E01EF}]+)/gu;
	const VS_RUN = /([\uFE00-\uFE0F])[\uFE00-\uFE0F]+/g;
	const JOINERS = /[\u200C\u200D]/g;
	const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
	const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]|[\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
	const ODD_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F]/g;
	const EMOJI_BEFORE = /[\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}\u{E007F}]/u;
	const EMOJI_AFTER = /\p{Extended_Pictographic}/u;
	const LETTER = /[\p{L}\p{M}]/u;
	const NO_JOINERS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
	const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`\u2018-\u201D\u3010\u3011]+/g;
	// Everything the scrubber considers suspicious, for the popup's "reveal" view.
	const SUSPICIOUS = /[\u00A0\u00AD\u034F\u061C\u180E\u1680\u2000-\u200F\u2011\u202A-\u202F\u205F-\u2064\u2066-\u2069\uE200-\uE206\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

	function lastChar(s, end) {
		const chunk = Array.from(s.slice(Math.max(0, end - 2), end));
		return chunk.length ? chunk[chunk.length - 1] : '';
	}
	function firstChar(s, start) {
		return start < s.length ? String.fromCodePoint(s.codePointAt(start)) : '';
	}
	// Joiners are meaningful inside emoji sequences and in scripts such as
	// Persian, Arabic and the Indic family; anywhere else they are padding.
	function joinerIsLegit(ch, prev, next) {
		if (ch === '\u200D' && EMOJI_BEFORE.test(prev) && EMOJI_AFTER.test(next)) return true;
		const shaped = (c) => c && LETTER.test(c) && !NO_JOINERS.test(c);
		return shaped(prev) && shaped(next);
	}

	function cleanLinksInText(text, opts, counts) {
		return text.replace(URL_IN_TEXT, (match) => {
			let url = match, tail = '';
			const m = url.match(/[.,;:!?*_~)\]}>]+$/);
			if (m) { tail = m[0]; url = url.slice(0, -tail.length); }
			const count = (s, c) => s.split(c).length - 1;
			while (tail[0] === ')' && count(url, '(') > count(url, ')')) { url += ')'; tail = tail.slice(1); }
			const r = cleanUrl(url, opts);
			if (!r.changed) return match;
			counts.links++;
			return r.url + tail;
		});
	}

	// opts: { hidden, spaces, citations, links, numeric, punct, customParams, allowSites }
	function cleanText(input, opts) {
		opts = opts || {};
		const on = (k) => opts[k] !== false;
		const counts = zeroCounts();
		let text = String(input == null ? '' : input);
		const strip = (re, key, repl) => {
			text = text.replace(re, (m) => { counts[key] += key === 'citations' ? 1 : cpLen(m); return repl || ''; });
		};

		if (on('citations')) {
			for (const re of CITATIONS) strip(re, 'citations');
		}
		if (on('citations')) { // Claude: keep the cited sentence, drop the wrapper
			text = text.replace(CLAUDE_CITE, (m, tag, inner) => { counts.citations++; return inner; });
		}
		if (opts.numeric === true) {
			for (let prev = null; prev !== text;) { prev = text; strip(NUMERIC_CITE, 'citations'); }
		}

		if (on('hidden')) {
			strip(ALWAYS_HIDDEN, 'hidden');
			text = text.replace(TAGS, (m, flag) => { if (flag) return flag; counts.hidden += cpLen(m); return ''; });
			text = text.replace(VS_SUPPLEMENT, (m, han, vs) => {
				const n = cpLen(vs);
				if (han && n === 1) return m; // a real ideographic variation sequence
				counts.hidden += n;
				return han || '';
			});
			text = text.replace(VS_RUN, (m, first) => {
				const keep = first === '\uFE0E' || first === '\uFE0F';
				counts.hidden += m.length - (keep ? 1 : 0);
				return keep ? first : '';
			});
			text = text.replace(JOINERS, (m, at, s) => {
				if (joinerIsLegit(m, lastChar(s, at), firstChar(s, at + 1))) return m;
				counts.hidden++;
				return '';
			});
			if (!RTL.test(text)) strip(BIDI, 'hidden'); // no right-to-left text, so these can only mislead
		}

		if (on('spaces')) {
			strip(ODD_SPACES, 'spaces', ' ');
			strip(/\u2011/g, 'spaces', '-');
			strip(/[\u2028\u2029]/g, 'spaces', '\n');
		}

		if (on('links')) text = cleanLinksInText(text, opts, counts);

		if (opts.punct === true) {
			strip(/[\u201C\u201D\u201E\u201F]/g, 'punct', '"');
			strip(/[\u2018\u2019\u201A\u201B]/g, 'punct', "'");
			strip(/\u2026/g, 'punct', '...');
			text = text.replace(/[ \t]?\u2014[ \t]?/g, () => { counts.punct++; return ' - '; });
			strip(/\u2013/g, 'punct', '-');
		}

		return { text: text, counts: counts, changed: text !== String(input == null ? '' : input) };
	}

	function textOpts(s) {
		return {
			hidden: s.txtHidden, spaces: s.txtSpaces, citations: s.txtCitations, links: s.txtLinks,
			numeric: s.txtNumeric, punct: s.txtPunct, customParams: s.customParams, allowSites: s.allowSites
		};
	}

	function describe(c) {
		const parts = [];
		const add = (n, one, many) => { if (n) parts.push(n + ' ' + (n === 1 ? one : many)); };
		add(c.hidden, 'hidden character', 'hidden characters');
		add(c.spaces, 'odd space', 'odd spaces');
		add(c.citations, 'citation marker', 'citation markers');
		add(c.links, 'tracked link', 'tracked links');
		add(c.punct, 'fancy punctuation mark', 'fancy punctuation marks');
		return parts.join(', ');
	}

	// ------------------------------------------------ extension configuration

	function copyApplies(s, host) {
		if (!s.enabled || s.copyMode === 'off') return false;
		if (s.allowSites.some((d) => hostMatches(host, d))) return false;
		if (s.copyMode === 'all') return true;
		return AI_SITES.concat(s.aiSites).some((d) => hostMatches(host, d));
	}

	// Match patterns for the copy-scrubbing content scripts.
	function copyMatches(s) {
		if (!s.enabled || s.copyMode === 'off') return [];
		if (s.copyMode === 'all') return ['*://*/*'];
		return uniq(AI_SITES.concat(s.aiSites)).map((h) => '*://*.' + h + '/*');
	}

	const NAV_TYPES = ['main_frame', 'sub_frame'];
	const ALL_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
		'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];

	// declarativeNetRequest rules for the given settings. Each site rule repeats
	// the global list because only one redirect rule is applied per request.
	function buildRules(s) {
		const rules = [];
		let id = 1;
		if (s.stripParams) {
			const base = uniq(GLOBAL_PARAMS.concat(s.customParams));
			const make = (params, priority, extra) => {
				const condition = Object.assign({ resourceTypes: NAV_TYPES }, extra);
				if (s.allowSites.length) condition.excludedRequestDomains = s.allowSites;
				return {
					id: id++, priority: priority,
					action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: params } } } },
					condition: condition
				};
			};
			rules.push(make(base, 1));
			for (const site of SITE_RULES) {
				rules.push(make(uniq(base.concat(site.params)), 2, { requestDomains: site.domains }));
			}
		}
		if (s.stripReferrer) {
			rules.push({
				id: id++, priority: 1,
				action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'remove' }] },
				condition: { resourceTypes: ['main_frame'], domainType: 'thirdParty' }
			});
		}
		if (s.sendGPC) {
			rules.push({
				id: id++, priority: 1,
				action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }] },
				condition: { resourceTypes: ALL_TYPES }
			});
		}
		if (s.blockPings) {
			rules.push({ id: id++, priority: 1, action: { type: 'block' }, condition: { resourceTypes: ['ping'] } });
		}
		return rules;
	}

	root.UntrackMe = {
		GLOBAL_PARAMS, SITE_RULES, AI_SITES, DEFAULTS, NAV_TYPES, SUSPICIOUS,
		hostMatches, normalizeHosts, normalizeParams, withDefaults,
		cleanUrl, diffRemoved, cleanText, textOpts, zeroCounts, describe,
		copyApplies, copyMatches, buildRules
	};
})(typeof globalThis !== 'undefined' ? globalThis : this);
