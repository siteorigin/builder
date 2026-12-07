/**
 * The private half of contributor share links (#4329, #4341): each mailbox's relay, owner keys and grants (with their
 * briefs and the owner's trust in them), kept in userData/editorial-keys.json (0600, never a project), and bound to the one folder whose project may
 * consume the mailbox. A copy of that folder reads what it carries and takes nothing; a moved project takes its binding
 * along only when the author says so.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createEditorialKeyStore,
  EDITORIAL_KEYS_FILE,
  EditorialKeyError,
  effectiveExpiry,
  newOwnerKeys,
  NO_TRUST,
  type OwnerKeys,
  type StoredGrant
} from '../../src/main/editorial/keys';
import { isCredentialFile, isPrivateFileName } from '../../src/main/project/private-files';
import { createInvitation } from '../../src/shared/editorial/bootstrap';
import { CLAIMED_GRANT_MS, MAILBOX_CHALLENGE_MS } from '../../src/shared/editorial/mailbox';
import { fromBase64Url, newId, utf8 } from '../../src/shared/editorial/bytes';
import { openBase, sealBase } from '../../src/shared/editorial/hpke';
import { signBytes, verifySignature } from '../../src/shared/editorial/signatures';
import { canonicalDir } from '../../src/runtime/policy';
import { makeWorld } from './editorial-fixtures';

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-editorial-keys-'));
  file = join(root, 'userData', EDITORIAL_KEYS_FILE);
  mkdirSync(join(root, 'userData'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const store = () => createEditorialKeyStore(() => file);
/** A project folder holding the project `projectId`, as its manifest names it. */
function project(name: string, projectId = 'p_site'): { projectId: string; dir: string } {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ projectId, name: 'Cafe' }));
  return { projectId, dir };
}
const RELAY = 'https://siteorigin.link';
const DAY = 24 * 60 * 60_000;
const mailbox = (owner: OwnerKeys, mailboxId = newId()) => ({ mailboxId, relay: RELAY, owner });

