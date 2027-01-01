/* Native In-Browser Spaced-Repetition Flashcard Studio (SM-2 + localStorage)
   Neurophysiology portal (🧠, light-purple theme), adapted from the Bacteriology
   js/flashcards.js system. Powers ALL module MCQs (faculty (professor) +
   basic-sciences) + exam-night summary cards across all
   8 neurophysiology modules, bilingual FA/EN, with zero external apps.
   Works standalone on flashcards.html (auto-open) and as an in-page modal
   wherever [data-open-fc] triggers exist. */
(function () {
  'use strict';

  const STORAGE_KEY = 'neurophysiology_fc_v1';
  const OPT_FA = ['الف', 'ب', 'ج', 'د', 'هـ'];
  const OPT_EN = ['A', 'B', 'C', 'D', 'E'];
  const MOD_NUMS = [1, 2, 3, 4, 5, 6, 7, 8];
  const MOD_COUNT = MOD_NUMS.length;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getModMeta() {
    return MOD_NUMS.map((num) => {
      const id = 'mod' + String(num).padStart(2, '0');
      const pm = (window.PORTAL_MODULES && (window.PORTAL_MODULES['mod' + num] || window.PORTAL_MODULES[id]))
        || (window.GI_MODULES || []).find(m => m && Number(m.number) === num)
        || {};
      return {
        id,
        num,
        icon: pm.icon || '📚',
        fa: (pm.titleFa || ('مبحث ' + num)).replace(/^مبحث\s+[^:]+:\s*/, ''),
        en: (pm.titleEn || ('Module ' + num)).replace(/^Module\s+\d+:\s*/i, '')
      };
    });
  }

  let allCards = [];
  let loadedMods = new Set();
  let loadingPromise = null;
  let state = loadState();
  let activeMod = 'all';
  let activeType = 'all'; // all | due | professor | basic_sciences | summary | starred
  let deck = [];
  let cursor = 0;
  let flipped = false;
  let pickedOpt = null;
  let modalEl = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (_) {}
    return {}; // cardId -> { reps, interval, ease, due, starred }
  }

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
  }

  function faNum(n) {
    return String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }

  function isEnMode() {
    return document.documentElement.getAttribute('data-lang-mode') === 'en';
  }

  function ensureModuleScript(modNum) {
    const fileId = 'mod' + String(modNum).padStart(2, '0');
    const modObj = (window.GI_MODULES || []).find(m => m && (m.id === fileId || Number(m.number) === modNum));
    if (modObj) {
      loadedMods.add(fileId);
      return Promise.resolve(modObj);
    }
    return new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = `js/modules/${fileId}.js`;
      sc.async = true;
      sc.onload = () => {
        const found = (window.GI_MODULES || []).find(m => m && (m.id === fileId || Number(m.number) === modNum));
        if (found) loadedMods.add(fileId);
        resolve(found || null);
      };
      sc.onerror = () => reject(new Error('Failed to load ' + fileId));
      document.body.appendChild(sc);
    });
  }

  function ensureAllModulesLoaded() {
    if (allCards.length > 0 && loadedMods.size === MOD_COUNT) return Promise.resolve(allCards);
    if (loadingPromise) return loadingPromise;
    loadingPromise = Promise.all(MOD_NUMS.map((num) => ensureModuleScript(num)))
      .then(mods => {
        const cards = [];
        mods.forEach(mod => {
          if (!mod) return;
          const modId = 'mod' + String(mod.number).padStart(2, '0');
          const meta = getModMeta().find(x => x.num === Number(mod.number)) || { icon: '📚', fa: mod.titleFa, en: mod.titleEn };
          const secTitle = {};
          (mod.sections || []).forEach(s => { secTitle[s.id] = { fa: s.titleFa || '', en: s.titleEn || s.titleFa || '' }; });
          // 1. MCQ Cards — every question of the module, truthfully typed
          (mod.quiz || []).forEach((q, qi) => {
            const qt = (q.questionType === 'basic_sciences' || q.questionType === 'professor')
              ? q.questionType : 'professor';
            cards.push({
              id: `${modId}-q-${q.id || qi}`,
              modId,
              modNum: mod.number,
              modIcon: meta.icon,
              modFa: meta.fa,
              modEn: meta.en,
              kind: 'mcq',
              qType: qt,
              num: qi + 1,
              sectionId: q.sectionId || null,
              sectionFa: (secTitle[q.sectionId] || {}).fa || '',
              sectionEn: (secTitle[q.sectionId] || {}).en || '',
              stemFa: q.stemFa || '',
              stemEn: q.stemEn || q.stemFa || '',
              options: q.options || [],
              correctIndex: Number(q.correctIndex || 0),
              rationaleFa: q.rationaleFa || '',
              rationaleEn: q.rationaleEn || q.rationaleFa || ''
            });
          });
          // 2. Summary Cards — every exam-night summary card of the module
          (mod.summary || []).forEach((sc, si) => {
            cards.push({
              id: `${modId}-s-${si}`,
              modId,
              modNum: mod.number,
              modIcon: meta.icon,
              modFa: meta.fa,
              modEn: meta.en,
              kind: 'summary',
              qType: 'summary',
              num: si + 1,
              sectionId: null,
              sectionFa: '',
              sectionEn: '',
              titleFa: sc.titleFa || '',
              titleEn: sc.titleEn || sc.titleFa || '',
              points: sc.points || []
            });
          });
        });
        allCards = cards;
        loadingPromise = null;
        return allCards;
      })
      .catch(err => {
        loadingPromise = null;
        throw err;
      });
    return loadingPromise;
  }

  function countBy(pred) { return allCards.filter(pred).length; }

  function getCardRec(id) {
    return state[id] || { reps: 0, interval: 0, ease: 2.5, due: 0, starred: false };
  }

  function sm2Next(rec, grade) {
    // grade: 1=again, 2=hard, 3=good, 4=easy
    let reps = rec.reps || 0;
    let interval = rec.interval || 0;
    let ease = rec.ease || 2.5;
    if (grade === 1) {
      reps = 0;
      interval = 0;
      ease = Math.max(1.3, ease - 0.2);
    } else if (grade === 2) {
      interval = reps === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
      reps += 1;
      ease = Math.max(1.3, ease - 0.12);
    } else if (grade === 3) {
      if (reps === 0) interval = 1;
      else if (reps === 1) interval = 3;
      else interval = Math.max(4, Math.round(interval * ease));
      reps += 1;
    } else {
      if (reps === 0) interval = 4;
      else if (reps === 1) interval = 7;
      else interval = Math.max(8, Math.round(interval * ease * 1.3));
      reps += 1;
      ease = Math.min(3.0, ease + 0.15);
    }
    const due = grade === 1 ? Date.now() + 2 * 60 * 1000 : Date.now() + interval * 86400 * 1000;
    return { reps, interval, ease, due, starred: !!rec.starred };
  }

  function intervalLabel(days, en) {
    if (days <= 0) return en ? 'This session' : 'همین جلسه';
    if (days === 1) return en ? '1 day' : '۱ روز';
    return en ? `${days} days` : `${faNum(days)} روز`;
  }

  function buildDeck() {
    const now = Date.now();
    deck = allCards.filter(c => {
      if (activeMod !== 'all' && c.modId !== activeMod) return false;
      const rec = getCardRec(c.id);
      if (activeType === 'due') return rec.due === 0 || rec.due <= now;
      if (activeType === 'basic_sciences') return c.qType === 'basic_sciences';
      if (activeType === 'professor') return c.qType === 'professor';
      if (activeType === 'summary') return c.kind === 'summary';
      if (activeType === 'starred') return !!rec.starred;
      return true;
    });
    cursor = 0;
    flipped = false;
    pickedOpt = null;
  }

  function computeStats() {
    const now = Date.now();
    const scoped = allCards.filter(c => activeMod === 'all' || c.modId === activeMod);
    let reviewed = 0, mastered = 0, due = 0, starred = 0;
    scoped.forEach(c => {
      const r = getCardRec(c.id);
      if (r.starred) starred++;
      if (r.reps > 0) reviewed++;
      if (r.interval >= 3) mastered++;
      if (r.due === 0 || r.due <= now) due++;
    });
    return { total: scoped.length, reviewed, mastered, due, starred };
  }

  function createModal() {
    if (modalEl) return modalEl;
    const div = document.createElement('div');
    div.id = 'flashcardStudioModal';
    div.className = 'fc-modal';
    div.hidden = true;
    div.setAttribute('role', 'dialog');
    div.setAttribute('aria-modal', 'true');
    div.innerHTML = `
      <div class="fc-backdrop" data-fc-close></div>
      <div class="fc-shell">
        <div class="fc-header">
          <div class="fc-title-wrap">
            <span class="fc-logo" aria-hidden="true"><span aria-hidden="true" style="font-size:1.6rem;line-height:1">🧠</span></span>
            <div>
              <h2 class="fc-title"></h2>
              <div class="fc-subtitle"></div>
            </div>
          </div>
          <div class="fc-header-stats"></div>
          <button type="button" class="fc-lang-btn" data-font-scale="down" title="کوچک‌تر کردن قلم">A−</button>
          <button type="button" class="fc-lang-btn" data-font-scale="up" title="بزرگ‌تر کردن قلم">A+</button>
          <button type="button" class="fc-lang-btn" id="fcLangBtn" title="FA / EN">EN</button>
          <button type="button" class="fc-close-btn" data-fc-close aria-label="Close">✕</button>
        </div>

        <div class="fc-toolbar">
          <select class="fc-select" id="fcModSelect" aria-label="Module"></select>
          <div class="fc-pills" id="fcTypePills"></div>
          <div class="fc-tool-actions">
            <button type="button" class="fc-mini-btn" id="fcShuffleBtn">🔀</button>
            <button type="button" class="fc-mini-btn" id="fcResetBtn">↺</button>
          </div>
        </div>

        <div class="fc-progress-track"><div class="fc-progress-fill" id="fcProgressFill"></div></div>

        <div class="fc-stage" id="fcStage">
          <div class="fc-loading" id="fcLoading"></div>
        </div>

        <div class="fc-controls" id="fcControls"></div>
      </div>
    `;
    document.body.appendChild(div);
    modalEl = div;

    div.addEventListener('click', e => {
      if (e.target.closest('[data-fc-close]')) { closeStudio(); return; }
      if (e.target.closest('#fcLangBtn')) {
        const en = !isEnMode();
        document.documentElement.setAttribute('data-lang-mode', en ? 'en' : 'fa');
        document.documentElement.setAttribute('lang', en ? 'en' : 'fa');
        renderStudio();
        return;
      }
      const typeBtn = e.target.closest('[data-fc-type]');
      if (typeBtn) {
        activeType = typeBtn.getAttribute('data-fc-type');
        buildDeck();
        renderStudio();
        return;
      }
      const optBtn = e.target.closest('[data-fc-opt]');
      if (optBtn && !flipped) {
        pickedOpt = Number(optBtn.getAttribute('data-fc-opt'));
        flipped = true;
        renderCardAndControls();
        return;
      }
      const gradeBtn = e.target.closest('[data-fc-grade]');
      if (gradeBtn) {
        gradeCurrent(Number(gradeBtn.getAttribute('data-fc-grade')));
        return;
      }
      if (e.target.closest('[data-fc-star]')) {
        const c = deck[cursor];
        if (c) {
          const r = getCardRec(c.id);
          r.starred = !r.starred;
          state[c.id] = r;
          saveState();
          renderStats();
          renderCardAndControls();
        }
        return;
      }
      if (e.target.closest('#fcJumpBtn')) {
        const c = deck[cursor];
        if (c && c.sectionId) {
          const route = `#mod${c.modNum}/${c.sectionId}`;
          if (document.body && document.body.dataset.fcStandalone) {
            window.location.href = 'index.html' + route;
          } else {
            closeStudio();
            window.location.hash = route;
          }
        }
        return;
      }
      if (e.target.closest('#fcPrevBtn')) {
        if (deck.length) { cursor = (cursor - 1 + deck.length) % deck.length; flipped = false; pickedOpt = null; renderCardAndControls(); }
        return;
      }
      if (e.target.closest('#fcNextBtn')) {
        if (deck.length) { cursor = (cursor + 1) % deck.length; flipped = false; pickedOpt = null; renderCardAndControls(); }
        return;
      }
      if (e.target.closest('#fcFlipBtn') || (e.target.closest('#fcCardInner') && !e.target.closest('button,a'))) {
        flipped = !flipped;
        renderCardAndControls();
      }
    });

    div.querySelector('#fcModSelect').addEventListener('change', e => {
      activeMod = e.target.value;
      buildDeck();
      renderStudio();
    });

    div.querySelector('#fcShuffleBtn').addEventListener('click', () => {
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      cursor = 0; flipped = false; pickedOpt = null;
      renderCardAndControls();
    });

    div.querySelector('#fcResetBtn').addEventListener('click', () => {
      const en = isEnMode();
      if (!confirm(en ? 'Reset all saved flashcard progress?' : 'تمام پیشرفت و نشان‌گذاری‌های ذخیره‌شدهٔ فلش‌کارت پاک شود؟')) return;
      state = {};
      saveState();
      buildDeck();
      renderStudio();
    });

    document.addEventListener('keydown', e => {
      if (!modalEl || modalEl.hidden) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (e.key === 'Escape') { closeStudio(); return; }
      if (!deck.length) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        flipped = !flipped;
        renderCardAndControls();
      } else if (e.key === 'ArrowLeft') {
        cursor = isEnMode() ? (cursor - 1 + deck.length) % deck.length : (cursor + 1) % deck.length;
        flipped = false; pickedOpt = null; renderCardAndControls();
      } else if (e.key === 'ArrowRight') {
        cursor = isEnMode() ? (cursor + 1) % deck.length : (cursor - 1 + deck.length) % deck.length;
        flipped = false; pickedOpt = null; renderCardAndControls();
      } else if (e.key.toLowerCase() === 's') {
        const btn = modalEl.querySelector('[data-fc-star]');
        if (btn) btn.click();
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        gradeCurrent(Number(e.key));
      }
    });

    return modalEl;
  }

  function gradeCurrent(grade) {
    const c = deck[cursor];
    if (!c) return;
    const nextRec = sm2Next(getCardRec(c.id), grade);
    state[c.id] = nextRec;
    saveState();
    // If rated "Again", re-insert a few cards ahead so the learner recalls it in this session!
    if (grade === 1 && deck.length > 2) {
      const copy = deck.splice(cursor, 1)[0];
      const insertAt = Math.min(deck.length, cursor + 3);
      deck.splice(insertAt, 0, copy);
      if (cursor >= deck.length) cursor = 0;
    } else {
      cursor = (cursor + 1) % deck.length;
    }
    flipped = false;
    pickedOpt = null;
    renderStats();
    renderCardAndControls();
  }

  function renderStats() {
    if (!modalEl) return;
    const en = isEnMode();
    const st = computeStats();
    const el = modalEl.querySelector('.fc-header-stats');
    el.innerHTML = `
      <span class="fc-stat-pill"><b>${en ? st.due : faNum(st.due)}</b> ${en ? 'Due' : 'در نوبت'}</span>
      <span class="fc-stat-pill is-ok"><b>${en ? st.mastered : faNum(st.mastered)}</b> ${en ? 'Mastered' : 'مسلط'}</span>
      <span class="fc-stat-pill is-star"><b>${en ? st.starred : faNum(st.starred)}</b> ${en ? 'Starred' : 'نشان‌شده'}</span>
    `;
  }

  function renderStudio() {
    if (!modalEl) return;
    const en = isEnMode();
    modalEl.querySelector('.fc-shell').setAttribute('dir', en ? 'ltr' : 'rtl');
    modalEl.querySelector('#fcLangBtn').textContent = en ? 'فا' : 'EN';
    const nQ = countBy(c => c.kind === 'mcq');
    const nBs = countBy(c => c.qType === 'basic_sciences');
    const nProf = countBy(c => c.qType === 'professor');
    const nSum = countBy(c => c.kind === 'summary');
    modalEl.querySelector('.fc-title').textContent = en
      ? 'Interactive Neurophysiology Flashcards (Spaced Repetition)'
      : 'فلش‌کارت تعاملی فیزیولوژی اعصاب';
    modalEl.querySelector('.fc-subtitle').textContent = allCards.length
      ? (en
        ? `${nQ} MCQs (${nProf} faculty + ${nBs} basic-sciences) + ${nSum} exam-night summary cards (8 modules) • SM-2 progress saved locally`
        : `${faNum(nQ)} سؤال (${faNum(nProf)} سؤالات اساتید + ${faNum(nBs)} سؤالات علوم پایه) + ${faNum(nSum)} کارت خلاصهٔ شب‌امتحانی (۸ مبحث) • ذخیرهٔ خودکار پیشرفت در مرورگر`)
      : (en ? 'Loading…' : 'در حال بارگذاری…');

    const sel = modalEl.querySelector('#fcModSelect');
    sel.innerHTML = `<option value="all">${en ? `All Modules (8) — ${allCards.length} cards` : `همهٔ مباحث (۸) — ${faNum(allCards.length)} کارت`}</option>` +
      getModMeta().map(m => {
        const n = countBy(c => c.modId === m.id);
        const label = en ? `Module ${m.num}: ${m.en} (${n})` : `مبحث ${faNum(m.num)}: ${m.fa} (${faNum(n)})`;
        return `<option value="${m.id}" ${activeMod === m.id ? 'selected' : ''}>${m.icon} ${esc(label)}</option>`;
      }).join('');
    sel.value = activeMod;

    const types = [
      ['all', en ? 'All' : 'همه'],
      ['due', en ? 'Due Now' : 'مرور امروز'],
      ['basic_sciences', en ? 'Basic Sciences Questions' : 'سؤالات علوم پایه'],
      ['professor', en ? 'Faculty Questions' : 'سؤالات اساتید'],
      ['summary', en ? 'Summaries' : 'خلاصه‌ها'],
      ['starred', en ? '★ Starred' : '★ نشان‌شده']
    ];
    modalEl.querySelector('#fcTypePills').innerHTML = types.map(([k, lbl]) =>
      `<button type="button" class="fc-pill ${activeType === k ? 'is-active' : ''}" data-fc-type="${k}">${lbl}</button>`
    ).join('');

    modalEl.querySelector('#fcShuffleBtn').textContent = en ? '🔀 Shuffle' : '🔀 تصادفی';
    modalEl.querySelector('#fcResetBtn').textContent = en ? '↺ Reset' : '↺ بازنشانی';

    renderStats();
    renderCardAndControls();
  }

  function renderCardAndControls() {
    if (!modalEl) return;
    const en = isEnMode();
    const stage = modalEl.querySelector('#fcStage');
    const ctrls = modalEl.querySelector('#fcControls');
    const fill = modalEl.querySelector('#fcProgressFill');

    if (!deck.length) {
      fill.style.width = '100%';
      stage.innerHTML = `<div class="fc-empty"><div style="font-size:2.4rem">🎉</div><strong>${en ? 'No cards match this filter!' : 'کارتی در این فیلتر باقی نمانده!'}</strong><p>${en ? 'Try switching to All Cards or another module.' : 'فیلتر را روی «همه» بگذارید یا مبحث دیگری را انتخاب کنید.'}</p></div>`;
      ctrls.innerHTML = '';
      return;
    }

    const c = deck[cursor];
    const rec = getCardRec(c.id);
    const pct = Math.round(((cursor + 1) / deck.length) * 100);
    fill.style.width = pct + '%';

    const typeBadge = c.kind === 'summary'
      ? `<span class="fc-badge is-sum">${en ? 'Summary' : 'خلاصهٔ شب‌امتحانی'}</span>`
      : c.qType === 'basic_sciences'
        ? `<span class="fc-badge is-bs">${en ? 'Basic Sciences' : 'سؤالات علوم پایه'}</span>`
        : c.qType === 'professor'
          ? `<span class="fc-badge is-cha">${en ? 'Faculty Questions' : 'سؤالات اساتید'}</span>`
          : `<span class="fc-badge">${en ? 'Faculty Questions' : 'سؤالات اساتید'}</span>`;

    const counterTxt = en ? `${cursor + 1} / ${deck.length}` : `${faNum(cursor + 1)} از ${faNum(deck.length)}`;
    const secTxt = (en ? c.sectionEn : c.sectionFa)
      ? `<span class="fc-card-sec">${esc(en ? c.sectionEn : c.sectionFa)}</span>` : '';
    const topMeta = `
      <div class="fc-card-meta">
        <span class="fc-card-ch">${c.modIcon} ${en ? `Module ${c.modNum}: ${esc(c.modEn)}` : `مبحث ${faNum(c.modNum)}: ${esc(c.modFa)}`}</span>
        ${secTxt}
        <div class="fc-card-badges">
          ${typeBadge}
          <span class="fc-counter">${counterTxt}</span>
          <button type="button" class="fc-star-btn ${rec.starred ? 'is-on' : ''}" data-fc-star title="${en ? 'Star (S)' : 'نشان‌گذاری (S)'}">${rec.starred ? '★' : '☆'}</button>
        </div>
      </div>`;

    let frontBody = '';
    let backBody = '';
    if (c.kind === 'mcq') {
      const stem = en ? c.stemEn : c.stemFa;
      const optLabels = en ? OPT_EN : OPT_FA;
      const optsHtml = (c.options || []).map((o, oi) => {
        const txt = typeof o === 'object' ? (en ? (o.en || o.fa) : (o.fa || o.en)) : String(o);
        return `<button type="button" class="fc-opt-btn" data-fc-opt="${oi}"><span class="fc-opt-lbl">${optLabels[oi] || oi + 1}</span><span>${esc(txt)}</span></button>`;
      }).join('');
      frontBody = `<div class="fc-stem">${esc(stem)}</div><div class="fc-opts-grid">${optsHtml}</div><div class="fc-hint">${en ? 'Pick an option or press Space / click card to reveal answer' : 'یک گزینه انتخاب کنید یا برای دیدن پاسخ، روی کارت بزنید (Space)'}</div>`;

      const corrObj = c.options[c.correctIndex];
      const corrTxt = typeof corrObj === 'object' ? (en ? (corrObj.en || corrObj.fa) : (corrObj.fa || corrObj.en)) : String(corrObj || '');
      const statusBanner = pickedOpt === null
        ? ''
        : pickedOpt === c.correctIndex
          ? `<div class="fc-pick-msg is-ok">✅ ${en ? 'Correct!' : 'آفرین! پاسخ درست را انتخاب کردید.'}</div>`
          : `<div class="fc-pick-msg is-bad">❌ ${en ? `You picked ${optLabels[pickedOpt]}` : `گزینهٔ انتخابی شما: ${optLabels[pickedOpt]}`}</div>`;
      const rat = en ? c.rationaleEn : c.rationaleFa;
      backBody = `
        ${statusBanner}
        <div class="fc-answer-box">
          <span class="fc-ans-lbl">${en ? 'Correct Answer' : 'پاسخ صحیح'}: ${optLabels[c.correctIndex] || ''}</span>
          <div class="fc-ans-txt">${esc(corrTxt)}</div>
        </div>
        ${rat ? `<div class="fc-rationale">${esc(rat)}</div>` : ''}
        ${c.sectionId ? `<button type="button" class="fc-jump-link" id="fcJumpBtn">📖 ${en ? 'Open section in guide' : 'مطالعهٔ این بخش در جزوه'}</button>` : ''}
      `;
    } else {
      const title = en ? c.titleEn : c.titleFa;
      frontBody = `<div class="fc-sum-prompt">${en ? 'Recall the key points for:' : 'نکات کلیدی این محور را به یاد بیاورید:'}</div><div class="fc-stem is-big">${esc(title)}</div><div class="fc-hint">${en ? 'Press Space or click to check summary points' : 'برای مقایسه با خلاصهٔ شب‌امتحانی کلیک کنید (Space)'}</div>`;
      const pts = (c.points || []).map(p => {
        const txt = typeof p === 'object' ? (en ? (p.en || p.fa) : (p.fa || p.en)) : String(p);
        return `<li>${esc(txt)}</li>`;
      }).join('');
      backBody = `<div class="fc-answer-box is-sum"><span class="fc-ans-lbl">${esc(title)}</span><ul class="fc-sum-list">${pts}</ul></div>`;
    }

    stage.innerHTML = `
      <div class="fc-card-wrap ${flipped ? 'is-flipped' : ''}">
        <div class="fc-card-inner" id="fcCardInner">
          <div class="fc-face fc-front">${topMeta}<div class="fc-face-body">${frontBody}</div></div>
          <div class="fc-face fc-back">${topMeta}<div class="fc-face-body">${backBody}</div></div>
        </div>
      </div>
    `;

    const r1 = sm2Next(rec, 1), r2 = sm2Next(rec, 2), r3 = sm2Next(rec, 3), r4 = sm2Next(rec, 4);
    ctrls.innerHTML = flipped
      ? `
        <div class="fc-grade-row">
          <button type="button" class="fc-grade-btn is-again" data-fc-grade="1"><b>${en ? 'Again' : 'دوباره'}</b><span>${intervalLabel(r1.interval, en)} (1)</span></button>
          <button type="button" class="fc-grade-btn is-hard" data-fc-grade="2"><b>${en ? 'Hard' : 'سخت'}</b><span>${intervalLabel(r2.interval, en)} (2)</span></button>
          <button type="button" class="fc-grade-btn is-good" data-fc-grade="3"><b>${en ? 'Good' : 'خوب'}</b><span>${intervalLabel(r3.interval, en)} (3)</span></button>
          <button type="button" class="fc-grade-btn is-easy" data-fc-grade="4"><b>${en ? 'Easy' : 'آسان'}</b><span>${intervalLabel(r4.interval, en)} (4)</span></button>
        </div>
        <div class="fc-nav-row">
          <button type="button" class="fc-nav-btn" id="fcPrevBtn">${en ? '← Prev' : '→ قبلی'}</button>
          <button type="button" class="fc-nav-btn is-primary" id="fcFlipBtn">${en ? '↻ Show Question' : '↻ نمایش سؤال'}</button>
          <button type="button" class="fc-nav-btn" id="fcNextBtn">${en ? 'Next →' : 'بعدی ←'}</button>
        </div>`
      : `
        <div class="fc-nav-row">
          <button type="button" class="fc-nav-btn" id="fcPrevBtn">${en ? '← Prev' : '→ قبلی'}</button>
          <button type="button" class="fc-nav-btn is-primary" id="fcFlipBtn">${en ? '↻ Show Answer (Space)' : '↻ نمایش پاسخ (Space)'}</button>
          <button type="button" class="fc-nav-btn" id="fcNextBtn">${en ? 'Next →' : 'بعدی ←'}</button>
        </div>`;
  }

  function openStudio(modId, type) {
    createModal();
    activeMod = modId || 'all';
    activeType = type || 'all';
    modalEl.hidden = false;
    document.body.style.overflow = 'hidden';
    const stage = modalEl.querySelector('#fcStage');
    const en = isEnMode();
    if (!allCards.length) {
      stage.innerHTML = `<div class="fc-loading">${en ? 'Loading bilingual flashcards…' : 'در حال بارگذاری فلش‌کارت‌های دوزبانه…'}</div>`;
    }
    ensureAllModulesLoaded()
      .then(() => {
        buildDeck();
        renderStudio();
      })
      .catch(err => {
        stage.innerHTML = `<div class="fc-empty">⚠️ ${en ? 'Could not load cards: ' : 'خطا در بارگذاری کارت‌ها: '}${esc(err.message)}</div>`;
      });
  }

  function closeStudio() {
    if (!modalEl) return;
    modalEl.hidden = true;
    document.body.style.overflow = '';
    // Standalone flashcards page: closing returns to the portal home.
    if (document.body && document.body.dataset.fcStandalone) {
      window.location.href = 'index.html';
    }
  }

  // Global entry points + delegated triggers (same contract as Bacteriology)
  window.openFlashcards = openStudio;
  window.GI_FC = {
    open: openStudio,
    counts: function () {
      const per = {};
      getModMeta().forEach(m => {
        per[m.id] = {
          total: countBy(c => c.modId === m.id),
          mcq: countBy(c => c.modId === m.id && c.kind === 'mcq'),
          summary: countBy(c => c.modId === m.id && c.kind === 'summary')
        };
      });
      return {
        total: allCards.length,
        mcq: countBy(c => c.kind === 'mcq'),
        basic_sciences: countBy(c => c.qType === 'basic_sciences'),
        professor: countBy(c => c.qType === 'professor'),
        summary: countBy(c => c.kind === 'summary'),
        perModule: per
      };
    },
    loaded: function () { return ensureAllModulesLoaded(); }
  };
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-open-fc], #openFlashcardsBtn');
    if (!btn) return;
    e.preventDefault();
    const modId = btn.getAttribute('data-open-fc') || 'all';
    openStudio(modId, 'all');
  });
})();
