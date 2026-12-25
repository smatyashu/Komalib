// Netlify Function: finds a series' latest chapter number.
// It asks MangaDex and MangaUpdates in parallel and returns the higher number, because manhwa and manhua are often
// missing or lagging on one of them (MangaDex hides licensed webtoons, MangaUpdates tracks every release).
// Called as /.netlify/functions/chapters?id=<anilistId>&mal=<malId>&year=<year>&type=<manga|manhwa|manhua>&t=<title>&t=<title>...
const API = 'https://api.mangadex.org';
const MU_API = 'https://api.mangaupdates.com/v1';
const UA = 'KOMA/1.1 (manga tracker; chapter lookup)';
const TIMEOUT = 6000;

async function getJson(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(url.split('?')[0] + ' responded ' + res.status);
  return res.json();
}

const normTitle = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const wantSet = (titles) => new Set(titles.map(normTitle).filter(Boolean));

/* ---------- MangaDex ---------- */
function mdTitles(m) {
  const t = Object.values(m?.attributes?.title || {});
  const alts = (m?.attributes?.altTitles || []).flatMap((o) => Object.values(o || {}));
  return new Set([...t, ...alts].map(normTitle).filter(Boolean));
}

async function findOnMangaDex(id, mal, year, titles) {
  const want = wantSet(titles);
  let fallback = null;
  for (const title of titles.slice(0, 4)) {
    const list = await getJson(API + '/manga?' + new URLSearchParams({ title, limit: '10', 'order[relevance]': 'desc' }));
    const items = list.data || [];
    const hit = items.find((m) => String(m.attributes?.links?.al) === id) || (mal && items.find((m) => String(m.attributes?.links?.mal) === mal));
    if (hit) return hit;
    if (!fallback) {
      fallback = items.find((m) => {
        const cy = Number(m.attributes?.year);
        if (year && cy && Math.abs(cy - year) > 1) return false;
        for (const t of mdTitles(m)) if (want.has(t)) return true;
        return false;
      }) || null;
    }
  }
  return fallback;
}

function latestFromAggregate(agg) {
  let best = 0;
  for (const vol of Object.values(agg?.volumes || {})) {
    for (const ch of Object.values(vol?.chapters || {})) {
      const n = parseFloat(ch?.chapter);
      if (Number.isFinite(n) && n > best) best = n;
    }
  }
  return Math.floor(best);
}

