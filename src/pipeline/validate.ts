import type { ExportNote } from '@shared/api';
import { SCREEN_SIZES, type ScreenSize } from '@shared/responsive-scopes';
import { sizesText } from '@shared/layers';
import { clickActionConflict, clickActionProblem, workingClickAction } from '@shared/button-actions';
import { runsOnNode } from '@shared/deploy-target';
import { collectionProtected, pageProtected, protectedDocuments, routeProtectionApplies } from '@shared/route-protection';
import { DATA_ATTRIBUTE_KINDS, dataAttributesProblem } from '@shared/data-attributes';
import { filterColors } from '@shared/filters';
import { textShadowColors } from '@shared/text-shadows';
import { isTransitionValue } from '@shared/transitions';
import { healthRulesOf, isRuleOff, withoutTurnedOff } from '@shared/health-rules';
import { ASSET_ALT_UNCHECKED, altUnchecked } from '@shared/asset-alt';
import { isLinkedFileKind } from '@shared/document-files';
import { checkPaymentLink, PAYMENT_PROVIDERS, providerList } from '@shared/payment-links';
import { recordedVariation } from '@shared/style-variation';
import { isCalendarDate, isDateFieldValue } from '@shared/dates';
import { danglingAuthorReferences, projectAuthors } from '@shared/authors';
import { isLocalHostname, localAddressIn } from '@shared/local-address';
import { storedCanonical } from '@shared/seo';
import { findEntry } from '@shared/collections';
import { collectionDiagnostics } from '@engine/collections';
import { sourceDiagnostics } from '@engine/sources';
import { backgroundAssetIds, backgroundPaints, isPictureAsset } from '@shared/background-image';
import { overPixelLimit } from '@shared/picture-formats';
import { isVideoValue } from '@shared/video';
import { VIDEO_LARGE_BYTES, largeVideoMessage } from '@shared/video-files';
import { bytesText } from '@shared/performance';
import { audioValuesIn } from '@shared/audio';
import type {
  ComponentDefinition,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListItem,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  PropSchema,
  ResponsiveStyles,
  StyleProps,
  ScalarPropSchema,
  StyleTokenRef,
  StyleValue
} from '@shared/types';
import {
  STYLE_PROP_MAP,
  containerStyleError,
  isPositiveLength,
  isStateStyleProp,
  isStylePropRef,
  isTokenLength,
  linkShapeError,
  linkedValueError,
  parseCustomCss,
  splitTop,
  stateStyleError,
  styleBindingProblem,
  validateStyleValue
} from '@shared/styles';
import { groupLookup, hasGroupStyles, partInInteractionGroup } from '@shared/interaction-groups';
import { effectiveItem, followsPage } from '@shared/page-teasers';
import {
  ELEMENT_TAGS,
  LIST_FEEDS,
  TEXT_TAGS,
  isRowLoop,
  conditionRef,
  isBinding,
  isBindingRef,
  isComparison,
  isContainerScope,
  isEntryBinding,
  isStateRef,
  parseStyleScopeKey
} from '@shared/types';
import { conditionShapeValid, entryBindingProblems, plainBinding } from '@engine/entry-bindings';
import { addressKey, validateRoute } from '@shared/routes';
import { siteMount } from '@shared/public-url';
import {
  libraryFileAt,
  loopText,
  documentSuffixProblem,
  redirectDocument,
  redirectRecord,
  redirectSourceProblem,
  isParkedRedirect,
  oldUrlOnSite,
  oldUrlPath,
  redirectTargetProblem,
  resolveRedirects,
  type RedirectProblem
} from '@shared/redirects';
import {
  isLanguageCode,
  languageKey,
  pageLanguage,
  shownValue,
  translationClashMessage,
  translationClashes,
  translationMembers
} from '@shared/languages';
import { TRANSLATION_REVIEW_CODE, translationsToReview } from '@shared/translation-review';
import { codeAxisProblems, variantIdsValid, variantOptions } from '@shared/variants';
import { handlesProblems, isVariableStyleKey, partVariable, partVariablesProblems, variableValueProblem } from '@shared/part-variables';
import {
  EngineError,
  allTrees,
  childLists,
  displayName,
  instancesOf,
  itemLinkPairs,
  propLinkPairs,
  subtreeIds,
  templateTrees
} from '@engine/tree';
import { contactMismatch } from '@shared/contact-links';
import { isShellLanguageMark } from '@shared/shell-languages';
import { normalizeTable } from '@engine/table';
import { missingScrimColor } from '@engine/tokens';
import { normalizeObject, tableCell } from '@engine/values';
import { slotAccepts, slotDecl, slotDeclProblem, slotFill } from '@engine/slots';
import { trackedNestingChecker, type NestingProblem } from '@engine/semantic-tags';
import { requiredDefaults, requiredPlacementProblems, type RequiredProblem } from '@engine/required';
import { fieldsOf } from '@shared/required';
import { hasConditionalDefaults, propRuleProblems } from '@shared/prop-rules';
import {
  MAX_UI_STATES,
  bindingProblem,
  bindingSlots,
  boundSchema,
  dividerProblem,
  overlayProblem,
  stateEnterProblem,
  repeatFilterProblem,
  stateActionProblem,
  stateRefProblem,
  uiStateProblem
} from '@engine/schema';
import { isCarouselTrack } from '@engine/card-links';
import {
  apacheRuleMessage,
  excessRulesMessage,
  excessHostRules,
  overlongHostRules,
  overlongRuleMessage,
  unwrittenApacheRules
} from '@generator/host-redirects';
import { showsSiteSearch } from '@generator/webmcp';
import { missingRedirectSections, pageIdsUncertain, type MissingRedirectSection } from '@generator/redirect-sections';
import { checkSearchEndpoint, SEARCH_SERVICE_NAME, searchService } from '@shared/site-search';
import { declaredTokens, findTokenCycle, forEachTokenPropRef } from '@engine/tokens';
import { darkValue } from '@shared/color-scheme';
import {
  blankPages,
  describeDraftLink,
  scheduledTarget,
  emptySectionMessage,
  emptySections,
  layoutPinProblems,
  sectionLinkIssues,
  type SectionLinkIssue,
  netlifyFormClashes,
  layoutOutline,
  pageHeadings,
  paymentLinksIn,
  publicationPlan,
  shownArchiveLayouts,
  unfilledImages,
  type UnfilledImage,
  unlinkedButtons,
  unlinkedMenuLinks,
  unlinkedSocialLinks,
  type HeadingReview,
  type OutlineHeading,
  type DraftLink,
  type FormNameClash
} from '@generator/checks';
import { type CheckParts } from '@engine/validation-cache';
import { collectionIndexRoutes, archivePages } from '@shared/archives';
import { choosesFontAtRunTime, declaresFonts, fontFamilies, installedFonts, siteHasFamily, usedPackFonts } from '@catalogue/fonts';
import { FONT_DISPLAYS, fontStacksIn, isFontDisplay, projectFontFamilies } from '@shared/fonts';
import { codeNeeds } from '@engine/definitions';
import { ofFrozen } from '@shared/frozen';
import { contentFieldHolding, type ContentField } from '@engine/content-field';
import { collectionSourceProblems, loopMembers } from '@engine/collection-sources';
import { formDestinationLookup, formPlacing } from '@engine/form-destinations';
import { SHELL_PARTS, showsPart } from '@shared/page-shell';
import { hasArchivePages, hasDetailPages, isDraftEntry, siteEntries } from '@shared/collections';
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from '@shared/hosting';
import { sitePassword } from '@shared/site-visibility';
import { liveRedirects } from '@shared/redirects';
import { headerLogoBesideName } from '@shared/header-logo';
import { isDraftPage } from '@engine/published-state';
import { publishedState } from '@engine/published-state';
import { effectiveTokens } from '@engine/effective-tokens';
import { componentReusabilityDiagnostics } from '@engine/reusability';
import { layoutGuardrailDiagnostics } from '@engine/layout-guardrails';
import { elementContrastDiagnostics } from './element-contrast';
import { sampleContentDiagnostics } from './sample-content';
import { hasLocks, lockedAt } from '@engine/locks';
import { contentModeOn } from '@shared/content-mode';
import { freshKeeper, type CheckedTree, type Keeper, type ValidationCache } from '@engine/validation-cache';
import { emptyHeadingDiagnostics, pageAccessibilityDiagnostics, paletteContrastDiagnostics } from './accessibility';
import { codeProblemText, globalCssProblem, headCodeProblem, type CodeProblem } from '@shared/site-code';
import { INTEGRATIONS, integrationProblem, unknownIntegrations } from '@shared/integrations';
import { STOREFRONT_PAGES } from '@shared/storefront/routes';
import { isShopifyConnection, shopifyBindingProblem, shopifyConnectionProblem, type ShopifyBinding } from '@shared/shopify/connection';
import { readShopSamples, shopSampleAssetIds } from '@shared/shop-samples';
import {
  definitionShopifyBindings,
  placeKey,
  treeShopifyBindings,
  unresolvedBindingMessage,
  unresolvedShopifyBindings,
  unusedShopifyPlace
} from '@engine/shopify-bindings';
import { shopSectionsIn } from '@engine/shop-sections';
import { productGridHiddenProps } from '@shared/product-grid';
import { verificationProblems } from '@shared/site-verification';
import {
  formConnectionProblem,
  type FormSite,
  NEWSLETTER_PROVIDERS,
  type NewsletterRegistry,
  newsletterProvidersOf,
  formNoun,
  isFormDefinition,
  readsFormServices,
  turnstileProblem,
  formFieldTitles,
  formFieldsAsSent,
  formKeyClashes,
  formRefusesClashes,
  formRefusesUnchoosable,
  formUnchoosable,
  namesFormFields,
  offersFormChoices,
  sendsFormMessages
} from '@shared/form-contract';
import { FORM_FIELDS_PROP, takesChoiceSources, withChoiceSources } from '@shared/form-choice-sources';

import type { Diagnostic, SampleNaming } from '@engine/diagnostics';
import { GRID_COLUMNS, gridColumnsError } from '@shared/site-grid';
import { presetById, presetLinkProblems, presetRecordProblems } from '@shared/element-presets';
export type { Diagnostic, SampleNaming };

/** A diagnostic's `at`, when there is one to give. */
const withField = (at: ContentField | undefined): { at?: ContentField } =>
  at
    ? {
        at:
          at.itemId !== undefined
            ? { prop: at.prop, itemId: at.itemId, field: at.field }
            : at.field !== undefined
              ? { prop: at.prop, field: at.field }
              : { prop: at.prop }
      }
    : {};

/**
 * What tells two diagnostics apart, as `introducedDiagnostics` with `byNode` does: one that names its place (`site`) by
 * its code, owner and place, any other by its code, owner, element and message. The same message in two places is two
 * problems.
 */
export const diagnosticKey = (d: Diagnostic): string => {
  const owner = `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}`;
  return d.site !== undefined ? `${owner}|@${d.site}` : `${owner}|${d.nodeId ?? ''}|${d.message}`;
};

/**
 * Errors in what the site shows that an edit may still introduce: the author fixes them later (a link to a section
 * that was just deleted, say), so they never stop a change from being saved or a file from being loaded.
 */
const CONTENT_ERRORS = new Set(['LINK_SECTION_MISSING', 'LINK_TO_DRAFT', 'REDIRECT_SECTION_MISSING']);

/**
 * Whether a diagnostic is about the website export alone, with nothing wrong in the editable project: a link to a
 * draft (made on purpose, ahead of publishing it) stops the website export, which says so, and is never a reason to
 * refuse a change or for the AI to undo what it was asked to make.
 */
export const stopsExportOnly = (d: Diagnostic) => d.code === 'LINK_TO_DRAFT';

/** Whether a diagnostic leaves the project inconsistent enough that a change introducing it is refused. */
export const blocksSaving = (d: Diagnostic) =>
  d.severity === 'error' &&
  !CONTENT_ERRORS.has(d.code) &&
  // A link still waiting for a page since a redesign (#5933): a copy of its entry, or an older one put back, brings it along.
  d.formerPageId === undefined;

/**
 * The problems in `after` that `before` does not have: what a change brings in. One that names its place (`site`) is
 * told by its code, owner and place, and counted, so one more at the same place is new while a rename or a partial
 * repair is not. Any other is told by its message, and with `byNode` also by its code, owner and element, so the same
 * mistake made again on another element of a page counts as new (an external change, which is not an edit's step).
 */
export function introducedDiagnostics(before: readonly Diagnostic[], after: readonly Diagnostic[], { byNode = false } = {}): Diagnostic[] {
  const placed = (d: Diagnostic) => `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.site}`;
  const said = (d: Diagnostic) =>
    byNode ? `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}|${d.message}` : d.message;
  const messages = new Set(before.filter((d) => d.site === undefined).map(said));
  const left = new Map<string, number>();
  for (const d of before) if (d.site !== undefined) left.set(placed(d), (left.get(placed(d)) ?? 0) + 1);
  return after.filter((d) => {
    if (d.site === undefined) return !messages.has(said(d));
    const n = left.get(placed(d)) ?? 0;
    left.set(placed(d), n - 1);
    return n <= 0;
  });
}

/** The nesting rules a block breaks by sitting in a paragraph or span container, by the container's tag. */
const INLINE_RULES: Record<string, string> = { 'in-paragraph': 'p', 'in-span': 'span' };

/**
 * What a refused change is told, from the problems it would bring in (see introducedDiagnostics), in `after`, the
 * project as the change would leave it: each one's message, but a block inside a paragraph or span container only once
 * for all it holds. A layout put inside a Badge is named by its outermost element, not again for each column inside
 * it, when the change brings that one in too; a block inside another such container of its own, between the two,
 * breaks the rule there as well, and is still named.
 */
export function refusalText(after: ProjectState, introduced: readonly Diagnostic[]): string {
  const ownerKey = (d: Diagnostic) => `${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}`;
  const ruleOf = (d: Diagnostic) =>
    d.code === 'TAG_NESTING' && d.nodeId !== undefined ? Object.keys(INLINE_RULES).find((r) => d.site === `${d.nodeId}|${r}`) : undefined;
  const broken = new Set(introduced.flatMap((d) => (ruleOf(d) ? [`${ownerKey(d)}|${d.nodeId}|${ruleOf(d)}`] : [])));
  // Each document's nodes and their parents, read only when a problem in it could be held by another.
  let trees: Map<string, NodeTree> | undefined;
  const docs = new Map<string, { tree?: NodeTree; up: Map<string, string> }>();
  const docOf = (d: Diagnostic) => {
    const k = ownerKey(d);
    let doc = docs.get(k);
    if (!doc) {
      trees ??= new Map(allTrees(after).map((t) => [`${t.owner.kind}:${t.owner.id}`, t.tree]));
      const tree = trees.get(k);
      const up = new Map<string, string>();
      for (const n of Object.values(tree?.nodes ?? {})) for (const list of childLists(n)) for (const id of list.ids) up.set(id, n.id);
      doc = { tree, up };
      docs.set(k, doc);
    }
    return doc;
  };
  const held = (d: Diagnostic) => {
    const rule = ruleOf(d);
    if (!rule) return false;
    const { tree, up } = docOf(d);
    const seen = new Set<string>();
    for (let p = up.get(d.nodeId!); p !== undefined && !seen.has(p); p = up.get(p)) {
      if (broken.has(`${ownerKey(d)}|${p}|${rule}`)) return true;
      // A container of the rule's own tag between the two: the block is in it whatever becomes of the one above.
      const n = tree && Object.hasOwn(tree.nodes, p) ? tree.nodes[p] : undefined;
      if (n?.kind === 'element' && n.tag === INLINE_RULES[rule]) return false;
      seen.add(p);
    }
    return false;
  };
  return introduced
    .filter((d) => !held(d))
    .map((d) => d.message)
    .join(' ');
}

/** "Home", "Home and About", "Home, About and Contact". */
const listed = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');

/** JSON with object keys in order, so two values that differ only in key order compare equal. */
const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  );

/** Where a finding about an old address is fixed: that address's row in Site settings, under Redirects. */
export const redirectPlace = (from: string) => `redirect:${from}`;

/** What Project health says of the old addresses of an imported site the website can't answer from its folder (#5961). */
function outsideFolderMessage(count: number, mount: string): string {
  const [what, it] =
    count === 1 ? ['One old address of the imported website is', 'it'] : [`${count} old addresses of the imported website are`, 'them'];
  return `${what} outside ${mount}/, the folder in the Public URL, so the website can’t keep ${it} working. Publish the website in the folder the old one was in, or at the root of its domain, or remove ${it} in Site settings, under Redirects.`;
}

/** What keeps an old address from sending visitors straight on, said as Project health and the Redirects list say it. */
export function redirectDiagnostic(p: Exclude<RedirectProblem, { kind: 'invalid' | 'pending' }>): Diagnostic {
  const site = redirectPlace(p.from);
  switch (p.kind) {
    case 'self':
      return {
        severity: 'error',
        code: 'REDIRECT_SELF',
        message: `The old address ${p.from} sends visitors to itself, so the website leaves it out. Send it somewhere else, or remove it, in Site settings under Redirects.`,
        site
      };
    case 'loop': {
      const round = loopText(p.cycle, p.from);
      const inLoop = p.cycle.some((f) => f.toLowerCase() === p.from.toLowerCase());
      return {
        severity: 'error',
        code: 'REDIRECT_LOOP',
        message: `${inLoop ? `The old address ${p.from} is part of a loop` : `The old address ${p.from} leads into a loop`} (${round}) that never arrives anywhere, so the website leaves it out. Send one of them to a page in Site settings, under Redirects.`,
        site
      };
    }
    case 'missing':
      return {
        severity: 'warning',
        code: 'REDIRECT_PATH_MISSING',
        message: `The old address ${p.from} sends visitors to ${p.to}, which the site does not have, so the website leaves it out until something is there.`,
        site
      };
    case 'chain':
      return {
        severity: 'warning',
        code: 'REDIRECT_CHAIN',
        message: `The old address ${p.from} reaches ${p.to} through ${listed(p.hops > p.via.length ? [...p.via, `${p.hops - p.via.length} more`] : p.via)}. The website sends visitors straight to ${p.to}; send ${p.from} there${p.temporary ? ', as a temporary redirect (302),' : ''} in Site settings, under Redirects, so it keeps arriving if ${p.hops === 1 ? 'that address changes' : 'one of those addresses changes'}.`,
        site
      };
  }
}

/**
 * A redirect that sends visitors to a section its page does not have (missingRedirectSections, #5729), said at its row
 * under Redirects: a static website's build follows the link on the redirect's page and stops on it, as on any link to
 * a missing section. Where the build follows none (a file's old address, a Node.js server), visitors only land at the
 * top of the page.
 */
export function redirectSectionDiagnostic(m: MissingRedirectSection): Diagnostic {
  const where = `#${m.id} on ${m.page.title} (${m.page.route})`;
  const lead =
    m.by.toLowerCase() === m.from.toLowerCase()
      ? `The old address ${m.from} sends visitors to ${where}, but that page has no section with that ID`
      : `The old address ${m.from} leads through ${m.by} to ${where}, but that page has no section with that ID`;
  const effect = m.stops ? 'so the website export stops on it' : 'so visitors land at the top of the page';
  const fix =
    m.by.toLowerCase() === m.from.toLowerCase()
      ? `Choose a section ${m.page.title} has, or remove #${m.id}, in Site settings under Redirects.`
      : `Choose a section ${m.page.title} has for ${m.by}, or remove #${m.id} from it, in Site settings under Redirects.`;
  return {
    severity: m.stops ? 'error' : 'warning',
    code: 'REDIRECT_SECTION_MISSING',
    message: `${lead}, ${effect}. ${fix}`,
    site: redirectPlace(m.from)
  };
}

/**
 * Schema and reference validation: IDs, references, nesting and routes, links to sections that do not exist, each
 * page's heading outline, layout styles that quietly undo each other (engine/layout-guardrails), and how reusable each
 * project component is. Save gates pass `sectionLinks: false`: section links, headings, layout guardrails and
 * reusability never block a save, so they need not be worked out. It is `coreValidation` and `adviceValidation`
 * joined, which the session works out apart, each once per state, so a save gate and Project health share the core.
 */
export function validateState(state: ProjectState, opts: { sectionLinks?: boolean } = {}): Diagnostic[] {
  const core = coreValidation(state);
  return opts.sectionLinks === false ? core.core : joinValidation(core, adviceValidation(state));
}

/**
 * The errors and warnings a change brings in (an unattended approval of a contributor's proposal that would is left for
 * the owner to review, #4341): every one `after` has more of than `before` did (validateState, sections' links and
 * advice included), each told apart by where it is, down to the field and the text it quotes, and counted, so a second
 * of the same kind in the same place is one more. One the project had already is the project's, not the change's.
 */
export function introducedProblems(before: ProjectState, after: ProjectState): Diagnostic[] {
  const keyOf = (d: Diagnostic) =>
    JSON.stringify([d.severity, d.code, d.message, d.owner?.kind, d.owner?.id, d.nodeId, d.site, d.entryId, d.prop, d.at, d.sample]);
  const serious = (d: Diagnostic) => d.severity === 'error' || d.severity === 'warning';
  const was = new Map<string, number>();
  for (const d of validateState(before).filter(serious)) was.set(keyOf(d), (was.get(keyOf(d)) ?? 0) + 1);
  return validateState(after)
    .filter(serious)
    .filter((d) => {
      const left = was.get(keyOf(d)) ?? 0;
      if (left) was.set(keyOf(d), left - 1);
      return !left;
    });
}

/** Adds what was found to the end of `out`, one by one: a list can be longer than a call's arguments may be. */
function append(out: Diagnostic[], found: readonly Diagnostic[]) {
  for (const d of found) out.push(d);
}

/** What a save gate checks, as `validateState(state, { sectionLinks: false })` reports it, and where the advice goes. */
export interface CoreValidation {
  core: Diagnostic[];
  /** The places in `core` the advice goes: the section links', then the rest's (see joinValidation). */
  at: readonly [number, number];
}

/** The advice only Project health shows: the links to missing sections, and the rest (see adviceValidation). */
export type AdviceValidation = readonly [links: Diagnostic[], rest: Diagnostic[]];

/**
 * Everything `validateState` checks but the advice (adviceValidation): what a save gate checks. Each finding is in the
 * order `validateState` reports it, and `at` records where the advice goes among them. With a session's `cache`, a part
 * of an earlier state's validation that reads the same in this state is used again (ValidationCache).
 */
export function coreValidation(state: ProjectState, cache?: ValidationCache): CoreValidation {
  const keep = cache ? cache.keeper(state) : freshKeeper(state);
  const out: Diagnostic[] = [
    ...keep.shared('site', () => siteDiagnostics(state)),
    ...keep.shared('definitions', () => definitionDiagnostics(state))
  ];
  for (const t of allTrees(state))
    append(
      out,
      keep.tree(t, 'core', () => treeDiagnostics(state, t))
    );
  for (const p of keep.cards)
    out.push({
      severity: 'error',
      code: 'CARD_LINK_INTERACTIVE',
      message: `${p.label}: ${p.what} sits inside a card that links somewhere, and a link or control cannot sit inside another. Move it out of the card, or remove the card's link.`,
      owner: p.owner,
      nodeId: p.nodeId,
      // Each card (or placement whose slot content sits in cards) is its own problem, whatever the content inside it is
      // called and however many cards hold it: a second broken card is new, while a button losing its state action, or
      // one of several cards losing its link, is not.
      site: `card:${p.nodeId}`
    });
  // The products and collections components show that the site's Shopify connection cannot resolve (#3218): each tree's
  // bindings are kept with the tree, and which are unresolved is asked of the connection the site has now.
  const bindings = [
    ...allTrees(state).flatMap((t) => keep.tree(t, 'shopifyBindings', () => treeShopifyBindings(t))),
    ...keep.shared('shopifyBindingDefaults', () => definitionShopifyBindings(state))
  ];
  // A shop section on a site with no store to read is said once, as that (SHOPIFY_UNCONNECTED, above): what it chose
  // can be chosen again only once a store is connected, and is checked again then.
  const storeless = new Set(
    out.flatMap((d) => (d.code === SHOPIFY_UNCONNECTED && d.owner && d.nodeId ? [`${d.owner.kind}:${d.owner.id}|${d.nodeId}`] : []))
  );
  for (const use of unresolvedShopifyBindings(state, bindings)) {
    if (!('definitionId' in use.place) && storeless.has(`${use.place.owner.kind}:${use.place.owner.id}|${use.place.nodeId}`)) continue;
    // One a placement's settings leave unused (a Product grid's other source) shows nothing from any store: not flagged.
    if (unusedShopifyPlace(state, use.place)) continue;
    out.push({
      severity: 'warning',
      code: 'SHOPIFY_BINDING_UNRESOLVED',
      message: unresolvedBindingMessage(state, use),
      ...('definitionId' in use.place
        ? { owner: { kind: 'component', id: use.place.definitionId } }
        : { owner: use.place.owner, nodeId: use.place.nodeId }),
      site: placeKey(use.place)
    });
  }
  // The links to sections that do not exist go here (adviceValidation).
  const linksAt = out.length;
  append(
    out,
    keep.shared('defaults', () => defaultDiagnostics(state))
  );
  // The page outlines, form names, run-time fonts, layout guardrails and reusability go here (adviceValidation).
  const adviceAt = out.length;
  append(out, structureDiagnostics(state, keep));
  // A required value left empty (a hand edit, or a swap, theme change or import that carried one over). A binding that
  // could pass an empty value is reported with the other binding problems.
  // One a rule may require where its condition can't be known in the editor (#4531) is a warning: never refused.
  const required = (p: RequiredProblem): Diagnostic => ({
    severity: p.maybe ? 'warning' : 'error',
    code: p.maybe ? 'PROP_REQUIRED_MAYBE_EMPTY' : 'PROP_REQUIRED_EMPTY',
    message: p.message,
    owner: p.owner,
    ...(p.nodeId ? { nodeId: p.nodeId } : {}),
    site: p.key
  });
  const defaults = keep.shared('requiredDefaults', () => requiredDefaults(state));
  append(out, defaults.problems.map(required));
  if (defaults.definitions.size)
    for (const t of allTrees(state))
      append(
        out,
        keep.tree(t, 'required', () => requiredPlacementProblems(state, t, defaults.definitions, false).map(required))
      );
  append(
    out,
    keep.shared('assets', () => assetSizeDiagnostics(state))
  );
  return { core: out, at: [linksAt, adviceAt] };
}

