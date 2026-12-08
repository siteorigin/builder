/**
 * The Review Inbox's whole offline round trip (#4345), against the relay in Cloudflare's local simulator: the owner
 * makes links in Builder (one with an Editor who reviews the writer's work) and closes the project; the writer's
 * browser claims its link and sends a new entry with a photo, a new legal page and a rewrite of a page's copy, and the
 * Editor recommends one; Builder opens the project again, takes everything in, and the owner asks for changes, takes
 * the revision, accepts and approves (publishing), and the relay deletes each message's ciphertext once acknowledged.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';
import type { EditOperation } from '@shared/ops';
import type { Brief, DecisionBody, DocumentPageBrief, EntryBrief, PageCopyBrief, SubmissionBody } from '@shared/editorial/briefs';
import type { InvitationPayload } from '@shared/editorial/briefs';
import type { GrantRegistration } from '@shared/editorial/wire';
import type { ReviewInbox } from '@shared/editorial/review';
import { fromBase64Url, newId, toBase64Url } from '@shared/editorial/bytes';
import { deriveBootstrapKeys, openInvitation, parseFragment, signDeviceClaim } from '@shared/editorial/bootstrap';
import {
  openDecision,
  recipientKeyId,
  sealDecision,
  sealSubmission,
  submissionDigest,
  type SealedSubmission
} from '@shared/editorial/envelope';
import { importHpkePrivateKey } from '@shared/editorial/hpke';
import {
  CLAIM_CHALLENGE_SCHEMA,
  CLAIM_RESPONSE_SCHEMA,
  INVITE_RESPONSE_SCHEMA,
  mailboxOrigin,
  RECEIPT_SCHEMA,
  UPLOAD_STATUS_SCHEMA
} from '@shared/editorial/mailbox';
import { generateSigningKeyPair, signingKeyId, type SigningKeyPair } from '@shared/editorial/signatures';
import { z } from 'zod';
import { MailboxClient } from '../../relay/writer/api';
import { relayTransport } from './mailbox-fixtures';
import { ORIGIN, randomAddress, startRelay, type Relay } from './relay-harness';

const env = vi.hoisted(() => ({ userData: '' }));

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new InlineMediaWorker() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { importImageBytes, importPackageImage } = await import('../../src/main/project/assets');
const { createStarterState } = await import('@catalogue/starters');
const { isDraftEntry } = await import('@shared/collections');
const { contributorTargets } = await import('../../src/main/editorial/invite');
const { EditorialService } = await import('../../src/main/controller/editorial');
const { acceptedPageId } = await import('../../src/main/editorial/apply-pages');
const { createEditorialStaging } = await import('../../src/main/editorial/staging');
const { editorialEntryId } = await import('../../src/main/editorial/entries');
const { documentPageRegions, pageCopySlots, placeId } = await import('@engine/editorial-pages');
type Session = InstanceType<typeof ProjectSession>;
type Service = InstanceType<typeof EditorialService>;

vi.setConfig({ testTimeout: 120_000 });

let relay: Relay;
beforeAll(async () => {
  relay = await startRelay();
});
afterAll(() => relay?.dispose());

const dirs: string[] = [];
const open = new Set<Session>();
/** Whether an AI run is under way, as the controller's host says. */
let aiBusy = false;
const sessions: Session[] = [];
const services: Service[] = [];
afterEach(async () => {
  // Idle again, however the test ended.
  aiBusy = false;
  // Stopped whatever an assertion left running, before the folders it reads go.
  for (const service of services.splice(0)) await service.closed().catch(() => undefined);
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  open.clear();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

async function until<T>(check: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error('Timed out.');
  }
}

/** The owner's Builder: the editorial service over the relay simulator, reading and writing the project's own files. */
function builder(changed: () => void = () => {}): Service {
  const never = async (): Promise<never> => {
    throw new Error('Not in this test.');
  };
  const service = new EditorialService({
    userData: () => env.userData,
    stillOpen: (s) => open.has(s as Session),
    aiBusy: () => aiBusy,
    importImage: (s, name, bytes, known) => importImageBytes(s.dir, name, bytes, known),
    importPicture: (s, image, known) => importPackageImage(s.dir, image, known),
    serialImport: (fn) => fn(),
    baseline: async () => ({ reason: 'Not in this test.' }),
    publishEditorial: never,
    relay: async () => ({ ok: true, url: ORIGIN, source: 'env' }),
    publishTarget: async () => null,
    transport: relayTransport(relay),
    reviewChanged: changed,
    log: () => {}
  });
  services.push(service);
  return service;
}

/** The writer's and the Editor's browsers: the mailbox's own client, reaching the simulator. */
function browserClient(mailboxId: string): MailboxClient {
  return new MailboxClient(
    mailboxOrigin(ORIGIN),
    mailboxId,
    (input, init) =>
      relay.fetch(String(input), {
        method: init?.method,
        headers: { ...(init?.headers as Record<string, string>), 'cf-connecting-ip': randomAddress() },
        body: init?.body as string
      }) as unknown as Promise<Response>
  );
}

interface Holder {
  client: MailboxClient;
  invitation: InvitationPayload;
  registration: GrantRegistration;
  device: SigningKeyPair;
  identity: { grantId: string; generation: number; deviceKeyId: string; device: SigningKeyPair };
}

/** A browser opening a link and claiming it, as the writer's page does (relay/writer/claim.ts). */
async function claim(url: string): Promise<Holder> {
  const fragment = url.slice(url.indexOf('#') + 1);
  const mailboxId = new URL(url).pathname.split('/').filter(Boolean).pop()!;
  const client = browserClient(mailboxId);
  const keys = await deriveBootstrapKeys(parseFragment(fragment)!, mailboxId);
  const opened = await client.call('invites/open', { lookupId: keys.lookupId }, INVITE_RESPONSE_SCHEMA);
  if (!opened.ok) throw new Error(`invites/open: ${opened.error}`);
  const invitation = await openInvitation(fragment, opened.body.registration.header, opened.body.sealed);
  if (!invitation) throw new Error('The invitation did not open.');
  const device = await generateSigningKeyPair();
  const challenge = await client.call('invites/challenge', { lookupId: keys.lookupId }, CLAIM_CHALLENGE_SCHEMA);
  if (!challenge.ok) throw new Error(`invites/challenge: ${challenge.error}`);
  const signed = await signDeviceClaim(keys, device, { ...challenge.body, deviceKey: device.publicKey });
  const claimed = await client.call('invites/claim', signed, CLAIM_RESPONSE_SCHEMA);
  if (!claimed.ok) throw new Error(`invites/claim: ${claimed.error}`);
  const scope = invitation.payload.grant.scope;
  return {
    client,
    invitation: invitation.payload,
    registration: opened.body.registration,
    device,
    identity: { grantId: scope.grantId, generation: scope.generation, deviceKeyId: await signingKeyId(device.publicKey), device }
  };
}

/** Send a sealed submission as the writer's page does (relay/writer/outbox.ts send): its photos chunk by chunk. */
async function send(writer: Holder, sealed: SealedSubmission): Promise<number> {
  const opened = await writer.client.asDevice(
    writer.identity,
    'submissions',
    { envelope: sealed.envelope, body: sealed.body.map((f) => toBase64Url(f)) },
    z.union([RECEIPT_SCHEMA, UPLOAD_STATUS_SCHEMA])
  );
  if (!opened.ok) throw new Error(`submissions: ${opened.error}`);
  if ('seq' in opened.body) return opened.body.seq;
  const { uploadId } = opened.body;
  for (const { attachmentId, indices } of opened.body.missing) {
    const at = sealed.envelope.attachments.findIndex((a) => a.attachmentId === attachmentId);
    for (const index of indices) {
      const data = {
        submissionId: sealed.envelope.context.submissionId,
        uploadId,
        attachmentId,
        index,
        frame: toBase64Url(sealed.attachments[at][index])
      };
      const put = await writer.client.asDevice(writer.identity, 'submissions/chunk', data, UPLOAD_STATUS_SCHEMA);
      if (!put.ok) throw new Error(`submissions/chunk: ${put.error}`);
    }
  }
  const commit = await writer.client.asDevice(
    writer.identity,
    'submissions/commit',
    { submissionId: sealed.envelope.context.submissionId, uploadId },
    RECEIPT_SCHEMA
  );
  if (!commit.ok) throw new Error(`submissions/commit: ${commit.error}`);
  return commit.body.seq;
}

/**
 * The owner's answers as the writer's page reads them (relay/writer/outbox.ts refreshDecisions): listed for the link,
 * fetched, and each opened with the link's own key and checked as the owner's, about the submission it names.
 */
async function answers(writer: Holder, mailboxId: string, subjects: readonly SealedSubmission[]): Promise<Map<string, DecisionBody>> {
  const LIST = z.object({ items: z.array(z.object({ seq: z.number(), kind: z.string() }).loose()) }).loose();
  const MESSAGE = z.object({ envelope: z.any(), body: z.array(z.string()) }).loose();
  const scope = writer.invitation.grant.scope;
  const owner = writer.invitation.owner;
  const reader = await importHpkePrivateKey(fromBase64Url(writer.invitation.grantKey)!);
  const got = new Map<string, DecisionBody>();
  const page = await writer.client.asDevice(writer.identity, 'replies/list', { after: 0, limit: 50 }, LIST);
  if (!page.ok) throw new Error(`replies/list: ${page.error}`);
  for (const item of page.body.items) {
    if (item.kind !== 'decision') continue;
    const fetched = await writer.client.asDevice(writer.identity, 'replies/fetch', { seq: item.seq }, MESSAGE);
    if (!fetched.ok) throw new Error(`replies/fetch: ${fetched.error}`);
    const context = fetched.body.envelope.context;
    if (context.signer.kind !== 'owner') continue;
    const subject = subjects.find((x) => x.envelope.context.submissionId === context.subject.submissionId);
    if (!subject) throw new Error('A reply about a submission the writer never sent.');
    const opened = await openDecision(
      { envelope: fetched.body.envelope, body: fetched.body.body.map((f) => fromBase64Url(f)!) },
      {
        mailboxId,
        signerKey: owner.signingKey,
        subject: subject.envelope,
        ownerSigningKeyId: await signingKeyId(owner.signingKey),
        ownerKeyId: await recipientKeyId(owner.encryptionKey),
        subjectGrant: scope
      },
      { recipient: { kind: 'grant', grantId: scope.grantId, generation: scope.generation, keyId: scope.keyId }, keyPair: reader }
    );
    if (!opened.ok) throw new Error(`A reply did not open: ${opened.problem}`);
    got.set(context.subject.submissionId, opened.value.body);
  }
  return got;
}

const briefOf = <B extends Brief>(h: Holder, target: B['target']) =>
  h.invitation.assignments.find((a) => a.brief.target === target)!.brief as B;
const para = (text: string) => ({ type: 'p' as const, spans: [{ text }] });

async function jpeg(): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 120, b: 60 } } })
    .jpeg()
    .toBuffer();
  return new Uint8Array(bytes);
}

