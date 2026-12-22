'use strict';
// Font Quick Picker - panel UI
// Modules: cep.js (CEP / Illustrator bridge), store.js (settings files), preview.js
// (preview fonts and Illustrator-rendered images), indexer.js, model.js, rights.js.
(function () {
  const path = require('path');
  const fs = require('fs');

  // bootstrap: the extension folder, from which the modules are loaded
  function extRoot() {
    let p = window.__adobe_cep__.getSystemPath('extension');
    p = decodeURI(p.replace(/^file:\/\//, ''));
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  }
  const ROOT = extRoot();
  const MODULES = ['cep.js', 'store.js', 'preview.js', 'indexer.js', 'model.js', 'rights.js'];
  const mod = (m) => require(path.join(ROOT, 'js', m));
  const cep = mod('cep.js');
  const indexer = mod('indexer.js');
  const model = mod('model.js');
  const rights = mod('rights.js');
  const store = mod('store.js').createStore(indexer.dataDir());
  // manifest.xml is the single source of the version
  const VERSION = (() => {
    try {
      const xml = fs.readFileSync(path.join(ROOT, 'CSXS', 'manifest.xml'), 'utf8');
      return (/ExtensionBundleVersion="([^"]+)"/.exec(xml) || [])[1] || '?';
    } catch (e) { return '?'; }
  })();

  const $ = (id) => document.getElementById(id);
  const $q = $('q'), $list = $('list'), $spacer = $('spacer'), $rows = $('rows'), $status = $('status');

  const DEFAULT_PV = 'あア亜 永遠 Ag';
  // .debug is left out of the signed ZXP and the public repository
  const DEV = fs.existsSync(path.join(ROOT, '.debug'));
  const cfg = {
    previewText: DEFAULT_PV, previewSize: 28, favorites: [], recent: [], extraDirs: [],
    hidden: [], view: 'preview', clickApply: true, autoCurrent: false, cls: '',
    keyPs: {},   // stored family key -> one of its PostScript names (model.remapKeys)
  };
  const state = {
    host: [], hostSig: '', psMap: {}, comp: new Set(), seen: {}, filesReady: false,
    families: [], filtered: [], sel: 0, mode: 'all', open: null,
  };
  // an empty sample would leave nothing to look at (or for Illustrator to draw)
  function sampleText() { return cfg.previewText.trim() ? cfg.previewText : DEFAULT_PV; }
  let favSet = new Set(), hiddenSet = new Set(), famByKey = new Map();
  const NEW_MAX = 50;
  const TAB_ORDER = ['all', 'ja', 'en', 'comp', 'fav', 'recent', 'new'];   // Cmd/Ctrl+1..7
  const CLS_LABEL = { serif: 'Serif', sans: 'Sans', slab: 'Slab', script: 'Script', mono: 'Mono', display: 'Display', symbol: 'Symbol' };

  // ---------- status line ----------
  // A result (applied, failed, cache cleared, ...) stays for NOTIFY_MS before the
  // family count or a progress message may replace it.
  const NOTIFY_MS = 4000;
  let holdUntil = 0, holdT = null;
  function status(msg) { $status.textContent = msg; }
  // action: adds a button (label, "元に戻す" by default) that calls it while the message is shown
  function notify(msg, ms, action, label) {
    const d = ms || NOTIFY_MS;
    status(msg);
    if (action) {
      // a long message is cut short, never the button (style.css, .act)
      const line = document.createElement('div'), text = document.createElement('span');
      line.className = 'act';
      text.textContent = msg;
      const b = document.createElement('button');
      b.textContent = label || '元に戻す';
      b.addEventListener('click', () => { holdUntil = 0; action(); countStatus(); $q.focus(); });
      line.append(text, b);
      $status.textContent = '';
      $status.appendChild(line);
    }
    holdUntil = Date.now() + d;
    clearTimeout(holdT);
    holdT = setTimeout(countStatus, d);
  }
  function progress(msg) { if (Date.now() >= holdUntil) status(msg); }
  function countStatus() {
    if (Date.now() < holdUntil) return;
    status(state.filtered.length + ' / ' + state.families.length + ' ファミリー'
      + (hiddenSet.size && state.mode !== 'hidden' ? '（非表示 ' + hiddenSet.size + '）' : ''));
  }

  // ---------- persistence ----------
  let saveT = null;
  function snapshotCfg() {
    cfg.favorites = Array.from(favSet);
    cfg.hidden = Array.from(hiddenSet);
    const keyPs = {};
    for (const k of new Set(cfg.favorites.concat(cfg.hidden, cfg.recent))) {
      const f = famByKey.get(k);
      const ps = f ? f.styles[0].ps : (cfg.keyPs || {})[k];
      if (ps) keyPs[k] = ps;
    }
    cfg.keyPs = keyPs;
    return cfg;
  }
  function saveCfg() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      saveT = null;
      store.save('settings.json', snapshotCfg()).catch((e) => notify('設定の保存に失敗しました: ' + e.message));
    }, 300);
  }
  // pending debounced save, written synchronously (panel closing or reloading)
  function flushCfg() {
    if (!saveT) return;
    clearTimeout(saveT);
    saveT = null;
    try { store.saveSync('settings.json', snapshotCfg()); } catch (e) { /* nothing to report to */ }
  }
  window.addEventListener('beforeunload', flushCfg);

  // ---------- previews ----------
  // Illustrator renders previews only while the user works in the panel: it has focus, or
  // the pointer has stayed for POINTER_STAY or scrolled or clicked here. A pointer that
  // merely crosses the panel must not interrupt text editing on the artboard. Nor does
  // rendering start before the file scan has shown which fonts really have no file.
  const POINTER_STAY = 1000;
  let panelFocused = document.hasFocus(), pointerUsed = false, pointerT = null;
  function usePointer() {
    clearTimeout(pointerT);
    if (pointerUsed) return;
    pointerUsed = true;
    preview.resume();
  }
  const preview = mod('preview.js').createPreview({
    cfg,
    text: sampleText,
    dataDir: indexer.dataDir(),
    isAdobeFontsPath: indexer.isAdobeFontsPath,
    renderInIllustrator: (text, size, res, gray, items) => cep.call('fqp_render', text, size, res, gray, items),
    onChange: () => render(),
    status: progress,
    idle: countStatus,
    allowed: () => state.filesReady && (panelFocused || pointerUsed),
  });
  document.documentElement.addEventListener('mouseenter', () => {
    clearTimeout(pointerT);
    pointerT = setTimeout(usePointer, POINTER_STAY);
  });
  document.documentElement.addEventListener('mouseleave', () => { clearTimeout(pointerT); pointerUsed = false; });
  document.addEventListener('wheel', usePointer, { passive: true });
  document.addEventListener('mousedown', usePointer);
  window.addEventListener('blur', () => { panelFocused = false; });

  // ---------- list rendering (virtualized) ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtDate(ms) {
    const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function compact() { return cfg.view === 'name'; }
  // one badge per source; several sources for one family get a warning outline
  const VD_TITLE = 'クリックで権利情報を表示';
  function vendorBadges(f) {
    if (f.comp) return '';
    // data-v: vendor for the rights popup ('none' when no font file was found)
    if (!f.vendors.length) return '<span class="vd vd-none" data-v="none" title="' + VD_TITLE + '">?</span>';
    const multi = multiVendor(f);
    return f.vendors.map((v) => '<span class="vd vd-' + v + (multi ? ' multi' : '') + '" data-v="' + v + '" title="' + VD_TITLE + '">'
      + badgeText(v) + '</span>').join('');
  }
  // full and short label; style.css shows the short one in a narrow panel
  function badgeText(v) {
    const d = model.VENDORS[v];
    return d.short ? '<span class="lg">' + d.label + '</span><span class="sh">' + d.short + '</span>' : d.label;
  }
  // the row's name for assistive technology, in place of its marks and sample text
  function rowLabel(f) {
    const src = f.comp ? '合成フォント' : (f.vendors.map((v) => model.VENDORS[v].label).join('・') || '提供元不明');
    return [f.display, f.styles[f.cur].name, src].concat(favSet.has(f.key) ? 'お気に入り' : [],
      f.styles.length > 1 ? 'ウエイト ' + f.styles.length : []).join('、');
  }
  // Google and OFL are both open licences, so mixing only those is no conflict
  function multiVendor(f) { return new Set(f.vendors.map((v) => (v === 'ofl' ? 'google' : v))).size > 1; }

  // ---------- rights popup ----------
  const $tip = $('tip');
  const MARK = { ok: '○', cond: '△', ng: '×', ask: '？' };
  let tipFor = null;   // family key + vendor of the open popup
  // a link only for http(s) URLs; anything else from a font file is shown as text
  function linkHTML(url, text) {
    const u = cep.safeWebURL(url);
    return u ? '<a data-url="' + esc(u) + '">' + esc(text) + '</a>' : esc(text);
  }
  function tipHTML(f, v) {
    const r = rights.RIGHTS[v];
    let h = '<div class="tip-head"><span class="vd vd-' + v + '">' + esc(v === 'none' ? '?' : model.VENDORS[v].label) + '</span>'
      + '<b>' + esc(r ? r.title : (v === 'none' ? '提供元不明' : 'その他の提供元')) + '</b>'
      + '<button class="tip-close" title="閉じる（Esc）" aria-label="閉じる">×</button></div>';
    if (multiVendor(f) && f.styles.every((s) => s.vendors.length < 2)) {
      // each weight has one known source: say which
      const by = f.vendors.map((x) => {
        const names = f.styles.filter((s) => s.vendors[0] === x).map((s) => s.name);
        return model.VENDORS[x].label + ': ' + names.slice(0, 4).join('、') + (names.length > 4 ? ' ほか' + (names.length - 4) : '');
      });
      h += '<div class="tip-warn">⚠ ウエイトによって提供元が違います（' + esc(by.join('／')) + '）。使うウエイトの条件を確認してください</div>';
    } else if (multiVendor(f)) {
      h += '<div class="tip-warn">⚠ 同名のフォントが複数の提供元（' + f.vendors.map((x) => model.VENDORS[x].label).join('・')
        + '）から入っています。Illustrator が実際にどちらを使っているかは判別できないため、条件の厳しい方に合わせてください</div>';
    }
    if (f.vendorGuess && v === 'adobe') {
      h += '<div class="tip-warn">フォントファイルが見つからないため Adobe Fonts と推定しています（Adobe Fonts のファイルは規約に従い参照しません）。走査していない場所のフォントや、.dfont などの古い形式もここに入ります。Creative Cloud アプリのフォント一覧で確認してください</div>';
    }
    if (r) {
      h += '<div class="tip-sum">' + esc(r.summary) + '</div><ul class="tip-list">'
        + r.items.map(([lv, label, note]) => '<li class="lv-' + lv + '"><i>' + MARK[lv] + '</i><span><b>' + esc(label) + '</b>'
          + (note ? '<em>' + esc(note) + '</em>' : '') + '</span></li>').join('') + '</ul>';
    } else {
      h += '<div class="tip-sum">' + (v === 'none'
        ? 'フォントファイルが見つからないため、提供元を判定できません。入手元のライセンスを確認してください'
        : '権利情報は登録していません。製造元のライセンスを確認してください') + '</div>';
    }
    if (f.mfr || f.licUrl) {
      h += '<div class="tip-meta">' + (f.mfr ? '製造元: ' + esc(f.mfr) : '')
        + (f.licUrl ? (f.mfr ? '<br>' : '') + 'ライセンス: ' + linkHTML(f.licUrl, f.licUrl) : '') + '</div>';
    }
    if (r) {
      h += '<div class="tip-src">出典: ' + r.sources.map(([t, u]) => linkHTML(u, t)).join('、')
        + '<br>' + rights.CHECKED + ' 時点の情報です。規約は変わることがあるため、重要な案件では公式の規約を確認してください</div>';
    }
    return h;
  }
  // Opened by a click on a source badge. Rows are rebuilt often, so the open popup is
  // identified by family and vendor instead of by its badge element.
  function toggleTip(badge, f) {
    const id = f.key + '\n' + badge.dataset.v;
    if (tipFor === id) { hideTip(); return; }
    tipFor = id;
    $tip.innerHTML = tipHTML(f, badge.dataset.v);
    $tip.hidden = false;
    $tip.scrollTop = 0;
    // below the badge, or above it where there is more room; it never covers the badge
    // and scrolls when it is taller than that side
    const b = badge.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    const w = Math.min(320, W - 16);
    $tip.style.width = w + 'px';
    $tip.style.left = Math.max(8, Math.min(b.left, W - w - 8)) + 'px';
    $tip.style.maxHeight = 'none';
    const th = $tip.offsetHeight, below = H - 8 - (b.bottom + 6), above = b.top - 6 - 8;
    const down = th <= below || below >= above, h = Math.min(th, down ? below : above);
    $tip.style.maxHeight = h + 'px';
    $tip.style.top = (down ? b.bottom + 6 : b.top - 6 - h) + 'px';
  }
  function hideTip() { $tip.hidden = true; tipFor = null; }
  $tip.addEventListener('click', (e) => {
    if (e.target.closest('.tip-close')) { hideTip(); $q.focus(); return; }
    const u = e.target.dataset && e.target.dataset.url;
    if (!u) return;
    if (!cep.openURL(u)) notify('このリンクは開けません');
  });
  $list.addEventListener('scroll', hideTip);
  // a press anywhere else closes it (a press on a badge goes through toggleTip)
  document.addEventListener('mousedown', (e) => {
    if (tipFor && !e.target.closest('#tip, .vd')) hideTip();
  });
  function rowH() { return compact() ? 28 : Math.round(cfg.previewSize * 1.35) + 26; }
  // weights accordion: one family (state.open) at a time shows all its styles
  function subPvSize() { return Math.round(cfg.previewSize * 0.75); }
  function subH() { return compact() ? 24 : Math.round(subPvSize() * 1.3) + 10; }
  function geom() {
    const openIdx = state.open == null ? -1 : state.filtered.findIndex((f) => f.key === state.open);
    const of = openIdx >= 0 ? state.filtered[openIdx] : null;
    const H = rowH(), SH = subH(), X = of ? of.styles.length * SH + 4 : 0;
    return Object.assign(model.listGeometry(state.filtered.length, H, openIdx, X), { H, SH, X, openIdx });
  }
  // Runs fn, then scrolls so that row i stays where it was on screen (opening or
  // closing an accordion above it would otherwise move it under the pointer).
  function keepAnchor(i, fn) {
    const before = geom().top(i) - $list.scrollTop;
    fn();
    $spacer.style.height = geom().total + 'px';
    $list.scrollTop = geom().top(i) - before;
  }
  function setOpen(key) { state.open = key; }
  let raf = 0;
  function render() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }
  // Row elements are kept per family and replaced only when their markup changes, so
  // scrolling moves no DOM and a finished font load rebuilds only the rows it affects.
  const rowEls = new Map();   // 'r' / 'w' + family key -> element
  const tmpl = document.createElement('div');
  function draw() {
    const g = geom(), n = state.filtered.length, H = g.H, top = $list.scrollTop, h = $list.clientHeight;
    $spacer.style.height = g.total + 'px';
    const s = Math.max(0, g.indexAt(top) - 3), e = Math.min(n, g.indexAt(top + h) + 4);
    const pv = esc(sampleText());
    drawEmpty(n);
    const hideIcon = state.mode === 'hidden' ? '<span class="hide" data-act="hide" title="再表示（Alt+H）">↺</span>'
      : '<span class="hide" data-act="hide" title="このフォントを非表示（Alt+H）">⊘</span>';
    preview.beginFrame();
    const items = [];
    for (let i = s; i < e; i++) {
      const f = state.filtered[i], st = f.styles[f.cur], y = g.top(i);
      const multi = f.styles.length > 1, open = i === g.openIdx;
      const tag = state.mode === 'new' ? fmtDate(f.added) : (f.comp ? '合成' : CLS_LABEL[f.cls]);
      // position and count: only the rows near the screen exist
      items.push(['r' + f.key, '<div role="option" id="r' + i + '" aria-selected="' + (i === state.sel) + '" aria-label="' + esc(rowLabel(f))
        + '" aria-posinset="' + (i + 1) + '" aria-setsize="' + n + '" class="row' + (i === state.sel ? ' sel' : '') + (open ? ' open' : '') + '" data-i="' + i + '" style="top:' + y + 'px;height:' + H + 'px">'
        + '<div class="meta"><span class="star' + (favSet.has(f.key) ? ' on' : '') + '" data-act="fav" title="お気に入り（Alt+F）">★</span>'
        // fixed columns: titles (flexible) | tag | style | hide, so tags line up across rows
        + '<span class="titles"><span class="name">' + esc(f.display) + '</span>' + vendorBadges(f)
        + (f.nameJa && f.nameEn && f.nameJa !== f.nameEn ? '<span class="sub">' + esc(f.nameEn) + '</span>' : '') + '</span>'
        + '<span class="tagcol">' + (tag ? '<span class="cls">' + tag + '</span>' : '') + '</span>'
        + '<span class="style"><span class="st-name">' + esc(st.name) + '</span>'
        + (multi ? '<b data-act="toggle" title="ウエイト一覧">' + f.styles.length + (open ? ' ▾' : ' ▸') + '</b>' : '') + '</span>'
        + hideIcon + '</div>'
        + (compact() ? '' : preview.html('div', '', st, cfg.previewSize, pv))
        + '</div>']);
      if (open) {
        const SH = g.SH, by = y + H;
        let wh = '<div class="weights" role="group" aria-label="' + esc(f.display + ' のウエイト') + '" style="top:' + by + 'px;height:' + g.X + 'px">';
        f.styles.forEach((ws, j) => {
          const wy = by + 2 + j * SH;
          if (wy + SH < top - 200 || wy > top + h + 200) return;   // off screen
          wh += '<div role="option" id="w' + i + '-' + j + '" aria-selected="' + (j === f.cur) + '" aria-label="' + esc(f.display + ' ' + ws.name)
            + '" aria-posinset="' + (j + 1) + '" aria-setsize="' + f.styles.length + '" class="w-row' + (j === f.cur ? ' on' : '') + '" data-i="' + i + '" data-s="' + j + '" style="top:' + (2 + j * SH) + 'px;height:' + SH + 'px">'
            + '<span class="w-name">' + esc(ws.name) + '</span>'
            + (compact() ? '' : preview.html('span', ' w-pv', ws, subPvSize(), pv))
            + '</div>';
        });
        items.push(['w' + f.key, wh + '</div>']);
      }
    }
    const keep = new Set();
    for (const [k, html] of items) {
      keep.add(k);
      const old = rowEls.get(k);
      if (old && old._fqp === html) continue;
      tmpl.innerHTML = html;
      const el = tmpl.firstElementChild;
      el._fqp = html;
      if (old) $rows.replaceChild(el, old); else $rows.appendChild(el);
      rowEls.set(k, el);
    }
    for (const [k, el] of rowEls) if (!keep.has(k)) { el.remove(); rowEls.delete(k); }
    preview.endFrame();
    // focus stays in the search box; this tells assistive technology the current row
    const cur = state.filtered[state.sel];
    const id = !cur ? '' : (state.sel === g.openIdx ? 'w' + state.sel + '-' + cur.cur : 'r' + state.sel);
    if (id && $(id)) $q.setAttribute('aria-activedescendant', id);   // not while scrolled away
    else $q.removeAttribute('aria-activedescendant');
  }
  const EMPTY = {
    fav: '★ か Alt+F で追加すると、ここに並びます',
    recent: '適用したフォントがここに並びます',
    new: 'これから入れたフォントが、新しい順にここに並びます',
    comp: '合成フォントはありません',
    hidden: '非表示にしたフォントはありません',
  };
  function drawEmpty(n) {
    const $e = $('empty');
    $e.hidden = n > 0 || !state.host.length;   // while loading, the status line reports progress
    if ($e.hidden) return;
    $e.textContent = $q.value.trim() ? '該当するフォントがありません。和名・英名・PostScript名のほか、「モリサワ」などの提供元名でも探せます'
      : EMPTY[state.mode] || '該当するフォントがありません';
  }

  // ---------- filtering ----------
  function applyFilter(keepKey) {
    const m = state.mode;
    let src = state.families;
    if (m === 'recent') src = cfg.recent.map((k) => famByKey.get(k)).filter(Boolean);
    if (m === 'hidden') src = src.filter((f) => hiddenSet.has(f.key));
    else src = src.filter((f) => !hiddenSet.has(f.key));
    if (m === 'ja' || m === 'en' || m === 'comp') src = src.filter((f) => model.category(f) === m);
    if (m === 'en' && cfg.cls) src = src.filter((f) => (cfg.cls === 'none' ? !f.cls : f.cls === cfg.cls));
    if (m === 'fav') src = src.filter((f) => favSet.has(f.key));
    const byAdded = (a, b) => b.added - a.added;
    // newest NEW_MAX families (a family counts once however many weights it has)
    if (m === 'new') src = src.filter((f) => f.added > 0).sort(byAdded).slice(0, NEW_MAX);
    state.filtered = $q.value.trim() ? model.search(src, $q.value, favSet) : src.slice();
    if (m === 'new') state.filtered.sort(byAdded);   // keep chronological order while searching
    const idx = keepKey ? state.filtered.findIndex((f) => f.key === keepKey) : -1;
    state.sel = idx >= 0 ? idx : 0;
    if (!(idx >= 0 && keepKey === state.open)) state.open = null;
    $list.scrollTop = 0;
    ensureVisible();
    render();
    countStatus();
  }
  function rebuild() {
    // The list can be rebuilt at any moment (a scan finishing, a font activated), so what
    // the user has selected, opened and scrolled to is carried over.
    const old = state.families, cur = state.filtered[state.sel];
    const g = geom(), at = state.filtered[g.indexAt($list.scrollTop)];
    const off = at ? $list.scrollTop - g.top(state.filtered.indexOf(at)) : 0;
    const open = state.filtered.find((f) => f.key === state.open);
    state.families = model.buildFamilies(state.host, state.psMap, state.comp, state.seen);
    model.carryStyles(old, state.families);
    famByKey = new Map(state.families.map((f) => [f.key, f]));
    remapStoredKeys();
    // the same family in the new list, found by its fonts because keys can change
    const now = (f) => {
      if (!f) return null;
      const ps = new Set(f.styles.map((s) => s.ps));
      const n = state.families.find((x) => x.styles.some((s) => ps.has(s.ps)));
      return n ? n.key : null;
    };
    const top = now(at);
    if (open) state.open = now(open);
    applyFilter(now(cur));
    const i = top == null ? -1 : state.filtered.findIndex((f) => f.key === top);
    if (i >= 0) $list.scrollTop = geom().top(i) + off;
  }
  // keeps favorites / hidden / recent attached to their fonts when family keys change
  function remapStoredKeys() {
    cfg.keyPs = cfg.keyPs || {};
    const stored = new Set([...favSet, ...hiddenSet, ...cfg.recent]);
    const map = model.remapKeys(state.families, cfg.keyPs, stored);
    let dirty = false;
    for (const k of stored) if (!cfg.keyPs[k] && famByKey.has(k)) dirty = true;   // first run of this version
    if (map.size) {
      const tr = (k) => map.get(k) || k;
      favSet = new Set(Array.from(favSet, tr));
      hiddenSet = new Set(Array.from(hiddenSet, tr));
      cfg.recent = Array.from(new Set(cfg.recent.map(tr)));
      for (const [from, to] of map) { cfg.keyPs[to] = cfg.keyPs[from]; delete cfg.keyPs[from]; }
      dirty = true;
    }
    if (dirty) saveCfg();
  }

  // ---------- selection & actions ----------
  // Keeps the selected row visible; with its accordion open, the whole block if it
  // fits, else the highlighted weight.
  function ensureVisible() {
    const g = geom(), ch = $list.clientHeight, f = state.filtered[state.sel];
    $spacer.style.height = g.total + 'px';
    let y0 = g.top(state.sel), y1 = y0 + g.H;
    if (f && state.sel === g.openIdx) {
      if (g.H + g.X <= ch) y1 = y0 + g.H + g.X;
      else { const wy = y1 + 2 + f.cur * g.SH; y1 = wy + g.SH; if (y1 - y0 > ch) y0 = wy; }
    }
    if (y0 < $list.scrollTop) $list.scrollTop = y0;
    else if (y1 > $list.scrollTop + ch) $list.scrollTop = y1 - ch;
  }
  // ↑↓ walk through the open family's weights first, then on to the next family
  function move(d) {
    const n = state.filtered.length;
    if (!n) return;
    const f = state.filtered[state.sel];
    if (f && state.open === f.key && Math.abs(d) === 1) {
      const c = f.cur + d;
      if (c >= 0 && c < f.styles.length) { f.cur = c; ensureVisible(); render(); return; }
    }
    setOpen(null);
    state.sel = Math.max(0, Math.min(n - 1, state.sel + d));
    ensureVisible();
    render();
  }
  function pageRows() { return Math.max(1, Math.floor($list.clientHeight / rowH()) - 1); }
  // ←→: close / open the selected family's weights
  function expand(on) {
    const f = state.filtered[state.sel];
    if (!f || f.styles.length < 2) return;
    setOpen(on ? f.key : null);
    ensureVisible();
    render();
  }
  function toggleFav(i) {
    const f = state.filtered[i];
    if (!f) return;
    if (favSet.has(f.key)) favSet.delete(f.key); else favSet.add(f.key);
    saveCfg();
    render();
  }
  // Hides the family (or restores it in the hidden list); it leaves the current list either way
  function toggleHidden(i) {
    const f = state.filtered[i];
    if (!f) return;
    const hide = !hiddenSet.has(f.key);
    if (hide) hiddenSet.add(f.key); else hiddenSet.delete(f.key);
    saveCfg();
    const top = $list.scrollTop, sel = Math.min(i, state.filtered.length - 2);
    applyFilter();
    state.sel = Math.max(0, sel);
    $list.scrollTop = top;
    render();
    notify(f.display + (hide ? ' を非表示にしました' : ' を再表示しました'), 8000, () => {
      if (hide) hiddenSet.delete(f.key); else hiddenSet.add(f.key);
      saveCfg();
      applyFilter(f.key);
    });
  }
  function setMode(m) {
    state.mode = m;
    document.querySelectorAll('#tabs [data-m]').forEach((b) => { b.classList.toggle('on', b.dataset.m === m); b.setAttribute('aria-selected', b.dataset.m === m); });
    $('cls').hidden = m !== 'en';
    $('hidden-bar').hidden = m !== 'hidden';
    applyFilter();
    $q.focus();
  }
  function setView(v) {
    cfg.view = v;
    document.querySelectorAll('#view [data-v]').forEach((b) => { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-pressed', b.dataset.v === v); });
    saveCfg();
    render();
    ensureVisible();
  }
  const MSG = {
    NODOC: 'ドキュメントが開いていません',
    NOSEL: 'テキストを選択してください',
    NOTEXT: '選択範囲にテキストがありません',
    NOFONT: 'Illustratorでフォントが見つかりません（再スキャンしてください）',
    NOTAPPLIED: 'Illustratorがこのフォントを適用しませんでした',
  };
  // silent: a click-to-apply with nothing applicable selected is just a selection, not an error
  const NOT_APPLICABLE = new Set(['NODOC', 'NOSEL', 'NOTEXT']);
  async function applySel(silent) {
    const f = state.filtered[state.sel];
    if (!f) return;
    const st = f.styles[f.cur];
    const r = await cep.call('fqp_apply', st.ps);
    if (typeof r === 'string' && r.indexOf('OK:') === 0) {
      notify(r.slice(3) + '件に適用しました：' + f.display + ' ' + st.name);
      cfg.recent = [f.key].concat(cfg.recent.filter((k) => k !== f.key)).slice(0, 30);
      saveCfg();
    } else {
      const code = String(r).replace('ERR:', '');
      if (silent && NOT_APPLICABLE.has(code)) return;
      notify(MSG[code] || ('適用できませんでした: ' + r));
    }
  }
  function setPreviewText(t) {
    cfg.previewText = t;
    $('pv-text').value = t;
    $('btn-pv-reset').disabled = t === DEFAULT_PV;
    saveCfg();
    render();
  }
  async function grabSelText() {
    const t = await cep.call('fqp_selText');
    if (cep.isError(t) || !t.trim()) { notify('テキストを選択してください'); return; }
    setPreviewText(t);
    notify('見本文字に取り込みました');
  }
  function resetPreviewText() {
    setPreviewText(DEFAULT_PV);
    notify('見本文字を既定に戻しました');
  }
  // Selects weight `style` of row i; a row that was off screen is scrolled to the middle
  function selectStyle(i, style) {
    const f = state.filtered[i];
    f.cur = style;
    state.sel = i;
    if (state.open !== f.key) state.open = null;
    const g = geom(), y = g.top(i), ch = $list.clientHeight;
    $spacer.style.height = g.total + 'px';
    if (y < $list.scrollTop || y + g.H > $list.scrollTop + ch) $list.scrollTop = y - (ch - g.H) / 2;
    ensureVisible();
    render();
  }
  // Selects the font of the text selected in Illustrator. auto: called because the panel
  // got focus, not by the user; it then acts only on a newly selected text, leaves a
  // search alone and reports nothing when no text is selected.
  let lastTextKey = '';   // the selected text at the last jump (see fqp_current)
  // seq: rowDownSeq when the caller started; a row pressed since then wins over the jump
  async function selectCurrent(auto, seq) {
    if (auto && $q.value.trim()) return;
    if (seq == null) seq = rowDownSeq;
    const r = await cep.call('fqp_current');
    if (cep.isError(r) || r.indexOf('OK:') !== 0) {
      if (!auto) notify(MSG[String(r).replace('ERR:', '')] || '書体を読み取れませんでした');
      return;
    }
    const nl = r.indexOf('\n'), key = r.slice(3, nl), ps = r.slice(nl + 1);
    if (auto && key === lastTextKey) return;
    lastTextKey = key;
    if (seq !== rowDownSeq) return;
    const at = model.locate(state.families, state.filtered, hiddenSet, ps);
    if (!at) { notify('一覧にない書体です: ' + ps); return; }
    if (at.where === 'list') {
      selectStyle(at.index, at.style);
      if (!auto) notify('使用中: ' + styleLabel(state.filtered[at.index], at.style));
      return;
    }
    const hidden = at.where === 'hidden';
    notify(styleLabel(at.family, at.style) + (hidden ? ' は非表示にした書体です' : ' は絞り込みで隠れています'), 8000, () => {
      $q.value = '';
      setMode(hidden ? 'hidden' : 'all');
      const to = model.locate(state.families, state.filtered, hiddenSet, ps);
      if (to && to.where === 'list') selectStyle(to.index, to.style);
    }, '表示');
  }
  function styleLabel(f, style) { return f.display + ' ' + f.styles[style].name; }
  async function clearAiCache() {
    const r = await preview.clearCache();
    if (!r) { notify('プレビューの作成中です。少し待ってからやり直してください'); return; }
    notify('プレビュー画像のキャッシュを削除しました（' + r.n + '件・' + (r.bytes / 1048576).toFixed(1) + 'MB）', 2500);
    render();
  }

  // ---------- data refresh ----------
  // Reading Illustrator's font list and scanning font files never run at the same time:
  // each job waits for the one before it.
  let job = Promise.resolve();
  function exclusive(fn) {
    const p = job.then(fn);
    job = p.catch((e) => notify('エラー: ' + e.message));
    return p;
  }
  const HOST_LIST_VERSION = 3;   // 2: adds qdName, 3: sig instead of count
  const HOST_CHUNK = 500;        // fonts per evalScript, so Illustrator is never blocked for long
  // Re-reads Illustrator's font list if it changed (or force). Returns true if it was read.
  async function refreshHost(force) {
    const sig = await cep.call('fqp_sig');
    if (cep.isError(sig)) return false;
    if (!force && sig === state.hostSig) return false;
    const n = parseInt(sig, 10) || 0;
    const list = [];
    for (let i = 0; i < n; i += HOST_CHUNK) {
      status('Illustratorのフォント一覧を取得中… ' + Math.min(n, i + HOST_CHUNK) + ' / ' + n);
      const r = await cep.call('fqp_list', i, HOST_CHUNK);
      let part;
      try { part = JSON.parse(r); } catch (e) {
        notify('フォント一覧の取得に失敗しました: ' + String(r).slice(0, 80));
        return false;
      }
      for (const row of part) list.push(row);
    }
    state.host = list;
    state.hostSig = sig;
    if (model.markSeen(state.seen, list, Date.now())) {
      store.save('seen.json', { v: 1, ps: state.seen }).catch(() => { /* retried on the next change */ });
    }
    store.save('hostfonts.json', { sig, list, v: HOST_LIST_VERSION }).catch(() => { /* only a start-up cache */ });
    rebuild();
    return true;
  }
  // retryEmpty: also parse files again that gave no font before (manual re-scan)
  async function rescanFiles(retryEmpty) {
    status('フォントファイルを走査中…');
    const t = Date.now();
    const res = await indexer.buildIndex({
      extraDirs: cfg.extraDirs,
      retryEmpty,
      onProgress: (d, n) => status('走査中 ' + d + ' / ' + n),
    });
    state.psMap = indexer.toPsMap(res.files);
    state.comp = await indexer.compositeFontNames();
    state.filesReady = true;
    preview.fontsChanged();
    rebuild();
    notify(state.families.length + ' ファミリー（ファイル ' + res.total + '、新規解析 ' + res.parsed + '、' + ((Date.now() - t) / 1000).toFixed(1) + '秒）');
  }
  // On focus: fonts installed or activated meanwhile. A changed list also re-scans the
  // font files (incremental), so new fonts get their names, source and install date.
  let hostQueued = null;
  function syncHost() {
    if (hostQueued) return hostQueued;
    hostQueued = exclusive(async () => {
      hostQueued = null;
      const changed = await refreshHost(false);
      if (changed && state.filesReady) await rescanFiles();
    });
    return hostQueued;
  }
  function rescanAll() { return exclusive(async () => { await refreshHost(true); await rescanFiles(true); }); }

  // ---------- events ----------
  // Keys the panel takes while it has focus (others go to Illustrator)
  function registerKeys() {
    const mac = navigator.platform.indexOf('Mac') === 0;
    const plain = mac ? [126, 125, 123, 124, 36, 76, 53, 48, 116, 121] : [38, 40, 37, 39, 13, 27, 9, 33, 34];
    const letters = mac ? [3, 4] : [70, 72];                         // F, H with Alt
    const digits = mac ? [18, 19, 20, 21, 23, 22, 26] : [49, 50, 51, 52, 53, 54, 55];   // 1-7 with Cmd/Ctrl
    const list = [];
    plain.forEach((k) => { list.push({ keyCode: k }); list.push({ keyCode: k, altKey: true }); });
    letters.forEach((k) => list.push({ keyCode: k, altKey: true }));
    digits.forEach((k) => list.push(mac ? { keyCode: k, metaKey: true } : { keyCode: k, ctrlKey: true }));
    cep.registerKeyEventsInterest(list);
  }

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    // tabs: Cmd/Ctrl+1..7, anywhere in the panel
    if ((e.metaKey || e.ctrlKey) && !e.altKey && /^Digit[1-7]$/.test(e.code)) {
      setMode(TAB_ORDER[+e.code.slice(5) - 1]);
      e.preventDefault();
      return;
    }
    if (e.target.closest && e.target.closest('#settings, #scan')) return;
    const inQ = e.target === $q;
    if (e.key === 'Enter' && e.target.closest && e.target.closest('button')) return;   // presses that button
    // Alt+F / Alt+H work in the search box too (e.code: Alt changes e.key on macOS)
    if (e.altKey && !e.metaKey && !e.ctrlKey && /^Key[FH]$/.test(e.code)) {
      if (e.code === 'KeyF') toggleFav(state.sel);
      else toggleHidden(state.sel);
      e.preventDefault();
      return;
    }
    if (tipFor && !e.altKey) {
      hideTip();
      if (e.key === 'Escape') { e.preventDefault(); return; }   // Esc only closes the popup
    }
    switch (e.key) {
      case 'ArrowDown': move(1); e.preventDefault(); return;
      case 'ArrowUp': move(-1); e.preventDefault(); return;
      case 'PageDown': move(pageRows()); e.preventDefault(); return;
      case 'PageUp': move(-pageRows()); e.preventDefault(); return;
      case 'ArrowRight': if (!inQ || e.altKey) { expand(true); e.preventDefault(); } return;
      case 'ArrowLeft': if (!inQ || e.altKey) { expand(false); e.preventDefault(); } return;
      case 'Enter': applySel(); e.preventDefault(); return;
      case 'Escape':
        if (inQ && $q.value) { $q.value = ''; applyFilter(); } else $q.focus();
        e.preventDefault();
        return;
    }
    if (!inQ && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === 'f') { toggleFav(state.sel); e.preventDefault(); return; }
      if (e.key === 'h') { toggleHidden(state.sel); e.preventDefault(); return; }
      if (e.key.length === 1) $q.focus();
    }
  });

  $q.addEventListener('input', () => applyFilter());
  $list.addEventListener('scroll', render);
  window.addEventListener('resize', render);

  // Rows are replaced whenever a preview font finishes loading. If that happens
  // between mousedown and mouseup, Chromium drops click/dblclick, so the double click
  // is detected on mousedown, which is hit-tested at press time.
  const DBL_MS = 500;
  let rowDownSeq = 0, lastDown = { key: null, t: 0 };
  $rows.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const row = e.target.closest('.row, .w-row');
    if (!row) return;
    rowDownSeq++;
    e.preventDefault();   // keep focus in the search box
    const i = +row.dataset.i, f = state.filtered[i];
    if (!f) return;
    const act = e.target.dataset.act, badge = e.target.closest('.vd');
    if (act || badge) lastDown = { key: null, t: 0 };
    if (badge) { toggleTip(badge, f); return; }   // neither selects nor applies
    if (act === 'fav') { toggleFav(i); return; }
    if (act === 'hide') { toggleHidden(i); return; }
    if (act === 'toggle') {
      keepAnchor(i, () => { state.sel = i; setOpen(state.open === f.key ? null : f.key); });
      ensureVisible();
      render();
      return;
    }
    // header: select the family and open its weights (a later click on an open
    // header closes them); weight row: pick that weight
    const isWeight = row.classList.contains('w-row');
    const target = isWeight ? f.key + '\n' + row.dataset.s : f.key;
    const now = Date.now();
    const dbl = lastDown.key === target && now - lastDown.t < DBL_MS;
    lastDown = dbl ? { key: null, t: 0 } : { key: target, t: now };
    // the second click of a double click must not undo the first click's opening
    const closing = !isWeight && !dbl && state.open === f.key;
    keepAnchor(i, () => {
      state.sel = i;
      if (isWeight) f.cur = +row.dataset.s;
      else setOpen(closing || f.styles.length < 2 ? null : f.key);
    });
    ensureVisible();
    render();
    if (closing) return;   // closing only; the weight was already applied when it was picked
    if (cfg.clickApply) { if (!dbl) applySel(true); }   // the second click of a double click would repeat it
    else if (dbl) applySel();
  });

  $('tabs').addEventListener('click', (e) => {
    const m = e.target.dataset.m;
    if (m) setMode(m);
  });
  $('cls').addEventListener('click', (e) => {
    const c = e.target.dataset.c;
    if (c == null) return;
    cfg.cls = c;
    showCls();
    saveCfg();
    applyFilter();
    $q.focus();
  });
  function showCls() {
    document.querySelectorAll('#cls [data-c]').forEach((b) => { b.classList.toggle('on', b.dataset.c === cfg.cls); b.setAttribute('aria-pressed', b.dataset.c === cfg.cls); });
  }
  $('view').addEventListener('click', (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    setView(v);
    $q.focus();
  });
  $('click-apply').addEventListener('change', (e) => { cfg.clickApply = e.target.checked; saveCfg(); });
  $('auto-current').addEventListener('change', (e) => { cfg.autoCurrent = e.target.checked; saveCfg(); });
  $('btn-hidden-close').addEventListener('click', () => setMode('all'));
  $('btn-settings').addEventListener('click', () => {
    const open = $('settings').hidden;
    $('settings').hidden = !open;
    $('btn-settings').classList.toggle('on', open);
    $('btn-settings').setAttribute('aria-expanded', open);
  });
  $('btn-current').addEventListener('click', () => { selectCurrent(); $q.focus(); });
  $('btn-grab').addEventListener('click', () => { grabSelText(); $q.focus(); });
  $('btn-pv-reset').addEventListener('click', resetPreviewText);
  $('pv-text').addEventListener('input', (e) => { preview.edited(); setPreviewText(e.target.value); });
  $('pv-text').addEventListener('compositionstart', () => preview.setComposing(true));
  $('pv-text').addEventListener('compositionend', () => preview.setComposing(false));
  $('pv-size').addEventListener('input', (e) => { preview.edited(); cfg.previewSize = +e.target.value; showSize(); saveCfg(); render(); ensureVisible(); });
  function showSize() { $('pv-size-n').textContent = cfg.previewSize + 'px'; }
  $('extra-dirs').addEventListener('change', (e) => {
    cfg.extraDirs = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
    saveCfg();
  });
  $('btn-rescan').addEventListener('click', () => {
    cfg.extraDirs = $('extra-dirs').value.split('\n').map((s) => s.trim()).filter(Boolean);
    saveCfg();
    $('scan').hidden = true;
    rescanAll();
  });
  $('btn-scan-close').addEventListener('click', () => { $('scan').hidden = true; $q.focus(); });

  // ---------- panel flyout menu ----------
  const FLYOUT = '<Menu>'
    + '<MenuItem Id="about" Label="Font Quick Picker v' + VERSION + '" Enabled="false"/>'
    + '<MenuItem Label="---"/>'
    + '<MenuItem Id="current" Label="選択テキストの書体を一覧で表示"/>'
    + '<MenuItem Id="grab" Label="選択テキストを見本文字に取り込む"/>'
    + '<MenuItem Id="pvreset" Label="見本文字を既定に戻す"/>'
    + '<MenuItem Id="view" Label="フォント名表示／プレビュー表示を切り替え"/>'
    + '<MenuItem Label="---"/>'
    + '<MenuItem Id="hidden" Label="非表示にしたフォント…"/>'
    + '<MenuItem Id="extra" Label="追加スキャンフォルダ…"/>'
    + '<MenuItem Id="rescan" Label="フォントを再スキャン"/>'
    + '<MenuItem Id="pvclear" Label="プレビュー画像のキャッシュを削除"/>'
    + (DEV ? '<MenuItem Label="---"/><MenuItem Id="reload" Label="パネルを再読み込み（開発用）"/>' : '')
    + '</Menu>';
  // Picks up edits without restarting Illustrator: re-evaluates host.jsx, drops the
  // cached Node modules, then reloads the page. manifest.xml changes still need a restart.
  async function reloadPanel() {
    status('再読み込み中…');
    await cep.evalRaw('$.evalFile(' + cep.jsxArg(path.join(ROOT, 'jsx', 'host.jsx')) + ')');
    for (const m of MODULES) {
      try { delete require.cache[require.resolve(path.join(ROOT, 'js', m))]; } catch (e) { /* not cached */ }
    }
    clearTimeout(saveT);
    saveT = null;
    try { await store.save('settings.json', snapshotCfg()); } catch (e) { /* reload anyway */ }
    location.reload();
  }
  function onFlyout(id) {
    if (id === 'current') selectCurrent();
    else if (id === 'grab') grabSelText();
    else if (id === 'pvreset') resetPreviewText();
    else if (id === 'view') setView(compact() ? 'preview' : 'name');
    else if (id === 'hidden') setMode('hidden');
    else if (id === 'extra') { $('scan').hidden = false; $('extra-dirs').focus(); }
    else if (id === 'rescan') rescanAll();
    else if (id === 'pvclear') clearAiCache();
    else if (id === 'reload') reloadPanel();
  }

  window.addEventListener('focus', async () => {
    panelFocused = true;
    preview.resume();
    const seq = rowDownSeq;   // the click that focused the panel can be on a row
    $q.focus();
    $q.select();
    await syncHost();   // picks up newly installed / activated fonts
    if (cfg.autoCurrent) selectCurrent(true, seq);
  });

  function applySkin() {
    try {
      const c = cep.panelBackground(), bg = [c.red | 0, c.green | 0, c.blue | 0];
      const t = model.themeColors(bg);
      document.body.classList.toggle('light', t.light);
      const set = (name, rgb) => document.body.style.setProperty(name, 'rgb(' + rgb.join(',') + ')');
      set('--bg', bg);
      set('--sub', t.sub);
      set('--accent', t.accent);
      set('--badge', t.badge);
      set('--mark', t.mark);
      document.body.style.setProperty('--sel', 'rgba(' + t.accent.join(',') + ',' + t.selAlpha + ')');
    } catch (e) { /* keep default dark */ }
  }

  // ---------- init ----------
  async function init() {
    status('Font Quick Picker v' + VERSION + ' 起動中…');
    $status.title = 'Font Quick Picker v' + VERSION;
    applySkin();
    // Illustrator's brightness setting changed: colors, and Illustrator-rendered
    // previews, whose cache key includes the text color
    cep.onThemeChange(() => { applySkin(); render(); });
    registerKeys();
    cep.setFlyoutMenu(FLYOUT, onFlyout);
    preview.pruneCache();
    store.cleanTmp();
    Object.assign(cfg, await store.load('settings.json', {}));
    favSet = new Set(cfg.favorites || []);
    hiddenSet = new Set(cfg.hidden || []);
    cfg.recent = cfg.recent || [];
    $('pv-text').value = cfg.previewText;
    $('btn-pv-reset').disabled = cfg.previewText === DEFAULT_PV;
    $('pv-size').value = cfg.previewSize;
    showSize();
    $('click-apply').checked = cfg.clickApply;
    $('auto-current').checked = cfg.autoCurrent;
    showCls();
    setView(cfg.view);
    $('extra-dirs').value = (cfg.extraDirs || []).join('\n');
    $q.focus();

    // 1) instant start from caches
    const [files, hc, comp, seen] = await Promise.all([
      indexer.loadCachedIndex(), store.load('hostfonts.json', null), indexer.compositeFontNames(),
      store.load('seen.json', null),
    ]);
    state.psMap = indexer.toPsMap(files);
    state.comp = comp;
    state.seen = (seen && seen.ps) || {};
    // a cache from an older format is shown at once but refreshed below
    const stale = !hc || hc.v !== HOST_LIST_VERSION;
    if (hc && hc.list) { state.host = hc.list; state.hostSig = stale ? '' : hc.sig; rebuild(); }
    // 2) refresh Illustrator's font list only if it changed, then 3) the incremental
    // file scan (in that order, never at the same time)
    syncHost();
    exclusive(() => rescanFiles());
  }
  init();
})();
