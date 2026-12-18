import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isTelephone } from '@shared/richtext';
import type { GraphNode, InstanceNode, LinkValue, ListItem, ProjectState, PropSchema, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { FOUNDATION_OBJECT_TEXT, missingSectionLinks, renderedContent, shippedCode, siteLinks } from '@generator/checks';
import { labelKeyFor } from '@shared/component-props';
import { pageText } from '@generator/search';
import { findTheme } from '@catalogue/index';
import {
  contentFields,
  contentSearch,
  contentTarget,
  entryTarget,
  entryTextAt,
  findContent,
  placedSections,
  planReplace,
  sampleContactMatches,
  sampleScan,
  sectionMatches,
  type ContentMatch
} from '@shared/find-content';
import { entryRoute } from '@shared/collections';
import { ProjectSession } from '../../src/main/project/session';
import { P, item as dslItem, prop } from '@catalogue/dsl';
import { projectDesign, restorePacks } from './fixtures/packs';
import { FIND_THEME, registerFindTheme } from './fixtures/find-content-designs';

const fresh = () => createStarterState('business', 'Test Studio', false);
/**
 * The business starter on a theme whose Contact details and Footer are designs built in the editor, on the release's
 * properties: Find and Replace changes their words, where Foundation's code leaves them to the inspector (the Release
 * gap tests).
 */
const designed = () => createStarterState('business', 'Test Studio', false, FIND_THEME);
beforeAll(registerFindTheme);
afterAll(() => restorePacks());
const pageAt = (s: ProjectState, route: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.route === route)!;
const footerOf = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const instanceOf = (s: ProjectState, componentId: string, pageId: string) =>
  Object.values(s.pages[pageId].nodes).find(
    (n) => n.kind === 'instance' && s.components[n.definitionId]?.componentId === componentId
  ) as InstanceNode;
const item = (inst: InstanceNode, prop: string, label: string) =>
  (inst.props[prop] as ListItem[]).find((x) => Object.values(x).includes(label))!;
const only = (ms: ContentMatch[], label: string) => ms.filter((m) => m.field.label === label);
const apply = (s: ProjectState, ms: ContentMatch[], replacement: string) => {
  const plan = planReplace(s, ms, replacement);
  expect(plan.error).toBeUndefined();
  return { plan, after: applyOperations(s, plan.operations).state };
};

/** A page holding one rich paragraph, for the rich text cases. */
function withParagraph(blocks: RichText) {
  const s = fresh();
  const page = pageAt(s, '/about/');
  const node: GraphNode = { id: 'n_rich_para', kind: 'text', tag: 'p', rich: true, text: blocks };
  page.nodes[node.id] = node;
  page.rootIds.push(node.id);
  return { s, page };
}

describe('finding content', () => {
  it('finds an address in the shared footer and on a page, each labelled by page, section and field', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const ms = findContent(s, 'hello@example.com');
    const rows = ms.map((m) => [m.field.where, m.field.section, m.field.label, m.kind]);
    // A code section's fields come in the order its properties are declared, its action after its contact methods.
    expect(rows).toEqual([
      ['Contact', 'Contact details', 'Contact methods › Email › Value', 'text'],
      ['Contact', 'Contact details', 'Contact methods › Email › Link', 'link'],
      ['Contact', 'Contact details', 'Action link', 'link'],
      ['Footer', 'Footer', 'Contact details › hello@example.com › Text shown', 'text'],
      ['Footer', 'Footer', 'Contact details › hello@example.com › Destination', 'link']
    ]);
    // The footer is one shared field shown on every page that uses it; the page's copy is its own.
    expect(ms.filter((m) => m.field.where === 'Footer').every((m) => m.field.sharedPages === 3)).toBe(true);
    expect(
      ms.filter((m) => m.field.where === 'Contact').every((m) => m.field.sharedPages === undefined && m.field.owner.id === contact.id)
    ).toBe(true);
    expect(ms[0]).toMatchObject({ before: '', match: 'hello@example.com', after: '' });

    // A page without the shared header does not count for it, and still counts for the footer it keeps.
    const about = pageAt(s, '/about/').id;
    s.pages[about].showHeader = false;
    expect(findContent(s, 'hello@example.com').find((m) => m.field.where === 'Footer')?.field.sharedPages).toBe(3);
    expect(findContent(s, 'Test Studio').find((m) => m.field.where === 'Header')?.field.sharedPages).toBe(2);
    s.pages[about].showFooter = false;
    expect(findContent(s, 'hello@example.com').find((m) => m.field.where === 'Footer')?.field.sharedPages).toBe(2);
    // A part no page shows is not searched at all.
    for (const id of s.site.pageOrder) s.pages[id].showHeader = false;
    expect(findContent(s, 'Test Studio').some((m) => m.field.where === 'Header')).toBe(false);
    expect(findContent(s, 'Test Studio').find((m) => m.field.where === 'Footer')?.field.sharedPages).toBe(2);
  });

  it('finds the starter’s contact details shown from a component’s defaults, and keeps settings out', () => {
    const s = designed();
    // The footer shows its component's own contact links when the placement has none of its own.
    delete footerOf(s).props.contact;
    const def = s.components[footerOf(s).definitionId];
    const defaults = (def.properties.contact as { default: ListItem[] }).default;
    const ms = findContent(s, defaults[0].label as string).filter((m) => m.field.where === 'Footer');
    expect(ms.map((m) => m.kind)).toEqual(['text', 'link']);
    expect(ms[0].field.label).toBe(`Contact details › ${defaults[0].label} › Text shown`);
    const { after } = apply(s, ms, 'books@example.org');
    const own = footerOf(after).props.contact as ListItem[];
    expect(own.map((x) => x.id)).toEqual(defaults.map((x) => x.id));
    expect(own[0]).toMatchObject({ label: 'books@example.org', link: { type: 'email', target: 'books@example.org' } });
    // The component's default and the other placements are untouched.
    expect((after.components[def.id].properties.contact as { default: ListItem[] }).default).toEqual(defaults);

    // A contact form's service settings are not words on the page.
    const form = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: pageAt(s, '/contact/').id },
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb', submitLabel: 'Send message' }
      }
    ]).state;
    expect(findContent(form, 'formspree')).toEqual([]);
    expect(findContent(form, 'Send message').map((m) => m.field.label)).toEqual(['Button label']);
    // Left empty, as a form is placed, the button says the site's visitor text, which is no placement's copy (#2325).
    const stock = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: pageAt(s, '/contact/').id }, componentId: 'contact.form' }
    ]).state;
    expect(findContent(stock, 'Send message')).toEqual([]);
  });

  it('lists only the words and destinations visitors see from the shipped code components', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const added = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: contact.id },
        componentId: 'contact.form',
        props: { provider: 'web3forms', accessKey: 'abc-123', formName: 'enquiries' }
      }
    ]);
    const st = added.state;
    const named = (owner: string, nodeId: string) =>
      [
        ...new Set(
          contentFields(st)
            .filter((f) => f.owner.id === owner && f.nodeId === nodeId)
            .map((f) => (f.source?.kind === 'prop' ? [f.source.prop, f.source.field].filter(Boolean).join('.') : '?'))
        )
      ].sort();
    expect(named(contact.id, added.results[0].nodeId as string)).toEqual([
      'errorMessage',
      'eyebrow',
      // Every visible field's hint, under its control (#4133).
      'fields.hint',
      'fields.label',
      'fields.placeholder',
      'heading',
      'lead',
      'privacyNotice',
      'submitLabel',
      'successMessage'
    ]);
    const header = st.site.shell.header.rootIds[0];
    expect(st.components[(st.site.shell.header.nodes[header] as InstanceNode).definitionId].kind).toBe('code');
    expect(named('header', header).every((k) => ['siteName', 'links.label', 'links.link', 'ctaLabel', 'ctaLink'].includes(k))).toBe(true);
    expect(named('header', header)).toContain('links.link');
    // The data table's words around it are site content, never a custom code component's settings (issue #179).
    const table = applyOperations(st, [{ type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'data.table' }]);
    const tableId = table.results[0].nodeId as string;
    const tableFields = contentFields(table.state).filter((f) => f.owner.id === contact.id && f.nodeId === tableId);
    // Its column names and cells are its words too, each by its own IDs (issue #1901).
    expect([...new Set(tableFields.map((f) => (f.source?.kind === 'prop' ? f.source.prop : (f.source?.kind ?? '?'))))].sort()).toEqual([
      'caption',
      'eyebrow',
      'heading',
      'lead',
      'tableCell',
      'tableColumn'
    ]);
    expect(tableFields.filter((f) => f.source?.kind === 'tableColumn').map((f) => f.value)).toEqual(['Day', 'Workshop', 'Start time']);
    expect(tableFields.filter((f) => f.source?.kind === 'tableCell')).toHaveLength(9);
    expect(new Set(tableFields.map((f) => f.key)).size).toBe(tableFields.length);
    expect(tableFields.some((f) => f.custom)).toBe(false);
  });

  describe('a data table’s column names and cells (issue #1901)', () => {
    const withTable = () => {
      const s0 = fresh();
      const contact = pageAt(s0, '/contact/');
      const owner = { kind: 'page' as const, id: contact.id };
      const r = applyOperations(s0, [{ type: 'node.insert', owner, componentId: 'data.table' }]);
      return { s: r.state, owner, nodeId: r.results[0].nodeId as string, contact };
    };
    const tableOf = (s: ProjectState, pageId: string, nodeId: string) =>
      (s.pages[pageId].nodes[nodeId] as InstanceNode).props.table as {
        columns: Array<{ id: string; label: string }>;
        rows: Array<{ id: string; cells: Record<string, unknown> }>;
      };

    it('finds and replaces words in a column name and in cells, each by its own IDs, as one undoable batch', () => {
      const { s, nodeId, contact } = withTable();
      const ms = findContent(s, 'Start').filter((m) => m.field.nodeId === nodeId);
      expect(ms.map((m) => m.field.label)).toEqual(['Table › Column name › Start time']);
      const cells = findContent(s, 'ing').filter((m) => m.field.nodeId === nodeId);
      expect(cells.map((m) => m.field.label)).toEqual([
        'Table › Workshop › Monday, Wheel throwing',
        'Table › Workshop › Wednesday, Hand building',
        'Table › Workshop › Saturday, Glazing'
      ]);
      const { plan, after } = apply(s, [...ms, ...cells.slice(0, 2)], 'X');
      expect(
        plan.operations.map((op) => (op.type === 'instance.editTable' ? [op.action, op.rowId ?? null, op.columnId] : op.type))
      ).toEqual([
        ['renameColumn', null, 'col_time'],
        ['setCell', 'row_1', 'col_workshop'],
        ['setCell', 'row_2', 'col_workshop']
      ]);
      const t = tableOf(after, contact.id, nodeId);
      expect(t.columns[2].label).toBe('X time');
      expect(t.rows.map((r) => r.cells.col_workshop)).toEqual([
        [{ text: 'Wheel throwX' }],
        [{ text: 'Hand buildX' }],
        [{ text: 'Glazing' }]
      ]);
      expect(t.rows[0].cells.col_day).toEqual([{ text: 'Monday' }]);
    });

    it('keeps a cell’s marks and links, never reads the replacement as marks, and refuses removing a link', () => {
      const { s: s0, owner, nodeId, contact } = withTable();
      const s = applyOperations(s0, [
        {
          type: 'instance.editTable',
          owner,
          nodeId,
          prop: 'table',
          action: 'setCell',
          rowId: 'row_1',
          columnId: 'col_workshop',
          value: '**Wheel** throwing, [book now](/about/)'
        }
      ]).state;
      const book = findContent(s, 'book').filter((m) => m.field.nodeId === nodeId && m.kind === 'text');
      expect(book).toHaveLength(1);
      const { after } = apply(s, book, 'Book [VIP]');
      const about = pageAt(s, '/about/').id;
      expect(tableOf(after, contact.id, nodeId).rows[0].cells.col_workshop).toEqual([
        { text: 'Wheel', strong: true },
        { text: ' throwing, ' },
        { text: 'Book [VIP] now', link: { type: 'page', target: about } }
      ]);
      // A cell's link is a destination Find lists too, by the page it goes to.
      expect(findContent(s, '/about/').some((m) => m.field.nodeId === nodeId && m.kind === 'link')).toBe(true);
      // Replacing all of a link's words would remove the link: refused, as in any rich text.
      const whole = findContent(s, 'book now').filter((m) => m.field.nodeId === nodeId && m.kind === 'text');
      expect(planReplace(s, whole, '').error).toContain('would remove a link');
      // A cell emptied by a replacement holds nothing; a column name emptied is refused, as the editor refuses it.
      const glazing = findContent(s, 'Glazing').filter((m) => m.field.nodeId === nodeId);
      expect(tableOf(apply(s, glazing, '').after, contact.id, nodeId).rows[2].cells.col_workshop).toEqual([]);
      expect(
        planReplace(
          s,
          findContent(s, 'Day').filter((m) => m.field.nodeId === nodeId && m.field.source?.kind === 'tableColumn'),
          ''
        ).error
      ).toContain('needs a name');
    });

    it('opens a match on the table field of its section', () => {
      const { s, nodeId, contact } = withTable();
      const [m] = findContent(s, 'Glazing').filter((x) => x.field.nodeId === nodeId);
      expect(contentTarget(s, m.field, contact.id)).toMatchObject({
        pageId: contact.id,
        section: 'content',
        focus: 'table',
        table: { prop: 'table', rowId: 'row_3', columnId: 'col_workshop' }
      });
      const [name] = findContent(s, 'Start time').filter((x) => x.field.nodeId === nodeId);
      expect(contentTarget(s, name.field, contact.id)?.table).toEqual({ prop: 'table', columnId: 'col_time' });
    });

    it('is in the words site search reads, once, in the table’s order', () => {
      const { s, contact } = withTable();
      const text = pageText(s, s.pages[contact.id]);
      expect(text.split('\n').filter((l) => ['Day', 'Workshop', 'Start time', 'Monday', 'Wheel throwing', '10:00'].includes(l))).toEqual([
        'Day',
        'Workshop',
        'Start time',
        'Monday',
        'Wheel throwing',
        '10:00'
      ]);
    });
  });

  it('matches the words in order across spacing, case-insensitively unless asked, and never as a pattern', () => {
    const { s } = withParagraph([{ type: 'p', spans: [{ text: 'Reading group: the reading \u00a0group meets at (7pm).' }] }]);
    expect(findContent(s, 'reading group').map((m) => m.start)).toEqual([0, 19]);
    expect(findContent(s, 'reading group', { limit: 1 })).toHaveLength(1);
    expect(findContent(s, 'reading group', { matchCase: true }).map((m) => [m.start, m.end])).toEqual([[19, 33]]);
    expect(findContent(s, '(7pm)').map((m) => m.match)).toEqual(['(7pm)']);
    expect(findContent(s, '   ')).toEqual([]);
  });

  it('finds a link to a page by its address but leaves changing it to the inspector', () => {
    const s = fresh();
    const ms = findContent(s, '/about/');
    expect(ms.length).toBeGreaterThan(0);
    expect(ms.every((m) => m.kind === 'link' && m.blocked)).toBe(true);
    const plan = planReplace(s, ms, '/team/');
    expect(plan).toMatchObject({ operations: [], skipped: ms.length });

    // With its section, as it reads in an address.
    const footer = footerOf(s);
    const about = (footer.props.links as ListItem[]).find((x) => x.label === 'About')!;
    (about.link as LinkValue).anchor = 'team';
    expect(findContent(s, '/about/#team').map((m) => [m.field.label, !!m.blocked])).toEqual([['Links › About › Destination', true]]);

    // A link to a page that is gone goes nowhere: its words are found, its old target is not.
    const page = pageAt(s, '/about/');
    page.nodes.n_gone = {
      id: 'n_gone',
      kind: 'link',
      label: 'Old offer',
      link: { type: 'page', target: 'pg_gone' },
      appearance: 'link'
    } as GraphNode;
    page.rootIds.push('n_gone');
    expect(findContent(s, 'pg_gone')).toEqual([]);
    expect(findContent(s, 'Old offer').map((m) => m.field.label)).toEqual(['Button label']);
  });

  it('lists the sections already placed, so a search reaches the existing one', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const found = placedSections(s).filter((x) => sectionMatches(x, 'contact details'));
    expect(found.map((x) => [x.label, x.pageId])).toEqual([['Contact details on Contact', contact.id]]);
    expect(found[0].ref).toEqual({
      owner: { kind: 'page', id: contact.id },
      instancePath: [],
      nodeId: instanceOf(s, 'contact.details', contact.id).id
    });
    expect(placedSections(s).find((x) => sectionMatches(x, 'footer'))?.pageId).toBeNull();
  });

  // Another theme's form shows another way to reach the business while it cannot send (issue #6408).
  it('finds and replaces the other contact route a form shows while it cannot send', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const owner = { kind: 'page' as const, id: contact.id };
    const added = applyOperations(s, [{ type: 'node.insert', owner, componentId: 'contact.form' }]);
    const st = added.state;
    const formId = added.results[0].nodeId as string;
    const form = st.pages[contact.id].nodes[formId] as InstanceNode;
    Object.assign(st.components[form.definitionId].properties, {
      fallbackLabel: { type: 'string', label: 'Other way to reach you', default: '' },
      fallbackLink: { type: 'link', label: 'Other way to reach you: link', default: { type: 'none', target: '' } }
    } satisfies Record<string, PropSchema>);
    const set = (from: ProjectState, label: string, link: LinkValue) =>
      applyOperations(from, [
        { type: 'instance.setProp', owner, nodeId: formId, prop: 'fallbackLabel', value: label },
        { type: 'instance.setProp', owner, nodeId: formId, prop: 'fallbackLink', value: link }
      ]).state;
    const placed = set(st, 'Call (555) 010-0142', { type: 'tel', target: '+15550100142' });

    const words = findContent(placed, '(555) 010-0142');
    const link = findContent(placed, '+15550100142');
    expect([...words, ...link].map((m) => [m.field.label, m.kind, !!m.blocked])).toEqual([
      ['Other way to reach you', 'text', false],
      ['Other way to reach you: link', 'link', false]
    ]);
    // The site's search never quotes it: the page shows it only while the form cannot send.
    expect(pageText(placed, placed.pages[contact.id])).not.toContain('(555) 010-0142');
    expect(contentTarget(placed, words[0].field, contact.id)).toMatchObject({ section: 'content', focus: 'fallbackLabel' });
    expect(contentTarget(placed, link[0].field, contact.id)).toMatchObject({ section: 'content', focus: 'fallbackLink' });

    const renamed = apply(placed, words, '(555) 020-0199').after;
    const after = apply(renamed, findContent(renamed, '+15550100142'), '+15550200199').after;
    expect((after.pages[contact.id].nodes[formId] as InstanceNode).props).toMatchObject({
      fallbackLabel: 'Call (555) 020-0199',
      fallbackLink: { type: 'tel', target: '+15550200199' }
    });

    // The form shows neither without both words and somewhere to go.
    for (const none of [
      set(placed, ' ', { type: 'tel', target: '+15550100142' }),
      set(placed, 'Call (555) 010-0142', { type: 'none', target: '' })
    ]) {
      expect(findContent(none, '(555) 010-0142')).toEqual([]);
      expect(findContent(none, '+15550100142')).toEqual([]);
    }
  });

  it('does not list a styled button the site leaves out for having no destination', () => {
    const s = designed();
    const contact = pageAt(s, '/contact/');
    const details = instanceOf(s, 'contact.details', contact.id);
    const next = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'actionLink',
        value: { type: 'none', target: '' }
      }
    ]).state;
    const shown = renderedContent(next, next.pages[contact.id]).filter(
      (c) => c.source?.kind === 'prop' && ['actionLabel', 'actionLink'].includes(c.source.prop)
    );
    expect(shown).toEqual([]);
  });

  // Release gap: SiteOrigin Studio reads inside only the header, table, video and form code sections (shippedCode in src/generator/checks.ts), so the rest of the release's text counts as custom code.
  it.fails('does not list the release’s styled button the site leaves out for having no destination', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const details = instanceOf(s, 'contact.details', contact.id);
    const next = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'actionLink',
        value: { type: 'none', target: '' }
      }
    ]).state;
    const shown = renderedContent(next, next.pages[contact.id]).filter(
      (c) => c.source?.kind === 'prop' && ['actionLabel', 'actionLink'].includes(c.source.prop)
    );
    expect(shown).toEqual([]);
  });
});

