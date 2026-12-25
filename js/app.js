import * as FX from './motion.js';
import * as A from './anilist.js';
import * as D from './db.js';
import * as CH from './chapters.js';
import * as T from './tracker.js';
import * as I from './insights.js';
import * as IM from './importer.js';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u) => (/^(https?:\/\/|data:image\/(jpeg|png|webp|gif);base64,)/i.test(u || '') ? u : '');
const STATUS = { reading: 'Reading', completed: 'Completed', planning: 'Plan to read', on_hold: 'On hold', dropped: 'Dropped' };

const S = { user: null, profile: null, list: new Map(), token: 0 };
// AniList has no chapter total for ongoing series, so chapters read is capped at this instead.
const UNKNOWN_MAX = 2000;

function toast(msg, action) {
  const el = document.createElement('div');
  el.className = 'toast';
  const span = document.createElement('span');
  span.textContent = msg;
  el.append(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-act'; b.textContent = action.label;
    b.addEventListener('click', () => { el.remove(); action.fn(); });
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), action ? 7000 : 3200);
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

/* ---------- reading tracker ---------- */
const entryMaxCh = (e) => T.entryMax(e, UNKNOWN_MAX);
const canIncrementEntry = (e) => !!e && (e.progress || 0) < entryMaxCh(e);
const pct = (e) => (e.chapters > 0 ? Math.min(100, Math.round(((e.progress || 0) / e.chapters) * 100)) : 0);

/** Adds `delta` to the calendar total for `key` (negative = undo), in Firestore and in the local profile. */
async function recordReading(delta, key = T.dateKey()) {
  if (!D.configured || !S.user || !delta) return;
  await D.logReadingActivity(S.user.uid, key, delta);
  if (S.profile) {
    const act = { ...(S.profile.activity || {}) };
    const n = Math.max(0, (Math.floor(+act[key]) || 0) + delta);
    if (n > 0) act[key] = n; else delete act[key];
    S.profile.activity = act;
  }
}

/** Log chapters on a series for a given day: updates the list entry (progress, per-day detail, dates) and the calendar. */
async function logChapters(entry, delta, key = T.dateKey()) {
  const { entry: next, real } = T.applyLog(entry, delta, key, UNKNOWN_MAX);
  if (real <= 0) return null;
  next.days = T.pruneDays(next.days);
  await D.saveEntry(S.user.uid, next);
  S.list.set(next.mediaId, { ...next, updatedAt: Date.now() });
  await recordReading(real, key);
  return { prev: entry, entry: next, real, key };
}

async function undoLog(res) {
  await D.saveEntry(S.user.uid, res.prev);
  S.list.set(res.prev.mediaId, { ...res.prev, updatedAt: Date.now() });
  await recordReading(-res.real, res.key);
}

async function quickLog(id, n, btn) {
  if (!S.user || !S.profile) return;
  const ex = S.list.get(id);
  if (!ex || !canIncrementEntry(ex)) return;
  if (btn) btn.disabled = true;
  try {
    const res = await logChapters(ex, n);
    if (!res) return;
    const done = res.entry.status === 'completed' && ex.status !== 'completed';
    toast(done ? `🎉 Finished ${res.entry.title}` : `+${res.real} · ${res.entry.title} is at ch. ${res.entry.progress}`, {
      label: 'Undo',
      fn: async () => { try { await undoLog(res); toast('Undone'); route(); } catch (err) { toast(err.message); } },
    });
    route();
  } catch (err) { if (btn) btn.disabled = false; toast(err.message); }
}

function progressPanel(e) {
  const max = e.chapters > 0 ? e.chapters : 0;
  const row = (k, v) => (v ? `<div><span>${k}</span><b>${esc(T.prettyDate(v))}</b></div>` : '');
  return `<section class="panel glass" id="progress-panel">
    <h3>Your progress</h3>
    <div class="pp-top"><b>${e.progress || 0}</b><span>${max ? ` / ${max} chapters${max ? ` · ${pct(e)}%` : ''}` : ' chapters read'}</span></div>
    ${max ? `<div class="bar-progress wide"><i style="width:${pct(e)}%"></i></div>` : ''}
    <div class="pp-dates">${row('Started', e.startedAt)}${row('Last read', e.lastReadAt)}${row('Finished', e.finishedAt)}</div>
    ${canIncrementEntry(e) ? `<div class="pp-actions">
      <button class="btn sm" data-act="plus-one" data-id="${e.mediaId}">+1 ch</button>
      <button class="btn sm" data-act="quick-log" data-n="5" data-id="${e.mediaId}">+5 ch</button>
      <button class="btn sm" data-act="log-reading" data-id="${e.mediaId}">Log on a date…</button>
    </div>` : '<p class="hint" style="margin:10px 0 0">You\'re all caught up.</p>'}
  </section>`;
}

/* The tracker panel on a profile: stats, weekly goal, last-7-days bars, insights and the calendar. */
function mountTracker(panel, { activity, goal, entries, isMe, username }) {
  let range = 'rolling';
  let picked = '';
  const sum = T.summarize(activity, goal);
  const maxWeekDay = Math.max(1, ...sum.days7.map((d) => d.count));
  const top = T.topSeries(entries, 30)[0];
  const fmt = (n) => (Number.isInteger(n) ? n : n.toFixed(1)).toLocaleString();

  const tile = (v, label, sub = '') => `<div class="tr-tile"><b>${v}</b><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const insights = [
    sum.topWeekday && `You read most on <b>${sum.topWeekday}</b>`,
    sum.best.count > 1 && `Best day: <b>${sum.best.count} chapters</b> on ${esc(T.prettyDate(sum.best.key))}`,
    top && `Top series (30 days): <b>${esc(top.title)}</b> · ${top.n} ch`,
  ].filter(Boolean);

  const render = () => {
    const hm = T.buildHeatmapHtml(activity, range);
    panel.innerHTML = `
      <div class="tr-head">
        <div><h3>Reading tracker</h3>
          <p class="hm-summary"><b>${hm.total.toLocaleString()}</b> ${hm.total === 1 ? 'chapter' : 'chapters'} ${range === 'rolling' ? 'in the last 12 months' : 'in ' + range} · <b>${hm.active}</b> active ${hm.active === 1 ? 'day' : 'days'}</p></div>
        <div class="tr-actions">${isMe ? `<button class="btn primary sm" data-act="log-reading">+ Log reading</button><button class="btn sm" data-act="set-goal">${sum.goal ? 'Edit goal' : 'Set goal'}</button>` : ''}
          <a class="btn sm" href="#/year/${esc(username)}/${new Date().getFullYear()}">Year in review</a>${isMe ? '<a class="btn sm" href="#/calendar">Release calendar</a>' : ''}</div>
      </div>
      <div class="tr-tiles">
        ${tile(sum.week, 'This week')}${tile(sum.month, 'This month')}
        ${tile('🔥 ' + sum.current + 'd', 'Current streak')}${tile('🏆 ' + sum.longest + 'd', 'Best streak')}
        ${tile(fmt(sum.avgPerActiveDay), 'Avg / active day')}${tile(sum.last30, 'Last 30 days')}
      </div>
      ${sum.goal ? `<div class="tr-goal ${sum.goalDone ? 'done' : ''}">
          <div class="tr-goal-top"><span>Weekly goal</span><b>${sum.week} / ${sum.goal}${sum.goalDone ? ' ✓' : ''}</b></div>
          <div class="bar-progress wide"><i style="width:${sum.goalPct}%"></i></div></div>`
        : (isMe ? '<p class="hint tr-nogoal">Set a weekly chapter goal to see your progress here.</p>' : '')}
      <div class="tr-week" aria-label="Chapters read each day this week">${sum.days7.map((d) => `
        <div class="tr-day ${d.today ? 'today' : ''} ${d.future ? 'future' : ''}" title="${esc(T.formatDayLabel(d.key, d.count))}">
          <span class="tr-bar"><i style="height:${d.count ? Math.max(8, (d.count / maxWeekDay) * 100) : 0}%"></i></span>
          <em>${d.count || ''}</em><span>${d.label}</span></div>`).join('')}</div>
      ${insights.length ? `<ul class="tr-insights">${insights.map((i) => `<li>${i}</li>`).join('')}</ul>` : ''}
      ${hm.html}
      <div class="hm-foot">
        <div class="hm-detail" aria-live="polite">${picked ? detail(picked) : `<span class="hint">${isMe && !sum.total ? 'Tap + Log reading or +1 ch on a series to start filling your calendar.' : 'Hover or tap a day to see what was read.'}</span>`}</div>
        <div class="hm-legend" aria-hidden="true"><span>Less</span><i class="hm-cell l0"></i><i class="hm-cell l1"></i><i class="hm-cell l2"></i><i class="hm-cell l3"></i><i class="hm-cell l4"></i><span>More</span></div>
      </div>
      <div class="hm-tip" role="status" hidden></div>`;
    const tip = $('.hm-tip', panel);
    const scroll = $('.hm-scroll', panel);
    if (scroll && range === 'rolling') scroll.scrollLeft = scroll.scrollWidth;
    const showTip = (cell) => {
      tip.textContent = cell.dataset.label; tip.hidden = false;
      const pr = panel.getBoundingClientRect(), cr = cell.getBoundingClientRect();
      tip.style.left = Math.min(Math.max(cr.left - pr.left + cr.width / 2, 70), pr.width - 70) + 'px';
      tip.style.top = cr.top - pr.top - 10 + 'px';
    };
    panel.querySelectorAll('.hm-cell[data-date]').forEach((cell) => {
      cell.addEventListener('mouseenter', () => showTip(cell));
      cell.addEventListener('focus', () => showTip(cell));
      cell.addEventListener('mouseleave', () => { tip.hidden = true; });
      cell.addEventListener('blur', () => { tip.hidden = true; });
      cell.addEventListener('click', () => {
        picked = cell.dataset.date;
        $('.hm-detail', panel).innerHTML = detail(picked);
        panel.querySelectorAll('.hm-cell.sel').forEach((x) => x.classList.remove('sel'));
        cell.classList.add('sel');
        showTip(cell);
      });
    });
    panel.querySelectorAll('[data-hm-range]').forEach((b) => b.addEventListener('click', () => { range = b.dataset.hmRange; picked = ''; render(); }));
  };

  // What was read on one day: per-series rows (from each series' own day log) plus a back-dating shortcut.
  const detail = (key) => {
    const count = T.cleanActivity(activity)[key] || 0;
    const { rows, known } = T.dayBreakdown(entries, key);
    const unknown = Math.max(0, count - known);
    return `<div class="hm-day"><b>${esc(T.formatDayLabel(key, count))}</b>
      ${rows.length ? `<ul>${rows.map((r) => `<li><a href="#/media/${r.mediaId}">${esc(r.title)}</a> <span>+${r.n}</span></li>`).join('')}${unknown ? `<li><span class="hint">Other / older entries</span> <span>+${unknown}</span></li>` : ''}</ul>` : ''}
      ${isMe ? `<button type="button" class="btn sm" data-act="log-reading" data-date="${esc(key)}">Log chapters on this day</button>` : ''}</div>`;
  };
  render();
}

/* "Log reading" dialog: pick a series, how many chapters, and the day (back-dating allowed). */
function openLogModal({ mediaId, date } = {}) {
  if (!S.user || !S.profile) return openAuth();
  const todayKey = T.dateKey();
  const minKey = T.dateKey(T.addDays(new Date(), -730));
  const cands = [...S.list.values()].filter(canIncrementEntry)
    .sort((a, b) => (a.status === 'reading' ? 0 : 1) - (b.status === 'reading' ? 0 : 1) || (b.lastReadAt || '').localeCompare(a.lastReadAt || '') || (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!cands.length) return toast('Add a series to your list first.');
  const start = cands.find((e) => e.mediaId === Number(mediaId)) || cands[0];
  const day = T.isKey(date) && date <= todayKey ? date : todayKey;
  openModal(`
    <h2>Log reading</h2><p class="sub">Add chapters to your calendar, today or on a past day.</p>
    <form id="log-form">
      <div class="field"><label>Series</label><select name="series">${cands.map((e) => `<option value="${e.mediaId}" ${e.mediaId === start.mediaId ? 'selected' : ''}>${esc(e.title)} (${e.progress || 0}${e.chapters ? '/' + e.chapters : ''})</option>`).join('')}</select></div>
      <div class="row">
        <div class="field"><label>Chapters read</label><input type="number" name="n" min="1" step="1" value="1" required><span class="hint" id="log-hint"></span></div>
        <div class="field"><label>Day</label><input type="date" name="day" value="${esc(day)}" min="${minKey}" max="${todayKey}" required></div>
      </div>
      <div class="err" id="log-err"></div>
      <div class="foot-actions"><button type="button" class="btn ghost" data-act="close-modal">Cancel</button><button class="btn primary" type="submit">Log</button></div>
    </form>`, (m) => {
    const f = $('#log-form', m);
    const cur = () => S.list.get(Number(f.series.value));
    const sync = () => {
      const e = cur(); const room = entryMaxCh(e) - (e.progress || 0);
      f.n.max = room; if (+f.n.value > room) f.n.value = room;
      $('#log-hint', m).textContent = e.chapters ? `${room} left` : `up to ${room}`;
    };
    f.series.addEventListener('change', sync); sync();
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = f.querySelector('[type=submit]'); btn.disabled = true;
      const k = f.day.value;
      if (!T.isKey(k) || k > todayKey || k < minKey) { $('#log-err', m).textContent = 'Pick a day between the last two years and today.'; btn.disabled = false; return; }
      try {
        const res = await logChapters(cur(), Math.floor(+f.n.value || 0), k);
        closeModal(); toast(res ? `Logged ${res.real} ${res.real === 1 ? 'chapter' : 'chapters'} · ${res.entry.title}` : 'Nothing to log'); route();
      } catch (err) { $('#log-err', m).textContent = err.message; btn.disabled = false; }
    });
  });
}

function openGoalModal() {
  if (!S.user || !S.profile) return;
  openModal(`
    <h2>Weekly goal</h2><p class="sub">How many chapters do you want to read each week? Weeks run Sunday to Saturday.</p>
    <form id="goal-form">
      <div class="field"><label>Chapters per week</label><input type="number" name="goal" min="0" max="${T.MAX_GOAL}" step="1" value="${+S.profile.goal || 0}"><span class="hint">Use 0 to turn the goal off.</span></div>
      <div class="err" id="goal-err"></div>
      <div class="foot-actions"><button type="button" class="btn ghost" data-act="close-modal">Cancel</button><button class="btn primary" type="submit">Save</button></div>
    </form>`, (m) => {
    $('#goal-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const g = Math.min(T.MAX_GOAL, Math.max(0, Math.floor(+ev.target.goal.value || 0)));
      try { await D.updateProfileFields(S.user.uid, { goal: g }); S.profile.goal = g; closeModal(); toast(g ? `Goal set: ${g} chapters a week` : 'Goal turned off'); route(); }
      catch (err) { $('#goal-err', m).textContent = err.message; }
    });
  });
}

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


function card(m) {
  CARDS.set(m.id, m);
  const mine = S.list.get(m.id);
  return `<div class="card ${mine ? 'in-list' : ''}" data-id="${m.id}">
    <a class="card-link" href="#/media/${m.id}">
      <div class="cover" style="--c:${esc(m.coverImage?.color || '#3a3a6a')}">
        <img loading="lazy" src="${esc(m.coverImage?.large)}" alt="">
        ${m.averageScore ? `<span class="tag">${fmtScore(m.averageScore)}</span>` : ''}
        ${mine ? `<span class="mine" data-s="${mine.status}">${esc(STATUS[mine.status])}</span>` : ''}
      </div>
      <div class="ctitle">${esc(A.title(m))}</div>
      <div class="csub">${A.typeLabel(m)}${m.startDate?.year ? ' · ' + m.startDate.year : ''}</div>
    </a>
    <button type="button" class="qa-btn" data-act="quick-add" data-id="${m.id}" aria-label="Add ${esc(A.title(m))} to my list">+</button>
  </div>`;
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
  markNav();
}

/* ---------- router ---------- */
async function route() {
  const tok = ++S.token;
  const [path, qs = ''] = (location.hash.slice(1) || '/').split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(qs);
  window.scrollTo({ top: 0 });
  markNav();
  document.title = 'KOMA · Track Your Comics';
  try {
    if (!parts.length) await viewHome(tok);
    else if (parts[0] === 'browse') await viewBrowse(tok, params);
    else if (parts[0] === 'top') await viewTop(tok, params);
    else if (parts[0] === 'me' || parts[0] === 'library') { if (S.profile) location.replace(`#/u/${S.profile.username}${parts[0] === 'library' ? '?tab=list' : ''}`); else { if (D.configured) openAuth('signup'); location.replace('#/'); } }
    else if (parts[0] === 'people') await viewPeople(tok, params);
    else if (parts[0] === 'year' && parts[1]) await viewYear(tok, decodeURIComponent(parts[1]).toLowerCase(), parts[2]);
    else if (parts[0] === 'calendar') await viewCalendar(tok, params);
    else if (parts[0] === 'media' && parts[1]) await viewMedia(tok, parts[1]);
    else if (parts[0] === 'u' && parts[1]) await viewProfile(tok, decodeURIComponent(parts[1]), params.get('tab'), params.get('q') || '', params.get('type') || '');
    else app.innerHTML = '<div class="empty"><h2>Page not found</h2><p><a class="btn" href="#/">Go home</a></p></div>';
  } catch (err) {
    if (tok !== S.token) return;
    console.error(err);
    app.innerHTML = `<div class="empty glass panel"><h2>Something went wrong</h2><p>${esc(err.message)}</p><button class="btn" onclick="location.reload()">Reload</button></div>`;
  }
  if (tok === S.token) FX.pageEntered(app);
}
window.addEventListener('hashchange', route);

