import { axesOf } from '@shared/variants';
import { useId, useMemo } from 'react';
import { Component, MousePointerClick, Sparkles, PanelBottom, PanelTop, FileText, LayoutTemplate, FileCode2 } from 'lucide-react';
import type { ProjectState, ComponentDefinition } from '@shared/types';
import { studioVariants, studioChoices } from '@shared/studio';
import { overviewPlaces, codeParents, componentLineage, showOverviewPlace } from '../../lib/component-overview';
import { useStore, toast, setState } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { Field } from '../../components/ui';
import { UiStateSection } from '../InteractionControls';
import { editWithAiOffered } from '../../lib/remote-session';
import { askAiAboutComponent, openComponentStudio, showStudioVariant } from '../../lib/actions';
import { DefaultTableField } from '../DefaultTableField';
import { PropertiesSection, SlotsSection, VariantsSection } from '../ContractControls';
import { Header, LEVEL, Section } from './chrome';
import { DoneButton, EverywhereScope, PlacementRoleSection, styleLook } from './definition-parts';
import { selectAndFocus } from './reveal';

/** Component editing with nothing selected: what is being edited, where it is used, and how to start. */
export function DefinitionOverview({ state, def, nested }: { state: ProjectState; def: ComponentDefinition; nested?: boolean }) {
  const studio = useStore((s) => !!s.definitionMode?.studio);
  // Previewing, a click in the studio's preview uses the component rather than choosing a part of it.
  const trying = useStore((s) => !!s.definitionMode?.studio && s.mode === 'preview');
  return (
    <>
      <Header title={def.name} kind="Component design" tone="definition" icon={<Component />} actions={<DoneButton />}>
        <EverywhereScope state={state} def={def} />
      </Header>
      <StudioOverview state={state} def={def} />
      <div className="insp-empty">
        <MousePointerClick aria-hidden="true" />
        {def.kind === 'code' ? (
          <CodeOverview state={state} def={def} />
        ) : (
          <p>
            {nested ? `That belongs to a component inside ${def.name}, so it can’t be changed here. ` : ''}
            {trying
              ? `Previewing: clicks use ${def.name} as a visitor would. Choose a part to change it:`
              : `Click a part of ${def.name} ${studio ? 'in the preview' : 'on the page'}, or choose one:`}
          </p>
        )}
        <div className="insp-part-list" role="group" aria-label={`Parts of ${def.name}`}>
          {def.tree?.rootIds[0] && (
            <button
              className="btn btn-sm"
              onClick={() => selectAndFocus({ owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: def.tree!.rootIds[0] })}
            >
              Whole {def.name}
            </button>
          )}
          {Object.entries(def.parts)
            .filter(([id]) => id !== 'root' && def.kind === 'managed')
            .map(([id, p]) => (
              <button
                key={id}
                className="btn btn-sm"
                onClick={() => selectAndFocus({ owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: p.nodeId, partId: id })}
              >
                {p.label}
              </button>
            ))}
        </div>
      </div>
      <PlacementRoleSection state={state} def={def} />
      {def.kind === 'managed' && def.tree && (
        <>
          <PropertiesSection def={def} level={LEVEL} />
          <SlotsSection def={def} level={LEVEL} />
          <VariantsSection def={def} level={LEVEL} onStyle={(target) => styleLook(def, target)} />
          <UiStateSection def={def} level={LEVEL} />
        </>
      )}
    </>
  );
}

/**
 * Component Studio with nothing inside the component selected (#3462): the component as a whole. Where it is used,
 * each placement a way to go there; its variants, each choice shown in the preview (never saved); where it came from,
 * when the project records it; and Edit with AI, about all of it.
 */
