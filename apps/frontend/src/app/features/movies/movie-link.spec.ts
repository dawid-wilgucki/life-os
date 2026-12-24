import { expect, it } from 'vitest';
import { parseEmbed, readDraft, toHttps } from './movie-link';

const encode = (data: unknown) =>
  'add=' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

it('reads the player address from an iframe or a link', () => {
  expect(parseEmbed('<iframe src="https://player.test/e/1" width="740" allowfullscreen="true"></iframe>')).toBe('https://player.test/e/1');
  expect(parseEmbed("<IFRAME width=5 src='//player.test/e/1?a=1&amp;b=2'></IFRAME>")).toBe('https://player.test/e/1?a=1&b=2');
  expect(parseEmbed('<iframe data-src="https://no.test" src="https://yes.test/"></iframe>')).toBe('https://yes.test/');
  expect(parseEmbed('<iframe src=https://player.test/e/1 width=5></iframe>')).toBe('https://player.test/e/1');
  expect(parseEmbed('  https://player.test/e/1 ')).toBe('https://player.test/e/1');
});

it('refuses anything that is not a web address', () => {
  expect(parseEmbed('<iframe src="javascript:alert(1)"></iframe>')).toBeNull();
  expect(parseEmbed('film')).toBeNull();
  expect(toHttps('data:text/html,x')).toBeNull();
  expect(toHttps('http://player.test/1')).toBe('https://player.test/1');
});

it('reads a film handed over by the extension', () => {
  const film = { title: 'Książę Półkrwi 🎬', pageUrl: 'https://films.test/1?a=1&b=2', embedUrl: 'https://player.test/e/1?token=a%26b', posterUrl: '' };
  expect(readDraft(encode(film))).toEqual(film);
});

it('ignores broken or unsafe data', () => {
  expect(readDraft(null)).toBeNull();
  expect(readDraft('add=%%%')).toBeNull();
  expect(readDraft('add=abc')).toBeNull();
  expect(readDraft(encode(null))).toBeNull();
  expect(readDraft(encode({ title: 'x', embedUrl: 'javascript:alert(1)' }))).toBeNull();
});