$('#nav-search').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q').toString().trim();
  location.hash = q.startsWith('@') ? `#/people?q=${encodeURIComponent(q)}` : q ? `#/browse?q=${encodeURIComponent(q)}` : '#/browse';
});

/* ---------- Shell: active link, "me" link ---------- */
function markNav() {
  const [path] = (location.hash.slice(1) || '/').split('?');
  const parts = path.split('/').filter(Boolean);
  let key = 'home';
  if (parts[0] === 'browse' || parts[0] === 'media') key = 'browse';
  else if (parts[0] === 'top') key = 'top';
  else if (parts[0] === 'people') key = 'people';
  else if (parts[0] === 'calendar') key = 'calendar';
  else if (parts[0] === 'me' || parts[0] === 'year') key = 'me';
  else if (parts[0] === 'u') key = decodeURIComponent(parts[1] || '').toLowerCase() !== S.profile?.username ? 'people' : location.hash.includes('tab=list') ? 'library' : 'me';
  document.querySelectorAll('#rail-nav a').forEach((a) => {
    const face = a.dataset.nav === 'me' && S.profile;
    if (face && !a.querySelector('.avatar')) a.querySelector('svg')?.replaceWith(Object.assign(document.createRange().createContextualFragment(avatarEl(S.profile, 's')).firstElementChild));
    if (a.dataset.nav === key) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

/* ---------- Command palette (Ctrl/Cmd + K) ---------- */
function openPalette() {
  if (document.querySelector('.pal-wrap')) return;
  const wrap = document.createElement('div');
  wrap.className = 'pal-wrap';
  wrap.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="Search and commands">
    <input class="pal-in" type="search" placeholder="Search series, people, or type a command…" autocomplete="off" aria-label="Search" maxlength="60">
    <div class="pal-list" role="listbox"></div>
    <div class="pal-foot">Up and down to move, Enter to open, Esc to close</div></div>`;
  document.body.append(wrap);
  document.body.style.overflow = 'hidden';
  const input = $('.pal-in', wrap), list = $('.pal-list', wrap);
  const me = S.profile?.username;
  const cmds = [
    { t: 'Home', go: '#/' }, { t: 'Browse series', go: '#/browse' }, { t: 'Top charts', go: '#/top' }, { t: 'People', go: '#/people' }, { t: 'Release calendar', go: '#/calendar' },
    ...(me ? [
      { t: 'My profile', go: `#/u/${me}` }, { t: 'My list', go: `#/u/${me}?tab=list` }, { t: 'Year in review', go: `#/year/${me}/${new Date().getFullYear()}` },
      { t: 'Log reading', run: () => openLogModal() }, { t: 'Set weekly goal', run: () => openGoalModal() }, { t: 'Import a list', run: () => openImportModal() }, { t: 'Edit profile', run: () => openProfileEditor() },
    ] : [{ t: 'Sign in or create an account', run: () => openAuth('signup') }]),
  ];
  let series = [], people = [], items = [], sel = 0, seq = 0, timer;
  const close = () => { clearTimeout(timer); wrap.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey, true); };
  const run = (it) => { close(); if (it.go) location.hash = it.go; else it.run?.(); };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const acts = cmds.filter((c) => !q || c.t.toLowerCase().includes(q)).slice(0, q ? 4 : 12).map((c) => ({ ...c, kind: 'Go to and do' }));
    items = [
      ...(q ? acts : []),
      ...series.map((m) => ({ kind: 'Series', t: A.title(m), sub: `${A.typeLabel(m)}${m.startDate?.year ? ' · ' + m.startDate.year : ''}`, img: m.coverImage?.large, go: `#/media/${m.id}` })),
      ...people.map((u) => ({ kind: 'People', t: u.displayName, sub: '@' + u.username, go: `#/u/${u.username}`, user: u })),
      ...(q ? [] : acts),
    ];
    sel = Math.min(sel, Math.max(0, items.length - 1));
    let last = '';
    list.innerHTML = items.length ? items.map((it, i) => {
      const head = it.kind !== last ? `<div class="pal-head">${esc(it.kind)}</div>` : ''; last = it.kind;
      const lead = it.img ? `<img src="${esc(safeImg(it.img))}" alt="">` : it.user ? avatarEl(it.user, 's') : '<i class="pal-dot"></i>';
      return `${head}<button type="button" class="pal-item ${i === sel ? 'on' : ''}" role="option" data-i="${i}">${lead}<span><b>${esc(it.t)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span></button>`;
    }).join('') : `<div class="pal-empty">Nothing found for "${esc(input.value)}".</div>`;
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const search = async () => {
    const q = input.value.trim(); const mine = ++seq;
    if (q.replace(/^@/, '').length < 2) { series = []; people = []; draw(); return; }
    const [s, p] = await Promise.all([
      q.startsWith('@') ? [] : A.browse({ search: q, perPage: 5 }).then((r) => r.media).catch(() => []),
      D.configured ? D.searchUsers(q, 4).catch(() => []) : [],
    ]);
    if (mine !== seq) return;
    series = s; people = p; draw();
  };
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); draw(); }
    else if (e.key === 'Enter' && items[sel]) { e.preventDefault(); run(items[sel]); }
  }
  document.addEventListener('keydown', onKey, true);
  input.addEventListener('input', () => { sel = 0; draw(); clearTimeout(timer); timer = setTimeout(search, 250); });
  list.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) run(items[+b.dataset.i]); });
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  draw(); input.focus();
}

/* ---------- Quick add / status / rating ---------- */
const CARDS = new Map();

async function setEntry(m, patch, message) {
  if (!S.user || !S.profile) return openAuth();
  const ex = S.list.get(m.id);
  const e = { ...(ex || { ...IM.entryFromMedia(m), score: 0, progress: 0, favorite: false, review: '' }), ...patch };
  const today = T.dateKey();
  if (patch.status === 'completed') { if (e.chapters > 0 && (e.progress || 0) < e.chapters) e.progress = e.chapters; if (!e.finishedAt) e.finishedAt = today; }
  else if (patch.status) delete e.finishedAt;
  if (patch.status === 'reading' && !e.startedAt) e.startedAt = today;
  await D.saveEntry(S.user.uid, e);
  S.list.set(m.id, { ...e, updatedAt: Date.now() });
  toast(message || 'Saved');
  refreshBadges(m.id);
}

function refreshBadges(id) {
  const e = S.list.get(id);
  document.querySelectorAll(`.card[data-id="${id}"]`).forEach((c) => {
    c.classList.toggle('in-list', !!e);
    const cover = $('.cover', c); let b = $('.mine', cover);
    if (e) { if (!b) { b = document.createElement('span'); b.className = 'mine'; cover.append(b); } b.dataset.s = e.status; b.textContent = STATUS[e.status]; } else b?.remove();
  });
}

function openQuickAdd(btn, id) {
  if (!S.user || !S.profile) return openAuth('signup');
  const m = CARDS.get(id) || (currentMedia?.id === id ? currentMedia : null);
  if (!m) return;
  document.querySelector('.qa-pop')?.remove();
  const ex = S.list.get(id);
  const pop = document.createElement('div');
  pop.className = 'qa-pop'; pop.setAttribute('role', 'menu');
  pop.innerHTML = Object.entries(STATUS).map(([k, v]) => `<button type="button" role="menuitem" data-s="${k}" class="${ex?.status === k ? 'on' : ''}">${esc(v)}</button>`).join('')
    + (ex ? '<a href="#/media/' + id + '">Open details</a>' : '');
  document.body.append(pop);
  const r = btn.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.right - pw)) + 'px';
  pop.style.top = (r.bottom + ph + 12 > window.innerHeight ? Math.max(8, r.top - ph - 6) : r.bottom + 6) + 'px';
  const off = () => { pop.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', esc2, true); };
  const away = (e) => { if (!pop.contains(e.target)) off(); };
  const esc2 = (e) => { if (e.key === 'Escape') off(); };
  document.addEventListener('mousedown', away, true); document.addEventListener('keydown', esc2, true);
  pop.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    b.disabled = true;
    try { await setEntry(m, { status: b.dataset.s }, `${A.title(m)}: ${STATUS[b.dataset.s]}`); } catch (err) { toast(err.message); }
    off();
  });
  pop.querySelector('button')?.focus();
}

