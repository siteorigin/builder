/**
 * Context budgeting. Keeps a run inside the model's context window by collapsing old read results to a
 * one-line summary. Only the content of a tool result changes: every call keeps its result, in order, and
 * assistant turns (with their provider reasoning) are replayed exactly as they were received.
 *
 * Nothing changes until the context is half full, and a collapsed result stays collapsed, so the start of
 * the conversation stays stable for prompt caches on providers and local runtimes.
 */
import { estimateTokens } from '@shared/tokens';
import type { CanonicalItem, ContextOverflow, ModelCapabilities, ToolDefinition } from './types';
import { envelopeInstructions, finishHint } from './constrained';
import { wireSchema } from './wire-schema';
import { layoutScope } from './layout-targets';
import { readsBriefNotes } from './brief-tools';

export { estimateTokens };

/** Above this share of the usable window, reads that a newer read of the same thing replaced are collapsed. */
export const SOFT_LIMIT = 0.5;
/** Above this share, reads made stale by a later change are collapsed too. Their IDs stay in the summary. */
export const HARD_LIMIT = 0.8;
/** The latest turns are what the model is working from, and are never collapsed. */
const PROTECTED_TURNS = 2;
/** A collapsed result says so in this field beside its `ok` and `revision`, with the one line that stands in for it. */
const SUPERSEDED = 'superseded';
/** The smallest reply worth asking for: a request that leaves less room than this cannot be answered usefully. */
export const MIN_OUTPUT_TOKENS = 1024;

/** A picture's tokens, as the providers count them, the larger of the two: Anthropic by area, OpenAI by 512-pixel tile. */
export function imageTokens(img: { width: number; height: number }): number {
  const anthropic = Math.ceil((img.width * img.height) / 750);
  let { width: w, height: h } = img;
  const fit = Math.min(1, 2048 / Math.max(w, h));
  w *= fit;
  h *= fit;
  const short = Math.min(w, h);
  if (short > 768) {
    w *= 768 / short;
    h *= 768 / short;
  }
  const openai = 85 + 170 * Math.ceil(w / 512) * Math.ceil(h / 512);
  return Math.max(anthropic, openai);
}

function itemTokens(item: CanonicalItem, replay = true): number {
  // A picture of unknown size is counted as the largest a screenshot is kept at (#4538).
  if (item.kind === 'user')
    return (
      estimateTokens(item.text) +
      (item.images ?? []).reduce((n, img) => n + imageTokens({ width: img.width ?? 1600, height: img.height ?? 1600 }), 0)
    );
  if (item.kind === 'tool_result') return estimateTokens(item.content) + 8 + (item.image ? imageTokens(item.image) : 0);
  // Replayed provider data (reasoning included) is what is really sent for this turn.
  if (replay && item.providerData !== undefined) return estimateTokens(JSON.stringify(item.providerData));
  return estimateTokens(item.text) + item.toolCalls.reduce((n, c) => n + estimateTokens(c.arguments) + 8, 0);
}

/**
 * `constrained`: the tools go out as they are sent to a grammar-constrained model, as signatures in the system prompt
 * (see constrained.ts), not as their JSON schemas, which only the grammar reads. `shared`: their schemas go out with
 * each repeated shape written once, as the cloud adapters send them (wire-schema.ts). `replay` false: the model's
 * earlier turns are counted by their text and calls, as an adapter that replays no provider data sends them, whatever
 * data they carry (a teacher run, #4919, is fitted as its target's request).
 */
export function estimateRequestTokens(
  system: string,
  tools: ToolDefinition[],
  items: CanonicalItem[],
  constrained = false,
  shared = false,
  replay = true
): number {
  const toolTokens = constrained
    ? // The longer of its wordings (an edit's), so the room it leaves is never short.
      estimateTokens(envelopeInstructions(tools)) + estimateTokens(finishHint(items.at(-1), tools, true))
    : tools.reduce(
        (n, t) => n + estimateTokens(t.name + t.description + JSON.stringify(shared ? wireSchema(t.parameters) : t.parameters)),
        0
      );
  return estimateTokens(system) + toolTokens + items.reduce((n, i) => n + itemTokens(i, replay), 0);
}

/** A tool call's arguments or result as parsed JSON, read field by field in the shape its tool writes. */
// oxlint-disable-next-line typescript/no-explicit-any -- parsed JSON, walked loosely on purpose
type ParsedJson = Record<string, any>;

const parse = (s: string): ParsedJson | null => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

interface ReadInfo {
  index: number;
  name: string;
  /** What was read. Only a later read of exactly this replaces it: a page read is depth-limited, so it may omit a subtree. */
  target: string;
  pageId?: string;
  /** Cut short by the result size limit: it shows only its start, so it never stands in for a complete read. */
  partial?: boolean;
  /** read_source: the definition, the lines shown, and the hash of the source they came from. */
  definitionId?: string;
  lines?: [number, number];
  hash?: string;
  /** read_project: the optional sections it included. The summary itself comes with every read. */
  extras?: string[];
  /** The project revision it was read at, when the result says. */
  revision?: number;
  /** read_collection_entry and list_collection_entries: the collection, and the entry, it read. */
  collectionId?: string;
  entryId?: string;
  /** A catalogue slice or a repeatable page of project warnings. Keep the initial review. */
  pagedEvidence?: boolean;
  /** A standalone list of components or tokens, or a sample outside the project. */
  deviceLookup?: boolean;
  /** One chunk of a long post's body. Whole posts and custom fields stay together. */
  postChunk?: boolean;
  /** inspect_layout: the elements it was narrowed to (see layoutScope), absent for a check of the whole page. */
  scope?: string;
  /** read_attached_file and a part of a web page: what of it was returned, from the first character or item to just past the last. */
  range?: [number, number];
}

/** ID lists needed by page.create, pattern.insert and theme.applyVariation in a compact request. */
export const THEME_SECTIONS = ['pageLayouts', 'patterns', 'styleVariations'] as const;

/** What read_project adds to the summary on request; pages and the shared header and footer come with every read. */
export const PROJECT_SECTIONS = [
  'tokens',
  'catalogue',
  'icons',
  'components',
  'redirects',
  'siteCode',
  'visitorText',
  'tasks',
  'pageIndex',
  ...THEME_SECTIONS
] as const;
const PROJECT_EXTRAS: readonly string[] = PROJECT_SECTIONS;

