import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { parseSaveBook, parseStartUpload, parseUpdateBook } from '../src/routes/books';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

// The session's account exists; auth.test.ts covers the check itself.
vi.mock('../src/lib/accounts', () => ({ accountExists: async () => true }));

const COVER = '/9j/4AAQ';
const row = {
  id: 'b1', title: 'Lalka', format: 'epub', size_bytes: 5, has_cover: true, drive_file_id: 'f1',
  progress: 45, reading_position: { index: 3, anchor: 0.5 },
  created_at: '2026-12-25T10:00:00Z', updated_at: '2026-12-25T11:00:00Z',
};
const book = {
  id: 'b1', title: 'Lalka', format: 'epub', sizeBytes: 5, hasCover: true,
  progress: 45, position: { index: 3, anchor: 0.5 },
  createdAt: '2026-12-25T10:00:00Z', updatedAt: '2026-12-25T11:00:00Z',
};

type Sent = { method: string; url: URL; headers: Headers; body: string };
let sent: Sent[];
let grant: string | null;
let google: (request: Sent) => Response;
let env: Env;

beforeEach(() => {
  sent = [];
  grant = 'books-refresh';
  google = () => Response.json({});
  env = {
    TOKENS: fakeKv().kv, JWT_SECRET: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
    FRONTEND_ORIGIN: 'https://app.test', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'cs',
    GOOGLE_REDIRECT_URI: 'https://api.test/auth/google/callback',
  } as unknown as Env;
  vi.stubGlobal('WebSocket', class {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const request = { method: init?.method ?? 'GET', url, headers: new Headers(init?.headers), body: String(init?.body ?? '') };
    sent.push(request);
    if (url.pathname === '/token') {
      return new URLSearchParams(request.body).get('refresh_token') === 'expired'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : google(request);
    }
    if (url.host !== 'db.test') return google(request);
    if (url.pathname.endsWith('/google_accounts')) return Response.json({ books_refresh_token: grant });
    if (request.method === 'DELETE') return new Response(null, { status: 204 });
    const cover = url.searchParams.get('select') === 'cover';
    const single = request.headers.get('accept')?.includes('pgrst.object') || url.searchParams.has('id');
    return Response.json(cover ? { cover: COVER } : single ? row : [row]);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const jwt = (sub = 'user') => signSession({ sub, email: 'test@example.com' }, 'secret');
async function api(method: string, path: string, body?: unknown, token?: string) {
  return worker.fetch!(
    new Request(`https://api.test${path}`, {
      method,
      headers: { Authorization: `Bearer ${token ?? (await jwt())}`, Origin: 'https://app.test' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as never,
    env,
    { waitUntil() {}, passThroughOnException() {} } as never,
  );
}
/** Google that grants tokens and answers Drive calls with `drive`. */
const withToken = (drive: (r: Sent) => Response) => (r: Sent) =>
  r.url.pathname === '/token'
    ? Response.json({ access_token: 'narrow', refresh_token: 'new', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.file' })
    : drive(r);

it('needs a session', async () => {
  for (const [method, path] of [['GET', ''], ['GET', '/b1/file'], ['GET', '/b1/cover'], ['POST', '/upload'], ['DELETE', '/b1']]) {
    expect((await api(method, `/api/books${path}`, undefined, 'bad')).status).toBe(401);
  }
  expect(sent).toHaveLength(0);
});

it('lists books without loading the covers', async () => {
  const res = await api('GET', '/api/books');
  expect(await res.json()).toEqual({ driveConnected: true, books: [book] });
  expect(sent[0].url.searchParams.get('select')?.split(',')).not.toContain('cover');
});

it('touches only the books of the signed-in account', async () => {
  google = withToken(() => Response.json({ size: '5' }));
  await api('GET', '/api/books');
  await api('GET', '/api/books/b1/cover');
  await api('GET', '/api/books/b1/file');
  await api('PATCH', '/api/books/b1', { cover: COVER });
  await api('DELETE', '/api/books/b1');
  const queries = sent.filter((r) => r.url.pathname.endsWith('/books'));
  expect(queries).toHaveLength(6);
  for (const query of queries) expect(query.url.searchParams.get('account_id')).toBe('eq.user');

  await api('POST', '/api/books', { title: 'Lalka', format: 'epub', fileId: 'f1' });
  expect(JSON.parse(sent.at(-1)!.body)).toMatchObject({ account_id: 'user', size_bytes: 5 });
});

it('serves a cover to <img>', async () => {
  const res = await worker.fetch!(new Request(`https://api.test/api/books/b1/cover?token=${await jwt()}`) as never, env, {} as never);
  expect(res.headers.get('content-type')).toBe('image/jpeg');
  expect([...new Uint8Array(await res.arrayBuffer())].slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);
});

it('asks Google only for files made by the app', async () => {
  const { url } = (await (await api('POST', '/api/books/drive/connect')).json()) as { url: string };
  const params = new URL(url).searchParams;
  expect(params.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
  expect(params.get('include_granted_scopes')).toBe('false');

  const state = params.get('state')!;
  const back = await worker.fetch!(new Request(`https://api.test/auth/google/callback?state=${state}&code=4/abc`) as never, env, {} as never);
  const target = new URL(back.headers.get('location')!);
  expect(target.origin + target.pathname).toBe('https://app.test/books');
  expect(Object.fromEntries(new URLSearchParams(target.hash.slice(1)))).toEqual({ drive: 'ok', state, code: '4/abc' });

  google = withToken(() => Response.json({}));
  expect((await api('POST', '/api/books/drive/finish', { state, code: 'x' }, await jwt('stranger'))).status).toBe(400);
  expect((await api('POST', '/api/books/drive/finish', { state, code: '4/abc' })).status).toBe(204);
  const saved = sent.find((r) => r.method === 'PATCH')!;
  expect(JSON.parse(saved.body)).toEqual({ books_refresh_token: 'new' });
  expect((await api('POST', '/api/books/drive/finish', { state, code: '4/abc' })).status).toBe(400);
});

it('opens an upload in the app folder and lets the browser send the file', async () => {
  google = withToken((r) => {
    if (r.url.pathname.startsWith('/upload')) return new Response(null, { headers: { location: 'https://up.test/1' } });
    return Response.json(r.method === 'GET' ? { files: [] } : { id: 'folder' });
  });
  const res = await api('POST', '/api/books/upload', { title: 'Lalka', format: 'epub', sizeBytes: 5 });
  expect(await res.json()).toEqual({ uploadUrl: 'https://up.test/1' });
  const bodies = sent.filter((r) => r.method === 'POST' && r.url.host === 'www.googleapis.com');
  expect(JSON.parse(bodies[0].body)).toMatchObject({ name: 'Książki Life.OS' });
  expect(JSON.parse(bodies[1].body)).toMatchObject({ name: 'Lalka.epub', parents: ['folder'] });
  expect(bodies[1].headers.get('origin')).toBe('https://app.test');
  expect(bodies[1].headers.get('authorization')).toBe('Bearer narrow');
});

it('says when Drive has to be connected again', async () => {
  grant = null;
  expect(await (await api('GET', '/api/books/b1/file')).json()).toEqual({ error: 'drive_not_connected' });
  grant = 'expired';
  expect((await api('GET', '/api/books/b1/file')).status).toBe(409);
  expect(JSON.parse(sent.at(-1)!.body)).toEqual({ books_refresh_token: null });
});

it('keeps the book when the file could not be removed', async () => {
  google = withToken(() => new Response('no', { status: 500 }));
  expect((await api('DELETE', '/api/books/b1')).status).toBe(502);
  expect(sent.some((r) => r.method === 'DELETE')).toBe(false);

  google = withToken(() => new Response('gone', { status: 404 }));
  expect((await api('DELETE', '/api/books/b1')).status).toBe(204);
  expect(sent.at(-1)!.method).toBe('DELETE');
});

it('renames the file with the book, and survives a failed rename', async () => {
  google = withToken(() => new Response('no', { status: 500 }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const res = await api('PATCH', '/api/books/b1', { title: ' Lalka ' });
  expect(await res.json()).toEqual(book);
  expect(JSON.parse(sent.find((r) => r.method === 'PATCH')!.body)).toEqual({ title: 'Lalka' });
  expect(JSON.parse(sent.at(-1)!.body)).toEqual({ name: 'Lalka.epub' });
});

it('saves the reading progress without touching Drive', async () => {
  const position = { index: 3, anchor: 0.5 };
  const res = await api('PATCH', '/api/books/b1', { progress: 45, position });
  expect(await res.json()).toEqual(book);
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0].body)).toEqual({ progress: 45, reading_position: position });
});

it('validates input', () => {
  expect(parseStartUpload({ title: 'a', format: 'exe', sizeBytes: 1 })).toEqual({ error: 'invalid_format' });
  expect(parseStartUpload({ title: 'a', format: 'pdf', sizeBytes: 6e8 })).toEqual({ error: 'file_too_big' });
  expect(parseStartUpload({ title: ' ', format: 'pdf', sizeBytes: 1 })).toEqual({ error: 'title_required' });
  expect(parseSaveBook({ title: 'a', format: 'pdf', fileId: '../x' })).toEqual({ error: 'invalid_file' });
  expect(parseSaveBook({ title: 'a', format: 'pdf', fileId: 'f', cover: 'PHN2Zz4=' })).toEqual({ error: 'invalid_cover' });
  expect(parseSaveBook({ title: ' a ', format: 'pdf', fileId: 'f' })).toEqual({ title: 'a', format: 'pdf', fileId: 'f', cover: undefined });
  expect(parseUpdateBook({})).toEqual({ error: 'nothing_to_update' });
  expect(parseUpdateBook({ cover: COVER })).toEqual({ cover: COVER });
  for (const progress of [-1, 101, 4.5, '45', null]) expect(parseUpdateBook({ progress })).toEqual({ error: 'invalid_progress' });
  for (const position of [null, {}, { index: -1, anchor: 0 }, { index: 1, anchor: 2 }, { index: 1, anchor: null }]) {
    expect(parseUpdateBook({ position })).toEqual({ error: 'invalid_position' });
  }
  expect(parseUpdateBook({ progress: 0, position: { index: 0, anchor: 1, x: 1 } })).toEqual({ progress: 0, position: { index: 0, anchor: 1 } });
});