/** The site's pages, old addresses, collections and sources: what coreValidation reports first. */
function siteDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  const routes = new Map<string, string>();
  // How each address in `routes` is spelled by what has it: two spellings of one address (#6120) are named apart.
  const spelled = new Map<string, string>();
  // The addresses only a draft page holds: the first old address kept at one shares it, sending visitors on until the
  // draft is published and takes it over (#1363).
  const draftOnly = new Set<string>();
  if (!Object.hasOwn(state.pages, state.site.homePageId))
    out.push({ severity: 'error', code: 'HOME_MISSING', message: 'The site has no Home page.' });
  for (const id of state.site.pageOrder) {
    const p = state.pages[id];
    if (!p) {
      out.push({ severity: 'error', code: 'PAGE_MISSING', message: `Page order references missing page ${id}.` });
      continue;
    }
    const err = validateRoute(p.route);
    if (err) out.push({ severity: 'error', code: 'ROUTE_INVALID', message: `${p.title}: ${err}`, owner: { kind: 'page', id } });
    const key = addressKey(p.route);
    if (routes.has(key))
      out.push({
        severity: 'error',
        code: 'ROUTE_DUPLICATE',
        message: `${p.title} and ${routes.get(key)} share ${p.route}.`,
        owner: { kind: 'page', id }
      });
    if (!routes.has(key) && isDraftPage(state, p)) draftOnly.add(key);
    else draftOnly.delete(key);
    routes.set(key, p.title);
    spelled.set(key, p.route);
    if (p.language !== undefined && !isLanguageCode(p.language))
      out.push({
        severity: 'warning',
        code: 'LANGUAGE_INVALID',
        message: `${p.title}: “${shownValue(p.language)}” is not a language code, so the page uses the site language.`,
        owner: { kind: 'page', id }
      });
    if (p.updatedAt !== undefined && !isCalendarDate(p.updatedAt))
      out.push({
        severity: 'warning',
        code: 'PAGE_DATE_INVALID',
        message: `${p.title}: its revision date is not a calendar date written YYYY-MM-DD, so the sitemap gives none.`,
        owner: { kind: 'page', id },
        site: 'updatedAt'
      });
    const canonical = p.seo && typeof p.seo === 'object' ? p.seo.canonical : undefined;
    if (canonical !== undefined && !storedCanonical(canonical))
      out.push({
        severity: 'warning',
        code: 'CANONICAL_INVALID',
        message: `${p.title}: its canonical URL is not a full http(s) address, so its own public URL is used.`,
        owner: { kind: 'page', id },
        site: 'canonical'
      });
  }
  // Translations in the same language cannot tell visitors apart. Published ones then list none of their versions;
  // a draft only matters once it is published.
  for (const clash of translationClashes(state)) {
    const published = translationMembers(state, clash.group)
      .filter((p) => !isDraftPage(state, p))
      .map((p) => languageKey(pageLanguage(state.site, p)));
    const live = new Set(published).size < published.length;
    const effect = live
      ? 'Until then, the website lists none of their translations.'
      : 'Publishing the draft as it is would stop the website listing their translations.';
    out.push({
      severity: 'warning',
      code: 'TRANSLATION_LANGUAGE',
      message: `${translationClashMessage(clash)} ${effect}`,
      owner: { kind: 'page', id: clash.b.id }
    });
  }
  // Old addresses kept working: each is a route of its own, so nothing else may use it, and it names exactly one page,
  // collection entry, document or other address of the site.
  const redirects: unknown = state.site.redirects;
  if (redirects !== undefined && !Array.isArray(redirects))
    out.push({ severity: 'error', code: 'REDIRECT_INVALID', message: 'The list of old page addresses is damaged.' });
  let outsideFolder = 0;
  for (const r of Array.isArray(redirects) ? (redirects as unknown[]) : []) {
    const record = redirectRecord(r);
    if (!record) {
      out.push({ severity: 'error', code: 'REDIRECT_INVALID', message: 'An old page address is damaged.' });
      continue;
    }
    const { from, pageId, entryId, assetId, suffix, to } = record;
    if (record.oldUrl !== undefined && oldUrlPath(record.oldUrl) === null) {
      out.push({ severity: 'error', code: 'REDIRECT_INVALID', message: `The old address ${from} is damaged.` });
      continue;
    }
    // An imported one set aside (#5961) is no address of the website: it holds none, and only where it leads is checked.
    const parked = isParkedRedirect(record);
    if (parked && oldUrlOnSite(state.site, record.oldUrl) === null) outsideFolder++;
    const err = parked ? null : redirectSourceProblem(from);
    if (err) out.push({ severity: 'error', code: 'ROUTE_INVALID', message: `Old address ${from}: ${err}` });
    const asset = libraryFileAt(state, from);
    if (asset)
      out.push({
        severity: 'warning',
        code: 'REDIRECT_SHADOWED',
        message: `The old address ${from} is the address of “${asset.name}” in Assets, so visitors get that file and the redirect is left out. Remove the redirect in Site settings, under Redirects, or the file.`,
        site: redirectPlace(from)
      });
    if (typeof pageId === 'string' && !Object.hasOwn(state.pages, pageId))
      out.push({ severity: 'error', code: 'REDIRECT_TARGET', message: `The old address ${from} goes to a page that no longer exists.` });
    if (typeof entryId === 'string' && !findEntry(state, entryId))
      out.push({
        severity: 'error',
        code: 'REDIRECT_TARGET',
        message: `The old address ${from} goes to a collection entry that no longer exists.`
      });
    if (assetId !== undefined && !redirectDocument(state, assetId))
      out.push({
        severity: 'error',
        code: 'REDIRECT_TARGET',
        message: `The old address ${from} goes to a document that is no longer in Assets.`
      });
    const suffixErr = suffix === undefined ? null : documentSuffixProblem(suffix);
    if (suffixErr)
      out.push({
        severity: 'error',
        code: 'REDIRECT_PATH_INVALID',
        message: `The old address ${from} sends visitors to a document with ${suffix} after its address, which can’t be there: ${suffixErr} The website leaves it out until it is corrected in Site settings, under Redirects.`,
        site: redirectPlace(from)
      });
    const toErr = to === undefined ? null : redirectTargetProblem(to);
    if (toErr)
      out.push({
        severity: 'error',
        code: 'REDIRECT_PATH_INVALID',
        message: `The old address ${from} sends visitors to ${to}, which is not an address of the site: ${toErr} The website leaves it out until it is corrected in Site settings, under Redirects.`,
        site: redirectPlace(from)
      });
    if (parked) continue;
    const key = addressKey(from);
    const other = spelled.get(key);
    if (routes.has(key) && !draftOnly.delete(key))
      out.push({
        severity: 'error',
        code: 'ROUTE_DUPLICATE',
        message:
          other === undefined || other === from
            ? `${routes.get(key)} and the old address ${from} share ${from}.`
            : `${routes.get(key)} and the old address ${from} share an address: some hosts read ${other} and ${from} as one.`
      });
    routes.set(key, `The old address ${from}`);
    spelled.set(key, from);
  }
  // One finding for them all, as they are left out together and come back together (#5961).
  if (outsideFolder)
    out.push({
      severity: 'warning',
      code: 'REDIRECT_OUTSIDE_FOLDER',
      message: outsideFolderMessage(outsideFolder, siteMount(state.site)),
      site: 'redirect:'
    });
  // Where each leads as the website has it, followed through other old addresses (one kept at a draft's address too):
  // one that never arrives is left out of the website. One that is not an address of the site is named above.
  // One waiting for a term's archive to have a published post is no fault, as one leading to a draft is not (#2784).
  for (const p of resolveRedirects(state, 'website').problems)
    if (p.kind !== 'invalid' && p.kind !== 'pending') out.push(redirectDiagnostic(p));
  const published = publishedState(state);
  for (const from of overlongHostRules(published))
    out.push({ severity: 'warning', code: 'REDIRECT_TOO_LONG', message: overlongRuleMessage(from), site: redirectPlace(from) });
  // More rules than Cloudflare Pages reads (#3101): one finding for the whole list, fixed under Redirects.
  if (excessHostRules(published) !== null)
    out.push({ severity: 'warning', code: 'REDIRECT_TOO_MANY_RULES', message: excessRulesMessage(), site: 'redirect:' });
  for (const from of unwrittenApacheRules(published))
    out.push({ severity: 'warning', code: 'REDIRECT_UNWRITTEN', message: apacheRuleMessage(from), site: redirectPlace(from) });
  // Collections and their entries hold addresses of their own, in the same namespace.
  out.push(...collectionDiagnostics(state, routes));
  out.push(...sourceDiagnostics(state));
  for (const id of Object.keys(state.pages))
    if (!state.site.pageOrder.includes(id))
      out.push({ severity: 'error', code: 'PAGE_ORPHAN', message: `Page ${state.pages[id].title} is not in the page order.` });
  if (new Set(state.site.pageOrder).size !== state.site.pageOrder.length)
    out.push({ severity: 'error', code: 'PAGE_MISSING', message: 'The page order lists a page twice.' });
  for (const p of Object.values(state.pages)) {
    if ((p.route === '/') !== (p.id === state.site.homePageId))
      out.push({
        severity: 'error',
        code: 'HOME_ROUTE',
        message: p.route === '/' ? `${p.title} uses "/" but is not the Home page.` : `The Home page (${p.title}) must use "/".`,
        owner: { kind: 'page', id: p.id }
      });
  }
  out.push(...siteCodeDiagnostics(state.site));
  out.push(...storefrontDiagnostics(state));
  out.push(...shopSamplesDiagnostics(state));
  return out;
}

/**
 * The storefront's own pages the website leaves out, since the author has a page, an entry or a redirect at the address
 * (#3219): theirs stands, and a link to the storefront's page goes there.
 */
function storefrontDiagnostics(state: ProjectState): Diagnostic[] {
  if (!isShopifyConnection(state.site.shopify)) return [];
  const out: Diagnostic[] = [];
  const at = (route: string) =>
    Object.entries(STOREFRONT_PAGES).find(([, path]) => path === `${route.toLowerCase().replace(/\/+$/, '')}/`)?.[0];
  const add = (what: string, route: string, rest: Partial<Diagnostic>) => {
    const name = at(route);
    if (name)
      out.push({
        severity: 'warning',
        code: 'STOREFRONT_PAGE_REPLACED',
        message: `${what} is at ${STOREFRONT_PAGES[name as keyof typeof STOREFRONT_PAGES]}, so the website has it in place of the store’s own ${name} page, and links to that page go there. Give it another address to bring the store’s page back.`,
        ...rest
      });
  };
  for (const p of Object.values(state.pages))
    if (!isDraftPage(state, p)) add(`The page “${p.title}”`, p.route, { owner: { kind: 'page', id: p.id } });
  for (const e of siteEntries(state)) if (!isDraftEntry(e.entry)) add(`“${e.entry.title}”`, e.route, { entryId: e.entry.id });
  for (const [id, route] of Object.entries(collectionIndexRoutes(state)))
    add(`The index of “${state.collections[id]?.settings.name ?? id}”`, route, { owner: { kind: 'collection', id } });
  // As the website has them: one a hand edit broke, or that leads nowhere, is none.
  for (const r of Array.isArray(state.site.redirects) ? liveRedirects(publishedState(state)) : [])
    add('A redirect', r.from, { site: 'redirects' });
  return out;
}

/**
 * The site's own code, integrations, verification codes and Shopify connection as a hand edit can leave them: what the
 * website cannot use, it leaves out (shared/site-code.ts, shared/integrations.ts, shared/site-verification.ts,
 * shared/shopify/connection.ts), and says so here until the author corrects or removes it.
 */
function siteCodeDiagnostics(site: ProjectState['site']): Diagnostic[] {
  const out: Diagnostic[] = [];
  const code = (key: 'headCode' | 'globalCss', what: string, problem: (v: string) => CodeProblem | null) => {
    const v: unknown = site[key];
    if (v === undefined) return;
    const found = typeof v === 'string' ? problem(v) : { message: 'It is not text.', line: 1, column: 1 };
    if (found)
      out.push({
        severity: 'warning',
        code: 'SITE_CODE_INVALID',
        message: `${codeProblemText(what, found)} The website is built without it until it is corrected in Site settings.`,
        site: key
      });
  };
  code('headCode', 'Head code', headCodeProblem);
  code('globalCss', 'Custom CSS', globalCssProblem);
  const integrations: unknown = site.integrations;
  if (integrations !== undefined && (!integrations || typeof integrations !== 'object' || Array.isArray(integrations)))
    out.push({
      severity: 'warning',
      code: 'INTEGRATION_INVALID',
      message: 'The site’s integrations are not a set of settings, so the website is built without them.',
      site: 'integrations'
    });
  else if (integrations) {
    for (const key of unknownIntegrations(site))
      out.push({
        severity: 'warning',
        code: 'INTEGRATION_INVALID',
        message: `“${key}” is not an integration SiteOrigin Studio has (${INTEGRATIONS.map((i) => i.id).join(', ')}), so the website is built without it. Remove it, or add the integration in Site settings.`,
        site: `integrations.${key}`
      });
    for (const { id, name } of INTEGRATIONS) {
      const problem = integrationProblem(site, id);
      if (problem)
        out.push({
          severity: 'warning',
          code: 'INTEGRATION_INVALID',
          message: `${name} has settings it cannot use, so the website is built without it. ${problem} Correct it in Site settings.`,
          site: `integrations.${id}`
        });
    }
  }
  // A consent setting a hand edit left as something other than on or off still asks: a typo never loads trackers unasked.
  if (site.privacyConsent !== undefined && typeof site.privacyConsent !== 'boolean')
    out.push({
      severity: 'warning',
      code: 'INTEGRATION_INVALID',
      message:
        'The site’s consent setting is not on or off, so the website asks visitors for consent until it is set again in Site settings.',
      site: 'privacyConsent'
    });
  for (const { field, message } of verificationProblems(site))
    out.push({ severity: 'warning', code: 'VERIFICATION_INVALID', message, site: field });
  // A Shopify connection a hand edit broke sends nothing anywhere: the website is built without its Shopify library.
  if (site.shopify !== undefined) {
    const problem = shopifyConnectionProblem(site.shopify);
    if (problem)
      out.push({
        severity: 'warning',
        code: 'SHOPIFY_CONNECTION_INVALID',
        message: `The site’s Shopify connection cannot be used: ${problem} The website is built without its Shopify library until the connection is corrected.`,
        site: 'shopify'
      });
  }
  return out;
}

/**
 * The site's own sample shop (#5045), which the editor shows in the shop components while the site has no store: one a
 * hand edit broke is not shown at all, and a picture of it the project does not have is left out.
 */
function shopSamplesDiagnostics(state: ProjectState): Diagnostic[] {
  if (state.site.shopSamples === undefined) return [];
  const read = readShopSamples(state.site.shopSamples);
  if (!read.ok)
    return [
      {
        severity: 'warning',
        code: 'SHOP_SAMPLES_INVALID',
        message: `The site’s sample shop cannot be read: ${read.problem}. The editor shows its built-in sample products until it is corrected.`,
        site: 'shopSamples'
      }
    ];
  const missing = [...new Set(shopSampleAssetIds(read.samples))].filter((id) => {
    const asset = Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    return !asset || !isPictureAsset(asset);
  });
  return missing.map((id): Diagnostic => ({
    severity: 'warning',
    code: 'SHOP_SAMPLES_INVALID',
    message: `The site’s sample shop shows the image “${id}”, which is not an image in the project, so the editor shows it with no picture.`,
    site: `shopSamples:${id}`
  }));
}

/** Component definitions (computed lists, UI state, designs and their bindings) and the links their defaults hold. */
function definitionDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  // Computed lists (a hand-edited definition): a feed this version knows, and a whole-number limit.
  for (const def of Object.values(state.components)) {
    for (const [k, p] of Object.entries(def.properties ?? {})) {
      if (p?.type !== 'list' || p.feed === undefined) continue;
      if (!(LIST_FEEDS as readonly unknown[]).includes(p.feed) || (p.max !== undefined && !(Number.isInteger(p.max) && p.max >= 0)))
        out.push({
          severity: 'error',
          code: 'FEED_INVALID',
          message: `${def.name}: "${p.label ?? k}" is filled from a collection's entries in a way this version cannot read. Its feed must be "entries", and its limit a whole number.`,
          owner: { kind: 'component', id: def.id }
        });
    }
  }
  // Property rules and conditional defaults (#4531): each condition names a choice or yes/no property of the component,
  // with one of its values, or a variant axis with one of its options, and no property's rules read it back in a circle.
  // A change that removes what one names (a property, an option, an axis) is refused for what it leaves.
  for (const def of Object.values(state.components))
    for (const p of propRuleProblems(def))
      out.push({
        severity: 'error',
        code: 'PROP_RULE_INVALID',
        message: `${def.name}: ${p.message}`,
        owner: { kind: 'component', id: def.id },
        site: `prop-rule:${p.prop}:${p.site}`
      });
  // A part variable or a handle that belongs to variant options (#5625) names options its component has. One that names
  // an option a hand edit took away is offered on no placement, while what placements saved for it is kept and written.
  // Told by its component and counted (`site`), so renaming the component or putting one of them right is no new problem.
  for (const def of Object.values(state.components)) {
    const parts = def.parts as unknown;
    if (def.kind !== 'code' || !parts || typeof parts !== 'object' || Array.isArray(parts)) continue;
    if (!(def.handles || Object.values(def.parts).some((p) => p && typeof p === 'object' && p.variables))) continue;
    for (const message of [...partVariablesProblems(def), ...handlesProblems(def)])
      out.push({
        severity: 'error',
        code: 'VARIABLE_DECLARATION_INVALID',
        message: `${def.name}: ${message}`,
        owner: { kind: 'component', id: def.id },
        site: 'variables'
      });
  }
  // So is a default that follows a choice on any setting of a contact form or a design that places one, however deep:
  // where visitors' messages go is checked, by the assistant's approval and a live session's guests, against one default
  // (#1128), and a design that places a form may pass any of its settings on to it (code as its source likes).
  const followers = Object.values(state.components).filter((d) => Object.values(d.properties ?? {}).some((s) => hasConditionalDefaults(s)));
  if (followers.length) {
    const routes = formDestinationLookup(state);
    const placing = formPlacing(state);
    for (const def of followers) {
      if (!placing.has(def.id)) continue;
      for (const [name, s] of Object.entries(def.properties)) {
        if (!hasConditionalDefaults(s) || out.some((d) => d.site === `prop-rule:${name}:defaults` && d.owner?.id === def.id)) continue;
        const why = routes(def.id, name)
          ? 'decides where a contact form sends visitors’ messages'
          : sendsFormMessages(def)
            ? 'is a setting of a contact form'
            : 'is a setting of a design that places a contact form, which may decide where it sends visitors’ messages';
        out.push({
          severity: 'error',
          code: 'PROP_RULE_INVALID',
          message: `${def.name}: “${s.label}” ${why}, so its default can’t follow a choice.`,
          owner: { kind: 'component', id: def.id },
          site: `prop-rule:${name}:routing`
        });
      }
    }
  }
  // Component definitions: one root to carry the component, bindings that resolve in scope, and declared parts.
  for (const def of Object.values(state.components)) {
    const owner = { kind: 'component', id: def.id };
    const declared: unknown = def.state;
    if (declared !== undefined) {
      // UI state is read and changed by a managed design; a code component keeps its own in its source.
      if (def.kind !== 'managed' || !declared || typeof declared !== 'object' || Array.isArray(declared))
        out.push({
          severity: 'error',
          code: 'STATE_INVALID',
          message: `${def.name}: ${def.kind !== 'managed' ? 'a code component declares UI state, which only a managed design can read and change' : 'its UI state is not in the expected form'}.`,
          owner,
          site: 'state'
        });
      else {
        const names = Object.keys(declared);
        if (names.length > MAX_UI_STATES)
          out.push({
            severity: 'error',
            code: 'STATE_INVALID',
            message: `${def.name}: it declares ${names.length} UI state variables; a component can have at most ${MAX_UI_STATES}.`,
            owner,
            site: 'state-limit'
          });
        for (const name of names) {
          const problem = uiStateProblem(def, name, (declared as Record<string, unknown>)[name]);
          if (problem)
            out.push({ severity: 'error', code: 'STATE_INVALID', message: `${def.name}: ${problem}`, owner, site: `state:${name}` });
        }
      }
    }
    // A part rendered once per list item names a list of the code component's own (see PartDef.list).
    for (const [pid, part] of Object.entries(def.parts ?? {})) {
      const list = part && typeof part === 'object' ? (part as { list?: unknown }).list : undefined;
      if (list === undefined) continue;
      const schema = typeof list === 'string' && Object.hasOwn(def.properties ?? {}, list) ? def.properties[list] : undefined;
      const problem =
        def.kind !== 'code'
          ? 'only a code component declares the list a part repeats over; a design shows it with a repeat'
          : pid === 'root'
            ? 'the root part is the whole component, so it repeats over no list'
            : typeof list !== 'string'
              ? 'the list it repeats over is not named by a property name'
              : !schema
                ? `it repeats over "${list}", which is not one of its properties`
                : schema.type !== 'list' || schema.feed
                  ? `it repeats over "${list}", which is not a list that keeps its own items`
                  : null;
      // Harmless while it stands (the part is styled for every item together), so it never blocks an edit.
      if (problem)
        out.push({
          severity: 'warning',
          code: 'PART_LIST',
          message: `${def.name}: part "${pid}": ${problem}.`,
          owner,
          site: `part-list:${pid}`
        });
    }
    if (def.kind !== 'managed') continue;
    if (!def.tree) {
      out.push({
        severity: 'error',
        code: 'COMPONENT_ROOT',
        message: `${def.name}: the component has no design to show.`,
        owner,
        site: 'root:unrendered'
      });
      continue;
    }
    const tree = def.tree;
    const rootProblem = componentRootProblem(tree);
    // Extra top-level elements beside one that renders are one problem however many there are, so putting them right
    // step by step is never a new one; a design left with nothing to carry the component (no root, or a repeat or slot
    // first) is another.
    if (rootProblem)
      out.push({
        severity: 'error',
        code: 'COMPONENT_ROOT',
        message: `${def.name}: ${rootProblem.message}`,
        owner,
        nodeId: tree.rootIds[1] ?? tree.rootIds[0],
        site: rootProblem.renders ? 'root' : 'root:unrendered'
      });
    for (const [pid, part] of Object.entries(def.parts)) {
      if (!tree.nodes[part.nodeId])
        out.push({
          severity: 'error',
          code: 'PART_MISSING',
          message: `${def.name}: part "${pid}" refers to an element that no longer exists.`,
          owner
        });
    }
    const visited = new Set<string>();
    // What the elements of a collection loop read of its entries is checked with the loop (see ./collection-sources).
    const inLoop = loopMembers(tree);
    const check = (id: string, inRepeat: boolean) => {
      const n = tree.nodes[id];
      if (!n || visited.has(id)) return;
      visited.add(id);
      for (const slot of bindingSlots(n)) {
        // The property turning a category filter on is checked with the rest of the filter, below.
        if (slot.field === 'filter') continue;
        if (inLoop.has(id) && readsRowField(slot)) continue;
        const condition = slot.field === 'when' || slot.field === 'unless';
        if (condition && slot.value !== undefined && !conditionShapeValid(slot.value)) {
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: ${nodeLabel(n)} has a ${slot.field} condition that is neither a property, a list item field, UI state, nor a comparison of one with a value.`,
            owner,
            nodeId: id
          });
          continue;
        }
        // A read of state that also names a property or an item field would be read as one by some and the other by others.
        if (
          !condition &&
          slot.value &&
          typeof slot.value === 'object' &&
          Object.hasOwn(slot.value, '$state') &&
          !plainBinding(slot.value)
        ) {
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: ${nodeLabel(n)} reads UI state and something else at once as its ${slot.field}; read one of them.`,
            owner,
            nodeId: id,
            site: `${id}|${slot.field}|${slot.prop ?? ''}`
          });
          continue;
        }
        const b = condition ? conditionRef(slot.value) : isBindingRef(slot.value) ? slot.value : undefined;
        if (!b) continue;
        if (isEntryBinding(b)) {
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: ${nodeLabel(n)} shows the entry field "${b.$entry}", which only a collection's layout can.`,
            owner,
            nodeId: id,
            site: `${id}|${slot.field}|${slot.prop ?? ''}`
          });
          continue;
        }
        if (isStateRef(b)) {
          const comparison = condition && isComparison(slot.value) ? slot.value : undefined;
          const problem =
            typeof b.$state === 'string'
              ? stateRefProblem(state, def, { node: n, field: slot.field, prop: slot.prop, comparison }, b)
              : 'reads UI state without naming it.';
          if (problem)
            out.push({
              severity: 'error',
              code: 'BINDING_INVALID',
              message: `${def.name}: ${nodeLabel(n)} ${problem}`,
              owner,
              nodeId: id,
              site: `${id}|${slot.field}|${slot.prop ?? ''}`
            });
          continue;
        }
        if ('$prop' in b && !(b.$prop in def.properties))
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: an element uses the property "${b.$prop}", which the component does not have.`,
            owner,
            nodeId: id
          });
        else if ('$prop' in b && b.field !== undefined && !boundSchema(def, id, b))
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: an element uses the field "${b.field}" of "${b.$prop}", which is not a field of that property.`,
            owner,
            nodeId: id
          });
        if ('$item' in b && !inRepeat)
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: an element shows a list item field outside its list.`,
            owner,
            nodeId: id
          });
        else if ('$item' in b && !boundSchema(def, id, b))
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: an element shows the item field "${b.$item}", which its list does not have.`,
            owner,
            nodeId: id
          });
        const schema = ('$prop' in b || inRepeat) && boundSchema(def, id, b);
        const comparison = condition && isComparison(slot.value) ? slot.value : undefined;
        const problem = schema ? bindingProblem(state, { node: n, field: slot.field, prop: slot.prop, comparison }, schema) : null;
        if (problem)
          out.push({
            severity: 'error',
            code: 'BINDING_INVALID',
            message: `${def.name}: ${nodeLabel(n)} ${problem}`,
            owner,
            nodeId: id,
            site: `${id}|${slot.field}|${slot.prop ?? ''}`
          });
      }
      if (Object.hasOwn(n, 'stateAction')) {
        const action = (n as { stateAction?: unknown }).stateAction;
        const problem = n.kind !== 'link' ? 'changes UI state, which only a button can.' : stateActionProblem(def, action, id);
        if (problem)
          out.push({
            severity: 'error',
            code: 'STATE_ACTION_INVALID',
            message: `${def.name}: ${nodeLabel(n)} ${problem}`,
            owner,
            nodeId: id,
            site: `${id}|stateAction`
          });
      }
      // A dialog or drawer that cannot work would show as an ordinary container in its place, so it is refused.
      const overlay = overlayProblem(def, n);
      if (overlay)
        out.push({
          severity: 'error',
          code: 'OVERLAY_INVALID',
          message: `${def.name}: ${nodeLabel(n)} ${overlay}`,
          owner,
          nodeId: id,
          site: `${id}|overlay`
        });
      // Content that cannot come into view as its state shows it would simply show, so the choice is refused.
      const enter = stateEnterProblem(def, n);
      if (enter)
        out.push({
          severity: 'error',
          code: 'STATE_ENTER_INVALID',
          message: `${def.name}: ${nodeLabel(n)} ${enter}`,
          owner,
          nodeId: id,
          site: `${id}|stateEnter`
        });
      // A filter that does not work leaves the items as a plain list, every one showing. Reported, never blocking: a
      // design keeps its filter while it is off, and an edit to it (a card made a component of its own) still saves.
      const filter =
        Object.hasOwn(n, 'filter') && n.kind !== 'repeat' ? 'has a category filter, which only a repeat can.' : repeatFilterProblem(def, n);
      if (filter)
        out.push({
          severity: 'warning',
          code: 'FILTER_INVALID',
          message: `${def.name}: ${nodeLabel(n)} ${filter} Its items all show, without category buttons.`,
          owner,
          nodeId: id,
          site: `${id}|filter`
        });
      for (const cl of childLists(n)) cl.ids.forEach((c) => check(c, inRepeat || n.kind === 'repeat'));
    };
    tree.rootIds.forEach((r) => check(r, false));
  }
  // A default shows in every placement that keeps it, and its page links are counted and moved like any other link,
  // so one whose page or document is gone is broken there too.
  for (const def of Object.values(state.components)) {
    const owner = { kind: 'component', id: def.id };
    // A list's own default items, and the default each new item's fields start with, read by their schema: only
    // what a link property or rich text holds is a link.
    const defaults = Object.entries(def.properties ?? {}).flatMap(([name, schema]) => [
      { label: schema?.label || name, links: linksOf(schema, schema?.default) },
      ...(schema?.type === 'list'
        ? Object.entries(schema.fields ?? {}).map(([f, field]) => ({
            label: `${schema.label || name} › ${field?.label || f}`,
            links: linksOf(field, field?.default)
          }))
        : [])
    ]);
    for (const { label, links } of defaults) {
      const broken = new Set<'page' | 'document' | 'entry' | 'collection'>();
      for (const l of links) {
        if (l.type === 'entry' && !findEntry(state, l.target)) broken.add('entry');
        if (l.type === 'collection' && !Object.hasOwn(state.collections ?? {}, l.target)) broken.add('collection');
        if (l.type === 'page' && !Object.hasOwn(state.pages, l.target)) broken.add('page');
        if (
          l.type === 'document' &&
          !isLinkedFileKind((Object.hasOwn(state.assets.assets, l.target) ? state.assets.assets[l.target] : undefined)?.kind)
        )
          broken.add('document');
      }
      const what = `${def.name}: the default “${label}” links to`;
      if (broken.has('page')) out.push({ severity: 'error', code: 'LINK_BROKEN', message: `${what} a page that no longer exists.`, owner });
      if (broken.has('document'))
        out.push({
          severity: 'error',
          code: 'LINK_BROKEN',
          message: `${what} a document that is no longer in Assets. Choose another destination for it.`,
          owner
        });
      if (broken.has('entry'))
        out.push({
          severity: 'error',
          code: 'LINK_BROKEN',
          message: `${what} a collection entry that no longer exists. Choose another destination for it.`,
          owner
        });
      if (broken.has('collection'))
        out.push({
          severity: 'error',
          code: 'LINK_BROKEN',
          message: `${what} a collection that no longer exists. Choose another destination for it.`,
          owner
        });
    }
  }
  return out;
}

