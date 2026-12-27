import type { SolarHistory, SolarHistorySeries, SolarRange } from '@life-os/shared-types';

export interface ChartSeries {
  name: string;
  color: string;
  /** One value per x; null = no data. */
  values: (number | null)[];
}

export interface ChartData {
  kind: 'line' | 'bars';
  unit: string;
  xs: number[];
  /** Full name of every x, for the tooltip and the table. */
  names: string[];
  /** Short axis labels; the chart shows as many as fit. */
  ticks: { i: number; text: string }[];
  series: ChartSeries[];
}

/** 'both' = side by side, 'sum' = one combined series, otherwise the id of one installation. */
export type SolarView = 'both' | 'sum' | (string & {});

// Checked for colour blindness on the dark cards. A colour belongs to the installation, not to the view.
export const COLORS = ['#338ced', '#e76624'];
export const SUM_COLOR = '#00a888';

const STEP = 5;
const MAX_GAP = 30;
const LOCALE = 'pl-PL';
const pad = (n: number) => String(n).padStart(2, '0');
export const clock = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

export const number = (value: number, digits: number) => value.toLocaleString(LOCALE, { maximumFractionDigits: digits });

/** 34.8 → "34,8 kWh", 1930 → "1,93 MWh". */
export function energyText(kwh: number | null | undefined): string {
  if (kwh === null || kwh === undefined) return '—';
  return kwh >= 1000 ? `${number(kwh / 1000, 2)} MWh` : `${number(kwh, 1)} kWh`;
}

/** Now in Poland, "2026-12-26". */
export const polishToday = (now = new Date()) => now.toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' }).slice(0, 10);

const utc = (date: string) => new Date(`${date + '2000-01-01'.slice(date.length)}T00:00:00Z`);

/** The part of a day that names its period: "2026-12-26" → "2026-12" for a month. */
export const periodOf = (range: SolarRange, day: string) => day.slice(0, { day: 10, month: 7, year: 4, total: 0 }[range]);

/** The day moved by a number of periods; the 31st becomes the last day of a shorter month. */
export function moveDay(range: SolarRange, day: string, by: number): string {
  const date = utc(day);
  if (range === 'day') date.setUTCDate(date.getUTCDate() + by);
  else {
    const months = date.getUTCMonth() + by * (range === 'year' ? 12 : 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), months + 1, 0)).getUTCDate();
    date.setUTCFullYear(date.getUTCFullYear(), months, Math.min(date.getUTCDate(), last));
  }
  return date.toISOString().slice(0, 10);
}

export function periodName(range: SolarRange, date: string): string {
  if (range === 'total') return 'Wszystkie lata';
  if (range === 'year') return date;
  const options: Intl.DateTimeFormatOptions =
    range === 'day' ? { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' } : { month: 'long', year: 'numeric' };
  return utc(date).toLocaleDateString(LOCALE, { ...options, timeZone: 'UTC' });
}

/**
 * Power every 5 minutes. The installations report at different moments, so the
 * values in between are read from the line that joins the two nearest ones.
 */
function powerAt({ points, ratedKwp }: SolarHistorySeries, minute: number): number | null {
  if (!points.length) return null;
  const next = points.findIndex((p) => p.x >= minute);
  if (next === 0) return points[0].x - minute < STEP ? points[0].value : 0;
  if (next < 0) {
    const last = points[points.length - 1];
    if (minute - last.x < STEP) return last.value;
    // An evening ends with almost no power; anything else is a lost connection.
    return last.value < ratedKwp * 50 ? 0 : null;
  }
  const [a, b] = [points[next - 1], points[next]];
  if (b.x - a.x > MAX_GAP) return null;
  return a.value + ((b.value - a.value) * (minute - a.x)) / (b.x - a.x);
}

function daySeries(series: SolarHistorySeries[], today: boolean): { xs: number[]; values: (number | null)[][] } {
  const xs = Array.from({ length: (24 * 60) / STEP }, (_, i) => i * STEP);
  // Today ends at the newest reading, the rest of the day has not happened yet.
  const end = today ? Math.max(0, ...series.map((s) => s.points.at(-1)?.x ?? 0)) : 24 * 60;
  return {
    xs,
    values: series.map((s) =>
      xs.map((x) => {
        const watts = x > end ? null : powerAt(s, x);
        return watts === null ? null : watts / 1000;
      }),
    ),
  };
}

function energyColumns({ range, date }: SolarHistory, series: SolarHistorySeries[]): { xs: number[]; values: (number | null)[][] } {
  let [from, to] = [1, 12];
  if (range === 'month') to = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5), 0)).getUTCDate();
  if (range === 'total') {
    const years = series.flatMap((s) => s.points.filter((p) => p.value > 0).map((p) => p.x));
    [from, to] = years.length ? [Math.min(...years), Math.max(...years)] : [1, 0];
  }
  const xs = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return { xs, values: series.map((s) => xs.map((x) => s.points.find((p) => p.x === x)?.value ?? null)) };
}

function xName(range: SolarRange, date: string, x: number, short: boolean): string {
  if (range === 'day') return clock(x);
  if (range === 'total') return String(x);
  if (range === 'month') {
    return short ? String(x) : utc(`${date}-${pad(x)}`).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
  }
  return utc(`${date}-${pad(x)}`).toLocaleDateString(LOCALE, { month: short ? 'short' : 'long', timeZone: 'UTC' });
}

/** What the chart draws. An installation that could not be read is left out. */
export function toChart(history: SolarHistory, view: SolarView, today: string): ChartData {
  const { range, date } = history;
  const all = history.series.map((s, i) => ({ s, color: COLORS[i % COLORS.length] })).filter(({ s }) => s.ok);
  const picked = view === 'both' || view === 'sum' ? all : all.filter(({ s }) => s.id === view);
  const read = picked.map(({ s }) => s);
  const { xs, values } = range === 'day' ? daySeries(read, date === today) : energyColumns(history, read);

  let series: ChartSeries[] = picked.map(({ s, color }, i) => ({ name: s.name, color, values: values[i] }));
  if (view === 'sum' && series.length > 1) {
    const sum = xs.map((_, i) => {
      // An installation without any reading adds nothing; a gap in its day leaves a gap in the sum.
      const parts = values.filter((v, k) => read[k].points.length).map((v) => v[i]);
      const known = parts.filter((v) => v !== null);
      return known.length && (range !== 'day' || known.length === parts.length) ? known.reduce((a, b) => a + b, 0) : null;
    });
    series = [{ name: 'Łącznie', color: SUM_COLOR, values: sum }];
  }
  const ticks = xs.map((x, i) => ({ i, text: xName(range, date, x, true) })).filter(({ i }) => range !== 'day' || xs[i] % 180 === 0);
  return {
    kind: range === 'day' ? 'line' : 'bars',
    unit: range === 'day' ? 'kW' : 'kWh',
    xs,
    names: xs.map((x) => xName(range, date, x, false)),
    ticks,
    series,
  };
}

/** Round up to 1 / 2 / 2.5 / 5 × 10^k so the axis gets clean ticks. */
export function niceMax(value: number): number {
  if (value <= 0) return 1;
  const base = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 2.5, 5].find((m) => m * base >= value) ?? 10) * base;
}
