import { MEASURE_AT_ONCE } from '@shared/measuring-frame';
import type { ChatCheck } from '@shared/api';
import {
  linkedGroup,
  pageDirection,
  pageLanguage,
  siteDirection,
  siteLanguage,
  translationMembers,
  translationPeers
} from '@shared/languages';
import { pageShowing, pagesShowing as partPages, showsPart, type ShellPart } from '@shared/page-shell';
import { codeImports } from '@engine/code-imports';
import { shellLanguageMark, shellLanguages, shellMarkFor, shellMarkOf } from '@shared/shell-languages';
import type { EditOperation, OperationType } from '@shared/ops';
import { presetForWidth, scopeForWidth } from '@shared/styles';
import type { ProjectState } from '@shared/types';
import { allTrees, placementCounts, shellMenu } from '@engine/tree';
import { changedDetailOwners, namedDetails } from '@engine/business-details';
import { patchIdentity } from '@shared/site-identity';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { TAGLINE_PROP, followsSiteDescription, taglinePlacements } from '@shared/site-name';
import { named } from './completeness';
import { viewportWords, type Viewport } from './report';
import { isNotFoundTextKey } from '@shared/visitor-text';
import { POSTS_COLLECTION_ID, hasArchivePages, hasDetailPages, isDraftEntry, siteEntries } from '@shared/collections';
import { sampleEntry } from '@shared/inspect-target';
import { archivePages, collectionIndexRoutes, isIndexArchive } from '@shared/archives';

/**
 * The preview check a changed run passes before it may finish (#742). The application, not the model, measures the
 * pages the run changed in the live preview, and sends what the run broke back to the model. Only problems the run
 * brought in count, so each page is also measured as it was before the run first reached it.
 */

/** Most pages a change every page shows is checked on besides the pages the run changed; the card says the rest were not. */
export const MAX_SAMPLED_PAGES = 4;

