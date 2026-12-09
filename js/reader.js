// Client helper for the MangaDex chapter feed & in-page reader via Netlify Functions.
const feedCache = new Map();
const pagesCache = new Map();

export const READER_LANGS = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  'pt-br': 'Portuguese (BR)',
  de: 'German',
  it: 'Italian',
  ja: 'Japanese',
};

export function getChapterFeed(anilistId, titles = [], lang = 'en', opts = {}) {
  const key = `${anilistId}:${lang}`;
  if (!feedCache.has(key)) {
    feedCache.set(key, (async () => {
      const q = new URLSearchParams({ action: 'feed', id: String(anilistId), lang });
      if (opts.mal) q.set('mal', String(opts.mal));
      if (opts.year) q.set('year', String(opts.year));
      titles.filter(Boolean).slice(0, 4).forEach((t) => q.append('t', t));
      const res = await fetch('/.netlify/functions/reader?' + q);
      if (res.status === 404) {
        const err = new Error('Reader backend not available (deploy to Netlify or run `netlify dev`).');
        err.unavailable = true;
        throw err;
      }
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Reader error ${res.status}`);
      return j;
    })().catch((err) => {
      feedCache.delete(key);
      throw err;
    }));
  }
  return feedCache.get(key);
}

export function getChapterPages(chapterId) {
  const key = String(chapterId);
  if (!pagesCache.has(key)) {
    pagesCache.set(key, (async () => {
      const q = new URLSearchParams({ action: 'pages', chapter: key });
      const res = await fetch('/.netlify/functions/reader?' + q);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Could not load chapter (${res.status})`);
      return j;
    })().catch((err) => {
      pagesCache.delete(key);
      throw err;
    }));
  }
  return pagesCache.get(key);
}

export function pageImageUrl({ baseUrl, hash, file, saver = true }) {
  const q = new URLSearchParams({
    action: 'img',
    base: baseUrl,
    mode: saver ? 'data-saver' : 'data',
    hash,
    file,
  });
  return '/.netlify/functions/reader?' + q;
}
