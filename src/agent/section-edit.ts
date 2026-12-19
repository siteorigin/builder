/** A local model can change a single value or list item without sending a whole array back.
 * Its ordinal is only meaningful in the list it just saw, at that revision. */
import { z } from 'zod';
import { pagesShowing, type ShellPart } from '@shared/page-shell';
import { pageIds, planSectionPick } from '@generator/checks';
import type { ProjectState } from '@shared/types';
import { isDraftPage } from '@engine/published-state';
import { sameValue } from '@engine/restore';
import { libraryImage } from './asset-tools';
import { definitionRole } from '@engine/insert-role';
import { newId } from '@shared/ids';
import { sectionDefinition } from './macros';
import { quotedLabels, quotedLinkTarget, unchangedLink } from './local-buttons';
import { maskCode } from '@shared/chat-mentions';
import { named as pageNamed } from './completeness';
import type { EditOperation } from '@shared/ops';
import { placementItems } from '@shared/item-styles';
import type { ToolHost } from './tool-host';
import { applySelected } from './selection';
import { toolError, type ToolOutcome } from './result';
import { safeJson } from './sse';
import type { CanonicalItem } from './types';

export const EDIT_SECTION_ARGS = z
  .object({
    nodeId: z.string().min(1),
    action: z.enum(['set', 'move', 'remove', 'append', 'insert']),
    field: z
      .string()
      .min(1)
      .describe(
        'A property like heading, primaryLink or image, a list field like items.title or the list itself for move, remove and insert.'
      ),
    text: z
      .string()
      .optional()
      .describe('For set or append. Exact text, existing page route or ID for a link, library asset ID for an image.'),
    item: z.number().int().positive().optional().describe('Position in the original list, starting at 1. Omit for append or insert.'),
    to: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Final position starting at 1. Required for move, optional for insert (defaults to the end).'),
    values: z.record(z.string(), z.unknown()).optional().describe('For insert only. All fields of one new list item except its ID.')
  })
  .strict();

const invalid = (message: string) => toolError('INVALID_ARGUMENT', message + ' Nothing was changed.');
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
interface NamedSection {
  pageId: string;
  route: string;
  nodeId: string;
  heading: string;
}

/** A destination must come from a complete page in this request at the same
 * revision. The source of an edit is still exclusively the latest read. */
function namedSections(items: readonly CanonicalItem[], revision: number, request: string): NamedSection[] {
  const found = new Map<string, NamedSection>();
  const words = request.normalize('NFC').replace(/«\s+/gu, '«').replace(/\s+»/gu, '»');
  const quotes = [
    ['“', '”'],
    ['‘', '’'],
    ['"', '"'],
    ["'", "'"],
    ['«', '»'],
    ['「', '」'],
    ['『', '』']
  ];
  if (!quotes.some(([left]) => words.includes(left))) return [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'user') break;
    if (item.kind !== 'tool_result' || item.name !== 'read_page' || item.isError) continue;
    const page = safeJson(item.content);
    if (
      !record(page) ||
      page.ok !== true ||
      page.revision !== revision ||
      !record(page.owner) ||
      page.owner.kind !== 'page' ||
      typeof page.owner.id !== 'string' ||
      typeof page.route !== 'string' ||
      page.draft === true ||
      !Array.isArray(page.sections)
    )
      continue;
    const sections = page.sections.filter(record);
    for (const s of sections) {
      if (s.kind !== 'instance' || typeof s.id !== 'string' || !record(s.props) || typeof s.props.heading !== 'string') continue;
      const heading = s.props.heading.trim().normalize('NFC');
      if (
        !heading ||
        (typeof page.title === 'string' && page.title.trim().normalize('NFC') === heading) ||
        !quotes.some(([left, right]) => words.includes(left + heading + right))
      )
        continue;
      const rivals = sections.filter(
        (other) => record(other.props) && typeof other.props.heading === 'string' && other.props.heading.trim().normalize('NFC') === heading
      );
      if (rivals.length === 1) found.set(s.id, { pageId: page.owner.id, route: page.route, nodeId: s.id, heading });
    }
  }
  return [...found.values()];
}

/** Use the link picker's real public ID. A node ID is only a reference into
 * the observed page. The anchor and the link save and undo as one edit. */
