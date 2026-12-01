/**
 * Where a project publishes its website directly (#2492): `.siteorigin/deploy.json`, the editor's own state, which no
 * snapshot, publication, export, duplicate or ZIP file carries. It names the provider, the account, the kind of target
 * and the target, the way it is published there (a static or a full site, #2522), and what the provider last said of
 * a publish that went live (the receipt), and the deployment live there that the author agreed to replace as they chose
 * it (#2656), never a token (credentials.ts keeps those, by provider, outside every
 * project).
 *
 * The file also names the project and the folder it was chosen in. A copy of the folder made outside the app carries
 * the file but is in another folder, so it reads as having no target: it never publishes over the original's site with
 * the user's token until its author chooses a site for it.
 */
import { promises as fs } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { atomicWrite, safeJoin } from '../project/fsutil';
import { opaqueOk } from '../remote/binding';
import { HOSTING_RECEIPT_FORMS, HOSTING_SMOKE_KINDS, hostingKindTakes, isHostingProvider, isHostingPublishMode, isHostingTargetKind, type HostingBinding, type HostingReceipt, type HostingSmoke } from '@shared/hosting';

/** The file, relative to the project's folder. */
export const DEPLOY_STATE_FILE = '.siteorigin/deploy.json';
/** Larger than any the app writes. */
const MAX_BYTES = 64 * 1024;

/** A binding's ID: random, and nothing else. */
export const DEPLOY_BINDING_ID_RE = /^hb_[0-9a-f]{24}$/;

/** Which project, in which folder (canonical), a binding was chosen for. */
export interface DeployOwner {
  projectId: string;
  dir: string;
}

/** The file as stored: the binding, and who it is for. */
interface Stored extends HostingBinding {
  owner: DeployOwner;
}

export class DeployBindingError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/**
 * A public HTTPS address with nothing signed into it: what a deployment is served at. No query or fragment either,
 * where a provider's signed preview address carries its signature.
 */
export function publicHttpsUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname && !u.search && !u.hash && u.href === v;
  } catch {
    return false;
  }
}

/** A site's own address as a check asked for it, and what the host answered: short plain text, nothing more. */
const smokePathOk = (v: unknown) => v === undefined || (typeof v === 'string' && v.startsWith('/') && v.length <= 2048 && /^[\x21-\x7e]+$/.test(v));
const smokeAnswerOk = (v: unknown) => v === undefined || (typeof v === 'string' && v.length <= 120 && /^[\x20-\x7e]+$/.test(v));

/** Whether `v` is a full site's check at the host as the app writes it (shared/hosting.ts, HostingSmoke). */
export function smokeOk(v: unknown): v is HostingSmoke {
  return (
    isRecord(v) &&
    (v.status === 'passed' || v.status === 'failed' || v.status === 'interrupted') &&
    Array.isArray(v.checks) &&
    v.checks.length <= HOSTING_SMOKE_KINDS.length &&
    v.checks.every((c) => isRecord(c) && HOSTING_SMOKE_KINDS.includes(c.kind as never) && (c.result === 'passed' || c.result === 'failed' || c.result === 'skipped') && smokePathOk(c.path) && smokeAnswerOk(c.answer))
  );
}

/** A fingerprint of a form's place on the website, or of its settings, as the app writes them. */
const FORM_PRINT_RE = /^[0-9a-f]{16}$/;

/** Whether `v` is the forms of a receipt as the app writes them: each form's fingerprint, by its place. */
export function receiptFormsOk(v: unknown): v is Record<string, string> {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  return keys.length <= HOSTING_RECEIPT_FORMS && keys.every((k) => FORM_PRINT_RE.test(k) && typeof v[k] === 'string' && FORM_PRINT_RE.test(v[k] as string));
}

export function receiptOk(r: unknown): r is HostingReceipt {
  return (
    isRecord(r) &&
    publicHttpsUrl(r.url) &&
    Number.isSafeInteger(r.revision) &&
    (r.revision as number) >= 0 &&
    isTime(r.publishedAt) &&
    opaqueOk(r.deployId) &&
    isHostingTargetKind(r.kind) &&
    isHostingPublishMode(r.mode) &&
    // Only a full site is checked at the host.
    (r.smoke === undefined || (r.mode === 'full' && smokeOk(r.smoke))) &&
    receiptFormsOk(r.forms)
  );
}

/** Only the fields a check has. */
const plainSmoke = (s: HostingSmoke): HostingSmoke => ({ status: s.status, checks: s.checks.map((c) => ({ kind: c.kind, result: c.result, ...(c.path !== undefined ? { path: c.path } : {}), ...(c.answer !== undefined ? { answer: c.answer } : {}) })) });

