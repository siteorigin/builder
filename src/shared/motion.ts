/**
 * The site's motion style (TokensDoc `motion`): one entrance for the top-level sections of its pages and collection
 * layouts, one speed for every entrance and how one page gives way to the next, set in Site styles or by the AI with
 * `token.setMotion`. Which entrance each section or container
 * actually gets, and why, is engine/entrance.ts's to say.
 */
import {
  isAppearPreset,
  MOTION_SPEEDS,
  PAGE_TRANSITIONS,
  type AppearPreset,
  type MotionSpeed,
  type PageTransition,
  type SiteMotion,
  type TokensDoc
} from './types';

export const isMotionSpeed = (v: unknown): v is MotionSpeed => typeof v === 'string' && (MOTION_SPEEDS as readonly string[]).includes(v);

/**
 * The site's motion style, as one the editor knows. Anything else (a hand-edited file) is no style, as it is to the
 * operation that would store it, so the site shows only the entrances its sections and designs choose.
 */
export function siteMotion(tokens: Pick<TokensDoc, 'motion'> | undefined): SiteMotion | undefined {
  const m = tokens?.motion as Partial<SiteMotion> | undefined;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return undefined;
  if (!(m.entrance === 'none' || isAppearPreset(m.entrance)) || !isMotionSpeed(m.speed)) return undefined;
  return { entrance: m.entrance, speed: m.speed, ...(m.pageTransition === 'cross-fade' ? { pageTransition: m.pageTransition } : {}) };
}

export const isPageTransition = (v: unknown): v is PageTransition =>
  typeof v === 'string' && (PAGE_TRANSITIONS as readonly string[]).includes(v);

/** How the site's pages give way to one another: `none` (at once) unless its motion style says cross-fade. */
export const sitePageTransition = (tokens: Pick<TokensDoc, 'motion'> | undefined): PageTransition =>
  siteMotion(tokens)?.pageTransition ?? 'none';

/** Each entrance as a sentence names it ("a lift-in entrance"). */
export const MOTION_ENTRANCE_WORDS: Record<AppearPreset, string> = { fade: 'fade-in', lift: 'lift-in', 'scale-subtle': 'subtle scale' };
