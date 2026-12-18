/**
 * The edit operations apply_operations offers: what no run is offered, and the sets a page, a layout, a component or a
 * group of work narrows them to.
 */
import { z } from 'zod';
import type { ProjectState } from '@shared/types';
import {
  type EditOperation,
  CODE_PROPERTIES_HELP,
  LAYOUT_BINDING,
  MODEL_BINDING,
  OPERATION_SCHEMAS,
  PROP_DEFAULT_VALUE,
  type OperationType
} from '@shared/ops';
import { CODE_OPERATIONS, developerModeReason } from '@pipeline/developer-mode';
import { operationsWhere } from '@shared/operation-policy';

/** Operations the assistant never sends: images and component packages are added only by the verified importer,
 *  a theme update one component at a time through update_theme_component, and pastes come from the editor's own Copy. A collection is shaped with define_collection, its entries written with upsert_collection_entry and shown with connect_collection_list: a run reaches collections only through them. */
const NEVER_OFFERED = new Set<OperationType>([
  // A whole design in one call reaches the assistant through a tool of its own, never as a raw operation.
  'component.upsert',
  // So does a code component's source: apply_source_patch, bound to the revision and hash read_source returned.
  'component.updateSource',
  'asset.add',
  'asset.relink',
  'asset.edit',
  'asset.convert',
  // Alt text a bulk run wrote and the author accepted in its review (#4266): the editor's own.
  'asset.fillAlt',
  'component.import',
  'theme.refresh',
  'node.paste',
  // A lock is the author's (#2404): the assistant leaves locked content as it is, and never unlocks it.
  'node.setLocked',
  // The site's motion style is set with the rest of the site's styles, through update_site_brand (#3499).
  'token.setMotion',
  // Scroll motion (#5051) is offered only for one eligible selected container (selectionTakesScrollMotion), through the
  // run's tools; every other run, layouts included, never sees it.
  'node.setScrollMotion',
  // How a font loads for visitors is the author's to choose in Site styles (#4528).
  'token.setFontDisplay',
  // The site's element defaults are the author's to set in Site styles > Elements (#5386).
  'token.setElementDefault',
  // Saved styles come from the author's own library on this computer (#5312), applied from Site styles.
  'token.applyPreset',
  // The author's own color schemes are kept in that library too (#5601), and chosen from Style variations.
  'token.applyColorScheme',
  'collection.create',
  'collection.update',
  'collection.remove',
  'collection.createTerm',
  'collection.renameTerm',
  'collection.removeTerm',
  'entry.create',
  'entry.update',
  'entry.reorder',
  'entry.remove',
  // A list or loop is connected to a collection with connect_collection_list, whose query a small model can send.
  'instance.setListSource',
  'node.setRepeatSource',
  // The project brief is the author's own (#518): a run changes it only with update_project_brief, offered when the
  // author asks (#1407), and session.apply refuses any other brief change from a run.
  'brief.update',
  // The handover note (#2406) is the author's word to whoever the project goes to: the editor's alone.
  'handover.update',
  // Project health's rules (#4553) are the team's choice of what to be told about: the editor's alone.
  'health.setRule',
  // What a WordPress import found (#5770) is recorded by the import, and the scorecard put away in the editor alone.
  'wordpressMigration.record',
  'wordpressMigration.manage',
  'wordpressMigration.resolve',
  // The project's to-do list is the author's (#1927): a run changes it only with update_project_tasks, offered when the
  // author asks (#1928), and session.apply refuses any other task change from a run.
  'task.add',
  'task.update',
  'task.setDone',
  'task.move',
  'task.remove',
  'task.clearCompleted',
  // The site's author directory (#4325) is changed with update_site_authors, and renamed by replace_site_text (#4332).
  'author.create',
  'author.update',
  'author.remove',
  // So are external sources' settings (#676).
  'source.upsert',
  'source.remove',
  // And the site's Shopify connection (#3218), saved only once Site settings > Shopify has tested the store.
  'shopify.connect',
  'shopify.disconnect',
  'shopify.remapBinding'
]);

