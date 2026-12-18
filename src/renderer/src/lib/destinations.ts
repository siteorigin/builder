import type { Diagnostic, EditorDestination, EntryFieldPlace, ExportNote } from '@shared/api';
import type {
  ComponentDefinition,
  ElementRef,
  GraphNode,
  ListItem,
  OwnerRef,
  ProjectState,
  ResponsiveScope,
  ResponsiveStyles
} from '@shared/types';
import { RESPONSIVE_SCOPES, parseStyleScopeKey } from '@shared/types';
import { findParent } from '@engine/tree';
import { publicUrl } from '@shared/public-url';
import { searchService } from '@shared/site-search';
import { isShopifyConnection } from '@shared/shopify/connection';
import { TURNSTILE_PROP, formFieldsAsSent, formKeyClashes, formServiceSetup, formUnchoosable, isFormContract } from '@shared/form-contract';
import { withChoiceSources } from '@shared/form-choice-sources';
import {
  API_ACTION_STATIC_CODE,
  CONTACT_LINK_MISMATCH,
  LOCAL_URL_CODE,
  PAYMENT_LINK_CODE,
  SHOPIFY_UNCONNECTED,
  websiteShopProblems,
  websiteTrees
} from '@pipeline/validate';
import { serviceOf } from '@pipeline/website-forms';
import { hostRuleMessages } from '@generator/host-redirects';
import { collectionRouteOwner } from '@shared/collections';
import { findEntry, hasArchivePages } from '@shared/collections';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { showsSiteSearch } from '@generator/webmcp';
import { HEADER_NOTICE_EXPIRED, netlifyFormClashes } from '@generator/checks';
import { treeFor } from '@shared/model';
import { requiredSite } from '@engine/required';
import { CONTRAST_CODE, contrastPlaceOf } from '@pipeline/accessibility';
import { siteTheme } from '@catalogue/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { elementOfPair } from '@shared/element-defaults';
import { samplePlace, type SamplePlace } from '@pipeline/sample-content';
import { TRANSLATION_REVIEW_CODE } from '@shared/translation-review';

type FormDestination = Extract<EditorDestination, { kind: 'form' }>;

/** The settings a form finding is fixed in, by its code. */
const FORM_SETTINGS: Record<string, FormDestination['setting']> = {
  FORM_UNCONNECTED: 'connection',
  FORM_TURNSTILE_KEY: 'turnstile',
  FORM_FIELD_KEYS: 'fieldKeys',
  FORM_NO_CHOICES: 'fieldChoices',
  FORM_NAME_DUPLICATE: 'formName'
};

/** One of the theme's forms (the contact or signup form), or a copy of one: what a form finding is about (as netlifyFormName reads it). */
const isContactForm = (def: ComponentDefinition | undefined) =>
  !!def && def.kind === 'code' && (isFormContract(def.componentId) || isFormContract(def.provenance?.componentId));

/**
 * Where a Project health finding is fixed, when that is a contact form's settings, a field of Site details or Colors: the
 * same places an export's notes lead to. Null for any other finding, which keeps its own action (Show on page).
 */
