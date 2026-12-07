/**
 * Keeping a live session's sockets honest (#4649). A socket can stay OPEN long after the connection under it has gone:
 * a NAT that dropped it, a computer that slept, a network that changed. Nothing arrives and nothing says so, and the
 * session sits frozen. So the host and every guest send a ping now and then, and the relay answers each one without
 * waking its room (a Durable Object auto-response, which matches the ping's exact text). A side that hears nothing at
 * all, pong or frame, for two pings and a little over takes its socket for dead and gives it up the way it gives up any
 * dropped connection: the host takes its room back, a guest resumes its place. The relay does the same from its end,
 * reading when each socket last spoke.
 *
 * The ping and pong are fixed text outside the frame schemas (messages.ts): the relay answers the ping before anything
 * reads it, and the pong is read before anything parses it. Imports nothing, so the relay can take it as it is.
 */

/** The ping, exactly: the relay's auto-response matches this text and nothing else. */
export const KEEPALIVE_PING = '{"type":"keepalive:ping"}';
/** The relay's answer to it. */
export const KEEPALIVE_PONG = '{"type":"keepalive:pong"}';
/** How often a connected host or guest pings. */
export const KEEPALIVE_INTERVAL_MS = 30_000;
/** How long a socket may go without a word before it is taken for dead: two pings missed, and time for them to arrive. */
export const KEEPALIVE_TIMEOUT_MS = 2 * KEEPALIVE_INTERVAL_MS + 10_000;

export interface KeepaliveOptions {
  /** Send the ping on the socket. */
  ping: () => void;
  /** Nothing has been heard in time: the socket is dead. Called once, and the watchdog has stopped. */
  dead: () => void;
  /**
   * What the socket still has queued to send. A queue that is going down is the far end taking data, so a socket
   * busy sending something large is not taken for dead while what it sends is still leaving.
   */
  buffered?: () => number;
  intervalMs?: number;
  timeoutMs?: number;
}

/**
 * One socket's watchdog: it pings on the interval and calls `dead` once nothing has been heard for the timeout. Time is
 * measured by elapsed silence, not by counting timers, so a timer that fires late (after the computer slept) checks
 * once against how long it has really been. Started once the socket has its place, fed with `heard` on every message,
 * and stopped with the socket.
 */
export class Keepalive {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private heardAt = 0;
  private pingedAt = 0;
  private lastBuffered = 0;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: KeepaliveOptions) {
    this.intervalMs = options.intervalMs ?? KEEPALIVE_INTERVAL_MS;
    this.timeoutMs = options.timeoutMs ?? KEEPALIVE_TIMEOUT_MS;
  }

  /** Start watching, counting from now. Once only: a stopped watchdog stays stopped. */
  start(): void {
    if (this.stopped || this.timer) return;
    const now = performance.now();
    this.heardAt = this.pingedAt = now;
    this.lastBuffered = this.options.buffered?.() ?? 0;
    this.arm(now);
  }

  /** Something arrived on the socket: it is alive. */
  heard(): void {
    this.heardAt = performance.now();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(now: number): void {
    const due = Math.min(this.pingedAt + this.intervalMs, this.heardAt + this.timeoutMs);
    this.timer = setTimeout(() => this.tick(), Math.max(0, due - now));
  }

  private tick(): void {
    this.timer = null;
    if (this.stopped) return;
    const now = performance.now();
    const buffered = this.options.buffered?.() ?? 0;
    if (buffered < this.lastBuffered) this.heardAt = now;
    this.lastBuffered = buffered;
    if (now - this.heardAt >= this.timeoutMs) {
      this.stop();
      return this.options.dead();
    }
    if (now - this.pingedAt >= this.intervalMs) {
      this.pingedAt = now;
      try {
        this.options.ping();
      } catch {
        // A socket that cannot take the ping says so by closing, or by staying silent until the timeout.
      }
      if (this.stopped) return;
    }
    this.arm(now);
  }
}
