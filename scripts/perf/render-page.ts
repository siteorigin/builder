/**
 * The page the render benchmark (`npm run perf:render`, render-bench.ts) loads into headless Chromium: the editor's
 * panels over the real store, each in a React `<Profiler>` of its own, and the high-frequency things the editor does to
 * them, sampled one at a time. Bundled by render-bench.ts with React's profiling build, so the durations are those of
 * the production renderer. Type-checked with the renderer (tsconfig.web.json), so a store or panel API the benchmark
 * drives cannot change under it unseen.
 *
 * Nothing here is the app's: the preload (`window.builder`) is a stand-in render-bench.ts puts in place first, which
 * answers `project.apply` with `apply` below, as main does: the edit applied by the engine, the new snapshot sent as
 * its own message, then the reply. The preview is a stand-in page that answers the canvas as the bridge does.
 */
import { createElement as h, Profiler, type ProfilerOnRenderCallback, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { registerPacks } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { ApplyResult, EditBatch } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef } from '@shared/types';
import { acceptMessage, viewAfter, type FrameView } from '@shared/bridge';
import { Canvas } from '../../src/renderer/src/panels/Canvas';
import { Chat } from '../../src/renderer/src/panels/Chat';
import { Inspector } from '../../src/renderer/src/panels/Inspector';
import { LayersPanel } from '../../src/renderer/src/panels/LayersPanel';
import { StatusBar } from '../../src/renderer/src/panels/StatusBar';
import { Toolbar } from '../../src/renderer/src/panels/Toolbar';
import {
  applyAiEvent,
  getOverlay,
  getState,
  provideEditing,
  setOverlay,
  setState,
  showLayer,
  shownUpdate
} from '../../src/renderer/src/store';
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
  __perfRenderUnanswered: string[];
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
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Waits until nothing renders for `quietMs`, or fails after `maxMs`. */
async function settle(what: string, quietMs = 150, maxMs = 5000) {
  const end = performance.now() + maxMs;
  for (;;) {
    const before = log.commits;
    await wait(quietMs);
    if (log.commits === before) return;
    if (performance.now() > end) throw new Error(`The panels were still rendering ${maxMs / 1000} s after ${what}.`);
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

/**
 * How long each scenario's sample stays open once what it waits for has happened: until nothing has rendered for this
 * long, so the work it set off later is its own. A selection scrolls its Layers row into view 60 ms on.
 */
const QUIET_MS: Record<RenderScenario, number> = { keystroke: 25, save: 40, hover: 30, select: 75, rects: 25, stream: 25 };

// ---------------------------------------------------------------------------
// the editor around the panels
// ---------------------------------------------------------------------------

let root: Root | null = null;
let input: RenderMount;
type Box = { x: number; y: number; width: number; height: number };
type Report = { selected: Box[]; hovered: Box[]; selectedDesc: { node?: string } | null; hoveredDesc: { node?: string } | null };
/**
 * What the preview's frame has said that the canvas takes as the bridge's (`acceptMessage`, with the view it has
 * established): its navigation, how many `rects` reports and the last, and the revision it shows. Also the canvas's last
 * `track`, which the stand-in page repeats to this page outside the protocol.
 */
const preview = {
  view: null as FrameView | null,
  tracked: null as { selected?: unknown; hovered?: unknown } | null,
  reports: 0,
  last: null as Report | null,
  applied: 0
};
const previewFrame = () => document.querySelector<HTMLIFrameElement>('iframe[title="Website preview"]');

/**
 * main's side of `project.apply`: applied by the engine, recorded in History, the new snapshot sent as its own message
 * (handled as App handles `project:changed`), then the reply. The preview is told the revision, as its server's update is.
 */
async function apply(batch: EditBatch, opts: { label?: string } = {}): Promise<ApplyResult> {
  await tick();
  const snap = getState().snapshot;
  if (!snap) throw new Error('No project is open.');
  if (batch.expectedRevision !== undefined && batch.expectedRevision !== snap.revision)
    return {
      ok: false,
      revision: snap.revision,
      error: { code: 'STALE_REVISION', message: 'The project has moved on.', recoverable: true }
    };
  const r = applyOperations(snap.state, batch.operations);
  const revision = snap.revision + 1;
  const label = opts.label ?? 'Edit';
  const entry = { id: `h_${revision}`, label, source: 'user', time: new Date(0).toISOString(), revision, applied: true };
  const next: ProjectSnapshot = {
    ...snap,
    state: r.state,
    revision,
    history: { ...snap.history, canUndo: true, canRedo: false, undoLabel: label, entries: [...snap.history.entries, entry] }
  };
  setState(shownUpdate(next, getState()));
  previewFrame()?.contentWindow?.postMessage({ perfRender: 'update', revision }, input.preview);
  await tick();
  return { ok: true, revision, results: r.results as ApplyResult['results'], entryId: entry.id };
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
/** The value React last rendered into a field (its props), not what was set on the element. */
const renderedValue = (el: Element): unknown => {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  return key ? (el as unknown as Record<string, { value?: unknown }>)[key]?.value : undefined;
};
const nodeText = (ref: ElementRef): unknown => {
  const n = getState().snapshot?.state.pages[ref.owner.id]?.nodes[ref.nodeId] as { text?: unknown } | undefined;
  return n?.text;
};
const liveMessage = () => getState().conversation?.messages.find((m) => m.runId === input.runId && m.role === 'assistant');
const liveReply = () => document.querySelector<HTMLElement>(`#dock-panel-ai .msg-ai[data-run-id="${CSS.escape(input.runId)}"]`);
/** The Layers row selected, when it is the row of `ref`. */
const selectedRow = (ref: ElementRef) =>
  Array.from(document.querySelectorAll<HTMLElement>('.layers-tree [role="treeitem"][aria-selected="true"]')).find((r) =>
    (r.dataset.row ?? '').includes(ref.nodeId)
  ) ?? null;
/** Whether two lists of boxes are the same boxes, whatever order each box's fields came in. */
const sameBoxes = (a: readonly Box[], b: readonly Box[]) =>
  a.length === b.length && a.every((r, i) => r.x === b[i].x && r.y === b[i].y && r.width === b[i].width && r.height === b[i].height);
/** Whether the last report the canvas took measured `ref` as `which`, and the overlay holds the boxes it reported. */
const reported = (which: 'selected' | 'hovered', ref: ElementRef) => {
  const r = preview.last;
  const desc = which === 'selected' ? r?.selectedDesc : r?.hoveredDesc;
  const boxes = r?.[which] ?? [];
  return !!desc && desc.node === ref.nodeId && boxes.length > 0 && sameBoxes(getOverlay().rects[which], boxes);
};
/** The revision the keystroke samples started at: none of them may save. */
let typedAt = 0;

/** Types one character at the field's end, as a key press does: the native value set, then React's `input` event. */
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, char: string): string {
  const value = field.value + char;
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
  flushSync(() => field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: char })));
  return value;
}

