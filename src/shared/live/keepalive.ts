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
/** How long a host or guest may hear nothing before it takes its socket for dead: two pings missed, and time for them to arrive. */
export const KEEPALIVE_TIMEOUT_MS = 2 * KEEPALIVE_INTERVAL_MS + 10_000;
/**
 * How long the relay lets a socket say nothing before it takes it for dead: one ping more than the host and guests
 * allow, as a browser tab in the background may run its timers only once a minute, and late. The host and guests
 * detect a dead connection first and take their places back; the relay's check is for a peer that never comes back.
 */
export const KEEPALIVE_RELAY_TIMEOUT_MS = KEEPALIVE_TIMEOUT_MS + KEEPALIVE_INTERVAL_MS;

export interface KeepaliveOptions {
  /** Send the ping on the socket. */
  ping: () => void;
  /** Nothing has been heard in time: the socket is dead. Called once, and the watchdog has stopped. */
  dead: () => void;
  /**
   * What the socket still has queued to send. A queue that is going down may be the far end taking data, so a socket
   * busy sending something large is not taken for dead while what it sends is still leaving, but never past twice the
   * timeout without a word: a queue can drain into this computer's own buffers with nothing reaching the far end.
   */
  buffered?: () => number;
  intervalMs?: number;
  timeoutMs?: number;
}

/**
 * One socket's watchdog: it pings on the interval, and calls `dead` once nothing has been heard for the timeout and a
 * ping has since gone unanswered for the rest of the time two pings get (timeout less two intervals). Silence is time
 * elapsed, on the monotonic clock or the wall clock, whichever says longer, not a count of timers: a timer that fires
 * late (after the computer slept, or the process stalled) first sends a ping and gives it that long to be answered,
 * rather than giving up a socket that never had the chance to show it is alive. Started once the socket has its
 * place, fed with `heard` on every message, and stopped with the socket.
 */
export class Keepalive {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private heardAt = 0;
  private heardWall = 0;
  private pingedAt = 0;
  /** The first ping sent since anything was heard, until something is. */
  private probeAt: number | null = null;
  private drainedAt = -Infinity;
  private lastBuffered = 0;
  /** When the timer last set was due, and both clocks when it was set: a tick can tell it ran late, or slept. */
  private dueAt = 0;
  private armedAt = 0;
  private armedWall = 0;
  private readonly lateMs: number;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly answerMs: number;

  constructor(private readonly options: KeepaliveOptions) {
    this.intervalMs = options.intervalMs ?? KEEPALIVE_INTERVAL_MS;
    this.timeoutMs = options.timeoutMs ?? KEEPALIVE_TIMEOUT_MS;
    this.answerMs = Math.max(0, this.timeoutMs - 2 * this.intervalMs);
    this.lateMs = Math.min(1000, this.answerMs / 2);
  }

  /** Start watching, counting from now. Once only: a stopped watchdog stays stopped. */
  start(): void {
    if (this.stopped || this.timer) return;
    const now = performance.now();
    this.heardAt = this.pingedAt = now;
    this.heardWall = Date.now();
    this.lastBuffered = this.options.buffered?.() ?? 0;
    this.arm(now);
  }

  /** Something arrived on the socket: it is alive. */
  heard(): void {
    this.heardAt = performance.now();
    this.heardWall = Date.now();
    this.probeAt = null;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** How long the socket has gone without showing it is alive. */
  private quiet(now: number): number {
    const silent = this.silent(now);
    return silent >= 2 * this.timeoutMs ? silent : Math.min(silent, now - this.drainedAt);
  }

  /** How long since anything was heard, on whichever clock says longer: the monotonic one may stop while asleep. */
  private silent(now: number): number {
    return Math.max(now - this.heardAt, Date.now() - this.heardWall);
  }

  private arm(now: number): void {
    const silent = this.silent(now);
    const quiet = this.quiet(now);
    // Quiet past the timeout, only the probe's answer is waited for; otherwise the next ping, the timeout, or the most
    // a draining queue is allowed.
    const due =
      quiet < this.timeoutMs
        ? Math.min(this.pingedAt + this.intervalMs, now + this.timeoutMs - quiet, now + 2 * this.timeoutMs - silent)
        : (this.probeAt ?? now) + this.answerMs;
    this.dueAt = due;
    this.armedAt = now;
    this.armedWall = Date.now();
    this.timer = setTimeout(() => this.tick(), Math.max(0, due - now));
  }

  private tick(): void {
    this.timer = null;
    if (this.stopped) return;
    const now = performance.now();
    const buffered = this.options.buffered?.() ?? 0;
    if (buffered < this.lastBuffered) this.drainedAt = now;
    this.lastBuffered = buffered;
    // Run late, or the computer slept (the wall clock moved on further than the monotonic one): whatever was sent
    // before may be answered among what is still waiting to be read, so a ping sent now decides, not one sent before.
    const late = now - this.dueAt > this.lateMs || Date.now() - this.armedWall - (now - this.armedAt) > this.lateMs;
    if (this.quiet(now) >= this.timeoutMs) {
      if (this.probeAt !== null && !late && now - this.probeAt >= this.answerMs) {
        this.stop();
        return this.options.dead();
      }
      if (late) this.probeAt = null;
      if (this.probeAt === null) this.ping(now);
    } else if (now - this.pingedAt >= this.intervalMs) this.ping(now);
    if (!this.stopped) this.arm(now);
  }

  private ping(now: number): void {
    this.pingedAt = now;
    this.probeAt ??= now;
    try {
      this.options.ping();
    } catch {
      // A socket that cannot take the ping says so by closing, or by staying silent until the timeout.
    }
  }
}
