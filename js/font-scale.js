/* Site-wide font scaling (persisted), Bacteriology v15 range/steps:
   80–160% in 5% steps. Single source of truth: this script only sets
   --font-scale / --user-font-scale (+ data-font-scale-value); the root
   font-size itself lives in css/font-scale.css so the responsive
   baselines (16px / 14px / 13.5px) are never overridden inline and
   nothing scales twice. Loaded in <head> on every page (index,
   flashcards, games hub + game pages, mindmap) so the stored scale
   applies before first paint. Ctrl +/−/0 work like Bacteriology. */
(function () {
  var KEY = 'neurophysiology-font-scale', MIN = 0.8, MAX = 1.6, STEP = 0.05;
  function get() {
    var v = NaN;
    try { v = parseFloat(localStorage.getItem(KEY)); } catch (e) {}
    return (v >= MIN && v <= MAX) ? v : 1;
  }
  function apply(v) {
    v = Math.min(MAX, Math.max(MIN, Math.round(v * 100) / 100));
    var root = document.documentElement;
    root.style.setProperty('--user-font-scale', v);
    root.style.setProperty('--font-scale', v);
    root.setAttribute('data-font-scale-value', String(v));
    try { localStorage.setItem(KEY, String(v)); } catch (e) {}
    document.querySelectorAll('[data-font-scale-label]').forEach(function (el) {
      el.textContent = String(Math.round(v * 100)).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }) + '٪';
    });
    document.querySelectorAll('[data-font-scale="down"]').forEach(function (b) { b.disabled = v <= MIN; });
    document.querySelectorAll('[data-font-scale="up"]').forEach(function (b) { b.disabled = v >= MAX; });
    window.dispatchEvent(new CustomEvent('neuro-font-scale', { detail: { scale: v } }));
    document.dispatchEvent(new CustomEvent('neuro-font-scale', { detail: { scale: v } }));
    return v;
  }
  window.NeuroFontScale = { get: get, apply: apply, step: function (d) { return apply(get() + d); } };
  apply(get());
  document.addEventListener('DOMContentLoaded', function () { apply(get()); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-font-scale]');
    if (!b || b.disabled) return;
    var a = b.getAttribute('data-font-scale');
    if (a === 'up') apply(get() + STEP);
    else if (a === 'down') apply(get() - STEP);
    else if (a === 'reset') apply(1);
  });
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); apply(get() + STEP); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); apply(get() - STEP); }
    else if (e.key === '0') { e.preventDefault(); apply(1); }
  });
})();
