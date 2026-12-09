import * as A from './anilist.js';
import * as D from './db.js';
import * as CH from './chapters.js';
import * as R from './reader.js';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u) => (/^(https?:\/\/|data:image\/(jpeg|png|webp|gif);base64,)/i.test(u || '') ? u : '');
const STATUS = { reading: 'Reading', completed: 'Completed', planning: 'Plan to read', on_hold: 'On hold', dropped: 'Dropped' };

const S = { user: null, profile: null, list: new Map(), token: 0 };
// AniList has no chapter total for ongoing series, so chapters read is capped at this instead.
const UNKNOWN_MAX = 2000;

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3200);
}

/* ---------- modal ---------- */
function openModal(html, onMount) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet glass" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  document.body.style.overflow = 'hidden';
  onMount?.(m);
  m.querySelector('input,select,textarea,button')?.focus();
}
function closeModal() {
  const m = $('#modal');
  m.hidden = true;
  m.innerHTML = '';
  document.body.style.overflow = '';
}
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden && !document.querySelector('.cropper')) closeModal(); });

/* ---------- avatar / images ---------- */
function avatarEl(p, cls = 'm', extra = '') {
  const src = safeImg(p?.avatar);
  const letter = esc((p?.displayName || p?.username || '?').trim()[0]?.toUpperCase() || '?');
  return src
    ? `<img class="avatar ${cls} ${extra}" src="${esc(src)}" alt="">`
    : `<div class="avatar ${cls} ${extra}">${letter}</div>`;
}

/**
 * Drag-and-zoom cropper. Shows the picked image in a w:h frame (circle guide when `round`),
 * lets the user move and zoom it, and resolves with { url, state } (a JPEG data URL and the
 * position to restore next time), or null if cancelled. Throws if the file isn't a readable image.
 */
async function openCropper(file, { w, h, round = false, label = 'photo', maxChars = 450000, state = null }) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('Could not read that image. Try a JPG, PNG or WebP.'); }

  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'cropper';
    root.innerHTML = `
      <div class="sheet glass crop-sheet" role="dialog" aria-modal="true" aria-label="Adjust ${label}">
        <h2>Adjust ${label}</h2>
        <p class="sub">Drag the image to choose what shows. Scroll, pinch or use the slider to zoom.</p>
        <div class="crop-view ${round ? 'round' : 'rect'}" tabindex="0" aria-label="Crop area. Arrow keys move the image, plus and minus zoom."><canvas></canvas></div>
        <div class="range-row crop-zoom"><span aria-hidden="true">−</span><input type="range" min="1" max="5" step="0.01" value="1" aria-label="Zoom"><span aria-hidden="true">+</span></div>
        <div class="foot-actions"><button type="button" class="btn ghost" data-crop="cancel">Cancel</button><button type="button" class="btn primary" data-crop="ok">Apply</button></div>
      </div>`;
    document.body.append(root);

    const view = $('.crop-view', root), canvas = $('canvas', root), zoomEl = $('input[type=range]', root);
    const avail = Math.max(160, Math.min(720 - 52, window.innerWidth - 40 - 52));
    const VW = round ? Math.min(340, avail) : avail;
    const VH = Math.round((VW * h) / w);
    view.style.width = VW + 'px';
    view.style.height = VH + 'px';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(VW * dpr);
    canvas.height = Math.round(VH * dpr);
    const ctx = canvas.getContext('2d');

    // View state: zoom z (1 = image just covers the frame) and (cx, cy) = the image point at the frame's centre.
    const minS = Math.max(VW / bmp.width, VH / bmp.height);
    let z = Math.min(5, Math.max(1, state?.z || 1));
    let cx = (state?.fx ?? 0.5) * bmp.width;
    let cy = (state?.fy ?? 0.5) * bmp.height;
    const s = () => minS * z;
    const clamp = () => {
      const hw = VW / s() / 2, hh = VH / s() / 2;
      cx = Math.min(bmp.width - hw, Math.max(hw, cx));
      cy = Math.min(bmp.height - hh, Math.max(hh, cy));
    };
    const paintTo = (c, cw, ch) => {
      const g = c.getContext('2d');
      const sw = VW / s(), sh = VH / s();
      g.fillStyle = '#111';
      g.fillRect(0, 0, cw, ch);
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, cx - sw / 2, cy - sh / 2, sw, sh, 0, 0, cw, ch);
    };
    let raf = 0;
    const redraw = () => { clamp(); if (!raf) raf = requestAnimationFrame(() => { raf = 0; paintTo(canvas, canvas.width, canvas.height); }); };
    const setZoom = (v) => { z = Math.min(5, Math.max(1, v)); zoomEl.value = z; redraw(); };
    zoomEl.value = z;
    clamp();
    paintTo(canvas, canvas.width, canvas.height);

    // Drag to move; two fingers to pinch-zoom.
    const ptrs = new Map();
    let pinch = 0;
    const dist = () => { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    view.addEventListener('pointerdown', (e) => {
      view.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      view.classList.add('grabbing');
      if (ptrs.size === 2) pinch = dist();
    });
    view.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size === 2) { const d = dist(); if (pinch) setZoom((z * d) / pinch); pinch = d; }
      else { cx -= dx / s(); cy -= dy / s(); redraw(); }
    });
    const release = (e) => { ptrs.delete(e.pointerId); pinch = 0; if (!ptrs.size) view.classList.remove('grabbing'); };
    view.addEventListener('pointerup', release);
    view.addEventListener('pointercancel', release);
    view.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(z * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    zoomEl.addEventListener('input', () => { z = +zoomEl.value; redraw(); });
    view.addEventListener('keydown', (e) => {
      const step = 24 / s();
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv) { e.preventDefault(); cx += mv[0]; cy += mv[1]; redraw(); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(z * 1.1); }
      else if (e.key === '-') { e.preventDefault(); setZoom(z / 1.1); }
    });

    const render = () => {
      clamp();
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      paintTo(out, w, h);
      let q = 0.86, url = out.toDataURL('image/jpeg', q);
      while (url.length > maxChars && q > 0.45) { q -= 0.1; url = out.toDataURL('image/jpeg', q); } // keep the profile document small
      return { url, state: { z, fx: cx / bmp.width, fy: cy / bmp.height } };
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } };
    const finish = (val) => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      root.remove();
      bmp.close?.();
      resolve(val);
    };
    document.addEventListener('keydown', onKey);
    root.addEventListener('mousedown', (e) => { if (e.target === root) finish(null); });
    $('[data-crop=cancel]', root).addEventListener('click', () => finish(null));
    $('[data-crop=ok]', root).addEventListener('click', () => finish(render()));
    view.focus();
  });
}

/* ---------- formatting ---------- */
const fmtScore = (n) => (n ? (n / 10).toFixed(1) : '–');
const joinedOn = (ts) => (ts?.toDate ? ts.toDate().toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '');

/* ---------- reading activity tracker ---------- */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function activityLevel(n) {
  if (!n || n <= 0) return 0;
  if (n <= 2) return 1;
  if (n <= 5) return 2;
  if (n <= 10) return 3;
  return 4;
}

function formatDayLabel(d, count) {
  const dateStr = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  if (!count) return `No chapters read on ${dateStr}`;
  return `${count} ${count === 1 ? 'chapter' : 'chapters'} read on ${dateStr}`;
}

function computeStreaks(activity = {}) {
  const valid = Object.entries(activity)
    .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && v > 0)
    .map(([k]) => k)
    .sort();
  if (!valid.length) return { current: 0, longest: 0 };

  let longest = 1, run = 1;
  for (let i = 1; i < valid.length; i++) {
    const prevNext = localDateKey(addDays(parseDateKey(valid[i - 1]), 1));
    if (prevNext === valid[i]) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = addDays(today, -1);
  let cursor = (activity[localDateKey(today)] || 0) > 0
    ? today
    : ((activity[localDateKey(yesterday)] || 0) > 0 ? yesterday : null);
  let current = 0;
  while (cursor && (activity[localDateKey(cursor)] || 0) > 0) {
    current++;
    cursor = addDays(cursor, -1);
  }
  return { current, longest };
}

function activityYears(activity = {}) {
  const cur = new Date().getFullYear();
  const yrs = new Set();
  for (const [k, v] of Object.entries(activity)) {
    if (v > 0 && /^\d{4}-\d{2}-\d{2}$/.test(k)) {
      const y = Number(k.slice(0, 4));
      if (y <= cur) yrs.add(y);
    }
  }
  return [...yrs].sort((a, b) => b - a);
}

