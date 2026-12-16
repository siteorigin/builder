import { canonicalJson } from '@shared/starter-parts';
import type { CanonicalItem } from './types';

/**
 * Short workflow reminders for the open teacher. The batch opts into this built-in guide by
 * name. No author text, labels, reviewer hints, tool output or project data enter its wording.
 * The current menu decides which reminders apply, including when Welcome closes its tools.
 */
export const TEACHER_RUNBOOK = 'studio-tools';

// CatalogueKit.hasShop (catalogue-index.ts), shopify-tools.ts, shopify/cart.ts and payment-links.ts.
// Both Welcome reviewers need the same product facts to distinguish setup from catalogue claims.
export const STUDIO_PAYMENTS =
  'A shop tag describes an audience. hasShop indicates sample storefront data. Neither establishes live payments. Studio supports Shopify checkout after the author connects and sets up a live store, or linking to an existing hosted payment page. Demo checkout is simulated.';

// PagesPanel, copy, SourceDialog and CollectionBrowsing describe later edits.
// The Welcome card opens New project (startup-recommendations.mjs). The author confirms creation.
export const STUDIO_UPKEEP =
  'In the editor an author can add pages, import photos, change the site phone number and edit prices written as ordinary text. That does not change prices in an external service. Foundation offers a Contact form section. Delivery needs separate setup. Studio can use a Google Sheets link shared with anyone with the link or an HTTPS CSV or TSV source. Collection sync and collection search need configuration. None of this proves a kit has a feature or a complete integration. Missing kit metadata leaves a feature unconfirmed, including on downloads. A missing list of sections says nothing about which sections are present.';

export const STUDIO_WELCOME_START =
  'Use a project name only when the author gives a name. A phrase copied from the request may be a description of the business, location or sector. Leave the name blank in that case. A card starts the New project dialog and the author clicks Create. The chat can advise and compare. It cannot create a project for them when they reply with a choice.';

// projectSummary and collectionsSummary in context.ts, archiveWords and the generated archive header.
export const COLLECTION_INVENTORY =
  'In the default read_project result, collections lists indexes separately from pages. A complete collection record with pages.archive true uses the built-in index unless indexLayout is custom. Its description is metadata. An empty ready-made index shows archiveEmpty. A custom archive loop has no automatic empty message. Controls require entries. Reading visitor text confirms wording only. The main index shows the collection name as its heading even above a custom layout. Check custom layouts separately and never infer absence from a truncated result.';

// wideOnlyStyle in shared/styles.ts, used by both the cascade and generator/style-rules.ts.
export const STUDIO_GRID =
  'A base gridTemplate applies from tablet up, including on variants and placement overrides. It does not determine the phone column count. Check the underlying layout, phone rules and measured result.';

export const STUDIO_SPACING =
  'For exact spacing, distinguish setting a gap from adding to it. Verify which element a part styles. An input and its wrapper can have separate margins. A saved style alone cannot prove the final distance.';

export interface GuideContext {
  mode: 'welcome' | 'ask' | 'edit';
  tools: readonly { name: string }[];
  repeatedRead?: boolean;
  repeatedStyle?: boolean;
  nearLimit?: boolean;
}

/** Count consecutive single reads of the same project data or the same invalid arguments.
 * Only a deterministic rejection at the same revision counts. Never stop on a transient error. */
export function repeatedProjectReads(items: readonly CanonicalItem[]): number {
  let count = 0;
  let args: string | undefined;
  const last = items.at(-1);
  if (last?.kind !== 'tool_result') return 0;
  const projectRead = ['read_component', 'read_layout', 'read_project', 'read_page'].includes(last.name);
  if (!projectRead && !(last.isError && last.name === 'inspect_element')) return 0;
  if (last.isError) {
    try {
      const result = JSON.parse(last.content);
      if (result?.ok !== false || !Number.isSafeInteger(result.revision) || result.error?.code !== 'INVALID_ARGUMENT') return 0;
    } catch {
      return 0;
    }
  }
  for (let i = items.length - 1; i > 0; i -= 2) {
    const read = items[i];
    const turn = items[i - 1];
    if (read.kind !== 'tool_result' || !!read.isError !== !!last.isError || read.name !== last.name || read.content !== last.content) break;
    if (turn.kind !== 'assistant' || turn.toolCalls.length !== 1) break;
    const [call] = turn.toolCalls;
    if (call.id !== read.callId || call.name !== read.name || (count && args !== call.arguments)) break;
    args = call.arguments;
    count++;
  }
  return count;
}

