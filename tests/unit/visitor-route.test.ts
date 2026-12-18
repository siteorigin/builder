/**
 * The editor's side of Get started's route to the site's form (#5878): a practice send in Preview kept as a rehearsal
 * for the page it was on, what the live site sends to noted while the host is up to date, the owner's word that a real
 * one arrived kept for the destination it went through, all for the opening they happened in, and kept in its
 * workspace file. The editor itself sends nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ExportedForms, FirstStepsOutcome, FirstStepsRecord, VisitorActionRecord } from '@shared/first-steps';
import type { PreviewAt, VisitorHost, VisitorRoute } from '@pipeline/visitor-action';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { firstStepsStart } from '@shared/first-steps';
import { exportedPrints } from '@pipeline/visitor-action';

const saved: unknown[] = [];
vi.stubGlobal('window', {
  builder: {
    project: {
      saveLocalState: async (state: unknown) => void saved.push(state),
      apply: () => new Promise(() => undefined)
    }
  },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface EditorState {
  snapshot: ProjectSnapshot | null;
  firstSteps: FirstStepsRecord | null;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
};
// Typed here, not by importing the module, so the type check's node project never takes in the renderer.
const lib = (await load('../../src/renderer/src/lib/visitor-route')) as {
  visitorHostOf: (snap: Pick<ProjectSnapshot, 'publishStatus'> | null | undefined) => VisitorHost | null;
  routeFor: (
    state: ProjectState,
    record: VisitorActionRecord | undefined,
    outcome: FirstStepsOutcome | undefined,
    host: VisitorHost | null,
    exported: ExportedForms | undefined
  ) => VisitorRoute;
  currentRoute: () => VisitorRoute | null;
  updateVisitor: (patch: Partial<VisitorActionRecord>) => void;
  noteFormPractised: (opening: string | undefined, at: PreviewAt | null) => void;
  noteLiveDestinations: () => void;
  confirmVisitorAction: (opening: string | undefined, print: string) => { undo: () => void } | null;
};

const OPENING = 'opening#1';
const QUOTES = { provider: 'endpoint', endpoint: 'https://forms.example.com/f/quotes' };

/** A site with a quote form on its Quote page, with `props`. */
function site(props: Record<string, unknown>): { state: ProjectState; nodeId: string } {
  const state = applyOperations(createStarterState('blank', 'Harbour Plumbing', false), [
    { type: 'page.create', pageId: 'pg_quote', title: 'Quote', route: '/quote/' }
  ]).state;
  const def = state.components[installComponent(state, 'contact.form')];
  const node = makeInstance(def, props);
  state.pages.pg_quote.nodes[node.id] = node;
  state.pages.pg_quote.rootIds.push(node.id);
  return { state, nodeId: node.id };
}

function open(state: ProjectState, publishStatus: ProjectSnapshot['publishStatus'] = null) {
  store.setState({
    snapshot: { state, revision: 1, workspaceKey: OPENING, publishStatus } as unknown as ProjectSnapshot,
    firstSteps: { start: firstStepsStart(state, [], {}) }
  });
}

const visitor = () => store.getState().firstSteps?.visitor;