function quickPanel(m, mine) {
  return `<div class="qs" role="group" aria-label="Reading status">${Object.entries(STATUS).map(([k, v]) => `<button type="button" class="chip ${mine?.status === k ? 'on' : ''}" data-act="set-status" data-v="${k}">${esc(v)}</button>`).join('')}</div>
    <div class="qr" role="group" aria-label="Your rating out of 10"><span class="hint">Your rating</span>${Array.from({ length: 10 }, (_, i) => i + 1).map((n) => `<button type="button" class="rn ${mine?.score === n ? 'on' : ''}" data-act="set-score" data-v="${n}" aria-label="${n} out of 10">${n}</button>`).join('')}</div>`;
}

async function keepScroll(fn) { const y = window.scrollY; await fn(); await route(); window.scrollTo(0, y); }

/* ---------- Top charts ---------- */
async function viewTop(tok, params) {
  const cats = { all: 'All', manga: 'Manga', manhwa: 'Manhwa', manhua: 'Manhua' };
  const bys = { SCORE_DESC: 'Highest rated', POPULARITY_DESC: 'Most popular', TRENDING_DESC: 'Trending now' };
  const cat = cats[params.get('cat')] ? params.get('cat') : 'all';
  const by = bys[params.get('by')] ? params.get('by') : 'SCORE_DESC';
  const minPop = { all: 3000, manga: 3000, manhwa: 1500, manhua: 800 }[cat];
  const href = (c, b) => `#/top?cat=${c}&by=${b}`;
  app.innerHTML = `
    <div class="page-head"><h1>Top charts</h1><p class="hint">${by === 'SCORE_DESC' ? 'Best average scores among series with enough readers to trust the number.' : by === 'POPULARITY_DESC' ? 'Series on the most reading lists.' : 'What people are reading right now.'}</p></div>
    <div class="tabs-line" role="tablist">${Object.entries(cats).map(([k, v]) => `<a role="tab" class="${k === cat ? 'on' : ''}" href="${href(k, by)}">${v}</a>`).join('')}</div>
    <div class="chips" style="margin:14px 0 18px">${Object.entries(bys).map(([k, v]) => `<a class="chip ${k === by ? 'on' : ''}" href="${href(cat, k)}">${v}</a>`).join('')}</div>
    <ol class="rank" id="rank">${Array.from({ length: 10 }, () => '<li class="rank-row"><div class="skel" style="height:64px;grid-column:1/-1"></div></li>').join('')}</ol>`;
  const r = await A.browse({ type: cat, sort: by, perPage: 50, minPopularity: by === 'SCORE_DESC' ? minPop : undefined });
  if (tok !== S.token) return;
  const k = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n));
  $('#rank').innerHTML = r.media.map((m, i) => { CARDS.set(m.id, m); const mine = S.list.get(m.id); return `
    <li class="rank-row card" data-id="${m.id}">
      <span class="rank-n">${i + 1}</span>
      <a class="rank-cover" href="#/media/${m.id}"><span class="cover" style="--c:${esc(m.coverImage?.color || '#3a3a6a')}"><img loading="lazy" src="${esc(m.coverImage?.large)}" alt="">${mine ? `<span class="mine" data-s="${mine.status}">${esc(STATUS[mine.status])}</span>` : ''}</span></a>
      <a class="rank-main" href="#/media/${m.id}"><b>${esc(A.title(m))}</b><small>${A.typeLabel(m)}${m.startDate?.year ? ' · ' + m.startDate.year : ''}${m.chapters ? ' · ' + m.chapters + ' ch' : ''}</small>
        <span class="rank-genres">${(m.genres || []).slice(0, 3).map((g) => `<span class="pill">${esc(g)}</span>`).join('')}</span></a>
      <div class="rank-score"><b>${m.averageScore ? fmtScore(m.averageScore) : '–'}</b><small>${m.popularity ? k(m.popularity) + ' lists' : ''}</small></div>
      <button type="button" class="qa-btn" data-act="quick-add" data-id="${m.id}" aria-label="Add ${esc(A.title(m))} to my list">+</button>
    </li>`; }).join('') || '<li class="empty">No series found.</li>';
}

/* ---------- Home ---------- */
function continueSection() {
  if (!S.user || !S.profile) return '';
  const act = T.summarize(S.profile.activity, S.profile.goal);
  const cur = [...S.list.values()].filter((e) => e.status === 'reading')
    .sort((a, b) => (b.lastReadAt || '').localeCompare(a.lastReadAt || '') || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 12);
  return `<section class="section"><div class="section-head"><h2>Currently reading</h2><span class="sec-links"><a href="#/calendar">Release calendar →</a> <a href="#/u/${esc(S.profile.username)}">My tracker →</a></span></div>
    <div class="tr-strip">
      <span class="pill">🔥 ${act.current}d streak</span><span class="pill">${act.week} ch this week${act.goal ? ` / ${act.goal}` : ''}</span>
      <button class="btn sm" data-act="log-reading">+ Log reading</button>
    </div>
    ${cur.length ? `<div class="rail">${cur.map((e) => `
      <div class="card cont">
        <a href="#/media/${e.mediaId}"><div class="cover"><img loading="lazy" src="${esc(safeImg(e.cover))}" alt=""></div><div class="ctitle">${esc(e.title)}</div></a>
        <div class="csub">${e.progress || 0}${e.chapters ? ' / ' + e.chapters : ''} ch</div>
        ${e.chapters ? `<div class="bar-progress wide"><i style="width:${pct(e)}%"></i></div>` : ''}
        <div class="unread" data-uid="${e.mediaId}"></div>
        ${canIncrementEntry(e) ? `<button class="btn sm cont-btn" data-act="plus-one" data-id="${e.mediaId}">+1 ch</button>` : ''}
      </div>`).join('')}</div>` : '<p class="hint">Nothing marked as reading yet. <a href="#/browse"><b>Find a series →</b></a></p>'}
  </section>`;
}

async function viewHome(tok) {
  const rail = (id, t, link) => `<section class="section"><div class="section-head"><h2>${t}</h2><a href="${link}">See all</a></div><div class="rail" id="${id}">${skeletons(8)}</div></section>`;
  let head;
  if (S.profile) {
    const sum = T.summarize(S.profile.activity || {}, S.profile.goal || 0);
    const me = esc(S.profile.username);
    head = `<section class="spot" id="spot">
      <div class="spot-bg" id="spot-bg"></div>
      <div class="spot-cats" id="spot-cats" role="group" aria-label="Format">${[['all', 'all'], ['manga', 'manga'], ['manhwa', 'manhwa'], ['manhua', 'manhua']].map(([k, v], n) => `<button type="button" data-cat="${k}" class="${n ? '' : 'on'}">${v}</button>`).join('')}</div>
      <div class="spot-body" id="spot-body"><div class="skel spot-cover"></div></div>
    </section>
    <section class="section made"><h2 class="two"><small>welcome back, ${esc(S.profile.displayName.split(' ')[0].toLowerCase())}</small>your reading</h2>
      <div class="made-row">
        <a class="made-card hero-card" href="#/year/${me}/${new Date().getFullYear()}"><span>your ${new Date().getFullYear()}</span><b>year in review</b></a>
        <button type="button" class="made-card" data-act="log-reading"><b>log reading</b><small>${sum.current ? `${sum.current}-day streak. ` : ''}${sum.goal ? `${sum.week} of ${sum.goal} this week.` : `${sum.week} chapters this week.`}</small></button>
        <a class="made-card" href="#/calendar"><b>release calendar</b><small>When your series are due next.</small></a>
        <a class="made-card" href="#/top"><b>top charts</b><small>What readers rate highest.</small></a>
      </div></section>`;
  } else {
    head = `<section class="hero">
      <div class="hero-copy"><h1>every chapter you've read, on one shelf.</h1>
        <p>Log every chapter, rate what you finish, and get a profile that shows the rest of us what you're into. Manga, manhwa and manhua, all in one list.</p>
        <div class="actions"><button class="btn primary" data-act="open-auth">Create your list</button><a class="btn" href="#/top">See the top charts</a></div>
        <p class="hint" id="readers" hidden></p></div>
      <div class="hero-panels" id="collage" aria-hidden="true">${Array.from({ length: 6 }, () => '<div class="skel"></div>').join('')}</div>
    </section>`;
  }
  app.innerHTML = `${head}
    ${continueSection()}
    <section class="section" id="recs-sec" hidden><div class="section-head"><h2>Recommended for you</h2></div><p class="hint" id="recs-why" style="margin:-6px 0 12px"></p><div class="rail" id="recs"></div></section>
    ${rail('r-manga', 'Trending manga', '#/top?cat=manga&by=TRENDING_DESC')}
    ${rail('r-manhwa', 'Trending manhwa', '#/top?cat=manhwa&by=TRENDING_DESC')}
    ${rail('r-manhua', 'Popular manhua', '#/top?cat=manhua&by=POPULARITY_DESC')}
    <section class="section" id="people-sec" hidden><div class="section-head"><h2 class="two">${S.profile ? '<small>readers with</small>similar shelves' : '<small>just joined</small>new members'}</h2><a href="#/people">Find people</a></div><div class="taste-row" id="people"></div></section>`;

  if (!S.profile) {
    A.browse({ sort: 'TRENDING_DESC', perPage: 6 }).then((r) => {
      if (tok !== S.token) return;
      r.media.forEach((m) => CARDS.set(m.id, m));
      $('#collage').innerHTML = r.media.slice(0, 6).map((m) => `<a class="panel-img" tabindex="-1" href="#/media/${m.id}"><img src="${esc(m.coverImage?.large)}" alt=""></a>`).join('');
    }).catch(() => { if (tok === S.token) $('#collage')?.remove(); });
    if (D.configured) D.countUsers().then((n) => { if (tok === S.token && n > 0) { const el = $('#readers'); el.hidden = false; el.textContent = `${n.toLocaleString()} ${n === 1 ? 'reader keeps' : 'readers keep'} a list here.`; } }).catch(() => {});
  }

  const fill = (id, p) => p.then((r) => {
    if (tok !== S.token) return;
    $('#' + id).innerHTML = r.media.map(card).join('');
  }).catch((e) => { if (tok === S.token) $('#' + id).innerHTML = `<p class="hint">${esc(e.message)}</p>`; });

  if (S.profile) { fillUnread(tok); fillRecs(tok); }
  const lists = {
    manga: A.browse({ type: 'manga', sort: 'TRENDING_DESC', perPage: 14 }),
    manhwa: A.browse({ type: 'manhwa', sort: 'TRENDING_DESC', perPage: 14 }),
    manhua: A.browse({ type: 'manhua', sort: 'POPULARITY_DESC', perPage: 14 }),
  };
  Object.entries(lists).forEach(([k, p]) => fill('r-' + k, p));
  if (S.profile) mountSpot(tok, lists);

  D.recentUsers(8).then(async (users) => {
    const others = users.filter((u) => u.username && u.uid !== S.user?.uid).slice(0, 4);
    if (tok !== S.token || !others.length) return;
    const cards = await Promise.all(others.map(async (u) => {
      const list = S.profile ? await D.getList(u.uid).catch(() => []) : [];
      return { u, list, m: S.profile ? I.tasteMatch([...S.list.values()], list) : null };
    }));
    if (tok !== S.token) return;
    cards.sort((a, b) => (b.m?.match ?? -1) - (a.m?.match ?? -1));
    $('#people-sec').hidden = false;
    $('#people').innerHTML = cards.map(({ u, list, m }, i) => `
      <a class="taste-card t${i % 4}" href="#/u/${esc(u.username)}">
        <div class="who">${avatarEl(u, 'm')}<div><b>${esc(u.displayName)}</b><small>@${esc(u.username)}</small></div></div>
        ${m ? `<p>${m.match}% taste match</p>` : ''}
        <div class="peek">${[...list].sort(byScore).slice(0, 4).map((e) => `<span>${coverImg(e)}</span>`).join('')}</div>
      </a>`).join('');
  }).catch(() => {});
}

