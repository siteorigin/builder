/**
 * Deleting, copying and arranging pages and keeping old addresses working, each in one call, for a small model's
 * whole-site run (#1909, #1950), which has no raw operations: a page deleted with where its links go, a page copied,
 * the pages put in a new order, another page made Home, and a redirect added, pointed elsewhere or removed. Each call
 * compiles to one validated `page.*` or `redirect.*` operation, so it goes through the same scope check, validation
 * and undo group as any other edit, and the engine's own refusals (a page others link to with nowhere named for the
 * links, the only page, a draft made Home, a redirect loop) come back as they are. Every schema is closed and plain.
 */
import { z } from 'zod';
import type { EditOperation, ToolError } from '@shared/ops';
import { parentFirstOrder } from '@shared/page-tree';
import { documentAddress, redirectDocument, redirectRecords } from '@shared/redirects';
import { pageIdFor } from './context';
import { fieldError, type FieldIssue } from './macros';
import { applySelected } from './selection';
import type { ToolHost, ToolOutcome } from './tools';

const PATH_MAX = 2000;
/** More pages than any site the editor keeps: a list longer than this is no order of its pages. */
const PAGES_MAX = 1000;
const page = (what: string) => z.string().min(1).max(600).describe(what);

export const DELETE_PAGE_ARGS = z
  .object({
    pageId: page('The page to delete: its ID or route, from read_project.'),
    replacementPageId: page(
      'Another page (ID or route) that links to the deleted one, and old addresses redirecting to it, go to instead. Needed while there are any. For Home: the page that moves to "/".'
    ).optional(),
    newHome: z
      .boolean()
      .optional()
      .describe('Home only, in place of replacementPageId: true leaves a new, empty Home at "/" in its place.'),
    keepAddress: z
      .boolean()
      .optional()
      .describe('true redirects its own address to replacementPageId. Only where the website was exported with it there; not for Home.'),
    retireOldAddresses: z
      .boolean()
      .optional()
      .describe('true stops the old addresses redirecting to it, instead of sending them to replacementPageId.')
  })
  .strict();
export type DeletePageArgs = z.infer<typeof DELETE_PAGE_ARGS>;

export const DELETE_PAGE_DESCRIPTION =
  'Delete a page of the site. Links to it, and old addresses redirecting to it, are pointed to replacementPageId, which is needed while there are any (the error names them; retireOldAddresses: true stops the old addresses instead); its own menu items and page list cards go with it. Home is deleted only with newHome: true (a new, empty Home takes its place) or a replacementPageId, which moves to "/". The address of any page but Home then shows the not-found page: keepAddress: true sends visitors on to replacementPageId where the website was exported with it, and manage_redirects adds any other redirect. Undo brings it back.';
export const DELETE_PAGE_BRIEF =
  'Delete a page (ID or route). replacementPageId: where links and old addresses go, needed while it has any (retireOldAddresses stops the old addresses). Home: newHome true, or a replacement that moves to "/". Its address is redirected only with keepAddress.';

export const MANAGE_REDIRECTS_ARGS = z
  .object({
    action: z
      .enum(['add', 'update', 'remove'])
      .describe('add keeps an old address working, update sends one somewhere else, remove stops one.'),
    from: z
      .string()
      .min(1)
      .max(PATH_MAX)
      .describe(
        'The old address exactly as visitors have it, accents, spaces and capitals included: a page\'s ("/été-au-port/") or an old file\'s ("/about.html").'
      ),
    pageId: page('add or update: the page it sends visitors to (ID or route); it follows the page when it moves.').optional(),
    entryId: z.string().min(1).max(40).optional().describe('add or update: or a collection entry (en_…) it sends visitors to.'),
    assetId: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe(
        'add or update: or a document in Assets it sends visitors to, such as a PDF; it follows the document when its file is replaced, and is always temporary (302).'
      ),
    to: z
      .string()
      .min(1)
      .max(PATH_MAX)
      .optional()
      .describe(
        'add or update: or another address of the site ("/services/", "/" for Home), with any query or section ("/pricing/?term=annual", "/docs/#sign-in").'
      ),
    temporary: z
      .boolean()
      .optional()
      .describe(
        'add or update: true for a temporary redirect (302), false for a permanent one (301). Omitted, add is permanent and update keeps what it was. One to a document is always temporary.'
      )
  })
  .strict();
