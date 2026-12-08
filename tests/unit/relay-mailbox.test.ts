import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepReply } from '../../src/main/editorial/approval';
import { stageSubmission } from '../../src/main/editorial/intake';
import { createEditorialKeyStore, newOwnerKeys, NO_TRUST, type StoredGrant } from '../../src/main/editorial/keys';
import { createMailboxClient, type MailboxTransport } from '../../src/main/editorial/mailbox-client';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { createEditorialStaging, verifyDelivery } from '../../src/main/editorial/staging';
import { startMailboxSync, type SyncEvent } from '../../src/main/editorial/sync';
import { openInvitation, signDeviceChallenge, verifyGrantDevice } from '../../src/shared/editorial/bootstrap';
import { fromBase64Url, newId, randomBytes, toBase64Url, type Bytes } from '../../src/shared/editorial/bytes';
import { NO_ATTACHMENTS, openDecision, openSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import { CHUNK_BYTES } from '../../src/shared/editorial/limits';
import {
  MAILBOX_WATCH,
  MAX_OPEN_CHALLENGES,
  mailboxIdForKeys,
  mailboxOrigin,
  mailboxPath,
  requestDigest,
  signChallengeRequest,
  signMailboxCreate,
  signOwnerChallenge,
  WATCH_CLOSE,
  MAX_WATCH_SOCKETS,
  WATCH_PING,
  WATCH_PONG,
  UNCLAIMED_LINK_MS,
  type MailboxOperation,
  type MailboxRoute,
  type Principal,
  type UploadStatus
} from '../../src/shared/editorial/mailbox';
import type { SigningKeyPair } from '../../src/shared/editorial/signatures';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import { submissionCipherBytes, type SubmissionEnvelope } from '../../src/shared/editorial/wire';
import { documentPageBrief, entryBrief, makeWorld, pageCopyBrief, type World } from './editorial-fixtures';
import {
  claimFor,
  decisionAbout,
  frames64,
  lookupIdOf,
  newLink,
  photoSubmission,
  relayTransport,
  writerSubmission
} from './mailbox-fixtures';
import {
  admittedGuest,
  configWithoutBlobs,
  configWithoutMailboxes,
  ORIGIN,
  openRoom,
  previewStatus,
  randomAddress,
  startRelay,
  type OpenedRoom,
  type Relay
} from './relay-harness';

/**
 * The contributor mailbox on the relay, in Cloudflare's local simulator: the `w.` origin's routing and isolation, and
 * a mailbox's whole round trip over HTTP with the protocol's own cryptography, from the owner registering a link to a
 * writer reading the owner's reply. The mailbox's state machine is tested on its own in relay-mailbox-store.test.ts.
 */

const MAILBOX = mailboxOrigin(ORIGIN);

interface Answer {
  status: number;
  body: any;
  headers: Headers;
}

async function call(
  relay: Relay,
  path: string,
  init: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string>; origin?: string } = {}
): Promise<Answer> {
  const response = await relay.fetch(`${init.origin ?? MAILBOX}${path}`, {
    method: init.method ?? 'POST',
    // Each request from its own client address unless it names one, as the relay holds new mailboxes to a pace per address.
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress(), ...init.headers },
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // A plain-text refusal.
  }
  return { status: response.status, body, headers: response.headers as unknown as Headers };
}

type Who = 'owner' | 'writer' | 'editor';

/** One world's mailbox on the relay, spoken to as its owner and its grants' devices would. */
class Mailbox {
  constructor(
    readonly relay: Relay,
    readonly world: World
  ) {}

  path(operation?: MailboxRoute): string {
    return mailboxPath(this.world.mailboxId, operation);
  }

  async create(): Promise<Answer> {
    return call(this.relay, this.path(), {
      method: 'PUT',
      body: await signMailboxCreate(MAILBOX, this.world.owner.signing, this.world.owner.publicKey)
    });
  }

  /** Who `who` is to the relay, and the key it signs with. */
  async principal(who: Who): Promise<{ principal: Principal; key: SigningKeyPair }> {
    if (who === 'owner') return { principal: { kind: 'owner' }, key: this.world.owner.signing };
    const party = this.world[who];
    return {
      principal: {
        kind: 'device',
        grantId: party.scope.grantId,
        generation: party.scope.generation,
        deviceKeyId: await signingKeyId(party.device.publicKey)
      },
      key: party.device
    };
  }

  /**
   * Ask for a challenge for one request, as `who`. With `key`, the request is signed by that key instead of the
   * principal's own (a forgery: signed as for the owner, then made to name `who`).
   */
  async challenge(who: Who, digest: string, key?: SigningKeyPair): Promise<Answer> {
    const { principal, key: own } = await this.principal(who);
    const request = key
      ? { ...(await signChallengeRequest(MAILBOX, this.world.mailboxId, key, { kind: 'owner' }, digest)), principal }
      : await signChallengeRequest(MAILBOX, this.world.mailboxId, own, principal, digest);
    return call(this.relay, this.path('challenges'), { body: request });
  }

  /** A fresh proof for one request, or the relay's refusal to issue its challenge. */
  async proof(who: Who, operation: MailboxRoute, data: unknown): Promise<{ proof: unknown } | { refused: Answer }> {
    const digest = await requestDigest(MAILBOX, this.path(operation), data);
    const party = who === 'owner' ? null : this.world[who];
    const issued = await this.challenge(who, digest);
    if (issued.status !== 200) return { refused: issued };
    const { challenge } = issued.body;
    const signature = party
      ? await signDeviceChallenge(party.device, challenge)
      : await signOwnerChallenge(this.world.owner.signing, challenge);
    return { proof: { kind: party ? 'device' : 'owner', challenge, signature } };
  }

  /** An authenticated request, as `who`. */
  async as(who: Who, operation: MailboxOperation, data: unknown): Promise<Answer> {
    const proved = await this.proof(who, operation, data);
    if ('refused' in proved) return proved.refused;
    return call(this.relay, this.path(operation), { body: { proof: proved.proof, data } });
  }

  /** Register a grant's link; resolves with the link (its fragment is what the owner would hand the writer). */
  async register(who: 'writer' | 'editor') {
    const link = await newLink(this.world, this.world[who].invitation);
    const answer = await this.as('owner', 'grants/register', { registration: link.registration, sealed: link.sealed });
    expect(answer.status).toBe(201);
    return link;
  }

  /** Claim a link with `device` (by default the grant's own), over HTTP. */
  async claim(fragment: string, device = this.world.writer.device): Promise<Answer> {
    const lookupId = await lookupIdOf(fragment, this.world.mailboxId);
    const challenge = await call(this.relay, this.path('invites/challenge'), { body: { lookupId } });
    if (challenge.status !== 200) return challenge;
    return call(this.relay, this.path('invites/claim'), { body: await claimFor(fragment, challenge.body, device) });
  }

  /** A mailbox with both of its world's grants registered and claimed by their devices. */
  async enrolled(): Promise<this> {
    expect((await this.create()).status).toBe(201);
    for (const who of ['writer', 'editor'] as const) {
      const link = await this.register(who);
      expect((await this.claim(link.fragment, this.world[who].device)).status).toBe(201);
    }
    return this;
  }
}

const newMailbox = async (relay: Relay, brief?: Awaited<ReturnType<typeof entryBrief>>) =>
  new Mailbox(relay, await makeWorld({ now: Date.now(), certified: true, brief }));

let relay: Relay;
beforeAll(async () => {
  relay = await startRelay();
}, 60_000);
afterAll(() => relay?.dispose());

