/**
 * The page the render benchmark (`npm run perf:render`, render-bench.ts) loads into headless Chromium: the editor's
 * panels over the real store, each in a React `<Profiler>` of its own, and the high-frequency things the editor does to
 * them, sampled one at a time. Bundled by render-bench.ts with React's profiling build, so the durations are those of
 * the production renderer. Type-checked with the renderer (tsconfig.web.json), so a store or panel API the benchmark
 * drives cannot change under it unseen.
 *
 * Nothing here is the app's: the preload (`window.builder`) is a stand-in render-bench.ts puts in place first, which
 * answers `project.apply` with `apply` below, as main does: the edit applied by the engine, the new snapshot sent as
 * its own message, then the reply.
 */
import { createElement as h, Profiler, type ProfilerOnRenderCallback, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { registerPacks } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { ApplyResult, EditBatch } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef } from '@shared/types';
import { Canvas } from '../../src/renderer/src/panels/Canvas';
import { Chat } from '../../src/renderer/src/panels/Chat';
import { Inspector } from '../../src/renderer/src/panels/Inspector';
import { LayersPanel } from '../../src/renderer/src/panels/LayersPanel';
import { StatusBar } from '../../src/renderer/src/panels/StatusBar';
import { Toolbar } from '../../src/renderer/src/panels/Toolbar';
import { applyAiEvent, getOverlay, provideEditing, setOverlay, showLayer, shownUpdate, useStore } from '../../src/renderer/src/store';
import {
  PANELS,
  type Panel,
  type PanelCounts,
  type RenderMount,
  type RenderPage,
  type RenderSample,
  type RenderScenario
} from './render-types';

type Window = typeof globalThis & {
  __perfRender: RenderPage;
  __perfRenderAnswer: (path: string, args: unknown[]) => unknown;
  __perfRenderCalls: Record<string, number>;
};
const win = globalThis as Window;

// ---------------------------------------------------------------------------
// counting
// ---------------------------------------------------------------------------

const zero = (): PanelCounts => ({ renders: 0, ms: 0 });
const log = {
  commits: 0,
  ms: 0,
  panels: Object.fromEntries(PANELS.map((p) => [p, zero()])) as Record<Panel, PanelCounts>
};
function resetLog() {
  log.commits = 0;
  log.ms = 0;
  for (const p of PANELS) log.panels[p] = zero();
}
/** Every commit of the root, whichever panel it reached: the sample's commits and their whole render time. */
const onRoot: ProfilerOnRenderCallback = (_id, _phase, actual) => {
  log.commits++;
  log.ms += actual;
};
const onPanel: ProfilerOnRenderCallback = (id, _phase, actual) => {
  const p = log.panels[id as Panel];
  p.renders++;
  p.ms += actual;
};

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
/** The end of a sample: the frame after its trigger and the task after that, so what its effects set off is its own. */
async function after() {
  await frame();
  await tick();
}
/** Waits until nothing renders for `quietMs`, or fails after `maxMs`. */
async function settle(what: string, quietMs = 150, maxMs = 5000) {
  const until = performance.now() + maxMs;
  for (;;) {
    const before = log.commits;
    await new Promise((r) => setTimeout(r, quietMs));
    if (log.commits === before) return;
    if (performance.now() > until) throw new Error(`The panels were still rendering ${maxMs / 1000} s after ${what}.`);
  }
}
/** Waits for `ok`, a task at a time, or fails after `maxMs`. */
async function until(ok: () => boolean, what: string, maxMs = 3000) {
  const end = performance.now() + maxMs;
  while (!ok()) {
    if (performance.now() > end) throw new Error(`${what} did not happen within ${maxMs / 1000} s.`);
    await tick();
  }
}

// ---------------------------------------------------------------------------
// the editor around the panels
// ---------------------------------------------------------------------------

