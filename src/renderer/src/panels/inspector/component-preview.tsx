import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, Component, Copy, FileCode2, FileText, LayoutTemplate, PanelBottom, PanelTop, Sparkles } from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { axesOf } from '@shared/variants';
import { versionsOf } from '@shared/component-lineage';
import { getState, setState, toast, useStore } from '../../store';
import { choosePreviewVariant, comparePreviewWith, previewSubject, previewVariants } from '../../lib/component-open';
import { usageOf } from '../../lib/component-library';
import { codeParents, overviewPlaces, showOverviewPlace, type OverviewPlace } from '../../lib/component-overview';
import { definitionActionsOffered } from '../../lib/components-view';
import { canDuplicate } from '../../lib/duplicate-component';
import { REBUILD_LABEL, openRebuild, rebuildSaid } from '../../lib/theme-rebuild';
import { SWITCH_LABEL, openSwitch, switchVersions } from '../../lib/switch-placements';
import { Tooltip } from '../../components/Tooltip';
import { Field } from '../../components/ui';
import { Header, LEVEL, Section } from './chrome';

/** The axes a theme component can be tried with: those with a choice to make. */
export const previewAxes = (def: ComponentDefinition) => axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);

/** The option each axis shows now: the one tried, else the theme's default. */
export function shownOptions(def: ComponentDefinition, variants: Record<string, string> | undefined): Record<string, string> {
  const tried = previewVariants(def, variants) ?? {};
  return Object.fromEntries(previewAxes(def).map(([axis, a]) => [axis, tried[axis] ?? a.default]));
}

/**
 * The ways from a theme component previewed to a version of the author's own (#3463, #3478, #3479), offered once in the
 * Inspector and, while it is not on screen, from the preview's bar: an editable copy (which says what it needs outside
 * Developer mode), Make it my own (which stays and says why when the AI can't take it), the designs made from it to
 * compare it with, and switching its placements to one of them.
 */
export function usePreviewRoutes(st: ProjectState, def: ComponentDefinition, installed: boolean) {
  const dev = useStore((s) => !!s.settings?.developerMode);
  const shown = useStore((s) => s.componentPreview);
  // As the AI is offered here now (the remote role, AI features and content mode all count): null when it isn't
  // offered, '' when it can be used, else why it can't.
  const rebuildSays = useStore((s) => rebuildSaid(s, def));
  const code = def.kind === 'code';
  const versions = versionsOf(st.components, def.id);
  const compare = shown?.compare ? versions.find((v) => v.id === shown.compare) : undefined;
  const switchable = installed && usageOf(st, def.id).status === 'used' && switchVersions(st, def).length > 0;
  // Each says what it does, so the copy and the AI's rebuild are told apart before either is pressed; the copy says
  // what it needs first, and a rebuild that can't be had says why.
  return {
    copy: canDuplicate(def, true)
      ? code && !dev
        ? { label: 'How to make an editable copy…', says: 'Needs Developer mode' }
        : { label: 'Make an editable copy…', says: 'Copies it as it is, for you to edit.' }
      : null,
    rebuild:
      rebuildSays === null
        ? null
        : { problem: rebuildSays || null, says: rebuildSays || 'The AI rebuilds it as a design of yours to edit.' },
    versions,
    compare,
    switchable,
    makeCopy: () =>
      setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } }),
    // Refused, it stays where the author looks for it and says why, rather than vanishing.
    makeOwn: () => (rebuildSays ? toast(rebuildSays, 'info') : openRebuild(def)),
    switchTo: () => openSwitch(def.id, compare?.id ?? versions[0]?.id, shown?.start)
  };
}

const placeIcon = (p: OverviewPlace) =>
  p.owner.kind === 'shell' ? (
    p.owner.id === 'footer' ? (
      <PanelBottom aria-hidden="true" />
    ) : (
      <PanelTop aria-hidden="true" />
    )
  ) : p.owner.kind === 'component' ? (
    <Component aria-hidden="true" />
  ) : p.owner.kind === 'page' ? (
    <FileText aria-hidden="true" />
  ) : (
    <LayoutTemplate aria-hidden="true" />
  );

