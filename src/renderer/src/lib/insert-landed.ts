/**
 * The pure half of the notice an insert gives (#6828), kept apart from the store so unit tests can import it: its words,
 * and whether the insert it is for landed where the author still is.
 */
import { sameRef, type ElementRef } from '@shared/types';

/** The words of the notice an insert from Insert or Components gives: "Pricing added". */
export const addedText = (name: string) => `${name} added`;

/**
 * Where an insert landed, for its notice: the node the insert itself said it selected, while that is still the
 * selection. Nothing when the insert never said (it was refused, or landed somewhere the author had left), or the author
 * has picked something else since, so another edit's node is never announced as this one.
 */
export const landedAt = (reported: ElementRef | null, selection: ElementRef | null): ElementRef | null =>
  reported && sameRef(reported, selection) ? reported : null;
