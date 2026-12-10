import { ArrowLeft, Component } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { axesOf } from '@shared/variants';
import { useStore } from '../../store';
import { closeComponentPreview, previewSubject } from '../../lib/component-open';
import { usageOf } from '../../lib/component-library';
import { Header, LEVEL, Section } from './chrome';

/**
 * The Inspector while a theme component from the Components tab covers the canvas (#5236): that component, read-only,
 * never the page and selection under it, which stay out of reach until Back to page shows them again. What it offers
 * (its properties, variants, slots and parts) and where the site uses it; trying a variant and inserting it happen in
 * the preview's own bar.
 */
export function ComponentPreviewOverview({ state }: { state: ProjectState }) {
  const shown = useStore((s) => s.componentPreview);
  const subject = shown ? previewSubject(state, shown.id) : null;
  const back = (
    <button className="btn btn-sm" onClick={closeComponentPreview}>
      <ArrowLeft aria-hidden="true" /> Back to page
    </button>
  );
  const key = `component-preview:${shown?.id ?? ''}`;
  if (!subject)
    return (
      <div className="panel-body insp" key={key}>
        <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
          Nothing to inspect in a component preview.
        </p>
      </div>
    );
  const { def, installed } = subject;
  const properties = Object.values(def.properties ?? {}).map((p) => p.label);
  const axes = axesOf(def);
  const slots = Object.values(def.slots ?? {}).map((s) => s.label);
  const parts = Object.entries(def.parts ?? {})
    .filter(([id]) => id !== 'root')
    .map(([, p]) => p.label);
  const usage = installed ? usageOf(state, def.id) : null;
  const where =
    usage?.status === 'used'
      ? `${usage.short}: ${usage.places.join(', ')}`
      : usage?.status === 'needed'
        ? 'Not placed, but needed by code'
        : usage
          ? 'Not used anywhere yet'
          : 'Not on this site yet';
  return (
    <div className="panel-body insp insp-component-preview" key={key}>
      <Header title={def.name} kind="Theme component" tone="definition" icon={<Component />} actions={back} />
      {/* F6 lands on the line, the rest being read-only (lib/pane-cycle). */}
      <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
        A preview, read-only. Back to page to edit what is selected there.
      </p>
      {def.description && <p className="insp-note muted">{def.description}</p>}
      <Section title="Used on" level={LEVEL}>
        <p className="insp-note">{where}</p>
      </Section>
      {properties.length > 0 && (
        <Section title="Properties" level={LEVEL}>
          <ReadOnlyList label={`Properties of ${def.name}`} items={properties} />
        </Section>
      )}
      {axes.length > 0 && (
        <Section title="Variants" level={LEVEL}>
          <ul className="insp-preview-list" aria-label={`Variants of ${def.name}`}>
            {axes.map(([id, a]) => (
              <li key={id}>
                <strong>{a.label}</strong>:{' '}
                {Object.values(a.options)
                  .map((o) => o.label)
                  .join(', ')}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {slots.length > 0 && (
        <Section title="Slots" level={LEVEL}>
          <ReadOnlyList label={`Slots of ${def.name}`} items={slots} />
        </Section>
      )}
      {parts.length > 0 && (
        <Section title="Parts" level={LEVEL}>
          <ReadOnlyList label={`Parts of ${def.name}`} items={parts} />
        </Section>
      )}
    </div>
  );
}

function ReadOnlyList({ label, items }: { label: string; items: string[] }) {
  return (
    <ul className="insp-preview-list" aria-label={label}>
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
