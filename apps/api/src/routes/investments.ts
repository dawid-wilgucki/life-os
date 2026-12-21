import { Hono } from 'hono';
import type {
  GemRunResult,
  GemStatus,
  GoldAnalysisResult,
  GoldCheckResult,
  GoldOffer,
  GoldStatus,
} from '@life-os/shared-types';
import type { AppContext } from '../types';
import { requireAuth } from '../middleware/auth';
import { checkGold } from '../lib/gold';
import { runGemMomentum } from '../lib/gem';
import { geminiGenerate } from '../lib/gemini';
import { fetchMarketSeries, searchMarketSymbols } from '../lib/market-data';
import { createSupabase } from '../lib/supabase';
import { fetchMyfundPortfolios } from '../lib/myfund';
import type { InvestmentChartPreferences, InvestmentRange, InvestmentPreset } from '@life-os/shared-types';

const GEM_URL = 'https://gem-strategy.dawidwilgucki9.workers.dev/status';

const OZ_TO_GRAMS = 31.1035;

export const investmentsRouter = new Hono<AppContext>();
investmentsRouter.use('*', requireAuth);

const DEFAULT_CHART_PREFERENCES: InvestmentChartPreferences = {
  activePreset: 'gold',
  range: '1y',
  chartType: 'line',
  normalized: false,
  showSma20: false,
  showSma50: false,
  customFrom: undefined,
  customTo: undefined,
  selectedSymbols: {
    gold: ['GOLD_PLN'],
    'long-term': ['IUSQ.DE'],
    gem: ['IWDA.L', 'CNDX.L', 'EIMI.L', 'CBU0.L', 'IB01.L'],
    portfolios: [],
  },
};

const VALID_PRESETS: InvestmentPreset[] = ['gold', 'long-term', 'gem', 'portfolios'];
const VALID_RANGES: InvestmentRange[] = ['1m', '3m', '6m', '1y', '3y', '5y', 'max'];

function parseChartPreferences(value: unknown): InvestmentChartPreferences | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<InvestmentChartPreferences>;
  if (!VALID_PRESETS.includes(raw.activePreset as InvestmentPreset)) return null;
  if (!VALID_RANGES.includes(raw.range as InvestmentRange)) return null;
  if (raw.chartType !== 'line' && raw.chartType !== 'candlestick') return null;
  if (typeof raw.normalized !== 'boolean' || typeof raw.showSma20 !== 'boolean' || typeof raw.showSma50 !== 'boolean') return null;
  if (!raw.selectedSymbols || typeof raw.selectedSymbols !== 'object') return null;
  for (const date of [raw.customFrom, raw.customTo]) {
    if (date != null && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))) return null;
  }
  const selectedSymbols = {} as InvestmentChartPreferences['selectedSymbols'];
  for (const preset of VALID_PRESETS) {
    const list = raw.selectedSymbols[preset];
    if (!Array.isArray(list) || list.length > 15 || list.some((symbol) => typeof symbol !== 'string' || symbol.length > 24)) return null;
    selectedSymbols[preset] = [...new Set(list.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
  }
  return { ...raw, selectedSymbols } as InvestmentChartPreferences;
}

// GET /market/series?symbols=IUSQ.DE,IWDA.L&range=1y
investmentsRouter.get('/market/series', async (c) => {
  const symbols = [...new Set((c.req.query('symbols') ?? '').split(',').map((item) => item.trim().toUpperCase()).filter(Boolean))];
  if (symbols.length < 1 || symbols.length > 15) return c.json({ error: 'invalid_symbols' }, 400);
  const range = (c.req.query('range') ?? '1y') as InvestmentRange;
  if (!VALID_RANGES.includes(range)) return c.json({ error: 'invalid_range' }, 400);
  const from = c.req.query('from');
  const to = c.req.query('to');
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) || (from && to && from > to)) {
    return c.json({ error: 'invalid_date_range' }, 400);
  }

  const cache = caches.default;
  const cacheRequest = new Request(c.req.url, { method: 'GET' });
  const cached = await cache.match(cacheRequest);
  if (cached) return cached;

  const results = await Promise.allSettled(symbols.map((symbol) => fetchMarketSeries(symbol, range, c.env, from, to)));
  const series = results.flatMap((result) => result.status === 'fulfilled' && result.value.points.length ? [result.value] : []);
  const errors = results.flatMap((result, index) => result.status === 'rejected' || (result.status === 'fulfilled' && result.value.points.length === 0)
    ? [{ symbol: symbols[index], error: result.status === 'rejected' ? (result.reason instanceof Error ? result.reason.message : 'market_data_unavailable') : 'no_data_for_range' }]
    : []);
  const response = c.json({ series, errors }, series.length ? 200 : 502);
  response.headers.set('Cache-Control', 'public, max-age=60, s-maxage=900');
  if (series.length) c.executionCtx.waitUntil(cache.put(cacheRequest, response.clone()));
  return response;
});

