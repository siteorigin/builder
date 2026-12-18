/**
 * The page heading outline (#78): the headings a page renders, in order, with their levels and where each level is
 * chosen, and Project health's review of them (one page title, no missing title, no skipped level).
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, OutlineElement, OutlineNode, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { P } from '@catalogue/dsl';
import {
  FOUNDATION_AUTHOR,
  foundationAs,
  projectDesign,
  registerBeside,
  restorePacks,
  testPack,
  type DesignSpec,
  type ReleaseKind
} from './fixtures/packs';
import { FOOTER, INTRO, TEXT, centeredHero } from './fixtures/heading-outline-designs';
import { applyOperations } from '@pipeline/apply';
import { makeInstance } from '@engine/install';
import { blocksSaving, validateState } from '@pipeline/validate';
import { themeUpdates } from '@engine/theme-updates';
import { definitionHash } from '@shared/definition-hash';
import { headingOutline, pageHeadings } from '@generator/checks';
import { generateProject } from '@generator/index';
import {
  atSetting,
  groupAdvice,
  groupItems,
  groupRule,
  headingLevelOps,
  headingTarget,
  headingWords,
  levelField,
  pageOutline,
  selectionGroup,
  selectionPlace,
  warningPreset
} from '@shared/outline';
import { removeRendered, serverHtml } from './generated-site';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { canLeaveNone } from '@shared/entry-conditions';
import { diagnosticHandoff } from '@shared/seoHandoff';

const { managed } = FOUNDATION_AUTHOR;
afterAll(removeRendered);

/** A centered hero designed with the editor's tree, as Foundation's own: its heading's level is the placement's choice. */
const heroSpec = () => centeredHero('hero.centered');
/** The hero's heading, given by the placement rather than left to a design's default. */
const HERO_HEADING = 'Thoughtful work for people who care about the details';

const fresh = () => createStarterState('business', 'Test Studio', false);
const pageAt = (s: ProjectState, route: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.route === route)!;
const headingWarnings = (s: ProjectState) => validateState(s).filter((d) => d.code.startsWith('HEADING_'));
const own = (s: ProjectState, pageId: string) => headingOutline(s, pageId).filter((h) => h.owner.kind === 'page');
const rows = (s: ProjectState, pageId: string) => own(s, pageId).map((h) => [h.level, h.text]);

/** The project's own design of a spec, added the first time. */
const designOf = (s: ProjectState, spec: DesignSpec) =>
  s.components[FOUNDATION_AUTHOR.definitionId(spec.componentId)] ?? projectDesign(s, spec);

/**
 * The issue's page: the Contact page's introduction followed by a Centered hero. Foundation's sections are code
 * components whose headings SiteOrigin Studio does not read (the Release gap tests below), so the page is made of designs built
 * in the editor: an introduction saying “Let’s talk”, and the hero.
 */
function contactWithHero(s = fresh()) {
  const contact = pageAt(s, '/contact/');
  const owner = { kind: 'page' as const, id: contact.id };
  const intro = designOf(s, INTRO);
  const hero = designOf(s, centeredHero());
  withHeadings(s, contact.id, []);
  const r = applyOperations(s, [
    { type: 'node.insert', owner, definitionId: intro.id, props: { eyebrow: 'Contact', heading: 'Let’s talk' } },
    { type: 'node.insert', owner, definitionId: hero.id, index: 1, props: { heading: HERO_HEADING } }
  ]);
  return { s: r.state, pageId: contact.id, heroId: r.state.pages[contact.id].rootIds[1] };
}

/** The issue's page as the release makes it: the starter's Contact page with Foundation's Centered hero inserted second. */
function releaseContactWithHero() {
  const s = fresh();
  const contact = pageAt(s, '/contact/');
  const r = applyOperations(s, [
    {
      type: 'node.insert',
      owner: { kind: 'page', id: contact.id },
      componentId: 'hero.centered',
      index: 1,
      props: { heading: HERO_HEADING }
    }
  ]);
  return { s: r.state, pageId: contact.id };
}

/** A placement of a design added to a page's own content, last. */
function placeOn(s: ProjectState, pageId: string, spec: DesignSpec, props: Record<string, unknown>) {
  return applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: pageId }, definitionId: designOf(s, spec).id, props }])
    .state;
}

/** A project component with a hand-built tree, installed into the project. */
function projectDef(
  s: ProjectState,
  id: string,
  properties: ComponentDefinition['properties'],
  nodes: GraphNode[],
  extra: Partial<ComponentDefinition> = {}
): ComponentDefinition {
  const def: ComponentDefinition = {
    schemaVersion: 1,
    id,
    componentId: id,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: id,
    description: '',
    category: 'content',
    tags: [],
    properties,
    parts: {},
    tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) },
    ...extra
  };
  s.components[id] = def;
  return def;
}

/** Text nodes placed at the top level of a page, in order. */
function withHeadings(s: ProjectState, pageId: string, nodes: Array<Partial<TextNode> & { id: string }>) {
  const page = s.pages[pageId];
  page.rootIds = [];
  page.nodes = {};
  for (const n of nodes) {
    page.nodes[n.id] = { kind: 'text', tag: 'p', text: '', ...n } as GraphNode;
    page.rootIds.push(n.id);
  }
}

describe('heading outline', () => {
  it('lists a page introduction and a second hero as two page titles, each selectable', () => {
    const { s, pageId, heroId } = contactWithHero();
    const main = own(s, pageId);
    expect(main.slice(0, 2).map((h) => [h.level, h.text])).toEqual([
      [1, 'Let’s talk'],
      [1, HERO_HEADING]
    ]);
    // The hero's heading is a part of a section placed on the page, and its level is that placement's choice.
    expect(main[1]).toMatchObject({
      owner: { kind: 'page', id: pageId },
      nodeId: heroId,
      defNodeId: 'heading',
      direct: true,
      levelSource: { kind: 'prop', prop: 'headingLevel' },
      levels: [1, 2, 3, 4, 5, 6]
    });
  });

  it('lists the release’s page introduction and centered hero by their headings', () => {
    const { s, pageId } = releaseContactWithHero();
    expect(rows(s, pageId).slice(0, 2)).toEqual([
      [1, 'Let’s talk'],
      [1, HERO_HEADING]
    ]);
    // Both are read through the designs standing for their markup, each level its placement's choice.
    for (const h of own(s, pageId).slice(0, 2))
      expect(h).toMatchObject({ defNodeId: 'heading', direct: true, levelSource: { kind: 'prop', prop: 'headingLevel' } });
  });

  it('flags the release’s centered hero as a second page title (#1404)', () => {
    const { s, pageId } = releaseContactWithHero();
    const heroId = s.pages[pageId].rootIds[1];
    const outline = pageOutline(s, pageId);
    // Foundation's sections are read through their markup: nothing on the page is unknown code.
    expect(outline.uninspected).toBe(false);
    expect(outline.review.extraTitles).toBe(true);
    // The hero's level is its placement's choice, changed from the outline on the placement itself.
    const hero = own(s, pageId)[1];
    expect(hero).toMatchObject({ level: 1, nodeId: heroId, levelSource: { kind: 'prop', prop: 'headingLevel' } });
    // Selecting it selects the hero's heading part, as a click on the canvas does (#2304).
    expect(headingTarget(s, hero)).toEqual({
      owner: { kind: 'page', id: pageId },
      instancePath: [heroId],
      nodeId: 'heading',
      partId: 'heading'
    });
    expect(headingLevelOps(hero, 2)).toEqual([
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: heroId, prop: 'headingLevel', value: 'h2' }
    ]);
    expect(headingWarnings(s)).toEqual([
      expect.objectContaining({ code: 'HEADING_MULTIPLE_H1', owner: { kind: 'page', id: pageId }, nodeId: heroId })
    ]);
    // The outline's row offers the fix in one step.
    const row = outline.rows[outline.review.titles[1]];
    expect(row).toMatchObject({ extraTitle: true, fix: 2 });
    // At Heading 2, the page has one title again.
    const fixed = applyOperations(s, headingLevelOps(row.heading, row.fix!)!).state;
    expect(rows(fixed, pageId).slice(0, 2)).toEqual([
      [1, 'Let’s talk'],
      [2, HERO_HEADING]
    ]);
    expect(headingWarnings(fixed)).toEqual([]);
  });

  it('leaves out the release hero’s heading where its words are only spaces or its part is hidden at every size', () => {
    const { s, pageId } = releaseContactWithHero();
    const heroId = s.pages[pageId].rootIds[1];
    const owner = { kind: 'page' as const, id: pageId };
    const firsts = (st: ProjectState) => rows(st, pageId).filter(([level]) => level === 1);
    // `{#if has(heading)}`: a heading of spaces renders nothing.
    const blank = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: heroId, prop: 'heading', value: '   ' }]).state;
    expect(firsts(blank)).toEqual([[1, 'Let’s talk']]);
    expect(headingWarnings(blank)).toEqual([]);
    // Its heading part hidden at every size by the placement: no screen reader reaches it.
    const hero = s.pages[pageId].nodes[heroId] as InstanceNode;
    hero.overrides = { ...hero.overrides, heading: { base: { hidden: true } } };
    expect(firsts(s)).toEqual([[1, 'Let’s talk']]);
    // Shown again on phones, it is in the outline.
    hero.overrides = { ...hero.overrides, heading: { base: { hidden: true }, phone: { hidden: false } } };
    expect(firsts(s)).toEqual([
      [1, 'Let’s talk'],
      [1, HERO_HEADING]
    ]);
  });

  it('reads the release’s step tour titles as the buttons they are, and its layouts as holding no headings', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner,
        componentId: 'content.steps-media',
        props: { heading: 'Our process', steps: [{ id: 'a', title: 'Plan', description: 'First.' }] }
      },
      {
        type: 'node.insert',
        owner,
        componentId: 'content.steps',
        props: {
          heading: 'Steps',
          steps: [
            { id: 'b', title: 'Visit', description: 'Then.' },
            { id: 'c', title: 'Build', description: 'Last.' }
          ]
        }
      },
      { type: 'node.insert', owner, componentId: 'layout.section', props: {} },
      { type: 'node.insert', owner, componentId: 'layout.split', props: {} }
    ]).state;
    // The tour's step titles are buttons; the steps section's are headings.
    expect(rows(r, about.id)).toEqual([
      [1, 'About'],
      [2, 'Our process'],
      [2, 'Steps'],
      [3, 'Visit'],
      [3, 'Build']
    ]);
    expect(headingWarnings(r)).toEqual([]);
    expect(pageOutline(r, about.id).uninspected).toBe(false);
    // A layout whose code was changed from the release's decides in that code what it shows.
    const split = r.pages[about.id].nodes[r.pages[about.id].rootIds.at(-1)!] as InstanceNode;
    r.components[split.definitionId] = {
      ...r.components[split.definitionId],
      source: `${r.components[split.definitionId].source}\n<h1>Changed</h1>`
    };
    expect(pageOutline(r, about.id).uninspected).toBe(true);
  });

  it('reads the release’s tabs as they open, with only the first tab’s panel shown', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const tabs = [
      { id: 'a', label: 'One', heading: '', copy: '' },
      { id: 'b', label: 'Two', heading: 'Second tab', copy: '' }
    ];
    const r = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: about.id }, componentId: 'tabs.showcase', props: { heading: '', tabs } }
    ]).state;
    // The second tab's heading is hidden until it is chosen, so it leaves no skipped level after the page's title.
    expect(rows(r, about.id)).toEqual([[1, 'About']]);
    expect(headingWarnings(r)).toEqual([]);
    const [, placed] = r.pages[about.id].rootIds;
    const first = applyOperations(r, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: about.id },
        nodeId: placed,
        prop: 'tabs',
        value: [{ ...tabs[0], heading: 'First tab' }, tabs[1]]
      }
    ]).state;
    expect(rows(first, about.id)).toEqual([
      [1, 'About'],
      [3, 'First tab']
    ]);
  });

  it('selects a shipped section’s heading part, and a card’s heading for that card alone (#2304)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const owner = { kind: 'page' as const, id: home };
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner,
        componentId: 'features.grid',
        props: {
          heading: 'Services',
          items: [
            { id: 'a', title: 'Design', description: 'Pages.' },
            { id: 'b', title: 'Build', description: 'Sites.' }
          ]
        }
      },
      { type: 'node.insert', owner, componentId: 'team.grid', props: { heading: 'Team', people: [{ id: 'm', name: 'Ada', role: 'Lead' }] } }
    ]).state;
    const [grid, team] = r.pages[home].rootIds.slice(-2);
    const at = (text: string) =>
      headingTarget(
        r,
        own(r, home).find((h) => h.text === text)!
      );
    expect(at('Services')).toEqual({ owner, instancePath: [grid], nodeId: 'heading', partId: 'heading' });
    expect(at('Design')).toEqual({ owner, instancePath: [grid], nodeId: 'cardTitle', partId: 'cardTitle', itemPath: ['a'] });
    expect(at('Build')).toEqual({ owner, instancePath: [grid], nodeId: 'cardTitle', partId: 'cardTitle', itemPath: ['b'] });
    // A member's name heading sits inside the part that names them, picked for that member as the canvas picks it.
    expect(at('Ada')).toEqual({ owner, instancePath: [team], nodeId: 'name', partId: 'name', itemPath: ['m'] });
    // The section's level is still opened in the Inspector on its placement, now that its heading selects the part.
    expect(
      levelField(
        r,
        own(r, home).find((h) => h.text === 'Services')!
      )
    ).toEqual({ owner, nodeId: grid, prop: 'headingLevel', label: 'Heading level' });
    // The plan comparison's heading, read from its code rather than a design, is its declared heading part too.
    const compared = applyOperations(r, [
      { type: 'node.insert', owner, componentId: 'pricing.compare', props: { heading: 'Compare plans', headingLevel: 'h2' } }
    ]).state;
    const compare = compared.pages[home].rootIds.at(-1)!;
    expect(
      headingTarget(
        compared,
        own(compared, home).find((h) => h.text === 'Compare plans')!
      )
    ).toEqual({
      owner,
      instancePath: [compare],
      nodeId: compared.components[(compared.pages[home].nodes[compare] as InstanceNode).definitionId].parts.heading.nodeId,
      partId: 'heading'
    });
    // Cards a collection fills are its entries, which the canvas cannot pick one by one: the section is selected.
    const design = own(r, home).find((h) => h.text === 'Design')!;
    (r.pages[home].nodes[grid] as InstanceNode).listSources = { items: {} } as unknown as InstanceNode['listSources'];
    expect(headingTarget(r, design)).toEqual({ owner, instancePath: [], nodeId: grid });
  });

  it('selects a shipped section placed inside a design through that design’s placement', () => {
    const { s, pageId } = releaseContactWithHero();
    const heroDef = s.components[(s.pages[pageId].nodes[s.pages[pageId].rootIds[1]] as InstanceNode).definitionId];
    const wrapper = projectDef(s, 'wrap_hero', {}, [makeInstance(heroDef, { heading: 'Inner title', headingLevel: 'h2' })]);
    const placed = makeInstance(wrapper, {});
    s.pages[pageId].nodes[placed.id] = placed;
    s.pages[pageId].rootIds.push(placed.id);
    const inner = own(s, pageId).find((h) => h.text === 'Inner title')!;
    expect(inner).toMatchObject({ level: 2, nodeId: placed.id, direct: false });
    expect(inner.instancePath).toBeUndefined();
    expect(headingTarget(s, inner)).toEqual({ owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: placed.id });
  });

  it('lists the release footer’s column headings only over columns with something in them', () => {
    const s = fresh();
    const [placed] = s.site.shell.footer.rootIds;
    const owner = { kind: 'shell' as const, id: 'footer' };
    const footerWords = (st: ProjectState) =>
      headingOutline(st, pageAt(st, '/about/').id)
        .filter((h) => h.owner.kind === 'shell')
        .map((h) => h.text);
    expect(
      footerWords(applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'contact', value: [] }]).state)
    ).toEqual(['Explore']);
    expect(
      footerWords(
        applyOperations(s, [
          { type: 'instance.setProp', owner, nodeId: placed, prop: 'links', value: [] },
          { type: 'instance.setProp', owner, nodeId: placed, prop: 'contactHeading', value: 'Find us' }
        ]).state
      )
    ).toEqual(['Find us']);
    // Its one-row layout hides both headings at every size.
    (s.site.shell.footer.nodes[placed] as InstanceNode).variants = { layout: 'minimal' };
    expect(footerWords(s)).toEqual([]);
  });

  it('lists the headings of the release’s feature grid, FAQ and plan comparison', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner,
        componentId: 'features.grid',
        props: {
          heading: 'Services',
          items: [
            { id: 'a', title: 'Design', description: 'Pages.' },
            { id: 'b', title: 'Build', description: 'Sites.' }
          ]
        }
      },
      { type: 'node.insert', owner, componentId: 'faq.list', props: { heading: 'Questions' } },
      { type: 'node.insert', owner, componentId: 'pricing.compare', props: { heading: 'Compare plans', headingLevel: 'h1' } }
    ]).state;
    expect(rows(r, about.id).slice(-5)).toEqual([
      [2, 'Services'],
      [3, 'Design'],
      [3, 'Build'],
      [2, 'Questions'],
      [1, 'Compare plans']
    ]);
    expect(pageOutline(r, about.id).uninspected).toBe(false);
    expect(headingWarnings(r).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    // The comparison's level is its placement's choice, set from the outline.
    const compare = own(r, about.id).at(-1)!;
    expect(compare.levels).toEqual([1, 2, 3, 4, 5, 6]);
    // Its heading part hidden at every size leaves it out.
    const hidden = structuredClone(r);
    (hidden.pages[about.id].nodes[compare.nodeId] as InstanceNode).overrides = { heading: { base: { hidden: true } } };
    expect(rows(hidden, about.id).at(-1)).toEqual([2, 'Questions']);
    const fixed = applyOperations(r, headingLevelOps(compare, 2)!).state;
    expect(rows(fixed, about.id).at(-1)).toEqual([2, 'Compare plans']);
    expect(headingWarnings(fixed)).toEqual([]);
  });

  it('reads the shared header and footer around the page, unless the page leaves them out', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    // A footer designed in the editor, whose column heading the outline reads.
    const footer = makeInstance(designOf(s, FOOTER), {});
    s.site.shell.footer = { rootIds: [footer.id], nodes: { [footer.id]: footer } };
    expect(
      headingOutline(s, about.id)
        .filter((h) => h.owner.kind === 'shell')
        .map((h) => [h.owner.id, h.level, h.text])
    ).toEqual([['footer', 2, 'Visit the studio']]);
    // The footer's headings come after the page's own.
    expect(headingOutline(s, about.id).map((h) => h.owner.kind)).toEqual(['page', 'shell']);
    s.pages[about.id].showFooter = false;
    expect(headingOutline(s, about.id).map((h) => h.owner.kind)).toEqual(['page']);
  });

  it('reads the headings of the release’s footer', () => {
    const s = fresh();
    const footer = headingOutline(s, pageAt(s, '/about/').id).filter((h) => h.owner.kind === 'shell' && h.owner.id === 'footer');
    expect(footer.map((h) => [h.level, h.text])).toEqual([
      [2, 'Explore'],
      [2, 'Contact']
    ]);
    // A column heading cleared of its words is left out, as the footer's markup leaves it out.
    const [placed] = s.site.shell.footer.rootIds;
    const r = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: placed, prop: 'linksHeading', value: ' ' }
    ]).state;
    expect(
      headingOutline(r, pageAt(r, '/about/').id)
        .filter((h) => h.owner.kind === 'shell' && h.owner.id === 'footer')
        .map((h) => h.text)
    ).toEqual(['Contact']);
  });

  it('reads the heading of every column of the release’s footer that has links, in column order (#3274)', () => {
    const s = fresh();
    const [placed] = s.site.shell.footer.rootIds;
    const owner = { kind: 'shell' as const, id: 'footer' };
    const link = (id: string, label: string, column: string) => ({
      id,
      label,
      link: { type: 'url', target: `https://example.com/${id}` },
      column
    });
    const r = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: placed,
        prop: 'links',
        value: [link('a', 'Policies link', '4'), link('b', 'About', '1'), link('c', 'Ledger', '2')]
      },
      { type: 'instance.setProp', owner, nodeId: placed, prop: 'linksHeading', value: 'Company' },
      { type: 'instance.setProp', owner, nodeId: placed, prop: 'links2Heading', value: 'Products' },
      { type: 'instance.setProp', owner, nodeId: placed, prop: 'links3Heading', value: 'Account' },
      { type: 'instance.setProp', owner, nodeId: placed, prop: 'links4Heading', value: 'Policies' }
    ]).state;
    // Account heads no links, so the footer shows no heading for it.
    expect(
      headingOutline(r, pageAt(r, '/about/').id)
        .filter((h) => h.owner.kind === 'shell' && h.owner.id === 'footer')
        .map((h) => [h.level, h.text])
    ).toEqual([
      [2, 'Company'],
      [2, 'Products'],
      [2, 'Policies'],
      [2, 'Contact']
    ]);
  });

  it('leaves out a heading whose words are cleared, as the site does', () => {
    const { s, pageId, heroId } = contactWithHero();
    const r = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: heroId, prop: 'heading', value: '' }
    ]).state;
    expect(rows(r, pageId).filter(([level]) => level === 1)).toEqual([[1, 'Let’s talk']]);
    expect(headingWarnings(r)).toEqual([]);
  });

  it('lists subheadings written in rich text, and the contact form’s and data table’s headings', () => {
    let s = fresh();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    s = placeOn(s, about.id, TEXT, {
      heading: 'How we work',
      body: [
        { type: 'h3', spans: [{ text: 'Listening first' }] },
        { type: 'p', spans: [{ text: 'Words.' }] }
      ]
    });
    let r = applyOperations(s, [{ type: 'node.insert', owner, componentId: 'contact.form', props: { heading: 'Write to us' } }]);
    r = applyOperations(r.state, [{ type: 'node.insert', owner, componentId: 'data.table', props: { heading: 'Opening hours' } }]);
    const tail = own(r.state, about.id).slice(-4);
    expect(tail.map((h) => [h.level, h.text, !!h.rich, !!h.levelSource])).toEqual([
      [2, 'How we work', false, true],
      [3, 'Listening first', true, false],
      [2, 'Write to us', false, true],
      [2, 'Opening hours', false, true]
    ]);
    // The subheading's level is changed in its text, at the block it is.
    expect(tail[1].textSource).toMatchObject({ kind: 'prop', prop: 'body', block: 0 });
    expect(tail[1].levels).toEqual([3, 4]);
    // Shipped code whose markup is known leaves the review able to judge the page.
    expect(pageOutline(r.state, about.id).uninspected).toBe(false);
  });

  it('lists subheadings written in the release’s text section', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'content.text',
        props: {
          heading: 'How the studio works',
          body: [
            { type: 'h3', spans: [{ text: 'Listening first' }] },
            { type: 'p', spans: [{ text: 'Words.' }] }
          ]
        }
      }
    ]);
    expect(
      own(r.state, about.id)
        .slice(-2)
        .map((h) => [h.level, h.text, !!h.rich])
    ).toEqual([
      [2, 'How the studio works', false],
      [3, 'Listening first', true]
    ]);
  });

  it('marks a page’s own heading as changed by its tag, and an older design’s fixed heading as not changeable', () => {
    const s = fresh();
    const home = s.site.homePageId;
    withHeadings(s, home, [{ id: 'n_title', tag: 'h1', text: 'Welcome' }]);
    expect(own(s, home)[0]).toMatchObject({ level: 1, text: 'Welcome', nodeId: 'n_title', levelSource: { kind: 'node' } });
    // A hero designed before its heading level could be chosen keeps a fixed Heading 1.
    const withHero = fresh();
    const heroHome = withHero.site.homePageId;
    withHeadings(withHero, heroHome, [{ id: 'n_intro', tag: 'h2', text: 'Intro' }]);
    const hero = FOUNDATION_AUTHOR.managed(heroSpec());
    delete hero.properties.headingLevel;
    (hero.tree!.nodes.heading as TextNode).tag = 'h1';
    withHero.components[hero.id] = hero;
    const placed = makeInstance(hero, {});
    withHero.pages[heroHome].nodes[placed.id] = placed;
    withHero.pages[heroHome].rootIds.push(placed.id);
    expect(own(withHero, heroHome)[1]).toMatchObject({ level: 1, defNodeId: 'heading' });
    expect(own(withHero, heroHome)[1].levelSource).toBeUndefined();
  });

  it('counts a page title shown more than once from one place, such as slot content a list repeats', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const def: ComponentDefinition = {
      ...managed({
        componentId: 'test.repeater',
        name: 'Repeater',
        description: '',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        properties: { items: P.list('Items', 'Item', { label: P.str('Label', 'x') }, [{ label: 'One' }, { label: 'Two' }]) },
        parts: {},
        slots: { content: { label: 'Content' } },
        build: (b) => b.el('root', 'div', {}, [b.repeat('each', 'items', [b.slot('slot', 'content')])])
      }),
      owner: 'project'
    };
    s.components[def.id] = def;
    const inst: InstanceNode = { ...makeInstance(def, {}), slots: { content: ['n_slot_title'] } };
    withHeadings(s, home, []);
    s.pages[home].nodes = { [inst.id]: inst, n_slot_title: { id: 'n_slot_title', kind: 'text', tag: 'h1', text: 'Twice' } };
    s.pages[home].rootIds = [inst.id];
    const { outline, review } = pageHeadings(s, home);
    expect(outline.filter((h) => h.owner.kind === 'page')).toEqual([expect.objectContaining({ level: 1, text: 'Twice', repeated: true })]);
    expect(review.extraTitles).toBe(true);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    expect(headingWarnings(s)[0].message).toMatch(/the Heading 1 “Twice” is shown more than once/);
  });
});

