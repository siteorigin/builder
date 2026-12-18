/**
 * Sample content in Project health (#1640): a placed component's sample-marked defaults, a basic element's first words,
 * and the Business starter's copy and photos, while the published site still shows them; each leads to its field or
 * element, and keeping one as it is quiets that value at that place alone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetRecord, ComponentDefinition, GraphNode, InstanceNode, ListItem, OwnerRef, ProjectState, TableProp } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { P, item, prop } from '@catalogue/dsl';
import { createStarterState, themeSamples } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { validateState, type Diagnostic } from '@pipeline/validate';
import {
  keptSampleKey,
  sampleContentDiagnostics,
  sampleFixtures,
  samplePlace,
  suppliedDescription,
  withoutKeptSamples
} from '@pipeline/sample-content';
import { freshKeeper } from '@engine/validation-cache';
import { themeUpdates } from '@engine/theme-updates';
import { definitionHash } from '@shared/definition-hash';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { diagnosticHandoff } from '@shared/seoHandoff';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign } from './fixtures/packs';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const samples = (s: ProjectState, code?: string) =>
  validateState(s).filter((d) => d.code.startsWith('SAMPLE_') && (!code || d.code === code));
const placeOf = (d: Diagnostic) => samplePlace(d);
const none = { type: 'none' as const, target: '' };

/** Five sample plans a list starts with, and what a newly added plan's name starts as. */
const PLANS = ['Starter', 'Studio', 'Team', 'Agency', 'Enterprise'].map((name, i) => ({
  id: `item-${i + 1}`,
  name,
  blurb: `${name} plan blurb.`
}));

/** A design of the project's own whose every kind of copy starts as sample content, as a theme would mark it. */
function sampleDesign(s: ProjectState): ComponentDefinition {
  return projectDesign(s, {
    componentId: 'project.samples',
    name: 'Samples',
    properties: {
      heading: P.sample(P.str('Heading', 'Gardens planted to last')),
      note: P.str('Note', 'Ready to publish'),
      intro: P.sample(P.rich('Intro', ['We plan, plant and **care** for gardens.'])),
      subtitle: P.sample(P.str('Subtitle', 'An optional line')),
      email: P.sample(P.str('Email', SAMPLE_CONTACT.email)),
      action: P.object('Action', { label: P.sample(P.str('Label', 'Book a visit')), link: P.link('Link') }),
      plans: P.sample(
        P.list('Plans', 'Plan', { name: P.sample(P.str('Name', 'New plan')), blurb: P.str('Blurb', '') }, PLANS, { titleField: 'name' })
      ),
      ctaLabel: P.sample(P.str('Button label', 'Talk to us')),
      ctaLink: P.link('Button link')
    },
    parts: { root: { nodeId: 'root', label: 'Section' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.text('heading', 'h2', prop('heading'), { name: 'Heading' }),
        b.text('note', 'p', prop('note'), { name: 'Note' }),
        b.rich('intro', prop('intro'), { name: 'Intro' }),
        b.text('subtitle', 'p', prop('subtitle'), { name: 'Subtitle', when: prop('subtitle') }),
        b.text('email', 'p', prop('email'), { name: 'Email' }),
        b.text('action', 'p', { $prop: 'action', field: 'label' }, { name: 'Action' }),
        b.el('list', 'ul', { name: 'Plans' }, [
          b.repeat('plan-items', 'plans', [
            b.el('plan', 'li', { name: 'Plan' }, [
              b.text('plan-name', 'h3', item('name'), { name: 'Name' }),
              b.text('plan-blurb', 'p', item('blurb'), { name: 'Blurb' })
            ])
          ])
        ]),
        b.link('cta', prop('ctaLink'), prop('ctaLabel'), 'primary', { name: 'Button' })
      ])
  });
}

/** A blank site with the sample design placed on Home. */
function withSamples(): { s: ProjectState; def: ComponentDefinition; node: InstanceNode } {
  const s = createStarterState('blank', 'Garden Co', false);
  const def = sampleDesign(s);
  const node = makeInstance(def);
  s.pages[s.site.homePageId].nodes[node.id] = node;
  s.pages[s.site.homePageId].rootIds.push(node.id);
  return { s, def, node };
}

/** Set a placement's values, one property at a time, as the Inspector does. */
const setProps = (s: ProjectState, nodeId: string, props: Record<string, unknown>, owner: OwnerRef = home(s)): ProjectState =>
  run(s, ...Object.entries(props).map(([prop, value]): EditOperation => ({ type: 'instance.setProp', owner, nodeId, prop, value })));
const setContent = (s: ProjectState, nodeId: string, field: 'text' | 'link', value: unknown): ProjectState =>
  run(s, { type: 'node.setContent', owner: home(s), nodeId, field, value });

