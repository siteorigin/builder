import { useId, Fragment } from 'react';
import type {
  ProjectState,
  ComponentDefinition,
  GraphNode,
  ListProp,
  LinkValue,
  ImageValue,
  ElementNode,
  TextNode,
  ScalarPropSchema
} from '@shared/types';
import { isBinding } from '@shared/types';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { RichTextField } from '../../components/RichTextField';
import { refTo, fieldLabel, editLabel } from '../../lib/edit-label';
import { type PendingEdit, applyWith, applyOps, useStore } from '../../store';
import { layerLabel } from '@shared/layers';
import { Tooltip } from '../../components/Tooltip';
import { Field, DraftInput, FieldHome } from '../../components/ui';
import { TagField } from '../TagField';
import { LinkEditor, ImageEditor, IconPicker } from '../PropEditors';
import { type ContentField, designContent, type DesignContent, designContentOp } from '../../lib/design-content';
import { TagBindingControl, BindingControl } from '../ContractControls';
import {
  AddExpandableButton,
  AddInsideButton,
  AddSlideButton,
  carouselOffered,
  CarouselSwitch,
  DividerShapeFields,
  tagNeedsFixing,
  useAddInside
} from './element-controls';
import { elementKind, LEVEL, Section } from './chrome';
import { DefaultField } from './definition-parts';
import { nodeAlive } from './edits';
import { selectAndFocus } from './reveal';

const FIELD_NAME: Record<ContentField, string> = { text: 'text', label: 'button text', link: 'link', image: 'image', icon: 'icon' };