describe('a release section’s item titles under its heading (#2884)', () => {
  /** The release's card, list and plan sections, each with two items and the words of the titles its markup makes headings. */
  const SECTIONS: Array<{ componentId: string; props: Record<string, unknown>; titles: string[] }> = [
    {
      componentId: 'features.grid',
      props: {
        items: [
          { id: 'a', title: 'Circle', description: 'Round.' },
          { id: 'b', title: 'Square', description: 'Even.' }
        ]
      },
      titles: ['Circle', 'Square']
    },
    {
      componentId: 'features.bento',
      props: {
        featured: { title: 'Studio', description: 'Ours.' },
        items: [
          { id: 'a', title: 'Circle', description: 'Round.' },
          { id: 'b', title: 'Square', description: 'Even.' }
        ]
      },
      titles: ['Studio', 'Circle', 'Square']
    },
    {
      componentId: 'features.alternating',
      props: {
        items: [
          { id: 'a', title: 'Circle', text: 'Round.' },
          { id: 'b', title: 'Square', text: 'Even.' }
        ]
      },
      titles: ['Circle', 'Square']
    },
    // Only the first tab's panel shows until another is chosen.
    {
      componentId: 'tabs.showcase',
      props: {
        tabs: [
          { id: 'a', label: 'One', heading: 'Circle', copy: '' },
          { id: 'b', label: 'Two', heading: 'Square', copy: '' }
        ]
      },
      titles: ['Circle']
    },
    {
      componentId: 'content.steps',
      props: {
        steps: [
          { id: 'a', title: 'Circle', description: 'Round.' },
          { id: 'b', title: 'Square', description: 'Even.' }
        ]
      },
      titles: ['Circle', 'Square']
    },
    // A name with a profile to go to is a link inside the heading every name has.
    {
      componentId: 'team.grid',
      props: {
        people: [
          { id: 'a', name: 'Circle', role: 'Lead' },
          { id: 'b', name: 'Square', role: 'Lead', link: { type: 'url', target: 'https://example.com/square' } }
        ]
      },
      titles: ['Circle', 'Square']
    },
    {
      componentId: 'pricing.plans',
      props: {
        plans: [
          { id: 'a', name: 'Circle' },
          { id: 'b', name: 'Square' }
        ]
      },
      titles: ['Circle', 'Square']
    },
    {
      componentId: 'pricing.toggle',
      props: {
        plans: [
          { id: 'a', name: 'Circle' },
          { id: 'b', name: 'Square' }
        ]
      },
      titles: ['Circle', 'Square']
    }
  ];

  /** The About page holding only `sections`, placed in turn. */
  const pageWith = (...sections: Array<{ componentId: string; props: Record<string, unknown> }>) => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, []);
    const r = applyOperations(
      s,
      sections.map(({ componentId, props }) => ({
        type: 'node.insert' as const,
        owner: { kind: 'page' as const, id: about.id },
        componentId,
        props
      }))
    ).state;
    return { s: r, pageId: about.id };
  };

  it('opens a page with a Services grid at Heading 1 and its cards at Heading 2, with no skipped level', async () => {
    const { s, pageId } = pageWith({
      componentId: 'features.grid',
      props: {
        heading: 'Shapes',
        headingLevel: 'h1',
        items: [
          { id: 'a', title: 'Circle', description: 'Round.' },
          { id: 'b', title: 'Square', description: 'Even.' },
          { id: 'c', title: 'Triangle', description: 'Sharp.' }
        ]
      }
    });
    expect(rows(s, pageId)).toEqual([
      [1, 'Shapes'],
      [2, 'Circle'],
      [2, 'Square'],
      [2, 'Triangle']
    ]);
    expect(headingWarnings(s)).toEqual([]);
    // The exported page renders the same levels, the cards keeping their own look.
    const html = (await serverHtml(generateProject(s), 'heading-outline-', 'src/routes/about/+page.svelte')).replace(
      /<!--[\s\S]*?-->/g,
      ''
    );
    expect([...html.matchAll(/<(h[1-6])\b[^>]*>([^<]*)<\/h[1-6]>/g)].map((m) => [m[1], m[2]])).toEqual([
      ['h1', 'Shapes'],
      ['h2', 'Circle'],
      ['h2', 'Square'],
      ['h2', 'Triangle']
    ]);
    expect(html).toMatch(/<h2 class="[^"]*\bfeatures__title\b[^"]*"[^>]*>Circle<\/h2>/);
  });

  it.each(SECTIONS)('puts $componentId’s titles one level below its heading, at Heading 6 at most', ({ componentId, props, titles }) => {
    for (const [chosen, section, item] of [
      [undefined, 2, 3],
      ['h1', 1, 2],
      ['h3', 3, 4],
      ['h5', 5, 6],
      ['h6', 6, 6]
    ] as const) {
      const { s, pageId } = pageWith({ componentId, props: { ...props, heading: 'Shapes', ...(chosen ? { headingLevel: chosen } : {}) } });
      expect(rows(s, pageId), `${componentId} at ${chosen ?? 'its default'}`).toEqual([
        [section, 'Shapes'],
        ...titles.map((t) => [item, t])
      ]);
    }
  });

  it('follows each placement’s own level, and a heading left empty', () => {
    const items = [{ id: 'a', title: 'Circle', description: 'Round.' }];
    const { s, pageId } = pageWith(
      { componentId: 'features.grid', props: { heading: '', headingLevel: 'h1', items } },
      {
        componentId: 'features.grid',
        props: { heading: 'More', headingLevel: 'h3', items: [{ id: 'b', title: 'Square', description: 'Even.' }] }
      }
    );
    // The first grid's heading has no words, so nothing renders for it; its cards still sit below the level it chooses.
    expect(rows(s, pageId)).toEqual([
      [2, 'Circle'],
      [3, 'More'],
      [4, 'Square']
    ]);
  });

  it('changes the titles with the section’s level, and offers no level of their own to change', () => {
    const { s, pageId } = pageWith({
      componentId: 'features.grid',
      props: { heading: 'Shapes', items: [{ id: 'a', title: 'Circle', description: 'Round.' }] }
    });
    const [heading, card] = own(s, pageId);
    // The card's title is selected for that card, but its level is the section's: only the section's heading sets it.
    expect(card).toMatchObject({ level: 3, text: 'Circle', partId: 'cardTitle', itemPath: ['a'], levelFromSection: true });
    expect(heading.levelFromSection).toBeUndefined();
    expect(card.levelSource).toBeUndefined();
    expect(headingLevelOps(card, 2)).toBeNull();
    const raised = applyOperations(s, headingLevelOps(heading, 1)!).state;
    expect(rows(raised, pageId)).toEqual([
      [1, 'Shapes'],
      [2, 'Circle']
    ]);
  });

  it('tells an author whose section heading is empty to change the section’s level, which settles the skip', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'features.grid',
        props: { heading: '', items: [{ id: 'a', title: 'Circle', description: 'Round.' }] }
      }
    ]).state;
    expect(rows(r, about.id)).toEqual([
      [1, 'About'],
      [3, 'Circle']
    ]);
    const [skip] = headingWarnings(r);
    expect(skip.code).toBe('HEADING_LEVEL_SKIP');
    expect(skip.message).toContain('Its level is one below its section’s heading, so set the section’s Heading level to Heading 1.');
    const grid = r.pages[about.id].rootIds[1];
    const settled = applyOperations(r, [
      { type: 'instance.setProp', owner: { kind: 'page', id: about.id }, nodeId: grid, prop: 'headingLevel', value: 'h1' }
    ]).state;
    expect(rows(settled, about.id)).toEqual([
      [1, 'About'],
      [2, 'Circle']
    ]);
    expect(headingWarnings(settled)).toEqual([]);
    // Below a Heading 2, the section's level that settles it is Heading 2.
    const deeper = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'features.grid',
        props: { heading: 'Services', items: [] }
      },
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'features.grid',
        props: { heading: '', headingLevel: 'h3', items: [{ id: 'a', title: 'Circle', description: 'Round.' }] }
      }
    ]).state;
    expect(headingWarnings(deeper).map((d) => d.message)).toEqual([
      expect.stringContaining('set the section’s Heading level to Heading 2.')
    ]);
  });

  it('says a title’s level is its section’s only where the section is placed on the page itself', () => {
    const base = fresh();
    const inserted = applyOperations(base, [
      { type: 'node.insert', owner: { kind: 'page', id: base.site.homePageId }, componentId: 'features.grid', props: {} }
    ]);
    const s = inserted.state;
    const home = s.site.homePageId;
    const def = s.components[(s.pages[home].nodes[inserted.results[0].nodeId as string] as InstanceNode).definitionId];
    const wrapper = projectDef(s, 'wrap_grid', {}, [
      makeInstance(def, { heading: '', items: [{ id: 'a', title: 'Circle', description: 'Round.' }] })
    ]);
    withHeadings(s, home, []);
    const placed = makeInstance(wrapper, {});
    s.pages[home].nodes = { [placed.id]: placed };
    s.pages[home].rootIds = [placed.id];
    const [card] = own(s, home);
    expect(card).toMatchObject({ level: 3, text: 'Circle', direct: false });
    expect(card.levelFromSection).toBeUndefined();
  });

  it('reads a team member’s linked name as the heading it is inside', () => {
    const { s, pageId } = pageWith({
      componentId: 'team.grid',
      props: {
        heading: 'Team',
        headingLevel: 'h1',
        people: [{ id: 'a', name: 'Ada', role: 'Lead', link: { type: 'url', target: 'https://example.com/ada' } }]
      }
    });
    const [, ada] = own(s, pageId);
    expect(ada).toMatchObject({
      level: 2,
      text: 'Ada',
      defNodeId: 'md-name-link',
      partId: 'name',
      itemPath: ['a'],
      levelFromSection: true
    });
    expect(headingTarget(s, ada)).toMatchObject({ partId: 'name', itemPath: ['a'] });
  });

  it('leaves out the step titles a tour shows as buttons, whatever its level', () => {
    const { s, pageId } = pageWith({
      componentId: 'content.steps-media',
      props: { heading: 'Shapes', headingLevel: 'h1', steps: [{ id: 'a', title: 'Circle', description: 'Round.' }] }
    });
    expect(rows(s, pageId)).toEqual([[1, 'Shapes']]);
  });
});

describe('a section setting that chooses several headings’ levels together (#6256)', () => {
  const cards = [
    { id: 'piano', title: 'Piano lessons', description: 'Mondays.' },
    { id: 'guitar', title: 'Guitar club', description: 'Thursdays.' },
    { id: 'singing', title: 'Singing circle', description: 'Sundays.' }
  ];
  /** An About page titled "About" with a Services grid after it, as the issue's page has. */
  const withGrid = (props: Record<string, unknown>) => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const r = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: about.id }, componentId: 'features.grid', props: { items: cards, ...props } }
    ]).state;
    return { s: r, pageId: about.id, grid: r.pages[about.id].rootIds[1] };
  };

  it('groups an untitled section’s card titles under its Heading level, and leads a flagged one there', () => {
    const { s, pageId, grid } = withGrid({ heading: '', headingLevel: 'h2' });
    const outline = pageOutline(s, pageId);
    const [g] = Object.values(outline.groups);
    expect(Object.keys(outline.groups)).toHaveLength(1);
    expect(g).toMatchObject({ nodeId: grid, prop: 'headingLevel', level: 2, noun: 'card title' });
    expect(g.own).toBeUndefined();
    const titles = outline.rows.filter((r) => r.heading.levelFromSection);
    expect(titles.map((r) => r.heading.text)).toEqual(['Piano lessons', 'Guitar club', 'Singing circle']);
    expect(g.items).toEqual(titles.map((r) => r.key));
    expect(titles.every((r) => r.group === g.key && r.sharedLevel)).toBe(true);
    const piano = titles[0];
    // The skip is fixed at the section, never with a one-click change to one title.
    expect(piano.skip).toBeDefined();
    expect(piano.fix).toBeUndefined();
    expect(levelField(s, piano.heading)).toEqual({
      owner: { kind: 'page', id: pageId },
      nodeId: grid,
      prop: 'headingLevel',
      label: 'Heading level'
    });
    expect(groupAdvice(outline, g)).toMatchObject({ row: { key: piano.key }, level: 1, items: 2 });
    expect(groupItems(g)).toBe('all 3 card titles');
    expect(groupRule(g)).toBe('With no heading of its own, only its card titles show, one level below the level chosen here.');
  });

  it('advises the level that settles it, and nothing once it is settled', () => {
    const { s, pageId, grid } = withGrid({ heading: '', headingLevel: 'h2' });
    const settled = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: grid, prop: 'headingLevel', value: 'h1' }
    ]).state;
    const outline = pageOutline(settled, pageId);
    const [g] = Object.values(outline.groups);
    expect(g.level).toBe(1);
    expect(groupAdvice(outline, g)).toBeNull();
    expect(outline.rows.filter((r) => r.heading.levelFromSection).map((r) => r.heading.level)).toEqual([2, 2, 2]);
  });

  it('counts a titled section’s own heading in its group, with no silent fix when it is a second title', () => {
    const { s, pageId } = withGrid({ heading: 'Choose an instrument', headingLevel: 'h1' });
    const outline = pageOutline(s, pageId);
    const [g] = Object.values(outline.groups);
    const own = outline.rows.find((r) => r.key === g.own)!;
    expect(own.heading.text).toBe('Choose an instrument');
    expect(own.group).toBe(g.key);
    expect(own.extraTitle).toBe(true);
    // Lowering it moves every card title too, so it is never a one-click fix on its row.
    expect(own.fix).toBeUndefined();
    expect(groupAdvice(outline, g)).toMatchObject({ row: { key: own.key }, level: 2, items: 3 });
    expect(groupRule(g)).toBe('Its card titles sit one level below its heading.');
  });

  it('says where the levels stop: Heading 6 for the titles at Heading 5, and for both at Heading 6', () => {
    const at5 = withGrid({ heading: 'Choose an instrument', headingLevel: 'h5' });
    const [five] = Object.values(pageOutline(at5.s, at5.pageId).groups);
    expect(groupRule(five)).toBe('Its card titles are Heading 6, the lowest level, so choosing Heading 6 here leaves them there.');
    const at6 = withGrid({ heading: 'Choose an instrument', headingLevel: 'h6' });
    const [six] = Object.values(pageOutline(at6.s, at6.pageId).groups);
    expect(groupRule(six)).toBe('Heading 6 is the lowest level, so its card titles are Heading 6 too.');
  });

  it('speaks of one card title as one', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: about.id },
        componentId: 'features.grid',
        props: { heading: '', headingLevel: 'h1', items: [cards[0]] }
      }
    ]).state;
    const [g] = Object.values(pageOutline(r, about.id).groups);
    expect(groupItems(g)).toBe('its card title');
    expect(groupRule(g)).toBe('With no heading of its own, only its card title shows, one level below the level chosen here.');
  });

  it.each<[string, string, (n: string) => Record<string, string>]>([
    ['pricing.menu', 'category heading', (n: string) => ({ id: n, category: n, name: 'Tune-up', price: '$40', description: '' })],
    ['content.schedule', 'day heading', (n: string) => ({ id: n, day: n, time: '9am', title: 'Repairs' })]
  ])('speaks of the one heading %s makes from a plural part name as one (#6853)', (componentId, one, item) => {
    const about = (heading: string, headingLevel: string, days: string[]) => {
      const s = fresh();
      const page = pageAt(s, '/about/');
      const r = applyOperations(s, [
        { type: 'node.insert', owner: { kind: 'page', id: page.id }, componentId, props: { heading, headingLevel, items: days.map(item) } }
      ]).state;
      const node = r.pages[page.id].rootIds.at(-1);
      return Object.values(pageOutline(r, page.id).groups).find((x) => x.nodeId === node)!;
    };
    const g = about('Repairs', 'h2', ['Monday']);
    expect(groupItems(g)).toBe(`its ${one}`);
    expect(groupRule(g)).toBe(`Its ${one} sits one level below its heading.`);
    expect(groupRule(about('Repairs', 'h5', ['Monday']))).toContain(`Its ${one} is Heading 6, the lowest level`);
    expect(groupRule(about('Repairs', 'h6', ['Monday']))).toBe(`Heading 6 is the lowest level, so its ${one} is Heading 6 too.`);
    expect(groupRule(about('', 'h2', ['Monday']))).toBe(
      `With no heading of its own, only its ${one} shows, one level below the level chosen here.`
    );
    const two = about('Repairs', 'h2', ['Monday', 'Tuesday']);
    // The noun stays singular among several, where one of them is named ("the other category heading").
    expect(two.noun).toBe(one);
    expect(groupItems(two)).toBe(`both ${one}s`);
    expect(groupRule(two)).toBe(`Its ${one}s sit one level below its heading.`);
  });

  it('knows the section from its placement, a card title in it, or neither', () => {
    const { s, pageId, grid } = withGrid({ heading: 'Choose an instrument', headingLevel: 'h2' });
    const outline = pageOutline(s, pageId);
    const [g] = Object.values(outline.groups);
    const section = { owner: { kind: 'page' as const, id: pageId }, instancePath: [], nodeId: grid };
    const guitar = outline.rows.find((r) => r.heading.text === 'Guitar club')!;
    const title = headingTarget(s, guitar.heading);
    expect(selectionGroup(outline, section)).toBe(g);
    expect(atSetting(g, section)).toBe(true);
    expect(selectionGroup(outline, title)).toBe(g);
    expect(atSetting(g, title)).toBe(false);
    expect(selectionGroup(outline, { owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: 'n_title' })).toBeNull();
  });
});