function describeRead(item: Extract<CanonicalItem, { kind: 'tool_result' }>, index: number, args: ParsedJson): ReadInfo | null {
  const body = parse(item.content);
  if (item.isError || body?.[SUPERSEDED] !== undefined) return null;
  // A result cut short still has its revision, beside what it left out.
  // A visitor-wording read that names what it left out is cut short too, as a result cut by the size limit is.
  const partial =
    body?.truncated === true ||
    (Array.isArray(body?.visitorText?.notShown) && body.visitorText.notShown.length > 0) ||
    (Array.isArray(body?.visitorText?.languages) &&
      body.visitorText.languages.some((l: Record<string, unknown>) => Array.isArray(l?.moreKeys) && l.moreKeys.length > 0));
  const revision = body?.revision;
  const base = {
    index,
    name: item.name,
    ...(partial ? { partial } : {}),
    ...(typeof revision === 'number' && Number.isFinite(revision) ? { revision } : {})
  };
  if (item.name === 'read_page') {
    const pageId = String(body?.owner?.id ?? body?.id ?? args.pageId ?? '');
    if (!pageId) return null;
    const nodeId = args.nodeId ? String(args.nodeId) : '';
    return { ...base, target: `page:${pageId}:${nodeId}`, pageId };
  }
  if (item.name === 'read_layout') {
    // A collection's entry layout and its index layout share the collection's ID: the owner's kind tells them apart.
    const owner = body?.owner;
    if (!owner?.id || !owner?.kind) return null;
    return { ...base, target: `layout-tree:${owner.kind}:${owner.id}:${args.nodeId ? String(args.nodeId) : ''}` };
  }
  if (item.name === 'read_component') {
    // Keyed by the definition the read resolved to: a catalogue ID and a definition ID may name different components,
    // or the same one.
    // A batch of contracts stands in only for a batch that returned the same definitions, never for a single read. It is
    // keyed by the definitions it returned (a long batch may leave some out: they were not read, and a theme switch
    // can make one catalogue ID another definition), as a structured tuple so IDs that hold a comma cannot collide. A
    // batch that returned none is keyed by the IDs it named.
    if (Array.isArray(args.componentIds)) {
      const returned: string[] = Array.isArray(body?.components)
        ? body.components.flatMap((c: Record<string, unknown>) => (typeof c?.definitionId === 'string' && !c.error ? [c.definitionId] : []))
        : [];
      const key = returned.length ? ['defs', returned] : ['ids', args.componentIds.map(String)];
      return {
        ...base,
        target: `components:${JSON.stringify([typeof args.packId === 'string' ? args.packId : '', key[0], [...new Set(key[1])].sort()])}`
      };
    }
    const id = body?.definitionId ?? args.definitionId ?? args.componentId;
    // A design read part by part: each part is its own read, and a contract alone never stands in for the design. A theme
    // code section's markup, CSS and tokens go on separately (#3447), and a placement's choices come with its first part.
    const placement = typeof args.placement === 'string' ? `:placement:${args.placement}` : '';
    const design = args.structure
      ? `:structure:${typeof args.section === 'string' ? `${args.section}:` : ''}${Number(args.offset ?? 0)}${placement}`
      : '';
    // A catalogue preview without any project file or placement can be opened again by ID.
    // Keep the actual project references used to compare designs or review a consultation.
    const deviceLookup =
      body?.ok === true &&
      body.catalogueOnly === true &&
      body.owner === 'theme' &&
      args.structure === true &&
      typeof args.componentId === 'string' &&
      args.componentId === body.componentId &&
      !!body.structure &&
      !body.referenceFiles &&
      !args.placement &&
      !body.structure.placement;
    return id ? { ...base, target: `component:${id}${design}`, deviceLookup } : null;
  }
  if (item.name === 'read_project') {
    // A read of the site's own code holds that alone (tools.ts): it stands in only for another such read, never a summary.
    if (Array.isArray(args.sections) && args.sections.includes('siteCode')) return { ...base, target: 'project:siteCode', extras: [] };
    // An index without a summary cannot supersede the page list. A mixed read can still contain both.
    if (Array.isArray(body?.catalogue) && !Array.isArray(body.pages)) {
      if (Number.isSafeInteger(body.offset) && Number.isSafeInteger(body.total))
        return {
          ...base,
          target: 'project:theme-index:' + JSON.stringify([body.offset, body.nextOffset, body.total]),
          extras: [],
          pagedEvidence: true
        };
      return { ...base, target: 'project:theme-index', extras: [] };
    }
    const only = body?.ok === true && Array.isArray(args.sections) && args.sections.length === 1 ? args.sections[0] : undefined;
    if (Array.isArray(body?.installedComponents) && !Array.isArray(body.pages))
      return { ...base, target: 'project:installed', extras: [], deviceLookup: only === 'components' };
    if (Array.isArray(body?.tokens) && !Array.isArray(body.pages))
      return {
        ...base,
        target: `project:tokens:${Number(args.offset ?? 0)}:${body.nextOffset ?? 'end'}`,
        extras: [],
        deviceLookup: only === 'tokens'
      };
    // The icon names are read alone as well: they stand in only for another read of them.
    if (Array.isArray(args.sections) && args.sections.includes('icons')) return { ...base, target: 'project:icons', extras: [] };
    // The site's visitor wording is read alone too, by language: a read of one language never stands in for another's.
    if (Array.isArray(args.sections) && args.sections.includes('visitorText'))
      return {
        ...base,
        target: `project:visitorText:${typeof args.language === 'string' ? args.language.toLowerCase() : ''}:${Array.isArray(args.keys) ? [...new Set(args.keys)].sort().join(',') : ''}`,
        extras: []
      };
    // Only the same slice of the same page search may take its place.
    if (Array.isArray(args.sections) && args.sections.includes('pageIndex'))
      return { ...base, target: `project:pageIndex:${JSON.stringify([args.pageQuery ?? '', args.offset ?? 0])}`, extras: [] };
    for (const section of THEME_SECTIONS)
      if (Array.isArray(args.sections) && args.sections.includes(section))
        return { ...base, target: `project:${section}:${Number(args.offset ?? 0)}`, extras: [] };
    // The old addresses are read alone, a part at a time: a part stands in only for a read of the same part.
    if (Array.isArray(args.sections) && args.sections.includes('redirects'))
      return { ...base, target: `project:redirects:${Number(args.offset ?? 0)}`, extras: [] };
    // The to-do list is read alone, a page at a time: a read stands in only for another of the same page.
    // The tasks it returned, from its offset to where the next read would start: a read of fewer never stands in for it.
    if (Array.isArray(args.sections) && args.sections.includes('tasks'))
      return {
        ...base,
        target: `project:tasks:${Number(args.offset ?? 0)}:${Array.isArray(body?.tasks?.items) ? body.tasks.items.length : 0}:${body?.tasks?.nextOffset ?? 'end'}`,
        extras: []
      };
    const extras = PROJECT_EXTRAS.filter((s) => Array.isArray(args.sections) && args.sections.includes(s));
    return { ...base, target: 'project', extras };
  }
  if (item.name === 'read_source') {
    const definitionId = String(body?.definitionId ?? args.definitionId ?? '');
    // A managed component's answer is a one-line note with no source to collapse.
    if (!definitionId || (!partial && typeof body?.source !== 'string')) return null;
    // The lines actually shown. An end before the start (which the tool accepts) does not say what came back: a
    // negative one counts from the end of the file, and a cut result shows an unknown share of what it asked for.
    const start = Number(partial ? (args.startLine ?? 1) : body!.startLine);
    const asked = Number(args.endLine ?? start + 399);
    const shown = body?.source === '' ? 0 : String(body?.source).split('\n').length;
    const end = partial ? (asked < 1 ? Infinity : asked) : start + shown - 1;
    return {
      ...base,
      target: `source:${definitionId}`,
      definitionId,
      lines: [start, end],
      ...(partial ? {} : { hash: String(body!.hash) })
    };
  }
  if (item.name === 'inspect_element') {
    const owner = args.owner ?? body?.owner;
    if (!owner?.id || !args.nodeId) return null;
    // One field read a part at a time: each part is its own read, never made out of date by the next part or another field.
    const field =
      args.prop !== undefined
        ? `:field:${JSON.stringify([args.prop, args.itemId ?? null, args.field ?? null, Number(args.offset ?? 0)])}`
        : '';
    return { ...base, target: `element:${owner.kind}:${owner.id}:${args.nodeId}${field}` };
  }
  if (item.name === 'inspect_layout') {
    const pageId = body?.pageId ?? args.pageId;
    const viewport = body?.viewport ?? args.viewport;
    // A check of chosen elements stays its own read: only a whole-page check, or one of the same elements, replaces it.
    const scope = layoutScope(args.refs);
    // A check in one palette never stands in for one in the other (#2001).
    return pageId && viewport
      ? {
          ...base,
          target: `layout:${pageId}:${viewport}${darkSuffix(body, args)}`,
          pageId: String(pageId),
          ...(scope !== undefined ? { scope } : {})
        }
      : null;
  }
  if (item.name === 'inspect_component') {
    // A component measured with its default content or a placement's, and which window of its cases: a theme
    // component named by its catalogue ID is the same one by its definition ID.
    const id = body?.definitionId ?? args.definitionId ?? args.componentId;
    if (!id) return null;
    // A check that left some of its cases unmeasured never stands in for one that measured them.
    return {
      ...base,
      ...(body?.incomplete === true ? { partial: true } : {}),
      target: `component-check:${componentSample(body, args)}:${id}:${Number(body?.offset ?? args.offset ?? 0)}${darkSuffix(body, args)}`
    };
  }
  if (item.name === 'read_collection_entry' || item.name === 'list_collection_entries') {
    // Each part of a long post, and each page of a list, is its own read: a later part never stands in for an earlier one.
    const collectionId = String(body?.collectionId ?? args.collectionId ?? '');
    const offset = Number(body?.offset ?? args.offset ?? 0);
    if (!collectionId) return null;
    if (item.name === 'list_collection_entries')
      return { ...base, target: `entries:${JSON.stringify([collectionId, offset])}`, collectionId };
    const entryId = String(body?.entryId ?? args.entryId ?? '');
    // One custom field read a part at a time is its own read too, never one of the text.
    const field = body?.field ?? args.field;
    return entryId
      ? {
          ...base,
          target: `entry:${JSON.stringify([collectionId, entryId, offset, ...(typeof field === 'string' ? [field, Number(body?.limit ?? args.limit ?? 0)] : [])])}`,
          postChunk:
            field === undefined &&
            typeof body?.text === 'string' &&
            typeof body.length === 'number' &&
            body.length > body.text.length &&
            (offset > 0 || typeof body.next === 'number'),
          collectionId,
          entryId
        }
      : null;
  }
  if (readsBriefNotes(item.name, args)) {
    // Each page of the notes is its own read; a later read of the same page, or a change to the notes, replaces it.
    return {
      ...base,
      target: `brief-notes:${Number(body?.offset ?? args.offset ?? 0)}`,
      ...(typeof body?.version === 'string' ? { hash: body.version } : {})
    };
  }
  // Additional warning pages are repeatable at a known offset. Never drop the original
  // report or an error, nor let one page stand in for another check.
  if (
    item.name === 'validate_project' &&
    body?.ok === true &&
    body.profile === 'project' &&
    typeof body.launchReview === 'string' &&
    Array.isArray(body.errors) &&
    body.errors.length === 0 &&
    !body.omittedErrors &&
    Array.isArray(body.warnings) &&
    args.list === 'warnings' &&
    Number.isSafeInteger(args.offset) &&
    args.offset > 0 &&
    Object.keys(args).every((key) => ['profile', 'list', 'offset'].includes(key))
  )
    return { ...base, target: 'project:warnings:' + index, pagedEvidence: true };
  if (item.name === 'audit_seo') {
    // The page it was narrowed to as the result names it (a route and its page's ID are one page), the pillar, and
    // which part of each list it showed: each is its own read, never made out of date by a part or a scope it did not show.
    const pageId = body?.scope?.pageId ?? args.pageId ?? null;
    const pillar = body?.scope?.pillar ?? args.pillar ?? null;
    return { ...base, target: `seo-audit:${JSON.stringify([pageId, pillar, Number(args.offset ?? 0), Number(args.linkOffset ?? 0)])}` };
  }
  if (item.name === 'read_attached_file') {
    // A part of a file the user attached (#1925): only a later read that returned at least the same characters stands in
    // for it. One cut short says nothing certain about what it returned, so it never stands in for another.
    const fileId = String(body?.fileId ?? args.fileId ?? '');
    if (!fileId) return null;
    const from = Number(body?.offset ?? args.offset ?? 0);
    const range: [number, number] = [from, typeof body?.text === 'string' ? from + body.text.length : from];
    return { ...base, ...(typeof body?.text === 'string' ? {} : { partial: true }), target: `attached:${fileId}`, range };
  }
  if (item.name === 'fetch_web_page') {
    // A web page (#3270), kept by the run as it was first read: its first look and each part of it are reads of their own.
    // A result that left its long address out names no page: it is never taken for another's.
    const url = String(body?.url ?? (body ? `#${index}` : args.url) ?? '');
    if (!url) return null;
    const target = `web:${JSON.stringify([url, args.part ? String(args.part) : null])}`;
    // A first look is replaced only by one that shows as many of the page's words.
    if (!args.part) return { ...base, target, range: [0, typeof body?.text === 'string' ? body.text.length : 0] };
    const from = Number(body?.offset ?? args.offset ?? 0);
    return { ...base, target, range: [from, Number(body?.nextOffset ?? body?.total ?? from)] };
  }
  if (item.name === 'map_website') {
    // A site's map (#3282), kept by the run: only a later result of the same view of it, from the same offset, stands in.
    const exclude = Array.isArray(args.exclude) ? [...args.exclude].map(String).sort() : [];
    const from = Number(body?.offset ?? args.offset ?? 0);
    const rows = Array.isArray(body?.pages) ? body.pages.length : 0;
    // The pages it showed: only a later result that shows at least those stands in for it.
    return {
      ...base,
      target: `map:${JSON.stringify([String(body?.origin ?? args.url ?? ''), exclude, Number(args.limit ?? 0), from])}`,
      range: [from, from + rows]
    };
  }
  if (item.name === 'audit_performance') {
    // The page it was narrowed to, the part it showed, and the measurement it read: a newer export is a new read.
    const route = body?.scope?.route ?? args.route ?? null;
    return { ...base, target: `performance:${JSON.stringify([route, Number(args.offset ?? 0), body?.measuredAt ?? null])}` };
  }
  return null;
}

