import type { CameraSession } from '@life-os/shared-types';

export type CameraQuality = 'hd' | 'sd';

export type CameraProblem =
  /** No connection to the bridge: its computer is off or asleep, or Tailscale is off here or there. */
  | 'bridge_unreachable'
  /** The browser may not connect to private networks from this page. */
  | 'permission_denied'
  /** The bridge answers, but the camera does not. */
  | 'camera_unavailable'
  /** The picture stopped. */
  | 'stalled'
  /** life-os did not issue a token. */
  | 'session_failed';

export type CameraStatus =
  | { state: 'stopped' }
  /** permission: the browser is asking the user whether the page may use the private network. */
  | { state: 'connecting'; permission?: boolean }
  | { state: 'playing' }
  | { state: 'waiting'; problem: CameraProblem; retrySeconds: number };

/** Same schedule as the desktop viewer. */
const RETRY_SECONDS = [2, 5, 10, 30];
const STALL_MS = 15_000;
const STABLE_MS = 10_000;
const CHECK_MS = 500;
/** Behind live by more than this many seconds: jump. By more than SPEED_UP_LAG: play slightly faster. */
const MAX_LAG = 4;
const SPEED_UP_LAG = 1.2;
const KEEP_SECONDS = 20;

const H264 = ['avc1.640029', 'avc1.64002A', 'avc1.640033'];
/** The camera's HD stream is H.265. */
const H265 = ['hvc1.1.6.L153.B0'];
const AUDIO = ['mp4a.40.2', 'mp4a.40.5', 'flac', 'opus'];

type MediaSourceClass = typeof MediaSource;
/** iPhones have only the managed variant. */
const mediaSourceClass = (): MediaSourceClass | undefined =>
  (window as unknown as { ManagedMediaSource?: MediaSourceClass }).ManagedMediaSource ?? window.MediaSource;

const supported = (codecs: string[]) =>
  codecs.filter((codec) => mediaSourceClass()?.isTypeSupported(`video/mp4; codecs="${codec}"`));

export function canPlay(quality: CameraQuality): boolean {
  return supported(quality === 'hd' ? H265 : H264).length > 0;
}

/**
 * Chrome asks before a public website may reach a private network such as Tailscale.
 * The permission has had two names; other browsers know neither and do not ask.
 */
export async function networkPermission(): Promise<PermissionState | 'unknown'> {
  for (const name of ['local-network', 'local-network-access']) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      // Unknown name in this browser.
    }
  }
  return 'unknown';
}

export function retrySeconds(attempt: number): number {
  return RETRY_SECONDS[Math.min(attempt, RETRY_SECONDS.length - 1)];
}

/**
 * Plays the live stream in a <video>: go2rtc sends fragmented MP4 over a WebSocket and
 * Media Source Extensions play it. Reconnects by itself until stop().
 */