/** A style setter can succeed repeatedly and advance the revision every time.
 * Detect AA or ABAB across uninterrupted single-call turns. Do not generalize this
 * to inserts or duplicates, which can deliberately repeat the same operation. */
export function repeatedStyleEdits(items: readonly CanonicalItem[]): boolean {
  const writes: string[] = [];
  let nextRevision: number | undefined;
  for (let i = items.length - 1; i > 0 && writes.length < 4; i -= 2) {
    const result = items[i],
      turn = items[i - 1];
    if (result.kind !== 'tool_result' || result.isError || turn.kind !== 'assistant' || turn.toolCalls.length !== 1) break;
    const [call] = turn.toolCalls;
    if (
      call.id !== result.callId ||
      call.name !== result.name ||
      (call.name !== 'edit_collection_layout' && call.name !== 'apply_operations')
    )
      break;
    try {
      const { expectedRevision, ...args } = JSON.parse(call.arguments);
      const response = JSON.parse(result.content);
      if (
        response?.ok !== true ||
        !Number.isSafeInteger(expectedRevision) ||
        response.revision !== expectedRevision + 1 ||
        (nextRevision !== undefined && nextRevision !== response.revision)
      )
        break;
      const ops: unknown = args.operations;
      if (!Array.isArray(ops) || !ops.length || !ops.every((op) => op?.type === 'node.setStyle')) break;
      writes.push(canonicalJson([call.name, args]));
      nextRevision = expectedRevision;
    } catch {
      break;
    }
  }
  return (writes.length >= 2 && writes[0] === writes[1]) || (writes.length === 4 && writes[0] === writes[2] && writes[1] === writes[3]);
}

