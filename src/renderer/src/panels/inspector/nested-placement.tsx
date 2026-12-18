import { axesOf, selectedVariants } from '@shared/variants';
import { Fragment } from 'react';
import type { ProjectState, ComponentDefinition, InstanceNode, OwnerRef } from '@shared/types';
import { isStateRef, isBinding } from '@shared/types';
import { placementHiddenProps } from '@engine/unused-props';
import { hasConditionalDefaults, placementRuleFields } from '@shared/prop-rules';
import { logoUndescribed } from '@shared/header-logo';
import { sectionHiddenAxesInDesign } from '@shared/section-position';
import { listsEntries, entryQuery } from '@shared/entry-feed';
import { formServiceSetup, TURNSTILE_PROP, siteKeyTooLong } from '@shared/form-contract';
import { itemLinkPairs } from '@engine/tree';
import { itemActionHiddenFields } from '@engine/item-actions';
import { templateKindOf } from '@engine/storefront-templates';
import { subjectWords, refTo, fieldLabel } from '../../lib/edit-label';
import { useStore, applyOps, applyWith } from '../../store';
import { Field, FieldHome } from '../../components/ui';
import { countsLinks } from '@shared/link-count';
import { groupFields, FieldGroups, FEED_QUERY_PICKS, FeedQueryField, type FeedQueryPick, CountsLinks, PropField } from '../PropEditors';
import { propWords } from '../prop-editors/shared';
import { asCodeTakes } from '../../lib/richtext';
import { forwardedBinding } from '../../lib/design-content';
import { pickImagesField } from '../../lib/gallery-picks';
import { TableExposeControl } from '../ContractControls';
import { formServiceHostWarning } from '@pipeline/website-forms';
import { motionLast } from '../../lib/component-contract';
import { contentEntries, LEVEL, PropDefaultState, redirectHint, Section } from './chrome';
import { useFieldRefusals, useFieldReveal } from './reveal';
import { applyListOp, applyTableEdit, nodeAlive, propAlive, readProp, rowAlive } from './edits';
import { ForwardedDefault } from './definition-parts';

/**
 * A component placed in the design: its design choices (a tone, a layout), the same in every placement. A theme's
 * section made into a component keeps the choices it was placed with, and changes them here (#2148).
 */
