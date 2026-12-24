import { Hono } from 'hono';
import type { CameraSession } from '@life-os/shared-types';
import type { AppContext } from '../types';
import { requireAuth } from '../middleware/auth';
import { signJwt } from '../lib/jwt';

/** Only has to outlive opening the connection; the browser asks again when it reconnects. */
const TOKEN_TTL_SECONDS = 120;

export const cameraRouter = new Hono<AppContext>();
cameraRouter.use('*', requireAuth);

// GET /api/camera — where the video is and a token to open it. The video itself never passes
// through Cloudflare: the browser takes it from the bridge inside the Tailscale network.
cameraRouter.get('/', async (c) => {
  const { CAMERA_BASE_URL, CAMERA_BRIDGE_SECRET } = c.env;
  if (!CAMERA_BASE_URL || !CAMERA_BRIDGE_SECRET) return c.json({ error: 'camera_not_configured' }, 503);

  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const session: CameraSession = {
    baseUrl: CAMERA_BASE_URL.trim().replace(/\/+$/, ''),
    token: await signJwt({ aud: 'camera', exp }, CAMERA_BRIDGE_SECRET.trim()),
  };
  c.header('Cache-Control', 'no-store');
  return c.json(session);
});