describe('the mailbox origin', () => {
  it('serves only the mailbox API, and the relay’s own and preview hosts never serve it', async () => {
    const mailbox = await newMailbox(relay);
    expect((await mailbox.create()).status).toBe(201);
    const room = await openRoom(relay);
    // Nothing of the live sessions' viewer is on the mailbox origin.
    for (const path of ['/', `/s/${room.roomId}`, '/_viewer/viewer.js', '/ws/host'])
      expect((await call(relay, path, { method: 'GET' })).status).toBe(404);
    // Nor is the mailbox on the viewer's host or a preview's, even for a guest holding the preview cookie.
    const ann = await admittedGuest(relay, room);
    const challenges = mailbox.path('challenges');
    expect((await call(relay, challenges, { origin: ORIGIN, body: {} })).status).toBe(404);
    const tunnelled = await relay.fetch(`${room.previewOrigin}${challenges}`, { headers: { cookie: ann.cookie } });
    expect(tunnelled.status).toBe(404);
    await tunnelled.arrayBuffer();
    expect(room.host.has('preview:request')).toBe(false);
    // A preview nested under the mailbox origin is no room's preview.
    const label = new URL(room.previewOrigin).hostname.split('.')[0];
    const nested = await relay.fetch(`http://${label}.w.relay.test/about/`, { headers: { cookie: ann.cookie } });
    expect(nested.status).toBe(404);
    await nested.arrayBuffer();
    expect(room.host.has('preview:request')).toBe(false);
    room.host.close();
  });

  it('serves the browser writer’s page for any well-formed mailbox ID under its own strict policy, with its files', async () => {
    const get = async (url: string, init: Parameters<Relay['fetch']>[1] = {}) => {
      const response = await relay.fetch(url, init);
      return { status: response.status, headers: response.headers, text: await response.text() };
    };
    const id = newId();
    // A mail tool's tracking parameters do not stop the page from opening.
    const page = await get(`${MAILBOX}/m/${id}?utm_source=mail`, { headers: { accept: 'text/html' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/^text\/html/);
    expect(page.headers.get('cache-control')).toMatch(/^no-store\b/);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    const policy = page.headers.get('content-security-policy')!.split('; ');
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob:",
      "connect-src 'self'",
      "worker-src 'none'",
      "frame-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "require-trusted-types-for 'script'",
      "trusted-types 'none'"
    ])
      expect(policy).toContain(directive);
    expect(page.text).toContain(`data-mailbox-id="${id}"`);
    expect(page.text).toContain('<script type="module" src="/_writer/writer.js"></script>');
    expect(page.text).not.toMatch(/<script>|<style>|style="/);
    // The page is the same for a mailbox no one created: it says nothing of which exist.
    expect((await get(`${MAILBOX}/m/${newId()}`)).text.replace(/data-mailbox-id="[^"]+"/, '')).toBe(
      page.text.replace(/data-mailbox-id="[^"]+"/, '')
    );
    expect((await get(`${MAILBOX}/m/${id}`, { method: 'HEAD' })).status).toBe(200);

    for (const [path, type] of [
      ['/_writer/writer.js', /javascript/],
      ['/_writer/writer.css', /^text\/css/],
      ['/_writer/mark.svg', /^image\/svg\+xml/]
    ] as const) {
      const file = await get(`${MAILBOX}${path}`);
      expect(file.status, path).toBe(200);
      expect(file.headers.get('content-type'), path).toMatch(type);
    }
    // Only well-formed IDs, only reads, and only on the mailbox origin.
    expect((await get(`${MAILBOX}/m/not-an-id`)).status).toBe(404);
    expect((await get(`${MAILBOX}/m/${id}/`)).status).toBe(404);
    expect((await get(`${MAILBOX}/m/${id}`, { method: 'POST' })).status).toBe(405);
    expect((await get(`${MAILBOX}/_writer/other.js`)).status).toBe(404);
    expect((await get(`${ORIGIN}/m/${id}`)).status).toBe(404);
    expect((await get(`${ORIGIN}/_writer/writer.js`)).status).toBe(404);
  });

  it('refuses a request from any other page, a wrong method, type, size or address, before a mailbox is woken', async () => {
    const mailbox = await newMailbox(relay);
    const path = mailbox.path('challenges');
    const room = await openRoom(relay);
    expect(await call(relay, path, { body: {}, headers: { origin: room.previewOrigin } })).toMatchObject({
      status: 403,
      body: { error: 'forbidden_origin' }
    });
    expect((await call(relay, path, { body: {}, headers: { origin: ORIGIN } })).status).toBe(403);
    expect((await call(relay, path, { body: {}, headers: { 'sec-fetch-site': 'same-site' } })).status).toBe(403);
    expect((await call(relay, path, { method: 'GET' })).status).toBe(405);
    expect((await call(relay, mailbox.path(), { method: 'POST', body: {} })).status).toBe(405);
    expect((await call(relay, path, { raw: '{}', headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await call(relay, path, { raw: 'x'.repeat(9000) })).status).toBe(413);
    expect((await call(relay, `${path}?x=1`, { body: {} })).status).toBe(404);
    expect((await call(relay, `${path}?`, { body: {} })).status).toBe(404);
    expect((await call(relay, `${mailbox.path()}/`, { method: 'PUT', body: {} })).status).toBe(404);
    expect((await call(relay, `${path}/`, { body: {} })).status).toBe(404);
    expect((await call(relay, `${mailbox.path()}/nothing`, { body: {} })).status).toBe(404);
    expect(await call(relay, path, { raw: '{"principal":' })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    expect((await call(relay, '/__siteorigin/editorial/v1/mailboxes/not-an-id/challenges', { body: {} })).status).toBe(404);
    // Its own pages, and the owner's Builder (no Origin at all), are let through.
    const own = await call(relay, path, {
      body: await signChallengeRequest(
        MAILBOX,
        mailbox.world.mailboxId,
        mailbox.world.owner.signing,
        { kind: 'owner' },
        toBase64Url(randomBytes(32))
      ),
      headers: { origin: MAILBOX, 'sec-fetch-site': 'same-origin' }
    });
    expect(own).toMatchObject({ status: 404, body: { error: 'no_mailbox' } });
    // Every answer is the API's, a miss off its paths too: JSON, never cached, sniffed or framed, for its own origin
    // only, with no CORS grant.
    for (const answer of [own, await call(relay, '/elsewhere', { method: 'GET' })]) {
      expect(answer.headers.get('content-type')).toMatch(/^application\/json/);
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
      expect(answer.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(answer.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    }
    room.host.close();
  });

  it('is exactly `w.` and the relay’s host when the relay’s public origin is set', async () => {
    const strict = await startRelay({ RELAY_ORIGIN: ORIGIN });
    try {
      const mailbox = new Mailbox(strict, await makeWorld({ now: Date.now(), certified: true }));
      expect((await mailbox.create()).status).toBe(201);
      const other = await signMailboxCreate('http://w.other.test', mailbox.world.owner.signing, mailbox.world.owner.publicKey);
      // (The simulator's proxy hands the Worker every request as plain HTTP, so another scheme is checked below.)
      const origins = ['http://w.other.test', 'http://w.relay.test:8443', 'http://w.w.relay.test', 'http://p-w.relay.test'];
      const answers = [];
      for (const origin of origins)
        answers.push([origin, (await call(strict, mailbox.path(), { method: 'PUT', body: other, origin })).status]);
      expect(answers).toEqual(origins.map((origin) => [origin, 404]));
    } finally {
      await strict.dispose();
    }
    // A relay pinned to an IP address has no mailbox origin, and its own host stays the viewer's.
    const numeric = await startRelay({ RELAY_ORIGIN: 'http://127.0.0.1:8787' });
    try {
      expect((await numeric.fetch('http://127.0.0.1:8787/')).status).toBe(200);
    } finally {
      await numeric.dispose();
    }
    // A relay on HTTPS answers no mailbox over plain HTTP.
    const secure = await startRelay({ RELAY_ORIGIN: 'https://relay.test' });
    try {
      const world = await makeWorld({ now: Date.now(), certified: true });
      const create = await signMailboxCreate('http://w.relay.test', world.owner.signing, world.owner.publicKey);
      expect(
        (await call(secure, mailboxPath(world.mailboxId), { method: 'PUT', body: create, origin: 'http://w.relay.test' })).status
      ).toBe(404);
    } finally {
      await secure.dispose();
    }
  }, 90_000);
});

describe('a relay without the mailboxes’ binding', () => {
  let older: Relay;
  let room: OpenedRoom;
  beforeAll(async () => {
    older = await startRelay({}, configWithoutMailboxes());
    room = await openRoom(older);
  }, 60_000);
  afterAll(() => older?.dispose());

  it('answers the mailbox origin with 503 and serves live sessions as before', async () => {
    const mailbox = new Mailbox(older, await makeWorld({ now: Date.now(), certified: true }));
    const refused = await mailbox.create();
    expect(refused).toMatchObject({ status: 503, body: { error: 'mailbox_unavailable' } });
    expect(refused.headers.get('x-content-type-options')).toBe('nosniff');
    expect(refused.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(refused.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect((await older.fetch('/')).status).toBe(200);
    expect((await older.fetch(`/s/${room.roomId}`)).status).toBe(200);
    const ann = await admittedGuest(older, room);
    expect(await previewStatus(older, room, ann.cookie)).toBe(204);
    room.host.close();
  });
});

describe('creating a mailbox', () => {
  it('takes only the owner keys its ID is the hash of, signed for this origin, and never resets it', async () => {
    const mailbox = await newMailbox(relay);
    const create = await signMailboxCreate(MAILBOX, mailbox.world.owner.signing, mailbox.world.owner.publicKey);
    const someone = await makeWorld({ now: Date.now(), certified: true });
    // Another owner's keys cannot take this ID, nor a creation signed for another relay.
    const theirs = await signMailboxCreate(MAILBOX, someone.owner.signing, someone.owner.publicKey);
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: theirs })).status).toBe(400);
    const elsewhere = await signMailboxCreate('http://w.other.test', mailbox.world.owner.signing, mailbox.world.owner.publicKey);
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: elsewhere })).status).toBe(401);
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: create })).status).toBe(201);
    const link = await mailbox.register('writer');
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: create })).status).toBe(200);
    // The grant registered before the repeat is still there.
    expect(
      (await call(relay, mailbox.path('invites/open'), { body: { lookupId: await lookupIdOf(link.fragment, mailbox.world.mailboxId) } }))
        .status
    ).toBe(200);
  });

  it('is its own at each mailbox origin, even under the same owner keys', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const other = 'http://w.other.test';
    const { world } = mailbox;
    const asked = await signChallengeRequest(other, world.mailboxId, world.owner.signing, { kind: 'owner' }, toBase64Url(randomBytes(32)));
    expect(await call(relay, mailbox.path('challenges'), { origin: other, body: asked })).toMatchObject({
      status: 404,
      body: { error: 'no_mailbox' }
    });
    const create = await signMailboxCreate(other, world.owner.signing, world.owner.publicKey);
    expect((await call(relay, mailbox.path(), { origin: other, method: 'PUT', body: create })).status).toBe(201);
  });

  it('holds one address to a few new mailboxes a minute', async () => {
    const mailbox = await newMailbox(relay);
    const create = await signMailboxCreate(MAILBOX, mailbox.world.owner.signing, mailbox.world.owner.publicKey);
    const from = { 'cf-connecting-ip': randomAddress() };
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await call(relay, mailbox.path(), { method: 'PUT', body: create, headers: from })).status);
    expect(statuses).toEqual([201, 200, 200, 200]);
    // The address is held back, whichever mailbox it asks for next.
    const another = await newMailbox(relay);
    const theirs = await signMailboxCreate(MAILBOX, another.world.owner.signing, another.world.owner.publicKey);
    expect(await call(relay, another.path(), { method: 'PUT', body: theirs, headers: from })).toMatchObject({
      status: 429,
      body: { error: 'rate_limited', limit: 'address' }
    });
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: create, headers: from })).status).toBe(429);
    // Another address is not held back, and nothing but creation is held to it.
    expect((await call(relay, mailbox.path(), { method: 'PUT', body: create })).status).toBe(200);
    expect((await mailbox.challenge('owner', toBase64Url(randomBytes(32)))).status).toBe(200);
  });
});

