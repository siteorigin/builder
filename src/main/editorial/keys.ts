/**
 * The private half of contributor share links (#4322, #4329): for each editorial mailbox the owner has, its relay, the
 * owner's X25519 and P-256 keys that open its messages and prove the owner to the relay, the grants it has issued (with
 * the briefs each was given and the owner's trust in it, #4341), and the one working copy of the project allowed to
 * consume it. A file of the user's own
 * (`userData/editorial-keys.json`), readable only by their account, and encrypted when they turned that on in App
 * settings (credential-protection.ts), as every other saved credential is; never the project folder, which is copied,
 * synced and shared, and whose every copy would otherwise hold the authority to drain the mailbox.
 *
 * A mailbox is bound to a project (its manifest's ID) in one folder (its real path). The project opened in that folder
 * consumes it. The same project opened anywhere else does not: a copy of the folder (made outside the app, or synced
 * to another place) reads the proposals it carries but takes nothing from the relay. When the bound folder no longer
 * holds that project, the folder was moved, and the author may move the binding to where it is now (`rebind`); while
 * the bound folder still holds it, the other is a copy and never can. Whatever cannot be told for sure (the bound
 * folder unreadable) counts as a copy, so two folders never consume one mailbox.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import { MANIFEST_FILE } from '../project/documents';
import { canonicalDir } from '../../runtime/policy';
import { checkRelayUrl } from '@shared/live/relay-url';
import { BRIEF_SCHEMA } from '@shared/editorial/briefs';
import { PROJECT_KEY_SCHEMA } from '@shared/editorial/content';
import { digest64, fromBase64Url, toBase64Url } from '@shared/editorial/bytes';
import { CLAIMED_GRANT_MS, MAILBOX_CHALLENGE_MS, MESSAGE_RETENTION_MS } from '@shared/editorial/mailbox';
import { newRecipientKey } from '@shared/editorial/envelope';
import { importHpkePrivateKey, type HpkeKeyPair } from '@shared/editorial/hpke';
import { MAX_ASSIGNMENTS_PER_GRANT, MAX_GRANTS } from '@shared/editorial/limits';
import { generateSigningKeyPair, type SigningKeyPair } from '@shared/editorial/signatures';
import {
  DIGEST_SCHEMA,
  GRANT_REGISTRATION_SCHEMA,
  ID_SCHEMA,
  KEY32_SCHEMA,
  P256_KEY_SCHEMA,
  SEALED_INVITE_SCHEMA,
  TIME_SCHEMA
} from '@shared/editorial/wire';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const EDITORIAL_KEYS_FILE = 'editorial-keys.json';

/** How many mailboxes the file keeps at most: one for each project the author has shared briefs from. */
const MAX_MAILBOXES = 256;

const P256 = { name: 'ECDSA', namedCurve: 'P-256' };

/** A project in a folder: its manifest's ID, and the folder (made canonical here, whatever spelling it is given in). */
export interface WorkingCopy {
  projectId: string;
  dir: string;
}

const OWNER_KEYS_SCHEMA = z.strictObject({
  /** The X25519 key every submission's content key is sealed to, beside any Editor's. Its private scalar, base64url. */
  encryption: z.strictObject({ privateKey: KEY32_SCHEMA, publicKey: KEY32_SCHEMA, keyId: DIGEST_SCHEMA }),
  /** The P-256 key the owner signs grants and decisions with: its private key as PKCS #8, base64url. */
  signing: z.strictObject({ privateKey: z.string().min(1).max(512), publicKey: P256_KEY_SCHEMA })
});
/** The owner's keys for one mailbox, as kept: private halves included. */
export type OwnerKeys = z.infer<typeof OWNER_KEYS_SCHEMA>;

/** A binding ID of the site's host (deploy bindings), as Site settings keeps it. */
const BINDING_ID_SCHEMA = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/**
 * What the owner trusts a grant to do unattended (#4341), both off until the owner turns them on, and only for an
 * Author or an Editor. `autoAccept`: a clean submission of its own (an Author's, or an Editor's), or one an Editor
 * accepted, lands in the project as an approval would, without the owner reviewing it. `autoDeploy`: once landed, the
 * site goes to the host bound as `bindingId` when nothing else is waiting to be published there; never on its own,
 * and never because the project's own Publish the site with each post is on.
 */
