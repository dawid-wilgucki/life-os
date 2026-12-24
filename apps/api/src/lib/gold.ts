// Port logiki gold-tracker (Cloudflare Worker) do life-os — wersja on-demand.
// Źródło: gold-tracker/src/index.ts. Pominięto warstwę Telegrama i KV (dedup
// alertów potrzebny tylko w cronie). Tu liczy się czysty wynik `/check`.

import type { GoldCheckResult, GoldOffer } from '@life-os/shared-types';

interface NBPGoldEntry {
  data: string;
  cena: number;
}

interface BestOffer {
  dealer: { name: string };
  url: string;
}

interface BuyOffersData {
  best_offer: BestOffer | null;
}

interface NumiProduct {
  id: number;
  title: string;
  slug: string;
  price: number;
  over_spot: number;
  weight?: { mapping_to_gram?: number | null } | null;
  buy_offers_data: BuyOffersData | null;
}

interface NumiApiMeta {
  total_count: number;
  limit: number;
  offset: number;
  next_offset: number | null;
  has_more: boolean;
}

interface NumiApiResponse {
  status: string;
  data: NumiProduct[];
  meta: NumiApiMeta;
}

// ─── NBP ─────────────────────────────────────────────────────────────────────

async function fetchSpotPrice(): Promise<number | null> {
  try {
    const res = await fetch('https://api.nbp.pl/api/cenyzlota/?format=json', {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      console.log(`NBP API error: ${res.status}`);
      return null;
    }
    const data = (await res.json()) as NBPGoldEntry[];
    if (!Array.isArray(data) || data.length === 0) return null;
    return data[0].cena;
  } catch (err) {
    console.log(`NBP fetch failed: ${err}`);
    return null;
  }
}

// ─── NumiTracker ──────────────────────────────────────────────────────────────

// Highest premium threshold of interest; results are sorted ascending by
// over_spot, so anything past this can be ignored.
const MAX_OVER_SPOT_PERCENT = 10.0;
const MAX_API_PAGES = 5;
const NUMI_TIMEOUT_MS = 10_000;

/** NumiTracker did not answer, which is not the same as "no offers match". */
export class GoldOffersUnavailableError extends Error {}

async function fetchNumiPage(maxPrice: number, offset: number): Promise<NumiApiResponse> {
  const url =
    'https://numitracker.com/api/products' +
    `?metal_type=zloto&max_price=${maxPrice}&order_by=over_spot_asc&offers_country=PL&limit=100&offset=${offset}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      Referer: 'https://numitracker.com/produkty/zloto',
    },
    signal: AbortSignal.timeout(NUMI_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const body = (await res.json()) as NumiApiResponse;
  if (body.status !== 'success' || !Array.isArray(body.data)) throw new Error('unexpected_response');
  return body;
}

/** `partial` is set when a later page failed; the pages are sorted, so the best offers are still there. */
async function fetchNumiProducts(
  maxPrice: number,
  maxPremium: number | null,
): Promise<{ products: NumiProduct[]; partial: boolean }> {
  const premiumLimit = Math.max(MAX_OVER_SPOT_PERCENT, maxPremium ?? 0);
  const products: NumiProduct[] = [];
  let offset = 0;

  for (let page = 0; page < MAX_API_PAGES; page++) {
    let body: NumiApiResponse;
    try {
      body = await fetchNumiPage(maxPrice, offset);
    } catch (err) {
      console.warn(`NumiTracker page ${page + 1} failed: ${err}`);
      if (!products.length) throw new GoldOffersUnavailableError();
      return { products, partial: true };
    }
    products.push(...body.data);

    const last = body.data[body.data.length - 1];
    if (!body.meta?.has_more || body.meta.next_offset === null || (last && last.over_spot > premiumLimit)) break;
    offset = body.meta.next_offset;
  }
  return { products, partial: false };
}

// ─── Waga z tytułu ─────────────────────────────────────────────────────────────

const OZ_TO_GRAMS = 31.1035;

/**
 * Zapas na wypadek braku wagi w API: tytuły bywają mylące („25x1g”) albo jej nie podają („20 dolarów”).
 * Wyciąga wagę produktu z tytułu w gramach.
 * Obsługuje: "1 g", "1g", "0,5 g", "1/2 oz", "1/12 oz", "1 oz", "1 uncja".
 * Uncje przeliczane × 31,1035. Przecinek dziesiętny traktowany jak kropka.
 * Brak dopasowania → null.
 */
function parseWeightGrams(title: string): number | null {
  const t = title.toLowerCase();

  // Ułamkowa uncja, np. "1/2 oz", "1/12 oz", "1/4 uncji"
  const fracOz = t.match(/(\d+)\s*\/\s*(\d+)\s*(?:oz|uncj\w*)/);
  if (fracOz) {
    const den = parseInt(fracOz[2], 10);
    if (den !== 0) return (parseInt(fracOz[1], 10) / den) * OZ_TO_GRAMS;
  }

  // Dziesiętna/całkowita uncja, np. "1 oz", "0,5 oz", "1 uncja"
  const oz = t.match(/(\d+(?:[.,]\d+)?)\s*(?:oz|uncj\w*)/);
  if (oz) return parseFloat(oz[1].replace(',', '.')) * OZ_TO_GRAMS;

  // Ułamkowy gram, np. "1/2 g"
  const fracG = t.match(/(\d+)\s*\/\s*(\d+)\s*g(?:ram\w*)?\b/);
  if (fracG) {
    const den = parseInt(fracG[2], 10);
    if (den !== 0) return parseInt(fracG[1], 10) / den;
  }

  // Dziesiętny/całkowity gram, np. "1 g", "1g", "0,5 g", "2,5g"
  const g = t.match(/(\d+(?:[.,]\d+)?)\s*g(?:ram\w*)?\b/);
  if (g) return parseFloat(g[1].replace(',', '.'));

  return null;
}

// ─── On-demand check (odpowiednik handleCheck bez Telegrama) ───────────────────

/**
 * Szuka ofert złota do `maxPrice` PLN, opcjonalnie filtrując po `maxPremium`
 * (premia nad SPOT w %). Zwraca pełną listę ofert posortowaną rosnąco po
 * over_spot oraz aktualny SPOT NBP.
 */
export async function checkGold(
  maxPrice: number,
  maxPremium: number | null,
): Promise<GoldCheckResult> {
  const [spot, { products, partial }] = await Promise.all([fetchSpotPrice(), fetchNumiProducts(maxPrice, maxPremium)]);

  let offers: GoldOffer[] = products.map((p) => {
    const grams = p.weight?.mapping_to_gram || parseWeightGrams(p.title);
    const premiumVsNbp =
      grams !== null && grams > 0 && spot !== null ? (p.price / grams / spot - 1) * 100 : null;
    return {
      title: p.title,
      price: p.price,
      grams,
      overSpot: p.over_spot,
      premiumVsNbpPct: premiumVsNbp !== null ? Number(premiumVsNbp.toFixed(2)) : null,
      dealer: p.buy_offers_data?.best_offer?.dealer?.name ?? null,
      numiUrl: `https://numitracker.com/produkt/${p.slug}`,
      dealerUrl: p.buy_offers_data?.best_offer?.url ?? null,
    };
  });

  if (maxPremium !== null) {
    offers = offers.filter((o) => o.overSpot <= maxPremium);
  }

  return {
    maxPrice,
    maxPremium,
    spotPlnPerGram: spot,
    count: offers.length,
    offers,
    ...(partial ? { partial } : {}),
  };
}
