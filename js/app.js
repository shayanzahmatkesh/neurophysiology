/* ==========================================================================
   NEUROPHYSIOLOGY PORTAL — CORE APPLICATION ENGINE (js/app.js)
   Department of Physiology, Semnan University of Medical Sciences
   ========================================================================== */
(function () {
  'use strict';

  const STORAGE_PREFIX = window.PORTAL_STORAGE_PREFIX || 'neurophysio_portal_v1_';
  const IS_PUBLIC = !!window.IS_PUBLIC_RELEASE;

  /* ==========================================================================
     UNLIMITED LOCAL STORAGE (IndexedDB)
     --------------------------------------------------------------------------
     localStorage only allows ~5MB, which was the reason for the
     "حافظه محلی مرورگر پر است" error when adding figures. All heavy content
     (module data + embedded images + pen strokes) is now stored in
     IndexedDB, whose quota is a large share of the free disk (typically
     several GB). localStorage is only kept for tiny settings (lang/theme)
     and as a last-resort fallback when IndexedDB is unavailable.
     ========================================================================== */
  const DB_NAME = 'neurophysio_portal_store';
  const DB_VERSION = 1;
  const DB_STORE = 'kv';
  const memStore = new Map(); // in-memory mirror so rendering stays synchronous
  let dbReady = false;
  let dbPromise = null;

  function openDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('IndexedDB not supported')); return; }
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
    return dbPromise;
  }

  function idbWrite(key, value) {
    return openDatabase().then(db => new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, 'readwrite'); }
      catch (e) { reject(e); return; }
      tx.objectStore(DB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    }));
  }

  function idbRemove(key) {
    return openDatabase().then(db => new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, 'readwrite'); }
      catch (e) { reject(e); return; }
      tx.objectStore(DB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
    }));
  }

  function idbRead(key) {
    return openDatabase().then(db => new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(DB_STORE, 'readonly'); }
      catch (e) { reject(e); return; }
      const req = tx.objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
      req.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
    }));
  }

  function isHeavyStorageKey(key) {
    return key.indexOf(STORAGE_PREFIX + 'mod_') === 0 || key.indexOf(STORAGE_PREFIX + 'pen_') === 0;
  }

  // Move any data that older versions left in the 5MB localStorage into IndexedDB
  async function migrateLegacyStorage() {
    if (!dbReady) return;
    let keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && isHeavyStorageKey(k)) keys.push(k);
      }
    } catch (e) { return; }

    for (const key of keys) {
      try {
        if (memStore.has(key)) { localStorage.removeItem(key); continue; }
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        await idbWrite(key, parsed);
        memStore.set(key, parsed);
        localStorage.removeItem(key);
      } catch (e) {
        // Keep the old copy untouched if migration fails for this key
        console.warn('[neurophysio-portal] storage migration skipped for', key, e);
      }
    }
  }

  async function initStorage() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
    } catch (e) { /* ignore */ }
    try {
      await Promise.race([
        openDatabase(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('IndexedDB open timeout')), 5000))
      ]);
      dbReady = true;
    } catch (e) {
      dbReady = false;
      console.warn('[neurophysio-portal] IndexedDB unavailable — falling back to localStorage:', e);
    }
    await migrateLegacyStorage();
  }

  function readEntry(key) {
    if (memStore.has(key)) return memStore.get(key);
    try {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return null;
  }

  // Reads a stored entry on demand (IndexedDB first) so huge image payloads
  // are not all loaded into memory at startup.
  async function readEntryAsync(key) {
    if (memStore.has(key)) return memStore.get(key);
    if (dbReady) {
      try {
        const value = await idbRead(key);
        if (value !== undefined) {
          memStore.set(key, value);
          return value;
        }
      } catch (e) {
        console.warn('[neurophysio-portal] IndexedDB read failed, trying localStorage:', e);
      }
    }
    const legacy = readEntry(key);
    if (legacy !== null) memStore.set(key, legacy);
    return legacy;
  }

  function persistEntry(key, value) {
    memStore.set(key, value);
    if (dbReady) {
      return idbWrite(key, value).then(() => true).catch(err => {
        console.warn('[neurophysio-portal] IndexedDB write failed, trying localStorage:', err);
        return writeLegacyEntry(key, value);
      });
    }
    return Promise.resolve(writeLegacyEntry(key, value));
  }

  function writeLegacyEntry(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn('[neurophysio-portal] localStorage write failed:', e);
      return false;
    }
  }

  function removeEntry(key) {
    memStore.delete(key);
    if (dbReady) idbRemove(key).catch(() => {});
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    if (mb < 1) return (bytes / 1024).toFixed(0) + ' KB';
    if (mb < 1024) return mb.toFixed(1) + ' MB';
    return (mb / 1024).toFixed(2) + ' GB';
  }

  let usageTimer = null;
  function updateStorageUsage() {
    const el = $('#storageUsage');
    if (!el) return;
    if (!navigator.storage || !navigator.storage.estimate) { el.textContent = ''; return; }
    clearTimeout(usageTimer);
    usageTimer = setTimeout(() => {
      navigator.storage.estimate().then(est => {
        const used = est.usage || 0;
        const quota = est.quota || 0;
        el.textContent = 'حافظه: ' + formatBytes(used) + (quota ? ' از ' + formatBytes(quota) : '');
        el.title = dbReady
          ? 'ذخیره‌سازی نامحدود (IndexedDB) فعال است'
          : 'IndexedDB در دسترس نیست؛ ذخیره‌سازی محدود مرورگر استفاده می‌شود';
      }).catch(() => { el.textContent = ''; });
    }, 250);
  }

  // Persian is the default language. Reset the old implicit "bilingual"
  // default once, while preserving an explicit FA/EN choice made by the user.
  const LANG_DEFAULT_MIGRATION_KEY = STORAGE_PREFIX + 'lang_default_fa_v2';
  function getInitialLangMode() {
    try {
      const stored = localStorage.getItem(STORAGE_PREFIX + 'lang');
      const migrated = localStorage.getItem(LANG_DEFAULT_MIGRATION_KEY);
      if (!migrated) {
        localStorage.setItem(LANG_DEFAULT_MIGRATION_KEY, '1');
        const next = (stored === 'en' || stored === 'fa') ? stored : 'fa';
        localStorage.setItem(STORAGE_PREFIX + 'lang', next);
        return next;
      }
      return (stored === 'en' || stored === 'fa' || stored === 'bilingual') ? stored : 'fa';
    } catch (e) {
      return 'fa';
    }
  }

  const state = {
    activeModId: null,
    editMode: false,
    studyBarOpen: false,
    studyTool: 'select',
    studyColor: 'yellow',
    penSize: 2.5,
    langMode: getInitialLangMode(),
    themeMode: localStorage.getItem(STORAGE_PREFIX + 'theme') || 'light',
    searchMatches: [],
    searchIdx: -1,
    quizAnswers: {},
    quizFilter: 'all',
    lastQuizQuestionId: null,
    pastedImageDataUrl: null,
    lightbox: { figures: [], index: 0 },
    penStrokes: [],
    drawing: false,
    currentStroke: null,
    savedRange: null
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ==========================================================================
     LEGACY DATA ADAPTER
     --------------------------------------------------------------------------
     The modular data files populate window.GI_MODULES (legacy schema:
     sections / summary.points / quiz with stemFa/options/correctIndex).
     This adapter converts them to the reference portal schema
     (window.PORTAL_MODULES) used by the engine, export builder and editor.
     Exported standalone files already contain window.PORTAL_MODULES, so the
     adapter is a no-op there.
     ========================================================================== */
  const NEURO_SVG_ICONS = {
    mod1: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18"/><path d="M8 6h8M8 10h8M8 14h8M8 18h8"/><path d="M5 21c2-3 4-4 7-4s5 1 7 4"/></svg>',
    mod2: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4a3 3 0 0 0-3 3 3.5 3.5 0 0 0-1 6.7V15a3 3 0 0 0 3 3c1 0 1-1 1-2V6c0-1 0-2 0-2Z"/><path d="M15 4a3 3 0 0 1 3 3 3.5 3.5 0 0 1 1 6.7V15a3 3 0 0 1-3 3c-1 0-1-1-1-2V6c0-1 0-2 0-2Z"/><path d="M12 18v3"/></svg>',
    mod3: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3"/></svg>',
    mod4: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5a2 2 0 0 1 2-2h12v16H7a2 2 0 0 0-2 2Z"/><path d="M5 19a2 2 0 0 1 2-2h12"/></svg>',
    mod5: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.3-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.7-9 9-9 9Z"/></svg>',
    mod6: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z"/><path d="M3 21c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0"/></svg>',
    mod7: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18"/><path d="M12 7c-3 0-5-1.5-6-4M12 7c3 0 5-1.5 6-4M12 13c-3.5 0-6 1.5-7 4M12 13c3.5 0 6 1.5 7 4"/><circle cx="12" cy="10" r="1.4"/></svg>',
    mod8: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z"/><path d="M9.5 14a2.5 2.5 0 0 0 2.5 2.5"/></svg>'
  };

  function giIconMarkup(modId, fallback) {
    const svg = NEURO_SVG_ICONS[modId];
    if (svg) return `<span class="neuro-svg-icon" aria-hidden="true">${svg}</span>`;
    return fallback || '';
  }

  function extractTableRows(tableEl) {
    return Array.from(tableEl.querySelectorAll('tr')).map(tr =>
      Array.from(tr.children)
        .filter(c => c.tagName === 'TH' || c.tagName === 'TD')
        .map(c => c.innerHTML)
    ).filter(r => r.length);
  }

  // Table wrappers seen in module data. Every table — wrapped in one of
  // these, nested inside a plain container, or bare with no wrapper — is
  // extracted to a {type:'table'} block and re-rendered with ONE uniform
  // horizontally scrollable wrapper (.atlas-table-wrap > .atlas-table-scroll
  // > .atlas-table, see buildBlockElement). Non-table side content of a
  // wrapper (captions, notes) is preserved as its own block, in order.
  const TABLE_WRAPPER_CLASSES = ['table-scroll', 'table-wrap', 'atlas-table-wrap', 'atlas-table-scroll'];


  // v10: split a long paragraph's HTML at the sentence end nearest its
  // midpoint (outside tags), giving figures more anchor paragraphs.
  function splitParaHtml(html) {
    const re = /([.\u06D4\u061F])\s+/g; let m, best = -1;
    while ((m = re.exec(html))) {
      const before = html.slice(0, m.index);
      if ((before.match(/</g) || []).length !== (before.match(/>/g) || []).length) continue;
      if (m.index < html.length * 0.3 || m.index > html.length * 0.75) continue;
      if (best < 0 || Math.abs(m.index - html.length / 2) < Math.abs(best - html.length / 2)) best = m.index;
    }
    if (best < 0) return [html];
    return [html.slice(0, best + 1), html.slice(best + 1).trim()];
  }

  function sectionHtmlToBlocks(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html || '';
    const blocks = [];
    const isSupplementaryTitle = (text) =>
      /تکمیلی|supplementary|additional class points|additional points from the lecture/i.test(text || '');
    const isClinicalTitle = (text) =>
      /بالینی|clinical|تشخیصی|diagnostic|localizing sign|نشانه محلی.?ساز/i.test(text || '');
    const isExamTitle = (text) =>
      /نکته|امتحان|دام|exam|golden rule|key distinction|چارچوب کل ماژول/i.test(text || '');

    const buildIntegratedBilingualBlock = (clone, titleFa = '', titleEn = '') => {
      const collect = (selector) => Array.from(clone.querySelectorAll(selector))
        .map(node => (node.innerHTML || '').trim())
        .filter(Boolean)
        .map(html => /^<(p|ul|ol|div|table)\b/i.test(html) ? html : `<p>${html}</p>`)
        .join('');
      const addLead = (html, lead) => {
        if (!lead) return html;
        if (/^\s*<p\b/i.test(html)) {
          return html.replace(/^\s*<p\b([^>]*)>/i, `<p$1><strong>${lead}:</strong> `);
        }
        return `<p><strong>${lead}:</strong></p>${html}`;
      };
      const fa = addLead(collect('.lang-fa'), titleFa);
      const en = addLead(collect('.lang-en'), titleEn);
      if (!fa && !en) return clone.innerHTML.trim();
      return `<div class="bi-block integrated-content"><div class="lang-fa">${fa}</div><div class="lang-en">${en}</div></div>`;
    };
    const detectLang = (elem) => {
      if (elem.classList && elem.classList.contains('lang-en')) return 'en';
      if (elem.classList && elem.classList.contains('lang-fa')) return 'fa';
      const hasEn = !!elem.querySelector('.lang-en');
      const hasFa = !!elem.querySelector('.lang-fa');
      if (hasEn && !hasFa) return 'en';
      if (hasFa && !hasEn) return 'fa';
      return '';
    };
    const pushTable = (tableEl) => {
      const caption = tableEl.querySelector(':scope > caption');
      if (caption && caption.innerHTML.trim()) {
        blocks.push({ type: 'paragraph', lang: detectLang(caption), html: caption.outerHTML });
      }
      const rows = extractTableRows(tableEl);
      if (rows.length) blocks.push({ type: 'table', rows });
    };
    const isTableWrapper = (el) =>
      el.classList && TABLE_WRAPPER_CLASSES.some(c => el.classList.contains(c));
    const processNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = (node.nodeValue || '').trim();
        if (txt) blocks.push({ type: 'paragraph', html: txt });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      const tag = el.tagName.toLowerCase();
      if (tag === 'table') { pushTable(el); return; }
      if (tag === 'ul' || tag === 'ol') {
        const olStart = tag === 'ol' ? (parseInt(el.getAttribute('start') || '1', 10) || 1) : 1;
        blocks.push({ type: 'list', tag, start: olStart, lang: detectLang(el), html: el.innerHTML.trim() });
        return;
      }
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
        blocks.push({ type: 'heading', lang: detectLang(el), html: el.innerHTML.trim() });
        return;
      }
      if (tag === 'div') {
        const isCallout = ['callout', 'clinical-box', 'exam-tip-box', 'warning-box'].some(c => el.classList.contains(c));
        if (isCallout && !el.querySelector('table')) {
          const clone = el.cloneNode(true);
          const titleEl = clone.querySelector('.box-title, .callout-title, .blk-callout-title');
          const title = titleEl ? titleEl.innerHTML.trim() : '';
          const titleText = titleEl ? titleEl.textContent.trim() : '';
          const titleFa = titleEl ? (titleEl.querySelector('.lang-fa')?.innerHTML.trim() || '') : '';
          const titleEn = titleEl ? (titleEl.querySelector('.lang-en')?.innerHTML.trim() || '') : '';
          if (titleEl) titleEl.remove();
          clone.querySelectorAll('.callout-ico').forEach(node => node.remove());

          const bodyText = clone.textContent || '';
          const supplementary = isSupplementaryTitle(titleText) ||
            (!titleText && el.classList.contains('callout')) ||
            /نکته.{0,5}تکمیلی/i.test(bodyText);

          if (supplementary && !isClinicalTitle(titleText)) {
            blocks.push({ type: 'paragraph', html: buildIntegratedBilingualBlock(clone) });
            return;
          }

          const clinical = el.classList.contains('clinical-box') || isClinicalTitle(titleText);
          const exam = !clinical && (
            el.classList.contains('exam-tip-box') ||
            el.classList.contains('warning-box') ||
            el.classList.contains('callout-exam') ||
            isExamTitle(titleText)
          );

          if (!clinical && !exam) {
            blocks.push({ type: 'paragraph', html: buildIntegratedBilingualBlock(clone, titleFa, titleEn) });
            return;
          }

          const style = clinical ? 'clinical' : 'exam';
          const normalizedTitle = clinical
            ? '<span class="lang-fa">نکته بالینی</span><span class="lang-en">Clinical note</span>'
            : '<span class="lang-fa">نکته</span><span class="lang-en">Note</span>';
          blocks.push({
            type: 'callout',
            style,
            title: normalizedTitle,
            html: clone.innerHTML.trim()
          });
          return;
        }
      }
      // Known table wrapper, or any plain container (div/section/figure/…)
      // holding a table: walk children in order so tables are extracted
      // and surrounding side content is kept, not dropped.
      if (isTableWrapper(el) || ((tag === 'div' || tag === 'section' || tag === 'figure' || tag === 'article') && el.querySelector('table'))) {
        Array.from(el.childNodes).forEach(processNode);
        return;
      }
      // v10: split multi-paragraph bi-blocks so figures can anchor
      // between paragraphs instead of stacking after one big block
      if (el.classList && el.classList.contains('bi-block')) {
        const faEl = el.querySelector(':scope > .lang-fa'), enEl = el.querySelector(':scope > .lang-en');
        const faKids = faEl ? [...faEl.children] : [], enKids = enEl ? [...enEl.children] : [];
        if (faKids.length === 1 && enKids.length === 1
            && faKids[0].tagName === 'P' && enKids[0].tagName === 'P'
            && faKids[0].textContent.trim().length > 380) {
          const splitN = (h, n) => n <= 1 ? [h] : splitParaHtml(h).flatMap(x => splitN(x, n - 1));
          const faParts = splitN(faKids[0].innerHTML, faKids[0].textContent.trim().length > 900 ? 3 : 2);
          const enParts = splitN(enKids[0].innerHTML, faParts.length);
          if (faParts.length > 1 && enParts.length === faParts.length) {
            for (let i = 0; i < faParts.length; i++) {
              blocks.push({ type: 'paragraph', html: '<div class="bi-block">'
                + '<div class="lang-fa"><p>' + faParts[i] + '</p></div>'
                + '<div class="lang-en"><p>' + enParts[i] + '</p></div></div>' });
            }
            return;
          }
        }
        if (Math.max(faKids.length, enKids.length) > 1) {
          for (let i = 0; i < Math.max(faKids.length, enKids.length); i++) {
            const fa = faKids[i] ? faKids[i].outerHTML : '', en = enKids[i] ? enKids[i].outerHTML : '';
            blocks.push({ type: 'paragraph', html: '<div class="bi-block">'
              + (fa ? '<div class="lang-fa">' + fa + '</div>' : '')
              + (en ? '<div class="lang-en">' + en + '</div>' : '') + '</div>' });
          }
          return;
        }
      }
      blocks.push({ type: 'paragraph', lang: detectLang(el), html: el.outerHTML });
    };
    Array.from(tpl.content.childNodes).forEach(processNode);
    if (!blocks.length && html && html.trim()) blocks.push({ type: 'paragraph', html });
    return blocks;
  }

  function adaptGiModules() {
    if (!window.GI_MODULES || !window.GI_MODULES.length) return;
    // Display category comes from the explicit questionType field only:
    // 'professor' = faculty questions, 'basic_sciences' = basic-sciences
    // exam questions. q.source is internal provenance (file/archive) and
    // must never decide the label. The exam-label pattern is only a
    // migration fallback for records that do not carry questionType yet:
    // a stem labelled with an exam name (پزشکی/دندان‌پزشکی/علوم پایه)
    // plus a term/pole marker is a basic-sciences question; anything
    // without such a label is a faculty question.
    const sourceLabels = {
      professor: { fa: 'سؤالات اساتید', en: 'Faculty Questions' },
      basic_sciences: { fa: 'سؤالات علوم پایه', en: 'Basic Sciences Questions' }
    };
    const examLabelPattern = new RegExp(
      '\\((?:[^()]*?(?:پزشکی|دندان[\\s\\u200c]*پزشکی|علوم\\s*پایه)[^()]*?' +
      '(?:قطب|مشترک\\s*کشوری|شهریور|اسفند|مهر|آبان|آذر|دی|بهمن|فروردین|اردیبهشت|خرداد|تیر|مرداد|دوره|نوبت|سال|آزمون)[^()]*?)\\)' +
      '|(?:پزشکی|دندان[\\s\\u200c]*پزشکی|علوم\\s*پایه)[^()]{0,40}?' +
      '(?:قطب|مشترک\\s*کشوری|کشوری|شهریور|اسفند|مهر|آبان|آذر|بهمن|فروردین|اردیبهشت|خرداد|تیر|مرداد)'
    );
    const out = window.PORTAL_MODULES || {};
    window.GI_MODULES.forEach((m, mIdx) => {
      // Catalog ids are mod1..mod8 while data files register mod01..mod08.
      // Merge into the catalog entry under the canonical id, otherwise
      // ensureModuleLoaded('mod1') never sees data and no module opens
      // (and the homepage would gain duplicate mod01.. cards).
      const order = Number(m.number || m.order) || (mIdx + 1);
      const canonicalId = 'mod' + order;
      const existing = out[canonicalId] || out[m.id];
      // Already adapted (the full module data is present): nothing to do.
      if (existing && existing.data && Array.isArray(existing.data.chapters)) return;
      const sections = m.sections || [];
      const sectionById = {};
      sections.forEach(sec => { sectionById[sec.id] = sec; });
      let _figCounter = 0; // v5 distributed figures: chapter-wide numbering
      const chapters = sections.map((sec, sIdx) => {
        const allFigures = Array.isArray(sec.figures) ? sec.figures : [];
        const sectionHtml = sec.html || '';
        const galleryFigures = [];
        const _blocks = sectionHtmlToBlocks(sec.html);
        const _figBlocks = allFigures.filter(f => !(f && f.src && sectionHtml.includes(f.src)))
          .map(f => ({ type: 'figure', fig: f, figNo: ++_figCounter, figIdx: allFigures.indexOf(f) }));
        const _merged = [];
        // v9 semantic placement: each figure goes AFTER the paragraph/block
        // that actually discusses it (token overlap of figure title+caption
        // with block text), never right after the section title/heading and
        // never before its referencing paragraph. Monotonic in figure order.
        const _stop = new Set('the and for with from that this are was were has have its into than then when which while also each other more most such only over under between within about these those شکل تصویر نمودار است هستند بود باشد دارد دارند شود می‌شود نمی‌شود این آن که از در به با برای یک دو هر نیز هم یا تا بر روی زیر بین پس پیش اگر اما ولی چون زیرا بنابراین همچنین علاوه'.split(' '));
        const _norm = t => String(t||'').replace(/<[^>]+>/g,' ').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/‌/g,' ').toLowerCase();
        const _toks = t => new Set(_norm(t).split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=3 && !_stop.has(w)));
        const _blockText = b => b.html || (b.rows ? b.rows.flat().join(' ') : '');
        const _substantive = b => ['paragraph','list','markdown'].includes(b.type) && _norm(_blockText(b)).trim().length > 80;
        const _blockToks = _blocks.map(b => _toks(_blockText(b)));
        let _prevAt = 0;
        const _subsIdx = _blocks.map((b,bi)=>_substantive(b)?bi:-1).filter(x=>x>=0);
        _figBlocks.forEach((fb, i) => {
          const tagT = _toks((fb.fig.tagFa||'')+' '+(fb.fig.tagEn||''));
          const capT = _toks((fb.fig.captionFa||'')+' '+(fb.fig.captionEn||''));
          let best = -1, bestScore = 0;
          _blocks.forEach((b, bi) => {
            if (bi + 1 <= _prevAt || !_substantive(b)) return;
            const _remFigs = _figBlocks.length - i - 1;
            const _remSubs = _blocks.slice(bi + 1).filter(_substantive).length;
            if (_remSubs < _remFigs && _blocks.slice(_prevAt).filter(_substantive).length > _remFigs) return;
            let sc = 0;
            tagT.forEach(w => { if (_blockToks[bi].has(w)) sc += 3; });
            capT.forEach(w => { if (_blockToks[bi].has(w)) sc += 1; });
            // slight preference for earlier relevant block, keeps figures spread
            const _target = _subsIdx.length ? _subsIdx[Math.min(_subsIdx.length-1, Math.floor((i+0.5)*_subsIdx.length/Math.max(1,_figBlocks.length)))] : bi;
            sc -= Math.abs(bi - _target) * 1.2;
            if (sc > bestScore) { bestScore = sc; best = bi; }
          });
          let at;
          if (best >= 0 && bestScore >= 3) at = best + 1;
          else {
            // fallback: even spread, but only after a substantive paragraph
            let subs = _blocks.map((b,bi)=>_substantive(b)?bi+1:-1).filter(x=>x>_prevAt);
            if (!subs.length) subs = _blocks.map((b,bi)=>_substantive(b)?bi+1:-1).filter(x=>x>=_prevAt);
            at = subs.length ? subs[Math.min(subs.length-1, Math.floor((i+1)*subs.length/(_figBlocks.length+1)))] : _blocks.length;
          }
          fb._at = Math.max(_prevAt, Math.min(_blocks.length, at));
          _prevAt = fb._at;
        });
        _blocks.forEach((b, bi) => {
          _merged.push(b);
          _figBlocks.filter(fb => fb._at === bi + 1).forEach(fb => _merged.push(fb));
        });
        _figBlocks.filter(fb => fb._at > _blocks.length || _blocks.length === 0).forEach(fb => _merged.push(fb));
        return {
        id: sec.id,
        indexLabel: String(sIdx + 1).padStart(2, '0'),
        titleFa: sec.titleFa,
        titleEn: sec.titleEn,
        spreads: [{
          id: sec.id + '-spread',
          num: '',
          titleFa: sec.titleFa,
          titleEn: sec.titleEn,
          hideHeader: true,
          blocks: _merged,
          figures: allFigures,
          galleryFigures
        }]
      };
      });
      out[canonicalId] = {
        // Keep catalog metadata (category, counts, dataFile). Display
        // title/description come from the catalog, not the data file.
        ...(existing || {}),
        id: canonicalId,
        order,
        icon: giIconMarkup(canonicalId, m.icon),
        titleFa: (existing && existing.titleFa) || m.titleFa,
        titleEn: (existing && existing.titleEn) || m.titleEn,
        descFa: (existing && existing.descFa) || m.shortDescFa || '',
        descEn: (existing && existing.descEn) || m.shortDescEn || '',
        summaryTitleFa: (existing && existing.summaryTitleFa) || m.summaryTitleFa || ('خلاصهٔ شب‌امتحانی: ' + ((existing && existing.titleFa) || m.titleFa)),
        summaryTitleEn: (existing && existing.summaryTitleEn) || m.summaryTitleEn || ('High-Yield Summary: ' + ((existing && existing.titleEn) || m.titleEn)),
        data: {
          meta: {
            titleFa: (existing && existing.titleFa) || m.titleFa,
            titleEn: (existing && existing.titleEn) || m.titleEn,
            leadFa: (existing && existing.descFa) || m.shortDescFa || '',
            leadEn: (existing && existing.descEn) || m.shortDescEn || ''
          },
          chapters
        },
        summary: (m.summary || []).map(card => ({
          titleFa: card.titleFa || '',
          titleEn: card.titleEn || '',
          bullets: (card.points || card.bullets || []).map(pt => ({ fa: pt.fa || '', en: pt.en || '' }))
        })),
        quiz: (m.quiz || []).map(q => {
          const questionType = (q.questionType === 'professor' || q.questionType === 'basic_sciences')
            ? q.questionType
            : (examLabelPattern.test(q.stemFa || q.qFa || '') ? 'basic_sciences' : 'professor');
          const srcLabel = sourceLabels[questionType];
          const sec = sectionById[q.sectionId];
          return {
            id: q.id,
            questionType,
            source: q.source || '',
            catFa: srcLabel.fa,
            catEn: srcLabel.en,
            qFa: q.stemFa || q.qFa || '',
            qEn: q.stemEn || q.qEn || '',
            opts: (q.options || q.opts || []).map(o => ({ fa: o.fa || '', en: o.en || '' })),
            ans: q.correctIndex !== undefined ? q.correctIndex : q.ans,
            expFa: q.rationaleFa || q.expFa || '',
            expEn: q.rationaleEn || q.expEn || '',
            // All source questions carry a valid sectionId; link both faculty and basic-sciences questions.
            refSpreadId: sec ? (sec.id + '-spread') : '',
            refAnchorId: q.refAnchorId || '',
            refAnchorEn: q.refAnchorEn || '',
            refQuoteFa: q.refQuoteFa || '',
            refQuoteEn: q.refQuoteEn || '',
            referenceStatus: q.referenceStatus || '',
            refLabelFa: q.refLabelFa || (sec ? sec.titleFa : 'بخش مرتبط'),
            refLabelEn: q.refLabelEn || (sec ? sec.titleEn : 'Related section')
          };
        }),
        youtubeVideos: Array.isArray(m.youtubeVideos) ? m.youtubeVideos : [],
        loaded: true
      };
      if (m.id !== canonicalId) delete out[m.id];
    });
    window.PORTAL_MODULES = out;
  }

  /* ==========================================================================
     MATHTYPE / MATHJAX TYPESETTING
     --------------------------------------------------------------------------
     Formulas can be stored as LaTeX inside .mt-formula or as MathML exported by
     MathType inside .mathml-formula. MathJax 4 is loaded from an online CDN
     and renders both formats as SVG.
     ========================================================================== */
  const MATH_RUN_RE = /[A-Za-z0-9 \t.,;:%+\-−–×÷*\/^()\[\]{}_=<>≤≥±°µμΩπΔ→↑↓·⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉]+/g;
  const MATH_WORD_WHITELIST = new Set((
    'hct hb mcv mch mchc rbc wbc plt dl ml ul fl pl pg mm cm nm m cm min sec s ms hr hrs ' +
    'bpm mmhg kg mg mcg ng iu mmol mosm mol kcal kj rpm hz ph spo2 fio2 paco2 pao2 sao2 ' +
    'fev1 fvc tlc frc erv irv vt tv ic vc rv mvv pef fef fef25 fef50 fef75 mmef dlco ' +
    'va q w1 w2 w3 w4 bt ct pt ptt inr esr crp map sbp dbp pp co tpr sv rr mv'
  ).split(/\s+/));

  function mathWordAllowed(word) {
    if (word.length <= 2) return true;
    if (word === word.toUpperCase()) return true;
    return MATH_WORD_WHITELIST.has(word.toLowerCase());
  }

  function isFormulaCandidate(raw) {
    let s = raw.trim();
    // drop dangling punctuation / opening brackets that belong to the prose
    s = s.replace(/^[ \t.,;:]+/, '').replace(/[ \t.,;:=+\-−×÷*\/^<>≤≥±]+$/, '');
    while (/[(\[{]$/.test(s)) s = s.slice(0, -1).replace(/\s+$/, '');
    while (/^[)\]}]/.test(s)) s = s.slice(1).replace(/^\s+/, '');
    if (s.length < 5 || s.length > 140) return null;
    if (!s.includes('=')) return null;
    if (/e\.g\.|i\.e\./i.test(s)) return null;
    if (!/[A-Za-z0-9]/.test(s)) return null;
    if (/^[=+\-−×÷*\/^<>≤≥±]/.test(s)) return null;
    // balanced brackets only
    let depth = 0;
    for (const ch of s) {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (depth < 0) return null;
    }
    if (depth !== 0) return null;
    // reject English prose that merely contains an equals sign
    const words = s.match(/[A-Za-z]+/g) || [];
    if (!words.length) return null;
    if (!words.every(mathWordAllowed)) return null;
    if (!/[A-Z]{2,}/.test(s) && !/\d/.test(s)) return null;
    return s;
  }

  function formulaToTex(src) {
    let t = src;
    // upright every multi-letter symbol/unit, escape TeX specials
    t = t.replace(/[A-Za-z]{2,}|[\\{}%&#_$~^]/g, ch => {
      if (/^[A-Za-z]/.test(ch)) return '\\mathrm{' + ch + '}';
      switch (ch) {
        case '\\': return '\\textbackslash{}';
        case '{': return '\\{';
        case '}': return '\\}';
        case '%': return '\\%';
        case '&': return '\\&';
        case '#': return '\\#';
        case '_': return '\\_';
        case '$': return '\\$';
        case '~': return '\\sim';
        case '^': return '\\^{}';
      }
      return ch;
    });
    // superscripts / subscripts
    const sup = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-' };
    t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, m => '^{' + Array.from(m).map(c => sup[c]).join('') + '}');
    const sub = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' };
    t = t.replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, m => '_{' + Array.from(m).map(c => sub[c]).join('') + '}');
    // operators and Greek letters
    const ops = {
      '×': '\\times ', '÷': '\\div ', '·': '\\cdot ', '−': '-', '–': '-', '—': '-',
      '±': '\\pm ', '≤': '\\leq ', '≥': '\\geq ', '→': '\\to ', '↑': '\\uparrow ',
      '↓': '\\downarrow ', '°': '^{\\circ} ', 'µ': '\\mu ', 'μ': '\\mu ',
      'Ω': '\\Omega ', 'π': '\\pi ', 'Δ': '\\Delta '
    };
    t = t.replace(/[×÷·−–—±≤≥→↑↓°µμΩπΔ]/g, ch => ops[ch] || ch);
    t = t.replace(/</g, '\\lt ').replace(/>/g, '\\gt ');
    t = t.replace(/(\d),(\d{3})/g, '$1{,}$2');
    // single-letter units stay upright
    t = t.replace(/(?<![A-Za-z\\])([gLsm])(?![A-Za-z])/g, '\\mathrm{$1}');
    return t.replace(/\s+/g, ' ').trim();
  }

  function makeMathSpan(cls, tex) {
    const span = document.createElement('span');
    span.className = cls;
    span.setAttribute('dir', 'ltr');
    span.textContent = '\\(' + tex + '\\)';
    return span;
  }

  function autoWrapFormulas(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.mt-formula, .auto-math, .mathml-formula, math, .chem, .ltr-inline, .formula-block, mjx-container, code, pre, textarea, script, style, .formula-note, [contenteditable="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.includes('=') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);

    nodes.forEach(node => {
      const text = node.nodeValue;
      let frag = null;
      let last = 0;

      // Keep sentence boundaries so English prose that happens to contain
      // "=" is not swallowed together with a real equation.
      const segments = [];
      const boundary = /[.!?]\s+(?=[A-Z(])/g;
      let segStart = 0;
      let b;
      while ((b = boundary.exec(text))) {
        segments.push([segStart, b.index + 1]);
        segStart = b.index + b[0].length;
      }
      segments.push([segStart, text.length]);

      segments.forEach(([s0, s1]) => {
        const seg = text.slice(s0, s1);
        MATH_RUN_RE.lastIndex = 0;
        let m;
        while ((m = MATH_RUN_RE.exec(seg))) {
          const run = m[0];
          const lead = (run.match(/^[ \t.,;:)\]}]+/) || [''])[0];
          let core = run.slice(lead.length);
          core = core.replace(/^[ \t.,;:]+/, '').replace(/[ \t.,;:=+\-−×÷*\/^<>≤≥±]+$/, '');
          while (/[(\[{]$/.test(core)) core = core.slice(0, -1).replace(/\s+$/, '');
          const formula = isFormulaCandidate(core);
          if (!formula) continue;
          const start = s0 + m.index + run.indexOf(formula);
          if (start < last) continue;
          if (!frag) frag = document.createDocumentFragment();
          if (start > last) frag.appendChild(document.createTextNode(text.slice(last, start)));
          frag.appendChild(makeMathSpan('auto-math', formulaToTex(formula)));
          last = start + formula.length;
        }
      });

      if (frag) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      }
    });
  }

  const CHEM_RE = /(?<![A-Za-z])(?:Na⁺\/K⁺-ATPase|Na⁺-K⁺-ATPase|CaCl₂|KCl|NaCl|NaHCO₃|CaCO₃|H₂CO₃|HbO₂|H₂O|CO₂|O₂|Ca²⁺|Na⁺|K⁺|Cl⁻|Mg²⁺|H⁺|OH⁻|HCO₃⁻|Fe²⁺|Fe³⁺)(?![A-Za-z])/g;

  function wrapChemTokens(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.mt-formula, .auto-math, .mathml-formula, math, .chem, .ltr-inline, .formula-block, mjx-container, code, pre, textarea, script, style, .formula-note, [contenteditable="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return /[²³⁺⁻₂₃]/.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    nodes.forEach(node => {
      const text = node.nodeValue;
      CHEM_RE.lastIndex = 0;
      let m, last = 0, frag = null;
      while ((m = CHEM_RE.exec(text))) {
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const span = document.createElement('span');
        span.className = 'chem';
        span.setAttribute('dir', 'ltr');
        span.textContent = m[0];
        frag.appendChild(span);
        last = m.index + m[0].length;
      }
      if (frag) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      }
    });
  }

  /* ==========================================================================
     BIDI ISOLATION FOR LTR RUNS INSIDE RTL (PERSIAN) TEXT
     --------------------------------------------------------------------------
     Numbers, units and Latin expressions ("25 mm/s", "0.02 s", "RA(−)",
     "[−150° / +210°]" …) must be treated as ONE left-to-right unit. Otherwise
     the Unicode bidi algorithm splits the number from its unit and mirrors
     brackets/signs inside Persian sentences (e.g. "mm/s 25" or "°150−").
     Every LTR run found in RTL text is wrapped in an isolated <span dir="ltr">.
     ========================================================================== */
  const BIDI_STRONG_RE = /[A-Za-z0-9\u06F0-\u06F9\u0660-\u0669\u00B0\u00B1\u00B5\u03BC\u00D7\u00F7\u2212\u2264\u2265\u00B7\u2070-\u209F\u00B2\u00B3\u00B9\u207A\u207B\u2080-\u2089]/;
  const BIDI_CHAR_RE = /[A-Za-z0-9\u06F0-\u06F9\u0660-\u0669\u066A\u066B\u066C\u00B0\u00B1\u00B5\u03BC\u00D7\u00F7\u2212\u2013\u2014\u2192\u2191\u2193\u2264\u2265\u00B7\u2070-\u209F\u00B2\u00B3\u00B9\u207A\u207B\u2080-\u2089.,:;\/%+\-−×÷=<>≤≥±^_°()\[\]{}'’" \t]/;
  const BIDI_SKIP = 'bdi, .td-ltr, .td-en-sub, .ltr-inline, .lang-en, .mt-formula, .auto-math, .mathml-formula, math, .chem, .formula-block, mjx-container, svg, code, pre, textarea, script, style, [dir="ltr"], [contenteditable="true"]';

  function bidiRunStart(text, i) {
    const c = text[i];
    if (BIDI_STRONG_RE.test(c)) return true;
    if (c === '(' || c === '[') {
      return /^[ \t]*[A-Za-z0-9\u06F0-\u06F9+\-−]/.test(text.slice(i + 1, i + 4));
    }
    if ((c === '+' || c === '-' || c === '−') && /[0-9\u06F0-\u06F9\u0660-\u0669]/.test(text[i + 1] || '')) { if (c === '-' && i > 0 && /[\u0600-\u06FF\u200F]/.test(text[i - 1])) return false; return true; }
    // comparison operators are mirrored by the bidi algorithm in RTL text,
    // so keep them inside the LTR run together with their value ("< 0.12 s")
    if (/[<>≤≥]/.test(c)) return true;
    return false;
  }

  // Brackets that are not balanced inside the run belong to the Persian sentence
  function cutUnbalanced(raw) {
    const pairs = { ')': '(', ']': '[', '}': '{' };
    const stack = [];
    for (let k = 0; k < raw.length; k++) {
      const c = raw[k];
      if (c === '(' || c === '[' || c === '{') stack.push({ c, k });
      else if (pairs[c]) {
        if (!stack.length || stack[stack.length - 1].c !== pairs[c]) return raw.slice(0, k);
        stack.pop();
      }
    }
    if (stack.length) return raw.slice(0, stack[0].k);
    return raw;
  }

  function trimBidiRun(run) {
    let r = run;
    for (let guard = 0; guard < 24; guard++) {
      const before = r;
      r = r.replace(/[ \t]+$/, '');
      if (/[.,;:\u066B\u066C]$/.test(r)) { r = r.slice(0, -1); continue; }
      if (/[=\/×÷→\-–—−]$/.test(r)) { r = r.slice(0, -1); continue; }
      const last = r[r.length - 1];
      if (last === '(' || last === '[' || last === '{') { r = r.slice(0, -1); continue; }
      if (last === ')' || last === ']' || last === '}') {
        const open = last === ')' ? '(' : last === ']' ? '[' : '{';
        let bal = 0;
        for (let k = 0; k < r.length; k++) {
          if (r[k] === open) bal++;
          else if (r[k] === last) bal--;
        }
        if (bal < 0) { r = r.slice(0, -1); continue; }
      }
      const first = r[0];
      if (first === '(' || first === '[' || first === '{') {
        const close = first === '(' ? ')' : first === '[' ? ']' : '}';
        let bal = 0;
        for (let k = 0; k < r.length; k++) {
          if (r[k] === first) bal++;
          else if (r[k] === close) bal--;
        }
        if (bal > 0) { r = r.slice(1).replace(/^[ \t]+/, ''); continue; }
      }
      if (r === before) break;
    }
    return r;
  }

  function fixBidi(root) {
    if (!root || state.editMode) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest(BIDI_SKIP)) return NodeFilter.FILTER_REJECT;
        const val = node.nodeValue || '';
        if (val.includes('$') && /\$[^$]+\$/.test(val)) return NodeFilter.FILTER_REJECT;
        return (BIDI_STRONG_RE.test(val) || /[<>≤≥]/.test(val)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);

    nodes.forEach(node => {
      const text = node.nodeValue;
      const len = text.length;
      let i = 0, last = 0, parts = null;
      while (i < len) {
        if (!bidiRunStart(text, i)) { i++; continue; }
        let j = i;
        if (/[<>≤≥]/.test(text[i])) {
          // isolate only the operator so RTL keeps "< value" in reading order
          j = i + 1;
          if (text[j] === '=') j++;
        } else {
          while (j < len && BIDI_CHAR_RE.test(text[j])) j++;
        }
        let raw = cutUnbalanced(text.slice(i, j));
        j = i + raw.length;
        const run = trimBidiRun(raw);
        if (!run || (!BIDI_STRONG_RE.test(run) && !/[<>≤≥]/.test(run))) { i++; continue; }
        const runStart = i + raw.indexOf(run);
        if (!parts) parts = [];
        if (runStart > last) parts.push(document.createTextNode(text.slice(last, runStart)));
        const span = document.createElement('span');
        span.className = run.length <= 24 ? 'ltr-inline' : 'ltr-inline ltr-flow';
        span.setAttribute('dir', 'ltr');
        span.textContent = run;
        parts.push(span);
        last = runStart + run.length;
        i = Math.max(j, last);
      }
      if (parts) {
        if (last < len) parts.push(document.createTextNode(text.slice(last)));
        const frag = document.createDocumentFragment();
        parts.forEach(p => frag.appendChild(p));
        node.parentNode.replaceChild(frag, node);
      }
    });
    lockParens(root);
  }

  // Parentheses wrapping an inline-block formula/term (e.g. "(pKa ≈ 3.7)")
  // must never be split from it by a line break. Wrap the paren and the adjacent
  // inline unit in a nowrap span (direction is inherited, so RTL parentheses
  // still mirror and sit on the correct side of the formula). Also climbs through
  // inline wrappers like <strong> so "(حدود <strong>8</strong>)" is covered too.
  function lockParens(root) {
    if (!root || !root.querySelectorAll) return;
    const OPEN_RE = /[(\[]\s*$/;
    const CLOSE_RE = /^\s*[)\]]/;
    const INLINE_TAGS = /^(STRONG|B|EM|I|SPAN|A|U|S|SUP|SUB|MARK|SMALL|CODE|ABBR|CITE|Q|DEL|INS|FONT|LABEL)$/;
    const isInlineWrapper = node => {
      if (!node || node.nodeType !== 1 || !INLINE_TAGS.test(node.tagName)) return false;
      if (node.classList.contains('lang-fa') || node.classList.contains('lang-en') ||
          node.classList.contains('ltr-inline') || node.classList.contains('paren-lock') ||
          node.classList.contains('gallery-fig-tag')) return false;
      return getComputedStyle(node).display === 'inline';
    };
    const prevContent = node => {
      let p = node.previousSibling;
      while (p) {
        if (p.nodeType === 3) { if (p.nodeValue.trim()) return p; }
        else if (p.nodeType === 1) return p;
        p = p.previousSibling;
      }
      return null;
    };
    const nextContent = node => {
      let n = node.nextSibling;
      while (n) {
        if (n.nodeType === 3) { if (n.nodeValue.trim()) return n; }
        else if (n.nodeType === 1) return n;
        n = n.nextSibling;
      }
      return null;
    };
    const wrapUnit = (unit, openTxt, openIdx, closeTxt, closeEnd) => {
      const parent = unit.parentNode;
      if (!parent || parent.nodeType !== 1) return;
      // Never turn a long prose wrapper into one unbreakable line.
      if (unit.textContent.length > 100 || unit.querySelector('p,ul,ol,div,table')) return;
      const lock = document.createElement('span');
      lock.className = 'paren-lock';
      parent.insertBefore(lock, unit);
      if (openTxt && openIdx >= 0) {
        const openText = openTxt.nodeValue.slice(openIdx);
        openTxt.nodeValue = openTxt.nodeValue.slice(0, openIdx);
        if (!openTxt.nodeValue) openTxt.remove();
        lock.appendChild(document.createTextNode(openText));
      }
      lock.appendChild(unit);
      if (closeTxt && closeEnd > 0) {
        const closeText = closeTxt.nodeValue.slice(0, closeEnd);
        closeTxt.nodeValue = closeTxt.nodeValue.slice(closeEnd);
        if (!closeTxt.nodeValue) closeTxt.remove();
        lock.appendChild(document.createTextNode(closeText));
      }
    };
    const els = Array.from(root.querySelectorAll('.mt-formula, .auto-math, .mathml-formula, .ltr-inline, .chem'));
    els.forEach(el => {
      if (!el.isConnected || el.closest('.paren-lock')) return;
      // Nearest "(" before the element (direct sibling or just outside inline wrappers)
      let openUnit = null, openTxt = null, openIdx = -1;
      let cur = el;
      while (cur && cur.parentNode && cur.parentNode.nodeType === 1) {
        const prev = prevContent(cur);
        if (prev) {
          if (prev.nodeType === 3) {
            const m = OPEN_RE.exec(prev.nodeValue);
            if (m) { openUnit = cur; openTxt = prev; openIdx = m.index; }
          }
          break;
        }
        const parent = cur.parentNode;
        if (!isInlineWrapper(parent)) break;
        cur = parent;
      }
      // Nearest ")" after the element
      let closeUnit = null, closeTxt = null, closeEnd = -1;
      cur = el;
      while (cur && cur.parentNode && cur.parentNode.nodeType === 1) {
        const next = nextContent(cur);
        if (next) {
          if (next.nodeType === 3) {
            const m = CLOSE_RE.exec(next.nodeValue);
            if (m) { closeUnit = cur; closeTxt = next; closeEnd = m[0].length; }
          }
          break;
        }
        const parent = cur.parentNode;
        if (!isInlineWrapper(parent)) break;
        cur = parent;
      }
      if (!openUnit && !closeUnit) return;
      if (openUnit && closeUnit && openUnit === closeUnit) {
        wrapUnit(openUnit, openTxt, openIdx, closeTxt, closeEnd);
      } else {
        if (openUnit) wrapUnit(openUnit, openTxt, openIdx, null, -1);
        if (closeUnit) wrapUnit(closeUnit, null, -1, closeTxt, closeEnd);
      }
    });
  }

  function wrapDollarMath(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.mt-formula, .auto-math, .mathml-formula, math, .chem, .ltr-inline, mjx-container, code, pre, textarea, script, style, [contenteditable="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && /\$|\\\(|\\\[/.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    nodes.forEach(node => {
      const text = node.nodeValue;
      // Isolate every explicit formula before automatic formula/bidi handling.
      const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;
      let m, last = 0, frag = null;
      while ((m = re.exec(text))) {
        const display = m[1] !== undefined || m[3] !== undefined;
        const tex = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
        if (!tex) continue;
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const formula = makeMathSpan('mt-formula', tex);
        if (display) {
          formula.classList.add('display-formula');
          formula.textContent = '\\[' + tex + '\\]';
        }
        frag.appendChild(formula);
        last = m.index + m[0].length;
      }
      if (frag) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      }
    });
  }

  // MathJax 4 is loaded lazily from an online CDN when a page contains
  // equations. It supports TeX/LaTeX and MathML (including MathType-exported
  // Presentation MathML), and renders them as SVG for consistent display.
  let mathJaxLoadPromise = null;
  let mathTypesetQueue = Promise.resolve();

  function ensureMathJax() {
    if (mathJaxLoadPromise) return mathJaxLoadPromise;

    mathJaxLoadPromise = new Promise((resolve, reject) => {
      const finish = () => {
        const mj = window.MathJax;
        if (!mj || !mj.startup || !mj.startup.promise || typeof mj.typesetPromise !== 'function') {
          reject(new Error('MathJax did not initialize correctly'));
          return;
        }
        mj.startup.promise.then(() => resolve(mj)).catch(reject);
      };

      if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
        finish();
        return;
      }

      const sources = [
        'js/portal-mathjax.js',
        'https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-svg.js',
        'https://cdnjs.cloudflare.com/ajax/libs/mathjax/4.0.0/tex-mml-svg.js'
      ];

      const loadSource = index => {
        if (index >= sources.length) {
          reject(new Error('MathJax CDNs could not be reached'));
          return;
        }
        const script = document.createElement('script');
        script.src = sources[index];
        script.async = true;
        script.onload = finish;
        script.onerror = () => {
          script.remove();
          loadSource(index + 1);
        };
        document.head.appendChild(script);
      };

      loadSource(0);
    }).catch(err => {
      mathJaxLoadPromise = null;
      throw err;
    });

    return mathJaxLoadPromise;
  }

  // Wrap MathML from MathType or other equation editors so its original
  // source can be restored before content is saved in the authoring view.
  function wrapMathML(root) {
    if (!root || !root.querySelectorAll) return;
    Array.from(root.querySelectorAll('math')).forEach(math => {
      if (math.closest('.mathml-formula')) return;
      const parent = math.parentNode;
      if (!parent) return;
      const wrapper = document.createElement('span');
      wrapper.className = 'mathml-formula';
      wrapper.setAttribute('dir', 'ltr');
      parent.insertBefore(wrapper, math);
      wrapper.appendChild(math);
    });
  }

  function preserveMathMLSource(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.mathml-formula').forEach(wrapper => {
      const math = wrapper.querySelector('math');
      if (math && !wrapper.dataset.mathmlSource) {
        wrapper.dataset.mathmlSource = math.outerHTML;
      }
    });
  }

  function wrapTexDelimiters(root) {
    if (!root || !root.querySelectorAll) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.mt-formula, .auto-math, .mathml-formula, math, mjx-container, code, pre, textarea, script, style, [contenteditable="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return /\\\(|\\\[/.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);

    const texPattern = /\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g;
    nodes.forEach(textNode => {
      const text = textNode.nodeValue || '';
      texPattern.lastIndex = 0;
      let match, last = 0, fragment = null;
      while ((match = texPattern.exec(text))) {
        if (!fragment) fragment = document.createDocumentFragment();
        if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
        const span = document.createElement('span');
        span.className = 'mt-formula';
        span.setAttribute('dir', 'ltr');
        span.textContent = match[0];
        fragment.appendChild(span);
        last = match.index + match[0].length;
      }
      if (fragment) {
        if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
        textNode.parentNode.replaceChild(fragment, textNode);
      }
    });
  }

  function typesetMath(root, force) {
    if (state.editMode && !force) return;
    const target = root || $('#atlasMain');
    if (!target) return;
    wrapMathML(target);
    wrapTexDelimiters(target);
    wrapDollarMath(target);
    autoWrapFormulas(target);
    wrapChemTokens(target);
    fixBidi(target);
    if (!target.querySelector('.mt-formula, .auto-math, .mathml-formula, math')) return;

    ensureMathJax().then(mj => {
      if (!mj) return; // MathJax disabled: formulas keep the non-MathJax rendering
      mathTypesetQueue = mathTypesetQueue.catch(() => {}).then(() => {
        if (!target.isConnected) return;
        preserveMathMLSource(target);
        target.querySelectorAll('.mt-formula, .auto-math').forEach(el => {
          if (el.querySelector('mjx-container')) return;
          const src = el.textContent.trim();
          if (src) el.setAttribute('data-tex', src);
        });
        return mj.typesetPromise([target]);
      }).then(() => {
        if (target.isConnected) fixBidi(target);
      }).catch(err => {
        console.warn('[neurophysio-portal] MathJax typeset failed:', err);
      });
    }).catch(err => {
      console.warn('[neurophysio-portal] MathJax unavailable:', err);
    });
  }

  function untypesetMath(root) {
    const scope = root || document;
    scope.querySelectorAll('.mathml-formula[data-mathml-source]').forEach(wrapper => {
      const source = wrapper.dataset.mathmlSource;
      if (source && wrapper.querySelector('mjx-container')) {
        wrapper.innerHTML = source;
      }
      delete wrapper.dataset.mathmlSource;
    });
    scope.querySelectorAll('.mt-formula, .auto-math').forEach(el => {
      const src = el.getAttribute('data-tex');
      if (src && el.querySelector('mjx-container')) {
        el.textContent = src;
        el.removeAttribute('data-tex');
      }
    });
  }


  // ---------- Toast ----------
  function toast(msg) {
    const c = $('#toastContainer');
    if (!c) return;
    const el = document.createElement('div');
    el.className = 'toast-item';
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 250ms'; }, 2600);
    setTimeout(() => el.remove(), 2900);
  }

  // ---------- Helpers ----------
  function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function escapeHtmlBasic(str) {
    return String(str || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  }

  function markdownInline(str) {
    const codes = [];
    let out = escapeHtmlBasic(str);
    out = out.replace(/`([^`]+)`/g, (_, code) => {
      codes.push('<code>' + code + '</code>');
      return '\u0000CODE' + (codes.length - 1) + '\u0000';
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codes[Number(idx)] || '');
    return out;
  }

  function markdownToHtml(md) {
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    const out = [];
    let para = [];
    let listType = null;
    const flushPara = () => {
      if (para.length) { out.push('<p>' + para.map(markdownInline).join('<br>') + '</p>'); para = []; }
    };
    const closeList = () => {
      if (listType) { out.push('</' + listType + '>'); listType = null; }
    };
    lines.forEach(rawLine => {
      const line = rawLine.replace(/\s+$/, '');
      if (!line.trim()) { flushPara(); closeList(); return; }
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        flushPara(); closeList();
        const lvl = Math.min(4, Math.max(2, hm[1].length + 1));
        out.push('<h' + lvl + '>' + markdownInline(hm[2].trim()) + '</h' + lvl + '>');
        return;
      }
      const ul = line.match(/^\s*[-*+]\s+(.+)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (ul || ol) {
        flushPara();
        const want = ul ? 'ul' : 'ol';
        if (listType !== want) { closeList(); listType = want; out.push('<' + want + '>'); }
        out.push('<li>' + markdownInline((ul || ol)[1]) + '</li>');
        return;
      }
      if (/^\s*>\s?/.test(line)) {
        flushPara(); closeList();
        out.push('<blockquote>' + markdownInline(line.replace(/^\s*>\s?/, '')) + '</blockquote>');
        return;
      }
      if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
        flushPara(); closeList();
        out.push('<hr>');
        return;
      }
      closeList();
      para.push(line.trim());
    });
    flushPara(); closeList();
    return out.join('\n');
  }

  function getOrderedModuleIds() {
    const mods = window.PORTAL_MODULES || {};
    return Object.keys(mods).sort((a, b) => (mods[a].order || 99) - (mods[b].order || 99));
  }

  // ---------- Lazy module loading ----------
  const moduleLoadPromises = {};

  function isModuleLoaded(modId) {
    const mod = window.PORTAL_MODULES && window.PORTAL_MODULES[modId];
    return !!(mod && mod.data);
  }

  function ensureModuleLoaded(modId) {
    if (isModuleLoaded(modId)) return Promise.resolve();
    if (moduleLoadPromises[modId]) return moduleLoadPromises[modId];
    const mod = window.PORTAL_MODULES && window.PORTAL_MODULES[modId];
    if (!mod || !mod.dataFile) {
      return Promise.reject(new Error('No data file for module: ' + modId));
    }
    moduleLoadPromises[modId] = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = mod.dataFile;
      script.async = true;
      script.onload = () => {
        script.remove();
        try { adaptGiModules(); } catch (e) { delete moduleLoadPromises[modId]; reject(e); return; }
        if (isModuleLoaded(modId)) resolve();
        else { delete moduleLoadPromises[modId]; reject(new Error('Module failed to register: ' + modId)); }
      };
      script.onerror = () => {
        script.remove();
        delete moduleLoadPromises[modId];
        reject(new Error('Failed to load module script: ' + mod.dataFile));
      };
      document.head.appendChild(script);
    });
    return moduleLoadPromises[modId];
  }

  let moduleLoadingTimer = null;
  function showModuleLoading(show) {
    const overlay = $('#moduleLoadingOverlay');
    if (!overlay) return;
    clearTimeout(moduleLoadingTimer);
    if (show) {
      // Small delay avoids a flicker when the module is already cached.
      moduleLoadingTimer = setTimeout(() => overlay.classList.remove('hidden'), 100);
    } else {
      overlay.classList.add('hidden');
    }
  }

  async function getModuleData(modId) {
    let base = window.PORTAL_MODULES && window.PORTAL_MODULES[modId];
    if (!base) return null;
    if (window.PUBLISHED_PORTAL_STATES && window.PUBLISHED_PORTAL_STATES[modId]) {
      return deepClone(window.PUBLISHED_PORTAL_STATES[modId]);
    }
    if (!base.data) {
      await ensureModuleLoaded(modId);
      base = window.PORTAL_MODULES[modId];
      if (!base || !base.data) return null;
    }
    if (IS_PUBLIC) return deepClone(base.data);
    const saved = await readEntryAsync(STORAGE_PREFIX + 'mod_' + modId);
    if (saved) return deepClone(saved);
    return deepClone(base.data);
  }

  function saveModuleData(modId, data) {
    const key = STORAGE_PREFIX + 'mod_' + modId;
    const st = $('#editSaveStatus');
    if (st) st.textContent = 'در حال ذخیره…';
    persistEntry(key, data).then(ok => {
      if (st) {
        st.textContent = ok ? 'ذخیره شد ✓' : 'ذخیره ناموفق ✕';
        setTimeout(() => { if (st) st.textContent = ''; }, 2000);
      }
      if (!ok) {
        toast('ذخیره‌سازی در حافظهٔ مرورگر ناموفق بود. برای حفظ اطلاعات از دکمهٔ «دانلود پشتیبان» استفاده کنید.');
      }
      updateStorageUsage();
    });
  }

  let currentData = null;

  // ---------- Theme & Language ----------
  // English completeness: content is written fully bilingual and EN mode
  // must NEVER show Persian text as a substitute for a missing translation
  // (that would hide incomplete translation from students). Instead,
  // warnMissingEnglishBlocks() flags any block that has .lang-fa content
  // but no non-empty .lang-en counterpart with data-missing-english and
  // logs a developer console warning, so the gap is fixed before release.
  // Completely empty blocks are hidden so they leave no blank space.
  // Called from applyLang (init + every language switch) and via
  // afterRender() at the end of every render/openModule path.
  const MISSING_ENGLISH_SELECTOR = [
    '.bi-block', '.blk-paragraph', '.blk-heading', '.blk-list > li',
    '.med-list > li', '.med-olist > li', '.callout', '.warning-box',
    '.olumpaye-box', '.exam-tip-box', '.clinical-box', '.blk-callout',
    '.blk-callout-title', '.blk-callout-body', '.atlas-table th',
    '.atlas-table td', '.summary-card', '.summary-card-head',
    '.summary-bullets > li', '.summary-card-box',
    '.quiz-card', '.quiz-card-item', '.quiz-q-text', '.quiz-opt-body',
    '.quiz-exp-box', '.quiz-exp-body', '.quiz-exp-titles',
    '.gallery-fig-tag', '.gallery-cap-text', '.gallery-info-panel',
    '#lightboxTitle', '#lightboxCaption', '.chapter-titles',
    '.spread-subheading', '.hero-title', '.hero-lead', '.pmod-desc',
    '.toc-list li', '.markdown-content', '.content-block'
  ].join(', ');

  function warnMissingEnglishBlocks(root) {
    const scope = (root && root.querySelectorAll) ? root : document;
    const hasText = (el, sel) => Array.from(el.querySelectorAll(sel))
      .some(n => (n.textContent || '').trim() || n.querySelector('img, svg, table'));
    const newlyMissing = [];
    const check = el => {
      // Inside an opposite-language ancestor the block is already governed
      // by that ancestor; an element that IS .lang-fa is still checked.
      const parent = el.parentElement;
      if (parent && parent.closest('.lang-fa, .lang-en')) {
        el.removeAttribute('data-missing-english');
        return;
      }
      const selfFa = el.classList.contains('lang-fa') && (el.textContent || '').trim();
      // Paired-block layout (a .lang-fa block immediately beside its
      // .lang-en twin) is fully translated, not missing.
      const siblingEn = selfFa && [el.nextElementSibling, el.previousElementSibling]
        .some(sib => sib && sib.classList.contains('lang-en') && (sib.textContent || '').trim());
      const missing = (selfFa || hasText(el, '.lang-fa')) && !hasText(el, '.lang-en') && !siblingEn;
      if (missing) {
        if (!el.hasAttribute('data-missing-english')) newlyMissing.push(el);
        el.setAttribute('data-missing-english', 'true');
      } else {
        el.removeAttribute('data-missing-english');
      }
      const isEmpty = !(el.textContent || '').trim() &&
        !el.querySelector('img, svg, table, video, input, button');
      el.classList.toggle('is-empty-block', isEmpty);
    };
    if (scope !== document && scope.matches && scope.matches(MISSING_ENGLISH_SELECTOR)) check(scope);
    scope.querySelectorAll(MISSING_ENGLISH_SELECTOR).forEach(check);
    if (newlyMissing.length) {
      console.warn(
        '[neurophysio] Missing English translation in ' + newlyMissing.length +
        ' block(s); Persian is NOT shown as a fallback in EN mode. ' +
        'Fix before release. First blocks:',
        newlyMissing.slice(0, 5).map(el => (el.textContent || '').trim().slice(0, 80))
      );
    }
  }

  // Run after every render: missing-translation dev warning + localized
  // attributes (tooltips/aria-labels of freshly created buttons).
  function afterRender(root) {
    warnMissingEnglishBlocks(root || document);
    localizeAttributes(state.langMode);
  }

  function applyLang(mode) {
    state.langMode = mode;
    document.documentElement.setAttribute('data-lang-mode', mode);
    document.documentElement.setAttribute('dir', mode === 'en' ? 'ltr' : 'rtl');
    document.documentElement.setAttribute('lang', mode === 'en' ? 'en' : 'fa');
    localStorage.setItem(STORAGE_PREFIX + 'lang', mode);
    $$('[data-lang-switch]').forEach(b => b.classList.toggle('active', b.dataset.langSwitch === mode));
    localizeAttributes(mode);
    warnMissingEnglishBlocks(document);
    refreshLocalizedFigures();
  }

  // Tooltips/placeholders written as "فارسی / English" cannot be split by CSS.
  // Pick the side that matches the current language mode instead.
  function localizeAttributes(mode) {
    const score = s => [
      (s.match(/[\u0600-\u06FF]/g) || []).length,
      (s.match(/[A-Za-z]/g) || []).length,
    ];
    ['title', 'placeholder', 'aria-label'].forEach(attr => {
      document.querySelectorAll(`[${attr}]`).forEach(el => {
        const storeKey = `data-raw-${attr}`;
        const raw = el.getAttribute(storeKey) || el.getAttribute(attr);
        if (!raw || !raw.includes(' / ')) return;
        if (!el.getAttribute(storeKey)) el.setAttribute(storeKey, raw);
        if (mode === 'bilingual') { el.setAttribute(attr, raw); return; }
        const parts = raw.split(' / ');
        let best = parts[0], bestScore = -Infinity;
        parts.forEach(part => {
          const [fa, en] = score(part);
          const val = mode === 'fa' ? fa - en : en - fa;
          if (val > bestScore) { bestScore = val; best = part; }
        });
        el.setAttribute(attr, best);
      });
    });
  }

  function applyTheme(mode) {
    state.themeMode = mode;
    localStorage.setItem(STORAGE_PREFIX + 'theme', mode);
    let resolved = mode;
    if (mode === 'auto') {
      resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', resolved);
    $$('[data-theme-switch]').forEach(b => b.classList.toggle('active', b.dataset.themeSwitch === mode));
  }

  // ---------- Homepage Rendering ----------
  function buildWinterCardDecor(idx) {
    // Snow-capped winter cards on all modules
    const snowPath = (idx % 2 === 0)
      ? `<path class="snow-fill-shade" d="M0 13 Q35 2 75 11 T155 9 T235 12 T315 8 T400 13 L400 18 Q365 25 330 16 Q295 26 260 17 Q215 24 175 15 Q130 25 90 16 Q45 24 0 17 Z"/>
         <path class="snow-fill-main" d="M0 11 Q35 0 75 9 T155 7 T235 10 T315 6 T400 11 L400 15 Q365 21 330 13 Q295 22 260 14 Q215 20 175 12 Q130 21 90 13 Q45 20 0 14 Z"/>
         <path class="snow-icicle" d="M58 17 L62 27 L66 17 Z M188 15 L191 25 L195 15 Z M336 16 L340 27 L344 16 Z"/>`
      : `<path class="snow-fill-shade" d="M0 12 Q45 3 95 11 T195 8 T295 12 T400 10 L400 17 Q355 24 310 15 Q265 25 220 16 Q170 25 125 15 Q65 24 0 16 Z"/>
         <path class="snow-fill-main" d="M0 10 Q45 1 95 9 T195 6 T295 10 T400 8 L400 14 Q355 20 310 12 Q265 21 220 13 Q170 21 125 12 Q65 20 0 13 Z"/>
         <path class="snow-icicle" d="M96 15 L99 26 L103 15 Z M264 17 L268 27 L272 17 Z"/>`;
    return {
      cls: 'winter-card-snow',
      badgeIcon: '❄️',
      html: `
        <span class="winter-snow-cap" aria-hidden="true">
          <svg viewBox="0 0 400 30" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${snowPath}</svg>
        </span>
        <span class="winter-flake-corner" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M16 3v26M3 16h26M6.8 6.8l18.4 18.4M25.2 6.8L6.8 25.2"/>
            <path d="M13 6l3 3 3-3M13 26l3-3 3 3M6 13l3 3-3 3M26 13l-3 3 3 3"/>
          </svg>
        </span>
      `
    };
  }

  function renderHomepage() {
    const grid = $('#portalModulesGrid');
    if (!grid) return;
    grid.innerHTML = '';
    const ids = getOrderedModuleIds();
    ids.forEach((id, idx) => {
      const mod = window.PORTAL_MODULES[id];
      const qCount = (mod.quiz || []).length || mod.quizCount || 0;
      const chCount = (mod.data && mod.data.chapters) ? mod.data.chapters.length : (mod.sectionCount || mod.chapterCount || 0);
      const winter = buildWinterCardDecor(idx);
      const card = document.createElement('article');
      card.className = `portal-mod-card ${winter.cls}`;
      card.setAttribute('data-mod', id);
      if (mod.category) card.setAttribute('data-cat', mod.category);
      card.innerHTML = `
        ${winter.html}
        <div>
          <div class="pmod-top">
            <span class="pmod-icon" aria-hidden="true">${mod.icon || giIconMarkup(id)}</span>
            <span class="pmod-status">
              <span aria-hidden="true">${winter.badgeIcon} </span>
              <span class="lang-fa">مبحث ${idx + 1}</span>
              <span class="lang-en">Module ${idx + 1}</span>
            </span>
          </div>
          <h3 class="pmod-title-fa lang-fa">${mod.titleFa}</h3>
          <p class="pmod-title-en lang-en">${mod.titleEn}</p>
          <p class="pmod-desc">
            <span class="lang-fa">${mod.descFa || ''}</span>
            <span class="lang-en">${mod.descEn || ''}</span>
          </p>
          <div class="pmod-meta-pills">
            <span class="pmod-meta-pill">
              <span class="lang-fa">${chCount} بخش آموزشی</span>
              <span class="lang-en">${chCount} Sections</span>
            </span>
            <span class="pmod-meta-pill">
              <span class="lang-fa">خلاصه شب‌امتحانی</span>
              <span class="lang-en">Exam Summary</span>
            </span>
            <span class="pmod-meta-pill">
              <span class="lang-fa">${qCount} سؤال چهارگزینه‌ای</span>
              <span class="lang-en">${qCount} MCQs</span>
            </span>
          </div>
        </div>
        <div class="pmod-actions">
          <button type="button" class="pmod-btn main-open" data-open-mod="${id}">
            <span class="lang-fa">📖 ورود به جزوه</span>
            <span class="lang-en">📖 Open Guide</span>
          </button>
          <button type="button" class="pmod-btn" data-open-mod="${id}" data-open-target="ne-summary-section">
            <span class="lang-fa">⚡ خلاصه</span>
            <span class="lang-en">⚡ Summary</span>
          </button>
          <button type="button" class="pmod-btn" data-open-mod="${id}" data-open-target="ne-quiz-section">
            <span class="lang-fa">📝 آزمون (${qCount})</span>
            <span class="lang-en">📝 Quiz (${qCount})</span>
          </button>
          <a href="mindmap.html?mod=${id}" target="_blank" rel="noopener" class="pmod-btn mindmap-btn" title="باز کردن مایندمپ مبحث در تب جدید">
            <span class="lang-fa">🧠 مایندمپ</span>
            <span class="lang-en">🧠 Mindmap</span>
          </a>
          <a href="exports/neurophysiology-ch${String(idx + 1).padStart(2, '0')}.pdf" download class="pmod-btn pdf-btn" title="چاپ / دانلود PDF همین مبحث (بدون نمونه سؤال)">
            <span class="lang-fa">🖨️ چاپ / PDF مبحث</span>
            <span class="lang-en">🖨️ Print / Module PDF</span>
          </a>
        </div>
      `;
      grid.appendChild(card);
    });
    fixBidi(grid);
    afterRender(grid);
  }

  // ---------- Navigation: Home vs Module (with Browser History API) ----------
  let openModuleToken = 0;
  let lightboxHistoryActive = false;

  function safePushHistory(stateObj, hashStr) {
    try {
      const targetHash = hashStr.startsWith('#') ? hashStr : ('#' + hashStr);
      if (window.location.hash === targetHash && window.history.state &&
          window.history.state.view === stateObj.view &&
          window.history.state.modId === stateObj.modId &&
          window.history.state.targetId === stateObj.targetId) {
        return;
      }
      window.history.pushState(stateObj, '', targetHash);
    } catch (e) { /* ignore restricted history contexts */ }
  }

  function safeReplaceHistory(stateObj, hashStr) {
    try {
      const targetHash = hashStr.startsWith('#') ? hashStr : ('#' + hashStr);
      window.history.replaceState(stateObj, '', targetHash);
    } catch (e) { /* ignore */ }
  }

  function parseRouteHash(rawHash) {
    const clean = String(rawHash || '').replace(/^#/, '').trim();
    if (!clean || clean === 'home') return { view: 'home', modId: null, targetId: null };
    const slashIdx = clean.indexOf('/');
    const first = slashIdx >= 0 ? clean.slice(0, slashIdx) : clean;
    const rest = slashIdx >= 0 ? clean.slice(slashIdx + 1) : null;
    if (window.PORTAL_MODULES && window.PORTAL_MODULES[first]) {
      return { view: 'module', modId: first, targetId: rest || null };
    }
    return { view: 'home', modId: null, targetId: null };
  }

  function goHome(opts) {
    const fromPopstate = !!(opts && opts.fromPopstate);
    if (!fromPopstate && state.activeModId) {
      safePushHistory({ view: 'home', modId: null, targetId: null }, '#home');
    }
    closeLightbox({ fromPopstate: true });
    openModuleToken++;
    showModuleLoading(false);
    if (state.editMode) toggleEditMode(false);
    state.activeModId = null;
    currentData = null;
    document.body.classList.add('on-home');
    document.body.classList.remove('sidebar-open');
    $('#sidebarBackdrop').classList.add('hidden');
    $('#headerBrandFa').textContent = 'پورتال فیزیولوژی اعصاب';
    $('#headerBrandFa').title = 'پورتال فیزیولوژی اعصاب';
    $('#headerBrandEn').textContent = 'Neurophysiology Portal';
    $('#headerBrandEn').title = 'Neurophysiology Portal';
    document.title = 'فیزیولوژی اعصاب | Neurophysiology';
    afterRender(document);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function openModule(modId, targetId, opts) {
    const fromPopstate = !!(opts && opts.fromPopstate);
    const mod = window.PORTAL_MODULES[modId];
    if (!mod) return;
    if (state.editMode) toggleEditMode(false);
    const token = ++openModuleToken;
    showModuleLoading(true);
    try {
      await ensureModuleLoaded(modId);
    } catch (err) {
      console.warn('[neurophysio-portal] module load failed:', err);
      if (token === openModuleToken) {
        showModuleLoading(false);
        toast('بارگذاری مبحث ناموفق بود؛ اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.');
      }
      return;
    }
    if (token !== openModuleToken) return; // another module/home was opened meanwhile
    ensureMathJax().catch(() => {});

    const freshMod = window.PORTAL_MODULES[modId] || mod;
    const data = await getModuleData(modId);
    if (!data || token !== openModuleToken) { showModuleLoading(false); return; }

    state.activeModId = modId;
    currentData = data;
    state.quizAnswers = {};
    state.quizFilter = 'all';
    clearSearch();
    document.body.classList.remove('on-home');
    $('#headerBrandFa').textContent = freshMod.titleFa;
    $('#headerBrandFa').title = freshMod.titleFa;
    $('#headerBrandEn').textContent = freshMod.titleEn;
    $('#headerBrandEn').title = freshMod.titleEn;
    document.title = `${freshMod.titleFa} | فیزیولوژی اعصاب`;

    if (!fromPopstate) {
      const hashStr = '#' + modId + (targetId ? '/' + targetId : '');
      safePushHistory({ view: 'module', modId, targetId: targetId || null }, hashStr);
    }

    renderModuleHero(freshMod, currentData);
    renderChapters(currentData);
    renderYoutubeVideos(freshMod);
    renderSummary(freshMod);
    renderQuiz(freshMod);
    renderTOC(currentData, freshMod);
    afterRender(document); // openModule: dev-warn on missing English in the fresh DOM
    loadStudyPenStrokes(modId);
    showModuleLoading(false);

    setTimeout(() => {
      if (targetId) {
        const el = document.getElementById(targetId);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      updateReadingProgress();
    }, 60);
  }

  function renderModuleHero(mod, data) {
    const meta = data.meta || {};
    $('#heroTitle').innerHTML = `
      <span class="lang-fa">${meta.titleFa || mod.titleFa}</span>
      <span class="lang-en">${meta.titleEn || mod.titleEn}</span>
    `;
    $('#heroLead').innerHTML = `
      <span class="lang-fa">${meta.leadFa || mod.descFa || ''}</span>
      <span class="lang-en">${meta.leadEn || mod.descEn || ''}</span>
    `;
    const chCount = (data.chapters || []).length;
    const qCount = (mod.quiz || []).length;
    $('#qnavSectionBadge').innerHTML = `<span class="lang-fa">${chCount} بخش دوزبانه</span><span class="lang-en">${chCount} Bilingual Sections</span>`;
    $('#qnavQuizBadge').innerHTML = `<span class="lang-fa">${qCount} تست لینک‌دار</span><span class="lang-en">${qCount} Linked MCQs</span>`;
    if (data.chapters && data.chapters[0]) {
      $('#qnavStartGuide').setAttribute('href', '#' + data.chapters[0].id);
    }
    const mmCard = $('#qnavMindmapCard');
    if (mmCard && mod && mod.id) {
      mmCard.setAttribute('href', 'mindmap.html?mod=' + encodeURIComponent(mod.id));
    }
    const pdfCard = $('#qnavPdfCard');
    if (pdfCard && mod) {
      const num = Number(mod.number || String(mod.id || '').replace(/\D/g, '')) || 1;
      pdfCard.setAttribute('href', 'exports/neurophysiology-ch' + String(num).padStart(2, '0') + '.pdf');
      const hdrPdf = document.getElementById('chapterPdfLink');
      if (hdrPdf) hdrPdf.setAttribute('href', 'exports/neurophysiology-ch' + String(num).padStart(2, '0') + '.pdf');
    }
    // Neutral module footer: module title only (no instructor/author repeat;
    // credits live once, on the home page).
    $('#moduleFooterText').innerHTML = `
      <span class="lang-fa">${mod.titleFa} • پورتال فیزیولوژی اعصاب</span>
      <span class="lang-en">${mod.titleEn} • Neurophysiology Portal</span>
    `;
    fixBidi($('#atlasHero'));
    afterRender($('#atlasHero'));
  }

  // ---------- TOC Sidebar ----------
  function renderTOC(data, mod) {
    const list = $('#tocList');
    if (!list) return;
    list.innerHTML = '';
    (data.chapters || []).forEach((ch, i) => {
      const li = document.createElement('li');
      const idx = ch.indexLabel || String(i + 1).padStart(2, '0');
      let subHtml = '';
      if (ch.spreads && ch.spreads.length && !(ch.spreads.length === 1 && ch.spreads[0].hideHeader)) {
        subHtml = '<ul class="toc-sublist">' + ch.spreads.map(sp => `
          <li><a class="toc-sublink" href="#${sp.id}">
            <span class="lang-fa">${sp.num} ${sp.titleFa}</span>
            <span class="lang-en">${sp.num} ${sp.titleEn}</span>
          </a></li>
        `).join('') + '</ul>';
      }
      li.innerHTML = `
        <a class="toc-link" href="#${ch.id}">
          <span class="toc-num">${idx}</span>
          <span class="toc-text">
            <span class="lang-fa">${ch.titleFa}</span>
            <span class="toc-en lang-en">${ch.titleEn}</span>
          </span>
        </a>
        ${subHtml}
      `;
      list.appendChild(li);
    });

    const div = document.createElement('div');
    div.className = 'toc-divider';
    list.appendChild(div);

    const sumLink = document.createElement('a');
    sumLink.className = 'toc-special-link is-summary';
    sumLink.href = '#ne-summary-section';
    sumLink.innerHTML = '<span>⚡</span><span class="lang-fa">خلاصهٔ شب‌امتحانی</span><span class="lang-en">High-Yield Summary</span>';
    list.appendChild(sumLink);

    const quizLink = document.createElement('a');
    quizLink.className = 'toc-special-link is-quiz';
    quizLink.href = '#ne-quiz-section';
    quizLink.innerHTML = `<span>📝</span><span class="lang-fa">آزمون تعاملی (${(mod.quiz || []).length})</span><span class="lang-en">Interactive Quiz (${(mod.quiz || []).length})</span>`;
    list.appendChild(quizLink);

    const mmLink = document.createElement('a');
    mmLink.className = 'toc-special-link is-mindmap';
    mmLink.href = 'mindmap.html?mod=' + encodeURIComponent(mod.id);
    mmLink.target = '_blank';
    mmLink.rel = 'noopener';
    mmLink.innerHTML = '<span>🧠</span><span class="lang-fa">مایندمپ مبحث (تب جدید ↗)</span><span class="lang-en">Module Mindmap (New Tab ↗)</span>';
    list.appendChild(mmLink);
    fixBidi(list);
    afterRender(list);
  }

  // ---------- Render Chapters, Spreads & Blocks ----------
  function renderChapters(data) {
    const container = $('#atlasContent');
    if (!container) return;
    container.innerHTML = '';
    (data.chapters || []).forEach((ch, chIdx) => {
      const sec = document.createElement('section');
      sec.className = 'atlas-chapter';
      sec.id = ch.id;
      sec.dataset.chIdx = chIdx;

      const chControls = IS_PUBLIC ? '' : `
        <div class="chapter-controls editor-only-el">
          <button type="button" class="blk-btn" data-act="add-spread" data-ch="${chIdx}">+ زیربخش</button>
          <button type="button" class="blk-btn del" data-act="del-chapter" data-ch="${chIdx}">حذف بخش</button>
        </div>
      `;

      sec.innerHTML = `
        <div class="chapter-header-row">
          <div class="chapter-head-main">
            <span class="chapter-index-badge">${ch.indexLabel || String(chIdx + 1).padStart(2, '0')}</span>
            <div class="chapter-titles">
              <h2 class="chapter-title-fa lang-fa" data-edit-field="ch-fa" data-ch="${chIdx}">${ch.titleFa}</h2>
              <p class="chapter-title-en lang-en" data-edit-field="ch-en" data-ch="${chIdx}">${ch.titleEn}</p>
            </div>
          </div>
          ${chControls}
        </div>
        <div class="chapter-spreads"></div>
      `;

      const spWrap = $('.chapter-spreads', sec);
      (ch.spreads || []).forEach((sp, spIdx) => {
        spWrap.appendChild(buildSpreadElement(chIdx, spIdx, sp));
      });
      container.appendChild(sec);
    });
    if (state.editMode) enableContentEditable(true);
    typesetMath(container);
    afterRender(container);
  }

  function buildSpreadElement(chIdx, spIdx, sp) {
    const art = document.createElement('article');
    art.className = 'atlas-spread' + (sp.hideHeader ? ' hide-spread-header' : '');
    art.id = sp.id;
    art.dataset.chIdx = chIdx;
    art.dataset.spIdx = spIdx;

    const spControls = IS_PUBLIC ? '' : `
      <div class="spread-controls editor-only-el">
        <button type="button" class="blk-btn del" data-act="del-spread" data-ch="${chIdx}" data-sp="${spIdx}">حذف زیربخش</button>
      </div>
    `;

    const addBar = IS_PUBLIC ? '' : `
      <div class="spread-add-bar editor-only-el">
        <button type="button" class="add-mini-btn" data-add-block="paragraph" data-ch="${chIdx}" data-sp="${spIdx}">+ پاراگراف</button>
        <button type="button" class="add-mini-btn" data-add-block="heading" data-ch="${chIdx}" data-sp="${spIdx}">+ تیتر</button>
        <button type="button" class="add-mini-btn" data-add-block="list" data-ch="${chIdx}" data-sp="${spIdx}">+ لیست</button>
        <button type="button" class="add-mini-btn" data-add-block="callout" data-ch="${chIdx}" data-sp="${spIdx}">+ کادر نکته</button>
        <button type="button" class="add-mini-btn" data-add-block="table" data-ch="${chIdx}" data-sp="${spIdx}" data-sp-id="${sp.id}">+ جدول</button>
        <button type="button" class="add-mini-btn" data-add-block="figure" data-ch="${chIdx}" data-sp="${spIdx}" data-sp-id="${sp.id}">+ تصویر (Paste)</button>
      </div>
    `;

    art.innerHTML = `
      <div class="spread-header-row">
        <h3 class="spread-subheading">
          <span class="spread-num">${sp.num || ''}</span>
          <span class="sub-fa lang-fa" data-edit-field="sp-fa" data-ch="${chIdx}" data-sp="${spIdx}">${sp.titleFa}</span>
          <span class="sub-en lang-en" data-edit-field="sp-en" data-ch="${chIdx}" data-sp="${spIdx}">${sp.titleEn}</span>
        </h3>
        ${spControls}
      </div>
      <div class="spread-blocks"></div>
      <div class="empty-hint">برای افزودن محتوا به این بخش از دکمه‌های زیر استفاده کنید.</div>
      ${sp.galleryFigures && sp.galleryFigures.length ? buildGalleryHTML(chIdx, spIdx, sp.galleryFigures, sp.figures) : ''}
      ${addBar}
    `;

    const blocksWrap = $('.spread-blocks', art);
    (sp.blocks || []).forEach((blk, bIdx) => {
      blocksWrap.appendChild(buildBlockElement(chIdx, spIdx, bIdx, blk));
    });

    // Inline figures are the only copy shown, so give them the lightbox the
    // end-of-section gallery used to provide.

    // v7: inline (شکل N)/(Figure N) refs inside the preceding relevant
    // paragraph (end of its last sentence, before the final period),
    // clickable to the figure. No standalone ref line.
    blocksWrap.querySelectorAll('.content-block[data-type="figure"] .topic-figure').forEach(figEl => {
      const m = (figEl.id || '').match(/^fig-(\d+)-(\d+)$/); if (!m) return;
      const no = parseInt(m[2], 10);
      const put = (scope, label) => {
        if (!scope || scope.querySelector(`.fig-ref[data-fig="${no}"]`)) return;
        // last text-bearing leaf (p/li/div without block children)
        const leaves = [...scope.querySelectorAll('p,li')].filter(e => e.textContent.trim().length > 15);
        const big = leaves.filter(e => e.textContent.trim().length > 80);
        const leaf = big.length ? big[big.length - 1]
          : (leaves.length ? leaves.slice().sort((x,y)=>y.textContent.length-x.textContent.length)[0] : (scope.closest('p,li') || scope));
        const a = document.createElement('a');
        a.className = 'fig-ref'; a.href = '#' + figEl.id; a.dataset.fig = no;
        a.textContent = label;
        a.addEventListener('click', ev => { ev.preventDefault();
          figEl.scrollIntoView({behavior:'smooth', block:'center'});
          figEl.classList.remove('fig-highlight'); void figEl.offsetWidth;
          figEl.classList.add('fig-highlight');
          setTimeout(() => figEl.classList.remove('fig-highlight'), 2400); });
        // v10: insert inside the paragraph, before a mid-paragraph sentence
        // end (~60% through), never at paragraph end where the ref wraps
        // onto its own standalone line.
        const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
        const nodes = []; let n; while ((n = walker.nextNode())) if (n.nodeValue.trim()) nodes.push(n);
        const total = nodes.reduce((s,x)=>s+x.nodeValue.length,0);
        let placed = false, acc = 0;
        for (const nd of nodes) {
          const re = /[.۔؟](?=\s|$)/g; let mm;
          while ((mm = re.exec(nd.nodeValue))) {
            const pos = acc + mm.index;
            if (pos > total*0.35 && pos < total-40) {
              const after = nd.nodeValue.slice(mm.index+1);
              nd.nodeValue = nd.nodeValue.slice(0, mm.index) + ' ';
              nd.parentNode.insertBefore(a, nd.nextSibling);
              a.after(document.createTextNode(nd.nodeValue.endsWith(' ') ? mm[0]+after : mm[0]+after));
              placed = true; break;
            }
          }
          if (placed) break; acc += nd.nodeValue.length;
        }
        if (!placed) {
          const last = nodes[nodes.length-1];
          if (last && /[.。]\s*$/.test(last.nodeValue)) {
            const dot = last.nodeValue.match(/([.。])(\s*)$/);
            // keep last three words with the ref so it cannot wrap alone
            last.nodeValue = last.nodeValue.slice(0, dot.index).replace(/\s+(\S+)\s+(\S+)\s*$/, '\u00a0$1\u00a0$2\u00a0');
            last.parentNode.insertBefore(a, last.nextSibling);
            a.after(document.createTextNode(dot[1]));
          } else { leaf.appendChild(document.createTextNode('\u00a0')); leaf.appendChild(a); }
        }
      };
      // nearest preceding text blocks per language (FA/EN may be split blocks)
      const cands = [];
      let prev = figEl.closest('.content-block').previousElementSibling;
      while (prev) { if (prev.dataset && !['figure','heading','table'].includes(prev.dataset.type)
          && prev.textContent.trim().length > 20) cands.push(prev); prev = prev.previousElementSibling; }
      if (!cands.length) { let nxt = figEl.closest('.content-block').nextElementSibling;
        while (nxt) { if (nxt.dataset && nxt.dataset.type !== 'figure' && nxt.textContent.trim().length > 20) cands.push(nxt);
          nxt = nxt.nextElementSibling; } }
      const hasFa = h => !!h.querySelector('.lang-fa') || (!h.querySelector('.lang-en') && /[\u0600-\u06FF]/.test(h.textContent));
      const hasEn = h => !!h.querySelector('.lang-en') || (!h.querySelector('.lang-fa') && (h.textContent.match(/[A-Za-z]/g)||[]).length>40);
      const fwd = []; let nxt2 = figEl.closest('.content-block').nextElementSibling;
      while (nxt2) { if (nxt2.dataset && !['figure','heading','table'].includes(nxt2.dataset.type)
          && nxt2.textContent.trim().length > 20) fwd.push(nxt2); nxt2 = nxt2.nextElementSibling; }
      const faHost = cands.find(hasFa) || fwd.find(hasFa), enHost = cands.find(hasEn) || fwd.find(hasEn);
      const pickScope = (host, cls) => {
        const cands = [...(host.classList.contains(cls) ? [host] : []), ...host.querySelectorAll('.' + cls)];
        if (!cands.length) return host;
        const paraLen = e => Math.max(0, ...[...e.querySelectorAll('p,li')].map(x => x.textContent.trim().length));
        // prefer a language scope holding a real paragraph, never a box heading span
        return cands.sort((a, b) => (paraLen(b) - paraLen(a)) || (b.textContent.length - a.textContent.length))[0];
      };
      if (faHost) put(pickScope(faHost, 'lang-fa'), `(شکل ${faNum(no)})`);
      if (enHost) put(pickScope(enHost, 'lang-en'), `(Figure ${no})`);
      if (!faHost && !enHost && cands[0]) put(cands[0], `(شکل ${faNum(no)})`);
      // spread without an EN (or FA) text block: mirror ref in a lang span
      // beside the other language's ref so both modes show an inline ref.
      if (faHost && !enHost) { const faA = faHost.querySelector(`.fig-ref[data-fig="${no}"]`);
        if (faA) { const sp=document.createElement('span'); sp.className='lang-en';
          const a=faA.cloneNode(false); a.textContent=`(Figure ${no})`;
          a.addEventListener('click',ev=>{ev.preventDefault();figEl.scrollIntoView({behavior:'smooth',block:'center'});});
          sp.appendChild(document.createTextNode(' ')); sp.appendChild(a); faA.after(sp); } }
      if (enHost && !faHost) { const enA = enHost.querySelector(`.fig-ref[data-fig="${no}"]`);
        if (enA) { const sp=document.createElement('span'); sp.className='lang-fa';
          const a=enA.cloneNode(false); a.textContent=`(شکل ${faNum(no)})`;
          a.addEventListener('click',ev=>{ev.preventDefault();figEl.scrollIntoView({behavior:'smooth',block:'center'});});
          sp.appendChild(document.createTextNode(' ')); sp.appendChild(a); enA.after(sp); } }
    });

        // final sweep: guarantee one FA + one EN inline ref per figure
    blocksWrap.querySelectorAll('.content-block[data-type="figure"] .topic-figure').forEach(figEl => {
      const no = parseInt((figEl.id||'').split('-')[2], 10); if (!no) return;
      const refs = [...blocksWrap.querySelectorAll(`a.fig-ref[data-fig="${no}"]`)];
      const hasFa = refs.some(a => a.textContent.includes('شکل'));
      const hasEn = refs.some(a => a.textContent.includes('Figure'));
      if (hasFa && hasEn) return;
      const base = refs[0]; if (!base) return;
      const mk = (cls, label) => { const sp=document.createElement('span'); sp.className=cls;
        const a=document.createElement('a'); a.className='fig-ref'; a.href='#'+figEl.id; a.dataset.fig=no;
        a.textContent=label; a.addEventListener('click',ev=>{ev.preventDefault();
          figEl.scrollIntoView({behavior:'smooth',block:'center'});});
        sp.appendChild(document.createTextNode(' ')); sp.appendChild(a); base.after(sp); };
      if (!hasEn) mk('lang-en', `(Figure ${no})`);
      if (!hasFa) mk('lang-fa', `(شکل ${faNum(no)})`);
    });
        blocksWrap.querySelectorAll('.topic-figure img').forEach(img => {
      const src = img.getAttribute('src') || '';
      const idx = (sp.figures || []).findIndex(f => f && f.src === src);
      if (idx < 0) return;
      img.style.cursor = 'zoom-in';
      img.addEventListener('click', () => openLightbox(chIdx, spIdx, idx));
    });

    return art;
  }

  function buildBlockElement(chIdx, spIdx, bIdx, blk) {
    const wrap = document.createElement('div');
    wrap.className = 'content-block' + (blk.lang === 'en' ? ' lang-en' : (blk.lang === 'fa' ? ' lang-fa' : ''));
    wrap.dataset.ch = chIdx;
    wrap.dataset.sp = spIdx;
    wrap.dataset.blk = bIdx;
    wrap.dataset.type = blk.type;

    const controls = IS_PUBLIC ? '' : `
      <div class="block-controls editor-only-el">
        <button type="button" class="blk-btn" data-blk-act="up" title="انتقال به بالا">↑</button>
        <button type="button" class="blk-btn" data-blk-act="down" title="انتقال به پایین">↓</button>
        <button type="button" class="blk-btn del" data-blk-act="del" title="حذف بلوک">✕</button>
      </div>
    `;

    let inner = '';
    if (blk.type === 'paragraph') {
      inner = `<div class="blk-paragraph" data-editable-block="html">${blk.html}</div>`;
    } else if (blk.type === 'heading') {
      inner = `<div class="blk-heading" data-editable-block="html">${blk.html}</div>`;
    } else if (blk.type === 'list') {
      const listTag = blk.tag === 'ol' ? 'ol' : 'ul';
      const isRichClass = /<li[\s>][\s\S]*?<strong>/i.test(blk.html) || /<ul|<ol/i.test(blk.html);
      const listCls = 'blk-list' + (isRichClass ? ' classification-cards' + (listTag === 'ol' ? ' is-ordered' : '') : '');
      const startNum = (listTag === 'ol' && blk.start && blk.start > 1) ? blk.start : 1;
      const startAttr = startNum > 1 ? ` start="${startNum}" style="counter-reset: classCard ${startNum - 1}"` : '';
      inner = `<${listTag} class="${listCls}"${startAttr} data-editable-block="html">${blk.html}</${listTag}>`;
    } else if (blk.type === 'callout') {
      inner = `
        <div class="blk-callout" data-style="${blk.style || 'note'}">
          <div class="blk-callout-title" data-editable-block="title">${blk.title || ''}</div>
          <div class="blk-callout-body" data-editable-block="html">${blk.html || ''}</div>
        </div>
      `;
    } else if (blk.type === 'table') {
      const rows = blk.rows || [];
      const cols = rows[0] ? rows[0].length : 2;
      const head = rows[0] ? '<thead><tr>' + rows[0].map((c, ci) => `<th data-cell="0,${ci}">${c}</th>`).join('') + '</tr></thead>' : '';
      const body = '<tbody>' + rows.slice(1).map((r, ri) =>
        '<tr>' + r.map((c, ci) => `<td data-cell="${ri + 1},${ci}">${c}</td>`).join('') + '</tr>'
      ).join('') + '</tbody>';
      inner = `<div class="atlas-table-wrap"><div class="atlas-table-scroll"><table class="atlas-table" data-cols="${cols}">${head}${body}</table></div></div>`;
    } else if (blk.type === 'figure' && blk.fig) {
      const f = blk.fig;
      inner = `<figure class="topic-figure" id="fig-${chIdx + 1}-${blk.figNo}">`
        + `<img src="${galleryText(resolveFigSrc(f.src))}" data-orig-src="${galleryText(f.src)}" ${figAltAttrs(f)} alt="${galleryText(figPlain(f, 'tag'))}" loading="lazy">`
        + `<figcaption><strong><span class="lang-fa">شکل ${faNum(blk.figNo)}: </span><span class="lang-en">Figure ${blk.figNo}: </span>${figText(f, 'tag')}</strong> ${figText(f, 'caption')}</figcaption></figure>`;
    } else if (blk.type === 'markdown') {
      inner = `<div class="markdown-content" data-editable-block="html">${blk.html || ''}</div>`;
    }

    wrap.innerHTML = controls + inner;
    return wrap;
  }

  function resolveFigSrc(src) {
    const s = String(src || '');
    if (!s) return s;
    if (state.langMode !== 'en' && s.startsWith('figures/supplemental/') && !s.startsWith('figures/supplemental/fa/') && s.endsWith('.svg')) {
      return 'figures/supplemental/fa/' + s.slice('figures/supplemental/'.length);
    }
    return s;
  }

  function refreshLocalizedFigures() {
    $$('img[data-orig-src]').forEach(img => {
      const orig = img.getAttribute('data-orig-src');
      if (orig) img.src = resolveFigSrc(orig);
    });
    // Alt text / thumb titles follow the active language (EN mode never
    // falls back to a Persian alt).
    $$('img[data-alt-fa], img[data-alt-en]').forEach(img => {
      img.alt = state.langMode === 'en'
        ? (img.getAttribute('data-alt-en') || '')
        : (img.getAttribute('data-alt-fa') || '');
    });
    $$('[data-title-fa], [data-title-en]').forEach(el => {
      el.title = state.langMode === 'en'
        ? (el.getAttribute('data-title-en') || '')
        : (el.getAttribute('data-title-fa') || '');
    });
  }

  function galleryText(value) {
    return String(value || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  }

  // Figure titles and captions are bilingual: tagFa/tagEn and captionFa/captionEn.
  // In the FA/EN interface modes only the matching language is shown; in
  // bilingual mode both appear. Legacy single-string fields still work.
  // Plain-text figure field (alt/title) in the ACTIVE language only:
  // EN mode reads tagEn/captionEn and never falls back to Persian;
  // FA and bilingual (RTL-primary) read the Persian field. A legacy
  // single-string field is used only when no localized field exists.
  function figPlain(fig, base) {
    if (!fig) return '';
    const localized = state.langMode === 'en' ? fig[base + 'En'] : fig[base + 'Fa'];
    if (localized) return localized;
    if (fig[base + 'Fa'] || fig[base + 'En']) return '';
    return typeof fig[base] === 'string' ? fig[base] : '';
  }
  function figAltAttrs(fig) {
    const fa = fig.tagFa || (typeof fig.tag === 'string' ? fig.tag : '');
    const en = fig.tagEn || (typeof fig.tag === 'string' ? fig.tag : '');
    return `data-alt-fa="${galleryText(fa)}" data-alt-en="${galleryText(en)}"`;
  }
  function galleryLangText(value, lang) {
    const safe = galleryText(value);
    const arrow = lang === 'fa' ? '←' : '→';
    return safe.replaceAll(arrow, `<span class="arrow-ltr" dir="ltr">${arrow}</span>`);
  }

  function figText(fig, base) {
    if (!fig) return '';
    const fa = fig[base + 'Fa'] || '';
    const en = fig[base + 'En'] || '';
    if (fa && en) {
      return `<span class="lang-fa">${galleryLangText(fa, 'fa')}</span><span class="lang-en">${galleryLangText(en, 'en')}</span>`;
    }
    if (fa) return `<span class="lang-fa">${galleryLangText(fa, 'fa')}</span>`;
    if (en) return `<span class="lang-en">${galleryLangText(en, 'en')}</span>`;
    return galleryText(typeof fig[base] === 'string' ? fig[base] : '');
  }

  // Direction-correct navigation chevrons (see css/style.css): markup is
  // always the RTL convention — prev right-pointing, next left-pointing —
  // and CSS mirrors them in LTR while logical inset-inline positions swap.
  const NAV_CHEVRON_PREV = '<svg class="nav-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
  const NAV_CHEVRON_NEXT = '<svg class="nav-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';

  // One swipe convention for inline gallery AND lightbox, direction-aware:
  // RTL swipe-left = prev (-1), swipe-right = next (+1); LTR mirrored.
  function swipeNavDir(dx) {
    const isRtl = document.documentElement.dir === 'rtl';
    return dx < 0 ? (isRtl ? -1 : 1) : (isRtl ? 1 : -1);
  }

  function buildGalleryHTML(chIdx, spIdx, figures, allFigures) {
    const f = figures[0];
    const delBtn = IS_PUBLIC ? '' : `<button type="button" class="blk-btn del editor-only-el" data-gal-del="${chIdx},${spIdx},0">حذف تصویر</button>`;
    const navBtns = figures.length > 1 ? `
      <button type="button" class="gallery-nav-btn prev" aria-label="تصویر قبلی / Previous image" data-gal-nav="${chIdx},${spIdx},-1">${NAV_CHEVRON_PREV}</button>
      <button type="button" class="gallery-nav-btn next" aria-label="تصویر بعدی / Next image" data-gal-nav="${chIdx},${spIdx},1">${NAV_CHEVRON_NEXT}</button>
    ` : '';
    const mobileNav = figures.length > 1 ? `
      <div class="gallery-mobile-nav">
        <button type="button" class="gallery-mob-btn" aria-label="تصویر قبلی / Previous image" data-gal-nav="${chIdx},${spIdx},-1">
          ${NAV_CHEVRON_PREV}
          <span class="lang-fa">قبلی</span>
          <span class="lang-en">Prev</span>
        </button>
        <span class="gallery-mob-counter" dir="ltr">1 / ${figures.length}</span>
        <button type="button" class="gallery-mob-btn" aria-label="تصویر بعدی / Next image" data-gal-nav="${chIdx},${spIdx},1">
          <span class="lang-fa">بعدی</span>
          <span class="lang-en">Next</span>
          ${NAV_CHEVRON_NEXT}
        </button>
      </div>
    ` : '';
    const lbIdx0 = Math.max(0, (allFigures || figures).indexOf(f));
    const thumbs = figures.length > 1 ? '<div class="gallery-thumbs">' + figures.map((fig, i) => `
      <button type="button" class="gallery-thumb ${i === 0 ? 'active' : ''}" data-gal-idx="${chIdx},${spIdx},${i}" title="${galleryText(figPlain(fig, 'tag'))}" data-title-fa="${galleryText(fig.tagFa || '')}" data-title-en="${galleryText(fig.tagEn || '')}">
        <img src="${galleryText(resolveFigSrc(fig.src))}" data-orig-src="${galleryText(fig.src)}" ${figAltAttrs(fig)} alt="${galleryText(figPlain(fig, 'tag'))}" loading="lazy">
      </button>
    `).join('') + '</div>' : '';

    return `
      <div class="figure-gallery-box" data-gal-ch="${chIdx}" data-gal-sp="${spIdx}" data-cur="0">
        <div class="gallery-header-bar">
          <div class="gallery-header-title">
            <svg class="gallery-badge-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
            <span class="lang-fa">گالری تصاویر آموزشی مبحث</span>
            <span class="lang-en">Section Visual Gallery</span>
            <span class="gallery-count-pill">
              <span class="lang-fa">${faNum(figures.length)} تصویر</span>
              <span class="lang-en">${figures.length} figs</span>
            </span>
          </div>
          <div class="gallery-header-tools">
            <span class="gallery-counter" aria-live="polite"><span class="lang-fa">شکل</span><span class="lang-en">Figure</span> <span dir="ltr">1 / ${figures.length}</span></span>
            <button type="button" class="gallery-zoom-btn" data-open-lightbox="${chIdx},${spIdx},${lbIdx0}" title="بزرگ‌نمایی / Zoom">
              <span aria-hidden="true">🔍</span>
              <span class="lang-fa">بزرگ‌نمایی</span>
              <span class="lang-en">Zoom</span>
            </button>
            ${delBtn}
          </div>
        </div>
        <div class="gallery-stage">
          ${navBtns}
          <div class="gallery-media" data-open-lightbox="${chIdx},${spIdx},${lbIdx0}">
            <img src="${galleryText(resolveFigSrc(f.src))}" data-orig-src="${galleryText(f.src)}" ${figAltAttrs(f)} alt="${galleryText(figPlain(f, 'tag'))}" loading="lazy">
          </div>
        </div>
        ${mobileNav}
        <div class="gallery-footer">
          <div class="gallery-info-panel">
            <div class="gallery-fig-title-row">
              <h4 class="gallery-fig-tag">${figText(f, 'tag') || '<span class="lang-fa">تصویر آموزشی</span><span class="lang-en">Educational figure</span>'}</h4>
              
            </div>
            <div class="gallery-cap-text">${figText(f, 'caption')}</div>
          </div>
          ${thumbs}
        </div>
      </div>
    `;
  }

  // ---------- YouTube Educational Animations ----------
  // Figure provenance fields (sourceUrl/credit/license) stay in the data
  // for rights tracking only; no source link is shown in the student view.

  let youtubeIframeApiPromise = null;
  let youtubePlayerSequence = 0;

  function loadYouTubeIframeAPI() {
    if (window.YT && typeof window.YT.Player === 'function') {
      return Promise.resolve(window.YT);
    }
    if (youtubeIframeApiPromise) return youtubeIframeApiPromise;

    youtubeIframeApiPromise = new Promise((resolve, reject) => {
      let settled = false;
      let timeoutId = null;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (timeoutId) window.clearTimeout(timeoutId);
        if (error) reject(error);
        else if (window.YT && typeof window.YT.Player === 'function') resolve(window.YT);
        else reject(new Error('YouTube IFrame API did not initialize.'));
      };

      const previousReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        try {
          if (typeof previousReady === 'function') previousReady();
        } catch (error) {
          console.warn('Previous YouTube API callback failed:', error);
        }
        finish();
      };

      let script = document.querySelector('script[data-portal-youtube-api="1"]');
      const isNewScript = !script;
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.dataset.portalYoutubeApi = '1';
      }
      script.addEventListener('error', () => finish(new Error('Could not load YouTube IFrame API.')), { once: true });
      timeoutId = window.setTimeout(() => finish(new Error('YouTube IFrame API timed out.')), 20000);
      if (isNewScript) document.head.appendChild(script);
    }).catch(error => {
      youtubeIframeApiPromise = null;
      const failedScript = document.querySelector('script[data-portal-youtube-api="1"]');
      if (failedScript && !window.YT?.Player) failedScript.remove();
      throw error;
    });

    return youtubeIframeApiPromise;
  }

  function showYouTubePlayerMessage(stage, videoId, code, title) {
    const messages = {
      2: {
        fa: 'شناسهٔ این ویدیو معتبر نیست. لطفاً لینک ویدیو را بررسی کنید.',
        en: 'This video ID is invalid. Please check the video link.'
      },
      5: {
        fa: 'مرورگر نتوانست پخش HTML5 این ویدیو را اجرا کند. صفحه را تازه‌سازی کنید یا مرورگر دیگری را امتحان کنید.',
        en: 'The browser could not play this video through HTML5. Refresh the page or try another browser.'
      },
      100: {
        fa: 'این ویدیو حذف شده، خصوصی است یا دیگر در دسترس نیست.',
        en: 'This video was removed, made private, or is no longer available.'
      },
      101: {
        fa: 'صاحب ویدیو اجازهٔ پخش آن در وب‌سایت‌های دیگر را نداده است.',
        en: 'The video owner does not allow this video to be embedded on other websites.'
      },
      150: {
        fa: 'صاحب ویدیو اجازهٔ پخش آن در وب‌سایت‌های دیگر را نداده است.',
        en: 'The video owner does not allow this video to be embedded on other websites.'
      },
      153: {
        fa: 'یوتیوب نشانی ارجاع‌دهندهٔ سایت (HTTP Referer) را دریافت نکرده است. سایت را با آدرس HTTP/HTTPS باز کنید؛ در هاست نیز سیاست Referrer-Policy نباید روی no-referrer یا same-origin باشد.',
        en: 'YouTube did not receive the site HTTP Referer. Open the site through HTTP/HTTPS; the host must not use a no-referrer or same-origin Referrer-Policy.'
      }
    };
    const message = messages[code] || {
      fa: 'پخش این ویدیو با خطا روبه‌رو شد. می‌توانید آن را مستقیماً در یوتیوب باز کنید.',
      en: 'This video could not be played here. You can open it directly on YouTube.'
    };

    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    const panel = document.createElement('div');
    panel.className = 'yt-player-error';
    panel.setAttribute('role', 'status');
    panel.innerHTML = `
      <span class="yt-player-error-code">YouTube ${code ? `Error ${code}` : 'Player error'}</span>
      <p class="lang-fa"></p>
      <p class="lang-en" dir="ltr"></p>
      <a class="yt-watch-inline-btn" href="${watchUrl}" target="_blank" rel="noopener noreferrer">
        <span class="lang-fa">باز کردن در یوتیوب ↗</span>
        <span class="lang-en">Open on YouTube ↗</span>
      </a>`;
    panel.querySelector('.lang-fa').textContent = message.fa;
    panel.querySelector('.lang-en').textContent = message.en;
    stage.replaceChildren(panel);
    stage.dataset.playerError = String(code || 'unknown');
    stage.setAttribute('role', 'group');
    stage.removeAttribute('tabindex');
  }

  function renderYoutubeVideos(mod) {
    const sec = $('#ne-videos-section');
    const grid = $('#youtubeGridContainer');
    const badge = $('#qnavVideoBadge');
    const qnavCard = $('#qnavVideoCard');
    if (!sec || !grid) return;

    const videos = Array.isArray(mod.youtubeVideos) ? mod.youtubeVideos : [];
    if (!videos.length) {
      sec.classList.add('hidden');
      if (qnavCard) qnavCard.classList.add('hidden');
      return;
    }

    sec.classList.remove('hidden');
    if (qnavCard) qnavCard.classList.remove('hidden');
    if (badge) {
      badge.innerHTML = `<span class="lang-fa">${faNum(videos.length)} ویدیو</span><span class="lang-en">${videos.length} videos</span>`;
    }

    grid.innerHTML = `<div class="yt-library-tools"><label><span class="lang-fa">جست‌وجوی ویدیوهای این مبحث</span><span class="lang-en">Search module videos</span><input type="search" class="yt-search" placeholder="عنوان / Topic / Channel" aria-label="Search module videos"></label><span class="yt-results" role="status" aria-live="polite"></span></div>` + videos.map((v) => `
      <article class="yt-card" data-yt-id="${galleryText(v.id)}">
        <div class="yt-stage" data-play-yt="${galleryText(v.id)}" role="button" tabindex="0" aria-label="پخش ویدیو: ${galleryText(v.titleEn)}">
          <img class="yt-thumb" src="${galleryText(v.thumb || `assets/video-thumbs/${v.id}.jpg`)}" alt="${galleryText(v.titleEn)}" loading="lazy">
          <div class="yt-overlay">
            <span class="yt-play-btn" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor" width="28" height="28"><path d="M8 5v14l11-7z"/></svg>
            </span>
            <span class="yt-click-hint"><span class="lang-fa">کلیک برای پخش در همین صفحه</span><span class="lang-en">Click to play inline</span></span>
          </div>
          <span class="yt-channel-badge">${galleryText(v.author || 'YouTube')}</span>
        </div>
        <div class="yt-card-body">
          <h3 class="yt-title">
            <span class="lang-fa">${galleryText(v.titleFa || v.titleEn)}</span>
            <span class="lang-en">${galleryText(v.titleEn || v.titleFa)}</span>
          </h3>
          <p class="yt-desc">
            <span class="lang-fa">${galleryText(v.descFa || '')}</span>
            <span class="lang-en">${galleryText(v.titleEn || '')}</span>
          </p>
          <div class="yt-card-actions">
            <button type="button" class="yt-watch-inline-btn" data-play-yt="${galleryText(v.id)}">
              <span aria-hidden="true">▶</span>
              <span class="lang-fa">پخش در همین صفحه</span>
              <span class="lang-en">Play Inline</span>
            </button>
            <button type="button" class="yt-stop-btn hidden"><span class="lang-fa">توقف و بستن</span><span class="lang-en">Stop & close</span></button>
            <a class="yt-external-link" href="https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}" target="_blank" rel="noopener noreferrer">
              <span class="lang-fa">مشاهده در یوتیوب ↗</span>
              <span class="lang-en">YouTube ↗</span>
            </a>
          </div>
        </div>
      </article>
    `).join('');

    const stopCard = card => {
      const stage = card.querySelector('.yt-stage');
      if (!stage) return;
      if (card._ytPlayer && typeof card._ytPlayer.destroy === 'function') {
        try { card._ytPlayer.destroy(); } catch (error) { console.warn('YouTube player cleanup failed:', error); }
      }
      card._ytPlayer = null;
      stage.dataset.playToken = String(++youtubePlayerSequence);
      stage.innerHTML = stage.dataset.poster || '';
      stage.dataset.playing = '0';
      delete stage.dataset.playerError;
      stage.classList.remove('is-playing');
      stage.setAttribute('role', 'button');
      stage.tabIndex = 0;
      card.querySelector('.yt-stop-btn')?.classList.add('hidden');
    };

    grid.querySelectorAll('.yt-card').forEach(card => {
      const stage = card.querySelector('.yt-stage');
      stage.dataset.poster = stage.innerHTML;
      card.querySelector('.yt-stop-btn').addEventListener('click', () => stopCard(card));
    });

    const search = grid.querySelector('.yt-search');
    const filterVideos = () => {
      const query = search.value.trim().toLocaleLowerCase();
      let visible = 0;
      grid.querySelectorAll('.yt-card').forEach(card => {
        const match = !query || card.textContent.toLocaleLowerCase().includes(query);
        card.hidden = !match;
        if (match) visible++;
        else if (card.querySelector('.yt-stage')?.dataset.playing === '1') stopCard(card);
      });
      grid.querySelector('.yt-results').textContent = document.documentElement.dataset.langMode === 'en'
        ? `${visible} / ${videos.length} videos`
        : `${faNum(visible)} از ${faNum(videos.length)} ویدیو`;
    };
    search.addEventListener('input', filterVideos);
    filterVideos();

    afterRender(sec);
    // YouTube IFrame API loads on click only, so modules stay clean offline.

    const activate = async trigger => {
      const card = trigger.closest('.yt-card');
      const stage = card && card.querySelector('.yt-stage');
      const vid = trigger.getAttribute('data-play-yt');
      if (!stage || !vid || stage.dataset.playing === '1') return;

      grid.querySelectorAll('.yt-card').forEach(other => {
        if (other !== card && other.querySelector('.yt-stage')?.dataset.playing === '1') stopCard(other);
      });

      card.querySelector('.yt-stop-btn').classList.remove('hidden');
      stage.dataset.playing = '1';
      stage.dataset.playerError = '';
      stage.classList.add('is-playing');
      stage.removeAttribute('role');
      stage.removeAttribute('tabindex');

      const title = videos.find(v => v.id === vid);
      const videoTitle = title && (title.titleFa || title.titleEn) || 'Educational video';
      const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`;
      const pageOrigin = window.location.origin;

      // A file:// page has no usable HTTP Referer. Do not silently launch another tab;
      // keep the feedback in the lesson and tell the user how to run the site correctly.
      if (window.location.protocol === 'file:' || !pageOrigin || pageOrigin === 'null') {
        const panel = document.createElement('div');
        panel.className = 'yt-file-notice';
        panel.innerHTML = `
          <div class="yt-file-notice-icon">▶</div>
          <p class="lang-fa">برای پخش ویدیو داخل همین صفحه، سایت را با سرور محلی یا روی دامنهٔ HTTPS اجرا کنید؛ بازکردن مستقیم فایل HTML باعث می‌شود مرورگر نشانی HTTP Referer لازم برای یوتیوب را ارسال نکند.</p>
          <p class="lang-en" dir="ltr">To play videos inside this page, run the site through a local web server or an HTTPS domain. Opening the HTML file directly does not provide the HTTP Referer required by YouTube.</p>
          <a class="yt-watch-inline-btn" href="${watchUrl}" target="_blank" rel="noopener noreferrer">
            <span class="lang-fa">مشاهدهٔ این ویدیو در یوتیوب ↗</span>
            <span class="lang-en">Watch this video on YouTube ↗</span>
          </a>`;
        stage.replaceChildren(panel);
        return;
      }

      const token = String(++youtubePlayerSequence);
      stage.dataset.playToken = token;

      const iframe = document.createElement('iframe');
      iframe.id = `portal-yt-player-${token}`;
      iframe.className = 'yt-iframe';
      iframe.title = videoTitle;
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.allowFullscreen = true;
      iframe.setAttribute('loading', 'eager');
      iframe.setAttribute('frameborder', '0');
      iframe.setAttribute('aria-label', videoTitle);

      const params = new URLSearchParams({
        autoplay: '1',
        controls: '1',
        rel: '0',
        playsinline: '1',
        cc_load_policy: '1',
        enablejsapi: '1',
        origin: pageOrigin
      });
      iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(vid)}?${params.toString()}`;
      stage.replaceChildren(iframe);

      // The iframe itself can play even if the optional API script is blocked.
      // When available, the API provides actionable diagnostics for YouTube error codes.
      try {
        const YT = await loadYouTubeIframeAPI();
        if (!stage.isConnected || stage.dataset.playing !== '1' ||
            stage.dataset.playToken !== token || !iframe.isConnected) return;

        card._ytPlayer = new YT.Player(iframe, {
          events: {
            onReady: event => {
              if (stage.dataset.playToken !== token) {
                try { event.target.destroy(); } catch (_) {}
                return;
              }
              card._ytPlayer = event.target;
              const liveFrame = event.target.getIframe && event.target.getIframe();
              if (liveFrame) liveFrame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
            },
            onError: event => {
              if (stage.dataset.playToken !== token) return;
              card._ytPlayer = null;
              showYouTubePlayerMessage(stage, vid, Number(event.data), videoTitle);
            },
            onAutoplayBlocked: () => {
              // Native YouTube controls remain available; the user can press Play in the player.
              stage.classList.add('yt-autoplay-blocked');
            }
          }
        });
      } catch (error) {
        // Keep the native iframe visible as a graceful fallback when the API script is blocked.
        console.warn('YouTube IFrame API unavailable; using the native iframe player:', error);
      }
    };

    grid.querySelectorAll('[data-play-yt]').forEach(trigger => {
      trigger.addEventListener('click', () => { activate(trigger); });
      if (trigger.tagName !== 'BUTTON') {
        trigger.addEventListener('keydown', event => {
          if ((event.key === 'Enter' || event.key === ' ') && event.target === trigger) {
            event.preventDefault();
            activate(trigger);
          }
        });
      }
    });
  }

  // ---------- High-Yield Summary ----------
  function renderSummary(mod) {
    $('#summaryTitleFa').textContent = mod.summaryTitleFa || ('خلاصهٔ شب‌امتحانی: ' + mod.titleFa);
    $('#summaryTitleEn').textContent = mod.summaryTitleEn || ('High-Yield Summary — ' + mod.titleEn);
    const grid = $('#summaryGridContainer');
    grid.innerHTML = '';
    (mod.summary || []).forEach(card => {
      const box = document.createElement('div');
      box.className = 'summary-card-box';
      let bodyHtml = '';
      const cardBullets = card.bullets || card.points || [];
      if (cardBullets.length) {
        bodyHtml = '<ul class="summary-bullets">' + cardBullets.map(b => `
          <li><span class="lang-fa">${b.fa}</span><span class="lang-en">${b.en}</span></li>
        `).join('') + '</ul>';
      }
      if (card.table) {
        const t = card.table;
        bodyHtml += `<div class="atlas-table-wrap" style="margin-top:0.65rem"><div class="atlas-table-scroll"><table class="atlas-table">
          <thead><tr>${t.headers.map(h => `<th><span class="lang-fa">${h.fa}</span><span class="lang-en">${h.en}</span></th>`).join('')}</tr></thead>
          <tbody>${t.rows.map(r => `<tr>${r.map(c => `<td><span class="lang-fa">${c.fa}</span><span class="lang-en">${c.en}</span></td>`).join('')}</tr>`).join('')}</tbody>
        </table></div></div>`;
      }
      box.innerHTML = `
        <div class="summary-card-head">
          <h3 class="summary-card-title lang-fa">${card.titleFa}</h3>
          <span class="summary-card-sub lang-en">${card.titleEn}</span>
        </div>
        ${bodyHtml}
      `;
      grid.appendChild(box);
    });
    typesetMath(grid);
    afterRender(grid);
  }

  // ---------- Interactive Quiz ----------
  const quizTopics = {
    'سؤالات اساتید': 'Faculty Questions', 'سؤالات علوم پایه': 'Basic Sciences Questions'
  };
  const quizPair = (fa, en) => `<span class="lang-fa" lang="fa" dir="rtl">${fa}</span><span class="lang-en" lang="en" dir="ltr">${en}</span>`;
  const quizTopic = c => {
    const mod = window.PORTAL_MODULES[state.activeModId];
    const matching = mod && mod.quiz && mod.quiz.find(q => q.catFa === c && q.catEn);
    return quizPair(c, matching ? matching.catEn : (quizTopics[c] || c));
  };
  const faNum = n => n.toLocaleString('fa-IR');
  const quizLettersFa = ['الف', 'ب', 'ج', 'د'];
  const quizLettersEn = ['A', 'B', 'C', 'D'];

  function renderQuiz(mod) {
    const questions = mod.quiz || [];
    const cats = ['all', ...Array.from(new Set(questions.map(q => q.catFa).filter(Boolean)))];
    const filtersEl = $('#quizFilters');
    filtersEl.innerHTML = cats.map(c => {
      const count = c === 'all' ? questions.length : questions.filter(q => q.catFa === c).length;
      const active = state.quizFilter === c;
      return `
        <button type="button" class="quiz-filter-btn ${active ? 'active' : ''}" aria-pressed="${active}" data-qfilter="${c}">
          <span class="quiz-filter-label">${c === 'all' ? quizPair('همهٔ سؤال‌ها', 'All questions') : quizTopic(c)}</span>
          <span class="quiz-filter-count">${quizPair(faNum(count), String(count))}</span>
        </button>
      `;
    }).join('');

    const listEl = $('#quizList');
    listEl.innerHTML = '';
    questions.forEach((q, idx) => {
      if (state.quizFilter === 'all' || state.quizFilter === q.catFa) listEl.appendChild(quizCard(q, idx));
    });
    updateQuizStats(questions);
    typesetMath(listEl);
    afterRender(document);
  }

  function quizCard(q, idx) {
    const chosen = state.quizAnswers[q.id];
    const isAnswered = chosen !== undefined;
    const isOk = isAnswered && chosen === q.ans;

    const card = document.createElement('article');
    card.className = 'quiz-card-item' + (isAnswered ? (isOk ? ' answered-ok' : ' answered-bad') : '');
    card.id = 'qcard-' + q.id;

    const optsHtml = q.opts.map((opt, oi) => {
      let cls = 'quiz-opt-btn';
      if (isAnswered) {
        if (oi === q.ans) cls += ' is-correct';
        else if (oi === chosen) cls += ' is-wrong';
      }
      return `
        <button type="button" class="${cls}" data-qid="${q.id}" data-opt="${oi}" ${isAnswered ? 'disabled' : ''}>
          <span class="quiz-opt-letter" aria-hidden="true">
            <span class="lang-fa">${quizLettersFa[oi]}</span><span class="lang-en">${quizLettersEn[oi]}</span>
          </span>
          <span class="quiz-opt-body">
            <span class="quiz-opt-fa lang-fa" lang="fa" dir="rtl">${opt.fa}</span>
            <span class="quiz-opt-en lang-en" lang="en" dir="ltr">${opt.en}</span>
          </span>
        </button>
      `;
    }).join('');

    const statusChip = isAnswered
      ? `<span class="quiz-status-chip ${isOk ? 'ok' : 'bad'}">${quizPair(isOk ? '✓ درست' : '✕ نادرست', isOk ? '✓ Correct' : '✕ Incorrect')}</span>`
      : '';

    const showKey = isAnswered || !!state.quizShowAllKeys;
    const formatStructuredRationale = (raw, lang) => {
      const str = String(raw || '').trim();
      if (!str) return '';
      if (lang === 'en') {
        const parts = str.split(/\n+/).filter(Boolean);
        return parts.map(p => `<p class="rat-para">${p}</p>`).join('');
      }
      const lines = str.split(/\n+/).map(s => s.trim()).filter(Boolean);
      let htmlOut = '';
      const elimItems = [];
      lines.forEach(line => {
        if (/^گزینه[‌\s]*صحیح\s*:/.test(line)) {
          const val = line.replace(/^گزینه[‌\s]*صحیح\s*:\s*/, '');
          htmlOut += `<div class="rat-correct-pill"><span class="rat-badge-label">✓ پاسخ صحیح</span><span class="rat-badge-val">${val}</span></div>`;
        } else if (/^تحلیل علمی\s*:/.test(line)) {
          const val = line.replace(/^تحلیل علمی\s*:\s*/, '');
          htmlOut += `<div class="rat-section rat-analysis"><div class="rat-sec-title">🔬 تحلیل علمی</div><p class="rat-para">${val}</p></div>`;
        } else if (/^رد سایر گزینه/.test(line)) {
          const rest = line.replace(/^رد سایر گزینه[‌\s]*ها\s*:?\s*/, '');
          if (rest) elimItems.push(rest);
        } else if (/^(?:الف|ب|ج|د)\s*[\)\.]/.test(line)) {
          elimItems.push(line);
        } else if (/^(?:نکته|کلید|جمع[‌\s]*بندی)/.test(line)) {
          htmlOut += `<div class="rat-section rat-pearl"><div class="rat-sec-title">💡 نکتهٔ طلایی آزمون</div><p class="rat-para">${line.replace(/^[^:]+:\s*/, '')}</p></div>`;
        } else if (line.includes('رد سایر گزینه')) {
          const [before, after] = line.split(/رد سایر گزینه[‌\s]*ها\s*:?/);
          if (before && before.trim()) {
            htmlOut += `<div class="rat-section rat-analysis"><div class="rat-sec-title">🔬 تحلیل علمی</div><p class="rat-para">${before.trim()}</p></div>`;
          }
          if (after && after.trim()) elimItems.push(after.trim());
        } else {
          htmlOut += `<div class="rat-section rat-analysis"><p class="rat-para">${line}</p></div>`;
        }
      });
      if (elimItems.length) {
        const refined = [];
        elimItems.forEach(it => {
          const splitOpts = it.split(/(?=(?:^|\s)(?:الف|ب|ج|د)\s*\))/).map(s => s.trim()).filter(Boolean);
          if (splitOpts.length > 1) refined.push(...splitOpts);
          else refined.push(it);
        });
        const itemsHtml = refined.map(it => {
          const m = it.match(/^(الف|ب|ج|د)\s*[\)\.]\s*([\s\S]+)$/);
          if (m) {
            return `<li class="rat-elim-item"><span class="rat-opt-badge">${m[1]}</span><span class="rat-opt-text">${m[2]}</span></li>`;
          }
          return `<li class="rat-elim-item"><span class="rat-opt-badge">✕</span><span class="rat-opt-text">${it}</span></li>`;
        }).join('');
        htmlOut += `<div class="rat-section rat-elim"><div class="rat-sec-title">📋 بررسی و رد سایر گزینه‌ها</div><ul class="rat-elim-list">${itemsHtml}</ul></div>`;
      }
      return htmlOut || `<p class="rat-para">${str}</p>`;
    };

    let expHtml = '';
    if (showKey) {
      const headTitleFa = isAnswered
        ? (isOk ? 'پاسخ درست است' : `پاسخ نادرست است؛ گزینهٔ درست: ${quizLettersFa[q.ans]}`)
        : `پاسخنامه تشریحی — گزینهٔ درست: ${quizLettersFa[q.ans]}`;
      const headTitleEn = isAnswered
        ? (isOk ? 'Correct' : `Incorrect — correct answer: ${quizLettersEn[q.ans]}`)
        : `Answer Key — Correct option: ${quizLettersEn[q.ans]}`;
      const boxCls = isAnswered ? (isOk ? '' : 'wrong-box') : 'study-key-box';
      expHtml = `
        <div class="quiz-exp-box ${boxCls}" tabindex="-1" role="group" aria-labelledby="feedback-${q.id}">
          <div class="quiz-exp-head" id="feedback-${q.id}">
            <span class="quiz-exp-icon" aria-hidden="true">${!isAnswered ? '📖' : (isOk ? '✓' : '✕')}</span>
            <span class="quiz-exp-titles">
              <span class="quiz-exp-title-fa lang-fa">${headTitleFa}</span>
              <span class="quiz-exp-title-en lang-en">${headTitleEn}</span>
            </span>
          </div>
          <div class="quiz-exp-body">
            <div class="quiz-exp-fa lang-fa" lang="fa" dir="rtl">${formatStructuredRationale(q.expFa, 'fa')}</div>
            <div class="quiz-exp-en lang-en" lang="en" dir="ltr">${formatStructuredRationale(q.expEn, 'en')}</div>
          </div>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="quiz-card-head">
        <div class="quiz-card-tags">
          <span class="quiz-num-badge">${quizPair(`سؤال ${faNum(idx + 1)}`, `Q${idx + 1}`)}</span>
          ${q.catFa ? `<span class="quiz-cat-chip">${quizTopic(q.catFa)}</span>` : ''}
        </div>
        ${statusChip}
      </div>
      <div class="quiz-q-text">
        <p class="quiz-q-fa lang-fa" lang="fa" dir="rtl">${q.qFa}</p>
        <p class="quiz-q-en lang-en" lang="en" dir="ltr">${q.qEn}</p>
      </div>
      <div class="quiz-options">${optsHtml}</div>
      ${expHtml}
    `;
    return card;
  }

  function updateQuizStats(questions) {
    const total = questions.length;
    let ok = 0, bad = 0;
    questions.forEach(q => {
      if (state.quizAnswers[q.id] !== undefined) {
        if (state.quizAnswers[q.id] === q.ans) ok++;
        else bad++;
      }
    });
    const answered = ok + bad;
    const pct = answered ? Math.round(ok * 100 / answered) : 0;
    const statHtml = (faLabel, enLabel, faVal, enVal) => `
      <span class="qstat-label"><span class="lang-fa">${faLabel}</span><span class="lang-en">${enLabel}</span></span>
      <strong class="qstat-value"><span class="lang-fa">${faVal}</span><span class="lang-en">${enVal}</span></strong>
    `;
    $('#qStatTotal').innerHTML = statHtml('پاسخ‌داده‌شده', 'Answered', `${faNum(answered)} از ${faNum(total)}`, `${answered} of ${total}`);
    $('#qStatCorrect').innerHTML = statHtml('درست', 'Correct', faNum(ok), String(ok));
    $('#qStatWrong').innerHTML = statHtml('نادرست', 'Incorrect', faNum(bad), String(bad));
    $('#qStatPercent').innerHTML = statHtml('دقت', 'Accuracy', answered ? faNum(pct) + '٪' : '—', answered ? pct + '%' : '—');
    $('#quizProgress').max = total || 1;
    $('#quizProgress').value = answered;
  }

  // ---------- Global Search ----------
  function clearSearch() {
    $$('mark.search-match').forEach(m => {
      const p = m.parentNode;
      if (p) {
        p.replaceChild(document.createTextNode(m.textContent), m);
        p.normalize();
      }
    });
    state.searchMatches = [];
    state.searchIdx = -1;
    const ctrl = $('#searchControls');
    if (ctrl) ctrl.classList.add('hidden');
  }

  function runSearch(term) {
    clearSearch();
    const q = (term || '').trim();
    if (q.length < 2) return;
    const root = $('#atlasContent');
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (p && p.closest('mjx-container, .mt-formula, .auto-math, .mathml-formula, math, .chem')) continue;
      if (n.nodeValue && n.nodeValue.toLowerCase().includes(q.toLowerCase())) {
        nodes.push(n);
      }
    }
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    nodes.forEach(node => {
      const frag = document.createDocumentFragment();
      let last = 0;
      const text = node.nodeValue;
      text.replace(re, (match, offset) => {
        if (offset > last) frag.appendChild(document.createTextNode(text.slice(last, offset)));
        const mark = document.createElement('mark');
        mark.className = 'search-match';
        mark.textContent = match;
        frag.appendChild(mark);
        last = offset + match.length;
      });
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
    state.searchMatches = $$('mark.search-match', root);
    if (state.searchMatches.length) {
      $('#searchControls').classList.remove('hidden');
      jumpSearchMatch(0);
    }
  }

  function jumpSearchMatch(idx) {
    if (!state.searchMatches.length) return;
    state.searchMatches.forEach(m => m.classList.remove('active'));
    state.searchIdx = (idx + state.searchMatches.length) % state.searchMatches.length;
    const el = state.searchMatches[state.searchIdx];
    el.classList.add('active');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#searchMatchCount').textContent = `${state.searchIdx + 1}/${state.searchMatches.length}`;
  }

  // ---------- Study Tools (Highlight, Underline, Pen, Eraser) ----------
  function setStudyTool(tool) {
    state.studyTool = tool;
    $$('[data-study-tool]').forEach(b => b.classList.toggle('active', b.dataset.studyTool === tool));
    document.body.classList.toggle('pen-active', tool === 'pen');
    document.body.classList.toggle('eraser-active', tool === 'eraser');
  }

  function applyTextAnnotation(type) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (!$('#atlasMain').contains(range.commonAncestorContainer)) return;
    const span = document.createElement('span');
    span.className = type === 'highlight' ? 'atlas-hl' : 'atlas-ul';
    span.dataset.color = state.studyColor;
    if (typeof state.studyColor === 'string' && state.studyColor.startsWith('#')) {
      if (tool === 'highlight') span.style.background = state.studyColor + '55';
      else span.style.textDecorationColor = state.studyColor;
    }
    try {
      range.surroundContents(span);
      sel.removeAllRanges();
    } catch (e) {
      toast('لطفاً متن را در یک پاراگراف واحد انتخاب کنید.');
    }
  }

  function renderPenStrokes() {
    const svg = $('#drawingLayer');
    if (!svg) return;
    svg.innerHTML = '';
    const colors = { yellow: '#eab308', mint: '#34d399', emerald: '#10b981', sky: '#0284c7', blue: '#2563eb', violet: '#7c3aed', orange: '#ea580c', rose: '#e8ac83', crimson: '#dc2626', ink: '#1e293b' };
    state.penStrokes.forEach((st, idx) => {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', st.d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', (typeof st.color === 'string' && st.color.startsWith('#')) ? st.color : (colors[st.color] || '#dc2626'));
      path.setAttribute('stroke-width', st.size || 2.5);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.dataset.strokeIdx = idx;
      svg.appendChild(path);
    });
  }

  function saveStudyPenStrokes() {
    if (!state.activeModId) return;
    persistEntry(STORAGE_PREFIX + 'pen_' + state.activeModId, state.penStrokes);
  }

  async function loadStudyPenStrokes(modId) {
    const saved = await readEntryAsync(STORAGE_PREFIX + 'pen_' + modId);
    if (state.activeModId !== modId) return;
    state.penStrokes = Array.isArray(saved) ? saved : [];
    renderPenStrokes();
  }

  // ---------- Edit Mode & Sync ----------
  function enableContentEditable(on) {
    $$('[data-edit-field], [data-editable-block], .atlas-table th, .atlas-table td').forEach(el => {
      if (on) el.setAttribute('contenteditable', 'true');
      else el.removeAttribute('contenteditable');
    });
  }

  function syncDomToData() {
    if (!currentData || !state.activeModId) return;
    // Never persist MathJax's rendered SVG — store the original LaTeX again.
    untypesetMath(document);
    $$('.atlas-chapter').forEach(chEl => {
      const ci = Number(chEl.dataset.chIdx);
      const ch = currentData.chapters[ci];
      if (!ch) return;
      const fa = $('[data-edit-field="ch-fa"]', chEl);
      const en = $('[data-edit-field="ch-en"]', chEl);
      if (fa) ch.titleFa = fa.innerHTML;
      if (en) ch.titleEn = en.innerHTML;

      $$('.atlas-spread', chEl).forEach(spEl => {
        const si = Number(spEl.dataset.spIdx);
        const sp = ch.spreads[si];
        if (!sp) return;
        const sfa = $('[data-edit-field="sp-fa"]', spEl);
        const sen = $('[data-edit-field="sp-en"]', spEl);
        if (sfa) sp.titleFa = sfa.innerHTML;
        if (sen) sp.titleEn = sen.innerHTML;

        $$('.content-block', spEl).forEach(bEl => {
          const bi = Number(bEl.dataset.blk);
          const blk = sp.blocks[bi];
          if (!blk) return;
          if (blk.type === 'table') {
            const tbl = $('.atlas-table', bEl);
            if (tbl) {
              blk.rows = $$('tr', tbl).map(tr => $$('th, td', tr).map(td => td.innerHTML));
            }
          } else if (blk.type === 'callout') {
            const t = $('[data-editable-block="title"]', bEl);
            const h = $('[data-editable-block="html"]', bEl);
            if (t) blk.title = t.innerHTML;
            if (h) blk.html = h.innerHTML;
          } else {
            const h = $('[data-editable-block="html"]', bEl);
            if (h) blk.html = h.innerHTML;
          }
        });
      });
    });
    saveModuleData(state.activeModId, currentData);
    if (!state.editMode) typesetMath($('#atlasMain'));
  }

  function toggleEditMode(force) {
    if (IS_PUBLIC) return;
    const next = typeof force === 'boolean' ? force : !state.editMode;
    if (state.editMode && !next) syncDomToData();
    state.editMode = next;
    document.body.classList.toggle('edit-mode', next);
    $('#editToolbar').classList.toggle('hidden', !next);
    $('#toggleEditModeBtn').classList.toggle('active', next);
    if (next) untypesetMath(document);
    enableContentEditable(next);
    if (next) toast('حالت ویرایش فعال شد — تغییرات با دکمه «ذخیره» یا Ctrl+S ثبت می‌شوند.');
    else typesetMath($('#atlasMain'));
  }

  // ---------- Direct Copy-Paste Image & WebP Batch Compression ----------
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  function setPastedPreview(dataUrl) {
    state.pastedImageDataUrl = dataUrl;
    const wrap = $('#figPastePreviewWrap');
    const ph = $('#figPastePlaceholder');
    const img = $('#figPastePreviewImg');
    if (dataUrl) {
      img.src = dataUrl;
      wrap.classList.remove('hidden');
      ph.classList.add('hidden');
    } else {
      img.removeAttribute('src');
      wrap.classList.add('hidden');
      ph.classList.remove('hidden');
    }
  }

  function convertDataUrlToWebP(dataUrl, maxWidth = 1280, quality = 0.78) {
    return new Promise((resolve) => {
      if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl.startsWith('data:image/svg')) {
        return resolve({ dataUrl, changed: false });
      }
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const webp = canvas.toDataURL('image/webp', quality);
        if (webp && webp.startsWith('data:image/webp') && webp.length < dataUrl.length) {
          resolve({ dataUrl: webp, changed: true });
        } else {
          resolve({ dataUrl, changed: false });
        }
      };
      img.onerror = () => resolve({ dataUrl, changed: false });
      img.src = dataUrl;
    });
  }

  async function compressAllImagesToWebP() {
    if (state.editMode) syncDomToData();
    toast('در حال فشرده‌سازی و تبدیل تصاویر به WebP...');
    const ids = getOrderedModuleIds();
    let count = 0;
    let bytesBefore = 0;
    let bytesAfter = 0;

    for (const modId of ids) {
      const modData = (modId === state.activeModId && currentData) ? currentData : await getModuleData(modId);
      if (!modData) continue;
      let dirty = false;
      for (const ch of (modData.chapters || [])) {
        for (const sp of (ch.spreads || [])) {
          for (const fig of (sp.figures || [])) {
            if (fig.src && fig.src.startsWith('data:image/')) {
              bytesBefore += fig.src.length;
              const res = await convertDataUrlToWebP(fig.src, 1280, 0.78);
              bytesAfter += res.dataUrl.length;
              if (res.changed) {
                fig.src = res.dataUrl;
                count++;
                dirty = true;
              }
            }
          }
        }
      }
      if (dirty) saveModuleData(modId, modData);
    }

    if (state.activeModId && currentData) {
      renderChapters(currentData);
    }
    const savedKB = Math.max(0, Math.round((bytesBefore - bytesAfter) / 1024));
    if (count > 0) {
      toast(`✓ ${count} تصویر به WebP تبدیل شد (حدود ${savedKB} کیلوبایت کاهش حجم).`);
    } else {
      toast('تمام تصاویر از قبل بهینه هستند یا تصویری برای تبدیل وجود ندارد.');
    }
  }

  // ---------- Export Standalone HTML (Backup vs Public Release) ----------
  // Capture the unrendered shell, before application or MathJax startup.
  const exportShell = IS_PUBLIC ? null : document.documentElement.cloneNode(true);

  async function inlineAssets(clone) {
    clone.querySelectorAll('script[src*="data-mod"], script[src*="data-neurophysio"]').forEach(el => el.remove());
    // Inline only local project assets; keep online CDN assets (MathJax, fonts)
    // as real external references in the exported standalone file.
    const assets = $$('link[href^="css/"],script[src]:not([src^="http://"]):not([src^="https://"]):not([src^="//"])', clone);
    if (!assets.length) return; // Already bundled backup
    if (location.protocol === 'file:' && !window.PORTAL_ASSETS) {
      // file:// blocks fetch of sibling files. Use the build-time asset pack.
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'js/export-assets.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
    await Promise.all(assets.map(async el => {
      const css = el.tagName === 'LINK';
      const path = el.getAttribute(css ? 'href' : 'src');
      let text;
      if (location.protocol === 'file:') {
        text = window.PORTAL_ASSETS[path.split('?')[0]];
      } else {
        const response = await fetch(path);
        if (!response.ok) throw new Error(path);
        text = await response.text();
      }
      if (!text) throw new Error(path);
      const inline = document.createElement(css ? 'style' : 'script');
      inline.textContent = text.replace(/<\/(script|style)/gi, '<\\/$1');
      el.replaceWith(inline);
    }));
  }

  async function fetchAsDataUrl(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(path);
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  async function exportStandaloneHtml(isPublicRelease) {
    try {
      await buildStandaloneHtml(isPublicRelease);
    } catch (error) {
      console.error(error);
      toast('ساخت خروجی ناموفق بود. فایل‌های پروژه را بررسی کنید.');
    }
  }

  async function buildStandaloneHtml(isPublicRelease) {
    if (state.editMode) syncDomToData();
    toast('در حال آماده‌سازی فایل...');
    const modules = {};
    const active = state.activeModId;
    const snapshot = currentData && deepClone(currentData);
    for (const id of getOrderedModuleIds()) {
      const data = (id === active && snapshot) ? snapshot : await getModuleData(id);
      modules[id] = { ...window.PORTAL_MODULES[id], data };
    }

    // Figures stored as project-relative paths (figures/...) must be embedded as
    // data URLs so the exported standalone file stays self-contained. Under
    // file:// fetching sibling files is blocked, so those keep their path.
    if (location.protocol !== 'file:') {
      for (const id of Object.keys(modules)) {
        const data = modules[id] && modules[id].data;
        if (!data || !data.chapters) continue;
        for (const ch of data.chapters) {
          for (const sp of (ch.spreads || [])) {
            for (const fig of (sp.figures || [])) {
              if (fig.src && !/^(data:|https?:)/.test(fig.src)) {
                try { fig.src = await fetchAsDataUrl(fig.src); } catch (e) { console.warn('[neurophysio-portal] figure inline failed:', fig.src, e); }
              }
            }
          }
        }
      }
    }

    const clone = exportShell.cloneNode(true);
    await inlineAssets(clone);
    const pubScript = clone.querySelector('#publishedStateScript');
    pubScript.textContent = `window.IS_PUBLIC_RELEASE = ${isPublicRelease};\n` +
      `window.PORTAL_STORAGE_PREFIX = 'neurophysio_${Date.now()}_';\n` +
      'window.PORTAL_MODULES = ' + JSON.stringify(modules).replaceAll('<', '\\u003c') + ';';

    // If Public Release: strip ALL editor UI elements automatically
    if (isPublicRelease) {
      clone.querySelectorAll('.editor-only-el').forEach(el => el.remove());
      clone.querySelectorAll('[contenteditable]').forEach(el => el.removeAttribute('contenteditable'));
    }

    const html = '<!DOCTYPE html>\n' + clone.outerHTML;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = isPublicRelease ? 'neurophysio-portal-public.html' : 'neurophysio-portal-backup.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(isPublicRelease
      ? '🚀 نسخه آماده انتشار عمومی (بدون بخش‌های ویرایش) دانلود شد!'
      : '✓ فایل پشتیبان همراه با ویرایش‌ها دانلود شد.');
  }

  // ---------- Lightbox (pan / zoom viewer) ----------
  const lightboxView = {
    scale: 1,
    tx: 0,
    ty: 0,
    maxScale: 6,
    srcKey: '',
    pointers: new Map(),
    pinch: null,
    drag: null,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    animTimer: 0
  };

  function lbEls() {
    return {
      overlay: $('#imageLightbox'),
      stage: $('#lightboxStage'),
      media: $('#lightboxMediaContainer'),
      img: $('#lightboxMediaContainer img'),
      level: $('#lightboxZoomLevel')
    };
  }

  function setLightboxScrollLock(lock) {
    const root = document.documentElement;
    if (lock) {
      const sbw = Math.max(0, window.innerWidth - root.clientWidth);
      document.body.style.paddingInlineEnd = sbw ? sbw + 'px' : '';
      root.classList.add('lightbox-open');
      document.body.classList.add('lightbox-open');
    } else {
      root.classList.remove('lightbox-open');
      document.body.classList.remove('lightbox-open');
      document.body.style.paddingInlineEnd = '';
    }
  }

  function openLightbox(chIdx, spIdx, figIdx) {
    const sp = currentData.chapters[chIdx].spreads[spIdx];
    state.lightbox = { figures: sp.figures || [], index: figIdx };
    const overlay = $('#imageLightbox');
    if (!overlay) return;
    renderLightbox(true);
    overlay.classList.remove('hidden');
    setLightboxScrollLock(true);
    // Measure only after the dialog is visible.
    requestAnimationFrame(() => {
      updateLightboxMaxScale();
      clampLightboxPan();
      applyLightboxTransform();
    });
    const closeBtn = $('#lightboxCloseBtn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });
    if (!lightboxHistoryActive) {
      lightboxHistoryActive = true;
      safePushHistory({ view: 'lightbox', modId: state.activeModId, targetId: null }, window.location.hash || '#home');
    }
  }

  function closeLightbox(opts) {
    const fromPopstate = !!(opts && opts.fromPopstate);
    const { overlay, stage, media } = lbEls();
    if (!overlay || overlay.classList.contains('hidden')) {
      lightboxHistoryActive = false;
      return;
    }
    overlay.classList.add('hidden');
    setLightboxScrollLock(false);
    lightboxView.pointers.clear();
    lightboxView.pinch = null;
    lightboxView.drag = null;
    lightboxView.srcKey = '';
    if (stage) stage.classList.remove('is-zoomed', 'is-dragging');
    if (media) media.innerHTML = '';
    if (lightboxHistoryActive) {
      lightboxHistoryActive = false;
      if (!fromPopstate && window.history.state && window.history.state.view === 'lightbox') {
        try { window.history.back(); } catch (e) { /* ignore */ }
      }
    }
  }

  function navigateLightbox(dir) {
    const figs = state.lightbox.figures;
    if (!figs || figs.length < 2) return;
    state.lightbox.index = (state.lightbox.index + dir + figs.length) % figs.length;
    renderLightbox(true);
    requestAnimationFrame(() => {
      updateLightboxMaxScale();
      clampLightboxPan();
      applyLightboxTransform();
    });
  }

  function renderLightbox(forceReset) {
    const { figures, index } = state.lightbox;
    const f = figures[index];
    if (!f) return;
    $('#lightboxCounter').textContent = `${index + 1} / ${figures.length}`;
    $('#lightboxTitle').innerHTML = figText(f, 'tag') || '<span class="lang-fa">تصویر</span><span class="lang-en">Figure</span>';
    $('#lightboxCaption').innerHTML = figText(f, 'caption');
    const prev = $('#lightboxPrevBtn');
    const next = $('#lightboxNextBtn');
    if (prev) prev.classList.toggle('hidden', figures.length < 2);
    if (next) next.classList.toggle('hidden', figures.length < 2);

    const { media, img } = lbEls();
    if (!media) return;
    const src = galleryText(resolveFigSrc(f.src));
    const key = `${index}|${src}`;
    if (!img || lightboxView.srcKey !== key) {
      lightboxView.srcKey = key;
      media.innerHTML = `<img src="${src}" ${figAltAttrs(f)} alt="${galleryText(figPlain(f, 'tag'))}" draggable="false">`;
      const fresh = media.querySelector('img');
      resetLightboxView();
      if (fresh) {
        const onReady = () => {
          updateLightboxMaxScale();
          clampLightboxPan();
          applyLightboxTransform();
        };
        fresh.addEventListener('load', onReady, { once: true });
        if (fresh.complete) onReady();
      }
    } else if (forceReset) {
      resetLightboxView();
    }
    updateLightboxZoomLabel();
    afterRender($('#imageLightbox'));
  }

  function updateLightboxMaxScale() {
    const { img } = lbEls();
    if (!img || !img.offsetWidth) return;
    const native = img.naturalWidth || img.offsetWidth;
    lightboxView.maxScale = Math.max(4, Math.min(10, (native / img.offsetWidth) * 2));
  }

  function applyLightboxTransform() {
    const { stage, img } = lbEls();
    if (img) {
      img.style.transform = `translate3d(${lightboxView.tx}px, ${lightboxView.ty}px, 0) scale(${lightboxView.scale})`;
    }
    if (stage) stage.classList.toggle('is-zoomed', lightboxView.scale > 1.01);
  }

  function updateLightboxZoomLabel() {
    const { level } = lbEls();
    if (level) level.textContent = Math.round(lightboxView.scale * 100) + '%';
  }

  function clampLightboxPan() {
    const { stage, img } = lbEls();
    if (!stage || !img) return;
    const viewW = stage.clientWidth;
    const viewH = stage.clientHeight;
    const imgW = img.offsetWidth * lightboxView.scale;
    const imgH = img.offsetHeight * lightboxView.scale;
    const maxX = Math.max(0, (imgW - viewW) / 2);
    const maxY = Math.max(0, (imgH - viewH) / 2);
    lightboxView.tx = Math.min(maxX, Math.max(-maxX, lightboxView.tx));
    lightboxView.ty = Math.min(maxY, Math.max(-maxY, lightboxView.ty));
  }

  function resetLightboxView() {
    lightboxView.scale = 1;
    lightboxView.tx = 0;
    lightboxView.ty = 0;
    lightboxView.pointers.clear();
    lightboxView.pinch = null;
    lightboxView.drag = null;
    const { stage } = lbEls();
    if (stage) stage.classList.remove('is-zoomed', 'is-dragging');
    applyLightboxTransform();
    updateLightboxZoomLabel();
  }

  // Zoom to `nextScale` keeping the content under (anchorX, anchorY) fixed.
  // Anchors default to the centre of the stage when omitted.
  function setLightboxZoom(nextScale, anchorX, anchorY, animate) {
    const { stage, img } = lbEls();
    if (!stage || !img) return;
    const s0 = lightboxView.scale;
    const s1 = Math.min(lightboxView.maxScale, Math.max(1, nextScale));
    if (Math.abs(s1 - s0) < 0.0005) return;
    const sr = stage.getBoundingClientRect();
    const cx = sr.left + sr.width / 2;
    const cy = sr.top + sr.height / 2;
    const ax = (typeof anchorX === 'number' ? anchorX : cx) - cx;
    const ay = (typeof anchorY === 'number' ? anchorY : cy) - cy;
    const ratio = s1 / s0;
    lightboxView.tx = ax - (ax - lightboxView.tx) * ratio;
    lightboxView.ty = ay - (ay - lightboxView.ty) * ratio;
    lightboxView.scale = s1;
    clampLightboxPan();
    if (animate) {
      img.classList.add('lightbox-anim');
      clearTimeout(lightboxView.animTimer);
      lightboxView.animTimer = setTimeout(() => img.classList.remove('lightbox-anim'), 240);
    } else {
      img.classList.remove('lightbox-anim');
    }
    applyLightboxTransform();
    updateLightboxZoomLabel();
  }

  function toggleLightboxZoomAt(x, y) {
    if (lightboxView.scale > 1.05) {
      setLightboxZoom(1, x, y, true);
    } else {
      setLightboxZoom(Math.min(lightboxView.maxScale, 2.5), x, y, true);
    }
  }

  function onLightboxPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    const { stage, img } = lbEls();
    if (!stage || !img) return;
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    lightboxView.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    img.classList.remove('lightbox-anim');

    if (lightboxView.pointers.size === 1) {
      const now = Date.now();
      const isDoubleTap = now - lightboxView.lastTapTime < 320 &&
        Math.hypot(e.clientX - lightboxView.lastTapX, e.clientY - lightboxView.lastTapY) < 28;
      if (isDoubleTap) {
        lightboxView.lastTapTime = 0;
        lightboxView.drag = null;
        toggleLightboxZoomAt(e.clientX, e.clientY);
        return;
      }
      lightboxView.lastTapTime = now;
      lightboxView.lastTapX = e.clientX;
      lightboxView.lastTapY = e.clientY;
      lightboxView.drag = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        tx0: lightboxView.tx,
        ty0: lightboxView.ty,
        moved: false
      };
    } else if (lightboxView.pointers.size === 2) {
      const pts = Array.from(lightboxView.pointers.values());
      lightboxView.pinch = {
        d0: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
        s0: lightboxView.scale,
        tx0: lightboxView.tx,
        ty0: lightboxView.ty,
        mx0: (pts[0].x + pts[1].x) / 2,
        my0: (pts[0].y + pts[1].y) / 2
      };
      lightboxView.drag = null;
    }
  }

  function onLightboxPointerMove(e) {
    if (!lightboxView.pointers.has(e.pointerId)) return;
    lightboxView.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const { stage, img } = lbEls();
    if (!stage || !img) return;
    const sr = stage.getBoundingClientRect();
    const cx = sr.left + sr.width / 2;
    const cy = sr.top + sr.height / 2;

    if (lightboxView.pointers.size >= 2 && lightboxView.pinch) {
      const pts = Array.from(lightboxView.pointers.values());
      const d = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const p = lightboxView.pinch;
      const s = Math.min(lightboxView.maxScale, Math.max(1, p.s0 * (d / p.d0)));
      const cX = (p.mx0 - cx - p.tx0) / p.s0;
      const cY = (p.my0 - cy - p.ty0) / p.s0;
      lightboxView.scale = s;
      lightboxView.tx = (midX - cx) - cX * s;
      lightboxView.ty = (midY - cy) - cY * s;
      clampLightboxPan();
      applyLightboxTransform();
      updateLightboxZoomLabel();
      e.preventDefault();
      return;
    }

    const d = lightboxView.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.hypot(dx, dy) > 4) d.moved = true;
    if (lightboxView.scale > 1.01) {
      if (d.moved) stage.classList.add('is-dragging');
      lightboxView.tx = d.tx0 + dx;
      lightboxView.ty = d.ty0 + dy;
      clampLightboxPan();
      applyLightboxTransform();
      e.preventDefault();
    }
  }

  function onLightboxPointerUp(e) {
    const { stage } = lbEls();
    lightboxView.pointers.delete(e.pointerId);
    if (lightboxView.pointers.size < 2) lightboxView.pinch = null;
    if (stage) {
      try { stage.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      stage.classList.remove('is-dragging');
    }
    const d = lightboxView.drag;
    lightboxView.drag = null;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    // Swipe between figures only when fully zoomed out. Same direction
    // convention as the inline gallery (swipeNavDir), in both RTL and LTR.
    if (lightboxView.scale <= 1.01 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      navigateLightbox(swipeNavDir(dx));
    }
  }

  function onLightboxPointerCancel(e) {
    const { stage } = lbEls();
    lightboxView.pointers.delete(e.pointerId);
    if (lightboxView.pointers.size < 2) lightboxView.pinch = null;
    if (lightboxView.drag && lightboxView.drag.id === e.pointerId) lightboxView.drag = null;
    if (stage) stage.classList.remove('is-dragging');
  }

  function onLightboxWheel(e) {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 0.05 : 0.0015;
    const factor = Math.exp(-e.deltaY * unit);
    setLightboxZoom(lightboxView.scale * factor, e.clientX, e.clientY, false);
  }

  function onLightboxKeydown(e) {
    const overlay = $('#imageLightbox');
    if (!overlay || overlay.classList.contains('hidden')) return;
    switch (e.key) {
      case 'Escape': e.preventDefault(); closeLightbox(); break;
      // Direction-aware: the arrow key toward the on-screen prev/next
      // button activates it (RTL: → = prev, ← = next; LTR mirrored).
      case 'ArrowLeft': e.preventDefault(); navigateLightbox(document.documentElement.dir === 'rtl' ? 1 : -1); break;
      case 'ArrowRight': e.preventDefault(); navigateLightbox(document.documentElement.dir === 'rtl' ? -1 : 1); break;
      case '+': case '=': e.preventDefault(); setLightboxZoom(lightboxView.scale + 0.5, null, null, true); break;
      case '-': case '_': e.preventDefault(); setLightboxZoom(lightboxView.scale - 0.5, null, null, true); break;
      case '0': e.preventDefault(); setLightboxZoom(1, null, null, true); break;
      default: break;
    }
  }

  function onLightboxResize() {
    const { overlay } = lbEls();
    if (!overlay || overlay.classList.contains('hidden')) return;
    updateLightboxMaxScale();
    clampLightboxPan();
    applyLightboxTransform();
  }

  // ---------- Reading Progress ----------
  function updateReadingProgress() {
    if (document.body.classList.contains('on-home')) return;
    const doc = document.documentElement;
    const scrollTop = window.scrollY || doc.scrollTop;
    const max = Math.max(1, doc.scrollHeight - window.innerHeight);
    const pct = Math.min(100, Math.max(0, Math.round((scrollTop / max) * 100)));
    $('#readingProgressBar').style.width = pct + '%';
    $('#tocProgressFill').style.width = pct + '%';
    $('#tocProgressPercent').textContent = pct + '%';
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Language & Theme
    $$('[data-lang-switch]').forEach(b => b.addEventListener('click', () => applyLang(b.dataset.langSwitch)));
    $$('[data-theme-switch]').forEach(b => b.addEventListener('click', () => applyTheme(b.dataset.themeSwitch)));

    // Home & Module Open
    $('#goHomeBtn').addEventListener('click', () => goHome());
    $('#brandHomeLink').addEventListener('click', e => { e.preventDefault(); goHome(); });

    // Intercept ALL in-module anchor links (#ne-summary-section, #ne-quiz-section, TOC chapters)
    // so they scroll smoothly and update History as #modX/targetId without ever triggering goHome()!
    document.addEventListener('click', e => {
      const link = e.target.closest('a[href^="#"]');
      if (!link || link.id === 'brandHomeLink') return;
      const raw = (link.getAttribute('href') || '').slice(1).trim();
      if (!raw || raw === 'home') return;
      if (state.activeModId) {
        const targetEl = document.getElementById(raw);
        if (targetEl) {
          e.preventDefault();
          document.body.classList.remove('sidebar-open');
          $('#sidebarBackdrop').classList.add('hidden');
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          safePushHistory(
            { view: 'module', modId: state.activeModId, targetId: raw },
            '#' + state.activeModId + '/' + raw
          );
        }
      }
    });
    document.addEventListener('click', e => {
      const openBtn = e.target.closest('[data-open-mod]');
      if (openBtn) {
        openModule(openBtn.dataset.openMod, openBtn.dataset.openTarget || null);
      }
    });

    // Sidebar Toggle
    $('#tocToggleBtn').addEventListener('click', () => {
      if (window.innerWidth <= 1024) {
        document.body.classList.toggle('sidebar-open');
        $('#sidebarBackdrop').classList.toggle('hidden', !document.body.classList.contains('sidebar-open'));
      } else {
        document.body.classList.toggle('sidebar-collapsed');
      }
    });
    $('#closeSidebarBtn').addEventListener('click', () => {
      document.body.classList.remove('sidebar-open');
      $('#sidebarBackdrop').classList.add('hidden');
    });
    $('#sidebarBackdrop').addEventListener('click', () => {
      document.body.classList.remove('sidebar-open');
      $('#sidebarBackdrop').classList.add('hidden');
    });
    $('#backToTopBtn').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    // Search
    $('#globalSearchInput').addEventListener('input', e => runSearch(e.target.value));
    $('#searchNextBtn').addEventListener('click', () => jumpSearchMatch(state.searchIdx + 1));
    $('#searchPrevBtn').addEventListener('click', () => jumpSearchMatch(state.searchIdx - 1));
    $('#searchClearBtn').addEventListener('click', () => { $('#globalSearchInput').value = ''; clearSearch(); });

    // Quiz clicks & filters
    $('#quizFilters').addEventListener('click', e => {
      const btn = e.target.closest('[data-qfilter]');
      if (!btn || !state.activeModId) return;
      state.quizFilter = btn.dataset.qfilter;
      renderQuiz(window.PORTAL_MODULES[state.activeModId]);
      $('#quizFilters .active').focus({preventScroll:true});
    });
    $('#quizList').addEventListener('click', e => {
      const optBtn = e.target.closest('.quiz-opt-btn');
      if (optBtn && !optBtn.disabled) {
        const questions = window.PORTAL_MODULES[state.activeModId].quiz;
        const idx = questions.findIndex(q => String(q.id) === optBtn.dataset.qid);
        if (idx < 0) return;
        state.quizAnswers[optBtn.dataset.qid] = Number(optBtn.dataset.opt);
        const card = quizCard(questions[idx], idx);
        optBtn.closest('.quiz-card-item').replaceWith(card);
        afterRender(card); // EN fallback marking for the freshly built card
        updateQuizStats(questions);
        typesetMath(card);
        const feedback = $('.quiz-exp-box', card);
        feedback.focus({preventScroll:true});
        feedback.scrollIntoView({block:'nearest', behavior:'smooth'});
        return;
      }
    });
    $('#quizResetBtn').addEventListener('click', () => {
      state.quizAnswers = {};
      state.quizFilter = 'all';
      if (state.activeModId) renderQuiz(window.PORTAL_MODULES[state.activeModId]);
      toast(state.langMode === 'en' ? 'Quiz reset.' : 'آزمون از نو شروع شد.');
    });

    // Study Toolbar
    $('#toggleStudyBarBtn').addEventListener('click', () => {
      state.studyBarOpen = !state.studyBarOpen;
      $('#studyToolbar').classList.toggle('hidden', !state.studyBarOpen);
      $('#toggleStudyBarBtn').classList.toggle('active', state.studyBarOpen);
      if (!state.studyBarOpen) setStudyTool('select');
    });
    $('#closeStudyBarBtn').addEventListener('click', () => {
      state.studyBarOpen = false;
      $('#studyToolbar').classList.add('hidden');
      $('#toggleStudyBarBtn').classList.remove('active');
      setStudyTool('select');
    });
    $$('[data-study-tool]').forEach(b => b.addEventListener('click', () => setStudyTool(b.dataset.studyTool)));
    $$('.color-swatch').forEach(b => b.addEventListener('click', () => {
      state.studyColor = b.dataset.color;
      $$('.color-swatch').forEach(x => x.classList.toggle('active', x === b));
      const cw = $('.custom-color-wrap');
      if (cw) cw.classList.remove('active');
    }));
    const customPicker = $('#customPenColor');
    if (customPicker) {
      const applyCustom = () => {
        state.studyColor = customPicker.value;
        $$('.color-swatch').forEach(x => x.classList.remove('active'));
        const cw = $('.custom-color-wrap');
        if (cw) {
          cw.classList.add('active');
          cw.style.background = customPicker.value;
        }
      };
      customPicker.addEventListener('input', applyCustom);
      customPicker.addEventListener('change', applyCustom);
    }
    $('#penSizeRange').addEventListener('input', e => { state.penSize = Number(e.target.value); });
    $('#atlasMain').addEventListener('mouseup', () => {
      if (state.studyTool === 'highlight' || state.studyTool === 'underline') applyTextAnnotation(state.studyTool);
    });
    // Eraser: removes pen strokes by geometric hit-testing and text marks by click/drag.
    function strokePoints(d) {
      const pts = [];
      const re = /[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g;
      let m;
      while ((m = re.exec(d || ''))) pts.push([Number(m[1]), Number(m[2])]);
      return pts;
    }
    function strokeHit(st, x, y, radius) {
      const pts = strokePoints(st.d);
      if (!pts.length) return false;
      const r2 = (radius + (Number(st.size) || 2.5) / 2) ** 2;
      if (pts.length === 1) return (pts[0][0] - x) ** 2 + (pts[0][1] - y) ** 2 <= r2;
      for (let i = 1; i < pts.length; i++) {
        const ax = pts[i - 1][0], ay = pts[i - 1][1];
        const bx = pts[i][0], by = pts[i][1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((x - ax) * dx + (y - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const cx = ax + t * dx, cy = ay + t * dy;
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) return true;
      }
      return false;
    }
    function eraseTextMarkAt(el) {
      const mark = el && el.closest ? el.closest('.atlas-hl, .atlas-ul') : null;
      if (!mark || !mark.parentNode) return false;
      const p = mark.parentNode;
      p.replaceChild(document.createTextNode(mark.textContent), mark);
      p.normalize();
      return true;
    }
    function erasePenStrokesAt(clientX, clientY) {
      const svg = $('#drawingLayer');
      if (!svg || !state.penStrokes.length) return false;
      const rect = svg.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const before = state.penStrokes.length;
      state.penStrokes = state.penStrokes.filter(st => !strokeHit(st, x, y, 12));
      if (state.penStrokes.length === before) return false;
      renderPenStrokes();
      saveStudyPenStrokes();
      return true;
    }
    function eraseAtEvent(e) {
      if (state.studyTool !== 'eraser') return;
      eraseTextMarkAt(e.target);
      erasePenStrokesAt(e.clientX, e.clientY);
    }
    $('#atlasMain').addEventListener('pointerdown', e => {
      if (state.studyTool !== 'eraser' || (typeof e.button === 'number' && e.button !== 0)) return;
      state.erasing = true;
      eraseAtEvent(e);
    });
    $('#atlasMain').addEventListener('pointermove', e => {
      if (!state.erasing || state.studyTool !== 'eraser') return;
      eraseAtEvent(e);
    });
    window.addEventListener('pointerup', () => { state.erasing = false; });
    window.addEventListener('pointercancel', () => { state.erasing = false; });
    $('#undoPenBtn').addEventListener('click', () => { state.penStrokes.pop(); renderPenStrokes(); saveStudyPenStrokes(); });
    $('#clearCanvasBtn').addEventListener('click', () => { state.penStrokes = []; renderPenStrokes(); saveStudyPenStrokes(); });
    $('#clearHighlightsBtn').addEventListener('click', () => {
      $$('.atlas-hl, .atlas-ul').forEach(m => {
        const p = m.parentNode;
        p.replaceChild(document.createTextNode(m.textContent), m);
        p.normalize();
      });
    });

    // Pen Drawing on SVG
    const svg = $('#drawingLayer');
    svg.addEventListener('pointerdown', e => {
      if (state.studyTool !== 'pen') return;
      state.drawing = true;
      const rect = svg.getBoundingClientRect();
      const x = (e.clientX - rect.left).toFixed(1);
      const y = (e.clientY - rect.top).toFixed(1);
      state.currentStroke = { color: state.studyColor, size: state.penSize, d: `M ${x} ${y}` };
      state.penStrokes.push(state.currentStroke);
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', e => {
      if (!state.drawing || !state.currentStroke) return;
      const rect = svg.getBoundingClientRect();
      const x = (e.clientX - rect.left).toFixed(1);
      const y = (e.clientY - rect.top).toFixed(1);
      state.currentStroke.d += ` L ${x} ${y}`;
      renderPenStrokes();
    });
    svg.addEventListener('pointerup', () => {
      if (!state.drawing) return;
      state.drawing = false;
      state.currentStroke = null;
      saveStudyPenStrokes();
    });

    // Gallery Navigation & Lightbox
    let galSwipeAt = 0; // suppress the synthetic click after a gallery swipe
    $('#atlasContent').addEventListener('click', e => {
      if (Date.now() - galSwipeAt < 400 && e.target.closest('.gallery-stage')) return;
      const lb = e.target.closest('[data-open-lightbox]');
      if (lb) {
        const [c, s, i] = lb.dataset.openLightbox.split(',').map(Number);
        openLightbox(c, s, i);
        return;
      }
      const nav = e.target.closest('[data-gal-nav]');
      if (nav) {
        const [c, s, dir] = nav.dataset.galNav.split(',').map(Number);
        const box = nav.closest('.figure-gallery-box');
        const spNav = currentData.chapters[c].spreads[s];
        const figs = (spNav.galleryFigures && spNav.galleryFigures.length) ? spNav.galleryFigures : (spNav.figures || []);
        const next = (Number(box.dataset.cur) + dir + figs.length) % figs.length;
        updateGalleryBox(box, c, s, next);
        return;
      }
      const th = e.target.closest('[data-gal-idx]');
      if (th) {
        const [c, s, i] = th.dataset.galIdx.split(',').map(Number);
        updateGalleryBox(th.closest('.figure-gallery-box'), c, s, i);
        return;
      }
      const gdel = e.target.closest('[data-gal-del]');
      if (gdel && state.editMode) {
        syncDomToData();
        const [c, s, i] = gdel.dataset.galDel.split(',').map(Number);
        currentData.chapters[c].spreads[s].figures.splice(i, 1);
        saveModuleData(state.activeModId, currentData);
        renderChapters(currentData);
      }
    });

    // Touch swipe support on inline gallery stages for mobile
    let galTouch = null;
    $('#atlasContent').addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { galTouch = null; return; }
      const stage = e.target.closest('.gallery-stage');
      if (!stage) { galTouch = null; return; }
      galTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY, box: stage.closest('.figure-gallery-box') };
    }, { passive: true });
    $('#atlasContent').addEventListener('touchend', e => {
      if (!galTouch || !galTouch.box || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - galTouch.x;
      const dy = e.changedTouches[0].clientY - galTouch.y;
      const box = galTouch.box;
      galTouch = null;
      if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      const c = Number(box.dataset.galCh);
      const s = Number(box.dataset.galSp);
      const spTouch = currentData && currentData.chapters[c] && currentData.chapters[c].spreads[s];
      const figs = spTouch
        ? ((spTouch.galleryFigures && spTouch.galleryFigures.length) ? spTouch.galleryFigures : spTouch.figures) : null;
      if (!figs || figs.length < 2) return;
      const dir = swipeNavDir(dx);
      const next = (Number(box.dataset.cur) + dir + figs.length) % figs.length;
      galSwipeAt = Date.now(); // the following click must not open the lightbox
      updateGalleryBox(box, c, s, next);
    }, { passive: true });

    const lbOverlay = $('#imageLightbox');
    const lbClose = $('#lightboxCloseBtn');
    const lbPrev = $('#lightboxPrevBtn');
    const lbNext = $('#lightboxNextBtn');
    const lbZoomIn = $('#lightboxZoomInBtn');
    const lbZoomOut = $('#lightboxZoomOutBtn');
    const lbZoomReset = $('#lightboxZoomResetBtn');
    if (lbClose) lbClose.addEventListener('click', closeLightbox);
    if (lbPrev) lbPrev.addEventListener('click', () => navigateLightbox(-1));
    if (lbNext) lbNext.addEventListener('click', () => navigateLightbox(1));
    if (lbZoomIn) lbZoomIn.addEventListener('click', () => setLightboxZoom(lightboxView.scale + 0.5, null, null, true));
    if (lbZoomOut) lbZoomOut.addEventListener('click', () => setLightboxZoom(lightboxView.scale - 0.5, null, null, true));
    if (lbZoomReset) lbZoomReset.addEventListener('click', () => setLightboxZoom(1, null, null, true));
    if (lbOverlay) lbOverlay.addEventListener('click', e => { if (e.target === lbOverlay) closeLightbox(); });

    const lbStage = $('#lightboxStage');
    if (lbStage) {
      lbStage.addEventListener('pointerdown', onLightboxPointerDown);
      lbStage.addEventListener('pointermove', onLightboxPointerMove);
      lbStage.addEventListener('pointerup', onLightboxPointerUp);
      lbStage.addEventListener('pointercancel', onLightboxPointerCancel);
      lbStage.addEventListener('wheel', onLightboxWheel, { passive: false });
    }
    document.addEventListener('keydown', onLightboxKeydown);
    window.addEventListener('resize', onLightboxResize);
    window.addEventListener('orientationchange', onLightboxResize);

    // ---------- Editor Controls (Disabled in Public Release) ----------
    if (!IS_PUBLIC) {
      $('#toggleEditModeBtn').addEventListener('click', () => toggleEditMode());
      $('#exitEditModeBtn').addEventListener('click', () => toggleEditMode(false));
      $('#collapseEditBarBtn').addEventListener('click', () => {
        const tb = $('#editToolbar');
        tb.classList.toggle('collapsed');
        $('#collapseEditBarBtn').textContent = tb.classList.contains('collapsed') ? '▼' : '▲';
      });
      $('#saveEditsBtn').addEventListener('click', () => { syncDomToData(); toast('تغییرات ذخیره شد ✓'); });
      $('#resetEditsBtn').addEventListener('click', () => {
        if (!confirm('آیا تمام ویرایش‌های این مبحث به نسخه اولیه بازگردد؟')) return;
        removeEntry(STORAGE_PREFIX + 'mod_' + state.activeModId);
        currentData = deepClone(window.PORTAL_MODULES[state.activeModId].data);
        renderChapters(currentData);
        renderTOC(currentData, window.PORTAL_MODULES[state.activeModId]);
        toast('مبحث به نسخه اولیه بازگردانده شد.');
      });
      $('#compressWebpBtn').addEventListener('click', compressAllImagesToWebP);
      $('#exportHtmlBtn').addEventListener('click', () => exportStandaloneHtml(false));
      $('#exportPublicHtmlBtn').addEventListener('click', () => exportStandaloneHtml(true));

      $$('[data-cmd]').forEach(b => b.addEventListener('click', () => document.execCommand(b.dataset.cmd, false, null)));
      $('#textColorInput').addEventListener('input', e => document.execCommand('foreColor', false, e.target.value));
      $('#bgColorInput').addEventListener('input', e => document.execCommand('hiliteColor', false, e.target.value));
      $('#dirRtlBtn').addEventListener('click', () => document.execCommand('justifyRight'));
      $('#dirLtrBtn').addEventListener('click', () => document.execCommand('justifyLeft'));

      // Add Chapter
      $('#addChapterBtn').addEventListener('click', () => {
        syncDomToData();
        const n = currentData.chapters.length + 1;
        currentData.chapters.push({
          id: state.activeModId + '-ch-' + Date.now(),
          indexLabel: String(n).padStart(2, '0'),
          titleFa: 'بخش جدید',
          titleEn: 'New Section',
          spreads: [{
            id: state.activeModId + '-sp-' + Date.now(),
            num: n + '.1',
            titleFa: 'زیربخش جدید',
            titleEn: 'New Subsection',
            blocks: [{ type: 'paragraph', html: '<div class="lang-fa" dir="rtl">متن فارسی...</div><div class="lang-en" dir="ltr">English text...</div>' }],
            figures: []
          }]
        });
        saveModuleData(state.activeModId, currentData);
        renderChapters(currentData);
        renderTOC(currentData, window.PORTAL_MODULES[state.activeModId]);
      });

      // Block / Spread / Chapter Actions
      $('#atlasContent').addEventListener('click', e => {
        const actBtn = e.target.closest('[data-act]');
        if (actBtn) {
          syncDomToData();
          const ci = Number(actBtn.dataset.ch);
          if (actBtn.dataset.act === 'add-spread') {
            const spNum = `${ci + 1}.${currentData.chapters[ci].spreads.length + 1}`;
            currentData.chapters[ci].spreads.push({
              id: state.activeModId + '-sp-' + Date.now(),
              num: spNum, titleFa: 'زیربخش جدید', titleEn: 'New Subsection',
              blocks: [], figures: []
            });
          } else if (actBtn.dataset.act === 'del-chapter') {
            if (confirm('این بخش حذف شود؟')) currentData.chapters.splice(ci, 1);
          } else if (actBtn.dataset.act === 'del-spread') {
            const si = Number(actBtn.dataset.sp);
            if (confirm('این زیربخش حذف شود؟')) currentData.chapters[ci].spreads.splice(si, 1);
          }
          saveModuleData(state.activeModId, currentData);
          renderChapters(currentData);
          renderTOC(currentData, window.PORTAL_MODULES[state.activeModId]);
          return;
        }

        const addBtn = e.target.closest('[data-add-block]');
        if (addBtn) {
          syncDomToData();
          const type = addBtn.dataset.addBlock;
          const ci = Number(addBtn.dataset.ch);
          const si = Number(addBtn.dataset.sp);
          if (type === 'table') {
            $('#tblTargetSpreadId').value = `${ci},${si}`;
            $('#addTableModal').classList.remove('hidden');
            return;
          }
          if (type === 'figure') {
            $('#figTargetSpreadId').value = `${ci},${si}`;
            setPastedPreview(null);
            $('#figFileInput').value = '';
            $('#figUrlInput').value = '';
            $('#figTagFaInput').value = '';
            $('#figTagEnInput').value = '';
            $('#figCaptionFaInput').value = '';
            $('#figCaptionEnInput').value = '';
            $('#addFigureModal').classList.remove('hidden');
            setTimeout(() => $('#figPasteZone').focus(), 50);
            return;
          }
          const templates = {
            paragraph: { type: 'paragraph', html: '<div class="lang-fa" dir="rtl">پاراگراف فارسی...</div><div class="lang-en" dir="ltr">English paragraph...</div>' },
            heading: { type: 'heading', html: '<span class="lang-fa" dir="rtl">عنوان جدید</span><span class="lang-en" dir="ltr">New Heading</span>' },
            list: { type: 'list', html: '<li><span class="lang-fa" dir="rtl">مورد اول</span><span class="lang-en" dir="ltr">First item</span></li>' },
            callout: { type: 'callout', style: 'exam', title: '<span class="lang-fa">نکته</span><span class="lang-en">Note</span>', html: '<div class="lang-fa">توضیح نکته...</div><div class="lang-en">Explanation...</div>' }
          };
          currentData.chapters[ci].spreads[si].blocks.push(templates[type]);
          saveModuleData(state.activeModId, currentData);
          renderChapters(currentData);
          return;
        }

        const blkAct = e.target.closest('[data-blk-act]');
        if (blkAct) {
          syncDomToData();
          const bEl = blkAct.closest('.content-block');
          const ci = Number(bEl.dataset.ch), si = Number(bEl.dataset.sp), bi = Number(bEl.dataset.blk);
          const arr = currentData.chapters[ci].spreads[si].blocks;
          const act = blkAct.dataset.blkAct;
          if (act === 'del') arr.splice(bi, 1);
          else if (act === 'up' && bi > 0) [arr[bi - 1], arr[bi]] = [arr[bi], arr[bi - 1]];
          else if (act === 'down' && bi < arr.length - 1) [arr[bi + 1], arr[bi]] = [arr[bi], arr[bi + 1]];
          saveModuleData(state.activeModId, currentData);
          renderChapters(currentData);
        }
      });

      // Table Modal
      $('#closeTableModalBtn').addEventListener('click', () => $('#addTableModal').classList.add('hidden'));
      $('#cancelTableModalBtn').addEventListener('click', () => $('#addTableModal').classList.add('hidden'));
      $('#addTableForm').addEventListener('submit', e => {
        e.preventDefault();
        const [ci, si] = $('#tblTargetSpreadId').value.split(',').map(Number);
        const r = Math.max(2, Number($('#tblRowsInput').value) || 3);
        const c = Math.max(1, Number($('#tblColsInput').value) || 3);
        const rows = Array.from({ length: r }, (_, ri) =>
          Array.from({ length: c }, (_, ci2) =>
            ri === 0
              ? `<span class="lang-fa">ستون ${ci2 + 1}</span><span class="lang-en">Col ${ci2 + 1}</span>`
              : `<span class="lang-fa">متن</span><span class="lang-en">Text</span>`
          )
        );
        currentData.chapters[ci].spreads[si].blocks.push({ type: 'table', rows });
        saveModuleData(state.activeModId, currentData);
        renderChapters(currentData);
        $('#addTableModal').classList.add('hidden');
      });

      // Add Figure Modal + DIRECT COPY-PASTE (Ctrl+V) + Drag & Drop
      const closeFig = () => $('#addFigureModal').classList.add('hidden');
      $('#closeAddFigureModalBtn').addEventListener('click', closeFig);
      $('#cancelAddFigureBtn').addEventListener('click', closeFig);
      $('#clearPastedImgBtn').addEventListener('click', () => setPastedPreview(null));

      document.addEventListener('paste', async e => {
        if ($('#addFigureModal').classList.contains('hidden')) return;
        const items = (e.clipboardData && e.clipboardData.items) || [];
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            e.preventDefault();
            const file = item.getAsFile();
            if (file) {
              const url = await fileToDataUrl(file);
              setPastedPreview(url);
              toast('تصویر با موفقیت Paste شد ✓');
            }
            return;
          }
        }
      });

      const pz = $('#figPasteZone');
      pz.addEventListener('dragover', e => { e.preventDefault(); pz.classList.add('drag-over'); });
      pz.addEventListener('dragleave', () => pz.classList.remove('drag-over'));
      pz.addEventListener('drop', async e => {
        e.preventDefault();
        pz.classList.remove('drag-over');
        const file = e.dataTransfer.files && e.dataTransfer.files[0];
        if (file && file.type.startsWith('image/')) {
          setPastedPreview(await fileToDataUrl(file));
          toast('تصویر اضافه شد ✓');
        }
      });

      $('#figFileInput').addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (file) setPastedPreview(await fileToDataUrl(file));
      });

      $('#addFigureForm').addEventListener('submit', e => {
        e.preventDefault();
        const [ci, si] = $('#figTargetSpreadId').value.split(',').map(Number);
        const src = state.pastedImageDataUrl || $('#figUrlInput').value.trim();
        if (!src) {
          toast('لطفاً یک تصویر Paste کنید، فایل انتخاب کنید یا لینک وارد نمایید.');
          return;
        }
        const tagFa = $('#figTagFaInput').value.trim();
        const tagEn = $('#figTagEnInput').value.trim();
        const captionFa = $('#figCaptionFaInput').value.trim();
        const captionEn = $('#figCaptionEnInput').value.trim();
        syncDomToData();
        currentData.chapters[ci].spreads[si].figures = currentData.chapters[ci].spreads[si].figures || [];
        currentData.chapters[ci].spreads[si].figures.push({ src, tagFa: tagFa || 'تصویر علمی', tagEn, captionFa, captionEn });
        saveModuleData(state.activeModId, currentData);
        renderChapters(currentData);
        closeFig();
        toast('تصویر به مبحث اضافه شد ✓');
      });

      // Formula Modal
      const closeMath = () => $('#mathModal').classList.add('hidden');
      const renderMathPreview = (tex) => {
        const box = $('#mathPreviewBox');
        if (!box) return;
        box.innerHTML = '';
        if (!tex || !tex.trim()) return;
        const span = document.createElement('span');
        span.className = 'mt-formula';
        span.setAttribute('dir', 'ltr');
        span.textContent = '\\(' + tex.trim() + '\\)';
        box.appendChild(span);
        typesetMath(box, true);
      };
      $('#openMathModalBtn').addEventListener('click', () => {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) state.savedRange = sel.getRangeAt(0).cloneRange();
        $('#mathModal').classList.remove('hidden');
      });
      $('#closeMathModalBtn').addEventListener('click', closeMath);
      $('#cancelMathModalBtn').addEventListener('click', closeMath);
      $('#mathPresetsRow').addEventListener('click', e => {
        const b = e.target.closest('[data-tex]');
        if (!b) return;
        $('#mathTexInput').value = b.dataset.tex;
        renderMathPreview(b.dataset.tex);
      });
      $('#mathTexInput').addEventListener('input', e => renderMathPreview(e.target.value));
      $('#mathInsertForm').addEventListener('submit', e => {
        e.preventDefault();
        const tex = $('#mathTexInput').value.trim();
        if (!tex) return;
        if (state.savedRange) {
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(state.savedRange);
        }
        const span = document.createElement('span');
        span.className = 'mt-formula';
        span.setAttribute('dir', 'ltr');
        span.textContent = '\\(' + tex + '\\)';
        const holder = document.createElement('div');
        holder.appendChild(span);
        holder.appendChild(document.createTextNode('\u00a0'));
        document.execCommand('insertHTML', false, holder.innerHTML);
        closeMath();
      });

      // Markdown Modal (reference modal UI — convert pasted markdown into a new block)
      const closeMarkdownDialog = () => {
        const dlg = $('#markdownDialog');
        if (!dlg) return;
        if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        else dlg.removeAttribute('open');
      };
      const updateMarkdownPreview = () => {
        const val = $('#markdownInput') ? $('#markdownInput').value : '';
        const preview = $('#markdownPreview');
        if (preview) {
          preview.innerHTML = markdownToHtml(val);
          if (val.trim()) typesetMath(preview, true);
        }
        const btn = $('#convertMarkdownBtn');
        if (btn) btn.disabled = !val.trim();
      };
      if ($('#openMarkdownBtn')) {
        $('#openMarkdownBtn').addEventListener('click', () => {
          if (!currentData || !state.activeModId) { toast('ابتدا یک مبحث را باز کنید.'); return; }
          let ci = 0, si = 0;
          const activeBlock = document.activeElement && document.activeElement.closest
            ? document.activeElement.closest('.content-block') : null;
          if (activeBlock && activeBlock.dataset.ch !== undefined) {
            ci = Number(activeBlock.dataset.ch);
            si = Number(activeBlock.dataset.sp || 0);
          } else {
            outer: for (let c = 0; c < currentData.chapters.length; c++) {
              const sps = currentData.chapters[c].spreads || [];
              for (let k = 0; k < sps.length; k++) {
                if (sps[k].blocks && sps[k].blocks.length) { ci = c; si = k; break outer; }
              }
            }
          }
          state.markdownTarget = { ci, si };
          const ch = currentData.chapters[ci];
          const sp = ch && ch.spreads && ch.spreads[si];
          const labelEl = $('#markdownDestLabel');
          if (labelEl) labelEl.textContent = ch ? ((sp && !sp.hideHeader && sp.titleFa) ? sp.titleFa : ch.titleFa) : '';
          const ta = $('#markdownInput');
          if (ta) ta.value = '';
          const prev = $('#markdownPreview');
          if (prev) prev.innerHTML = '';
          const btn = $('#convertMarkdownBtn');
          if (btn) btn.disabled = true;
          const dlg = $('#markdownDialog');
          if (dlg) {
            if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); }
            else dlg.setAttribute('open', '');
          }
          if (ta) setTimeout(() => ta.focus(), 30);
        });
      }
      if ($('#closeMarkdownBtn')) $('#closeMarkdownBtn').addEventListener('click', closeMarkdownDialog);
      if ($('#cancelMarkdownBtn')) $('#cancelMarkdownBtn').addEventListener('click', closeMarkdownDialog);
      if ($('#markdownInput')) $('#markdownInput').addEventListener('input', updateMarkdownPreview);
      if ($('#markdownForm')) {
        $('#markdownForm').addEventListener('submit', e => {
          e.preventDefault();
          const md = $('#markdownInput') ? $('#markdownInput').value.trim() : '';
          if (!md) return;
          syncDomToData();
          const target = state.markdownTarget || { ci: 0, si: 0 };
          const ch = currentData && currentData.chapters[target.ci];
          const sp = ch && ch.spreads && ch.spreads[target.si];
          if (!sp) return;
          sp.blocks.push({ type: 'markdown', html: markdownToHtml(md) });
          saveModuleData(state.activeModId, currentData);
          renderChapters(currentData);
          renderTOC(currentData, window.PORTAL_MODULES[state.activeModId]);
          closeMarkdownDialog();
          toast('مارک‌داون به بخش اضافه شد ✓');
        });
      }

      // Ctrl+S shortcut
      document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.editMode) {
          e.preventDefault();
          syncDomToData();
          toast('ذخیره شد ✓');
        }
      });
    }

    window.addEventListener('scroll', updateReadingProgress, { passive: true });

    // Real Browser Back / Forward navigation (Desktop & Mobile)
    window.addEventListener('popstate', e => {
      const overlay = $('#imageLightbox');
      if (overlay && !overlay.classList.contains('hidden')) {
        closeLightbox({ fromPopstate: true });
        return;
      }
      const st = e.state;
      if (st && st.view === 'module' && st.modId) {
        if (state.activeModId === st.modId) {
          if (st.targetId) {
            const el = document.getElementById(st.targetId);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        } else {
          openModule(st.modId, st.targetId || null, { fromPopstate: true });
        }
        return;
      }
      const cleanHash = String(window.location.hash || '').replace(/^#/, '').trim();
      if (state.activeModId && cleanHash && cleanHash !== 'home' && !cleanHash.includes('/')) {
        const inPageEl = document.getElementById(cleanHash);
        if (inPageEl && !(window.PORTAL_MODULES && window.PORTAL_MODULES[cleanHash])) {
          inPageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      const route = parseRouteHash(window.location.hash);
      if (route.view === 'module' && route.modId) {
        if (state.activeModId === route.modId) {
          const el = route.targetId ? document.getElementById(route.targetId) : null;
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          else window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          openModule(route.modId, route.targetId, { fromPopstate: true });
        }
      } else {
        goHome({ fromPopstate: true });
      }
    });
  }

  function updateGalleryBox(box, chIdx, spIdx, idx) {
    const sp = currentData.chapters[chIdx].spreads[spIdx];
    const figs = (sp.galleryFigures && sp.galleryFigures.length) ? sp.galleryFigures : (sp.figures || []);
    const f = figs[idx];
    if (!f) return;
    box.dataset.cur = idx;
    const counterText = `${idx + 1} / ${figs.length}`;
    $('.gallery-counter', box).textContent = counterText;
    const mobCounter = $('.gallery-mob-counter', box);
    if (mobCounter) mobCounter.textContent = counterText;
    const galImg = $('.gallery-media img', box);
    galImg.alt = figPlain(f, 'tag');
    galImg.setAttribute('data-alt-fa', f.tagFa || '');
    galImg.setAttribute('data-alt-en', f.tagEn || '');
    $('.gallery-fig-tag', box).innerHTML = figText(f, 'tag') || '<span class="lang-fa">تصویر</span><span class="lang-en">Figure</span>';
    $('.gallery-media img', box).src = resolveFigSrc(f.src); $('.gallery-media img', box).setAttribute('data-orig-src', f.src);
    const lbIdx = Math.max(0, (sp.figures || figs).indexOf(f));
    $('.gallery-media', box).dataset.openLightbox = `${chIdx},${spIdx},${lbIdx}`;
    const zoomBtn = $('.gallery-zoom-btn', box);
    if (zoomBtn) zoomBtn.dataset.openLightbox = `${chIdx},${spIdx},${lbIdx}`;
    
    $('.gallery-cap-text', box).innerHTML = figText(f, 'caption');
    const del = $('[data-gal-del]', box);
    if (del) del.dataset.galDel = `${chIdx},${spIdx},${idx}`;
    $$('.gallery-thumb', box).forEach((t, i) => {
      t.classList.toggle('active', i === idx);
      if (i === idx && t.scrollIntoView) {
        t.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    });
    afterRender(box);
  }


  // ---------- Snowfall, Reading Progress & Study Key Toggle ----------
  function initSnowEffects() {
    const studyKeyBtn = $('#quizStudyModeBtn');
    if (studyKeyBtn) {
      studyKeyBtn.addEventListener('click', () => {
        state.quizShowAllKeys = !state.quizShowAllKeys;
        studyKeyBtn.classList.toggle('active', state.quizShowAllKeys);
        studyKeyBtn.setAttribute('aria-pressed', String(state.quizShowAllKeys));
        if (state.activeModId && window.PORTAL_MODULES[state.activeModId]) {
          renderQuiz(window.PORTAL_MODULES[state.activeModId]);
        }
      });
    }

    const progBar = $('#readingProgressBar');
    if (progBar) {
      const updateProg = () => {
        const h = document.documentElement.scrollHeight - window.innerHeight;
        const pct = h > 0 ? Math.min(100, Math.max(0, (window.scrollY / h) * 100)) : 0;
        progBar.style.width = pct.toFixed(2) + '%';
      };
      window.addEventListener('scroll', updateProg, { passive: true });
      updateProg();
    }

    const canvas = $('#snowCanvas');
    const snowBtn = $('#snowToggleBtn');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let snowEnabled = localStorage.getItem('neurophysio_snow_mode') !== 'off' && !motionPreference.matches;
    let rafId = null;
    const flakes = [];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const count = Math.min(48, Math.max(22, Math.floor(window.innerWidth / 34)));
    for (let i = 0; i < count; i++) {
      flakes.push({
        x: Math.random() * window.innerWidth,
        y: Math.random() * window.innerHeight,
        r: 1.4 + Math.random() * 2.8,
        vy: 0.45 + Math.random() * 0.85,
        vx: (Math.random() - 0.5) * 0.45,
        a: 0.25 + Math.random() * 0.55,
        wobble: Math.random() * Math.PI * 2
      });
    }

    let lastFrame = 0;
    const drawSnow = (now) => {
      rafId = null;
      if (!snowEnabled || document.hidden || motionPreference.matches) return;
      // Snow falls ONLY on the homepage (body.on-home), never distracting inside study chapters!
      if (!document.body.classList.contains('on-home')) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.style.display = 'none';
        return;
      }
      if (canvas.style.display === 'none') canvas.style.display = 'block';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      const dt = lastFrame ? Math.min((now - lastFrame) / 16.667, 3) : 1;
      lastFrame = now;
      flakes.forEach(f => {
        f.wobble += 0.014 * dt;
        f.y += f.vy * dt;
        f.x += (f.vx + Math.sin(f.wobble) * 0.35) * dt;
        if (f.y > window.innerHeight + 6) { f.y = -6; f.x = Math.random() * window.innerWidth; }
        if (f.x > window.innerWidth + 6) f.x = -6;
        if (f.x < -6) f.x = window.innerWidth + 6;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = isDark
          ? `rgba(237, 233, 254, ${f.a * 0.85})`
          : `rgba(167, 139, 250, ${f.a * 0.34})`;
        ctx.fill();
      });
      rafId = requestAnimationFrame(drawSnow);
    };

    const syncSnow = () => {
      const active = snowEnabled && !document.hidden && !motionPreference.matches && document.body.classList.contains('on-home');
      canvas.style.display = active ? 'block' : 'none';
      if (snowBtn) {
        snowBtn.classList.toggle('active', snowEnabled);
        snowBtn.setAttribute('aria-pressed', String(snowEnabled));
      }
      if (active) {
        if (!rafId) rafId = requestAnimationFrame(drawSnow);
      } else {
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        lastFrame = 0;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };
    document.addEventListener('visibilitychange', syncSnow);
    window.addEventListener('hashchange', syncSnow);
    new MutationObserver(syncSnow).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    motionPreference.addEventListener('change', syncSnow);

    if (snowBtn) {
      snowBtn.addEventListener('click', () => {
        snowEnabled = !snowEnabled;
        localStorage.setItem('neurophysio_snow_mode', snowEnabled ? 'on' : 'off');
        syncSnow();
      });
    }
    syncSnow();

    // 4. Homepage Category Filter
    const catBar = $('#portalCategoryFilter');
    if (catBar) {
      // Movement / cortex & behavior / autonomic & brain fluids.
      // Prefer the catalog category, fall back to module order ranges.
      const catRanges = {
        all:       (n) => true,
        movement:  (n) => n >= 1 && n <= 3,
        cortex:    (n) => n >= 4 && n <= 6,
        autonomic: (n) => n >= 7 && n <= 8,
      };
      catBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.cat-pill');
        if (!btn) return;
        const cat = btn.dataset.pcat || 'all';
        catBar.querySelectorAll('.cat-pill').forEach(b => b.classList.toggle('active', b === btn));
        const pred = catRanges[cat] || catRanges.all;
        $$('#portalModulesGrid > *').forEach((card, idx) => {
          const mAttr = card.getAttribute('data-mod') || card.getAttribute('data-open-mod') || '';
          const mMatch = mAttr.match(/\d+/);
          const num = mMatch ? parseInt(mMatch[0], 10) : (idx + 1);
          const cardCat = card.getAttribute('data-cat');
          card.style.display = (cat === 'all' || (cardCat ? cardCat === cat : pred(num))) ? '' : 'none';
        });
      });
    }
  }

  // ---------- Init ----------
  async function init() {
    adaptGiModules();
    try {
      await initStorage();
    } catch (e) {
      console.warn('[neurophysio-portal] storage init failed:', e);
    }
    applyLang(state.langMode);
    applyTheme(state.themeMode);
    renderHomepage();
    bindEvents();
    initSnowEffects();
    updateStorageUsage();

    // Restore route from URL hash on initial load (supports deep links & Back/Forward)
    const initialRoute = parseRouteHash(window.location.hash);
    if (initialRoute.view === 'module' && initialRoute.modId) {
      safeReplaceHistory({ view: 'home', modId: null, targetId: null }, '#home');
      openModule(initialRoute.modId, initialRoute.targetId);
    } else {
      safeReplaceHistory({ view: 'home', modId: null, targetId: null }, '#home');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { init(); });
  else init();
})();
