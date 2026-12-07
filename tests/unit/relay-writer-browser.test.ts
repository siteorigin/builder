/**
 * The browser writer (relay/writer/) in a real headless browser, against the relay in Cloudflare's local simulator: a
 * writer opens a contributor link with no account, writes the entry its brief asks for, attaches a photo, and sends
 * it, while the test plays the site owner's Builder from here over the mailbox's own protocol: it registers the link,
 * collects and opens the submission, acknowledges it and asks for changes. The page is on the mailbox origin,
 * `w.relay.localhost:<port>`, which Chromium treats as secure, as it treats the real `w.` origin over HTTPS.
 *
 * Waits go through selectors: the page's policy refuses `eval`, which Playwright needs to poll a predicate written as
 * a string.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyGrantDevice } from '../../src/shared/editorial/bootstrap';
import { fromBase64Url, newId, randomBytes, toBase64Url } from '../../src/shared/editorial/bytes';
import { openSubmission } from '../../src/shared/editorial/envelope';
import {
  formatWriterLink,
  mailboxOrigin,
  mailboxPath,
  requestDigest,
  signChallengeRequest,
  signMailboxCreate,
  signOwnerChallenge,
  type MailboxOperation
} from '../../src/shared/editorial/mailbox';
import type { SubmissionEnvelope } from '../../src/shared/editorial/wire';
import { documentPageBrief, makeWorld, type World } from './editorial-fixtures';
import { decisionAbout, frames64, newLink } from './mailbox-fixtures';
import { randomAddress, startRelay, type Relay } from './relay-harness';

const browserInstalled = existsSync(chromium.executablePath());
const PHOTO = resolve('tests/fixtures/sample-photos/dining.jpg');

let relay: Relay;
let browser: Browser;
let relayOrigin: string;
let origin: string;

beforeAll(async () => {
  if (!browserInstalled) return;
  relay = await startRelay();
  relayOrigin = await relay.browserOrigin();
  origin = mailboxOrigin(relayOrigin);
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await relay?.dispose();
}, 60_000);

/** The site owner's Builder, speaking to its mailbox on the browser's mailbox origin. */
class Owner {
  constructor(readonly world: World) {}