describe('a placed component’s sample defaults', () => {
  it('names each marked default the page shows, and leads to its field', () => {
    const { s, node } = withSamples();
    const found = samples(s, 'SAMPLE_DEFAULT');
    const at = found.map((d) => placeOf(d));
    // The heading, rich text, the optional subtitle (shown while it has words), an object's field and each of the five
    // plans; not the unmarked note, the sample email (the export reviews it), or the button that goes nowhere (the site
    // leaves it out).
    expect(
      at
        .filter((p) => p?.kind === 'prop' && !('itemId' in p && p.itemId))
        .map((p) => (p as { prop: string; field?: string }).field ?? (p as { prop: string }).prop)
    ).toEqual(['heading', 'intro', 'subtitle', 'label']);
    const rows = found.filter((d) => (placeOf(d) as { itemId?: string }).itemId);
    expect(rows).toHaveLength(5);
    expect(rows[0].message).toBe(
      'Home: Plan 1 of Samples’ Plans is still one of the sample items its design starts with, “Starter”. Write your own, remove it, or keep it as it is.'
    );
    expect(found[0].message).toBe(
      'Home: Samples’ Heading still shows the sample text its design starts with, “Gardens planted to last”. Write your own, or keep it as it is.'
    );
    expect(found.every((d) => d.severity === 'warning' && d.owner?.kind === 'page' && d.nodeId === node.id)).toBe(true);
    // Each leads to its field: a row to its title field.
    const plans = node.props.plans as ListItem[];
    expect(destinationForDiagnostic(s, found[0])).toEqual({ kind: 'prop', owner: home(s), nodeId: node.id, prop: 'heading' });
    expect(destinationForDiagnostic(s, found[3])).toEqual({
      kind: 'prop',
      owner: home(s),
      nodeId: node.id,
      prop: 'action',
      field: 'label'
    });
    expect(destinationForDiagnostic(s, rows[0])).toEqual({
      kind: 'prop',
      owner: home(s),
      nodeId: node.id,
      prop: 'plans',
      itemId: plans[0].id,
      field: 'name'
    });
  });

  it('stops naming a value once it is written over, and only the plans left as they started', () => {
    const { s, node } = withSamples();
    const plans = structuredClone(node.props.plans as ListItem[]);
    plans[1] = { ...plans[1], name: 'Small garden', blurb: 'For courtyards.' };
    plans[3] = { ...plans[3], blurb: 'Our own words.' };
    const edited = setProps(s, node.id, {
      heading: 'Our gardens',
      intro: ['Our own words.'],
      action: { label: 'Visit us', link: none },
      plans
    });
    const found = samples(edited, 'SAMPLE_DEFAULT');
    // Only the subtitle is left of the values; three plans as they started, the two edited (one only in its blurb) the author's.
    expect(found.filter((d) => !(placeOf(d) as { itemId?: string }).itemId).map((d) => (placeOf(d) as { prop: string }).prop)).toEqual([
      'subtitle'
    ]);
    expect(found.filter((d) => (placeOf(d) as { itemId?: string }).itemId).map((d) => (placeOf(d) as { itemId?: string }).itemId)).toEqual([
      plans[0].id,
      plans[2].id,
      plans[4].id
    ]);
  });

  it('names a newly added item’s sample field until it is written, and a sample item copied twice once', () => {
    const { s, node } = withSamples();
    const added = applyOperations(s, [
      { type: 'instance.listInsert', owner: home(s), nodeId: node.id, prop: 'plans', item: { blurb: 'Ours.' } }
    ]);
    const id = added.results[0].itemId as string;
    const field = samples(added.state).filter((d) => (placeOf(d) as { itemId?: string }).itemId === id);
    expect(field.map((d) => d.message)).toEqual([
      'Home: Plan 6 of Samples’ Plans → Name still shows the sample text a new item starts with, “New plan”. Write your own, or keep it as it is.'
    ]);
    expect(placeOf(field[0])).toMatchObject({ kind: 'prop', prop: 'plans', itemId: id, field: 'name' });
    // The same sample plan twice: one of them is the sample, the other a copy of it, whichever comes first.
    const plans = structuredClone(node.props.plans as ListItem[]);
    const rowIds = (st: ProjectState) =>
      samples(st, 'SAMPLE_DEFAULT')
        .flatMap((d) => ((placeOf(d) as { itemId?: string }).itemId ? [(placeOf(d) as { itemId: string }).itemId] : []))
        .sort();
    const doubled = setProps(s, node.id, { plans: [...plans, { ...plans[0], id: 'i_copy' }] });
    expect(rowIds(doubled)).toHaveLength(5);
    const moved = setProps(s, node.id, { plans: [{ ...plans[0], id: 'i_copy' }, ...plans] });
    expect(rowIds(moved)).toEqual(rowIds(doubled));
  });

  it('reads a placement that leaves a value to its design’s default', () => {
    const { s, node } = withSamples();
    delete node.props.heading;
    delete node.props.plans;
    const found = samples(s, 'SAMPLE_DEFAULT');
    expect(found.some((d) => (placeOf(d) as { prop?: string }).prop === 'heading')).toBe(true);
    // The design's own items, by their own IDs.
    expect(found.filter((d) => (placeOf(d) as { itemId?: string }).itemId).map((d) => (placeOf(d) as { itemId: string }).itemId)).toEqual(
      PLANS.map((p) => p.id)
    );
  });

  it('says nothing of a draft page, a cleared value, a button with nowhere to go, or a list its collection fills', () => {
    const { s, node } = withSamples();
    // A draft page is not on the website.
    const draft = createStarterState('blank', 'Garden Co', false);
    const other = run(draft, { type: 'page.create', pageId: 'pg_draft', title: 'Draft', route: '/draft/', draft: true } as EditOperation);
    const def = sampleDesign(other);
    const placed = makeInstance(def);
    other.pages.pg_draft.nodes[placed.id] = placed;
    other.pages.pg_draft.rootIds.push(placed.id);
    expect(samples(other)).toEqual([]);
    // Cleared, it shows nothing.
    expect(samples(setProps(s, node.id, { heading: '' })).some((d) => (placeOf(d) as { prop?: string }).prop === 'heading')).toBe(false);
    // Linked, the button shows its sample label.
    const linked = setProps(s, node.id, { ctaLink: { type: 'page', target: s.site.homePageId } });
    expect(samples(linked).some((d) => (placeOf(d) as { prop?: string }).prop === 'ctaLabel')).toBe(true);
  });

  it('says nothing of a list its collection fills, nor of the photos it still keeps', () => {
    let s = business('Riverside Studio');
    s = run(
      s,
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: false,
        pages: { detail: false, archive: false },
        fields: { role: { type: 'string', label: 'Role' } }
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false, values: { role: 'Architect' } }
    );
    const team = Object.values(s.pages)
      .flatMap((p) => Object.values(p.nodes).map((n) => ({ p, n })))
      .find(({ n }) => n.kind === 'instance' && s.components[n.definitionId].componentId === 'team.grid')!;
    const owner: OwnerRef = { kind: 'page', id: team.p.id };
    const before = samples(s).filter((d) => d.nodeId === team.n.id);
    expect(before.length).toBeGreaterThan(0);
    s = run(s, {
      type: 'instance.setListSource',
      owner,
      nodeId: team.n.id,
      prop: 'people',
      source: { query: { collectionId: 'team' }, fields: { name: 'title', role: 'field.role' } }
    } as EditOperation);
    expect(before.some((d) => d.code === 'SAMPLE_STARTER_PHOTO')).toBe(true);
    expect(samples(s).filter((d) => d.nodeId === team.n.id && (placeOf(d) as { prop?: string }).prop === 'people')).toEqual([]);
  });

  it('says nothing of a page list’s field left empty for its page to fill, and names one written as the sample', () => {
    let s = createStarterState('blank', 'Garden Co', false);
    s = run(s, { type: 'page.create', pageId: 'pg_consult', title: 'Consultation', route: '/consultation/' });
    const def = projectDesign(s, {
      componentId: 'project.cards',
      name: 'Cards',
      properties: {
        items: P.list('Cards', 'Card', { pageLink: P.link('Page'), title: P.sample(P.str('Title', 'Consultation')) }, [], {
          titleField: 'title',
          pageTeaser: { link: 'pageLink', title: 'title' }
        })
      },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) =>
        b.el('root', 'section', { name: 'Section' }, [
          b.repeat('cards', 'items', [b.el('card', 'div', { name: 'Card' }, [b.text('title', 'h3', item('title'), { name: 'Title' })])])
        ])
    });
    const node = makeInstance(def, {
      items: [
        { id: 'i_page', pageLink: { type: 'page', target: 'pg_consult' }, title: '' },
        { id: 'i_own', pageLink: { type: 'page', target: s.site.homePageId }, title: 'Consultation' },
        // Left out, the field shows its own sample default, which the page does not replace.
        { id: 'i_left', pageLink: { type: 'page', target: 'pg_consult' } }
      ]
    });
    const home0 = s.pages[s.site.homePageId];
    home0.nodes[node.id] = node;
    home0.rootIds.push(node.id);
    const items = node.props.items as ListItem[];
    expect(samples(s).map((d) => (placeOf(d) as { itemId?: string }).itemId)).toEqual([items[1].id, items[2].id]);
  });

  it('names a table its design starts with until one cell changes, and the copy Foundation’s split hero marks', () => {
    // As the release marks them (#1641): no test marks a Foundation default itself.
    const s = createStarterState('blank', 'Garden Co', false);
    const def = s.components[installComponent(s, 'data.table')];
    const hero = s.components[installComponent(s, 'hero.split')];
    const table = makeInstance(def);
    const placed = makeInstance(hero);
    for (const n of [table, placed]) ((s.pages[s.site.homePageId].nodes[n.id] = n), s.pages[s.site.homePageId].rootIds.push(n.id));
    const found = samples(s, 'SAMPLE_DEFAULT');
    const at = (d: Diagnostic) => [d.nodeId, (placeOf(d) as { prop: string }).prop];
    expect(found.map(at)).toEqual([
      [table.id, 'heading'],
      [table.id, 'caption'],
      [placed.id, 'eyebrow'],
      [placed.id, 'heading'],
      [placed.id, 'lead'],
      [table.id, 'table']
    ]);
    expect(found[5].message).toMatch(/still holds the sample rows and columns its design starts with/);
    const value = structuredClone((def.properties.table as TableProp).default);
    value.rows[0].cells[value.columns[0].id] = [{ text: 'Our own' }];
    expect(samples(setProps(s, table.id, { table: value }), 'SAMPLE_DEFAULT').map(at)).toEqual(found.slice(0, 5).map(at));
    // Made unique, the Table keeps its code, and its sample rows are still named.
    const unique = run(s, { type: 'component.makeUnique', owner: home(s), nodeId: table.id, name: 'Our table' });
    expect(samples(unique, 'SAMPLE_DEFAULT').map((d) => (placeOf(d) as { prop: string }).prop)).toContain('table');
    // A project's own code is named by its table's mark, never by its name (#3449): marked, it shows the table in full;
    // unmarked, its markup decides what it shows, and it is not named.
    const own = structuredClone(s);
    own.components[def.id] = {
      ...own.components[def.id],
      owner: 'project',
      componentId: 'project.hours',
      provenance: { createdBy: 'user' }
    };
    expect(samples(own, 'SAMPLE_DEFAULT').some((d) => (placeOf(d) as { prop: string }).prop === 'table')).toBe(true);
    const { published: _published, ...unmarked } = own.components[def.id].properties.table as TableProp;
    own.components[def.id].properties.table = unmarked;
    expect(samples(own, 'SAMPLE_DEFAULT').some((d) => (placeOf(d) as { prop: string }).prop === 'table')).toBe(false);
  });
});

/** A blank site with these Foundation sections inserted on Home, as Insert places them, and each one's placement. */
function withFoundation(...componentIds: string[]): { s: ProjectState; placed: Record<string, InstanceNode> } {
  let s = createStarterState('blank', 'Garden Co', false);
  s = run(s, ...componentIds.map((componentId): EditOperation => ({ type: 'node.insert', owner: home(s), parentId: null, componentId })));
  const nodes = Object.values(s.pages[s.site.homePageId].nodes).filter((n): n is InstanceNode => n.kind === 'instance');
  const placed = Object.fromEntries(componentIds.map((id) => [id, nodes.find((n) => s.components[n.definitionId]?.componentId === id)!]));
  return { s, placed };
}

/** Each placement's sample-default findings, by the field each names (`prop`, or `prop.field` for an item's). */
function namedFields(s: ProjectState, node: InstanceNode): string[] {
  return samples(s, 'SAMPLE_DEFAULT')
    .filter((d) => d.nodeId === node.id)
    .map((d) => {
      const at = placeOf(d) as { prop: string; field?: string };
      return at.field ? `${at.prop}.${at.field}` : at.prop;
    });
}

/** A definition as Foundation shipped it before it marked its sample defaults. */
function unmarked<T>(value: T): T {
  if (Array.isArray(value)) return value.map(unmarked) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => k !== 'sampleDefault')
      .map(([k, v]) => [k, unmarked(v)])
  ) as T;
}

