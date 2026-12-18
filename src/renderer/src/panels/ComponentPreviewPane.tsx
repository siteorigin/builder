/**
 * A theme component opened from the Components tab (#3470), shown on its own over the canvas, read-only, at the
 * editor's width and only as tall as it is. One bar over it (#6838): the way back, what it is, its size, and Insert here
 * with where Insert would put it now. Its design options, the ways to a version of the author's own, where the site uses
 * it and what it is made of are the Inspector's, beside it (inspector/component-preview); while the Inspector is not on
 * screen, the bar takes the options and those ways itself, in a row under it. The canvas stays loaded under it, out of
 * reach, so the selection Insert here goes by is the one the author left there. Its frame's preview (IsolatedFrame) is
 * let go of as another card opens, the tab closes or the project changes (lib/component-open).
 *
 * A code section can be made the author's own (#3478): Make it my own asks the AI for a design of their own that
 * matches it. A design made that way is shown with it from Compare with, each frame named, side by side while both stay
 * readable and one above the other when they would not.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { ArrowDown, ArrowLeft, ArrowRightLeft, ArrowUp, ChevronDown, Copy, Plus, Sparkles, X } from 'lucide-react';
import type { PaletteScheme } from '@shared/color-scheme';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { versionsOf } from '@shared/component-lineage';
import { useStore } from '../store';
import { currentOwner } from '../lib/actions';
import { insertLanding } from '../lib/command-inserts';
import { ownerLabel } from '@shared/model';
import {
  choosePreviewVariant,
  closeComponentPreview,
  comparePreviewWith,
  comparedVariants,
  focusPickedCard,
  insertPreviewed,
  previewSubject,
  subjectSpec
} from '../lib/component-open';
import { REBUILD_LABEL } from '../lib/theme-rebuild';
import { SWITCH_LABEL } from '../lib/switch-placements';
import { rightRailPressed } from '../lib/right-rail';
import { useProjectBlock } from '../components/BlockedNote';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import { CutTip } from '../components/CutTip';
import { Segmented, useMenu, type MenuItem } from '../components/ui';
import { previewAxes, shownOptions, usePreviewRoutes } from './inspector/component-preview';
import './ComponentPreviewPane.css';
import { useEditorDirection } from '../lib/i18n';

/** The room round the frame. */
const PAD = 16;
/** The height, at the editor's width, at or under which a component opens at its actual size (see `actual`). */
const COMPACT = 220;
/** Between the original and a design compared with it, and the height of each one's caption above it. */
const GAP = 16;
const CAPTION = 24;
/** The scale under which two frames side by side are too small to read: compared, they go one above the other. */
const SIDE_BY_SIDE = 0.4;
/** One above the other, the room above, between and under them, closer than a single frame's so both fit. */
const STACKED_PAD = 8;
/** One above the other, the scale both are drawn at to be in view together, at the least: past it, the stage scrolls. */
const STACKED_MIN = 0.35;

