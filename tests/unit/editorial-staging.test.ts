/**
 * Contributors' submissions staged in the project (#4329): each picture cleaned and kept by its content, then the
 * proposal, then the receipt that lets the delivery be acknowledged, all as write-once files under
 * `.siteorigin/editorial/` that a cloud drive can sync, never in `siteorigin/`, `static/` or the library. Only the
 * working copy bound to the mailbox takes anything in; a copy reads what it carries.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stageSubmission, type IncomingSubmission, type IntakeDeps } from '../../src/main/editorial/intake';
import { createEditorialKeyStore, newOwnerKeys } from '../../src/main/editorial/keys';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { createEditorialStaging, EDITORIAL_DIR } from '../../src/main/editorial/staging';
import { newId, randomBytes, toBase64Url } from '../../src/shared/editorial/bytes';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import { photoMetadata } from '../../src/main/project/photo-metadata';
import { entryBody, makeWorld, NOW, type World } from './editorial-fixtures';
import { cameraExif, exifSeg, SOI } from './fixtures/photos';

let root: string;
let world: World;
let site: { projectId: string; dir: string };
let deps: IntakeDeps;
let photo: Buffer;

/** Every file under `dir`, project-relative, with its bytes. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    if (!existsSync(at)) return;
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p).split('\\').join('/')] = readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}
const staged = (dir: string) => Object.keys(files(join(dir, EDITORIAL_DIR))).sort();

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-editorial-staging-'));
  world = await makeWorld();
  site = { projectId: 'p_site', dir: join(root, 'site') };
  mkdirSync(join(site.dir, 'siteorigin', 'pages'), { recursive: true });
  mkdirSync(join(site.dir, 'static', 'assets'), { recursive: true });
  writeFileSync(join(site.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: site.projectId }));
  writeFileSync(join(site.dir, 'siteorigin', 'assets.json'), '{"assets":[]}');
  writeFileSync(join(site.dir, 'siteorigin', 'pages', 'home.json'), '{}');
  const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
  mkdirSync(join(root, 'userData'));
  await keys.enroll(site, {
    mailboxId: world.mailboxId,
    relay: 'https://siteorigin.link',
    owner: await newOwnerKeys()
  });
  deps = { keys, spoolRoot: join(root, 'userData', 'editorial-spool'), sanitize: sanitizeContributorPicture };
  const plain = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#c08040' } })
    .jpeg()
    .toBuffer();
  // A phone's photo: where it was taken and the camera that took it.
  photo = Buffer.concat([SOI, exifSeg(cameraExif(true, 1)), plain.subarray(2)]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function* pieces(bytes: Uint8Array, size = 1000) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

/** A verified, opened submission answering the world's brief, with `pictures` attached. */
async function submission(
  pictures: Array<{ bytes: Buffer; kind?: 'jpeg' | 'png' | 'webp'; declared?: number }> = [{ bytes: photo }],
  over: { submissionId?: string; payloadDigest?: string } = {}
): Promise<IncomingSubmission> {
  const attached = pictures.map((p) => ({ attachmentId: newId(), kind: p.kind ?? ('jpeg' as const), bytes: p.declared ?? p.bytes.length }));
  const body = entryBody(world, attached);
  return {
    context: {
      v: 1,
      kind: 'submission',
      mailboxId: world.mailboxId,
      grantId: world.writer.scope.grantId,
      generation: 1,
      deviceKeyId: await signingKeyId(world.writer.device.publicKey),
      submissionId: over.submissionId ?? newId(),
      assignmentId: world.brief.assignmentId,
      baseDigest: world.brief.baseDigest,
      createdAt: NOW
    },
    payloadDigest: over.payloadDigest ?? toBase64Url(randomBytes(32)),
    brief: world.brief,
    body,
    attachments: attached.map((a, i) => ({ attachmentId: a.attachmentId, chunks: pieces(pictures[i].bytes) }))
  };
}
const refOf = (s: IncomingSubmission) => ({
  mailboxId: s.context.mailboxId,
  submissionId: s.context.submissionId,
  payloadDigest: s.payloadDigest
});