describe('Foundation’s sample defaults, as its release marks them (#1641)', () => {
  it('names the illustrative copy of testimonials, logos, a split hero and a table, and a new FAQ row', () => {
    const { s, placed } = withFoundation('testimonials.grid', 'logos.strip', 'hero.split', 'data.table', 'faq.list');
    // A sample row is named by its title field.
    expect(namedFields(s, placed['testimonials.grid'])).toEqual(expect.arrayContaining(['heading', 'lead', 'items.name']));
    expect(namedFields(s, placed['logos.strip'])).toEqual(expect.arrayContaining(['heading', 'logos.name']));
    expect(namedFields(s, placed['hero.split'])).toEqual(['eyebrow', 'heading', 'lead']);
    expect(namedFields(s, placed['data.table'])).toContain('table');
    expect(samples(s, 'SAMPLE_DEFAULT').every((d) => d.severity === 'warning')).toBe(true);
    // The FAQ's own rows are its design's samples; a row added to it starts as the release's stub question and answer,
    // and is named until it is written.
    const faq = placed['faq.list'];
    expect(namedFields(s, faq)).toEqual(expect.arrayContaining(['heading', 'lead', 'items.question']));
    const added = applyOperations(s, [{ type: 'instance.listInsert', owner: home(s), nodeId: faq.id, prop: 'items', item: {} }]);
    const id = added.results[0].itemId as string;
    const row = samples(added.state, 'SAMPLE_DEFAULT').filter(
      (d) => d.nodeId === faq.id && (placeOf(d) as { itemId?: string }).itemId === id
    );
    expect(row.map((d) => (placeOf(d) as { field?: string }).field).sort()).toEqual(['answer', 'question']);
  });

  it('names the sample copy a bento’s featured card and a comparison’s plans keep in an object, field by field (#1776)', () => {
    const { s, placed } = withFoundation('features.bento', 'pricing.compare');
    const bento = placed['features.bento'];
    const compare = placed['pricing.compare'];
    // Each sample field of the object, beside the lists' rows; never one its design does not mark (its link label, the
    // second plan's period, the third plan's price).
    expect(namedFields(s, bento)).toEqual(expect.arrayContaining(['featured.title', 'featured.description', 'items.title']));
    expect(
      namedFields(s, bento)
        .filter((f) => f.startsWith('featured.'))
        .sort()
    ).toEqual(['featured.description', 'featured.title']);
    const planFields = namedFields(s, compare).filter((f) => f.startsWith('plan'));
    expect(planFields.sort()).toEqual([
      'planOne.name',
      'planOne.period',
      'planOne.price',
      'planThree.name',
      'planThree.period',
      'planTwo.name',
      'planTwo.price'
    ]);
    // Writing one field stops naming that field alone.
    const plan = (s.components[compare.definitionId].properties.planOne as { default: Record<string, unknown> }).default;
    const written = run(s, {
      type: 'instance.setProp',
      owner: home(s),
      nodeId: compare.id,
      prop: 'planOne',
      field: 'name',
      value: 'Studio'
    });
    expect(namedFields(written, compare)).not.toContain('planOne.name');
    expect(namedFields(written, compare)).toEqual(expect.arrayContaining(['planOne.price', 'planOne.period']));
    expect(plan.name).not.toBe('Studio');
    // The third plan shows nothing without a name, and so names nothing.
    const unnamed = run(s, { type: 'instance.setProp', owner: home(s), nodeId: compare.id, prop: 'planThree', field: 'name', value: '  ' });
    expect(namedFields(unnamed, compare).filter((f) => f.startsWith('planThree.'))).toEqual([]);
    // Prices the placement hides at every size are not on the page.
    const hidden = run(s, {
      type: 'node.setStyle',
      owner: home(s),
      nodeId: compare.id,
      partId: 'price',
      scope: 'base',
      property: 'hidden',
      value: true
    });
    expect(namedFields(hidden, compare).filter((f) => f.endsWith('.price'))).toEqual([]);
    expect(namedFields(hidden, compare)).toContain('planOne.period');
    // Nor is a featured card the placement hides.
    const noFeature = run(s, {
      type: 'node.setStyle',
      owner: home(s),
      nodeId: bento.id,
      partId: 'featured',
      scope: 'base',
      property: 'hidden',
      value: true
    });
    expect(namedFields(noFeature, bento).filter((f) => f.startsWith('featured.'))).toEqual([]);
  });

  it('names a new item’s sample figure, such as a plan’s $0, only while the item’s other sample words are left (#3153)', () => {
    const { s, placed } = withFoundation('pricing.plans', 'stats.row');
    const fieldsOf = (st: ProjectState, nodeId: string, id: string) =>
      samples(st, 'SAMPLE_DEFAULT')
        .filter((d) => d.nodeId === nodeId && (placeOf(d) as { itemId?: string }).itemId === id)
        .map((d) => (placeOf(d) as { field?: string }).field)
        .sort();
    const plans = placed['pricing.plans'];
    const added = applyOperations(s, [{ type: 'instance.listInsert', owner: home(s), nodeId: plans.id, prop: 'plans', item: {} }]);
    const id = added.results[0].itemId as string;
    // A plan just added is the new item's sample, its price with it.
    expect(fieldsOf(added.state, plans.id, id)).toEqual(['features', 'name', 'price']);
    const list = () =>
      structuredClone(added.state.pages[added.state.site.homePageId].nodes[plans.id] as InstanceNode).props.plans as ListItem[];
    const write = (values: Record<string, unknown>) => {
      const next = list().map((it) => (it.id === id ? { ...it, ...values } : it));
      return setProps(added.state, plans.id, { plans: next });
    };
    const ownFeatures = [{ type: 'check', items: [[{ text: 'One project' }], [{ text: 'Email support' }]] }];
    // A free tier the author wrote: its $0 is theirs.
    expect(
      fieldsOf(write({ name: 'Solo', period: 'per month', description: 'For one person.', features: ownFeatures }), plans.id, id)
    ).toEqual([]);
    // Its name written and its features not: the plan is still partly the new item's, its price with it.
    expect(fieldsOf(write({ name: 'Solo' }), plans.id, id)).toEqual(['features', 'price']);
    expect(fieldsOf(write({ features: ownFeatures }), plans.id, id)).toEqual(['name', 'price']);
    // A figure written over is never named.
    expect(fieldsOf(write({ price: '$12' }), plans.id, id)).toEqual(['features', 'name']);
    // A stat's figure follows its label the same way.
    const stats = placed['stats.row'];
    const withStat = applyOperations(s, [{ type: 'instance.listInsert', owner: home(s), nodeId: stats.id, prop: 'items', item: {} }]);
    const stat = withStat.results[0].itemId as string;
    expect(fieldsOf(withStat.state, stats.id, stat)).toEqual(['label', 'value']);
    const items = (withStat.state.pages[withStat.state.site.homePageId].nodes[stats.id] as InstanceNode).props.items as ListItem[];
    const labelled = setProps(withStat.state, stats.id, {
      items: items.map((it) => (it.id === stat ? { ...it, label: 'Gardens planted' } : it))
    });
    expect(fieldsOf(labelled, stats.id, stat)).toEqual([]);
  });

  it('holds a figure to the sample words its row shows, and names a figure with none to go by (#3153)', () => {
    const design = (componentId: string, fields: Record<string, ReturnType<typeof P.str>>, shown: string[]) => (s: ProjectState) =>
      projectDesign(s, {
        componentId,
        name: 'Prices',
        properties: { plans: P.list('Plans', 'Plan', fields, [], { titleField: 'name' }) },
        parts: { root: { nodeId: 'root', label: 'Section' } },
        build: (b) =>
          b.el('root', 'section', { name: 'Section' }, [
            b.repeat('rows', 'plans', [
              b.el(
                'row',
                'div',
                { name: 'Row' },
                shown.map((f) => b.text(`row-${f}`, 'p', item(f), { name: f }))
              )
            ])
          ])
      });
    const place = (make: (s: ProjectState) => ComponentDefinition, item: Record<string, unknown>) => {
      const s = createStarterState('blank', 'Garden Co', false);
      const node = makeInstance(make(s));
      node.props.plans = [{ id: 'p1', ...item }];
      s.pages[s.site.homePageId].nodes[node.id] = node;
      s.pages[s.site.homePageId].rootIds.push(node.id);
      return samples(s, 'SAMPLE_DEFAULT')
        .map((d) => (placeOf(d) as { field?: string }).field)
        .sort();
    };
    // A tagline left as it started, but never shown, doesn't hold the price.
    const hiddenTagline = design(
      'project.prices',
      { name: P.sample(P.str('Name', 'Plan')), price: P.sample(P.str('Price', '$0')), tagline: P.sample(P.str('Tagline', 'A short line')) },
      ['name', 'price']
    );
    expect(place(hiddenTagline, { name: 'Plan', price: '$0', tagline: 'A short line' })).toEqual(['name', 'price']);
    expect(place(hiddenTagline, { name: 'Solo', price: '$0', tagline: 'A short line' })).toEqual([]);
    // A price that is the item's only sample field is named while it is the new item's.
    const lonePrice = design('project.lone', { name: P.str('Name', ''), price: P.sample(P.str('Price', '$0')) }, ['name', 'price']);
    expect(place(lonePrice, { name: 'Solo', price: '$0' })).toEqual(['price']);
  });

  describe('a sample item written over in part (#6851)', () => {
    /** A section with its list cut to the rows at `keep`, each written over as `writes` says. */
    const partly = (componentId: string, prop: string, keep: number[], ...writes: Array<Record<string, unknown>>) => {
      const { s, placed } = withFoundation(componentId);
      const node = placed[componentId];
      const all = node.props[prop] as ListItem[];
      const rows = keep.map((k, i) => ({ ...structuredClone(all[k]), ...writes[i] }));
      const st = setProps(s, node.id, { [prop]: rows });
      return { st, node, rows, all, write: (next: unknown[]) => setProps(st, node.id, { [prop]: next }) };
    };
    const inRows = (st: ProjectState) => samples(st).filter((d) => (placeOf(d) as { itemId?: string }).itemId);

    it('names what is left of a renamed service, its price with it, leading to its description', () => {
      const whole = partly('pricing.menu', 'items', [0]);
      expect(inRows(whole.st)).toHaveLength(1);
      const { st, rows, node } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const found = inRows(st);
      expect(found).toHaveLength(1);
      expect(found[0].code).toBe('SAMPLE_DEFAULT');
      expect(placeOf(found[0])).toEqual({ kind: 'prop', nodeId: node.id, prop: 'items', itemId: rows[0].id, field: 'description' });
      expect(found[0].sample).toEqual({
        what: 'Item 1 → Description',
        words: 'Two hours in your home to talk through ideas, priorities and budget, with a written summary afterwards.',
        also: [
          { label: 'Price', words: '$350' },
          { label: 'Course or category', words: 'Consultations' },
          { label: 'Badges', words: '2 hours' }
        ]
      });
      expect(found[0].message).toMatch(
        /Description “Two hours in your home.*, Price “\$350”, Course or category “Consultations” and Badges “2 hours”\. /
      );
      // What the AI is asked to replace says all of it.
      expect(diagnosticHandoff(st, found[0])?.text).toMatch(
        /”, Price “\$350”, Course or category “Consultations”, Badges “2 hours” \(Item 1 → Description\) in /
      );
    });

    it('leaves out what is written over or hidden, and says nothing once the sample’s own words are gone', () => {
      const { st, rows, node, write } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const labels = (s: ProjectState) => inRows(s).map((d) => (d.sample?.also ?? []).map((a) => a.label));
      expect(labels(write([{ ...rows[0], price: 'R180' }]))).toEqual([['Course or category', 'Badges']]);
      const hide = (s: ProjectState, partId: string) =>
        run(s, { type: 'node.setStyle', owner: home(s), nodeId: node.id, partId, scope: 'base', property: 'hidden', value: true });
      expect(labels(hide(st, 'price'))).toEqual([['Course or category', 'Badges']]);
      expect(labels(hide(st, 'category'))).toEqual([['Price', 'Badges']]);
      expect(labels(hide(st, 'item'))).toEqual([]);
      // The same price, category and badge on a service of the author's own are coincidence (#3153).
      expect(labels(write([{ ...rows[0], description: 'We patch or swap the tube while you wait.' }]))).toEqual([]);
      expect(labels(write([]))).toEqual([]);
    });

    it('keeps what is left as it is, wherever the row moves and whatever else of it changes, until its sample details do', () => {
      const { st, rows, all, write } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const kept = new Set(inRows(st).map(keptSampleKey));
      const left = (s: ProjectState) => {
        // Still found, so what is gone was kept.
        expect(inRows(s).length).toBeGreaterThan(0);
        return withoutKeptSamples(inRows(s), kept, new Set());
      };
      expect(left(st)).toEqual([]);
      expect(left(write([{ ...rows[0], name: 'Wheel truing' }]))).toEqual([]);
      const own = { ...all[1], name: 'Brakes', price: 'R90', description: 'Pads and cables.' };
      expect(left(write([own, rows[0]]))).toEqual([]);
      expect(left(write([{ ...rows[0], price: 'R180' }]))).toHaveLength(1);
      expect(left(write([rows[0], { ...rows[0], id: 'i_other' }]))).toHaveLength(1);
    });

    it('reads a plan’s rich text, and each sample a row mixes, but not a price from a sample it shows no words of', () => {
      const one = partly('pricing.plans', 'plans', [0], { name: 'Tune-up', description: 'Ours.' });
      expect(inRows(one.st).map((d) => [(placeOf(d) as { field: string }).field, d.sample?.also?.some((a) => a.words === '$350')])).toEqual(
        [['features', true]]
      );
      const [consultation, design] = one.all;
      const mixed = { ...consultation, name: 'Tune-up', description: design.description };
      const details = (row: unknown) =>
        inRows(one.write([row])).map((d) => [d.sample!.words, ...(d.sample!.also ?? []).map((a) => a.words)]);
      const features = expect.stringContaining('Two-hour site visit');
      expect(details(mixed)).toEqual([[design.description, features, '$350', 'one visit', 'Book a visit']]);
      expect(details({ ...design, name: 'Tune-up', price: '$350' })).toEqual([
        [design.description, expect.stringContaining('Drawings for tender'), 'fixed fee', 'Recommended', 'Start a project']
      ]);
    });

    it('takes a question answered anew, and a whole sample item’s second copy, for the author’s', () => {
      const faq = partly('faq.list', 'items', [3], { answer: ['Only within the city.'] });
      expect(inRows(faq.st)).toEqual([]);
      const asked = partly('faq.list', 'items', [3], { question: 'How far do you travel?' });
      expect(inRows(asked.st).map((d) => (placeOf(d) as { field: string }).field)).toEqual(['answer']);
      const menu = partly('pricing.menu', 'items', [0]);
      expect(inRows(menu.write([menu.rows[0], { ...menu.rows[0], id: 'i_copy' }]))).toHaveLength(1);
    });

    it('goes by six words or more, of any language, in a list marked as samples', () => {
      const left = (blurb: string, change: (plans: Record<string, unknown>) => void = () => {}) => {
        const { s, def, node } = withSamples();
        const plans = s.components[def.id].properties.plans as unknown as Record<string, unknown>;
        plans.default = [{ id: 'item-1', name: 'Starter', blurb }];
        node.props.plans = [{ id: 'i_1', name: 'Ours', blurb }];
        change(plans);
        return inRows(s).map((d) => d.sample!.words);
      };
      const six = 'Beds planted to flower all year';
      expect(left(six)).toEqual([six]);
      expect(left('Beds that flower all year')).toEqual([]);
      expect(left('10 20 30 40 50 60 70')).toEqual([]);
      const chinese = '我们上门两小时讨论您的想法和预算';
      expect(left(chinese)).toEqual([chinese]);
      expect(left(six, (plans) => delete plans.sampleDefault)).toEqual([]);
      // A default damaged by hand says nothing, and stops none of the other checks.
      expect(left(six, (plans) => (plans.default = {}))).toEqual([]);
    });

    it('goes by text another finding names, without naming it twice', () => {
      const { st, rows, node } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const def = structuredClone(st.components[(node as InstanceNode).definitionId]);
      const items = def.properties.items as unknown as { fields: Record<string, object> };
      items.fields.description = { ...items.fields.description, sampleDefault: true, default: rows[0].description };
      st.components[def.id] = def;
      expect(inRows(st).map((d) => [(placeOf(d) as { field: string }).field, d.sample!.words, d.sample!.also])).toEqual([
        ['description', rows[0].description, undefined],
        ['price', '$350', undefined]
      ]);
    });

    it('goes by no text its placement or item hides, and takes no other finding away', () => {
      const { s, def, node } = withSamples();
      const blurb = 'Say who this plan is for and why.';
      const plans = s.components[def.id].properties.plans as unknown as { fields: Record<string, object>; default: object[] };
      plans.default = [{ id: 'item-1', name: 'Starter', blurb }];
      plans.fields.blurb = P.sample(P.str('Blurb', blurb));
      s.components[def.id].parts.blurb = { nodeId: 'plan-blurb', label: 'Blurb' };
      node.props.plans = [
        { id: 'i_1', name: 'Ours', blurb },
        { id: 'i_2', name: 'Theirs', blurb }
      ];
      const marked = plans.fields.blurb;
      plans.fields.blurb = P.str('Blurb', '');
      const ids = (st: ProjectState) => inRows(st).map((d) => (placeOf(d) as { itemId: string }).itemId);
      expect(ids(s)).toEqual(['i_1', 'i_2']);
      const hide = (itemId?: string) =>
        run(s, {
          type: 'node.setStyle',
          owner: home(s),
          nodeId: node.id,
          partId: 'blurb',
          ...(itemId ? { itemId } : {}),
          scope: 'base',
          property: 'hidden',
          value: true
        });
      expect(ids(hide('i_1'))).toEqual(['i_2']);
      expect(ids(hide())).toEqual([]);
      plans.fields.blurb = marked;
      expect(ids(hide('i_1'))).toEqual(['i_1', 'i_2']);
      plans.fields.blurb = P.str('Blurb', '');
      // Shown in a second place that nothing hides, it still counts.
      const tree = s.components[def.id].tree!;
      tree.nodes['plan-again'] = { ...structuredClone(tree.nodes['plan-blurb']), id: 'plan-again' };
      (tree.nodes.plan as { children: string[] }).children.push('plan-again');
      expect(ids(hide('i_1'))).toEqual(['i_1', 'i_2']);
      // Nor is what another component or a list around the list shows judged by this item's styles.
      const within = (change: (nodes: Record<string, GraphNode>) => void) => {
        const st = hide('i_1');
        const copy = structuredClone(st.components[def.id]);
        delete copy.tree!.nodes['plan-again'];
        const plan = copy.tree!.nodes.plan as { children: string[] };
        plan.children = plan.children.filter((id) => id !== 'plan-again');
        change(copy.tree!.nodes);
        return ids({ ...st, components: { ...st.components, [def.id]: copy } });
      };
      expect(within(() => {})).toEqual(['i_2']);
      expect(
        within((nodes) => {
          const list = nodes.list as { children: string[] };
          nodes.outer = { ...structuredClone(nodes['plan-items']), id: 'outer', children: list.children } as GraphNode;
          list.children = ['outer'];
        })
      ).toContain('i_1');
      expect(
        within((nodes) => {
          (nodes['plan-items'] as { filter?: unknown }).filter = { field: 'blurb' };
        })
      ).toContain('i_1');
      expect(
        within((nodes) => {
          nodes.card = { id: 'card', kind: 'instance', definitionId: 'gone', props: { words: { $item: 'blurb' } } } as unknown as GraphNode;
        })
      ).toContain('i_1');
    });

    it('reads the category and badges only of the price list as Foundation ships it', () => {
      const { st, node } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const def = st.components[(node as InstanceNode).definitionId];
      st.components[def.id] = { ...def, source: `${def.source}\n<!-- changed -->` } as ComponentDefinition;
      expect(inRows(st).map((d) => d.sample!.also)).toEqual([[{ label: 'Price', words: '$350' }]]);
    });

    it('names a price the AI made up once, by itself', () => {
      const { st, rows, node } = partly('pricing.menu', 'items', [0], { name: 'Puncture repair' });
      const at = st.pages[st.site.homePageId].nodes[node.id] as InstanceNode;
      at.samplePrices = [{ prop: 'items', itemId: rows[0].id, field: 'price', value: '$350' }];
      const found = inRows(st);
      expect(found.map((d) => d.code).sort()).toEqual(['SAMPLE_DEFAULT', 'SAMPLE_PRICE']);
      expect(found.find((d) => d.code === 'SAMPLE_DEFAULT')!.sample!.also!.map((a) => a.label)).toEqual(['Course or category', 'Badges']);
    });
  });

  it('names none of the reusable words of search, a contact form’s fields and button, or a feed', () => {
    const { s, placed } = withFoundation('site.search', 'contact.form', 'blog.posts', 'content.pages');
    for (const id of ['site.search', 'blog.posts', 'content.pages']) expect(namedFields(s, placed[id]), id).toEqual([]);
    // The form's lead is the house business's; its standard fields and its submit label are the visitor's to read as they are.
    expect(namedFields(s, placed['contact.form'])).toEqual(['lead']);
    // A field the author adds starts with the release's stub label, which is named until it is written.
    const form = placed['contact.form'];
    const added = applyOperations(s, [{ type: 'instance.listInsert', owner: home(s), nodeId: form.id, prop: 'fields', item: {} }]);
    const id = added.results[0].itemId as string;
    expect(
      samples(added.state, 'SAMPLE_DEFAULT')
        .filter((d) => (placeOf(d) as { itemId?: string }).itemId === id)
        .map((d) => (placeOf(d) as { field?: string }).field)
    ).toEqual(['label']);
  });

  it('offers a project’s older, unmarked Foundation sections as Updates, which keep their content and single-item styles', () => {
    const { s: placedState, placed } = withFoundation('pricing.plans', 'testimonials.grid');
    const plans = placed['pricing.plans'];
    const featured = (plans.props.plans as ListItem[])[1].id;
    let s = run(
      placedState,
      { type: 'instance.setProp', owner: home(placedState), nodeId: plans.id, prop: 'heading', value: 'Garden care plans' },
      {
        type: 'node.setStyle',
        owner: home(placedState),
        nodeId: plans.id,
        partId: 'plan',
        itemId: featured,
        scope: 'base',
        property: 'border',
        value: { token: 'border.strong' }
      }
    );
    const before = structuredClone(s.pages[s.site.homePageId].nodes);
    // The project installed these before the release marked them: the lock names those older definitions.
    const older = [plans.definitionId, placed['testimonials.grid'].definitionId];
    for (const id of older) {
      s.components[id] = unmarked(s.components[id]);
      s.themeLock.components[id].hash = definitionHash(s.components[id]);
    }
    expect(samples(s, 'SAMPLE_DEFAULT').filter((d) => d.nodeId === plans.id || d.nodeId === placed['testimonials.grid'].id)).toEqual([]);
    expect(
      themeUpdates(s)
        .available.map((a) => a.id)
        .sort()
    ).toEqual([...older].sort());
    s = run(s, { type: 'theme.refresh' });
    expect(themeUpdates(s)).toEqual({ available: [], kept: [] });
    expect(s.pages[s.site.homePageId].nodes).toEqual(before);
    expect((s.pages[s.site.homePageId].nodes[plans.id] as InstanceNode).itemOverrides).toEqual({
      plan: { list: 'plans', items: { [featured]: { base: { border: { token: 'border.strong' } } } } }
    });
    // Now current, the sections name the sample copy left as it started, and not the heading written over.
    expect(namedFields(s, plans)).not.toContain('heading');
    expect(namedFields(s, plans)).toEqual(expect.arrayContaining(['lead', 'plans.name']));
    expect(namedFields(s, placed['testimonials.grid'])).toEqual(expect.arrayContaining(['heading', 'items.name']));
  });
});

