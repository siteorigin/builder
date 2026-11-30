/**
 * Publishing a static website straight to a hosting provider (#2490, #2492): the providers, what the editor is told of
 * a connection, a project's deployment target, and a publish run's stages and results. A provider's API token is the
 * main process's alone (main/hosting/credentials.ts): the editor sends one only to connect, and is never sent one back.
 */
import type { ExportBrowserCheck, ExportNote } from './api';

/** The hosting providers a static website can be published to directly. */
export type HostingProviderId = 'vercel' | 'netlify' | 'cloudflare';
export const HOSTING_PROVIDERS: readonly HostingProviderId[] = ['vercel', 'netlify', 'cloudflare'];
export const isHostingProvider = (v: unknown): v is HostingProviderId => typeof v === 'string' && (HOSTING_PROVIDERS as readonly string[]).includes(v);

/** Each provider as the editor names it. */
export const HOSTING_PROVIDER_LABELS: Record<HostingProviderId, string> = {
  vercel: 'Vercel',
  netlify: 'Netlify',
  cloudflare: 'Cloudflare Pages'
};

/** The shortest and longest API token kept: no provider issues one shorter, and a value this long is no token. */
export const MIN_HOSTING_TOKEN = 16;
export const MAX_HOSTING_TOKEN = 4096;

/** Whether `token` is one a provider could have issued: one line, no spaces, of a token's length. */
export const hostingTokenOk = (token: unknown): token is string => typeof token === 'string' && token.length >= MIN_HOSTING_TOKEN && token.length <= MAX_HOSTING_TOKEN && /^[\x21-\x7e]+$/.test(token);

/** A provider's account or team, which owns sites. */
export interface HostingAccount {
  id: string;
  name: string;
}

/** A site (Vercel and Cloudflare call it a project) at a provider, in one of its accounts. */
export interface HostingSite {
  id: string;
  name: string;
  accountId: string;
  /** The address the provider serves it at, when it has one yet. */
  url: string | null;
}

/** Whether a provider can be used here (the app has its adapter) and whether a token is saved for it. */
export interface HostingConnection {
  provider: HostingProviderId;
  available: boolean;
  connected: boolean;
}

/** What a provider said of the last publish that went live from this project. */
export interface HostingReceipt {
  /** The address the deployment is served at. */
  url: string;
  /** The project revision the website was built from. */
  revision: number;
  /** When the provider confirmed it (ISO 8601). */
  publishedAt: string;
  /** The provider's own name for the deployment. */
  deployId: string;
}

/** Where a project publishes to: a site in an account at a provider. Never a token. */
export interface HostingTarget {
  provider: HostingProviderId;
  accountId: string;
  siteId: string;
  siteName: string;
}

/** A project's deployment target and its last receipt, as kept in `.siteorigin/deploy.json`. */
export interface HostingBinding extends HostingTarget {
  /** Opaque and random; a new one each time the target changes, so a publish never records onto another target. */
  id: string;
  receipt: HostingReceipt | null;
}

/** The stages of a publish run, in order. */
export type HostingStage = 'prepare' | 'build' | 'verify' | 'upload' | 'finalize';
export const HOSTING_STAGES: readonly HostingStage[] = ['prepare', 'build', 'verify', 'upload', 'finalize'];

/** A `hosting:progress` event: a stage of the publish run asked for with `id`; the browser check and the upload count. */
export interface HostingProgress {
  id: string;
  stage: HostingStage;
  done?: number;
  total?: number;
}

export type HostingErrorCode =
  /** The app has no adapter for that provider yet. */
  | 'unavailable'
  /** No token is saved for the provider. */
  | 'not-connected'
  /** The provider refused the token. */
  | 'auth-rejected'
  /** The project has no deployment target. */
  | 'not-bound'
  /** The site, account or deployment is not at the provider. */
  | 'not-found'
  /** A Node.js server cannot be published to a static host. */
  | 'unsupported-target'
  /** A publish is under way. */
  | 'busy'
  | 'invalid'
  /** The website holds one of the user's secrets. */
  | 'secret'
  /** The website did not build or failed its checks. */
  | 'build-failed'
  /** Called off before anything went live. */
  | 'cancelled'
  /** Called off or cut off once the upload began: the provider may have the deployment. */
  | 'outcome-unknown'
  | 'closed'
  | 'read-only'
  | 'failed';

export interface HostingFailure {
  ok: false;
  code: HostingErrorCode;
  message: string;
}

export type HostingStatusResult = { ok: true; connections: HostingConnection[] } | HostingFailure;
export type HostingConnectResult = { ok: true; connection: HostingConnection; accounts: HostingAccount[] } | HostingFailure;
export type HostingSitesResult = { ok: true; accounts: HostingAccount[]; sites: HostingSite[] } | HostingFailure;
export type HostingSiteResult = { ok: true; site: HostingSite } | HostingFailure;
export type HostingBindingResult = { ok: true; binding: HostingBinding | null } | HostingFailure;

export type HostingPublishResult =
  | {
      ok: true;
      receipt: HostingReceipt;
      /** False when the provider confirmed the deployment but the project could not record it. */
      receiptSaved: boolean;
      warnings: string[];
      notes: ExportNote[];
      /** Pages the browser check could not open before the website went live (ExportResult.browserCheck). */
      browserCheck?: ExportBrowserCheck;
      /** Website content edited while it was built is missing from what went live (ExportResult.laterEdits). */
      laterEdits?: true;
    }
  | (HostingFailure & { warnings: string[]; details?: string });

/** What a publish asks for: the target the author confirmed (its binding's ID), and as exportStatic's, `id` and `published`. */
export interface HostingPublishRequest {
  bindingId: string;
  /** Up to 64 characters: its stages carry it, and hostingCancel(id) calls it off. */
  id?: string;
  published?: string[];
}

/** What calling off a publish did: asked it to stop, came too late (it is being recorded), or found none by that ID. */
export type HostingCancelResult = 'requested' | 'too-late' | 'not-found';

/** What a publish called off says. */
export const HOSTING_CANCELLED = 'Publishing was canceled before the new version went live. The site at the host is unchanged.';
/** What a publish called off or cut off during its upload says. */
export const HOSTING_OUTCOME_UNKNOWN = 'Publishing stopped during the upload, so the host may or may not have the new version. Check the site at the host before publishing again.';