export function destinationForDiagnostic(state: ProjectState, d: Diagnostic): EditorDestination | null {
  // Sample content: the field or element that holds it, or the site's or page's setting.
  const sample = samplePlace(d);
  if (sample) return sampleDestination(state, d, sample);
  // The site's icon and sharing image are set in Site details, not on any page.
  if (!d.owner && (d.site === 'favicon' || d.site === 'socialImage' || d.site === 'logo')) return { kind: 'site', field: d.site };
  // A theme colour pair too faint to read is fixed in Colors, in its palette, at the text colour a fix changes.
  const contrast = d.code === CONTRAST_CODE && !d.owner ? contrastPlaceOf(d.site) : null;
  if (contrast) {
    // A pair one of the site's element defaults makes (#5386): its colour is chosen in Elements, at that element.
    const element = elementOfPair(contrast.pairId, state.tokens, effectiveTokens(state));
    if (element) return { kind: 'colors', scheme: contrast.scheme, element };
    const pair = siteTheme(state).contrastPairs?.find((p) => p.id === contrast.pairId);
    return { kind: 'colors', scheme: contrast.scheme, ...(pair ? { token: pair.fg } : {}) };
  }
  // Text a placement's design makes hard to read with a colour the placement chose: that property, in the Inspector.
  if (
    (d.code === 'TEXT_CONTRAST_LOW' || d.code === 'TEXT_CONTRAST_UNVERIFIED') &&
    d.prop &&
    d.nodeId &&
    d.owner &&
    (d.owner.kind === 'page' || d.owner.kind === 'shell')
  ) {
    const owner = d.owner as OwnerRef;
    const tree = treeFor(state, owner);
    const node = tree && Object.hasOwn(tree.nodes, d.nodeId) ? tree.nodes[d.nodeId] : undefined;
    const def =
      node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    const schema = def && Object.hasOwn(def.properties, d.prop) ? def.properties[d.prop] : undefined;
    return schema?.type === 'token' ? { kind: 'prop', owner, nodeId: d.nodeId, prop: d.prop } : null;
  }
  // Text made hard to read by a colour set on the element itself (or a part of it, or an element around it): its Style.
  if (
    (d.code === 'TEXT_CONTRAST_LOW' || d.code === 'TEXT_CONTRAST_UNVERIFIED') &&
    d.nodeId &&
    d.owner &&
    (d.owner.kind === 'page' || d.owner.kind === 'shell')
  )
    return styleDestination(state, d.owner as OwnerRef, d.nodeId, d.site);
  // A page behind a newer version of it in another language: its Translation review, with the versions to check.
  if (d.code === TRANSLATION_REVIEW_CODE && d.owner?.kind === 'page' && Object.hasOwn(state.pages, d.owner.id))
    return { kind: 'pageSeo', pageId: d.owner.id, field: 'translationReview' };
  // A shop section that shows visitors nothing while the site has no store: the store is connected in Site settings.
  if (d.code === SHOPIFY_UNCONNECTED) return { kind: 'siteSection', section: 'site-shopify' };
  // A button that calls the site's API on a site built without its server: the button, where it is (#5392).
  if (d.code === API_ACTION_STATIC_CODE) {
    const target = diagnosticTarget(state, d);
    return target ? { kind: 'element', owner: target.owner, nodeId: target.nodeId } : null;
  }
  // An image with no description or no picture, a button with no link, a link to a draft: the field that holds it, in
  // the Inspector.
  const field = fieldDestination(state, d);
  if (field) return field;
  // A payment link no field of its node holds (a layout's button, say): the element, where it is (#5508).
  if (d.code === PAYMENT_LINK_CODE) {
    const target = diagnosticTarget(state, d);
    return target ? { kind: 'element', owner: target.owner, nodeId: target.nodeId } : null;
  }
  // A verification code the website cannot use is corrected in Search engine verification.
  if (!d.owner && d.code === 'VERIFICATION_INVALID') return { kind: 'site', field: 'verification' };
  // An old address that sends visitors nowhere, or not straight there, is fixed in its row of Redirects.
  if (!d.owner && d.site?.startsWith('redirect:')) return { kind: 'site', field: 'redirects' };
  // A placement missing a value its component requires: its field, in the Inspector.
  if (
    d.code === 'PROP_REQUIRED_EMPTY' &&
    d.owner &&
    d.nodeId &&
    d.site &&
    ['page', 'shell', 'template', 'component'].includes(d.owner.kind)
  ) {
    const at = requiredSite(d.site, d.owner as OwnerRef, d.nodeId);
    return at ? { kind: 'prop', owner: d.owner as OwnerRef, nodeId: d.nodeId, ...at } : null;
  }
  // A link to a draft or a hidden section, or an image with no picture, that no field of a placement holds, in a collection's layout or a
  // published entry's text: the layout (on the entry whose page shows the link), the index, or the entry in the writer.
  // On a page or a shared part, the row shows the element itself.
  if ((d.code === 'LINK_TO_DRAFT' || d.code === 'LINK_SECTION_HIDDEN' || d.code === 'IMAGE_UNFILLED') && d.owner) {
    const { kind, id } = d.owner;
    if (kind === 'entry') return d.code === 'IMAGE_UNFILLED' ? null : entryTextDestination(state, id);
    if ((kind === 'template' || kind === 'archive') && d.nodeId) {
      return {
        kind: 'element',
        owner: { kind, id },
        nodeId: d.nodeId,
        ...(kind === 'template' && d.entryId ? { entryId: d.entryId } : {})
      };
    }
    return null;
  }
  // A link that goes nowhere in an entry: its text, or the field that holds it, in the writer.
  if (d.code === 'LINK_BROKEN' && d.owner?.kind === 'entry') {
    const text = entryTextDestination(state, d.owner.id);
    const value = d.site?.startsWith('values|') ? d.site.split('|')[1] : undefined;
    return text?.kind === 'entry' && value ? { ...text, value } : text;
  }
  // An accessibility finding, or a heading to review, in a collection's layout: the element, in that layout.
  if (
    (ACCESSIBILITY_CODES.has(d.code) || d.code.startsWith('HEADING_')) &&
    d.owner &&
    d.nodeId &&
    (d.owner.kind === 'template' || d.owner.kind === 'archive')
  )
    return { kind: 'element', owner: { kind: d.owner.kind, id: d.owner.id }, nodeId: d.nodeId };
  const setting = Object.hasOwn(FORM_SETTINGS, d.code) ? FORM_SETTINGS[d.code] : null;
  if (!setting || !d.owner || !d.nodeId || !['page', 'shell', 'template', 'archive', 'component'].includes(d.owner.kind)) return null;
  // A field finding names its row (`${nodeId}|fields|${itemId}`): each finding leads to its own.
  const row = d.site?.startsWith(`${d.nodeId}|fields|`) ? d.site.slice(`${d.nodeId}|fields|`.length) : undefined;
  const dest: EditorDestination = { kind: 'form', owner: d.owner as OwnerRef, nodeId: d.nodeId, setting, ...(row ? { itemId: row } : {}) };
  // A clash found at a placement whose design holds the form has no form settings there: it is shown on the page.
  return formDestinationField(state, dest) ? dest : null;
}

