import { useId } from 'react';
import { Component, Copy, Trash2 } from 'lucide-react';
import type { ProjectState, OwnerRef, GraphNode, ElementRef, ElementNode, ImageNode, TextNode } from '@shared/types';
import { isRowLoop, isEntryListLoop, isBinding, styleScopeKey } from '@shared/types';
import { ownStatesOf, styleSetFor } from '@shared/styles';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { RichTextField } from '../../components/RichTextField';
import type { EditOperation } from '@shared/ops';
import { countStyleChanges } from '@shared/start-styles';
import { wordsCapable } from '@engine/schema';
import { contentLabel, refTo, forLabel, styleLabel } from '../../lib/edit-label';
import { useStore, type PendingEdit, applyWith, setState, applyOps, commitOps, getState } from '../../store';
import { layoutItems } from '../LayoutItems';
import { Field, DraftInput, FieldHome } from '../../components/ui';
import { gridAreasAround, gridAround, isGridChild, isOrderedChild } from '../../lib/grid-child';
import { TagField } from '../TagField';
import { ImageEditor, LinkEditor, IconPicker } from '../PropEditors';
import { StyleControls } from '../StyleControls';
import { appearSummary, EntranceField, ImageEntranceField } from '../EntranceControls';
import { scrollMotionSummary, MotionField } from '../ScrollMotionControls';
import { useStyleCopyItems, useGroupStyleItems } from '../StylePaste';
import { layerRef } from '../../lib/layer-set';
import { useCopyPasteItems } from '../CopyPaste';
import { refLabel, createComponentTarget } from '@shared/model';
import {
  liveGroup,
  planLayers,
  structuralTarget,
  groupCount,
  asPlanned,
  duplicateLayers,
  heldByLock,
  deleteLayers,
  deleteSelection
} from '../../lib/actions';
import { unlinkedAt } from '../../lib/unlinked';
import { EntryFieldsSection, EntryBoundNote, EntryShow, EntrySource, entryPlaced } from '../EntryFields';
import { partSource, rowListOf } from '../../lib/layout-parts';
import { entryNounLower } from '@shared/content';
import { LoopSourceControls } from '../CollectionListControls';
import { elementKind, Header, LEVEL, Problem, Problems, Section, type Tokens } from './chrome';
import {
  changes,
  focusImage,
  inGroupAt,
  presetsAt,
  pointStyle,
  previewStyle,
  resetWords,
  savedWithPreview,
  shownImage,
  styleAt,
  styleKey,
  styleResets,
  styleChangesWith,
  useDevUrl
} from './styling';
import { revealContentField, useFieldReveal } from './reveal';
import { clipboardActions, groupedItems, lockMenu, SelectionActions, useVisibilityMenu, wrapMenu } from './selection-actions';
import { GroupScope, OwnerScope } from './scopes';
import {
  AddExpandableButton,
  AddInsideButton,
  AddSlideButton,
  carouselOffered,
  CarouselSwitch,
  DividerShapeFields,
  EntryNoteSection,
  GroupSwitch,
  tagName,
  tagNeedsFixing,
  UnstyledStructure,
  useAddInside
} from './element-controls';
import { nodeAlive } from './edits';
import { ButtonActionFields } from '../InteractionControls';
import { clickActionWords } from '@shared/button-actions';
import { ElementPresets, presetLayers } from '../StylePresets';
import { DataAttributesField, dataAttributesSummary, takesDataAttributes } from './data-attributes';

