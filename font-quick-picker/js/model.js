'use strict';
// Pure data logic (no DOM): family grouping, normalization, search.

function norm(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s\-_・･.]/g, '');
}

// Weight abbreviations of Japanese typefaces, at the end of the style name
// ("Pr6N DB", "R-KL"). H, EH and U are spread out so that the weights sort in order.
const WEIGHT_ABBR = { UL: 100, EL: 200, L: 300, R: 400, N: 400, M: 500, D: 600, DB: 600, B: 700, E: 800, EB: 800, H: 850, EH: 880, UB: 900, U: 900 };

function guessWeight(style) {
  const s = String(style || '').toLowerCase();
  const table = [
    [/thin|hairline|w0|w1\b/, 100], [/(extra|ultra)[ -]?light|w2\b/, 200],
    [/(demi|semi)[ -]?light/, 350], [/light|w3\b/, 300],
    [/medium|w5\b/, 500], [/semi[ -]?bold|demi|w6\b/, 600], [/(extra|ultra)[ -]?bold|w8\b/, 800],
    [/black|heavy|w9\b/, 900], [/bold|w7\b/, 700],
  ];
  for (const [re, w] of table) if (re.test(s)) return w;
  const ab = /(?:^|[\s-])([A-Z]{1,2})(?:-K[A-Z])?$/.exec(String(style || '').trim());
  return (ab && WEIGHT_ABBR[ab[1]]) || 400;
}

// A font Illustrator lists but no font file provides is a composite font when its name
// matches a saved composite font file, or is not a valid (ASCII) PostScript name.
function isComposite(ps, family, m, compNames) {
  if (m) return false;
  return !!(compNames && (compNames.has(ps) || compNames.has(family))) || /[^\x00-\x7f]/.test(ps);
}