describe('staging a submission', () => {
  it('keeps the cleaned picture, then the proposal, then the receipt, and nothing in the website', async () => {
    const before = files(site.dir);
    const s = await submission();
    expect(await stageSubmission(deps, site, s)).toMatchObject({
      status: 'stored',
      receipt: refOf(s),
      proposal: { payloadDigest: s.payloadDigest }
    });

    // The website, the library and the public files are as they were.
    const after = files(site.dir);
    for (const p of Object.keys(after).filter((p) => !p.startsWith(`${EDITORIAL_DIR}/`))) expect(after[p], p).toBe(before[p]);
    expect(
      Object.keys(after)
        .filter((p) => !p.startsWith(`${EDITORIAL_DIR}/`))
        .sort()
    ).toEqual(Object.keys(before).sort());

    // One slot each, named by a hash, holding one file: no shared file anything else writes.
    const kept = staged(site.dir);
    expect(kept).toHaveLength(3);
    expect(kept[0]).toMatch(/^media\/[0-9a-f]{64}\/image$/);
    expect(kept[1]).toMatch(/^proposals\/[0-9a-f]{64}\/proposal\.json$/);
    expect(kept[2]).toMatch(/^receipts\/[0-9a-f]{64}\/receipt\.json$/);
    const picture = readFileSync(join(site.dir, EDITORIAL_DIR, kept[0]));
    expect(picture.toString('latin1')).not.toContain('Acme');
    expect(photoMetadata(picture)).toEqual({ location: false, device: false });

    const staging = createEditorialStaging(site.dir);
    expect(await staging.received(refOf(s))).toBe(true);
    const listed = await staging.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ received: true, proposal: { payloadDigest: s.payloadDigest, brief: world.brief, body: s.body } });
    expect(listed[0].proposal.context.baseDigest).toBe(world.brief.baseDigest);
    // What an accepted proposal promotes: the cleaned picture, checked against what was staged.
    const media = await staging.media(refOf(s), s.body.attachments[0].attachmentId);
    expect(media).toMatchObject({ mediaType: 'image/jpeg', width: 96, height: 64, name: 'photo-0.jpeg' });
    expect(media.data.equals(picture)).toBe(true);
    // Nothing of the delivery is left in the spool.
    expect(readdirSync(deps.spoolRoot)).toEqual([]);
  });

  it('acknowledges a delivery made again without staging anything twice, once it is the very one kept', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const once = files(join(site.dir, EDITORIAL_DIR));
    // Read again whole and made into the same proposal, pictures and all: acknowledged, nothing kept twice.
    const same = { ...s, attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(photo) })) };
    expect(await stageSubmission(deps, site, same)).toMatchObject({
      status: 'already',
      receipt: refOf(s),
      proposal: { payloadDigest: s.payloadDigest }
    });
    expect(files(join(site.dir, EDITORIAL_DIR))).toEqual(once);
    expect(readdirSync(deps.spoolRoot)).toEqual([]);
    // Under the same receipt, another picture of the very size the body declares: not what was kept, so not acknowledged.
    const plain = await sharp({ create: { width: 64, height: 96, channels: 3, background: '#4080c0' } })
      .jpeg()
      .toBuffer();
    const gap = photo.length - plain.length - 4;
    const comment = Buffer.concat([Buffer.from([0xff, 0xfe, (gap + 2) >> 8, (gap + 2) & 0xff]), Buffer.alloc(gap, 0x20)]);
    const otherPhoto = Buffer.concat([plain.subarray(0, 2), comment, plain.subarray(2)]);
    expect(otherPhoto.length).toBe(photo.length);
    const swapped = { ...s, attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(otherPhoto) })) };
    expect(await stageSubmission(deps, site, swapped)).toEqual({ status: 'conflict' });
    // Or another body.
    const reworded = {
      ...same,
      attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(photo) })),
      body: { ...s.body, note: 'Changed.' }
    };
    expect(await stageSubmission(deps, site, reworded as IncomingSubmission)).toEqual({ status: 'conflict' });
    // Neither left anything behind.
    expect(files(join(site.dir, EDITORIAL_DIR))).toEqual(once);
    // A picture that stops coming is tried again later, never acknowledged.
    const broken = {
      ...s,
      attachments: s.attachments.map((a) => ({
        ...a,
        // oxlint-disable-next-line eslint/require-yield -- a picture whose first read fails
        chunks: (async function* () {
          throw new Error('read');
        })()
      }))
    };
    await expect(stageSubmission(deps, site, broken)).rejects.toThrow('read');
    const staging = createEditorialStaging(site.dir);
    expect((await staging.proposal(s.context))?.body).toEqual(s.body);
  });

  it('picks up where a stop left off, before the proposal or before the receipt', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const whole = files(join(site.dir, EDITORIAL_DIR));
    const slots = staged(site.dir);
    for (const lost of ['receipts', 'proposals']) {
      // As the app stopping before it got that far: the slots after it are not there, and a stage folder is left.
      for (const p of slots.filter((p) => p >= lost)) rmSync(join(site.dir, EDITORIAL_DIR, p, '..'), { recursive: true });
      mkdirSync(join(site.dir, EDITORIAL_DIR, 'media', `.${'0'.repeat(64)}.abcdef012345.tmp`), { recursive: true });
      const staging = createEditorialStaging(site.dir);
      expect(await staging.received(refOf(s))).toBe(false);
      const again = { ...s, attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(photo) })) };
      expect(await stageSubmission(deps, site, again)).toMatchObject({
        status: 'stored',
        receipt: refOf(s),
        proposal: { payloadDigest: s.payloadDigest }
      });
      const now = files(join(site.dir, EDITORIAL_DIR));
      for (const p of Object.keys(whole)) expect(now[p], p).toBe(whole[p]);
      expect(await staging.received(refOf(s))).toBe(true);
    }
  });

  it('never counts a receipt whose proposal or pictures have not arrived, as a sync may bring them', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const synced = join(root, 'synced');
    mkdirSync(join(synced, EDITORIAL_DIR), { recursive: true });
    cpSync(join(site.dir, EDITORIAL_DIR, 'receipts'), join(synced, EDITORIAL_DIR, 'receipts'), { recursive: true });
    const there = createEditorialStaging(synced);
    expect(await there.received(refOf(s))).toBe(false);
    expect(await there.list()).toEqual([]);
    await expect(there.media(refOf(s), s.body.attachments[0].attachmentId)).rejects.toThrow(/not staged whole/);
    // The proposal without its picture is not whole either.
    cpSync(join(site.dir, EDITORIAL_DIR, 'proposals'), join(synced, EDITORIAL_DIR, 'proposals'), { recursive: true });
    expect(await there.received(refOf(s))).toBe(false);
    cpSync(join(site.dir, EDITORIAL_DIR, 'media'), join(synced, EDITORIAL_DIR, 'media'), { recursive: true });
    expect(await there.received(refOf(s))).toBe(true);
  });

  it('refuses another payload for a submission staged already, and keeps the first', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const first = files(join(site.dir, EDITORIAL_DIR));
    const other = await submission([{ bytes: photo }], { submissionId: s.context.submissionId });
    expect(await stageSubmission(deps, site, other)).toEqual({ status: 'conflict' });
    const staging = createEditorialStaging(site.dir);
    expect(await staging.received(refOf(other))).toBe(false);
    expect((await staging.proposal(s.context))?.payloadDigest).toBe(s.payloadDigest);
    // Its picture is the same one, so nothing else was added.
    expect(files(join(site.dir, EDITORIAL_DIR))).toEqual(first);
  });

  it('a picture changed on disk is never handed on, and the delivery no longer counts as staged', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const image = staged(site.dir).find((p) => p.startsWith('media/'))!;
    const at = join(site.dir, EDITORIAL_DIR, image);
    const bytes = readFileSync(at);
    bytes[bytes.length - 3] ^= 0xff;
    writeFileSync(at, bytes);
    const staging = createEditorialStaging(site.dir);
    expect(await staging.received(refOf(s))).toBe(false);
    await expect(staging.media(refOf(s), s.body.attachments[0].attachmentId)).rejects.toThrow();
    // Staging it again refuses to take the changed one for the picture.
    const again = { ...s, attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(photo) })) };
    await expect(stageSubmission(deps, site, again)).rejects.toThrow(/has changed since it was kept/);
  });
});

