// Netlify Function: finds a series on MangaDex (matched by its AniList ID) and returns its latest chapter number.
// It runs on Netlify's server, so the browser never talks to MangaDex directly (MangaDex blocks most browser origins).
// Called as /.netlify/functions/chapters?id=<anilistId>&t=<title>&t=<other title>
const API = 'https://api.mangadex.org';
const UA = 'Inkwell/1.0 (manga tracker; chapter lookup)';

async function md(path) {
  const res = await fetch(API + path, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error('MangaDex responded ' + res.status);
  return res.json();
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

  const titles = (event.multiValueQueryStringParameters?.t || (qs.t ? [qs.t] : []))
    .map((s) => String(s).slice(0, 200).trim())
    .filter(Boolean)
    .slice(0, 3);
  if (!titles.length) return reply(400, { error: 'pass at least one title as t=' });

  try {
    let found = null;
    for (const title of titles) {
      const p = new URLSearchParams({ title, limit: '10', 'order[relevance]': 'desc' });
      const list = await md('/manga?' + p);
      found = (list.data || []).find((m) => String(m.attributes?.links?.al) === id);
      if (found) break;
    }
    if (!found) return reply(200, { chapters: null }, 600);

    let latest = 0;
    const last = parseFloat(found.attributes?.lastChapter);
    if (Number.isFinite(last)) latest = Math.floor(last);
    try {
      latest = Math.max(latest, latestFromAggregate(await md(`/manga/${found.id}/aggregate`)));
    } catch (e) { /* the aggregate is best effort when lastChapter is known */ }

    return reply(200, { chapters: latest > 0 ? latest : null, source: 'mangadex' }, latest > 0 ? 21600 : 600);
  } catch (err) {
    return reply(502, { chapters: null, error: String(err.message || err) });
  }
};

exports.latestFromAggregate = latestFromAggregate;