export function ComponentPreviewPane({
  url,
  viewport,
  scheme,
  bottom = 0
}: {
  url: string | null;
  viewport: number;
  scheme?: PaletteScheme;
  bottom?: number;
}) {
  const editorDir = useEditorDirection();
  const uid = useId();
  const shown = useStore((s) => s.componentPreview);
  const st = useStore((s) => s.snapshot?.state);
  const revision = useStore((s) => s.snapshot?.revision);
  // Where Insert here puts it follows the selection, a slot picked for Insert and what is being edited.
  const selection = useStore((s) => s.selection);
  const slotTarget = useStore((s) => s.slotTarget);
  useStore((s) => [s.pageId, s.definitionMode?.definitionId, s.templateMode].join('|'));
  const hold = useProjectBlock('insert it');
  // The Inspector beside it holds its options; while another panel or none is there, the bar holds them.
  const inspectorShown = useStore((s) => rightRailPressed(s, 'inspect'));
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** The stage's room in view (`w`, `h`), and its whole height with the scroll strip's (`room`), which Fit is worked out from. */
  const [size, setSize] = useState({ w: 0, h: 0, room: 0 });
  /**
   * Shown at the editor's width as it is, scrolling sideways, rather than scaled down to the room: as the author
   * chose, or else by itself for a compact component (a control, a strip), whose words scaling would make too small to
   * read. A section-sized one starts fitted, whole in view.
   */
  const [chosenSize, setChosenSize] = useState<{ id: string; actual: boolean } | null>(null);
  const [compact, setCompact] = useState<{ id: string; is: boolean } | null>(null);
  /** How tall each component shown is at the editor's width, as its frame last measured it: compared ones are fitted to both. */
  const [tall, setTall] = useState<Record<string, number>>({});
  const measured = (key: string, h: number) => setTall((t) => (t[key] === h ? t : { ...t, [key]: h }));
  /** How far the stage is scrolled sideways, for its scroll strip. */
  const [scrolled, setScrolled] = useState(0);
  /** Compared one above the other and taller than the stage: whether the author's design is the one scrolled to. */
  const [below, setBelow] = useState<{ over: boolean; second: boolean }>({ over: false, second: false });
  useLayoutEffect(() => {
    const el = body.current;
    const all = stage.current;
    if (!el || !all) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight, room: all.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(all);
    return () => ro.disconnect();
  }, []);
  // Takes focus as it opens, so the keyboard is on it rather than on the canvas under it. Focus left in it as it closes
  // goes back to the card it was opened from.
  const id = shown?.id;
  useEffect(() => {
    if (!id) return;
    ref.current?.focus({ preventScroll: true });
  }, [id]);
  // The pane as last drawn: kept after it unmounts, to tell whether focus was in it.
  const drawn = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (ref.current) drawn.current = ref.current;
  });
  useEffect(() => {
    return () => {
      const el = drawn.current;
      const at = document.activeElement;
      if (!el || !(at === document.body || at === null || el.contains(at))) return;
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body && document.activeElement !== null) return;
        focusPickedCard();
      });
    };
  }, []);
  const subject = st && shown ? previewSubject(st, shown.id) : null;
  // Gone from the project and the theme (another theme chosen): nothing is left to show.
  const gone = !!shown && !!st && !subject;
  useEffect(() => {
    if (gone) closeComponentPreview();
  }, [gone]);
  if (!shown || !st || !subject) return null;
  const { def, installed } = subject;
  const spec = subjectSpec(subject, shown.variants);
  const landing = insertLanding(st, currentOwner(), selection, spec, slotTarget);
  const refused = 'refused' in landing ? landing.refused : null;
  // A design of the author's own made from it (#3478), shown with it while it is still in the project.
  const compare = shown.compare ? versionsOf(st.components, def.id).find((v) => v.id === shown.compare) : undefined;
  // The options the original shows, where the design has the same ones: a faithful rebuild then shows the same.
  const compareVariants = compare ? comparedVariants(def, compare, shown.variants) : undefined;
  const room = Math.max(0, size.w - PAD * 2);
  const fitted = Math.min(1, room / viewport);
  // Compared, side by side while each keeps a readable scale, else one above the other, scaled so both are in view
  // where that keeps them readable.
  const paired = Math.min(1, Math.max(0, room - GAP) / 2 / viewport);
  const stacked = !!compare && paired < SIDE_BY_SIDE;
  const both = compare ? (tall[def.id] ?? 0) + (tall[compare.id] ?? 0) : 0;
  const padBlock = stacked ? STACKED_PAD : PAD;
  const gap = stacked ? STACKED_PAD : GAP;
  // Worked out from the stage's whole height, the scroll strip's with it: the strip shows only at actual size, so Fit
  // says the same scale whichever is chosen.
  const tallRoom = Math.max(0, size.room - padBlock * 2 - CAPTION * 2 - gap);
  const fits = !compare ? fitted : !stacked ? paired : both ? Math.max(STACKED_MIN, Math.min(fitted, tallRoom / both)) : fitted;
  // Scaled down only when the room is narrower than the editor's width; then the author can see it at its own size.
  const shrunk = fits < 0.98;
  const actual = chosenSize?.id === def.id ? chosenSize.actual : compact?.id === def.id && compact.is;
  const scale = actual && shrunk ? 1 : fits;
  const setActual = (on: boolean) => setChosenSize({ id: def.id, actual: on });
  const height = Math.max(120, size.h - padBlock * 2 - (compare ? CAPTION : 0)) / Math.max(scale, 0.01);
  const headingId = `${uid}-heading`;
  // Where Insert here puts it: the page (or design) first, unless the words already name it, then where on it.
  const owner = currentOwner();
  const ownerName = owner ? ownerLabel(st, owner) : '';
  const goes =
    'where' in landing
      ? ownerName && !landing.where.includes(ownerName)
        ? `Goes on ${ownerName}, ${landing.where}`
        : `Goes ${landing.where}`
      : '';
  const percent = Math.round(fits * 100);
  // Wider than the stage (its actual size): a strip under it says so and scrolls it.
  const sheet = Math.round(viewport * scale);
  const across = (compare && !stacked ? sheet * 2 + gap : sheet) + PAD * 2;
  const overflow = Math.max(0, Math.round(across - size.w));
  // Where the author's design starts in the stage, and whether it is the one in view, read as the stage scrolls or
  // changes; the way to it and back is offered only while the two don't both fit.
  const secondTop = () => {
    const el = body.current;
    const second = el?.querySelector<HTMLElement>('[data-preview-sheet="compare"]');
    return el && second ? second.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - padBlock : null;
  };
  const readBelow = () => {
    const el = body.current;
    const top = secondTop();
    const next =
      el && top !== null && stacked
        ? { over: el.scrollHeight > el.clientHeight + 1, second: el.scrollTop + 1 >= Math.min(top, el.scrollHeight - el.clientHeight) }
        : { over: false, second: false };
    setBelow((b) => (b.over === next.over && b.second === next.second ? b : next));
  };
  useLayoutEffect(readBelow);
  const showOther = () => {
    const el = body.current;
    const top = secondTop();
    if (el && top !== null) el.scrollTo({ top: below.second ? 0 : top, left: el.scrollLeft });
  };
  const stopComparing = () => {
    comparePreviewWith('');
    ref.current?.focus({ preventScroll: true });
  };
  const insertIt = async () => {
    if (busy || refused || hold) return;
    setBusy(true);
    try {
      await insertPreviewed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="cmp-preview"
      ref={ref}
      tabIndex={-1}
      role="region"
      aria-labelledby={headingId}
      aria-describedby={`${uid}-kind`}
      data-testid="component-preview"
      data-component={def.id}
      data-installed={installed}
      style={bottom ? { bottom } : undefined}
    >
      {/* A bar of its own over the canvas, one row: the way back, what it is, its size, and Insert here with where it
          goes. The editor's own bar, reading its way over the canvas's left-to-right frame (#4564). */}
      <div className="cmp-preview-top" dir={editorDir}>
        <div className="cmp-preview-head">
          {/* Back to the page it was opened over, in words (Esc too), leading the bar as a way back does. */}
          <Tooltip keys="⎋">
            <button type="button" className="btn btn-sm btn-ghost cmp-preview-close" onClick={closeComponentPreview}>
              <ArrowLeft aria-hidden="true" />
              Back to page
            </button>
          </Tooltip>
          <div className="cmp-preview-title">
            <CutTip text={def.name}>
              <h2 id={headingId}>{def.name}</h2>
            </CutTip>
            <span className="cmp-preview-kind" id={`${uid}-kind`}>
              <span className="badge">Read-only</span>
              <span className="sr-only"> preview of a theme component. Choosing its options changes only this preview.</span>
            </span>
          </div>
          {/* The preview's own size (the canvas's zoom is another): fitted to the room, saying how far, or its actual
              size, scrolling sideways. */}
          {shrunk && (
            <span className="cmp-preview-size" data-preview-size>
              <Segmented
                label="Preview size"
                value={actual ? 'actual' : 'fit'}
                onChange={(v) => setActual(v === 'actual')}
                options={[
                  { value: 'fit', label: `Fit (${percent}%)`, tip: `Drawn at ${percent}% to fit the stage` },
                  { value: 'actual', label: 'Actual size', tip: 'At the editor’s width, scrolling sideways' }
                ]}
              />
            </span>
          )}
          {/* Insert here, with where it goes under it, so the note can't be read as anything else's. Compared, it names
              which of the two it adds. */}
          <button
            type="button"
            className="btn btn-sm btn-primary cmp-preview-insert"
            data-preview-insert
            disabled={!!refused || !!hold || busy}
            aria-describedby={`${uid}-landing`}
            onClick={() => void insertIt()}
          >
            <Plus aria-hidden="true" />
            {busy ? 'Inserting…' : compare ? 'Insert original' : 'Insert here'}
          </button>
          {/* Under the controls: where Insert here goes, ending where it ends; before it, the ways to a version of one's
              own while the Inspector isn't there to hold them, and the way out of a comparison, kept in view however the
              stage scrolls. */}
          <div className="cmp-preview-sub">
            {!inspectorShown && <OwnMenu st={st} def={def} installed={installed} />}
            {compare && (
              <button type="button" className="btn btn-sm btn-ghost cmp-preview-stop" onClick={stopComparing}>
                <X aria-hidden="true" />
                Stop comparing
              </button>
            )}
            {/* One above the other and too tall for both to be in view (at actual size): to the other, keeping the
                place across. */}
            {compare && below.over && (
              <button type="button" className="btn btn-sm btn-ghost" data-preview-other onClick={showOther}>
                {below.second ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
                {below.second ? 'Show original' : 'Show your design'}
              </button>
            )}
            <span className="cmp-preview-note cmp-preview-landing" id={`${uid}-landing`} data-refused={refused || hold ? true : undefined}>
              {hold ? hold.text : refused ? `Can’t go here: ${refused}` : goes}
            </span>
          </div>
        </div>
        {!inspectorShown && <PreviewAxes def={def} variants={shown.variants} />}
      </div>
      <div className="cmp-preview-stage" ref={stage}>
        <div
          className="cmp-preview-body"
          ref={body}
          style={{ padding: `${padBlock}px ${PAD}px`, '--cmp-room': `${room}px` } as CSSProperties}
          onScroll={(e) => {
            setScrolled(Math.abs(e.currentTarget.scrollLeft));
            readBelow();
          }}
        >
          {size.w > 0 && (
            <div className="cmp-preview-sheets" data-stacked={stacked || undefined} style={{ gap }}>
              <figure className="cmp-preview-sheet" data-preview-sheet="original" style={{ width: Math.round(viewport * scale) }}>
                {compare && (
                  <figcaption className="cmp-preview-caption" dir={editorDir}>
                    <span>Theme original: {def.name}</span>
                  </figcaption>
                )}
                {/* A frame of its own for each component: one opened in its place lets the last one go at once, rather
                  once its own preview arrives. A variant chosen refreshes it. Only as tall as the component is, so a short
                  one is not lost at the top of an empty page. */}
                <IsolatedFrame
                  key={`${shown.opening}:${shown.id}`}
                  spec={spec}
                  title={compare ? `Theme original: ${def.name}, live preview` : `${def.name}, live preview`}
                  what="This component"
                  url={url}
                  revision={revision}
                  viewport={viewport}
                  scale={scale}
                  height={height}
                  scheme={scheme}
                  prefix="cmp-preview"
                  interactive
                  fit
                  onMeasured={(h) => {
                    measured(def.id, h);
                    setCompact((c) => (c?.id === def.id ? c : { id: def.id, is: h <= COMPACT }));
                  }}
                />
              </figure>
              {compare && (
                <figure className="cmp-preview-sheet" data-preview-sheet="compare" style={{ width: Math.round(viewport * scale) }}>
                  <figcaption className="cmp-preview-caption" dir={editorDir}>
                    <span>Your design: {compare.name}</span>
                  </figcaption>
                  <IsolatedFrame
                    key={`${shown.opening}:${compare.id}`}
                    spec={{
                      definitionId: compare.id,
                      ...(compareVariants && Object.keys(compareVariants).length ? { variants: compareVariants } : {})
                    }}
                    title={`Your design: ${compare.name}, live preview`}
                    what="Your design"
                    url={url}
                    revision={revision}
                    viewport={viewport}
                    scale={scale}
                    height={height}
                    scheme={scheme}
                    prefix="cmp-preview"
                    interactive
                    fit
                    onMeasured={(h) => measured(compare.id, h)}
                  />
                </figure>
              )}
            </div>
          )}
        </div>
        {overflow > 0 && <SideScroll scroller={body} max={overflow} at={scrolled} shown={size.w / across} dir={editorDir} />}
      </div>
    </div>
  );
}

/**
 * A strip under the stage while the sample is wider than it (its actual size): a track whose thumb shows how much of
 * the width is in view and where, dragged, clicked or moved with the arrow keys to scroll the stage sideways, as a
 * scrollbar that stays would.
 */
/** How far an arrow key scrolls the stage. */
const STEP = 40;

function SideScroll({
  scroller,
  max,
  at,
  shown,
  dir
}: {
  scroller: RefObject<HTMLDivElement | null>;
  max: number;
  at: number;
  shown: number;
  dir: 'ltr' | 'rtl';
}) {
  const track = useRef<HTMLInputElement>(null);
  const [width, setWidth] = useState(0);
  const to = (v: number) => {
    const el = scroller.current;
    if (el) el.scrollLeft = getComputedStyle(el).direction === 'rtl' ? -v : v;
  };
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <label className="cmp-preview-scroll" dir={dir}>
      <span>Scroll sideways</span>
      <input
        ref={track}
        type="range"
        min={0}
        max={max}
        step={1}
        value={Math.min(at, max)}
        aria-valuetext={`${Math.round((Math.min(at, max) / max) * 100)}% across`}
        style={{ '--cmp-thumb': `${Math.max(32, Math.round(width * shown))}px` } as CSSProperties}
        onChange={(e) => to(Number(e.currentTarget.value))}
        onKeyDown={(e) => {
          // The arrow keys move a useful way, as a scrollbar's do, rather than one pixel at a time; Left and Right the
          // way the thumb is drawn to go, which right to left is the other way.
          const back = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
          const on = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
          const step = e.key === back || e.key === 'ArrowDown' ? -STEP : e.key === on || e.key === 'ArrowUp' ? STEP : 0;
          if (!step) return;
          e.preventDefault();
          to(Math.max(0, Math.min(max, Math.min(at, max) + step)));
        }}
      />
    </label>
  );
}