let root: Root | null = null;
let input: RenderMount;
/** The last `track` the canvas sent the page: what the page measures for it, and names in its reports. */
let tracked: { selected?: unknown; hovered?: unknown } | null = null;
let navigation = '';

/** main's side of `project.apply`: applied by the engine, the snapshot sent as its own message, then the reply. */
async function apply(batch: EditBatch): Promise<ApplyResult> {
  await tick();
  const snap = useStore.getState().snapshot;
  if (!snap) return { ok: false, revision: 0, error: { code: 'NO_PROJECT', message: 'No project is open.' } } as ApplyResult;
  if (batch.expectedRevision !== undefined && batch.expectedRevision !== snap.revision)
    return { ok: false, revision: snap.revision, error: { code: 'STALE_REVISION', message: 'The project has moved on.' } } as ApplyResult;
  const r = applyOperations(snap.state, batch.operations);
  const next: ProjectSnapshot = {
    ...snap,
    state: r.state,
    revision: snap.revision + 1,
    history: { canUndo: true, canRedo: false, entries: [] } as unknown as ProjectSnapshot['history']
  };
  useStore.setState(shownUpdate(next));
  await tick();
  return { ok: true, revision: next.revision, results: r.results as ApplyResult['results'] };
}

const panel = (id: Panel, area: string, child: ReactNode, wrap?: Record<string, unknown>) =>
  h(
    'div',
    {
      style: {
        gridArea: area,
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative'
      },
      ...wrap
    },
    h(Profiler, { id, onRender: onPanel }, child)
  );

function Panels() {
  return h(
    'div',
    {
      style: {
        display: 'grid',
        gridTemplate: `'top top top' 44px 'left canvas inspect' 1fr 'left canvas chat' 1fr 'bottom bottom bottom' 28px / 300px 1fr 360px`,
        width: '100vw',
        height: '100vh'
      }
    },
    panel('toolbar', 'top', h(Toolbar)),
    panel('layers', 'left', h('div', { className: 'side-panel-view', style: { height: '100%', overflow: 'auto' } }, h(LayersPanel))),
    panel('canvas', 'canvas', h(Canvas)),
    panel('inspector', 'inspect', h(Inspector), { id: 'dock-panel-inspect', className: 'dock-panel' }),
    panel('chat', 'chat', h(Chat), { id: 'dock-panel-ai', className: 'dock-panel' }),
    panel('status', 'bottom', h(StatusBar))
  );
}

// ---------------------------------------------------------------------------
// the scenarios' triggers and checks
// ---------------------------------------------------------------------------

const refAt = (i: number) => input.refs[i % input.refs.length];
const sameRef = (a: ElementRef | null | undefined, b: ElementRef) =>
  !!a && a.nodeId === b.nodeId && a.owner.id === b.owner.id && a.instancePath.length === b.instancePath.length;
const textField = () =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    '#dock-panel-inspect [data-field="text"] textarea, #dock-panel-inspect [data-field="text"] input'
  );
const nodeText = (ref: ElementRef): unknown => {
  const n = useStore.getState().snapshot?.state.pages[ref.owner.id]?.nodes[ref.nodeId] as { text?: unknown } | undefined;
  return n?.text;
};
const liveMessage = () => useStore.getState().conversation?.messages.find((m) => m.runId === input.runId && m.role === 'assistant');

/** Types one character at the field's end, as a key press does: the native value set, then React's `input` event. */
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, char: string): string {
  const value = field.value + char;
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
  flushSync(() => field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: char })));
  return value;
}

/** Why the panels that must answer a trigger did not, or null. */
function missed(panels: Panel[]): string | null {
  const quiet = panels.filter((p) => !log.panels[p].renders);
  return quiet.length ? `${quiet.join(' and ')} did not render` : null;
}

