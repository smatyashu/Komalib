// Netlify Function: MangaDex chapter feed, page manifest, and safe image proxy for the in-page reader.
// Runs server-side so MangaDex CORS/hotlink restrictions are handled cleanly without exposing auth headers.
const API = 'https://api.mangadex.org';
const UA = 'KOMA/1.0 (manga tracker; in-page reader)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_RE = /^[a-f0-9]{16,64}$/i;
const FILE_RE = /^[a-zA-Z0-9._-]+$/;
const MD_HOST_RE = /^([a-z0-9-]+\.)?mangadex\.(org|network)$/i;
const LANG_RE = /^[a-z]{2}(-[a-z]{2,4})?$/i;

async function md(path) {
  const res = await fetch(API + path, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error('MangaDex responded ' + res.status);
  return res.json();
}

function reply(status, body, maxAge = 0) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
    body: JSON.stringify(body),
  };
}

const normTitle = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function candidateTitles(m) {
  const titles = Object.values(m?.attributes?.title || {});
  const alts = (m?.attributes?.altTitles || []).flatMap((o) => Object.values(o || {}));
  return new Set([...titles, ...alts].map(normTitle).filter(Boolean));
}

async function findMangaByIdsOrTitle(anilistId, malId, year, titles) {
  const want = new Set(titles.map(normTitle).filter(Boolean));
  let titleFallback = null;
  for (const title of titles) {
    const p = new URLSearchParams({ title, limit: '10', 'order[relevance]': 'desc' });
    const list = await md('/manga?' + p);
    const items = list.data || [];
    const byAl = items.find((m) => String(m.attributes?.links?.al) === anilistId);
    if (byAl) return byAl;
    if (malId) {
      const byMal = items.find((m) => String(m.attributes?.links?.mal) === malId);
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

function mapChapter(ch) {
  const attr = ch.attributes || {};
  const groups = (ch.relationships || [])
    .filter((r) => r.type === 'scanlation_group' && r.attributes?.name)
    .map((r) => r.attributes.name);
  const ext = /^https?:\/\//i.test(attr.externalUrl || '') ? attr.externalUrl : null;
  return {
    id: ch.id,
    chapter: attr.chapter ?? null,
    volume: attr.volume ?? null,
    title: attr.title || '',
    pages: Number(attr.pages) || 0,
    externalUrl: ext,
    groups,
    publishedAt: attr.readableAt || attr.publishAt || null,
  };
}

function sortChapters(list) {
  return list.sort((a, b) => {
    const na = parseFloat(a.chapter);
    const nb = parseFloat(b.chapter);
    const fa = Number.isFinite(na);
    const fb = Number.isFinite(nb);
    if (fa && fb && na !== nb) return na - nb;
    if (fa !== fb) return fa ? -1 : 1;
    return String(a.publishedAt || '').localeCompare(String(b.publishedAt || ''));
  });
}

async function handleFeed(event, qs) {
  const id = String(qs.id || '').trim();
  if (!/^\d{1,9}$/.test(id)) return reply(400, { error: 'id must be an AniList id' });
  const mal = /^\d{1,9}$/.test(String(qs.mal || '').trim()) ? String(qs.mal).trim() : '';
  const year = /^\d{4}$/.test(String(qs.year || '').trim()) ? Number(qs.year) : 0;

  const titles = (event.multiValueQueryStringParameters?.t || (qs.t ? [qs.t] : []))
    .map((s) => String(s).slice(0, 200).trim())
    .filter(Boolean)
    .slice(0, 4);
  if (!titles.length) return reply(400, { error: 'pass at least one title as t=' });

  const lang = LANG_RE.test(String(qs.lang || '').trim()) ? String(qs.lang).trim().toLowerCase() : 'en';

  const manga = await findMangaByIdsOrTitle(id, mal, year, titles);
  if (!manga) return reply(200, { found: false, mangaId: null, chapters: [] }, 600);

  const all = [];
  let offset = 0;
  const limit = 500;
  const nowMs = Date.now();
  for (let page = 0; page < 8; page++) {
    const p = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      'order[volume]': 'asc',
      'order[chapter]': 'asc',
      'translatedLanguage[]': lang,
      'includes[]': 'scanlation_group',
      includeExternalUrl: '0',
      includeEmptyPages: '0',
    });
    ['safe', 'suggestive', 'erotica'].forEach((r) => p.append('contentRating[]', r));
    const feed = await md(`/manga/${manga.id}/feed?` + p);
    const rows = (feed.data || [])
      .map(mapChapter)
      .filter((c) => c.pages > 0 && !c.externalUrl && (!c.publishedAt || Date.parse(c.publishedAt) <= nowMs));
    all.push(...rows);
    const total = Number(feed.total) || rows.length;
    offset += (feed.data || []).length;
    if (offset >= total || !(feed.data || []).length) break;
  }

  return reply(200, {
    found: true,
    mangaId: manga.id,
    lang,
    availableLanguages: Array.isArray(manga.attributes?.availableTranslatedLanguages) ? manga.attributes.availableTranslatedLanguages : [],
    chapters: sortChapters(all),
    source: 'mangadex',
  }, 1800);
}

async function handlePages(qs) {
  const chapterId = String(qs.chapter || '').trim();
  if (!UUID_RE.test(chapterId)) return reply(400, { error: 'invalid chapter id' });

  const [server, meta] = await Promise.all([
    md(`/at-home/server/${chapterId}`),
    md(`/chapter/${chapterId}?includes[]=scanlation_group&includes[]=manga`).catch(() => null),
  ]);

  const chData = meta?.data ? mapChapter(meta.data) : null;
  const chInfo = server.chapter || {};
  return reply(200, {
    chapterId,
    baseUrl: server.baseUrl,
    hash: chInfo.hash || '',
    data: Array.isArray(chInfo.data) ? chInfo.data : [],
    dataSaver: Array.isArray(chInfo.dataSaver) ? chInfo.dataSaver : [],
    meta: chData,
    source: 'mangadex',
  }, 300);
}

async function handleImage(qs) {
  const baseRaw = String(qs.base || '').trim();
  const mode = qs.mode === 'data' ? 'data' : (qs.mode === 'data-saver' ? 'data-saver' : '');
  const hash = String(qs.hash || '').trim();
  const file = String(qs.file || '').trim();

  if (!mode || !HASH_RE.test(hash) || !FILE_RE.test(file)) {
    return reply(400, { error: 'invalid image parameters' });
  }

  let baseUrl;
  try {
    baseUrl = new URL(baseRaw);
  } catch {
    return reply(400, { error: 'invalid base url' });
  }
  if (baseUrl.protocol !== 'https:' || baseUrl.port || !MD_HOST_RE.test(baseUrl.hostname)) {
    return reply(400, { error: 'disallowed image host' });
  }

  const target = `${baseUrl.origin}/${mode}/${hash}/${file}`;
  const res = await fetch(target, { headers: { 'User-Agent': UA } });
  if (!res.ok) return reply(res.status === 404 ? 404 : 502, { error: 'Upstream image failed ' + res.status });

  const ct = res.headers.get('content-type') || 'application/octet-stream';
  if (!ct.startsWith('image/')) return reply(502, { error: 'Upstream did not return an image' });

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > 5500000) {
    return reply(413, { error: 'Image exceeds serverless limit; use data-saver mode' });
  }

  return {
    statusCode: 200,
    isBase64Encoded: true,
    headers: {
      'Content-Type': ct,
      'Cache-Control': 'public, max-age=86400',
    },
    body: buf.toString('base64'),
  };
}

exports.handler = async (event) => {
  const qs = event.queryStringParameters || {};
  const action = String(qs.action || '').trim();
  try {
    if (action === 'feed') return await handleFeed(event, qs);
    if (action === 'pages') return await handlePages(qs);
    if (action === 'img') return await handleImage(qs);
    return reply(400, { error: 'action must be feed, pages, or img' });
  } catch (err) {
    return reply(502, { error: String(err.message || err) });
  }
};