describe('headings as the generated site renders them', () => {
  it('reads a level a design hands on the way the nested heading renders it, and offers only levels it can render', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const level = (def: string, opts: string[]) =>
      P.choice(
        'Level',
        def,
        opts.map((o) => [o, o.toUpperCase()] as [string, string])
      );
    // The inner heading renders Heading 2 or 3, Heading 3 by default; its wrapper offers 1, 2 or 3 and forwards its choice.
    projectDef(s, 'p_inner', { lvl: level('h3', ['h2', 'h3']), year: P.num('Year', 2026) }, [
      { id: 'title', kind: 'text', tag: { $prop: 'lvl' }, text: { $prop: 'year' } }
    ]);
    const wrapper = projectDef(s, 'p_wrap', { level: level('h2', ['h1', 'h2', 'h3']) }, [
      { id: 'root', kind: 'element', tag: 'div', children: ['first', 'second'] },
      { id: 'first', kind: 'instance', definitionId: 'p_inner', props: { lvl: { $prop: 'level' } } },
      { id: 'second', kind: 'instance', definitionId: 'p_inner', props: { lvl: 'h2' } }
    ]);
    const placed: InstanceNode = { ...makeInstance(wrapper, {}), props: { level: 'h1' } };
    withHeadings(s, home, []);
    s.pages[home].nodes = { [placed.id]: placed };
    s.pages[home].rootIds = [placed.id];
    const [first, second] = own(s, home);
    // "h1" is not one of the inner heading's levels: the site renders its default, Heading 3.
    expect(first).toMatchObject({
      level: 3,
      text: '2026',
      levelSource: { kind: 'prop', prop: 'level' },
      levels: [2, 3],
      instancePath: [placed.id, 'first']
    });
    expect(second).toMatchObject({ level: 2, instancePath: [placed.id, 'second'] });
    expect(second.levelSource).toBeUndefined();
    // Each nested heading selects itself, not the wrapper they share.
    expect(headingTarget(s, first)).toEqual({ owner: { kind: 'page', id: home }, instancePath: [placed.id, 'first'], nodeId: 'title' });
    expect(headingTarget(s, second)).toEqual({ owner: { kind: 'page', id: home }, instancePath: [placed.id, 'second'], nodeId: 'title' });
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
  });

  it('leaves out a heading hidden at every size, but not one hidden at some sizes', () => {
    const s = fresh();
    const home = s.site.homePageId;
    withHeadings(s, home, [
      { id: 'n_old', tag: 'h1', text: 'Old title', styles: { base: { hidden: true } } },
      { id: 'n_new', tag: 'h1', text: 'New title' }
    ]);
    expect(rows(s, home)).toEqual([[1, 'New title']]);
    expect(headingWarnings(s)).toEqual([]);
    // Shown again on phones, it is a second title there.
    (s.pages[home].nodes.n_old as TextNode).styles = { base: { hidden: true }, phone: { hidden: false } };
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    // A layout set for one size gives the element a display there, which shows it again.
    (s.pages[home].nodes.n_old as TextNode).styles = { base: { hidden: true, layout: 'stack' }, tablet: { layout: 'row' } };
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    (s.pages[home].nodes.n_old as TextNode).styles = { base: { hidden: true }, tablet: { layout: 'row', hidden: true } };
    expect(headingWarnings(s)).toEqual([]);
    // Custom CSS shows it only by setting a display; a size's styles that are not an object (a hand-edited file) change nothing.
    (s.pages[home].nodes.n_old as TextNode).styles = {
      base: { hidden: true },
      phone: { customCss: 'color: red;' },
      desktop: 'legacy' as never
    };
    expect(headingWarnings(s)).toEqual([]);
    (s.pages[home].nodes.n_old as TextNode).styles = { base: { hidden: true }, phone: { customCss: 'color: red; display: block;' } };
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    // A container hidden at every size hides the headings inside it.
    s.pages[home].nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: ['n_new'], styles: { base: { hidden: true } } };
    s.pages[home].rootIds = ['n_old', 'n_box'];
    (s.pages[home].nodes.n_old as TextNode).styles = {};
    expect(rows(s, home)).toEqual([[1, 'Old title']]);
    // A section hidden at every size hides its headings: the Contact page's hero, here.
    const { s: withHero, pageId, heroId } = contactWithHero();
    (withHero.pages[pageId].nodes[heroId] as InstanceNode).overrides = { root: { base: { hidden: true } } };
    expect(headingWarnings(withHero)).toEqual([]);
  });

  it('reads Heading 1s shown at complementary sizes as one title at each size, and offers no fix that leaves a size without one (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const pageRows = (o: ReturnType<typeof pageOutline>) => o.rows.filter((r) => r.heading.owner.kind === 'page');
    // A desktop hero hidden on phones, and a phone hero hidden at All sizes and shown again on phones.
    withHeadings(s, home, [
      { id: 'n_desk', tag: 'h1', text: 'Desktop hero', styles: { phone: { hidden: true } } },
      { id: 'n_mob', tag: 'h1', text: 'Phone hero', styles: { base: { hidden: true }, phone: { hidden: false } } },
      { id: 'n_more', tag: 'h2', text: 'Services' }
    ]);
    expect(own(s, home).map((h) => [h.text, h.sizes ?? null])).toEqual([
      ['Desktop hero', ['tablet', 'desktop', 'wide']],
      ['Phone hero', ['phone']],
      ['Services', null]
    ]);
    expect(headingWarnings(s)).toEqual([]);
    let outline = pageOutline(s, home);
    expect(outline.review).toMatchObject({ extraTitles: false, missingTitle: false });
    // Each is its size's title: neither is a second one, and neither offers Heading 2, which would leave its size without a title.
    expect(
      pageRows(outline)
        .slice(0, 2)
        .map((r) => [r.title ?? false, r.extraTitle ?? false, r.fix ?? null])
    ).toEqual([
      [true, false, null],
      [true, false, null]
    ]);

    // The same through hidden ancestors: each hero's heading inside a section that is hidden at the other sizes.
    withHeadings(s, home, [
      { id: 'h_desk', tag: 'h1', text: 'Desktop hero' },
      { id: 'h_mob', tag: 'h1', text: 'Phone hero' }
    ]);
    const box = (id: string, child: string, styles: object): GraphNode =>
      ({ id, kind: 'element', tag: 'section', children: [child], styles }) as GraphNode;
    s.pages[home].nodes.s_desk = box('s_desk', 'h_desk', { phone: { hidden: true } });
    s.pages[home].nodes.s_mob = box('s_mob', 'h_mob', { base: { hidden: true }, phone: { hidden: false } });
    s.pages[home].rootIds = ['s_desk', 's_mob'];
    expect(own(s, home).map((h) => h.sizes)).toEqual([['tablet', 'desktop', 'wide'], ['phone']]);
    expect(headingWarnings(s)).toEqual([]);
    outline = pageOutline(s, home);
    expect(pageRows(outline).map((r) => r.fix ?? null)).toEqual([null, null]);

    // Overlapping on tablets, they are two titles there, and only the later one is flagged.
    (s.pages[home].nodes.s_mob as GraphNode & { styles: object }).styles = {
      base: { hidden: true },
      phone: { hidden: false },
      tablet: { hidden: false }
    };
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    outline = pageOutline(s, home);
    expect(outline.review.extraTitles).toBe(true);
    expect(pageRows(outline).map((r) => [r.title ?? false, r.extraTitle ?? false])).toEqual([
      [true, false],
      [false, true]
    ]);

    // Two placed sections, as the issue's heroes: each placement's own visibility, set on its root.
    const { s: heroes, pageId, heroId } = contactWithHero();
    const introId = heroes.pages[pageId].rootIds[0];
    (heroes.pages[pageId].nodes[heroId] as InstanceNode).overrides = { root: { phone: { hidden: true } } };
    (heroes.pages[pageId].nodes[introId] as InstanceNode).overrides = { root: { base: { hidden: true }, phone: { hidden: false } } };
    expect(
      own(heroes, pageId)
        .filter((h) => h.level === 1)
        .map((h) => [h.text, h.sizes])
    ).toEqual([
      ['Let’s talk', ['phone']],
      [HERO_HEADING, ['tablet', 'desktop', 'wide']]
    ]);
    expect(headingWarnings(heroes).filter((d) => d.code.endsWith('_H1'))).toEqual([]);
    // The same set on the hero's heading part rather than the whole section.
    (heroes.pages[pageId].nodes[heroId] as InstanceNode).overrides = { heading: { phone: { hidden: true } } };
    expect(own(heroes, pageId).find((h) => h.text === HERO_HEADING)?.sizes).toEqual(['tablet', 'desktop', 'wide']);
    expect(headingWarnings(heroes).filter((d) => d.code.endsWith('_H1'))).toEqual([]);

    // A size with no Heading 1 at all, when the others have one, is a missing title there.
    (s.pages[home].nodes.s_mob as GraphNode & { styles: object }).styles = { base: { hidden: true } };
    outline = pageOutline(s, home);
    expect(outline.review).toMatchObject({ missingTitle: true, extraTitles: false });
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
  });

  it('offers Heading 2 for only as many overlapping titles as leave every size a Heading 1 together (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // A on phones and tablets; B and C on tablets and up. Either B or C can go, not both: desktops would have none.
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h1', text: 'A', styles: { base: { hidden: true }, phone: { hidden: false }, tablet: { hidden: false } } },
      { id: 'n_b', tag: 'h1', text: 'B', styles: { phone: { hidden: true } } },
      { id: 'n_c', tag: 'h1', text: 'C', styles: { phone: { hidden: true } } }
    ]);
    const outline = pageOutline(s, home);
    expect(outline.review.overlaps).toEqual(['tablet', 'desktop', 'wide']);
    const rows = outline.rows.filter((r) => r.heading.owner.kind === 'page');
    // C is the only title on desktops once B is changed: its hint says to keep its level, as the AI's batch keeps it.
    expect(
      rows.map((r) => [
        r.title ?? false,
        r.extraTitle ?? false,
        r.extraAt ?? null,
        r.onlyTitleAt ?? null,
        r.onlyOnceChanged ?? false,
        r.fix ?? null
      ])
    ).toEqual([
      [true, false, null, null, false, null],
      [false, true, ['tablet'], null, false, 2],
      [false, true, null, ['desktop', 'wide'], true, null]
    ]);
    // The warning names the overlap's sizes, and leads to the first heading flagged.
    const [warning] = headingWarnings(s);
    expect(warning).toMatchObject({ code: 'HEADING_MULTIPLE_H1', nodeId: 'n_b' });
    expect(warning.message).toContain('more than one Heading 1 shows on tablet, desktop and wide screens (“A”, “B” and “C”)');
    // With B made Heading 2, C is the only title on desktops: it is still another on tablets, where only hiding settles it.
    const fixed = applyOperations(s, headingLevelOps(rows[1].heading, 2)!).state;
    const after = pageOutline(fixed, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(
      after.map((r) => [r.extraTitle ?? false, r.extraAt ?? null, r.onlyTitleAt ?? null, r.onlyOnceChanged ?? false, r.fix ?? null])
    ).toEqual([
      [false, null, null, false, null],
      [false, null, null, false, null],
      [true, ['tablet'], ['desktop', 'wide'], false, null]
    ]);
    expect(pageOutline(fixed, home).review).toMatchObject({ overlaps: ['tablet'], titleGaps: [], missingTitle: false });

    // Overlapping at every size between them, though no two show at every size: the warning still names the sizes and
    // never asks for every other one to be made Heading 2, which would leave desktops without a title.
    (s.pages[home].nodes.n_c as TextNode).styles = { tablet: { hidden: true } };
    const mixed = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(mixed.map((r) => [r.extraTitle ?? false, r.onlyTitleAt ?? null, r.fix ?? null])).toEqual([
      [false, null, null],
      [true, null, 2],
      [true, ['desktop', 'wide'], null]
    ]);
    const [all] = headingWarnings(s);
    expect(all.message).toContain('more than one Heading 1 shows at every size');
    expect(all.message).toContain('make the others Heading 2 where that leaves every size a title');
  });

  it('goes to a flagged heading at a preview size where its warning holds, keeping a width that shows it (#6079)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // The issue's heroes: one hidden on phones, its copy shown on phones and tablets only, so it is a second title on
    // tablets alone; and a heading below them that skips a level, shown on desktops and up.
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h1', text: 'First hero', styles: { phone: { hidden: true } } },
      {
        id: 'n_b',
        tag: 'h1',
        text: 'Second hero',
        styles: { base: { hidden: true }, phone: { hidden: false }, tablet: { hidden: false } }
      },
      { id: 'n_c', tag: 'h3', text: 'Then, at full size', styles: { base: { hidden: true }, desktop: { hidden: false } } }
    ]);
    const rows = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    const [first, second, deep] = rows;
    expect(second).toMatchObject({ extraTitle: true, extraAt: ['tablet'] });
    expect(deep.skip).toBeTruthy();
    // At Desktop the second hero is hidden, and on phones it is the only title: Tablet is where the conflict shows.
    expect(warningPreset(second, 1280)).toBe('tablet');
    expect(warningPreset(second, 390)).toBe('tablet');
    expect(warningPreset(second, 1920)).toBe('tablet');
    // A width already showing it stays, a preset's or not.
    expect(warningPreset(second, 834)).toBeNull();
    expect(warningPreset(second, 900)).toBeNull();
    // A skipped level holds wherever its heading shows: the nearest of those sizes, or none at a width that shows it.
    expect(warningPreset(deep, 834)).toBe('desktop');
    expect(warningPreset(deep, 390)).toBe('desktop');
    expect(warningPreset(deep, 1600)).toBeNull();
    // A second title on desktops only, from a Wide preview (1920 is a Wide screen): Desktop's preset, the nearest.
    expect(warningPreset({ ...second, extraAt: ['desktop'] }, 1920)).toBe('desktop');
    // Of several sizes, the nearest to the width shown.
    expect(warningPreset({ ...second, extraAt: ['phone', 'desktop'] }, 900)).toBe('desktop');
    expect(warningPreset({ ...second, extraAt: ['phone', 'desktop'] }, 700)).toBeNull();
    // A heading that is not flagged never moves the preview.
    expect(first.extraTitle || first.skip).toBeFalsy();
    expect(warningPreset(first, 390)).toBeNull();

    // A skip read from the list may not show at every size its heading does: a Heading 3 on phones and desktops follows
    // a desktop Heading 1 in the list, but on phones the heading before it is a Heading 2, so it skips on desktops only.
    withHeadings(s, home, [
      {
        id: 'n_a',
        tag: 'h1',
        text: 'Phone title',
        styles: { base: { hidden: true }, phone: { hidden: false }, tablet: { hidden: false } }
      },
      { id: 'n_b', tag: 'h2', text: 'Phone section', styles: { base: { hidden: true }, phone: { hidden: false } } },
      { id: 'n_c', tag: 'h1', text: 'Desktop title', styles: { base: { hidden: true }, desktop: { hidden: false } } },
      { id: 'n_d', tag: 'h3', text: 'Both', styles: { tablet: { hidden: true }, desktop: { hidden: false } } }
    ]);
    const [, , , both] = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(both.skip).toEqual({ after: 1, suggest: 2, at: ['desktop', 'wide'] });
    expect(warningPreset(both, 800)).toBe('desktop');
    expect(warningPreset(both, 390)).toBe('desktop');
    expect(warningPreset(both, 1280)).toBeNull();
    // A phone Heading 3 straight after the desktop title skips nowhere it shows (on phones the Heading 2 comes before
    // it): it is still shown where it is, rather than left hidden.
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h1', text: 'Phone title', styles: { base: { hidden: true }, phone: { hidden: false } } },
      { id: 'n_b', tag: 'h2', text: 'Phone section', styles: { base: { hidden: true }, phone: { hidden: false } } },
      { id: 'n_c', tag: 'h1', text: 'Desktop title', styles: { phone: { hidden: true } } },
      { id: 'n_e', tag: 'h3', text: 'Phone only', styles: { base: { hidden: true }, phone: { hidden: false } } }
    ]);
    const phoneOnly = pageOutline(s, home).rows.find((r) => r.heading.nodeId === 'n_e')!;
    expect(phoneOnly.skip).toEqual({ after: 1, suggest: 2 });
    expect(warningPreset(phoneOnly, 1280)).toBe('phone');
  });

  it('weighs a level several headings share, and a level only a design changes, against every size (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const level = P.choice('Level', 'h1', [
      ['h1', 'H1'],
      ['h2', 'H2']
    ]);
    // Two headings whose level one setting chooses, one shown on phones and the other everywhere else.
    const pair = projectDef(
      s,
      'p_pair',
      { level },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['one', 'two'] },
        { id: 'one', kind: 'text', tag: { $prop: 'level' }, text: 'One' },
        { id: 'two', kind: 'text', tag: { $prop: 'level' }, text: 'Two' }
      ],
      {
        parts: {
          root: { nodeId: 'root', label: 'Root' },
          one: { nodeId: 'one', label: 'One' },
          two: { nodeId: 'two', label: 'Two' }
        }
      }
    );
    const inst: InstanceNode = {
      ...makeInstance(pair, {}),
      overrides: { one: { base: { hidden: true }, phone: { hidden: false } }, two: { phone: { hidden: true } } }
    };
    withHeadings(s, home, [{ id: 'n_p', tag: 'h1', text: 'P', styles: { base: { hidden: true }, phone: { hidden: false } } }]);
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds.push(inst.id);
    const rows = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(rows.map((r) => [r.heading.text, r.heading.sizes, r.extraTitle ?? false, r.onlyTitleAt ?? null])).toEqual([
      ['P', ['phone'], false, null],
      ['One', ['phone'], true, ['tablet', 'desktop', 'wide']],
      ['Two', ['tablet', 'desktop', 'wide'], false, null]
    ]);

    // A on phones and tablets, B (a design's own Heading 1) and C on tablets and up: C's one-click change is offered,
    // and B, which only a change to its design could lower, keeps its level for desktops.
    const fixedDef = projectDef(s, 'p_fixed', {}, [{ id: 'title', kind: 'text', tag: 'h1', text: 'B' }]);
    const b: InstanceNode = { ...makeInstance(fixedDef, {}), overrides: { root: { phone: { hidden: true } } } };
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h1', text: 'A', styles: { base: { hidden: true }, phone: { hidden: false }, tablet: { hidden: false } } },
      { id: 'n_c', tag: 'h1', text: 'C', styles: { phone: { hidden: true } } }
    ]);
    s.pages[home].nodes[b.id] = b;
    s.pages[home].rootIds.splice(1, 0, b.id);
    const mixed = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(mixed.map((r) => [r.heading.text, r.onlyTitleAt ?? null, r.onlyOnceChanged ?? false, r.fix ?? null])).toEqual([
      ['A', null, false, null],
      ['B', ['desktop', 'wide'], true, null],
      ['C', null, false, 2]
    ]);
  });

  it('reads a heading inside a part of a placed section that the placement hides at some sizes (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // A section whose title sits in a container part, the container hidden on phones; then a phone-only title.
    const hero = projectDef(
      s,
      'p_hero',
      {},
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['wrap'] },
        { id: 'wrap', kind: 'element', tag: 'div', children: ['title'] },
        { id: 'title', kind: 'text', tag: 'h1', text: 'Hero' }
      ],
      { parts: { root: { nodeId: 'root', label: 'Section' }, wrap: { nodeId: 'wrap', label: 'Container' } } }
    );
    const inst: InstanceNode = { ...makeInstance(hero, {}), overrides: { wrap: { phone: { hidden: true } } } };
    withHeadings(s, home, [{ id: 'n_p', tag: 'h1', text: 'P', styles: { base: { hidden: true }, phone: { hidden: false } } }]);
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds.unshift(inst.id);
    expect(own(s, home).map((h) => [h.text, h.sizes])).toEqual([
      ['Hero', ['tablet', 'desktop', 'wide']],
      ['P', ['phone']]
    ]);
    // The phone title is the only one there: not flagged, and not offered Heading 2.
    const rows = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(rows.map((r) => [r.extraTitle ?? false, r.fix ?? null])).toEqual([
      [false, null],
      [false, null]
    ]);
    expect(headingWarnings(s)).toEqual([]);
    // A rule for a narrow query container on another part may undo the hide (two parts may name one element): the hero
    // is then not certainly hidden on phones, and both titles are reported, as before sizes were read.
    (s.pages[home].nodes[inst.id] as InstanceNode).overrides = {
      wrap: { phone: { hidden: true } },
      root: { 'cq-narrow': { layout: 'block' } }
    } as never;
    expect(own(s, home).find((h) => h.text === 'Hero')?.sizesUnsure).toBe(true);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    (s.pages[home].nodes[inst.id] as InstanceNode).overrides = { wrap: { phone: { hidden: true } } };
    // A hand-edited variant axis left empty is read past.
    hero.variantAxes = {
      look: null,
      tone: { label: 'Tone', default: 'b', options: { a: null, b: { label: 'B', styles: { root: { wide: { hidden: false } } } } } }
    } as never;
    expect(() => own(s, home)).not.toThrow();
    delete hero.variantAxes;

    // A component placed inside the container: its heading is hidden on phones with the container.
    const inner = projectDef(s, 'p_inner_title', {}, [{ id: 'title', kind: 'text', tag: 'h1', text: 'Inner' }]);
    const nest = projectDef(
      s,
      'p_nest',
      {},
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['wrap'] },
        { id: 'wrap', kind: 'element', tag: 'div', children: ['nested'] },
        { ...makeInstance(inner, {}), id: 'nested' }
      ],
      { parts: { root: { nodeId: 'root', label: 'Section' }, wrap: { nodeId: 'wrap', label: 'Container' } } }
    );
    const nestInst: InstanceNode = { ...makeInstance(nest, {}), overrides: { wrap: { phone: { hidden: true } } } };
    delete s.pages[home].nodes[inst.id];
    s.pages[home].nodes[nestInst.id] = nestInst;
    s.pages[home].rootIds[0] = nestInst.id;
    // A heading in a nested component, which its own design may show or hide at any size: read as shown at every size,
    // as before sizes were read, so the phone's two titles are reported, and neither is offered as the one to change.
    expect(own(s, home).map((h) => [h.text, h.sizes, h.sizesUnsure ?? false])).toEqual([
      ['Inner', undefined, true],
      ['P', ['phone'], false]
    ]);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
    expect(
      pageOutline(s, home)
        .rows.filter((r) => r.fix)
        .map((r) => r.heading.text)
    ).toEqual([]);

    // A hand-edited design whose detached node lists itself and the title as children still reads, once.
    const looped = projectDef(
      s,
      'p_looped',
      {},
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['wrap'] },
        { id: 'wrap', kind: 'element', tag: 'div', children: ['title'] },
        { id: 'title', kind: 'text', tag: 'h1', text: 'Looped' },
        { id: 'loop', kind: 'element', tag: 'div', children: ['loop', 'title'] }
      ],
      { parts: { root: { nodeId: 'root', label: 'Section' }, wrap: { nodeId: 'wrap', label: 'Container' } } }
    );
    const loopInst = makeInstance(looped, {});
    s.pages[home].nodes[loopInst.id] = loopInst;
    s.pages[home].rootIds.push(loopInst.id);
    expect(own(s, home).map((h) => h.text)).toEqual(['Inner', 'P', 'Looped']);
  });

  it('never takes a heading whose sizes are not certain as the title left at a size (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // A component inside a section: its design could hide its Heading 1 at sizes the page cannot read.
    const inner = projectDef(s, 'p_unsure_title', {}, [{ id: 'title', kind: 'text', tag: 'h1', text: 'Inner' }]);
    const outer = projectDef(s, 'p_unsure', {}, [
      { id: 'root', kind: 'element', tag: 'section', children: ['nested'] },
      { ...makeInstance(inner, {}), id: 'nested' }
    ]);
    const placed = makeInstance(outer, {});
    withHeadings(s, home, [{ id: 'n_p', tag: 'h1', text: 'P', styles: { base: { hidden: true }, phone: { hidden: false } } }]);
    s.pages[home].nodes[placed.id] = placed;
    s.pages[home].rootIds.unshift(placed.id);
    const outline = pageOutline(s, home);
    const rows = outline.rows.filter((r) => r.heading.owner.kind === 'page');
    expect(rows.map((r) => [r.heading.text, r.heading.sizesUnsure ?? false])).toEqual([
      ['Inner', true],
      ['P', false]
    ]);
    // P is another title on phones, but the only one surely shown there: kept, with no fix, and none for the AI either.
    expect(rows[1]).toMatchObject({ extraTitle: true, onlyTitleAt: ['phone'] });
    expect(rows[1].fix).toBeUndefined();
    const [warning] = headingWarnings(s);
    expect(warning.code).toBe('HEADING_MULTIPLE_H1');
    expect(diagnosticHandoff(s, warning)).toBeNull();
    // An all-size page title surely covers phones: P can then be made Heading 2, and the AI is asked to keep each size's title.
    s.pages[home].nodes.n_top = { id: 'n_top', kind: 'text', tag: 'h1', text: 'Top' };
    s.pages[home].rootIds.unshift('n_top');
    const fixed = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(fixed.find((r) => r.heading.text === 'P')?.fix).toBe(2);

    // Page content shown through a design's slot is not certain either: the design may hide the slot at some sizes.
    const slotted = projectDef(
      s,
      'p_slotted',
      {},
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['wrap'] },
        { id: 'wrap', kind: 'element', tag: 'div', children: ['outlet'], styles: { phone: { hidden: true } } },
        { id: 'outlet', kind: 'slot', slot: 'content' }
      ],
      { slots: { content: { label: 'Content' } } }
    );
    const holder: InstanceNode = { ...makeInstance(slotted, {}), slots: { content: ['n_in'] } };
    withHeadings(s, home, [{ id: 'n_q', tag: 'h1', text: 'Q', styles: { base: { hidden: true }, phone: { hidden: false } } }]);
    s.pages[home].nodes[holder.id] = holder;
    s.pages[home].nodes.n_in = { id: 'n_in', kind: 'text', tag: 'h1', text: 'In' };
    s.pages[home].rootIds.unshift(holder.id);
    const viaSlot = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(viaSlot.map((r) => [r.heading.text, r.heading.sizesUnsure ?? false, r.fix ?? null])).toEqual([
      ['In', true, null],
      ['Q', false, null]
    ]);
    expect(viaSlot[1].onlyTitleAt).toEqual(['phone']);
    // The warning still names the possible overlap, and never asks for a heading to be hidden: Q may be the phone's only title.
    const [slotWarning] = headingWarnings(s);
    expect(slotWarning.code).toBe('HEADING_MULTIPLE_H1');
    expect(slotWarning.message).toContain('Check in Preview which heading titles the page on phone');
    expect(slotWarning.message).not.toMatch(/\bhide\b/i);

    // A placed design's own heading shown through the page's slot content, and a page heading whose container-width
    // styles may hide it, are not certain either.
    const managed = projectDef(s, 'p_slot_title', {}, [{ id: 'title', kind: 'text', tag: 'h1', text: 'Managed' }]);
    const inHolder = { ...makeInstance(managed, {}), id: 'n_managed' };
    s.pages[home].nodes.n_managed = inHolder;
    (s.pages[home].nodes[holder.id] as InstanceNode).slots = { content: ['n_managed'] };
    delete s.pages[home].nodes.n_in;
    expect(own(s, home).map((h) => [h.text, h.sizesUnsure ?? false])).toEqual([
      ['Managed', true],
      ['Q', false]
    ]);
    withHeadings(s, home, [
      { id: 'n_cq', tag: 'h1', text: 'Narrow', styles: { 'cq-narrow': { customCss: 'display: none;' } } as never },
      { id: 'n_r', tag: 'h1', text: 'R', styles: { base: { hidden: true }, phone: { hidden: false } } }
    ]);
    const cq = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(cq.map((r) => [r.heading.text, r.heading.sizesUnsure ?? false, r.fix ?? null])).toEqual([
      ['Narrow', true, null],
      ['R', false, null]
    ]);
    // Custom CSS that sets a display or a visibility, which the page does not read (whether the stylesheet keeps it, and
    // what wins), and a disclosure shut until opened, likewise; custom CSS that sets neither is read past.
    for (const customCss of [
      'display: var(--shown);',
      'display: block;',
      'display: none !important;',
      'display: none; pos: relative',
      'visibility: hidden'
    ]) {
      (s.pages[home].nodes.n_cq as TextNode).styles = { phone: { customCss } };
      expect(own(s, home)[0].sizesUnsure).toBe(true);
    }
    (s.pages[home].nodes.n_cq as TextNode).styles = { base: { customCss: 'color: red;' } };
    expect(own(s, home)[0].sizesUnsure).toBeUndefined();
    // A display a browser ignores leaves the hide behind it in force.
    (s.pages[home].nodes.n_cq as TextNode).styles = {
      base: { customCss: 'display: none;' },
      phone: { customCss: 'display: inlineblock;' }
    };
    expect(own(s, home)[0].sizesUnsure).toBe(true);
    (s.pages[home].nodes.n_cq as TextNode).styles = {
      base: { customCss: 'display: none;' },
      phone: { customCss: 'display: block !bogus;' }
    };
    expect(own(s, home)[0].sizesUnsure).toBe(true);
    // Hidden on phones, with an arrangement for a narrow query container, which writes a display there that may win.
    (s.pages[home].nodes.n_cq as TextNode).styles = { phone: { hidden: true }, 'cq-narrow': { layout: 'block' } } as never;
    expect(own(s, home)[0].sizesUnsure).toBe(true);
    // The same arrangement with no hide shows nothing the sizes don't.
    (s.pages[home].nodes.n_cq as TextNode).styles = { 'cq-narrow': { layout: 'block' } } as never;
    expect(own(s, home)[0].sizesUnsure).toBeUndefined();
    s.pages[home].nodes.n_details = { id: 'n_details', kind: 'element', tag: 'details', children: ['n_cq'] } as GraphNode;
    s.pages[home].rootIds[0] = 'n_details';
    expect(own(s, home)[0]).toMatchObject({ text: 'Narrow', sizesUnsure: true });
    // A placed section's heading its design shows on a UI state, which a visitor's choice may turn off; a condition on
    // the placement's own property is read as it stands.
    const shown = projectDef(
      s,
      'p_when',
      { show: P.bool('Show', true) },
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['title', 'fixed'] },
        { id: 'title', kind: 'text', tag: 'h1', text: 'When', when: { $state: 'open' } },
        { id: 'fixed', kind: 'text', tag: 'h1', text: 'Prop', when: { $prop: 'show' } }
      ],
      { state: { open: { type: 'boolean', label: 'Open', initial: true } } }
    );
    const shownInst = makeInstance(shown, {});
    s.pages[home].nodes[shownInst.id] = shownInst;
    s.pages[home].rootIds.push(shownInst.id);
    expect(own(s, home).find((h) => h.text === 'When')?.sizesUnsure).toBe(true);
    expect(own(s, home).find((h) => h.text === 'Prop')?.sizesUnsure).toBeUndefined();
    // An element whose tag a binding chooses could be a disclosure.
    s.pages[home].nodes.n_details = { id: 'n_details', kind: 'element', tag: { $prop: 'tag' }, children: ['n_cq'] } as never;
    expect(own(s, home)[0].sizesUnsure).toBe(true);
    // A visibility setting beside custom CSS that sets a display: the stylesheet decides which wins, so it is uncertain,
    // and no heading is offered as the missing title of a size it may show at.
    withHeadings(s, home, [
      {
        id: 'n_mixed',
        tag: 'h1',
        text: 'Mixed',
        styles: { base: { hidden: true, customCss: 'display: block;' }, phone: { customCss: 'display: block;' } }
      },
      { id: 'n_sub', tag: 'h2', text: 'Sub', styles: { phone: { hidden: true } } }
    ]);
    const mixed = pageOutline(s, home);
    expect(mixed.rows.find((r) => r.heading.text === 'Mixed')?.heading.sizesUnsure).toBe(true);
    expect(mixed.titleFix).toBeUndefined();
  });

  it('names a size without a Heading 1, offers the heading shown only there, and lets custom code cover only its own sizes (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // A phone introduction at Heading 2, and a title for every other size.
    withHeadings(s, home, [
      { id: 'n_intro', tag: 'h2', text: 'Intro', styles: { base: { hidden: true }, phone: { hidden: false } } },
      { id: 'n_title', tag: 'h1', text: 'Title', styles: { phone: { hidden: true } } }
    ]);
    let outline = pageOutline(s, home);
    expect(outline.review).toMatchObject({ missingTitle: true, titleGaps: ['phone'] });
    // Which heading should title the page there is the author's to check: nothing is offered.
    expect(outline.titleFix).toBeUndefined();
    const [warning] = headingWarnings(s);
    expect(warning).toMatchObject({ code: 'HEADING_MISSING_H1' });
    expect(warning.message).toContain('no heading shown on phone is a Heading 1');
    expect(warning.message).toContain('Check in Preview which heading titles the page on phone');
    // A heading shown at every size would be a second title elsewhere: not offered.
    (s.pages[home].nodes.n_intro as TextNode).styles = {};
    outline = pageOutline(s, home);
    expect(outline.review.titleGaps).toEqual(['phone']);
    expect(outline.titleFix).toBeUndefined();
    // Nor one whose sizes are not certain, inside a component within a section, which may be hidden on phones too.
    const inner = projectDef(s, 'p_gap_inner', {}, [{ id: 'title', kind: 'text', tag: { $prop: 'lvl' }, text: 'Nested' }]);
    inner.properties = {
      lvl: P.choice('Level', 'h2', [
        ['h1', 'H1'],
        ['h2', 'H2']
      ])
    };
    const wrapper = projectDef(
      s,
      'p_gap_outer',
      {
        level: P.choice('Level', 'h2', [
          ['h1', 'H1'],
          ['h2', 'H2']
        ])
      },
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['nested'] },
        { ...makeInstance(inner, {}), id: 'nested', props: { lvl: { $prop: 'level' } } }
      ]
    );
    const placedNest: InstanceNode = {
      ...makeInstance(wrapper, {}),
      props: { level: 'h2' },
      overrides: { root: { base: { hidden: true }, phone: { hidden: false } } }
    };
    s.pages[home].nodes[placedNest.id] = placedNest;
    s.pages[home].rootIds = [placedNest.id, 'n_title'];
    outline = pageOutline(s, home);
    expect(outline.review.titleGaps).toEqual(['phone']);
    // Its level is the placement's to change, so only its uncertain sizes keep it from being offered.
    expect(outline.rows.find((r) => r.heading.text === 'Nested')?.heading).toMatchObject({ sizesUnsure: true, levels: [1, 2] });
    expect(outline.titleFix).toBeUndefined();

    // Custom code, whose headings are not read, may hold a title at any size: a hide on its placement reaches only the
    // element the code gives the placement's class.
    s.components.code_banner = {
      ...projectDef(s, 'code_banner', {}, [{ id: 'x', kind: 'divider' }]),
      kind: 'code',
      tree: undefined,
      source: '<h1>Welcome</h1>'
    };
    const code = makeInstance(s.components.code_banner, {});
    s.pages[home].nodes[code.id] = code;
    s.pages[home].rootIds.push(code.id);
    expect(headingWarnings(s)).toEqual([]);
    (s.pages[home].nodes[code.id] as InstanceNode).overrides = { root: { phone: { hidden: true } } };
    expect(headingWarnings(s)).toEqual([]);
    // With the code's title the only one, no heading is offered as the page's title.
    s.pages[home].nodes.n_intro = { id: 'n_intro', kind: 'text', tag: 'h2', text: 'Intro' } as GraphNode;
    s.pages[home].rootIds = ['n_intro', code.id];
    outline = pageOutline(s, home);
    expect(outline.review.missingTitle).toBe(false);
    expect(outline.titleFix).toBeUndefined();
    // With no code and no Heading 1 anywhere, the first heading is offered, as before.
    s.pages[home].rootIds = ['n_intro'];
    expect(pageOutline(s, home).titleFix?.heading.text).toBe('Intro');
  });

  it('names only the Heading 1s that show together, and reads a heading inside sections hidden at different sizes (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    withHeadings(s, home, [
      { id: 'n_desk', tag: 'h1', text: 'Desk', styles: { base: { hidden: true }, desktop: { hidden: false } } },
      { id: 'n_x', tag: 'h1', text: 'X', styles: { base: { hidden: true }, tablet: { hidden: false } } },
      { id: 'n_y', tag: 'h1', text: 'Y', styles: { base: { hidden: true }, phone: { hidden: false }, tablet: { hidden: false } } }
    ]);
    const [warning] = headingWarnings(s);
    expect(warning.message).toContain('more than one Heading 1 shows on tablet (“X” and “Y”)');
    // A heading hidden on wide screens, inside a section hidden on phones: tablets and desktops.
    s.pages[home].nodes.s_box = {
      id: 's_box',
      kind: 'element',
      tag: 'section',
      children: ['n_in'],
      styles: { phone: { hidden: true } }
    } as GraphNode;
    s.pages[home].nodes.n_in = { id: 'n_in', kind: 'text', tag: 'h2', text: 'Inside', styles: { wide: { hidden: true } } } as GraphNode;
    s.pages[home].rootIds.push('s_box');
    expect(own(s, home).find((h) => h.text === 'Inside')?.sizes).toEqual(['tablet', 'desktop']);
    // Shown only on phones inside a section hidden on phones: the sizes read here leave it none, but its own styles do
    // not hide it everywhere, so it stays, as not certain, read as shown at every size.
    s.pages[home].nodes.n_in = {
      id: 'n_in',
      kind: 'text',
      tag: 'h2',
      text: 'Inside',
      styles: { base: { hidden: true }, phone: { hidden: false } }
    } as GraphNode;
    const inside = own(s, home).find((h) => h.text === 'Inside')!;
    expect([inside.sizes, inside.sizesUnsure]).toEqual([undefined, true]);
  });

  it('cannot say a page with custom code has no title, since the code’s headings are unknown', () => {
    const s = fresh();
    const home = s.site.homePageId;
    s.components.code_banner = {
      ...projectDef(s, 'code_banner', {}, [{ id: 'x', kind: 'divider' }]),
      kind: 'code',
      tree: undefined,
      source: '<h1>Welcome</h1>'
    };
    const code = makeInstance(s.components.code_banner, {});
    withHeadings(s, home, [{ id: 'n_a', tag: 'h2', text: 'Services' }]);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
    s.pages[home].nodes[code.id] = code;
    s.pages[home].rootIds.unshift(code.id);
    expect(pageOutline(s, home).uninspected).toBe(true);
    expect(headingWarnings(s)).toEqual([]);
  });

  it('counts slot content a design shows twice through two slots of one name', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const def = projectDef(
      s,
      'p_twice',
      {},
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['a', 'b'] },
        { id: 'a', kind: 'slot', slot: 'content' },
        { id: 'b', kind: 'slot', slot: 'content' }
      ],
      { slots: { content: { label: 'Content' } } }
    );
    const inst: InstanceNode = { ...makeInstance(def, {}), slots: { content: ['n_title'] } };
    withHeadings(s, home, []);
    s.pages[home].nodes = { [inst.id]: inst, n_title: { id: 'n_title', kind: 'text', tag: 'h1', text: 'Twice' } };
    s.pages[home].rootIds = [inst.id];
    expect(own(s, home)).toEqual([expect.objectContaining({ text: 'Twice', repeated: true })]);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MULTIPLE_H1']);
  });
});

