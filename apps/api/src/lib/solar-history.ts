import type { SolarHistory, SolarHistorySeries, SolarRange } from '@life-os/shared-types';
import type { Env } from '../types';
import { INVERTERS, type InverterConfig, callSolarman } from './solarman';

const PLANTS_KV_KEY = 'solar_plants_v1';
const PLANTS_TTL = 30 * 24 * 3600;
/** Closed periods do not change, so they are asked for only once. */
const HISTORY_TTL = 180 * 24 * 3600;
const YEARS_BACK = 9;

const FORMATS: Record<SolarRange, RegExp> = {
  day: /^\d{4}-\d{2}-\d{2}$/,
  month: /^\d{4}-\d{2}$/,
  year: /^\d{4}$/,
  total: /^$/,
};

export interface Period {
  range: SolarRange;
  date: string;
  /** Today in Poland, "2026-12-26". */
  today: string;
}

/** Date and time in Poland, "2026-12-26 11:28:00". */
const warsaw = (at: Date) => at.toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' });

export function parsePeriod(range: string | undefined, date = '', now: Date): Period | null {
  if (!range || !Object.hasOwn(FORMATS, range)) return null;
  const today = warsaw(now).slice(0, 10);
  if (!FORMATS[range as SolarRange].test(date)) return null;
  if (date) {
    const full = date + '2000-01-01'.slice(date.length);
    const parsed = new Date(`${full}T00:00:00Z`);
    // The second check drops dates like 02-31, which roll over to March.
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== full) return null;
    if (date < '2010' || date > today.slice(0, date.length)) return null;
  }
  return { range: range as SolarRange, date, today };
}

interface Plant {
  stationId: number;
  name: string;
}

/** Which Solarman plant every inverter belongs to. */
async function readPlants(env: Env): Promise<Record<string, Plant> | null> {
  const cached = await env.TOKENS.get(PLANTS_KV_KEY);
  if (cached) return JSON.parse(cached) as Record<string, Plant>;

  const list = await callSolarman<{ stationList?: { id: number; name?: string }[] }>(env, '/station/v1.0/list', {
    page: 1,
    size: 50,
  });
  if (!list) return null;
  const plants: Record<string, Plant> = {};
  for (const station of list.stationList ?? []) {
    const devices = await callSolarman<{ deviceListItems?: { deviceSn?: string }[] }>(env, '/station/v1.0/device', {
      page: 1,
      size: 50,
      stationId: station.id,
    });
    for (const device of devices?.deviceListItems ?? []) {
      const inverter = INVERTERS.find((i) => i.sn === device.deviceSn);
      if (inverter) plants[inverter.id] = { stationId: station.id, name: station.name?.trim() || inverter.label };
    }
  }
  // Remember only a complete answer.
  if (INVERTERS.every((i) => plants[i.id])) {
    await env.TOKENS.put(PLANTS_KV_KEY, JSON.stringify(plants), { expirationTtl: PLANTS_TTL }).catch((err) =>
      console.warn('solar: plant list not kept', err),
    );
  }
  return plants;
}

