/**
 * The private half of contributor share links (#4322, #4329): for each editorial mailbox the owner has, its relay, the
 * credential that administers it, the owner's X25519 and P-256 keys that open and sign its messages, the grants it has
 * issued, and the one working copy of the project allowed to consume it. A file of the user's own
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
import { digest64, fromBase64Url, toBase64Url } from '@shared/editorial/bytes';
import { newRecipientKey } from '@shared/editorial/envelope';
import { importHpkePrivateKey, type HpkeKeyPair } from '@shared/editorial/hpke';
import { MAX_GRANTS } from '@shared/editorial/limits';
import { generateSigningKeyPair, type SigningKeyPair } from '@shared/editorial/signatures';
import { DIGEST_SCHEMA, GRANT_REGISTRATION_SCHEMA, ID_SCHEMA, KEY32_SCHEMA, P256_KEY_SCHEMA } from '@shared/editorial/wire';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const EDITORIAL_KEYS_FILE = 'editorial-keys.json';

/** The longest mailbox administration credential kept, in characters: the relay's own token, opaque here. */
const ADMIN_MAX = 4096;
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

const GRANT_SCHEMA = z.strictObject({
  /** The owner's signed word for the grant: its scope (ID, generation, role, expiry, assignments) and its key. */
  registration: GRANT_REGISTRATION_SCHEMA,
  /** The P-256 key of the device that claimed it, once one has. */
  deviceKey: P256_KEY_SCHEMA.nullable(),
  revoked: z.boolean()
});
/** One grant the mailbox issued, as the owner keeps it. */
export type StoredGrant = z.infer<typeof GRANT_SCHEMA>;
const grantIdOf = (g: StoredGrant) => g.registration.header.grant.grantId;

const relaySchema = z.string().refine((s) => {
  const c = checkRelayUrl(s);
  return c.ok && c.url === s;
}, 'Not a relay address.');

const MAILBOX_SCHEMA = z
  .strictObject({
    mailboxId: ID_SCHEMA,
    relay: relaySchema,
    /** What administers the mailbox on the relay: registers and revokes grants, and takes and acknowledges submissions. */
    admin: z
      .string()
      .min(1)
      .max(ADMIN_MAX)
      .refine((s) => !/[\s\u0000-\u001f\u007f]/.test(s), 'Not a credential.'),
    owner: OWNER_KEYS_SCHEMA,
    /** The one working copy that consumes the mailbox: the project, and its folder's real path. */
    workingCopy: z.strictObject({
      projectId: z.string().min(1).max(200),
      dir: z.string().min(1).max(4096),
      folder: z.string().regex(/^[0-9]{1,40}$/)
    }),
    grants: z.array(GRANT_SCHEMA).max(MAX_GRANTS)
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

/** A mailbox newly provisioned on the relay, to be kept for a project. */
export interface NewMailbox {
  mailboxId: string;
  relay: string;
  admin: string;
  owner: OwnerKeys;
}

/** What the bound working copy acts on its mailbox with: its keys ready for Web Crypto. Never leaves the main process. */
export interface EditorialAuthority {
  mailboxId: string;
  relay: string;
  admin: string;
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
  /** Keep `grant` for the project's mailbox, in place of any kept under its ID. Only from the bound working copy. */
  putGrant(copy: WorkingCopy, grant: StoredGrant): Promise<void>;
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
        admin: mailbox.admin,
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
    putGrant(copy, grant) {
      const checked = GRANT_SCHEMA.safeParse(grant);
      if (!checked.success) return Promise.reject(new EditorialKeyError('That is not a grant the app can keep.'));
      return change(async (all) => {
        const m = await boundRecord(all, copy);
        if (checked.data.registration.header.mailboxId !== m.mailboxId)
          throw new EditorialKeyError('That grant belongs to another mailbox.');
        const id = grantIdOf(checked.data);
        const at = m.grants.findIndex((g) => grantIdOf(g) === id);
        if (at < 0 && m.grants.length >= MAX_GRANTS) throw new EditorialKeyError('This mailbox has as many grants as it can hold.');
        if (at < 0) m.grants.push(checked.data);
        else m.grants[at] = checked.data;
      });
    },
    async authority(copy) {
      await settled();
      const all = await read();
      const m = recordFor(all, copy.projectId);
      if (!m || !intakeOpen(await statusOf(m, copy))) return null;
      return { mailboxId: m.mailboxId, relay: m.relay, admin: m.admin, owner: await openOwnerKeys(m.owner), grants: m.grants };
    },
    forget(copy) {
      return change(async (all) => {
        const m = await boundRecord(all, copy);
        all.mailboxes = all.mailboxes.filter((x) => x !== m);
      });
    }
  };
}
