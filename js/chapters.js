// Latest chapter number for ongoing series, looked up on MangaDex through our own Netlify Function.
// Returns null when unknown (function not deployed, series not on MangaDex, network error), and the app then falls back to a fixed cap.
const cache = new Map();

export function getChapterTotal(anilistId, titles = [], opts = {}) {
  const key = String(anilistId);
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      try {
        const q = new URLSearchParams({ id: key });
        if (opts.mal) q.set('mal', String(opts.mal));
        if (opts.year) q.set('year', String(opts.year));
        titles.filter(Boolean).forEach((t) => q.append('t', t));
        const res = await fetch('/.netlify/functions/chapters?' + q);
        if (!res.ok) return null;
        const j = await res.json();
        return Number.isFinite(j.chapters) && j.chapters > 0 ? j.chapters : null;
      } catch { return null; }
    })());
  }
  return cache.get(key);
}
