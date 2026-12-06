/**
 * The project's saved versions from the chat (#1947): listing them, reading what restoring one would change in the site
 * as it is now (History's own review), and restoring one once the author has confirmed that review. The confirmation
 * is the application's question, never the model's: the restore runs only on the author's own "Restore" answer to it,
 * and then as History restores, with its version of the work it replaces and its Undo step. Only the author's own
 * requests are given these: a guest's never reads the project's versions.
 */
import { z } from 'zod';
import type { RestoreVersionResult, SavedVersionInfo, VersionReview, VersionsInfo } from '@shared/api';
import { describeReview, othersOnly, restoredNotice, versionNameKey } from '@shared/version-review';
import { answered, toolError, type ToolOutcome } from './result';

/** At most this many versions are listed in one result; the rest come with offset. */
export const VERSIONS_PAGE = 50;
/** The author's answer that restores, and the one that does not. */
export const RESTORE_YES = 'Restore';
export const RESTORE_NO = 'Cancel';

const versionRef = z.string().min(1).max(200).describe('The saved version: its ID from list_versions, or its name as the author wrote it.');

export const LIST_VERSIONS_ARGS = z
  .object({ offset: z.number().int().min(0).optional().describe('Where to start, from nextOffset, for a list longer than one result.') })
  .strict();
export const REVIEW_VERSION_ARGS = z.object({ version: versionRef }).strict();
export const RESTORE_VERSION_ARGS = z.object({ version: versionRef }).strict();

export const LIST_VERSIONS_DESCRIPTION =
  "List the project's saved versions (History, Versions), newest first: each one's id, name, when it was saved (ISO time), whether the app saved it by itself (auto: the starting version, an export's, the work a restore replaced) and how many pages it holds. Use it when the author asks which versions there are, or to find the one they name. It changes nothing.";
export const LIST_VERSIONS_BRIEF = "The project's saved versions, newest first: id, name, time, auto, pages. Changes nothing.";
export const REVIEW_VERSION_DESCRIPTION =
  'Compare a saved version with the site as it is now, as History does before a restore: the pages, entries, collections and external data sources restoring it would bring back, remove or change, and whether site settings, styles, components, the library, the to-do list or files would change. Read it backwards for what changed since the version was saved: a page restoring it "removes" was added since, one it "brings back" was deleted since. Use it when the author asks what changed since a version, or how one differs from the site now. It changes nothing.';
export const REVIEW_VERSION_BRIEF =
  'What restoring a saved version (id or name) would change in the site now, which is also what changed since it was saved. Changes nothing.';
export const RESTORE_VERSION_DESCRIPTION =
  'Restore a saved version of the whole site, when the author asks to restore, roll back or go back to one. The app first shows the author what restoring it would change and asks them to confirm: only their own "Restore" answer restores it. The restore is the same as History, Versions: the work it replaces is saved first as a version of its own, and Undo takes the restore back. Call it before any other change in this request, and only once: afterwards this request can change nothing more. Never ask the author to confirm yourself, and say it was restored only after this succeeds.';
export const RESTORE_VERSION_BRIEF =
  'Restore a saved version (id or name) of the whole site, when the author asks; the app asks them to confirm. Before any other change; nothing more after it.';

/** What the host gives these tools: the version list, History's review, and the restore itself. */
export interface VersionToolHost {
  revision(): number;
  ask(question: string, choices: string[]): Promise<string>;
  /** What the author saved while the question waited, said with their answer. */
  authorEdits?(): string[];
  versions?(): VersionsInfo;
  /** `includesRunChanges`: this request's own unsaved changes are part of the site compared. */
  reviewVersion?(id: string): Promise<{ ok: boolean; message?: string; review?: VersionReview; includesRunChanges?: boolean }>;
  restoreVersion?(id: string, name: string, review: VersionReview): Promise<RestoreVersionResult>;
}

const NOT_HERE = 'Saved versions cannot be read from this request. The author can see them in History, Versions.';

/** A version as a result names it. */
const row = (v: SavedVersionInfo) => ({ id: v.id, name: v.name, time: v.time, auto: v.auto, pages: v.pages });

/**
 * The saved version `ref` names: its ID, or else its name, compared as History compares names. Several of the same
 * name are listed for the author to choose from; none, with the names there are.
 */
