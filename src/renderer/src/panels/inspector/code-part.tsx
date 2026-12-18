import { placementRuleFields, ruleHiddenProps } from '@shared/prop-rules';
import { Fragment, useState, useEffect, useId } from 'react';
import { Code, Component, List } from 'lucide-react';
import type { ProjectState, ElementRef, ListProp, ListItem, PropSchema } from '@shared/types';
import { isBinding, isEntryBinding, sameRef, styleScopeKey } from '@shared/types';
import { usePanelHidden } from '../../lib/hideable';
import { placementStyleControls, partStacksInCode } from '@shared/styles';
import { offeredVariables } from '@shared/part-variables';
import { photoVariants } from '@generator/photo-tone';
import { codePartImage, codePartImageProps, codePartItemFields, codePartLinkProps } from '@generator/checks';
import { TURNSTILE_PROP, siteKeyTooLong } from '@shared/form-contract';
import { codeTakesOverrides, codeImportantProps, itemLinkPairs } from '@engine/tree';
import { refTo, subjectWords, fieldLabel, styleLabel, forLabel } from '../../lib/edit-label';
import { useStore, applyOps, applyWith, commitOps, getState, type PendingEdit } from '../../store';
import { itemActionHidden } from '@engine/item-actions';
import { listEditLabel } from '../../lib/list-editor';
import { setsMeasured } from '../../lib/measured-default';
import { teaserFieldNote } from '../../lib/page-teasers';
import { Tooltip } from '../../components/Tooltip';
import { FieldHome, Segmented } from '../../components/ui';
import { repeatedPartList, placementItems, itemStylesOf } from '@shared/item-styles';
import { ITEM_REACH_EVENT, itemReachKey, reachByItem, showReach } from '../../lib/item-reach';
import { codePartTextProps, codePartsInside } from '../../../../shared/code-text';
import { countsLinks } from '@shared/link-count';
import { CountsLinks, PropField, ScalarField, useRevealedItem } from '../PropEditors';
import { pairedWords, propWords } from '../prop-editors/shared';
import { PictureFrameContext } from '../../components/PictureFit';
import { cascadedStyle, parseFocus } from '@shared/focus';
import { scopeForWidth } from '@shared/responsive-scopes';
import { asCodeTakes } from '../../lib/richtext';
import { StyleControls } from '../StyleControls';
import { useStyleCopyItems } from '../StylePaste';
import { detailPlaces } from '@engine/business-details';
import type { FocusImage } from '../FocusEditor';
import { resolveRef } from '@shared/model';
import { partInInteractionGroup } from '@shared/interaction-groups';
import { unlinkedAt, unlinkedField, unlabelledAt, unlabelledNote, hideAt, unlinkedNote, hideButtonOp } from '../../lib/unlinked';
import { EntrySourceNote } from '../CollectionListControls';
import { entryAt } from '../../lib/entry-source';
import { detailNote, rowDetailPlace } from './detail-note';
import { picturePlaces } from '../../lib/picture-places';
import { FeedEntriesSection } from './feed-entries';
import { CodeImportantNote, codeDefault, Header, LEVEL, Section, type Tokens } from './chrome';
import { SelectionActions, useDeletePartItems } from './selection-actions';
import {
  changes,
  codePartPicture,
  countStyles,
  inGroupAt,
  placementNoun,
  presetsAt,
  pointStyle,
  previewStyle,
  resetWords,
  savedWithPreview,
  savedInLane,
  styleAt,
  styleKey,
  styleResets,
  useDevUrl
} from './styling';
import { focusName, openList, selectAndFocus } from './reveal';
import { SectionLayoutNote } from './layout-note';
import { PicturePlaces } from './picture-sources';
import { OwnerScope, PartsButton } from './scopes';
import { HeadingFromSection, useLevelGroup } from './heading-level';
import { headingTarget, headingWords } from '@shared/outline';
import { nodeAlive, propAlive, readProp, rowAlive } from './edits';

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
  // The part's variables that belong to the variant options the placement renders with; the rest keep their values.
  const variables = offeredVariables(def, partId, photoVariants(state, def, inst));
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
  // A jump to this card's own styles (Site styles' list) asks for this card alone while this Inspector shows it.
  useEffect(() => {
    if (!reachKey) return;
    const take = (e: Event) => (e as CustomEvent<{ key: string }>).detail?.key === reachKey && setReachState('item');
    window.addEventListener(ITEM_REACH_EVENT, take);
    return () => window.removeEventListener(ITEM_REACH_EVENT, take);
  }, [reachKey]);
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
  // A picture the code crops chooses its focus on the picture itself (the selected item's, for a repeated one).
  const devUrl = useDevUrl();
  const partImage = codePartImage(def, partId);
  // Only a release's code is known to crop its pictures to the part's box, as codePartPicture says; there the frame's
  // focus is the placement's own, at the size the canvas shows (the code's own rules are no style record to read).
  const framePicture = !!partImage && (def.owner === 'theme' || !!def.provenance?.pack);
  const viewport = useStore((s) => s.viewport);
  const framedFocus =
    parseFocus(cascadedStyle([[inst.overrides?.[partId]]], scopeForWidth(viewport), 'objectPosition', (v) => parseFocus(v) !== null)) ??
    undefined;
  const codeImage = (below: FocusImage['below'], note?: string): FocusImage | undefined => {
    const image = codePartPicture(
      state,
      devUrl,
      def,
      selection,
      below,
      itemList && !itemId ? `Select one ${itemLabel} on the page to see its picture here.` : 'This picture can’t be shown here.'
    );
    return image && note ? { ...image, note } : image;
  };
  // The picture shown for every item is the selected one's, as the canvas draws it: under its own styles, if any.
  const itemOwnNote = canStyleItem && countStyles(ownItemStyles) ? `${thisItem} has its own style, so its crop may differ.` : undefined;
  // Style reach, worded as a managed part's is.
  const styleReach = oneItem ? `this ${partName} only` : n === 1 ? `the 1 ${partName}` : `all ${n} ${partName}s`;
  const overrides = countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId]);
  // The properties the part shows, each set here as in the placement's Content and only where this placement keeps its
  // own value (not one an entry or a collection gives it): the text, so it can be typed back in when the code leaves
  // the part out while it is empty (#2145), and a picture's image or a button's link, which a click on the part reaches
  // first (#3761).
  // A field the placement's property rules hide (#4531) is left out here as in its Content.
  const ruled = placementRuleFields(def, inst);
  const ruleHidden = new Set(ruleHiddenProps(def, inst.props, inst.variants));
  const ownProp = (prop: string, types: readonly PropSchema['type'][]) => {
    const schema = Object.hasOwn(def.properties, prop) && !ruleHidden.has(prop) ? def.properties[prop] : undefined;
    const placed = Object.hasOwn(inst.props ?? {}, prop) ? inst.props[prop] : undefined;
    return schema && types.includes(schema.type) && !isBinding(placed) && !isEntryBinding(placed) ? [{ prop, schema }] : [];
  };
  // A picture the part's one SoImage shows as the placement holds it: a whole property, passed as it is, so its
  // description is the one visitors get. One of a group's or a list item's fields, or a copy the code changes
  // (`{ ...photo, alt: '…' }`), is set in Content, where the part leads (see picturePlaces).
  const contentOf = (p: string) => {
    const image = p === partId ? partImage : codePartImage(def, p);
    return {
      image:
        image && '$prop' in image && image.field === undefined && codePartImageProps(def, p).includes(image.$prop)
          ? ownProp(image.$prop, ['image'])
          : [],
      text: (def.source ? codePartTextProps(def.source, p) : []).flatMap((prop) => ownProp(prop, ['string', 'richtext'])),
      link: codePartLinkProps(def, p).flatMap((prop) => ownProp(prop, ['link']))
    };
  };
  const own = contentOf(partId);
  // A picture not offered here: the fields it can come from, each opened in the placement's Content (#6440).
  const pictures = repeated || own.image.length ? [] : picturePlaces(state, def, inst, partId);
  // The parts its code shows inside it (a hero's Actions holds its buttons, #4934), each a step away. Where neither
  // shows once per item, what they show is set here too, so a wrapper is never a dead end, and a button its code
  // leaves out while its label is empty can be given one back.
  const within = def.source ? codePartsInside(def.source, partId, Object.keys(def.parts)) : [];
  const inside = within.map((x) => x.part);
  // Only a part shown nowhere else: its fields are all this part's.
  const insideContent = repeated ? [] : within.filter((x) => x.only && !repeatedPartList(def, x.part)).map((x) => contentOf(x.part));
  const imageProps = [...own.image, ...insideContent.flatMap((c) => c.image)];
  const textProps = [...own.text, ...insideContent.flatMap((c) => c.text)];
  const linkProps = [...own.link, ...insideContent.flatMap((c) => c.link)];
  // Each property once: two parts may show the same one.
  const contentProps = [...imageProps, ...textProps, ...linkProps].filter((x, i, all) => all.findIndex((y) => y.prop === x.prop) === i);
  // A part shown once per item of a list the placement keeps itself (not a feed's rows, nor an entry's): the selected
  // item's own fields, the ones the part shows (a portrait's picture) or, for a part around them (a card), all of them,
  // with a way to that item in the section's list; with no one item picked, the way to the list (#4045).
  const listValue = itemList ? (inst.props[itemList] ?? listSchema!.default) : undefined;
  // A list a rule hides keeps its items, and the way to it, out of reach here too, as Content does.
  const ownList = !!listSchema && !listSchema.feed && !fromEntry && Array.isArray(listValue) && !ruleHidden.has(itemList!);
  const listItem = ownList && canStyleItem ? listItems[itemIndex] : undefined;
  const shownFields = listItem ? codePartItemFields(def, partId) : [];
  const itemFields = listItem
    ? (shownFields.length ? shownFields : Object.keys(listSchema!.fields)).filter(
        (f) => Object.hasOwn(listSchema!.fields, f) && !itemActionHidden(def, itemList!, listItem).includes(f)
      )
    : [];
  const listLabel = listSchema?.label.toLowerCase() ?? 'items';
  const listAction = ownList && (!!listItem || !itemId);
  // The item stays revealed while it is selected, so going to the section opens its row in the list there.
  const reveal = useRevealedItem(listItem ? { ref: parent, list: itemList! } : undefined, listItem, true);
  const editItem = (field: string, label: string) => (v: unknown, pending?: PendingEdit) =>
    applyWith(
      pending,
      [{ type: 'instance.setProp', owner, nodeId: inst.id, prop: itemList!, itemId: itemId!, field, value: v }],
      listEditLabel(
        getState().snapshot?.state ?? state,
        owner,
        inst.id,
        itemList!,
        { kind: 'field', itemId: itemId!, field },
        `Edit ${label}`
      ),
      `${inst.id}:${itemList}:${itemId}:${field}`
    );
  // Where the part's fields show the site's business details, or their samples, said here too, so the site-wide way is
  // offered before this part is given a value of its own (#6362).
  const detailShown = detailPlaces(state, { owner, node: inst });
  const detailHint = (prop: string) => {
    const place = detailShown.find((d) => d.prop === prop && d.itemId === undefined && d.field === undefined);
    return place ? detailNote(state.site, place) : undefined;
  };
  const itemDetail = listItem
    ? rowDetailPlace(
        detailShown.filter((d) => d.prop === itemList && d.itemId === itemId && d.field !== undefined && itemFields.includes(d.field))
      )
    : undefined;
  // A button whose link is set here and goes nowhere: said under its link, as in the placement's Content.
  const unlinked = linkProps.length ? unlinkedAt(state, owner, inst.id) : [];
  // A button left out only for want of its label: said under the label.
  const unlabelled = textProps.length || itemFields.length ? unlabelledAt(state, owner, inst.id) : [];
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
  // A heading whose level its section's Heading level sets with others (#6256), a card's title or the section's own
  // heading: where that is, what moves with it, and the step there. The heading this part is, on the card selected: by
  // what selecting it selects, else by the part alone.
  const levelHere = useLevelGroup(state, owner, inst.id);
  const levelKeys = levelHere ? [...(levelHere.group.own ? [levelHere.group.own] : []), ...levelHere.group.items] : [];
  const levelRow = levelHere
    ? (levelHere.outline.rows.find((r) => levelKeys.includes(r.key) && sameRef(headingTarget(state, r.heading), selection)) ??
      (selection.itemPath?.length
        ? undefined
        : levelHere.outline.rows.find((r) => levelKeys.includes(r.key) && r.heading.partId === partId)))
    : undefined;
  const siblings = Object.keys(def.parts).filter((p) => p !== 'root');
  // A part repeated over the same list stays on the same item, so moving from one card's title to its price never
  // widens the edit to every card.
  const selectSibling = (p: string) => {
    if (p === partId) return focusName();
    // A list's own item or a collection's entry alike: the part picked in it stays in it.
    const sameItem = !!repeated && !!selection.itemPath?.length && repeatedPartList(def, p) === repeated;
    selectAndFocus({
      owner,
      instancePath: [inst.id],
      nodeId: def.parts[p].nodeId,
      partId: p,
      ...(sameItem ? { itemPath: selection.itemPath } : {})
    });
  };
  return (
    // A picture the part's code crops fills the box the canvas measures for the part, at the focus its Style gives it,
    // so the image library can show what that frame keeps of another picture (#6782).
    <PictureFrameContext.Provider value={framePicture ? { focus: framedFocus } : null}>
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
                ,{' '}
                <span className="insp-kind-pos">
                  {canStyleItem ? `${itemLabel} ${itemIndex + 1} of ${n}` : n === 1 ? `the one ${itemLabel}` : `every ${itemLabel}`}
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
      <SectionLayoutNote parent={parent} def={def} node={inst} partId={partId} />
      {fromEntry && (
        <Section title="Entry" id="part-entry" level={LEVEL}>
          <EntrySourceNote state={state} selection={selection} />
        </Section>
      )}
      <FeedEntriesSection state={state} selection={selection} styled={allowed !== null} />
      {(contentProps.length > 0 || itemFields.length > 0 || listAction || inside.length > 0 || pictures.length > 0) && (
        <Section
          {...(imageProps.length || linkProps.length || itemFields.length || listAction || inside.length || pictures.length
            ? { title: 'Content', id: 'part-content' }
            : { title: 'Text', id: 'part-text' })}
          level={LEVEL}
          scope={itemFields.length && !contentProps.length ? `This ${itemLabel} only` : undefined}
        >
          {/* The placement's own fields: text kept in one (a description too long to save) is found again in its Content. */}
          <FieldHome root={`${owner.kind}:${owner.id}:${inst.id}`} alive={nodeAlive(owner, inst.id)}>
            {contentProps.map(({ prop, schema }) => (
              <div key={prop} data-field={prop}>
                <CountsLinks.Provider value={countsLinks(def)}>
                  <PropField
                    name={prop}
                    schema={asCodeTakes(state, def, prop, ruled.schema(prop, schema))}
                    tooLong={prop === TURNSTILE_PROP ? (text) => siteKeyTooLong(def, prop, text) : undefined}
                    value={inst.props[prop] ?? ruled.fallback(prop)}
                    {...propWords(def, prop, (p) => inst.props[p] ?? ruled.fallback(p))}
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
                    hint={unlabelledNote(unlabelled, prop) ?? detailHint(prop)}
                    {...(schema.type === 'link' ? unlinkedOf(prop) : {})}
                  />
                </CountsLinks.Provider>
              </div>
            ))}
            {listItem &&
              itemFields.map((f) => {
                const field = listSchema!.fields[f];
                // A page list's card says where an empty field's text comes from.
                const teaser = teaserFieldNote(state, listSchema!, listItem, f);
                const detail = itemDetail?.field === f ? detailNote(state.site, itemDetail) : undefined;
                return (
                  <div key={`${itemId}:${f}`} data-field={f} {...reveal.handlers}>
                    {/* The same place as this field in the item's row of the section's list. */}
                    <FieldHome part={`prop:${itemList}|item:${itemId}:${f}`} alive={rowAlive(owner, inst.id, itemList!, itemId!, f)}>
                      <CountsLinks.Provider value={countsLinks(def)}>
                        <ScalarField
                          schema={asCodeTakes(state, def, itemList!, field, f)}
                          value={Object.hasOwn(listItem, f) ? listItem[f] : field.default}
                          state={state}
                          onChange={editItem(f, field.label)}
                          linkWords={pairedWords(itemLinkPairs(def, itemList!), listSchema!.fields, listItem, f)}
                          read={() => {
                            // The field as the project holds it now, so an edit made from what is shown can be told stale.
                            const list = readProp(owner, inst.id, itemList!);
                            const row = Array.isArray(list?.value) ? (list.value as ListItem[]).find((x) => x?.id === itemId) : undefined;
                            return row && list ? { value: row[f], revision: list.revision } : undefined;
                          }}
                          hint={(() => {
                            // Why its button is hidden, where a page card's text comes from, then what Site details replaces.
                            const said = [unlabelledNote(unlabelled, itemList!, itemId!, f), teaser?.hint, detail].filter(Boolean);
                            return said.length
                              ? said.map((x, i) => (
                                  <Fragment key={i}>
                                    {i ? ' ' : ''}
                                    {x}
                                  </Fragment>
                                ))
                              : undefined;
                          })()}
                          placeholder={teaser?.placeholder}
                        />
                      </CountsLinks.Provider>
                    </FieldHome>
                  </div>
                );
              })}
          </FieldHome>
          {pictures.length > 0 && <PicturePlaces state={state} parent={parent} parentName={parentName} places={pictures} />}
          {ownList && !itemId && (
            <p className="muted insp-note">
              Each {itemLabel} has its own content. Click one on the page to change it, or open the list to edit them all.
            </p>
          )}
          {listAction && (
            <button
              className="btn btn-sm insp-inline-btn"
              onClick={() => openList(parent, itemList!, itemId ?? listItems[0]?.id, !!itemId)}
            >
              <List /> {itemId ? `Show in ${listLabel} list` : `Open ${listLabel} list`}
            </button>
          )}
          {inside.length > 0 && (
            <div className="field">
              <div className="field-label">Parts inside {part.label.toLowerCase()}</div>
              <div className="insp-part-links">
                {inside.map((p) => (
                  <Tooltip key={p} state={`Select ${def.parts[p].label.toLowerCase()}`}>
                    <button className="btn btn-sm" onClick={() => selectSibling(p)}>
                      {def.parts[p].label}
                    </button>
                  </Tooltip>
                ))}
              </div>
            </div>
          )}
        </Section>
      )}
      {levelHere && levelRow && (
        <Section title="Heading level" id="part-heading-level" level={LEVEL} scope={`Set in ${levelHere.group.name}`}>
          <HeadingFromSection
            state={state}
            group={levelHere.group}
            outline={levelHere.outline}
            row={levelRow}
            selection={selection}
            words={selection.itemPath?.length || levelRow.key === levelHere.group.own ? headingWords(levelRow.heading) : part.label}
          />
        </Section>
      )}
      <Section
        title="Style"
        id="part-style"
        level={LEVEL}
        scope={
          [listSchema ? styleReach.charAt(0).toUpperCase() + styleReach.slice(1) : '', overrides ? changes(overrides) : '']
            .filter(Boolean)
            .join(', ') || undefined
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
                stacksInCode={partStacksInCode(def, partId)}
                laidOutInCode
                defaultLabel={codeDefault(def)}
                // The part's own stylesheet is the component's code, which the Inspector cannot read: what it gives a row
                // with nothing set is measured on the page instead.
                measureDefaults
                // The sides a spacing row sets are marked on the part, which the page measures where it declares them (#4900).
                spacingHints
                variables={variables}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                // One item's picture: the style every item shares is the strongest rule under the item's own.
                image={codeImage([[inst.overrides?.[partId]]])}
                hoverPresets={presetsAt(state, owner, inst, ownItemStyles, partId, itemId, thisItem)}
                resetLabel="Reset to shared style"
                target={thisItem}
                onSet={savedInLane(
                  JSON.stringify(['item', inst.id, partId, itemId]),
                  scope,
                  (property, value, expectedRevision, inState, opts) =>
                    commitOps(
                      [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, itemId, ...styleAt(scope, inState), property, value }],
                      styleLabel(state, property, here, thisItem, value, inState),
                      styleKey(property, JSON.stringify([inst.id, partId, itemId, styleScopeKey(scope, inState), property]), value, opts),
                      expectedRevision
                    )
                )}
                onSetMany={(changes, doing) =>
                  commitOps(
                    changes.map((change) => ({
                      type: 'node.setStyle' as const,
                      owner,
                      nodeId: inst.id,
                      partId,
                      itemId,
                      scope,
                      ...change
                    })),
                    forLabel(state, doing, here, thisItem)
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
                stacksInCode={partStacksInCode(def, partId)}
                laidOutInCode
                defaultLabel={codeDefault(def)}
                // The part's own stylesheet is the component's code, which the Inspector cannot read: what it gives a row
                // with nothing set is measured on the page instead. The page measures the item picked, so one with type
                // or a colour of its own says nothing of what they all share: its rows keep their plain default.
                measureDefaults={!setsMeasured(ownItemStyles)}
                // A fill of its own silences only the Background row.
                over={ownItemStyles}
                // The sides a spacing row sets are marked on the part, which the page measures where it declares them (#4900).
                spacingHints
                variables={variables}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={codeImage([], itemOwnNote)}
                hoverPresets={presetsAt(state, owner, inst, inst.overrides?.[partId], partId, undefined, part.label)}
                onSet={savedWithPreview({ owner, nodeId: inst.id, partId }, scope, (property, value, expectedRevision, inState, opts) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, here, part.label, value, inState),
                    styleKey(property, `${inst.id}:${partId}:${styleScopeKey(scope, inState)}:${property}`, value, opts),
                    expectedRevision
                  )
                )}
                onSetMany={(changes, doing) =>
                  commitOps(
                    changes.map((change) => ({ type: 'node.setStyle' as const, owner, nodeId: inst.id, partId, scope, ...change })),
                    forLabel(state, doing, here, part.label)
                  )
                }
                onPreview={previewStyle({ owner, nodeId: inst.id, partId }, scope)}
                onPoint={pointStyle({ owner, nodeId: inst.id, partId }, scope)}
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
    </PictureFrameContext.Provider>
  );
}
