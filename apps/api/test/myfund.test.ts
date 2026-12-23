import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMyfundPortfolios, fetchPortfolio, parsePortfolioNames } from '../src/lib/myfund';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

const fetchMock = vi.fn<(url: string) => Promise<Response>>();
const answer = (value: string, currency = 'PLN') =>
  Response.json({ status: { code: '0' }, portfel: { nazwa: 'Cały Portfel', wartosc: value, waluta: currency, data: '2026-12-23' } });
const requested = () => fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('portfel'));

let env: Env;
beforeEach(() => {
  env = { TOKENS: fakeKv().kv, MYFUND_API_KEY: 'secret-key', MYFUND_PORTFOLIOS: '["Testowy A","Testowy B"]' } as Env;
  env.TOKENS.get = (async (key: string) => JSON.parse((await env.TOKENS.getWithMetadata(key)).value ?? 'null')) as never;
  fetchMock.mockReset().mockImplementation(async () => answer('100'));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('fetchPortfolio', () => {
  it('names the portfolio as requested, because myfund calls every one "Cały Portfel"', async () => {
    fetchMock.mockResolvedValue(answer('12345.67'));
    expect(await fetchPortfolio('Testowy A', 'key')).toEqual({
      name: 'Testowy A', value: 12345.67, currency: 'PLN', asOf: '2026-12-23', valuePln: 12345.67,
    });
  });

  it.each([['1 234,56', 1234.56], ['1,234.56', 1234.56], ['0', 0]])('reads the amount %s', async (text, value) => {
    fetchMock.mockResolvedValue(answer(text));
    expect((await fetchPortfolio('Testowy A', 'key')).value).toBe(value);
  });
});

describe('parsePortfolioNames', () => {
  it.each([
    ['["Testowy A","Dom, ogród"]', ['Testowy A', 'Dom, ogród']],
    ['\uFEFF[Testowy A,Testowy B]\r\n', ['Testowy A', 'Testowy B']],
    ['Testowy A\nTestowy B\n', ['Testowy A', 'Testowy B']],
    ['Testowy A', ['Testowy A']],
    ['["Testowy A"," Testowy A ",5,""]', ['Testowy A']],
    ['', []],
    [undefined, []],
  ])('reads %j', (secret, names) => expect(parsePortfolioNames(secret)).toEqual(names));
});

describe('fetchMyfundPortfolios', () => {
  it('says which secret is missing, without calling myfund', async () => {
    env.MYFUND_PORTFOLIOS = undefined;
    expect(await fetchMyfundPortfolios(env)).toMatchObject({ configured: false, missingSecrets: ['MYFUND_PORTFOLIOS'] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers from the cache the second time', async () => {
    const first = await fetchMyfundPortfolios(env);
    expect(await fetchMyfundPortfolios(env)).toEqual(first);
    expect(requested()).toEqual(['Testowy A', 'Testowy B']);
  });

  it('returns the working portfolios, never leaks the key, and retries after a failure', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.includes('Testowy+B')) throw new Error(`cannot reach ${url}`);
      return answer('100');
    });
    const result = await fetchMyfundPortfolios(env);
    expect(result.portfolios.map((item) => item.name)).toEqual(['Testowy A']);
    expect(result.errors).toEqual([{ name: 'Testowy B', error: 'myfund_unavailable' }]);
    expect(JSON.stringify(result)).not.toContain('secret-key');
    await fetchMyfundPortfolios(env);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('asks for at most three portfolios at a time and keeps their order', async () => {
    env.MYFUND_PORTFOLIOS = JSON.stringify(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    let running = 0;
    let peak = 0;
    fetchMock.mockImplementation(async () => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return answer('1');
    });
    expect((await fetchMyfundPortfolios(env)).portfolios.map((item) => item.name).join('')).toBe('ABCDEFG');
    expect(peak).toBe(3);
  });

  it('converts foreign currency with the NBP rate', async () => {
    env.MYFUND_PORTFOLIOS = 'Testowy A';
    fetchMock.mockImplementation(async (url) => (url.includes('nbp.pl') ? Response.json({ rates: [{ mid: 4 }] }) : answer('100', 'EUR')));
    expect((await fetchMyfundPortfolios(env)).portfolios[0]).toMatchObject({ value: 100, currency: 'EUR', valuePln: 400 });
  });
});
