import * as T from './tracker.js';

// Taste statistics, taste matching between two lists, and recommendation seeds. Pure functions.
const COUNTED = (e) => e.status !== 'planning';

/** Top genres across a list (planning entries are ignored), with the average score you gave each. */
export function genreStats(entries = [], top = 6) {
  const g = new Map();
  for (const e of entries.filter(COUNTED)) {
    for (const name of Array.isArray(e.genres) ? e.genres : []) {
      const x = g.get(name) || { name, n: 0, sum: 0, rated: 0 };
      x.n++; if (e.score > 0) { x.sum += e.score; x.rated++; }
      g.set(name, x);
    }
  }
  return [...g.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, top).map((x) => ({ name: x.name, n: x.n, avg: x.rated ? x.sum / x.rated : 0 }));
}

export function typeStats(entries = []) {
  const t = {};
  for (const e of entries) t[e.type || 'Manga'] = (t[e.type || 'Manga'] || 0) + 1;
  return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
}

/** Compare two lists. Returns null when there is not enough overlap to say anything. */
export function tasteMatch(mine = [], theirs = []) {
  const theirMap = new Map(theirs.map((e) => [e.mediaId, e]));
  const common = mine.filter((e) => theirMap.has(e.mediaId)).map((e) => ({ a: e, b: theirMap.get(e.mediaId) }));
  if (common.length < 3) return null;
  const rated = common.filter((p) => p.a.score > 0 && p.b.score > 0);
  const overlap = Math.min(100, (common.length / Math.max(1, Math.min(mine.length, theirs.length))) * 100 * 2);
  let match;
  let avgDiff = null;
  if (rated.length >= 3) {
    avgDiff = rated.reduce((s, p) => s + Math.abs(p.a.score - p.b.score), 0) / rated.length;
    const ratingSim = Math.max(0, 100 - avgDiff * 12);
    match = Math.round(ratingSim * (0.75 + 0.25 * Math.min(1, common.length / 8)));
  } else match = Math.round(overlap * 0.5);
  const sorted = [...rated].sort((x, y) => Math.abs(x.a.score - x.b.score) - Math.abs(y.a.score - y.b.score));
  return {
    match: Math.max(0, Math.min(100, match)), common: common.length, ratedPairs: rated.length, avgDiff,
    agree: sorted.filter((p) => Math.abs(p.a.score - p.b.score) <= 1 && p.a.score >= 7).slice(0, 4).map((p) => ({ mediaId: p.a.mediaId, title: p.a.title, mine: p.a.score, theirs: p.b.score })),
    differ: [...sorted].reverse().filter((p) => Math.abs(p.a.score - p.b.score) >= 3).slice(0, 3).map((p) => ({ mediaId: p.a.mediaId, title: p.a.title, mine: p.a.score, theirs: p.b.score })),
  };
}

/** The series whose AniList recommendations are worth fetching: your highest rated, most recently touched. */
export function recommendationSeeds(entries = [], n = 3) {
  return entries.filter((e) => e.score >= 8 && e.status !== 'dropped')
    .sort((a, b) => b.score - a.score || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, n).map((e) => e.mediaId);
}

/** Merge recommendation lists, drop what you already have, rank by how many seeds recommended it. */
export function mergeRecommendations(lists = [], ownedIds = new Set(), limit = 12) {
  const m = new Map();
  for (const list of lists) for (const r of list || []) {
    if (!r?.id || ownedIds.has(r.id)) continue;
    const x = m.get(r.id) || { media: r, n: 0 };
    x.n++; m.set(r.id, x);
  }
  return [...m.values()].sort((a, b) => b.n - a.n || (b.media.averageScore || 0) - (a.media.averageScore || 0)).slice(0, limit).map((x) => x.media);
}