function buildHeatmapHtml(activity = {}, range = 'rolling', isMe = false) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const isRolling = range === 'rolling';
  const yearNum = isRolling ? today.getFullYear() : Number(range);

  const rangeStart = isRolling ? addDays(today, -364) : new Date(yearNum, 0, 1);
  const rangeEnd = isRolling ? today : new Date(yearNum, 11, 31);
  const gridStart = addDays(rangeStart, -rangeStart.getDay());

  const weeks = [];
  let wCursor = gridStart;
  while (wCursor <= rangeEnd) {
    const col = [];
    for (let dow = 0; dow < 7; dow++) {
      const d = addDays(wCursor, dow);
      const inRange = d >= rangeStart && d <= rangeEnd && d <= today;
      const key = localDateKey(d);
      const count = inRange ? Math.max(0, Math.floor(Number(activity[key]) || 0)) : 0;
      col.push({ d, key, count, inRange });
    }
    weeks.push(col);
    wCursor = addDays(wCursor, 7);
  }

  let totalCh = 0, activeDays = 0;
  for (const col of weeks) {
    for (const cell of col) {
      if (cell.inRange && cell.count > 0) {
        totalCh += cell.count;
        activeDays++;
      }
    }
  }

  const monthLabels = [];
  let lastLabelCol = -4;
  weeks.forEach((col, ci) => {
    const firstOfMonth = col.find((c) => c.inRange && c.d.getDate() === 1) || (ci === 0 ? col.find((c) => c.inRange) : null);
    if (firstOfMonth && ci - lastLabelCol >= 3) {
      monthLabels.push({ col: ci, text: MONTHS[firstOfMonth.d.getMonth()] });
      lastLabelCol = ci;
    }
  });

  const streaks = computeStreaks(activity);
  const years = activityYears(activity);
  const periodLabel = isRolling ? 'in the last year' : `in ${yearNum}`;

  const monthsRow = Array.from({ length: weeks.length }, (_, ci) => {
    const hit = monthLabels.find((m) => m.col === ci);
    return `<span>${hit ? hit.text : ''}</span>`;
  }).join('');

  const colsHtml = weeks.map((col) => `<div class="hm-col">${col.map((c) => {
    if (!c.inRange) return '<span class="hm-cell hm-out" aria-hidden="true"></span>';
    const lvl = activityLevel(c.count);
    const label = formatDayLabel(c.d, c.count);
    return `<button type="button" class="hm-cell l${lvl}" data-date="${c.key}" data-count="${c.count}" data-label="${esc(label)}" aria-label="${esc(label)}"></button>`;
  }).join('')}</div>`).join('');

  return `
    <div class="hm-head">
      <div>
        <h3>Reading activity</h3>
        <p class="hm-summary"><b>${totalCh.toLocaleString()}</b> ${totalCh === 1 ? 'chapter' : 'chapters'} ${periodLabel} · <b>${activeDays}</b> active ${activeDays === 1 ? 'day' : 'days'}</p>
      </div>
      <div class="hm-badges">
        <span class="pill" title="Consecutive days reading up to today">🔥 ${streaks.current}d streak</span>
        <span class="pill" title="Longest consecutive reading streak">🏆 ${streaks.longest}d best</span>
        ${years.length ? `<div class="hm-years" role="group" aria-label="Activity range">
          <button type="button" class="chip sm ${isRolling ? 'on' : ''}" data-hm-range="rolling">12m</button>
          ${years.map((y) => `<button type="button" class="chip sm ${!isRolling && yearNum === y ? 'on' : ''}" data-hm-range="${y}">${y}</button>`).join('')}
        </div>` : ''}
      </div>
    </div>
    <div class="hm-scroll">
      <div class="hm-board">
        <div class="hm-months" style="--cols:${weeks.length}">${monthsRow}</div>
        <div class="hm-body">
          <div class="hm-days" aria-hidden="true"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span></div>
          <div class="hm-grid" style="--cols:${weeks.length}">${colsHtml}</div>
        </div>
      </div>
    </div>
    <div class="hm-foot">
      <span class="hint hm-readout">${isMe && !totalCh ? 'Log chapters read or tap +1 ch to start filling your calendar.' : 'Hover or tap a day to inspect chapters read.'}</span>
      <div class="hm-legend" aria-hidden="true">
        <span>Less</span>
        <i class="hm-cell l0"></i><i class="hm-cell l1"></i><i class="hm-cell l2"></i><i class="hm-cell l3"></i><i class="hm-cell l4"></i>
        <span>More</span>
      </div>
    </div>
    <div class="hm-tip" role="status" hidden></div>`;
}

function mountHeatmap(panel, activity, isMe) {
  let range = 'rolling';
  const render = () => {
    panel.innerHTML = buildHeatmapHtml(activity, range, isMe);
    const tip = $('.hm-tip', panel);
    const readout = $('.hm-readout', panel);
    const scroll = $('.hm-scroll', panel);
    if (scroll && range === 'rolling') scroll.scrollLeft = scroll.scrollWidth;

    const showTip = (cell) => {
      if (!cell || !tip) return;
      tip.textContent = cell.dataset.label;
      tip.hidden = false;
      const pr = panel.getBoundingClientRect();
      const cr = cell.getBoundingClientRect();
      const left = Math.min(Math.max(cr.left - pr.left + cr.width / 2, 70), pr.width - 70);
      const top = cr.top - pr.top - 10;
      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
    };
    const hideTip = () => { if (tip) tip.hidden = true; };

    panel.querySelectorAll('.hm-cell[data-date]').forEach((cell) => {
      cell.addEventListener('mouseenter', () => showTip(cell));
      cell.addEventListener('focus', () => showTip(cell));
      cell.addEventListener('mouseleave', hideTip);
      cell.addEventListener('blur', hideTip);
      cell.addEventListener('click', () => {
        if (readout) readout.textContent = cell.dataset.label;
        showTip(cell);
      });
    });

    panel.querySelectorAll('[data-hm-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        range = btn.dataset.hmRange;
        render();
      });
    });
  };
  render();
}

async function recordReading(delta) {
  if (!D.configured || !S.user || !(delta > 0)) return;
  const key = localDateKey();
  await D.logReadingActivity(S.user.uid, key, delta);
  if (S.profile) {
    S.profile.activity = { ...(S.profile.activity || {}), [key]: (S.profile.activity?.[key] || 0) + delta };
  }
}

function entryMaxCh(entry) {
  return entry?.chapters > 0 ? entry.chapters : UNKNOWN_MAX;
}

function canIncrementEntry(entry) {
  return !!entry && (entry.progress || 0) < entryMaxCh(entry);
}

function card(m) {
  const mine = S.list.get(m.id);
  return `<a class="card" href="#/media/${m.id}">
    <div class="cover" style="--c:${esc(m.coverImage?.color || '#3a3a6a')}">
      <img loading="lazy" src="${esc(m.coverImage?.large)}" alt="">
      ${m.averageScore ? `<span class="tag">🟅 ${fmtScore(m.averageScore)}</span>` : ''}
      ${mine ? `<span class="mine">${esc(STATUS[mine.status])}</span>` : ''}
    </div>
    <div class="ctitle">${esc(A.title(m))}</div>
    <div class="csub">${A.typeLabel(m)}${m.startDate?.year ? ' · ' + m.startDate.year : ''}</div>
  </a>`;
}
const skeletons = (n = 8) => Array.from({ length: n }, () => '<div class="skel"></div>').join('');

/* ---------- nav ---------- */
function renderNav() {
  const box = $('#nav-user');
  if (!D.configured) { box.innerHTML = '<button class="btn primary" data-act="open-auth">Sign in</button>'; return; }
  if (!S.user) { box.innerHTML = '<button class="btn primary" data-act="open-auth">Sign in</button>'; return; }
  if (!S.profile) { box.innerHTML = '<button class="btn primary" data-act="setup-profile">Finish setup</button><button class="btn ghost" data-act="logout">Log out</button>'; return; }
  box.innerHTML = `<a class="me" href="#/u/${esc(S.profile.username)}" aria-label="My profile">${avatarEl(S.profile, 's')}<span class="me-name">${esc(S.profile.displayName)}</span></a>
    <button class="btn ghost sm nav-logout" data-act="logout">Log out</button>`;
}

/* ---------- router ---------- */
async function route() {
  const tok = ++S.token;
  const [path, qs = ''] = (location.hash.slice(1) || '/').split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(qs);
  window.scrollTo({ top: 0 });
  document.title = 'KOMA · Track Your Comics';
  try {
    if (!parts.length) await viewHome(tok);
    else if (parts[0] === 'browse') await viewBrowse(tok, params);
    else if (parts[0] === 'media' && parts[1]) await viewMedia(tok, parts[1]);
    else if (parts[0] === 'read' && parts[1] && parts[2]) await viewReader(tok, parts[1], parts[2], params);
    else if (parts[0] === 'u' && parts[1]) await viewProfile(tok, decodeURIComponent(parts[1]), params.get('tab'));
    else app.innerHTML = '<div class="empty"><h2>Page not found</h2><p><a class="btn" href="#/">Go home</a></p></div>';
  } catch (err) {
    if (tok !== S.token) return;
    console.error(err);
    app.innerHTML = `<div class="empty glass panel"><h2>Something went wrong</h2><p>${esc(err.message)}</p><button class="btn" onclick="location.reload()">Reload</button></div>`;
  }
}
window.addEventListener('hashchange', route);

$('#nav-search').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q').toString().trim();
  location.hash = q ? `#/browse?q=${encodeURIComponent(q)}` : '#/browse';
});