/**
 * One document's problems, as coreValidation reports them for each tree in turn: its nodes and how they hold each other,
 * the links, pictures and alternative text in its values, its buttons, menu links and empty sections, and its forms.
 * It reads its own tree, the components, the library, collections and the pages' other fields, never another page's tree.
 */
function treeDiagnostics(state: ProjectState, { owner, tree, label }: CheckedTree): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Map<string, number>();
  const visit = (ids: string[]) => {
    for (const id of ids) {
      seen.set(id, (seen.get(id) ?? 0) + 1);
      const n = tree.nodes[id];
      if (!n) {
        out.push({ severity: 'error', code: 'NODE_MISSING', message: `${label}: missing node ${id}.`, owner });
        continue;
      }
      if ((seen.get(id) ?? 0) > 1) {
        out.push({ severity: 'error', code: 'NODE_SHARED', message: `${label}: node ${id} appears twice.`, owner, nodeId: id });
        continue;
      }
      for (const cl of childLists(n)) visit(cl.ids);
    }
  };
  visit(tree.rootIds);
  for (const n of Object.values(tree.nodes)) {
    // Every tree, a theme's copy too: the site shows a plain line, or the default icon, for what cannot be drawn.
    const divider = dividerProblem(n, state.assets.assets);
    if (divider)
      out.push({
        severity: 'error',
        code: 'DIVIDER_INVALID',
        message: `${label}: ${nodeLabel(n)} ${divider}`,
        owner,
        nodeId: n.id,
        site: `${n.id}|shape`
      });
    // A language's own header or footer (src/shared/shell-languages.ts) is marked on that part's top-level nodes alone.
    if (Object.hasOwn(n, 'language')) {
      if (owner.kind !== 'shell' || !tree.rootIds.includes(n.id))
        out.push({
          severity: 'error',
          code: 'SHELL_LANGUAGE_MISPLACED',
          message: `${label}: ${displayName(state, n)} is marked as shown in one language, which only a top-level part of the shared header or footer can be.`,
          owner,
          nodeId: n.id
        });
      else if (!isShellLanguageMark(n.language))
        out.push({
          severity: 'error',
          code: 'SHELL_LANGUAGE_INVALID',
          message: `${label}: ${displayName(state, n)} is marked with the language “${shownValue(n.language)}”, which is not a language code in lower case, such as “es”.`,
          owner,
          nodeId: n.id
        });
    }
    // A lock (#2404) is `true` or absent, and only on the content of a page or the shared header or footer.
    if (Object.hasOwn(n, 'locked') && (n.locked !== true || (owner.kind !== 'page' && owner.kind !== 'shell')))
      out.push({
        severity: 'error',
        code: 'NODE_LOCK_INVALID',
        message: `${label}: ${displayName(state, n)} is marked locked${n.locked === true ? ', which only a section or element of a page or the shared header or footer can be' : ` with “${shownValue(n.locked)}”, where a lock is true or left out`}.`,
        owner,
        nodeId: n.id
      });
    if (n.kind === 'instance') {
      const def = state.components[n.definitionId];
      if (!def)
        out.push({ severity: 'error', code: 'DEF_MISSING', message: `${label}: ${n.definitionId} is not installed.`, owner, nodeId: n.id });
      // A table changed by hand into a shape it cannot have shows only the rows it can, so it is reported.
      else
        for (const [k, schema] of Object.entries(def.properties)) {
          // A computed list shows what a collection's entries give it, whatever is stored.
          if (schema.type === 'list' && !schema.feed && Object.hasOwn(n.props, k))
            for (const id of duplicateItemIds(n.props[k]))
              out.push({
                severity: 'error',
                code: 'LIST_ITEM_DUPLICATE',
                message: `${label}: ${duplicateItemMessage(displayName(state, n), schema, id)}`,
                owner,
                nodeId: n.id,
                site: `${n.id}|${k}|${id}`
              });
          if (schema.type === 'object' && Object.hasOwn(n.props, k) && !isBinding(n.props[k])) {
            // An object edited by hand: a field it does not have, or one missing, is reported; the site shows the rest.
            let problem: string | null = null;
            try {
              if (sortedJson(normalizeObject(schema, n.props[k], state, schema.label, n.props[k])) !== sortedJson(n.props[k]))
                problem = 'it is not saved in the form the editor shows';
            } catch (e) {
              problem = e instanceof EngineError ? e.message : 'it is not an object of its fields';
            }
            if (problem)
              out.push({
                severity: 'warning',
                code: 'OBJECT_DAMAGED',
                message: `${label}: “${schema.label}” in ${displayName(state, n)} cannot be read as saved (${problem}). Set it again in the Inspector.`,
                owner,
                nodeId: n.id
              });
            continue;
          }
          if (schema.type !== 'table' || !Object.hasOwn(n.props, k) || isBinding(n.props[k])) continue;
          // A pure check of a saved value: whatever it throws, the project still opens and says what is wrong.
          let problem: string | null = null;
          try {
            if (sortedJson(normalizeTable(n.props[k], schema.label, tableCell(state))) !== sortedJson(n.props[k]))
              problem = 'it is not saved in the form the editor shows';
          } catch (e) {
            problem = e instanceof EngineError ? e.message : 'it has a value that is not a table';
          }
          if (problem)
            out.push({
              severity: 'warning',
              code: 'TABLE_DAMAGED',
              message: `${label}: part of a table in ${displayName(state, n)} cannot be read (${problem}). Editing the table keeps the rows and columns that can.`,
              owner,
              nodeId: n.id
            });
        }
    }
    if (n.kind === 'instance') append(out, shopifyBindingDiagnostics(state, n, owner, label));
    if (!seen.has(n.id))
      out.push({
        severity: 'warning',
        code: 'NODE_DETACHED',
        message: `${label}: ${displayName(state, n)} is not attached to the tree.`,
        owner,
        nodeId: n.id
      });
  }
  // References inside literal values
  // A computed list's stored items are never shown (a collection's entries fill it), so what they hold is not a picture.
  let ignored = new Set<unknown>();
  // An audio property's values (#1945), by reference: a recording, never a picture, and with nothing to describe.
  let recordings = new Set<unknown>();
  /**
   * A header placement's logo shown beside the site name (#4081), by reference: Foundation's header shows it
   * decorative there, so its description is never read and none is asked for.
   */
  let besideName: unknown;
  /** A project component's placement as it shows, with the defaults it follows filled in (#2831). */
  const shownNodes = new Map<string, GraphNode>();
  const walk = (v: unknown, nodeId: string, shown = true) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, nodeId, shown && !ignored.has(v)));
    if (!v || typeof v !== 'object' || isBinding(v)) return;
    const o = v as Record<string, unknown>;
    if (recordings.has(v)) {
      const id = typeof o.assetId === 'string' ? o.assetId : undefined;
      const a = id !== undefined && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
      if (id !== undefined && !a)
        out.push({
          severity: 'error',
          code: 'ASSET_MISSING',
          message: `${label}: an audio player plays a recording that is no longer in Assets. Choose another recording for it.`,
          owner,
          nodeId
        });
      else if (a && a.kind !== 'audio' && shown)
        out.push({
          severity: 'error',
          code: 'ASSET_NOT_AUDIO',
          message: `${label}: an audio player plays “${a.name}”, which is a ${a.kind}, not a recording. Choose a recording instead.`,
          owner,
          nodeId,
          site: `${nodeId}|${a.id}`
        });
      return;
    }
    if (o.type === 'page' && typeof o.target === 'string' && !state.pages[o.target])
      out.push({
        severity: 'error',
        code: 'LINK_BROKEN',
        message: `${label}: a link points to a page that no longer exists.`,
        owner,
        nodeId
      });
    if (o.type === 'collection' && typeof o.target === 'string' && !Object.hasOwn(state.collections ?? {}, o.target))
      out.push({
        severity: 'error',
        code: 'LINK_BROKEN',
        message: `${label}: a link goes to the list of a collection that no longer exists. Choose another destination for it.`,
        owner,
        nodeId
      });
    if (o.type === 'entry' && typeof o.target === 'string' && !findEntry(state, o.target))
      out.push({
        severity: 'error',
        code: 'LINK_BROKEN',
        message: `${label}: a link goes to a collection entry that no longer exists. Choose another destination for it.`,
        owner,
        nodeId
      });
    const asset =
      typeof o.assetId === 'string' && Object.hasOwn(state.assets.assets, o.assetId) ? state.assets.assets[o.assetId] : undefined;
    // A video property's library video (#1899) is a video, not a picture: it needs no description of its own. The
    // library says which a lone { assetId } is, since a background picture has that shape too.
    const video = isVideoValue(v) && asset?.kind === 'video';
    if (typeof o.assetId === 'string' && !asset)
      out.push({
        severity: 'error',
        code: 'ASSET_MISSING',
        message: `${label}: ${isVideoValue(v) ? 'a video plays' : 'an image references'} a missing asset.`,
        owner,
        nodeId
      });
    else if (asset && !video && asset.kind !== 'image' && shown)
      out.push({
        severity: 'error',
        code: 'ASSET_NOT_IMAGE',
        message: `${label}: an image shows “${asset.name}”, which is a ${asset.kind}, not a picture. Choose an image instead.`,
        owner,
        nodeId,
        site: `${nodeId}|${asset.id}`
      });
    if (
      o.type === 'document' &&
      typeof o.target === 'string' &&
      !isLinkedFileKind((Object.hasOwn(state.assets.assets, o.target) ? state.assets.assets[o.target] : undefined)?.kind)
    )
      out.push({
        severity: 'error',
        code: 'LINK_BROKEN',
        message: `${label}: a link goes to a document that is no longer in Assets. Choose another destination for it.`,
        owner,
        nodeId
      });
    // A section heading or a picture between paragraphs belongs to a post's text (an import or a hand edit can put one
    // in a page's): it shows, but the text's own editors cannot keep it.
    if ((o.type === 'h2' && Array.isArray(o.spans)) || (o.type === 'image' && typeof o.assetId === 'string' && !('label' in o)))
      out.push({
        severity: 'warning',
        code: 'ARTICLE_BLOCK',
        message: `${label}: text holds a ${o.type === 'h2' ? 'section heading' : 'picture'} that only a post's text can hold. Editing that text drops it; change it in the inspector.`,
        owner,
        nodeId,
        site: `${nodeId}|article`
      });
    // A lone { assetId } is a picture missing its description when the library holds a picture by that ID (#1899).
    if (
      'assetId' in o &&
      o.assetId &&
      !(isVideoValue(v) && asset?.kind !== 'image') &&
      !o.decorative &&
      v !== besideName &&
      typeof o.alt !== 'object' &&
      !String(o.alt ?? '').trim() &&
      owner.kind !== 'component'
    )
      out.push({
        severity: 'warning',
        code: 'ALT_MISSING',
        message: `${label}: an image has no alt text.`,
        owner,
        nodeId,
        ...withField(contentFieldHolding(state, shownNodes.get(nodeId) ?? tree.nodes[nodeId], (x) => x === v))
      });
    Object.values(o).forEach((x) => walk(x, nodeId, shown));
  };
  for (const n of Object.values(tree.nodes)) {
    const props = n.kind === 'instance' ? state.components[n.definitionId]?.properties : undefined;
    ignored = new Set(
      Object.entries(props ?? {}).flatMap(([k, sch]) =>
        sch.type === 'list' && sch.feed && n.kind === 'instance' && Array.isArray(n.props[k]) ? [n.props[k]] : []
      )
    );
    // A project component's placement shows the defaults it has no value of its own for (#2831): they are checked as
    // its content, as a theme placement's copies are.
    const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    const inherited =
      n.kind === 'instance' && def?.owner === 'project'
        ? Object.entries(def.properties).filter(([k, sch]) => !Object.hasOwn(n.props, k) && !(sch.type === 'list' && sch.feed))
        : [];
    const shownProps =
      n.kind === 'instance' && inherited.length
        ? { ...Object.fromEntries(inherited.map(([k, sch]) => [k, sch.default])), ...n.props }
        : undefined;
    if (shownProps && n.kind === 'instance') shownNodes.set(n.id, { ...n, props: shownProps });
    besideName =
      n.kind === 'instance' && headerLogoBesideName(state, def, shownProps ?? n.props) ? (shownProps ?? n.props).logo : undefined;
    recordings = new Set();
    if (n.kind === 'instance')
      for (const [k, sch] of Object.entries(props ?? {}))
        if (Object.hasOwn(shownProps ?? n.props, k)) audioValuesIn(sch, (shownProps ?? n.props)[k], recordings);
    // Style rules hold no content: a background image in one is checked with the other styles, and describes nothing.
    const {
      styles: _styles,
      overrides: _overrides,
      itemOverrides: _items,
      ...content
    } = n as GraphNode & { overrides?: unknown; itemOverrides?: unknown };
    if (shownProps) (content as { props?: unknown }).props = shownProps;
    walk(content, n.id);
  }
  // A page list's card with no image of its own shows its page's sharing image, which needs a description too.
  if (owner.kind !== 'component')
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance') continue;
      for (const [prop, schema] of Object.entries(state.components[n.definitionId]?.properties ?? {})) {
        const field = schema.type === 'list' ? schema.pageTeaser?.image : undefined;
        const items = Object.hasOwn(n.props, prop) ? n.props[prop] : schema.default;
        if (!field || schema.type !== 'list' || !Array.isArray(items)) continue;
        for (const item of items as Array<Record<string, unknown>>) {
          // Only an image the card takes from its page: one of its own is checked with the other literal images.
          if (!item || typeof item !== 'object' || !followsPage(item[field])) continue;
          const shown = effectiveItem(state, schema, item);
          const image = shown === item ? undefined : (shown[field] as ImageValue | undefined);
          if (!image?.assetId || String(image.alt ?? '').trim()) continue;
          const title = String(shown[schema.pageTeaser!.title] ?? '').trim() || schema.itemLabel;
          out.push({
            severity: 'warning',
            code: 'ALT_MISSING',
            message: `${label}: the “${title}” card shows its page’s sharing image, which has no alt text. Add suggested alt text to the image in the library, or choose an image for the card.`,
            owner,
            nodeId: n.id,
            assetId: image.assetId
          });
        }
      }
    }
  if (owner.kind !== 'component') {
    // A payment button that goes nowhere is the payment check's to report in Project health (PAYMENT_LINK, #5508),
    // which says why; the Inspector and the export's receipt still name it a button with no link.
    const payment = (b: { nodeId: string; link?: ContentField }) => {
      const n = Object.hasOwn(tree.nodes, b.nodeId) ? tree.nodes[b.nodeId] : undefined;
      const v =
        n?.kind === 'link'
          ? n.link
          : n?.kind === 'instance' && b.link && !b.link.itemId && !b.link.field
            ? // The placement's own value, else (left out) the component's default, as the button shows it.
              Object.hasOwn(n.props, b.link.prop)
              ? n.props[b.link.prop]
              : (state.components[n.definitionId]?.properties[b.link.prop] as { default?: unknown } | undefined)?.default
            : undefined;
      return !!v && typeof v === 'object' && (v as LinkValue).type === 'payment';
    };
    for (const b of unlinkedButtons(state, tree))
      if (!payment(b))
        out.push({
          severity: 'warning',
          code: 'BUTTON_UNLINKED',
          message: `${label}: the “${b.label}” button has no link, so visitors won’t see it. Choose where it goes, or hide the button.`,
          owner,
          nodeId: b.nodeId,
          ...withField(b.link ?? (tree.nodes[b.nodeId]?.kind === 'link' ? { prop: 'link' } : undefined))
        });
    for (const m of unlinkedMenuLinks(state, tree))
      out.push({
        severity: 'warning',
        code: 'MENU_LINK_UNLINKED',
        message: `${label}: the “${m.label}” menu link has no destination, so it goes nowhere. Choose where it goes, or remove it from the menu.`,
        owner,
        nodeId: m.nodeId
      });
    for (const s of unlinkedSocialLinks(state, tree))
      out.push({
        severity: 'warning',
        code: 'SOCIAL_LINK_UNLINKED',
        message: `${label}: the “${s.label}” social link has no profile address, so its icon doesn’t show in the footer. Add the address, or remove the social link.`,
        owner,
        nodeId: s.nodeId,
        // Two social links can share a name (two new ones are both Instagram): each is its own finding.
        site: `${s.nodeId}|social|${s.itemId}`,
        ...(s.direct ? withField({ prop: 'social', itemId: s.itemId, field: 'link' }) : {})
      });
    // Pages and the shared header and footer, as the export notes name them: a collection's layout is read without the
    // values of the entries it shows.
    // A Map naming a place it can't show is MAP_PLACE_UNSUPPORTED's to report, with the setting to fix (#4048).
    for (const e of owner.kind === 'page' || owner.kind === 'shell' ? emptySections(state, tree).filter((e) => !e.placeUnsupported) : [])
      out.push({
        severity: 'warning',
        code: 'SECTION_EMPTY',
        message: `${label}: ${emptySectionMessage(e)}`,
        owner,
        nodeId: e.nodeId,
        ...(e.placementId !== e.nodeId ? { site: `${e.nodeId}|${e.placementId}` } : {})
      });
    // A collection's layout, read without its entries' values, is still empty on every page while a feed's pin cannot show.
    for (const e of owner.kind === 'template'
      ? layoutPinProblems(state, tree, { collectionId: owner.id, entryId: '' })
      : owner.kind === 'archive'
        ? layoutPinProblems(state, tree)
        : [])
      out.push({ severity: 'warning', code: 'SECTION_EMPTY', message: `${label}: ${emptySectionMessage(e)}`, owner, nodeId: e.nodeId });
    append(out, shopUnconnectedDiagnostics(state, owner, tree, label));
  }
  // Theme definitions are fixed theme data; a project component's own forms are checked like a page's.
  const inTheme = owner.kind === 'component' && state.components[owner.id]?.owner === 'theme';
  for (const n of Object.values(tree.nodes)) {
    const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    if (inTheme || n.kind !== 'instance' || !def || !isFormDefinition(def) || def.kind !== 'code') continue;
    const props = Object.fromEntries(Object.entries(def.properties).map(([k, sch]) => [k, k in n.props ? n.props[k] : sch.default]));
    const unconnected = formConnectionDiagnostic(state, owner, label, n);
    if (unconnected) out.push(unconnected);
    const siteKey = turnstileKeyDiagnostic(state, owner, label, n);
    if (siteKey) out.push(siteKey);
    // A list bound from outside is only known where it is placed.
    if (namesFormFields(def) && !isBinding(props.fields)) {
      // A question connected to a collection offers what its query finds now.
      const fields = formFieldsAsSent(def, withChoiceSources(state, def, n, FORM_FIELDS_PROP, props.fields));
      // Which field a finding is about, by its row (the one to change), so each finding leads to its own row.
      const row = (i: number | undefined) =>
        i !== undefined && typeof fields[i]?.id === 'string' ? { site: `${n.id}|fields|${fields[i].id}` } : {};
      for (const clash of formKeyClashes(fields)) {
        const what = formFieldTitles(
          fields,
          clash.indexes,
          fields.map((_, i) => i)
        );
        const outcome = formRefusesClashes(def)
          ? 'so visitors cannot send the form'
          : 'so the form service cannot tell those answers apart';
        const all = clash.indexes.length === 2 ? 'both' : 'all';
        out.push({
          severity: 'warning',
          code: 'FORM_FIELD_KEYS',
          message: `${label}: the ${formNoun(def)}'s ${what} fields are ${all} sent as “${clash.key}”, ${outcome}. Give each field its own field name.`,
          owner,
          nodeId: n.id,
          ...row(clash.indexes[1])
        });
      }
      for (const i of offersFormChoices(def) ? formUnchoosable(fields) : []) {
        const what = formFieldTitles(
          fields,
          [i],
          fields.map((_, j) => j)
        );
        const outcome = formRefusesUnchoosable(def) ? 'so visitors cannot send the form' : 'so visitors cannot answer it';
        const connected = typeof fields[i]?.id === 'string' && Object.hasOwn(n.choiceSources ?? {}, fields[i].id as string);
        const fix = connected
          ? 'Change which entries it lists, add an extra choice, or add entries to its collection.'
          : 'Add its choices, or change its type.';
        out.push({
          severity: 'warning',
          code: 'FORM_NO_CHOICES',
          message: `${label}: the ${formNoun(def)}'s ${what} field has no choices to pick from, ${outcome}. ${fix}`,
          owner,
          nodeId: n.id,
          ...row(i)
        });
      }
    }
    // A form the checks above do not read choices of (a copy made unique, or one whose questions offer no single choice)
    // is its author's code, checked for nothing else here; but a question it lets a collection fill can empty as
    // entries change in Content, which is said as for the theme's own form.
    if (n.choiceSources && takesChoiceSources(def) && !isBinding(props.fields) && !(namesFormFields(def) && offersFormChoices(def))) {
      const fields = formFieldsAsSent(def, withChoiceSources(state, def, n, FORM_FIELDS_PROP, props.fields));
      for (const i of formUnchoosable(fields)) {
        const id = fields[i]?.id;
        if (typeof id !== 'string' || !Object.hasOwn(n.choiceSources, id)) continue;
        const what = formFieldTitles(
          fields,
          [i],
          fields.map((_, j) => j)
        );
        out.push({
          severity: 'warning',
          code: 'FORM_NO_CHOICES',
          message: `${label}: the ${formNoun(def)}'s ${what} field has no choices to pick from, so visitors may not be able to send the form. Change which entries it lists, add an extra choice, or add entries to its collection.`,
          owner,
          nodeId: n.id,
          site: `${n.id}|fields|${id}`
        });
      }
    }
  }
  return out;
}

/** Project health's finding for a shop section on a site with no Shopify store to read (#4224). */
export const SHOPIFY_UNCONNECTED = 'SHOPIFY_UNCONNECTED';

/**
 * The shop sections a tree places while the site has no Shopify store it can read (#4224), each its own finding: the
 * editor shows sample products in them, and the website shows visitors none. A section in a design is found where the
 * design is placed, once for each place it shows one (`site` names the way to it). They go once a store is connected.
 */
function shopUnconnectedDiagnostics(state: ProjectState, owner: OwnerRef, tree: NodeTree, label: string): Diagnostic[] {
  if (isShopifyConnection(state.site.shopify)) return [];
  const store =
    state.site.shopify === undefined ? 'the site is not connected to a Shopify store' : 'the site’s Shopify connection cannot be used';
  return Object.values(tree.nodes).flatMap((n) =>
    n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId)
      ? shopSectionsIn(state, state.components[n.definitionId]).map(({ path, def }): Diagnostic => {
          const where = path.length ? `${def.name} in ${displayName(state, n)}` : displayName(state, n);
          return {
            severity: 'warning',
            code: SHOPIFY_UNCONNECTED,
            message: `${label}: ${store}, so visitors will see no products in ${where}. The editor shows sample products there until a store is connected in Site settings > Shopify store.`,
            owner,
            nodeId: n.id,
            ...(path.length ? { site: `${n.id}|${path.join('|')}` } : {})
          };
        })
      : []
  );
}

/**
 * The Shopify products and collections a placement names (#3220) that a hand edit damaged, or that are of the wrong
 * kind for their property: each shows nothing. One of a store the site is not connected to is a sound binding, which
 * coreValidation flags with the rest of the project's (SHOPIFY_BINDING_UNRESOLVED, engine/shopify-bindings.ts).
 */
