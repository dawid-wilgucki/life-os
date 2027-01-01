import { expect, it } from 'vitest';
import { parseFilmTitle, tmdbImage } from './film-title';

it.each([
  ['Diuna: Część druga (2024) Lektor PL', { query: 'Diuna: Część druga', year: 2024 }],
  ['Ona [2013]', { query: 'Ona', year: 2013 }],
  ['Książę Półkrwi | online za darmo', { query: 'Książę Półkrwi' }],
  ['Kler HD 1080p', { query: 'Kler' }],
  ['Wiedźmin S02E05 - Zawróć', { query: 'Wiedźmin', season: 2, episode: 5 }],
  ['Gra o tron sezon 1 odcinek 3 napisy', { query: 'Gra o tron', season: 1, episode: 3 }],
  ['The Office 3x12', { query: 'The Office', season: 3, episode: 12 }],
])('splits "%s"', (raw, expected) => {
  expect(parseFilmTitle(raw)).toEqual(expected);
});

it.each(['1917', 'Blade Runner 2049', '(500) Days of Summer', 'Online', 'S01E02', '  '])('keeps "%s" as it is', (raw) => {
  expect(parseFilmTitle(raw).query).toBe(raw.trim());
});

it('tells a title that is a year from the year of the film', () => {
  expect(parseFilmTitle('2012 (2009)')).toEqual({ query: '2012', year: 2009 });
});

it('builds image addresses only from real paths', () => {
  expect(tmdbImage('/aB_1-c.jpg', 'w342')).toBe('https://image.tmdb.org/t/p/w342/aB_1-c.jpg');
  expect(tmdbImage(undefined, 'w342')).toBeNull();
  expect(tmdbImage('/../x.jpg', 'w342')).toBeNull();
});
