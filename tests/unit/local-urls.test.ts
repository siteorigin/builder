/**
 * Code component properties that point at this computer (#3042): a development server or mock API left in a placement's
 * value or the component's default is compiled into the published website, where it fails for every visitor. Project
 * health and the Publish dialog's checks both name the placement and property, lead to its field, and never stop an
 * export.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { LOCAL_URL_CODE, blocksSaving, stopsExportOnly, validateState } from '@pipeline/validate';
import { localAddressIn } from '@shared/local-address';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { publishChecksText } from '@shared/export-summary';

/* eslint-disable @typescript-eslint/no-explicit-any -- the renderer's store is loaded untyped, as other node tests load it, so its DOM types stay out of this project. */
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
let readiness: {
  websiteReadiness: (
    s: ProjectState,
    today: string
  ) => { localUrlNotes: unknown[]; samples: Array<{ value: string }>; [k: string]: unknown };
  contentFacts: (r: unknown, kept: string[]) => Record<string, unknown> & { localUrls: number };
  publishStops: (f: Record<string, unknown>) => Array<{ at: string; kind: string }>;
};
beforeAll(async () => {
  readiness = await load('../../src/renderer/src/lib/publish-readiness');
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const found = (s: ProjectState) => validateState(s).filter((d) => d.code === LOCAL_URL_CODE);
const MOCK = 'http://127.0.0.1:63554/static/hours-and-specials.json';

/** A business site with an Opening hours code component (an API URL and a Menu link) placed on Home as `n_hours`. */
function site(defaultUrl = ''): { s: ProjectState; defId: string; home: string } {
  const start = createStarterState('business', 'Riverside Studio', false);
  const c = applyOperations(start, [
    {
      type: 'component.createCode',
      name: 'Opening hours',
      source: '<script>let { apiUrl, menu } = $props();</script>\n<p>{apiUrl}</p>\n',
      properties: {
        apiUrl: { type: 'string', label: 'API URL', default: defaultUrl },
        menu: { type: 'link', label: 'Menu', default: { type: 'none', target: '' } }
      }
    }
  ]);
  const defId = c.results[0].definitionId as string;
  const home = start.site.homePageId;
  return {
    s: run(c.state, { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, definitionId: defId, newNodeId: 'n_hours' }),
    defId,
    home
  };
}

describe('localAddressIn', () => {
  it.each([
    [MOCK, '127.0.0.1'],
    ['http://localhost:5173/api', 'localhost'],
    ['https://0.0.0.0:8080', '0.0.0.0'],
    ['http://[::1]:3000/hours', '[::1]'],
    ['ws://127.1.2.3/live', '127.1.2.3'],
    ['http://api.localhost/x', 'api.localhost'],
    ['{"source":"http://LOCALHOST:3000/data.json"}', 'localhost'],
    ['Data from http://localhost:3000/hours, refreshed hourly', 'localhost'],
    ['localhost:3000/api', 'localhost'],
    ['127.0.0.1:8000', '127.0.0.1'],
    ['[::1]:3000', '[::1]'],
    ['//localhost:3000/data', 'localhost'],
    ['See (http://localhost:8080).', 'localhost'],
    ['See http://[::1].', '[::1]'],
    ['http://LOCALHOST./x', 'localhost.'],
    ['//localhost:3000/my folder', 'localhost'],
    ['http://localhost:3000/my folder/data.json', 'localhost'],
    ['localhost.:3000/api', 'localhost.'],
    ['dev_box.localhost:3000/api', 'dev_box.localhost'],
    ['http://localhost:8080).', 'localhost'],
    ['See https://example.org/docs then http://localhost:3000/', 'localhost']
  ])('finds the local host in %s', (text, host) => expect(localAddressIn(text)).toBe(host));

  it.each([
    'https://api.example.org/hours.json',
    // One address read whole: its user name and query are not where it goes.
    'https://localhost:63554@api.example.org/docs?example=http://127.0.0.1:8000',
    'https://localhost.example.org/',
    'http://notlocalhost:3000/',
    'The demo runs on localhost during development',
    'Version 127.0.0.1',
    'Open 9:30 to 17:00',
    // Times and ratios are not a host and port.
    '0:30',
    '00:00',
    '0:8080',
    // A value that is one address goes where that address goes, whatever its query names.
    '//example.test/?next=http://localhost:80',
    'https://example.test/?next=http://localhost:80',
    ''
  ])('finds none in %j', (text) => expect(localAddressIn(text)).toBeNull());
});

describe('code component properties with a local address', () => {
  it('are a warning in Project health that names the placement and property and leads to its field, never stopping a save or an export', () => {
    const { s: start, home } = site();
    const s = run(start, { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: 'n_hours', prop: 'apiUrl', value: MOCK });
    const [d, ...more] = found(s);
    expect(more).toEqual([]);
    expect(d).toMatchObject({ severity: 'warning', owner: { kind: 'page', id: home }, nodeId: 'n_hours', at: { prop: 'apiUrl' } });
    expect(d.message).toBe(
      `${s.pages[home].title}: the “API URL” of Opening hours uses the local address 127.0.0.1, which only this computer can reach, so it fails for every visitor to the website. Change it to a public address, or leave it for a local test.`
    );
    expect(blocksSaving(d)).toBe(false);
    expect(stopsExportOnly(d)).toBe(false);
    expect(destinationForDiagnostic(s, d)).toEqual({ kind: 'prop', owner: { kind: 'page', id: home }, nodeId: 'n_hours', prop: 'apiUrl' });
    // A public address clears it.
    expect(
      found(
        run(s, {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home },
          nodeId: 'n_hours',
          prop: 'apiUrl',
          value: 'https://api.example.org/hours.json'
        })
      )
    ).toEqual([]);
  });

  it('read a placement’s value left empty (null) as the generator does: the component’s default', () => {
    const { s, home } = site('http://localhost:4000/hours');
    const cleared = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home },
      nodeId: 'n_hours',
      prop: 'apiUrl',
      value: 'https://api.example.org/'
    });
    expect(found(cleared)).toEqual([]);
    const withNull = structuredClone(cleared);
    (withNull.pages[home].nodes.n_hours as InstanceNode).props.apiUrl = null;
    expect(found(withNull).map((d) => d.message)).toEqual([
      expect.stringContaining('keeps the component’s default, which uses the local address localhost,')
    ]);
    // An empty text is the placement's own, and the default does not show.
    expect(
      found(run(s, { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: 'n_hours', prop: 'apiUrl', value: '' }))
    ).toEqual([]);
  });

  it('judge a web address link by where it goes alone', () => {
    const { s, home } = site();
    const link = (target: string) =>
      found(
        run(s, {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home },
          nodeId: 'n_hours',
          prop: 'menu',
          value: { type: 'url', target }
        })
      );
    expect(link('http://0.0.0.0:3000/menu')).toHaveLength(1);
    expect(link('https://example.test/?next=http://localhost:80')).toEqual([]);
    // Edited by hand into a link the website writes no address for: none goes out.
    const ftp = structuredClone(s);
    (ftp.pages[home].nodes.n_hours as InstanceNode).props.menu = { type: 'url', target: 'ftp://localhost/menu' };
    expect(found(ftp)).toEqual([]);
  });

  it('include a placement inside a project component’s design the website places, leading to its field there', () => {
    const { s: start, home } = site();
    const page = { kind: 'page' as const, id: home };
    const wrapped = applyOperations(run(start, { type: 'instance.setProp', owner: page, nodeId: 'n_hours', prop: 'apiUrl', value: MOCK }), [
      { type: 'component.createFromNode', owner: page, nodeId: 'n_hours', name: 'Visit panel' }
    ]);
    const panelId = wrapped.results[0].definitionId as string;
    const s = wrapped.state;
    const ds = found(s);
    expect(ds).toHaveLength(1);
    const [d] = ds;
    expect(d.owner).toEqual({ kind: 'component', id: panelId });
    expect(d.message.startsWith('Visit panel: the “API URL” of Opening hours uses the local address 127.0.0.1,')).toBe(true);
    expect(destinationForDiagnostic(s, d)).toEqual({
      kind: 'prop',
      owner: { kind: 'component', id: panelId },
      nodeId: d.nodeId,
      prop: 'apiUrl'
    });
  });

  it('include a web address link and a default each placement keeps, told apart by property', () => {
    const { s: start, home } = site('http://localhost:4000/hours');
    const s = run(start, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home },
      nodeId: 'n_hours',
      prop: 'menu',
      value: { type: 'url', target: 'http://[::1]:3000/menu' }
    });
    const ds = found(s);
    expect(ds.map((d) => [d.at?.prop, d.site])).toEqual([
      ['apiUrl', JSON.stringify(['n_hours', 'apiUrl'])],
      ['menu', JSON.stringify(['n_hours', 'menu'])]
    ]);
    expect(ds[0].message).toContain('“API URL” of Opening hours keeps the component’s default, which uses the local address localhost,');
    expect(ds[1].message).toContain('“Menu” of Opening hours uses the local address [::1],');
    // The placement's own public address replaces the default.
    expect(
      found(
        run(s, {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home },
          nodeId: 'n_hours',
          prop: 'apiUrl',
          value: 'https://api.example.org/'
        })
      ).map((d) => d.at?.prop)
    ).toEqual(['menu']);
  });

  it('leave out what the website does not publish: a draft page, and a component placed nowhere', () => {
    const { s: start, home, defId } = site(MOCK);
    const soon = { kind: 'page' as const, id: 'pg_soon' };
    const s = run(
      start,
      { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon', draft: true },
      { type: 'node.insert', owner: soon, parentId: null, definitionId: defId, newNodeId: 'n_soon' }
    );
    expect(found(s).map((d) => d.owner)).toEqual([{ kind: 'page', id: home }]);
    // Only on the draft: the website places it nowhere.
    expect(found(run(s, { type: 'node.remove', owner: { kind: 'page', id: home }, nodeId: 'n_hours' }))).toEqual([]);
    // Published, the draft's placement is found too.
    expect(found(run(s, { type: 'page.update', pageId: 'pg_soon', draft: false })).map((d) => d.owner)).toEqual([
      { kind: 'page', id: home },
      soon
    ]);
  });

  it('are listed in the Publish dialog’s checks to review, each leading to its field, and stop nothing', () => {
    const { s, home } = site(MOCK);
    const ready = readiness.websiteReadiness(s, '2026-12-02');
    expect(ready.localUrlNotes).toEqual([
      { message: found(s)[0].message, destination: { kind: 'prop', owner: { kind: 'page', id: home }, nodeId: 'n_hours', prop: 'apiUrl' } }
    ]);
    const facts = readiness.contentFacts(
      { ...ready, sourceSyncs: [] },
      ready.samples.map((g) => g.value)
    );
    expect(facts.localUrls).toBe(1);
    const stops = readiness.publishStops({ readOnly: false, aiBusy: false, heldBack: false, toolsSettingUp: false, ...facts });
    expect(stops).toContainEqual({ at: 'local-urls', kind: 'review' });
    expect(stops.some((x) => x.kind === 'blocker')).toBe(false);
    // The holding page alone goes out while Coming soon is on: nothing of the site's code components is published.
    expect(readiness.contentFacts({ ...ready, held: 'coming-soon', sourceSyncs: [] }, []).localUrls).toBe(0);
    // A public site: nothing to review.
    const clean = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home },
      nodeId: 'n_hours',
      prop: 'apiUrl',
      value: 'https://api.example.org/'
    });
    const none = readiness.websiteReadiness(clean, '2026-12-02');
    expect(none.localUrlNotes).toEqual([]);
    expect(
      readiness
        .publishStops({
          readOnly: false,
          aiBusy: false,
          heldBack: false,
          toolsSettingUp: false,
          ...readiness.contentFacts({ ...none, sourceSyncs: [] }, [])
        })
        .some((x) => x.at === 'local-urls')
    ).toBe(false);
    expect(
      publishChecksText({
        forms: 0,
        sampleContacts: [],
        search: false,
        localUrls: 1,
        notices: 0,
        sourceSyncs: 0,
        tasks: 0,
        problems: 0,
        warnings: 0,
        seo: 0,
        other: 0,
        samples: 0
      }).lead
    ).toBe('1 code component setting uses a local address visitors can’t reach.');
    expect(
      publishChecksText({
        forms: 0,
        sampleContacts: [],
        search: false,
        localUrls: 2,
        notices: 0,
        sourceSyncs: 0,
        tasks: 0,
        problems: 0,
        warnings: 0,
        seo: 0,
        other: 0,
        samples: 0
      }).lead
    ).toBe('2 code component settings use local addresses visitors can’t reach.');
  });
});
