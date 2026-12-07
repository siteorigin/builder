/**
 * The editorial protocol in a real browser: the browser writer will seal drafts and sign claims with Chromium's Web
 * Crypto (X25519, Ed25519 from a PKCS #8 seed, P-256, AES-GCM), so the modules run here bundled as a page would load
 * them, and exchange invitations, claims and sealed submissions with Node in both directions.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInvitation, verifyDeviceClaim } from '@shared/editorial/bootstrap';
import { fromBase64Url, newId, toBase64Url } from '@shared/editorial/bytes';
import { openSubmission, sealSubmission, type SubmissionTrust } from '@shared/editorial/envelope';
import type { SubmissionEnvelope } from '@shared/editorial/wire';
import { entryBody, makeWorld, NOW, picture } from './editorial-fixtures';
import './fixtures/editorial-probe';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://editorial.test';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  if (!browserInstalled) return;
  const bundle = await build({
    entryPoints: [resolve('tests/unit/fixtures/editorial-probe.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'silent'
  });
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  page = await browser.newPage();
  // A secure origin of its own, served from here, so Web Crypto is there as it is for the writer's page.
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>probe</title>' }));
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const b64s = (frames: readonly Uint8Array[]) => frames.map((f) => toBase64Url(f));
const bytesOf = (frames: readonly string[]) => frames.map((f) => fromBase64Url(f)!);

describe.skipIf(!browserInstalled)('the editorial protocol in Chromium', { timeout: 30_000 }, () => {
  it('derives RFC 9180 appendix A.1.1’s keys and first ciphertext', async () => {
    const result = await page.evaluate(async () => {
      const { bytes, hpke } = (globalThis as any).editorial;
      const e = await hpke.deriveHpkeKeyPair(bytes.fromHex('7268600d403fce431561aef583ee1613527cff655c1343f29812e66706df3234'));
      const r = await hpke.deriveHpkeKeyPair(bytes.fromHex('6db9df30aa07dd42ee5e8181afdb977e538f5e1fec8a06223f33f7013e525037'));
      const { context } = await hpke.setupBaseSender(r.publicKey, bytes.fromHex('4f6465206f6e2061204772656369616e2055726e'), e);
      const ct = await hpke.contextSeal(
        context,
        0,
        bytes.fromHex('436f756e742d30'),
        bytes.fromHex('4265617574792069732074727574682c20747275746820626561757479')
      );
      return { pkE: bytes.toHex(e.publicKey), pkR: bytes.toHex(r.publicKey), key: bytes.toHex(context.key), ct: bytes.toHex(ct) };
    });
    expect(result).toEqual({
      pkE: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
      pkR: '3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d',
      key: '4531685d41d65f03dc48f6b8302c05b0',
      ct: 'f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a'
    });
  });

  it('opens a link Node made, claims it, and seals a draft with a photo that Node opens as the owner and the Editor', async () => {
    const world = await makeWorld();
    const invite = await createInvitation(world.writer.invitation);
    const attachmentId = newId();
    const photo = picture('png', 300_000, 3);
    const body = entryBody(world, [{ attachmentId, kind: 'png', bytes: photo.length }]);
    const challenge = { nonce: toBase64Url(crypto.getRandomValues(new Uint8Array(32))), expiresAt: NOW + 60_000 };
    const out = await page.evaluate(
      async ({ invite, body, attachmentId, photo, challenge, now }) => {
        const { bootstrap, bytes, envelope, signatures } = (globalThis as any).editorial;
        const opened = await bootstrap.openInvitation(invite.fragment, invite.header, invite.sealed);
        const device = await signatures.generateSigningKeyPair();
        const scope = opened.payload.grant.scope;
        const claim = {
          v: 1,
          mailboxId: opened.header.mailboxId,
          grantId: scope.grantId,
          generation: scope.generation,
          lookupId: opened.keys.lookupId,
          inviteDigest: await bootstrap.inviteDigest(invite.sealed),
          nonce: challenge.nonce,
          challengeExpiresAt: challenge.expiresAt,
          deviceKey: device.publicKey
        };
        const signed = await bootstrap.signDeviceClaim(opened.keys, device, claim);
        const sealed = await envelope.sealSubmission({
          invitation: opened.payload,
          assignmentId: body.assignmentId,
          device,
          body,
          attachments: [{ attachmentId, bytes: bytes.fromBase64Url(photo) }],
          now
        });
        return {
          signed,
          deviceKey: device.publicKey,
          envelope: sealed.envelope,
          body: sealed.body.map((f: Uint8Array) => bytes.toBase64Url(f)),
          attachments: sealed.attachments.map((a: Uint8Array[]) => a.map((f) => bytes.toBase64Url(f)))
        };
      },
      { invite, body, attachmentId, photo: toBase64Url(photo), challenge, now: NOW }
    );
    expect(await verifyDeviceClaim(invite.header.claimVerifier, out.signed)).not.toBeNull();
    const trust: SubmissionTrust = {
      mailboxId: world.mailboxId,
      grant: world.writer.scope,
      deviceKey: out.deviceKey,
      ownerKeyId: world.owner.reader.recipient.keyId,
      brief: world.brief
    };
    const sealed = { envelope: out.envelope, body: bytesOf(out.body), attachments: out.attachments.map(bytesOf) };
    for (const reader of [world.owner.reader, world.editor.reader]) {
      const opened = await openSubmission(sealed, trust, reader);
      if (!opened.ok) throw new Error(opened.problem);
      expect(opened.value.body).toEqual(body);
      expect(Buffer.from(opened.value.attachments[0].bytes).equals(Buffer.from(photo))).toBe(true);
    }
  });

  it('opens as the Editor a draft Node sealed', async () => {
    const world = await makeWorld();
    const attachmentId = newId();
    const photo = picture('webp', 5000, 4);
    const body = entryBody(world, [{ attachmentId, kind: 'webp', bytes: photo.length }]);
    const sealed = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body,
      attachments: [{ attachmentId, bytes: photo }],
      now: NOW
    });
    const trust: SubmissionTrust = {
      mailboxId: world.mailboxId,
      grant: world.writer.scope,
      deviceKey: world.writer.device.publicKey,
      ownerKeyId: world.owner.reader.recipient.keyId,
      brief: world.brief
    };
    const result = await page.evaluate(
      async ({ sealed, trust, grantKey, recipient }) => {
        const { bytes, envelope, hpke } = (globalThis as any).editorial;
        const keyPair = await hpke.importHpkePrivateKey(bytes.fromBase64Url(grantKey));
        const opened = await envelope.openSubmission(
          {
            envelope: sealed.envelope,
            body: sealed.body.map((f: string) => bytes.fromBase64Url(f)),
            attachments: sealed.attachments.map((a: string[]) => a.map((f) => bytes.fromBase64Url(f)))
          },
          trust,
          { recipient, keyPair }
        );
        return opened.ok
          ? { ok: true, title: opened.value.body.draft.title, photo: bytes.toBase64Url(opened.value.attachments[0].bytes) }
          : { ok: false, problem: opened.problem };
      },
      {
        sealed: { envelope: sealed.envelope as SubmissionEnvelope, body: b64s(sealed.body), attachments: sealed.attachments.map(b64s) },
        trust,
        grantKey: world.editor.invitation.grantKey,
        recipient: world.editor.reader.recipient
      }
    );
    expect(result).toEqual({ ok: true, title: 'Spring open day', photo: toBase64Url(photo) });
  });
});
