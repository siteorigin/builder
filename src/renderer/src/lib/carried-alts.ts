import type { ImageValue, ProjectState } from '@shared/types';

/**
 * A picture chosen in an image field that kept the description written for the picture it replaced, not yet checked
 * (#6482): the field it was chosen in (its FieldHome key), the picture, and the words it kept. Saved with the project's
 * workspace, so the Inspector still asks after the project reopens, until the words are checked or changed.
 */
export interface CarriedAlt {
  field: string;
  assetId: string;
  alt: string;
}

const same = (c: CarriedAlt, field: string, value: ImageValue) => c.field === field && c.assetId === value.assetId && c.alt === value.alt;

/** Whether `value`, shown in `field`, is a picture whose kept description is still to be checked. */
export function isCarried(list: readonly CarriedAlt[], field: string, value: ImageValue | null | undefined): boolean {
  return !!value?.assetId && list.some((c) => same(c, field, value));
}

/** The most marks kept: past this, marking another lets the oldest go. */
export const CARRIED_ALT_LIMIT = 200;

/**
 * The list with `value` in `field` marked as still to check (`on`, newest last) or not. Only that picture with those
 * words is marked or unmarked: a field showing another picture (the replacement undone) keeps the marks a Redo, or an
 * Undo back to an earlier replacement, brings back.
 */
export function withCarried(list: readonly CarriedAlt[], field: string, value: ImageValue, on: boolean): CarriedAlt[] {
  const assetId = value.assetId;
  if (!assetId) return [...list];
  const rest = list.filter((c) => !same(c, field, value));
  return on ? [...rest, { field, assetId, alt: value.alt }].slice(-CARRIED_ALT_LIMIT) : rest;
}

/**
 * The marks saved with the project's workspace, as it opens: anything that isn't one (a hand-edited file) is left out,
 * as is a mark for one Assets no longer has, or for no field.
 */
export function readCarriedAlts(state: ProjectState, saved: unknown): CarriedAlt[] {
  if (!Array.isArray(saved)) return [];
  let out: CarriedAlt[] = [];
  for (const x of saved) {
    if (!x || typeof x !== 'object') continue;
    const { field, assetId, alt } = x as Record<string, unknown>;
    if (typeof field !== 'string' || !field || typeof assetId !== 'string' || !assetId || typeof alt !== 'string') continue;
    if (!Object.hasOwn(state.assets.assets, assetId)) continue;
    out = withCarried(out, field, { assetId, alt }, true);
  }
  return out;
}
