import { Hono } from 'hono';
import type {
  SolarCurrentData,
  SolarDebugInverter,
  SolarInverterData,
  SolarStatus,
  SolarTokenRefreshResult,
  SolarTotals,
} from '@life-os/shared-types';
import type { AppContext, Env } from '../types';
import { parsePeriod, readHistory } from '../lib/solar-history';
import { INVERTERS, type InverterConfig, TOKEN_KV_KEY, fetchWithTimeout, getToken, mintToken } from '../lib/solarman';
import { requireAuth } from '../middleware/auth';

const CURRENT_URL = 'https://globalapi.solarmanpv.com/device/v1.0/currentData';

export const solarRouter = new Hono<AppContext>();
solarRouter.use('*', requireAuth);

function mapStatus(invStatus: string | undefined, deviceState: unknown): SolarStatus {
  if (invStatus === 'Grid') return 'online';
  if (deviceState === 1) return 'online';
  if (deviceState === 2) return 'alarm';
  if (deviceState === 3) return 'offline';
  return 'unknown';
}

const round = (n: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseCurrent(cfg: InverterConfig, data: any): SolarInverterData {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list: any[] = Array.isArray(data?.dataList) ? data.dataList : [];
  // Raw string values keyed by Solarman data key.
  const byKey: Record<string, string> = {};
  for (const it of list) {
    if (it?.key != null) byKey[it.key] = String(it.value ?? '');
  }
  const num = (key: string): number => {
    const v = Number(byKey[key]);
    return Number.isFinite(v) ? v : 0;
  };

  const collectionTime = Number(data?.collectionTime);
  const validTime = Number.isFinite(collectionTime) && collectionTime > 0;

  return {
    id: cfg.id,
    label: cfg.label,
    ratedKwp: cfg.ratedKwp,
    ok: true,
    powerNow: num('APo_t1'),
    energyToday: num('Etdy_ge1'),
    energyTotal: num('Et_ge0'),
    status: mapStatus(byKey['INV_ST1'], data?.deviceState),
    temperature: num('T_RDT1'),
    pvVoltage: num('DV1'),
    pvCurrent: num('DC1'),
    pvPower: num('DP1') + num('DP2'),
    pv2Voltage: num('DV2'),
    pv2Current: num('DC2'),
    pv2Power: num('DP2'),
    collectionTime: validTime ? collectionTime : 0,
    updatedAt: validTime ? new Date(collectionTime * 1000).toISOString() : new Date().toISOString(),
  };
}

/** Placeholder for an inverter that could not be read this time. */
function unavailable(cfg: InverterConfig): SolarInverterData {
  return {
    id: cfg.id,
    label: cfg.label,
    ratedKwp: cfg.ratedKwp,
    ok: false,
    powerNow: 0,
    energyToday: 0,
    energyTotal: 0,
    status: 'unknown',
    temperature: 0,
    pvVoltage: 0,
    pvCurrent: 0,
    pvPower: 0,
    pv2Voltage: 0,
    pv2Current: 0,
    pv2Power: 0,
    collectionTime: 0,
    updatedAt: new Date().toISOString(),
  };
}

function aggregateStatus(readable: SolarInverterData[]): SolarStatus {
  if (readable.length === 0) return 'unknown';
  if (readable.some((i) => i.status === 'alarm')) return 'alarm';
  if (readable.every((i) => i.status === 'offline')) return 'offline';
  if (readable.some((i) => i.status === 'online')) return 'online';
  return 'unknown';
}

function computeTotals(inverters: SolarInverterData[]): SolarTotals {
  const readable = inverters.filter((i) => i.ok);
  return {
    powerNow: round(readable.reduce((s, i) => s + i.powerNow, 0)),
    energyToday: round(readable.reduce((s, i) => s + i.energyToday, 0)),
    energyTotal: round(readable.reduce((s, i) => s + i.energyTotal, 0)),
    ratedKwp: round(inverters.reduce((s, i) => s + i.ratedKwp, 0)),
    status: aggregateStatus(readable),
  };
}

/** POST currentData for one inverter. Returns parsed body, or null on failure. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchCurrent(token: string, sn: string): Promise<any | null> {
  const res = await fetchWithTimeout(CURRENT_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ deviceSn: sn }),
  });
  if (!res) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as any;
  // Solarman returns HTTP 200 with success:false on an expired/invalid token.
  if (data?.success === false && !Array.isArray(data?.dataList)) return null;
  return data;
}

/**
 * Fetch every inverter in parallel with a KV-cached token. If NONE answers, the token is
 * probably stale: drop it and retry once with a fresh one. Returns null if the token
 * cannot be obtained or nothing answers even after the retry.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAll(env: Env): Promise<Array<any | null> | null> {
  const run = (token: string) => Promise.all(INVERTERS.map((inv) => fetchCurrent(token, inv.sn)));

  let token = await getToken(env);
  if (!token) return null;

  let results = await run(token);
  if (results.every((r) => r === null)) {
    await env.TOKENS.delete(TOKEN_KV_KEY);
    token = await getToken(env, true);
    if (!token) return null;
    results = await run(token);
  }
  return results.every((r) => r === null) ? null : results;
}

// GET /api/solar/token/refresh — force a new token, store it in KV (token never leaves the server).
solarRouter.get('/token/refresh', async (c) => {
  const minted = await mintToken(c.env);
  if (!minted) {
    return c.json({ success: false, expiresIn: 0 } satisfies SolarTokenRefreshResult, 503);
  }
  return c.json({ success: true, expiresIn: minted.expiresIn } satisfies SolarTokenRefreshResult);
});

// GET /api/solar/current — live PV data per inverter plus combined totals.
solarRouter.get('/current', async (c) => {
  const results = await fetchAll(c.env);
  if (!results) return c.json({ error: 'solarman_unavailable' }, 503);

  const inverters = INVERTERS.map((cfg, i) => (results[i] ? parseCurrent(cfg, results[i]) : unavailable(cfg)));
  return c.json({
    inverters,
    total: computeTotals(inverters),
    updatedAt: new Date().toISOString(),
  } satisfies SolarCurrentData);
});

// GET /api/solar/history?range=day&date=2026-12-26 — production of each installation:
// power through a day, or energy per day, month or year.
solarRouter.get('/history', async (c) => {
  const period = parsePeriod(c.req.query('range'), c.req.query('date'), new Date());
  if (!period) return c.json({ error: 'invalid_period' }, 400);
  const history = await readHistory(c.env, period);
  return history ? c.json(history) : c.json({ error: 'solarman_unavailable' }, 503);
});

// GET /api/solar/debug — raw Solarman dataList per inverter, to verify key names
// (e.g. for a new inverter model). Temporary diagnostic; safe to remove once verified.
solarRouter.get('/debug', async (c) => {
  const results = await fetchAll(c.env);
  if (!results) return c.json({ error: 'solarman_unavailable' }, 503);

  const out: SolarDebugInverter[] = INVERTERS.map((cfg, i) => {
    const d = results[i];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list: any[] = Array.isArray(d?.dataList) ? d.dataList : [];
    return {
      id: cfg.id,
      sn: cfg.sn,
      ok: d !== null,
      deviceState: typeof d?.deviceState === 'number' ? d.deviceState : null,
      collectionTime: typeof d?.collectionTime === 'number' ? d.collectionTime : null,
      dataList: list.map((it) => ({
        key: String(it?.key ?? ''),
        name: String(it?.name ?? ''),
        value: String(it?.value ?? ''),
        unit: it?.unit != null ? String(it.unit) : null,
      })),
    };
  });
  return c.json(out);
});
