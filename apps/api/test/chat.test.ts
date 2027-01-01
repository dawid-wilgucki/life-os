import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatResponse } from '@life-os/shared-types';
import worker from '../src/index';
import { signSession } from '../src/lib/jwt';
import { upcomingDays } from '../src/routes/chat';
import type { Env } from '../src/types';
import { fakeKv } from './fake-kv';

// The session's account exists; auth.test.ts covers the check itself.
vi.mock('../src/lib/accounts', () => ({ accountExists: async () => true }));

const call = (name: string, args: unknown) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name, arguments: JSON.stringify(args) } }] } }] });
const say = (content: string) => ({ choices: [{ message: { content } }] });
const inbox = call('add_inbox_item', { text: 'kupić kwiaty' });

const run = vi.fn<() => Promise<unknown>>();
const gemini = vi.fn<() => Response>();
/** Writes made through the tools, as [path, body]. */
let writes: Array<[string, unknown]>;
let env: Env;

beforeEach(async () => {
  writes = [];
  const { kv } = fakeKv();
  kv.delete = async () => {};
  await kv.put('access_token:user', 'token');
  env = { TOKENS: kv, AI: { run }, GEMINI_API_KEY: 'key', JWT_SECRET: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', FRONTEND_ORIGIN: 'https://app.test' } as unknown as Env;
  run.mockReset();
  gemini.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Workers have WebSocket, Node 20 in CI does not, and supabase-js insists on one.
  vi.stubGlobal('WebSocket', class {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.host.startsWith('generativelanguage')) return gemini();
    if (init?.method === 'POST') writes.push([url.pathname, JSON.parse(init.body as string)]);
    return Response.json(url.host === 'db.test' ? [] : {});
  });
});
afterEach(() => vi.unstubAllGlobals());

async function chat(): Promise<{ status: number; body: ChatResponse & { error?: string } }> {
  const jwt = await signSession({ sub: 'user', email: 'test@example.com' }, 'secret');
  const request = new Request('https://api.test/api/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', text: 'Dodaj do inboxa: kupić kwiaty' }] }),
  });
  const response = await worker.fetch!(request as never, env, { waitUntil() {}, passThroughOnException() {} } as never);
  return { status: response.status, body: await response.json() };
}

it('lists the coming days by the Warsaw calendar', () => {
  const days = upcomingDays(new Date('2026-12-23T23:30:00Z')).split('\n');
  expect(days).toHaveLength(14);
  expect(days.slice(0, 5)).toEqual(['- 2026-12-24 czwartek (dziś)', '- 2026-12-25 piątek (jutro)', '- 2026-12-26 sobota', '- 2026-12-27 niedziela', '- 2026-12-28 poniedziałek']);
  expect(upcomingDays(new Date('2026-10-24T22:30:00Z'))).toContain('- 2026-10-26 poniedziałek (jutro)');
});

it('runs the tool, then answers', async () => {
  run.mockResolvedValueOnce(inbox).mockResolvedValueOnce(say('Dodane.'));
  expect((await chat()).body).toEqual({ reply: 'Dodane.', actions_taken: ['Dodano do inboxa: "kupić kwiaty"'], model: 'gpt-oss-120b (Cloudflare)' });
  expect(writes).toEqual([['/rest/v1/inbox_items', { text: 'kupić kwiaty', source: 'web', status: 'new' }]]);
});

it('does not repeat an action when Gemini takes over and asks for it again', async () => {
  run.mockResolvedValueOnce(inbox).mockRejectedValue(new Error('3036: daily free allocation'));
  gemini
    .mockReturnValueOnce(Response.json({ candidates: [{ content: { parts: [{ functionCall: { name: 'add_inbox_item', args: { text: 'kupić kwiaty' } } }] } }] }))
    .mockReturnValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: 'Gotowe.' }] } }] }));
  expect((await chat()).body).toMatchObject({ reply: 'Gotowe.', model: 'Gemini', actions_taken: ['Dodano do inboxa: "kupić kwiaty"'] });
  expect(writes).toHaveLength(1);
});

it('reports a finished action even if every model then fails', async () => {
  run.mockResolvedValueOnce(inbox).mockRejectedValue(new Error('down'));
  gemini.mockReturnValue(new Response('', { status: 400 }));
  const { status, body } = await chat();
  expect(status).toBe(200);
  expect(body.actions_taken).toEqual(['Dodano do inboxa: "kupić kwiaty"']);
  expect(body.reply).not.toBe('');
});

it('returns an error when no model answers and nothing was done', async () => {
  run.mockRejectedValue(new Error('down'));
  gemini.mockReturnValue(new Response('', { status: 400 }));
  expect(await chat()).toEqual({ status: 502, body: { error: 'ai_unavailable' } });
});

it('stops a model that never stops calling tools', async () => {
  let n = 0;
  run.mockImplementation(async () => call('add_inbox_item', { text: `x${n++}` }));
  expect((await chat()).body.actions_taken).toHaveLength(5);
});

it('sends the task due date in the form Google accepts', async () => {
  run.mockResolvedValueOnce(call('create_task', { title: 'Dentysta', list_id: '@default', due: '2026-12-28T00:00:00' })).mockResolvedValueOnce(say('Ok.'));
  await chat();
  expect(writes[0][1]).toEqual({ title: 'Dentysta', due: '2026-12-28T00:00:00.000Z' });
});

it('rejects a date on another weekday than the user named, until the model corrects it', async () => {
  const task = (due: string) => call('create_task', { title: 'Paczka', list_id: '@default', due, weekday: 'środę' });
  run.mockResolvedValueOnce(task('2026-12-31')).mockResolvedValueOnce(task('2026-12-30')).mockResolvedValueOnce(say('Ok.'));
  expect((await chat()).body.actions_taken).toEqual(['Utworzono zadanie: "Paczka" (termin: środa, 2026-12-30)']);
  expect(writes.map(([, body]) => (body as { due: string }).due)).toEqual(['2026-12-30T00:00:00.000Z']);
});

it('gives calendar events the Warsaw time zone, which Google requires', async () => {
  run.mockResolvedValueOnce(call('create_calendar_event', { summary: 'Lekarz', start: '2026-12-25T15:30:00', end: '2026-12-25T16:30:00' })).mockResolvedValueOnce(say('Ok.'));
  await chat();
  expect(writes[0][1]).toMatchObject({ start: { dateTime: '2026-12-25T15:30:00', timeZone: 'Europe/Warsaw' }, end: { timeZone: 'Europe/Warsaw' } });
});