describe('keeping a mailbox', () => {
  it('keeps the owner’s keys and the relay in a file of the user’s own, and opens them ready to use', async () => {
    const site = project('site');
    const owner = await newOwnerKeys();
    const box = mailbox(owner);
    expect(await store().binding(site)).toEqual({ state: 'unenrolled' });
    await store().enroll(site, box);

    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const kept = readFileSync(file, 'utf8');
    for (const secret of [owner.encryption.privateKey, owner.signing.privateKey]) expect(kept).toContain(secret);
    // Nothing of it is in the project.
    expect(readFileSync(join(site.dir, 'siteorigin.project.json'), 'utf8')).not.toContain(box.mailboxId);
    expect(existsSync(join(site.dir, '.siteorigin'))).toBe(false);

    expect(await store().binding(site)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
    const authority = (await store().authority(site))!;
    // Kept before the relay is asked for it, so a lost answer is asked again with the same keys.
    expect(authority).toMatchObject({ mailboxId: box.mailboxId, relay: RELAY, provisioned: false, grants: [] });
    await store().markProvisioned(site);
    expect((await store().authority(site))?.provisioned).toBe(true);
    // The keys work: a key sealed to the owner's public key opens with the kept private one, and its signature verifies.
    const sealed = await sealBase(fromBase64Url(owner.encryption.publicKey)!, utf8('info'), utf8('aad'), utf8('content key'));
    expect(await openBase(sealed.enc, authority.owner.encryption, utf8('info'), utf8('aad'), sealed.ciphertext)).toEqual(
      utf8('content key')
    );
    expect(authority.owner.encryptionKeyId).toBe(owner.encryption.keyId);
    const signature = await signBytes(authority.owner.signing.privateKey, utf8('decision'));
    expect(await verifySignature(owner.signing.publicKey, utf8('decision'), signature)).toBe(true);
    // Opened for use alone: never exported again.
    await expect(crypto.subtle.exportKey('pkcs8', authority.owner.signing.privateKey)).rejects.toThrow();
  });

  it('binds by the folder’s real path, whatever spelling it was opened by', async () => {
    const site = project('site');
    const owner = await newOwnerKeys();
    const box = mailbox(owner);
    await store().enroll({ ...site, dir: join(root, 'site', '..', 'site') }, box);
    expect(JSON.parse(readFileSync(file, 'utf8')).mailboxes[0].workingCopy.dir).toBe(canonicalDir(site.dir));
    expect(await store().binding(site)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
  });

  it('refuses a second mailbox for a project, one mailbox for two projects, and keys that do not belong together', async () => {
    const site = project('site');
    const owner = await newOwnerKeys();
    const box = mailbox(owner);
    await store().enroll(site, box);
    await expect(store().enroll(site, mailbox(owner))).rejects.toThrow(/has a contributor mailbox already/);
    const other = project('other', 'p_other');
    await expect(store().enroll(other, { ...box })).rejects.toThrow(/kept for another project/);
    const mismatched = { ...(await newOwnerKeys()), signing: owner.signing };
    mismatched.encryption = { ...mismatched.encryption, publicKey: owner.encryption.publicKey };
    await expect(store().enroll(other, mailbox(mismatched))).rejects.toBeInstanceOf(EditorialKeyError);
    await expect(store().enroll(other, { ...mailbox(owner), relay: 'ftp://relay.example' })).rejects.toThrow(/not a contributor mailbox/);
    expect(JSON.parse(readFileSync(file, 'utf8')).mailboxes).toHaveLength(1);
  });

  it('never writes over a file it cannot read', async () => {
    writeFileSync(file, '{"mailboxes": "damaged"');
    const site = project('site');
    await expect(store().binding(site)).rejects.toThrow(/damaged, so they were left as they are/);
    await expect(store().enroll(site, mailbox(await newOwnerKeys()))).rejects.toThrow(/damaged/);
    expect(readFileSync(file, 'utf8')).toBe('{"mailboxes": "damaged"');
  });

  it('is one of the app’s credential files, which never leave a project under any copy’s name', () => {
    for (const name of [
      'editorial-keys.json',
      'Editorial-Keys.JSON',
      'editorial-keys (1).json',
      'editorial-keys (Someone’s conflicted copy 2026-12-07).json',
      'Copy of editorial-keys.json',
      '.editorial-keys.json.swp',
      'editorial-keys.json~'
    ]) {
      expect(isCredentialFile(name), name).toBe(true);
      expect(isPrivateFileName(name), name).toBe(true);
    }
    expect(isCredentialFile('editorial-keys-guide.json')).toBe(false);
  });
});

describe('a copied or moved project folder', () => {
  it('pauses a copy, which reads what it carries but never takes the mailbox, nor its binding', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    const copy = project('site copy');
    expect(await store().binding(copy)).toEqual({ state: 'copied', mailboxId: box.mailboxId, boundDir: canonicalDir(site.dir) });
    expect(await store().authority(copy)).toBeNull();
    await expect(store().rebind(copy)).rejects.toThrow(/copy of the project/);
    await expect(store().forget(copy)).rejects.toThrow(/copy of the project/);
    // The original is still the one.
    expect(await store().binding(site)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
    // Another project entirely knows nothing of it.
    expect(await store().binding(project('else', 'p_else'))).toEqual({ state: 'unenrolled' });
  });

  it('takes a copy whose original cannot be read for a copy too', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    // The manifest at the bound folder cannot be read as one.
    rmSync(join(site.dir, 'siteorigin.project.json'));
    mkdirSync(join(site.dir, 'siteorigin.project.json'));
    const copy = project('site copy');
    expect((await store().binding(copy)).state).toBe('copied');
    rmSync(join(site.dir, 'siteorigin.project.json'), { recursive: true });
    writeFileSync(join(site.dir, 'siteorigin.project.json'), '{"projectId":');
    expect((await store().binding(copy)).state).toBe('copied');
  });

  it('lets a moved project take its binding along when the author says so, and then the old place is a copy', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    const moved = { ...site, dir: join(root, 'moved') };
    const boundDir = canonicalDir(site.dir);
    renameSync(site.dir, moved.dir);
    expect(await store().binding(moved)).toEqual({ state: 'moved', mailboxId: box.mailboxId, boundDir });
    // Nothing until the author says so.
    expect(await store().authority(moved)).toBeNull();
    await expect(store().putGrant(moved, {} as StoredGrant)).rejects.toBeInstanceOf(EditorialKeyError);
    await store().rebind(moved);
    expect(await store().binding(moved)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
    expect((await store().authority(moved))?.mailboxId).toBe(box.mailboxId);
    await expect(store().rebind(moved)).rejects.toThrow(/receives its contributions here already/);
    // A copy put back where it was is a copy of the moved one now.
    const back = project('site');
    expect((await store().binding(back)).state).toBe('copied');
  });

  it('takes a backup restored where the bound folder was for a copy put in its place, never the bound one', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    const boundDir = canonicalDir(site.dir);
    cpSync(site.dir, join(root, 'backup'), { recursive: true });
    // The bound folder moved away, and the older backup put back in its place.
    const moved = { ...site, dir: join(root, 'moved') };
    renameSync(site.dir, moved.dir);
    cpSync(join(root, 'backup'), site.dir, { recursive: true });
    expect(await store().binding(site)).toEqual({ state: 'moved', mailboxId: box.mailboxId, boundDir });
    expect(await store().authority(site)).toBeNull();
    // The folder that was bound may take its binding back; then the backup is a copy of it.
    expect(await store().binding(moved)).toEqual({ state: 'moved', mailboxId: box.mailboxId, boundDir });
    await store().rebind(moved);
    expect((await store().binding(moved)).state).toBe('bound');
    expect((await store().binding(site)).state).toBe('copied');
    await expect(store().rebind(site)).rejects.toThrow(/copy of the project/);
  });

  it.skipIf(process.platform === 'win32')('keeps the binding of a folder moved with a link left where it was', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    const moved = { ...site, dir: join(root, 'moved') };
    renameSync(site.dir, moved.dir);
    symlinkSync(moved.dir, site.dir, 'dir');
    expect(await store().binding(moved)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
    expect(await store().binding(site)).toEqual({ state: 'bound', mailboxId: box.mailboxId });
    // A copy the link is pointed at instead is not the bound folder.
    cpSync(moved.dir, join(root, 'copy'), { recursive: true });
    rmSync(site.dir);
    symlinkSync(join(root, 'copy'), site.dir, 'dir');
    expect((await store().binding({ ...site, dir: join(root, 'copy') })).state).toBe('moved');
  });

  it('counts the bound folder holding another project as moved', async () => {
    const site = project('site');
    const box = mailbox(await newOwnerKeys());
    await store().enroll(site, box);
    renameSync(site.dir, join(root, 'moved'));
    project('site', 'p_something_else');
    expect((await store().binding({ ...site, dir: join(root, 'moved') })).state).toBe('moved');
  });
});