/* ---------- Home ---------- */
async function viewHome(tok) {
  const rail = (id, t, link) => `<section class="section"><div class="section-head"><h2>${t}</h2><a href="${link}">See all →</a></div><div class="rail" id="${id}">${skeletons(8)}</div></section>`;
  app.innerHTML = `
    <section class="hero glass">
      <h1>Track every <em>chapter</em> you fall for.</h1>
      <p>Rate and review manga, manhwa and manhua, then show off your taste on a profile that's all yours.</p>
      <div class="actions">
        ${S.profile ? `<a class="btn primary" href="#/u/${esc(S.profile.username)}">Open my profile</a>` : '<button class="btn primary" data-act="open-auth">Create your profile</button>'}
        <a class="btn" href="#/browse">Browse series</a>
      </div>
    </section>
    ${rail('r-manga', 'Trending manga', '#/browse?type=manga')}
    ${rail('r-manhwa', 'Trending manhwa', '#/browse?type=manhwa')}
    ${rail('r-manhua', 'Popular manhua', '#/browse?type=manhua&sort=POPULARITY_DESC')}
    <section class="section" id="people-sec" hidden><div class="section-head"><h2>New members</h2></div><div class="people" id="people"></div></section>`;

  const fill = (id, p) => p.then((r) => {
    if (tok !== S.token) return;
    $('#' + id).innerHTML = r.media.map(card).join('');
  }).catch((e) => { if (tok === S.token) $('#' + id).innerHTML = `<p class="hint">${esc(e.message)}</p>`; });

  fill('r-manga', A.browse({ type: 'manga', sort: 'TRENDING_DESC', perPage: 14 }));
  fill('r-manhwa', A.browse({ type: 'manhwa', sort: 'TRENDING_DESC', perPage: 14 }));
  fill('r-manhua', A.browse({ type: 'manhua', sort: 'POPULARITY_DESC', perPage: 14 }));

  D.recentUsers(8).then((users) => {
    if (tok !== S.token || !users.length) return;
    $('#people-sec').hidden = false;
    $('#people').innerHTML = users.filter((u) => u.username).map((u) => `
      <a class="person glass" href="#/u/${esc(u.username)}">${avatarEl(u, 'm')}<div><b>${esc(u.displayName)}</b><small>@${esc(u.username)}</small></div></a>`).join('');
  }).catch(() => {});
}