/** A gate that lets at most `limit` pieces of work run at once, the rest starting in the order they asked. */
export function slots(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = Math.max(1, limit);
  const waiting: Array<() => void> = [];
  return async (work) => {
    if (free > 0) free--;
    else await new Promise<void>((r) => waiting.push(r));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

/** `work` on each item, at most `limit` at a time, started in order; the results in the items' order. */
export async function inTurns<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}

/** The widths checks run at, narrowest first. */
export const WIDTH_ORDER: readonly Viewport[] = ['phone', 'tablet', 'desktop', 'wide'];

/**
 * What each operation can change of what a page shows:
 * - none: nothing a page shows (search and sharing details, settings, redirects, names in the editor, the order of
 *   lists in the editor, definitions not placed yet).
 * - owner: the page that owns the node it edits; the shared header or footer, or a placed component's design, reaches
 *   every page, and a collection's layout its posts.
 * - shared: what every page can show (site styles, the theme, a placed component's contract or code, the pages themselves).
 * - lists: what post feeds on pages show: their entries, terms and settings. Earlier page checks stop vouching for the
 *   pages, but nothing is measured for it.
 * - fields: depends on which fields it sets (see fieldsReach).
 * Typed over every operation, so a new operation does not compile until it is classified here.
 */
type Look = 'none' | 'owner' | 'shared' | 'lists' | 'fields';

const LOOK: Record<OperationType, Look> = {
  'page.create': 'fields',
  'page.update': 'fields',
  'page.duplicate': 'fields',
  'page.reorder': 'none',
  // Navigation and page lists elsewhere lose the page, or change where Home's links lead.
  'page.remove': 'shared',
  'page.setHeaderMenu': 'shared',
  'page.setHome': 'shared',
  'redirect.add': 'none',
  'redirect.update': 'none',
  'redirect.remove': 'none',
  // What every page in a language shows around its content: one of those pages is checked (fieldsReach).
  'shell.localize': 'fields',
  'shell.unlocalize': 'fields',
  'node.insert': 'owner',
  'pattern.insert': 'owner',
  'node.remove': 'owner',
  'node.removeKeepContent': 'owner',
  'node.move': 'owner',
  'node.wrap': 'owner',
  'node.unwrap': 'owner',
  'node.duplicate': 'owner',
  'node.copy': 'owner',
  'node.paste': 'owner',
  'node.rename': 'none',
  'node.setLocked': 'none',
  'node.setStyle': 'owner',
  'node.resetStyles': 'owner',
  'node.setStylePresets': 'owner',
  'node.setHoverPreset': 'owner',
  'node.setScrollMotion': 'owner',
  'node.setContent': 'owner',
  'node.setBinding': 'owner',
  'node.setStateAction': 'owner',
  'instance.setProp': 'owner',
  'instance.resetProp': 'owner',
  'instance.setListSource': 'owner',
  'instance.setChoiceSource': 'owner',
  'node.setRepeatSource': 'owner',
  'instance.listInsert': 'owner',
  'instance.listRemove': 'owner',
  'instance.listMove': 'owner',
  'instance.editTable': 'owner',
  'instance.setVariant': 'owner',
  'instance.swapComponent': 'owner',
  'token.set': 'shared',
  'token.setColorScheme': 'shared',
  'token.setMotion': 'shared',
  'token.setFontDisplay': 'shared',
  'token.setElementDefault': 'shared',
  'token.resetAll': 'shared',
  'token.create': 'shared',
  'token.rename': 'none',
  'token.remove': 'shared',
  'token.replace': 'shared',
  'token.applyPreset': 'shared',
  'token.applyColorScheme': 'shared',
  'stylePreset.create': 'none',
  'stylePreset.setStyle': 'shared',
  'stylePreset.rename': 'none',
  'stylePreset.remove': 'shared',
  'site.update': 'fields',
  'brief.update': 'none',
  'handover.update': 'none',
  'health.setRule': 'none',
  'wordpressMigration.record': 'none',
  'wordpressMigration.manage': 'none',
  'wordpressMigration.resolve': 'none',
  'task.add': 'none',
  'task.update': 'none',
  'task.setDone': 'none',
  'task.move': 'none',
  'task.remove': 'none',
  'task.clearCompleted': 'none',
  'author.create': 'none',
  'author.update': 'none',
  'author.remove': 'none',
  'storefront.customize': 'none',
  'component.create': 'none',
  'component.upsert': 'shared',
  'component.createFromNode': 'owner',
  'component.makeUnique': 'owner',
  'component.detachInstance': 'owner',
  'component.duplicate': 'none',
  'component.rename': 'none',
  'component.setInsertAs': 'none',
  'component.fork': 'none',
  'component.convertToCode': 'owner',
  'component.createCode': 'none',
  'component.updateSource': 'shared',
  'component.remove': 'none',
  'component.import': 'none',
  'component.setPropSchema': 'shared',
  'component.removePropSchema': 'shared',
  'component.orderProperties': 'none',
  'component.setPropDefault': 'shared',
  'component.setPart': 'shared',
  'component.removePart': 'shared',
  'component.setPartVariable': 'shared',
  'component.removePartVariable': 'shared',
  'component.setVariant': 'shared',
  'component.removeVariant': 'shared',
  'component.setSlot': 'shared',
  'component.removeSlot': 'shared',
  // The design's container becomes a slot and every placement gets its children, or loses them.
  'component.containerToSlot': 'shared',
  'component.setState': 'shared',
  'component.removeState': 'shared',
  'theme.apply': 'shared',
  'theme.applyVariation': 'shared',
  'theme.refresh': 'shared',
  'asset.add': 'none',
  'asset.update': 'fields',
  'asset.remove': 'none',
  'asset.replace': 'shared',
  'asset.relink': 'none',
  'asset.edit': 'none',
  'asset.convert': 'none',
  // A use's alt text changes nothing a preview shows.
  'asset.fillAlt': 'none',
  'collection.create': 'fields',
  'collection.update': 'lists',
  'collection.remove': 'lists',
  'collection.createTerm': 'lists',
  'collection.renameTerm': 'lists',
  'collection.removeTerm': 'lists',
  'entry.create': 'lists',
  'entry.update': 'lists',
  'entry.reorder': 'lists',
  'entry.remove': 'lists',
  // A source's settings change nothing a page shows until a sync writes its entries.
  'source.upsert': 'none',
  'source.remove': 'none',
  // A store connected, or changed, changes what every page's products and prices come from.
  'shopify.connect': 'shared',
  'shopify.disconnect': 'shared',
  'shopify.remapBinding': 'shared'
};

/** page.update fields only search engines, sharing previews and the editor read; a language counts once it turns the text. */
const PAGE_METADATA = new Set([
  'type',
  'pageId',
  'preferStaticHtml',
  'seoTitle',
  'socialTitle',
  'socialDescription',
  'noindex',
  'nofollow',
  'searchHidden',
  'canonical',
  'updatedAt',
  'structuredData',
  'linkTranslationTo',
  'language',
  'translationUpToDate'
]);
/** page.update fields page lists elsewhere show when a card follows the page (see page-teasers.ts). */
const PAGE_LISTED = new Set(['description', 'socialImage']);
/** page.update fields other pages show too: navigation and links to the page. */
const PAGE_ELSEWHERE = new Set(['title', 'route', 'navLabel']);
/** site.update fields every page shows: the site's name, what the site says itself (a language counts once it turns the text), its own CSS and the header's language switcher. */
const SITE_SHOWN = new Set(['name', 'visitorText', 'globalCss', 'languageSwitcher']);
/** site.update fields of the not-found page's ways on (its search box and recovery links), which no page check reaches. */
const NOT_FOUND = new Set(['notFoundSearch', 'notFoundLinks', 'notFoundLinkText']);

/**
 * What no page's check measures: a collection's entry pages (by its ID; one published entry's page is measured for
 * them, see PreviewCheck.plan), a collection's index pages (by its ID; its index is measured for them, #2850), and the
 * not-found page.
 */
export type Unreachable = `entries:${string}` | `index:${string}` | 'not-found';

/** What one batch changes of what pages show. */
export interface Reach {
  /** Pages whose own content, styles or settings it changed, including pages it created. */
  pages: Set<string>;
  /** Whether it changed something every page can show: the header or footer, site styles, the theme, a placed component. */
  shared: boolean;
  /**
   * Whether what it shared reaches past the placed components in `components`: the header or footer, site styles, the
   * theme, the site's settings. A change to placed components alone shows only on the pages that show them (#2834).
   */
  everywhere: boolean;
  /** Whether it changed what page lists and post feeds show, on whichever pages have them. */
  lists: boolean;
  /** Whether it set or reset styles for phone screens that show somewhere. */
  phone: boolean;
  /** Whether it set or reset styles for wide screens alone (1440px and over), which no other width shows. */
  wide: boolean;
  /** Placed components whose design, contract or code it changed: where they are placed is where that shows. */
  components: Set<string>;
  /** What it changed that no page check can measure. */
  unreachable: Set<Unreachable>;
}

/** Whether a style change is for one screen size: a scope, or a style map keyed by size ("phone", "phone:hover"). */
function sizeStyles(v: unknown, size: 'phone' | 'wide', depth = 0): boolean {
  if (!v || typeof v !== 'object' || depth > 16) return false;
  if (Array.isArray(v)) return v.some((x) => sizeStyles(x, size, depth + 1));
  for (const [k, x] of Object.entries(v)) {
    if (k === size || k.startsWith(`${size}:`) || (k === 'scope' && x === size)) return true;
    if (sizeStyles(x, size, depth + 1)) return true;
  }
  return false;
}

/** A reset without a size resets every size, phone included. */
const isPhoneScoped = (op: EditOperation) =>
  op.type === 'node.setStyle'
    ? op.scope === 'phone'
    : op.type === 'node.resetStyles'
      ? op.scope === 'phone' || op.scope === undefined
      : op.type.startsWith('component.') && LOOK[op.type] !== 'none' && sizeStyles(op, 'phone');

/** Styles set or reset for Wide alone: what they change shows at Wide desktop and no other preset width. */
const isWideScoped = (op: EditOperation) =>
  op.type === 'node.setStyle' || op.type === 'node.resetStyles' || op.type === 'node.setHoverPreset'
    ? op.scope === 'wide'
    : op.type.startsWith('component.') && LOOK[op.type] !== 'none' && sizeStyles(op, 'wide');

/** Whether the shared header's or footer's menu has a link to a collection's index. */
function shellLinksIndex(state: ProjectState, collectionId: string): boolean {
  return (['header', 'footer'] as const).some((part) => {
    const links = shellMenu(state, part)?.node.props.links;
    return (
      Array.isArray(links) &&
      links.some(
        (it) =>
          (it as { link?: { type?: unknown; target?: unknown } })?.link?.type === 'collection' &&
          (it as { link: { target?: unknown } }).link.target === collectionId
      )
    );
  });
}

/** Whether the shared header's or footer's menu links differ between two states. */
function shellMenusDiffer(a: ProjectState, b: ProjectState): boolean {
  return (['header', 'footer'] as const).some(
    (part) => JSON.stringify(shellMenu(a, part)?.node.props.links) !== JSON.stringify(shellMenu(b, part)?.node.props.links)
  );
}

/**
 * What a batch changes of what pages show, judged against `before`, the project it applies to. With `after`, the
 * state it led to, pages it created count as changed and pages it removed do not.
 */
export function visibleReach(ops: EditOperation[], before: ProjectState, after?: ProjectState): Reach {
  const reach: Reach = {
    pages: new Set(),
    shared: false,
    everywhere: false,
    lists: false,
    phone: false,
    wide: false,
    components: new Set(),
    unreachable: new Set()
  };
  // A component placed nowhere shows on no page yet: building one costs nothing until it is placed, which is a page edit.
  // Code can be imported by other code rather than placed, so a code component always counts.
  let counts: Record<string, number> | undefined;
  const placed = (definitionId: string) =>
    before.components[definitionId]?.kind === 'code' || ((counts ??= placementCounts(before))[definitionId] ?? 0) > 0;
  // A placed design shows where it is placed; code's own source can reach past that (global styles, what it imports).
  const changedComponent = (definitionId: string) => {
    reach.components.add(definitionId);
    if (before.components[definitionId]?.kind === 'code') reach.everywhere = true;
  };
  for (const op of ops) {
    // Phone styles count wherever they are written: a component styled for phones may be placed later in the run.
    if (isPhoneScoped(op)) reach.phone = true;
    // So do Wide's own, measured at Wide desktop.
    if (isWideScoped(op)) reach.wide = true;
    // A collection's index given its own layout, in place of the ready-made cards, is changed like an edit of it (#1408).
    // So is another ready-made layout for it, and a collection made with either. Its index is measured for it (#2850).
    if (
      (op.type === 'collection.update' || op.type === 'collection.create') &&
      (op.archiveTemplate !== undefined || op.archivePreset !== undefined)
    )
      reach.unreachable.add(`index:${op.collectionId}`);
    // A rename relabels the shared header's and footer's links to its index (#1792): with the state it led to, when
    // their menus changed; without it, while they link to the index.
    if (
      op.type === 'collection.update' &&
      op.name !== undefined &&
      (after ? shellMenusDiffer(before, after) : shellLinksIndex(before, op.collectionId))
    )
      reach.shared = reach.everywhere = true;
    switch (LOOK[op.type] ?? 'shared') {
      case 'none':
        break;
      case 'lists':
        reach.lists = true;
        break;
      case 'shared': {
        // A rebuild without a definition makes a new component; one with a definition reaches its placements.
        const definitionId = 'definitionId' in op ? op.definitionId : undefined;
        if (op.type === 'component.upsert' && definitionId === undefined) break;
        if (typeof definitionId === 'string' && op.type.startsWith('component.')) {
          if (!placed(definitionId)) break;
          changedComponent(definitionId);
        } else reach.everywhere = true;
        reach.shared = true;
        break;
      }
      case 'owner': {
        const owner = op.type === 'node.copy' || op.type === 'node.paste' ? op.toOwner : 'owner' in op ? op.owner : undefined;
        if (owner?.kind === 'page') reach.pages.add(owner.id);
        // A collection's entry layout shows on its entries' pages, one of which is measured (#2738); its index layout on
        // its index pages, the first of which is measured (#2850).
        else if (owner?.kind === 'template') reach.unreachable.add(`entries:${owner.id}`);
        else if (owner?.kind === 'archive') reach.unreachable.add(`index:${owner.id}`);
        else if (owner?.kind !== 'component' || placed(owner.id)) {
          if (owner?.kind === 'component') changedComponent(owner.id);
          else reach.everywhere = true;
          // A language's own header or footer shows on that language's pages alone: one of them is checked too.
          const node =
            'nodeId' in op && typeof op.nodeId === 'string'
              ? op.nodeId
              : 'parentId' in op && typeof op.parentId === 'string'
                ? op.parentId
                : undefined;
          // Only a node of a language's own version: the shared one shows on the pages sampled for shared edits.
          if (
            owner?.kind === 'shell' &&
            node !== undefined &&
            (owner.id === 'header' || owner.id === 'footer') &&
            shellMarkOf(before.site.shell[owner.id], node)
          ) {
            const at = pageShowing(before, owner.id, null, node);
            if (at) reach.pages.add(at);
          }
          reach.shared = true;
        }
        break;
      }
      case 'fields':
        fieldsReach(op, reach, before, changedComponent);
        break;
    }
  }
  if (after) {
    for (const id of Object.keys(after.pages)) if (!Object.hasOwn(before.pages, id)) reach.pages.add(id);
    for (const id of reach.pages) if (!Object.hasOwn(after.pages, id)) reach.pages.delete(id);
  }
  return reach;
}

function fieldsReach(op: EditOperation, reach: Reach, before: ProjectState, changedComponent: (definitionId: string) => void) {
  const set = (o: object) =>
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
  if (op.type === 'page.create') {
    // The page itself is found from the state it led to; a linked page also shows on the others.
    if (op.addToNavigation || op.addToFooter) reach.shared = reach.everywhere = true;
  } else if (op.type === 'page.duplicate') {
    // A copy is an ordinary page: no other page lists it.
  } else if (op.type === 'page.update') {
    const page = Object.hasOwn(before.pages, op.pageId) ? before.pages[op.pageId] : undefined;
    // A field written with the value it has changes nothing: a search title sent with the page's own title is search only.
    const same = (k: string) =>
      !!page && Object.hasOwn(page, k) && (page as unknown as Record<string, unknown>)[k] === (op as Record<string, unknown>)[k];
    // A language written the other way round turns the page's text and layout.
    const turned =
      op.language !== undefined && !!page && pageDirection(before.site, page) !== pageDirection(before.site, { language: op.language });
    const fields = [...set(op).filter((k) => !PAGE_METADATA.has(k) && !same(k)), ...(turned ? ['language'] : [])];
    // While the site shows visitors a language selector, a version linked or unlinked, published or not, or put in
    // another language changes the bar on itself and on its other versions, and on the versions of a page it is
    // linked to (generator/language-selector.ts): those pages are checked.
    if (
      page &&
      before.site.languageSelector === true &&
      (op.linkTranslationTo !== undefined || (op.language !== undefined && !same('language')) || (op.draft !== undefined && !same('draft')))
    ) {
      const other =
        typeof op.linkTranslationTo === 'string' && Object.hasOwn(before.pages, op.linkTranslationTo)
          ? before.pages[op.linkTranslationTo]
          : undefined;
      const versions = [page, ...translationPeers(before, page), ...(other ? [other, ...translationPeers(before, other)] : [])];
      if (versions.length > 1) for (const v of versions) reach.pages.add(v.id);
    }
    if (fields.some((k) => PAGE_LISTED.has(k))) reach.lists = true;
    const shown = fields.filter((k) => !PAGE_LISTED.has(k));
    if (!shown.length) return;
    reach.pages.add(op.pageId);
    if (shown.some((k) => PAGE_ELSEWHERE.has(k))) reach.shared = reach.everywhere = true;
  } else if (op.type === 'site.update') {
    const direction = op.direction === undefined ? before.site.direction : op.direction === 'auto' ? undefined : op.direction;
    const turned =
      (op.language !== undefined || op.direction !== undefined) &&
      siteDirection(before.site) !== siteDirection({ language: op.language ?? before.site.language, direction });
    // The publisher's email, telephone, address and hours show wherever a section, link or footer row shows them, the
    // hours in the site's language (#1368): the pages, shared parts and designs whose texts the change rewrites. A
    // patch the engine refuses changes nothing.
    const identity =
      op.identity === undefined
        ? undefined
        : patchIdentity(
            before.site.identity,
            op.identity,
            (id) => Object.hasOwn(before.assets.assets, id) && before.assets.assets[id].kind === 'image'
          );
    if ((op.identity !== undefined || op.language !== undefined || op.reconnectDetails?.length) && identity?.ok !== false) {
      const site = {
        ...before.site,
        ...(op.language !== undefined ? { language: op.language } : {}),
        ...(identity ? { identity: identity.value } : {})
      };
      const named = namedDetails(op.identity);
      for (const owner of changedDetailOwners(before, site, named, op.reconnectDetails)) {
        if (owner.kind === 'page') reach.pages.add(owner.id);
        else {
          // A design shows wherever it is placed; the header, footer and layouts on many pages.
          if (owner.kind === 'component') changedComponent(owner.id);
          else reach.everywhere = true;
          reach.shared = true;
        }
      }
    }
    // The not-found page's wording is visitor text that no page shows, and no page check reaches.
    const wording = op.visitorText ? Object.keys(op.visitorText.text) : [];
    const notFoundOnly = wording.length > 0 && wording.every(isNotFoundTextKey);
    if (turned || set(op).some((k) => SITE_SHOWN.has(k) && !(k === 'visitorText' && notFoundOnly))) reach.shared = reach.everywhere = true;
    // The visitors' language selector turned on or off shows or hides its bar on every page with linked versions.
    if (op.languageSelector !== undefined && op.languageSelector !== (before.site.languageSelector === true)) {
      for (const page of Object.values(before.pages))
        if (page && linkedGroup(before, page))
          for (const v of translationMembers(before, linkedGroup(before, page)!)) reach.pages.add(v.id);
    }
    // A new description shows in the footer while its tagline follows the old one (#1882).
    if (
      op.description !== undefined &&
      op.description !== before.site.description &&
      taglinePlacements(before).some((p) => followsSiteDescription(before, p.node, TAGLINE_PROP))
    )
      reach.shared = reach.everywhere = true;
    if (wording.some(isNotFoundTextKey)) reach.unreachable.add('not-found');
    if (set(op).some((k) => NOT_FOUND.has(k))) reach.unreachable.add('not-found');
  } else if (op.type === 'shell.localize' || op.type === 'shell.unlocalize') {
    // What every page in that language shows: the first of them stands for the rest (shared/shell-languages.ts).
    reach.shared = reach.everywhere = true;
    const mark = shellLanguageMark(op.language);
    const site = siteLanguage(before.site);
    // A page that shows that version (or would, once made), beside every other version the part has.
    const marks = [...new Set([...shellLanguages(before.site.shell[op.part]), mark])];
    const page = before.site.pageOrder.find(
      (id) =>
        Object.hasOwn(before.pages, id) &&
        showsPart(before.pages[id], op.part) &&
        shellMarkFor(marks, pageLanguage(before.site, before.pages[id]), site) === mark
    );
    if (page) reach.pages.add(page);
  } else if (op.type === 'collection.create') {
    // A collection made with links to its index shows in the shared menus; one made without them shows nowhere yet.
    if (op.addToNavigation) reach.shared = reach.everywhere = true;
  } else if (op.type === 'asset.update') {
    // A font's files change how its text is drawn everywhere; a name or description shows in the editor only.
    if (op.font !== undefined || op.fontSource !== undefined) reach.shared = reach.everywhere = true;
  } else reach.shared = reach.everywhere = true;
}

/** "Phone number" is about contact details, not screens. */
const PHONE_REQUEST =
  /\b(?:(?:mobile|phone|cell ?phone|smart ?phone)s?(?!\s*(?:numbers?|no\b|calls?|lines?))|iphones?|android|small(?:er)? screens?)\b/i;
const TABLET_REQUEST = /\b(?:tablets?|ipads?)\b/i;
const DESKTOP_REQUEST = /\b(?:desktops?|laptops?|(?:large|larger|big) screens?)\b/i;
/**
 * The toolbar's Wide desktop preset (#4730), by its name, as the other widths are named, and the Wide screen size
 * (#5384, 1440px and over): not Desktop's 1280px too. A number is no width asked about: "1920px" is as often a width
 * being set or a price.
 */
const WIDE_REQUEST = /\b(?:wide[\s-]+(?:desktops?|screens?)|widescreens?)\b/gi;

/** The widths a request asks about by name: a mention of mobile or phones asks for phone width. */
export function requestedWidths(request: string): Set<Viewport> {
  const out = new Set<Viewport>();
  if (PHONE_REQUEST.test(request)) out.add('phone');
  if (TABLET_REQUEST.test(request)) out.add('tablet');
  // "Wide desktop" asks for Wide desktop alone; desktop said again besides it asks for Desktop too.
  const rest = request.replace(WIDE_REQUEST, ' ');
  if (rest !== request) out.add('wide');
  if (DESKTOP_REQUEST.test(rest)) out.add('desktop');
  return out;
}

/** The pages a request names, by title, the last part of the address, or the whole address, in site order. */
export function namedPages(state: ProjectState, request: string): string[] {
  return state.site.pageOrder.filter((id) => {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    return !!page && (named(request, page) || (page.route !== '/' && request.includes(page.route)));
  });
}

/** What one measurement found that a run can bring in: overflow, failed images and script errors. */
export interface Findings {
  wide: boolean;
  documentWidth?: number;
  viewportWidth?: number;
  /** Overflow findings by what they are and where, with how many there are of each. */
  overflow: Map<string, { line: string; n: number }>;
  /** The preview lists at most so many findings: past that, one missing from the list may still be there. */
  saturated: boolean;
  /** The kinds of overflow found: the preview lists at least one of every kind there is, however long the list. */
  kinds: Set<string>;
  /** Failed images by file, with how many failed; `complete` when the report names every failed image. */
  files: Map<string, number>;
  complete: boolean;
  failed: number;
  /** Script errors by message, with how many times each was reported. */
  errors: Map<string, number>;
}

const OVERFLOW_KINDS = new Set(['horizontal-overflow', 'element-overflow', 'text-overflow']);
/** How many findings the preview lists, all kinds together (MAX_ISSUES in runtime/bridge/readability.js). */
const LISTED_ISSUES = 40;
/** How much of a script error the model is shown. */
const ERROR_CHARS = 300;

interface RawReport {
  documentWidth?: unknown;
  viewportWidth?: unknown;
  issues?: Array<{ kind?: unknown; message?: unknown; ref?: unknown }>;
  omittedIssues?: unknown;
  images?: { failed?: unknown; failedFiles?: unknown };
  runtimeErrors?: unknown;
}

/** Where a finding is, as operations address it (see attributeFindings), without how it was matched. */
function place(ref: unknown): string {
  if (!ref || typeof ref !== 'object') return '';
  const { match: _match, ...at } = ref as Record<string, unknown>;
  return JSON.stringify(at);
}

const count = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);

