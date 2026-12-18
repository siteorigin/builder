/**
 * Buttons that copy text or call one of the site's own API endpoints when clicked (#5392): set through node.setContent on
 * a page's button or in a component's design, never beside a link or a UI state action; checked when the project
 * loads; written as the ButtonAction helper only where such a button is, so every other page stays static HTML
 * eligible; and warned about when the site is built without the server an API button needs.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, LinkNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { API_ACTION_STATIC_CODE, apiActionDiagnostics, validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { staticHtmlReason, staticHtmlVerdict } from '@generator/static-pages';
import { unlinkedButtons } from '@generator/checks';
import { buttonActionSvelte, BUTTON_ACTION_FILE, LIVE_ACTIONS_ATTR } from '@generator/button-action';
import { apiActionRoute, apiActionRoutes, clickActionConflict, clickActionProblem, workingClickAction } from '@shared/button-actions';
import { publishChecksText } from '@shared/export-summary';
import { FOUNDATION_AUTHOR as FOUNDATION } from './fixtures/packs';

/* eslint-disable @typescript-eslint/no-explicit-any -- the renderer's readiness is loaded untyped, as other node tests load it, so its DOM types stay out of this project. */
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);

const NONE = { type: 'none' as const, target: '' };
const fresh = () => createStarterState('business', 'Test Studio', false);
const homeOf = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const setAction = (s: ProjectState, nodeId: string, value: unknown, owner: OwnerRef = homeOf(s)) =>
  run(s, { type: 'node.setContent', owner, nodeId, field: 'clickAction', value } as EditOperation);

/** The Business starter with a button of its own on Home, going nowhere yet. */
function withButton(): ProjectState {
  const s = fresh();
  return run(s, { type: 'node.insert', owner: homeOf(s), primitive: 'button', newNodeId: 'n_copy', text: 'Copy code' } as EditOperation);
}
const button = (s: ProjectState, id = 'n_copy') => s.pages[s.site.homePageId].nodes[id] as LinkNode;

/** A design with a copy button, placed on Home; the state it is in. */
function withDesign(): { s: ProjectState; def: ComponentDefinition } {
  const s = fresh();
  const def = {
    ...FOUNDATION.managed({
      componentId: 'test.coupon',
      name: 'Coupon',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      description: '',
      properties: {},
      parts: {},
      build: (b) =>
        b.el('root', 'section', {}, [
          b.text('code', 'p', 'SAVE10'),
          b.link('copy', NONE, 'Copy the code', 'primary'),
          b.link('go', { type: 'url', target: 'https://example.com/' }, 'Shop now', 'secondary')
        ])
    }),
    owner: 'project' as const
  };
  s.components[def.id] = def;
  const home = s.pages[s.site.homePageId];
  const node = makeInstance(def, {});
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { s, def };
}

describe('click action shape', () => {
  it('takes text to copy and a route of the site’s own API, and nothing else', () => {
    expect(clickActionProblem({ kind: 'copy', text: '  SAVE10\n' })).toBeNull();
    expect(clickActionProblem({ kind: 'api', route: '/api/status' })).toBeNull();
    expect(clickActionProblem({ kind: 'api', route: '/api/v1/ping' })).toBeNull();
    // Where an endpoint answers: SvelteKit sends a trailing slash on, a redirect the call refuses.
    expect(clickActionProblem({ kind: 'api', route: '/api/v1/ping/' })).toMatch(/no slash at its end/);
    expect(clickActionProblem({ kind: 'copy', text: '   ' })).toMatch(/copies no text/);
    expect(clickActionProblem({ kind: 'copy', text: 'x'.repeat(2001) })).toMatch(/more than 2000/);
    expect(clickActionProblem({ kind: 'copy', text: 'a', extra: 1 })).not.toBeNull();
    for (const route of ['/api', '/apis/x', 'https://example.com/api/x', '/api/[id]', '/api/x?y=1', '/api/../admin', '//api/x', '/api/x#y'])
      expect(apiActionRoute(route), route).toBeUndefined();
    expect(clickActionProblem({ kind: 'api', route: '/api/[id]' })).toMatch(/no parameters/);
    expect(clickActionProblem({ kind: 'open' })).not.toBeNull();
    expect(clickActionProblem(null)).not.toBeNull();
  });

  it('offers the endpoints that answer a GET with no parameters, once each, in order', () => {
    expect(
      apiActionRoutes([
        { route: '/api/stock', methods: ['GET'] },
        { route: '/api/contact', methods: ['POST'] },
        { route: '/api/any', methods: ['fallback'] },
        { route: '/api/posts/[id]', methods: ['GET'] },
        { route: '/feed', methods: ['GET'] },
        { route: '/api/stock', methods: ['GET', 'HEAD'] }
      ])
    ).toEqual(['/api/any', '/api/stock']);
  });
});

