// Importing a list from AniList (by username) or from a MyAnimeList export file, plus the shared entry builder.
import * as A from './anilist.js';

export const UNKNOWN_MAX = 2000;
export const IMPORT_MAX = 1500;

/** What the chapter-total lookup needs to find a series again later (titles, MAL id, year, type). */
export function lookupFor(m) {
  const t = [...new Set([m.title?.english, m.title?.romaji, ...(m.synonyms || [])].filter(Boolean).map((x) => String(x).slice(0, 120)))].slice(0, 5);
  return { t, mal: m.idMal || 0, year: m.startDate?.year || 0, type: A.typeLabel(m).toLowerCase() };
}

/** The list-entry fields every series gets when added. */
export function entryFromMedia(m) {
  return {
    mediaId: m.id, title: A.title(m), cover: m.coverImage?.large || '', type: A.typeLabel(m),
    // chaptersFinal: AniList knows the real total (finished series). Otherwise the total comes from MangaDex/MangaUpdates and can grow.
    chapters: m.chapters || m.mdChapters || 0, chaptersFinal: !!m.chapters,
    genres: (m.genres || []).slice(0, 5), lookup: lookupFor(m),
  };
}

const ANI_STATUS = { CURRENT: 'reading', REPEATING: 'reading', PLANNING: 'planning', COMPLETED: 'completed', DROPPED: 'dropped', PAUSED: 'on_hold' };
const MAL_STATUS = { reading: 'reading', completed: 'completed', 'on-hold': 'on_hold', dropped: 'dropped', 'plan to read': 'planning' };
const fuzzyKey = (d) => (d?.year && d?.month && d?.day ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` : '');
const clampInt = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(+n) || 0));

/** Build a list entry for an imported row. `src` = { status, score (0-10), progress, startedAt, finishedAt, rereads }. */
export function buildImportEntry(media, src) {
  const base = entryFromMedia(media);
  const max = base.chapters > 0 ? base.chapters : UNKNOWN_MAX;
  const status = ['reading', 'completed', 'planning', 'on_hold', 'dropped'].includes(src.status) ? src.status : 'planning';
  let progress = clampInt(src.progress, 0, max);
  if (status === 'completed' && base.chapters > 0 && !progress) progress = base.chapters;
  const e = { ...base, status, score: clampInt(src.score, 0, 10), progress, favorite: false, review: '' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(src.startedAt || '')) e.startedAt = src.startedAt;
  if (status === 'completed' && /^\d{4}-\d{2}-\d{2}$/.test(src.finishedAt || '')) e.finishedAt = src.finishedAt;
  const rr = clampInt(src.rereads, 0, 99); if (rr) e.rereads = rr;
  return e;
}

/* ---------- AniList ---------- */
const MEDIA_FIELDS = 'id idMal title { romaji english } synonyms coverImage { large } chapters format countryOfOrigin genres startDate { year } isAdult';

export async function fetchAniListList(username) {
  const name = String(username || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(name)) throw new Error('Enter an AniList username (letters, numbers, - and _).');
  let data;
  try {
    data = await A.query(`query ($u: String) { MediaListCollection(userName: $u, type: MANGA) { lists { entries {
      status score(format: POINT_10) progress repeat startedAt { year month day } completedAt { year month day } media { ${MEDIA_FIELDS} } } } } }`, { u: name });
  } catch (e) {
    if (/not found/i.test(e.message)) throw new Error(`No public AniList list found for "${name}". Check the spelling and that the list is public.`);
    throw e;
  }
  const seen = new Set(); const rows = []; let adult = 0;
  for (const l of data?.MediaListCollection?.lists || []) for (const x of l.entries || []) {
    if (!x.media || seen.has(x.media.id)) continue;
    seen.add(x.media.id);
    if (x.media.isAdult) { adult++; continue; }
    rows.push({ media: x.media, src: { status: ANI_STATUS[x.status] || 'planning', score: x.score, progress: x.progress, startedAt: fuzzyKey(x.startedAt), finishedAt: fuzzyKey(x.completedAt), rereads: x.repeat } });
  }
  return { rows, adult };
}

/* ---------- MyAnimeList export (.xml or .xml.gz) ---------- */
export async function readExportFile(file) {
  if (file.size > 25e6) throw new Error('That file is too large to be a list export.');
  let buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x1f && u8[1] === 0x8b) { // gzip, which is what MyAnimeList produces
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open .gz files. Unzip the export first and pick the .xml file.');
    buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return new TextDecoder().decode(buf);
}

const xmlTag = (block, name) => {
  const m = new RegExp(`<${name}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</${name}>`, 'i').exec(block);
  return m ? (m[1] ?? m[2] ?? '').trim() : '';
};
const malDate = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith('0000') && !s.includes('-00') ? s : '');

export function parseMalXml(text) {
  if (!/<myanimelist|<manga>/i.test(text)) throw new Error('This does not look like a MyAnimeList export. Export your MANGA list (not anime) and try again.');
  const rows = [];
  for (const m of String(text).matchAll(/<manga>([\s\S]*?)<\/manga>/gi)) {
    const b = m[1];
    const malId = Number(xmlTag(b, 'manga_mangadb_id'));
    if (!malId) continue;
    rows.push({
      malId, title: xmlTag(b, 'manga_title'),
      src: { status: MAL_STATUS[xmlTag(b, 'my_status').toLowerCase()] || 'planning', score: xmlTag(b, 'my_score'), progress: xmlTag(b, 'my_read_chapters'), startedAt: malDate(xmlTag(b, 'my_start_date')), finishedAt: malDate(xmlTag(b, 'my_finish_date')), rereads: xmlTag(b, 'my_times_read') },
    });
  }
  return rows;
}

/** Look up AniList records for MAL ids, 50 per request (AniList allows about 90 requests a minute). */
export async function mapMalIds(ids, onProgress, delay = 700) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const d = await A.query(`query ($ids: [Int]) { Page(perPage: 50) { media(idMal_in: $ids, type: MANGA) { ${MEDIA_FIELDS} } } }`, { ids: chunk });
    for (const m of d?.Page?.media || []) out.set(m.idMal, m);
    onProgress?.(Math.min(ids.length, i + 50), ids.length);
    if (i + 50 < ids.length && delay) await new Promise((r) => setTimeout(r, delay));
  }
  return out;
}

/** Save entries 4 at a time. Existing series are left alone. Returns { added, skipped, failed }. */
export async function saveAll(entries, save, existingIds, onProgress) {
  const todo = entries.filter((e) => !existingIds.has(e.mediaId));
  const res = { added: 0, skipped: entries.length - todo.length, failed: 0 };
  let next = 0, done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const e = todo[next++];
      try { await save(e); res.added++; } catch { res.failed++; }
      onProgress?.(++done, todo.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return res;
}
