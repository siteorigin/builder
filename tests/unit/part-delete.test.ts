import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ElementRef, ImageValue, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { P, item, prop, type ComponentSpec } from '@catalogue/dsl';
import { makeInstance } from '@engine/install';
import { codePartField } from '@generator/code-part-field';
import { generateProject } from '@generator/index';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';

/*
 * Deleting one optional part of a placed section from the canvas (#3356): what it empties, what it refuses and why, and
 * the code component markup it reads to know the part goes.
 */

let session: ProjectSession;
const opening = 'opening#parts';
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) => session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh),
    undo: () => session.undo().then(refresh),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  pageId: string | null;
  definitionMode: unknown;
  mode: string;
  toasts: Array<{ text: string; kind: string; action?: unknown }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
const actions = (await load('../../src/renderer/src/lib/actions')) as { deleteLayers: () => Promise<void>; deletePart: (ref: ElementRef) => Promise<void> };
const parts = (await load('../../src/renderer/src/lib/part-delete')) as { partDeletable: (s: EditorState, ref: ElementRef) => boolean; partDelete: (s: EditorState, ref: ElementRef) => { why?: string } | null };

function refresh<T>(r: T): T {
  store.setState({ snapshot: { state: session.state, revision: session.revision, history: session.historyInfo(), workspaceKey: opening, aiBusy: false, dir: 'project' } as unknown as ProjectSnapshot });
  return r;
}

const NO_IMAGE: ImageValue = { assetId: null, alt: '' };
/** A design with an optional text, a button, rows with optional fields, and parts no one property takes away. */
function cardDesign(): ComponentDefinition {
  const spec: ComponentSpec = {
    componentId: 'test.cards',
    name: 'Cards',
    category: 'content',
    tags: [],
    icon: 'sparkles',
    description: '',
    properties: {
      eyebrow: P.str('Eyebrow', 'Kind words'),
      heading: P.str('Heading', 'What clients say'),
      bare: P.str('Tagline', 'Always here'),
      badge: P.str('Badge', 'New'),
      note: P.str('Note', 'Beside the badge'),
      cta: P.str('Button label', 'Book'),
      ctaLink: P.link('Button link', { type: 'url', target: 'https://example.com' }),
      items: P.list('Testimonials', 'Testimonial', { quote: P.str('Quote', 'Words', { required: true } as never), role: P.str('Role', 'Owner') }, [
        { quote: 'One', role: 'Owner' },
        { quote: 'Two', role: 'Baker' }
      ])
    },
    parts: {},
    build: (b) =>
      b.el('root', 'section', {}, [
        b.el('kicker', 'div', { when: prop('eyebrow') }, [b.text('eyebrow', 'p', prop('eyebrow'))]),
        b.text('heading', 'h2', prop('heading'), { when: prop('heading') }),
        b.text('bare', 'p', prop('bare')),
        b.text('badge', 'p', prop('badge'), { when: prop('badge') }),
        b.text('note', 'p', prop('note'), { when: prop('badge') }),
        b.link('cta', prop('ctaLink'), prop('cta'), 'primary', { when: prop('cta') }),
        b.text('fixed', 'p', 'Written in the design'),
        b.repeat('rows', 'items', [b.el('row', 'article', {}, [b.text('quote', 'blockquote', item('quote')), b.text('role', 'span', item('role'), { when: item('role') })])])
      ])
  };
  return { ...FOUNDATION_AUTHOR.managed(spec), owner: 'project' as const };
}

let placed: Record<'cards' | 'quotes' | 'hero', InstanceNode>;
function project(): ProjectState {
  const s = createStarterState('blank', 'Parts', false);
  const cards = cardDesign();
  s.components[cards.id] = cards;
  const foundation = (id: string) => {
    const def = structuredClone(findTheme('foundation')!.components.find((c) => c.componentId === id)!);
    s.components[def.id] = def;
    return def;
  };
  placed = { cards: makeInstance(cards, { eyebrow: 'Kind words from us' }), quotes: makeInstance(foundation('testimonials.grid'), { heading: 'What they say' }), hero: makeInstance(foundation('hero.centered'), { eyebrow: 'Studio', primaryLabel: 'Book', primaryLink: { type: 'url', target: 'https://example.com' } }) };
  const page = s.pages[s.site.homePageId];
  for (const n of Object.values(placed)) {
    page.nodes[n.id] = n;
    page.rootIds.push(n.id);
  }
  return s;
}

