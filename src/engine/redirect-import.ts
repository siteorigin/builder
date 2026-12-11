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
import { oldAddressPath, pastedDestination, resolveRedirects, splitRedirectTarget } from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { redirectAdd } from './apply-redirects';
import { isDraftPage } from './published-state';

/** How each pasted line fares: added, added with something to know (`note`), or left out with why (`problem`). */
export type ImportRow = { line: number; text: string } & (
  { from: string; note?: string; problem?: undefined } | { problem: string; from?: undefined; note?: undefined }
);

export interface RedirectImportPlan {
  rows: ImportRow[];
  /** The redirects to add, in the paste's order: one per line that can be added. */
  ops: Op<'redirect.add'>[];
}

/** The longest an old address or a destination may be, as the operation takes it. */
const LONGEST = 2000;

/**
 * Checks `lines` against `state`, one at a time: a generator that yields after each line, so a long paste can be
 * checked a slice at a time (planRedirectImport runs it whole). Its value is the plan.
 */
export function* redirectImportSteps(state: ProjectState, lines: readonly ImportLine[]): Generator<void, RedirectImportPlan, void> {
  // The project as each line sees it: the site's redirects with those of the lines before added, and nothing else.
  const working: ProjectState = { ...state, site: { ...state.site, redirects: [...(state.site.redirects ?? [])] } };
  // A destination that is exactly a published page's or entry's address names that one, so the redirect follows it
  // when it moves, as one added with A page or An entry does.
  const pageAt = new Map(
    Object.values(state.pages).flatMap((p) => (isDraftPage(state, p) ? [] : [[p.route.toLowerCase(), p.id] as const]))
  );
  // One scheduled (#5504) is out of drafts already: named too, so the redirect follows it to wherever it is by its time.
  const entryAt = new Map(
    siteEntries(state).flatMap((e) => (e.entry.draft !== false ? [] : [[e.route.toLowerCase(), e.entry.id] as const]))
  );
  const rows: ImportRow[] = [];
  const ops: Op<'redirect.add'>[] = [];
  for (const l of lines) {
    const at = { line: l.line, text: l.text };
    if (l.problem !== undefined) {
      rows.push({ ...at, problem: l.problem });
      yield;
      continue;
    }
    const from = oldAddressPath(state.site, l.from);
    const to = pastedDestination(state.site, l.to);
    if (from.length > LONGEST || to.length > LONGEST) {
      rows.push({ ...at, problem: 'An address on this line is too long.' });
      yield;
      continue;
    }
    const candidate: Op<'redirect.add'> = { type: 'redirect.add', from, to, ...(l.temporary ? { temporary: true } : {}) };
    const valid = validateOperation(candidate);
    if (!valid.ok) {
      rows.push({ ...at, problem: /most|long|big/i.test(valid.message) ? 'An address on this line is too long.' : valid.message });
      yield;
      continue;
    }
    const before = working.site.redirects;
    try {
      const added = redirectAdd(working, candidate) as { from: string; to?: string };
      const kept = added.to !== undefined ? splitRedirectTarget(added.to) : null;
      const key = kept && !kept.query && !kept.hash && kept.path !== RSS_HREF ? kept.path.toLowerCase() : null;
      const pageId = key !== null ? pageAt.get(key) : undefined;
      const entryId = key !== null && pageId === undefined ? entryAt.get(key) : undefined;
      const target = pageId !== undefined ? { pageId } : entryId !== undefined ? { entryId } : { to: added.to! };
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
  // What the website will make of the lines added, once all of them are there: a later line can give an earlier one
  // the address it leads to.
  if (ops.length) {
    const { live, problems } = resolveRedirects(working, 'website');
    const added = new Set(rows.flatMap((r) => (r.from !== undefined ? [r.from.toLowerCase()] : [])));
    const notes = new Map<string, string>();
    for (const p of problems) {
      const key = p.from.toLowerCase();
      if (!added.has(key) || notes.has(key)) continue;
      if (p.kind === 'missing')
        notes.set(key, `The site has nothing at ${p.to} yet, so the website leaves this out until something is there.`);
      else if (p.kind === 'pending') notes.set(key, `The website leaves this out until ${p.to} has something to show.`);
    }
    for (const r of live) {
      const key = r.from.toLowerCase();
      if (!added.has(key) || notes.has(key)) continue;
      const draft = r.page ? isDraftPage(working, r.page) : r.entry ? isDraftEntry(r.entry.entry) : false;
      if (draft && r.entry && isScheduledEntry(r.entry.entry))
        notes.set(key, `${r.title} is scheduled, so the website leaves this out until its time comes.`);
      else if (draft) notes.set(key, `${r.title} is a draft, so the website leaves this out until it is published.`);
    }
    for (const r of rows) {
      const note = r.from !== undefined ? notes.get(r.from.toLowerCase()) : undefined;
      if (note && r.from !== undefined) r.note = note;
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
