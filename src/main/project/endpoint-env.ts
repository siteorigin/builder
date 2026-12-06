/**
 * The environment variables of the project's endpoints on disk (#1481, shared/endpoint-env.ts): their names in
 * src/env-names.json, declared by the src/env.js the panel writes, and their local values in the project's .env. A
 * value is read and written here and nowhere else: what leaves is whether a variable has one. .env is written whole,
 * mode 0600, through a temporary file whose name is itself private (`.env.<random>.tmp`), so neither an export, a
 * saved version nor the preview server ever has it (main/project/private-files.ts, runtime/policy.ts). Nothing here
 * depends on Electron, so it is unit tested directly.
 */
import { randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import {
  dotenvNames,
  ENV_DECLARATIONS,
  ENV_DECLARATIONS_FILE,
  ENV_NAMES_FILE,
  envNameProblem,
  envNamesJson,
  envValueProblem,
  isPublicEnvName,
  LOCAL_ENV_FILE,
  managedDeclarations,
  MAX_DOTENV_BYTES,
  MAX_ENV_NAMES,
  OTHER_DECLARATION_FILES,
  readEnvNames,
  setDotenv,
  type EndpointEnvironment,
  type EnvChange
} from '@shared/endpoint-env';
import { atomicWrite } from './fsutil';
import { lookPlain } from './endpoints';

export type { EnvChange };

/** A plain file's text below `dir`, null when nothing is there; refused through a link or for anything but a file. */
async function readPlain(dir: string, rel: string, max: number): Promise<string | null> {
  const { abs, kind } = plainAt(dir, rel);
  if (kind === 'missing') return null;
  if ((await fs.stat(abs)).size > max) throw new Error(`${rel} is too large to read here.`);
  return fs.readFile(abs, 'utf8');
}

/** `rel` below `dir` when it is a plain file or nothing; anything else (a link, a folder) is refused. */
function plainAt(dir: string, rel: string): { abs: string; kind: 'file' | 'missing' } {
  const at = lookPlain(dir, rel);
  if (at.kind === 'other')
    throw new Error(`${rel} is not a plain file in the project (it is a folder, or reached through a link), so it is left as it is.`);
  return { abs: at.abs, kind: at.kind };
}

/**
 * Whether the declarations SvelteKit reads are the panel's own: a src/env.js it wrote, or none, with no other file
 * SvelteKit would take them from instead (src/env.ts, a src/env folder).
 */
export async function declarationsManaged(dir: string, declarations: string | null): Promise<boolean> {
  if (!managedDeclarations(declarations)) return false;
  return OTHER_DECLARATION_FILES.every((f) => lookPlain(dir, f).kind === 'missing');
}

/** The project's environment, as the Endpoints panel shows it: names, and whether each has a local value. */
export async function readEndpointEnvironment(dir: string): Promise<EndpointEnvironment> {
  const [names, dotenv, declarations] = await Promise.all([
    readPlain(dir, ENV_NAMES_FILE, 64 * 1024).then(readEnvNames),
    readPlain(dir, LOCAL_ENV_FILE, MAX_DOTENV_BYTES).then((t) => t ?? ''),
    readPlain(dir, ENV_DECLARATIONS_FILE, 256 * 1024)
  ]);
  const managed = await declarationsManaged(dir, declarations);
  const local = new Set(dotenvNames(dotenv));
  // A variable .env sets that no declaration names is listed too, so it can be declared: undeclared, no endpoint can read it.
  const undeclared = [...local].filter((n) => !names.includes(n) && !envNameProblem(n));
  return {
    variables: [
      ...names.map((name) => ({ name, local: local.has(name), declared: true })),
      ...undeclared.map((name) => ({ name, local: true, declared: false }))
    ],
    declarations: managed ? 'managed' : 'own'
  };
}

/** The names src/env-names.json declares: what the site's endpoints read, whatever .env holds. */
export async function readDeclaredEnvNames(dir: string): Promise<string[]> {
  return readEnvNames(await readPlain(dir, ENV_NAMES_FILE, 64 * 1024));
}

/**
 * The project's .env as it is on disk, or null when there is none. Read through the file opened, never a link put in its
 * place since it was looked at: what is read goes to a host, or into a website's build.
 */
async function readLocalDotenv(dir: string): Promise<string | null> {
  const { abs, kind } = plainAt(dir, LOCAL_ENV_FILE);
  if (kind === 'missing') return null;
  const handle = await fs
    .open(abs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (!handle) return null;
  try {
    const st = await handle.stat();
    // Where a link cannot be refused as it is opened (Windows), the file opened must still be the plain file there.
    const at = await fs.lstat(abs).catch(() => null);
    if (!st.isFile() || !at?.isFile() || at.ino !== st.ino || at.dev !== st.dev)
      throw new Error(`${LOCAL_ENV_FILE} is not a plain file in the project, so it is left as it is.`);
    if (st.size > MAX_DOTENV_BYTES) throw new Error(`${LOCAL_ENV_FILE} is too large to read here.`);
    const bytes = await handle.readFile();
    // Grown since it was looked at: no more is read than a .env may hold.
    if (bytes.length > MAX_DOTENV_BYTES) throw new Error(`${LOCAL_ENV_FILE} is too large to read here.`);
    return bytes.toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * The value a .env's text gives `name` (`parsed` is that text through Node's parseEnv), as Vite reads it back
 * (dotenv-expand's `\$` for a plain `$`), or null when the text does not set it. A value made from another variable
 * throws LocalEnvReferenceError: it is not what the text says.
 */
function literalValue(text: string, parsed: Record<string, string | undefined>, name: string): string | null {
  if (!dotenvNames(text).includes(name)) return null;
  const value = Object.prototype.hasOwnProperty.call(parsed, name) ? parsed[name] : undefined;
  if (typeof value !== 'string') return null;
  // `$NAME` or `${…}` the panel did not escape is dotenv-expand's reference to another variable, which Vite fills in
  // from .env and the app's own environment: what the site reads here is not this text, and the host would read it as
  // it is. A `$` before anything else (`cost$10`) is kept as it is by both.
  if (/(^|[^\\])\$(\{|[A-Za-z_])/.test(value)) throw new LocalEnvReferenceError();
  return value.replace(/\\\$/g, '$');
}

/** The local environment files the preview reads after .env, in development, each value set in one taking the place of .env's. */
export const LOCAL_ENV_OVERRIDES = ['.env.local', '.env.development', '.env.development.local'];

/**
 * The file among LOCAL_ENV_OVERRIDES that sets `name` too, so the preview's endpoints read its value in place of the
 * one in .env, or null. One that is not a plain file, or too large to read, cannot be said not to.
 */
export async function localEnvOverride(dir: string, name: string): Promise<string | null> {
  for (const f of LOCAL_ENV_OVERRIDES) {
    const at = lookPlain(dir, f);
    if (at.kind === 'missing') continue;
    if (at.kind === 'other' || (await fs.stat(at.abs)).size > MAX_DOTENV_BYTES) return f;
    const text = await fs.readFile(at.abs, 'utf8');
    // As the panel reads a dotenv file, or as the preview does: either one finding it set is enough.
    if (dotenvNames(text).includes(name) || Object.prototype.hasOwnProperty.call(parseEnv(text), name)) return f;
  }
  return null;
}

/**
 * A public variable (`PUBLIC_…`, `VITE_…`) in .env or a file read after it whose value could be made from `name` as
 * the preview expands it, directly or through other variables: it would send `name`'s value to browsers; or null.
 * Read wider than the preview reads, never narrower: every assignment, every name a `$` could refer to (`${A}`,
 * `${A:-x}`, `${A:+x}`, `$A`, `${A B}`), escaped too, since `\$A` becomes a reference that a variable made from it
 * expands, and every word in a value, which a `$` from elsewhere (`${UNSET:-$}A`) can make one.
 * Throws for a file it cannot read, which cannot be said not to hold one.
 */
export async function publicEnvAlias(dir: string, name: string): Promise<string | null> {
  const usedBy = new Map<string, Set<string>>();
  const uses = (key: string, value: string) => {
    const refs = [...value.matchAll(/\$\{?([^${}+\-]*)/g)]
      .flatMap(([, ref]) => [ref, ref.replace(/:$/, '')])
      .concat(value.match(/[A-Za-z_]\w*/g) ?? []);
    for (const n of refs) usedBy.set(n, (usedBy.get(n) ?? new Set()).add(key));
  };
  for (const f of [LOCAL_ENV_FILE, ...LOCAL_ENV_OVERRIDES]) {
    const at = lookPlain(dir, f);
    if (at.kind === 'missing') continue;
    if (at.kind === 'other' || (await fs.stat(at.abs)).size > MAX_DOTENV_BYTES)
      throw new Error(`${f} is not a plain file in the project, or is too large to read here.`);
    const text = await fs.readFile(at.abs, 'utf8');
    for (const [k, v] of Object.entries(parseEnv(text))) if (typeof v === 'string') uses(k, v);
    for (const [, k, v] of text.matchAll(/^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*[=:](.*)$/gm)) uses(k, v);
  }
  const from = new Set([name]);
  for (const next = [name]; next.length;)
    for (const k of usedBy.get(next.pop()!) ?? [])
      if (!from.has(k)) {
        from.add(k);
        next.push(k);
      }
  return [...from].find((k) => k !== name && /^(PUBLIC_|VITE_)/i.test(k)) ?? null;
}

/**
 * The value the project's .env gives `name`, as Vite reads it back, or null when .env does not set it. Read for the
 * main process alone, to send to the site's host when the author asks (#2522): it is never returned to the editor.
 * Nothing is taken from this process's own environment.
 */
export async function readLocalEnvValue(dir: string, name: string): Promise<string | null> {
  return (await readLocalEnvValues(dir, [name]))[name];
}

/** The values the project's .env gives each of `names`, from one reading of it, as readLocalEnvValue reads one. */
export async function readLocalEnvValues<N extends string>(dir: string, names: readonly N[]): Promise<Record<N, string | null>> {
  const text = await readLocalDotenv(dir);
  const parsed = text === null ? null : (parseEnv(text) as Record<string, string | undefined>);
  return Object.fromEntries(names.map((n) => [n, text === null ? null : literalValue(text, parsed!, n)])) as Record<N, string | null>;
}

/**
 * The public variables among `names` (#3041: those starting with PUBLIC_), each with the value the project's .env gives
 * it, read once, for a static website's build, which has them built in: `values` holds the ones .env sets (an empty
 * value included), `missing` the rest, in order. A value made from another variable is missing too: it is never built
 * in as it is, and what it is made from may be private. No private variable's value is ever read here, and none is
 * taken from this process's own environment. With no public names, .env is not read at all.
 */
export async function readPublicEnvValues(
  dir: string,
  names: readonly string[]
): Promise<{ values: Record<string, string>; missing: string[] }> {
  const wanted = [...new Set(names)].filter((n) => isPublicEnvName(n) && !envNameProblem(n));
  const values: Record<string, string> = {};
  const missing: string[] = [];
  if (!wanted.length) return { values, missing };
  const text = await readLocalDotenv(dir);
  const parsed = text === null ? {} : (parseEnv(text) as Record<string, string | undefined>);
  for (const name of wanted) {
    let value: string | null = null;
    try {
      value = text === null ? null : literalValue(text, parsed, name);
    } catch (e) {
      if (!(e instanceof LocalEnvReferenceError)) throw e;
    }
    if (value === null) missing.push(name);
    else values[name] = value;
  }
  return { values, missing };
}

/** A .env value made from another variable (`${OTHER}`), which is not sent to a host as it is. */
export class LocalEnvReferenceError extends Error {
  constructor() {
    super('The value is made from another variable.');
  }
}

/** Why `change` cannot be made, or null. */
export function envChangeProblem(change: EnvChange): string | null {
  if (!change || typeof change !== 'object' || typeof change.name !== 'string') return 'Name the variable.';
  const name = envNameProblem(change.name);
  if (name) return name;
  if (change.declare !== undefined && typeof change.declare !== 'boolean') return 'Say whether the variable is declared.';
  if (change.value !== undefined && change.value !== null && typeof change.value !== 'string') return 'A value must be text.';
  if (typeof change.value === 'string') return envValueProblem(change.value);
  return null;
}

/** Write .env whole, mode 0600, through a temporary file with a private name, never through a link. */
async function writeDotenv(dir: string, text: string): Promise<void> {
  const { abs } = plainAt(dir, LOCAL_ENV_FILE);
  if (!text) {
    await fs.rm(abs, { force: true });
    return;
  }
  const tmp = join(dir, `${LOCAL_ENV_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.chmod(0o600);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, abs);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/**
 * Make `change` in the project at `dir`, inside `fence` (the controller's writeFence). Declaring a name adds it to
 * src/env-names.json and, while src/env.js is the panel's own (or there is none), writes the declarations that read
 * it; the last name undeclared takes both away. The developer's own src/env.js is never replaced. Says whether
 * anything changed, which the caller restarts the preview for. With `ifUnset`, refused with that message when .env
 * already sets the name, checked inside the fence, so two changes made at once cannot both pass it.
 */
export async function changeEndpointVariable(
  dir: string,
  change: EnvChange,
  fence: (write: () => Promise<void>) => Promise<boolean>,
  opts: { ifUnset?: string } = {}
): Promise<{ ok: true; changed: boolean; environment: EndpointEnvironment } | { ok: false; message: string }> {
  const problem = envChangeProblem(change);
  if (problem) return { ok: false, message: problem };
  let changed = false;
  let refused: string | null = null;
  try {
    const wrote = await fence(async () => {
      const [namesText, declarations] = await Promise.all([
        readPlain(dir, ENV_NAMES_FILE, 64 * 1024),
        readPlain(dir, ENV_DECLARATIONS_FILE, 256 * 1024)
      ]);
      const names = readEnvNames(namesText);
      // Refused whole before anything is written: a .env that cannot be read, or has no room for the value, changes
      // no declaration either.
      const dotenvNow = change.value !== undefined ? ((await readPlain(dir, LOCAL_ENV_FILE, MAX_DOTENV_BYTES)) ?? '') : '';
      if (opts.ifUnset !== undefined && dotenvNames(dotenvNow).includes(change.name)) {
        refused = opts.ifUnset;
        return;
      }
      if (typeof change.value === 'string' && Buffer.byteLength(setDotenv(dotenvNow, change.name, change.value)) > MAX_DOTENV_BYTES) {
        refused = `.env would be larger than ${MAX_DOTENV_BYTES / 1024 / 1024} MB: remove a variable you no longer need first.`;
        return;
      }
      if (change.declare !== undefined) {
        const has = names.includes(change.name);
        if (change.declare && !has && names.length >= MAX_ENV_NAMES) {
          refused = `A project can declare at most ${MAX_ENV_NAMES} variables here.`;
          return;
        }
        const next = change.declare ? (has ? names : [...names, change.name]) : names.filter((n) => n !== change.name);
        if (next.length !== names.length) {
          const managed = await declarationsManaged(dir, declarations);
          if (next.length) {
            await atomicWrite(plainAt(dir, ENV_NAMES_FILE).abs, envNamesJson(next));
            if (managed && declarations !== ENV_DECLARATIONS) await atomicWrite(plainAt(dir, ENV_DECLARATIONS_FILE).abs, ENV_DECLARATIONS);
          } else {
            await fs.rm(plainAt(dir, ENV_NAMES_FILE).abs, { force: true });
            if (managed && declarations !== null) await fs.rm(plainAt(dir, ENV_DECLARATIONS_FILE).abs, { force: true });
          }
          changed = true;
        }
      }
      if (change.value !== undefined) {
        // Read just before it is replaced, so a change made to it in another editor meanwhile is kept.
        const before = (await readPlain(dir, LOCAL_ENV_FILE, MAX_DOTENV_BYTES)) ?? '';
        const after = setDotenv(before, change.name, change.value);
        if (Buffer.byteLength(after) > MAX_DOTENV_BYTES) {
          refused = `.env would be larger than ${MAX_DOTENV_BYTES / 1024 / 1024} MB: remove a variable you no longer need first.`;
          return;
        }
        if (after !== before) {
          await writeDotenv(dir, after);
          changed = true;
        }
      }
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  if (refused) return { ok: false, message: refused };
  return { ok: true, changed, environment: await readEndpointEnvironment(dir) };
}
