import { placementRuleFields, ruleHiddenProps } from '@shared/prop-rules';
import { selectedVariantStyles, designLayers, designStyles } from '@shared/variants';
import { useState, useEffect, useId } from 'react';
import { Component, List } from 'lucide-react';
import type { ProjectState, ElementRef, ComponentDefinition, ListItem } from '@shared/types';
import { isBinding, parseStyleScopeKey, styleScopeKey } from '@shared/types';
import { usePanelHidden } from '../../lib/hideable';
import { ownStatesOf, partStyleControls } from '@shared/styles';
import { enclosingRepeatProp, itemLinkPairs, codeTakesOverrides, codeImportantProps, isHeaderMenuList } from '@engine/tree';
import { unusedProps } from '@engine/unused-props';
import { itemActionHidden, itemActionHiddenFields } from '@engine/item-actions';
import { templateKindOf } from '@engine/storefront-templates';
import { listEditLabel } from '../../lib/list-editor';
import { subjectWords, refTo, fieldLabel, styleLabel, forLabel } from '../../lib/edit-label';
import { useStore, applyOps, setState, applyWith, type PendingEdit, getState, commitOps } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { FieldHome, Segmented } from '../../components/ui';
import { repeatedPartList, itemStylesOf, liveItemStyles } from '@shared/item-styles';
import { ITEM_REACH_EVENT, itemReachKey, reachByItem, showReach } from '../../lib/item-reach';
import { gridAreasAround, gridAround, isGridChild, isOrderedChild } from '../../lib/grid-child';
import { countsLinks } from '@shared/link-count';
import { useRevealedItem, CountsLinks, PropField, ScalarField, ContactMismatch } from '../PropEditors';
import { pairedWords, propWords } from '../prop-editors/shared';
import { asCodeTakes } from '../../lib/richtext';
import { StyleControls } from '../StyleControls';
import { useStyleCopyItems } from '../StylePaste';
import { resolveRef, refLabel, placedFeedRows } from '@shared/model';
import { partInInteractionGroup } from '@shared/interaction-groups';
import { followChange } from '../../lib/actions';
import { unlinkedAt, hideButtonOp, unlinkedNote } from '../../lib/unlinked';
import { teaserFieldNote } from '../../lib/page-teasers';
import { forwardedBinding } from '../../lib/design-content';
import { pickImagesField } from '../../lib/gallery-picks';
import { EntrySourceNote } from '../CollectionListControls';
import { connectedListItems } from '@generator/collection-loops';
import { entryAt, feedAt, listSourceCollection } from '../../lib/entry-source';
import { FeedEntriesSection } from './feed-entries';
import { CodeImportantNote, elementKind, Header, LEVEL, Problem, Problems, Section, siteNameHint, type Tokens } from './chrome';
import { SelectionActions, useDeletePartItems } from './selection-actions';
import {
  changes,
  countStyles,
  focusImage,
  inGroupAt,
  parentOf,
  placementNoun,
  presetsAt,
  pointStyle,
  previewStyle,
  renderedCode,
  resetWords,
  savedWithPreview,
  sharedPartStyles,
  shownDesign,
  shownImage,
  shownLayers,
  savedInLane,
  styleAt,
  styleKey,
  styleResets,
  useDevUrl
} from './styling';
import { focusName, openList, revealContentField, selectAndFocus, useFieldRefusals } from './reveal';
import { designLayerInfo, EverywhereScope, ForwardedDefault } from './definition-parts';
import { OwnerScope, PartsButton } from './scopes';
import { SectionLayoutNote } from './layout-note';
import { applyListOp, applyTableEdit, nodeAlive, propAlive, readProp, rowAlive } from './edits';