export function NestedDesign({
  state,
  def,
  node,
  placedDef
}: {
  state: ProjectState;
  def: ComponentDefinition;
  node: InstanceNode;
  placedDef: ComponentDefinition;
}) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // The project as these choices were read from it: a change made only to it, so a choice that has since come to follow
  // a property or the component's UI state (a Redo, another window's edit) is never replaced unseen.
  const revision = useStore((s) => s.snapshot?.revision);
  const owner: OwnerRef = { kind: 'component', id: def.id };
  // Not an axis that changes nothing as the placement stands (a Section's Content position, #4067), as on a page, but
  // read with what the design's placements and looks can give it.
  const hiddenAxes = sectionHiddenAxesInDesign(def, placedDef, node);
  const axes = axesOf(placedDef).filter(([id, a]) => Object.keys(a.options).length > 1 && !hiddenAxes.includes(id));
  if (!axes.length) return null;
  const chosen = selectedVariants(placedDef, node.variants);
  const followed = (v: unknown) =>
    isStateRef(v) ? 'Follows the component’s UI state' : isBinding(v) && '$item' in v ? 'Set by each list item' : 'Set by a property';
  return (
    <Section title="Design" id="design" level={LEVEL} scope="Same in every placement">
      {axes.map(([axisId, axis]) => (
        <Field key={axisId} label={axis.label}>
          {typeof chosen[axisId] !== 'string' ? (
            // Chosen by a property of this component, which each placement picks, by a list item, or by its UI state (a
            // monthly or yearly toggle): a fixed choice here would replace it.
            <select className="select" value="" disabled>
              <option value="">{followed(chosen[axisId])}</option>
            </select>
          ) : (
            <select
              className="select"
              value={String(chosen[axisId])}
              disabled={readOnly}
              onChange={(e) =>
                void applyOps(
                  [{ type: 'instance.setVariant', owner, nodeId: node.id, axis: axisId, variant: e.target.value }],
                  `Change ${axis.label.toLowerCase()} of ${subjectWords(state, refTo(owner, node.id))}`,
                  undefined,
                  revision
                )
              }
            >
              {Object.entries(axis.options).map(([id, v]) => (
                <option key={id} value={id}>
                  {v.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      ))}
    </Section>
  );
}

/** A component placed in the design: the inputs the design gives it, the same in every placement. */
export function NestedInputs({
  state,
  def,
  node,
  placedDef
}: {
  state: ProjectState;
  def: ComponentDefinition;
  node: InstanceNode;
  placedDef: ComponentDefinition;
}) {
  const owner: OwnerRef = { kind: 'component', id: def.id };
  // A Project health finding about a form in the design (Go to form) opens its setting here, as on a page.
  const reveal = useFieldReveal({ owner, instancePath: [], nodeId: node.id });
  // A refused edit that would empty a required value is said at its field, not in a toast.
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  // A form in the design set to Netlify Forms, on a site published elsewhere: said under its menu, as on a page (#2989).
  const host = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.provider);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const hostWarning = formServiceHostWarning({ def: placedDef, props: node.props }, host, state.site);
  // Why a visitor without JavaScript stays on Web3Forms' page after sending, as on a page (#3684).
  const redirectNote = formServiceSetup(placedDef, node.props, state.site)?.redirect;
  // The settings that change nothing as the others stand are left out here too, as on a page (#2176).
  const hidden = placementHiddenProps(state, placedDef, node.props, node.variants, node.listSources);
  // The default each field shows while it has no value of its own, and what the rules require now (#4531).
  const ruled = placementRuleFields(placedDef, node);
  // A motion setting comes after the words and pictures it animates, in a Motion group, as on a page.
  const fields = groupFields(
    contentEntries(
      placedDef.properties,
      motionLast(
        placedDef.properties,
        Object.keys(placedDef.properties).filter((key) => !hidden.includes(key))
      )
    )
  );
  // In a storefront template, a product or collection left empty is each page's own (#3533).
  const template = templateKindOf(state, def.id);
  if (!fields.length) return null;
  // An input the design passes one of its own properties to is filled in on each placement (a table exposed, #3455).
  const forwards = Object.keys(placedDef.properties).some((key) => !hidden.includes(key) && forwardedBinding(node.props[key]));
  return (
    <Section title="Content" id="content" level={LEVEL} scope={forwards ? undefined : 'Same in every placement'}>
      <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
        <FieldGroups
          groups={fields}
          render={({ key, schema, label }) => {
            const raw = node.props[key];
            const forwarded = forwardedBinding(raw);
            if (forwarded) return <ForwardedDefault key={key} state={state} def={def} binding={forwarded} input={key} />;
            if (isBinding(raw))
              return (
                <p key={key} className="muted insp-note">
                  {label ?? schema.label}: each item of the list has its own.
                </p>
              );
            // A post feed's collection, category and tag are chosen by name here too (see FeedQueryField).
            if (listsEntries(placedDef) && schema.type === 'string' && (FEED_QUERY_PICKS as readonly string[]).includes(key))
              return (
                <FieldHome key={key} part={`prop:${key}`} alive={propAlive(owner, node.id, key)}>
                  <FeedQueryField
                    prop={key as FeedQueryPick}
                    label={label ?? schema.label}
                    value={raw ?? schema.default}
                    query={entryQuery(placedDef.properties, node.props as Record<string, unknown>)}
                    state={state}
                    onChange={(v) =>
                      void claim(key, {}, () =>
                        applyWith(
                          undefined,
                          [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: v }],
                          fieldLabel(state, schema.label, refTo(owner, node.id)),
                          `${def.id}:${node.id}:${key}`
                        )
                      )
                    }
                  />
                </FieldHome>
              );
            const input = (
              <CountsLinks.Provider value={countsLinks(placedDef)}>
                <PropField
                  key={key}
                  name={key}
                  {...propWords(placedDef, key, (p) => node.props[p] ?? ruled.fallback(p))}
                  schema={asCodeTakes(state, placedDef, key, ruled.schema(key, schema))}
                  label={label}
                  tooLong={key === TURNSTILE_PROP ? (text) => siteKeyTooLong(placedDef, key, text) : undefined}
                  hint={
                    hostWarning && key === 'provider' ? (
                      <span className="field-warning">{hostWarning}</span>
                    ) : redirectNote && key === 'redirect' ? (
                      redirectHint(schema.description, redirectNote)
                    ) : undefined
                  }
                  value={raw ?? ruled.fallback(key)}
                  undescribed={logoUndescribed(placedDef, node.props, key)}
                  onChange={(v, edit) =>
                    void claim(key, {}, () =>
                      applyWith(
                        edit,
                        [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: v }],
                        fieldLabel(state, schema.label, refTo(owner, node.id)),
                        `${def.id}:${node.id}:${key}`
                      )
                    )
                  }
                  onField={(field, v, edit) =>
                    void claim(key, { field }, () =>
                      applyWith(
                        edit,
                        [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, field, value: v }],
                        fieldLabel(state, schema.label, refTo(owner, node.id)),
                        `${def.id}:${node.id}:${key}:${field}`
                      )
                    )
                  }
                  onList={(op) =>
                    claim(key, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () =>
                      applyListOp(
                        owner,
                        node.id,
                        key,
                        op,
                        fieldLabel(state, schema.label, refTo(owner, node.id)),
                        op.kind === 'field' ? `${def.id}:${node.id}:${key}:${op.itemId}:${op.field}` : undefined,
                        true
                      )
                    )
                  }
                  refused={refused(key)}
                  read={() => readProp(owner, node.id, key)}
                  alive={propAlive(owner, node.id, key)}
                  itemAlive={(itemId, field) => rowAlive(owner, node.id, key, itemId, field)}
                  onTable={(edit) =>
                    claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, refTo(owner, node.id))))
                  }
                  // A computed list here shows what this placement in the design lists, and its empty state can change it.
                  place={
                    schema.type === 'list' && schema.feed ? { ref: { owner, instancePath: [], nodeId: node.id }, list: key } : undefined
                  }
                  setProps={
                    schema.type === 'list' && schema.feed
                      ? (patch, words) =>
                          void applyOps(
                            Object.entries(patch).map(([prop, value]) => ({
                              type: 'instance.setProp' as const,
                              owner,
                              nodeId: node.id,
                              prop,
                              value
                            })),
                            words
                          )
                      : undefined
                  }
                  state={state}
                  linkPairs={schema.type === 'list' ? itemLinkPairs(placedDef, key) : undefined}
                  hiddenFields={schema.type === 'list' ? itemActionHiddenFields(placedDef, key) : undefined}
                  openItem={reveal?.prop === key && reveal.itemId ? { seq: reveal.seq, itemId: reveal.itemId } : undefined}
                  everywhere
                  template={template}
                  pickImages={pickImagesField(placedDef, key, schema)}
                />
              </CountsLinks.Provider>
            );
            // A setting whose default follows the placement's choices (#4531) says which it shows, and can go back to it.
            if (hasConditionalDefaults(schema) && !isBinding(raw)) {
              const own = Object.hasOwn(node.props, key);
              const resetOp = { type: 'instance.resetProp' as const, owner, nodeId: node.id, prop: key };
              return (
                <PropDefaultState
                  key={key}
                  own={own}
                  from={ruled.from(key)}
                  varies={ruled.varies(key)}
                  label={label ?? schema.label}
                  reset={
                    own && !readOnly
                      ? () =>
                          void applyOps(
                            [resetOp],
                            `Reset ${(label ?? schema.label).toLowerCase()} of ${subjectWords(state, refTo(owner, node.id))} to the default`
                          )
                      : undefined
                  }
                >
                  {input}
                </PropDefaultState>
              );
            }
            // A table the placement holds itself can become one each placement of the design fills in (#3455).
            if (schema.type !== 'table') return input;
            return (
              <Fragment key={key}>
                {input}
                <TableExposeControl def={def} node={node} prop={key} />
              </Fragment>
            );
          }}
        />
      </FieldHome>
    </Section>
  );
}