/** The scenarios' samples: each runs its trigger and returns why it did not do its job, or null. */
const TRIGGERS: Record<RenderScenario, (i: number) => Promise<string | null>> = {
  async keystroke(i) {
    const field = textField();
    if (!field) return 'the Inspector shows no text field';
    const revision = useStore.getState().snapshot?.revision;
    const value = typeInto(field, String.fromCharCode(97 + (i % 26)));
    await after();
    if (field.value !== value) return 'the field does not hold what was typed';
    if (useStore.getState().snapshot?.revision !== revision) return 'a keystroke saved the project';
    return missed(['inspector']);
  },
  async save(i) {
    // Typed first, outside the sample: what is counted is the save as the field is left.
    const field = textField();
    if (!field) return 'the Inspector shows no text field';
    field.focus();
    const value = typeInto(field, String.fromCharCode(65 + (i % 26)));
    await after();
    resetLog();
    const revision = useStore.getState().snapshot?.revision ?? 0;
    flushSync(() => field.blur());
    await until(() => (useStore.getState().snapshot?.revision ?? 0) > revision && useStore.getState().pendingSave === 0, 'The save');
    await after();
    if (nodeText(input.refs[0]) !== value) return `the project does not hold what was typed (${JSON.stringify(nodeText(input.refs[0]))})`;
    return missed(['inspector', 'layers']);
  },
  async hover(i) {
    const ref = refAt(i + 1);
    flushSync(() => setOverlay({ hover: ref }));
    await after();
    if (!sameRef(getOverlay().hover, ref)) return 'the hover is not the row hovered';
    return missed(['canvas']);
  },
  async select(i) {
    const ref = refAt(i + 1);
    flushSync(() => showLayer(ref));
    await after();
    if (!sameRef(useStore.getState().selection, ref)) return 'the selection is not the layer chosen';
    const row = document.querySelector('.layers-tree [role="treeitem"][aria-selected="true"]');
    if (!row) return 'Layers shows no selected row';
    return missed(['inspector', 'layers']);
  },
  async rects(i) {
    const frameEl = document.querySelector<HTMLIFrameElement>('iframe[title="Website preview"]');
    if (!frameEl?.contentWindow) return 'the canvas has no preview frame';
    // The selection's box, moved down a pixel a frame, as the page reports it while it scrolls.
    const y = 120 + i;
    const box = { x: 40, y, width: 520, height: 64 };
    const data = {
      protocolVersion: 1,
      sessionId: frameEl.name,
      navigationId: navigation,
      revision: useStore.getState().snapshot?.revision ?? 1,
      type: 'rects',
      payload: {
        selected: [box],
        hovered: [],
        revealed: [],
        headers: [],
        selectedDesc: tracked?.selected ?? null,
        hoveredDesc: null,
        viewport: { width: 900, height: 800, scrollY: i }
      }
    };
    flushSync(() => window.dispatchEvent(new MessageEvent('message', { data, origin: input.preview, source: frameEl.contentWindow })));
    await after();
    if (getOverlay().rects.selected[0]?.y !== y) return 'the overlay does not hold the box the page reported';
    return missed(['canvas']);
  },
  async stream(i) {
    const before = liveMessage()?.text ?? '';
    const chunk = `word${i} `;
    flushSync(() =>
      applyAiEvent({ runId: input.runId, conversationId: input.conversation.id, kind: 'text', text: chunk, at: before.length })
    );
    await after();
    if (liveMessage()?.text !== before + chunk) return 'the reply does not end with the piece streamed';
    return missed(['chat']);
  }
};

