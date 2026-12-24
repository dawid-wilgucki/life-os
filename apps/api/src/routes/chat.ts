import { Hono } from 'hono';
import type { ChatResponse } from '@life-os/shared-types';
import type { AppContext, Env } from '../types';
import { requireAuth } from '../middleware/auth';
import { createSupabase } from '../lib/supabase';
import { googleFetch } from '../lib/google';
import { AiError, aiChat, type AiAnswer, type AiMessage, type AiTool } from '../lib/ai';

const TASKS_API = 'https://tasks.googleapis.com/tasks/v1';
const CAL_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
/** Context is cached in KV for this many seconds to avoid redundant API calls. */
const CTX_TTL = 120;
/** Tool rounds per message before the model has to answer. */
const MAX_TOOL_ROUNDS = 5;

type SupabaseClient = ReturnType<typeof createSupabase>;

export const chatRouter = new Hono<AppContext>();
chatRouter.use('*', requireAuth);

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function warsawTime(d: Date): string {
  return new Intl.DateTimeFormat('pl-PL', {
    timeZone: 'Europe/Warsaw',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(d);
}

function weekdayOf(date: string): string {
  return new Intl.DateTimeFormat('pl-PL', { timeZone: 'UTC', weekday: 'long' }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * Catches a date that is not on the weekday the user named, before anything is saved.
 * Compares three letters, so that "środę" matches "środa".
 */
function weekdayMismatch(date: string, weekday: unknown): string | null {
  const said = String(weekday ?? '').trim().toLowerCase().slice(0, 3);
  if (!['pon', 'wto', 'śro', 'czw', 'pią', 'sob', 'nie'].includes(said)) return null;
  const actual = weekdayOf(date);
  return actual.startsWith(said) ? null : `Nie zapisano: ${date} to ${actual}, nie ${weekday}. Odczytaj datę z KALENDARZA i wywołaj narzędzie ponownie.`;
}

/** The next two weeks by weekday, because models miscount dates such as "w poniedziałek". */
export function upcomingDays(now: Date): string {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(now);
  const noon = Date.parse(`${today}T12:00:00Z`);
  return Array.from({ length: 14 }, (_, i) => {
    const day = new Date(noon + i * 86_400_000);
    return `- ${ymd(day)} ${weekdayOf(ymd(day))}${i === 0 ? ' (dziś)' : i === 1 ? ' (jutro)' : ''}`;
  }).join('\n');
}

interface ChatContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tasks: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  taskLists: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  events: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  habits: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inbox: any[];
  profileSections: Record<string, string>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchTasks(env: Env, accountId: string): Promise<any[]> {
  const url = `${TASKS_API}/lists/@default/tasks?showCompleted=false&maxResults=50`;
  const res = await googleFetch(env, accountId, url);
  if (!res.ok) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as { items?: any[] };
  return (data.items ?? [])
    .filter((t) => t.status !== 'completed')
    .map((t) => ({ id: t.id ?? '', title: t.title ?? '', notes: t.notes ?? '', due: t.due ?? '' }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchTaskLists(env: Env, accountId: string): Promise<any[]> {
  const res = await googleFetch(env, accountId, `${TASKS_API}/users/@me/lists?maxResults=20`);
  if (!res.ok) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as { items?: any[] };
  return (data.items ?? []).map((l) => ({ id: l.id ?? '', title: l.title ?? '' }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchEvents(env: Env, accountId: string): Promise<any[]> {
  const now = new Date();
  const timeMin = now.toISOString();
  const timeMax = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
  const url =
    `${CAL_API}?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}` +
    `&singleEvents=true&orderBy=startTime&maxResults=30`;
  const res = await googleFetch(env, accountId, url);
  if (!res.ok) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = (await res.json()) as { items?: any[] };
  return (data.items ?? []).map((g) => ({
    id: g.id ?? '',
    summary: g.summary ?? '',
    start: g.start?.dateTime ?? g.start?.date ?? '',
    end: g.end?.dateTime ?? g.end?.date ?? '',
    description: g.description ?? '',
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchHabits(supabase: SupabaseClient, today: string): Promise<any[]> {
  const { data: habits } = await supabase
    .from('habits')
    .select('id, name, icon')
    .eq('active', true)
    .order('created_at', { ascending: true });
  if (!habits?.length) return [];
  const { data: checks } = await supabase
    .from('habit_checks')
    .select('habit_id')
    .eq('date', today);
  const checkedIds = new Set((checks ?? []).map((ch) => ch.habit_id as string));
  return habits.map((h) => ({
    id: h.id as string,
    name: h.name as string,
    icon: h.icon as string,
    checked_today: checkedIds.has(h.id as string),
  }));
}

async function fetchProfileSections(supabase: SupabaseClient): Promise<Record<string, string>> {
  const { data } = await supabase
    .from('life_profile')
    .select('sections')
    .eq('id', 1)
    .single();
  return (data?.sections as Record<string, string>) ?? {};
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchInbox(supabase: SupabaseClient): Promise<any[]> {
  const { data } = await supabase
    .from('inbox_items')
    .select('id, text, captured_at')
    .eq('status', 'new')
    .order('captured_at', { ascending: false })
    .limit(15);
  return (data ?? []).map((i) => ({ id: i.id, text: i.text, capturedAt: i.captured_at }));
}

async function loadContext(
  env: Env,
  accountId: string,
  today: string,
  supabase: SupabaseClient,
): Promise<ChatContext> {
  const cacheKey = `chat-ctx:${accountId}:${today}`;
  const cached = await env.TOKENS.get(cacheKey);
  if (cached) return JSON.parse(cached) as ChatContext;

  const [tasks, taskLists, events, habits, inbox, profileSections] = await Promise.all([
    fetchTasks(env, accountId),
    fetchTaskLists(env, accountId),
    fetchEvents(env, accountId),
    fetchHabits(supabase, today),
    fetchInbox(supabase),
    fetchProfileSections(supabase),
  ]);

  const ctx: ChatContext = { tasks, taskLists, events, habits, inbox, profileSections };
  await env.TOKENS.put(cacheKey, JSON.stringify(ctx), { expirationTtl: CTX_TTL });
  return ctx;
}

/** Call after any mutating tool to force a fresh context fetch on the next message. */
async function invalidateContext(env: Env, accountId: string, today: string): Promise<void> {
  await env.TOKENS.delete(`chat-ctx:${accountId}:${today}`);
}

/** Returns the tool result string. `mutated` true means app data changed. */
async function executeTool(
  name: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: Record<string, any>,
  env: Env,
  accountId: string,
  supabase: SupabaseClient,
  today: string,
): Promise<{ result: string; mutated: boolean; rejected?: boolean }> {
  try {
    if (name === 'add_inbox_item') {
      const text = String(args.text ?? '').trim();
      if (!text) return { result: 'Błąd: brak tekstu.', mutated: false };
      const { error } = await supabase
        .from('inbox_items')
        .insert({ text, source: 'web', status: 'new' });
      if (error) return { result: `Błąd bazy: ${error.message}`, mutated: false };
      return { result: `Dodano do inboxa: "${text}"`, mutated: true };
    }

    if (name === 'create_calendar_event') {
      const summary = String(args.summary ?? '').trim();
      const start = String(args.start ?? '').trim();
      const end = String(args.end ?? '').trim();
      if (!summary || !start || !end)
        return { result: 'Błąd: brak wymaganych pól (summary, start, end).', mutated: false };
      if (!/^\d{4}-\d{2}-\d{2}/.test(start)) return { result: 'Błąd: niepoprawna data rozpoczęcia.', mutated: false };
      const mismatch = weekdayMismatch(start.slice(0, 10), args.weekday);
      if (mismatch) return { result: mismatch, mutated: false, rejected: true };
      const allDay = start.length === 10;
      const times = allDay
        ? { start: { date: start }, end: { date: end } }
        : { start: { dateTime: start, timeZone: 'Europe/Warsaw' }, end: { dateTime: end, timeZone: 'Europe/Warsaw' } };
      const res = await googleFetch(env, accountId, CAL_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ summary, description: args.description ?? '', ...times }),
      });
      if (!res.ok)
        return { result: `Błąd Google Calendar: ${await res.text()}`, mutated: false };
      return { result: `Dodano wydarzenie: "${summary}" (${weekdayOf(start.slice(0, 10))}, ${start.slice(0, 16).replace('T', ' ')})`, mutated: true };
    }

    if (name === 'check_habit') {
      const habitName = String(args.habit_name ?? '').trim().toLowerCase();
      const { data: habits } = await supabase
        .from('habits')
        .select('id, name')
        .eq('active', true);
      const habit = (habits ?? []).find((h) =>
        (h.name as string).toLowerCase().includes(habitName),
      );
      if (!habit)
        return {
          result: `Nie znaleziono nawyku pasującego do: "${habitName}"`,
          mutated: false,
        };
      const { error } = await supabase
        .from('habit_checks')
        .upsert({ habit_id: habit.id, date: today }, { onConflict: 'habit_id,date' });
      if (error) return { result: `Błąd bazy: ${error.message}`, mutated: false };
      return { result: `Zaznaczono nawyk "${habit.name}" jako wykonany dziś.`, mutated: true };
    }

    if (name === 'create_task') {
      const title = String(args.title ?? '').trim();
      const listId = String(args.list_id ?? '@default').trim() || '@default';
      if (!title) return { result: 'Błąd: brak tytułu zadania.', mutated: false };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const taskBody: Record<string, any> = { title };
      // Google keeps only the date, but rejects a timestamp without a time zone.
      const due = /^\d{4}-\d{2}-\d{2}/.exec(String(args.due ?? ''))?.[0];
      if (due) {
        const mismatch = weekdayMismatch(due, args.weekday);
        if (mismatch) return { result: mismatch, mutated: false, rejected: true };
        taskBody.due = `${due}T00:00:00.000Z`;
      }
      if (args.notes) taskBody.notes = String(args.notes);
      const res = await googleFetch(
        env,
        accountId,
        `${TASKS_API}/lists/${encodeURIComponent(listId)}/tasks`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(taskBody),
        },
      );
      if (!res.ok) return { result: `Błąd Google Tasks: ${await res.text()}`, mutated: false };
      return { result: `Utworzono zadanie: "${title}"${due ? ` (termin: ${weekdayOf(due)}, ${due})` : ''}`, mutated: true };
    }

    if (name === 'update_profile_section') {
      const section = String(args.section ?? '').trim();
      const content = String(args.content ?? '').trim();
      if (!section) return { result: 'Błąd: brak nazwy sekcji.', mutated: false };

      const { data: current, error: fetchErr } = await supabase
        .from('life_profile')
        .select('sections')
        .eq('id', 1)
        .single();
      if (fetchErr) return { result: `Błąd bazy: ${fetchErr.message}`, mutated: false };

      const merged = { ...(current?.sections ?? {}), [section]: content };
      const { error } = await supabase
        .from('life_profile')
        .update({ sections: merged, updated_at: new Date().toISOString() })
        .eq('id', 1);
      if (error) return { result: `Błąd bazy: ${error.message}`, mutated: false };
      return { result: `Zaktualizowano sekcję profilu "${section}".`, mutated: true };
    }

    return { result: `Nieznana akcja: ${name}`, mutated: false };
  } catch (err) {
    return { result: `Błąd wykonania: ${String(err)}`, mutated: false };
  }
}

const WEEKDAY_ARGUMENT = {
  type: 'string',
  description: 'Dzień tygodnia, jeśli użytkownik go podał, np. "wtorek". W przeciwnym razie pomiń.',
};

const TOOLS: AiTool[] = [
  {
    name: 'add_inbox_item',
    description: 'Dodaje nową notatkę lub myśl do GTD inboxa użytkownika.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Treść noty do dodania do inboxa.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'create_calendar_event',
    description: 'Tworzy nowe wydarzenie w Google Calendar użytkownika.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Tytuł (nazwa) wydarzenia.' },
        start: {
          type: 'string',
          description:
            'Czas rozpoczęcia. Format: YYYY-MM-DDTHH:MM:SS dla wydarzeń z godziną, YYYY-MM-DD dla całodniowych.',
        },
        end: {
          type: 'string',
          description:
            'Czas zakończenia. Ten sam format co start. Dla całodniowych podaj dzień następny.',
        },
        description: {
          type: 'string',
          description: 'Opcjonalny opis lub notatki do wydarzenia.',
        },
        weekday: WEEKDAY_ARGUMENT,
      },
      required: ['summary', 'start', 'end'],
    },
  },
  {
    name: 'check_habit',
    description: 'Zaznacza nawyk jako wykonany na dzisiaj.',
    parameters: {
      type: 'object',
      properties: {
        habit_name: {
          type: 'string',
          description: 'Nazwa nawyku (lub jej część) do zaznaczenia jako wykonany.',
        },
      },
      required: ['habit_name'],
    },
  },
  {
    name: 'create_task',
    description: 'Tworzy nowe zadanie w Google Tasks.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Tytuł zadania.' },
        list_id: {
          type: 'string',
          description:
            'ID listy zadań. Użyj "@default" dla domyślnej listy lub podaj ID z dostępnych list w kontekście.',
        },
        due: {
          type: 'string',
          description:
            'Opcjonalna data wykonania w formacie RFC3339, np. 2026-06-25T00:00:00.000Z.',
        },
        notes: { type: 'string', description: 'Opcjonalne notatki do zadania.' },
        weekday: WEEKDAY_ARGUMENT,
      },
      required: ['title', 'list_id'],
    },
  },
  {
    name: 'update_profile_section',
    description:
      'Aktualizuje sekcję w profilu życiowym użytkownika. Użyj gdy użytkownik poinformuje o zmianie w swoim życiu (nowa praca, przeprowadzka, nowy cel, zmiana zdrowia itp.). ZAWSZE najpierw zapytaj o potwierdzenie.',
    parameters: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description:
            'Klucz sekcji (snake_case, np. "praca", "dom", "cele", "zdrowie", "relacje", "finanse", "projekty", "inne" lub własny klucz).',
        },
        content: {
          type: 'string',
          description: 'Nowa treść sekcji — pełny opis aktualnej sytuacji użytkownika w tej obszarze.',
        },
      },
      required: ['section', 'content'],
    },
  },
];

// POST /api/chat — conversational AI with live context (KV-cached 2 min) + action tools.
chatRouter.post('/', async (c) => {
  const accountId = c.get('session').sub;

  const body = await c.req.json<{
    messages: Array<{ role: 'user' | 'model'; text: string }>;
  }>();
  if (!body.messages?.length) return c.json({ error: 'messages_required' }, 400);

  const lastMessage = body.messages[body.messages.length - 1];
  if (lastMessage.role !== 'user') return c.json({ error: 'last_message_must_be_user' }, 400);

  const now = new Date();
  const today = ymd(now);
  const supabase = createSupabase(c.env);

  // Load context from KV cache (or fetch fresh if expired/missing).
  const { tasks, taskLists, events, habits, inbox, profileSections } = await loadContext(
    c.env,
    accountId,
    today,
    supabase,
  );

  const profileText = Object.entries(profileSections)
    .filter(([, v]) => v && String(v).trim().length > 0)
    .map(([k, v]) => `**${k}:** ${v}`)
    .join('\n');

  const systemPrompt = `Jesteś osobistym asystentem w aplikacji Life.OS. Rozmawiasz po polsku.
Masz dostęp do danych użytkownika i możesz wykonywać akcje w jego imieniu.

## PROFIL UŻYTKOWNIKA
Poniższe informacje opisują aktualną sytuację życiową użytkownika.
Używaj ich aby personalizować odpowiedzi i proaktywnie nawiązywać do kontekstu.

${profileText || 'Brak danych — profil nie został jeszcze uzupełniony.'}

AKTUALNY KONTEKST (${warsawTime(now)}):

KALENDARZ (daty odczytuj stąd, nie licz ich samodzielnie):
${upcomingDays(now)}

ZADANIA z listy domyślnej (${tasks.length}):
${tasks.length ? tasks.map((t) => `- ${t.title}${t.due ? ` (termin: ${t.due.slice(0, 10)})` : ''}${t.notes ? ` | ${t.notes}` : ''}`).join('\n') : 'Brak aktywnych zadań.'}

LISTY ZADAŃ:
${taskLists.length ? taskLists.map((l) => `- "${l.title}" → id: ${l.id}`).join('\n') : 'Brak list.'}

WYDARZENIA KALENDARZOWE — najbliższe 7 dni (${events.length}):
${events.length ? events.map((e) => `- ${e.summary} | ${e.start}${e.description ? ` | ${e.description}` : ''}`).join('\n') : 'Brak nadchodzących wydarzeń.'}

NAWYKI — dzisiaj (${habits.length}):
${habits.length ? habits.map((h) => `- ${h.icon} ${h.name}: ${h.checked_today ? '✅ wykonany' : '⬜ do zrobienia'}`).join('\n') : 'Brak aktywnych nawyków.'}

INBOX — nowe notatki (${inbox.length}):
${inbox.length ? inbox.map((i) => `- ${i.text}`).join('\n') : 'Inbox pusty.'}

ZASADY:
- Odpowiadaj krótko i konkretnie po polsku.
- Jeśli użytkownik prosi o dodanie czegoś — użyj odpowiedniego narzędzia.
- Daty eventów: YYYY-MM-DDTHH:MM:SS dla z godziną, YYYY-MM-DD dla całodniowych.
- Nie wymyślaj danych — bazuj wyłącznie na kontekście powyżej.
- Po wykonaniu akcji potwierdź co zostało zrobione.
- Pisz zwykłym tekstem, bez Markdown (bez gwiazdek, hashtagów i tabel). Nie pokazuj identyfikatorów list.`;

  const messages: AiMessage[] = body.messages.map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    text: m.text,
  }));
  const actionsTaken: string[] = [];
  /** Results by exact call: a model that repeats itself must not add the same thing twice. */
  const done = new Map<string, string>();
  let contextDirty = false;
  let answer: AiAnswer | null = null;

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      answer = await aiChat(c.env, { system: systemPrompt, messages, tools: TOOLS, temperature: 0.3 });
      if (!answer.toolCalls.length || round === MAX_TOOL_ROUNDS) break;

      messages.push({ role: 'assistant', text: answer.text, toolCalls: answer.toolCalls, geminiParts: answer.geminiParts });
      for (const call of answer.toolCalls) {
        const key = JSON.stringify([call.name, call.args]);
        let result = done.get(key);
        if (result === undefined) {
          const outcome = await executeTool(call.name, call.args, c.env, accountId, supabase, today);
          result = outcome.result;
          done.set(key, result);
          // A rejected date is between the code and the model; it gets another try.
          if (!outcome.rejected) actionsTaken.push(result);
          if (outcome.mutated) contextDirty = true;
        }
        messages.push({ role: 'tool', callId: call.id, name: call.name, result });
      }
    }
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    // After an action, an error would invite the user to retry and do it twice.
    if (!actionsTaken.length) return c.json({ error: error.code }, 502);
  } finally {
    // The next message must see what was just added.
    if (contextDirty) await invalidateContext(c.env, accountId, today);
  }

  const reply = answer?.text || 'Poniżej wynik wykonanych akcji. Nie udało się przygotować dłuższej odpowiedzi.';
  return c.json({ reply, actions_taken: actionsTaken, model: answer?.model ?? '' } satisfies ChatResponse);
});