describe('links', () => {
  it('keep each kind of brief sealed, and open for whoever holds the fragment until a device claims them', async () => {
    for (const brief of [await entryBrief(), await documentPageBrief(), await pageCopyBrief()]) {
      const mailbox = await newMailbox(relay, brief);
      expect((await mailbox.create()).status).toBe(201);
      const link = await mailbox.register('writer');
      const lookupId = await lookupIdOf(link.fragment, mailbox.world.mailboxId);
      const served = await call(relay, mailbox.path('invites/open'), { body: { lookupId } });
      expect(served.status).toBe(200);
      // The relay holds the brief only sealed; the fragment's holder opens it.
      expect(JSON.stringify(served.body)).not.toContain(JSON.stringify(brief.title).slice(1, -1));
      const opened = await openInvitation(link.fragment, served.body.registration.header, served.body.sealed);
      expect(opened?.payload.assignments[0].brief).toEqual(brief);
      expect((await mailbox.claim(link.fragment)).status).toBe(201);
      expect((await call(relay, mailbox.path('invites/open'), { body: { lookupId } })).status).toBe(404);
    }
  });

  it('bind the first device to claim them; that device’s retry is answered as before and any other is refused', async () => {
    const mailbox = await newMailbox(relay);
    expect((await mailbox.create()).status).toBe(201);
    const link = await mailbox.register('writer');
    const first = await mailbox.claim(link.fragment);
    expect(first.status).toBe(201);
    expect(first.body.deviceKeyId).toBe(await signingKeyId(mailbox.world.writer.device.publicKey));
    expect(await mailbox.claim(link.fragment)).toMatchObject({ status: 200, body: first.body });
    expect(await mailbox.claim(link.fragment, mailbox.world.editor.device)).toMatchObject({ status: 409, body: { error: 'claimed' } });
    // A claim the link's key did not sign is refused, whoever's device it names.
    const stranger = await newLink(mailbox.world, mailbox.world.writer.invitation);
    const lookupId = await lookupIdOf(link.fragment, mailbox.world.mailboxId);
    const challenge = (await call(relay, mailbox.path('invites/challenge'), { body: { lookupId } })).body;
    const forged = await claimFor(stranger.fragment, challenge, mailbox.world.writer.device);
    expect((await call(relay, mailbox.path('invites/claim'), { body: forged })).status).toBe(401);
  });

  it('lapse unclaimed at the owner’s deadline, and a revoked grant’s device is refused at once', async () => {
    const mailbox = await newMailbox(relay);
    expect((await mailbox.create()).status).toBe(201);
    const short = { ...mailbox.world.writer.scope, expiresAt: Date.now() + 1500 };
    const link = await newLink(mailbox.world, {
      ...mailbox.world.writer.invitation,
      grant: { ...mailbox.world.writer.invitation.grant, scope: short }
    });
    expect((await mailbox.as('owner', 'grants/register', { registration: link.registration, sealed: link.sealed })).status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    // The lapsed link is gone: it neither opens nor issues a challenge to claim it.
    const lookupId = await lookupIdOf(link.fragment, mailbox.world.mailboxId);
    expect((await call(relay, mailbox.path('invites/open'), { body: { lookupId } })).status).toBe(404);
    expect((await mailbox.claim(link.fragment)).status).toBe(404);

    const live = await mailbox.register('editor');
    expect((await mailbox.claim(live.fragment, mailbox.world.editor.device)).status).toBe(201);
    expect((await mailbox.as('editor', 'review/list', { after: 0 })).status).toBe(200);
    const revoked = await mailbox.as('owner', 'grants/revoke', { grantId: mailbox.world.editor.scope.grantId, generation: 1 });
    expect(revoked).toMatchObject({ status: 200, body: { state: 'revoked' } });
    expect(await mailbox.as('editor', 'review/list', { after: 0 })).toMatchObject({ status: 403, body: { error: 'grant_unavailable' } });
  }, 15_000);
});

describe('the owner’s view of its links (#4344)', () => {
  it('says which were claimed before any work comes from them, to the owner alone', async () => {
    const mailbox = await newMailbox(relay);
    expect((await mailbox.create()).status).toBe(201);
    const { writer, editor } = mailbox.world;
    const ids = [writer.scope.grantId, editor.scope.grantId];
    const registeredFrom = Date.now();
    const link = await mailbox.register('writer');
    const registeredBy = Date.now();
    // One it never saw is left out. An unclaimed link lasts a day at most, whatever the grant's own deadline.
    const before = await mailbox.as('owner', 'grants/status', { grantIds: ids });
    expect(before).toMatchObject({
      status: 200,
      body: { grants: [{ grantId: writer.scope.grantId, generation: 1, state: 'unclaimed' }] }
    });
    expect(before.body.grants).toHaveLength(1);
    expect(before.body.grants[0].expiresAt).toBeGreaterThanOrEqual(Math.min(writer.scope.expiresAt, registeredFrom + UNCLAIMED_LINK_MS));
    expect(before.body.grants[0].expiresAt).toBeLessThanOrEqual(Math.min(writer.scope.expiresAt, registeredBy + UNCLAIMED_LINK_MS));
    expect((await mailbox.claim(link.fragment)).status).toBe(201);
    const client = createMailboxClient({
      relay: ORIGIN,
      mailboxId: mailbox.world.mailboxId,
      owner: mailbox.world.owner.signing,
      transport: relayTransport(relay)
    });
    const [claimed] = await client.grantStatuses(ids);
    expect(claimed).toMatchObject({ grantId: writer.scope.grantId, generation: 1, state: 'claimed' });
    expect(claimed.expiresAt).toBeLessThanOrEqual(writer.scope.expiresAt);
    expect(await client.grantStatuses([])).toEqual([]);
    // A writer's device never reads it, even with a proof the relay issued it, and a grant named twice is no request.
    const data = { grantIds: ids };
    const proved = await mailbox.proof('writer', 'grants/status', data);
    if (!('proof' in proved)) throw new Error('The writer was issued no proof.');
    expect((await call(relay, mailbox.path('grants/status'), { body: { proof: proved.proof, data } })).status).toBe(401);
    // The owner's proof is good once.
    const owner = await mailbox.proof('owner', 'grants/status', data);
    if (!('proof' in owner)) throw new Error('The owner was issued no proof.');
    expect((await call(relay, mailbox.path('grants/status'), { body: { proof: owner.proof, data } })).status).toBe(200);
    expect((await call(relay, mailbox.path('grants/status'), { body: { proof: owner.proof, data } })).status).toBe(401);
    expect((await mailbox.as('owner', 'grants/status', { grantIds: [ids[0], ids[0]] })).status).toBe(400);
    await mailbox.as('owner', 'grants/revoke', { grantId: writer.scope.grantId, generation: 1 });
    expect((await client.grantStatuses(ids))[0]).toMatchObject({ state: 'revoked' });

    // The client takes only the grants it asked about, each once, whatever the answer holds.
    const base = relayTransport(relay);
    const extra = { ...claimed, grantId: editor.scope.grantId };
    const answering = createMailboxClient({
      relay: ORIGIN,
      mailboxId: mailbox.world.mailboxId,
      owner: mailbox.world.owner.signing,
      transport: {
        ...base,
        fetch: async (url, init) =>
          url.endsWith('/grants/status')
            ? new Response(JSON.stringify({ grants: [claimed, claimed, extra] }), {
                status: 200,
                headers: { 'content-type': 'application/json' }
              })
            : base.fetch(url, init)
      }
    });
    expect(await answering.grantStatuses([writer.scope.grantId])).toEqual([claimed]);
  });
});

describe('proofs', () => {
  it('authorize exactly the one request their challenge names, once, and only signed by the key it names', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const data = { after: 0 };
    const proved = await mailbox.proof('owner', 'inbox/list', data);
    if (!('proof' in proved)) throw new Error('No proof');
    // The same proof for other data is no proof; for the data it names it is, once.
    expect((await call(relay, mailbox.path('inbox/list'), { body: { proof: proved.proof, data: { after: 1 } } })).status).toBe(401);
    expect((await call(relay, mailbox.path('inbox/list'), { body: { proof: proved.proof, data } })).status).toBe(200);
    expect((await call(relay, mailbox.path('inbox/list'), { body: { proof: proved.proof, data } })).status).toBe(401);
    // Nor for another operation the same device may make with the same data.
    const review = await mailbox.proof('editor', 'review/list', data);
    if (!('proof' in review)) throw new Error('No proof');
    expect((await call(relay, mailbox.path('replies/list'), { body: { proof: review.proof, data } })).status).toBe(401);
    expect((await call(relay, mailbox.path('review/list'), { body: { proof: review.proof, data } })).status).toBe(200);
    // A device's challenge answered with any key but its own is refused, and left open for the device itself.
    const issued = await mailbox.challenge('writer', await requestDigest(MAILBOX, mailbox.path('replies/list'), data));
    const challenge = issued.body.challenge;
    const { world } = mailbox;
    for (const privateKey of [world.owner.signing.privateKey, world.editor.device.privateKey]) {
      const signature = await signDeviceChallenge({ publicKey: world.writer.device.publicKey, privateKey }, challenge);
      const forged = { proof: { kind: 'device', challenge, signature }, data };
      expect((await call(relay, mailbox.path('replies/list'), { body: forged })).status).toBe(401);
    }
    const signature = await signDeviceChallenge(world.writer.device, challenge);
    expect(
      (await call(relay, mailbox.path('replies/list'), { body: { proof: { kind: 'device', challenge, signature }, data } })).status
    ).toBe(200);
    // The owner's operations take no device's proof.
    expect((await mailbox.as('writer', 'inbox/list', data)).status).toBe(401);
  });

  it('issue a principal’s challenges only for requests its own key signed, so no one else can use them up', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const { world } = mailbox;
    const digest = () => toBase64Url(randomBytes(32));
    // A writer who knows the mailbox's ID asks for the owner's challenges, and an Editor for the writer's: refused,
    // however often, without taking a slot.
    for (let i = 0; i < MAX_OPEN_CHALLENGES + 4; i++)
      expect(await mailbox.challenge('owner', digest(), world.writer.device)).toMatchObject({
        status: 401,
        body: { error: 'unauthenticated' }
      });
    for (let i = 0; i < MAX_OPEN_CHALLENGES + 4; i++)
      expect((await mailbox.challenge('writer', digest(), world.editor.device)).status).toBe(401);
    const elsewhere = await signChallengeRequest('http://w.other.test', world.mailboxId, world.owner.signing, { kind: 'owner' }, digest());
    expect((await call(relay, mailbox.path('challenges'), { body: elsewhere })).status).toBe(401);
    // The owner and the writer are answered. The same signed request sent again gets the challenge it was given; a new
    // attempt at the same request gets its own, so two attempts never race for one.
    const asked = await signChallengeRequest(MAILBOX, world.mailboxId, world.owner.signing, { kind: 'owner' }, digest());
    const first = await call(relay, mailbox.path('challenges'), { body: asked });
    expect(first.status).toBe(200);
    expect((await call(relay, mailbox.path('challenges'), { body: asked })).body).toEqual(first.body);
    const again = await mailbox.challenge('owner', asked.requestDigest);
    expect(again.status).toBe(200);
    expect(again.body.challenge.nonce).not.toBe(first.body.challenge.nonce);
    expect((await mailbox.challenge('writer', digest())).status).toBe(200);
  });
});

