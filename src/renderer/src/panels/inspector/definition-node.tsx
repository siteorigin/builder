import { axesOf, startingVariants, designLayers, selectedVariantStyles, designStyles } from '@shared/variants';
import { structuralLooks, structuralResets } from '../../lib/structural-styles';
import { propBindingSchema } from '@shared/bindings';
import { useMemo } from 'react';
import { ArrowDown, Component, FileCode2, Repeat, SquareDashed } from 'lucide-react';
import type {
  ProjectState,
  ComponentDefinition,
  GraphNode,
  OwnerRef,
  StyleValue,
  StyleState,
  InstanceNode,
  ElementRef,
  ResponsiveStyles,
  LinkValue
} from '@shared/types';
import { isBinding, isCollectionLoop, styleScopeKey, parseStyleScopeKey } from '@shared/types';
import {
  STYLE_BINDING_KINDS,
  STATE_WORDS,
  cascadeStyles,
  ownStatesOf,
  styleSetFor,
  partStyleControls,
  withRadiusCorners
} from '@shared/styles';
import type { EditOperation } from '@shared/ops';
import { changedFromDesign, designOriginal } from '@engine/own-styles';
import { instancesOf, entranceCapable } from '@engine/tree';
import { stateActionRuns, wordsCapable } from '@engine/schema';
import { previewedState, studioVariants } from '@shared/studio';
import { styleWords, subjectWords, refTo, styleLabel, forLabel } from '../../lib/edit-label';
import { useStore, getState, applyOps, setState, commitOps } from '../../store';
import { layoutItems } from '../LayoutItems';
import { Tooltip } from '../../components/Tooltip';
import { openSection, type MenuItem } from '../../components/ui';
import { whereName } from '../StyleProvenance';
import { isGridChild, isOrderedChild, designGridRef, gridAreasAround, gridAround } from '../../lib/grid-child';
import { StyleControls } from '../StyleControls';
import { ConditionControls } from '../ConditionControls';
import {
  UiStateSection,
  ClickActionSection,
  overlayOffered,
  OverlaySection,
  stateEnterOffered,
  StateEnterSection
} from '../InteractionControls';
import { appearSummary, StaggerSwitch, ImageEntranceField, EntranceField } from '../EntranceControls';
import { scrollMotionSummary, MotionField } from '../ScrollMotionControls';
import { FormToolFields } from '../FormToolFields';
import { webMcpOn, isWebMcpForm } from '@shared/webmcp';
import { repeatAsListTarget } from '../../lib/repeat-as-list';
import { turnIntoSlotTarget, turnIntoSlotItem } from '../../lib/turn-into-slot';
import { createComponentTarget, refLabel, placementsOn, throughPlacement, resolveRef } from '@shared/model';
import { liveGroup, planFor, groupCount } from '../../lib/actions';
import { useVariantStyle, PartSection, PropertiesSection, SlotsSection, VariantsSection, StyleTargetField } from '../ContractControls';
import { LivePreview } from '../InsertPanel';
import { EntryFieldsSection } from '../EntryFields';
import { LoopSourceControls } from '../CollectionListControls';
import { newStyleProperty, MAX_PROPERTIES, variantStylable } from '../../lib/component-contract';
import { elementKind, Header, LEVEL, Problem, Problems, Section, type Tokens } from './chrome';
import {
  enclosingRepeat,
  focusImage,
  inGroupAt,
  presetsAt,
  resetWords,
  shownImage,
  savedInLane,
  styleAt,
  styleKey,
  styleResets,
  styleChangesWith,
  useDevUrl
} from './styling';
import { SelectionActions, useVisibilityMenu, wrapMenu } from './selection-actions';
import { focusName, revealContentField, selectAndFocus } from './reveal';
import { EverywhereScope, PlacementRoleSection, styleLook } from './definition-parts';
import { everyPlacement, lookName, lookReach, placementsReached, styleKeptOn } from '../../lib/component-reach';
import { ColumnLayout, PartsButton } from './scopes';
import { DesignContentSection, DesignTagField, folded } from './design-content';
import { workingClickAction } from '@shared/button-actions';
import { NestedDesign, NestedInputs } from './nested-placement';
import { GroupSwitch, tagName, UnstyledStructure } from './element-controls';
import { DataAttributesField, dataAttributesSummary, takesDataAttributes } from './data-attributes';