function shopifyBindingDiagnostics(state: ProjectState, n: InstanceNode, owner: OwnerRef, label: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const check = (schema: PropSchema | ScalarPropSchema, v: unknown, site: string) => {
    if (schema.type !== 'shopify' || v === null || v === undefined || isBinding(v)) return;
    const named = `“${schema.label}” in ${displayName(state, n)}`;
    const again = `Choose the ${schema.bindingKind} again in the Inspector.`;
    const problem =
      shopifyBindingProblem(v) ??
      ((v as ShopifyBinding).kind === schema.bindingKind ? null : `it is a ${(v as ShopifyBinding).kind}, not a ${schema.bindingKind}.`);
    if (problem)
      out.push({
        severity: 'warning',
        code: 'SHOPIFY_BINDING_INVALID',
        message: `${label}: ${named} cannot be used, so it shows nothing: ${problem} ${again}`,
        owner,
        nodeId: n.id,
        site
      });
  };
  const def = state.components[n.definitionId];
  // The source a Product grid is not reading changes nothing, and its Content leaves it out (#4225).
  const unused = productGridHiddenProps(def, n.props);
  for (const [k, schema] of Object.entries(def?.properties ?? {})) {
    if (unused.includes(k)) continue;
    // What the placement shows: its own value, or the default it follows.
    const v = Object.hasOwn(n.props, k) ? n.props[k] : schema.default;
    check(schema, v, `${n.id}|${k}`);
    if (schema.type === 'list' && !schema.feed && Array.isArray(v))
      for (const item of v as Array<Record<string, unknown> | null>)
        for (const [f, field] of fieldsOf(schema)) check(field, item?.[f], `${n.id}|${k}|${String(item?.id)}|${f}`);
    else if (schema.type === 'object' && v && typeof v === 'object' && !isBinding(v))
      for (const [f, field] of fieldsOf(schema)) check(field, (v as Record<string, unknown>)[f], `${n.id}|${k}|${f}`);
  }
  return out;
}

/** What the components give placements that set nothing of their own, and the site's pictures. */
function defaultDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  // What a component gives placements that set nothing of their own: a list's items (a theme update can bring new
  // ones), and the pictures of a project component, which can only show images.
  for (const def of Object.values(state.components)) {
    const owner = { kind: 'component', id: def.id };
    for (const [k, schema] of Object.entries(def.properties)) {
      if (schema.type === 'list' && !schema.feed)
        for (const id of duplicateItemIds(schema.default))
          out.push({
            severity: 'error',
            code: 'LIST_ITEM_DUPLICATE',
            message: `${def.name}: ${duplicateItemMessage('its default content', schema, id)}`,
            owner,
            site: `default|${k}|${id}`
          });
      if (def.owner === 'theme') continue;
      // A recording a default plays is checked as one; it is no picture.
      const recordings = audioValuesIn(schema, schema.default);
      for (const r of recordings) {
        const id = (r as { assetId?: unknown }).assetId;
        const a = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
        if (typeof id === 'string' && !a)
          out.push({
            severity: 'error',
            code: 'ASSET_MISSING',
            message: `${def.name}: the default of “${schema.label}” plays a recording that is no longer in Assets. Choose another recording for it.`,
            owner,
            site: `default|${k}|${id}`
          });
        else if (a && a.kind !== 'audio')
          out.push({
            severity: 'error',
            code: 'ASSET_NOT_AUDIO',
            message: `${def.name}: the default of “${schema.label}” plays “${a.name}”, which is a ${a.kind}, not a recording. Choose a recording instead.`,
            owner,
            site: `default|${k}|${a.id}`
          });
      }
      for (const a of nonImageAssets(
        state,
        schema.type === 'image' || (schema.type === 'list' && !schema.feed) ? schema.default : undefined,
        [],
        recordings
      ))
        out.push({
          severity: 'error',
          code: 'ASSET_NOT_IMAGE',
          message: `${def.name}: the default of “${schema.label}” shows “${a.name}”, which is a ${a.kind}, not a picture. Choose an image instead.`,
          owner,
          site: `default|${k}|${a.id}`
        });
    }
  }
  // The site's icon and sharing images are pictures too.
  const picture = (id: unknown, what: string, site: string, owner?: Diagnostic['owner']) => {
    const a = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    if (a && a.kind !== 'image')
      out.push({
        severity: 'error',
        code: 'ASSET_NOT_IMAGE',
        message: `${what} is “${a.name}”, which is a ${a.kind}, not a picture. Choose an image instead.`,
        owner,
        site
      });
  };
  picture(state.site.favicon, 'The site icon', 'favicon');
  picture(state.site.socialImage, 'The site’s sharing image', 'socialImage');
  picture(state.site.identity?.logo, 'The site’s logo', 'logo');
  for (const p of Object.values(state.pages))
    picture(p.seo?.socialImage, `${p.title}: the page’s sharing image`, 'socialImage', { kind: 'page', id: p.id });
  // Each author a post credits, or a collection gives its new posts, is in the directory (#4327): no edit leaves one
  // out (applyOperations), but a hand edit or a document copied in from elsewhere can.
  for (const r of danglingAuthorReferences(state))
    out.push({
      severity: 'warning',
      code: 'AUTHOR_MISSING',
      message:
        r.kind === 'entry'
          ? `“${r.title}” credits an author the site’s author directory does not have (${r.authorId}), so its byline leaves them out. Credit someone else.`
          : `${r.name} gives new entries an author the site’s author directory does not have (${r.authorId}). Choose another default author.`,
      owner: r.kind === 'entry' ? { kind: 'entry', id: r.entryId } : { kind: 'collection', id: r.collectionId },
      site: r.kind === 'entry' ? `authors:${r.authorId}` : `defaultAuthorId:${r.authorId}`
    });
  // Each author's portrait (#4325): a picture of the library's, so one whose image has gone is a problem too (an AI
  // turn undone on its own that added it, a library changed outside the app).
  for (const a of Object.values(projectAuthors(state))) {
    const what = `${a.name}: the author’s portrait`;
    if (typeof a.avatar === 'string' && a.avatar && !Object.hasOwn(state.assets.assets, a.avatar))
      out.push({
        severity: 'error',
        code: 'ASSET_MISSING',
        message: `${what} names an image that is not in the library ("${a.avatar}"). Choose another image.`,
        site: `author:${a.id}`
      });
    else picture(a.avatar, what, `author:${a.id}`);
  }
  return out;
}

/** What Project health and a website export say of a library image too large to make copies of (overPixelLimit). */
export const pixelLimitMessage = (a: { name: string; width?: number; height?: number }) =>
  `${a.name} is ${(a.width ?? 0).toLocaleString('en-US')} × ${(a.height ?? 0).toLocaleString('en-US')} pixels, too large to make smaller web copies of, so a page showing it sends all of it. Replace it everywhere in Assets with a copy under 100 megapixels, then remove it.`;

/** What Project health and a website export say of a picture or font file heavy enough to slow pages. */
export const largeFileMessage = (a: { name: string; kind: string; bytes: number }) =>
  `${a.name} is ${bytesText(a.bytes)}. Consider ${a.kind === 'font' ? 'a smaller font file, such as a WOFF2 subset with only the characters the site uses,' : 'a smaller image'} for faster pages.`;

/** What Project health notes of a library image whose suggested alt text AI wrote and no one has checked (#4263). */
export const uncheckedAltMessage = (a: { name: string }) =>
  `${a.name} has suggested alt text written by AI that no one has checked yet. Read it in Assets, then confirm or change it.`;

/**
 * Library images whose suggested alt text AI wrote and no one has checked (#4263): a note each, used or not, since every
 * new placement starts with those words and a featured image or sharing card publishes them as they are.
 */
function uncheckedAltDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const a of Object.values(state.assets.assets))
    if (altUnchecked(a))
      out.push({ severity: 'info', code: ASSET_ALT_UNCHECKED, message: uncheckedAltMessage(a), owner: { kind: 'asset', id: a.id } });
  return out;
}

/** Library files too large for fast pages: what coreValidation reports last. */
function assetSizeDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const a of Object.values(state.assets.assets)) {
    // A picture too large to make copies of is sent whole to every visitor, however small its file (#1444).
    if (a.kind === 'image' && overPixelLimit(a.mime, a.width, a.height))
      out.push({ severity: 'warning', code: 'ASSET_PIXEL_LIMIT', message: pixelLimitMessage(a), owner: { kind: 'asset', id: a.id } });
    // A video loads only as far as a visitor plays it, but a long or full-quality clip still costs every visitor who does.
    else if (a.kind === 'video' && a.bytes > VIDEO_LARGE_BYTES)
      out.push({ severity: 'warning', code: 'ASSET_LARGE', message: largeVideoMessage(a), owner: { kind: 'asset', id: a.id } });
    // A download is the size it is; only what pages load and show is worth making smaller.
    else if (a.kind !== 'document' && a.kind !== 'video' && a.kind !== 'audio' && a.bytes > 1_500_000)
      out.push({ severity: 'warning', code: 'ASSET_LARGE', message: largeFileMessage(a), owner: { kind: 'asset', id: a.id } });
  }
  return out;
}

/** Where a link to a section is, and what to call it: “Header” and “the “Visit” link”. */
function sectionLinkPlace(state: ProjectState, i: Pick<SectionLinkIssue, 'owner' | 'label' | 'inText'>): { where: string; what: string } {
  const entry = i.owner.kind === 'entry' ? findEntry(state, i.owner.id) : undefined;
  const where =
    i.owner.kind === 'shell'
      ? i.owner.id === 'header'
        ? 'Header'
        : 'Footer'
      : i.owner.kind === 'template'
        ? `${state.collections[i.owner.id]?.settings.name ?? 'Collection'} layout`
        : entry
          ? `${entry.entry.title} (${entry.collection.settings.name})`
          : (state.pages[i.owner.id]?.title ?? 'A page');
  const what = i.label ? `the “${i.label}” link${i.inText ? ' in the text' : ''}` : `a link${i.inText ? ' in the text' : ''}`;
  return { where, what };
}

/**
 * Which link to a section it is, where one placement shows several with the same text (one per card, say), and where it
 * goes: a link in text by its text, since another link added before it renumbers it. The pages missing (or hiding) the
 * section are left out, so fixing one of them never makes the link look newly broken.
 */
const sectionLinkSite = (
  i: Pick<SectionLinkIssue, 'nodeId' | 'inText' | 'key' | 'label' | 'pageId' | 'fragment'> & { entryId?: string }
): string =>
  JSON.stringify([
    i.nodeId ?? null,
    ...(i.inText ? [i.key.replace(/:\d+$/, ''), i.label] : [i.key]),
    i.pageId ?? i.entryId ?? null,
    i.fragment
  ]);

/** The pages, entries and archive pages a link shows on, in words: several entries are counted, as a blog can have hundreds. */
function placesNamed(state: ProjectState, at: Pick<SectionLinkIssue, 'pages' | 'entries' | 'archives'>): string[] {
  const entries = at.entries ?? [];
  const archives = at.archives ?? [];
  return [
    ...(at.pages ?? []).map((id) => state.pages[id].title),
    ...(entries.length === 1
      ? [`the entry “${findEntry(state, entries[0])?.entry.title ?? entries[0]}”`]
      : entries.length
        ? [`${entries.length} collection entries`]
        : []),
    ...(archives.length === 1
      ? [`the collection index at ${archives[0]}`]
      : archives.length
        ? [`${archives.length} collection index and archive pages`]
        : [])
  ];
}

/**
 * The repair for a link to a missing section that a component's design sets (#6046): its placement has no field for
 * it, so the advice is to give the page the section, or to change the link in the design, which every placement shares.
 */
function designSectionLinkFix(state: ProjectState, i: SectionLinkIssue, placed: number): string {
  const def = Object.hasOwn(state.components, i.design!) ? state.components[i.design!] : undefined;
  const name = def?.name ?? 'component';
  const id = `a section with the ID “${i.fragment}”`;
  const pages = i.pageId ? [state.pages[i.pageId].title] : (i.pages ?? []).map((p) => state.pages[p].title);
  const give = pages.length ? `Give ${listed(pages)}${pages.length > 1 ? ' each' : ''} ${id}` : '';
  // A code component's own default for the field, which no design or Edit everywhere changes: the page's section meets it.
  if (def?.kind === 'code')
    return `The link is the “${name}” component’s own default for that field, so this placement has no setting for it.${give ? ` ${give}.` : ''}`;
  const shared = placed > 1 ? `, the same in all ${placed} of its placements` : '';
  const set = `The link is set in the “${name}” component’s design${shared}, so this placement has no setting for it.`;
  const change =
    i.pageId || i.entryId
      ? 'use Edit everywhere to change where the link goes in the design'
      : 'use Edit everywhere to change the link in the design to a page and one of its sections';
  return give ? `${set} ${give}, or ${change}.` : `${set} ${change.charAt(0).toUpperCase()}${change.slice(1)}.`;
}

/** The code of a link visitors see at a screen size where the section it goes to is hidden (#6028). */
export const LINK_SECTION_HIDDEN = 'LINK_SECTION_HIDDEN';

/**
 * Links the published website shows at a size where the section they go to is hidden, so following one there does
 * nothing (sectionLinkIssues): each leads to the link's field, and to the element that hides the section (`related`).
 */
export function hiddenSectionLinkDiagnostics(state: ProjectState, found = sectionLinkIssues(state).hidden): Diagnostic[] {
  return found.map((i) => {
    const { where, what } = sectionLinkPlace(state, i);
    // A page's own link is about that page, and an entry's about its own: neither is named again.
    const own = !i.pageId && (i.owner.kind === 'page' || i.owner.kind === 'entry');
    const hidden = i.places.map((p) => `${sizesText([...p.sizes])}${own ? '' : ` on ${listed(placesNamed(state, p))}`}`);
    const section = i.section.name ? `“${i.section.name}” (#${i.fragment})` : `#${i.fragment}`;
    const other = i.inText ? 'change the link in the text' : 'choose another section for the link';
    return {
      severity: 'warning',
      code: LINK_SECTION_HIDDEN,
      message: `${where}: ${what} goes to ${section}, but that section is hidden ${listed(hidden)} and the link is not, so visitors who follow it there don’t reach the section. Show the section there, hide the link there too, or ${other}.`,
      owner: i.owner,
      ...(i.nodeId ? { nodeId: i.nodeId } : {}),
      site: sectionLinkSite(i),
      ...withField(i.at),
      ...(i.shownOn ? { entryId: i.shownOn } : {}),
      related: {
        owner: i.section.owner,
        nodeId: i.section.nodeId,
        ...(i.section.entryId ? { entryId: i.section.entryId } : {})
      }
    };
  });
}

/**
 * Project health's errors for links to sections their pages do not have (sectionLinkIssues' `missing`), each naming
 * the link, the section and how to fix it.
 */
export function missingSectionLinkDiagnostics(state: ProjectState, missing: readonly SectionLinkIssue[]): Diagnostic[] {
  const links: Diagnostic[] = [];
  const placements = new Map<string, number>();
  const placedTimes = (definitionId: string) =>
    placements.get(definitionId) ?? placements.set(definitionId, instancesOf(state, definitionId).length).get(definitionId)!;
  for (const i of missing) {
    const entry = i.owner.kind === 'entry' ? findEntry(state, i.owner.id) : undefined;
    const { where, what } = sectionLinkPlace(state, i);
    const fix = i.design
      ? designSectionLinkFix(state, i, placedTimes(i.design))
      : i.entryId
        ? i.inText
          ? 'Change the link in the text to a heading the entry has, or to the entry alone.'
          : 'Choose a place the entry has, or the top of its page, in the link’s Section list.'
        : i.inText
          ? 'Change the link in the text to a section the page has.'
          : 'Choose one of the page’s sections in the link’s Section list.';
    // Collection entries are named by how many there are: a blog can have hundreds. Their pages have no sections, so
    // the link has to name the page that has the section.
    const entries = i.entries ?? [];
    // An entry's own link is about its own page.
    const archives = i.archives ?? [];
    const lacking = entry && entries.length ? ['its page'] : placesNamed(state, i);
    const onEntries =
      entries.length || archives.length
        ? ` ${entries.length ? 'Entries' : 'Collection index pages'} have none of a page’s sections: point the link at the page that has the section.`
        : '';
    const message = i.entryId
      ? `${where}: ${what} goes to #${i.fragment} in “${findEntry(state, i.entryId)?.entry.title ?? i.entryId}”, but that entry’s page has nothing with that ID. ${fix}`
      : i.pageId
        ? `${where}: ${what} goes to #${i.fragment} on ${state.pages[i.pageId].title}, but that page has no section with that ID. ${fix}`
        : `${where}: ${what} goes to #${i.fragment}, but ${listed(lacking)} ${lacking.length > 1 || entries.length > 1 || archives.length > 1 ? 'have' : 'has'} no section with that ID. ${fix}${onEntries}`;
    links.push({
      severity: 'error',
      code: 'LINK_SECTION_MISSING',
      message,
      owner: i.owner,
      nodeId: i.nodeId || undefined,
      site: sectionLinkSite(i),
      ...(i.design && !i.pageId && !i.entryId && !i.inText
        ? {
            designLink: {
              definitionId: i.design,
              fragment: i.fragment,
              pages: i.pages ?? [],
              ...(i.entries?.length ? { entries: true as const } : {}),
              ...(i.archives?.length ? { archives: true as const } : {})
            }
          }
        : {})
    });
  }
  return links;
}

/**
 * The links to missing sections, and the redirects to them, that the website's build will stop on (#6260): SvelteKit's
 * prerender refuses every link to a section its page's HTML does not have. Read on the website as it goes out
 * (publishedState), so a link on a draft, which is not built, is left out, and against every ID in the HTML, a panel kept
 * hidden included. A link is left out too when every page lacking its section has code of the project's own that may
 * write the ID as it renders: only the build can tell. A check turned off in Project health still stops the build.
 */
export function buildStoppingSectionDiagnostics(state: ProjectState): Diagnostic[] {
  const live = publishedState(state);
  const uncertain = new Map<string, boolean>();
  const unsure = (pageId: string) => {
    const page = Object.hasOwn(live.pages, pageId) ? live.pages[pageId] : undefined;
    if (!page) return false;
    if (!uncertain.has(pageId)) uncertain.set(pageId, pageIdsUncertain(live, page));
    return uncertain.get(pageId)!;
  };
  const surely = (i: SectionLinkIssue) => {
    if (i.pageId) return !unsure(i.pageId);
    if (i.entryId) return true;
    if (i.entries?.length || i.archives?.length) return true;
    const pages = i.pages ?? [];
    return !pages.length || pages.some((id) => !unsure(id));
  };
  return [
    ...missingSectionLinkDiagnostics(live, sectionLinkIssues(live, undefined, false, true).missing.filter(surely)),
    ...missingRedirectSections(live)
      .filter((m) => m.stops)
      .map(redirectSectionDiagnostic)
  ];
}

/**
 * The advice only Project health shows, never a reason to refuse a save: links to sections that do not exist or
 * are hidden where the link shows, then the pages' heading outlines, form names, fonts code may choose at run time, the theme's colour pairs in each palette, what
 * the pages render that screen readers cannot use (pipeline/accessibility), layout guardrails, text the elements' own
 * colours make hard to read and how reusable each project component is. `joinValidation` puts each in its place among
 * the core's findings.
 */
export function adviceValidation(state: ProjectState, cache?: ValidationCache): AdviceValidation {
  const keep = cache ? cache.keeper(state) : freshKeeper(state);
  const links: Diagnostic[] = [];
  const sectionLinks = sectionLinkIssues(state, keep);
  append(links, missingSectionLinkDiagnostics(state, sectionLinks.missing));
  append(links, hiddenSectionLinkDiagnostics(state, sectionLinks.hidden));
  append(links, draftLinkDiagnostics(state, keep));
  // Redirects to sections their pages do not have: read against the pages' trees as they are now, like the links above.
  for (const m of missingRedirectSections(state)) links.push(redirectSectionDiagnostic(m));
  const rest: Diagnostic[] = [
    ...blankPageDiagnostics(state),
    ...translationReviewDiagnostics(state),
    ...headingDiagnostics(state, keep),
    ...unfilledImageDiagnostics(state, keep),
    ...formNameDiagnostics(state, keep),
    ...runtimeFontDiagnostics(state),
    ...missingFontDiagnostics(state),
    ...uncheckedAltDiagnostics(state)
  ];
  append(
    rest,
    keep.shared('paletteContrast', () => paletteContrastDiagnostics(state))
  );
  append(rest, pageAccessibilityDiagnostics(state, keep));
  for (const d of layoutGuardrailDiagnostics(state, undefined, keep)) rest.push(d);
  for (const d of elementContrastDiagnostics(state, keep)) rest.push(d);
  append(
    rest,
    keep.shared('reusability', () => reusabilityDiagnostics(state))
  );
  // Sample content the website still shows, last: it is worth checking, and never wrong.
  const live = publishedState(state);
  append(rest, sampleContentDiagnostics(state, live, websiteTrees(live), keep));
  append(rest, localUrlDiagnostics(state));
  append(rest, contactLinkDiagnostics(state, live));
  append(rest, paymentLinkDiagnostics(state));
  append(rest, apiActionDiagnostics(state));
  append(rest, protectedPageDiagnostics(state));
  return [links, rest];
}

/**
 * Where a link to a draft is, told apart from the others as long as it stays where it is: the node holding it, which of
 * its links it is (one in text by its words, since a link added before it renumbers it) and where it goes.
 */
export const draftLinkSite = (l: DraftLink) =>
  JSON.stringify([
    l.nodeId || null,
    ...(l.inText ? [l.key.replace(/:\d+$/, ''), l.label] : [l.key]),
    l.pageId ?? null,
    l.entryId ?? null,
    l.anchor ?? null
  ]);

/**
 * Links the published website shows that go to a draft page or entry (publicationPlan), which the website leaves out:
 * the website export stops on them, so Project health says so first. They never stop a save (CONTENT_ERRORS), nor
 * the AI or an undo (stopsExportOnly). With `parts`, what each page renders is kept as sectionLinkIssues keeps it.
 */
export function draftLinkDiagnostics(state: ProjectState, parts?: CheckParts): Diagnostic[] {
  return publicationPlan(state, parts).draftLinks.map((l) => ({
    severity: 'error',
    code: 'LINK_TO_DRAFT',
    // A scheduled entry (#6021) needs no publishing, only its time.
    message: scheduledTarget(state, l)
      ? `${describeDraftLink(state, l)}. The website leaves it out until then, so the website export stops. Wait until then to export, or change the link.`
      : `${describeDraftLink(state, l)}, a draft the website leaves out. The website export stops until the link is changed or the ${l.entryId !== undefined ? 'entry' : 'page'} is published.`,
    owner: l.owner,
    ...(l.nodeId ? { nodeId: l.nodeId } : {}),
    site: draftLinkSite(l),
    ...withField(l.at),
    ...(l.owner.kind === 'template' && l.shownOn ? { entryId: l.shownOn } : {})
  }));
}

/**
 * Images the published website shows as an empty placeholder box (unfilledImages): on its pages, the shared header
 * and footer while anything published shows them, and the collection layouts it uses. Drafts are left out, as the
 * website leaves them out. Each page's and shared part's are kept while its tree is the same (ValidationCache).
 */
function unfilledImageDiagnostics(state: ProjectState, keep: Keeper): Diagnostic[] {
  const live = publishedState(state);
  return websiteTrees(live).flatMap((t) =>
    keep.tree(t, 'unfilledImages', () =>
      unfilledImages(live, t.tree).map((img): Diagnostic => {
        const node = t.tree.nodes[img.nodeId];
        const what =
          node?.kind === 'instance'
            ? `${displayName(live, node)} shows ${img.name === 'Image' ? 'an image' : `“${img.name}”`}${img.item ? ` for “${img.item}”` : ''}`
            : img.name === 'Image'
              ? 'an image'
              : `the image “${img.name}”`;
        return {
          severity: 'warning',
          code: 'IMAGE_UNFILLED',
          message: `${t.label}: ${what} with no picture chosen, so visitors see an empty placeholder box. ${unfilledImageRemedy(live, t.tree, img)}`,
          owner: t.owner,
          nodeId: img.nodeId,
          site: img.site,
          ...withField(img.field)
        };
      })
    )
  );
}

/**
 * What can be done about an empty image: one placed on its own can be removed; one a component shows for an item of its
 * list can go with that item, while the list may hold fewer; any other is the component's design, which keeps its place.
 * A locked one takes neither until it is unlocked, and Content mode keeps every element and item.
 */
function unfilledImageRemedy(state: ProjectState, tree: NodeTree, img: UnfilledImage): string {
  const node = tree.nodes[img.nodeId];
  const removes = !contentModeOn(state);
  if (hasLocks(tree) && lockedAt(tree, img.nodeId))
    return `It is locked: ${removes ? '' : 'unlock design editing, then '}unlock it, then choose a picture for it.`;
  if (node?.kind !== 'instance') return removes ? 'Choose a picture for it, or remove it.' : 'Choose a picture for it.';
  const { prop, itemId } = img.field ?? {};
  const schema = prop !== undefined && itemId !== undefined ? state.components[node.definitionId]?.properties[prop] : undefined;
  if (schema?.type === 'list') {
    const items = Object.hasOwn(node.props, prop!) ? node.props[prop!] : schema.default;
    if (removes && Array.isArray(items) && items.length > Math.max(schema.min ?? 0, schema.required ? 1 : 0))
      return `Choose a picture for it, or remove that ${schema.itemLabel.toLowerCase()} from the list.`;
  }
  return 'Choose a picture for it. It is part of the component’s design, so it can’t be removed on its own.';
}

/** Published pages with nothing on them (see blankPages). */
function blankPageDiagnostics(state: ProjectState): Diagnostic[] {
  return blankPages(state).map((p) => ({
    severity: 'warning',
    code: 'PAGE_EMPTY',
    message: `${p.title}: this page has nothing on it, so visitors find it blank. ${p.id === state.site.homePageId ? 'Add content to it.' : 'Add content to it, keep it as a draft, or remove it.'}`,
    owner: { kind: 'page', id: p.id }
  }));
}

/**
 * Pages whose versions in other languages changed since they were last edited or marked up to date (#2127), drafts
 * too: a translation being readied for the website is worth keeping in step. Each names the versions it is behind.
 */
function translationReviewDiagnostics(state: ProjectState): Diagnostic[] {
  return Object.values(state.pages).flatMap((p): Diagnostic[] => {
    const newer = p && p.translationReview !== undefined ? translationsToReview(state, p) : [];
    if (!newer.length) return [];
    const names = listed(newer.map((n) => `${n.title} (${pageLanguage(state.site, n)})`));
    return [
      {
        severity: 'warning',
        code: TRANSLATION_REVIEW_CODE,
        message: `${p.title}: ${names} changed since this ${pageLanguage(state.site, p)} version was last updated. Check that it still says the same, then mark it up to date.`,
        owner: { kind: 'page', id: p.id },
        site: 'translationReview'
      }
    ];
  });
}

