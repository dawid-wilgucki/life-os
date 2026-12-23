import type { MyfundPortfolioValue } from '@life-os/shared-types';
import type { Env } from '../types';

const API_BASE = 'https://myfund.pl/API/v1/getPortfel.php';
const PORTFOLIOS = [
  'Portfel długoterminowy - Dariusz',
  'Portfel-Dawid W',
  'Portfel umiarkowany - Anna Wilgucka',
  'Portfelk kwartalny według Piotra Cymcyka',
  'Portfel-samochód',
  'GEM- Dariusz Wilgucki',
  'Metale szlachetne',
];

interface MyfundResponse {
  status?: { code?: number | string; text?: string };
  portfel?: { nazwa?: string; wartosc?: number | string; waluta?: string; data?: string };
}

function parseAmount(value: number | string | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let normalized = value.trim().replace(/[\s\u00a0\u202f]/g, '').replace(/^\+/, '');
  if (!normalized) return null;
  if (normalized.includes(',') && !normalized.includes('.')) normalized = normalized.replace(',', '.');
  else normalized = normalized.replace(/,/g, '');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseDate(value?: string): string {
  if (value && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

export async function fetchPortfolio(name: string, apiKey: string): Promise<MyfundPortfolioValue> {
  const url = new URL(API_BASE);
  url.searchParams.set('portfel', name);
  url.searchParams.set('apiKey', apiKey);
  url.searchParams.set('format', 'json');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(url.toString(), { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`http_${response.status}`);
    const result = await response.json() as MyfundResponse;
    const code = String(result.status?.code ?? '');
    if (code !== '0') throw new Error(code === '7' ? 'portfolio_not_found' : 'myfund_api_error');
    const portfolio = result.portfel;
    const value = parseAmount(portfolio?.wartosc);
    const currency = portfolio?.waluta?.trim().toUpperCase();
    if (value == null || !currency) throw new Error('invalid_portfolio_response');
    // myfund reports nazwa = "Cały Portfel" for every portfolio, so use the name we asked for.
    return { name, value, currency, asOf: parseDate(portfolio?.data), valuePln: currency === 'PLN' ? value : null };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNbpMid(currency: string): Promise<number | null> {
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`https://api.nbp.pl/api/exchangerates/rates/a/${currency.toLowerCase()}/?format=json`, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const data = await response.json() as { rates?: Array<{ mid?: number }> };
    const mid = data.rates?.[0]?.mid;
    return typeof mid === 'number' && Number.isFinite(mid) && mid > 0 ? mid : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMyfundPortfolios(env: Env): Promise<{
  configured: boolean;
  portfolios: MyfundPortfolioValue[];
  source: 'myfund' | null;
  errors: Array<{ name: string; error: string }>;
}> {
  if (!env.MYFUND_API_KEY) return { configured: false, portfolios: [], source: null, errors: [] };

  const results = await Promise.allSettled(PORTFOLIOS.map((name) => fetchPortfolio(name, env.MYFUND_API_KEY!)));
  const portfolios = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const errors = results.flatMap((result, index) => result.status === 'rejected'
    ? [{ name: PORTFOLIOS[index], error: result.reason instanceof Error ? result.reason.message : 'myfund_api_error' }]
    : []);

  const currencies = [...new Set(portfolios.map((item) => item.currency).filter((currency) => currency !== 'PLN'))];
  const rates = new Map<string, number | null>(await Promise.all(currencies.map(async (currency) => [currency, await fetchNbpMid(currency)] as const)));
  for (const portfolio of portfolios) {
    if (portfolio.currency !== 'PLN') {
      const rate = rates.get(portfolio.currency);
      portfolio.valuePln = rate == null ? null : portfolio.value * rate;
    }
  }

  return { configured: true, portfolios, source: 'myfund', errors };
}
