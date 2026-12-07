/**
 * The header notice's end date (#2136): an optional last day for a temporary notice (a closure, holiday hours, an
 * event). The website keeps showing the notice; once the day has passed, Project health and the Export dialog say so
 * and lead to the End date in the header's Notice settings, for each version of the header the website shows.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState, StringProp } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizePropSchema } from '@engine/schema';
import { HEADER_NOTICE_END, HEADER_NOTICE_EXPIRED, expiredHeaderNotices } from '@generator/checks';
import { generateProject } from '@generator/index';
import { propsJsonSchema } from '@agent/propschema';
import { destinationForDiagnostic, destinationLabel } from '../../src/renderer/src/lib/destinations';
import { healthDiagnostics } from '../../src/renderer/src/lib/sample-review';

const TODAY = '2026-01-03';
const NOTICE = 'Holiday closure: closed 24 Dec 2025 to 2 Jan 2026';
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const headerId = (s: ProjectState) => s.site.shell.header.rootIds[0];
const header = (s: ProjectState) => s.site.shell.header.nodes[headerId(s)] as InstanceNode;
const setHeader = (s: ProjectState, props: Record<string, unknown>, nodeId = headerId(s)) =>
  run(
    s,
    ...Object.entries(props).map(([prop, value]): EditOperation => ({
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId,
      prop,
      value
    }))
  );
const fresh = () => createStarterState('business', 'Harbour', false);
const ended = (s: ProjectState, today = TODAY) => expiredHeaderNotices(s, today);

describe('the header notice’s end date (#2136)', () => {
  it('is an optional date in the header’s Notice settings, empty by default', () => {
    const s = fresh();
    const schema = s.components[header(s).definitionId].properties[HEADER_NOTICE_END] as StringProp;
    expect(schema).toMatchObject({ type: 'string', format: 'date', default: '', group: 'Notice', label: 'End date' });
    expect(ended(setHeader(s, { notice: NOTICE }))).toEqual([]);
  });

  it('takes a calendar day or nothing, and refuses anything else', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    expect(header(s).props.noticeEndDate).toBe('2026-01-02');
    expect(header(setHeader(s, { noticeEndDate: '' })).props.noticeEndDate).toBe('');
    for (const bad of ['2 Jan 2026', '2026-02-30', '2026-1-2', 'soon'])
      expect(() => setHeader(s, { noticeEndDate: bad }), bad).toThrow(/YYYY-MM-DD/);
  });

  it('warns once the last day has passed, not on it or before it', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    const found = ended(s);
    expect(found).toEqual([
      {
        severity: 'warning',
        code: HEADER_NOTICE_EXPIRED,
        message:
          'Header: the notice “Holiday closure: closed 24 Dec 2025 to 2 Jan 2026” ended on 2026-01-02, but the website still shows it. Update or clear the notice, or change its end date.',
        owner: { kind: 'shell', id: 'header' },
        nodeId: headerId(s),
        at: { prop: HEADER_NOTICE_END }
      }
    ]);
    expect(ended(s, '2026-01-02')).toEqual([]);
    expect(ended(s, '2025-12-24')).toEqual([]);
    // Next year's date is later, however the days compare.
    expect(ended(setHeader(s, { noticeEndDate: '2026-12-01' }), '2026-01-10')).toEqual([]);
  });

  it('says nothing about a notice the website does not show', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    // Cleared, or only spaces: no notice, link and all.
    expect(ended(setHeader(s, { notice: '   ' }))).toEqual([]);
    // Hidden at every size.
    const hidden = structuredClone(s);
    header(hidden).styles = { base: { hidden: true } };
    expect(ended(hidden)).toEqual([]);
    // Hidden on phones only, it still shows on larger screens.
    const phones = structuredClone(s);
    header(phones).styles = { phone: { hidden: true } };
    expect(ended(phones).map((d) => d.nodeId)).toEqual([headerId(s)]);
    // No page shows the header.
    const none = run(s, ...s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, showHeader: false })));
    expect(ended(none)).toEqual([]);
  });

  it('warns for each language’s own header version the website shows, naming its language', () => {
    const r = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_fr', title: 'Accueil', route: '/fr/' },
      { type: 'page.update', pageId: 'pg_fr', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    ]);
    const fr = (r.results[2] as { nodeIds: string[] }).nodeIds[0];
    const shared = r.state.site.shell.header.rootIds.find((id) => id !== fr)!;
    let s = setHeader(r.state, { notice: 'Fermé jusqu’au 2 janvier', noticeEndDate: '2026-01-02' }, fr);
    s = setHeader(s, { notice: NOTICE, noticeEndDate: '2026-06-30' }, shared);
    // Only the French version has ended: the shared one runs on.
    const found = ended(s);
    expect(found.map((d) => [d.nodeId, d.message.split(':')[0]])).toEqual([[fr, 'Header (French)']]);
    // Both, once the shared one has ended too.
    expect(
      ended(s, '2026-07-01')
        .map((d) => d.nodeId)
        .sort()
    ).toEqual([fr, shared].sort());
    // A version only a draft page shows is not on the website.
    expect(ended(run(s, { type: 'page.update', pageId: 'pg_fr', draft: true } as EditOperation))).toEqual([]);
  });

  it('leads Project health and the Export dialog to the End date of that header version', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    const [d] = ended(s);
    const to = destinationForDiagnostic(s, d);
    expect(to).toEqual({ kind: 'prop', owner: { kind: 'shell', id: 'header' }, nodeId: headerId(s), prop: HEADER_NOTICE_END });
    expect(destinationLabel(to!)).toBe('Go to field');
  });

  it('is listed with what Project health lists, on the day it is due', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    const none: [] = [];
    const before = healthDiagnostics(s, none, none, '2026-01-02');
    expect(before.some((d) => d.code === HEADER_NOTICE_EXPIRED)).toBe(false);
    // The editor left open overnight: the next day's list has it.
    const after = healthDiagnostics(s, none, none, TODAY);
    expect(after.filter((d) => d.code === HEADER_NOTICE_EXPIRED).map((d) => d.nodeId)).toEqual([headerId(s)]);
    expect(healthDiagnostics(s, none, none, TODAY)).toBe(after);
  });

  it('is worked out again for a change to anything but a page’s content, and kept as it was for one', () => {
    let s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2026-01-02' });
    const none: [] = [];
    const notices = (state: ProjectState, today = TODAY) => {
      const listed = healthDiagnostics(state, none, none, today).filter((d) => d.code === HEADER_NOTICE_EXPIRED);
      expect(listed).toEqual(ended(state, today));
      return listed;
    };
    const first = notices(s);
    expect(first).toHaveLength(1);
    // A page's words change: the very notice found before.
    const home = s.pages[s.site.homePageId];
    const placed = Object.values(home.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && Object.values(n.props).some((v) => typeof v === 'string')
    )!;
    const prop = Object.entries(placed.props).find(([, v]) => typeof v === 'string')![0];
    s = run(s, { type: 'instance.setProp', owner: { kind: 'page', id: home.id }, nodeId: placed.id, prop, value: 'New words' });
    expect(notices(s)[0]).toBe(first[0]);
    // The header's end date moves on, a day passes, or every page that shows the header hides it: worked out again.
    expect(notices(setHeader(s, { noticeEndDate: '2026-01-05' }))).toEqual([]);
    expect(notices(s, '2026-01-02')).toEqual([]);
    const hidden = run(s, ...s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, showHeader: false })));
    expect(notices(hidden)).toEqual(ended(hidden));
    expect(notices(s)).toEqual(first);
  });

  it('leaves the notice on the website past its end date', () => {
    const s = setHeader(fresh(), { notice: NOTICE, noticeEndDate: '2020-01-01' });
    const files = generateProject(s);
    const layout = [...files].find(([path, body]) => path.endsWith('.svelte') && String(body).includes(NOTICE));
    expect(layout, 'the notice is still written into the site').toBeDefined();
  });
});

describe('a text property’s date format', () => {
  const state = fresh();

  it('is kept on a property schema, and nothing but date is accepted', () => {
    expect(normalizePropSchema({ type: 'string', label: 'Ends', format: 'date' }, state, 'ends')).toMatchObject({
      type: 'string',
      format: 'date',
      default: ''
    });
    expect(() => normalizePropSchema({ type: 'string', label: 'Ends', format: 'email' }, state, 'ends')).toThrow(/format must be date/);
  });

  it('is not a collection field’s: a date there is a field of type date', () => {
    expect(() =>
      run(state, {
        type: 'collection.create',
        collectionId: 'events',
        name: 'Events',
        kind: 'structured',
        pages: { detail: true, archive: false },
        route: '/events/',
        fields: { ends: { type: 'string', label: 'Ends', format: 'date' } }
      } as EditOperation)
    ).toThrow(/a field of type date, not a text format/);
  });

  it('tells the AI the date’s shape', () => {
    const def = state.components[header(state).definitionId];
    const schemas = propsJsonSchema(def) as { properties: Record<string, { description?: string; maxLength?: number }> };
    expect(schemas.properties.noticeEndDate).toMatchObject({ type: 'string', maxLength: 10 });
    expect(schemas.properties.noticeEndDate.description).toContain('YYYY-MM-DD, or "" for none');
  });
});
