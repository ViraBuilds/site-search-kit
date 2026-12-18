/* ==========================================================================
   Site Search Kit — app.js
   A free, browser-only static-site search generator.
   Paste a sitemap.xml or page list → get a fuzzy search index and a
   drop-in widget. No server, no API key, no tracking, no dependencies.

   Honest limit: it searches only the pages you put in the index.
   Vanilla JS, classic script (no modules) so it also works from file://.
   ========================================================================== */
(function (global) {
'use strict';

var APP_VERSION = '1.0.0';
var STORE_KEY = 'ssk:project:v1';
var THEME_KEY = 'ssk:theme';

/* ======================================================================
   1 · Pure utilities (kept closure-free: the widget snippet re-uses
       these functions via Function.prototype.toString)
   ====================================================================== */

function foldChar(c) {
  var l = c.toLowerCase();
  if (l.length > 1) l = l.charAt(0);
  var n = l.normalize('NFD');
  return n.length ? n.charAt(0) : l;
}

/* Length-preserving normalize: lowercase + fold diacritics, one char in →
   one char out, so match indexes map 1:1 back onto the original string. */
function normKeep(s) {
  s = String(s == null ? '' : s);
  var out = '';
  for (var i = 0; i < s.length; i++) out += foldChar(s.charAt(i));
  return out;
}

function isWordChar(c) {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function tokenize(q) {
  var nk = normKeep(q).trim();
  if (!nk) return [];
  return nk.split(/\s+/);
}

/* ---------- URL helpers ---------- */

function normalizeUrl(u) {
  var s = String(u == null ? '' : u).trim();
  if (!s) return '';
  s = s.replace(/^"(.*)"$/, '$1').trim();
  s = s.split('#')[0].trim();            /* drop #fragments */
  if (/^https?:\/\//i.test(s)) return s;
  if (s === '/' || /^\/[^/]/.test(s)) return s;   /* site-relative */
  return '';
}

function urlKey(u) {
  return String(u == null ? '' : u).trim().replace(/\/+$/, '');
}

function prettyUrlText(url) {
  var s = String(url || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  try { s = decodeURI(s); } catch (e) { /* keep raw */ }
  return s;
}

function deriveTitleFromUrl(url, base, siteName) {
  var s = String(url || '').replace(/^https?:\/\//i, '');
  if (base) {
    var b = String(base).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (b && s.toLowerCase().indexOf(b.toLowerCase()) === 0) s = s.slice(b.length);
  }
  s = s.replace(/^\/+/, '').replace(/\/+$/, '');
  try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ }
  s = s.replace(/\.(html?|php|aspx?|md|txt)$/i, '');
  if (!s || /^(index|home|main)$/i.test(s)) {
    var name = String(siteName || '').trim();
    if (name) return name;
    var host = String(url || '').replace(/^https?:\/\//i, '').split('/')[0];
    return host || 'Home';
  }
  var seg = s.split('/').filter(Boolean).pop() || '';
  var title = seg.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) return 'Home';
  return title.split(' ').map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ');
}

/* ---------- Fuzzy matching primitives ---------- */

/* Optimal-string-alignment Damerau-Levenshtein with early cutoff. */
function dlDistance(a, b, maxDist) {
  if (a === b) return 0;
  var la = a.length, lb = b.length;
  if (!la) return lb;
  if (!lb) return la;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  var prev2 = new Array(lb + 1), prev = new Array(lb + 1), cur = new Array(lb + 1);
  var j;
  for (j = 0; j <= lb; j++) prev[j] = j;
  for (var i = 1; i <= la; i++) {
    cur[0] = i;
    var rowMin = i;
    for (var k = 1; k <= lb; k++) {
      var cost = a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1;
      var v = cur[k - 1] + 1;
      if (prev[k] + 1 < v) v = prev[k] + 1;
      if (prev[k - 1] + cost < v) v = prev[k - 1] + cost;
      if (i > 1 && k > 1 && a.charAt(i - 1) === b.charAt(k - 2) && a.charAt(i - 2) === b.charAt(k - 1)) {
        if (prev2[k - 2] + 1 < v) v = prev2[k - 2] + 1;
      }
      cur[k] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    var tmp = prev2; prev2 = prev; prev = cur; cur = tmp;
  }
  return prev[lb];
}

/* Greedy in-order subsequence match of tok inside nk. */
function subseqRange(tok, nk) {
  var ti = 0, start = -1, end = -1;
  for (var i = 0; i < nk.length && ti < tok.length; i++) {
    if (nk.charAt(i) === tok.charAt(ti)) {
      if (start === -1) start = i;
      end = i;
      ti++;
    }
  }
  if (ti < tok.length) return null;
  var span = end - start + 1;
  return { start: start, end: end, contig: tok.length / span };
}

/* Score one (normalized) token against one (normalized) field.
   Returns { score, ranges } for the best match type, or null.
   Tiers: exact substring 100+ > word prefix 70–90 > subsequence 30–65 >
   typo (Damerau distance) 26–54. */
function scoreTokenInField(tok, nk) {
  if (!tok || !nk) return null;
  var best = null;
  var tlen = tok.length;
  function consider(score, ranges) {
    if (!best || score > best.score) best = { score: score, ranges: ranges };
  }
  /* exact substring (all occurrences; word-boundary bonuses) */
  var idx = nk.indexOf(tok);
  while (idx !== -1) {
    var before = idx > 0 ? nk.charAt(idx - 1) : ' ';
    var after = idx + tlen < nk.length ? nk.charAt(idx + tlen) : ' ';
    var boundary = !isWordChar(before);
    var whole = boundary && !isWordChar(after);
    consider(100 + (boundary ? 25 : 0) + (whole ? 15 : 0), [[idx, idx + tlen]]);
    idx = nk.indexOf(tok, idx + tlen);
  }
  /* word list */
  var words = [];
  var wordStart = -1;
  for (var i = 0; i <= nk.length; i++) {
    var c = i < nk.length ? nk.charAt(i) : ' ';
    if (isWordChar(c)) { if (wordStart === -1) wordStart = i; }
    else if (wordStart !== -1) { words.push([wordStart, i, nk.slice(wordStart, i)]); wordStart = -1; }
  }
  /* word prefix ("invo" → "invoice") */
  for (var p = 0; p < words.length; p++) {
    var w = words[p][2];
    if (w.indexOf(tok) === 0 && tok.length < w.length) {
      consider(70 + 20 * (tlen / w.length), [[words[p][0], words[p][1]]]);
    }
  }
  /* subsequence ("ivgen" → "invoice generator") */
  if (tlen >= 3) {
    var sub = subseqRange(tok, nk);
    if (sub && sub.contig >= 0.45) consider(30 + 35 * sub.contig, [[sub.start, sub.end + 1]]);
  }
  /* typos ("invoce" → "invoice") */
  if (tlen >= 4) {
    var tol = tlen <= 6 ? 1 : 2;
    for (var d = 0; d < words.length; d++) {
      var ww = words[d][2];
      if (Math.abs(ww.length - tlen) > tol) continue;
      var dist = dlDistance(tok, ww, tol);
      if (dist > 0 && dist <= tol) consider(54 - 14 * dist, [[words[d][0], words[d][1]]]);
    }
  }
  return best;
}

function mergeRanges(ranges) {
  if (!ranges || !ranges.length) return [];
  var rs = ranges.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  var out = [rs[0].slice()];
  for (var i = 1; i < rs.length; i++) {
    var last = out[out.length - 1];
    if (rs[i][0] <= last[1]) { if (rs[i][1] > last[1]) last[1] = rs[i][1]; }
    else out.push(rs[i].slice());
  }
  return out;
}

/* Highlight every query token found in raw text (any match tier).
   Returns HTML-escaped markup with <mark> spans. */
function highlightMatches(raw, tokens) {
  raw = String(raw == null ? '' : raw);
  if (!tokens || !tokens.length) return escapeHtml(raw);
  var nk = normKeep(raw);
  var ranges = [];
  for (var i = 0; i < tokens.length; i++) {
    var r = scoreTokenInField(tokens[i], nk);
    if (r) for (var k = 0; k < r.ranges.length; k++) ranges.push(r.ranges[k]);
  }
  if (!ranges.length) return escapeHtml(raw);
  var merged = mergeRanges(ranges);
  /* expand marks to whole-word boundaries so prefix/fuzzy matches
     highlight cleanly ("invoic" → whole "Invoice"), then re-merge. */
  for (var m = 0; m < merged.length; m++) {
    var s0 = merged[m][0], e0 = merged[m][1];
    while (s0 > 0 && isWordChar(nk.charAt(s0 - 1))) s0--;
    while (e0 < nk.length && isWordChar(nk.charAt(e0))) e0++;
    merged[m][0] = s0; merged[m][1] = e0;
  }
  merged = mergeRanges(merged);
  var html = '', pos = 0;
  for (var j = 0; j < merged.length; j++) {
    var s = Math.min(merged[j][0], raw.length);
    var e = Math.min(merged[j][1], raw.length);
    if (e <= s || s < pos) continue;
    html += escapeHtml(raw.slice(pos, s)) + '<mark>' + escapeHtml(raw.slice(s, e)) + '</mark>';
    pos = e;
  }
  html += escapeHtml(raw.slice(pos));
  return html;
}

/* Trim long text to a window around the first token match. */
function truncateAround(raw, tokens, maxLen) {
  raw = String(raw == null ? '' : raw);
  maxLen = maxLen || 240;
  if (raw.length <= maxLen) return raw;
  var cut = 0;
  var nk = normKeep(raw);
  for (var i = 0; i < tokens.length && !cut; i++) {
    var r = scoreTokenInField(tokens[i], nk);
    if (r && r.ranges.length) cut = Math.max(0, r.ranges[0][0] - 80);
  }
  var end = Math.min(raw.length, cut + maxLen);
  return (cut > 0 ? '… ' : '') + raw.slice(cut, end) + (end < raw.length ? ' …' : '');
}

/* Build a result snippet: description → keywords → pretty URL,
   highlighting matches. Returns HTML. */
function makeSnippet(page, tokens) {
  var sources = [];
  if (page && page.description) sources.push(String(page.description));
  if (page && Array.isArray(page.keywords) && page.keywords.length) sources.push(page.keywords.join(', '));
  if (page && page.url) sources.push(prettyUrlText(page.url));
  if (!sources.length) return '';
  for (var i = 0; i < sources.length; i++) {
    var nk = normKeep(sources[i]);
    for (var t = 0; t < tokens.length; t++) {
      if (scoreTokenInField(tokens[t], nk)) {
        return highlightMatches(truncateAround(sources[i], tokens, 240), tokens);
      }
    }
  }
  return escapeHtml(truncateAround(sources[0], [], 240));
}

/* ======================================================================
   2 · Search engine
   ====================================================================== */

function prepareDocs(pages) {
  var docs = [];
  for (var i = 0; i < pages.length; i++) {
    var p = pages[i];
    docs.push({
      page: p,
      t: normKeep(p.title || ''),
      k: normKeep(Array.isArray(p.keywords) ? p.keywords.join(' ') : String(p.keywords || '')),
      d: normKeep(p.description || ''),
      u: normKeep(p.url || '')
    });
  }
  return docs;
}

/* AND semantics: every token must match ≥1 field.
   Field weights: title 1.0 · keywords 0.85 · description 0.65 · url 0.5
   → title matches always rank above description/keyword-only matches.
   +6 per token that matches several fields, ×1.15 when all tokens
   match in the title. Ties break alphabetically by title. */
function searchDocs(query, docs) {
  var tokens = tokenize(query);
  var results = [];
  if (!tokens.length) return { tokens: tokens, results: results };
  for (var d = 0; d < docs.length; d++) {
    var doc = docs[d];
    var total = 0, allInTitle = true, ok = true;
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t];
      var best = -1, hits = 0, inTitle = false, s;
      var r = scoreTokenInField(tok, doc.t);
      if (r) { hits++; inTitle = true; s = r.score * 1.0; if (s > best) best = s; }
      r = scoreTokenInField(tok, doc.k);
      if (r) { hits++; s = r.score * 0.85; if (s > best) best = s; }
      r = scoreTokenInField(tok, doc.d);
      if (r) { hits++; s = r.score * 0.65; if (s > best) best = s; }
      r = scoreTokenInField(tok, doc.u);
      if (r) { hits++; s = r.score * 0.5; if (s > best) best = s; }
      if (best < 0) { ok = false; break; }
      if (!inTitle) allInTitle = false;
      if (hits >= 2) total += 6;
      total += best;
    }
    if (!ok) continue;
    if (allInTitle) total *= 1.15;
    results.push({ page: doc.page, score: total });
  }
  results.sort(function (a, b) {
    return b.score - a.score || String(a.page.title || '').localeCompare(String(b.page.title || ''));
  });
  return { tokens: tokens, results: results };
}

/* ======================================================================
   3 · Parsers
   ====================================================================== */

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
    .replace(/&#([0-9]+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripCdata(s) {
  return String(s == null ? '' : s).replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');
}

function getXmlTag(block, tag) {
  var re = new RegExp('<(?:[A-Za-z_][\\w.-]*:)?' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z_][\\w.-]*:)?' + tag + '\\s*>', 'i');
  var m = block.match(re);
  if (!m) return '';
  return decodeEntities(stripCdata(m[1])).trim();
}

/* Parse sitemap.xml text. Handles <urlset> (with optional <lastmod>),
   <sitemapindex> (reports child sitemaps instead of lying), namespace
   prefixes, CDATA and XML entities. */
function parseSitemapXml(xml, opts) {
  opts = opts || {};
  var res = { kind: '', pages: [], childSitemaps: [], warnings: [], errors: [] };
  var text = String(xml == null ? '' : xml);
  if (!text.trim()) { res.errors.push('Paste the XML content of your sitemap first.'); return res; }
  var base = String(opts.base || '');
  var siteName = String(opts.siteName || '');

  function addPage(rawUrl, lastmod) {
    var url = normalizeUrl(rawUrl);
    if (!url) return false;
    if (base && url.charAt(0) === '/') url = base.replace(/\/+$/, '') + url;
    var key = urlKey(url);
    for (var i = 0; i < res.pages.length; i++) {
      if (urlKey(res.pages[i].url) === key) return false;
    }
    res.pages.push({
      id: '',
      title: deriveTitleFromUrl(url, base, siteName),
      url: url,
      description: '',
      keywords: [],
      lastmod: String(lastmod || '')
    });
    return true;
  }

  var isIndex = /<sitemapindex[\s>]/i.test(text);
  var isUrlset = /<urlset[\s>]/i.test(text);

  if (isIndex) {
    res.kind = 'sitemapindex';
    var sblocks = text.match(/<sitemap[\s>][\s\S]*?<\/sitemap\s*>/gi) || [];
    for (var i = 0; i < sblocks.length; i++) {
      var loc = getXmlTag(sblocks[i], 'loc');
      if (loc) res.childSitemaps.push(loc);
    }
    if (!res.childSitemaps.length) {
      res.errors.push('This is a sitemap index but no <sitemap> entries were found in it.');
    } else {
      res.warnings.push('This file is a sitemap index pointing to ' + res.childSitemaps.length + ' child sitemap(s) — paste each child sitemap\u2019s XML here to get its pages.');
    }
    return res;
  }

  if (isUrlset || /<(?:[\w.-]+:)?loc[\s>]/i.test(text)) {
    res.kind = isUrlset ? 'urlset' : 'loose';
    var ublocks = text.match(/<url[\s>][\s\S]*?<\/url\s*>/gi) || [];
    if (ublocks.length) {
      for (var u = 0; u < ublocks.length; u++) {
        addPage(getXmlTag(ublocks[u], 'loc'), getXmlTag(ublocks[u], 'lastmod'));
      }
    } else {
      var locRe = /<(?:[\w.-]+:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/gi;
      var m, count = 0;
      while ((m = locRe.exec(text)) !== null) {
        if (addPage(decodeEntities(stripCdata(m[1])).trim(), '')) count++;
      }
      if (count) res.warnings.push('No <url> blocks found — imported <loc> entries directly.');
    }
    if (!res.pages.length && !res.warnings.length) {
      res.errors.push('No <loc> URLs found — is this a valid sitemap.xml?');
    }
    return res;
  }

  res.errors.push('No sitemap XML detected — expected a <urlset> or <sitemapindex> element.');
  return res;
}

/* Parse a "Title | URL | optional description | optional keywords" list. */
function parsePageList(text, opts) {
  opts = opts || {};
  var res = { pages: [], errors: [], warnings: [] };
  var base = String(opts.base || '');
  var siteName = String(opts.siteName || '');
  var lines = String(text == null ? '' : text).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(0) === '#') continue;
    var ln = i + 1;
    var parts = line.split('|').map(function (p) { return p.trim(); });
    var url, title, description = '', keywords = [];
    if (parts.length === 1) {
      url = normalizeUrl(parts[0]);
      if (!url) { res.errors.push('Line ' + ln + ': not a valid page URL.'); continue; }
      title = '';
    } else {
      url = normalizeUrl(parts[1] || '');
      if (!url) { res.errors.push('Line ' + ln + ': URL missing or invalid.'); continue; }
      title = parts[0] || '';
      description = parts[2] || '';
      var kwRaw = parts.slice(3).join(',');
      keywords = kwRaw.split(',').map(function (k) { return k.trim(); }).filter(Boolean);
    }
    if (base && url.charAt(0) === '/') url = base.replace(/\/+$/, '') + url;
    if (!title) title = deriveTitleFromUrl(url, base, siteName);
    res.pages.push({ id: '', title: title, url: url, description: description, keywords: keywords, lastmod: '' });
  }
  return res;
}

/* Merge incoming pages into existing, skipping URLs already present. */
function dedupeMerge(existing, incoming) {
  var pages = (existing || []).slice();
  var added = 0, skipped = 0;
  for (var i = 0; i < incoming.length; i++) {
    var p = incoming[i];
    var key = urlKey(p.url);
    var dup = false;
    for (var j = 0; j < pages.length; j++) {
      if (urlKey(pages[j].url) === key) { dup = true; break; }
    }
    if (dup) { skipped++; continue; }
    pages.push(p);
    added++;
  }
  return { pages: pages, added: added, skipped: skipped };
}

/* ======================================================================
   4 · Exports
   ====================================================================== */

function buildIndexObject(project) {
  var pages = ((project && project.pages) || []).map(function (p) {
    return {
      title: String(p.title || ''),
      url: String(p.url || ''),
      description: String(p.description || ''),
      keywords: Array.isArray(p.keywords) ? p.keywords.slice() : [],
      lastmod: String(p.lastmod || '')
    };
  });
  return {
    format: 'site-search-kit-index',
    version: 1,
    generated: new Date().toISOString(),
    site: {
      name: String((project && project.site && project.site.name) || ''),
      base: String((project && project.site && project.site.base) || '')
    },
    count: pages.length,
    pages: pages
  };
}

/* JSON that is safe to embed inside a <script> block on any page. */
function stringifyIndex(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function indexSizeKb(str) {
  var s = String(str == null ? '' : str);
  var bytes;
  if (typeof TextEncoder !== 'undefined') bytes = new TextEncoder().encode(s).length;
  else if (typeof Buffer !== 'undefined' && Buffer.byteLength) bytes = Buffer.byteLength(s, 'utf8');
  else bytes = s.length;
  return bytes / 1024;
}

/* The widget re-uses the exact engine functions from this file. */
var CORE_FNS = [foldChar, normKeep, isWordChar, escapeHtml, tokenize, subseqRange, dlDistance,
  scoreTokenInField, mergeRanges, highlightMatches, truncateAround, prettyUrlText,
  prepareDocs, searchDocs, makeSnippet];

function coreSource() {
  return CORE_FNS.map(function (fn) { return fn.toString(); }).join('\n') + '\n/*SSK:CORE-END*/';
}

var WIDGET_CSS = [
'.ssk{position:relative;max-width:560px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:15px;color:#181a20;--ssk-mark:#fde68a;--ssk-mark-ink:#44380a}',
'.ssk-input{width:100%;box-sizing:border-box;padding:10px 14px;border:1px solid #d2cfc4;border-radius:10px;background:#fff;color:#181a20;font:inherit;outline:none}',
'.ssk-input:focus{border-color:#4f46e5;box-shadow:0 0 0 3px rgba(79,70,229,.18)}',
'.ssk-panel{position:absolute;top:calc(100% + 6px);left:0;right:0;background:#fff;border:1px solid #e5e3db;border-radius:12px;box-shadow:0 12px 34px rgba(15,17,24,.16);z-index:2147483000;display:none;overflow:hidden}',
'.ssk-panel.ssk-open{display:block}',
'.ssk-items{max-height:320px;overflow-y:auto;padding:6px}',
'.ssk-item{display:block;padding:8px 10px;border-radius:8px;text-decoration:none;color:#181a20}',
'.ssk-item:hover,.ssk-item[aria-selected="true"]{background:#eef0ff}',
'.ssk-t{display:block;font-weight:600}',
'.ssk-u{display:block;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#6b7280;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.ssk-s{display:block;font-size:13px;color:#4b5563;margin-top:2px}',
'.ssk-t mark,.ssk-s mark{background:var(--ssk-mark);color:var(--ssk-mark-ink);border-radius:2px;padding:0 1px}',
'.ssk-empty{padding:14px 12px;font-size:13px;color:#6b7280}',
'.ssk-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 12px;border-top:1px solid #eceae4;font-size:11.5px;color:#6b7280}',
'.ssk-foot a{color:#4f46e5;text-decoration:none;font-weight:600}',
'.ssk-foot a:hover{text-decoration:underline}',
'@media (prefers-color-scheme:dark){.ssk{color:#e7e9ee}.ssk-input{background:#16181d;border-color:#3b4250;color:#e7e9ee}.ssk-panel{background:#1b1e25;border-color:#343945;box-shadow:0 12px 34px rgba(0,0,0,.55)}.ssk-item{color:#e7e9ee}.ssk-item:hover,.ssk-item[aria-selected="true"]{background:#272b3d}.ssk{--ssk-mark:#6d5c11;--ssk-mark-ink:#f4f1d0}.ssk-s{color:#a4abb8}.ssk-u{color:#8b93a1}.ssk-foot{border-color:#2c313b;color:#8b93a1}.ssk-foot a{color:#8d95fb}}'
].join('\n');

var BOOT_WIDGET = [
'var CFG = SITE_SEARCH_CONFIG || {};',
'var LIMIT = CFG.limit || 8;',
'var MOUNT_ID = CFG.mountId || "site-search-kit";',
'var docs = prepareDocs(SITE_SEARCH_INDEX.pages || []);',
'var mount = document.getElementById(MOUNT_ID) || (document.currentScript && document.currentScript.parentNode) || document.body;',
'var uid = "ssk" + Math.random().toString(36).slice(2, 8);',
'var ph = String(CFG.placeholder || "Search\\u2026").replace(/"/g, "&quot;");',
'var root = document.createElement("div");',
'root.className = "ssk";',
'root.innerHTML = \'<input class="ssk-input" type="search" autocomplete="off" spellcheck="false" placeholder="\' + ph + \'"\' +',
' \' aria-label="Search this site" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="\' + uid + \'-list">\' +',
' \'<div class="ssk-panel" id="\' + uid + \'-panel"><div class="ssk-items" id="\' + uid + \'-list" role="listbox"></div>\' +',
' \'<div class="ssk-foot"><span class="ssk-meta" aria-live="polite"></span>\' +',
' (CFG.credit === false ? \'\' : \'<a class="ssk-credit" href="https://github.com/ViraBuilds/site-search-kit" target="_blank" rel="noopener">Site Search Kit</a>\') +',
' \'</div></div>\';',
'mount.appendChild(root);',
'var input = root.querySelector(".ssk-input");',
'var panel = root.querySelector(".ssk-panel");',
'var items = root.querySelector(".ssk-items");',
'var meta = root.querySelector(".ssk-meta");',
'var active = -1, lastTokens = [], lastCount = 0, timer = null;',
'function shown() { return items.querySelectorAll(".ssk-item"); }',
'function setActive(i) {',
'  var list = shown();',
'  if (!list.length) { active = -1; input.removeAttribute("aria-activedescendant"); return; }',
'  active = Math.max(0, Math.min(i, list.length - 1));',
'  for (var k = 0; k < list.length; k++) list[k].setAttribute("aria-selected", k === active ? "true" : "false");',
'  input.setAttribute("aria-activedescendant", list[active].id);',
'  list[active].scrollIntoView({ block: "nearest" });',
'}',
'function close() { panel.classList.remove("ssk-open"); input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; }',
'function render() {',
'  var q = input.value;',
'  var t0 = performance.now();',
'  var out = searchDocs(q, docs);',
'  var ms = Math.max(0.05, performance.now() - t0);',
'  lastTokens = out.tokens; lastCount = out.results.length;',
'  if (!out.tokens.length) { items.innerHTML = ""; meta.textContent = (SITE_SEARCH_INDEX.count || docs.length) + " pages indexed \\u2014 type to search."; close(); return; }',
'  input.setAttribute("aria-expanded", "true"); panel.classList.add("ssk-open");',
'  if (!out.results.length) {',
'    items.innerHTML = \'<div class="ssk-empty">No matches for \\u201C\' + escapeHtml(q) + \'\\u201D \\u2014 try a shorter query.</div>\';',
'    meta.textContent = "0 results \\u00B7 " + ms.toFixed(1) + " ms"; return;',
'  }',
'  var html = "";',
'  var n = Math.min(LIMIT, out.results.length);',
'  for (var i = 0; i < n; i++) {',
'    var r = out.results[i];',
'    var snip = makeSnippet(r.page, out.tokens);',
'    html += \'<a class="ssk-item" role="option" id="\' + uid + \'-o\' + i + \'" aria-selected="false" href="\' + escapeHtml(r.page.url) + \'">\' +',
'      \'<span class="ssk-t">\' + highlightMatches(r.page.title || prettyUrlText(r.page.url), out.tokens) + \'</span>\' +',
'      \'<span class="ssk-u">\' + escapeHtml(prettyUrlText(r.page.url)) + \'</span>\' +',
'      (snip ? \'<span class="ssk-s">\' + snip + \'</span>\' : \'\') + \'</a>\';',
'  }',
'  items.innerHTML = html;',
'  meta.textContent = out.results.length + (out.results.length === 1 ? " result \\u00B7 " : " results \\u00B7 ") + ms.toFixed(1) + " ms";',
'  setActive(-1);',
'}',
'input.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(render, 90); });',
'input.addEventListener("focus", function () { if (input.value) render(); });',
'input.addEventListener("keydown", function (e) {',
'  var list = shown();',
'  if (e.key === "ArrowDown") { if (list.length) { e.preventDefault(); setActive(active < 0 ? 0 : active + 1); } }',
'  else if (e.key === "ArrowUp") { if (list.length) { e.preventDefault(); setActive(active < 0 ? list.length - 1 : active - 1); } }',
'  else if (e.key === "Enter") {',
'    var idx = active < 0 ? 0 : active;',
'    if (list.length && list[idx] && list[idx].href) { window.location.assign(list[idx].href); }',
'  }',
'  else if (e.key === "Escape") { input.value = ""; close(); items.innerHTML = ""; meta.textContent = (SITE_SEARCH_INDEX.count || docs.length) + " pages indexed."; }',
'});',
'panel.addEventListener("pointerdown", function (e) { e.preventDefault(); });',
'document.addEventListener("click", function (e) { if (!root.contains(e.target)) close(); });'
].join('\n');

function buildWidgetSnippet(indexStr, opts) {
  opts = opts || {};
  var cfg = {
    limit: opts.limit || 8,
    placeholder: opts.placeholder || 'Search\u2026',
    mountId: opts.mountId || 'site-search-kit',
    credit: opts.credit !== false
  };
  var header = '<!-- Site Search Kit v' + APP_VERSION + ' drop-in widget. Generated ' + new Date().toISOString().slice(0, 10) + '.' +
    ' To update the index: export a fresh search-index.json and paste it over the SITE_SEARCH_INDEX line below.' +
    ' Mount point (optional): <div id="site-search-kit"></div> \u2014 without it the widget appears where this script is placed. -->';
  var code = '(function(){\n"use strict";\nvar SITE_SEARCH_INDEX = ' + indexStr + ';\n' +
    'var SITE_SEARCH_CONFIG = ' + JSON.stringify(cfg) + ';\n' +
    coreSource() + '\n' +
    'var css = document.createElement("style");\ncss.textContent = ' + JSON.stringify(WIDGET_CSS) + ';\n' +
    'document.head.appendChild(css);\n' +
    BOOT_WIDGET + '\n})();';
  return header + '\n<script>\n' + code + '\n</' + 'script>';
}

var PAGE_CSS = [
'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:15.5px;line-height:1.6;color:#1b1d24;background:#f5f4ef;-webkit-font-smoothing:antialiased}',
'main{max-width:620px;margin:0 auto;padding:48px 20px 60px}',
'.ssk-site{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#4f46e5;margin:0 0 6px}',
'h1{font-size:1.9rem;letter-spacing:-.02em;margin:0 0 18px}',
'#ssk-q{width:100%;box-sizing:border-box;padding:12px 16px;font-size:16px;font-family:inherit;border:1px solid #d2cfc4;border-radius:11px;background:#fff;color:#1b1d24;outline:none}',
'#ssk-q:focus{border-color:#4f46e5;box-shadow:0 0 0 3px rgba(79,70,229,.18)}',
'#ssk-results{margin-top:14px;display:grid;gap:8px}',
'.ssk-res{display:block;padding:11px 14px;border-radius:11px;background:#fff;border:1px solid #e5e3db;text-decoration:none;color:#1b1d24}',
'.ssk-res:hover{border-color:#4f46e5;background:#eef0ff}',
'.ssk-t{display:block;font-weight:650;font-size:15.5px}',
'.ssk-u{display:block;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#6b7280;margin-top:2px;word-break:break-all}',
'.ssk-s{display:block;font-size:13.5px;color:#4b5563;margin-top:4px}',
'.ssk-t mark,.ssk-s mark{background:#fde68a;color:#44380a;border-radius:2px;padding:0 1px}',
'.ssk-none{padding:16px;color:#5d6472;background:#fff;border:1px dashed #d2cfc4;border-radius:11px}',
'#ssk-meta{margin-top:14px;font-size:12.5px;color:#5d6472;font-variant-numeric:tabular-nums}',
'footer{max-width:620px;margin:0 auto;padding:0 20px 40px;font-size:12.5px;color:#5d6472}',
'footer a{color:#4f46e5;font-weight:600}',
'@media (prefers-color-scheme:dark){body{background:#0e1013;color:#e7e9ee}.ssk-site{color:#8d95fb}#ssk-q{background:#16181d;border-color:#3b4250;color:#e7e9ee}.ssk-res{background:#16181d;border-color:#262a33;color:#e7e9ee}.ssk-res:hover{border-color:#8d95fb;background:#272b3d}.ssk-t mark,.ssk-s mark{background:#6d5c11;color:#f4f1d0}.ssk-s{color:#a4abb8}.ssk-u{color:#8b93a1}.ssk-none{background:#16181d;border-color:#3b4250;color:#98a0ae}#ssk-meta{color:#98a0ae}footer{color:#98a0ae}footer a{color:#8d95fb}}'
].join('\n');

var BOOT_STANDALONE = [
'var docs = prepareDocs(SITE_SEARCH_INDEX.pages || []);',
'var input = document.getElementById("ssk-q");',
'var list = document.getElementById("ssk-results");',
'var meta = document.getElementById("ssk-meta");',
'var active = -1, lastTokens = [];',
'function shown() { return list.querySelectorAll(".ssk-res"); }',
'function setActive(i) {',
'  var els = shown();',
'  if (!els.length) { active = -1; return; }',
'  active = Math.max(0, Math.min(i, els.length - 1));',
'  for (var k = 0; k < els.length; k++) els[k].setAttribute("aria-selected", k === active ? "true" : "false");',
'  els[active].scrollIntoView({ block: "nearest" });',
'}',
'function esc(s) { return String(s == null ? "" : s).replace(/[&<>\"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;" }[c]; }); }',
'function run() {',
'  var q = input.value;',
'  var t0 = performance.now();',
'  var out = searchDocs(q, docs);',
'  var ms = Math.max(0.05, performance.now() - t0);',
'  lastTokens = out.tokens;',
'  list.innerHTML = ""; active = -1;',
'  if (!out.tokens.length) { meta.textContent = "Type to search " + (SITE_SEARCH_INDEX.count || docs.length) + " pages."; return; }',
'  if (!out.results.length) {',
'    list.innerHTML = \'<div class="ssk-none">No matches for \\u201C\' + esc(q) + \'\\u201D \\u2014 try a shorter query.</div>\';',
'    meta.textContent = "0 results \\u00B7 " + ms.toFixed(1) + " ms"; return;',
'  }',
'  var n = Math.min(20, out.results.length);',
'  for (var i = 0; i < n; i++) {',
'    var r = out.results[i];',
'    var snip = makeSnippet(r.page, out.tokens);',
'    var a = document.createElement("a");',
'    a.className = "ssk-res"; a.href = r.page.url;',
'    a.setAttribute("role", "option"); a.setAttribute("aria-selected", "false");',
'    a.innerHTML = \'<span class="ssk-t">\' + highlightMatches(r.page.title || prettyUrlText(r.page.url), out.tokens) + \'</span>\' +',
'      \'<span class="ssk-u">\' + esc(prettyUrlText(r.page.url)) + \'</span>\' +',
'      (snip ? \'<span class="ssk-s">\' + snip + \'</span>\' : \'\');',
'    list.appendChild(a);',
'  }',
'  meta.textContent = out.results.length + (out.results.length === 1 ? " result \\u00B7 " : " results \\u00B7 ") + ms.toFixed(1) + " ms";',
'}',
'input.addEventListener("input", run);',
'input.addEventListener("keydown", function (e) {',
'  var els = shown();',
'  if (e.key === "ArrowDown") { if (els.length) { e.preventDefault(); setActive(active < 0 ? 0 : active + 1); } }',
'  else if (e.key === "ArrowUp") { if (els.length) { e.preventDefault(); setActive(active < 0 ? els.length - 1 : active - 1); } }',
'  else if (e.key === "Enter") {',
'    var idx = active < 0 ? 0 : active;',
'    if (els.length && els[idx] && els[idx].href) { window.location.assign(els[idx].href); }',
'  }',
'  else if (e.key === "Escape") { input.value = ""; run(); }',
'});',
'(function () {',
'  try { var q = new URLSearchParams(window.location.search).get("q"); if (q) { input.value = q; } } catch (e) {}',
'  run(); input.focus();',
'})();'
].join('\n');

function buildStandaloneHtml(indexStr, opts) {
  opts = opts || {};
  var siteName = String(opts.siteName || '').trim() || 'This site';
  var backHref = String(opts.base || '').trim().replace(/\/+$/, '');
  var back = backHref
    ? '<a class="ssk-back" href="' + escapeHtml(backHref) + '/">&larr; ' + escapeHtml(siteName) + '</a>'
    : '<span class="ssk-back">' + escapeHtml(siteName) + '</span>';
  return '<!doctype html>\n<html lang="en">\n<head>\n' +
'<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
'<title>' + escapeHtml(siteName) + ' \u2014 Search</title>\n' +
'<meta name="description" content="Search ' + escapeHtml(siteName) + ' pages. Instant, fuzzy, private \u2014 runs entirely in your browser.">\n' +
'<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 32 32\'%3E%3Crect width=\'32\' height=\'32\' rx=\'7\' fill=\'%234f46e5\'/%3E%3Ccircle cx=\'14\' cy=\'14\' r=\'6.5\' fill=\'none\' stroke=\'white\' stroke-width=\'2.6\'/%3E%3Cline x1=\'19\' y1=\'19\' x2=\'25\' y2=\'25\' stroke=\'white\' stroke-width=\'2.6\' stroke-linecap=\'round\'/%3E%3C/svg%3E">\n' +
'<style>\n' + PAGE_CSS + '\n</style>\n</head>\n<body>\n<main>\n' +
'<p class="ssk-site">' + escapeHtml(siteName) + '</p>\n' +
'<h1>Search</h1>\n' +
'<input id="ssk-q" type="search" placeholder="Search\\u2026" role="combobox" aria-expanded="false" aria-controls="ssk-results" aria-autocomplete="list" aria-label="Search this site" autocomplete="off" spellcheck="false">\n' +
'<div id="ssk-results" role="listbox" aria-label="Search results"></div>\n' +
'<p id="ssk-meta" aria-live="polite"></p>\n' +
'</main>\n<footer>Powered by <a href="https://github.com/ViraBuilds/site-search-kit" target="_blank" rel="noopener">Site Search Kit</a> \u2014 free static-site search. No server, no API key, no tracking. This page searches only the pages listed in its index.</footer>\n' +
'<script>\n(function(){\n"use strict";\nvar SITE_SEARCH_INDEX = ' + indexStr + ';\nvar SITE_SEARCH_CONFIG = ' + JSON.stringify({ limit: 20, placeholder: 'Search\u2026' }) + ';\n' +
coreSource() + '\n' + BOOT_STANDALONE + '\n})();\n</' + 'script>\n</body>\n</html>';
}

/* ======================================================================
   5 · Sample index — 10 real, verified ViraBuilds free tools
       (all URLs are live GitHub Pages sites, verified 2026-12-18)
   ====================================================================== */

var SAMPLE_SITE = { name: 'ViraBuilds', base: 'https://virabuilds.github.io' };
var SAMPLE_PAGES = [
  { title: 'Free Tools Hub \u2014 19 free tools by ViraBuilds', url: 'https://virabuilds.github.io/free-tools-hub/', description: 'The front door to every live ViraBuilds tool: 19 free, open-source tools for paperwork, business, marketing, automation and creators \u2014 with search, category filters and honest notes on every card. No signup, no tracking.', keywords: ['tools hub', 'directory', 'free tools', 'open source', 'virabuilds'] },
  { title: 'Invoice Generator', url: 'https://virabuilds.github.io/invoice-generator/', description: 'Free invoice maker that runs entirely in your browser \u2014 line items, tax and discount, currency switcher, print-to-PDF and a payment QR code. No signup, no backend, your data never leaves your device.', keywords: ['invoice', 'billing', 'pdf', 'receipt', 'freelance', 'business'] },
  { title: 'Quote Generator', url: 'https://virabuilds.github.io/quote-generator/', description: 'Quote and estimate maker with expiry date, deposit and balance, a shareable read-only link and print-to-PDF. Free, no signup, no backend \u2014 your data stays on your device.', keywords: ['quote', 'estimate', 'proposal', 'pricing', 'pdf', 'freelance'] },
  { title: 'Price List Maker', url: 'https://virabuilds.github.io/price-list-maker/', description: 'Free, printable A4 price list or menu for salons, caf\u00E9s and shops \u2014 customizable themes and currencies, plus a shareable phone link. Runs locally in your browser.', keywords: ['price list', 'menu', 'printable', 'salon', 'cafe', 'a4', 'prices'] },
  { title: 'Booking Page Starter', url: 'https://virabuilds.github.io/booking-page-starter/', description: 'Booking page for salons and barbers \u2014 services, time slots, confirmation, and Telegram forwarding via your own Cloudflare Worker.', keywords: ['booking', 'appointments', 'salon', 'barber', 'scheduler', 'reservation'] },
  { title: 'MVP Website Starter', url: 'https://virabuilds.github.io/mvp-website-starter/', description: 'One-page small-business website template \u2014 one-tap call and booking, prices as plain text, opening hours and reviews. Easy to edit, no build step.', keywords: ['website', 'template', 'small business', 'one page', 'mvp', 'landing'] },
  { title: 'QR Link Toolkit', url: 'https://virabuilds.github.io/qr-link-toolkit/', description: 'QR codes for URLs, Wi-Fi, vCard contacts and email, a UTM campaign builder, and one-click WhatsApp/Telegram chat links \u2014 everything generated on your device.', keywords: ['qr code', 'wifi', 'vcard', 'utm', 'whatsapp', 'telegram', 'link'] },
  { title: 'Link-in-Bio Maker', url: 'https://virabuilds.github.io/link-in-bio-maker/', description: 'Download one self-owned link-in-bio HTML page \u2014 no account, no forced branding, works on any static host.', keywords: ['link in bio', 'links page', 'instagram', 'tiktok', 'bio', 'html'] },
  { title: 'Website Chatbot Widget', url: 'https://virabuilds.github.io/website-chatbot-widget/', description: 'Embeddable FAQ chat widget that answers only from your own FAQ text, honestly says \u201CI don\u2019t know\u201D when it can\u2019t, and hands off to Telegram, phone or WhatsApp. One script tag, no monthly fee.', keywords: ['chatbot', 'chat widget', 'faq', 'support', 'embed', 'messenger'] },
  { title: 'AI Visibility Kit', url: 'https://virabuilds.github.io/ai-visibility-kit/', description: 'Browser-only kit that generates llms.txt, AI-crawler robots rules, LocalBusiness/FAQ JSON-LD and 20 buyer questions \u2014 prepares your site to be quoted in AI answers, without tracking.', keywords: ['llms.txt', 'seo', 'aeo', 'schema', 'json-ld', 'ai crawlers', 'visibility'] }
];

/* ======================================================================
   6 · Storage & state
   ====================================================================== */

var uidCounter = 0;
function uid() { uidCounter++; return 'p' + uidCounter + '-' + Math.random().toString(36).slice(2, 8); }

function normalizeKeywords(k) {
  if (Array.isArray(k)) return k.map(function (x) { return String(x).trim(); }).filter(Boolean);
  if (typeof k === 'string') return k.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  return [];
}

function normalizePage(p) {
  p = p && typeof p === 'object' ? p : {};
  return {
    id: String(p.id || uid()),
    title: String(p.title || ''),
    url: String(p.url || ''),
    description: String(p.description || ''),
    keywords: normalizeKeywords(p.keywords),
    lastmod: String(p.lastmod || ''),
    sample: !!p.sample
  };
}

function sampleProject() {
  return {
    site: { name: SAMPLE_SITE.name, base: SAMPLE_SITE.base },
    pages: SAMPLE_PAGES.map(function (p) { return normalizePage(Object.assign({}, p, { sample: true })); })
  };
}

function storageOk() {
  try { localStorage.setItem('ssk:test', '1'); localStorage.removeItem('ssk:test'); return true; }
  catch (e) { return false; }
}

/* ======================================================================
   7 · UI application (browser only)
   ====================================================================== */

function initApp() {
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    themeToggle: $('themeToggle'), siteName: $('siteName'), siteBase: $('siteBase'),
    sitemapXml: $('sitemapXml'), btnParseSitemap: $('btnParseSitemap'), sitemapStatus: $('sitemapStatus'),
    sitemapUrl: $('sitemapUrl'), btnFetchSitemap: $('btnFetchSitemap'), fetchStatus: $('fetchStatus'),
    pageList: $('pageList'), btnParseList: $('btnParseList'), listStatus: $('listStatus'),
    pageForm: $('pageForm'), pTitle: $('pTitle'), pUrl: $('pUrl'), pDesc: $('pDesc'),
    pKeywords: $('pKeywords'), pEditId: $('pEditId'), btnAddPage: $('btnAddPage'),
    btnCancelEdit: $('btnCancelEdit'), pagesStatus: $('pagesStatus'),
    pagesBody: $('pagesBody'), pagesCount: $('pagesCount'),
    btnRemoveSample: $('btnRemoveSample'), btnLoadSample: $('btnLoadSample'),
    idxStats: $('idxStats'), sampleChip: $('sampleChip'),
    demoSearch: $('demoSearch'), demoResults: $('demoResults'), demoMeta: $('demoMeta'),
    demoEmpty: $('demoEmpty'), demoNoResults: $('demoNoResults'),
    emptyChips: $('emptyChips'), noResultChips: $('noResultChips'), noResultQuery: $('noResultQuery'),
    btnExportIndex: $('btnExportIndex'), indexMeta: $('indexMeta'), importIndexFile: $('importIndexFile'),
    btnCopySnippet: $('btnCopySnippet'), snippetSize: $('snippetSize'), snippetPreview: $('snippetPreview'),
    btnDownloadSearchHtml: $('btnDownloadSearchHtml'),
    btnExportProject: $('btnExportProject'), importProjectFile: $('importProjectFile'), btnClearAll: $('btnClearAll'),
    toast: $('toast'), saveStatus: $('saveStatus')
  };
  if (!el.demoSearch) return;

  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var tabpanels = { 'tab-sitemap': $('panel-sitemap'), 'tab-list': $('panel-list'), 'tab-manual': $('panel-manual') };

  var state = null;
  var docs = [];
  var editingId = null;
  var snippetCache = '';
  var saveTimer = null;
  var toastTimer = null;
  var demoActive = -1;
  var demoResults = [];

  /* ---------- helpers ---------- */
  function setStatus(node, cls, text) { node.className = 'status' + (cls ? ' ' + cls : ''); node.textContent = text; }
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); el.toast.hidden = true; }, 3200);
  }
  function nowTime() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function saveProject() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, site: state.site, pages: state.pages, savedAt: new Date().toISOString() }));
      el.saveStatus.textContent = 'Autosaved in this browser \u00B7 ' + nowTime();
    } catch (e) {
      el.saveStatus.textContent = 'Storage unavailable \u2014 changes will not persist.';
    }
  }
  function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveProject, 350); }
  function downloadBlob(filename, mime, text) {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }
  function baseVal() { return el.siteBase.value.trim(); }
  function nameVal() { return el.siteName.value.trim(); }

  /* ---------- rendering ---------- */
  function renderTable() {
    el.pagesBody.innerHTML = '';
    var pages = state.pages;
    if (!pages.length) {
      var tr = document.createElement('tr');
      tr.className = 'empty-row';
      var td = document.createElement('td');
      td.colSpan = 5;
      td.textContent = 'No pages yet \u2014 parse a sitemap, paste a page list, or add one manually above.';
      tr.appendChild(td);
      el.pagesBody.appendChild(tr);
    }
    pages.forEach(function (p, i) {
      var tr = document.createElement('tr');
      function td(cls) { var c = document.createElement('td'); if (cls) c.className = cls; tr.appendChild(c); return c; }
      var t = td('cell-title');
      var link = document.createElement('a');
      link.className = 'rowlink';
      link.href = p.url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = p.title || '(untitled)';
      t.appendChild(link);
      if (p.sample) {
        var tag = document.createElement('span');
        tag.className = 'sample-tag';
        tag.textContent = 'SAMPLE';
        t.appendChild(tag);
      }
      td('cell-url').textContent = p.url;
      td('cell-desc').textContent = p.description || '';
      td('cell-kw').textContent = (p.keywords || []).join(', ');
      var act = td('cell-actions');
      var btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'btn btn-ghost btn-sm';
      btnEdit.textContent = 'Edit';
      btnEdit.setAttribute('aria-label', 'Edit page ' + (i + 1));
      var btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn btn-danger btn-sm';
      btnDel.textContent = 'Delete';
      btnDel.setAttribute('aria-label', 'Delete page ' + (i + 1));
      act.appendChild(btnEdit);
      act.appendChild(btnDel);
      btnEdit.addEventListener('click', function () { startEdit(p.id); });
      btnDel.addEventListener('click', function () { deletePage(p.id); });
      el.pagesBody.appendChild(tr);
    });
    el.pagesCount.textContent = pages.length + (pages.length === 1 ? ' page in project' : ' pages in project');
    var hasSample = pages.some(function (p) { return p.sample; });
    el.btnRemoveSample.hidden = !hasSample;
    el.btnLoadSample.hidden = pages.some(function (p) { return p.sample; });
  }

  function refreshSnippetCache() {
    var indexStr = stringifyIndex(buildIndexObject(state));
    var indexKb = indexSizeKb(indexStr).toFixed(1);
    snippetCache = buildWidgetSnippet(indexStr, { siteName: state.site.name, base: state.site.base });
    var snippetKb = indexSizeKb(snippetCache).toFixed(1);
    el.snippetPreview.textContent = snippetCache;
    el.snippetSize.textContent = 'Snippet \u2248 ' + snippetKb + ' KB \u00B7 zero dependencies';
    el.indexMeta.textContent = state.pages.length + ' pages \u00B7 index \u2248 ' + indexKb + ' KB';
  }

  function rebuildDocs() {
    docs = prepareDocs(state.pages);
    var kb = indexSizeKb(stringifyIndex(buildIndexObject(state))).toFixed(1);
    el.idxStats.textContent = state.pages.length + (state.pages.length === 1 ? ' page \u00B7 ' : ' pages \u00B7 ') + kb + ' KB index';
    el.sampleChip.hidden = !state.pages.some(function (p) { return p.sample; });
    refreshSnippetCache();
    renderSuggestions();
    runDemoSearch();
  }

  function renderAll() {
    renderTable();
    rebuildDocs();
  }

  function saveAndRender() { saveProject(); renderAll(); }

  /* ---------- suggestions ---------- */
  function pickKeywords(n) {
    var out = [];
    var pages = state.pages;
    if (!pages.length) return out;
    var step = Math.max(1, Math.floor(pages.length / n));
    for (var i = 0; i < pages.length && out.length < n; i += step) {
      var kws = pages[i].keywords || [];
      var pick = kws[0] || (pages[i].title || '').split(' ')[0] || '';
      pick = pick.toLowerCase();
      if (pick && out.indexOf(pick) === -1) out.push(pick);
    }
    return out;
  }
  function renderSuggestions() {
    function fill(container, words) {
      container.innerHTML = '';
      words.forEach(function (w) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip-btn';
        b.textContent = w;
        b.addEventListener('click', function () {
          el.demoSearch.value = w;
          runDemoSearch();
          el.demoSearch.focus();
        });
        container.appendChild(b);
      });
    }
    fill(el.emptyChips, pickKeywords(5).length ? pickKeywords(5) : ['search', 'tools', 'free']);
    fill(el.noResultChips, pickKeywords(3).length ? pickKeywords(3) : ['search', 'tools']);
  }

  /* ---------- live search demo ---------- */
  function msText(ms) { return ms < 10 ? ms.toFixed(1) + ' ms' : Math.round(ms) + ' ms'; }

  function updateDemoActive() {
    var links = el.demoResults.querySelectorAll('.result');
    if (!links.length) { demoActive = -1; el.demoSearch.removeAttribute('aria-activedescendant'); return; }
    demoActive = Math.max(0, Math.min(demoActive, links.length - 1));
    for (var i = 0; i < links.length; i++) links[i].setAttribute('aria-selected', i === demoActive ? 'true' : 'false');
    el.demoSearch.setAttribute('aria-activedescendant', links[demoActive].id);
    links[demoActive].scrollIntoView({ block: 'nearest' });
  }

  function runDemoSearch() {
    var q = el.demoSearch.value;
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var out = searchDocs(q, docs);
    var t1 = (window.performance && performance.now) ? performance.now() : Date.now();
    demoResults = out.results;
    demoActive = -1;

    if (!out.tokens.length) {
      el.demoResults.hidden = true;
      el.demoResults.innerHTML = '';
      el.demoEmpty.hidden = false;
      el.demoNoResults.hidden = true;
      el.demoMeta.textContent = state.pages.length + (state.pages.length === 1 ? ' page \u00B7 ' : ' pages \u00B7 ') + 'type to search \u00B7 nothing leaves this browser';
      el.demoSearch.setAttribute('aria-expanded', 'false');
      el.demoSearch.removeAttribute('aria-activedescendant');
      return;
    }
    el.demoEmpty.hidden = true;
    if (!out.results.length) {
      el.demoResults.hidden = true;
      el.demoResults.innerHTML = '';
      el.demoNoResults.hidden = false;
      el.noResultQuery.textContent = '\u201C' + q + '\u201D';
      el.demoMeta.textContent = '0 results \u00B7 ' + msText(t1 - t0);
      el.demoSearch.setAttribute('aria-expanded', 'false');
      el.demoSearch.removeAttribute('aria-activedescendant');
      return;
    }
    el.demoNoResults.hidden = true;
    el.demoResults.hidden = false;
    el.demoResults.innerHTML = '';
    var n = Math.min(10, out.results.length);
    for (var i = 0; i < n; i++) {
      var r = out.results[i];
      var a = document.createElement('a');
      a.className = 'result';
      a.id = 'demo-o' + i;
      a.setAttribute('role', 'option');
      a.setAttribute('aria-selected', 'false');
      a.href = r.page.url;
      a.target = '_blank';
      a.rel = 'noopener';
      var titleHtml = highlightMatches(r.page.title || prettyUrlText(r.page.url), out.tokens);
      var snip = makeSnippet(r.page, out.tokens);
      a.innerHTML =
        '<span class="r-title"><span class="r-text">' + titleHtml + '</span>' +
        (r.page.lastmod ? '<span class="r-date">' + escapeHtml(r.page.lastmod) + '</span>' : '') +
        '</span>' +
        '<span class="r-url">' + escapeHtml(prettyUrlText(r.page.url)) + '</span>' +
        (snip ? '<span class="r-snip">' + snip + '</span>' : '');
      el.demoResults.appendChild(a);
    }
    el.demoMeta.textContent = out.results.length + (out.results.length === 1 ? ' result \u00B7 ' : ' results \u00B7 ') + msText(t1 - t0);
    el.demoSearch.setAttribute('aria-expanded', 'true');
    updateDemoActive();
  }

  el.demoSearch.addEventListener('input', runDemoSearch);
  el.demoSearch.addEventListener('keydown', function (e) {
    var links = el.demoResults.querySelectorAll('.result');
    if (e.key === 'ArrowDown') {
      if (links.length && !el.demoResults.hidden) { e.preventDefault(); demoActive = demoActive < 0 ? 0 : demoActive + 1; updateDemoActive(); }
    } else if (e.key === 'ArrowUp') {
      if (links.length && !el.demoResults.hidden) { e.preventDefault(); demoActive = demoActive < 0 ? links.length - 1 : demoActive - 1; updateDemoActive(); }
    } else if (e.key === 'Enter') {
      if (!el.demoResults.hidden && links.length) {
        e.preventDefault();
        var idx = demoActive < 0 ? 0 : demoActive;
        var target = links[Math.min(idx, links.length - 1)];
        if (target && target.href) target.click();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      el.demoSearch.value = '';
      runDemoSearch();
    }
  });

  /* ---------- tabs (full keyboard support) ---------- */
  function activateTab(i, moveFocus) {
    tabs.forEach(function (t, j) {
      var on = i === j;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      tabpanels[t.id].hidden = !on;
    });
    if (moveFocus) tabs[i].focus();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { activateTab(i, false); });
    t.addEventListener('keydown', function (e) {
      var next = null;
      if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      if (next !== null) { e.preventDefault(); activateTab(next, true); }
    });
  });

  /* ---------- theme ---------- */
  function syncThemeLabel() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    el.themeToggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }
  el.themeToggle.addEventListener('click', function () {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ignore */ }
    syncThemeLabel();
  });
  syncThemeLabel();
  Array.prototype.forEach.call(document.querySelectorAll('[data-app-version]'), function (n) { n.textContent = APP_VERSION; });

  /* ---------- sitemap paste & fetch ---------- */
  function handleParsedSitemap(res, statusNode, sourceLabel) {
    if (res.errors.length) { setStatus(statusNode, 'err', res.errors.join(' ')); return; }
    if (res.kind === 'sitemapindex') {
      var shown = res.childSitemaps.slice(0, 3).join('  ');
      setStatus(statusNode, 'warn', 'Sitemap index detected: it points to ' + res.childSitemaps.length + ' child sitemap(s) \u2014 paste each child sitemap\u2019s XML here. ' + shown + (res.childSitemaps.length > 3 ? ' \u2026' : ''));
      return;
    }
    var incoming = res.pages.map(function (p) { p.id = uid(); p.sample = false; return p; });
    var m = dedupeMerge(state.pages, incoming);
    state.pages = m.pages;
    var msg = m.added
      ? 'Added ' + m.added + ' page(s) from ' + sourceLabel + (m.skipped ? ' (' + m.skipped + ' duplicate URL(s) skipped)' : '') + '.'
      : 'No new pages \u2014 all ' + m.skipped + ' URL(s) from ' + sourceLabel + ' were already in the project.';
    if (m.added && res.warnings.length) setStatus(statusNode, 'warn', msg + ' Note: ' + res.warnings[res.warnings.length - 1]);
    else setStatus(statusNode, m.added ? 'ok' : 'warn', msg);
    if (state.pages.length > 300) toast('Large index (' + state.pages.length + ' pages) \u2014 the widget will still work, but it gets heavy. Consider splitting.');
    saveAndRender();
  }

  el.btnParseSitemap.addEventListener('click', function () {
    var res = parseSitemapXml(el.sitemapXml.value, { base: baseVal(), siteName: nameVal() });
    handleParsedSitemap(res, el.sitemapStatus, 'the sitemap');
  });

  el.btnFetchSitemap.addEventListener('click', function () {
    var url = normalizeUrl(el.sitemapUrl.value);
    if (!url || url.charAt(0) === '/') {
      setStatus(el.fetchStatus, 'err', 'Enter a full https:// URL to your sitemap.xml.');
      return;
    }
    setStatus(el.fetchStatus, 'busy', 'Fetching ' + url + ' \u2026');
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 12000) : null;
    fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (xml) {
        clearTimeout(timer);
        handleParsedSitemap(parseSitemapXml(xml, { base: baseVal(), siteName: nameVal() }), el.fetchStatus, url);
      })
      .catch(function (err) {
        clearTimeout(timer);
        var host = url.replace(/^https?:\/\//i, '').split('/')[0];
        var msg;
        if (err && err.name === 'AbortError') {
          msg = 'The request timed out after 12 seconds. If ' + url + ' is slow or unreachable, download the file and paste its XML above instead.';
        } else if (/^HTTP/.test(String(err && err.message))) {
          msg = 'The server replied ' + err.message + ' for that URL. If you can open the sitemap in a browser tab, copy its XML text and paste it into the box above instead.';
        } else if (location.protocol === 'file:') {
          msg = 'Fetching is always blocked from a file:// page (CORS). Download the sitemap.xml file, then paste its XML text into the box above instead.';
        } else {
          msg = 'The browser blocked the fetch (CORS): ' + host + ' does not allow other sites to read its files. Download the sitemap.xml file, then paste its XML text into the box above instead.';
        }
        setStatus(el.fetchStatus, 'err', msg);
      });
  });

  /* ---------- page list ---------- */
  el.btnParseList.addEventListener('click', function () {
    var res = parsePageList(el.pageList.value, { base: baseVal(), siteName: nameVal() });
    var incoming = res.pages.map(function (p) { p.id = uid(); p.sample = false; return p; });
    var m = dedupeMerge(state.pages, incoming);
    state.pages = m.pages;
    if (!incoming.length && res.errors.length) {
      setStatus(el.listStatus, 'err', res.errors.slice(0, 3).join(' ') + (res.errors.length > 3 ? ' (+' + (res.errors.length - 3) + ' more)' : ''));
      return;
    }
    var msg = m.added
      ? 'Added ' + m.added + ' page(s)' + (m.skipped ? ' (' + m.skipped + ' duplicate(s) skipped)' : '') + '.'
      : 'No new pages \u2014 all ' + m.skipped + ' were already in the project.';
    if (res.errors.length) msg += ' ' + res.errors.slice(0, 3).join(' ') + (res.errors.length > 3 ? ' (+' + (res.errors.length - 3) + ' more)' : '');
    setStatus(el.listStatus, m.added ? (res.errors.length ? 'warn' : 'ok') : 'warn', msg);
    saveAndRender();
  });

  /* ---------- manual add / edit / delete ---------- */
  function resetForm() {
    editingId = null;
    el.pEditId.value = '';
    el.pageForm.reset();
    el.btnAddPage.textContent = 'Add page';
    el.btnCancelEdit.hidden = true;
  }
  function startEdit(id) {
    var p = state.pages.find(function (x) { return x.id === id; });
    if (!p) return;
    editingId = id;
    setStatus(el.pagesStatus, '', '');
    el.pEditId.value = id;
    el.pTitle.value = p.title;
    el.pUrl.value = p.url;
    el.pDesc.value = p.description;
    el.pKeywords.value = (p.keywords || []).join(', ');
    el.btnAddPage.textContent = 'Save changes';
    el.btnCancelEdit.hidden = false;
    el.pageForm.scrollIntoView({ block: 'nearest' });
    el.pTitle.focus();
  }
  function deletePage(id) {
    var idx = state.pages.findIndex(function (x) { return x.id === id; });
    if (idx === -1) return;
    var gone = state.pages[idx];
    state.pages.splice(idx, 1);
    if (editingId === id) resetForm();
    saveAndRender();
    toast('Removed \u201C' + (gone.title || gone.url) + '\u201D.');
  }
  el.btnCancelEdit.addEventListener('click', resetForm);
  el.pageForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var url = normalizeUrl(el.pUrl.value);
    if (!url) {
      setStatus(el.pagesStatus, 'err', 'Enter a valid page URL \u2014 starting with http:// or https:// (a /relative URL works too when a Base URL is set).');
      return;
    }
    if (baseVal() && url.charAt(0) === '/') url = baseVal().replace(/\/+$/, '') + url;
    var title = el.pTitle.value.trim() || deriveTitleFromUrl(url, baseVal(), nameVal());
    var description = el.pDesc.value.trim();
    var keywords = el.pKeywords.value.split(',').map(function (k) { return k.trim(); }).filter(Boolean);
    if (editingId) {
      var p = state.pages.find(function (x) { return x.id === editingId; });
      if (p) {
        p.title = title; p.url = url; p.description = description; p.keywords = keywords;
        setStatus(el.pagesStatus, 'ok', 'Updated \u201C' + title + '\u201D.');
        toast('Saved changes to \u201C' + title + '\u201D.');
      }
      resetForm();
      saveAndRender();
      return;
    }
    var key = urlKey(url);
    var dup = state.pages.find(function (x) { return urlKey(x.url) === key; });
    if (dup) {
      dup.title = title; dup.description = description; dup.keywords = keywords;
      setStatus(el.pagesStatus, 'warn', 'A page with this URL already existed \u2014 its details were updated instead.');
      toast('Updated the existing page for ' + prettyUrlText(url) + '.');
    } else {
      state.pages.push({ id: uid(), title: title, url: url, description: description, keywords: keywords, lastmod: '', sample: false });
      setStatus(el.pagesStatus, 'ok', 'Added \u201C' + title + '\u201D.');
    }
    resetForm();
    saveAndRender();
  });
  el.btnRemoveSample.addEventListener('click', function () {
    var before = state.pages.length;
    state.pages = state.pages.filter(function (p) { return !p.sample; });
    var removed = before - state.pages.length;
    saveAndRender();
    toast(removed ? 'Removed ' + removed + ' sample page(s).' : 'No sample pages to remove.');
  });
  el.btnLoadSample.addEventListener('click', function () {
    var m = dedupeMerge(state.pages, sampleProject().pages);
    state.pages = m.pages;
    if (!nameVal()) el.siteName.value = state.site.name = SAMPLE_SITE.name;
    if (!baseVal()) el.siteBase.value = state.site.base = SAMPLE_SITE.base;
    saveAndRender();
    toast('Loaded the sample index (' + m.added + ' page(s) added).');
  });

  /* ---------- settings ---------- */
  el.siteName.addEventListener('input', function () { state.site.name = el.siteName.value.trim(); scheduleSave(); refreshSnippetCache(); });
  el.siteBase.addEventListener('input', function () { state.site.base = el.siteBase.value.trim(); scheduleSave(); refreshSnippetCache(); });

  /* ---------- exports ---------- */
  el.btnExportIndex.addEventListener('click', function () {
    if (!state.pages.length) { toast('Add some pages before exporting an index.'); return; }
    downloadBlob('search-index.json', 'application/json', stringifyIndex(buildIndexObject(state)));
    toast('Downloaded search-index.json (' + state.pages.length + ' pages).');
  });

  el.btnDownloadSearchHtml.addEventListener('click', function () {
    if (!state.pages.length) { toast('Add some pages before exporting a search page.'); return; }
    downloadBlob('search.html', 'text/html', buildStandaloneHtml(stringifyIndex(buildIndexObject(state)), { siteName: state.site.name, base: state.site.base }));
    toast('Downloaded search.html \u2014 upload it next to your site\u2019s index page.');
  });

  el.btnCopySnippet.addEventListener('click', function () {
    if (!state.pages.length) { toast('Add some pages before copying a widget snippet.'); return; }
    copyText(snippetCache, function (ok) {
      if (ok) toast('Snippet copied (\u2248 ' + indexSizeKb(snippetCache).toFixed(1) + ' KB) \u2014 paste it where the search box should appear.');
      else {
        var d = document.querySelector('.snippet-details');
        if (d) d.open = true;
        toast('Clipboard is blocked here \u2014 select the snippet in \u201CView snippet\u201D and press Ctrl/Cmd+C.');
      }
    });
  });

  function copyText(text, done) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) { /* ignore */ }
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
    } else fallback();
  }

  /* ---------- imports ---------- */
  function readFile(file, cb) {
    var reader = new FileReader();
    reader.onload = function () { cb(String(reader.result)); };
    reader.onerror = function () { cb(null); };
    reader.readAsText(file);
  }
  el.importIndexFile.addEventListener('change', function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (!f) return;
    readFile(f, function (text) {
      if (text == null) { toast('Could not read that file.'); return; }
      var obj;
      try { obj = JSON.parse(text); } catch (e) { toast('That file is not valid JSON.'); return; }
      var arr = Array.isArray(obj) ? obj : (obj && Array.isArray(obj.pages) ? obj.pages : null);
      if (!arr) { toast('That does not look like a search-index.json (no pages array).'); return; }
      var incoming = [];
      var skipped = 0;
      arr.forEach(function (p) {
        var url = normalizeUrl(p && p.url);
        if (!url) { skipped++; return; }
        if (baseVal() && url.charAt(0) === '/') url = baseVal().replace(/\/+$/, '') + url;
        incoming.push({
          id: uid(), sample: false,
          title: String((p && p.title) || '').trim() || deriveTitleFromUrl(url, baseVal(), nameVal()),
          url: url,
          description: String((p && p.description) || ''),
          keywords: normalizeKeywords(p && p.keywords),
          lastmod: String((p && p.lastmod) || '')
        });
      });
      if (!incoming.length) { toast('No valid pages found in that file.'); return; }
      if (state.pages.length && !confirm('Replace the current ' + state.pages.length + ' page(s) with ' + incoming.length + ' page(s) from ' + f.name + '?')) return;
      if (obj && obj.site) {
        if (obj.site.name) { state.site.name = String(obj.site.name); el.siteName.value = state.site.name; }
        if (obj.site.base) { state.site.base = String(obj.site.base); el.siteBase.value = state.site.base; }
      }
      state.pages = incoming;
      saveAndRender();
      toast('Imported ' + incoming.length + ' page(s)' + (skipped ? ', skipped ' + skipped + ' invalid entr' + (skipped === 1 ? 'y' : 'ies') : '') + '.');
    });
  });
  el.importProjectFile.addEventListener('change', function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (!f) return;
    readFile(f, function (text) {
      if (text == null) { toast('Could not read that file.'); return; }
      var obj;
      try { obj = JSON.parse(text); } catch (e) { toast('That file is not valid JSON.'); return; }
      if (!obj || !Array.isArray(obj.pages)) { toast('That does not look like a Site Search Kit project file.'); return; }
      if (state.pages.length && !confirm('Replace the current project (' + state.pages.length + ' pages) with ' + obj.pages.length + ' page(s) from ' + f.name + '?')) return;
      state = {
        site: { name: String((obj.site && obj.site.name) || ''), base: String((obj.site && obj.site.base) || '') },
        pages: obj.pages.map(normalizePage)
      };
      el.siteName.value = state.site.name;
      el.siteBase.value = state.site.base;
      saveAndRender();
      toast('Project imported: ' + state.pages.length + ' page(s).');
    });
  });

  /* keyboard support for the styled file-input labels */
  Array.prototype.forEach.call(document.querySelectorAll('label.btn[for="importIndexFile"], label.btn[for="importProjectFile"]'), function (lab) {
    lab.tabIndex = 0;
    lab.setAttribute('role', 'button');
    lab.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); document.getElementById(lab.getAttribute('for')).click(); }
    });
  });

  el.btnExportProject.addEventListener('click', function () {
    downloadBlob('site-search-kit-project.json', 'application/json',
      JSON.stringify({ version: 1, exported: new Date().toISOString(), site: state.site, pages: state.pages }, null, 2));
    toast('Project exported \u2014 import it here or on another machine.');
  });

  el.btnClearAll.addEventListener('click', function () {
    var n = state.pages.length;
    if (!confirm('Delete all ' + n + ' page(s) and the site settings from this browser? This cannot be undone.')) return;
    state = { site: { name: '', base: '' }, pages: [] };
    el.siteName.value = '';
    el.siteBase.value = '';
    resetForm();
    saveAndRender();
    toast('Cleared. Add your pages or click \u201CLoad sample data\u201D.');
  });

  window.addEventListener('beforeunload', function () { try { saveProject(); } catch (e) { /* ignore */ } });

  /* ---------- boot ---------- */
  var firstRun = false;
  var stored = null;
  try { stored = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { stored = null; }
  if (stored && Array.isArray(stored.pages)) {
    state = {
      site: { name: String((stored.site && stored.site.name) || ''), base: String((stored.site && stored.site.base) || '') },
      pages: stored.pages.map(normalizePage)
    };
  } else {
    state = sampleProject();
    firstRun = true;
  }
  el.siteName.value = state.site.name;
  el.siteBase.value = state.site.base;
  renderAll();
  saveProject();
  if (firstRun) toast('Loaded the built-in sample index \u2014 search is live. Replace it with your own pages any time.');
}

