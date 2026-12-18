import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Search, CornerDownRight, Check, Plus, SearchX, X, Copy } from 'lucide-react';
import { LucideIcon } from '../components/InsertIcon';
import type { ComponentDefinition, GraphNode, ProjectState } from '@shared/types';
import { focusInserted } from '../lib/insert-focus';
import { addWithNotice } from '../lib/insert-notice';
import { readyMadeIndex } from '../lib/preview-place';
import type { ComponentPreviewSpec } from '@shared/component-preview';

import { childLists } from '@engine/tree';

import { catalogueComponent, CATEGORY_LABELS } from '@catalogue/index';
import type { PackTree } from '@catalogue/content';
import type { ComponentPreviews } from '@catalogue/pack';
import { api, getOverlay, getState, sameTreeDrop, setOverlay, setState, toast, useStore, type TreeDrop } from '../store';
import { incomingOrder, insertSpot } from '../lib/insert-drop';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { useEditorDirection } from '../lib/i18n';
import { perfMark, perfOn, picturesOf } from '../lib/perf';

import { isRemoteShell } from '../lib/remote-session';
import { rowStep } from '../lib/row-keys';
import {
  afterEarly,
  insert,
  insertionPoint,
  insertPattern,
  insertPlan,
  collectionDesignOffered,
  openArchiveLayout,
  waitsForEarly,
  type InsertSpec,
  type Where
} from '../lib/actions';
import { patternsOffered } from '../lib/theme-content';
import { canDuplicate } from '../lib/duplicate-component';
import {
  besideClosed,
  elementWhere,
  nodeLabel,
  placeRefusal,
  sectionWhere,
  slotWhere,
  specPlace,
  whereFor,
  type InsertAt,
  type InsertRole
} from '@shared/insert-at';
import { BASICS, COLUMN_LAYOUTS, basicHay, basicSpec, searchedAs, searchItems } from '@shared/insert-search';
import { foreignRootRefusal, insertThemes, themeComponentItems } from '../lib/insert-themes';

import { SLOT_NO_PLACE, unplacedSlots } from '../lib/slot-contract';

import { beginInsertDrag, watchPress } from '../lib/insert-drag';
import { forgetInsert } from '../lib/clip-keys';
import { placementMap } from '../lib/placement-map';

import { ownerLabel, treeFor } from '@shared/model';
import { narrowLayout, wideLayout } from '../lib/layout';
import { layoutWords } from '../lib/layout-shape';
import { LayoutSketch } from './LayoutSketch';
import { gridKeys, openMenus, useGridTabStops, useMenu, type MenuItem } from '../components/ui';
import { pastSidebar, Tooltip } from '../components/Tooltip';

import { SectionPicture, type SectionPart } from '../components/SectionPicture';

import './InsertPanel.css';

import { AUTHORS_FIELD, AUTHORS_LIST_FIELD } from '@shared/authors';
import { listCells } from '@shared/entry-list-recipe';
import { declaredTokens } from '@engine/tokens';
import { FigmaImportDialog } from './FigmaImportDialog';

/** A preview card's left (it is 336px wide): past the panel's canvas-side edge, its right or, as the editor reads right to
 *  left, its left (#4564), and inside the window. */
function peekLeft(panel: { left: number; right: number }, rtl: boolean): number {
  return Math.round(rtl ? Math.max(8, panel.left - 10 - 336) : Math.min(panel.right + 10, window.innerWidth - 346 - 8));
}

/** Whether the pointer left through the edge the preview is beside: its right, or its left right to left. */
function leftTowardPeek(e: React.MouseEvent<HTMLElement>): boolean {
  const box = e.currentTarget.getBoundingClientRect();
  return e.currentTarget.matches(':dir(rtl)') ? e.clientX <= box.left + 2 : e.clientX >= box.right - 2;
}

/**
 * A small wireframe of a section's layout, drawn with the same bars as the New project starters, so a
 * section can be recognised before it is inserted. Unknown sections get a generic heading-and-text sketch.
 */
export function SectionSketch({ id }: { id?: string }) {
  const bar = (w: string, h = 4, cls = '') => <i className={cls} style={{ width: w, height: h }} />;
  const key = (id ?? '').split('.')[0];
  const lines = (n: number, widths = ['90%', '75%', '60%']) =>
    [...Array(n)].map((_, i) => <i key={i} style={{ width: widths[i % widths.length], height: 3 }} />);
  switch (id) {
    case 'hero.centered':
      return (
        <span className="sketch center">
          {bar('30%', 3)}
          {bar('70%', 6, 'hi')}
          {bar('50%', 3)}
          {bar('22%', 6, 'cta')}
        </span>
      );
    case 'hero.split':
      return (
        <span className="sketch split">
          <span className="col-s">
            {bar('80%', 6, 'hi')}
            {lines(2)}
            {bar('35%', 5, 'cta')}
          </span>
          <i className="img" />
        </span>
      );
    // Its copy centred over a framed picture of the product.
    case 'hero.screenshot':
      return (
        <span className="sketch center">
          {bar('60%', 6, 'hi')}
          {bar('45%', 3)}
          {bar('20%', 5, 'cta')}
          <i className="img frame" style={{ alignSelf: 'center', width: '82%' }} />
        </span>
      );
    case 'content.media':
      return (
        <span className="sketch split">
          <i className="img" />
          <span className="col-s">
            {bar('75%', 5, 'hi')}
            {lines(3)}
          </span>
        </span>
      );
    case 'tabs.showcase':
      return (
        <span className="sketch">
          <span className="sk-pills">
            {bar('16%', 5, 'cta')}
            {bar('16%', 5)}
            {bar('16%', 5)}
          </span>
          <span className="sk-body">
            <i className="img" />
            <span className="col-s">
              {bar('70%', 5, 'hi')}
              {lines(2)}
            </span>
          </span>
        </span>
      );
    case 'pricing.toggle':
      return (
        <span className="sketch">
          <span className="sk-pills">
            {bar('14%', 5, 'cta')}
            {bar('14%', 5)}
          </span>
          <span className="sk-body cols">
            {[...Array(3)].map((_, i) => (
              <span key={i} className="col-s card">
                {bar('50%', 6, 'hi')}
                {lines(2)}
              </span>
            ))}
          </span>
        </span>
      );
    case 'intro.page':
      return (
        <span className="sketch">
          {bar('25%', 3)}
          {bar('60%', 7, 'hi')}
          {bar('80%', 3)}
        </span>
      );
    case 'content.text':
      return (
        <span className="sketch">
          {bar('50%', 5, 'hi')}
          {lines(4, ['95%', '90%', '92%', '60%'])}
        </span>
      );
    case 'cta.banner':
      return (
        <span className="sketch band center">
          {bar('55%', 5, 'hi')}
          {bar('24%', 6, 'cta')}
        </span>
      );
    case 'media.video':
      return (
        <span className="sketch">
          {bar('45%', 5, 'hi')}
          <i className="img play" />
        </span>
      );
    case 'media.map':
      return (
        <span className="sketch">
          {bar('35%', 5, 'hi')}
          <i className="img pin" />
          {bar('30%', 3)}
        </span>
      );
    case 'media.embed':
      return (
        <span className="sketch">
          {bar('45%', 5, 'hi')}
          <i className="img frame" />
        </span>
      );
    // Blocks: one card each, drawn as the card it is.
    case 'block.feature':
      return (
        <span className="sketch">
          <span className="col-s card">
            <i className="dot sm" />
            {bar('60%', 5, 'hi')}
            {lines(2)}
          </span>
        </span>
      );
    case 'block.stat':
      return (
        <span className="sketch">
          <span className="col-s card center">
            {bar('40%', 9, 'hi')}
            {bar('60%', 3)}
          </span>
        </span>
      );
    case 'block.testimonial':
      return (
        <span className="sketch">
          <span className="col-s card">
            <i className="quote" />
            {lines(2)}
            {bar('35%', 3, 'hi')}
          </span>
        </span>
      );
    case 'block.callout':
      return (
        <span className="sketch">
          <span className="col-s card">
            {bar('55%', 5, 'hi')}
            {lines(1)}
            {bar('30%', 5, 'cta')}
          </span>
        </span>
      );
    // The bare table: its heading row and rows, with no section heading above them.
    case 'block.table':
      return (
        <span className="sketch">
          {[...Array(4)].map((_, r) => (
            <span key={r} className="sketch-table-row">
              {[...Array(3)].map((_, c) => (
                <i key={c} className={r === 0 ? 'hi' : ''} style={{ width: '28%', height: r === 0 ? 4 : 3 }} />
              ))}
            </span>
          ))}
        </span>
      );
    case 'block.signup':
      return (
        <span className="sketch">
          <span className="col-s card">
            {bar('55%', 5, 'hi')}
            <i className="field" />
            {bar('30%', 5, 'cta')}
          </span>
        </span>
      );
    case 'block.video':
      return (
        <span className="sketch">
          <i className="img play" />
        </span>
      );
    case 'block.map':
      return (
        <span className="sketch">
          <i className="img pin" />
          {bar('30%', 3)}
        </span>
      );
    case 'block.embed':
      return (
        <span className="sketch">
          <i className="img frame" />
        </span>
      );
    case 'faq.list':
      return (
        <span className="sketch">
          {[...Array(4)].map((_, i) => (
            <i key={i} className="row-line" />
          ))}
        </span>
      );
    case 'data.table':
      return (
        <span className="sketch">
          {bar('45%', 5, 'hi')}
          {[...Array(4)].map((_, r) => (
            <span key={r} className="sketch-table-row">
              {[...Array(3)].map((_, c) => (
                <i key={c} className={r === 0 ? 'hi' : ''} style={{ width: '28%', height: r === 0 ? 4 : 3 }} />
              ))}
            </span>
          ))}
        </span>
      );
    case 'stats.row':
      return (
        <span className="sketch cols">
          {[...Array(4)].map((_, i) => (
            <span key={i} className="col-s center">
              {bar('70%', 7, 'hi')}
              {bar('60%', 3)}
            </span>
          ))}
        </span>
      );
    case 'logos.strip':
      return (
        <span className="sketch cols mid">
          {[...Array(5)].map((_, i) => (
            <i key={i} className="hi" style={{ height: 5 }} />
          ))}
        </span>
      );
    case 'media.gallery':
      return (
        <span className="sketch grid3">
          {[...Array(6)].map((_, i) => (
            <i key={i} className="img" />
          ))}
        </span>
      );
    case 'media.carousel':
      return (
        <span className="sketch carousel">
          {[...Array(3)].map((_, i) => (
            <i key={i} className="img" />
          ))}
        </span>
      );
    case 'layout.section':
      return (
        <span className="sketch open">
          <i className="slot" />
        </span>
      );
    case 'layout.split':
      return (
        <span className="sketch split open">
          <i className="slot" />
          <i className="slot" />
        </span>
      );
    case 'team.grid':
      return (
        <span className="sketch cols">
          {[...Array(3)].map((_, i) => (
            <span key={i} className="col-s center">
              <i className="dot" />
              {bar('70%', 3)}
            </span>
          ))}
        </span>
      );
    default:
      break;
  }
  if (key === 'features' || key === 'testimonials' || key === 'pricing')
    return (
      <span className="sketch cols">
        {[...Array(3)].map((_, i) => (
          <span key={i} className="col-s card">
            {key === 'pricing' ? bar('50%', 6, 'hi') : key === 'testimonials' ? <i className="quote" /> : <i className="dot sm" />}
            {key === 'testimonials' && lines(2)}
            {key === 'testimonials' ? bar('40%', 3, 'hi') : lines(2)}
          </span>
        ))}
      </span>
    );
  if (key === 'contact')
    return (
      <span className="sketch split">
        <span className="col-s">
          {bar('60%', 5, 'hi')}
          {lines(3)}
        </span>
        <span className="col-s">
          <i className="field" />
          <i className="field" />
          {bar('40%', 6, 'cta')}
        </span>
      </span>
    );
  return (
    <span className="sketch">
      {bar('55%', 5, 'hi')}
      {lines(3)}
    </span>
  );
}