describe('heading review in Project health', () => {
  it('warns about a second page title without blocking saving or export, and keeps the unlinked button warnings', () => {
    const { s, pageId, heroId } = contactWithHero();
    const found = headingWarnings(s);
    expect(found).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'HEADING_MULTIPLE_H1', owner: { kind: 'page', id: pageId }, nodeId: heroId })
    ]);
    expect(found[0].message).toBe(
      `Contact: 2 headings are Heading 1s (“Let’s talk” and “${HERO_HEADING}”), so screen readers announce more than one page title. Keep the page’s title as Heading 1 and make the others Heading 2, unless they are meant to be titles.`
    );
    expect(found.some(blocksSaving)).toBe(false);
    expect(validateState(s).filter((d) => d.code === 'BUTTON_UNLINKED')).toHaveLength(2);
    // Save gates skip the review: it can never block a change.
    expect(validateState(s, { sectionLinks: false }).filter((d) => d.code.startsWith('HEADING_'))).toEqual([]);
  });

  it('clears the warning once the hero is a Heading 2, which keeps its look and renders an h2', async () => {
    const { s, pageId, heroId } = contactWithHero();
    const before = structuredClone(s.pages[pageId].nodes[heroId]);
    const r = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: heroId, prop: 'headingLevel', value: 'h2' }
    ]).state;
    expect(rows(r, pageId).slice(0, 2)).toEqual([
      [1, 'Let’s talk'],
      [2, HERO_HEADING]
    ]);
    expect(headingWarnings(r)).toEqual([]);
    // Only the level changed: no style override, variant or other content.
    expect(r.pages[pageId].nodes[heroId]).toEqual({ ...before, props: { ...(before as InstanceNode).props, headingLevel: 'h2' } });
    // The exported Contact page renders the hero's heading as an h2, and only the introduction's as an h1.
    const html = (await serverHtml(generateProject(r), 'heading-outline-', 'src/routes/contact/+page.svelte')).replace(
      /<!--[\s\S]*?-->/g,
      ''
    );
    expect(html).toMatch(new RegExp(`<h2[^>]*>${HERO_HEADING}</h2>`));
    expect([...html.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1])).toEqual(['Let’s talk']);
  });

  it('warns when a page has no Heading 1, but not when the page is empty', () => {
    const { s: withHero, pageId, heroId } = contactWithHero();
    const contact = { id: pageId };
    const s = applyOperations(withHero, [{ type: 'node.remove', owner: { kind: 'page', id: pageId }, nodeId: heroId }]).state;
    const intro = s.pages[contact.id].rootIds[0];
    const r = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: contact.id }, nodeId: intro, prop: 'headingLevel', value: 'h2' }
    ]).state;
    expect(headingWarnings(r)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        code: 'HEADING_MISSING_H1',
        owner: { kind: 'page', id: contact.id },
        message:
          'Contact: no heading is a Heading 1, so the page has no title for screen readers to announce. Make the page’s main heading Heading 1.'
      })
    ]);
    withHeadings(r, contact.id, []);
    expect(headingWarnings(r)).toEqual([]);
  });

  it('warns about a skipped level and names the level that follows on', () => {
    const s = fresh();
    const home = s.site.homePageId;
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h1', text: 'Home' },
      { id: 'n_b', tag: 'h2', text: 'Services' },
      { id: 'n_c', tag: 'h4', text: 'Planning' },
      { id: 'n_d', tag: 'h3', text: 'Delivery' },
      { id: 'n_e', tag: 'h2', text: 'Contact' },
      { id: 'n_f', tag: 'h5', text: 'Hours' }
    ]);
    expect(pageHeadings(s, home, { shell: false }).review.skips).toEqual([
      { index: 2, after: 2, suggest: 3 },
      { index: 5, after: 2, suggest: 3 }
    ]);
    expect(headingWarnings(s)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        code: 'HEADING_LEVEL_SKIP',
        nodeId: 'n_c',
        message: 'Home: “Planning” is a Heading 4 right after a Heading 2, so the outline skips a level. Make it Heading 3.'
      }),
      expect.objectContaining({
        code: 'HEADING_LEVEL_SKIP',
        nodeId: 'n_f',
        message: 'Home: “Hours” is a Heading 5 right after a Heading 2, so the outline skips a level. Make it Heading 3.'
      })
    ]);
  });

  it('finds nothing to review on the starter sites', () => {
    expect(headingWarnings(fresh())).toEqual([]);
    expect(headingWarnings(createStarterState('blank', 'Blank', false))).toEqual([]);
  });

  it('offers a heading level once an older installed hero is updated from the theme', async () => {
    // Foundation's sections under another theme's name, with its centered hero a design (Foundation's is code, whose
    // headings are not read here), and a site on that theme.
    const author = testPack('outline-theme');
    const others = getTheme('foundation')
      .components.filter((c) => c.componentId !== 'hero.centered')
      .map((c) => author.adopt(c));
    registerBeside(author.define([...others, author.managed(heroSpec())]));
    try {
      const site = createStarterState('blank', 'Test Studio', false, 'outline-theme');
      const pageId = site.site.homePageId;
      withHeadings(site, pageId, [{ id: 'n_intro', tag: 'h1', text: 'Let’s talk' }]);
      const s = applyOperations(site, [
        { type: 'node.insert', owner: { kind: 'page', id: pageId }, componentId: 'hero.centered', index: 1 }
      ]).state;
      const hero = s.components['outline-theme.hero.centered'];
      // The hero as installed before its heading level could be chosen.
      delete hero.properties.headingLevel;
      (hero.tree!.nodes.heading as TextNode).tag = 'h1';
      s.themeLock.components[hero.id].hash = definitionHash(hero);
      expect(own(s, pageId)[1].levelSource).toBeUndefined();
      expect(themeUpdates(s).available.map((u) => u.id)).toContain(hero.id);
      const next = applyOperations(s, [{ type: 'theme.refresh' }]).state;
      expect(own(next, pageId)[1]).toMatchObject({ level: 1, levelSource: { kind: 'prop', prop: 'headingLevel' } });
    } finally {
      await restorePacks();
    }
  });
});

