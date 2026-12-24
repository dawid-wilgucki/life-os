import type { Env } from '../types';
import { geminiGenerate } from './gemini';

/**
 * One AI interface for the whole app: Cloudflare Workers AI first, Gemini when
 * it fails or the free daily allowance (10,000 neurons per account) is used up.
 *
 * Messages are kept in a neutral format, so a conversation can change provider
 * between two tool calls and the next model still sees which ones already ran.
 */

/** Picked by comparing models on Polish requests; the cheaper ones got dates wrong or skipped confirmations. */
const WORKERS_MODEL = '@cf/openai/gpt-oss-120b';
const WORKERS_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_TOKENS = 4000;
/** Google's documented value for tool calls that another model made. */
const FOREIGN_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';

export interface AiTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type AiMessage =
  | { role: 'user'; text: string }
  | {
      role: 'assistant';
      text: string;
      toolCalls?: AiToolCall[];
      /** Gemini's own parts; they carry signatures it wants back unchanged. */
      geminiParts?: GeminiPart[];
    }
  | { role: 'tool'; callId: string; name: string; result: string };

export interface AiRequest {
  system?: string;
  messages: AiMessage[];
  tools?: AiTool[];
  temperature?: number;
  maxTokens?: number;
}

export interface AiAnswer {
  text: string;
  toolCalls: AiToolCall[];
  /** Name to show to the user. */
  model: string;
  geminiParts?: GeminiPart[];
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: { result: string } };
}

interface WorkersAiResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{ id?: string; function: { name: string; arguments: string | Record<string, unknown> } }> | null;
    };
  }>;
}

/** No provider gave a usable answer. The message is a code that is safe to return to the SPA. */
export class AiError extends Error {
  constructor(readonly code: 'ai_unavailable' | 'ai_invalid_response') {
    super(code);
  }
}

type Provider = (env: Env, request: AiRequest) => Promise<AiAnswer>;

/** Asks each provider in turn until `accept` returns a value. */
async function firstAccepted<T>(env: Env, request: AiRequest, accept: (answer: AiAnswer) => T | null): Promise<T> {
  const providers: Provider[] = env.GEMINI_API_KEY ? [askWorkersAi, askGemini] : [askWorkersAi];
  let code: AiError['code'] = 'ai_unavailable';
  for (const ask of providers) {
    try {
      const accepted = accept(await ask(env, request));
      if (accepted !== null) return accepted;
      code = 'ai_invalid_response';
      console.warn(`${ask.name}: unusable answer`);
    } catch (error) {
      console.warn(`${ask.name} failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
    }
  }
  throw new AiError(code);
}

/** Conversation turn: text, tool calls, or both. */
export function aiChat(env: Env, request: AiRequest): Promise<AiAnswer> {
  return firstAccepted(env, request, (answer) => (answer.text || answer.toolCalls.length ? answer : null));
}

export async function aiText(env: Env, request: Omit<AiRequest, 'messages' | 'tools'> & { prompt: string }): Promise<string> {
  const { prompt, ...rest } = request;
  return (await aiChat(env, { ...rest, messages: [{ role: 'user', text: prompt }] })).text;
}

/** JSON answer; `parse` returns null for a wrong shape, which moves on to the next provider. */
export function aiJson<T>(
  env: Env,
  request: Omit<AiRequest, 'messages' | 'tools'> & { prompt: string },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parse: (value: any) => T | null,
): Promise<T> {
  const { prompt, ...rest } = request;
  return firstAccepted(env, { ...rest, messages: [{ role: 'user', text: prompt }] }, (answer) => {
    const value = extractJson(answer.text);
    return value == null ? null : parse(value);
  });
}

/** Models sometimes wrap JSON in a Markdown fence or add a sentence around it. */
export function extractJson(text: string): unknown {
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function askWorkersAi(env: Env, request: AiRequest): Promise<AiAnswer> {
  const input = {
    messages: [
      ...(request.system ? [{ role: 'system', content: request.system }] : []),
      ...request.messages.map(toWorkersMessage),
    ],
    ...(request.tools ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) } : {}),
    temperature: request.temperature,
    max_completion_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
    reasoning_effort: 'low',
  };
  // The bundled types do not know this model yet.
  const run = env.AI.run.bind(env.AI) as unknown as (model: string, input: unknown) => Promise<WorkersAiResponse>;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), WORKERS_TIMEOUT_MS);
  });
  try {
    const message = (await Promise.race([run(WORKERS_MODEL, input), timeout])).choices?.[0]?.message;
    return {
      text: tidyText(message?.content ?? ''),
      toolCalls: (message?.tool_calls ?? []).map((call, index) => ({
        id: call.id ?? `call_${index}`,
        name: call.function.name,
        args: typeof call.function.arguments === 'string' ? JSON.parse(call.function.arguments || '{}') : call.function.arguments,
      })),
      model: 'gpt-oss-120b (Cloudflare)',
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function toWorkersMessage(message: AiMessage): Record<string, unknown> {
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.result };
  if (message.role === 'user' || !message.toolCalls?.length) return { role: message.role, content: message.text };
  return {
    role: 'assistant',
    content: message.text,
    tool_calls: message.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    })),
  };
}

async function askGemini(env: Env, request: AiRequest): Promise<AiAnswer> {
  const response = await geminiGenerate(env, {
    ...(request.system ? { system_instruction: { parts: [{ text: request.system }] } } : {}),
    contents: toGeminiContents(request.messages),
    ...(request.tools ? { tools: [{ function_declarations: request.tools }] } : {}),
    generationConfig: { temperature: request.temperature },
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  const data = (await response.json()) as { candidates?: Array<{ content?: { parts?: GeminiPart[] } }> };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return {
    text: tidyText(parts.filter((part) => part.text && !part.thought).map((part) => part.text).join('')),
    toolCalls: parts.flatMap((part) =>
      part.functionCall ? [{ id: crypto.randomUUID(), name: part.functionCall.name, args: part.functionCall.args ?? {} }] : [],
    ),
    model: 'Gemini',
    geminiParts: parts,
  };
}

function toGeminiContents(messages: AiMessage[]): Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> {
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];
  let previous: AiMessage['role'] | null = null;
  for (const message of messages) {
    if (message.role === 'tool') {
      const part: GeminiPart = { functionResponse: { name: message.name, response: { result: message.result } } };
      // Gemini wants the results of one turn's calls together.
      if (previous === 'tool') contents[contents.length - 1].parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    } else if (message.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: message.text }] });
    } else {
      contents.push({ role: 'model', parts: message.geminiParts ?? [
        ...(message.text ? [{ text: message.text }] : []),
        ...(message.toolCalls ?? []).map((call, index) => ({
          functionCall: { name: call.name, args: call.args },
          ...(index === 0 ? { thoughtSignature: FOREIGN_THOUGHT_SIGNATURE } : {}),
        })),
      ] });
    }
    previous = message.role;
  }
  return contents;
}

/**
 * The app shows plain text, so Markdown bold would appear as asterisks. gpt-oss also writes
 * dates with non-breaking hyphens and thin spaces, which break copying and searching.
 */
function tidyText(text: string): string {
  return text.replace(/[\u2010\u2011]/g, '-').replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\*\*/g, '').trim();
}
