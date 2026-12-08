/**
 * The editor's side of a Sanity document's details (#4651): what each form control holds, and the values a Save sends.
 * Every control holds text: a number and a day as typed, an option's value, and a yes-or-no detail as `yes`, `no` or
 * nothing (not set, which is neither). A value sent is what Sanity stores. A document's text (#4652) is held as the
 * text of each of its runs, with the blocks kept between them that it was read with. A picture or a file (#4653) is
 * held as its asset's ID, blank for none.
 */
import { richTextToPlain } from '@shared/richtext';
import type { RichText } from '@shared/types';
import {
  draftTextForm,
  draftTextOf,
  draftValueProblem,
  isAssetKind,
  isDraftAsset,
  isDraftRichText,
  MAX_PT_TEXT,
  type DraftDetails,
  type DraftField,
  type DraftFieldError,
  type DraftListRow,
  type DraftValue,
  type KeptBlock
} from '@shared/sanity-drafts';

/** A document's text as its boxes hold it: one box a run, the blocks kept between them as they were read. */
interface TextForm {
  runs: string[];
  kept: KeptBlock[];
}

/** What a detail's control holds. */
export type FormValue = string | TextForm;

export const isTextForm = (v: FormValue | undefined): v is TextForm => !!v && typeof v === 'object';

/** Whether two controls hold the same. */
const sameFormValue = (a: FormValue | undefined, b: FormValue | undefined): boolean =>
  isTextForm(a) || isTextForm(b) ? JSON.stringify(a ?? null) === JSON.stringify(b ?? null) : (a ?? '') === (b ?? '');

/** Whether a text's two forms are read with the same blocks kept, in the same places. */
export const sameLayout = (a: TextForm, b: TextForm): boolean =>
  a.runs.length === b.runs.length && a.kept.length === b.kept.length && a.kept.every((k, i) => k.key === b.kept[i].key);

/**
 * A detail's own changes, set aside when the document changed in Sanity meanwhile: a control's value, or for a document's
 * text, each run the author changed (null for one left as it was read), in the layout it was edited in, with any words
 * set aside before in a layout it no longer has (`earlier`), which can only be copied.
 */
export type AsideValue = string | TextAside;
interface TextAside {
  runs: (string | null)[];
  kept: KeptBlock[];
  earlier?: string;
}

const layoutOf = (a: TextAside): TextForm => ({ runs: a.runs.map((r) => r ?? ''), kept: a.kept });

/**
 * What of `now` is the author's own, against `was` (what the form was read with), merged over what was set aside for it
 * before (`before`): a text's runs left as read stay null, so putting it back never brings back words Sanity changed
 * since; and words set aside before in another layout are kept, to copy.
 */
export function asideOf(now: FormValue, was: FormValue | undefined, before?: AsideValue): AsideValue {
  if (!isTextForm(now)) return now;
  const mine = now.runs.map((r, i) => (isTextForm(was) && sameLayout(now, was) && r === was.runs[i] ? null : r));
  const prior = before && typeof before === 'object' ? before : null;
  const merges = !!prior && sameLayout(layoutOf(prior), now);
  const earlier = prior ? (merges ? prior.earlier : asideWords(prior)) : undefined;
  return {
    runs: mine.map((r, i) => r ?? (merges ? prior!.runs[i] : null) ?? null),
    kept: now.kept,
    ...(earlier ? { earlier } : {})
  };
}

/**
 * A detail's set-aside change as its control would now hold it, over what it holds now (`now`): a text's own runs into
 * the same layout of kept blocks, and the rest of it as it is now. Null when it cannot go back (its kept blocks changed).
 */
export function putBackValue(aside: AsideValue, now: FormValue | undefined): FormValue | null {
  if (typeof aside === 'string') return isTextForm(now) ? null : aside;
  if (!isTextForm(now) || !sameLayout(layoutOf(aside), now)) return null;
  return { runs: now.runs.map((r, i) => aside.runs[i] ?? r), kept: now.kept };
}

/** What stays set aside once a change is put back: a text's words from another layout, to copy, or nothing. */
export const leftAside = (aside: AsideValue): AsideValue | null =>
  typeof aside === 'object' && aside.earlier ? { runs: aside.runs.map(() => null), kept: aside.kept, earlier: aside.earlier } : null;

/** The words of a set-aside text the author changed, to copy when they cannot go back. */
export function asideWords(aside: AsideValue): string {
  if (typeof aside === 'string') return aside;
  return [aside.earlier, ...aside.runs].filter((r): r is string => !!r).join('\n\n');
}

/** A number as an author writes one: digits, an optional sign and decimal part, nothing a program reads otherwise (`0x10`, `1e3`). */
const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** A control's value for a detail's value: blank for none. */
export function formValue(field: DraftField, v: DraftValue | undefined): FormValue {
  if (field.kind === 'richtext')
    return isDraftRichText(v) ? { runs: v.runs.map(draftTextForm), kept: v.kept.map((k) => ({ ...k })) } : { runs: [''], kept: [] };
  if (isAssetKind(field.kind)) return isDraftAsset(v) ? v.ref : '';
  if (v === null || v === undefined || isDraftRichText(v) || isDraftAsset(v)) return '';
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
  return fields.filter((f) => !sameFormValue(now[f.key], was[f.key])).map((f) => f.key);
}

/** A control's value in words, as an earlier version shows it: a document's text its words, its kept blocks by name. */
export function formText(v: FormValue): string {
  if (!isTextForm(v)) return v;
  const parts = v.runs.flatMap((run, i) => [richTextToPlain(draftTextOf(run)), ...(i < v.kept.length ? [`[${v.kept[i].label}]`] : [])]);
  const words = parts.filter(Boolean).join('\n\n');
  return words.length > 600 ? `${words.slice(0, 599)}…` : words;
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
    const held = now[key] ?? '';
    if (f.kind === 'richtext') {
      if (!isTextForm(held)) continue;
      // Far past what a text holds (its words, with what marks them), it is not read at all: reading it would hold the
      // editor up.
      if (held.runs.reduce((n, r) => n + r.length, 0) > 4 * MAX_PT_TEXT) {
        errors.push({ key, message: 'The text is too long to save here: edit it in Sanity Studio.' });
        continue;
      }
      let runs: RichText[];
      try {
        runs = held.runs.map(draftTextOf);
      } catch {
        errors.push({ key, message: 'The text could not be read as it is written. Check it, or edit it in Sanity Studio.' });
        continue;
      }
      const v: DraftValue = { runs, kept: held.kept };
      const problem = draftValueProblem(f, v);
      if (problem) errors.push({ key, message: problem });
      else values[key] = v;
      continue;
    }
    if (isTextForm(held)) continue;
    const given = held;
    let v: DraftValue;
    if (isAssetKind(f.kind)) v = given === '' ? null : { ref: given };
    else if (f.kind === 'boolean') v = given === 'yes' ? true : given === 'no' ? false : null;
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
