import type { MarketChartPoint, MarketChartSeries } from '@life-os/shared-types';

/** The ETFs the GEM strategy rotates between. Other tickers on the chart are for comparison only. */
export const GEM_STRATEGY_SYMBOLS: readonly string[] = ['IWDA.L', 'CNDX.L', 'EIMI.L', 'CBU0.L', 'IB01.L'];

/** How far past the start date a first quote may be, to bridge weekends and holidays. */
const MAX_START_GAP_DAYS = 7;

export interface MomentumRow {
  symbol: string;
  from: string;
  to: string;
  return: number;
}

export type GemDecision =
  /** Not every strategy ETF has a momentum, so naming a leader could be wrong. */
  | { kind: 'incomplete'; missing: string[] }
  | { kind: 'no-holding'; leader: string }
  | { kind: 'hold'; leader: string }
  | { kind: 'rotate'; leader: string; holding: string };

/** Returns between two dates, best first, on total-return prices where available. */
export function momentumRanking(series: MarketChartSeries[], start: string, end: string): MomentumRow[] {
  if (!start || !end || start >= end) return [];
  return series
    .flatMap((item) => {
      const first = pointAtOrBefore(item.points, start) ?? pointSoonAfter(item.points, start);
      const last = pointAtOrBefore(item.points, end);
      if (!first || !last || first.date >= last.date) return [];
      const startPrice = first.adjustedClose ?? first.close;
      const endPrice = last.adjustedClose ?? last.close;
      if (!startPrice || !endPrice) return [];
      return [{ symbol: item.symbol, from: first.date, to: last.date, return: endPrice / startPrice - 1 }];
    })
    .sort((a, b) => b.return - a.return);
}

export function gemDecision(ranking: MomentumRow[], holding: string | undefined): GemDecision {
  const strategy = ranking.filter((row) => GEM_STRATEGY_SYMBOLS.includes(row.symbol));
  const missing = GEM_STRATEGY_SYMBOLS.filter((symbol) => !strategy.some((row) => row.symbol === symbol));
  if (missing.length) return { kind: 'incomplete', missing };
  const leader = strategy[0].symbol;
  if (!holding || !GEM_STRATEGY_SYMBOLS.includes(holding)) return { kind: 'no-holding', leader };
  return holding === leader ? { kind: 'hold', leader } : { kind: 'rotate', leader, holding };
}

function pointAtOrBefore(points: MarketChartPoint[], date: string): MarketChartPoint | undefined {
  let result: MarketChartPoint | undefined;
  for (const point of points) {
    if (point.date > date) break;
    result = point;
  }
  return result;
}

/** For a chart range that begins exactly at `date`, which may not be a trading day. */
function pointSoonAfter(points: MarketChartPoint[], date: string): MarketChartPoint | undefined {
  const first = points[0];
  return first && (Date.parse(first.date) - Date.parse(date)) / 86_400_000 <= MAX_START_GAP_DAYS ? first : undefined;
}
