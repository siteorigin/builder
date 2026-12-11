/**
 * Adopting a design variation (#5177): a conversation branch's whole design, or the styles, sections and pages the
 * author picks of it, applied to the site on the canvas as one History step of the conversation open in the chat, whose
 * branch it moves as any of its saves does. Every other branch, the one adopted from included, keeps its head.
 *
 * A review (reviewVariation) compares the site now with the branch's head, so it lists what applying would change, and
 * stamps what it compared; adopting (adoptVariation) refuses as stale once any of that has moved on. The branch's design
 * is read from History's blob store (designStateSite) and the change worked out by engine/adopt-variation.ts, then
 * checked as a restore from a saved version is (restoreVersionItem): nothing it would break, and every medium it brings
 * still in the project folder. ProjectSession delegates each of these to the function of the same name here.
 */
import type { ProjectState, TokenDef } from '@shared/types';
import type { DesignSide } from '@engine/design-diff';
import { diffDesign } from '@engine/design-diff';
import { adoptPicked, adoptWhole, carriedOverEdits, wholeOnlyChanges, withDarkPalette } from '@engine/adopt-variation';
import { variationSides } from '@engine/variation-sides';
import { EngineError } from '@engine/tree';
import { newAuthorReferencesProblem } from '@shared/authors';
import { sameValue } from '@shared/same';
import {
  listedStyleChanges,
  MAX_PICKED,
  VARIATION_STALE,
  offeredPick,
  type AdoptVariationResult,
  type VariationCarried,
  type VariationReview,
  type VariationSelection,
  type VariationSides,
  type VariationStamp
} from '@shared/variation-adopt';
import type { DesignDiff } from '@shared/design-diff';
import { getTheme, themePinProblem } from '@catalogue/index';
import { presetById } from '@shared/element-presets';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@pipeline/content-mode';
import { introducedDiagnostics, refusalText } from '@pipeline/validate';
import { missingSectionLinks, type SectionLinkIssue } from '@generator/checks';
import { branchOf, CONVERSATION_ID, type Manifest } from './design-state';
import type { HistoryFile } from './session-types';
import { BRANCH_STATE_DAMAGED, BRANCH_STATE_GONE, type BranchesHost } from './session-branches';
import type { SavedVersionsHost } from './session-saved-versions';
import { DiskConflictError, LOCK_UNCHECKED } from './session-shared';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { stateToDocs } from './documents';
import { foldName } from './snapshot-inventory';
import { isMissing } from './stable-read';
import { safeJoinLooking, sha } from './fsutil';

/** What adopting needs of the project session: ProjectSession itself, as its delegates hand it over. */
export type AdoptHost = Pick<
  BranchesHost,
  'dir' | 'history' | 'branchOwner' | 'branchWanted' | 'unsettled' | 'getBlob' | 'serialize' | 'designStateSite' | 'loadProblem'
> &
  Pick<
    SavedVersionsHost,
    'activeRun' | 'revision' | 'state' | 'writeBlocked' | 'savingProblems' | 'unloadedEdit' | 'persist' | 'diskConflict'
  >;

const STALE: AdoptVariationResult = { ok: false, stale: true, message: VARIATION_STALE };
/**
 * Said when the site holds another conversation's design than the one open in the chat (#5170: a request running in
 * the other keeps it there), so nothing applied now would land on the open conversation's design.
 */
export const CANVAS_ELSEWHERE = 'The canvas holds another conversation’s design while the AI works on it. Try again once it has finished.';
/** Said when the chat has opened another conversation since the stage was drawn. */
export const CHAT_MOVED = 'Another conversation is open in the chat now, so nothing was compared.';
/** Whether the site holds conversation `id`'s design, and the chat has it open (#5170): saves go to its branch. */
const holds = (session: AdoptHost, id: string) => session.branchOwner === id && session.branchWanted === id;
/** A design state's reference: the SHA-256 of its manifest. */
const STATE_REF = /^[0-9a-f]{64}$/;
const quoted = (s: string) => `“${s}”`;
const shortName = (name: string) => (name.length > 50 ? `${name.slice(0, 49).trimEnd()}…` : name);