describe('basic elements’ first words', () => {
  const SECTION = 'n_section01';
  const start = () => {
    const s = createStarterState('blank', 'Garden Co', false);
    return run(s, { type: 'node.insert', newNodeId: SECTION, owner: home(s), parentId: null, componentId: 'layout.section' });
  };
  const insert = (s: ProjectState, op: Partial<Extract<EditOperation, { type: 'node.insert' }>>) => {
    const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: SECTION, slot: 'content', ...op } as EditOperation]);
    return { s: r.state, id: r.results[0].nodeId as string };
  };

  it('names a heading, paragraph, rich text, badge, caption and linked button still saying what they were added with', () => {
    let s = start();
    for (const primitive of ['heading', 'paragraph', 'richtext', 'badge', 'figure', 'button'] as const) s = insert(s, { primitive }).s;
    const button = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'link')!;
    // Unlinked, the site leaves the button out.
    expect(samples(s, 'SAMPLE_ELEMENT_STUB').map((d) => d.message.replace(/^Home: /, '').split(' still')[0])).toEqual([
      'a heading',
      'a paragraph',
      'a text block',
      'a badge',
      'a caption'
    ]);
    s = setContent(s, button.id, 'link', { type: 'page', target: s.site.homePageId });
    const found = samples(s, 'SAMPLE_ELEMENT_STUB');
    expect(found).toHaveLength(6);
    expect(found[5].message).toBe(
      `Home: a button still says “${ELEMENT_STUBS.button}”, the words it was added with. Write your own, or keep it as it is.`
    );
    // The badge's and figure's words are their text, which the row leads to.
    const badge = found[3];
    expect(s.pages[s.site.homePageId].nodes[badge.nodeId!]).toMatchObject({ kind: 'text', text: 'New', name: 'Label' });
    expect(destinationForDiagnostic(s, badge)).toEqual({ kind: 'element', owner: home(s), nodeId: badge.nodeId });
  });

  it('stops naming one once its words change, and keeps one badge without quieting another', () => {
    let s = start();
    const a = insert(s, { primitive: 'heading' });
    s = a.s;
    s = setContent(s, a.id, 'text', 'Our gardens');
    expect(samples(s)).toEqual([]);
    s = insert(s, { primitive: 'badge' }).s;
    s = insert(s, { primitive: 'badge' }).s;
    const both = samples(s);
    expect(both).toHaveLength(2);
    // A badge that says "New" on purpose is kept; the second still says it was never written.
    const kept = new Set([keptSampleKey(both[0])]);
    expect(withoutKeptSamples(validateState(s), kept, new Set()).filter((d) => d.code.startsWith('SAMPLE_'))).toEqual([both[1]]);
    // A word anywhere else, typed by the author, is no stub: a paragraph saying "New", "New heading" or "Add a caption.".
    for (const text of ['New', ELEMENT_STUBS.heading, ELEMENT_STUBS.caption])
      expect(samples(insert(s, { primitive: 'paragraph', text }).s), text).toHaveLength(2);
  });

  it('names a button by its words only when it goes somewhere, and leaves out what the site hides at every size', () => {
    let s = start();
    const b = insert(s, { primitive: 'button' });
    s = run(b.s, { type: 'node.setContent', owner: home(b.s), nodeId: b.id, field: 'appearance', value: 'link' });
    // A plain link with nowhere to go shows its words, but is no button anyone follows.
    expect(samples(s)).toEqual([]);
    const h = insert(s, { primitive: 'heading' });
    expect(samples(h.s)).toHaveLength(1);
    const hidden = run(h.s, { type: 'node.setStyle', owner: home(h.s), nodeId: h.id, scope: 'base', property: 'hidden', value: true });
    expect(samples(hidden)).toEqual([]);
    // Hidden with the section it is in, too.
    expect(
      samples(run(h.s, { type: 'node.setStyle', owner: home(h.s), nodeId: SECTION, scope: 'base', property: 'hidden', value: true }))
    ).toEqual([]);
  });
});

