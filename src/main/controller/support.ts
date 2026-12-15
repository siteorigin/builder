/**
 * Helpers and types the Controller and its coordinators (#3716) share: kept here so none of them imports another, or
 * the Controller, for them.
 */
import { app } from 'electron';
import { join } from 'node:path';
import type {
  DamagedProject,
  DifferentProject,
  NearbyProject,
  SiteDiscovery,
  StarterRefusal,
  TrustRequest,
  WebsiteStart,
  WordPressStart
} from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { FontCategory, FontSource, StockSource } from '@shared/types';
import { ProjectSession } from '../project/session';

export const STALE_PASTE = 'The page changed while the component was being pasted. Paste it again.';

/**
 * Where new projects go by default: a SiteOrigin folder in the home folder. Documents is often synced (iCloud, OneDrive),
 * and a project's node_modules and caches should not be. The folder is made when a project is first created in it.
 */
export function defaultProjectsFolder(): string {
  return join(app.getPath('home'), 'SiteOrigin');
}

/** A family from the font library being imported (#1916): into this session only, each file with where it came from. */
/**
 * Photos from the stock photo search (#5205) being imported, by the path each was downloaded to: the credit the main
 * process kept for it (src/main/stock-photos.ts), and the alt text its title suggests. Never the editor's word.
 */
export type StockImport = ReadonlyMap<string, { source: StockSource; alt: string }>;

export interface LibraryImport {
  session: ProjectSession;
  sources: ReadonlyMap<string, FontSource>;
  label: string;
  /** The family its package names, and the kind of face it is, which new files take over what their tables say. */
  family: string;
  category?: FontCategory;
  /** The AI run that chose the family (#2284): its files land as one of that run's own changes, while it holds the project. */
  run?: LandingRun;
}

/** What adding a family from the font library did: the family the project now has and the stack that uses it. */
export interface LibraryFontResult {
  ok: boolean;
  family?: string;
  stack?: string;
  assetIds?: string[];
  message?: string;
  note?: string;
  /** For an AI run's import (#2284): what landed, for its report of the change. */
  ops?: EditOperation[];
}

/** What creating a project answers: once made and open, the opening it made (`workspaceKey`). */
/**
 * A creation's answer. `starterRefused`: the installed release that can't make the starting point, as `message` says
 * (#5142).
 */
export type CreateResult = { ok: boolean; message?: string; workspaceKey?: string; starterRefused?: StarterRefusal };
export type OpenResult = {
  ok: boolean;
  message?: string;
  needsTrust?: TrustRequest;
  nearby?: NearbyProject;
  damaged?: DamagedProject;
  wordpress?: WordPressStart;
  website?: WebsiteStart;
  /** A folder dropped, handed to the app or chosen that holds projects or websites further down (#4563), to choose from. */
  sites?: SiteDiscovery;
  /** Asked for from Open Recent (`recent`), the listed folder holds no project any more: it was moved, renamed or
   *  deleted since it was listed, and nothing was opened or said (#4146). */
  missing?: true;
  /** Chosen with Find folder… (`replaces`), it is another project than the one looked for (#6371): nothing was opened. */
  different?: DifferentProject;
};

/** The AI request a package lands for (#1970): its run, and its signal, aborted when it is stopped. */
export interface LandingRun {
  id: string;
  signal: AbortSignal;
}

/** Why a run's insert landed nothing, for the assistant to act on (#1970): the list or the project moved on, or the place was wrong. */
export type LandingFailure = { stale?: boolean; rejected?: boolean };