/* ---------- Browse ---------- */
async function viewBrowse(tok, params) {
  const q = params.get('q') || '', type = params.get('type') || 'all', genre = params.get('genre') || '';
  const sort = params.get('sort') || (q ? '' : 'TRENDING_DESC');
  app.innerHTML = `
    <form class="filters glass" id="filters">
      <div class="chips">${Object.entries(A.TYPES).map(([k, v]) => `<button type="button" class="chip ${k === type ? 'on' : ''}" data-type="${k}">${v}</button>`).join('')}</div>
      <div class="row">
        <div class="field" style="margin:0"><label>Search</label><input name="q" value="${esc(q)}" placeholder="Title…"></div>
        <div class="field" style="margin:0"><label>Genre</label><select name="genre"><option value="">Any genre</option>${A.GENRES.map((g) => `<option ${g === genre ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>
        <div class="field" style="margin:0"><label>Sort</label><select name="sort">${q ? `<option value="" ${!sort ? 'selected' : ''}>Best match</option>` : ''}${Object.entries(A.SORTS).map(([k, v]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      </div>
    </form>
    <div class="grid" id="grid">${skeletons(12)}</div>
    <div class="more" id="more" hidden><button class="btn" id="more-btn">Load more</button></div>`;

  const go = (over = {}) => {
    const f = new FormData($('#filters'));
    const next = { q: f.get('q').trim(), genre: f.get('genre'), sort: f.get('sort'), type, ...over };
    const p = new URLSearchParams();
    Object.entries(next).forEach(([k, v]) => { if (v && !(k === 'type' && v === 'all')) p.set(k, v); });
    location.hash = '#/browse' + (p.toString() ? '?' + p : '');
  };
  $('#filters').addEventListener('submit', (e) => { e.preventDefault(); go(); });
  $('#filters').addEventListener('change', () => go());
  $('#filters').addEventListener('click', (e) => { const c = e.target.closest('[data-type]'); if (c) go({ type: c.dataset.type }); });

  let page = 1;
  const load = async () => {
    const r = await A.browse({ search: q, type, genre, sort, page, perPage: 24 });
    if (tok !== S.token) return;
    const grid = $('#grid');
    if (page === 1) grid.innerHTML = '';
    if (page === 1 && !r.media.length) grid.innerHTML = '<div class="empty" style="grid-column:1/-1">Nothing found. Try another search.</div>';
    grid.insertAdjacentHTML('beforeend', r.media.map(card).join(''));
    $('#more').hidden = !r.pageInfo.hasNextPage;
  };
  $('#more-btn').addEventListener('click', async (e) => {
    e.target.disabled = true; page++;
    try { await load(); } catch (err) { toast(err.message); page--; }
    e.target.disabled = false;
  });
  await load();
}

/* ---------- Media page ---------- */
let currentMedia = null;

function entryFromMedia(m) {
  // chaptersFinal: AniList knows the real total (finished series). Otherwise the total comes from MangaDex and can grow.
  return { mediaId: m.id, title: A.title(m), cover: m.coverImage?.large || '', type: A.typeLabel(m), chapters: m.chapters || m.mdChapters || 0, chaptersFinal: !!m.chapters };
}

async function viewMedia(tok, id) {
  app.innerHTML = '<div class="media-hero glass" style="height:420px"></div>';
  const m = await A.getMedia(id);
  if (tok !== S.token) return;
  if (!m) throw new Error('Series not found.');
  currentMedia = m;
  const mine = S.list.get(m.id);
  const color = esc(m.coverImage?.color || '#3a3a6a');
  const tags = (m.tags || []).filter((t) => !t.isMediaSpoiler).slice(0, 8);
  const staff = (m.staff?.edges || []).map((e) => `${esc(e.node.name.full)} <span class="hint">(${esc(e.role)})</span>`).join(' · ');
  const chars = m.characters?.nodes || [];
  const recs = (m.recommendations?.nodes || []).map((n) => n.mediaRecommendation).filter(Boolean);
  const extLinks = (m.externalLinks || [])
    .filter((l) => /^https?:\/\//i.test(l?.url || '') && (l.type === 'STREAMING' || /webtoon|manga|tapas|viz|kodansha|tappytoon|lezhin|bookwalker|pocket|azuki|comikey/i.test(l.site || '')));
  const lookupOpts = { mal: m.idMal, year: m.startDate?.year };

  app.innerHTML = `
    <section class="media-hero glass" style="--c:${color}">
      <div class="media-banner" ${safeImg(m.bannerImage) ? `style="background-image:url('${esc(m.bannerImage)}')"` : ''}></div>
      <div class="media-body">
        <div class="cover" style="--c:${color}"><img src="${esc(m.coverImage?.extraLarge || m.coverImage?.large)}" alt=""></div>
        <div class="media-info">
          <h1>${esc(A.title(m))}</h1>
          ${m.title.romaji && m.title.english && m.title.romaji !== m.title.english ? `<div class="hint">${esc(m.title.romaji)}</div>` : ''}
          <div class="meta">
            <span class="pill">${A.typeLabel(m)}</span>
            ${m.status ? `<span class="pill">${esc(m.status.replace(/_/g, ' ').toLowerCase())}</span>` : ''}
            ${m.startDate?.year ? `<span class="pill">${m.startDate.year}</span>` : ''}
            ${m.chapters ? `<span class="pill">${m.chapters} ch</span>` : '<span class="pill" id="ch-pill" hidden></span>'}
            ${m.volumes ? `<span class="pill">${m.volumes} vol</span>` : ''}
          </div>
          <div class="score-big">🟅 ${fmtScore(m.averageScore)} <small>AniList average</small></div>
          <div class="meta" style="margin-top:14px">${(m.genres || []).map((g) => `<a class="chip" href="#/browse?genre=${encodeURIComponent(g)}">${esc(g)}</a>`).join('')}</div>
          <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <a class="btn primary" id="read-cta" hidden>Read Ch. 1</a>
            <button class="btn ${mine ? '' : 'primary'}" id="edit-cta" data-act="edit-current">${mine ? `✎ ${esc(STATUS[mine.status])}${mine.score ? ' · 🟅 ' + mine.score : ''}` : '+ Add to my list'}</button>
            ${canIncrementEntry(mine) ? `<button class="btn" data-act="plus-one" data-id="${m.id}" title="Log 1 chapter read today">+1 ch (${mine.progress || 0}${mine.chapters ? '/' + mine.chapters : ''})</button>` : ''}
            ${mine?.favorite ? '<span class="heart">♥ Favourite</span>' : ''}
          </div>
        </div>
      </div>
    </section>
    <div class="cols">
      <section class="panel glass" id="chapters-panel">
        <div class="ch-head">
          <div>
            <h3>Chapters</h3>
            <p class="hint" id="ch-feed-status" style="margin:2px 0 0">Loading chapters from MangaDex…</p>
          </div>
          <div class="ch-controls">
            <select class="sel sm" id="ch-lang" aria-label="Chapter language">
              ${Object.entries(R.READER_LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
            </select>
            <button type="button" class="btn sm" id="ch-order" title="Toggle ascending or descending chapter order">↑ Ascending</button>
          </div>
        </div>
        <div id="ch-list" class="ch-list"></div>
        ${extLinks.length ? `<div class="ch-official"><span class="hint">Official platforms:</span>${extLinks.map((l) => `<a class="chip sm" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.site)}${l.language ? ` (${esc(l.language)})` : ''} ↗</a>`).join('')}</div>` : ''}
      </section>
      <section class="panel glass"><h3>Synopsis</h3><p class="desc">${esc(A.cleanDescription(m.description)) || 'No synopsis available.'}</p>
        ${staff ? `<p class="hint" style="margin-top:14px">${staff}</p>` : ''}
        ${tags.length ? `<div class="meta" style="margin-top:10px">${tags.map((t) => `<span class="pill">${esc(t.name)}</span>`).join('')}</div>` : ''}
      </section>
      ${chars.length ? `<section class="panel glass"><h3>Characters</h3><div class="chars">${chars.map((c) => `<div class="char"><img loading="lazy" src="${esc(c.image?.medium)}" alt="">${esc(c.name.full)}</div>`).join('')}</div></section>` : ''}
      ${recs.length ? `<section class="section"><div class="section-head"><h2>If you liked this</h2></div><div class="rail">${recs.map(card2).join('')}</div></section>` : ''}
    </div>`;

  // Ongoing series have no chapter total on AniList: fetch the latest chapter number from MangaDex / MangaUpdates.
  if (!m.chapters) {
    CH.getChapterTotal(m.id, [m.title.english, m.title.romaji, ...(m.synonyms || [])], lookupOpts).then((n) => {
      if (!n || tok !== S.token) return;
      m.mdChapters = n;
      const pill = $('#ch-pill');
      if (pill) { pill.textContent = `${n} ch`; pill.hidden = false; }
    });
  }

  // Load readable chapters from MangaDex via Netlify Function.
  const langSel = $('#ch-lang');
  const orderBtn = $('#ch-order');
  let feedLang = localStorage.getItem('koma_reader_lang') || 'en';
  if (!R.READER_LANGS[feedLang]) feedLang = 'en';
  langSel.value = feedLang;
  let descOrder = localStorage.getItem('koma_reader_order') === 'desc';
  orderBtn.textContent = descOrder ? '↓ Descending' : '↑ Ascending';
  let latestFeed = null;

  const formatChDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };

  const renderFeed = () => {
    const box = $('#ch-list');
    const st = $('#ch-feed-status');
    const cta = $('#read-cta');
    const editBtn = $('#edit-cta');
    if (!box || !latestFeed) return;
    const hosted = (latestFeed.chapters || []).filter((c) => c.pages > 0 && !c.externalUrl);

    if (!latestFeed.found || !hosted.length) {
      const altLangs = (latestFeed.availableLanguages || [])
        .filter((l) => l !== feedLang && R.READER_LANGS[l]);
      st.textContent = latestFeed.found
        ? `No hosted ${R.READER_LANGS[feedLang]} chapters available to read on-site.`
        : 'Series not matched on MangaDex.';
      box.innerHTML = altLangs.length
        ? `<div class="ch-alt-langs"><span class="hint">Try another language on MangaDex:</span>${altLangs.map((l) => `<button type="button" class="chip sm" data-switch-lang="${esc(l)}">${esc(R.READER_LANGS[l])}</button>`).join('')}</div>`
        : '';
      box.querySelectorAll('[data-switch-lang]').forEach((b) => {
        b.addEventListener('click', () => {
          feedLang = b.dataset.switchLang;
          langSel.value = feedLang;
          localStorage.setItem('koma_reader_lang', feedLang);
          loadFeed();
        });
      });
      if (cta) cta.hidden = true;
      return;
    }

    st.innerHTML = `${hosted.length} ${hosted.length === 1 ? 'chapter' : 'chapters'} readable on-site via <a href="https://mangadex.org/title/${esc(latestFeed.mangaId)}" target="_blank" rel="noopener" style="text-decoration:underline">MangaDex</a>`;

    if (cta) {
      const progress = mine?.progress || 0;
      const nextCh = hosted.find((c) => {
        const n = parseFloat(c.chapter);
        return Number.isFinite(n) ? n > progress : false;
      }) || hosted[0];
      cta.href = `#/read/${m.id}/${nextCh.id}?lang=${encodeURIComponent(feedLang)}`;
      cta.textContent = progress > 0 && nextCh.chapter
        ? `Continue · Ch. ${nextCh.chapter}`
        : (nextCh.chapter ? `Read Ch. ${nextCh.chapter}` : 'Read now');
      cta.hidden = false;
      if (editBtn) editBtn.classList.remove('primary');
    }

    const ordered = descOrder ? [...hosted].reverse() : hosted;
    const progress = mine?.progress || 0;
    box.innerHTML = ordered.map((c) => {
      const num = parseFloat(c.chapter);
      const isRead = Number.isFinite(num) && progress > 0 && num <= progress;
      const chLabel = c.chapter != null ? `Ch. ${esc(c.chapter)}` : 'Oneshot';
      const volLabel = c.volume ? `Vol. ${esc(c.volume)} · ` : '';
      const groupText = c.groups?.length ? c.groups.map(esc).join(', ') : 'No group';
      const dateText = formatChDate(c.publishedAt);
      const meta = [volLabel + groupText, dateText, c.pages ? `${c.pages}p` : ''].filter(Boolean).join(' · ');

      return `<a class="ch-row ${isRead ? 'read' : ''}" href="#/read/${m.id}/${c.id}?lang=${encodeURIComponent(feedLang)}">
        <div class="ch-main"><b>${chLabel}${c.title ? ` — ${esc(c.title)}` : ''}</b><small>${meta}</small></div>
        ${isRead ? '<span class="pill ok">Read</span>' : '<span class="ch-go">Read →</span>'}
      </a>`;
    }).join('');
  };

  const loadFeed = async () => {
    const st = $('#ch-feed-status');
    const box = $('#ch-list');
    if (st) st.textContent = 'Loading chapters from MangaDex…';
    if (box) box.innerHTML = '';
    try {
      latestFeed = await R.getChapterFeed(m.id, [m.title.english, m.title.romaji, ...(m.synonyms || [])], feedLang, lookupOpts);
      if (tok !== S.token) return;
      renderFeed();
    } catch (err) {
      if (tok !== S.token) return;
      if (st) st.textContent = err.message;
    }
  };

  langSel.addEventListener('change', () => {
    feedLang = langSel.value;
    localStorage.setItem('koma_reader_lang', feedLang);
    loadFeed();
  });
  orderBtn.addEventListener('click', () => {
    descOrder = !descOrder;
    localStorage.setItem('koma_reader_order', descOrder ? 'desc' : 'asc');
    orderBtn.textContent = descOrder ? '↓ Descending' : '↑ Ascending';
    renderFeed();
  });
  loadFeed();
}
const card2 = (m) => card({ ...m, startDate: null });

/* ---------- In-page Reader ---------- */
const sessionReadChapters = new Set();

function pickNeighborChapter(hosted, currentIdx, dir) {
  const cur = hosted[currentIdx];
  if (!cur) return null;
  const curNum = parseFloat(cur.chapter);
  const curGroup = cur.groups?.[0] || '';
  const step = dir > 0 ? 1 : -1;

  for (let i = currentIdx + step; i >= 0 && i < hosted.length; i += step) {
    const cand = hosted[i];
    const candNum = parseFloat(cand.chapter);
    if (Number.isFinite(curNum) && Number.isFinite(candNum) && candNum === curNum) continue;
    // Prefer the same scanlation group when multiple uploads exist for the target chapter number.
    if (curGroup && Number.isFinite(candNum)) {
      const sameGroup = hosted.find((x) => parseFloat(x.chapter) === candNum && x.groups?.[0] === curGroup);
      if (sameGroup) return sameGroup;
    }
    return cand;
  }
  return null;
}

async function markChapterProgress(media, chNum, { silent = false } = {}) {
  if (!D.configured || !S.user || !S.profile) {
    if (!silent) toast('Sign in to track chapters read.');
    return false;
  }
  const existing = S.list.get(media.id);
  const maxCh = media.chapters || media.mdChapters || UNKNOWN_MAX;
  const target = Number.isFinite(chNum) ? Math.min(maxCh, Math.max(0, Math.floor(chNum))) : null;
  const prev = existing?.progress || 0;

  if (existing) {
    const nextProgress = target !== null && target > prev ? target : prev;
    const delta = nextProgress - prev;
    if (delta <= 0 && silent) return false;
    const nextStatus = existing.status === 'planning' ? 'reading' : existing.status;
    const entry = { ...existing, progress: nextProgress, status: nextStatus };
    await D.saveEntry(S.user.uid, entry);
    S.list.set(media.id, { ...entry, updatedAt: Date.now() });
    await recordReading(delta > 0 ? delta : 1);
    toast(delta > 0 ? `Tracked up to Ch. ${nextProgress}` : 'Logged 1 chapter today');
    return true;
  }

  const startProgress = target !== null ? target : 1;
  const base = entryFromMedia(media);
  const entry = { ...base, status: 'reading', score: 0, progress: startProgress, favorite: false, review: '' };
  await D.saveEntry(S.user.uid, entry);
  S.list.set(media.id, { ...entry, updatedAt: Date.now() });
  await recordReading(startProgress <= 25 ? startProgress : 1);
  toast(`Added & tracked Ch. ${startProgress}`);
  return true;
}

async function viewReader(tok, mediaId, chapterId, params) {
  const lang = params.get('lang') || localStorage.getItem('koma_reader_lang') || 'en';
  app.innerHTML = `<div class="reader-loading glass panel"><p class="hint" style="margin:0">Loading chapter…</p></div>`;

  const [m, chap] = await Promise.all([A.getMedia(mediaId), R.getChapterPages(chapterId)]);
  if (tok !== S.token) return;
  if (!m) throw new Error('Series not found.');
  currentMedia = m;

  const chMeta = chap.meta || {};
  const chNum = parseFloat(chMeta.chapter);
  const chLabel = chMeta.chapter != null ? `Ch. ${chMeta.chapter}` : 'Chapter';
  const groupText = chMeta.groups?.length ? chMeta.groups.join(', ') : 'Independent / No group';
  document.title = `${chLabel} · ${A.title(m)} · KOMA`;

  let mode = localStorage.getItem('koma_reader_mode') === 'single' ? 'single' : 'vertical';
  let saver = localStorage.getItem('koma_reader_saver') !== '0';
  let widthMode = localStorage.getItem('koma_reader_width') || 'compact';
  let autoTrack = localStorage.getItem('koma_reader_autotrack') !== '0';
  let pageIdx = 0;

  let hosted = [];
  let prevCh = null;
  let nextCh = null;

  const buildNavHref = (ch) => `#/read/${m.id}/${ch.id}?lang=${encodeURIComponent(lang)}`;

  app.innerHTML = `
    <div class="reader-shell">
      <div class="reader-bar glass">
        <div class="reader-bar-left">
          <a class="btn sm" href="#/media/${m.id}">← Series</a>
          <div class="reader-titles">
            <b>${esc(A.title(m))}</b>
            <small>${esc(chLabel)}${chMeta.title ? ` — ${esc(chMeta.title)}` : ''} · Scanlation: ${esc(groupText)}</small>
          </div>
        </div>
        <div class="reader-bar-controls">
          <button type="button" class="btn sm" id="rd-prev" disabled>← Prev</button>
          <select class="sel sm" id="rd-jump" aria-label="Jump to chapter"><option>${esc(chLabel)}</option></select>
          <button type="button" class="btn sm" id="rd-next" disabled>Next →</button>
          <button type="button" class="btn sm" id="rd-mode" title="Switch reading layout">${mode === 'vertical' ? 'Strip' : 'Page'}</button>
          <button type="button" class="btn sm" id="rd-width" title="Adjust page width" ${mode === 'single' ? 'hidden' : ''}>${widthMode === 'wide' ? 'Wide' : widthMode === 'full' ? 'Full' : 'Compact'}</button>
          <button type="button" class="btn sm" id="rd-quality" title="Toggle image quality">${saver ? 'Data saver' : 'Original'}</button>
        </div>
      </div>

      <div class="reader-stage w-${esc(widthMode)}" id="rd-stage"></div>

      <div class="reader-foot glass panel">
        <div class="reader-foot-meta">
          <span class="hint">Provided via <a href="https://mangadex.org/chapter/${esc(chapterId)}" target="_blank" rel="noopener" style="text-decoration:underline">MangaDex</a> · Scanlation: <b>${esc(groupText)}</b></span>
          ${S.user && S.profile ? `<label class="hint" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="rd-auto" ${autoTrack ? 'checked' : ''}> Auto-track when finished</label>` : ''}
        </div>
        <div class="reader-foot-actions">
          <button type="button" class="btn" id="rd-prev-2" disabled>← Previous chapter</button>
          <button type="button" class="btn" id="rd-mark">${sessionReadChapters.has(chapterId) ? '✓ Tracked' : `Mark ${esc(chLabel)} read`}</button>
          <button type="button" class="btn primary" id="rd-next-2" disabled>Next chapter →</button>
        </div>
      </div>
    </div>`;

  const stage = $('#rd-stage');
  const markBtn = $('#rd-mark');

  const filesFor = () => {
    const list = saver && chap.dataSaver?.length ? chap.dataSaver : chap.data;
    return Array.isArray(list) ? list : [];
  };

  const trackCurrent = async ({ silent = false } = {}) => {
    if (silent && sessionReadChapters.has(chapterId)) return;
    try {
      const did = await markChapterProgress(m, chNum, { silent });
      if (did || silent) {
        sessionReadChapters.add(chapterId);
        if (markBtn) markBtn.textContent = '✓ Tracked';
      }
    } catch (err) {
      if (!silent) toast(err.message);
    }
  };

  let endObserver = null;
  const renderStage = () => {
    if (endObserver) { endObserver.disconnect(); endObserver = null; }
    const files = filesFor();
    const saverFiles = chap.dataSaver || [];
    const widthBtn = $('#rd-width');
    if (widthBtn) widthBtn.hidden = mode === 'single';

    if (!files.length) {
      stage.innerHTML = `<div class="empty glass panel"><h2>No hosted pages</h2><p class="hint">This chapter has no hosted images on MangaDex${chMeta.externalUrl ? ' and is hosted externally.' : '.'}</p>${chMeta.externalUrl ? `<a class="btn primary" href="${esc(chMeta.externalUrl)}" target="_blank" rel="noopener noreferrer">Open external reader ↗</a>` : ''}</div>`;
      return;
    }

    if (mode === 'vertical') {
      stage.className = `reader-stage vertical w-${widthMode}`;
      stage.innerHTML = files.map((file, i) => {
        const src = R.pageImageUrl({ baseUrl: chap.baseUrl, hash: chap.hash, file, saver });
        return `<img class="rd-page" data-idx="${i}" ${i > 2 ? 'loading="lazy"' : ''} src="${esc(src)}" alt="Page ${i + 1} of ${files.length}">`;
      }).join('') + '<div id="rd-end-sentinel" style="height:1px;width:100%"></div>';

      stage.querySelectorAll('img.rd-page').forEach((img) => {
        img.addEventListener('error', () => {
          const i = Number(img.dataset.idx);
          if (!img.dataset.fb && !saver && saverFiles[i]) {
            img.dataset.fb = '1';
            img.src = R.pageImageUrl({ baseUrl: chap.baseUrl, hash: chap.hash, file: saverFiles[i], saver: true });
          } else {
            img.alt = `Failed to load page ${i + 1}`;
          }
        });
      });

      const sentinel = $('#rd-end-sentinel', stage);
      if (sentinel && autoTrack && S.user && S.profile) {
        endObserver = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            endObserver?.disconnect();
            trackCurrent({ silent: true });
          }
        }, { threshold: 0.1 });
        endObserver.observe(sentinel);
      }
    } else {
      pageIdx = Math.min(Math.max(0, pageIdx), files.length - 1);
      stage.className = 'reader-stage single';
      const file = files[pageIdx];
      const src = R.pageImageUrl({ baseUrl: chap.baseUrl, hash: chap.hash, file, saver });
      stage.innerHTML = `
        <div class="rd-single-nav">
          <button type="button" class="btn sm" id="rd-pg-prev" ${pageIdx === 0 ? 'disabled' : ''}>← Prev page</button>
          <span class="pill">Page ${pageIdx + 1} / ${files.length}</span>
          <button type="button" class="btn sm" id="rd-pg-next">${pageIdx === files.length - 1 ? (nextCh ? 'Next ch →' : 'Finish') : 'Next page →'}</button>
        </div>
        <div class="rd-single-frame" id="rd-frame">
          <img class="rd-page" src="${esc(src)}" alt="Page ${pageIdx + 1} of ${files.length}">
          <div class="rd-tap left" data-pg="-1" aria-label="Previous page"></div>
          <div class="rd-tap right" data-pg="1" aria-label="Next page"></div>
        </div>`;

      const img = $('.rd-page', stage);
      img.addEventListener('error', () => {
        if (!img.dataset.fb && !saver && saverFiles[pageIdx]) {
          img.dataset.fb = '1';
          img.src = R.pageImageUrl({ baseUrl: chap.baseUrl, hash: chap.hash, file: saverFiles[pageIdx], saver: true });
        }
      });

      // Preload next page for snappy page turns.
      if (pageIdx + 1 < files.length) {
        const pre = new Image();
        pre.src = R.pageImageUrl({ baseUrl: chap.baseUrl, hash: chap.hash, file: files[pageIdx + 1], saver });
      }
      if (pageIdx === files.length - 1 && autoTrack && S.user && S.profile) {
        trackCurrent({ silent: true });
      }

      const stepPage = (delta) => {
        if (delta < 0 && pageIdx > 0) { pageIdx--; renderStage(); window.scrollTo({ top: 0 }); }
        else if (delta > 0 && pageIdx < files.length - 1) { pageIdx++; renderStage(); window.scrollTo({ top: 0 }); }
        else if (delta > 0 && pageIdx === files.length - 1 && nextCh) { location.hash = buildNavHref(nextCh); }
      };
      $('#rd-pg-prev', stage).addEventListener('click', () => stepPage(-1));
      $('#rd-pg-next', stage).addEventListener('click', () => stepPage(1));
      stage.querySelectorAll('[data-pg]').forEach((el) => el.addEventListener('click', () => stepPage(Number(el.dataset.pg))));
    }
  };

  renderStage();

  const onKey = (e) => {
    if (tok !== S.token) { document.removeEventListener('keydown', onKey); return; }
    if (mode !== 'single' || e.target.closest('input,select,textarea')) return;
    const files = filesFor();
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      if (pageIdx < files.length - 1) { pageIdx++; renderStage(); window.scrollTo({ top: 0 }); }
      else if (nextCh) location.hash = buildNavHref(nextCh);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      if (pageIdx > 0) { pageIdx--; renderStage(); window.scrollTo({ top: 0 }); }
      else if (prevCh) location.hash = buildNavHref(prevCh);
    }
  };
  document.addEventListener('keydown', onKey);

  $('#rd-mode').addEventListener('click', (e) => {
    mode = mode === 'vertical' ? 'single' : 'vertical';
    localStorage.setItem('koma_reader_mode', mode);
    e.target.textContent = mode === 'vertical' ? 'Strip' : 'Page';
    renderStage();
  });
  $('#rd-width').addEventListener('click', (e) => {
    const order = ['compact', 'wide', 'full'];
    widthMode = order[(order.indexOf(widthMode) + 1) % order.length];
    localStorage.setItem('koma_reader_width', widthMode);
    e.target.textContent = widthMode === 'wide' ? 'Wide' : widthMode === 'full' ? 'Full' : 'Compact';
    renderStage();
  });
  $('#rd-quality').addEventListener('click', (e) => {
    saver = !saver;
    localStorage.setItem('koma_reader_saver', saver ? '1' : '0');
    e.target.textContent = saver ? 'Data saver' : 'Original';
    renderStage();
  });
  $('#rd-auto')?.addEventListener('change', (e) => {
    autoTrack = e.target.checked;
    localStorage.setItem('koma_reader_autotrack', autoTrack ? '1' : '0');
  });
  markBtn.addEventListener('click', () => trackCurrent({ silent: false }));

  // Load series feed in background to populate prev/next/jump controls.
  R.getChapterFeed(m.id, [m.title.english, m.title.romaji, ...(m.synonyms || [])], lang, { mal: m.idMal, year: m.startDate?.year }).then((feed) => {
    if (tok !== S.token || !feed?.chapters?.length) return;
    hosted = feed.chapters.filter((c) => c.pages > 0 || !c.externalUrl);
    const idx = hosted.findIndex((c) => c.id === chapterId);
    if (idx !== -1) {
      prevCh = pickNeighborChapter(hosted, idx, -1);
      nextCh = pickNeighborChapter(hosted, idx, 1);
    }
    const jump = $('#rd-jump');
    if (jump && hosted.length) {
      jump.innerHTML = hosted.map((c) => `<option value="${esc(c.id)}" ${c.id === chapterId ? 'selected' : ''}>${c.chapter != null ? `Ch. ${esc(c.chapter)}` : 'Oneshot'}${c.groups?.[0] ? ` (${esc(c.groups[0])})` : ''}</option>`).join('');
      jump.addEventListener('change', () => { location.hash = `#/read/${m.id}/${jump.value}?lang=${encodeURIComponent(lang)}`; });
    }
    const wireNav = (btn, target) => {
      if (!btn || !target) return;
      btn.disabled = false;
      btn.addEventListener('click', async () => {
        if (target === nextCh && autoTrack && S.user && S.profile) await trackCurrent({ silent: true });
        location.hash = buildNavHref(target);
      });
    };
    wireNav($('#rd-prev'), prevCh);
    wireNav($('#rd-prev-2'), prevCh);
    wireNav($('#rd-next'), nextCh);
    wireNav($('#rd-next-2'), nextCh);
  }).catch(() => {});
}