describe('replacing content', () => {
  it('replaces the words and destinations of the release’s Contact details and Footer', () => {
    const s = fresh();
    const ms = findContent(s, 'hello@example.com');
    expect(ms.map((m) => m.field.section)).toEqual(['Contact details', 'Contact details', 'Contact details', 'Footer', 'Footer']);
    expect(ms.filter((m) => m.blocked)).toEqual([]);
  });

  it('changes a contact method’s text without moving its link, unless the link’s own match is chosen', () => {
    const s = designed();
    const contact = pageAt(s, '/contact/');
    const ms = findContent(s, 'hello@example.com');
    const text = only(ms, 'Contact methods › Email › Value');
    const link = only(ms, 'Contact methods › Email › Link');

    const textOnly = apply(s, text, 'books@example.org');
    const email = item(instanceOf(textOnly.after, 'contact.details', contact.id), 'items', 'Email');
    expect(email).toMatchObject({ value: 'books@example.org', link: { type: 'email', target: 'hello@example.com' } });
    expect(textOnly.plan.changes.map((c) => [c.kind, c.before, c.after, !!c.knockOn])).toEqual([
      ['text', 'hello@example.com', 'books@example.org', false]
    ]);

    const both = apply(s, [...text, ...link], 'books@example.org');
    expect(item(instanceOf(both.after, 'contact.details', contact.id), 'items', 'Email')).toMatchObject({
      value: 'books@example.org',
      link: { type: 'email', target: 'books@example.org' }
    });
    expect(both.plan.operations).toHaveLength(1);
    expect(both.plan.changes.map((c) => [c.kind, c.before, c.after])).toEqual([
      ['text', 'hello@example.com', 'books@example.org'],
      ['link', 'Email hello@example.com', 'Email books@example.org']
    ]);
  });

  it('keeps a custom label when only the destination changes, and keeps the link’s other settings', () => {
    const s = designed();
    const contact = pageAt(s, '/contact/');
    const details = instanceOf(s, 'contact.details', contact.id);
    const start = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'actionLabel',
        value: 'Ask the studio'
      },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'actionLink',
        value: { type: 'email', target: 'hello@example.com?subject=Reading%20group', newTab: true }
      }
    ]).state;
    const { plan, after } = apply(start, only(findContent(start, 'hello@example.com'), 'Action link'), 'books@example.org');
    const placed = instanceOf(after, 'contact.details', contact.id);
    expect(placed.props.actionLabel).toBe('Ask the studio');
    expect(placed.props.actionLink).toEqual({ type: 'email', target: 'books@example.org?subject=Reading%20group', newTab: true });
    expect(plan.changes.map((c) => [c.field.label, c.kind, c.before, c.after])).toEqual([
      ['Action link', 'link', 'Email hello@example.com?subject=Reading%20group', 'Email books@example.org?subject=Reading%20group']
    ]);
  });

  it('finds words without their accents unless Match case is on, and replaces exactly the words as written (#2296)', () => {
    // An emoji before the matches, and "Café" typed once with a combining accent and once precomposed.
    const text = '🌿 Cafe\u0301 / Café in Zürich!';
    const { s, page } = withParagraph([{ type: 'p', spans: [{ text }] }]);
    const here = (ms: ContentMatch[]) => ms.filter((m) => m.field.nodeId === 'n_rich_para');
    const find = (q: string, opts?: Parameters<typeof findContent>[2]) => here(findContent(s, q, opts));
    const cafes = find('cafe');
    expect(cafes.map((m) => [m.start, m.end, m.match])).toEqual([
      [3, 8, 'Cafe\u0301'],
      [11, 15, 'Café']
    ]);
    expect(find('zurich').map((m) => m.match)).toEqual(['Zürich']);
    expect(find('ZÜRICH').map((m) => m.match)).toEqual(['Zürich']);
    expect(find('cafe in zurich').map((m) => m.match)).toEqual(['Café in Zürich']);
    expect(find('zurich', { wholeWord: true }).map((m) => m.match)).toEqual(['Zürich']);
    // Match case keeps the characters exact: accents and capitals both count.
    expect(find('zurich', { matchCase: true })).toEqual([]);
    expect(find('zürich', { matchCase: true })).toEqual([]);
    expect(find('Zürich', { matchCase: true }).map((m) => m.match)).toEqual(['Zürich']);
    // A search of accents alone searches for nothing.
    expect(find('\u0301')).toEqual([]);
    // Replacing the first takes its accent along and leaves the other spelling alone.
    const { after } = apply(s, [cafes[0]], 'Bistro');
    expect(after.pages[page.id].nodes.n_rich_para).toMatchObject({
      text: [{ type: 'p', spans: [{ text: '🌿 Bistro / Café in Zürich!' }] }]
    });
  });

  it('never matches inside what one character folds to, and goes on to the next match (#2296)', () => {
    // 각 decomposes into three jamo: a search for its vowel alone is not a match of the syllable.
    const all = (q: string, t: string) => [...contentSearch(q)!(t)];
    expect(all('\u1161', '각 \u1161')).toEqual([[2, 3]]);
    expect(all('각', 'x각x')).toEqual([[1, 2]]);
    // A match turned down inside a syllable never hides one that overlaps it, nor stalls before an emoji.
    expect(all('\u11a8\u11a8', '각\u11a8\u11a8')).toEqual([[1, 3]]);
    expect(all('🌿\u1100', '🌿각 🌿\u1100')).toEqual([[4, 7]]);
  });

  it('keeps the marks that make another letter or symbol, so replacing never takes a different word (#2296)', () => {
    const all = (q: string, t: string, wholeWord = false) => [...contentSearch(q, { wholeWord })!(t)];
    // A Devanagari vowel sign, kana voicing and an emoji keycap are part of what is written, not accents.
    expect(all('कल', 'काल', true)).toEqual([]);
    expect(all('か', 'が')).toEqual([]);
    expect(all('1', '1\ufe0f\u20e3', true)).toEqual([]);
    expect(all('काल', 'काल')).toEqual([[0, 3]]);
    // Nor ends just before such a mark, which a replace would leave behind.
    expect(all('1', '1\ufe0f\u20e3')).toEqual([]);
    expect(all('か', 'か\u3099')).toEqual([]);
    expect([...contentSearch('か', { matchCase: true })!('か\u3099 か')]).toEqual([[3, 4]]);
    // Found one at a time: a capped search stops at its cap, however long the text.
    const { s } = withParagraph([{ type: 'p', spans: [{ text: 'a'.repeat(5000) }] }]);
    expect(findContent(s, 'a', { limit: 1 })).toHaveLength(1);
  });

  it('replaces only the chosen occurrence of two in one field, literally', () => {
    const { s, page } = withParagraph([{ type: 'p', spans: [{ text: 'Reading group: the reading group meets.' }] }]);
    const ms = findContent(s, 'reading group');
    const { after } = apply(s, [ms[1]], '$& club');
    expect(after.pages[page.id].nodes.n_rich_para).toMatchObject({
      text: [{ type: 'p', spans: [{ text: 'Reading group: the $& club meets.' }] }]
    });
  });

  it('replaces rich text across bold and italic, refuses across a link’s edge, and changes an inline link’s destination without its words', () => {
    const link: LinkValue = { type: 'email', target: 'books@example.org' };
    const { s, page } = withParagraph([
      {
        type: 'p',
        spans: [
          { text: 'Join the ' },
          { text: 'Reading', strong: true },
          { text: ' ' },
          { text: 'group', link },
          { text: ' or ' },
          { text: 'write to us', link: { type: 'url', target: 'https://example.org/books' } },
          { text: '.' }
        ]
      },
      { type: 'ul', items: [[{ text: 'Reading ' }, { text: 'nights', em: true }, { text: ' on Tuesday' }]] }
    ]);
    // "Reading group" is partly a link: found, but not replaceable here.
    const across = findContent(s, 'Reading group');
    expect(across).toHaveLength(1);
    expect(across[0].blocked).toMatch(/link/);
    expect(planReplace(s, across, 'Book club')).toMatchObject({ operations: [], skipped: 1 });

    // Across formatting is fine: the new words take the formatting where the match starts.
    const nights = findContent(s, 'Reading nights');
    expect(nights.map((m) => m.part)).toEqual(['b1.0']);
    const changed = apply(s, nights, 'Book evenings').after.pages[page.id].nodes.n_rich_para as { text: RichText };
    expect(changed.text[1]).toEqual({ type: 'ul', items: [[{ text: 'Book evenings on Tuesday' }]] });
    expect(changed.text[0]).toEqual((s.pages[page.id].nodes.n_rich_para as { text: RichText }).text[0]);

    // A destination inside the text changes alone: the linked words stay.
    const dest = findContent(s, 'books@example.org');
    expect(dest.map((m) => [m.kind, m.blocked])).toEqual([['link', undefined]]);
    const moved = apply(s, dest, 'events@example.org');
    const spans = (
      (moved.after.pages[page.id].nodes.n_rich_para as { text: RichText }).text[0] as { spans: Array<{ text: string; link?: LinkValue }> }
    ).spans;
    expect(spans.find((x) => x.text === 'group')?.link).toEqual({ type: 'email', target: 'events@example.org' });
    expect(spans.find((x) => x.text === 'write to us')?.link).toEqual({ type: 'url', target: 'https://example.org/books' });
    expect(moved.plan.changes.map((c) => [c.kind, c.before, c.after])).toEqual([
      ['link', 'Email books@example.org', 'Email events@example.org']
    ]);

    // Words and a destination in the same text change together in one edit.
    const words = findContent(s, 'Join the');
    const together = apply(s, [...words, ...dest], 'events@example.org');
    expect(together.plan.operations).toHaveLength(1);
    expect(together.plan.changes.map((c) => c.kind).sort()).toEqual(['link', 'text']);

    // Emptying a link's words would remove the link: refused, with the reason.
    expect(planReplace(s, findContent(s, 'write to us'), '').error).toMatch(/would remove a link/);
  });

  it('reports what the project would refuse before anything is changed', () => {
    const s = designed();
    const plan = planReplace(s, only(findContent(s, 'hello@example.com'), 'Action link'), 'not an address');
    expect(plan.operations).toEqual([]);
    expect(plan.error).toMatch(/not a valid email address/);
  });

  it('lists a change the edit makes along with the chosen matches', () => {
    const s = designed();
    // Emptying the action's label leaves out its button, and the destination with it.
    const ms = findContent(s, 'Email us').filter((m) => m.field.label === 'Action label');
    const plan = planReplace(s, ms, '');
    expect(plan.error).toBeUndefined();
    expect(plan.changes.map((c) => [c.field.label, c.kind, c.before, c.after, !!c.knockOn])).toEqual([
      ['Action label', 'text', 'Email us', 'Not shown', false],
      ['Action link', 'link', 'Email hello@example.com', 'No link', true]
    ]);
  });

  it('renames a contact form field without moving its submission key, and reviews only the label', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const added = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'contact.form' }]);
    const form = added.state;
    const formId = added.results[0].nodeId as string;
    const before = (form.pages[contact.id].nodes[formId] as InstanceNode).props.fields as ListItem[];
    const ms = findContent(form, 'Phone').filter((m) => m.field.where === 'Contact' && m.field.label.startsWith('Fields'));
    expect(ms.map((m) => m.field.label)).toEqual(['Fields › Phone › Label']);
    const { plan, after } = apply(form, ms, 'Telephone');
    expect(plan.changes.map((c) => [c.kind, c.before, c.after, !!c.knockOn])).toEqual([['text', 'Phone', 'Telephone', false]]);
    const fields = (after.pages[contact.id].nodes[formId] as InstanceNode).props.fields as ListItem[];
    expect(fields.map((f) => f.name)).toEqual(before.map((f) => f.name));
    expect(fields.map((f) => f.label)).toContain('Telephone');
  });
});