/** `block`: a theme's block (a feature card, a stat card), shown like a section but placed like an element. */
type Kind = 'section' | 'block' | 'element';
interface Item {
  key: string;
  kind: Kind;
  name: string;
  description: string;
  hay: string;
  /** What search ranks ahead of the rest of `hay`: a section's tags, an element's tags (see searchItems). */
  keys?: string;
  /** A section's category name, which search ranks ahead of its tags. */
  category?: string;
  group: string;
  spec: InsertSpec;
  /** A section's (or block's) thumbnail, drawn when its theme pack was built. */
  preview?: { pack: string; file: string };
  /** A section shown in one of its variants: the option's name ("Dark"), and its axis ("Tone"). */
  variant?: { option: string; axis: string };
  /** A section as the theme ships it, in Variants: the default options that have names of their own, as a list ("Left and Soft background"). */
  defaults?: string;
  icon?: string;
  /** One of an installed theme's patterns (ready-filled sections), inserted with pattern.insert. */
  pattern?: { packId: string; id: string };
  /** A pattern without a thumbnail of its own: the thumbnails of the sections it places, top to bottom. */
  stack?: SectionPart[];
  /** A theme's section or block: the theme it comes from (#3797), `own` for the site's. */
  theme?: { id: string; name: string; own: boolean };
}

/**
 * A saved component's design as a small wireframe, drawn from the design itself: its headings, text, pictures and
 * buttons, side by side where its rows and grids put them. A code component is read from its markup. Bars are those
 * of the section sketches, so a component and a section read alike.
 */
export function DesignSketch({ def, st }: { def: ComponentDefinition; st: ProjectState }) {
  const marks = def.tree ? treeMarks(def.tree.rootIds, def.tree.nodes) : codeMarks(def.source ?? '');
  // A copy of a theme section whose design says too little to draw keeps that section's shape.
  const from = def.provenance?.componentId;
  if (marks.length < 2 && from && catalogueComponent(st, from)) return <SectionSketch id={from} />;
  return (
    <span className="sketch design">
      {marks.length
        ? marks
        : [
            <i key="a" className="hi" style={{ width: '55%', height: 5 }} />,
            <i key="b" style={{ width: '85%', height: 3 }} />,
            <i key="c" style={{ width: '65%', height: 3 }} />
          ]}
    </span>
  );
}
function treeMarks(rootIds: string[], nodes: Record<string, GraphNode>): ReactNode[] {
  let budget = 9;
  const style = (n: GraphNode, key: string) =>
    ((n.styles?.desktop as Record<string, unknown> | undefined)?.[key] ??
      (n.styles?.base as Record<string, unknown> | undefined)?.[key]) as unknown;
  const walk = (id: string, depth: number): ReactNode[] => {
    const n = nodes[id];
    if (!n || budget <= 0 || depth > 5) return [];
    switch (n.kind) {
      case 'text': {
        budget--;
        const tag = typeof n.tag === 'string' ? n.tag : 'h2';
        if (/^h[1-3]$/.test(tag)) return [<i key={id} className="hi" style={{ width: '68%', height: 5 }} />];
        if (/^h[4-6]$/.test(tag)) return [<i key={id} className="hi" style={{ width: '48%', height: 4 }} />];
        return [
          <i key={id} style={{ width: '88%', height: 3 }} />,
          <i key={`${id}:2`} className="l2" style={{ width: '62%', height: 3 }} />
        ];
      }
      case 'image':
        budget--;
        return [<i key={id} className="img" />];
      case 'link':
        budget--;
        return [<i key={id} className="cta" style={{ width: '34%', height: 5 }} />];
      case 'icon':
        budget--;
        return [<i key={id} className="dot sm" />];
      case 'divider':
        return [<i key={id} className="row-line" style={{ height: 1 }} />];
      case 'slot':
        return [<i key={id} className="slot" />];
      case 'instance':
        budget--;
        return [<i key={id} className="nest" />];
      case 'repeat': {
        const kids = n.children.flatMap((c) => walk(c, depth + 1));
        return [
          <span key={id} className="sk-row">
            {[0, 1, 2].map((k) => (
              <span key={k} className="col-s card">
                {kids}
              </span>
            ))}
          </span>
        ];
      }
      case 'element': {
        const kids = n.children.slice(0, 6).map((c) => walk(c, depth + 1));
        const layout = style(n, 'layout');
        const across = layout === 'row' || (layout === 'grid' && Number(style(n, 'columns')) > 1);
        if (across && kids.filter((k) => k.length).length > 1)
          return [
            <span key={id} className="sk-row">
              {kids.map((k, i) => (
                <span key={i} className="col-s">
                  {k}
                </span>
              ))}
            </span>
          ];
        return kids.flat();
      }
      default:
        return [];
    }
  };
  return rootIds.flatMap((r) => walk(r, 0));
}
function codeMarks(source: string): ReactNode[] {
  // Read as markup (Svelte's own blocks are left as text). Side by side only where the component's own styles (or
  // utility classes) put things in a row or a grid of columns; anything else stacks, as the markup alone reads.
  const markup = source.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '');
  const across = new Set<string>();
  for (const css of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi))
    for (const rule of css[1].matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decl = rule[2].replace(/\s+/g, '');
      const row =
        (/display:(inline-)?flex/.test(decl) && !/flex-direction:column/.test(decl)) ||
        (/display:(inline-)?grid/.test(decl) && /grid-template-columns:(?!1fr;|1fr$|none)/.test(decl));
      if (row)
        for (const sel of rule[1].split(','))
          across.add(
            sel
              .trim()
              .split(/[\s>+~:]/)
              .pop() ?? ''
          );
    }
  const sideBySide = (el: Element) =>
    across.has(el.tagName.toLowerCase()) ||
    [...el.classList].some((c) => across.has(`.${c}`) || c === 'flex' || /^(?:[a-z]+:)?grid-cols-([2-9]|1\d)$/.test(c)) ||
    /display:\s*(inline-)?flex|grid-template-columns/.test(el.getAttribute('style') ?? '');
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(`<body>${markup}</body>`, 'text/html');
  } catch {
    return [];
  }
  let budget = 9;
  let n = 0;
  const walk = (el: Element, depth: number): ReactNode[] => {
    if (budget <= 0 || depth > 6) return [];
    const tag = el.tagName.toLowerCase();
    const k = `${n++}`;
    if (/^h[1-6]$/.test(tag))
      return (budget--, [<i key={k} className="hi" style={{ width: tag < 'h4' ? '64%' : '46%', height: tag < 'h4' ? 5 : 4 }} />]);
    if (tag === 'p' || tag === 'li' || tag === 'blockquote')
      return (
        budget--,
        [<i key={k} style={{ width: '86%', height: 3 }} />, <i key={`${k}b`} className="l2" style={{ width: '60%', height: 3 }} />]
      );
    if (tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'iframe') return (budget--, [<i key={k} className="img" />]);
    if (tag === 'button' || (tag === 'a' && !el.children.length))
      return (budget--, [<i key={k} className="cta" style={{ width: '32%', height: 5 }} />]);
    if (tag === 'svg') return (budget--, [<i key={k} className="dot sm" />]);
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return (budget--, [<i key={k} className="field" />]);
    const kids = [...el.children].map((c) => walk(c, depth + 1)).filter((m) => m.length);
    // Controls laid out in a line sit in a line; blocks laid out side by side are columns.
    const inRow = sideBySide(el);
    if (inRow && kids.length > 1 && kids.every((m) => m.length === 1))
      return [
        <span key={k} className="sk-row inline">
          {kids.map((m, i) => (
            <span key={i} className="col-s">
              {m}
            </span>
          ))}
        </span>
      ];
    if (inRow && kids.length > 1 && kids.length <= 4)
      return [
        <span key={k} className="sk-row">
          {kids.map((m, i) => (
            <span key={i} className="col-s card">
              {m}
            </span>
          ))}
        </span>
      ];
    return kids.flat();
  };
  return [...doc.body.children].flatMap((c) => walk(c, 0));
}

/**
 * A saved component rendered on its own, as visitors see it, by the editor's isolated preview (never part of the
 * site): prepared for this component and its options, shown in a frame at the canvas width and scaled down to fit,
 * cropped to the component. Its sketch stands in while it loads, or when the preview cannot show it.
 */
const LIVE_W = 320;
const LIVE_MAX_H = 232;
const LIVE_MIN_SCALE = 0.16;
export function LivePreview({
  spec,
  fallback,
  label,
  maxH = LIVE_MAX_H
}: {
  spec: ComponentPreviewSpec;
  fallback: ReactNode;
  label?: string;
  maxH?: number;
}) {
  const runtime = useStore((s) => s.runtime);
  const revision = useStore((s) => s.snapshot?.revision);
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const width = useStore((s) => s.viewport) || 1280;
  const url = runtime.state === 'ready' ? runtime.url : null;
  const frame = useRef<HTMLIFrameElement>(null);
  const session = useMemo(newSessionId, []);
  const [live, setLive] = useState<{ phase: 'loading' | 'ready' | 'failed'; src?: string; top?: number; height?: number }>({
    phase: 'loading'
  });
  const specKey = JSON.stringify(spec);
  useEffect(() => {
    if (!url) {
      setLive({ phase: 'failed' });
      return;
    }
    let gone = false;
    let key: string | null = null;
    let measure: { id: string; sent: number } | null = null;
    let followUp: ReturnType<typeof setTimeout> | undefined;
    const origin = new URL(url).origin;
    let path = '';
    /** The load of `path` the frame reported, which every later report must come from. */
    let view: FrameView | null = null;
    const remeasure: Array<ReturnType<typeof setTimeout>> = [];
    let poll: ReturnType<typeof setInterval> | undefined;
    let sized = false;
    let over = false;
    const cancelFollowUp = () => {
      clearTimeout(followUp);
      followUp = undefined;
    };
    const stopMeasuring = () => {
      measure = null;
      cancelFollowUp();
      clearInterval(poll);
      remeasure.forEach(clearTimeout);
      remeasure.length = 0;
    };
    const ask = () => {
      if (gone || over || !view) return;
      // Layout waits for fonts, pictures and two frames. Replacing its request on every
      // poll discards every answer that takes longer than a poll. Let the current one
      // finish and do one follow-up, with the same eight seconds as a page inspection
      // for a request that never answers.
      const now = performance.now();
      const remaining = measure ? measure.sent + 8000 - now : 0;
      if (remaining > 0) {
        // The first usable size stops the poll. Even then, a lost answer must not swallow
        // the last request to check the size once fonts and pictures have loaded.
        followUp ??= setTimeout(() => {
          followUp = undefined;
          ask();
        }, Math.ceil(remaining));
        return;
      }
      cancelFollowUp();
      measure = { id: newSessionId(), sent: now };
      postToFrame(frame.current, origin, session, 'inspect', { requestId: measure.id, ...(perfOn ? { timing: true } : {}) }, view);
    };
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session, view);
      if (!m || gone || over) return;
      // Only the load of the preview prepared here counts (an earlier one in the same frame says nothing of it).
      if (m.type === 'ready' && (!path || (m.payload as { path?: unknown }).path !== path)) return;
      const prior = view;
      view = viewAfter(m, view);
      if (m.type === 'ready') {
        stopMeasuring();
        sized = false;
        if (!(m.payload as { preview?: { mounted?: boolean } }).preview?.mounted) return setLive({ phase: 'failed' });
        postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' }, view);
        // Measured at once, and again as late images and fonts settle its height.
        ask();
        remeasure.push(setTimeout(ask, 700), setTimeout(ask, 1800));
        // Nothing to show yet: keep asking until it has a size, or the deadline passes.
        poll = setInterval(() => !sized && ask(), 600);
      } else if (measure && (prior?.navigationId !== view?.navigationId || prior?.revision !== view?.revision)) {
        // A reply from the old view is no longer eligible.
        measure = null;
        ask();
      } else if (m.type === 'inspectResult' && measure && (m.payload as { requestId?: unknown }).requestId === measure.id) {
        measure = null;
        // The pictures the preview held at each measurement (scripts/perf).
        if (perfOn) perfMark('livePreview.measured', { session, ...picturesOf((m.payload as { report?: unknown }).report) });
        const b = (m.payload as { report?: { preview?: { bounds?: { y: number; height: number } | null } } }).report?.preview?.bounds;
        // A measurement with nothing to show yet keeps the frame (and any earlier size) for the next one; only the
        // deadline gives up.
        if (b && b.height > 0) {
          sized = true;
          clearInterval(poll);
          setLive((l) => ({ phase: 'ready', src: l.src, top: Math.max(0, b.y), height: b.height }));
        }
        if (followUp !== undefined) ask();
      }
    };
    window.addEventListener('message', onMsg);
    setLive({ phase: 'loading' });
    const late = setTimeout(() => {
      over = true;
      stopMeasuring();
      if (!gone) setLive((l) => (l.phase === 'loading' ? { phase: 'failed' } : l));
    }, 20000);
    api.project.prepareComponentPreview(spec).then(
      (p) => {
        if (!p.ok) return !gone && !over && setLive({ phase: 'failed' });
        if (gone || over) return void api.project.releaseComponentPreview(p.key).catch(() => undefined);
        key = p.key;
        path = p.path;
        setLive({ phase: 'loading', src: url + p.path });
      },
      () => !gone && !over && setLive({ phase: 'failed' })
    );
    return () => {
      gone = true;
      clearTimeout(late);
      stopMeasuring();
      window.removeEventListener('message', onMsg);
      if (key) void api.project.releaseComponentPreview(key).catch(() => undefined);
    };
  }, [specKey, url, revision, session, loadedPacks]);
  // Scaled to fit the whole component in the frame, down to a floor below which it is cropped to its top instead, and
  // centred when it ends up narrower than the frame.
  const h = live.height ?? 0;
  const scale = Math.min(LIVE_W / width, Math.max(LIVE_MIN_SCALE, h ? (maxH - 4) / h : 1));
  const shown = live.phase === 'ready' ? Math.min(maxH, Math.max(56, Math.ceil(h * scale) + 4)) : 0;
  const cropped = live.phase === 'ready' && h * scale > maxH;
  const inset = Math.max(0, Math.round((LIVE_W - width * scale) / 2));
  return (
    <span
      className={`insert-live${cropped ? ' cropped' : ''}`}
      data-preview-state={live.phase}
      style={live.phase === 'ready' ? { height: shown } : undefined}
    >
      {live.src && (
        <iframe
          ref={frame}
          name={session}
          src={live.src}
          title=""
          aria-hidden="true"
          inert={live.phase !== 'ready'}
          tabIndex={-1}
          sandbox="allow-scripts allow-same-origin"
          style={{
            width,
            height: Math.max(900, Math.ceil((live.top ?? 0) + (live.height ?? 0)) + 4),
            left: inset,
            transform: `scale(${scale}) translateY(${-(live.top ?? 0)}px)`
          }}
        />
      )}
      {cropped && <span className="insert-peek-note">Top of the design</span>}
      {live.phase !== 'ready' && (
        <span className="insert-live-wait">
          {fallback}
          <span className="insert-peek-note">
            {live.phase === 'loading'
              ? 'Loading preview'
              : `Layout sketch, since the ${label ? `${label} preview` : 'preview'} is unavailable`}
          </span>
        </span>
      )}
    </span>
  );
}

