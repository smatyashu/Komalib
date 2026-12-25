// Reading-tracker logic. Pure functions (no DOM, no network) so it can be unit-tested in Node.
//
// Data model
//   users/{uid}.activity            { 'YYYY-MM-DD': chaptersReadThatDay }   (the calendar totals)
//   users/{uid}.goal                weekly chapter goal (number, 0 = none)
//   users/{uid}/list/{id}.days      { 'YYYY-MM-DD': chapters }              (per-series detail for the same days)
//   users/{uid}/list/{id}.startedAt / .finishedAt / .lastReadAt   'YYYY-MM-DD'

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
export const MAX_GOAL = 500;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- dates (all local time, as YYYY-MM-DD keys) ---------- */
export const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isKey = (k) => KEY_RE.test(k || '');
export const dateKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function parseKey(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); }
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const startOfWeek = (d) => addDays(startOfDay(d), -d.getDay()); // Sunday-first, like GitHub
export function prettyDate(key, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return isKey(key) ? parseKey(key).toLocaleDateString(undefined, opts) : '';
}

/* ---------- activity maps ---------- */
/** Keep only valid, positive, whole-number day counts that are not in the future. */
export function cleanActivity(activity = {}, today = new Date()) {
  const out = {};
  const max = dateKey(today);
  for (const [k, v] of Object.entries(activity || {})) {
    const n = Math.floor(Number(v));
    if (isKey(k) && n > 0 && k <= max) out[k] = n;
  }
  return out;
}

export function activityLevel(n) {
  if (!n || n <= 0) return 0;
  if (n <= 2) return 1;
  if (n <= 5) return 2;
  if (n <= 10) return 3;
  return 4;
}

export function computeStreaks(activity = {}, today = new Date()) {
  const a = cleanActivity(activity, today);
  const keys = Object.keys(a).sort();
  if (!keys.length) return { current: 0, longest: 0 };
  let longest = 1, run = 1;
  for (let i = 1; i < keys.length; i++) {
    if (dateKey(addDays(parseKey(keys[i - 1]), 1)) === keys[i]) { run++; if (run > longest) longest = run; } else run = 1;
  }
  const t = startOfDay(today);
  // A streak is still alive if you read today or yesterday.
  let cursor = a[dateKey(t)] ? t : (a[dateKey(addDays(t, -1))] ? addDays(t, -1) : null);
  let current = 0;
  while (cursor && a[dateKey(cursor)]) { current++; cursor = addDays(cursor, -1); }
  return { current, longest };
}

export function activityYears(activity = {}, today = new Date()) {
  const ys = new Set(Object.keys(cleanActivity(activity, today)).map((k) => Number(k.slice(0, 4))));
  return [...ys].sort((a, b) => b - a);
}

/** Everything the stats tiles need, computed from the activity map. */
export function summarize(activity = {}, goal = 0, today = new Date()) {
  const a = cleanActivity(activity, today);
  const t = startOfDay(today);
  const wk = startOfWeek(t);
  let week = 0, month = 0, last30 = 0, total = 0, active = 0, best = { key: '', count: 0 };
  const weekday = Array(7).fill(0);
  const from30 = dateKey(addDays(t, -29));
  const monthPrefix = dateKey(t).slice(0, 7);
  for (const [k, n] of Object.entries(a)) {
    total += n; active++;
    if (n > best.count) best = { key: k, count: n };
    if (k >= dateKey(wk)) week += n;
    if (k.startsWith(monthPrefix)) month += n;
    if (k >= from30) last30 += n;
    weekday[parseKey(k).getDay()] += n;
  }
  const days7 = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(wk, i);
    return { key: dateKey(d), label: 'SMTWTFS'[i], count: a[dateKey(d)] || 0, future: d > t, today: dateKey(d) === dateKey(t) };
  });
  const topIdx = weekday.indexOf(Math.max(...weekday));
  const g = Math.max(0, Math.min(MAX_GOAL, Math.floor(Number(goal)) || 0));
  return {
    week, month, last30, total, activeDays: active,
    avgPerActiveDay: active ? total / active : 0,
    best, weekday, topWeekday: total ? WEEKDAYS[topIdx] : '', days7,
    goal: g, goalPct: g ? Math.min(100, Math.round((week / g) * 100)) : 0, goalDone: g > 0 && week >= g,
    ...computeStreaks(a, today),
  };
}

/** Which series made up a given day (uses the per-series `days` map on list entries). */
export function dayBreakdown(entries = [], key) {
  const rows = [];
  let known = 0;
  for (const e of entries) {
    const n = Math.floor(Number(e?.days?.[key]));
    if (n > 0) { rows.push({ mediaId: e.mediaId, title: e.title, n }); known += n; }
  }
  return { rows: rows.sort((x, y) => y.n - x.n), known };
}

