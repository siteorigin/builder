/**
 * What each edit operation is, in one table every caller derives its own sets from (#4611): the document it works on,
 * whether it changes shape or values, whether it reorders the pages, how locked nodes hold against it, and which AI runs
 * limited to a page or a collection's layout are offered it. Typed over every operation, so a new operation in
 * shared/ops.ts does not compile until it is classified here. Who may reach what (agent/scope.ts OP_REACH) and Content
 * mode's payload-sensitive rules (pipeline/content-mode.ts) stay their own.
 */
import type { EditOperation, OperationType } from './ops';

/** The part of the project an operation works on. */
export type OperationDomain =
  /** The pages: which there are, their settings, addresses and order. */
  | 'page'
  /** The links of the shared header's menu and the site's redirects. */
  | 'navigation'
  /** The sections and elements of a page, the shared header and footer, a component's design or a collection's layout. */
  | 'tree'
  /** Components' designs, contracts and code. */
  | 'component'
  /** Site styles and the theme. */
  | 'design'
  /** The site's own settings and authors. */
  | 'site'
  /** The project's brief, handover, health rules and to-do list: never part of the exported site's pages. */
  | 'project'
  | 'asset'
  | 'collection'
  | 'entry'
  /** External data sources. */
  | 'source'
  /** The Shopify connection and the storefront. */
  | 'commerce';

/**
 * - structural: changes which of the project's things there are, where they sit, or how they are addressed: adds,
 *   removes, moves, duplicates or replaces a page, node, component, token, asset, collection, term, entry, author, task
 *   or redirect, changes a component's contract, or changes a public address (a page's, an entry's, an archive's, a
 *   redirect's, the site's own).
 * - content: changes the values and settings one existing thing holds, a list- or table-shaped value (a placement's
 *   list items, a table's rows) and a file swapped under the same asset included.
 */
export type OperationKind = 'structural' | 'content';

/**
 * Whether applying an operation keeps each page's subpages together in the pages' order (#2716), before and after it:
 * always (every page operation, which can move a page or rebuild a header menu that follows the pages), never, or only
 * when it sets a page's `route`. A page's other settings never move it.
 */
export type PageOrderPolicy = 'always' | 'never' | 'route';

/**
 * How locked nodes (#2404) hold against an operation, beyond the direct check every operation gets (engine/locks.ts
 * refuseLocked):
 * - guarded: it may not change a locked node in any way, not even as a consequence of what it does elsewhere, unless it
 *   edits a component's own design (engine/locks.ts lockedViews), which reaches every placement.
 * - site-wide: a change the whole site takes (site styles, the theme, the library, components' designs and the site's
 *   own details), which reaches locked nodes too; so does locking or unlocking one.
 */
export type LockPolicy = 'guarded' | 'site-wide';

/**
 * Whether an AI run limited to one page, or to a collection's layout, may be offered an operation: not at all, only on a
 * model with room for every operation, or on a small model's focused run as well. The run's own filters (agent/tools.ts
 * offeredOperations: operations the assistant never sends, Developer mode, contract edits) can still leave it out.
 */
export type RunAccess = 'none' | 'full' | 'focused';

export interface OperationPolicy {
  domain: OperationDomain;
  kind: OperationKind;
  pageOrder: PageOrderPolicy;
  locks: LockPolicy;
  /** A run limited to one page (agent/tools.ts PAGE_OPERATIONS). */
  pageRun: RunAccess;
  /** A run limited to a collection's layout (agent/tools.ts LAYOUT_OPERATIONS, #679). */
  layoutRun: RunAccess;
}

