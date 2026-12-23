import type {
  InvestmentRange,
  MarketChartPoint,
  MarketChartResponse,
  MarketChartSeries,
  MarketSymbolSearchResult,
} from '@life-os/shared-types';
import type { Env } from '../types';

const GOLD_SYMBOL = 'GOLD_PLN';
const ALLOWED_SYMBOL = /^[A-Z0-9^=._-]{1,24}$/i;
/** Yahoo answers HTTP 429 to requests without a browser-like User-Agent, however few there are. */
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
/** First gold quote published by NBP's API. */
const NBP_FIRST_QUOTE = '2013-01-02';
/** NBP rejects gold windows longer than 367 days. */
const NBP_WINDOW_DAYS = 360;
/** Cached history is served as-is for this long, then refreshed. */
const CACHE_FRESH_MS = 6 * 3600 * 1000;
/** ...and kept this long as a fallback for provider outages. */
const CACHE_KEEP_SECONDS = 7 * 24 * 3600;
const PERIOD_MONTHS: Record<InvestmentRange, number | null> = {
  '1m': 1,
  '3m': 3,
  '6m': 6,
  '1y': 12,
  '3y': 36,
  '5y': 60,
  max: null,
};

interface YahooChartResponse {
  chart?: { result?: Array<{
    timestamp?: number[];
    indicators?: {
      quote?: Array<{ open?: Array<number | null>; high?: Array<number | null>; low?: Array<number | null>; close?: Array<number | null>; volume?: Array<number | null> }>;
      adjclose?: Array<{ adjclose?: Array<number | null> }>;
    };
    meta?: { currency?: string; longName?: string; shortName?: string; symbol?: string };
  }>; error?: { description?: string } | null };
}

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startForRange(range: InvestmentRange): string {
  const months = PERIOD_MONTHS[range];
  if (months === null) return '2000-01-01';
  const date = new Date();
  date.setUTCDate(1);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCMonth(date.getUTCMonth() - months);
  return dateOnly(date);
}

async function fetchJson(url: string, headers: Record<string, string> = {}, timeoutMs = 9000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json', ...headers } });
    if (!response.ok) throw new Error(`http_${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Yahoo sends float32 noise (127.45999908447266); trimming it halves the payload. */
function round(value: number | null | undefined): number | null {
  return value == null ? null : Math.round(value * 1e5) / 1e5;
}

/** GET a Yahoo path, trying the second host when the first is throttled, down or times out. */
async function fetchYahooJson(path: string): Promise<unknown> {
  let lastError: unknown;
  for (const host of YAHOO_HOSTS) {
    try {
      return await fetchJson(`https://${host}${path}`, { 'User-Agent': BROWSER_USER_AGENT });
    } catch (error) {
      lastError = error;
      const status = /^http_(\d+)$/.exec(error instanceof Error ? error.message : '')?.[1];
      // A definite client error (e.g. 404 for an unknown symbol) will not change on another host.
      if (status && status !== '429' && Number(status) < 500) break;
    }
  }
  throw lastError;
}

function validDatePoint(date: string, close: number): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0;
}