// host: [[ps, family, style], ...] from Illustrator; psMap: from indexer.toPsMap
// compNames: Set of composite font names (indexer.compositeFontNames)
// seen: { ps: ms } when the panel first saw each font in Illustrator's list (0: already
// there when tracking began). It dates fonts without a file too (Adobe Fonts); fonts
// seen from the start fall back to the file's install time (ctime).
function buildFamilies(host, psMap, compNames, seen) {
  const fams = new Map();
  // vendors of variable fonts by family name: their named instances have PostScript
  // names that no file declares. In any other family, a style without a file is not
  // covered by the files of its siblings (it is typically activated from Adobe Fonts).
  const famVendors = new Map();
  for (const ps in psMap) {
    const m = psMap[ps];
    if (!m.variable) continue;
    for (const n of [m.famEn, m.famJa]) {
      if (!n) continue;
      const vs = famVendors.get(n) || new Set();
      m.vendors.forEach((v) => vs.add(v));
      famVendors.set(n, vs);
    }
  }
  for (const row of host) {
    const ps = row[0], hf = row[1], hs = row[2], qd = row[3] || '';
    const m = psMap[ps];
    const comp = isComposite(ps, hf, m, compNames);
    const key = m ? (m.famEn || m.famJa || hf) : (comp ? 'comp:' + hf : hf);
    let f = fams.get(key);
    if (!f) {
      f = { key, nameJa: '', nameEn: '', styles: [], jis: false, comp, vendors: [] };
      fams.set(key, f);
    }
    if (m) {
      if (!f.nameJa && m.famJa) f.nameJa = m.famJa;
      if (!f.nameEn && m.famEn) f.nameEn = m.famEn;
      if (m.jis) f.jis = true;
    }
    if (!f.nameEn) f.nameEn = hf;
    if (comp && !f.nameJa && /[^\x00-\x7f]/.test(hf)) f.nameJa = hf;
    // fonts without a file (Adobe Fonts): Japanese name from Illustrator, or a
    // Japanese-font naming pattern, marks the family as Japanese
    if (!m && !comp) {
      if (!f.nameJa && JA_CHARS.test(qd)) f.nameJa = qd.replace(new RegExp('\\s*' + escRe(hs) + '$'), '').trim() || qd;
      if (JA_NAME.test(hf) || JA_NAME.test(ps) || JA_PREFIX.test(hf) || JA_PREFIX.test(ps) || JA_CHARS.test(qd + hf + ps)) f.jis = true;
    }
    let vs = m ? m.vendors : (comp ? [] : Array.from(famVendors.get(hf) || []));
    // Adobe Fonts files are never read, so a font Illustrator lists without a font file
    // is presumed to come from Adobe Fonts
    if (!vs.length && !m && !comp) { vs = ['adobe']; f.vendorGuess = true; }
    for (const v of vs) if (f.vendors.indexOf(v) < 0) f.vendors.push(v);
    if (m && !f.mfr) { f.mfr = m.mfr; f.licUrl = m.licUrl; }
    f.styles.push({
      ps,
      name: m ? (m.styJa || m.styEn || hs) : hs,
      nameEn: m ? (m.styEn || hs) : hs,
      weight: m ? m.weight : guessWeight(hs),
      added: addedAt(ps, m, seen),
      vendors: vs,
      width: m ? m.width : 5,
      italic: m ? m.italic : /italic|oblique/i.test(hs),
      file: m ? m.file : null,
      index: m ? m.index : 0,
      local: !comp,
      cls: m && m.cls || '',
      // names the OS may know this face by, for previews without reading the file
      full: m && m.famEn ? (m.famEn + ' ' + (m.styEn || '')).trim() : '',
      fams: Array.from(new Set([m && m.famEn, m && m.famJa, hf].filter(Boolean))),
    });
  }

  const out = [];
  for (const f of fams.values()) {
    if (f.nameJa) f.jis = true;
    f.styles.sort((a, b) => (a.width - b.width) || (a.italic - b.italic) || (a.weight - b.weight));
    let def = 0, best = 1e9;
    f.styles.forEach((s, i) => {
      const d = Math.abs(s.weight - 400) + (s.italic ? 1000 : 0) + Math.abs(s.width - 5) * 100;
      if (d < best) { best = d; def = i; }
    });
    f.def = def;
    f.cur = def;
    // Latin classification of the family: the default style's, else any style's
    f.added = Math.max(0, ...f.styles.map((s) => s.added));
    f.cls = f.jis || f.comp ? '' : (f.styles[def].cls || (f.styles.find((s) => s.cls) || {}).cls || '');
    f.display = f.nameJa || f.nameEn;
    f.nDisplay = norm(f.display);
    f.nEn = norm(f.nameEn);
    // vendors in display order; names are searchable ("モリサワ", "google", ...)
    f.vendors.sort((a, b) => VENDOR_ORDER.indexOf(a) - VENDOR_ORDER.indexOf(b));
    const parts = [f.nameJa, f.nameEn, f.key].concat(f.vendors.map((v) => VENDORS[v].label + ' ' + v));
    for (const s of f.styles) parts.push(s.ps, s.name, s.nameEn);
    f.search = parts.map(norm).join('|');
    out.push(f);
  }
  const coll = new Intl.Collator('ja');
  out.sort((a, b) => coll.compare(a.nameEn, b.nameEn));
  return out;
}

// After the families are rebuilt, keeps the weight that was chosen in each of them
// (families are matched by PostScript name, since their keys can change).
function carryStyles(oldFamilies, families) {
  const chosen = new Set();
  for (const f of oldFamilies) if (f.cur !== f.def) chosen.add(f.styles[f.cur].ps);
  if (!chosen.size) return;
  for (const f of families) {
    const i = f.styles.findIndex((s) => chosen.has(s.ps));
    if (i >= 0) f.cur = i;
  }
}

function addedAt(ps, m, seen) {
  const t = seen && seen[ps];
  if (t > 0) return t;
  return m ? m.added || 0 : 0;
}

