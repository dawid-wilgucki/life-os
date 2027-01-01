import type { Movie } from '@life-os/shared-types';
import { expect, it } from 'vitest';
import { episodeOf, genresOf, posterOf, sortMovies, tileOf, watchedPercent } from './movie-list';

const film = (title: string, more: Partial<Movie> = {}): Movie => ({
  id: title, title, status: 'to_watch', videos: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...more,
});
const details = { genres: [], directors: [], cast: [] };
const titles = (movies: Movie[]) => movies.map((m) => m.title);

it('sorts without changing the list, films without the value last', () => {
  const all = [
    film('Żaba', { details: { ...details, year: 2001, rating: 5 }, createdAt: '2026-03-01' }),
    film('Łowca 10', { updatedAt: '2026-05-01' }),
    film('Łowca 2', { details: { ...details, year: 2020, rating: 0.5 } }),
    film('Lot'),
  ];
  expect(titles(sortMovies(all, 'title'))).toEqual(['Lot', 'Łowca 2', 'Łowca 10', 'Żaba']);
  expect(titles(sortMovies(all, 'year')).slice(0, 2)).toEqual(['Łowca 2', 'Żaba']);
  expect(titles(sortMovies(all, 'rating')).slice(0, 2)).toEqual(['Żaba', 'Łowca 2']);
  expect(sortMovies(all, 'recent')[0].title).toBe('Łowca 10');
  expect(sortMovies(all, 'added')[0].title).toBe('Żaba');
  expect(all[0].title).toBe('Żaba');
});

it('lists every genre once', () => {
  expect(genresOf([film('a', { details: { ...details, genres: ['Wojenny', 'Akcja'] } }), film('b', { details: { ...details, genres: ['Akcja'] } }), film('c')])).toEqual(['Akcja', 'Wojenny']);
});

it('counts how much of the film was watched', () => {
  const video = { id: 'v', position: 0 };
  expect(watchedPercent(film('a', { videos: [{ ...video, position: 1800, duration: 7200 }] }))).toBe(25);
  expect(watchedPercent(film('a', { videos: [{ ...video, position: 5, duration: 7200 }] }))).toBe(1);
  expect(watchedPercent(film('a', { videos: [{ ...video, duration: 7200 }] }))).toBeNull();
  expect(watchedPercent(film('a', { videos: [{ ...video, position: 60 }] }))).toBeNull();
  expect(watchedPercent(film('a'))).toBeNull();
});

it('falls back to the picture from the film page', () => {
  const own = film('a', { posterUrl: 'https://films.test/p.jpg' });
  expect([posterOf(own), tileOf(own)]).toEqual([own.posterUrl, own.posterUrl]);
  expect(tileOf({ ...own, details: { ...details, poster: '/p.jpg', backdrop: '/b.jpg' } })).toContain('/w780/b.jpg');
  expect(posterOf(film('a'))).toBeUndefined();
});

it('names the episode', () => {
  expect(episodeOf({ season: 1, episode: 0 })).toBe('S1 O0');
  expect(episodeOf({ episode: 7 })).toBe('O7');
  expect(episodeOf({})).toBe('');
});