describe('what is refused', () => {
  it('refuses a picture that does not arrive whole, or is not one to stage, and stages nothing of it', async () => {
    const long = await submission([{ bytes: photo, declared: photo.length - 10 }]);
    expect(await stageSubmission(deps, site, long)).toEqual({ status: 'refused', reason: 'photo-0.jpeg did not arrive whole.' });
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();
    const spoofed = await submission([{ bytes: png, kind: 'jpeg' }]);
    expect(await stageSubmission(deps, site, spoofed)).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/^photo-0\.jpeg: The picture is not the kind of file it says it is\./)
    });
    expect(staged(site.dir).filter((p) => !p.startsWith('media/'))).toEqual([]);
    expect(readdirSync(deps.spoolRoot)).toEqual([]);
  });

  it('leaves a delivery whose picture stops coming to be tried again, never refused', async () => {
    const s = await submission();
    s.attachments[0].chunks = (async function* () {
      yield photo.subarray(0, 100);
      throw new Error('The connection was lost.');
    })();
    await expect(stageSubmission(deps, site, s)).rejects.toThrow('The connection was lost.');
    expect(staged(site.dir)).toEqual([]);
    expect(readdirSync(deps.spoolRoot)).toEqual([]);
    // Delivered again, whole, it is taken in.
    const again = { ...s, attachments: s.attachments.map((a) => ({ ...a, chunks: pieces(photo) })) };
    expect(await stageSubmission(deps, site, again)).toMatchObject({
      status: 'stored',
      receipt: refOf(s),
      proposal: { payloadDigest: s.payloadDigest }
    });
  });

  it('takes nothing into a copy of the project, which still reads what it carries', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const copy = { ...site, dir: join(root, 'site copy') };
    cpSync(site.dir, copy.dir, { recursive: true });
    const carried = files(join(copy.dir, EDITORIAL_DIR));
    const next = await submission();
    expect(await stageSubmission(deps, copy, next)).toMatchObject({ status: 'paused', binding: { state: 'copied' } });
    expect(files(join(copy.dir, EDITORIAL_DIR))).toEqual(carried);
    const there = createEditorialStaging(copy.dir);
    expect((await there.list()).map((l) => l.proposal.context.submissionId)).toEqual([s.context.submissionId]);
    expect((await there.media(refOf(s), s.body.attachments[0].attachmentId)).width).toBe(96);
    // Nor anything from another mailbox in the bound folder itself.
    const elsewhere = await submission();
    elsewhere.context = { ...elsewhere.context, mailboxId: newId() };
    expect(await stageSubmission(deps, site, elsewhere)).toMatchObject({ status: 'paused', binding: { state: 'bound' } });
  });

  it('pauses when the binding moves away while the pictures are made', async () => {
    const s = await submission();
    let asked = 0;
    const moving: IntakeDeps = {
      ...deps,
      keys: {
        binding: async (copy) =>
          ++asked > 1 ? { state: 'copied', mailboxId: world.mailboxId, boundDir: '/elsewhere' } : deps.keys.binding(copy)
      }
    };
    expect(await stageSubmission(moving, site, s)).toMatchObject({ status: 'paused', binding: { state: 'copied' } });
    expect(staged(site.dir).filter((p) => !p.startsWith('media/'))).toEqual([]);
  });
});