export function findingsOf(report: unknown): Findings {
  const r = (report && typeof report === 'object' ? report : {}) as RawReport;
  const documentWidth = typeof r.documentWidth === 'number' ? r.documentWidth : undefined;
  const viewportWidth = typeof r.viewportWidth === 'number' ? r.viewportWidth : undefined;
  const issues = Array.isArray(r.issues) ? r.issues.filter((i) => i && typeof i === 'object') : [];
  const overflow = new Map<string, { line: string; n: number }>();
  for (const i of issues) {
    if (typeof i.kind !== 'string' || !OVERFLOW_KINDS.has(i.kind)) continue;
    const at = place(i.ref);
    const message = typeof i.message === 'string' ? i.message.trim() : i.kind;
    const key = `${i.kind}|${at || message}`;
    const seen = overflow.get(key);
    if (seen) seen.n++;
    else overflow.set(key, { line: `${message}${at ? ` (at ${at})` : ''}`, n: 1 });
  }
  const saturated = issues.length >= LISTED_ISSUES || (typeof r.omittedIssues === 'number' && r.omittedIssues > 0);
  const wide =
    (documentWidth !== undefined && viewportWidth !== undefined && documentWidth > viewportWidth + 1) ||
    issues.some((i) => i.kind === 'horizontal-overflow');
  const files = new Map<string, number>();
  const named = Array.isArray(r.images?.failedFiles)
    ? (r.images!.failedFiles as unknown[]).filter((f): f is string => typeof f === 'string')
    : [];
  for (const f of named) count(files, f);
  const failed = typeof r.images?.failed === 'number' ? r.images.failed : issues.filter((i) => i.kind === 'broken-image').length;
  const errors = new Map<string, number>();
  if (Array.isArray(r.runtimeErrors)) for (const e of r.runtimeErrors.map((x) => String(x).trim()).filter(Boolean)) count(errors, e);
  const kinds = new Set(issues.map((i) => i.kind).filter((k): k is string => typeof k === 'string' && OVERFLOW_KINDS.has(k)));
  return { wide, documentWidth, viewportWidth, overflow, saturated, kinds, files, complete: named.length === failed, failed, errors };
}

