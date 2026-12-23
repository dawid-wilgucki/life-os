import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketChartResponse } from '@life-os/shared-types';
import { marketSeriesBody, searchMarketSymbols } from '../src/lib/market-data';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

const NOW = new Date('2026-12-24T10:00:00Z');
const day = (date: string) => Date.parse(`${date}T08:00:00Z`) / 1000;
const yahoo = (dates: string[]) =>
  Response.json({
    chart: {
      result: [{
        timestamp: dates.map(day),
        indicators: {
          quote: [{ close: dates.map((_, i) => 100.45999908447266 + i) }],
          adjclose: [{ adjclose: dates.map((_, i) => 100 + i) }],
        },
        meta: { currency: 'USD', longName: 'Test ETF' },
      }],
    },
  });

let env: Env;
let store: ReturnType<typeof fakeKv>['store'];
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const load = async (...args: [string[], '1y' | 'max', string?, string?]) => {
  const { body, ok } = await marketSeriesBody(args[0], args[1], env, args[2], args[3]);
  return { ...(JSON.parse(body) as MarketChartResponse), ok };
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const fake = fakeKv();
  store = fake.store;
  env = { TOKENS: fake.kv } as Env;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Yahoo requests', () => {
  it('identifies as a browser, which Yahoo requires, for quotes and for search', async () => {
    fetchMock.mockImplementation(async () => yahoo(['2026-12-22']));
    await load(['IWDA.L'], '1y');
    await searchMarketSymbols('iusq', env);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>)['User-Agent']).toMatch(/^Mozilla\/5\.0/);
    }
  });

  it('asks for explicit dates so that long ranges stay daily', async () => {
    fetchMock.mockImplementation(async () => yahoo(['2026-12-22']));
    await load(['IWDA.L'], 'max');
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.get('range')).toBeNull();
    expect(url.searchParams.get('period1')).toBe(String(Date.parse('2000-01-01T00:00:00Z') / 1000));
  });

  it('retries a throttled request on the second host', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429 })).mockResolvedValueOnce(yahoo(['2026-12-22']));
    const result = await load(['IWDA.L'], '1y');
    expect(result.series[0].points).toEqual([
      { date: '2026-12-22', open: null, high: null, low: null, close: 100.46, adjustedClose: 100, volume: null },
    ]);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).host)).toEqual(['query1.finance.yahoo.com', 'query2.finance.yahoo.com']);
  });

  it('does not retry an unknown symbol, and still returns the others', async () => {
    fetchMock.mockImplementation(async (url) => (url.includes('BAD') ? new Response('', { status: 404 }) : yahoo(['2026-12-22'])));
    const result = await load(['BAD.L', 'IWDA.L'], '1y');
    expect(result.errors).toEqual([{ symbol: 'BAD.L', error: 'http_404' }]);
    expect(result.series.map((item) => item.symbol)).toEqual(['IWDA.L']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('history cache', () => {
  it('serves fresh history without calling the provider', async () => {
    fetchMock.mockImplementation(async () => yahoo(['2026-12-22']));
    await load(['IWDA.L'], '1y');
    vi.setSystemTime(NOW.getTime() + 5 * 3600_000);
    expect((await load(['IWDA.L'], '1y')).stale).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to old history, marked stale, while the provider is down', async () => {
    fetchMock.mockImplementationOnce(async () => yahoo(['2026-12-22']));
    await load(['IWDA.L'], '1y');
    vi.setSystemTime(NOW.getTime() + 7 * 3600_000);
    fetchMock.mockImplementation(async () => new Response('', { status: 429 }));
    const result = await load(['IWDA.L'], '1y');
    expect(result.stale).toEqual(['IWDA.L']);
    expect(result.series[0].points).toHaveLength(1);
  });

  it('reports the error when nothing was ever cached', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 429 }));
    const result = await load(['IWDA.L'], '1y');
    expect(result).toMatchObject({ ok: false, series: [], errors: [{ symbol: 'IWDA.L', error: 'http_429' }] });
    expect(store.size).toBe(0);
  });

  it('returns data even when the cache cannot be written', async () => {
    env.TOKENS.put = async () => { throw new Error('KV put() limit exceeded'); };
    fetchMock.mockImplementation(async () => yahoo(['2026-12-22']));
    expect((await load(['IWDA.L'], '1y')).ok).toBe(true);
  });
});

describe('custom dates', () => {
  it('cuts the window out of the shortest range that covers it', async () => {
    fetchMock.mockImplementation(async () => yahoo(['2026-10-30', '2026-11-02', '2026-12-01', '2026-12-22']));
    const result = await load(['IWDA.L'], 'max', '2026-10-31', '2026-12-01');
    expect(result.series[0].points.map((point) => point.date)).toEqual(['2026-11-02', '2026-12-01']);
    expect([...store.keys()]).toEqual(['market:v1:IWDA.L:3m']);
  });

  it('says so when the window has no quotes', async () => {
    fetchMock.mockImplementation(async () => yahoo(['2026-12-22']));
    expect((await load(['IWDA.L'], '1y', '2026-12-01', '2026-12-05')).errors).toEqual([{ symbol: 'IWDA.L', error: 'no_data_for_range' }]);
  });
});

it('loads the whole gold history within the free plan\'s 50 subrequests', async () => {
  fetchMock.mockImplementation(async (url) => {
    const [from, to] = url.match(/\d{4}-\d{2}-\d{2}/g)!;
    expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBeLessThan(367);
    return Response.json([{ data: from, cena: 200 }]);
  });
  const result = await load(['GOLD_PLN'], 'max');
  expect(result.series[0].points[0].date).toBe('2013-01-02');
  expect(fetchMock.mock.calls.length).toBeLessThan(20);
  expect(fetchMock.mock.calls.at(-1)![0]).toContain('/2026-12-24/');
});