export const TRUST_POLICY_SCHEMA = z.strictObject({
  autoAccept: z.boolean(),
  autoDeploy: z.strictObject({ bindingId: BINDING_ID_SCHEMA }).nullable()
});
export type TrustPolicy = z.infer<typeof TRUST_POLICY_SCHEMA>;
export const NO_TRUST: TrustPolicy = { autoAccept: false, autoDeploy: null };

/** The briefs kept with a registration are its assignments', in its order. */
const briefsMatch = (g: { registration: z.infer<typeof GRANT_REGISTRATION_SCHEMA>; briefs: Array<{ assignmentId: string }> }) =>
  g.briefs.length === g.registration.header.grant.assignments.length &&
  g.briefs.every((b, i) => b.assignmentId === g.registration.header.grant.assignments[i].assignmentId);

/** How many generations a reissue replaced a grant keeps for intake at most (RETIRED_SCHEMA). */
const MAX_RETIRED = 4;

/**
 * A generation of a grant that a reissue replaced (#4344), kept so what it sent before the relay registered the next
 * one is still taken in, for the owner to review: its registration and briefs as issued, and the device that claimed it.
 * Kept while the relay may still hold a message from it (heldUntil), however late the relay had the generation that
 * replaced it.
 */
const RETIRED_SCHEMA = z
  .strictObject({
    registration: GRANT_REGISTRATION_SCHEMA,
    briefs: z.array(BRIEF_SCHEMA).max(MAX_ASSIGNMENTS_PER_GRANT),
    deviceKey: P256_KEY_SCHEMA.nullable(),
    claimedBefore: TIME_SCHEMA.nullable(),
    retiredAt: TIME_SCHEMA
  })
  .refine(briefsMatch, 'The briefs are not the grant’s assignments.');

const GRANT_SCHEMA = z
  .strictObject({
    /** The owner's signed word for the grant: its scope (ID, generation, role, expiry, assignments) and its key. */
    registration: GRANT_REGISTRATION_SCHEMA,
    /** The brief of each of its assignments, as issued, in the scope's order: what its submissions are checked against. */
    briefs: z.array(BRIEF_SCHEMA).max(MAX_ASSIGNMENTS_PER_GRANT),
    /** The name the owner knows the writer by. */
    name: z.string().max(200).optional(),
    /** The site author the writer's work may be credited to (#4344), as its invitation named it: a reissue names it again. */
    authorId: PROJECT_KEY_SCHEMA.optional(),
    /** The window it was issued for, in days (#4344): a reissue starts it again. */
    days: z.number().int().min(1).max(366).optional(),
    /** The P-256 key of the device that claimed it, once one has. */
    deviceKey: P256_KEY_SCHEMA.nullable(),
    /**
     * When the claim's challenge lapsed: the claim was made before then, so the grant lasts no longer than
     * CLAIMED_GRANT_MS from it (effectiveExpiry). Null until a device is known.
     */
    claimedBefore: TIME_SCHEMA.nullable(),
    revoked: z.boolean(),
    /** The relay confirmed the revocation; until then the sync asks it again. */
    revokeConfirmed: z.boolean().optional(),
    /**
     * The sealed invitation, kept until the relay confirms the grant's registration (issueGrant): the sync registers it
     * again, the very same, until it does. Absent once the relay has it.
     */
    unregistered: SEALED_INVITE_SCHEMA.optional(),
    policy: TRUST_POLICY_SCHEMA,
    /** The generations a reissue replaced, oldest first: kept by the store itself (putGrant), never by its callers. */
    retired: z.array(RETIRED_SCHEMA).max(MAX_RETIRED).optional()
  })
  .refine(briefsMatch, 'The briefs are not the grant’s assignments.')
  .refine(
    (g) => (g.retired ?? []).every((r) => r.registration.header.grant.generation < g.registration.header.grant.generation),
    'A replaced generation is older than the grant’s own.'
  )
  .refine(
    (g) => g.registration.header.grant.role !== 'contributor' || (!g.policy.autoAccept && !g.policy.autoDeploy),
    'A Contributor’s work is never accepted unattended.'
  )
  .refine((g) => g.policy.autoAccept || !g.policy.autoDeploy, 'A grant’s work is deployed unattended only once it is accepted so.');
