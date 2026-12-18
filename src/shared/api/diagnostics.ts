/** What a project reports as wrong: diagnostics and asset files that are missing or changed. Part of `@shared/api`. */
import type { SampleEntryField } from './editor';

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  owner?: { kind: string; id: string };
  nodeId?: string;
  /** Where in its owner the problem is (see the engine's Diagnostic): for a site setting, its field, as `favicon`. */
  site?: string;
  /** For a finding in a collection's layout: the published entry whose page shows it (see the engine's Diagnostic). */
  entryId?: string;
  /** For a finding about what a code component renders: where in its source (see the engine's Diagnostic). */
  codeLocation?: { definitionId: string; line: number; column: number };
  /** For sample content: what holds it within its section or setting, and the words or photo it still shows (see the engine's Diagnostic). */
  sample?: { what: string; words?: string; also?: Array<{ label: string; words: string }>; fields?: SampleEntryField[]; photo?: string };
  /** For text a placement's design makes hard to read: the placement's property its colour comes from (see the engine's Diagnostic). */
  prop?: string;
  /** The content field holding what it is about (an image, a button's link, a link to a draft): see the engine's Diagnostic. */
  at?: { prop: string; itemId?: string; field?: string };
  /** For a picture with no description that no field holds: the library image to open (see the engine's Diagnostic). */
  assetId?: string;
  /** For links a redesign left going to a page of the earlier site: that page (see the engine's Diagnostic). */
  formerPageId?: string;
  /** For a link to a section hidden where the link shows: the element that hides the section (see the engine's Diagnostic). */
  related?: { owner: { kind: string; id: string }; nodeId: string; entryId?: string };
  /** For a link to a section that a component's design sets for every placement: where it finds none (see the engine's Diagnostic). */
  designLink?: { definitionId: string; fragment: string; pages: string[]; entries?: true; archives?: true };
  /** The severity its check reported, when the project's Project health rules show it as another (shared/health-rules.ts). */
  ruled?: 'warning' | 'info';
}

/**
 * The code of a Diagnostic for a code component's file edited outside the app and not loaded (#1533): the project keeps
 * the version that last loaded, and `site` is the file. An error is code with errors (its message names the first, and
 * its line when the compiler gives one); a warning is edited code that is fine but held back with the rest of the read.
 */
export const EXTERNAL_SOURCE_REFUSED = 'EXTERNAL_SOURCE_REFUSED';

/**
 * What a web-sized copy of a large library image would be, measured by making it: its format and size, `lighter:
 * false` when it would hardly be lighter than the original (so none is offered), or null when none can be made.
 */
export type WebCopyPlan = { format: 'JPEG' | 'PNG'; width: number; height: number } | { lighter: false } | null;

/**
 * A library image whose files are not in the project folder: its original, and which listed copies need making again,
 * whether gone or there but damaged (#1459); `damaged` names those of `variants` that are there but cannot be shown.
 * `originalProblem` says an original that is there is not the picture the library recorded (#6386): `damaged` when its
 * bytes are not a whole picture in its format (emptied, cut short, overwritten), `changed` when they are another
 * picture, whose smaller copies still show the recorded one.
 */
export interface MissingAssetFiles {
  assetId: string;
  original: boolean;
  variants: string[];
  damaged: string[];
  originalProblem?: OriginalProblem;
}

/** How an original that is in the project folder differs from the picture its library record names (MissingAssetFiles). */
export type OriginalProblem = 'damaged' | 'changed';

/** Whether the original of a MissingAssetFiles can't be used as the picture recorded: gone, damaged, or changed. */
export const originalUnusable = (m: Pick<MissingAssetFiles, 'original' | 'originalProblem'> | undefined): boolean =>
  !!m && (m.original || !!m.originalProblem);

/** What is wrong with an image's files, the worst first: its original gone, damaged or changed, or only smaller copies. */
export const filesWrong = (m: Pick<MissingAssetFiles, 'original' | 'originalProblem'>): 'original' | OriginalProblem | 'copies' =>
  m.original ? 'original' : (m.originalProblem ?? 'copies');

/**
 * Changes when a picture's files go missing, are damaged or changed, or come back, so a preview that gave up on a file
 * tries it again: by the files themselves, since one copy repaired as another is damaged leaves the count the same.
 */
export const filesKey = (m: Pick<MissingAssetFiles, 'original' | 'originalProblem' | 'variants'> | undefined): string =>
  m ? `missing-${m.original}-${m.originalProblem ?? ''}-${m.variants.join('|')}` : 'present';

/** How the copies a MissingAssetFiles lists are wrong, for a short label: every one there but damaged, or some gone. */
export const copiesWrong = (m: Pick<MissingAssetFiles, 'variants' | 'damaged'>): 'damaged' | 'missing' =>
  m.variants.length > 0 && m.damaged.length === m.variants.length ? 'damaged' : 'missing';
