import { beforeEach, expect, it, vi } from 'vitest';
import { PlayerLink, PlayerState, SaveSchedule, formatTime, parseTime } from './player-link';

const ORIGIN = 'https://player.test';
const win = (parent?: unknown) => {
  const w = { postMessage: vi.fn() } as unknown as Window;
  Object.assign(w, { parent: parent ?? w });
  return w as Window & { postMessage: ReturnType<typeof vi.fn> };
};
const app = win();
const frame = win(app);
const inner = win(frame);
const other = win(app);
const states: PlayerState[] = [];
let link: PlayerLink;
const receive = (source: Window, data: object) =>
  link.receive({ source, origin: ORIGIN, data: { source: 'life-os-player', position: 0, duration: 1000, paused: false, ...data } });

beforeEach(() => {
  states.length = 0;
  inner.postMessage.mockClear();
  link = new PlayerLink(() => frame, 600, (s) => states.push(s));
});

it('starts the player at the saved position, then reports it', () => {
  receive(inner, { type: 'progress', position: 300 }); // before "ready"
  expect(states).toEqual([]);
  receive(inner, { type: 'ready' });
  expect(inner.postMessage).toHaveBeenCalledWith({ source: 'life-os', type: 'start', value: 600 }, ORIGIN);
  receive(inner, { type: 'progress', position: 601 });
  expect(states).toEqual([{ position: 601, duration: 1000, paused: false }]);
  link.send('seek', -10);
  expect(inner.postMessage).toHaveBeenLastCalledWith({ source: 'life-os', type: 'seek', value: -10 }, ORIGIN);
});

it('goes on from the last position when the player swaps the video', () => {
  receive(inner, { type: 'ready' });
  receive(inner, { type: 'progress', position: 700 });
  receive(inner, { type: 'progress', position: 0 }); // an ad
  receive(inner, { type: 'ready' });
  expect(inner.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'start', value: 700 }), ORIGIN);
});

it('ignores other windows and broken messages', () => {
  receive(other, { type: 'ready' });
  receive(app, { type: 'ready' });
  receive(inner, { type: 'ready', source: 'someone' });
  receive(inner, { type: 'ready', duration: NaN });
  link.receive({ source: inner, origin: ORIGIN, data: null });
  expect(inner.postMessage).not.toHaveBeenCalled();
  receive(inner, { type: 'ready' });
  receive(frame, { type: 'progress', position: 500 });
  receive(inner, { type: 'progress', position: '500' });
  expect(states).toEqual([]);
});

it('treats the end as the full length', () => {
  receive(inner, { type: 'ready' });
  receive(inner, { type: 'ended', position: 0 });
  expect(states[0].position).toBe(1000);
});

it('saves every 15 s, after a pause, a jump and when closing', () => {
  const schedule = new SaveSchedule();
  const due = (position: number, second: number, paused = false, closing = false) =>
    schedule.due({ position, duration: 1000, paused }, second * 1000, closing);
  expect(due(40, 0)).toBe(false); // under 5%
  expect(due(60, 20)).toBe(true);
  expect(due(70, 30)).toBe(false);
  expect(due(75, 35)).toBe(true);
  expect(due(80, 40, true)).toBe(true);
  expect(due(80, 90, true)).toBe(false); // nothing new
  expect(due(400, 92)).toBe(true);
  expect(due(405, 97)).toBe(false);
  expect(due(405, 97, false, true)).toBe(true);
  expect(due(900, 98)).toBe(true); // watched
  expect(due(950, 148)).toBe(false); // credits
  expect(due(500, 149)).toBe(true); // back again
});

it('writes and reads the time', () => {
  expect([0, 65, 4325].map(formatTime)).toEqual(['0:00', '1:05', '1:12:05']);
  expect(['1:12:05', ' 12:05 ', '72', '90:00', '0'].map(parseTime)).toEqual([4325, 725, 4320, 5400, 0]);
  expect(['', 'abc', '1:2', '1:75', '1:72:05', '-5', '1.5'].map(parseTime)).toEqual(Array(7).fill(null));
});