/**
 * What `after` found that `before` did not, each said so the model can find and fix it; `before` null: nothing was
 * there. Where the reports cannot tell (a full list of findings, images not all named), only counts are compared,
 * so a problem the page already had is never sent back as the run's.
 */
export function introducedProblems(before: Findings | null, after: Findings): string[] {
  const out: string[] = [];
  if (after.wide && !before?.wide)
    out.push(
      after.documentWidth !== undefined && after.viewportWidth !== undefined
        ? `The page is ${after.documentWidth}px wide on a ${after.viewportWidth}px screen.`
        : 'The page is wider than the screen.'
    );
  // Script errors and images before element overflow, so a long list of overflow never hides them.
  for (const [e, n] of after.errors)
    if (n > (before?.errors.get(e) ?? 0)) out.push(`A script failed: ${e.length > ERROR_CHARS ? `${e.slice(0, ERROR_CHARS - 1)}…` : e}`);
  if (after.complete && (!before || before.complete)) {
    for (const [file, n] of after.files) if (n > (before?.files.get(file) ?? 0)) out.push(`The image ${file} failed to load.`);
  } else if (after.failed > (before?.failed ?? 0)) {
    const more = after.failed - (before?.failed ?? 0);
    out.push(more === 1 ? 'Another image failed to load.' : `${more} more images failed to load.`);
  }
  // A full list can leave out a finding the page already had, so only a kind it had none of counts as new then.
  for (const [key, { line, n }] of after.overflow) {
    if (after.wide && key.startsWith('horizontal-overflow|')) continue;
    const kind = key.slice(0, key.indexOf('|'));
    if (before?.saturated ? !before.kinds.has(kind) : n > (before?.overflow.get(key)?.n ?? 0)) out.push(line);
  }
  return out;
}