/** Whether an operation creates or copies code: a code operation, or a copy of a code component (as the editor checks). */
export const copiesCode = (state: ProjectState, op: EditOperation): boolean => developerModeReason(state, op) !== null;
/** Editing a component's own contract. Rarely needed, so left out of the schema unless the run can use it. */
const DEFINITION_OPERATIONS = new Set<OperationType>([
  'node.setBinding',
  'component.setPropSchema',
  'component.removePropSchema',
  'component.setPropDefault',
  'component.setPart',
  'component.removePart',
  'component.setPartVariable',
  'component.removePartVariable',
  'component.setVariant',
  'component.removeVariant',
  'component.setSlot',
  'component.removeSlot',
  'component.containerToSlot',
  'component.setState',
  'component.removeState',
  'node.setStateAction',
  // The order placements list its properties in, and where Insert puts a new placement (#1980): the design and its
  // bindings stay as they are.
  'component.orderProperties',
  'component.setInsertAs'
]);

/**
 * What a run limited to one page can do with operations: change its sections and their content (a copy may come from
 * anywhere), its own settings, and detach a placement on it. scope.ts decides what each one may reach.
 */
export const PAGE_OPERATIONS = operationsWhere((p) => p.pageRun !== 'none');
/**
 * A small model's page run: the page tool builds sections, and these remove one by its ID (whole, or keeping what it
 * holds) or reorder it, and set the page's own settings.
 */
export const FOCUSED_PAGE_OPERATIONS = operationsWhere((p) => p.pageRun === 'focused');

/**
 * What a run limited to a collection's layout can do with operations (#679): its sections and elements, their content,
 * styles and bindings to the entry, and the placements in it. Nothing reaches a page, the shared header and footer, a
 * component's design or the collection's entries. A copy and a detached placement are left out: the engine does those
 * only on a page.
 */
export const LAYOUT_OPERATIONS = operationsWhere((p) => p.layoutRun !== 'none');
/** A small model's layout run: the few that build and bind it one element at a time. */
export const FOCUSED_LAYOUT_OPERATIONS = operationsWhere((p) => p.layoutRun === 'focused');
/** A small model's run about layers selected together (#2064): their content, styles, placements and lists, each named by its ID. */
export const FOCUSED_GROUP_OPERATIONS = new Set<OperationType>([
  'node.setContent',
  'node.setStyle',
  'node.setHoverPreset',
  'node.rename',
  'node.insert',
  'node.remove',
  'node.move',
  'instance.setProp',
  'instance.setVariant',
  'instance.listInsert',
  'instance.listRemove',
  'instance.listMove'
]);

/** What building a new component takes: making it, its design, its contract and its placement. */
export const COMPONENT_BUILD_OPERATIONS = new Set<OperationType>([
  'component.create',
  'component.createCode',
  'component.rename',
  'component.setPropSchema',
  'component.removePropSchema',
  'component.setPropDefault',
  'component.setPart',
  'component.removePart',
  'component.setPartVariable',
  'component.removePartVariable',
  'component.setVariant',
  'component.removeVariant',
  'component.setSlot',
  'component.removeSlot',
  'component.setState',
  'component.removeState',
  'node.setStateAction',
  'node.insert',
  'node.remove',
  'node.removeKeepContent',
  'node.move',
  'node.wrap',
  'node.unwrap',
  'node.duplicate',
  'node.rename',
  'node.setStyle',
  'node.resetStyles',
  'node.setHoverPreset',
  'node.setContent',
  'node.setBinding'
]);

/** The layout controls a code component's own run declares beside its source (#6333). */
export const LAYOUT_CONTROL_OPERATIONS = new Set<OperationType>(['component.setPartVariable', 'component.removePartVariable']);

/**
 * The operation union the model is shown for a run; the app still checks every operation it receives. `only` narrows it.
 * `layout`: a run limited to a collection's layout binds its elements there: to the entry its page is for (`entry`, the
 * entry layout) or to a loop's row alone (`row`, the index layout). `focused`: a focused run (a small window or a
 * grammar), whose component.createCode leaves out how code draws a table (CODE_TABLE_HELP).
 */