/** How reusable each of the project's own components is, as adviceValidation reports it last. */
function reusabilityDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  // Theme components are fixed theme data; only a project's own components are its author's to make reusable.
  const tokens = effectiveTokens(state);
  for (const def of Object.values(state.components)) {
    if (def.kind !== 'managed' || def.owner !== 'project') continue;
    // Advice on a definition edited by hand into a shape it cannot have is skipped, never a reason it cannot open.
    try {
      out.push(...componentReusabilityDiagnostics(def, tokens));
    } catch {
      /* the structural checks say what is wrong with it */
    }
  }
  return out;
}

/** Every finding of `validateState`, in its order: the core's, with the advice in its two places among them. */
export function joinValidation(core: CoreValidation, advice: AdviceValidation): Diagnostic[] {
  const [links, rest] = core.at;
  return [...core.core.slice(0, links), ...advice[0], ...core.core.slice(links, rest), ...advice[1], ...core.core.slice(rest)];
}

/**
 * The definitions the published site renders: those placed on a published page or in a shared header or footer a
 * published page shows, those their designs place, and the code components their code imports.
 */
function renderedDefinitions(state: ProjectState): Set<string> {
  const pages = state.site.pageOrder.flatMap((id) =>
    Object.hasOwn(state.pages, id) && !isDraftPage(state, state.pages[id]) ? [state.pages[id]] : []
  );
  return definitionsRenderedBy(state, [
    ...pages,
    ...(['header', 'footer'] as const).filter((part) => pages.some((p) => showsPart(p, part))).map((part) => state.site.shell[part])
  ]);
}

// Code can name any other component by its file. Keep the matches for each component we reach only
// while the whole table is immutable and unchanged, including the file names of possible new targets.
const codeImports = new WeakMap<ProjectState['components'], Map<string, string[]>>();

/** The definitions `trees` render: those placed in them, those their designs place, and the code components their code imports. */
export function definitionsRenderedBy(state: ProjectState, trees: readonly NodeTree[]): Set<string> {
  const out = new Set<string>();
  const imports = ofFrozen(codeImports, state.components, () => new Map<string, string[]>());
  const queue = trees.flatMap((t) => Object.values(t.nodes).flatMap((n) => (n.kind === 'instance' ? [n.definitionId] : [])));
  while (queue.length) {
    const id = queue.pop()!;
    const def = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
    if (!def || out.has(id)) continue;
    out.add(id);
    if (def.tree) for (const n of Object.values(def.tree.nodes)) if (n.kind === 'instance') queue.push(n.definitionId);
    if (def.kind === 'code') {
      let needs = imports.get(id);
      if (!needs) {
        needs = [];
        for (const other of Object.values(state.components)) if (codeNeeds(state, def, other.id)) needs.push(other.id);
        imports.set(id, needs);
      }
      for (const other of needs) queue.push(other);
    }
  }
  return out;
}

/**
 * Project code components that may choose a theme font while they run. The site ships only the theme fonts whose
 * family name its documents spell out, so a family made up in code can be left out: each one the site renders is
 * flagged while a theme font is left out, until its source says which theme fonts it uses in a `Fonts:` comment. A
 * theme's own components are known to name theirs.
 */
export function runtimeFontDiagnostics(state: ProjectState): Diagnostic[] {
  const families = installedFonts(state).map((f) => f.family);
  const candidates = Object.values(state.components).filter(
    (d) => d.kind === 'code' && d.owner === 'project' && choosesFontAtRunTime(d.source ?? '') && !declaresFonts(d.source ?? '', families)
  );
  if (!candidates.length) return [];
  const rendered = renderedDefinitions(state);
  const code = candidates.filter((d) => rendered.has(d.id));
  if (!code.length) return [];
  const used = new Set(
    usedPackFonts(
      state,
      effectiveTokens(state).map((t) => t.value)
    ).map((f) => f.family)
  );
  const left = installedFonts(state).filter((f) => !used.has(f.family));
  if (!left.length) return [];
  return code
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((def) => ({
      severity: 'warning' as const,
      code: 'FONT_USAGE_UNVERIFIED',
      message: `${def.name} sets a font in its code, where the export cannot tell which family it is, so a theme font it shows (${listed(left.map((f) => f.name))}) may be left out of the site. Name the theme fonts it uses in a comment in its source, such as <!-- Fonts: ${left[0].family} -->, so the export includes them, or use a font site style.`,
      owner: { kind: 'component', id: def.id }
    }));
}

/**
 * Fonts the site names that it has no font for (#2204): the first family of a site style's font, or of the font an
 * element, override or variant sets on a page, in the shared header or footer, in a collection's layout or in a design
 * of the project's own one of those places, that is neither one of the project's fonts, nor the theme's, nor a system
 * font. Visitors see a fallback font instead, as with a component imported from a project whose own font stayed there.
 * Each is reported once for what names it, until the font is added in Assets → Fonts or the font is changed. A code
 * component's source is left out: what it names is its own CSS.
 */
export function missingFontDiagnostics(state: ProjectState): Diagnostic[] {
  const key = (family: string) => family.trim().replace(/\s+/g, ' ').toLowerCase();
  const own = new Set(projectFontFamilies(state).map((f) => key(f.family)));
  // A theme font's plain name ("Lora") is no family the site loads ("Lora Variable"): a stack the editor stores always
  // leads with the real one, so one led by the plain name came from elsewhere.
  const aliases = new Set(installedFonts(state).flatMap((f) => (key(f.name) === key(f.family) ? [] : [key(f.name)])));
  /** The family a stack shows that the site has no font for, if it has none. */
  const lacking = (stack: string): string | undefined => {
    const first = fontFamilies(stack)[0];
    // A variable or other function is the site style's or the browser's to resolve, not a family.
    if (!first || first.includes('(') || own.has(key(first)) || (siteHasFamily(state, first) && !aliases.has(key(first)))) return undefined;
    return first;
  };
  const out: Diagnostic[] = [];
  const message = (who: string, family: string) =>
    `${who} uses the font “${family}”, which this project doesn’t have, so visitors see a fallback font instead. Add the font file in Assets → Fonts, or choose another font.`;
  for (const t of effectiveTokens(state)) {
    const stack =
      t.group === 'font'
        ? t.value
        : t.group === 'text' && t.value && typeof t.value === 'object'
          ? (t.value as { family?: unknown }).family
          : undefined;
    const family = typeof stack === 'string' ? lacking(stack) : undefined;
    if (family)
      out.push({
        severity: 'warning',
        code: 'FONT_FAMILY_MISSING',
        message: message(`The site style “${t.label}”`, family),
        site: `token:${t.id}:${key(family)}`
      });
  }
  const report = (owner: OwnerRef, label: string, stacks: readonly string[]) => {
    const seen = new Set<string>();
    for (const stack of stacks) {
      const family = lacking(stack);
      if (!family || seen.has(key(family))) continue;
      seen.add(key(family));
      out.push({ severity: 'warning', code: 'FONT_FAMILY_MISSING', message: message(label, family), owner, site: key(family) });
    }
  };
  const roots = allTrees(state).filter((t) => t.owner.kind !== 'component');
  for (const t of roots) report(t.owner, t.label, fontStacksIn([t.tree]));
  const placed = definitionsRenderedBy(
    state,
    roots.map((t) => t.tree)
  );
  for (const def of Object.values(state.components))
    if (def.owner === 'project' && def.kind === 'managed' && placed.has(def.id))
      report({ kind: 'component', id: def.id }, def.name, fontStacksIn([def.tree, def.variantAxes, def.parts]));
  return out;
}

/** A collection's layout as Project health names it (templateTrees): "Posts layout", "Posts archive layout". */
const layoutName = (state: ProjectState, owner: OwnerRef) =>
  `${state.collections[owner.id]?.settings.name ?? owner.id} ${owner.kind === 'archive' ? 'archive layout' : 'layout'}`;

/** Where a form is, for a message: its page's title, the shared header or footer, or a collection's layout. */
const formPlace = (state: ProjectState, f: FormNameClash['forms'][number]) =>
  f.owner.kind === 'shell'
    ? f.owner.id === 'header'
      ? 'the shared header'
      : 'the shared footer'
    : f.owner.kind === 'template' || f.owner.kind === 'archive'
      ? `the ${layoutName(state, f.owner)}`
      : (state.pages[f.owner.id]?.title ?? 'a page');

/** What is wrong with forms that send to Netlify under one form name, said once for all of them. */
export function formNameClashMessage(state: ProjectState, clash: FormNameClash): string {
  const counts = new Map<string, number>();
  for (const f of clash.forms) counts.set(formPlace(state, f), (counts.get(formPlace(state, f)) ?? 0) + 1);
  const places = listed([...counts].map(([place, n]) => (n > 1 ? `${n} on ${place}` : place)));
  // Contact forms, signup forms, or forms of both kinds.
  const nouns = new Set(
    clash.forms.map((f) => {
      const n = allTrees(state).find((t) => t.owner.kind === f.owner.kind && t.owner.id === f.owner.id)?.tree.nodes[f.nodeId];
      return formNoun(n?.kind === 'instance' ? state.components[n.definitionId] : undefined);
    })
  );
  const kind = nouns.size === 1 ? `${[...nouns][0]}s` : 'forms';
  return `${clash.forms.length} ${kind} send to the Netlify form “${clash.name}” (${places}), so Netlify files their messages together. Give each form its own Netlify form name.`;
}

/**
 * Contact forms that send to Netlify under one form name, each flagged where it is: Netlify would file their messages
 * together. A warning, so the site still saves and exports, but it is listed before an export.
 */
export function formNameDiagnostics(state: ProjectState, parts?: CheckParts): Diagnostic[] {
  return netlifyFormClashes(state, parts).flatMap((clash) => {
    const message = formNameClashMessage(state, clash);
    const label = (f: FormNameClash['forms'][number]) =>
      f.owner.kind === 'shell'
        ? f.owner.id === 'header'
          ? 'Header'
          : 'Footer'
        : f.owner.kind === 'template' || f.owner.kind === 'archive'
          ? layoutName(state, f.owner)
          : formPlace(state, f);
    // A form shown more than once (through a slot inside a list) is flagged once where it is.
    const forms = clash.forms.filter(
      (f, i) => clash.forms.findIndex((g) => g.owner.kind === f.owner.kind && g.owner.id === f.owner.id && g.nodeId === f.nodeId) === i
    );
    return forms.map((f) => ({
      severity: 'warning' as const,
      code: 'FORM_NAME_DUPLICATE',
      message: `${label(f)}: ${message}`,
      owner: f.owner,
      nodeId: f.nodeId
    }));
  });
}

/**
 * Project health's finding for a placed contact form that visitors cannot send (no form service, or not the setting it
 * needs), or undefined when it can send or is not a contact form. A form in a component's own design is judged where
 * the component is placed, so a component owner has none. Its service and setting are never an entry's (#1127,
 * engine/collection-sources.ts), so a layout's form is judged once, by its own settings.
 */
export function formConnectionDiagnostic(
  state: ProjectState,
  owner: OwnerRef,
  label: string,
  node: GraphNode,
  site: FormSite = state.site,
  newsletters: NewsletterRegistry = NEWSLETTER_PROVIDERS
): Diagnostic | undefined {
  if (owner.kind === 'component' || node.kind !== 'instance') return undefined;
  const def = state.components[node.definitionId];
  if (!def || !readsFormServices(def)) return undefined;
  // A setting written by hand that cannot be read as text is not this check's to report, and must not stop the others.
  try {
    // A binding outside a component has nothing to bind to and is exported empty, so the default decides. One to an
    // entry is refused (COLLECTION_SOURCE) and keeps the site from being exported, so the form is judged without it.
    const props = Object.fromEntries(Object.entries(node.props).filter(([, v]) => !isBinding(v)));
    const problem = formConnectionProblem(def, props, site, newsletters);
    if (!problem) return undefined;
    // A Signup form's newsletter provider is named, and what it can't do is a sign-up.
    const provider = newsletters.get(props.provider ?? def.properties.provider?.default);
    const newsletter = provider && newsletterProvidersOf(def, newsletters).includes(provider) ? provider : undefined;
    const diagnostic: Diagnostic = {
      severity: 'warning',
      code: 'FORM_UNCONNECTED',
      message: newsletter
        ? `${label}: the ${formNoun(def)} is not connected to ${newsletter.label}, so visitors cannot sign up. ${problem}`
        : `${label}: the ${formNoun(def)} is not connected to a form service, so visitors cannot send it. ${problem}`,
      owner,
      nodeId: node.id
    };
    FORM_WORDS.set(diagnostic, {
      cause: newsletter ? `Not connected to ${newsletter.label}, so visitors cannot sign up.` : 'Not connected to a form service.',
      remedy: problem
    });
    return diagnostic;
  } catch {
    return undefined;
  }
}

/**
 * A form finding's words without its place or its form (#5946): what is wrong, as a sentence of its own, and what to do
 * about it, so the Publish dialog says them once for every form they are true of. Kept beside the diagnostic, which
 * says them in one message.
 */
const FORM_WORDS = new WeakMap<Diagnostic, { cause: string; remedy: string }>();

/**
 * The trees the website shows, of a published state (publishedState), named as Project health names them: the pages
 * in site order, then the shared header and footer when a page, an entry or an archive page shows them, then the
 * layout of each collection with an entry and each archive layout an archive page shows (shownArchiveLayouts), which
 * a collection's index shows before any entry is published.
 */
export function websiteTrees(live: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; label: string }> {
  const entries = siteEntries(live).filter((e) => !isDraftEntry(e.entry));
  const collections = new Set(entries.map((e) => e.collection.settings.id));
  const archives = new Set(shownArchiveLayouts(live).map((a) => a.collectionId));
  const archived = archivePages(live).length > 0;
  const pages = live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).map((id) => live.pages[id]);
  return [
    ...pages.map((p) => ({ owner: { kind: 'page' as const, id: p.id }, tree: p, label: p.title })),
    ...SHELL_PARTS.filter((part) => entries.length > 0 || archived || pages.some((p) => showsPart(p, part))).map((part) => ({
      owner: { kind: 'shell' as const, id: part },
      tree: live.site.shell[part],
      label: part === 'header' ? 'Header' : 'Footer'
    })),
    ...templateTrees(live).filter((t) => (t.owner.kind === 'archive' ? archives : collections).has(t.owner.id))
  ];
}

/**
 * The contact forms the website publishes that visitors cannot send, each as Project health reports it, in the order
 * of websiteTrees. Drafts are left out, as the website leaves them out.
 */
export function websiteFormProblems(
  state: ProjectState,
  { pagesForms = false, newsletters = NEWSLETTER_PROVIDERS }: { pagesForms?: boolean; newsletters?: NewsletterRegistry } = {}
): Diagnostic[] {
  return websiteFormFindings(state, { pagesForms, newsletters }).map((f) => f.diagnostic);
}

/** Each of websiteFormProblems' findings with the place it names first and the kind of form it is about. */
function websiteFormFindings(
  state: ProjectState,
  { pagesForms = false, newsletters = NEWSLETTER_PROVIDERS }: { pagesForms?: boolean; newsletters?: NewsletterRegistry } = {}
): Array<{ diagnostic: Diagnostic; label: string; subject: string; cause?: string; remedy?: string }> {
  const live = publishedState(state);
  // Going to Cloudflare Pages, a static website's built-in forms send to the handler it runs there (#5509).
  const site: FormSite = pagesForms ? { ...live.site, pagesForms: true } : live.site;
  return websiteTrees(live).flatMap(({ owner, tree, label }) =>
    Object.values(tree?.nodes ?? {}).flatMap((n) => {
      const subject = formNoun(n.kind === 'instance' ? live.components[n.definitionId] : undefined);
      return [formConnectionDiagnostic(live, owner, label, n, site, newsletters), turnstileKeyDiagnostic(live, owner, label, n)]
        .filter((d) => !!d)
        .map((diagnostic) => ({ diagnostic, label, subject, ...FORM_WORDS.get(diagnostic) }));
    })
  );
}

/** A form whose Cloudflare Turnstile site key can't be one: visitors can't send it. */
export function turnstileKeyDiagnostic(state: ProjectState, owner: OwnerRef, label: string, node: GraphNode): Diagnostic | undefined {
  const def = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  if (!def || node.kind !== 'instance') return undefined;
  const problem = turnstileProblem(def, node.props);
  if (!problem) return undefined;
  const diagnostic: Diagnostic = {
    severity: 'warning',
    code: 'FORM_TURNSTILE_KEY',
    message: `${label}: the ${formNoun(def)}'s Cloudflare Turnstile site key is not one, so visitors cannot send the form. ${problem}`,
    owner,
    nodeId: node.id
  };
  FORM_WORDS.set(diagnostic, { cause: 'Its Cloudflare Turnstile site key isn’t a valid key.', remedy: problem });
  return diagnostic;
}

/** A payment link the published website shows that takes no one to a real checkout yet (#5508). */
export const PAYMENT_LINK_CODE = 'PAYMENT_LINK';

/**
 * The payment links (#5508) the published website shows that won't take a real payment: one with no checkout link,
 * one a hand edit or a theme's default left that is no provider's checkout (the site shows its words alone), a stand-in
 * (`buy.stripe.com/TODO`, an example host) or a provider's test-mode link. One warning per link, leading to its field,
 * on the website's pages, shared parts and collection layouts, in every state of their panels and toggles. A warning,
 * never a stop: a test export may mean it. The address itself is left out of the words, since it can carry an
 * invoice's or a customer's details. Drafts are left out, as the website leaves them out.
 */
export function paymentLinkDiagnostics(state: ProjectState): Diagnostic[] {
  const live = publishedState(state);
  const out: Diagnostic[] = [];
  // Each finding: where it is, the link and its words, and what the warning is keyed and led by.
  const found: Array<{
    owner: OwnerRef | { kind: 'entry'; id: string };
    label: string;
    link: LinkValue;
    words: string;
    nodeId?: string;
    key: string;
    at?: ContentField;
  }> = [];
  for (const { owner, tree, label } of websiteTrees(live))
    for (const l of paymentLinksIn(live, owner, tree))
      found.push({ owner, label, link: l.link, words: l.label, nodeId: l.nodeId, key: l.key, ...(l.at ? { at: l.at } : {}) });
  // And each published entry's own link fields and list rows, in every collection (one with no pages of its own feeds
  // the site's lists too), which its layout's buttons and the site's lists of entries take their checkout from: the
  // layout alone holds no address.
  for (const collection of Object.values(live.collections ?? {}))
    for (const entry of Object.values(collection.entries ?? {})) {
      if (isDraftEntry(entry)) continue;
      const label = `${entry.title} (${collection.settings.name})`;
      const visit = (v: unknown, path: string, depth: number): void => {
        if (!v || typeof v !== 'object' || depth > 6) return;
        if ((v as LinkValue).type === 'payment' && typeof (v as LinkValue).target === 'string') {
          found.push({ owner: { kind: 'entry', id: entry.id }, label, link: v as LinkValue, words: '', key: path });
          return;
        }
        for (const [k, x] of Object.entries(v)) visit(x, `${path}:${k}`, depth + 1);
      };
      for (const [field, v] of Object.entries(entry.values ?? {})) visit(v, field, 0);
    }
  for (const l of found) {
    const c = checkPaymentLink(l.link.target);
    const what = l.words ? `the “${l.words}” payment link` : 'a payment link';
    const problem =
      c.status === 'missing'
        ? 'has no checkout link yet, so it takes no one to checkout. Paste the checkout link from your payment provider.'
        : c.status === 'unsafe' || c.status === 'unsupported'
          ? `isn’t a checkout link from ${providerList()}, so it shows its words alone. Paste the checkout link from your payment provider.`
          : c.status === 'placeholder'
            ? 'is a placeholder, not a real checkout link. Replace it with your payment provider’s checkout link before publishing.'
            : c.status === 'test'
              ? `is a ${PAYMENT_PROVIDERS[c.provider]} test-mode link, which takes no real payment. Replace it with the live link before publishing.`
              : null;
    if (!problem) continue;
    out.push({
      severity: 'warning',
      code: PAYMENT_LINK_CODE,
      message: `${l.label}: ${what} ${problem}`,
      owner: l.owner,
      ...(l.nodeId ? { nodeId: l.nodeId } : {}),
      site: JSON.stringify([l.nodeId ?? null, l.key, c.status]),
      ...(l.at ? { at: l.at } : {})
    });
  }
  return out;
}

/** A code component's text or web address property the published website uses that points at this computer (#3042). */
export const LOCAL_URL_CODE = 'CODE_PROP_LOCAL_URL';

/**
 * The code components the published website shows whose text or web address property, set on the placement or kept
 * from the component's default, uses a local address (localhost, 127.0.0.1, 0.0.0.0, [::1]): a development server or
 * mock API that only the author's computer has, compiled into the website, where every visitor's browser asks itself
 * for it and fails. One warning per placement and property, leading to that property, on the website's pages and
 * shared parts, its collection layouts, and the designs they place. A warning, never a stop: a local test export may
 * mean it. Drafts are left out, as the website leaves them out.
 */
export function localUrlDiagnostics(state: ProjectState): Diagnostic[] {
  const live = publishedState(state);
  const trees = renderedTrees(live);
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const { owner, tree, label } of trees) {
    for (const n of shownNodes(tree)) {
      if (n.kind !== 'instance') continue;
      const def = Object.hasOwn(live.components, n.definitionId) ? live.components[n.definitionId] : undefined;
      if (def?.kind !== 'code') continue;
      for (const [prop, schema] of Object.entries(def.properties ?? {})) {
        if (schema?.type !== 'string' && schema?.type !== 'link') continue;
        // As the generator resolves it: the placement's own value, else (left out, or null) the component's default.
        const set = n.props && typeof n.props === 'object' ? n.props[prop] : undefined;
        const own = set !== undefined && set !== null;
        const value = own ? set : schema.default;
        if (isBinding(value)) continue;
        const host = schema.type === 'string' ? (typeof value === 'string' ? localAddressIn(value) : null) : localLinkHost(value);
        const key = JSON.stringify([owner.kind, owner.id, n.id, prop]);
        if (!host || seen.has(key)) continue;
        seen.add(key);
        const whose = `the “${schema.label}” of ${displayName(live, n)}`;
        out.push({
          severity: 'warning',
          code: LOCAL_URL_CODE,
          message: `${label}: ${own ? whose : `${whose} keeps the component’s default, which`} uses the local address ${host}, which only this computer can reach, so it fails for every visitor to the website. Change it to a public address, or leave it for a local test.`,
          owner,
          nodeId: n.id,
          site: JSON.stringify([n.id, prop]),
          at: { prop }
        });
      }
    }
  }
  return out;
}

export const CONTACT_LINK_MISMATCH = 'CONTACT_LINK_MISMATCH';

/**
 * Buttons and links whose words show an address or number the link doesn't open (#6075): "Call +49 30/1234567" that
 * dials +27215550150 offers a visitor who reads it one office and one who taps it another. Each a section's own text
 * and link, or two fields of one of its list's items, where the website shows it.
 */
export function contactLinkDiagnostics(state: ProjectState, live: ProjectState = publishedState(state)): Diagnostic[] {
  const out: Diagnostic[] = [];
  // Each design's pairs, read once a pass: every one, a destination two texts share included, since each text is flagged
  // on its own.
  type Pairs = { props: Array<{ text: string; link: string }>; nested: Map<string, Array<{ text: string; link: string }>> };
  const pairsOf = new Map<string, Pairs>();
  const pairs = (def: ComponentDefinition): Pairs => {
    let p = pairsOf.get(def.id);
    if (!p) {
      const nested = new Map<string, Array<{ text: string; link: string }>>();
      for (const [prop, schema] of Object.entries(def.properties)) {
        const found =
          schema?.type === 'list'
            ? itemLinkPairs(def, prop, true)
            : schema?.type === 'object'
              ? propLinkPairs(def, { object: prop, every: true })
              : [];
        if (found.length) nested.set(prop, found);
      }
      p = { props: propLinkPairs(def, { every: true }), nested };
      pairsOf.set(def.id, p);
    }
    return p;
  };
  const given = (v: unknown, fallback: unknown) => (v === undefined || v === null ? fallback : v);
  // The website's trees and the project's own designs they place, whose sections a Site details change reaches too.
  const trees = renderedTrees(live).filter((t) => t.owner.kind !== 'component' || live.components[t.owner.id]?.owner !== 'theme');
  for (const { owner, tree, label } of trees) {
    for (const n of shownNodes(tree)) {
      if (n.kind !== 'instance') continue;
      const def = Object.hasOwn(live.components, n.definitionId) ? live.components[n.definitionId] : undefined;
      if (!def) continue;
      const { props: own, nested } = pairs(def);
      if (!own.length && !nested.size) continue;
      const props = n.props && typeof n.props === 'object' ? n.props : {};
      const shown = (prop: string) => given(Object.hasOwn(props, prop) ? props[prop] : undefined, def.properties[prop]?.default);
      const flag = (text: unknown, link: unknown, at: { prop: string; itemId?: string; field?: string }, to: string) => {
        if (isBinding(text) || isBinding(link)) return;
        const m = contactMismatch(text, link);
        if (!m) return;
        const verb = m.opens.startsWith('mailto:') ? 'emails' : 'calls';
        const name = def.properties[at.prop]?.label ?? at.prop;
        const what = at.itemId !== undefined ? `a “${name}” item of ${displayName(live, n)}` : `the “${name}” of ${displayName(live, n)}`;
        out.push({
          severity: 'warning',
          code: CONTACT_LINK_MISMATCH,
          message: `${label}: ${what} says “${m.shown}”, but its link ${verb} ${m.opens.replace(/^(mailto|tel):/i, '')}, so visitors who read it and visitors who tap it reach different places. Change the words or the link so they agree.`,
          owner,
          nodeId: n.id,
          site: JSON.stringify([n.id, at.prop, at.itemId ?? null, at.field ?? null, to]),
          at
        });
      };
      for (const { text, link } of own) flag(shown(text), shown(link), { prop: text }, link);
      for (const [prop, found] of nested) {
        const schema = def.properties[prop];
        if (schema?.type === 'object') {
          const value = shown(prop);
          if (!value || typeof value !== 'object' || isBinding(value)) continue;
          const base = schema.default && typeof schema.default === 'object' ? (schema.default as Record<string, unknown>) : {};
          // As the generator reads a field: the placement's own (null its field's default), else the object's default.
          const field = (f: string) =>
            given(
              Object.hasOwn(value, f) ? (value as Record<string, unknown>)[f] : Object.hasOwn(base, f) ? base[f] : undefined,
              schema.fields[f]?.default
            );
          for (const { text, link } of found) flag(field(text), field(link), { prop, field: text }, link);
          continue;
        }
        if (schema?.type !== 'list' || schema.feed || Object.hasOwn(n.listSources ?? {}, prop)) continue;
        const items = shown(prop);
        if (!Array.isArray(items)) continue;
        for (const item of items as ListItem[]) {
          if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
          const field = (f: string) => given(Object.hasOwn(item, f) ? item[f] : undefined, schema.fields[f]?.default);
          for (const { text, link } of found) flag(field(text), field(link), { prop, itemId: item.id, field: text }, link);
        }
      }
    }
  }
  return out;
}