// Updates seen (see buildFamilies) from Illustrator's list; returns true if it changed.
// The first call (empty seen) records every font as 0, "there from the start".
function markSeen(seen, host, now) {
  const first = !Object.keys(seen).length;
  let changed = false;
  for (const row of host) {
    if (!(row[0] in seen)) { seen[row[0]] = first ? 0 : now; changed = true; }
  }
  return changed;
}

// Favorites, hidden and recent fonts are stored by family key, which can change when
// the font index is missing or rebuilt (the key comes from the font file when there is
// one). keyPs remembers one PostScript name per stored key; keys no longer present are
// moved to the family that now holds that PostScript name. Returns the key mapping.
function remapKeys(families, keyPs, keys) {
  const have = new Set(families.map((f) => f.key));
  const psKey = new Map();
  for (const f of families) for (const s of f.styles) psKey.set(s.ps, f.key);
  const map = new Map();
  for (const k of keys) {
    if (have.has(k)) continue;
    const to = keyPs[k] && psKey.get(keyPs[k]);
    if (to && to !== k) map.set(k, to);
  }
  return map;
}

// Where the style with PostScript name ps is, seen from the current list:
// { where: 'list', index, style }, or for a family the list leaves out
// { where: 'hidden' | 'filtered', family, style }, or null when no family has it.
function locate(families, filtered, hiddenSet, ps) {
  const styleOf = (f) => f.styles.findIndex((s) => s.ps === ps);
  const index = filtered.findIndex((f) => styleOf(f) >= 0);
  if (index >= 0) return { where: 'list', index, style: styleOf(filtered[index]) };
  const family = families.find((f) => styleOf(f) >= 0);
  if (!family) return null;
  return { where: hiddenSet.has(family.key) ? 'hidden' : 'filtered', family, style: styleOf(family) };
}

// Multi-token AND match; prefix matches on display/English name rank first.
function search(families, query, favSet) {
  const toks = String(query || '').trim().split(/\s+/).map(norm).filter(Boolean);
  if (!toks.length) return families.slice();
  const hits = [];
  for (let i = 0; i < families.length; i++) {
    const f = families[i];
    let ok = true;
    for (const t of toks) if (f.search.indexOf(t) < 0) { ok = false; break; }
    if (!ok) continue;
    let score = 0;
    const t0 = toks[0];
    if (f.nDisplay === t0 || f.nEn === t0) score += 4;
    else if (f.nDisplay.indexOf(t0) === 0 || f.nEn.indexOf(t0) === 0) score += 2;
    if (favSet && favSet.has(f.key)) score += 1;
    hits.push({ score, i, f });
  }
  hits.sort((a, b) => (b.score - a.score) || (a.i - b.i));
  return hits.map((h) => h.f);
}

const JA_CHARS = /[ぁ-んァ-ヶ一-龠]/;
// Japanese fonts without a readable file: vendor prefixes and naming conventions
// (heuristic; "Gothic" alone is left out because Latin fonts use it too, and names shared
// with Latin fonts, such as Stick No Bills or Zen Dots, are spelled out further)
const JA_NAME = new RegExp([
  /^(A-OTF|A P-OTF|FOT-|AB-|TA-|VDL|Koz(uka|Go|Min)|Ryo ?(Gothic|Text|Disp)|Iwata|Jiyu|Morisawa|Hiragino|Toppan)/.source,
  /^(Ryumin|Rodin|Seurat|Matisse(?! ?ITC)|Tsukushi|BIZ ?UD|UD |Gen ?(Shin|Jyuu|Ei|Sen|Yo|Wan|Ryu)|Source Han|Noto (Sans|Serif) (CJK|JP)|Shippori)/.source,
  /^Zen ?(Antique|Kaku|Maru|Old|Kurenaido)/.source,
  /^(M ?PLUS|Kosugi|Sawarabi|Yu ?(Gothic|Mincho|Kyokasho)|Klee( One|-|$)|Kaisei|Dela Gothic|Mochiy|Yusei|Hina Mincho|Otomanopee|Kiwi Maru|Yomogi|Murecho|Yuji ?(Syuku|Mai|Boku|Hentaigana)|Dot ?Gothic|Reggae One|RocknRoll|Stick(-|$)|Train One|Potta One|New Tegomin|Rampart One)/.source,
  /(Pr6N?|Pr5N?|ProN|StdN)\b|Mincho|-W\d\b|\bJP\b|Japanese/.source,
].join('|'), 'i');
// two- and three-letter vendor prefixes, only when followed by another capital (DFPGothic)
const JA_PREFIX = /^(DF|HG|TB|DNP)[A-Z ]/;
function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Category filters for the tabs. 'ja' / 'en' / 'comp' are mutually exclusive.
function category(f) {
  return f.comp ? 'comp' : (f.jis ? 'ja' : 'en');
}

