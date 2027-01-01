import type { Episode, MovieDetails, TmdbHit, TmdbType } from '@life-os/shared-types';
import type { Env } from '../types';

/**
 * The Movie Database: search and film details, in Polish. Their terms allow
 * keeping the data for 6 months at most (see cron/movies.ts), require the notice
 * shown on the films page, and forbid using it with AI: keep it out of the chat.
 */

const BASE = 'https://api.themoviedb.org/3';
const TIMEOUT_MS = 8_000;
const MAX_HITS = 10;
const MAX_CAST = 15;

export type TmdbErrorCode = 'tmdb_not_configured' | 'tmdb_unauthorized' | 'tmdb_not_found' | 'tmdb_busy' | 'tmdb_unavailable';

export class TmdbError extends Error {
  constructor(readonly code: TmdbErrorCode, readonly status: 404 | 502 | 503) {
    super(code);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function get(env: Env, path: string, params: Record<string, string> = {}): Promise<Json> {
  if (!env.TMDB_READ_TOKEN) throw new TmdbError('tmdb_not_configured', 503);
  const url = new URL(BASE + path);
  url.search = new URLSearchParams({ language: 'pl-PL', ...params }).toString();
  let res: Response;
  try {
    res = await fetch(url.href, {
      headers: { Authorization: `Bearer ${env.TMDB_READ_TOKEN.trim()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return await res.json();
  } catch {
    throw new TmdbError('tmdb_unavailable', 502);
  }
  if (res.status === 401) throw new TmdbError('tmdb_unauthorized', 502);
  if (res.status === 404) throw new TmdbError('tmdb_not_found', 404);
  if (res.status === 429) throw new TmdbError('tmdb_busy', 503);
  throw new TmdbError('tmdb_unavailable', 502);
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim()) || undefined;
const year = (date: unknown): number | undefined => Number(text(date)?.slice(0, 4)) || undefined;
const list = (value: unknown): Json[] => (Array.isArray(value) ? value : []);

function toHit(row: Json, type: TmdbType): TmdbHit {
  return {
    tmdbType: type,
    tmdbId: row.id,
    title: text(row.title ?? row.name) ?? '?',
    originalTitle: text(row.original_title ?? row.original_name),
    year: year(row.release_date ?? row.first_air_date),
    poster: text(row.poster_path),
  };
}

/** Films and series for a title, or for a link to IMDb. Hits from the given year come first. */
export async function searchTmdb(env: Env, query: string, wantedYear?: number): Promise<TmdbHit[]> {
  const imdbId = /\btt\d{7,9}\b/.exec(query)?.[0];
  if (imdbId) {
    const found = await get(env, `/find/${imdbId}`, { external_source: 'imdb_id' });
    return [
      ...list(found.movie_results).map((row) => toHit(row, 'movie')),
      ...list(found.tv_results).map((row) => toHit(row, 'tv')),
    ];
  }
  const found = await get(env, '/search/multi', { query, include_adult: 'false' });
  const hits = list(found.results)
    .filter((row) => row.media_type === 'movie' || row.media_type === 'tv')
    .map((row) => toHit(row, row.media_type));
  // The search itself cannot filter by year; the sort keeps TMDB's order otherwise.
  if (wantedYear) hits.sort((a, b) => Number(b.year === wantedYear) - Number(a.year === wantedYear));
  return hits.slice(0, MAX_HITS);
}

export function toDetails(raw: Json, type: TmdbType): MovieDetails {
  const english = list(raw.translations?.translations).find((t) => t.iso_639_1 === 'en')?.data;
  const crew = type === 'tv' ? list(raw.created_by) : list(raw.credits?.crew).filter((p) => p.job === 'Director');
  return {
    originalTitle: text(raw.original_title ?? raw.original_name),
    year: year(raw.release_date ?? raw.first_air_date),
    runtime: raw.runtime || list(raw.episode_run_time)[0] || undefined,
    // Many titles have no Polish description.
    overview: text(raw.overview) ?? text(english?.overview),
    genres: list(raw.genres).map((g) => g.name),
    // Without votes TMDB says 0, which is not a rating.
    rating: raw.vote_count ? Math.round(raw.vote_average * 10) / 10 : undefined,
    directors: crew.map((p) => p.name),
    cast: list(raw.credits?.cast)
      .slice(0, MAX_CAST)
      .map((p) => ({ name: p.name, character: text(p.character), photo: text(p.profile_path) })),
    poster: text(raw.poster_path),
    backdrop: text(raw.backdrop_path),
    seasons:
      type === 'tv'
        ? list(raw.seasons).map((s) => ({ number: s.season_number, name: s.name, episodes: s.episode_count }))
        : undefined,
  };
}

export async function fetchDetails(env: Env, type: TmdbType, id: number): Promise<{ title?: string; details: MovieDetails }> {
  const raw = await get(env, `/${type}/${id}`, { append_to_response: 'credits,translations' });
  return { title: text(raw.title ?? raw.name), details: toDetails(raw, type) };
}

export async function fetchEpisodes(env: Env, id: number, season: number): Promise<Episode[]> {
  const path = `/tv/${id}/season/${season}`;
  const episodes = list((await get(env, path)).episodes);
  // As with the films, English is better than no description.
  const english = episodes.every((e) => text(e.overview)) ? [] : list((await get(env, path, { language: 'en-US' })).episodes);
  return episodes.map((e) => ({
    number: e.episode_number,
    name: text(e.name) ?? `Odcinek ${e.episode_number}`,
    overview: text(e.overview) ?? text(english.find((x) => x.episode_number === e.episode_number)?.overview),
    runtime: e.runtime || undefined,
    airDate: text(e.air_date),
    still: text(e.still_path),
  }));
}