export type ManageRedirectsArgs = z.infer<typeof MANAGE_REDIRECTS_ARGS>;

export const MANAGE_REDIRECTS_DESCRIPTION =
  'Keep an old address of the site working, sending visitors and search engines on with a permanent redirect, or a temporary one (add), send one somewhere else (update), or stop keeping one (remove, with only from). add and update name exactly one of pageId, entryId, assetId (a document in Assets) or to. Moving a page already keeps its old address working; deleting one does not.';
export const MANAGE_REDIRECTS_BRIEF =
  'Redirect an old address: add or update with exactly one of pageId, entryId, assetId or to, and temporary for a 302; remove with only from.';

export const MANAGE_PAGES_ARGS = z
  .object({
    action: z.enum(['duplicate', 'reorder', 'setHome']),
    pageId: page('duplicate or setHome: ID or route.').optional(),
    title: z.string().min(1).max(80).optional().describe("duplicate: the copy's title."),
    draft: z.boolean().optional().describe('duplicate: true makes the copy a draft; otherwise it is as the original.'),
    pageIds: z
      .array(z.string().min(1).max(600))
      .min(1)
      .max(PAGES_MAX)
      .optional()
      .describe('reorder: every page (ID or route) once, in its new order.'),
    keepOldAddress: z.boolean().optional().describe('setHome: false drops its old address.')
  })
  .strict();
export type ManagePagesArgs = z.infer<typeof MANAGE_PAGES_ARGS>;

export const MANAGE_PAGES_DESCRIPTION =
  'Copy a page beside the original (duplicate), put every page in a new order (reorder), or make a published page Home at "/" (setHome; the previous Home moves to an address of its own, and an old address the website was exported with keeps working unless keepOldAddress is false).';
export const MANAGE_PAGES_BRIEF =
  'duplicate (pageId, title?, draft?), reorder (pageIds: every page once, in its new order), or setHome (pageId of a published page; keepOldAddress?).';

const SUBPAGES_FOLLOW =
  'The pages inside a page always follow it straight after, so subpages named apart from their page were moved to follow it, in the order given.';
const routesOf = (state: { pages: Record<string, { route: string }> }, ids: readonly string[]) =>
  ids.map((id) => state.pages[id]?.route ?? id).join(', ');

const pagesListed = (host: ToolHost) => {
  const state = host.state();
  return state.site.pageOrder.map((id) => `${id} (${state.pages[id]?.route})`).join(', ');
};

export async function runDeletePage(args: DeletePageArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const issues: FieldIssue[] = [];
  const pageId = pageIdFor(state, args.pageId);
  if (!pageId) issues.push({ field: 'pageId', message: `there is no page "${args.pageId}". Pages: ${pagesListed(host)}` });
  const replacement = args.replacementPageId !== undefined ? pageIdFor(state, args.replacementPageId) : undefined;
  if (replacement === null)
    issues.push({ field: 'replacementPageId', message: `there is no page "${args.replacementPageId}". Pages: ${pagesListed(host)}` });
  else if (replacement !== undefined && replacement === pageId)
    issues.push({ field: 'replacementPageId', message: 'links go to another page than the one deleted' });
  if (args.newHome && replacement !== undefined) issues.push({ field: 'newHome', message: 'send newHome or replacementPageId, not both' });
  if (args.newHome && pageId && pageId !== state.site.homePageId)
    issues.push({ field: 'newHome', message: 'only Home is replaced by a new, empty Home' });
  if (args.keepAddress && replacement === undefined)
    issues.push({ field: 'keepAddress', message: 'name the page its address sends visitors to as replacementPageId' });
  // Without a choice the engine would move the first published page to "/": which page takes Home's place is the author's.
  if (pageId && pageId === state.site.homePageId && !args.newHome && replacement === undefined)
    issues.push({
      field: 'replacementPageId',
      message:
        'Home is deleted only with the page that moves to "/" in its place (replacementPageId) or newHome: true for a new, empty Home: ask the user which'
    });
  if (issues.length) return fieldError(issues, 'Nothing was applied.');
  const op: EditOperation = {
    type: 'page.remove',
    pageId: pageId!,
    ...(replacement ? { replacementPageId: replacement } : {}),
    ...(args.newHome ? { newHome: true as const } : {}),
    ...(args.keepAddress ? { keepAddress: true as const } : {}),
    ...(args.retireOldAddresses ? { retireOldAddresses: true as const } : {})
  };
  const out = await applySelected(
    [op],
    host,
    `Delete page “${(state.pages[pageId!].title || state.pages[pageId!].route).slice(0, 60)}”`,
    callId
  );
  return out.ok ? { ...out, content: { ...(out.content as Record<string, unknown>), pageId, deleted: true } } : out;
}