async function seal(
  writer: Holder,
  brief: Brief,
  body: Omit<SubmissionBody, 'v' | 'assignmentId' | 'baseDigest' | 'target'>,
  photos: Array<{ attachmentId: string; bytes: Uint8Array<ArrayBuffer> }> = []
) {
  return sealSubmission({
    invitation: writer.invitation,
    assignmentId: brief.assignmentId,
    device: writer.device,
    body: { v: 1, target: brief.target, assignmentId: brief.assignmentId, baseDigest: brief.baseDigest, ...body } as SubmissionBody,
    attachments: photos,
    now: Date.now()
  });
}

describe('the Review Inbox, offline end to end', () => {
  it('takes a writer’s entry, legal page and page copy, with an Editor’s word, and lands the owner’s decisions (#4345)', async () => {
    env.userData = temp('so-review-userdata-');
    const dir = temp('so-review-project-');
    const opening = async () => {
      const s = await ProjectSession.open(dir, 'test');
      open.add(s);
      sessions.push(s);
      return s;
    };
    // The project: a Stories collection beside the starter's pages.
    {
      const s = await ProjectSession.create(dir, createStarterState('business', 'Harbour', false));
      sessions.push(s);
      open.add(s);
      const r = await s.apply(
        {
          operations: [
            { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' } as EditOperation,
            { type: 'collection.create', collectionId: 'stories', name: 'Stories', route: '/stories/' } as EditOperation
          ]
        },
        { label: 'Set up', source: 'user' }
      );
      expect(r.ok).toBe(true);
    }
    let s = sessions[0];
    const copyPage = contributorTargets(s.state).copyPages[0];
    expect(copyPage).toBeDefined();

    // Mint the links in Builder: the writer's, naming an Editor who reviews it, and the Editor's own.
    let service = builder();
    await service.opened(s);
    await service.enable(s);
    await until(async () => {
      const v = await service.view(s, false);
      return v.state === 'bound' && v.provisioned;
    });
    const ref = await service.issue(s, {
      name: 'Sam Rivers',
      role: 'author',
      authorId: 'au_ana1',
      days: 7,
      allowAttachments: true,
      targets: [
        { kind: 'collection', collectionId: 'stories' },
        { kind: 'new-page', title: 'Privacy policy' },
        { kind: 'new-page', title: 'Terms of use' },
        { kind: 'new-page', title: 'Delivery' },
        { kind: 'page-copy', pageId: copyPage.id }
      ],
      instructions: 'Keep it short.',
      trust: { autoAccept: false, autoDeploy: null },
      reviewer: { name: 'Eve Editor' }
    });
    const view = await service.view(s, true);
    if (view.state !== 'bound') throw new Error('Not bound.');
    const editorLink = view.links.find((l) => l.role === 'editor')!;
    expect(editorLink).toMatchObject({ name: 'Eve Editor', assignments: [] });
    const writerUrl = await service.copyLink(s, ref);
    const editorUrl = await service.copyLink(s, { grantId: editorLink.grantId, generation: editorLink.generation });
    const mailboxId = new URL(writerUrl).pathname.split('/').filter(Boolean).pop()!;

    // Builder closes: what the writer sends waits at the relay.
    await service.closed();
    open.clear();
    await s.close();

    // The writer's browser: a new entry with a photo, three new pages and the page's copy rewritten.
    const writer = await claim(writerUrl);
    const editor = await claim(editorUrl);
    expect(writer.invitation.assignments.every((a) => a.reviewers.length === 1)).toBe(true);
    expect(editor.invitation.reviewing.map((b) => b.assignmentId)).toEqual(writer.invitation.assignments.map((a) => a.brief.assignmentId));

    const entryBrief = briefOf<EntryBrief>(writer, 'entry');
    const photo = { attachmentId: newId(), bytes: await jpeg() };
    const entry = await seal(
      writer,
      entryBrief,
      {
        note: 'The photo is mine.',
        attachments: [{ attachmentId: photo.attachmentId, mediaType: 'image/jpeg', name: 'harbour.jpg', bytes: photo.bytes.length }],
        draft: {
          ...structuredClone(entryBrief.snapshot),
          title: 'Harbour day',
          excerpt: 'Boats and bread.',
          body: [
            para('We went down to the harbour.'),
            { type: 'image', image: { source: { attachmentId: photo.attachmentId }, alt: 'Boats' } }
          ],
          featuredImage: { source: { attachmentId: photo.attachmentId }, alt: 'Boats' }
        }
      },
      [photo]
    );
    const pageOf = (title: string) =>
      writer.invitation.assignments
        .map((a) => a.brief)
        .find((b) => b.target === 'document-page' && b.snapshot.title === title) as DocumentPageBrief;
    const pageBrief = pageOf('Privacy policy');
    const legal = await seal(writer, pageBrief, {
      attachments: [],
      draft: {
        title: 'Privacy policy',
        routeHint: pageBrief.snapshot.routeHint,
        seo: { title: 'Privacy', description: 'How we use what you tell us.' },
        regions: pageBrief.snapshot.regions.map((r) => ({ regionId: r.regionId, blocks: [para('We keep only what we need.')] }))
      }
    });
    const termsBrief = pageOf('Terms of use');
    const terms = await seal(writer, termsBrief, {
      attachments: [],
      draft: {
        title: 'Terms of use',
        routeHint: termsBrief.snapshot.routeHint,
        seo: { title: 'Terms', description: 'What you agree to.' },
        regions: termsBrief.snapshot.regions.map((r) => ({ regionId: r.regionId, blocks: [para('Be kind to the bakers.')] }))
      }
    });
    const deliveryBrief = pageOf('Delivery');
    const delivery = await seal(writer, deliveryBrief, {
      attachments: [],
      draft: {
        title: 'Delivery',
        routeHint: deliveryBrief.snapshot.routeHint,
        seo: { title: 'Delivery', description: 'Where we bring bread.' },
        regions: deliveryBrief.snapshot.regions.map((r) => ({ regionId: r.regionId, blocks: [para('The whole harbour, by nine.')] }))
      }
    });
    const copyBrief = briefOf<PageCopyBrief>(writer, 'page-copy');
    const field = copyBrief.sections.flatMap((x) => x.fields).find((f) => f.kind === 'text' && typeof f.value === 'string')!;
    expect(field).toBeDefined();
    const copy = await seal(writer, copyBrief, {
      attachments: [],
      draft: { changes: [{ fieldId: field.fieldId, value: 'Fresh bread every morning' }] }
    });
    for (const sealed of [entry, legal, terms, delivery, copy]) await send(writer, sealed);

    // The Editor recommends the entry.
    const recommendation = await sealDecision({
      mailboxId,
      signer: { kind: 'grant', grantId: editor.identity.grantId, generation: editor.identity.generation, device: editor.device },
      subject: { submissionId: entry.envelope.context.submissionId, envelopeDigest: await submissionDigest(entry.envelope) },
      ownerKey: editor.invitation.owner.encryptionKey,
      writer: {
        grantId: writer.identity.grantId,
        generation: writer.identity.generation,
        encryptionKey: writer.registration.encryptionKey
      },
      body: { v: 1, decision: 'accept', feedback: 'Lovely, publish it.' }
    });
    const reviewed = await editor.client.asDevice(
      editor.identity,
      'decisions',
      { envelope: recommendation.envelope, body: recommendation.body.map((f) => toBase64Url(f)) },
      RECEIPT_SCHEMA
    );
    expect(reviewed.ok).toBe(true);
    const MAILBOX = mailboxOrigin(ORIGIN);
    const held = async () => (await relay.mailboxRows(MAILBOX, mailboxId, 'SELECT seq FROM messages')).length;
    expect(await held()).toBe(6);

    // Builder opens the project again: the sync takes everything in and the relay lets each go once acknowledged.
    s = await opening();
    let told = 0;
    service = builder(() => told++);
    await service.opened(s);
    await until(async () => {
      const got: ReviewInbox = await service.reviewList(s);
      return got.threads.length === 5 && got.threads.every((t) => t.rounds.length) ? got : null;
    });
    // Each submission's ciphertext, photo and all, is gone once Builder acknowledged it; the Editor's word stays only
    // for the writer to read, out of the owner's queue.
    const pending = async () => (await relay.mailboxRows(MAILBOX, mailboxId, 'SELECT seq FROM messages WHERE host_pending = 1')).length;
    await until(async () => (await pending()) === 0);
    expect(await held()).toBe(1);
    await until(async () => !(await relay.blobKeys()).length);
    expect(told).toBeGreaterThan(0);
    // Everything is taken in by now, the Editor's word with it.
    const inbox = await service.reviewList(s);
    expect(inbox.waiting).toEqual({ all: 5, entries: 1, pages: 4, byCollection: { stories: 1 } });
    const entryThread = inbox.threads.find((t) => t.target === 'entry')!;
    expect(entryThread).toMatchObject({ writer: { name: 'Sam Rivers', role: 'author' }, where: 'Stories', mode: 'create' });
    expect(entryThread.rounds[0]).toMatchObject({
      state: 'waiting',
      note: 'The photo is mine.',
      photos: 1,
      recommendations: [{ editor: 'Eve Editor', decision: 'accept', feedback: 'Lovely, publish it.' }]
    });

    // The entry: compared with where it started, its photo previewed as staged, then sent back for changes.
    const entryRef = entryThread.rounds[0].ref;
    const detail = await service.reviewDetail(s, entryRef);
    expect(detail).toMatchObject({
      compare: 'start',
      publishes: true,
      blocked: null,
      actions: ['accept-draft', 'approve', 'reject', 'request-changes']
    });
    expect(detail.sections.flatMap((x) => x.rows).find((r) => r.place === 'title')).toMatchObject({ changed: true });
    const media = await service.reviewMedia(s, entryRef, photo.attachmentId);
    expect(media.mediaType).toBe('image/jpeg');
    expect(media.bytes.length).toBeGreaterThan(0);
    expect(
      await service.reviewDecide(s, { ref: entryRef, action: 'request-changes', feedback: 'A line on the bakery, please.' })
    ).toMatchObject({
      status: 'done'
    });
    // The owner's answer waits at the relay for the writer, beside the Editor's.
    await until(async () => (await held()) === 2);
    expect((await service.reviewList(s)).threads.find((t) => t.key === entryThread.key)!.rounds[0].state).toBe('changes-requested');

    // The writer's revision, then accepted as a draft and approved, which publishes it.
    const revision = await seal(
      writer,
      entryBrief,
      {
        attachments: [{ attachmentId: photo.attachmentId, mediaType: 'image/jpeg', name: 'harbour.jpg', bytes: photo.bytes.length }],
        draft: {
          ...structuredClone(entryBrief.snapshot),
          title: 'Harbour day',
          excerpt: 'Boats and bread.',
          body: [para('We went down to the harbour.'), para('The bakery opens at seven.')],
          featuredImage: { source: { attachmentId: photo.attachmentId }, alt: 'Boats' }
        }
      },
      [photo]
    );
    await send(writer, revision);
    const second = await until(async () => {
      const t = (await service.reviewList(s)).threads.find((x) => x.key === entryThread.key)!;
      return t.rounds.length === 2 ? t : null;
    });
    expect(second.rounds.map((r) => r.state)).toEqual(['waiting', 'changes-requested']);
    // The revision's ciphertext and photo, gone once taken in, as the first's were.
    await until(async () => (await pending()) === 0);
    await until(async () => !(await relay.blobKeys()).length);
    // The first version is decided: only the latest one can be.
    expect(await service.reviewDecide(s, { ref: entryRef, action: 'approve' })).toMatchObject({ status: 'refused' });
    const latest = second.rounds[0].ref;
    expect(await service.reviewDecide(s, { ref: latest, action: 'accept-draft' })).toMatchObject({ status: 'done' });
    const entryId = editorialEntryId(latest);
    expect(s.state.collections.stories.entries[entryId]).toMatchObject({ title: 'Harbour day' });
    expect(isDraftEntry(s.state.collections.stories.entries[entryId])).toBe(true);
    expect((await service.reviewDetail(s, latest)).actions).toEqual(['approve', 'reject']);
    expect(await service.reviewDecide(s, { ref: latest, action: 'approve', publishes: true })).toMatchObject({ status: 'done' });
    const published = s.state.collections.stories.entries[entryId];
    expect(isDraftEntry(published)).toBe(false);
    // The photo is in the library now, placed as the entry's picture.
    const placed = JSON.stringify(published);
    expect(Object.keys(s.state.assets.assets).some((id) => placed.includes(id))).toBe(true);

    // The legal page: approved as shown, accepted as a draft, and approved in the end, made again and published.
    const threadOf = (x: SealedSubmission) => inbox.threads.find((t) => t.rounds[0].ref.submissionId === x.envelope.context.submissionId)!;
    const legalThread = threadOf(legal);
    const legalRef = legalThread.rounds[0].ref;
    // Approved as the owner was shown: one that would publish is never taken for one that would not.
    expect(await service.reviewDecide(s, { ref: legalRef, action: 'approve', publishes: false })).toMatchObject({ status: 'conflict' });
    const legalId = acceptedPageId(legalRef);
    expect(s.state.pages[legalId]).toBeUndefined();
    // Accepted as a draft, then published by the owner in Pages: a plain approval would only tell the writer.
    expect(await service.reviewDecide(s, { ref: legalRef, action: 'accept-draft' })).toMatchObject({ status: 'done' });
    expect(s.state.pages[legalId]?.draft).toBe(true);
    const publishing = await s.apply(
      { operations: [{ type: 'page.update', pageId: legalId, draft: false } as EditOperation], expectedRevision: s.revision },
      { label: 'Publish', source: 'user' }
    );
    expect(publishing.ok).toBe(true);
    expect((await service.reviewDetail(s, legalRef)).publishes).toBe(false);
    const legalRound = async () => (await service.reviewList(s)).threads.find((t) => t.key === legalThread.key)!.rounds[0];
    // Made a draft again in Pages after that approval was checked, before it is recorded: asked again, never approved as
    // one that publishes nothing.
    const hold = s.whileOwner.bind(s);
    const late = vi.spyOn(s, 'whileOwner').mockImplementationOnce(async (fn) => {
      const drafting = await s.apply(
        { operations: [{ type: 'page.update', pageId: legalId, draft: true } as EditOperation], expectedRevision: s.revision },
        { label: 'Make draft', source: 'user' }
      );
      expect(drafting.ok).toBe(true);
      return hold(fn);
    });
    expect(await service.reviewDecide(s, { ref: legalRef, action: 'approve', publishes: false })).toMatchObject({ status: 'conflict' });
    late.mockRestore();
    expect(s.state.pages[legalId]?.draft).toBe(true);
    expect(await legalRound()).toMatchObject({ state: 'accepted-draft', replySent: null });
    const republishing = await s.apply(
      { operations: [{ type: 'page.update', pageId: legalId, draft: false } as EditOperation], expectedRevision: s.revision },
      { label: 'Publish', source: 'user' }
    );
    expect(republishing.ok).toBe(true);
    // Deleted in Pages after that approval was checked, ahead of its record: never reported approved, and nothing told
    // the writer.
    let removing: ReturnType<typeof s.apply> | undefined;
    const behind = vi.spyOn(s, 'whileOwner').mockImplementationOnce((fn) => {
      removing = s.apply(
        { operations: [{ type: 'page.remove', pageId: legalId } as EditOperation], expectedRevision: s.revision },
        { label: 'Delete', source: 'user' }
      );
      return hold(fn);
    });
    expect(await service.reviewDecide(s, { ref: legalRef, action: 'approve', publishes: false })).toMatchObject({
      status: 'refused',
      message: 'The page is no longer in the project.'
    });
    behind.mockRestore();
    expect((await removing!).ok).toBe(true);
    expect(s.state.pages[legalId]).toBeUndefined();
    expect(await legalRound()).toMatchObject({ state: 'accepted-draft', replySent: null });
    // Approved again as it is now shown: made again, and published.
    expect(await service.reviewDecide(s, { ref: legalRef, action: 'approve', publishes: true })).toMatchObject({ status: 'done' });
    const legalPage = s.state.pages[acceptedPageId(legalRef)];
    expect(legalPage).toMatchObject({ title: 'Privacy policy' });
    expect(legalPage.draft ?? false).toBe(false);
    expect(JSON.stringify(documentPageRegions(s.state, legalPage.id))).toContain('We keep only what we need.');

    // The terms: accepted as a draft and published in Pages, then approved, as a delete in Pages comes in behind it. The
    // approval is recorded before the delete lands, and the writer is told.
    const termsRef = threadOf(terms).rounds[0].ref;
    const termsId = acceptedPageId(termsRef);
    expect(await service.reviewDecide(s, { ref: termsRef, action: 'accept-draft' })).toMatchObject({ status: 'done' });
    const termsPublished = await s.apply(
      { operations: [{ type: 'page.update', pageId: termsId, draft: false } as EditOperation], expectedRevision: s.revision },
      { label: 'Publish', source: 'user' }
    );
    expect(termsPublished.ok).toBe(true);
    // While an edit whose save stopped part way is still to land, nothing is recorded.
    const unsettled = vi.spyOn(s, 'saveUnfinished', 'get').mockReturnValue(true);
    expect(await service.reviewDecide(s, { ref: termsRef, action: 'approve', publishes: false })).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('An earlier save did not finish')
    });
    unsettled.mockRestore();
    expect(await createEditorialStaging(dir).decision(termsRef, 'approve')).toBeNull();
    // Closed as the approval's record waits for its turn: nothing is recorded, and the approval says so.
    const closing = vi.spyOn(s, 'whileOwner').mockImplementationOnce((held) =>
      hold(async () => {
        const recording = held();
        open.delete(s);
        await recording;
      })
    );
    expect(await service.reviewDecide(s, { ref: termsRef, action: 'approve', publishes: false })).toMatchObject({
      status: 'refused',
      message: 'The project is no longer open, so nothing was recorded.'
    });
    closing.mockRestore();
    open.add(s);
    expect(await createEditorialStaging(dir).decision(termsRef, 'approve')).toBeNull();
    const termsRound = async () => (await service.reviewList(s)).threads.find((t) => t.key === threadOf(terms).key)!.rounds[0];
    expect(await termsRound()).toMatchObject({ state: 'accepted-draft', replySent: null });
    let deleting: ReturnType<typeof s.apply> | undefined;
    let recordedFirst = false;
    // An AI run starts once the approval holds the project, and waits for it: the approval is still recorded.
    const first = vi.spyOn(s, 'whileOwner').mockImplementationOnce((fn) =>
      hold(async () => {
        const recording = fn();
        aiBusy = true;
        deleting = s.apply(
          { operations: [{ type: 'page.remove', pageId: termsId } as EditOperation], expectedRevision: s.revision },
          { label: 'Delete', source: 'user' }
        );
        await recording;
        recordedFirst = (await createEditorialStaging(dir).decision(termsRef, 'approve')) !== null && !!s.state.pages[termsId];
      })
    );
    expect(await service.reviewDecide(s, { ref: termsRef, action: 'approve', publishes: false })).toMatchObject({ status: 'done' });
    first.mockRestore();
    aiBusy = false;
    expect(recordedFirst).toBe(true);
    expect((await deleting!).ok).toBe(true);
    expect(s.state.pages[termsId]).toBeUndefined();

    // Delivery: accepted as a draft by a try that stopped before its record, so the page is in but nothing says so. The
    // owner publishes it in Pages and approves it plainly when asked whether to go on: that saves nothing, so it is
    // checked and recorded while the project is held, before a delete that comes in behind it.
    const deliveryRef = threadOf(delivery).rounds[0].ref;
    const deliveryId = acceptedPageId(deliveryRef);
    expect(await service.reviewDecide(s, { ref: deliveryRef, action: 'accept-draft' })).toMatchObject({ status: 'done' });
    const decisions = join(dir, '.siteorigin', 'editorial', 'decisions');
    const lost = readdirSync(decisions, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .filter((path) => {
        const r = JSON.parse(readFileSync(path, 'utf8')) as { submissionId?: string; decision?: string };
        return r.submissionId === deliveryRef.submissionId && r.decision === 'accept-draft';
      });
    expect(lost).toHaveLength(1);
    rmSync(lost[0]);
    const deliveryPublished = await s.apply(
      { operations: [{ type: 'page.update', pageId: deliveryId, draft: false } as EditOperation], expectedRevision: s.revision },
      { label: 'Publish', source: 'user' }
    );
    expect(deliveryPublished.ok).toBe(true);
    const deliveryShown = (await service.reviewDetail(s, deliveryRef)).publishes;
    expect(deliveryShown).toBe(false);
    expect(await service.reviewDecide(s, { ref: deliveryRef, action: 'approve', publishes: deliveryShown })).toMatchObject({
      status: 'interrupted'
    });
    // Closed as the resumed approval's record waits for its turn: nothing is recorded, and this try's intent is taken
    // back while the project is still this app's. The stopped acceptance's intent stays, so the next try still asks.
    const deliveryClosing = vi.spyOn(s, 'whileOwner').mockImplementationOnce((held) =>
      hold(async () => {
        const recording = held();
        open.delete(s);
        await recording;
      })
    );
    expect(await service.reviewDecide(s, { ref: deliveryRef, action: 'approve', publishes: deliveryShown, again: true })).toMatchObject({
      status: 'refused',
      message: 'The project is no longer open, so nothing was recorded.'
    });
    deliveryClosing.mockRestore();
    open.add(s);
    const deliveryStaging = createEditorialStaging(dir);
    expect(await deliveryStaging.decision(deliveryRef, 'approve')).toBeNull();
    expect(await deliveryStaging.intent(deliveryRef, 'approve')).toBeNull();
    expect(await deliveryStaging.intent(deliveryRef, 'accept-draft')).not.toBeNull();
    let deliveryDeleting: ReturnType<typeof s.apply> | undefined;
    let deliveryFirst = false;
    const resumed = vi.spyOn(s, 'whileOwner').mockImplementationOnce((fn) =>
      hold(async () => {
        deliveryDeleting = s.apply(
          { operations: [{ type: 'page.remove', pageId: deliveryId } as EditOperation], expectedRevision: s.revision },
          { label: 'Delete', source: 'user' }
        );
        await fn();
        deliveryFirst = (await createEditorialStaging(dir).decision(deliveryRef, 'approve')) !== null && !!s.state.pages[deliveryId];
      })
    );
    expect(await service.reviewDecide(s, { ref: deliveryRef, action: 'approve', publishes: deliveryShown, again: true })).toMatchObject({
      status: 'done'
    });
    resumed.mockRestore();
    expect(deliveryFirst).toBe(true);
    expect((await deliveryDeleting!).ok).toBe(true);

    // The page's copy: compared with the page now, and approved.
    const copyThread = inbox.threads.find((t) => t.target === 'page-copy')!;
    const copyDetail = await service.reviewDetail(s, copyThread.rounds[0].ref);
    expect(copyDetail.compare).toBe('current');
    expect(copyDetail.sections.flatMap((x) => x.rows).find((r) => r.place === field.fieldId)).toMatchObject({ changed: true });
    expect(copyDetail.publishes).toBe(false);
    // The owner makes the writer's change in the editor first, so approving it saves nothing: it is recorded only if the
    // project is as it was when the landing found nothing to save. An edit that lands in between is asked again.
    const copyRef = copyThread.rounds[0].ref;
    const slot = pageCopySlots(s.state, copyPage.id).find((x) => placeId(x.locator) === field.fieldId)!;
    const at = slot.locator;
    if (at.at !== 'node' && at.at !== 'prop') throw new Error(`An unexpected place for the copy: ${at.at}.`);
    const copyOwner = { kind: 'page', id: copyPage.id };
    const madeByHand = await s.apply(
      {
        operations: [
          (at.at === 'node'
            ? { type: 'node.setContent', owner: copyOwner, nodeId: at.nodeId, field: 'text', value: 'Fresh bread every morning' }
            : {
                type: 'instance.setProp',
                owner: copyOwner,
                nodeId: at.nodeId,
                prop: at.prop,
                value: 'Fresh bread every morning'
              }) as EditOperation
        ],
        expectedRevision: s.revision
      },
      { label: 'Edit', source: 'user' }
    );
    expect(madeByHand.ok).toBe(true);
    const between = vi.spyOn(s, 'whileOwner').mockImplementationOnce(async (fn) => {
      const edited = await s.apply(
        {
          operations: [
            { type: 'page.update', pageId: legalPage.id, description: 'How we use what you tell us, plainly.' } as EditOperation
          ],
          expectedRevision: s.revision
        },
        { label: 'Describe', source: 'user' }
      );
      expect(edited.ok).toBe(true);
      return hold(fn);
    });
    expect(await service.reviewDecide(s, { ref: copyRef, action: 'approve', publishes: false })).toMatchObject({
      status: 'conflict',
      message: 'The project changed while this was being decided. Look at it again.'
    });
    between.mockRestore();
    expect(await createEditorialStaging(dir).decision(copyRef, 'approve')).toBeNull();
    expect(await service.reviewDecide(s, { ref: copyRef, action: 'approve', publishes: false })).toMatchObject({
      status: 'done'
    });
    expect(pageCopySlots(s.state, copyPage.id).some((x) => x.value === 'Fresh bread every morning')).toBe(true);

    // Every answer reaches the relay for the writer, and nothing waits for the owner.
    const after = await service.reviewList(s);
    expect(after.waiting.all).toBe(0);
    await until(async () => (await service.reviewList(s)).threads.every((t) => t.rounds.every((r) => r.replySent === true)));
    // The writer's page opens each with the link's key: the note asked for, and every approval.
    const read = await answers(writer, mailboxId, [entry, revision, legal, terms, delivery, copy]);
    const id = (x: SealedSubmission) => x.envelope.context.submissionId;
    expect(read.get(id(entry))).toEqual({ v: 1, decision: 'request-changes', feedback: 'A line on the bakery, please.' });
    for (const x of [revision, legal, terms, delivery, copy]) expect(read.get(id(x))).toEqual({ v: 1, decision: 'accept' });
    await service.closed();
  });
});
