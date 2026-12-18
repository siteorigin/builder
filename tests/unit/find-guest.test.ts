/**
 * Find and replace for a live session's guests (#2189): a collaborator's and a copy editor's matches are held to what
 * their role lets them change, so the matches chosen by default make a batch the host accepts.
 */
import { describe, expect, it } from 'vitest';
import type { CopyOnlyGrant } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import { checkEditBatch } from '@shared/live/capabilities';
import { findContent, planReplace, type ContentMatch } from '@shared/find-content';
import { HOST_PUBLISHED_ENTRY, guestEditProblem } from '@engine/guest-edits';
import { COPY_CLEARS, COPY_LINKS, HOST_SITE_DETAILS, guestBatchProblem, guestMatches } from '../../src/renderer/src/lib/find-guest';

const NAME = 'Acme Kilns';

/** The business starter with a published post, a draft and a published structured entry, each naming the site. */
function withEntries(): ProjectState {
  return applyOperations(createStarterState('business', NAME, false), [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_launch',
      title: 'Launching Acme Kilns',
      excerpt: 'Acme Kilns opens its doors.',
      draft: false,
      publishedAt: '2026-01-02'
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_plans', title: 'What Acme Kilns fires next' },
    {
      type: 'collection.create',
      collectionId: 'work',
      name: 'Work',
      kind: 'structured',
      fields: { maker: { type: 'string', label: 'Maker', default: '' } }
    },
    {
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_vase',
      title: 'An Acme vase',
      values: { maker: 'Acme studio' },
      draft: false
    }
  ]).state;
}

/** What Replace plans when the author keeps every match it chose by default. */
const defaultPlan = (s: ProjectState, ms: ContentMatch[], replacement: string) => {
  const plan = planReplace(
    s,
    ms.filter((m) => !m.blocked),
    replacement
  );
  expect(plan.error).toBeUndefined();
  return plan;
};
const defaultBatch = (s: ProjectState, ms: ContentMatch[], replacement: string) => defaultPlan(s, ms, replacement).operations;
/** A guest's entry match is held for the host in a published entry (#4323), and never in a draft. */
const heldIfPublished = (m: ContentMatch) =>
  m.field.entry!.draft
    ? expect(m.hostOnly, m.field.entry!.entryId).toBeFalsy()
    : expect([m.blocked, m.hostOnly], m.field.entry!.entryId).toEqual([HOST_PUBLISHED_ENTRY, true]);

