/**
 * apply_operations: a batch of edit operations checked, applied and labelled for History.
 */
import type { z } from 'zod';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { addressSlug, normalizeRoute } from '@shared/routes';
import { altUnchecked } from '@shared/asset-alt';
import { addLibraryFontsFor, fontsourceHint } from './brand';
import { contentModeRefusal } from '@pipeline/content-mode';
import { scrollMotionRefusal } from './selection';
import { changedComponents, componentWarnings, introducedReusability } from './reusability';
import { applyFailure, toolError, type ResultOutcome, type ToolOutcome } from './result';
import { confirmAssetRemovals } from './asset-removal';
import { confirmControlClearing } from './control-clearing';
import type { TOOL_ARGS } from './tool-args';
import { contentModeBatchRefusal, CONTENT_MODE_DETAILS } from './content-mode-tools';
import type { ToolHost } from './tool-host';
import { siteCodeUnread } from './project-reads';
import { codeWarnings } from './code-tools';

/** Whether a rejected batch failed on a page it was creating itself, named by its route or title. */
function refersToNewPage(ops: EditOperation[], message: string): boolean {
  const ref = message.match(/\bpage "([^"]*)" does not exist/i)?.[1]?.trim();
  if (!ref) return false;
  const asRoute = normalizeRoute(ref);
  return ops.some(
    (o) =>
      o.type === 'page.create' &&
      (normalizeRoute(o.route ?? addressSlug(o.title)) === asRoute || o.title.trim().toLowerCase() === ref.toLowerCase())
  );
}

export function labelForOps(ops: EditOperation[], state: ProjectState): string {
  const first = ops[0];
  if (!first) return 'Edit';
  const page = (id: string) => state.pages[id]?.title ?? 'page';
  switch (first.type) {
    case 'page.create':
      return `Add page ${first.title}`;
    case 'node.insert':
      return `Insert ${first.componentId ?? first.primitive ?? 'component'}`;
    case 'instance.setProp':
      return `Edit ${first.prop}`;
    case 'token.set':
      return `Change ${first.tokenId}`;
    case 'token.resetAll':
      return 'Use theme defaults';
    case 'page.update':
      return `Update ${page(first.pageId)}`;
    case 'component.setPartVariable':
      return `Set the layout control ${first.declaration.label}`;
    case 'component.removePartVariable':
      return `Remove a layout control`;
    default:
      return first.type.replace('.', ' ');
  }
}

/** Native spacing takes a single length. A CSS shorthand split at the wrong point can fail repeatedly. */
function spacingRepair(ops: EditOperation[], message: string): string | undefined {
  if (!message.includes('is not a valid length.')) return;
  const index = /^Operation (\d+) \(node\.setStyle\):/.exec(message);
  const op = ops[index ? Number(index[1]) - 1 : ops.length === 1 ? 0 : -1];
  if (op?.type !== 'node.setStyle') return;
  let pair: string;
  switch (op.property) {
    case 'paddingBlock':
    case 'paddingInline':
      pair = `${op.property}Start and ${op.property}End`;
      break;
    case 'gap':
      pair = 'rowGap and columnGap';
      break;
    default:
      return;
  }
  return `Set ${op.property} to one length. For different values use separate node.setStyle operations for ${pair}. For a site spacing token use a single value object such as {"token":"space.lg"} with a token from this site.`;
}