/* Run in the browser only. */
if (typeof document !== 'undefined' && document.getElementById('demoSearch')) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initApp);
  else initApp();
}

/* ======================================================================
   8 · Public surface (console debugging + Node unit tests)
   ====================================================================== */

var SSK_PUBLIC = {
  version: APP_VERSION,
  foldChar: foldChar, normKeep: normKeep, isWordChar: isWordChar, escapeHtml: escapeHtml, tokenize: tokenize,
  normalizeUrl: normalizeUrl, urlKey: urlKey, prettyUrlText: prettyUrlText, deriveTitleFromUrl: deriveTitleFromUrl,
  dlDistance: dlDistance, subseqRange: subseqRange, scoreTokenInField: scoreTokenInField,
  mergeRanges: mergeRanges, highlightMatches: highlightMatches, truncateAround: truncateAround, makeSnippet: makeSnippet,
  prepareDocs: prepareDocs, searchDocs: searchDocs,
  decodeEntities: decodeEntities, stripCdata: stripCdata, getXmlTag: getXmlTag,
  parseSitemapXml: parseSitemapXml, parsePageList: parsePageList, dedupeMerge: dedupeMerge,
  buildIndexObject: buildIndexObject, stringifyIndex: stringifyIndex, indexSizeKb: indexSizeKb,
  buildWidgetSnippet: buildWidgetSnippet, buildStandaloneHtml: buildStandaloneHtml,
  normalizePage: normalizePage, normalizeKeywords: normalizeKeywords,
  SAMPLE_PAGES: SAMPLE_PAGES, SAMPLE_SITE: SAMPLE_SITE
};
if (typeof module !== 'undefined' && module.exports) module.exports = SSK_PUBLIC;
try { global.SiteSearchKit = SSK_PUBLIC; } catch (e) { /* ignore */ }

})(typeof window !== 'undefined' ? window : globalThis);
