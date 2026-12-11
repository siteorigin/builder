/**
 * What stops the website going out, or should be seen to before it does (#2650): the checks the Publish dialog shows
 * above its tabs, worked out once, here, for the dialog and for the toolbar's Publish changes alike. The dialog lists
 * them; Publish changes publishes only while there are none, and otherwise opens the dialog at the first of them.
 */
import { expiredHeaderNotices, publicationPlan, type PublicationPlan } from '@generator/checks';
import {
  API_ACTION_STATIC_CODE,
  apiActionDiagnostics,
  localUrlDiagnostics,
  PAGE_PASSWORD_CODE,
  PAYMENT_LINK_CODE,
  paymentLinkDiagnostics,
  protectedPageDiagnostics,
  searchSocketNote,
  websiteFormNotes
} from '@pipeline/validate';
import { hostFormNotes, pagesRunsForms, withHostFormNotes } from '@pipeline/website-forms';
import { isRuleOff } from '@shared/health-rules';
import type { HostingProviderId } from '@shared/hosting';
import { holdingMode, type HoldingMode } from '@shared/site-visibility';
import { todayDate } from '@shared/dates';
import { isSyncedCollection } from '@shared/collections';
import type { ExportNote, ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { SampleContactGroup } from '@shared/find-content';
import { sampleGroups } from './sample-review';
import { destinationForDiagnostic } from './destinations';
import { editRunStatus, type State } from '../store';

/** What the website's own content says of it: worked out from the project alone. */
export interface WebsiteReadiness {
  /** What the website export publishes, worked out the way the export itself does. */
  plan: PublicationPlan;
  /** Coming soon or Maintenance (#2616): the website is the holding page alone. */
  held: HoldingMode | null;
  /** Links to drafts stop the website, unless it is held (when nothing on the whole site's pages goes out). */
  draftsStopWebsite: boolean;
  /** The website's contact forms visitors cannot send, as the website export would name them. */
  formNotes: ExportNote[];
  /** A Site search visitors can't use (searchSocketNote). */
  searchNote: ExportNote | null;
  /** The starter's sample contact details the website would publish, kept or not. */
  samples: SampleContactGroup[];
  /** The header notices shown past their end date on this computer's `today` (#2136), each leading to its End date. */
  noticeNotes: ExportNote[];
  /** Code component properties that point at a local address no visitor can reach (#3042), each leading to its field. */
  localUrlNotes: ExportNote[];
  /** Buttons that call the site's API on a site built without its server (#5392), each leading to its button. */
  apiActionNotes: ExportNote[];
  /** Payment links with no real checkout yet (#5508): a placeholder, a test-mode link or one that goes nowhere, each leading to its field. */
  paymentLinkNotes: ExportNote[];
  /** Password protected pages and collections the website goes out without a check for (#5515), each leading to it. */
  protectedNotes: ExportNote[];
}

/**
 * `host`: the host it publishes to, whose forms that can't work there (#2657) are said with those visitors can't send,
 * as Publish to web says them. Without one (Export files, or the dialog, which adds them itself), they aren't.
 */
export function websiteReadiness(state: ProjectState, today: string, host?: HostingProviderId): WebsiteReadiness {
  const plan = publicationPlan(state);
  const held = holdingMode(state.site);
  // A check the project turned off in Project health (#4553) is not said here either; what stops an export still is.
  const off = (code: string) => isRuleOff(state.manifest, code);
  return {
    plan,
    held,
    draftsStopWebsite: !held && plan.draftLinks.length > 0,
    formNotes: host
      ? withHostFormNotes(
          websiteFormNotes(state, { ruled: true, pagesForms: pagesRunsForms(host, state.site) }),
          hostFormNotes(state, host)
        )
      : websiteFormNotes(state, { ruled: true }),
    searchNote: searchSocketNote(state),
    samples: off('SAMPLE_CONTACT') ? [] : sampleGroups(state),
    noticeNotes: off('HEADER_NOTICE_EXPIRED')
      ? []
      : expiredHeaderNotices(state, today).map((d): ExportNote => {
          const destination = destinationForDiagnostic(state, d);
          return destination ? { message: d.message, destination } : { message: d.message };
        }),
    localUrlNotes: off('CODE_PROP_LOCAL_URL') ? [] : localUrlNotes(state),
    apiActionNotes: off(API_ACTION_STATIC_CODE) ? [] : apiActionNotes(state),
    paymentLinkNotes: off(PAYMENT_LINK_CODE) ? [] : paymentLinkNotes(state),
    protectedNotes: off(PAGE_PASSWORD_CODE) ? [] : protectedNotes(state, host)
  };
}

/** The password protected pages the website, published to `host` (or exported), can't check (#5515), each leading to it. */
export function protectedNotes(state: ProjectState, host?: HostingProviderId): ExportNote[] {
  return protectedPageDiagnostics(state, host).map((d): ExportNote => {
    const destination = destinationForDiagnostic(state, d);
    return destination ? { message: d.message, destination } : { message: d.message };
  });
}

/** The website's buttons that call its API while it is built as a static site (apiActionDiagnostics), each leading to its button. */
export function apiActionNotes(state: ProjectState): ExportNote[] {
  return apiActionDiagnostics(state).map((d): ExportNote => {
    const destination = destinationForDiagnostic(state, d);
    return destination ? { message: d.message, destination } : { message: d.message };
  });
}

/** The website's payment links with no real checkout yet (paymentLinkDiagnostics), each leading to its field where it can. */
export function paymentLinkNotes(state: ProjectState): ExportNote[] {
  return paymentLinkDiagnostics(state).map((d): ExportNote => {
    const destination = destinationForDiagnostic(state, d);
    return destination ? { message: d.message, destination } : { message: d.message };
  });
}

/** The website's code component properties that use a local address (localUrlDiagnostics), each leading to its field where it can. */
export function localUrlNotes(state: ProjectState): ExportNote[] {
  return localUrlDiagnostics(state).map((d): ExportNote => {
    const destination = destinationForDiagnostic(state, d);
    return destination ? { message: d.message, destination } : { message: d.message };
  });
}

/**
 * A collection whose external source's last sync failed (#2812): its entries are still the ones an earlier sync
 * brought in (or, before its first sync landed, none from the source), and both exports publish what it holds.
 */
export interface FailedSourceSync {
  sourceId: string;
  sourceName: string;
  collectionId: string;
  collectionName: string;
  /** When the last sync failed, and why (a SOURCE_SYNC_FAILURES code). */
  failedAt: string;
  code: string;
  /** When a sync last succeeded on this computer, if one has. */
  lastSuccessAt?: string;
  /** The collection holds the source's entries: its first sync landed. */
  attached: boolean;
}

/**
 * The sources whose last sync failed, as Content says it under each collection's head (SourceSyncNote), one per
 * collection still in the project and still synced from that source, in the order of the collections' names. A sync
 * that succeeds since clears its failure (controller.ts), and with it the note.
 */
export function failedSourceSyncs(state: ProjectState, status: ProjectSnapshot['sourceSyncStatus']): FailedSourceSync[] {
  if (!status) return [];
  const out: FailedSourceSync[] = [];
  for (const source of Object.values(state.sources ?? {})) {
    const s = source && Object.hasOwn(status, source.id) ? status[source.id] : undefined;
    const failure = s?.lastFailure;
    if (!failure) continue;
    const collection = Object.hasOwn(state.collections, source.collectionId) ? state.collections[source.collectionId] : undefined;
    // A collection gone from the project, or attached to another source (even one no longer in the project), publishes
    // nothing of this one: only a collection attached to it, or attached to none yet, holds what it brings.
    const attachedTo = collection?.settings.sourceId;
    if (!collection || (attachedTo !== undefined && attachedTo !== source.id)) continue;
    out.push({
      sourceId: source.id,
      sourceName: source.name,
      collectionId: source.collectionId,
      collectionName: collection.settings.name,
      failedAt: failure.at,
      code: failure.code,
      ...(s.lastSuccessAt ? { lastSuccessAt: s.lastSuccessAt } : {}),
      attached: isSyncedCollection(collection.settings)
    });
  }
  return out.sort((a, b) => a.collectionName.localeCompare(b.collectionName) || a.sourceId.localeCompare(b.sourceId));
}

/** A project file changed outside the app, or a code component opened without its file: both exports wait (#1540). */
export const heldBackOf = (snapshot: Pick<ProjectSnapshot, 'conflicts' | 'diagnostics'> | null | undefined): boolean =>
  !!snapshot && (snapshot.conflicts.length > 0 || snapshot.diagnostics.some((d) => d.code === 'CODE_SOURCE_MISSING'));

/**
 * Where the dialog opens for something a publish waits on, or that should be seen to first. `endpoints`: an API
 * endpoint a static site's build stops at; `target`: the site it publishes to can't be published to from here now;
 * `env`: a full site's variable the host doesn't have (#2526); `host-password`: a Password protected
 * site's confirmation that the host's own protection is on (#2620); `public-url`: the Public URL is none, or isn't the
 * address the site is served at (#2641); `outcome`: what the last publish came to.
 */
export type PublishFocus =
  | 'read-only'
  | 'ai'
  | 'conflict'
  | 'tools'
  | 'endpoints'
  | 'draft-links'
  | 'forms'
  | 'search'
  | 'local-urls'
  | 'api-actions'
  | 'payment-links'
  | 'protected-pages'
  | 'samples'
  | 'notices'
  | 'source-sync'
  | 'target'
  | 'host-password'
  | 'env'
  | 'public-url'
  | 'outcome'
  /** Another conversation's design took the canvas while Publish changes ran its checks (#5406): its notice. */
  | 'design-branch';

/**
 * One thing in a publish's way: a blocker stops it, in the dialog and from the toolbar alike; one to review is worth
 * checking, counted in the toolbar's popover with Review (#2898) and listed in the dialog, and stops neither.
 */
export interface PublishStop {
  at: PublishFocus;
  kind: 'blocker' | 'review';
}

export interface ReadinessFacts {
  readOnly: boolean;
  /** An edit request in the chat, or the project held for the AI. */
  aiBusy: boolean;
  heldBack: boolean;
  /** The website tools are being set up (#1395). */
  toolsSettingUp: boolean;
  draftsStopWebsite: boolean;
  forms: number;
  search: boolean;
  /** Code component properties using a local address (#3042). */
  localUrls: number;
  /** Buttons that call the site's API on a site built without its server (#5392). */
  apiActions: number;
  /** Payment links with no real checkout yet (#5508). */
  paymentLinks: number;
  /** Notes about password protected pages the website goes out without a check for (#5515). */
  protectedPages: number;
  /** Sample contact details not kept on purpose. */
  samples: number;
  notices: number;
  /** Collections whose source's last sync failed (#2812): what they publish is from an earlier sync. */
  sourceSyncs: number;
}

/** Everything in a publish's way, in the order the dialog shows it: what stops it first, then what to review. */
export function publishStops(f: ReadinessFacts): PublishStop[] {
  const stops: PublishStop[] = [];
  const add = (on: boolean, at: PublishFocus, kind: PublishStop['kind']) => void (on && stops.push({ at, kind }));
  add(f.readOnly, 'read-only', 'blocker');
  add(!f.readOnly && f.aiBusy, 'ai', 'blocker');
  add(f.heldBack, 'conflict', 'blocker');
  add(f.toolsSettingUp, 'tools', 'blocker');
  add(f.draftsStopWebsite, 'draft-links', 'blocker');
  add(f.forms > 0, 'forms', 'review');
  add(f.search, 'search', 'review');
  add(f.localUrls > 0, 'local-urls', 'review');
  add(f.apiActions > 0, 'api-actions', 'review');
  add(f.paymentLinks > 0, 'payment-links', 'review');
  add(f.protectedPages > 0, 'protected-pages', 'review');
  add(f.samples > 0, 'samples', 'review');
  add(f.notices > 0, 'notices', 'review');
  add(f.sourceSyncs > 0, 'source-sync', 'review');
  return stops;
}

/** The first thing that stops a publish, leaving what is only worth checking (#2898). */
export const firstBlocker = (stops: readonly PublishStop[]): PublishStop | undefined => stops.find((s) => s.kind === 'blocker');

/** What is worth checking, one per kind (forms, search, local addresses, sample details, notices, a failed source sync), in the dialog's order. */
export const worthChecking = (stops: readonly PublishStop[]): PublishStop[] => stops.filter((s) => s.kind === 'review');

/** The facts the dialog reads from the store, as it reads them: an AI question that changes nothing doesn't count. */
export function storeFacts(
  s: Pick<State, 'snapshot' | 'runtime' | 'runStatus' | 'runMode'>
): Pick<ReadinessFacts, 'readOnly' | 'aiBusy' | 'heldBack' | 'toolsSettingUp'> {
  const readOnly = !!s.snapshot?.readOnly;
  return {
    readOnly,
    aiBusy: !!editRunStatus(s) || !!s.snapshot?.aiBusy,
    heldBack: heldBackOf(s.snapshot),
    toolsSettingUp: s.runtime.state === 'preparing' && !readOnly
  };
}

/** What the content facts are read from: the website's own readiness, and the sources whose last sync failed. */
export type ReadinessContent = Pick<
  WebsiteReadiness,
  | 'held'
  | 'draftsStopWebsite'
  | 'formNotes'
  | 'searchNote'
  | 'samples'
  | 'noticeNotes'
  | 'localUrlNotes'
  | 'apiActionNotes'
  | 'paymentLinkNotes'
  | 'protectedNotes'
> & { sourceSyncs: readonly FailedSourceSync[] };

/**
 * The facts of the website's content, with the sample details kept on purpose (`kept`) left out. While Coming soon or
 * Maintenance is on (#2616) visitors get the holding page alone, so the whole site's forms, search, notices and code
 * components aren't
 * published: only its contact details, which the holding page can show, are still to review.
 */
export function contentFacts(
  r: ReadinessContent,
  kept: readonly string[]
): Pick<
  ReadinessFacts,
  | 'draftsStopWebsite'
  | 'forms'
  | 'search'
  | 'localUrls'
  | 'apiActions'
  | 'paymentLinks'
  | 'protectedPages'
  | 'samples'
  | 'notices'
  | 'sourceSyncs'
> {
  const samples = r.samples.filter((g) => !kept.includes(g.value)).length;
  if (r.held)
    return {
      draftsStopWebsite: false,
      forms: 0,
      search: false,
      localUrls: 0,
      apiActions: 0,
      paymentLinks: 0,
      protectedPages: 0,
      samples,
      notices: 0,
      sourceSyncs: 0
    };
  return {
    draftsStopWebsite: r.draftsStopWebsite,
    forms: r.formNotes.length,
    search: !!r.searchNote,
    localUrls: r.localUrlNotes.length,
    apiActions: r.apiActionNotes.length,
    paymentLinks: r.paymentLinkNotes.length,
    protectedPages: r.protectedNotes.length,
    samples,
    notices: r.noticeNotes.length,
    sourceSyncs: r.sourceSyncs.length
  };
}

/**
 * What stands in a publish's way now, from the store as it is (Publish changes asks once the edits are saved), going
 * to `host` when it is known.
 */
export function publishStopsNow(s: State, host?: HostingProviderId, today = todayDate()): PublishStop[] {
  const state = s.snapshot?.state;
  if (!state) return [];
  return publishStops({
    ...storeFacts(s),
    ...contentFacts(
      { ...websiteReadiness(state, today, host), sourceSyncs: failedSourceSyncs(state, s.snapshot?.sourceSyncStatus) },
      s.keptSamples
    )
  });
}
