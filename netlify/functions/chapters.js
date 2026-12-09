// Netlify Function: finds a series' latest chapter number across MangaDex (matched by AniList ID, MAL ID, or exact title)
// and falls back to the public MangaUpdates API v1 when MangaDex doesn't have the series or latest chapter.
// Called as /.netlify/functions/chapters?id=<anilistId>&mal=<malId>&year=<year>&t=<title>
const API = 'https://api.mangadex.org';
const MU_API = 'https://api.mangaupdates.com/v1';
const UA = 'KOMA/1.0 (manga tracker; chapter lookup)';

async function md(path) {
  const res = await fetch(API + path, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error('MangaDex responded ' + res.status);
  return res.json();
}

const normTitle = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function candidateTitles(m) {
  const titles = Object.values(m?.attributes?.title || {});
  const alts = (m?.attributes?.altTitles || []).flatMap((o) => Object.values(o || {}));
  return new Set([...titles, ...alts].map(normTitle).filter(Boolean));
}

async function findMangaOnDex(id, mal, year, titles) {
  const want = new Set(titles.map(normTitle).filter(Boolean));
  let titleFallback = null;
  for (const title of titles) {
    const p = new URLSearchParams({ title, limit: '10', 'order[relevance]': 'desc' });
    const list = await md('/manga?' + p);
    const items = list.data || [];
    const byAl = items.find((m) => String(m.attributes?.links?.al) === id);
    if (byAl) return byAl;
    if (mal) {
      const byMal = items.find((m) => String(m.attributes?.links?.mal) === mal);
      if (byMal) return byMal;
    }
    if (!titleFallback) {
      titleFallback = items.find((m) => {
        const cy = Number(m.attributes?.year);
        if (year && cy && Math.abs(cy - year) > 1) return false;
        for (const t of candidateTitles(m)) if (want.has(t)) return true;
        return false;
      }) || null;
    }
  }
  return titleFallback;
}

async function latestFromMangaUpdates(titles, year) {
  const want = new Set(titles.map(normTitle).filter(Boolean));
  for (const title of titles.slice(0, 2)) {
    try {
      const res = await fetch(MU_API + '/series/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
        body: JSON.stringify({ search: title, stype: 'title', perpage: 6 }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const recs = (data.results || []).map((r) => r.record).filter(Boolean);
      const hit = recs.find((r) => {
        if (year && r.year && Math.abs(Number(r.year) - year) > 1) return false;
        return want.has(normTitle(r.title));
      }) || recs[0];
      if (!hit?.series_id) continue;

      let latest = Number(hit.latest_chapter) || 0;
      if (!latest) {
        const detRes = await fetch(`${MU_API}/series/${hit.series_id}`, {
          headers: { Accept: 'application/json', 'User-Agent': UA },
        });
        if (detRes.ok) {
          const det = await detRes.json();
          latest = Number(det?.latest_chapter) || 0;
        }
      }
      if (Number.isFinite(latest) && latest > 0) return Math.floor(latest);
    } catch { /* try next title */ }
  }
  return 0;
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

function reply(status, body, maxAge) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  const qs = event.queryStringParameters || {};
  const id = String(qs.id || '').trim();
  if (!/^\d{1,9}$/.test(id)) return reply(400, { error: 'id must be an AniList id' });
  const mal = /^\d{1,9}$/.test(String(qs.mal || '').trim()) ? String(qs.mal).trim() : '';
  const year = /^\d{4}$/.test(String(qs.year || '').trim()) ? Number(qs.year) : 0;

  const titles = (event.multiValueQueryStringParameters?.t || (qs.t ? [qs.t] : []))
    .map((s) => String(s).slice(0, 200).trim())
    .filter(Boolean)
    .slice(0, 4);
  if (!titles.length) return reply(400, { error: 'pass at least one title as t=' });

  try {
    let latest = 0;
    let source = null;

    const found = await findMangaOnDex(id, mal, year, titles).catch(() => null);
    if (found) {
      const last = parseFloat(found.attributes?.lastChapter);
      if (Number.isFinite(last)) latest = Math.floor(last);
      try {
        latest = Math.max(latest, latestFromAggregate(await md(`/manga/${found.id}/aggregate`)));
      } catch (e) { /* the aggregate is best effort when lastChapter is known */ }
      if (latest > 0) source = 'mangadex';
    }

    if (!latest) {
      const muLatest = await latestFromMangaUpdates(titles, year);
      if (muLatest > 0) {
        latest = muLatest;
        source = 'mangaupdates';
      }
    }

    if (!latest) return reply(200, { chapters: null }, 600);
    return reply(200, { chapters: latest, source }, 21600);
  } catch (err) {
    return reply(502, { chapters: null, error: String(err.message || err) });
  }
};

exports.latestFromAggregate = latestFromAggregate;
