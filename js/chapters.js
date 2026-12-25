// Latest chapter number for ongoing series, looked up through our own Netlify Function (MangaDex + MangaUpdates).
// Returns null when unknown (function not deployed, series not found, network error); the app then falls back to a fixed cap.
// Results are cached in memory and in localStorage (12 h for hits, 30 min for misses) so list pages stay fast.
const mem = new Map();
const TTL_HIT = 12 * 3600e3, TTL_MISS = 30 * 60e3;
const lsKey = (id) => 'koma_ch_' + id;

function readCache(id) {
  try {
    const j = JSON.parse(localStorage.getItem(lsKey(id)) || 'null');
    if (j && Date.now() - j.t < (j.n ? TTL_HIT : TTL_MISS)) return j;
  } catch { /* storage unavailable */ }
  return null;
}
function writeCache(id, info) { try { localStorage.setItem(lsKey(id), JSON.stringify({ n: info?.n || 0, last: info?.lastAt || '', every: info?.everyDays || 0, t: Date.now() })); } catch { /* ignore */ } }

/** Cached value only, no network: a number, 0 (looked up, not found) or undefined (never looked up). */
export function peekChapterTotal(anilistId) { return readCache(anilistId)?.n; }

/** Latest chapter number only. opts: { mal, year, type: 'manga'|'manhwa'|'manhua' } */
export async function getChapterTotal(anilistId, titles = [], opts = {}) { return (await getChapterInfo(anilistId, titles, opts))?.n ?? null; }

/** { n: latest chapter, lastAt: 'YYYY-MM-DD' of the newest chapter, everyDays: typical days between releases } or null. */
export function getChapterInfo(anilistId, titles = [], opts = {}) {
  const key = String(anilistId);
  if (!mem.has(key)) {
    mem.set(key, (async () => {
      const c = readCache(key);
      if (c) return c.n ? { n: c.n, lastAt: c.last || '', everyDays: c.every || 0 } : null;
      try {
        const q = new URLSearchParams({ id: key });
        if (opts.mal) q.set('mal', String(opts.mal));
        if (opts.year) q.set('year', String(opts.year));
        if (opts.type) q.set('type', String(opts.type).toLowerCase());
        [...new Set(titles.filter(Boolean))].slice(0, 6).forEach((t) => q.append('t', t));
        const res = await fetch('/.netlify/functions/chapters?' + q);
        if (!res.ok) { mem.delete(key); return null; }
        const j = await res.json();
        const info = Number.isFinite(j.chapters) && j.chapters > 0 ? { n: j.chapters, lastAt: j.lastAt || '', everyDays: j.everyDays || 0 } : null;
        writeCache(key, info);
        return info;
      } catch { mem.delete(key); return null; }
    })());
  }
  return mem.get(key);
}
