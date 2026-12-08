/**
 * The content carousel and the expandable section Insert offers among its elements (#4233): a bulleted list marked as
 * a carousel with empty slides that take any elements, and a disclosure with an editable title and a body that takes
 * any elements. Each goes in as one change, passes validation and Project health with nothing new to report, takes
 * more slides or more sections beside it without retagging by hand, and exports as the hand-built equivalent does.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { ElementNode, IconNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { isCarouselTrack } from '@engine/card-links';
import { findParent } from '@engine/tree';
import { BASICS, basicHay, basicSpec, searchItems } from '@shared/insert-search';
import { insertOps, insertSelection } from '@shared/insert-at';
import { SLIDE_WIDTHS } from '@shared/element-stubs';
import { healthDiagnostics } from '../../src/renderer/src/lib/sample-review';
import { removeRendered, serverHtml } from './generated-site';

afterAll(() => removeRendered());

const SECTION = 'n_section01';

/** A blank site whose Home holds one Section with a heading, ready to take more in its content. */
function blank(): { s: ProjectState; owner: OwnerRef } {
  const s = createStarterState('blank', 'Test Studio', false);
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const ops: EditOperation[] = [
    { type: 'node.insert', newNodeId: SECTION, owner, parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive: 'heading', text: 'Our work' }
  ];
  return { s: applyOperations(s, ops).state, owner };
}

const byId = Object.fromEntries(BASICS.map((b) => [b.id, b]));
const nodes = (s: ProjectState) => s.pages[s.site.homePageId].nodes;
const at = (owner: OwnerRef) => ({ owner, parentId: SECTION, slot: 'content' });

/** Inserts what an Insert tile adds, as Insert sends it, and gives back the state and the inserted node's ID. */
function insertTile(s: ProjectState, owner: OwnerRef, id: string, named: string) {
  const ops = insertOps(at(owner), basicSpec(byId[id]), 'element', named);
  return { s: applyOperations(s, ops).state, ops };
}

/** What validation and Project health say about a project, by code and node, at warning level and above. */
function findings(s: ProjectState): string[] {
  const all: Diagnostic[] = healthDiagnostics(s, validateState(s), []);
  return all.filter((d) => d.severity === 'error' || d.severity === 'warning').map((d) => `${d.code} ${d.nodeId ?? ''}`.trim());
}
const added = (before: ProjectState, after: ProjectState) => {
  const was = new Set(findings(before));
  return findings(after).filter((f) => !was.has(f));
};

/** Fills a container with a heading, a paragraph, a picture with its alt text and a linked button. */
function fill(s: ProjectState, owner: OwnerRef, parentId: string, tag: string): ProjectState {
  s.assets.assets.as_dawn ??= {
    id: 'as_dawn',
    name: 'Dawn',
    file: 'static/media/dawn.jpg',
    mime: 'image/jpeg',
    bytes: 1,
    width: 800,
    height: 600,
    hash: 'd',
    kind: 'image',
    createdAt: ''
  } as never;
  const image = `n_img${tag}`;
  const button = `n_btn${tag}`;
  return applyOperations(s, [
    { type: 'node.insert', owner, parentId, primitive: 'heading', text: `Heading ${tag}` },
    { type: 'node.insert', owner, parentId, primitive: 'paragraph', text: `Words ${tag}` },
    { type: 'node.insert', newNodeId: image, owner, parentId, primitive: 'image' },
    { type: 'node.setContent', owner, nodeId: image, field: 'image', value: { assetId: 'as_dawn', alt: `Picture ${tag}` } },
    { type: 'node.insert', newNodeId: button, owner, parentId, primitive: 'button', text: `Go ${tag}` },
    { type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'url', target: 'https://example.com/' } }
  ]).state;
}