export async function runManageRedirects(args: ManageRedirectsArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const issues: FieldIssue[] = [];
  const targets = (['pageId', 'entryId', 'assetId', 'to'] as const).filter((k) => args[k] !== undefined);
  let op: EditOperation;
  if (args.action === 'remove') {
    for (const k of targets) issues.push({ field: k, message: 'remove takes only from' });
    if (args.temporary !== undefined) issues.push({ field: 'temporary', message: 'remove takes only from' });
    op = { type: 'redirect.remove', from: args.from };
  } else {
    if (targets.length !== 1)
      issues.push({ field: targets[1] ?? 'to', message: `${args.action} names exactly one of pageId, entryId, assetId or to` });
    const pageId = args.pageId !== undefined ? pageIdFor(state, args.pageId) : undefined;
    if (pageId === null) issues.push({ field: 'pageId', message: `there is no page "${args.pageId}". Pages: ${pagesListed(host)}` });
    op = {
      type: args.action === 'add' ? 'redirect.add' : 'redirect.update',
      from: args.from,
      ...(pageId ? { pageId } : {}),
      ...(args.entryId !== undefined ? { entryId: args.entryId } : {}),
      ...(args.assetId !== undefined ? { assetId: args.assetId } : {}),
      ...(args.to !== undefined ? { to: args.to } : {}),
      ...(args.temporary !== undefined ? { temporary: args.temporary } : {})
    };
  }
  if (issues.length) return fieldError(issues, 'Nothing was applied.');
  const label =
    args.action === 'add'
      ? `Redirect ${args.from}`
      : args.action === 'update'
        ? `Change the redirect from ${args.from}`
        : `Remove the redirect from ${args.from}`;
  const out = await applySelected([op], host, label.slice(0, 120), callId);
  if (out.ok || args.action === 'add') return out;
  // An old address the site does not keep: say which it does, so the next call can name one.
  const content = out.content as { revision?: number; error?: ToolError };
  if (!content.error || !/not an old address the site keeps/.test(content.error.message)) return out;
  // Each with where it sends visitors, so the next call can tell which one the user meant.
  const where = (r: { pageId?: string; entryId?: string; assetId?: string; to?: string }) =>
    r.pageId
      ? (state.pages[r.pageId]?.route ?? r.pageId)
      : r.assetId
        ? (documentAddress(redirectDocument(state, r.assetId)) ?? r.assetId)
        : (r.to ?? r.entryId ?? '?');
  const kept = redirectRecords(state).map((r) => `${r.from} → ${where(r)}`);
  const known = kept.length ? `Old addresses it keeps: ${kept.slice(0, 30).join(', ')}${kept.length > 30 ? ', …' : ''}.` : 'It keeps none.';
  return { ...out, content: { ...content, error: { ...content.error, message: `${content.error.message} ${known}` } } };
}

