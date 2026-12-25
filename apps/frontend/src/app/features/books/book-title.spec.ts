import { expect, it } from 'vitest';
import { titleFromFileName } from './book-title';

it('drops the extension and underscores', () => {
  expect(titleFromFileName('Pan_Tadeusz.pdf')).toBe('Pan Tadeusz');
  expect(titleFromFileName('Lalka__tom_1.EPUB')).toBe('Lalka tom 1');
  expect(titleFromFileName('W pustyni i w puszczy.v2.mobi')).toBe('W pustyni i w puszczy.v2');
});

it('drops bracketed site names', () => {
  expect(titleFromFileName('Solaris (z-lib.org).epub')).toBe('Solaris');
  expect(titleFromFileName('Solaris_(Stanisław_Lem)_(Z-Library).epub')).toBe('Solaris (Stanisław Lem)');
  expect(titleFromFileName('[www.ebooki.pl] Lalka {1lib.sk, z-library.sk}.pdf')).toBe('Lalka');
  expect(titleFromFileName('Lalka - (docer.pl).pdf')).toBe('Lalka');
  expect(titleFromFileName("Lalka (Anna’s Archive).pdf")).toBe('Lalka');
});

it('keeps other brackets', () => {
  expect(titleFromFileName('Potop (tom 1).pdf')).toBe('Potop (tom 1)');
  expect(titleFromFileName('Hobbit (J.R.R. Tolkien) [wyd.2].epub')).toBe('Hobbit (J.R.R. Tolkien) [wyd.2]');
});

it('never returns an empty title for a real name', () => {
  expect(titleFromFileName('(z-lib.org).pdf')).toBe('(z-lib.org)');
});
