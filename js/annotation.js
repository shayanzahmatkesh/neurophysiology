/* ==========================================================================
   Study annotation layer — text highlight, pen, eraser (annotation.css)
   --------------------------------------------------------------------------
   Original implementation for this portal; no third-party code is copied or
   bundled (license-safe). Ideas adapted from the project's open-source
   resources list:
     • CSS Custom Highlight API for painting text Ranges without mutating
       the DOM (with a <mark> fallback for older browsers),
     • Pointer Events so mouse / touch / stylus share one code path,
     • vector pen strokes (not bitmap snapshots) + structured JSON in
       localStorage, anchored per chapter + section,
     • text anchors = section id + character offsets + quoted text, so a
       highlight survives reload, font-size changes and re-renders, and can
       be re-found by its quote if the chapter text shifts,
     • pen points are anchored to the content under them (v2): the nearest
       character when drawn over/near text, else the nearest block, else a
       figure/table box — with offsets stored in em (text/block) or as a
       fraction of the box (media), never as a fraction of the section or
       column. A fraction of a tall section drifts whenever reflow is
       non-uniform (browser zoom, the 80–160% font control, resize,
       rotation), which is exactly how strokes used to slide off their
       line. Character anchors follow their word through re-wrapping;
       FA↔EN switches map to the counterpart language block at the same
       relative text position. Saved v1 strokes are converted in place.
   The layer is inert while the read tool is active: the canvas captures no
   input, nothing is written to the chapter DOM, and print CSS hides it.
   This is the portal's ONLY annotation tool (the older app.js study
   toolbar was removed in v8; its saved pen strokes are migrated below).
   Closing the panel never changes the active tool: pen / eraser /
   highlight stay usable with the panel closed, the floating button turns
   into a mini indicator of the active tool, and tool + open state are
   persisted in the settings record so a reload restores them.
   ========================================================================== */