/** Level with the top of its tile and kept inside the window, as its size changes (a live preview arriving). */
function usePeekTop(ref: React.RefObject<HTMLDivElement | null>, anchor: DOMRect, panel: DOMRect) {
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () =>
      setTop(
        Math.round(Math.max(panel.top + 8, Math.min(anchor.top - 8, Math.min(window.innerHeight, panel.bottom) - el.offsetHeight - 8)))
      );
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchor.top, panel.top, panel.bottom]);
  return top;
}

/**
 * Where an item that is wrapped as it goes in (a block or element on its own, after a section) lands, in the place a
 * section's map takes, so the preview never leaves its description's general rule to be squared with the strip.
 */
function PeekPlacement({ placement, refused }: { placement?: { lead: string; target: string } | null; refused?: string | null }) {
  if (refused)
    return (
      <span className="insert-peek-where refused">
        <Ban aria-hidden="true" />
        <span>Can’t go here. {refused}</span>
      </span>
    );
  if (!placement) return null;
  return (
    <span className="insert-peek-where">
      <CornerDownRight aria-hidden="true" />
      <span>
        {placeLead(placement.lead)} <b>{placement.target}</b>
      </span>
    </span>
  );
}
/** The places either side of where a new section or component lands, for the preview's map: the page's sections, or
 *  what is already in the container it goes into. */
function PlacementMap({ map, name }: { map: Neighbours; name: string }) {
  const { caption, rows } = placementMap(map, name);
  return (
    <span className="insert-peek-map">
      <span className="insert-peek-map-cap">{caption}</span>
      {rows.map((r, i) =>
        r.kind === 'new' ? (
          <span key={i} className="new">
            <Plus />
            <span>{r.label}</span>
          </span>
        ) : (
          <span key={i} className="ctx">
            {r.label}
          </span>
        )
      )}
    </span>
  );
}
type Neighbours = { owner: string; before: string | null; after: string | null };
function neighboursAt(st: ProjectState, at: InsertAt | null): Neighbours | null {
  const tree = at ? treeFor(st, at.owner) : undefined;
  if (!at || !tree) return null;
  const parent = at.parentId && Object.hasOwn(tree.nodes, at.parentId) ? tree.nodes[at.parentId] : undefined;
  if (at.parentId && !parent) return null;
  const lists = parent ? childLists(parent) : [];
  const ids = parent ? ((at.slot ? lists.find((l) => l.slot === at.slot) : lists[0])?.ids ?? []) : tree.rootIds;
  const index = at.index ?? ids.length;
  const label = (nodeId: string | undefined) => (nodeId ? nodeLabel(st, at.owner, nodeId) : null);
  return {
    owner: parent ? nodeLabel(st, at.owner, parent.id) : ownerLabel(st, at.owner),
    before: label(ids[index - 1]),
    after: label(ids[index])
  };
}

/** A place in words, with the container it is in when that is not the page: "Exhibitor card in Exhibitors grid". */
const placeText = (w: NonNullable<Where>) => (w.within ? `${w.target} in ${w.within}` : w.target);
const sameWhere = (a: Where, b: Where) => a === b || (!!a && !!b && a.lead === b.lead && placeText(a) === placeText(b));
/**
 * Where a group's items go, said once for all of them: the one place they share, or, when some of them go in a new
 * section of their own and some do not, the place they all land by (the end of the page, after the selected section).
 */
const groupWhere = (all: Where[]): Where => {
  const first = all[0];
  if (!first || !all.every((w) => sameWhere(w, first))) {
    const bare = (w: Where) => w && { ...w, lead: w.lead.replace(/^in a new section /, '') };
    const b = bare(first);
    return b && all.every((w) => sameWhere(bare(w), b)) ? b : null;
  }
  return first;
};

/** The tiles and results that open a larger preview beside the panel: sections and blocks. */
const peekable = (kind?: string) => kind === 'section' || kind === 'block';
/** A theme component's tile: a section, or a block, which is pictured the same way. */
const fromTheme = (it: Item) => it.kind === 'section' || it.kind === 'block';
/** One of the site's theme's own catalogue entries (not a pattern, nor another theme's), which has a menu of its own. */
const themeEntry = (it: Item) => fromTheme(it) && !it.pattern && !!it.spec.componentId && !it.spec.packId;
/** Another installed theme's section or block, named by its theme wherever it shows. */
const foreignTheme = (it: Item) => (it.theme && !it.theme.own ? it.theme.name : null);

/** The group of a theme's patterns. */
const PATTERNS = 'Patterns';

const SLOTS = 'Slots';
const KIND_SUBJECT: Record<Kind, string> = {
  section: 'Sections go',
  block: 'Blocks go',
  element: 'Elements go'
};
/** The Sections tab's category menu, showing every category. */
const ALL_SECTIONS = '';
/** What Insert's two tabs browse; search reaches both. */
type InsertTab = 'sections' | 'elements';

/** How long a tile keeps its tick after an insert, unless the selection moves on first. */
const ADDED_MS = 6000;

/** The name an inserted item is called by in history and the confirmation: "Centered hero (Dark)". */
const fullName = (it: Item) => (it.variant ? `${it.name} (${it.variant.option})` : it.name);

/** A place in words, then why it is there, as sentences of their own. */
const withWhy = (text: string, why: string | null | undefined) => (why ? `${text}. ${why}.` : text);
/** A placement on a row of its own, compact: "New section after", "After", "Inside", "At the end of". */
const placeLead = (lead: string) => {
  const short = lead.replace(/^in a new section /, 'new section ');
  return short[0].toUpperCase() + short.slice(1);
};

/**
 * The component a pattern's tile draws: its first root component, or, when that is a plain section wrapping exactly one
 * component (as Newsletter sign-up's does), the component inside, since the empty section says nothing about what it adds.
 */
function firstComponent(tree: PackTree): string | undefined {
  const first = tree.rootIds.map((id) => tree.nodes[id]).find((n) => n?.kind === 'instance');
  return first && first.kind === 'instance' ? first.componentId : undefined;
}
export function patternShownComponent(tree: PackTree): string | undefined {
  const first = tree.rootIds.map((id) => tree.nodes[id]).find((n) => n?.kind === 'instance');
  if (!first || first.kind !== 'instance') return undefined;
  if (first.componentId === 'layout.section') {
    const inner = Object.values(first.slots ?? {}).flat();
    if (inner.length === 1) {
      const child = tree.nodes[inner[0]];
      if (child?.kind === 'instance') return child.componentId;
    }
  }
  return first.componentId;
}

/** Containers a pattern's sections can sit in, which picture as what they hold. */
const PATTERN_CONTAINERS = new Set(['layout.section', 'layout.split']);
/**
 * The sections a pattern places, top to bottom, each with its thumbnail in the options the pattern gives it (a muted
 * band, an inverse one), looking through a plain container to what it holds. A section with no thumbnail is left out.
 */
