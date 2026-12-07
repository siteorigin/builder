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
function host(initial: ProjectState, opts: { extra?: EditOperation[]; bump?: number } = {}) {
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
      // Someone else saved first, `bump` times.
      if (bumps > 0) {
        bumps--;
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
async function stage(brief: Brief, body: SubmissionBody, pictures: Map<string, Buffer> = new Map()) {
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
  await staging.putReceipt({ ...ref, payloadDigest });
  await staging.settle();
  return ref;
}

const png = () =>
  sharp({ create: { width: 96, height: 64, channels: 3, background: '#a06030' } })
    .png()
    .toBuffer();

async function worksheet(state: ProjectState, value: (field: { fieldId: string; kind: string }) => unknown, attach?: string) {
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
        ...(attach ? [{ fieldId: image.fieldId, value: { source: { attachmentId: attach }, alt: 'Our oven' } }] : [])
      ]
    }
  };
  const ref = await stage(brief, body, attach && bytes ? new Map([[attach, bytes]]) : undefined);
  return { ref, image: image.locator as { nodeId: string; prop: string } };
}

describe('accepting a page-copy worksheet', () => {
  it('promotes the attached picture and saves it with the page’s edits as one step', async () => {
    const state = designed();
    const att = newId();
    const { ref, image } = await worksheet(state, () => 'We bake bread', att);
    const { h, imported, saves, current } = host(state);
    const r = await applyPageProposal(h, ref);
    expect(r).toEqual({ status: 'applied', pageId: 'pg_about001', revision: 2 });
    expect(imported).toEqual(['our oven']);
    expect(saves).toHaveLength(1);
    expect(saves[0][0]).toMatchObject({ type: 'asset.add' });
    const after = current();
    const placed = (after.pages.pg_about001.nodes[image.nodeId] as InstanceNode).props[image.prop] as { assetId: string; alt: string };
    expect(after.assets.assets[placed.assetId]).toMatchObject({ kind: 'image', mime: 'image/png' });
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

  it('tries again when another edit was saved first', async () => {
    const state = designed();
    const { ref } = await worksheet(state, () => 'We bake bread');
    const { h } = host(state, { bump: 1 });
    expect(await applyPageProposal(h, ref)).toMatchObject({ status: 'applied' });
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
    expect(await applyPageProposal(h, ref)).toEqual({ status: 'applied', pageId, revision: 2 });
    expect(current().pages[pageId]).toMatchObject({ title: 'Privacy policy', route: '/privacy/', draft: true });
    expect(changedElsewhere(state, current(), pageId)).toBeNull();
    // Accepted again: the page is there already, and nothing more is made.
    expect(await applyPageProposal(h, ref)).toEqual({ status: 'applied', pageId, revision: 2, already: true });
  });

  it('refuses a submission that is not staged here', async () => {
    const { h } = host(designed());
    expect(await applyPageProposal(h, { mailboxId: newId(), submissionId: newId() })).toMatchObject({ status: 'refused' });
  });
});