// Geometry of the virtual list: n rows of height H, where row openIdx (-1: none)
// is followed by an extra block of height X (the expanded weights).
function listGeometry(n, H, openIdx, X) {
  const ex = openIdx >= 0 ? X : 0;
  const end = (openIdx + 1) * H;   // bottom of the open row
  return {
    total: n * H + ex,
    top: (i) => i * H + (openIdx >= 0 && i > openIdx ? ex : 0),
    // row index whose header or expanded block covers y
    indexAt: (y) => {
      let i;
      if (openIdx < 0 || y < end) i = Math.floor(y / H);
      else if (y < end + ex) i = openIdx;
      else i = Math.floor((y - ex) / H);
      return Math.max(0, Math.min(n - 1, i));
    },
  };
}

// ---------- theme ----------
// Panel colors for Illustrator's background color. Illustrator has four brightness
// levels, so the muted text, accent and badge colors are derived from the background
// instead of being fixed per light / dark theme. Colors are [r, g, b].
function luminance(c) {
  const l = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
// c moved towards `to` just far enough to reach the contrast on every surface
function reach(c, to, surfaces, ratio) {
  for (let t = 0; t < 1; t += 0.04) {
    const m = mix(c, to, t);
    if (surfaces.every((s) => contrast(m, s) >= ratio)) return m;
  }
  return to;
}
function themeColors(bg) {
  const light = bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114 > 128;
  const end = light ? [0, 0, 0] : [255, 255, 255];
  const accent = reach([61, 139, 253], end, [bg], 3);
  const selAlpha = light ? 0.16 : 0.22;
  const on = [bg, mix(bg, accent, selAlpha)];   // plain and selected rows
  return {
    light, accent, selAlpha,
    sub: reach(mix(bg, end, 0.4), end, on, 4.5),
    badge: reach([224, 103, 95], end, on, 4.5),
    mark: reach([245, 179, 1], end, on, 3),
  };
}

// Font sources (indexer.vendorOf), shown as badges to judge whether a font may be used
const VENDORS = {
  adobe: { label: 'Adobe', short: 'A', desc: 'Adobe Fonts（Creative Cloud のライセンス）' },
  morisawa: { label: 'モリサワ', short: 'モ', desc: 'モリサワ（Morisawa Fonts / Passport のライセンス）' },
  google: { label: 'Google', short: 'G', desc: 'Google Fonts（SIL OFL などのオープンライセンス）' },
  ofl: { label: 'OFL', desc: 'オープンライセンス（SIL OFL / Apache）' },
  adobeapp: { label: 'Ai同梱', short: 'Ai', desc: 'Adobe アプリに同梱' },
  mac: { label: 'macOS', short: 'mac', desc: 'macOS に同梱' },
  other: { label: '他', desc: 'その他（製造元・ライセンスを確認）' },
};
const VENDOR_ORDER = Object.keys(VENDORS);

module.exports = {
  norm, guessWeight, buildFamilies, carryStyles, contrast, mix, themeColors, markSeen, remapKeys, locate, search, category, isComposite, listGeometry, VENDORS,
};