/**
 * The website's trees (websiteTrees: its pages, shared parts and collection layouts, drafts left out) and the designs
 * of the components they place.
 */
function renderedTrees(live: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; label: string }> {
  const trees = websiteTrees(live);
  let rendered: Set<string>;
  try {
    rendered = definitionsRenderedBy(
      live,
      trees.map((t) => t.tree)
    );
  } catch {
    // A tree damaged by hand into a shape the walk cannot read: the structural checks say what is wrong with it.
    rendered = new Set();
  }
  for (const id of rendered) {
    const def = live.components[id];
    if (def.kind !== 'code' && def.tree) trees.push({ owner: { kind: 'component', id }, tree: def.tree, label: def.name });
  }
  return trees;
}

/** A password protected page or collection the website goes out without a check for (#5515). */
export const PAGE_PASSWORD_CODE = 'PAGE_PASSWORD_UNCHECKED';

/**
 * The password protected pages and collections of a Public site (#5515) whose password the website, as it is built,
 * can't check: a static website is plain files, unless it goes to Cloudflare Pages (`host` 'cloudflare': published to
 * a Pages project, or exported for one), whose `_worker.js` checks it (#5516); and a full site published to `host`
 * (when given) runs on the host's own server code, where SiteOrigin Studio adds no check yet; only a Node.js server
 * export does. Each goes out open to
 * anyone with its address, though still left out of search engines, the sitemap, the feeds and site search. A warning,
 * never a stop, as the author may protect it at the host. A Node.js server with no password set is warned of too, as
 * its export stops; and a protected page whose version in another language is public, which gives it away.
 */
export function protectedPageDiagnostics(state: ProjectState, host?: HostingProviderId): Diagnostic[] {
  if (!routeProtectionApplies(state.site)) return [];
  const live = publishedState(state);
  const { pages, collections } = protectedDocuments(live);
  const shown = collections.filter((c) => hasDetailPages(c) || hasArchivePages(c));
  if (!pages.length && !shown.length) return [];
  const out: Diagnostic[] = [];
  const named = [
    ...pages.map((p) => ({ name: `“${p.title || p.route}”`, owner: { kind: 'page', id: p.id } })),
    ...shown.map((c) => ({ name: `The “${c.name || c.id}” collection`, owner: { kind: 'collection', id: c.id } }))
  ];
  const node = runsOnNode(state.site);
  const checked = node ? !host : host === 'cloudflare';
  if (!checked)
    for (const { name, owner } of named)
      out.push({
        severity: 'warning',
        code: PAGE_PASSWORD_CODE,
        message: `${name} asks for a password, but ${
          host && node
            ? `SiteOrigin Studio can’t check one on ${HOSTING_PROVIDER_LABELS[host]} yet`
            : 'a static website is plain files that can’t check one'
        }, so anyone with its address can open it. It is still left out of search engines, the sitemap, the feeds and site search. To check the password, ${
          node
            ? 'export the site as a Node.js server.'
            : 'publish the site to Cloudflare Pages or export it for Cloudflare Pages, or choose Site with server in Site settings, under Deployment, and export the site as a Node.js server.'
        }`,
        owner
      });
  else if (!sitePassword(state.site))
    out.push({
      severity: 'warning',
      code: PAGE_PASSWORD_CODE,
      message: `${named.length === 1 ? `${named[0].name} asks` : 'Some pages ask'} for a password, but none is set, so the website can’t be published or exported. Set one in Site settings, under Site visibility.`,
      site: 'visibility'
    });
  // A protected page or collection whose version in another language is public shows its words there: each such
  // version is named, as each needs its own switch.
  for (const page of pages) {
    const group = page.translationGroup;
    if (!group) continue;
    for (const id of live.site.pageOrder) {
      const other = Object.hasOwn(live.pages, id) ? live.pages[id] : undefined;
      if (!other || other.id === page.id || other.translationGroup !== group || pageProtected(live, other)) continue;
      out.push({
        severity: 'warning',
        code: PAGE_PASSWORD_CODE,
        message:
          other.id === live.site.homePageId
            ? `“${page.title || page.route}” asks for a password, but its version in another language, “${other.title || other.route}”, is the Home page, which can’t ask for one, so anyone can read it there.`
            : `“${page.title || page.route}” asks for a password, but its version in another language, “${other.title || other.route}”, doesn’t, so anyone can read that one. Turn on Require a password for it too.`,
        owner: { kind: 'page', id: other.id }
      });
    }
  }
  for (const settings of shown) {
    const group = settings.translationGroup;
    if (!group) continue;
    for (const other of Object.values(live.collections ?? {})) {
      const o = other?.settings;
      // A version without pages of its own counts too: public pages' lists show its entries.
      if (!o || o.id === settings.id || o.translationGroup !== group || collectionProtected(o)) continue;
      out.push({
        severity: 'warning',
        code: PAGE_PASSWORD_CODE,
        message:
          hasDetailPages(o) || hasArchivePages(o)
            ? `The “${settings.name || settings.id}” collection asks for a password, but its version in another language, the “${o.name || o.id}” collection, doesn’t, so anyone can read its entries. Turn on Require a password for it too.`
            : `The “${settings.name || settings.id}” collection asks for a password, but its version in another language, the “${o.name || o.id}” collection, has no pages of its own, so public pages that list its entries show them to anyone.`,
        owner: { kind: 'collection', id: o.id }
      });
    }
  }
  return out;
}

/** A button the published website shows that calls the site's API, on a site built without its server (#5392). */
export const API_ACTION_STATIC_CODE = 'BUTTON_API_NEEDS_SERVER';

/**
 * The buttons the published website shows that call one of the site's own API endpoints (LinkNode.clickAction), while
 * the site is built as a static site, which has no server to answer them: each tells its visitors it failed. One
 * warning per button, leading to it. A warning, never a stop: the author may publish its server elsewhere.
 */
export function apiActionDiagnostics(state: ProjectState): Diagnostic[] {
  if (runsOnNode(state.site)) return [];
  return apiActionButtons(publishedState(state)).map(({ owner, nodeId, route, label, words }) => ({
    severity: 'warning',
    code: API_ACTION_STATIC_CODE,
    message: `${label}: ${words} calls ${route}, which only a site with its server can answer, so on this static site it tells visitors it failed. Choose Site with server in Site settings, under Deployment.`,
    owner,
    nodeId,
    site: `${nodeId}|clickAction`
  }));
}

/**
 * The buttons of the website `live` (published, as publishedState gives it) that call one of its API endpoints when
 * clicked: where each is (`label`, as a finding names the place), what it is called in a sentence (`words`), and the
 * route it calls. Project health warns of them on a static site; exporting a site with its server checks each has an
 * endpoint to answer it.
 */
export function apiActionButtons(
  live: ProjectState
): Array<{ owner: OwnerRef; nodeId: string; route: string; label: string; words: string }> {
  const out: Array<{ owner: OwnerRef; nodeId: string; route: string; label: string; words: string }> = [];
  for (const { owner, tree, label } of renderedTrees(live)) {
    for (const n of shownNodes(tree)) {
      const action = workingClickAction(n);
      if (action?.kind !== 'api' || n.kind !== 'link') continue;
      const words = typeof n.label === 'string' && n.label.trim() ? `the “${n.label.trim()}” button` : displayName(live, n);
      out.push({ owner, nodeId: n.id, route: action.route, label, words });
    }
  }
  return out;
}

/** The nodes a tree shows: those reached from its roots, each once; a node left detached, or damaged by hand, is not. */
function shownNodes(tree: NodeTree | undefined): GraphNode[] {
  const nodes = tree?.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  const out: GraphNode[] = [];
  const seen = new Set<string>();
  const queue = Array.isArray(tree?.rootIds) ? [...tree.rootIds] : [];
  while (queue.length) {
    const id = queue.pop()!;
    const n = typeof id === 'string' && Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (!n || typeof n !== 'object' || seen.has(id)) continue;
    seen.add(id);
    out.push(n);
    for (const cl of childLists(n)) if (Array.isArray(cl.ids)) for (const c of cl.ids) queue.push(c);
  }
  return out;
}

/** A web address link's local host, read from the one address the link goes to; null for any other link. */
function localLinkHost(value: unknown): string | null {
  const link = value && typeof value === 'object' ? (value as { type?: unknown; target?: unknown }) : null;
  // The website writes a web address link only with http:// or https://.
  if (link?.type !== 'url' || typeof link.target !== 'string' || !/^https?:\/\//i.test(link.target.trim())) return null;
  try {
    const host = new URL(link.target.trim()).hostname;
    return isLocalHostname(host) ? host : null;
  } catch {
    return null;
  }
}

/**
 * The website's forms visitors cannot send (websiteFormProblems) as export notes, each leading to its form's settings.
 * `ruled` leaves out a check the project turned off in Project health (#4553), for a note being made now; an earlier
 * export's receipt reads them all, so a note turned off since is not taken for one fixed.
 */
export function websiteFormNotes(
  state: ProjectState,
  { ruled = false, pagesForms = false }: { ruled?: boolean; pagesForms?: boolean } = {}
): ExportNote[] {
  const findings = websiteFormFindings(state, { pagesForms });
  const kept = new Set(
    ruled
      ? withoutTurnedOff(
          findings.map((f) => f.diagnostic),
          healthRulesOf(state.manifest)
        )
      : findings.map((f) => f.diagnostic)
  );
  return findings.flatMap(({ diagnostic: d, label, subject, cause, remedy }): ExportNote[] =>
    kept.has(d) && d.owner && d.nodeId
      ? [
          {
            message: d.message,
            // Its place, its form and its words apart, so the dialog says a finding several forms share once over.
            ...(cause && remedy ? { place: label, subject, cause, remedy } : {}),
            destination: {
              kind: 'form',
              owner: d.owner as OwnerRef,
              nodeId: d.nodeId,
              setting: d.code === 'FORM_TURNSTILE_KEY' ? 'turnstile' : 'connection'
            }
          }
        ]
      : []
  );
}

/**
 * The shop sections the published website shows while it has no Shopify store it can read (#5881), each as Project
 * health reports it, in the order of websiteTrees. Drafts are left out, as the website leaves them out. `trees` are
 * those of the published state, passed in when they are already worked out.
 */
export function websiteShopProblems(state: ProjectState, trees?: ReturnType<typeof websiteTrees>): Diagnostic[] {
  if (isShopifyConnection(state.site.shopify)) return [];
  return (trees ?? websiteTrees(publishedState(state))).flatMap(({ owner, tree, label }) =>
    tree?.nodes ? shopUnconnectedDiagnostics(state, owner, tree, label) : []
  );
}

/** More places than this are counted after the first few, so the note stays one sentence however large the shop is. */
const SHOP_PLACES_NAMED = 3;

/**
 * The one note that the website's shop will show visitors no products (websiteShopProblems), however many sections it
 * has, leading to the Shopify store in Site settings. A note, never a stop: a test export may mean it. Null with a
 * store connected, with no shop section on the published website, or with the check turned off in Project health (#4553).
 */
export function shopUnconnectedNote(state: ProjectState): ExportNote | null {
  if (isShopifyConnection(state.site.shopify) || isRuleOff(state.manifest, SHOPIFY_UNCONNECTED)) return null;
  const trees = websiteTrees(publishedState(state));
  const problems = websiteShopProblems(state, trees);
  if (!problems.length) return null;
  const at = new Set(problems.map((d) => `${d.owner?.kind}:${d.owner?.id}`));
  // Pages by their titles, one for pages that share it; the shared header and footer, and a collection's layouts, as parts.
  const places = [
    ...new Set(
      trees
        .filter((t) => at.has(`${t.owner.kind}:${t.owner.id}`))
        .map((t) => (t.owner.kind === 'page' ? t.label : t.owner.kind === 'shell' ? `the shared ${t.owner.id}` : `the ${t.label}`))
    )
  ];
  const more = places.length - SHOP_PLACES_NAMED;
  const named = more > 1 ? [...places.slice(0, SHOP_PLACES_NAMED), `${more} more places`] : places;
  const where = named.length < 2 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  const store =
    state.site.shopify === undefined ? 'The site is not connected to a Shopify store' : 'The site’s Shopify connection cannot be used';
  return {
    message: `${store}, so visitors will see no products in ${problems.length === 1 ? 'the shop section' : `the ${problems.length} shop sections`} on ${where}. The sample products show only in the editor. Connect a store in Site settings › Shopify store.`,
    destination: { kind: 'siteSection', section: 'site-shopify' }
  };
}

/**
 * Forms that send to Netlify under one name, as export notes (formNameClashMessage), each leading to the Netlify form
 * name of the first of them that has that setting.
 */
export function formNameNotes(state: ProjectState): ExportNote[] {
  const trees = allTrees(state);
  return netlifyFormClashes(state).map((clash) => {
    const at = clash.forms.find((f) => {
      const n = trees.find((t) => t.owner.kind === f.owner.kind && t.owner.id === f.owner.id)?.tree.nodes[f.nodeId];
      const def = n?.kind === 'instance' ? state.components[n.definitionId] : undefined;
      // A form nested in another component is reported at the placement around it, which has no form-name setting.
      return !!def && isFormDefinition(def) && !!def.properties.formName;
    });
    return {
      message: formNameClashMessage(state, clash),
      ...(at ? { destination: { kind: 'form' as const, owner: at.owner, nodeId: at.nodeId, setting: 'formName' as const } } : {})
    };
  });
}

/**
 * The website's Site search while it asks Upstash search (SearchSocket) with no search address that works (none set, or a hand-edited
 * one that can't be used): the website is written all the same, and every search on it fails (#1903). The note leads
 * to Site search, where the address is set or the site's own index chosen; the saved address itself is not repeated.
 * Null when the published website shows no Site search, searches its own index, or has an address that works.
 */
export function searchSocketNote(state: ProjectState): ExportNote | null {
  const service = searchService(state.site);
  if (!service || service.endpoint || !showsSiteSearch(state)) return null;
  const raw = state.site.search && typeof state.site.search === 'object' ? state.site.search.endpoint : undefined;
  const check = typeof raw === 'string' && raw.trim() ? checkSearchEndpoint(raw) : null;
  const fix = 'Set the Search address, or choose This site’s own index, in Site settings › Site search, then export again.';
  const message =
    check && !check.ok
      ? `Site search uses ${SEARCH_SERVICE_NAME} at an address that can’t be used, so every search on the website fails. ${check.message} ${fix}`
      : `Site search uses ${SEARCH_SERVICE_NAME}, but no Search address is set, so every search on the website fails. ${fix}`;
  return { message, destination: { kind: 'site', field: 'search' } };
}

/** A heading's words, quoted, for a message. */
export const headingQuote = (text: string) =>
  text ? `“${text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text}”` : 'an empty heading';

/**
 * Each page's heading outline, as warnings to review: they never block a save or an export, since a second Heading 1
 * can be deliberate. Each names the heading to change, and the page it is on.
 */
export function headingDiagnostics(state: ProjectState, keep: Keeper = freshKeeper(state)): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (page)
      append(
        out,
        keep.tree({ owner: { kind: 'page', id }, tree: page, label: page.title }, 'headings', () => pageHeadingDiagnostics(state, id, page))
      );
  }
  // The collection entry and index layouts the website shows: every entry's or index page's outline starts from them.
  for (const t of websiteTrees(publishedState(state))) {
    if (t.owner.kind !== 'template' && t.owner.kind !== 'archive') continue;
    const owner = t.owner;
    append(
      out,
      keep.tree(t, 'headings', () => outlineDiagnostics(owner, t.label, layoutOutline(state, owner)))
    );
  }
  return out;
}

/** The heading outline of the page listed as `id`, as headingDiagnostics reports it. */
function pageHeadingDiagnostics(state: ProjectState, id: string, page: PageDoc): Diagnostic[] {
  // The shared header and footer never count toward a page's review: they are left out of the walk.
  const found = pageHeadings(state, id, { shell: false });
  return [
    ...outlineDiagnostics({ kind: 'page', id }, page.title, found),
    ...emptyHeadingDiagnostics(state, found.outline, page.title, page)
  ];
}

/** How a heading is named in a warning: its words, or in a collection's layout, the entry's field it shows. */
const headingName = (h: OutlineHeading) => (!h.text && h.field ? `the entry’s ${h.field.toLowerCase()}` : headingQuote(h.text));

/** A page's or a collection layout's heading review, as warnings naming the heading to change and where it is. */
function outlineDiagnostics(
  owner: OwnerRef,
  label: string,
  { outline, review }: { outline: OutlineHeading[]; review: HeadingReview }
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const page = owner.kind === 'page';
  // The sizes a finding holds at, named where it is not every size: "on phone", "on tablet and desktop".
  const some = (sizes: readonly ScreenSize[]) => (sizes.length < SCREEN_SIZES.length ? sizesText([...sizes]) : '');
  if (review.missingTitle) {
    // A layout's warning leads to the heading that could be its title; a page's outline says which.
    const gaps = some(review.titleGaps);
    const first = page
      ? undefined
      : outline.find((h) => h.owner.kind !== 'shell' && (h.sizes ?? SCREEN_SIZES).some((z) => review.titleGaps.includes(z)));
    const what = page ? 'the page has' : 'the pages it shows have';
    out.push({
      severity: 'warning',
      code: 'HEADING_MISSING_H1',
      message: gaps
        ? `${label}: no heading shown ${gaps} is a Heading 1, so ${what} no title for screen readers to announce there. Check in Preview which heading titles the page ${gaps}: if none is a Heading 1, give it one shown only there.`
        : page
          ? `${label}: no heading is a Heading 1, so the page has no title for screen readers to announce. Make the page’s main heading Heading 1.`
          : `${label}: no heading is a Heading 1, so the pages it shows have no title for screen readers to announce. Make the layout’s main heading Heading 1.`,
      owner,
      ...(first ? { nodeId: first.nodeId } : {})
    });
  }
  if (review.extraTitles) {
    // The Heading 1s shown where another is: at a size with one title only, a Heading 1 is that size's title.
    const titles = review.clashing.map((i) => outline[i]);
    const names = listed([...new Set(titles.map(headingName))]);
    const flagged = outline[review.extra[0] ?? review.titles[0]];
    // Named by size wherever the titles involved show at different sizes, even when together they overlap at every size:
    // keeping one and making the others Heading 2 could then leave a size without one.
    const at = titles.some((h) => h.sizes) ? sizesText([...review.overlaps]) : '';
    if (review.titled) {
      // An index's pages have the collection's name as their Heading 1 already: every one in its layout is another.
      out.push({
        severity: 'warning',
        code: 'HEADING_MULTIPLE_H1',
        message: `${label}: the index’s own heading is its Heading 1, and ${names} ${titles.length === 1 && !titles[0].repeated ? 'is another' : 'are more'}${at ? ` ${at}` : ''}, so screen readers announce more than one page title. ${titles.length === 1 ? 'Make it Heading 2, unless it is meant to be one' : 'Make them Heading 2, unless they are meant to be titles'}.`,
        owner,
        nodeId: flagged.nodeId
      });
    } else if (at) {
      // Shown at different sizes: a heading that is the only title at another size keeps its level there.
      const lead =
        titles.length === 1 ? `the Heading 1 ${names} is shown more than once ${at}` : `more than one Heading 1 shows ${at} (${names})`;
      out.push({
        severity: 'warning',
        code: 'HEADING_MULTIPLE_H1',
        message: `${label}: ${lead}, so screen readers announce more than one page title there. Check in Preview which heading titles the page ${at}, and make the others Heading 2 where that leaves every size a title, unless they are meant to be titles.`,
        owner,
        nodeId: flagged.nodeId
      });
    } else if (titles.length > 1 && titles.some((h) => h.conditions?.length)) {
      // Shown for some entries only: one that is the only title on another entry's page keeps its level there.
      out.push({
        severity: 'warning',
        code: 'HEADING_MULTIPLE_H1',
        message: `${label}: more than one Heading 1 can show on one entry’s page (${names}), so screen readers announce more than one page title there. Check in Preview which heading titles each entry’s page, and make the others Heading 2 where that leaves every entry a title, unless they are meant to be titles.`,
        owner,
        nodeId: flagged.nodeId
      });
    } else {
      const lead =
        titles.length === 1 ? `the Heading 1 ${names} is shown more than once` : `${titles.length} headings are Heading 1s (${names})`;
      out.push({
        severity: 'warning',
        code: 'HEADING_MULTIPLE_H1',
        message: `${label}: ${lead}, so screen readers announce more than one page title. Keep the ${page ? 'page’s' : 'layout’s'} title as Heading 1 and make the others Heading 2, unless they are meant to be titles.`,
        owner,
        nodeId: flagged.nodeId
      });
    }
  }
  for (const skip of review.skips) {
    const h = outline[skip.index];
    out.push({
      severity: 'warning',
      code: 'HEADING_LEVEL_SKIP',
      message: `${label}: ${headingName(h)} is a Heading ${h.level} right after a Heading ${skip.after}, so the outline skips a level. ${h.rich && skip.suggest < 3 ? `Text holds only Heading 3 and 4 subheadings, so add a Heading ${skip.suggest} above it${h.level > 3 ? ', then make it Heading 3' : ''}.` : h.levelFromSection ? `Its level is one below its section’s heading, so set the section’s Heading level to Heading ${Math.max(skip.suggest - 1, 1)}.` : `Make it Heading ${skip.suggest}.`}`,
      owner,
      nodeId: h.nodeId
    });
  }
  return out;
}

const ELEMENT_TAG_SET = new Set<string>(ELEMENT_TAGS);
const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);

/** Whether a binding place reads a field of a collection loop's row (`{ $item }`), as an element inside one may. */
const readsRowField = (slot: { field: string; value: unknown }) => {
  const b = slot.field === 'when' || slot.field === 'unless' ? conditionRef(slot.value) : slot.value;
  return isBinding(b) && '$item' in b;
};

/** Whether a binding place of a node in a tree owned by `kind` reads a collection entry, as only a layout's may. */
const readsEntry = (kind: string, slot: { field: string; value: unknown }) =>
  kind === 'template' && isEntryBinding(conditionRef(slot.value) ?? slot.value);

/**
 * What is wrong with a managed definition's roots, or null. The generator gives `rootIds[0]` the component's classes,
 * anchor and variant rules, so a design has exactly one root, and it renders an element of its own.
 */
function componentRootProblem(tree: NodeTree): { message: string; renders: boolean } | null {
  if (!tree.rootIds.length) return { message: 'its design has no top-level element, so nothing of it shows.', renders: false };
  const root = Object.hasOwn(tree.nodes, tree.rootIds[0]) ? tree.nodes[tree.rootIds[0]] : undefined;
  const renders = !!root && root.kind !== 'repeat' && root.kind !== 'slot';
  if (tree.rootIds.length > 1)
    return {
      message: `its design has ${tree.rootIds.length} top-level elements, but only the first carries the component's styles, variants and anchor. Move the others inside it, or remove them.`,
      renders
    };
  if (!renders && root)
    return {
      message: `its top-level element is a ${root.kind}, which shows no element of its own to carry the component's styles. Put it inside a container.`,
      renders
    };
  return null;
}

/** Library records other than images that a value shows as pictures (`{ assetId }`, at any depth). */
function nonImageAssets(
  state: ProjectState,
  v: unknown,
  out: ProjectState['assets']['assets'][string][] = [],
  recordings: Set<unknown> = new Set()
) {
  if (Array.isArray(v)) v.forEach((x) => nonImageAssets(state, x, out, recordings));
  else if (v && typeof v === 'object' && !isBinding(v) && !recordings.has(v)) {
    const id = (v as { assetId?: unknown }).assetId;
    const a = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    // A list item's video field holds a library video: no picture there.
    if (a && a.kind !== 'image' && !(a.kind === 'video' && isVideoValue(v))) out.push(a);
    Object.values(v).forEach((x) => nonImageAssets(state, x, out, recordings));
  }
  return out;
}

/** The item IDs a list holds more than once: a keyed list cannot show two items with one ID. */
function duplicateItemIds(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const item of list) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id !== 'string') continue;
    if (seen.has(id)) twice.add(id);
    seen.add(id);
  }
  return [...twice];
}

const duplicateItemMessage = (where: string, schema: { label: string; itemLabel?: string }, id: string) =>
  `in ${where}, more than one ${(schema.itemLabel ?? 'item').toLowerCase()} in “${schema.label}” has the ID "${id}", so the list cannot be shown. Give each one an ID of its own.`;

const nodeLabel = (n: GraphNode) =>
  n.name ? `“${n.name}”` : n.kind === 'link' ? 'a button' : n.kind === 'instance' ? 'a nested component' : `a ${n.kind} element`;

/** What sizes a query container to its content: its own width, or the horizontal stack, vertical stack or grid it sits in. */
export type ContainerCollapse = 'fit' | 'row' | 'stack' | 'grid';

/** What a visitor may see of a query container sized to its content and why, in plain words, then the setting that gives it room. */
const collapseMessage = (n: GraphNode, why: ContainerCollapse) => {
  const [but, fix] = {
    fit: ['it is set to be only as wide as its content', 'Give it a Width other than Fit content so it takes the room around it.'],
    row: [
      'the row it sits in only gives it as much width as its content',
      'Let it take its share of the row by giving it a Width and setting Grow to 1 on it.'
    ],
    stack: [
      'the stack it sits in lines its items up at their own width instead of stretching them',
      'Let it take the full width of the stack by setting Align self to Stretch on it.'
    ],
    grid: ['the grid it sits in has a column only as wide as its content', 'Hold the column open by setting a Min width on it.']
  }[why];
  return `${n.name ? `“${n.name}”` : 'a box'} can squeeze down until its text has no room: it sizes what’s inside it by its own width, but ${but}. ${fix}`;
};

/** The box whose layout places `n`: a repeat lays out no box of its own, so it is the one around it. */
export function layoutParent(n: GraphNode, parentOf: ReadonlyMap<string, GraphNode>): GraphNode | undefined {
  let parent = parentOf.get(n.id);
  for (let hops = 0; parent?.kind === 'repeat' && hops < 50; hops++) parent = parentOf.get(parent.id);
  return parent;
}

/** Each node's parent in its tree, the top-level ones having none. */
export const parentNodes = (tree: NodeTree): Map<string, GraphNode> =>
  new Map(Object.values(tree.nodes).flatMap((p) => childLists(p).flatMap((l) => l.ids.map((c) => [c, p] as const))));

