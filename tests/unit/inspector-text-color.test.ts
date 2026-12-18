/**
 * Text color shows with a heading's or paragraph's type rows, with no group to open (#6944): on a page, in a
 * component's design and in one of its looks. A button keeps it in Appearance.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { effectiveTokens } from '@engine/effective-tokens';
import { addVariantGroupOp } from '../../src/renderer/src/lib/component-contract';

// A render without a browser has no color scheme to read.
vi.mock('../../src/renderer/src/lib/appearance', async (original) => ({
  ...(await original<object>()),
  useCanvasScheme: () => 'light'
}));

type Store = {
  getState(): Record<string, unknown>;
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
};
const load = (path: string) => import(/* @vite-ignore */ path);
let store: Store;
let PrimitiveInspector: (props: Record<string, unknown>) => ReactElement;
let DefinitionNodeInspector: (props: Record<string, unknown>) => ReactElement;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test', project: { saveLocalState: async () => undefined } }
  });
  store = await load('../../src/renderer/src/store');
  ({ PrimitiveInspector } = await load('../../src/renderer/src/panels/inspector/primitive'));
  ({ DefinitionNodeInspector } = await load('../../src/renderer/src/panels/inspector/definition-node'));
});

const run = (s: ProjectState, ...ops: unknown[]) => applyOperations(s, ops as EditOperation[]);

/** A page holding a section with a heading, a paragraph and a button in it. */
function site() {
  const base = createStarterState('business', 'Mullion', false);
  const owner: OwnerRef = { kind: 'page', id: base.site.homePageId };
  const section = run(base, { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' });
  let s = section.state;
  const add = (primitive: string) => {
    const r = run(s, { type: 'node.insert', owner, parentId: section.results[0].nodeId, slot: 'content', primitive });
    s = r.state;
    return r.results[0].nodeId as string;
  };
  const ids = { heading: add('heading'), paragraph: add('paragraph'), button: add('button') };
  return { s, owner, ids };
}

function render(element: ReactElement, state: ProjectState, patch: Record<string, unknown> = {}) {
  store.setState({
    snapshot: { state, workspaceKey: '/Sites/mullion#1', revision: 1 },
    templateMode: null,
    definitionMode: null,
    variantStyle: null,
    ...patch
  });
  return renderToStaticMarkup(
    createElement(
      store.StoreViewContext.Provider,
      { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
      element
    )
  );
}

/** The rows a Style group shows while closed or open, by property. */
function rows(markup: string, group: string): string[] {
  const at = markup.indexOf(`data-group="${group}"`);
  expect(at, group).toBeGreaterThan(-1);
  const next = markup.indexOf('data-group="', at + 1);
  return [...markup.slice(at, next < 0 ? undefined : next).matchAll(/data-prop="([^"]+)"/g)].map((m) => m[1]);
}

const page = (s: ProjectState, owner: OwnerRef, nodeId: string) => {
  const selection: ElementRef = { owner, instancePath: [], nodeId };
  return render(
    createElement(PrimitiveInspector, { state: s, owner, node: s.pages[owner.id].nodes[nodeId], tokens: effectiveTokens(s), selection }),
    s
  );
};

describe('Text color in a text element’s Style', () => {
  it('shows with the type rows of a heading and a paragraph on a page, not of a button', () => {
    const { s, owner, ids } = site();
    for (const id of [ids.heading, ids.paragraph]) expect(rows(page(s, owner, id), 'typography')).toContain('color');
    expect(rows(page(s, owner, ids.button), 'typography')).not.toContain('color');
  });

  it('shows with the type rows of a heading in a component’s design, and in one of its looks', () => {
    const { s, owner, ids } = site();
    const made = run(s, { type: 'component.createFromNode', owner, nodeId: ids.heading, name: 'Title' }).state;
    const def = Object.values(made.components).find((d) => d.name === 'Title')!;
    const node = Object.values(def.tree!.nodes).find((n) => n.kind === 'text') as GraphNode;
    const inspector = (state: ProjectState) =>
      createElement(DefinitionNodeInspector, { state, def: state.components[def.id], node, tokens: effectiveTokens(state) });
    expect(rows(render(inspector(made), made), 'typography')).toContain('color');

    const look = addVariantGroupOp(made, def, 'Mood', 'Dark') as EditOperation & { axis: string; variant: string };
    const looked = run(made, look).state;
    const markup = render(inspector(looked), looked, {
      variantStyle: { definitionId: def.id, axis: look.axis, variant: look.variant }
    });
    expect(markup).toContain('Dark only');
    expect(rows(markup, 'typography')).toContain('color');
  });
});
