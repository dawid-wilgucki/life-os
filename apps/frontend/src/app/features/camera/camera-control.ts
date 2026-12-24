import type { CameraSession } from '@life-os/shared-types';
import { retrySeconds } from './camera-stream';

export type CameraDirection = 'up' | 'down' | 'left' | 'right';

export interface CameraPreset {
  token: string;
  name: string;
}

export interface ControlState {
  /** The bridge has read the presets, so the camera answers commands. */
  ready: boolean;
  presets: CameraPreset[];
  /** The camera keeps at most 8 presets; existing ones are never overwritten. */
  freeSlots: number;
  /** Presets of the running patrol; empty when it is off. */
  patrol: string[];
}

export const NO_CONTROL: ControlState = { ready: false, presets: [], freeSlots: 0, patrol: [] };

/** The bridge stops the camera after 0.8 s without a confirmation. */
const CONFIRM_MS = 200;

/** Steers the camera through the bridge. Reconnects by itself until stop(). */
export class CameraControl {
  private active = false;
  private generation = 0;
  private attempt = 0;
  private socket: WebSocket | null = null;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private confirmTimer?: ReturnType<typeof setInterval>;
  /** Numbers every press within a connection; the bridge never resumes a finished one. */
  private holdNumber = 0;

  constructor(
    private readonly openSession: () => Promise<CameraSession>,
    private readonly onState: (state: ControlState) => void,
    private readonly onError: (message: string) => void,
  ) {}

  start(): void {
    if (this.active) return;
    this.active = true;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.active = false;
    this.disconnect();
  }

  hold(direction: CameraDirection): void {
    this.endHold();
    const hold = ++this.holdNumber;
    const confirm = () => {
      // Unsent messages mean a stalled network: more of them would only arrive too late.
      if (!this.socket?.bufferedAmount) this.send({ type: 'move', hold, direction });
    };
    confirm();
    this.confirmTimer = setInterval(confirm, CONFIRM_MS);
  }

  /** The button was let go; does nothing when this page is not moving the camera. */
  release(): void {
    if (this.endHold()) this.send({ type: 'release' });
  }

  stopCamera(): void {
    this.endHold();
    this.send({ type: 'stop' });
  }

  refresh(): void {
    this.send({ type: 'refresh' });
  }

  goTo(token: string): void {
    this.send({ type: 'goto', token });
  }

  savePreset(name: string): void {
    this.send({ type: 'preset', name });
  }

  /** An empty list ends the patrol. */
  patrol(tokens: string[]): void {
    this.send({ type: 'patrol', tokens });
  }

  private endHold(): boolean {
    const holding = this.confirmTimer !== undefined;
    clearInterval(this.confirmTimer);
    this.confirmTimer = undefined;
    return holding;
  }

  private send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private async connect(): Promise<void> {
    this.disconnect();
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    let session: CameraSession;
    try {
      session = await this.openSession();
    } catch {
      if (current()) this.retry();
      return;
    }
    if (!current()) return;
    const socket = new WebSocket(`${session.baseUrl.replace(/^http/, 'ws')}/control`, ['camera', session.token]);
    this.socket = socket;
    this.holdNumber = 0;
    socket.onclose = () => current() && this.retry();
    socket.onmessage = ({ data }) => {
      if (!current()) return;
      const message = JSON.parse(data as string) as ({ type: 'state' } & ControlState) | { type: 'error'; value: string };
      if (message.type === 'error') return this.onError(message.value);
      this.attempt = 0;
      this.onState(message);
    };
  }

  private retry(): void {
    this.disconnect();
    this.retryTimer = setTimeout(() => void this.connect(), retrySeconds(this.attempt++) * 1000);
  }

  private disconnect(): void {
    this.release();
    this.generation++;
    clearTimeout(this.retryTimer);
    this.socket?.close();
    this.socket = null;
    this.onState(NO_CONTROL);
  }
}
