/** Local model endpoints: shared by the main process, which enforces them, and Settings, which explains them. */

export type LocalToolMode = 'auto' | 'native' | 'constrained-json';

export interface LocalProviderSettings {
  baseURL: string;
  /** Sends project content to a server on another machine. Off unless the user turns it on. */
  allowRemote: boolean;
  /** `auto` follows the model's capability profile. */
  toolMode: LocalToolMode;
  /** The context size the model is loaded with, in tokens. Null reads it from the server when the server reports it. */
  contextWindow: number | null;
  /**
   * The model chosen on each server, by its normalized address (see `localServerKey`). A server with no entry, or an
   * empty one, uses the first model it lists, so switching servers never sends one server's model to another.
   */
  modelsByServer: Record<string, string>;
}

/** Plain connection presets. llama.cpp is the primary runtime; nothing else in the app branches on these. */
export const LOCAL_PRESETS = [
  { id: 'llama.cpp', label: 'llama.cpp', baseURL: 'http://127.0.0.1:8080/v1' },
  { id: 'ollama', label: 'Ollama', baseURL: 'http://127.0.0.1:11434/v1' },
  { id: 'lm-studio', label: 'LM Studio', baseURL: 'http://127.0.0.1:1234/v1' },
  { id: 'mlx', label: 'MLX', baseURL: 'http://127.0.0.1:8000/v1' }
] as const;

export const DEFAULT_LOCAL_SETTINGS: LocalProviderSettings = {
  baseURL: LOCAL_PRESETS[0].baseURL,
  allowRemote: false,
  toolMode: 'auto',
  contextWindow: null,
  modelsByServer: {}
};

/** The context size assumed for a local model when neither Settings nor the server says, as the default profile has it. */
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 32_768;

/** The range a typed context size may take. Below the minimum no request the assistant makes can fit. */
export const LOCAL_CONTEXT_MIN = 1024;
export const LOCAL_CONTEXT_MAX = 10_000_000;

/** A usable context size from Settings or a server, or null. A hand-edited settings file can hold anything. */
export function localContextWindow(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= LOCAL_CONTEXT_MIN && value <= LOCAL_CONTEXT_MAX ? value : null;
}

/** A typed context size: empty is automatic, and digits may be grouped by commas in threes ("32,768"). */
export function parseContextSize(text: string): { ok: true; value: number | null } | { ok: false } {
  const t = text.trim();
  if (!t) return { ok: true, value: null };
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(t)) return { ok: false };
  const value = localContextWindow(Number(t.replace(/,/g, '')));
  return value === null ? { ok: false } : { ok: true, value };
}

/**
 * Loopback addresses as normalized by `URL`, which already rewrites forms such as 2130706433 to 127.0.0.1. Only
 * literal addresses count: a name is whatever the resolver says.
 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(h);
}

export type LocalURLCheck = { ok: true; url: string; remote: boolean } | { ok: false; message: string };

/**
 * Validate and normalize a server URL. Anything off this computer is refused unless `allowRemote` is set,
 * because the assistant sends project content to it.
 */