describe('what replacing keeps safe', () => {
  it('refuses to empty one link even when another run of the same text keeps a different link', () => {
    const one: LinkValue = { type: 'url', target: 'https://example.org/one' };
    const { s } = withParagraph([
      {
        type: 'p',
        spans: [
          { text: 'A', link: one },
          { text: 'X', strong: true, link: one },
          { text: 'B', link: one },
          { text: ' and ' },
          { text: 'X', link: { type: 'url', target: 'https://example.org/two' } }
        ]
      }
    ]);
    const ms = findContent(s, 'X', { matchCase: true }).filter((m) => m.kind === 'text');
    expect(ms).toHaveLength(2);
    expect(planReplace(s, ms, '').error).toMatch(/would remove a link/);
    // Emptying only the X inside the first link leaves it its other words.
    expect(planReplace(s, [ms[0]], '').error).toBeUndefined();
  });

  it('keeps the formatting of words that already read as the replacement, and keeps a non-breaking space as a change', () => {
    const { s, page } = withParagraph([{ type: 'p', spans: [{ text: 'Bo', strong: true }, { text: 'ok club and book night, 10 kg' }] }]);
    const books = findContent(s, 'Book').filter((m) => m.field.nodeId === 'n_rich_para');
    expect(books.map((m) => m.match)).toEqual(['Book', 'book']);
    const { after, plan } = apply(s, books, 'Book');
    expect((after.pages[page.id].nodes.n_rich_para as { text: RichText }).text).toEqual([
      { type: 'p', spans: [{ text: 'Bo', strong: true }, { text: 'ok club and Book night, 10 kg' }] }
    ]);
    expect(plan.changes).toHaveLength(1);
    // A replacement that starts in bold stays bold.
    const bold = apply(s, findContent(s, 'Book club'), 'Reading circle').after.pages[page.id].nodes.n_rich_para as { text: RichText };
    expect((bold.text[0] as { spans: unknown[] }).spans[0]).toEqual({ text: 'Reading circle', strong: true });
    // Only a non-breaking space differs, and that is a change the page shows.
    const nbsp = planReplace(s, findContent(s, '10 kg'), '10\u00a0kg');
    expect(nbsp.operations).toHaveLength(1);
    expect(nbsp.changes.map((c) => c.after)).toEqual(['Book club and book night, 10\u00a0kg']);
  });

  it('shows a line break a match runs across, so replacing it is a change that shows', () => {
    const { s, page } = withParagraph([{ type: 'p', spans: [{ text: 'Harbour Lane\n12 Quay Street' }] }]);
    const found = findContent(s, 'Lane 12').filter((m) => m.field.nodeId === 'n_rich_para');
    expect(found.map((m) => m.match)).toEqual(['Lane ↵ 12']);
    expect(
      findContent(s, 'Lane')
        .filter((m) => m.field.nodeId === 'n_rich_para')
        .map((m) => m.after)
    ).toEqual([' ↵ 12 Quay Street']);
    const { after, plan } = apply(s, found, 'Lane 12');
    expect((after.pages[page.id].nodes.n_rich_para as { text: RichText }).text).toEqual([
      { type: 'p', spans: [{ text: 'Harbour Lane 12 Quay Street' }] }
    ]);
    expect(plan.changes.map((c) => [c.before, c.after])).toEqual([['Harbour Lane ↵ 12 Quay Street', 'Harbour Lane 12 Quay Street']]);
  });

  it('refuses to remove a link whose destination the same edit makes equal to its neighbour’s', () => {
    const { s } = withParagraph([
      {
        type: 'p',
        spans: [
          { text: 'Offers', link: { type: 'url', target: 'https://example.org/salecopy' } },
          { text: 'copy', link: { type: 'url', target: 'https://example.org/sale' } }
        ]
      }
    ]);
    const ms = findContent(s, 'copy').filter((m) => m.field.nodeId === 'n_rich_para');
    expect(ms.map((m) => m.kind).sort()).toEqual(['link', 'text']);
    expect(planReplace(s, ms, '').error).toMatch(/would remove a link/);
  });

  it('reviews words and destinations exactly as they will be stored', () => {
    const { s, page } = withParagraph([{ type: 'p', spans: [{ text: 'Jump', link: { type: 'anchor', target: 'foo' } }] }]);
    page.nodes.n_plain = { id: 'n_plain', kind: 'text', tag: 'p', text: 'Full price' } as GraphNode;
    page.rootIds.push('n_plain');
    // A leading non-breaking space is a change the page shows.
    const plain = planReplace(s, findContent(s, 'Full price'), '\u00a0Full price');
    expect(plain.changes.map((c) => [c.before, c.after])).toEqual([['Full price', '\u00a0Full price']]);
    // Spaces the page collapses are still stored: the review says the spacing changed.
    const spaced = planReplace(s, findContent(s, 'Full price'), 'Full price ');
    expect(spaced.operations).toHaveLength(1);
    expect(spaced.changes.map((c) => [c.before, c.after])).toEqual([['Full price', 'Full price (spacing changed)']]);
    // A section link's # is not part of what is stored.
    const anchor = planReplace(
      s,
      findContent(s, 'foo').filter((m) => m.kind === 'link'),
      '#bar'
    );
    expect(anchor.changes.map((c) => [c.kind, c.before, c.after])).toEqual([['link', '#foo on the same page', '#bar on the same page']]);
  });

  it('reviews a destination whose button the edit removes as no link at all', () => {
    const s = designed();
    const contact = pageAt(s, '/contact/');
    const details = instanceOf(s, 'contact.details', contact.id);
    const start = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: contact.id }, nodeId: details.id, prop: 'actionLabel', value: 'sale' },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'actionLink',
        value: { type: 'url', target: 'https://example.org/sale' }
      }
    ]).state;
    const plan = planReplace(start, findContent(start, 'sale'), '');
    expect(plan.error).toBeUndefined();
    expect(plan.changes.map((c) => [c.kind, c.before, c.after])).toEqual([
      ['text', 'sale', 'Not shown'],
      ['link', 'https://example.org/sale', 'No link']
    ]);
  });

  it('leaves a copied contact form and a custom code component to the inspector', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const owner = { kind: 'page' as const, id: contact.id };
    const added = applyOperations(s, [
      {
        type: 'node.insert',
        owner,
        componentId: 'contact.form',
        props: { provider: 'netlify', formName: 'enquiries', submitLabel: 'Send message' }
      }
    ]);
    const formId = added.results[0].nodeId as string;
    const unique = applyOperations(added.state, [{ type: 'component.makeUnique', owner, nodeId: formId, name: 'Booking form' }]).state;
    expect(unique.components[(unique.pages[contact.id].nodes[formId] as InstanceNode).definitionId].owner).toBe('project');
    // The project keeps submission keys only for the theme's own form, so nothing in a copy changes from here.
    expect(findContent(added.state, 'enquiries')).toEqual([]);
    expect(findContent(unique, 'enquiries').map((m) => [m.field.label, !!m.blocked])).toEqual([['Form name', true]]);
    const send = findContent(unique, 'Send message');
    expect(send.map((m) => [m.field.label, !!m.blocked])).toEqual([['Button label', true]]);
    expect(planReplace(unique, send, 'Book')).toMatchObject({ operations: [], skipped: 1 });

    const custom = applyOperations(unique, [
      {
        type: 'component.createCode',
        name: 'Booking widget',
        source: '<script>let { apiUrl = "" } = $props();</script><p>Book</p>',
        properties: { apiUrl: { type: 'string', label: 'API address', default: 'https://booking.example.org/api' } }
      }
    ]);
    const defId = custom.results[0].definitionId as string;
    const placed = applyOperations(custom.state, [{ type: 'node.insert', owner, definitionId: defId }]);
    const m = findContent(placed.state, 'booking.example.org');
    expect(m.map((x) => [x.field.label, x.blocked])).toEqual([['API address', expect.stringMatching(/custom code component/)]]);
    expect(planReplace(placed.state, m, 'other.example.org')).toMatchObject({ operations: [], skipped: 1 });
    expect(contentTarget(placed.state, m[0].field, contact.id)).toMatchObject({ section: 'content', focus: 'apiUrl' });
  });

  it('never changes a field a design hands to a contact form as a setting or as its fields', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const added = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'contact.form' }]);
    const st = added.state;
    const formDef = st.components[(st.pages[contact.id].nodes[added.results[0].nodeId as string] as InstanceNode).definitionId];
    // A section of the project's own that shows an address as text and hands the same address to its form as the
    // endpoint, and its own list to the form as the form's fields.
    st.components.proj_wrap = {
      schemaVersion: formDef.schemaVersion,
      id: 'proj_wrap',
      componentId: 'project.wrap',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Booking section',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        address: { type: 'string', label: 'Address', default: 'https://forms.example.org/f/abc' },
        fields: structuredClone(formDef.properties.fields)
      },
      parts: {},
      tree: {
        rootIds: ['w_root'],
        nodes: {
          w_root: { id: 'w_root', kind: 'element', tag: 'section', children: ['w_text', 'w_form'] },
          w_text: { id: 'w_text', kind: 'text', tag: 'p', text: { $prop: 'address' } },
          w_form: {
            id: 'w_form',
            kind: 'instance',
            definitionId: formDef.id,
            props: { provider: 'endpoint', endpoint: { $prop: 'address' }, fields: { $prop: 'fields' } }
          }
        }
      }
    };
    st.pages[contact.id].nodes.n_wrap = { id: 'n_wrap', kind: 'instance', definitionId: 'proj_wrap', props: {} };
    st.pages[contact.id].rootIds.push('n_wrap');
    const address = findContent(st, 'forms.example.org');
    expect(address.map((m) => [m.field.nodeId, m.field.label, !!m.blocked])).toEqual([['n_wrap', 'Address', true]]);
    const phone = findContent(st, 'Phone').filter((m) => m.field.nodeId === 'n_wrap');
    expect(phone.map((m) => [m.field.label, !!m.blocked])).toEqual([['Fields › Phone › Label', true]]);
  });

  it('keeps the header’s rules for a header made unique twice', () => {
    const s = fresh();
    const header = { kind: 'shell' as const, id: 'header' };
    const nodeId = s.site.shell.header.rootIds[0];
    const once = applyOperations(s, [{ type: 'component.makeUnique', owner: header, nodeId, name: 'Shop header' }]).state;
    const twice = applyOperations(once, [{ type: 'component.makeUnique', owner: header, nodeId, name: 'Sale header' }]).state;
    expect(twice.components[(twice.site.shell.header.nodes[nodeId] as InstanceNode).definitionId].provenance?.forkedFrom).toMatch(/^proj/);
    expect(
      findContent(twice, 'Test Studio')
        .filter((m) => m.field.where === 'Header')
        .map((m) => [m.field.label, !!m.blocked])
    ).toEqual([['Site name', false]]);
  });

  it('lists the header’s name and action only while visitors see them', () => {
    const s = fresh();
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    s.assets.assets.logo1 = {
      id: 'logo1',
      name: 'Logo',
      file: 'static/assets/logo1.png',
      mime: 'image/png',
      bytes: 10,
      hash: 'x',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    };
    Object.assign(header.props, {
      logo: { assetId: 'logo1', alt: 'Test Studio' },
      showSiteName: false,
      ctaLabel: 'Book now',
      ctaLink: { type: 'none', target: '' }
    });
    expect(findContent(s, 'Book now')).toEqual([]);
    // The logo shown alone names the site by its alt text (#4140); beside the name it is decorative, and not listed.
    expect(
      findContent(s, 'Test Studio')
        .filter((m) => m.field.where === 'Header')
        .map((m) => m.field.label)
    ).toEqual(['Logo › Alt text']);
    header.props.ctaLink = { type: 'email', target: 'books@example.org' };
    header.props.showSiteName = true;
    expect(findContent(s, 'Book now').map((m) => m.field.label)).toEqual(['Action label']);
    expect(findContent(s, 'books@example.org').map((m) => m.field.label)).toEqual(['Action link']);
    expect(
      findContent(s, 'Test Studio')
        .filter((m) => m.field.where === 'Header')
        .map((m) => m.field.label)
    ).toEqual(['Site name']);
    // The header shows its action for any label at all, even a space: its destination is still there to find.
    header.props.ctaLabel = ' ';
    expect(findContent(s, 'books@example.org').map((m) => m.field.label)).toEqual(['Action link']);
  });

  it('lists the header’s notice and its link only while visitors see them, and rewords it once for every page', () => {
    const s = fresh();
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const contact = pageAt(s, '/contact/');
    // A link label without the notice's words shows nothing: clearing the words removed the notice.
    const map = 'https://maps.example.com/harbour-lane';
    Object.assign(header.props, { notice: '   ', noticeLabel: 'Directions', noticeLink: { type: 'url', target: map } });
    expect(findContent(s, 'Directions')).toEqual([]);
    expect(findContent(s, map)).toEqual([]);
    header.props.notice = 'Studio closed on Friday for repairs';
    expect(findContent(s, 'repairs').map((m) => [m.field.label, m.field.where])).toEqual([['Notice text', 'Header']]);
    expect(only(findContent(s, 'Directions'), 'Notice link label')).toHaveLength(1);
    expect(findContent(s, map).map((m) => m.field.label)).toEqual(['Notice link']);
    // A label of spaces shows no link, so neither its words nor its destination are listed.
    header.props.noticeLabel = '  ';
    expect(findContent(s, map)).toEqual([]);
    header.props.noticeLabel = 'Directions';
    // A link that goes nowhere is not shown, so its label is not either.
    header.props.noticeLink = { type: 'none', target: '' };
    expect(findContent(s, 'Directions')).toEqual([]);
    header.props.noticeLink = { type: 'page', target: contact.id };
    // One replacement in the shared header rewords the notice everywhere it shows.
    const { after } = apply(s, findContent(s, 'repairs'), 'a private event');
    expect((after.site.shell.header.nodes[header.id] as InstanceNode).props.notice).toBe('Studio closed on Friday for a private event');
  });

  it('checks the notice’s link only while the notice shows it', () => {
    const s = fresh();
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const contact = pageAt(s, '/contact/');
    Object.assign(header.props, {
      notice: 'Studio closed on Friday',
      noticeLabel: 'Directions',
      noticeLink: { type: 'page', target: contact.id, anchor: 'no-such-section' }
    });
    expect(missingSectionLinks(s).map((i) => [i.owner.id, i.label])).toEqual([['header', 'Directions']]);
    // A header made unique keeps the header's code, so the same rules hold for its copy.
    const owner = { kind: 'shell' as const, id: 'header' };
    const forked = applyOperations(s, [{ type: 'component.makeUnique', owner, nodeId: header.id, name: 'Sale header' }]).state;
    expect(forked.components[(forked.site.shell.header.nodes[header.id] as InstanceNode).definitionId].owner).not.toBe('theme');
    expect(missingSectionLinks(forked).map((i) => [i.owner.id, i.label])).toEqual([['header', 'Directions']]);
    for (const base of [s, forked])
      for (const props of [{ notice: '' }, { notice: '  ' }, { noticeLabel: ' ' }]) {
        const hidden = structuredClone(base);
        Object.assign((hidden.site.shell.header.nodes[header.id] as InstanceNode).props, props);
        expect(missingSectionLinks(hidden), JSON.stringify(props)).toEqual([]);
      }
  });

  it('keeps a form field’s submission key when its label changes and it has no name of its own', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const added = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'contact.form' }]);
    const formId = added.results[0].nodeId as string;
    const form = added.state.pages[contact.id].nodes[formId] as InstanceNode;
    const phone = (form.props.fields as ListItem[]).find((f) => f.label === 'Phone')!;
    phone.name = '';
    const { after } = apply(
      added.state,
      findContent(added.state, 'Phone').filter((m) => m.field.label === 'Fields › Phone › Label'),
      'Telephone'
    );
    const fields = (after.pages[contact.id].nodes[formId] as InstanceNode).props.fields as ListItem[];
    expect(fields.find((f) => f.id === phone.id)).toMatchObject({ label: 'Telephone', name: 'phone' });
  });
});

describe('opening a match', () => {
  it('opens a shared footer item on a page that shows the footer, at its placement with the item revealed', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    s.pages[about.id].showFooter = false;
    const m = findContent(s, 'hello@example.com').find((x) => x.field.where === 'Footer' && x.kind === 'text')!;
    const footer = footerOf(s);
    const target = contentTarget(s, m.field, about.id)!;
    expect(target.pageId).toBe(s.site.homePageId);
    // Foundation's footer is code: the placement is selected, and the item's field opened in its list.
    expect(target.selection).toEqual({ owner: { kind: 'shell', id: 'footer' }, instancePath: [], nodeId: footer.id });
    expect(target.reveal).toEqual({
      prop: 'contact',
      itemId: m.field.source?.kind === 'prop' ? m.field.source.itemId : '',
      field: 'label'
    });
    expect(contentTarget(s, m.field, pageAt(s, '/contact/').id)!.pageId).toBe(pageAt(s, '/contact/').id);
    // A page that hides only the header still shows the footer, so its items open there.
    s.pages[about.id].showFooter = true;
    s.pages[about.id].showHeader = false;
    expect(contentTarget(s, m.field, about.id)!.pageId).toBe(about.id);
  });

  it('opens a managed design’s list item at the item’s part, and a part it declares as that part', () => {
    const s = fresh();
    const about = pageAt(s, '/about/');
    const design = projectDesign(s, {
      componentId: 'project.contact-strip',
      name: 'Contact strip',
      properties: {
        siteName: P.str('Site name', 'Strip Studio'),
        contact: P.list('Contact links', 'Contact link', { label: P.str('Label', ''), link: P.link('Destination') }, [
          { label: 'strip@example.com', link: { type: 'email', target: 'strip@example.com' } }
        ])
      },
      parts: { brand: { nodeId: 'name', label: 'Site name', styleControls: ['textStyle'] } },
      build: (b) =>
        b.el('root', 'footer', {}, [
          b.text('name', 'p', prop('siteName')),
          b.el('list', 'ul', {}, [
            b.repeat('each', 'contact', [b.el('entry', 'li', {}, [b.link('contact-link', dslItem('link'), dslItem('label'), 'plain')])])
          ])
        ])
    });
    const placed = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: about.id }, definitionId: design.id }]);
    const st = placed.state;
    const nodeId = placed.results[0].nodeId as string;
    const m = findContent(st, 'strip@example.com').find((x) => x.kind === 'text')!;
    expect(contentTarget(st, m.field, null)!.selection).toMatchObject({
      owner: { kind: 'page', id: about.id },
      instancePath: [nodeId],
      nodeId: m.field.defNodeId,
      itemPath: [m.field.source?.kind === 'prop' ? m.field.source.itemId : '']
    });
    // A part the component declares is selected as that part, with the field it shows focused.
    const name = findContent(st, 'Strip Studio').find((x) => x.field.label === 'Site name')!;
    const at = contentTarget(st, name.field, null)!;
    expect(at.selection.partId).toBeTruthy();
    expect(at).toMatchObject({ section: 'part-content', focus: 'siteName' });
  });

  it('opens a code component’s field by selecting the placement and naming the field to open', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    const added = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'contact.form', props: { submitLabel: 'Send message' } }
    ]);
    const m = findContent(added.state, 'Send message')[0];
    const formId = added.results[0].nodeId as string;
    expect(contentTarget(added.state, m.field, null)).toEqual({
      pageId: contact.id,
      selection: { owner: { kind: 'page', id: contact.id }, instancePath: [], nodeId: formId },
      section: 'content',
      focus: 'submitLabel'
    });
    // A list item's field is opened in its list: the property, the item and the field.
    const phone = findContent(added.state, 'Phone').find((x) => x.field.label === 'Fields › Phone › Label')!;
    const item = phone.field.source?.kind === 'prop' ? phone.field.source.itemId : undefined;
    expect(item).toBeTruthy();
    expect(contentTarget(added.state, phone.field, null)?.reveal).toEqual({ prop: 'fields', itemId: item, field: 'label' });
  });

  it('keeps each field’s key across an edit, so a review compares like with like', () => {
    const s = fresh();
    const keys = contentFields(s).map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    const { after } = apply(s, findContent(s, 'Test Studio'), 'Bookshop');
    expect(contentFields(after).map((f) => f.key)).toEqual(keys);
  });
});