describe('page outline rows and fixes', () => {
  // #1898: a page led by the release's contact form, search, table, video or signup can make its heading the page title.
  for (const [componentId, heading, level] of [
    ['contact.form', 'Book a demonstration', 2],
    ['site.search', 'Find a room', 2],
    ['data.table', 'Room rates', 2],
    ['media.video', 'Watch the tour', 2],
    ['block.signup', 'Hear about new rooms', 3]
  ] as const) {
    it(`fixes a page led by the release's ${componentId} with Heading 1 in one edit`, () => {
      const s = fresh();
      const contact = pageAt(s, '/contact/');
      const owner = { kind: 'page' as const, id: contact.id };
      withHeadings(s, contact.id, []);
      const r = applyOperations(s, [{ type: 'node.insert', owner, componentId, props: { heading } }]).state;
      const nodeId = r.pages[contact.id].rootIds[0];
      expect(own(r, contact.id)).toEqual([
        expect.objectContaining({
          level,
          text: heading,
          nodeId,
          levelSource: { kind: 'prop', prop: 'headingLevel' },
          levels: [1, 2, 3, 4, 5, 6]
        })
      ]);
      expect(headingWarnings(r).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
      const { titleFix } = pageOutline(r, contact.id);
      const ops = headingLevelOps(titleFix!.heading, 1)!;
      expect(ops).toEqual([{ type: 'instance.setProp', owner, nodeId, prop: 'headingLevel', value: 'h1' }]);
      const fixed = applyOperations(r, ops).state;
      expect(rows(fixed, contact.id)).toEqual([[1, heading]]);
      expect(headingWarnings(fixed)).toEqual([]);
      // Any level the placement chooses is the one the outline reads.
      const deeper = applyOperations(fixed, [{ type: 'instance.setProp', owner, nodeId, prop: 'headingLevel', value: 'h5' }]).state;
      expect(rows(deeper, contact.id)).toEqual([[5, heading]]);
    });
  }

  it('names the page title, flags the second Heading 1, and fixes it in one edit that selects nothing new', () => {
    const { s, pageId, heroId } = contactWithHero();
    const { rows, review, titleFix } = pageOutline(s, pageId);
    expect(review.extraTitles).toBe(true);
    expect(titleFix).toBeUndefined();
    expect(rows[0]).toMatchObject({ title: true, heading: { text: 'Let’s talk' } });
    expect(rows[0].fix).toBeUndefined();
    expect(rows[1]).toMatchObject({ extraTitle: true, fix: 2 });
    // Selecting the row selects the heading part of the hero placed on the page.
    expect(headingTarget(s, rows[1].heading)).toEqual({
      owner: { kind: 'page', id: pageId },
      instancePath: [heroId],
      nodeId: 'heading',
      partId: 'heading'
    });
    const ops = headingLevelOps(rows[1].heading, rows[1].fix!)!;
    expect(ops).toEqual([
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: heroId, prop: 'headingLevel', value: 'h2' }
    ]);
    const after = applyOperations(s, ops).state;
    const next = pageOutline(after, pageId);
    expect(next.rows[1]).toMatchObject({ heading: { level: 2 } });
    expect(next.rows[1].extraTitle).toBeUndefined();
    expect(next.review.extraTitles).toBe(false);
    expect(headingWarnings(after)).toEqual([]);
  });

  it('offers the first heading as the page title when there is none, and fixes a skipped level on a page’s own heading', () => {
    const s = fresh();
    const home = s.site.homePageId;
    withHeadings(s, home, [
      { id: 'n_a', tag: 'h2', text: 'Welcome' },
      { id: 'n_b', tag: 'h4', text: 'Planning' }
    ]);
    const { rows, titleFix } = pageOutline(s, home);
    expect(titleFix?.heading.nodeId).toBe('n_a');
    expect(headingTarget(s, titleFix!.heading)).toEqual({ owner: { kind: 'page', id: home }, instancePath: [], nodeId: 'n_a' });
    const own = rows.filter((r) => r.heading.owner.kind === 'page');
    expect(own[1]).toMatchObject({ skip: { after: 2, suggest: 3 }, fix: 3 });
    const fixed = applyOperations(s, [...headingLevelOps(titleFix!.heading, 1)!, ...headingLevelOps(own[1].heading, 3)!]).state;
    expect(rows.length).toBe(pageOutline(fixed, home).rows.length);
    // Now a Heading 1 then a Heading 3: the skip moved, and its fix follows on from the new title.
    expect(
      pageOutline(fixed, home)
        .rows.filter((r) => r.heading.owner.kind === 'page')
        .map((r) => [r.heading.level, r.fix ?? null])
    ).toEqual([
      [1, null],
      [3, 2]
    ]);
  });

  it('offers no one-step fix for a level several headings share, which would change them all', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const def = projectDef(
      s,
      'p_pair',
      {
        level: P.choice('Level', 'h1', [
          ['h1', 'H1'],
          ['h2', 'H2']
        ])
      },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['one', 'two'] },
        { id: 'one', kind: 'text', tag: { $prop: 'level' }, text: 'One' },
        { id: 'two', kind: 'text', tag: { $prop: 'level' }, text: 'Two' }
      ]
    );
    const inst = makeInstance(def, {});
    withHeadings(s, home, []);
    s.pages[home].nodes = { [inst.id]: inst };
    s.pages[home].rootIds = [inst.id];
    const { rows } = pageOutline(s, home);
    expect(
      rows.filter((r) => r.heading.owner.kind === 'page').map((r) => [r.title ?? false, r.extraTitle ?? false, r.fix ?? null])
    ).toEqual([
      [true, false, null],
      [false, true, null]
    ]);
    // Below a title of the page's own, both skip a level at Heading 3, and still neither offers a fix.
    s.pages[home].nodes.n_top = { id: 'n_top', kind: 'text', tag: 'h1', text: 'Top' };
    s.pages[home].rootIds.unshift('n_top');
    def.properties.level = P.choice('Level', 'h1', [
      ['h1', 'H1'],
      ['h2', 'H2'],
      ['h3', 'H3']
    ]);
    (s.pages[home].nodes[inst.id] as InstanceNode).props.level = 'h3';
    const skipped = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(skipped.map((r) => [r.heading.level, r.skip?.suggest ?? null, r.fix ?? null])).toEqual([
      [1, null, null],
      [3, 2, null],
      [3, null, null]
    ]);
  });

  it.each(['h1', 'h2'])('offers no one-step fix for a level a design also reads to decide what shows (shown for %s)', (shownFor) => {
    const s = fresh();
    const home = s.site.homePageId;
    // Shown now (h1), or shown only once the fix were made (h2).
    const def = projectDef(
      s,
      'p_cond',
      {
        level: P.choice('Level', 'h1', [
          ['h1', 'H1'],
          ['h2', 'H2']
        ])
      },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['note', 'title'] },
        { id: 'note', kind: 'text', tag: 'p', text: 'Shown for one level only', when: { ref: { $prop: 'level' }, eq: shownFor } },
        { id: 'title', kind: 'text', tag: { $prop: 'level' }, text: 'Second' }
      ]
    );
    const inst = makeInstance(def, {});
    withHeadings(s, home, [{ id: 'n_a', tag: 'h1', text: 'First' }]);
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds.push(inst.id);
    const row = pageOutline(s, home).rows.find((r) => r.heading.text === 'Second')!;
    expect(row).toMatchObject({ extraTitle: true, heading: { levelConditions: true } });
    expect(row.fix).toBeUndefined();
  });

  it('offers no one-step fix for a level a property’s conditional default follows, when the design reads that property (#5711)', () => {
    const s = fresh();
    const home = s.site.homePageId;
    // “Show” defaults to true only while the level is Heading 1, and decides whether the first title shows.
    const def = projectDef(
      s,
      'p_follow',
      {
        level: P.choice('Level', 'h1', [
          ['h1', 'H1'],
          ['h2', 'H2']
        ]),
        show: { ...P.bool('Show', false), conditionalDefaults: [{ when: { prop: 'level', equals: 'h1' }, value: true }] }
      },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['first', 'title'] },
        { id: 'first', kind: 'text', tag: 'h1', text: 'Shown', when: { $prop: 'show' } },
        { id: 'title', kind: 'text', tag: { $prop: 'level' }, text: 'Second' }
      ]
    );
    const inst = makeInstance(def, {});
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds = [inst.id];
    const row = pageOutline(s, home).rows.find((r) => r.heading.text === 'Second')!;
    expect(row).toMatchObject({ extraTitle: true, heading: { levelConditions: true } });
    expect(row.fix).toBeUndefined();
    // Conditional defaults a hand-edited file left malformed are read as following nothing.
    (def.properties.show as { conditionalDefaults?: unknown }).conditionalDefaults = {};
    expect(() => pageOutline(s, home)).not.toThrow();
    (def.properties.show as { conditionalDefaults?: unknown }).conditionalDefaults = [{ value: true }, null];
    expect(() => pageOutline(s, home)).not.toThrow();
  });

  it('keys each row apart, even headings a list shows through one nested placement', () => {
    const s = fresh();
    const home = s.site.homePageId;
    projectDef(s, 'p_card', { t: P.str('Title', 'x') }, [{ id: 'title', kind: 'text', tag: 'h2', text: { $prop: 't' } }]);
    const list = projectDef(
      s,
      'p_list',
      { items: P.list('Items', 'Item', { title: P.str('Title', 'x') }, [{ title: 'One' }, { title: 'Two' }]) },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['each'] },
        { id: 'each', kind: 'repeat', list: { $prop: 'items' }, children: ['card'] },
        { id: 'card', kind: 'instance', definitionId: 'p_card', props: { t: { $item: 'title' } } }
      ]
    );
    const inst = makeInstance(list, {});
    withHeadings(s, home, [{ id: 'n_a', tag: 'h1', text: 'Top' }]);
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds.push(inst.id);
    const own = pageOutline(s, home).rows.filter((r) => r.heading.owner.kind === 'page');
    expect(own.map((r) => r.heading.text)).toEqual(['Top', 'One', 'Two']);
    expect(new Set(own.map((r) => r.key)).size).toBe(3);
    // Inside a list, a nested heading selects its placement on the page.
    expect(own[1].heading.instancePath).toBeUndefined();
  });

  it('changes a skipping subheading’s level in its rich text, leaving the rest of the text as it was', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h1', text: 'About' }]);
    const body = [
      { type: 'p', spans: [{ text: 'Words.' }] },
      { type: 'h4', spans: [{ text: 'Planning', strong: true }] },
      { type: 'h4', spans: [{ text: 'Planning' }] },
      { type: 'blockquote', spans: [{ text: 'Said.' }] }
    ];
    const placed = applyOperations(s, [
      { type: 'node.insert', owner, componentId: 'content.text', props: { heading: 'How we work', body } }
    ]).state;
    const before = pageOutline(placed, about.id).rows.filter((x) => x.heading.text === 'Planning');
    expect(before.map((x) => [x.skip?.suggest, x.fix])).toEqual([
      [3, 3],
      [undefined, undefined]
    ]);
    const nodeId = before[0].heading.nodeId;
    const fixed = applyOperations(placed, headingLevelOps(before[0].heading, before[0].fix!)!).state;
    const stored = (fixed.pages[about.id].nodes[nodeId] as InstanceNode).props.body as Array<{ type: string }>;
    const was = (placed.pages[about.id].nodes[nodeId] as InstanceNode).props.body as Array<{ type: string }>;
    expect(stored).toEqual(was.map((b, i) => (i === 1 ? { ...b, type: 'h3' } : b)));
    const after = pageOutline(fixed, about.id).rows;
    expect(after.filter((x) => x.skip)).toEqual([]);
    expect(after.find((x) => x.heading.text === 'Planning')!.key).toBe(before[0].key);
  });

  it('changes a subheading in a rich text node of the page’s own', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h2', text: 'About' }]);
    const node: TextNode = {
      id: 'n_rich',
      kind: 'text',
      tag: 'div',
      rich: true,
      text: [
        { type: 'p', spans: [{ text: 'Before.' }] },
        { type: 'h4', spans: [{ text: 'Deep' }] }
      ],
      styles: {}
    };
    s.pages[about.id].nodes[node.id] = node;
    s.pages[about.id].rootIds.push(node.id);
    const row = pageOutline(s, about.id).rows.find((x) => x.heading.text === 'Deep')!;
    expect(row.fix).toBe(3);
    const fixed = applyOperations(s, headingLevelOps(row.heading, 3)!).state;
    expect((fixed.pages[about.id].nodes.n_rich as TextNode).text).toEqual([
      { type: 'p', spans: [{ text: 'Before.' }] },
      { type: 'h3', spans: [{ text: 'Deep' }] }
    ]);
  });

  it('changes a subheading in one list item’s text, in a list the placement shows from its design', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h2', text: 'About' }]);
    const items = [
      { id: 'i_one', copy: [{ type: 'h4', spans: [{ text: 'Deep' }] }] },
      { id: 'i_two', copy: [{ type: 'p', spans: [{ text: 'Kept.' }] }] }
    ];
    const def = projectDef(
      s,
      'p_list',
      {
        items: {
          type: 'list',
          label: 'Items',
          itemLabel: 'Item',
          fields: { copy: { type: 'richtext', label: 'Copy', default: [] } },
          default: items
        }
      },
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['each'] } as GraphNode,
        { id: 'each', kind: 'repeat', list: { $prop: 'items' }, children: ['copy'] } as GraphNode,
        { id: 'copy', kind: 'text', tag: 'div', rich: true, text: { $item: 'copy' } } as GraphNode
      ]
    );
    const inst = makeInstance(def, {});
    delete inst.props.items;
    s.pages[about.id].nodes[inst.id] = inst;
    s.pages[about.id].rootIds.push(inst.id);
    const row = pageOutline(s, about.id).rows.find((x) => x.heading.text === 'Deep')!;
    expect(row.heading.textSource).toMatchObject({ kind: 'prop', prop: 'items', itemId: 'i_one', field: 'copy', block: 0 });
    expect(row.fix).toBe(3);
    const fixed = applyOperations(s, headingLevelOps(row.heading, 3)!).state;
    expect((fixed.pages[about.id].nodes[inst.id] as InstanceNode).props.items).toEqual([
      { id: 'i_one', copy: [{ type: 'h3', spans: [{ text: 'Deep' }] }] },
      items[1]
    ]);
  });

  it('changes a subheading an object shows from its property’s default, where the placement sets another field', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h2', text: 'About' }]);
    const def = projectDef(
      s,
      'p_card',
      {
        card: {
          type: 'object',
          label: 'Card',
          fields: { title: { type: 'string', label: 'Title', default: '' }, body: { type: 'richtext', label: 'Body', default: [] } },
          default: { title: 'One', body: [{ type: 'h4', spans: [{ text: 'Inherited' }] }] }
        }
      },
      [{ id: 'body', kind: 'text', tag: 'div', rich: true, text: { $prop: 'card', field: 'body' } } as GraphNode]
    );
    const inst = { ...makeInstance(def, {}), props: { card: { title: 'Mine' } } } as InstanceNode;
    s.pages[about.id].nodes[inst.id] = inst;
    s.pages[about.id].rootIds.push(inst.id);
    const row = pageOutline(s, about.id).rows.find((x) => x.heading.text === 'Inherited')!;
    expect(row.fix).toBe(3);
    const fixed = applyOperations(s, headingLevelOps(row.heading, 3)!).state;
    expect((fixed.pages[about.id].nodes[inst.id] as InstanceNode).props.card).toEqual({
      title: 'Mine',
      body: [{ type: 'h3', spans: [{ text: 'Inherited' }] }]
    });
  });

  it('offers no one-click fix for text shown twice, or for a design’s own words', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_title', tag: 'h2', text: 'About' }]);
    const rich = (id: string, text: unknown) => ({ id, kind: 'text', tag: 'div', rich: true, text, styles: {} }) as GraphNode;
    const def = projectDef(
      s,
      'twice',
      { body: { type: 'richtext', label: 'Text', default: [{ type: 'h4', spans: [{ text: 'Twice' }] }] } },
      [
        { id: 'root', kind: 'element', tag: 'section', children: ['a', 'b', 'c'], styles: {} } as GraphNode,
        rich('a', { $prop: 'body' }),
        rich('b', { $prop: 'body' }),
        rich('c', [{ type: 'h4', spans: [{ text: 'Own' }] }])
      ]
    );
    const inst = makeInstance(def, {});
    s.pages[about.id].nodes[inst.id] = inst;
    s.pages[about.id].rootIds.push(inst.id);
    const rows = pageOutline(s, about.id).rows;
    const twice = rows.filter((x) => x.heading.text === 'Twice');
    expect(twice.map((x) => [x.fix, x.sharedLevel])).toEqual([
      [undefined, true],
      [undefined, true]
    ]);
    expect(rows.find((x) => x.heading.text === 'Own')!.heading.textSource).toBeUndefined();
  });

  it('opens the level a project design’s headings share in the Inspector, on its placement', () => {
    const s = fresh();
    const home = s.site.homePageId;
    const def = projectDef(
      s,
      'p_pair',
      {
        level: P.choice('Level', 'h4', [
          ['h2', 'H2'],
          ['h3', 'H3'],
          ['h4', 'H4']
        ])
      },
      [
        { id: 'root', kind: 'element', tag: 'div', children: ['a', 'b'] },
        { id: 'a', kind: 'text', tag: { $prop: 'level' }, text: 'First of two' },
        { id: 'b', kind: 'text', tag: { $prop: 'level' }, text: 'Second of two' }
      ]
    );
    const inst = makeInstance(def, {});
    withHeadings(s, home, [
      { id: 'n_title', tag: 'h1', text: 'Title' },
      { id: 'n_section', tag: 'h2', text: 'Section' }
    ]);
    s.pages[home].nodes[inst.id] = inst;
    s.pages[home].rootIds.push(inst.id);
    const row = pageOutline(s, home).rows.find((r) => r.heading.text === 'First of two')!;
    // One setting chooses both levels, so no one-click fix: the row leads to that setting instead.
    expect(row).toMatchObject({ sharedLevel: true, sharedWith: ['Second of two'], skip: { suggest: 3 } });
    expect(row.fix).toBeUndefined();
    expect(levelField(s, row.heading)).toEqual({
      owner: { kind: 'page', id: home },
      nodeId: inst.id,
      prop: 'level',
      label: 'Heading level'
    });
  });

  it('says to add a Heading 2 where text would have to become one', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_a', tag: 'h1', text: 'About' }]);
    const r = placeOn(s, about.id, TEXT, { heading: '', body: [{ type: 'h4', spans: [{ text: 'Deep' }] }] });
    const skip = headingWarnings(r).find((d) => d.code === 'HEADING_LEVEL_SKIP' && d.message.includes('Deep'))!;
    expect(skip.message).toContain('add a Heading 2 above it, then make it Heading 3.');
  });

  it('offers no fix where the level is fixed: rich text under a missing Heading 2, the contact form, an older design', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    withHeadings(s, about.id, [{ id: 'n_a', tag: 'h1', text: 'About' }]);
    const r = placeOn(s, about.id, TEXT, { heading: '', body: [{ type: 'h4', spans: [{ text: 'Deep' }] }] });
    const deep = pageOutline(r, about.id).rows.find((x) => x.heading.text === 'Deep')!;
    expect(deep).toMatchObject({ skip: { after: 1, suggest: 2 } });
    expect(deep.fix).toBeUndefined();
    expect(headingLevelOps(deep.heading, 2)).toBeNull();
  });
});