/** One grant the mailbox issued, as the owner keeps it. */
export type StoredGrant = z.infer<typeof GRANT_SCHEMA>;
const grantIdOf = (g: StoredGrant) => g.registration.header.grant.grantId;

/**
 * The grant `g` at `generation`, for intake to check a message from it against: `g` itself, or a generation a reissue
 * replaced, as it was issued (never trusted beyond review, and refused with `g` once `g` is revoked). Null when `g`
 * holds no such generation.
 */
export function generationOf(g: StoredGrant, generation: number): StoredGrant | null {
  if (g.registration.header.grant.generation === generation) return g;
  const r = g.retired?.find((x) => x.registration.header.grant.generation === generation);
  if (!r) return null;
  return {
    registration: r.registration,
    briefs: r.briefs,
    ...(g.name !== undefined ? { name: g.name } : {}),
    deviceKey: r.deviceKey,
    claimedBefore: r.claimedBefore,
    revoked: g.revoked,
    policy: NO_TRUST
  };
}

/**
 * What a grant replaced by `next` keeps of its earlier generations: `was` itself and those it kept, while the relay may
 * still hold what they sent. Nothing once `was` was revoked: the owner refused its work, and everything before it, for
 * good. Refused (EditorialKeyError) rather than letting one go that may still have work waiting.
 */
function retiredAfter(was: StoredGrant, next: StoredGrant, now: number): StoredGrant['retired'] {
  if (was.revoked) return undefined;
  const generation = next.registration.header.grant.generation;
  const kept = [
    ...(was.retired ?? []),
    { registration: was.registration, briefs: was.briefs, deviceKey: was.deviceKey, claimedBefore: was.claimedBefore, retiredAt: now }
  ].filter((r) => r.registration.header.grant.generation < generation && heldUntil(r) > now);
  if (kept.length > MAX_RETIRED) {
    const free = new Date(Math.min(...kept.map(heldUntil))).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
    throw new EditorialKeyError(
      `Builder keeps what ${was.name ?? 'this writer'}’s last ${MAX_RETIRED} links may still send until ${free}. Give them a fresh link after that, or make a new link for them.`
    );
  }
  return kept.length ? kept : undefined;
}

/** How far ahead of this one the relay's clock is allowed for, in how long a replaced generation is kept. */
const CLOCK_ALLOWANCE_MS = 24 * 60 * 60_000;

/**
 * Until when the relay may still hold a message from a generation: its signed end, the latest the relay takes anything
 * from it whenever it was claimed, then MESSAGE_RETENTION_MS, and a day for the two clocks.
 */
const heldUntil = (r: Pick<StoredGrant, 'registration'>): number =>
  r.registration.header.grant.expiresAt + MESSAGE_RETENTION_MS + CLOCK_ALLOWANCE_MS;

/**
 * When a grant stops being one its work is accepted from: the deadline the owner signed, or 30 days from its claim
 * (CLAIMED_GRANT_MS), whichever comes first. The claim is known only by when its challenge lapsed, so it is taken as
 * made as early as it could have been, MAILBOX_CHALLENGE_MS before that: never later than the relay holds it to.
 */
export function effectiveExpiry(g: Pick<StoredGrant, 'registration' | 'claimedBefore'>): number {
  const signed = g.registration.header.grant.expiresAt;
  return g.claimedBefore === null ? signed : Math.min(signed, g.claimedBefore - MAILBOX_CHALLENGE_MS + CLAIMED_GRANT_MS);
}

/**
 * A publish to the project's bound host, as this app recorded it once the host confirmed it (#4341): which target, which
 * deployment, and what was sent (the digest of its websitePrint, and its hand-written files' authoredDigest). Kept here,
 * beside the owner's keys, never in the project folder, so the baseline an unattended deploy stands on is the app's own
 * word, not a file anyone who can write the folder could rewrite.
 */
