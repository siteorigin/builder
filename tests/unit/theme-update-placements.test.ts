/**
 * A theme component update is held back, on its own, where its new version would stop showing what a placement holds
 * in a code component (a filled slot, a styled part) or break what a placement reads from a collection, and the rest
 * of the batch still updates (#5357).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { ApplyContext } from '@engine/apply-types';
import { definitionHash } from '@shared/definition-hash';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { themeUpdates } from '@engine/theme-updates';
import { codeContractNamesNow } from '../../src/main/codecheck';
import { ProjectSession } from '../../src/main/project/session';

const SECTION = 'foundation.layout.section';
const HERO = 'foundation.hero.centered';
const theme = getTheme('foundation');
/** The code check's reading of a source, as the session gives it. */
const reader: ApplyContext['codeNames'] = (source) => codeContractNamesNow(source);

const swapped: Array<[number, ComponentDefinition]> = [];
const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  // Last swapped first, so a definition released twice goes back to the theme's own.
  for (const [at, def] of swapped.splice(0).reverse()) theme.components[at] = def;
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Ship `change` of the released definition as the theme's current version of `id`, until the test ends. */
function release(id: string, change: (def: ComponentDefinition) => void) {
  const at = theme.components.findIndex((c) => c.id === id);
  swapped.push([at, theme.components[at]]);
  const next = structuredClone(theme.components[at]);
  change(next);
  theme.components[at] = next;
}

/** Make the project's copy of `id` an older one than the theme's: its text differs, and its lock holds that text. */
function older(s: ProjectState, id: string) {
  const def = s.components[id];
  def.description = 'An older description';
  s.themeLock.components[id].hash = definitionHash(def);
}

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const placed = (s: ProjectState, owner: OwnerRef, id: string) => {
  const tree = owner.kind === 'page' ? s.pages[owner.id] : s.collections[owner.id].settings.template!;
  return tree.nodes[id] as InstanceNode;
};
const reasonFor = (s: ProjectState, id: string) => themeUpdates(s, reader).kept.find((k) => k.id === id)?.reason;
const offered = (s: ProjectState) => themeUpdates(s, reader).available.map((u) => u.id);

/** Every update in one batch, as Project health sends it, and what it left of each definition. */
function updateAll(s: ProjectState) {
  const { state, results } = applyOperations(s, [{ type: 'theme.refresh' }], { codeNames: reader });
  return { state, updated: results[0].updated as string[] };
}