describe('collection layouts (#2305)', () => {
  /** A team with an entry page and an index, each published, and its entry layout as a new collection has it. */
  function team() {
    const s = applyOperations(fresh(), [
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: true,
        pages: { detail: true, archive: true },
        fields: {
          role: { type: 'string', label: 'Role' },
          team: { type: 'string', label: 'Team' },
          lead: { type: 'boolean', label: 'Lead' }
        }
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false, values: { role: 'Architect' } }
    ]).state;
    const layout = s.collections.team.settings.template!;
    const named = (name: string) => Object.values(layout.nodes).find((n) => n.name === name)!.id;
    return { s, layout, title: named('Title'), header: named('Header column'), reading: named('Reading column') };
  }
  const template = { kind: 'template', id: 'team' } as const;
  const archive = { kind: 'archive', id: 'team' } as const;
  const heading = (id: string, tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5', text: string): TextNode => ({ id, kind: 'text', tag, text });
  /** Adds headings at the end of a layout element's children. */
  const addTo = (tree: { nodes: Record<string, GraphNode> }, parent: string, ...nodes: TextNode[]) => {
    for (const n of nodes) {
      tree.nodes[n.id] = n;
      (tree.nodes[parent] as { children: string[] }).children.push(n.id);
    }
  };

  it('lists the entry title a new layout shows as its Heading 1, with nothing to review', () => {
    const { s, title } = team();
    const outline = pageOutline(s, template);
    expect(outline.rows.map((r) => [r.heading.level, r.heading.field, r.heading.nodeId, !!r.title])).toEqual([[1, 'Title', title, true]]);
    expect(outline.review).toMatchObject({ missingTitle: false, extraTitles: false, skips: [] });
    expect(headingWarnings(s)).toEqual([]);
  });

  /** The team's entry layout made of placed sections alone, given the entry's fields. */
  function placed(...sections: Array<{ componentId: string; props: Record<string, unknown> }>) {
    const { s, layout } = team();
    layout.rootIds = [];
    layout.nodes = {};
    const r = applyOperations(
      s,
      sections.map(({ componentId }) => ({ type: 'node.insert' as const, owner: template, componentId, props: {} }))
    ).state;
    const { rootIds: ids, nodes } = r.collections.team.settings.template!;
    sections.forEach((x, i) => Object.assign((nodes[ids[i]] as InstanceNode).props, x.props));
    return { s: r, ids, nodes };
  }
  const TITLE = { $entry: 'title' };
  const listed = (s: ProjectState) => pageOutline(s, template).rows.map((r) => [r.heading.level, r.heading.text, r.heading.field]);

  it('lists the entry title a placed section shows as its Heading 1, by its field (#6445)', () => {
    const { s, ids } = placed({ componentId: 'intro.page', props: { heading: TITLE, headingLevel: 'h1' } });
    const outline = pageOutline(s, template);
    expect(listed(s)).toEqual([[1, '', 'Title']]);
    expect(headingWords(outline.rows[0].heading)).toBe('Entry’s title');
    expect(outline.rows[0].title).toBe(true);
    expect(outline.review).toMatchObject({ missingTitle: false, extraTitles: false, skips: [] });
    // Its level is the placement's choice, and selecting it selects the section's heading.
    expect(outline.rows[0].heading).toMatchObject({ nodeId: ids[0], levelSource: { kind: 'prop', prop: 'headingLevel' } });
    expect(headingTarget(s, outline.rows[0].heading)).toMatchObject({ owner: template, instancePath: [ids[0]], partId: 'heading' });
    // An entry fills it in: neither a missing title nor an empty heading.
    expect(validateState(s).filter((d) => /HEADING/.test(d.code))).toEqual([]);
    // The issue's gallery, whose pictures the entry gives too.
    const pictures = { $entry: 'field.pictures' };
    expect(listed(placed({ componentId: 'media.gallery', props: { heading: TITLE, headingLevel: 'h1', images: pictures } }).s)).toEqual([
      [1, '', 'Title']
    ]);
    // Without any entry to sample, it is listed all the same.
    s.collections.team.entries = {};
    expect(listed(s)).toEqual([[1, '', 'Title']]);
  });

  it('leaves out a placed section’s heading that has no words or is hidden (#6445)', () => {
    const { s, ids, nodes } = placed({ componentId: 'intro.page', props: { heading: '', headingLevel: 'h1' } });
    expect(listed(s)).toEqual([]);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
    const intro = nodes[ids[0]] as InstanceNode;
    intro.props.heading = TITLE as never;
    expect(listed(s)).toEqual([[1, '', 'Title']]);
    intro.overrides = { heading: { base: { hidden: true } } };
    expect(listed(s)).toEqual([]);
    expect(headingWarnings(s).map((d) => d.code)).toEqual(['HEADING_MISSING_H1']);
  });

  it('reads the entry’s fields given to a menu or schedule, whose code shows its heading, and one inside another design (#6445)', () => {
    for (const componentId of ['pricing.menu', 'content.schedule']) {
      const { s, ids, nodes } = placed({ componentId, props: { heading: { $entry: 'field.role' }, headingLevel: 'h1' } });
      expect(listed(s)[0]).toEqual([1, '', 'Role']);
      (nodes[ids[0]] as InstanceNode).overrides = { heading: { base: { hidden: true } } };
      expect(listed(s).filter(([, , field]) => field)).toEqual([]);
    }

    const around = placed();
    const inner = designOf(around.s, INTRO);
    const outer = projectDef(around.s, 'test.around', { name: P.str('Name', '') }, [
      { id: 'root', kind: 'element', tag: 'div', children: ['n_in'] } as GraphNode,
      {
        id: 'n_in',
        kind: 'instance',
        definitionId: inner.id,
        props: { heading: { $prop: 'name' }, headingLevel: 'h1' }
      } as unknown as GraphNode
    ]);
    around.nodes.n_out = { id: 'n_out', kind: 'instance', definitionId: outer.id, props: { name: TITLE } } as unknown as GraphNode;
    around.ids.push('n_out');
    expect(listed(around.s)).toEqual([[1, '', 'Title']]);
    // Inside a frame that shows only with a picture, which an entry may lack, it is not known to show.
    outer.properties.photo = P.image('Photo');
    outer.tree!.nodes.root.when = { $prop: 'photo' };
    (around.nodes.n_out as InstanceNode).props.photo = { $entry: 'featuredImage' } as never;
    expect(listed(around.s)).toEqual([]);
    // Inside one shown only without words the entry may lack, it may show; without the title, which each has, it never does.
    outer.properties.photo = P.str('Summary', '');
    delete outer.tree!.nodes.root.when;
    outer.tree!.nodes.root.unless = { $prop: 'photo' };
    (around.nodes.n_out as InstanceNode).props.photo = { $entry: 'excerpt' } as never;
    expect(listed(around.s)).toEqual([[1, '', 'Title']]);
    (around.nodes.n_out as InstanceNode).props.photo = TITLE as never;
    expect(listed(around.s)).toEqual([]);
  });

  it('judges no level across the entry’s own text given to a placed section (#6445)', () => {
    const { s, ids, nodes } = placed({ componentId: 'intro.page', props: { heading: TITLE, headingLevel: 'h1' } });
    const text = designOf(s, TEXT);
    nodes.n_text = {
      id: 'n_text',
      kind: 'instance',
      definitionId: text.id,
      props: { heading: '', body: { $entry: 'body' } }
    } as unknown as GraphNode;
    nodes.n_after = heading('n_after', 'h3', 'More from the team');
    ids.push('n_text', 'n_after');
    expect(headingWarnings(s)).toEqual([]);
    // With words of its own there, the step is judged.
    (nodes.n_text as InstanceNode).props.body = [{ type: 'p', spans: [{ text: 'Words' }] }] as never;
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
  });

  it('warns when an entry layout has no Heading 1, two of them, or skips a level, and leads to the heading', () => {
    const missing = team();
    (missing.layout.nodes[missing.title] as TextNode).tag = 'h2';
    expect(headingWarnings(missing.s)).toEqual([
      expect.objectContaining({
        code: 'HEADING_MISSING_H1',
        owner: template,
        nodeId: missing.title,
        message:
          'Team layout: no heading is a Heading 1, so the pages it shows have no title for screen readers to announce. Make the layout’s main heading Heading 1.'
      })
    ]);
    // The outline offers the one-step fix, which settles the warning.
    const fix = pageOutline(missing.s, template).titleFix!;
    expect(fix.heading.nodeId).toBe(missing.title);
    expect(headingWarnings(applyOperations(missing.s, headingLevelOps(fix.heading, 1)!).state)).toEqual([]);

    const twice = team();
    addTo(twice.layout, twice.header, heading('n_again', 'h1', 'Meet the team'));
    expect(headingWarnings(twice.s)).toEqual([
      expect.objectContaining({ code: 'HEADING_MULTIPLE_H1', owner: template, nodeId: 'n_again' })
    ]);
    expect(headingWarnings(twice.s)[0].message).toContain('the entry’s title and “Meet the team”');

    const skip = team();
    addTo(skip.layout, skip.header, heading('n_deep', 'h4', 'Role'));
    expect(headingWarnings(skip.s)).toEqual([
      expect.objectContaining({
        code: 'HEADING_LEVEL_SKIP',
        owner: template,
        nodeId: 'n_deep',
        message: 'Team layout: “Role” is a Heading 4 right after a Heading 1, so the outline skips a level. Make it Heading 2.'
      })
    ]);
    const row = pageOutline(skip.s, template).rows.find((r) => r.heading.nodeId === 'n_deep')!;
    expect(row).toMatchObject({ skip: { after: 1, suggest: 2 }, fix: 2 });
    expect(headingTarget(skip.s, row.heading)).toEqual({ owner: template, instancePath: [], nodeId: 'n_deep' });
    expect(headingWarnings(applyOperations(skip.s, headingLevelOps(row.heading, 2)!).state)).toEqual([]);
  });

  /** A layout of these containers in turn, each with its headings and the condition it shows on. */
  function conditional(...parts: Array<{ on?: Pick<GraphNode, 'when' | 'unless'>; headings: TextNode[] }>) {
    const { s, layout } = team();
    layout.rootIds = parts.map((_, i) => `n_part${i}`);
    layout.nodes = {};
    parts.forEach(({ on, headings }, i) => {
      layout.nodes[`n_part${i}`] = {
        id: `n_part${i}`,
        kind: 'element',
        tag: 'div',
        children: headings.map((h) => h.id),
        ...on
      } as GraphNode;
      for (const h of headings) layout.nodes[h.id] = h;
    });
    return s;
  }
  const ROLE = { $entry: 'field.role' };
  const flagged = (s: ProjectState) => headingWarnings(s).map((d) => [d.code, d.nodeId]);

  it('counts no two Heading 1s together that a condition on one entry field keeps apart (#6919)', () => {
    const a = () => heading('n_a', 'h1', 'With a role');
    const b = () => heading('n_b', 'h1', 'Without one');
    // On the containers around them, as a layout opening one way or the other has them.
    const apart = conditional({ on: { when: ROLE }, headings: [a()] }, { on: { unless: ROLE }, headings: [b()] });
    expect(headingWarnings(apart)).toEqual([]);
    expect(pageOutline(apart, template).rows.map((r) => [r.heading.nodeId, !!r.title, !!r.extraTitle])).toEqual([
      ['n_a', true, false],
      ['n_b', true, false]
    ]);
    // On the headings themselves, and one on each.
    expect(
      headingWarnings(
        conditional({
          headings: [
            { ...a(), when: ROLE },
            { ...b(), unless: ROLE }
          ]
        })
      )
    ).toEqual([]);
    expect(headingWarnings(conditional({ on: { unless: ROLE }, headings: [a()] }, { headings: [{ ...b(), when: ROLE }] }))).toEqual([]);
    // Two values of one field, and a value against every other.
    const is = (eq: string) => ({ when: { ref: ROLE, eq } });
    expect(headingWarnings(conditional({ on: is('a'), headings: [a()] }, { on: is('b'), headings: [b()] }))).toEqual([]);
    expect(
      headingWarnings(conditional({ on: is('a'), headings: [a()] }, { on: { unless: { ref: ROLE, eq: 'a' } }, headings: [b()] }))
    ).toEqual([]);
  });

  it('still reports Heading 1s that one entry can show together (#6919)', () => {
    const a = () => heading('n_a', 'h1', 'First');
    const b = () => heading('n_b', 'h1', 'Second');
    const both = [['HEADING_MULTIPLE_H1', 'n_b']];
    expect(flagged(conditional({ headings: [a()] }, { headings: [b()] }))).toEqual(both);
    expect(flagged(conditional({ on: { when: ROLE }, headings: [a()] }, { headings: [b()] }))).toEqual(both);
    expect(flagged(conditional({ on: { when: ROLE }, headings: [a()] }, { on: { when: ROLE }, headings: [b()] }))).toEqual(both);
    expect(
      flagged(conditional({ on: { when: ROLE }, headings: [a()] }, { on: { unless: { $entry: 'publishedAt' } }, headings: [b()] }))
    ).toEqual(both);
    expect(
      flagged(
        conditional(
          { on: { unless: { ref: ROLE, eq: 'a' } }, headings: [a()] },
          { on: { unless: { ref: ROLE, eq: 'b' } }, headings: [b()] }
        )
      )
    ).toEqual(both);
  });

  it('reads a yes/no field as one or the other, and a heading no entry can show as none (#6919)', () => {
    const a = () => heading('n_a', 'h1', 'First');
    const b = () => heading('n_b', 'h1', 'Second');
    const LEAD = { $entry: 'field.lead' };
    const TEAM = { $entry: 'field.team' };
    const on = (x: object, y: object) => flagged(conditional({ on: x, headings: [a()] }, { on: y, headings: [b()] }));
    const both = [['HEADING_MULTIPLE_H1', 'n_b']];
    expect(on({ when: LEAD }, { when: { ref: LEAD, ne: true } })).toEqual([]);
    expect(on({ when: { ref: LEAD, ne: false } }, { when: { ref: LEAD, ne: true } })).toEqual([]);
    // Words compared with yes by hand are never yes: both show.
    expect(on({ when: ROLE }, { when: { ref: ROLE, ne: true } })).toEqual(both);
    // Two fields one entry can fill in, and a value that is there beside one that is.
    expect(on({ when: ROLE }, { when: TEAM })).toEqual(both);
    expect(on({ when: ROLE }, { when: { ref: ROLE, eq: 'a' } })).toEqual(both);
    expect(on({ unless: ROLE }, { when: { ref: ROLE, eq: 'a' } })).toEqual([]);
    // Inside a container it never shows with.
    expect(flagged(conditional({ on: { when: ROLE }, headings: [{ ...a(), unless: ROLE }] }, { headings: [b()] }))).toEqual([]);
  });

  it('weighs a Heading 1’s removal quickly however many ways its layout can show (#6919)', () => {
    const part = (id: string, on: object) => ({ on, headings: [heading(id, 'h1', id)] });
    const field = (name: string) => ({ $entry: `field.${name}` });
    const many = Array.from({ length: 24 }, (_, i) => part(`n_m${i}`, { when: field(`c${i}`), unless: field(`d${i}`) }));
    const s = conditional(
      part('n_a', { when: field('a') }),
      part('n_b', { when: field('b') }),
      ...many,
      part('n_last', { when: field('a') }),
      part('n_not', { unless: field('a') })
    );
    const started = performance.now();
    const found = pageOutline(s, template).rows;
    expect(performance.now() - started).toBeLessThan(3000);
    expect(found.find((r) => r.heading.nodeId === 'n_b')!.extraTitle).toBe(true);
  });

  it('stops weighing a removal no quick answer settles, taking it as not safe (#6919)', () => {
    const is = (key: string, test: 'present' | 'absent') => ({ key, test });
    // Every way of three fields, under twenty pairs each failing two ways: nothing is left out only once all are tried.
    const pairs = Array.from({ length: 20 }, (_, i) => [is(`c${i}`, 'present'), is(`d${i}`, 'absent')]);
    const ways = Array.from({ length: 8 }, (_, w) => ['p', 'q', 'r'].map((k, i) => is(k, (w >> i) & 1 ? 'present' : 'absent')));
    expect(canLeaveNone([[is('a', 'present')]], ways)).toBe(false);
    const started = performance.now();
    expect(canLeaveNone([[is('a', 'present')]], [...pairs, ...ways])).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('names only the Heading 1s shown with another, and offers no change that leaves an entry without one (#6919)', () => {
    const a = heading('n_a', 'h1', 'With a role');
    const b = heading('n_b', 'h1', 'Without one');
    const again = heading('n_again', 'h1', 'Again');
    const s = conditional({ on: { when: ROLE }, headings: [a, again] }, { on: { unless: ROLE }, headings: [b] });
    expect(flagged(s)).toEqual([['HEADING_MULTIPLE_H1', 'n_again']]);
    expect(headingWarnings(s)[0].message).toContain('more than one Heading 1 can show on one entry’s page (“With a role” and “Again”)');
    expect(pageOutline(s, template).rows.find((r) => r.heading.nodeId === 'n_again')).toMatchObject({ extraTitle: true, fix: 2 });

    // Shown beside a Heading 1 only some entries have: without it, the others would have none.
    const only = conditional(
      { on: { when: ROLE }, headings: [heading('n_a', 'h1', 'With a role')] },
      { headings: [heading('n_b', 'h1', 'Always')] }
    );
    const row = pageOutline(only, template).rows.find((r) => r.heading.nodeId === 'n_b')!;
    expect(row).toMatchObject({ extraTitle: true, onlyForEntries: true });
    expect(row.fix).toBeUndefined();
    expect(row.onlyTitleAt).toEqual(['phone', 'tablet', 'desktop', 'wide']);

    // Two fields an entry may have either of: each Heading 1 is the only one on some entries' pages.
    const either = conditional(
      { on: { when: ROLE }, headings: [heading('n_a', 'h1', 'With a role')] },
      { on: { when: { $entry: 'field.team' } }, headings: [heading('n_b', 'h1', 'With a team')] }
    );
    const second = pageOutline(either, template).rows.find((r) => r.heading.nodeId === 'n_b')!;
    expect(second).toMatchObject({ extraTitle: true, onlyForEntries: true });
    expect(second.fix).toBeUndefined();
  });

  it('reads the same in a placed design given the entry’s field, and in its slots (#6919)', () => {
    const { s, layout } = team();
    const given = { $prop: 'role' };
    const box = (id: string, on: object, children: string[]) => ({ id, kind: 'element', tag: 'div', children, ...on }) as GraphNode;
    const properties = { role: { type: 'string', label: 'Role', default: '' } } as ComponentDefinition['properties'];
    const slots = { body: { label: 'Body' } } as never;
    const place = (def: ComponentDefinition, content?: TextNode, beside?: TextNode) => {
      layout.rootIds = ['n_placed', ...(beside ? [beside.id] : [])];
      layout.nodes = {
        n_placed: {
          id: 'n_placed',
          kind: 'instance',
          definitionId: def.id,
          props: { role: ROLE, ...(Object.hasOwn(def.properties, 'team') ? { team: { $entry: 'field.team' } } : {}) },
          variants: {},
          overrides: {},
          slots: content ? { body: [content.id] } : {}
        } as unknown as GraphNode,
        ...(content ? { [content.id]: content } : {}),
        ...(beside ? { [beside.id]: beside } : {})
      };
      return flagged(s);
    };
    const either = [
      box('root', {}, ['with', 'without']),
      box('with', { when: given }, ['a']),
      box('without', { unless: given }, ['b']),
      heading('a', 'h1', 'With a role')
    ];
    expect(place(projectDef(s, 'either', properties, [...either, heading('b', 'h1', 'Without one')]))).toEqual([]);
    // A heading of the layout itself, apart from the design's by the same field.
    const one = projectDef(
      s,
      'one',
      properties,
      [heading('a', 'h1', 'With a role')].map((h) => ({ ...h, when: given }))
    );
    const own = heading('n_own', 'h1', 'The layout’s own');
    expect(place(one, undefined, { ...own, unless: ROLE })).toEqual([]);
    expect(place(one, undefined, own)).toEqual([['HEADING_MULTIPLE_H1', 'n_own']]);
    // The slot's content beside the design's own heading, apart from it and then not.
    const slot = { id: 'b', kind: 'slot', slot: 'body' } as GraphNode;
    const title = heading('n_title', 'h1', 'In the slot');
    expect(place(projectDef(s, 'slotted', properties, [...either, slot], { slots }), title)).toEqual([]);
    const beside = [...either, slot].map((n) => (n.id === 'without' ? box('without', { when: given }, ['b']) : n));
    expect(place(projectDef(s, 'beside', properties, beside, { slots }), title).map(([code]) => code)).toEqual(['HEADING_MULTIPLE_H1']);
    // One slot in either branch shows its content once; in two that show together, twice.
    const twice = (on: object) => [
      box('root', {}, ['with', 'other']),
      box('with', { when: given }, ['a']),
      box('other', on, ['b']),
      { ...slot, id: 'a' } as GraphNode,
      slot
    ];
    expect(place(projectDef(s, 'moved', properties, twice({ unless: given }), { slots }), title)).toEqual([]);
    // Shown by either, it shows beside a heading only one of them is apart from.
    const moved = s.components.moved;
    expect(place(moved, title, { ...own, unless: ROLE })).toEqual([['HEADING_MULTIPLE_H1', 'n_own']]);
    // What both ask still keeps it apart.
    const gated = [box('gate', { when: { $prop: 'team' } }, ['root']), ...twice({ unless: given })];
    const withTeam = projectDef(s, 'gated', { ...properties, team: { type: 'string', label: 'Team', default: '' } }, gated, { slots });
    expect(place(withTeam, title, { ...own, unless: { $entry: 'field.team' } })).toEqual([]);
    expect(place(projectDef(s, 'doubled', properties, twice({ when: given }), { slots }), title)).toEqual([
      ['HEADING_MULTIPLE_H1', 'n_title']
    ]);
    // The entry's own text in the slot, between a Heading 1 and a Heading 3: shown by either branch, every entry
    // shows it; shown only by branches that need a role, entries without one step straight to the Heading 3 (#6969).
    const text = { id: 'n_text', kind: 'text', rich: true, text: { $entry: 'body' } } as unknown as TextNode;
    const across = (def: ComponentDefinition) => {
      place(def, text, heading('n_after', 'h3', 'After'));
      layout.nodes.n_top = heading('n_top', 'h1', 'Top');
      layout.rootIds.unshift('n_top');
      return flagged(s);
    };
    expect(across(moved)).toEqual([]);
    expect(across(s.components.doubled)).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
    // Either branch shows it, one before the design's Heading 3 and one after: an entry without a role reaches the
    // Heading 3 first.
    const split = projectDef(
      s,
      'split',
      properties,
      [
        box('root', {}, ['with', 'mid', 'other']),
        box('with', { when: given }, ['a']),
        heading('mid', 'h3', 'In between'),
        box('other', { unless: given }, ['b']),
        { ...slot, id: 'a' } as GraphNode,
        slot
      ],
      { slots }
    );
    place(split, text);
    layout.nodes.n_top = heading('n_top', 'h1', 'Top');
    layout.rootIds.unshift('n_top');
    expect(flagged(s).map(([code]) => code)).toEqual(['HEADING_LEVEL_SKIP']);
  });

  it('lists what each item of a design’s list shows in a slot, also inside a condition (#6919)', () => {
    const { s, layout } = team();
    const list = { type: 'list', label: 'Items', fields: { label: { type: 'string', label: 'Label', default: '' } }, default: [] };
    projectDef(s, 'frame', {}, [{ id: 'root', kind: 'slot', slot: 'body' } as GraphNode], { slots: { body: { label: 'Body' } } as never });
    const rowsOf = (on: object) => {
      projectDef(
        s,
        'listing',
        { role: { type: 'string', label: 'Role', default: '' }, items: list } as unknown as ComponentDefinition['properties'],
        [
          { id: 'root', kind: 'element', tag: 'div', children: ['loop'], ...on } as GraphNode,
          { id: 'loop', kind: 'repeat', list: { $prop: 'items' }, children: ['inner'] } as GraphNode,
          {
            id: 'inner',
            kind: 'instance',
            definitionId: 'frame',
            props: {},
            variants: {},
            overrides: {},
            slots: { body: ['label'] }
          } as unknown as GraphNode,
          { id: 'label', kind: 'text', tag: 'h2', text: { $item: 'label' } } as GraphNode
        ]
      );
      const items = ['One', 'Two'].map((label) => ({ id: label, label }));
      layout.rootIds = ['n_placed'];
      layout.nodes = {
        n_placed: {
          id: 'n_placed',
          kind: 'instance',
          definitionId: 'listing',
          props: { role: ROLE, items },
          variants: {},
          overrides: {},
          slots: {}
        } as unknown as GraphNode
      };
      return pageOutline(s, template).rows.map((r) => r.heading.text);
    };
    expect(rowsOf({})).toEqual(['One', 'Two']);
    expect(rowsOf({ when: { $prop: 'role' } })).toEqual(['One', 'Two']);
  });

  it('judges a level against the heading shown before it, not one a condition keeps apart (#6919)', () => {
    const between = conditional(
      { on: { unless: ROLE }, headings: [heading('n_title', 'h1', 'Without one'), heading('n_section', 'h2', 'Section')] },
      { on: { when: ROLE }, headings: [heading('n_a', 'h1', 'With a role')] },
      { on: { unless: ROLE }, headings: [heading('n_b', 'h3', 'Follows the section')] }
    );
    expect(headingWarnings(between)).toEqual([]);
    // The title apart from it: the level follows on from the title it does show with.
    const s = conditional(
      { on: { when: ROLE }, headings: [heading('n_a', 'h1', 'With a role')] },
      { on: { unless: ROLE }, headings: [heading('n_b', 'h1', 'Without one'), heading('n_c', 'h2', 'Section')] },
      { on: { when: ROLE }, headings: [heading('n_d', 'h3', 'Skips')] }
    );
    // At a size the title it follows is hidden, nothing before it there is skipped from, whatever the others show.
    (s.collections.team.settings.template!.nodes.n_a as TextNode).styles = { phone: { hidden: true } };
    expect(pageOutline(s, template).rows.find((r) => r.heading.nodeId === 'n_d')!.skip!.at).toEqual(['tablet', 'desktop', 'wide']);
    delete s.collections.team.settings.template!.nodes.n_a.styles;
    expect(flagged(s)).toEqual([['HEADING_LEVEL_SKIP', 'n_d']]);
    expect(pageOutline(s, template).rows.find((r) => r.heading.nodeId === 'n_d')!.skip).toMatchObject({ after: 1, suggest: 2 });
    (s.collections.team.settings.template!.nodes.n_d as TextNode).tag = 'h2';
    expect(flagged(s)).toEqual([]);
  });

  it('judges no level across the entry’s own text, whose headings each entry decides', () => {
    const { s, layout, reading } = team();
    addTo(layout, reading, heading('n_more', 'h3', 'More from the team'));
    expect(headingWarnings(s)).toEqual([]);
    // Only the step across the text: one after it is judged as ever.
    addTo(layout, reading, heading('n_deeper', 'h5', 'Elsewhere'));
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_deeper']]);
  });

  it('judges a level across an entry’s own text only for the entries that show it (#6969)', () => {
    const { s, layout, reading } = team();
    addTo(layout, reading, heading('n_more', 'h3', 'More from the team'));
    const body = Object.values(layout.nodes).find((n) => n.kind === 'text' && n.rich)!;
    const box: GraphNode = { id: 'n_box', kind: 'element', tag: 'div', children: [body.id], when: { $entry: 'field.role' } } as GraphNode;
    layout.nodes.n_box = box;
    const parent = Object.values(layout.nodes).find(
      (n) => (n as { children?: string[] }).children?.includes(body.id) && n.id !== 'n_box'
    ) as {
      children: string[];
    };
    parent.children.splice(parent.children.indexOf(body.id), 1, 'n_box');
    // Entries without a role show no text between the title and the Heading 3.
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_more']]);
    // Nor do they show the Heading 3 when it needs the role too.
    (layout.nodes.n_more as TextNode).when = { $entry: 'field.role' };
    expect(headingWarnings(s)).toEqual([]);
  });

  it('judges a level across a list of the entry’s rows for the entries without any (#6969)', () => {
    const { s, layout, reading } = team();
    const body = Object.values(layout.nodes).find((n) => n.kind === 'text' && n.rich)!;
    const column = layout.nodes[reading] as { children: string[] };
    // The rows in place of the entry's text: a list of the entry's own sessions, each with its notes.
    column.children.splice(column.children.indexOf(body.id), 1, 'n_rows');
    layout.nodes.n_rows = { id: 'n_rows', kind: 'repeat', list: { $entry: 'field.sessions' }, children: ['n_notes'] } as GraphNode;
    layout.nodes.n_notes = { id: 'n_notes', kind: 'text', rich: true, text: { $item: 'notes' } } as unknown as GraphNode;
    addTo(layout, reading, heading('n_more', 'h3', 'More from the team'));
    // An entry with no sessions goes from the title straight to the Heading 3.
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_more']]);
    (layout.nodes.n_more as TextNode).when = { $entry: 'field.sessions' };
    expect(headingWarnings(s)).toEqual([]);
  });

  it('judges a level across the entry’s text a design shows only for some yes/no values (#6969)', () => {
    const { s, layout } = team();
    const properties = { lead: { type: 'boolean', label: 'Lead', default: false } } as ComponentDefinition['properties'];
    const slots = { body: { label: 'Body' } } as never;
    const design = (on: object) =>
      projectDef(
        s,
        'lead-aside',
        properties,
        [
          { id: 'root', kind: 'element', tag: 'div', children: ['b'], ...on } as GraphNode,
          { id: 'b', kind: 'slot', slot: 'body' } as GraphNode
        ],
        { slots }
      );
    layout.rootIds = ['n_top', 'n_placed', 'n_after'];
    layout.nodes = {
      n_top: heading('n_top', 'h1', 'Top'),
      n_placed: {
        id: 'n_placed',
        kind: 'instance',
        definitionId: 'lead-aside',
        props: { lead: { $entry: 'field.lead' } },
        variants: {},
        overrides: {},
        slots: { body: ['n_text'] }
      } as unknown as GraphNode,
      n_text: { id: 'n_text', kind: 'text', rich: true, text: { $entry: 'body' } } as unknown as GraphNode,
      n_after: heading('n_after', 'h3', 'After')
    };
    design({});
    expect(headingWarnings(s)).toEqual([]);
    // A lead's page leaves the text out, and goes from the Heading 1 to the Heading 3.
    design({ unless: { $prop: 'lead' } });
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
    // Shown only to leads: the others step from the Heading 1 to the Heading 3.
    design({ when: { $prop: 'lead' } });
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
    (layout.nodes.n_after as TextNode).when = { $entry: 'field.lead' };
    expect(headingWarnings(s)).toEqual([]);
    delete (layout.nodes.n_after as TextNode).when;
    design({ unless: { $prop: 'lead' } });
    // The Heading 3 shown only to leads, read from the field the design is given: still the step on a lead's page.
    const after = layout.nodes.n_after as TextNode;
    after.when = { $entry: 'field.lead' };
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
    // Shown only to the others, which all show the text before it.
    delete after.when;
    after.unless = { $entry: 'field.lead' };
    expect(headingWarnings(s)).toEqual([]);
  });

  it('judges no level across the entry’s text that every entry sees through slots shown again inside others (#6969)', () => {
    const { s, layout } = team();
    const box = (id: string, on: object, children: string[]) => ({ id, kind: 'element', tag: 'div', children, ...on }) as GraphNode;
    const slot = (id: string, name: string) => ({ id, kind: 'slot', slot: name }) as GraphNode;
    const either = (field: string, name: string) => [
      box('root', {}, ['with', 'without']),
      box('with', { when: { $prop: field } }, ['a']),
      box('without', { unless: { $prop: field } }, ['b']),
      slot('a', name),
      slot('b', name)
    ];
    // The entry's text in a design that shows it whether or not the entry has a role, placed in one that shows it
    // whether or not the entry is a lead.
    projectDef(
      s,
      'by-role',
      { role: { type: 'string', label: 'Role', default: '' } } as ComponentDefinition['properties'],
      either('role', 'body'),
      {
        slots: { body: { label: 'Body' } } as never
      }
    );
    projectDef(
      s,
      'by-lead',
      { lead: { type: 'boolean', label: 'Lead', default: false } } as ComponentDefinition['properties'],
      either('lead', 'main'),
      {
        slots: { main: { label: 'Main' } } as never
      }
    );
    const instance = (id: string, definitionId: string, props: object, slots: object) =>
      ({ id, kind: 'instance', definitionId, props, variants: {}, overrides: {}, slots }) as unknown as GraphNode;
    layout.rootIds = ['n_top', 'n_outer', 'n_after'];
    layout.nodes = {
      n_top: heading('n_top', 'h1', 'Top'),
      n_outer: instance('n_outer', 'by-lead', { lead: { $entry: 'field.lead' } }, { main: ['n_inner'] }),
      n_inner: instance('n_inner', 'by-role', { role: { $entry: 'field.role' } }, { body: ['n_text'] }),
      n_text: { id: 'n_text', kind: 'text', rich: true, text: { $entry: 'body' } } as unknown as GraphNode,
      n_after: heading('n_after', 'h3', 'After')
    };
    expect(headingWarnings(s)).toEqual([]);
  });

  it('judges a level from every heading an entry may step from, not only the nearest (#6969)', () => {
    const { s, layout } = team();
    layout.rootIds = ['n_top', 'n_sub', 'n_after'];
    layout.nodes = {
      n_top: heading('n_top', 'h1', 'Top'),
      n_sub: { ...heading('n_sub', 'h2', 'For a role'), when: { $entry: 'field.role' } },
      n_after: heading('n_after', 'h3', 'After')
    };
    // An entry without a role goes from the Heading 1 to the Heading 3: the level suggested settles every entry.
    expect(pageOutline(s, template).review.skips).toEqual([{ index: 2, after: 1, suggest: 2 }]);
    // At every size, also where the Heading 2 shows only on phones.
    const phoneOnly = { base: { hidden: true }, phone: { hidden: false } } as never;
    layout.nodes.n_sub.styles = phoneOnly;
    const skipOf = () => pageOutline(s, template).rows.find((r) => r.heading.nodeId === 'n_after')!.skip;
    expect(skipOf()).toEqual({ after: 1, suggest: 2 });
    // Phones show a Heading 2 to every entry, one with a role and one without, below a title of their own.
    layout.nodes.n_ptop = { ...heading('n_ptop', 'h1', 'On phones'), styles: phoneOnly };
    layout.nodes.n_other = { ...heading('n_other', 'h2', 'Without one'), unless: { $entry: 'field.role' }, styles: phoneOnly };
    (layout.nodes.n_top as TextNode).styles = { phone: { hidden: true } } as never;
    layout.rootIds = ['n_ptop', 'n_sub', 'n_other', 'n_top', 'n_after'];
    expect(skipOf()).toEqual({ after: 1, suggest: 2, at: ['tablet', 'desktop', 'wide'] });
    layout.rootIds = ['n_top', 'n_sub', 'n_after'];
    delete layout.nodes.n_sub.styles;
    delete (layout.nodes.n_top as TextNode).styles;
    // Every entry shows a Heading 2 before it.
    layout.nodes.n_other = { ...heading('n_other', 'h2', 'Without one'), unless: { $entry: 'field.role' } };
    layout.rootIds.splice(2, 0, 'n_other');
    expect(pageOutline(s, template).review.skips).toEqual([]);
  });

  it('judges no level across an index’s list of entries, whose cards each entry fills', () => {
    const { s } = team();
    s.collections.team.settings.archiveTemplate = {
      rootIds: ['n_loop', 'n_after'],
      nodes: {
        n_loop: { id: 'n_loop', kind: 'repeat', list: { $archive: true }, children: ['n_card'] } as GraphNode,
        n_card: heading('n_card', 'h2', 'Card'),
        n_after: heading('n_after', 'h3', 'Get in touch')
      }
    };
    expect(headingWarnings(s)).toEqual([]);
    // A list whose cards show no heading leaves the step from the index's title to judge.
    (s.collections.team.settings.archiveTemplate.nodes.n_card as TextNode).tag = 'p';
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_after']]);
  });

  it('counts the index’s own Heading 1 above an index layout', () => {
    const { s } = team();
    s.collections.team.settings.archiveTemplate = {
      rootIds: ['n_a', 'n_b'],
      nodes: { n_a: heading('n_a', 'h2', 'Our people'), n_b: heading('n_b', 'h3', 'Leadership') }
    };
    expect(headingWarnings(s)).toEqual([]);

    (s.collections.team.settings.archiveTemplate.nodes.n_a as TextNode).tag = 'h1';
    (s.collections.team.settings.archiveTemplate.nodes.n_b as TextNode).tag = 'h2';
    expect(headingWarnings(s)).toEqual([
      expect.objectContaining({
        code: 'HEADING_MULTIPLE_H1',
        owner: archive,
        nodeId: 'n_a',
        message:
          'Team archive layout: the index’s own heading is its Heading 1, and “Our people” is another, so screen readers announce more than one page title. Make it Heading 2, unless it is meant to be one.'
      })
    ]);
    const rows = pageOutline(s, archive).rows;
    expect(rows[0]).toMatchObject({ extraTitle: true, fix: 2 });
    expect(rows[0].title).toBeUndefined();

    (s.collections.team.settings.archiveTemplate.nodes.n_a as TextNode).tag = 'h4';
    (s.collections.team.settings.archiveTemplate.nodes.n_b as TextNode).tag = 'h4';
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId, d.message.split(', so')[0]])).toEqual([
      ['HEADING_LEVEL_SKIP', 'n_a', 'Team archive layout: “Our people” is a Heading 4 right after a Heading 1']
    ]);
  });

  it('leaves a layout no published entry or index page shows alone', () => {
    const { s, layout, header } = team();
    addTo(layout, header, heading('n_deep', 'h4', 'Role'));
    s.collections.team.entries.en_ruiz.draft = true;
    expect(headingWarnings(s)).toEqual([]);
  });
});