export async function runManagePages(args: ManagePagesArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const issues: FieldIssue[] = [];
  const allowed: Record<ManagePagesArgs['action'], Array<keyof ManagePagesArgs>> = {
    duplicate: ['pageId', 'title', 'draft'],
    reorder: ['pageIds'],
    setHome: ['pageId', 'keepOldAddress']
  };
  for (const k of Object.keys(args) as Array<keyof ManagePagesArgs>) {
    if (k !== 'action' && args[k] !== undefined && !allowed[args.action].includes(k))
      issues.push({ field: k, message: `${args.action} takes only ${allowed[args.action].join(', ')}` });
  }
  const missing = (field: string, ref: string) => issues.push({ field, message: `there is no page "${ref}". Pages: ${pagesListed(host)}` });
  let op: EditOperation | null = null;
  let label = '';
  // A reorder that lists subpages apart from their page: the order the engine saves instead.
  let moved: string[] | null = null;
  if (args.action === 'reorder') {
    if (!args.pageIds) issues.push({ field: 'pageIds', message: 'reorder takes the pages in their new order' });
    else {
      const named: string[] = [];
      args.pageIds.forEach((ref, i) => {
        const id = pageIdFor(state, ref);
        if (!id) missing(`pageIds[${i}]`, ref);
        else if (named.includes(id))
          issues.push({ field: `pageIds[${i}]`, message: `"${ref}" is already in the list: name each page once` });
        else named.push(id);
      });
      // Every page, so a list meant as a partial move never puts the pages it leaves out somewhere the user did not ask.
      const left = state.site.pageOrder.filter((id) => !named.includes(id));
      if (left.length && issues.length === 0)
        issues.push({
          field: 'pageIds',
          message: `name every page once, in its new order. Not named: ${left.map((id) => `${id} (${state.pages[id]?.route})`).join(', ')}`
        });
      op = { type: 'page.reorder', pageIds: named };
      label = 'Reorder pages';
      // The engine lists each page's subpages straight after it (#2716): the order saved, which the model is told.
      const saved = parentFirstOrder(named, (id) => state.pages[id]?.route) ?? named;
      if (saved !== named) moved = saved;
      if (!issues.length && saved.every((id, i) => id === state.site.pageOrder[i]))
        return {
          ok: true,
          content: {
            ok: true,
            revision: host.revision(),
            note: moved
              ? `${SUBPAGES_FOLLOW} The pages are already in that order: ${routesOf(state, saved)}.`
              : 'The pages are already in that order.'
          }
        };
    }
  } else {
    const pageId = args.pageId === undefined ? undefined : pageIdFor(state, args.pageId);
    if (args.pageId === undefined) issues.push({ field: 'pageId', message: `${args.action} takes the page (ID or route)` });
    else if (!pageId) missing('pageId', args.pageId);
    if (pageId) {
      const name = (state.pages[pageId].title || state.pages[pageId].route).slice(0, 60);
      if (args.action === 'duplicate') {
        if (args.title !== undefined && !args.title.trim())
          issues.push({ field: 'title', message: 'a title has words: leave title out for the original\'s with "copy" after it' });
        // The copy keeps the original's publication unless asked to be a draft: false asks for nothing more.
        op = {
          type: 'page.duplicate',
          pageId,
          ...(args.title?.trim() ? { title: args.title.trim() } : {}),
          ...(args.draft ? { draft: true } : {})
        };
        label = `Duplicate page “${name}”`;
      } else {
        if (pageId === state.site.homePageId && !issues.length)
          return { ok: true, content: { ok: true, revision: host.revision(), note: `“${name}” is already the Home page.` } };
        op = { type: 'page.setHome', pageId, ...(args.keepOldAddress !== undefined ? { keepOldAddress: args.keepOldAddress } : {}) };
        label = `Make “${name}” the Home page`;
      }
    }
  }
  if (issues.length || !op) return fieldError(issues, 'Nothing was applied.');
  const out = await applySelected([op], host, label, callId);
  if (!out.ok) return out;
  const after = host.state();
  const content = out.content as Record<string, unknown>;
  if (op.type === 'page.duplicate') {
    const copy = (out.results?.[0] ?? {}) as { pageId?: string; route?: string };
    // Whether it is a draft, so a copy of a draft is never taken for a published page.
    return {
      ...out,
      content: { ...content, pageId: copy.pageId, route: copy.route, draft: !!(copy.pageId && after.pages[copy.pageId]?.draft) }
    };
  }
  if (op.type === 'page.setHome') {
    const previous = state.site.homePageId;
    return {
      ...out,
      content: {
        ...content,
        homePageId: op.pageId,
        ...(after.pages[previous] ? { previousHome: { pageId: previous, route: after.pages[previous].route } } : {})
      }
    };
  }
  // The note first, so a long list cut short never loses it.
  return {
    ...out,
    content: {
      ...content,
      ...(moved ? { note: `${SUBPAGES_FOLLOW} pages lists the order saved.` } : {}),
      pages: after.site.pageOrder.map((id) => after.pages[id]?.route ?? id)
    }
  };
}
