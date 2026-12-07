/**
 * Accepting a contributor's staged page (#4337): the pictures it places leave `.siteorigin/editorial/` for the library
 * only once the proposal checks out against the page, the page's edits and those pictures are saved as one step, and
 * the save is refused when the project it would leave changed more than the proposal may.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, InstanceNode, ProjectState } from '@shared/types';
import type { Brief, SubmissionBody } from '@shared/editorial/briefs';
import { newId, randomBytes, toBase64Url } from '@shared/editorial/bytes';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { extractDocumentPageBrief, extractPageCopyBrief } from '@engine/editorial-pages';
import { acceptedPageId, applyPageProposal, changedElsewhere, type PageApplyHost } from '../../src/main/editorial/apply-pages';
import { createEditorialStaging } from '../../src/main/editorial/staging';
import { NOW } from './editorial-fixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-editorial-apply-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const apply = (state: ProjectState, ops: EditOperation[]) => applyOperations(state, ops).state;
const owner = { kind: 'page' as const, id: 'pg_about001' };

const LIBRARY_PICTURE: AssetRecord = {
  id: 'as_bread01',
  name: 'Bread',
  file: 'bread.png',
  mime: 'image/png',
  bytes: 10,
  hash: 'b'.repeat(64),
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 10,
  height: 10
};

/** A blank Foundation site whose About page holds a hero, showing a library picture, and a text section. */
function designed(): ProjectState {
  return apply(createStarterState('blank', 'Acme', false), [
    { type: 'asset.add', asset: LIBRARY_PICTURE } as EditOperation,
    { type: 'page.create', pageId: 'pg_about001', title: 'About', route: '/about/' } as EditOperation,
    {
      type: 'node.insert',
      owner,
      newNodeId: 'n_hero0001',
      componentId: 'hero.split',
      props: { heading: 'We make bread', image: { assetId: LIBRARY_PICTURE.id, alt: 'Bread' } }
    } as EditOperation,
    {
      type: 'node.insert',
      owner,
      newNodeId: 'n_text0001',
      componentId: 'content.text',
      props: { heading: 'Story', body: [{ type: 'p', spans: [{ text: 'Since 1990.' }] }] }
    } as EditOperation
  ]);
}

/** The open project, saving as the session does: at its revision, through the batch's guard, as one step. */
function host(initial: ProjectState, opts: { extra?: EditOperation[]; bump?: number; meanwhile?: EditOperation[] } = {}) {
  let state = initial;
  let revision = 1;
  let bumps = opts.bump ?? 0;
  const imported: string[] = [];
  const saves: EditOperation[][] = [];
  const h: PageApplyHost = {
    dir,
    state: () => state,
    revision: () => revision,
    open: () => true,
    async importPicture(image, known) {
      imported.push(image.name);
      const hash = createHash('sha256').update(image.bytes).digest('hex');
      const found = known.find((k) => k.hash === hash);
      if (found) return { record: found, existing: true };
      const record: AssetRecord = {
        id: `as_${hash.slice(0, 10)}`,
        name: image.name,
        file: `${image.name}${image.ext}`,
        mime: image.mime,
        bytes: image.bytes.length,
        hash,
        kind: 'image',
        createdAt: '2026-01-01T00:00:00.000Z',
        width: 96,
        height: 64
      };
      return { record, existing: false };
    },
    async apply(batch, { guard }) {
      // Someone else saved first, `bump` times: `meanwhile`, or nothing that shows.
      if (bumps > 0) {
        bumps--;
        if (opts.meanwhile) state = apply(state, opts.meanwhile);
        revision++;
      }
      if (batch.expectedRevision !== revision)
        return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } };
      const next = apply(state, [...batch.operations, ...(opts.extra ?? [])]);
      const refused = guard(next);
      if (refused) return { ok: false, revision, error: refused };
      saves.push(batch.operations);
      state = next;
      return { ok: true, revision: ++revision };
    }
  };
  return { h, imported, saves, current: () => state };
}

/** Stage `body`, answering `brief`, with the pictures it attaches, as intake does. */
async function stage(brief: Brief, body: SubmissionBody, pictures: Map<string, Buffer> = new Map(), received = true) {
  const staging = createEditorialStaging(dir);
  const attachments = [];
  for (const meta of body.attachments) {
    const data = pictures.get(meta.attachmentId)!;
    attachments.push({
      attachmentId: meta.attachmentId,
      name: meta.name,
      mediaType: meta.mediaType,
      hash: await staging.putMedia(data),
      bytes: data.length,
      width: 96,
      height: 64
    });
  }
  const ref = { mailboxId: newId(), submissionId: newId() };
  const payloadDigest = toBase64Url(randomBytes(32));
  await staging.putProposal({
    context: {
      v: 1,
      kind: 'submission',
      ...ref,
      grantId: newId(),
      generation: 1,
      deviceKeyId: toBase64Url(randomBytes(32)),
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      createdAt: NOW
    },
    payloadDigest,
    brief,
    body,
    attachments
  });
  // Without its receipt, the submission is staged only in part, as one cut off before it was received.
  if (received) {
    await staging.putReceipt({ ...ref, payloadDigest });
    await staging.settle();
  }
  return ref;
}