/** Where these components show: placed on them, inside another component that is, or imported by code that is, however deep. */
interface ComponentHosts {
  /** The pages that place one, in site order. */
  pages: string[];
  /** The shared parts (the header, the footer) that place one: every page that shows the part shows it. */
  parts: Set<ShellPart>;
  /** Whether the layout of a collection's entry pages or index places one while the website has those pages: no page check covers them. */
  layouts: boolean;
}

function componentHosts(state: ProjectState, definitionIds: Iterable<string>): ComponentHosts {
  const wanted = new Set(definitionIds);
  const pages = new Set<string>();
  const parts = new Set<ShellPart>();
  let layouts = false;
  const trees = allTrees(state);
  const code = Object.values(state.components).filter((d) => d.kind === 'code');
  for (let grew = true; grew;) {
    grew = false;
    for (const t of trees) {
      if (!Object.values(t.tree.nodes).some((n) => n.kind === 'instance' && wanted.has(n.definitionId))) continue;
      if (t.owner.kind === 'page') pages.add(t.owner.id);
      else if (t.owner.kind === 'shell') parts.add(t.owner.id as ShellPart);
      else if (t.owner.kind === 'template' || t.owner.kind === 'archive') layouts ||= layoutShown(state, t.owner.kind, t.owner.id);
      else if (t.owner.kind === 'component' && !wanted.has(t.owner.id)) {
        wanted.add(t.owner.id);
        grew = true;
      }
    }
    // Code renders what it imports, wherever it is placed.
    for (const d of code) {
      if (wanted.has(d.id) || ![...wanted].some((id) => codeImports(state, d, id))) continue;
      wanted.add(d.id);
      grew = true;
    }
  }
  return { pages: state.site.pageOrder.filter((id) => pages.has(id)), parts, layouts };
}

/**
 * The pages, in site order, that show any of these components (componentHosts). A component in the shared header or
 * footer shows on every page, so Home stands for those.
 */
export function pagesShowing(state: ProjectState, definitionIds: Iterable<string>): string[] {
  const { pages, parts } = componentHosts(state, definitionIds);
  // Pages that place a component come first; Home stands for the header and footer only after them.
  const home = state.site.homePageId;
  return [...pages, ...(parts.size && !pages.includes(home) ? [home] : [])];
}