/**
 * The scenarios' samples: each runs its trigger, waits for what it changes to show, and returns why it did not, or
 * null. Which panels must have committed for it is render-bench.ts's check (REQUIRED).
 */
const TRIGGERS: Record<RenderScenario, (i: number) => Promise<string | null>> = {
  async keystroke(i) {
    const field = textField();
    if (!field) return 'the Inspector shows no text field';
    typedAt = getState().snapshot?.revision ?? 0;
    const value = typeInto(field, String.fromCharCode(97 + (i % 26)));
    await frame();
    if (renderedValue(field) !== value) return 'the field’s draft does not hold what was typed';
    return null;
  },
  async save(i) {
    // Typed first, outside the sample: what is counted is the save as the field is left. Before that, a quiet window of
    // its own, so work the save before set off late is caught here rather than taken for the typing's.
    await wait(QUIET_MS.save);
    if (log.commits) return `${log.commits} commit(s) landed after the save before it closed, counted by neither`;
    const field = textField();
    if (!field) return 'the Inspector shows no text field';
    flushSync(() => field.focus());
    const value = typeInto(field, String.fromCharCode(65 + (i % 26)));
    await frame();
    await settle('typing before the save', 25);
    resetLog();
    const revision = getState().snapshot?.revision ?? 0;
    flushSync(() => field.blur());
    await until(() => (getState().snapshot?.revision ?? 0) === revision + 1 && getState().pendingSave === 0, 'The save');
    // The preview shows the saved revision: its update, then its `revisionApplied`, taken by the canvas.
    await until(() => preview.applied >= revision + 1, 'The preview showing the save');
    if (nodeText(input.refs[0]) !== value) return `the project does not hold what was typed (${JSON.stringify(nodeText(input.refs[0]))})`;
    if (getState().snapshot?.history.entries.at(-1)?.revision !== revision + 1) return 'History has no step for the save';
    return null;
  },
  async hover(i) {
    // Never the selection (the first heading), which the canvas outlines as selected, not hovered.
    const ref = input.refs[1 + (i % (input.refs.length - 1))];
    const reports = preview.reports;
    flushSync(() => setOverlay({ hover: ref }));
    // The canvas tells the page what to outline, and draws the box the page reports for it.
    await until(() => preview.reports > reports && reported('hovered', ref), 'The page’s outline of the hover');
    await frame();
    if (!sameRef(getOverlay().hover, ref)) return 'the hover is not the row hovered';
    if (!document.querySelector('.canvas .ov-hover')) return 'the canvas draws no outline for the hover';
    return null;
  },
  async select(i) {
    const ref = refAt(i + 1);
    const reports = preview.reports;
    flushSync(() => showLayer(ref));
    await until(() => preview.reports > reports && reported('selected', ref), 'The page’s outline of the selection');
    await frame();
    if (!sameRef(getState().selection, ref)) return 'the selection is not the layer chosen';
    if (!selectedRow(ref)) return 'Layers does not show the layer chosen as selected';
    if (!textField()) return 'the Inspector shows no text field for the heading';
    if (!document.querySelector('.canvas .ov-selected')) return 'the canvas draws no outline for the selection';
    return null;
  },
  async rects(i) {
    const frameEl = previewFrame();
    if (!frameEl?.contentWindow) return 'the canvas has no preview frame';
    // The selection's box, moved as the page reports it while it scrolls: two pixels a frame, on odd rows (the stand-in
    // page's own boxes sit on even ones), so every report moves it, within the frame.
    const y = 101 + 2 * (i % 150);
    const box = { x: 40, y, width: 520, height: 64 };
    const top = () => parseFloat(document.querySelector<HTMLElement>('.canvas .ov-selected')?.style.top ?? 'NaN');
    const was = top();
    const from = getOverlay().rects.selected[0]?.y;
    if (!Number.isFinite(was) || from === undefined) return 'the canvas draws no outline for the selection before the report';
    const data = {
      protocolVersion: 1,
      sessionId: frameEl.name,
      navigationId: preview.view?.navigationId ?? '',
      revision: getState().snapshot?.revision ?? 1,
      type: 'rects',
      payload: {
        selected: [box],
        hovered: [],
        revealed: [],
        headers: [],
        selectedDesc: preview.tracked?.selected ?? null,
        hoveredDesc: null,
        viewport: { width: 900, height: 800, scrollY: i }
      }
    };
    flushSync(() => window.dispatchEvent(new MessageEvent('message', { data, origin: input.preview, source: frameEl.contentWindow })));
    await frame();
    if (getOverlay().rects.selected[0]?.y !== y) return 'the overlay does not hold the box the page reported';
    // Drawn where the page put it: the outline moved as far as the box did.
    if (top() - was !== y - from) return 'the canvas does not move the selection’s outline to where the page reported it';
    return null;
  },
  async stream(i) {
    const before = liveMessage()?.text ?? '';
    const chunk = `word${i} `;
    flushSync(() =>
      applyAiEvent({ runId: input.runId, conversationId: input.conversation.id, kind: 'text', text: chunk, at: before.length })
    );
    await frame();
    if (liveMessage()?.text !== before + chunk) return 'the reply does not end with the piece streamed';
    if (!liveReply()?.textContent?.includes(`word${i}`)) return 'the chat does not show the piece streamed';
    return null;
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
    // A draft left in the field (by the keystroke samples, on a shared page) is saved now, outside the samples.
    const typed = textField();
    if (typed && document.activeElement === typed) {
      flushSync(() => typed.blur());
      await until(() => getState().pendingSave === 0, 'Saving the draft left in the field');
    }
    await selectFirst();
    if (!textField()) throw new Error('The Inspector shows no text field for the heading.');
  },
  async hover() {
    await openAll();
  },
  async select() {
    await openAll();
  },
  async rects() {
    await selectFirst();
    if (!preview.tracked?.selected) throw new Error('The canvas has not told the page what is selected.');
  },
  async stream() {
    if (!liveReply()) throw new Error('The chat shows no reply streaming.');
    if (!document.querySelector('#dock-panel-ai .composer')) throw new Error('The chat shows no composer: it is not connected.');
    await settle('showing the chat');
  }
};

