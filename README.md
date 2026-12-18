# Site Search Kit

A free, browser-only static-site search generator. Paste your `sitemap.xml` (or a page list), get a fuzzy search index and a copy-paste search widget — **no server, no API key, no build step, no tracking**.

**Live demo:** <https://virabuilds.github.io/site-search-kit/>
**Source code:** <https://github.com/ViraBuilds/site-search-kit>

Plain HTML, CSS and vanilla JavaScript. Three files, no dependencies, no CDNs. Works from `file://`, GitHub Pages, Netlify, or any static host.

## What it does

Google's Custom Search JSON API shuts down on **1 January 2027**. If you run a small static site, that leaves you with hosted search boxes that want an account, an API key, or a monthly fee. Site Search Kit is the boring, honest alternative: you already know every URL on your site, so paste them once and get a search box that runs entirely in your visitor's browser.

**Who it's for:** small static sites — portfolios, tool directories, docs, landing pages — where a few dozen to a few hundred pages need a decent search box and nobody wants to run a backend.

## Screenshot

![Live screenshot of the Site Search Kit demo](https://api.microlink.io?url=https://virabuilds.github.io/site-search-kit/&screenshot=true&meta=false&embed=screenshot.url)

*Live screenshot of the Site Search Kit demo, captured on demand by [microlink](https://microlink.io) every time this README is viewed — it is fetched from the real deployed site, not a stored image.*

## How to use — 3 steps

1. **Add pages.** Paste your `sitemap.xml` XML text (titles are derived from the URLs; `<lastmod>` is kept), or paste a page list in `Title | URL | description | keywords` form, or add pages one by one in the table. There is also a best-effort *fetch from URL* — most servers block it (CORS), so pasting the XML is the reliable path.
2. **Try the search.** The live demo behaves exactly like your visitors' widget: instant results while you type, typo-tolerant fuzzy matching, title matches ranked above description/keyword matches, highlighted matches, result count + timing, full keyboard control (↑ ↓ Enter Esc).
3. **Export & embed.** Download `search-index.json`, copy the self-contained widget snippet, or download a standalone `search.html` page. Your pages and settings are autosaved in your browser's localStorage and can be exported/imported as a JSON project file.

## How to embed the widget

In step 3, click **Copy snippet** and paste it into any HTML page where you want the search box to appear:

```html
<body>
  <!-- your content ... -->

  <!-- Site Search Kit: the search box appears right here -->
  <script>
  (function(){
  "use strict";
  var SITE_SEARCH_INDEX = { "format": "site-search-kit-index", ... your pages ... };
  ...
  })();
  </script>
</body>
```

The snippet is one self-contained `<script>` block: your index, the styles, a search input, a results dropdown and the fuzzy matcher — nothing is loaded from anywhere else. You can give it an explicit mount point (`<div id="site-search-kit"></div>`); without one it appears where you pasted the script. To update the index after your pages change, re-export from the builder and paste the new JSON over the `SITE_SEARCH_INDEX` line — or serve the freshly downloaded `search-index.json` next to the widget and import it with the builder's **Import index JSON** button.

Prefer a dedicated page? Download `search.html` instead, upload it next to your `index.html`, and link to it from your navigation. It supports a `?q=` URL parameter.

## Honest limits

Stated plainly, because search tools have a habit of overstating what they do:

- **It searches only the pages you put in the index** — your own site, not the whole web. It is not a web crawler and never fetches your pages' content; it searches the titles, URLs, descriptions and keywords you gave it.
- **You regenerate the index when pages change.** New page? Update the list and re-export. Nothing detects this for you.
- **The index grows with your site.** It's embedded in the widget snippet, so a few hundred pages is comfortable; thousands get heavy and slow down the page.
- **No analytics, no click tracking.** Queries never leave the visitor's browser — which also means you'll never know what they searched for.
- **A live sitemap fetch is usually blocked by CORS.** That's the browser being careful, not a bug — download the `sitemap.xml` file and paste its XML text instead.
- Ranking is a small local algorithm (substring, word-prefix, subsequence and typo-distance matching), not a full-text search engine. It ranks title matches above description/keyword matches, that's all.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The builder UI (add pages → try the search → export) |
| `styles.css` | Builder styles, light + dark theme |
| `app.js` | Parsing, fuzzy search engine, exports, localStorage autosave |
| `README.md` | This file |
| `LICENSE` | MIT license |
| `.gitignore` | Editor/OS noise |

## Develop / deploy

No build step. Open `index.html` in a browser, or push the folder to a GitHub repository and enable GitHub Pages — the app is fully static.

The search demo on `index.html` loads a built-in sample index of 10 real ViraBuilds tools so you can try everything without adding a single page first. One click removes it.

## Donate

Site Search Kit is free and open source. If it saved you time, you can support the build — donations are 100% optional:

**TON:**

```
UQAdlJHWw-2wkhmYEQDVb-bfsNdwKEFfF5T4MtuBSw5GJrdD
```

**EVM** (works on any EVM-compatible chain):

```
0xf38cAF0757B611fD625cA2c392b24D79025D62c9
```

## License

[MIT](LICENSE) © ViraBuilds
