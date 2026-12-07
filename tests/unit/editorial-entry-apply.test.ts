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
          title: 'Spring open day',
          slug: 'spring-open-day',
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
  const deps = {
    session: s,
    staging,
    importImage: (fileName: string, bytes: Buffer, known: Parameters<typeof importImageBytes>[3]) =>
      importImageBytes(dir, fileName, bytes, known),
    now: () => 1_780_000_000_000
  };
  return { dir, s, staging, deps };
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
  it('accepts it as a draft entry, promoting only the picture it places, and records the decision once', async () => {
    const { dir, s, staging, deps } = await setup();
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
    expect(images(s.state)).toHaveLength(before + 1);
    const promoted = images(s.state).find((a) => a.id === made.featuredImage)!;
    expect(made.body).toEqual([{ type: 'image', assetId: promoted.id, alt: 'Stalls', caption: 'Morning' }]);
    expect(existsSync(join(dir, promoted.file))).toBe(true);
    // Left out of the website while it is a draft.
    expect(Object.keys(publishedState(s.state).collections.stories.entries)).not.toContain(made.id);
    expect(records(dir, 'decisions')).toHaveLength(1);

    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({
      status: 'decided',
      record: { decision: 'accept-draft', outcome: 'created', entryId: made.id }
    });
    expect(s.revision).toBe(revision);
  });

  it('approves it onto the website', async () => {
    const { s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, null, (d) => (d.title = 'Autumn fair'));
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'created' });
    expect(stories(s)[editorialEntryId(ref)].draft).toBe(false);
    expect(Object.keys(publishedState(s.state).collections.stories.entries)).toContain(editorialEntryId(ref));
  });
});

describe('deciding a revision', () => {
  it('keeps a published entry’s accepted revision staged, the live page as it was, until it is approved', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Spring open day, 2026'));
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
    expect(await staging.accepted(ref)).toMatchObject({ entryId: 'en_live1', collectionId: 'stories' });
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
    const first = await stage(s, staging, 'en_plan1', (d) => (d.excerpt = 'The plan.'));
    expect(await decideEntryProposal(deps, first.ref, 'accept-draft')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ excerpt: 'The plan.', draft: true });
    const second = await stage(s, staging, 'en_plan1', (d) => (d.title = 'Summer plans'));
    expect(await decideEntryProposal(deps, second.ref, 'approve')).toMatchObject({ status: 'updated' });
    expect(stories(s).en_plan1).toMatchObject({ title: 'Summer plans', excerpt: 'The plan.', draft: false });
  });

  it('lands nothing over a place the host changed too, and says how each place stands', async () => {
    const { dir, s, staging, deps } = await setup();
    const { ref } = await stage(s, staging, 'en_live1', (d) => (d.title = 'Writer’s title'));
    await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', title: 'Host’s title' }] },
      { label: 'Retitle' }
    );
    const revision = s.revision;
    expect(await decideEntryProposal(deps, ref, 'approve')).toEqual({
      status: 'conflict',
      conflicts: [{ path: 'title', base: 'Spring open day', current: 'Host’s title', proposed: 'Writer’s title', conflict: true }]
    });
    expect(s.revision).toBe(revision);
    expect(records(dir, 'intents')).toEqual([]);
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
    const count = { images: images(s.state).length, entries: Object.keys(stories(s)).length, revision: s.revision };
    // The app stopped after the project was saved, before the decision was recorded.
    rmSync(join(dir, EDITORIAL_DIR, 'decisions'), { recursive: true });
    expect(await decideEntryProposal(deps, ref, 'approve')).toMatchObject({ status: 'unchanged' });
    expect({ images: images(s.state).length, entries: Object.keys(stories(s)).length, revision: s.revision }).toEqual(count);
    expect(await staging.decision(ref)).toMatchObject({ outcome: 'unchanged', decision: 'approve' });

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
    const ai = await s.apply({ operations }, { label: 'AI', source: 'ai', editorialSync: grant });
    expect(ai.error).toMatchObject({ code: 'SCOPE_MISMATCH' });
    const slug = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_live1', slug: 'moved' }] },
      { label: 'Move', editorialSync: grant }
    );
    expect(slug.error).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(stories(s).en_live1).toMatchObject({ title: 'Spring open day', slug: 'spring-open-day' });
  });
});
