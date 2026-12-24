import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError, aiChat, aiJson, aiText, extractJson, type AiMessage } from '../src/lib/ai';
import type { Env } from '../src/types';

const run = vi.fn<(model: string, input: { messages: unknown[]; tools?: unknown[] }) => Promise<unknown>>();
const gemini = vi.fn<(body: { contents: unknown[] }) => Response>();
const workersText = (content: string) => ({ choices: [{ message: { content } }] });
const geminiText = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text: 'myślę', thought: true }, { text }] } }] });

let env: Env;
beforeEach(() => {
  env = { AI: { run }, GEMINI_API_KEY: 'key' } as unknown as Env;
  run.mockReset();
  gemini.mockReset().mockReturnValue(geminiText('z Gemini'));
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => gemini(JSON.parse(init.body as string)));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('choosing the provider', () => {
  it('uses Workers AI and leaves Gemini alone while it works', async () => {
    run.mockResolvedValue(workersText('**Termin** 2026\u201112\u201124'));
    expect(await aiText(env, { system: 'S', prompt: 'P' })).toBe('Termin 2026-12-24');
    expect(run.mock.calls[0][1].messages).toEqual([{ role: 'system', content: 'S' }, { role: 'user', content: 'P' }]);
    expect(gemini).not.toHaveBeenCalled();
  });

  it.each([
    ['the daily allowance is used up', () => Promise.reject(new Error('3036: used up your daily free allocation'))],
    ['the answer is empty', () => Promise.resolve(workersText(''))],
    ['tool arguments are broken', () => Promise.resolve({ choices: [{ message: { tool_calls: [{ function: { name: 'x', arguments: '{"a":' } }] } }] })],
  ])('asks Gemini when %s', async (_, answer) => {
    run.mockImplementation(answer);
    expect(await aiChat(env, { messages: [{ role: 'user', text: 'P' }] })).toMatchObject({ text: 'z Gemini', model: 'Gemini' });
  });

  it('gives a safe error code when nothing works, also without a Gemini key', async () => {
    run.mockRejectedValue(new Error('down'));
    gemini.mockReturnValue(new Response('secret detail', { status: 400 }));
    await expect(aiText(env, { prompt: 'P' })).rejects.toThrow(new AiError('ai_unavailable'));
    env.GEMINI_API_KEY = undefined;
    gemini.mockClear();
    await expect(aiText(env, { prompt: 'P' })).rejects.toThrow('ai_unavailable');
    expect(gemini).not.toHaveBeenCalled();
  });
});

describe('aiJson', () => {
  const parse = (value: { plan?: unknown }) => (Array.isArray(value.plan) ? value.plan : null);

  it('moves on when the JSON has the wrong shape', async () => {
    run.mockResolvedValue(workersText('{"other":1}'));
    gemini.mockReturnValue(geminiText('{"plan":[1]}'));
    expect(await aiJson(env, { prompt: 'P' }, parse)).toEqual([1]);
    gemini.mockReturnValue(geminiText('nie wiem'));
    await expect(aiJson(env, { prompt: 'P' }, parse)).rejects.toThrow('ai_invalid_response');
  });

  it.each([
    ['```json\n{"a":[1]}\n```', { a: [1] }],
    ['Oto lista: ["mleko","chleb"] Smacznego!', ['mleko', 'chleb']],
    ['{"a":', null],
    ['brak', null],
  ])('reads %j', (text, value) => expect(extractJson(text)).toEqual(value));
});

it('translates a conversation with finished tool calls for both providers', async () => {
  const messages: AiMessage[] = [
    { role: 'user', text: 'Dodaj A i B' },
    { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'add', args: { t: 'A' } }, { id: '2', name: 'add', args: { t: 'B' } }] },
    { role: 'tool', callId: '1', name: 'add', result: 'Dodano A' },
    { role: 'tool', callId: '2', name: 'add', result: 'Dodano B' },
  ];
  run.mockRejectedValue(new Error('down'));
  await aiChat(env, { messages });
  expect(run.mock.calls[0][1].messages.slice(1)).toEqual([
    { role: 'assistant', content: '', tool_calls: [
      { id: '1', type: 'function', function: { name: 'add', arguments: '{"t":"A"}' } },
      { id: '2', type: 'function', function: { name: 'add', arguments: '{"t":"B"}' } },
    ] },
    { role: 'tool', tool_call_id: '1', content: 'Dodano A' },
    { role: 'tool', tool_call_id: '2', content: 'Dodano B' },
  ]);
  expect(gemini.mock.calls[0][0].contents.slice(1)).toEqual([
    { role: 'model', parts: [
      { functionCall: { name: 'add', args: { t: 'A' } }, thoughtSignature: 'skip_thought_signature_validator' },
      { functionCall: { name: 'add', args: { t: 'B' } } },
    ] },
    { role: 'user', parts: [
      { functionResponse: { name: 'add', response: { result: 'Dodano A' } } },
      { functionResponse: { name: 'add', response: { result: 'Dodano B' } } },
    ] },
  ]);
});