/* ---------- Year in review ---------- */
/** Everything the "year in review" page shows, from the calendar totals plus each series' own day log. */
export function yearInReview(activity = {}, entries = [], year, today = new Date()) {
  const y = String(year);
  const act = Object.fromEntries(Object.entries(T.cleanActivity(activity, today)).filter(([k]) => k.startsWith(y + '-')));
  const keys = Object.keys(act).sort();
  const months = Array(12).fill(0), weekday = Array(7).fill(0);
  let total = 0, best = { key: '', count: 0 };
  for (const k of keys) {
    const n = act[k]; total += n; months[+k.slice(5, 7) - 1] += n; weekday[T.parseKey(k).getDay()] += n;
    if (n > best.count) best = { key: k, count: n };
  }
  let longest = 0, run = 0, prev = '';
  for (const k of keys) { run = prev && T.dateKey(T.addDays(T.parseKey(prev), 1)) === k ? run + 1 : 1; if (run > longest) longest = run; prev = k; }
  const inYear = (k) => typeof k === 'string' && k.startsWith(y + '-');
  const perSeries = entries.map((e) => ({ e, n: Object.entries(e.days || {}).reduce((sum, [k, v]) => (inYear(k) ? sum + (Math.floor(+v) || 0) : sum), 0) }));
  const topSeries = perSeries.filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 5).map((x) => ({ mediaId: x.e.mediaId, title: x.e.title, cover: x.e.cover, n: x.n }));
  const finished = entries.filter((e) => e.status === 'completed' && inYear(e.finishedAt)).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
  const rated = finished.filter((e) => e.score > 0);
  const touched = entries.filter((e) => perSeries.find((x) => x.e === e)?.n > 0 || inYear(e.finishedAt));
  const peakMonth = total ? months.indexOf(Math.max(...months)) : -1;
  const activeDays = keys.length;
  return {
    year: Number(year), total, activeDays, best, longest, months, peakMonth, weekday,
    topWeekday: total ? T.WEEKDAYS[weekday.indexOf(Math.max(...weekday))] : '',
    perWeek: total ? Math.round((total / (T.dateKey(today).startsWith(y) ? Math.max(1, (T.parseKey(T.dateKey(today)) - new Date(+year, 0, 1)) / 864e5 + 1) : 365)) * 7 * 10) / 10 : 0,
    avgPerActiveDay: activeDays ? total / activeDays : 0,
    topSeries, seriesCount: touched.length,
    finished: finished.map((e) => ({ mediaId: e.mediaId, title: e.title, cover: e.cover, score: e.score, finishedAt: e.finishedAt })),
    avgFinishedScore: rated.length ? rated.reduce((s, e) => s + e.score, 0) / rated.length : 0,
    bestRated: [...rated].sort((a, b) => b.score - a.score || a.finishedAt.localeCompare(b.finishedAt)).slice(0, 3).map((e) => ({ mediaId: e.mediaId, title: e.title, cover: e.cover, score: e.score })),
    started: entries.filter((e) => inYear(e.startedAt)).length,
    genres: genreStats(touched, 5), formats: typeStats(touched),
  };
}

/* ---------- Release calendar ---------- */
/**
 * Estimates the next release day of an ongoing series from its last release and typical gap.
 * Returns { key, status } where status is 'due' (expected today or overdue by less than a cycle), 'upcoming', or 'quiet'
 * (nothing new for much longer than usual, so no guess is made), or null when there is not enough data.
 */
export function estimateNextRelease(lastAt, everyDays, today = new Date()) {
  if (!T.isKey(lastAt) || !(everyDays >= 1)) return null;
  const every = Math.min(60, Math.max(1, Math.round(everyDays)));
  const t = T.startOfDay(today);
  const next = T.addDays(T.parseKey(lastAt), every);
  const late = Math.round((t - next) / 864e5);
  if (late > every + 7) return { key: '', status: 'quiet', every };
  if (late >= 0) return { key: T.dateKey(t), status: 'due', every, late };
  return { key: T.dateKey(next), status: 'upcoming', every, late };
}