const png = () =>
  sharp({ create: { width: 96, height: 64, channels: 3, background: '#a06030' } })
    .png()
    .toBuffer();

async function worksheet(
  state: ProjectState,
  value: (field: { fieldId: string; kind: string }) => unknown,
  attach?: string,
  more: { fieldId: string; value: unknown }[] = [],
  received = true
) {
  const brief = await extractPageCopyBrief(state, { assignmentId: newId(), pageId: 'pg_about001', title: 'Refresh' });
  const fields = brief.sections.flatMap((s) => s.fields);
  const image = fields.find((f) => f.kind === 'image')!;
  const heading = fields.find((f) => f.fieldId === 'prop:n_hero0001:heading')!;
  const bytes = attach ? await png() : null;
  const body: SubmissionBody = {
    v: 1,
    target: 'page-copy',
    assignmentId: brief.assignmentId,
    baseDigest: brief.baseDigest,
    attachments: attach && bytes ? [{ attachmentId: attach, mediaType: 'image/png', name: 'our-oven.png', bytes: bytes.length }] : [],
    draft: {
      changes: [
        { fieldId: heading.fieldId, value: value(heading) },
        ...(attach ? [{ fieldId: image.fieldId, value: { source: { attachmentId: attach }, alt: 'Our oven' } }] : []),
        ...more
      ]
    }
  };
  const ref = await stage(brief, body, attach && bytes ? new Map([[attach, bytes]]) : undefined, received);
  return { ref, bytes, image: image.locator as { nodeId: string; prop: string } };
}

describe('accepting a page-copy worksheet', () => {
  it('promotes the attached picture and saves it with the page’s edits as one step', async () => {
    const state = designed();
    const att = newId();
    const { ref, image, bytes } = await worksheet(state, () => 'We bake bread', att);
    const { h, imported, saves, current } = host(state);
    const r = await applyPageProposal(h, ref);
    expect(r).toEqual({ status: 'applied', pageId: 'pg_about001', revision: 2 });
    expect(imported).toEqual(['our oven']);
    expect(saves).toHaveLength(1);
    expect(saves[0][0]).toMatchObject({ type: 'asset.add' });
    const after = current();
    const placed = (after.pages.pg_about001.nodes[image.nodeId] as InstanceNode).props[image.prop] as { assetId: string; alt: string };
    // The very record the step added, made from the staged picture's bytes.
    expect(placed.assetId).toBe((saves[0][0] as { asset: AssetRecord }).asset.id);
    expect(placed.assetId).not.toBe(LIBRARY_PICTURE.id);
    expect(after.assets.assets[placed.assetId]).toMatchObject({
      kind: 'image',
      mime: 'image/png',
      hash: createHash('sha256').update(bytes!).digest('hex')
    });
    expect(placed.alt).toBe('Our oven');
    expect((after.pages.pg_about001.nodes.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
  });

  it('writes no picture when the page moved on at a field the proposal changes', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread', newId());
    const edited = apply(state, [
      { type: 'instance.setProp', owner, nodeId: 'n_hero0001', prop: 'heading', value: 'Bread!' } as EditOperation
    ]);
    const { h, imported, saves } = host(edited);
    expect(await applyPageProposal(h, ref)).toMatchObject({ status: 'conflict', conflicts: [{ id: 'prop:n_hero0001:heading' }] });
    expect(imported).toEqual([]);
    expect(saves).toEqual([]);
  });

  it('refuses the save when the project it would leave changed beyond the page and its pictures', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread');
    const { h, current } = host(state, { extra: [{ type: 'site.update', name: 'Other' } as EditOperation] });
    expect(await applyPageProposal(h, ref)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/only that page/) });
    expect(current()).toBe(state);
    // Within the page, the Copy Editor check holds: what is on the page is never a worksheet's to change.
    const linked = host(state, { extra: [{ type: 'node.remove', owner, nodeId: 'n_text0001' } as EditOperation] });
    expect(await applyPageProposal(linked.h, ref)).toMatchObject({ status: 'refused' });
    expect(linked.current()).toBe(state);
  });

  it('writes no picture when the save would be refused, as the Copy Editor check finds a link added', async () => {
    const state = designed();
    const linked = [{ type: 'p', spans: [{ text: 'Since ' }, { text: '1990', link: { type: 'url', target: 'https://example.com/' } }] }];
    const { ref } = await worksheet(state, () => 'We bake bread', newId(), [{ fieldId: 'prop:n_text0001:body', value: linked }]);
    const { h, imported, saves } = host(state);
    expect(await applyPageProposal(h, ref)).toMatchObject({ status: 'refused', reason: expect.stringMatching(/links/) });
    expect(imported).toEqual([]);
    expect(saves).toEqual([]);
  });

  it('checks again against what another edit saved first: kept where it is elsewhere, a conflict where it is the field', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread');
    const story = host(state, {
      bump: 1,
      meanwhile: [{ type: 'instance.setProp', owner, nodeId: 'n_text0001', prop: 'heading', value: 'Our story' } as EditOperation]
    });
    expect(await applyPageProposal(story.h, ref)).toMatchObject({ status: 'applied' });
    const nodes = story.current().pages.pg_about001.nodes;
    expect((nodes.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
    expect((nodes.n_text0001 as InstanceNode).props.heading).toBe('Our story');
    const clash = host(state, {
      bump: 1,
      meanwhile: [{ type: 'instance.setProp', owner, nodeId: 'n_hero0001', prop: 'heading', value: 'Bread!' } as EditOperation]
    });
    expect(await applyPageProposal(clash.h, ref)).toMatchObject({ status: 'conflict', conflicts: [{ id: 'prop:n_hero0001:heading' }] });
    expect((clash.current().pages.pg_about001.nodes.n_hero0001 as InstanceNode).props.heading).toBe('Bread!');
  });

  it('unattended (#4341), lands only on the page exactly as its brief showed it, whatever field changed', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread');
    const proposal = (await createEditorialStaging(dir).proposal(ref))!;
    // Another field of the worksheet changed: the owner's own acceptance keeps it and lands the heading; unattended, no.
    const story = host(state, {
      bump: 1,
      meanwhile: [{ type: 'instance.setProp', owner, nodeId: 'n_text0001', prop: 'heading', value: 'Our story' } as EditOperation]
    });
    expect(await applyPageProposal(story.h, ref, {}, { unattended: proposal })).toEqual({
      status: 'refused',
      reason: 'The page changed since the brief was issued.'
    });
    expect((story.current().pages.pg_about001.nodes.n_hero0001 as InstanceNode).props.heading).not.toBe('We bake bread');
    // On the page as briefed, it lands.
    const clean = host(state);
    expect(await applyPageProposal(clean.h, ref, {}, { unattended: proposal })).toMatchObject({ status: 'applied' });
    expect((clean.current().pages.pg_about001.nodes.n_hero0001 as InstanceNode).props.heading).toBe('We bake bread');
  });

  it('takes nothing from a submission not staged whole', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread', newId(), [], false);
    const { h, imported, saves } = host(state);
    expect(await applyPageProposal(h, ref)).toEqual({ status: 'refused', reason: expect.stringMatching(/whole/) });
    expect(imported).toEqual([]);
    expect(saves).toEqual([]);
  });
});