describe('the release’s own sections (#1341)', () => {
  const home = (s: ProjectState) => s.pages[s.site.homePageId];
  const SECTIONS = [
    'Split hero',
    'Logo strip',
    'Services grid',
    'Content with image',
    'Statistics',
    'Gallery',
    'Testimonials',
    'Call to action',
    'Team',
    'FAQ'
  ];
  /** A section of the release placed at the end of Home, and its placement as placed. */
  const insert = (s: ProjectState, componentId: string, props: Record<string, unknown> = {}) => {
    const r = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, componentId, props }]);
    return { s: r.state, node: r.state.pages[r.state.site.homePageId].nodes[r.results[0].nodeId as string] as InstanceNode };
  };
  const labels = (s: ProjectState, query: string) => findContent(s, query).map((m) => [m.field.label, m.blocked]);

  it('replaces the words the release’s sections show, as typing over them on the page does', () => {
    const s = fresh();
    const fields = contentFields(s).filter((f) => SECTIONS.includes(f.section));
    expect([...new Set(fields.map((f) => f.section))].sort()).toEqual([...SECTIONS].sort());
    // Headings, copy, each item's words and the buttons' destinations: none is taken for a custom code component's setting.
    expect(fields.filter((f) => f.custom).map((f) => `${f.section} › ${f.label}`)).toEqual([]);
    expect(fields.filter((f) => f.label === 'Primary button link' && f.kind === 'link').map((f) => f.section)).toEqual(['Split hero']);
    // Content with image's points and its button, which its own rule reads.
    expect(fields.filter((f) => f.section === 'Content with image' && f.where === 'Home').map((f) => f.label)).toEqual(
      expect.arrayContaining(['Points › A two-hour first visit at a fixed fee › Point', 'Button label', 'Button link'])
    );

    const hero = instanceOf(s, 'hero.split', home(s).id);
    const grid = instanceOf(s, 'features.grid', home(s).id);
    const card = item(grid, 'items', 'Planning & layout');
    const heading = findContent(s, 'Calm, considered spaces').filter((m) => m.field.section === 'Split hero');
    const title = findContent(s, 'Planning & layout').filter((m) => m.field.section === 'Services grid');
    expect([...heading, ...title].map((m) => [m.field.label, m.blocked])).toEqual([
      ['Heading', undefined],
      ['Cards › Planning & layout › Title', undefined]
    ]);
    const { after } = apply(s, [...heading, ...title], 'Rooms');
    expect(instanceOf(after, 'hero.split', home(s).id).props.heading).toBe('Rooms for everyday life');
    const items = instanceOf(after, 'features.grid', home(s).id).props.items as ListItem[];
    expect(items.find((x) => x.id === card.id)).toMatchObject({ title: 'Rooms', description: card.description });
    expect(items.filter((x) => x.id !== card.id)).toEqual((grid.props.items as ListItem[]).filter((x) => x.id !== card.id));
    expect(instanceOf(after, 'hero.split', home(s).id).props.lead).toBe(hero.props.lead);
    // The site's search reads them too.
    expect(pageText(after, home(after))).toContain('Rooms for everyday life');
  });

  it('reads what a section shows from the release, not the project’s copy, which a publication takes the markers out of', () => {
    const s = fresh();
    const def = s.components[instanceOf(s, 'hero.split', home(s).id).definitionId];
    def.source = def.source!.replace(/data-so-text=\{[^}]*\}/g, '');
    expect(findContent(s, 'Calm, considered spaces').map((m) => [m.field.section, m.blocked])).toEqual([['Split hero', undefined]]);
    // Each marker must still name text the project's own copy shows: rich text it is given as paragraphs is not typed over.
    def.properties.lead = { type: 'richtext', label: 'Supporting text', default: [] } as PropSchema;
    const lead = renderedContent(s, home(s)).filter(
      (c) => c.source?.kind === 'prop' && c.source.prop === 'lead' && c.nodeId === instanceOf(s, 'hero.split', home(s).id).id
    );
    expect(lead.map((c) => c.custom)).toEqual([true]);
  });

  it('leaves out a button the site leaves out for having no destination, a card’s as well', () => {
    const starter = fresh();
    const owner = { kind: 'page' as const, id: home(starter).id };
    const cta = instanceOf(starter, 'cta.banner', home(starter).id);
    // A text link with words and no destination yet (the starter's own banner has no words for one).
    const s = applyOperations(starter, [
      { type: 'instance.setProp', owner, nodeId: cta.id, prop: 'secondaryLabel', value: 'See our packages' }
    ]).state;
    expect(findContent(s, 'See our packages')).toEqual([]);
    const linked = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: cta.id,
        prop: 'secondaryLink',
        value: { type: 'url', target: 'https://example.org/packages' }
      }
    ]).state;
    expect(labels(linked, 'See our packages')).toEqual([['Text link label', undefined]]);
    expect(findContent(linked, 'example.org/packages').map((m) => [m.field.label, m.kind, m.blocked])).toEqual([
      ['Text link destination', 'link', undefined]
    ]);

    const grid = instanceOf(s, 'features.grid', home(s).id);
    const cards = structuredClone(grid.props.items as ListItem[]);
    cards[0].linkLabel = 'Read the guide';
    const unlinked = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: grid.id, prop: 'items', value: cards }]).state;
    expect(findContent(unlinked, 'Read the guide')).toEqual([]);
    cards[0].link = { type: 'url', target: 'https://example.org/guide' };
    const going = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: grid.id, prop: 'items', value: cards }]).state;
    expect(labels(going, 'Read the guide')).toEqual([['Cards › Planning & layout › Link label', undefined]]);
    expect(findContent(going, 'example.org/guide').map((m) => [m.kind, m.blocked])).toEqual([['link', undefined]]);

    // Content with image's button shows only with words as well as somewhere to go.
    const media = instanceOf(s, 'content.media', home(s).id);
    expect(
      findContent(s, 'Meet the team')
        .filter((m) => m.field.section === 'Content with image')
        .map((m) => [m.field.label, m.blocked])
    ).toEqual([['Button label', undefined]]);
    const unlabelled = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: media.id, prop: 'actionLabel', value: '' }]).state;
    expect(
      renderedContent(unlabelled, home(unlabelled)).filter(
        (c) => c.nodeId === media.id && c.source?.kind === 'prop' && ['actionLabel', 'actionLink'].includes(c.source.prop)
      )
    ).toEqual([]);
  });

  it('leaves out marked words a section shows only in some states', () => {
    // A screenshot hero's frame title shows only in its window frame.
    const shot = insert(fresh(), 'hero.screenshot', { frameTitle: 'Quarterly report' });
    expect(labels(shot.s, 'Quarterly report')).toEqual([['Window title', undefined]]);
    const frames = Object.keys(shot.s.components[shot.node.definitionId].variantAxes!.frame.options);
    shot.node.variants = { ...shot.node.variants, frame: frames.find((f) => f !== 'window')! };
    expect(findContent(shot.s, 'Quarterly report')).toEqual([]);
    expect(pageText(shot.s, home(shot.s))).not.toContain('Quarterly report');
    // A comparison's highlight label shows only while a plan is highlighted.
    const compare = insert(fresh(), 'pricing.compare', { highlightLabel: 'Best value' });
    expect(labels(compare.s, 'Best value').map(([, blocked]) => blocked)).toEqual([undefined]);
    compare.node.variants = { ...compare.node.variants, highlight: 'none' };
    expect(findContent(compare.s, 'Best value')).toEqual([]);
    compare.node.variants = { ...compare.node.variants, highlight: 'one' };
    expect(findContent(compare.s, 'Best value')).toHaveLength(1);
    // The third plan, and its label with it, shows only while it has a name.
    compare.node.variants = { ...compare.node.variants, highlight: 'three' };
    expect(findContent(compare.s, 'Best value')).toHaveLength(1);
    compare.node.props.planThree = {
      ...(compare.s.components[compare.node.definitionId].properties.planThree as { default: object }).default,
      name: ''
    };
    expect(findContent(compare.s, 'Best value')).toEqual([]);
    // So does the fourth, which starts without one, whether or not the third has a name.
    compare.node.variants = { ...compare.node.variants, highlight: 'four' };
    expect(findContent(compare.s, 'Best value')).toEqual([]);
    compare.node.props.planFour = {
      ...(compare.s.components[compare.node.definitionId].properties.planFour as { default: object }).default,
      name: 'Private office'
    };
    expect(findContent(compare.s, 'Best value')).toHaveLength(1);
    // A testimonial's initials show only without a portrait.
    const quote = insert(fresh(), 'block.testimonial', { initials: 'QZ' });
    expect(labels(quote.s, 'QZ').map(([, blocked]) => blocked)).toEqual([undefined]);
    quote.s.assets.assets.a_portrait = { id: 'a_portrait' } as never;
    quote.node.props.portrait = { assetId: 'a_portrait', alt: '' };
    expect(findContent(quote.s, 'QZ')).toEqual([]);
  });

  it('finds and replaces the words a section keeps in an object property, as it does a list item’s (#1776)', () => {
    const bento = insert(fresh(), 'features.bento');
    const featured = (bento.s.components[bento.node.definitionId].properties.featured as { default: Record<string, unknown> }).default;
    const items = structuredClone(
      (bento.node.props.items ??
        (bento.s.components[bento.node.definitionId].properties.items as { default: ListItem[] }).default) as ListItem[]
    );
    items[0].title = 'ORIONBENTO Standard Card';
    bento.node.props.items = items;
    bento.node.props.featured = { ...featured, title: 'ORIONBENTO Featured', description: 'ORIONBENTO copy' };
    expect(labels(bento.s, 'ORIONBENTO')).toEqual([
      ['Featured card title', undefined],
      ['Featured card description', undefined],
      [expect.stringMatching(/ › ORIONBENTO Standard Card › Title$/), undefined]
    ]);
    const { after } = apply(bento.s, findContent(bento.s, 'ORIONBENTO Featured'), 'Studio');
    // One field of the object changes; its other fields stay as they are.
    expect(instanceOf(after, 'features.bento', home(after).id).props.featured).toEqual({
      ...featured,
      title: 'Studio',
      description: 'ORIONBENTO copy'
    });

    const compare = insert(fresh(), 'pricing.compare');
    const plan = (compare.s.components[compare.node.definitionId].properties.planOne as { default: Record<string, unknown> }).default;
    compare.node.props.planOne = { ...plan, name: 'ORIONPLAN Studio' };
    expect(labels(compare.s, 'ORIONPLAN')).toEqual([['First plan name', undefined]]);
    // The third plan shows only while it has a name, and its words with it.
    const third = (compare.s.components[compare.node.definitionId].properties.planThree as { default: Record<string, unknown> }).default;
    compare.node.props.planThree = { ...third, name: '', price: 'ORIONPRICE' };
    expect(findContent(compare.s, 'ORIONPRICE')).toEqual([]);
    // So does the fourth, which comes after the second while the third has no name.
    const fourth = (compare.s.components[compare.node.definitionId].properties.planFour as { default: Record<string, unknown> }).default;
    compare.node.props.planFour = { ...fourth, price: 'ORIONFOURTH' };
    expect(findContent(compare.s, 'ORIONFOURTH')).toEqual([]);
    compare.node.props.planFour = { ...fourth, name: 'Private office', price: 'ORIONFOURTH' };
    expect(labels(compare.s, 'ORIONFOURTH')).toEqual([['Fourth plan price', undefined]]);
    const { after: priced } = apply(compare.s, findContent(compare.s, 'ORIONFOURTH'), '$1,150');
    expect(instanceOf(priced, 'pricing.compare', home(priced).id).props.planFour).toEqual({
      ...fourth,
      name: 'Private office',
      price: '$1,150'
    });
  });

  it('lists an object’s link beside the label that names it, and only where the release shows both (#1776)', () => {
    const bento = insert(fresh(), 'features.bento');
    const featured = (bento.s.components[bento.node.definitionId].properties.featured as { default: Record<string, unknown> }).default;
    const going = { type: 'url', target: 'https://example.org/featured' };
    // A label with nowhere to go, and a destination with no label, are both left out of the site.
    bento.node.props.featured = { ...featured, linkLabel: 'ORIONLINK', link: { type: 'none', target: '' } };
    expect(findContent(bento.s, 'ORIONLINK')).toEqual([]);
    bento.node.props.featured = { ...featured, linkLabel: '', link: going };
    expect(findContent(bento.s, 'example.org/featured')).toEqual([]);
    expect(siteLinks(bento.s).filter((l) => l.nodeId === bento.node.id)).toEqual([]);
    // Nor is a label of spaces, which the release's `has()` reads as none.
    bento.node.props.featured = { ...featured, linkLabel: '   ', link: going };
    expect(findContent(bento.s, 'example.org/featured')).toEqual([]);
    expect(siteLinks(bento.s).filter((l) => l.nodeId === bento.node.id)).toEqual([]);
    bento.node.props.featured = { ...featured, linkLabel: 'ORIONLINK', link: going };
    expect(labels(bento.s, 'ORIONLINK')).toEqual([['Featured card link label', undefined]]);
    expect(findContent(bento.s, 'example.org/featured').map((m) => [m.field.label, m.kind, m.blocked])).toEqual([
      ['Featured card link', 'link', undefined]
    ]);
    // The site's own list of links names it by the label beside it.
    expect(
      siteLinks(bento.s)
        .filter((l) => l.nodeId === bento.node.id)
        .map((l) => [l.label, l.link])
    ).toEqual([['ORIONLINK', going]]);

    // A plan's action shows as a button with somewhere to go, and the third plan's not at all without a name.
    const compare = insert(fresh(), 'pricing.compare');
    const third = (compare.s.components[compare.node.definitionId].properties.planThree as { default: Record<string, unknown> }).default;
    const quote = { type: 'url', target: 'https://example.org/quote' };
    compare.node.props.planThree = { ...third, actionLabel: 'ORIONQUOTE', actionLink: quote };
    expect(labels(compare.s, 'ORIONQUOTE')).toEqual([['Third plan action label', undefined]]);
    expect(
      siteLinks(compare.s)
        .filter((l) => l.nodeId === compare.node.id)
        .map((l) => l.label)
    ).toEqual(['ORIONQUOTE']);
    compare.node.props.planThree = { ...third, name: ' ', actionLabel: 'ORIONQUOTE', actionLink: quote };
    expect(findContent(compare.s, 'ORIONQUOTE')).toEqual([]);
    expect(findContent(compare.s, 'example.org/quote')).toEqual([]);
    expect(siteLinks(compare.s).filter((l) => l.nodeId === compare.node.id)).toEqual([]);
    // The fourth plan's action likewise, which starts without a name.
    const fourth = (compare.s.components[compare.node.definitionId].properties.planFour as { default: Record<string, unknown> }).default;
    const tour = { type: 'url', target: 'https://example.org/tour' };
    compare.node.props.planFour = { ...fourth, actionLabel: 'ORIONTOUR', actionLink: tour };
    expect(findContent(compare.s, 'ORIONTOUR')).toEqual([]);
    expect(siteLinks(compare.s).filter((l) => l.nodeId === compare.node.id)).toEqual([]);
    compare.node.props.planFour = { ...fourth, name: 'Private office', actionLabel: 'ORIONTOUR', actionLink: tour };
    expect(labels(compare.s, 'ORIONTOUR')).toEqual([['Fourth plan action label', undefined]]);
    expect(
      siteLinks(compare.s)
        .filter((l) => l.nodeId === compare.node.id)
        .map((l) => [l.label, l.link])
    ).toEqual([['ORIONTOUR', tour]]);
  });

  it('changes an object a design hands its section on that design’s placement, and nothing a design fixes (#1776)', () => {
    const { s } = insert(fresh(), 'features.bento');
    const bento = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'features.bento')!;
    const featured = (bento.properties.featured as { default: Record<string, unknown> }).default;
    const design = projectDesign(s, {
      componentId: 'project.highlight',
      name: 'Highlight',
      properties: {
        card: {
          type: 'object',
          label: 'Card',
          fields: (bento.properties.featured as { fields: Record<string, PropSchema> }).fields,
          default: { ...featured, title: 'ORIONCARD design' }
        } as PropSchema
      },
      parts: { root: { nodeId: 'root', label: 'Highlight' } },
      build: (b) => b.el('root', 'section', { name: 'Highlight' }, [])
    });
    design.tree!.nodes.whole = {
      id: 'whole',
      kind: 'instance',
      definitionId: bento.id,
      props: { featured: { $prop: 'card' } }
    } as InstanceNode;
    design.tree!.nodes.fixed = {
      id: 'fixed',
      kind: 'instance',
      definitionId: bento.id,
      props: { featured: { ...featured, title: 'ORIONFIXED' } }
    } as InstanceNode;
    (design.tree!.nodes.root as { children: string[] }).children.push('whole', 'fixed');
    const placed = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: design.id }]);
    const node = placed.results[0].nodeId as string;
    const card = findContent(placed.state, 'ORIONCARD');
    expect(card.map((m) => [m.field.source, m.blocked])).toEqual([[{ kind: 'prop', prop: 'card', field: 'title' }, undefined]]);
    const { after } = apply(placed.state, card, 'Studio');
    expect((after.pages[s.site.homePageId].nodes[node] as InstanceNode).props.card).toMatchObject({
      title: 'Studio design',
      description: featured.description
    });
    // Words the design itself writes into its section are no field of the placement.
    expect(findContent(placed.state, 'ORIONFIXED').map((m) => m.field.source)).toEqual([undefined]);
  });

  it('vouches only for object text the release’s markup shows, as it shows it (#1776)', () => {
    // FOUNDATION_OBJECT_TEXT in src/generator/checks.ts: each field is shown as an element's words, and a label beside
    // a link of its own as a button's showing that link, which the site leaves out without a destination.
    const s = fresh();
    for (const pack of ['foundation', 'foundation-alt']) {
      const theme = findTheme(pack)!;
      for (const [componentId, paths] of Object.entries(FOUNDATION_OBJECT_TEXT)) {
        const def = theme.components.find((c) => c.componentId === componentId && c.kind === 'code')!;
        const source = def.source ?? '';
        expect(shippedCode(s, def), componentId).toBeUndefined();
        // The comparison renders each plan as `plan`, the third and fourth only while named; the bento its card directly.
        const ref = componentId === 'pricing.compare' ? 'plan' : 'featured';
        if (componentId === 'pricing.compare') {
          expect(source).toMatch(/\{\s*\.\.\.planOne,\s*key:\s*'one'\s*\}/);
          expect(source).toMatch(/\{\s*\.\.\.planTwo,\s*key:\s*'two'\s*\}/);
          expect(source).toMatch(/has\(planThree\?\.name\)\s*&&\s*\{\s*\.\.\.planThree,\s*key:\s*'three'\s*\}/);
          expect(source).toMatch(/has\(planFour\?\.name\)\s*&&\s*\{\s*\.\.\.planFour,\s*key:\s*'four'\s*\}/);
          // The price in a part of its own inside the plans row, as its gate reads it.
          expect(source).toMatch(/<tr class=\{\['compare__plans', so_o\?\.plans\]\}>/);
          expect(source).toMatch(/\{#if has\(plan\.price\)\}<p class=\{\['compare__price', so_o\?\.price\]\}>\{plan\.price\}<\/p>\{\/if\}/);
        } else {
          expect(source).toMatch(/<ul class=\{\['bento__grid', so_o\?\.grid\]\}>/);
          expect(source).toMatch(/<li class=\{\['bento__featured', so_o\?\.featured\]\}>/);
        }
        for (const path of paths) {
          const [prop, field] = path.split('.');
          const schema = def.properties[prop];
          expect(schema?.type === 'object' && schema.fields[field]?.type, `${pack} ${path}`).toBe('string');
          const fields = schema.type === 'object' ? schema.fields : {};
          const link = Object.keys(fields).find((k) => fields[k].type === 'link' && labelKeyFor(k) === field);
          // As written, or through the snippet that sets a clock range in it apart, which shows the same words (#3184).
          const words = new RegExp(`>\\{(?:${ref}\\??\\.${field}|@render prose\\(${ref}\\??\\.${field}\\))\\}<`);
          expect(words.test(source), `${pack} ${path} shown as words`).toBe(true);
          if (link)
            expect(source, `${pack} ${path} a button's`).toMatch(
              new RegExp(
                `\\{#if has\\(${ref}\\??\\.${field}\\)\\}\\s*<SoLink link=\\{${ref}\\.${link}\\} appearance="(?:text|secondary|primary)"[^>]*>\\{${ref}\\.${field}\\}</SoLink>`
              )
            );
        }
      }
    }
  });

  it('reads the frame a design chooses for a screenshot hero it places from what that design is given', () => {
    const { s } = insert(fresh(), 'hero.screenshot');
    const hero = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'hero.screenshot')!;
    const options = Object.keys(hero.variantAxes!.frame.options);
    const design = projectDesign(s, {
      componentId: 'project.showcase',
      name: 'Showcase',
      properties: {
        frame: { type: 'enum', label: 'Frame', default: 'window', options: options.map((value) => ({ value, label: value })) }
      },
      parts: { root: { nodeId: 'root', label: 'Showcase' } },
      build: (b) => b.el('root', 'section', { name: 'Showcase' }, [])
    });
    design.tree!.nodes.shot = {
      id: 'shot',
      kind: 'instance',
      definitionId: hero.id,
      props: { frameTitle: 'Quarterly report' },
      variants: { frame: { $prop: 'frame' } }
    } as InstanceNode;
    (design.tree!.nodes.root as { children: string[] }).children.push('shot');
    const placed = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: design.id }]);
    const node = placed.state.pages[s.site.homePageId].nodes[placed.results[0].nodeId as string] as InstanceNode;
    const titled = (st: ProjectState) => renderedContent(st, home(st)).filter((c) => c.value === 'Quarterly report');
    expect(titled(placed.state)).toHaveLength(1);
    node.props.frame = options.find((f) => f !== 'window')!;
    expect(titled(placed.state)).toEqual([]);
    // A value that names no frame shows the default one, as the generated site does.
    node.props.frame = 'no such frame';
    expect(titled(placed.state)).toHaveLength(1);
  });

  it('changes a title a design shows in one hero’s window frame, whatever another hero leaves out of its plain one', () => {
    const { s } = insert(fresh(), 'hero.screenshot');
    const hero = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'hero.screenshot')!;
    const plain = Object.keys(hero.variantAxes!.frame.options).find((f) => f !== 'window')!;
    const design = projectDesign(s, {
      componentId: 'project.pair',
      name: 'Pair',
      properties: { title: { type: 'string', label: 'Title', default: 'Quarterly report' } },
      parts: { root: { nodeId: 'root', label: 'Pair' } },
      build: (b) => b.el('root', 'section', { name: 'Pair' }, [])
    });
    for (const [id, frame] of [
      ['open', 'window'],
      ['bare', plain]
    ])
      design.tree!.nodes[id] = {
        id,
        kind: 'instance',
        definitionId: hero.id,
        props: { frameTitle: { $prop: 'title' } },
        variants: { frame }
      } as InstanceNode;
    (design.tree!.nodes.root as { children: string[] }).children.push('open', 'bare');
    const placed = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: design.id }
    ]).state;
    // Words a hero leaves out are no setting of it: the title the other shows is still the placement's to change.
    expect(labels(placed, 'Quarterly report')).toEqual([['Title', undefined]]);
    expect(pageText(placed, home(placed))).toContain('Quarterly report');
  });

  it('takes a frame bound to a field an item lacks as one that may show the title, as the generated site reads nothing there', () => {
    const { s } = insert(fresh(), 'hero.screenshot');
    const hero = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'hero.screenshot')!;
    const options = Object.keys(hero.variantAxes!.frame.options);
    const plain = options.find((f) => f !== 'window')!;
    const design = projectDesign(s, {
      componentId: 'project.shots',
      name: 'Shots',
      properties: {
        shots: {
          type: 'list',
          label: 'Shots',
          itemLabel: 'Shot',
          fields: {
            title: { type: 'string', label: 'Title', default: '' },
            frame: { type: 'enum', label: 'Frame', default: plain, options: options.map((value) => ({ value, label: value })) }
          },
          default: []
        } as PropSchema
      },
      parts: { root: { nodeId: 'root', label: 'Shots' } },
      build: (b) => b.el('root', 'section', { name: 'Shots' }, [])
    });
    design.tree!.nodes.each = { id: 'each', kind: 'repeat', list: { $prop: 'shots' }, children: ['shot'] } as GraphNode;
    design.tree!.nodes.shot = {
      id: 'shot',
      kind: 'instance',
      definitionId: hero.id,
      props: { frameTitle: { $item: 'title' } },
      variants: { frame: { $item: 'frame' } }
    } as InstanceNode;
    (design.tree!.nodes.root as { children: string[] }).children.push('each');
    const placed = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: design.id }]);
    const node = placed.state.pages[s.site.homePageId].nodes[placed.results[0].nodeId as string] as InstanceNode;
    const titled = () => renderedContent(placed.state, home(placed.state)).filter((c) => c.value === 'Quarterly report');
    node.props.shots = [{ id: 'i1', title: 'Quarterly report' }];
    expect(titled()).toHaveLength(1);
    node.props.shots = [{ id: 'i1', title: 'Quarterly report', frame: plain }];
    expect(titled()).toEqual([]);
    node.props.shots = [{ id: 'i1', title: 'Quarterly report', frame: 'window' }];
    expect(titled()).toHaveLength(1);
  });

  it('leaves to the inspector what the release’s markup does not mark, and a section made unique', () => {
    const s = fresh();
    const owner = { kind: 'page' as const, id: home(s).id };
    // The billing switch's words are not marked for typing over: what the code does with them is up to its markup.
    const toggle = applyOperations(s, [
      { type: 'node.insert', owner, componentId: 'pricing.toggle', props: { monthlyLabel: 'Paid monthly' } }
    ]).state;
    expect(findContent(toggle, 'Paid monthly').map((m) => m.blocked)).toEqual([expect.stringMatching(/custom code component/)]);
    // A copy keeps the code, which is the project's own from then on.
    const hero = instanceOf(s, 'hero.split', home(s).id);
    const unique = applyOperations(s, [{ type: 'component.makeUnique', owner, nodeId: hero.id, name: 'Studio hero' }]).state;
    expect(findContent(unique, 'Calm, considered spaces').map((m) => m.blocked)).toEqual([expect.stringMatching(/custom code component/)]);
    // Another bundled theme's code, marked as Foundation's is, is read as Foundation's is (#3808): one the app does not
    // bundle is its author's (tests/unit/bundled-theme-content.test.ts).
    const other = designed();
    const otherHero = other.components[instanceOf(other, 'hero.split', home(other).id).definitionId];
    expect([
      otherHero.kind,
      otherHero.owner,
      otherHero.provenance?.pack,
      findTheme(FIND_THEME)!.source,
      /data-so-text/.test(findTheme(FIND_THEME)!.components.find((c) => c.componentId === 'hero.split')!.source ?? '')
    ]).toEqual(['code', 'theme', FIND_THEME, 'bundled', true]);
    expect(findContent(other, 'Calm, considered spaces').map((m) => [m.field.label, m.blocked])).toEqual([['Heading', undefined]]);
  });

  it('takes a label for a button’s only where the release shows it as one, which the site leaves out without a destination', () => {
    // known() in renderedContent (src/generator/checks.ts) leaves out a marked label beside a link of its own while that
    // link goes nowhere: true only while each is the label of a button showing that link and doing nothing else.
    const BUTTON = new Set(['primary', 'secondary', 'text', 'light']);
    /** The tag a marker sits in: from its `<` to its `>`, passing over any inside an attribute's braces. */
    const tagAt = (source: string, at: number) => {
      let start = at;
      for (let depth = 0; start > 0 && !(source[start] === '<' && depth === 0); start--)
        depth += source[start] === '}' ? 1 : source[start] === '{' ? -1 : 0;
      let end = at;
      for (let depth = 0; end < source.length && !(source[end] === '>' && depth === 0); end++)
        depth += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0;
      return source.slice(start, end + 1);
    };
    const s = fresh();
    const checked: string[] = [];
    // The sections read from their markup: the rest have rules of their own (shippedCodeShows).
    for (const def of ['foundation', 'foundation-alt']
      .flatMap((id) => findTheme(id)!.components)
      .filter((d) => d.kind === 'code' && !shippedCode(s, d))) {
      const source = def.source ?? '';
      for (const m of source.matchAll(/data-so-text\s*=\s*\{\s*\w+\?\.\(\s*(['"`])([^'"`]+)\1/g)) {
        const [prop, field] = m[2].split('.');
        const schema = def.properties[prop];
        const schemas = field ? (schema?.type === 'list' ? schema.fields : {}) : def.properties;
        const link = Object.keys(schemas).find((k) => schemas[k].type === 'link' && labelKeyFor(k) === (field ?? prop));
        if (!link) continue;
        const tag = tagAt(source, m.index);
        const appearance = /\sappearance=(?:"([^"]*)"|\{\s*(?:[\w.!]+\s*\?\s*'([^']*)'\s*:\s*'([^']*)'|'([^']*)')\s*\})/.exec(tag);
        // Or a value the section derives as one of two (`const secondaryAppearance = $derived(… ? 'secondary' : 'primary')`).
        const named = /\sappearance=\{\s*(\w+)\s*\}/.exec(tag)?.[1];
        const derived = named
          ? new RegExp(`const ${named} = \\$derived\\([^;]*\\?\\s*'([^']*)'\\s*:\\s*'([^']*)'\\s*\\);`).exec(source)
          : null;
        const shown = appearance ? appearance.slice(1).filter((a) => a !== undefined) : derived ? derived.slice(1) : [];
        const binds = field
          ? new RegExp(`\\slink=\\{\\s*\\w+\\.${link}\\s*\\}`).test(tag)
          : new RegExp(`\\slink=\\{\\s*${link}\\s*\\}`).test(tag) || (link === 'link' && /\s\{\s*link\s*\}/.test(tag));
        expect({
          section: def.componentId,
          label: m[2],
          tag: /^<([\w.]+)/.exec(tag)?.[1],
          appearances: shown.length && shown.every((a) => BUTTON.has(a)),
          binds,
          more: /\{\s*\.\.\.|\s(?:onclick|card|so_control|stateAction)[\s=>/]/.test(tag)
        }).toEqual({ section: def.componentId, label: m[2], tag: 'SoLink', appearances: true, binds: true, more: false });
        checked.push(`${def.componentId} ${m[2]}`);
      }
    }
    expect(checked).toEqual(
      expect.arrayContaining([
        'hero.split primaryLabel',
        'features.grid items.linkLabel',
        'cta.banner secondaryLabel',
        'block.feature linkLabel'
      ])
    );
  });
});

describe('the starter’s sample contact details (#15)', () => {
  const rows = (ms: ContentMatch[]) => ms.map((m) => [m.field.where, m.field.label, m.kind, m.match]);
  const group = (s: ProjectState, kind: string) => sampleContactMatches(s).find((g) => g.kind === kind)?.matches ?? [];

  it('finds the sample email, phone and street address the business starter publishes, as words and as destinations', () => {
    const s = fresh();
    expect(sampleContactMatches(s).map((g) => [g.kind, g.value, g.matches.length])).toEqual([
      ['email', 'hello@example.com', 5],
      ['phone', '+1 555 0134', 4],
      // The studio's street address, on the Contact page and among the footer's contact details.
      ['address', '12 Harbor Lane, Millbrook', 2]
    ]);
    // The visible address, the contact method's link, the section's call to action, and the shared footer.
    expect(rows(group(s, 'email'))).toEqual([
      ['Contact', 'Contact methods › Email › Value', 'text', 'hello@example.com'],
      ['Contact', 'Contact methods › Email › Link', 'link', 'hello@example.com'],
      ['Contact', 'Action link', 'link', 'hello@example.com'],
      ['Footer', 'Contact details › hello@example.com › Text shown', 'text', 'hello@example.com'],
      ['Footer', 'Contact details › hello@example.com › Destination', 'link', 'hello@example.com']
    ]);
    // The number as written and as its links dial it are the same sample.
    expect(rows(group(s, 'phone'))).toEqual([
      ['Contact', 'Contact methods › Phone › Value', 'text', '+1 555 0134'],
      ['Contact', 'Contact methods › Phone › Link', 'link', '+15550134'],
      ['Footer', 'Contact details › +1 555 0134 › Text shown', 'text', '+1 555 0134'],
      ['Footer', 'Contact details › +1 555 0134 › Destination', 'link', '+15550134']
    ]);
    // The header's call to action goes to the Contact page, not to a sample address.
    expect(
      sampleContactMatches(s)
        .flatMap((g) => g.matches)
        .some((m) => m.field.where === 'Header')
    ).toBe(false);
  });

  it('leaves out a blank site, which starts with no sample details', () => {
    expect(sampleContactMatches(createStarterState('blank', 'Kloof', false))).toEqual([]);
  });

  it('finds the details in rich text and inline links written any way, and holds one that runs into another address or number', () => {
    const { s } = withParagraph([
      {
        type: 'p',
        spans: [
          // A link that starts the paragraph is found like any other, and keeps its subject when it is replaced.
          { text: 'Email us', link: { type: 'email', target: 'hello@example.com?subject=Hi' } },
          {
            text: ' or write to Hello@Example.com, call +1\u00a0555-0134 (24 hours) or + 1 555 0134, or visit 12 Harbor  Lane,Millbrook. '
          },
          // Someone else's, never found: a longer mailbox or domain, a longer number.
          { text: 'Not myhello@example.com, hello@example.com.au or +1 555 01345. ' },
          // Perhaps someone else's: found, so none goes out unreviewed, but changed only in the inspector.
          {
            text: "Maybe o'hello@example.com, 'hello@example.com', ops@hello@example.com, +1 555 0134 24/7, +1 555 0134-5, +1 555\u20130134 -5, +44 (20) 1555 0134, +44 (20) / 1555\u20130134, +44 20/1555 0134, 12 Harbor Lane, Millbrook\u2011East or 12 Harbor Lane, Millbrook--East. "
          },
          { text: 'Also +1 555 0134 (567), Call+1 555 0134, 12 Harbor Lane, Millbrook\u2013 East and "hello@example.com"@company.org. ' },
          { text: 'Directions', link: { type: 'url', target: 'https://maps.example.org/?q=+15550134' } },
          { text: ' or ' },
          { text: 'the front desk', link: { type: 'email', target: 'HELLO@example.com' } }
        ]
      }
    ]);
    const on = (kind: string) => group(s, kind).filter((m) => m.field.where === 'About');
    const shown = (kind: string) => on(kind).map((m) => [m.kind, m.match, !!m.blocked]);
    // A paragraph's words come before its links, as search lists them.
    expect(shown('email')).toEqual([
      ['text', 'Hello@Example.com', false],
      ['text', 'hello@example.com', true],
      ['text', 'hello@example.com', true],
      ['text', 'hello@example.com', true],
      ['text', 'hello@example.com', true],
      ['link', 'hello@example.com', false],
      ['link', 'HELLO@example.com', false]
    ]);
    // Listed on one line, as the result list shows them.
    // Words or digits after it may carry the number on, "(24 hours)" as much as "(567)": held, to check by eye.
    expect(shown('phone')).toEqual([
      ['text', '+1 555-0134', true],
      ['text', '+ 1 555 0134', false],
      ['text', '+1 555 0134', true],
      ['text', '+1 555 0134', true],
      ['text', '+1 555\u20130134', true],
      ['text', '1555 0134', true],
      ['text', '1555\u20130134', true],
      ['text', '1555 0134', true],
      ['text', '+1 555 0134', true],
      ['text', '+1 555 0134', true]
    ]);
    expect(on('phone')[2].blocked).toMatch(/runs into other digits/);
    expect(shown('address')).toEqual([
      ['text', '12 Harbor Lane,Millbrook', false],
      ['text', '12 Harbor Lane, Millbrook', true],
      ['text', '12 Harbor Lane, Millbrook', true],
      ['text', '12 Harbor Lane, Millbrook', true]
    ]);

    const mid = apply(s, on('email'), 'studio@kloof.example').after;
    const after = apply(
      mid,
      group(mid, 'phone').filter((m) => m.field.where === 'About'),
      '+27 21 555 0199'
    ).after;
    const spans = (after.pages[pageAt(after, '/about/').id].nodes.n_rich_para as { text: RichText }).text[0] as {
      spans: Array<{ text: string; link?: LinkValue }>;
    };
    expect(spans.spans[0]).toEqual({ text: 'Email us', link: { type: 'email', target: 'studio@kloof.example?subject=Hi' } });
    expect(spans.spans.at(-1)).toEqual({ text: 'the front desk', link: { type: 'email', target: 'studio@kloof.example' } });
    const words = spans.spans.map((x) => x.text).join('');
    expect(words).toContain('write to studio@kloof.example, call +1\u00a0555-0134 (24 hours) or +27 21 555 0199, or visit');
    expect(words).toContain('Not myhello@example.com, hello@example.com.au or +1 555 01345.');
    // What was held is as it was.
    expect(words).toContain(
      "Maybe o'hello@example.com, 'hello@example.com', ops@hello@example.com, +1 555 0134 24/7, +1 555 0134-5, +1 555\u20130134 -5, +44 (20) 1555 0134, +44 (20) / 1555\u20130134, +44 20/1555 0134, 12 Harbor Lane, Millbrook\u2011East or 12 Harbor Lane, Millbrook--East."
    );
    expect(words).toContain(
      'Also +1 555 0134 (567), Call+1 555 0134, 12 Harbor Lane, Millbrook\u2013 East and "hello@example.com"@company.org.'
    );
  });

  it('finds the sample among the recipients of an email link, and leaves that link to the inspector', () => {
    const s = designed();
    const details = instanceOf(s, 'contact.details', pageAt(s, '/contact/').id);
    // A list of recipients, as a pasted mailto: link can name them; an edit never stores one.
    details.props.actionLink = { type: 'email', target: 'owner@kloof.example,hello@example.com?subject=Hi' };
    const action = group(s, 'email').filter((m) => m.field.label === 'Action link');
    expect(action.map((m) => [m.match, m.start])).toEqual([['hello@example.com', 20]]);
    // It is changed in the inspector: a replacement elsewhere never waits on a link the project would refuse.
    expect(action[0].blocked).toMatch(/other recipients/);
    const plan = planReplace(s, group(s, 'email'), 'studio@kloof.example');
    expect(plan.error).toBeUndefined();
    expect(plan.skipped).toBe(1);
    // Copied in, it is still sent to.
    details.props.actionLink = { type: 'email', target: 'owner@kloof.example?cc=hello%40example.com' };
    const copied = group(s, 'email').filter((m) => m.field.label === 'Action link');
    expect(copied.map((m) => [m.match, m.start])).toEqual([['?cc=hello%40example.com', 19]]);
    expect(copied[0].blocked).toMatch(/copies the sample address in/);
  });

  it('takes a telephone link that dials the sample as a whole, however it is written, and no other number', () => {
    const s = designed();
    const footer = footerOf(s);
    const tel = (target: string, i: number) => ({ id: `i_tel${i}`, label: 'Call', link: { type: 'tel', target } });
    // A bracketed trunk zero after the country code is left out when the site dials it (#905), so it still dials the sample.
    footer.props.contact = ['+ 1 555 0134', '1-555-0134', '+1 555 0134-5', '+44 20 1555 0134', '+1 (0)555 0134', '+1 555 (0)0134'].map(tel);
    const links = group(s, 'phone').filter((m) => m.field.where === 'Footer');
    expect(links.map((m) => [m.field.label, m.match])).toEqual([
      ['Contact details › Call › Destination', '+ 1 555 0134'],
      ['Contact details › Call › Destination', '1-555-0134'],
      ['Contact details › Call › Destination', '+1 (0)555 0134']
    ]);
    const after = apply(s, links, '+27 21 555 0199').after;
    expect((footerOf(after).props.contact as ListItem[]).map((i) => (i.link as LinkValue).target)).toEqual([
      '+27 21 555 0199',
      '+27 21 555 0199',
      '+1 555 0134-5',
      '+44 20 1555 0134',
      '+27 21 555 0199',
      '+1 555 (0)0134'
    ]);
  });

  it('replaces the sample number with a formatted one, kept as written, and refuses a second number (#5700)', () => {
    const s = fresh();
    const links = group(s, 'phone').filter((m) => m.field.kind === 'link');
    expect(links.length).toBeGreaterThan(0);
    const { after } = apply(s, group(s, 'phone'), '+49 30/1234567');
    const targets = JSON.stringify({ pages: after.pages, shell: after.site.shell }).matchAll(/"type":"tel","target":"([^"]*)"/g);
    expect([...targets].map((m) => m[1])).toEqual(expect.arrayContaining(['+49 30/1234567']));
    expect(isTelephone('+49 30/1234567')).toBe(true);
    expect(isTelephone('+49 30 1234567 / +1 555 0134')).toBe(false);
    expect(isTelephone('021 555 0142 / 082 555 0199')).toBe(false);
    expect(isTelephone('(+49) 30 1234567')).toBe(true);
  });

  it('counts what the published website shows: not a draft, and the shared footer only while a published page shows it', () => {
    const s = fresh();
    const contact = pageAt(s, '/contact/');
    contact.draft = true;
    // A draft that hides the footer is not one the footer reaches.
    const about = pageAt(s, '/about/');
    about.draft = true;
    about.showFooter = false;
    const footer = group(s, 'email');
    expect(footer.map((m) => m.field.where)).toEqual(['Footer', 'Footer']);
    // One edit to the shared footer changes the draft that shows it too, and says so, as Find does.
    expect(footer.every((m) => m.field.sharedPages === 2)).toBe(true);
    expect(footer.map((m) => m.field)).toEqual(
      findContent(s, 'hello@example.com')
        .filter((m) => m.field.where === 'Footer')
        .map((m) => m.field)
    );
    for (const p of Object.values(s.pages)) if (p.id !== contact.id) p.showFooter = false;
    expect(sampleContactMatches(s)).toEqual([]);
  });

  it('reads what a page shows as the published website builds it: a button to a draft is left out there', () => {
    const s = fresh();
    const home = s.pages[s.site.homePageId];
    const about = pageAt(s, '/about/');
    home.nodes.n_mail_btn = {
      id: 'n_mail_btn',
      kind: 'link',
      label: 'hello@example.com',
      link: { type: 'page', target: about.id },
      appearance: 'primary'
    };
    home.rootIds.push('n_mail_btn');
    const onHome = () =>
      group(s, 'email')
        .filter((m) => m.field.owner.id === home.id)
        .map((m) => m.field.label);
    expect(onHome()).toEqual(['Button label']);
    about.draft = true;
    expect(onHome()).toEqual([]);
  });

  it('carried from state to state, reads again only the pages an edit changed and finds what a fresh scan finds', () => {
    let s = fresh();
    const home = s.pages[s.site.homePageId];
    const about = pageAt(s, '/about/');
    // A button on Home to About, labelled with the sample address: shown while About is published.
    home.nodes.n_mail_btn = {
      id: 'n_mail_btn',
      kind: 'link',
      label: 'hello@example.com',
      link: { type: 'page', target: about.id },
      appearance: 'primary'
    };
    home.rootIds.push('n_mail_btn');
    const scan = sampleScan();
    const same = (state: ProjectState) => {
      const carried = sampleContactMatches(state, scan);
      expect(carried).toEqual(sampleContactMatches(state));
      return carried;
    };
    const footerEmails = (groups: ReturnType<typeof sampleContactMatches>) =>
      groups.find((g) => g.kind === 'email')!.matches.filter((m) => m.field.where === 'Footer');
    const before = same(s);
    const onHome = (groups: ReturnType<typeof sampleContactMatches>) =>
      groups
        .flatMap((g) => g.matches)
        .filter((m) => m.field.owner.id === home.id)
        .map((m) => m.match);
    expect(onHome(before)).toEqual(['hello@example.com']);
    // An edit of Contact's content: Contact is read again, and the shared footer's matches are the very ones found before.
    const contact = Object.values(pageAt(s, '/contact/').nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && Object.values(n.props).some((v) => typeof v === 'string')
    )!;
    const textProp = Object.entries(contact.props).find(([, v]) => typeof v === 'string')![0];
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: pageAt(s, '/contact/').id },
        nodeId: contact.id,
        prop: textProp,
        value: 'Write to hello@example.com'
      }
    ]).state;
    const edited = same(s);
    expect(footerEmails(edited)[0]).toBe(footerEmails(before)[0]);
    expect(
      edited.find((g) => g.kind === 'email')!.matches.some((m) => m.field.nodeId === contact.id && m.match === 'hello@example.com')
    ).toBe(true);
    // About's settings changing (a draft) changes what Home shows without Home changing: every page is read again.
    s = applyOperations(s, [{ type: 'page.update', pageId: about.id, draft: true }]).state;
    expect(onHome(same(s))).toEqual([]);
    s = applyOperations(s, [{ type: 'page.update', pageId: about.id, draft: false }]).state;
    expect(onHome(same(s))).toEqual(['hello@example.com']);
    // A change outside the pages (the site's own settings) reads every page again too.
    s = applyOperations(s, [{ type: 'site.update', name: 'Another Studio' }]).state;
    const renamed = same(s);
    expect(footerEmails(renamed)[0]).not.toBe(footerEmails(before)[0]);
    // So does the next day: a list of entries can show only those from today on.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.now() + 86_400_000));
      s = applyOperations(s, [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: pageAt(s, '/contact/').id },
          nodeId: contact.id,
          prop: textProp,
          value: 'Write to us'
        }
      ]).state;
      expect(footerEmails(same(s))[0]).not.toBe(footerEmails(renamed)[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces each detail everywhere in one step, the number as written and as dialled, and finds none left', () => {
    let s = designed();
    s = apply(s, group(s, 'email'), 'studio@kloof.example').after;
    s = apply(s, group(s, 'phone'), '+27 21 555 0199').after;
    expect(sampleContactMatches(s).map((g) => g.kind)).toEqual(['address']);
    const details = instanceOf(s, 'contact.details', pageAt(s, '/contact/').id);
    expect(details.props.actionLink).toEqual({ type: 'email', target: 'studio@kloof.example' });
    expect(item(details, 'items', 'Phone')).toMatchObject({ value: '+27 21 555 0199', link: { type: 'tel', target: '+27 21 555 0199' } });
    expect((footerOf(s).props.contact as ListItem[]).map((i) => [i.label, (i.link as LinkValue).target])).toEqual([
      ['studio@kloof.example', 'studio@kloof.example'],
      ['+27 21 555 0199', '+27 21 555 0199'],
      // The street address, which goes nowhere, is left as it was.
      ['12 Harbor Lane, Millbrook', '']
    ]);
  });
});