describe('a collaborator’s Find and replace (#2189)', () => {
  it('replaces a draft’s list rows for a collaborator, and leaves them to the host for a copy editor (#6407)', () => {
    const s = applyOperations(withEntries(), [
      {
        type: 'collection.create',
        collectionId: 'services',
        name: 'Services',
        fields: { card: { type: 'list', label: 'Card', fields: { value: { type: 'string', label: 'Value' } } } }
      },
      {
        type: 'entry.create',
        collectionId: 'services',
        entryId: 'en_leaks',
        title: 'Leaks',
        values: { card: [{ id: 'i_call', value: 'Call Harbour' }] }
      }
    ] as Parameters<typeof applyOperations>[1]).state;
    const [m] = guestMatches(s, findContent(s, 'call harbour'), 'collaborator', null);
    expect(m.blocked).toBeUndefined();
    const ops = defaultBatch(s, [m], 'Call us');
    expect(checkEditBatch('collaborator', { operations: ops }).ok).toBe(true);
    const grant: CopyOnlyGrant = { props: copyEditableProps(s), paused: false };
    expect(guestMatches(s, findContent(s, 'call harbour'), 'copy-editor', grant)[0].hostOnly).toBe(true);
  });

  it('holds the site’s details, and replaces the rest, entries’ words too (#2187), in a batch the host accepts', () => {
    const s = withEntries();
    const found = findContent(s, 'Acme');
    // On the host's own project, every one of these is replaceable together.
    expect(found.some((m) => m.field.setting?.kind === 'site') && found.some((m) => m.field.entry)).toBe(true);
    expect(checkEditBatch('collaborator', { operations: defaultBatch(s, found, 'Birch') }).ok).toBe(false);
    // Which the last check before Replace says, naming the edit.
    expect(guestBatchProblem(s, defaultPlan(s, found, 'Birch'), 'collaborator', null)).toMatch(/cannot make "site.update" edits/);

    const ms = guestMatches(s, found, 'collaborator', null);
    for (const m of ms.filter((m) => m.field.setting?.kind === 'site' || m.field.setting?.kind === 'identity'))
      expect([m.blocked, m.hostOnly]).toEqual([HOST_SITE_DETAILS, true]);
    // A page's search settings, its content, the shared header and footer, and drafts' words are a collaborator's; a
    // published entry's are the host's (#4323).
    for (const m of ms.filter((m) => m.field.entry)) heldIfPublished(m);
    const free = ms.filter((m) => !m.blocked);
    expect(free.some((m) => m.field.entry)).toBe(true);
    expect(free.some((m) => m.field.setting?.kind === 'page')).toBe(true);
    expect(free.some((m) => m.field.owner.kind === 'shell')).toBe(true);
    expect(free.some((m) => m.field.owner.kind === 'page' && !m.field.setting)).toBe(true);

    const ops = defaultBatch(s, ms, 'Birch');
    expect(ops.length).toBeGreaterThan(0);
    expect(checkEditBatch('collaborator', { operations: ops })).toMatchObject({ ok: true });
    expect(guestBatchProblem(s, defaultPlan(s, ms, 'Birch'), 'collaborator', null)).toBeNull();
  });

  it('holds every match in a published entry, which opens to read, and still replaces a draft’s (#4323)', () => {
    const s = withEntries();
    const found = findContent(s, 'Acme');
    for (const role of ['collaborator', 'copy-editor'] as const) {
      const grant: CopyOnlyGrant | null = role === 'copy-editor' ? { props: copyEditableProps(s), paused: false } : null;
      const ms = guestMatches(s, found, role, grant);
      const entries = ms.filter((m) => m.field.entry);
      expect(new Set(entries.map((m) => m.field.entry!.entryId)), role).toEqual(new Set(['en_launch', 'en_plans', 'en_vase']));
      for (const m of entries.filter((m) => m.field.entry!.entryId !== 'en_plans'))
        expect([m.blocked, m.hostOnly], role).toEqual([HOST_PUBLISHED_ENTRY, true]);
      // A record's own field as much as its title.
      expect(
        entries.some((m) => m.field.entry!.entryId === 'en_vase' && m.field.entry!.field === 'value'),
        role
      ).toBe(true);
      expect(entries.filter((m) => m.field.entry!.entryId === 'en_plans' && !m.blocked).length, role).toBeGreaterThan(0);
      // The draft's words go in the batch, and the host takes it.
      const ops = defaultBatch(s, ms, 'Birch');
      expect(
        ops.some((op) => op.type === 'entry.update' && op.entryId === 'en_plans'),
        role
      ).toBe(true);
      expect(guestBatchProblem(s, defaultPlan(s, ms, 'Birch'), role, grant), role).toBeNull();
      expect(guestEditProblem(s, applyOperations(s, ops, { guest: true }).state), role).toBeNull();
      // A plan made while the draft was one, which the host has published since: held whole, as the host would.
      const plan = defaultPlan(s, ms, 'Birch');
      const published = applyOperations(s, [
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', draft: false, publishedAt: '2026-02-01' }
      ]).state;
      expect(guestBatchProblem(published, plan, role, grant), role).toBe(HOST_PUBLISHED_ENTRY);
      expect(guestEditProblem(published, applyOperations(published, plan.operations, { guest: true }).state), role).toBe(
        HOST_PUBLISHED_ENTRY
      );
      // And one naming a published entry's words outright.
      const stale = defaultPlan(
        s,
        found.filter((m) => m.field.entry),
        'Birch'
      );
      expect(guestBatchProblem(s, stale, role, grant), role).toBe(HOST_PUBLISHED_ENTRY);
      expect(guestEditProblem(s, applyOperations(s, stale.operations, { guest: true }).state), role).toBe(HOST_PUBLISHED_ENTRY);
    }
  });

  it('leaves the host’s own matches as they were, and a viewer’s to the read-only hold', () => {
    const s = withEntries();
    const found = findContent(s, 'Acme');
    expect(guestMatches(s, found, null, null)).toBe(found);
    expect(guestMatches(s, found, 'viewer', null)).toBe(found);
  });
});