/** A check measured in a dark palette, as the result names it or, for one that could not run, as it was asked (#2001). */
const darkSuffix = (body: ParsedJson | null, args: ParsedJson) => ((body?.scheme ?? args.scheme) === 'dark' ? ':dark' : '');

/** Whose content an inspect_component result was measured with: the defaults, or one placement's. */
function componentSample(body: ParsedJson | null, args: ParsedJson): string {
  const p = body?.placement ?? (args.owner && args.nodeId ? { owner: args.owner, nodeId: args.nodeId } : null);
  return p?.owner ? `${p.owner.kind}:${p.owner.id}:${p.nodeId}` : 'defaults';
}

/** Whether a later read shows everything an earlier one did, at least as recently. */
function replaces(newer: ReadInfo, older: ReadInfo): boolean {
  if (newer.index <= older.index || newer.target !== older.target || (newer.partial && !older.partial)) return false;
  if (newer.name === 'read_project') return older.extras!.every((s) => newer.extras!.includes(s));
  // A check of some elements never stands in for one of the page, nor of other elements.
  if (newer.name === 'inspect_layout' && newer.scope !== undefined) return newer.scope === older.scope;
  // A part of an attached file is replaced only by one that returned all of its characters.
  if (newer.name === 'read_attached_file')
    return !newer.partial && newer.range![0] <= older.range![0] && newer.range![1] >= older.range![1];
  if ((newer.name === 'fetch_web_page' || newer.name === 'map_website') && newer.range && older.range)
    return !newer.partial && newer.range[0] <= older.range[0] && newer.range[1] >= older.range[1];
  // Only a complete read is known to show every line it covers.
  if (newer.name === 'read_source') return !newer.partial && newer.lines![0] <= older.lines![0] && newer.lines![1] >= older.lines![1];
  return true;
}

