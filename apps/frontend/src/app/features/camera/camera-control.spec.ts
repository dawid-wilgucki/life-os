import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraControl, NO_CONTROL, type ControlState } from './camera-control';

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = 1;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeSocket.last = this;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
}

describe('camera control', () => {
  let control: CameraControl;
  let state: ControlState;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    control = new CameraControl(async () => ({ baseUrl: 'https://home.example:8443', token: 't' }), (next) => (state = next), () => undefined);
    control.start();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    control.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('confirms the hold until it is released', () => {
    const socket = FakeSocket.last;
    expect([socket.url, socket.protocols]).toEqual(['wss://home.example:8443/control', ['camera', 't']]);
    control.hold('left');
    vi.advanceTimersByTime(450);
    control.release();
    control.release();
    vi.advanceTimersByTime(2000);
    const move = { type: 'move', hold: 1, direction: 'left' };
    expect(socket.sent).toEqual([move, move, move, { type: 'release' }]);
    control.hold('up');
    expect(socket.sent.at(-1)).toEqual({ type: 'move', hold: 2, direction: 'up' });
  });

  it('does not pile up confirmations on a stalled network', () => {
    control.hold('left');
    FakeSocket.last.bufferedAmount = 100;
    vi.advanceTimersByTime(3000);
    expect(FakeSocket.last.sent).toHaveLength(1);
  });

  it('ends the hold and locks the controls when the connection drops, then reconnects', async () => {
    const socket = FakeSocket.last;
    socket.onmessage!({ data: JSON.stringify({ type: 'state', ready: true, presets: [], freeSlots: 8, patrol: [] }) });
    expect(state.ready).toBe(true);
    control.hold('left');
    socket.readyState = 3;
    socket.onclose!();
    expect(state).toEqual(NO_CONTROL);
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.last).not.toBe(socket);
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.last.sent).toEqual([]);
  });
});
