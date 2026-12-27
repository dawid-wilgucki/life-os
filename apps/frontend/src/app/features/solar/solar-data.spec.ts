import { describe, expect, it } from 'vitest';
import type { SolarHistory, SolarRange } from '@life-os/shared-types';
import { COLORS, SUM_COLOR, energyText, moveDay, niceMax, periodOf, toChart } from './solar-data';

type Points = [number, number][];
function history(range: SolarRange, date: string, a: Points | null, b: Points | null): SolarHistory {
  const one = (id: string, name: string, ratedKwp: number, points: Points | null) => ({
    id,
    name,
    ratedKwp,
    ok: points !== null,
    points: (points ?? []).map(([x, value]) => ({ x, value })),
    energy: null,
  });
  return { range, date, series: [one('a', 'Dach', 4, a), one('b', 'Garaż', 5, b)] };
}
const TODAY = '2026-12-26';
const at = (minute: number) => minute / 5;

describe('toChart', () => {
  it('adds two installations that report at different minutes', () => {
    const h = history('day', '2026-12-25', [[600, 1000], [610, 2000], [615, 0]], [[603, 500], [608, 500], [615, 0]]);
    const [sum] = toChart(h, 'sum', TODAY).series;
    expect(sum.color).toBe(SUM_COLOR);
    expect(sum.values[at(605)]).toBeCloseTo(1.5 + 0.5);
    expect(sum.values[at(60)]).toBe(0);
    expect(sum.values[at(1200)]).toBe(0);
  });

  it('leaves gaps where nothing was measured', () => {
    const lost = history('day', '2026-12-25', [[600, 1000], [700, 1000]], [[600, 10], [630, 10], [660, 10], [690, 10], [720, 10]]);
    expect(toChart(lost, 'a', TODAY).series[0].values[at(650)]).toBeNull();
    expect(toChart(lost, 'a', TODAY).series[0].values[at(800)]).toBeNull();
    expect(toChart(lost, 'sum', TODAY).series[0].values[at(650)]).toBeNull();
    expect(toChart(lost, 'b', TODAY).series[0].values[at(650)]).toBeCloseTo(0.01);
  });

  it('ends today at the newest reading', () => {
    const h = history('day', TODAY, [[600, 1000]], [[602, 1000]]);
    const { series } = toChart(h, 'both', TODAY);
    expect(series.map((s) => [s.values[at(600)], s.values[at(605)]])).toEqual([[1, null], [0 + 1, null]]);
  });

  it('keeps the colour of an installation and leaves out the unread one', () => {
    const h = history('month', '2026-02', null, [[2, 4.5]]);
    for (const view of ['both', 'b']) {
      const { series, xs } = toChart(h, view, TODAY);
      expect(xs).toHaveLength(28);
      expect(series.map((s) => [s.name, s.color])).toEqual([['Garaż', COLORS[1]]]);
    }
    expect(toChart(h, 'a', TODAY).series).toEqual([]);
  });

  it('adds energy also when only one installation worked', () => {
    const h = history('total', '', [[2019, 0], [2025, 1800], [2026, 1930]], [[2026, 34.8]]);
    const { xs, series } = toChart(h, 'sum', TODAY);
    expect(xs).toEqual([2025, 2026]);
    expect(series[0].values).toEqual([1800, 1964.8]);
    expect(toChart(history('total', '', [], []), 'both', TODAY).xs).toEqual([]);
  });
});

it('moves between periods', () => {
  expect(moveDay('day', '2026-03-01', -1)).toBe('2026-02-28');
  expect(moveDay('month', '2026-03-31', -1)).toBe('2026-02-28');
  expect(moveDay('month', '2026-12-26', 1)).toBe('2027-01-26');
  expect(moveDay('year', '2024-02-29', -1)).toBe('2023-02-28');
  expect(periodOf('month', TODAY)).toBe('2026-12');
  expect(periodOf('total', TODAY)).toBe('');
});

it('writes numbers the Polish way', () => {
  expect(energyText(34.8)).toBe('34,8 kWh');
  expect(energyText(14160)).toBe('14,16 MWh');
  expect(energyText(null)).toBe('—');
  expect([0, 0.3, 21, 4.9].map(niceMax)).toEqual([1, 0.5, 25, 5]);
});
