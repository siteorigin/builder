/**
 * Content mode (#2403): a project handed to a client keeps its design. Its words, pictures, links, search details and
 * posts stay editable; its styles, theme, sections and their arrangement, and the header and footer's structure are
 * refused, however the change arrives, and History never takes the client back through a design change made before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { contentModeOn, contentModeRefusal } from '@engine/content-mode';
import { ProjectSession } from '../../src/main/project/session';
import { publicationState } from '../../src/main/publication';
import { liveSnapshot } from '@shared/live/snapshot';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const business = () => createStarterState('business', 'Handoff', false);
const inContentMode = (s: ProjectState): ProjectState => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });

/** The Home page's placement of `definitionId`, as an owner and node ID. */
function placed(s: ProjectState, definitionId: string): { owner: OwnerRef; nodeId: string } {
  const home = s.pages[s.site.homePageId];
  const node = Object.values(home.nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === definitionId);
  if (!node) throw new Error(`No ${definitionId} on Home`);
  return { owner: { kind: 'page', id: home.id }, nodeId: node.id };
}

/** The first item of a list property of the Home page's placement of `definitionId`. */
const firstList = (s: ProjectState, definitionId: string, prop: string) => {
  const { owner, nodeId } = placed(s, definitionId);
  const node = s.pages[owner.id].nodes[nodeId] as InstanceNode;
  const items = (Array.isArray(node.props[prop]) ? node.props[prop] : s.components[definitionId].properties[prop].default) as Array<{ id: string }>;
  return { owner, nodeId, itemId: items[0].id };
};

