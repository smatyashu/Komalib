// AniList GraphQL client (https://graphql.anilist.co). Cover images come from s4.anilist.co.
const ENDPOINT = 'https://graphql.anilist.co';
const cache = new Map();
/** Raw GraphQL access for modules that need their own queries (list import). */
export const query = (q, v) => gql(q, v);

async function gql(query, variables = {}) {
  const key = query + JSON.stringify(variables);
  if (cache.has(key)) return cache.get(key);
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 429) throw new Error('AniList is rate limiting us. Wait a minute and try again.');
  const json = await res.json().catch(() => ({}));
  if (json.errors?.length) throw new Error(json.errors[0].message);
  if (!res.ok) throw new Error(`AniList error ${res.status}`);
  cache.set(key, json.data);
  return json.data;
}

const CARD = `
  id
  title { romaji english }
  coverImage { large extraLarge color }
  averageScore
  chapters
  volumes
  status
  format
  countryOfOrigin
  startDate { year }
  genres
  popularity
`;

export const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha',
  'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
];

export const SORTS = {
  TRENDING_DESC: 'Trending',
  POPULARITY_DESC: 'Most popular',
  SCORE_DESC: 'Highest rated',
  FAVOURITES_DESC: 'Most favourited',
  START_DATE_DESC: 'Newest',
};

export const TYPES = {
  all: 'All',
  manga: 'Manga',
  manhwa: 'Manhwa',
  manhua: 'Manhua',
  novel: 'Novels',
};

export const title = (m) => m?.title?.english || m?.title?.romaji || 'Untitled';

export function typeLabel(m) {
  if (m.format === 'NOVEL') return 'Novel';
  if (m.format === 'ONE_SHOT') return 'One-shot';
  if (m.countryOfOrigin === 'KR') return 'Manhwa';
  if (m.countryOfOrigin === 'CN' || m.countryOfOrigin === 'TW') return 'Manhua';
  return 'Manga';
}

/** Browse / search. type: all | manga | manhwa | manhua | novel */
export async function browse({ search, type = 'all', genre, sort, page = 1, perPage = 24, minPopularity } = {}) {
  const vars = { page, perPage, sort: [sort || (search ? 'SEARCH_MATCH' : 'TRENDING_DESC')] };
  if (search) vars.search = search;
  // Leave unused filters out entirely: AniList rejects a filter sent as null.
  if (minPopularity) vars.pop = minPopularity;
  if (genre) vars.genre = genre;
  if (type === 'novel') vars.formatIn = ['NOVEL'];
  else vars.formatIn = ['MANGA', 'ONE_SHOT'];
  if (type === 'manga') vars.country = 'JP';
  if (type === 'manhwa') vars.country = 'KR';
  if (type === 'manhua') vars.country = 'CN';

  const data = await gql(
    `query ($page:Int,$perPage:Int,$pop:Int,$search:String,$genre:String,$country:CountryCode,$formatIn:[MediaFormat],$sort:[MediaSort]) {
      Page(page:$page, perPage:$perPage) {
        pageInfo { hasNextPage currentPage }
        media(type:MANGA, search:$search, genre:$genre, countryOfOrigin:$country, popularity_greater:$pop, format_in:$formatIn, sort:$sort, isAdult:false) { ${CARD} }
      }
    }`,
    vars
  );
  return data.Page;
}

export async function getMedia(id) {
  const data = await gql(
    `query ($id:Int) {
      Media(id:$id, type:MANGA) {
        ${CARD}
        idMal
        bannerImage
        description(asHtml:false)
        popularity
        favourites
        isAdult
        synonyms
        externalLinks { id url site type language color }
        tags { name rank isMediaSpoiler }
        staff(perPage:4) { edges { role node { name { full } } } }
        characters(perPage:8, sort:[ROLE,RELEVANCE]) { nodes { id name { full } image { medium } } }
        recommendations(perPage:8, sort:[RATING_DESC]) {
          nodes { mediaRecommendation { id title { romaji english } coverImage { large color } format countryOfOrigin averageScore } }
        }
      }
    }`,
    { id: Number(id) }
  );
  return data.Media;
}

/** Strip AniList's HTML-ish description down to safe plain text with \n line breaks. */
export function cleanDescription(text = '') {
  return String(text)
    .replace(/~!([\s\S]*?)!~/g, '[spoiler hidden]')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