/**
 * Where a link in a published entry's text is changed: the entry's body, in the writer. Project health's finding and the
 * Export dialog's row for the same link to a draft both lead here (#1884). Null once the entry is gone.
 */
export function entryTextDestination(state: ProjectState, entryId: string): EditorDestination | null {
  const found = findEntry(state, entryId);
  return found ? { kind: 'entry', collectionId: found.collection.settings.id, entryId, field: 'body' } : null;
}

/** The findings whose diagnostic names the content field that holds what it is about (Diagnostic.at). */
const FIELD_CODES = new Set([
  'ALT_MISSING',
  'BUTTON_UNLINKED',
  'SOCIAL_LINK_UNLINKED',
  'LINK_TO_DRAFT',
  'LINK_SECTION_HIDDEN',
  'IMAGE_UNFILLED',
  HEADER_NOTICE_EXPIRED,
  LOCAL_URL_CODE,
  PAYMENT_LINK_CODE,
  CONTACT_LINK_MISMATCH
]);

/**
 * The content field a finding names (Diagnostic.at), on its element as it is now: an image with no description at its
 * description, one with no picture at its picker.
 */
function fieldDestination(state: ProjectState, d: Diagnostic): EditorDestination | null {
  if (!FIELD_CODES.has(d.code) || !d.at || !d.nodeId || !d.owner) return null;
  // A code component's local address may be in a project component's design, which Component Studio opens.
  const inDesign =
    d.code === LOCAL_URL_CODE &&
    d.owner.kind === 'component' &&
    Object.hasOwn(state.components, d.owner.id) &&
    state.components[d.owner.id].owner !== 'theme';
  if (!inDesign && !['page', 'shell', 'template', 'archive'].includes(d.owner.kind)) return null;
  const owner = d.owner as OwnerRef;
  const tree = treeFor(state, owner);
  const node = tree && Object.hasOwn(tree.nodes, d.nodeId) ? tree.nodes[d.nodeId] : undefined;
  if (!node || !layoutReachable(state, owner)) return null;
  const { prop, itemId, field } = d.at;
  // A link in text is changed in the text, not its formatting buttons: the words themselves take focus.
  const def =
    node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const schema = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  const inText =
    (d.code === 'LINK_TO_DRAFT' || d.code === 'LINK_SECTION_HIDDEN') &&
    itemId === undefined &&
    field === undefined &&
    ((node.kind === 'text' && !!node.rich) || schema?.type === 'richtext');
  const control = d.code === 'ALT_MISSING' ? ('alt' as const) : inText ? ('text' as const) : undefined;
  return {
    kind: 'prop',
    owner,
    nodeId: d.nodeId,
    prop,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(field !== undefined ? { field } : {}),
    ...(control ? { control } : {})
  };
}