export function DefinitionNodeInspector({
  state,
  def,
  node,
  tokens
}: {
  state: ProjectState;
  def: ComponentDefinition;
  node: GraphNode;
  tokens: Tokens;
}) {
  const scope = useStore((s) => s.styleScope);
  const devUrl = useDevUrl();
  // In Component Studio the canvas shows the component on its own, never through a placement on the page.
  const pageId = useStore((s) => (s.definitionMode?.studio ? null : s.pageId));
  const studio = useStore((s) => !!s.definitionMode?.studio);
  const selection = useStore((s) => s.selection);
  const owner: OwnerRef = { kind: 'component', id: def.id };
  const uses = instancesOf(state, def.id).length;
  const partId = Object.entries(def.parts).find(([, p]) => p.nodeId === node.id)?.[0];
  const isRoot = def.tree?.rootIds[0] === node.id;
  // A managed design's own element may follow its component's site style properties in its styles.
  const followable = def.kind === 'managed' && STYLE_BINDING_KINDS.has(node.kind) ? def.properties : undefined;
  /**
   * A new site style property the style (of the base design, or of a look) follows, made and followed in one change:
   * every placement starts on the site style the element shows now.
   */
  const followNew =
    (option?: { axis: string; variant: string }) => (property: string, start: StyleValue | undefined, inState?: StyleState) => {
      // Planned on the project as it is now, and applied only to that revision: a name taken meanwhile is never reused.
      const snap = getState().snapshot;
      const now = snap?.state.components[def.id];
      const at = now?.tree?.nodes[node.id];
      const plan = snap && now && at ? newStyleProperty(snap.state, now, at, property, start) : null;
      if (!plan) return;
      void applyOps(
        [
          plan.operation,
          {
            type: 'node.setStyle',
            owner,
            nodeId: node.id,
            ...(option ? { variant: option.variant, axis: option.axis } : {}),
            ...styleAt(scope, inState),
            property,
            value: { $prop: plan.prop }
          }
        ],
        `Let each placement choose ${styleWords(property)}${inState ? ` ${STATE_WORDS[inState]}` : ''} of ${subjectWords(state, refTo(owner, node.id))}`,
        undefined,
        snap!.revision
      );
    };
  // At the most properties a component can have, no new one is offered.
  const canAddProperty = Object.keys(def.properties).length < MAX_PROPERTIES;
  // The look the Style section styles: one option of a choice placements make, or the base design.
  const target = useVariantStyle(def);
  const lookable = variantStylable(def, node);
  const look = target && lookable ? target : null;
  const lookAxis = look ? def.variantAxes![look.axis] : undefined;
  const lookOption = look ? lookAxis!.options[look.variant] : undefined;
  // Component Studio previews the design's UI state at the values its toolbar shows: a component placed in the design
  // whose variant follows that state is styled as the canvas shows it.
  const studioView = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const stateShown = previewedState(def, studioView);
  // A component placed in the design: its choices as the site starts them. One this design's state or property sets
  // shows that one's default.
  const startChoices: InstanceNode['variants'] =
    node.kind === 'instance'
      ? Object.fromEntries(
          Object.entries(startingVariants(node.variants, stateShown) ?? {}).map(([axis, v]) => [
            axis,
            isBinding(v) && '$prop' in v ? ((propBindingSchema(def.properties, v)?.default as string | undefined) ?? v) : v
          ])
        )
      : undefined;
  // Under a look's own rules: what the design gives this element at each size without them (its own styles and the
  // default of every other choice), and for a component placed in the design, that component's design and the
  // changes this design makes to it.
  // Every rule on this element with the look chosen, the look's own included, weakest first: what a hover, focus or
  // pressed state of the look shows through is worked out among them (see stateUnder).
  const lookLayers = look
    ? node.kind === 'instance'
      ? (() => {
          const placed = state.components[node.definitionId];
          const rootId = placed?.parts.root?.nodeId ?? placed?.tree?.rootIds[0];
          const inner = placed?.kind === 'managed' && rootId ? designLayers(placed, rootId, startChoices) : [];
          // The other choices of this design style the placed component too, as their defaults. Their rules and the
          // placed design's own are equally specific, so the stylesheet's order decides: definitions by ID.
          // Each definition's stylesheet is written whole, its states included, before the next: its block.
          const outerFirst = def.id.localeCompare(node.definitionId) < 0;
          const outer = designLayers(def, node.id, { [look.axis]: look.variant })
            .filter((l) => l.styles)
            .map((l) => ({ ...l, block: outerFirst ? 0 : 1 }));
          const innerBlocks = inner.map((l) => ({ ...l, block: outerFirst ? 1 : 0 }));
          const layers = outerFirst ? [...outer, ...innerBlocks] : [...innerBlocks, ...outer];
          return [...layers, { styles: node.overrides?.root, strength: 3, wideColumns: true, unhides: inner.map((l) => l.styles) }];
        })()
      : designLayers(def, node.id, { [look.axis]: look.variant })
    : undefined;
  // Whether this element is in a grid, or a stack, as the canvas shows it, or in the look being styled.
  const childRef = designGridRef(selection, owner, node.id, studio || !!look);
  const gridChild = isGridChild(state, childRef, scope, look ?? undefined);
  const gridAreas = gridChild ? gridAreasAround(state, childRef, scope, look ?? undefined) : undefined;
  const gridParent = gridChild ? gridAround(state, childRef, look ?? undefined) : undefined;
  const orderedChild = isOrderedChild(state, childRef, scope, look ?? undefined);
  // The options Component Studio's preview shows that the stylesheet writes after the styles being edited (#6873):
  // every shown option's over the base design, a later choice's over an option. A property one sets is what the canvas
  // shows whatever is set here, and the row says so. A placed component's own changes beat them all.
  const previewOver = (() => {
    if (!studioView || node.kind === 'instance') return undefined;
    const shown = studioVariants(def, studioView, look ? { definitionId: def.id, ...look } : undefined);
    const axes = axesOf(def);
    const from = look ? axes.findIndex(([axis]) => axis === look.axis) + 1 : 0;
    return axes.slice(from).flatMap(([axis, a]) => {
      const styles = a.options[shown[axis]]?.styles?.[node.id];
      return styles ? [{ name: lookName(def, { axis, variant: shown[axis] }), styles }] : [];
    });
  })();
  // Who a style change here reaches in fact (#6873), property by property: component-reach's styleKeptOn. A component
  // placed inside this design is styled through its own placement's layers, which Where it comes from traces.
  const lookKey = look ? `${look.axis}:${look.variant}` : '';
  const overriddenOn = useMemo(() => {
    if (node.kind === 'instance') return undefined;
    const [axis, variant] = lookKey ? lookKey.split(':') : [];
    return styleKeptOn(state, def, node.id, lookKey ? { axis, variant } : null);
  }, [state, def, node, lookKey]);
  const lookInherited = lookLayers ? cascadeStyles(lookLayers.filter((l) => l.styles !== lookOption!.styles?.[node.id])) : undefined;
  // The look's preview renders only while the Inspector is on screen: a hidden one would prepare it again on every change.
  const inspecting = useStore((s) => s.dockOpen && s.rightTab === 'inspect');
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const canEditCode = useStore((s) => !!s.settings?.developerMode && !s.snapshot?.readOnly);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // Several layers selected together in Layers: Create would package only this one, so it is not offered.
  const several = useStore((s) => (s.layerSet ? (liveGroup(s)?.ids.length ?? 0) > 1 : false));
  // The design's own node, even when it was reached through a placement on the page.
  const create = several ? null : createComponentTarget({ state, readOnly, workspaceKey }, { owner, instancePath: [], nodeId: node.id });
  // A container of the design becomes the item of a new list: the same as the canvas and Layers.
  // Worked out once for each version of the project, not on every render: it reads the design (and, for rich text, every placement).
  const repeat = useMemo(
    () =>
      several
        ? null
        : repeatAsListTarget({ state, readOnly }, { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: node.id }),
    [several, state, readOnly, def.id, node.id]
  );
  // A container of the design becomes a slot each placement fills, or says why it can't: the same as the canvas and Layers.
  const slot = useMemo(
    () =>
      several
        ? null
        : turnIntoSlotTarget({ state, readOnly }, { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: node.id }),
    [several, state, readOnly, def.id, node.id]
  );
  // Wrap and Ungroup act on the design's own node, also when it was reached through a placement on the page, or on the
  // layers selected with it in Layers: followed, so the menu is rebuilt when they change.
  useStore((s) => {
    const g = s.layerSet ? liveGroup(s) : null;
    return g ? g.ids.join(' ') : null;
  });
  const designRef: ElementRef = { owner, instancePath: [], nodeId: node.id };
  const designPlan = isRoot ? null : planFor(designRef);
  const designWraps = wrapMenu(designPlan, false);
  const visibility = useVisibilityMenu(state, designRef, !!designPlan?.several);
  const designItems: MenuItem[] = [
    ...(create
      ? [
          {
            label: 'Create component…',
            icon: <Component />,
            onSelect: () => setState({ modal: { kind: 'create-component', ref: create } })
          }
        ]
      : []),
    ...(repeat
      ? [
          {
            label: 'Repeat as list…',
            icon: <Repeat />,
            onSelect: () => setState({ modal: { kind: 'repeat-as-list', ref: repeat, workspaceKey: getState().snapshot?.workspaceKey } })
          }
        ]
      : []),
    ...(slot
      ? [
          {
            ...turnIntoSlotItem(slot, (ref) =>
              setState({ modal: { kind: 'turn-into-slot' as const, ref, workspaceKey: getState().snapshot?.workspaceKey } })
            ),
            icon: <SquareDashed />
          }
        ]
      : []),
    ...((create || repeat || slot) && designWraps.length ? [{ separator: true }] : []),
    ...designWraps,
    // The helper leads with a separator; the first group here needs none.
    ...(create || repeat || slot || designWraps.length ? visibility : visibility.slice(1))
  ];
  const title =
    partId && partId !== 'root'
      ? def.parts[partId].label
      : isRoot
        ? def.name
        : refLabel(state, { owner, instancePath: [], nodeId: node.id });
  // A copy of a theme component compares against the theme's design, so only real changes show as changes.
  const original = designOriginal(state, def, node.id);
  const changed: ResponsiveStyles | undefined = original ? changedFromDesign(node.styles, original) : node.styles;
  // A part inside a repeat is styled once for every item, in every placement.
  const repeated = enclosingRepeat(def, node.id);
  // The picture as the canvas shows it, through this component's one placement on the page (with the item
  // picked there); else the design's own picture, or its default for one each placement chooses. With several
  // placements on the page the canvas's choice isn't known here, so the default stands. The crop follows the
  // node's complete styles: `changed` lists only what differs from the theme's design.
  const onPage = pageId ? placementsOn(state, def.id, pageId) : [];
  const placement = onPage.length === 1 ? onPage[0] : undefined;
  const bound = node.kind === 'image' && isBinding(node.image) ? node.image : undefined;
  const ownRef =
    selection?.owner.kind === 'component' && selection.owner.id === def.id && selection.nodeId === node.id ? selection : undefined;
  const placedImage =
    node.kind === 'image' && bound && placement && ownRef ? shownImage(state, throughPlacement(ownRef, placement), bound) : undefined;
  // That placement (or the variants it picks) may set its own crop over the design's.
  const placed = placement ? resolveRef(state, placement).node : undefined;
  const cropKeys = ['aspectRatio', 'objectFit', 'objectPosition'];
  const setsCrop = (rs: ResponsiveStyles | undefined) => Object.values(rs ?? {}).some((sc) => cropKeys.some((k) => sc?.[k] !== undefined));
  const placementCrops =
    placed?.kind === 'instance' &&
    ((partId !== undefined && setsCrop(placed.overrides?.[partId])) || selectedVariantStyles(def, placed.variants, node.id).some(setsCrop));
  const defImage =
    node.kind === 'image'
      ? {
          ...focusImage(
            state,
            devUrl,
            placedImage ?? (!bound ? node.image : '$prop' in bound ? propBindingSchema(def.properties, bound)?.default : undefined),
            [],
            'Each one shows its own picture. Select one on the page to see it here.',
            node.styles ?? {}
          ),
          note: placementCrops ? 'The placement on this page sets its own crop, so the canvas may differ.' : undefined
        }
      : undefined;
  const placedDef = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  // A placed code component of the project's own, selected whole: Edit code in the header, as on a page (#4120).
  const placedCode = canEditCode && !several && placedDef?.kind === 'code' && placedDef.owner === 'project' ? placedDef.id : null;
  // A button with words and no destination in the design: the site leaves it out of every placement, unless it changes
  // the component's UI state (a tab, a toggle) or does something else when clicked, which makes it a real button.
  const fixedLink = node.kind === 'link' && !isBinding(node.link) ? (node.link as LinkValue | null | undefined) : undefined;
  const designUnlinked =
    node.kind === 'link' &&
    !isBinding(node.link) &&
    !stateActionRuns(def, node.stateAction, node.id) &&
    !workingClickAction(node) &&
    (node.appearance === 'primary' || node.appearance === 'secondary') &&
    typeof node.label === 'string' &&
    !!node.label.trim() &&
    (!fixedLink || fixedLink.type === 'none' || !fixedLink.target);
  const itemWord = repeated ? (def.properties[repeated] as { itemLabel?: string } | undefined)?.itemLabel?.toLowerCase() : undefined;
  const placements = uses === 1 ? '1 placement' : `${uses} placements`;
  // A look's own placements, of all of them: "Ink only, 1 of 2 placements".
  const reach = look ? lookReach(state, def, look) : null;
  const lookWords = reach ? `${lookName(def, look!)} only, ${placementsReached(reach.showing, reach.of, reach.maybe)}` : '';
  // With choices, the base design's reach is said as every other line says it: "both placements".
  const baseWords = uses > 1 ? everyPlacement(uses) : placements;
  // The design's parts, the whole design first, this one checked: across to another part without the overview.
  const rootId = def.tree?.rootIds[0];
  const designParts = [
    ...(rootId
      ? [{ label: `Whole ${def.name}`, current: isRoot, select: () => selectAndFocus({ owner, instancePath: [], nodeId: rootId }) }]
      : []),
    ...Object.entries(def.parts)
      .filter(([id]) => id !== 'root')
      .map(([id, p]) => ({
        label: p.label,
        current: p.nodeId === node.id,
        select: () => selectAndFocus({ owner, instancePath: [], nodeId: p.nodeId, partId: id })
      }))
  ];
  const kindLine = isRoot ? (
    'Component design'
  ) : (
    <>
      Part of {/* Back to the design's parts, as Esc goes: the whole design is one of them. */}
      <Tooltip state={`Show the parts of ${def.name}`} shortcut="stepOut">
        <button
          className="link-btn"
          onClick={() => {
            setState({ selection: null });
            focusName();
          }}
        >
          {def.name}
        </button>
      </Tooltip>
      {repeated ? (
        <>
          , <span className="insp-kind-pos">every {itemWord ?? 'item'}</span>
        </>
      ) : null}
    </>
  );
  return (
    <>
      <Header
        title={title}
        kind={kindLine}
        tone="definition"
        icon={isRoot ? <Component /> : elementKind(node).icon}
        actions={
          (placedCode || designItems.length > 0) && (
            <>
              {placedCode && (
                <Tooltip label="Edit code">
                  <button
                    className="icon-btn"
                    aria-label="Edit code"
                    data-edit-code
                    onClick={() => setState({ modal: { kind: 'source', definitionId: placedCode } })}
                  >
                    <FileCode2 />
                  </button>
                </Tooltip>
              )}
              {designItems.length > 0 && (
                <SelectionActions
                  title={title}
                  selection={create ?? designRef}
                  ask={false}
                  items={designItems}
                  group={several ? groupCount(designPlan!.group) : undefined}
                />
              )}
            </>
          )
        }
      >
        <EverywhereScope
          state={state}
          def={def}
          lookable={lookable}
          aside={
            // The same way down to Style a placement's header has: in a design, Style is below the contract's sections.
            (designParts.length > 1 || (node.kind !== 'repeat' && node.kind !== 'slot')) && (
              <>
                {designParts.length > 1 && <PartsButton title={def.name} parts={designParts} />}
                {node.kind !== 'repeat' && node.kind !== 'slot' && (
                  <Tooltip state="Go to Style">
                    {/* While one size alone is styled, the jump names it, as a placement's does. */}
                    <button className="insp-mini" onClick={() => openSection('def-style')}>
                      {scope === 'base' ? 'Style' : `${whereName(scope)} styles`} <ArrowDown aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
              </>
            )
          }
        />
      </Header>
      <Problems>
        {designUnlinked && (
          <Problem onGo={() => revealContentField('def-content', 'link')} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link in the design, so no placement shows it.
          </Problem>
        )}
      </Problems>
      {/* A collection loop in the design, and what its elements show of each entry. */}
      {node.kind === 'repeat' && isCollectionLoop(node) && (
        <Section title="Entries" id="def-loop-source" level={LEVEL}>
          <LoopSourceControls state={state} owner={owner} node={node} />
        </Section>
      )}
      <EntryFieldsSection state={state} owner={owner} node={node} />
      <DesignContentSection state={state} def={def} node={node} />
      {/* A component placed in the design: what it is given here, the same in every placement. */}
      {node.kind === 'instance' && placedDef && <NestedInputs state={state} def={def} node={node} placedDef={placedDef} />}
      {node.kind === 'instance' && placedDef && <NestedDesign state={state} def={def} node={node} placedDef={placedDef} />}
      <PartSection def={def} node={node} level={LEVEL} />
      {isRoot && <PlacementRoleSection state={state} def={def} />}
      {isRoot && <PropertiesSection def={def} level={LEVEL} />}
      <SlotsSection def={def} node={node} level={LEVEL} />
      {isRoot && <VariantsSection def={def} level={LEVEL} onStyle={(t) => styleLook(def, t)} />}
      {isRoot && <UiStateSection def={def} level={LEVEL} />}
      <ConditionControls def={def} node={node} level={LEVEL} />
      {takesDataAttributes(node) && (
        <Section
          title="Advanced"
          id="def-advanced"
          defaultOpen={false}
          level={LEVEL}
          scope={
            [
              node.kind === 'element' && folded(node) && node.tag !== 'div' && tagName(String(node.tag)),
              node.kind === 'element' && node.interactionGroup === true && 'Interaction group',
              dataAttributesSummary(node)
            ]
              .filter(Boolean)
              .join(', ') || undefined
          }
        >
          {node.kind === 'element' && folded(node) && <DesignTagField state={state} def={def} node={node} />}
          {node.kind === 'element' && <GroupSwitch owner={owner} node={node} />}
          <DataAttributesField owner={owner} node={node} readOnly={readOnly} />
        </Section>
      )}
      {node.kind === 'link' && <ClickActionSection def={def} node={node} level={LEVEL} />}
      {overlayOffered(def, node) && <OverlaySection def={def} node={node} level={LEVEL} />}
      {stateEnterOffered(def, node) && <StateEnterSection def={def} node={node} level={LEVEL} />}
      {node.kind === 'instance' && webMcpOn(state.site) && isWebMcpForm(placedDef) && (
        <Section title="Agent tool" id="def-webmcp" defaultOpen={false} level={LEVEL}>
          <FormToolFields state={state} owner={owner} node={node} def={placedDef} />
        </Section>
      )}
      {(node.kind === 'element' ||
        node.kind === 'repeat' ||
        node.kind === 'image' ||
        (node.kind === 'text' && (wordsCapable(def, node) || node.appear !== undefined || node.appearDelay !== undefined)) ||
        (node.kind === 'instance' &&
          (entranceCapable(state, placedDef) ||
            node.appear !== undefined ||
            node.appearFrom !== undefined ||
            node.appearDelay !== undefined))) && (
        <Section
          title={node.kind === 'element' ? 'Motion' : 'Entrance'}
          id="def-entrance"
          defaultOpen={false}
          level={LEVEL}
          scope={
            node.kind === 'repeat'
              ? node.appearStagger
                ? 'Staggered'
                : undefined
              : (node.kind === 'element' && scrollMotionSummary(state, owner, node)) || appearSummary(state, owner, node)
          }
        >
          {node.kind === 'repeat' ? (
            <StaggerSwitch owner={owner} node={node} />
          ) : node.kind === 'image' ? (
            <ImageEntranceField state={state} owner={owner} node={node} />
          ) : node.kind === 'element' ? (
            // A container of the design enters once or moves with the scroll in every placement, each as it scrolls into
            // view itself (#5379).
            <MotionField state={state} owner={owner} node={node} />
          ) : (
            <EntranceField state={state} owner={owner} node={node} />
          )}
        </Section>
      )}
      {/* The placed Section's own columns, for every look: hidden while a look is styled, which they would not follow. */}
      {node.kind === 'instance' && placedDef?.kind === 'managed' && !look && (
        <ColumnLayout
          owner={owner}
          def={placedDef}
          node={node}
          variants={startChoices}
          tokens={tokens}
          onSet={(partId) =>
            savedInLane(JSON.stringify(['def', def.id, node.id, partId]), scope, (property, value, expectedRevision, _inState, opts) =>
              commitOps(
                [{ type: 'node.setStyle', owner, nodeId: node.id, partId, scope, property, value }],
                styleLabel(state, property, refTo(owner, node.id), placedDef?.parts[partId]?.label, value),
                styleKey(property, `${def.id}:${node.id}:${partId}:${scope}:${property}`, value, opts),
                expectedRevision
              )
            )
          }
        />
      )}
      {node.kind === 'repeat' || node.kind === 'slot' ? (
        <UnstyledStructure
          node={node}
          id="def-style"
          stored={node.styles != null || structuralLooks(def, node.id).length > 0}
          onClear={() => void applyOps(structuralResets(def, owner, node.id), forLabel(state, 'Clear styles', refTo(owner, node.id)))}
        />
      ) : (
        <Section
          title="Style"
          id="def-style"
          level={LEVEL}
          scope={[
            // Who a style change reaches (#6873): an option's own placements, or every placement on the base design.
            look ? lookWords : axesOf(def).length ? 'Base design' : '',
            repeated ? `${look ? 'every' : 'Every'} ${itemWord ?? 'item'}` : '',
            look ? '' : axesOf(def).length ? baseWords : placements
          ]
            .filter(Boolean)
            .join(', ')}
        >
          <StyleTargetField
            def={def}
            target={look}
            previewOver={previewOver}
            disabledReason={lookable ? undefined : 'A look styles the elements inside this, not this itself.'}
          />
          {look ? (
            <>
              {inspecting && !studio && (
                <div className="contract-preview" aria-label={`${def.name} with ${lookOption!.label}`}>
                  <LivePreview
                    spec={{ definitionId: def.id, variants: { [look.axis]: look.variant } }}
                    label={lookOption!.label}
                    maxH={180}
                    fallback={<span className="faint insp-note">{def.name}</span>}
                  />
                </div>
              )}
              <StyleControls
                spacingHints
                key={`${look.axis}:${look.variant}`}
                ownStates={ownStatesOf(node)}
                styles={lookOption!.styles?.[node.id]}
                inherited={lookInherited}
                layers={lookLayers}
                previewOver={previewOver}
                overriddenOn={overriddenOn}
                wideColumns
                tokens={tokens}
                allowed={
                  node.kind === 'instance'
                    ? withRadiusCorners(placedDef?.parts.root?.styleControls ?? styleSetFor(node) ?? []).filter((c) => c !== 'parallax')
                    : styleSetFor(node)
                }
                textElement={node.kind === 'text'}
                gridChild={gridChild}
                gridAreas={gridAreas}
                gridParent={gridParent}
                orderedChild={orderedChild}
                grouped={inGroupAt(state, owner, node.id)}
                properties={followable}
                onNewProperty={canAddProperty ? followNew(look) : undefined}
                onSet={savedInLane(
                  JSON.stringify(['def', def.id, node.id, look.axis, look.variant]),
                  scope,
                  (property, value, expectedRevision, inState, opts) =>
                    commitOps(
                      [
                        {
                          type: 'node.setStyle',
                          owner,
                          nodeId: node.id,
                          variant: look.variant,
                          axis: look.axis,
                          ...styleAt(scope, inState),
                          property,
                          value
                        }
                      ],
                      `${value === null ? 'Reset' : 'Set'} ${styleWords(property)}${inState ? ` ${STATE_WORDS[inState]}` : ''} for the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`,
                      styleKey(
                        property,
                        `${def.id}:${node.id}:${look.axis}:${look.variant}:${styleScopeKey(scope, inState)}:${property}`,
                        value,
                        opts
                      ),
                      expectedRevision
                    )
                )}
                onSetMany={(changes, doing) =>
                  commitOps(
                    changes.map((change) => ({
                      type: 'node.setStyle' as const,
                      owner,
                      nodeId: node.id,
                      variant: look.variant,
                      axis: look.axis,
                      scope,
                      ...change
                    })),
                    `${doing} for the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, variant: look.variant, axis: look.axis }, sc, states),
                    states?.length
                      ? `${resetWords('', states)} of the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`
                      : `Clear the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`
                  )
                }
                resetLabel={`Clear the ${lookOption!.label} look here`}
                target={`the ${lookOption!.label} look of this element`}
              />
            </>
          ) : node.kind === 'instance' ? (
            <StyleControls
              spacingHints
              styles={node.overrides?.root}
              inherited={
                placedDef?.kind === 'managed' && placedDef.tree
                  ? designStyles(
                      placedDef,
                      placedDef.parts.root?.nodeId ?? placedDef.tree.rootIds[0],
                      startingVariants(node.variants, stateShown)
                    )
                  : undefined
              }
              wideColumns
              tokens={tokens}
              allowed={(placedDef && partStyleControls(placedDef, 'root')) ?? styleSetFor(node)}
              gridChild={gridChild}
              gridAreas={gridAreas}
              gridParent={gridParent}
              orderedChild={orderedChild}
              grouped={inGroupAt(state, owner, node.id)}
              layers={
                placedDef?.kind === 'managed' && placedDef.tree
                  ? designLayers(
                      placedDef,
                      placedDef.parts.root?.nodeId ?? placedDef.tree.rootIds[0],
                      startingVariants(node.variants, stateShown)
                    )
                  : undefined
              }
              hoverPresets={presetsAt(state, owner, node, node.overrides?.root, 'root')}
              onSet={savedInLane(
                JSON.stringify(['def', def.id, node.id, 'root']),
                scope,
                (property, value, expectedRevision, inState, opts) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: node.id, partId: 'root', ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, refTo(owner, node.id), undefined, value, inState),
                    styleKey(property, `${def.id}:${node.id}:root:${styleScopeKey(scope, inState)}:${property}`, value, opts),
                    expectedRevision
                  )
              )}
              onSetMany={(changes, doing) =>
                commitOps(
                  changes.map((change) => ({
                    type: 'node.setStyle' as const,
                    owner,
                    nodeId: node.id,
                    partId: 'root',
                    scope,
                    ...change
                  })),
                  forLabel(state, doing, refTo(owner, node.id))
                )
              }
              onReset={(sc, states) =>
                void applyOps(
                  styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: 'root' }, sc, states),
                  forLabel(state, resetWords('Reset overrides', states), refTo(owner, node.id))
                )
              }
              target={`the ${(node.name ?? placedDef?.name ?? 'component').toLowerCase()} itself`}
            />
          ) : (
            <StyleControls
              spacingHints
              layoutActions={node.kind === 'element' && ownRef && !several ? layoutItems(getState().snapshot, ownRef) : undefined}
              styles={changed}
              inherited={original}
              previewOver={previewOver}
              overriddenOn={overriddenOn}
              start={original ? undefined : node.startStyles}
              designSizesWin
              stored={node.styles}
              tokens={tokens}
              allowed={styleSetFor(node)}
              textElement={node.kind === 'text'}
              ownStates={ownStatesOf(node)}
              gridChild={gridChild}
              gridAreas={gridAreas}
              gridParent={gridParent}
              orderedChild={orderedChild}
              grouped={inGroupAt(state, owner, node.id)}
              image={defImage}
              hoverPresets={presetsAt(state, owner, node, node.styles)}
              properties={followable}
              onNewProperty={canAddProperty ? followNew() : undefined}
              onSet={savedInLane(JSON.stringify(['def', def.id, node.id]), scope, (property, value, expectedRevision, inState, opts) => {
                // Resetting a value restores the original design's value, when there is one.
                const restore = value === null ? original?.[styleScopeKey(scope, inState)]?.[property] : undefined;
                // A reset restores alone: only a value chosen brings edits with it.
                const along = styleChangesWith(owner, node.id, scope, property, value, inState);
                return commitOps(
                  [
                    { type: 'node.setStyle', owner, nodeId: node.id, ...styleAt(scope, inState), property, value: restore ?? value },
                    ...along.ops
                  ],
                  styleLabel(state, property, refTo(owner, node.id), undefined, restore ?? value, inState),
                  along.ops.length
                    ? undefined
                    : styleKey(property, `${def.id}:${node.id}:${styleScopeKey(scope, inState)}:${property}`, restore ?? value, opts),
                  expectedRevision ?? along.revision
                );
              })}
              onSetMany={(changes, doing) =>
                commitOps(
                  changes.map((change) => ({ type: 'node.setStyle' as const, owner, nodeId: node.id, scope, ...change })),
                  forLabel(state, doing, refTo(owner, node.id))
                )
              }
              onReset={
                original
                  ? (only, states) => {
                      const ops: EditOperation[] = [];
                      // A size restores its resting style and its states; without one, every rule that changed. With
                      // states, only their rules.
                      for (const key of Object.keys(changed ?? {}) as Array<keyof ResponsiveStyles>) {
                        const at = parseStyleScopeKey(key);
                        if (!at || (only && at.scope !== only) || (states?.length && !(at.state && states.includes(at.state)))) continue;
                        for (const prop of Object.keys(changed?.[key] ?? {}))
                          ops.push({
                            type: 'node.setStyle',
                            owner,
                            nodeId: node.id,
                            scope: at.scope,
                            ...(at.state ? { state: at.state } : {}),
                            property: prop,
                            value: (original[key]?.[prop] ?? null) as StyleValue | null
                          });
                      }
                      if (ops.length)
                        void applyOps(
                          ops,
                          forLabel(state, states?.length ? resetWords('', states) : 'Restore the design’s styles', refTo(owner, node.id))
                        );
                    }
                  : (sc, states) =>
                      void applyOps(
                        styleResets({ type: 'node.resetStyles', owner, nodeId: node.id }, sc, states),
                        forLabel(state, resetWords('Clear styles', states), refTo(owner, node.id))
                      )
              }
              resetLabel={original ? 'Restore original design' : node.startStyles ? undefined : 'Clear styles on this element'}
            />
          )}
        </Section>
      )}
    </>
  );
}