const PUBLISHED_SCHEMA = z.strictObject({
  bindingId: BINDING_ID_SCHEMA,
  target: z.strictObject({
    provider: z.string().min(1).max(40),
    accountId: z.string().min(1).max(200),
    kind: z.string().min(1).max(40),
    siteId: z.string().min(1).max(400),
    mode: z.enum(['static', 'full'])
  }),
  delivery: z.string().min(1).max(400),
  print: DIGEST_SCHEMA,
  authored: z.string().min(1).max(200),
  at: TIME_SCHEMA
});
export type PublishedAttest = z.infer<typeof PUBLISHED_SCHEMA>;

const relaySchema = z.string().refine((s) => {
  const c = checkRelayUrl(s);
  return c.ok && c.url === s;
}, 'Not a relay address.');

const MAILBOX_SCHEMA = z
  .strictObject({
    mailboxId: ID_SCHEMA,
    relay: relaySchema,
    /** Whether the relay is known to have the mailbox: until it is, the sync creates it there first (the same keys, again). */
    provisioned: z.boolean(),
    owner: OWNER_KEYS_SCHEMA,
    /** The one working copy that consumes the mailbox: the project, and its folder's real path. */
    workingCopy: z.strictObject({
      projectId: z.string().min(1).max(200),
      dir: z.string().min(1).max(4096),
      folder: z.string().regex(/^[0-9]{1,40}$/)
    }),
    grants: z.array(GRANT_SCHEMA).max(MAX_GRANTS),
    /** The last publish to the bound host, each way (PublishedAttest). */
    published: z.strictObject({ host: PUBLISHED_SCHEMA.optional(), hostFull: PUBLISHED_SCHEMA.optional() }).optional()
  })
  .refine((m) => new Set(m.grants.map(grantIdOf)).size === m.grants.length, 'A grant is kept twice.')
  .refine((m) => m.grants.every((g) => g.registration.header.mailboxId === m.mailboxId), 'A grant belongs to another mailbox.');
type MailboxRecord = z.infer<typeof MAILBOX_SCHEMA>;

const FILE_SCHEMA = z
  .strictObject({ mailboxes: z.array(MAILBOX_SCHEMA).max(MAX_MAILBOXES) })
  .refine((f) => new Set(f.mailboxes.map((m) => m.mailboxId)).size === f.mailboxes.length, 'A mailbox is kept twice.')
  .refine((f) => new Set(f.mailboxes.map((m) => m.workingCopy.projectId)).size === f.mailboxes.length, 'A project has two mailboxes.');
type EditorialKeysFile = z.infer<typeof FILE_SCHEMA>;

/**
 * Where a project opened in a folder stands with its mailbox. `bound`: this folder consumes it. `moved`: the bound
 * folder no longer holds the project, or another folder has been put in its place (a backup restored there), so this
 * one may take the binding over, but only when the author says so (`rebind`). `copied`: the bound folder still holds
 * it (or cannot be read), so this is a copy, which never consumes it. Only `bound` takes anything from the relay; the
 * others read what the folder carries, and take nothing in.
 */
export type EditorialBinding =
  { state: 'unenrolled' } | { state: 'bound'; mailboxId: string } | { state: 'moved' | 'copied'; mailboxId: string; boundDir: string };

/** Whether a project in this binding takes submissions from its mailbox. */
export const intakeOpen = (b: EditorialBinding): b is { state: 'bound'; mailboxId: string } => b.state === 'bound';

/**
 * A mailbox about to be made on the relay, kept for a project before it is asked for (`provisioned` false), so a lost
 * answer is asked again with the same keys rather than leaving a mailbox no one holds the keys to.
 */
export interface NewMailbox {
  mailboxId: string;
  relay: string;
  owner: OwnerKeys;
}

