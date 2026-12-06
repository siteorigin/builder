import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { instancesOf } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { developerModeReason } from '@pipeline/developer-mode';
import { themeDefinition } from '@engine/install';
import { ProjectSession } from '../../src/main/project/session';

/**
 * An editable copy of a theme code component (#3463): from the library, which rebinds nothing and installs a catalogue
 * entry the project hasn't placed with it; from one placement, which switches that placement only; and for every
 * placement, a separate choice. Each is one step to undo, and each needs Developer mode.
 */

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open(state: ProjectState) {
  const dir = mkdtempSync(join(tmpdir(), 'so-theme-copy-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, state);
  sessions.push(s);
  return s;
}

const business = () => createStarterState('business', 'Copies', false);

/** A section of the site's theme the starter never placed: in the catalogue, not in the project. */
function uninstalled(state: ProjectState) {
  const def = getTheme(state.site.themeId).components.find(
    (d) => d.kind === 'code' && d.category !== 'shell' && !Object.hasOwn(state.components, d.id)
  );
  if (!def) throw new Error('Every theme component is installed.');
  return def;
}

/** The home page's first theme code section, placed twice more so it has several placements. */
function placedThrice(state: ProjectState) {
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const page = state.pages[owner.id];
  const first = page.rootIds
    .map((id) => page.nodes[id])
    .find(
      (n): n is InstanceNode =>
        n.kind === 'instance' && state.components[n.definitionId]?.owner === 'theme' && state.components[n.definitionId]?.kind === 'code'
    )!;
  const next = applyOperations(state, [
    { type: 'node.duplicate', owner, nodeId: first.id },
    { type: 'node.duplicate', owner, nodeId: first.id }
  ]).state;
  return { state: next, owner, node: first, defId: first.definitionId };
}

describe('a copy made from the library', () => {
  it('installs a catalogue entry the project has not placed and copies it in one step, rebinding nothing; Undo takes both back', async () => {
    const state = business();
    const src = uninstalled(state);
    expect(themeDefinition(state, src.id)).toBe(src);
    const s = await open(state);
    const pages = structuredClone(s.state.pages);
    const lock = structuredClone(s.state.themeLock);
    const r = await s.apply(
      { operations: [{ type: 'component.duplicate', definitionId: src.id, name: `${src.name} copy` }] },
      { label: `Duplicate component ${src.name}`, codeAllowed: true }
    );
    expect(r.ok).toBe(true);
    const id = r.results![0].definitionId as string;
    const copy = s.state.components[id];
    // A project code component that records where it came from, with its own source file.
    expect(copy).toMatchObject({
      kind: 'code',
      owner: 'project',
      name: `${src.name} copy`,
      source: src.source,
      provenance: { forkedFrom: src.id, createdBy: 'user' }
    });
    expect(copy.sourcePath).toMatch(/\/custom\//);
    // The original is installed beside it, so the copy's origin is in the project, and locked to the theme's release.
    expect(s.state.components[src.id]).toMatchObject({ owner: 'theme', componentId: src.componentId });
    expect(s.state.themeLock.components[src.id]).toMatchObject({ componentId: src.componentId });
    expect(instancesOf(s.state, id)).toEqual([]);
    expect(instancesOf(s.state, src.id)).toEqual([]);
    expect(s.state.pages).toEqual(pages);

    await s.undo();
    expect(s.state.components[id]).toBeUndefined();
    expect(Object.hasOwn(s.state.components, src.id)).toBe(false);
    expect(s.state.themeLock).toEqual(lock);
    await s.redo();
    expect(s.state.components[id]).toEqual(copy);
    expect(s.state.components[src.id]).toMatchObject({ owner: 'theme' });
  });

  it('is refused outside Developer mode, and installs nothing', async () => {
    const state = business();
    const src = uninstalled(state);
    const op = { type: 'component.duplicate' as const, definitionId: src.id, name: `${src.name} copy` };
    expect(developerModeReason(state, op)).toBe(
      `“${src.name}” is a code component. Duplicating it copies its Svelte source into a new code component, which needs Developer mode.`
    );
    const s = await open(state);
    const components = structuredClone(s.state.components);
    const lock = structuredClone(s.state.themeLock);
    const r = await s.apply({ operations: [op] }, { label: 'Duplicate', codeAllowed: false });
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/needs Developer mode\. Turn on Developer mode in Settings/);
    expect(s.state.components).toEqual(components);
    expect(s.state.themeLock).toEqual(lock);
  });

  it('still refuses an ID neither the project nor the theme has', () => {
    expect(() => applyOperations(business(), [{ type: 'component.duplicate', definitionId: 'nowhere.card', name: 'Card' }])).toThrow(
      /does not exist/
    );
  });
});

describe('a copy made from a placement', () => {
  it('switches that placement only, and Undo puts it back', async () => {
    const { state, owner, node, defId } = placedThrice(business());
    const s = await open(state);
    const before = instancesOf(s.state, defId).map((u) => u.node.id);
    expect(before.length).toBeGreaterThanOrEqual(3);
    const r = await s.apply(
      { operations: [{ type: 'component.makeUnique', owner, nodeId: node.id }] },
      { label: 'Make unique', codeAllowed: true }
    );
    expect(r.ok).toBe(true);
    const id = r.results![0].definitionId as string;
    expect(s.state.components[id]).toMatchObject({ kind: 'code', owner: 'project', provenance: { forkedFrom: defId } });
    expect(instancesOf(s.state, id).map((u) => u.node.id)).toEqual([node.id]);
    expect(instancesOf(s.state, defId).map((u) => u.node.id)).toEqual(before.filter((n) => n !== node.id));
    await s.undo();
    expect(s.state.components[id]).toBeUndefined();
    expect(instancesOf(s.state, defId).map((u) => u.node.id)).toEqual(before);
  });
});

describe('a copy for every placement', () => {
  it('switches every placement, as many as it reports, and Undo puts them all back', async () => {
    const { state, defId } = placedThrice(business());
    const s = await open(state);
    const before = instancesOf(s.state, defId).map((u) => u.node.id);
    const r = await s.apply(
      { operations: [{ type: 'component.fork', definitionId: defId }] },
      { label: 'Make a project component', codeAllowed: true }
    );
    expect(r.ok).toBe(true);
    const id = r.results![0].definitionId as string;
    expect(r.results![0]).toMatchObject({ moved: before.length, of: before.length });
    expect(s.state.components[id]).toMatchObject({ kind: 'code', owner: 'project', provenance: { forkedFrom: defId } });
    expect(
      instancesOf(s.state, id)
        .map((u) => u.node.id)
        .sort()
    ).toEqual([...before].sort());
    expect(instancesOf(s.state, defId)).toEqual([]);
    await s.undo();
    expect(s.state.components[id]).toBeUndefined();
    expect(instancesOf(s.state, defId).map((u) => u.node.id)).toEqual(before);
  });

  it('is refused outside Developer mode, and nothing moves', async () => {
    const { state, defId } = placedThrice(business());
    const s = await open(state);
    const pages = structuredClone(s.state.pages);
    const components = structuredClone(s.state.components);
    const r = await s.apply(
      { operations: [{ type: 'component.fork', definitionId: defId }] },
      { label: 'Make a project component', codeAllowed: false }
    );
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(
      /Editing it everywhere copies its Svelte source into a new code component, which needs Developer mode/
    );
    expect(s.state.pages).toEqual(pages);
    expect(s.state.components).toEqual(components);
  });
});