export class CameraStream {
  private quality: CameraQuality = 'sd';
  private active = false;
  /** Grows with every connection, so that late events of an old one are ignored. */
  private generation = 0;
  private attempt = 0;
  private socket: WebSocket | null = null;
  private source: MediaSource | null = null;
  private buffer: SourceBuffer | null = null;
  private objectUrl = '';
  private queue: ArrayBuffer[] = [];
  private checkTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private lastTime = 0;
  private progressAt = 0;
  private playingSince: number | null = null;
  private askingPermission = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly openSession: () => Promise<CameraSession>,
    private readonly onStatus: (status: CameraStatus) => void,
  ) {}

  start(quality: CameraQuality): void {
    this.stop();
    this.quality = quality;
    this.active = true;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.active = false;
    this.disconnect();
    this.onStatus({ state: 'stopped' });
  }

  private async connect(): Promise<void> {
    this.disconnect();
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    const fail = (problem: CameraProblem) => {
      if (current()) this.retry(problem);
    };
    this.onStatus({ state: 'connecting' });

    let session: CameraSession;
    try {
      session = await this.openSession();
    } catch {
      return fail('session_failed');
    }
    const permission = await networkPermission();
    if (!current()) return;
    this.askingPermission = permission === 'prompt';
    if (this.askingPermission) this.onStatus({ state: 'connecting', permission: true });

    let opened = false;
    const socket = new WebSocket(`${session.baseUrl.replace(/^http/, 'ws')}/live?src=${this.quality}`, ['camera', session.token]);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      opened = true;
      this.askingPermission = false;
      this.progressAt = performance.now();
      if (current()) this.attachSource(current, () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const codecs = supported([...(this.quality === 'hd' ? H265 : []), ...H264, ...AUDIO]);
        socket.send(JSON.stringify({ type: 'mse', value: codecs.join(',') }));
      });
    };
    socket.onclose = async () => {
      if (opened) return fail('camera_unavailable');
      fail((await networkPermission()) === 'denied' ? 'permission_denied' : 'bridge_unreachable');
    };
    socket.onmessage = ({ data }) => {
      if (!current()) return;
      if (typeof data !== 'string') {
        this.queue.push(data as ArrayBuffer);
        this.append();
        return;
      }
      const message = JSON.parse(data) as { type: string; value: string };
      // Only sound means that the picture's codec is not supported here.
      if (message.type !== 'mse' || !/avc1|hvc1/.test(message.value)) return fail('camera_unavailable');
      try {
        this.buffer = this.source!.addSourceBuffer(message.value);
        this.buffer.addEventListener('updateend', () => current() && this.afterAppend());
        this.append();
      } catch {
        fail('camera_unavailable');
      }
    };
    this.video.onerror = () => fail('stalled');

    this.lastTime = 0;
    this.progressAt = performance.now();
    this.playingSince = null;
    this.checkTimer = setInterval(() => this.check(fail), CHECK_MS);
  }

  private attachSource(current: () => boolean, onOpen: () => void): void {
    const source = new (mediaSourceClass()!)();
    this.source = source;
    source.addEventListener('sourceopen', () => current() && onOpen(), { once: true });
    this.objectUrl = URL.createObjectURL(source);
    this.video.disableRemotePlayback = true;
    this.video.src = this.objectUrl;
    // Rejected when the stream is replaced before it starts; check() notices a real failure.
    this.video.play().catch(() => undefined);
  }

  private append(): void {
    if (!this.buffer || this.buffer.updating || !this.queue.length || this.source?.readyState !== 'open') return;
    try {
      this.buffer.appendBuffer(this.queue.shift()!);
    } catch {
      // A full buffer or a broken stream: start again instead of showing an old picture.
      this.retry('stalled');
    }
  }

  private afterAppend(): void {
    const { buffer, video } = this;
    if (!buffer || buffer.updating) return;
    if (buffer.buffered.length) {
      const start = buffer.buffered.start(0);
      const end = buffer.buffered.end(buffer.buffered.length - 1);
      const lag = end - video.currentTime;
      if (video.currentTime < start || lag > MAX_LAG) video.currentTime = Math.max(start, end - 0.5);
      else video.playbackRate = lag > SPEED_UP_LAG ? 1.1 : 1;
      if (end - start > 2 * KEEP_SECONDS && video.currentTime - KEEP_SECONDS > start) {
        buffer.remove(start, video.currentTime - KEEP_SECONDS);
        return;
      }
    }
    this.append();
  }

  private check(fail: (problem: CameraProblem) => void): void {
    const now = performance.now();
    if (this.video.currentTime !== this.lastTime) {
      this.lastTime = this.video.currentTime;
      this.progressAt = now;
      if (this.playingSince === null) {
        this.playingSince = now;
        this.onStatus({ state: 'playing' });
      } else if (now - this.playingSince > STABLE_MS) {
        this.attempt = 0;
      }
    } else if (!this.askingPermission && now - this.progressAt > STALL_MS) {
      fail(this.socket?.readyState === WebSocket.CONNECTING ? 'bridge_unreachable' : 'stalled');
    }
  }

  private retry(problem: CameraProblem): void {
    this.disconnect();
    const seconds = retrySeconds(this.attempt++);
    this.onStatus({ state: 'waiting', problem, retrySeconds: seconds });
    this.retryTimer = setTimeout(() => void this.connect(), seconds * 1000);
  }

  private disconnect(): void {
    this.generation++;
    this.askingPermission = false;
    clearInterval(this.checkTimer);
    clearTimeout(this.retryTimer);
    this.socket?.close();
    this.socket = null;
    this.source = null;
    this.buffer = null;
    this.queue = [];
    this.video.onerror = null;
    if (this.objectUrl) {
      this.video.removeAttribute('src');
      this.video.load();
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = '';
    }
  }
}