export function findVersion(
  info: VersionsInfo,
  ref: string
): { ok: true; version: SavedVersionInfo } | Extract<ToolOutcome, { ok: false }> {
  const wanted = ref.trim();
  const byId = info.list.find((v) => v.id === wanted);
  if (byId) return { ok: true, version: byId };
  const named = info.list.filter((v) => versionNameKey(v.name) === versionNameKey(wanted));
  if (named.length === 1) return { ok: true, version: named[0] };
  if (named.length > 1)
    return toolError(
      'INVALID_ARGUMENT',
      `More than one saved version is called "${wanted}". Ask the author which one they mean (by when it was saved), then call again with its id.`,
      { details: { candidates: named.map(row) } }
    );
  if (info.problem) return toolError('CONFLICT', `The saved versions could not be read: ${info.problem}`, { recoverable: false });
  if (!info.list.length) return toolError('INVALID_ARGUMENT', 'This project has no saved versions.', { recoverable: false });
  const names = info.list.slice(0, 10).map((v) => `"${v.name}"`);
  return toolError(
    'INVALID_ARGUMENT',
    `No saved version has the ID or name "${wanted}". The newest are ${names.join(', ')}${info.list.length > names.length ? `, of ${info.list.length}` : ''}: call list_versions for all of them, or ask the author which one they mean.`
  );
}

export function runListVersions(a: z.infer<typeof LIST_VERSIONS_ARGS>, host: VersionToolHost): ToolOutcome {
  if (!host.versions) return toolError('SCOPE_MISMATCH', NOT_HERE, { recoverable: false });
  const info = host.versions();
  const offset = a.offset ?? 0;
  const page = info.list.slice(offset, offset + VERSIONS_PAGE);
  const next = offset + page.length < info.list.length ? offset + page.length : null;
  return {
    ok: true,
    content: {
      versions: page.map(row),
      total: info.list.length,
      nextOffset: next,
      ...(info.problem
        ? {
            problem: info.problem,
            note: `The saved versions could not all be read: ${info.problem} Tell the author; the list may be incomplete.`
          }
        : !info.list.length
          ? { note: 'This project has no saved versions.' }
          : {})
    }
  };
}

/** What a review says, one line each: the changes, or why there are none. */
function reviewLines(review: VersionReview): string[] {
  if (review.unchanged)
    return review.others.length ? othersOnly(review.others) : ['The site already matches this version: restoring it would change nothing.'];
  const lines = describeReview(review);
  if (review.missing.length)
    lines.push(
      `${review.missing.length} ${review.missing.length === 1 ? 'file it names was' : 'files it names were'} missing when it was saved, so restoring can’t bring ${review.missing.length === 1 ? 'it' : 'them'} back`
    );
  return lines;
}

export async function runReviewVersion(a: z.infer<typeof REVIEW_VERSION_ARGS>, host: VersionToolHost): Promise<ToolOutcome> {
  if (!host.versions || !host.reviewVersion) return toolError('SCOPE_MISMATCH', NOT_HERE, { recoverable: false });
  const found = findVersion(host.versions(), a.version);
  if (!found.ok) return found;
  const v = found.version;
  const r = await host.reviewVersion(v.id);
  if (!r.ok || !r.review)
    return toolError('CONFLICT', r.message ?? 'That saved version could not be compared with the site.', { recoverable: false });
  const review = r.review;
  const notes = [
    'summary says what restoring this version would do to the site as it is now; what changed since it was saved is the reverse.',
    ...(review.revision !== host.revision()
      ? ['The author changed the site since this request was sent: this compares the version with the site as it is now.']
      : []),
    ...(r.includesRunChanges ? ["The site compared includes this request's own changes, which are not kept yet."] : [])
  ];
  return {
    ok: true,
    content: {
      version: row(v),
      ...(review.problem ? { problem: review.problem } : {}),
      unchanged: review.unchanged,
      summary: review.problem ? [] : reviewLines(review),
      pages: review.pages,
      entries: review.entries,
      collections: review.collections,
      sources: review.sources,
      note: review.problem ? `It cannot be restored: ${review.problem}` : notes.join(' ')
    }
  };
}

/**
 * What Undo does after restoring with `review`: a restore that changes documents is a History step, though files it
 * puts over others stay; one that only puts back files is none (the saved work from before has what they replaced).
 */
function undoWords(review: VersionReview): string {
  if (!review.documents) return 'It puts back files only, so Undo can’t take it back.';
  return review.replaced.length
    ? 'Undo takes back its changes to pages and settings, but not the files it replaces.'
    : 'Undo takes the restore back.';
}