export function patternStack(pack: { id: string; previews?: Record<string, ComponentPreviews> }, tree: PackTree): SectionPart[] {
  const out: SectionPart[] = [];
  const visit = (id: string) => {
    const n = tree.nodes[id];
    if (!n || n.kind !== 'instance') return;
    const inner = PATTERN_CONTAINERS.has(n.componentId) ? Object.values(n.slots ?? {}).flat() : [];
    if (inner.length) return inner.forEach(visit);
    const shots = pack.previews?.[n.componentId];
    if (!shots) return;
    const options = Object.fromEntries(Object.entries(n.variants ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const chosen = Object.entries(options)
      .map(([axis, option]) => shots.variants?.[axis]?.[option])
      .find(Boolean);
    out.push({ ref: { pack: pack.id, file: chosen ?? shots.default }, componentId: n.componentId, options });
  };
  tree.rootIds.forEach(visit);
  return out;
}

function ItemIcon({ it }: { it: Item }) {
  return (
    <span className="ico">
      <LucideIcon name={it.icon} />
    </span>
  );
}

/** The sections a tile pictures: its own thumbnail, or for a pattern without one, each of the sections it places. */
const partsOf = (it: Item): SectionPart[] =>
  it.stack ?? (it.preview && it.spec.componentId ? [{ ref: it.preview, componentId: it.spec.componentId, options: it.spec.variants }] : []);

/** A section's picture at tile or search-result size, its layout sketch standing in until (or unless) it can be drawn. */
function SectionThumb({ it, size = 'tile' }: { it: Item; size?: 'tile' | 'thumb' }) {
  return <SectionPicture parts={partsOf(it)} size={size} fallback={<SectionSketch id={it.spec.componentId} />} />;
}

/**
 * A larger look at the section under the pointer or keyboard, beside the panel over the canvas: the pack's thumbnail
 * at its own size, what the section is for, and a map of where it lands among the sections around it. It is never
 * a target (the tile stays the one thing to click), so it is hidden from assistive technology, which hears the same
 * description and destination from the tile itself.
 */
function InsertPeek({
  it,
  anchor,
  panel,
  option,
  map,
  placement,
  refused,
  onEnter,
  onLeave
}: {
  it: Item;
  anchor: DOMRect;
  panel: DOMRect;
  option: string | null;
  map: Neighbours | null;
  placement?: { lead: string; target: string } | null;
  refused?: string | null;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Level with the top of its tile, kept inside the window as its picture arrives.
  const top = usePeekTop(ref, anchor, panel);
  const left = peekLeft(panel, useEditorDirection() === 'rtl');
  return createPortal(
    <div
      ref={ref}
      className="insert-peek"
      style={{ left, top: top ?? Math.round(anchor.top), visibility: top === null ? 'hidden' : undefined }}
      aria-hidden="true"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <span className="insert-peek-shot">
        <SectionPicture
          key={it.key}
          parts={partsOf(it)}
          size="peek"
          fallback={
            <>
              <SectionSketch id={it.spec.componentId} />
              <span className="insert-peek-note">Layout sketch</span>
            </>
          }
        />
      </span>
      <span className="insert-peek-name">
        <strong>{it.name}</strong>
        {option && <span className="insert-peek-option">{option}</span>}
      </span>
      {foreignTheme(it) && <span className="insert-peek-theme">From the {foreignTheme(it)} theme</span>}
      {it.description && <span className="insert-peek-desc">{it.description}</span>}
      {map && <PlacementMap map={map} name={it.name} />}
      {!map && <PeekPlacement placement={placement} refused={refused} />}
    </div>,
    document.body
  );
}

/**
 * Tiles in an APG grid of one, two or three columns (`cols`, as the tiles are drawn): one tab stop, arrow keys between
 * tiles, Enter or Space to add. With `aside`, each
 * tile is followed in its row by a cell of its own (the library's manage button), reached with the arrow keys. With
 * `bands`, each band starts a new row under a row header naming it (a section's variants under the section's name).
 * Each of `extra` is a full-width cell of its own after the tiles.
 */
function TileGrid({
  items,
  bands,
  labelledBy,
  className = '',
  cols = 2,
  render,
  aside,
  extra = []
}: {
  items?: Item[];
  bands?: Array<{ key: string; label: string; items: Item[] }>;
  labelledBy: string;
  className?: string;
  cols?: 1 | 2 | 3;
  render: (it: Item) => ReactNode;
  aside?: (it: Item) => ReactNode;
  extra?: ReactNode[];
}) {
  const cell = (key: string, content: ReactNode) => (
    <div role="gridcell" className="insert-cell" key={key}>
      {content}
    </div>
  );
  const unitsOf = (list: Item[]) =>
    list.map((it) => {
      const side = aside?.(it);
      return [cell(it.key, render(it)), ...(side ? [cell(`${it.key}:aside`, side)] : [])];
    });
  const rowsOf = (units: ReactNode[][], base: string) => {
    const rows: ReactNode[] = [];
    for (let i = 0; i < units.length; i += cols)
      rows.push(
        <div role="row" className="insert-row" key={`${base}:${i}`}>
          {units.slice(i, i + cols).flat()}
        </div>
      );
    return rows;
  };
  const rows = bands
    ? bands.flatMap((b) => [
        <div role="row" className="insert-row" key={`${b.key}:head`}>
          <div role="rowheader" className="insert-band">
            {b.label}
          </div>
        </div>,
        ...rowsOf(unitsOf(b.items), b.key)
      ])
    : rowsOf(unitsOf(items ?? []), 'tiles');
  extra.forEach((x, i) =>
    rows.push(
      <div role="row" className="insert-row" key={`extra:${i}`}>
        {cell(`extra:${i}`, x)}
      </div>
    )
  );
  return (
    <div role="grid" aria-labelledby={labelledBy} className={`insert-grid ${className}`}>
      {rows}
    </div>
  );
}

export function InsertPanel() {
  const snap = useStore((s) => s.snapshot);
  // Read so the destinations below follow the selection, the page and component editing.
  const selection = useStore((s) => s.selection);
  // A slot picked in Layers, which takes whatever is inserted next.
  const slotTarget = useStore((s) => s.slotTarget);
  useStore((s) => s.pageId);
  const editing = useStore((s) => s.definitionMode?.definitionId);
  const templateMode = useStore((s) => s.templateMode);
  const presetIndex = useStore((s) => (s.mode === 'edit' && collectionDesignOffered(s) ? readyMadeIndex(s) : null));
  const dev = useStore((s) => !!s.settings?.developerMode);
  const open = useStore((s) => s.leftTab === 'insert');
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  // The result asked for by Find in Insert (#6051), which holds the highlight until the author highlights another.
  const asked = useStore((s) => s.insertAim);
  const release = () => {
    if (getState().insertAim) setState({ insertAim: null });
  };
  // A search other than the one it was asked for in lets it go.
  const search = (value: string) => {
    if (asked && value !== asked.query) release();
    setQ(value);
  };
  // What the line on the page marks the place of: the item under the pointer, else the one with keyboard focus (by key).
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  // A wide sidebar: the column layouts' pictures go three to a row.
  const [wide, setWide] = useState(false);
  // Browsing shows one tab at a time (search reaches both): Sections, with the category chosen, or Elements.
  const [tab, setTab] = useState<InsertTab>('sections');
  const [category, setCategory] = useState<string>(ALL_SECTIONS);
  // The tile that had focus as the panel crossed the narrow width: its grid regroups into rows of another size, which
  // moves the tile under another row and drops its focus, so it takes focus again once the rows are rebuilt.
  const narrowRefocus = useRef<string | null>(null);
  const browseTop = useRef(0);
  // The last insert, marked on its tile (its notice, with Undo, is the editor's). `entryId`: the history entry it made,
  // so the mark goes once that is undone. `next`: a click made on its stand-in, released once it has landed.
  type NextInsert = { key: string; tile?: HTMLElement; keyboard: boolean; target: typeof selection };
  const [added, setAdded] = useState<{
    key: string;
    n: number;
    selection: unknown;
    entryId?: string;
    next?: NextInsert;
  } | null>(null);
  // The section shown larger beside the panel, and the tile or result it is for.
  const [peek, setPeek] = useState<{ key: string; rect: DOMRect } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A section tile waiting to take over the open preview once the pointer rests on it, and since when. */
  const switching = useRef<{ key: string; go: () => void; since: number } | null>(null);
  /** Following the pointer across the gap from a tile to its open preview: the listener, so it can be stopped. */
  const travelling = useRef<((e: MouseEvent) => void) | null>(null);
  useEffect(
    () => () => {
      if (travelling.current) window.removeEventListener('mousemove', travelling.current);
    },
    []
  );
  // The item whose preview Escape put away: it stays away until the highlight, focus or pointer moves to another.
  const dismissed = useRef<string | null>(null);
  const adding = useRef<{ key: string; next?: Promise<NextInsert | undefined> } | null>(null);
  /** The press that began on a tile became a drag onto the canvas: the click it ends with adds nothing. */
  const dragged = useRef(false);
  const [typing, setTyping] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const menu = useMenu();
  useGridTabStops(bodyRef);
  const revision = snap?.revision;
  // The theme a theme section's open menu was opened for: another theme can use the same section names, so once the
  // site's theme changes, that menu closes rather than copy the new theme's section.
  const menuTheme = useRef<string | null>(null);
  /** The latest `manageRows`, which an open manage menu reads on each render so it says what is true now. */
  const latestManage = useRef<(it: Item) => MenuItem[]>(() => []);
  // The tile that inserted the selection has Delete and Copy only until the author moves on: any other selection or
  // view ends it for good, even one that later brings the same selection back.
  useEffect(() => {
    const unsub = useStore.subscribe((s, prev) => {
      if (
        (['selection', 'layerSet', 'mode', 'leftTab', 'pageId', 'definitionMode', 'templateMode'] as const).some((k) => s[k] !== prev[k]) ||
        s.snapshot?.workspaceKey !== prev.snapshot?.workspaceKey
      )
        forgetInsert();
    });
    return () => {
      unsub();
      forgetInsert();
    };
  }, []);
  useEffect(() => {
    if (menuTheme.current && snap && snap.state.site.themeId !== menuTheme.current) menu.close();
  }, [revision]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where a click would put what is aimed at, worked out as the panel draws (see `aim` below), and marked on the page
  // through the overlay, as a drag over Layers marks a place. The panel takes away only a mark of its own, and none
  // while something is dragged onto the page, which marks its own place.
  const spot = useRef<TreeDrop | null>(null);
  const marked = useRef(false);
  spot.current = null;
  useEffect(() => {
    const drop = document.documentElement.classList.contains('insert-dragging') ? null : spot.current;
    if (drop) {
      marked.current = true;
      if (!sameTreeDrop(getOverlay().treeDrop, drop)) setOverlay({ treeDrop: drop });
    } else if (marked.current) {
      marked.current = false;
      if (getOverlay().treeDrop?.lineOnly) setOverlay({ treeDrop: null });
    }
  });
  useEffect(
    () => () => {
      if (marked.current && getOverlay().treeDrop?.lineOnly) setOverlay({ treeDrop: null });
    },
    []
  );
  // Import from Figma (#5378): open for the project it was opened on, with the link last typed there kept for next time.
  const [figmaFor, setFigmaFor] = useState<string | null>(null);
  const figmaLink = useRef<{ opening: string; link: string } | null>(null);
  // Worked out again when the themes are loaded again (installed, removed, or development themes reloaded, #3781).
  const packs = useStore((s) => s.packs);
  const guest = useStore(isRemoteShell);
  // Import from Figma asked for from Import or the command menu (#5458): opened once Insert shows, in its own project.
  const figmaAsk = useStore((s) => (s.toolRequest?.tool === 'figma' ? s.toolRequest : null));
  useEffect(() => {
    if (!figmaAsk) return;
    setState({ toolRequest: null });
    const now = getState().snapshot;
    if (!now || figmaAsk.opening !== now.workspaceKey || guest || now.readOnly) return;
    // A ready-made index shows no Insert to place a frame from: said, rather than the request kept for later.
    if (presetIndex) return void toast('This index uses a ready-made layout. Design the index to import a Figma frame into it.', 'info');
    setFigmaFor(now.workspaceKey);
  }, [figmaAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  // The release the site adopted too (#5351): its own theme is offered as that release ships it.
  const offered = useMemo(
    () => (snap ? insertThemes(snap.state, guest) : []),
    [snap?.state.site.themeId, snap?.state.themeLock?.theme, packs, guest]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const themeItems = useMemo(() => (snap ? themeComponentItems(snap.state, offered, false) : []), [snap?.state, offered]);
  // Opening the panel puts the cursor in search, so typing a name finds it straight away.
  useEffect(() => {
    if (open) searchRef.current?.focus({ preventScroll: true });
    else {
      release();
      setPeek(null);
    }
  }, [open]);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  // A preview opened by the pointer while focus is on the page is put away by Escape too, before the page's own
  // Escape (deselect) runs, and without moving focus. A menu or dialog keeps its own Escape.
  const hasPeek = !!peek;
  useEffect(() => {
    if (!hasPeek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openMenus.count || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (searchRef.current && document.activeElement === searchRef.current) return;
      if (bodyRef.current?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(peekTimer.current);
      setPeek((p) => ((dismissed.current = p?.key ?? null), null));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hasPeek]);
  // A new list (another query, or variants shown or hidden) starts at its first result, so Enter adds what is highlighted.
  // Whether the arrow keys moved the highlight last, rather than the pointer: only they show a highlighted layout's
  // words at once, as keyboard focus does on a tile. The pointer's wait for a tooltip is its own.
  const [keyed, setKeyed] = useState(false);
  useEffect(() => {
    setActive(0);
    setKeyed(false);
  }, [q]);
  useEffect(() => {
    dismissed.current = null;
  }, [active, q]);
  // Asks the two effects below again on an arrow press that leaves the highlight where it was.
  const [reveal, setReveal] = useState(0);
  // While search has the cursor, the highlighted section result is shown larger beside it.
  const peekResult = () => {
    const el = q.trim() ? document.getElementById(`${id}-r${active}`) : null;
    if (
      peekable(el?.dataset.kind) &&
      el?.classList.contains('active') &&
      el.dataset.key !== dismissed.current &&
      (document.activeElement === searchRef.current || el.matches(':hover'))
    ) {
      // A close left pending by browsing (focus leaving a tile for search) must not take this preview away.
      clearTimeout(peekTimer.current);
      setPeek({ key: el.dataset.key!, rect: el.getBoundingClientRect() });
    } else if (q.trim()) setPeek(null);
  };
  useEffect(peekResult, [active, q, id, reveal]);
  // Searching keeps the place in the catalogue: leaving search returns to where browsing was.
  const searching = !!q.trim();
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (searching) body.scrollTop = 0;
    else {
      body.scrollTop = browseTop.current;
      setPeek(null);
    }
  }, [searching]);
  // Keep the highlighted result in view, so Enter never adds something off screen. `reveal` asks again where the
  // highlight stays put (at either end of the list, after the list was scrolled).
  useEffect(() => {
    if (q.trim()) document.getElementById(`${id}-r${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, q, id, reveal]);
  // A narrow sidebar gives element and section tiles one column (and the grid one cell per row), so names never clip, and the
  // header's actions become icons. The panel's own width, scrollbar included: Windows and Linux draw a scrollbar that
  // takes room (macOS overlays its own), and the sidebar at its usual width is not narrow there either. The panel stays
  // mounted while another sidebar tab shows, with no width at all: it keeps its layout then, so opening it never shows
  // the narrow layout first and swaps every tile for the wide one a moment later.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const ro = new ResizeObserver(() => {
      const a = document.activeElement;
      const tile = a instanceof HTMLElement && body.contains(a) ? a.closest<HTMLElement>('[role="gridcell"] > [data-key]') : null;
      narrowRefocus.current = tile?.dataset.key ?? null;
      setNarrow((was) => narrowLayout(body.offsetWidth, was));
      setWide((was) => wideLayout(body.offsetWidth, was));
    });
    ro.observe(body);
    return () => ro.disconnect();
    // The body exists only once there is a project to show: a panel mounted before it observes it when it arrives.
  }, [!!snap]);
  useLayoutEffect(() => {
    const key = narrowRefocus.current;
    narrowRefocus.current = null;
    const a = document.activeElement;
    if (!key || (a && a !== document.body && a.isConnected)) return;
    const next = bodyRef.current?.querySelector<HTMLElement>(`[role="gridcell"] > [data-key="${CSS.escape(key)}"]`);
    if (!next) return;
    for (const c of next.closest('[role="grid"]')?.querySelectorAll<HTMLElement>('[role="gridcell"] > *') ?? [])
      c.tabIndex = c === next ? 0 : -1;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }, [narrow, wide]);
  useEffect(() => {
    if (!added) return;
    const t = setTimeout(() => setAdded(null), ADDED_MS);
    return () => clearTimeout(t);
  }, [added]);
  // Undone some other way (the toolbar, the keyboard, History): the confirmation goes with it.
  useEffect(() => {
    const entry = added?.entryId && snap?.history.entries.find((e) => e.id === added.entryId);
    if (entry && !entry.applied) setAdded(null);
  }, [snap?.revision, added]);
  // The confirmation gives way when the selection moves on to something else: its Undo would no longer be about
  // what is in front of the author.
  useEffect(() => {
    if (added && selection !== added.selection) setAdded(null);
  }, [selection, added]);
  // Only this confirmation can release a click made on its stand-in. Use the fresh panel's destinations and
  // refusals, and leave the click behind if the author has moved on or the item is no longer available.
  useEffect(() => {
    const next = added?.next;
    if (!next || !open || !snap || selection !== next.target || selection !== added.selection || slotTarget) return;
    const item = byKey.get(next.key);
    if (item) void add(item, next.tile, next.keyboard);
  }, [added]);
  if (!snap) return null;
  const st = snap.state;
  if (presetIndex)
    return (
      <>
        <div className="panel-head">
          <h3>Insert</h3>
        </div>
        <div className="panel-body">
          <p>This index uses a ready-made layout. Start a custom design to add elements.</p>
          <button className="btn btn-sm" onClick={() => void openArchiveLayout(presetIndex)}>
            Design index
          </button>
        </div>
      </>
    );

  // Each theme's sections and blocks (see insert-themes): every offered theme's in search, the chosen view's while browsing.
  const allSections: Item[] = themeItems;
  const sections: Item[] = allSections;
  const otherThemes = offered.filter((p) => p.id !== st.site.themeId);
  // Each installed theme's patterns: the site's own theme first, then any other's, whose components come with them.
  // A guest is offered the site theme's alone, as with its components: placing another theme's is left to the host.
  const patternItems: Item[] = patternsOffered(st)
    .filter((o) => !guest || o.own)
    .flatMap((o) =>
      o.items.map((p): Item => {
        // Artwork from the theme, when it has any, is drawn as it is: only the sketch looks through the section.
        const shown = p.preview ? firstComponent(p.tree) : patternShownComponent(p.tree);
        return {
          key: `p:${o.pack.id}/${p.id}`,
          kind: 'section',
          name: p.name,
          description: o.own ? p.description : `${p.description} From the ${o.pack.name} theme.`,
          hay: `${p.name} ${p.description} ${(p.tags ?? []).join(' ')} pattern ${CATEGORY_LABELS[p.category] ?? p.category} ${o.pack.name}`.toLowerCase(),
          ...searchedAs(p.tags ?? [], CATEGORY_LABELS[p.category] ?? p.category),
          group: o.own ? PATTERNS : `${PATTERNS} from ${o.pack.name}`,
          spec: { componentId: shown },
          pattern: { packId: o.pack.id, id: p.id },
          ...(p.preview ? { preview: { pack: o.pack.id, file: p.preview } } : { stack: patternStack(o.pack, p.tree) })
        };
      })
    );
  const elements: Item[] = BASICS.map((b) => ({
    key: `e:${b.id}`,
    kind: 'element',
    name: b.name,
    // A layout says its shape in words, for anyone who can't see its picture: its tooltip and its description.
    description: (b.layout && layoutWords(basicSpec(b))) || '',
    hay: basicHay(b),
    ...searchedAs(b.tags),
    group: b.layout ? COLUMN_LAYOUTS : 'Basic elements',
    spec: basicSpec(b),
    icon: b.icon
  }));
  // A list of each collection's entries, designed like any element: it repeats once for each entry it shows.
  for (const c of Object.values(st.collections ?? {}).sort((a, b) => a.settings.name.localeCompare(b.settings.name)))
    elements.push({
      key: `loop:${c.settings.id}`,
      kind: 'element',
      name: `${c.settings.name} list`,
      description: '',
      hay: `${c.settings.name} collection list loop repeat entries ${c.settings.id}`.toLowerCase(),
      group: 'Basic elements',
      spec: { primitive: 'stack', loop: c.settings.id },
      icon: 'list'
    });
  // In a collection's layout, each of its list fields' rows (#2937): a list repeating each row of the entry shown.
  // Not while a component's design is open over it: what is inserted then goes in the design.
  const layoutOf =
    templateMode && !templateMode.archive && !editing && Object.hasOwn(st.collections ?? {}, templateMode.collectionId)
      ? st.collections[templateMode.collectionId]
      : undefined;
  // Laid out with the site's own styles, and a recording cell in the theme's audio player when it has one.
  const tokens = layoutOf ? declaredTokens(st).map((t) => t.id) : [];
  const audio = layoutOf ? catalogueComponent(st, 'block.audio') : undefined;
  const player =
    audio?.properties.audio?.type === 'audio'
      ? {
          componentId: 'block.audio',
          title: audio.properties.title?.type === 'string',
          artist: audio.properties.artist?.type === 'string'
        }
      : undefined;
  for (const [name, f] of Object.entries(layoutOf?.settings.fields ?? {})) {
    if (!f || typeof f !== 'object' || f.type !== 'list') continue;
    // A list a row of which shows nothing here (a recording alone, in a theme with no player) is not offered.
    if (!listCells(f, { audio: !!player }).length) continue;
    elements.push({
      key: `entry-list:${name}`,
      kind: 'element',
      name: `${f.label} rows`,
      description: '',
      hay: `${f.label} ${name} list rows repeat entry field`.toLowerCase(),
      group: 'Basic elements',
      spec: { primitive: 'stack', rows: { field: `field.${name}`, list: f, tokens, ...(player ? { player } : {}) } },
      icon: 'list'
    });
  }
  // In a collection's layout, each author the entry shown credits (#4338): a list repeating each of them, for a bio block.
  if (layoutOf)
    elements.push({
      key: 'entry-authors',
      kind: 'element',
      name: 'Authors rows',
      description: '',
      hay: 'authors author byline bio credits list rows repeat entry',
      group: 'Basic elements',
      spec: { primitive: 'stack', rows: { field: AUTHORS_FIELD, list: AUTHORS_LIST_FIELD, tokens } },
      icon: 'list'
    });
  // While a component of the project's own is edited everywhere: the slots it declares that its design does not show
  // yet, each placed in the design as an element (see slotInsertAt).
  const editedDef = editing && Object.hasOwn(st.components, editing) ? st.components[editing] : undefined;
  const slotItems: Item[] =
    editedDef?.owner === 'project' && editedDef.kind === 'managed' && editedDef.tree
      ? unplacedSlots(editedDef).map((slot) => {
          const d = editedDef.slots![slot];
          // A label a hand edit damaged falls back to the slot's name, as the Slots section shows it.
          const label = typeof d?.label === 'string' && d.label.trim() ? d.label : slot;
          return {
            key: `slot:${editedDef.id}:${slot}`,
            kind: 'element',
            name: `${label} slot`,
            description: '',
            hay: `${label} ${typeof d?.description === 'string' ? d.description : ''} slot placeholder ${slot}`.toLowerCase(),
            group: SLOTS,
            spec: { primitive: 'slot', bind: slot },
            icon: 'square-dashed'
          };
        })
      : [];
  const byKey = new Map([...allSections, ...patternItems, ...slotItems, ...elements].map((it) => [it.key, it]));

  const query = q.toLowerCase().trim();
  // Search reaches the sections and the elements alike, every offered theme's among them, whichever tab is shown.
  const results = searchItems([...allSections, ...patternItems, ...slotItems, ...elements], query);
  const total = results.length;
  // The asked-for result, wherever it ranks. Until it is listed (the library is still loading) nothing is highlighted,
  // so Enter never adds another in its place. The highlight follows it, and stays on it once it is let go.
  const askedAt = asked ? results.findIndex((r) => r.key === asked.key) : -1;
  if (askedAt >= 0 && askedAt !== active) setActive(askedAt);
  const at = asked ? askedAt : Math.min(active, total - 1);
  const highlight = (i: number) => {
    release();
    setActive(i);
  };
  const current = results[at];
  // What Enter in search does: adds the highlighted result.
  const addAimed = (keyboard = false) => {
    if (current) void add(current, undefined, keyboard);
  };
  // Scrolled out of view, the highlighted result is shown first rather than added unseen: true when it was.
  const revealAimed = () => {
    const row = document.getElementById(`${id}-r${at}`);
    const box = row?.getBoundingClientRect();
    const view = bodyRef.current?.getBoundingClientRect();
    if (!row || !box || !view || (box.top >= view.top - 1 && box.bottom <= view.bottom + 1)) return false;
    row.scrollIntoView({ block: 'nearest' });
    return true;
  };

  const sectionAt = insertionPoint('section', selection, snap, undefined, slotTarget);
  const elementAt = insertionPoint('element', selection, snap, undefined, slotTarget);
  // Into a picked slot, whatever goes there: the line names the slot as well as its component.
  const slotTo = slotTarget && elementAt ? slotWhere(st, slotTarget) : null;
  const sectionTo = slotTo ?? sectionWhere(st, sectionAt);
  const elementTo = slotTo ?? elementWhere(st, elementAt);
  // A project component goes where it was made to go: beside the page's sections, or into the selected layout like an
  // element (a second card beside the selected one, in its grid).
  const plans = new Map<string, { role: InsertRole; at: InsertAt | null; where: Where }>();
  const planOf = (it: Item) => {
    let p = plans.get(it.key);
    if (!p) {
      // A slot's placeholder goes where the Slots section puts one, not where other elements go (see insertPlan).
      // A theme's block goes where an element goes, into the selected layout.
      const as = it.spec.primitive === 'slot' ? 'slot' : it.kind === 'block' ? 'element' : it.kind;
      const { role, at } =
        as === 'section'
          ? { role: 'section' as const, at: sectionAt }
          : as === 'element'
            ? { role: 'element' as const, at: elementAt }
            : insertPlan(it.spec, snap);
      // A list goes beside a selected repeat, never into it: one list cannot hold another. A block goes beside a
      // selected paragraph or span container (a Badge), which holds only inline content (see specPlace).
      const list = as === 'element' ? specPlace(st, at, it.spec) : at;
      if (list !== at) {
        p = { role, at: list, where: elementWhere(st, list) };
        plans.set(it.key, p);
        return p;
      }
      // A picked slot takes components too; a slot's placeholder keeps its own place.
      p = {
        role,
        at,
        where:
          as === 'section'
            ? sectionTo
            : as === 'element'
              ? elementTo
              : as === 'slot'
                ? whereFor(st, at, role)
                : (slotTo ?? whereFor(st, at, role))
      };
      plans.set(it.key, p);
    }
    return p;
  };
  const whereOf = (it: Item): Where => planOf(it).where;
  /** Why an item goes after the selected section rather than inside it: one with no place for anything new (#6365). */
  const whyOf = (it: Item) => besideClosed(st, planOf(it).at, planOf(it).role, slotTarget ? null : selection);
  /** Whether an element or block goes somewhere other than its group's line says (see specPlace). */
  const ownPlace = (it: Item) =>
    (it.kind === 'element' || it.kind === 'block') && it.spec.primitive !== 'slot' && planOf(it).at !== elementAt;
  /** Whether an element would go in a new Section of its own (a page with nowhere to put it): the peek's map, which
   *  shows the page's own list, leaves it out rather than show it among the sections. */
  const wrapped = (p: { role: InsertRole; at: InsertAt | null }) => p.role === 'element' && p.at?.owner.kind === 'page' && !p.at.parentId;
  // Why a click would not put an item where it goes: a slot that does not take it, or has no room, or a place that
  // holds only inline content with no way out of it for a block (see placeRefusal). The tile stays, since it can still
  // be dragged somewhere else. A pattern, whose tile names only the section it shows, is refused only by what holds for
  // any block: a full slot, or nowhere but inside a span or paragraph container.
  const refusals = new Map<string, string | null>();
  const refusalOf = (it: Item): string | null => {
    if (!refusals.has(it.key))
      refusals.set(
        it.key,
        it.pattern
          ? placeRefusal(st, planOf(it).at, {})
          : (foreignRootRefusal(it.spec, planOf(it)) ?? placeRefusal(st, planOf(it).at, it.spec))
      );
    return refusals.get(it.key)!;
  };
  // The blocks shown go where elements do, unless they go beside a selected Badge (see specPlace): said only when they agree.
  const blocksShown = sections.filter((it) => it.kind === 'block');
  const blockTo = blocksShown.length ? groupWhere(blocksShown.map(whereOf)) : elementTo;
  const where: Record<Kind, Where> = { section: sectionTo, block: blockTo, element: elementTo };
  const groupWhy = (items: Item[]) => {
    const first = items.length ? whyOf(items[0]) : null;
    return items.every((it) => whyOf(it) === first) ? first : null;
  };
  const elementWhy = besideClosed(st, elementAt, 'element', slotTarget ? null : selection);
  const why: Record<Kind, string | null> = {
    section: null,
    block: blocksShown.length ? groupWhy(blocksShown) : elementWhy,
    element: elementWhy
  };
  /** Whether an element or block says where it goes itself: its place moved, or its group has no one place to say. */
  const ownLine = (it: Item) =>
    ownPlace(it) || ((it.kind === 'element' || it.kind === 'block') && it.spec.primitive !== 'slot' && !where[it.kind]);

  // One insert at a time. Once the canvas selects the new element, another tile can already be meant for it.
  // Keep that click until the project has the element too, without treating a double click as two inserts.
  const add = async (it: Item, tile?: HTMLElement, keyboard = false) => {
    if (adding.current) {
      if (!adding.current.next && it.key !== adding.current.key && waitsForEarly()) {
        const target = getState().selection;
        adding.current.next = afterEarly().then((ok) => (ok ? { key: it.key, tile, keyboard, target } : undefined));
      }
      return;
    }
    // Not tried: the tile and its tooltip already say why it can't go where it would.
    if (refusalOf(it)) return;
    adding.current = { key: it.key };
    clearTimeout(peekTimer.current);
    setPeek(null);
    try {
      const name = fullName(it);
      // A pattern is named for itself, though its first section is what is selected.
      const done = await addWithNotice(name, (landed) =>
        it.pattern ? insertPattern(it.pattern.packId, it.pattern.id, name, landed) : insert(it.spec, name, tile, false, landed)
      );
      if (!done) return;
      if (keyboard) focusInserted(done.at);
      const next = adding.current.next && (await adding.current.next);
      setAdded((a) => ({ key: it.key, n: (a?.n ?? 0) + 1, selection: done.at, entryId: done.entryId, next }));
    } finally {
      adding.current = null;
    }
  };
  const clear = () => {
    search('');
    searchRef.current?.focus();
  };
  // Escape anywhere in the panel clears a search first, before the editor's own Escape (deselect) runs.
  const onPanelKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    // While browsing, Escape first puts away the larger preview and leaves focus on its tile.
    if (e.key === 'Escape' && peek && !q) {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(peekTimer.current);
      dismissed.current = peek.key;
      setPeek(null);
      return;
    }
    if (e.key === 'Escape' && q && !(e.target as HTMLElement).closest('.insert-body [role="grid"]')) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  };
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // The highlighted theme section's own menu, from the keyboard, as right-click opens it.
    if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && current && themeEntry(current)) {
      e.preventDefault();
      const row = document.getElementById(`${id}-r${results.indexOf(current)}`);
      const box = row?.getBoundingClientRect();
      if (box) menu.open(box.left + 24, box.bottom - 4, manage(current), `Manage ${current.name}`, searchRef.current);
      return;
    }
    // Text editing, IME composition and modified keys stay with the field.
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Escape' && q && peek) {
      // The preview goes first; the search and its highlight stay.
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(peekTimer.current);
      dismissed.current = peek.key;
      setPeek(null);
    } else if (e.key === 'Escape' && q) {
      e.preventDefault();
      e.stopPropagation();
      search('');
    } else if (e.key === 'Enter' && total) {
      e.preventDefault();
      if (revealAimed() || e.repeat) return;
      addAimed(true);
    } else if (query && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      if (!total) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      // With nothing highlighted yet, either arrow starts at the first result.
      if (at < 0) highlight(0);
      else highlight(Math.max(0, Math.min(total - 1, at + step)));
      setKeyed(true);
      setReveal((r) => r + 1);
    } else if (!query && e.key === 'ArrowDown') {
      // Down from an empty search goes into the palette.
      e.preventDefault();
      bodyRef.current?.querySelector<HTMLElement>('[role="gridcell"] > [tabindex="0"]')?.focus();
    }
  };
  // The larger preview opens after a short rest on a tile, and moves straight to the next tile once it is open.
  const showPeek = (key: string, el: HTMLElement, wait: number) => {
    clearTimeout(peekTimer.current);
    const go = () => el.isConnected && setPeek({ key, rect: el.getBoundingClientRect() });
    if (wait && !peek) peekTimer.current = setTimeout(go, wait);
    else go();
  };
  // Long enough to cross from the tile onto the preview, which keeps it open (and the strip on its tile) while the
  // pointer is on it.
  const stopTravel = () => {
    if (travelling.current) window.removeEventListener('mousemove', travelling.current);
    travelling.current = null;
  };
  const hidePeek = (key?: string, wait = 200) => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => {
      stopTravel();
      setPointed(null);
      // Searching, the preview belongs to the highlighted result, which the field still has.
      if (document.activeElement === searchRef.current && searchRef.current?.value.trim()) return;
      // A section that still has keyboard focus gets its preview back once the pointer has gone.
      const f = document.activeElement as HTMLElement | null;
      if (
        f &&
        bodyRef.current?.contains(f) &&
        peekable(f.dataset.kind) &&
        f.matches(':focus-visible') &&
        f.dataset.key !== dismissed.current
      )
        setPeek({ key: f.dataset.key!, rect: f.getBoundingClientRect() });
      else setPeek((p) => (key === undefined || p?.key === key ? null : p));
    }, wait);
  };
  // Leaving a tile toward its preview, the preview waits as long as the pointer keeps moving that way, however slowly it
  // crosses the panel's edge and the gap (up to a few seconds); moving any other way, the usual wait runs out.
  const followTravel = (key: string | undefined, rtl: boolean) => {
    stopTravel();
    const until = performance.now() + 3000;
    const onMove = (e: MouseEvent) => {
      if (performance.now() > until) return stopTravel();
      // A step toward the preview pushes its close back; a step with no sideways movement (a diagonal path sends some)
      // or a small wobble keeps following; only a clear step back toward the panel lets the usual wait run out.
      const away = rtl ? e.movementX > 2 : e.movementX < -2;
      if (away) stopTravel();
      else if (rtl ? e.movementX < 0 : e.movementX > 0) hidePeek(key, 500);
    };
    travelling.current = onMove;
    window.addEventListener('mousemove', onMove);
  };
  const keepPeek = () => {
    stopTravel();
    clearTimeout(peekTimer.current);
  };
  // The strip above the list follows the tile under the pointer or the keyboard, so it always says where
  // the thing you are about to add will go.
  const onBodyFocus = (e: React.FocusEvent<HTMLElement>) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[role="gridcell"] > *');
    if (!cell) return;
    for (const c of cell.closest('[role="grid"]')?.querySelectorAll<HTMLElement>('[role="gridcell"] > *') ?? []) {
      if (c === cell) c.dataset.rove = '1';
      else delete c.dataset.rove;
      c.tabIndex = c === cell ? 0 : -1;
    }
    setPointed(null);
    setFocused(cell.dataset.key || null);
    clearTimeout(peekTimer.current);
    if (cell.dataset.key !== dismissed.current) dismissed.current = null;
    if (peekable(cell.dataset.kind) && cell.matches(':focus-visible') && cell.dataset.key !== dismissed.current)
      showPeek(cell.dataset.key!, cell, 0);
    else setPeek(null);
  };
  const onBodyBlur = (e: React.FocusEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setFocused(null);
    if (!searching) hidePeek();
  };
  const onBodyScroll = (e: React.UIEvent<HTMLElement>) => {
    const body = e.currentTarget;
    // Scrolled under the search, the palette draws its top edge (#6827); at rest the head's rule is the panel's one line.
    body.toggleAttribute('data-scrolled', body.scrollTop > 0);
    // The preview follows a tile or result that is still in view (keyboard focus scrolls its tile into view), and
    // goes when its tile scrolls away.
    if (peek) {
      const anchor = searching
        ? document.getElementById(`${id}-r${active}`)
        : body.querySelector<HTMLElement>(`[data-key="${CSS.escape(peek.key)}"]`);
      const box = anchor?.getBoundingClientRect();
      const view = body.getBoundingClientRect();
      const held = anchor && (searching || anchor === document.activeElement);
      if (held && box && box.bottom > view.top && box.top < view.bottom) setPeek({ key: peek.key, rect: box });
      else setPeek(null);
    }
    if (searching) return;
    browseTop.current = body.scrollTop;
  };
  // With a preview open, a section tile crossed on the way to it replaces it only once the pointer rests there: every
  // move over the tile starts the wait again, so a pointer crossing the next column (Gallery's preview is past
  // Carousel) reaches the preview it opened however slowly it travels.
  // A pointer that keeps moving over the tile, other than toward the preview, still takes it over within half a second.
  const switchAfterRest = (key: string, el: HTMLElement) => {
    clearTimeout(peekTimer.current);
    const go = () => {
      switching.current = null;
      if (!el.isConnected) return;
      setPointed(key);
      setPeek({ key, rect: el.getBoundingClientRect() });
    };
    switching.current = { key, go, since: performance.now() };
    peekTimer.current = setTimeout(go, 140);
  };
  const hover = (key: string, section = false) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      stopTravel();
      // A tile being dragged to the canvas crosses others on its way: they open nothing.
      if (document.documentElement.classList.contains('insert-dragging')) return;
      const el = e.currentTarget;
      if (dismissed.current !== key) dismissed.current = null;
      if (dismissed.current === key) return setPointed(key);
      if (section && peek && peek.key !== key) return switchAfterRest(key, el);
      if (section && peek) {
        clearTimeout(peekTimer.current);
        setPointed(key);
        return;
      }
      if (!section) {
        clearTimeout(peekTimer.current);
        setPeek(null);
      }
      setPointed(key);
      if (section) showPeek(key, el, 320);
    },
    onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
      const wait = switching.current;
      if (section && wait?.key === key) {
        // Still travelling toward the open preview, however slowly, it waits; moving any other way, it takes over
        // within half a second.
        const toward = e.currentTarget.matches(':dir(rtl)') ? e.movementX < 0 : e.movementX > 0;
        clearTimeout(peekTimer.current);
        peekTimer.current = setTimeout(wait.go, toward ? 140 : Math.max(0, Math.min(140, wait.since + 500 - performance.now())));
        if (toward) wait.since = performance.now();
      }
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      // Left before taking the preview over: the preview still open is the one that closes, unless the pointer is on
      // its way to it.
      const crossing = switching.current?.key === key;
      if (crossing) switching.current = null;
      // Heading toward the preview beside the panel gets time to cross the gap.
      if (section) {
        const toward = leftTowardPeek(e);
        hidePeek(crossing ? peek?.key : key, toward ? 500 : 200);
        if (toward) followTravel(crossing ? peek?.key : key, e.currentTarget.matches(':dir(rtl)'));
      } else setPointed((p) => (p === key ? null : p));
    }
  });
  const descId = (it: Item) => `${id}-d-${it.key}`;
  // Slots and anything going somewhere other than its group (a block beside a selected Badge) each say where they go;
  // other items share their group's line.
  const describedBy = (it: Item) =>
    refusalOf(it)
      ? descId(it)
      : `${id}-to-${it.spec.primitive === 'slot' || ownLine(it) ? it.key : it.kind}${it.description ? ` ${descId(it)}` : ''}`;
  const description = (it: Item) =>
    it.description || refusalOf(it) ? (
      <span hidden id={descId(it)}>
        {[refusalOf(it) && `Can’t go here. ${refusalOf(it)}`, it.description].filter(Boolean).join(' ')}
      </span>
    ) : null;
  // A tile or result pressed and moved a few pixels is dragged onto the canvas, which shows where it would land; the
  // click that ends a drag adds nothing more. A click, Enter or Space still adds it where the line on the page shows.
  const dragFrom = (it: Item) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      dragged.current = false;
      const tile = e.currentTarget;
      watchPress(e, (at) => {
        // One insert at a time, as for a click. A pattern goes in where a click puts it: dragging places one section at
        // a time.
        if (it.pattern || adding.current || !beginInsertDrag({ spec: it.spec, name: fullName(it), tile }, at)) return;
        dragged.current = true;
        window.getSelection()?.removeAllRanges();
        clearTimeout(peekTimer.current);
        setPeek(null);
        // The drag marks its own place: the click's line goes.
        setPointed(null);
      });
    },
    onDragStart: (e: React.DragEvent<HTMLElement>) => e.preventDefault()
  });
  /** Whether a click ends a drag. A keyboard's click never does, and leaves the drag's own click to be told apart. */
  const endsDrag = (e: React.MouseEvent<HTMLElement>) => {
    if (e.detail === 0) return false;
    const was = dragged.current;
    dragged.current = false;
    return was;
  };
  const tileProps = (it: Item) => ({
    'data-kind': it.kind,
    'data-key': it.key,
    ...(refusalOf(it) ? { 'data-refused': '', 'aria-disabled': true } : {}),
    'aria-describedby': describedBy(it),
    onClick: (e: React.MouseEvent<HTMLElement>) => !endsDrag(e) && void add(it, e.currentTarget, e.detail === 0),
    ...dragFrom(it),
    ...hover(it.key, peekable(it.kind))
  });
  /** The side of the sidebar that faces the canvas: its right, or its left when the editor reads right to left. */
  const canvasSide = (): 'left' | 'right' => (document.documentElement.dir === 'rtl' ? 'left' : 'right');
  /** A tile's tooltip: why it can't go where a click puts it, else what it adds to the tile's own words. */
  const tileTip = (
    it: Item,
    tile: React.ReactElement<React.ComponentProps<'button'>>,
    extra: { label?: string; state?: string; clipped?: boolean | string; offset?: (control: HTMLElement) => number } = {}
  ) => (
    <Tooltip side={canvasSide()} label={extra.label} state={refusalOf(it) ?? extra.state} clipped={extra.clipped} offset={extra.offset}>
      {tile}
    </Tooltip>
  );
  const justAdded = (it: Item) => added?.key === it.key;
  const badge = (it: Item) => (
    <span className="insert-add" aria-hidden="true">
      {justAdded(it) ? <Check /> : <Plus />}
    </span>
  );
  const iconFor = (it: Item) =>
    justAdded(it) ? (
      <span className="ico done">
        <Check />
      </span>
    ) : (
      <ItemIcon it={it} />
    );
  // A theme section's own menu: an editable copy of it, placed nowhere, which a catalogue entry the project hasn't
  // placed yet gets too (installed with its copy, as one step). A code one needs Developer mode, which its dialog says.
  const themeMenu = (it: Item, themeId: string | null): MenuItem[] => {
    if (st.site.themeId !== themeId) return [];
    const def = catalogueComponent(st, it.spec.componentId!);
    if (!def || !canDuplicate(def, true)) return [];
    const code = def.kind === 'code';
    const open = () =>
      setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
    return [
      { heading: it.name },
      {
        label: code ? 'Make an editable copy…' : 'Duplicate…',
        icon: <Copy />,
        hint: code && !dev ? 'Needs Developer mode' : 'Nothing placed moves to it',
        onSelect: open
      }
    ];
  };
  const manageRows = (it: Item): MenuItem[] => (themeEntry(it) ? themeMenu(it, menuTheme.current) : []);
  latestManage.current = manageRows;
  // An open manage menu follows the project: a placement made or removed elsewhere while it is up shows at once.
  const manage = (it: Item) => {
    menuTheme.current = themeEntry(it) ? st.site.themeId : null;
    return () => latestManage.current(it);
  };

  // The Sections tab's categories: each theme's, the site's first, then the themes' patterns after the sections they
  // are made of. A theme's blocks are elements, listed under Elements. Keyed by theme as well as name: two installed
  // themes may share a name, and their groups stay apart (another theme's are named for it).
  const groups = new Map<string, Item[]>();
  const blockGroups = new Map<string, Item[]>();
  const groupKey = (it: Item) => `${it.theme?.id ?? it.pattern?.packId ?? ''}\u0000${it.group}`;
  for (const it of [...sections, ...patternItems]) {
    const into = it.kind === 'block' ? blockGroups : groups;
    into.set(groupKey(it), [...(into.get(groupKey(it)) ?? []), it]);
  }
  // A category that has gone (another theme, a theme removed) shows every section again.
  const shownCategory = groups.has(category) ? category : ALL_SECTIONS;
  // In search, where every theme's components are listed together, the site theme's are named by it too.
  const groupLine = (it: Item) => (it.theme?.own && otherThemes.length ? `${it.group} from ${it.theme.name}` : it.group);
  const found = query ? (total ? `${total} result${total === 1 ? '' : 's'} for ${q.trim()}` : `No matches for ${q.trim()}`) : '';

  // The place on the page a click would put the item under the pointer or keyboard focus, or the result highlighted
  // as search is typed in, is marked there by a line (#6828): drawn only while Insert shows and the place takes it.
  const aim = query ? (typing ? (current?.key ?? null) : null) : (pointed ?? focused);
  const aimItem = aim ? byKey.get(aim) : undefined;
  // Shown only where a click would add it: never in a read-only project, nor for a pattern (several sections, no one order).
  spot.current =
    open && !snap.readOnly && aimItem && !refusalOf(aimItem)
      ? insertSpot(st, planOf(aimItem).at, aimItem.pattern ? 0 : incomingOrder(st, aimItem.spec))
      : null;

  const peekItem = peek && byKey.get(peek.key);
  /** Where an item that is wrapped as it goes in lands, for its preview. */
  const wrappedPlacement = (it: Item) => {
    const w = wrapped(planOf(it)) ? whereOf(it) : null;
    return w ? { lead: w.lead, target: placeText(w) } : null;
  };
  const panelRect = peekItem ? bodyRef.current?.closest('.side-panel')?.getBoundingClientRect() : undefined;

  // Basic elements: single words, two to a row (one when the sidebar is narrow), each an icon and its name, as commands.
  // The column layouts offered near the top of the panel are pictures of their shape instead (#6831), so they are told
  // apart by shape before their names are read, and a layout is plainly a structure to place, not an element: each card
  // is its sketch over its name, two to a row, three in a wide sidebar, and in a narrow one a row with a small sketch
  // beside the name. Each says its shape in words too, in its tooltip and its description.
  const layoutTile = (it: Item) =>
    tileTip(
      it,
      <button className={`insert-tile basic layout${justAdded(it) ? ' just-added' : ''}`} {...tileProps(it)}>
        <LayoutSketch spec={it.spec} off={!!refusalOf(it)} />
        <span className="insert-label">
          <strong>
            {/* Isolated, so a name that mixes numbers and words ("5 / 7 split") keeps its order right to left. A
                hyphenated word wraps whole. */}
            <bdi>
              {it.name.split(/(\S*-\S*)/).map((part, i) =>
                i % 2 ? (
                  <span key={i} className="whole">
                    {part}
                  </span>
                ) : (
                  part
                )
              )}
            </bdi>
          </strong>
          {badge(it)}
        </span>
        {description(it)}
      </button>,
      // Past the sidebar's edge, so the words never cover the layout beside it.
      { state: it.description || undefined, offset: pastSidebar }
    );
  const elementGroup = (group: 'columns' | 'basics' | 'slots', label: string, list: Item[]) => (
    <section className="insert-group" data-kind="element" data-group={group} aria-labelledby={`${id}-${group}`}>
      <h4 className="insert-head" id={`${id}-${group}`}>
        {label}
      </h4>
      {group === 'columns' ? (
        <TileGrid
          items={list}
          labelledBy={`${id}-${group}`}
          className={`layouts${narrow ? ' list' : wide ? ' wide' : ''}`}
          cols={narrow ? 1 : wide ? 3 : 2}
          render={layoutTile}
        />
      ) : (
        <TileGrid
          items={list}
          labelledBy={`${id}-${group}`}
          className={`compact${narrow ? ' list' : ''}`}
          cols={narrow ? 1 : 2}
          render={(it) =>
            tileTip(
              it,
              <button className={`insert-tile basic${justAdded(it) ? ' just-added' : ''}`} {...tileProps(it)}>
                {iconFor(it)}
                <strong>{it.name}</strong>
                {badge(it)}
                {description(it)}
              </button>
            )
          }
        />
      )}
    </section>
  );
  /** One category's sections: under "All sections" each with its heading; chosen alone, the menu names it, so its
   *  heading is kept for assistive technology only. */
  // A theme's section or block picture opens its Manage menu on a right-click, under Sections and Elements alike.
  const manageMenu = (it: Item) =>
    themeEntry(it)
      ? (e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault();
          menu.open(e.clientX, e.clientY, manage(it), `Manage ${it.name}`, e.currentTarget);
        }
      : undefined;
  const sectionGroup = (key: string, list: Item[], gi: number, alone: boolean) => (
    <section key={key} className="insert-group" data-kind={list[0].kind} aria-labelledby={`${id}-g${gi}`}>
      <h4 className={alone ? 'sr-only' : 'insert-head'} id={`${id}-g${gi}`}>
        {list[0].group}
      </h4>
      <TileGrid
        items={list}
        labelledBy={`${id}-g${gi}`}
        className="list pictures"
        cols={1}
        render={(it) =>
          tileTip(
            it,
            <button
              className={`insert-tile section${justAdded(it) ? ' just-added' : ''}`}
              {...tileProps(it)}
              onContextMenu={manageMenu(it)}
            >
              <SectionThumb it={it} />
              {/* One picture to a row: its name on one line under it, cut short where it must be and read in full in
                  the tooltip. */}
              <span className="insert-label">
                <strong>{it.name}</strong>
                {badge(it)}
              </span>
              {description(it)}
            </button>,
            // Only the name counts as cut: the picture crops its thumbnail on purpose.
            { label: it.name, clipped: '.insert-label strong' }
          )
        }
      />
    </section>
  );
  const sectionEntries = [...groups.entries()];
  const blockEntries = [...blockGroups.entries()];
  const tabs: Array<{ value: InsertTab; label: string }> = [
    { value: 'sections', label: 'Sections' },
    { value: 'elements', label: 'Elements' }
  ];
  const chooseTab = (t: InsertTab) => {
    if (t === tab) return;
    setTab(t);
    setPeek(null);
    setPointed(null);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    browseTop.current = 0;
  };
  // Left and Right (and Home and End) move between the two tabs and choose the one reached (WAI-ARIA APG tabs).
  const onTabKey = (e: React.KeyboardEvent<HTMLElement>) => {
    const i = tabs.findIndex((t) => t.value === tab);
    const step = rowStep(e.key, e.currentTarget);
    const n = step ? i + step : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const next = tabs[(n + tabs.length) % tabs.length].value;
    chooseTab(next);
    requestAnimationFrame(() => document.getElementById(`${id}-tab-${next}`)?.focus());
  };

  return (
    <div className={`insert-panel${narrow ? ' narrow' : ''}`} onKeyDown={onPanelKey}>
      {menu.node}
      {figmaFor && figmaFor === snap.workspaceKey && (
        <FigmaImportDialog
          link={figmaLink.current?.opening === figmaFor ? figmaLink.current.link : ''}
          onClose={(link) => {
            figmaLink.current = link.trim() ? { opening: figmaFor, link } : null;
            setFigmaFor(null);
          }}
        />
      )}
      {/* Title, search, the two tabs and, on Sections, the category menu: nothing else stands above the list (#6828). */}
      <div className="panel-head insert-title">
        <h3>Insert</h3>
      </div>
      {/* Search and the category menu stand in an edge that keeps the list's scrollbar gutter, so their right edge
          meets the tiles' whether scrollbars overlay the list or take room beside it. */}
      <div className="insert-edge">
        <div className="search insert-search">
          <Search aria-hidden="true" />
          <input
            ref={searchRef}
            className="input"
            role="combobox"
            aria-expanded={!!query && total > 0}
            aria-controls={query && total ? `${id}-results` : undefined}
            aria-autocomplete="list"
            aria-activedescendant={query && total && at >= 0 ? `${id}-r${at}` : undefined}
            placeholder="Search sections and elements"
            aria-label="Search sections and elements"
            value={q}
            spellCheck={false}
            onChange={(e) => search(e.target.value)}
            onKeyDown={onSearchKey}
            onFocus={() => {
              setTyping(true);
              peekResult();
            }}
            onBlur={() => {
              setTyping(false);
              if (query) setPeek(null);
            }}
          />
          {q && (
            <Tooltip side="right" label="Clear search" shortcut="clearSearch">
              <button className="icon-btn sm insert-clear" aria-label="Clear search" onClick={clear}>
                <X />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
      {/* Hidden while searching, which reaches both tabs. */}
      {!query && (
        <div className="insert-tabs" role="tablist" aria-label="What to add" onKeyDown={onTabKey}>
          {tabs.map((t) => (
            <button
              key={t.value}
              id={`${id}-tab-${t.value}`}
              role="tab"
              className="tab"
              aria-selected={tab === t.value}
              aria-controls={`${id}-panel`}
              tabIndex={tab === t.value ? 0 : -1}
              onClick={() => chooseTab(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {!query && tab === 'sections' && sectionEntries.length > 0 && (
        <div className="insert-edge insert-category-edge">
          <select
            className="select sm insert-category"
            aria-label="Category"
            value={shownCategory}
            onChange={(e) => {
              setCategory(e.target.value);
              setPeek(null);
              if (bodyRef.current) bodyRef.current.scrollTop = 0;
              browseTop.current = 0;
            }}
          >
            <option value={ALL_SECTIONS}>All sections</option>
            {sectionEntries.map(([key, list]) => (
              <option key={key} value={key}>
                {list[0].group}
              </option>
            ))}
          </select>
        </div>
      )}
      <p className="sr-only" role="status">
        {found}
      </p>
      {(['section', 'block', 'element'] as const).map((k) => (
        <span key={k} id={`${id}-to-${k}`} hidden>
          {where[k] ? withWhy(`${KIND_SUBJECT[k]} ${where[k]!.lead} ${placeText(where[k]!)}`, why[k]) : ''}
        </span>
      ))}
      {[...slotItems, ...elements.filter(ownLine), ...allSections.filter(ownLine)].map((it) => {
        const w = whereOf(it);
        return (
          <span key={it.key} id={`${id}-to-${it.key}`} hidden>
            {w ? withWhy(`Goes ${w.lead} ${placeText(w)}`, whyOf(it)) : it.spec.primitive === 'slot' ? SLOT_NO_PLACE : ''}
          </span>
        );
      })}
      <div
        className="panel-body insert-body"
        ref={bodyRef}
        id={`${id}-panel`}
        {...(query ? {} : { role: 'tabpanel', 'aria-labelledby': `${id}-tab-${tab}` })}
        onKeyDown={gridKeys}
        onFocus={onBodyFocus}
        onBlur={onBodyBlur}
        onScroll={onBodyScroll}
      >
        {query ? (
          total ? (
            <div
              className="insert-results"
              role="listbox"
              id={`${id}-results`}
              aria-label="Results"
              onMouseLeave={(e) => document.activeElement !== searchRef.current && hidePeek(undefined, leftTowardPeek(e) ? 500 : 200)}
            >
              {results.map((it, i) => (
                <Tooltip
                  side={canvasSide()}
                  offset={pastSidebar}
                  key={it.key}
                  label={peekable(it.kind) ? undefined : it.name}
                  // The name is said again only when it is cut short: what else the row holds (its words for a screen
                  // reader) is no reason to.
                  clipped={peekable(it.kind) ? true : '.txt strong'}
                  state={refusalOf(it) ?? (!fromTheme(it) && it.description ? it.description : undefined)}
                  // A layout the arrows highlight while search has the cursor says its shape (or why it can't go
                  // there), as its tile does on keyboard focus. Until the pointer moves or presses again, the other
                  // results' tooltips stay silent, so a pointer resting on one never takes that over.
                  show={it.group === COLUMN_LAYOUTS ? typing && keyed && it === current : undefined}
                  silent={typing && keyed && it !== current}
                >
                  <div
                    id={`${id}-r${i}`}
                    role="option"
                    data-kind={it.kind}
                    data-key={it.key}
                    data-refused={refusalOf(it) ? '' : undefined}
                    aria-disabled={refusalOf(it) ? true : undefined}
                    aria-selected={it === current}
                    aria-describedby={describedBy(it)}
                    className={`insert-result${it === current ? ' active' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setKeyed(false);
                    }}
                    onContextMenu={
                      themeEntry(it)
                        ? (e) => {
                            e.preventDefault();
                            menu.open(e.clientX, e.clientY, manage(it), `Manage ${it.name}`, searchRef.current);
                          }
                        : undefined
                    }
                    onMouseMove={() => {
                      if (document.documentElement.classList.contains('insert-dragging')) return;
                      setKeyed(false);
                      if (i !== at) highlight(i);
                      else if (!peek) peekResult();
                    }}
                    {...dragFrom(it)}
                    onClick={(e) => {
                      searchRef.current?.focus({ preventScroll: true });
                      if (!endsDrag(e)) void add(it);
                    }}
                  >
                    {fromTheme(it) ? (
                      <span className={`insert-thumb${justAdded(it) ? ' done' : ''}`} aria-hidden="true">
                        {justAdded(it) && (
                          <span className="insert-thumb-done">
                            <Check />
                          </span>
                        )}
                        <SectionThumb it={it} size="thumb" />
                      </span>
                    ) : it.group === COLUMN_LAYOUTS ? (
                      // A column layout found by search keeps its picture, in the thumbnail's frame.
                      <span className={`insert-thumb layout${justAdded(it) ? ' done' : ''}`} aria-hidden="true">
                        {justAdded(it) && (
                          <span className="insert-thumb-done">
                            <Check />
                          </span>
                        )}
                        <LayoutSketch spec={it.spec} off={!!refusalOf(it)} />
                      </span>
                    ) : (
                      iconFor(it)
                    )}
                    <span className="txt">
                      <strong>
                        <bdi>{it.name}</bdi>
                      </strong>
                      <small>
                        {/* Read after the name with a pause, never run into it. */}
                        <span className="sr-only">, </span>
                        {fromTheme(it) ? groupLine(it) : it.group === COLUMN_LAYOUTS ? 'Column layout' : 'Basic element'}
                      </small>
                    </span>
                    {description(it)}
                  </div>
                </Tooltip>
              ))}
            </div>
          ) : (
            <div className="insert-none">
              <SearchX aria-hidden="true" />
              <strong>Nothing matches “{q.trim()}”</strong>
              <span>Try a shorter or more general word, like “text”, “image” or “contact”.</span>
              <button className="btn btn-sm" onClick={clear}>
                Clear search
              </button>
            </div>
          )
        ) : tab === 'sections' ? (
          sectionEntries.length ? (
            sectionEntries
              .map(([key, list], gi) => ({ key, list, gi }))
              .filter((g) => shownCategory === ALL_SECTIONS || g.key === shownCategory)
              .map((g) => sectionGroup(g.key, g.list, g.gi, shownCategory !== ALL_SECTIONS))
          ) : (
            <p className="insert-empty">The site’s theme has no sections to add.</p>
          )
        ) : (
          <>
            {slotItems.length > 0 && elementGroup('slots', SLOTS, slotItems)}
            {elementGroup(
              'columns',
              COLUMN_LAYOUTS,
              elements.filter((it) => it.group === COLUMN_LAYOUTS)
            )}
            {elementGroup(
              'basics',
              'Basic elements',
              elements.filter((it) => it.group !== COLUMN_LAYOUTS)
            )}
            {blockEntries.map(([key, list], gi) => (
              <section key={key} className="insert-group" data-kind="block" data-group="blocks" aria-labelledby={`${id}-b${gi}`}>
                <h4 className="insert-head" id={`${id}-b${gi}`}>
                  {list[0].group}
                </h4>
                <TileGrid
                  items={list}
                  labelledBy={`${id}-b${gi}`}
                  className="list pictures"
                  cols={1}
                  render={(it) =>
                    tileTip(
                      it,
                      <button
                        className={`insert-tile section${justAdded(it) ? ' just-added' : ''}`}
                        {...tileProps(it)}
                        onContextMenu={manageMenu(it)}
                      >
                        <SectionThumb it={it} />
                        <span className="insert-label">
                          <strong>{it.name}</strong>
                          {badge(it)}
                        </span>
                        {description(it)}
                      </button>,
                      { label: it.name, clipped: '.insert-label strong' }
                    )
                  }
                />
              </section>
            ))}
          </>
        )}
      </div>
      {peekItem && peek && panelRect && fromTheme(peekItem) && (
        <InsertPeek
          it={peekItem}
          anchor={peek.rect}
          panel={panelRect}
          option={null}
          map={refusalOf(peekItem) || wrapped(planOf(peekItem)) ? null : neighboursAt(st, planOf(peekItem).at)}
          placement={wrappedPlacement(peekItem)}
          refused={refusalOf(peekItem)}
          onEnter={keepPeek}
          onLeave={searching && document.activeElement === searchRef.current ? keepPeek : () => hidePeek(peek.key)}
        />
      )}
    </div>
  );
}