export const OPERATION_POLICY: Record<EditOperation['type'], OperationPolicy> = {
  'page.create': { domain: 'page', kind: 'structural', pageOrder: 'always', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'page.update': { domain: 'page', kind: 'structural', pageOrder: 'route', locks: 'guarded', pageRun: 'focused', layoutRun: 'none' },
  'page.duplicate': { domain: 'page', kind: 'structural', pageOrder: 'always', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'page.reorder': { domain: 'page', kind: 'structural', pageOrder: 'always', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'page.remove': { domain: 'page', kind: 'structural', pageOrder: 'always', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'page.setHeaderMenu': {
    domain: 'navigation',
    kind: 'content',
    pageOrder: 'always',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'page.setHome': { domain: 'page', kind: 'structural', pageOrder: 'always', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'node.insert': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'pattern.insert': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'theme.applyVariation': {
    domain: 'design',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'node.remove': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'focused', layoutRun: 'focused' },
  'node.removeKeepContent': {
    domain: 'tree',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'focused',
    layoutRun: 'full'
  },
  'node.move': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'focused', layoutRun: 'focused' },
  'node.wrap': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.unwrap': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.duplicate': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.copy': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'none' },
  'node.paste': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'node.rename': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.setLocked': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'node.setStyle': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'node.resetStyles': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.setStylePresets': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.setHoverPreset': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'node.setScrollMotion': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.setContent': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'node.setBinding': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'node.setRepeatSource': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'node.setStateAction': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.setProp': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'focused' },
  'instance.resetProp': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.setListSource': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.setChoiceSource': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.listInsert': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.listRemove': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.listMove': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.editTable': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.setVariant': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'full', layoutRun: 'full' },
  'instance.swapComponent': {
    domain: 'tree',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'full',
    layoutRun: 'full'
  },
  'token.set': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.setColorScheme': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.setMotion': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.setFontDisplay': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.setElementDefault': {
    domain: 'design',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'token.resetAll': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.create': { domain: 'design', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.rename': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.remove': { domain: 'design', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.replace': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.applyPreset': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'token.applyColorScheme': {
    domain: 'design',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'stylePreset.create': {
    domain: 'design',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'stylePreset.setStyle': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'stylePreset.rename': { domain: 'design', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'stylePreset.remove': {
    domain: 'design',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'site.update': { domain: 'site', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'redirect.add': { domain: 'navigation', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'redirect.update': { domain: 'navigation', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'shell.localize': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'shell.unlocalize': { domain: 'tree', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'redirect.remove': { domain: 'navigation', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'brief.update': { domain: 'project', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'handover.update': { domain: 'project', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'health.setRule': { domain: 'project', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'task.add': { domain: 'project', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'task.update': { domain: 'project', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'task.setDone': { domain: 'project', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'task.move': { domain: 'project', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'task.remove': { domain: 'project', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'task.clearCompleted': {
    domain: 'project',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'wordpressMigration.record': {
    domain: 'project',
    kind: 'content',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'wordpressMigration.manage': {
    domain: 'project',
    kind: 'content',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'wordpressMigration.resolve': {
    domain: 'project',
    kind: 'content',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'author.create': { domain: 'site', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'author.update': { domain: 'site', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'author.remove': { domain: 'site', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'storefront.customize': {
    domain: 'commerce',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.create': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.upsert': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.createFromNode': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.makeUnique': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.detachInstance': {
    domain: 'tree',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'full',
    layoutRun: 'none'
  },
  'component.duplicate': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.rename': { domain: 'component', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'component.setInsertAs': {
    domain: 'component',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.fork': { domain: 'component', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'component.convertToCode': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.createCode': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.updateSource': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.remove': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.import': { domain: 'component', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'component.setPropSchema': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removePropSchema': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.orderProperties': {
    domain: 'component',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setPropDefault': {
    domain: 'component',
    kind: 'content',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setState': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removeState': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setPart': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removePart': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setPartVariable': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removePartVariable': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setVariant': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removeVariant': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.setSlot': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.removeSlot': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'component.containerToSlot': {
    domain: 'component',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'theme.apply': { domain: 'design', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'theme.refresh': { domain: 'design', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'collection.create': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  // A collection's settings and a term's name are the site's (a renamed term keeps every list choosing what it chose).
  'collection.update': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'collection.remove': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'collection.createTerm': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'collection.renameTerm': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'site-wide',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'collection.removeTerm': {
    domain: 'collection',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'entry.create': { domain: 'entry', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'entry.update': { domain: 'entry', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'entry.reorder': { domain: 'entry', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'entry.remove': { domain: 'entry', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'source.upsert': { domain: 'source', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'source.remove': { domain: 'source', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'shopify.connect': { domain: 'commerce', kind: 'structural', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'shopify.disconnect': {
    domain: 'commerce',
    kind: 'structural',
    pageOrder: 'never',
    locks: 'guarded',
    pageRun: 'none',
    layoutRun: 'none'
  },
  'shopify.remapBinding': { domain: 'tree', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' },
  'asset.add': { domain: 'asset', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.update': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.remove': { domain: 'asset', kind: 'structural', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.replace': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.relink': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.edit': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.convert': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'site-wide', pageRun: 'none', layoutRun: 'none' },
  'asset.fillAlt': { domain: 'asset', kind: 'content', pageOrder: 'never', locks: 'guarded', pageRun: 'none', layoutRun: 'none' }
};

/** An operation's policy, or undefined for a type that is not an operation (an unvalidated payload). */
export const operationPolicy = (type: string): OperationPolicy | undefined =>
  Object.hasOwn(OPERATION_POLICY, type) ? OPERATION_POLICY[type as OperationType] : undefined;

/** The operations whose policy matches. */
export const operationsWhere = (match: (policy: OperationPolicy) => boolean): Set<OperationType> =>
  new Set((Object.keys(OPERATION_POLICY) as OperationType[]).filter((t) => match(OPERATION_POLICY[t])));

/** Whether applying this operation keeps each page's subpages together in the pages' order (#2716). */
export function ordersPages(op: EditOperation): boolean {
  const order = operationPolicy(op.type)?.pageOrder;
  return order === 'always' || (order === 'route' && 'route' in op && op.route !== undefined);
}