/**
 * The ways to a version of the author's own in one menu, while the Inspector is not beside the preview (hidden, or the
 * AI or Site styles in its place) to offer them: each said as the Inspector says it, a refused one still listed with why.
 */
function OwnMenu({ st, def, installed }: { st: ProjectState; def: ComponentDefinition; installed: boolean }) {
  const menu = useMenu();
  const routes = usePreviewRoutes(st, def, installed);
  const items: MenuItem[] = [
    ...(routes.copy ? [{ label: routes.copy.label, icon: <Copy />, description: routes.copy.says, onSelect: routes.makeCopy }] : []),
    ...(routes.rebuild
      ? [
          {
            label: REBUILD_LABEL,
            icon: <Sparkles />,
            description: routes.rebuild.says,
            disabled: !!routes.rebuild.problem,
            onSelect: routes.makeOwn
          }
        ]
      : []),
    ...(routes.switchable ? [{ label: SWITCH_LABEL, icon: <ArrowRightLeft />, onSelect: routes.switchTo }] : []),
    ...(routes.versions.length
      ? [
          { separator: true },
          { heading: 'Compare with' },
          { label: 'Nothing', checked: !routes.compare, onSelect: () => comparePreviewWith('') },
          ...routes.versions.map((v) => ({
            id: v.id,
            label: `Your design: ${v.name}`,
            checked: routes.compare?.id === v.id,
            onSelect: () => comparePreviewWith(v.id)
          }))
        ]
      : [])
  ];
  if (!items.length) return null;
  return (
    <>
      <button
        type="button"
        className="btn btn-sm btn-ghost cmp-preview-own"
        {...menu.triggerProps('own')}
        onClick={(e) => menu.openAt(e.currentTarget, items, 'Your own version')}
      >
        Your own version
        <ChevronDown className="chev" aria-hidden="true" />
      </button>
      {menu.node}
    </>
  );
}

/**
 * The options to try, as compact labelled pickers in a row under the bar, while the Inspector is not beside the preview
 * to offer them as radio rows: each option still offered once on screen.
 */
function PreviewAxes({ def, variants }: { def: ComponentDefinition; variants: Record<string, string> | undefined }) {
  const axes = previewAxes(def);
  const chosen = shownOptions(def, variants);
  if (!axes.length) return null;
  return (
    <div className="cmp-preview-bar" style={{ '--axes': axes.length } as CSSProperties}>
      {axes.map(([axis, a]) => (
        <label key={axis} className="cmp-preview-axis">
          <span>{a.label || axis}</span>
          <select
            className="select sm"
            data-preview-axis={axis}
            value={chosen[axis]}
            onChange={(e) => choosePreviewVariant(axis, e.target.value)}
          >
            {Object.entries(a.options).map(([option, o]) => (
              <option key={option} value={option}>
                {o.label || option}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
