/**
 * A theme component opened from the Components tab (#3470), shown on its own over the canvas, read-only, at the
 * editor's width and only as tall as it is: a bar with its name, Insert here (and where Insert would put it now) and an
 * editable copy (#3463), which says what it needs without Developer mode; under them its variants to try and where the
 * site uses it. The canvas stays loaded under it, out of reach, so the selection Insert here goes by is the one the
 * author left there. Its frame's preview (IsolatedFrame) is let go of as another card opens, the tab closes or the
 * project changes (lib/component-open).
 *
 * A code section can be made the author's own (#3478): Make it my own asks the AI for a design of their own that
 * matches it. A design made that way is shown beside it from Compare with, each frame named, so the two can be told
 * apart at a glance.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRightLeft, Copy, Plus, Sparkles } from 'lucide-react';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { versionsOf } from '@shared/component-lineage';
import { getState, setState, toast, useStore } from '../store';
import { currentOwner } from '../lib/actions';
import { insertLanding } from '../lib/command-inserts';
import { ownerLabel } from '@shared/model';
import { usageOf } from '../lib/component-library';
import {
  closeComponentPreview,
  comparedVariants,
  focusPickedCard,
  insertPreviewed,
  previewSubject,
  previewVariants,
  subjectSpec
} from '../lib/component-open';
import { canDuplicate } from '../lib/duplicate-component';
import { REBUILD_LABEL, openRebuild, rebuildSaid } from '../lib/theme-rebuild';
import { SWITCH_LABEL, openSwitch, switchVersions } from '../lib/switch-placements';
import { useProjectBlock } from '../components/BlockedNote';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './ComponentPreviewPane.css';
import { useEditorDirection } from '../lib/i18n';

/** The room round the frame. */
const PAD = 16;
/** The height, at the editor's width, at or under which a component opens at its actual size (see `actual`). */
const COMPACT = 220;
/** Between the original and a design compared with it, and the height of each one's caption above it. */
const GAP = 16;
const CAPTION = 24;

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
  const dev = useStore((s) => !!s.settings?.developerMode);
  // Where Insert here puts it follows the selection, a slot picked for Insert and what is being edited.
  const selection = useStore((s) => s.selection);
  const slotTarget = useStore((s) => s.slotTarget);
  useStore((s) => [s.pageId, s.definitionMode?.definitionId, s.templateMode].join('|'));
  const hold = useProjectBlock('insert it');
  // Make it my own (#3478), as the AI is offered here now (the remote role, AI features and content mode all count):
  // null when it isn't shown, '' when it can be used, else why it can't.
  const rebuildSays = useStore((s) =>
    rebuildSaid(s, s.componentPreview && s.snapshot ? previewSubject(s.snapshot.state, s.componentPreview.id)?.def : null)
  );
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  /**
   * Shown at the editor's width as it is, scrolling sideways, rather than scaled down to the room: as the author
   * chose, or else by itself for a compact component (a control, a strip), whose words scaling would make too small to
   * read. A section-sized one starts fitted, whole in view.
   */
  const [chosenSize, setChosenSize] = useState<{ id: string; actual: boolean } | null>(null);
  const [compact, setCompact] = useState<{ id: string; is: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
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
  const variants = previewVariants(def, shown.variants) ?? {};
  const spec = subjectSpec(subject, shown.variants);
  const axes = axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);
  const usage = installed ? usageOf(st, def.id) : null;
  const landing = insertLanding(st, currentOwner(), selection, spec, slotTarget);
  const refused = 'refused' in landing ? landing.refused : null;
  const copyable = canDuplicate(def, true);
  const code = def.kind === 'code';
  const rebuild = rebuildSays === null ? null : { problem: rebuildSays || null };
  // Designs of the author's own made from it (#3478), and the one shown beside it, while it is still in the project.
  const versions = versionsOf(st.components, def.id);
  const compare = shown.compare ? versions.find((v) => v.id === shown.compare) : undefined;
  // Its placements switch to one of those (#3479): the one compared with it, else the first.
  const switchable = installed && usage?.status === 'used' && switchVersions(st, def).length > 0;
  // The options the original shows, where the design has the same ones: a faithful rebuild then shows the same.
  const compareVariants = compare ? comparedVariants(def, compare, shown.variants) : undefined;
  const columns = compare ? 2 : 1;
  const room = Math.max(0, size.w - PAD * 2 - GAP * (columns - 1)) / columns;
  const fitted = Math.min(1, room / viewport);
  // Scaled down only when the room is narrower than the editor's width; then the author can see it at its own size.
  const shrunk = fitted < 0.98;
  const actual = chosenSize?.id === def.id ? chosenSize.actual : compact?.id === def.id && compact.is;
  const scale = actual && shrunk ? 1 : fitted;
  const setActual = (on: boolean) => setChosenSize({ id: def.id, actual: on });
  const height = Math.max(120, size.h - PAD * 2 - (compare ? CAPTION : 0)) / Math.max(scale, 0.01);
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
  const sizeId = `${uid}-size`;
  const choose = (axis: string, option: string) => {
    const now = getState().componentPreview;
    if (now !== shown) return;
    setState({ componentPreview: { ...now, variants: { ...variants, [axis]: option } } });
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
  const copy = () =>
    setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
  const compareWith = (id: string) => {
    const now = getState().componentPreview;
    if (now !== shown) return;
    const { compare: _, ...rest } = now;
    setState({ componentPreview: id ? { ...rest, compare: id } : rest });
  };
  // Refused, it stays where the author looks for it and says why, rather than vanishing.
  const rebuildIt = () => (rebuild?.problem ? toast(rebuild.problem, 'info') : openRebuild(def));
  const where = usage
    ? usage.status === 'used'
      ? `${usage.short}: ${usage.places.slice(0, 4).join(', ')}${usage.places.length > 4 ? ` and ${usage.places.length - 4} more` : ''}`
      : usage.status === 'needed'
        ? 'Not placed, but needed by code'
        : 'Not used anywhere yet'
    : 'Not on this site yet';
  return (
    <div
      className="cmp-preview"
      ref={ref}
      tabIndex={-1}
      role="region"
      aria-labelledby={headingId}
      data-testid="component-preview"
      data-component={def.id}
      data-installed={installed}
      style={bottom ? { bottom } : undefined}
    >
      {/* A bar of its own over the canvas: what it is and what can be done with it, each action with its note; then its
          options, where the site uses it, and its size. */}
      {/* The editor's own bar, reading its way over the canvas's left-to-right frame (#4564). */}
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
            <h2 id={headingId}>{def.name}</h2>
            <span className="cmp-preview-kind">Read-only preview of a theme component</span>
          </div>
          {/* Each action with what it needs or where it goes under it, so neither note can be read as the other's. */}
          <span className="cmp-preview-actions">
            {copyable && (
              <span className="cmp-preview-act">
                <button
                  type="button"
                  className="btn btn-sm"
                  data-preview-copy
                  aria-describedby={code && !dev ? `${uid}-needs` : undefined}
                  onClick={copy}
                >
                  <Copy aria-hidden="true" />
                  {code && !dev ? 'How to make an editable copy…' : 'Make an editable copy…'}
                </button>
                {/* Pressed, it says what to turn on and where (the duplicate dialog's own step, #3463). */}
                {code && !dev && (
                  <span className="cmp-preview-note cmp-preview-needs" id={`${uid}-needs`}>
                    Needs Developer mode
                  </span>
                )}
              </span>
            )}
            {rebuild && (
              <span className="cmp-preview-act">
                <Tooltip
                  label={rebuild.problem ? 'Can’t be made your own' : 'The AI rebuilds it as a design of your own'}
                  state={rebuild.problem ?? undefined}
                >
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-preview-rebuild
                    aria-disabled={rebuild.problem ? true : undefined}
                    aria-describedby={rebuild.problem ? `${uid}-rebuild` : undefined}
                    onClick={rebuildIt}
                  >
                    <Sparkles aria-hidden="true" />
                    {REBUILD_LABEL}
                  </button>
                </Tooltip>
                {rebuild.problem && (
                  <span className="sr-only" id={`${uid}-rebuild`}>
                    {rebuild.problem}
                  </span>
                )}
              </span>
            )}
            {switchable && (
              <span className="cmp-preview-act">
                <Tooltip label="Show your design in place of this one, where you choose">
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-preview-switch
                    onClick={() => openSwitch(def.id, compare?.id ?? versions[0].id, shown.start)}
                  >
                    <ArrowRightLeft aria-hidden="true" />
                    {SWITCH_LABEL}
                  </button>
                </Tooltip>
              </span>
            )}
            <span className="cmp-preview-act">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-preview-insert
                disabled={!!refused || !!hold || busy}
                aria-describedby={`${uid}-landing`}
                onClick={() => void insertIt()}
              >
                <Plus aria-hidden="true" />
                {busy ? 'Inserting…' : 'Insert here'}
              </button>
              <span
                className="cmp-preview-note cmp-preview-landing"
                id={`${uid}-landing`}
                data-refused={refused || hold ? true : undefined}
              >
                {hold ? hold.text : refused ? `Can’t go here: ${refused}` : goes}
              </span>
            </span>
          </span>
        </div>
        <div className="cmp-preview-bar">
          {axes.map(([axis, a]) => (
            <label key={axis} className="cmp-preview-axis">
              <span>{a.label || axis}</span>
              <select
                className="select sm"
                data-preview-axis={axis}
                value={variants[axis] ?? a.default}
                onChange={(e) => choose(axis, e.target.value)}
              >
                {Object.entries(a.options).map(([option, o]) => (
                  <option key={option} value={option}>
                    {o.label || option}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {versions.length > 0 && (
            <label className="cmp-preview-axis">
              <span>Compare with</span>
              <select className="select sm" data-preview-compare value={compare?.id ?? ''} onChange={(e) => compareWith(e.target.value)}>
                <option value="">Nothing</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="cmp-preview-where" data-usage={usage?.status ?? 'catalog'}>
            {where}
          </span>
          {/* The preview's own size, named as the preview's (the canvas's zoom is another): scaled to fit the room, saying
              how far, or its actual size, scrolling sideways. */}
          {shrunk && (
            <span className="cmp-preview-size">
              <label htmlFor={sizeId}>Preview size</label>
              <select
                id={sizeId}
                className="select sm"
                value={actual ? 'actual' : 'fit'}
                onChange={(e) => setActual(e.target.value === 'actual')}
              >
                <option value="fit">Fit to the room ({Math.round(fitted * 100)}%)</option>
                <option value="actual">Actual size (100%)</option>
              </select>
            </span>
          )}
        </div>
      </div>
      <div className="cmp-preview-body" ref={body} style={{ padding: PAD }}>
        {size.w > 0 && (
          <div className="cmp-preview-sheets" style={{ gap: GAP }}>
            <figure className="cmp-preview-sheet" data-preview-sheet="original" style={{ width: Math.round(viewport * scale) }}>
              {compare && <figcaption className="cmp-preview-caption">Theme original: {def.name}</figcaption>}
              {/* A frame of its own for each component: one opened in its place lets the last one go at once, rather
                  once its own preview arrives. A variant chosen refreshes it. Only as tall as the component is, so a short
                  one is not lost at the top of an empty page. */}
              <IsolatedFrame
                key={`${shown.opening}:${shown.id}`}
                spec={spec}
                title={`${def.name}, live preview`}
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
                onMeasured={(h) => setCompact((c) => (c?.id === def.id ? c : { id: def.id, is: h <= COMPACT }))}
              />
            </figure>
            {compare && (
              <figure className="cmp-preview-sheet" data-preview-sheet="compare" style={{ width: Math.round(viewport * scale) }}>
                <figcaption className="cmp-preview-caption">Your design: {compare.name}</figcaption>
                <IsolatedFrame
                  key={`${shown.opening}:${compare.id}`}
                  spec={{
                    definitionId: compare.id,
                    ...(compareVariants && Object.keys(compareVariants).length ? { variants: compareVariants } : {})
                  }}
                  title={`${compare.name}, live preview`}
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
                />
              </figure>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
