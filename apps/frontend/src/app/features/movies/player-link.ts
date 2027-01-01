/**
 * Talks to the browser extension's script inside the player's iframe. The page
 * cannot look into another site's iframe, so they exchange messages:
 *   player  -> app: { source: 'life-os-player', type: 'ready' | 'progress' | 'ended', position, duration, paused }
 *   app -> player:  { source: 'life-os', type: 'start' | 'seek' | 'toggle', value }
 * The script stays quiet until "start", so its first 0 s cannot replace the saved position.
 */
export interface PlayerState {
  position: number;
  duration: number;
  paused: boolean;
}

/** The same limits as in the API: nothing is saved before, and from the end on it is watched. */
export const STARTED = 0.05;
export const FINISHED = 0.9;

const SAVE_EVERY_MS = 15_000;

export class PlayerLink {
  private player?: { window: Window; origin: string };

  /**
   * @param frame the player's iframe
   * @param resumeAt where to start, in seconds
   */
  constructor(
    private frame: () => Window | null | undefined,
    private resumeAt: number,
    private onState: (state: PlayerState) => void,
  ) {}

  receive(event: Pick<MessageEvent, 'data' | 'source' | 'origin'>): void {
    const { data } = event;
    if (data?.source !== 'life-os-player' || !this.isInside(event.source as Window | null)) return;
    const state = readState(data);
    if (!state) return;

    if (data.type === 'ready') {
      // Comes again when the player swaps its <video>, e.g. for another quality.
      this.player = { window: event.source as Window, origin: event.origin };
      this.send('start', this.resumeAt);
      return;
    }
    if (event.source !== this.player?.window) return;
    if (data.type === 'ended') state.position = state.duration;
    else if (data.type !== 'progress') return;
    if (state.position >= state.duration * STARTED) this.resumeAt = state.position;
    this.onState(state);
  }

  send(type: 'start' | 'seek' | 'toggle', value = 0): void {
    this.player?.window.postMessage({ source: 'life-os', type, value }, this.player.origin);
  }

  /** The video may sit in an iframe within the iframe. */
  private isInside(source: Window | null): boolean {
    const frame = this.frame();
    for (let w = source; frame && w; w = w.parent) {
      if (w === frame) return true;
      if (w === w.parent) return false;
    }
    return false;
  }
}

function readState(data: Record<string, unknown>): PlayerState | null {
  const { position, duration } = data;
  if (!Number.isFinite(position) || !Number.isFinite(duration) || (duration as number) <= 0 || (position as number) < 0) return null;
  return { position: Math.min(position as number, duration as number), duration: duration as number, paused: data['paused'] === true };
}

/** Decides when a position is worth saving: every 15 s, after a pause and after a jump. */
export class SaveSchedule {
  private saved?: { position: number; at: number };

  due(state: PlayerState, now: number, closing = false): boolean {
    const share = state.position / state.duration;
    if (share < STARTED) return false;
    const last = this.saved;
    if (last) {
      const moved = Math.abs(state.position - last.position);
      if (moved < 1) return false;
      // The credits: already saved as watched.
      if (share >= FINISHED && last.position / state.duration >= FINISHED) return false;
      const jumped = Math.abs(moved - (now - last.at) / 1000) > 30;
      if (!closing && !state.paused && !jumped && share < FINISHED && now - last.at < SAVE_EVERY_MS) return false;
    }
    this.saved = { position: state.position, at: now };
    return true;
  }
}

/** 4325 -> "1:12:05" */
export function formatTime(seconds: number): string {
  const s = Math.floor(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
}

/** "1:12:05", "12:05" or whole minutes, "72"; null when it is none of these. */
export function parseTime(text: string): number | null {
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  if (match) {
    const [hours, minutes, seconds] = match.slice(1).map((n) => Number(n ?? 0));
    return hours && minutes > 59 ? null : hours * 3600 + minutes * 60 + seconds;
  }
  return /^\d{1,3}$/.test(text.trim()) ? Number(text) * 60 : null;
}