/**
 * The one line that stands in for a read once it is collapsed, as its result's `superseded` field. A page keeps its
 * section IDs, so the model can still address them.
 */
export function tombstoneFor(read: Pick<ReadInfo, 'name'>, content: string, args: ParsedJson): string {
  const body = parse(content);
  const rev = body?.revision !== undefined ? ` at rev ${body.revision}` : '';
  if (read.name === 'read_page') {
    const id = body?.owner?.id ?? body?.id ?? args.pageId;
    const title = body?.title ? ` "${String(body.title).slice(0, 40)}"` : '';
    const list = Array.isArray(body?.sections) ? body!.sections : body?.node ? [body.node] : [];
    const sections = list
      .slice(0, 12)
      .map((s: Record<string, unknown>) => `${s.id} ${s.componentId ?? s.kind ?? ''}`.trim())
      .join(', ');
    const more = list.length > 12 ? `, and ${list.length - 12} more` : '';
    return `read_page ${id}${title}${rev}.${sections ? ` Sections: ${sections}${more}.` : ''} Read it again before relying on its content.`;
  }
  if (readsBriefNotes(read.name, args))
    return `update_project_brief read_notes from offset ${Number(body?.offset ?? args.offset ?? 0)}${rev}. Read the notes again before copying find from them.`;
  if (read.name === 'read_component') {
    if (Array.isArray(args.componentIds)) {
      const ids = args.componentIds.slice(0, 8).map((i) => String(i).slice(0, 80));
      const pack = typeof args.packId === 'string' ? ` packId ${args.packId.slice(0, 40)}` : '';
      return `read_component componentIds ${ids.join(', ')}${pack}. Read them again if you need them.`;
    }
    const part = typeof args.section === 'string' ? ` (${args.section} from ${Number(args.offset ?? 0)})` : '';
    const placement = typeof args.placement === 'string' ? ` and placement ${args.placement.slice(0, 80)}` : '';
    // Named as the read named it: a catalogue component not yet installed is read by its componentId alone.
    const named =
      typeof args.componentId === 'string'
        ? `componentId ${args.componentId}${typeof args.packId === 'string' ? ` packId ${args.packId.slice(0, 40)}` : ''}`
        : `definitionId ${args.definitionId ?? body?.definitionId}`;
    return `read_component ${named}${args.structure ? ` with structure${part}${placement}` : ''}. Read it again if you need it.`;
  }
  // The hash is left out: only a fresh read gives one a patch can use.
  if (read.name === 'read_source') {
    const lines = typeof body?.source === 'string' ? ` lines ${body.startLine}–${body.endLine} of ${body.totalLines}` : '';
    return `read_source ${body?.definitionId ?? args.definitionId}${lines}. Read it again for the current source and hash.`;
  }
  if (read.name === 'inspect_element') {
    const owner = args.owner ?? body?.owner;
    return `inspect_element ${args.nodeId} on ${owner?.kind} ${owner?.id}${rev}. Inspect it again before relying on it.`;
  }
  if (read.name === 'read_layout') {
    const list = Array.isArray(body?.sections) ? body!.sections : body?.node ? [body.node] : [];
    const ids = list
      .slice(0, 12)
      .map((n: Record<string, unknown>) => `${n.id} ${n.componentId ?? n.kind ?? ''}`.trim())
      .join(', ');
    return `read_layout ${body?.owner?.kind ?? ''} ${body?.owner?.id ?? ''}${args.nodeId ? ` node ${args.nodeId}` : ''}${rev}${ids ? `: ${ids}${list.length > 12 ? `, and ${list.length - 12} more` : ''}` : ''}. Read it again before relying on it.`;
  }
  if (read.name === 'inspect_layout') {
    const n = Array.isArray(args.refs) ? args.refs.length : 0;
    return `inspect_layout ${body?.pageId ?? args.pageId} ${body?.viewport ?? args.viewport}${darkSuffix(body, args) ? ' in dark mode' : ''}${n ? `, ${n} element${n === 1 ? '' : 's'} only` : ''}. Measure it again if you need it.`;
  }
  if (read.name === 'inspect_component') {
    const sample = componentSample(body, args);
    const offset = Number(body?.offset ?? args.offset ?? 0);
    return `inspect_component ${body?.definitionId ?? args.definitionId ?? args.componentId}${sample === 'defaults' ? '' : ` placed at ${sample}`}${offset ? ` from offset ${offset}` : ''}${darkSuffix(body, args) ? ' in dark mode' : ''}${rev}. Inspect it again if you need it.`;
  }
  if (read.name === 'read_collection_entry') {
    const at = Number(body?.offset ?? args.offset ?? 0);
    const title = typeof body?.title === 'string' ? ` "${body.title.slice(0, 40)}"` : '';
    const of = typeof body?.length === 'number' ? ` of ${body.length} characters` : '';
    return `read_collection_entry ${String(body?.collectionId ?? args.collectionId).slice(0, 60)}/${String(body?.entryId ?? args.entryId).slice(0, 40)}${title}${at ? ` from offset ${at}` : ''}${of}${rev}. Read this part again before relying on its text or rewriting it.`;
  }
  if (read.name === 'list_collection_entries') {
    const at = Number(body?.offset ?? args.offset ?? 0);
    const total = typeof body?.total === 'number' ? `, ${body.total} entries` : '';
    return `list_collection_entries ${String(body?.collectionId ?? args.collectionId).slice(0, 60)}${at ? ` from offset ${at}` : ''}${total}${rev}. List it again for the current entries.`;
  }
  if (read.name === 'read_attached_file') {
    const at = Number(body?.offset ?? args.offset ?? 0);
    const end = typeof body?.text === 'string' ? at + body.text.length : at;
    const of = typeof body?.chars === 'number' ? ` of ${body.chars}` : '';
    const name = typeof body?.name === 'string' ? ` "${body.name.slice(0, 60)}"` : '';
    return `read_attached_file${name} (fileId ${String(body?.fileId ?? args.fileId).slice(0, 40)}), characters ${at}–${end}${of}. Read this part again (offset ${at}) before relying on its text.`;
  }
  if (read.name === 'map_website')
    return `map_website ${String(args.url).slice(0, 2048)} from offset ${Number(body?.offset ?? args.offset ?? 0)}. Map it again the same way before relying on it.`;
  if (read.name === 'fetch_web_page') {
    const part = args.part ? `, ${String(args.part)} from offset ${Number(body?.offset ?? args.offset ?? 0)}` : '';
    return `fetch_web_page ${String(body?.url ?? args.url).slice(0, 2048)}${part}. Fetch it again the same way before relying on it.`;
  }
  if (read.name === 'audit_seo') {
    // A page the model named that no result confirmed is shown as far as a line allows.
    const scope = [String(body?.scope?.pageId ?? args.pageId ?? 'site').slice(0, 80), body?.scope?.pillar ?? args.pillar]
      .filter(Boolean)
      .join(' ');
    const offset = Number(args.offset ?? 0);
    const linkOffset = Number(args.linkOffset ?? 0);
    // What it found, so the model knows what it saw without the findings themselves.
    const n = (v: unknown, one: string, many = `${one}s`) => `${Number(v ?? 0)} ${Number(v ?? 0) === 1 ? one : many}`;
    const counts =
      body?.counts && typeof body.counts === 'object'
        ? ` ${n(body.total, 'finding')} (${n(body.counts.error, 'error')}, ${n(body.counts.warning, 'warning')}, ${n(body.counts.info, 'info', 'info')})`
        : '';
    const orphans = Number(body?.links?.orphans ?? (body?.links?.orphan ? 1 : 0));
    return `audit_seo ${scope}${offset ? ` from offset ${offset}` : ''}${linkOffset ? ` from linkOffset ${linkOffset}` : ''}${rev}.${counts}${counts && orphans ? `, ${n(orphans, 'orphan page')}` : ''}${counts ? '.' : ''} Audit again for details.`;
  }
  if (read.name === 'audit_performance') {
    const scope = String(body?.scope?.route ?? args.route ?? 'site').slice(0, 80);
    const offset = Number(args.offset ?? 0);
    const n = (v: unknown, one: string, many = `${one}s`) => `${Number(v ?? 0)} ${Number(v ?? 0) === 1 ? one : many}`;
    if (body?.status === 'not_measured')
      return `audit_performance ${scope}${rev}: nothing measured yet; the user has to export the website first.`;
    const counts =
      body?.counts && typeof body.counts === 'object'
        ? ` ${n(body.counts.warning, 'warning')}, ${n(body.counts.info, 'note')}.`
        : typeof body?.total === 'number'
          ? ` ${n(body.total, 'finding')}.`
          : '';
    return `audit_performance ${scope}${offset ? ` from offset ${offset}` : ''}${rev}, measured at revision ${String(body?.measuredRevision ?? '?')}${body?.stale ? ' (changed since)' : ''}.${counts} Audit again for details.`;
  }
  if (read.name === 'validate_project')
    return (
      'validate_project' +
      rev +
      ' project warnings at offset ' +
      Number(args.offset) +
      '. Read that list again before reporting individual findings.'
    );
  if (read.name === 'read_project' && Array.isArray(body?.tokens) && !body.pages && Number.isSafeInteger(body.offset))
    return 'read_project' + rev + ' (tokens). Read this part again with offset ' + Number(body.offset) + '.';
  if (read.name === 'read_project' && Array.isArray(body?.catalogue) && Number.isSafeInteger(body.offset))
    return 'read_project' + rev + ' (theme catalog). Read this part again with offset ' + Number(body.offset) + '.';
  if (read.name === 'read_project' && body?.tasks && typeof body.tasks === 'object') {
    // How much of the list it read, never what a task says.
    const t = body.tasks as Record<string, unknown>;
    const at = Number(t.offset ?? 0);
    const shown = Array.isArray(t.items) ? t.items.length : 0;
    return `read_project (tasks)${rev}: tasks ${shown ? `${at + 1}–${at + shown}` : 'none'} of ${Number(t.total ?? 0)}, ${Number(t.open ?? 0)} open.${t.nextOffset !== undefined ? ` The next read starts at offset ${Number(t.nextOffset)}.` : ''} Read it again (offset ${at}) for their details.`;
  }
  const pages = Array.isArray(body?.pages) ? body!.pages : [];
  const list = pages
    .slice(0, 12)
    .map((p: Record<string, unknown>) => `${p.id} ${p.route ?? ''}`.trim())
    .join(', ');
  const more = pages.length > 12 ? `, and ${pages.length - 12} more` : '';
  return `read_project${rev}${args.sections?.length ? ` (${args.sections.join(', ')})` : ''}.${list ? ` Pages: ${list}${more}.` : ''} Read it again if you need it.`;
}