describe('code components (#5357)', () => {
  /** A blank site with a Section holding a paragraph on Home, and a Hero whose installed version is older than the theme's. */
  function project() {
    let s = createStarterState('blank', 'Sections', false);
    const owner = home(s);
    const ins = applyOperations(s, [
      { type: 'node.insert', owner, componentId: 'layout.section' },
      { type: 'node.insert', owner, componentId: 'hero.centered' }
    ]);
    const section = ins.results[0].nodeId as string;
    s = run(ins.state, { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Kept words' });
    older(s, HERO);
    return { s, section };
  }

  it('holds a version whose code stops rendering a filled slot, naming the placement, and updates the rest', () => {
    const { s, section } = project();
    release(SECTION, (d) => {
      d.source = d.source!.replace('{@render slot_content?.()}', '{#if slot_content}<hr />{/if}');
    });
    expect(reasonFor(s, SECTION)).toBe(
      `${s.pages[s.site.homePageId].title}: Section would no longer show the content in its "content" slot.`
    );
    expect(offered(s)).toContain(HERO);
    // Without the code check's reading, code is not judged.
    expect(themeUpdates(s).available.map((u) => u.id)).toContain(SECTION);
    // The explicit update is refused with the same reason, and the batch updates the rest.
    expect(() => applyOperations(s, [{ type: 'theme.refresh', definitionIds: [SECTION] }], { codeNames: reader })).toThrow(
      /would no longer show the content in its "content" slot/
    );
    const { state, updated } = updateAll(s);
    expect(updated).toEqual([HERO]);
    expect(state.components[SECTION]).toEqual(s.components[SECTION]);
    expect(definitionHash(state.components[HERO])).toBe(definitionHash(theme.components.find((c) => c.id === HERO)!));
    expect(placed(state, home(state), section).slots).toEqual(placed(s, home(s), section).slots);
  });

  it('offers a version that still renders the slot, however it renders it', () => {
    const { s } = project();
    release(SECTION, (d) => {
      d.source = d.source!.replace('{@render slot_content?.()}', '{#if slot_content}{@render slot_content()}{/if}');
    });
    expect(offered(s)).toEqual(expect.arrayContaining([SECTION, HERO]));
  });

  it('holds a version whose code stops giving a styled part its class, though it still marks it, and updates the rest', () => {
    const { s, section } = project();
    placed(s, home(s), section).overrides = { container: { base: { opacity: 0.5 } } };
    release(SECTION, (d) => {
      d.source = d.source!.replace(
        "<div class={['section__inner', so_o?.container]}>",
        '<div class="section__inner" data-so-part="container">'
      );
    });
    expect(reasonFor(s, SECTION)).toBe(`${s.pages[s.site.homePageId].title}: Section would lose the styles set on its "container" part.`);
    const { state, updated } = updateAll(s);
    expect(updated).toEqual([HERO]);
    expect(state.components[SECTION]).toEqual(s.components[SECTION]);
    expect(placed(state, home(state), section).overrides).toEqual({ container: { base: { opacity: 0.5 } } });
  });

  it('keeps a root style that still reaches the code through its class', () => {
    const { s, section } = project();
    placed(s, home(s), section).overrides = { root: { base: { opacity: 0.5 } } };
    release(SECTION, (d) => {
      d.source = d.source!.replace('\t\tso_o?.root,\n', '');
    });
    expect(theme.components.find((c) => c.id === SECTION)!.source).not.toContain('so_o?.root');
    expect(offered(s)).toContain(SECTION);
  });

  it('holds what the installed code showed when the new code cannot be read', () => {
    const { s, section } = project();
    placed(s, home(s), section).overrides = { container: { base: { opacity: 0.5 } } };
    release(SECTION, (d) => {
      d.source = '<script>\n  let { slot_content = undefined } = $props();\n</script>\n\n<section>{@render slot_content?.(</section>\n';
    });
    const reason = reasonFor(s, SECTION);
    expect(reason).toMatch(/the new Section's code could not be read, so it may not show the content in its "content" slot/);
    expect(reason).toMatch(/the new Section's code could not be read, so it may lose the styles set on its "container" part/);
  });

  it('does not hold content in a slot the installed code already left out', () => {
    const { s } = project();
    const unrendered = (d: ComponentDefinition) => {
      d.source = d.source!.replace('{@render slot_content?.()}', '');
    };
    unrendered(s.components[SECTION]);
    s.themeLock.components[SECTION].hash = definitionHash(s.components[SECTION]);
    release(SECTION, (d) => {
      unrendered(d);
      d.description = 'A newer description';
    });
    expect(offered(s)).toContain(SECTION);
  });

  it('holds a version whose code stops giving one item of a part its own class, and keeps those styles', () => {
    const STEPS = 'foundation.content.steps-media';
    let s = createStarterState('blank', 'Steps', false);
    const ins = applyOperations(s, [{ type: 'node.insert', owner: home(s), componentId: 'content.steps-media' }]);
    s = ins.state;
    const steps = ins.results[0].nodeId as string;
    // The first of the steps the placement stores, each with an ID of its own.
    const first = (placed(s, home(s), steps).props.steps as Array<{ id: string }>)[0].id;
    const itemStyles = { stepText: { list: 'steps', items: { [first]: { base: { opacity: 0.5 } } } } };
    placed(s, home(s), steps).itemOverrides = structuredClone(itemStyles);
    const hook = 'so_o?.stepText, so_oi?.[step.id]?.stepText]';
    expect(s.components[STEPS].source).toContain(hook);
    release(STEPS, (d) => {
      d.description = 'A newer description';
    });
    expect(offered(s)).toContain(STEPS);
    release(STEPS, (d) => {
      d.source = d.source!.replace(hook, 'so_o?.stepText]');
    });
    expect(reasonFor(s, STEPS)).toBe(
      `${s.pages[s.site.homePageId].title}: Steps with pictures would lose the styles set on a single item of its "stepText" part.`
    );
    const { state, updated } = updateAll(s);
    expect(updated).not.toContain(STEPS);
    expect(placed(state, home(state), steps).itemOverrides).toEqual(itemStyles);
  });

  it('does not hold styles the installed code already left out', () => {
    const { s, section } = project();
    placed(s, home(s), section).overrides = { container: { base: { opacity: 0.5 } } };
    const unhooked = (d: ComponentDefinition) => {
      d.source = d.source!.replace("<div class={['section__inner', so_o?.container]}>", '<div class="section__inner">');
    };
    unhooked(s.components[SECTION]);
    s.themeLock.components[SECTION].hash = definitionHash(s.components[SECTION]);
    release(SECTION, (d) => {
      unhooked(d);
      d.description = 'A newer description';
    });
    expect(offered(s)).toContain(SECTION);
  });

  it('judges code versions in the session’s offer and its update alike', async () => {
    const { s } = project();
    release(SECTION, (d) => {
      d.source = d.source!.replace('{@render slot_content?.()}', '{#if slot_content}<hr />{/if}');
    });
    const dir = mkdtempSync(join(tmpdir(), 'so-update-code-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, s);
    open.push(session);
    expect(session.themeUpdates().kept.find((k) => k.id === SECTION)?.reason).toMatch(/would no longer show the content/);
    expect(session.themeUpdates().available.map((u) => u.id)).toContain(HERO);
    const res = await session.apply({ operations: [{ type: 'theme.refresh' }] }, { label: 'Update theme components' });
    expect(res.ok).toBe(true);
    expect(session.state.components[SECTION]).toEqual(s.components[SECTION]);
    expect(definitionHash(session.state.components[HERO])).toBe(definitionHash(theme.components.find((c) => c.id === HERO)!));
  });
});

describe('values bound to a collection (#5357)', () => {
  /** A site with talks, each with a heading level of its own, and a Section whose installed version is older than the theme's. */
  function talks(detail: boolean): ProjectState {
    let s = createStarterState('blank', 'Talks', false);
    s = run(
      s,
      {
        type: 'collection.create',
        collectionId: 'talks',
        kind: 'structured',
        singularName: 'Talk',
        hasBody: false,
        pages: { detail, archive: false },
        fields: {
          level: {
            type: 'enum',
            label: 'Level',
            options: ['h2', 'h3'].map((value) => ({ value, label: value.toUpperCase() }))
          }
        }
      } as unknown as EditOperation,
      { type: 'entry.create', collectionId: 'talks', entryId: 'en_first', title: 'One', draft: false, values: { level: 'h3' } },
      { type: 'node.insert', owner: home(s), componentId: 'layout.section' }
    );
    older(s, SECTION);
    return s;
  }
  /** The Hero's next version, which no longer offers Heading 3. */
  const narrowed = () =>
    release(HERO, (d) => {
      const level = d.properties.headingLevel as { options: Array<{ value: string }> };
      level.options = level.options.filter((o) => o.value !== 'h3');
    });

  it('holds an update that breaks a binding to a loop’s row on a page, and updates the rest', () => {
    let s = talks(false);
    const owner = home(s);
    const box = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }]);
    const loopR = applyOperations(box.state, [
      { type: 'node.insert', owner, parentId: box.results[0].nodeId as string, primitive: 'repeat', query: { collectionId: 'talks' } }
    ] as EditOperation[]);
    const heroR = applyOperations(loopR.state, [
      { type: 'node.insert', owner, parentId: loopR.results[0].nodeId as string, componentId: 'hero.centered' }
    ]);
    const hero = heroR.results[0].nodeId as string;
    s = run(heroR.state, {
      type: 'node.setBinding',
      owner,
      nodeId: hero,
      field: 'prop',
      prop: 'headingLevel',
      binding: { $item: 'field.level' }
    });
    older(s, HERO);
    expect(offered(s)).toEqual(expect.arrayContaining([HERO, SECTION]));
    narrowed();
    expect(reasonFor(s, HERO)).toBe(
      `${s.pages[s.site.homePageId].title}: Centered hero shows “Level” in "headingLevel", but it offers "h3", which "Heading level" does not have.`
    );
    expect(offered(s)).toContain(SECTION);
    const { state, updated } = updateAll(s);
    expect(updated).toEqual([SECTION]);
    expect(state.components[HERO]).toEqual(s.components[HERO]);
    expect(placed(state, owner, hero).props.headingLevel).toEqual({ $item: 'field.level' });
  });

  it('holds an update that breaks a binding to the entry in a collection’s layout, and updates the rest', () => {
    let s = talks(true);
    const owner: OwnerRef = { kind: 'template', id: 'talks' };
    const heroR = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, componentId: 'hero.centered' }]);
    const hero = heroR.results[0].nodeId as string;
    s = run(heroR.state, {
      type: 'node.setBinding',
      owner,
      nodeId: hero,
      field: 'prop',
      prop: 'headingLevel',
      binding: { $entry: 'field.level' }
    });
    older(s, HERO);
    expect(offered(s)).toEqual(expect.arrayContaining([HERO, SECTION]));
    narrowed();
    expect(reasonFor(s, HERO)).toBe(
      'Talks layout: Centered hero shows "Level" in "headingLevel", but it offers "h3", which "Heading level" does not have.'
    );
    const { state, updated } = updateAll(s);
    expect(updated).toEqual([SECTION]);
    expect(state.components[HERO]).toEqual(s.components[HERO]);
    // Validation, which the save gate runs, finds nothing wrong.
    expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
  });
});