/** Whether a collection's entry or index layout shows on the website: on a published entry's page, or its index. */
function layoutShown(state: ProjectState, kind: 'template' | 'archive', collectionId: string): boolean {
  const settings = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId].settings : undefined;
  if (kind === 'archive') return hasArchivePages(settings);
  return hasDetailPages(settings) && siteEntries(state).some((e) => e.collection.settings.id === collectionId && !isDraftEntry(e.entry));
}

/**
 * The live pages that show a change to these components, and whether it also shows beyond them, in a collection's
 * layout, where no page check reaches all it shows.
 */
function pagesShowingChange(state: ProjectState, definitionIds: Iterable<string>): { pages: string[]; beyond: boolean } {
  const hosts = componentHosts(state, definitionIds);
  const out = new Set(hosts.pages);
  for (const part of hosts.parts) for (const p of partPages(state, part)) out.add(p.id);
  return { pages: state.site.pageOrder.filter((id) => out.has(id) && Object.hasOwn(state.pages, id)), beyond: hosts.layouts };
}

/** A page as it was before the run reached it: measured, empty (the run created it), or not known. */
type Baseline = { findings: Findings } | 'empty' | 'unknown';

/** One measurement of a page at a width: whether it ran, and the report as the preview gave it. */
export interface Measurement {
  ok: boolean;
  report?: unknown;
}

/** `scheme`: on a site with a dark palette, the palette measured; a site with one palette has none. */
export interface CheckTarget {
  pageId: string;
  viewport: Viewport;
  scheme?: PaletteScheme;
}

const keyOf = (pageId: string, viewport: string, scheme?: PaletteScheme) => `${pageId}\n${viewport}\n${scheme ?? 'light'}`;

/** The collections whose entry (`entries`) or index (`index`) layout a batch changed, by ID. */
const layoutsChanged = (unreachable: Iterable<Unreachable>, kind: 'entries' | 'index') =>
  [...unreachable].flatMap((u) => (u.startsWith(`${kind}:`) ? [u.slice(kind.length + 1)] : []));

/**
 * What a batch's reach outdates of the checks made so far: the pages it reached, the page of every published entry
 * of a collection whose entry layout it changed (checked by its address, #2738), and the index of every collection
 * whose index layout it changed (by its address, #2850), in `state`, the project after it.
 */
export function checksReached(reach: Reach, state: ProjectState): Set<string> {
  const out = new Set(reach.pages);
  const layouts = new Set(layoutsChanged(reach.unreachable, 'entries'));
  if (layouts.size)
    for (const e of siteEntries(state)) if (layouts.has(e.collection.settings.id) && !isDraftEntry(e.entry)) out.add(e.route);
  const indexes = layoutsChanged(reach.unreachable, 'index');
  if (indexes.length) {
    const routes = collectionIndexRoutes(state);
    for (const id of indexes) if (Object.hasOwn(routes, id)) out.add(routes[id]);
  }
  return out;
}

/**
 * The palettes a page is checked in (#2001): both on a site with a dark palette, which contrast and the rest can
 * differ in; on a site with one, that one, named by no scheme.
 */
export const schemesOf = (state: ProjectState): Array<PaletteScheme | undefined> =>
  hasDarkPalette(state.tokens) ? ['light', 'dark'] : [undefined];

/** Which palette a finding was measured in, as the model and the card are told it. */
const inScheme = (scheme?: PaletteScheme) => (scheme ? ` in ${scheme} mode` : '');
/** At most this many problems per page and width go to the model; the rest are counted. */
const PROBLEMS_SHOWN = 6;

/** The page tool adds a menu item as a shell edit. Direct page and collection operations can add one themselves. */
function changesMenu(op: EditOperation): boolean {
  if (op.type === 'page.create') return !!(op.addToNavigation || op.addToFooter);
  if (op.type === 'collection.create') return !!op.addToNavigation;
  return 'owner' in op && op.owner?.kind === 'shell' && 'prop' in op && op.prop === 'links';
}

/**
 * What one run needs for its preview check: what it changed, and each page as it was before the run first reached it.
 * A page measured only after the run already changed it (directly, or through something every page shows) cannot
 * tell what the run brought in, so its problems are reported but never sent back for repair.
 */
export class PreviewCheck {
  private baselines = new Map<string, Baseline>();
  /** Pages a landed change reached directly, in the order the run first changed them. */
  private edited: string[] = [];
  private shared = false;
  /** Whether what it shared reaches past the placed components it changed (Reach.everywhere). */
  private everywhere = false;
  private phone = false;
  private wide = false;
  /** Placed components the run changed, whose placements show the change. */
  private components = new Set<string>();
  /** Pages sampled for a change every page shows, kept in the sample once picked: they were measured before it. */
  private sampledPages: string[] = [];
  private unreachable = new Set<Unreachable>();
  /** Pages and widths whose problems were sent back for repair: checked again until they are gone. */
  private flagged = new Map<string, CheckTarget>();
  private asked: Set<Viewport>;
  private fallback: Viewport;

  constructor(
    private start: ProjectState,
    private request: string,
    previewWidth?: number
  ) {
    this.asked = requestedWidths(request);
    // The preview's width: a preset's own (Wide desktop's 1920px too), else the size it falls in.
    this.fallback =
      typeof previewWidth === 'number' && Number.isFinite(previewWidth) && previewWidth > 0
        ? (presetForWidth(previewWidth) ?? scopeForWidth(previewWidth))
        : 'desktop';
  }

  /** Whether a landed change reached anything a page shows. */
  get changed() {
    return this.shared || this.edited.length > 0;
  }

  /**
   * The widths this run's checks cover: those the request names, else the preview's, phone once phone styles changed,
   * and Wide desktop once Wide's own did.
   */
  widths(phone = this.phone, wide = this.wide): Viewport[] {
    const out = new Set(this.asked);
    if (!out.size) out.add(this.fallback);
    if (phone) out.add('phone');
    if (wide) out.add('wide');
    return WIDTH_ORDER.filter((w) => out.has(w));
  }

  /**
   * Pages a change every page shows is checked on besides `edited`, the pages the run changed: those the request names,
   * then those a changed component is placed on. Menu edits also check existing pages in site order. The new
   * page alone cannot show how the link fits beside a different active link or a different header.
   */
  private sampled(state: ProjectState, edited: string[], components: Set<string>, ops: EditOperation[] = []): string[] {
    const names = namedPages(state, this.request);
    const out = [...new Set([...this.sampledPages, ...names, ...pagesShowing(state, components)])].filter(
      (p) => !edited.includes(p) && Object.hasOwn(state.pages, p)
    );
    if (ops.some(changesMenu)) {
      const add = (id: string) => {
        if (!edited.includes(id) && !out.includes(id) && Object.hasOwn(state.pages, id)) out.push(id);
      };
      add(state.site.homePageId);
      for (const id of state.site.pageOrder) {
        if (out.length >= MAX_SAMPLED_PAGES) break;
        add(id);
      }
    }
    if (!edited.length && !out.length) return Object.hasOwn(state.pages, state.site.homePageId) ? [state.site.homePageId] : [];
    return out.slice(0, MAX_SAMPLED_PAGES);
  }

