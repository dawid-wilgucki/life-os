export interface FilmTitle {
  /** The bare title, good for a search. */
  query: string;
  year?: number;
  season?: number;
  episode?: number;
}

const EPISODE = [
  /\bS(\d{1,3})\s*[.\-]?\s*E(\d{1,4})\b/i,
  /\bsezon\s*(\d{1,3})\D{0,5}?odcinek\s*(\d{1,4})\b/i,
  /\b(\d{1,2})x(\d{1,3})\b/,
];
const YEAR = /[([]((?:19|20)\d{2})[)\]]/g;
/** What film sites add after the title. */
const EXTRAS = /\b(cały film|online|lektor|dubbing|napisy|za darmo|cda|hd|full hd|1080p|720p|4k)\b/giu;

/** Split a page title such as "Wiedźmin S02E05 - Zawróć" or "Diuna (2021) Lektor PL". */
export function parseFilmTitle(raw: string): FilmTitle {
  let text = raw.normalize('NFC');
  const out: FilmTitle = { query: '' };

  const episode = EPISODE.map((pattern) => pattern.exec(text)).find((match) => match);
  if (episode) {
    out.season = Number(episode[1]);
    out.episode = Number(episode[2]);
    text = text.slice(0, episode.index);
  }
  // A year at the very beginning is a part of the title.
  const year = [...text.matchAll(YEAR)].filter((match) => match.index).at(-1);
  if (year) {
    out.year = Number(year[1]);
    text = text.slice(0, year.index);
  }
  const extra = [...text.matchAll(EXTRAS)].find((match) => match.index);
  if (extra) text = text.slice(0, extra.index);

  out.query = text.replace(/[\s|:.\-–—,/]+$/, '').trim() || raw.trim();
  return out;
}

/** Address of a TMDB image: w185 fits a face, w342 a poster, w780 a tile, w1280 a backdrop. */
export function tmdbImage(path: string | undefined, size: 'w92' | 'w185' | 'w300' | 'w342' | 'w780' | 'w1280'): string | null {
  return path && /^\/[\w-]+\.\w+$/.test(path) ? `https://image.tmdb.org/t/p/${size}${path}` : null;
}