describe('node.setContent clickAction', () => {
  it('makes a page’s button copy text, and clears it again', () => {
    let s = setAction(withButton(), 'n_copy', { kind: 'copy', text: 'SAVE10' });
    expect(button(s).clickAction).toEqual({ kind: 'copy', text: 'SAVE10' });
    expect(workingClickAction(button(s))).toEqual({ kind: 'copy', text: 'SAVE10' });
    s = setAction(s, 'n_copy', { kind: 'api', route: '/api/status' });
    expect(button(s).clickAction).toEqual({ kind: 'api', route: '/api/status' });
    s = setAction(s, 'n_copy', null);
    expect(button(s).clickAction).toBeUndefined();
  });

  it('refuses a malformed action, a button that goes somewhere, and anything but a button', () => {
    const s = withButton();
    expect(() => setAction(s, 'n_copy', { kind: 'copy', text: '' })).toThrow(/copies no text/);
    expect(() => setAction(s, 'n_copy', { kind: 'api', route: 'https://example.com/api/x' })).toThrow(/API endpoints/);
    const linked = run(s, {
      type: 'node.setContent',
      owner: homeOf(s),
      nodeId: 'n_copy',
      field: 'link',
      value: { type: 'url', target: 'https://example.com/' }
    });
    expect(() => setAction(linked, 'n_copy', { kind: 'copy', text: 'x' })).toThrow(/goes somewhere/);
    // Its link set to none in the same change, as the Inspector sends it.
    const both = run(
      linked,
      { type: 'node.setContent', owner: homeOf(s), nodeId: 'n_copy', field: 'link', value: NONE },
      { type: 'node.setContent', owner: homeOf(s), nodeId: 'n_copy', field: 'clickAction', value: { kind: 'copy', text: 'x' } }
    );
    expect(button(both).clickAction).toEqual({ kind: 'copy', text: 'x' });
    const section = s.pages[s.site.homePageId].rootIds.find((id) => s.pages[s.site.homePageId].nodes[id].kind === 'instance')!;
    expect(() => setAction(s, section, { kind: 'copy', text: 'x' })).toThrow(/Only buttons/);
  });

  it('refuses a link for a button that copies, until the action is cleared', () => {
    const s = setAction(withButton(), 'n_copy', { kind: 'copy', text: 'SAVE10' });
    const link = {
      type: 'node.setContent',
      owner: homeOf(s),
      nodeId: 'n_copy',
      field: 'link',
      value: { type: 'url', target: 'https://example.com/' }
    } as EditOperation;
    expect(() => run(s, link)).toThrow(/copies text when clicked/);
    // No link is still no link.
    expect(
      button(run(s, { type: 'node.setContent', owner: homeOf(s), nodeId: 'n_copy', field: 'link', value: NONE })).clickAction
    ).toBeDefined();
    const cleared = run(s, { type: 'node.setContent', owner: homeOf(s), nodeId: 'n_copy', field: 'clickAction', value: null }, link);
    expect(button(cleared).link).toMatchObject({ type: 'url' });
  });

  it('in a design: refuses a UI state action beside it, a bound link, and a click action beside either', () => {
    const { s, def } = withDesign();
    const owner = { kind: 'component' as const, id: def.id };
    let t = setAction(s, 'copy', { kind: 'copy', text: 'SAVE10' }, owner);
    expect((t.components[def.id].tree!.nodes.copy as LinkNode).clickAction).toEqual({ kind: 'copy', text: 'SAVE10' });
    t = run(t, {
      type: 'component.setState',
      definitionId: def.id,
      state: 'open',
      schema: { type: 'boolean', label: 'Open', initial: false }
    } as EditOperation);
    expect(() => run(t, { type: 'node.setStateAction', owner, nodeId: 'copy', action: { state: 'open', op: 'toggle' } })).toThrow(
      /does something else when clicked/
    );
    expect(() =>
      run(t, { type: 'node.setBinding', owner, nodeId: 'copy', field: 'link', binding: { $prop: 'link' } } as EditOperation)
    ).toThrow(/does something else when clicked/);
    const stateful = run(t, { type: 'node.setStateAction', owner, nodeId: 'go', action: null });
    const toggled = run(
      stateful,
      { type: 'node.setContent', owner, nodeId: 'go', field: 'link', value: NONE },
      { type: 'node.setStateAction', owner, nodeId: 'go', action: { state: 'open', op: 'toggle' } }
    );
    expect(() => setAction(toggled, 'go', { kind: 'copy', text: 'x' }, owner)).toThrow(/changes UI state/);
  });

  it('keeps a button that copies going nowhere when it is turned into a component, its words still a property', () => {
    const s = setAction(withButton(), 'n_copy', { kind: 'copy', text: 'SAVE10' });
    const t = run(s, { type: 'component.createFromNode', owner: homeOf(s), nodeId: 'n_copy', name: 'Coupon button' });
    const def = Object.values(t.components).find((d) => d.name === 'Coupon button')!;
    const copied = Object.values(def.tree!.nodes).find((n) => n.kind === 'link') as LinkNode;
    expect(copied.clickAction).toEqual({ kind: 'copy', text: 'SAVE10' });
    expect(copied.link).toEqual(NONE);
    expect(copied.label).toEqual({ $prop: expect.any(String) });
    expect(validateState(t).filter((d) => d.code === 'CLICK_ACTION_INVALID')).toEqual([]);
  });

  it('is an operation the schema takes, with the field named', () => {
    expect(
      validateOperation({
        type: 'node.setContent',
        owner: { kind: 'page', id: 'p' },
        nodeId: 'n',
        field: 'clickAction',
        value: { kind: 'copy', text: 'x' }
      }).ok
    ).toBe(true);
  });
});