describe('reading what is staged', () => {
  it('writes nothing for a project with nothing staged', async () => {
    const staging = createEditorialStaging(site.dir);
    expect(await staging.list()).toEqual([]);
    expect(await staging.proposal({ mailboxId: world.mailboxId, submissionId: newId() })).toBeNull();
    expect(existsSync(join(site.dir, '.siteorigin'))).toBe(false);
  });

  it('reads only slots as they were written: a sync tool’s conflicted copies and stray folders are passed over', async () => {
    const s = await submission();
    await stageSubmission(deps, site, s);
    const proposal = staged(site.dir).find((p) => p.startsWith('proposals/'))!;
    const slot = join(site.dir, EDITORIAL_DIR, proposal, '..');
    cpSync(slot, `${slot} (1)`, { recursive: true });
    cpSync(join(slot, 'proposal.json'), join(slot, 'proposal (Someone’s conflicted copy).json'));
    cpSync(slot, join(site.dir, EDITORIAL_DIR, 'proposals', 'f'.repeat(64)), { recursive: true });
    mkdirSync(join(site.dir, EDITORIAL_DIR, 'proposals', `.${'1'.repeat(64)}.0123456789ab.tmp`));
    const listed = await createEditorialStaging(site.dir).list();
    expect(listed.map((l) => l.proposal.context.submissionId)).toEqual([s.context.submissionId]);
  });

  it.skipIf(process.platform === 'win32')('never reads or writes through a link', async () => {
    mkdirSync(join(site.dir, '.siteorigin'));
    symlinkSync(join(site.dir, 'static'), join(site.dir, EDITORIAL_DIR), 'dir');
    await expect(stageSubmission(deps, site, await submission())).rejects.toThrow(/not a folder of the project’s own/);
    await expect(createEditorialStaging(site.dir).list()).rejects.toThrow(/not a folder of the project’s own/);
    expect(readdirSync(join(site.dir, 'static'))).toEqual(['assets']);
  });
});
