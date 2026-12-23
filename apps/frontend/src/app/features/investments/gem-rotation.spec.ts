import { describe, expect, it } from 'vitest';
import type { MarketChartSeries } from '@life-os/shared-types';
import { GEM_STRATEGY_SYMBOLS, gemDecision, momentumRanking, type MomentumRow } from './gem-rotation';

const series = (symbol: string, prices: Array<[string, number, number?]>): MarketChartSeries => ({
  symbol, name: symbol, currency: 'USD', source: 'test', delayed: true,
  points: prices.map(([date, close, adjustedClose]) => ({ date, open: null, high: null, low: null, close, adjustedClose: adjustedClose ?? null, volume: null })),
});
const row = (symbol: string, value: number): MomentumRow => ({ symbol, from: '2025-12-01', to: '2026-10-30', return: value });
const strategyRows = () => GEM_STRATEGY_SYMBOLS.map((symbol, index) => row(symbol, 0.1 - index / 100)); // IWDA.L leads

describe('momentumRanking', () => {
  it('ranks by total return and uses the last quote before a non-trading day', () => {
    const ranking = momentumRanking([
      series('A', [['2025-11-28', 100], ['2026-10-30', 110], ['2026-11-02', 500]]),
      series('B', [['2025-11-28', 100, 80], ['2026-10-30', 100, 100]]),
    ], '2025-11-30', '2026-11-01');
    expect(ranking.map((item) => [item.symbol, item.from, item.to, +item.return.toFixed(4)])).toEqual([
      ['B', '2025-11-28', '2026-10-30', 0.25],
      ['A', '2025-11-28', '2026-10-30', 0.1],
    ]);
  });

  it('accepts a first quote a few days after the start, but not a missing history', () => {
    const ranking = momentumRanking([
      series('WEEKEND', [['2025-11-03', 100], ['2026-10-01', 120]]),
      series('YOUNG', [['2026-03-02', 100], ['2026-10-01', 200]]),
    ], '2025-11-01', '2026-10-01');
    expect(ranking.map((item) => item.symbol)).toEqual(['WEEKEND']);
  });

  it('gives no result when the chart starts after the window', () => {
    expect(momentumRanking([series('A', [['2026-12-01', 1], ['2026-12-22', 2]])], '2025-12-01', '2026-11-01')).toEqual([]);
  });
});

describe('gemDecision', () => {
  it('holds the leader', () => {
    expect(gemDecision(strategyRows(), 'IWDA.L')).toEqual({ kind: 'hold', leader: 'IWDA.L' });
  });

  it('rotates out of anything else', () => {
    expect(gemDecision(strategyRows(), 'IB01.L')).toEqual({ kind: 'rotate', leader: 'IWDA.L', holding: 'IB01.L' });
  });

  it('ignores a better ticker from outside the strategy', () => {
    expect(gemDecision([row('NVDA', 9), ...strategyRows()], 'IWDA.L')).toEqual({ kind: 'hold', leader: 'IWDA.L' });
  });

  it('refuses to decide while a strategy ETF is missing', () => {
    expect(gemDecision(strategyRows().filter((item) => item.symbol !== 'EIMI.L'), 'IWDA.L')).toEqual({ kind: 'incomplete', missing: ['EIMI.L'] });
  });

  it('names the leader when the holding is not set', () => {
    expect(gemDecision(strategyRows(), undefined)).toEqual({ kind: 'no-holding', leader: 'IWDA.L' });
  });
});
