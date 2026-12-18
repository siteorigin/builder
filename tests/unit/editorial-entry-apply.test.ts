/**
 * Landing the host's decision about a contributor's entry proposal in a real project (#4336): a new entry made as a
 * draft or published, a revision of a draft changed in place, and one of a published entry kept staged (the live page
 * untouched) until it is approved. Only the pictures a proposal places reach the library, each once. A decision is
 * recorded once it lands, and one that stopped part way is recognised: never landed a second time on its own.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import type { EntryBrief, EntryDraft, SubmissionBody } from '@shared/editorial/briefs';
import { newId, randomBytes, toBase64Url } from '@shared/editorial/bytes';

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
const { importImageBytes } = await import('../../src/main/project/assets');
const { createStarterState } = await import('@catalogue/starters');
const { publishedState } = await import('@engine/published-state');
const { issueEntryBrief } = await import('@pipeline/editorial-entries');
const { createEditorialStaging, EDITORIAL_DIR } = await import('../../src/main/editorial/staging');
const { decideEntryProposal, editorialEntryId } = await import('../../src/main/editorial/entries');
const { placeToken } = await import('@shared/editorial/review');
type Session = InstanceType<typeof ProjectSession>;
type Staging = ReturnType<typeof createEditorialStaging>;

vi.setConfig({ testTimeout: 30_000 });
const dirs: string[] = [];
const open: Session[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

const jpeg = (r: number) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g: 120, b: 60 } } })
    .jpeg()
    .toBuffer();

const MAILBOX = newId();

/** A project with a Stories collection holding a published entry and a draft. */
async function setup() {
  const dir = temp('so-editorial-entries-');
  env.userData = temp('so-userdata-');
  const s = await ProjectSession.create(dir, createStarterState('business', 'Harbour', false));
  open.push(s);
  const r = await s.apply(
    {
      operations: [
        { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' },
        {
          type: 'collection.create',
          collectionId: 'stories',
          name: 'Stories',
          route: '/stories/',
          taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' }, events: { label: 'Events' } } } },
          fields: {
            subtitle: { type: 'string', label: 'Subtitle', default: '' },
            cover: { type: 'image', label: 'Cover', default: { assetId: null, alt: '' } }
          }
        },
        {
          type: 'entry.create',
          collectionId: 'stories',
          entryId: 'en_live1',
          // Its address made from its title, never exported: a contributor's new title still leaves it (#6936).
          title: 'Spring open day',
          draft: false,
          publishedAt: '2026-03-01',
          excerpt: 'What we saw.',
          terms: { categories: ['news'] },
          body: [{ type: 'p', spans: [{ text: 'Hello.' }] }]
        },
        { type: 'entry.create', collectionId: 'stories', entryId: 'en_plan1', title: 'Summer plan', draft: true }
      ] as EditOperation[]
    },
    { label: 'Add the stories' }
  );
  expect(r.error?.message).toBeUndefined();
  const staging = createEditorialStaging(dir);
  const imported: string[] = [];
  const deps = {
    session: s,
    staging,
    importImage: (fileName: string, bytes: Buffer, known: Parameters<typeof importImageBytes>[3]) => {
      imported.push(fileName);
      return importImageBytes(dir, fileName, bytes, known);
    },
    current: () => true,
    now: () => 1_780_000_000_000
  };
  return { dir, s, staging, deps, imported };
}

/**
 * A received proposal answering a brief for `entryId` (a new entry when null), its draft made by `edit` from what the
 * brief starts from, with `pictures` attached in order.
 */
async function stage(
  s: Session,
  staging: Staging,
  entryId: string | null,
  edit: (draft: EntryDraft, attached: string[]) => void,
  pictures: Buffer[] = []
) {
  const brief = (await issueEntryBrief(s.state, {
    assignmentId: newId(),
    title: 'A story',
    instructions: 'Write it.',
    collectionId: 'stories',
    entryId,
    authorId: 'au_ana1'
  })) as EntryBrief;
  const attached = pictures.map(() => newId());
  const draft = structuredClone(brief.snapshot) as EntryDraft;
  edit(draft, attached);
  const attachments = [];
  for (const [i, data] of pictures.entries()) {
    const hash = await staging.putMedia(data);
    attachments.push({
      attachmentId: attached[i],
      name: `photo-${i}.jpeg`,
      mediaType: 'image/jpeg' as const,
      hash,
      bytes: data.length,
      width: 64,
      height: 48
    });
  }
  const body: SubmissionBody = {
    v: 1,
    target: 'entry',
    assignmentId: brief.assignmentId,
    baseDigest: brief.baseDigest,
    attachments: attachments.map((a) => ({ attachmentId: a.attachmentId, mediaType: a.mediaType, name: a.name, bytes: a.bytes })),
    draft
  };
  const ref = { mailboxId: MAILBOX, submissionId: newId(), payloadDigest: toBase64Url(randomBytes(32)) };
  await staging.putProposal({
    context: {
      v: 1,
      kind: 'submission',
      mailboxId: ref.mailboxId,
      grantId: newId(),
      generation: 1,
      deviceKeyId: toBase64Url(randomBytes(32)),
      submissionId: ref.submissionId,
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      createdAt: 1_780_000_000_000
    },
    payloadDigest: ref.payloadDigest,
    brief,
    body,
    attachments
  });
  await staging.putReceipt(ref);
  return { ref, brief, attached };
}

const images = (state: ProjectState) => Object.values(state.assets.assets).filter((a) => a.kind === 'image');
const stories = (s: Session) => s.state.collections.stories.entries;
const records = (dir: string, kind: string) =>
  existsSync(join(dir, EDITORIAL_DIR, kind)) ? readdirSync(join(dir, EDITORIAL_DIR, kind)) : [];

describe('deciding a new entry', () => {
  it('makes nothing of a plain approval of a new entry, shown as public already, once the entry is gone (#4345)', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, null, (d) => {
      d.title = 'Autumn fair';
    });
    // Approve, not Approve and publish: what the owner was shown was an entry on the website already.
    expect(await decideEntryProposal(deps, ref, 'approve', { publish: false })).toMatchObject({ status: 'refused' });
    expect(stories(s)[editorialEntryId(ref)]).toBeUndefined();
    expect(records(dir, 'decisions')).toHaveLength(0);
    // Accepting it as a draft makes it all the same: a draft is never public.
    expect(await decideEntryProposal(deps, ref, 'accept-draft', { publish: false })).toMatchObject({ status: 'created' });
    expect(stories(s)[editorialEntryId(ref)]).toMatchObject({ draft: true });
  });

  it('accepts it as a draft entry, promoting only the picture it places, and records the decision once', async () => {
    const { dir, s, staging, deps, imported } = await setup();
    const before = images(s.state).length;
    const { ref } = await stage(
      s,
      staging,
      null,
      (d, [placed]) => {
        d.title = 'Autumn fair';
        d.featuredImage = { source: { attachmentId: placed }, alt: 'Apples' };
        d.body = [{ type: 'image', image: { source: { attachmentId: placed }, alt: 'Stalls' }, caption: 'Morning' }];
        d.terms = { categories: ['events'] };
        d.values = { subtitle: 'Apples and pears' };
      },
      [await jpeg(10), await jpeg(200)]
    );
    const result = await decideEntryProposal(deps, ref, 'accept-draft');
    expect(result).toMatchObject({
      status: 'created',
      target: { collectionId: 'stories', entryId: editorialEntryId(ref), mode: 'create' }
    });
    const made = stories(s)[editorialEntryId(ref)];
    expect(made).toMatchObject({
      title: 'Autumn fair',
      draft: true,
      terms: { categories: ['events'] },
      values: { subtitle: 'Apples and pears' }
    });
    expect(made.authors).toEqual([{ authorId: 'au_ana1' }]);
    // One picture promoted, placed twice; the unplaced attachment stays staged.
    expect(imported).toEqual(['photo-0.jpg']);
    expect(images(s.state)).toHaveLength(before + 1);
    const promoted = images(s.state).find((a) => a.id === made.featuredImage)!;
    expect(made.body).toEqual([{ type: 'image', assetId: promoted.id, alt: 'Stalls', caption: 'Morning' }]);
    expect(existsSync(join(dir, promoted.file))).toBe(true);
    // Left out of the website while it is a draft.
    expect(Object.keys(publishedState(s.state).collections.stories.entries)).not.toContain(made.id);
    expect(records(dir, 'decisions')).toHaveLength(1);

    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({
      status: 'decided',
      record: { decision: 'accept-draft', outcome: 'created', entryId: made.id }
    });

    // The host polishes the draft, then approves it: published as the host left it, the proposal not written again.
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: made.id, title: 'The autumn fair' }] },
      { label: 'Polish' }
    );
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({
      status: 'updated',
      target: { entryId: made.id, mode: 'update' }
    });
    expect(stories(s)[made.id]).toMatchObject({ title: 'The autumn fair', draft: false, featuredImage: promoted.id });
    expect(imported).toEqual(['photo-0.jpg']);
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({
      status: 'decided',
      record: { decision: 'approve', outcome: 'updated' }
    });
    expect(s.revision).toBe(revision);
  });

  it('approves it onto the website', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, null, (d) => (d.title = 'Autumn fair'));
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'created' });
    expect(stories(s)[editorialEntryId(ref)]).toMatchObject({ title: 'Autumn fair', draft: false });
    expect(Object.keys(publishedState(s.state).collections.stories.entries)).toContain(editorialEntryId(ref));
  });

  it('promotes one picture for two attachments of the same bytes', async () => {
    const { s, staging, deps, imported } = await setup();
    const photo = await jpeg(90);
    const before = images(s.state).length;
    const { ref } = await stage(
      s,
      staging,
      null,
      (d, [a, b]) => {
        d.title = 'Twins';
        d.featuredImage = { source: { attachmentId: a }, alt: 'One' };
        d.body = [{ type: 'image', image: { source: { attachmentId: b }, alt: 'Two' } }];
      },
      [photo, photo]
    );
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'created' });
    const made = stories(s)[editorialEntryId(ref)];
    expect(images(s.state)).toHaveLength(before + 1);
    expect(made.body).toEqual([{ type: 'image', assetId: made.featuredImage, alt: 'Two' }]);
    expect(imported).toHaveLength(2);
  });
});