describe('a copy editor’s Find and replace (#2189)', () => {
  const setup = () => {
    let s = withEntries();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'richtext' }]);
    s = r.state;
    const rich = r.results[0].nodeId as string;
    s = applyOperations(s, [
      {
        type: 'node.setContent',
        owner,
        nodeId: rich,
        field: 'text',
        value: 'Acme Kilns fires on Fridays. [Visit Acme](https://acme.example.com/).'
      }
    ]).state;
    const grant: CopyOnlyGrant = { props: copyEditableProps(s), paused: false };
    return { s, owner, rich, grant };
  };

  it('replaces the words of a page’s own text, and holds everything else for the host', () => {
    const { s, owner, rich, grant } = setup();
    const ms = guestMatches(s, findContent(s, 'Acme'), 'copy-editor', grant);
    const words = ms.filter((m) => m.field.owner.kind === 'page' && m.field.nodeId === rich && m.kind === 'text');
    expect(words.length).toBeGreaterThan(0);
    for (const m of words) expect(m.blocked).toBeUndefined();
    // Where a link goes is the page's structure.
    const address = ms.find((m) => m.field.nodeId === rich && m.kind === 'link')!;
    expect(address.blocked).toBe(COPY_LINKS);
    for (const m of ms.filter((m) => m.field.setting?.kind === 'site')) expect(m.blocked).toBe(HOST_SITE_DETAILS);
    // A page's search title and description, and an entry's words, are a copy editor's too (#2187).
    const pageSearch = ms.filter((m) => m.field.setting?.kind === 'page');
    expect(pageSearch.length).toBeGreaterThan(0);
    for (const m of pageSearch) expect(m.blocked).toBeUndefined();
    const entries = ms.filter((m) => m.field.entry);
    expect(entries.some((m) => !m.blocked)).toBe(true);
    for (const m of entries) heldIfPublished(m);
    // The words of the shared header and footer are a copy editor's too (#2340): the shipped footer's copy is free,
    // and whatever else the shell shows stays the host's.
    const shell = ms.filter((m) => m.field.owner.kind === 'shell');
    const footerWords = shell.filter((m) => m.field.owner.id === 'footer' && m.kind === 'text' && m.field.source?.kind === 'prop');
    expect(footerWords.length).toBeGreaterThan(0);
    for (const m of footerWords) expect(m.blocked).toBeUndefined();
    for (const m of shell.filter((m) => m.blocked)) expect(m.hostOnly).toBe(true);

    const ops = defaultBatch(s, ms, 'Birch');
    expect(ops.length).toBeGreaterThan(0);
    expect(guestBatchProblem(s, defaultPlan(s, ms, 'Birch'), 'copy-editor', grant)).toBeNull();
    expect(checkEditBatch('copy-editor', { operations: ops })).toMatchObject({ ok: true });
    // And the host's own check, against the project the batch leaves, applied as it applies a guest's.
    const after = applyOperations(s, ops, { guest: true }).state;
    expect(copyEditorBatchProblem(s, after, ops)).toBeNull();
    expect(JSON.stringify(after.pages[owner.id].nodes[rich])).toContain('Birch Kilns fires on Fridays.');
    expect(JSON.stringify(after.site.shell.footer)).toContain('Birch Kilns');
  });

  it('holds a removal that would empty a page’s text, which the host refuses whole', () => {
    let { s, owner, grant } = setup();
    // A paragraph that is all match, beside one that keeps other words.
    s = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'paragraph', text: 'Acme' }]).state;
    const ms = guestMatches(s, findContent(s, 'Acme'), 'copy-editor', grant);
    const plan = defaultPlan(s, ms, '');
    expect(guestBatchProblem(s, plan, 'copy-editor', grant)).toBe(COPY_CLEARS);
    const after = applyOperations(s, plan.operations).state;
    expect(copyEditorBatchProblem(s, after, plan.operations)).not.toBeNull();
    // Rewording the same matches goes through.
    expect(guestBatchProblem(s, defaultPlan(s, ms, 'Birch'), 'copy-editor', grant)).toBeNull();
  });

  it('lets a copy editor remove a whole paragraph of rich text that keeps others', () => {
    let { s, owner, grant } = setup();
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'richtext' }]);
    const rich = r.results[0].nodeId as string;
    s = applyOperations(r.state, [{ type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Quill\n\nHours vary.' }]).state;
    const ms = guestMatches(s, findContent(s, 'Quill'), 'copy-editor', grant);
    expect(ms.filter((m) => !m.blocked)).toHaveLength(1);
    const plan = defaultPlan(s, ms, '');
    expect(guestBatchProblem(s, plan, 'copy-editor', grant)).toBeNull();
    const after = applyOperations(s, plan.operations).state;
    expect(copyEditorBatchProblem(s, after, plan.operations)).toBeNull();
    // Emptied whole, it would be the host's to refuse.
    const whole = applyOperations(s, [{ type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Quill' }]).state;
    expect(
      guestBatchProblem(
        whole,
        defaultPlan(whole, guestMatches(whole, findContent(whole, 'Quill'), 'copy-editor', grant), ''),
        'copy-editor',
        grant
      )
    ).toBe(COPY_CLEARS);
  });

  it('keeps which matches are its own while editing is paused', () => {
    const { s, grant } = setup();
    const found = findContent(s, 'Acme');
    const ids = (ms: ContentMatch[]) => ms.filter((m) => !m.blocked).map((m) => m.id);
    expect(ids(guestMatches(s, found, 'copy-editor', grant)).length).toBeGreaterThan(0);
    expect(ids(guestMatches(s, found, 'copy-editor', { ...grant, paused: true }))).toEqual(
      ids(guestMatches(s, found, 'copy-editor', grant))
    );
  });
});