describe('a collection layout’s heading warning in Project health (#2305)', () => {
  it('leads to the heading, in the layout', () => {
    const s = applyOperations(fresh(), [
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: false,
        pages: { detail: true, archive: false },
        fields: {}
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false, values: {} }
    ]).state;
    const layout = s.collections.team.settings.template!;
    const title = Object.values(layout.nodes).find((n) => n.name === 'Title')!.id;
    (layout.nodes[title] as TextNode).tag = 'h2';
    const [d] = headingWarnings(s);
    expect(destinationForDiagnostic(s, d)).toEqual({ kind: 'element', owner: { kind: 'template', id: 'team' }, nodeId: title });
    (layout.nodes[title] as TextNode).tag = 'h1';
    s.collections.team.settings.pages = { ...s.collections.team.settings.pages, archive: true } as never;
    s.collections.team.settings.archiveTemplate = {
      rootIds: ['n_a'],
      nodes: { n_a: { id: 'n_a', kind: 'text', tag: 'h4', text: 'Our people' } }
    };
    const [skip] = headingWarnings(s);
    expect([skip.code, destinationForDiagnostic(s, skip)]).toEqual([
      'HEADING_LEVEL_SKIP',
      { kind: 'element', owner: { kind: 'archive', id: 'team' }, nodeId: 'n_a' }
    ]);
  });
});

