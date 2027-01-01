import type { SessionPayload } from './lib/jwt';

/** Worker bindings: KV + non-secret vars + secrets (see .dev.vars.example). */
export interface Env {
  // Bindings
  TOKENS: KVNamespace;
  /** Cloudflare Workers AI. */
  AI: Ai;

  // Vars
  FRONTEND_ORIGIN: string;

  // Secrets
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  JWT_SECRET: string;
  /** Optional: comma-separated emails that may sign in besides the stored accounts. Private, never commit them. */
  ALLOWED_EMAILS?: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  /** Google AI Studio key: the fallback when Workers AI fails or its daily allowance runs out. */
  GEMINI_API_KEY?: string;
  /** Google Calendar IDs for shared parent calendars (optional). */
  PARENT_MOM_CALENDAR_ID?: string;
  PARENT_DAD_CALENDAR_ID?: string;
  // Solarman PV monitoring (globalapi.solarmanpv.com).
  SOLARMAN_APP_ID: string;
  SOLARMAN_APP_SECRET: string;
  SOLARMAN_EMAIL: string;
  SOLARMAN_PASSWORD_SHA256: string;
  // Shelly Cloud Control API (personal account; "Authorization cloud key" + server).
  SHELLY_AUTH_KEY?: string;
  SHELLY_SERVER_URI?: string;
  /** Optional: secret path segment for /hooks/shelly/<secret> (device webhooks). */
  SHELLY_WEBHOOK_SECRET?: string;
  /** Twelve Data personal/internal-use API key. Keep it in Worker secrets only. */
  TWELVE_DATA_API_KEY?: string;
  /** TMDB "API Read Access Token" for film details. Keep it in Worker secrets only. */
  TMDB_READ_TOKEN?: string;
  /** myfund.pl read-only API key. Keep it in Worker secrets only. */
  MYFUND_API_KEY?: string;
  /** myfund portfolio names as a JSON array. Private, so they stay out of this public repository. */
  MYFUND_PORTFOLIOS?: string;
  /** Address of the camera bridge in the private Tailscale network, e.g. https://<computer>.ts.net:8443 */
  CAMERA_BASE_URL?: string;
  /** Shared with the bridge; signs the short-lived tokens that open the video. */
  CAMERA_BRIDGE_SECRET?: string;
}

/** Per-request values set by middleware and read by route handlers. */
export interface Variables {
  session: SessionPayload;
}

/** Convenience generic for `new Hono<AppContext>()` and middleware factories. */
export type AppContext = { Bindings: Env; Variables: Variables };
