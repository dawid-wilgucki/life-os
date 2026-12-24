import type { MyfundPortfolioSummary, MyfundPortfolioValue } from '@life-os/shared-types';
import type { Env } from '../types';

const API_BASE = 'https://myfund.pl/API/v1/getPortfel.php';
const CACHE_KEY = 'myfund:v1:summary';
/** Same as myfund's own cache, so a shorter one would only repeat old answers. */
const CACHE_SECONDS = 300;
const MAX_PARALLEL = 3;

/** An error whose message is a code that is safe to show; anything else may carry the request URL with the key. */
class MyfundError extends Error {}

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
    if (!response.ok) throw new MyfundError(`http_${response.status}`);
    const result = await response.json() as MyfundResponse;
    const code = String(result.status?.code ?? '');
    if (code !== '0') throw new MyfundError(code === '7' ? 'portfolio_not_found' : 'myfund_api_error');
    const portfolio = result.portfel;
    const value = parseAmount(portfolio?.wartosc);
    const currency = portfolio?.waluta?.trim().toUpperCase();
    if (value == null || !currency) throw new MyfundError('invalid_portfolio_response');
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

/**
 * Portfolio names from the MYFUND_PORTFOLIOS secret: a JSON array, or a plain
 * list, because shells tend to strip the quotes when a secret is piped in.
 */
export function parsePortfolioNames(secret: string | undefined): string[] {
  const text = (secret ?? '').trim();
  let names: unknown[];
  try {
    const parsed: unknown = JSON.parse(text);
    names = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    names = text.replace(/^\[|\]$/g, '').split(/[\n;,]/).map((name) => name.trim().replace(/^["']|["']$/g, ''));
  }
  return [...new Set(names.filter((name) => typeof name === 'string').map((name) => name.trim()).filter(Boolean))];
}

export async function fetchMyfundPortfolios(env: Env): Promise<MyfundPortfolioSummary> {
  const names = parsePortfolioNames(env.MYFUND_PORTFOLIOS);
  const missingSecrets = [...(env.MYFUND_API_KEY ? [] : ['MYFUND_API_KEY']), ...(names.length ? [] : ['MYFUND_PORTFOLIOS'])];
  if (missingSecrets.length) return { configured: false, missingSecrets, portfolios: [], source: null, errors: [] };

  const cached = await env.TOKENS.get<MyfundPortfolioSummary>(CACHE_KEY, 'json').catch(() => null);
  if (cached) return cached;

  const portfolios: MyfundPortfolioValue[] = [];
  const errors: Array<{ name: string; error: string }> = [];
  for (let start = 0; start < names.length; start += MAX_PARALLEL) {
    const batch = names.slice(start, start + MAX_PARALLEL);
    const results = await Promise.allSettled(batch.map((name) => fetchPortfolio(name, env.MYFUND_API_KEY!)));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') portfolios.push(result.value);
      else errors.push({ name: batch[index], error: result.reason instanceof MyfundError ? result.reason.message : 'myfund_unavailable' });
    });
  }

  const currencies = [...new Set(portfolios.map((item) => item.currency).filter((currency) => currency !== 'PLN'))];
  const rates = new Map<string, number | null>(await Promise.all(currencies.map(async (currency) => [currency, await fetchNbpMid(currency)] as const)));
  for (const portfolio of portfolios) {
    if (portfolio.currency !== 'PLN') {
      const rate = rates.get(portfolio.currency);
      portfolio.valuePln = rate == null ? null : portfolio.value * rate;
    }
  }

  const summary: MyfundPortfolioSummary = { configured: true, portfolios, source: 'myfund', errors };
  // Only complete answers are kept, so that "Odśwież" retries a failed portfolio at once.
  if (!errors.length && portfolios.every((item) => item.valuePln != null)) {
    await env.TOKENS.put(CACHE_KEY, JSON.stringify(summary), { expirationTtl: CACHE_SECONDS })
      .catch(() => console.warn('myfund cache write failed'));
  }
  return summary;
}