/**
 * The element a diagnostic is about, when it can be selected where it is: on a page, in the shared header or footer,
 * in a collection's layout, or in a reusable component's design.
 */
export function diagnosticTarget(state: ProjectState, d: Diagnostic): ElementRef | null {
  if (!d.nodeId || !d.owner || !['page', 'shell', 'template', 'archive', 'component'].includes(d.owner.kind)) return null;
  const owner = d.owner as OwnerRef;
  // A theme's own design is not edited where it is (Component Studio edits a copy of it); an index layout only while
  // the collection's index is shown.
  if (owner.kind === 'component' && (!Object.hasOwn(state.components, owner.id) || state.components[owner.id].owner === 'theme'))
    return null;
  if (owner.kind === 'archive' && !layoutReachable(state, owner)) return null;
  const tree = treeFor(state, owner);
  if (!tree || !Object.hasOwn(tree.nodes, d.nodeId)) return null;
  return { owner, instancePath: [], nodeId: d.nodeId };
}

/** The other element a finding is settled at (Diagnostic.related): what hides the section a link goes to, when it can be selected. */
export function relatedTarget(state: ProjectState, d: Diagnostic): ElementRef | null {
  return d.related ? diagnosticTarget(state, { ...d, ...d.related }) : null;
}

/** Whether a collection's index layout can be opened (only while the index is shown); any other place, true. */
export function layoutReachable(state: ProjectState, owner: OwnerRef): boolean {
  if (owner.kind !== 'archive') return true;
  const settings = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id].settings : undefined;
  return !!settings?.archiveTemplate && hasArchivePages(settings);
}

type StyleDestination = Extract<EditorDestination, { kind: 'style' }>;

/** A Text color or Background set in `styles` at a size (all sizes first), at rest: the one a contrast finding leads to. */
function colourSet(styles: ResponsiveStyles | undefined): Pick<StyleDestination, 'prop' | 'scope'> | null {
  const keys = Object.keys(styles ?? {}).sort((a, b) => Number(b === 'base') - Number(a === 'base'));
  for (const prop of ['color', 'background'] as const)
    for (const key of keys) {
      const at = parseStyleScopeKey(key);
      if (!at || at.state || !(RESPONSIVE_SCOPES as readonly string[]).includes(at.scope)) continue;
      const scope = at.scope as ResponsiveScope;
      if (styles?.[key as keyof ResponsiveStyles]?.[prop] !== undefined) return { prop, ...(scope !== 'base' ? { scope } : {}) };
    }
  return null;
}

/**
 * Where text too faint to read is fixed when no site style property of its placement chose its colour: the Style of
 * the placement's part that shows it, else of the placement itself, at the Text color or Background it sets; for a
 * basic element, its own, else that of the nearest element around it that sets one. With none set anywhere, the
 * element's Style. Null once the element is gone.
 */
export function styleDestination(state: ProjectState, owner: OwnerRef, nodeId: string, site?: string): StyleDestination | null {
  const tree = treeFor(state, owner);
  const node = tree && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  if (!tree || !node) return null;
  if (node.kind === 'instance') {
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    // The design's node the text is in, as the finding's site names it: [placement, design node, ...].
    let shown: unknown;
    try {
      shown = site ? (JSON.parse(site) as unknown[])[1] : undefined;
    } catch {
      shown = undefined;
    }
    // The part declared at that node; failing one, a code component's part as its markup names it, with the
    // component's prefix ("hero__lead" for "lead").
    const parts = def ? Object.keys(def.parts ?? {}).filter((p) => p !== 'root') : [];
    const part =
      def && typeof shown === 'string'
        ? (parts.find((p) => def.parts[p].nodeId === shown) ??
          (def.kind === 'code' ? parts.find((p) => shown.endsWith(`__${def.parts[p].nodeId}`)) : undefined))
        : undefined;
    for (const partId of [part, 'root']) {
      const set = partId ? colourSet(node.overrides?.[partId]) : null;
      if (set) return { kind: 'style', owner, nodeId, ...(partId !== 'root' ? { partId } : {}), ...set };
    }
    return { kind: 'style', owner, nodeId };
  }
  for (let at: string | null = nodeId, hops = 0; at && hops < 64; hops++) {
    const n: GraphNode | undefined = Object.hasOwn(tree.nodes, at) ? tree.nodes[at] : undefined;
    if (!n) break;
    // A placement around it paints it with its own colours.
    const set = n.kind === 'instance' ? (at !== nodeId ? colourSet(n.overrides?.root) : null) : colourSet(n.styles);
    if (set) return { kind: 'style', owner, nodeId: at, ...set };
    at = findParent(tree, at)?.parentId ?? null;
  }
  return { kind: 'style', owner, nodeId };
}