const dirs: string[] = [];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-part-delete-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, project());
  store.setState({ toasts: [], selection: null, layerSet: null, pageId: session.state.site.homePageId, definitionMode: null, mode: 'edit' });
  refresh(null);
});
afterEach(async () => {
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const home = (): OwnerRef => ({ kind: 'page', id: session.state.site.homePageId });
const nodeOf = (k: keyof typeof placed) => session.state.pages[session.state.site.homePageId].nodes[placed[k].id] as InstanceNode;
const defOf = (k: keyof typeof placed) => session.state.components[placed[k].definitionId];
const part = (k: keyof typeof placed, nodeId: string, itemIndex?: number): ElementRef => {
  const code = defOf(k).kind === 'code';
  const items = nodeOf(k).props.items as Array<{ id: string }>;
  return { owner: home(), instancePath: [placed[k].id], nodeId: code ? defOf(k).parts[nodeId].nodeId : nodeId, ...(code ? { partId: nodeId } : {}), ...(itemIndex !== undefined ? { itemPath: [items[itemIndex].id] } : {}) };
};
const lastToast = () => store.getState().toasts.at(-1);
const offered = (ref: ElementRef) => parts.partDeletable(store.getState(), ref);
/** ⌫ on a selected part. */
async function backspace(ref: ElementRef) {
  store.setState({ selection: ref });
  await actions.deleteLayers();
}
/** Nothing is written, and the reason is said. */
async function refused(ref: ElementRef, why: RegExp) {
  expect(offered(ref)).toBe(false);
  const before = session.revision;
  await backspace(ref);
  expect(session.revision).toBe(before);
  expect(lastToast()?.text).toMatch(why);
}

describe('deleting an optional part of a placed section (#3356)', () => {
  it('empties the property, as one change Undo takes back, and selects the section', async () => {
    const ref = part('cards', 'eyebrow');
    expect(offered(ref)).toBe(true);
    const entries = session.historyInfo().entries.length;
    await backspace(ref);
    // Empty, not reset: the component's own default would come back.
    expect(nodeOf('cards').props.eyebrow).toBe('');
    expect(session.historyInfo().entries).toHaveLength(entries + 1);
    expect(session.historyInfo().entries.at(-1)?.label).toMatch(/^Delete .+ on Home$/);
    expect(lastToast()).toMatchObject({ kind: 'info' });
    expect(store.getState().selection).toEqual({ owner: home(), instancePath: [], nodeId: placed.cards.id });
    expect(offered(ref)).toBe(false);
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props.eyebrow).toBe('Kind words from us');
  });

  it('leaves the part out of the exported site', async () => {
    const page = () => [...generateProject(session.state)].filter(([p]) => p.endsWith('+page.svelte')).map(([, s]) => s).join('\n');
    expect(page()).toContain('Kind words from us');
    await backspace(part('cards', 'eyebrow'));
    expect(page()).not.toContain('Kind words from us');
  });

  it('takes a button by its label, and keeps its link for when it is filled in again', async () => {
    await backspace(part('cards', 'cta'));
    expect(nodeOf('cards').props.cta).toBe('');
    expect(nodeOf('cards').props).not.toHaveProperty('ctaLink');
    // A value the placement never had of its own is gone again after Undo: it follows the component's default.
    await session.undo();
    refresh(null);
    expect(nodeOf('cards').props).not.toHaveProperty('cta');
  });

  it('takes one list item’s field alone, and names the row in History', async () => {
    const ref = part('cards', 'role', 1);
    expect(offered(ref)).toBe(true);
    await backspace(ref);
    expect((nodeOf('cards').props.items as Array<{ role: string }>).map((i) => i.role)).toEqual(['Owner', '']);
    expect(session.historyInfo().entries.at(-1)?.label).toMatch(/^Delete Role of .* in Testimonials/);
    // Without the row it is in, it would be every row's.
    await refused(part('cards', 'role'), /once for each testimonial/);
  });

  it('says why a required property’s part, and one that is the design’s, stay', async () => {
    await refused(part('cards', 'quote', 0), /^Quote is required/);
    await refused(part('quotes', 'quote', 1), /^Quote is required/);
    await refused(part('cards', 'fixed'), /part of the component’s design/);
    // Shown whatever the property holds: emptied, it would leave an empty element.
    await refused(part('cards', 'bare'), /part of the component’s design/);
    // The note beside it would go with the badge.
    await refused(part('cards', 'badge'), /part of the component’s design/);
    await refused(part('quotes', 'grid'), /part of the component’s design/);
  });

  it('takes a theme’s code component’s part, which has no element in the project', async () => {
    for (const [k, id, name] of [['quotes', 'heading', 'heading'], ['hero', 'eyebrow', 'eyebrow'], ['hero', 'action', 'primaryLabel']] as const) {
      expect(nodeOf(k).props[name]).toBeTruthy();
      expect(offered(part(k, id))).toBe(true);
      await backspace(part(k, id));
      expect(nodeOf(k).props[name]).toBe('');
    }
  });

  it('is held back by a lock, Content mode and a read-only project, saying why', async () => {
    const ref = part('cards', 'heading');
    const snap = store.getState().snapshot!;
    store.setState({ snapshot: { ...snap, readOnly: { reason: 'Opened read-only' } } as unknown as ProjectSnapshot });
    await refused(ref, /^Opened read-only$/);
    store.setState({ snapshot: { ...snap, readOnly: { reason: 'Copy only', copyOnly: { props: { [placed.cards.definitionId]: ['heading'] } } } } as unknown as ProjectSnapshot });
    await refused(ref, /^Copy only$/);
    store.setState({ snapshot: { ...snap, state: { ...snap.state, manifest: { ...snap.state.manifest, editingMode: 'content' } } } as ProjectSnapshot });
    await refused(ref, /Content mode protects/);
    refresh(null);
    await session.apply({ operations: [{ type: 'node.setLocked', owner: home(), nodeId: placed.cards.id, locked: true }] }, { label: 'Lock', source: 'user' });
    refresh(null);
    await refused(ref, /is locked/);
  });

  it('changes nothing of a list connected to a collection since its menu opened', async () => {
    const ref = part('cards', 'role', 0);
    expect(offered(ref)).toBe(true);
    const snap = store.getState().snapshot!;
    const state = structuredClone(snap.state);
    (state.pages[state.site.homePageId].nodes[placed.cards.id] as InstanceNode).listSources = { items: { collection: 'posts', map: {} } } as never;
    store.setState({ snapshot: { ...snap, state } });
    const before = session.revision;
    await actions.deletePart(ref);
    expect(session.revision).toBe(before);
    expect(lastToast()?.text).toMatch(/comes from an entry/);
  });
});

describe('the field a code component’s part shows (codePartField)', () => {
  const read = (markup: string, extra: Partial<ComponentDefinition> = {}) =>
    codePartField(
      {
        ...defOf('hero'),
        properties: { badge: P.str('Badge', 'New'), link: P.link('Link'), image: P.image('Image', NO_IMAGE) },
        parts: { root: { nodeId: 'root', label: 'Root', styleControls: [] }, badge: { nodeId: 'badge', label: 'Badge', styleControls: [] } },
        source: `<script>\n\timport SoImage from '../runtime/Image.svelte';\n\tlet { badge, so_o, so_text } = $props();\n\tconst a = 1 < 2;\n</script>\n<section class={so_o?.root}>${markup}</section>\n<style>p > a { color: red }</style>`,
        ...extra
      } as ComponentDefinition,
      'badge'
    );
  const p = `<p class={['b', so_o?.badge]} data-so-text={so_text?.('badge')}>{badge}</p>`;
  const shown = { binding: { $prop: 'badge' } };

  it('goes when it is alone in a block that tests the field', () => {
    for (const cond of ['has(badge)', 'badge', 'has(link) && has(badge)', 'badge?.trim()']) expect(read(`{#if ${cond}}${p}{/if}`), cond).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(badge)}\n\t<div>\n\t\t${p}\n\t</div>\n{/if}`)).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(badge)}<p data-so-part="badge"><span data-so-text={so_text?.('badge')}>{badge}</span></p>{/if}`)).toEqual({ ...shown, goes: true });
    expect(read(`{#if has(image)}<SoImage {image} class={so_o?.badge} />{/if}`)).toEqual({ binding: { $prop: 'image' }, goes: true });
  });

  it('stays when emptying the field would leave it, show something else, or take something with it', () => {
    for (const markup of [p, `{#if has(link)}${p}{/if}`, `{#if has(badge) || has(link)}${p}{/if}`, `{#if !has(badge)}${p}{/if}`, `{#if has(badge)}${p}{:else}<i>None</i>{/if}`, `{#if has(badge)}${p}<a href="/x">Book</a>{/if}`, `{#if has(badge)}${p}{/if}{#if has(badge) && has(link)}<a href="/x">Book</a>{/if}`, `{#if has(badge)}${p}{/if}${p}`])
      expect(read(markup), markup).toEqual({ ...shown, goes: false });
    // An empty picture is still a value.
    expect(read(`{#if image}<SoImage {image} class={so_o?.badge} />{/if}`)).toMatchObject({ goes: false });
  });

  it('is none for a part showing several fields, or markup that can’t be read', () => {
    expect(read(`<div class={so_o?.badge}>${p}<i>x</i></div>`.replace("so_o?.badge]} data", "so_o?.other]} data"))).toBeNull();
    expect(read(`{#if has(badge)}<p {...rest} class={so_o?.badge} data-so-text={so_text?.('badge')}>{badge}</p>{/if}`)).toBeNull();
    expect(read(`{#if has(badge)}${p}`)).toBeNull();
  });
});