async function fetchGold(range: InvestmentRange): Promise<MarketChartSeries> {
  const requestedStart = startForRange(range);
  const start = requestedStart < NBP_FIRST_QUOTE ? NBP_FIRST_QUOTE : requestedStart;
  const end = dateOnly(new Date());
  const points: MarketChartPoint[] = [];
  let cursor = new Date(`${start}T00:00:00Z`);

  while (dateOnly(cursor) <= end) {
    const windowEnd = new Date(cursor);
    windowEnd.setUTCDate(windowEnd.getUTCDate() + NBP_WINDOW_DAYS - 1);
    const to = dateOnly(windowEnd) < end ? dateOnly(windowEnd) : end;
    const from = dateOnly(cursor);
    const url = `https://api.nbp.pl/api/cenyzlota/${from}/${to}/?format=json`;
    const raw = await fetchJson(url).catch(async (error) => {
      // NBP responds 404 if a chosen window contains no quote. Other windows still load.
      if (String(error).includes('http_404')) return [];
      throw error;
    });
    if (Array.isArray(raw)) {
      for (const row of raw as Array<{ data?: string; cena?: number }>) {
        if (row.data && Number.isFinite(row.cena) && row.cena! > 0) {
          points.push({ date: row.data, open: null, high: null, low: null, close: row.cena!, adjustedClose: row.cena!, volume: null });
        }
      }
    }
    cursor = new Date(`${to}T00:00:00Z`);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (points.length === 0) throw new Error('nbp_no_history');
  return { symbol: GOLD_SYMBOL, name: 'Złoto · NBP', currency: 'PLN', unit: 'PLN/g', source: 'NBP', delayed: true, points };
}

function parseTwelveData(symbol: string, raw: unknown): MarketChartSeries {
  const data = raw as { meta?: { currency?: string; exchange?: string; name?: string; symbol?: string }; values?: Array<Record<string, string>>; status?: string; message?: string };
  if (!Array.isArray(data.values) || data.status === 'error') throw new Error(data.message ?? 'twelvedata_no_data');
  const points = data.values.map((row): MarketChartPoint | null => {
    const close = Number(row.close);
    const date = row.datetime?.slice(0, 10);
    if (!date || !validDatePoint(date, close)) return null;
    const num = (key: string) => Number.isFinite(Number(row[key])) ? Number(row[key]) : null;
    return { date, open: num('open'), high: num('high'), low: num('low'), close, adjustedClose: null, volume: num('volume') };
  }).filter((row): row is MarketChartPoint => row !== null).sort((a, b) => a.date.localeCompare(b.date));
  if (!points.length) throw new Error('twelvedata_no_data');
  return { symbol, name: data.meta?.name ?? data.meta?.symbol ?? symbol, currency: data.meta?.currency ?? 'USD', source: 'Twelve Data', delayed: true, points };
}

async function fetchTwelveData(symbol: string, env: Env, range: InvestmentRange): Promise<MarketChartSeries> {
  if (!env.TWELVE_DATA_API_KEY) throw new Error('twelvedata_not_configured');
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', '1day');
  url.searchParams.set('outputsize', '5000');
  url.searchParams.set('start_date', startForRange(range));
  url.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);
  return parseTwelveData(symbol, await fetchJson(url.toString()));
}

async function fetchYahoo(symbol: string, range: InvestmentRange): Promise<MarketChartSeries> {
  // Explicit dates, because `range=max` silently degrades to monthly candles.
  const period1 = Date.parse(`${startForRange(range)}T00:00:00Z`) / 1000;
  const period2 = Math.floor(Date.now() / 1000);
  const raw = (await fetchYahooJson(
    `/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d&events=div%2Csplits&includeAdjustedClose=true`,
  )) as YahooChartResponse;
  const result = raw.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  const adjusted = result?.indicators?.adjclose?.[0]?.adjclose;
  if (!timestamps || !quote?.close) throw new Error(raw.chart?.error?.description ?? 'yahoo_no_data');
  const points = timestamps.map((stamp, i): MarketChartPoint | null => {
    const close = quote.close?.[i];
    if (close == null || !Number.isFinite(close) || close <= 0) return null;
    return {
      date: dateOnly(new Date(stamp * 1000)),
      open: round(quote.open?.[i]),
      high: round(quote.high?.[i]),
      low: round(quote.low?.[i]),
      close: round(close)!,
      adjustedClose: round(adjusted?.[i]),
      volume: quote.volume?.[i] ?? null,
    };
  }).filter((row): row is MarketChartPoint => row !== null).sort((a, b) => a.date.localeCompare(b.date));
  if (!points.length) throw new Error('yahoo_no_data');
  return {
    symbol,
    name: result?.meta?.longName ?? result?.meta?.shortName ?? symbol,
    currency: result?.meta?.currency ?? 'USD',
    source: 'Yahoo Finance',
    delayed: true,
    points,
  };
}

/** Full history for `range` from whichever provider has it. */
async function fetchFromProviders(symbol: string, range: InvestmentRange, env: Env): Promise<MarketChartSeries> {
  if (symbol === GOLD_SYMBOL) return fetchGold(range);
  if (env.TWELVE_DATA_API_KEY) {
    try {
      return await fetchTwelveData(symbol, env, range);
    } catch {
      // Basic plans may not cover a selected European listing; Yahoo is the fallback.
    }
  }
  return fetchYahoo(symbol, range);
}

/** A serialized MarketChartSeries, kept as text so cache hits cost no JSON work. */
interface SeriesJson {
  json: string;
  /** Older than CACHE_FRESH_MS, returned only because the provider is failing. */
  stale: boolean;
}