describe('a mailbox’s storage', () => {
  it('is never made for a mailbox no one created', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const mailbox = new Mailbox(relay, world);
    expect(await mailbox.challenge('owner', toBase64Url(randomBytes(32)))).toMatchObject({ status: 404, body: { error: 'no_mailbox' } });
    expect((await call(relay, mailbox.path('invites/open'), { body: { lookupId: toBase64Url(randomBytes(32)) } })).status).toBe(404);
    const tables = await relay.mailboxRows(
      MAILBOX,
      world.mailboxId,
      "SELECT name FROM sqlite_master WHERE substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 2) <> '__'"
    );
    expect(tables).toEqual([]);
  });

  it('expires what falls due by its alarm alone, with no request to wake it', async () => {
    const mailbox = await newMailbox(relay);
    expect((await mailbox.create()).status).toBe(201);
    const { world } = mailbox;
    const short = { ...world.writer.scope, expiresAt: Date.now() + 1500 };
    const link = await newLink(world, { ...world.writer.invitation, grant: { ...world.writer.invitation.grant, scope: short } });
    expect((await mailbox.as('owner', 'grants/register', { registration: link.registration, sealed: link.sealed })).status).toBe(201);
    const grants = () => relay.mailboxRows(MAILBOX, world.mailboxId, 'SELECT state, invite_bytes FROM grants');
    expect(await grants()).toEqual([{ state: 'unclaimed', invite_bytes: expect.any(Number) }]);
    expect((await grants())[0].invite_bytes).toBeGreaterThan(0);
    let lapsed: Record<string, unknown>[] = [];
    for (const until = Date.now() + 8000; Date.now() < until; await new Promise((resolve) => setTimeout(resolve, 250))) {
      lapsed = await grants();
      if (lapsed[0]?.state !== 'unclaimed') break;
    }
    expect(lapsed).toEqual([{ state: 'expired', invite_bytes: 0 }]);
  }, 15_000);
});

describe('a mailbox’s round trip', () => {
  it('carries a writer’s submission to the owner and an Editor, their decisions back, and lets each read only its own', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const { world } = mailbox;
    const sealed = await writerSubmission(world, Date.now());
    const sent = await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) });
    expect(sent).toMatchObject({ status: 201, body: { kind: 'submission', messageId: sealed.envelope.context.submissionId } });
    // A retry (the answer was lost) is the same receipt. (Another submission under its ID is refused by the store's
    // own test: here, an envelope whose ID was changed after it was signed fails its signature.)
    expect(await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).toMatchObject({
      status: 200,
      body: sent.body
    });
    const other = await writerSubmission(world, Date.now());
    const clash = { ...other.envelope, context: { ...other.envelope.context, submissionId: sealed.envelope.context.submissionId } };
    expect((await mailbox.as('writer', 'submissions', { envelope: clash, body: frames64(other.body) })).status).toBe(422);
    // Frames that are not the ones the envelope describes are refused.
    const tampered = new Uint8Array(sealed.body[0]);
    tampered[0] ^= 1;
    expect((await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: [toBase64Url(tampered)] })).status).toBe(422);

    // The owner collects it under its lease, checks its writer's device from the relay's proof, and opens it.
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const listed = await mailbox.as('owner', 'inbox/list', { after: 0 });
    expect(listed.body.items).toEqual([sent.body]);
    const message = (await mailbox.as('owner', 'inbox/fetch', { seq: sent.body.seq })).body;
    const writerDevice = await verifyGrantDevice(
      world.owner.signing.publicKey,
      world.mailboxId,
      message.signer.registration,
      message.signer.claim
    );
    expect(writerDevice?.deviceKey).toBe(world.writer.device.publicKey);
    const opened = await openSubmission(
      { envelope: message.envelope, body: message.body.map((f: string) => Uint8Array.from(Buffer.from(f, 'base64url'))), attachments: [] },
      {
        mailboxId: world.mailboxId,
        grant: world.writer.scope,
        deviceKey: writerDevice!.deviceKey,
        ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
        brief: world.brief
      },
      world.owner.reader
    );
    expect(opened).toMatchObject({ ok: true, value: { body: { draft: { title: 'Spring open day' } } } });

    // The Editor it names sees it and decides; the owner acknowledges it, and decides too.
    expect((await mailbox.as('editor', 'review/list', { after: 0 })).body.items).toEqual([sent.body]);
    const subject = message.envelope as SubmissionEnvelope;
    const review = await decisionAbout(world, subject, 'editor', Date.now());
    expect((await mailbox.as('editor', 'decisions', { envelope: review.envelope, body: frames64(review.body) })).status).toBe(201);
    expect(
      (await mailbox.as('owner', 'inbox/ack', { lease, seq: sent.body.seq, messageId: sent.body.messageId, digest: sent.body.digest }))
        .status
    ).toBe(204);
    expect((await mailbox.as('editor', 'review/list', { after: 0 })).body.items).toEqual([]);
    const verdict = await decisionAbout(world, subject, 'owner', Date.now());
    const reply = await mailbox.as('owner', 'decisions', { envelope: verdict.envelope, body: frames64(verdict.body) });
    expect(reply.status).toBe(201);

    // The writer reads both decisions sealed to it, and opens the owner's.
    const replies = (await mailbox.as('writer', 'replies/list', { after: 0 })).body.items;
    expect(replies.map((r: { messageId: string }) => r.messageId)).toEqual([
      review.envelope.context.decisionId,
      verdict.envelope.context.decisionId
    ]);
    const fetched = (await mailbox.as('writer', 'replies/fetch', { seq: reply.body.seq })).body;
    const writerReader = world.writer.reader;
    const decided = await openDecision(
      { envelope: fetched.envelope, body: fetched.body.map((f: string) => Uint8Array.from(Buffer.from(f, 'base64url'))) },
      {
        mailboxId: world.mailboxId,
        signerKey: world.owner.signing.publicKey,
        ownerSigningKeyId: await signingKeyId(world.owner.signing.publicKey),
        ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
        subjectGrant: world.writer.scope,
        subject
      },
      writerReader
    );
    expect(decided).toMatchObject({ ok: true, value: { body: { decision: 'request-changes', feedback: 'Tighter, please.' } } });
    // The writer cannot read the owner's inbox, and the Editor cannot read the writer's replies.
    expect((await mailbox.as('writer', 'inbox/list', { after: 0 })).status).toBe(401);
    expect((await mailbox.as('editor', 'replies/list', { after: 0 })).body.items).toEqual([]);
  });

  it('fences acknowledgements to the current lease, which outlives the mailbox’s object being evicted', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const sealed = await writerSubmission(mailbox.world, Date.now());
    const sent = (await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).body;
    const holder = newId();
    const first = (await mailbox.as('owner', 'lease/acquire', { holderId: holder })).body.lease;
    await relay.evictMailbox(MAILBOX, mailbox.world.mailboxId);
    expect(await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).toMatchObject({ status: 409, body: { error: 'lease_held' } });
    const renewed = await mailbox.as('owner', 'lease/renew', { lease: first });
    expect(renewed.body.lease).toEqual({ holderId: holder, generation: first.generation + 1 });
    const ack = { seq: sent.seq, messageId: sent.messageId, digest: sent.digest };
    expect(await mailbox.as('owner', 'inbox/ack', { lease: first, ...ack })).toMatchObject({ status: 409, body: { error: 'stale_lease' } });
    expect((await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).status).toBe(200);
    expect((await mailbox.as('owner', 'inbox/ack', { lease: renewed.body.lease, ...ack })).status).toBe(204);
    expect((await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).status).toBe(404);
  });
});

/** The owner's wakeup socket to `mailbox`, opened as Builder opens it: what it is sent, and how it closed. */
async function watchSocket(mailbox: Mailbox) {
  const response = await relay.fetch(`${MAILBOX}${mailbox.path(MAILBOX_WATCH)}`, { headers: { upgrade: 'websocket' } });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const frames: string[] = [];
  let closed: { code: number; reason: string } | null = null;
  let heard: (() => void) | null = null;
  ws.addEventListener('message', (event) => {
    frames.push(String(event.data));
    heard?.();
  });
  ws.addEventListener('close', (event) => {
    closed = { code: event.code, reason: event.reason };
    heard?.();
  });
  ws.accept();
  /** The next frame, or null once it closed or `ms` passed with none. */
  const next = async (ms = 5000): Promise<string | null> => {
    const until = Date.now() + ms;
    while (!frames.length && !closed && Date.now() < until)
      await new Promise<void>((resolve) => {
        heard = resolve;
        setTimeout(resolve, Math.max(0, until - Date.now()));
      });
    return frames.shift() ?? null;
  };
  return {
    send: (text: string) => ws.send(text),
    next,
    /** The next frame as JSON. */
    wake: async (ms?: number) => {
      const frame = await next(ms);
      return frame === null ? null : JSON.parse(frame);
    },
    closed: async (ms = 5000) => {
      for (const until = Date.now() + ms; !closed && Date.now() < until;) await next(until - Date.now());
      return closed as { code: number; reason: string } | null;
    },
    close: () => ws.close()
  };
}

