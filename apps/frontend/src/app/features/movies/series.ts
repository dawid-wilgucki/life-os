import type { Movie, MovieVideo } from '@life-os/shared-types';

export interface EpisodeRef {
  season: number;
  episode: number;
  /** Missing when the episode has no saved player yet. */
  video?: MovieVideo;
}

/** A title like "odc. 5" has no season, which means the first one. */
export function seasonOf(v: Pick<MovieVideo, 'season'>): number {
  return v.season ?? 1;
}

/** Episodes from TMDB together with the saved ones, which may be newer. */
function episodesOf(m: Movie): EpisodeRef[] {
  const all = new Map<string, EpisodeRef>();
  const add = (ref: EpisodeRef) => all.set(`${ref.season}/${ref.episode}`, ref);
  for (const s of m.details?.seasons ?? []) {
    // Season 0 holds the extras.
    for (let episode = 1; s.number > 0 && episode <= s.episodes; episode++) add({ season: s.number, episode });
  }
  for (const video of m.videos) {
    if (video.episode !== undefined) add({ season: seasonOf(video), episode: video.episode, video });
  }
  return [...all.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** The episode right after the given one. */
export function episodeAfter(m: Movie, v: MovieVideo, unwatchedOnly = false): EpisodeRef | undefined {
  const { episode } = v;
  if (episode === undefined) return undefined;
  const season = seasonOf(v);
  return episodesOf(m).find(
    (e) =>
      (e.season > season || (e.season === season && e.episode > episode)) && !(unwatchedOnly && e.video?.watchedAt),
  );
}

/** What to watch next, once the last played episode is finished. */
export function nextEpisode(m: Movie): EpisodeRef | undefined {
  const current = m.videos[0];
  if (current?.position) return undefined;
  // In a series marked as watched: an episode saved later, or unmarked.
  if (m.status === 'watched') return episodesOf(m).find((e) => e.video && !e.video.watchedAt);
  if (!current?.watchedAt) return undefined;
  const next = episodeAfter(m, current, true);
  return m.status === 'watching' || next?.video ? next : undefined;
}

/** To be continued: a film or an episode that is not finished. */
export function isStarted(m: Movie): boolean {
  const current = m.videos[0];
  if (current?.position) return true;
  const finished = current?.watchedAt && (m.tmdbType === 'tv' || nextEpisode(m));
  return m.status === 'watching' && !finished;
}