describe('deciding a revision', () => {
  it('keeps a published entry’s accepted revision staged, the live page as it was, until it is approved', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref, brief } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
    const revision = s.revision;
    const live = structuredClone(stories(s).en_live1);
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({
      status: 'staged',
      target: { entryId: 'en_live1', mode: 'update' }
    });
    // Nothing of the project changed: the entry is still on the website, as it was.
    expect(s.revision).toBe(revision);
    expect(stories(s).en_live1).toEqual(live);
    expect(Object.keys(publishedState(s.state).collections.stories.entries)).toContain('en_live1');
    expect(await staging.accepted(ref)).toEqual({
      mailboxId: ref.mailboxId,
      submissionId: ref.submissionId,
      payloadDigest: ref.payloadDigest,
      collectionId: 'stories',
      entryId: 'en_live1',
      baseDigest: brief.baseDigest,
      at: 1_780_000_000_000
    });
    expect(records(dir, 'decisions')).toEqual([]);

    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_live1).toMatchObject({
      title: 'Spring open day, 2026',
      draft: false,
      slug: 'spring-open-day',
      publishedAt: '2026-03-01'
    });
  });

  it('changes a draft entry in place, and publishes it when approved', async () => {
    const { s, staging, deps } = await setup();
    const first = await stage(s, staging, 'en_plan1', (d) => {
      d.excerpt = 'The plan.';
      d.values = { subtitle: 'For June' };
    });
    expect(await decideEntryProposal(deps, first.ref, 'accept-draft')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ excerpt: 'The plan.', values: { subtitle: 'For June' }, draft: true });
    const second = await stage(s, staging, 'en_plan1', (d) => (d.title = 'Summer plans'));
    expect(await decideEntryProposal(deps, second.ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ title: 'Summer plans', excerpt: 'The plan.', draft: false });
  });

  it('lands nothing over a place the host changed too, and says how each place stands', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => {
      d.title = 'Writer’s title';
      d.excerpt = 'Writer’s summary.';
    });
    await s.apply(
      {
        operations: [
          { type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title: 'Host’s title', excerpt: 'Host’s summary.' }
        ]
      },
      { label: 'Retitle' }
    );
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve')).toEqual({
      status: 'conflict',
      conflicts: [
        { path: 'title', base: 'Spring open day', current: 'Host’s title', proposed: 'Writer’s title', conflict: true },
        { path: 'excerpt', base: 'What we saw.', current: 'Host’s summary.', proposed: 'Writer’s summary.', conflict: true }
      ]
    });
    expect(s.revision).toBe(revision);
    expect(records(dir, 'intents')).toEqual([]);
  });

  it('lands the owner’s choice at each place both changed, only while the place holds what the choice saw (#4345)', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => {
      d.title = 'Writer’s title';
      d.excerpt = 'Writer’s summary.';
      d.seo.title = 'Writer’s search title';
    });
    await s.apply(
      {
        operations: [
          { type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title: 'Host’s title', excerpt: 'Host’s summary.' }
        ]
      },
      { label: 'Retitle' }
    );
    // A choice made against what the entry held before the host's change is no choice about it now.
    const stale = await decideEntryProposal(deps, ref, 'approve', {
      choices: [
        { place: 'title', take: 'writer', current: placeToken('Spring open day') },
        { place: 'excerpt', take: 'mine', current: placeToken('Host’s summary.') }
      ]
    });
    // The title's choice saw another value, so it is asked again; the summary's holds, and is no conflict.
    expect(stale.status).toBe('conflict');
    expect((stale as { conflicts: { path: string; conflict: boolean }[] }).conflicts.map((c) => [c.path, c.conflict])).toEqual([
      ['title', true],
      ['excerpt', false]
    ]);
    expect(stories(s).en_live1.title).toBe('Host’s title');

    // Keeping their own title, then putting it back as the brief had it: asked again, never taken for the writer's.
    const retitle = (title: string) =>
      s.apply({ operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title }] }, { label: 'Retitle' });
    await retitle('Spring open day');
    const restored = await decideEntryProposal(deps, ref, 'approve', {
      choices: [
        { place: 'title', take: 'mine', current: placeToken('Host’s title') },
        { place: 'excerpt', take: 'mine', current: placeToken('Host’s summary.') }
      ]
    });
    expect(restored.status).toBe('conflict');
    expect(stories(s).en_live1.title).toBe('Spring open day');
    await retitle('Host’s title');

    expect(
      await decideEntryProposal(deps, ref, 'approve', {
        choices: [
          { place: 'title', take: 'writer', current: placeToken('Host’s title') },
          { place: 'excerpt', take: 'mine', current: placeToken('Host’s summary.') }
        ]
      })
    ).toMatchObject({ status: 'updated' });
    // The writer's title over the host's, the host's summary kept, and the place only the writer changed landed.
    expect(stories(s).en_live1).toMatchObject({
      title: 'Writer’s title',
      excerpt: 'Host’s summary.',
      seo: { title: 'Writer’s search title' },
      draft: false
    });
  });
});