/** The question that asks the author to confirm restoring `v`: what it would change, and the way back. */
export function restoreQuestion(v: SavedVersionInfo, review: VersionReview): string {
  const when = new Date(v.time);
  const saved = Number.isNaN(when.getTime()) ? '' : ` (saved ${when.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })})`;
  const lines = reviewLines(review).map((l) => l.charAt(0).toLowerCase() + l.slice(1));
  return `Restore “${v.name}”${saved}? Restoring it ${lines.join('; ')}. Your work as it is now is kept in Saved versions first. ${undoWords(review)}`;
}

export async function runRestoreVersion(a: z.infer<typeof RESTORE_VERSION_ARGS>, host: VersionToolHost): Promise<ToolOutcome> {
  if (!host.versions || !host.reviewVersion || !host.restoreVersion)
    return toolError(
      'SCOPE_MISMATCH',
      'A saved version cannot be restored from this request. The author can restore one from History, Versions, or ask for it with Whole site chosen.',
      { recoverable: false }
    );
  const found = findVersion(host.versions(), a.version);
  if (!found.ok) return found;
  const v = found.version;
  const r = await host.reviewVersion(v.id);
  if (!r.ok || !r.review)
    return toolError('CONFLICT', `Nothing was restored: ${r.message ?? 'that saved version could not be compared with the site.'}`, {
      recoverable: false
    });
  const review = r.review;
  if (review.problem) return toolError('CONFLICT', `Nothing was restored: ${review.problem}`, { recoverable: false });
  if (review.unchanged)
    return {
      ok: true,
      content: {
        revision: host.revision(),
        restored: false,
        unchanged: true,
        note: `Nothing was restored: ${reviewLines(review).join(' ')} Tell the author.`
      }
    };
  if (r.includesRunChanges)
    return toolError(
      'CONFLICT',
      'This request has already changed the site, so it cannot also restore a version. Nothing was restored: the author can restore it from History, Versions, once this request finishes.',
      { recoverable: false }
    );
  const answer = await host.ask(restoreQuestion(v, review), [RESTORE_YES, RESTORE_NO]);
  // What the author saved while the question waited goes with the answer, so no later call of this step writes over it.
  const reply = answered(answer, host);
  if (answer !== RESTORE_YES)
    return {
      ok: true,
      content: {
        revision: host.revision(),
        restored: false,
        ...reply,
        note: `The author did not confirm restoring "${v.name}", so nothing was restored. Act on their answer; never restore it without their "${RESTORE_YES}".${reply.note ? ` ${reply.note}` : ''}`
      }
    };
  const done = await host.restoreVersion(v.id, v.name, review);
  if (!done.ok) {
    // Refused because the author saved changes while they were asked: their changes are the answer the model hears, as
    // any question's are, and nothing in this step may write over them.
    if (reply.authorEdits)
      return {
        ok: true,
        content: {
          revision: done.revision ?? host.revision(),
          restored: false,
          ...reply,
          note: `Nothing was restored: ${done.message ?? 'the version could not be restored.'} ${reply.note ?? ''}`.trim()
        }
      };
    return toolError(
      done.stale ? 'STALE_REVISION' : 'CONFLICT',
      `Nothing was restored: ${done.message ?? 'the version could not be restored.'}`,
      { recoverable: false, ...(done.revision !== undefined ? { revision: done.revision } : {}) }
    );
  }
  if (done.unchanged)
    return {
      ok: true,
      content: {
        revision: done.revision ?? host.revision(),
        restored: false,
        unchanged: true,
        note: 'The site already matched this version, so nothing changed. Tell the author.'
      }
    };
  const notice = restoredNotice(v.name, !!done.backup, done.replaced, done.left, done.others);
  return {
    ok: true,
    // It changed the project, as History's restore does, but no operation of the run's: History holds the step.
    mutated: true,
    ops: [],
    content: {
      revision: done.revision ?? host.revision(),
      restored: row(v),
      ...(done.backup ? { backup: done.backup } : {}),
      undo: !!done.entryId,
      note: `${notice}${done.notice ? ` ${done.notice}` : ''}${done.entryId ? ' Undo in the toolbar takes back its changes to pages and settings.' : done.backup ? ' It put back files only, so Undo cannot take it back: the work from before is in Saved versions.' : ''} This request can change nothing more: tell the author what was restored${done.backup ? `, and that their work from before is kept as the version "${done.backup.name}"` : ''}.`
    }
  };
}