export interface BudgetResult {
  estimate: number;
  /** Input tokens the model can take while leaving room to answer. */
  available: number;
  tombstoned: number;
  /** Too large for a useful answer to fit, after collapsing everything that is safe to collapse. */
  overflow: boolean;
  /** Output budget for this request: never more than what is left in the window. */
  maxOutputTokens: number;
}

/**
 * Leave a result's picture out (#3273), in place, its result saying why in its `picture` field: the tokens it saves.
 * The rest of the result, its measured design, stays as it is.
 */
export function dropPicture(item: CanonicalItem, why: string): number {
  if (item.kind !== 'tool_result' || !item.image) return 0;
  const before = itemTokens(item);
  delete item.image;
  const body = parse(item.content);
  if (body && body.picture && typeof body.picture === 'object')
    item.content = JSON.stringify({ ...body, picture: { attached: false, why } });
  return before - itemTokens(item);
}

/** A picture a later one replaced, as its result says once it is left out. */
export const PICTURE_REPLACED = 'A later picture replaced this one: work from the measured design.';
/** A picture left out so the request fits, as its result says. */
export const PICTURE_TOO_LARGE = 'Left out so the request fits the context window: work from the measured design.';
/** A picture the provider would not take, as its result says once it is left out. */
export const PICTURE_REFUSED = 'The AI provider would not take the picture: work from the measured design.';