describe('an unattended approval (#4341)', () => {
  it('lands only on the entry exactly as its brief showed it: a change elsewhere in the entry leaves it for review', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Writer’s title'));
    const proposal = (await staging.proposal(ref))!;
    // The host changed a place the writer left alone: a hand-made approval keeps the host's change and lands the rest.
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', excerpt: 'Host’s summary.' }] },
      { label: 'Summary' }
    );
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve', { unattended: proposal })).toEqual({
      status: 'refused',
      reason: 'The entry changed since the brief was issued.'
    });
    expect(s.revision).toBe(revision);
    expect(stories(s).en_live1.title).toBe('Spring open day');
    // Unattended, an approval is never landed again, nor anything but an approval.
    expect(await decideEntryProposal(deps, ref, 'accept-draft', { unattended: proposal })).toMatchObject({ status: 'refused' });
    expect(await decideEntryProposal(deps, ref, 'approve', { unattended: proposal, again: true })).toMatchObject({ status: 'refused' });
  });

  it('lands a clean one as the owner’s approval would, and never takes an entry already there for its own', async () => {
    const { s, staging, deps } = await setup();
    const clean = await stage(s, staging, 'en_live1', (d) => (d.title = 'Writer’s title'));
    expect(await decideEntryProposal(deps, clean.ref, 'approve', { unattended: (await staging.proposal(clean.ref))! })).toMatchObject({
      status: 'updated'
    });
    expect(stories(s).en_live1.title).toBe('Writer’s title');
    // A new entry whose ID is in the project already (an earlier try's, or anything's): left for the owner.
    const made = await stage(s, staging, null, (d) => (d.title = 'A new one'));
    expect(await decideEntryProposal(deps, made.ref, 'accept-draft')).toMatchObject({ status: 'created' });
    expect(await decideEntryProposal(deps, made.ref, 'approve', { unattended: (await staging.proposal(made.ref))! })).toEqual({
      status: 'refused',
      reason: 'An entry from this submission is in the project already.'
    });
  });

  it('is stopped by the fence it was given as late as its journal taking its place', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Writer’s title'));
    // Asked as the save's turn comes, as its guard is first asked, and as its journal is about to take its place: the
    // fence falls just before that last.
    let asked = -1;
    const fenced = {
      ...deps,
      session: {
        get state() {
          return s.state;
        },
        get revision() {
          return s.revision;
        },
        withImport: <T>(fn: () => Promise<T>) => s.withImport(fn),
        apply: (batch: Parameters<Session['apply']>[0], opts: Parameters<Session['apply']>[1]) => {
          asked = 0;
          return s.apply(batch, opts);
        }
      },
      current: () => asked < 0 || ++asked < 3
    };
    const revision = s.revision;
    const result = await decideEntryProposal(fenced, ref, 'approve', { unattended: (await staging.proposal(ref))! });
    expect(asked).toBe(3);
    expect(result).toEqual({ status: 'refused', reason: 'The decision was stopped.' });
    expect(s.revision).toBe(revision);
    expect(stories(s).en_live1.title).toBe('Spring open day');
  });
});