/** What the bound working copy acts on its mailbox with: its keys ready for Web Crypto. Never leaves the main process. */
export interface EditorialAuthority {
  mailboxId: string;
  relay: string;
  provisioned: boolean;
  /** The last publish to the bound host, each way, as this app recorded it. */
  published: { host?: PublishedAttest; hostFull?: PublishedAttest };
  owner: {
    encryption: HpkeKeyPair;
    encryptionKeyId: string;
    signing: SigningKeyPair;
  };
  grants: StoredGrant[];
}

export class EditorialKeyError extends Error {}

/** Fresh owner keys for a mailbox about to be provisioned: its public halves go to the relay and into every invitation. */
export async function newOwnerKeys(): Promise<OwnerKeys> {
  const encryption = await newRecipientKey();
  const signing = await generateSigningKeyPair(true);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', signing.privateKey);
  if (!(pkcs8 instanceof ArrayBuffer)) throw new Error('P-256 private key export did not give PKCS #8 bytes.');
  return { encryption, signing: { privateKey: toBase64Url(new Uint8Array(pkcs8)), publicKey: signing.publicKey } };
}

/** The owner's keys ready to use, once each private half is shown to be the one its public half names. */
async function openOwnerKeys(owner: OwnerKeys): Promise<EditorialAuthority['owner']> {
  const damaged = () => new EditorialKeyError('The owner’s keys for this mailbox are damaged.');
  const scalar = fromBase64Url(owner.encryption.privateKey);
  if (!scalar) throw damaged();
  const encryption = await importHpkePrivateKey(scalar).catch(() => null);
  if (!encryption || toBase64Url(encryption.publicKey) !== owner.encryption.publicKey) throw damaged();
  if ((await digest64(encryption.publicKey)) !== owner.encryption.keyId) throw damaged();
  const pkcs8 = fromBase64Url(owner.signing.privateKey);
  if (!pkcs8) throw damaged();
  // The public point is read back from the private key itself, then the key is opened again for signing alone.
  const open = await crypto.subtle.importKey('pkcs8', pkcs8, P256, true, ['sign']).catch(() => null);
  const jwk = open && (await crypto.subtle.exportKey('jwk', open).catch(() => null));
  const x = jwk && typeof jwk === 'object' && 'x' in jwk && typeof jwk.x === 'string' ? fromBase64Url(jwk.x) : null;
  const y = jwk && typeof jwk === 'object' && 'y' in jwk && typeof jwk.y === 'string' ? fromBase64Url(jwk.y) : null;
  const raw = fromBase64Url(owner.signing.publicKey);
  if (!x || !y || !raw || x.length !== 32 || y.length !== 32) throw damaged();
  if (toBase64Url(new Uint8Array([4, ...x, ...y])) !== toBase64Url(raw)) throw damaged();
  const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, P256, false, ['sign']);
  return {
    encryption,
    encryptionKeyId: owner.encryption.keyId,
    signing: { privateKey, publicKey: owner.signing.publicKey }
  };
}