/** Puts the panels where each scenario starts, and waits for them to stop rendering. */
const SETUPS: Record<RenderScenario, () => Promise<void>> = {
  async keystroke() {
    await selectFirst();
    const field = textField();
    if (!field) throw new Error('The Inspector shows no text field for the heading.');
    flushSync(() => field.focus());
    await settle('focusing the text field');
  },
  async save() {
    await selectFirst();
    if (!textField()) throw new Error('The Inspector shows no text field for the heading.');
  },
  async hover() {
    await selectFirst();
  },
  async select() {
    await selectFirst();
  },
  async rects() {
    await selectFirst();
    await until(() => !!tracked?.selected, 'The canvas telling the page what is selected');
    await settle('the page being told what is selected');
  },
  async stream() {
    if (!document.querySelector(`#dock-panel-ai [data-run-id="${input.runId}"]`)) throw new Error('The chat shows no reply streaming.');
    await settle('showing the chat');
  }
};

async function selectFirst() {
  flushSync(() => showLayer(input.refs[0]));
  await settle('selecting the first heading');
  if (!document.querySelector('.layers-tree [role="treeitem"][aria-selected="true"]')) throw new Error('Layers shows no selected row.');
}

// ---------------------------------------------------------------------------
// the page's side
// ---------------------------------------------------------------------------

win.__perfRenderAnswer = (path, args) => (path === 'project.apply' ? apply(args[0] as EditBatch) : undefined);
// What the stand-in preview page says it was told: the canvas's `track`, and its navigation.
window.addEventListener('message', (e) => {
  const d = e.data as { perfRender?: string; payload?: typeof tracked; navigationId?: string } | null;
  if (!d || e.origin !== input?.preview) return;
  if (d.perfRender === 'track') tracked = d.payload ?? null;
  if (d.perfRender === 'ready') navigation = d.navigationId ?? '';
});

win.__perfRender = {
  async mount(given) {
    input = given;
    registerPacks(given.packs);
    // As the editor does once its code loads (editor-entry.ts): saves are read back through the engine.
    provideEditing(applyOperations);
    const settings = {
      ...useStore.getState().settings,
      ai: {
        provider: 'local',
        models: { local: 'bench-model' },
        local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
        sendOnEnter: true
      },
      developerMode: false
    } as unknown as ReturnType<typeof useStore.getState>['settings'];
    flushSync(() =>
      useStore.setState({
        screen: 'editor',
        mode: 'edit',
        zoom: 1,
        viewport: 900,
        packs: { ready: true, refused: [], userDir: '', devDirs: [] },
        runtime: { state: 'ready', url: given.preview },
        snapshot: given.snapshot,
        pageId: given.pageId,
        selection: null,
        leftTab: 'layers',
        layersView: 'layers',
        dockOpen: true,
        rightTab: 'inspect',
        aiOpen: true,
        settings,
        conversation: given.conversation,
        runStatus: 'running',
        activeRunId: given.runId,
        runMode: 'ask',
        runConversationId: given.conversation.id,
        chatMode: 'ask'
      } as Partial<ReturnType<typeof useStore.getState>>)
    );
    const el = document.getElementById('root');
    if (!el) throw new Error('The page has no root.');
    root = createRoot(el);
    flushSync(() => root!.render(h(Profiler, { id: 'root', onRender: onRoot }, h(Panels))));
    await until(() => !!document.querySelector('main.canvas[data-frame="ready"]'), 'The preview frame becoming ready', 8000);
    await settle('mounting the panels', 200, 8000);
    const rows = document.querySelectorAll('.layers-tree [role="treeitem"]').length;
    if (!rows) throw new Error('Layers shows no rows.');
  },
  async setup(scenario) {
    await SETUPS[scenario]();
  },
  async sample(scenario, index) {
    resetLog();
    let problem: string | null;
    try {
      problem = await TRIGGERS[scenario](index);
    } catch (e) {
      problem = `it threw: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (!problem && !log.commits) problem = 'nothing was committed';
    return {
      problem,
      commits: log.commits,
      ms: log.ms,
      panels: Object.fromEntries(PANELS.map((p) => [p, { ...log.panels[p] }])) as Record<Panel, PanelCounts>
    };
  },
  calls: () => ({ ...win.__perfRenderCalls }),
  unmount() {
    root?.unmount();
    root = null;
  }
};