/** Hold a wakeup socket for `lease`: its first frame, the owner's proof for it. */
async function holdWatch(mailbox: Mailbox, lease: unknown) {
  const socket = await watchSocket(mailbox);
  const proved = await mailbox.proof('owner', MAILBOX_WATCH, { lease });
  if ('refused' in proved) throw new Error(`No challenge: ${proved.refused.status}`);
  socket.send(JSON.stringify({ proof: proved.proof, data: { lease } }));
  return socket;
}

describe('the owner’s wakeup socket', () => {
  it('is held for the lease’s holder, told the inbox’s newest message at once and each new one after, never a retry', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const socket = await holdWatch(mailbox, lease);
    expect(await socket.wake()).toEqual({ seq: 0 });
    const sealed = await writerSubmission(mailbox.world, Date.now());
    const data = { envelope: sealed.envelope, body: frames64(sealed.body) };
    const sent = (await mailbox.as('writer', 'submissions', data)).body;
    expect(await socket.wake()).toEqual({ seq: sent.seq });
    // The same submission sent again is answered with its receipt, and queues nothing new.
    expect((await mailbox.as('writer', 'submissions', data)).body.seq).toBe(sent.seq);
    // An Editor's decision about it joins the inbox too.
    const decided = await mailbox.as('editor', 'decisions', await decisionFrames(mailbox, sealed.envelope));
    expect(decided.status).toBe(201);
    expect(await socket.wake()).toEqual({ seq: decided.body.seq });
    // Its keepalive is answered, and says nothing of the inbox.
    socket.send(WATCH_PING);
    expect(await socket.next()).toBe(WATCH_PONG);
    // A renewal keeps it, as the holder is the same; a socket opened again by the holder replaces it.
    const renewed = (await mailbox.as('owner', 'lease/renew', { lease })).body.lease;
    const again = await holdWatch(mailbox, renewed);
    expect(await again.wake()).toEqual({ seq: decided.body.seq });
    expect((await socket.closed())?.code).toBe(WATCH_CLOSE.replaced);
    again.close();
  });

  it('is refused a proof for another request, a writer’s, a lease no longer current, or anything but a proof', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    // The owner's proof for another operation.
    const other = await watchSocket(mailbox);
    const forList = await mailbox.proof('owner', 'inbox/list', { lease });
    other.send(JSON.stringify({ proof: (forList as { proof: unknown }).proof, data: { lease } }));
    expect((await other.closed())?.code).toBe(WATCH_CLOSE.refused);
    // A writer's device, proving itself for exactly this request.
    const writer = await watchSocket(mailbox);
    const asWriter = await mailbox.proof('writer', MAILBOX_WATCH, { lease });
    writer.send(JSON.stringify({ proof: (asWriter as { proof: unknown }).proof, data: { lease } }));
    expect((await writer.closed())?.code).toBe(WATCH_CLOSE.refused);
    // Anything but JSON.
    const noise = await watchSocket(mailbox);
    noise.send('hello');
    expect((await noise.closed())?.code).toBe(WATCH_CLOSE.refused);
    // The lease it names, once renewed: that token is stale.
    await mailbox.as('owner', 'lease/renew', { lease });
    const stale = await holdWatch(mailbox, lease);
    expect((await stale.closed())?.code).toBe(WATCH_CLOSE.stale);
    // Only a GET that upgrades reaches it.
    expect((await call(relay, mailbox.path(MAILBOX_WATCH), { body: {} })).status).toBe(405);
    expect((await call(relay, mailbox.path(MAILBOX_WATCH), { method: 'GET' })).status).toBe(426);
  });

  it('is closed once its lease is let go or someone else’s, with no message needed', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const socket = await holdWatch(mailbox, lease);
    expect(await socket.wake()).toEqual({ seq: 0 });
    expect((await mailbox.as('owner', 'lease/release', { lease })).status).toBe(204);
    expect((await socket.closed())?.code).toBe(WATCH_CLOSE.stale);
    // Held again, then taken over by another holder.
    const next = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const held = await holdWatch(mailbox, next);
    expect(await held.wake()).toEqual({ seq: 0 });
    // Not the holder's any more once it lapses and another takes it: here, released and taken at once.
    await mailbox.as('owner', 'lease/release', { lease: next });
    expect((await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).status).toBe(200);
    expect((await held.closed())?.code).toBe(WATCH_CLOSE.stale);
  });

  it('is opened only for a mailbox made here', async () => {
    const unmade = await newMailbox(relay);
    const response = await relay.fetch(`${MAILBOX}${unmade.path(MAILBOX_WATCH)}`, { headers: { upgrade: 'websocket' } });
    expect(response.status).toBe(404);
    expect(response.webSocket).toBeFalsy();
  });

  it('is never pushed out by sockets anyone can open: past the cap, unproved ones go first', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const held = await holdWatch(mailbox, lease);
    expect(await held.wake()).toEqual({ seq: 0 });
    // Twice the cap of sockets that never prove anything, the owner's the oldest of all.
    const strangers = [];
    for (let i = 0; i < 2 * MAX_WATCH_SOCKETS; i++) strangers.push(await watchSocket(mailbox));
    // The holder's socket is still held, and still told of what arrives.
    held.send(WATCH_PING);
    expect(await held.next()).toBe(WATCH_PONG);
    const sealed = await writerSubmission(mailbox.world, Date.now());
    const sent = (await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).body;
    expect(await held.wake()).toEqual({ seq: sent.seq });
    for (const s of [...strangers, held])
      try {
        s.close();
      } catch {
        // Closed by the relay already.
      }
  });
});

/** Wait for `check` to hold, a little at a time. */
async function until(check: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !(await check()); await new Promise((r) => setTimeout(r, 50)))
    if (Date.now() > end) throw new Error('Timed out.');
}