export function PartInspector({
  state,
  selection,
  tokens,
  everywhere
}: {
  state: ProjectState;
  selection: ElementRef;
  tokens: Tokens;
  everywhere?: ComponentDefinition;
}) {
  const templateMode = useStore((s) => s.templateMode);
  const scope = useStore((s) => s.styleScope);
  const styleItems = useStyleCopyItems(selection);
  const deleteItems = useDeletePartItems(selection);
  const devUrl = useDevUrl();
  const r = resolveRef(state, selection);
  const def = r.def!;
  const inst = r.instance!;
  // What the placement's property rules decide (#4531): a field one hides is left out here as in its Content.
  const ruled = placementRuleFields(def, inst);
  const ruleHidden = new Set(ruleHiddenProps(def, inst.props, inst.variants));
  const node = r.node!;
  const nested = selection.instancePath.length > 1;
  const owner = selection.owner;
  const partId = selection.partId;
  const part = partId ? def.parts[partId] : undefined;
  const parent = parentOf(selection);
  const noun = placementNoun(state, selection);
  const itemId = selection.itemPath?.[selection.itemPath.length - 1];
  const title = part?.label ?? refLabel(state, selection);

  // Content bound to this part
  const bindings: Array<{ prop?: string; item?: string; kind: string }> = [];
  const pushB = (v: unknown, kind: string) => {
    if (!isBinding(v) || '$entry' in v) return;
    const b = '$prop' in v ? { prop: v.$prop, kind } : { item: v.$item, kind };
    if (b.prop !== undefined && ruleHidden.has(b.prop)) return;
    const seen = bindings.find((x) => x.prop === b.prop && x.item === b.item);
    if (!seen) bindings.push(b);
    // One object can hold a button's label and its link: it is flagged where the link is.
    else if (kind === 'link') seen.kind = 'link';
  };
  if (node.kind === 'text') (pushB(node.text, 'text'), pushB(node.link, 'link'));
  // A heading's level, when its placement chooses it, sits beside its words: it changes the outline, never the look.
  // A level shared by every item is left to the section when the words are each item's own, so neither says "this one only" wrongly.
  if (node.kind === 'text' && !(isBinding(node.text) && '$item' in node.text && isBinding(node.tag) && '$prop' in node.tag))
    pushB(node.tag, 'tag');
  if (node.kind === 'image') pushB(node.image, 'image');
  if (node.kind === 'link') (pushB(node.label, 'label'), pushB(node.link, 'link'), pushB(node.icon, 'icon'));
  if (node.kind === 'element') pushB(node.link, 'link');
  if (node.kind === 'icon') pushB(node.icon, 'icon');
  // A component placed in the design (in one of its lists, say) shows what its values are bound to: the selected
  // item's own fields, or the section's properties. Not one it is given and nothing in it shows (#6508).
  if (node.kind === 'instance') {
    const unused = unusedProps(state, state.components[node.definitionId]);
    for (const [k, v] of Object.entries(node.props)) if (!unused.includes(k)) pushB(v, 'value');
  }
  const contentList = Object.entries(def.properties).find(
    ([, p]) => p.type === 'list' && bindings.some((b) => b.item && b.item in (p as { fields: object }).fields)
  )?.[0];
  // A structural part (a card itself) has no content binding, but it still repeats once per list item:
  // find the list from the repeat that encloses it, so its Style scope says "All 3 cards" too.
  const repeatList = enclosingRepeatProp(def, node.id);
  // The repeat that encloses the part names its list exactly; a field-name match is only a fallback.
  const listProp = (repeatList && def.properties[repeatList]?.type === 'list' ? repeatList : undefined) ?? contentList;
  const listSchema = listProp
    ? (def.properties[listProp] as Extract<ComponentDefinition['properties'][string], { type: 'list' }>)
    : undefined;
  // A computed list's items are the pages it shows where it is placed (each row's ID is its page's).
  // In a collection's layout, the rows of the entry the canvas shows it on.
  const sample =
    templateMode && parent.owner.kind === 'template' && !parent.instancePath.length
      ? { entryId: templateMode.entryId, nodeId: parent.nodeId }
      : undefined;
  const feedRows = listSchema?.feed
    ? placedFeedRows(
        state,
        listSchema,
        parent?.owner,
        def.properties,
        inst.props as Record<string, unknown>,
        sample,
        parent && !parent.instancePath.length ? parent.nodeId : undefined
      )
    : undefined;
  // A list the outer design fills in from one of its own properties is not this placement's to list here.
  const ownList = listProp ? (inst.props[listProp] ?? listSchema?.default) : undefined;
  // A list connected to a collection shows its entries (#3018): each card is one entry, changed in Content's writer, so
  // none has fields, a style or a place in the list of its own here.
  const connectedRows =
    !nested && !feedRows && listProp && Object.hasOwn(inst.listSources ?? {}, listProp)
      ? (connectedListItems(
          state,
          def,
          inst,
          listProp,
          owner.kind === 'template' || owner.kind === 'archive'
            ? { entry: { collectionId: owner.id, entryId: owner.kind === 'template' ? (templateMode?.entryId ?? '') : '' } }
            : {}
        ) ?? [])
      : undefined;
  const listItems = feedRows ?? connectedRows ?? (Array.isArray(ownList) ? (ownList as Array<Record<string, unknown>>) : []);
  // The entry the selected card or row shows, when it shows one.
  const fromEntry = !everywhere ? entryAt(state, selection, templateMode && !templateMode.archive ? templateMode.entryId : null) : null;
  // And for a post feed, the entries it lists, or the one the selected card is.
  const fromFeed = !everywhere && feedRows && !fromEntry ? feedAt(state, selection, sample?.entryId ?? null) : null;
  const itemLabel = listSchema?.itemLabel.toLowerCase() ?? 'item';
  const listLabel = listSchema?.label.toLowerCase() ?? 'items';
  const itemIndex = itemId ? listItems.findIndex((x) => x.id === itemId) : -1;
  const partName = (part?.label ?? 'part').toLowerCase();
  const n = listItems.length;
  const instOwner = owner;
  const instNodeId = selection.instancePath[0];
  // Edits join the same field's last edit. In a component's design the same node IDs can recur in another design
  // copied from it, so the key names the design too, as its row in Layers does.
  const keyAt = everywhere ? `${everywhere.id}:${instNodeId}` : instNodeId;
  // A refused edit that would empty a required value is said at its field, not in a toast.
  const { claim, refused } = useFieldRefusals(`${instOwner.kind}:${instOwner.id}:${instNodeId}`);
  // A part shown once per item of the list (a card) can also be styled for the selected item alone.
  const itemList = !nested && partId && owner.kind !== 'component' ? repeatedPartList(def, partId) : undefined;
  const canStyleItem = !!itemList && itemList === listProp && !!itemId && itemIndex >= 0 && !connectedRows;
  // The selected item has left the list (removed, or an undo took it back): neither its own style nor the shared
  // one is what the author picked, so nothing is offered until they select again. An entry's card is never one.
  const itemGone = !!itemList && itemList === listProp && !!itemId && itemIndex < 0 && !connectedRows;
  const ownItemStyles = canStyleItem ? itemStylesOf(def, inst, partId!, itemId!) : undefined;
  // Another part of the same card keeps the choice made there: "This card" stays this card.
  const reachKey = canStyleItem ? itemReachKey(owner, selection.instancePath[0], itemId!) : '';
  const [reach, setReachState] = useState<'all' | 'item'>(
    () => (reachKey && reachByItem.get(reachKey)) || (ownItemStyles ? 'item' : 'all')
  );
  const setReach = (r: 'all' | 'item') => {
    if (reachKey) reachByItem.set(reachKey, r);
    setReachState(r);
  };
  // A jump to this card's own styles (Site styles' list) asks for this card alone while this Inspector shows it.
  useEffect(() => {
    if (!reachKey) return;
    const take = (e: Event) => (e as CustomEvent<{ key: string }>).detail?.key === reachKey && setReachState('item');
    window.addEventListener(ITEM_REACH_EVENT, take);
    return () => window.removeEventListener(ITEM_REACH_EVENT, take);
  }, [reachKey]);
  // The canvas's spacing handles write where this says, while the Inspector shows it: hidden, it says nothing, and the
  // handles follow the card's remembered reach, as they do with nothing open here (lib/hideable).
  const hidden = usePanelHidden();
  useEffect(() => (reachKey && !hidden ? showReach(reachKey, reach) : undefined), [reachKey, reach, hidden]);
  const oneItem = canStyleItem && reach === 'item';
  const itemName = (it: Record<string, unknown> | undefined, i: number) => {
    const t = listSchema?.titleField ? it?.[listSchema.titleField] : undefined;
    return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${listSchema?.itemLabel ?? 'Item'} ${i + 1}`;
  };
  const thisItem = itemIndex >= 0 ? itemName(listItems[itemIndex], itemIndex) : '';
  // Items of this placement that keep styles of their own, listed under the shared style so they can be found again.
  const styledItems =
    itemList && itemList === listProp && partId && !connectedRows
      ? Object.keys(liveItemStyles(def, inst, partId)?.items ?? {})
          .map((id) => ({ id, index: listItems.findIndex((x) => x.id === id) }))
          .filter((x) => x.index >= 0)
      : [];
  // Style reach, worded the same in the header and on the Style heading.
  const styleReach = oneItem ? `this ${partName} only` : n === 1 ? `the 1 ${partName}` : `all ${n} ${partName}s`;
  const kind = elementKind(node);
  const parentName = inst.name ?? def.name;
  // Which item of the list this part is in, or that it is in every one: said once, beside the section it belongs to.
  const itemPos =
    !listSchema || nested
      ? ''
      : itemIndex >= 0
        ? `${itemLabel} ${itemIndex + 1} of ${n}`
        : itemId
          ? ''
          : n === 1
            ? `the one ${itemLabel}`
            : `every ${itemLabel}`;
  const parentLink = (
    <>
      Part of{' '}
      <Tooltip state={`Select the whole ${noun}`} shortcut="stepOut">
        <button className="link-btn" onClick={() => selectAndFocus(parent)}>
          {parentName}
        </button>
      </Tooltip>
      {itemPos ? (
        <>
          , <span className="insp-kind-pos">{itemPos}</span>
        </>
      ) : null}
    </>
  );
  // The section's other parts, one click away; this one checked. A part repeated over the same list as this one stays
  // on the same item, so moving from one card's title to its icon never widens the edit to every card.
  const siblings = !nested && !everywhere && def.kind === 'managed' ? Object.keys(def.parts).filter((p) => p !== 'root') : [];
  const selectSibling = (p: string) => {
    if (p === partId) return focusName();
    const sameItem = !!selection.itemPath?.length && !!repeatList && enclosingRepeatProp(def, def.parts[p].nodeId) === repeatList;
    selectAndFocus({
      owner,
      instancePath: selection.instancePath,
      nodeId: def.parts[p].nodeId,
      partId: p,
      ...(sameItem ? { itemPath: selection.itemPath } : {})
    });
  };
  const reachId = useId();
  // A repeated link whose visible text and destination are two fields of the selected item (a contact method).
  const textField = node.kind === 'link' && isBinding(node.label) && '$item' in node.label ? node.label.$item : undefined;
  const linkField = node.kind === 'link' && isBinding(node.link) && '$item' in node.link ? node.link.$item : undefined;
  // A list a rule hides keeps its items, their repair and the way to it out of reach here, as Content does (#4531).
  const listHidden = !!listProp && ruleHidden.has(listProp);
  const linkPair =
    !nested && listProp && !listHidden && textField && linkField
      ? itemLinkPairs(def, listProp).find((p) => p.text === textField && p.link === linkField)
      : undefined;
  const pairedItem = linkPair && itemId ? listItems.find((x) => x.id === itemId) : undefined;
  // A clicked button with no link (the one rendered for this item): flag its link field and offer to hide it, then
  // select the section, since the button is gone.
  const at = (selection.itemPath ?? []).join(',');
  const unlinked =
    node.kind === 'link' && !nested
      ? unlinkedAt(state, instOwner, instNodeId).find((b) => b.defNodeId === node.id && (b.itemPath ?? []).join(',') === at)
      : undefined;
  const hideAction = unlinked?.hide
    ? {
        label: 'Hide button',
        run: async () => {
          // The section is selected once the button is hidden, unless the author has picked something else meanwhile.
          const watch = followChange(getState().snapshot?.workspaceKey ?? '');
          const hidden = await applyOps(
            [hideButtonOp(instOwner, instNodeId, unlinked.hide!)],
            `Hide ${unlinked.label ? `“${unlinked.label}” ` : ''}button in ${subjectWords(state, refTo(instOwner, instNodeId))}`
          ).finally(watch.stop);
          if (hidden && watch.still()) selectAndFocus(parent);
        }
      }
    : undefined;
  const flagged = (kind: string) => (kind === 'link' && unlinked?.link ? { error: unlinkedNote(unlinked), action: hideAction } : {});
  // The field that sets the flagged button's link, for the problem row's way to it.
  const linkBinding = bindings.find((b) => b.kind === 'link');
  const linkSlot = linkBinding?.prop ?? linkBinding?.item;
  // Content reach comes from the binding: an item field is per item, a section property is shared by every item.
  const perItem = bindings.some((b) => b.item);
  // A placed component can read both an item's fields and the section's properties: no one reach covers them all.
  const mixedReach = !!listSchema && !nested && perItem && bindings.some((b) => b.prop);
  // The item this part belongs to stays revealed on the page while it is selected: picking an answer inside a question
  // the inspector opened must not close that question under the pointer.
  const reveal = useRevealedItem(
    !nested && listProp && !feedRows && !connectedRows && itemIndex >= 0 ? { ref: parent, list: listProp } : undefined,
    itemIndex >= 0 ? (listItems[itemIndex] as ListItem) : undefined,
    true
  );
  // The part's own states besides hover that can hold on it (#4047): a static heading's are never offered.
  const partOwnStates = ownStatesOf(node);
  // The part's design rules as stored, weakest first: what its Style section's provenance traces (#4605).
  const partLayers = part ? shownLayers(def, part.nodeId, designLayers(def, part.nodeId, inst.variants)) : [];
  // A cropped image part chooses its focal point on its own picture (the selected item's, for a repeated one),
  // over the rules the exported site puts under this placement's: the selected variants, then the design.
  const partImage =
    part && node.kind === 'image'
      ? focusImage(
          state,
          devUrl,
          shownImage(state, selection, node.image),
          [selectedVariantStyles(def, inst.variants, part.nodeId), [def.tree?.nodes[part.nodeId]?.styles]],
          listSchema && !itemId ? `Select one ${itemLabel} on the page to see its picture here.` : 'This picture can’t be shown here.'
        )
      : undefined;
  // One item's picture: the style every item shares is the strongest rule under the item's own.
  const itemImage =
    part && node.kind === 'image' && oneItem
      ? focusImage(
          state,
          devUrl,
          shownImage(state, selection, node.image),
          [[inst.overrides?.[partId!]], selectedVariantStyles(def, inst.variants, part.nodeId), [def.tree?.nodes[part.nodeId]?.styles]],
          'This picture can’t be shown here.'
        )
      : undefined;
  // Rows the shared style uses show for one item too, so the item can change what every item was given.
  // Resting values only: a hover, focus or pressed value has no control of its own here.
  const sharedRows = (controls: string[] | undefined) =>
    controls && [
      ...new Set([
        ...controls,
        ...Object.entries(inst.overrides?.[partId!] ?? {}).flatMap(([k, sc]) =>
          parseStyleScopeKey(k)?.state === undefined ? Object.keys(sc ?? {}) : []
        )
      ])
    ];

  return (
    <>
      <Header
        title={title}
        kind={parentLink}
        tone={everywhere ? 'definition' : owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : 'local'}
        icon={kind.icon}
        actions={
          // Editing everywhere, the band's Done editing is the way out; the heading names the part, not a second exit.
          !everywhere && (
            <SelectionActions
              title={title}
              selection={selection}
              items={[
                { label: `Select ${parentName}`, icon: <Component />, shortcut: 'Esc', onSelect: () => selectAndFocus(parent) },
                ...(styleItems.length ? [{ separator: true }, ...styleItems] : []),
                ...deleteItems
              ]}
            />
          )
        }
      >
        {everywhere ? (
          // A part of a placed component takes its styles on the design as a whole, whatever option Style styles.
          <EverywhereScope state={state} def={everywhere} lookable={false} />
        ) : (
          <OwnerScope
            owner={owner}
            state={state}
            aside={
              siblings.length > 1 && (
                <span className="insp-mini-row">
                  <PartsButton
                    title={parentName}
                    parts={siblings.map((p) => ({ label: def.parts[p].label, current: p === partId, select: () => selectSibling(p) }))}
                  />
                </span>
              )
            }
          />
        )}
      </Header>
      {/* A part of the placement itself, not of a component inside it or of a design edited everywhere. */}
      {!everywhere && !nested && partId && <SectionLayoutNote parent={parent} def={def} node={inst} partId={partId} />}
      <Problems>
        {unlinked?.link && linkSlot && (
          <Problem onGo={() => revealContentField('part-content', linkSlot)} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link yet.
          </Problem>
        )}
        {unlinked && !unlinked.link && !everywhere && (
          <Problem
            onGo={def.kind === 'managed' ? () => setState({ modal: { kind: 'edit-definition', ref: parent } }) : undefined}
            go="Edit everywhere…"
          >
            <strong>Visitors won’t see this button.</strong> Its link is set in the {noun}’s design: edit it everywhere and select the
            button to give it one.
          </Problem>
        )}
      </Problems>
      {fromEntry && (
        <Section title="Entry" id="part-entry" level={LEVEL}>
          <EntrySourceNote state={state} selection={selection} />
        </Section>
      )}
      {fromFeed && <FeedEntriesSection state={state} selection={selection} styled />}
      {nested ? (
        <Section title="Content" id="part-content" level={LEVEL}>
          <p className="muted insp-note">
            This belongs to a component inside {def.name}. Change it with Edit everywhere on that component, or make {def.name} unique.
          </p>
        </Section>
      ) : ((fromEntry && connectedRows) || fromFeed) && !bindings.some((b) => b.prop) ? null : bindings.length ? (
        // When some of this part's words are the card's own and some every card shares, each field says which instead.
        <Section
          title="Content"
          id="part-content"
          level={LEVEL}
          scope={
            mixedReach
              ? undefined
              : listSchema
                ? perItem
                  ? itemId
                    ? `This ${itemLabel} only`
                    : `Each ${itemLabel}`
                  : `Every ${itemLabel}`
                : everywhere
                  ? 'Same in every placement'
                  : undefined
          }
        >
          {/* The placement this part belongs to: the same place its whole-section fields have. */}
          <FieldHome root={`${instOwner.kind}:${instOwner.id}:${instNodeId}`} alive={nodeAlive(instOwner, instNodeId)}>
            {bindings.map((b, i) => {
              if (b.prop) {
                const schema = def.properties[b.prop];
                if (!schema) return null;
                // Filled in from a property of the design this component sits in: that property's default.
                const forwarded = everywhere ? forwardedBinding(inst.props[b.prop]) : null;
                if (forwarded) return <ForwardedDefault key={i} state={state} def={everywhere!} binding={forwarded} input={b.prop} />;
                // Filled in from each item of a list the design repeats it over.
                if (isBinding(inst.props[b.prop]))
                  return (
                    <p key={i} className="muted insp-note">
                      {schema.label}: each item of the list it repeats over has its own.
                    </p>
                  );
                return (
                  <div key={i} data-field={b.prop}>
                    <CountsLinks.Provider value={countsLinks(def)}>
                      <PropField
                        name={b.prop}
                        schema={asCodeTakes(state, def, b.prop, ruled.schema(b.prop, schema))}
                        value={inst.props[b.prop] ?? ruled.fallback(b.prop)}
                        {...propWords(def, b.prop, (p) => inst.props[p] ?? ruled.fallback(p))}
                        state={state}
                        hint={
                          mixedReach
                            ? `Same in every ${itemLabel}.`
                            : everywhere
                              ? undefined
                              : siteNameHint(
                                  state,
                                  inst,
                                  b.prop,
                                  () =>
                                    void applyOps(
                                      [
                                        {
                                          type: 'instance.setProp',
                                          owner: instOwner,
                                          nodeId: instNodeId,
                                          prop: b.prop!,
                                          value: state.site.name
                                        }
                                      ],
                                      `Use the site name in ${subjectWords(state, refTo(instOwner, instNodeId))}`
                                    )
                                )
                        }
                        everywhere={!!everywhere}
                        template={
                          everywhere && instOwner.kind === 'component' && instOwner.id === everywhere.id
                            ? templateKindOf(state, everywhere.id)
                            : null
                        }
                        onChange={(v, edit) =>
                          void claim(b.prop!, {}, () =>
                            applyWith(
                              edit,
                              [{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: b.prop!, value: v }],
                              fieldLabel(state, schema.label, refTo(instOwner, instNodeId)),
                              `${keyAt}:${b.prop}`
                            )
                          )
                        }
                        onField={(field, v, edit) =>
                          void claim(b.prop!, { field }, () =>
                            applyWith(
                              edit,
                              [{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: b.prop!, field, value: v }],
                              fieldLabel(state, schema.label, refTo(instOwner, instNodeId)),
                              `${keyAt}:${b.prop}:${field}`
                            )
                          )
                        }
                        onList={(op) =>
                          claim(b.prop!, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () =>
                            applyListOp(
                              instOwner,
                              instNodeId,
                              b.prop!,
                              op,
                              fieldLabel(state, schema.label, refTo(instOwner, instNodeId)),
                              undefined,
                              !!everywhere
                            )
                          )
                        }
                        refused={refused(b.prop!)}
                        read={() => readProp(instOwner, instNodeId, b.prop!)}
                        submenus={isHeaderMenuList(state, instOwner, instNodeId, b.prop)}
                        alive={propAlive(instOwner, instNodeId, b.prop!)}
                        itemAlive={(itemId, field) => rowAlive(instOwner, instNodeId, b.prop!, itemId, field)}
                        onTable={(edit) =>
                          claim(b.prop!, {}, () =>
                            applyTableEdit(
                              instOwner,
                              instNodeId,
                              b.prop!,
                              edit,
                              fieldLabel(state, schema.label, refTo(instOwner, instNodeId))
                            )
                          )
                        }
                        linkPairs={schema.type === 'list' ? itemLinkPairs(def, b.prop!) : undefined}
                        hiddenFields={schema.type === 'list' ? itemActionHiddenFields(def, b.prop!) : undefined}
                        {...flagged(b.kind)}
                        place={schema.type === 'list' ? { ref: parent, list: b.prop! } : undefined}
                        pickImages={pickImagesField(def, b.prop, schema)}
                      />
                    </CountsLinks.Provider>
                  </div>
                );
              }
              // A computed row's fields come from its page, and an entry's card's from its entry: said once, below.
              if (feedRows || connectedRows) return null;
              if (listProp && listSchema && itemId) {
                if (listHidden) return null;
                const field = listSchema.fields[b.item!];
                const item = listItems.find((x) => x.id === itemId);
                if (!field || !item) return null;
                // A link the item's click action doesn't follow changes nothing; its action, beside it, brings it back (#4093).
                if (itemActionHidden(def, listProp, item as ListItem).includes(b.item!)) return null;
                const edit = (v: unknown, pending?: PendingEdit) =>
                  void claim(listProp, { itemId, field: b.item! }, () =>
                    applyWith(
                      pending,
                      [
                        { type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: listProp, itemId, field: b.item!, value: v }
                      ],
                      listEditLabel(
                        getState().snapshot?.state ?? state,
                        instOwner,
                        instNodeId,
                        listProp,
                        { kind: 'field', itemId, field: b.item! },
                        `Edit ${field.label}`,
                        !!everywhere
                      ),
                      `${keyAt}:${listProp}:${itemId}:${b.item}`
                    )
                  );
                // A page list's card says where an empty field's text comes from.
                const teaser = teaserFieldNote(state, listSchema, item, b.item!);
                // An item without its own value for the field shows the field's default, on the site and here.
                const value = Object.hasOwn(item, b.item!) ? item[b.item!] : field.default;
                return (
                  <div key={`${itemId}:${b.item}`} data-field={b.item} {...reveal.handlers}>
                    {/* The same place as this row's field in the section's own list, so text kept there is found here too. */}
                    <FieldHome
                      part={`prop:${listProp}|item:${itemId}:${b.item}`}
                      alive={rowAlive(instOwner, instNodeId, listProp, itemId, b.item!)}
                    >
                      <CountsLinks.Provider value={countsLinks(def)}>
                        <ScalarField
                          schema={asCodeTakes(state, def, listProp, field, b.item!)}
                          value={value}
                          state={state}
                          onChange={edit}
                          linkWords={pairedWords(itemLinkPairs(def, listProp), listSchema.fields, item, b.item!)}
                          hint={teaser?.hint ?? (mixedReach ? `This ${itemLabel} only.` : undefined)}
                          placeholder={teaser?.placeholder}
                          onLive={field.type === 'string' ? reveal.typed(b.item!) : undefined}
                          onRevert={field.type === 'string' ? reveal.reverted(b.item!) : undefined}
                          {...flagged(b.kind)}
                          {...(refused(listProp)({ itemId, field: b.item! })
                            ? { error: refused(listProp)({ itemId, field: b.item! }) }
                            : {})}
                        />
                      </CountsLinks.Provider>
                    </FieldHome>
                  </div>
                );
              }
              return null;
            })}
          </FieldHome>
          {linkPair && pairedItem && itemId && (
            <ContactMismatch
              text={pairedItem[linkPair.text]}
              link={pairedItem[linkPair.link]}
              onRepair={(link, label, revision) =>
                void applyListOp(
                  instOwner,
                  instNodeId,
                  listProp!,
                  { kind: 'repair', itemId, field: linkPair.link, value: link, label, revision },
                  label
                )
              }
            />
          )}
          {feedRows && perItem && !fromFeed && (
            <p className="muted insp-note">The {listLabel} come from a collection’s entries, and are changed there, in Content.</p>
          )}
          {connectedRows && perItem && !fromEntry && (
            <p className="muted insp-note">
              Each {itemLabel} shows one entry of {listSourceCollection(state, owner, inst, listProp!)?.settings.name ?? 'a collection'},
              and is changed in that entry. Click one on the page to see which.
            </p>
          )}
          {listSchema && !listHidden && !feedRows && !connectedRows && perItem && !itemId && (
            <p className="muted insp-note">
              Each {itemLabel} has its own text.{' '}
              {everywhere
                ? Array.isArray(ownList)
                  ? 'Open the list to edit them.'
                  : `Each placement of ${everywhere.name} fills them in.`
                : 'Click one on the page to change it, or open the list to edit them all.'}
            </p>
          )}
          {listSchema && !listHidden && !feedRows && !connectedRows && Array.isArray(ownList) && (
            <button
              className="btn btn-sm insp-inline-btn"
              onClick={() => openList(parent, listProp!, itemId ?? (listItems[0]?.id as string | undefined), !!itemId)}
            >
              <List /> {itemId ? `Show in ${listLabel} list` : `Open ${listLabel} list`}
            </button>
          )}
        </Section>
      ) : node.kind === 'element' ? null : (
        // A structural part (a container) has nothing to write in, so it opens on Style. Fixed words or pictures say where they are set.
        <Section title="Content" id="part-content" level={LEVEL}>
          <p className="muted insp-note">
            {everywhere
              ? `This is fixed in the ${def.name} design. To change it, click Done editing, then edit ${def.name} everywhere.`
              : `This is fixed in the ${noun}’s design. To change it, select ${parentName} and choose Edit everywhere, or Make unique for just this placement.`}
          </p>
        </Section>
      )}
      {part && !nested && def.kind === 'managed' && (
        <Section
          title="Style"
          id="part-style"
          level={LEVEL}
          // Said here even with the choice below, so a closed Style still says which cards it changes.
          scope={
            [
              listSchema ? styleReach.charAt(0).toUpperCase() + styleReach.slice(1) : '',
              countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId!])
                ? changes(countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId!]))
                : ''
            ]
              .filter(Boolean)
              .join(', ') || undefined
          }
        >
          {canStyleItem && (
            <div className="field">
              {/* Named "Apply to: style which plan cards", so the choice says what it is for when heard on its own. */}
              <div className="field-label" id={reachId}>
                Apply to<span className="sr-only">: style which {partName}s</span>
              </div>
              <Segmented
                radio
                full
                labelledBy={reachId}
                value={reach}
                onChange={setReach}
                options={[
                  // Named by their visible text: a title would replace it as the accessible name.
                  { value: 'all', label: n === 1 ? `The ${partName}` : `All ${n} ${partName}s` },
                  { value: 'item', label: `This ${partName}` }
                ]}
                describedBy={oneItem ? `${reachId}-note` : undefined}
              />
              {oneItem && (
                <div className="field-hint" id={`${reachId}-note`}>
                  Only {thisItem} changes. Anything it doesn’t set follows the style all {listLabel} share.
                </div>
              )}
            </div>
          )}
          {(() => {
            // A part that is a code component placed in the design: styles beat its selectors, not its important values.
            const code = renderedCode(state, node);
            return code && codeTakesOverrides(code) ? <CodeImportantNote name={code.name} props={codeImportantProps(code)} /> : null;
          })()}
          {itemGone ? (
            <p className="muted insp-note">
              This {itemLabel} is no longer in the list. Select another {itemLabel}, or{' '}
              <button className="link-btn" onClick={() => selectAndFocus(parent)}>
                select {parentName}
              </button>
              .
            </p>
          ) : oneItem ? (
            <>
              <StyleControls
                spacingHints
                key={`item:${itemId}`}
                ownStates={partOwnStates}
                measured
                styles={ownItemStyles}
                inherited={sharedPartStyles(def, part.nodeId, inst, partId!)}
                wideColumns
                // Rows the shared style uses show here too, so the item can change what every item was given.
                allowed={sharedRows(partStyleControls(def, partId!))}
                gridChild={isGridChild(state, selection, scope)}
                gridAreas={gridAreasAround(state, selection, scope)}
                gridParent={gridAround(state, selection)}
                orderedChild={isOrderedChild(state, selection, scope)}
                grouped={partInInteractionGroup(def, partId!, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={itemImage}
                resetLabel="Reset to shared style"
                target={thisItem}
                layers={[...designLayers(def, part.nodeId, inst.variants), { styles: inst.overrides?.[partId!], strength: 3 }]}
                layerInfo={[
                  ...designLayerInfo(def, part.nodeId, designLayers(def, part.nodeId, inst.variants)),
                  { name: 'Shared style for every item' }
                ]}
                hoverPresets={nested ? undefined : presetsAt(state, instOwner, inst, ownItemStyles, partId, itemId, thisItem)}
                onSet={savedInLane(
                  JSON.stringify(['item', keyAt, partId, itemId]),
                  scope,
                  (property, value, expectedRevision, inState, opts) =>
                    commitOps(
                      [
                        {
                          type: 'node.setStyle',
                          owner: instOwner,
                          nodeId: instNodeId,
                          partId,
                          itemId,
                          ...styleAt(scope, inState),
                          property,
                          value
                        }
                      ],
                      styleLabel(state, property, refTo(instOwner, instNodeId), thisItem, value, inState),
                      styleKey(property, JSON.stringify([keyAt, partId, itemId, styleScopeKey(scope, inState), property]), value, opts),
                      expectedRevision
                    )
                )}
                onSetMany={(changes, doing) =>
                  commitOps(
                    changes.map((change) => ({
                      type: 'node.setStyle' as const,
                      owner: instOwner,
                      nodeId: instNodeId,
                      partId,
                      itemId,
                      scope,
                      ...change
                    })),
                    forLabel(state, doing, refTo(instOwner, instNodeId), thisItem)
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner: instOwner, nodeId: instNodeId, partId, itemId }, sc, states),
                    states?.length
                      ? forLabel(state, resetWords('', states), refTo(instOwner, instNodeId), thisItem)
                      : `Reset ${thisItem} to shared style in ${subjectWords(state, refTo(instOwner, instNodeId))}`
                  )
                }
              />
            </>
          ) : (
            <>
              {styledItems.length > 0 && (
                <p className="muted insp-note">
                  {styledItems.length === 1 ? 'Styled on its own: ' : 'Styled on their own: '}
                  {styledItems.map((x, i) => (
                    <span key={x.id}>
                      {i > 0 ? ', ' : ''}
                      <Tooltip state="Show its own style, to change or reset it">
                        <button
                          className="link-btn"
                          // The selected card's own style is one choice away; any other card is selected.
                          onClick={() => {
                            if (x.id !== itemId || !canStyleItem) return selectAndFocus({ ...selection, itemPath: [x.id] });
                            // This link goes with the switch: focus moves to the choice it made.
                            setReach('item');
                            requestAnimationFrame(() =>
                              document
                                .querySelector<HTMLElement>(
                                  `#dock-panel-inspect [aria-labelledby="${CSS.escape(reachId)}"] button[aria-pressed="true"]`
                                )
                                ?.focus()
                            );
                          }}
                        >
                          {itemName(listItems[x.index], x.index)}
                        </button>
                      </Tooltip>
                    </span>
                  ))}
                  . Their own changes win over the shared style.
                </p>
              )}
              <StyleControls
                spacingHints
                key="all"
                ownStates={partOwnStates}
                measured
                styles={inst.overrides?.[partId!]}
                inherited={shownDesign(def, part.nodeId, designStyles(def, part.nodeId, inst.variants))}
                layers={partLayers}
                layerInfo={designLayerInfo(def, part.nodeId, partLayers)}
                wideColumns
                allowed={partStyleControls(def, partId!)}
                // The style every item shares: no one item's own styles decide the box around it.
                gridChild={isGridChild(state, { ...selection, itemPath: undefined }, scope)}
                gridAreas={gridAreasAround(state, { ...selection, itemPath: undefined }, scope)}
                gridParent={gridAround(state, { ...selection, itemPath: undefined })}
                orderedChild={isOrderedChild(state, { ...selection, itemPath: undefined }, scope)}
                grouped={partInInteractionGroup(def, partId!, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={partImage}
                hoverPresets={
                  nested ? undefined : presetsAt(state, instOwner, inst, inst.overrides?.[partId!], partId, undefined, part.label)
                }
                onSet={savedWithPreview(
                  { owner: instOwner, nodeId: instNodeId, partId },
                  scope,
                  (property, value, expectedRevision, inState, opts) =>
                    commitOps(
                      [
                        { type: 'node.setStyle', owner: instOwner, nodeId: instNodeId, partId, ...styleAt(scope, inState), property, value }
                      ],
                      styleLabel(state, property, refTo(instOwner, instNodeId), part.label, value, inState),
                      styleKey(property, `${keyAt}:${partId}:${styleScopeKey(scope, inState)}:${property}`, value, opts),
                      expectedRevision
                    )
                )}
                onSetMany={(changes, doing) =>
                  commitOps(
                    changes.map((change) => ({
                      type: 'node.setStyle' as const,
                      owner: instOwner,
                      nodeId: instNodeId,
                      partId,
                      scope,
                      ...change
                    })),
                    forLabel(state, doing, refTo(instOwner, instNodeId), part.label)
                  )
                }
                onPreview={previewStyle({ owner: instOwner, nodeId: instNodeId, partId }, scope)}
                onPoint={pointStyle({ owner: instOwner, nodeId: instNodeId, partId }, scope)}
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner: instOwner, nodeId: instNodeId, partId }, sc, states),
                    forLabel(state, resetWords('Reset overrides', states), refTo(instOwner, instNodeId), part.label)
                  )
                }
              />
            </>
          )}
        </Section>
      )}
    </>
  );
}
