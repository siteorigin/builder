/**
 * The browser writer (relay/writer/) in a real headless browser, against the relay in Cloudflare's local simulator: a
 * writer opens a contributor link with no account, writes the entry its brief asks for, attaches a photo, and sends
 * it, while the test plays the site owner's Builder from here over the mailbox's own protocol: it registers the link,
 * collects and opens the submission, acknowledges it and asks for changes. An Editor opens its own link in another
 * browser, reviews what the writer sent and decides on it. The page is on the mailbox origin,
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
import { openDecision, openSubmission } from '../../src/shared/editorial/envelope';
import {
  formatWriterLink,
  mailboxOrigin,
  mailboxPath,
  requestDigest,
  signChallengeRequest,
  signMailboxCreate,
  signOwnerChallenge,
  type MailboxOperation,
  type Receipt
} from '../../src/shared/editorial/mailbox';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import type { SubmissionEnvelope } from '../../src/shared/editorial/wire';
import { issueBrief, type Brief } from '../../src/shared/editorial/briefs';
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

  /** Register the writer's link (or the Editor's); its address, as the owner hands it over. */
  async link(world = this.world, invitation = world.writer.invitation): Promise<string> {
    const link = await newLink(world, invitation);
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

/** The owner's Builder collects the latest submission and opens it, as the writer's device signed it. */
async function collectLatest(owner: Owner, world: World) {
  const listed = await owner.as('inbox/list', { after: 0 });
  const receipt = listed.body.items.at(-1);
  const message = (await owner.as('inbox/fetch', { seq: receipt.seq })).body;
  const writer = await verifyGrantDevice(world.owner.signing.publicKey, world.mailboxId, message.signer.registration, message.signer.claim);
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
  return { envelope, body: opened.value.body as any, attachments: opened.value.attachments };
}

/** How many submissions the owner's mailbox holds. */
const inboxSize = async (owner: Owner) => (await owner.as('inbox/list', { after: 0 })).body.items.length;

// Chromium's line-end shortcut varies with the host desktop. Put the caret at the block boundary explicitly
// so the test exercises what Enter does there.
const atEdge = async (block: ReturnType<Page['locator']>, end: boolean) => {
  await block.focus();
  await block.evaluate((el, end) => {
    const pageWindow = globalThis as unknown as {
      getSelection(): { selectAllChildren(node: unknown): void; collapseToEnd(): void; collapseToStart(): void } | null;
    };
    const selection = pageWindow.getSelection();
    selection?.selectAllChildren(el);
    if (end) selection?.collapseToEnd();
    else selection?.collapseToStart();
  }, end);
};

const saved = (page: Page) => page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();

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

  it('refuses a link already claimed elsewhere and an incomplete link, and opens a page’s assignment in the page writer', async () => {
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

      // A page's assignment opens in the page writer.
      const pageWorld = await makeWorld({ now: Date.now(), certified: true, brief: await documentPageBrief() });
      const pageOwner = new Owner(pageWorld);
      await pageOwner.create();
      await second.page.goto(await pageOwner.link());
      await second.page.locator('.page-address', { hasText: '/privacy-policy' }).waitFor();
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
  it('drafts a new prose page offline, refuses an address the site cannot take, and sends it sealed against its brief', async () => {
    const brief = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'document-page',
      title: 'Write our privacy policy',
      instructions: 'Plain English.',
      mode: 'create',
      pageId: null,
      snapshot: {
        title: '',
        routeHint: '/',
        seo: { title: '', description: '' },
        regions: [{ regionId: 'body', label: 'Policy text', blocks: [] }]
      }
    });
    const world = await makeWorld({ now: Date.now(), certified: true, brief });
    const owner = new Owner(world);
    await owner.create();
    const address = await owner.link();
    const { page, context, problems } = await tab();
    try {
      await page.goto(address);
      await page.getByLabel('Page title').waitFor();
      expect(await page.locator('.brief-title').textContent()).toBe('Write our privacy policy');
      // Only what a page's text takes: no photos, tables, dividers or code.
      for (const tool of ['Place a photo', 'Insert a table', 'Insert a divider', 'Code (Ctrl+E)'])
        expect(await page.getByRole('button', { name: tool }).count()).toBe(0);

      // Written with no connection: the draft is the browser's.
      await context.setOffline(true);
      await page.getByLabel('Page title').fill('Privacy');
      await page.getByLabel('Suggested address').fill('/a/b/c/d/e');
      await page.locator('.rt-body .rt-text').first().click();
      await page.keyboard.type('Who we are');
      await page.getByLabel('Block style').selectOption('h2');
      await atEdge(page.locator('h2.rt-text', { hasText: 'Who we are' }), true);
      await page.keyboard.press('Enter');
      await page.keyboard.type('We keep little.');
      await page.locator('summary', { hasText: 'Search engines' }).click();
      await page.getByLabel('Search description', { exact: true }).fill('What we keep and why.');
      await saved(page);
      await context.setOffline(false);
      await page.reload();
      await page.getByLabel('Page title').waitFor();
      expect(await page.getByLabel('Page title').inputValue()).toBe('Privacy');
      expect(await page.getByLabel('Suggested address').inputValue()).toBe('/a/b/c/d/e/');
      expect(await page.locator('.rt-h2 .rt-text').textContent()).toBe('Who we are');

      // An address five levels deep is not one the site can take: nothing is sent.
      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await page.locator('.field.invalid', { hasText: 'four levels deep' }).waitFor();
      expect(await inboxSize(owner)).toBe(0);

      await page.getByLabel('Suggested address').fill('Privacy Policy');
      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(page, 'Queued for owner');
      expect(await page.locator('.history-title').first().textContent()).toBe('Privacy');

      const { body } = await collectLatest(owner, world);
      expect(body).toMatchObject({ target: 'document-page', assignmentId: brief.assignmentId, baseDigest: brief.baseDigest });
      expect(body.draft).toEqual({
        title: 'Privacy',
        routeHint: '/privacy-policy/',
        seo: { title: '', description: 'What we keep and why.' },
        regions: [
          {
            regionId: 'body',
            blocks: [
              { type: 'h2', spans: [{ text: 'Who we are' }] },
              { type: 'p', spans: [{ text: 'We keep little.' }] }
            ]
          }
        ]
      });
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('revises only the parts of an assigned prose page the writer changed, keeping the page’s address, and shows the feedback', async () => {
    const brief = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'document-page',
      title: 'Update the privacy policy',
      instructions: '',
      mode: 'assigned',
      pageId: 'pg_privacy',
      snapshot: {
        title: 'Privacy',
        routeHint: '/privacy-policy',
        seo: { title: '', description: '' },
        regions: [
          { regionId: 'intro', label: 'Introduction', blocks: [{ type: 'p', spans: [{ text: 'We keep little.' }] }] },
          { regionId: 'body', label: 'Policy', blocks: [{ type: 'p', spans: [{ text: 'Ask us.' }] }] }
        ]
      }
    });
    const world = await makeWorld({ now: Date.now(), certified: true, brief });
    const owner = new Owner(world);
    await owner.create();
    const { page, context, problems } = await tab();
    try {
      await page.goto(await owner.link());
      await page.locator('.page-address', { hasText: '/privacy-policy' }).waitFor();
      expect(await page.getByLabel('Suggested address').count()).toBe(0);
      // A section heading is the page's own on a revision: named, never offered.
      expect(await page.locator('.field[data-region="body"] option[value="h2"][hidden]').count()).toBe(1);

      await page.locator('.field[data-region="body"] .rt-text').first().click();
      await page.keyboard.press('End');
      await page.keyboard.type(' Write any time.');
      await saved(page);
      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(page, 'Queued for owner');

      const { body, envelope } = await collectLatest(owner, world);
      expect(body.baseDigest).toBe(brief.baseDigest);
      expect(body.draft).toEqual({
        title: 'Privacy',
        routeHint: '/privacy-policy',
        seo: { title: '', description: '' },
        regions: [{ regionId: 'body', blocks: [{ type: 'p', spans: [{ text: 'Ask us. Write any time.' }] }] }]
      });

      const decision = await decisionAbout(world, envelope, 'owner', Date.now());
      expect((await owner.as('decisions', { envelope: decision.envelope, body: frames64(decision.body) })).status).toBe(201);
      await page.reload();
      await badge(page, 'Changes requested');
      expect(await page.locator('.feedback').textContent()).toBe('Tighter, please.');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('fills a page’s copy worksheet, refuses copy left empty, and sends only the changed fields by ID with a new photo', async () => {
    const link = { type: 'url' as const, target: 'https://example.com/menu' };
    const brief: Brief = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'page-copy',
      title: 'Home page copy',
      instructions: 'Warmer, please.',
      pageId: 'pg_home',
      pageTitle: 'Home',
      sections: [
        {
          sectionId: 'hero',
          label: 'Hero',
          fields: [
            {
              fieldId: 'heading',
              kind: 'text',
              label: 'Heading',
              maxLength: 80,
              value: 'Welcome',
              locator: { at: 'prop', nodeId: 'n1', prop: 'heading' }
            },
            {
              fieldId: 'intro',
              kind: 'richtext',
              label: 'Introduction',
              value: [
                { type: 'h3', spans: [{ text: 'Lunch' }] },
                { type: 'p', spans: [{ text: 'See the ' }, { text: 'menu', link }] },
                { type: 'blockquote', spans: [{ text: 'Fresh daily' }] }
              ],
              locator: { at: 'prop', nodeId: 'n1', prop: 'body' }
            },
            {
              fieldId: 'photo',
              kind: 'image',
              label: 'Photo',
              value: { source: { assetId: 'a1' }, alt: 'The dining room' },
              locator: { at: 'prop', nodeId: 'n1', prop: 'image' }
            },
            {
              fieldId: 'col-a',
              kind: 'text',
              label: 'Prices: column Dish',
              maxLength: 80,
              value: 'Dish',
              locator: { at: 'table-column', nodeId: 't', prop: 'rows', columnId: 'a' }
            },
            {
              fieldId: 'col-b',
              kind: 'text',
              label: 'Prices: column Price',
              maxLength: 80,
              value: 'Price',
              locator: { at: 'table-column', nodeId: 't', prop: 'rows', columnId: 'b' }
            },
            {
              fieldId: 'r1a',
              kind: 'cell',
              label: 'Prices: row 1, Dish',
              value: [{ text: 'Soup ' }, { text: 'menu', link }],
              locator: { at: 'table-cell', nodeId: 't', prop: 'rows', rowId: 'r1', columnId: 'a' }
            },
            {
              fieldId: 'r1b',
              kind: 'cell',
              label: 'Prices: row 1, Price',
              value: [{ text: '$4' }],
              locator: { at: 'table-cell', nodeId: 't', prop: 'rows', rowId: 'r1', columnId: 'b' }
            }
          ]
        },
        {
          sectionId: 'search',
          label: 'Search results',
          fields: [
            {
              fieldId: 'seo',
              kind: 'text',
              label: 'Search description',
              maxLength: 320,
              value: 'Our place',
              locator: { at: 'page', field: 'description' }
            }
          ]
        }
      ]
    });
    const world = await makeWorld({ now: Date.now(), certified: true, brief });
    const owner = new Owner(world);
    await owner.create();
    const { page, context, problems } = await tab();
    try {
      await page.goto(await owner.link());
      await page.locator('.copy-grid').waitFor();
      expect(await page.locator('.form-section[data-section] > .section-title').allTextContents()).toEqual(['Hero', 'Search results']);
      // Rich text is reworded only: no link can be made or changed.
      expect(await page.locator('.field[data-field="intro"]').getByRole('button', { name: 'Link (Ctrl+K)' }).count()).toBe(0);

      // Rich text keeps its structure: Backspace at the start of its subheading leaves it one.
      await page.locator('.field[data-field="intro"] .rt-text').first().click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Backspace');
      expect(await page.locator('.field[data-field="intro"] h3[data-path="0"]').textContent()).toBe('Lunch');
      expect(await page.locator('.field[data-field="intro"] select[aria-label="Block style"]').inputValue()).toBe('h3');
      // Nor does the paragraph under it join it.
      await page.locator('.field[data-field="intro"] p[data-path="1"]').click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Backspace');
      expect(await page.locator('.field[data-field="intro"] h3[data-path="0"]').textContent()).toBe('Lunch');
      expect(await page.locator('.field[data-field="intro"] p[data-path="1"]').textContent()).toBe('See the menu');
      // A quote stays whole: Enter inside it does nothing, and at its end starts a paragraph after it.
      const quote = page.locator('.field[data-field="intro"] blockquote[data-path="2"]');
      await quote.click();
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Shift+Enter');
      expect(await quote.textContent()).toBe('Fresh daily');
      expect(await page.locator('.field[data-field="intro"] [data-path="3"]').count()).toBe(0);
      await atEdge(quote, true);
      await page.keyboard.press('Enter');
      expect(await page.locator('.field[data-field="intro"] p[data-path="3"]').count()).toBe(1);
      expect(await quote.textContent()).toBe('Fresh daily');

      // Copy on the page is reworded, never removed, and a cell keeps to its length: nothing is sent until both are
      // fixed, and the cell itself is where the writer is taken, not the first column name of its table.
      await page.getByLabel('Heading', { exact: true }).fill('');
      await page.getByRole('textbox', { name: 'Prices: row 1, Price' }).click();
      await page.keyboard.insertText('9'.repeat(301));
      await saved(page);
      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await page.locator('.field.invalid[data-field="heading"]', { hasText: 'not removed' }).waitFor();
      await page.locator('.copy-table.invalid td.invalid').waitFor();
      expect(await page.locator(':focus').getAttribute('aria-label')).toBe('Prices: row 1, Price');
      expect(await inboxSize(owner)).toBe(0);
      // The table is put back as the brief gave it.
      await page.getByRole('button', { name: 'Put back Prices as it was' }).click();
      expect(await page.getByRole('textbox', { name: 'Prices: row 1, Price' }).textContent()).toBe('$4');

      await page.getByLabel('Heading', { exact: true }).fill('Hello there');
      await page.getByLabel('Prices: column Price', { exact: true }).fill('Cost');
      await atEdge(page.getByRole('textbox', { name: 'Prices: row 1, Dish' }), false);
      await page.keyboard.type('Hot ');
      await page.getByLabel('Search description', { exact: true }).fill('Our place, by the sea');
      // The picture is replaced by a photo attached here, described.
      await page.locator('input[type="file"][aria-label="Attach photos"]').setInputFiles(PHOTO);
      await page.locator('.photo .photo-name', { hasText: 'dining.jpg' }).waitFor();
      await page.locator('.field[data-field="photo"]').getByRole('button', { name: 'Change' }).click();
      await page.locator('dialog .picture-choice').first().click();
      await page.locator('.field[data-field="photo"] input[placeholder^="What the photo shows"]').fill('Lunch tables');
      expect(await page.locator('.field[data-field="photo"]').getByRole('button', { name: 'Remove' }).count()).toBe(0);
      await saved(page);

      // The worksheet is the browser's: as it was left, after a reload.
      await page.reload();
      await page.locator('.copy-grid').waitFor();
      expect(await page.getByLabel('Heading', { exact: true }).inputValue()).toBe('Hello there');
      expect(await page.getByLabel('Prices: column Price', { exact: true }).inputValue()).toBe('Cost');
      expect(await page.getByRole('textbox', { name: 'Prices: row 1, Dish' }).textContent()).toBe('Hot Soup menu');

      await page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(page, 'Queued for owner');
      expect(await page.locator('.history-title').first().textContent()).toBe('Home');

      const { body, envelope, attachments } = await collectLatest(owner, world);
      expect(body).toMatchObject({ target: 'page-copy', baseDigest: brief.baseDigest });
      const attachmentId = body.attachments[0].attachmentId;
      // Only what changed, by field ID in the page's order; the cell keeps its link.
      expect(body.draft.changes).toEqual([
        { fieldId: 'heading', value: 'Hello there' },
        { fieldId: 'photo', value: { source: { attachmentId }, alt: 'Lunch tables' } },
        { fieldId: 'col-b', value: 'Cost' },
        { fieldId: 'r1a', value: [{ text: 'Hot Soup ' }, { text: 'menu', link }] },
        { fieldId: 'seo', value: 'Our place, by the sea' }
      ]);
      expect(Buffer.from(attachments[0].bytes).equals(readFileSync(PHOTO))).toBe(true);

      const decision = await decisionAbout(world, envelope, 'owner', Date.now());
      expect((await owner.as('decisions', { envelope: decision.envelope, body: frames64(decision.body) })).status).toBe(201);
      await page.reload();
      await badge(page, 'Changes requested');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('lets an Editor review what a writer sent, ask for changes, and approve exactly the revision that answers them', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const writerAddress = await owner.link();
    const editorAddress = await owner.link(world, world.editor.invitation);
    const writer = await tab();
    // The Editor's own browser: nothing of the writer's is in it.
    const editor = await tab();
    const sendDraft = async () => {
      await writer.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(writer.page, 'Queued for owner');
    };
    try {
      await writer.page.goto(writerAddress);
      await writer.page.locator('.title-input').fill('Spring open day');
      await writer.page.getByLabel('Subtitle').fill('A day in the garden');
      await writer.page.locator('.rt-body .rt-text').first().click();
      await writer.page.keyboard.type('The gates opened at nine.');
      await writer.page.locator('input[type="file"][aria-label="Attach photos"]').setInputFiles(PHOTO);
      // Attached before the picker opens: it lists the photos held when it opens.
      await writer.page.locator('.photo .photo-name', { hasText: 'dining.jpg' }).waitFor();
      await writer.page.getByRole('button', { name: 'Place a photo' }).click();
      await writer.page.locator('dialog .picture-choice').first().click();
      await writer.page.locator('.rt-figure input[placeholder^="What the photo shows"]').fill('Tables laid for lunch');
      await writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      await sendDraft();

      // The Editor's link opens its review queue: the submission, from the writer the owner named, waiting for it.
      await editor.page.goto(editorAddress);
      await editor.page.getByRole('heading', { name: 'Review queue' }).waitFor();
      const item = editor.page.locator('.review-item').first();
      await item.waitFor({ timeout: 30_000 });
      expect(await item.textContent()).toContain('Spring open day');
      expect(await item.textContent()).toContain('from Sam');
      await item.locator('.badge[data-status="Waiting for your review"]').waitFor();

      // Compared with what the owner sent the writer: every changed part marked, the photo shown from this browser.
      await item.click();
      await editor.page.locator('.brief-title', { hasText: world.brief.title }).waitFor();
      expect(await editor.page.locator('.review-from').textContent()).toContain('From Sam');
      const title = editor.page.locator('.diff-row', { has: editor.page.locator('.diff-label', { hasText: /^TitleChanged$/ }) });
      expect(await title.locator('ins.diff-add').textContent()).toBe('Spring open day');
      const photo = editor.page.locator('.diff-row.changed img.diff-picture-img').first();
      await photo.waitFor();
      await expect
        .poll(() =>
          photo.evaluate((img) => {
            const shown = img as unknown as { complete: boolean; naturalWidth: number };
            return shown.complete && shown.naturalWidth > 0;
          })
        )
        .toBe(true);

      // Changes need feedback; once written, they are asked for, signed and sent.
      await editor.page.getByRole('button', { name: 'Request changes' }).click();
      await editor.page.getByText('Say what the writer should change.').waitFor();
      await editor.page.getByLabel('Feedback for the writer').fill('Open with the queue at the gate.');
      await editor.page.getByRole('button', { name: 'Request changes' }).click();
      await editor.page.locator('.decision .badge[data-status="Changes requested"]').waitFor({ timeout: 20_000 });

      // The owner's Builder collects revision 1: the mailbox lets its ciphertext go, and the Editor keeps its own copy.
      const [firstListed] = ((await owner.as('inbox/list', { after: 0 })).body.items as Receipt[]).filter((i) => i.kind === 'submission');
      const first = (await owner.as('inbox/fetch', { seq: firstListed.seq })).body;
      const lease = (await owner.as('lease/acquire', { holderId: newId() })).body.lease;
      const ack = { lease, seq: firstListed.seq, messageId: firstListed.messageId, digest: firstListed.digest };
      expect((await owner.as('inbox/ack', ack)).status).toBe(204);

      // The writer reads them, from an editor.
      await writer.page.reload();
      await badge(writer.page, 'Changes requested');
      expect(await writer.page.locator('.history-detail').first().textContent()).toContain('An editor asked for changes');
      expect(await writer.page.locator('.feedback').first().textContent()).toBe('Open with the queue at the gate.');

      // The writer revises and sends again: a new revision, which the earlier decision does not cover.
      await writer.page.locator('.title-input').fill('Spring open day, revised');
      await writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      await sendDraft();

      // The Editor sees revision 2, compared with the revision it reviewed, kept in its browser: only the title changed.
      await editor.page.reload();
      await editor.page.getByRole('heading', { name: 'Review queue' }).waitFor();
      const revised = editor.page.locator('.review-item', { hasText: 'Revision 2' });
      await revised.waitFor({ timeout: 30_000 });
      expect(await editor.page.locator('.review-item').count()).toBe(1);
      await revised.click();
      await editor.page.locator('.compare-bar select').waitFor();
      expect(await editor.page.locator('.compare-bar select option:checked').textContent()).toBe('Revision 1, which you reviewed');
      await editor.page.getByText('One part changed.').waitFor();
      expect(await editor.page.locator('.diff-row.changed ins.diff-add').textContent()).toBe(', revised');
      expect(await editor.page.locator('.history-item').count()).toBe(2);

      await editor.page.getByRole('button', { name: 'Approve this revision' }).click();
      await editor.page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
      await editor.page.locator('.decision .badge[data-status="Approved"]').waitFor({ timeout: 20_000 });
      // The first revision is not decided again, and says a newer one came.
      await editor.page.locator('.history-item button', { hasText: 'Revision 1' }).click();
      await editor.page.getByText('The writer sent a newer revision since this one.').waitFor();
      expect(await editor.page.getByRole('button', { name: 'Approve this revision' }).count()).toBe(0);

      // The owner's Builder opens the Editor's approval: signed by its device, about revision 2 and nothing else.
      const items = (await owner.as('inbox/list', { after: 0 })).body.items as Receipt[];
      expect(items.map((i) => i.kind)).toEqual(['decision', 'submission', 'decision']);
      const second = (await owner.as('inbox/fetch', { seq: items[1].seq })).body;
      const approval = (await owner.as('inbox/fetch', { seq: items[2].seq })).body;
      const editorDevice = await verifyGrantDevice(
        world.owner.signing.publicKey,
        world.mailboxId,
        approval.signer.registration,
        approval.signer.claim
      );
      const trust = {
        mailboxId: world.mailboxId,
        signerKey: editorDevice!.deviceKey,
        ownerSigningKeyId: await signingKeyId(world.owner.signing.publicKey),
        ownerKeyId: (world.owner.reader.recipient as { keyId: string }).keyId,
        subjectGrant: world.writer.scope,
        signerGrant: world.editor.scope
      };
      const sealed = { envelope: approval.envelope, body: approval.body.map((f: string) => fromBase64Url(f)!) };
      const opened = await openDecision(sealed, { ...trust, subject: second.envelope }, world.owner.reader);
      if (!opened.ok) throw new Error(opened.problem);
      expect(opened.value.body.decision).toBe('accept');
      expect(await openDecision(sealed, { ...trust, subject: first.envelope }, world.owner.reader)).toMatchObject({ ok: false });

      // And the writer sees revision 2 approved.
      await writer.page.reload();
      await badge(writer.page, 'Approved');
      expect([...writer.problems, ...editor.problems]).toEqual([]);
    } finally {
      await writer.context.close();
      await editor.context.close();
    }
  });

  it('keeps one decision when two tabs decide at once, resends it unchanged after a lost answer, and leaves an overtaken revision undecided', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const writerAddress = await owner.link();
    const editorAddress = await owner.link(world, world.editor.invitation);
    const writer = await tab();
    const a = await tab();
    // A second tab of the same Editor's browser.
    const b = await tab(a.context);
    try {
      // Two revisions sent before the Editor looks, the writer's clock going back an hour between them: the later one
      // is still the later one, and only it can be decided.
      await writer.page.clock.install();
      await writer.page.goto(writerAddress);
      await writer.page.locator('.title-input').fill('Spring open day');
      await writer.page.getByLabel('Subtitle').fill('A day in the garden');
      await writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      await writer.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(writer.page, 'Queued for owner');
      // The Editor's first tab holds revision 1 before revision 2 is sent.
      await a.page.goto(editorAddress);
      await a.page.locator('.review-item', { hasText: 'Revision 1' }).waitFor({ timeout: 30_000 });
      await writer.page.clock.setSystemTime(Date.now() - 3_600_000);
      await writer.page.locator('.title-input').fill('Spring open day, again');
      await writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      // A second tab opened on that saved draft, left behind while the first goes on and sends a newer one.
      const stale = await tab(writer.context);
      await stale.page.goto(writerAddress);
      await expect.poll(() => stale.page.locator('.title-input').inputValue()).toBe('Spring open day, again');
      await writer.page.getByLabel('Subtitle').fill('A day in the garden and the orchard');
      await writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
      await writer.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await expect.poll(() => writer.page.locator('.badge[data-status="Queued for owner"]').count(), { timeout: 20_000 }).toBe(2);
      // The tab left behind sends nothing older after it.
      await stale.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await stale.page.getByText('another tab saved a newer version of this draft').waitFor({ timeout: 20_000 });
      await stale.page.close();

      // Revision 2 listed for the first tab but not fetched: the queue says so rather than calling itself complete.
      await a.page.route('**/review/fetch', (route) => route.abort('failed'));
      await a.page.reload();
      await a.page.getByText('One submission could not be fetched from the mailbox just now').waitFor({ timeout: 30_000 });
      expect(await a.page.locator('.review-item', { hasText: 'Revision 1' }).count()).toBe(1);
      await a.page.unroute('**/review/fetch');

      // Fetched once it can be: the first tab loaded again, the second opened on the link.
      await a.page.reload();
      await b.page.goto(editorAddress);
      for (const t of [a, b]) {
        const latest = t.page.locator('.review-item', { hasText: 'Revision 2' });
        await latest.waitFor({ timeout: 30_000 });
        expect(await latest.textContent()).toContain('Spring open day, again');
        await latest.click();
        await t.page.getByRole('button', { name: 'Approve this revision' }).waitFor();
      }

      // The mailbox takes the first tab's decision, and its answer is lost on the way back.
      const lost: boolean[] = [];
      await a.page.route('**/mailboxes/*/decisions', async (route) => {
        lost.push((await route.fetch()).ok());
        await route.abort('failed');
      });
      await a.page.getByLabel('Feedback for the writer').fill('Lead with the queue at the gate.');
      await a.page.getByRole('button', { name: 'Request changes' }).click();
      await a.page.locator('.decision .badge[data-status="Sending your decision"]').waitFor({ timeout: 20_000 });
      // Taken by the mailbox, though the tab never heard so.
      expect(lost).toEqual([true]);

      // The second tab, still showing the revision undecided, approves it: the first decision stands, and it says so.
      await b.page.getByRole('button', { name: 'Approve this revision' }).click();
      await b.page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
      await b.page
        .locator('.decision .field-error', { hasText: 'This revision was decided in another tab meanwhile' })
        .waitFor({ timeout: 20_000 });
      await b.page.getByText('You asked for changes').waitFor();
      expect(await b.page.getByRole('button', { name: 'Approve this revision' }).count()).toBe(0);

      // Sent again, the same sealed decision: the mailbox answers with the receipt it gave the first time.
      await a.page.unroute('**/mailboxes/*/decisions');
      await a.page.getByRole('button', { name: 'Try again now' }).click();
      await a.page.locator('.decision .badge[data-status="Changes requested"]').waitFor({ timeout: 20_000 });
      const listed = (await owner.as('inbox/list', { after: 0 })).body.items as Receipt[];
      expect(listed.map((i) => i.kind)).toEqual(['submission', 'submission', 'decision']);

      // Revision 1, overtaken before anyone decided on it, is shown but cannot be decided.
      await a.page.locator('.history-item button', { hasText: 'Revision 1' }).click();
      await a.page.getByText('The writer sent a newer revision since this one.').waitFor();
      await a.page.getByText('Review that one instead.').waitFor();
      expect(await a.page.getByRole('button', { name: 'Request changes' }).count()).toBe(0);
      expect([...writer.problems, ...stale.problems, ...a.problems, ...b.problems]).toEqual([]);
    } finally {
      await writer.context.close();
      await a.context.close();
    }
  });

  it('keeps an older revision undecided once a newer one was read but could not be kept, even after the owner collects it', async () => {
    const world = await makeWorld({ now: Date.now(), certified: true });
    const owner = new Owner(world);
    await owner.create();
    const writerAddress = await owner.link();
    const editorAddress = await owner.link(world, world.editor.invitation);
    const writer = await tab();
    const editor = await tab();
    const saved = () => writer.page.locator('.save-state[data-state="saved"]', { hasText: 'Saved in this browser' }).waitFor();
    // The queue read again now, as when the tab is shown again, rather than at the next minute.
    const readAgain = async (shown: ReturnType<Page['getByText']>, count: number) =>
      expect
        .poll(
          async () => {
            await editor.page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
            return shown.count();
          },
          { timeout: 30_000 }
        )
        .toBe(count);
    try {
      await writer.page.goto(writerAddress);
      await writer.page.locator('.title-input').fill('Spring open day');
      await writer.page.getByLabel('Subtitle').fill('A day in the garden');
      await saved();
      await writer.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await badge(writer.page, 'Queued for owner');
      await editor.page.goto(editorAddress);
      await editor.page.locator('.review-item', { hasText: 'Revision 1' }).waitFor({ timeout: 30_000 });

      // Revision 2 comes while the Editor's storage is full: read and checked, but not kept.
      await editor.page.evaluate(`(() => {
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (names, mode) {
          if (mode === 'readwrite' && [].concat(names).includes('reviewPhotos'))
            throw new DOMException('The storage is full.', 'QuotaExceededError');
          return transaction.apply(this, arguments);
        };
      })()`);
      await writer.page.locator('.title-input').fill('Spring open day, again');
      await saved();
      await writer.page.getByRole('button', { name: 'Send to the site owner' }).click();
      await expect.poll(() => writer.page.locator('.badge[data-status="Queued for owner"]').count(), { timeout: 20_000 }).toBe(2);
      const full = editor.page.getByText('One submission could not be kept in this browser');
      await readAgain(full, 1);

      // The owner's Builder collects revision 2, so the mailbox lists it to the Editor no more: revision 1 still waits.
      const second = ((await owner.as('inbox/list', { after: 0 })).body.items as Receipt[]).filter((i) => i.kind === 'submission')[1];
      await owner.as('inbox/fetch', { seq: second.seq });
      const lease = (await owner.as('lease/acquire', { holderId: newId() })).body.lease;
      expect((await owner.as('inbox/ack', { lease, seq: second.seq, messageId: second.messageId, digest: second.digest })).status).toBe(
        204
      );
      await readAgain(full, 0);
      await editor.page.locator('.review-item', { hasText: 'Revision 1' }).click();
      await editor.page.getByText('The writer sent a newer revision since, which this browser read but has not kept').waitFor();
      expect(await editor.page.getByRole('button', { name: 'Approve this revision' }).count()).toBe(0);
      // Nothing logged but the revision that could not be kept.
      expect([...writer.problems, ...editor.problems.filter((p) => !p.startsWith('Could not keep a submission for review'))]).toEqual([]);
    } finally {
      await writer.context.close();
      await editor.context.close();
    }
  });
});
