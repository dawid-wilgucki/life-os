import type { Movie, MovieVideo } from '@life-os/shared-types';
import { expect, it } from 'vitest';
import { episodeAfter, isStarted, nextEpisode } from './series';

const video = (season: number | undefined, episode: number | undefined, more: Partial<MovieVideo> = {}): MovieVideo => ({
  id: `${season}x${episode}`, season, episode, position: 0, ...more,
});
const seen = { watchedAt: '2026-12-31' };
const series = (videos: MovieVideo[], more: Partial<Movie> = {}): Movie => ({
  id: 's', title: 'Serial', status: 'watching', tmdbType: 'tv', videos, createdAt: '', updatedAt: '',
  details: { genres: [], directors: [], cast: [], seasons: [{ number: 0, name: 'x', episodes: 5 }, { number: 1, name: '1', episodes: 3 }, { number: 2, name: '2', episodes: 2 }] },
  ...more,
});

it('goes to the next episode, the next season, and ends', () => {
  const after = (s: number, e: number) => episodeAfter(series([]), video(s, e));
  expect(after(1, 2)).toEqual({ season: 1, episode: 3 });
  expect(after(1, 3)).toEqual({ season: 2, episode: 1 });
  expect(after(2, 2)).toBeUndefined();
  expect(episodeAfter(series([]), video(undefined, 1))).toEqual({ season: 1, episode: 2 });
  expect(episodeAfter(series([]), video(undefined, undefined))).toBeUndefined();
});

it('knows episodes that TMDB data does not have yet', () => {
  const extra = video(2, 3);
  expect(episodeAfter(series([extra]), video(2, 2))).toEqual({ season: 2, episode: 3, video: extra });
  expect(episodeAfter(series([extra], { details: undefined }), video(2, 1))?.video).toBe(extra);
});

it('proposes the next unwatched episode after a finished one', () => {
  const second = video(1, 2, seen);
  expect(nextEpisode(series([video(1, 1, seen), second]))).toEqual({ season: 1, episode: 3 });
  expect(nextEpisode(series([video(1, 1, { ...seen, position: 300 })]))).toBeUndefined(); // playing again
  expect(nextEpisode(series([video(1, 1)]))).toBeUndefined();
  expect(nextEpisode(series([]))).toBeUndefined();
});

it('wakes up a watched series only for a saved episode', () => {
  const all = [video(1, 3, seen)];
  expect(nextEpisode(series(all, { status: 'watched' }))).toBeUndefined();
  expect(nextEpisode(series([...all, video(2, 1)], { status: 'watched' }))?.episode).toBe(1);
  // Never played here, so the newest one is first; or an earlier one was unmarked.
  expect(nextEpisode(series([video(2, 1), ...all], { status: 'watched' }))?.season).toBe(2);
  expect(nextEpisode(series([video(1, 2), ...all], { status: 'watched' }))?.episode).toBe(2);
});

it('tells what is to be continued', () => {
  expect(isStarted(series([video(1, 1)]))).toBe(true);
  expect(isStarted(series([video(1, 1, seen)]))).toBe(false);
  expect(isStarted(series([video(2, 2, seen)]))).toBe(false); // the last one
  expect(isStarted(series([video(2, 2, { ...seen, position: 9 })], { status: 'watched' }))).toBe(true);
  // Without a match nobody knows whether there is a next one.
  expect(isStarted(series([video(1, 1, seen)], { tmdbType: undefined, details: undefined }))).toBe(true);
  expect(isStarted(series([video(1, 1)], { status: 'to_watch' }))).toBe(false);
});