/** From chapter publish dates: when the newest chapter appeared and the typical gap (in days) between release days. */
function cadenceFromDates(dates) {
  const days = [...new Set(dates.map((d) => String(d).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().reverse();
  if (!days.length) return { lastAt: '', everyDays: 0 };
  const t = (d) => Date.parse(d + 'T00:00:00Z') / 864e5;
  const gaps = days.slice(0, 13).slice(1).map((d, i) => t(days[i]) - t(d)).filter((g) => g > 0).sort((a, b) => a - b);
  const everyDays = gaps.length >= 2 ? gaps[Math.floor(gaps.length / 2)] : 0;
  return { lastAt: days[0], everyDays };
}

async function fromMangaDex(id, mal, year, titles) {
  const found = await findOnMangaDex(id, mal, year, titles);
  if (!found) return { latest: 0, lastAt: '', everyDays: 0 };
  let latest = Math.floor(parseFloat(found.attributes?.lastChapter)) || 0;
  try { latest = Math.max(latest, latestFromAggregate(await getJson(`${API}/manga/${found.id}/aggregate`))); } catch { /* best effort */ }
  let cad = { lastAt: '', everyDays: 0 };
  try {
    // One date per chapter number (the earliest upload), English first, any language if there are none.
    for (const lang of ['en', '']) {
      const q = new URLSearchParams({ limit: '40', 'order[publishAt]': 'desc' });
      if (lang) q.append('translatedLanguage[]', lang);
      const feed = await getJson(`${API}/manga/${found.id}/feed?${q}`);
      const first = new Map();
      for (const c of feed.data || []) {
        const key = c.attributes?.chapter ?? c.id, at = c.attributes?.publishAt;
        if (at && at <= new Date().toISOString() && (!first.has(key) || at < first.get(key))) first.set(key, at);
      }
      if (first.size) { cad = cadenceFromDates([...first.values()]); break; }
    }
  } catch { /* cadence is optional */ }
  return { latest, ...cad };
}

/* ---------- MangaUpdates ---------- */
/** "179 Chapters (Complete)" / "Ongoing" -> 179 / 0 */
function chaptersFromStatus(status) {
  const m = /(\d{1,5})\s*chapters?/i.exec(String(status || ''));
  return m ? Number(m[1]) : 0;
}
function muLatest(rec) {
  return Math.max(Math.floor(Number(rec?.latest_chapter)) || 0, chaptersFromStatus(rec?.status));
}

async function fromMangaUpdates(year, type, titles) {
  const want = wantSet(titles);
  const wantType = { manhwa: 'manhwa', manhua: 'manhua', manga: 'manga' }[String(type || '').toLowerCase()] || '';
  const yearOk = (r) => !year || !r.year || Math.abs(Number(r.year) - year) <= 1;
  const typeOk = (r) => !wantType || !r.type || String(r.type).toLowerCase().includes(wantType) || (wantType === 'manhua' && /chinese|taiwan/i.test(r.type)) || (wantType === 'manhwa' && /korean/i.test(r.type));
  const seen = new Set();
  let searches = 0, failed = 0;
  for (const title of titles.slice(0, 4)) {
    let recs = [];
    try {
      const data = await getJson(MU_API + '/series/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search: title, stype: 'title', perpage: 8 }) });
      recs = (data.results || []).map((r) => r.record).filter(Boolean);
    } catch { failed++; searches++; continue; }
    searches++;
    // Strong evidence only: the title matches exactly, or an alternative title on the series page does.
    let hit = recs.find((r) => want.has(normTitle(r.title)) && yearOk(r) && typeOk(r));
    if (!hit) {
      for (const r of recs.filter((x) => yearOk(x) && typeOk(x) && !seen.has(x.series_id)).slice(0, 2)) {
        seen.add(r.series_id);
        try {
          const det = await getJson(`${MU_API}/series/${r.series_id}`);
          if ((det.associated || []).some((a) => want.has(normTitle(a.title)))) { hit = { ...r, ...det }; break; }
        } catch { /* next */ }
      }
    }
    if (!hit) continue;
    let n = muLatest(hit);
    if (!n && hit.series_id) { try { n = muLatest(await getJson(`${MU_API}/series/${hit.series_id}`)); } catch { /* none */ } }
    if (n > 0) return { n, lastAt: String(hit.last_updated?.as_rfc3339 || '').slice(0, 10) };
  }
  if (searches && failed === searches) throw new Error('MangaUpdates unavailable');
  return { n: 0, lastAt: '' };
}

function reply(status, body, maxAge) {
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store' }, body: JSON.stringify(body) };
}

exports.handler = async (event) => {
  const qs = event.queryStringParameters || {};
  const id = String(qs.id || '').trim();
  if (!/^\d{1,9}$/.test(id)) return reply(400, { error: 'id must be an AniList id' });
  const mal = /^\d{1,9}$/.test(String(qs.mal || '').trim()) ? String(qs.mal).trim() : '';
  const year = /^\d{4}$/.test(String(qs.year || '').trim()) ? Number(qs.year) : 0;
  const type = /^(manga|manhwa|manhua)$/i.test(String(qs.type || '')) ? String(qs.type).toLowerCase() : '';
  const titles = [...new Set((event.multiValueQueryStringParameters?.t || (qs.t ? [qs.t] : [])).map((s) => String(s).slice(0, 200).trim()).filter(Boolean))].slice(0, 6);
  if (!titles.length) return reply(400, { error: 'pass at least one title as t=' });

  const [md, mu] = await Promise.allSettled([fromMangaDex(id, mal, year, titles), fromMangaUpdates(year, type, titles)]);
  const mdv = md.status === 'fulfilled' ? md.value : { latest: 0, lastAt: '', everyDays: 0 };
  const muv = mu.status === 'fulfilled' ? mu.value : { n: 0, lastAt: '' };
  const sources = { mangadex: mdv.latest, mangaupdates: muv.n };
  const latest = Math.max(sources.mangadex, sources.mangaupdates);
  if (md.status === 'rejected' && mu.status === 'rejected') return reply(502, { chapters: null, error: String(md.reason?.message || md.reason) });
  if (!latest) return reply(200, { chapters: null, sources }, 600);
  const lastAt = [mdv.lastAt, muv.lastAt].filter(Boolean).sort().pop() || '';
  return reply(200, { chapters: latest, source: sources.mangadex >= sources.mangaupdates ? 'mangadex' : 'mangaupdates', sources, lastAt, everyDays: mdv.everyDays || 0 }, 21600);
};

Object.assign(exports, { cadenceFromDates, latestFromAggregate, chaptersFromStatus, muLatest, normTitle });
