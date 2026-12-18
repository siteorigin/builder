import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  Search,
  Code,
  CornerDownRight,
  Check,
  Plus,
  SearchX,
  X,
  ChevronsDown,
  Ellipsis,
  Pencil,
  Trash2,
  FileText,
  PanelTop,
  PanelBottom,
  Component,
  SwatchBook,
  Undo2,
  ChevronDown,
  FileCode2,
  Download,
  Upload,
  LayoutTemplate,
  SquareDashed,
  Library,
  BookmarkPlus,
  Copy,
  RefreshCw,
  ClipboardCopy,
  ClipboardPaste,
  CodeXml,
  Frame,
  Import
} from 'lucide-react';
import { LucideIcon } from '../components/InsertIcon';
import type { ComponentDefinition, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import { focusInserted } from '../lib/insert-focus';
import { readyMadeIndex } from '../lib/preview-place';
import type { ComponentPreviewSpec } from '@shared/component-preview';
import type { ComponentImportResult, SavedComponent } from '@shared/api';
import { childLists, placesOf } from '@engine/tree';
import { dependentsOf } from '@engine/definitions';
import { catalogueComponent, CATEGORY_LABELS } from '@catalogue/index';
import type { PackTree } from '@catalogue/content';
import type { ComponentPreviews } from '@catalogue/pack';
import { api, commitOps, getState, setState, toast, undoAction, useStore } from '../store';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { useEditorDirection } from '../lib/i18n';
import { perfMark, perfOn, picturesOf } from '../lib/perf';
import { copyComponent } from '../lib/clipboard';
import { isRemoteShell, shellRole } from '../lib/remote-session';
import {
  afterEarly,
  insert,
  insertionPoint,
  insertPattern,
  insertPlan,
  collectionDesignOffered,
  openArchiveLayout,
  openComponentStudio,
  openLayout,
  selectPage,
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
import {
  ALL_VIEW,
  foreignRootRefusal,
  insertThemes,
  settledView,
  SITE_VIEW,
  themeComponentItems,
  viewShows,
  type ThemeView
} from '../lib/insert-themes';
import { forkFamilies, insertableOwn, insertableSaved, usedTimes, type ComponentUsage } from '../lib/component-library';
import { SLOT_NO_PLACE, unplacedSlots } from '../lib/slot-contract';
import {
  carriesAcross,
  exportComponentFile,
  exportSavedFile,
  insertSaved,
  removeFromLibrary,
  saveToLibrary,
  updateInLibrary
} from '../lib/saved-components';
import { beginInsertDrag } from '../lib/insert-drag';
import { forgetInsert } from '../lib/clip-keys';
import { placementMap } from '../lib/placement-map';
import { documentOrder, whereIn } from '../lib/removal-review';
import { ownerLabel, treeFor } from '@shared/model';
import { narrowLayout } from '../lib/layout';
import { afterOverlaysClose, gridKeys, openMenus, useGridTabStops, useMenu, type MenuItem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { pageShowing, partName } from '@shared/page-shell';
import { SectionPicture, type SectionPart } from '../components/SectionPicture';
import { ComponentThumb, SavedComponentThumb } from '../components/ComponentThumb';
import { useSavedLibrary } from '../lib/use-saved-library';
import { axesOf } from '@shared/variants';
import './InsertPanel.css';
import { listOf } from '../lib/list-of';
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
type Kind = 'section' | 'block' | 'element' | 'component' | 'saved';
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
  code?: boolean;
  /** Project components: how many times it is placed. */
  uses?: number;
  /** Project components: where it is used, in a few words, and whether it is unused (or needed only by code). */
  usage?: Usage;
  /** Project components: listed under the component it was copied from (Make unique), one step in. */
  depth?: 0 | 1;
  /** Project components: the component this one is a separate copy of, by name. */
  copyOf?: string;
  /** Project components: the theme section this one is the project's copy of, by name. */
  themeCopy?: string;
  /** A component from the personal library (#372), inserted into this project from there. */
  saved?: SavedComponent;
  /** One of an installed theme's patterns (ready-filled sections), inserted with pattern.insert. */
  pattern?: { packId: string; id: string };
  /** A pattern without a thumbnail of its own: the thumbnails of the sections it places, top to bottom. */
  stack?: SectionPart[];
  /** A theme's section or block: the theme it comes from (#3797), `own` for the site's. */
  theme?: { id: string; name: string; own: boolean };
}

/** Where a project component is used (see usageOf). */
type Usage = ComponentUsage;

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
 * A larger look at a saved component beside the panel: the component itself, rendered live; what it is (a design,
 * code, a copy of another); where it is used; and where it lands among the sections around it. Like the section
 * preview it is never a target and is hidden from assistive technology, which hears the same from the row.
 */
function LibraryPeek({
  it,
  def,
  st,
  anchor,
  panel,
  map,
  placement,
  refused,
  onEnter,
  onLeave
}: {
  it: Item;
  def: ComponentDefinition;
  st: ProjectState;
  anchor: DOMRect;
  panel: DOMRect;
  map: Neighbours | null;
  placement?: { lead: string; target: string } | null;
  refused?: string | null;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const top = usePeekTop(ref, anchor, panel);
  const left = peekLeft(panel, useEditorDirection() === 'rtl');
  const usage = it.usage;
  const what = def.kind === 'code' ? 'Code component' : 'Your design';
  const lineage = it.variant
    ? `${it.variant.axis.toLowerCase()} option`
    : it.copyOf
      ? `separate copy of ${it.copyOf}`
      : it.themeCopy
        ? `copy of the theme’s ${it.themeCopy} section`
        : null;
  return createPortal(
    <div
      ref={ref}
      className="insert-peek lib"
      style={{ left, top: top ?? Math.round(anchor.top), visibility: top === null ? 'hidden' : undefined }}
      aria-hidden="true"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <span className="insert-peek-shot">
        <LivePreview
          key={it.key}
          label={it.variant?.option}
          maxH={Math.max(96, Math.min(LIVE_MAX_H, window.innerHeight - 420))}
          spec={{ definitionId: def.id, ...(it.spec.variants ? { variants: it.spec.variants } : {}) }}
          fallback={<DesignSketch def={def} st={st} />}
        />
      </span>
      <span className="insert-peek-name">
        <strong>{it.name}</strong>
        {it.variant && <span className="insert-peek-option">{it.variant.option}</span>}
      </span>
      <span className="insert-peek-kind">
        {def.kind === 'code' ? <Code /> : <Component />}
        <span>{lineage ? `${what}, ${afterComma(lineage)}` : what}</span>
      </span>
      {it.description && <span className="insert-peek-desc">{it.description}</span>}
      {usage && (
        <span className={`insert-peek-usage ${usage.status}`}>
          <b>
            {(it.variant ? 'The component is ' : '') +
              (usage.status === 'used'
                ? `${it.variant ? usage.short.toLowerCase() : usage.short}:`
                : usage.status === 'needed'
                  ? it.variant
                    ? 'not placed, but needed by code'
                    : 'Not placed, but needed by code'
                  : it.variant
                    ? 'not used anywhere yet'
                    : 'Not used anywhere yet')}
          </b>
          {usage.status === 'used' &&
            ` ${usage.places.slice(0, 4).join(', ')}${usage.places.length > 4 ? ` and ${usage.places.length - 4} more` : ''}`}
        </span>
      )}
      {map && <PlacementMap map={map} name={fullName(it)} />}
      {!map && <PeekPlacement placement={placement} refused={refused} />}
    </div>,
    document.body
  );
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

/** Saved components shown before "Show all", so a large library never buries the built-in catalogue. */
const MINE_SHOWN = 4;
/** What a search reads for New code component, which Developer mode adds to the results (#4120). */
const NEW_CODE_SEARCH = { name: 'New code component', hay: 'new code component developer svelte source' };

/** The tiles and results that open a larger preview beside the panel: sections and saved components. */
const peekable = (kind?: string) => kind === 'section' || kind === 'block' || kind === 'component';
/** A theme component's tile: a section, or a block, which is pictured the same way. */
const fromTheme = (it: Item) => it.kind === 'section' || it.kind === 'block';
/** One of the site's theme's own catalogue entries (not a pattern, nor another theme's), which has a menu of its own. */
const themeEntry = (it: Item) => fromTheme(it) && !it.pattern && !!it.spec.componentId && !it.spec.packId;
/** Another installed theme's section or block, named by its theme wherever it shows. */
const foreignTheme = (it: Item) => (it.theme && !it.theme.own ? it.theme.name : null);

/** The group of a theme's patterns. */
const PATTERNS = 'Patterns';

const SLOTS = 'Slots';
/** What the strip says of an item the place it would go does not take: it can still be dragged somewhere that does. */
const REFUSED_LINE = 'Can’t go here: select another place or drag it';
const KIND_SUBJECT: Record<Kind, string> = {
  section: 'Sections go',
  block: 'Blocks go',
  element: 'Elements go',
  component: 'Components go',
  saved: 'Saved components go'
};
/** The personal library's group (#372): components saved from any project, for every project. */
const SAVED_GROUP = 'Saved across projects';

/** How far, in pixels, a pressed tile moves before it is dragged rather than clicked. */
const DRAG_START = 5;

/** How the confirmation stays up after an insert, unless the selection moves on first. */
const ADDED_MS = 6000;

/** A section's choice in Variants: its option, or the section as the theme ships it. */
const optionLabel = (it: Item) => it.variant?.option ?? 'Theme default';
/** A capitalised word as it reads after a comma ("Used once" becomes "used once"); an acronym ("CTA") keeps its case. */
const afterComma = (t: string) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
/** The name an inserted item is called by in history and the confirmation: "Centered hero (Dark)". */
const fullName = (it: Item) => (it.variant ? `${it.name} (${it.variant.option})` : it.name);

/** One line of the destination strip: an item in bold, what happens, and the place in bold. `why`: why it goes beside
 *  the selected section rather than inside it (see besideClosed), which the row itself says short of its name, since the
 *  place above it names the section. */
type Line = { name?: string; verb: string; target?: string; full?: string; why?: string | null };
const lineText = (l: Line) => withWhy(l.full ?? [l.name, l.verb, l.target].filter(Boolean).join(' '), l.why);
/** A place in words, then why it is there, as sentences of their own. */
const withWhy = (text: string, why: string | null | undefined) => (why ? `${text}. ${why}.` : text);
/** A placement on a row of its own, compact: "New section after", "After", "Inside", "At the end of". */
const placeLead = (lead: string) => {
  const short = lead.replace(/^in a new section /, 'new section ');
  return short[0].toUpperCase() + short.slice(1);
};
/**
 * A line with no item is a sentence over up to two rows. An item's line gives the item one row and its placement the
 * other, and a placement row keeps its relation ("new section after") whole and shortens the place's name if it must.
 */
function Placement({ verb, target, stacked }: { verb: string; target?: string; stacked?: boolean }) {
  return (
    <span className={`rl${stacked ? ' stacked' : ''}`}>
      <span className="rel">{verb}</span>
      {target && <b className="tgt">{target}</b>}
    </span>
  );
}
function LineText({ line, row }: { line: Line; row?: boolean }) {
  if (row) return <Placement verb={line.verb} target={line.target} stacked />;
  if (line.name)
    return (
      <>
        <span className="nm">
          <b>{line.name}</b>
        </span>
        <Placement verb={line.verb} target={line.target} />
        {line.why && <span className="why">No place for more inside</span>}
      </>
    );
  return (
    <>
      {line.verb} {line.target && <b>{line.target}</b>}
    </>
  );
}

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

/** Whether the Insert panel lists every variant of a section, remembered on this computer. */
const VARIANTS_KEY = 'insert.variants';
function readShowVariants(): boolean {
  try {
    return localStorage.getItem(VARIANTS_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Show a component's placement on a page or in the shared header or footer, as the project is now: a menu opened
 * earlier may name a page or placement that has gone since. The shared areas are shown on the current page, or the
 * first page that shows them.
 */
function showPlacement(definitionId: string, owner: OwnerRef, nodeId?: string): boolean {
  const s = getState();
  const st = s.snapshot?.state;
  const place = st && placesOf(st, definitionId).find((p) => p.owner.kind === owner.kind && p.owner.id === owner.id);
  if (!st || !place) return (void toast('That placement has been removed since the menu opened.', 'info'), false);
  if (nodeId && !place.nodeIds.includes(nodeId))
    return (void toast('That placement has been removed since the menu opened.', 'info'), false);
  // A collection's layout is shown on one of its entries, as editing it shows it.
  if (owner.kind === 'template') {
    openLayout(owner.id);
    setState({ selection: { owner, instancePath: [], nodeId: nodeId ?? place.nodeIds[0] }, rightTab: 'inspect', dockOpen: true });
    return true;
  }
  const current = s.definitionMode?.returnPageId ?? s.pageId;
  const pageId = owner.kind === 'page' ? owner.id : pageShowing(st, owner.id, current);
  if (nodeId && !place.nodeIds.includes(nodeId))
    return (void toast('That placement has been removed since the menu opened.', 'info'), false);
  if (!pageId) return (void toast(`No page shows ${partName(owner.id)}, so this placement is not visible anywhere.`, 'info'), false);
  selectPage(pageId);
  setState({ selection: { owner, instancePath: [], nodeId: nodeId ?? place.nodeIds[0] }, rightTab: 'inspect', dockOpen: true });
  return true;
}

/**
 * Edit a component's design everywhere, the way the Inspector does: at its first placement on a page or in the
 * shared header or footer, through the same dialog, which says how many placements change.
 */
function editEverywhere(definitionId: string) {
  const st = getState().snapshot?.state;
  const now = getState();
  const current = now.definitionMode?.returnPageId ?? now.pageId;
  // A page placement first, else a shared header or footer that some page shows.
  const places = st ? placesOf(st, definitionId) : [];
  const first =
    places.find((p) => p.owner.kind === 'page') ??
    places.find((p) => p.owner.kind === 'shell' && !!st && !!pageShowing(st, p.owner.id, current));
  if (!first || !showPlacement(definitionId, first.owner)) return;
  const sel = getState().selection;
  if (sel && sel.nodeId === first.nodeIds[0]) setState({ modal: { kind: 'edit-definition', ref: sel } });
}

/**
 * The place part of a usage line: the place's name gives way before its "+N" does. After the line's words it follows a
 * comma (`lead`); after a chip, which sets itself apart, a space.
 */
function InsertItemLocation({ text, lead = ', ' }: { text: string; lead?: string }) {
  if (!text) return null;
  const more = / \+\d+$/.exec(text)?.[0];
  return (
    <span className="at">
      <span className="nm">
        {lead}
        {more ? text.slice(0, -more.length) : text}
      </span>
      {more && <span className="more">{more}</span>}
    </span>
  );
}

/**
 * Tiles in a two-column APG grid: one tab stop, arrow keys between tiles, Enter or Space to add. With `aside`, each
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
  cols?: 1 | 2;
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
  // What the destination line describes: the item under the pointer, else the one with keyboard focus (by key), else
  // the group scrolled to the top of the list. 'new' is the New code component action, which opens an editor instead
  // of inserting anywhere, and 'new-component' is Create component, which opens its dialog.
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState<Kind | null>(null);
  const [allMine, setAllMine] = useState(false);
  const [narrow, setNarrow] = useState(false);
  // The tile that had focus as the panel crossed the narrow width: its grid regroups into rows of another size, which
  // moves the tile under another row and drops its focus, so it takes focus again once the rows are rebuilt.
  const narrowRefocus = useRef<string | null>(null);
  const [showVariants, setShowVariants] = useState(readShowVariants);
  const toggleVariants = () => {
    const next = !showVariants;
    setShowVariants(next);
    try {
      localStorage.setItem(VARIANTS_KEY, next ? '1' : '0');
    } catch {
      // Not remembered, but shown.
    }
  };
  const browseTop = useRef(0);
  // The last insert, confirmed in the strip with an Undo for it. `entryId`: the history entry it made, so that Undo
  // takes back that change and no other.
  type NextInsert = { key: string; tile?: HTMLElement; keyboard: boolean; target: typeof selection };
  const [added, setAdded] = useState<{
    key: string;
    kind: Kind;
    name: string;
    where: Where;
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
  // The pointer, or focus, is on the confirmation (its Undo): it stays up until both have left.
  const [holdPointer, setHoldPointer] = useState(false);
  const [holdFocus, setHoldFocus] = useState(false);
  const hold = holdPointer || holdFocus;
  const adding = useRef<{ key: string; next?: Promise<NextInsert | undefined> } | null>(null);
  /** The press that began on a tile became a drag onto the canvas: the click it ends with adds nothing. */
  const dragged = useRef(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const menu = useMenu();
  useGridTabStops(bodyRef);
  const revision = snap?.revision;
  // The component whose manage menu is open. Once it has gone (the AI, an Undo) its menu closes; anything else the
  // menu offers is checked again when it is chosen.
  const menuFor = useRef<string | null>(null);
  // The theme a theme section's open menu was opened for: another theme can use the same section names, so once the
  // site's theme changes, that menu closes rather than copy the new theme's section.
  const menuTheme = useRef<string | null>(null);
  /** The latest `manageRows`, which an open manage menu reads on each render so it says what is true now. */
  const latestManage = useRef<(it: Item) => MenuItem[]>(() => []);
  // The component deleted from its menu, until it has gone. Its row goes with it, and focus stays in the library
  // (else search) rather than falling to the page, where the next Delete would remove the canvas selection.
  const refocus = useRef<{ id: string; index: number } | null>(null);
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
    if (menuFor.current && snap && !Object.hasOwn(snap.state.components, menuFor.current)) menu.close();
    if (menuTheme.current && snap && snap.state.site.themeId !== menuTheme.current) menu.close();
    if (!refocus.current || !snap || Object.hasOwn(snap.state.components, refocus.current.id)) return;
    const { index } = refocus.current;
    refocus.current = null;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    // The row that took the deleted one's place, else the one before it.
    const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('.insert-group[data-kind="component"] .insert-tile.project') ?? [])];
    const next =
      rows[Math.min(index, rows.length - 1)] ??
      bodyRef.current?.querySelector<HTMLElement>('.insert-group[data-kind="component"] [role="gridcell"] > *');
    if (next) {
      for (const c of next.closest('[role="grid"]')?.querySelectorAll<HTMLElement>('[role="gridcell"] > *') ?? [])
        c.tabIndex = c === next ? 0 : -1;
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest' });
    } else searchRef.current?.focus({ preventScroll: true });
  }, [revision]);
  // Which themes' sections and blocks browsing shows (#3797): the site's own unless another is chosen. Kept while the
  // panel is open on this project; another project, or another site theme, starts again from the site's own.
  const [themeView, setThemeView] = useState<{ view: ThemeView; for: string } | null>(null);
  // Import from Figma (#5378): open for the project it was opened on, with the link last typed there kept for next time.
  const [figmaFor, setFigmaFor] = useState<string | null>(null);
  const figmaLink = useRef<{ opening: string; link: string } | null>(null);
  // Worked out again when the themes are loaded again (installed, removed, or development themes reloaded, #3781).
  const packs = useStore((s) => s.packs);
  const guest = useStore(isRemoteShell);
  // A live session's viewer browses Insert but adds nothing: no paste from Webflow or of HTML for them.
  const viewerOnly = useStore((s) => shellRole(s) === 'viewer');
  // Import from Figma asked for from Import or the command menu (#5458): opened once Insert shows, in its own project.
  const figmaAsk = useStore((s) => (s.toolRequest?.tool === 'figma' ? s.toolRequest : null));
  useEffect(() => {
    if (!figmaAsk) return;
    setState({ toolRequest: null });
    const now = getState().snapshot;
    if (now && figmaAsk.opening === now.workspaceKey && !guest && !now.readOnly) setFigmaFor(now.workspaceKey);
  }, [figmaAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  const themeScope = snap ? `${snap.workspaceKey}\u0000${snap.state.site.themeId}` : '';
  // The release the site adopted too (#5351): its own theme is offered as that release ships it.
  const offered = useMemo(
    () => (snap ? insertThemes(snap.state, guest) : []),
    [snap?.state.site.themeId, snap?.state.themeLock?.theme, packs, guest]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const themeItems = useMemo(
    () => (snap ? themeComponentItems(snap.state, offered, showVariants) : []),
    [snap?.state, offered, showVariants]
  );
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
  useEffect(() => setActive(0), [q, showVariants]);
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
  useEffect(peekResult, [active, q, showVariants, id, reveal]);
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
  }, [narrow]);
  useEffect(() => {
    if (!added) {
      setHoldPointer(false);
      setHoldFocus(false);
      return;
    }
    if (hold) return;
    const t = setTimeout(() => setAdded(null), ADDED_MS);
    return () => clearTimeout(t);
  }, [added, hold]);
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
  // The personal library (#372), listed for the project open now (lib/use-saved-library), whenever Insert opens.
  const { library, saved: savedList } = useSavedLibrary(open);
  // The saved row taken out of the library from its menu, until the list without it is shown: focus stays in the list
  // (else search) rather than falling to the page, where the next Delete would remove the canvas selection.
  const savedRefocus = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    // A list asked for before the removal still has the row: wait for the one without it.
    if (!savedRefocus.current || library?.list.some((c) => c.id === savedRefocus.current!.id)) return;
    const { index } = savedRefocus.current;
    savedRefocus.current = null;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('.insert-group[data-kind="saved"] .insert-tile.saved') ?? [])];
    const next = rows[Math.min(index, rows.length - 1)];
    if (next) {
      for (const c of next.closest('[role="grid"]')?.querySelectorAll<HTMLElement>('[role="gridcell"] > *') ?? [])
        c.tabIndex = c === next ? 0 : -1;
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest' });
    } else searchRef.current?.focus({ preventScroll: true });
  }, [library]);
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
  const view = settledView(themeView?.for === themeScope ? themeView.view : SITE_VIEW, offered, st.site.themeId);
  const allSections: Item[] = themeItems;
  const sections: Item[] = allSections.filter((it) => viewShows(view, it.theme!.id, st.site.themeId));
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
    description: '',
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
  // Code components show only in Developer mode, as its setting promises. The library reads by name, and a separate
  // copy (Make unique) sits under the component it was copied from, so a family stays together (component-library).
  const mine: Item[] = forkFamilies(insertableOwn(st, dev), st).flatMap(({ entry, depth }): Item[] => {
    const d = entry.def;
    const from = entry.lineage.copyOf;
    const copyOf = from?.owner === 'project' ? from.name : undefined;
    const themeCopy = from?.owner === 'theme' ? from.name : undefined;
    const usage = entry.usage;
    const base: Item = {
      key: `c:${d.id}`,
      kind: 'component',
      name: d.name,
      description: d.description ?? '',
      hay: `${d.name} ${d.description ?? ''} ${d.kind === 'code' ? 'code ' : ''}component ${copyOf ? `copy ${copyOf}` : ''} ${themeCopy ? `theme copy ${themeCopy}` : ''} ${usage.status === 'unused' ? 'unused' : ''}`.toLowerCase(),
      group: 'Your components',
      spec: { definitionId: d.id },
      code: d.kind === 'code',
      uses: usage.count,
      usage,
      depth,
      ...(copyOf ? { copyOf } : {}),
      ...(themeCopy ? { themeCopy } : {})
    };
    if (!showVariants) return [base];
    // In Variants, a component's own options follow it, each inserting (and previewing) with that option chosen; the
    // component's own row names the look it has by default.
    const options = axesOf(d).flatMap(([axis, a]) =>
      Object.entries(a.options)
        .filter(([option]) => option !== a.default)
        .map(([option, o]): Item => {
          const label = o.label.trim().toLowerCase() === 'default' ? `Default ${a.label.toLowerCase()}` : o.label;
          return {
            ...base,
            key: `${base.key}~${axis}=${option}`,
            hay: `${base.hay} ${a.label} ${label} option variant`.toLowerCase(),
            spec: { definitionId: d.id, variants: { [axis]: option } },
            variant: { option: label, axis: a.label },
            depth: 1
          };
        })
    );
    const named = axesOf(d)
      .map(([, a]) => a.options[a.default]?.label)
      .filter((l): l is string => !!l && l.trim().toLowerCase() !== 'default');
    return [
      options.length && named.length ? { ...base, defaults: listOf(named), hay: `${base.hay} ${named.join(' ')}`.toLowerCase() } : base,
      ...options
    ];
  });

  // Saved components that would bring code show only in Developer mode, as Your components' code does.
  const savedItems: Item[] = insertableSaved(st, savedList, dev).map(({ saved: c }) => ({
    key: `saved:${c.id}`,
    kind: 'saved',
    name: c.name,
    description: c.description ?? '',
    hay: `${c.name} ${c.description ?? ''} ${c.code ? 'code ' : ''}component saved library ${c.from ?? ''}`.toLowerCase(),
    group: SAVED_GROUP,
    spec: {},
    code: c.code,
    saved: c
  }));

  const byKey = new Map([...mine, ...savedItems, ...allSections, ...patternItems, ...slotItems, ...elements].map((it) => [it.key, it]));

  const query = q.toLowerCase().trim();
  // A section in Variants is ranked by the name it shows ("Centered hero Dark"), and by its own name, so typing the
  // section's name still finds it first.
  const shown = (it: Item) => ((fromTheme(it) && showVariants) || it.variant ? `${it.name} ${optionLabel(it)}` : it.name);
  // Search reaches every offered theme's components, whichever themes browsing shows.
  const results = searchItems([...mine, ...savedItems, ...allSections, ...patternItems, ...slotItems, ...elements], query, shown);
  // New code component is found by search too (#4120), listed after what can be inserted, so Enter's default stays an
  // insert while there is one. Not for a live session's guest, who writes no code, nor over a read-only project.
  const writesCode = dev && !guest && !snap.readOnly;
  const offersCode = writesCode && searchItems([NEW_CODE_SEARCH], query).length > 0;
  const total = results.length + (offersCode ? 1 : 0);
  // The asked-for result, wherever it ranks. Until it is listed (the library is still loading) nothing is highlighted,
  // so Enter never adds another in its place. The highlight follows it, and stays on it once it is let go.
  const askedAt = asked ? results.findIndex((r) => r.key === asked.key) : -1;
  if (askedAt >= 0 && askedAt !== active) setActive(askedAt);
  const at = asked ? askedAt : Math.min(active, total - 1);
  const highlight = (i: number) => {
    release();
    setActive(i);
  };
  const codeActive = offersCode && at === results.length;
  const current = codeActive ? undefined : results[at];
  const writeCode = () => setState({ modal: { kind: 'new-code' } });
  // What Enter in search does, and a click on the strip that names it (#5303): adds the highlighted result, or opens the
  // code editor for New code component.
  const addAimed = (keyboard = false) => {
    if (current) void add(current, undefined, keyboard);
    else if (codeActive) writeCode();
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
      // A saved component goes in as it went in where it was saved: among the sections, or into the selected layout.
      // A slot's placeholder goes where the Slots section puts one, not where other elements go (see insertPlan).
      // A theme's block goes where an element goes, into the selected layout.
      const as = it.kind === 'saved' ? it.saved!.role : it.spec.primitive === 'slot' ? 'slot' : it.kind === 'block' ? 'element' : it.kind;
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
  // be dragged somewhere else. A saved component, whose design is read only once it is imported, and a pattern, whose
  // tile names only the section it shows, are refused only by what holds for any block: a full slot, or nowhere but
  // inside a span or paragraph container.
  const refusals = new Map<string, string | null>();
  const refusalOf = (it: Item): string | null => {
    if (!refusals.has(it.key))
      refusals.set(
        it.key,
        it.saved || it.pattern
          ? placeRefusal(st, planOf(it).at, {})
          : (foreignRootRefusal(it.spec, planOf(it)) ?? placeRefusal(st, planOf(it).at, it.spec))
      );
    return refusals.get(it.key)!;
  };
  // Components as a group go to one place only when each of them does.
  const componentTo = groupWhere(mine.map(whereOf));
  const slotsTo = groupWhere(slotItems.map(whereOf));
  const savedTo = groupWhere(savedItems.map(whereOf));
  // The blocks shown go where elements do, unless they go beside a selected Badge (see specPlace): said only when they agree.
  const blocksShown = sections.filter((it) => it.kind === 'block');
  const blockTo = blocksShown.length ? groupWhere(blocksShown.map(whereOf)) : elementTo;
  const where: Record<Kind, Where> = { section: sectionTo, block: blockTo, element: elementTo, component: componentTo, saved: savedTo };
  const groupWhy = (items: Item[]) => {
    const first = items.length ? whyOf(items[0]) : null;
    return items.every((it) => whyOf(it) === first) ? first : null;
  };
  const elementWhy = besideClosed(st, elementAt, 'element', slotTarget ? null : selection);
  const why: Record<Kind, string | null> = {
    section: null,
    block: blocksShown.length ? groupWhy(blocksShown) : elementWhy,
    element: elementWhy,
    component: groupWhy(mine),
    saved: groupWhy(savedItems)
  };
  /** Whether an element or block says where it goes itself: its place moved, or its group has no one place to say. */
  const ownLine = (it: Item) =>
    ownPlace(it) || ((it.kind === 'element' || it.kind === 'block') && it.spec.primitive !== 'slot' && !where[it.kind]);
  // Your components, and the saved ones beside them, lead the panel once there is any (or code can be written).
  // An empty library waits after the palette, its way in beside it, whatever else there is.
  const lead = mine.length > 0;
  // The first group shown speaks for the panel at rest: the library that leads, else the theme's sections (or, with
  // none, the column layouts).
  const topKind: Kind = mine.length ? 'component' : savedItems.length ? 'saved' : 'element';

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
    // Not tried: the tile, its tooltip and the line under the search already say why it can't go where it would.
    if (refusalOf(it)) return;
    adding.current = { key: it.key };
    clearTimeout(peekTimer.current);
    setPeek(null);
    try {
      const to = whereOf(it);
      const before = getState().selection;
      const prior = getState().snapshot;
      const project = prior?.workspaceKey;
      const name = fullName(it);
      // A saved one's place is worked out again as it is inserted, with the revision it is for.
      const entryId = it.saved
        ? await insertSaved(it.saved, tile)
        : it.pattern
          ? await insertPattern(it.pattern.packId, it.pattern.id, name)
          : await insert(it.spec, name, tile);
      if ((it.saved || it.pattern) && !entryId) return;
      const s = getState();
      const after = s.selection;
      // Landed: the selection moved to a node of this project that exists now and did not before the insert.
      const landed = !!(
        after &&
        after !== before &&
        s.snapshot &&
        s.snapshot.workspaceKey === project &&
        treeFor(s.snapshot.state, after.owner)?.nodes[after.nodeId] &&
        !(prior && treeFor(prior.state, after.owner)?.nodes[after.nodeId])
      );
      if (!landed || !after) return;
      if (keyboard) focusInserted(after);
      // A saved one lands under a name of its own beside another of the same name (#3468): it is said as it is called here.
      const placed = it.saved ? treeFor(s.snapshot!.state, after.owner)?.nodes[after.nodeId] : undefined;
      const landedName =
        placed?.kind === 'instance' && Object.hasOwn(s.snapshot!.state.components, placed.definitionId)
          ? s.snapshot!.state.components[placed.definitionId].name
          : name;
      const next = adding.current.next && (await adding.current.next);
      setAdded((a) => ({ key: it.key, kind: it.kind, name: landedName, where: to, n: (a?.n ?? 0) + 1, selection: after, entryId, next }));
      if (stripRef.current?.matches(':hover')) setHoldPointer(true);
    } finally {
      adding.current = null;
    }
  };
  // The insert's own history entry, while it is still applied: what the confirmation's Undo takes back.
  const addedEntry = added?.entryId ? snap.history.entries.find((e) => e.applied && e.id === added.entryId) : undefined;
  const undo = addedEntry ? undoAction({ entryId: addedEntry.id, revision: snap.revision, workspaceKey: snap.workspaceKey }) : undefined;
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
    // The highlighted saved component's own menu, from the keyboard, as right-click opens it.
    if (
      (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) &&
      current &&
      (current.kind === 'component' || current.kind === 'saved' || themeEntry(current))
    ) {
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
    // At the very top the first group speaks; scrolled to the end, the last one does (it may never reach the top).
    let k: Kind | null = null;
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4)
      k = body.querySelector<HTMLElement>('.insert-group[data-kind="element"]') ? 'element' : null;
    else if (body.scrollTop > 4) {
      const top = body.getBoundingClientRect().top + 24;
      // An empty library (its ways in, no components) has nothing to place: the group after it speaks instead.
      const group = [...body.querySelectorAll<HTMLElement>('.insert-group')].find(
        (g) => g.getBoundingClientRect().bottom > top && g.querySelector('.insert-tile:not(.new)')
      );
      k = (group?.dataset.kind as Kind) || null;
    }
    if (k !== scrolled) setScrolled(k);
  };
  const jumpToElements = () => {
    const g = bodyRef.current?.querySelector<HTMLElement>('.insert-group[data-group="basics"]');
    if (!g) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    g.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'instant' });
    const cell = g.querySelector<HTMLElement>('[role="gridcell"] > [tabindex="0"]');
    cell?.focus({ preventScroll: true });
    // A remembered tile further down the group must end up on screen too.
    if (cell) setTimeout(() => cell.scrollIntoView({ block: 'nearest' }), smooth ? 350 : 0);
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
  // Components, saved ones, slots and anything going somewhere other than its group (a block beside a selected Badge)
  // each say where they go; other items share their group's line.
  const describedBy = (it: Item) =>
    refusalOf(it)
      ? descId(it)
      : `${id}-to-${it.kind === 'component' || it.kind === 'saved' || it.spec.primitive === 'slot' || ownLine(it) ? it.key : it.kind}${it.description || it.usage ? ` ${descId(it)}` : ''}`;
  // A saved component's description also says, in full, where it is used: the row shows only the start of it.
  const usageText = (u?: Usage) =>
    !u
      ? ''
      : u.status === 'used'
        ? `${u.short}: ${u.places.join(', ')}.`
        : u.status === 'needed'
          ? 'Not placed, but needed by code.'
          : 'Not used anywhere.';
  const description = (it: Item) =>
    it.description || it.usage || refusalOf(it) ? (
      <span hidden id={descId(it)}>
        {[
          refusalOf(it) && `Can’t go here. ${refusalOf(it)}`,
          it.description,
          it.variant && it.usage ? `The component: ${usageText(it.usage)}` : usageText(it.usage)
        ]
          .filter(Boolean)
          .join(' ')}
      </span>
    ) : null;
  // A tile or result pressed and moved a few pixels is dragged onto the canvas, which shows where it would land; the
  // click that ends a drag adds nothing more. A click, Enter or Space still adds it where the strip says.
  const dragFrom = (it: Item) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      dragged.current = false;
      if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
      const from = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
      const tile = e.currentTarget;
      const stop = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', stop, true);
        window.removeEventListener('pointercancel', stop, true);
        window.removeEventListener('blur', stop);
      };
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== from.pointer || Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_START) return;
        stop();
        // One insert at a time, as for a click.
        // A pattern goes in where a click puts it: dragging places one section at a time.
        if (
          it.pattern ||
          adding.current ||
          !beginInsertDrag({ spec: it.spec, name: fullName(it), tile }, { x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId })
        )
          return;
        dragged.current = true;
        window.getSelection()?.removeAllRanges();
        clearTimeout(peekTimer.current);
        setPeek(null);
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', stop, true);
      window.addEventListener('pointercancel', stop, true);
      window.addEventListener('blur', stop);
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
  /** Whether a click on `it` adds it: always for a saved component, which is never dragged, else unless it ends a drag. */
  const clickAdds = (it: Item, e: React.MouseEvent<HTMLElement>) => {
    if (!it.saved) return !endsDrag(e);
    dragged.current = false;
    return true;
  };
  const tileProps = (it: Item) => ({
    'data-kind': it.kind,
    'data-key': it.key,
    ...(refusalOf(it) ? { 'data-refused': '', 'aria-disabled': true } : {}),
    'aria-describedby': describedBy(it),
    onClick: (e: React.MouseEvent<HTMLElement>) => clickAdds(it, e) && void add(it, e.currentTarget, e.detail === 0),
    // A saved component isn't in this project until it is inserted, so it is clicked in rather than dragged.
    ...(it.saved ? {} : dragFrom(it)),
    ...hover(it.key, peekable(it.kind))
  });
  /** A tile's tooltip: why it can't go where the strip says, else what it adds to the tile's own words. */
  const tileTip = (
    it: Item,
    tile: React.ReactElement<React.ComponentProps<'button'>>,
    extra: { label?: string; state?: string; clipped?: boolean | string } = {}
  ) => (
    <Tooltip side="right" label={extra.label} state={refusalOf(it) ?? extra.state} clipped={extra.clipped}>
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
  // The library's own menu, named for the component it manages: rename, edit the design everywhere (or its code), go
  // to each placement (choosing one shows it), and delete: at once when unused, else through a review of what uses it.
  const manageItems = (def: ComponentDefinition): MenuItem[] => {
    const places = placesOf(st, def.id);
    const needs = dependentsOf(st, def.id);
    const count = places.reduce((n, p) => n + p.nodeIds.length, 0);
    // Pages that share a title are told apart by their address.
    const titles = places.filter((p) => p.owner.kind === 'page').map((p) => p.label);
    const pageLabel = (p: (typeof places)[number]) =>
      titles.indexOf(p.label) !== titles.lastIndexOf(p.label) ? `${p.label} (${st.pages[p.owner.id]?.route ?? ''})` : p.label;
    // Each placement is its own item, so the one chosen is the one shown; several on one place are counted in order.
    const placeItems = (p: (typeof places)[number]): MenuItem[] => {
      // Inside another component's design: a fact here, not a place to go to.
      if (p.owner.kind === 'component')
        return [{ info: true, label: `In ${p.label}`, hint: p.nodeIds.length > 1 ? `${p.nodeIds.length} times` : 'Design' }];
      const label = p.owner.kind === 'page' ? pageLabel(p) : p.owner.kind === 'template' ? p.label : `Shared ${p.label.toLowerCase()}`;
      const icon =
        p.owner.kind === 'page' ? (
          <FileText />
        ) : p.owner.kind === 'template' ? (
          <LayoutTemplate />
        ) : p.owner.id === 'footer' ? (
          <PanelBottom />
        ) : (
          <PanelTop />
        );
      if (p.nodeIds.length === 1)
        return [
          {
            id: `${p.owner.kind}:${p.owner.id}:${p.nodeIds[0]}`,
            label,
            icon,
            onSelect: () => void showPlacement(def.id, p.owner, p.nodeIds[0])
          }
        ];
      // Several on one page: in the order they appear, each named by where it sits.
      const tree = treeFor(st, p.owner);
      const order = tree ? documentOrder(tree) : [];
      const ids = [...p.nodeIds].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      return ids.map((nodeId, i) => ({
        id: `${p.owner.kind}:${p.owner.id}:${nodeId}`,
        label: tree ? `${label}, ${whereIn(st, p.owner, tree, nodeId)}` : label,
        icon,
        hint: `${i + 1} of ${ids.length}`,
        onSelect: () => void showPlacement(def.id, p.owner, nodeId)
      }));
    };
    const onPage = places.some((p) => p.owner.kind !== 'component');
    // Component Studio shows any component on its own, placed or not (issue #367); Edit everywhere shows it on a page.
    const studio: MenuItem = {
      label: 'Open in Component Studio',
      icon: <SquareDashed />,
      hint: count ? undefined : 'Not placed yet',
      onSelect: () => void openComponentStudio(def.id)
    };
    const edit: MenuItem[] =
      def.kind === 'code'
        ? [
            studio,
            ...(dev
              ? [{ label: 'Edit code', icon: <FileCode2 />, onSelect: () => setState({ modal: { kind: 'source', definitionId: def.id } }) }]
              : [])
          ]
        : [
            studio,
            ...(onPage
              ? [{ label: 'Edit everywhere', icon: <Component />, hint: 'On a page', onSelect: () => editEverywhere(def.id) }]
              : [])
          ];
    const from = def.provenance?.forkedFrom ? st.components[def.provenance.forkedFrom] : undefined;
    const source = from?.owner === 'project' ? `Copy of ${from.name}` : from?.owner === 'theme' ? `Copy of the theme’s ${from.name}` : null;
    return [
      { heading: def.name },
      ...(source ? [{ heading: source }] : []),
      { label: 'Rename', icon: <Pencil />, onSelect: () => setState({ modal: { kind: 'rename-component', definitionId: def.id } }) },
      ...(canDuplicate(def, dev)
        ? [
            {
              label: 'Duplicate…',
              icon: <Copy />,
              onSelect: () =>
                setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } })
            }
          ]
        : []),
      // The component itself, for a Paste to add another placement of it where Insert would put one (#3467).
      ...(isRemoteShell(getState())
        ? []
        : [{ label: 'Copy component', icon: <ClipboardCopy />, hint: 'Then paste it', onSelect: () => void copyComponent(def.id) }]),
      ...edit,
      { label: 'Save to personal library', icon: <BookmarkPlus />, hint: 'For every project', onSelect: () => void saveToLibrary(def) },
      { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportComponentFile(def) },
      { separator: true },
      { heading: count ? `Used ${usedTimes(count)}` : needs.length ? 'Not placed anywhere' : 'Not used anywhere' },
      ...places.flatMap(placeItems),
      ...needs.map((d): MenuItem => ({ info: true, label: `Needed by ${d.name}`, hint: 'Code' })),
      { separator: true },
      // One in use opens a review of what uses it, with a way to each placement (#663).
      {
        id: 'delete',
        label: count || needs.length ? 'Delete component…' : 'Delete component',
        icon: <Trash2 />,
        danger: true,
        hint: count || needs.length ? 'In use' : undefined,
        onSelect: () => deleteOrReview(def, count > 0 || needs.length > 0)
      }
    ];
  };
  // Checked again when chosen: the menu may have opened before something placed it. One the menu offered as in use
  // is reviewed even if its last use has gone since, so the author confirms what was not said to be deleted at once.
  const deleteOrReview = (def: ComponentDefinition, shownInUse: boolean) => {
    const now = getState().snapshot;
    if (!now) return;
    if (shownInUse || placesOf(now.state, def.id).length || dependentsOf(now.state, def.id).length)
      setState({ modal: { kind: 'removal-review', opening: now.workspaceKey, definitionId: def.id } });
    else void removeDefinition(def);
  };
  const removeDefinition = async (def: ComponentDefinition) => {
    // Focus ends up in the library after a removal, maybe on the tile that last inserted: Delete there must do nothing.
    forgetInsert();
    const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('.insert-group[data-kind="component"] .insert-tile.project') ?? [])];
    refocus.current = {
      id: def.id,
      index: Math.max(
        0,
        rows.findIndex((r) => r.dataset.key === `c:${def.id}`)
      )
    };
    const r = await commitOps([{ type: 'component.remove', definitionId: def.id }], `Delete component ${def.name}`);
    if (!r) refocus.current = null;
    if (!r || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
    toast(`Deleted ${def.name}`, 'info', undoAction(r));
  };
  const importPackage = async () => {
    const workspaceKey = getState().snapshot?.workspaceKey;
    const r: ComponentImportResult = await api.project
      .importComponent()
      .catch((e: Error) => ({ ok: false, message: `The component couldn’t be imported: ${e.message}` }));
    if (!r.ok) {
      if (r.message) toast(r.message, 'error');
      return;
    }
    // One this project has already, the same as the file's, adds nothing to take back (#3468).
    const said = r.reused
      ? `${r.name ?? 'The component'} is already in this project.`
      : `${r.updated ? 'Updated' : 'Imported'} ${r.name ?? 'the component'}.`;
    toast(
      [said, ...(r.notes ?? [])].join(' '),
      'info',
      workspaceKey && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey }) : undefined
    );
  };
  // A saved component's own menu: where it came from, and taking it out of the library.
  const savedItemsMenu = (c: SavedComponent): MenuItem[] => {
    // The component of this project it was saved from (#2205), as the project has it now: one deleted since offers nothing.
    const source = c.source ? st.components[c.source] : undefined;
    const update = carriesAcross(source) && (dev || source.kind !== 'code') ? source : undefined;
    return [
      { heading: c.name },
      ...(c.from ? [{ heading: `Saved from ${c.from}` }] : []),
      {
        label: 'Insert here',
        icon: <Plus />,
        onSelect: () =>
          void add(
            byKey.get(`saved:${c.id}`)!,
            bodyRef.current?.querySelector<HTMLElement>(`.insert-tile[data-key="${CSS.escape(`saved:${c.id}`)}"]`) ?? undefined
          )
      },
      {
        label: 'Rename',
        icon: <Pencil />,
        hint: 'In your library',
        onSelect: () => setState({ modal: { kind: 'rename-saved', id: c.id, digest: c.digest, name: c.name } })
      },
      ...(update
        ? [
            {
              label: 'Update in library',
              icon: <RefreshCw />,
              hint: `From this project’s ${update.name}`,
              onSelect: () => void updateSaved(c, update.id)
            }
          ]
        : []),
      { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportSavedFile(c) },
      { separator: true },
      {
        label: 'Remove from library',
        icon: <Trash2 />,
        danger: true,
        hint: 'Projects keep their copies',
        onSelect: () => void removeSavedRow(c)
      }
    ];
  };
  // Checked again when chosen: the component may have been deleted, or turned into code, since the menu opened.
  const updateSaved = (c: SavedComponent, definitionId: string) => {
    const def = getState().snapshot?.state.components[definitionId];
    if (carriesAcross(def) && (dev || def.kind !== 'code')) void updateInLibrary(c, def.id);
  };
  const removeSavedRow = async (c: SavedComponent) => {
    forgetInsert();
    const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('.insert-group[data-kind="saved"] .insert-tile.saved') ?? [])];
    savedRefocus.current = {
      id: c.id,
      index: Math.max(
        0,
        rows.findIndex((r) => r.dataset.key === `saved:${c.id}`)
      )
    };
    if (!(await removeFromLibrary(c))) savedRefocus.current = null;
  };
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
  const manageRows = (it: Item): MenuItem[] => {
    // A saved component is looked up again: one removed from the library meanwhile leaves the menu nothing to offer.
    if (it.saved) {
      const now = byKey.get(it.key)?.saved;
      return now ? savedItemsMenu(now) : [];
    }
    if (themeEntry(it)) return themeMenu(it, menuTheme.current);
    const def = st.components[it.spec.definitionId!];
    return def ? manageItems(def) : [];
  };
  latestManage.current = manageRows;
  // An open manage menu follows the project: a placement made or removed elsewhere while it is up shows at once.
  const manage = (it: Item) => {
    menuFor.current = it.saved || themeEntry(it) ? null : (it.spec.definitionId ?? null);
    menuTheme.current = themeEntry(it) ? st.site.themeId : null;
    return () => latestManage.current(it);
  };

  // Each theme's groups together, the site's first. A theme's blocks lead its groups, right after the column layouts
  // they are made to fill, when they go into an open slot or a container; where they would only be wrapped in a new
  // section of their own (a page or section selected), the ready-made sections lead and the blocks follow them.
  // Keyed by theme as well as name: two installed themes may share a name, and their groups stay apart.
  const blocksLast = !!blockTo?.lead.startsWith('in a new section');
  const groups = new Map<string, Item[]>();
  const groupKey = (it: Item) => `${it.theme?.id ?? it.pattern?.packId ?? ''}\u0000${it.group}`;
  let groupsOf: string | undefined;
  const held: Item[] = [];
  for (const it of sections) {
    if (it.theme?.id !== groupsOf) {
      groupsOf = it.theme?.id;
      const block = sections.find((b) => b.theme?.id === groupsOf && b.kind === 'block');
      if (block && !blocksLast) groups.set(groupKey(block), []);
    }
    if (blocksLast && it.kind === 'block') held.push(it);
    else groups.set(groupKey(it), [...(groups.get(groupKey(it)) ?? []), it]);
  }
  // The themes' patterns after the sections they are made of.
  for (const it of patternItems) groups.set(groupKey(it), [...(groups.get(groupKey(it)) ?? []), it]);
  // Held blocks last, after every theme's sections and patterns, so a theme that offers only blocks cannot lead.
  for (const it of held) groups.set(groupKey(it), [...(groups.get(groupKey(it)) ?? []), it]);
  // In Variants each section's options sit together, under the section's name.
  const bandsOf = (list: Item[]) => {
    const bands: Array<{ key: string; label: string; items: Item[] }> = [];
    for (const it of list) {
      const last = bands.at(-1);
      const key = it.pattern ? it.key : it.key.split('~')[0];
      if (last && last.key === key) last.items.push(it);
      else bands.push({ key, label: it.name, items: [it] });
    }
    return bands;
  };
  // In search, where every theme's components are listed together, the site theme's are named by it too.
  const groupLine = (it: Item) => (it.theme?.own && otherThemes.length ? `${it.group} from ${it.theme.name}` : it.group);
  const found = query ? (total ? `${total} result${total === 1 ? '' : 's'} for ${q.trim()}` : `No matches for ${q.trim()}`) : '';
  const confirmed = added ? `Added ${added.name} ${added.where?.lead ?? ''} ${added.where ? placeText(added.where) : ''}` : '';

  // What the strip says next: the item about to be added and where it goes, else where the next one goes.
  // Under a confirmation there is room for one short line, so it names only the place: the tile in view says what.
  const aim = query ? (codeActive ? 'new' : (current?.key ?? null)) : (pointed ?? focused);
  const aimItem = aim && aim !== 'new' && aim !== 'new-component' && aim !== 'import' ? byKey.get(aim) : undefined;
  const next = !!added;
  const fallback: Kind = next
    ? added.kind
    : query
      ? 'section'
      : (scrolled ?? (mine.length || savedItems.length ? topKind : ([...groups.values()].find((l) => l.length)?.[0].kind ?? topKind)));
  // The next one of what was just added goes where that item now goes, from the new selection.
  const addedItem = added ? byKey.get(added.key) : undefined;
  const nextTo = next ? (aimItem ? whereOf(aimItem) : addedItem ? whereOf(addedItem) : where[added.kind]) : null;
  const nextWhy = next ? (aimItem ? whyOf(aimItem) : addedItem ? whyOf(addedItem) : why[added.kind]) : null;
  const aimTo = aimItem ? whereOf(aimItem) : null;
  // The strip names the highlighted result while searching, and a click on it adds it there: not one that can't go there,
  // nor under a confirmation, where the strip names only the next place.
  const aimed = !!query && !next && (codeActive || (!!current && !refusalOf(current) && !!aimTo));
  const NextLine = aimed ? 'button' : 'div';
  const line: Line =
    query && !total
      ? { verb: '' }
      : aim === 'new'
        ? { verb: 'Opens the code editor to write a new component' }
        : aim === 'new-component'
          ? { verb: getState().settings?.ai?.enabled === false ? 'Starts a new component' : 'Starts a new component, blank or built by AI' }
          : aim === 'import'
            ? { verb: 'Adds a component from a file to this project' }
            : aimItem && refusalOf(aimItem)
              ? { name: fullName(aimItem), verb: REFUSED_LINE, full: `${fullName(aimItem)} can’t go here. ${refusalOf(aimItem)}` }
              : next && nextTo
                ? {
                    verb: `Next: ${nextTo.lead.replace(/^in a new section /, 'new section ')}`,
                    target: `${placeText(nextTo)}${nextWhy ? ' (no place inside)' : ''}`,
                    full: `The next one goes ${nextTo.lead} ${placeText(nextTo)}`,
                    why: nextWhy
                  }
                : aimItem && aimTo
                  ? {
                      name: fullName(aimItem),
                      verb: placeLead(aimTo.lead),
                      target: placeText(aimTo),
                      full: `${fullName(aimItem)} goes ${aimTo.lead} ${placeText(aimTo)}`,
                      why: whyOf(aimItem)
                    }
                  : aimItem?.spec.primitive === 'slot'
                    ? { verb: SLOT_NO_PLACE }
                    : !next && !query && !scrolled && slotItems.length
                      ? // A component's own slots lead the panel while it is edited: they say where they go.
                        slotsTo
                        ? { verb: `Slots go ${slotsTo.lead}`, target: placeText(slotsTo) }
                        : { verb: SLOT_NO_PLACE }
                      : where[fallback]
                        ? {
                            // With a reason to say too, a group's line takes an item's rows.
                            ...(why[fallback]
                              ? { name: KIND_SUBJECT[fallback].replace(/ go$/, ''), verb: placeLead(where[fallback]!.lead) }
                              : { verb: `${KIND_SUBJECT[fallback]} ${where[fallback]!.lead}` }),
                            target: placeText(where[fallback]!),
                            full: `${KIND_SUBJECT[fallback]} ${where[fallback]!.lead} ${placeText(where[fallback]!)}`,
                            why: why[fallback]
                          }
                        : (fallback === 'component' && mine.length > 0) || (fallback === 'saved' && savedItems.length > 0)
                          ? // A library whose components go to different places has no one answer: each says its own.
                            { verb: 'Point to a component to see where it goes' }
                          : where.section
                            ? { verb: `${KIND_SUBJECT.section} ${where.section.lead}`, target: placeText(where.section) }
                            : { verb: '' };

  const peekItem = peek && byKey.get(peek.key);
  /** Where an item that is wrapped as it goes in lands, for its preview. */
  const wrappedPlacement = (it: Item) => {
    const w = wrapped(planOf(it)) ? whereOf(it) : null;
    return w ? { lead: w.lead, target: placeText(w) } : null;
  };
  const panelRect = peekItem ? bodyRef.current?.closest('.side-panel')?.getBoundingClientRect() : undefined;

  const newComponent = (
    <button
      className="insert-tile new"
      data-kind="new"
      data-key="new-component"
      onClick={() => setState({ modal: { kind: 'new-component' } })}
      {...hover('new-component')}
    >
      <span className="ico">
        <Plus />
      </span>
      <strong>Create component</strong>
    </button>
  );
  const newCode = writesCode && (
    <button className="insert-tile new" data-kind="new" data-key="new" onClick={writeCode} {...hover('new')}>
      <span className="ico">
        <Code />
      </span>
      <strong>New code component</strong>
    </button>
  );
  const importTile = (
    <button className="insert-tile new" data-kind="import" data-key="import" onClick={() => void importPackage()} {...hover('import')}>
      <span className="ico">
        <Upload />
      </span>
      <strong>Import component…</strong>
    </button>
  );
  // Four components before Show all; a component's own options (in Variants) come with it.
  const components = mine.filter((it) => !it.variant).length;
  let counted = 0;
  const shownMine = allMine ? mine : mine.filter((it) => (it.variant ? counted <= MINE_SHOWN : ++counted <= MINE_SHOWN));
  const showAll = components > MINE_SHOWN && (
    <button className="btn btn-sm btn-ghost insert-more" aria-expanded={allMine} onClick={() => setAllMine(!allMine)}>
      <ChevronDown aria-hidden="true" />
      <span className="lbl">{allMine ? 'Show fewer' : narrow ? `Show all ${components}` : `Show all ${components} components`}</span>
    </button>
  );
  // Once there are components, making or importing another is one menu in the group's head, so the library's own
  // commands never stand between the author and the palette; the empty library keeps them as its way in.
  const libraryActions = (): MenuItem[] => [
    {
      label: 'Create component',
      icon: <Plus />,
      hint: getState().settings?.ai?.enabled === false ? 'Blank, ready for elements' : 'Blank or built by AI',
      onSelect: () => setState({ modal: { kind: 'new-component' } })
    },
    ...(writesCode
      ? [
          {
            label: 'New code component',
            icon: <Code />,
            hint: 'In the code editor',
            onSelect: writeCode
          }
        ]
      : []),
    { label: 'Import component…', icon: <Upload />, hint: 'From a file', onSelect: () => void importPackage() }
  ];
  /** What Insert's Import menu offers: a Figma frame (#5377, #5378), a Webflow section (#5385) or HTML markup (#5512). */
  const importItems = (opener?: HTMLElement): MenuItem[] => [
    ...(!guest && !snap.readOnly
      ? [
          {
            label: 'Import from Figma',
            icon: <Frame />,
            hint: 'By link or saved JSON',
            // Once the menu has gone: a dialog opened under it has its first field's focus taken back by the menu,
            // and then lost with the menu, rather than starting on Frame link.
            onSelect: () => {
              const key = snap.workspaceKey;
              afterOverlaysClose(() => setFigmaFor(key));
            }
          }
        ]
      : []),
    ...(!viewerOnly
      ? [
          {
            label: 'Paste from Webflow',
            icon: <ClipboardPaste />,
            hint: 'A section copied in Designer',
            onSelect: () => setState({ modal: { kind: 'webflow-paste' as const, opener } })
          },
          {
            label: 'Paste HTML',
            icon: <CodeXml />,
            hint: 'Markup you copied',
            onSelect: () => setState({ modal: { kind: 'webflow-paste' as const, source: 'html' as const, opener } })
          }
        ]
      : [])
  ];
  /** A saved component's picture, marked as a component or code, or as just added. */
  const libraryPic = (it: Item) => {
    const def = st.components[it.spec.definitionId!];
    // An option in Variants is pictured with that option chosen (#3464), marked as an option; its swatch stands in until then.
    if (it.variant)
      return (
        <span className="insert-lib-pic opt">
          {def ? (
            <ComponentThumb
              definitionId={def.id}
              variants={it.spec.variants}
              active={open}
              fallback={
                <span className="insert-lib-opt" aria-hidden="true">
                  <SwatchBook />
                </span>
              }
            />
          ) : (
            <span className="insert-lib-opt" aria-hidden="true">
              <SwatchBook />
            </span>
          )}
          <span className={`insert-lib-mark${justAdded(it) ? ' done' : ''}`} aria-hidden="true">
            {justAdded(it) ? <Check /> : <SwatchBook />}
          </span>
        </span>
      );
    return (
      <span className="insert-lib-pic">
        {def && <ComponentThumb definitionId={def.id} active={open} fallback={<DesignSketch def={def} st={st} />} />}
        <span className={`insert-lib-mark${justAdded(it) ? ' done' : ''}`} aria-hidden="true">
          {justAdded(it) ? <Check /> : it.code ? <Code /> : <Component />}
        </span>
      </span>
    );
  };
  /** What a row says under its name: its option's axis, else whether and where it is used. */
  const libraryMeta = (it: Item) => {
    if (it.variant) return `${it.variant.axis} option`;
    const u = it.usage;
    // Where it is used comes first; in Variants, the look it has by default; a theme copy says so once it has no place to name.
    const after = u?.status === 'used' ? u.where : it.copyOf ? `copy of ${it.copyOf}` : it.themeCopy ? 'theme copy' : '';
    return (
      <>
        <span className="insert-lib-kind" aria-hidden="true">
          {justAdded(it) ? <Check /> : it.code ? <Code /> : <Component />}
        </span>
        <span className="use">{u?.short ?? 'Not used'}</span>
        {/* Where it is used reads as the count's value, as the peek says it ("Used twice: Home +1"). */}
        <InsertItemLocation lead={u?.status === 'used' ? ': ' : ', '} text={after} />
      </>
    );
  };
  const libraryWho = (it: Item) =>
    [
      it.code ? 'code component' : 'component',
      it.variant ? `${it.variant.axis.toLowerCase()} option of ${it.name}` : '',
      it.copyOf ? `copy of ${it.copyOf}` : '',
      it.themeCopy ? `copy of the theme's ${it.themeCopy} section` : ''
    ]
      .filter(Boolean)
      .join(', ');
  // Basic elements, and the column layouts offered near the top of the panel: a Grid with its columns ready to fill.
  // The layouts' names ("Asymmetric split", "Sidebar + main") are phrases too long for half the default panel, so they
  // list one to a row and read as one even set; the single words of the basic elements keep two columns.
  const elementGroup = (group: 'columns' | 'basics' | 'slots', label: string, list: Item[]) => (
    <section className="insert-group" data-kind="element" data-group={group} aria-labelledby={`${id}-${group}`}>
      <h4 className="insert-head" id={`${id}-${group}`}>
        {label}
      </h4>
      <TileGrid
        items={list}
        labelledBy={`${id}-${group}`}
        className={`compact${narrow || group === 'columns' ? ' list' : ''}`}
        cols={narrow || group === 'columns' ? 1 : 2}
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
    </section>
  );
  const yours = (
    <section className="insert-group" data-kind="component" aria-labelledby={`${id}-yours`}>
      <div className="insert-head-row">
        <h4 className="insert-head" id={`${id}-yours`}>
          Your components
          {components > 0 && <span className="count">{components}</span>}
        </h4>
        {components > 0 && (
          <Tooltip side="right" label="New component" state="Create one, write one in code, or import one">
            <button
              className="btn btn-sm btn-ghost insert-lib-new"
              {...menu.triggerProps('library-new')}
              aria-label="New component"
              onClick={(e) => {
                // Not a theme section's menu: a theme change leaves it open.
                menuTheme.current = null;
                menu.openAt(e.currentTarget, libraryActions, 'New component');
              }}
            >
              <Plus aria-hidden="true" />
              <span className="lbl">New</span>
            </button>
          </Tooltip>
        )}
      </div>
      {!components && (
        <div className="insert-lib-empty">
          <span className="ico" aria-hidden="true">
            <Component />
          </span>
          <span className="txt">
            <strong>Reuse what you design</strong>
            <span>
              Start one below, or right-click a group on the page and choose <b>Create component</b>. It appears here, ready to add to any
              page.
            </span>
          </span>
        </div>
      )}
      <TileGrid
        items={shownMine}
        labelledBy={`${id}-yours`}
        className="compact list managed"
        cols={1}
        extra={(components > 0 ? [showAll] : [newComponent, newCode, importTile]).filter(Boolean) as ReactNode[]}
        render={(it) =>
          tileTip(
            it,
            <button
              className={`insert-tile project${it.depth ? ' sub' : ''}${it.variant ? ' option' : ''}${justAdded(it) ? ' just-added' : ''}`}
              {...tileProps(it)}
              onContextMenu={(e) => {
                e.preventDefault();
                menu.open(e.clientX, e.clientY, manage(it), `Manage ${it.name}`, e.currentTarget);
              }}
            >
              {!!it.depth && !it.variant && <CornerDownRight className="insert-lib-branch" aria-hidden="true" />}
              {libraryPic(it)}
              <span className="txt">
                <strong>{it.variant ? it.variant.option : it.name}</strong>
                <small className="insert-lib-meta">{libraryMeta(it)}</small>
                {showVariants && it.defaults && !it.variant && <small className="insert-defaults">Default: {it.defaults}</small>}
                <span className="sr-only">, {libraryWho(it)}</span>
              </span>
              {badge(it)}
              {description(it)}
            </button>,
            {
              label: it.variant ? `${it.name}: ${it.variant.option}` : it.name,
              clipped: !it.variant,
              state: it.variant
                ? undefined
                : [it.copyOf ? `Copy of ${it.copyOf}` : it.themeCopy ? `Copy of the theme's ${it.themeCopy}` : '', it.description]
                    .filter(Boolean)
                    .join(' — ') || undefined
            }
          )
        }
        aside={(it) =>
          it.variant ? null : (
            <Tooltip side="right" label="Manage" state="Rename, edit, see where it is used, or delete">
              <button
                className="icon-btn insert-manage"
                {...menu.triggerProps(`manage-${it.key}`)}
                aria-label={`Manage ${it.name}`}
                onClick={(e) => menu.openAt(e.currentTarget, manage(it), `Manage ${it.name}`)}
              >
                <Ellipsis />
              </button>
            </Tooltip>
          )
        }
      />
    </section>
  );

  /** A saved component's mark: the library's, or code's, or just added. */
  const savedPic = (it: Item) => (
    <span className="insert-lib-pic saved" aria-hidden="true">
      {it.saved && (
        <SavedComponentThumb
          id={it.saved.id}
          thumb={it.saved.thumb}
          active={open}
          fallback={
            <span className="saved-blank">
              <Library />
            </span>
          }
        />
      )}
      <span className={`insert-lib-mark${justAdded(it) ? ' done' : ''}`}>
        {justAdded(it) ? <Check /> : it.code ? <Code /> : <Library />}
      </span>
    </span>
  );
  const savedWho = (it: Item) =>
    [
      it.code ? 'saved code component' : it.saved?.role === 'element' ? 'saved element' : 'saved section',
      it.saved?.from ? `from ${it.saved.from}` : ''
    ]
      .filter(Boolean)
      .join(' ');
  const savedGroup = (
    <section className="insert-group" data-kind="saved" aria-labelledby={`${id}-saved`}>
      <h4 className="insert-head" id={`${id}-saved`}>
        {SAVED_GROUP}
        {savedItems.length > 0 && <span className="count">{savedItems.length}</span>}
      </h4>
      {!savedItems.length && (
        <div className="insert-lib-empty">
          <span className="ico" aria-hidden="true">
            <Library />
          </span>
          <span className="txt">
            <strong>Keep a component for every project</strong>
            <span>
              Choose <b>Save to personal library</b> in a component’s menu. It appears here in every project you open.
            </span>
          </span>
        </div>
      )}
      {savedItems.length > 0 && (
        <TileGrid
          items={savedItems}
          labelledBy={`${id}-saved`}
          className="compact list managed"
          cols={1}
          render={(it) =>
            tileTip(
              it,
              <button
                className={`insert-tile project saved${justAdded(it) ? ' just-added' : ''}`}
                {...tileProps(it)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  menu.open(e.clientX, e.clientY, manage(it), `Manage saved ${it.name}`, e.currentTarget);
                }}
              >
                {savedPic(it)}
                <span className="txt">
                  <strong>{it.name}</strong>
                  {/* Said once, in words, by the line after it: the chip and the place are for the eye. */}
                  <small className="insert-lib-meta" aria-hidden="true">
                    <span className="insert-lib-chip">{it.code ? 'Code' : it.saved?.role === 'element' ? 'Element' : 'Section'}</span>
                    <InsertItemLocation lead=" " text={it.saved?.from ? `From ${it.saved.from}` : ''} />
                  </small>
                  <span className="sr-only">, {savedWho(it)}</span>
                </span>
                {badge(it)}
                {description(it)}
              </button>,
              { label: it.name, clipped: true, state: it.description || undefined }
            )
          }
          aside={(it) => (
            <Tooltip side="right" label="Manage" state="Rename, update, export, or remove from your library">
              <button
                className="icon-btn insert-manage"
                {...menu.triggerProps(`saved-${it.key}`)}
                aria-label={`Manage saved ${it.name}`}
                onClick={(e) => menu.openAt(e.currentTarget, manage(it), `Manage saved ${it.name}`)}
              >
                <Ellipsis />
              </button>
            </Tooltip>
          )}
        />
      )}
    </section>
  );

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
      <div className="panel-head">
        <h3>Insert</h3>
        {/* Both actions keep their places in every state: from a search, the jump clears it and goes to the elements. */}
        <Tooltip
          side="right"
          label={narrow ? 'Elements' : undefined}
          state={query ? 'Clear the search and jump to the basic elements' : 'Jump to the basic elements'}
        >
          <button
            className="btn btn-sm btn-ghost insert-jump"
            aria-label={narrow ? 'Elements' : undefined}
            onClick={() => (query ? (search(''), requestAnimationFrame(() => jumpToElements())) : jumpToElements())}
          >
            <ChevronsDown aria-hidden="true" />
            <span className="lbl">Elements</span>
          </button>
        </Tooltip>
        <Tooltip
          side="right"
          label={narrow ? 'Variants' : undefined}
          state="Lists each section's and component's variants (tone, layout) as their own items"
        >
          <button
            className="btn btn-sm btn-ghost insert-variants"
            aria-pressed={showVariants}
            aria-label={narrow ? 'Variants' : undefined}
            onClick={toggleVariants}
          >
            <SwatchBook aria-hidden="true" />
            <span className="lbl">Variants</span>
          </button>
        </Tooltip>
      </div>
      <div className="insert-search-row">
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
            // One word stays whole beside the Import trigger at every panel width; the name keeps the full purpose.
            placeholder="Search"
            aria-label="Search items to add"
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
        {/* Figma, Webflow and HTML come in through one named menu beside search: in reach while searching, and one
            button at every panel width, so none of them is pushed under the splitter at the panel's edge. */}
        {importItems().length > 0 && (
          <Tooltip side="right" label={narrow ? 'Import' : undefined} state="Add a Figma frame, a Webflow section or HTML markup">
            <button
              className="btn btn-sm btn-ghost insert-import"
              {...menu.triggerProps('import')}
              aria-label={narrow ? 'Import' : undefined}
              onClick={(e) => {
                // Not a theme section's menu: a theme change leaves it open.
                menuTheme.current = null;
                const opener = e.currentTarget;
                menu.openAt(opener, () => importItems(opener), 'Import');
              }}
            >
              <Import aria-hidden="true" />
              <span className="lbl">Import</span>
            </button>
          </Tooltip>
        )}
      </div>
      {/* Whose sections and blocks to browse, once another theme is installed (#3797). Search reaches them all. */}
      {otherThemes.length > 0 && !query && (
        <label className="insert-theme">
          <span>Sections from</span>
          <select className="select sm" value={view} onChange={(e) => setThemeView({ view: e.target.value, for: themeScope })}>
            <option value={SITE_VIEW}>{offered.find((p) => p.id === st.site.themeId)?.name ?? st.site.themeId} (site theme)</option>
            <option value={ALL_VIEW}>All themes</option>
            {otherThemes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div
        ref={stripRef}
        className={`insert-where${added ? ' added' : ''}${!added && !line.verb && !line.name ? ' blank' : ''}`}
        onMouseEnter={() => added && setHoldPointer(true)}
        onMouseLeave={() => setHoldPointer(false)}
        onFocus={() => added && setHoldFocus(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setHoldFocus(false)}
      >
        {added && (
          <div className="insert-where-done" key={added.n}>
            <Check aria-hidden="true" />
            <Tooltip side="right" label={confirmed} clipped>
              <span className="txt">
                Added <b>{added.name}</b>
              </span>
            </Tooltip>
            {undo && (
              <Tooltip side="right" label={`Undo adding ${added.name}`} shortcut="undo">
                <button
                  className="btn btn-sm btn-ghost insert-undo"
                  aria-label={`Undo adding ${added.name}`}
                  onClick={() => {
                    undo.run();
                    setAdded(null);
                    searchRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <Undo2 aria-hidden="true" />
                  <span className="lbl">Undo</span>
                </button>
              </Tooltip>
            )}
          </div>
        )}
        {/* While searching, the strip names the highlighted result and where it goes: a button that adds it there, as Enter
            does (#5303), first showing it when it is scrolled out of view. Out of the tab order, since Enter in search is the keyboard's way, and pressing it keeps the cursor
            in search, so typing carries on. */}
        <NextLine
          className={`insert-where-next${line.verb === REFUSED_LINE ? ' refused' : ''}${aimed ? ' go' : ''}`}
          {...(aimed
            ? {
                type: 'button',
                tabIndex: -1,
                'aria-label':
                  codeActive || !aimItem || !aimTo
                    ? 'Open the code editor for a new component'
                    : withWhy(`Add ${fullName(aimItem)} ${aimTo.lead} ${placeText(aimTo)}`, whyOf(aimItem)),
                onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
                // As Enter does: a result scrolled out of view is shown first, and the next click adds it.
                onClick: () => revealAimed() || addAimed()
              }
            : {})}
        >
          {line.verb === REFUSED_LINE ? <Ban aria-hidden="true" /> : (line.verb || line.name) && <CornerDownRight aria-hidden="true" />}
          <Tooltip side="right" label={lineText(line) || undefined} clipped>
            <span className={`txt${next || line.name ? ' split' : ''}`}>
              <LineText line={line} row={next} />
            </span>
          </Tooltip>
          {query && (codeActive || (current && !refusalOf(current))) && typing && (
            <Tooltip side="right" label={codeActive ? 'Enter opens it' : 'Enter adds it'}>
              <kbd className="kbd">↵</kbd>
            </Tooltip>
          )}
        </NextLine>
      </div>
      <p className="sr-only" role="status">
        {found}
      </p>
      <p className="sr-only" role="status">
        {confirmed}
        {undo ? '. Undo is available' : ''}
        {added && added.n % 2 ? '\u00a0' : ''}
      </p>
      {(['section', 'block', 'element'] as const).map((k) => (
        <span key={k} id={`${id}-to-${k}`} hidden>
          {where[k] ? withWhy(`${KIND_SUBJECT[k]} ${where[k]!.lead} ${placeText(where[k]!)}`, why[k]) : ''}
        </span>
      ))}
      {[...mine, ...savedItems, ...slotItems, ...elements.filter(ownLine), ...allSections.filter(ownLine)].map((it) => {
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
                  side="right"
                  key={it.key}
                  label={peekable(it.kind) ? undefined : it.variant ? `${it.name} (${optionLabel(it)})` : it.name}
                  clipped
                  state={refusalOf(it) ?? (!fromTheme(it) && it.description ? it.description : undefined)}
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
                    onMouseDown={(e) => e.preventDefault()}
                    onContextMenu={
                      it.kind === 'component' || it.kind === 'saved' || themeEntry(it)
                        ? (e) => {
                            e.preventDefault();
                            menu.open(e.clientX, e.clientY, manage(it), `Manage ${it.name}`, searchRef.current);
                          }
                        : undefined
                    }
                    onMouseMove={() =>
                      !document.documentElement.classList.contains('insert-dragging') && (i !== at ? highlight(i) : !peek && peekResult())
                    }
                    {...(it.saved ? {} : dragFrom(it))}
                    onClick={(e) => {
                      searchRef.current?.focus({ preventScroll: true });
                      if (clickAdds(it, e)) void add(it);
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
                    ) : it.kind === 'component' ? (
                      libraryPic(it)
                    ) : it.kind === 'saved' ? (
                      savedPic(it)
                    ) : (
                      iconFor(it)
                    )}
                    <span className="txt">
                      <strong>{(fromTheme(it) && showVariants) || it.variant ? `${it.name} (${optionLabel(it)})` : it.name}</strong>
                      <small>
                        {/* Read after the name with a pause, never run into it. */}
                        <span className="sr-only">, </span>
                        {fromTheme(it) ? (
                          it.variant ? (
                            `${groupLine(it)}, ${afterComma(it.variant.axis)} option`
                          ) : showVariants && it.defaults ? (
                            `${groupLine(it)}, defaults to ${it.defaults}`
                          ) : (
                            groupLine(it)
                          )
                        ) : it.kind === 'element' ? (
                          'Basic element'
                        ) : it.kind === 'saved' ? (
                          // What it is and where it was saved from, in words, as its browse card says it.
                          `S${savedWho(it).slice(1)}`
                        ) : (
                          <span className="insert-lib-meta">
                            <span className="use">
                              {[
                                it.code ? 'Code' : '',
                                // A component of the site's own that is placed nowhere says so, as its browse card does.
                                it.variant
                                  ? `${it.variant.axis} option`
                                  : (it.usage?.short ??
                                    (it.kind === 'component' && !it.code && !it.themeCopy && !it.copyOf ? 'Not used' : ''))
                              ]
                                .filter(Boolean)
                                .map((t, i) => (i ? afterComma(t) : t))
                                .join(', ')}
                            </span>
                            {/* After what it is and how it is used, a comma; alone on the line, it starts it. */}
                            {!it.variant && (
                              <InsertItemLocation
                                lead={it.usage?.status === 'used' ? ': ' : it.code || it.usage?.short ? ', ' : ''}
                                text={
                                  it.usage?.status === 'used'
                                    ? it.usage.where
                                    : it.themeCopy
                                      ? it.code || it.usage?.short
                                        ? 'theme copy'
                                        : 'Theme copy'
                                      : it.copyOf
                                        ? `${it.code || it.usage?.short ? 'copy' : 'Copy'} of ${it.copyOf}`
                                        : ''
                                }
                              />
                            )}
                          </span>
                        )}
                      </small>
                      {it.kind === 'component' && <span className="sr-only">, {libraryWho(it)}. Shift F10 to manage it</span>}
                      {/* Its subtitle already says where it was saved from. */}
                      {it.kind === 'saved' && <span className="sr-only">. Shift F10 to manage it</span>}
                    </span>
                    {description(it)}
                  </div>
                </Tooltip>
              ))}
              {offersCode && (
                <div
                  id={`${id}-r${results.length}`}
                  role="option"
                  data-kind="new"
                  data-key="new"
                  aria-selected={codeActive}
                  className={`insert-result${codeActive ? ' active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => at !== results.length && highlight(results.length)}
                  onClick={writeCode}
                >
                  <span className="ico">
                    <Code />
                  </span>
                  <span className="txt">
                    <strong>New code component</strong>
                    <small>
                      <span className="sr-only">, </span>
                      Opens the code editor
                    </small>
                  </span>
                </div>
              )}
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
        ) : (
          <>
            {slotItems.length > 0 && elementGroup('slots', SLOTS, slotItems)}
            {lead && yours}
            {savedItems.length > 0 && savedGroup}
            {[...groups.entries()].map(([group, list], gi) => (
              <section
                key={group}
                className="insert-group"
                data-kind={list[0].kind}
                data-group={list[0].kind === 'block' ? 'blocks' : undefined}
                aria-labelledby={`${id}-g${gi}`}
              >
                <h4 className="insert-head" id={`${id}-g${gi}`}>
                  {list[0].group}
                </h4>
                <TileGrid
                  {...(showVariants ? { bands: bandsOf(list) } : { items: list })}
                  labelledBy={`${id}-g${gi}`}
                  className={[showVariants && 'banded', narrow && 'list'].filter(Boolean).join(' ')}
                  cols={narrow ? 1 : 2}
                  render={(it) =>
                    tileTip(
                      it,
                      <button
                        className={`insert-tile section${justAdded(it) ? ' just-added' : ''}`}
                        aria-label={showVariants ? [it.name, optionLabel(it), it.defaults].filter(Boolean).join(', ') : undefined}
                        {...tileProps(it)}
                        onContextMenu={
                          themeEntry(it)
                            ? (e) => {
                                e.preventDefault();
                                menu.open(e.clientX, e.clientY, manage(it), `Manage ${it.name}`, e.currentTarget);
                              }
                            : undefined
                        }
                      >
                        <SectionThumb it={it} />
                        {/* Every pictured tile keeps two lines for its name, so a group's rows step evenly; a longer
                          name is cut at two lines and read in full in the tooltip. In Variants the theme's own look
                          is named by what it is ("Card"), on the same line as its siblings' options. */}
                        <span className="insert-label">
                          <strong>
                            {/* In Variants the theme's own look says so in its caption, off its picture, ahead of its
                              name so a long name cut at two lines never takes the badge with it. */}
                            {showVariants && !it.variant && it.defaults && (
                              <>
                                <span className="badge insert-default-mark">Default</span>{' '}
                              </>
                            )}
                            {showVariants ? (!it.variant && it.defaults ? it.defaults : optionLabel(it)) : it.name}
                          </strong>
                          {badge(it)}
                        </span>
                        {description(it)}
                      </button>,
                      {
                        label: showVariants
                          ? `${it.name}: ${!it.variant && it.defaults ? `${it.defaults} (theme default)` : optionLabel(it)}`
                          : it.name,
                        // Only the name counts as cut: the picture crops its thumbnail on purpose.
                        clipped: '.insert-label strong'
                      }
                    )
                  }
                />
              </section>
            ))}
            {/* Ready-made sections lead; the abstract layouts follow them. */}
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
            {!lead && yours}
            {!savedItems.length && savedGroup}
          </>
        )}
      </div>
      {peekItem && peek && panelRect && peekItem.kind === 'component' && st.components[peekItem.spec.definitionId!] && (
        <LibraryPeek
          it={peekItem}
          def={st.components[peekItem.spec.definitionId!]}
          st={st}
          anchor={peek.rect}
          panel={panelRect}
          map={refusalOf(peekItem) || wrapped(planOf(peekItem)) ? null : neighboursAt(st, planOf(peekItem).at)}
          placement={wrappedPlacement(peekItem)}
          refused={refusalOf(peekItem)}
          onEnter={keepPeek}
          onLeave={searching && document.activeElement === searchRef.current ? keepPeek : () => hidePeek(peek.key)}
        />
      )}
      {peekItem && peek && panelRect && fromTheme(peekItem) && (
        <InsertPeek
          it={peekItem}
          anchor={peek.rect}
          panel={panelRect}
          option={showVariants || peekItem.variant ? `${optionLabel(peekItem)}${peekItem.defaults ? `: ${peekItem.defaults}` : ''}` : null}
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