/** The content a node of the design holds: defaults each placement fills in, values fixed in the design, per-item notes. */
export function DesignContentSection({ state, def, node }: { state: ProjectState; def: ComponentDefinition; node: GraphNode }) {
  const iconId = useId();
  const fields = designContent(def, node);
  // A container's own tag waits under Advanced (#4942), unless it needs putting right; a default each placement
  // changes, or a property choosing it, stays here with the rest of what placements fill in.
  const tag = folded(node) ? null : designTag(def, node);
  const addInside = useAddInside({ kind: 'component', id: def.id }, node);
  const selection = useStore((s) => s.selection);
  // What a container of the design already holds, each a way to select it: the words to change are usually in there,
  // so they are one press away rather than behind the Layers panel.
  const tree = def.tree;
  const inside = node.kind === 'element' && tree ? node.children.flatMap((id) => (tree.nodes[id] ? [tree.nodes[id]] : [])) : [];
  // A tag each placement chooses, through whatever property: it can be made the design's own again.
  const tagBinding =
    (node.kind === 'element' || (node.kind === 'text' && !node.rich)) && isBinding(node.tag) && '$prop' in node.tag ? node.tag : null;
  if (
    !addInside &&
    !inside.length &&
    !fields.length &&
    !tag &&
    !tagBinding &&
    node.kind !== 'divider' &&
    !(node.kind === 'element' && node.tag === 'details') &&
    !carouselOffered(node)
  )
    return null;
  const kind = elementKind(node).name;
  // The design's top container is the whole component, named as such; another is named by its kind.
  const holder = tree?.rootIds[0] === node.id ? def.name : kind.toLowerCase();
  const set = (f: DesignContent, label: string) => (v: unknown, edit?: PendingEdit) =>
    void applyWith(edit, [designContentOp(def, node.id, f.field, v)], label, `${def.id}:${node.id}:${f.field}`);
  // The node in its design, for History: "Heading in the Pricing card design".
  const here = refTo({ kind: 'component', id: def.id }, node.id);
  // The design's own tag, or the default of the choice each placement makes: either way the node's tag edit.
  const setTag = (v: unknown, edit?: PendingEdit) =>
    void applyWith(
      edit,
      [{ type: 'node.setContent', owner: { kind: 'component', id: def.id }, nodeId: node.id, field: 'tag', value: v }],
      fieldLabel(state, 'tag', here, true),
      `${def.id}:${node.id}:tag`
    );
  const items = fields.filter((f): f is Extract<DesignContent, { source: 'item' }> => f.source === 'item');
  const list = items[0]?.list ? (def.properties[items[0].list] as ListProp | undefined) : undefined;
  const sources = new Set([...fields.map((f) => f.source), ...(tag ? [tag.source] : [])]);
  // A divider's shape is the design's own: the same in every placement.
  const scope =
    sources.size > 1 || (!sources.size && node.kind !== 'divider')
      ? undefined
      : sources.has('design') || (!sources.size && node.kind === 'divider')
        ? 'Same in every placement'
        : sources.has('default')
          ? 'Filled in on each placement'
          : `Each ${list?.itemLabel.toLowerCase() ?? 'item'}`;
  return (
    <Section title="Content" id="def-content" level={LEVEL} scope={scope}>
      {inside.length > 0 && (
        <div className="field">
          <div className="field-label">Inside {holder}</div>
          <div className="insp-part-links" role="group" aria-label={`Inside ${holder}`}>
            {inside.map((child) => {
              const { label, full } = layerLabel(state, tree!, child, def);
              return (
                <Tooltip key={child.id} state={`Select ${full}`}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      // Through the placement it was reached by, when it was, so the page keeps showing the same one.
                      selectAndFocus(
                        selection?.nodeId === node.id
                          ? { owner: selection.owner, instancePath: selection.instancePath, nodeId: child.id }
                          : { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: child.id }
                      )
                    }
                  >
                    {label}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      )}
      {addInside && <AddInsideButton />}
      {tag?.source === 'design' && (
        <TagField
          state={state}
          owner={{ kind: 'component', id: def.id }}
          node={tag.node}
          onChange={(v) => setTag(v)}
          hint={sources.size > 1 ? 'Same in every placement.' : undefined}
        />
      )}
      {tag?.source === 'default' && (
        <DefaultField state={state} def={def} prop={tag.prop} schema={tag.schema} label="Default tag" onChange={setTag} />
      )}
      {tagBinding && <TagBindingControl key={`${tagBinding.$prop}:${tagBinding.field ?? ''}`} def={def} node={node} binding={tagBinding} />}
      {carouselOffered(node) && <CarouselSwitch state={state} owner={{ kind: 'component', id: def.id }} node={node} />}
      {node.kind === 'element' && <AddSlideButton state={state} owner={{ kind: 'component', id: def.id }} node={node} />}
      {node.kind === 'element' && <AddExpandableButton state={state} owner={{ kind: 'component', id: def.id }} node={node} />}
      {node.kind === 'divider' && (
        <DividerShapeFields
          node={node}
          onChange={(field, v) =>
            void applyOps(
              [{ type: 'node.setContent', owner: { kind: 'component', id: def.id }, nodeId: node.id, field, value: v }],
              fieldLabel(state, field, here, true),
              `${def.id}:${node.id}:${field}`
            )
          }
        />
      )}
      {fields.map((f) => {
        if (f.source === 'item') return null;
        return (
          <Fragment key={f.field}>
            {editor(f)}
            {/* Keyed by where the field's content comes from, so a form opened for one never shows for the other. */}
            <BindingControl key={f.source === 'default' ? `default:${f.prop}` : f.source} def={def} node={node} content={f} />
          </Fragment>
        );
      })}
      {items.length > 0 && (
        <p className="muted insp-note">
          Each {list?.itemLabel.toLowerCase() ?? 'item'} has its own {listJoin(items.map((f) => FIELD_NAME[f.field]))}. Change{' '}
          {items.length === 1 ? 'it' : 'them'} in the {list?.label.toLowerCase() ?? 'items'} list of each placement.
        </p>
      )}
    </Section>
  );

  /** The editor of one field: its property's default, or the value fixed in the design. */
  function editor(f: Exclude<DesignContent, { source: 'item' }>) {
    if (f.source === 'default')
      return (
        <DefaultField
          key={f.field}
          state={state}
          def={def}
          prop={f.prop}
          part={f.part}
          schema={f.schema}
          label={f.field === 'label' ? `${kind} text` : undefined}
          content={f.field}
          onChange={set(f, `Edit ${f.schema.label} default in the ${def.name} design`)}
        />
      );
    const hint = sources.size > 1 ? 'Same in every placement.' : undefined;
    switch (f.field) {
      case 'text':
        return (
          <div key={f.field} data-field="text">
            {/* The node's place in its design: what is typed here is kept for a crash (#3838). */}
            <FieldHome root={`component:${def.id}:${node.id}`} alive={nodeAlive({ kind: 'component', id: def.id }, node.id)}>
              {node.kind === 'text' && node.rich ? (
                <Field label="Text" hint={hint} controlId={`${def.id}-${node.id}-text`}>
                  <RichTextField
                    id={`${def.id}-${node.id}-text`}
                    describedBy={hint ? `${def.id}-${node.id}-text-note` : undefined}
                    value={richTextToMarkdown(toRichText(f.value), state.pages)}
                    onCommit={(v, edit) =>
                      void applyWith(
                        edit,
                        [designContentOp(def, node.id, 'text', v)],
                        editLabel(state, 'Edit', here),
                        `${def.id}:${node.id}:text`
                      )
                    }
                    pages={state.pages}
                  />
                </Field>
              ) : (
                <Field label="Text" hint={hint}>
                  <DraftInput
                    prose
                    multiline
                    rows={2}
                    recover={`component:${def.id}:${node.id}|text`}
                    value={Array.isArray(f.value) ? richTextToMarkdown(toRichText(f.value), state.pages) : String(f.value ?? '')}
                    onCommit={(v) =>
                      void applyOps([designContentOp(def, node.id, 'text', v)], editLabel(state, 'Edit', here), `${def.id}:${node.id}:text`)
                    }
                  />
                </Field>
              )}
            </FieldHome>
          </div>
        );
      case 'label':
        return (
          <div key={f.field} data-field="label">
            <Field label={`${kind} text`} hint={hint}>
              <DraftInput
                prose
                wrap
                className="input input-wrap"
                recover={`component:${def.id}:${node.id}|label`}
                value={String(f.value ?? '')}
                onCommit={(v) =>
                  void applyOps([designContentOp(def, node.id, 'label', v)], editLabel(state, 'Edit', here), `${def.id}:${node.id}:label`)
                }
              />
            </Field>
          </div>
        );
      case 'link':
        // A button that copies or calls an endpoint goes nowhere: that is chosen under When clicked (#5392).
        if (node.kind === 'link' && node.clickAction)
          return (
            <p key={f.field} className="insp-note muted" data-field="link">
              It {node.clickAction.kind === 'copy' ? 'copies text' : 'calls an API endpoint'} when clicked, so it has no link. Choose Goes
              to its link under When clicked to give it one.
            </p>
          );
        // A destination fixed in the design: a button without one is left out of every placement.
        return (
          <div key={f.field} className="field" data-field="link" role="group" aria-labelledby={`${node.id}-def-dest`}>
            <label className="field-label" id={`${node.id}-def-dest`} htmlFor={`${node.id}-def-link-kind`}>
              Link
            </label>
            <LinkEditor
              value={f.value as LinkValue}
              onChange={set(f, fieldLabel(state, 'link', here, true))}
              state={state}
              label={kind}
              kindId={`${node.id}-def-link-kind`}
              words={node.kind === 'link' && typeof node.label === 'string' ? node.label : undefined}
              everywhere
            />
            {hint && <div className="field-hint">{hint}</div>}
          </div>
        );
      case 'image':
        return (
          <div key={f.field} className="field" data-field="image" role="group" aria-label="Image">
            <FieldHome root={`component:${def.id}:${node.id}:image`} alive={nodeAlive({ kind: 'component', id: def.id }, node.id)}>
              <ImageEditor value={f.value as ImageValue} onChange={set(f, editLabel(state, 'Edit', here))} state={state} />
            </FieldHome>
            {hint && <div className="field-hint">{hint}</div>}
          </div>
        );
      case 'icon':
        return (
          <div key={f.field} data-field="icon">
            <Field label="Icon" controlId={iconId} hint={hint}>
              <IconPicker id={iconId} value={String(f.value ?? '')} onChange={set(f, fieldLabel(state, 'icon', here, true))} />
            </Field>
          </div>
        );
    }
  }
}

/**
 * The tag of a container or plain text in a component's design, and who owns it: fixed in the design, or the default
 * of the choice it is bound to (each placement chooses its own). A tag each list item sets is changed with the list.
 */
/** Whether a node of the design has its tag under Advanced rather than in Content: a container's own, fixed tag that
 *  needs no putting right (#4942). */
export const folded = (node: GraphNode): node is ElementNode => node.kind === 'element' && !isBinding(node.tag) && !tagNeedsFixing(node);

/** A container's own tag in its design, under Advanced (see folded). */
export function DesignTagField({ state, def, node }: { state: ProjectState; def: ComponentDefinition; node: ElementNode }) {
  const here = refTo({ kind: 'component', id: def.id }, node.id);
  return (
    <TagField
      state={state}
      owner={{ kind: 'component', id: def.id }}
      node={node}
      onChange={(v) =>
        void applyOps(
          [{ type: 'node.setContent', owner: { kind: 'component', id: def.id }, nodeId: node.id, field: 'tag', value: v }],
          fieldLabel(state, 'tag', here, true),
          `${def.id}:${node.id}:tag`
        )
      }
    />
  );
}

function designTag(
  def: ComponentDefinition,
  node: GraphNode
): { source: 'design'; node: ElementNode | TextNode } | { source: 'default'; prop: string; schema: ScalarPropSchema } | null {
  if (node.kind !== 'element' && !(node.kind === 'text' && !node.rich)) return null;
  if (!isBinding(node.tag)) return { source: 'design', node };
  if (!('$prop' in node.tag)) return null;
  const schema = Object.hasOwn(def.properties, node.tag.$prop) ? def.properties[node.tag.$prop] : undefined;
  return schema?.type === 'enum' ? { source: 'default', prop: node.tag.$prop, schema } : null;
}

const listJoin = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