describe('the owner’s Builder', () => {
  it('holds the lease, is woken by the socket, and takes, acknowledges and replies to what arrives', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const client = createMailboxClient({
      relay: ORIGIN,
      mailboxId: mailbox.world.mailboxId,
      owner: mailbox.world.owner.signing,
      transport: relayTransport(relay)
    });
    expect(await client.create(mailbox.world.owner.publicKey)).toBe('exists');
    const { lease } = await client.acquireLease(newId());
    const woken: number[] = [];
    const socket = client.watch(lease, { wake: (seq) => woken.push(seq), closed: () => undefined });
    await until(() => woken.length === 1);
    expect(woken).toEqual([0]);
    const sealed = await writerSubmission(mailbox.world, Date.now());
    const sent = (await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).body;
    await until(() => woken.includes(sent.seq));
    const page = await client.list(0);
    expect(page.items.map((r) => r.messageId)).toEqual([sealed.envelope.context.submissionId]);
    const message = await client.fetchMessage(sent.seq);
    expect(message.receipt).toEqual(page.items[0]);
    // The renewed lease acknowledges it; the one it replaced never can.
    const renewed = (await client.renewLease(lease)).lease;
    await expect(client.ack(lease, page.items[0])).rejects.toMatchObject({ code: 'stale_lease', status: 409 });
    await client.ack(renewed, page.items[0]);
    expect((await client.list(0)).items).toEqual([]);
    socket.close();
    await client.releaseLease(renewed);
  });

  it('takes an answer from something on the way at a 5xx, too large or not JSON, as the connection’s trouble', async () => {
    const mailbox = await newMailbox(relay);
    const answering = (status: number, body: string) =>
      createMailboxClient({
        relay: ORIGIN,
        mailboxId: mailbox.world.mailboxId,
        owner: mailbox.world.owner.signing,
        transport: { ...relayTransport(relay), fetch: async () => new Response(body, { status }) }
      });
    const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
    await expect(answering(502, huge).list(0)).rejects.toMatchObject({ code: 'network', status: 502 });
    await expect(answering(502, '<html>Bad gateway</html>').list(0)).rejects.toMatchObject({ code: 'network', status: 502 });
    // Anything else that is not the relay's answer is a fault in what came back.
    await expect(answering(418, huge).list(0)).rejects.toMatchObject({ code: 'protocol', status: 418 });
  });

  it('syncs a writer’s submission into the project, signed and on the disk before it is acknowledged, and only once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-editorial-sync-'));
    try {
      const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
      mkdirSync(join(root, 'userData'));
      const copy = { projectId: 'p_site', dir: join(root, 'site') };
      mkdirSync(copy.dir);
      writeFileSync(join(copy.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: copy.projectId }));
      const ownerKeys = await newOwnerKeys();
      const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
      await keys.enroll(copy, { mailboxId, relay: ORIGIN, owner: ownerKeys });
      const owner = (await keys.authority(copy))!.owner;
      const world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner });
      expect(world.mailboxId).toBe(mailboxId);
      const mailbox = new Mailbox(relay, world);
      const stored = (who: 'writer' | 'editor', registration: StoredGrant['registration']): StoredGrant => ({
        registration,
        briefs: who === 'writer' ? [world.brief] : [],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST
      });
      const staging = createEditorialStaging(copy.dir);
      const events: SyncEvent[] = [];
      const start = () =>
        startMailboxSync({
          copy,
          keys,
          staging,
          stage: (incoming) =>
            stageSubmission(
              { keys, spoolRoot: join(root, 'userData', 'editorial-spool'), sanitize: sanitizeContributorPicture },
              copy,
              incoming
            ),
          client: (a) =>
            createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: relayTransport(relay) }),
          event: (e) => events.push(e),
          backoff: () => 50,
          log: (m) => console.warn(m)
        });
      // It makes the mailbox at the relay first, as the owner's keys say.
      let sync = start();
      await until(() => sync.holding);
      expect((await keys.authority(copy))!.provisioned).toBe(true);
      for (const who of ['writer', 'editor'] as const) {
        // The very registration the relay is given is the one the owner keeps.
        const link = await mailbox.register(who);
        await keys.putGrant(copy, stored(who, link.registration));
        expect((await mailbox.claim(link.fragment, world[who].device)).status).toBe(201);
      }

      const sealed = await writerSubmission(world, Date.now());
      const sent = (await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).body;
      const ref = { mailboxId, submissionId: sealed.envelope.context.submissionId };
      await until(() => events.some((e) => e.kind === 'submission'));
      // Staged whole, with the owner's signed record of the delivery, and only then let go at the relay.
      const delivery = (await staging.delivery({ mailboxId, kind: 'submission', messageId: ref.submissionId }))!;
      expect(delivery.relay).toMatchObject({ seq: sent.seq, digest: await submissionDigest(sealed.envelope) });
      expect(await verifyDelivery(owner.signing.publicKey, delivery)).toBe(true);
      expect((await staging.trustedProposal(ref, owner.signing.publicKey))?.proposal.body).toMatchObject({ target: 'entry' });
      expect(await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).toMatchObject({ status: 404 });
      // The device it learned is the grant's from now on.
      const writer = (await keys.authority(copy))!.grants.find((g) => g.registration.header.grant.grantId === world.writer.scope.grantId)!;
      expect(writer.deviceKey).toBe(world.writer.device.publicKey);
      expect(writer.claimedBefore).toBeGreaterThan(0);

      // The Editor's decision about it is kept against it, and the owner's reply goes out once, as the bytes kept.
      const review = await decisionAbout(world, sealed.envelope, 'editor', Date.now());
      expect((await mailbox.as('editor', 'decisions', { envelope: review.envelope, body: frames64(review.body) })).status).toBe(201);
      await until(() => events.some((e) => e.kind === 'review'));
      const kept = await staging.delivery({ mailboxId, kind: 'decision', messageId: review.envelope.context.decisionId });
      expect(kept?.review).toMatchObject({ decision: 'request-changes' });
      const reply = await keepReply(staging, (await keys.authority(copy))!, delivery, writer, { v: 1, decision: 'accept' }, Date.now());
      sync.wake();
      await until(async () => !!(await staging.sent({ mailboxId, decisionId: reply.envelope.context.decisionId })));

      // A second opening, after the first let go, takes nothing twice: the relay holds nothing more, and nothing is staged again.
      await sync.stop();
      const before = events.length;
      sync = start();
      await until(() => sync.holding);
      await new Promise((r) => setTimeout(r, 300));
      expect(events.slice(before).filter((e) => e.kind !== 'refused' && e.kind !== 'holding')).toEqual([]);
      await sync.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves a revoked grant’s submission at the relay, and goes on to the next', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-editorial-sync-'));
    try {
      const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
      mkdirSync(join(root, 'userData'));
      const copy = { projectId: 'p_site', dir: join(root, 'site') };
      mkdirSync(copy.dir);
      writeFileSync(join(copy.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: copy.projectId }));
      const ownerKeys = await newOwnerKeys();
      const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
      await keys.enroll(copy, { mailboxId, relay: ORIGIN, owner: ownerKeys });
      const owner = (await keys.authority(copy))!.owner;
      const world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner });
      const mailbox = new Mailbox(relay, world);
      expect((await mailbox.create()).status).toBe(201);
      await keys.markProvisioned(copy);
      const link = await mailbox.register('writer');
      await keys.putGrant(copy, {
        registration: link.registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST
      });
      expect((await mailbox.claim(link.fragment, world.writer.device)).status).toBe(201);
      const first = await writerSubmission(world, Date.now());
      const sent = (await mailbox.as('writer', 'submissions', { envelope: first.envelope, body: frames64(first.body) })).body;
      // Revoked here before the relay knows: the sync goes by the owner's word.
      await keys.updateGrant(copy, world.writer.scope.grantId, 1, (g) => void (g.revoked = true));
      const staging = createEditorialStaging(copy.dir);
      const events: SyncEvent[] = [];
      const sync = startMailboxSync({
        copy,
        keys,
        staging,
        stage: (incoming) =>
          stageSubmission(
            { keys, spoolRoot: join(root, 'userData', 'editorial-spool'), sanitize: sanitizeContributorPicture },
            copy,
            incoming
          ),
        client: (a) =>
          createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: relayTransport(relay) }),
        event: (e) => events.push(e),
        backoff: () => 50
      });
      await until(() => events.some((e) => e.kind === 'refused'));
      expect(events.filter((e) => e.kind !== 'holding')).toEqual([
        { kind: 'refused', seq: sent.seq, reason: 'The message is from a grant that was revoked.' }
      ]);
      expect(await staging.list()).toEqual([]);
      expect((await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).status).toBe(200);
      // And the relay is told of the revocation, until it has it: the writer can send nothing more.
      await until(async () => !!(await keys.authority(copy))!.grants[0].revokeConfirmed);
      const second = await writerSubmission(world, Date.now());
      expect((await mailbox.as('writer', 'submissions', { envelope: second.envelope, body: frames64(second.body) })).status).toBe(403);
      await sync.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('a reissued grant (#4344)', () => {
  it('takes in, for review, what the generation it replaced sent before the relay had the new one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-editorial-sync-'));
    try {
      const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
      mkdirSync(join(root, 'userData'));
      const copy = { projectId: 'p_site', dir: join(root, 'site') };
      mkdirSync(copy.dir);
      writeFileSync(join(copy.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: copy.projectId }));
      const ownerKeys = await newOwnerKeys();
      const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
      await keys.enroll(copy, { mailboxId, relay: ORIGIN, owner: ownerKeys });
      const owner = (await keys.authority(copy))!.owner;
      const world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner });
      const mailbox = new Mailbox(relay, world);
      expect((await mailbox.create()).status).toBe(201);
      await keys.markProvisioned(copy);
      const link = await mailbox.register('writer');
      const trusted = { autoAccept: true, autoDeploy: null };
      await keys.putGrant(copy, {
        registration: link.registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: trusted
      });
      expect((await mailbox.claim(link.fragment, world.writer.device)).status).toBe(201);
      const first = await writerSubmission(world, Date.now());
      const sent = (await mailbox.as('writer', 'submissions', { envelope: first.envelope, body: frames64(first.body) })).body;

      // Reissued before Builder took it in, and the relay has the new generation: the old link sends nothing more.
      const grantId = world.writer.scope.grantId;
      const next = await newLink(world, {
        ...world.writer.invitation,
        grant: { ...world.writer.invitation.grant, scope: { ...world.writer.scope, generation: 2 } }
      });
      await keys.putGrant(copy, {
        registration: next.registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST
      });
      const ownerClient = createMailboxClient({ relay: ORIGIN, mailboxId, owner: owner.signing, transport: relayTransport(relay) });
      await ownerClient.register({ registration: next.registration, sealed: next.sealed });
      const late = await writerSubmission(world, Date.now());
      expect((await mailbox.as('writer', 'submissions', { envelope: late.envelope, body: frames64(late.body) })).status).not.toBe(201);

      const staging = createEditorialStaging(copy.dir);
      const events: SyncEvent[] = [];
      const sync = startMailboxSync({
        copy,
        keys,
        staging,
        stage: (incoming) =>
          stageSubmission(
            { keys, spoolRoot: join(root, 'userData', 'editorial-spool'), sanitize: sanitizeContributorPicture },
            copy,
            incoming
          ),
        client: (a) =>
          createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: relayTransport(relay) }),
        event: (e) => events.push(e),
        backoff: () => 50
      });
      await until(() => events.some((e) => e.kind === 'submission' || e.kind === 'refused'));
      expect(events.filter((e) => e.kind !== 'holding')).toEqual([
        { kind: 'submission', submissionId: first.envelope.context.submissionId }
      ]);
      const ref = { mailboxId, submissionId: first.envelope.context.submissionId };
      expect((await staging.trustedProposal(ref, owner.signing.publicKey))?.proposal.context).toMatchObject({ grantId, generation: 1 });
      expect((await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).status).toBe(404);
      // The device that sent it is kept with the generation it came under; the new one waits for its own claim.
      const kept = (await keys.authority(copy))!.grants[0];
      expect(kept).toMatchObject({ deviceKey: null, policy: NO_TRUST });
      expect(kept.retired?.[0]).toMatchObject({ deviceKey: world.writer.device.publicKey });
      expect(kept.retired?.[0].claimedBefore).toBeGreaterThan(0);
      await sync.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('an acknowledgement that never reached the relay', () => {
  /**
   * One submission synced while something goes wrong on the way: `lost`, the first acknowledgement never reaches the
   * relay; `removed`, that, and the staged proposal is taken out of the folder as the re-delivery is synced to disk;
   * `busy`, the first fetch of the message is answered by something on the way with a 429 that is not JSON.
   */
  async function syncWith(mode: 'lost' | 'removed' | 'busy') {
    const root = mkdtempSync(join(tmpdir(), 'so-editorial-sync-'));
    try {
      const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
      mkdirSync(join(root, 'userData'));
      const copy = { projectId: 'p_site', dir: join(root, 'site') };
      mkdirSync(copy.dir);
      writeFileSync(join(copy.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: copy.projectId }));
      const ownerKeys = await newOwnerKeys();
      const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
      await keys.enroll(copy, { mailboxId, relay: ORIGIN, owner: ownerKeys });
      const owner = (await keys.authority(copy))!.owner;
      const world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner });
      const mailbox = new Mailbox(relay, world);
      expect((await mailbox.create()).status).toBe(201);
      await keys.markProvisioned(copy);
      const link = await mailbox.register('writer');
      await keys.putGrant(copy, {
        registration: link.registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST
      });
      expect((await mailbox.claim(link.fragment, world.writer.device)).status).toBe(201);
      const sealed = await writerSubmission(world, Date.now());
      const sent = (await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).body;
      const ref = { mailboxId, submissionId: sealed.envelope.context.submissionId, payloadDigest: sent.digest as string };
      const base = relayTransport(relay);
      let dropped = 0;
      let busy = 0;
      const asked: string[] = [];
      const transport: MailboxTransport = {
        ...base,
        fetch: async (url, init) => {
          const op = /\/(lease\/\w+|inbox\/ack)$/.exec(url)?.[1];
          if (op) asked.push(op);
          if (mode !== 'busy' && url.includes('inbox/ack') && !dropped++) throw new TypeError('fetch failed');
          if (mode === 'busy' && url.endsWith('inbox/fetch') && !busy++) return new Response('<html>Slow down</html>', { status: 429 });
          return base.fetch(url, init);
        }
      };
      const kept = createEditorialStaging(copy.dir);
      let removed = false;
      const staging: typeof kept = {
        ...kept,
        settle: async () => {
          await kept.settle();
          if (mode !== 'removed' || dropped !== 1 || removed) return;
          removed = true;
          const proposals = join(copy.dir, '.siteorigin', 'editorial', 'proposals');
          for (const slot of readdirSync(proposals)) rmSync(join(proposals, slot, 'proposal.json'));
        }
      };
      let staged = 0;
      const refused: string[] = [];
      const sync = startMailboxSync({
        copy,
        keys,
        staging,
        stage: (incoming) => {
          staged++;
          return stageSubmission(
            { keys, spoolRoot: join(root, 'userData', 'editorial-spool'), sanitize: sanitizeContributorPicture },
            copy,
            incoming
          );
        },
        client: (a) => createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport }),
        event: (e) => void (e.kind === 'refused' && refused.push(e.reason)),
        backoff: () => 50
      });
      const atRelay = async () => (await mailbox.as('owner', 'inbox/fetch', { seq: sent.seq })).status !== 404;
      await until(async () => !(await atRelay()) || refused.length > 0);
      const result = { dropped, busy, staged, refused, asked, atRelay: await atRelay(), files: await kept.stagedFiles(ref), removed };
      await sync.stop();
      return result;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('is made again from the owner’s signed record of what was kept, staging nothing twice', async () => {
    const r = await syncWith('lost');
    expect(r.atRelay).toBe(false);
    expect(r.dropped).toBe(2);
    expect(r.staged).toBe(1);
    // A lease taken is renewed at once, so its time is known before anything is acknowledged with it.
    expect(r.asked.slice(0, 2)).toEqual(['lease/acquire', 'lease/renew']);
    expect(r.asked.indexOf('inbox/ack')).toBeGreaterThan(1);
  });

  it('is never made for files no longer kept as they were signed for: the delivery is taken in again', async () => {
    const r = await syncWith('removed');
    expect(r.removed).toBe(true);
    // Checked again right before the relay was told: taken in again, and let go only once it was kept again.
    expect(r.staged).toBe(2);
    expect(r.refused).toEqual([]);
    expect(r.atRelay).toBe(false);
    expect(r.files).not.toBeNull();
  });

  it('takes a busy answer from something on the way as passing trouble, never the message’s', async () => {
    const r = await syncWith('busy');
    expect(r.busy).toBeGreaterThan(0);
    expect(r.refused).toEqual([]);
    expect(r.atRelay).toBe(false);
    expect(r.staged).toBe(1);
  });
});