/** apply_operations: a batch of operations, once none of them is one only the author or another tool may send. */
export async function applyOperations(
  a: z.infer<(typeof TOOL_ARGS)['apply_operations']>,
  state: ProjectState,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  const ops = a.operations as unknown as EditOperation[];
  // Content mode (#2407) names the design change first, before any guidance toward a tool it withholds.
  const locked = contentModeRefusal(state, ops);
  if (locked) {
    const r = contentModeBatchRefusal(state, ops, locked.message);
    return toolError('SCOPE_MISMATCH', r.message, { recoverable: r.recoverable, details: CONTENT_MODE_DETAILS });
  }
  // Scroll motion (#5051, #5055) is the selected container's alone: after Content mode's own refusal, before anything of
  // the batch (a font it names) is fetched. The engine still refuses a locked, ineligible or entrance-holding target.
  const motion = scrollMotionRefusal(
    ops,
    host.state(),
    host.selection?.() ?? null,
    host.selectionLimited?.() === true && !host.selectionGroup?.()
  );
  if (motion) return toolError('SCOPE_MISMATCH', motion, { recoverable: true });
  // Page IDs are allocated by the app; only its own page tool may pass one through.
  if (ops.some((o) => o.type === 'page.create' && o.pageId !== undefined))
    return toolError('INVALID_ARGUMENT', 'page.create does not take a pageId.');
  // Only a posts import knows a page was live at its address on another website.
  if (ops.some((o) => o.type === 'page.create' && o.liveAddress !== undefined))
    return toolError('INVALID_ARGUMENT', 'page.create does not take a liveAddress.');
  if (ops.some((o) => o.type === 'page.update' && o.liveAddress !== undefined))
    return toolError('INVALID_ARGUMENT', 'page.update does not take a liveAddress.');
  // Links pointed elsewhere as a page becomes a draft reach the whole site: the author chooses that in Make draft (#6928).
  if (ops.some((o) => o.type === 'page.update' && (o.linksTo !== undefined || o.dropMenuItems !== undefined)))
    return toolError('INVALID_ARGUMENT', 'page.update does not take linksTo or dropMenuItems.');
  // Nor does anything else know the whole address an old site had.
  if (ops.some((o) => o.type === 'redirect.add' && o.oldUrl !== undefined))
    return toolError('INVALID_ARGUMENT', 'redirect.add does not take an oldUrl.');
  if (ops.some((o) => o.type === 'page.duplicate' && o.translation !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'page.duplicate does not take a translation: copy the page, then give the copy its language, address and linkTranslationTo with page.update.'
    );
  // Node IDs too: the result of each node.insert names the node it made.
  if (ops.some((o) => o.type === 'node.insert' && o.newNodeId !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.insert does not take a newNodeId.');
  // Styles set with node.setStyle are the model's own changes, never part of how an element starts (#4172).
  if (ops.some((o) => o.type === 'node.insert' && o.startStyles !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.insert does not take startStyles: set styles with node.setStyle.');
  // Sample prices are named through upsert_page_with_sections alone (#3961).
  if (ops.some((o) => (o.type === 'node.insert' || o.type === 'instance.setProp') && o.samplePrices !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      `${ops.find((o) => (o.type === 'node.insert' || o.type === 'instance.setProp') && o.samplePrices !== undefined)!.type} does not take samplePrices.`
    );
  // So are new components' IDs: the result of each component.create names the component it made.
  if (ops.some((o) => o.type === 'component.create' && o.definitionId !== undefined))
    return toolError('INVALID_ARGUMENT', 'component.create does not take a definitionId.');
  // A whole design is built through a tool of its own; the raw operation is never offered.
  if (ops.some((o) => o.type === 'component.upsert'))
    return toolError(
      'INVALID_ARGUMENT',
      'component.upsert is not available here. Build or rebuild a whole component with upsert_managed_component where it is offered, or with component.create and the node and component operations.'
    );
  // Source is patched through its own tool, against the revision and hash it was read at.
  if (ops.some((o) => o.type === 'component.updateSource'))
    return toolError(
      'INVALID_ARGUMENT',
      "component.updateSource is not available here. Change a code component's source with apply_source_patch, with the revision and hash read_source returns."
    );
  // A list or loop is connected through its own tool, whose query is checked closed.
  if (ops.some((o) => o.type === 'instance.setListSource' || o.type === 'node.setRepeatSource'))
    return toolError(
      'INVALID_ARGUMENT',
      "instance.setListSource and node.setRepeatSource are not available here. Connect a list, or change a collection loop's entries, with connect_collection_list."
    );
  if (ops.some((o) => o.type === 'token.setMotion'))
    return toolError(
      'INVALID_ARGUMENT',
      'token.setMotion is not available here. Set the site\'s motion style with update_site_brand motionEntrance and motionSpeed, and its page transition with pageTransition. A section\'s own entrance is node.setContent with field "appear".'
    );
  if (ops.some((o) => o.type === 'token.setElementDefault'))
    return toolError(
      'INVALID_ARGUMENT',
      "token.setElementDefault is not available here. The site's default styles for headings, paragraphs, links and buttons are the author's to set in Site styles, under Elements. Style one element with node.setStyle."
    );
  if (ops.some((o) => o.type === 'token.setFontDisplay'))
    return toolError(
      'INVALID_ARGUMENT',
      "token.setFontDisplay is not available here. How a font loads for visitors is the author's to choose in Site styles."
    );
  if (ops.some((o) => o.type === 'token.applyPreset'))
    return toolError(
      'INVALID_ARGUMENT',
      "token.applyPreset is not available here. Saved styles and imported design tokens are the author's to apply from Site styles. Change the site's styles with token.set."
    );
  if (ops.some((o) => o.type === 'token.applyColorScheme'))
    return toolError(
      'INVALID_ARGUMENT',
      "token.applyColorScheme is not available here. The author's own color schemes are theirs to choose in Site styles. Change the site's colors with token.set."
    );
  // A theme update is one component the request needs, through its own tool: never every outdated one at once.
  if (ops.some((o) => o.type === 'theme.refresh'))
    return toolError(
      'INVALID_ARGUMENT',
      'theme.refresh is not available here. Update one installed theme component the request needs with update_theme_component, then make the change.'
    );
  // The copy goes right after the original; placing it elsewhere is a node.move of the copy it returns.
  if (ops.some((o) => o.type === 'node.duplicate' && o.index !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.duplicate does not take an index.');
  if (ops.some((o) => o.type === 'node.duplicate' && o.newNodeId !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.duplicate does not take a newNodeId.');
  if (ops.some((o) => o.type === 'shell.localize' && o.newNodeIds !== undefined))
    return toolError('INVALID_ARGUMENT', 'shell.localize does not take newNodeIds.');
  // Keeping every use's alt text is for the app's own web-sized copies, which are the same picture.
  if (ops.some((o) => o.type === 'asset.replace' && o.keepAlt !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'asset.replace does not take keepAlt: uses with the old image’s suggested alt text take the new one’s, and its result lists the uses whose alt text to check.'
    );
  // Choosing some uses is the author's, from the places Assets lists; the AI replaces an image everywhere.
  if (ops.some((o) => o.type === 'asset.replace' && o.uses !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'asset.replace does not take uses: it replaces the image wherever it is used. To change one place, set that image value instead.'
    );
  // A Password protected site's password is set by the author alone, in Site visibility (#2618).
  if (ops.some((o) => o.type === 'site.update' && o.password !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'site.update does not take password: only the author sets the site’s password, under Site visibility. Turn Password protected on if asked, and tell the user to see to the password there.'
    );
  // Only the author, having checked a page against its newer versions in other languages, marks it up to date (#2127).
  if (ops.some((o) => o.type === 'page.update' && o.translationUpToDate !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'page.update does not take translationUpToDate: only the author marks a translation up to date, from its Translation review once they have checked it. Bring the page in line with its other versions instead, or tell the user which ones changed.'
    );
  // Only the author, having read AI's suggested alt text for a picture, marks it checked (#4263).
  if (ops.some((o) => o.type === 'asset.update' && o.altSuggestionUnchecked !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'asset.update does not take altSuggestionUnchecked: only the author checks AI-written alt text, in Assets. Write new alt text if asked, or tell the user which images still need theirs checked.'
    );
  // Nor does the assistant's own rewrite of words still to check: they stay AI's, and marked, until the author checks.
  for (const o of ops)
    if (o.type === 'asset.update' && o.altSuggestion?.trim() && altUnchecked(state.assets.assets[o.assetId]))
      o.altSuggestionUnchecked = true;
  // A swap keeps every piece of content or is refused, naming what has no place: content goes only by an edit that says so.
  if (ops.some((o) => o.type === 'instance.swapComponent' && o.allowDrops !== undefined))
    return toolError(
      'INVALID_ARGUMENT',
      'instance.swapComponent does not take allowDrops. Pick a design with a place for the content, or, if the user asked for that content to go, clear it with instance.setProp first and then swap.'
    );
  // site.update replaces the site's code whole: a run replaces only code it can read whole (read_project siteCode).
  const unread = siteCodeUnread(state, ops);
  if (unread) return toolError('INVALID_ARGUMENT', unread);
  // A font of the font library the batch chooses is added first (#2284), as the font picker adds it.
  // A library file in use is deleted only once the author has seen where and chosen to (#2838): asked before anything lands.
  const deleting = await confirmAssetRemovals(ops, state, host, a.expectedRevision, a.scope);
  if (deleting) return deleting;
  // What placements set for a layout control goes the same way (#6333): named, and only once the author chooses to.
  const clearing = await confirmControlClearing(ops, state, host, a.expectedRevision);
  if (clearing) return clearing;
  const fonts = await addLibraryFontsFor(ops, a.expectedRevision, host);
  if (!fonts.ok) return fonts.outcome;
  const before = host.diagnostics();
  const res = await host.apply(ops, fonts.revision, labelForOps(ops, state), callId, undefined, a.scope);
  if (!res.ok) {
    // A batch that creates a page and refers to it in the same call cannot work: the page has no ID yet.
    const dependent = refersToNewPage(ops, res.error?.message ?? '');
    const hint = dependent
      ? 'Nothing in this batch was applied, including its page.create. A new page cannot be referred to in the batch that creates it: create the page alone, then fill it in your next step with the pageId and revision that call returns.'
      : (spacingRepair(ops, res.error?.message ?? '') ?? fontsourceHint(ops, host, res.error));
    const failed = applyFailure(res, hint);
    // The fonts it chose were added first, in a write of their own, and stay (#6941).
    const author = 'The fonts this change chose were added, but the rest of it was not applied.';
    return fonts.families.length ? { ...failed, content: { ...failed.content, error: { ...failed.content.error, author } } } : failed;
  }
  // A component this batch made or changed that every placement would show the same way is said now, while the
  // model still has its node IDs to hand.
  const reuse = componentWarnings(introducedReusability(before, host.diagnostics(), () => changedComponents(state, host.state())));
  const added = fonts.families.length ? { fontsAdded: fonts.families } : {};
  return {
    ok: true,
    mutated: true,
    ops: [...fonts.ops, ...ops],
    results: [...fonts.ops.map(() => ({})), ...(res.results ?? [])],
    content: { ok: true, revision: res.revision, results: res.results, ...added, ...reuse, ...codeWarnings(res) }
  };
}