/** The business starter with a Posts collection (a published post and a draft) and a Work collection of one record. */
function withEntries(): ProjectState {
  return applyOperations(fresh(), [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_launch',
      title: 'Launching Acme Kilns',
      excerpt: 'Acme Kilns opens its doors.',
      draft: false,
      publishedAt: '2026-01-02'
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_plans', title: 'Plans for Acme', publishedAt: '2026-01-01' },
    { type: 'collection.create', collectionId: 'work', name: 'Archive of work', kind: 'structured' },
    { type: 'entry.create', collectionId: 'work', entryId: 'en_vase', title: 'A vase', excerpt: 'Thrown for Acme.', draft: false }
  ]).state;
}

/** The same, with the Work collection synced from an external source. */
function withSyncedWork(): ProjectState {
  const s = structuredClone(withEntries());
  s.collections.work.settings.sourceId = 'airtable';
  s.collections.work.entries.en_vase.title = 'An Acme vase';
  return s;
}

describe('collection entries (#1121)', () => {
  it('finds and replaces an entry’s author byline, keeping the rest of the byline', () => {
    const s = applyOperations(withEntries(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', authors: [{ credit: 'Jo Quill' }] }
    ]).state;
    const found = findContent(s, 'quill').filter((m) => m.field.entry?.field === 'author');
    expect(found.map((m) => [m.field.label, m.field.where])).toEqual([['Author', 'Launching Acme Kilns']]);
    const { plan, after } = apply(s, findContent(s, 'quill'), 'Sam Reed');
    expect(plan.operations).toEqual([
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', authors: [{ credit: 'Jo Sam Reed' }] }
    ]);
    expect(after.collections.posts.entries.en_launch.authors).toEqual([{ credit: 'Jo Sam Reed' }]);
  });

  it('finds entry titles and excerpts after the pages, drafts too, each labelled by its entry and collection', () => {
    const s = withEntries();
    const page = pageAt(s, '/about/');
    page.nodes.n_acme = { id: 'n_acme', kind: 'text', tag: 'p', text: 'Acme makes kilns.' };
    page.rootIds.push('n_acme');
    const ms = findContent(s, 'acme');
    expect(ms[0].field.where).toBe(page.title);
    const entries = ms.filter((m) => m.field.entry);
    expect(entries.map((m) => [m.field.where, m.field.section, m.field.label, m.match])).toEqual([
      ['A vase', 'Archive of work', 'Excerpt', 'Acme'],
      ['Launching Acme Kilns', 'Posts', 'Title', 'Acme'],
      ['Launching Acme Kilns', 'Posts', 'Excerpt', 'Acme'],
      ['Plans for Acme', 'Posts', 'Title', 'Acme']
    ]);
    // Reading order: every page and shared part first, then the entries, collection by collection by name.
    expect(ms.slice(-entries.length)).toEqual(entries);
    expect(entries.every((m) => !m.blocked)).toBe(true);
    expect(entries.find((m) => m.field.where === 'Plans for Acme')!.field.entry).toMatchObject({ draft: true, synced: false });
    expect(entries.find((m) => m.field.where === 'Launching Acme Kilns')!.field.entry).toMatchObject({ draft: false });
    // An entry with no excerpt has only its title to search.
    expect(
      contentFields(s)
        .filter((f) => f.entry?.entryId === 'en_plans')
        .map((f) => f.label)
    ).toEqual(['Title']);
  });

  it('replaces in pages and entries in one batch, with one edit per entry, and finds none left', () => {
    const s = withEntries();
    const page = pageAt(s, '/about/');
    const node: GraphNode = { id: 'n_acme', kind: 'text', tag: 'p', text: 'Acme makes kilns.' };
    page.nodes[node.id] = node;
    page.rootIds.push(node.id);
    const { plan, after } = apply(s, findContent(s, 'acme'), 'Birch');
    const edits = plan.operations.filter((o) => o.type === 'entry.update');
    expect(edits).toEqual([
      { type: 'entry.update', collectionId: 'work', entryId: 'en_vase', excerpt: 'Thrown for Birch.' },
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_launch',
        title: 'Launching Birch Kilns',
        excerpt: 'Birch Kilns opens its doors.'
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', title: 'Plans for Birch' }
    ]);
    expect(plan.operations.some((o) => o.type === 'node.setContent' && o.nodeId === 'n_acme')).toBe(true);
    expect(plan.changes.filter((c) => c.field.entry && !c.knockOn).map((c) => [c.before, c.after])).toEqual([
      ['Thrown for Acme.', 'Thrown for Birch.'],
      ['Launching Acme Kilns', 'Launching Birch Kilns'],
      ['Acme Kilns opens its doors.', 'Birch Kilns opens its doors.'],
      ['Plans for Acme', 'Plans for Birch']
    ]);
    expect(findContent(after, 'acme')).toEqual([]);
    expect(after.collections.posts.entries.en_launch).toMatchObject({
      title: 'Launching Birch Kilns',
      excerpt: 'Birch Kilns opens its doors.',
      draft: false
    });
    expect(after.pages[page.id].nodes.n_acme).toMatchObject({ text: 'Birch makes kilns.' });
  });

  it('lists a synced collection’s entries as read-only results, and never changes them', () => {
    const s = withSyncedWork();
    const ms = findContent(s, 'acme');
    const synced = ms.filter((m) => m.field.entry?.collectionId === 'work');
    expect(synced.map((m) => m.field.label)).toEqual(['Title', 'Excerpt']);
    for (const m of synced) {
      expect(m.field.entry).toMatchObject({ synced: true });
      expect(m.blocked).toMatch(/Archive of work collection is synced from an external source, so its entries are read-only here/);
    }
    expect(ms.filter((m) => m.field.entry?.collectionId === 'posts').every((m) => !m.blocked)).toBe(true);
    const { plan, after } = apply(s, ms, 'Birch');
    expect(plan.skipped).toBe(2);
    expect(plan.operations.filter((o) => o.type === 'entry.update').map((o) => (o as { collectionId: string }).collectionId)).toEqual([
      'posts',
      'posts'
    ]);
    expect(after.collections.work.entries.en_vase).toEqual(s.collections.work.entries.en_vase);
    // Chosen alone, they change nothing.
    expect(planReplace(s, synced, 'Birch')).toMatchObject({ operations: [], skipped: 2 });
  });

  it('reports a replacement that would leave an entry without a title before anything changes', () => {
    const s = withEntries();
    const page = pageAt(s, '/about/');
    page.nodes.n_vase = { id: 'n_vase', kind: 'text', tag: 'p', text: 'A vase for sale.' };
    page.rootIds.push('n_vase');
    const ms = findContent(s, 'a vase');
    expect(ms.map((m) => m.field.label)).toContain('Title');
    for (const replacement of ['', '   ']) {
      const plan = planReplace(s, ms, replacement);
      expect(plan).toMatchObject({
        operations: [],
        changes: [],
        error: 'Replacing would leave “A vase” without a title. Use other words, or leave that match out.'
      });
    }
    // Leaving the title out, the rest still changes.
    expect(
      apply(
        s,
        ms.filter((m) => !m.field.entry),
        ''
      ).plan.operations
    ).toHaveLength(1);
    // Emptying an excerpt removes it, and the review says it is no longer shown.
    const excerpt = findContent(s, 'thrown for acme.').find((m) => m.field.label === 'Excerpt')!;
    const cleared = apply(s, [excerpt], '  ');
    expect(cleared.plan.operations).toEqual([{ type: 'entry.update', collectionId: 'work', entryId: 'en_vase', excerpt: null }]);
    expect(cleared.after.collections.work.entries.en_vase.excerpt).toBeUndefined();
    expect(cleared.plan.changes.find((c) => c.field.entry && !c.knockOn)).toMatchObject({ before: 'Thrown for Acme.', after: 'Not shown' });
  });

  it('reports a title or excerpt the replacement makes too long, before anything changes', () => {
    const s = withEntries();
    const [title] = findContent(s, 'a vase');
    expect(planReplace(s, [title], 'v'.repeat(200)).error).toBeUndefined();
    expect(planReplace(s, [title], 'v'.repeat(201))).toMatchObject({
      operations: [],
      error: expect.stringMatching(/title of “A vase” longer than 200 characters/)
    });
    // Measured as it is stored, without the spaces around it.
    expect(planReplace(s, [title], ` ${'v'.repeat(200)} `)).toMatchObject({
      operations: [{ type: 'entry.update', title: 'v'.repeat(200) }]
    });
    const excerpt = findContent(s, 'thrown').find((m) => m.field.entry)!;
    const fill = 'x'.repeat(320 - 'Thrown for Acme.'.length + 'Thrown'.length);
    expect(planReplace(s, [excerpt], fill).error).toBeUndefined();
    expect(planReplace(s, [excerpt], `${fill}x`)).toMatchObject({
      operations: [],
      error: expect.stringMatching(/excerpt of “A vase” longer than 320 characters/)
    });
  });

  it('changes nothing for a replacement that reads as the entry already stores it', () => {
    const s = withEntries();
    const title = findContent(s, 'a vase').find((m) => m.field.label === 'Title')!;
    expect(planReplace(s, [title], ' A vase ')).toMatchObject({ operations: [], changes: [] });
    // Two matches in one title change it in one edit.
    const twice = applyOperations(s, [{ type: 'entry.update', collectionId: 'work', entryId: 'en_vase', title: 'Acme and Acme' }]).state;
    const both = findContent(twice, 'acme').filter((m) => m.field.entry?.entryId === 'en_vase' && m.field.label === 'Title');
    expect(both).toHaveLength(2);
    expect(planReplace(twice, both, 'Birch').operations).toEqual([
      { type: 'entry.update', collectionId: 'work', entryId: 'en_vase', title: 'Birch and Birch' }
    ]);
  });

  it('lists each entry once, in the collection’s chosen order', () => {
    const s = structuredClone(withEntries());
    // A hand-edited order may name an entry twice.
    s.collections.posts.settings.entryOrder = ['en_plans', 'en_launch', 'en_plans'];
    const titles = findContent(s, 'acme').filter((m) => m.field.entry?.collectionId === 'posts' && m.field.label === 'Title');
    expect(titles.map((m) => m.field.where)).toEqual(['Plans for Acme', 'Launching Acme Kilns']);
    expect(planReplace(s, titles, 'Birch').operations.map((o) => (o as { title?: string }).title)).toEqual([
      'Plans for Birch',
      'Launching Birch Kilns'
    ]);
  });

  it('keeps entries out of the review of the starter’s sample contact details', () => {
    const s = applyOperations(withEntries(), [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_launch',
        title: 'Mail hello@example.com',
        excerpt: 'Write to hello@example.com.'
      }
    ]).state;
    expect(findContent(s, 'hello@example.com').some((m) => m.field.entry)).toBe(true);
    const email = sampleContactMatches(s).find((g) => g.kind === 'email')!;
    expect(email.matches.some((m) => m.field.entry)).toBe(false);
  });

  it('finds words in entry text, drafts too, and replaces them keeping their formatting and links (#1850)', () => {
    const s = applyOperations(withEntries(), [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_launch',
        body: [
          'Read the **Driftglass Register 476** at [the Driftglass pier](https://example.com/driftglass).',
          '- Driftglass Register 476 entries'
        ]
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', body: 'A draft about Driftglass Register 476.' }
    ]).state;
    const ms = findContent(s, 'driftglass register 476');
    expect(ms.map((m) => [m.field.where, m.field.label, m.match, !!m.blocked])).toEqual([
      ['Launching Acme Kilns', 'Text', 'Driftglass Register 476', false],
      ['Launching Acme Kilns', 'Text', 'Driftglass Register 476', false],
      ['Plans for Acme', 'Text', 'Driftglass Register 476', false]
    ]);
    expect(ms[2].field.entry).toMatchObject({ collectionId: 'posts', entryId: 'en_plans', field: 'body', draft: true, synced: false });
    // Where the text's links go is searched too.
    expect(findContent(s, 'example.com/driftglass').map((m) => [m.kind, m.field.label])).toEqual([['link', 'Text']]);
    const { plan, after } = apply(s, ms, 'Tide Log 9');
    expect(plan.operations.map((o) => [o.type, (o as { entryId: string }).entryId])).toEqual([
      ['entry.update', 'en_launch'],
      ['entry.update', 'en_plans']
    ]);
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => c.after)).toEqual([
      'Read the Tide Log 9 at the Driftglass pier.',
      'Tide Log 9 entries',
      'A draft about Tide Log 9.'
    ]);
    expect(findContent(after, 'driftglass register 476')).toEqual([]);
    // The bold and the link stay as they were.
    const [para] = after.collections.posts.entries.en_launch.body as Array<{
      spans: Array<{ text: string; strong?: boolean; link?: LinkValue }>;
    }>;
    expect(para.spans.find((sp) => sp.text === 'Tide Log 9')).toMatchObject({ strong: true });
    expect(para.spans.find((sp) => sp.text === 'the Driftglass pier')?.link).toMatchObject({
      type: 'url',
      target: 'https://example.com/driftglass'
    });
    // A title and its text change in one edit.
    const withTitle = applyOperations(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', body: 'Acme plans.' }]).state;
    expect(
      findContent(s, 'acme')
        .filter((m) => m.field.entry?.entryId === 'en_plans')
        .map((m) => m.field.label)
    ).toEqual(['Title']);
    const titleAndBody = findContent(withTitle, 'acme').filter((m) => m.field.entry?.entryId === 'en_plans');
    expect(titleAndBody.map((m) => m.field.label)).toEqual(['Title', 'Text']);
    expect(planReplace(withTitle, titleAndBody, 'Birch').operations).toMatchObject([
      { type: 'entry.update', entryId: 'en_plans', title: 'Plans for Birch', body: [{ spans: [{ text: 'Birch plans.' }] }] }
    ]);
  });

  it('lists text a synced entry or a link edge holds as found, with why it is changed elsewhere (#1850)', () => {
    const s = structuredClone(
      applyOperations(withEntries(), [
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_launch',
          body: 'See the [Driftglass](https://example.com/) Register today.'
        },
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', body: 'Driftglass Register, synced.' }
      ]).state
    );
    s.collections.posts.settings.sourceId = 'airtable';
    const ms = findContent(s, 'driftglass register');
    expect(ms).toHaveLength(2);
    expect(ms.every((m) => m.blocked && /synced from an external source/.test(m.blocked))).toBe(true);
    s.collections.posts.settings.sourceId = undefined;
    const [edge, plain] = findContent(s, 'driftglass register');
    expect(edge.blocked).toBe('Part of this is a link and part is not. Change it in the writer.');
    expect(plain.blocked).toBeUndefined();
    expect(entryTarget(s, edge.field)).toEqual({ collectionId: 'posts', entryId: 'en_launch', field: 'body' });
    expect(contentTarget(s, edge.field, null)).toBeNull();
  });

  it('finds text the writer cannot show, but never writes it back (#1850)', () => {
    const s = structuredClone(withEntries());
    // A hand edit left a block the writer cannot read: writing the text back would lose it.
    s.collections.posts.entries.en_launch.body = [
      { type: 'p', spans: [{ text: 'Driftglass Register notes.' }] },
      { type: 'mystery', words: 'Kept' }
    ] as unknown as RichText;
    const [m] = findContent(s, 'driftglass register');
    expect(m.field.label).toBe('Text');
    expect(m.blocked).toMatch(/holds something the writer cannot show/);
    expect(planReplace(s, [m], 'Tide Log')).toMatchObject({ operations: [], skipped: 1 });
  });

  it('finds where links in entry text go to another entry, chosen in the writer (#1850)', () => {
    const s = applyOperations(withEntries(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', body: 'Read [our plans](entry:en_plans).' }
    ]).state;
    const route = s.collections.posts.entries.en_plans.slug;
    const [link] = findContent(s, route);
    expect(link).toMatchObject({
      kind: 'link',
      blocked: 'This goes to an entry of the site. Choose another destination for it in the writer.'
    });
    expect(link.field.entry?.entryId).toBe('en_launch');
    // The words of the link still change, and it still goes to the entry.
    const { after } = apply(s, findContent(s, 'our plans'), 'the plan');
    const [para] = after.collections.posts.entries.en_launch.body as Array<{ spans: Array<{ text: string; link?: LinkValue }> }>;
    expect(para.spans.find((sp) => sp.text === 'the plan')?.link).toMatchObject({ type: 'entry', target: 'en_plans' });
  });

  it('never writes back text that reading would tidy, and still finds words beside a damaged span (#1850)', () => {
    const s = structuredClone(withEntries());
    // A picture with no file the writer shows, but reading the text would drop it (and its caption) on the way back.
    s.collections.posts.entries.en_launch.body = [
      { type: 'p', spans: [{ text: 'Driftglass Register notes.' }] },
      { type: 'image', assetId: '', caption: 'Kept' }
    ] as unknown as RichText;
    // Damaged words in one paragraph hide neither another paragraph's words nor where its links go.
    s.collections.posts.entries.en_plans.body = [
      { type: 'p', spans: [{ text: 5 }] },
      { type: 'ul', items: [[{ text: 'A Driftglass Register', link: { type: 'url', target: 'https://example.com/held' } }]] }
    ] as unknown as RichText;
    const ms = findContent(s, 'driftglass register');
    expect(ms.map((m) => [m.field.where, m.blocked])).toEqual([
      ['Launching Acme Kilns', 'Replacing here would change more of this text than the match. Change it in the writer.'],
      ['Plans for Acme', expect.stringMatching(/holds something the writer cannot show/)]
    ]);
    expect(planReplace(s, ms, 'Tide Log')).toMatchObject({ operations: [], skipped: 2 });
    expect(findContent(s, 'example.com/held').map((m) => [m.kind, !!m.blocked])).toEqual([['link', true]]);
    // The writer shows the first, so it opens at its words; it cannot show the second.
    expect(ms.map((m) => entryTextAt(m))).toEqual([{ block: 0, start: 0, end: 19, words: 'Driftglass Register' }, undefined]);
    expect(ms.map((m) => !!m.field.entry?.unreadable)).toEqual([false, true]);
    // A synced source says so first.
    s.collections.posts.settings.sourceId = 'airtable';
    expect(findContent(s, 'driftglass register').every((m) => /synced from an external source/.test(m.blocked ?? ''))).toBe(true);
  });

  it('holds text the entry edit would refuse, so the rest of the batch still replaces (#1850)', () => {
    const s = structuredClone(
      applyOperations(withEntries(), [
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', body: 'Driftglass Register, fine.' }
      ]).state
    );
    // A picture no longer in the library: the edit refuses the whole text.
    s.collections.posts.entries.en_launch.body = [
      { type: 'p', spans: [{ text: 'Driftglass Register notes.' }] },
      { type: 'image', assetId: 'as_gone', alt: 'Gone' }
    ] as unknown as RichText;
    const ms = findContent(s, 'driftglass register');
    expect(ms.map((m) => m.field.where)).toEqual(['Launching Acme Kilns', 'Plans for Acme']);
    expect(ms[0].blocked).toMatch(/Change it in the writer\.$/);
    expect(ms[0].blocked).not.toMatch(/change more of this text/);
    expect(ms[1].blocked).toBeUndefined();
    const { plan } = apply(s, ms, 'Tide Log');
    expect(plan).toMatchObject({ skipped: 1, operations: [{ type: 'entry.update', entryId: 'en_plans' }] });
  });

  it('opens a match in entry text at its words, by paragraph or list item (#1850)', () => {
    const s = applyOperations(withEntries(), [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_launch',
        body: ['Intro.', '- one', '- Two Driftglass [link](https://example.com/driftglass)']
      }
    ]).state;
    const [words, dest] = [findContent(s, 'driftglass')[0], findContent(s, 'example.com/driftglass')[0]];
    expect(entryTextAt(words)).toEqual({ block: 1, item: 1, start: 4, end: 14, words: 'Driftglass' });
    // A destination opens at the words it is linked from.
    expect(entryTextAt(dest)).toEqual({ block: 1, item: 1, start: 15, end: 19, words: 'link' });
    // A link over several formatted spans opens at all of its words.
    const walk: LinkValue = { type: 'url', target: 'https://example.com/walk' };
    const formatted = applyOperations(s, [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_launch',
        body: [
          {
            type: 'p',
            spans: [
              { text: 'Walk the ' },
              { text: 'sea', link: walk },
              { text: 'glass', strong: true, link: walk },
              { text: ' path today.' }
            ]
          }
        ]
      }
    ]).state;
    expect(entryTextAt(findContent(formatted, 'example.com/walk')[0])).toEqual({ block: 0, start: 9, end: 17, words: 'seaglass' });
    // A title opens at the field, not at words.
    expect(entryTarget(s, findContent(s, 'launching')[0].field)).toMatchObject({ field: 'title' });
    expect(entryTextAt(findContent(s, 'launching')[0])).toBeUndefined();
  });

  it('changes where a link in entry text goes, keeping its words (#1850)', () => {
    const s = applyOperations(withEntries(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', body: 'See [the pier](https://old.example.com/pier).' }
    ]).state;
    const { after } = apply(s, findContent(s, 'old.example.com'), 'new.example.com');
    expect(after.collections.posts.entries.en_launch.body).toEqual([
      {
        type: 'p',
        spans: [{ text: 'See ' }, { text: 'the pier', link: { type: 'url', target: 'https://new.example.com/pier' } }, { text: '.' }]
      }
    ]);
  });

  it('finds an entry link by the whole address visitors use, its query too (#1850)', () => {
    const s = applyOperations(withEntries(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', body: 'Read [our plans](entry:en_plans).' }
    ]).state;
    const link = structuredClone(s);
    const [para] = link.collections.posts.entries.en_launch.body as Array<{ spans: Array<{ link?: LinkValue }> }>;
    para.spans.find((sp) => sp.link)!.link!.query = '?from=home';
    const route = entryRoute(link.collections.posts, link.collections.posts.entries.en_plans)!;
    expect(findContent(link, `${route}?from=home`).map((m) => m.kind)).toEqual(['link']);
  });

  it('finds entry text in a collection without entry pages (#1850)', () => {
    const s = structuredClone(
      applyOperations(withEntries(), [
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', body: 'Unpaged Driftglass words.' }
      ]).state
    );
    s.collections.posts.settings.pages = { detail: false, archive: false };
    expect(findContent(s, 'unpaged driftglass').map((m) => m.field.label)).toEqual(['Text']);
  });

  it('leaves out the text of entries whose collection shows none (#1850)', () => {
    const s = structuredClone(
      applyOperations(withEntries(), [
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_launch', body: 'Hidden Driftglass words.' }
      ]).state
    );
    expect(findContent(s, 'hidden driftglass')).toHaveLength(1);
    s.collections.posts.settings.hasBody = false;
    expect(findContent(s, 'hidden driftglass')).toEqual([]);
  });

  it('opens an entry’s title or excerpt in the writer, not the inspector, while the entry is there', () => {
    const s = withEntries();
    const m = findContent(s, 'thrown').find((x) => x.field.entry)!;
    expect(contentTarget(s, m.field, null)).toBeNull();
    expect(entryTarget(s, m.field)).toEqual({ collectionId: 'work', entryId: 'en_vase', field: 'excerpt' });
    const title = findContent(s, 'plans for').find((x) => x.field.entry)!;
    expect(entryTarget(s, title.field)).toEqual({ collectionId: 'posts', entryId: 'en_plans', field: 'title' });
    const gone = applyOperations(s, [{ type: 'entry.remove', collectionId: 'work', entryId: 'en_vase' }]).state;
    expect(entryTarget(gone, m.field)).toBeNull();
  });
});