/** Provider history through KV; an outage falls back to the last stored copy. */
async function loadHistory(symbol: string, range: InvestmentRange, env: Env): Promise<SeriesJson> {
  const key = `market:v1:${symbol}:${range}`;
  const cached = await env.TOKENS.getWithMetadata<{ fetchedAt: number }>(key).catch(() => null);
  if (cached?.value && Date.now() - (cached.metadata?.fetchedAt ?? 0) < CACHE_FRESH_MS) {
    return { json: cached.value, stale: false };
  }
  try {
    const json = JSON.stringify(await fetchFromProviders(symbol, range, env));
    // A failed cache write (e.g. the daily KV quota) must not hide data we already have.
    await env.TOKENS.put(key, json, { expirationTtl: CACHE_KEEP_SECONDS, metadata: { fetchedAt: Date.now() } })
      .catch((error) => console.warn('market cache write failed', String(error)));
    return { json, stale: false };
  } catch (error) {
    if (cached?.value) return { json: cached.value, stale: true };
    throw error;
  }
}

/** Shortest preset range that reaches back to `from`. */
function rangeCovering(from: string): InvestmentRange {
  const ranges = Object.keys(PERIOD_MONTHS) as InvestmentRange[];
  return ranges.find((range) => startForRange(range) <= from) ?? 'max';
}

async function loadSeries(symbol: string, range: InvestmentRange, env: Env, from?: string, to?: string): Promise<SeriesJson> {
  if (!ALLOWED_SYMBOL.test(symbol)) throw new Error('invalid_symbol');
  const history = await loadHistory(symbol, from ? rangeCovering(from) : range, env);
  if (!from && !to) return history;

  const series = JSON.parse(history.json) as MarketChartSeries;
  const points = series.points.filter((point) => (!from || point.date >= from) && (!to || point.date <= to));
  if (!points.length) throw new Error('no_data_for_range');
  return { json: JSON.stringify({ ...series, points }), stale: history.stale };
}

/**
 * Serialized MarketChartResponse for the given symbols; one failing symbol does
 * not affect the others. Workers Free allows 10 ms of CPU per request and one
 * uncached symbol takes a good part of it, so the SPA asks for one at a time.
 */
export async function marketSeriesBody(
  symbols: string[],
  range: InvestmentRange,
  env: Env,
  from?: string,
  to?: string,
): Promise<{ body: string; ok: boolean }> {
  const series: string[] = [];
  const stale: string[] = [];
  const errors: MarketChartResponse['errors'] = [];
  for (const symbol of symbols) {
    try {
      const result = await loadSeries(symbol, range, env, from, to);
      series.push(result.json);
      if (result.stale) stale.push(symbol);
    } catch (error) {
      errors.push({ symbol, error: error instanceof Error ? error.message : 'market_data_unavailable' });
    }
  }
  return {
    body: `{"series":[${series.join(',')}],"errors":${JSON.stringify(errors)},"stale":${JSON.stringify(stale)}}`,
    ok: series.length > 0,
  };
}

export async function searchMarketSymbols(query: string, env: Env): Promise<MarketSymbolSearchResult[]> {
  const q = query.trim().slice(0, 40);
  if (q.length < 1) return [];
  const out: MarketSymbolSearchResult[] = [];
  if (env.TWELVE_DATA_API_KEY) {
    const url = new URL('https://api.twelvedata.com/symbol_search');
    url.searchParams.set('symbol', q);
    url.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);
    const raw = await fetchJson(url.toString()).catch(() => null) as { data?: Array<Record<string, string>> } | null;
    for (const row of raw?.data ?? []) {
      if (!row.symbol) continue;
      out.push({ symbol: row.symbol, name: row.instrument_name ?? row.symbol, exchange: row.exchange ?? '', currency: row.currency ?? '', source: 'Twelve Data' });
    }
  }
  if (out.length < 8) {
    const params = new URLSearchParams({ q, quotesCount: '8', newsCount: '0' });
    const raw = await fetchYahooJson(`/v1/finance/search?${params}`).catch(() => null) as { quotes?: Array<Record<string, string>> } | null;
    for (const row of raw?.quotes ?? []) {
      if (!row.symbol || out.some((item) => item.symbol.toUpperCase() === row.symbol.toUpperCase())) continue;
      out.push({ symbol: row.symbol, name: row.longname ?? row.shortname ?? row.symbol, exchange: row.exchange ?? row.exchDisp ?? '', currency: row.currency ?? '', source: 'Yahoo Finance' });
    }
  }
  return out.slice(0, 12);
}