/** Top series by chapters read within the last `days` days. */
export function topSeries(entries = [], days = 30, today = new Date()) {
  const from = dateKey(addDays(startOfDay(today), -(days - 1)));
  return entries
    .map((e) => ({ mediaId: e.mediaId, title: e.title, n: Object.entries(e.days || {}).reduce((s, [k, v]) => (isKey(k) && k >= from ? s + (Math.floor(+v) || 0) : s), 0) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
}

/* ---------- entry helpers ---------- */
export const entryMax = (e, unknownMax = 2000) => (e?.chapters > 0 ? e.chapters : unknownMax);
export const clampProgress = (n, max) => Math.min(max, Math.max(0, Math.floor(+n || 0)));

/** Returns a copy of `entry` with `delta` chapters recorded on `key` (negative delta = undo). */
export function applyLog(entry, delta, key, unknownMax = 2000) {
  const max = entryMax(entry, unknownMax);
  const before = clampProgress(entry.progress, max);
  const after = clampProgress(before + delta, max);
  const real = after - before;
  const days = { ...(entry.days || {}) };
  if (real !== 0) {
    const next = Math.max(0, (Math.floor(+days[key]) || 0) + real);
    if (next > 0) days[key] = next; else delete days[key];
  }
  const out = { ...entry, progress: after, days };
  if (real > 0) {
    if (entry.status === 'planning' || entry.status === 'on_hold') out.status = 'reading';
    if (!out.startedAt) out.startedAt = key;
    if (!out.lastReadAt || key > out.lastReadAt) out.lastReadAt = key;
  }
  if (entry.chapters > 0 && after >= entry.chapters && entry.chaptersFinal && out.status === 'reading') {
    out.status = 'completed';
  }
  if (out.status === 'completed') { if (!out.finishedAt) out.finishedAt = key; } else delete out.finishedAt;
  return { entry: out, real };
}

/** Drop day-detail older than ~2 years so a list doc can never grow without bound. */
export function pruneDays(days = {}, today = new Date()) {
  const min = dateKey(addDays(startOfDay(today), -731));
  const out = {};
  for (const [k, v] of Object.entries(days)) if (isKey(k) && k >= min && v > 0) out[k] = v;
  return out;
}

/* ---------- export ---------- */
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(entries = []) {
  const head = ['title', 'type', 'status', 'score', 'chapters_read', 'total_chapters', 'favourite', 'started', 'finished', 'last_read', 'review'];
  const rows = entries.map((e) => [e.title, e.type, e.status, e.score || '', e.progress || 0, e.chapters || '', e.favorite ? 'yes' : '', e.startedAt || '', e.finishedAt || '', e.lastReadAt || '', e.review || '']);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/* ---------- calendar (heatmap) markup ---------- */
export function formatDayLabel(key, count) {
  const s = prettyDate(key, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return count ? `${count} ${count === 1 ? 'chapter' : 'chapters'} read on ${s}` : `No chapters read on ${s}`;
}

export function buildHeatmapHtml(activity = {}, range = 'rolling', today = new Date()) {
  const a = cleanActivity(activity, today);
  const t = startOfDay(today);
  const rolling = range === 'rolling';
  const yearNum = rolling ? t.getFullYear() : Number(range);
  const rangeStart = rolling ? addDays(t, -364) : new Date(yearNum, 0, 1);
  const rangeEnd = rolling ? t : new Date(yearNum, 11, 31);
  const gridStart = addDays(rangeStart, -rangeStart.getDay());

  const weeks = [];
  for (let w = gridStart; w <= rangeEnd; w = addDays(w, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => {
      const d = addDays(w, i);
      const inRange = d >= rangeStart && d <= rangeEnd && d <= t;
      const key = dateKey(d);
      return { d, key, inRange, count: inRange ? a[key] || 0 : 0 };
    }));
  }

  let total = 0, active = 0;
  weeks.forEach((c) => c.forEach((x) => { if (x.inRange && x.count) { total += x.count; active++; } }));

  const labels = new Map();
  let last = -4;
  weeks.forEach((col, ci) => {
    const first = col.find((c) => c.inRange && c.d.getDate() === 1) || (ci === 0 ? col.find((c) => c.inRange) : null);
    if (first && ci - last >= 3) { labels.set(ci, MONTHS[first.d.getMonth()]); last = ci; }
  });

  const cols = weeks.map((col) => `<div class="hm-col">${col.map((c) => {
    if (!c.inRange) return '<span class="hm-cell hm-out" aria-hidden="true"></span>';
    const label = formatDayLabel(c.key, c.count);
    return `<button type="button" class="hm-cell l${activityLevel(c.count)}${c.key === dateKey(t) ? ' today' : ''}" data-date="${c.key}" data-count="${c.count}" data-label="${esc(label)}" aria-label="${esc(label)}"></button>`;
  }).join('')}</div>`).join('');

  const years = activityYears(activity, today);
  return {
    total, active, weeks: weeks.length,
    html: `
    <div class="hm-years" role="group" aria-label="Calendar range">
      <button type="button" class="chip sm ${rolling ? 'on' : ''}" data-hm-range="rolling">Last 12 months</button>
      ${years.map((y) => `<button type="button" class="chip sm ${!rolling && yearNum === y ? 'on' : ''}" data-hm-range="${y}">${y}</button>`).join('')}
    </div>
    <div class="hm-scroll"><div class="hm-board">
      <div class="hm-months" style="--cols:${weeks.length}">${weeks.map((_, ci) => `<span>${labels.get(ci) || ''}</span>`).join('')}</div>
      <div class="hm-body">
        <div class="hm-days" aria-hidden="true"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span></div>
        <div class="hm-grid" style="--cols:${weeks.length}">${cols}</div>
      </div>
    </div></div>`,
  };
}