const ACCESSIBILITY_CODES = new Set([
  'HTML_ID_DUPLICATE',
  'EMPTY_HEADING',
  'LINK_NAME_MISSING',
  'BUTTON_NAME_MISSING',
  'VIDEO_TITLE_MISSING',
  'VIDEO_AUTOPLAY_UNSAFE',
  'LINK_NOOPENER_MISSING',
  'VIDEO_URL_UNSUPPORTED',
  'EMBED_TITLE_MISSING',
  'EMBED_URL_UNSUPPORTED',
  'MAP_PLACE_UNSUPPORTED'
]);

/** Whether a field holds formatted text, whose editor shows its formatting buttons before the words. */
function isFormattedText(state: ProjectState, owner: OwnerRef, at: Extract<SamplePlace, { kind: 'prop' }>): boolean {
  const tree = treeFor(state, owner);
  const node = tree && Object.hasOwn(tree.nodes, at.nodeId) ? tree.nodes[at.nodeId] : undefined;
  if (node?.kind === 'text') return !!node.rich;
  const def =
    node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const schema = def && Object.hasOwn(def.properties, at.prop) ? def.properties[at.prop] : undefined;
  const inner = at.field !== undefined && (schema?.type === 'list' || schema?.type === 'object') ? schema.fields[at.field] : schema;
  return inner?.type === 'richtext';
}

/** Where a field of a starter's entry is replaced (SampleNaming.fields). An entry that went since leads nowhere. */
export function sampleFieldDestination(
  state: ProjectState,
  entry: Pick<Extract<SamplePlace, { kind: 'entry' }>, 'collectionId' | 'entryId'>,
  at: EntryFieldPlace
): EditorDestination | null {
  return findEntry(state, entry.entryId) ? { kind: 'entry', collectionId: entry.collectionId, entryId: entry.entryId, ...at } : null;
}

/** Where a sample finding (pipeline/sample-content.ts) is fixed. */
function sampleDestination(state: ProjectState, d: Diagnostic, at: SamplePlace): EditorDestination | null {
  if (at.kind === 'site') return { kind: 'site', field: at.field };
  if (at.kind === 'pageSeo') return { kind: 'pageSeo', pageId: at.pageId, field: at.field };
  // An entry of the starter's: the entry itself, at the first field still holding the starter's, or its title.
  if (at.kind === 'entry') return sampleFieldDestination(state, at, d.sample?.fields?.[0]?.at ?? { field: 'title' });
  const owner = d.owner && ['page', 'shell', 'template', 'archive'].includes(d.owner.kind) ? (d.owner as OwnerRef) : null;
  if (!owner) return null;
  // In an entry layout, on an entry whose page shows it.
  if (at.kind === 'element') return { kind: 'element', owner, nodeId: at.nodeId, ...(d.entryId ? { entryId: d.entryId } : {}) };
  return {
    kind: 'prop',
    owner,
    nodeId: at.nodeId,
    prop: at.prop,
    ...(at.itemId !== undefined ? { itemId: at.itemId } : {}),
    ...(at.field !== undefined ? { field: at.field } : {}),
    // Formatted text is replaced in its words, not its formatting buttons.
    ...(isFormattedText(state, owner, at) ? { control: 'text' as const } : {})
  };
}

/** Where a form destination lands, found in the project as it is now (see formDestinationField). */
export interface FormLanding {
  /** The Content property to focus. */
  prop: string;
  label: string;
  /** A list row to open, and its field to focus. */
  itemId?: string;
  field?: string;
}

/**
 * The Content field a form destination opens, found in the project as it is now: the setting the form's service needs
 * (or the service itself, when none is chosen), its Turnstile site key, its Netlify form name, or the field row with the problem (its name,
 * or its choices), opened. Null when the form, or that setting, is no longer there.
 */