/** Foundation's sample photos, as the assets a project gets for them, and the IDs of those the tests name. */
const SAMPLES = themeSamples('foundation');
const ID = {
  hero: sampleAssetId('foundation', 'hero'),
  studio: sampleAssetId('foundation', 'studio'),
  kitchen: sampleAssetId('foundation', 'kitchen'),
  person1: sampleAssetId('foundation', 'person-1')
};

/** The Business starter with its sample photos in the library, as a new project made with them has. */
function business(name = 'Test Studio'): ProjectState {
  const s = createStarterState('business', name, true);
  for (const a of SAMPLES)
    s.assets.assets[a.id] = {
      id: a.id,
      name: a.name,
      kind: 'image',
      file: `static/assets/${a.id}.webp`,
      mime: 'image/webp',
      width: 1600,
      height: 1067,
      bytes: 1000
    } as unknown as AssetRecord;
  return s;
}

describe('the Business starter’s copy and photos', () => {
  it('names the copy and photos a new project still shows, each leading to its field', () => {
    const s = business();
    const copy = samples(s, 'SAMPLE_STARTER_COPY');
    const photos = samples(s, 'SAMPLE_STARTER_PHOTO');
    expect(copy.map((d) => d.message)).toContain(
      'Home: Split hero’s Heading still shows sample text, “Calm, considered spaces for everyday life”. Write your own, or keep it as it is.'
    );
    // Copy the starter gives a section even where it is the section's own default, a team member's name, and the footer's tagline.
    expect(copy.some((d) => /Eyebrow still shows sample text, “Interior design studio”/.test(d.message))).toBe(true);
    expect(copy.some((d) => /Person 1 of Team’s People → Name still shows sample text, “Hannah Wells”/.test(d.message))).toBe(true);
    expect(copy.some((d) => d.message.startsWith('Footer: Footer’s Tagline'))).toBe(true);
    // Not the site's own name, its menus or its copyright line.
    expect(copy.filter((d) => ['siteName', 'links', 'copyright'].includes((placeOf(d) as { prop?: string }).prop ?? ''))).toEqual([]);
    // The site's description and each page's own search description: Home has none, and shows the site's (#2160).
    expect(copy.filter((d) => placeOf(d)?.kind === 'site' || placeOf(d)?.kind === 'pageSeo').map((d) => placeOf(d))).toEqual([
      { kind: 'site', field: 'description' },
      ...s.site.pageOrder
        .filter((pageId) => pageId !== s.site.homePageId)
        .map((pageId) => ({ kind: 'pageSeo', pageId, field: 'description' }))
    ]);
    expect(
      destinationForDiagnostic(
        s,
        copy.find((d) => placeOf(d)?.kind === 'site')!
      )
    ).toEqual({ kind: 'site', field: 'description' });
    // Formatted text is gone to in its words, not at its formatting buttons (#5884); plain text at its field.
    const inProp = (prop: string) =>
      destinationForDiagnostic(
        s,
        copy.find((d) => (placeOf(d) as { prop?: string }).prop === prop)!
      );
    expect(inProp('body')).toMatchObject({ kind: 'prop', prop: 'body', control: 'text' });
    expect(inProp('lead')).not.toHaveProperty('control');
    // Every photo it places: the hero's, the studio's, the gallery's three and the team's three portraits.
    expect(photos.map((d) => d.message.match(/sample photo “([^”]+)”/)![1]).sort()).toEqual(SAMPLES.map((a) => a.name).sort());
    const hero = photos.find((d) => d.message.includes('“Hero interior”'))!;
    expect(hero.message).toBe(
      'Home: Split hero’s Image still shows the sample photo “Hero interior”. Replace it with a picture of your own, or keep it as it is.'
    );
    const portrait = photos.find((d) => d.message.includes('“Portrait 1”'))!;
    expect(placeOf(portrait)).toMatchObject({ kind: 'prop', prop: 'people', field: 'portrait' });
  });

  it('takes a section’s own defaults for the design’s, and a project the starter did not make for the author’s', () => {
    // A Contact section's "Contact" eyebrow, or a hero's "Get in touch", is the same words as the starter's, but not its copy.
    for (const s of [business(), createStarterState('blank', 'Test Studio', false)]) {
      const before = samples(s, 'SAMPLE_STARTER_COPY').length;
      let next = s;
      for (const componentId of ['contact.details', 'cta.banner', 'hero.centered'])
        next = run(next, { type: 'node.insert', owner: home(next), parentId: null, componentId });
      expect(samples(next, 'SAMPLE_STARTER_COPY')).toHaveLength(before);
    }
    // Nor anything at all in a project the starter did not make, though its words are the starter's.
    const blank = createStarterState('blank', 'Test Studio', false);
    const placed = run(blank, {
      type: 'node.insert',
      owner: home(blank),
      parentId: null,
      componentId: 'hero.split',
      props: { heading: 'Calm, considered spaces for everyday life' }
    } as EditOperation);
    expect(samples(placed, 'SAMPLE_STARTER_COPY')).toEqual([]);
  });

  it('still knows the starter’s copy once its section changes design', () => {
    const s = business();
    const hero = samples(s, 'SAMPLE_STARTER_COPY').find((d) => d.message.includes('“Calm, considered spaces for everyday life”'))!;
    const swapped = run(s, {
      type: 'instance.swapComponent',
      owner: hero.owner as OwnerRef,
      nodeId: hero.nodeId!,
      componentId: 'hero.centered',
      allowDrops: true
    });
    const after = samples(swapped, 'SAMPLE_STARTER_COPY').filter((d) => d.message.includes('“Calm, considered spaces for everyday life”'));
    expect(after).toHaveLength(1);
    expect(after[0].message).not.toMatch(/Split hero/);
  });

  it('stops naming a photo replaced on the page, though the photo stays in Assets, and one given a file of the author’s', () => {
    let s = business();
    const hero = samples(s, 'SAMPLE_STARTER_PHOTO').find((d) => d.message.includes('“Hero interior”'))!;
    s.assets.assets.a_own = {
      ...s.assets.assets[ID.hero],
      id: 'a_own',
      name: 'Our shop',
      file: 'static/assets/own.jpg',
      originalName: 'own.jpg'
    } as AssetRecord;
    s = setPropsAt(s, hero, { image: { assetId: 'a_own', alt: 'Our shop' } });
    expect(Object.hasOwn(s.assets.assets, ID.hero)).toBe(true);
    const left = samples(s, 'SAMPLE_STARTER_PHOTO');
    expect(left.some((d) => d.message.includes('“Hero interior”'))).toBe(false);
    expect(left).toHaveLength(SAMPLES.length - 1);
    // The studio photo given another file, from the author's disk, under the same ID.
    s.assets.assets[ID.studio] = { ...s.assets.assets[ID.studio], originalName: 'studio-own.jpg' } as AssetRecord;
    expect(samples(s, 'SAMPLE_STARTER_PHOTO').some((d) => d.message.includes('“Studio table”'))).toBe(false);
    // Unused, the photos in the library say nothing; a sharing image that is one does.
    s.site.socialImage = ID.kitchen;
    expect(
      samples(s, 'SAMPLE_STARTER_PHOTO')
        .filter((d) => placeOf(d)?.kind === 'site')
        .map((d) => d.message)
    ).toEqual([
      'The site’s sharing image is still the sample photo “Kitchen”. Choose a picture of your own in Site details, or keep it as it is.'
    ]);
  });

  it('still knows the copy that names the site after the site is renamed, and stops once it is written over', () => {
    let s = business('Alder Studio');
    s = run(s, { type: 'site.update', name: 'Birch & Co' });
    // A duplicated project names its copy afresh: the starter's name still reads the sentences written with it.
    s.manifest.name = 'Birch & Co';
    const about = s.site.pageOrder[1];
    expect(
      samples(s, 'SAMPLE_STARTER_COPY').some((d) => placeOf(d)?.kind === 'pageSeo' && (placeOf(d) as { pageId: string }).pageId === about)
    ).toBe(true);
    expect(samples(s).some((d) => /“Alder Studio designs homes/.test(d.message))).toBe(true);
    // The same section copy with the old name found and replaced by the new one is still the starter's (#6375).
    const replaced: ProjectState = {
      ...(JSON.parse(JSON.stringify(s).split('Alder Studio').join('Birch & Co')) as ProjectState),
      manifest: s.manifest
    };
    expect(samples(replaced).some((d) => /“Birch & Co designs homes/.test(d.message))).toBe(true);
    // Words of the author's own are theirs, and "Contact anything." is never the starter's "Contact Alder Studio.".
    const contact = s.site.pageOrder[2];
    s = run(
      s,
      { type: 'page.update', pageId: about, description: 'The people who make our spaces.' },
      { type: 'page.update', pageId: contact, description: 'Contact us today.' }
    );
    const pages = samples(s, 'SAMPLE_STARTER_COPY').flatMap((d) =>
      placeOf(d)?.kind === 'pageSeo' ? [(placeOf(d) as { pageId: string }).pageId] : []
    );
    expect(pages).toEqual([]);
    // Nor in a project the starter did not make, whatever it is called.
    const blank = createStarterState('blank', 'Alder Studio', false);
    expect(
      samples(
        run(blank, {
          type: 'site.update',
          description: 'Alder Studio is an independent interior design studio creating calm, practical homes and small workplaces.'
        })
      )
    ).toEqual([]);
  });

  it('names the starter’s copy rewritten with the site’s new name, as the handed-over project does (#6375)', () => {
    // A rebrand: the site renamed, and every other mention of the old name found and replaced, the starter's search
    // descriptions included, with the rest of each sentence left as the starter wrote it.
    const made = run(createStarterState('studio', 'Kloof House', false), { type: 'site.update', name: 'Fold & Field Interiors' });
    const renamed: ProjectState = {
      ...(JSON.parse(JSON.stringify(made).split('Kloof House').join('Fold & Field Interiors')) as ProjectState),
      manifest: made.manifest
    };
    expect(renamed.manifest.starterSiteName).toBe('Kloof House');
    const work = renamed.site.pageOrder.find((id) => renamed.pages[id].title === 'Work')!;
    expect(renamed.pages[work].seo.description).toBe('Selected projects by Fold & Field Interiors.');
    const described = samples(renamed, 'SAMPLE_STARTER_COPY').flatMap((d) =>
      placeOf(d)?.kind === 'pageSeo' ? [renamed.pages[(placeOf(d) as { pageId: string }).pageId].title] : []
    );
    expect(described.sort()).toEqual(['About', 'Contact', 'Process', 'Work']);
    expect(samples(renamed, 'SAMPLE_STARTER_COPY').some((d) => placeOf(d)?.kind === 'site')).toBe(true);
    const named = (s: ProjectState) =>
      samples(s)
        .map((d) => d.message)
        .sort();
    // The export names the starter after the site once nothing handed over says the old name (#2755): the same
    // sample content is left on either side of the handover.
    const handed = { ...renamed, manifest: { ...renamed.manifest, starterSiteName: 'Fold & Field Interiors' } };
    expect(named(renamed)).toEqual(named(handed));
  });

  it('never names a sample contact detail, which the export reviews, however it is written', () => {
    const s = business();
    expect(
      samples(s).some((d) => [SAMPLE_CONTACT.email, SAMPLE_CONTACT.phone, SAMPLE_CONTACT.address].some((v) => d.message.includes(v)))
    ).toBe(false);
    // Marked sample defaults that are the sample details, as the review finds them, are its to name; a mailbox that only
    // ends like the sample one is no sample detail, and is named here.
    const { s: own, node } = withSamples();
    const of = (st: ProjectState) => samples(st).filter((d) => (placeOf(d) as { prop?: string }).prop === 'email');
    expect(of(own)).toEqual([]);
    /** The design's sample email made `value`, which the placement shows as its default. */
    const starting = (value: string) => {
      const marked = structuredClone(own);
      const def = marked.components[node.definitionId];
      def.properties.email = { ...def.properties.email, default: value } as typeof def.properties.email;
      delete (marked.pages[marked.site.homePageId].nodes[node.id] as InstanceNode).props.email;
      return marked;
    };
    for (const value of ['Call +1 (555) 0134 today', '12 Harbor Lane,Millbrook']) expect(of(starting(value)), value).toEqual([]);
    expect(of(starting('myhello@example.com'))).toHaveLength(1);
    // Only on the pages, and the shared header and footer a page shows, which the export reviews: in a footer only
    // other pages show (a collection's index, say), or a collection's layout, which it does not, the email is named here.
    const footer = (st: ProjectState) =>
      sampleContentDiagnostics(
        st,
        st,
        [{ owner: { kind: 'shell', id: 'footer' }, tree: st.pages[st.site.homePageId], label: 'Footer' }],
        freshKeeper(st)
      ).filter((d) => (placeOf(d) as { prop?: string }).prop === 'email');
    expect(footer(own)).toEqual([]);
    const hidden = structuredClone(own);
    for (const pg of Object.values(hidden.pages)) pg.showFooter = false;
    expect(footer(hidden)).toHaveLength(1);
    const page = own.pages[own.site.homePageId];
    const inLayout = sampleContentDiagnostics(
      own,
      own,
      [{ owner: { kind: 'template', id: 'notes' }, tree: page, label: 'Notes layout' }],
      freshKeeper(own)
    );
    expect(inLayout.filter((d) => (placeOf(d) as { prop?: string }).prop === 'email').map((d) => d.message)).toEqual([
      `Notes layout: Samples’ Email still shows the sample text its design starts with, “${SAMPLE_CONTACT.email}”. Write your own, or keep it as it is.`
    ]);
  });
});

