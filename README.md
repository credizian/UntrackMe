# UntrackMe

A browser extension that removes tracking from links and scrubs hidden characters and citation junk from text you copy out of AI chats.

- Chrome Web Store: https://chrome.google.com/webstore/detail/untrackme/obgcmibolhhaohbfkkjkcbfcdjdjimoa
- Firefox Add-ons: https://addons.mozilla.org/en-US/firefox/addon/untrack-me/

Free and open source. No accounts, no analytics, no network requests.

## What it does

### Cleans links while you browse

When you open a link, UntrackMe removes the parameters that exist only to track you and leaves the rest of the address alone.

- A global list of about 135 parameters is removed on every site: `utm_source` and the other `utm_*` campaign tags, `gclid`, `fbclid`, `msclkid`, `igshid`, `mc_eid`, `_hsenc` and similar click and email identifiers.
- Site-specific rules cover parameters that are only tracking on particular sites, for example `si` on YouTube and Spotify, `pd_rd_*` and `qid` on Amazon, `s` and `t` on X, `share_id` on Reddit, plus rules for TikTok, LinkedIn, Facebook, eBay, AliExpress, Google, Bing and others.
- Affiliate tags are left alone on purpose. Removing them breaks cashback and creator revenue.
- You can add your own parameter names, and list sites that should be left alone.

### Scrubs text you copy from AI chats

Text copied from AI chat sites often carries things you cannot see. On those sites (or on every site, if you choose), UntrackMe cleans what goes to the clipboard, both with Ctrl+C / Cmd+C and with the site's own Copy buttons:

- **Invisible and watermark characters**: zero-width characters, Unicode tag characters, data smuggled in runs of variation selectors, and bidirectional overrides.
- **Odd spaces**: narrow no-break space, other unusual spaces and the non-breaking hyphen become ordinary ones.
- **Leaked citation markers** from ChatGPT (`:contentReference[oaicite:0]{index=0}`, `citeturn0search1` and the bracketed source markers), Gemini (`[cite_start]`, `[cite: 1]`), DeepSeek (`[citation:1]`), Grok (`<grok:render>` blocks) and Claude (`<cite index="...">` wrappers, keeping the sentence inside).
- **Tracking parameters in copied links**, such as `utm_source=chatgpt.com`.
- Optional, off by default: numbered reference markers like `[1]`, and turning curly quotes, em dashes and ellipses into plain ASCII.

Emoji, and scripts that need joiner characters such as Persian, Arabic and the Indic scripts, are preserved. If there is nothing to clean, the copy is left completely untouched.

About 27 AI chat sites are built in (ChatGPT, Claude, Gemini, Copilot, Perplexity, Grok, DeepSeek, Mistral and more). You can add your own.

### Popup

- Turn UntrackMe on or off, or pause it for 5 minutes or an hour.
- Skip the current site.
- Copy a clean link to the current page.
- Paste text into the Scrub text box to see where the hidden characters are and copy a clean version.
- Counters for links cleaned and copies scrubbed, and a short list of recent activity.

### Right-click menu and shortcut

- Right-click a link: **Copy clean link**.
- Right-click a selection: **Copy selection as clean text**.
- Right-click a page, or press **Alt+Shift+C**: copy a clean link to the current page. The shortcut can be changed in the browser's extension shortcut settings.
- When copying a link this way, click-logging wrappers are also unwrapped, so you get the real destination instead of a redirect through Google, YouTube, Facebook, Instagram, Reddit, LinkedIn, Bing, DuckDuckGo, Outlook Safe Links and similar.

### Optional extras (off by default)

- Hide the Referer header when navigating to a different site.
- Send the Global Privacy Control header (`Sec-GPC: 1`).
- Block hyperlink-audit pings and `sendBeacon` requests.

## Privacy

- UntrackMe makes no network requests. There is no analytics, no telemetry and no remotely loaded code.
- Statistics (the two counters and which parameters were removed how often) stay in local extension storage on your device. You can reset them on the options page.
- The recent activity list is kept in session storage only. It is gone when the browser closes.
- Settings are kept in the browser's own synced extension storage. If you use your browser's sync, the browser copies them to your other devices. UntrackMe itself sends nothing.

### Permissions

| Permission | Why it is needed |
| --- | --- |
| `declarativeNetRequestWithHostAccess` | Hands the browser a set of rules so the browser itself removes tracking parameters, and applies the optional referrer, GPC and ping rules. |
| `clipboardWrite` | Lets the right-click menu and the keyboard shortcut put the cleaned link or text on the clipboard. UntrackMe never reads the clipboard. |
| `webRequest` | Read-only. Used solely to notice when a link was cleaned so it can be counted. Nothing is blocked or changed through it. |
| `storage` | Saves your settings and the statistics. |
| `scripting` | Registers the copy-scrubbing script on the sites you chose, and runs the copy action for the right-click menu and the shortcut. |
| `contextMenus` | Adds the right-click menu items. |
| `alarms` | Resumes after a pause ends. |
| Access to all sites (`<all_urls>`) | Tracking links can appear on any site, and the browser only applies redirect rules on sites the extension has access to. |

## How it works

- `js/core.js` holds the parameter lists, site rules and all cleaning logic as pure functions. The same file runs in the background worker, content scripts, popup, options page and the Node tests.
- Link cleaning uses `declarativeNetRequest` dynamic rules built from `js/core.js` and rebuilt whenever a setting changes. The browser applies them to page and frame navigations; the extension does not sit in the request path.
- `js/content.js` is registered only on the sites chosen in the options (the AI chat sites by default). It cleans the clipboard data on copy.
- `js/hook.js` runs in the page's own JavaScript world to catch Copy buttons that write to the clipboard directly. It contains no cleaning logic and no settings: it passes the text to the content script and writes back the result.
- `js/background.js` is event driven: it syncs rules, content scripts and menus with the settings, and counts results.

Scope notes: while browsing, the rules remove query parameters by exact name (the lists plus your own). The copy features go further: they also catch any `utm_*` name, tracking parameters in the `#fragment`, Amazon `/ref=` path segments, and redirect wrappers.

## Development

No build step and no dependencies.

- **Chrome**: open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick this folder.
- **Firefox**: open `about:debugging`, choose "This Firefox", then "Load Temporary Add-on" and pick `manifest.json`.
- **Tests**: `node --test tests/core.test.js`
- **Package**: `zip -r untrackme.zip manifest.json *.html *.png css js`

### Publishing notes

- Minimum versions: Chrome 121, Firefox 128.
- Firefox requires `browser_specific_settings.gecko.id` in `manifest.json` for Manifest V3, and it must match the ID of the existing AMO listing. That ID is not in this repository. The owner has to add it before uploading, otherwise the upload will not be accepted as an update to the existing add-on.

## What's new in 2.0

- Migrated from Manifest V2 to Manifest V3.
- Version 1.x removed the entire query string when it saw a tracker. Version 2.0 removes only the tracking parameters and keeps everything else.
- Much larger parameter list, plus site-specific rules.
- New: scrubbing of text copied from AI chats (hidden characters, odd spaces, citation markers, tracked links).
- New popup with pause, skip site, copy clean link and the Scrub text tool.
- New right-click menu, Alt+Shift+C shortcut and redirect unwrapping for copied links.
- New options page with custom parameters, sites to leave alone, extra AI sites and statistics.
- Optional Global Privacy Control header and ping blocking.
- Your old counter and referrer setting are carried over the first time you open the popup or options page.

## Contact

doyouhavemypermission@gmail.com