export function offeredOperations(
  codeEnabled: boolean,
  definitionOps: boolean,
  only?: ReadonlySet<OperationType>,
  layout?: 'entry' | 'row',
  ownerless = false,
  focused = false,
  scrollMotion = false
) {
  const schemas = (Object.keys(OPERATION_SCHEMAS) as OperationType[])
    .filter(
      (t) =>
        (!NEVER_OFFERED.has(t) || (scrollMotion && t === 'node.setScrollMotion')) &&
        (codeEnabled || !CODE_OPERATIONS.has(t)) &&
        (definitionOps || !DEFINITION_OPERATIONS.has(t) || (layout && t === 'node.setBinding')) &&
        (!only || only.has(t))
    )
    .map((t) =>
      t === 'page.create'
        ? OPERATION_SCHEMAS[t].omit({ pageId: true, liveAddress: true })
        : t === 'redirect.add'
          ? OPERATION_SCHEMAS[t].omit({ oldUrl: true })
          : t === 'node.insert'
            ? OPERATION_SCHEMAS[t].omit({ newNodeId: true, startStyles: true, samplePrices: true })
            : t === 'instance.setProp'
              ? OPERATION_SCHEMAS[t].omit({ samplePrices: true })
              : t === 'node.duplicate'
                ? OPERATION_SCHEMAS[t].omit({ index: true, newNodeId: true })
                : t === 'shell.localize'
                  ? OPERATION_SCHEMAS[t].omit({ newNodeIds: true })
                  : t === 'component.create'
                    ? OPERATION_SCHEMAS[t].omit({ definitionId: true })
                    : t === 'component.createCode' && focused
                      ? OPERATION_SCHEMAS[t].extend({ properties: OPERATION_SCHEMAS[t].shape.properties.describe(CODE_PROPERTIES_HELP) })
                      : t === 'asset.replace'
                        ? OPERATION_SCHEMAS[t].omit({ keepAlt: true, uses: true })
                        : t === 'asset.update'
                          ? // Whether AI's alt text is checked is the author's word, from Assets (#4263).
                            OPERATION_SCHEMAS[t].omit({ altSuggestionUnchecked: true })
                          : t === 'instance.swapComponent'
                            ? // Content a new design has no place for is let go only by the author, from the preview in the Inspector.
                              OPERATION_SCHEMAS[t].omit({ allowDrops: true })
                            : t === 'site.update'
                              ? // A recovery link's label alone is the editor's field-by-field save; the model sends the list whole.
                                // The site's password is the author's alone, set in Site visibility (#2618).
                                // A detail changed on a page is taken to the rest of the site by the author's answer alone (#6839).
                                OPERATION_SCHEMAS[t].omit({ notFoundLinkText: true, password: true, adoptDetail: true })
                              : t === 'page.update'
                                ? // A run limited to a page changes its own settings: a new route or translation reaches other pages.
                                  // Marking a translation up to date is the author's word that it was checked (#2127).
                                  // Only a posts import knows a page was live at its address on another website.
                                  OPERATION_SCHEMAS[t].omit({
                                    translationUpToDate: true,
                                    liveAddress: true,
                                    // Pointing links elsewhere as a page becomes a draft is the author's choice in Make draft (#6928).
                                    linksTo: true,
                                    dropMenuItems: true,
                                    ...(only ? { route: true, linkTranslationTo: true } : {})
                                  })
                                : t === 'page.duplicate'
                                  ? // A version in another language is made from the editor (#4164); the model copies, then sets language and link.
                                    OPERATION_SCHEMAS[t].omit({ translation: true })
                                  : t === 'node.setBinding'
                                    ? OPERATION_SCHEMAS[t].extend({ binding: layout === 'entry' ? LAYOUT_BINDING : MODEL_BINDING })
                                    : t === 'component.setPropDefault'
                                      ? // A table default's grid steps are the editor's; the model sends the new default whole.
                                        OPERATION_SCHEMAS[t].omit({ tableEdit: true }).extend({ value: PROP_DEFAULT_VALUE })
                                      : OPERATION_SCHEMAS[t]
    )
    // The layout tool names its layout once, for every operation it sends.
    .map((o) => (ownerless && 'owner' in (o as z.ZodObject).shape ? (o as z.ZodObject).omit({ owner: true }) : o));
  return z.discriminatedUnion(
    'type',
    schemas as unknown as [z.ZodObject<{ type: z.ZodLiteral<string> }>, ...z.ZodObject<{ type: z.ZodLiteral<string> }>[]]
  );
}

/** The operations the layout tool sends to a collection's layout (#1408): a layout run's own, as the model is offered them. */
export const SITE_LAYOUT_TYPES = new Set<OperationType>([...LAYOUT_OPERATIONS].filter((t) => !NEVER_OFFERED.has(t)));