describe('accepting a new prose page', () => {
  it('makes the draft page once, under an ID the submission gives it', async () => {
    const state = createStarterState('blank', 'Acme', false);
    const brief = await extractDocumentPageBrief(state, { assignmentId: newId(), title: 'Privacy' });
    const body: SubmissionBody = {
      v: 1,
      target: 'document-page',
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: [],
      draft: {
        title: 'Privacy policy',
        routeHint: '/privacy/',
        seo: { title: '', description: '' },
        regions: [{ regionId: 'body', blocks: [{ type: 'p', spans: [{ text: 'We keep little.' }] }] }]
      }
    };
    const ref = await stage(brief, body);
    const { h, current } = host(state);
    const pageId = acceptedPageId(ref);
    expect(pageId).toMatch(/^pg_[0-9a-f]{24}$/);
    expect(acceptedPageId({ ...ref, submissionId: newId() })).not.toBe(pageId);
    expect(acceptedPageId({ ...ref, mailboxId: newId() })).not.toBe(pageId);
    expect(await applyPageProposal(h, ref)).toEqual({ status: 'applied', pageId, revision: 2 });
    expect(current().pages[pageId]).toMatchObject({ title: 'Privacy policy', route: '/privacy/', draft: true });
    expect(changedElsewhere(state, current(), pageId, true)).toBeNull();
    // Not as a revision: a revision never puts a page in the order.
    expect(changedElsewhere(state, current(), pageId)).toMatch(/only that page/);
    // Accepted again: the page is there already, and nothing more is made.
    expect(await applyPageProposal(h, ref)).toEqual({ status: 'applied', pageId, revision: 2, already: true });
  });

  it('lets another language’s version be marked for review, and nothing else of another page change', () => {
    const state = designed();
    const home = Object.keys(state.pages).find((id) => id !== 'pg_about001')!;
    const marked = {
      ...state,
      pages: { ...state.pages, [home]: { ...state.pages[home], translationReview: { fr: 'pending' } } }
    } as ProjectState;
    expect(changedElsewhere(state, marked, 'pg_about001')).toBeNull();
    const retitled = { ...state, pages: { ...state.pages, [home]: { ...state.pages[home], title: 'Elsewhere' } } };
    expect(changedElsewhere(state, retitled, 'pg_about001')).toMatch(/only that page/);
  });

  it('refuses a submission that is not staged here', async () => {
    const { h } = host(designed());
    expect(await applyPageProposal(h, { mailboxId: newId(), submissionId: newId() })).toMatchObject({ status: 'refused' });
  });
});