/** Change a placement's values where a finding names it. */
function setPropsAt(s: ProjectState, d: Diagnostic, props: Record<string, unknown>): ProjectState {
  return setProps(s, d.nodeId!, props, d.owner as OwnerRef);
}

describe('the Component showcase', () => {
  it('names none of what it placed on purpose, and what the author adds to it', () => {
    const s = business();
    const showcase = createStarterState('showcase', 'Showcase', true);
    for (const a of SAMPLES) showcase.assets.assets[a.id] = structuredClone(s.assets.assets[a.id]);
    const fixtures = new Set(sampleFixtures(showcase));
    const def = sampleDesign(showcase);
    const shown = validateState(showcase);
    // Its own placements show the sample photos, which the exemption alone keeps out of Project health.
    expect(shown.filter((d) => d.code === 'SAMPLE_STARTER_PHOTO').length).toBeGreaterThan(0);
    expect(withoutKeptSamples(shown, new Set(), fixtures).filter((d) => d.code.startsWith('SAMPLE_'))).toEqual([]);
    const added = makeInstance(def);
    showcase.pages[showcase.site.homePageId].nodes[added.id] = added;
    showcase.pages[showcase.site.homePageId].rootIds.push(added.id);
    const after = withoutKeptSamples(validateState(showcase), new Set(), fixtures).filter((d) => d.code.startsWith('SAMPLE_'));
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((d) => d.nodeId === added.id)).toBe(true);
    void s;
  });
});