describe('replacing in a session', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('changes a page and the shared footer in one step that undoes and redoes as one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-find-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, designed());
    const keep = (st: ProjectState) => JSON.parse(JSON.stringify({ site: st.site, pages: st.pages, components: st.components }));
    const before = keep(session.state);
    const plan = planReplace(session.state, findContent(session.state, 'hello@example.com'), 'books@example.org');
    expect(plan.error).toBeUndefined();
    expect(plan.operations.length).toBeGreaterThan(1);
    const r = await session.apply(
      { operations: plan.operations, expectedRevision: session.revision },
      { label: 'Replace “hello@example.com”' }
    );
    expect(r.ok).toBe(true);
    expect(findContent(session.state, 'hello@example.com')).toEqual([]);
    expect(findContent(session.state, 'books@example.org').map((m) => m.field.where)).toEqual([
      'Contact',
      'Contact',
      'Contact',
      'Footer',
      'Footer'
    ]);
    const done = keep(session.state);
    await session.undo();
    expect(keep(session.state)).toEqual(before);
    await session.redo();
    expect(keep(session.state)).toEqual(done);
  });

  it('changes a page and several entries in one step that undoes and redoes as one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-find-'));
    dirs.push(dir);
    const seeded = withSyncedWork();
    const page = pageAt(seeded, '/about/');
    const node: GraphNode = { id: 'n_acme', kind: 'text', tag: 'p', text: 'Acme makes kilns.' };
    page.nodes[node.id] = node;
    page.rootIds.push(node.id);
    const session = await ProjectSession.create(dir, seeded);
    const keep = (st: ProjectState) => JSON.parse(JSON.stringify({ pages: st.pages, collections: st.collections }));
    const before = keep(session.state);
    const plan = planReplace(session.state, findContent(session.state, 'acme'), 'Birch');
    expect(plan.error).toBeUndefined();
    expect(plan.operations.map((o) => o.type)).toEqual(['node.setContent', 'entry.update', 'entry.update']);
    const r = await session.apply({ operations: plan.operations, expectedRevision: session.revision }, { label: 'Replace “Acme”' });
    expect(r.ok).toBe(true);
    // Only the synced entry's matches are left, as they were.
    expect(findContent(session.state, 'acme').map((m) => m.field.entry?.collectionId)).toEqual(['work', 'work']);
    const done = keep(session.state);
    await session.undo();
    expect(keep(session.state)).toEqual(before);
    await session.redo();
    expect(keep(session.state)).toEqual(done);
  });
});

