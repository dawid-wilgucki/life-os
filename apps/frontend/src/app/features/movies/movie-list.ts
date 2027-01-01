import type { Movie } from '@life-os/shared-types';
import { tmdbImage } from './film-title';

export type SortKey = 'recent' | 'added' | 'title' | 'year' | 'rating';

export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'recent', label: 'Ostatnio ruszane' },
  { key: 'added', label: 'Ostatnio dodane' },
  { key: 'title', label: 'Tytuł A–Z' },
  { key: 'year', label: 'Rok premiery' },
  { key: 'rating', label: 'Ocena' },
];

/** Watching does not change updatedAt. */
function touchedAt(m: Movie): number {
  return Math.max(Date.parse(m.updatedAt), Date.parse(m.videos[0]?.lastPlayedAt ?? '') || 0);
}

/** Also a watched film that is being played again. */
export function isStarted(m: Movie): boolean {
  return m.status === 'watching' || !!m.videos[0]?.position;
}

const COMPARE: Record<SortKey, (a: Movie, b: Movie) => number> = {
  recent: (a, b) => touchedAt(b) - touchedAt(a),
  added: (a, b) => b.createdAt.localeCompare(a.createdAt),
  title: (a, b) => a.title.localeCompare(b.title, 'pl', { numeric: true }),
  // Films without the value go last.
  year: (a, b) => (b.details?.year ?? 0) - (a.details?.year ?? 0),
  rating: (a, b) => (b.details?.rating ?? -1) - (a.details?.rating ?? -1),
};

export function sortMovies(movies: Movie[], key: SortKey): Movie[] {
  return [...movies].sort(COMPARE[key]);
}

export function genresOf(movies: Movie[]): string[] {
  return [...new Set(movies.flatMap((m) => m.details?.genres ?? []))].sort((a, b) => a.localeCompare(b, 'pl'));
}

/** Percent watched of the current video; null when there is nothing to show. */
export function watchedPercent(m: Movie): number | null {
  const { position = 0, duration = (m.details?.runtime ?? 0) * 60 } = m.videos?.[0] ?? {};
  return position && duration ? Math.min(100, Math.max(1, Math.round((100 * position) / duration))) : null;
}

export function posterOf(m: Movie): string | undefined {
  return tmdbImage(m.details?.poster, 'w342') ?? m.posterUrl;
}

/** A wide picture for a tile; the poster when there is none. */
export function tileOf(m: Movie): string | undefined {
  return tmdbImage(m.details?.backdrop, 'w780') ?? posterOf(m);
}

/** "S1 O3" */
export function episodeOf(m: Pick<Movie, 'season' | 'episode'>): string {
  return [m.season != null && `S${m.season}`, m.episode != null && `O${m.episode}`].filter(Boolean).join(' ');
}