/* ---------- Entry editor ---------- */
function openEntryModal(base, existing) {
  if (!D.configured) return toast('Accounts are not configured yet. See the README.');
  if (!S.user) return openAuth();
  if (!S.profile) return openProfileSetup();
  const e = { status: 'reading', score: 0, progress: 0, favorite: false, review: '', ...existing };
  const oldProgress = Math.max(0, Math.floor(+existing?.progress || 0));
  // Chapters read can never exceed the series' total. The total comes from AniList, or MangaDex for ongoing series.
  let maxCh = base.chapters > 0 ? base.chapters : UNKNOWN_MAX;
  const hintText = () => (base.chapters > 0 ? `Max ${base.chapters}` : `Total unknown (max ${UNKNOWN_MAX})`);
  const subText = () => `${base.type || ''}${base.chapters ? ' · ' + base.chapters + ' chapters' : ''}`;
  e.progress = Math.min(Math.max(0, Math.floor(+e.progress || 0)), maxCh);
  openModal(`
    <h2>${esc(base.title)}</h2>
    <p class="sub" id="ch-sub">${esc(subText())}</p>
    <form id="entry-form">
      <div class="row">
        <div class="field"><label>Status</label><select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === e.status ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="field"><label>Chapters read</label><input type="number" name="progress" min="0" max="${maxCh}" step="1" value="${e.progress}"><span class="hint" id="ch-hint">${esc(hintText())}</span></div>
      </div>
      <div id="log-today-wrap" class="log-today" hidden>
        <label style="display:flex;gap:10px;align-items:center;cursor:pointer">
          <input type="checkbox" name="logToday">
          <span id="log-today-lbl">Log to today's reading tracker</span>
        </label>
        <span class="hint" id="log-today-hint"></span>
      </div>
      <div class="field"><label>Your rating</label>
        <div class="range-row"><input type="range" name="score" min="0" max="10" step="1" value="${e.score}"><output>${e.score ? e.score + ' / 10' : 'Unrated'}</output></div>
      </div>
      <div class="field"><label>Review <span class="hint">(optional)</span></label><textarea name="review" maxlength="2000" placeholder="What did you think?">${esc(e.review)}</textarea></div>
      <label style="display:flex;gap:10px;align-items:center;margin-bottom:16px;cursor:pointer"><input type="checkbox" name="favorite" ${e.favorite ? 'checked' : ''}> <span>♥ Add to my favourites</span></label>
      <div class="err" id="entry-err"></div>
      <div class="foot-actions">
        ${existing ? '<button type="button" class="btn danger" data-act="remove-entry">Remove</button>' : ''}
        <button type="button" class="btn ghost" data-act="close-modal">Cancel</button>
        <button class="btn primary" type="submit">Save</button>
      </div>
    </form>`, (m) => {
    const form = $('#entry-form', m);
    const out = $('output', m);
    const logWrap = $('#log-today-wrap', m);
    const logLbl = $('#log-today-lbl', m);
    const logHint = $('#log-today-hint', m);
    let logTouched = false;
    form.logToday.addEventListener('change', () => { logTouched = true; });
    const syncLogToday = () => {
      const cur = Math.min(maxCh, Math.max(0, Math.floor(+form.progress.value || 0)));
      const delta = cur - oldProgress;
      if (delta > 0) {
        logWrap.hidden = false;
        logLbl.textContent = `Log +${delta} ${delta === 1 ? 'chapter' : 'chapters'} to today's reading tracker`;
        const autoCheck = existing ? delta <= 50 : delta <= 25;
        if (!logTouched) form.logToday.checked = autoCheck;
        logHint.textContent = !autoCheck ? 'Unchecked for large backfills — check if you read these today.' : '';
      } else {
        logWrap.hidden = true;
        if (!logTouched) form.logToday.checked = false;
      }
    };
    syncLogToday();
    form.score.addEventListener('input', () => { out.textContent = +form.score.value ? form.score.value + ' / 10' : 'Unrated'; });
    const clampProgress = () => {
      let v = Math.floor(+form.progress.value);
      if (Number.isNaN(v)) { syncLogToday(); return; }
      if (v > maxCh) form.progress.value = maxCh;
      else if (v < 0) form.progress.value = 0;
      syncLogToday();
    };
    form.progress.addEventListener('input', clampProgress);
    form.progress.addEventListener('change', clampProgress);

    // Not final on AniList (ongoing): look up the latest chapter on MangaDex and tighten the cap when it arrives.
    if (!base.chaptersFinal) {
      $('#ch-hint', m).textContent = 'Checking latest chapter…';
      CH.getChapterTotal(base.mediaId, [base.title]).then((n) => {
        const hint = $('#ch-hint', m);
        if (!hint || !m.contains(form)) return; // modal was closed meanwhile
        if (n) {
          base.chapters = n; maxCh = n;
          form.progress.max = n;
          if (+form.progress.value > n) form.progress.value = n;
          $('#ch-sub', m).textContent = subText();
        }
        hint.textContent = hintText();
      });
    }
    form.status.addEventListener('change', () => {
      if (form.status.value === 'completed' && base.chapters && !+form.progress.value) {
        form.progress.value = base.chapters;
        syncLogToday();
      }
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      const nextProgress = Math.min(maxCh, Math.max(0, Math.floor(+form.progress.value || 0)));
      const delta = nextProgress - oldProgress;
      const entry = {
        mediaId: base.mediaId, title: base.title, cover: base.cover || '', type: base.type || '', chapters: base.chapters || 0, chaptersFinal: !!base.chaptersFinal,
        status: form.status.value, score: +form.score.value, progress: nextProgress,
        favorite: form.favorite.checked, review: form.review.value.trim(),
      };
      try {
        await D.saveEntry(S.user.uid, entry);
        S.list.set(entry.mediaId, { ...entry, updatedAt: Date.now() });
        if (delta > 0 && form.logToday.checked) await recordReading(delta);
        closeModal(); toast('Saved'); route();
      } catch (err) { $('#entry-err', m).textContent = err.message; btn.disabled = false; }
    });
    m.querySelector('[data-act=remove-entry]')?.addEventListener('click', async () => {
      if (!confirm('Remove this from your list?')) return;
      try { await D.removeEntry(S.user.uid, base.mediaId); S.list.delete(base.mediaId); closeModal(); toast('Removed'); route(); }
      catch (err) { $('#entry-err', m).textContent = err.message; }
    });
  });
}