export function formDestinationField(state: ProjectState, dest: FormDestination): FormLanding | null {
  const tree = treeFor(state, dest.owner);
  const node = tree && Object.hasOwn(tree.nodes, dest.nodeId) ? tree.nodes[dest.nodeId] : undefined;
  const def =
    node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (!node || node.kind !== 'instance' || !def || !isContactForm(def)) return null;
  if (dest.setting === 'connection') {
    const prop = formServiceSetup(def, node.props, state.site)?.prop ?? 'provider';
    const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
    return schema ? { prop, label: schema.label } : null;
  }
  // Its choice of service, for one whose service can't work where the site is published (website-forms.ts).
  if (dest.setting === 'service') {
    const schema = Object.hasOwn(def.properties, 'provider') ? def.properties.provider : undefined;
    return schema ? { prop: 'provider', label: schema.label } : null;
  }
  const prop = dest.setting === 'formName' ? 'formName' : dest.setting === 'turnstile' ? TURNSTILE_PROP : 'fields';
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (!schema) return null;
  if (prop !== 'fields') return { prop, label: schema.label };
  // The row to open: the finding's own while it is still there, else the first with that problem (the second of two
  // fields sent under one name, the one to rename; or a question with no choices). With none, the list itself.
  const items = Array.isArray(node.props.fields) ? (node.props.fields as ListItem[]) : undefined;
  const sent = formFieldsAsSent(def, withChoiceSources(state, def, node, 'fields', node.props.fields));
  const at = dest.setting === 'fieldKeys' ? formKeyClashes(sent)[0]?.indexes[1] : formUnchoosable(sent)[0];
  const itemId = dest.itemId && items?.some((it) => it?.id === dest.itemId) ? dest.itemId : at === undefined ? undefined : items?.[at]?.id;
  return itemId
    ? { prop, label: schema.label, itemId, field: dest.setting === 'fieldKeys' ? 'name' : 'options' }
    : { prop, label: schema.label };
}

/** What a destination's button says. */
export function destinationLabel(dest: EditorDestination): string {
  switch (dest.kind) {
    case 'form':
      return 'Go to form';
    case 'site':
      return {
        notFound: 'Go to Not-found page',
        name: 'Go to Site name',
        description: 'Go to Default search description',
        baseUrl: 'Go to Public URL',
        favicon: 'Go to site icon',
        socialImage: 'Go to sharing image',
        identity: 'Go to Published by',
        language: 'Go to Languages',
        privacyConsent: 'Go to Privacy & cookies',
        publisherUrl: 'Go to publisher’s web address',
        logo: 'Go to publisher image',
        sameAs: 'Go to profiles',
        llmsTxt: 'Go to AI agents',
        webmcp: 'Go to WebMCP',
        crawlerPolicy: 'Go to Crawlers',
        noindex: 'Go to Site visibility',
        visibility: 'Go to Site visibility',
        redirects: 'Go to Redirects',
        search: 'Go to Site search',
        headCode: 'Go to Head code',
        verification: 'Go to Search engine verification'
      }[dest.field];
    case 'author':
      return 'Go to Authors';
    case 'siteSection':
      return dest.section === 'site-deployment'
        ? 'Go to Deployment'
        : dest.section === 'site-shopify'
          ? 'Go to Shopify store'
          : 'Go to API endpoints';
    case 'pageSeo':
      return dest.field === 'translationReview'
        ? 'Go to Translation review'
        : dest.field === 'structuredData'
          ? 'Go to Structured data'
          : dest.field === 'pageTitle'
            ? 'Go to page title'
            : dest.field === 'canonical'
              ? 'Go to canonical URL'
              : 'Go to Search & sharing';
    case 'entry':
      return dest.field === 'body' && dest.picture
        ? 'Go to picture'
        : dest.field === 'canonical'
          ? 'Go to canonical URL'
          : dest.field === 'structuredType'
            ? 'Go to Search & sharing'
            : 'Open post';
    case 'collection':
      return 'Go to collection';
    case 'colors':
      return dest.element ? 'Go to Elements' : 'Go to Colors';
    case 'element':
      return 'Show on page';
    case 'prop':
      return 'Go to field';
    case 'style':
      return dest.prop === 'background' ? 'Go to Background' : dest.prop === 'color' ? 'Go to Text color' : 'Go to Style';
  }
}

