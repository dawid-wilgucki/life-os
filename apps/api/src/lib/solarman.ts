import type { Env } from '../types';

const BASE_URL = 'https://globalapi.solarmanpv.com';
const TOKEN_URL = `${BASE_URL}/account/v1.0/token`;

export interface InverterConfig {
  id: string;
  label: string;
  /** Inverter SN (not the COLLECTOR/logger SN) — currentData is reported per inverter. */
  sn: string;
  /** Installed PV capacity, kWp. */
  ratedKwp: number;
}

// All installations share one Solarman account/token. Serial numbers are not secrets.
export const INVERTERS: InverterConfig[] = [
  { id: 'inst1', label: 'Instalacja 1', sn: 'T620400072248491', ratedKwp: 3.69 },
  { id: 'inst2', label: 'Instalacja 2', sn: 'T621000002615458', ratedKwp: 5.1 },
];

export const TOKEN_KV_KEY = 'solarman_token';
// Fallback TTL if Solarman omits expires_in (~60d token, keep a safety margin).
const DEFAULT_TTL = 55 * 24 * 3600;
// Drop the cached token this long before its real expiry.
const TTL_MARGIN = 3600;

/** fetch() with an abort timeout. Null on a network failure, and on an HTTP error unless `anyStatus`. */
export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000, anyStatus = false): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    return res.ok || anyStatus ? res : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Mint a fresh token from Solarman and cache it in KV. Null when Solarman refused. */
export async function mintToken(env: Env): Promise<{ token: string; expiresIn: number } | null> {
  const url = `${TOKEN_URL}?appId=${encodeURIComponent(env.SOLARMAN_APP_ID)}&language=en`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appSecret: env.SOLARMAN_APP_SECRET,
      email: env.SOLARMAN_EMAIL,
      password: env.SOLARMAN_PASSWORD_SHA256,
    }),
  }, 8000, true);
  if (!res) {
    console.warn('solarman login failed: no answer');
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json().catch(() => null)) as any;
  const token: string | undefined = data?.access_token;
  if (!token || data?.success === false) {
    // Only the code and its description: the answer of a good login holds the token.
    console.warn(`solarman login failed: ${res.status} ${String(data?.code ?? '')} ${String(data?.msg ?? '')}`);
    return null;
  }

  // expires_in comes back as a string, e.g. "5183999".
  const expiresIn = Number(data?.expires_in);
  const ttl = Number.isFinite(expiresIn) && expiresIn > TTL_MARGIN ? expiresIn - TTL_MARGIN : DEFAULT_TTL;

  // The free KV plan has a daily write limit; the token is good without the copy too.
  await env.TOKENS.put(TOKEN_KV_KEY, token, { expirationTtl: ttl }).catch((err) =>
    console.warn('solarman token not kept', err),
  );
  return { token, expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : ttl };
}

/** Cached token from KV, or mint a new one (unless forceRefresh). */
export async function getToken(env: Env, forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const cached = await env.TOKENS.get(TOKEN_KV_KEY);
    if (cached) return cached;
  }
  // Not read back from KV: it may still serve the old token for a while.
  return (await mintToken(env))?.token ?? null;
}

/** Codes of a missing, invalid or expired token. */
const AUTH_CODES = new Set(['2101017', '2101019', '2101025']);
const TOO_OFTEN = '2101002';
/** Not a failure: the plant has nothing for that time, e.g. from before it was built. */
const NO_RECORDS = '2101016';

/**
 * One call to Solarman; null when it failed. Solarman answers HTTP 200 also for
 * errors. A stale token is renewed once, and a "too frequently" is tried again.
 */
export async function callSolarman<T>(env: Env, path: string, body: unknown): Promise<T | null> {
  let renew = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const token = await getToken(env, renew);
    if (!token) return null;
    renew = false;
    const res = await fetchWithTimeout(
      `${BASE_URL}${path}?language=en`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      },
      8000,
      true,
    );
    if (!res) return null;
    const data = (await res.json().catch(() => null)) as { success?: boolean; code?: unknown; msg?: unknown } | null;
    if (res.ok && data && data.success !== false) return data as T;

    const code = String(data?.code ?? res.status);
    if (code === NO_RECORDS) return {} as T;
    if (attempt === 0 && (res.status === 401 || AUTH_CODES.has(code))) renew = true;
    else if (code === TOO_OFTEN) await new Promise((resolve) => setTimeout(resolve, 1000));
    else {
      console.warn(`solarman ${path} failed: ${code} ${String(data?.msg ?? '')}`);
      return null;
    }
  }
  return null;
}