describe('load validation', () => {
  it('reports a click action a hand edit put beside a link, on something other than a button, or malformed', () => {
    const s = withButton();
    const home = s.pages[s.site.homePageId];
    (home.nodes.n_copy as LinkNode).clickAction = { kind: 'copy', text: 'x' };
    expect(validateState(s).filter((d) => d.code === 'CLICK_ACTION_INVALID')).toEqual([]);
    (home.nodes.n_copy as LinkNode).link = { type: 'url', target: 'https://example.com/' };
    expect(
      validateState(s)
        .filter((d) => d.code === 'CLICK_ACTION_INVALID')
        .map((d) => d.message)
    ).toEqual([expect.stringMatching(/goes somewhere/)]);
    (home.nodes.n_copy as LinkNode).link = NONE;
    (home.nodes.n_copy as unknown as { clickAction: unknown }).clickAction = { kind: 'api', route: '/admin' };
    expect(validateState(s).filter((d) => d.code === 'CLICK_ACTION_INVALID')).toHaveLength(1);
    expect(clickActionConflict({ id: 'x', kind: 'text', tag: 'p', text: 'x' } as never)).toMatch(/only a button/);
  });
});

describe('generated site', () => {
  it('writes the helper and uses it only on the page whose button copies, keeping the button out of Link', () => {
    let s = setAction(withButton(), 'n_copy', { kind: 'copy', text: 'Say "hi" </script>' });
    s = run(s, { type: 'page.create', pageId: 'pg_other', title: 'Other', route: '/other/' });
    const files = generateProject(s);
    const home = files.get(pageFile(s.pages[s.site.homePageId]))!;
    expect(home).toContain(`import SoButtonAction from "../lib/siteorigin/runtime/${BUTTON_ACTION_FILE}";`);
    expect(home).toMatch(/<SoButtonAction action=\{\{"kind":"copy","text":"Say \\"hi\\" \\u003c\/script>"\}\} appearance=\{"primary"\}/);
    expect(files.get(pageFile(s.pages.pg_other))).not.toContain('ButtonAction');
    const helper = files.get(`src/lib/siteorigin/runtime/${BUTTON_ACTION_FILE}`)!;
    expect(helper).toBe(buttonActionSvelte());
    // The website runs every action a visitor starts; only the editor's preview asks where it is.
    expect(helper).not.toContain(LIVE_ACTIONS_ATTR);
    expect(generateProject(s, { instrument: true }).get(`src/lib/siteorigin/runtime/${BUTTON_ACTION_FILE}`)).toContain(LIVE_ACTIONS_ATTR);
  });

  it('gives each placement of a design its own helper, and a button with a link stays a link', () => {
    const { s, def } = withDesign();
    const t = setAction(s, 'copy', { kind: 'copy', text: 'SAVE10' }, { kind: 'component', id: def.id });
    const source = [...generateProject(t)].find(([p, src]) => p.endsWith('.svelte') && src.includes('<SoButtonAction '))?.[1];
    expect(source).toMatch(/<SoButtonAction action=\{\{"kind":"copy","text":"SAVE10"\}\}/);
    expect(source).toMatch(/<SoLink link=/);
  });

  it('is never left out as a button with nowhere to go', () => {
    const s = withButton();
    expect(unlinkedButtons(s, s.pages[s.site.homePageId]).map((b) => b.nodeId)).toContain('n_copy');
    const t = setAction(s, 'n_copy', { kind: 'copy', text: 'SAVE10' });
    expect(unlinkedButtons(t, t.pages[t.site.homePageId]).map((b) => b.nodeId)).not.toContain('n_copy');
  });
});