/* ---------- Profile ---------- */
async function viewProfile(tok, username, tab = 'overview') {
  if (!D.configured) throw new Error('Accounts are not configured yet. See the README to connect Firebase.');
  app.innerHTML = '<div class="profile glass" style="height:420px"></div>';
  const p = await D.getProfileByUsername(username);
  if (tok !== S.token) return;
  if (!p) { app.innerHTML = `<div class="empty glass panel"><h2>@${esc(username)} doesn't exist</h2><p>Maybe the username changed.</p><a class="btn" href="#/">Home</a></div>`; return; }
  const entries = (await D.getList(p.uid)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (tok !== S.token) return;
  const isMe = S.user?.uid === p.uid;
  if (isMe) entries.forEach((e) => S.list.set(e.mediaId, e));

  const rated = entries.filter((e) => e.score > 0);
  const mean = rated.length ? (rated.reduce((s, e) => s + e.score, 0) / rated.length).toFixed(2) : '–';
  const clampCh = (e) => Math.min(e.progress || 0, e.chapters > 0 ? e.chapters : UNKNOWN_MAX);
  const chapters = entries.reduce((s, e) => s + clampCh(e), 0);
  const count = (s) => entries.filter((e) => e.status === s).length;
  const favs = entries.filter((e) => e.favorite);
  const reviews = entries.filter((e) => e.review);
  const bannerImg = safeImg(p.banner);

  document.title = `${p.displayName} (@${p.username}) · KOMA`;

  const tabs = [['overview', 'Overview'], ['list', 'List', entries.length], ['favorites', 'Favourites', favs.length], ['reviews', 'Reviews', reviews.length]];
  if (!tabs.some(([k]) => k === tab)) tab = 'overview';

  app.innerHTML = `
    <section class="profile glass">
      <div class="p-banner" ${bannerImg ? `style="background-image:url('${esc(bannerImg)}')"` : ''}></div>
      <div class="p-head">
        <div class="p-top">
          ${avatarEl(p, '', 'p-avatar')}
          <div class="p-actions">
            <button class="btn sm" data-act="copy-link">Share</button>
            ${isMe ? '<button class="btn primary sm" data-act="edit-profile">Edit profile</button>' : ''}
          </div>
        </div>
        <div class="p-name">${esc(p.displayName)} ${p.pronouns ? `<span class="pill">${esc(p.pronouns)}</span>` : ''}</div>
        <div class="p-handle">@${esc(p.username)}</div>
        ${p.bio ? `<p class="p-bio">${esc(p.bio)}</p>` : ''}
        <div class="p-meta">${p.createdAt ? `<span>📅 Joined ${esc(joinedOn(p.createdAt))}</span>` : ''}<span>📚 ${entries.length} series</span></div>
        <div class="stats">
          <div class="stat"><b>${count('reading')}</b><span>Reading</span></div>
          <div class="stat"><b>${count('completed')}</b><span>Completed</span></div>
          <div class="stat"><b>${count('planning')}</b><span>Plan to read</span></div>
          <div class="stat"><b>${mean}</b><span>Mean score</span></div>
          <div class="stat"><b>${chapters.toLocaleString()}</b><span>Chapters read</span></div>
        </div>
      </div>
    </section>
    <div class="tabs glass">${tabs.map(([k, v, n]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${v}${n != null ? `<span class="tab-n">${n}</span>` : ''}</button>`).join('')}</div>
    <div id="tab-body"></div>`;

  const entryRow = (e, showReview = false) => `
    <div class="entry glass">
      <a class="cover" href="#/media/${e.mediaId}"><img loading="lazy" src="${esc(safeImg(e.cover))}" alt=""></a>
      <div>
        <h4><a href="#/media/${e.mediaId}">${esc(e.title)}</a> ${e.favorite ? '<span class="heart">♥</span>' : ''}</h4>
        <div class="sub">
          <span class="s-${esc(e.status)}">${esc(STATUS[e.status] || e.status)}</span>
          ${e.score ? `<span class="star">🟅 ${e.score}/10</span>` : ''}
          <span>${esc(e.type)}</span>
          ${e.chapters ? `<span class="bar-progress" title="${clampCh(e)}/${e.chapters}"><i style="width:${Math.min(100, (clampCh(e) / e.chapters) * 100)}%"></i></span>` : ''}
          <span>${clampCh(e)}${e.chapters ? '/' + e.chapters : ''} ch</span>
        </div>
        ${showReview && e.review ? `<div class="rev">${esc(e.review)}</div>` : ''}
      </div>
      ${isMe ? `<div class="acts">${e.status === 'reading' && canIncrementEntry(e) ? `<button class="btn sm" data-act="plus-one" data-id="${e.mediaId}" title="Log 1 chapter read today">+1 ch</button>` : ''}<button class="btn sm" data-act="edit-entry" data-id="${e.mediaId}">Edit</button></div>` : ''}
    </div>`;

  const body = $('#tab-body');
  const empty = (t) => `<div class="empty glass panel">${t}</div>`;

  if (tab === 'overview') {
    const dist = Array.from({ length: 10 }, (_, i) => rated.filter((e) => e.score === 10 - i).length);
    const max = Math.max(1, ...dist);
    body.innerHTML = `<div class="cols">
      <section class="panel glass hm-panel" id="hm-panel"></section>
      ${favs.length ? `<section class="section"><div class="section-head"><h2>Favourites</h2></div><div class="rail">${favs.slice(0, 12).map((e) => `
        <a class="card" href="#/media/${e.mediaId}"><div class="cover"><img src="${esc(safeImg(e.cover))}" alt=""><span class="tag">${e.score ? '🟅 ' + e.score : '♥'}</span></div><div class="ctitle">${esc(e.title)}</div></a>`).join('')}</div></section>` : ''}
      ${rated.length ? `<section class="panel glass"><h3>Rating distribution</h3><div class="dist">${dist.map((n, i) => `<div><span>${10 - i}</span><span class="bar"><i style="width:${(n / max) * 100}%"></i></span><span>${n}</span></div>`).join('')}</div></section>` : ''}
      <section class="section"><div class="section-head"><h2>Recently updated</h2></div>
        ${entries.length ? `<div class="list">${entries.slice(0, 5).map((e) => entryRow(e, true)).join('')}</div>` : empty(isMe ? 'Your list is empty. <a href="#/browse"><b>Find something to read →</b></a>' : 'Nothing here yet.')}
      </section></div>`;
    mountHeatmap($('#hm-panel', body), (isMe && S.profile?.activity) || p.activity || {}, isMe);
  } else if (tab === 'list') {
    body.innerHTML = `<div class="chips" style="margin-bottom:16px" id="status-chips"><button class="chip on" data-st="">All</button>${Object.entries(STATUS).map(([k, v]) => `<button class="chip" data-st="${k}">${v} (${count(k)})</button>`).join('')}</div><div class="list" id="list-body"></div>`;
    const draw = (st) => {
      const rows = entries.filter((e) => !st || e.status === st);
      $('#list-body').innerHTML = rows.length ? rows.map((e) => entryRow(e, true)).join('') : empty('Nothing in this category.');
    };
    draw('');
    $('#status-chips').addEventListener('click', (ev) => {
      const c = ev.target.closest('[data-st]'); if (!c) return;
      document.querySelectorAll('#status-chips .chip').forEach((x) => x.classList.toggle('on', x === c));
      draw(c.dataset.st);
    });
  } else if (tab === 'favorites') {
    body.innerHTML = favs.length ? `<div class="grid">${favs.map((e) => `<a class="card" href="#/media/${e.mediaId}"><div class="cover"><img loading="lazy" src="${esc(safeImg(e.cover))}" alt=""><span class="tag">${e.score ? '🟅 ' + e.score : '♥'}</span></div><div class="ctitle">${esc(e.title)}</div><div class="csub">${esc(e.type)}</div></a>`).join('')}</div>` : empty('No favourites yet.');
  } else {
    body.innerHTML = reviews.length ? `<div class="list">${reviews.map((e) => entryRow(e, true)).join('')}</div>` : empty('No reviews yet.');
  }
  S.viewing = p;
  S.viewingEntries = entries;
}

/* ---------- Auth ---------- */
function openAuth(mode = 'signin') {
  if (!D.configured) return toast('Accounts are not configured yet. See the README.');
  const up = mode === 'signup';
  openModal(`
    <h2>${up ? 'Create your profile' : 'Welcome back'}</h2>
    <p class="sub">${up ? 'Takes 20 seconds. Pick a username people can find you by.' : 'Sign in to keep track of your list.'}</p>
    <button class="btn" style="width:100%;margin-bottom:16px" data-act="google">Continue with Google</button>
    <form id="auth-form">
      ${up ? `<div class="row"><div class="field"><label>Display name</label><input name="displayName" maxlength="40" required></div>
        <div class="field"><label>Username</label><input name="username" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" required placeholder="e.g. reader_01"></div></div>` : ''}
      <div class="field"><label>Email</label><input type="email" name="email" autocomplete="email" required></div>
      <div class="field"><label>Password</label><input type="password" name="password" minlength="6" autocomplete="${up ? 'new-password' : 'current-password'}" required></div>
      <div class="err" id="auth-err"></div>
      <button class="btn primary" style="width:100%" type="submit">${up ? 'Sign up' : 'Sign in'}</button>
    </form>
    <p class="hint" style="text-align:center;margin-top:16px">${up ? 'Have an account?' : 'New here?'} <a href="#" data-act="auth-switch" data-mode="${up ? 'signin' : 'signup'}" style="text-decoration:underline">${up ? 'Sign in' : 'Create an account'}</a></p>`, (m) => {
    $('#auth-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector('[type=submit]'), err = $('#auth-err', m);
      btn.disabled = true; err.textContent = '';
      try {
        if (up) {
          const username = f.username.value.trim().toLowerCase();
          if (!D.USERNAME_RE.test(username)) throw new Error('Username: 3-20 characters, letters, numbers or underscore.');
          if (!(await D.isUsernameFree(username))) throw new Error('That username is already taken.');
          S.signingUp = true;
          let cred;
          try {
            cred = await D.signUpEmail(f.email.value, f.password.value);
            S.user = cred.user;
            await D.saveProfile(cred.user.uid, { displayName: f.displayName.value.trim(), username, pronouns: '', bio: '', avatar: '', banner: '' });
            S.profile = await D.getProfile(cred.user.uid);
          } finally { S.signingUp = false; }
          renderNav(); route();
        } else await D.signInEmail(f.email.value, f.password.value);
        closeModal(); toast(up ? 'Welcome to 駒!' : 'Signed in');
      } catch (e) { err.textContent = friendlyAuthError(e); btn.disabled = false; }
    });
  });
}
function friendlyAuthError(e) {
  const c = e.code || '';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Try signing in.';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Wrong email or password.';
  if (c.includes('weak-password')) return 'Password must be at least 6 characters.';
  if (c.includes('popup-closed')) return 'Sign-in window was closed.';
  if (c.includes('too-many-requests')) return 'Too many attempts. Try again later.';
  return e.message;
}

/* ---------- Profile editor / first-time setup ---------- */
function openProfileSetup() { openProfileEditor(true); }

function openProfileEditor(setup = false) {
  const p = setup ? { displayName: S.user?.displayName || '', username: '', pronouns: '', bio: '', avatar: S.user?.photoURL || '', banner: '' } : S.profile;
  const draft = { avatar: p.avatar || '', banner: p.banner || '' };
  openModal(`
    <h2>${setup ? 'Finish your profile' : 'Edit profile'}</h2>
    <p class="sub">${setup ? 'Choose a username to get started.' : 'This is what people see on your page.'}</p>
    <form id="prof-form">
      <div class="field"><label>Banner</label>
        <div class="img-pick"><img id="prev-banner" class="wide-prev" alt="">
          <label class="btn sm">Upload<input type="file" accept="image/*" id="f-banner" hidden></label>
          <button type="button" class="btn sm" data-adjust="banner" hidden>Adjust</button>
          <button type="button" class="btn ghost sm" data-clear="banner">Remove</button></div></div>
      <div class="field"><label>Profile picture</label>
        <div class="img-pick"><img id="prev-avatar" style="border-radius:50%" alt="">
          <label class="btn sm">Upload<input type="file" accept="image/*" id="f-avatar" hidden></label>
          <button type="button" class="btn sm" data-adjust="avatar" hidden>Adjust</button>
          <button type="button" class="btn ghost sm" data-clear="avatar">Remove</button></div>
        <span class="hint">After choosing an image you can drag and zoom to pick the part that shows.</span></div>
      <div class="row">
        <div class="field"><label>Display name</label><input name="displayName" maxlength="40" required value="${esc(p.displayName)}"></div>
        <div class="field"><label>Username</label><input name="username" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" required value="${esc(p.username)}"></div>
      </div>
      <div class="field"><label>Pronouns</label><input name="pronouns" maxlength="24" placeholder="e.g. she/her, he/him, they/them" value="${esc(p.pronouns)}"></div>
      <div class="field"><label>Bio</label><textarea name="bio" maxlength="300" placeholder="Tell people what you read…">${esc(p.bio)}</textarea></div>
      <div class="err" id="prof-err"></div>
      <div class="foot-actions">${setup ? '' : '<button type="button" class="btn danger mobile-only" data-act="logout">Log out</button><button type="button" class="btn ghost" data-act="close-modal">Cancel</button>'}<button class="btn primary" type="submit">Save</button></div>
    </form>`, (m) => {
    // Crop settings per image. The banner is 4:1 to match how it is shown on the profile page.
    const SPEC = {
      avatar: { w: 320, h: 320, round: true, label: 'profile picture', maxChars: 250000 },
      banner: { w: 1600, h: 400, round: false, label: 'banner', maxChars: 450000 },
    };
    const originals = {}; // the file picked this session, so "Adjust" can re-crop it
    const states = {};    // last zoom/position per image
    const paint = () => {
      const pa = $('#prev-avatar', m), pb = $('#prev-banner', m);
      pa.src = safeImg(draft.avatar) || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E';
      pb.src = safeImg(draft.banner) || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E';
      m.querySelectorAll('[data-adjust]').forEach((b) => { b.hidden = !originals[b.dataset.adjust]; });
    };
    paint();
    const crop = async (key, file) => {
      $('#prof-err', m).textContent = '';
      try {
        const res = await openCropper(file, { ...SPEC[key], state: states[key] });
        if (!res) return; // cancelled: keep whatever was there before
        draft[key] = res.url;
        originals[key] = file;
        states[key] = res.state;
        paint();
      } catch (e) { $('#prof-err', m).textContent = e.message || 'Could not read that image.'; }
    };
    [['#f-avatar', 'avatar'], ['#f-banner', 'banner']].forEach(([id, key]) => $(id, m).addEventListener('change', (ev) => {
      const file = ev.target.files[0];
      ev.target.value = ''; // so choosing the same file again still fires
      if (file) { delete states[key]; crop(key, file); }
    }));
    m.querySelectorAll('[data-adjust]').forEach((b) => b.addEventListener('click', () => crop(b.dataset.adjust, originals[b.dataset.adjust])));
    m.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.clear;
      draft[k] = ''; delete originals[k]; delete states[k]; paint();
    }));
    $('#prof-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector('[type=submit]'), err = $('#prof-err', m);
      btn.disabled = true; err.textContent = '';
      try {
        const data = {
          displayName: f.displayName.value.trim(), username: f.username.value.trim().toLowerCase(),
          pronouns: f.pronouns.value.trim(), bio: f.bio.value.trim(), avatar: draft.avatar, banner: draft.banner,
        };
        await D.saveProfile(S.user.uid, data, S.profile?.username);
        S.profile = await D.getProfile(S.user.uid);
        renderNav(); closeModal(); toast('Profile saved');
        location.hash = `#/u/${S.profile.username}`;
        route();
      } catch (e) { err.textContent = e.message; btn.disabled = false; }
    });
  });
}

