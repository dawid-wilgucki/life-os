import type {
  InvestmentRange,
  MarketChartPoint,
  MarketChartSeries,
  MarketSymbolSearchResult,
} from '@life-os/shared-types';
import type { Env } from '../types';

const GOLD_SYMBOL = 'GOLD_PLN';
const ALLOWED_SYMBOL = /^[A-Z0-9^=._-]{1,24}$/i;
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

async function fetchJson(url: string, timeoutMs = 9000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`http_${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function validDatePoint(date: string, close: number): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0;
}

async function fetchGold(range: InvestmentRange, from?: string, to?: string): Promise<MarketChartSeries> {
  const requestedStart = from ?? (range === 'max' ? '2013-01-02' : startForRange(range));
  const start = requestedStart < '2013-01-02' ? '2013-01-02' : requestedStart;
  const end = to ?? dateOnly(new Date());
  const points: MarketChartPoint[] = [];
  let cursor = new Date(`${start}T00:00:00Z`);

  // NBP caps date windows; keep each request comfortably below the documented limit.
  while (dateOnly(cursor) <= end) {
    const windowEnd = new Date(cursor);
    windowEnd.setUTCDate(windowEnd.getUTCDate() + 89);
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

async function fetchTwelveData(symbol: string, env: Env, range: InvestmentRange, from?: string, to?: string): Promise<MarketChartSeries> {
  if (!env.TWELVE_DATA_API_KEY) throw new Error('twelvedata_not_configured');
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', '1day');
  url.searchParams.set('outputsize', '5000');
  url.searchParams.set('start_date', from ?? startForRange(range));
  if (to) url.searchParams.set('end_date', to);
  url.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);
  return parseTwelveData(symbol, await fetchJson(url.toString()));
}

async function fetchYahoo(symbol: string, range: InvestmentRange): Promise<MarketChartSeries> {
  const yahooRange: Record<InvestmentRange, string> = { '1m': '1mo', '3m': '3mo', '6m': '6mo', '1y': '1y', '3y': '5y', '5y': '5y', max: 'max' };
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range === 'max' ? 'max' : yahooRange[range]}&interval=1d&events=div%2Csplits&includeAdjustedClose=true`;
  const raw = (await fetchJson(url)) as YahooChartResponse;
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
      open: quote.open?.[i] ?? null,
      high: quote.high?.[i] ?? null,
      low: quote.low?.[i] ?? null,
      close,
      adjustedClose: adjusted?.[i] ?? null,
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

export async function fetchMarketSeries(symbol: string, range: InvestmentRange, env: Env, from?: string, to?: string): Promise<MarketChartSeries> {
  const normalized = symbol.trim().toUpperCase();
  if (!ALLOWED_SYMBOL.test(normalized)) throw new Error('invalid_symbol');
  if (normalized === GOLD_SYMBOL) return fetchGold(range, from, to);

  if (env.TWELVE_DATA_API_KEY) {
    try {
      const series = await fetchTwelveData(normalized, env, range, from, to);
      const cutoff = from ?? startForRange(range);
      series.points = series.points.filter((point) => point.date >= cutoff && (!to || point.date <= to));
      if (series.points.length) return series;
    } catch {
      // Basic plans may not cover a selected European listing; Yahoo is the fallback.
    }
  }
  const series = await fetchYahoo(normalized, from ? 'max' : range);
  const cutoff = from ?? startForRange(range);
  series.points = series.points.filter((point) => point.date >= cutoff && (!to || point.date <= to));
  return series;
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
    const url = new URL('https://query1.finance.yahoo.com/v1/finance/search');
    url.searchParams.set('q', q);
    url.searchParams.set('quotesCount', '8');
    url.searchParams.set('newsCount', '0');
    const raw = await fetchJson(url.toString()).catch(() => null) as { quotes?: Array<Record<string, string>> } | null;
    for (const row of raw?.quotes ?? []) {
      if (!row.symbol || out.some((item) => item.symbol.toUpperCase() === row.symbol.toUpperCase())) continue;
      out.push({ symbol: row.symbol, name: row.longname ?? row.shortname ?? row.symbol, exchange: row.exchange ?? row.exchDisp ?? '', currency: row.currency ?? '', source: 'Yahoo Finance' });
    }
  }
  return out.slice(0, 12);
}