// GET /market/search?q=IUSQ
investmentsRouter.get('/market/search', async (c) => {
  const query = c.req.query('q') ?? '';
  if (query.trim().length > 40) return c.json({ error: 'query_too_long' }, 400);
  return c.json({ results: await searchMarketSymbols(query, c.env) });
});

// User settings are kept in Supabase; the SPA also has a local fallback for
// first-run environments before migration 0017 has been applied.
investmentsRouter.get('/chart-preferences', async (c) => {
  const { data, error } = await createSupabase(c.env)
    .from('investment_chart_preferences')
    .select('preferences')
    .eq('id', 'default')
    .maybeSingle();
  if (error) return c.json({ error: 'preferences_unavailable' }, 503);
  if (!data?.preferences) return c.json({ error: 'preferences_not_saved' }, 404);
  const preferences = parseChartPreferences(data?.preferences) ?? DEFAULT_CHART_PREFERENCES;
  return c.json(preferences);
});

investmentsRouter.put('/chart-preferences', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const preferences = parseChartPreferences(raw);
  if (!preferences) return c.json({ error: 'invalid_preferences' }, 400);
  const { error } = await createSupabase(c.env)
    .from('investment_chart_preferences')
    .upsert({ id: 'default', preferences, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) return c.json({ error: 'preferences_unavailable' }, 503);
  return c.json(preferences);
});

// Read-only myfund summary; API credentials never leave the Worker.
investmentsRouter.get('/myfund/summary', async (c) => {
  const summary = await fetchMyfundPortfolios(c.env);
  if (summary.configured && summary.portfolios.length === 0) return c.json(summary, 502);
  return c.json(summary);
});

async function fetchJson(url: string, timeoutMs = 5000): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// GET /api/investments/gold — real-time price from NBP (PLN/g and PLN/oz).
investmentsRouter.get('/gold', async (c) => {
  const raw = (await fetchJson('https://api.nbp.pl/api/cenyzlota/?format=json')) as
    | { data: string; cena: number }[]
    | null;
  if (!Array.isArray(raw) || raw.length === 0) {
    return c.json({ error: 'nbp_unavailable' }, 503);
  }
  const pricePerGram = raw[0].cena;
  const status: GoldStatus = {
    pricePerGram,
    pricePerOz: Number((pricePerGram * OZ_TO_GRAMS).toFixed(2)),
    date: raw[0].data,
  };
  return c.json(status);
});

// GET /api/investments/gem — proxy to gem-strategy /status (mock if unavailable).
investmentsRouter.get('/gem', async (c) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = (await fetchJson(GEM_URL)) as any;
  const GEM_MOCK: GemStatus = {
    ranking: [
      { ticker: 'SPY', score: 0.82 },
      { ticker: 'QQQ', score: 0.78 },
      { ticker: 'EEM', score: 0.69 },
    ],
    currentHolding: 'SPY',
    mock: true,
  };
  if (!raw || !Array.isArray(raw.ranking)) return c.json(GEM_MOCK);

  const status: GemStatus = {
    ranking: raw.ranking.map((r: any) => ({
      ticker: r.ticker ?? r.symbol ?? '?',
      score: Number(r.score ?? r.momentum ?? 0),
    })),
    currentHolding: raw.currentHolding ?? raw.holding ?? null,
  };
  return c.json(status);
});

