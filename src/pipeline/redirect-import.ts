/**
 * Redirects pasted in bulk (Site settings, Redirects, Import redirects, #4551), checked line by line before any is
 * saved: each the way Add redirect checks one (redirectAdd), against the project with the lines before it already
 * added, so two lines for one old address, or lines that would make a loop between them, are told apart. What can be
 * added goes in as one change (one step of the history); each line that can't says why.
 */
import type { ProjectState, SiteRedirect } from '@shared/types';
import { validateOperation, type Op } from '@shared/ops';
import type { ImportLine } from '@shared/redirect-import';
import { isDraftEntry, isScheduledEntry, siteEntries } from '@shared/collections';
import {
  oldAddressNamed,
  oldAddressPath,
  pastedDestination,
  redirectRecords,
  resolveRedirects,
  splitRedirectTarget
} from '@shared/redirects';
import { addressKey, normalizeOldAddress, normalizeRoute } from '@shared/routes';
import { RSS_HREF } from '@shared/rss-files';
import { buildFollowsRedirect, createSectionCheck, sectionNamer } from '@generator/redirect-sections';
import { redirectIndex } from '@engine/apply-helpers';
import { redirectAdd } from '@engine/apply-redirects';
import { isDraftPage } from '@engine/published-state';

/**
 * How each pasted line fares: added, added with something to know (`note`: the website leaves it out for now), added
 * with a section its page does not have or that can't be checked before the build (`section`, #5729), or left out with
 * why (`problem`).
 */
export type ImportRow = { line: number; text: string } & (
  | { from: string; note?: string; section?: ImportSection; problem?: undefined }
  | { problem: string; from?: undefined; note?: undefined; section?: undefined }
);

/**
 * A section an added line sends visitors to that its page does not have (`missing`, with `stops` when the website
 * export stops on it), or that only the build can check.
 */
export type ImportSection = { missing: boolean; stops?: boolean; text: string };

export interface RedirectImportPlan {
  rows: ImportRow[];
  /** The redirects to add, one per line that can be added, in the order they go in (importOrder). */
  ops: Op<'redirect.add'>[];
}

/** The longest an old address or a destination may be, as the operation takes it. */
const LONGEST = 2000;

/** A pasted line that names two addresses. */
type NamedLine = Extract<ImportLine, { problem?: undefined }>;

/** The operation a line asks for. */
const lineOp = (state: ProjectState, l: NamedLine): Op<'redirect.add'> => ({
  type: 'redirect.add',
  from: oldAddressPath(state.site, l.from),
  to: pastedDestination(state.site, l.to),
  ...(l.temporary ? { temporary: true } : {})
});

/** Whether `state` can have what `l` asks for, wherever it sends visitors: its old address, and any query and section. */
function canAdd(state: ProjectState, l: NamedLine): boolean {
  const op = lineOp(state, l);
  if (!validateOperation(op).ok) return false;
  const { query, hash } = splitRedirectTarget(op.to!);
  try {
    const bare = { ...state, site: { ...state.site, redirects: [] } };
    const { from } = redirectAdd(bare, { ...op, to: `/${query}${hash}` }) as { from: string };
    return redirectIndex(state, from) < 0;
  } catch {
    return false;
  }
}

/**
 * `lines` in the order they go in, each given once the one before it is in `working` or left out. It is the paste's
 * order, but a line that goes on through an old address no page could have ("/été/") waits for those that ask for that
 * one, in any capitals, since its address is only kept as it is once it is there (destinationPath). Of the lines for one
 * address, the first that can be added has it. Where lines wait for each other in a ring, one goes in without waiting:
 * one that can't be added anyway, else one that doesn't lead to the next, whose address it names in other capitals.
 * With neither, they go round in a loop, and the line that closes it is given as one (`loops`).
 */
