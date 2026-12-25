// Google Drive access for the bookshelf. It uses its own grant with the
// `drive.file` scope, so it only ever sees files this app created. The main
// login (lib/google.ts) keeps the full `drive` scope the wardrobe needs.

import type { BookFormat } from '@life-os/shared-types';
import type { Env } from '../types';
import { exchangeCode, refreshAccessToken } from './google';
import { createSupabase } from './supabase';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'Książki Life.OS';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';

export const BOOK_MIME: Record<BookFormat, string> = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  mobi: 'application/x-mobipocket-ebook',
};

const STATE_PREFIX = 'books.';
const STATE_TTL = 600; // 10 minutes
const stateKey = (state: string) => `books_state:${state}`;
const tokenKey = (accountId: string) => `books_token:${accountId}`;

export class DriveError extends Error {
  constructor(
    readonly code: 'drive_not_connected' | 'drive_error' | 'file_missing' | 'invalid_state' | 'drive_access_missing',
    readonly status: 400 | 404 | 409 | 502,
  ) {
    super(code);
  }
}

// ---------------------------------------------------------------- connecting

/** Consent URL for the narrow grant. The state is tied to the signed-in account. */
export async function startConnect(env: Env, accountId: string, email: string): Promise<string> {
  const state = STATE_PREFIX + crypto.randomUUID();
  await env.TOKENS.put(stateKey(state), accountId, { expirationTtl: STATE_TTL });
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    // Must stay off: otherwise Google adds the scopes of the main login.
    include_granted_scopes: 'false',
    login_hint: email,
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/**
 * The shared OAuth callback calls this first. For a bookshelf request it
 * returns the page to go back to; the signed-in app then finishes the
 * connection itself, so nobody can attach a Drive with just a link.
 */
export function booksReturnUrl(env: Env, state?: string, code?: string): string | null {
  if (!state?.startsWith(STATE_PREFIX)) return null;
  const result = new URLSearchParams(code ? { drive: 'ok', state, code } : { drive: 'error' });
  return `${env.FRONTEND_ORIGIN}/books#${result}`;
}

export async function finishConnect(env: Env, accountId: string, state: string, code: string): Promise<void> {
  if (!state || !code || (await env.TOKENS.get(stateKey(state))) !== accountId) {
    throw new DriveError('invalid_state', 400);
  }
  await env.TOKENS.delete(stateKey(state));

  const token = await exchangeCode(env, code).catch((err) => {
    console.error('books: code exchange failed', err);
    throw new DriveError('drive_error', 502);
  });
  // The user can untick the permission on Google's screen.
  if (!token.refresh_token || !token.scope?.split(' ').includes(SCOPE)) {
    throw new DriveError('drive_access_missing', 400);
  }
  const { error } = await createSupabase(env)
    .from('google_accounts')
    .update({ books_refresh_token: token.refresh_token })
    .eq('id', accountId);
  if (error) throw new Error(`books: saving the grant failed: ${error.message}`);
  await cacheToken(env, accountId, token.access_token, token.expires_in);
}

// ------------------------------------------------------------------- tokens

async function cacheToken(env: Env, accountId: string, token: string, expiresIn: number): Promise<void> {
  await env.TOKENS.put(tokenKey(accountId), token, { expirationTtl: Math.max(60, expiresIn - 60) });
}

async function getToken(env: Env, accountId: string, forceRefresh: boolean): Promise<string> {
  const cached = forceRefresh ? null : await env.TOKENS.get(tokenKey(accountId));
  if (cached) return cached;

  const accounts = createSupabase(env).from('google_accounts');
  const { data, error } = await accounts.select('books_refresh_token').eq('id', accountId).maybeSingle();
  if (error) throw new Error(`books: reading the grant failed: ${error.message}`);
  if (!data?.books_refresh_token) throw new DriveError('drive_not_connected', 409);

  try {
    const token = await refreshAccessToken(env, data.books_refresh_token as string);
    await cacheToken(env, accountId, token.access_token, token.expires_in);
    return token.access_token;
  } catch (err) {
    if (!String(err).includes('invalid_grant')) {
      console.error('books: token refresh failed', err);
      throw new DriveError('drive_error', 502);
    }
    // Expired or withdrawn for good: forget it, so the app offers to reconnect.
    // Only this one: a new grant may have been saved in the meantime.
    await createSupabase(env)
      .from('google_accounts')
      .update({ books_refresh_token: null })
      .eq('id', accountId)
      .eq('books_refresh_token', data.books_refresh_token);
    throw new DriveError('drive_not_connected', 409);
  }
}

async function driveFetch(env: Env, accountId: string, url: string, init: RequestInit = {}): Promise<Response> {
  const send = async (forceRefresh: boolean) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${await getToken(env, accountId, forceRefresh)}`);
    return fetch(url, { ...init, headers });
  };
  let res = await send(false);
  if (res.status === 401) res = await send(true);
  if (res.ok) return res;
  if (res.status === 404) throw new DriveError('file_missing', 404);
  console.error('books: Drive answered', res.status, (await res.text()).slice(0, 500));
  throw new DriveError('drive_error', 502);
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// -------------------------------------------------------------------- files

async function folderId(env: Env, accountId: string): Promise<string> {
  const q = `name = '${FOLDER}' and mimeType = '${FOLDER_TYPE}' and trashed = false`;
  const found = await driveFetch(env, accountId, `${FILES}?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`);
  const { files } = (await found.json()) as { files?: { id: string }[] };
  if (files?.[0]) return files[0].id;
  const created = await driveFetch(env, accountId, `${FILES}?fields=id`, json('POST', { name: FOLDER, mimeType: FOLDER_TYPE }));
  return ((await created.json()) as { id: string }).id;
}

/**
 * Open an upload and return its one-time address. The browser sends the file
 * there directly; Google allows that for the origin given here.
 */
export async function startUpload(
  env: Env,
  accountId: string,
  file: { name: string; format: BookFormat; size: number },
  origin: string,
): Promise<string> {
  const parent = await folderId(env, accountId);
  const init = json('POST', { name: file.name, mimeType: BOOK_MIME[file.format], parents: [parent] });
  const res = await driveFetch(env, accountId, `${UPLOAD}?uploadType=resumable`, {
    ...init,
    headers: {
      ...init.headers,
      Origin: origin,
      'X-Upload-Content-Type': BOOK_MIME[file.format],
      'X-Upload-Content-Length': String(file.size),
    },
  });
  const url = res.headers.get('location');
  if (!url) throw new DriveError('drive_error', 502);
  return url;
}

const fileUrl = (id: string) => `${FILES}/${encodeURIComponent(id)}`;

export async function fileSize(env: Env, accountId: string, id: string): Promise<number> {
  const res = await driveFetch(env, accountId, `${fileUrl(id)}?fields=size`);
  return Number(((await res.json()) as { size?: string }).size ?? 0);
}

export function downloadFile(env: Env, accountId: string, id: string): Promise<Response> {
  return driveFetch(env, accountId, `${fileUrl(id)}?alt=media`);
}

export async function renameFile(env: Env, accountId: string, id: string, name: string): Promise<void> {
  await driveFetch(env, accountId, `${fileUrl(id)}?fields=id`, json('PATCH', { name }));
}

/** Move to the Drive trash. A file that is already gone is fine. */
export async function trashFile(env: Env, accountId: string, id: string): Promise<void> {
  try {
    await driveFetch(env, accountId, `${fileUrl(id)}?fields=id`, json('PATCH', { trashed: true }));
  } catch (err) {
    if (!(err instanceof DriveError && err.code === 'file_missing')) throw err;
  }
}