function resolvePageLink(state: ProjectState, read: SectionRead, text: string) {
  const section = read.namedSections?.find((s) => text === s.route + '#' + s.nodeId);
  const page = Object.values(state.pages).find((p) =>
    section ? p.id === section.pageId && p.route === section.route : p.id === text || p.route === text
  );
  if (!page || isDraftPage(state, page)) return;
  if (!section) return { id: page.id, route: page.route, anchor: undefined, operations: [] };
  const node = page.nodes[section.nodeId];
  if (
    !page.rootIds.includes(section.nodeId) ||
    node?.kind !== 'instance' ||
    typeof node.props.heading !== 'string' ||
    node.props.heading.trim().normalize('NFC') !== section.heading ||
    page.title.trim().normalize('NFC') === section.heading
  )
    return;
  const pick = planSectionPick(state, page.id, node.id);
  if (!pick || (!pick.operations.length && !pageIds(state, page.id).has(pick.anchor))) return;
  return { id: page.id, route: page.route + '#' + pick.anchor, ...pick };
}

const SECTION_LINK_HELP =
  'For a named section use Whole site. Read its full page first, then the source section. Set text to the offered route and section ID. Ask for the exact heading in quotes if needed.';

export interface SectionRead {
  namedSections?: NamedSection[];
  parallelDefinition?: string;
  /** A quoted passage and the option to add a whole section. */
  passage?: true;
  revision: number;
  pageId: string;
  shared?: ShellPart;
  quotedLabels?: ReadonlySet<string>;
  quotedTarget?: string;
  /** A single section read can be a design reference from a different page. */
  wholePage: boolean;
  /** The model read more than one complete page in this request. */
  confirmRoute?: true;
  props: ReadonlyMap<string, Record<string, unknown>>;
}

/** The menu only advertises destinations the model saw. On execution also
 * check the component's schema, the matched item ID and the stored value. */
function linkFields(props: Record<string, unknown>) {
  const links = new Set<string>();
  const isLink = (value: unknown) => record(value) && value.type === 'page' && typeof value.target === 'string' && simpleLink(value);
  for (const [key, value] of Object.entries(props)) {
    if (isLink(value)) links.add(key);
    if (!Array.isArray(value)) continue;
    for (const row of value) {
      if (!record(row)) continue;
      for (const [cell, v] of Object.entries(row)) if (isLink(v)) links.add(key + '.' + cell);
    }
  }
  return [...links];
}

/** Share the same destinations the editor can actually save. Offer the whole
 * route list or none of it so a long site never loses its later pages. */
function sharedDestinations(state: ProjectState, read: SectionRead) {
  const pages = Object.values(state.pages).filter((page) => !isDraftPage(state, page));
  if (!pages.length || pages.length > 24) return;
  const routes = pages.map((page) => page.route);
  for (const section of read.namedSections ?? []) {
    if (pages.some((page) => page.id === section.pageId && page.route === section.route)) routes.push(section.route + '#' + section.nodeId);
  }
  if (JSON.stringify(routes).length <= 768) return routes;
}

/** Keep a single, explicitly mentioned page visible on follow-ups.
 * A title can also name the source. It never authorizes a write. */
