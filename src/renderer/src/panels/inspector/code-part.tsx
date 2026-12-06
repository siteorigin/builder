import { useState, useEffect, useId } from 'react';
import { Code, Component } from 'lucide-react';
import type { ProjectState, ElementRef, ListProp, ListItem, PropSchema } from '@shared/types';
import { isBinding, isEntryBinding, styleScopeKey } from '@shared/types';
import { usePanelHidden } from '../../lib/hideable';
import { placementStyleControls } from '@shared/styles';
import { codePartImage, codePartImageProps, codePartLinkProps } from '@generator/checks';
import { TURNSTILE_PROP, siteKeyTooLong } from '@shared/form-contract';
import { codeTakesOverrides, codeImportantProps } from '@engine/tree';
import { refTo, subjectWords, fieldLabel, styleLabel, forLabel } from '../../lib/edit-label';
import { useStore, applyOps, applyWith, commitOps } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { FieldHome, Segmented } from '../../components/ui';
import { repeatedPartList, placementItems, itemStylesOf } from '@shared/item-styles';
import { itemReachKey, reachByItem, showReach } from '../../lib/item-reach';
import { codePartTextProps } from '../../../../shared/code-text';
import { countsLinks } from '@shared/link-count';
import { CountsLinks, PropField } from '../PropEditors';
import { asCodeTakes } from '../../lib/richtext';
import { StyleControls } from '../StyleControls';
import { useStyleCopyItems } from '../StylePaste';
import type { FocusImage } from '../FocusEditor';
import { resolveRef } from '@shared/model';
import { partInInteractionGroup } from '@shared/interaction-groups';
import { unlinkedAt, unlinkedField, hideAt, unlinkedNote, hideButtonOp } from '../../lib/unlinked';
import { EntrySourceNote } from '../CollectionListControls';
import { entryAt } from '../../lib/entry-source';
import { CodeImportantNote, Header, LEVEL, Section, type Tokens } from './chrome';
import { SelectionActions, useDeletePartItems } from './selection-actions';
import {
  changes,
  countStyles,
  focusImage,
  inGroupAt,
  placementNoun,
  presetsAt,
  resetWords,
  shownImage,
  styleAt,
  styleKey,
  styleResets,
  useDevUrl
} from './styling';
import { focusName, selectAndFocus } from './reveal';
import { OwnerScope, PartsButton } from './scopes';
import { nodeAlive, propAlive, readProp } from './edits';

/**
 * A part of a code placement that its author marked in the code (`data-so-part`): styled for this placement through
 * the part classes the code places, as the placement's own Part choice does.
 */