describe('keeping sample content as it is', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('leaves the project’s diagnostics, which Project health and the AI read, for that value at that place alone', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-sample-keep-')));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Keep Studio', false));
    try {
      const all = session.diagnostics();
      // Nothing kept: the very list validation made.
      expect(session.diagnostics()).toBe(all);
      const found = all.filter((d) => d.code === 'SAMPLE_STARTER_COPY');
      const [first, second] = found;
      session.keepSamples([keptSampleKey(first)], []);
      const left = session.diagnostics();
      expect(left).not.toContainEqual(first);
      expect(left).toContainEqual(second);
      expect(left).toHaveLength(all.length - 1);
      // A kept value written over and then back is still kept; another value at the same place is named again.
      const node = first.nodeId!;
      const prop = (placeOf(first) as { prop: string }).prop;
      const owner = first.owner as OwnerRef;
      const tree = session.state.pages[owner.id];
      const was = (tree.nodes[node] as InstanceNode).props[prop];
      await session.apply(
        { operations: [{ type: 'instance.setProp', owner, nodeId: node, prop, value: 'Our own words' }] },
        { label: 'Edit', source: 'user' }
      );
      // Only sample findings have a place: another finding on the same section (#1633's) has none.
      expect(session.diagnostics().some((d) => d.nodeId === node && (placeOf(d) as { prop?: string } | null)?.prop === prop)).toBe(false);
      await session.apply(
        { operations: [{ type: 'instance.setProp', owner, nodeId: node, prop, value: was }] },
        { label: 'Edit back', source: 'user' }
      );
      expect(session.diagnostics()).not.toContainEqual(first);
      // Another sample value at that place is named again: an eyebrow kept as "About" set to the starter's "Contact".
      const eyebrow = session
        .diagnostics()
        .find((d) => d.code === 'SAMPLE_STARTER_COPY' && / Eyebrow still shows sample text, “About”/.test(d.message))!;
      session.keepSamples([keptSampleKey(first), keptSampleKey(eyebrow)], []);
      expect(session.diagnostics()).not.toContainEqual(eyebrow);
      await session.apply(
        {
          operations: [
            { type: 'instance.setProp', owner: eyebrow.owner as OwnerRef, nodeId: eyebrow.nodeId!, prop: 'eyebrow', value: 'Contact' }
          ]
        },
        { label: 'Edit', source: 'user' }
      );
      expect(
        session.diagnostics().some((d) => d.nodeId === eyebrow.nodeId && / Eyebrow still shows sample text, “Contact”/.test(d.message))
      ).toBe(true);
      // The showcase's own placements, remembered as it is made, are never named.
      session.keepSamples([], sampleFixtures(session.state));
      expect(session.diagnostics().filter((d) => d.code.startsWith('SAMPLE_') && d.nodeId)).toEqual([]);
    } finally {
      await session.close();
    }
  });
});

