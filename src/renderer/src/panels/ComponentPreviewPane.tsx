/**
 * A theme component opened from the Components tab (#3470), shown on its own over the canvas, read-only, at the
 * editor's width: its variants to try, where the site uses it, Insert here (where Insert would put it now), and an
 * editable copy (#3463), which says what it needs without Developer mode. The canvas stays loaded under it, out of
 * reach, so the selection Insert here goes by is the one the author left there. Its frame's preview (IsolatedFrame)
 * is let go of as another card opens, the tab closes or the project changes (lib/component-open).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Plus, X } from 'lucide-react';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { getState, setState, useStore } from '../store';
import { currentOwner } from '../lib/actions';
import { insertLanding } from '../lib/command-inserts';
import { usageOf } from '../lib/component-library';
import { closeComponentPreview, focusPickedCard, insertPreviewed, previewSubject, previewVariants, subjectSpec } from '../lib/component-open';
import { canDuplicate } from '../lib/duplicate-component';
import { useProjectBlock } from '../components/BlockedNote';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './ComponentPreviewPane.css';

/** The room round the frame. */
const PAD = 16;

export function ComponentPreviewPane({ url, viewport, scheme, bottom = 0 }: { url: string | null; viewport: number; scheme?: PaletteScheme; bottom?: number }) {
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
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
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
  const scale = Math.min(1, Math.max(0, size.w - PAD * 2) / viewport);
  const height = Math.max(120, size.h - PAD * 2) / Math.max(scale, 0.01);
  const headingId = `${uid}-heading`;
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
  const copy = () => setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
  const where = usage ? (usage.status === 'used' ? `${usage.short}: ${usage.places.slice(0, 4).join(', ')}${usage.places.length > 4 ? ` and ${usage.places.length - 4} more` : ''}` : usage.status === 'needed' ? 'Not placed, but needed by code' : 'Not used anywhere yet') : 'Not on this site yet';
  return (
    <div className="cmp-preview" ref={ref} tabIndex={-1} role="region" aria-labelledby={headingId} data-testid="component-preview" data-component={def.id} data-installed={installed} style={bottom ? { bottom } : undefined}>
      <div className="cmp-preview-head">
        <div className="cmp-preview-title">
          <h2 id={headingId}>{def.name}</h2>
          <span className="cmp-preview-kind">Theme component · read-only</span>
        </div>
        <Tooltip label="Close the preview" state="Esc also closes it">
          <button type="button" className="icon-btn" aria-label="Close the preview" aria-keyshortcuts="Escape" onClick={closeComponentPreview}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <div className="cmp-preview-bar">
        {axes.map(([axis, a]) => (
          <label key={axis} className="cmp-preview-axis">
            <span>{a.label || axis}</span>
            <select className="select sm" data-preview-axis={axis} value={variants[axis] ?? a.default} onChange={(e) => choose(axis, e.target.value)}>
              {Object.entries(a.options).map(([option, o]) => (
                <option key={option} value={option}>
                  {o.label || option}
                </option>
              ))}
            </select>
          </label>
        ))}
        <span className="cmp-preview-where" data-usage={usage?.status ?? 'catalog'}>
          {where}
        </span>
        <span className="cmp-preview-actions">
          <span className="cmp-preview-landing" id={`${uid}-landing`}>
            {hold ? hold.text : refused ? `Can’t go here: ${refused}` : 'where' in landing ? `Goes ${landing.where}` : ''}
          </span>
          <button type="button" className="btn btn-sm btn-primary" data-preview-insert disabled={!!refused || !!hold || busy} aria-describedby={`${uid}-landing`} onClick={() => void insertIt()}>
            <Plus aria-hidden="true" />
            {busy ? 'Inserting…' : 'Insert here'}
          </button>
          {copyable && (
            <button type="button" className="btn btn-sm" data-preview-copy aria-describedby={code && !dev ? `${uid}-needs` : undefined} onClick={copy}>
              <Copy aria-hidden="true" />
              {code ? 'Make an editable copy…' : 'Duplicate…'}
            </button>
          )}
          {copyable && code && !dev && (
            <span className="cmp-preview-needs" id={`${uid}-needs`}>
              Needs Developer mode
            </span>
          )}
        </span>
      </div>
      <div className="cmp-preview-body" ref={body} style={{ padding: PAD }}>
        {size.w > 0 && (
          <div className="cmp-preview-sheet" style={{ width: Math.round(viewport * scale) }}>
            {/* A frame of its own for each component: one opened in its place lets the last one go at once, rather
                once its own preview arrives. A variant chosen refreshes it. */}
            <IsolatedFrame key={`${shown.opening}:${shown.id}`} spec={spec} title={`${def.name}, live preview`} what="This component" url={url} revision={revision} viewport={viewport} scale={scale} height={height} scheme={scheme} prefix="cmp-preview" interactive />
          </div>
        )}
      </div>
    </div>
  );
}