export function PrimitiveInspector({
  state,
  owner,
  node,
  tokens,
  selection
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: GraphNode;
  tokens: Tokens;
  selection: ElementRef;
}) {
  // Layers selected together with this one (the menu's Duplicate and Delete act on them all): followed so the menu
  // is rebuilt when they change, and planned with it, so what the menu says is what it does.
  useStore((s) => {
    const g = s.layerSet ? liveGroup(s) : null;
    return g ? g.ids.join(' ') : null;
  });
  const plan = planLayers();
  const scope = useStore((s) => s.styleScope);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const devUrl = useDevUrl();
  // A way to its image, link or text from elsewhere (Project health): Content opens at the field.
  useFieldReveal(selection, 'prim-content');
  const content = (field: Extract<EditOperation, { type: 'node.setContent' }>['field'], value: unknown, edit?: PendingEdit) =>
    void applyWith(
      edit,
      [{ type: 'node.setContent', owner, nodeId: node.id, field, value }],
      contentLabel(state, field, refTo(owner, node.id)),
      `${node.id}:${field}`
    );
  const t = structuralTarget(selection);
  const title = refLabel(state, selection);
  // The style presets it links (#5388), under its own styles in the controls.
  const presets = presetLayers(state, node);
  const kind = elementKind(node);
  const iconId = useId();
  const addInside = useAddInside(owner, node);
  const tagField = node.kind === 'element' && <TagField state={state} owner={owner} node={node} onChange={(v) => content('tag', v)} />;
  // A plain-text heading can reveal its words; one left with it after it stopped being a heading can still clear it.
  const headingEntrance =
    node.kind === 'text' &&
    (wordsCapable(owner.kind === 'component' ? state.components[owner.id] : undefined, node) ||
      node.appear !== undefined ||
      node.appearDelay !== undefined);
  // A button with no link is left out of the site: say so under its link, and offer to remove it.
  const unlinked = node.kind === 'link' && unlinkedAt(state, owner, node.id).some((b) => !b.defNodeId);
  // A button with an anchor may be where another link goes: removing it would take that target away.
  const removable = !!t && owner.kind !== 'shell' && !node.anchor;
  // With other layers selected with it, Copy style stays this one's, and Paste style goes onto all of them (#2306).
  const styleItems = useStyleCopyItems(selection, !!plan?.several);
  const visibility = useVisibilityMenu(state, selection, !!plan?.several);
  const groupStyle = useGroupStyleItems(
    plan?.several ? plan.group.ids.map((id) => layerRef(plan.group.owner, id)) : null,
    plan?.several ? groupCount(plan.group) : '',
    (open) => asPlanned(plan, async () => open())
  );
  const clipboard = useCopyPasteItems(clipboardActions(owner, plan));
  const structural = !!t && owner.kind !== 'shell';
  // Switch the container to a Stack, Row or Grid, or change its columns (#4898), from the Layout group's header; not
  // while other layers are selected with it, which the rest of the menu acts on.
  const restructure = node.kind === 'element' && !plan?.several ? layoutItems(getState().snapshot, selection) : [];
  // Not while other layers are selected with this one: the menu's other commands act on them all.
  const create = plan?.several ? null : createComponentTarget({ state, readOnly, workspaceKey }, selection);
  const items = groupedItems(
    plan,
    title,
    [
      ...(create
        ? [
            {
              label: 'Create component…',
              icon: <Component />,
              onSelect: () => setState({ modal: { kind: 'create-component', ref: create } })
            },
            { separator: true }
          ]
        : []),
      ...styleItems,
      ...visibility,
      ...lockMenu(state, selection)
    ],
    structural
      ? [
          ...(groupStyle.length ? [...groupStyle, { separator: true }] : []),
          ...wrapMenu(plan),
          ...clipboard,
          // With layers selected together in Layers, these act on all of them, as their shortcuts do, and say so.
          {
            label: plan?.several ? `Duplicate ${groupCount(plan.group)}` : 'Duplicate',
            icon: <Copy />,
            shortcut: '⌘D',
            onSelect: () => void asPlanned(plan, duplicateLayers)()
          },
          // A group a lock holds (#2404) is not deleted together, so that is not offered.
          ...(plan?.several && heldByLock(state, null, plan.group)
            ? []
            : [
                {
                  label: plan?.several ? `Delete ${groupCount(plan.group)}` : 'Delete',
                  icon: <Trash2 />,
                  shortcut: '⌫',
                  danger: true,
                  onSelect: asPlanned(plan, deleteLayers)
                }
              ])
        ]
      : groupStyle
  );
  // A place's editor, on its own: shown as it is, or under the choice of what it shows of each entry (EntrySource).
  const inline = entryPlaced(state, owner, node);
  const source = partSource(state, { owner, instancePath: selection.instancePath, nodeId: node.id });
  // A part repeated for each row of a list field is the same in every row, not on every entry.
  const rowList = source === 'fixed' && owner.kind === 'template' ? rowListOf(state, owner.id, node.id) : null;
  const tagChoice = node.kind === 'text' && !node.rich && !isBinding(node.tag) && (
    <TagField state={state} owner={owner} node={node} onChange={(v) => content('tag', v)} />
  );
  const textEditor =
    node.kind === 'text' ? (
      <div data-field="text">
        {/* The node's place, as its copy-text field has it: what is typed here is kept for a crash (#3838). */}
        <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
          {node.rich && !isBinding(node.text) ? (
            <Field label="Text" hint="Or double-click the text on the page to edit it there." controlId={`${node.id}-text`}>
              <RichTextField
                id={`${node.id}-text`}
                describedBy={`${node.id}-text-note`}
                value={richTextToMarkdown(toRichText(node.text), state.pages)}
                onCommit={(v, edit) => content('text', v, edit)}
                pages={state.pages}
              />
            </Field>
          ) : (
            <Field label="Text" hint="Or double-click the text on the page to edit it there.">
              <DraftInput
                prose
                multiline
                rows={2}
                recover={`${owner.kind}:${owner.id}:${node.id}|text`}
                value={
                  Array.isArray(node.text)
                    ? richTextToMarkdown(toRichText(node.text), state.pages)
                    : isBinding(node.text)
                      ? ''
                      : String(node.text)
                }
                onCommit={(v) => content('text', v)}
              />
            </Field>
          )}
        </FieldHome>
      </div>
    ) : null;
  const textLink =
    node.kind === 'text' && !isBinding(node.link) ? (
      <div className="field" data-field="link" role="group" aria-labelledby={`${node.id}-dest`}>
        <label className="field-label" id={`${node.id}-dest`} htmlFor={`${node.id}-link-kind`}>
          Link
        </label>
        <LinkEditor
          value={node.link ?? { type: 'none', target: '' }}
          onChange={(v, edit) => content('link', v, edit)}
          state={state}
          label={kind.name}
          kindId={`${node.id}-link-kind`}
          words={isBinding(node.text) || Array.isArray(node.text) ? undefined : String(node.text ?? '')}
        />
      </div>
    ) : null;
  const imageEditor =
    node.kind === 'image' && !isBinding(node.image) ? (
      <div className="field" role="group" aria-label="Image" data-field="image">
        <FieldHome root={`${owner.kind}:${owner.id}:${node.id}:image`} alive={nodeAlive(owner, node.id)}>
          <ImageEditor value={node.image} onChange={(v, edit) => content('image', v, edit)} state={state} />
        </FieldHome>
      </div>
    ) : null;
  const labelEditor =
    node.kind === 'link' ? (
      <div data-field="label">
        <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
          <Field label="Label">
            <DraftInput
              prose
              wrap
              className="input input-wrap"
              recover={`${owner.kind}:${owner.id}:${node.id}|label`}
              value={String(node.label)}
              onCommit={(v) => content('label', v)}
            />
          </Field>
        </FieldHome>
      </div>
    ) : null;
  const buttonLink =
    node.kind === 'link' && !isBinding(node.link) ? (
      <div className="field" data-field="link" role="group" aria-labelledby={`${node.id}-dest`}>
        <label className="field-label" id={`${node.id}-dest`} htmlFor={`${node.id}-link-kind`}>
          Link
        </label>
        <LinkEditor
          value={node.link}
          onChange={(v, edit) => content('link', v, edit)}
          state={state}
          label={kind.name}
          kindId={`${node.id}-link-kind`}
          words={isBinding(node.label) ? undefined : String(node.label ?? '')}
        />
      </div>
    ) : null;
  return (
    <>
      <Header
        title={title}
        kind={
          // In a collection's layout, what it shows of each entry leads: a field of the entry is told from a fixed part
          // of the design (#5922).
          source === 'fixed'
            ? rowList
              ? `${kind.name}, the same in every ${rowList.item}`
              : `${kind.name}, the same on every ${entryNounLower(state.collections[owner.id])}`
            : source
              ? `${kind.name}, from ${source.full}`
              : title.toLowerCase().startsWith(kind.name.toLowerCase())
                ? 'Basic element'
                : `Basic ${kind.name.toLowerCase()} element`
        }
        tone={owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : owner.kind === 'component' ? 'definition' : 'local'}
        icon={kind.icon}
        actions={
          <SelectionActions title={title} selection={selection} items={items} group={plan?.several ? groupCount(plan.group) : undefined} />
        }
      >
        <GroupScope plan={plan} title={title} />
        <OwnerScope owner={owner} state={state} />
      </Header>
      <Problems>
        {unlinked && (
          <Problem onGo={() => revealContentField('prim-content', 'link')} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link yet.
          </Problem>
        )}
      </Problems>
      {/* One row of a collection loop, picked on the canvas: the entry it shows, changed in Content (#3018). */}
      {selection.itemPath?.length ? <EntryNoteSection state={state} selection={selection} /> : null}
      {node.kind === 'repeat' && isRowLoop(node) && (
        <Section title={isEntryListLoop(node) ? 'Rows' : 'Entries'} id="loop-source" level={LEVEL}>
          <LoopSourceControls state={state} owner={owner} node={node} />
        </Section>
      )}
      {inline ? <EntryShow state={state} owner={owner} node={node} /> : <EntryFieldsSection state={state} owner={owner} node={node} />}
      <Section title="Content" id="prim-content" level={LEVEL}>
        {!inline && (
          <EntryBoundNote
            state={state}
            owner={owner}
            node={node}
            value={node.kind === 'text' ? node.text : node.kind === 'image' ? node.image : undefined}
            label={node.kind === 'image' ? 'Image' : 'Text'}
          />
        )}
        {!inline && tagChoice}
        {/* In a collection's layout, each place says first what it shows of each entry, or its own value (#5922). */}
        {node.kind === 'text' &&
          (inline ? (
            <EntrySource state={state} owner={owner} node={node} field="text" label={node.rich ? 'Rich text' : 'Text'} fallback={null}>
              {textEditor}
            </EntrySource>
          ) : (
            !isBinding(node.text) && textEditor
          ))}
        {inline && tagChoice}
        {/* Plain words can lead somewhere as a whole, inside their own tag: a heading stays a heading (#5040). */}
        {node.kind === 'text' &&
          !node.rich &&
          (inline ? (
            <EntrySource state={state} owner={owner} node={node} field="link" label="Link" fallback={null}>
              {textLink}
            </EntrySource>
          ) : (
            <>
              <EntryBoundNote state={state} owner={owner} node={node} value={node.link} label="Link" />
              {!isBinding(node.link) && textLink}
            </>
          ))}
        {node.kind === 'image' &&
          (inline ? (
            <EntrySource state={state} owner={owner} node={node} field="image" label="Image" fallback={null}>
              {imageEditor}
            </EntrySource>
          ) : (
            !isBinding(node.image) && imageEditor
          ))}
        {node.kind === 'link' && (
          <>
            {inline ? (
              <EntrySource state={state} owner={owner} node={node} field="label" label="Label" fallback={null}>
                {labelEditor}
              </EntrySource>
            ) : isBinding(node.label) ? (
              <EntryBoundNote state={state} owner={owner} node={node} value={node.label} label="Label" />
            ) : (
              labelEditor
            )}
            {!inline && <EntryBoundNote state={state} owner={owner} node={node} value={node.link} label="Link" />}
            {/* A button that copies or calls an endpoint goes nowhere: that is chosen under When clicked. */}
            {node.clickAction && (
              <p className="insp-note muted" data-field="link">
                It {node.clickAction.kind === 'copy' ? 'copies text' : 'calls an API endpoint'} when clicked, so it has no link. Choose Goes
                to its link under When clicked to give it one.
              </p>
            )}
            {!node.clickAction &&
              (inline ? (
                <EntrySource state={state} owner={owner} node={node} field="link" label="Link" fallback={null}>
                  {buttonLink}
                </EntrySource>
              ) : (
                !isBinding(node.link) && buttonLink
              ))}
            <Field label="Appearance">
              <select className="select" value={String(node.appearance)} onChange={(e) => content('appearance', e.target.value)}>
                <option value="primary">Primary button</option>
                <option value="secondary">Secondary button</option>
                <option value="text">Text with arrow</option>
                <option value="link">Underlined link</option>
              </select>
            </Field>
            {/* The problem itself is said once, above the sections; the other way out removes the whole button, so it
                sits after all of the button's fields, set apart, rather than inside its link. */}
            {unlinked && removable && !isBinding(node.link) && (
              <div className="insp-remove-element">
                <button className="btn btn-sm insp-inline-btn" onClick={() => void deleteSelection()}>
                  <Trash2 /> Remove button
                </button>
              </div>
            )}
          </>
        )}
        {node.kind === 'icon' && (
          <Field label="Icon" controlId={iconId}>
            <IconPicker id={iconId} value={isBinding(node.icon) ? 'sparkles' : String(node.icon)} onChange={(v) => content('icon', v)} />
          </Field>
        )}
        {node.kind === 'divider' && <DividerShapeFields node={node} onChange={(field, v) => content(field, v)} />}
        {node.kind === 'element' && (
          <>
            {/* How to fill it leads (#4942); its tag and Interaction group are under Advanced, unless the tag needs putting right. */}
            {addInside && <AddInsideButton />}
            <p className="faint insp-note">
              A container with {node.children.length} item{node.children.length === 1 ? '' : 's'}.
              {addInside ? '' : ' With it selected, add elements inside it from Insert.'}
            </p>
            {!isBinding(node.tag) && tagNeedsFixing(node) && tagField}
            {carouselOffered(node) && <CarouselSwitch state={state} owner={owner} node={node} />}
            <AddSlideButton state={state} owner={owner} node={node} />
            <AddExpandableButton state={state} owner={owner} node={node} />
          </>
        )}
      </Section>
      {node.kind === 'link' && (
        <Section
          title="When clicked"
          id="prim-click"
          level={LEVEL}
          scope={node.clickAction ? clickActionWords(node.clickAction) : undefined}
        >
          <ButtonActionFields owner={owner} node={node} />
        </Section>
      )}
      {node.kind === 'repeat' || node.kind === 'slot' ? (
        <UnstyledStructure
          node={node}
          id="prim-style"
          stored={node.styles != null}
          onClear={() =>
            void applyOps([{ type: 'node.resetStyles', owner, nodeId: node.id }], forLabel(state, 'Clear styles', refTo(owner, node.id)))
          }
        />
      ) : (
        <Section
          title="Style"
          id="prim-style"
          level={LEVEL}
          scope={countStyleChanges(node.styles, node.startStyles) ? changes(countStyleChanges(node.styles, node.startStyles)) : undefined}
        >
          <ElementPresets state={state} owner={owner} node={node} tokens={tokens} label={title} />
          <StyleControls
            spacingHints
            layoutActions={restructure}
            styles={node.styles}
            start={node.startStyles}
            inherited={presets?.inherited}
            layers={presets?.layers}
            layerInfo={presets?.info}
            inheritedFrom={presets ? 'a style preset' : undefined}
            allowed={styleSetFor(node)}
            textElement={node.kind === 'text'}
            gridChild={isGridChild(state, selection, scope)}
            gridAreas={gridAreasAround(state, selection, scope)}
            gridParent={gridAround(state, selection)}
            orderedChild={isOrderedChild(state, selection, scope)}
            measured
            grouped={inGroupAt(state, owner, node.id)}
            ownStates={ownStatesOf(node)}
            tokens={tokens}
            image={
              node.kind === 'image'
                ? focusImage(state, devUrl, shownImage(state, selection, node.image), [], 'This picture can’t be shown here.')
                : undefined
            }
            hoverPresets={presetsAt(state, owner, node, node.styles)}
            onSet={savedWithPreview({ owner, nodeId: node.id }, scope, (property, value, expectedRevision, inState, opts) => {
              // A split's spans cleared with its new column sizes are a step of their own, never merged with the one before.
              const along = styleChangesWith(owner, node.id, scope, property, value, inState);
              return commitOps(
                [{ type: 'node.setStyle', owner, nodeId: node.id, ...styleAt(scope, inState), property, value }, ...along.ops],
                styleLabel(state, property, refTo(owner, node.id), undefined, value, inState),
                along.ops.length ? undefined : styleKey(property, `${node.id}:${styleScopeKey(scope, inState)}:${property}`, value, opts),
                expectedRevision ?? along.revision
              );
            })}
            onSetMany={(changes, doing) =>
              commitOps(
                changes.map((change) => ({ type: 'node.setStyle' as const, owner, nodeId: node.id, scope, ...change })),
                forLabel(state, doing, refTo(owner, node.id))
              )
            }
            onPreview={previewStyle({ owner, nodeId: node.id }, scope)}
            onPoint={pointStyle({ owner, nodeId: node.id }, scope)}
            onReset={(sc, states) =>
              void applyOps(
                styleResets({ type: 'node.resetStyles', owner, nodeId: node.id }, sc, states),
                forLabel(state, resetWords('Reset styles', states), refTo(owner, node.id))
              )
            }
          />
        </Section>
      )}
      <Section
        title="Advanced"
        id="prim-advanced"
        defaultOpen={false}
        level={LEVEL}
        scope={
          [
            node.kind === 'element' && !isBinding(node.tag) && !tagNeedsFixing(node) && node.tag !== 'div' && tagName(node.tag),
            node.kind === 'element' && node.interactionGroup === true && 'Interaction group',
            node.anchor && `#${node.anchor}`,
            dataAttributesSummary(node),
            (node.kind === 'element' && scrollMotionSummary(state, owner, node)) ||
              ((node.kind === 'element' || node.kind === 'image' || headingEntrance) &&
                appearSummary(state, owner, node as ElementNode | ImageNode | TextNode))
          ]
            .filter(Boolean)
            .join(', ') || undefined
        }
      >
        {node.kind === 'element' && !isBinding(node.tag) && !tagNeedsFixing(node) && tagField}
        {node.kind === 'element' && <GroupSwitch owner={owner} node={node} />}
        <Field label="Anchor ID" hint="Lets links jump straight to this element, as #services.">
          <DraftInput value={node.anchor ?? ''} placeholder="e.g. services" onCommit={(v) => content('anchor', v)} />
        </Field>
        {takesDataAttributes(node) && <DataAttributesField owner={owner} node={node} readOnly={readOnly} />}
        {node.kind === 'element' ? (
          <MotionField state={state} owner={owner} node={node} />
        ) : (
          headingEntrance && <EntranceField state={state} owner={owner} node={node as TextNode} />
        )}
        {node.kind === 'image' && <ImageEntranceField state={state} owner={owner} node={node} />}
      </Section>
    </>
  );
}
