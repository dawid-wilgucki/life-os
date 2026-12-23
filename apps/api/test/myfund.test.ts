import { afterEach, expect, it, vi } from 'vitest';
import { fetchPortfolio } from '../src/lib/myfund';

afterEach(() => vi.unstubAllGlobals());

const respond = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));

it('names the portfolio as requested, because myfund calls every one "Cały Portfel"', async () => {
  respond({ status: { code: '0' }, portfel: { nazwa: 'Cały Portfel', wartosc: '12345.67', waluta: 'PLN', data: '2026-12-23' } });
  expect(await fetchPortfolio('Metale szlachetne', 'key')).toEqual({
    name: 'Metale szlachetne', value: 12345.67, currency: 'PLN', asOf: '2026-12-23', valuePln: 12345.67,
  });
});

it('reports a portfolio that does not exist', async () => {
  respond({ status: { code: '7', text: 'not found' } });
  await expect(fetchPortfolio('Brak', 'key')).rejects.toThrow('portfolio_not_found');
});