/* The spotlight at the top of the home page: one well-rated series you don't have yet, per format. */
function mountSpot(tok, lists) {
  let cat = 'all';
  const draw = async () => {
    const want = cat;
    const sets = await Promise.all((cat === 'all' ? Object.values(lists) : [lists[cat]]).map((p) => p.then((r) => r.media).catch(() => [])));
    if (tok !== S.token || want !== cat) return;
    const pool = sets.flat().filter((m) => !S.list.has(m.id)).sort((a, b) => (b.averageScore || 0) - (a.averageScore || 0));
    const m = pool[0];
    if (!m) { $('#spot-body').innerHTML = '<p class="hint">You already have everything trending here.</p>'; return; }
    CARDS.set(m.id, m);
    $('#spot-bg').style.backgroundImage = m.coverImage?.large ? `url("${String(m.coverImage.large).replace(/["\\\n]/g, '')}")` : '';
    $('#spot-body').innerHTML = `<div class="card spot-card" data-id="${m.id}"><a class="card-link" href="#/media/${m.id}"><div class="cover"><img src="${esc(m.coverImage?.large)}" alt=""></div></a><button type="button" class="qa-btn" data-act="quick-add" data-id="${m.id}" aria-label="Add ${esc(A.title(m))} to my list">+</button></div>
      <div class="spot-text"><h2>next on your shelf?</h2><a href="#/media/${m.id}"><b>${esc(A.title(m))}</b></a><span>${A.typeLabel(m)}${m.averageScore ? `, ${fmtScore(m.averageScore)} average` : ''}</span></div>`;
  };
  $('#spot-cats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    cat = b.dataset.cat;
    document.querySelectorAll('#spot-cats button').forEach((x) => x.classList.toggle('on', x === b));
    draw();
  });
  draw();
}

/** "N new" badges on ongoing series: compares your progress with the latest chapter found by the lookup function. */
async function fillUnread(tok) {
  const ongoing = [...S.list.values()].filter((e) => e.status === 'reading' && !e.chaptersFinal).slice(0, 8);
  for (const e of ongoing) {
    if (tok !== S.token) return;
    const latest = await CH.getChapterTotal(e.mediaId, e.lookup?.t?.length ? e.lookup.t : [e.title], { mal: e.lookup?.mal, year: e.lookup?.year, type: e.lookup?.type });
    const box = document.querySelector(`.unread[data-uid="${e.mediaId}"]`);
    if (box && latest && latest > (e.progress || 0)) box.innerHTML = `<span class="pill new">${latest - (e.progress || 0)} new</span><span class="hint"> latest ch. ${latest}</span>`;
  }
}

async function fillRecs(tok) {
  const seeds = I.recommendationSeeds([...S.list.values()]);
  if (!seeds.length) return;
  try {
    const medias = await Promise.all(seeds.map((id) => A.getMedia(id).catch(() => null)));
    const recs = I.mergeRecommendations(medias.map((m) => (m?.recommendations?.nodes || []).map((n) => n.mediaRecommendation).filter(Boolean)), new Set(S.list.keys()));
    if (tok !== S.token || !recs.length) return;
    $('#recs-sec').hidden = false;
    $('#recs-why').textContent = 'Because you rated ' + medias.filter(Boolean).slice(0, 3).map((m) => A.title(m)).join(', ') + ' highly.';
    $('#recs').innerHTML = recs.map(card2).join('');
  } catch { /* recommendations are optional */ }
}

/* ---------- People ---------- */
const searchSwitch = (active, q = '') => `<div class="seg" role="tablist" aria-label="What to search">
  <a role="tab" class="${active === 'series' ? 'on' : ''}" href="#/browse${q ? '?q=' + encodeURIComponent(q) : ''}">Series</a>
  <a role="tab" class="${active === 'people' ? 'on' : ''}" href="#/people${q ? '?q=' + encodeURIComponent(q) : ''}">People</a></div>`;

const personCard = (u) => `<a class="person glass big" href="#/u/${esc(u.username)}">${avatarEl(u, 'm')}
  <div><b>${esc(u.displayName)}${S.user?.uid === u.uid ? ' <span class="pill">you</span>' : ''}</b><small>@${esc(u.username)}${u.pronouns ? ' · ' + esc(u.pronouns) : ''}</small>
  ${u.bio ? `<p class="p-snip">${esc(u.bio)}</p>` : ''}</div></a>`;

