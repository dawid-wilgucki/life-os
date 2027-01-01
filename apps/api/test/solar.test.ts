import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SolarHistory } from '@life-os/shared-types';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { parsePeriod, requestsFor, toPoints } from '../src/lib/solar-history';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

// The session's account exists; auth.test.ts covers the check itself.
vi.mock('../src/lib/accounts', () => ({ accountExists: async () => true }));

const SN = ['T620400072248491', 'T621000002615458'];
type Sent = { path: string; body: Record<string, unknown>; token: string | null };
let sent: Sent[];
let answer: (sent: Sent) => unknown;
let kv: ReturnType<typeof fakeKv>;
let env: Env;

/** Two plants; the tests change only what the history says. */
const solarman = (history: (body: Record<string, unknown>) => unknown) => (r: Sent) => {
  if (r.path.endsWith('/token')) return { success: true, access_token: 'fresh', expires_in: '5183999' };
  if (r.path.endsWith('/list')) return { success: true, stationList: [{ id: 7, name: 'Obca' }, { id: 1, name: 'Dach' }, { id: 2, name: 'Garaż' }] };
  if (r.path.endsWith('/device')) {
    const sn = SN[(r.body.stationId as number) - 1] ?? 'other';
    return { success: true, deviceListItems: [{ deviceSn: 'logger' }, { deviceSn: sn }] };
  }
  return history(r.body);
};
const items = (...stationDataItems: unknown[]) => ({ success: true, stationDataItems });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-26T10:30:00Z'), toFake: ['Date'] });
  sent = [];
  kv = fakeKv();
  kv.store.set('solarman_token', { value: 'cached', metadata: null });
  env = { TOKENS: kv.kv, JWT_SECRET: 'secret', FRONTEND_ORIGIN: 'https://app.test', SOLARMAN_APP_ID: 'a' } as unknown as Env;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const r = {
      path: new URL(url).pathname,
      body: JSON.parse(String(init.body)),
      token: new Headers(init.headers).get('authorization'),
    };
    sent.push(r);
    return Response.json(answer(r));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function history(query: string, status = 200): Promise<SolarHistory> {
  const jwt = await signSession({ sub: 'user', email: 'test@example.com' }, 'secret');
  const res = await worker.fetch!(
    new Request(`https://api.test/api/solar/history?${query}`, { headers: { Authorization: `Bearer ${jwt}` } }) as never,
    env,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
  expect(res.status).toBe(status);
  return res.json() as Promise<SolarHistory>;
}
const asked = () => sent.filter((r) => r.path.endsWith('/history'));

it('needs a session', async () => {
  const res = await worker.fetch!(new Request('https://api.test/api/solar/history?range=total') as never, env, {} as never);
  expect(res.status).toBe(401);
  expect(sent).toHaveLength(0);
});

it('reads the power of a day in Polish time', async () => {
  const at = (iso: string) => `${Date.parse(iso) / 1000}.000000000`;
  answer = solarman((body) =>
    body.timeType === 2
      ? items({ year: 2026, month: 12, day: 26, generationValue: 0.3 })
      : items({ dateTime: at('2026-12-26T10:25:30Z'), generationPower: 181 }, { dateTime: at('2026-12-26T07:00:00Z'), generationPower: null }),
  );
  const { series } = await history('range=day&date=2026-12-26');
  expect(series.map((s) => s.name)).toEqual(['Dach', 'Garaż']);
  expect(series[0]).toMatchObject({ ok: true, energy: 0.3, points: [{ x: 11 * 60 + 25, value: 181 }] });
  expect(asked()[0].body).toEqual({ stationId: 1, timeType: 1, startTime: '2026-12-26', endTime: '2026-12-26' });
  // Today still changes, so it is not kept.
  expect([...kv.store.keys()].some((k) => k.startsWith('solar_history'))).toBe(false);
});

it('asks for long periods in parts and only up to today', () => {
  const parts = (range: string, date: string) =>
    requestsFor(parsePeriod(range, date, new Date())!).map((r) => [r.startTime, r.endTime]);
  expect(parts('month', '2026-10')).toEqual([['2026-10-01', '2026-10-15'], ['2026-10-16', '2026-10-31']]);
  expect(parts('month', '2026-12')).toEqual([['2026-12-01', '2026-12-15'], ['2026-12-16', '2026-12-26']]);
  expect(parts('month', '2024-02')[1]).toEqual(['2024-02-16', '2024-02-29']);
  expect(parts('year', '2025')).toEqual([['2025-01', '2025-06'], ['2025-07', '2025-12']]);
  expect(parts('total', '')).toEqual([['2017', '2026']]);
});

it('keeps closed periods and does not ask again', async () => {
  answer = solarman((body) => (body.startTime === '2026-10-01' ? items({ day: 2, generationValue: 4.5 }) : items({ day: 20, generationValue: 1.25 })));
  const first = await history('range=month&date=2026-10');
  expect(first.series[1]).toMatchObject({ energy: 5.75, points: [{ x: 2, value: 4.5 }, { x: 20, value: 1.25 }] });
  sent = [];
  expect(await history('range=month&date=2026-10')).toEqual(first);
  expect(sent).toHaveLength(0);
});

it('shows one plant when the other fails, and keeps nothing', async () => {
  answer = solarman((body) => (body.stationId === 2 ? { success: false, code: '2101022' } : items({ month: 3, generationValue: 100 })));
  const { series } = await history('range=year&date=2025');
  expect(series.map((s) => [s.ok, s.energy])).toEqual([[true, 100], [false, null]]);
  expect([...kv.store.keys()].some((k) => k.startsWith('solar_history'))).toBe(false);
});

it('treats a time before the plant was built as empty', async () => {
  answer = solarman((body) => (body.stationId === 2 ? { success: false, code: '2101016' } : items({ day: 1, generationValue: 2 })));
  const { series } = await history('range=month&date=2026-01');
  expect(series[1]).toMatchObject({ ok: true, points: [], energy: 0 });
});

it('renews an expired token once', async () => {
  const good = solarman(() => items({ year: 2026, generationValue: 34.8 }));
  answer = (r) => (r.token === 'Bearer cached' ? { success: false, code: '2101019' } : good(r));
  expect((await history('range=total')).series[0].energy).toBe(34.8);

  kv.store.clear();
  answer = (r) => (r.path.endsWith('/token') ? { success: false } : {});
  await history('range=total', 503);
});

it('works when the token cannot be stored', async () => {
  kv.store.clear();
  env.TOKENS.put = async () => {
    throw new Error('KV put() limit exceeded');
  };
  answer = solarman(() => items({ year: 2026, generationValue: 34.8 }));
  expect((await history('range=total')).series[0].energy).toBe(34.8);
});

it('logs why Solarman refused the login, without the credentials', async () => {
  kv.store.clear();
  env.SOLARMAN_EMAIL = 'me@example.com';
  answer = () => ({ success: false, code: '2101025', msg: 'auth failed' });
  await history('range=total', 503);
  const logged = vi.mocked(console.warn).mock.calls.flat().join(' ');
  expect(logged).toContain('solarman login failed: 200 2101025 auth failed');
  expect(logged).not.toContain('me@example.com');
});

it('refuses wrong periods', async () => {
  for (const q of ['', 'range=week', 'range=constructor', 'range=day', 'range=day&date=2026-02-31', 'range=day&date=2026-12-27', 'range=month&date=2026-13', 'range=year&date=1999', 'range=total&date=2026']) {
    await history(q, 400);
  }
  expect(sent).toHaveLength(0);
});

it('reads other date formats, also in summer time', () => {
  const day = parsePeriod('day', '2026-07-01', new Date())!;
  const ms = Date.parse('2026-07-01T10:00:00Z');
  for (const dateTime of [ms, ms / 1000, '2026-07-01T10:00:00Z']) {
    expect(toPoints(day, [{ dateTime, generationPower: 5 }])).toEqual([{ x: 12 * 60, value: 5 }]);
  }
});
