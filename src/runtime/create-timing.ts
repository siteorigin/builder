import type { Plugin } from 'vite';

/**
 * Where creating the preview's dev server spends its time (#3416). `vite.createServer` is one call: it loads the config
 * file, runs every plugin's config hooks (SvelteKit's sync among them), resolves the config, sets up the file watcher
 * and the environments (each with its dependency optimizer), then runs every plugin's configureServer hook. Plugins
 * placed first and last in those hooks mark where one part ends and the next begins, timed here in the worker, so a
 * slow start is named by what it was doing.
 *
 * Vite runs `config` and `configureServer` hooks one after another, in order (`order: 'pre'` first, `'post'` last), and
 * calls the `configResolved` hooks all at once without waiting between them: so the wait for any of those is counted
 * with the server's setup that follows it.
 */

/** The parts, in the order createServer goes through them, each as the trace and the log name it. */
export const CREATE_PARTS = {
  'config file': 'loading the config file',
  'config hooks': 'running the plugins’ config hooks',
  'resolving config': 'resolving the config',
  'server setup': 'setting up the watcher and environments',
  'configureServer hooks': 'running the plugins’ configureServer hooks',
  finishing: 'finishing the server'
} as const;
export type CreatePart = keyof typeof CREATE_PARTS;
const ORDER = Object.keys(CREATE_PARTS) as CreatePart[];

/** How long one part took, in ms. */
export interface CreatePartTime {
  part: CreatePart;
  ms: number;
}

export interface CreateTimer {
  /** Given to createServer, first among its plugins: they mark the parts and change nothing. */
  plugins: Plugin[];
  /** createServer has returned: the parts it went through, with how long each took. */
  done(): CreatePartTime[];
}

/**
 * Time a createServer call that starts now. `said` hears each part as it begins, with how long the one before took, so
 * a part that never ends is the last one said.
 */
export function createTimer(said: (message: string) => void, now: () => number = () => performance.now()): CreateTimer {
  const times: CreatePartTime[] = [];
  let current = 0;
  let since = now();
  /** Part `next` begins now; a part reached again, or one before the current one, changes nothing. */
  const reach = (next: CreatePart) => {
    const index = ORDER.indexOf(next);
    if (index <= current) return;
    const at = now();
    // Parts a marker was not reached for are counted with the one before (a newer Vite that runs a hook elsewhere).
    times.push({ part: ORDER[current], ms: at - since });
    const ended = ORDER[current];
    current = index;
    since = at;
    said(`creating the server: ${CREATE_PARTS[next]} (${ended} took ${Math.round(times[times.length - 1].ms)} ms)`);
  };
  const first: Plugin = {
    name: 'siteorigin-create-timing-first',
    enforce: 'pre',
    config: { order: 'pre', handler: () => reach('config hooks') },
    configResolved: { order: 'pre', handler: () => reach('server setup') },
    configureServer: { order: 'pre', handler: () => reach('configureServer hooks') }
  };
  const last: Plugin = {
    name: 'siteorigin-create-timing-last',
    enforce: 'post',
    config: { order: 'post', handler: () => reach('resolving config') },
    configureServer: { order: 'post', handler: () => reach('finishing') }
  };
  said(`creating the server: ${CREATE_PARTS['config file']}`);
  return {
    plugins: [first, last],
    done() {
      const ms = now() - since;
      return [...times, { part: ORDER[current], ms }];
    }
  };
}

/** A duration for a log line: `412 ms` under a second, else `26.1 s`. */
export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The parts as one list: `config file 412 ms, config hooks 26.1 s, …`. */
export function formatParts(parts: readonly CreatePartTime[]): string {
  return parts.map((p) => `${p.part} ${formatMs(p.ms)}`).join(', ');
}