describe('a grant the owner issued while the relay could not be reached', () => {
  it('is registered by the sync, the very registration kept, and its link can then be claimed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-editorial-sync-'));
    try {
      const keys = createEditorialKeyStore(() => join(root, 'userData', 'editorial-keys.json'));
      mkdirSync(join(root, 'userData'));
      const copy = { projectId: 'p_site', dir: join(root, 'site') };
      mkdirSync(copy.dir);
      writeFileSync(join(copy.dir, 'siteorigin.project.json'), JSON.stringify({ projectId: copy.projectId }));
      const ownerKeys = await newOwnerKeys();
      const mailboxId = await mailboxIdForKeys({ encryptionKey: ownerKeys.encryption.publicKey, signingKey: ownerKeys.signing.publicKey });
      await keys.enroll(copy, { mailboxId, relay: ORIGIN, owner: ownerKeys });
      const owner = (await keys.authority(copy))!.owner;
      const world = await makeWorld({ now: Date.now(), certified: true, writerRole: 'author', owner });
      const mailbox = new Mailbox(relay, world);
      // Kept with its sealed invitation, never sent: the link cannot be claimed yet.
      const link = await newLink(world, world.writer.invitation);
      await keys.putGrant(copy, {
        registration: link.registration,
        briefs: [world.brief],
        deviceKey: null,
        claimedBefore: null,
        revoked: false,
        policy: NO_TRUST,
        unregistered: link.sealed
      });
      const sync = startMailboxSync({
        copy,
        keys,
        staging: createEditorialStaging(copy.dir),
        stage: async () => ({ status: 'conflict' }),
        client: (a) =>
          createMailboxClient({ relay: a.relay, mailboxId: a.mailboxId, owner: a.owner.signing, transport: relayTransport(relay) }),
        event: () => {},
        backoff: () => 50
      });
      await until(async () => !(await keys.authority(copy))!.grants[0].unregistered);
      expect((await mailbox.claim(link.fragment, world.writer.device)).status).toBe(201);
      await sync.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** An Editor's decision about `subject`, as the `decisions` operation takes it. */
async function decisionFrames(mailbox: Mailbox, subject: SubmissionEnvelope) {
  const decision = await decisionAbout(mailbox.world, subject, 'editor', Date.now());
  return { envelope: decision.envelope, body: frames64(decision.body) };
}

/** One upload on the relay: the sealed submission and its photos, and the upload its envelope opened. */
interface Upload {
  sealed: Awaited<ReturnType<typeof photoSubmission>>['sealed'];
  photos: Awaited<ReturnType<typeof photoSubmission>>['photos'];
  status: UploadStatus;
  ref: { submissionId: string; uploadId: string };
}

/** Open an upload as the mailbox's writer, for PNG photos of these sizes: by default one of two chunks and one of one. */
async function openUpload(mailbox: Mailbox, sizes: readonly number[] = [CHUNK_BYTES + 1000, 2000]): Promise<Upload> {
  const { sealed, photos } = await photoSubmission(mailbox.world, Date.now(), sizes);
  const opened = await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) });
  expect(opened.status).toBe(202);
  const status = opened.body as UploadStatus;
  return { sealed, photos, status, ref: { submissionId: status.submissionId, uploadId: status.uploadId } };
}

const attachmentOf = (u: Upload, attachment: number) => u.sealed.envelope.attachments[attachment].attachmentId;

function sendChunk(mailbox: Mailbox, u: Upload, attachment: number, index: number, frame: Bytes = u.sealed.attachments[attachment][index]) {
  return mailbox.as('writer', 'submissions/chunk', {
    ...u.ref,
    attachmentId: attachmentOf(u, attachment),
    index,
    frame: toBase64Url(frame)
  });
}

async function sendAll(mailbox: Mailbox, u: Upload): Promise<void> {
  for (const [attachment, frames] of u.sealed.attachments.entries())
    for (let index = 0; index < frames.length; index++) expect((await sendChunk(mailbox, u, attachment, index)).status).toBe(200);
}

/** The bucket's keys for one upload under `prefix`. */
async function uploadKeys(relay: Relay, prefix: 'staging/' | 'committed/', u: Upload): Promise<string[]> {
  return (await relay.blobKeys(prefix)).filter((key) => key.split('/')[2] === u.ref.uploadId);
}

/** Wait until the bucket holds `count` keys for one upload under `prefix`: deletions other than an ACK's run by alarm. */
async function settleKeys(relay: Relay, prefix: 'staging/' | 'committed/', u: Upload, count: number): Promise<string[]> {
  let keys: string[] = [];
  for (const until = Date.now() + 8000; Date.now() < until; await new Promise((resolve) => setTimeout(resolve, 100))) {
    keys = await uploadKeys(relay, prefix, u);
    if (keys.length === count) break;
  }
  return keys;
}