export interface EditorialKeyStore {
  /** Where the project in `copy` stands with its mailbox (EditorialBinding). Rejects when the file cannot be read. */
  binding(copy: WorkingCopy): Promise<EditorialBinding>;
  /** Keep a newly provisioned mailbox for the project in `copy`, bound to its folder. Refused when it has one already. */
  enroll(copy: WorkingCopy, mailbox: NewMailbox): Promise<void>;
  /**
   * Bind the project's mailbox to the folder it is in now, when its binding is `moved` (the author's choice, never the
   * app's). Refused for a copy, and for a project already bound here or never enrolled.
   */
  rebind(copy: WorkingCopy): Promise<void>;
  /**
   * Keep `grant` for the project's mailbox, in place of any kept under its ID: one it replaces at an earlier generation
   * is kept as retired (StoredGrant's `retired`), unless it was revoked. `check` is asked first, in turn with every
   * other change, with what it replaces as it is now. A new grant that would take the store past MAX_GRANTS makes room
   * by forgetting the oldest grant `spent` picks (none a message may still come under), or is refused. Only from the
   * bound working copy.
   */
  putGrant(
    copy: WorkingCopy,
    grant: StoredGrant,
    check?: (was: StoredGrant | undefined) => void,
    spent?: (g: StoredGrant) => boolean
  ): Promise<void>;
  /** Record that the relay has the mailbox now. Only from the bound working copy. */
  markProvisioned(copy: WorkingCopy): Promise<void>;
  /**
   * Record a publish to the bound host (PublishedAttest), `slot` being the way it went: nothing when `copy` is not
   * the bound working copy of a mailbox.
   */
  attestPublished(copy: WorkingCopy, slot: 'host' | 'hostFull', attest: PublishedAttest): Promise<void>;
  /**
   * Change one grant, kept under `grantId` at `generation`, through `edit`; the grant edited must still be one the app
   * can keep. Refused for a grant reissued since (another generation) or never kept. Only from the bound working copy.
   */
  updateGrant(copy: WorkingCopy, grantId: string, generation: number, edit: (g: StoredGrant) => void): Promise<StoredGrant>;
  /** The mailbox's keys and grants, ready to use: null unless the project in `copy` is bound to it. */
  authority(copy: WorkingCopy): Promise<EditorialAuthority | null>;
  /** Forget the project's mailbox and everything kept for it. Only from the bound working copy. */
  forget(copy: WorkingCopy): Promise<void>;
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR';

/**
 * Whether the folder `dir` still holds the project `projectId`: `yes`, `no` (nothing there, or another project), or
 * `unknown` when it cannot be read, which a caller takes for a yes.
 */
async function holdsProject(dir: string, projectId: string): Promise<'yes' | 'no' | 'unknown'> {
  let text: string;
  try {
    text = await fs.readFile(join(dir, MANIFEST_FILE), 'utf8');
  } catch (e) {
    return missing(e) ? 'no' : 'unknown';
  }
  try {
    const manifest = JSON.parse(text) as { projectId?: unknown } | null;
    if (!manifest || typeof manifest !== 'object' || typeof manifest.projectId !== 'string') return 'unknown';
    return manifest.projectId === projectId ? 'yes' : 'no';
  } catch {
    return 'unknown';
  }
}

/**
 * The identity of the folder at `dir` (its inode; its file index on Windows), which a copy put in its place does not
 * share: null when it cannot be read. A volume mounted again keeps it, where its device number may change.
 */
async function folderIdentity(dir: string): Promise<string | null> {
  try {
    // Unsigned: Windows reports a high file index as a negative number.
    return BigInt.asUintN(64, (await fs.stat(dir, { bigint: true })).ino).toString();
  } catch {
    return null;
  }
}

/** What a binding records of the working copy in `copy`. */
async function workingCopyOf(copy: WorkingCopy): Promise<MailboxRecord['workingCopy']> {
  const dir = canonicalDir(copy.dir);
  const folder = await folderIdentity(dir);
  if (!folder) throw new EditorialKeyError('This project’s folder could not be read.');
  return { projectId: copy.projectId, dir, folder };
}

/** Each key file's writes, one after another, however many stores are open on it: two changes never lose one. */
const queues = new Map<string, Promise<unknown>>();

export function createEditorialKeyStore(file: () => string): EditorialKeyStore {
  /**
   * The file as stored. Only a file that is not there is an empty store: one that cannot be read, or is damaged, stops
   * the read, so the next change never writes over every other mailbox's keys.
   */
  const read = async (path = file()): Promise<EditorialKeysFile> => {
    const raw = await readCredentialFile(path).catch((e: unknown) =>
      Promise.reject(new EditorialKeyError(unreadableCredentials('Your contributor link keys', e)))
    );
    if (raw === null) return { mailboxes: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const checked = FILE_SCHEMA.safeParse(parsed);
    if (!checked.success)
      throw new EditorialKeyError(
        `Your contributor link keys are damaged, so they were left as they are. Remove ${EDITORIAL_KEYS_FILE} from the app’s data folder to start again.`
      );
    return checked.data;
  };
  const settled = () => (queues.get(file()) ?? Promise.resolve()).then(() => undefined);
  const change = <T>(f: (all: EditorialKeysFile) => Promise<T>): Promise<T> => {
    const path = file();
    const write = (queues.get(path) ?? Promise.resolve()).then(async () => {
      const all = await read(path);
      const result = await f(all);
      // Never a file the next read would call damaged: that would shut every mailbox out, not just this one.
      if (!FILE_SCHEMA.safeParse(all).success) throw new EditorialKeyError('That change cannot be kept.');
      await writeCredentialFile(path, JSON.stringify(all));
      return result;
    });
    const tail = write.then(
      () => undefined,
      () => undefined
    );
    queues.set(path, tail);
    void tail.then(() => {
      if (queues.get(path) === tail) queues.delete(path);
    });
    return write;
  };

  const recordFor = (all: EditorialKeysFile, projectId: string) => all.mailboxes.find((m) => m.workingCopy.projectId === projectId) ?? null;
  const statusOf = async (m: MailboxRecord | null, copy: WorkingCopy): Promise<EditorialBinding> => {
    if (!m) return { state: 'unenrolled' };
    const bound = m.workingCopy;
    const not = (state: 'moved' | 'copied'): EditorialBinding => ({ state, mailboxId: m.mailboxId, boundDir: bound.dir });
    // The folder at the bound place is the very one bound, not another put there since: a copy moved in, or an older
    // backup restored, which lacks what the bound one took in. Unreadable is taken for the same.
    const id = await folderIdentity(bound.dir);
    const replaced = id !== null && id !== bound.folder;
    const here = canonicalDir(copy.dir);
    // The bound place itself, or a link left there to where the folder went.
    if (here === bound.dir || here === canonicalDir(bound.dir))
      return replaced ? not('moved') : id ? { state: 'bound', mailboxId: m.mailboxId } : not('copied');
    const there = await holdsProject(bound.dir, bound.projectId);
    return not(there === 'no' || (there === 'yes' && replaced) ? 'moved' : 'copied');
  };
  /** The project's record, when the project in `copy` is the bound working copy; refuses otherwise. */
  const boundRecord = async (all: EditorialKeysFile, copy: WorkingCopy): Promise<MailboxRecord> => {
    const m = recordFor(all, copy.projectId);
    const status = await statusOf(m, copy);
    if (!m || status.state === 'unenrolled') throw new EditorialKeyError('This project has no contributor mailbox.');
    if (status.state !== 'bound')
      throw new EditorialKeyError(
        status.state === 'moved'
          ? 'This project’s contributor mailbox is kept for the folder it was in before. Receive contributions here first.'
          : 'This folder is a copy of the project. Its contributor mailbox stays with the original.'
      );
    return m;
  };

  return {
    async binding(copy) {
      await settled();
      return statusOf(recordFor(await read(), copy.projectId), copy);
    },
    async enroll(copy, mailbox) {
      const record = MAILBOX_SCHEMA.safeParse({
        mailboxId: mailbox.mailboxId,
        relay: mailbox.relay,
        provisioned: false,
        owner: mailbox.owner,
        workingCopy: await workingCopyOf(copy),
        grants: []
      });
      // Checked before anything is read or written, so a refused mailbox leaves the file as it was.
      if (!record.success) throw new EditorialKeyError('That is not a contributor mailbox the app can keep.');
      return change(async (all) => {
        // The keys must open before they are kept: a mailbox whose owner cannot read it is no use to anyone.
        await openOwnerKeys(record.data.owner);
        if (recordFor(all, copy.projectId)) throw new EditorialKeyError('This project has a contributor mailbox already.');
        if (all.mailboxes.some((m) => m.mailboxId === record.data.mailboxId))
          throw new EditorialKeyError('That mailbox is kept for another project.');
        if (all.mailboxes.length >= MAX_MAILBOXES) throw new EditorialKeyError('No more contributor mailboxes can be kept.');
        all.mailboxes.push(record.data);
      });
    },
    rebind(copy) {
      return change(async (all) => {
        const m = recordFor(all, copy.projectId);
        const status = await statusOf(m, copy);
        if (!m || status.state !== 'moved')
          throw new EditorialKeyError(
            status.state === 'copied'
              ? 'This folder is a copy of the project. Its contributor mailbox stays with the original.'
              : status.state === 'bound'
                ? 'This project receives its contributions here already.'
                : 'This project has no contributor mailbox.'
          );
        m.workingCopy = await workingCopyOf(copy);
      });
    },
    putGrant(copy, grant, check, spent) {
      const { retired: _ignored, ...given } = grant;
      const checked = GRANT_SCHEMA.safeParse(given);
      if (!checked.success) return Promise.reject(new EditorialKeyError('That is not a grant the app can keep.'));
      return change(async (all) => {
        const m = await boundRecord(all, copy);
        if (checked.data.registration.header.mailboxId !== m.mailboxId)
          throw new EditorialKeyError('That grant belongs to another mailbox.');
        const id = grantIdOf(checked.data);
        const at = m.grants.findIndex((g) => grantIdOf(g) === id);
        const room = at >= 0 || m.grants.length < MAX_GRANTS ? -1 : spent ? m.grants.findIndex(spent) : -1;
        if (at < 0 && m.grants.length >= MAX_GRANTS && room < 0)
          throw new EditorialKeyError(`This project has as many working links as it can keep (${MAX_GRANTS}). Revoke one to make room.`);
        const retired = at < 0 ? undefined : retiredAfter(m.grants[at], checked.data, Date.now());
        // Asked in turn with every other change, once the store could take it: what it replaces, as it is now.
        check?.(at < 0 ? undefined : m.grants[at]);
        if (at < 0) {
          if (room >= 0) m.grants.splice(room, 1);
          m.grants.push(checked.data);
          return;
        }
        m.grants[at] = retired ? { ...checked.data, retired } : checked.data;
      });
    },
    markProvisioned(copy) {
      return change(async (all) => {
        (await boundRecord(all, copy)).provisioned = true;
      });
    },
    attestPublished(copy, slot, attest) {
      const checked = PUBLISHED_SCHEMA.safeParse(attest);
      if (!checked.success) return Promise.reject(new EditorialKeyError('That is not a publish the app can keep.'));
      return change(async (all) => {
        const m = recordFor(all, copy.projectId);
        if (!m || !intakeOpen(await statusOf(m, copy))) return;
        m.published = { ...m.published, [slot]: checked.data };
      });
    },
    updateGrant(copy, grantId, generation, edit) {
      return change(async (all) => {
        const m = await boundRecord(all, copy);
        const at = m.grants.findIndex((g) => grantIdOf(g) === grantId);
        const kept = at < 0 ? null : m.grants[at];
        if (!kept || kept.registration.header.grant.generation !== generation)
          throw new EditorialKeyError('That grant has been reissued or removed since.');
        const draft = structuredClone(kept);
        edit(draft);
        const checked = GRANT_SCHEMA.safeParse(draft);
        if (!checked.success || grantIdOf(checked.data) !== grantId || checked.data.registration.header.grant.generation !== generation)
          throw new EditorialKeyError('That is not a grant the app can keep.');
        // What was signed and issued never changes, nor which generations it replaced: only what the owner and the sync
        // learn of it afterwards.
        const issued = (g: StoredGrant) =>
          JSON.stringify([g.registration, g.briefs, (g.retired ?? []).map((r) => [r.registration, r.briefs, r.retiredAt])]);
        if (issued(checked.data) !== issued(kept))
          throw new EditorialKeyError('A grant’s registration and briefs are kept as they were issued.');
        m.grants[at] = checked.data;
        return checked.data;
      });
    },
    async authority(copy) {
      await settled();
      const all = await read();
      const m = recordFor(all, copy.projectId);
      if (!m || !intakeOpen(await statusOf(m, copy))) return null;
      return {
        mailboxId: m.mailboxId,
        relay: m.relay,
        provisioned: m.provisioned,
        published: m.published ?? {},
        owner: await openOwnerKeys(m.owner),
        grants: m.grants
      };
    },
    forget(copy) {
      return change(async (all) => {
        const m = await boundRecord(all, copy);
        all.mailboxes = all.mailboxes.filter((x) => x !== m);
      });
    }
  };
}