const ownerOk = (o: unknown): o is DeployOwner => isRecord(o) && typeof o.projectId === 'string' && o.projectId !== '' && typeof o.dir === 'string' && isAbsolute(o.dir);

/** Whether `v` is a binding as the app writes it, without its owner. */
export function bindingOk(v: unknown): v is HostingBinding {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    DEPLOY_BINDING_ID_RE.test(v.id) &&
    isHostingProvider(v.provider) &&
    opaqueOk(v.accountId) &&
    isHostingTargetKind(v.kind) &&
    opaqueOk(v.siteId) &&
    opaqueOk(v.siteName) &&
    isHostingPublishMode(v.mode) &&
    // A kind of target the provider has, which can take that way of publishing: never a full site to a Pages project.
    hostingKindTakes(v.provider, v.kind, v.mode) &&
    // The receipt of a publish to this target, the same way: one of another kind or way is no receipt of its.
    (v.receipt === null || (receiptOk(v.receipt) && v.receipt.kind === v.kind && v.receipt.mode === v.mode)) &&
    // The deployment the author agreed to replace when choosing the target (#2656), or none.
    (v.replaces === null || opaqueOk(v.replaces))
  );
}

/** Only the fields a binding has, so nothing else read or given is ever written or sent. */
const plain = (b: HostingBinding): HostingBinding => ({
  id: b.id,
  provider: b.provider,
  accountId: b.accountId,
  kind: b.kind,
  siteId: b.siteId,
  siteName: b.siteName,
  mode: b.mode,
  replaces: b.replaces,
  receipt: b.receipt && { url: b.receipt.url, revision: b.receipt.revision, publishedAt: b.receipt.publishedAt, deployId: b.receipt.deployId, kind: b.receipt.kind, mode: b.receipt.mode, ...(b.receipt.smoke ? { smoke: plainSmoke(b.receipt.smoke) } : {}), forms: { ...b.receipt.forms } }
});

/**
 * The project's deployment target, or null when it has none, or has one chosen for another project or folder (a copy).
 * A file there that is not one the app writes stops the read.
 */
export async function readDeployBinding(dir: string, owner: DeployOwner): Promise<HostingBinding | null> {
  const stored = await readStored(dir);
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir !== owner.dir) return null;
  return plain(stored);
}

/** The file as stored, owner and all, or null when there is none. A file that is not one the app writes stops the read. */
async function readStored(dir: string): Promise<Stored | null> {
  // Never through a link out of the project: `.siteorigin` made a link elsewhere is refused.
  const path = deployPath(dir);
  const st = await fs.lstat(path).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
  if (!st) return null;
  const damaged = () => new DeployBindingError('Where this project publishes to could not be read. Choose its site again.');
  if (!st.isFile() || st.size > MAX_BYTES) throw damaged();
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(path, 'utf8'));
  } catch {
    throw damaged();
  }
  if (!bindingOk(parsed) || !ownerOk((parsed as Stored).owner)) throw damaged();
  return parsed as Stored;
}

/**
 * The deployment target chosen for this project in another folder (#2654): the folder moved or was renamed, or this is a
 * copy of it made outside the app. Null when the file names this folder, another project, or nothing. It is never
 * published to as it is: only once its author confirms it, and it is written again for this folder.
 */
export async function readFormerDeployBinding(dir: string, owner: DeployOwner): Promise<{ binding: HostingBinding; dir: string } | null> {
  const stored = await readStored(dir);
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir === owner.dir) return null;
  return { binding: plain(stored), dir: stored.owner.dir };
}

/** Write the project's deployment target, for `owner`, or remove it (null). */
export async function writeDeployBinding(dir: string, owner: DeployOwner, binding: HostingBinding | null): Promise<void> {
  if (binding === null) return fs.rm(deployPath(dir), { force: true });
  if (!bindingOk(binding) || !ownerOk(owner)) throw new DeployBindingError('That is not a deployment target the app writes.');
  const path = deployPath(dir);
  await fs.mkdir(dirname(path), { recursive: true });
  const stored: Stored = { ...plain(binding), owner: { projectId: owner.projectId, dir: owner.dir } };
  await atomicWrite(path, `${JSON.stringify(stored, null, 2)}\n`);
}

/** The file's path in the project at `dir`, or throws when a link on the way leads out of it. */
function deployPath(dir: string): string {
  try {
    return safeJoin(dir, DEPLOY_STATE_FILE);
  } catch {
    throw new DeployBindingError('Where this project publishes to is kept in a folder outside the project, so it was not used.');
  }
}