/**
 * Every picture results carry left out (#3273), after the provider refused a request as too long or would not take a
 * picture: whether there was one to leave out, so the same step can be asked again without them.
 */
export function dropPictures(items: CanonicalItem[], why = PICTURE_TOO_LARGE): boolean {
  let dropped = false;
  for (const it of items) if (dropPicture(it, why) > 0) dropped = true;
  return dropped;
}

/** Older, repeatable lookups can make room for one more step in a small window. */
function canRereadPart(read: ReadInfo, device = false): boolean {
  return (
    read.name === 'read_attached_file' ||
    read.name === 'fetch_web_page' ||
    read.name === 'map_website' ||
    !!read.postChunk ||
    !!read.pagedEvidence ||
    (device && !!read.deviceLookup)
  );
}

/** Collapse what is safe to collapse, in place, and report where the request stands against the window. */
export function applyContextBudget(
  items: CanonicalItem[],
  opts: {
    system: string;
    tools: ToolDefinition[];
    capabilities: Pick<ModelCapabilities, 'contextWindowTokens' | 'maxOutputTokens'> &
      Partial<Pick<ModelCapabilities, 'toolCalling' | 'sharedSchemas'>>;
    isMutation: (toolName: string) => boolean;
    /** A call's arguments as its tool read them, where that differs from the text the model sent. */
    argumentsOf?: (call: { name: string; arguments: string }) => string;
    /** The project's revision now. Some changes (links connected when a page is created) are not a tool's result. */
    revision?: number;
    /**
     * Whether older parts of long reads may go when the request would not fit otherwise (default true). A run first sheds
     * its earlier conversation, which can be summarised, and only then the parts, which the model has to read again.
     */
    evictParts?: boolean;
    /** A local editor and a teacher using the same window can also reread standalone design lists. */
    device?: boolean;
    /** Whether the model's earlier turns are counted with the provider data they are replayed with (default true): estimateRequestTokens. */
    replay?: boolean;
  }
): BudgetResult {
  const { contextWindowTokens: window, maxOutputTokens } = opts.capabilities;
  const available = window - Math.min(maxOutputTokens, Math.floor(window / 4));
  let estimate = estimateRequestTokens(
    opts.system,
    opts.tools,
    items,
    opts.capabilities.toolCalling === 'constrained-json',
    !!opts.capabilities.sharedSchemas,
    opts.replay ?? true
  );
  let tombstoned = 0;
  // Only the latest picture goes with the request (#3273): an earlier one is left out, its result saying so.
  const pictured = items.filter((it) => it.kind === 'tool_result' && !!it.image);
  for (const it of pictured.slice(0, -1)) estimate -= dropPicture(it, PICTURE_REPLACED);

  if (estimate > available * SOFT_LIMIT) {
    const argsByCall = new Map<string, ParsedJson>();
    const assistants: number[] = [];
    items.forEach((it, i) => {
      if (it.kind !== 'assistant') return;
      assistants.push(i);
      for (const c of it.toolCalls) argsByCall.set(c.id, parse(opts.argumentsOf?.(c) ?? c.arguments) ?? {});
    });
    // Results of the latest turns are still being worked from (the very latest have not been read yet).
    const protectedFrom = assistants.length ? assistants[Math.max(0, assistants.length - PROTECTED_TURNS)] : 0;
    const reads: ReadInfo[] = [];
    let lastMutation = -1;
    const changes: Array<{ index: number; text: string }> = [];
    /** Each post a write landed on, as its result names it: never words in a post that happen to name another. */
    const entryWrites: Array<{ index: number; collectionId: string; entryId: string }> = [];
    /** Each collection whose order, or one of whose terms, a change set (#1953), as its result names it. */
    const collectionWrites: Array<{ index: number; collectionId: string; kind: 'order' | 'term' }> = [];
    /** The version of the notes each brief result gives: a read's, or the one a change of them left. */
    const noteVersions: Array<{ index: number; version: string }> = [];
    items.forEach((it, i) => {
      if (it.kind !== 'tool_result') return;
      if (!it.isError && opts.isMutation(it.name) && !readsBriefNotes(it.name, argsByCall.get(it.callId))) {
        lastMutation = i;
        changes.push({ index: i, text: `${JSON.stringify(argsByCall.get(it.callId) ?? {})} ${it.content}` });
        const written = it.name === 'upsert_collection_entry' ? parse(it.content) : null;
        if (written?.ok === true && typeof written.collectionId === 'string' && typeof written.entryId === 'string')
          entryWrites.push({ index: i, collectionId: written.collectionId, entryId: written.entryId });
        const kind = it.name === 'reorder_collection_entries' ? 'order' : it.name === 'update_collection_term' ? 'term' : null;
        const changed = kind ? parse(it.content) : null;
        if (kind && changed?.ok === true && typeof changed.collectionId === 'string')
          collectionWrites.push({ index: i, collectionId: changed.collectionId, kind });
      }
      if (!it.isError && it.name === 'update_project_brief') {
        const version = parse(it.content)?.version;
        if (typeof version === 'string') noteVersions.push({ index: i, version });
      }
      const read = describeRead(it, i, argsByCall.get(it.callId) ?? {});
      if (read) reads.push(read);
    });
    const collapse = (r: ReadInfo) => {
      const it = items[r.index] as Extract<CanonicalItem, { kind: 'tool_result' }>;
      // Still a result like any other: it worked, at the revision it was read at.
      const text = tombstoneFor(r, it.content, argsByCall.get(it.callId) ?? {}).replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');
      const line = JSON.stringify({ ok: true, revision: r.revision ?? opts.revision ?? 0, [SUPERSEDED]: text });
      if (line.length >= it.content.length) return;
      estimate -= estimateTokens(it.content) - estimateTokens(line);
      it.content = line;
      tombstoned++;
    };
    const collapsed = new Set<ReadInfo>();
    for (const r of reads) {
      if (r.index >= protectedFrom) continue;
      if (reads.some((n) => replaces(n, r))) {
        collapse(r);
        collapsed.add(r);
      }
    }
    /** Made out of date by a later change: what it reports may no longer be true. */
    const stale = (r: ReadInfo): boolean => {
      const changedAfter = (id: string) => changes.some((c) => c.index > r.index && c.text.includes(id));
      if (r.name === 'read_page') return changedAfter(r.pageId!);
      // A page of the notes, once a later read or change of them gives another version: nothing else changes them.
      if (r.target.startsWith('brief-notes:')) return noteVersions.some((v) => v.index > r.index && v.version !== r.hash);
      // A post goes out of date when a later write lands on it, and a list of a collection when one lands on any of its posts.
      // So does a post's read when one of its collection's terms is renamed or removed (it names its terms), and a list
      // when its collection is reordered.
      const collectionChanged = (kind: 'order' | 'term') =>
        collectionWrites.some((w) => w.index > r.index && w.collectionId === r.collectionId && w.kind === kind);
      if (r.name === 'read_collection_entry')
        return (
          entryWrites.some((w) => w.index > r.index && w.collectionId === r.collectionId && w.entryId === r.entryId) ||
          collectionChanged('term')
        );
      if (r.name === 'list_collection_entries')
        return entryWrites.some((w) => w.index > r.index && w.collectionId === r.collectionId) || collectionChanged('order');
      // A patch names its component; a later read with another hash shows a change made some other way.
      if (r.name === 'read_source')
        return (
          changedAfter(r.definitionId!) ||
          (!!r.hash && reads.some((n) => n.index > r.index && n.target === r.target && !!n.hash && n.hash !== r.hash))
        );
      // A measurement, an element's props, an audit and the project summary all describe the revision they were read at:
      // only a change that moved it (whether or not a tool made it) makes them stale.
      if (
        r.name !== 'inspect_element' &&
        r.name !== 'inspect_layout' &&
        r.name !== 'inspect_component' &&
        r.name !== 'read_project' &&
        r.name !== 'audit_seo' &&
        r.name !== 'audit_performance' &&
        r.name !== 'read_layout'
      )
        return false;
      return r.revision !== undefined && opts.revision !== undefined ? r.revision < opts.revision : r.index < lastMutation;
    };
    if (estimate > available * HARD_LIMIT) {
      for (const r of reads) {
        if (collapsed.has(r) || r.index >= protectedFrom || estimate <= available * HARD_LIMIT) continue;
        if (stale(r)) {
          collapse(r);
          collapsed.add(r);
        }
      }
      // A contract or a source does not go stale by itself (a change that removes one need not name it), so it
      // is only given up after the reads it was used with, once anything has changed.
      for (const r of reads) {
        if (collapsed.has(r) || r.index >= protectedFrom || estimate <= available * HARD_LIMIT) continue;
        if ((r.name === 'read_component' || r.name === 'read_source') && r.index < lastMutation) collapse(r);
      }
      // The model may need several parts of a post, file or web page at once. Keep every part that fits.
      // Only when the next step would fail, give up older parts it can read again (#1925).
      for (const r of reads) {
        if (
          opts.evictParts === false ||
          collapsed.has(r) ||
          r.index >= protectedFrom ||
          window - estimate >= Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens)
        )
          continue;
        if (canRereadPart(r, opts.device)) {
          collapse(r);
          collapsed.add(r);
        }
      }
    }
  }
  // The latest picture goes before the request is said not to fit: its result's design is still there to work from.
  const latest = pictured.at(-1);
  if (latest && window - estimate < Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens)) estimate -= dropPicture(latest, PICTURE_TOO_LARGE);
  // The compaction target leaves generous room; the hard limit is whether a useful answer still fits at all.
  const room = window - estimate;
  return {
    estimate,
    available,
    tombstoned,
    overflow: room < Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens),
    maxOutputTokens: Math.max(1, Math.min(maxOutputTokens, room))
  };
}