describe('Insert → Elements', () => {
  const items = BASICS.map((b) => ({ ...b, hay: basicHay(b) }));
  const found = (q: string) => searchItems(items, q).map((b) => b.id);

  it('finds the content carousel by carousel, slider and slides', () => {
    for (const q of ['carousel', 'slider', 'slides']) expect(found(q), q).toContain('carousel');
    expect(basicSpec(byId.carousel)).toEqual({ primitive: 'carousel' });
  });

  it('finds the expandable section by accordion, expandable, disclosure, toggle and details', () => {
    for (const q of ['accordion', 'expandable', 'disclosure', 'toggle', 'details']) expect(found(q), q).toContain('expandable');
    expect(basicSpec(byId.expandable)).toEqual({ primitive: 'expandable' });
  });

  it('compares Project health findings that do report a new problem', () => {
    // The check the tests below rely on: an unlinked button is a new warning.
    const { s: start, owner } = blank();
    const after = applyOperations(start, [{ type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive: 'button' }]).state;
    expect(added(start, after).some((f) => f.startsWith('BUTTON_UNLINKED'))).toBe(true);
  });

  it('sends operations that validate, for people and the assistant alike', () => {
    for (const primitive of ['carousel', 'expandable'] as const)
      expect(validateOperation({ type: 'node.insert', owner: { kind: 'page', id: 'p' }, primitive }).ok, primitive).toBe(true);
    expect(
      validateOperation({ type: 'node.insert', owner: { kind: 'page', id: 'p' }, primitive: 'expandable', text: 'Opening hours' }).ok
    ).toBe(true);
  });
});

describe('a content carousel', () => {
  it('is a bulleted list marked as a carousel, with three empty slides that each take any elements', () => {
    const { s: start, owner } = blank();
    const { s, ops } = insertTile(start, owner, 'carousel', 'n_carousel1');
    // Insert selects the carousel itself, not its first slide.
    expect(insertSelection(ops, 'n_carousel1')).toBe('n_carousel1');
    const track = nodes(s).n_carousel1 as ElementNode;
    expect(track).toMatchObject({ kind: 'element', tag: 'ul', carousel: true, name: 'Carousel' });
    expect(isCarouselTrack(track)).toBe(true);
    expect(track.styles?.base).toMatchObject({ layout: 'row', wrap: false });
    expect(track.children).toHaveLength(3);
    // Most of the list on phones and under half from tablets up: three slides never all fit.
    expect(SLIDE_WIDTHS).toEqual({ base: { width: '85%' }, tablet: { width: '45%' } });
    const slides = track.children.map((id) => nodes(s)[id] as ElementNode);
    slides.forEach((slide, i) => {
      expect(slide).toMatchObject({ kind: 'element', tag: 'li', name: `Slide ${i + 1}`, children: [] });
      // Wide enough that three empty slides already scroll, so the carousel shows its buttons from the start.
      expect(slide.styles?.base).toMatchObject({ layout: 'stack', ...SLIDE_WIDTHS.base });
      expect(slide.styles?.tablet).toMatchObject(SLIDE_WIDTHS.tablet);
      // How it starts, not a change of the author's (#4172).
      expect(slide.startStyles).toEqual(slide.styles);
    });
    expect(added(start, s)).toEqual([]);
    // Any element fills a slide, with nothing new to report.
    let filled = s;
    slides.forEach((slide, i) => (filled = fill(filled, owner, slide.id, String(i))));
    expect(added(start, filled)).toEqual([]);
  });

  it('takes another slide from the Inspector as a list item, with nothing to retag', () => {
    const { s: start, owner } = blank();
    const { s } = insertTile(start, owner, 'carousel', 'n_carousel1');
    const ops = insertOps({ owner, parentId: 'n_carousel1' }, { primitive: 'stack', slide: 'Slide 4' }, 'element', 'n_slide0004');
    // What is selected once it lands is the new slide, ready to be filled.
    expect(insertSelection(ops, 'n_slide0004')).toBe('n_slide0004');
    const after = applyOperations(s, ops).state;
    const track = nodes(after).n_carousel1 as ElementNode;
    expect(track.children).toHaveLength(4);
    expect(track.children[3]).toBe('n_slide0004');
    const slide = nodes(after).n_slide0004 as ElementNode;
    expect(slide).toMatchObject({ kind: 'element', tag: 'li', name: 'Slide 4' });
    expect(slide.styles?.base).toMatchObject({ layout: 'stack', ...SLIDE_WIDTHS.base });
    expect(slide.styles?.tablet).toMatchObject(SLIDE_WIDTHS.tablet);
    expect(slide.startStyles).toEqual(slide.styles);
    expect(added(start, fill(after, owner, 'n_slide0004', '4'))).toEqual([]);
  });

  it('exports its slides inside the carousel helper, with the editor’s own frames left out', async () => {
    const { s: start, owner } = blank();
    let { s } = insertTile(start, owner, 'carousel', 'n_carousel1');
    const slides = (nodes(s).n_carousel1 as ElementNode).children;
    slides.forEach((id, i) => (s = fill(s, owner, id, String(i))));
    const files = generateProject(s);
    const page = files.get(pageFile(s.pages[s.site.homePageId])) ?? '';
    expect(page).toContain('<SoCarousel');
    const html = (await serverHtml(files, 'content-carousel-')).replace(/<!--[\s\S]*?-->/g, '');
    const list = html.match(/<ul\b[^>]*>([\s\S]*?)<\/ul>/)?.[0] ?? '';
    expect(list.match(/<li\b/g)).toHaveLength(3);
    for (const i of ['0', '1', '2']) expect(list).toContain(`Heading ${i}`);
    expect(html).not.toContain('data-so-');
  });
});

