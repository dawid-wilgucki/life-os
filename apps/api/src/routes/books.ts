import { Hono } from 'hono';
import type { Book, BookFormat, BookShelf, SaveBookInput, StartUploadInput, UpdateBookInput } from '@life-os/shared-types';
import type { AppContext } from '../types';
import { requireAuth } from '../middleware/auth';
import {
  BOOK_MIME,
  DriveError,
  downloadFile,
  fileSize,
  finishConnect,
  renameFile,
  startConnect,
  startUpload,
  trashFile,
} from '../lib/books-drive';
import { verifySession } from '../lib/jwt';
import { createSupabase } from '../lib/supabase';

export const booksRouter = new Hono<AppContext>();

const FORMATS: BookFormat[] = ['pdf', 'epub', 'mobi'];
const MAX_TITLE = 300;
const MAX_SIZE = 500 * 1024 * 1024;
const MAX_COVER = 200_000; // base64 characters, same as the check in 0019
const COLUMNS = 'id, title, format, size_bytes, has_cover, progress, reading_position, created_at, updated_at';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toBook(row: any): Book {
  return {
    id: row.id,
    title: row.title,
    format: row.format,
    sizeBytes: Number(row.size_bytes),
    hasCover: row.has_cover,
    progress: row.progress,
    position: row.reading_position ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().slice(0, MAX_TITLE) || null;
}

/** A base64 JPEG without the data: prefix. "/9j/" is how every JPEG starts. */
function isCover(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_COVER && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export function parseStartUpload(body: unknown): StartUploadInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const title = parseTitle(body.title);
  if (!title) return { error: 'title_required' };
  if (!FORMATS.includes(body.format as BookFormat)) return { error: 'invalid_format' };
  const size = body.sizeBytes;
  if (!Number.isInteger(size) || (size as number) < 1) return { error: 'invalid_size' };
  if ((size as number) > MAX_SIZE) return { error: 'file_too_big' };
  return { title, format: body.format as BookFormat, sizeBytes: size as number };
}

export function parseSaveBook(body: unknown): SaveBookInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const title = parseTitle(body.title);
  if (!title) return { error: 'title_required' };
  if (!FORMATS.includes(body.format as BookFormat)) return { error: 'invalid_format' };
  if (typeof body.fileId !== 'string' || !/^[\w-]{1,200}$/.test(body.fileId)) return { error: 'invalid_file' };
  if (body.cover !== undefined && !isCover(body.cover)) return { error: 'invalid_cover' };
  return { title, format: body.format as BookFormat, fileId: body.fileId, cover: body.cover };
}

export function parseUpdateBook(body: unknown): UpdateBookInput | { error: string } {
  if (!isRecord(body)) return { error: 'invalid_body' };
  const out: UpdateBookInput = {};
  if (body.title !== undefined) {
    const title = parseTitle(body.title);
    if (!title) return { error: 'title_required' };
    out.title = title;
  }
  if (body.cover !== undefined) {
    if (!isCover(body.cover)) return { error: 'invalid_cover' };
    out.cover = body.cover;
  }
  if (body.progress !== undefined) {
    const progress = body.progress as number;
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) return { error: 'invalid_progress' };
    out.progress = progress;
  }
  if (body.position !== undefined) {
    const { index, anchor } = (isRecord(body.position) ? body.position : {}) as Record<string, number>;
    if (!Number.isInteger(index) || index < 0 || index > 1e6 || !(typeof anchor === 'number' && anchor >= 0 && anchor <= 1)) {
      return { error: 'invalid_position' };
    }
    out.position = { index, anchor };
  }
  return Object.keys(out).length ? out : { error: 'nothing_to_update' };
}

booksRouter.onError((err, c) => {
  if (err instanceof DriveError) return c.json({ error: err.code }, err.status);
  console.error('books error', err);
  return c.json({ error: 'internal_error' }, 500);
});

// GET /api/books/:id/cover — <img> cannot send Authorization, so the token is
// accepted via ?token= too, like the wardrobe photos. Registered before
// requireAuth so it can do its own check.
booksRouter.get('/:id/cover', async (c) => {
  const token = c.req.header('Authorization')?.replace('Bearer ', '') ?? c.req.query('token') ?? '';
  const session = token ? await verifySession(token, c.env.JWT_SECRET) : null;
  if (!session) return c.json({ error: 'unauthorized' }, 401);

  const { data, error } = await createSupabase(c.env)
    .from('books')
    .select('cover')
    .eq('id', c.req.param('id'))
    .eq('account_id', session.sub)
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data?.cover) return c.json({ error: 'not_found' }, 404);
  return c.body(Uint8Array.from(atob(data.cover as string), (ch) => ch.charCodeAt(0)).buffer, 200, {
    'content-type': 'image/jpeg',
    'x-content-type-options': 'nosniff',
    // The address changes with every edit (?v=), so the browser can keep it.
    'cache-control': 'private, max-age=31536000, immutable',
  });
});