describe('attachments', () => {
  it('go up chunk by chunk under staging/, are checked whole on commit, and come down to the owner and the Editor it names', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const { world } = mailbox;
    const u = await openUpload(mailbox);
    expect(u.status.missing).toEqual([
      { attachmentId: attachmentOf(u, 0), indices: [0, 1] },
      { attachmentId: attachmentOf(u, 1), indices: [0] }
    ]);
    // Its whole room was reserved when it opened: every byte of every frame it will send, attachments included.
    const reserved = Number((await relay.mailboxRows(MAILBOX, world.mailboxId, 'SELECT cipher_bytes FROM uploads'))[0].cipher_bytes);
    const sent = [u.sealed.body, ...u.sealed.attachments].flat().reduce((n, frame) => n + frame.length, 0);
    expect(reserved).toBe(submissionCipherBytes(u.sealed.envelope));
    expect(reserved).toBeGreaterThanOrEqual(sent);
    await sendAll(mailbox, u);
    expect(await uploadKeys(relay, 'staging/', u)).toHaveLength(3);
    // Nothing reaches the owner until it is committed.
    expect((await mailbox.as('owner', 'inbox/list', { after: 0 })).body.items).toEqual([]);
    const committed = await mailbox.as('writer', 'submissions/commit', u.ref);
    expect(committed).toMatchObject({ status: 201, body: { kind: 'submission', messageId: u.ref.submissionId } });
    expect(await mailbox.as('writer', 'submissions/commit', u.ref)).toMatchObject({ status: 200, body: committed.body });
    // Its chunks are deleted, and each photo is one object under committed/.
    expect(await settleKeys(relay, 'staging/', u, 0)).toEqual([]);
    expect(await uploadKeys(relay, 'committed/', u)).toHaveLength(2);

    // The owner reads its envelope and every chunk over HTTPS, and opens the photos.
    const seq = committed.body.seq;
    const message = (await mailbox.as('owner', 'inbox/fetch', { seq })).body;
    const frames: Bytes[][] = [];
    for (const a of u.sealed.envelope.attachments) {
      const chunks: Bytes[] = [];
      for (let index = 0; index < a.totalChunks; index++) {
        const read = await mailbox.as('owner', 'inbox/chunk', { seq, attachmentId: a.attachmentId, index });
        expect(read.status).toBe(200);
        chunks.push(fromBase64Url(read.body.frame)!);
      }
      frames.push(chunks);
    }
    const opened = await openSubmission(
      { envelope: message.envelope, body: message.body.map((f: string) => fromBase64Url(f)!), attachments: frames },
      {
        mailboxId: world.mailboxId,
        grant: world.writer.scope,
        deviceKey: world.writer.device.publicKey,
        ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
        brief: world.brief
      },
      world.owner.reader
    );
    if (!opened.ok) throw new Error(opened.problem);
    expect(opened.value.attachments.map((a) => a.bytes)).toEqual(u.photos.map((p) => p.bytes));
    // The Editor it names reads them too; the writer reads neither queue's.
    const place = { seq, attachmentId: attachmentOf(u, 1), index: 0 };
    expect((await mailbox.as('editor', 'review/chunk', place)).body.frame).toBe(toBase64Url(u.sealed.attachments[1][0]));
    expect((await mailbox.as('writer', 'inbox/chunk', place)).status).toBe(401);
    expect((await mailbox.as('writer', 'review/chunk', place)).status).toBe(403);
  });

  it('are refused for a link the owner gave no attached photos before any room is held, and its text still goes', async () => {
    const mailbox = await newMailbox(relay);
    const { world } = mailbox;
    const withPhotos = world.writer.invitation;
    const scope = { ...world.writer.scope, allowAttachments: false };
    world.writer.scope = scope;
    world.writer.invitation = { ...withPhotos, grant: { ...withPhotos.grant, scope } };
    expect((await mailbox.create()).status).toBe(201);
    expect((await mailbox.claim((await mailbox.register('writer')).fragment)).status).toBe(201);
    // Its own invitation never seals a photo; one sealed as though it took them is refused at the relay.
    await expect(photoSubmission(world, Date.now(), [2000])).rejects.toThrow(NO_ATTACHMENTS);
    const { sealed } = await photoSubmission({ ...world, writer: { ...world.writer, invitation: withPhotos } }, Date.now(), [2000]);
    expect(await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).toMatchObject({
      status: 422,
      body: { error: 'attachments_not_allowed' }
    });
    expect(await relay.mailboxRows(MAILBOX, world.mailboxId, 'SELECT upload_id FROM uploads')).toEqual([]);
    // Nor is any of the writer's allowance for uploads spent on it.
    expect(await relay.mailboxRows(MAILBOX, world.mailboxId, 'SELECT * FROM upload_admissions')).toEqual([]);
    const text = await writerSubmission(world, Date.now());
    expect((await mailbox.as('writer', 'submissions', { envelope: text.envelope, body: frames64(text.body) })).status).toBe(201);
  });

  it('resume after an interrupted upload, and let go of a chunk the bucket no longer holds as it arrived', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const u = await openUpload(mailbox);
    expect((await sendChunk(mailbox, u, 0, 0)).status).toBe(200);
    expect(await mailbox.as('writer', 'submissions/commit', u.ref)).toMatchObject({ status: 409, body: { error: 'upload_incomplete' } });
    // The writer's connection drops and the mailbox's object is evicted. Sending the envelope again says what is left.
    await relay.evictMailbox(MAILBOX, mailbox.world.mailboxId);
    const resumed = await mailbox.as('writer', 'submissions', { envelope: u.sealed.envelope, body: frames64(u.sealed.body) });
    expect(resumed).toMatchObject({
      status: 202,
      body: {
        uploadId: u.ref.uploadId,
        missing: [
          { attachmentId: attachmentOf(u, 0), indices: [1] },
          { attachmentId: attachmentOf(u, 1), indices: [0] }
        ]
      }
    });
    expect((await sendChunk(mailbox, u, 0, 1)).status).toBe(200);
    expect((await sendChunk(mailbox, u, 1, 0)).status).toBe(200);
    // A chunk changed in the bucket behind the mailbox's back fails the commit's check and is asked for again, alone.
    const [changed] = (await uploadKeys(relay, 'staging/', u)).filter((key) => key.split('/').slice(3, 5).join('/') === '0/1');
    const bytes = Uint8Array.from(u.sealed.attachments[0][1]);
    bytes[0] ^= 1;
    await relay.putBlob(changed, bytes);
    expect(await mailbox.as('writer', 'submissions/commit', u.ref)).toMatchObject({ status: 409, body: { error: 'upload_incomplete' } });
    expect(await mailbox.as('writer', 'submissions', { envelope: u.sealed.envelope, body: frames64(u.sealed.body) })).toMatchObject({
      status: 202,
      body: { missing: [{ attachmentId: attachmentOf(u, 0), indices: [1] }] }
    });
    expect((await sendChunk(mailbox, u, 0, 1)).status).toBe(200);
    expect((await mailbox.as('writer', 'submissions/commit', u.ref)).status).toBe(201);
    expect(await settleKeys(relay, 'staging/', u, 0)).toEqual([]);
    expect(await uploadKeys(relay, 'committed/', u)).toHaveLength(2);
  });

  it('are deleted from the bucket as soon as the owner acknowledges them, and a duplicate acknowledgement changes nothing', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const u = await openUpload(mailbox);
    await sendAll(mailbox, u);
    const receipt = (await mailbox.as('writer', 'submissions/commit', u.ref)).body;
    expect(await uploadKeys(relay, 'committed/', u)).toHaveLength(2);
    const lease = (await mailbox.as('owner', 'lease/acquire', { holderId: newId() })).body.lease;
    const ack = { lease, seq: receipt.seq, messageId: receipt.messageId, digest: receipt.digest };
    expect((await mailbox.as('owner', 'inbox/ack', ack)).status).toBe(204);
    expect(await uploadKeys(relay, 'committed/', u)).toEqual([]);
    expect((await mailbox.as('owner', 'inbox/ack', ack)).status).toBe(204);
    expect((await mailbox.as('owner', 'inbox/chunk', { seq: receipt.seq, attachmentId: attachmentOf(u, 1), index: 0 })).status).toBe(404);
    expect(await mailbox.relay.mailboxRows(MAILBOX, mailbox.world.mailboxId, 'SELECT key FROM blob_deletions')).toEqual([]);
  });

  it('are never served past their submission’s 30 days, whatever the bucket still holds, and are deleted then', async () => {
    const mailbox = await (await newMailbox(relay)).enrolled();
    const u = await openUpload(mailbox);
    await sendAll(mailbox, u);
    const receipt = (await mailbox.as('writer', 'submissions/commit', u.ref)).body;
    const place = { seq: receipt.seq, attachmentId: attachmentOf(u, 0), index: 1 };
    expect((await mailbox.as('owner', 'inbox/chunk', place)).status).toBe(200);
    // Thirty days pass: the submission's deadline, as the mailbox holds it, is now. The bucket's rule has not run.
    const past = Date.now() - 1;
    await relay.mailboxRows(MAILBOX, mailbox.world.mailboxId, `UPDATE messages SET expires_at = ${past} WHERE seq = ${receipt.seq}`);
    await relay.mailboxRows(MAILBOX, mailbox.world.mailboxId, `UPDATE receipts SET expires_at = ${past} WHERE seq = ${receipt.seq}`);
    expect(await uploadKeys(relay, 'committed/', u)).toHaveLength(2);
    expect(await mailbox.as('owner', 'inbox/chunk', place)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect((await mailbox.as('editor', 'review/chunk', place)).status).toBe(404);
    // The mailbox deletes them itself, by its alarm, without waiting for the bucket's rule.
    expect(await settleKeys(relay, 'committed/', u, 0)).toEqual([]);
  });

  it('are refused by a relay without the bucket, which still takes submissions with none', async () => {
    const bare = await startRelay({}, configWithoutBlobs());
    try {
      const mailbox = await (await newMailbox(bare)).enrolled();
      const { sealed } = await photoSubmission(mailbox.world, Date.now(), [2000]);
      expect(await mailbox.as('writer', 'submissions', { envelope: sealed.envelope, body: frames64(sealed.body) })).toMatchObject({
        status: 422,
        body: { error: 'attachments_unsupported' }
      });
      const ref = { submissionId: sealed.envelope.context.submissionId, uploadId: newId() };
      const chunk = {
        ...ref,
        attachmentId: sealed.envelope.attachments[0].attachmentId,
        index: 0,
        frame: toBase64Url(sealed.attachments[0][0])
      };
      expect(await mailbox.as('writer', 'submissions/chunk', chunk)).toMatchObject({
        status: 422,
        body: { error: 'attachments_unsupported' }
      });
      expect(await mailbox.as('writer', 'submissions/commit', ref)).toMatchObject({
        status: 422,
        body: { error: 'attachments_unsupported' }
      });
      const plain = await writerSubmission(mailbox.world, Date.now());
      const queued = await mailbox.as('writer', 'submissions', { envelope: plain.envelope, body: frames64(plain.body) });
      expect(queued.status).toBe(201);
      const place = { seq: queued.body.seq, attachmentId: chunk.attachmentId, index: 0 };
      expect(await mailbox.as('owner', 'inbox/chunk', place)).toMatchObject({ status: 404, body: { error: 'not_found' } });
      expect(await mailbox.as('editor', 'review/chunk', place)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    } finally {
      await bare.dispose();
    }
  }, 60_000);
});