/** Selects the first heading, and waits until the page has outlined it and the panels have stopped rendering. */
async function selectFirst() {
  const ref = input.refs[0];
  flushSync(() => setOverlay({ hover: null }));
  flushSync(() => showLayer(ref));
  await until(() => reported('selected', ref), 'The page’s outline of the first heading');
  await settle('selecting the first heading');
  if (!selectedRow(ref)) throw new Error('Layers does not show the first heading as selected.');
}

/** A Layers row of `ref`'s, shown: its branch is open. */
const rowOf = (ref: ElementRef) =>
  Array.from(document.querySelectorAll<HTMLElement>('.layers-tree [role="treeitem"]')).some((r) =>
    (r.dataset.row ?? '').includes(ref.nodeId)
  );

/** Selects each heading the samples reach whose row Layers does not show yet, so its branch opens, then the first again. */
async function openAll() {
  for (const ref of input.refs.slice(1).filter((r) => !rowOf(r))) {
    flushSync(() => showLayer(ref));
    await settle('opening the sampled headings’ branches', 75);
    if (!selectedRow(ref)) throw new Error(`Layers does not show ${ref.nodeId} as selected.`);
  }
  await selectFirst();
}

// ---------------------------------------------------------------------------
// the page's side
// ---------------------------------------------------------------------------

