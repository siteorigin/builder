import { propBindingSchema } from '@shared/bindings';
import type { ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import type { ProjectState, ComponentDefinition, ScalarPropSchema } from '@shared/types';
import { instancesOf } from '@engine/tree';
import { templateKindOf } from '@engine/storefront-templates';
import { type InsertRole, inferredRole } from '@engine/insert-role';
import { applyOps, getState, setState, type PendingEdit, applyWith } from '../../store';
import { Field, openSection, FieldHome, NoDraftCopies } from '../../components/ui';
import { countsLinks } from '@shared/link-count';
import { CountsLinks, credentialProp, ScalarField } from '../PropEditors';
import { pairedWords, propWords } from '../prop-editors/shared';
import { unkeptProp } from '@shared/draft-copies';
import { asCodeTakes } from '../../lib/richtext';
import { definitionView } from '@shared/model';
import { type ContentField, reachText, defaultReach, propDefaultOp } from '../../lib/design-content';
import { DefaultTableField } from '../DefaultTableField';
import { styleVariant } from '../ContractControls';
import type { StyleLayer } from '@shared/styles';
import { openComponentStudio } from '../../lib/actions';
import type { ProvenanceLayerInfo, ProvenanceTarget } from '../StyleProvenance';
import { liveStyleTarget, type StyleTarget } from '../../lib/component-contract';
import { LEVEL, Scope, Section } from './chrome';
import { everyPlacement } from '../../lib/component-reach';

/** Where a component is used, in words: "Home and About", "Home, About and 3 more". */
export function placesText(state: ProjectState, def: ComponentDefinition): string {
  const places = [...new Set(instancesOf(state, def.id).map((u) => u.label))];
  if (!places.length) return 'nowhere yet';
  if (places.length === 1) return places[0];
  if (places.length <= 3) return `${places.slice(0, -1).join(', ')} and ${places[places.length - 1]}`;
  return `${places.slice(0, 2).join(', ')} and ${places.length - 2} more`;
}

// Short enough to stay whole inside Automatic's brackets at the default Inspector width; the field's hint says what each means.
const ROLE_WORDS: Record<InsertRole, string> = { section: 'Page section', element: 'Inside layouts' };

/**
 * Where Insert and + put a new placement of a project component (#661): one of a page's sections, or inside a column,
 * container or slot. Automatic leaves it to the editor, which tells from the design (inferredRole) and says which.
 */
export function PlacementRoleSection({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  if (def.owner !== 'project' || def.category === 'shell') return null;
  const automatic = inferredRole(state, def.id);
  const chosen = def.insertAs === 'section' || def.insertAs === 'element' ? def.insertAs : null;
  const choose = (value: string) => {
    const insertAs = value === 'section' || value === 'element' ? value : null;
    if (insertAs === chosen) return;
    void applyOps(
      [{ type: 'component.setInsertAs', definitionId: def.id, insertAs }],
      insertAs
        ? `Insert ${def.name} as ${insertAs === 'section' ? 'a page section' : 'a subcomponent'}`
        : `Let the editor choose where ${def.name} is inserted`
    );
  };
  return (
    <Section title="Placement" id="def-placement" level={LEVEL} scope={ROLE_WORDS[chosen ?? automatic]}>
      <Field
        label="Placement role"
        hint="Where Insert and + put it: among a page’s sections, or inside a column, container or slot. Placements already made stay where they are."
      >
        <select className="select" data-placement-role value={chosen ?? ''} onChange={(e) => choose(e.target.value)}>
          <option value="">Automatic ({ROLE_WORDS[automatic].toLowerCase()})</option>
          <option value="section">{ROLE_WORDS.section}</option>
          <option value="element">{ROLE_WORDS.element}</option>
        </select>
      </Field>
    </Section>
  );
}

/**
 * Style one look of a component (or its base design again). From the overview, the whole design is selected so its
 * Style section is there to open; Style then opens once, where focus goes.
 */
export function styleLook(def: ComponentDefinition, target: StyleTarget) {
  styleVariant(def, target);
  if (!target) return;
  const rootId = def.tree?.rootIds[0];
  const snap = getState().snapshot;
  const onNode = !!snap && definitionView(snap.state, def.id, getState().selection).kind === 'node';
  if (!onNode && rootId) setState({ selection: { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: rootId } });
  const chosen = getState().selection;
  setTimeout(() => {
    if (getState().selection === chosen) openSection('def-style', { scroll: true });
  });
}

/**
 * The provenance popover's names for the layers of a placement's design (#4605), weakest first as `designLayers` gives
 * them, and for a project's own component, how to open each in Component Studio: on that node, in that look, at the
 * size and state a row is for, with the property's control focused. A theme's design is read-only from here.
 */
export function designLayerInfo(def: ComponentDefinition, nodeId: string, layers: StyleLayer[]): ProvenanceLayerInfo[] {
  const theme = def.owner !== 'project';
  return layers.map((l) => {
    const axis = l.look ? def.variantAxes?.[l.look.axis] : undefined;
    const option = l.look ? (axis?.options[l.look.variant]?.label ?? l.look.variant) : undefined;
    const name = option ? `${theme ? 'Theme look' : 'Look'}: ${option}` : theme ? 'Theme default' : 'Component design';
    if (theme || def.kind !== 'managed') return { name };
    const look: StyleTarget = l.look ? { axis: l.look.axis, variant: l.look.variant } : null;
    return { name, open: (to: ProvenanceTarget) => styleDesignAt(def, nodeId, look, to) };
  });
}

/** Open a project component's design in Component Studio on one node and look, at a size and state, focusing a property. */
export function styleDesignAt(def: ComponentDefinition, nodeId: string, look: StyleTarget, to: ProvenanceTarget) {
  // The design as it is now: a node or look removed since the popover opened (an Undo, the AI) is not gone to.
  const now = getState().snapshot?.state.components;
  const live = now && Object.hasOwn(now, def.id) ? now[def.id] : undefined;
  if (!live?.tree?.nodes[nodeId] || (look && !liveStyleTarget(live, look))) return;
  if (!openComponentStudio(def.id)) return;
  styleVariant(live, look);
  // The size, state and focus after the selection: choosing another element starts again at All sizes, at rest.
  setState({ selection: { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId } });
  setState({
    styleScope: to.scope,
    styleState: to.state ?? null,
    styleStatePart: null,
    styleFocus: { prop: to.prop, at: Date.now() }
  });
  const chosen = getState().selection;
  setTimeout(() => {
    if (getState().selection === chosen) openSection('def-style', { scroll: false });
  });
}

/** Who a change made while editing a component everywhere reaches. */
export function EverywhereScope({ state, def, aside }: { state: ProjectState; def: ComponentDefinition; aside?: ReactNode }) {
  const uses = instancesOf(state, def.id).length;
  const template = templateKindOf(state, def.id);
  // Without properties, nothing is filled in on a placement: every one shows the design's own text.
  const fills = Object.keys(def.properties).length > 0;
  const kept = fills
    ? 'What each fills in, and changes made separately on a page, are kept.'
    : 'Changes made separately on a page are kept.';
  return (
    <Scope tone="definition" icon={<Pencil />} aside={aside}>
      <strong>Editing everywhere.</strong>{' '}
      {template
        ? `The storefront’s ${template} pages all show this design.`
        : uses === 0
          ? 'Not placed on any page yet. Changes apply wherever you add it.'
          : uses === 1
            ? `Used on ${placesText(state, def)} and wherever you add it later. ${kept}`
            : `${everyPlacement(uses, true)} on ${placesText(state, def)} use this design${fills ? '' : ' and its text'}. ${kept}`}
    </Scope>
  );
}

/** The words a link default shows, where they are a default of their own (propWords). */
function defaultWords(def: ComponentDefinition, prop: string, field?: string): string | undefined {
  const of = def.properties[prop];
  const found = propWords(def, prop, (p) => def.properties[p]?.default);
  return of?.type === 'object' && field !== undefined ? pairedWords(found.fieldLinks, of.fields, of.default, field) : found.linkWords;
}

/** A property default's field: its editor, then which placements show it. `content`: the node's field it fills in. */
export function DefaultField({
  state,
  def,
  prop,
  field,
  part = field,
  schema,
  onChange,
  label,
  content,
  secret
}: {
  state: ProjectState;
  def: ComponentDefinition;
  prop: string;
  /** The field of an object property it is. */ field?: string;
  /** The field of an object property it shows, for its place alone (a node bound to that field). */ part?: string;
  /** It fills in a credential (a nested form's access key). */ secret?: boolean;
  schema: ScalarPropSchema;
  onChange: (v: unknown, edit?: PendingEdit) => void;
  label?: string;
  content?: ContentField;
}) {
  const shown = (
    <div data-field={prop} data-content={content}>
      <FieldHome
        root={`default:${def.id}:${prop}${part === undefined ? '' : `:${part}`}`}
        alive={() => Object.hasOwn(getState().snapshot?.state.components[def.id]?.properties ?? {}, prop)}
      >
        <CountsLinks.Provider value={countsLinks(def)}>
          <ScalarField
            schema={asCodeTakes(state, def, prop, schema, field)}
            value={schema.default}
            state={state}
            label={label ?? schema.label}
            hint={`Each placement fills this in. ${reachText(defaultReach(state, def.id, prop))}`}
            onChange={onChange}
            everywhere
            linkWords={defaultWords(def, prop, field)}
          />
        </CountsLinks.Provider>
      </FieldHome>
    </div>
  );
  // A default that holds a credential (a form's access key passed on) is never kept outside its field (#3838).
  return secret || credentialProp(state.components, def.id, prop) || (part !== undefined && unkeptProp(part)) ? (
    <NoDraftCopies>{shown}</NoDraftCopies>
  ) : (
    shown
  );
}

/**
 * A nested component's input that the design fills in from one of its own properties: that property's default,
 * which every placement without its own value shows.
 */
export function ForwardedDefault({
  state,
  def,
  binding,
  input
}: {
  state: ProjectState;
  def: ComponentDefinition;
  binding: { $prop: string; field?: string };
  /** The nested component's input it fills in. */ input: string;
}) {
  const prop = binding.$prop;
  // One field of an object reads that field, with the object's default for it.
  const schema = propBindingSchema(def.properties, binding);
  if (!schema) return null;
  // A whole table passed on is the design's default table, edited here as it is under Properties.
  if (schema.type === 'table' && binding.field === undefined) return <DefaultTableField state={state} def={def} prop={prop} />;
  if (schema.type === 'list' || schema.type === 'table' || schema.type === 'object')
    return (
      <p className="muted insp-note">
        Each placement of {def.name} fills this in, as its {schema.label.toLowerCase()}.
      </p>
    );
  const field = binding.field;
  const change = (v: unknown, edit?: PendingEdit) =>
    void applyWith(
      edit,
      [propDefaultOp(def.id, prop, field === undefined ? v : { [field]: v })],
      `Edit ${schema.label} default in the ${def.name} design`,
      `${def.id}:default:${prop}${field === undefined ? '' : `:${field}`}`
    );
  return <DefaultField state={state} def={def} prop={prop} field={field} schema={schema} onChange={change} secret={unkeptProp(input)} />;
}
