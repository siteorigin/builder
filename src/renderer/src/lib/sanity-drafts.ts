/**
 * The editor's side of a Sanity document's details (#4651): what each form control holds, and the values a Save sends.
 * Every control holds text: a number and a day as typed, an option's value, and a yes-or-no detail as `yes`, `no` or
 * nothing (not set, which is neither). A value sent is what Sanity stores.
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
export type FormValue = string;

/** A number as an author writes one: digits, an optional sign and decimal part, nothing a program reads otherwise (`0x10`, `1e3`). */
const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** A control's value for a detail's value: blank for none. */
export function formValue(field: DraftField, v: DraftValue | undefined): FormValue {
  if (v === null || v === undefined) return '';
  if (field.kind === 'boolean') return v === true ? 'yes' : v === false ? 'no' : '';
  if (typeof v === 'number') return plainNumber(v);
  return String(v);
}

/**
 * A number as an author writes one, which a Save takes back exactly: its shortest decimal with the exponent written out
 * (1e-7 as 0.0000001), never rounded.
 */
export function plainNumber(n: number): string {
  if (Object.is(n, -0)) return '-0';
  const s = String(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, lead, frac = '', e] = m;
  const exp = Number(e);
  const digits = lead + frac;
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
  const point = exp + 1;
  return digits.length <= point
    ? `${sign}${digits}${'0'.repeat(point - digits.length)}`
    : `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** The controls' values for a version's details: blank where it has none. */
export function formValues(fields: readonly DraftField[], details: DraftDetails | null): Record<string, FormValue> {
  const out: Record<string, FormValue> = {};
  for (const f of fields) out[f.key] = formValue(f, details && Object.hasOwn(details, f.key) ? details[f.key] : null);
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
 * not: a number not written as one, a day not written YYYY-MM-DD, a value its collection does not allow. Details shown
 * but not edited here (`locked`) are left out.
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
    const given = now[key] ?? '';
    let v: DraftValue;
    if (f.kind === 'boolean') v = given === 'yes' ? true : given === 'no' ? false : null;
    else if (f.kind === 'enum') v = given === '' ? null : given;
    else if (!given.trim()) v = null;
    else if (f.kind === 'number') {
      const n = Number(given.trim());
      if (!DECIMAL.test(given.trim()) || !Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) {
        errors.push({ key, message: 'Write a number, such as 12 or 4.5.' });
        continue;
      }
      v = n;
    } else v = f.kind === 'slug' || f.kind === 'date' ? given.trim() : given;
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
  return 'Draft, not published';
}
