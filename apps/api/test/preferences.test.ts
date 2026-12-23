import { expect, it } from 'vitest';
import { parseChartPreferences } from '../src/routes/investments';

const valid = {
  activePreset: 'gem', range: '3y', chartType: 'line', normalized: false, showSma20: false, showSma50: false,
  selectedSymbols: { gold: ['GOLD_PLN'], 'long-term': ['IUSQ.DE'], gem: ['iwda.l'], portfolios: [] },
};

it('keeps the held GEM ETF and still accepts preferences saved before it existed', () => {
  expect(parseChartPreferences({ ...valid, gemHolding: 'EIMI.L' })).toMatchObject({ gemHolding: 'EIMI.L', selectedSymbols: { gem: ['IWDA.L'] } });
  expect(parseChartPreferences(valid)).not.toBeNull();
});

it('rejects a malformed holding', () => {
  expect(parseChartPreferences({ ...valid, gemHolding: { a: 1 } })).toBeNull();
  expect(parseChartPreferences({ ...valid, gemHolding: 'X'.repeat(25) })).toBeNull();
});
