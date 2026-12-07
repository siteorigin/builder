/**
 * How many fetches go at once, and how fast they start (#4573): a few at a time to any one host, more across all of
 * them, and no more starts a second than a host or the network should see. Each hop (a redirect is one more) waits its
 * turn in order, a host held back never holding back another, and leaves the line the moment its fetch is stopped.
 * Each process has its own (a source's sync worker its own).
 */

export interface Limits {
  /** Hops under way at once, across every host, and to any one host. */
  global: number;
  perHost: number;
  /** Hops started a second, and how many may start at once after a quiet spell: to any one host, and across all. */
  hostRate: number;
  hostBurst: number;
  globalRate: number;
  globalBurst: number;
  /** Hops that may wait for their turn: past that, a fetch is turned away. */
  queue: number;
}

/**
 * Four at once to a host is what the font library and Assets' import by address ask for; a family's 256 files then
 * start no slower than a fast CDN sends them, and the assistant's 40 pages never notice.
 */
export const LIMITS: Limits = { global: 16, perHost: 4, hostRate: 50, hostBurst: 50, globalRate: 200, globalBurst: 100, queue: 512 };

/** A turn taken: given back once, when its hop is over. */
export type Release = () => void;

/** The line is full. */
export class QueueFullError extends Error {}

class Bucket {
  private tokens: number;
  private at: number;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number
  ) {
    this.tokens = burst;
    this.at = now;
  }
  private refill(now: number) {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.rate);
    this.at = now;
  }
  ready(now: number): boolean {
    this.refill(now);
    return this.tokens >= 1;
  }
  take() {
    this.tokens -= 1;
  }
  /** How long until one more start is let through. */
  waitMs(now: number): number {
    this.refill(now);
    return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.rate) * 1000);
  }
  full(now: number): boolean {
    this.refill(now);
    return this.tokens >= this.burst;
  }
}

interface Waiter {
  host: string;
  metered: boolean;
  grant: (release: Release) => void;
}

export interface Limiter {
  /**
   * Wait for a turn to fetch from `host`: settles with how to give it back, or rejects as `signal` aborts. A turn that
   * is not `metered` (a source's own server on this computer) waits only for room, not for the rate.
   */
  acquire(host: string, signal: AbortSignal, metered?: boolean): Promise<Release>;
  /** Hops under way and waiting, for tests. */
  readonly active: number;
  readonly waiting: number;
}

export function createLimiter(limits: Limits = LIMITS, now: () => number = () => performance.now()): Limiter {
  let active = 0;
  const hosts = new Map<string, { active: number; bucket: Bucket }>();
  const global = new Bucket(limits.globalRate, limits.globalBurst, now());
  const queue: Waiter[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const hostOf = (key: string) => {
    let h = hosts.get(key);
    if (!h) {
      // Hosts with nothing under way and a full bucket are as good as new: forgotten, so the map stays small.
      if (hosts.size >= 256) for (const [k, v] of hosts) if (!v.active && v.bucket.full(now())) hosts.delete(k);
      h = { active: 0, bucket: new Bucket(limits.hostRate, limits.hostBurst, now()) };
      hosts.set(key, h);
    }
    return h;
  };

  const pump = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    let soonest = Infinity;
    const t = now();
    for (let i = 0; i < queue.length && active < limits.global;) {
      const w = queue[i];
      const h = hostOf(w.host);
      if (h.active >= limits.perHost) {
        i++;
        continue;
      }
      if (w.metered && !global.ready(t)) {
        soonest = Math.min(soonest, global.waitMs(t));
        i++;
        continue;
      }
      if (w.metered && !h.bucket.ready(t)) {
        soonest = Math.min(soonest, h.bucket.waitMs(t));
        i++;
        continue;
      }
      if (w.metered) {
        global.take();
        h.bucket.take();
      }
      h.active++;
      active++;
      queue.splice(i, 1);
      let released = false;
      w.grant(() => {
        if (released) return;
        released = true;
        active--;
        h.active--;
        pump();
      });
    }
    if (queue.length && soonest < Infinity) {
      timer = setTimeout(pump, Math.max(1, soonest));
      timer.unref?.();
    }
  };

  return {
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    acquire(host, signal, metered = true) {
      if (signal.aborted) return Promise.reject(signal.reason as Error);
      if (queue.length >= limits.queue) return Promise.reject(new QueueFullError());
      return new Promise<Release>((resolve, reject) => {
        const onAbort = () => {
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          reject(signal.reason as Error);
          // Its place may have been what held back the next in line.
          pump();
        };
        const waiter: Waiter = {
          host,
          metered,
          grant: (release) => {
            signal.removeEventListener('abort', onAbort);
            resolve(release);
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        queue.push(waiter);
        pump();
      });
    }
  };
}