interface StationItem {
  generationPower?: number | null;
  generationValue?: number | null;
  dateTime?: string | number | null;
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

const TIME_TYPE = { frame: 1, day: 2, month: 3, year: 4 };

/** Solarman takes less than 30 days or 12 months at once, so longer periods go in two parts. */
export function requestsFor({ range, date, today }: Period): { timeType: number; startTime: string; endTime: string }[] {
  if (range === 'day') return [{ timeType: TIME_TYPE.frame, startTime: date, endTime: date }];
  if (range === 'total') {
    const year = Number(today.slice(0, 4));
    return [{ timeType: TIME_TYPE.year, startTime: String(year - YEARS_BACK), endTime: String(year) }];
  }
  const month = range === 'month';
  const last = month ? new Date(Date.UTC(+date.slice(0, 4), +date.slice(5), 0)).getUTCDate() : 12;
  const half = month ? 15 : 6;
  const current = today.slice(0, date.length) === date;
  const end = current ? Number(month ? today.slice(8) : today.slice(5, 7)) : last;
  const at = (n: number) => `${date}-${String(n).padStart(2, '0')}`;
  const parts = end > half ? [[1, half], [half + 1, end]] : [[1, end]];
  const timeType = month ? TIME_TYPE.day : TIME_TYPE.month;
  return parts.map(([from, to]) => ({ timeType, startTime: at(from), endTime: at(to) }));
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Unix seconds from "1580621692.000000000", milliseconds or an ISO date. */
function toSeconds(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (Number.isFinite(number)) return number > 1e11 ? number / 1000 : number;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed / 1000;
}

export function toPoints({ range, date }: Period, items: StationItem[]): SolarHistorySeries['points'] {
  const byX = new Map<number, number>();
  if (range === 'day') {
    // Noon tells the offset: clocks change at night, when nothing is produced.
    const noon = new Date(`${date}T12:00:00Z`);
    const offset = Number(warsaw(noon).slice(11, 13)) * 60 - 12 * 60;
    const midnight = noon.getTime() / 60_000 - 12 * 60 - offset;
    for (const item of items) {
      const seconds = toSeconds(item.dateTime);
      if (seconds === null || !finite(item.generationPower)) continue;
      const minute = Math.floor(seconds / 60 - midnight);
      if (minute >= 0 && minute < 24 * 60) byX.set(minute, Math.max(0, item.generationPower));
    }
  } else {
    const field = ({ month: 'day', year: 'month', total: 'year' } as const)[range];
    for (const item of items) {
      const x = item[field];
      if (finite(x) && finite(item.generationValue)) byX.set(x, Math.max(0, item.generationValue));
    }
  }
  return [...byX].map(([x, value]) => ({ x, value })).sort((a, b) => a.x - b.x);
}

async function readItems(env: Env, stationId: number, request: object): Promise<StationItem[] | null> {
  const answer = await callSolarman<{ stationDataItems?: StationItem[] | null }>(env, '/station/v1.0/history', {
    stationId,
    ...request,
  });
  return answer && (answer.stationDataItems ?? []);
}

async function readSeries(env: Env, inverter: InverterConfig, plant: Plant | undefined, period: Period): Promise<SolarHistorySeries> {
  const base = { id: inverter.id, name: plant?.name ?? inverter.label, ratedKwp: inverter.ratedKwp };
  const failed = { ...base, ok: false, points: [], energy: null };
  if (!plant) return failed;

  // One by one: Solarman refuses calls that come too often.
  const items: StationItem[] = [];
  for (const request of requestsFor(period)) {
    const part = await readItems(env, plant.stationId, request);
    if (!part) return failed;
    items.push(...part);
  }
  const points = toPoints(period, items);
  let energy: number | null = points.reduce((sum, p) => sum + p.value, 0);
  if (period.range === 'day') {
    const day = await readItems(env, plant.stationId, { timeType: TIME_TYPE.day, startTime: period.date, endTime: period.date });
    energy = day?.find((item) => finite(item.generationValue))?.generationValue ?? null;
  }
  return { ...base, ok: true, points, energy: energy === null ? null : Math.round(energy * 100) / 100 };
}

/** null when nothing could be read. */
export async function readHistory(env: Env, period: Period): Promise<SolarHistory | null> {
  const { range, date, today } = period;
  // Yesterday may still be missing its last readings.
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const closed = range !== 'total' && date < yesterday.slice(0, date.length);
  const key = `solar_history_v1:${range}:${date}`;
  if (closed) {
    const cached = await env.TOKENS.get(key);
    if (cached) return JSON.parse(cached) as SolarHistory;
  }

  const plants = await readPlants(env);
  if (!plants) return null;
  const series = await Promise.all(INVERTERS.map((i) => readSeries(env, i, plants[i.id], period)));
  if (series.every((s) => !s.ok)) return null;
  const history: SolarHistory = { range, date, series };
  if (closed && series.every((s) => s.ok && (s.energy !== null || !s.points.length))) {
    // The free KV plan has a daily write limit; the answer is good without the copy too.
    await env.TOKENS.put(key, JSON.stringify(history), { expirationTtl: HISTORY_TTL }).catch((err) =>
      console.warn('solar: cache write failed', err),
    );
  }
  return history;
}
