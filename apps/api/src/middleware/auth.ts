import { createMiddleware } from 'hono/factory';
import type { AppContext, Env } from '../types';
import { accountExists } from '../lib/accounts';
import { verifySession, type SessionPayload } from '../lib/jwt';

/**
 * The session behind a token, or null. A valid signature is not enough: a
 * session lasts 30 days, so its account must still be in `google_accounts`.
 * Deleting the row there ends the account's sessions at once. Throws (500, not
 * 401) when the database cannot be read, so an outage does not log the owner out.
 */
export async function readSession(env: Env, token: string): Promise<SessionPayload | null> {
  const session = token ? await verifySession(token, env.JWT_SECRET) : null;
  return session && (await accountExists(env, session.sub)) ? session : null;
}

/**
 * Gate for /api/* routes. Expects `Authorization: Bearer <session-jwt>`,
 * verifies it, and exposes the payload via `c.get('session')`.
 */
export const requireAuth = createMiddleware<AppContext>(async (c, next) => {
  const header = c.req.header('Authorization') ?? '';
  const session = await readSession(c.env, header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!session) return c.json({ error: 'unauthorized' }, 401);

  c.set('session', session);
  await next();
});