  private async post(path: string, body: unknown, method = 'POST') {
    const response = await relay.fetch(`${origin}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  async create(): Promise<void> {
    const created = await this.post(
      mailboxPath(this.world.mailboxId),
      await signMailboxCreate(origin, this.world.owner.signing, this.world.owner.publicKey),
      'PUT'
    );
    expect(created.status).toBe(201);
  }

  async as(operation: MailboxOperation, data: unknown) {
    const path = mailboxPath(this.world.mailboxId, operation);
    const digest = await requestDigest(origin, path, data);
    const issued = await this.post(
      mailboxPath(this.world.mailboxId, 'challenges'),
      await signChallengeRequest(origin, this.world.mailboxId, this.world.owner.signing, { kind: 'owner' }, digest)
    );
    expect(issued.status).toBe(200);
    const { challenge } = issued.body;
    const proof = { kind: 'owner', challenge, signature: await signOwnerChallenge(this.world.owner.signing, challenge) };
    return this.post(path, { proof, data });
  }

  /** Register the writer's link; its address, as the owner hands it over. */
  async link(world = this.world): Promise<string> {
    const link = await newLink(world, world.writer.invitation);
    expect((await this.as('grants/register', { registration: link.registration, sealed: link.sealed })).status).toBe(201);
    return formatWriterLink(relayOrigin, world.mailboxId, link.fragment);
  }
}

/** A tab of its own, recording what the page's policy refused and what it logged as an error. */
async function tab(context?: BrowserContext): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  const ctx = context ?? (await browser.newContext());
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on('console', (message) => {
    // A refusal the page expects and explains (a link already used) is logged by the browser as a failed load.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  // Run before the page's own script, outside its policy: every violation the policy reports.
  await page.addInitScript({
    content:
      "document.addEventListener('securitypolicyviolation', (e) => console.error('policy: ' + e.violatedDirective + ' ' + e.blockedURI));"
  });
  return { page, context: ctx, problems };
}

const badge = (page: Page, label: string) => page.locator(`.badge[data-status="${label}"]`).first().waitFor({ timeout: 20_000 });

describe.skipIf(!browserInstalled)('the browser writer', { timeout: 120_000 }, () => {
  it('claims a link, keeps the draft in the browser, sends it sealed with a photo, and follows it to the owner’s decision', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const address = await owner.link();
    const { page, context, problems } = await tab();
    try {
      await page.goto(address);
      await page.locator('.title-input').waitFor();
      // The link's secret left the address bar before anything else ran.
      expect(page.url()).toBe(`${origin}/m/${world.mailboxId}`);
      expect(await page.locator('.brief-title').textContent()).toBe(world.brief.title);

      await page.locator('.title-input').fill('Spring open day');
      await page.getByLabel('Subtitle').fill('A day in the garden');
      await page.locator('.rt-body .rt-text').first().click();
      await page.keyboard.type('The gates opened at nine.');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Everyone came.');
      await page.locator('input[type="file"][aria-label="Attach photos"]').setInputFiles(PHOTO);
      await page.locator('.photo .photo-name', { hasText: 'dining.jpg' }).waitFor();
      // Placed in the body too, with its description.
      await page.getByRole('button', { name: 'Place a photo' }).click();
      await page.locator('dialog .picture-choice').first().click();
      await page.locator('.rt-figure input[placeholder^="What the photo shows"]').fill('Tables laid for lunch');
      await page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();

      // The draft is the browser's: it is there after a reload, with no link in the address.
      await page.reload();
      await page.locator('.title-input').waitFor();
      expect(await page.locator('.title-input').inputValue()).toBe('Spring open day');
      expect(await page.locator('.rt-body .rt-text').nth(1).textContent()).toBe('Everyone came.');

      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(page, 'Queued for owner');

      // The owner's Builder collects it and opens it: what the writer wrote, the photo exactly as chosen.
      const listed = await owner.as('inbox/list', { after: 0 });
      expect(listed.body.items).toHaveLength(1);
      const [receipt] = listed.body.items;
      const message = (await owner.as('inbox/fetch', { seq: receipt.seq })).body;
      const writer = await verifyGrantDevice(
        world.owner.signing.publicKey,
        world.mailboxId,
        message.signer.registration,
        message.signer.claim
      );
      const envelope = message.envelope as SubmissionEnvelope;
      const frames = [];
      for (const attachment of envelope.attachments) {
        const chunks = [];
        for (let index = 0; index < attachment.totalChunks; index++) {
          const read = await owner.as('inbox/chunk', { seq: receipt.seq, attachmentId: attachment.attachmentId, index });
          chunks.push(fromBase64Url(read.body.frame)!);
        }
        frames.push(chunks);
      }
      const opened = await openSubmission(
        { envelope, body: message.body.map((f: string) => fromBase64Url(f)!), attachments: frames },
        {
          mailboxId: world.mailboxId,
          grant: world.writer.scope,
          deviceKey: writer!.deviceKey,
          ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
          brief: world.brief
        },
        world.owner.reader
      );
      if (!opened.ok) throw new Error(opened.problem);
      const { draft, attachments } = opened.value.body as { draft: any; attachments: any[] };
      expect(draft.title).toBe('Spring open day');
      expect(draft.values.subtitle).toBe('A day in the garden');
      expect(draft.body.slice(0, 2)).toEqual([
        { type: 'p', spans: [{ text: 'The gates opened at nine.' }] },
        { type: 'p', spans: [{ text: 'Everyone came.' }] }
      ]);
      expect(draft.body).toContainEqual({
        type: 'image',
        image: { source: { attachmentId: attachments[0].attachmentId }, alt: 'Tables laid for lunch' }
      });
      expect(attachments[0]).toMatchObject({ mediaType: 'image/jpeg', name: 'dining.jpg' });
      expect(Buffer.from(opened.value.attachments[0].bytes).equals(readFileSync(PHOTO))).toBe(true);
      expect(envelope.attachments[0].totalChunks).toBeGreaterThan(1);

      // Collected: the writer sees it received once the owner's Builder acknowledges it.
      const lease = (await owner.as('lease/acquire', { holderId: newId() })).body.lease;
      expect((await owner.as('inbox/ack', { lease, seq: receipt.seq, messageId: receipt.messageId, digest: receipt.digest })).status).toBe(
        204
      );
      await page.reload();
      await badge(page, 'Received in Builder');

      // The owner asks for changes, and the writer reads why.
      const decision = await decisionAbout(world, envelope, 'owner', Date.now());
      const decided = await owner.as('decisions', { envelope: decision.envelope, body: frames64(decision.body) });
      expect(decided.status).toBe(201);
      await page.reload();
      await badge(page, 'Changes requested');
      expect(await page.locator('.feedback').textContent()).toBe('Tighter, please.');

      // The same version is not sent twice; an edit makes a new one.
      expect(await page.getByRole('button', { name: 'Send to the site owner' }).isDisabled()).toBe(true);
      await page.locator('.title-input').fill('Spring open day, revised');
      expect(await page.getByRole('button', { name: 'Send to the site owner' }).isDisabled()).toBe(false);

      // An encrypted copy can be kept, holding no key and nothing in the clear.
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download encrypted copy' }).first().click()
      ]);
      const copy = JSON.parse(readFileSync((await download.path())!, 'utf8'));
      expect(copy).toMatchObject({ format: 'siteorigin-editorial-submission', mailboxId: world.mailboxId, envelope });
      // With the proof the owner's Builder checks the writer's device by.
      expect(copy.signer).toEqual(message.signer);
      // Every part of the body and the photo, exactly as the mailbox holds them.
      expect(copy.body).toEqual(message.body);
      expect(copy.attachments).toEqual(frames.map((chunks) => chunks.map((f) => toBase64Url(f))));
      expect(JSON.stringify(copy)).not.toContain('Spring open day');
      expect(download.suggestedFilename().toLowerCase()).not.toContain('spring');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('refuses a link already claimed elsewhere, an incomplete link, and says a page assignment needs another version', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const address = await owner.link();
    const first = await tab();
    const second = await tab();
    try {
      await first.page.goto(address);
      await first.page.locator('.title-input').waitFor();
      await second.page.goto(address);
      await second.page.getByRole('heading', { name: 'This link cannot be opened' }).waitFor();
      // Pasted into the same tab: only the fragment changes, and it leaves the address bar as well.
      await second.page.goto(`${origin}/m/${world.mailboxId}#v1.${toBase64Url(randomBytes(8))}`);
      await second.page.getByRole('heading', { name: 'This link is incomplete' }).waitFor();
      expect(second.page.url()).toBe(`${origin}/m/${world.mailboxId}`);

      const pageWorld = await makeWorld({ now: Date.now(), certified: true, brief: await documentPageBrief() });
      const pageOwner = new Owner(pageWorld);
      await pageOwner.create();
      await second.page.goto(await pageOwner.link());
      await second.page.getByText('which this version of the writer cannot make yet').waitFor();
      expect([...first.problems, ...second.problems]).toEqual([]);
    } finally {
      await first.context.close();
      await second.context.close();
    }
  });

  it('opens a link in two tabs of one browser at once, keeps a stale tab from deleting a photo, and removes the link from both', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const address = await owner.link();
    const a = await tab();
    // The same browser: one IndexedDB for both tabs.
    const b = await tab(a.context);
    try {
      // Both claim at once, and both finish with the one device key the first stored.
      await Promise.all([a.page.goto(address), b.page.goto(address)]);
      await a.page.locator('.title-input').waitFor();
      await b.page.locator('.title-input').waitFor();

      await a.page.locator('input[type="file"][aria-label="Attach photos"]').setInputFiles(PHOTO);
      await a.page.locator('.photo .photo-name', { hasText: 'dining.jpg' }).waitFor();
      await a.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      await b.page.reload();
      await b.page.locator('.photo .photo-name', { hasText: 'dining.jpg' }).waitFor();

      // The first tab places the photo: a revision the second has not read.
      await a.page.getByRole('button', { name: 'Place a photo' }).click();
      await a.page.locator('dialog .picture-choice').first().click();
      await a.page.locator('.rt-figure input[placeholder^="What the photo shows"]').fill('Tables laid for lunch');
      await a.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();

      // The second, stale, removes it: its save is refused, and the photo stays in the browser.
      await b.page.getByRole('button', { name: 'Remove dining.jpg' }).click();
      await b.page.getByRole('button', { name: 'Remove photo' }).click();
      await b.page.locator('.save-state[data-state="error"]').waitFor();
      await a.page.reload();
      await a.page.locator('.rt-figure .rt-figure-img').waitFor();
      expect(await a.page.locator('.photo img').count()).toBe(1);
      expect(await a.page.locator('.photo .picture-missing, .rt-figure-missing').count()).toBe(0);

      // Sent, so the browser holds a sealed copy for the removal to delete as well.
      await a.page.locator('.title-input').fill('Two tabs');
      await a.page.getByLabel('Subtitle').fill('One browser');
      await a.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(a.page, 'Queued for owner');

      // Removing the link in one tab clears it from the other as well: nothing of it stays on screen.
      await a.page.getByRole('button', { name: 'Remove from this browser' }).click();
      await a.page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
      await a.page.getByRole('heading', { name: 'Removed' }).waitFor();
      await b.page.getByRole('heading', { name: 'Removed' }).waitFor();
      expect(await b.page.locator('.title-input').count()).toBe(0);
      // And from the browser's storage: the grant, its draft and its photo.
      const left = await a.page.evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open('siteorigin-writer');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const names = ['grants', 'drafts', 'photos', 'outbox', 'sealed'];
          const tx = request.result.transaction(names);
          Promise.all(names.map((name) => new Promise((done) => {
            const count = tx.objectStore(name).count();
            count.onsuccess = () => done(count.result);
          }))).then((counts) => resolve(counts.reduce((a, b) => a + b, 0)));
        };
      })`);
      expect(left).toBe(0);
      expect([...a.problems, ...b.problems]).toEqual([]);
    } finally {
      await a.context.close();
    }
  });
});