describe('an expandable section', () => {
  it('is a details element whose title is editable text and whose body takes any elements', () => {
    const { s: start, owner } = blank();
    const { s, ops } = insertTile(start, owner, 'expandable', 'n_details01');
    expect(insertSelection(ops, 'n_details01')).toBe('n_details01');
    const details = nodes(s).n_details01 as ElementNode;
    expect(details).toMatchObject({ kind: 'element', tag: 'details', name: 'Expandable section' });
    const [summary, body] = details.children.map((id) => nodes(s)[id] as ElementNode);
    expect(summary).toMatchObject({ kind: 'element', tag: 'summary' });
    const [title, icon] = summary.children.map((id) => nodes(s)[id]);
    // Plain text, edited on the canvas as any other words are.
    expect(title).toMatchObject({ kind: 'text', tag: 'span', text: 'More information', name: 'Title' });
    expect((title as TextNode).rich).toBeUndefined();
    // A decorative plus beside it, which a theme may turn while it is open.
    expect(icon).toMatchObject({ kind: 'icon', icon: 'plus' });
    expect((icon as IconNode).ariaLabel).toBeUndefined();
    expect(body).toMatchObject({ kind: 'element', tag: 'div', name: 'Content', children: [] });
    expect(added(start, s)).toEqual([]);
    const filled = fill(s, owner, body.id, 'b');
    expect(added(start, filled)).toEqual([]);
    // Its title is changed like any text.
    const renamed = applyOperations(filled, [{ type: 'node.setContent', owner, nodeId: title.id, field: 'text', value: 'Opening hours' }]);
    expect((nodes(renamed.state)[title.id] as TextNode).text).toBe('Opening hours');
  });

  it('refuses a list or another disclosure inside its title', () => {
    const { s: start, owner } = blank();
    const { s } = insertTile(start, owner, 'expandable', 'n_details01');
    const summary = (nodes(s).n_details01 as ElementNode).children[0];
    for (const primitive of ['carousel', 'expandable'] as const) {
      const after = applyOperations(s, [{ type: 'node.insert', newNodeId: 'n_inside01', owner, parentId: summary, primitive }]).state;
      // Reported on what was put there: the list itself, or the disclosure itself.
      const flagged = validateState(after).filter((d) => d.severity === 'error' && d.message.includes('expandable section’s title'));
      expect(
        flagged.some((d) => d.nodeId === 'n_inside01'),
        primitive
      ).toBe(true);
    }
    // The title's own words and icon are what it holds: nothing to report.
    expect(validateState(s).filter((d) => d.message.includes('expandable section’s title'))).toEqual([]);
  });

  it('starts with the title it is inserted with, or its own for a blank one', () => {
    const { s: start, owner } = blank();
    const r = applyOperations(start, [
      { type: 'node.insert', newNodeId: 'n_details01', owner, parentId: SECTION, slot: 'content', primitive: 'expandable', text: 'Parking' }
    ]);
    const summary = nodes(r.state)[(nodes(r.state).n_details01 as ElementNode).children[0]] as ElementNode;
    expect(nodes(r.state)[summary.children[0]]).toMatchObject({ kind: 'text', text: 'Parking' });
    for (const text of ['', '   ']) {
      const blankTitle = applyOperations(start, [
        { type: 'node.insert', newNodeId: 'n_details02', owner, parentId: SECTION, slot: 'content', primitive: 'expandable', text }
      ]).state;
      const inner = nodes(blankTitle)[(nodes(blankTitle).n_details02 as ElementNode).children[0]] as ElementNode;
      expect(nodes(blankTitle)[inner.children[0]], JSON.stringify(text)).toMatchObject({ text: 'More information' });
    }
  });

  it('takes another section just after it, in the same slot, as an accordion', () => {
    const { s: start, owner } = blank();
    const tile = insertTile(start, owner, 'expandable', 'n_details01');
    // Something after it, so the new one must land between them.
    const s = applyOperations(tile.s, [
      { type: 'node.insert', newNodeId: 'n_after001', owner, parentId: SECTION, slot: 'content', primitive: 'paragraph', text: 'After' }
    ]).state;
    // As the Inspector's Add expandable section after does it: beside this one, never inside it.
    const place = findParent(s.pages[owner.id], 'n_details01')!;
    expect(place).toMatchObject({ parentId: SECTION, slot: 'content' });
    const ops = insertOps(
      { owner, parentId: place.parentId, slot: place.slot, index: place.index + 1 },
      { primitive: 'expandable' },
      'element',
      'n_details02'
    );
    const after = applyOperations(s, ops).state;
    const list = (nodes(after)[SECTION] as { slots: Record<string, string[]> }).slots.content;
    expect(list.slice(-3)).toEqual(['n_details01', 'n_details02', 'n_after001']);
    expect(nodes(after).n_details02).toMatchObject({ tag: 'details' });
    expect(added(start, after)).toEqual([]);
  });

  it('exports as a native disclosure: the title in its summary, the body after it', async () => {
    const { s: start, owner } = blank();
    let { s } = insertTile(start, owner, 'expandable', 'n_details01');
    const details = nodes(s).n_details01 as ElementNode;
    const title = (nodes(s)[details.children[0]] as ElementNode).children[0];
    s = applyOperations(s, [{ type: 'node.setContent', owner, nodeId: title, field: 'text', value: 'Opening hours' }]).state;
    s = fill(s, owner, details.children[1], 'b');
    const html = (await serverHtml(generateProject(s), 'expandable-section-')).replace(/<!--[\s\S]*?-->/g, '');
    expect(html).toMatch(
      /<details\b[^>]*>\s*<summary\b[^>]*>\s*<span\b[^>]*>Opening hours<\/span>\s*<svg\b[^>]*aria-hidden="true"[\s\S]*?<\/svg>\s*<\/summary>\s*<div\b[^>]*>[\s\S]*Heading b[\s\S]*<\/div>\s*<\/details>/
    );
    expect(html).not.toContain('data-so-');
  });
});
