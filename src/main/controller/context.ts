/**
 * What the export and publishing coordinators (#3714) see of the Controller, and how they reach one another. The
 * Controller makes one of each and hands them this view of itself, read live: a coordinator never holds a copy of the
 * Controller's state, and never imports the Controller.
 */
import type { BrowserWindow } from 'electron';
import type { ProjectSession } from '../project/session';
import type { DomainSetup } from './domains';
import type { ExportCoordinator } from './export';
import type { GitPublishing } from './git-publishing';
import type { HostingPublishing } from './hosting';

export interface ControllerContext {
  /** The open project, or null. */
  readonly session: ProjectSession | null;
  /** The open project's close, once it has begun. */
  readonly closing: Promise<void> | null;
  /** Names this opening of the project in workspace saves; null while none is open or the open one is closing. */
  readonly workspaceKey: string | null;
  /** The opening of the project that is open now, or null. */
  readonly openingKey: string | null;
  /** The website tools being set up or reinstalled in the open project's folder (#1395): how many now, how many ever. */
  readonly toolsWork: { readonly running: number; readonly begun: number };
  /** Each open project's count of changes that can change its website. */
  readonly changeEpochs: Pick<WeakMap<ProjectSession, number>, 'get'>;
  /** The editor's window, if it has one. */
  getWindow(): BrowserWindow | null;
  /** Tell the editor something on `channel`. */
  send(channel: string, payload?: unknown): void;
  /** Send the editor the open project's snapshot. */
  broadcast(): void;
  /** Runs writes into project `s` in its queue, only while it is still the open project, not closing, and owned. */
  writeFence(s: ProjectSession, check?: () => void): (write: () => Promise<void>) => Promise<boolean>;
  /** A path written outside the project that Show in folder may reveal. */
  allowReveal(path: string): void;
  /** Until the smaller image copies being made now are made. */
  copiesMade(): Promise<void>;
  /** Why project `s`'s Shopify store stops its website going out, or null. */
  shopifyStop(s: ProjectSession): string | null;
  /** Why a demo store's catalogue may not be used, or null. */
  shopifyDemoAllowed(): string | null;
  /** Why the website tools cannot build project `s` yet, or null. */
  toolsUnready(s: ProjectSession): Promise<string | null>;
  /** Look again at which of project `s`'s asset files are missing. */
  checkAssetFiles(s: ProjectSession): Promise<void>;
  /** Why project `s`'s source content cannot be copied into an export, or null. */
  sourcesCopyProblem(s: ProjectSession): Promise<string | null>;
  /** Whether an AI request holds the project. */
  aiBusy(): boolean;
  /** The AI request running now, or null. */
  aiRunId(): string | null;
}

/** The coordinators one Controller made together, each reaching the others through this. */
export interface Coordinators {
  exports: ExportCoordinator;
  git: GitPublishing;
  hosting: HostingPublishing;
  domains: DomainSetup;
}
