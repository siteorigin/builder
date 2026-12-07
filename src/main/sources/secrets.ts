/**
 * The credentials external sources sign in with: a file of the user's own (`userData/source-secrets.json`), readable
 * only by their account, as API keys are (see settings.ts), and encrypted when they turned that on in App settings
 * (credential-protection.ts); never the project, its history, logs or exports. A source's settings name a secret; its value lives
 * here, by project and by the folder the project is in, so two projects can each have a "token" of their own, and so
 * can two copies of one project (an editable ZIP opened into another folder carries the project's ID): saving a value
 * in the copy never changes what the original signs in with (#1543). A project moved to another folder asks again.
 *
 * A secret can instead be linked to one of the folder's endpoint variables (#3045): the same credential, kept once, in
 * the project's .env, where the site's endpoints read it too. The link names the variable, never holds its value, and
 * the value is read from .env each time a source signs in, so changing it for the endpoints changes it for the source.
 */
import { promises as fs } from 'node:fs';
import { isAbsolute } from 'node:path';
import { readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import { LocalEnvReferenceError, localEnvOverride, readLocalEnvValue } from '../project/endpoint-env';
import { isSecretName, MIN_SECRET_LENGTH } from '@shared/sources';
import { envLinkProblem } from '@shared/endpoint-env';

/** A secret as kept: its own value, or a link to the endpoint variable whose value it takes from the folder's .env. */
type Kept = string | { env: string };

/**
 * Secrets by project ID, then by the project's folder (canonical), then by name; beside them, under WRITE_MARKS, the
 * names a Sanity source of the project edits its drafts with (#4651), which no read is ever sent.
 */
type SecretFile = Record<string, Record<string, Record<string, Kept | string[]>>>;

/** Where a folder's secrets name the ones that edit Sanity drafts: never a secret's name (each starts with a letter). */
const WRITE_MARKS = '$write';
/** The most names a folder keeps marked: far more than a project has sources. */
const MAX_WRITE_MARKS = 200;

/** What a secret is resolved for: a read (a Test, a sync), or editing a Sanity source's drafts. */
export type SecretPurpose = 'read' | 'write';

/** The longest secret kept: a signed token can be long, but a value this large is no token. */
export const MAX_SECRET_LENGTH = 16_384;

/** A secret kept for a project in a folder, as the editor may see it: never its value. */
export interface SecretEntry {
  name: string;
  /** The endpoint variable it is linked to, whose value in the folder's .env it signs in with. */
  env?: string;
  /** Why a linked secret cannot sign in now (its variable has no value in .env, say), or null when it can. */
  problem: string | null;
}

/** The secrets of the projects in one folder: what a project open there signs in with. */
export interface SecretStore {
  /**
   * Keep `value` as project `projectId`'s secret `name` in this folder, link it to the endpoint variable `{ env }`
   * (whose value it then takes from the folder's .env), or forget it (null). With `expected`, only while the secret is
   * still kept as that (its own value, or a link), and with `still`, only while that says so (the project is still
   * open), both checked as the change is written, after every change queued before it, so one saved meanwhile is kept.
   */
  set(
    projectId: string,
    name: string,
    value: string | { env: string } | null,
    opts?: { expected?: string | { env: string }; still?: () => boolean }
  ): Promise<void>;
  /** The secrets project `projectId` has in this folder, by name, each linked one with its variable: never their values. */
  entries(projectId: string): Promise<SecretEntry[]>;
  /** The names of the secrets project `projectId` can sign in with in this folder, never their values: a link whose variable has no usable value is not one. */
  names(projectId: string): Promise<string[]>;
  /**
   * The values of `names` for project `projectId` in this folder, by name, for the sync worker that signs in with them.
   * Rejects, naming the first one missing, unless it has every one. For a read (the default), it also rejects a secret
   * that edits Sanity drafts (#4651), or one that is the same credential: linked to the same endpoint variable, or
   * holding the same value; `editing` names more secrets to treat so for this read (the ones settings being tested edit
   * with, not saved to yet). For `write`, only a secret marked to edit drafts is resolved.
   */
  resolve(
    projectId: string,
    names: readonly string[],
    purpose?: SecretPurpose,
    editing?: readonly string[]
  ): Promise<Record<string, string>>;
  /** Mark `name` as a secret project `projectId` edits Sanity drafts with in this folder, for as long as the folder keeps secrets. */
  markWrite(projectId: string, name: string): Promise<void>;
  /** The names marked to edit drafts (markWrite). */
  writeNames(projectId: string): Promise<string[]>;
  /**
   * Every value kept for project `projectId`, in this folder and every other one a copy of it is in, to look for in
   * what a sync brings and take out of what it says: a copy's settings can hold the original's token.
   */
  values(projectId: string): Promise<string[]>;
}

/** The user's source secret file: the secrets of the projects in folder `dir` (canonical, as the project was opened). */
export interface SecretFileStore {
  in(dir: string): SecretStore;
}

export class SecretStoreError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isLink = (v: unknown): v is { env: string } =>
  isRecord(v) && Object.keys(v).length === 1 && typeof v.env === 'string' && !envLinkProblem(v.env);

/** Whether `value` may be signed in with, and so taken out of what a source says: no shorter or longer than a saved secret. */
const sound = (value: unknown): boolean =>
  typeof value === 'string' && value.length >= MIN_SECRET_LENGTH && value.length <= MAX_SECRET_LENGTH;

/**
 * The value linked secret `name` signs in with: endpoint variable `env`'s in .env in folder `dir`, as the site's
 * endpoints read it, or why it cannot be signed in with now, with the value .env holds if there is one. Held to what a
 * secret's own value may be, so no value is sent that the redaction would miss, and to the value the preview reads, so
 * the source and the endpoints never sign in with two different ones. `unreadable` when .env could not be read at all,
 * so nothing says what it holds.
 */
export async function linkedValue(
  dir: string,
  name: string,
  env: string
): Promise<{ value: string; problem: null } | { value: string | null; problem: string; unreadable?: true }> {
  const from = `The secret "${name}" takes its value from the endpoint variable ${env}`;
  let value: string | null;
  try {
    // The folder itself as it was opened, never another put in its place through a link: its .env is another project's.
    if ((await fs.lstat(dir)).isSymbolicLink()) throw new Error(`${dir} is a link to another folder now.`);
    value = await readLocalEnvValue(dir, env);
  } catch (e) {
    if (e instanceof LocalEnvReferenceError)
      return {
        value: null,
        problem: `${from}, whose value in .env is made from another variable. Give it a value of its own in the Endpoints panel.`
      };
    // A folder that is gone (a copy deleted since) holds no value, as a missing .env does.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      return { value: null, problem: `${from}, which could not be read: ${(e as Error).message}`, unreadable: true };
    value = null;
  }
  if (value === null) return { value: null, problem: `${from}, which has no value on this computer. Set it in the Endpoints panel.` };
  if (!sound(value))
    return {
      value: null,
      problem: `${from}, whose value is ${value.length < MIN_SECRET_LENGTH ? 'shorter' : 'longer'} than a secret can be.`
    };
  // The preview reads the variable from these too, and a value there takes the place of the one in .env.
  let over: string | null;
  try {
    over = await localEnvOverride(dir, env);
  } catch (e) {
    return { value, problem: `${from}, and the files that could set it in place of .env could not be read: ${(e as Error).message}` };
  }
  if (over)
    return {
      value,
      problem: `${from}, which ${over} sets too: the preview reads that value in place of the one in .env. Remove ${env} from ${over}, so the source and the endpoints sign in with the same value.`
    };
  return { value, problem: null };
}

export function createSecretStore(file: () => string): SecretFileStore {
  // Writes go one after another, so two changes at once never lose one of them.
  let writes: Promise<unknown> = Promise.resolve();
  /**
   * The file as stored. Only a file that is not there is an empty store: one that cannot be read, or is damaged, stops
   * the read, so the next change never writes over every other project's secrets.
   */
  const read = async (): Promise<SecretFile> => {
    const text = await readCredentialFile(file()).catch((e: unknown) =>
      Promise.reject(new SecretStoreError(unreadableCredentials('Your saved source secrets', e)))
    );
    if (text === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    // Held to what a change may save, so no value is sent that the redaction would miss.
    const marks = (v: unknown) => Array.isArray(v) && v.length <= MAX_WRITE_MARKS && v.every(isSecretName);
    const folder = (f: unknown) =>
      isRecord(f) && Object.entries(f).every(([k, v]) => (k === WRITE_MARKS ? marks(v) : isSecretName(k) && (sound(v) || isLink(v))));
    if (
      !isRecord(parsed) ||
      !Object.entries(parsed).every(
        ([id, p]) => id !== '' && isRecord(p) && Object.entries(p).every(([dir, f]) => isAbsolute(dir) && folder(f))
      )
    )
      throw new SecretStoreError(
        'Your saved source secrets are damaged, so they were left as they are. Remove source-secrets.json from the app’s data folder to start again.'
      );
    return parsed as SecretFile;
  };
  const project = (all: SecretFile, projectId: string): Record<string, Record<string, Kept | string[]>> =>
    Object.hasOwn(all, projectId) ? all[projectId] : {};
  /** A folder's secrets by name, without its marks. */
  const of = (all: SecretFile, projectId: string, dir: string): Record<string, Kept> => {
    const folders = project(all, projectId);
    const f = Object.hasOwn(folders, dir) ? folders[dir] : {};
    return Object.fromEntries(Object.entries(f).filter(([k]) => k !== WRITE_MARKS)) as Record<string, Kept>;
  };
  /** The names a folder marks as editing drafts. */
  const marksOf = (all: SecretFile, projectId: string, dir: string): string[] => {
    const folders = project(all, projectId);
    const m = Object.hasOwn(folders, dir) && Object.hasOwn(folders[dir], WRITE_MARKS) ? folders[dir][WRITE_MARKS] : [];
    return Array.isArray(m) ? [...m] : [];
  };
  const settled = () => writes.then(() => undefined);
  return {
    in(dir) {
      const entries = async (projectId: string): Promise<SecretEntry[]> => {
        await settled();
        const mine = of(await read(), projectId, dir);
        const names = Object.keys(mine).filter(isSecretName).sort();
        return Promise.all(
          names.map(async (name): Promise<SecretEntry> => {
            const kept = mine[name];
            if (typeof kept === 'string') return { name, problem: null };
            const linked = await linkedValue(dir, name, kept.env);
            return { name, env: kept.env, problem: linked.problem };
          })
        );
      };
      return {
        set(projectId, name, value, opts) {
          // Checked before anything is read or written, so a refused secret leaves the saved one as it was.
          if (!projectId) return Promise.reject(new SecretStoreError('A secret belongs to a project.'));
          if (!isAbsolute(dir)) return Promise.reject(new SecretStoreError('A secret belongs to a project’s folder.'));
          if (!isSecretName(name))
            return Promise.reject(
              new SecretStoreError('A secret’s name is letters, numbers, hyphens and underscores, starting with a letter.')
            );
          let v: Kept | null;
          if (value === null) v = null;
          else if (typeof value === 'string') {
            v = value.trim();
            if (v.length < MIN_SECRET_LENGTH || v.length > MAX_SECRET_LENGTH)
              return Promise.reject(
                new SecretStoreError(
                  v.length > MAX_SECRET_LENGTH ? 'That secret is too long.' : `A secret is at least ${MIN_SECRET_LENGTH} characters.`
                )
              );
          } else {
            const problem = typeof value?.env === 'string' ? envLinkProblem(value.env) : 'Name the endpoint variable.';
            if (problem) return Promise.reject(new SecretStoreError(problem));
            v = { env: value.env };
          }
          const write = writes.then(async () => {
            const all = await read();
            const folders = { ...project(all, projectId) };
            const mine: Record<string, Kept> = { ...of(all, projectId, dir) };
            const marked = marksOf(all, projectId, dir);
            // A secret that edits drafts is never linked to an endpoint variable, where the site's code would read it.
            if (v !== null && typeof v === 'object' && marked.includes(name))
              throw new SecretStoreError(
                `The secret "${name}" edits Sanity drafts, so it is never linked to an endpoint variable, which the site’s code reads.`
              );
            if (opts?.still && !opts.still())
              throw new SecretStoreError(`The project was closed, so the secret "${name}" was left as it is.`);
            const expected = opts?.expected;
            if (expected !== undefined) {
              const now = Object.hasOwn(mine, name) ? mine[name] : undefined;
              const same = typeof expected === 'string' ? now === expected : typeof now === 'object' && now.env === expected.env;
              if (!same) throw new SecretStoreError(`The secret "${name}" was changed meanwhile, so it was left as it is.`);
            }
            if (v === null) delete mine[name];
            else mine[name] = v;
            // The marks stay while the folder keeps any secret: a name marked once never reads, whatever it holds later.
            if (Object.keys(mine).length) folders[dir] = { ...mine, ...(marked.length ? { [WRITE_MARKS]: marked } : {}) };
            else delete folders[dir];
            if (Object.keys(folders).length) all[projectId] = folders;
            else delete all[projectId];
            await writeCredentialFile(file(), JSON.stringify(all));
          });
          writes = write.catch(() => undefined);
          return write;
        },
        entries,
        async names(projectId) {
          return (await entries(projectId)).filter((e) => !e.problem).map((e) => e.name);
        },
        async resolve(projectId, names, purpose = 'read', editing = []) {
          await settled();
          const all = await read();
          const mine = of(all, projectId, dir);
          const marked = marksOf(all, projectId, dir);
          const valueOf = async (n: string): Promise<string> => {
            if (!Object.hasOwn(mine, n))
              throw new SecretStoreError(`The secret "${n}" is not saved for this project. Add it before syncing.`);
            const kept = mine[n];
            if (typeof kept === 'string') return kept;
            // Read from .env as the source signs in, so it is the value the site's endpoints have now.
            const linked = await linkedValue(dir, n, kept.env);
            if (linked.problem !== null) throw new SecretStoreError(linked.problem);
            return linked.value;
          };
          const out: Record<string, string> = {};
          if (purpose === 'write') {
            for (const n of names) {
              if (!marked.includes(n))
                throw new SecretStoreError(`The secret "${n}" was not saved here to edit Sanity drafts. Save the source’s settings again.`);
              // Never one the site's code reads, however the file came to hold it.
              if (Object.hasOwn(mine, n) && typeof mine[n] !== 'string')
                throw new SecretStoreError(
                  `The secret "${n}" takes its value from an endpoint variable, so it does not edit Sanity drafts.`
                );
              out[n] = await valueOf(n);
            }
            return out;
          }
          const refused = (n: string) =>
            new SecretStoreError(
              `The secret "${n}" is the one a Sanity source edits its drafts with, which only editing a draft sends. Give the source a secret of its own to read with.`
            );
          // The credentials that edit drafts, as they are now: one with no usable value has none to match.
          const editValues = new Set<string>();
          const writeVars = new Set<string>();
          const editors = [...new Set([...marked, ...editing])];
          for (const m of editors) {
            if (!Object.hasOwn(mine, m)) continue;
            const kept = mine[m];
            if (typeof kept === 'string') editValues.add(kept);
            else {
              writeVars.add(kept.env);
              const linked = await linkedValue(dir, m, kept.env);
              if (linked.value !== null) editValues.add(linked.value);
            }
          }
          for (const n of names) {
            if (editors.includes(n)) throw refused(n);
            const kept = Object.hasOwn(mine, n) ? mine[n] : undefined;
            if (kept !== undefined && typeof kept !== 'string' && writeVars.has(kept.env)) throw refused(n);
            const value = await valueOf(n);
            if (editValues.has(value)) throw refused(n);
            out[n] = value;
          }
          return out;
        },
        markWrite(projectId, name) {
          if (!projectId || !isAbsolute(dir) || !isSecretName(name))
            return Promise.reject(new SecretStoreError('That secret cannot be marked to edit drafts.'));
          const write = writes.then(async () => {
            const all = await read();
            const folders = { ...project(all, projectId) };
            const mine: Record<string, Kept> = { ...of(all, projectId, dir) };
            const kept = Object.hasOwn(mine, name) ? mine[name] : undefined;
            if (kept !== undefined && typeof kept !== 'string')
              throw new SecretStoreError(
                `The secret "${name}" takes its value from the endpoint variable ${kept.env}, which the site’s code reads. Give it a value of its own to edit Sanity drafts with.`
              );
            const marked = marksOf(all, projectId, dir);
            if (marked.includes(name)) return;
            if (marked.length >= MAX_WRITE_MARKS) throw new SecretStoreError('This project marks too many secrets to edit drafts with.');
            folders[dir] = { ...mine, [WRITE_MARKS]: [...marked, name] };
            all[projectId] = folders;
            await writeCredentialFile(file(), JSON.stringify(all));
          });
          writes = write.catch(() => undefined);
          return write;
        },
        async writeNames(projectId) {
          await settled();
          return marksOf(await read(), projectId, dir);
        },
        async values(projectId) {
          await settled();
          const out: string[] = [];
          // Linked values too, from each folder's .env, as a source there signs in with them: taken out of what it says.
          // A variable with no value there holds none; a .env that cannot be read stops the read, as a damaged file
          // does, since nothing then says which value a source there signed in with or a page may hold.
          for (const [folder, kept] of Object.entries(project(await read(), projectId)))
            for (const [name, k] of Object.entries(kept)) {
              if (name === WRITE_MARKS || Array.isArray(k)) continue;
              if (typeof k === 'string') out.push(k);
              else {
                const linked = await linkedValue(folder, name, k.env);
                if (linked.value !== null) out.push(linked.value);
                else if ('unreadable' in linked)
                  throw new SecretStoreError(
                    folder === dir ? linked.problem : `${linked.problem} That is in the copy of this project in ${folder}.`
                  );
              }
            }
          return [...new Set(out)];
        }
      };
    }
  };
}