/**
 * A width or flex basis in custom CSS that is room of its own: a length above zero, or math on lengths. A site
 * token's variable stands for a length. Never a keyword (auto, max-content), which leaves the width to the content.
 */
function givesRoom(value: string): boolean {
  const length = value.toLowerCase().replace(/var\([^)]*\)/g, '1px');
  return isPositiveLength(length) || (length.includes('(') && isTokenLength(length));
}

/** A flex factor as written: a signed number, or math on numbers alone. */
const isFactor = (value: string) => !/[a-z%]/i.test(value.replace(/(calc|min|max|clamp)\(/gi, '('));
/** Whether a factor can be above zero. Math is not worked out: any digit but 0 in it counts. */
const grows = (value: string) => isFactor(value) && !value.startsWith('-') && /[1-9]/.test(value);

/** What a `flex` shorthand sets: whether it grows the box, and whether its basis is room (null: auto, the width's). */
function flexParts(value: string): { grow: boolean; basis: boolean | null } {
  const word = value.toLowerCase();
  if (word === 'auto') return { grow: true, basis: null };
  if (/^(none|initial|inherit|unset|revert|revert-layer)$/.test(word)) return { grow: false, basis: null };
  const parts = splitTop(value, (ch) => ch === ' ');
  // Factors are grow, then shrink, then a basis of 0; anything else is the basis. Left out: grow 1, basis 0.
  const numbers = parts.filter(isFactor);
  const basis = parts.find((p) => !numbers.includes(p)) ?? numbers[2] ?? '0';
  return { grow: !numbers.length || grows(numbers[0]), basis: basis.toLowerCase() === 'auto' ? null : givesRoom(basis) };
}

/**
 * What holds one style rule's box open, as its declarations end up: its custom CSS is written after its style
 * properties, and a later declaration replaces an earlier one.
 */
function roomOf(r: StyleProps) {
  const zero = (v: unknown) => ['0', '0px'].includes(String(v).trim());
  const room = {
    fit: r.width === 'fit',
    width: r.width !== undefined && r.width !== 'auto' && r.width !== 'fit',
    minWidth: r.minWidth !== undefined && r.minWidth !== 'auto' && !zero(r.minWidth),
    grow: Number(r.flexGrow) > 0,
    basis: null as boolean | null
  };
  for (const decl of typeof r.customCss === 'string' ? parseCustomCss(r.customCss).decls : []) {
    const at = decl.indexOf(': ');
    const prop = decl.slice(0, at);
    const value = decl.slice(at + 2);
    if (prop === 'width') {
      room.width = givesRoom(value);
      room.fit = /^(min-content|max-content|fit-content)/i.test(value);
    } else if (prop === 'min-width') room.minWidth = givesRoom(value);
    else if (prop === 'flex-grow') room.grow = grows(value);
    else if (prop === 'flex-basis') room.basis = /^(auto|initial|unset|revert|revert-layer)$/i.test(value) ? null : givesRoom(value);
    else if (prop === 'flex') Object.assign(room, flexParts(value));
  }
  return room;
}

/**
 * Why an element that is a query container (`containerType: inline-size`) at some size may get no width, or null. A
 * query container's content never widens it, so it is as narrow as its padding wherever its width comes from its
 * content: its own width fits its content; it sits in a horizontal stack with no grow or width of its own, or in a
 * vertical stack that aligns its items rather than stretching them, with no width of its own; or in a grid with a
 * column sized by its content (auto, min-content, max-content, fit-content). Read across every size the rules name: a
 * warning, not a proof.
 */
export function queryContainerCollapse(
  n: GraphNode & { kind: 'element' },
  parentOf: ReadonlyMap<string, GraphNode>
): ContainerCollapse | null {
  const resting = (styles: ResponsiveStyles | undefined) =>
    Object.entries(styles ?? {}).flatMap(([k, v]) => (parseStyleScopeKey(k)?.state || !v || typeof v !== 'object' ? [] : [v]));
  const own = resting(n.styles);
  if (!own.some((r) => r.containerType === 'inline-size')) return null;
  const rooms = own.map(roomOf);
  const parent = layoutParent(n, parentOf);
  const around = parent?.kind === 'element' ? resting(parent.styles) : [];
  const row = around.some((r) => r.layout === 'row');
  // Custom CSS can turn the parent into a column at some size, where grow and basis size the height: the box
  // then needs a width of its own at that size.
  const turnedWithoutWidth = Object.entries(parent?.kind === 'element' ? (parent.styles ?? {}) : {}).some(
    ([key, r]) =>
      !parseStyleScopeKey(key)?.state &&
      typeof r?.customCss === 'string' &&
      parseCustomCss(r.customCss).decls.some((d) => /^flex-(direction|flow): .*column/i.test(d)) &&
      !roomOf(n.styles?.[key as keyof ResponsiveStyles] ?? {}).width
  );
  // A minimum width holds a box that fits its content open anywhere; grow or a basis does in a horizontal stack.
  const minimum = rooms.some((r) => r.minWidth);
  if (rooms.some((r) => r.fit) && !minimum && !(row && !turnedWithoutWidth && rooms.some((r) => r.grow || r.basis))) return 'fit';
  if (parent?.kind !== 'element') return null;
  const width = minimum || rooms.some((r) => r.width);
  // Flex sizes the width in a horizontal stack only (in a vertical one, the height), where a basis replaces the width.
  if (row && !minimum && !rooms.some((r) => r.grow || (r.basis ?? r.width))) return 'row';
  if (
    around.some((r) => r.layout === 'stack') &&
    around.some((r) => typeof r.align === 'string' && r.align !== 'stretch') &&
    !width &&
    !own.some((r) => r.alignSelf === 'stretch')
  )
    return 'stack';
  // A column sized by its content, not an as-many-as-fit preset (auto-fit, auto-fill), whose columns share the room.
  if (
    around.some((r) => r.layout === 'grid') &&
    around.some(
      (r) => typeof r.gridTemplate === 'string' && /(^|[\s(,])(auto|min-content|max-content|fit-content)(?![\w-])/.test(r.gridTemplate)
    ) &&
    !width
  )
    return 'grid';
  return null;
}

/**
 * Checks that catch documents edited outside the editor: unknown HTML tags, slots that do not match their
 * definition, definitions that contain themselves, and site styles that loop or point at nothing.
 */
function structureDiagnostics(state: ProjectState, keep: Keeper): Diagnostic[] {
  const out: Diagnostic[] = [];
  const styles: StyleContext = {
    state,
    tokenIds: new Set(declaredTokens(state).map((t) => t.id)),
    groupOf: new Map(declaredTokens(state).map((t) => [t.id, t.group]))
  };
  const { tokenIds, groupOf } = styles;
  const lookups = new Map<string, (nodeId: string) => string | null>();
  // Theme definitions are fixed theme data, checked when the theme is built.
  const trees = allTrees(state).filter((t) => t.owner.kind !== 'component' || state.components[t.owner.id]?.owner !== 'theme');
  const nesting = treeNesting(state, keep, trees);
  for (const [i, t] of trees.entries()) {
    const def = t.owner.kind === 'component' ? state.components[t.owner.id] : undefined;
    let groups: ((nodeId: string) => string | null) | undefined;
    const group = (nodeId: string) => (groups ??= groupLookup(t.tree))(nodeId);
    append(
      out,
      keep.tree(t, 'structure', () => nodeStructure(styles, lookups, t, def, group))
    );
    // HTML the browser would rebuild (a block in a paragraph), or a list item, term or caption outside its list or figure.
    // A container directly in a list is a warning: lists are built that way, one edit at a time.
    for (const p of nesting[i])
      out.push({
        severity: p.severity,
        code: 'TAG_NESTING',
        message: `${t.label}: ${p.message}`,
        owner: t.owner,
        nodeId: p.nodeId,
        site: p.site
      });
    if (def)
      append(
        out,
        keep.tree(t, 'design', () => designStructure(styles, t, def, group))
      );
  }
  // Lists connected to a collection, collection loops and what their elements read of each entry.
  const destination = formDestinationLookup(state);
  for (const t of allTrees(state))
    append(
      out,
      keep.tree(t, 'collectionSources', () =>
        collectionSourceProblems(state, [t], destination).map((p): Diagnostic => ({
          severity: 'error',
          code: 'COLLECTION_SOURCE',
          message: `${p.label}: ${nodeLabel(p.node)} ${p.message}`,
          owner: p.owner,
          nodeId: p.nodeId,
          site: p.key
        }))
      )
    );
  // Slot declarations of the project's own components, code components included (theme ones are checked by the loader).
  append(
    out,
    keep.shared('slots', () => slotDeclarationDiagnostics(state))
  );
  // A token property names a token of its own group. One that is gone (a hand edit, a theme without it) shows nothing.
  // Each tree's placements in turn, then the project's own definitions' defaults.
  const tokenProps = (opts: { trees: CheckedTree[]; defaults: boolean }) => {
    const found: Diagnostic[] = [];
    forEachTokenPropRef(
      state,
      (id, site) => {
        const where = { owner: site.owner, ...(site.nodeId ? { nodeId: site.nodeId } : {}) };
        if (!tokenIds.has(id))
          found.push({
            severity: 'error',
            code: 'TOKEN_MISSING',
            message: `${site.label}: a component property uses the site style "${id}", which does not exist.`,
            ...where
          });
        else if (id === GRID_COLUMNS)
          found.push({
            severity: 'error',
            code: 'TOKEN_MISSING',
            message: `${site.label}: a component property uses the site's column count "${id}", which is a number of columns, not a ${site.tokenGroup} size.`,
            ...where
          });
        else if (groupOf.get(id) !== site.tokenGroup)
          found.push({
            severity: 'error',
            code: 'TOKEN_MISSING',
            message: `${site.label}: a component property uses the site style "${id}", which is not a ${site.tokenGroup} style.`,
            ...where
          });
      },
      { themeDesigns: true, ...opts }
    );
    return found;
  };
  for (const t of allTrees(state))
    append(
      out,
      keep.tree(t, 'tokenProps', () => tokenProps({ trees: [t], defaults: false }))
    );
  append(
    out,
    keep.shared('tokenPropDefaults', () => tokenProps({ trees: [], defaults: true }))
  );
  // The site styles themselves, and definitions that place themselves.
  append(
    out,
    keep.shared('tokens', () => tokenDiagnostics(state, styles))
  );
  // The style presets, apart from where they are linked (checked with each tree's nodes).
  append(
    out,
    keep.shared('stylePresets', () => stylePresetDiagnostics(styles))
  );
  return out;
}

/** What is wrong with the site's style presets (#5388): each record, and its values as any element's styles are checked. */
function stylePresetDiagnostics(styles: StyleContext): Diagnostic[] {
  const out: Diagnostic[] = [];
  const raw = styles.state.tokens.stylePresets;
  if (raw === undefined) return out;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    out.push({
      severity: 'error',
      code: 'STYLE_PRESET_INVALID',
      message: "The site's style presets are not a list of presets, so none applies."
    });
    return out;
  }
  // Each name, case folded, by the first preset that has it.
  const names = new Map<string, string>();
  for (const [id, p] of Object.entries(raw)) {
    const name = p && typeof p === 'object' && typeof p.name === 'string' ? p.name.trim().toLocaleLowerCase() : '';
    if (name && !names.has(name)) names.set(name, id);
  }
  const checkStyles = styleChecker(styles, out);
  for (const [id, p] of Object.entries(raw)) {
    for (const message of presetRecordProblems(id, p, names))
      out.push({ severity: 'error', code: 'STYLE_PRESET_INVALID', message, site: `preset:${id}` });
    const preset = presetById(styles.state.tokens, id);
    if (preset) checkStyles({ base: preset.styles }, `Style preset "${preset.name}"`, undefined, undefined, `preset:${id}`);
  }
  return out;
}

/**
 * Each tree's nesting problems, checked in turn with one reading of the project. A tree's are kept unless its check read
 * where a design is placed (another document's placements can change it) or a check so far met a document holding
 * itself: from then on each check depends on the ones before it, so every tree is checked again, in turn, as a
 * validation of the state alone checks them.
 */
function treeNesting(state: ProjectState, keep: Keeper, trees: CheckedTree[]): NestingProblem[][] {
  const nesting = trackedNestingChecker(state);
  const found = trees.map(
    (t) =>
      keep.tree(
        t,
        'nesting',
        () => nesting.check(t.owner, t.tree),
        (r) => !r.readPlacements && !nesting.cycles()
      ).problems
  );
  if (!nesting.cycles()) return found;
  const again = trackedNestingChecker(state);
  return trees.map((t) => again.check(t.owner, t.tree).problems);
}

/** What structureDiagnostics reads to check style rules, the same for every tree. */
interface StyleContext {
  state: ProjectState;
  tokenIds: ReadonlySet<string>;
  groupOf: ReadonlyMap<string, string>;
}

/**
 * Whether a node's starting styles are rules a reset can bring back: sets of rules by size and state, on a node styled
 * itself, and no background picture (which the library may replace or remove). A rule naming a site style the site has
 * since lost is no error: the live styles are checked on their own, and a reset leaves that rule out.
 */
function startStylesShape(n: GraphNode): boolean {
  if (n.kind === 'instance' || n.kind === 'repeat' || n.kind === 'slot') return false;
  const rs = (n as { startStyles?: unknown }).startStyles;
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  return (
    plain(rs) &&
    Object.entries(rs).every(
      // Layers showing a library picture are never kept to start from (see withStartStyles).
      ([key, sc]) => parseStyleScopeKey(key) !== null && plain(sc) && !backgroundAssetIds(sc.backgroundImage).length
    )
  );
}

/** Style properties whose value outside their grammar writes nothing, so it is reported. */
const GRAMMAR_PROPS = new Set([
  'aspectRatio',
  'backdropBlur',
  'gridTemplateRows',
  'gridAutoFlow',
  'gridAutoRows',
  'gridAutoColumns',
  'gridTemplateAreas',
  'gridArea',
  'mixBlendMode',
  'backgroundClip',
  'outlineStyle',
  'outlineWidth',
  'outlineOffset',
  'outlineColor',
  'textDecorationLine',
  'textDecorationStyle',
  'textDecorationThickness',
  'textDecorationColor',
  'textDecorationSkipInk',
  'truncate',
  'whiteSpace',
  'wordBreak',
  'overflowWrap',
  'cursor',
  'pointerEvents',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'float',
  'clear',
  'columnCount',
  'columnWidth',
  'columnRuleStyle',
  'columnRuleWidth',
  'multicolSpan',
  'transformOrigin',
  'backfaceVisibility',
  'perspective',
  'perspectiveOrigin'
]);

/**
 * The variables a placement sets on part `partId` of `def` (shared/part-variables.ts), checked against what the part
 * declares: one it does not declare (a theme update took it away) changes nothing the component reads, and a value off
 * its bounds or steps, or in a state, is one the component was never made to lay out.
 */
function variableChecks(
  def: ComponentDefinition | undefined,
  partId: string,
  rs: ResponsiveStyles | undefined,
  label: string,
  owner: Diagnostic['owner'],
  nodeId: string,
  layer: string,
  what: string,
  out: Diagnostic[]
) {
  if (!def || !rs || typeof rs !== 'object') return;
  for (const [scopeId, scope] of Object.entries(rs)) {
    if (!scope || typeof scope !== 'object') continue;
    const at = parseStyleScopeKey(scopeId);
    for (const [prop, v] of Object.entries(scope)) {
      if (!isVariableStyleKey(prop)) continue;
      const site = `${nodeId}|${layer}|${scopeId}|${prop}`;
      const decl = partVariable(def, partId, prop);
      const problem = !decl
        ? `${what} sets ${prop}, which ${def.name} does not declare there as a variable (var:<id>), so it changes nothing. Reset it.`
        : at?.state
          ? `${what} sets ${decl.label} (${prop}) while ${at.state}; it is set at rest only. Reset it.`
          : variableValueProblem(decl, v);
      if (problem)
        out.push({
          severity: 'warning',
          code: decl ? 'STYLE_VARIABLE_VALUE' : 'STYLE_VARIABLE_UNKNOWN',
          message: `${label}: ${problem}`,
          owner,
          nodeId,
          site
        });
    }
  }
}

/**
 * A check of style rules, adding what it finds to `out`. `design`: the managed design whose own node the rules belong
 * to, whose site style properties they may follow (see styleBindingProblem); without it no rule may follow one.
 */
function styleChecker({ state, tokenIds, groupOf }: StyleContext, out: Diagnostic[]) {
  // The site's styles with their values, read once the first link needs them.
  let tokens: ReturnType<typeof effectiveTokens> | undefined;
  return (
    rs: ResponsiveStyles | undefined,
    label: string,
    owner: Diagnostic['owner'],
    nodeId?: string,
    layer = 'own',
    grouped = true,
    what = 'it',
    design?: { def: ComponentDefinition; node: GraphNode | undefined }
  ) => {
    // Group states with no group around the element: kept, so turning a group back on restores them, but never shown.
    if (!grouped && hasGroupStyles(rs))
      out.push({
        severity: 'warning',
        code: 'STYLE_GROUP_MISSING',
        message: `${label}: ${what} has styles for while its group is hovered or has focus, but no interaction group encloses it, so they never show. Mark a container around it as an interaction group, or reset those styles.`,
        owner,
        nodeId,
        site: `${nodeId ?? ''}|${layer}|group`
      });
    for (const [scopeId, scope] of Object.entries(rs ?? {})) {
      const at = parseStyleScopeKey(scopeId);
      // Rules under a key that names no size or state reach no stylesheet; the site styles they name are still checked.
      if (!at)
        out.push({
          severity: 'error',
          code: 'STYLE_SCOPE_INVALID',
          message: `${label}: some styles are kept under "${scopeId}", which is neither a screen size, a container width nor a hover, selected, focus or pressed state.`,
          owner,
          nodeId,
          site: `${nodeId ?? ''}|${layer}|${scopeId}`
        });
      for (const [prop, v] of Object.entries(scope ?? {})) {
        // A code part's variable is checked against the part's declaration where a placement's parts are (variableChecks).
        if (isVariableStyleKey(prop)) {
          if (!layer.startsWith('part:') && !layer.startsWith('item:'))
            out.push({
              severity: 'warning',
              code: 'STYLE_VARIABLE_UNKNOWN',
              message: `${label}: ${what} sets ${prop}, a variable only a code component's part declares, so it changes nothing here. Reset it.`,
              owner,
              nodeId,
              site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
            });
          continue;
        }
        if (at?.state && !isStateStyleProp(prop, at.state))
          out.push({
            severity: 'error',
            code: 'STYLE_STATE_PROPERTY',
            message: `${label}: ${stateStyleError(prop, at.state)}`,
            owner,
            nodeId,
            site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
          });
        // Written nowhere: the stylesheet folds visibility for screen sizes only.
        const inContainer = at && isContainerScope(at.scope) ? containerStyleError(prop) : null;
        if (inContainer)
          out.push({
            severity: 'error',
            code: 'STYLE_CONTAINER_PROPERTY',
            message: `${label}: ${inContainer}`,
            owner,
            nodeId,
            site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
          });
        // A background image names a library image, and is written only while it does.
        if (Object.hasOwn(STYLE_PROP_MAP, prop) && STYLE_PROP_MAP[prop].kind === 'media') {
          const site = `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`;
          const shape = validateStyleValue(prop, v as StyleValue);
          if (shape) {
            out.push({
              severity: 'error',
              code: 'STYLE_VALUE_INVALID',
              message: `${label}: ${shape} Nothing is written for it until it is fixed.`,
              owner,
              nodeId,
              site
            });
            continue;
          }
          // Each picture the layers name: one the library no longer has, or that is no picture, is left out.
          for (const assetId of backgroundAssetIds(v)) {
            const asset = Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
            if (!asset)
              out.push({
                severity: 'error',
                code: 'ASSET_MISSING',
                message: `${label}: a background layer references a missing asset. That layer is left out until another picture is chosen.`,
                owner,
                nodeId,
                site
              });
            else if (!isPictureAsset(asset))
              out.push({
                severity: 'error',
                code: 'ASSET_NOT_IMAGE',
                message: `${label}: a background layer shows “${asset.name}”, which is ${asset.kind === 'image' ? 'not a picture file' : `a ${asset.kind}, not a picture`}. Choose an image instead.`,
                owner,
                nodeId,
                site
              });
          }
          // A color or gradient naming a colour the site doesn't have paints nothing: what is beneath shows bare.
          for (const paint of backgroundPaints(v)) {
            const missing = missingScrimColor(state, paint);
            if (missing)
              out.push({
                severity: 'warning',
                code: 'STYLE_VALUE_INVALID',
                message: `${label}: a background layer names ${missing}, which is not one of the site's colors, so that layer is clear until it is changed.`,
                owner,
                nodeId,
                site
              });
          }
          continue;
        }
        // A clip shape or an easing is text in its own grammar, and a transform stack a value of its own, never a site
        // style: a link or anything else writes nothing.
        if ((prop === 'clipPath' || prop === 'transform' || prop === 'transitionEasing') && !isStylePropRef(v)) {
          const invalid = validateStyleValue(prop, v as StyleValue);
          if (invalid)
            out.push({
              severity: 'error',
              code: 'STYLE_VALUE_INVALID',
              message: `${label}: ${invalid} Nothing is written for it until it is fixed.`,
              owner,
              nodeId,
              site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
            });
          continue;
        }
        // A transition list is checked whole, as the stylesheet reads it; a preset is plain text, checked as any other.
        if (prop === 'transition' && isTransitionValue(v)) {
          const invalid = validateStyleValue(prop, v);
          if (invalid)
            out.push({
              severity: 'error',
              code: 'STYLE_VALUE_INVALID',
              message: `${label}: ${invalid} Nothing is written for it until it is fixed.`,
              owner,
              nodeId,
              site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
            });
          continue;
        }
        if ((prop === 'filter' || prop === 'textShadow') && !isStylePropRef(v)) {
          const site = `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`;
          const invalid = validateStyleValue(prop, v as StyleValue);
          const missing = invalid
            ? undefined
            : (prop === 'filter' ? filterColors(v) : textShadowColors(v)).map((color) => missingScrimColor(state, color)).find(Boolean);
          if (invalid || missing)
            out.push({
              severity: invalid ? 'error' : 'warning',
              code: 'STYLE_VALUE_INVALID',
              message: invalid
                ? `${label}: ${invalid} Nothing is written for it until it is fixed.`
                : prop === 'filter'
                  ? `${label}: a drop shadow names ${missing}, which is not one of the site's colors, so the filter shows nothing until it is changed.`
                  : `${label}: a text shadow names ${missing}, which is not one of the site's colors, so no text shadow shows until it is changed.`,
              owner,
              nodeId,
              site
            });
          continue;
        }
        if (isStylePropRef(v)) {
          const site = `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`;
          // Only a design's own element has a component's properties to follow; the stylesheet writes nothing for it anywhere else.
          if (!design)
            out.push({
              severity: 'error',
              code: 'BINDING_SCOPE',
              message: `${label}: ${what} has a style that follows the component property "${v.$prop}", which only an element in a component's own design can. Nothing is written for it until it is set again.`,
              owner,
              nodeId,
              site
            });
          else {
            const problem = styleBindingProblem(design.def, design.node, prop, v);
            if (problem)
              out.push({
                severity: 'error',
                code: 'BINDING_INVALID',
                message: `${label}: ${what} has a style that follows "${v.$prop}": ${problem} Nothing is written for it until it is fixed.`,
                owner,
                nodeId,
                site
              });
          }
          continue;
        }
        const token =
          v && typeof v === 'object' && typeof (v as { token?: unknown }).token === 'string' ? (v as { token: string }).token : undefined;
        // What the stylesheet writes nothing for, from a document edited or imported outside the editor: a link holding
        // more than its token that the property cannot take, or a value outside the grammar of a property that has one.
        const unwritten =
          v && typeof v === 'object' && token === undefined
            ? 'A token reference must name its site style in "token".'
            : token !== undefined && Object.keys(v as object).length > 1 && Object.hasOwn(STYLE_PROP_MAP, prop)
              ? linkShapeError(prop, v as StyleTokenRef)
              : GRAMMAR_PROPS.has(prop) && token === undefined
                ? validateStyleValue(prop, v as StyleValue)
                : null;
        if (unwritten)
          out.push({
            severity: 'error',
            code: 'STYLE_VALUE_INVALID',
            message: `${label}: ${unwritten} Nothing is written for it until it is fixed.`,
            owner,
            nodeId,
            site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
          });
        if (token === undefined) continue;
        if (!tokenIds.has(token)) {
          out.push({
            severity: 'error',
            code: 'TOKEN_MISSING',
            message: `${label}: a style uses the site style "${token}", which does not exist.`,
            owner,
            nodeId
          });
          continue;
        }
        // A site style of another kind writes a value the property cannot take (a color as a text style).
        const style = Object.hasOwn(STYLE_PROP_MAP, prop) ? STYLE_PROP_MAP[prop] : undefined;
        if (!style) continue;
        const groups: readonly string[] =
          style.tokenGroup === undefined ? [] : Array.isArray(style.tokenGroup) ? style.tokenGroup : [style.tokenGroup];
        const group = groupOf.get(token);
        if (token === GRID_COLUMNS)
          out.push({
            severity: 'error',
            code: 'TOKEN_GROUP',
            message: `${label}: ${style.label} uses the site's column count "${token}", which is a number of columns, not a size.`,
            owner,
            nodeId,
            site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
          });
        else if (group === 'container' && style.containerTokens && !style.containerTokens.includes(token))
          out.push({
            severity: 'error',
            code: 'TOKEN_GROUP',
            message: `${label}: ${style.label} uses the page width "${token}", which would push the page sideways; use the page gutter, or Max width for a page width.`,
            owner,
            nodeId
          });
        else if (group !== undefined && !groups.includes(group))
          out.push({
            severity: 'error',
            code: 'TOKEN_GROUP',
            message: groups.length
              ? `${label}: ${style.label} uses the site style "${token}", which is a ${group} style; it needs a ${groups.join(' or ')} style.`
              : `${label}: ${style.label} uses the site style "${token}", but it cannot use a site style.`,
            owner,
            nodeId,
            site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
          });
        else {
          // A style past what the property allows (a shift beyond its limits), from a theme changed under it (#4530).
          const beyond = linkedValueError((tokens ??= effectiveTokens(state)), prop, { token });
          if (beyond)
            out.push({
              severity: 'warning',
              code: 'TOKEN_GROUP',
              message: `${label}: ${beyond}`,
              owner,
              nodeId,
              site: `${nodeId ?? ''}|${layer}|${scopeId}|${prop}`
            });
        }
      }
    }
  };
}

/** One tree's nodes as structureDiagnostics checks them: tags, scope, slots, placed variants and styles. */
function nodeStructure(
  styles: StyleContext,
  lookups: Map<string, (nodeId: string) => string | null>,
  { owner, tree, label }: CheckedTree,
  def: ComponentDefinition | undefined,
  group: (nodeId: string) => string | null
): Diagnostic[] {
  const { state } = styles;
  const out: Diagnostic[] = [];
  const checkStyles = styleChecker(styles, out);
  const parentOf = parentNodes(tree);
  const inLoop = loopMembers(tree);
  for (const n of Object.values(tree.nodes)) {
    const collapse = n.kind === 'element' ? queryContainerCollapse(n, parentOf) : null;
    if (collapse)
      out.push({
        severity: 'warning',
        code: 'CONTAINER_COLLAPSE',
        message: `${label}: ${collapseMessage(n, collapse)}`,
        owner,
        nodeId: n.id,
        site: `${n.id}|containerType`
      });
    // Only a container can be an interaction group, and it is one by `true`.
    if (Object.hasOwn(n, 'interactionGroup') && (n.kind !== 'element' || (n as { interactionGroup?: unknown }).interactionGroup !== true))
      out.push({
        severity: 'error',
        code: 'GROUP_INVALID',
        message: `${label}: ${nodeLabel(n)} is marked as an interaction group, which only a container can be, by true.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|interactionGroup`
      });
    // What a button does when clicked in place of going somewhere: well formed, on a button that goes nowhere (#5392).
    if (Object.hasOwn(n, 'clickAction')) {
      const action = (n as { clickAction?: unknown }).clickAction;
      const problem =
        n.kind === 'link' ? (clickActionProblem(action) ?? clickActionConflict(n)) : 'has a click action, which only a button can have.';
      if (problem)
        out.push({
          severity: 'error',
          code: 'CLICK_ACTION_INVALID',
          message: `${label}: ${nodeLabel(n)} ${problem}`,
          owner,
          nodeId: n.id,
          site: `${n.id}|clickAction`
        });
    }
    // Its links to style presets (#5388): to presets the site has, where an element takes them.
    for (const p of presetLinkProblems(state.tokens, owner.kind, n))
      out.push({
        severity: p.severity,
        code: 'STYLE_PRESET_LINK',
        message: `${label}: ${nodeLabel(n)}: ${p.message}`,
        owner,
        nodeId: n.id,
        site: `${n.id}|stylePresets`
      });
    // The author's own data attributes (#5390): only on an element of its own, by names the site leaves free.
    if (Object.hasOwn(n, 'dataAttributes')) {
      const problem = DATA_ATTRIBUTE_KINDS.has(n.kind)
        ? dataAttributesProblem(n.dataAttributes)
        : 'Only containers, text, images, buttons, icons and dividers render data attributes.';
      if (problem)
        out.push({
          severity: 'error',
          code: 'DATA_ATTRIBUTES_INVALID',
          message: `${label}: ${nodeLabel(n)} has data attributes that can’t be written. ${problem}`,
          owner,
          nodeId: n.id,
          site: `${n.id}|dataAttributes`
        });
    }
    if (n.kind === 'element' && !isBinding(n.tag) && !ELEMENT_TAG_SET.has(n.tag))
      out.push({
        severity: 'error',
        code: 'TAG_INVALID',
        message: `${label}: "${String(n.tag)}" is not a supported element tag.`,
        owner,
        nodeId: n.id
      });
    if (n.kind === 'text' && !isBinding(n.tag) && !TEXT_TAG_SET.has(n.tag))
      out.push({
        severity: 'error',
        code: 'TAG_INVALID',
        message: `${label}: "${String(n.tag)}" is not a supported text tag.`,
        owner,
        nodeId: n.id
      });
    // A carousel's buttons go beside its list, which only a plain list can have.
    if ((n as { carousel?: unknown }).carousel !== undefined && !isCarouselTrack(n))
      out.push({
        severity: 'error',
        code: 'CAROUSEL_INVALID',
        message: `${label}: ${nodeLabel(n)} is marked as a carousel, which only a bulleted list (ul) that is not itself a link can be.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|carousel`
      });
    if (
      n.kind === 'text' &&
      n.datetime !== undefined &&
      (n.rich ||
        (!isBinding(n.datetime) &&
          (typeof n.datetime !== 'string' || (n.datetime.trim() !== '' && !isDateFieldValue(n.datetime.trim(), true)))))
    )
      out.push({
        severity: 'error',
        code: 'DATETIME_INVALID',
        message: `${label}: ${nodeLabel(n)} ${n.rich ? 'is rich text, which cannot state a date' : 'states a date that is not written YYYY-MM-DD, or YYYY-MM-DDTHH:MM with a time'}.`,
        owner,
        nodeId: n.id
      });
    // Rich text links its words span by span; only plain text leads somewhere as a whole (`<h2><a>…</a></h2>`).
    if (n.kind === 'text' && n.rich && (n as { link?: unknown }).link !== undefined)
      out.push({
        severity: 'error',
        code: 'TEXT_LINK_INVALID',
        message: `${label}: ${nodeLabel(n)} is rich text with one destination for all its words. Rich text links its words span by span; make it plain text, or remove the destination.`,
        owner,
        nodeId: n.id
      });
    // A page or the shared header and footer has no UI state to open a dialog with (a design's are checked with its state).
    if (!def && (n as { overlay?: unknown }).overlay !== undefined)
      out.push({
        severity: 'error',
        code: 'OVERLAY_INVALID',
        message: `${label}: ${nodeLabel(n)} shows over the page as a dialog or drawer, which only a container in a component’s design can.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|overlay`
      });
    // A page or the shared header and footer has no UI state for content to come into view by.
    if (!def && (n as { stateEnter?: unknown }).stateEnter !== undefined)
      out.push({
        severity: 'error',
        code: 'STATE_ENTER_INVALID',
        message: `${label}: ${nodeLabel(n)} ${stateEnterProblem(undefined, n)}`,
        owner,
        nodeId: n.id,
        site: `${n.id}|stateEnter`
      });
    // A list or a slot renders what it holds and no element of its own, so styles on one would show nowhere (#3091).
    if ((n.kind === 'repeat' || n.kind === 'slot') && n.styles != null)
      out.push({
        severity: 'error',
        code: n.kind === 'repeat' ? 'REPEAT_STYLES' : 'SLOT_STYLES',
        message: `${label}: ${n.kind === 'repeat' ? 'a list' : 'a slot'} renders no element of its own, so the styles on it show nowhere. Style the container around it to lay out its items, or an element inside it to style each one.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|styles`
      });
    // What an element started with (#4172) is kept for its reset: a placement, a list and a slot start with no styles.
    if (Object.hasOwn(n, 'startStyles') && !startStylesShape(n))
      out.push({
        severity: 'error',
        code: 'START_STYLES_INVALID',
        message: `${label}: ${nodeLabel(n)} keeps the styles it started with in a form a reset can't bring back. Remove its "startStyles".`,
        owner,
        nodeId: n.id,
        site: `${n.id}|startStyles`
      });
    if (n.kind === 'slot' && !def)
      out.push({
        severity: 'error',
        code: 'SLOT_INVALID',
        message: `${label}: slots can only be placed inside a component definition.`,
        owner,
        nodeId: n.id
      });
    // Properties and list items belong to a component: a page or the shared header and footer has none to show. A
    // collection loop shows entries anywhere, and what its elements read of them is checked with it (below).
    else if (n.kind === 'repeat' && !def && !isRowLoop(n))
      out.push({
        severity: 'error',
        code: 'BINDING_SCOPE',
        message: `${label}: a repeat shows a component's list, so it can only be placed inside a component definition.`,
        owner,
        nodeId: n.id,
        site: n.id
      });
    else if (
      !def &&
      bindingSlots(n).some(
        (sl) =>
          !readsEntry(owner.kind, sl) &&
          !(inLoop.has(n.id) && readsRowField(sl)) &&
          (sl.field === 'when' || sl.field === 'unless' ? conditionRef(sl.value) : isBindingRef(sl.value))
      )
    )
      out.push({
        severity: 'error',
        code: 'BINDING_SCOPE',
        message: bindingSlots(n).some((sl) => isEntryBinding(conditionRef(sl.value) ?? sl.value))
          ? `${label}: ${nodeLabel(n)} shows a field of a collection entry, which only an element of a collection's layout can.`
          : `${label}: ${nodeLabel(n)} shows a component property, list item field or UI state, which only an element inside a component definition can.`,
        owner,
        nodeId: n.id,
        site: n.id
      });
    else if (owner.kind === 'template' && Object.hasOwn(state.collections, owner.id))
      for (const { message: problem } of entryBindingProblems(state, state.collections[owner.id], n))
        out.push({
          severity: 'error',
          code: 'BINDING_INVALID',
          message: `${label}: ${nodeLabel(n)} ${problem}`,
          owner,
          nodeId: n.id,
          site: n.id
        });
    else if (n.kind === 'slot' && def && !Object.hasOwn(def.slots ?? {}, n.slot))
      out.push({
        severity: 'error',
        code: 'SLOT_INVALID',
        message: `${label}: the slot "${n.slot}" is not declared by the component.`,
        owner,
        nodeId: n.id
      });
    // A fallback damaged by hand shows nothing until it is fixed.
    if (n.kind === 'slot' && n.children !== undefined && (!Array.isArray(n.children) || n.children.some((c) => typeof c !== 'string')))
      out.push({
        severity: 'error',
        code: 'SLOT_INVALID',
        message: `${label}: the fallback content of the slot "${n.slot}" is not a list of elements.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|fallback`
      });
    // Checked on its own, so a read reported on the same button never hides an action added to it.
    if (!def && Object.hasOwn(n, 'stateAction'))
      out.push({
        severity: 'error',
        code: 'BINDING_SCOPE',
        message: `${label}: ${nodeLabel(n)} changes UI state, which only a button inside a component definition can.`,
        owner,
        nodeId: n.id,
        site: `${n.id}|stateAction`
      });
    if (n.kind === 'instance') {
      const target = state.components[n.definitionId];
      for (const s of Object.keys(n.slots ?? {})) {
        const placed = n.slots![s];
        if (!Array.isArray(placed)) {
          out.push({
            severity: 'error',
            code: 'SLOT_INVALID',
            message: `${label}: the content placed in "${s}" of ${displayName(state, n)} is damaged and cannot be shown.`,
            owner,
            nodeId: n.id
          });
          continue;
        }
        if (target && !Object.hasOwn(target.slots ?? {}, s)) {
          out.push({
            severity: 'error',
            code: 'SLOT_INVALID',
            message: `${label}: content is placed in "${s}", which ${target.name} does not have.`,
            owner,
            nodeId: n.id
          });
          continue;
        }
        // What the slot holds must be what it takes, and no more than it holds (a hand edit, or a contract tightened since).
        const decl = target ? slotDecl(state, n, s) : undefined;
        if (!decl || slotDeclProblem(decl)) continue;
        const fill = slotFill(state, tree, placed, decl, def);
        const where = `${label}: the “${decl.label}” slot of ${displayName(state, n)}`;
        for (const r of fill.refusedAll)
          out.push({
            severity: 'error',
            code: 'SLOT_REFUSED',
            message: `${where} takes ${slotAccepts(decl, state)}, but holds ${r.what}.`,
            owner,
            nodeId: r.nodeId
          });
        // The message leaves the count out, so taking content out of a slot that is still over its limit is no new problem.
        if (decl.max !== undefined && fill.count > decl.max)
          out.push({
            severity: 'error',
            code: 'SLOT_FULL',
            message: `${where} holds at most ${decl.max}, but shows more.`,
            owner,
            nodeId: n.id
          });
      }
      for (const [axis, v] of Object.entries(n.variants ?? {})) {
        if (!target || isBindingRef(v)) continue;
        const a = target.variantAxes && Object.hasOwn(target.variantAxes, axis) ? target.variantAxes[axis] : undefined;
        if (!a || !Object.hasOwn(a.options, v))
          out.push({
            severity: 'warning',
            code: 'VARIANT_UNKNOWN',
            message: `${label}: ${target.name} has no ${axis} "${String(v)}", so it shows its default.`,
            owner,
            nodeId: n.id
          });
      }
      const placed = group(n.id) !== null;
      const partWords = (partId: string) =>
        partId === 'root' ? displayName(state, n) : `the “${partId}” part of ${displayName(state, n)}`;
      for (const [partId, o] of Object.entries(n.overrides ?? {})) {
        // A hand-edited part's styles that are not a record: the page writes nothing for that part.
        if (!o || typeof o !== 'object' || Array.isArray(o)) {
          out.push({
            severity: 'error',
            code: 'PART_STYLES_INVALID',
            message: `${label}: the styles set on ${partWords(partId)} are not in the expected form, so the page shows none of them.`,
            owner,
            nodeId: n.id
          });
          continue;
        }
        checkStyles(o, label, owner, n.id, `part:${partId}`, partInInteractionGroup(target, partId, placed, lookups), partWords(partId));
        variableChecks(target, partId, o, label, owner, n.id, `part:${partId}`, partWords(partId), out);
      }
      for (const [partId, entry] of Object.entries(n.itemOverrides ?? {})) {
        const valid =
          !!entry &&
          typeof entry === 'object' &&
          typeof entry.list === 'string' &&
          !!entry.items &&
          typeof entry.items === 'object' &&
          !Array.isArray(entry.items);
        if (!valid)
          out.push({
            severity: 'error',
            code: 'ITEM_STYLES_INVALID',
            message: `${label}: the styles set on single items of "${partId}" are not in the expected form.`,
            owner,
            nodeId: n.id
          });
        else if (Object.values(entry.items).some((rs) => !rs || typeof rs !== 'object' || Array.isArray(rs)))
          out.push({
            severity: 'error',
            code: 'ITEM_STYLES_INVALID',
            message: `${label}: the styles set on a single item of "${partId}" are not in the expected form.`,
            owner,
            nodeId: n.id
          });
        else
          for (const [itemId, rs] of Object.entries(entry.items)) {
            checkStyles(
              rs,
              label,
              owner,
              n.id,
              `item:${partId}:${itemId}`,
              partInInteractionGroup(target, partId, placed, lookups),
              `one item of ${partWords(partId)}`
            );
            variableChecks(target, partId, rs, label, owner, n.id, `item:${partId}:${itemId}`, `one item of ${partWords(partId)}`, out);
          }
      }
    }
    checkStyles(
      n.styles,
      label,
      owner,
      n.id,
      'own',
      group(n.id) !== null,
      nodeLabel(n),
      def?.kind === 'managed' && owner.kind === 'component' ? { def, node: n } : undefined
    );
  }
  return out;
}

/** A design's own variants and slots, as structureDiagnostics checks them after its nodes. */
function designStructure(
  styles: StyleContext,
  { owner, tree, label }: CheckedTree,
  def: ComponentDefinition,
  group: (nodeId: string) => string | null
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const checkStyles = styleChecker(styles, out);
  for (const { axis, id, option: v } of variantOptions(def))
    for (const [nid, st] of Object.entries(v.styles ?? {})) {
      const styled = Object.hasOwn(tree.nodes, nid) ? tree.nodes[nid] : undefined;
      // A list or a slot renders no element of its own for the look's rule to style (#3091).
      if (st != null && styled && (styled.kind === 'repeat' || styled.kind === 'slot'))
        out.push({
          severity: 'error',
          code: styled.kind === 'repeat' ? 'REPEAT_STYLES' : 'SLOT_STYLES',
          message: `${label}: its ${id} look styles ${styled.kind === 'repeat' ? 'a list' : 'a slot'}, which renders no element of its own, so those styles show nowhere. Style the container around it, or an element inside it.`,
          owner,
          nodeId: nid,
          site: `${nid}|variant:${axis}:${id}`
        });
      checkStyles(
        st,
        label,
        owner,
        nid,
        `variant:${axis}:${id}`,
        group(nid) !== null,
        styled ? `${nodeLabel(styled)} in its ${id} look` : 'a node',
        def.kind === 'managed' ? { def, node: styled } : undefined
      );
    }
  if (!variantIdsValid(def))
    out.push({
      severity: 'warning',
      code: 'VARIANT_ID_INVALID',
      message: `${label}: a variant name uses characters that cannot be generated, so that variant is ignored.`,
      owner
    });
  for (const [axis, a] of Object.entries(def.variantAxes ?? {}))
    if (!Object.hasOwn(a.options ?? {}, a.default))
      out.push({
        severity: 'error',
        code: 'VARIANT_INVALID',
        message: `${label}: the default of the "${a.label ?? axis}" variant axis ("${a.default}") is not one of its options.`,
        owner
      });
  const reachable = new Set(tree.rootIds.flatMap((r) => subtreeIds(tree, r)));
  if (def.kind === 'managed')
    for (const s of Object.keys(def.slots ?? {}))
      if (!Object.values(tree.nodes).some((n) => n.kind === 'slot' && n.slot === s && reachable.has(n.id)))
        out.push({
          severity: 'warning',
          code: 'SLOT_UNPLACED',
          message: `${label}: the "${def.slots![s].label}" slot is declared but not placed, so content put there will not show.`,
          owner
        });
  return out;
}

/** The slot declarations of the project's own components, code components included (theme ones are checked by the loader). */
function slotDeclarationDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const def of Object.values(state.components)) {
    if (def.owner === 'theme') continue;
    for (const [k, d] of Object.entries(def.slots ?? {})) {
      const problem = slotDeclProblem(d);
      if (problem)
        out.push({
          severity: 'error',
          code: 'SLOT_INVALID',
          message: `${def.name}: the slot "${k}" ${problem}.`,
          owner: { kind: 'component', id: def.id }
        });
    }
    // Each axis of code arrives in the property its manifest names, which must be one the code can take.
    for (const p of codeAxisProblems(def))
      out.push({
        severity: 'error',
        code: 'VARIANT_INVALID',
        message: `${def.name}: ${p.message}`,
        owner: { kind: 'component', id: def.id }
      });
  }
  return out;
}