(function () {
  'use strict';
  if (window.__v3Annotation) return;
  var root = document.getElementById('atlasMain');
  if (!root) return;
  window.__v3Annotation = true;

  var LS_PREFIX = 'np_annot_v1_';
  var SECTION_SEL = '.atlas-spread, #atlasHero, #ne-videos-section, ' +
    '#ne-summary-section, #ne-quiz-section, .atlas-chapter';
  /* Text that must not take part in highlight offsets: formulas (MathJax
     replaces these nodes when typesetting), code and non-prose elements.
     Excluding them before AND after typesetting keeps offsets stable. */
  var EXCLUDE_SEL = 'script, style, svg, mjx-container, .auto-math, ' +
    '.mt-formula, .chem, .formula-block, code, pre, textarea, input, select';
  var COLORS = {
    yellow: { pen: '#d97706', swatch: '#fde047' },
    green:  { pen: '#059669', swatch: '#6ee7b7' },
    sky:    { pen: '#0284c7', swatch: '#7dd3fc' },
    pink:   { pen: '#db2777', swatch: '#f9a8d4' },
    brown:  { pen: '#92400e', swatch: '#d97706' }
  };
  var HINTS = {
    read:      ['ابزار را انتخاب کنید؛ خواندن و اسکرول عادی است.',
                'Pick a tool; reading and scrolling stay normal.'],
    highlight: ['متن را انتخاب کنید تا هایلایت شود (لمسی: بعد از انتخاب، دکمهٔ هایلایت را بزنید).',
                'Select text to highlight it (touch: then tap the Highlight button).'],
    pen:       ['روی متن بکشید تا بنویسید؛ با انگشت، قلم یا ماوس.',
                'Draw over the text with finger, stylus or mouse.'],
    eraser:    ['روی قلم یا هایلایت بکشید تا پاک شود.',
                'Drag over pen strokes or highlights to erase them.']
  };
  var TOOL_LABELS = {
    read: ['خواندن', 'Read'], highlight: ['هایلایت', 'Highlight'],
    pen: ['قلم', 'Pen'], eraser: ['پاک‌کن', 'Eraser']
  };
  var supportsHighlightAPI = !!(window.CSS && CSS.highlights &&
    typeof window.Highlight === 'function');

  var state = {
    open: false, tool: 'read', color: 'yellow', width: 3,
    modId: null, highlights: [], strokes: [], history: [],
    drawing: null, erasing: null, eraserPos: null,
    lastPointerType: '', mouseDown: false, clearArmed: false
  };
  var paintedRanges = []; // [{hl, range}] for eraser hit-testing

  try {
    var savedSettings = JSON.parse(localStorage.getItem(LS_PREFIX + 'settings') || '{}');
    if (COLORS[savedSettings.color]) state.color = savedSettings.color;
    if (savedSettings.width) state.width = Math.min(8, Math.max(1.5, +savedSettings.width || 3));
    if (TOOL_LABELS[savedSettings.tool]) state.tool = savedSettings.tool;
    state.open = !!savedSettings.open;
  } catch (e) { /* settings are optional */ }

  /* ------------------------------------------------------------ UI build */
  function bi(fa, en) {
    return '<span class="lang-fa">' + fa + '</span><span class="lang-en">' + en + '</span>';
  }
  function icon(paths) {
    return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }
  var ICONS = {
    pen: icon('<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>'),
    read: icon('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>'),
    highlight: icon('<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>'),
    eraser: icon('<path d="m7 21-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>'),
    undo: icon('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>'),
    clear: icon('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>'),
    close: icon('<path d="M18 6 6 18M6 6l12 12"/>')
  };

  var canvas = document.createElement('canvas');
  canvas.id = 'annotCanvas';
  canvas.setAttribute('aria-hidden', 'true');
  var ctx = canvas.getContext('2d');

  var fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'annot-fab';
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-label',
    'حاشیه‌نویسی مطالعه: هایلایت، قلم، پاک‌کن / Study annotation: highlight, pen, eraser');
  fab.title = 'حاشیه‌نویسی مطالعه: هایلایت، قلم، پاک‌کن (Alt+A) / ' +
    'Study annotation: highlight, pen, eraser (Alt+A)';
  fab.innerHTML = '<span data-annot-fab-icon aria-hidden="true">' + ICONS.pen + '</span>' +
    '<span data-annot-fab-label>' + bi('حاشیه‌نویسی', 'Annotate') + '</span>';

  var bar = document.createElement('div');
  bar.className = 'annot-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'ابزارهای حاشیه‌نویسی / Annotation tools');
  bar.hidden = true;
  bar.innerHTML =
    '<div class="annot-bar-row">' +
      '<button type="button" class="annot-tool" data-annot-tool="read" aria-pressed="true" title="خواندن (Alt+R) / Read (Alt+R)">' +
        ICONS.read + bi('خواندن', 'Read') + '</button>' +
      '<button type="button" class="annot-tool" data-annot-tool="highlight" aria-pressed="false" title="هایلایت متن (Alt+H) / Highlight text (Alt+H)">' +
        ICONS.highlight + bi('هایلایت', 'Highlight') + '</button>' +
      '<button type="button" class="annot-tool" data-annot-tool="pen" aria-pressed="false" title="قلم (Alt+P) / Pen (Alt+P)">' +
        ICONS.pen + bi('قلم', 'Pen') + '</button>' +
      '<button type="button" class="annot-tool" data-annot-tool="eraser" aria-pressed="false" title="پاک‌کن (Alt+E) / Eraser (Alt+E)">' +
        ICONS.eraser + bi('پاک‌کن', 'Eraser') + '</button>' +
      '<span class="annot-sep" aria-hidden="true"></span>' +
      '<button type="button" class="annot-action" data-annot-action="undo" disabled title="بازگردانی (Ctrl+Z) / Undo (Ctrl+Z)">' +
        ICONS.undo + bi('بازگردانی', 'Undo') + '</button>' +
      '<button type="button" class="annot-action" data-annot-action="clear" title="پاک‌کردن همهٔ حاشیه‌های این فصل / Clear this chapter’s annotations">' +
        ICONS.clear + '<span data-annot-clear-label>' + bi('پاک‌سازی فصل', 'Clear chapter') + '</span></button>' +
      '<button type="button" class="annot-action" data-annot-action="close" title="بستن پنل — ابزار فعال می‌ماند / Close panel (tool stays active)">' +
        ICONS.close + '</button>' +
    '</div>' +
    '<div class="annot-bar-row">' +
      Object.keys(COLORS).map(function (c) {
        return '<button type="button" class="annot-swatch" data-annot-color="' + c + '" ' +
          'style="--annot-swatch:' + COLORS[c].swatch + '" aria-pressed="' + (c === state.color) + '" ' +
          'title="رنگ / Colour: ' + c + '" aria-label="رنگ / Colour: ' + c + '"></button>';
      }).join('') +
      '<label class="annot-width">' + bi('ضخامت قلم', 'Pen width') +
        '<input type="range" data-annot-width min="1.5" max="8" step="0.5" value="' + state.width + '" ' +
        'aria-label="ضخامت قلم / Pen width"></label>' +
    '</div>' +
    '<div class="annot-status" data-annot-status aria-live="polite"></div>';

  var chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'annot-apply-chip';
  chip.hidden = true;
  chip.innerHTML = ICONS.highlight + bi('هایلایت کن', 'Highlight');

  document.body.appendChild(canvas);
  document.body.appendChild(fab);
  document.body.appendChild(bar);
  document.body.appendChild(chip);

  var fabIcon = fab.querySelector('[data-annot-fab-icon]');
  var fabLabel = fab.querySelector('[data-annot-fab-label]');
  var statusEl = bar.querySelector('[data-annot-status]');
  var undoBtn = bar.querySelector('[data-annot-action="undo"]');
  var clearBtn = bar.querySelector('[data-annot-action="clear"]');
  var clearLabel = bar.querySelector('[data-annot-clear-label]');

  function isEn() { return document.documentElement.getAttribute('data-lang-mode') === 'en'; }
  function updateStatus(extra) {
    var hint = HINTS[state.tool][isEn() ? 1 : 0];
    var counts = isEn()
      ? state.highlights.length + ' highlights • ' + state.strokes.length + ' pen strokes (saved on this device)'
      : state.highlights.length + ' هایلایت • ' + state.strokes.length + ' قلم (روی همین دستگاه ذخیره می‌شود)';
    statusEl.textContent = (extra ? extra + ' — ' : '') + hint + ' ' + counts;
    undoBtn.disabled = !state.history.length;
  }

  /* -------------------------------------------------------- persistence */
  function currentModId() {
    if (document.body.classList.contains('on-home')) return null;
    var m = String(location.hash || '').match(/^#?(mod\d+)/i);
    return m ? 'mod' + parseInt(m[1].replace(/\D/g, ''), 10) : null;
  }
  function loadStore(modId) {
    state.modId = modId;
    state.highlights = []; state.strokes = []; state.history = [];
    if (!modId) return;
    try {
      var raw = JSON.parse(localStorage.getItem(LS_PREFIX + modId) || 'null');
      if (raw && Array.isArray(raw.highlights)) state.highlights = raw.highlights;
      if (raw && Array.isArray(raw.strokes)) state.strokes = raw.strokes;
    } catch (e) { /* corrupted entry: start clean rather than break reading */ }
  }
  var saveTimer = null;
  function saveStore(immediate) {
    if (!state.modId) return;
    var write = function () {
      saveTimer = null;
      try {
        localStorage.setItem(LS_PREFIX + state.modId, JSON.stringify({
          v: 2, highlights: state.highlights, strokes: state.strokes
        }));
      } catch (e) {
        updateStatus(isEn() ? 'Storage is full; annotations could not be saved'
                            : 'حافظهٔ مرورگر پر است؛ حاشیه‌ها ذخیره نشد');
      }
    };
    if (immediate) { clearTimeout(saveTimer); write(); }
    else { clearTimeout(saveTimer); saveTimer = setTimeout(write, 250); }
  }
  function saveSettings() {
    try {
      localStorage.setItem(LS_PREFIX + 'settings', JSON.stringify({
        color: state.color, width: state.width,
        tool: state.tool, open: state.open
      }));
    } catch (e) { /* optional */ }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') saveStore(true);
  });
  window.addEventListener('beforeunload', function () { saveStore(true); });

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* ------------------------------------------------------- text anchors */
  /* Index of the chapter's prose text nodes (both languages are in the DOM;
     the hidden one is counted consistently, so offsets are stable across
     FA/EN/bilingual switches). */
  function buildTextIndex() {
    var nodes = [], starts = [], text = '', map = new Map();
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        if (!p || p.closest(EXCLUDE_SEL)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n;
    while ((n = walker.nextNode())) {
      starts.push(text.length);
      nodes.push(n);
      map.set(n, text.length);
      text += n.nodeValue;
    }
    return { nodes: nodes, starts: starts, text: text, map: map };
  }
  /* Cached index for pen anchoring; invalidated whenever the chapter DOM
     is re-rendered (see markLayoutDirty / queueSync). */
  var penIndex = null;
  function getPenIndex() {
    if (!penIndex) penIndex = buildTextIndex();
    return penIndex;
  }
  function offsetOfPoint(index, container, offset) {
    var bp = document.createRange();
    try { bp.setStart(container, offset); } catch (e) { return -1; }
    bp.collapse(true);
    for (var i = 0; i < index.nodes.length; i++) {
      var node = index.nodes[i];
      if (node === container) return index.starts[i] + offset;
      /* comparePoint: 1 = the node start lies after the boundary point */
      if (bp.comparePoint(node, 0) === 1) return index.starts[i];
    }
    return index.text.length;
  }
  function rangeFromOffsets(index, start, end) {
    function locate(pos) {
      var lo = 0, hi = index.starts.length - 1, i = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (index.starts[mid] <= pos) { i = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (i < 0) {
        return index.nodes.length ? { node: index.nodes[0], offset: 0 } : null;
      }
      return { node: index.nodes[i],
               offset: Math.min(pos - index.starts[i], index.nodes[i].nodeValue.length) };
    }
    var a = locate(start), b = locate(end);
    if (!a || !b) return null;
    var range = document.createRange();
    try { range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset); }
    catch (e) { return null; }
    return range;
  }
  function sectionIdOf(node) {
    var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    var sec = el && el.closest ? el.closest(SECTION_SEL) : null;
    return (sec && root.contains(sec) && sec.id) ? sec.id : 'atlasMain';
  }

  function paintHighlights() {
    paintedRanges = [];
    if (!state.highlights.length) {
      if (supportsHighlightAPI) {
        Object.keys(COLORS).forEach(function (c) { CSS.highlights.delete('annot-' + c); });
      } else unwrapMarks();
      return;
    }
    if (!supportsHighlightAPI) unwrapMarks();
    var index = buildTextIndex();
    if (!index.nodes.length) return;
    var byColor = {};
    state.highlights.forEach(function (hl) {
      var start = hl.start, end = hl.end;
      if (index.text.slice(start, end) !== hl.quote) {
        /* Chapter text shifted since saving: re-find by quote, preferring
           the occurrence nearest the stored offset. */
        var best = -1, from = 0, at;
        while ((at = index.text.indexOf(hl.quote, from)) !== -1) {
          if (best === -1 || Math.abs(at - start) < Math.abs(best - start)) best = at;
          from = at + 1;
        }
        if (best === -1) return; /* text is gone; keep the record, skip paint */
        start = best; end = best + hl.quote.length;
        hl.start = start; hl.end = end;
      }
      var range = rangeFromOffsets(index, start, end);
      if (!range) return;
      paintedRanges.push({ hl: hl, range: range });
      (byColor[hl.color] = byColor[hl.color] || []).push(range);
    });
    if (supportsHighlightAPI) {
      Object.keys(COLORS).forEach(function (c) {
        if (byColor[c] && byColor[c].length) {
          var h = new Highlight();
          byColor[c].forEach(function (r) { h.add(r); });
          CSS.highlights.set('annot-' + c, h);
        } else CSS.highlights.delete('annot-' + c);
      });
    } else {
      /* Fallback: wrap in <mark>, last highlight first so earlier offsets
         stay valid; overlapping/cross-element ranges are skipped. */
      paintedRanges.slice().sort(function (a, b) { return b.hl.start - a.hl.start; })
        .forEach(function (pr) {
          var mark = document.createElement('mark');
          mark.className = 'annot-mark';
          mark.dataset.annotColor = pr.hl.color;
          mark.dataset.annotId = pr.hl.id;
          try {
            pr.range.surroundContents(mark);
            var r = document.createRange();
            r.selectNodeContents(mark);
            pr.range = r;
          } catch (e) { /* overlap across elements: not paintable here */ }
        });
    }
  }
  function unwrapMarks() {
    root.querySelectorAll('.annot-mark').forEach(function (mark) {
      var p = mark.parentNode;
      if (!p) return;
      p.replaceChild(document.createTextNode(mark.textContent), mark);
      p.normalize();
    });
  }

  function applyHighlightFromSelection() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return false;
    var index = buildTextIndex();
    var start = offsetOfPoint(index, range.startContainer, range.startOffset);
    var end = offsetOfPoint(index, range.endContainer, range.endOffset);
    if (start < 0 || end <= start) return false;
    var quote = index.text.slice(start, end);
    var lead = quote.length - quote.replace(/^\s+/, '').length;
    var trail = quote.length - quote.replace(/\s+$/, '').length;
    start += lead; end -= trail; quote = index.text.slice(start, end);
    if (!quote.trim()) return false;
    var dupe = state.highlights.some(function (h) {
      return h.start === start && h.end === end && h.color === state.color;
    });
    sel.removeAllRanges();
    chip.hidden = true;
    if (dupe) { updateStatus(); return true; }
    var hl = {
      id: uid(), sec: sectionIdOf(range.startContainer),
      start: start, end: end, quote: quote, color: state.color, ts: Date.now()
    };
    state.highlights.push(hl);
    state.history.push({ kind: 'add-highlight', id: hl.id });
    saveStore();
    paintHighlights();
    updateStatus();
    return true;
  }

  /* ------------------------------------------------------------- pen */
  /* Stroke model v2 — every point is anchored to the content under it:
       kind 't' (text):  nearest character (global text offset, the same
                         index highlights use) + dx/dy in em from that
                         character. Follows its word through re-wrapping
                         at any zoom / font size / column width.
       kind 'b' (block): nearest block element + dx in em from its
                         inline-start edge, dy in em from its top. For
                         margin notes and gaps between blocks.
       kind 'm' (media): figure / image / table box + x/y as a fraction
                         of that box (boxes scale with the column, not
                         with the font).
     Anchor identity = section id + child-index path to the element (+ a
     tag/class signature and ordinal as a re-render fallback), so it
     survives chapter re-renders. The language container path + the
     character's relative position inside it map a stroke to the
     counterpart FA/EN block when its own language is hidden.
     Point record: [dxEm, dyEm, xFrac, yFrac, anchorIndex].
     v1 points ([xFrac of column, yFrac of section]) are converted on
     load — see convertLegacyStroke. */
  var ANCHOR_SEL = '.content-block, .spread-header-row, .chapter-header, ' +
    'figure, .topic-figure, .gallery-item, .summary-card, .quiz-card-item, ' +
    '.callout, .blk-callout, .table-wrap, .atlas-table-wrap, li, tr, td, th, ' +
    'h2, h3, h4, p, img';
  var layoutVersion = 0;
  var resolvedCache = null; // {version, scrollX, scrollY, byStroke:Map}

  function markLayoutDirty() {
    layoutVersion++;
    resolvedCache = null;
  }
  function round4(v) { return Math.round(v * 10000) / 10000; }
  function rootFontPx() {
    return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  }
  function fontPxOf(el) {
    return parseFloat(getComputedStyle(el).fontSize) || 16;
  }
  function sigOf(el) {
    var cls = (el.className && el.className.baseVal !== undefined)
      ? '' : String(el.className || '').split(/\s+/)[0];
    return el.tagName + (cls ? '.' + cls : '');
  }
  function pathOf(ancestor, el) {
    var path = [], cur = el;
    while (cur && cur !== ancestor) {
      var parent = cur.parentElement;
      if (!parent) return null;
      path.unshift(Array.prototype.indexOf.call(parent.children, cur));
      cur = parent;
    }
    return cur === ancestor ? path : null;
  }
  function elAtPath(ancestor, path) {
    var cur = ancestor;
    if (!cur || !Array.isArray(path)) return null;
    for (var i = 0; i < path.length; i++) {
      if (!cur.children || !cur.children[path[i]]) return null;
      cur = cur.children[path[i]];
    }
    return cur;
  }
  function langElOf(el) {
    var cur = el && el.nodeType === 1 ? el : (el && el.parentElement);
    while (cur && cur !== root) {
      if (cur.classList && cur.classList.contains('lang-fa')) return { el: cur, lang: 'fa' };
      if (cur.classList && cur.classList.contains('lang-en')) return { el: cur, lang: 'en' };
      cur = cur.parentElement;
    }
    return null;
  }
  function isShown(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function sectionElOf(secId) {
    var el = secId === 'atlasMain' ? root : document.getElementById(secId);
    return (el && root.contains(el)) ? el : null;
  }
  /* Section containing the point, else the vertically nearest section
     (strokes in the gap between sections still anchor somewhere sane). */
  function sectionAtPoint(clientX, clientY) {
    var secs = root.querySelectorAll(SECTION_SEL);
    var best = null, nearest = null;
    for (var i = 0; i < secs.length; i++) {
      var r = secs[i].getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (clientX >= r.left && clientX <= r.right &&
          clientY >= r.top && clientY <= r.bottom) {
        if (!best || r.height < best.rect.height) best = { el: secs[i], rect: r };
      }
      var dy = clientY < r.top ? r.top - clientY
        : (clientY > r.bottom ? clientY - r.bottom : 0);
      if (!nearest || dy < nearest.dy) nearest = { el: secs[i], rect: r, dy: dy };
    }
    return best || nearest || { el: root, rect: root.getBoundingClientRect() };
  }
  function anchorCandidates(secEl) {
    var els = secEl.querySelectorAll(ANCHOR_SEL), out = [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest('.editor-only-el, .empty-hint, .block-controls, .spread-controls')) continue;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue; /* hidden language etc. */
      out.push({ el: el, rect: r, sig: sigOf(el) });
    }
    return out;
  }
  function pickCandidate(cands, x, y) {
    /* Score = distance to the box + a size penalty, so a point in the
       margin beside a paragraph anchors to that paragraph rather than
       to the huge container that technically contains the point, and
       a point inside nested blocks anchors to the innermost one. */
    var best = null;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i], r = c.rect;
      var dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
      var dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      var score = Math.hypot(dx, dy) + Math.sqrt(r.width * r.height) / 18;
      if (!best || score < best.score) best = { c: c, score: score };
    }
    return best ? best.c : null;
  }
  function isMediaEl(el) {
    return el.tagName === 'IMG' || el.tagName === 'FIGURE' ||
      /(^|\s)(topic-figure|gallery-item|table-wrap|atlas-table-wrap)(\s|$)/.test(String(el.className || ''));
  }
  /* Global text span [start, end) covered by an element, in pen-index
     coordinates (excluded nodes such as formulas do not count). */
  function textSpanOf(el, index) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        if (!p || p.closest(EXCLUDE_SEL)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n, start = -1, end = -1;
    while ((n = walker.nextNode())) {
      var s = index.map.get(n);
      if (s === undefined) continue;
      if (start < 0) start = s;
      end = s + n.nodeValue.length;
    }
    return start < 0 ? null : { start: start, end: end };
  }
  function charRectAt(index, offset) {
    var range = rangeFromOffsets(index, offset, offset + 1);
    if (!range) return null;
    var rects = range.getClientRects();
    for (var i = 0; i < rects.length; i++) {
      if (rects[i].width || rects[i].height) return rects[i];
    }
    return null;
  }
  /* Nearest character to a viewport point. The canvas sits above the
     text, so it must not take part in hit-testing for this query.
     Several vertical samples are tried because a point just below a
     line (an underline) is geometrically as close to the NEXT line's
     characters as to the underlined word's; the line above the point
     wins ties, which is what an underline/circle means. */
  function caretCharAt(x, y) {
    var index = getPenIndex();
    var em = rootFontPx();
    var samples = [0, -0.6, 0.6, -1.15, 1.15];
    var seen = {}, best = null;
    canvas.style.pointerEvents = 'none';
    try {
      for (var s = 0; s < samples.length; s++) {
        var node = null, offset = 0, sy = y + samples[s] * em;
        if (document.caretPositionFromPoint) {
          var pos = document.caretPositionFromPoint(x, sy);
          if (pos) { node = pos.offsetNode; offset = pos.offset; }
        } else if (document.caretRangeFromPoint) {
          var range = document.caretRangeFromPoint(x, sy);
          if (range) { node = range.startContainer; offset = range.startOffset; }
        }
        if (!node || node.nodeType !== 3 || !root.contains(node)) continue;
        var parent = node.parentElement;
        if (!parent || parent.closest(EXCLUDE_SEL)) continue;
        var base = index.map.get(node);
        if (base === undefined) continue;
        offset = Math.max(0, Math.min(offset, Math.max(0, node.nodeValue.length - 1)));
        var global = base + offset;
        if (seen[global]) continue;
        seen[global] = true;
        var rect = charRectAt(index, global);
        if (!rect) continue;
        var font = fontPxOf(parent);
        var dxr = x < rect.left ? rect.left - x : (x > rect.right ? x - rect.right : 0);
        var dyr = y < rect.top ? rect.top - y : (y > rect.bottom ? y - rect.bottom : 0);
        var score = Math.hypot(dxr, dyr) +
          (rect.top > y ? font * 0.45 : 0) +   /* char below point: likely next line */
          (rect.bottom < y ? font * 0.08 : 0); /* char above point: underlined line */
        if (!best || score < best.score) {
          best = { node: node, offset: global, rect: rect, font: font, score: score };
        }
      }
    } catch (e) { /* fall through to block anchoring */ }
    canvas.style.pointerEvents = '';
    return best;
  }

  /* Nearest character by geometry, for points outside the viewport
     (v1 migration) where caretRangeFromPoint cannot be used. Line
     rects per text node are cached on the conversion context. */
  function geoCharAt(ctx, anchorEl, x, y) {
    var index = getPenIndex();
    if (!ctx.geoCache || ctx.geoScrollX !== window.scrollX ||
        ctx.geoScrollY !== window.scrollY) {
      ctx.geoCache = new Map();
      ctx.geoScrollX = window.scrollX;
      ctx.geoScrollY = window.scrollY;
    }
    var entries = ctx.geoCache.get(anchorEl);
    if (!entries) {
      entries = [];
      var walker = document.createTreeWalker(anchorEl, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          var p = node.parentElement;
          if (!p || p.closest(EXCLUDE_SEL)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var n;
      while ((n = walker.nextNode())) {
        var base = index.map.get(n);
        if (base === undefined) continue;
        var range = document.createRange();
        range.selectNodeContents(n);
        var rects = [];
        var list = range.getClientRects();
        for (var i = 0; i < list.length; i++) {
          if (list[i].width || list[i].height) rects.push(list[i]);
        }
        if (rects.length) entries.push({ node: n, base: base, rects: rects });
      }
      ctx.geoCache.set(anchorEl, entries);
    }
    var best = null;
    entries.forEach(function (entry) {
      entry.rects.forEach(function (r) {
        var dxr = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
        var dyr = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
        var score = Math.hypot(dxr, dyr) + (r.top > y ? 7 : 0) + (r.bottom < y ? 1.3 : 0);
        if (!best || score < best.score) best = { entry: entry, score: score };
      });
    });
    if (!best) return null;
    var node = best.entry.node, base = best.entry.base, len = node.nodeValue.length;
    var font = fontPxOf(node.parentElement);
    var bestChar = null;
    function probe(off) {
      var rect = charRectAt(index, base + off);
      if (!rect) return;
      var dxr = x < rect.left ? rect.left - x : (x > rect.right ? x - rect.right : 0);
      var dyr = y < rect.top ? rect.top - y : (y > rect.bottom ? y - rect.bottom : 0);
      var score = Math.hypot(dxr, dyr) +
        (rect.top > y ? font * 0.45 : 0) + (rect.bottom < y ? font * 0.08 : 0);
      if (!bestChar || score < bestChar.score) {
        bestChar = { node: node, offset: base + off, rect: rect, font: font, score: score };
      }
    }
    var step = len > 600 ? 4 : 1, approx = 0;
    for (var off = 0; off < len; off += step) {
      var before = bestChar && bestChar.score;
      probe(off);
      if (bestChar && bestChar.score !== before) approx = off;
    }
    if (step > 1) {
      for (var o2 = Math.max(0, approx - step); o2 < Math.min(len, approx + step + 1); o2++) probe(o2);
    }
    return bestChar;
  }

  /* Build (or reuse) the anchor descriptor for one drawn point and
     return the stored point record. `ctx` caches the section's
     candidate list + scroll position for the duration of a stroke. */
  function anchorPoint(ctx, x, y, allowChar) {
    var secEl = ctx.secEl;
    /* Candidate rects were captured at stroke start; a scroll since
       then shifts them all by the same delta. */
    var adjX = x + (window.scrollX - ctx.scrollX);
    var adjY = y + (window.scrollY - ctx.scrollY);
    var cand = pickCandidate(ctx.cands, adjX, adjY);
    var anchorEl = cand ? cand.el : secEl;
    var anchorRect = cand
      ? { left: cand.rect.left - (window.scrollX - ctx.scrollX),
          right: cand.rect.right - (window.scrollX - ctx.scrollX),
          top: cand.rect.top - (window.scrollY - ctx.scrollY),
          bottom: cand.rect.bottom - (window.scrollY - ctx.scrollY),
          width: cand.rect.width, height: cand.rect.height }
      : secEl.getBoundingClientRect();
    var kind = isMediaEl(anchorEl) ? 'm' : 'b';
    var ch = null;
    if (allowChar && kind !== 'm') {
      ch = allowChar === 'geo' ? geoCharAt(ctx, anchorEl, x, y)
        : (caretCharAt(x, y) || geoCharAt(ctx, anchorEl, x, y));
      if (ch) {
        var dxr = x < ch.rect.left ? ch.rect.left - x
          : (x > ch.rect.right ? x - ch.rect.right : 0);
        var dyr = y < ch.rect.top ? ch.rect.top - y
          : (y > ch.rect.bottom ? y - ch.rect.bottom : 0);
        /* Only anchor to a character the point is actually near
           (underline / circle / arrow tip); far margin notes keep
           block anchoring so they do not chase a distant word. */
        if (Math.hypot(dxr, dyr) > Math.max(44, ch.font * 2.4)) ch = null;
      }
      if (ch) kind = 't';
    }
    var langInfo = langElOf(ch ? ch.node : anchorEl);
    /* Dedupe by anchor element AND character: xf/yf are relative to
       the anchor element, so reusing a descriptor created against a
       different element would corrupt them. */
    var key = (secEl.id || 'atlasMain') + '|' + kind + '|' +
      (pathOf(secEl, anchorEl) || []).join('.') + '|' +
      (ch ? 'c' + ch.offset : '');
    var ai = ctx.anchorMap.get(key);
    if (ai === undefined) {
      var ordinal = 0;
      ctx.cands.forEach(function (c) {
        if (c.sig === sigOf(anchorEl) && c.el !== anchorEl &&
            (c.el.compareDocumentPosition(anchorEl) & Node.DOCUMENT_POSITION_FOLLOWING)) ordinal++;
      });
      var desc = {
        s: secEl.id || 'atlasMain',
        p: pathOf(secEl, anchorEl) || [],
        k: kind,
        l: langInfo ? langInfo.lang : '',
        g: sigOf(anchorEl),
        o: ordinal,
        ah: Math.round((anchorRect.height / fontPxOf(anchorEl)) * 10) / 10
      };
      if (langInfo) desc.lp = pathOf(secEl, langInfo.el) || [];
      if (ch) {
        desc.c = ch.offset;
        var spanEl = langInfo ? langInfo.el : anchorEl;
        var span = textSpanOf(spanEl, getPenIndex());
        desc.f = span && span.end > span.start
          ? round4(Math.max(0, Math.min(1, (ch.offset - span.start) / (span.end - span.start))))
          : 0;
      }
      ai = ctx.stroke.anchors.length;
      ctx.stroke.anchors.push(desc);
      ctx.anchorMap.set(key, ai);
    }
    var font = ch ? ch.font : fontPxOf(anchorEl);
    var dir = getComputedStyle(anchorEl).direction;
    var dx, dy;
    if (kind === 't') {
      dx = (x - (ch.rect.left + ch.rect.right) / 2) / font;
      dy = (y - ch.rect.top) / font;
    } else if (kind === 'm') {
      dx = (x - anchorRect.left) / font;
      dy = (y - anchorRect.top) / font;
    } else {
      dx = (dir === 'rtl' ? anchorRect.right - x : x - anchorRect.left) / font;
      dy = (y - anchorRect.top) / font;
    }
    return [
      round4(dx), round4(dy),
      round4((x - anchorRect.left) / Math.max(1, anchorRect.width)),
      round4((y - anchorRect.top) / Math.max(1, anchorRect.height)),
      ai,
      /* dy from anchor top in em: lets block-mode points that lie
         outside their anchor (margin/gap) keep an em offset beyond
         the block edge instead of a fraction of its height. */
      round4((y - anchorRect.top) / fontPxOf(anchorEl))
    ];
  }
  function newStrokeContext(stroke, secEl) {
    return {
      stroke: stroke, secEl: secEl,
      cands: anchorCandidates(secEl),
      anchorMap: new Map(),
      scrollX: window.scrollX, scrollY: window.scrollY
    };
  }

  /* Counterpart language element for a hidden anchor: the adjacent
     sibling block in the other language (FA/EN blocks sit side by
     side), or the opposite-language descendant of a bilingual anchor. */
  function counterpartLangEl(secEl, desc) {
    if (!desc.l) return null;
    var opp = desc.l === 'fa' ? 'en' : 'fa';
    var langEl = desc.lp ? elAtPath(secEl, desc.lp) : null;
    if (langEl && langEl.parentElement) {
      var sibs = langEl.parentElement.children;
      var at = Array.prototype.indexOf.call(sibs, langEl);
      for (var d = 1; d < sibs.length; d++) {
        var cand = [sibs[at + d], sibs[at - d]];
        for (var i = 0; i < 2; i++) {
          var s = cand[i];
          if (s && s.classList && s.classList.contains('lang-' + opp) && isShown(s)) return s;
        }
      }
    }
    var anchorEl = elAtPath(secEl, desc.p);
    if (anchorEl) {
      var inner = anchorEl.querySelector('.lang-' + opp);
      if (inner && isShown(inner)) return inner;
    }
    var inSec = secEl.querySelector('.lang-' + opp);
    return (inSec && isShown(inSec)) ? inSec : null;
  }
  function resolveAnchorEl(secEl, desc, cands) {
    var el = elAtPath(secEl, desc.p);
    if (el && sigOf(el) === desc.g) return el;
    /* Re-render shifted the path: fall back to the same-signature
       element at the recorded ordinal. */
    var same = cands.filter(function (c) { return c.sig === desc.g; });
    if (same.length) return same[Math.min(desc.o || 0, same.length - 1)].el;
    return el || secEl;
  }
  /* Current rect of an anchor descriptor's character, mapping to the
     counterpart language block when its own language is hidden. */
  function charRectForDesc(desc) {
    var secEl = sectionElOf(desc.s);
    if (!secEl || desc.c === undefined) return null;
    var index = getPenIndex();
    var rect = charRectAt(index, desc.c);
    if (rect) return rect;
    var counter = counterpartLangEl(secEl, desc);
    var span = counter && textSpanOf(counter, index);
    if (!span || span.end <= span.start) return null;
    var off = Math.min(span.end - 1,
      span.start + Math.round((desc.f || 0) * (span.end - span.start)));
    return charRectAt(index, off);
  }
  /* Resolve one stored point to current client coordinates, or null
     when its content is not present/shown in the current language. */
  function resolvePoint(desc, pt, cache, mode) {
    var secEl = sectionElOf(desc.s);
    if (!secEl) return null;
    var cacheKey = desc.s + '|' + desc.p.join('.') + '|' + desc.k + '|' +
      (mode || '') + '|' + (desc.c === undefined ? '' : desc.c);
    if (cache.has(cacheKey)) {
      var hit = cache.get(cacheKey);
      return hit ? hit(pt) : null;
    }
    var cands = cache.candsBySec[desc.s] ||
      (cache.candsBySec[desc.s] = anchorCandidates(secEl));
    var el = resolveAnchorEl(secEl, desc, cands);
    var index = getPenIndex();
    var solver = null;

    if (mode === 't' && desc.k === 't' && desc.c !== undefined) {
      var rect = charRectForDesc(desc);
      if (rect) {
        var font = fontPxOf(el);
        solver = function (p) {
          return [(rect.left + rect.right) / 2 + p[0] * font, rect.top + p[1] * font];
        };
      }
    }
    if (!solver) {
      var target = el, crossLang = false;
      if (!isShown(target)) {
        var counter2 = counterpartLangEl(secEl, desc);
        if (!counter2) { cache.set(cacheKey, null); return null; }
        /* Descend the same relative path inside the counterpart block
           when the anchor lived inside its language container. */
        target = counter2;
        crossLang = true;
        var langEl = desc.lp ? elAtPath(secEl, desc.lp) : null;
        if (langEl && langEl !== el) {
          var rel = pathOf(langEl, el);
          var descended = rel && elAtPath(counter2, rel);
          if (descended && sigOf(descended) === desc.g && isShown(descended)) {
            target = descended;
          }
        }
      }
      var trect = target.getBoundingClientRect();
      var tfont = fontPxOf(target);
      if (desc.k === 'm') {
        solver = function (p) {
          var xf = crossLang && desc.l ? 1 - p[2] : p[2];
          return [trect.left + xf * trect.width, trect.top + p[3] * trect.height];
        };
      } else {
        /* Block mode: relative position inside the anchor block.
           x as a fraction of block width (column width does not change
           with the font control, so margin notes stay put; it does
           change with zoom/resize, and the fraction follows), y as a
           fraction of block height (blocks grow with the font).
           Cross-language mirrors x. */
        solver = function (p) {
          var xf = crossLang && desc.l ? 1 - p[2] : p[2];
          var y;
          if (p[5] !== undefined && (p[3] < -0.02 || p[3] > 1.02)) {
            var beyond = p[3] > 1 ? p[5] - (desc.ah || 0) : p[5];
            y = (p[3] > 1 ? trect.bottom : trect.top) + beyond * tfont;
          } else {
            y = trect.top + p[3] * trect.height;
          }
          return [trect.left + xf * trect.width, y];
        };
      }
    }
    cache.set(cacheKey, solver);
    return solver(pt);
  }
  /* Tight text strokes (underline, circle around a word, scribble over
     a line: every point char-anchored, at most ~3.4em tall) follow
     their characters through re-wrapping. Taller/freeform strokes
     (margin notes, brackets, arrows, circling a whole paragraph)
     would scatter if each point chased its nearest character, so
     they resolve in block mode and keep their shape relative to the
     blocks they were drawn over. */
  function computeStrokeMode(stroke) {
    if (!stroke.anchors || !stroke.anchors.length) return 'b';
    var allChar = stroke.anchors.every(function (a) { return a.k === 't'; });
    if (!allChar) {
      /* Narrow freeform (margin line, bracket): anisotropic rigid —
         x in px from the block edge, y font-scaled from a character. */
      if (stroke.roPx && stroke.bb && stroke.bb[0] <= 7) return 'a';
      return 'b';
    }
    if (stroke.bb) {
      if (stroke.bb[1] > 3.4) {
        return (stroke.roPx && stroke.bb[0] <= 7) ? 'a' : 'b';
      }
      /* Small tight stroke (circle/underline of a word): rigid around
         one primary character, so arcs that sampled neighbouring
         lines do not scatter when those lines re-wrap. Wide tight
         strokes (long underline) follow their characters instead. */
      return (stroke.ro && stroke.bb[0] <= 16) ? 'r' : 't';
    }
    var minY = Infinity, maxY = -Infinity;
    stroke.pts.forEach(function (p) {
      minY = Math.min(minY, p[3]); maxY = Math.max(maxY, p[3]);
    });
    return (maxY - minY) <= 0.35 ? 't' : 'b';
  }
  function finalizeStroke(stroke, clientPts) {
    if (!clientPts.length) return;
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    var sumX = 0, sumY = 0;
    clientPts.forEach(function (p) {
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
      sumX += p[0]; sumY += p[1];
    });
    var rootFont = rootFontPx();
    stroke.bb = [round4((maxX - minX) / rootFont),
                 round4((maxY - minY) / rootFont)];
    /* Primary anchor = median character anchor. A circle's arcs sample
       the lines above/below the word as well as the word itself; the
       median character is on the word, so the rigid shape follows it. */
    var charAnchors = [];
    stroke.anchors.forEach(function (desc, i) {
      if (desc.k === 't' && desc.c !== undefined) charAnchors.push(i);
    });
    charAnchors.sort(function (a, b) {
      return stroke.anchors[a].c - stroke.anchors[b].c;
    });
    if (charAnchors.length) {
      var pa = charAnchors[charAnchors.length >> 1];
      var prect = charRectForDesc(stroke.anchors[pa]);
      if (prect) {
        var pcx = (prect.left + prect.right) / 2;
        stroke.pa = pa;
        stroke.ro = clientPts.map(function (p) {
          return [round4((p[0] - pcx) / rootFont),
                  round4((p[1] - prect.top) / rootFont)];
        });
      }
    }
    /* Anisotropic rigid data: x offset in px from the primary block's
       left edge, y offset in px from the primary character's top,
       plus the draw-time column width / root font for rescaling. */
    if (charAnchors.length) {
      var pbDesc = stroke.anchors[stroke.pts[clientPts.length >> 1][4] || 0];
      var pbSec = pbDesc && sectionElOf(pbDesc.s);
      var pbEl = pbSec && resolveAnchorEl(pbSec, pbDesc, anchorCandidates(pbSec));
      var paRect = charRectForDesc(stroke.anchors[stroke.pa]);
      if (pbEl && paRect) {
        var pbRect = pbEl.getBoundingClientRect();
        stroke.pb = stroke.anchors.indexOf(pbDesc);
        stroke.roPx = clientPts.map(function (p) {
          return [round4(p[0] - pbRect.left), round4(p[1] - paRect.top)];
        });
        stroke.drawW = Math.round(root.getBoundingClientRect().width);
        stroke.drawFont = rootFont;
      }
    }
    stroke.mode = computeStrokeMode(stroke);
  }
  function resolveStrokePoints(stroke, cache) {
    if (!stroke.anchors || !stroke.anchors.length) {
      /* Not yet converted v1 stroke: old column/section fractions. */
      var secEl0 = sectionElOf(stroke.sec);
      if (!secEl0 || !Array.isArray(stroke.pts)) return [];
      var mainRect = root.getBoundingClientRect();
      var secRect = secEl0.getBoundingClientRect();
      return stroke.pts.map(function (p) {
        return [mainRect.left + p[0] * mainRect.width,
                secRect.top + p[1] * secRect.height];
      });
    }
    /* Cull whole strokes whose section is far off-screen: resolving
       character rects for the entire chapter on every scroll frame
       would be wasteful, and nothing there can be seen or erased. */
    var secEl = sectionElOf(stroke.sec);
    if (secEl && secEl !== root) {
      var r = secEl.getBoundingClientRect();
      if (r.bottom < -800 || r.top > window.innerHeight + 800) return [];
    }
    var mode = stroke.mode || computeStrokeMode(stroke);
    if (mode === 'a' && stroke.roPx && stroke.pb !== undefined &&
        stroke.anchors[stroke.pb] && stroke.anchors[stroke.pa]) {
      var pbDesc2 = stroke.anchors[stroke.pb];
      var pbSec2 = sectionElOf(pbDesc2.s);
      var pbEl2 = pbSec2 && resolveAnchorEl(pbSec2, pbDesc2, anchorCandidates(pbSec2));
      var paRect2 = charRectForDesc(stroke.anchors[stroke.pa]);
      if (pbEl2 && isShown(pbEl2) && paRect2) {
        var pbLeft = pbEl2.getBoundingClientRect().left;
        var xScale = stroke.drawW
          ? root.getBoundingClientRect().width / stroke.drawW : 1;
        var yScale = stroke.drawFont ? rootFontPx() / stroke.drawFont : 1;
        return stroke.roPx.map(function (o) {
          return [pbLeft + o[0] * xScale, paRect2.top + o[1] * yScale];
        });
      }
      /* fall through to per-point block resolution */
    }
    if (mode === 'r' && stroke.ro && stroke.pa !== undefined &&
        stroke.anchors[stroke.pa]) {
      var prect = charRectForDesc(stroke.anchors[stroke.pa]);
      if (!prect) return [];
      var pcx = (prect.left + prect.right) / 2, ptop = prect.top;
      var rfont = rootFontPx();
      return stroke.ro.map(function (o) {
        return [pcx + o[0] * rfont, ptop + o[1] * rfont];
      });
    }
    var pts = [];
    for (var i = 0; i < stroke.pts.length; i++) {
      var pt = stroke.pts[i];
      var desc = stroke.anchors[pt[4] || 0];
      if (!desc) continue;
      var xy = resolvePoint(desc, pt, cache, mode);
      if (xy) pts.push(xy);
    }
    return pts;
  }
  function newResolveCache() {
    var cache = new Map();
    cache.candsBySec = {};
    return cache;
  }
  /* Screen points for every stroke, cached across pure scrolls (the
     whole layer just translates) and recomputed after any layout
     change — zoom, font scale, resize, rotation, language switch. */
  function allStrokeScreenPoints() {
    if (resolvedCache && resolvedCache.version === layoutVersion &&
        !state.drawing) {
      var dx = window.scrollX - resolvedCache.scrollX;
      var dy = window.scrollY - resolvedCache.scrollY;
      if (!dx && !dy) return resolvedCache.byStroke;
      var shifted = new Map();
      resolvedCache.byStroke.forEach(function (pts, id) {
        shifted.set(id, pts.map(function (p) { return [p[0] - dx, p[1] - dy]; }));
      });
      resolvedCache = { version: layoutVersion, scrollX: window.scrollX,
                        scrollY: window.scrollY, byStroke: shifted };
      return shifted;
    }
    var cache = newResolveCache();
    var byStroke = new Map();
    state.strokes.forEach(function (stroke) {
      byStroke.set(stroke.id, resolveStrokePoints(stroke, cache));
    });
    if (!state.drawing) {
      resolvedCache = { version: layoutVersion, scrollX: window.scrollX,
                        scrollY: window.scrollY, byStroke: byStroke };
    }
    return byStroke;
  }

  /* Convert a saved v1 stroke (column/section fractions) to v2 in
     place, preserving its position at the current layout exactly:
     each old point is re-anchored to the block/media box under it.
     Returns false when its section is not rendered yet (retried on
     the next chapter sync). */
  function convertLegacyStroke(stroke) {
    if (stroke.v === 2 && stroke.anchors) return true;
    var secEl = sectionElOf(stroke.sec);
    if (!secEl || !Array.isArray(stroke.pts) || !stroke.pts.length) return false;
    var mainRect = root.getBoundingClientRect();
    var secRect = secEl.getBoundingClientRect();
    if (!mainRect.width || !secRect.height) return false;
    var fresh = { anchors: [] };
    var ctxBySec = {};
    var clientPts = [];
    var pts = stroke.pts.map(function (p) {
      var x = mainRect.left + p[0] * mainRect.width;
      var y = secRect.top + p[1] * secRect.height;
      clientPts.push([x, y]);
      /* Whole-column legacy strokes anchor into the section actually
         under each point, not the entire reading column. */
      var pointSec = secEl === root ? sectionAtPoint(x, y).el : secEl;
      var key = pointSec.id || 'atlasMain';
      if (!ctxBySec[key]) ctxBySec[key] = newStrokeContext(fresh, pointSec);
      return anchorPoint(ctxBySec[key], x, y, 'geo');
    });
    if (secEl === root && fresh.anchors.length) stroke.sec = fresh.anchors[0].s;
    stroke.anchors = fresh.anchors;
    stroke.pts = pts;
    stroke.v = 2;
    finalizeStroke(stroke, clientPts);
    if (!stroke.wEm) stroke.wEm = round4((stroke.width || 3) / rootFontPx());
    return true;
  }
  /* Conversion reads the current layout, so it must wait until that
     layout has settled (webfonts + images): converting against a
     half-loaded chapter would anchor strokes to the wrong line
     permanently. Until then v1 strokes draw with their old fraction
     model (resolveStrokePoints fallback). */
  var fontsSettled = !(document.fonts && document.fonts.ready);
  if (!fontsSettled) {
    document.fonts.ready.then(function () {
      fontsSettled = true;
      convertLegacyStrokes();
      markLayoutDirty(); queueRedraw();
    });
  }
  window.addEventListener('load', function () {
    convertLegacyStrokes();
    markLayoutDirty(); queueRedraw();
  });
  var convertGate = { sig: null, stableSince: 0, firstTry: 0, timer: null };
  function layoutSignature() {
    var sig = Math.round(root.getBoundingClientRect().height) + 'x' +
      Math.round(root.getBoundingClientRect().width);
    root.querySelectorAll(SECTION_SEL).forEach(function (sec) {
      sig += ',' + Math.round(sec.getBoundingClientRect().height);
    });
    return sig;
  }
  function convertLegacyStrokes() {
    var hasLegacy = state.strokes.some(function (s) {
      return !(s.v === 2 && s.anchors);
    });
    if (!hasLegacy) return false;
    if (!fontsSettled || document.readyState !== 'complete') return true;
    /* Wait for a stable layout: section heights still move while
       MathJax typesets and figure images load, and converting
       against a transient height anchors the stroke to the wrong
       line permanently. Force after 8s so it cannot stall forever. */
    var now = performance.now();
    if (!convertGate.firstTry) convertGate.firstTry = now;
    var sig = layoutSignature();
    if (sig !== convertGate.sig) {
      convertGate.sig = sig;
      convertGate.stableSince = now;
    }
    if (now - convertGate.stableSince < 700 && now - convertGate.firstTry < 8000) {
      clearTimeout(convertGate.timer);
      convertGate.timer = setTimeout(function () {
        convertLegacyStrokes(); queueRedraw();
      }, 750);
      return true;
    }
    convertGate.firstTry = 0;
    var changed = false, pending = false;
    state.strokes.forEach(function (stroke) {
      if (stroke.v === 2 && stroke.anchors) return;
      if (convertLegacyStroke(stroke)) changed = true;
      else pending = true;
    });
    if (changed) { markLayoutDirty(); saveStore(true); }
    return pending;
  }

  var redrawQueued = false;
  function queueRedraw() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(function () { redrawQueued = false; drawStrokes(); });
  }
  function drawStrokes() {
    var dpr = canvasLayout.dpr || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!state.strokes.length && !state.eraserPos) return;
    /* Draw in client coordinates: the fixed canvas may sit offset from
       the visual viewport origin while pinch-zoomed/panned, and
       getBoundingClientRect / pointer coordinates are visual-viewport
       based, so translate by the canvas's own rect. */
    var cr = canvas.getBoundingClientRect();
    ctx.setTransform(dpr, 0, 0, dpr, -cr.left * dpr, -cr.top * dpr);
    var byStroke = allStrokeScreenPoints();
    var rootFont = rootFontPx();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    state.strokes.forEach(function (stroke) {
      var pts = byStroke.get(stroke.id) || [];
      if (!pts.length) return;
      var minY = Infinity, maxY = -Infinity;
      pts.forEach(function (p) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
      if (maxY < -40 || minY > window.innerHeight + 40) return; /* off-screen */
      ctx.strokeStyle = COLORS[stroke.color] ? COLORS[stroke.color].pen
        : (/^#[0-9a-f]{6}$/i.test(stroke.color || '') ? stroke.color : COLORS.yellow.pen);
      ctx.fillStyle = ctx.strokeStyle;
      /* Width in em of the root font: grows with the font-size control,
         stays put under plain resize, and browser zoom scales the
         whole canvas with the page. */
      ctx.lineWidth = stroke.wEm
        ? Math.min(16, Math.max(1, stroke.wEm * rootFont))
        : (stroke.width || 3);
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0][0], pts[0][1], ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length - 1; i++) {
        var mx = (pts[i][0] + pts[i + 1][0]) / 2;
        var my = (pts[i][1] + pts[i + 1][1]) / 2;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
      ctx.stroke();
    });
    if (state.eraserPos && state.tool === 'eraser') {
      ctx.beginPath();
      ctx.arc(state.eraserPos[0], state.eraserPos[1], 14, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(185, 28, 28, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  /* Size the backing store from the LAYOUT viewport (clientWidth/Height,
     i.e. the canvas's own CSS size — innerWidth includes the classic
     scrollbar and would compress every stroke horizontally). Pinch
     zoom changes neither layout size nor dpr, so this no-ops then and
     the compositor scales canvas + content together, keeping strokes
     glued; browser zoom changes both and re-sizes + redraws. */
  var canvasLayout = { w: 0, h: 0, dpr: 1 };
  function resizeCanvas() {
    var w = document.documentElement.clientWidth || window.innerWidth;
    var h = document.documentElement.clientHeight || window.innerHeight;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === canvasLayout.w && h === canvasLayout.h && dpr === canvasLayout.dpr) {
      queueRedraw();
      return;
    }
    canvasLayout = { w: w, h: h, dpr: dpr };
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    markLayoutDirty();
    queueRedraw();
  }

  function distToSegment(px, py, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len2 = dx * dx + dy * dy;
    var t = len2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    var cx = a[0] + t * dx, cy = a[1] + t * dy;
    return Math.hypot(px - cx, py - cy);
  }
  function eraseAt(clientX, clientY) {
    var byStroke = allStrokeScreenPoints();
    var removedStrokes = [], removedHighlights = [];
    state.strokes = state.strokes.filter(function (stroke) {
      var pts = byStroke.get(stroke.id) || [];
      var hit = pts.length === 1
        ? Math.hypot(clientX - pts[0][0], clientY - pts[0][1]) <= 14
        : pts.some(function (p, i) {
            return i > 0 && distToSegment(clientX, clientY, pts[i - 1], p) <= 14;
          });
      if (hit) removedStrokes.push(stroke);
      return !hit;
    });
    paintedRanges.forEach(function (pr) {
      var rects = pr.range.getClientRects();
      for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (clientX >= r.left - 3 && clientX <= r.right + 3 &&
            clientY >= r.top - 3 && clientY <= r.bottom + 3) {
          removedHighlights.push(pr.hl);
          break;
        }
      }
    });
    if (removedHighlights.length) {
      var ids = {};
      removedHighlights.forEach(function (h) { ids[h.id] = true; });
      state.highlights = state.highlights.filter(function (h) { return !ids[h.id]; });
      paintHighlights();
    }
    if (removedStrokes.length || removedHighlights.length) {
      if (state.erasing) {
        state.erasing.strokes.push.apply(state.erasing.strokes, removedStrokes);
        state.erasing.highlights.push.apply(state.erasing.highlights, removedHighlights);
      }
      markLayoutDirty();
      saveStore();
      updateStatus();
    }
    queueRedraw();
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (state.tool !== 'pen' && state.tool !== 'eraser') return;
    var mainRect = root.getBoundingClientRect();
    if (e.clientX < mainRect.left || e.clientX > mainRect.right) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    if (state.tool === 'eraser') {
      state.erasing = { strokes: [], highlights: [] };
      state.eraserPos = [e.clientX, e.clientY];
      eraseAt(e.clientX, e.clientY);
      return;
    }
    var found = sectionAtPoint(e.clientX, e.clientY);
    var stroke = {
      id: uid(), sec: found.el.id || 'atlasMain', color: state.color,
      width: state.width, wEm: round4(state.width / rootFontPx()),
      v: 2, anchors: [], pts: [], ts: Date.now()
    };
    var ctx2 = newStrokeContext(stroke, found.el);
    stroke.pts.push(anchorPoint(ctx2, e.clientX, e.clientY, true));
    state.strokes.push(stroke);
    /* Live-drawing metadata stays off the stroke object so the stored
       record is always plain JSON. */
    state.drawing = { stroke: stroke, ctx: ctx2, last: [e.clientX, e.clientY],
      clientPts: [[e.clientX, e.clientY]] };
    markLayoutDirty();
    queueRedraw();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (state.tool === 'eraser') {
      state.eraserPos = [e.clientX, e.clientY];
      if (state.erasing && e.isPrimary) eraseAt(e.clientX, e.clientY);
      else queueRedraw();
      return;
    }
    var drawing = state.drawing;
    if (!drawing || !e.isPrimary) return;
    e.preventDefault();
    var events = (e.getCoalescedEvents && e.getCoalescedEvents()) || null;
    if (!events || !events.length) events = [e];
    events.forEach(function (ev) {
      if (Math.hypot(ev.clientX - drawing.last[0], ev.clientY - drawing.last[1]) < 2) return;
      if (drawing.stroke.pts.length >= 2000) return;
      /* A long stroke may cross into the next section: re-anchor its
         context there so later points belong to that section. */
      var secEl = drawing.ctx.secEl;
      var sr = secEl.getBoundingClientRect();
      if (ev.clientY < sr.top - 40 || ev.clientY > sr.bottom + 40) {
        var found = sectionAtPoint(ev.clientX, ev.clientY);
        if (found.el !== secEl) {
          var keepAnchors = drawing.stroke.anchors;
          drawing.ctx = newStrokeContext(drawing.stroke, found.el);
          drawing.stroke.anchors = keepAnchors;
          /* anchorMap keys include the section id, but indices must
             continue into the same anchors array: rebuild the map. */
          drawing.ctx.anchorMap = new Map();
        }
      }
      drawing.stroke.pts.push(anchorPoint(drawing.ctx, ev.clientX, ev.clientY, true));
      drawing.last = [ev.clientX, ev.clientY];
      drawing.clientPts.push([ev.clientX, ev.clientY]);
    });
    queueRedraw();
  });
  function endPointer(e) {
    if (state.drawing) {
      var stroke = state.drawing.stroke;
      finalizeStroke(stroke, state.drawing.clientPts);
      state.drawing = null;
      state.history.push({ kind: 'add-stroke', id: stroke.id });
      markLayoutDirty();
      saveStore();
      updateStatus();
      queueRedraw();
    }
    if (state.erasing) {
      if (state.erasing.strokes.length || state.erasing.highlights.length) {
        state.history.push({ kind: 'erase',
          strokes: state.erasing.strokes, highlights: state.erasing.highlights });
        saveStore(true);
        updateStatus();
      }
      state.erasing = null;
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', function () {
    if (!state.erasing) { state.eraserPos = null; queueRedraw(); }
  });

  /* ------------------------------------------------------------ tools */
  /* The floating button doubles as the persistent mini indicator: with
     the panel closed and a tool active it shows that tool's icon + name
     (and stays highlighted); tapping it reopens the panel. With the read
     tool it is the plain «حاشیه‌نویسی / Annotate» opener. */
  function syncFab() {
    var active = state.tool !== 'read';
    fab.classList.toggle('is-tool-active', active);
    fabIcon.innerHTML = ICONS[state.tool];
    fabLabel.innerHTML = active
      ? bi(TOOL_LABELS[state.tool][0] + ' فعال', TOOL_LABELS[state.tool][1] + ' active')
      : bi('حاشیه‌نویسی', 'Annotate');
    fab.setAttribute('aria-label', active
      ? 'ابزار ' + TOOL_LABELS[state.tool][0] + ' فعال است؛ برای باز کردن پنل حاشیه‌نویسی بزنید / ' +
        TOOL_LABELS[state.tool][1] + ' tool is active; tap to open the annotation panel'
      : 'حاشیه‌نویسی مطالعه: هایلایت، قلم، پاک‌کن / Study annotation: highlight, pen, eraser');
  }
  function setTool(tool) {
    if (!TOOL_LABELS[tool]) return;
    state.tool = tool;
    bar.querySelectorAll('[data-annot-tool]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.annotTool === tool));
    });
    document.body.classList.toggle('annot-pen-active', tool === 'pen');
    document.body.classList.toggle('annot-eraser-active', tool === 'eraser');
    if (tool !== 'highlight') chip.hidden = true;
    if (tool !== 'eraser') state.eraserPos = null;
    syncFab();
    saveSettings();
    updateStatus();
    queueRedraw();
  }
  /* Closing the panel NEVER resets the tool (v8 fix): pen / eraser /
     highlight remain active and usable with the panel closed, drawings
     and highlights stay put, and the mini indicator shows the tool. */
  function setOpen(open) {
    state.open = open;
    bar.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
    saveSettings();
    updateStatus();
    queueRedraw();
  }
  fab.addEventListener('click', function () { setOpen(!state.open); });
  bar.addEventListener('click', function (e) {
    var toolBtn = e.target.closest('[data-annot-tool]');
    if (toolBtn) { setTool(toolBtn.dataset.annotTool); return; }
    var swatch = e.target.closest('[data-annot-color]');
    if (swatch) {
      state.color = swatch.dataset.annotColor;
      bar.querySelectorAll('[data-annot-color]').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b === swatch));
      });
      saveSettings();
      return;
    }
    var actionBtn = e.target.closest('[data-annot-action]');
    if (!actionBtn) return;
    var action = actionBtn.dataset.annotAction;
    if (action === 'close') setOpen(false);
    else if (action === 'undo') undo();
    else if (action === 'clear') clearChapter();
  });
  bar.querySelector('[data-annot-width]').addEventListener('input', function (e) {
    state.width = +e.target.value || 3;
    saveSettings();
  });
  function undo() {
    var entry = state.history.pop();
    if (!entry) return;
    if (entry.kind === 'add-highlight') {
      state.highlights = state.highlights.filter(function (h) { return h.id !== entry.id; });
    } else if (entry.kind === 'add-stroke') {
      state.strokes = state.strokes.filter(function (s) { return s.id !== entry.id; });
    } else if (entry.kind === 'erase') {
      state.strokes.push.apply(state.strokes, entry.strokes);
      state.highlights.push.apply(state.highlights, entry.highlights);
    } else if (entry.kind === 'clear') {
      state.highlights = entry.highlights;
      state.strokes = entry.strokes;
    }
    markLayoutDirty();
    saveStore();
    paintHighlights();
    queueRedraw();
    updateStatus();
  }
  var clearTimer = null;
  function clearChapter() {
    if (!state.highlights.length && !state.strokes.length) return;
    if (!state.clearArmed) {
      state.clearArmed = true;
      clearBtn.classList.add('is-confirm');
      clearLabel.innerHTML = bi('مطمئنید؟ پاک شود', 'Sure? Clear all');
      clearTimeout(clearTimer);
      clearTimer = setTimeout(resetClear, 3500);
      return;
    }
    resetClear();
    state.history.push({ kind: 'clear',
      highlights: state.highlights, strokes: state.strokes });
    state.highlights = []; state.strokes = [];
    markLayoutDirty();
    saveStore(true);
    paintHighlights();
    queueRedraw();
    updateStatus();
  }
  function resetClear() {
    state.clearArmed = false;
    clearBtn.classList.remove('is-confirm');
    clearLabel.innerHTML = bi('پاک‌سازی فصل', 'Clear chapter');
  }

  /* Selection → highlight. Mouse: apply on release. Touch/stylus/keyboard:
     show the apply chip so native selection handles stay usable. */
  document.addEventListener('pointerdown', function (e) {
    state.lastPointerType = e.pointerType || '';
    if (e.pointerType === 'mouse') state.mouseDown = true;
  }, true);
  document.addEventListener('pointerup', function (e) {
    if (e.pointerType === 'mouse') state.mouseDown = false;
    if (state.tool !== 'highlight' || e.pointerType !== 'mouse') return;
    if (bar.contains(e.target) || fab.contains(e.target)) return;
    setTimeout(applyHighlightFromSelection, 0);
  }, true);
  var selTimer = null;
  document.addEventListener('selectionchange', function () {
    if (state.tool !== 'highlight') { chip.hidden = true; return; }
    clearTimeout(selTimer);
    selTimer = setTimeout(function () {
      var sel = window.getSelection();
      var usable = sel && !sel.isCollapsed && sel.rangeCount &&
        root.contains(sel.getRangeAt(0).commonAncestorContainer) &&
        sel.toString().trim().length > 0;
      chip.hidden = !(usable && !state.mouseDown);
    }, 80);
  });
  chip.addEventListener('click', applyHighlightFromSelection);
  document.addEventListener('keydown', function (e) {
    var ae = document.activeElement;
    var typing = ae && (/INPUT|TEXTAREA|SELECT/.test(ae.tagName) || ae.isContentEditable);
    /* Esc closes the panel; the active tool stays active (v8). */
    if (e.key === 'Escape' && state.open) { setOpen(false); return; }
    if (typing || document.body.classList.contains('on-home')) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      if (state.history.length) { e.preventDefault(); undo(); }
      return;
    }
    /* Alt+A panel, Alt+R/H/P/E tools. Alt combos avoid clashing with
       typing, the flashcards keys (S / 1-4 / arrows) and browser keys;
       e.code keeps them working on a Persian keyboard layout too. */
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      var byCode = { KeyA: 'panel', KeyR: 'read', KeyH: 'highlight',
                     KeyP: 'pen', KeyE: 'eraser' };
      var action = byCode[e.code];
      if (!action) return;
      e.preventDefault();
      if (action === 'panel') setOpen(!state.open);
      else setTool(action);
    }
  });

  /* ------------------------------------------- chapter / layout changes */
  var syncTimer = null;
  function syncChapter() {
    var modId = currentModId();
    if (modId !== state.modId) {
      saveStore(true);
      loadStore(modId);
      resetClear();
      maybeMigrate();
      if (!modId && state.open) setOpen(false); /* tool itself is kept */
    }
    penIndex = null;
    markLayoutDirty();
    convertLegacyStrokes();
    paintHighlights();
    queueRedraw();
    updateStatus();
    /* MathJax / images may settle a moment after render and shift text
       nodes; one delayed repaint keeps anchors honest. */
    setTimeout(function () {
      penIndex = null; markLayoutDirty(); convertLegacyStrokes();
      paintHighlights(); queueRedraw();
    }, 900);
  }
  function queueSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncChapter, 160);
  }
  ['atlasContent', 'summaryGridContainer', 'quizList', 'youtubeGridContainer']
    .forEach(function (id) {
      var el = document.getElementById(id);
      if (el) new MutationObserver(function () {
        penIndex = null; markLayoutDirty(); queueSync();
      }).observe(el, { childList: true });
    });
  new MutationObserver(queueSync).observe(document.body,
    { attributes: true, attributeFilter: ['class'] });
  /* Language / theme / direction / root-style (font scale) changes move
     every anchor: invalidate immediately, not after the sync debounce,
     so the very next frame already draws on the new layout. */
  new MutationObserver(function () {
    markLayoutDirty(); queueRedraw(); queueSync();
  }).observe(document.documentElement,
      { attributes: true, attributeFilter: ['data-lang-mode', 'data-theme', 'style', 'dir'] });
  window.addEventListener('hashchange', queueSync);
  window.addEventListener('popstate', queueSync);
  window.addEventListener('scroll', queueRedraw, { passive: true });
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('orientationchange', function () {
    /* Layout size settles a tick after the event on mobile browsers. */
    setTimeout(resizeCanvas, 60);
    setTimeout(resizeCanvas, 350);
  });
  if (window.visualViewport) {
    /* Pinch zoom / pan: resizeCanvas no-ops while the layout size is
       unchanged (the compositor scales the canvas with the page);
       redraw still runs so the canvas-rect translation in drawStrokes
       tracks the visual viewport offset. */
    window.visualViewport.addEventListener('resize', resizeCanvas);
    window.visualViewport.addEventListener('scroll', queueRedraw);
  }
  if (window.ResizeObserver) {
    new ResizeObserver(function () { markLayoutDirty(); queueRedraw(); }).observe(root);
  }
  /* Font-size control (80–160%): the root font-size transitions over
     ~160ms, so redraw every frame until it settles instead of once at
     the start (which left strokes at the pre-transition position). */
  var fontRedrawUntil = 0, fontRedrawRunning = false;
  document.addEventListener('gi-font-scale', function () {
    fontRedrawUntil = performance.now() + 320;
    if (fontRedrawRunning) return;
    fontRedrawRunning = true;
    (function step() {
      markLayoutDirty();
      drawStrokes();
      if (performance.now() < fontRedrawUntil) requestAnimationFrame(step);
      else fontRedrawRunning = false;
    })();
  });
  /* Browser zoom changes devicePixelRatio (and usually fires resize,
     but not in every browser / embed): watch it explicitly. */
  (function watchDpr() {
    if (!window.matchMedia) return;
    var mq = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    var onChange = function () { resizeCanvas(); watchDpr(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange, { once: true });
    else if (mq.addListener) mq.addListener(onChange);
  })();
  /* Late image / webfont loads reflow text under existing strokes. */
  root.addEventListener('load', function () {
    markLayoutDirty(); queueRedraw();
  }, true);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { markLayoutDirty(); queueRedraw(); });
  }

  /* One-time migration of the removed app.js study toolbar's pen strokes
     (IndexedDB / localStorage key gastrointestinal anatomy_public_pen_<modId>, SVG path "d" in
     atlasMain pixel coordinates) into this layer's vector model, anchored
     to the whole reading column. The legacy key is left untouched, and a
     per-chapter flag prevents re-importing after the user erases them. */
  var LEGACY_PEN_COLORS = { yellow: '#eab308', mint: '#34d399', emerald: '#10b981',
    sky: '#0284c7', blue: '#2563eb', violet: '#92400e', brown: '#92400e', pink: '#db2777',
    orange: '#ea580c', rose: '#e8ac83', crimson: '#dc2626', ink: '#1e293b' };
  function migrateLegacyPenStrokes(modId) {
    if (!modId) return;
    var flag = LS_PREFIX + 'legacy_pen_migrated_' + modId;
    try { if (localStorage.getItem(flag)) return; } catch (e) { return; }
    var finish = function (legacy) {
      try { localStorage.setItem(flag, '1'); } catch (e) { /* optional */ }
      if (!Array.isArray(legacy) || !legacy.length || state.modId !== modId) return;
      var rect = root.getBoundingClientRect();
      var w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      var added = 0;
      legacy.forEach(function (st) {
        var pts = [];
        var re = /[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g, m;
        while ((m = re.exec((st && st.d) || '')) && pts.length < 2000) {
          pts.push([Math.round((+m[1] / w) * 10000) / 10000,
                    Math.round((+m[2] / h) * 100000) / 100000]);
        }
        if (!pts.length) return;
        state.strokes.push({
          id: uid(), sec: 'atlasMain',
          color: LEGACY_PEN_COLORS[st.color] ||
            (/^#[0-9a-f]{6}$/i.test(st.color || '') ? st.color : 'yellow'),
          width: Math.min(8, Math.max(1.5, +st.size || 2.5)),
          pts: pts, ts: Date.now()
        });
        added++;
      });
      if (added) {
        convertLegacyStrokes(); /* whole-column fractions -> v2 anchors */
        saveStore(true); queueRedraw(); updateStatus();
      }
    };
    var key = (window.PORTAL_STORAGE_PREFIX || 'neurophysio_public_') + 'pen_' + modId;
    var fromLocal = null;
    try { fromLocal = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { /* none */ }
    if (Array.isArray(fromLocal) && fromLocal.length) { finish(fromLocal); return; }
    if (!window.indexedDB) { finish(null); return; }
    try {
      var req = indexedDB.open('gastrointestinal anatomy_portal_store', 1);
      req.onsuccess = function () {
        try {
          var get = req.result.transaction('kv', 'readonly')
            .objectStore('kv').get(key);
          get.onsuccess = function () { finish(get.result || null); };
          get.onerror = function () { finish(null); };
        } catch (e) { finish(null); }
      };
      req.onerror = function () { finish(null); };
    } catch (e) { finish(null); }
  }
  var lastMigratedMod = null;
  function maybeMigrate() {
    if (state.modId && state.modId !== lastMigratedMod) {
      lastMigratedMod = state.modId;
      migrateLegacyPenStrokes(state.modId);
    }
  }
  new MutationObserver(maybeMigrate).observe(document.body,
    { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('hashchange', maybeMigrate);

  resizeCanvas();
  loadStore(currentModId());
  /* Restore the persisted tool + panel state (v8): a reload mid-study
     comes back with the same tool active, panel as it was left. */
  setTool(state.tool);
  setOpen(state.open && !!state.modId);
  maybeMigrate();
  convertLegacyStrokes();
  paintHighlights();
  updateStatus();
  setTimeout(syncChapter, 600);

  /* Small public surface for integration / automated checks. */
  window.GIAnnotation = {
    open: function () { setOpen(true); },
    close: function () { setOpen(false); },
    setTool: setTool,
    undo: undo,
    clearChapter: clearChapter,
    getState: function () {
      return {
        modId: state.modId, tool: state.tool, open: state.open,
        color: state.color, width: state.width,
        highlights: state.highlights.length, strokes: state.strokes.length,
        highlightAPI: supportsHighlightAPI
      };
    },
    /* Resolved client-coordinate points per stroke (automated checks
       that strokes stay on their text across zoom/font/resize). */
    getStrokePoints: function () {
      var byStroke = allStrokeScreenPoints();
      return state.strokes.map(function (s) {
        return { id: s.id, sec: s.sec, v: s.v || 1,
                 pts: (byStroke.get(s.id) || []).map(function (p) {
                   return [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
                 }) };
      });
    }
  };
})();