function* importOrder(working: ProjectState, lines: readonly ImportLine[]): Generator<{ l: ImportLine; loops: boolean }, void, void> {
  const fromOf = lines.map((l) => (l.problem === undefined ? normalizeOldAddress(oldAddressPath(working.site, l.from)) : null));
  const named = lines.map((l) =>
    l.problem === undefined ? oldAddressNamed(splitRedirectTarget(pastedDestination(working.site, l.to)).path) : null
  );
  /** The lines still to go in for each old address, by its key (addressKey), in the paste's order. */
  const left = new Map<string, number[]>();
  fromOf.forEach((from, i) => {
    if (from === null) return;
    const key = addressKey(from);
    const there = left.get(key);
    if (there) there.push(i);
    else left.set(key, [i]);
  });
  const fits = new Map<number, boolean>();
  const fit = (i: number): boolean => {
    let can = fits.get(i);
    if (can === undefined) fits.set(i, (can = canAdd(working, lines[i] as NamedLine)));
    return can;
  };
  // As the address it names, or as that is spelled as a page's ("/ANCIEN/" is "/ancien/").
  const leadsTo = (name: string, from: string) => name === from || normalizeRoute(name) === from;
  const placed = new Set<number>();
  for (const i of lines.keys()) {
    if (placed.has(i)) continue;
    // Each waits for the one after it. A list rather than calls within calls: a paste can hold thousands, each on from
    // the last.
    const path = [i];
    const waiting = new Set(path);
    while (path.length) {
      const last = path[path.length - 1];
      const old = named[last];
      const next = old === null ? undefined : left.get(addressKey(old))?.[0];
      if (next !== undefined && !waiting.has(next)) {
        path.push(next);
        waiting.add(next);
        continue;
      }
      let at = path.length - 1;
      let loops = false;
      if (next !== undefined && next !== last) {
        const start = path.indexOf(next);
        const ring = path.slice(start);
        let out = ring.findIndex((j) => !fit(j));
        if (out < 0) out = ring.findIndex((j, n) => !leadsTo(named[j]!, fromOf[ring[(n + 1) % ring.length]]!));
        if (out < 0) loops = true;
        else at = start + out;
      }
      const l = path[at];
      for (const j of path.splice(at)) waiting.delete(j);
      placed.add(l);
      // Always the first left for its address, as only that one is waited for.
      if (fromOf[l] !== null) left.get(addressKey(fromOf[l]))!.shift();
      yield { l: lines[l], loops };
    }
  }
}

/**
 * Checks `lines` against `state`, one at a time: a generator that yields after each line, so a long paste can be
 * checked a slice at a time (planRedirectImport runs it whole). Its value is the plan.
 */