describe('a decision stopped part way', () => {
  it('is recognised once landed, whatever record was lost, and never adds its entry or picture twice', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(
      s,
      staging,
      null,
      (d, [placed]) => {
        d.title = 'Autumn fair';
        d.featuredImage = { source: { attachmentId: placed }, alt: 'Apples' };
      },
      [await jpeg(10)]
    );
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'created' });
    expect(await staging.intent(ref, 'approve')).toMatchObject({ decision: 'approve', mode: 'create', entryId: editorialEntryId(ref) });
    const count = { images: images(s.state).length, entries: Object.keys(stories(s)).length, revision: s.revision };
    // The app stopped after the project was saved, before the decision was recorded.
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'unchanged' });
    expect({ images: images(s.state).length, entries: Object.keys(stories(s)).length, revision: s.revision }).toEqual(count);
    expect(await staging.decision(ref, 'approve')).toMatchObject({ outcome: 'unchanged', decision: 'approve' });

    const revised = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
    expect(await decideEntryProposal(deps, revised.ref, 'approve')).toMatchObject({ status: 'updated' });
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    const at = s.revision;
    expect(await decideEntryProposal(deps, revised.ref, 'approve')).toMatchObject({ status: 'unchanged' });
    expect(s.revision).toBe(at);
  });

  it('lands again only when the host says so, when the project does not hold it', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'updated' });
    // Stopped before its record, then the entry was put back as it was (a copy synced in from elsewhere, say).
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title: 'Spring open day' }] },
      { label: 'Put back' }
    );
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'interrupted', target: { entryId: 'en_live1' } });
    expect(s.revision).toBe(revision);
    expect(stories(s).en_live1.title).toBe('Spring open day');
    expect(await decideEntryProposal(deps, ref, 'approve', { again: true })).toMatchObject({ status: 'updated' });
    expect(stories(s).en_live1.title).toBe('Spring open day, 2026');
  });

  it('records what this decision found, never what an earlier try meant to do', async () => {
    const { s, staging, deps } = await setup();
    // The draft holds the proposal as it is; an Approve stopped after its intent, before anything was saved.
    const { ref } = await stage(s, staging, 'en_plan1', () => undefined);
    await staging.putIntent({ ...ref, decision: 'approve', collectionId: 'stories', entryId: 'en_plan1', mode: 'update', at: 1 });
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'interrupted' });
    expect(stories(s).en_plan1.draft).toBe(true);
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({ status: 'unchanged' });
    expect(await staging.decision(ref, 'accept-draft')).toMatchObject({ decision: 'accept-draft', outcome: 'unchanged' });
    expect(await staging.decision(ref, 'approve')).toBeNull();
    expect(stories(s).en_plan1.draft).toBe(true);
    // Approving it still publishes it, once the host says the stopped Approve may land.
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'interrupted' });
    expect(await decideEntryProposal(deps, ref, 'approve', { again: true })).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1.draft).toBe(false);
  });

  it('publishes an entry accepted as a draft whose record was lost, when it is approved', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, null, (d) => (d.title = 'Autumn fair'));
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({ status: 'created' });
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s)[editorialEntryId(ref)].draft).toBe(false);
    expect(await staging.decision(ref, 'approve')).toMatchObject({ outcome: 'updated' });
  });

  it('takes back its own intent when the entry goes while its pictures are promoted', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(
      s,
      staging,
      'en_live1',
      (d, [placed]) => (d.featuredImage = { source: { attachmentId: placed }, alt: 'Hall' }),
      [await jpeg(30)]
    );
    const importing = deps.importImage;
    let intended: unknown = null;
    deps.importImage = async (...args) => {
      intended = await staging.intent(ref, 'approve');
      await s.apply({ operations: [{ type: 'entry.remove', collectionId: 'stories', entryId: 'en_live1' }] }, { label: 'Remove' });
      return importing(...args);
    };
    const result = await decideEntryProposal(deps, ref, 'approve');
    expect(result).toMatchObject({ status: 'refused' });
    // Kept while the pictures were promoted, then taken back: the save was refused, and nothing landed.
    expect(intended).toMatchObject({ decision: 'approve', entryId: 'en_live1' });
    expect(records(dir, 'intents')).toEqual([]);
    expect(records(dir, 'decisions')).toEqual([]);
  });

  it('writes nothing once the project is no longer open', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
    const revision = s.revision;
    deps.current = () => false;
    expect(await decideEntryProposal(deps, ref, 'approve')).toEqual({ status: 'refused', reason: 'The project is no longer open.' });
    expect(s.revision).toBe(revision);
    expect(records(dir, 'intents')).toEqual([]);
    // Closed while it was being planned: still nothing.
    let asked = 0;
    deps.current = () => asked++ === 0;
    expect(await decideEntryProposal(deps, ref, 'approve')).toEqual({ status: 'refused', reason: 'The project is no longer open.' });
    expect(s.revision).toBe(revision);
    expect(records(dir, 'intents')).toEqual([]);
  });

  it('lands the proposal itself when its acceptance into the draft was taken back before approving', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_plan1', (d) => (d.title = 'Summer plans'));
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({ status: 'updated' });
    // The host takes the acceptance back (as Undo would), then approves the proposal.
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_plan1', title: 'Summer plan' }] },
      { label: 'Undo' }
    );
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ title: 'Summer plans', draft: false });
  });

  it('never lands an approval over an acceptance that may have saved unrecorded, unless the host says so', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_plan1', (d) => (d.title = 'Summer plans'));
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({ status: 'updated' });
    // Stopped after the save, before the acceptance was recorded; then the change was taken back.
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_plan1', title: 'Summer plan' }] },
      { label: 'Undo' }
    );
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'interrupted' });
    expect(s.revision).toBe(revision);
    expect(await decideEntryProposal(deps, ref, 'approve', { again: true })).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ title: 'Summer plans', draft: false });
  });

  it('publishes a draft that holds an acceptance whose record was lost, writing nothing of the proposal again', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_plan1', (d) => (d.title = 'Summer plans'));
    expect(await decideEntryProposal(deps, ref, 'accept-draft')).toMatchObject({ status: 'updated' });
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ title: 'Summer plans', draft: false });
  });

  it('stops when another try kept its intent first', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
    await staging.putIntent({ ...ref, decision: 'approve', collectionId: 'stories', entryId: 'en_live1', mode: 'update', at: 1 });
    // Read before the other try kept it: only the claim finds it.
    const racing = { ...staging, intent: async () => null };
    const revision = s.revision;
    expect(await decideEntryProposal({ ...deps, staging: racing }, ref, 'approve')).toMatchObject({ status: 'interrupted' });
    expect(s.revision).toBe(revision);
    expect(stories(s).en_live1.title).toBe('Spring open day');
  });

  it('keeps no record once the project stops wanting it while the write waits its turn', async () => {
    const { dir, staging } = await setup();
    const ref = { mailboxId: MAILBOX, submissionId: newId(), payloadDigest: toBase64Url(randomBytes(32)) };
    const intent = { ...ref, decision: 'approve' as const, collectionId: 'stories', entryId: 'en_live1', mode: 'update' as const, at: 1 };
    expect(await staging.putIntent(intent, () => false)).toBeNull();
    expect(
      await staging.putAccepted({ ...ref, collectionId: 'stories', entryId: 'en_live1', baseDigest: ref.payloadDigest, at: 1 }, () => false)
    ).toBeNull();
    expect(records(dir, 'intents')).toEqual([]);
    expect(records(dir, 'accepted')).toEqual([]);
    expect(await staging.putIntent(intent)).toEqual({ intent, stored: true });
    expect(await staging.putIntent({ ...intent, at: 2 })).toEqual({ intent, stored: false });
  });

  it('gives a library picture whose file went its file back, rather than adding it again', async () => {
    const { dir, s, staging, deps } = await setup();
    const photo = await jpeg(10);
    const first = await stage(
      s,
      staging,
      null,
      (d, [placed]) => {
        d.title = 'Autumn fair';
        d.featuredImage = { source: { attachmentId: placed }, alt: 'Apples' };
      },
      [photo]
    );
    await decideEntryProposal(deps, first.ref, 'approve');
    const promoted = images(s.state).find((a) => a.id === stories(s)[editorialEntryId(first.ref)].featuredImage)!;
    rmSync(join(dir, promoted.file));
    const count = images(s.state).length;
    const second = await stage(
      s,
      staging,
      null,
      (d, [placed]) => {
        d.title = 'Winter fair';
        d.featuredImage = { source: { attachmentId: placed }, alt: 'Apples again' };
      },
      [photo]
    );
    expect(await decideEntryProposal(deps, second.ref, 'approve')).toMatchObject({ status: 'created' });
    expect(images(s.state)).toHaveLength(count);
    expect(stories(s)[editorialEntryId(second.ref)].featuredImage).toBe(promoted.id);
    expect(existsSync(join(dir, promoted.file))).toBe(true);
  });
});

describe('the editorial grant in a session', () => {
  it('is refused to anyone but the host’s own decision', async () => {
    const { s } = await setup();
    const grant = { target: { kind: 'entry' as const, collectionId: 'stories', entryId: 'en_live1', mode: 'update' as const }, assets: [] };
    const operations: EditOperation[] = [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title: 'Changed' }];
    for (const opts of [
      { source: 'ai' as const },
      { source: 'system' as const },
      {},
      { source: 'user' as const, guestName: 'Guest' },
      { source: 'user' as const, guard: () => null }
    ]) {
      const refused = await s.apply({ operations }, { label: 'Not the host', ...opts, editorialSync: grant });
      expect(refused.error, JSON.stringify(opts)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    }
    // An edit saved as steps is refused before it gets so far.
    expect((await s.apply({ operations }, { label: 'Steps', source: 'user', steps: ['a'], editorialSync: grant })).ok).toBe(false);
    const slug = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', slug: 'moved' }] },
      { label: 'Move', source: 'user', editorialSync: grant }
    );
    expect(slug.error?.message).toMatch(/slug/);
    expect(slug.error).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(stories(s).en_live1).toMatchObject({ title: 'Spring open day', slug: 'spring-open-day' });
  });
});