describe('the editor’s record of the form’s route (#5878)', () => {
  beforeEach(() => {
    saved.length = 0;
    store.setState({ snapshot: null, firstSteps: null });
  });

  it('keeps a practice send as a rehearsal only on a page that shows the form, once it can send', () => {
    const unset = site({});
    open(unset.state);
    lib.noteFormPractised(OPENING, { pageId: 'pg_quote' });
    expect(visitor()?.rehearsed).toBeUndefined();

    const { state } = site(QUOTES);
    open(state);
    lib.noteFormPractised(OPENING, { pageId: state.site.homePageId });
    lib.noteFormPractised(OPENING, null);
    expect(visitor()?.rehearsed).toBeUndefined();
    // Another opening's practice is none of this one's.
    lib.noteFormPractised('opening#2', { pageId: 'pg_quote' });
    expect(visitor()?.rehearsed).toBeUndefined();
    lib.noteFormPractised(OPENING, { pageId: 'pg_quote' });
    expect(visitor()?.rehearsed).toBe(lib.currentRoute()!.print);
    expect(lib.currentRoute()!.stage).toBe('rehearsed');
    // Kept in the project's workspace file, the only thing the editor sends anywhere.
    expect(saved.at(-1)).toEqual({ firstSteps: store.getState().firstSteps });
  });

  it('keeps the owner’s word for the destination it went through, only while the live site sends there, with an Undo', () => {
    const unset = site({});
    open(unset.state);
    expect(lib.confirmVisitorAction(OPENING, '[]')).toBeNull();
    expect(visitor()?.confirmed).toBeUndefined();

    const { state, nodeId } = site(QUOTES);
    const url = 'https://harbour-plumbing.example.net/';
    const status = (s: 'live' | 'changes') => ({ hostTarget: { provider: 'netlify', url, state: s } }) as ProjectSnapshot['publishStatus'];
    open(state, status('changes'));
    const [dest] = lib.currentRoute()!.places.map((p) => p.print);
    // The live site was never seen up to date: a test now could go somewhere else.
    expect(lib.currentRoute()!.stage).toBe('unpublished');
    expect(lib.confirmVisitorAction(OPENING, dest)).toBeNull();
    // Up to date: what the forms send to now is what the live site has.
    store.setState({ snapshot: { ...store.getState().snapshot!, publishStatus: status('live') } });
    lib.noteLiveDestinations();
    expect(visitor()?.live).toEqual({ contact: lib.currentRoute()!.print });
    expect(lib.currentRoute()!.stage).toBe('live');
    expect(lib.confirmVisitorAction('opening#2', dest)).toBeNull();
    // A destination none of the forms has is not confirmed.
    expect(lib.confirmVisitorAction(OPENING, '["contact","endpoint","https://elsewhere.example.com/"]')).toBeNull();
    const done = lib.confirmVisitorAction(OPENING, dest);
    expect(done).toEqual({ undo: expect.any(Function) });
    expect(Object.keys(visitor()?.confirmed ?? {})).toEqual([dest]);
    expect(lib.currentRoute()!.stage).toBe('confirmed');

    // Where it sends changed, and isn't published: the live site still sends to the old endpoint.
    const moved = structuredClone(state);
    const node = moved.pages.pg_quote.nodes[nodeId];
    if (node.kind !== 'instance') throw new Error('the quote form is a placement');
    node.props.endpoint = 'https://forms.example.com/f/new-quotes';
    store.setState({ snapshot: { ...store.getState().snapshot!, state: moved, publishStatus: status('changes') } });
    lib.noteLiveDestinations();
    expect(lib.currentRoute()!.stage).toBe('unpublished');
    // Published: a fresh test is asked for.
    store.setState({ snapshot: { ...store.getState().snapshot!, publishStatus: status('live') } });
    lib.noteLiveDestinations();
    expect(lib.currentRoute()!.stage).toBe('changed');

    // Undo takes back that confirmation alone, keeping one made since; then nothing is left.
    lib.updateVisitor({ confirmed: { ...visitor()?.confirmed, '["contact","web3forms","k"]': '2026-12-14T09:05:00.000Z' } });
    done!.undo();
    expect(Object.keys(visitor()?.confirmed ?? {})).toEqual(['["contact","web3forms","k"]']);
    lib.updateVisitor({ confirmed: undefined });
    expect('confirmed' in visitor()!).toBe(false);
  });

  it('takes no word of an arrival while the exported files send elsewhere, and takes it once exported again (#6859)', () => {
    const { state } = site(QUOTES);
    open(state);
    store.setState({ firstSteps: { ...store.getState().firstSteps!, online: true, outcome: 'exported' } });
    const exported = (exportedForms: ExportedForms) => store.setState({ snapshot: { ...store.getState().snapshot!, exportedForms } });
    exported(exportedPrints(site({ ...QUOTES, endpoint: 'https://forms.example.com/f/old' }).state));
    const [dest] = lib.currentRoute()!.places.map((p) => p.print);
    expect(lib.currentRoute()!.stage).toBe('unexported');
    expect(lib.confirmVisitorAction(OPENING, dest)).toBeNull();
    exported(exportedPrints(state));
    expect(lib.currentRoute()!.stage).toBe('exported');
    expect(lib.confirmVisitorAction(OPENING, dest)).not.toBeNull();
    expect(lib.currentRoute()!.stage).toBe('confirmed');
  });

  it('works the route out again for an export that shows the same footer form on another page (#6859)', () => {
    const state = createStarterState('blank', 'Harbour Plumbing', false);
    const form = makeInstance(state.components[installComponent(state, 'contact.form')], QUOTES);
    state.site.shell.footer.nodes[form.id] = form;
    state.site.shell.footer.rootIds.push(form.id);
    const files = exportedPrints(state);
    expect(files.reach).toEqual([`footer:${form.id}:/`]);
    expect(lib.routeFor(state, undefined, 'exported', null, files).stage).toBe('exported');
    expect(lib.routeFor(state, undefined, 'exported', null, { ...files, reach: [`footer:${form.id}:/about/`] }).stage).toBe('unexported');
  });

  it('works the route out again once a scheduled entry’s time comes, whose form the exported files don’t have (#6859)', () => {
    const { state: quotes } = site(QUOTES);
    const state = applyOperations(quotes, [
      { type: 'collection.create', collectionId: 'jobs', name: 'Jobs' },
      { type: 'entry.create', collectionId: 'jobs', entryId: 'en_job1', title: 'A new boiler', draft: false }
    ]).state;
    const form = makeInstance(state.components[installComponent(state, 'contact.form')], QUOTES);
    const layout = state.collections.jobs.settings.template!;
    layout.nodes[form.id] = form;
    layout.rootIds.push(form.id);
    state.collections.jobs.entries.en_job1.publishAt = '2026-12-20T09:00:00.000Z';
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-19T09:00:00.000Z') });
    try {
      const files = exportedPrints(state);
      const now = () => lib.routeFor(state, undefined, 'exported', null, files);
      expect(now().stage).toBe('exported');
      vi.setSystemTime(new Date('2026-12-20T09:00:01.000Z'));
      expect(now().stage).toBe('unexported');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the host from the publish status, and works the route out once for the same project', () => {
    expect(lib.visitorHostOf(null)).toBeNull();
    expect(
      lib.visitorHostOf({
        publishStatus: { hostTarget: { provider: 'netlify', url: 'https://x.example.net/', checkFailed: 'HTTP 500' } }
      } as unknown as ProjectSnapshot)
    ).toEqual({ provider: 'netlify', url: 'https://x.example.net/', checkFailed: 'HTTP 500' });
    const { state } = site(QUOTES);
    const a = lib.routeFor(state, undefined, undefined, { provider: 'netlify' }, undefined);
    expect(lib.routeFor(state, undefined, undefined, { provider: 'netlify' }, undefined)).toBe(a);
    expect(lib.routeFor(state, undefined, 'live', { provider: 'netlify' }, undefined)).not.toBe(a);
  });
});
