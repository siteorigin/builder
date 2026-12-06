/**
 * Placing a component from any installed theme in one edit (#3796): node.insert { componentId, packId } installs that
 * theme's design on first use and reuses the project's copy after, a bare component ID still means the site theme's,
 * the placement keeps to the component's role and the slot's rules, and one Undo takes the placement and the install
 * back together.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { listThemes, registerPacks } from '@catalogue/index';
import { restorePacks } from './fixtures/packs';
import { applyOperations } from '@pipeline/apply';
import { describeOps } from '../../src/agent/report';
import { checkEditBatch } from '../../src/shared/live/capabilities';
import { ProjectSession } from '../../src/main/project/session';

// The development fixture as a theme of its own design: its feature card goes by another name, and it ships no
// centered hero, which the site's theme has.
beforeAll(() =>
  registerPacks(
    listThemes().map((p) =>
      p.id === 'foundation-alt'
        ? {
            ...p,
            components: p.components
              .filter((c) => c.componentId !== 'hero.centered')
              .map((c) => (c.componentId === 'block.feature' ? { ...c, name: 'Alt feature card' } : c))
          }
        : p
    )
  )
);
afterAll(() => restorePacks());

const blank = () => createStarterState('blank', 'Kowhai Studio', false, 'foundation');
const page = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const placed = (s: ProjectState, id: string) => s.pages[s.site.homePageId].nodes[id] as InstanceNode;
const insert = (s: ProjectState, extra: Partial<Extract<EditOperation, { type: 'node.insert' }>>): EditOperation =>
  ({ type: 'node.insert', owner: page(s), parentId: null, ...extra }) as EditOperation;
const refusal = (s: ProjectState, ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The batch was not refused.');
};

describe('placing another theme’s component', () => {
  it('installs it on first use, with its theme lock entry, beside the site theme’s design of the same ID', () => {
    const s = blank();
    expect(s.components['foundation-alt.hero.split']).toBeUndefined();
    const r = applyOperations(s, [
      insert(s, { componentId: 'hero.split', packId: 'foundation-alt' }),
      insert(s, { componentId: 'hero.split' })
    ]);
    const [alt, own] = r.results.map((x) => placed(r.state, x.nodeId as string));
    expect(alt.definitionId).toBe('foundation-alt.hero.split');
    expect(own.definitionId).toBe('foundation.hero.split');
    expect(r.state.pages[s.site.homePageId].rootIds.slice(-2)).toEqual([alt.id, own.id]);
    expect(r.state.components['foundation-alt.hero.split']).toMatchObject({
      componentId: 'hero.split',
      owner: 'theme',
      provenance: { pack: 'foundation-alt' }
    });
    expect(r.state.themeLock.components['foundation-alt.hero.split']).toMatchObject({ componentId: 'hero.split', version: '0.1.0' });
    // The site stays on its own theme: only the one component came from the other.
    expect(r.state.site.themeId).toBe('foundation');
    expect(r.state.themeLock.theme).toEqual(s.themeLock.theme);
  });

  it('reuses the project’s copy after the first use, as the project has it', () => {
    const s = blank();
    let st = applyOperations(s, [insert(s, { componentId: 'hero.split', packId: 'foundation-alt' })]).state;
    // The project's copy is what the next placement uses, not a fresh one from the catalogue.
    st.components['foundation-alt.hero.split'].description = 'As this project keeps it';
    const lock = structuredClone(st.themeLock);
    const r = applyOperations(st, [insert(st, { componentId: 'hero.split', packId: 'foundation-alt' })]);
    st = r.state;
    expect(placed(st, r.results[0].nodeId as string).definitionId).toBe('foundation-alt.hero.split');
    expect(st.components['foundation-alt.hero.split'].description).toBe('As this project keeps it');
    expect(st.themeLock).toEqual(lock);
    expect(
      Object.values(st.pages[s.site.homePageId].nodes).filter(
        (n) => n.kind === 'instance' && n.definitionId === 'foundation-alt.hero.split'
      )
    ).toHaveLength(2);
  });

  it('reads a bare component ID, or the site theme named outright, as the site theme’s design', () => {
    const s = blank();
    const r = applyOperations(s, [
      insert(s, { componentId: 'hero.split' }),
      insert(s, { componentId: 'hero.split', packId: 'foundation' })
    ]);
    expect(r.results.map((x) => placed(r.state, x.nodeId as string).definitionId)).toEqual([
      'foundation.hero.split',
      'foundation.hero.split'
    ]);
    expect(Object.keys(r.state.components).some((id) => id.startsWith('foundation-alt.'))).toBe(false);
    // Named outright, the site theme's element goes where its bare ID would.
    const blocks = applyOperations(s, [
      insert(s, { componentId: 'block.feature' }),
      insert(s, { componentId: 'block.feature', packId: 'foundation' })
    ]);
    expect(blocks.results.map((x) => placed(blocks.state, x.nodeId as string).definitionId)).toEqual([
      'foundation.block.feature',
      'foundation.block.feature'
    ]);
  });

  it('places an element of another theme inside a section, and refuses it among the page’s sections', () => {
    const s = blank();
    const before = structuredClone(s);
    expect(refusal(s, [insert(s, { componentId: 'block.feature', packId: 'foundation-alt' })])).toMatch(
      /is an element: place it inside a section or a slot, not among the sections/
    );
    // Refused whole: nothing was installed.
    expect(s).toEqual(before);
    const section = applyOperations(s, [insert(s, { componentId: 'layout.section' })]);
    const sectionId = section.results[0].nodeId as string;
    const r = applyOperations(section.state, [
      insert(section.state, { parentId: sectionId, slot: 'content', componentId: 'block.feature', packId: 'foundation-alt' })
    ]);
    expect(placed(r.state, sectionId).slots?.content).toEqual([r.results[0].nodeId]);
    expect(placed(r.state, r.results[0].nodeId as string).definitionId).toBe('foundation-alt.block.feature');
  });

  it('keeps to the rules of the slot it goes in', () => {
    const s = blank();
    let st = applyOperations(s, [insert(s, { componentId: 'layout.section' })]).state;
    const scratch = st.pages[s.site.homePageId].rootIds.at(-1)!;
    const forked = applyOperations(st, [{ type: 'component.fork', definitionId: placed(st, scratch).definitionId }]);
    const ownSection = forked.results[0].definitionId as string;
    const r = applyOperations(forked.state, [
      { type: 'component.setSlot', definitionId: ownSection, slot: 'content', label: 'Hero', componentIds: ['hero.split'], max: 1 },
      insert(st, { definitionId: ownSection })
    ]);
    st = r.state;
    const holder = r.results[1].nodeId as string;
    // The slot names the component by its contract ID, which either theme's design meets.
    const ok = applyOperations(st, [
      insert(st, { parentId: holder, slot: 'content', componentId: 'hero.split', packId: 'foundation-alt' })
    ]);
    expect(placed(ok.state, holder).slots?.content).toHaveLength(1);
    expect(placed(ok.state, placed(ok.state, holder).slots!.content[0]).definitionId).toBe('foundation-alt.hero.split');
    expect(
      refusal(st, [insert(st, { parentId: holder, slot: 'content', componentId: 'block.feature', packId: 'foundation-alt' })])
    ).toMatch(/slot .* takes /);
    expect(
      refusal(ok.state, [insert(ok.state, { parentId: holder, slot: 'content', componentId: 'hero.split', packId: 'foundation-alt' })])
    ).toMatch(/holds at most one item/);
  });

  it('refuses a theme that isn’t installed, a component the theme doesn’t have, and a theme with anything but a component ID', () => {
    const s = blank();
    const before = structuredClone(s);
    expect(refusal(s, [insert(s, { componentId: 'hero.split', packId: 'no-such-theme' })])).toBe(
      'The theme "no-such-theme" is not installed.'
    );
    // The site theme has a component of this ID; the theme named doesn't.
    expect(refusal(s, [insert(s, { componentId: 'hero.centered', packId: 'foundation-alt' })])).toBe(
      'Foundation Alt (development fixture) has no component "hero.centered".'
    );
    expect(applyOperations(s, [insert(s, { componentId: 'hero.centered' })]).results).toHaveLength(1);
    expect(refusal(s, [insert(s, { componentId: 'hero.split', definitionId: 'foundation.hero.split', packId: 'foundation-alt' })])).toMatch(
      /packId names the theme of a componentId/
    );
    expect(refusal(s, [insert(s, { componentId: 'hero.split', primitive: 'heading', packId: 'foundation-alt' })])).toMatch(
      /packId names the theme of a componentId/
    );
    expect(refusal(s, [insert(s, { packId: 'foundation-alt' })])).toMatch(/packId names the theme of a componentId/);
    expect(refusal(s, [insert(s, { componentId: 'shell.header', packId: 'foundation-alt' })])).toMatch(/Header and footer/);
    expect(s).toEqual(before);
    expect(validateOperation({ type: 'node.insert', owner: page(s), componentId: 'hero.split', packId: '' }).ok).toBe(false);
  });

  it('is reported by the name the named theme gives it', () => {
    const s = blank();
    const op = insert(s, { componentId: 'block.feature', packId: 'foundation-alt' });
    const section = applyOperations(s, [insert(s, { componentId: 'layout.section' })]);
    const at = { ...op, parentId: section.results[0].nodeId as string, slot: 'content' } as EditOperation;
    const r = applyOperations(section.state, [at]);
    const [change] = describeOps([at], section.state, r.state, r.results);
    expect(change.label).toBe('Added Alt feature card to Home');
  });

  it('leaves placing another theme’s component to a live session’s host', () => {
    const s = blank();
    expect(checkEditBatch('collaborator', { operations: [insert(s, { componentId: 'hero.split' })] })).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', { operations: [insert(s, { componentId: 'hero.split', packId: 'foundation-alt' })] })
    ).toMatchObject({ ok: false });
  });
});

describe('undoing it', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('takes back the placement and, on first use, the install with it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-place-theme-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, blank());
    const start = structuredClone(session.state);
    const op = insert(start, { componentId: 'hero.split', packId: 'foundation-alt' });
    expect((await session.apply({ operations: [op] }, { label: 'Insert Split hero' })).ok).toBe(true);
    const first = structuredClone(session.state);
    expect(first.components['foundation-alt.hero.split']).toBeDefined();
    expect((await session.apply({ operations: [op] }, { label: 'Insert Split hero' })).ok).toBe(true);
    expect(session.state.pages[start.site.homePageId].rootIds).toHaveLength(start.pages[start.site.homePageId].rootIds.length + 2);

    // Undoing the reuse keeps the install the first placement made.
    await session.undo();
    expect(session.state.pages[start.site.homePageId]).toEqual(first.pages[start.site.homePageId]);
    expect(session.state.components).toEqual(first.components);
    expect(session.state.themeLock).toEqual(first.themeLock);

    // Undoing the first use takes the component and its lock entry with the placement.
    await session.undo();
    expect(session.state.pages[start.site.homePageId]).toEqual(start.pages[start.site.homePageId]);
    expect(session.state.components).toEqual(start.components);
    expect(session.state.themeLock).toEqual(start.themeLock);

    await session.redo();
    expect(session.state.pages[start.site.homePageId]).toEqual(first.pages[start.site.homePageId]);
    expect(session.state.components).toEqual(first.components);
    expect(session.state.themeLock).toEqual(first.themeLock);
  });
});