function StudioOverview({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const none = useStore((s) => s.selection === null);
  const styled = useStore((s) => s.variantStyle);
  const offered = useStore(editWithAiOffered);
  const places = useMemo(() => overviewPlaces(state, def), [state, def]);
  const coded = useMemo(() => codeParents(state, def), [state, def]);
  if (!view || !none) return null;
  const lineage = componentLineage(state, def);
  const axes = axesOf(def);
  const shown = studioVariants(def, view, styled);
  return (
    <div className="studio-overview" data-studio-overview>
      {offered && (
        <button type="button" className="btn btn-sm studio-overview-ai" data-studio-overview-ai onClick={() => askAiAboutComponent(def.id)}>
          <Sparkles aria-hidden="true" /> Edit {def.name} with AI…
        </button>
      )}
      <section className="studio-overview-group" aria-labelledby={`${uid}-used`}>
        <h3 id={`${uid}-used`} className="studio-overview-head">
          Where used
        </h3>
        {places.length || coded.length ? (
          <ul className="studio-overview-places" data-studio-overview-places>
            {places.map((p) => (
              <li key={`${p.owner.kind}:${p.owner.id}`}>
                <Tooltip label={p.unavailable ?? (p.count > 1 ? 'Go to the first placement here' : 'Go to this placement')}>
                  <button
                    type="button"
                    className="insp-mini"
                    data-place={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`}
                    aria-disabled={p.unavailable ? true : undefined}
                    onClick={() => (p.unavailable ? toast(p.unavailable, 'info') : void showOverviewPlace(def.id, p))}
                  >
                    {p.owner.kind === 'shell' ? (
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
                    )}
                    <span>{p.label}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
            {/* Code that places it has no node of its own for it: the way there is that component's studio. */}
            {coded.map((d) => (
              <li key={`code:${d.id}`}>
                <Tooltip label={`Open ${d.name} in Component Studio`}>
                  <button type="button" className="insp-mini" data-place={`code:${d.id}`} onClick={() => void openComponentStudio(d.id)}>
                    <FileCode2 aria-hidden="true" />
                    <span>In the code of {d.name}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        ) : (
          <p className="insp-note muted">Not placed anywhere yet.</p>
        )}
      </section>
      {axes.length > 0 && (
        <section className="studio-overview-group" aria-labelledby={`${uid}-variants`}>
          <h3 id={`${uid}-variants`} className="studio-overview-head">
            Variants <span className="faint">· preview only</span>
          </h3>
          {axes.map(([axis, a]) => (
            <Field key={axis} label={a.label || axis} controlId={`${uid}-axis-${axis}`}>
              <select
                id={`${uid}-axis-${axis}`}
                className="select"
                data-overview-axis={axis}
                value={shown[axis]}
                onChange={(e) => showStudioVariant(def.id, axis, e.target.value)}
              >
                {Object.entries(a.options).map(([id, o]) => (
                  <option key={id} value={id}>
                    {(o.label || id) + (id === a.default ? ' (default)' : '')}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </section>
      )}
      {lineage.length > 0 && (
        <section className="studio-overview-group" aria-labelledby={`${uid}-lineage`}>
          <h3 id={`${uid}-lineage`} className="studio-overview-head">
            Lineage
          </h3>
          <ul className="studio-overview-lineage" data-studio-overview-lineage>
            {lineage.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * What Component Studio offers a code component, in words that name only the choices the preview bar really has
 * (variants, property values, sample content), and in Developer mode the way into its code.
 */
function CodeOverview({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  const dev = useStore((s) => !!s.settings?.developerMode);
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const studio = !!view;
  const choices = view ? studioChoices(state, def, view) : [];
  const words = choices.length < 2 ? choices.join('') : `${choices.slice(0, -1).join(', ')} and ${choices[choices.length - 1]}`;
  return (
    <>
      <p>
        {def.name} is a code component: its layout and styles are in its code.{' '}
        {!studio
          ? ''
          : choices.length
            ? `Try ${words} above to see how it looks; nothing chosen there is saved.`
            : 'It has no variants, properties or sample content to try in the preview.'}
      </p>
      {dev && (
        <div className="insp-part-list">
          <button className="btn btn-sm" data-edit-code onClick={() => setState({ modal: { kind: 'source', definitionId: def.id } })}>
            <FileCode2 /> {def.owner === 'project' ? 'Edit code' : 'View source'}
          </button>
        </div>
      )}
      {/* A project code component's default tables, edited as a design's are (#3452): its other defaults are set in its code. */}
      {def.owner === 'project' &&
        Object.entries(def.properties)
          .filter(([, schema]) => schema.type === 'table')
          .map(([prop, schema]) => (
            <Section
              key={prop}
              title={`Default ${schema.label.toLowerCase()}`}
              id={`def-table-${prop}`}
              level={LEVEL}
              scope="Filled in on each placement"
            >
              <DefaultTableField state={state} def={def} prop={prop} />
            </Section>
          ))}
    </>
  );
}
