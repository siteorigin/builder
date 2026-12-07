/**
 * The editor's side of a Sanity document's details (#4651): what each form control holds, and the values a Save sends.
 * A control holds text (a number and a day as typed) or a switch's yes or no; a value sent is what Sanity stores.
 */
import {
  draftValueProblem,
  type DraftDetails,
  type DraftField,
  type DraftFieldError,
  type DraftListRow,
  type DraftValue
} from '@shared/sanity-drafts';

/** What a detail's control holds. */
export type FormValue = string | boolean;

/** The controls' values for a version's details: blank where it has none. */
export function formValues(fields: readonly DraftField[], details: DraftDetails | null): Record<string, FormValue> {
  const out: Record<string, FormValue> = {};
  for (const f of fields) {
    const v = details && Object.hasOwn(details, f.key) ? details[f.key] : null;
    out[f.key] = f.kind === 'boolean' ? v === true : v === null || v === undefined ? '' : String(v);
  }
  return out;
}

/** The details whose controls hold something other than `was` does. */
export function changedKeys(
  fields: readonly DraftField[],
  now: Readonly<Record<string, FormValue>>,
  was: Readonly<Record<string, FormValue>>
): string[] {
  return fields.filter((f) => (now[f.key] ?? '') !== (was[f.key] ?? '')).map((f) => f.key);
}

/**
 * The values a Save sends for the controls changed since `was` (the version shown), or why each that cannot be one is
 * not: a number not written as one, a day not written YYYY-MM-DD. Details shown but not edited here (`locked`) are left
 * out.
 */
export function saveValues(
  fields: readonly DraftField[],
  now: Readonly<Record<string, FormValue>>,
  was: Readonly<Record<string, FormValue>>,
  locked: readonly string[]
): { values: Record<string, DraftValue> } | { errors: DraftFieldError[] } {
  const values: Record<string, DraftValue> = {};
  const errors: DraftFieldError[] = [];
  for (const key of changedKeys(fields, now, was)) {
    if (locked.includes(key)) continue;
    const f = fields.find((x) => x.key === key)!;
    const given = now[key];
    let v: DraftValue;
    if (f.kind === 'boolean') v = given === true;
    else if (typeof given !== 'string' || !given.trim()) v = null;
    else if (f.kind === 'number') {
      const n = Number(given.trim());
      if (!Number.isFinite(n)) {
        errors.push({ key, message: 'Write a number, such as 12 or 4.5.' });
        continue;
      }
      v = n;
    } else v = f.kind === 'slug' || f.kind === 'date' || f.kind === 'enum' ? given.trim() : given;
    const problem = draftValueProblem(f, v);
    if (problem) errors.push({ key, message: problem });
    else values[key] = v;
  }
  return errors.length ? { errors } : { values };
}

/** A document's state, in words: what the list and the document's head say. */
export function draftStatus(r: Pick<DraftListRow, 'published' | 'draft'>): string {
  if (r.published && r.draft) return 'Published, with unpublished changes';
  if (r.published) return 'Published';
  return 'Draft, never published';
}