export function* redirectImportSteps(state: ProjectState, lines: readonly ImportLine[]): Generator<void, RedirectImportPlan, void> {
  // The project as each line sees it: the site's redirects with those of the lines before added, and nothing else.
  const working: ProjectState = { ...state, site: { ...state.site, redirects: [...(state.site.redirects ?? [])] } };
  // A destination that is exactly a published page's or entry's address names that one, so the redirect follows it
  // when it moves, as one added with A page or An entry does.
  const pageAt = new Map(Object.values(state.pages).flatMap((p) => (isDraftPage(state, p) ? [] : [[addressKey(p.route), p.id] as const])));
  // One scheduled (#5504) is out of drafts already: named too, so the redirect follows it to wherever it is by its time.
  const entryAt = new Map(siteEntries(state).flatMap((e) => (e.entry.draft !== false ? [] : [[addressKey(e.route), e.entry.id] as const])));
  const rows: ImportRow[] = [];
  const ops: Op<'redirect.add'>[] = [];
  for (const { l, loops } of importOrder(working, lines)) {
    const at = { line: l.line, text: l.text };
    if (l.problem !== undefined) {
      rows.push({ ...at, problem: l.problem });
      yield;
      continue;
    }
    if (loops) {
      const from = normalizeOldAddress(oldAddressPath(state.site, l.from));
      rows.push({
        ...at,
        problem: `Sending ${from} there would make a loop of old addresses that never arrives anywhere. Choose another address.`
      });
      yield;
      continue;
    }
    const candidate = lineOp(state, l);
    if (candidate.from.length > LONGEST || candidate.to!.length > LONGEST) {
      rows.push({ ...at, problem: 'An address on this line is too long.' });
      yield;
      continue;
    }
    const valid = validateOperation(candidate);
    if (!valid.ok) {
      rows.push({ ...at, problem: /most|long|big/i.test(valid.message) ? 'An address on this line is too long.' : valid.message });
      yield;
      continue;
    }
    const before = working.site.redirects;
    try {
      const added = redirectAdd(working, candidate) as { from: string; to?: string; assetId?: string; suffix?: string };
      const kept = added.to !== undefined ? splitRedirectTarget(added.to) : null;
      const key = kept && !kept.query && !kept.hash && kept.path !== RSS_HREF ? addressKey(kept.path) : null;
      const pageId = key !== null ? pageAt.get(key) : undefined;
      const entryId = key !== null && pageId === undefined ? entryAt.get(key) : undefined;
      // A document's address is the document's, unless a query or section follows it: the save reads that one again.
      const target =
        pageId !== undefined
          ? { pageId }
          : entryId !== undefined
            ? { entryId }
            : added.assetId !== undefined && added.suffix === undefined
              ? { assetId: added.assetId }
              : { to: added.to ?? candidate.to! };
      const op: Op<'redirect.add'> = { type: 'redirect.add', from: added.from, ...target, ...(l.temporary ? { temporary: true } : {}) };
      // As saved: the address the engine keeps can be longer than the one typed (a "/" added), which the save refuses.
      const checked = validateOperation(op);
      if (!checked.ok) throw new Error(/most|long|big/i.test(checked.message) ? 'An address on this line is too long.' : checked.message);
      if (pageId !== undefined || entryId !== undefined) {
        // Kept as the operation will keep it, so the lines after see it as it will be: in place, at the same address, in
        // the list this line's redirect.add made (whose addresses it keeps, see redirectKeys).
        const list = working.site.redirects as SiteRedirect[];
        const { to: _to, ...rest } = list[list.length - 1];
        void _to;
        list[list.length - 1] = { ...rest, ...target } as SiteRedirect;
      }
      ops.push(op);
      rows.push({ ...at, from: added.from });
    } catch (e) {
      // A refused line leaves the project as it was, so a later line can still have its old address.
      working.site.redirects = before;
      rows.push({ ...at, problem: e instanceof Error ? e.message : String(e) });
    }
    yield;
  }
  // Told in the paste's order, whichever went in first.
  rows.sort((a, b) => a.line - b.line);
  // What the website will make of the lines added, once all of them are there: a later line can give an earlier one
  // the address it leads to.
  if (ops.length) {
    const { live, problems } = resolveRedirects(working, 'website');
    const added = new Set(rows.flatMap((r) => (r.from !== undefined ? [addressKey(r.from)] : [])));
    const notes = new Map<string, string>();
    for (const p of problems) {
      const key = addressKey(p.from);
      if (!added.has(key) || notes.has(key)) continue;
      if (p.kind === 'missing')
        notes.set(key, `The site has nothing at ${p.to} yet, so the website leaves this out until something is there.`);
      else if (p.kind === 'pending') notes.set(key, `The website leaves this out until ${p.to} has something to show.`);
    }
    for (const r of live) {
      const key = addressKey(r.from);
      if (!added.has(key) || notes.has(key)) continue;
      const draft = r.page ? isDraftPage(working, r.page) : r.entry ? isDraftEntry(r.entry.entry) : false;
      if (draft && r.entry && isScheduledEntry(r.entry.entry))
        notes.set(key, `${r.title} is scheduled, so the website leaves this out until its time comes.`);
      else if (draft) notes.set(key, `${r.title} is a draft, so the website leaves this out until it is published.`);
    }
    // The section each one that arrives sends visitors to, against the IDs its page will have (#5729): the build stops on
    // a redirect to a section its page does not have, so one is never taken for found.
    const check = createSectionCheck(working);
    const namer = sectionNamer(working, redirectRecords(working));
    const sections = new Map<string, ImportSection>();
    for (const r of live) {
      const key = addressKey(r.from);
      if (!added.has(key) || notes.has(key) || !r.hash || r.asset) continue;
      const found = check({ to: r.to, page: r.page }, r.hash);
      if (found?.status === 'missing') {
        // The redirect to change: this line's, or the one further along the way that names the section.
        const by = namer(r.rule);
        const own = addressKey(by) === key;
        const stops = buildFollowsRedirect(working, r.from);
        const effect = stops ? 'so the website export stops on this redirect' : 'so visitors land at the top of the page';
        sections.set(key, {
          missing: true,
          stops,
          text: `${r.title} (${r.to}) has no section with the ID “${found.id}”, ${effect}. ${own ? `Choose a section the page has, or remove #${found.id}.` : `The section comes from the redirect from ${by}: choose a section the page has for it, or remove #${found.id} from it.`}`
        });
      } else if (found?.status === 'unknown')
        sections.set(key, {
          missing: false,
          text: buildFollowsRedirect(working, r.from)
            ? `Whether ${r.title} has a section with the ID “${found.id}” is only checked when the website is built.`
            : `Whether ${r.title} has a section with the ID “${found.id}” can’t be checked here, so visitors may land at the top of the page.`
        });
    }
    for (const r of rows) {
      if (r.from === undefined) continue;
      const note = notes.get(addressKey(r.from));
      if (note) r.note = note;
      const section = sections.get(addressKey(r.from));
      if (section) r.section = section;
    }
  }
  return { rows, ops };
}

/** Checks every pasted line against `state` at once (see redirectImportSteps). */
export function planRedirectImport(state: ProjectState, lines: readonly ImportLine[]): RedirectImportPlan {
  const steps = redirectImportSteps(state, lines);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