describe('plain HTML pages', () => {
  it('keeps a page with such a button off plain HTML, and says why', () => {
    const plain = { kind: 'page' as const, id: 'pg_plain' };
    let s = run(fresh(), { type: 'page.create', pageId: plain.id, title: 'Plain', route: '/plain/' });
    s = run(
      s,
      { type: 'page.update', pageId: plain.id, showHeader: false, showFooter: false, preferStaticHtml: true } as EditOperation,
      { type: 'node.insert', owner: plain, primitive: 'button', newNodeId: 'n_copy', text: 'Copy' } as EditOperation
    );
    expect(staticHtmlVerdict(s, plain.id)).toEqual({ static: true });
    const after = staticHtmlVerdict(setAction(s, 'n_copy', { kind: 'copy', text: 'SAVE10' }, plain), plain.id);
    expect(after).toMatchObject({ static: false, blocker: 'button-action' });
    if (!after.static) expect(staticHtmlReason(after)).toMatch(/copies text or calls the site’s API/);
  });
});

describe('a static site’s API buttons', () => {
  it('warns of each published one while the site is built without its server, and leads to it', async () => {
    const s = setAction(withButton(), 'n_copy', { kind: 'api', route: '/api/stock' });
    const found = apiActionDiagnostics(s);
    expect(found).toEqual([
      expect.objectContaining({
        severity: 'warning',
        code: API_ACTION_STATIC_CODE,
        nodeId: 'n_copy',
        message: expect.stringMatching(/“Copy code” button calls \/api\/stock, which only a site with its server can answer/)
      })
    ]);
    expect(validateState(s).some((d) => d.code === API_ACTION_STATIC_CODE)).toBe(true);
    const { contentFacts, publishStops, websiteReadiness } = await load('../../src/renderer/src/lib/publish-readiness');
    const r = websiteReadiness(s, '2026-12-10');
    expect(r.apiActionNotes).toHaveLength(1);
    // Each note leads to its button, where it is.
    expect(r.apiActionNotes[0].destination).toEqual({ kind: 'element', owner: homeOf(s), nodeId: 'n_copy' });
    const facts = contentFacts({ ...r, sourceSyncs: [] }, []);
    expect(facts.apiActions).toBe(1);
    expect(publishStops({ readOnly: false, aiBusy: false, heldBack: false, toolsSettingUp: false, ...facts })).toContainEqual({
      at: 'api-actions',
      kind: 'review'
    });
    expect(
      publishChecksText({
        forms: 0,
        sampleContacts: [],
        search: false,
        apiActions: 1,
        notices: 0,
        sourceSyncs: 0,
        tasks: 0,
        problems: 0,
        warnings: 0,
        seo: 0,
        other: 0,
        samples: 0
      }).lead
    ).toBe('1 button calls the site’s API, which needs a site with its server.');
  });

  it('says nothing for a site with its server, a copy button, or a draft page', () => {
    const api = setAction(withButton(), 'n_copy', { kind: 'api', route: '/api/stock' });
    expect(apiActionDiagnostics({ ...api, site: { ...api.site, deployTarget: 'node' } })).toEqual([]);
    expect(apiActionDiagnostics(setAction(withButton(), 'n_copy', { kind: 'copy', text: 'x' }))).toEqual([]);
    let draft = fresh();
    draft = run(draft, { type: 'page.create', pageId: 'pg_draft', title: 'Draft', route: '/draft/' });
    draft = run(draft, { type: 'page.update', pageId: 'pg_draft', draft: true } as EditOperation);
    draft = run(draft, {
      type: 'node.insert',
      owner: { kind: 'page', id: 'pg_draft' },
      primitive: 'button',
      newNodeId: 'n_api',
      text: 'Check'
    } as EditOperation);
    draft = setAction(draft, 'n_api', { kind: 'api', route: '/api/stock' }, { kind: 'page', id: 'pg_draft' });
    expect(apiActionDiagnostics(draft)).toEqual([]);
  });
});