win.__perfRenderAnswer = (path, args) =>
  path === 'project.apply' ? apply(args[0] as EditBatch, args[1] as { label?: string }) : undefined;
// What the preview's frame says: the bridge's messages, as the canvas accepts them, and the stand-in page's repeat of
// the canvas's `track` (render-bench.ts), outside the protocol.
window.addEventListener('message', (e) => {
  if (!input) return;
  const d = e.data as { perfRender?: string; payload?: typeof preview.tracked } | null;
  if (d?.perfRender === 'track' && e.origin === input.preview) {
    preview.tracked = d.payload ?? null;
    return;
  }
  const frameEl = previewFrame();
  const m = acceptMessage(e, frameEl, input.preview, frameEl?.name ?? '', preview.view);
  if (!m) return;
  preview.view = viewAfter(m, preview.view);
  if (m.type === 'rects') {
    preview.reports++;
    preview.last = m.payload as unknown as Report;
  }
  // As the canvas takes it: a revision only when it is a whole number.
  const at: unknown = m.type === 'revisionApplied' ? m.payload.revision : undefined;
  if (typeof at === 'number' && Number.isSafeInteger(at)) preview.applied = Math.max(preview.applied, at);
});

/** What a scenario's samples must still hold once the quiet window has passed, or null. */
const AFTER: Partial<Record<RenderScenario, () => string | null>> = {
  keystroke: () => (getState().snapshot?.revision !== typedAt ? 'a keystroke saved the project' : null)
};

/** Commits since the last sample closed: work that landed after it, between samples. */
let closedAt = 0;

win.__perfRender = {
  async mount(given) {
    input = given;
    registerPacks(given.packs);
    // As the editor does once its code loads (editor-entry.ts): saves are read back through the engine.
    provideEditing(applyOperations);
    // As App does as the editor starts: the AI providers, from main.
    const providers = await window.builder.ai.providers();
    const settings = {
      ...getState().settings,
      ai: {
        provider: 'local',
        models: { local: 'bench-model' },
        local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
        sendOnEnter: true
      },
      developerMode: false
    } as unknown as ReturnType<typeof getState>['settings'];
    flushSync(() =>
      setState({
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
        providers,
        conversation: given.conversation,
        runStatus: 'running',
        activeRunId: given.runId,
        runMode: 'ask',
        runConversationId: given.conversation.id,
        chatMode: 'ask'
      } as Partial<ReturnType<typeof getState>>)
    );
    const el = document.getElementById('root');
    if (!el) throw new Error('The page has no root.');
    root = createRoot(el);
    flushSync(() => root!.render(h(Profiler, { id: 'root', onRender: onRoot }, h(Panels))));
    await until(() => !!document.querySelector('main.canvas[data-frame="ready"]'), 'The preview frame becoming ready', 8000);
    await settle('mounting the panels', 200, 8000);
    if (!document.querySelectorAll('.layers-tree [role="treeitem"]').length) throw new Error('Layers shows no rows.');
  },
  async setup(scenario) {
    await SETUPS[scenario]();
    resetLog();
    closedAt = 0;
  },
  async sample(scenario, index) {
    const late = log.commits - closedAt;
    resetLog();
    let problem: string | null;
    try {
      problem = await TRIGGERS[scenario](index);
      if (!problem) await settle(`${scenario} sample ${index + 1}`, QUIET_MS[scenario]);
      problem ??= AFTER[scenario]?.() ?? null;
    } catch (e) {
      problem = `it threw: ${e instanceof Error ? e.message : String(e)}`;
    }
    const sample: RenderSample = {
      problem,
      late,
      commits: log.commits,
      ms: log.ms,
      panels: Object.fromEntries(PANELS.map((p) => [p, { ...log.panels[p] }])) as Record<Panel, PanelCounts>
    };
    closedAt = log.commits;
    return sample;
  },
  async drain() {
    // Longer than any sample's quiet window, and the Layers scroll's 60 ms: work a sample set off that outlasts its
    // window lands here, as it would have between samples.
    await wait(150);
    return log.commits - closedAt;
  },
  calls: () => ({ ...win.__perfRenderCalls }),
  unanswered: () => [...win.__perfRenderUnanswered],
  unmount() {
    root?.unmount();
    root = null;
  }
};