/**
 * After the provider refused a request as too long, by its own count: the oldest part of a file, page or post outside the
 * latest turns, collapsed as the budget collapses one, so the request can be asked again smaller (#1925). False when
 * there is none left to give up.
 */
export function collapseOldestPart(items: CanonicalItem[], revision?: number, device = false): boolean {
  const argsByCall = new Map<string, ParsedJson>();
  const assistants: number[] = [];
  items.forEach((it, i) => {
    if (it.kind !== 'assistant') return;
    assistants.push(i);
    for (const c of it.toolCalls) argsByCall.set(c.id, parse(c.arguments) ?? {});
  });
  const protectedFrom = assistants.length ? assistants[Math.max(0, assistants.length - PROTECTED_TURNS)] : 0;
  for (let i = 0; i < protectedFrom; i++) {
    const it = items[i];
    if (it.kind !== 'tool_result') continue;
    const args = argsByCall.get(it.callId) ?? {};
    const read = describeRead(it, i, args);
    if (!read || !canRereadPart(read, device)) continue;
    const text = tombstoneFor(read, it.content, args).replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');
    const line = JSON.stringify({ ok: true, revision: read.revision ?? revision ?? 0, [SUPERSEDED]: text });
    if (line.length >= it.content.length) continue;
    it.content = line;
    return true;
  }
  return false;
}