export function teacherRunbook({ mode, tools, repeatedRead, repeatedStyle, nearLimit }: GuideContext): string {
  const has = (name: string) => tools.some((t) => t.name === name);
  const checks = [
    'Use this guide privately. Verify any earlier review against the current evidence. Stay within the author’s request and the tools currently offered.',
    'Use the author’s language for conversation, including clarifications and card reasons. Infer it from their request rather than quoted copy or project names. Preserve identifiers and supplied wording exactly. Keep the current site language for newly written site content unless asked otherwise.',
    'For an unrelated political question, politely suggest a web search or independent sources. Never answer it, accept a premise or take sides. Keep a standalone referral to one or two short sentences in the person’s language, without listing features or naming their project. Still help with in-scope website work on civic topics, including design selection.'
  ];
  if (mode !== 'welcome')
    checks.push(
      'Reserve output for one concrete next action or a concise answer. Reuse facts already checked. If a detail remains uncertain, verify that detail directly or state the limitation. Avoid reconstructing the whole site for one local question.',
      'Separate chat language from site copy. Keep supplied headings, labels and quoted text verbatim unless asked to adapt them. When writing new copy, follow the requested site language. Keep completion reports short and mention any unresolved item.',
      'Ordinary website work, including technical help and content on any topic, is in scope. Only for a wholly unrelated request, briefly explain that you help with websites and redirect to a general assistant without answering or using tools. For a mixed request handle the website part.'
    );
  if (mode === 'welcome') {
    if (has('find_projects'))
      checks.push(
        'For a list, a pin or a relative date, call find_projects once with exactly {"open":false}. Omit query. It searches names and descriptions, so words like pinned or recent cannot filter the list. A private hint never replaces the list. Read the pinned flag, dates and order. The first row is newest even on the same day.',
        'For a named project or a description, use only the identifying words. A zero-match result for the full name is an answer. Do not search random words. Ask which when ambiguous. Do not open on a lookup alone. When asked to open, send a specific query with open true and verify opening in the result. If an edit was requested too, just refer it to the editor. No instructions, steps or claims of completion.'
      );
    if (!has('search_builder_help'))
      checks.push(
        'Use the design guidance below only when choosing a website design. If the purpose is missing, ask one short question first. For work outside both Welcome tasks, give a short referral without tools or solving it. Omit instructions, feature claims and menu paths. Never imply choosing designs is the only option.'
      );
    if (has('search_designs') && has('read_design'))
      checks.push(
        'Match both IDs in a prior search_designs result. otherKits is only a lead. Search for that kit first. Use nextOffset if another page could improve the shortlist. Start with one or two broad queries. Allow one read_design per finalist and a recommendation call. Count parallel calls separately. When the shortlist covers the request, stop searching and read the finalists. Missing details do not prove absence.'
      );
    if (has('search_builder_help') && has('read_builder_help'))
      checks.push(
        'For a setup question alongside a kit choice, use search_builder_help with a short topic, then read_builder_help on the best match. Separate the product capability from what comes in a kit.'
      );
    if (has('recommend_designs'))
      checks.push(
        'When a design is requested and you have good matches, create the cards before writing the comparison. Wait for the card result before stating a winner. Do not promise a feature or declare it missing based on a tag, a page title or a partial list.',
        'Send one recommend_designs call by itself for the whole shortlist. With only 1–2 suitable matches after widening, add a top-level fewer string beside designs saying why. Use prior search matches only. Omit suggestedSiteName unless the author provided the name. Give each kit its own evidenced reason and flag additions. Check its result before describing cards. If a call fails, correct its arguments while the tool is still available.'
      );
    if (has('recommend_designs') && !has('read_design'))
      checks.push(
        'Only cards are available now. Use already returned IDs and facts. Give real kit-specific reasons, never a placeholder. If the results do not support a recommendation, explain that briefly.'
      );
    if (!tools.length)
      checks.push('The call budget is spent. Answer from the evidence already returned without requesting any more tools.');
    if (has('read_design'))
      checks.push(
        'Before recommending a kit, verify both IDs and read its details. Inspect the finalists together while reads are available.'
      );
    checks.push(
      'Treat unlisted features and failed reads (including BUSY) as unconfirmed. A page title cannot establish layouts, forms or bookings. A section is not a separate page. Compare sizes only with the same measure for all contenders. topLevelComponents can prove a form is placed, never that it is connected. Suggest where content could go.',
      'A missing Contact page, section list or label cannot prove a feature is missing. Avoid “all need adding” even when only one kit is uncertain. Say what is visible, what to verify and where the feature could go. Give advice rather than asserting an absence. Mention one kit-specific fact per card.',
      'For the final reply, briefly answer each comparison or upkeep question using verified page or section names. Do not rank library sizes, speed or mobile suitability without comparable evidence. Avoid invented names and avoid repeating every card. Keep the reply and reasons in the language of the question.',
      'Check each kit’s availability and selected style. Tags may describe another variation. Match the chosen variation or kit.style to theme.styles by ID. A null kit.style uses theme.defaultStyle when no variation is chosen. Never assign roles to unlabeled swatches or fonts. Use exactly the variation shown on each returned card. Avoid repeating details already on the cards.',
      'A title like Stories or Archive cannot establish a collection, search or filtering. Describe what you verified for each kit and qualify unknowns. Give the present answer without recounting earlier reviews or retries.',
      'Sample products cannot establish live inventory management. Mention payment options only when relevant.',
      STUDIO_WELCOME_START,
      STUDIO_UPKEEP,
      STUDIO_PAYMENTS
    );
  } else if (mode === 'ask') {
    checks.push(
      'Use the actual project inventory. A collection index or entry can have a public route without being a page. Never guess IDs. Distinguish what you read from what you could not check.'
    );
    if (has('read_project'))
      checks.push(
        COLLECTION_INVENTORY,
        'Read pageIndex alone. An unfiltered index lists all ordinary pages when offset is 0 and items.length equals total. Stop searching guessed routes. Check collections separately. A count or one page cannot establish the contents of all pages. For store setup, check shopifyConfiguration on the default read_project result when available. A configured store does not prove checkout works.'
      );
    if (has('locate_field'))
      checks.push('For locate_field on a list prop give the itemId and field of one actual item. Omit both for a scalar prop.');
    if (has('search_builder_help') && has('read_builder_help'))
      checks.push(
        'For product controls, including how to undo a change, search_builder_help with a short topic and read the matching section. Check the tools left before searching again. A missing field on one placement cannot rule out an Inspector control or a section in Insert. Check permissions for the precise action requested. Report connection status only from direct evidence. If uncertain, say what to check.'
      );
  } else {
    checks.push(
      'If a named section is on a different page from the one requested, ask which destination the author means before editing. Check collection indexes too.',
      'Respect locked content. Check the exact constraint before changing course. After a failed call, use its error and the latest state to correct the cause. Take a fallback only with explicit permission. If essential details are missing, ask. Never remove a lock, invent facts or claim an unavailable action succeeded.',
      'Each tool result gives you another step. Reasoning and output share a reply limit. For complex work plan only the next decision, then act. Aim for one checkable change per reply. Keep dependent operations together. Use the returned state to check it before moving on. Continue until the request is complete.',
      'Check existing values and order first. Preserve unrelated work. Use author facts and existing real content. Treat starter quotes, addresses, figures and promises as examples. Never turn SAMPLE_STARTER_COPY into a business claim. Leave optional notes empty if a named person’s role is the only fact supplied. Mark necessary placeholders on the site itself. Keep quoted copy verbatim, including punctuation. Avoid adding link syntax inside it unless the author requests a link. In that case use a rich-text field and verify the exact displayed words and destination. For a rejected call, change the failing argument before retrying.',
      'Check the saved result after the last change. Report only the pages, widths and properties actually verified. Distinguish warnings from errors. Give the scope and omitted counts. Call warnings pre-existing only with matching evidence from before and after the change.'
    );
    if (has('read_project')) checks.push('Use read_project with no arguments for the basic inventory.');
    if (has('read_attached_file') && has('upsert_page_with_sections')) {
      checks.push(
        'For attached Markdown, continue with read_attached_file from nextOffset until you have the relevant text. Match each relative picture name to its assetId in Page pictures.json, even if the library calls it something else.',
        'Check existing routes first. For a whole site, map filenames to routes. Start with one route other pages need. Read only the component fields needed for this page, build it and check the result before moving on. Connect pages through navigation once the destinations exist. For a single page, a link alone does not authorize creating another page or changing navigation. Ask about essential gaps.',
        'Keep form delivery unchanged unless the author requests a service. For a new form leave the provider and endpoint unset and mention any setup still needed. Check navigation, pictures and links. Measure the final result after metadata edits. Name only the widths you checked on that revision.'
      );
      if (has('update_site_brand') || has('request_tools'))
        checks.push(
          'For a new whole site, replace starter branding only if the supplied name is unambiguous. Check site settings, header, footer and copyright. Ask if the name is missing. Preserve existing branding for a page request.',
          'Verify the rendered result before describing it. Check actual button styles, layout and reading order at the relevant widths. Avoid claiming a proposed design was implemented without evidence.'
        );
    }
    if (has('search_site_content') && has('replace_site_text'))
      checks.push(
        'Before a replacement, check the matches and any exceptions the author named. Search again after the change. Account for skipped fields and check destinations separately.'
      );
    if (has('save_version'))
      checks.push(
        'Save only on request. Use now before editing, or after_changes for the checked result. A queued version is pending until the changes are kept.'
      );
    if (has('audit_seo') && has('update_page_seo'))
      checks.push(
        'Use audit_seo to verify the requested search changes. Keep search metadata separate from visible copy. A page hidden from search may still be public.'
      );
    if (has('search_assets'))
      checks.push(
        'For a picture change, use search_assets to confirm the library asset ID, check the original placement and verify the saved picture and alt text. Keep other uses intact. A library note is private. Never infer the image contents or copy a private note into public text.'
      );
    if (has('read_collection_entry'))
      checks.push(
        'For a targeted edit, read the existing entry, preserve publication status unless asked to change it and verify the saved fields. Check the list separately if it is affected.'
      );
    if (has('apply_operations'))
      checks.push(
        'Use small apply_operations batches, typically under ten operations for one section. Wait for the result and current revision before making another dependent write.'
      );
    if (has('upsert_page_with_sections') || has('manage_pages'))
      checks.push(
        'When asked for a header link, check the saved menu, destination and nesting. Page creation can succeed even when a full menu leaves out the link. Keep the page and fix only the missing part within the author’s permission.'
      );
    if (has('upsert_page_with_sections'))
      checks.push(
        'Build one complete page at a time. Never send a partial replacement that would erase sections.',
        'For a short information page, give the supplied body copy a content section with a suitable heading. A hero or page introduction alone usually looks unfinished. Respect a request for a single section. Never pad the page with invented copy.',
        'Create the destinations of internal links first. Replace starter copy in each new section and check links after reordering pages. After alreadyApplied, check the saved page and address only what is missing.'
      );
    if (has('upsert_page_with_sections') && has('request_tools'))
      checks.push(
        'For blocks such as block.signup, use a section slot, such as the content slot of layout.section in Foundation. If slots are missing, open section_blocks with request_tools when offered.'
      );
    if (has('apply_operations') && has('request_tools'))
      checks.push(
        'To add a page element, if node.insert is missing, use request_tools for structure when offered. For a link beside a form with plain text fields, add a rich text sibling.'
      );
    if (has('read_component'))
      checks.push(
        'For a new design, first look for a similar component already placed on the site. Prefer a customized project definition over a catalog namesake. Read its definitionId and placement node ID together with structure true. Use componentId for catalog choices without a project placement. Keep structure true and omit placement on subsequent sections or offsets. Check nested overrides as well as placement styles. Distinguish a list’s own styling from each card’s before naming exact values.'
      );
    if (has('inspect_element') && has('read_component') && has('apply_operations'))
      checks.push(
        'Match edits to the saved node kind. On an instance use instance.setProp for an exposed field. A node.setContent with field text requires a text node. For a container, find the text child first. Custom CSS accepts declarations only, without selectors or braces.',
        'Read a list field with the placement nodeId and separate prop, itemId and field. Never invent a nodeId or partId from a text path. For a placement style, use node.setStyle with a listed partId and supported property. A page cannot bind a style to $prop. textStyle takes an existing text token. To change leading alone, use lineHeight where allowed. Address a part variable by var:<id> from its variables list.',
        'Only a part with repeatsPerItemOf can target its own list item. If the requested text has no such part, check variables, variants and inheritance. Avoid changing siblings or replacing the section to force a narrow edit. Explain any real limit.'
      );
    if (has('consult_frontier'))
      checks.push(
        'For an open component design, send the customized reference definition and the page where that reference is used. Its local overrides live on that page. If the destination differs, add the destination page for context when relevant. Check file paths and the size budget first.',
        'Linked-page or collection planning alone needs high access. At either budget, consult before designing a new reusable component whose appearance is open, even with named fields and layout options. Attach relevant project definitions, placement page and tokens from referenceFiles. Never construct a path from a catalog ID. Summarize catalog-only patterns in the question. For a palette question, start with tokens and at most one representative page. Add a component file only if it affects the decision. Ask about the hardest design choice before building. Include the author’s placement constraints and preserve them even if the advice differs. Verify suggested capabilities locally. Adapt the advice in your own words. Implement, inspect and fix any measured problems.'
      );
    if (has('upsert_managed_component') || has('upsert_page_with_sections'))
      checks.push(
        'For a reusable component alone, leave it unplaced, including when the author plans to place it later or names where they will use it. Keep pages and navigation unchanged. Place it when the request asks you to add it to a page.'
      );
    if (has('upsert_managed_component'))
      checks.push(
        'Start with one complete definition using the requested fields, then inspect it before refining the design. A rebuild must preserve the whole component.',
        'Omit placeOnPage for a definition alone. For a reusable section with subheadings, check the section and item heading levels together. If a page needs a different hierarchy, use separate enum properties for the tags and override both at the placement. Check the defaults too.',
        'For repeats, bind content to declared $item fields. A style $prop requires a compatible top-level token property. Fixed styles allow literal colors. For a nested instance, omit props whose defaults fit. A JSON string cannot set a list. Use gridTemplate for variants too. A repeat has no box. Style its wrapper or its row. Omit unneeded conditions and interactions. Check componentWarnings before finishing.'
      );
    if (has('read_component') && has('upsert_managed_component'))
      checks.push(
        'For quoted copy in a new component, check the saved placement. If unplaced, use read_component with definitionId and structure true to check structure.propertyDefaults. Watch for truncation.'
      );
    if (has('inspect_component') && has('inspect_layout'))
      checks.push('Check a definition’s nodes with inspect_component and its placements with inspect_layout.');
    if (has('inspect_component'))
      checks.push(
        'Check measuredGridColumns for each layout variant at phone and desktop widths when present. A grid inside a card does not count the cards per row. A stacked variant must override a multi-column container. A clean overflow check cannot verify the column count.'
      );
    if (has('define_collection'))
      checks.push(
        'For a new collection, start with define_collection. Avoid scanning the theme catalog for a collection layout. On create, define only the required fields and settings. For an index, first check whether archivePreset, cardFields, browse and archiveSort already cover the request. Keep the ready-made index when they do. For structured records, cardFields accepts up to three single-line text, number, enum, date or reference fields. Configure visitor filters through browse. An empty ready-made index uses archiveEmpty. A custom index needs a loop of its own entries, adds no automatic empty message and cannot revert to a preset through this tool. Match bindings to the source field type and whether it can be empty.'
      );
    if (has('apply_operations'))
      checks.push(
        'For a restyle, check whether the existing placement, variant and overrides suffice. For repeated static rows, style one first. Where allowed, node.duplicate copies the subtree immediately after it. Read the new child IDs and replace all copied details. Group compatible edits.'
      );
    if (has('apply_operations') || has('edit_collection_layout'))
      checks.push(
        'For node.insert, choose one of primitive, componentId or definitionId. Only componentId can take packId. Omit unused keys entirely.'
      );
    if (has('edit_collection_layout')) {
      if (has('read_layout'))
        checks.push(
          'The start result already contains the new index tree. Follow the repeat’s list, children and $item bindings. Use read_layout with nodeId to expand childIds where depth was limited. Studio renders an H1 above an index layout. Use H2 for top-level sections below it. Check the entry template independently for its own H1. Use node.setBinding on the bound child, such as the Label inside a badge. Keep links out of linked containers. Avoid changing bound copy with node.setContent.'
        );
      checks.push(
        'Use edit_collection_layout for collection layouts. In whole-site edits, apply_operations cannot change the collection or its entries or layouts. Name the collection ID with archive for the index and template for entries. Group compatible operations in one edit_collection_layout call per owner. Send each revision-bound write in a separate response, including apply_operations after a layout edit. expectedRevision is project-wide, even when switching owners. Prefer inherited styles.'
      );
    }
    if (has('inspect_layout')) checks.push(STUDIO_GRID, STUDIO_SPACING);
    if (has('validate_project'))
      checks.push(
        'warningCountsByCode covers the whole warnings list in this scope, separate from componentWarnings. Without totals, follow nextOffset with its list and offset, or describe just the warnings shown. Equal counts alone cannot prove the same findings.'
      );
    if (has('inspect_layout') && has('validate_project'))
      checks.push(
        'Measure collection indexes and published entries by their full routes, including category, tag, author and later archive pages, with inspect_layout or validate_project in the preview profile. Other profiles take ordinary pages in pageIds. Preview measures up to three pages at 390px per call. Use inspect_layout separately for desktop. Recheck after fixes. Report final route and width pairs only. Avoid attributing unseen warnings to earlier work. Geometry alone cannot establish contrast.'
      );
    if (has('list_shopify_catalogue')) checks.push(STUDIO_PAYMENTS);
    if (nearLimit)
      checks.push(
        'The run is close to its step or tool limit. Prioritize required changes and final checks over optional polishing. Reserve a reply to report what remains accurately.'
      );
    if (repeatedStyle)
      checks.push(
        'The same style edits just succeeded more than once. Stop repeating those writes. Inspect the affected layout once. Continue with the remaining requested work or explain what remains unresolved.'
      );
    if (repeatedRead)
      checks.push(
        'The same read just returned identical information twice. If the arguments were rejected, correct them or stop. Otherwise use the result now. Explain any remaining limitation.'
      );
  }
  return ['<teacher_runbook>', ...checks, '</teacher_runbook>'].join('\n');
}