async function viewPeople(tok, params) {
  const q0 = (params.get('q') || '').slice(0, 40);
  app.innerHTML = `${searchSwitch('people', q0)}
    <form class="filters glass" id="people-form" role="search">
      <div class="field" style="margin:0"><label>Find people</label><input type="search" name="q" value="${esc(q0)}" placeholder="Username or display name… (start with @ for username only)" autocomplete="off" maxlength="40"></div>
    </form>
    <h2 class="people-title" id="people-title"></h2>
    <div class="people" id="people-results"></div>`;
  if (!D.configured) { $('#people-results').innerHTML = '<div class="empty glass panel" style="grid-column:1/-1">Accounts are not configured yet, so people search is off.</div>'; return; }
  const box = $('#people-results'), title = $('#people-title'), input = $('#people-form [name=q]');
  let seq = 0, timer;
  const run = async () => {
    const q = input.value.trim(); const mine = ++seq;
    history.replaceState(null, '', '#/people' + (q ? '?q=' + encodeURIComponent(q) : ''));
    const bare = q.replace(/^@/, '');
    try {
      if (bare.length < 2) {
        title.textContent = 'New members';
        const list = (await D.recentUsers(24)).filter((u) => u.username);
        if (tok !== S.token || mine !== seq) return;
        box.innerHTML = list.length ? list.map(personCard).join('') : '<div class="empty glass panel" style="grid-column:1/-1">No members yet.</div>';
        return;
      }
      title.textContent = 'Searching…';
      const list = await D.searchUsers(q);
      if (tok !== S.token || mine !== seq) return;
      title.textContent = list.length ? `${list.length} ${list.length === 1 ? 'person' : 'people'}` : '';
      box.innerHTML = list.length ? list.map(personCard).join('') : `<div class="empty glass panel" style="grid-column:1/-1"><h3>No one found for "${esc(q)}"</h3><p class="hint">Try fewer letters. Search matches the start of a username or display name.</p></div>`;
    } catch (err) { if (tok === S.token && mine === seq) { title.textContent = ''; box.innerHTML = `<div class="empty glass panel" style="grid-column:1/-1">${esc(err.message)}</div>`; } }
  };
  $('#people-form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); run(); });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
  await run();
}

/* ---------- Browse ---------- */
async function viewBrowse(tok, params) {
  const q = params.get('q') || '', type = params.get('type') || 'all', genre = params.get('genre') || '';
  const sort = params.get('sort') || (q ? '' : 'TRENDING_DESC');
  app.innerHTML = `
    ${searchSwitch('series', q)}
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

const entryFromMedia = IM.entryFromMedia;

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
  const lookupOpts = { mal: m.idMal, year: m.startDate?.year, type: A.typeLabel(m).toLowerCase() };

  const cover = esc(m.coverImage?.extraLarge || m.coverImage?.large);
  const desc = A.cleanDescription(m.description);
  const score = m.averageScore ? Number(fmtScore(m.averageScore)) : 0;
  const facts = [
    [A.typeLabel(m).toLowerCase(), 'format'],
    m.status ? [m.status.replace(/_/g, ' ').toLowerCase(), 'status'] : null,
    m.startDate?.year ? [m.startDate.year, 'started'] : null,
    m.volumes ? [m.volumes, 'volumes'] : null,
    m.popularity ? [m.popularity.toLocaleString(), 'lists on AniList'] : null,
  ].filter(Boolean);

  app.innerHTML = `
    <section class="media-hero" style="--c:${color}">
      <div class="media-banner" style="background-image:url('${safeImg(m.bannerImage) ? esc(m.bannerImage) : cover}')"></div>
      <div class="media-body">
        <div class="book-side">
          <div class="book-stage" id="book-stage"><div class="book" id="book">
            <div class="face front"><img src="${cover}" alt="Cover of ${esc(A.title(m))}"></div>
            <div class="face back" aria-hidden="true"><p>${esc(desc.slice(0, 260) || 'No synopsis available.')}${desc.length > 260 ? '…' : ''}</p><b>${esc(A.title(m))}</b></div>
            <div class="face spine-face" aria-hidden="true"><span>${esc(A.title(m))}</span></div>
            <div class="face pages" aria-hidden="true"></div>
          </div></div>
          <button type="button" class="btn sm ghost" id="flip" aria-pressed="false">Turn it over</button>
        </div>
        <div class="media-info">
          <h1>${esc(A.title(m))}</h1>
          ${m.title.romaji && m.title.english && m.title.romaji !== m.title.english ? `<div class="romaji">${esc(m.title.romaji)}</div>` : ''}
          <div class="media-facts">
            ${score ? `<div class="ring" style="--p:${score * 10}"><svg viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="34"/><circle class="fill" cx="40" cy="40" r="34" pathLength="100"/></svg><b id="ring-n">${score.toFixed(1)}</b><small>average</small></div>` : ''}
            <dl>${facts.map(([v, l]) => `<div class="reveal"><dt>${l}</dt><dd>${esc(String(v))}</dd></div>`).join('')}
              ${m.chapters ? `<div class="reveal"><dt>chapters</dt><dd>${m.chapters}</dd></div>` : '<div id="ch-wrap" hidden><dt>chapters</dt><dd id="ch-pill"></dd></div>'}</dl>
          </div>
          <div class="genre-row">${(m.genres || []).map((g) => `<a class="chip" href="#/browse?genre=${encodeURIComponent(g)}">${esc(g)}</a>`).join('')}</div>
          ${S.user && S.profile ? `<div class="quick">${quickPanel(m, mine)}</div>` : ''}
          <div class="media-actions">
            <button class="btn ${mine ? '' : 'primary'}" id="edit-cta" data-act="edit-current">${mine ? 'Edit details' : '+ Add to my list'}</button>
            ${mine?.favorite ? '<span class="heart">♥ Favourite</span>' : ''}
          </div>
        </div>
      </div>
    </section>
    <div class="cols media-cols">
      ${mine ? progressPanel(mine) : ''}
      <section class="story reveal"><h2>the story</h2><p class="desc ${desc.length > 600 ? 'clamp' : ''}" id="desc">${esc(desc) || 'No synopsis available.'}</p>
        ${desc.length > 600 ? '<button type="button" class="btn sm" id="more-desc" aria-expanded="false">Read more</button>' : ''}
        ${staff ? `<p class="hint" style="margin-top:14px">${staff}</p>` : ''}
        ${tags.length ? `<div class="meta" style="margin-top:10px">${tags.map((t) => `<span class="pill">${esc(t.name)}</span>`).join('')}</div>` : ''}
      </section>
      ${chars.length ? `<section class="section"><div class="section-head"><h2>cast</h2></div><div class="cast">${chars.map((c) => `<div class="char"><img loading="lazy" src="${esc(c.image?.medium)}" alt=""><span>${esc(c.name.full)}</span></div>`).join('')}</div></section>` : ''}
      ${recs.length ? `<section class="section"><div class="section-head"><h2>if you liked this</h2></div><div class="rail">${recs.map(card2).join('')}</div></section>` : ''}
    </div>`;

  mountBook();
  if (score) FX.countUp($('#ring-n'), score, 1);
  $('#more-desc')?.addEventListener('click', (ev) => {
    const open = !$('#desc').classList.toggle('clamp');
    ev.target.textContent = open ? 'Show less' : 'Read more';
    ev.target.setAttribute('aria-expanded', String(open));
  });

  // Older entries (and imports) may lack genres / lookup info: fill them in quietly so stats and chapter lookups work.
  if (mine && S.user && (!Array.isArray(mine.genres) || !mine.lookup)) {
    const patch = { ...mine, genres: (m.genres || []).slice(0, 5), lookup: IM.lookupFor(m) };
    D.saveEntry(S.user.uid, patch).then(() => S.list.set(m.id, { ...patch, updatedAt: Date.now() })).catch(() => {});
  }
  // Ongoing series have no chapter total on AniList: fetch the latest chapter number from MangaDex / MangaUpdates.
  if (!m.chapters) {
    CH.getChapterTotal(m.id, [m.title.english, m.title.romaji, ...(m.synonyms || [])], lookupOpts).then((n) => {
      if (!n || tok !== S.token) return;
      m.mdChapters = n;
      const pill = $('#ch-pill');
      if (pill) { pill.textContent = n; $('#ch-wrap').hidden = false; }
    });
  }

}
const card2 = (m) => card({ ...m, startDate: null });

/** The series cover as a book you can tilt with the mouse, drag on a touch screen, and turn over. */
function mountBook() {
  const stage = $('#book-stage'), book = $('#book'), flip = $('#flip');
  if (!stage) return;
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    book.classList.add('held');
    book.style.setProperty('--by', `${(-24 + x * 60).toFixed(1)}deg`);
    book.style.setProperty('--bx', `${(-y * 18).toFixed(1)}deg`);
  });
  const rest = () => { book.classList.remove('held'); book.style.removeProperty('--by'); book.style.removeProperty('--bx'); };
  stage.addEventListener('pointerleave', rest);
  stage.addEventListener('pointercancel', rest);
  const turn = () => flip.setAttribute('aria-pressed', String(book.classList.toggle('flipped')));
  stage.addEventListener('click', turn);
  flip.addEventListener('click', turn);
}

/* ---------- Entry editor ---------- */
function parseTags(text) {
  return [...new Set(String(text).split(',').map((t) => t.replace(/[\u0000-\u001f<>"'&]/g, '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 20)).filter(Boolean))].slice(0, 5);
}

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
          <span id="log-today-lbl">Add to my reading calendar</span>
        </label>
        <div class="log-day"><label for="log-day-input">Day</label><input type="date" id="log-day-input" name="logDate" value="${T.dateKey()}" min="${T.dateKey(T.addDays(new Date(), -730))}" max="${T.dateKey()}"></div>
        <span class="hint" id="log-today-hint"></span>
      </div>
      <div class="field"><label>Your rating</label>
        <div class="range-row"><input type="range" name="score" min="0" max="10" step="1" value="${e.score}"><output>${e.score ? e.score + ' / 10' : 'Unrated'}</output></div>
      </div>
      <div class="row">
        <div class="field"><label>Tags <span class="hint">(up to 5, comma separated)</span></label><input name="tags" maxlength="90" placeholder="comfort read, art, reread" value="${esc((e.tags || []).join(', '))}"></div>
        <div class="field"><label>Times reread</label><input type="number" name="rereads" min="0" max="99" step="1" value="${Math.max(0, Math.floor(+e.rereads || 0))}"></div>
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
        logLbl.textContent = `Add +${delta} ${delta === 1 ? 'chapter' : 'chapters'} to my reading calendar`;
        const autoCheck = existing ? delta <= 50 : delta <= 25;
        if (!logTouched) form.logToday.checked = autoCheck;
        logHint.textContent = !autoCheck ? 'Unchecked for large catch-ups. Tick it and pick the day if you really read these then.' : '';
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
      CH.getChapterTotal(base.mediaId, base.lookup?.t?.length ? base.lookup.t : [base.title], { mal: base.lookup?.mal, year: base.lookup?.year, type: base.lookup?.type }).then((n) => {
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
      const logOn = delta > 0 && form.logToday.checked;
      const when = logOn ? form.logDate.value : T.dateKey();
      if (logOn && (!T.isKey(when) || when > T.dateKey())) { $('#entry-err', m).textContent = 'Pick a day that is not in the future.'; btn.disabled = false; return; }
      const entry = {
        ...(existing || {}),
        mediaId: base.mediaId, title: base.title, cover: base.cover || '', type: base.type || '', chapters: base.chapters || 0, chaptersFinal: !!base.chaptersFinal,
        status: form.status.value, score: +form.score.value, progress: nextProgress,
        favorite: form.favorite.checked, review: form.review.value.trim(),
        tags: parseTags(form.tags.value),
        ...(base.genres ? { genres: base.genres } : {}), ...(base.lookup ? { lookup: base.lookup } : {}),
      };
      const rr = Math.min(99, Math.max(0, Math.floor(+form.rereads.value || 0)));
      if (rr) entry.rereads = rr; else delete entry.rereads;
      if (!entry.tags.length) delete entry.tags;
      if (logOn) {
        const r = T.applyLog({ ...entry, progress: oldProgress }, delta, when, UNKNOWN_MAX).entry;
        entry.days = T.pruneDays(r.days);
        if (!entry.lastReadAt || when > entry.lastReadAt) entry.lastReadAt = when;
      }
      if (nextProgress > 0 && !entry.startedAt) entry.startedAt = when;
      if (entry.startedAt && when < entry.startedAt && logOn) entry.startedAt = when;
      if (entry.status === 'completed') { if (!entry.finishedAt) entry.finishedAt = when; } else delete entry.finishedAt;
      if (!entry.days) delete entry.days;
      try {
        await D.saveEntry(S.user.uid, entry);
        S.list.set(entry.mediaId, { ...entry, updatedAt: Date.now() });
        if (logOn) await recordReading(delta, when);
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

/* ---------- Taste, match, genre backfill ---------- */
function matchPanel(theirs) {
  if (!S.user || !S.profile || !S.list.size) return '';
  const r = I.tasteMatch([...S.list.values()], theirs);
  if (!r) return '';
  const li = (x) => `<li><a href="#/media/${x.mediaId}">${esc(x.title)}</a> <span>you ${x.mine} · them ${x.theirs}</span></li>`;
  return `<section class="panel glass match"><div class="match-top"><div class="match-pct">${r.match}<small>%</small></div>
    <div><h3 style="margin:0">Taste match</h3><p class="hint" style="margin:2px 0 0">${r.common} series in common${r.avgDiff != null ? ` · your ratings differ by ${r.avgDiff.toFixed(1)} on average` : ''}</p></div></div>
    <div class="taste-cols">${r.agree.length ? `<div><h4>You both loved</h4><ul class="match-list">${r.agree.map(li).join('')}</ul></div>` : ''}${r.differ.length ? `<div><h4>You disagree on</h4><ul class="match-list">${r.differ.map(li).join('')}</ul></div>` : ''}</div></section>`;
}

/** Entries saved before genres were tracked get them filled in, a few per visit, then the page refreshes once. */
async function backfillGenres(list, tok) {
  let n = 0;
  for (const e of list) {
    if (tok !== S.token || !S.user) return;
    try {
      const m = await A.getMedia(e.mediaId);
      if (!m) continue;
      const patch = { ...e, genres: (m.genres || []).slice(0, 5), lookup: e.lookup || IM.lookupFor(m) };
      await D.saveEntry(S.user.uid, patch);
      S.list.set(e.mediaId, { ...patch, updatedAt: Date.now() });
      n++;
    } catch { break; }
  }
  if (n && tok === S.token) route();
}

/* ---------- Import ---------- */
function openImportModal() {
  if (!S.user || !S.profile) return openAuth();
  openModal(`
    <h2>Import your list</h2>
    <p class="sub">Bring your existing list over. Series you already have here are left alone, and adult titles are skipped.</p>
    <form id="imp-ani" class="imp-box">
      <h4>From AniList</h4>
      <div class="field"><label>AniList username <span class="hint">(your list must be public)</span></label><input name="u" maxlength="30" placeholder="e.g. komali" autocomplete="off" required></div>
      <button class="btn primary sm" type="submit">Import from AniList</button>
    </form>
    <form id="imp-mal" class="imp-box">
      <h4>From MyAnimeList</h4>
      <div class="field"><label>Export file <span class="hint">(.xml or .xml.gz, manga list)</span></label><input type="file" name="f" accept=".xml,.gz,.xml.gz,text/xml,application/gzip" required></div>
      <p class="hint" style="margin:0 0 10px">On MyAnimeList: Profile &rarr; Export My List &rarr; choose Manga, download the file, then pick it here.</p>
      <button class="btn primary sm" type="submit">Import from file</button>
    </form>
    <div id="imp-status" class="imp-status" hidden><div class="bar-progress wide"><i id="imp-bar" style="width:0"></i></div><p class="hint" id="imp-msg" style="margin:8px 0 0"></p></div>
    <div class="foot-actions"><button type="button" class="btn ghost" data-act="close-modal">Close</button></div>`, (m) => {
    const status = $('#imp-status', m), bar = $('#imp-bar', m), msg = $('#imp-msg', m);
    const show = (text, pctDone) => { status.hidden = false; msg.textContent = text; if (pctDone != null) bar.style.width = pctDone + '%'; };
    const lock = (on) => m.querySelectorAll('button,input').forEach((x) => { if (!x.matches('[data-act=close-modal]')) x.disabled = on; });
    const finish = async (rows, notes) => {
      if (!rows.length) return show('Nothing to import. ' + notes, 100);
      const capped = rows.slice(0, IM.IMPORT_MAX);
      const entries = capped.map((r) => IM.buildImportEntry(r.media, r.src));
      const res = await IM.saveAll(entries, async (e) => { await D.saveEntry(S.user.uid, e); S.list.set(e.mediaId, { ...e, updatedAt: Date.now() }); }, new Set(S.list.keys()),
        (d, t) => show(`Saving ${d} of ${t}…`, 40 + (d / Math.max(1, t)) * 60));
      show(`Done: ${res.added} added, ${res.skipped} already on your list${res.failed ? `, ${res.failed} failed` : ''}${rows.length > capped.length ? `, ${rows.length - capped.length} over the ${IM.IMPORT_MAX} limit` : ''}. ${notes}`, 100);
      toast(`Imported ${res.added} series`);
      if (res.added) setTimeout(route, 400);
    };
    $('#imp-ani', m).addEventListener('submit', async (ev) => {
      ev.preventDefault(); lock(true); show('Reading your AniList…', 10);
      try {
        const { rows, adult } = await IM.fetchAniListList(ev.target.u.value);
        await finish(rows, adult ? `${adult} adult ${adult === 1 ? 'title was' : 'titles were'} skipped.` : '');
      } catch (err) { show(err.message, 0); }
      lock(false);
    });
    $('#imp-mal', m).addEventListener('submit', async (ev) => {
      ev.preventDefault(); lock(true); show('Reading the file…', 5);
      try {
        const parsed = IM.parseMalXml(await IM.readExportFile(ev.target.f.files[0]));
        if (!parsed.length) throw new Error('No manga found in that file.');
        const uniq = [...new Set(parsed.map((r) => r.malId))];
        const map = await IM.mapMalIds(uniq, (d, t) => show(`Matching titles ${d} of ${t}…`, 5 + (d / t) * 35));
        const seen = new Set();
        const rows = parsed.filter((r) => map.has(r.malId) && !seen.has(r.malId) && seen.add(r.malId) && !map.get(r.malId).isAdult).map((r) => ({ media: map.get(r.malId), src: r.src }));
        const missed = uniq.length - rows.length;
        await finish(rows, missed > 0 ? `${missed} could not be matched or were adult titles.` : '');
      } catch (err) { show(err.message, 0); }
      lock(false);
    });
  });
}

/* ---------- Year in review ---------- */
async function viewYear(tok, username, yearStr) {
  const nowY = new Date().getFullYear();
  const year = Math.min(nowY, Math.max(2000, Math.floor(+yearStr) || nowY));
  app.innerHTML = '<div class="skeleton" style="height:320px;border-radius:24px"></div>';
  const p = await D.getProfileByUsername(username);
  if (tok !== S.token) return;
  if (!p) { app.innerHTML = '<div class="empty"><h2>No such reader</h2><p><a class="btn" href="#/">Go home</a></p></div>'; return; }
  const isMe = S.user?.uid === p.uid;
  const entries = isMe && S.list.size ? [...S.list.values()] : await D.getList(p.uid);
  if (tok !== S.token) return;
  const r = I.yearInReview(p.activity || {}, entries, year);
  document.title = `${p.displayName}'s ${year} in review · KOMA`;
  const years = [...new Set([nowY, ...T.activityYears(p.activity || {})])].sort((a, b) => b - a);
  const nm = (n) => Number(n).toLocaleString();
  const mmax = Math.max(1, ...r.months);
  const cover = (x, cls = '') => `<a class="yr-cover ${cls}" href="#/media/${x.mediaId}"><img loading="lazy" src="${esc(safeImg(x.cover))}" alt=""><span>${esc(x.title)}</span></a>`;
  const empty = !r.total && !r.finished.length;
  app.innerHTML = `
    <div class="yr-top"><a class="back" href="#/u/${esc(p.username)}">← ${esc(p.displayName)}</a>
      <div class="chips">${years.map((y) => `<a class="chip sm ${y === year ? 'on' : ''}" href="#/year/${esc(p.username)}/${y}">${y}</a>`).join('')}</div>
      <button class="btn sm" data-act="copy-link">Share</button></div>
    <section class="yr-hero glass">
      <p class="yr-kicker">${esc(p.displayName)} · ${year} in review</p>
      ${empty ? `<h1>Nothing logged in ${year}</h1><p class="hint">Chapters logged in the tracker show up here.${isMe ? ' Use + Log reading or +1 ch on a series to start.' : ''}</p>` : `
      <h1><b>${nm(r.total)}</b> ${r.total === 1 ? 'chapter' : 'chapters'}</h1>
      <p class="yr-sub">across <b>${r.activeDays}</b> ${r.activeDays === 1 ? 'day' : 'days'} of reading${r.perWeek ? ` · about <b>${r.perWeek}</b> a week` : ''}</p>`}
    </section>
    ${empty ? '' : `
    <div class="yr-stats">
      <div class="tr-tile"><b>🔥 ${r.longest}d</b><span>Longest streak</span></div>
      <div class="tr-tile"><b>${r.best.count}</b><span>Best day${r.best.key ? ' · ' + esc(T.prettyDate(r.best.key, { month: 'short', day: 'numeric' })) : ''}</span></div>
      <div class="tr-tile"><b>${r.seriesCount}</b><span>Series read</span></div>
      <div class="tr-tile"><b>${r.finished.length}</b><span>Finished</span></div>
      <div class="tr-tile"><b>${r.started}</b><span>Started</span></div>
      <div class="tr-tile"><b>${r.avgFinishedScore ? r.avgFinishedScore.toFixed(1) : '–'}</b><span>Avg score of finished</span></div>
    </div>
    <section class="panel glass"><h3>Month by month</h3>
      <div class="yr-months" role="img" aria-label="Chapters read per month">${r.months.map((n, i) => `<div class="yr-m ${i === r.peakMonth ? 'peak' : ''}" title="${esc(T.MONTHS[i])}: ${n}"><em>${n || ''}</em><span class="tr-bar"><i style="height:${n ? Math.max(6, (n / mmax) * 100) : 0}%"></i></span><span>${T.MONTHS[i][0]}</span></div>`).join('')}</div>
      <p class="hint" style="margin:12px 0 0">${r.peakMonth >= 0 ? `Your biggest month was <b>${new Date(year, r.peakMonth, 1).toLocaleDateString(undefined, { month: 'long' })}</b>` : ''}${r.topWeekday ? ` · You read most on <b>${esc(r.topWeekday)}</b>` : ''}</p></section>
    ${r.topSeries.length ? `<section class="panel glass"><h3>Most read</h3><ol class="yr-top-list">${r.topSeries.map((x) => `<li>${cover(x)}<div><a href="#/media/${x.mediaId}"><b>${esc(x.title)}</b></a><small>${x.n} ${x.n === 1 ? 'chapter' : 'chapters'} this year</small></div></li>`).join('')}</ol></section>` : ''}
    ${r.finished.length ? `<section class="panel glass"><h3>Finished in ${year} <span class="hint">(${r.finished.length})</span></h3>
      <div class="yr-covers">${r.finished.slice(0, 24).map((x) => cover(x)).join('')}</div>
      ${r.bestRated.length ? `<p class="hint" style="margin:12px 0 0">Highest rated: ${r.bestRated.map((x) => `<a href="#/media/${x.mediaId}"><b>${esc(x.title)}</b></a> (${x.score}/10)`).join(' · ')}</p>` : ''}</section>` : ''}
    ${r.genres.length ? `<section class="panel glass taste"><h3>Genres you read</h3><div class="taste-cols"><div>${(() => { const gm = Math.max(1, ...r.genres.map((g) => g.n)); return r.genres.map((g) => `<div class="tbar"><span>${esc(g.name)}</span><span class="bar-progress wide"><i style="width:${(g.n / gm) * 100}%"></i></span><b>${g.n}</b></div>`).join(''); })()}</div>
      <div>${r.formats.map((t) => `<div class="tbar"><span>${esc(t.name)}</span><span class="bar-progress wide"><i style="width:${(t.n / Math.max(1, r.formats[0].n)) * 100}%"></i></span><b>${t.n}</b></div>`).join('')}</div></div></section>` : ''}
    <p class="hint" style="text-align:center">Based on chapters logged in the KOMA tracker.</p>`}`;
}

/* ---------- Release calendar ---------- */
async function viewCalendar(tok, params) {
  if (!D.configured || !S.user || !S.profile) {
    app.innerHTML = '<div class="empty glass panel"><h2>Release calendar</h2><p>Log in to see when the series you follow are likely to update.</p><button class="btn primary" data-act="open-auth">Log in or sign up</button></div>';
    return;
  }
  const off = Math.min(3, Math.max(0, Math.floor(+params.get('w')) || 0));
  const today = T.startOfDay();
  const wk = T.addDays(T.startOfWeek(today), off * 7);
  const days = Array.from({ length: 7 }, (_, i) => T.addDays(wk, i));
  const all = [...S.list.values()].filter((e) => (e.status === 'reading' || e.status === 'planning') && !e.chaptersFinal);
  const list = all.sort((a, b) => (a.status === 'reading' ? 0 : 1) - (b.status === 'reading' ? 0 : 1) || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 30);
  const model = new Map();
  const chip = (x) => `<a class="cal-chip ${x.est?.status === 'due' ? 'due' : ''}" href="#/media/${x.e.mediaId}"><b>${esc(x.e.title)}</b><small>Ch. ${x.info.n + 1}${x.est?.status === 'due' ? ' · due' : ''}</small></a>`;
  const ago = (key) => { const d = Math.round((today - T.parseKey(key)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };

  const draw = (loading) => {
    const items = [...model.values()];
    const on = (d) => items.filter((x) => x.est && x.est.key === T.dateKey(d));
    const waiting = items.filter((x) => x.info && x.info.n > (x.e.progress || 0)).sort((a, b) => (b.info.n - b.e.progress) - (a.info.n - a.e.progress));
    const recent = items.filter((x) => x.info?.lastAt && (today - T.parseKey(x.info.lastAt)) / 864e5 <= 7).sort((a, b) => b.info.lastAt.localeCompare(a.info.lastAt));
    const nodata = items.filter((x) => !x.info || !x.est || x.est.status === 'quiet');
    app.innerHTML = `
      <div class="cal-head"><div><h1 style="margin:0 0 4px;font-size:26px">Release calendar</h1>
        <p class="hint" style="margin:0">Estimated from how often each series has been updating. Series you've marked as reading or planning.</p></div>
        <div class="cal-nav"><a class="btn sm ${off === 0 ? 'disabled' : ''}" href="#/calendar?w=${Math.max(0, off - 1)}">← Earlier</a><a class="btn sm ${off === 3 ? 'disabled' : ''}" href="#/calendar?w=${Math.min(3, off + 1)}">Later →</a></div></div>
      ${loading ? '<div class="cal-loading hint">Checking release data… <span class="bar-progress wide"><i style="width:' + Math.round((model.size / Math.max(1, list.length)) * 100) + '%"></i></span></div>' : ''}
      ${!list.length ? '<div class="empty glass panel" style="margin-top:16px"><p>No ongoing series on your list yet. Add series you are reading or planning to read, and they show up here.</p></div>' : `
      <div class="cal-grid">${days.map((d) => { const its = on(d); const isT = T.dateKey(d) === T.dateKey(today);
        return `<div class="cal-day ${isT ? 'today' : ''}"><div class="cal-date"><span>${d.toLocaleDateString(undefined, { weekday: 'short' })}</span><b>${d.getDate()}</b></div><div class="cal-items">${its.length ? its.map(chip).join('') : '<span class="cal-none">–</span>'}</div></div>`; }).join('')}</div>
      ${waiting.length ? `<section class="panel glass"><h3>Waiting for you</h3><ul class="cal-list">${waiting.map((x) => `<li><a href="#/media/${x.e.mediaId}"><b>${esc(x.e.title)}</b></a><span><span class="pill new">${x.info.n - (x.e.progress || 0)} new</span> latest ch. ${x.info.n}${x.info.lastAt ? ' · ' + esc(ago(x.info.lastAt)) : ''}</span></li>`).join('')}</ul></section>` : ''}
      ${recent.length ? `<section class="panel glass"><h3>Updated in the last 7 days</h3><ul class="cal-list">${recent.map((x) => `<li><a href="#/media/${x.e.mediaId}"><b>${esc(x.e.title)}</b></a><span>ch. ${x.info.n} · ${esc(ago(x.info.lastAt))}</span></li>`).join('')}</ul></section>` : ''}
      ${nodata.length && !loading ? `<section class="panel glass"><h3>No schedule</h3><ul class="cal-list">${nodata.map((x) => `<li><a href="#/media/${x.e.mediaId}"><b>${esc(x.e.title)}</b></a><span class="hint">${!x.info ? 'No release data found' : x.est?.status === 'quiet' ? 'Quiet since ' + esc(T.prettyDate(x.info.lastAt)) + ', maybe on break' : 'Not enough releases to estimate'}</span></li>`).join('')}</ul></section>` : ''}
      ${all.length > list.length ? `<p class="hint">Showing the first ${list.length} of ${all.length} ongoing series.</p>` : ''}`}`;
  };

  draw(list.length > 0);
  for (const e of list) {
    if (tok !== S.token) return;
    let info = null;
    try { info = await CH.getChapterInfo(e.mediaId, e.lookup?.t?.length ? e.lookup.t : [e.title], { mal: e.lookup?.mal, year: e.lookup?.year, type: e.lookup?.type }); } catch { /* shown as no data */ }
    if (tok !== S.token) return;
    model.set(e.mediaId, { e, info, est: info ? I.estimateNextRelease(info.lastAt, info.everyDays) : null });
    draw(model.size < list.length);
  }
}

/* ---------- Delete account ---------- */
function openDeleteModal() {
  if (!S.user || !S.profile) return;
  openModal(`
    <h2>Delete your account</h2>
    <p class="sub">This permanently deletes your profile, your whole list, reviews and reading history, and frees your username. It cannot be undone. Consider exporting your list first (List tab, Export).</p>
    <form id="del-form">
      <div class="field"><label>Type your username <b>${esc(S.profile.username)}</b> to confirm</label><input name="c" autocomplete="off" required></div>
      <div class="err" id="del-err"></div>
      <div class="foot-actions"><button type="button" class="btn ghost" data-act="close-modal">Keep my account</button><button class="btn danger" type="submit">Delete forever</button></div>
    </form>`, (m) => {
    $('#del-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('[type=submit]'), err = $('#del-err', m);
      if (ev.target.c.value.trim().toLowerCase() !== S.profile.username) { err.textContent = 'That does not match your username.'; return; }
      btn.disabled = true; err.textContent = '';
      try {
        await D.deleteAccount(S.user.uid, S.profile.username);
        closeModal(); S.list.clear(); S.profile = null; S.user = null; location.hash = '#/'; toast('Your account was deleted.');
      } catch (e) {
        err.textContent = e.code === 'permission-denied' ? 'The server refused the deletion. The site owner needs to allow account deletion in the database rules.' : e.message;
        btn.disabled = false;
      }
    });
  });
}

/* ---------- Cookie and storage notice ---------- */
function showStorageNotice() {
  try { if (localStorage.getItem('koma_notice_v1')) return; } catch { return; }
  const el = document.createElement('div');
  el.className = 'cookie-note glass'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Cookies and storage');
  el.innerHTML = `<p>KOMA only stores what it needs to run: your login and a few settings in your browser. No ads, no tracking. <a href="cookies.html">Details</a></p><button class="btn primary sm" type="button">Got it</button>`;
  el.querySelector('button').addEventListener('click', () => { try { localStorage.setItem('koma_notice_v1', '1'); } catch { /* ignore */ } el.remove(); });
  document.body.append(el);
}

/* ---------- Profile ---------- */
const TYPE_KEYS = { manga: 'Manga', manhwa: 'Manhwa', manhua: 'Manhua' };
const typeKey = (e) => (e.type === 'Manhwa' ? 'manhwa' : e.type === 'Manhua' ? 'manhua' : 'manga');
const coverImg = (e) => (safeImg(e.cover) ? `<img loading="lazy" src="${esc(safeImg(e.cover))}" alt="${esc(e.title)}">` : `<span class="noimg">${esc(e.title)}</span>`);
const scoreBadge = (e) => (e.score ? `<span class="score">${e.score}</span>` : '');
const tile = (e, cls = '') => `<a class="tile ${cls}" href="#/media/${e.mediaId}" title="${esc(e.title)}">${coverImg(e)}${scoreBadge(e)}</a>`;
const byScore = (a, b) => (b.score || 0) - (a.score || 0) || (b.updatedAt || 0) - (a.updatedAt || 0);

/* ---------- Profile shelves (the owner can choose what each one shows) ---------- */
const SHELF_MAX = { favourites: 5, type: 4, next: 4 };
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/></svg>';

function shelfDefs(entries) {
  const favs = entries.filter((e) => e.favorite).sort(byScore);
  const top = [...favs, ...entries.filter((e) => !e.favorite && e.score > 0).sort(byScore)];
  const ofType = (k) => entries.filter((e) => typeKey(e) === k).sort(byScore);
  return [
    { key: 'favourites', label: 'favourites', pool: entries, auto: top, max: SHELF_MAX.favourites },
    ...Object.entries(TYPE_KEYS).map(([k, label]) => ({ key: k, label: label.toLowerCase(), pool: ofType(k), auto: ofType(k), max: SHELF_MAX.type })),
    { key: 'next', label: 'up next', pool: entries, auto: entries.filter((e) => e.status === 'planning'), max: SHELF_MAX.next },
  ];
}

function shelfItems(def, choice) {
  const byId = new Map(def.pool.map((e) => [e.mediaId, e]));
  const picked = (choice?.ids || []).map((id) => byId.get(id)).filter(Boolean);
  return (picked.length ? picked : def.auto).slice(0, def.max);
}

function shelfHtml(p, def, editing) {
  const choice = p.shelves?.[def.key];
  const items = shelfItems(def, choice);
  if (!def.pool.length || (!editing && (choice?.hide || !items.length))) return '';
  const quote = def.key === 'favourites' && items[0]?.review ? items[0].review.split('\n')[0].slice(0, 90) : '';
  const covers = !items.length ? '<p class="hint">Nothing here yet. Use the pencil to add something.</p>'
    : def.key === 'favourites'
      ? `<div class="mosaic n${items.length}">${items.map((e, i) => `<a class="tile ${i ? '' : 'big'}" href="#/media/${e.mediaId}" title="${esc(e.title)}">${coverImg(e)}${!i && quote ? `<q>${esc(quote)}</q>` : scoreBadge(e)}</a>`).join('')}</div>`
      : `<div class="tiles">${items.map((e) => tile(e)).join('')}</div>`;
  const name = TYPE_KEYS[def.key]
    ? `<a class="cap more" href="#/u/${esc(p.username)}?tab=list&type=${def.key}">${def.label} <span>${def.pool.length}</span> <i>›</i></a>`
    : `<h2 class="cap">${def.label}</h2>`;
  return `<div class="shelf ${choice?.hide ? 'is-hidden' : ''}" data-shelf="${def.key}">${covers}
    <div class="shelf-head">${name}${editing ? `<button type="button" class="pencil" data-shelf-edit="${def.key}" aria-label="Choose what ${def.label} shows">${PENCIL}</button>` : ''}${choice?.hide ? '<span class="hint">hidden from visitors</span>' : ''}</div></div>`;
}

/* The whole library seen from the side: one spine per series, thicker the more you've read. */
function spineWall(p, entries, editing) {
  const hidden = !!p.shelves?.spines?.hide;
  if (hidden && !editing) return '';
  const spines = entries.map((e) => {
    const read = Math.min(e.progress || 0, e.chapters > 0 ? e.chapters : UNKNOWN_MAX);
    const width = Math.round(Math.min(48, 22 + Math.sqrt(read) * 1.6));
    const art = safeImg(e.cover).replace(/["'()\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
    return `<a class="spine ${typeKey(e)} ${e.status}" href="#/media/${e.mediaId}" style="--w:${width}px${art ? `;--art:url('${esc(art)}')` : ''}" data-line="${esc(e.title)}, ${read} ${read === 1 ? 'chapter' : 'chapters'} read${e.score ? `, rated ${e.score}` : ''}"><span>${esc(e.title)}</span></a>`;
  }).join('');
  return `<div class="spines ${hidden ? 'is-hidden' : ''}">
      <div class="spine-row">${spines}</div>
      <div class="shelf-head"><h2 class="cap">spine wall</h2>${editing ? `<button type="button" class="btn sm" id="spine-toggle">${hidden ? 'Show on profile' : 'Hide from profile'}</button>` : ''}<p class="spine-line" aria-live="polite">thicker spine, more chapters read</p></div>
    </div>`;
}

function profileCard(p, entries, isMe) {
  const now = entries.filter((e) => e.status === 'reading').sort((a, b) => (b.lastReadAt || '').localeCompare(a.lastReadAt || '') || (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  const banner = safeImg(p.banner);
  const editing = isMe && S.editShelves;
  const defs = shelfDefs(entries);
  const html = (keys) => defs.filter((d) => keys.includes(d.key)).map((d) => shelfHtml(p, d, editing)).join('');
  const main = html(['favourites', 'next']), side = html(Object.keys(TYPE_KEYS));
  return `<div class="pass-actions">
      ${isMe ? (editing ? '<button type="button" class="btn" data-act="edit-profile">Edit profile</button><button type="button" class="btn white" id="shelf-done">Done</button>' : '<button type="button" class="btn" id="shelf-start">Edit</button>') : ''}
      ${editing ? '' : `<button type="button" class="btn white" data-act="copy-link">Share</button>${isMe ? '<button type="button" class="btn ghost" data-act="logout">Log out</button>' : ''}`}
    </div>
    <section class="pass">
      ${banner ? `<div class="pass-banner" style="background-image:url('${esc(banner)}')"></div>` : ''}
      <div class="pass-id">
        ${avatarEl(p, '', 'pass-avatar')}
        <div><h1 class="p-name">${esc(p.displayName)}</h1>
          <div class="p-handle">@${esc(p.username)}${p.pronouns ? `<span>${esc(p.pronouns)}</span>` : ''}</div>
          ${now ? `<a class="now" href="#/media/${now.mediaId}">now reading: <b>${esc(now.title)}</b></a>` : ''}</div>
      </div>
      ${p.bio ? `<p class="p-bio">${esc(p.bio)}</p>` : ''}
      <div class="p-meta">${p.createdAt ? `<span>Joined ${esc(joinedOn(p.createdAt))}</span>` : ''}<span>${entries.length} series</span></div>
      ${entries.length ? `${spineWall(p, entries, editing)}<div class="pass-cols"><div class="pass-main">${main}</div><div class="pass-inset">${side}</div></div>`
        : `<p class="pass-empty">${isMe ? 'Your shelves are empty. <a href="#/browse">Find something to read</a>' : 'Nothing on the shelves yet.'}</p>`}
    </section>`;
}

function openShelfModal(p, entries, key, done) {
  const def = shelfDefs(entries).find((d) => d.key === key);
  if (!def) return;
  const choice = p.shelves?.[key] || {};
  let ids = shelfItems(def, choice).map((e) => e.mediaId).slice(0, def.max);
  let auto = !(choice.ids || []).length;
  openModal(`
    <h2>${def.label} shelf</h2><p class="sub">Tap covers in the order you want them shown, up to ${def.max}.</p>
    <label class="check"><input type="checkbox" id="shelf-show" ${choice.hide ? '' : 'checked'}> Show this shelf on my profile</label>
    <input type="search" class="sel" id="shelf-q" placeholder="Find a title" aria-label="Find a title" maxlength="60">
    <div class="picker" id="picker"></div>
    <div class="err" id="shelf-err"></div>
    <div class="foot-actions"><button type="button" class="btn ghost" id="shelf-auto">Choose automatically</button><button type="button" class="btn ghost" data-act="close-modal">Cancel</button><button type="button" class="btn primary" id="shelf-save">Save shelf</button></div>`, (m) => {
    const draw = () => {
      const q = $('#shelf-q', m).value.trim().toLowerCase();
      $('#picker', m).innerHTML = def.pool.filter((e) => !q || String(e.title).toLowerCase().includes(q)).map((e) => {
        const n = ids.indexOf(e.mediaId);
        return `<button type="button" class="pick ${n > -1 ? 'on' : ''}" data-id="${e.mediaId}" aria-pressed="${n > -1}" title="${esc(e.title)}">${coverImg(e)}${n > -1 ? `<b>${n + 1}</b>` : ''}</button>`;
      }).join('') || '<p class="hint">No titles match.</p>';
    };
    draw();
    $('#shelf-q', m).addEventListener('input', draw);
    $('#picker', m).addEventListener('click', (ev) => {
      const b = ev.target.closest('.pick'); if (!b) return;
      const id = Number(b.dataset.id);
      if (ids.includes(id)) ids = ids.filter((x) => x !== id);
      else if (ids.length < def.max) ids.push(id);
      else return void ($('#shelf-err', m).textContent = `A shelf holds ${def.max}. Remove one first.`);
      auto = false; $('#shelf-err', m).textContent = '';
      const top = $('#picker', m).scrollTop; draw(); $('#picker', m).scrollTop = top;
    });
    $('#shelf-auto', m).addEventListener('click', () => { auto = true; ids = def.auto.slice(0, def.max).map((e) => e.mediaId); draw(); });
    $('#shelf-save', m).addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      const shelves = { ...(p.shelves || {}), [key]: { ids: auto ? [] : ids, hide: !$('#shelf-show', m).checked } };
      try {
        await D.updateProfileFields(S.user.uid, { shelves });
        p.shelves = shelves; if (S.profile) S.profile.shelves = shelves;
        closeModal(); toast('Shelf saved'); done();
      } catch (err) { $('#shelf-err', m).textContent = err.message; ev.target.disabled = false; }
    });
  });
}

/* ---------- 3D tilt on covers (mouse only) ---------- */
const TILT = '.tile, .card .cover, .rank-cover .cover, .hero-panels a, .pick';
let tilted = null;
function untilt() { tilted?.classList.remove('tilt'); tilted = null; }
if (matchMedia('(hover: hover) and (pointer: fine)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.addEventListener('pointermove', (ev) => {
    const el = ev.target.closest?.(TILT) || ev.target.closest?.('.card-link')?.querySelector('.cover') || null;
    if (el !== tilted) { untilt(); tilted = el; el?.classList.add('tilt'); }
    if (!el) return;
    // Measure the untransformed parent box position so the tilt doesn't chase itself.
    const r = el.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
    el.style.setProperty('--ry', `${((x - 0.5) * 22).toFixed(1)}deg`);
    el.style.setProperty('--rx', `${((0.5 - y) * 18).toFixed(1)}deg`);
    el.style.setProperty('--mx', `${(x * 100).toFixed(0)}%`);
    el.style.setProperty('--my', `${(y * 100).toFixed(0)}%`);
  }, { passive: true });
  document.addEventListener('pointerleave', untilt);
  window.addEventListener('hashchange', untilt);
}

/* A grid of stat tiles worked out from the list itself. */
function statsBento(entries) {
  if (!entries.length) return '';
  const chOf = (e) => Math.min(e.progress || 0, e.chapters > 0 ? e.chapters : UNKNOWN_MAX);
  const total = entries.reduce((s, e) => s + chOf(e), 0);
  const rated = entries.filter((e) => e.score > 0);
  const mean = rated.length ? rated.reduce((s, e) => s + e.score, 0) / rated.length : 0;
  const bars = (rows) => { const max = Math.max(1, ...rows.map((r) => r[1])); return `<div class="rows">${rows.map(([name, n]) => `<div class="tbar"><i style="width:${(n / max) * 100}%"></i><span>${esc(name)}</span><b>${n.toLocaleString()}</b></div>`).join('')}</div>`; };
  const cols = (vals, labels) => { const max = Math.max(1, ...vals); return `<div class="cols-chart">${vals.map((n, i) => `<div title="${esc(labels[i])}: ${n}"><i style="height:${n ? Math.max(6, (n / max) * 100) : 2}%"></i><span>${esc(labels[i])}</span></div>`).join('')}</div>`; };
  const longest = [...entries].sort((a, b) => chOf(b) - chOf(a)).filter((e) => chOf(e) > 0).slice(0, 5);
  const genres = I.genreStats(entries, 5), types = I.typeStats(entries);
  const years = entries.map((e) => +e.lookup?.year).filter((y) => y > 1950);
  let yearTile = '';
  if (years.length >= 3) {
    const lo = Math.max(Math.min(...years), Math.max(...years) - 19), hi = Math.max(...years);
    const span = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    const per = span.map((y) => years.filter((v) => v === y).length);
    yearTile = `<div class="stat-tile"><h3>Release years</h3><p>mostly ${span[per.indexOf(Math.max(...per))]}</p>${cols(per, span.map((y) => "'" + String(y).slice(2)))}</div>`;
  }
  const count = (s) => entries.filter((e) => e.status === s).length;
  return `<section class="bento taste">
    <div class="stat-tile wide"><h3>${total.toLocaleString()} chapters</h3><p>${count('reading')} reading, ${count('completed')} completed, ${count('planning')} planned</p>${longest.length ? bars(longest.map((e) => [e.title, chOf(e)])) : ''}</div>
    ${genres.length ? `<div class="stat-tile"><h3>Mostly ${esc(genres[0].name)}</h3><p>${genres[0].n} series</p>${bars(genres.map((g) => [g.name, g.n]))}</div>` : ''}
    ${rated.length ? `<div class="stat-tile"><h3>${mean.toFixed(1)} average</h3><p>${Math.round((rated.length / entries.length) * 100)}% rated</p>${cols(Array.from({ length: 10 }, (_, i) => rated.filter((e) => e.score === i + 1).length), Array.from({ length: 10 }, (_, i) => String(i + 1)))}</div>` : ''}
    <div class="stat-tile"><h3>${esc(types[0]?.name || 'Manga')} reader</h3><p>${Math.round(((types[0]?.n || 0) / entries.length) * 100)}% of the list</p>${bars(types.map((t) => [t.name, t.n]))}</div>
    ${yearTile}
  </section>`;
}

async function viewProfile(tok, username, tab = 'overview', q0 = '', type0 = '') {
  if (!D.configured) throw new Error('Accounts are not configured yet. See the README to connect Firebase.');
  app.innerHTML = '<div class="pass" style="height:420px"></div>';
  const p = await D.getProfileByUsername(username);
  if (tok !== S.token) return;
  if (!p) { app.innerHTML = `<div class="empty glass panel"><h2>@${esc(username)} doesn't exist</h2><p>Maybe the username changed.</p><a class="btn" href="#/">Home</a></div>`; return; }
  const entries = (await D.getList(p.uid)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (tok !== S.token) return;
  const isMe = S.user?.uid === p.uid;
  if (isMe) entries.forEach((e) => S.list.set(e.mediaId, e));

  const clampCh = (e) => Math.min(e.progress || 0, e.chapters > 0 ? e.chapters : UNKNOWN_MAX);
  const count = (s) => entries.filter((e) => e.status === s).length;
  const favs = entries.filter((e) => e.favorite);
  const reviews = entries.filter((e) => e.review);

  document.title = `${p.displayName} (@${p.username}) · KOMA`;

  const tabs = [['overview', 'overview'], ['list', 'library', entries.length], ['favorites', 'favourites', favs.length], ['reviews', 'reviews', reviews.length]];
  if (!tabs.some(([k]) => k === tab)) tab = 'overview';
  if (S.editFor !== p.uid) { S.editFor = p.uid; S.editShelves = false; }

  app.innerHTML = `
    ${tab === 'overview' ? profileCard(p, entries, isMe) : `<a class="mini-id" href="#/u/${esc(p.username)}">${avatarEl(p, 's')}<b>${esc(p.displayName)}</b></a>`}
    <div class="tabs">${tabs.map(([k, v, n]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${v}${n != null ? `<span class="tab-n">${n}</span>` : ''}</button>`).join('')}</div>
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
          ${e.rereads ? `<span title="Times reread">↻ ${+e.rereads}</span>` : ''}
        </div>
        ${(e.tags || []).length ? `<div class="ent-tags">${e.tags.map((t) => `<button type="button" class="chip sm" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</div>` : ''}
        ${e.startedAt || e.lastReadAt || e.finishedAt ? `<div class="hint ent-dates">${[e.startedAt && 'Started ' + T.prettyDate(e.startedAt), e.finishedAt ? 'Finished ' + T.prettyDate(e.finishedAt) : e.lastReadAt && 'Last read ' + T.prettyDate(e.lastReadAt)].filter(Boolean).map(esc).join(' · ')}</div>` : ''}
        ${showReview && e.review ? `<div class="rev">${esc(e.review)}</div>` : ''}
      </div>
      ${isMe ? `<div class="acts">${e.status === 'reading' && canIncrementEntry(e) ? `<button class="btn sm" data-act="plus-one" data-id="${e.mediaId}" title="Log 1 chapter read today">+1 ch</button>` : ''}<button class="btn sm" data-act="edit-entry" data-id="${e.mediaId}">Edit</button></div>` : ''}
    </div>`;

  const body = $('#tab-body');
  const empty = (t) => `<div class="empty glass panel">${t}</div>`;

  if (tab === 'overview') {
    // Re-draw only the top of the page when editing starts or stops.
    const redraw = () => {
      const tmp = document.createElement('div');
      tmp.innerHTML = profileCard(p, entries, isMe);
      const tabsEl = app.querySelector(':scope > .tabs');
      while (app.firstElementChild !== tabsEl) app.firstElementChild.remove();
      tabsEl.before(...tmp.children);
      wire();
    };
    const wire = () => {
      $('#shelf-start')?.addEventListener('click', () => { S.editShelves = true; redraw(); });
      $('#shelf-done')?.addEventListener('click', () => { S.editShelves = false; redraw(); });
      $('#spine-toggle')?.addEventListener('click', async (ev) => {
        ev.target.disabled = true;
        const shelves = { ...(p.shelves || {}), spines: { hide: !p.shelves?.spines?.hide } };
        try { await D.updateProfileFields(S.user.uid, { shelves }); p.shelves = shelves; if (S.profile) S.profile.shelves = shelves; redraw(); } catch (err) { toast(err.message); ev.target.disabled = false; }
      });
      const line = app.querySelector('.spine-line');
      const say = (ev) => { const a = ev.target.closest('.spine'); if (a && line) line.textContent = a.dataset.line; };
      const row = app.querySelector('.spine-row');
      row?.addEventListener('pointerover', say); row?.addEventListener('focusin', say);
      app.querySelectorAll('[data-shelf-edit]').forEach((btn) => btn.addEventListener('click', () => openShelfModal(p, entries, btn.dataset.shelfEdit, redraw)));
    };
    wire();
    body.innerHTML = `<div class="cols">
      ${isMe ? '' : matchPanel(entries)}
      ${statsBento(entries)}
      <section class="panel glass hm-panel" id="hm-panel"></section>
      <section class="section"><div class="section-head"><h2>recently updated</h2></div>
        ${entries.length ? `<div class="list">${entries.slice(0, 5).map((e) => entryRow(e, true)).join('')}</div>` : empty(isMe ? 'Your list is empty. <a href="#/browse"><b>Find something to read</b></a>' : 'Nothing here yet.')}
      </section></div>`;
    if (isMe) backfillGenres(entries.filter((e) => !Array.isArray(e.genres)).slice(0, 12), tok);
    mountTracker($('#hm-panel', body), { username: p.username, activity: (isMe && S.profile?.activity) || p.activity || {}, goal: isMe ? S.profile?.goal : p.goal, entries, isMe });
  } else if (tab === 'list') {
    const sorts = { updated: 'Recent', lastRead: 'Last read', title: 'Title A–Z', score: 'Score', progress: 'Progress' };
    body.innerHTML = `<div class="list-tools">
        <select class="sel" id="list-sort" aria-label="Sort list">${Object.entries(sorts).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <input type="search" class="sel" id="list-q" placeholder="Search title or #tag" aria-label="Filter list" maxlength="60">
        <button type="button" class="btn white" id="list-mode" aria-pressed="false">${isMe ? 'Edit' : 'Details'}</button>
      </div>
      <div class="chips" id="type-chips">${[['', 'All formats'], ...Object.entries(TYPE_KEYS)].map(([k, v]) => `<button type="button" class="chip" data-ty="${k}">${v}</button>`).join('')}</div>
      <div class="chips" id="status-chips"><button class="chip on" data-st="">All (${entries.length})</button>${Object.entries(STATUS).map(([k, v]) => `<button class="chip" data-st="${k}">${v} (${count(k)})</button>`).join('')}</div>
      <div id="list-body"></div>
      ${isMe ? `<div class="list-foot"><button class="btn sm" data-act="import">Import list</button>${entries.length ? '<button class="btn sm" data-act="export" data-fmt="csv">Export CSV</button><button class="btn sm" data-act="export" data-fmt="json">Export JSON</button>' : ''}</div>` : ''}`;
    let st = '', ty = TYPE_KEYS[type0] ? type0 : '', rowsMode = !!q0;
    const cmp = {
      updated: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
      lastRead: (a, b) => (b.lastReadAt || '').localeCompare(a.lastReadAt || ''),
      title: (a, b) => String(a.title).localeCompare(String(b.title)),
      score: (a, b) => (b.score || 0) - (a.score || 0),
      progress: (a, b) => clampCh(b) - clampCh(a),
    };
    const draw = () => {
      const q = $('#list-q').value.trim().toLowerCase().replace(/^#/, '');
      const rows = entries.filter((e) => (!st || e.status === st) && (!ty || typeKey(e) === ty) && (!q || String(e.title).toLowerCase().includes(q) || (e.tags || []).some((t) => t.toLowerCase().includes(q)))).sort(cmp[$('#list-sort').value]);
      $('#list-body').className = rowsMode ? 'list' : 'wall';
      $('#list-body').innerHTML = rows.length ? rows.map((e) => (rowsMode ? entryRow(e, true) : tile(e))).join('') : empty('Nothing matches.');
      $('#list-mode').setAttribute('aria-pressed', String(rowsMode));
      $('#list-mode').textContent = rowsMode ? 'Covers' : isMe ? 'Edit' : 'Details';
      document.querySelectorAll('#type-chips .chip').forEach((x) => x.classList.toggle('on', x.dataset.ty === ty));
    };
    $('#list-q').value = q0.slice(0, 60);
    draw();
    $('#list-q').addEventListener('input', draw);
    $('#list-sort').addEventListener('change', draw);
    $('#list-mode').addEventListener('click', () => { rowsMode = !rowsMode; draw(); });
    $('#type-chips').addEventListener('click', (ev) => { const c = ev.target.closest('[data-ty]'); if (c) { ty = c.dataset.ty; draw(); } });
    $('#status-chips').addEventListener('click', (ev) => {
      const c = ev.target.closest('[data-st]'); if (!c) return;
      document.querySelectorAll('#status-chips .chip').forEach((x) => x.classList.toggle('on', x === c));
      st = c.dataset.st; draw();
    });
  } else if (tab === 'favorites') {
    body.innerHTML = favs.length ? `<div class="wall">${favs.map((e) => tile(e)).join('')}</div>` : empty('No favourites yet.');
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
    <p class="hint legal-note">By continuing you agree to the <a href="terms.html" target="_blank">Terms</a> and the <a href="privacy.html" target="_blank">Privacy Policy</a>. You must be at least 16.</p>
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
      ${setup ? '' : '<div class="danger-zone"><span class="hint">Danger zone</span><button type="button" class="btn danger sm" data-act="delete-account">Delete my account</button></div>'}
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
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tag]');
  if (!t || !S.viewing) return;
  const box = $('#list-q');
  if (box) { box.value = t.dataset.tag; box.dispatchEvent(new Event('input')); } else location.hash = `#/u/${S.viewing.username}?tab=list&q=${encodeURIComponent(t.dataset.tag)}`;
});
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
  else if (act === 'plus-one') quickLog(Number(el.dataset.id), 1, el);
  else if (act === 'quick-log') quickLog(Number(el.dataset.id), Math.max(1, Math.floor(+el.dataset.n) || 1), el);
  else if (act === 'log-reading') openLogModal({ mediaId: el.dataset.id, date: el.dataset.date });
  else if (act === 'set-goal') openGoalModal();
  else if (act === 'import') openImportModal();
  else if (act === 'palette') openPalette();
  else if (act === 'add') { if (!S.profile && D.configured) openAuth('signup'); else openPalette(); }
  else if (act === 'quick-add') { e.preventDefault(); openQuickAdd(el, Number(el.dataset.id)); }
  else if (act === 'set-status' && currentMedia) { el.disabled = true; try { await keepScroll(() => setEntry(currentMedia, { status: el.dataset.v }, STATUS[el.dataset.v])); } catch (err) { toast(err.message); } }
  else if (act === 'set-score' && currentMedia) { const v = Number(el.dataset.v); const cur = S.list.get(currentMedia.id)?.score; el.disabled = true; try { await keepScroll(() => setEntry(currentMedia, { score: cur === v ? 0 : v }, cur === v ? 'Rating cleared' : `Rated ${v}/10`)); } catch (err) { toast(err.message); } }
  else if (act === 'delete-account') openDeleteModal();
  else if (act === 'export' && S.user && S.viewing?.uid === S.user.uid) {
    const list = S.viewingEntries || [];
    if (el.dataset.fmt === 'csv') download('koma-list.csv', 'text/csv;charset=utf-8', T.toCsv(list));
    else download('koma-list.json', 'application/json', JSON.stringify({ exportedAt: new Date().toISOString(), username: S.profile?.username, activity: S.profile?.activity || {}, list }, null, 2));
  }
  else if (act === 'copy-link') {
    try { await navigator.clipboard.writeText(location.href); toast('Link copied'); } catch { toast(location.href); }
  }
});

/* ---------- boot ---------- */
FX.init(app);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (document.querySelector('.pal-wrap')) document.querySelector('.pal-wrap').dispatchEvent(new MouseEvent('mousedown')); else if ($('#modal').hidden) openPalette(); }
});
showStorageNotice();
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && $('#modal').hidden) {
    e.preventDefault(); $('#nav-search input').focus();
  }
});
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
      // Members created before people search existed get their searchable name filled in once.
      if (S.profile && !S.profile.displayNameLower && S.profile.displayName) {
        const dl = String(S.profile.displayName).trim().toLowerCase().slice(0, 40);
        D.updateProfileFields(u.uid, { displayNameLower: dl }).then(() => { S.profile.displayNameLower = dl; }).catch(() => {});
      }
      (await D.getList(u.uid)).forEach((e) => S.list.set(e.mediaId, e));
    } catch (err) { console.error(err); toast('Could not load your profile: ' + err.message); }
  }
  renderNav();
  if (u && !S.profile) openProfileSetup();
  route();
});
if (!D.configured) { renderNav(); route(); }