/** Room for a request's reads and edits as well as its first reply: the window the local default profile assumes. */
export const WORKING_WINDOW_TOKENS = 32_768;

export interface ContextVerdict {
  /**
   * setup: even a new conversation holding only this message cannot fit, so the model needs a larger context.
   * conversation: the earlier messages are what no longer fit, so a new conversation helps.
   * run: this request's own reads and results filled the window.
   * unclear: the window is unknown and the request held earlier messages, so either could be the cause.
   */
  kind: 'setup' | 'conversation' | 'run' | 'unclear';
  /** A request with only this message and room for a short reply, rounded up to the next 1,024 tokens. */
  minimumTokens: number;
  /** A size to load the model with, so a request has room to work as well as to answer. */
  recommendedTokens: number;
  /** The minimum comes from the app's estimate, not from the server's count of exactly that request. */
  estimated: boolean;
}

/**
 * Why a request does not fit the model's window, and what would make it fit. `current` is this request's own
 * message: everything before it in `items` was replayed from the conversation, and everything after it is this run's
 * own work. The server's count of the whole request, when its error gave one, scales the estimate of each part; how
 * the count splits between them is still an estimate.
 */
export function contextVerdict(o: {
  system: string;
  tools: ToolDefinition[];
  items: CanonicalItem[];
  current: CanonicalItem;
  windowTokens?: number;
  maxOutputTokens: number;
  reported?: ContextOverflow;
  rejected: boolean;
  constrained?: boolean;
  shared?: boolean;
}): ContextVerdict {
  const at = Math.max(0, o.items.indexOf(o.current));
  const whole = estimateRequestTokens(o.system, o.tools, o.items, o.constrained, o.shared);
  const counted = o.reported?.promptTokens;
  const scale = counted && whole > 0 ? counted / whole : 1;
  const reply = Math.min(MIN_OUTPUT_TOKENS, o.maxOutputTokens);
  const size = (items: CanonicalItem[]) =>
    Math.ceil(estimateRequestTokens(o.system, o.tools, items, o.constrained, o.shared) * scale) + reply;
  const history = at > 0;
  // The request that was measured or refused held nothing but this message.
  const onlyThisMessage = !history && o.items.length === 1;
  let fresh = size([o.current]);
  const thisRun = size(o.items.slice(at));
  const window = o.windowTokens;
  // Refused with no count from the server, a request holding only this message still proves it does not fit.
  if (o.rejected && onlyThisMessage && !counted && window) fresh = Math.max(fresh, window + reply);
  const kind: ContextVerdict['kind'] = !window
    ? o.rejected && onlyThisMessage
      ? 'setup'
      : 'unclear'
    : fresh > window
      ? 'setup'
      : thisRun > window || !history
        ? 'run'
        : 'conversation';
  const minimumTokens = Math.ceil(fresh / 1024) * 1024;
  return {
    kind,
    minimumTokens,
    recommendedTokens: Math.max(WORKING_WINDOW_TOKENS, 2 ** Math.ceil(Math.log2(minimumTokens))),
    estimated: !(counted && onlyThisMessage)
  };
}