/**
 * Whether what an export note describes still holds in the project as it is now: `open` while it does, `fixed` once it
 * was put right after the export, `gone` when the form it names (or the Site search, or every shop section) is no longer on the website (removed, or on a page
 * now kept as a draft). Null for a note with nothing to fix. `forms` are the notes for the website's forms visitors
 * cannot send now (websiteFormNotes), and `trees` what the website shows now (websiteTrees of the published state),
 * passed in when several notes are read against one project.
 */
export function noteState(
  state: ProjectState,
  note: ExportNote,
  forms: ExportNote[],
  trees?: ReturnType<typeof websiteTrees>
): 'open' | 'fixed' | 'gone' | null {
  const dest = note.destination;
  if (!dest) return null;
  if (dest.kind === 'site') {
    // The project's own server hook is what leaves the not-found page's addresses relative: only a new build can say.
    if (dest.field === 'notFound') return 'open';
    if (dest.field === 'redirects') {
      const live = publishedState(state);
      // A rule its host leaves out (too long for Cloudflare Pages, or one Apache can't have), else an old address nothing answers at.
      if (dest.from === undefined) return hostRuleMessages(live).includes(note.message) ? 'open' : 'fixed';
      const at = (route: string) => route.toLowerCase() === dest.from!.toLowerCase();
      const answered =
        Object.values(live.pages).some((p) => at(p.route)) ||
        liveRedirects(live).some((r) => at(r.from)) ||
        !!collectionRouteOwner(live, dest.from);
      return answered ? 'fixed' : 'open';
    }
    // Gone once the website shows no Site search; fixed by an address that works, or by the site's own index.
    if (dest.field === 'search') return !showsSiteSearch(state) ? 'gone' : searchService(state.site)?.endpoint === null ? 'open' : 'fixed';
    return dest.field !== 'baseUrl' ? null : publicUrl(state.site) ? 'fixed' : 'open';
  }
  // The shop with no store (shopUnconnectedNote): gone once the website shows no shop section, store or not, else fixed by
  // a store it can read.
  if (dest.kind === 'siteSection' && dest.section === 'site-shopify') {
    const unconnected = { ...state, site: { ...state.site, shopify: undefined } };
    if (!websiteShopProblems(unconnected, trees).length) return 'gone';
    return isShopifyConnection(state.site.shopify) ? 'fixed' : 'open';
  }
  // Only an SEO finding leads to a page's settings, a post or an element; an export note never does.
  if (dest.kind !== 'form') return null;
  const { owner, nodeId } = dest;
  // Off the website first: a form on a page made a draft since is not one visitors can send, connected or not.
  const shown = (trees ?? websiteTrees(publishedState(state))).find((t) => t.owner.kind === owner.kind && t.owner.id === owner.id);
  if (!shown || !Object.hasOwn(shown.tree?.nodes ?? {}, nodeId)) return 'gone';
  // A shared Netlify form name (formNameNotes): open while this form shares a name, the note's or one it was renamed
  // to. Other forms still sharing the note's name once this one has left them says neither: no button, nothing fixed.
  if (dest.setting === 'formName') {
    const clashes = netlifyFormClashes(publishedState(state));
    if (clashes.some((c) => c.forms.some((f) => f.owner.kind === owner.kind && f.owner.id === owner.id && f.nodeId === nodeId)))
      return 'open';
    return clashes.some((c) => note.message.includes(`“${c.name}”`)) ? null : 'fixed';
  }
  const unsent = forms.some(
    ({ destination: f }) =>
      f?.kind === 'form' && f.setting === 'connection' && f.owner.kind === owner.kind && f.owner.id === owner.id && f.nodeId === nodeId
  );
  // A form whose service can't work where the site is published (hostFormNotes): open while it still sends to Netlify
  // Forms, the one service that works on Netlify alone, or while the service chosen instead isn't connected yet.
  if (dest.setting === 'service') {
    const node = shown.tree.nodes[nodeId];
    const def =
      node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    return unsent || (def && serviceOf({ def, props: node.kind === 'instance' ? node.props : {} }) === 'netlify') ? 'open' : 'fixed';
  }
  // Its connection and its Turnstile site key are each their own note's.
  return forms.some(
    ({ destination: f }) =>
      f?.kind === 'form' && f.setting === dest.setting && f.owner.kind === owner.kind && f.owner.id === owner.id && f.nodeId === nodeId
  )
    ? 'open'
    : 'fixed';
}
