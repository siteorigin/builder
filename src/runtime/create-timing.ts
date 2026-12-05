import type { Plugin } from 'vite';

/**
 * Where creating the preview's dev server spends its time (#3416). Creating it loads the config file, runs every
 * plugin's config hooks (SvelteKit's sync among them), resolves the config (its configResolved hooks among it), sets
 * up the file watcher and the environments (each with its dependency optimizer), runs every plugin's configureServer
 * hook, then installs the server's middleware. Plugins placed first and last in the config and configureServer hooks,
 * which Vite runs one after another (`order: 'pre'` first, `'post'` last), mark where one part ends and the next
 * begins, and the worker marks the config resolved where `resolveConfig` returns: Vite calls the configResolved hooks
 * all at once, so no hook of them marks their end. Timed here in the worker, so a slow start is named by what it was
 * doing. Vite runs the config file's own plugins ahead of these, so a config hook of theirs marked to run first
 * (SvelteKit's and the Svelte plugin's are) is counted with loading the config file: that part is named for both.
 */

/** The parts, in the order createServer goes through them, each as the trace and the log name it. */
export const CREATE_PARTS = {
  'config load': 'loading the config file and running the plugins’ earliest config hooks',
  'config hooks': 'running the plugins’ config hooks',
  'resolving config': 'resolving the config and running its configResolved hooks',
  'server setup': 'setting up the watcher and environments',
  'configureServer hooks': 'running the plugins’ configureServer hooks',
  finishing: 'installing the server’s middleware'
} as const;
export type CreatePart = keyof typeof CREATE_PARTS;
const ORDER = Object.keys(CREATE_PARTS) as CreatePart[];

/** How long one part took, in ms. */
export interface CreatePartTime {
  part: CreatePart;
  ms: number;
}

export interface CreateTimer {
  /** Given to Vite, first among its plugins: they mark the parts and change nothing. */
  plugins: Plugin[];
  /** `resolveConfig` has returned: the server's setup begins. */
  resolved(): void;
  /** createServer has returned, or failed: the parts it went through, with how long each took. Nothing is marked after. */
  done(): CreatePartTime[];
}

/**
 * Time creating a server, starting now. `said` hears each part as it begins, with how long the one before took, so a
 * part that never ends is the last one said.
 */
export function createTimer(said: (message: string) => void, now: () => number = () => performance.now()): CreateTimer {
  const times: CreatePartTime[] = [];
  let current = 0;
  let since = now();
  let finished = false;
  /**
   * Part `next` begins now. A part reached again, or one before the current one, changes nothing, and nor does any once
   * the server is created: a restart Vite makes itself (its config file changed) runs these hooks again.
   */
  const reach = (next: CreatePart) => {
    const index = ORDER.indexOf(next);
    if (finished || index <= current) return;
    const at = now();
    // A part whose marker never came is counted with the one before (a newer Vite that runs a hook elsewhere).
    const ended = { part: ORDER[current], ms: at - since };
    times.push(ended);
    current = index;
    since = at;
    said(`creating the server: ${CREATE_PARTS[next]} (${ended.part} took ${Math.round(ended.ms)} ms)`);
  };
  const first: Plugin = {
    name: 'siteorigin-create-timing-first',
    enforce: 'pre',
    config: { order: 'pre', handler: () => reach('config hooks') },
    configureServer: { order: 'pre', handler: () => reach('configureServer hooks') }
  };
  const last: Plugin = {
    name: 'siteorigin-create-timing-last',
    enforce: 'post',
    config: { order: 'post', handler: () => reach('resolving config') },
    configureServer: { order: 'post', handler: () => reach('finishing') }
  };
  said(`creating the server: ${CREATE_PARTS['config load']}`);
  return {
    plugins: [first, last],
    resolved: () => reach('server setup'),
    done() {
      if (!finished) {
        finished = true;
        times.push({ part: ORDER[current], ms: now() - since });
      }
      return [...times];
    }
  };
}

/** A duration for a log line: `412 ms` under a second, else `26.1 s`. */
export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The parts as one list: `config load 412 ms, config hooks 26.1 s, …`. */
export function formatParts(parts: readonly CreatePartTime[]): string {
  return parts.map((p) => `${p.part} ${formatMs(p.ms)}`).join(', ');
}
