/**
 * The page heading outline (#78): the headings a page renders, in order, with their levels and where each level is
 * chosen, and Project health's review of them (one page title, no missing title, no skipped level).
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { P } from '@catalogue/dsl';
import { FOUNDATION_AUTHOR, projectDesign, registerBeside, restorePacks, testPack, type DesignSpec } from './fixtures/packs';
import { FOOTER, INTRO, TEXT, centeredHero } from './fixtures/heading-outline-designs';
import { applyOperations } from '@pipeline/apply';
import { makeInstance } from '@engine/install';
import { blocksSaving, validateState } from '@pipeline/validate';
import { themeUpdates } from '@engine/theme-updates';
import { definitionHash } from '@shared/definition-hash';
import { headingOutline, pageHeadings } from '@generator/checks';
import { generateProject } from '@generator/index';
import { headingLevelOps, headingTarget, levelField, pageOutline } from '@shared/outline';
import { removeRendered, serverHtml } from './generated-site';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';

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
 * components whose headings Builder does not read (the Release gap tests below), so the page is made of designs built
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
        fields: { role: { type: 'string', label: 'Role' } }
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

  it('judges no level across the entry’s own text, whose headings each entry decides', () => {
    const { s, layout, reading } = team();
    addTo(layout, reading, heading('n_more', 'h3', 'More from the team'));
    expect(headingWarnings(s)).toEqual([]);
    // Only the step across the text: one after it is judged as ever.
    addTo(layout, reading, heading('n_deeper', 'h5', 'Elsewhere'));
    expect(headingWarnings(s).map((d) => [d.code, d.nodeId])).toEqual([['HEADING_LEVEL_SKIP', 'n_deeper']]);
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