booksRouter.use('*', requireAuth);

// GET /api/books — newest first, plus whether Drive is connected.
booksRouter.get('/', async (c) => {
  const db = createSupabase(c.env);
  const accountId = c.get('session').sub;
  const [books, account] = await Promise.all([
    db.from('books').select(COLUMNS).eq('account_id', accountId).order('created_at', { ascending: false }),
    db.from('google_accounts').select('books_refresh_token').eq('id', accountId).maybeSingle(),
  ]);
  const error = books.error ?? account.error;
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  const shelf: BookShelf = {
    driveConnected: !!account.data?.books_refresh_token,
    books: (books.data ?? []).map(toBook),
  };
  return c.json(shelf);
});

// POST /api/books/drive/connect — address of Google's consent screen.
booksRouter.post('/drive/connect', async (c) => {
  const { sub, email } = c.get('session');
  return c.json({ url: await startConnect(c.env, sub, email) });
});

// POST /api/books/drive/finish — the signed-in app brings back Google's code.
booksRouter.post('/drive/finish', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!isRecord(body)) return c.json({ error: 'invalid_body' }, 400);
  await finishConnect(c.env, c.get('session').sub, String(body.state ?? ''), String(body.code ?? ''));
  return c.body(null, 204);
});

// POST /api/books/upload — one-time address the browser sends the file to.
booksRouter.post('/upload', async (c) => {
  const input = parseStartUpload(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);
  const uploadUrl = await startUpload(
    c.env,
    c.get('session').sub,
    { name: `${input.title}.${input.format}`, format: input.format, size: input.sizeBytes },
    c.req.header('Origin') ?? c.env.FRONTEND_ORIGIN,
  );
  return c.json({ uploadUrl });
});

// POST /api/books — put an uploaded file on the shelf. Safe to repeat.
booksRouter.post('/', async (c) => {
  const input = parseSaveBook(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const size = await fileSize(c.env, c.get('session').sub, input.fileId);
  const { data, error } = await createSupabase(c.env)
    .from('books')
    .upsert(
      {
        account_id: c.get('session').sub,
        title: input.title,
        format: input.format,
        size_bytes: size,
        drive_file_id: input.fileId,
        cover: input.cover ?? null,
      },
      { onConflict: 'drive_file_id' },
    )
    .select(COLUMNS)
    .single();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  return c.json(toBook(data), 201);
});

// PATCH /api/books/:id
booksRouter.patch('/:id', async (c) => {
  const input = parseUpdateBook(await c.req.json().catch(() => null));
  if ('error' in input) return c.json(input, 400);

  const { position, ...changes } = input;
  const { data, error } = await createSupabase(c.env)
    .from('books')
    .update({ ...changes, ...(position && { reading_position: position }) })
    .eq('id', c.req.param('id'))
    .eq('account_id', c.get('session').sub)
    .select(`${COLUMNS}, drive_file_id`)
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  if (input.title) {
    // Nice to have: the shelf and downloads use the title from the database.
    await renameFile(c.env, c.get('session').sub, data.drive_file_id, `${data.title}.${data.format}`).catch((err) =>
      console.warn('books: rename on Drive failed', err),
    );
  }
  return c.json(toBook(data));
});

// GET /api/books/:id/file — stream the book from Drive.
booksRouter.get('/:id/file', async (c) => {
  const { data, error } = await createSupabase(c.env)
    .from('books')
    .select('drive_file_id, format, size_bytes')
    .eq('id', c.req.param('id'))
    .eq('account_id', c.get('session').sub)
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  const file = await downloadFile(c.env, c.get('session').sub, data.drive_file_id);
  return new Response(file.body, {
    headers: {
      'content-type': BOOK_MIME[data.format as BookFormat],
      'content-length': file.headers.get('content-length') ?? String(data.size_bytes),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
});

// DELETE /api/books/:id — the file goes to the Drive trash first, so a failure
// never leaves a file without its book.
booksRouter.delete('/:id', async (c) => {
  const accountId = c.get('session').sub;
  const books = () => createSupabase(c.env).from('books');
  const { data, error } = await books()
    .select('drive_file_id')
    .eq('id', c.req.param('id'))
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) return c.json({ error: 'db_error', detail: error.message }, 500);
  if (!data) return c.body(null, 204);
  await trashFile(c.env, accountId, data.drive_file_id);
  const removed = await books().delete().eq('id', c.req.param('id')).eq('account_id', accountId);
  if (removed.error) return c.json({ error: 'db_error', detail: removed.error.message }, 500);
  return c.body(null, 204);
});
