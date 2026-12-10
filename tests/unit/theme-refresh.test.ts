import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { definitionHash } from '@shared/definition-hash';
import { sha256Hex } from '@shared/sha256';
import { createStarterState } from '@catalogue/starters';
import { getTheme, registerPacks, type ThemePack } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { shownSlots, themeUpdates } from '@engine/theme-updates';
import { inheritedValues } from '@engine/inherited-values';
import { validateState } from '@pipeline/validate';
import { generateProject, resolveInstanceProps } from '@generator/index';
import { examplesFor } from '@agent/examples';
import { item } from '@catalogue/dsl';
import { FOUNDATION_AUTHOR, foundationDesign, projectDesign, restorePacks, type DesignSpec } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';
import { toJson } from '../../src/main/project/fsutil';

const { managed } = FOUNDATION_AUTHOR;
const dirs: string[] = [];
const open: ProjectSession[] = [];

afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'so-refresh-'));
  dirs.push(dir);
  return dir;
}
const read = (dir: string, rel: string) => JSON.parse(readFileSync(join(dir, rel), 'utf8'));
const write = (dir: string, rel: string, v: unknown) => writeFileSync(join(dir, rel), toJson(v));

/** An empty card of the project's own. */
const card = (name: string): DesignSpec => ({
  componentId: `test.${name}`,
  name: `Card ${name}`,
  properties: {},
  parts: { root: { nodeId: 'root', label: 'Card' } },
  build: (b) => b.el('root', 'div', { name: 'Card' }, [])
});
const ownDesign = (s: ProjectState) => Object.values(s.components).find((d) => d.owner === 'project' && d.kind === 'managed')!;
/** Place `definitionId` inside a design's root. */
function nest(def: ComponentDefinition, definitionId: string) {
  def.tree!.nodes.nested = { id: 'nested', kind: 'instance', definitionId, props: {} };
  (def.tree!.nodes[def.tree!.rootIds[0]] as { children: string[] }).children.push('nested');
}

/**
 * A project holding theme components on its home page (a hero, questions and a gallery of two photos), a design of its
 * own and a code component of its own.
 */
function installed(): ProjectState {
  const s = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'component.createCode', name: 'Note', source: '<p>Note</p>\n', properties: {} }
  ]).state;
  const home = s.pages[s.site.homePageId];
  const photos = ['One', 'Two'].map((caption, i) => ({ id: `i_${i}`, image: { assetId: null, alt: '' }, caption }));
  for (const [componentId, props] of [
    ['hero.centered', {}],
    ['faq.list', {}],
    ['media.gallery', { images: photos }]
  ] as const) {
    const id = installComponent(s, componentId);
    for (const page of Object.values(s.pages))
      for (const n of Object.values(page.nodes))
        if (n.kind === 'instance' && n.definitionId === id) {
          delete page.nodes[n.id];
          page.rootIds = page.rootIds.filter((r) => r !== n.id);
        }
    const node = makeInstance(s.components[id], {});
    node.props = structuredClone(props);
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
  }
  projectDesign(s, card('own'));
  return s;
}