describe('a sample photo’s description left on a picture of the author’s (#2288)', () => {
  const HERO = SAMPLES.find((a) => a.id === ID.hero)!;
  const PORTRAIT = SAMPLES.find((a) => a.id === ID.person1)!;
  /** The Business starter with a photo of the author's in the library, and the hero's picture swapped for it, its description kept. */
  function swapped(alt = HERO.alt, extra: Record<string, unknown> = {}): { s: ProjectState; hero: Diagnostic } {
    const s = business();
    s.assets.assets.a_own = {
      ...s.assets.assets[ID.hero],
      id: 'a_own',
      name: 'Our clinic',
      file: 'static/assets/own.jpg',
      originalName: 'clinic.jpg'
    } as AssetRecord;
    const hero = samples(s, 'SAMPLE_STARTER_PHOTO').find((d) => d.message.includes('“Hero interior”'))!;
    return { s: setPropsAt(s, hero, { image: { assetId: 'a_own', alt, ...extra } }), hero };
  }

  it('names none in a new project, whose sample photos have their own descriptions', () => {
    expect(samples(business(), 'SAMPLE_STARTER_ALT')).toEqual([]);
  });

  it('names the picture, leading to its field, once the photo is replaced and its description kept', () => {
    const { s, hero } = swapped();
    const found = samples(s, 'SAMPLE_STARTER_ALT');
    expect(found.map((d) => d.message)).toEqual([
      'Home: Split hero’s Image still has the alt text of the sample photo “Hero interior”, “A bright living room with oak furniture and linen curtains”. Write alt text for your own picture, or keep it as it is.'
    ]);
    expect(found[0].nodeId).toBe(hero.nodeId);
    expect(placeOf(found[0])).toEqual({ kind: 'prop', nodeId: hero.nodeId, prop: 'image' });
    expect(found[0].severity).toBe('warning');
    expect(found[0].sample).toEqual({ what: 'Image alt text', words: HERO.alt });
    expect(destinationForDiagnostic(s, found[0])).toMatchObject({ kind: 'prop', owner: home(s), nodeId: hero.nodeId, prop: 'image' });
    // The words with space around them are still the sample's.
    expect(samples(swapped(`  ${HERO.alt} `).s, 'SAMPLE_STARTER_ALT')).toHaveLength(1);
  });

  it('still names it once every sample photo is gone from the library, and on a sample photo given a file of the author’s', () => {
    const { s } = swapped();
    for (const a of SAMPLES) delete s.assets.assets[a.id];
    expect(samples(s, 'SAMPLE_STARTER_PHOTO')).toEqual([]);
    expect(samples(s, 'SAMPLE_STARTER_ALT')).toHaveLength(1);
    // The hero photo relinked to a file of the author's, under the same ID: the photo is theirs, the words are not.
    const relinked = business();
    relinked.assets.assets[ID.hero] = { ...relinked.assets.assets[ID.hero], originalName: 'clinic.jpg' } as AssetRecord;
    expect(samples(relinked, 'SAMPLE_STARTER_ALT').map((d) => d.message)).toEqual([
      expect.stringContaining('Split hero’s Image still has the alt text of the sample photo “Hero interior”')
    ]);
  });

  it('names a list item’s picture by its row', () => {
    const s = business();
    s.assets.assets.a_own = {
      ...s.assets.assets[ID.person1],
      id: 'a_own',
      name: 'Dr Patel',
      file: 'static/assets/own.jpg',
      originalName: 'patel.jpg'
    } as AssetRecord;
    const portrait = samples(s, 'SAMPLE_STARTER_PHOTO').find((d) => d.message.includes('“Portrait 1”'))!;
    const node = s.pages[(portrait.owner as OwnerRef).id].nodes[portrait.nodeId!] as InstanceNode;
    const people = (node.props.people as ListItem[]).map((it) =>
      it.id === (placeOf(portrait) as { itemId: string }).itemId ? { ...it, portrait: { assetId: 'a_own', alt: PORTRAIT.alt } } : it
    );
    const next = setPropsAt(s, portrait, { people });
    const found = samples(next, 'SAMPLE_STARTER_ALT');
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(
      /^About: Person 1 of Team’s People still has the alt text of the sample photo “Portrait 1”, “Portrait of Hannah Wells”/
    );
    expect(placeOf(found[0])).toMatchObject({
      kind: 'prop',
      prop: 'people',
      itemId: (placeOf(portrait) as { itemId: string }).itemId,
      field: 'portrait'
    });
  });

  it('names none for a description of the author’s own, or a picture marked decorative', () => {
    expect(samples(swapped('Our clinic’s waiting room').s, 'SAMPLE_STARTER_ALT')).toEqual([]);
    expect(samples(swapped(HERO.alt, { decorative: true }).s, 'SAMPLE_STARTER_ALT')).toEqual([]);
  });

  it('stops naming the one kept as it is, and names it again when the words change to another sample’s', () => {
    const { s, hero } = swapped();
    const [found] = samples(s, 'SAMPLE_STARTER_ALT');
    expect(
      withoutKeptSamples(validateState(s), new Set([keptSampleKey(found)]), new Set()).filter((d) => d.code === 'SAMPLE_STARTER_ALT')
    ).toEqual([]);
    const other = setPropsAt(s, hero, { image: { assetId: 'a_own', alt: PORTRAIT.alt } });
    expect(
      withoutKeptSamples(validateState(other), new Set([keptSampleKey(found)]), new Set()).filter((d) => d.code === 'SAMPLE_STARTER_ALT')
    ).toHaveLength(1);
    // The same words on another picture of the author's are named again too.
    s.assets.assets.a_other = { ...s.assets.assets.a_own, id: 'a_other', name: 'Our reception' } as AssetRecord;
    const moved = setPropsAt(s, hero, { image: { assetId: 'a_other', alt: HERO.alt } });
    expect(
      withoutKeptSamples(validateState(moved), new Set([keptSampleKey(found)]), new Set()).filter((d) => d.code === 'SAMPLE_STARTER_ALT')
    ).toHaveLength(1);
  });

  it('names it on the Component showcase’s own placement once its photo is relinked to a file of the author’s', () => {
    const showcase = createStarterState('showcase', 'Showcase', true);
    for (const a of SAMPLES) showcase.assets.assets[a.id] = structuredClone(business().assets.assets[a.id]);
    const fixtures = new Set(sampleFixtures(showcase));
    const health = (st: ProjectState) =>
      withoutKeptSamples(validateState(st), new Set(), fixtures).filter((d) => d.code.startsWith('SAMPLE_'));
    expect(health(showcase)).toEqual([]);
    showcase.assets.assets[ID.hero] = { ...showcase.assets.assets[ID.hero], originalName: 'clinic.jpg' } as AssetRecord;
    expect(validateState(showcase).some((d) => d.code === 'SAMPLE_STARTER_ALT')).toBe(true);
    expect(health(showcase).map((d) => d.code)).toContain('SAMPLE_STARTER_ALT');
    expect(health(showcase).every((d) => d.code === 'SAMPLE_STARTER_ALT')).toBe(true);
  });
});

describe('a description that came with a picture (#2288)', () => {
  const HERO = SAMPLES.find((a) => a.id === ID.hero)!;
  it('is its library suggestion, or the sample photo’s own words on that photo or on no picture', () => {
    const s = business();
    s.assets.assets[ID.hero] = { ...s.assets.assets[ID.hero], altSuggestion: HERO.alt } as AssetRecord;
    s.assets.assets.own = { ...s.assets.assets[ID.hero], id: 'own', altSuggestion: 'A sunny reception desk' } as AssetRecord;
    expect(suppliedDescription(s, ID.hero, HERO.alt)).toBe(true);
    expect(suppliedDescription(s, 'own', ' A sunny reception desk ')).toBe(true);
    // A starter made without its photos: no picture, and the sample's words.
    expect(suppliedDescription(s, null, HERO.alt)).toBe(true);
    // The sample photo with no suggestion left for it still came with its own words.
    delete s.assets.assets[ID.hero].altSuggestion;
    expect(suppliedDescription(s, ID.hero, HERO.alt)).toBe(true);
    // Words of the author's, none at all, or one sample's words on another photo, are the author's to check.
    expect(suppliedDescription(s, ID.hero, 'Our waiting room')).toBe(false);
    expect(suppliedDescription(s, ID.hero, '')).toBe(false);
    expect(suppliedDescription(s, ID.kitchen, HERO.alt)).toBe(false);
    // In a project the Business starter did not make, those words kept with no picture (after Remove) are the author's.
    const blank = createStarterState('blank', 'Test Studio', false);
    expect(suppliedDescription(blank, null, HERO.alt)).toBe(false);
  });
});