/** What is wrong with the site styles (their links, the dark palette, cycles), then the first definition that places itself. */
function tokenDiagnostics(state: ProjectState, { tokenIds, groupOf }: StyleContext): Diagnostic[] {
  const out: Diagnostic[] = [];
  // The site's column count, as tokens.json has it: a whole number in range, following nothing (#4899).
  // A link to another kind of style is reported with every other such link, below.
  const count = state.tokens.overrides[GRID_COLUMNS];
  const ref = count && typeof count === 'object' && Object.keys(count).length === 1 ? (count as { token?: unknown }).token : undefined;
  if (Object.hasOwn(state.tokens.overrides, GRID_COLUMNS) && !(typeof ref === 'string' && groupOf.get(ref) !== groupOf.get(GRID_COLUMNS))) {
    const problem = gridColumnsError(count, 'Grid columns');
    if (problem) out.push({ severity: 'error', code: 'TOKEN_GROUP', message: `${problem} Set it in Site styles, Layout, Grid.` });
  }
  for (const [id, v] of [...Object.entries(state.tokens.overrides), ...state.tokens.custom.map((t) => [t.id, t.value] as const)]) {
    // Editing refuses these; one written by hand or by an older version still exports, metric by metric.
    if (groupOf.get(id) === 'text' && v && typeof v === 'object' && 'token' in v)
      out.push({
        severity: 'warning',
        code: 'TOKEN_TEXT_LINK',
        message: `The site style "${id}" follows another text style, which text styles cannot do. Give it its own font, size and spacing in Site styles.`
      });
    const isFamily = !!v && typeof v === 'object' && 'family' in v;
    const r = (isFamily ? (v as { family: unknown }).family : v) as unknown;
    if (!r || typeof r !== 'object' || !('token' in (r as object))) continue;
    const ref = (r as { token: unknown }).token;
    const want = isFamily ? 'font' : groupOf.get(id);
    if (typeof ref !== 'string')
      out.push({ severity: 'error', code: 'TOKEN_MISSING', message: `The site style "${id}" has a malformed reference.` });
    else if (!tokenIds.has(ref))
      out.push({ severity: 'error', code: 'TOKEN_MISSING', message: `The site style "${id}" refers to "${ref}", which does not exist.` });
    else if (want && groupOf.get(ref) !== want)
      out.push({
        severity: 'error',
        code: 'TOKEN_MISSING',
        message: `The site style "${id}" refers to "${ref}", which is not a ${want} style.`
      });
    else if (ref === GRID_COLUMNS)
      out.push({
        severity: 'error',
        code: 'TOKEN_MISSING',
        message: `The site style "${id}" refers to "${ref}", the site's column count, which is a number of columns, not a size.`
      });
  }
  if (state.tokens.variation !== undefined && !recordedVariation(state.tokens))
    out.push({
      severity: 'warning',
      code: 'TOKEN_MISSING',
      message: "The style variation recorded in tokens.json is not one, so Site styles counts the site's changes from its theme."
    });
  // How each web font loads (#4528): the stylesheet takes swap for anything else, so a hand edit is said here.
  const display: unknown = state.tokens.fontDisplay;
  if (display !== undefined) {
    const map = display && typeof display === 'object' && !Array.isArray(display) ? (display as Record<string, unknown>) : null;
    const bad = map ? Object.keys(map).filter((k) => !isFontDisplay(map[k])) : [];
    if (!map || bad.length)
      out.push({
        severity: 'warning',
        code: 'TOKEN_MISSING',
        message: map
          ? `How ${bad.map((k) => `"${k.slice(0, 60)}"`).join(', ')} loads in tokens.json is not ${FONT_DISPLAYS.join(', ')}, so ${bad.length === 1 ? 'it loads' : 'they load'} as swap.`
          : 'How fonts load in tokens.json is not a list of font families, so every font loads as swap.'
      });
  }
  // The dark palette's colours: the generated stylesheet leaves out one it cannot use, so each is said here.
  const dark = state.tokens.darkOverrides;
  if (dark !== undefined && (!dark || typeof dark !== 'object' || Array.isArray(dark)))
    out.push({
      severity: 'warning',
      code: 'TOKEN_MISSING',
      message: 'The dark palette in tokens.json is not a list of colors, so the site shows its light colors in the dark palette too.'
    });
  else if (dark)
    for (const [id, v] of Object.entries(dark)) {
      const ref = darkValue(v);
      if (groupOf.get(id) !== 'color')
        out.push({
          severity: 'warning',
          code: 'TOKEN_MISSING',
          message: `The dark palette has a color for "${id}", which is not a color of this site, so it is left out.`
        });
      else if (ref === null || (typeof ref === 'string' && validateStyleValue('color', ref)))
        out.push({
          severity: 'warning',
          code: 'TOKEN_MISSING',
          message: `The dark palette's color for "${id}" is not a color, so it shows its light color.`
        });
      // A link that leads nowhere is an error, as one in the light palette is: an edit (a theme without the color it
      // follows) cannot bring one in.
      else if (typeof ref === 'object' && !tokenIds.has(ref.token))
        out.push({
          severity: 'error',
          code: 'TOKEN_MISSING',
          message: `The dark palette's "${id}" follows "${ref.token}", which does not exist.`
        });
      else if (typeof ref === 'object' && groupOf.get(ref.token) !== 'color')
        out.push({
          severity: 'error',
          code: 'TOKEN_MISSING',
          message: `The dark palette's "${id}" follows "${ref.token}", which is not a color style.`
        });
    }
  const cycle = findTokenCycle(state);
  if (cycle)
    out.push({ severity: 'error', code: 'TOKEN_CYCLE', message: `The site style "${cycle}" refers back to itself through other styles.` });
  // Definitions that place themselves, directly or through others, can never render.
  const deps = (id: string): string[] => {
    const d = state.components[id];
    if (!d) return [];
    // Managed definitions depend on what their tree places; code declares its dependencies.
    const ids = new Set(d.kind === 'code' ? (d.dependencies ?? []) : []);
    for (const n of Object.values(d.tree?.nodes ?? {})) if (n.kind === 'instance') ids.add(n.definitionId);
    return [...ids];
  };
  const state_ = new Map<string, 'open' | 'done'>();
  const visit = (id: string, path: string[]): string[] | null => {
    if (state_.get(id) === 'done') return null;
    if (state_.get(id) === 'open') return [...path.slice(path.indexOf(id)), id];
    state_.set(id, 'open');
    for (const dep of deps(id)) {
      const c = visit(dep, [...path, id]);
      if (c) return c;
    }
    state_.set(id, 'done');
    return null;
  };
  for (const id of Object.keys(state.components).sort()) {
    const c = visit(id, []);
    if (c) {
      out.push({
        severity: 'error',
        code: 'DEF_CYCLE',
        message: `${c.map((x) => state.components[x]?.name ?? x).join(' → ')}: a component cannot contain itself.`,
        owner: { kind: 'component', id: c[0] }
      });
      break;
    }
  }
  return out;
}

/** The links a property value holds, read as its schema stores them: a link, rich text's spans, and list item and object fields. */
function linksOf(schema: PropSchema | undefined, v: unknown): Array<{ type: unknown; target: string }> {
  if (!schema || !v || typeof v !== 'object' || isBinding(v)) return [];
  const link = (l: unknown) =>
    l && typeof l === 'object' && typeof (l as { target?: unknown }).target === 'string' ? [l as { type: unknown; target: string }] : [];
  switch (schema.type) {
    case 'link':
      return link(v);
    case 'richtext':
      return (Array.isArray(v) ? v : []).flatMap((b) => {
        const block = (b && typeof b === 'object' ? b : {}) as { spans?: unknown; items?: unknown; rows?: unknown };
        // A table's cells are runs as a list's items are.
        const cells = Array.isArray(block.rows) ? block.rows.flatMap((r) => (Array.isArray(r) ? r : [])) : [];
        const spans = [
          ...(Array.isArray(block.spans) ? block.spans : []),
          ...[...(Array.isArray(block.items) ? block.items : []), ...cells].flatMap((it) => (Array.isArray(it) ? it : []))
        ];
        return spans.flatMap((sp) => link((sp as { link?: unknown } | null)?.link));
      });
    case 'list':
      return (Array.isArray(v) ? v : []).flatMap((it) =>
        it && typeof it === 'object'
          ? Object.entries(schema.fields ?? {}).flatMap(([f, fs]) => linksOf(fs, (it as Record<string, unknown>)[f]))
          : []
      );
    case 'object':
      return Array.isArray(v)
        ? []
        : Object.entries(schema.fields ?? {}).flatMap(([f, fs]) => linksOf(fs, (v as Record<string, unknown>)[f]));
    case 'table': {
      // Each row's cells, spans keyed by column: shown in full or not, a cell's link is moved and counted like any other.
      const rows = (v as { rows?: unknown }).rows;
      return (Array.isArray(rows) ? rows : []).flatMap((r) => {
        const cells = r && typeof r === 'object' ? (r as { cells?: unknown }).cells : undefined;
        return cells && typeof cells === 'object'
          ? Object.values(cells).flatMap((c) => (Array.isArray(c) ? c : []).flatMap((sp) => link((sp as { link?: unknown } | null)?.link)))
          : [];
      });
    }
    default:
      return [];
  }
}
