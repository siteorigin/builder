/**
 * What the render benchmark's two sides share (render-bench.ts in Node, render-page.ts in Chromium): the scenarios, the
 * panels each is counted in, one sample's counts, and what the page offers. Types and plain data only, so both type-checks
 * can read it.
 */
import type { Conversation, ProjectSnapshot } from '../../src/shared/api';
import type { ThemePack } from '../../src/catalogue/pack';
import type { ElementRef } from '../../src/shared/types';

/** The scenarios, in the order they run. */
export const RENDER_SCENARIOS = ['keystroke', 'save', 'hover', 'select', 'rects', 'stream'] as const;
export type RenderScenario = (typeof RENDER_SCENARIOS)[number];

/**
 * The scenarios that share a page, in turn: each starts from where its setup puts the panels, so those that begin from
 * the same place (a heading selected, its field focused) run on one page rather than load the editor again.
 */
export const RENDER_PAGES: RenderScenario[][] = [['keystroke', 'save'], ['hover', 'select', 'rects'], ['stream']];

/** What each scenario does, for the table and the JSON. */
export const RENDER_LABELS: Record<RenderScenario, string> = {
  keystroke: 'content keystroke',
  save: 'content save (field left)',
  hover: 'layer hover',
  select: 'selection change',
  rects: 'overlay rect update',
  stream: 'AI streaming chunk'
};

/** The panels, each in a `<Profiler>` of its own, in the order the table lists them. */
export const PANELS = ['layers', 'inspector', 'canvas', 'chat', 'toolbar', 'status'] as const;
export type Panel = (typeof PANELS)[number];

/**
 * The panels each scenario's trigger must re-render, or the sample failed: what the editor shows for it. Others may
 * render too; how many do is what the benchmark is for.
 */
export const REQUIRED: Record<RenderScenario, Panel[]> = {
  keystroke: ['inspector'],
  save: ['inspector', 'layers'],
  hover: ['canvas'],
  select: ['inspector', 'layers'],
  rects: ['canvas'],
  stream: ['chat']
};

/** One panel's part of a sample: how many times its `<Profiler>` reported a render, and their time. */
export interface PanelCounts {
  renders: number;
  ms: number;
}

/** One sample: the trigger and what it set off through the frame after it. */
export interface RenderSample {
  /** Why the trigger did not do its job (it threw, or what it changes did not change), or null. */
  problem: string | null;
  /** Commits that landed after the previous sample closed, before this one's trigger: work no sample counted. */
  late: number;
  /** Commits of the root that reached any panel. */
  commits: number;
  /** Their render time, as React's profiler measures it (`actualDuration`). */
  ms: number;
  panels: Record<Panel, PanelCounts>;
}

/** What render-bench.ts hands the page to mount. */
export interface RenderMount {
  snapshot: ProjectSnapshot;
  packs: ThemePack[];
  pageId: string;
  /** The page's headings the scenarios select, hover and type in, in turn. */
  refs: ElementRef[];
  /** The preview's origin: render-bench.ts serves the stand-in page there. */
  preview: string;
  conversation: Conversation;
  runId: string;
}

/** What the page offers render-bench.ts, as `window.__perfRender`. */
export interface RenderPage {
  mount(input: RenderMount): Promise<void>;
  setup(scenario: RenderScenario): Promise<void>;
  sample(scenario: RenderScenario, index: number): Promise<RenderSample>;
  /** The preload calls the panels made, by name, over the page's life. */
  /** Commits since the last sample closed, after waiting past every scenario's quiet window: work no sample counted. */
  drain(): Promise<number>;
  calls(): Record<string, number>;
  /** Preload calls the stand-in has no answer for, by name: what the panels asked and got nothing a real main gives. */
  unanswered(): string[];
  unmount(): void;
}