describe('another first-party theme’s sections in the heading outline (#6331)', () => {
  /**
   * Broadsheet, a first-party theme of its own, whose Split hero is another implementation under Foundation's
   * component ID: Foundation's card grid, with the grid's outline, under Broadsheet's IDs. `change` alters it as
   * Broadsheet ships it; nothing in SiteOrigin Studio names Broadsheet.
   */
  const broadsheet = (kind: ReleaseKind = 'committed', change: (d: ComponentDefinition) => ComponentDefinition = (d) => d) =>
    foundationAs(
      'broadsheet',
      ['features.grid'],
      (c) =>
        change({
          ...c,
          id: 'broadsheet.hero.split',
          componentId: 'hero.split',
          provenance: { ...c.provenance!, componentId: 'hero.split' }
        }),
      kind
    );
  const withPack = async (pack: ThemePack, run: () => Promise<void> | void) => {
    try {
      registerPacks([...listThemes(), pack]);
      await run();
    } finally {
      await restorePacks();
    }
  };
  const ITEMS = [
    { id: 'a', title: 'Circle', description: 'Round.' },
    { id: 'b', title: 'Square', description: 'Even.' }
  ];
  /**
   * A Foundation site's About page holding Foundation's own Split hero (with `foundation` props, left out when null)
   * and then Broadsheet's, installed into the project as `pack` ships it, through `installed`.
   */
  function mixed(
    pack: ThemePack,
    props: Record<string, unknown>,
    foundation: Record<string, unknown> | null = { heading: 'Winter opening hours', headingLevel: 'h1' },
    installed: (d: ComponentDefinition) => ComponentDefinition = (d) => d,
    overrides?: InstanceNode['overrides']
  ) {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    withHeadings(s, about.id, []);
    const ours = pack.components.find((c) => c.componentId === 'hero.split')!;
    s.components[ours.id] = installed(structuredClone(ours));
    const r = applyOperations(s, [
      ...(foundation ? [{ type: 'node.insert' as const, owner, componentId: 'hero.split', props: foundation }] : []),
      { type: 'node.insert', owner, definitionId: ours.id, props: { eyebrow: '', lead: '', items: ITEMS, ...props } }
    ]);
    const placed = r.state.pages[about.id].rootIds.at(-1)!;
    if (overrides) (r.state.pages[about.id].nodes[placed] as InstanceNode).overrides = overrides;
    return { s: r.state, pageId: about.id, placed };
  }
  /** The headings the exported About page renders, as tag and words. */
  const rendered = async (s: ProjectState) => {
    const html = (await serverHtml(generateProject(s), 'heading-outline-', 'src/routes/about/+page.svelte')).replace(
      /<!--[\s\S]*?-->/g,
      ''
    );
    return [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h[1-6]>/g)].map((m) => [Number(m[1]), m[2].replace(/<[^>]*>/g, '').trim()]);
  };

  it('reads a section of another first-party theme as its release’s outline, beside Foundation’s section of the same ID', async () => {
    await withPack(broadsheet(), async () => {
      const { s, pageId, placed } = mixed(broadsheet(), { heading: 'Rooms', headingLevel: 'h2' });
      const expected = [
        [1, 'Winter opening hours'],
        [2, 'Rooms'],
        [3, 'Circle'],
        [3, 'Square']
      ];
      expect(rows(s, pageId)).toEqual(expected);
      expect(headingWarnings(s)).toEqual([]);
      expect(await rendered(s)).toEqual(expected);

      // Edited from its placement's own fields, as the canvas selects its parts.
      const [, heading, circle, square] = own(s, pageId);
      expect(heading).toMatchObject({
        nodeId: placed,
        direct: true,
        partId: 'heading',
        levelSource: { kind: 'prop', prop: 'headingLevel' }
      });
      expect(levelField(s, heading)).toMatchObject({ nodeId: placed, prop: 'headingLevel' });
      expect(headingLevelOps(heading, 3)).toEqual([
        { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: placed, prop: 'headingLevel', value: 'h3' }
      ]);
      expect(circle).toMatchObject({ partId: 'cardTitle', itemPath: ['a'], levelFromSection: true });
      expect(circle.levelSource).toBeUndefined();
      const def = s.components['broadsheet.hero.split'];
      expect(headingTarget(s, square)).toEqual({
        owner: { kind: 'page', id: pageId },
        instancePath: [placed],
        nodeId: def.parts.cardTitle.nodeId,
        partId: 'cardTitle',
        itemPath: ['b']
      });
      // A card selected in Layers names its own title in the outline.
      const { rows: outlineRows } = pageOutline(s, pageId);
      const card = {
        owner: { kind: 'page' as const, id: pageId },
        instancePath: [placed],
        nodeId: def.parts.card.nodeId,
        partId: 'card',
        itemPath: ['b']
      };
      const found = selectionPlace(s, { kind: 'page', id: pageId }, outlineRows, card);
      expect(found?.where).toBe('inside');
      expect(outlineRows.find((r) => r.key === found?.key)?.heading.text).toBe('Square');
    });
  });

  it('follows its placement’s level, a part it hides and a heading left empty, as the page renders them', async () => {
    await withPack(broadsheet(), async () => {
      // Its own title, chosen on its placement: the page has one, so nothing is missing.
      const titled = mixed(broadsheet(), { heading: 'Rooms', headingLevel: 'h1' }, null);
      const expected = [
        [1, 'Rooms'],
        [2, 'Circle'],
        [2, 'Square']
      ];
      expect(rows(titled.s, titled.pageId)).toEqual(expected);
      expect(headingWarnings(titled.s)).toEqual([]);
      expect(await rendered(titled.s)).toEqual(expected);

      // Its heading left empty renders nothing; its cards still sit below the level it chooses.
      const empty = mixed(broadsheet(), { heading: '', headingLevel: 'h3' });
      const below = [
        [1, 'Winter opening hours'],
        [4, 'Circle'],
        [4, 'Square']
      ];
      expect(rows(empty.s, empty.pageId)).toEqual(below);
      expect(await rendered(empty.s)).toEqual(below);

      // Its heading part hidden at every size by the placement: no screen reader reaches it.
      const hidden = mixed(broadsheet(), { heading: 'Rooms', headingLevel: 'h2' }, undefined, undefined, {
        heading: { base: { hidden: true } }
      });
      expect(rows(hidden.s, hidden.pageId)).toEqual([
        [1, 'Winter opening hours'],
        [3, 'Circle'],
        [3, 'Square']
      ]);
    });
  });

  /** Broadsheet's Split hero with `add` appended to its outline's root, and a rich-text `note` field its code takes as `codeForm`. */
  const extended = (add: OutlineNode, codeForm?: 'blocks') =>
    broadsheet('committed', (d) => {
      const root = d.outline!.root as OutlineElement;
      return {
        ...d,
        properties: { ...d.properties, note: { type: 'richtext', label: 'Note', default: [], ...(codeForm ? { codeForm } : {}) } },
        outline: { ...d.outline!, root: { ...root, children: [...root.children, add] } }
      };
    });

  it('says a level its release’s outline reads in a condition decides more than the level, where nothing shows it now', async () => {
    const pack = extended({ kind: 'text', id: 'md-note', tag: 'p', text: 'Note', unless: { $prop: 'headingLevel' } });
    await withPack(pack, () => {
      const { s, pageId } = mixed(pack, { heading: 'Rooms', headingLevel: 'h1' });
      const rooms = own(s, pageId).find((h) => h.text === 'Rooms')!;
      expect(rooms).toMatchObject({ level: 1, levelSource: { kind: 'prop', prop: 'headingLevel' }, levelConditions: true });
    });
  });

  it('reads a subheading in rich text only where the section’s code is given the text as blocks', async () => {
    const note = [
      { type: 'p', spans: [{ text: 'Open late.' }] },
      { type: 'h3', spans: [{ text: 'Fridays' }] }
    ];
    const rich: OutlineNode = { kind: 'rich', id: 'md-note', text: { $prop: 'note' } };
    for (const [codeForm, expected] of [
      [undefined, []],
      ['blocks', [[3, 'Fridays']]]
    ] as const) {
      const pack = extended(rich, codeForm);
      await withPack(pack, () => {
        const { s, pageId } = mixed(pack, { heading: '', note });
        expect(rows(s, pageId).slice(3), codeForm ?? 'paragraphs').toEqual(expected);
      });
    }
  });

  it('leaves unread a copy the project edited, and a release that is not first-party, without reporting a missing title', async () => {
    const edited = (d: ComponentDefinition) => ({ ...d, source: `${d.source}\n<p>{lead}</p>` });
    await withPack(broadsheet(), () => {
      // The project's copy changed: its code decides what it shows, whatever its release declares.
      const changed = mixed(broadsheet(), { heading: 'Rooms', headingLevel: 'h1' }, null, edited);
      expect(rows(changed.s, changed.pageId)).toEqual([]);
      expect(headingWarnings(changed.s)).toEqual([]);
      // Beside Foundation's title, nothing of it is read as a second one.
      const beside = mixed(broadsheet(), { heading: 'Rooms', headingLevel: 'h1' }, undefined, edited);
      expect(rows(beside.s, beside.pageId)).toEqual([[1, 'Winter opening hours']]);
      expect(headingWarnings(beside.s)).toEqual([]);
    });
    // The same release installed unsigned: its outline is only what it says of itself.
    await withPack(broadsheet('unsigned'), () => {
      const { s, pageId } = mixed(broadsheet('unsigned'), { heading: 'Rooms', headingLevel: 'h1' }, null);
      expect(rows(s, pageId)).toEqual([]);
      expect(headingWarnings(s)).toEqual([]);
    });
  });
});

describe('another theme’s code section with a heading level the outline cannot read (#6444)', () => {
  /**
   * A contact form of another theme: Foundation's under another pack, with its own markup, so nothing here can read
   * which level its code renders its heading at, whatever level its placement chooses.
   */
  function otherForm(props: Record<string, unknown>, componentId = 'contact.form', around: Array<Partial<TextNode> & { id: string }> = []) {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    withHeadings(s, contact.id, around);
    const foundation = getTheme('foundation').components.find((c) => c.componentId === componentId)!;
    const id = `other.${componentId}`;
    s.components[id] = {
      ...structuredClone(foundation),
      id,
      source: `${String(foundation.source)}\n<!-- the other theme's own markup -->`,
      provenance: { ...foundation.provenance!, pack: 'other' }
    };
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: contact.id },
        definitionId: id,
        index: around.length ? 1 : undefined,
        props: { heading: 'Tea first, then the camera', ...props }
      }
    ]);
    return { s: r.state, pageId: contact.id };
  }

  it('lists no guessed level and asks for no extra title where the form chooses Heading 1', () => {
    const { s, pageId } = otherForm({ headingLevel: 'h1' });
    expect(rows(s, pageId)).toEqual([]);
    const outline = pageOutline(s, pageId);
    expect(outline.uninspected).toBe(true);
    expect(outline.review.missingTitle).toBe(false);
    expect(headingWarnings(s)).toEqual([]);
  });

  it('keeps no guessed level at any other level either', () => {
    for (const headingLevel of ['h2', 'h3']) {
      const { s, pageId } = otherForm({ headingLevel });
      expect(rows(s, pageId)).toEqual([]);
      expect(pageOutline(s, pageId)).toMatchObject({ uninspected: true, review: { missingTitle: false } });
    }
  });

  it('finds no skipped level across it', () => {
    // The page's title, the form (whose own Heading 2 is not read here), then a Heading 3 below it.
    const { s, pageId } = otherForm({ headingLevel: 'h2' }, 'contact.form', [
      { id: 'n_title', tag: 'h1', text: 'Contact' },
      { id: 'n_after', tag: 'h3', text: 'Where to find us' }
    ]);
    expect(rows(s, pageId)).toEqual([
      [1, 'Contact'],
      [3, 'Where to find us']
    ]);
    expect(pageOutline(s, pageId).review.skips).toEqual([]);
    expect(headingWarnings(s)).toEqual([]);
  });

  it('keeps the exact level of Foundation’s own form', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    withHeadings(s, contact.id, []);
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: contact.id },
        componentId: 'contact.form',
        props: { heading: 'Tea first, then the camera', headingLevel: 'h3' }
      }
    ]).state;
    expect(rows(r, contact.id)).toEqual([[3, 'Tea first, then the camera']]);
    expect(pageOutline(r, contact.id)).toMatchObject({ uninspected: false, review: { missingTitle: true } });
  });
});