/** Said for a design that can't be read, as adopting says it. */
function unreadable(message: string): string {
  return message === BRANCH_STATE_DAMAGED
    ? 'Part of that design is missing or damaged, so it can’t be applied.'
    : message.replace('can’t be shown', 'can’t be applied');
}

/** One side of a comparison, as a site read whole has it: each code component's code by its hash. */
function sideOf(s: ProjectState, themeTokens?: readonly TokenDef[]): DesignSide {
  const sources: Record<string, string> = {};
  for (const d of Object.values(s.components)) if (d.sourcePath) sources[d.id] = sha(d.source ?? '');
  return {
    site: s.site,
    tokens: s.tokens,
    themeLock: s.themeLock,
    pages: s.pages,
    components: s.components,
    ...(Object.keys(sources).length ? { sources } : {}),
    ...(themeTokens ? { themeTokens } : {})
  };
}

/** The theme's own tokens as a state stored them (#5171), so its styles resolve as the branch showed them. */
async function storedThemeTokens(session: AdoptHost, manifest: Manifest): Promise<TokenDef[] | undefined> {
  if (!manifest.theme) return undefined;
  try {
    const list: unknown = JSON.parse(await session.getBlob(manifest.theme));
    return Array.isArray(list) ? (list as TokenDef[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Each conversation branch `from` can be compared through, with the design of it `from` descends from (#5437): its
 * parent, at the design it was forked at, and on through each fork before it that started from the design the one
 * before it started from, or from that fork's head as it then was (`fromHead`): that fork's own base, at its parent.
 * One forked from a reply a fork inherited may have started from an older design than the fork's base, so the walk
 * stops there.
 */
function lineage(h: HistoryFile, from: string): Map<string, string> {
  const out = new Map<string, string>();
  let b = branchOf(h, from);
  while (b?.base && b.parent && b.parent !== from && !out.has(b.parent)) {
    out.set(b.parent, b.base);
    const up = branchOf(h, b.parent);
    if (!up?.base || (up.base !== b.base && !b.fromHead)) break;
    b = up;
  }
  return out;
}

/**
 * The design branches `source` and `into` both started from (#5437), when History records one: the design one descends
 * from of the other's own (lineage), or of a conversation both descend from at the same design. Null otherwise (two
 * branches forked from one parent at different times, say), when only their designs as they are now can be compared.
 */
export function commonBase(h: HistoryFile, source: string, into: string): string | null {
  const s = lineage(h, source);
  const d = lineage(h, into);
  const up = s.get(into) ?? d.get(source);
  if (up) return up;
  // The nearest conversation both descend from, and only at one design of it: from two, a change one side made between
  // them and the other undid would look like no change on that side.
  for (const [id, ref] of s) if (d.has(id)) return d.get(id) === ref ? ref : null;
  return null;
}

/**
 * What applying conversation `conversationId`'s design to the site on the canvas would change (#5177), while
 * conversation `into` is open in the chat: the site now compared with the branch's head, and the stamp adopting from
 * this review must still match. With the design the two started from (commonBase), each change says which branch made
 * it (#5437); one that can't be read leaves the comparison direct. Never writes.
 */
export function reviewVariation(session: AdoptHost, conversationId: string, into: string): Promise<VariationReview> {
  return session.serialize(async (): Promise<VariationReview> => {
    if (!CONVERSATION_ID.test(conversationId) || !CONVERSATION_ID.test(into)) return { ok: false, message: BRANCH_STATE_GONE };
    if (conversationId === into) return { ok: false, message: 'That design is the one on the canvas.' };
    if (session.branchWanted !== into) return { ok: false, message: CHAT_MOVED };
    if (!holds(session, into)) return { ok: false, message: CANVAS_ELSEWHERE };
    const head = branchOf(session.history, conversationId)?.head;
    if (!head) return { ok: false, message: BRANCH_STATE_GONE };
    const read = await branchDesign(session, head);
    if (!read.ok) return { ok: false, message: unreadable(read.message) };
    const canvas = sideOf(session.state);
    const variation = sideOf(read.state, read.themeTokens);
    const diff = diffDesign(canvas, variation);
    const baseRef = commonBase(session.history, conversationId, into);
    const base = baseRef ? await branchDesign(session, baseRef) : null;
    const otherTheme = read.state.site.themeId !== session.state.site.themeId;
    const sides = base?.ok ? sidesOf(base, read, session.state, diff, otherTheme) : undefined;
    // What only the whole design changes, so the list never says there is nothing to apply while the designs differ.
    const wholeOnly = wholeOnlyChanges(session.state, read.state, offeredPick(diff, otherTheme), { themeTokens: read.themeTokens });
    return {
      ok: true,
      stamp: { conversationId, into, head, revision: session.revision },
      diff,
      ...(otherTheme ? { otherTheme: true as const } : {}),
      wholeOnly,
      ...(sides ? { sides } : {})
    };
  }, false);
}

/**
 * Which branch made each change of `diff` (#5437), the canvas (`current`) compared with branch design `read`, from the
 * design both started from (`base`), each side's dark palette as it keeps or would first make one (withDarkPalette).
 * A style of the variation's own that picking alone would be refused for, as it would bring a style changed here
 * (carriedOverEdits, as planAdopt checks it), counts as changed here too: a kind of style ticked whole never takes it.
 */
function sidesOf(
  base: Extract<BranchDesign, { ok: true }>,
  read: Extract<BranchDesign, { ok: true }>,
  current: ProjectState,
  diff: DesignDiff,
  otherTheme: boolean
): VariationSides {
  const [b, s, c] = [base.state, read.state, current].map(withDarkPalette);
  const sides = variationSides(sideOf(b, base.themeTokens), sideOf(s, read.themeTokens), sideOf(c), diff);
  if (otherTheme) return sides;
  // Only a style the variation sets by naming another (a link, or a CSS variable) can bring one along: each other is
  // never picked again here, as the project is copied for each.
  const theme = read.themeTokens ?? getTheme(read.state.site.themeId).tokens;
  const names = (id: string) =>
    /"token"|var\(\s*--so-/i.test(JSON.stringify([tokenSet(read.state, id), theme.find((t) => t.id === id)?.value]) ?? '');
  for (const [id, side] of Object.entries(sides.tokens)) {
    if (side !== 'source' || !names(id)) continue;
    try {
      const r = adoptPicked(current, read.state, { tokens: [id] }, 'that branch', { themeTokens: read.themeTokens });
      if (carriedOverEdits(b, c, s, r.carried.tokens).length) sides.tokens[id] = 'both';
    } catch {
      // One that can't be picked alone is left as the comparison found it: Check says why.
    }
  }
  return sides;
}

/** What a state's styles document sets for style `id`: its own definition, its override and its dark colour. */
function tokenSet(s: ProjectState, id: string) {
  const t = s.tokens;
  const of = (r: unknown) => (r && typeof r === 'object' && Object.hasOwn(r, id) ? (r as Record<string, unknown>)[id] : undefined);
  return { custom: t.custom.find((d) => d.id === id), override: of(t.overrides), dark: of(t.darkOverrides) };
}

/** A stamp as a request may hold one: two conversations' IDs, a design state's reference and a revision. */
export function variationStamp(raw: unknown): VariationStamp | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { conversationId, into, head, revision } = raw as Record<string, unknown>;
  if (typeof conversationId !== 'string' || !CONVERSATION_ID.test(conversationId)) return null;
  if (typeof into !== 'string' || !CONVERSATION_ID.test(into) || into === conversationId) return null;
  if (typeof head !== 'string' || !STATE_REF.test(head)) return null;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null;
  return { conversationId, into, head, revision };
}

/** A selection as a request may hold one: the whole design, or IDs of each kind, none past MAX_PICKED. */
export function variationSelection(raw: unknown): VariationSelection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.whole === true) return { whole: true };
  const ids = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length <= MAX_PICKED && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200);
  const out: VariationSelection = {};
  if (r.tokens !== undefined) {
    if (!ids(r.tokens)) return null;
    out.tokens = [...r.tokens];
  }
  if (r.pages !== undefined) {
    if (!ids(r.pages)) return null;
    out.pages = [...r.pages];
  }
  if (r.colorScheme !== undefined) {
    if (typeof r.colorScheme !== 'boolean') return null;
    if (r.colorScheme) out.colorScheme = true;
  }
  if (r.sections !== undefined) {
    const list = r.sections;
    if (!Array.isArray(list) || list.length > MAX_PICKED) return null;
    const sections: Array<{ pageId: string; sectionId: string }> = [];
    for (const s of list as unknown[]) {
      const { pageId, sectionId } = (s ?? {}) as Record<string, unknown>;
      if (!ids([pageId, sectionId])) return null;
      sections.push({ pageId: pageId as string, sectionId: sectionId as string });
    }
    out.sections = sections;
  }
  return out;
}

/** The files the media library records of `state` name for item `id`: its file, its smaller copies, its edit's source. */
function libraryFiles(state: ProjectState, id: string): string[] {
  const a = state.assets.assets[id];
  return [a.file, ...(a.variants ?? []).map((v) => v.file), a.edit?.source?.file].filter((f): f is string => typeof f === 'string' && !!f);
}

/**
 * The first library item `next` brings, has differently, or `used` names (one picked items use that the site had
 * already), whose file is not in the project folder now as a file of its own, reached with no link on the way: a design
 * state holds documents, never media, so a file deleted since can't come back with it, and a link is never exported.
 */
function missingMedium(dir: string, state: ProjectState, next: ProjectState, used: readonly string[] = []): string | null {
  const check = new Set(used.filter((id) => Object.hasOwn(next.assets.assets, id)));
  for (const [id, rec] of Object.entries(next.assets.assets))
    if (!sameValue(Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined, rec)) check.add(id);
  for (const id of check) {
    for (const file of libraryFiles(next, id)) {
      let found = false;
      try {
        found = !!safeJoinLooking(dir, file).st;
      } catch {
        // Outside the project folder, or through a link out of it.
      }
      if (!found) return next.assets.assets[id].name || file;
    }
  }
  return null;
}

/**
 * Where each link to a section a state's pages render goes nowhere, counted: by the link (which one it is and its
 * target, never its place in a text, which moves as links are added before it) and by each page, entry or archive it
 * shows on that lacks the section. Worked out once per state.
 */
const brokenLinks = new WeakMap<ProjectState, Map<string, number>>();
function brokenLinkPlaces(state: ProjectState): {
  counts: Map<string, number>;
  issues: Array<{ key: string; issue: SectionLinkIssue; on?: string }>;
} {
  const issues: Array<{ key: string; issue: SectionLinkIssue; on?: string }> = [];
  for (const i of missingSectionLinks(state)) {
    // Its key says which rendered link it is; one in a text ends with its place there, which moves as links are added.
    const at = i.inText ? i.key.replace(/:\d+$/, '') : i.key;
    const link = [i.owner.kind, i.owner.id, i.nodeId, at, i.label, i.inText, i.fragment, i.pageId ?? ''];
    const places = [...(i.pages ?? []), ...(i.entries ?? []).map((e) => `entry:${e}`), ...(i.archives ?? []).map((a) => `archive:${a}`)];
    for (const on of places.length ? places : [undefined]) issues.push({ key: JSON.stringify([...link, on ?? '']), issue: i, on });
  }
  const counts = new Map<string, number>();
  for (const { key } of issues) counts.set(key, (counts.get(key) ?? 0) + 1);
  return { counts, issues };
}

/**
 * A link that picked items leave going to a section no longer there, on the pages as they render (a component's own
 * sections included), said as the author would look for it: a picked link to a section a page here lacks, or a section
 * the site's links go to that a picked one takes the place of. Null when there is none.
 */
export function sectionLinkBroken(state: ProjectState, next: ProjectState): string | null {
  let had = brokenLinks.get(state);
  if (!had) brokenLinks.set(state, (had = brokenLinkPlaces(state).counts));
  const seen = new Map<string, number>();
  const found = brokenLinkPlaces(next).issues.find(({ key }) => {
    seen.set(key, (seen.get(key) ?? 0) + 1);
    return seen.get(key)! > (had.get(key) ?? 0);
  });
  if (!found) return null;
  const { issue: i, on } = found;
  const page = (id: string) => quoted(next.pages[id]?.title || 'Untitled page');
  const where =
    i.owner.kind === 'shell'
      ? `the ${i.owner.id === 'header' ? 'header' : 'footer'}`
      : i.owner.kind === 'page'
        ? `the ${page(i.owner.id)} page`
        : i.owner.kind === 'template'
          ? `the ${quoted(next.collections[i.owner.id]?.settings.name ?? 'collection')} layout`
          : 'a collection entry';
  const what = i.label ? `The ${quoted(i.label)} link` : 'A link';
  const target = i.pageId ?? (on && Object.hasOwn(next.pages, on) ? on : undefined);
  const to = target ? `“#${i.fragment}” on the ${page(target)} page` : `“#${i.fragment}”`;
  return `${what} in ${where} would go to ${to}, which would have no section with that ID. Pick the section with that ID as well, or leave out the change that takes it away.`;
}

/**
 * A file a save from `state` to `next` would write anew, write again or remove, named as another file of either is but
 * for its capital letters: on a disk that doesn't tell them apart (macOS, Windows) the two are one file, so writing or
 * removing one writes or removes the other. Every document counts, a code component's source and a page's alike; a pair
 * the site already has that the save leaves as it is never does. Null when there is none.
 */
export function caseOnlyFile(
  state: ProjectState,
  next: ProjectState,
  { before, after }: Docs = { before: stateToDocs(state), after: stateToDocs(next) }
): string | null {
  // As a case-insensitive disk compares names: `ſ` (a long s) is `s` there too.
  const folded = (path: string) => path.split('/').map(foldName).join('/');
  const spelled = new Map<string, string[]>();
  for (const path of new Set([...before.keys(), ...after.keys()])) spelled.set(folded(path), [...(spelled.get(folded(path)) ?? []), path]);
  const touched = [...[...after.keys()].filter((p) => before.get(p) !== after.get(p)), ...[...before.keys()].filter((p) => !after.has(p))];
  for (const path of touched) {
    const other = spelled.get(folded(path))!.find((p) => p !== path);
    if (other === undefined) continue;
    const def = [...Object.values(next.components), ...Object.values(state.components)].find((d) => d.sourcePath === path);
    return def
      ? `the ${quoted(def.name)} component keeps its code in “${path}”, which differs from “${other}” only in capital letters. Rename one of them first.`
      : `the site would save “${path}”, which differs from “${other}” only in capital letters, and a disk that doesn’t tell capitals apart keeps the two as one file.`;
  }
  return null;
}

/** The documents of a site before a save and after it, each serialized once for every check that reads them. */
type Docs = { before: ReadonlyMap<string, string>; after: ReadonlyMap<string, string> };

/**
 * A document a save would write anew in the project folder `dir`, where the folder holds a file or folder on its way
 * named the same but for its capital letters, as the disk folds them (a component's folder left with no component in it, say): a disk that
 * doesn't tell them apart (macOS, Windows) would write it into what is there, under the other name, and the project
 * would not open again. So would a link on its way, which takes it to another folder. Null when there is none.
 */
export function caseOnlyOnDisk(dir: string, written: Iterable<string>): string | null {
  const listed = new Map<string, string[] | null | 'unread'>();
  const names = (folder: string) => {
    if (!listed.has(folder))
      try {
        listed.set(folder, readdirSync(join(dir, folder)));
      } catch (e) {
        // Only a folder that isn't there is taken as empty: one that can't be read may hold anything.
        listed.set(folder, isMissing(e) ? null : 'unread');
      }
    return listed.get(folder)!;
  };
  for (const path of written) {
    let at = '';
    for (const part of path.split('/')) {
      const there = names(at);
      // A folder that isn't there yet: nothing below it is either.
      if (!there) break;
      if (there === 'unread')
        return `the site would save “${path}”, and the project folder’s “${at || '.'}” can’t be read to make sure no file or folder there has its name in other capitals.`;
      // As the disk compares names: `ſ` (a long s) is `s` there too.
      const other = there.find((n) => n !== part && foldName(n) === foldName(part));
      if (other !== undefined) {
        const found = at ? `${at}/${other}` : other;
        return `the site would save “${path}”, and the project folder has “${found}”, which a disk that doesn’t tell capitals apart takes for the same name, so it would be saved there instead. Rename or remove “${found}” first.`;
      }
      if (!there.includes(part)) break;
      at = at ? `${at}/${part}` : part;
      // A link on the way would take it to another folder, where the project would find it under the wrong name. Only
      // the entry on the way is looked at, as itself: a folder another program keeps (OneDrive's) is no link.
      let link: boolean;
      try {
        link = lstatSync(join(dir, at)).isSymbolicLink();
      } catch (e) {
        if (isMissing(e)) break;
        return `the site would save “${path}”, and the project folder’s “${at}” can’t be read to make sure it isn’t a link to somewhere else.`;
      }
      if (link)
        return `the site would save “${path}”, and “${at}” in the project folder is a link to somewhere else, where it would land instead. Remove the link first.`;
    }
  }
  return null;
}

/** Whether two sites are the same, document for document. */
function sameDocs({ before: da, after: db }: Docs): boolean {
  if (da.size !== db.size) return false;
  for (const [path, text] of da) if (db.get(path) !== text) return false;
  return true;
}

/**
 * The first style picked items would bring from variation `source` (`carried`) that was changed here since the two
 * branches started (#5437), and whether ticking the palettes as well (`palettes`, when not yet) would settle it: its
 * dark colour, which turning on a dark palette here with the variation's decides. Null for none, or with no design
 * both started from on record.
 */
async function editedHere(
  session: AdoptHost,
  stamp: VariationStamp,
  source: ProjectState,
  carried: readonly string[],
  palettes: boolean
): Promise<{ id: string; byPalettes: boolean } | null> {
  if (!carried.length) return null;
  const ref = commonBase(session.history, stamp.conversationId, stamp.into);
  const base = ref ? await branchDesign(session, ref) : null;
  if (!base?.ok) return null;
  const [b, c, s] = [base.state, session.state, source].map(withDarkPalette);
  const id = carriedOverEdits(b, c, s, carried, palettes)[0];
  if (!id) return null;
  return { id, byPalettes: !palettes && !carriedOverEdits(b, c, s, [id], true).length };
}

/**
 * Said of style `id`, which picked items would bring from variation `from` over a change made to it here (#5437), with
 * what would let it be taken: ticking it as well, when the list offers it; else ticking the palettes, when they settle
 * it (`byPalettes`); else nothing, and what needs it is left out.
 */
function overwrittenStyle(source: ProjectState, current: ProjectState, id: string, from: string, byPalettes: boolean): string {
  const label = carriedNames(source, source, { components: [], assets: [], tokens: [id] }).styles[0];
  // On another theme, no style can be ticked.
  if (source.site.themeId !== current.site.themeId)
    return `What was picked needs the ${quoted(label)} style as ${quoted(from)} has it, which would undo a change made to it here since the two branched. Styles can’t be picked from a branch on another theme, so leave out what needs it.`;
  const take = listedStyleChanges(diffDesign(sideOf(current), sideOf(source)), id).length
    ? `Tick ${quoted(label)} as well to take it anyway, or leave out what needs it.`
    : byPalettes
      ? `Tick “Palettes” as well to take ${quoted(from)}’s dark colours, ${quoted(label)}’s among them, or leave out what needs it.`
      : `${quoted(label)} has no change listed to tick, so leave out what needs it.`;
  return `What was picked needs the ${quoted(label)} style as ${quoted(from)} has it, which would undo a change made to it here since the two branched. ${take}`;
}

/** What came with the picked items, by the names the author knows them by. */
function carriedNames(
  next: ProjectState,
  source: ProjectState,
  ids: { components: string[]; assets: string[]; tokens: string[]; presets?: string[] }
) {
  const theme = getTheme(source.site.themeId).tokens;
  const tokenLabel = (id: string) => source.tokens.custom.find((t) => t.id === id)?.label ?? theme.find((t) => t.id === id)?.label ?? id;
  const out: VariationCarried = {
    components: ids.components.map((id) => next.components[id]?.name ?? id),
    media: ids.assets.map((id) => next.assets.assets[id]?.name ?? id),
    styles: ids.tokens.map(tokenLabel),
    ...(ids.presets?.length ? { presets: ids.presets.map((id) => presetById(source.tokens, id)?.name ?? id) } : {})
  };
  return out;
}

/**
 * The designs the session last read for a review, a check or an apply (a branch's head, and the design it started from
 * with the one on the canvas, #5437), the latest last: read again once the project moves (a theme installed since reads
 * them otherwise).
 */
const lastRead = new WeakMap<AdoptHost, Array<{ key: string; read: BranchDesign }>>();
const READS_KEPT = 2;

/** A branch's design read whole, with its theme's styles as it stored them (#5171), or why it can't be read. */
type BranchDesign = { ok: true; state: ProjectState; themeTokens?: TokenDef[] } | { ok: false; message: string };

/** The design of the branch whose head is `head`, from History's blob store: one state is never changed once stored. */
async function branchDesign(session: AdoptHost, head: string): Promise<BranchDesign> {
  const key = `${head}:${session.revision}`;
  const kept = (lastRead.get(session) ?? []).filter((r) => r.key.endsWith(`:${session.revision}`));
  const was = kept.find((r) => r.key === key);
  if (was) {
    lastRead.set(session, [...kept.filter((r) => r !== was), was]);
    return was.read;
  }
  const site = await session.designStateSite(head);
  if (!site.ok) return site;
  const read: BranchDesign = { ok: true, state: site.state, themeTokens: await storedThemeTokens(session, site.manifest) };
  lastRead.set(session, [...kept, { key, read }].slice(-READS_KEPT));
  return read;
}

/** What applying would leave, checked, or the answer to give instead (a refusal, stale, or nothing to change). */
type Plan = { next: ProjectState; carried?: VariationCarried; label: string } | AdoptVariationResult;

/**
 * What applying `selection` of the stamped variation, called `title`, would leave, and every check it must pass: the
 * project writable now, the review not moved on from, nothing broken, every medium it uses in the project folder.
 * Writes nothing. Run in the session's queue.
 */
async function planAdopt(session: AdoptHost, stamp: VariationStamp, selection: VariationSelection, title: string): Promise<Plan> {
  const refuse = (message: string): AdoptVariationResult => ({ ok: false, message });
  const blocked = await session.writeBlocked();
  if (blocked) return refuse(blocked.error?.message ?? LOCK_UNCHECKED);
  // The documents hold the AI's provisional work while it runs.
  if (session.activeRun) return refuse('Wait for the AI to finish, then try again.');
  const head = branchOf(session.history, stamp.conversationId)?.head;
  if (stamp.conversationId === stamp.into) return refuse('That design is the one on the canvas.');
  if (stamp.revision !== session.revision || !holds(session, stamp.into) || !head || head !== stamp.head) return STALE;
  const name = shortName(title.trim() || 'that branch');
  if (contentModeOn(session.state)) return refuse(`Applying ${quoted(name)} changes the site’s design. ${CONTENT_MODE_UNLOCK}`);
  const read = await branchDesign(session, head);
  if (!read.ok) return refuse(unreadable(read.message));
  const state = session.state;
  let next: ProjectState;
  let carried: VariationCarried | undefined;
  let used: string[] = [];
  try {
    if (selection.whole) next = adoptWhole(state, read.state);
    else {
      const r = adoptPicked(state, read.state, selection, name, { themeTokens: read.themeTokens });
      // A style that comes with what was picked, unpicked, never undoes a change made to it here since the two branches
      // started (#5437): the review marks that change as this branch's, so it is taken only when ticked.
      const overwritten = await editedHere(session, stamp, read.state, r.carried.tokens, !!selection.colorScheme);
      if (overwritten) return refuse(overwrittenStyle(read.state, state, overwritten.id, name, overwritten.byPalettes));
      next = r.state;
      used = r.used;
      carried = carriedNames(r.state, read.state, r.carried);
    }
  } catch (e) {
    if (e instanceof EngineError) return refuse(e.message);
    throw e;
  }
  const docs: Docs = { before: stateToDocs(state), after: stateToDocs(next) };
  if (sameDocs(docs)) return { ok: true, unchanged: true, revision: session.revision };
  const what = selection.whole ? `${quoted(name)}’s design` : `What was picked from ${quoted(name)}`;
  const pin = themePinProblem(next);
  if (pin) return refuse(pin);
  const casing =
    caseOnlyFile(state, next, docs) ??
    caseOnlyOnDisk(
      session.dir,
      [...docs.after.keys()].filter((p) => !docs.before.has(p))
    );
  if (casing) return refuse(`${what} can’t be applied: ${casing}`);
  // A post crediting an author the directory doesn't have: refused, as an edit is.
  const unnamed = newAuthorReferencesProblem(state, next);
  if (unnamed) return refuse(`${what} can’t be applied: ${unnamed}`);
  // As a conversation's design put on the site is checked (#5170): a project that couldn't be opened again, a synced
  // collection stranded, a component taken away that an API endpoint may import.
  const load = await session.loadProblem(next);
  if (load) return refuse(`${what} can’t be applied: ${load}`);
  // What it brings must still make sense with the site as it is now: refused for anything it would break, as an edit is.
  const introduced = introducedDiagnostics(session.savingProblems(state), session.savingProblems(next));
  if (introduced.length) return refuse(`${what} can’t be applied: ${refusalText(next, introduced)}`);
  if (!selection.whole) {
    const broken = sectionLinkBroken(state, next);
    if (broken) return refuse(broken);
  }
  const missing = missingMedium(session.dir, state, next, used);
  if (missing) return refuse(`${what} can’t be applied: ${quoted(missing)} is no longer in the project folder.`);
  // Those checks read the project as loaded: a document changed on disk and not loaded yet makes them stale.
  const unloaded = await session.unloadedEdit(new Set());
  if (unloaded) return { ...STALE, message: `${unloaded} changed outside the app, so nothing was applied. Try again once it has loaded.` };
  return {
    next,
    ...(carried ? { carried } : {}),
    label: selection.whole ? `Apply ${quoted(name)} design` : `Apply changes from ${quoted(name)}`
  };
}

/**
 * Whether what `selection` names of the stamped variation can be applied now, and what would come with it (#5177): the
 * answer applying would give, with nothing written. The dialog asks as the author ticks, so they see what a pick brings
 * and why one can't be applied before they apply it.
 */
export function checkVariation(
  session: AdoptHost,
  stamp: VariationStamp,
  selection: VariationSelection,
  title: string
): Promise<AdoptVariationResult> {
  return session.serialize(async (): Promise<AdoptVariationResult> => {
    const plan = await planAdopt(session, stamp, selection, title);
    if (!('next' in plan)) return plan;
    return { ok: true, revision: session.revision, ...(plan.carried ? { carried: plan.carried } : {}) };
  }, false);
}

/**
 * Apply what `selection` names of the variation the review stamped `stamp` (#5177), called `title`, to the site on the
 * canvas, as one History step of conversation `stamp.into`'s. Refused, with nothing changed, when the project can't be
 * written now (an AI request at work, Content mode, read-only), when the branch, the site or the open conversation has
 * moved on since the review (`stale`), and when what it would leave breaks anything or lacks a medium.
 */
export function adoptVariation(
  session: AdoptHost,
  stamp: VariationStamp,
  selection: VariationSelection,
  title: string
): Promise<AdoptVariationResult> {
  return session.serialize(async (): Promise<AdoptVariationResult> => {
    const plan = await planAdopt(session, stamp, selection, title);
    if (!('next' in plan)) return plan;
    let entryId: string | undefined;
    try {
      const ev = await session.persist(plan.next, {
        label: plan.label,
        source: 'user',
        // Until it is written, so an edit made outside the app meanwhile still holds it up.
        wholeProject: true,
        // A whole design is put on the site as a conversation's is (#5170): Undo and Redo bring back the synced
        // collections it held, as they were.
        ...(selection.whole ? { restore: true as const } : {}),
        // The open conversation's branch, as the review was made in: never the one adopted from.
        branch: stamp.into
      });
      entryId = ev.entryId;
    } catch (e) {
      if (e instanceof DiskConflictError && !session.unsettled) return { ...STALE, message: session.diskConflict(e).message };
      throw e;
    }
    return { ok: true, revision: session.revision, ...(entryId ? { entryId } : {}), ...(plan.carried ? { carried: plan.carried } : {}) };
  });
}