export function sharedPageHint(state: ProjectState, read: SectionRead, request: string) {
  if (!read.shared || read.namedSections?.length || !sharedDestinations(state, read)) return '';
  const text = maskCode(request).replace(/`[^`]*`/gu, ' ');
  const matches = Object.values(state.pages).filter((page) => pageNamed(text, page));
  if (matches.length !== 1) return '';
  const [page] = matches;
  if (isDraftPage(state, page) || page.route.length > 120 || !/^\/(?:[\p{L}\p{N}_-]+\/)*$/u.test(page.route)) return '';
  return ' This request mentions ' + page.route + '. Check the intended destination against this request before setting text.';
}

/** Offer the positions visible in this read. The generic integer schema's large
 * safe-integer maximum can get copied as a literal "last item". The actual
 * row and destination are still checked against the chosen list on execution. */
export function sectionEditProperties(read: SectionRead, base: Record<string, unknown>, state?: ProjectState) {
  let last = -1;
  for (const props of read.props.values()) {
    for (const value of Object.values(props)) if (Array.isArray(value)) last = Math.max(last, value.length);
  }
  const fields: Record<string, unknown> = { ...base, nodeId: { type: 'string', enum: [...read.props.keys()] } };
  if (read.shared) {
    const links = [...read.props.values()].flatMap(linkFields);
    fields.action = { type: 'string', enum: ['set'] };
    fields.field = { type: 'string', enum: links };
    const routes = state && sharedDestinations(state, read);
    if (routes) fields.text = { type: 'string', enum: routes };
    delete fields.to;
    delete fields.values;
    if (last > 0) fields.item = { type: 'integer', minimum: 1, maximum: last };
    else delete fields.item;
    return fields;
  }
  if (last < 1) {
    fields.action = { type: 'string', enum: last < 0 ? ['set'] : ['set', 'append', 'insert'] };
    delete fields.item;
  } else fields.item = { type: 'integer', minimum: 1, maximum: last };
  if (last < 0) {
    delete fields.to;
    delete fields.values;
  } else fields.to = { type: 'integer', minimum: 1, maximum: last + 1 };
  return fields;
}

function anotherPageRead(items: readonly CanonicalItem[], end: number, pageId: string) {
  for (let i = end - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'user') break;
    if (item.kind !== 'tool_result' || item.name !== 'read_page' || item.isError) continue;
    const data = safeJson(item.content);
    if (
      record(data) &&
      data.ok === true &&
      Array.isArray(data.sections) &&
      typeof data.route === 'string' &&
      record(data.owner) &&
      data.owner.kind === 'page' &&
      typeof data.owner.id === 'string' &&
      data.owner.id !== pageId
    )
      return true;
  }
  return false;
}

// A model can look up a section and the definition of another section
// in the same turn. A separate lookup can be a deliberate reference.
function parallelDefinition(items: readonly CanonicalItem[], index: number, revision: number) {
  let start = index;
  while (items[start - 1]?.kind === 'tool_result') start--;
  let id: string | undefined;
  for (let i = start; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== 'tool_result') break;
    if (i === index || item.isError) continue;
    if (item.name === 'read_page') return;
    if (item.name !== 'read_component') continue;
    if (id) return;
    const data = safeJson(item.content);
    if (!record(data) || data.ok !== true || data.revision !== revision || typeof data.definitionId !== 'string') return;
    id = data.definitionId;
  }
  return id;
}

/** Only the current request's last actual read_page result. User and assistant text never count. */
export function latestSectionRead(items: readonly CanonicalItem[], authorRequest?: string): SectionRead | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'user') return;
    if (item.kind !== 'tool_result' || item.name !== 'read_page') continue;
    if (item.isError) return;
    const data = safeJson(item.content);
    if (
      !record(data) ||
      data.ok !== true ||
      !record(data.owner) ||
      typeof data.owner.id !== 'string' ||
      typeof data.revision !== 'number' ||
      !Number.isSafeInteger(data.revision)
    )
      return;
    const shared = data.owner.kind === 'shell' && (data.owner.id === 'header' || data.owner.id === 'footer') ? data.owner.id : undefined;
    const pageId = shared ? data.pageId : data.owner.id;
    if (typeof pageId !== 'string' || (shared ? data.sections !== undefined : data.owner.kind !== 'page')) return;
    const props = new Map<string, Record<string, unknown>>();
    for (const n of Array.isArray(data.sections) ? data.sections : [data.node]) {
      if (!record(n) || n.kind !== 'instance' || typeof n.id !== 'string' || !record(n.props)) continue;
      if (props.has(n.id)) return;
      if (shared && !linkFields(n.props).length) return;
      props.set(n.id, n.props);
    }
    const wholePage = Array.isArray(data.sections) && data.node === undefined && typeof data.route === 'string';
    if (props.size || wholePage) {
      const read: SectionRead = { revision: data.revision, pageId, props, wholePage, ...(shared ? { shared } : {}) };
      if (!wholePage && !shared) read.parallelDefinition = parallelDefinition(items, i, read.revision);
      if (shared && authorRequest) {
        const text = maskCode(authorRequest.normalize('NFC'));
        read.quotedLabels = quotedLabels(text);
        const target = quotedLinkTarget(text);
        if (target) read.quotedTarget = target;
      }
      if (authorRequest && [...props.values()].some((value) => linkFields(value).length > 0)) {
        const named = namedSections(items, read.revision, authorRequest);
        if (named.length) read.namedSections = named;
      }
      if (wholePage && anotherPageRead(items, i, read.pageId)) read.confirmRoute = true;
      return read;
    }
    return;
  }
}

/** Insert one placement on the page that was read. Never match by component type:
 * the author can have several instances, each with its own content. */
export const ADD_SECTION_ARGS = z
  .object({
    componentId: z.string().min(1).describe('A section componentId in the theme, or a project section definition ID.'),
    props: z.record(z.string(), z.unknown()).describe('The new section’s property values. Omit item IDs.'),
    route: z.string().min(1).optional().describe('The destination page route. Read that whole page last.'),
    after: z.string().min(1).optional().describe('A section ID from the page, "start", or "end" (default).')
  })
  .strict();

export const MOVE_SECTION_ARGS = z
  .object({
    nodeId: z.string().min(1).describe('Existing section ID on the page you just read.'),
    after: z.string().min(1).describe('A different section ID on that page, "start", or "end".')
  })
  .strict();

/** Resolve the destination against the exact read. The engine removes a moved node before applying the index. */
function destination(host: ToolHost, after: string, { moving, route }: { moving?: string; route?: string }) {
  const read = host.sectionRead?.();
  if (!read?.wholePage) return invalid('Read the destination page with read_page and no nodeId first.');
  if (read.revision !== host.revision()) return toolError('STALE_REVISION', 'Read the page again. The site has changed.');
  const state = host.state();
  const page = Object.hasOwn(state.pages, read.pageId) ? state.pages[read.pageId] : undefined;
  if (!page) return invalid('Read the destination page again.');
  if (!moving && (read.confirmRoute || route !== undefined) && route !== page.route)
    return invalid(
      'Confirm the destination route. Call read_page on the destination without nodeId, then pass its exact route to add_section.'
    );
  if (moving && (!read.props.has(moving) || !page.rootIds.includes(moving))) return invalid('Choose a section on this page.');
  if (after === moving) return invalid('Choose a different section to move this one after.');
  const roots = moving ? page.rootIds.filter((id) => id !== moving) : page.rootIds;
  let index = roots.length;
  if (after === 'start') index = 0;
  else if (after !== 'end') {
    if (!read.props.has(after) || !roots.includes(after)) return invalid('Use a section ID from the page you just read, "start" or "end".');
    index = roots.indexOf(after) + 1;
  }
  return { page, index, state };
}

export async function moveSection(
  { nodeId, after }: z.infer<typeof MOVE_SECTION_ARGS>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  const to = destination(host, after, { moving: nodeId });
  if (!('page' in to)) return to;
  const { page, index } = to;
  const receipt = { pageId: page.id, route: page.route, nodeId, position: index + 1 };
  if (page.rootIds[index] === nodeId) {
    // A different instance can already be in the requested position. Repeat
    // only its heading from the current read so the model can check the choice.
    const heading = host.sectionRead?.()?.props.get(nodeId)?.heading;
    return {
      ok: true,
      content: {
        ...receipt,
        changed: false,
        ...(typeof heading === 'string' && heading.length <= 160 ? { heading } : {}),
        note: 'Nothing moved. Check this section and position against the request. If you chose the wrong instance, read the whole page and try the intended section.'
      }
    };
  }
  const op: EditOperation = { type: 'node.move', owner: { kind: 'page', id: page.id }, nodeId, index };
  const result = await applySelected([op], host, 'Move section', callId);
  return result.ok ? { ...result, content: { ...result.content, ...receipt } } : result;
}

export async function addSection(
  { componentId, props, route, after = 'end' }: z.infer<typeof ADD_SECTION_ARGS>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  const to = destination(host, after, { route });
  if (!('page' in to)) return to;
  const { page, index, state } = to;
  const design = sectionDefinition(state, componentId);
  if (!design || (design.def.owner === 'project' && definitionRole(state, design.def.id) === 'element'))
    return invalid('Choose a section from search_components. Read its fields with read_component.');
  // A body-only paragraph should not acquire the theme's example headline
  // and eyebrow. Preserve explicit values and all required fields.
  if ('componentId' in design.ref && componentId === 'content.text' && Object.hasOwn(props, 'body')) {
    for (const field of ['eyebrow', 'heading']) {
      const schema = design.def.properties[field];
      if (schema?.type === 'string' && !schema.required && !Object.hasOwn(props, field)) props = { ...props, [field]: '' };
    }
  }
  const nodeId = newId('n');
  const op: EditOperation = { type: 'node.insert', owner: { kind: 'page', id: page.id }, index, newNodeId: nodeId, ...design.ref, props };
  const result = await applySelected([op], host, 'Add ' + design.def.name, callId);
  return result.ok
    ? { ...result, content: { ...result.content, pageId: page.id, route: page.route, nodeId, componentId, position: index + 1 } }
    : result;
}

/** Shared navigation can affect many pages. Only the explicit read of a visible
 * shared node grants a handle, and only an existing page destination can move. */
async function setSharedLink(
  read: SectionRead,
  seen: Record<string, unknown>,
  a: z.infer<typeof EDIT_SECTION_ARGS>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  const { nodeId, field, action, text, item } = a;
  const state = host.state();
  const part = read.shared;
  if (!part || !host.deviceSections?.sharedLinks || !pagesShowing(state, part, nodeId).some((p) => p.id === read.pageId))
    return invalid('Read a visible shared section in whole-site mode.');
  const tree = state.site.shell[part];
  const node = tree.nodes[nodeId];
  if (
    !tree.rootIds.includes(nodeId) ||
    node?.kind !== 'instance' ||
    action !== 'set' ||
    !text ||
    a.values !== undefined ||
    a.to !== undefined
  )
    return invalid('Only set a shared link to an existing page.');
  const [prop, cell, ...extra] = field.split('.');
  const def = state.components[node.definitionId];
  const schema = def && Object.hasOwn(def.properties, prop) && def.properties[prop];
  if (!schema || !Object.hasOwn(seen, prop) || extra.length) return invalid('Use the link field from the shared section.');
  let original: unknown, shown: unknown;
  let slot: { itemId: string; field: string } | undefined;
  if (schema.type === 'link' && cell === undefined) {
    if (item !== undefined)
      return invalid('This field is one button. Omit item when changing it. For a menu entry use its list field and position instead.');
    original = node.props[prop] ?? schema.default;
    shown = seen[prop];
  } else if (
    schema.type === 'list' &&
    !schema.feed &&
    !Object.hasOwn(node.listSources ?? {}, prop) &&
    item &&
    cell &&
    Object.hasOwn(schema.fields, cell) &&
    schema.fields[cell].type === 'link'
  ) {
    const rows = placementItems(def, node, prop),
      list = seen[prop];
    if (
      !Array.isArray(list) ||
      rows.length !== list.length ||
      !rows[item - 1] ||
      rows.some((r, i) => !record(list[i]) || list[i].id !== r.id)
    )
      return invalid('Read the complete menu and choose a position starting at 1.');
    const row = rows[item - 1];
    slot = { itemId: row.id, field: cell };
    original = row[cell] ?? schema.fields[cell].default;
    shown = list[item - 1][cell];
  } else return invalid('Choose a page link. Only menu links take an item number.');
  if (!record(original) || original.type !== 'page' || !sameValue(original, shown) || !simpleLink(original))
    return invalid('Choose a complete page link without custom settings.');
  const target = resolvePageLink(state, read, text);
  if (!target) {
    // A heading is not an address. Point back to a reference the author named
    // and the model saw, without accepting a bare heading or guessing a link.
    const headings = read.namedSections?.filter((s) => s.heading === text.trim().normalize('NFC'));
    if (headings?.length === 1) {
      const address = headings[0].route + '#' + headings[0].nodeId;
      if (resolvePageLink(state, read, address))
        return invalid('For that section, retry edit_section with text set to ' + JSON.stringify(address) + '.');
    }
    if (text.includes('#')) return invalid(SECTION_LINK_HELP);
    const routes = sharedDestinations(state, read);
    return invalid(
      routes
        ? 'Keep the label. Set text to the requested destination route from this list ' + JSON.stringify(routes) + '.'
        : 'Use a non-draft page ID or exact route from read_project.'
    );
  }
  if (read.quotedLabels?.size) {
    // Compare only visible labels on the same shared placement. A quoted
    // destination is not the name of the control to change. Never retarget.
    const matches: { prop: string; item?: number }[] = [];
    const named = (value: unknown) => {
      if (typeof value !== 'string') return false;
      const label = value.trim().normalize('NFC');
      return (
        read.quotedLabels?.has(label) &&
        label !== state.pages[target.id].title.trim().normalize('NFC') &&
        label !== target.route &&
        !read.namedSections?.some((s) => s.heading === label)
      );
    };
    for (const [key, spec] of Object.entries(def.properties)) {
      if (!Object.hasOwn(seen, key)) continue;
      if (spec.type === 'link' && named(seen[key.replace(/Link$/u, '') + 'Label'])) matches.push({ prop: key });
      const rows = seen[key];
      if (spec.type !== 'list' || !Array.isArray(rows) || !Object.values(spec.fields).some((cell) => cell.type === 'link')) continue;
      const name = spec.titleField;
      if (!name) continue;
      rows.forEach((row, i) => {
        if (record(row) && named(row[name])) matches.push({ prop: key, item: i + 1 });
      });
    }
    if (matches.length === 1 && (matches[0].prop !== prop || matches[0].item !== item)) {
      const identified = matches[0].item ? 'menu item ' + matches[0].item : 'a single button without an item number';
      return invalid(
        'That would target a different link. The quoted label matches ' + identified + '. Check the intended link before retrying.'
      );
    }
  }
  // A bare route opens the top of the page, even if the button
  // already points to it. Do not invent an anchor from a section ID.
  if (!target.anchor && read.quotedTarget) {
    const page = state.pages[target.id];
    const heading = read.quotedTarget;
    if (
      page.title.trim().normalize('NFC') !== heading &&
      page.rootIds.some((id) => {
        const section = page.nodes[id];
        return (
          section?.kind === 'instance' &&
          typeof section.props.heading === 'string' &&
          section.props.heading.trim().normalize('NFC') === heading
        );
      })
    ) {
      const targets = read.namedSections?.filter((s) => s.pageId === target.id && s.heading === heading);
      const address = targets?.length === 1 ? target.route + '#' + targets[0].nodeId : undefined;
      if (address && resolvePageLink(state, read, address))
        return invalid(
          'That opens the top of the page. For the requested section, retry edit_section with text set to ' + JSON.stringify(address) + '.'
        );
      return invalid(
        'That opens the top of the page. Use read_page on the full destination page first, then read this shared section again. Use the offered section destination. Ask if the heading is ambiguous.'
      );
    }
  }
  const context = { shared: part, nodeId, field, ...(item ? { item } : {}) };
  if (!target.anchor && original.target === target.id)
    return { ok: true, content: { ...context, ...unchangedLink(target.id, target.route) } };
  const value = { ...original, target: target.id, ...(target.anchor ? { anchor: target.anchor } : {}) };
  const result = await applySelected(
    [...target.operations, { type: 'instance.setProp', owner: { kind: 'shell', id: part }, nodeId, prop, ...slot, value }],
    host,
    `Edit ${part} link`,
    callId
  );
  return result.ok ? { ...result, content: { ...result.content, ...context, target: target.id, destination: target.route } } : result;
}

function simpleLink(original: Record<string, unknown>) {
  return Object.keys(original).every((k) => ['type', 'target', 'newTab', 'rel', 'count'].includes(k));
}

export function paragraphHint(state: ProjectState, nodeId?: string, pageRead = false) {
  const design = sectionDefinition(state, 'content.text');
  const read = pageRead ? '' : 'read the whole page and ';
  const start = ' For a paragraph after that section, ' + read + 'use add_section with ';
  if (!design || !('componentId' in design.ref) || !Object.hasOwn(design.def.properties, 'body'))
    return start + 'a text component from search_components.';
  const after = nodeId && /^[\w-]{1,64}$/u.test(nodeId) ? `after "${nodeId}"` : 'after set to the section ID';
  return start + `componentId "content.text", ${after} and just props.body.`;
}

export async function editSection(a: z.infer<typeof EDIT_SECTION_ARGS>, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const read = host.sectionRead?.();
  const { nodeId, action, field, text, item, to, values } = a;
  const seen = read?.props.get(nodeId);
  if (!read || !seen) return invalid('Read this section with read_page first.');
  if (read.revision !== host.revision()) return toolError('STALE_REVISION', 'Read the page again. The site has changed.');
  if (read.shared) return setSharedLink(read, seen, a, host, callId);
  const state = host.state(),
    page = Object.hasOwn(state.pages, read.pageId) ? state.pages[read.pageId] : undefined;
  const node = page && Object.hasOwn(page.nodes, nodeId) ? page.nodes[nodeId] : undefined;
  if (!page || node?.kind !== 'instance' || !page.rootIds.includes(nodeId)) return invalid('Choose a section on that page.');
  const [prop, part, ...rest] = field.split('.');
  const def = state.components[node.definitionId];
  const schema = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (def?.owner === 'project' && !Object.keys(def.properties).length)
    return invalid(
      'This project component has no editable fields on the page. Changing its definition affects every placement. Ask before changing shared content.'
    );
  if (!schema || !Object.hasOwn(seen, prop) || rest.length || part === '') return invalid('Use the field shown in the section props.');
  const reference = read.parallelDefinition;
  if (reference && reference !== node.definitionId && action === 'set' && !part && schema.type === 'string') {
    const matches = page.rootIds.filter((id) => {
      const section = page.nodes[id];
      return section?.kind === 'instance' && section.definitionId === reference;
    });
    if (matches.length === 1 && /^[\w-]{1,64}$/u.test(matches[0]) && state.components[reference]?.properties[prop]?.type === 'string')
      return invalid(
        'The section you read uses a different component from the one you looked up at the same time. ' +
          'That component is on this page at nodeId "' +
          matches[0] +
          '". Read the intended section again with read_page before editing it.'
      );
  }
  const base = { owner: { kind: 'page' as const, id: page.id }, nodeId, prop };
  // Sending the value from read_page proves only that it is still there. It
  // does not prove that it matches the replacement the author asked for.
  const sameText = (): ToolOutcome => ({
    ok: true,
    content: {
      changed: false,
      nodeId,
      field,
      ...(item !== undefined ? { item } : {}),
      note: 'Nothing changed. You sent the existing text. Check the requested wording and position. If different, send the new text with edit_section.'
    }
  });
  const rejectField = (reason: string) => {
    // Some small models retry "set primaryLink" as "set primaryLabel". Only
    // protect the paired label on this instance, including after a reread.
    if (schema.type === 'link' && action === 'set' && host.macros) {
      const labels = (host.macros.protectedButtonLabels ??= []);
      for (const label of new Set([prop.replace(/Link$/, '') + 'Label', prop + 'Label'])) {
        if (Object.hasOwn(def.properties, label) && def.properties[label].type === 'string')
          labels.push({ pageId: page.id, nodeId, label });
      }
    }
    return invalid(reason);
  };
  // A small model may send the whole list back in values. Never copy rows or IDs,
  // and show the fields of one item so the caller can repair its own arguments.
  const newRow = () =>
    schema.type === 'list' && !schema.feed && !Object.hasOwn(node.listSources ?? {}, prop)
      ? invalid(
          `Use action "insert" with field "${prop}". Put one new row directly in values. Supply ${Object.keys(schema.fields)
            .map((name) => `values.${name}`)
            .join(
              ', '
            )}. Omit id, the list wrapper and the top-level arguments item and text. Use to for its position starting at 1, or omit to for the end.` +
            (read.passage && schema.fields.question && schema.fields.answer ? paragraphHint(state, nodeId, true) : '')
        )
      : invalid('Choose an editable list to insert a new item.');
  if (action === 'append' && schema.type === 'list' && (values !== undefined || Object.keys(schema.fields).length !== 1)) return newRow();
  if (action === 'insert') {
    if (!values || item !== undefined || text !== undefined || part !== undefined) return newRow();
  } else if (
    values !== undefined ||
    (action === 'set' || action === 'append') !== (text !== undefined) ||
    (action === 'move') !== (to !== undefined)
  )
    return rejectField('Supply text only for set and append. Supply to for move. Only insert takes values.');
  let op: EditOperation;
  let prepare: EditOperation[] = [];
  let receipt: Record<string, unknown> = {};
  if (action === 'set' && (schema.type === 'link' || schema.type === 'image')) {
    const alt = schema.type === 'image' && part === 'alt';
    if (schema.type === 'link' && text !== undefined && !text.trim())
      return rejectField(
        'An empty destination cannot clear a page link. To redirect it, set text to a page route or ID. To remove a list entry, first read the section containing that list and check the item. Keep the button label.'
      );
    if (item !== undefined || text === undefined || (!alt && (part !== undefined || !text)))
      return rejectField(
        schema.type === 'image'
          ? `Set ${prop} to a library asset ID or ${prop}.alt to the alt text. Omit item.`
          : 'Set the whole link field. Omit item.'
      );
    const original = node.props[prop] ?? schema.default;
    if (!record(original) || !sameValue(seen[prop], original)) return rejectField('Read the complete field first.');
    if (schema.type === 'image') {
      if (typeof original.alt !== 'string') return rejectField('Choose an image field of this section.');
      if (alt) {
        if (!libraryImage(state, original.assetId)) return invalid('Choose an image already placed in this section.');
        if (original.decorative && text) return invalid('This image is marked as decorative. Screen readers will ignore its alt text.');
        if (original.alt === text) return sameText();
        receipt = { assetId: original.assetId, alt: text };
        op = { type: 'instance.setProp', ...base, value: { ...original, alt: text } };
      } else {
        const image = libraryImage(state, text);
        if (!image) return rejectField('Use the asset ID of an image in the library. Look it up with search_assets.');
        receipt = { assetId: image.id, alt: original.alt };
        if (original.assetId === image.id) return { ok: true, content: { ...receipt, changed: false } };
        receipt.note = `Kept the previous alt text. To change it, read this section again and set ${prop}.alt.`;
        op = { type: 'instance.setProp', ...base, value: { ...original, assetId: image.id } };
      }
    } else {
      const target = resolvePageLink(state, read, text);
      if (!target)
        return rejectField(
          text.includes('#')
            ? SECTION_LINK_HELP
            : 'Use a non-draft page ID or exact route in text. Check read_project. Keep the button label.'
        );
      if ((original.type !== 'page' && original.type !== 'none') || !simpleLink(original))
        return rejectField('This link has its own destination settings. Leave it in place and ask the author to review the link.');
      receipt = { target: target.id, destination: target.route };
      if (!target.anchor && original.type === 'page' && original.target === target.id)
        return { ok: true, content: { nodeId, field, ...unchangedLink(target.id, target.route) } };
      prepare = target.operations;
      op = {
        type: 'instance.setProp',
        ...base,
        value: { ...original, type: 'page', target: target.id, ...(target.anchor ? { anchor: target.anchor } : {}) }
      };
    }
  } else if (
    schema.type === 'string' &&
    !schema.format &&
    typeof text === 'string' &&
    action === 'set' &&
    part === undefined &&
    item === undefined
  ) {
    if (seen[prop] !== (node.props[prop] ?? schema.default)) return invalid('Read the complete field first.');
    if (seen[prop] === text) return sameText();
    op = { type: 'instance.setProp', ...base, value: text };
  } else if (schema.type === 'list' && !schema.feed && !Object.hasOwn(node.listSources ?? {}, prop)) {
    const rows = placementItems(def, node, prop);
    const shown = seen[prop];
    if (!Array.isArray(shown) || shown.length !== rows.length || rows.some((r, i) => !record(shown[i]) || shown[i].id !== r.id))
      return invalid(
        read.wholePage
          ? 'Read this section by nodeId for the complete list.'
          : 'The complete list did not fit. Leave it intact and ask the author to edit it directly.'
      );
    const index = item === undefined ? -1 : item - 1;
    const row = rows[index];
    if (action === 'insert' && values) {
      const position = to ?? rows.length + 1;
      if (position > rows.length + 1) return invalid('Choose a position from 1 to ' + (rows.length + 1) + '.');
      // listInsert normally fills absent fields from the component defaults. Do not
      // let an incomplete model response quietly publish a sample address or link.
      const fields = Object.keys(schema.fields);
      if (Object.hasOwn(values, 'id') || Object.keys(values).length !== fields.length || fields.some((k) => !Object.hasOwn(values, k)))
        return newRow();
      if (fields.every((k) => typeof values[k] === 'string' && !values[k].trim())) return invalid('Give the new item some content.');
      receipt = { position };
      op = { type: 'instance.listInsert', ...base, item: values, index: position - 1 };
    } else if (action === 'append' ? item !== undefined : !row) return invalid('Count items from 1. Omit item for append or insert.');
    else if (action === 'move' || action === 'remove') {
      if (part !== undefined) return invalid('Use the list name alone for move and remove.');
      if (action === 'move') {
        if (!to || to > rows.length) return invalid('Use a final position in this list, starting at 1.');
        if (item === to) return { ok: true, content: { changed: false } };
        op = { type: 'instance.listMove', ...base, itemId: row.id, index: to - 1 };
      } else op = { type: 'instance.listRemove', ...base, itemId: row.id };
    } else {
      const sub = part && Object.hasOwn(schema.fields, part) ? schema.fields[part] : undefined;
      if (!part || sub?.type !== 'string' || sub.format || typeof text !== 'string') {
        const fields = Object.entries(schema.fields)
          .filter(([, s]) => s.type === 'string' && !s.format)
          .map(([k]) => prop + '.' + k);
        return invalid(
          fields.length
            ? 'Use a text field on this list: ' + fields.slice(0, 8).join(', ') + '. Check the section ID first.'
            : 'This list has no editable plain text fields. Check the section and property.'
        );
      }
      if (action === 'append') {
        if (!text.trim()) return invalid('Append needs nonempty text.');
        op = { type: 'instance.listInsert', ...base, item: { [part]: text } };
      } else {
        const original = shown[index];
        if (!record(original) || typeof original[part] !== 'string' || original[part] !== (row[part] ?? sub.default))
          return invalid('Read the complete item first.');
        if (original[part] === text) return sameText();
        op = { type: 'instance.setProp', ...base, itemId: row.id, field: part, value: text };
      }
    }
  } else return invalid('Choose a text field or an editable list. For a single field use set and omit item.');
  const result = await applySelected([...prepare, op], host, `Edit ${schema.label}`, callId);
  return result.ok
    ? { ...result, content: { ...result.content, ...receipt, pageId: page.id, route: page.route, nodeId, field, action } }
    : result;
}