describe('structured records and collection layouts (#1906)', () => {
  /** A dealers collection with custom fields, a published record holding the words, and the words on both of its layouts. */
  function withDealers(): ProjectState {
    const s = structuredClone(
      applyOperations(fresh(), [
        {
          type: 'collection.create',
          collectionId: 'dealers',
          name: 'Authorized Dealers',
          kind: 'structured',
          fields: {
            showroom: { type: 'string', label: 'Showroom Address' },
            notes: { type: 'richtext', label: 'Listening Room Notes' },
            site: { type: 'link', label: 'Website' },
            seats: { type: 'number', label: 'Seats' }
          }
        },
        { type: 'entry.create', collectionId: 'dealers', entryId: 'en_north', title: 'North Dealer', draft: false }
      ]).state
    );
    const c = s.collections.dealers;
    c.entries.en_north.values = {
      showroom: 'LegacyBrand Showroom, 1 High St',
      notes: [{ type: 'p', spans: [{ text: 'Visit the LegacyBrand Showroom today.' }] }],
      site: { type: 'url', target: 'https://legacybrand.example/showroom' },
      seats: 12
    };
    c.settings.template.nodes.n_cta = { id: 'n_cta', kind: 'text', tag: 'p', text: 'Call the LegacyBrand Showroom.' };
    c.settings.template.rootIds.push('n_cta');
    c.settings.archiveTemplate = {
      rootIds: ['n_idx'],
      nodes: { n_idx: { id: 'n_idx', kind: 'text', tag: 'p', text: 'All LegacyBrand Showroom dealers.' } }
    };
    return s;
  }

  it('finds custom string, richtext and link fields of an entry, labelled by the field', () => {
    const s = withDealers();
    const ms = findContent(s, 'legacybrand').filter((m) => m.field.entry);
    expect(ms.map((m) => [m.field.label, m.field.entry!.field, m.field.entry!.valueName, m.kind])).toEqual([
      ['Showroom Address', 'value', 'showroom', 'text'],
      ['Listening Room Notes', 'value', 'notes', 'text'],
      ['Website', 'value', 'site', 'link']
    ]);
    expect(ms.every((m) => !m.blocked)).toBe(true);
    // It opens its entry at that field.
    expect(entryTarget(s, ms[1].field)).toEqual({ collectionId: 'dealers', entryId: 'en_north', field: 'body', valueName: 'notes' });
    // A number field holds no words.
    expect(contentFields(s).some((f) => f.entry?.valueName === 'seats')).toBe(false);
  });

  it('finds the words on a collection’s entry layout and archive layout, and opens them on the element', () => {
    const s = withDealers();
    const ms = findContent(s, 'legacybrand showroom').filter((m) => m.field.owner.kind === 'template' || m.field.owner.kind === 'archive');
    expect(ms.map((m) => [m.field.owner.kind, m.field.where, m.field.destination, m.blocked])).toEqual([
      [
        'template',
        'Authorized Dealers layout',
        { kind: 'element', owner: { kind: 'template', id: 'dealers' }, nodeId: 'n_cta' },
        undefined
      ],
      [
        'archive',
        'Authorized Dealers archive layout',
        { kind: 'element', owner: { kind: 'archive', id: 'dealers' }, nodeId: 'n_idx' },
        undefined
      ]
    ]);
    // A collection with no pages shows its layouts nowhere.
    s.collections.dealers.settings.pages = { detail: false, archive: false };
    expect(findContent(s, 'legacybrand').filter((m) => m.field.owner.kind === 'template' || m.field.owner.kind === 'archive')).toEqual([]);
  });

  it('replaces across the entry’s fields and both layouts in one batch', () => {
    const s = withDealers();
    const { plan, after } = apply(s, findContent(s, 'legacybrand'), 'Modern');
    expect(plan.operations.filter((o) => o.type === 'entry.update')).toHaveLength(1);
    expect(
      plan.operations
        .filter((o) => o.type === 'node.setContent')
        .map((o) => (o as { owner: { kind: string } }).owner.kind)
        .sort()
    ).toEqual(['archive', 'template']);
    const e = after.collections.dealers.entries.en_north;
    // The search is case-insensitive, so the address keeps its own spelling around the replaced words.
    expect(e.values).toMatchObject({
      showroom: 'Modern Showroom, 1 High St',
      site: { type: 'url', target: 'https://Modern.example/showroom' },
      seats: 12
    });
    expect(JSON.stringify(e.values.notes)).toContain('Visit the Modern Showroom today.');
    expect(after.collections.dealers.settings.template.nodes.n_cta).toMatchObject({ text: 'Call the Modern Showroom.' });
    expect(after.collections.dealers.settings.archiveTemplate!.nodes.n_idx).toMatchObject({ text: 'All Modern Showroom dealers.' });
    expect(findContent(after, 'legacybrand')).toEqual([]);
  });

  it('finds the default a custom field shows when the entry leaves it unset', () => {
    const s = withDealers();
    s.collections.dealers.settings.fields!.hours = { type: 'string', label: 'Opening hours', default: 'Open daily at LegacyBrand HQ' };
    const ms = findContent(s, 'legacybrand hq');
    expect(ms.map((m) => [m.field.label, m.field.entry?.valueName])).toEqual([['Opening hours', 'hours']]);
    const { after } = apply(s, ms, 'Modern HQ');
    expect(after.collections.dealers.entries.en_north.values.hours).toBe('Open daily at Modern HQ');
  });

  it('holds a synced collection’s custom fields as read-only', () => {
    const s = withDealers();
    s.collections.dealers.settings.sourceId = 'airtable';
    const ms = findContent(s, 'legacybrand').filter((m) => m.field.entry);
    expect(ms).toHaveLength(3);
    expect(ms.every((m) => /synced from an external source/.test(m.blocked ?? ''))).toBe(true);
  });

  it('leaves collection layouts out of the sample-contact audit, which reads what published pages show', () => {
    const s = withDealers();
    s.collections.dealers.settings.template.nodes.n_cta = {
      id: 'n_cta',
      kind: 'text',
      tag: 'p',
      text: 'Write to hello@example.com.'
    } as GraphNode;
    const before = sampleContactMatches(fresh());
    const withLayout = sampleContactMatches(s);
    expect(withLayout.flatMap((g) => g.matches).filter((m) => m.field.owner.kind === 'template')).toEqual([]);
    expect(withLayout.length).toBe(before.length);
  });
});