export function checkLocalBaseURL(raw: string, allowRemote = false): LocalURLCheck {
  let u: URL;
  try {
    // A bare host and port (`localhost:11434`) is taken as http://, which is what every local server speaks. Only `localhost`, an IPv6 literal or a dotted name qualifies, so `file:8080` or `https:443` is never read as a host.
    const typed = String(raw).trim();
    u = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || !/^(localhost|\[[0-9a-f:.]+\]|[a-z0-9_-]+(\.[a-z0-9_-]+)+)(:\d+)?(\/|$)/i.test(typed)
        ? typed
        : `http://${typed}`
    );
  } catch {
    return { ok: false, message: 'Enter a full server URL, such as http://127.0.0.1:8080/v1.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    return { ok: false, message: 'The server URL must start with http:// or https://.' };
  if (u.username || u.password)
    return { ok: false, message: 'Remove the username and password from the server URL. Use the API key field instead.' };
  if (u.search || u.hash) return { ok: false, message: 'The server URL cannot include a query string or fragment.' };
  // `localhost` counts as this computer here, where nothing can resolve it; before anything is sent, the main process
  // checks that every address it resolves to is this computer (see the local adapter).
  const remote = u.hostname !== 'localhost' && !isLoopbackHost(u.hostname);
  // Strictly true: a hand-edited settings file holding "false" must not count as permission.
  if (remote && allowRemote !== true)
    return {
      ok: false,
      message: `${u.hostname} is not on this computer. Turn on “Allow a server on another machine” to send project content there.`
    };
  const path = u.pathname.replace(/\/+$/, '') || '/v1';
  return { ok: true, url: `${u.protocol}//${u.host}${path}`, remote };
}

/**
 * The address a server's model choice is kept under: the normalized URL, so `http://127.0.0.1:8080/v1/` and
 * `http://127.0.0.1:8080/v1` are the same server. Null when the address cannot be read at all.
 */
export function localServerKey(baseURL: string): string | null {
  const check = checkLocalBaseURL(baseURL, true);
  return check.ok ? check.url : null;
}

/**
 * Whether the local settings are still a first run's: the default address and options, with no model chosen on it. A
 * server that doesn't answer there is one nobody has set up yet, not one that stopped (#3769).
 */
export function localUntouched(local: LocalProviderSettings): boolean {
  const d = DEFAULT_LOCAL_SETTINGS;
  return (
    localServerKey(local.baseURL) === localServerKey(d.baseURL) &&
    local.allowRemote === d.allowRemote &&
    local.toolMode === d.toolMode &&
    local.contextWindow === d.contextWindow &&
    !localModelFor(local)
  );
}

/** The model chosen for the saved server, or '' to use the first one it lists. */
export function localModelFor(local: Pick<LocalProviderSettings, 'baseURL' | 'modelsByServer'>): string {
  const key = localServerKey(local.baseURL);
  const chosen = key && local.modelsByServer && Object.hasOwn(local.modelsByServer, key) ? local.modelsByServer[key] : '';
  return typeof chosen === 'string' ? chosen : '';
}

/**
 * Which cloud provider issued a key: by its prefix, at the length every such key has (a short `sk-proj-local` is
 * someone's own name for a local key), or by the marker every OpenAI secret key carries.
 */
export function cloudKeyProvider(token: string): 'OpenAI' | 'Anthropic' | null {
  if (/^sk-ant-\S{33,}$/.test(token)) return 'Anthropic';
  if (/^sk-(proj|svcacct|admin|None)-\S{30,}$/.test(token) || /^sk-\S*T3BlbkFJ/.test(token)) return 'OpenAI';
  return null;
}

/**
 * Why a key cannot be used for a local server, or null when it can. A recognizable OpenAI or Anthropic key is
 * refused: it would be sent to the local server as typed, and that key belongs to a cloud account. Each word of
 * what was pasted is checked, so `Bearer sk-…` or a quoted key is caught too, while keys a local server was
 * started with (`sk-no-key-required`, or `sk-` and random hex) still work.
 */
export function localKeyProblem(key: string | null | undefined): string | null {
  const tokens = String(key ?? '').split(/[\s"'`=:,;()[\]<>{}]+/);
  const provider = tokens.map(cloudKeyProvider).find(Boolean);
  return provider
    ? `This looks like an ${provider} API key, which is never sent to a local server. Enter the key your local server was started with, or leave the field empty.`
    : null;
}

/**
 * A reason to question a key before it is saved for a hosted provider, or null when it looks right. Judged by
 * shape alone, with no network call: it is a question, never a refusal, because key formats change.
 */
export function keyDoubt(provider: 'siteorigin' | 'openai' | 'anthropic' | 'local', key: string): string | null {
  const k = key.trim();
  // A local server's key can be anything, and the free SiteOrigin tier takes none.
  if (provider === 'local' || provider === 'siteorigin' || !k) return null;
  const anthropic = /^sk-ant-\S{16,}$/.test(k);
  if (provider === 'anthropic') {
    if (anthropic) return null;
    return /^sk-\S{16,}$/.test(k)
      ? 'This looks like an OpenAI key, but Anthropic keys start with sk-ant-.'
      : 'Anthropic keys start with sk-ant- and have no spaces, and this text does not look like one.';
  }
  if (anthropic) return 'This looks like an Anthropic key, but OpenAI keys start with sk-.';
  return /^sk-\S{16,}$/.test(k) ? null : 'OpenAI keys start with sk- and have no spaces, and this text does not look like one.';
}

/** The folders and file of a model ID that is a file path, or null for any other ID. */
function modelPath(id: string): string[] | null {
  const t = id.trim();
  // Rooted at `/`, a POSIX path, where a backslash is part of a name; the other forms may be Windows paths.
  const sep = t.startsWith('/') ? '/' : /^(~|\.{1,2})\/|^[A-Za-z]:[\\/]|^~\\|^\.{1,2}\\|^\\\\/.test(t) ? /[\\/]/ : null;
  if (!sep) return null;
  const parts = t.split(sep).filter(Boolean);
  const name = parts.at(-1);
  return name && name !== '~' && name !== '.' && name !== '..' && !/^[A-Za-z]:$/.test(name) ? parts : null;
}

/**
 * A local model's name as the app shows it. Some servers (llama.cpp given a file) list a model by the path of its file,
 * which says only its folders in the room a picker or a turn has: such an ID is shown by its file name, and the full ID
 * is what requests send. Any other ID, an `org/model` name or a relative `models/x.gguf` included, is shown as it is.
 */
export function localModelName(id: string): string {
  return modelPath(id)?.at(-1) ?? id;
}

/**
 * `localModelName` for the models offered together, by ID. Two files of the same name in different folders would read
 * the same, so those say as many of their folders as tell them apart: "model.gguf (a/q4)". IDs that are not paths
 * stay as they are.
 */
export function localModelNames(ids: readonly string[]): Map<string, string> {
  const unique = [...new Set(ids)];
  const groups = new Map<string, string[]>();
  for (const id of unique) groups.set(localModelName(id), [...(groups.get(localModelName(id)) ?? []), id]);
  const names = new Map<string, string>();
  for (const [name, group] of groups) {
    if (group.length < 2) {
      names.set(group[0], name);
      continue;
    }
    for (const id of group) {
      const parts = modelPath(id);
      if (!parts) {
        names.set(id, id);
        continue;
      }
      const folders = parts.slice(0, -1);
      // The fewest trailing folders that no other path of the group shares; its whole folder when every tail is shared
      // ("/models" beside "/mnt/models").
      let shown = `${name} (${
        id
          .trim()
          .slice(0, id.trim().lastIndexOf(name))
          .replace(/[\\/]+$/, '') || id
      })`;
      for (let k = 1; k <= folders.length; k++) {
        const tail = folders.slice(-k).join('/');
        const clash = group.some((o) => o !== id && (modelPath(o)?.slice(0, -1).slice(-k).join('/') ?? null) === tail);
        if (!clash) {
          shown = `${name} (${tail})`;
          break;
        }
      }
      names.set(id, shown);
    }
  }
  // A name made here could still read like another model's ("model.gguf (q4)" listed as it is): those show their ID.
  const uses = new Map<string, number>();
  for (const name of names.values()) uses.set(name, (uses.get(name) ?? 0) + 1);
  for (const [id, name] of names) if ((uses.get(name) ?? 0) > 1 && name !== id) names.set(id, id);
  return names;
}