export function CodePartInspector({
  state,
  selection,
  tokens
}: {
  state: ProjectState;
  selection: ElementRef & { partId: string };
  tokens: Tokens;
}) {
  const scope = useStore((s) => s.styleScope);
  const styleItems = useStyleCopyItems(selection);
  const deleteItems = useDeletePartItems(selection);
  const r = resolveRef(state, selection);
  const def = r.def!;
  const inst = r.instance!;
  const owner = selection.owner;
  const partId = selection.partId;
  const part = def.parts[partId];
  const parent: ElementRef = { owner, instancePath: [], nodeId: inst.id };
  const parentName = inst.name ?? def.name;
  const noun = placementNoun(state, parent);
  const here = refTo(owner, inst.id);
  // Styles reach the part only through the classes the code places on it (so_o).
  const codeStyled = codeTakesOverrides(def);
  const allowed = placementStyleControls(def, partId, codeStyled);
  // A part its code shows once per item of a list (a card) can also be styled for the item it was picked in alone.
  // A list connected to a collection shows its entries, which are styled together (see codeItemMarks).
  const repeated = repeatedPartList(def, partId);
  const itemList = repeated && !Object.hasOwn(inst.listSources ?? {}, repeated) ? repeated : undefined;
  // The entry the selected card shows, for one of a list connected to a collection (#3018).
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  const fromEntry = repeated && !itemList ? entryAt(state, selection, sample) : null;
  const listSchema = itemList ? (def.properties[itemList] as ListProp) : undefined;
  const listItems = itemList ? placementItems(def, inst, itemList) : [];
  const itemId = itemList && selection.itemPath?.length === 1 ? selection.itemPath[0] : undefined;
  const itemIndex = itemId ? listItems.findIndex((x) => x.id === itemId) : -1;
  const canStyleItem = itemIndex >= 0;
  const ownItemStyles = canStyleItem ? itemStylesOf(def, inst, partId, itemId!) : undefined;
  // Another part of the same card keeps the choice made there: "This card" stays this card.
  const reachKey = canStyleItem ? itemReachKey(owner, inst.id, itemId!) : '';
  const [reach, setReachState] = useState<'all' | 'item'>(
    () => (reachKey && reachByItem.get(reachKey)) || (ownItemStyles ? 'item' : 'all')
  );
  const setReach = (next: 'all' | 'item') => {
    if (reachKey) reachByItem.set(reachKey, next);
    setReachState(next);
  };
  const hidden = usePanelHidden();
  useEffect(() => (reachKey && !hidden ? showReach(reachKey, reach) : undefined), [reachKey, reach, hidden]);
  const oneItem = canStyleItem && reach === 'item';
  const reachId = useId();
  const partName = part.label.toLowerCase();
  const n = listItems.length;
  const itemLabel = listSchema?.itemLabel.toLowerCase() ?? 'item';
  const itemName = (it: ListItem | undefined, i: number) => {
    const t = listSchema?.titleField ? it?.[listSchema.titleField] : undefined;
    return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${listSchema?.itemLabel ?? 'Item'} ${i + 1}`;
  };
  const thisItem = canStyleItem ? itemName(listItems[itemIndex], itemIndex) : '';
  // A picture the code crops chooses its focus on the picture itself (the selected item's, for a repeated one). The
  // code's own rules are no style record, so nothing lies under the placement's; the release's code always crops its
  // pictures to a shape of its own, which the canvas measures (see FocusImage.codeBox).
  // Only a release's code (or a Make unique copy of it, which keeps its pack) is known to crop its pictures that way.
  const devUrl = useDevUrl();
  const partImage = codePartImage(def, partId);
  const pictureOf = def.owner === 'theme' || def.provenance?.pack ? partImage : null;
  const codeImage = (below: FocusImage['below'], note?: string): FocusImage | undefined =>
    pictureOf
      ? {
          ...focusImage(
            state,
            devUrl,
            shownImage(state, selection, pictureOf),
            below,
            itemList && !itemId ? `Select one ${itemLabel} on the page to see its picture here.` : 'This picture can’t be shown here.'
          ),
          codeBox: true,
          ...(note ? { note } : {})
        }
      : undefined;
  // The picture shown for every item is the selected one's, as the canvas draws it: under its own styles, if any.
  const itemOwnNote = canStyleItem && countStyles(ownItemStyles) ? `${thisItem} has its own style, so its crop may differ.` : undefined;
  // Style reach, worded as a managed part's is.
  const styleReach = oneItem ? `this ${partName} only` : n === 1 ? `the 1 ${partName}` : `all ${n} ${partName}s`;
  const overrides = countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId]);
  // The properties the part shows, each set here as in the placement's Content and only where this placement keeps its
  // own value (not one an entry or a collection gives it): the text, so it can be typed back in when the code leaves
  // the part out while it is empty (#2145), and a picture's image or a button's link, which a click on the part reaches
  // first (#3761).
  const ownProp = (prop: string, types: readonly PropSchema['type'][]) => {
    const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
    const placed = Object.hasOwn(inst.props ?? {}, prop) ? inst.props[prop] : undefined;
    return schema && types.includes(schema.type) && !isBinding(placed) && !isEntryBinding(placed) ? [{ prop, schema }] : [];
  };
  const textProps = (def.source ? codePartTextProps(def.source, partId) : []).flatMap((prop) => ownProp(prop, ['string', 'richtext']));
  // A picture the part's one SoImage shows as the placement holds it: a whole property, passed as it is, so its
  // description is the one visitors get. One of a group's or a list item's fields, or a copy the code changes
  // (`{ ...photo, alt: '…' }`), is set in Content.
  const imageProps =
    partImage && '$prop' in partImage && partImage.field === undefined && codePartImageProps(def, partId).includes(partImage.$prop)
      ? ownProp(partImage.$prop, ['image'])
      : [];
  const linkProps = codePartLinkProps(def, partId).flatMap((prop) => ownProp(prop, ['link']));
  const contentProps = [...imageProps, ...textProps, ...linkProps];
  // A button whose link is set here and goes nowhere: said under its link, as in the placement's Content.
  const unlinked = linkProps.length ? unlinkedAt(state, owner, inst.id) : [];
  const unlinkedOf = (prop: string) => {
    const found = unlinkedField(unlinked, prop);
    if (!found) return {};
    const own = hideAt(found);
    return {
      error: unlinkedNote({ hide: own?.hide }),
      action: own
        ? {
            label: 'Hide button',
            run: () =>
              void applyOps(
                [hideButtonOp(owner, inst.id, own.hide!)],
                `Hide ${own.label ? `“${own.label}” ` : ''}button in ${subjectWords(state, here)}`
              )
          }
        : undefined
    };
  };
  const siblings = Object.keys(def.parts).filter((p) => p !== 'root');
  // A part repeated over the same list stays on the same item, so moving from one card's title to its price never
  // widens the edit to every card.
  const selectSibling = (p: string) => {
    if (p === partId) return focusName();
    const sameItem = !!itemId && repeatedPartList(def, p) === itemList;
    selectAndFocus({
      owner,
      instancePath: [inst.id],
      nodeId: def.parts[p].nodeId,
      partId: p,
      ...(sameItem ? { itemPath: [itemId!] } : {})
    });
  };
  return (
    <>
      <Header
        title={part.label}
        kind={
          <>
            Part of{' '}
            <Tooltip state={`Select the whole ${noun}`} shortcut="stepOut">
              <button className="link-btn" onClick={() => selectAndFocus(parent)}>
                {parentName}
              </button>
            </Tooltip>
            {listSchema && (canStyleItem || !itemId) ? (
              <>
                {' '}
                <span className="insp-kind-pos">
                  · {canStyleItem ? `${itemLabel} ${itemIndex + 1} of ${n}` : n === 1 ? `the one ${itemLabel}` : `every ${itemLabel}`}
                </span>
              </>
            ) : null}
          </>
        }
        tone={owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : 'local'}
        icon={<Code />}
        actions={
          <SelectionActions
            title={part.label}
            selection={selection}
            items={[
              { label: `Select ${parentName}`, icon: <Component />, shortcut: 'Esc', onSelect: () => selectAndFocus(parent) },
              ...(styleItems.length ? [{ separator: true }, ...styleItems] : []),
              ...deleteItems
            ]}
          />
        }
      >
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
      </Header>
      {fromEntry && (
        <Section title="Entry" id="part-entry" level={LEVEL}>
          <EntrySourceNote state={state} selection={selection} />
        </Section>
      )}
      {contentProps.length > 0 && (
        <Section
          {...(imageProps.length || linkProps.length ? { title: 'Content', id: 'part-content' } : { title: 'Text', id: 'part-text' })}
          level={LEVEL}
        >
          {/* The placement's own fields: text kept in one (a description too long to save) is found again in its Content. */}
          <FieldHome root={`${owner.kind}:${owner.id}:${inst.id}`} alive={nodeAlive(owner, inst.id)}>
            {contentProps.map(({ prop, schema }) => (
              <div key={prop} data-field={prop}>
                <CountsLinks.Provider value={countsLinks(def)}>
                  <PropField
                    name={prop}
                    schema={asCodeTakes(state, def, prop, schema)}
                    tooLong={prop === TURNSTILE_PROP ? (text) => siteKeyTooLong(def, prop, text) : undefined}
                    value={inst.props[prop] ?? schema.default}
                    state={state}
                    onChange={(v, edit) =>
                      void applyWith(
                        edit,
                        [{ type: 'instance.setProp', owner, nodeId: inst.id, prop, value: v }],
                        fieldLabel(state, schema.label, here),
                        `${inst.id}:${prop}`
                      )
                    }
                    onList={() => undefined}
                    onTable={() => Promise.resolve(false)}
                    read={() => readProp(owner, inst.id, prop)}
                    alive={propAlive(owner, inst.id, prop)}
                    typedAt={parent}
                    {...(schema.type === 'link' ? unlinkedOf(prop) : {})}
                  />
                </CountsLinks.Provider>
              </div>
            ))}
          </FieldHome>
        </Section>
      )}
      <Section
        title="Style"
        id="part-style"
        level={LEVEL}
        scope={
          [listSchema ? styleReach.charAt(0).toUpperCase() + styleReach.slice(1) : '', overrides ? changes(overrides) : '']
            .filter(Boolean)
            .join(' · ') || undefined
        }
      >
        {allowed !== null && canStyleItem && (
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
                { value: 'all', label: n === 1 ? `The ${partName}` : `All ${n} ${partName}s` },
                { value: 'item', label: `This ${partName}` }
              ]}
              describedBy={oneItem ? `${reachId}-note` : undefined}
            />
            {oneItem && (
              <div className="field-hint" id={`${reachId}-note`}>
                Only {thisItem} changes. Anything it doesn’t set follows the style all {listSchema!.label.toLowerCase()} share.
              </div>
            )}
          </div>
        )}
        {allowed === null ? (
          <p className="muted insp-note">
            {def.name}’s code doesn’t place the classes it is given, so styles set here can’t reach {part.label.toLowerCase()}. Add{' '}
            <code>{`class={so_o?.${/^[A-Za-z_$][\w$]*$/.test(partId) ? partId : `[${JSON.stringify(partId)}]`}}`}</code> to the element in
            its code.
          </p>
        ) : (
          <>
            <CodeImportantNote name={def.name} props={codeImportantProps(def)} />
            {oneItem ? (
              <StyleControls
                key={`item:${itemId}`}
                styles={ownItemStyles}
                // What every item shares shows through wherever the item sets nothing of its own.
                inherited={inst.overrides?.[partId]}
                wideColumns
                allowed={allowed}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                // One item's picture: the style every item shares is the strongest rule under the item's own.
                image={codeImage([[inst.overrides?.[partId]]])}
                hoverPresets={presetsAt(state, owner, inst, ownItemStyles, partId, itemId, thisItem)}
                resetLabel="Reset to shared style"
                target={thisItem}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, itemId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, here, thisItem, value, inState),
                    styleKey(property, JSON.stringify([inst.id, partId, itemId, styleScopeKey(scope, inState), property])),
                    expectedRevision
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner, nodeId: inst.id, partId, itemId }, sc, states),
                    states?.length
                      ? forLabel(state, resetWords('', states), here, thisItem)
                      : `Reset ${thisItem} to shared style in ${subjectWords(state, here)}`
                  )
                }
              />
            ) : (
              <StyleControls
                key="all"
                styles={inst.overrides?.[partId]}
                inherited={undefined}
                wideColumns
                allowed={allowed}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={codeImage([], itemOwnNote)}
                hoverPresets={presetsAt(state, owner, inst, inst.overrides?.[partId], partId, undefined, part.label)}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, here, part.label, value, inState),
                    styleKey(property, `${inst.id}:${partId}:${styleScopeKey(scope, inState)}:${property}`),
                    expectedRevision
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner, nodeId: inst.id, partId }, sc, states),
                    forLabel(state, resetWords('Reset overrides', states), here, part.label)
                  )
                }
                target={`the ${part.label.toLowerCase()}`}
              />
            )}
          </>
        )}
      </Section>
    </>
  );
}