describe('the rows of an entry’s list field (#6407)', () => {
  const OLD = { words: '(555) 010-0142', dials: '+15550100142' };
  const row = (id: string, label: string, value: string, link: LinkValue) => ({ id, label, value, link });
  /** A plumber's services, each with a Call row and an Email row in its card. */
  function withServices(): ProjectState {
    const card = [
      row('i_call', 'Call', OLD.words, { type: 'tel', target: OLD.dials }),
      row('i_mail', 'Email', 'jobs@harbour.example', { type: 'email', target: 'jobs@harbour.example' })
    ];
    return applyOperations(fresh(), [
      {
        type: 'collection.create',
        collectionId: 'services',
        name: 'Services',
        kind: 'structured',
        fields: {
          card: {
            type: 'list',
            label: 'Card',
            itemLabel: 'Row',
            titleField: 'label',
            fields: {
              label: { type: 'string', label: 'Label' },
              value: { type: 'string', label: 'Value' },
              link: { type: 'link', label: 'Link' },
              note: { type: 'richtext', label: 'Note' },
              picture: { type: 'image', label: 'Picture' },
              count: { type: 'number', label: 'Count' }
            }
          }
        }
      },
      ...['en_leaks', 'en_boilers'].map((entryId) => ({
        type: 'entry.create' as const,
        collectionId: 'services',
        entryId,
        title: entryId === 'en_leaks' ? 'Leaking taps and pipes' : 'Boilers',
        draft: false,
        values: { card }
      }))
    ] as Parameters<typeof applyOperations>[1]).state;
  }
  const cardOf = (s: ProjectState, id = 'en_leaks') => s.collections.services.entries[id].values.card as unknown as ListItem[];
  const inEntries = (s: ProjectState, query: string) => findContent(s, query).filter((m) => m.field.entry);

  it('finds the words and the number a row dials, each by its entry, row and field, and opens it there', () => {
    const s = withServices();
    const words = inEntries(s, OLD.words);
    const dials = inEntries(s, OLD.dials);
    expect([...words, ...dials].map((m) => [m.field.section, m.field.where, m.field.label, m.kind, m.blocked])).toEqual([
      ['Services', 'Boilers', 'Card › Call › Value', 'text', undefined],
      ['Services', 'Leaking taps and pipes', 'Card › Call › Value', 'text', undefined],
      ['Services', 'Boilers', 'Card › Call › Link', 'link', undefined],
      ['Services', 'Leaking taps and pipes', 'Card › Call › Link', 'link', undefined]
    ]);
    expect(entryTarget(s, dials[1].field)).toEqual({
      collectionId: 'services',
      entryId: 'en_leaks',
      field: 'body',
      valueName: 'card',
      row: { id: 'i_call', cell: 'link' }
    });
    // Two rows, and two cells of one, are fields of their own.
    const keys = contentFields(s).map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('replaces the chosen matches in one edit of the entry, every other row and the order as they were', () => {
    const s = withServices();
    const [, words] = inEntries(s, OLD.words);
    const [, dials] = inEntries(s, OLD.dials);
    // The words alone leave where the row goes as it was, and the other way round.
    const worded = apply(s, [words], '(555) 010-0199');
    expect(cardOf(worded.after)[0]).toEqual({ ...cardOf(s)[0], value: '(555) 010-0199' });
    const dialled = apply(s, [dials], '+15550100199');
    expect(cardOf(dialled.after)[0]).toEqual({ ...cardOf(s)[0], link: { type: 'tel', target: '+15550100199' } });
    expect(dialled.plan.changes).toMatchObject([{ kind: 'link', before: `Phone ${OLD.dials}`, after: 'Phone +15550100199' }]);
    expect(dialled.plan.replaced).toEqual([dials.id]);
    for (const { after } of [worded, dialled]) {
      expect(cardOf(after)[1]).toEqual(cardOf(s)[1]);
      expect(after.collections.services.entries.en_boilers).toEqual(s.collections.services.entries.en_boilers);
    }
    // Two cells of one row change together, in one edit, and so do cells of two rows.
    const number = inEntries(s, '0142').filter((m) => m.field.entry!.entryId === 'en_leaks');
    const once = apply(s, number, '0199');
    expect(once.plan.operations).toHaveLength(1);
    expect(cardOf(once.after)).toEqual([
      { ...cardOf(s)[0], value: '(555) 010-0199', link: { type: 'tel', target: '+15550100199' } },
      cardOf(s)[1]
    ]);
    const both = inEntries(s, 'a').filter(
      (m) => m.field.entry!.entryId === 'en_leaks' && m.field.entry!.row?.cell === 'label' && m.match === 'a'
    );
    expect(both.map((m) => m.field.entry!.row!.id)).toEqual(['i_call', 'i_mail']);
    const { plan, after } = apply(s, both, 'o');
    expect(plan.operations).toHaveLength(1);
    expect(cardOf(after).map((r) => [r.id, r.label])).toEqual([
      ['i_call', 'Coll'],
      ['i_mail', 'Emoil']
    ]);
  });

  it('replaces the words and the link in a row’s rich text', () => {
    const s = applyOperations(withServices(), [
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_leaks',
        values: {
          card: [
            { ...cardOf(withServices())[0], note: `Or **call** [${OLD.words}](tel:${OLD.dials}) at night.` },
            cardOf(withServices())[1]
          ]
        }
      }
    ] as Parameters<typeof applyOperations>[1]).state;
    const note = (q: string) => inEntries(s, q).filter((m) => m.field.entry!.row?.cell === 'note');
    expect(note(OLD.words).map((m) => m.field.label)).toEqual(['Card › Call › Note']);
    const { after } = apply(s, note(OLD.dials), '+15550100199');
    expect(JSON.stringify(cardOf(after)[0].note)).toBe(JSON.stringify(cardOf(s)[0].note).replace(OLD.dials, '+15550100199'));
    expect(JSON.stringify(cardOf(apply(s, note(OLD.words), 'us').after)[0].note)).toContain('"text":"us"');
  });

  it('finds the words a row shows by its cell’s default, and gives the row its own when they are replaced', () => {
    const s = withServices();
    const field = s.collections.services.settings.fields!.card as Extract<PropSchema, { type: 'list' }>;
    (field.fields.value as { default: string }).default = 'Ask for Harbour';
    // As a hand edit can leave a row: without the cells it takes the defaults of.
    for (const r of cardOf(s)) if (r.id === 'i_mail') for (const cell of ['value', 'note', 'picture', 'count']) delete r[cell];
    const [m] = inEntries(s, 'ask for harbour');
    expect([m.field.label, m.blocked]).toEqual(['Card › Email › Value', undefined]);
    expect(cardOf(apply(s, [m], 'Ask for Pier').after).map((r) => r.value)).toEqual([OLD.words, 'Ask for Pier']);
  });

  it('finds the words of a list that can’t be stored again as it is, but leaves changing it to the writer', () => {
    const held = /change more of this list than the match\. Change it in the writer/;
    const damage: Array<[string, (rows: Array<Record<string, unknown>>) => unknown]> = [
      // The site passes over a row without an ID: stored again, it would be given one and show.
      ['a row with no ID', (rows) => rows.push({ label: 'Hidden' })],
      ['an ID used twice', (rows) => rows.push({ ...rows[0] })],
      ['a cell of another kind', (rows) => (rows[1].value = 5)],
      ['a picture marked with a word', (rows) => (rows[1].picture = { assetId: null, alt: '', decorative: 'yes' })],
      ['a cell the list does not have', (rows) => (rows[1].extra = 'Kept')]
    ];
    for (const [what, harm] of damage) {
      const s = withServices();
      harm(cardOf(s) as Array<Record<string, unknown>>);
      const ms = inEntries(s, OLD.dials);
      expect(
        ms.map((m) => [m.field.where, held.test(m.blocked ?? '')]),
        what
      ).toEqual([
        ['Boilers', false],
        ['Leaking taps and pipes', true]
      ]);
      // The rest of the batch still replaces, and the held list stays byte for byte.
      const { plan, after } = apply(s, ms, '+15550100199');
      expect(plan.skipped, what).toBe(1);
      expect(cardOf(after), what).toEqual(cardOf(s));
    }
  });

  it('holds a row’s text whose section heading the site leaves out, and not the row’s other cells', () => {
    const s = withServices();
    cardOf(s)[0].note = [
      { type: 'h2', spans: [{ text: 'Night line' }] },
      { type: 'p', spans: [{ text: 'Night calls.' }] }
    ];
    expect(inEntries(s, 'night line')).toEqual([]);
    expect(inEntries(s, 'night calls').map((m) => !!m.blocked)).toEqual([true]);
    const { after } = apply(s, inEntries(s, OLD.dials), '+15550100199');
    expect(cardOf(after)[0].note).toEqual(cardOf(s)[0].note);
  });

  it('keeps a synced collection’s rows read-only', () => {
    const s = withServices();
    s.collections.services.settings.sourceId = 'airtable';
    const ms = [...inEntries(s, OLD.words), ...inEntries(s, OLD.dials)];
    expect(ms).toHaveLength(4);
    expect(ms.every((m) => /synced from an external source/.test(m.blocked ?? ''))).toBe(true);
    expect(planReplace(s, ms, 'x')).toMatchObject({ operations: [], skipped: 4 });
  });

  it('refuses a number the project would refuse before anything is changed', () => {
    const s = withServices();
    expect(planReplace(s, inEntries(s, OLD.dials), 'nobody')).toMatchObject({ operations: [], error: expect.stringMatching(/Link/) });
  });
});