describe('grants', () => {
  it('keeps each grant once, by its ID, from the bound working copy alone', async () => {
    const world = await makeWorld();
    const site = project('site');
    const owner = await newOwnerKeys();
    await store().enroll(site, mailbox(owner, world.mailboxId));
    // The fixtures' invitations name the fixtures' owner key: registrations signed by it, kept as the owner keeps them.
    const writer = (await createInvitation(world.writer.invitation, world.owner.signing)).registration;
    const editor = (await createInvitation(world.editor.invitation, world.owner.signing)).registration;
    const grant = (registration: typeof writer, deviceKey: string | null = null): StoredGrant => ({
      registration,
      briefs: registration.header.grant.assignments.length ? [world.brief] : [],
      deviceKey,
      claimedBefore: deviceKey ? Date.now() : null,
      revoked: false,
      policy: NO_TRUST
    });

    // Two changes at once both land, from two stores open on the file as well as one: one is made after the other.
    await Promise.all([store().putGrant(site, grant(writer)), store().putGrant(site, grant(editor))]);
    expect((await store().authority(site))!.grants.map((g) => g.registration.header.grant.grantId).sort()).toEqual(
      [world.writer.scope.grantId, world.editor.scope.grantId].sort()
    );
    // Claimed by a device, then revoked: the same grant, changed in place.
    await store().putGrant(site, grant(writer, world.writer.device.publicKey));
    await store().putGrant(site, { ...grant(writer, world.writer.device.publicKey), revoked: true });
    const kept = (await store().authority(site))!.grants;
    expect(kept).toHaveLength(2);
    expect(kept.find((g) => g.registration.header.grant.grantId === world.writer.scope.grantId)).toMatchObject({
      deviceKey: world.writer.device.publicKey,
      revoked: true
    });
    // A revocation is never undone by another change made at the same moment.
    await Promise.all([
      store().putGrant(site, { ...grant(writer, world.writer.device.publicKey), revoked: true }),
      store().putGrant(site, grant(editor, world.editor.device.publicKey))
    ]);
    const after = (await store().authority(site))!.grants;
    expect(after.find((g) => g.registration.header.grant.grantId === world.writer.scope.grantId)?.revoked).toBe(true);
    expect(after.find((g) => g.registration.header.grant.grantId === world.editor.scope.grantId)?.deviceKey).toBe(
      world.editor.device.publicKey
    );

    // A check asked in turn sees the grant as it is then, after every change queued before it; one that refuses keeps
    // nothing, and two that would replace the same record see each other.
    const seen: (boolean | undefined)[] = [];
    const replaced = store().putGrant(site, { ...grant(writer, world.writer.device.publicKey), revoked: false }, (was) => {
      seen.push(was?.revoked);
      throw new Error('Not this one.');
    });
    await expect(replaced).rejects.toThrow('Not this one.');
    expect(seen).toEqual([true]);
    expect(
      (await store().authority(site))!.grants.find((g) => g.registration.header.grant.grantId === world.writer.scope.grantId)?.revoked
    ).toBe(true);
    const firstOnly = (was: StoredGrant | undefined) => {
      if (was && !was.revoked) throw new Error('Issued already.');
    };
    const both = await Promise.allSettled([
      store().putGrant(site, { ...grant(writer), name: 'First' }, firstOnly),
      store().putGrant(site, { ...grant(writer), name: 'Second' }, firstOnly)
    ]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(
      (await store().authority(site))!.grants.find((g) => g.registration.header.grant.grantId === world.writer.scope.grantId)?.name
    ).toBe('First');

    // Never one of another mailbox's, nor one that is not a grant, nor from a copy.
    const elsewhere = { ...writer, header: { ...writer.header, mailboxId: newId() } };
    await expect(store().putGrant(site, grant(elsewhere))).rejects.toThrow(/another mailbox/);
    await expect(store().putGrant(site, { ...grant(writer), deviceKey: 'nope' })).rejects.toThrow(/not a grant/);
    await expect(store().putGrant(project('copy'), grant(writer))).rejects.toThrow(/copy of the project/);
    // Each grant's briefs are those of its assignments, in their order.
    await expect(store().putGrant(site, { ...grant(writer), briefs: [] })).rejects.toThrow(/not a grant/);
  });

  it('keeps the owner’s trust in a grant apart from what was signed and issued, and never for a Contributor', async () => {
    const contributor = await makeWorld();
    const kept = project('kept', 'p_kept');
    await store().enroll(kept, mailbox(await newOwnerKeys(), contributor.mailboxId));
    const theirs = (await createInvitation(contributor.writer.invitation, contributor.owner.signing)).registration;
    await store().putGrant(kept, {
      registration: theirs,
      briefs: [contributor.brief],
      deviceKey: null,
      claimedBefore: null,
      revoked: false,
      policy: NO_TRUST
    });
    await expect(
      store().updateGrant(kept, theirs.header.grant.grantId, 1, (g) => void (g.policy = { autoAccept: true, autoDeploy: null }))
    ).rejects.toThrow(/not a grant/);

    const world = await makeWorld({ writerRole: 'author' });
    const site = project('site');
    await store().enroll(site, mailbox(await newOwnerKeys(), world.mailboxId));
    const writer = (await createInvitation(world.writer.invitation, world.owner.signing)).registration;
    const { grantId, generation } = writer.header.grant;
    const stored: StoredGrant = {
      registration: writer,
      briefs: [world.brief],
      deviceKey: null,
      claimedBefore: null,
      revoked: false,
      policy: NO_TRUST
    };
    await store().putGrant(site, stored);
    const trusted = { autoAccept: true, autoDeploy: { bindingId: 'b_main' } };
    expect((await store().updateGrant(site, grantId, generation, (g) => void (g.policy = trusted))).policy).toEqual(trusted);
    // Deploying unattended needs accepting unattended.
    await expect(
      store().updateGrant(site, grantId, generation, (g) => void (g.policy = { autoAccept: false, autoDeploy: { bindingId: 'b_main' } }))
    ).rejects.toThrow(/not a grant/);
    // What was issued is never changed by it, and a reissued grant's old generation is refused.
    await expect(store().updateGrant(site, grantId, generation, (g) => void (g.briefs = []))).rejects.toThrow(/not a grant/);
    await expect(
      store().updateGrant(
        site,
        grantId,
        generation,
        (g) => void (g.registration = { ...g.registration, inviteDigest: g.registration.header.lookupId })
      )
    ).rejects.toThrow(/as they were issued/);
    await expect(store().updateGrant(site, grantId, generation + 1, () => undefined)).rejects.toThrow(/reissued or removed/);
    await expect(store().updateGrant(site, newId(), 1, () => undefined)).rejects.toThrow(/reissued or removed/);
  });

  it('holds a claimed grant to 30 days from its claim, taken as early as it could have been made', () => {
    const grant = { registration: { header: { grant: { expiresAt: 10 * DAY } } }, claimedBefore: null } as unknown as StoredGrant;
    expect(effectiveExpiry(grant)).toBe(10 * DAY);
    expect(effectiveExpiry({ ...grant, claimedBefore: 1000 * DAY })).toBe(10 * DAY);
    // Claimed under a challenge that lapsed at day 1: no later than 30 days from two minutes before it.
    const claimed = { ...grant, registration: { header: { grant: { expiresAt: 400 * DAY } } } } as unknown as StoredGrant;
    expect(effectiveExpiry({ ...claimed, claimedBefore: DAY })).toBe(DAY - MAILBOX_CHALLENGE_MS + CLAIMED_GRANT_MS);
  });

  it('forgets the grants the owner picks to make room, oldest first and no more than asked, from the bound copy alone', async () => {
    const world = await makeWorld();
    const site = project('site');
    await store().enroll(site, mailbox(await newOwnerKeys(), world.mailboxId));
    const writer = (await createInvitation(world.writer.invitation, world.owner.signing)).registration;
    const editor = (await createInvitation(world.editor.invitation, world.owner.signing)).registration;
    const grant = (registration: typeof writer, revoked: boolean): StoredGrant => ({
      registration,
      briefs: registration.header.grant.assignments.length ? [world.brief] : [],
      deviceKey: null,
      claimedBefore: null,
      revoked,
      policy: NO_TRUST
    });
    await store().putGrant(site, grant(writer, true));
    await store().putGrant(site, grant(editor, true));
    const ids = async () => (await store().authority(site))!.grants.map((g) => g.registration.header.grant.grantId);
    // Only those picked, at most as many as asked, the oldest kept first.
    expect(await store().forgetGrants(site, (g) => g.revoked, 1)).toBe(1);
    expect(await ids()).toEqual([world.editor.scope.grantId]);
    expect(await store().forgetGrants(site, () => false, 5)).toBe(0);
    expect(await ids()).toEqual([world.editor.scope.grantId]);
    // A copy of the folder takes nothing away.
    const copy = { ...site, dir: join(root, 'copy') };
    cpSync(site.dir, copy.dir, { recursive: true });
    await expect(store().forgetGrants(copy, () => true, 5)).rejects.toThrow();
    expect(await ids()).toEqual([world.editor.scope.grantId]);
  });

  it('forgets a mailbox and everything kept for it', async () => {
    const site = project('site');
    await store().enroll(site, mailbox(await newOwnerKeys()));
    await store().forget(site);
    expect(await store().binding(site)).toEqual({ state: 'unenrolled' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mailboxes: [] });
  });
});