  /**
   * Before a batch lands: measure, as it is now, each page and width the batch will reach that has no measurement
   * from before the run reached it. Phone width is measured too, so phone styles a later step adds have a page to
   * compare with. `seen` gives a measurement the run already has that no change has outdated.
   */
  async beforeApply(
    ops: EditOperation[],
    state: ProjectState,
    measure: (pageId: string, viewport: Viewport, scheme?: PaletteScheme) => Promise<Measurement>,
    seen: (pageId: string, viewport: Viewport, scheme?: PaletteScheme) => Measurement | undefined
  ) {
    const reach = visibleReach(ops, state);
    const pages = new Set(reach.pages);
    // The pages the finish will sample, from what this batch changes: the ones it edits directly are checked anyway.
    if (reach.shared)
      for (const p of this.sampled(state, [...this.edited, ...reach.pages], new Set([...this.components, ...reach.components]), ops))
        pages.add(p);
    // Every page at the widths the run needs first, so a slow preview spends the time left on them; phone last.
    const needed = this.widths(this.phone || reach.phone, this.wide || reach.wide);
    const order = [...needed, ...(needed.includes('phone') ? [] : (['phone'] as const))];
    const todo: CheckTarget[] = [];
    // Each palette the site has now; a dark palette the batch turns on has nothing to measure yet, and is compared with
    // the light one's (see introduced).
    const schemes = schemesOf(state);
    for (const [pageId, viewport, scheme] of order.flatMap((w) => [...pages].flatMap((p) => schemes.map((sc) => [p, w, sc] as const)))) {
      if (!Object.hasOwn(state.pages, pageId)) continue;
      const key = keyOf(pageId, viewport, scheme);
      if (this.baselines.has(key)) continue;
      if (!Object.hasOwn(this.start.pages, pageId)) {
        this.baselines.set(key, 'empty');
        continue;
      }
      // A dark palette the run turned on has no colors from before it: it is compared with the light baseline instead.
      if (scheme === 'dark' && !hasDarkPalette(this.start.tokens)) continue;
      // The run has already changed what this page shows: a measurement now would count its changes as the page's own.
      if (this.shared || this.edited.includes(pageId)) {
        this.baselines.set(key, 'unknown');
        continue;
      }
      const prior = seen(pageId, viewport, scheme);
      if (prior?.ok) this.baselines.set(key, { findings: findingsOf(prior.report) });
      else todo.push({ pageId, viewport, ...(scheme ? { scheme } : {}) });
    }
    // Nothing has changed them yet, so the pages are measured together, in that order, a few at a time.
    const measured = await inTurns(todo, MEASURE_AT_ONCE, (t) =>
      t.scheme ? measure(t.pageId, t.viewport, t.scheme) : measure(t.pageId, t.viewport)
    );
    todo.forEach((t, i) =>
      this.baselines.set(keyOf(t.pageId, t.viewport, t.scheme), measured[i].ok ? { findings: findingsOf(measured[i].report) } : 'unknown')
    );
  }

  /**
   * The author saved an edit of their own while the run waited for an answer (#1281), taking the project from `before`
   * to `after`. A page it reaches that was measured before it no longer shows where the run started, so the run is never
   * held to what the author changed there: what it finds is said, not sent back for repair. The run still measures it
   * again before it finishes, as the caller makes every check of it stale.
   */
  authorSaved(ops: EditOperation[], before: ProjectState, after: ProjectState): Reach {
    const reach = visibleReach(ops, before, after);
    for (const key of this.baselines.keys())
      if (reach.shared || reach.lists || reach.pages.has(key.slice(0, key.indexOf('\n')))) this.baselines.set(key, 'unknown');
    return reach;
  }

  /** A batch landed, taking the project from `before` to `after`. */
  landed(ops: EditOperation[], before: ProjectState, after: ProjectState): Reach {
    const reach = visibleReach(ops, before, after);
    // The pages sampled for it stay sampled, whatever the run changes next.
    if (reach.shared)
      for (const p of this.sampled(before, [...this.edited, ...reach.pages], new Set([...this.components, ...reach.components]), ops))
        if (!this.sampledPages.includes(p)) this.sampledPages.push(p);
    for (const p of reach.pages) if (!this.edited.includes(p)) this.edited.push(p);
    if (reach.shared) this.shared = true;
    if (reach.everywhere) this.everywhere = true;
    if (reach.phone) this.phone = true;
    if (reach.wide) this.wide = true;
    for (const d of reach.components) this.components.add(d);
    for (const u of reach.unreachable) this.unreachable.add(u);
    return reach;
  }

