// Animations. Everything here is decoration: the site works the same with it switched off.
const still = matchMedia('(prefers-reduced-motion: reduce)');
const SEL = '.card, .tile, .spine, .rank-row, .entry, .person, .char, .stat-tile, .made-card, .taste-card, .cal-item, .section-head, .reveal';

let lastHash = null, live = false, batch = 0, batchTimer;
const seen = new WeakSet();

const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((hits) => {
  hits.forEach((h) => {
    if (!h.isIntersecting) return;
    io.unobserve(h.target);
    const spine = h.target.classList.contains('spine');
    // `translate` and `scale`, not `transform`, so hover tilts are never overridden.
    h.target.animate?.([
      { opacity: 0, translate: spine ? '0 60px' : '0 26px', scale: spine ? '1' : '.94' },
      { opacity: 1, translate: '0 0', scale: '1' },
    ], { duration: 520, delay: Math.min(batch++, 14) * (spine ? 30 : 45), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
    clearTimeout(batchTimer);
    batchTimer = setTimeout(() => { batch = 0; }, 80);
  });
}, { threshold: 0.05 }) : null;

function watch(root) {
  if (!live || !io || still.matches) return;
  const list = [...(root.matches?.(SEL) ? [root] : []), ...root.querySelectorAll(SEL)];
  list.forEach((el) => { if (!seen.has(el)) { seen.add(el); io.observe(el); } });
}

/** Call after each route. Only a new address animates, so saving a rating doesn't replay the page. */
export function pageEntered(app) {
  const fresh = location.hash !== lastHash;
  lastHash = location.hash;
  live = fresh;
  if (!fresh || still.matches) return;
  app.animate?.([{ opacity: 0, translate: '0 14px' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: 'ease-out' });
  watch(app);
}

/** Count a number up from zero. */
export function countUp(el, to, decimals = 0) {
  if (still.matches || !el) return;
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 900);
    el.textContent = (to * (1 - (1 - k) ** 3)).toFixed(decimals);
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A small burst of panel-shaped confetti where you clicked. */
export function burst(x, y) {
  if (still.matches) return;
  for (let i = 0; i < 12; i++) {
    const s = document.createElement('i');
    s.className = 'spark';
    s.style.left = `${x}px`; s.style.top = `${y}px`;
    document.body.append(s);
    const a = (i / 12) * Math.PI * 2, d = 36 + Math.random() * 34;
    const anim = s.animate?.([
      { transform: 'translate(-50%,-50%) rotate(0) scale(1)', opacity: 1 },
      { transform: `translate(${Math.cos(a) * d - 4}px, ${Math.sin(a) * d - 4}px) rotate(${180 + i * 30}deg) scale(.2)`, opacity: 0 },
    ], { duration: 620, easing: 'cubic-bezier(.1,.7,.3,1)' });
    if (anim) anim.onfinish = () => s.remove(); else s.remove();
  }
}

export function init(app) {
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && watch(n)))).observe(app, { childList: true, subtree: true });
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-act="set-score"], [data-act="set-status"], [data-act="plus-one"], .qa-pop [data-s]');
    if (b) burst(e.clientX, e.clientY);
  }, true);
}