// POST /api/investments/gold/check — on-demand check (port of gold-tracker /check).
// Body: { maxPrice: number, maxPremium?: number | null }
investmentsRouter.post('/gold/check', async (c) => {
  const body = await c.req
    .json<{ maxPrice?: number; maxPremium?: number | null }>()
    .catch(() => ({}) as { maxPrice?: number; maxPremium?: number | null });

  const maxPrice = Number(body.maxPrice);
  if (!Number.isFinite(maxPrice) || maxPrice <= 0) {
    return c.json({ error: 'invalid_amount' }, 400);
  }

  const maxPremium =
    body.maxPremium != null && Number.isFinite(Number(body.maxPremium))
      ? Number(body.maxPremium)
      : null;

  const result: GoldCheckResult = await checkGold(maxPrice, maxPremium);
  return c.json(result);
});

// POST /api/investments/gold/analyze — Gemini analysis of NumiTracker offers.
// Body: { offers: GoldOffer[], spotPlnPerGram: number | null }
investmentsRouter.post('/gold/analyze', async (c) => {
  if (!c.env.GEMINI_API_KEY) return c.json({ error: 'gemini_not_configured' }, 503);

  const body = await c.req
    .json<{ offers?: GoldOffer[]; spotPlnPerGram?: number | null }>()
    .catch(() => ({}) as { offers?: GoldOffer[]; spotPlnPerGram?: number | null });

  const offers = body.offers;
  if (!Array.isArray(offers) || offers.length === 0) {
    return c.json({ error: 'no_offers' }, 400);
  }

  const spot = body.spotPlnPerGram ?? null;
  const spotLine =
    spot != null
      ? `Kurs NBP: ${spot.toFixed(2)} zł/g | ${(spot * OZ_TO_GRAMS).toFixed(2)} zł/oz`
      : 'Kurs NBP: niedostępny';

  const offerLines = offers
    .slice(0, 50)
    .map(
      (o, i) =>
        `${i + 1}. ${o.title} | ${o.grams != null ? o.grams.toFixed(3) + ' g' : '? g'} | ${o.price.toFixed(2)} zł | premia: +${o.overSpot.toFixed(2)}% | ${o.dealer ?? '—'}`,
    )
    .join('\n');

  const prompt = `Jesteś ekspertem od inwestowania w złoto fizyczne na polskim rynku. Analizujesz dane z NumiTracker.

${spotLine}
Liczba ofert w zestawieniu: ${offers.length}

OFERTY (posortowane rosnąco po premii nad spot):
${offerLines}

Przygotuj szczegółową analizę w czterech sekcjach. Pisz po polsku, konkretnie i rzeczowo. NIE używaj formatowania markdown (bez gwiazdek, bez hashtagów) — używaj wyłącznie nagłówków WIELKIMI LITERAMI i myślników dla list.

OCENA RYNKU
Oceń ogólny poziom premii (niskie / typowe / wysokie w stosunku do normy 3-8%). Jak wygląda podaż — dużo ofert czy mało? Czy coś rzuca się w oczy?

TOP OKAZJE
Wskaż 3-5 konkretnych ofert które uważasz za najlepsze. Dla każdej podaj: nazwę, wagę, cenę, premię i dlaczego ją polecasz. Uwzględnij stosunek ceny do wagi.

MONETY VS SZTABKI
Porównaj dostępne monety bulionowe i sztabki. Która kategoria ma teraz niższe premie? Jakie są różnice w płynności i rozpoznawalności?

REKOMENDACJA
Czy warto kupować teraz, czy lepiej poczekać? Podaj konkretne sugestie dla różnych budżetów (np. do 1000 zł, do 3000 zł, powyżej 5000 zł). Na co zwrócić szczególną uwagę przy zakupie?`;

  const res = await geminiGenerate(c.env, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 2000 },
  });

  if (!res.ok) {
    const detail = await res.text();
    console.error('Gemini gold analyze error:', res.status, detail);
    return c.json({ error: 'gemini_error', detail }, 502);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const analysis: string = data?.candidates?.[0]?.content?.parts?.find((p: any) => p.text)?.text ?? '';

  const result: GoldAnalysisResult = { analysis };
  return c.json(result);
});

// POST /api/investments/gem/run — on-demand momentum analysis (port of /sprawdz).
// Body: { currentHolding?: string }
investmentsRouter.post('/gem/run', async (c) => {
  const body = await c.req
    .json<{ currentHolding?: string }>()
    .catch(() => ({}) as { currentHolding?: string });

  const result: GemRunResult = await runGemMomentum(body.currentHolding ?? null);
  return c.json(result);
});