  /**
   * The pages and widths to measure before the run finishes, and card rows for what it changed but cannot measure:
   * every page it changed; for a change every page shows, also the pages the request names (else Home); and every
   * page and width whose problems went back for repair.
   */
  plan(state: ProjectState): { targets: CheckTarget[]; unchecked: ChatCheck[] } {
    const live = (id: string) => Object.hasOwn(state.pages, id);
    const edited = this.edited.filter(live);
    const pages = this.shared ? [...edited, ...this.sampled(state, edited, this.components)] : edited;
    const unchecked: ChatCheck[] = [];
    // A change every page shows is checked on a few of them; the rest are said to be unchecked. A change to placed
    // components alone shows only where they are placed: those pages are the rest (#2834).
    const showing = this.shared && !this.everywhere ? pagesShowingChange(state, this.components) : undefined;
    if (this.shared && (showing?.beyond || (showing?.pages ?? state.site.pageOrder).some((id) => live(id) && !pages.includes(id))))
      unchecked.push({
        status: 'unverified',
        text: 'Some pages that show this change were not checked in the preview.'
      });
    // Each collection whose entry layout changed and still has entry pages, by its own name, in the Pages panel's
    // order: the page of its first published entry is measured, by its address (#2738), and the others are said to be
    // unchecked; only the blog's entries are posts (#2695). One with only drafts has no entry page on the website to
    // measure, and says so.
    const layouts = layoutsChanged(this.unreachable, 'entries')
      .filter((id) => Object.hasOwn(state.collections, id) && hasDetailPages(state.collections[id].settings))
      .sort((a, b) => state.collections[a].settings.name.localeCompare(state.collections[b].settings.name) || a.localeCompare(b));
    const entryPages: string[] = [];
    for (const id of layouts) {
      const sample = sampleEntry(state, id);
      if (!sample) {
        if (Object.keys(state.collections[id].entries).length)
          unchecked.push({
            status: 'unverified',
            text:
              id === POSTS_COLLECTION_ID
                ? "Didn't check the changed post layout in the preview: no post is published yet."
                : `Didn't check the changed ${state.collections[id].settings.name} entry layout in the preview: no entry is published yet.`
          });
        continue;
      }
      entryPages.push(sample.route);
      const others = siteEntries(state).some((e) => e.collection.settings.id === id && e.route !== sample.route && !isDraftEntry(e.entry));
      if (others)
        unchecked.push({
          status: 'unverified',
          text:
            id === POSTS_COLLECTION_ID
              ? "Didn't check the other posts that show the changed post layout in the preview."
              : `Didn't check the other ${state.collections[id].settings.name} entry pages that show the changed entry layout in the preview.`
        });
    }
    // Each collection whose index layout changed, in the same order: its index's first page is measured, by its address
    // (#2850), and its other archive pages (later pages, a category's or a tag's), which show the same layout, are said
    // to be unchecked. One whose index the website has not got (turned off, or its address held by a page) says so; one
    // removed since has nothing left to check.
    const indexPages: string[] = [];
    const archives = this.unreachable.size ? archivePages(state) : [];
    const routes = Object.fromEntries(archives.filter((p) => isIndexArchive(p) && p.page === 1).map((p) => [p.collectionId, p.route]));
    const indexes = layoutsChanged(this.unreachable, 'index')
      .filter((id) => Object.hasOwn(state.collections, id))
      .sort((a, b) => state.collections[a].settings.name.localeCompare(state.collections[b].settings.name) || a.localeCompare(b));
    for (const id of indexes) {
      if (Object.hasOwn(routes, id)) {
        indexPages.push(routes[id]);
        if (archives.some((p) => p.collectionId === id && p.route !== routes[id]))
          unchecked.push({
            status: 'unverified',
            text: `Didn't check the other ${state.collections[id].settings.name} archive pages that show the changed index layout in the preview.`
          });
      } else
        unchecked.push({
          status: 'unverified',
          text: `Didn't check the changed ${state.collections[id].settings.name} index layout in the preview: the website has no index page for it.`
        });
    }
    if (this.unreachable.has('not-found'))
      unchecked.push({ status: 'unverified', text: "Didn't check the page shown for an address the site does not have in the preview." });
    const widths = this.widths();
    // On a site with a dark palette, every page and width in both palettes.
    const schemes = schemesOf(state);
    const targets: CheckTarget[] = [...new Set([...pages, ...entryPages, ...indexPages])].flatMap((pageId) =>
      widths.flatMap((viewport) => schemes.map((scheme) => ({ pageId, viewport, ...(scheme ? { scheme } : {}) })))
    );
    // A dark palette since turned off has nothing left to check.
    for (const [key, t] of this.flagged)
      if (
        live(t.pageId) &&
        (t.scheme !== 'dark' || schemes.includes('dark')) &&
        !targets.some((x) => keyOf(x.pageId, x.viewport, x.scheme) === key)
      )
        targets.push(t);
    return { targets, unchecked };
  }

  /**
   * The problems the run brought in, from the latest measurement of each page and width, said for the model. A page
   * measured only after the run reached it, or a measurement that could not run, has none: its rows say what it found.
   */
  introduced(
    state: ProjectState,
    measured: Array<CheckTarget & { m: Measurement | undefined }>
  ): Array<CheckTarget & { problems: string; card: string }> {
    const out: Array<CheckTarget & { problems: string; card: string }> = [];
    for (const { pageId, viewport, scheme, m } of measured) {
      const key = keyOf(pageId, viewport, scheme);
      if (!m?.ok) continue;
      // A dark palette the run turned on was never measured before it: the page's own problems are those it had in
      // its light colors, which the dark palette is made from.
      // A collection entry's page (checked by its address) has no measurement from before the run: what it shows is
      // said, never sent back for repair.
      const base: Baseline | undefined = Object.hasOwn(this.start.pages, pageId)
        ? (this.baselines.get(key) ?? (scheme === 'dark' ? this.baselines.get(keyOf(pageId, viewport)) : undefined))
        : Object.hasOwn(state.pages, pageId)
          ? 'empty'
          : undefined;
      if (!base || base === 'unknown') continue;
      const found = introducedProblems(base === 'empty' ? null : base.findings, findingsOf(m.report));
      if (!found.length) {
        this.flagged.delete(key);
        continue;
      }
      this.flagged.set(key, { pageId, viewport, ...(scheme ? { scheme } : {}) });
      const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
      const where = `${page ? `${page.title} (page ${pageId})` : `Page ${pageId}`} at ${viewportWords(viewport)} width${inScheme(scheme)}`;
      const shown = found.slice(0, PROBLEMS_SHOWN);
      const more = found.length > shown.length ? ` And ${found.length - shown.length} more.` : '';
      // The card says the same for the author, without where each finding is in the project's terms.
      const plain = shown.map((f) => f.replace(/ \(at \{.*\}\)$/, '').replace(/([^.!?…])$/, '$1.'));
      out.push({
        pageId,
        viewport,
        ...(scheme ? { scheme } : {}),
        problems: `${where}: ${shown.join(' ')}${more}`,
        card: `At ${viewportWords(viewport)} width on ${page?.title ?? 'a page'}${inScheme(scheme)}: ${plain.join(' ')}${more}`
      });
    }
    return out;
  }

  /**
   * Card rows for pages and widths whose problems went back for repair and that could not be checked again after the
   * run's last change: what was found is not known to be fixed.
   */
  unresolved(state: ProjectState, measured: Array<CheckTarget & { m: Measurement | undefined }>): ChatCheck[] {
    return [...this.flagged.values()].flatMap((t) => {
      // A page gone, or a dark palette turned off since: nothing is left to fix there.
      if (!Object.hasOwn(state.pages, t.pageId) || (t.scheme === 'dark' && !hasDarkPalette(state.tokens))) return [];
      const m = measured.find(
        (x) =>
          x.pageId === t.pageId &&
          x.viewport === t.viewport &&
          keyOf(x.pageId, x.viewport, x.scheme) === keyOf(t.pageId, t.viewport, t.scheme)
      )?.m;
      return m?.ok
        ? []
        : [
            {
              status: 'issue' as const,
              text: `Found problems at ${viewportWords(t.viewport)} width on ${state.pages[t.pageId].title}${inScheme(t.scheme)} that could not be checked again after the last change.`
            }
          ];
    });
  }
}