/* ---------- Click delegation ---------- */
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'auth-switch') { e.preventDefault(); openAuth(el.dataset.mode); }
  else if (act === 'open-auth') openAuth('signup');
  else if (act === 'close-modal') closeModal();
  else if (act === 'logout') { await D.logOut(); closeModal(); toast('Signed out'); }
  else if (act === 'google') {
    try { await D.signInGoogle(); closeModal(); } catch (err) { toast(friendlyAuthError(err)); }
  }
  else if (act === 'setup-profile') openProfileSetup();
  else if (act === 'edit-profile') openProfileEditor(false);
  else if (act === 'edit-current' && currentMedia) openEntryModal(entryFromMedia(currentMedia), S.list.get(currentMedia.id));
  else if (act === 'edit-entry') {
    const ex = S.list.get(Number(el.dataset.id)) || S.viewingEntries?.find((x) => x.mediaId === Number(el.dataset.id));
    if (ex) openEntryModal(ex, ex);
  }
  else if (act === 'plus-one') {
    if (!S.user || !S.profile) return;
    const ex = S.list.get(Number(el.dataset.id));
    if (!ex || !canIncrementEntry(ex)) return;
    el.disabled = true;
    const nextProgress = (ex.progress || 0) + 1;
    const nextStatus = ex.status === 'planning' ? 'reading' : ex.status;
    const updated = { ...ex, progress: nextProgress, status: nextStatus };
    try {
      await D.saveEntry(S.user.uid, updated);
      S.list.set(updated.mediaId, { ...updated, updatedAt: Date.now() });
      await recordReading(1);
      toast(`Logged ch. ${nextProgress}`);
      route();
    } catch (err) {
      el.disabled = false;
      toast(err.message);
    }
  }
  else if (act === 'copy-link') {
    try { await navigator.clipboard.writeText(location.href); toast('Link copied'); } catch { toast(location.href); }
  }
});

/* ---------- boot ---------- */
if (!D.configured) {
  if (D.sdkFailed) $('#banner-setup').textContent = 'Could not download the Firebase library (an ad/privacy blocker or network filter may be blocking gstatic.com, esm.sh and jsdelivr). Browsing works; accounts are off.';
  $('#banner-setup').hidden = false;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t && S.viewing) location.hash = `#/u/${S.viewing.username}?tab=${t.dataset.tab}`;
});

D.onUser(async (u) => {
  if (S.signingUp) return; // the sign-up form finishes setting state itself
  S.user = u; S.profile = null; S.list = new Map();
  if (u) {
    try {
      S.profile = await D.getProfile(u.uid);
      (await D.getList(u.uid)).forEach((e) => S.list.set(e.mediaId, e));
    } catch (err) { console.error(err); toast('Could not load your profile: ' + err.message); }
  }
  renderNav();
  if (u && !S.profile) openProfileSetup();
  route();
});
if (!D.configured) { renderNav(); route(); }
