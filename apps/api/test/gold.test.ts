import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GoldOffersUnavailableError, checkGold } from '../src/lib/gold';

const product = (title: string, overSpot: number, grams?: number) => ({
  id: 1, title, slug: title.toLowerCase().replace(/\W+/g, '-'), price: 1000, over_spot: overSpot,
  weight: grams === undefined ? null : { mapping_to_gram: grams }, buy_offers_data: null,
});
const page = (data: unknown[], next: number | null = null) =>
  Response.json({ status: 'success', data, meta: { has_more: next !== null, next_offset: next } });

const numi = vi.fn<(offset: string) => Promise<Response>>();
beforeEach(() => {
  numi.mockReset();
  vi.stubGlobal('fetch', async (url: string) =>
    url.includes('nbp.pl') ? Response.json([{ data: '2026-12-23', cena: 500 }]) : numi(new URL(url).searchParams.get('offset')!));
});
afterEach(() => vi.unstubAllGlobals());

it('takes the weight from the API, where titles mislead or say nothing', async () => {
  numi.mockResolvedValue(page([product('Sztabka 25x1g złota', 1, 25), product('Moneta 20 dolarów', 2, 30.09), product('Sztabka 2 g', 3)]));
  const { offers } = await checkGold(20000, null);
  expect(offers.map((offer) => offer.grams)).toEqual([25, 30.09, 2]);
  expect(offers[2].premiumVsNbpPct).toBe(0);
});

it('reports an outage instead of an empty list', async () => {
  numi.mockResolvedValue(new Response('', { status: 503 }));
  await expect(checkGold(700, null)).rejects.toBeInstanceOf(GoldOffersUnavailableError);
  numi.mockRejectedValue(new Error('timeout'));
  await expect(checkGold(700, null)).rejects.toBeInstanceOf(GoldOffersUnavailableError);
});

it('returns an empty list when nothing matches', async () => {
  numi.mockResolvedValue(page([]));
  expect(await checkGold(1, null)).toMatchObject({ count: 0, offers: [] });
});

it('keeps the first page and says so when a later one fails', async () => {
  numi.mockImplementation(async (offset) => (offset === '0' ? page([product('A', 1, 1)], 100) : new Response('', { status: 500 })));
  expect(await checkGold(2000, null)).toMatchObject({ count: 1, partial: true });
});

it('reads as many pages as the premium limit needs', async () => {
  numi.mockImplementation(async (offset) => (offset === '0' ? page([product('A', 12, 1)], 100) : page([product('B', 14, 1), product('C', 16, 1)])));
  expect((await checkGold(2000, null)).offers.map((offer) => offer.title)).toEqual(['A']);
  expect((await checkGold(2000, 15)).offers.map((offer) => offer.title)).toEqual(['A', 'B']);
});