describe('theme component updates', () => {
  /** A project whose installed hero predates a fix in the theme. */
  function outdated(edit?: (s: ProjectState) => void) {
    const state = installed();
    const hero = state.components['foundation.hero.centered'];
    hero.description = 'An older description';
    state.themeLock.components[hero.id].hash = definitionHash(hero);
    edit?.(state);
    return state;
  }
  const current = (id: string) => getTheme('foundation').components.find((c) => c.id === id)!;

  it('offers and applies a newer definition, leaving content and overrides alone', async () => {
    const state = outdated();
    const hero = state.components['foundation.hero.centered'];
    expect(themeUpdates(state).available.map((u) => u.id)).toContain(hero.id);
    const pages = JSON.stringify(state.pages);
    const { state: next, results } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(results[0].updated).toContain(hero.id);
    expect(definitionHash(next.components[hero.id])).toBe(definitionHash(current(hero.id)));
    expect(next.themeLock.components[hero.id].hash).toBe(definitionHash(current(hero.id)));
    expect(JSON.stringify(next.pages)).toBe(pages);
    expect(themeUpdates(next).available).toEqual([]);
    expect(generateProject(next).size).toBeGreaterThan(0);
  });

  it('never overwrites a project-owned or forked component', async () => {
    const state = outdated();
    const fork = Object.values(state.components).find((d) => d.owner === 'project' && d.kind === 'managed')!;
    const before = JSON.stringify(fork);
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(JSON.stringify(next.components[fork.id])).toBe(before);
    expect(themeUpdates(state).available.map((u) => u.id)).not.toContain(fork.id);
  });

  it('keeps a definition changed by hand and says why', async () => {
    const state = outdated((s) => {
      s.components['foundation.hero.centered'].name = 'Hand edited';
    });
    const u = themeUpdates(state);
    expect(u.available.map((x) => x.id)).not.toContain('foundation.hero.centered');
    expect(u.kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/changed outside/);
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(next.components['foundation.hero.centered'].name).toBe('Hand edited');
    expect(() => applyOperations(state, [{ type: 'theme.refresh', definitionIds: ['foundation.hero.centered'] }])).toThrow(
      /cannot be updated/
    );
  });

  it('never replaces a project definition that shares a theme ID', async () => {
    const state = outdated((s) => {
      const hero = s.components['foundation.hero.centered'];
      hero.owner = 'project';
      // Matching its lock, so that its owner alone is what keeps it.
      s.themeLock.components[hero.id].hash = definitionHash(hero);
    });
    const before = JSON.stringify(state.components['foundation.hero.centered']);
    expect(themeUpdates(state).available.map((u) => u.id)).not.toContain('foundation.hero.centered');
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(JSON.stringify(next.components['foundation.hero.centered'])).toBe(before);
  });

  it('keeps a definition a project component builds on through another component', async () => {
    const state = outdated((s) => {
      // A theme component between them, so the project's own design reaches the hero only through it.
      const middle = foundationDesign({ ...card('middle'), componentId: 'faq.list' });
      s.components[middle.id] = middle;
      nest(middle, 'foundation.hero.centered');
      s.themeLock.components[middle.id].hash = definitionHash(middle);
      nest(ownDesign(s), middle.id);
    });
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toBe('"Card own" is built on this version.');
  });

  it('keeps a definition a code component imports', async () => {
    const state = outdated((s) => {
      const code = Object.values(s.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
      code.dependencies = ['foundation.hero.centered'];
    });
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/built on/);
  });

  it('keeps a definition whose new version rejects content a placement holds', async () => {
    const state = outdated((s) => {
      const page = s.pages[s.site.homePageId];
      const hero = Object.values(page.nodes).find(
        (n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.centered'
      ) as InstanceNode;
      hero.props.heading = 'x'.repeat(2001);
    });
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/longer than/);
  });

  it('keeps a definition whose new version would lose a styled part', async () => {
    const state = outdated((s) => {
      const hero = s.components['foundation.hero.centered'];
      hero.parts.retired = { nodeId: 'root', label: 'Retired part' };
      s.themeLock.components[hero.id].hash = definitionHash(hero);
      const page = s.pages[s.site.homePageId];
      const inst = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === hero.id) as InstanceNode;
      inst.overrides = { retired: { base: { opacity: 0.5 } } };
    });
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/retired/);
  });

  it('holds an update over malformed content instead of failing', async () => {
    const state = outdated((s) => {
      const faq = s.components['foundation.faq.list'];
      faq.description = 'An older description';
      s.themeLock.components[faq.id].hash = definitionHash(faq);
      const placed = Object.values(s.pages)
        .flatMap((p) => Object.values(p.nodes))
        .find((n) => n.kind === 'instance' && n.definitionId === faq.id) as InstanceNode;
      // A hand-edited list whose items are not objects.
      placed.props.items = ['legacy'];
    });
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.faq.list')?.reason).toMatch(/could not be checked/);
  });

  it('treats a definition whose lock does not hold its SHA-256 as edited, and never overwrites it', async () => {
    for (const hash of ['1q2w3e4', '', `sha256:${'0'.repeat(64)}`]) {
      const state = outdated((s) => {
        s.themeLock.components['foundation.hero.centered'].hash = hash;
      });
      const hero = state.components['foundation.hero.centered'];
      expect(
        themeUpdates(state).available.map((u) => u.id),
        hash
      ).not.toContain(hero.id);
      expect(themeUpdates(state).kept.find((k) => k.id === hero.id)?.reason, hash).toMatch(/changed outside the theme/);
      const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
      expect(next.components[hero.id].description, hash).toBe('An older description');
    }
  });

  it('waits for an outside edit the watcher has not delivered before updating or switching (#103)', async () => {
    const HERO = 'foundation.hero.centered';
    const state = outdated();
    const dir = tempDir();
    const s = await ProjectSession.create(dir, state);
    open.push(s);
    expect(themeUpdates(s.state).available.map((u) => u.id)).toContain(HERO);
    // The manifest, which the watcher does not see change and which says nothing an update reads, never holds it up.
    write(dir, 'siteorigin.project.json', { ...read(dir, 'siteorigin.project.json'), name: 'Renamed outside' });
    // Outside the app, the project's code component starts importing the hero; the watcher has not run yet.
    const code = Object.values(s.state.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
    const codeFile = `siteorigin/components/${code.id}/component.json`;
    write(dir, codeFile, { ...read(dir, codeFile), dependencies: [HERO] });
    const heroFile = `siteorigin/components/${HERO}/component.json`;
    const before = { hero: readFileSync(join(dir, heroFile), 'utf8'), lock: readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8') };
    for (const op of [{ type: 'theme.refresh' as const }, { type: 'theme.apply' as const, themeId: 'foundation-alt' }]) {
      const r = await s.apply({ operations: [op] }, { label: op.type });
      expect(r.ok, op.type).toBe(false);
      expect(r.error).toMatchObject({ code: 'CONFLICT', recoverable: true });
      expect(r.error!.message).toMatch(new RegExp(`^${codeFile} was changed outside SiteOrigin Builder`));
    }
    expect(readFileSync(join(dir, heroFile), 'utf8')).toBe(before.hero);
    expect(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8')).toBe(before.lock);
    // Once it is loaded, the update sees that the code builds on this hero and keeps it.
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(themeUpdates(s.state).kept.find((k) => k.id === HERO)?.reason).toMatch(/built on/);
    // An edit to the code itself, not yet loaded, holds a theme switch too.
    const sourceFile = code.sourcePath!;
    writeFileSync(join(dir, sourceFile), readFileSync(join(dir, sourceFile), 'utf8') + '\n<!-- edited outside -->\n');
    const r = await s.apply({ operations: [{ type: 'theme.apply', themeId: 'foundation-alt' }] }, { label: 'switch' });
    expect(r.error?.message).toMatch(new RegExp(`^${sourceFile} was changed outside SiteOrigin Builder`));
    expect(s.state.site.themeId).toBe('foundation');
  });

  describe('a filled slot that the new version moves inside a repeat (#103)', () => {
    const SECTION = 'foundation.layout.section';
    const theme = getTheme('foundation');
    const at = theme.components.findIndex((c) => c.id === SECTION);
    const released = theme.components[at];
    // Foundation's Section is a code component, which has no slot node a new version could move: the theme here ships
    // a managed Section in its place, a band around its one content slot.
    const shipped = foundationDesign({
      componentId: 'layout.section',
      name: 'Section',
      category: 'layout',
      properties: {},
      slots: { content: { label: 'Content' } },
      parts: { root: { nodeId: 'root', label: 'Section' }, container: { nodeId: 'inner', label: 'Container' } },
      build: (b) =>
        b.el('root', 'section', { name: 'Section' }, [
          b.el('inner', 'div', { name: 'Container' }, [b.slot('content-slot', 'content', { name: 'Content' })])
        ])
    });
    beforeEach(() => {
      theme.components[at] = shipped;
    });
    afterEach(() => {
      theme.components[at] = released;
    });
    const rows = (defaultRows: Array<Record<string, unknown>>): ComponentDefinition['properties'][string] =>
      ({
        type: 'list',
        label: 'Rows',
        itemLabel: 'Row',
        fields: { text: { type: 'string', label: 'Text', default: '' } },
        default: defaultRows
      }) as unknown as ComponentDefinition['properties'][string];
    /**
     * A project whose section is the theme's own, given a list property, holding content in its slot; the theme's next
     * version shows that slot once per item of the list instead.
     */
    function project(defaultRows: Array<Record<string, unknown>>, setRows?: Array<Array<Record<string, unknown>>>) {
      let s = createStarterState('blank', 'Slots', false);
      // Blank places no section of its own: the theme's section is installed as placing one would.
      installComponent(s, 'layout.section');
      const installed = structuredClone(shipped);
      installed.properties.rows = rows(defaultRows);
      installed.description = 'An older description';
      s.components[SECTION] = installed;
      s.themeLock.components[SECTION].hash = definitionHash(installed);
      const next = structuredClone(shipped);
      next.properties.rows = rows(defaultRows);
      const slotId = Object.values(next.tree!.nodes).find((n) => n.kind === 'slot')!.id;
      const parent = Object.values(next.tree!.nodes).find(
        (n) => (n.kind === 'element' || n.kind === 'repeat') && n.children.includes(slotId)
      ) as { children: string[] };
      parent.children = parent.children.map((c) => (c === slotId ? 'each' : c));
      next.tree!.nodes.each = { id: 'each', kind: 'repeat', list: { $prop: 'rows' }, children: [slotId] };
      theme.components[at] = next;
      const page = s.site.homePageId;
      // Only the placements made here: the starter's own section would be held too.
      s.pages[page].rootIds = [];
      s.pages[page].nodes = {};
      const sections: string[] = [];
      for (const value of setRows ?? [undefined as never]) {
        const ins = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: page }, definitionId: SECTION }]);
        s = ins.state;
        const id = ins.results[0].nodeId as string;
        s = applyOperations(s, [
          {
            type: 'node.insert',
            owner: { kind: 'page', id: page },
            parentId: id,
            slot: 'content',
            primitive: 'paragraph',
            text: 'My words'
          }
        ]).state;
        const node = s.pages[page].nodes[id] as InstanceNode;
        if (value === undefined) delete node.props.rows;
        else node.props.rows = value;
        sections.push(id);
      }
      return { state: s, sections };
    }

    it('holds the update when a placement’s list is empty, so its content would not show', () => {
      const { state, sections } = project([]);
      const held = themeUpdates(state).kept.find((k) => k.id === SECTION);
      expect(held?.reason).toMatch(/would no longer show the content in its "content" slot/);
      expect(themeUpdates(state).available.map((u) => u.id)).not.toContain(SECTION);
      expect(() => applyOperations(state, [{ type: 'theme.refresh', definitionIds: [SECTION] }])).toThrow(/cannot be updated/);
      const { state: after } = applyOperations(state, [{ type: 'theme.refresh' }]);
      expect(after.components[SECTION].description).toBe('An older description');
      expect(after.themeLock.components[SECTION].hash).toBe(state.themeLock.components[SECTION].hash);
      expect((after.pages[after.site.homePageId].nodes[sections[0]] as InstanceNode).slots!.content).toHaveLength(1);
    });

    it('offers it when every placement has an item to show its content in, its own or the new default', () => {
      expect(themeUpdates(project([], [[{ id: 'i_1', text: 'One' }]]).state).available.map((u) => u.id)).toContain(SECTION);
      expect(themeUpdates(project([{ id: 'i_d', text: 'Default' }]).state).available.map((u) => u.id)).toContain(SECTION);
      // A stored value that is not a list shows the default's items, as the generator reads it: whatever else holds
      // such a placement back, its slot content is not said to disappear.
      expect(
        themeUpdates(project([{ id: 'i_d', text: 'Default' }], [null as never]).state).kept.find((k) => k.id === SECTION)?.reason ?? ''
      ).not.toMatch(/slot/);
    });

    it('does not hold an update over a slot the installed version already leaves out (#103)', () => {
      const { state } = project([]);
      // The installed copy already shows the slot only inside the list; the update changes nothing about that.
      const installed = structuredClone(theme.components[at]);
      installed.description = 'An older description';
      state.components[SECTION] = installed;
      state.themeLock.components[SECTION].hash = definitionHash(installed);
      expect(themeUpdates(state).kept.find((k) => k.id === SECTION)?.reason ?? '').not.toMatch(/slot/);
    });

    it('holds it for a placement that empties a list the others inherit items from', () => {
      for (const order of [
        [undefined as never, []],
        [[], undefined as never]
      ]) {
        const { state } = project([{ id: 'i_d', text: 'Default' }], order);
        expect(themeUpdates(state).kept.find((k) => k.id === SECTION)?.reason, JSON.stringify(order)).toMatch(/"content" slot/);
      }
    });

    it('reads a list connected to a collection as its connection shows it (#5355)', () => {
      const { state, sections } = project([]);
      const node = state.pages[state.site.homePageId].nodes[sections[0]] as InstanceNode;
      const next = theme.components[at];
      const connected = (limit?: number) =>
        ({
          ...node,
          props: { rows: [{ id: 'i_1', text: 'Stored' }] },
          listSources: { rows: { query: { collectionId: 'team', ...(limit === undefined ? {} : { limit }) }, fields: {} } }
        }) as InstanceNode;
      // Rows come from the entries, whatever the placement stores, so an empty stored list hides nothing; a query that
      // takes none shows no entry, whatever rows it stores.
      expect(shownSlots(next, { ...connected(), props: { rows: [] } }, undefined, undefined, true).has('content')).toBe(true);
      expect(shownSlots(next, connected(0), undefined, undefined, true).has('content')).toBe(false);
      // Every other check reads what the placement stores, as before.
      expect(shownSlots(next, { ...connected(), props: { rows: [] } }).has('content')).toBe(false);
    });

    it('holds it when the list a placement inherits stays empty, though the new version’s own default has an item (#5355)', () => {
      const { state, sections } = project([]);
      // The new version's default would show the content once; the placement keeps the empty list it shows now.
      theme.components[at].properties.rows = rows([{ id: 'i_d', text: 'Default' }]);
      expect(themeUpdates(state).kept.find((k) => k.id === SECTION)?.reason).toMatch(/"content" slot/);
      const { state: after } = applyOperations(state, [{ type: 'theme.refresh' }]);
      expect(Object.hasOwn((after.pages[after.site.homePageId].nodes[sections[0]] as InstanceNode).props, 'rows')).toBe(false);
    });
  });

  /** The project's gallery placement and the page it is on. */
  const placedGallery = (s: ProjectState) => {
    const page = Object.values(s.pages).find((p) =>
      Object.values(p.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.media.gallery')
    )!;
    return {
      page,
      node: Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.media.gallery') as InstanceNode
    };
  };

  /** The gallery as a release shipped it when a photo could not be clicked: a design with nothing to open. */
  const OLD_GALLERY: DesignSpec = {
    componentId: 'media.gallery',
    name: 'Gallery',
    properties: {
      images: {
        type: 'list',
        label: 'Images',
        itemLabel: 'Image',
        fields: {
          image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } },
          caption: { type: 'string', label: 'Caption', default: '' }
        },
        default: []
      }
    },
    parts: { root: { nodeId: 'root', label: 'Gallery' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Gallery' }, [
        b.repeat('each', 'images', [b.text('caption', 'p', item('caption'), { name: 'Caption' })])
      ])
  };
  const oldGallery = (edit?: (s: ProjectState) => void) =>
    outdated((s) => {
      const def = foundationDesign(OLD_GALLERY);
      s.components[def.id] = def;
      s.themeLock.components[def.id].hash = definitionHash(def);
      edit?.(s);
    });

  it('updates a gallery saved before its photos could open, and its photos then open full size (#75, #2226)', async () => {
    const state = oldGallery();
    const id = 'foundation.media.gallery';
    expect(JSON.stringify(state.components[id])).not.toContain('"action"');
    expect(themeUpdates(state).available.map((u) => u.id)).toContain(id);
    const { page, node } = placedGallery(state);
    // The AI is not shown a worked example its installed gallery would refuse.
    expect(examplesFor(state, 'media.gallery')).toEqual([]);
    const pages = JSON.stringify(state.pages);
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(examplesFor(next, 'media.gallery').map((e) => e.id)).toEqual(['gallery-work']);
    expect(definitionHash(next.components[id])).toBe(definitionHash(current(id)));
    expect(JSON.stringify(next.pages)).toBe(pages);
    expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
    // Each saved photo takes the new field's default: it opens full size when clicked.
    const source = generateProject(next).get(`src/routes${page.route === '/' ? '' : page.route.replace(/\/$/, '')}/+page.svelte`)!;
    const count = (node.props.images as Array<Record<string, unknown>>).length;
    expect(count).toBeGreaterThan(0);
    expect((node.props.images as Array<Record<string, unknown>>).every((it) => !('action' in it))).toBe(true);
    expect(source.match(/"action":"image"/g)).toHaveLength(count);
    expect(source).not.toMatch(/"action":"(none|link)"/);
  });

  /** A project component that links as a whole around whatever its placement puts in its slot. */
  const linkedPanel = () => ({
    ...managed({
      componentId: 'test.panel',
      name: 'Linked panel',
      description: '',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      properties: {},
      parts: {},
      slots: { content: { label: 'Content' } },
      build: (b) =>
        b.el('panel', 'div', { link: { type: 'url', target: 'https://example.com/panel' } }, [b.slot('content-slot', 'content')])
    }),
    owner: 'project' as const
  });

  it('still offers a gallery update beside a card that already cannot link (#75)', async () => {
    const state = oldGallery((s) => {
      const panel = linkedPanel();
      s.components[panel.id] = panel;
      const page = s.pages[s.site.homePageId];
      const holder = makeInstance(panel, {});
      const button = {
        id: 'n_button75',
        kind: 'link' as const,
        link: { type: 'url' as const, target: 'https://example.com/more' },
        label: 'More',
        appearance: 'primary'
      };
      page.nodes[button.id] = button;
      holder.slots = { content: [button.id] };
      page.nodes[holder.id] = holder;
      page.rootIds.push(holder.id);
    });
    expect(validateState(state).filter((d) => d.code === 'CARD_LINK_INTERACTIVE')).toHaveLength(1);
    expect(themeUpdates(state).available.map((u) => u.id)).toContain('foundation.media.gallery');
  });

  it('holds a gallery update that would add a second problem to a placement whose card already cannot link (#75)', async () => {
    const state = oldGallery((s) => {
      const panel = {
        ...managed({
          componentId: 'test.panel2',
          name: 'Two-slot panel',
          description: '',
          category: 'content',
          tags: [],
          icon: 'sparkles',
          properties: {},
          parts: {},
          slots: { content: { label: 'Content' }, extra: { label: 'Extra' } },
          build: (b) =>
            b.el('panel', 'div', { link: { type: 'url', target: 'https://example.com/panel' } }, [
              b.slot('content-slot', 'content'),
              b.slot('extra-slot', 'extra')
            ])
        }),
        owner: 'project' as const
      };
      s.components[panel.id] = panel;
      const { page, node } = placedGallery(s);
      const holder = makeInstance(panel, {});
      const button = {
        id: 'n_button75b',
        kind: 'link' as const,
        link: { type: 'url' as const, target: 'https://example.com/more' },
        label: 'More',
        appearance: 'primary'
      };
      page.nodes[button.id] = button;
      holder.slots = { content: [node.id], extra: [button.id] };
      page.nodes[holder.id] = holder;
      page.rootIds = page.rootIds.map((id) => (id === node.id ? holder.id : id));
    });
    // The button already stops the card linking; the newer gallery would be a second thing inside it.
    expect(validateState(state).filter((d) => d.code === 'CARD_LINK_INTERACTIVE')).toHaveLength(1);
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.media.gallery')?.reason).toMatch(
      /from inside a card that links there/
    );
  });

  it('holds a gallery update that would put a link inside a card that links today (#75)', async () => {
    const state = oldGallery((s) => {
      const panel = {
        ...managed({
          componentId: 'test.panel',
          name: 'Linked panel',
          description: '',
          category: 'content',
          tags: [],
          icon: 'sparkles',
          properties: {},
          parts: {},
          slots: { content: { label: 'Content' } },
          build: (b) =>
            b.el('panel', 'div', { link: { type: 'url', target: 'https://example.com/panel' } }, [b.slot('content-slot', 'content')])
        }),
        owner: 'project' as const
      };
      s.components[panel.id] = panel;
      const { page, node } = placedGallery(s);
      const holder = makeInstance(panel, {});
      holder.slots = { content: [node.id] };
      page.nodes[holder.id] = holder;
      page.rootIds = page.rootIds.map((id) => (id === node.id ? holder.id : id));
    });
    // The panel links today: the older gallery has nothing inside it that opens.
    expect(validateState(state).filter((d) => d.code === 'CARD_LINK_INTERACTIVE')).toEqual([]);
    expect(themeUpdates(state).available.map((u) => u.id)).not.toContain('foundation.media.gallery');
    expect(themeUpdates(state).kept.find((k) => k.id === 'foundation.media.gallery')?.reason).toMatch(
      /from inside a card that links there/
    );
    expect(() => applyOperations(state, [{ type: 'theme.refresh', definitionIds: ['foundation.media.gallery'] }])).toThrow(
      /cannot be updated/
    );
  });

  it('hashes the whole definition', () => {
    const hero = installed().components['foundation.hero.centered'];
    const base = definitionHash(hero);
    expect(definitionHash({ ...hero, name: `${hero.name} ` })).not.toBe(base);
    expect(definitionHash({ ...hero, description: `${hero.description ?? ''} ` })).not.toBe(base);
    expect(definitionHash({ ...hero, source: `${hero.source} ` })).not.toBe(base);
    const design = foundationDesign(card('hashed'));
    const renamed = structuredClone(design);
    renamed.tree!.nodes[renamed.tree!.rootIds[0]].name = 'Another name';
    expect(definitionHash(renamed)).not.toBe(definitionHash(design));
    expect(definitionHash(structuredClone(hero))).toBe(base);
  });

  it('hashes definitions with SHA-256 exactly as node:crypto does', () => {
    for (const text of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'é漢字🙂'.repeat(100), 'x'.repeat(100_000)])
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text).digest('hex'));
  });

  /** A release after the installed Foundation's: what a project made where a newer Foundation was installed records. */
  const later = () => {
    const [major, minor, patch] = getTheme('foundation').version.split(/[.-]/).map(Number);
    return `${major}.${minor}.${patch + 1}`;
  };

  it('never offers or applies an older release over a component placed from a newer one (#5354)', async () => {
    const state = outdated((s) => {
      s.themeLock.components['foundation.hero.centered'].version = later();
    });
    const hero = state.components['foundation.hero.centered'];
    const before = JSON.stringify(hero);
    const u = themeUpdates(state);
    expect(u.available.map((x) => x.id)).not.toContain(hero.id);
    const kept = u.kept.find((k) => k.id === hero.id);
    expect(kept?.reason).toContain(later());
    expect(kept?.reason).toContain(getTheme('foundation').version);
    expect(() => applyOperations(state, [{ type: 'theme.refresh', definitionIds: [hero.id] }])).toThrow(/cannot be updated/);
    const { state: next, results } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(results[0].updated).not.toContain(hero.id);
    expect(JSON.stringify(next.components[hero.id])).toBe(before);
    expect(next.themeLock.components[hero.id].version).toBe(later());
    // Changed by hand as well: still never described as having a newer version to take.
    const edited = structuredClone(state);
    edited.components[hero.id].name = 'Hand edited';
    expect(themeUpdates(edited).kept.find((k) => k.id === hero.id)).toMatchObject({ newer: true });
  });

  it('holds an update whose lock names no release it came from (#5354)', async () => {
    for (const version of [undefined, '', 'next', ['0.0.1']]) {
      const state = outdated((s) => {
        (s.themeLock.components['foundation.hero.centered'] as { version?: unknown }).version = version;
      });
      const u = themeUpdates(state);
      expect(u.available.map((x) => x.id)).not.toContain('foundation.hero.centered');
      expect(u.kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/does not say which release/);
    }
  });

  it('places a hero from a newer Foundation, then reopened where only the older one is installed, never moves it back (#5354)', async () => {
    const committed = getTheme('foundation');
    const v = later();
    const HERO = 'foundation.hero.centered';
    const newer: ThemePack = {
      ...committed,
      version: v,
      components: committed.components.map((c) => ({
        ...c,
        ...(c.id === HERO ? { description: 'From the newer release' } : {}),
        provenance: { ...c.provenance!, packVersion: v }
      }))
    };
    const dir = tempDir();
    const blank = createStarterState('blank', 'Newer', false);
    expect(blank.components[HERO]).toBeUndefined();
    registerPacks([newer, ...(await restorePacks()).filter((p) => p.id !== 'foundation')]);
    let placed: ProjectState;
    try {
      placed = applyOperations(blank, [
        { type: 'node.insert', owner: { kind: 'page', id: blank.site.homePageId }, parentId: null, componentId: 'hero.centered' }
      ]).state;
    } finally {
      await restorePacks();
    }
    expect(placed.themeLock.components[HERO].version).toBe(v);
    expect(placed.themeLock.theme.version).toBe(committed.version);
    const s = await ProjectSession.create(dir, placed);
    open.push(s);
    expect((await s.reloadFromDisk()).ok).toBe(true);
    const before = JSON.stringify(s.state.components[HERO]);
    const u = themeUpdates(s.state);
    expect(u.available.map((x) => x.id)).not.toContain(HERO);
    expect(u.kept.find((k) => k.id === HERO)).toMatchObject({
      newer: true,
      reason: expect.stringContaining(`${v}, newer than the ${committed.version}`)
    });
    const refused = await s.apply({ operations: [{ type: 'theme.refresh', definitionIds: [HERO] }] }, { label: 'Update theme components' });
    expect(refused.ok).toBe(false);
    expect((await s.apply({ operations: [{ type: 'theme.refresh' }] }, { label: 'Update theme components' })).ok).toBe(true);
    expect(JSON.stringify(s.state.components[HERO])).toBe(before);
    expect(s.state.themeLock.components[HERO].version).toBe(v);
  });

  it('still offers a changed definition from the same release (#5354)', async () => {
    const state = outdated((s) => {
      s.themeLock.components['foundation.hero.centered'].version = getTheme('foundation').version;
    });
    expect(themeUpdates(state).available.map((x) => x.id)).toContain('foundation.hero.centered');
  });

  it('moves the locked pack version only when the whole set is current', async () => {
    const state = outdated((s) => {
      s.themeLock.theme.version = '0.0.1';
    });
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(next.themeLock.theme.version).toBe(getTheme('foundation').version);
    const partial = outdated((s) => {
      s.themeLock.theme.version = '0.0.1';
      s.components['foundation.faq.list'].name = 'Hand edited';
    });
    const { state: held } = applyOperations(partial, [{ type: 'theme.refresh' }]);
    expect(held.themeLock.theme.version).toBe('0.0.1');
  });

  it('leaves every project-owned document byte-identical', async () => {
    const state = outdated((s) => {
      nest(ownDesign(s), 'foundation.faq.list');
    });
    const fork = Object.values(state.components).find((d) => d.owner === 'project' && d.kind === 'managed')!;
    const before = JSON.stringify(fork);
    const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
    expect(JSON.stringify(next.components[fork.id])).toBe(before);
  });

  it('keeps a definition a project component is built on', async () => {
    const state = outdated((s) => {
      nest(ownDesign(s), 'foundation.hero.centered');
    });
    const u = themeUpdates(state);
    expect(u.available.map((x) => x.id)).not.toContain('foundation.hero.centered');
    expect(u.kept.find((k) => k.id === 'foundation.hero.centered')?.reason).toMatch(/built on/);
  });

  it('keeps a definition whose new version drops something placements use', async () => {
    const state = outdated((s) => {
      const hero = s.components['foundation.hero.centered'];
      hero.parts.retired = { nodeId: 'root', label: 'Retired part' };
      s.themeLock.components[hero.id].hash = definitionHash(hero);
    });
    const kept = themeUpdates(state).kept.find((k) => k.id === 'foundation.hero.centered');
    expect(kept?.reason).toMatch(/part "retired"/);
  });

  describe('values placements show from the installed version (#5355)', () => {
    type Prop = ComponentDefinition['properties'][string];
    /** The placements of a definition on pages and in the shell. */
    const placed = (s: ProjectState, id: string) =>
      [...Object.values(s.pages), s.site.shell.header, s.site.shell.footer].flatMap((t) =>
        Object.values(t.nodes).filter((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === id)
      );
    const shown = (s: ProjectState, n: InstanceNode) => ({
      props: resolveInstanceProps(s.components[n.definitionId], n, { state: s }),
      variants: n.variants
    });
    /**
     * An installed hero, questions list and header whose defaults the current versions change: the hero's heading text,
     * its tone and a heading level that follows the tone; the questions' item question; the header's stickiness.
     */
    function olderDefaults(s: ProjectState) {
      const hero = s.components['foundation.hero.centered'];
      hero.properties.heading.default = 'Older heading';
      hero.variantAxes!.tone.default = 'muted';
      (hero.properties.headingLevel as Prop).conditionalDefaults = [{ when: { axis: 'tone', equals: 'muted' }, value: 'h3' }];
      const faq = s.components['foundation.faq.list'];
      (faq.properties.items as Extract<Prop, { type: 'list' }>).fields.question.default = 'Older question?';
      const header = s.components['foundation.shell.header'];
      header.properties.sticky.default = false;
      for (const d of [hero, faq, header]) s.themeLock.components[d.id].hash = definitionHash(d);
      const [heroAt] = placed(s, hero.id);
      delete heroAt.props.heading;
      delete heroAt.props.headingLevel;
      delete heroAt.variants;
      const [faqAt] = placed(s, faq.id);
      const items = structuredClone(current(faq.id).properties.items.default) as Array<Record<string, unknown>>;
      delete items[0].question;
      faqAt.props.items = items;
      for (const h of placed(s, header.id)) delete h.props.sticky;
    }

    it('keeps each property, item field, variant and conditional default a placement inherits', () => {
      const state = installed();
      olderDefaults(state);
      const ids = ['foundation.hero.centered', 'foundation.faq.list', 'foundation.shell.header'];
      expect(themeUpdates(state).available.map((u) => u.id)).toEqual(expect.arrayContaining(ids));
      const before = ids.flatMap((id) => placed(state, id)).map((n) => shown(state, n));
      expect(before[0].props).toMatchObject({ heading: 'Older heading', headingLevel: 'h3' });
      const { state: next } = applyOperations(state, [{ type: 'theme.refresh' }]);
      for (const id of ids) expect(definitionHash(next.components[id])).toBe(definitionHash(current(id)));
      // Every placement shows what it did, the hero's tone now chosen as its own.
      expect(ids.flatMap((id) => placed(next, id)).map((n) => shown(next, n).props)).toEqual(before.map((b) => b.props));
      const [hero] = placed(next, 'foundation.hero.centered');
      expect(hero.props).toMatchObject({ heading: 'Older heading', headingLevel: 'h3' });
      expect(hero.variants).toEqual({ tone: 'muted' });
      const [faq] = placed(next, 'foundation.faq.list');
      expect((faq.props.items as Array<Record<string, unknown>>)[0].question).toBe('Older question?');
      // A field it set itself, and a default the new version shares, stay as they were.
      expect((faq.props.items as Array<Record<string, unknown>>)[1]).toEqual(
        (current('foundation.faq.list').properties.items.default as unknown[])[1]
      );
      expect(Object.hasOwn(hero.props, 'eyebrow')).toBe(false);
      for (const h of placed(next, 'foundation.shell.header')) expect(h.props.sticky).toBe(false);
      expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
    });

    it('settles conditional defaults in the order they read each other, keeping only what would change', () => {
      const theme = getTheme('foundation');
      const at = theme.components.findIndex((c) => c.id === 'foundation.hero.centered');
      const released = theme.components[at];
      const levels = [
        { value: 'h2', label: 'H2' },
        { value: 'h3', label: 'H3' },
        { value: 'h4', label: 'H4' }
      ];
      /** The hero with a level that follows `compact`, which follows `enabled`: declared in that order, readers first. */
      const chained = (def: ComponentDefinition, enabled: boolean, level: [string, string]) => {
        const d = structuredClone(def);
        d.properties.level = {
          type: 'enum',
          label: 'Level',
          options: levels,
          default: level[0],
          conditionalDefaults: [{ when: { prop: 'compact', equals: true }, value: level[1] }]
        } as Prop;
        d.properties.compact = {
          type: 'boolean',
          label: 'Compact',
          default: false,
          conditionalDefaults: [{ when: { prop: 'enabled', equals: true }, value: true }]
        } as Prop;
        d.properties.enabled = { type: 'boolean', label: 'Enabled', default: enabled } as Prop;
        return d;
      };
      try {
        // Installed: enabled, so compact, so an H3. Released: not enabled by default, and a compact hero is an H4.
        theme.components[at] = chained(released, false, ['h3', 'h4']);
        const state = installed();
        const hero = chained(released, true, ['h2', 'h3']);
        hero.description = 'An older description';
        state.components[hero.id] = hero;
        state.themeLock.components[hero.id].hash = definitionHash(hero);
        const [at0] = placed(state, hero.id);
        expect(shown(state, at0).props).toMatchObject({ enabled: true, compact: true, level: 'h3' });
        const { state: next } = applyOperations(state, [{ type: 'theme.refresh', definitionIds: [hero.id] }]);
        const [after] = placed(next, hero.id);
        expect(next.components[hero.id].description).toBe(released.description);
        // Keeping `enabled` keeps `compact` as it was, so only the level the new rule would change is stored.
        expect(after.props.enabled).toBe(true);
        expect(Object.hasOwn(after.props, 'compact')).toBe(false);
        expect(after.props.level).toBe('h3');
        expect(shown(next, after).props).toMatchObject({ enabled: true, compact: true, level: 'h3' });
      } finally {
        theme.components[at] = released;
      }
    });

    it('holds a list connected to a collection only where a field its rows show from the definition changes', () => {
      const state = applyOperations(createStarterState('business', 'Team', false), [
        {
          type: 'collection.create',
          collectionId: 'team',
          kind: 'structured',
          singularName: 'Team member',
          hasBody: false,
          pages: { detail: false, archive: false },
          fields: { role: { type: 'string', label: 'Role' } }
        },
        { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana', draft: false, values: { role: 'Architect' } }
      ]).state;
      type Fields = Record<string, { type: 'string'; label: string; default: string; sampleDefault?: true }>;
      const team = (fields: Fields) =>
        ({
          id: 'foundation.team.test',
          name: 'Team',
          properties: { people: { type: 'list', label: 'People', itemLabel: 'Person', titleField: 'name', fields, default: [] } },
          parts: {}
        }) as unknown as ComponentDefinition;
      const fields: Fields = {
        name: { type: 'string', label: 'Name', default: 'Name' },
        role: { type: 'string', label: 'Role', default: 'Role' },
        note: { type: 'string', label: 'Note', default: 'Unmapped' },
        blurb: { type: 'string', label: 'Blurb', default: 'Sample words', sampleDefault: true }
      };
      const node = {
        id: 'n_team',
        kind: 'instance',
        definitionId: 'foundation.team.test',
        props: {},
        listSources: { people: { query: { collectionId: 'team' }, fields: { name: 'title', role: 'field.role' } } }
      } as unknown as InstanceNode;
      const held = (next: Fields) => inheritedValues(state, node, team(fields), team(next), 'Home').conflicts;
      // A field the map fills, sample copy reworded, or the fields in another order: every row shows the same.
      expect(held({ ...fields, role: { ...fields.role, default: 'Job' }, name: { ...fields.name, default: 'Who' } })).toEqual([]);
      expect(held({ ...fields, blurb: { ...fields.blurb, default: 'Other sample words' } })).toEqual([]);
      expect(held(Object.fromEntries(Object.entries(fields).reverse()))).toEqual([]);
      // A field no entry fills shows its default on every row.
      expect(held({ ...fields, note: { ...fields.note, default: 'Changed' } })).toEqual([
        'Home: Team shows the entries of its “People” list with values from defaults the new version changes.'
      ]);
      expect(held({ ...fields, blurb: { type: 'string', label: 'Blurb', default: 'Sample words' } })).toHaveLength(1);
      // Sample copy shows as nothing, the same as an empty default; and a query that takes no entry shows no row.
      expect(held({ ...fields, blurb: { type: 'string', label: 'Blurb', default: '' } })).toEqual([]);
      const none = { ...node, listSources: { people: { ...node.listSources!.people, query: { collectionId: 'team', limit: 0 } } } };
      expect(
        inheritedValues(state, none, team(fields), team({ ...fields, note: { ...fields.note, default: 'Changed' } }), 'Home').conflicts
      ).toEqual([]);
    });

    it('leaves a placement that set its own values untouched', () => {
      const state = installed();
      olderDefaults(state);
      const [hero] = placed(state, 'foundation.hero.centered');
      hero.props.heading = 'My heading';
      hero.props.headingLevel = 'h2';
      hero.variants = { tone: 'inverse' };
      const before = JSON.stringify(hero);
      const { state: next } = applyOperations(state, [{ type: 'theme.refresh', definitionIds: ['foundation.hero.centered'] }]);
      expect(definitionHash(next.components['foundation.hero.centered'])).toBe(definitionHash(current('foundation.hero.centered')));
      expect(JSON.stringify(placed(next, 'foundation.hero.centered')[0])).toBe(before);
    });

    it('holds an update whose new version cannot take a value a placement inherits, naming it', () => {
      const state = installed();
      const hero = state.components['foundation.hero.centered'];
      const level = hero.properties.headingLevel as Extract<Prop, { type: 'enum' }>;
      level.options = [...level.options, { value: 'h7', label: 'H7' }];
      level.default = 'h7';
      state.themeLock.components[hero.id].hash = definitionHash(hero);
      delete placed(state, hero.id)[0].props.headingLevel;
      expect(themeUpdates(state).kept.find((k) => k.id === hero.id)?.reason).toMatch(/Heading level: must be one of/);
      expect(() => applyOperations(state, [{ type: 'theme.refresh', definitionIds: [hero.id] }])).toThrow(/cannot be updated/);
    });

    it('holds an update that changes the default a placement shows from a value only the site knows', () => {
      const state = installed();
      const hero = state.components['foundation.hero.centered'];
      (hero.properties.headingLevel as Prop).conditionalDefaults = [{ when: { axis: 'tone', equals: 'muted' }, value: 'h3' }];
      state.themeLock.components[hero.id].hash = definitionHash(hero);
      const [at] = placed(state, hero.id);
      delete at.props.headingLevel;
      // A tone read where the site runs (as a collection layout's entry field is): which heading level shows is known only there.
      at.variants = { tone: { $prop: 'tone' } } as never;
      expect(themeUpdates(state).kept.find((k) => k.id === hero.id)?.reason).toMatch(/Heading level.* the site decides/);
    });

    it('is undone through a session, back to the values each placement stored', async () => {
      const dir = tempDir();
      const start = installed();
      olderDefaults(start);
      const s = await ProjectSession.create(dir, start);
      open.push(s);
      const stored = (st: ProjectState) =>
        Object.fromEntries(
          ['foundation.hero.centered', 'foundation.faq.list', 'foundation.shell.header'].map((id) => [
            id,
            placed(st, id).map((n) => JSON.stringify({ props: n.props, variants: n.variants }))
          ])
        );
      const before = stored(s.state);
      expect((await s.apply({ operations: [{ type: 'theme.refresh' }] }, { label: 'Update theme components' })).ok).toBe(true);
      const after = stored(s.state);
      for (const id of Object.keys(before)) expect(after[id], id).not.toEqual(before[id]);
      expect((await s.undo()).ok).toBe(true);
      expect(stored(s.state)).toEqual(before);
    });
  });

  it('is undoable through a session, and reaches the disk through the journal', async () => {
    const dir = tempDir();
    const s = await ProjectSession.create(dir, installed());
    open.push(s);
    const rel = 'siteorigin/components/foundation.hero.centered/component.json';
    const hero = read(dir, rel);
    hero.description = 'An older description';
    const lock = read(dir, 'siteorigin/theme-lock.json');
    lock.components[hero.id].hash = definitionHash(hero);
    write(dir, rel, hero);
    write(dir, 'siteorigin/theme-lock.json', lock);
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(themeUpdates(s.state).available.map((u) => u.id)).toContain(hero.id);
    expect((await s.apply({ operations: [{ type: 'theme.refresh' }] }, { label: 'Update theme components' })).ok).toBe(true);
    expect(read(dir, rel).description).toBe(current(hero.id).description);
    expect((await s.undo()).ok).toBe(true);
    expect(read(dir, rel).description).toBe('An older description');
  });
});