describe('Content mode’s check', () => {
  const state = inContentMode(business());
  const home = state.site.homePageId;
  const cta = placed(state, 'foundation.cta.banner');
  const features = firstList(state, 'foundation.features.grid', 'items');
  const refused = (ops: EditOperation[]) => contentModeRefusal(state, ops);

  it('lets nothing through a project in full editing unchecked', () => {
    expect(contentModeOn(business())).toBe(false);
    expect(contentModeRefusal(business(), [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }])).toBeNull();
  });

  it.each<[string, EditOperation]>([
    ['a heading', { type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit' }],
    ['a button label', { type: 'instance.setProp', ...cta, prop: 'primaryLabel', value: 'Call us' }],
    ['where a button goes', { type: 'instance.setProp', ...cta, prop: 'primaryLink', value: { type: 'url', target: 'https://example.com/book' } }],
    ['a card’s title', { type: 'instance.setProp', ...features, prop: 'items', field: 'title', value: 'Planning' }],
    ['a page’s search details', { type: 'page.update', pageId: home, seoTitle: 'Handoff · Home', description: 'Our studio.', noindex: false }],
    ['a page’s title and menu label', { type: 'page.update', pageId: home, title: 'Welcome', navLabel: 'Home' }],
    ['a new post', { type: 'entry.create', collectionId: 'posts', title: 'Spring hours', draft: false, body: ['Open late.'] }],
    ['a post published', { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: false, seoTitle: 'Spring' }],
    ['a post removed', { type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' }],
    ['a picture’s description', { type: 'asset.update', assetId: 'a1', description: 'The studio at dusk' }],
    ['the project brief', { type: 'brief.update', notes: 'Client: Ana' }]
  ])('allows %s', (_, op) => expect(refused([op])).toBeNull());

  it.each<[string, EditOperation]>([
    ['a brand color', { type: 'token.set', tokenId: 'color.brand', value: '#123456' }],
    ['another theme', { type: 'theme.apply', themeId: 'foundation' } as EditOperation],
    ['an element’s style', { type: 'node.setStyle', owner: cta.owner, nodeId: cta.nodeId, styles: { padding: '0' } } as unknown as EditOperation],
    ['a section removed', { type: 'node.remove', owner: cta.owner, nodeId: cta.nodeId }],
    ['a section moved', { type: 'node.move', owner: cta.owner, nodeId: cta.nodeId, parentId: null, index: 0 } as unknown as EditOperation],
    ['a section duplicated', { type: 'node.duplicate', owner: cta.owner, nodeId: cta.nodeId }],
    ['a heading level', { type: 'instance.setProp', ...cta, prop: 'headingLevel', value: 'h3' }],
    ['a whole list of cards', { type: 'instance.setProp', ...features, itemId: undefined, prop: 'items', value: [] }],
    ['a card’s icon', { type: 'instance.setProp', ...features, prop: 'items', field: 'icon', value: 'star' }],
    ['a link taken away', { type: 'instance.setProp', ...cta, prop: 'primaryLink', value: { type: 'none', target: '' } }],
    ['text bound to other content', { type: 'instance.setProp', ...cta, prop: 'heading', value: { $prop: 'heading' } }],
    ['a page’s address', { type: 'page.update', pageId: home, route: '/welcome' }],
    ['a page unpublished', { type: 'page.update', pageId: home, seoTitle: 'Fine', draft: true }],
    ['the header hidden on a page', { type: 'page.update', pageId: home, showHeader: false }],
    ['a new page', { type: 'page.create', title: 'Extra' } as EditOperation],
    ['the header’s structure', { type: 'shell.localize', shell: 'header', language: 'fr' } as unknown as EditOperation],
    ['the site’s settings', { type: 'site.update', name: 'Renamed' }],
    ['a collection’s settings', { type: 'collection.create', collectionId: 'news' }],
    ['a font', { type: 'asset.update', assetId: 'a1', font: { family: 'Inter' } } as unknown as EditOperation],
    ['a component’s design', { type: 'component.rename', definitionId: 'foundation.cta.banner', name: 'CTA' } as unknown as EditOperation]
  ])('refuses %s, saying how to unlock', (_, op) => {
    const r = refused([op]);
    expect(r).toMatchObject({ operationIndex: 0 });
    expect(r!.message).toMatch(/unlock design editing/);
  });

  it('refuses a whole batch for one design change in it, naming that one', () => {
    expect(refused([{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'Fine' }, { type: 'token.set', tokenId: 'color.brand', value: '#000000' }])).toMatchObject({ operationIndex: 1 });
  });
});

describe('Content mode in a project session', () => {
  async function open(start = business()) {
    const dir = mkdtempSync(join(tmpdir(), 'so-content-mode-'));
    dirs.push(dir);
    return { dir, s: await ProjectSession.create(dir, start) };
  }

  it('is saved in the manifest outside History, and kept when the project is opened again', async () => {
    const { dir, s } = await open();
    const steps = s.history.entries.length;
    expect(await s.setEditingMode('content')).toMatchObject({ ok: true });
    expect(contentModeOn(s.state)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).editingMode).toBe('content');
    expect(s.history.entries).toHaveLength(steps);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(contentModeOn(again.state)).toBe(true);
    expect(await again.setEditingMode('full')).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8'))).not.toHaveProperty('editingMode');
    await again.close();
  });

  it('saves content and refuses design, leaving the project and History as they were', async () => {
    const { s } = await open();
    await s.setEditingMode('content');
    const cta = placed(s.state, 'foundation.cta.banner');
    const copy = await s.apply({ operations: [{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'Book a visit today' }] }, { label: 'Edit heading' });
    expect(copy.ok).toBe(true);
    const seo = await s.apply({ operations: [{ type: 'page.update', pageId: s.state.site.homePageId, seoTitle: 'Visit us' }] }, { label: 'Edit SEO' });
    expect(seo.ok).toBe(true);
    const before = { tokens: s.state.tokens, revision: s.revision, steps: s.history.entries.length };
    const design = await s.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }] }, { label: 'Brand color' });
    expect(design).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    const structure = await s.apply({ operations: [{ type: 'node.remove', ...cta }] }, { label: 'Remove section' });
    expect(structure.ok).toBe(false);
    expect({ tokens: s.state.tokens, revision: s.revision, steps: s.history.entries.length }).toEqual(before);
    expect(s.state.pages[cta.owner.id].nodes[cta.nodeId]).toBeDefined();
    // The client's own changes are undone and redone as ever.
    expect((await s.undo()).ok).toBe(true);
    expect((await s.redo()).ok).toBe(true);
    await s.close();
  });

  it('writes and publishes posts', async () => {
    const { s } = await open();
    await s.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] }, { label: 'Posts' });
    await s.setEditingMode('content');
    const created = await s.apply({ operations: [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring hours', body: ['Open late.'] }] }, { label: 'New post' });
    expect(created.ok).toBe(true);
    const published = await s.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: false, seoTitle: 'Spring hours at the studio' }] }, { label: 'Publish' });
    expect(published.ok).toBe(true);
    expect(s.state.collections.posts.entries.en_spring).toMatchObject({ draft: false });
    await s.close();
  });

  it('never undoes or redoes a design change made before it was turned on', async () => {
    const { s } = await open();
    const brand = s.state.tokens;
    expect((await s.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }] }, { label: 'Brand color' })).ok).toBe(true);
    const designed = s.state.tokens;
    // Undone before the handoff: Redo would bring it back.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.tokens).toEqual(brand);
    await s.setEditingMode('content');
    const redo = await s.redo();
    expect(redo).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(s.state.tokens).toEqual(brand);
    // Unlocked, it can be redone.
    await s.setEditingMode('full');
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.tokens).toEqual(designed);
    // And applied before the handoff, it is not undone after it.
    await s.setEditingMode('content');
    expect((await s.undo()).ok).toBe(false);
    expect(s.state.tokens).toEqual(designed);
    await s.close();
  });

  it('never joins a client’s step to one made before Content mode', async () => {
    const { s } = await open();
    const cta = placed(s.state, 'foundation.cta.banner');
    await s.apply({ operations: [{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'One' }] }, { label: 'Edit heading', coalesceKey: 'heading' });
    await s.setEditingMode('content');
    await s.apply({ operations: [{ type: 'instance.setProp', ...cta, prop: 'heading', value: 'Two' }] }, { label: 'Edit heading', coalesceKey: 'heading' });
    expect(s.history.entries.slice(-2).map((e) => !!e.contentMode)).toEqual([false, true]);
    await s.close();
  });

  it('leaves the setting out of a publication and a live session', () => {
    const state = inContentMode(business());
    expect(publicationState(state).manifest).not.toHaveProperty('editingMode');
    expect(liveSnapshot({ state, revision: 1, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, diagnostics: [] }, []).state.manifest).not.toHaveProperty('editingMode');
  });
});