/**
 * The Inspector while a theme component from the Components tab covers the canvas (#5236, #6838): the place to try it,
 * beside the sample. That component, never the page and selection under it, which stay out of reach until Back to page
 * shows them again. Its design options first, every option in view and the one shown chosen, changing the sample alone;
 * then, each folded until wanted, the ways to a version of the author's own, where the site uses it and what it is made
 * of. The preview's bar keeps the way back, its size and Insert here.
 */
export function ComponentPreviewOverview({ state }: { state: ProjectState }) {
  const shown = useStore((s) => s.componentPreview);
  const subject = shown ? previewSubject(state, shown.id) : null;
  const key = `component-preview:${shown?.id ?? ''}`;
  if (!subject)
    return (
      <div className="panel-body insp" key={key}>
        <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
          Nothing to inspect in a component preview.
        </p>
      </div>
    );
  return <PreviewOverview key={key} state={state} def={subject.def} installed={subject.installed} />;
}

function PreviewOverview({ state, def, installed }: { state: ProjectState; def: ComponentDefinition; installed: boolean }) {
  const uid = useId();
  const variants = useStore((s) => s.componentPreview?.variants);
  const guest = useStore((s) => !definitionActionsOffered(s.snapshot));
  const routes = usePreviewRoutes(state, def, installed);
  const axes = previewAxes(def);
  const chosen = shownOptions(def, variants);
  const properties = Object.values(def.properties ?? {}).map((p) => p.label);
  const slots = Object.values(def.slots ?? {}).map((s) => s.label);
  const parts = Object.entries(def.parts ?? {})
    .filter(([id]) => id !== 'root')
    .map(([, p]) => p.label);
  const usage = installed ? usageOf(state, def.id) : null;
  const places = useMemo(() => (installed ? overviewPlaces(state, def, guest) : []), [state, def, guest, installed]);
  const coded = useMemo(() => (installed ? codeParents(state, def) : []), [state, def, installed]);
  // As the Components tab's card says it: a theme component the site doesn't use isn't on the site yet.
  const usedSays =
    !usage || usage.status === 'unused' ? 'Not on this site yet' : usage.status === 'used' ? usage.where : 'Needed by code';
  const own = routes.copy || routes.rebuild || routes.versions.length > 0;
  return (
    <div className="panel-body insp insp-component-preview">
      <Header title={def.name} kind="Theme component" tone="definition" icon={<Component />} />
      {def.description && <Description text={def.description} />}
      {axes.length > 0 && (
        <Section title="Design" id="preview-design" level={LEVEL} remember={false}>
          {/* Compared with a design of the author's own, the choices show on both and the button adds the original. */}
          <p className="insp-note muted">
            {routes.compare
              ? 'Only the previews change. Your design uses the options it supports. Insert original adds the theme component as shown.'
              : 'Choices here change only this preview. Insert here adds it as shown.'}
          </p>
          {axes.map(([axis, a]) => (
            <fieldset key={axis} className="insp-preview-axis" data-preview-axis={axis}>
              <legend className="field-label">{a.label || axis}</legend>
              {Object.entries(a.options).map(([option, o]) => (
                <label key={option} className="insp-preview-option">
                  <input
                    type="radio"
                    name={`${uid}-${axis}`}
                    value={option}
                    checked={chosen[axis] === option}
                    onChange={() => choosePreviewVariant(axis, option)}
                  />
                  {/* Its chosen (semibold) width kept, so choosing never moves the words or wraps them anew. */}
                  <span className="insp-preview-option-label" data-label={o.label || option}>
                    {o.label || option}
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </Section>
      )}
      {own && (
        <Section
          title="Your own version"
          id="preview-own"
          level={LEVEL}
          defaultOpen={false}
          remember={false}
          scope={
            routes.versions.length
              ? `${routes.versions.length} design${routes.versions.length === 1 ? '' : 's'} of yours`
              : routes.copy && routes.rebuild
                ? 'Copy or rebuild'
                : undefined
          }
        >
          {routes.copy && (
            <div className="insp-preview-route">
              <button
                type="button"
                className="btn btn-sm"
                data-preview-copy
                aria-describedby={`${uid}-copy`}
                onClick={routes.makeCopy}
              >
                <Copy aria-hidden="true" />
                {routes.copy.label}
              </button>
              {/* Pressed without Developer mode, it says what to turn on and where (the duplicate dialog's own step, #3463). */}
              <span className="field-hint" id={`${uid}-copy`}>
                {routes.copy.says}
              </span>
            </div>
          )}
          {routes.rebuild && (
            <div className="insp-preview-route">
              <Tooltip label={routes.rebuild.problem ? 'Can’t be made your own' : 'Ask the AI'}>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-preview-rebuild
                  aria-disabled={routes.rebuild.problem ? true : undefined}
                  aria-describedby={`${uid}-rebuild`}
                  onClick={routes.makeOwn}
                >
                  <Sparkles aria-hidden="true" />
                  {REBUILD_LABEL}
                </button>
              </Tooltip>
              <span className="field-hint" id={`${uid}-rebuild`}>
                {routes.rebuild.says}
              </span>
            </div>
          )}
          {routes.versions.length > 0 && (
            <Field label="Compare with">
              <select
                className="select sm"
                data-preview-compare
                value={routes.compare?.id ?? ''}
                onChange={(e) => comparePreviewWith(e.target.value)}
              >
                <option value="">Nothing</option>
                {routes.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    Your design: {v.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {routes.switchable && (
            <div className="insp-preview-route">
              <Tooltip label="Show your design in place of this one, where you choose">
                <button type="button" className="btn btn-sm" data-preview-switch onClick={routes.switchTo}>
                  <ArrowRightLeft aria-hidden="true" />
                  {SWITCH_LABEL}
                </button>
              </Tooltip>
            </div>
          )}
        </Section>
      )}
      <Section title="Used on" id="preview-used" level={LEVEL} defaultOpen={false} remember={false} scope={usedSays}>
        {places.length || coded.length ? (
          <ul className="insp-preview-places" aria-label={`Where ${def.name} is used`}>
            {places.map((p) => (
              <li key={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`}>
                <Tooltip label={p.unavailable ?? (p.count > 1 ? 'Go to the first placement here' : 'Go to this placement')}>
                  <button
                    type="button"
                    className="insp-mini"
                    data-place={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`}
                    aria-disabled={p.unavailable ? true : undefined}
                    onClick={() => (p.unavailable ? toast(p.unavailable, 'info') : void showOverviewPlace(def.id, p, 'components'))}
                  >
                    {placeIcon(p)}
                    <span>{p.label}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
            {coded.map((d) => (
              <li key={`code:${d.id}`} className="insp-preview-coded">
                <FileCode2 aria-hidden="true" />
                <span>In the code of {d.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="insp-note muted">
            Not on this site yet. {routes.compare ? 'Insert original' : 'Insert here'} adds it to the site.
          </p>
        )}
      </Section>
      {properties.length + slots.length + parts.length > 0 && (
        <Section title="Details" id="preview-details" level={LEVEL} defaultOpen={false} remember={false}>
          {properties.length > 0 && <ReadOnlyList title="Properties" label={`Properties of ${def.name}`} items={properties} />}
          {slots.length > 0 && <ReadOnlyList title="Slots" label={`Slots of ${def.name}`} items={slots} />}
          {parts.length > 0 && <ReadOnlyList title="Parts" label={`Parts of ${def.name}`} items={parts} />}
        </Section>
      )}
    </div>
  );
}

/** A description's first sentence: what the component is, before the details of how it works. */
const leadOf = (text: string): string => text.match(/^[\s\S]+?[.!?](?=\s+\S)/)?.[0] ?? text;

/**
 * What it is for: its first sentence, whole, until the author asks for the rest (a sentence too long for four lines is
 * cut there, and the rest is a click away too).
 */
function Description({ text }: { text: string }) {
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const lead = leadOf(text);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [lead, open]);
  return (
    <div className="insp-preview-desc">
      <p ref={ref} id={id} className="insp-note muted" data-clamped={open ? undefined : true}>
        {open ? text : lead}
      </p>
      {(long || open || lead !== text) && (
        <button type="button" className="link-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

function ReadOnlyList({ title, label, items }: { title: string; label: string; items: string[] }) {
  return (
    <div className="insp-preview-group">
      <h5 className="field-label">
        {title} <span className="insp-count">{items.length}</span>
      </h5>
      <ul className="insp-preview-list" aria-label={label}>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
