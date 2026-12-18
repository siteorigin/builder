/**
 * The main process's side of the assistant's source tools (#680): read the first few records a source the author
 * connected has, as its kind of source reads them, and test a mapping or converter the assistant wrote against every
 * record it has now, as Connect external source's Test does, writing nothing. A source signs in with the user's
 * secrets only where the author approved its settings, and a tested change that lands keeps that approval only when it
 * reads nothing its own way: where the source is read and with which secrets never comes from the assistant.
 */
import { randomUUID } from 'node:crypto';
import type { ProjectState, SourceConfig, SourceDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SourceSettingsDraft, SourceSyncResult } from '@shared/api';
import {
  freeSourceId,
  SOURCE_ADAPTERS,
  sourceConversionKey,
  sourceEndpoint,
  sourceFingerprint,
  sourceOfCollection,
  sourceRequestChanges,
  sourceReadSecretNames,
  sourceSecretNames,
  sourceSendingKey,
  storyblokRelations,
  WRITE_TOKEN_SLOT
} from '@shared/sources';
import type {
  SourceConnectChange,
  SourceConnectResult,
  SourceConnectReview,
  SourceInspectResult,
  SourceToolHost,
  SourceToolIssue,
  SourceVerifyResult
} from '@agent/source-tools';
import { converterProblems, readsItsOwnWay } from './converter';
import { redactSecrets } from './redact';
import { holdsSecret, inspectSource, sampleSource, signInApproved, sourceDraftState, unapprovedMessage } from './sync';
import type { SyncRunner } from './client';
import type { SecretStore } from './secrets';
import type { ApprovalStore } from './approvals';
import { csvLink } from '@shared/csv-source';
import { withoutSignedUrls } from './protocol';

/** The open project as the tools read it. */
export interface AgentSourceProject {
  readonly state: ProjectState;
  /** The folder it is open in: its secrets and approvals are that folder's. */
  readonly dir: string;
}

export interface AgentSourceDeps {
  /** The project open now, or null. A read or test that outlives it says so. */
  project(): AgentSourceProject | null;
  runner: SyncRunner;
  /** The secrets and approvals of `project`, in its own folder. */
  stores(project: AgentSourceProject): { secrets: SecretStore; approvals: ApprovalStore };
  /** Hold `abort` with the project's other syncs, which its closing ends; the returned function lets it go. */
  track?(abort: AbortController): () => void;
  /**
   * Sync source `sourceId` of `project` as a change of AI run `runId` (#1964), ended with `signal`: as Sync now does,
   * but landing as one of the run's changes, and nothing once the run has ended.
   */
  sync?(project: AgentSourceProject, sourceId: string, runId: string, signal: AbortSignal, allow?: string): Promise<SourceSyncResult>;
  /**
   * Settings connect_external_source tested have landed as a change of run `runId` (#1964), over `was` (null for a new
   * source): what Save in Connect external source does to the source's sync status, kept with the run.
   */
  landed?(project: AgentSourceProject, sourceId: string, was: SourceDoc | null, runId: string | undefined): void;
}

/** Whether a source is read where its own code says: its converter's fetchAll, or a converter that is missing. */
const readByItsCode = (source: SourceDoc) =>
  !!source.converter && (typeof source.converter.code !== 'string' || readsItsOwnWay(source.converter.code));

/**
 * The tools' host for each run (`runId`, which a sync lands as one of the changes of), ended with its signal. `reads`
 * ends all but a sync, which is a change: Stop and keep aborts it too (#6943).
 */
export function createAgentSources(deps: AgentSourceDeps): (signal: AbortSignal, runId?: string, reads?: AbortSignal) => SourceToolHost {
  /** Tested changes waiting to land, by the ticket the tool holds: only the latest few. Each names its project weakly,
   *  so a ticket never used keeps no closed project (#1039); one whose project has gone approves nothing. `approved`:
   *  the settings it was tested over were approved here, so the change may be too. */
  const tickets = new Map<string, { project: WeakRef<AgentSourceProject>; sourceId: string; candidate: string; approved: boolean }>();
  /** Tested connections waiting to land (#1964), as tickets are: approved once landed exactly as tested, over `was`. */
  const connections = new Map<
    string,
    { project: WeakRef<AgentSourceProject>; sourceId: string; candidate: string; was: SourceDoc | null }
  >();

  const linked = async <T>(signal: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const abort = new AbortController();
    const stop = () => abort.abort();
    if (signal.aborted) abort.abort();
    else signal.addEventListener('abort', stop, { once: true });
    const release = deps.track?.(abort);
    try {
      return await fn(abort.signal);
    } finally {
      signal.removeEventListener('abort', stop);
      release?.();
    }
  };

  /**
   * The saved source named, or why the tools leave it alone. Settings that hold one of the user's secrets are refused
   * first, by ID, so no later word about the source can show it.
   */
  const named = async (
    sourceId: string
  ): Promise<{ project: AgentSourceProject; source: SourceDoc } | { code?: string; message: string }> => {
    const project = deps.project();
    if (!project) return { message: 'No project is open.' };
    const source = Object.hasOwn(project.state.sources ?? {}, sourceId) ? project.state.sources![sourceId] : undefined;
    if (!source) return { message: 'That source is no longer in the project.' };
    const leaked = await holdsUserSecret(project, source);
    if (leaked) return leaked;
    // Neither the source's own reader nor a converter in place of that code may sign in where the approved settings never did.
    if (readByItsCode(source))
      return {
        code: 'converter',
        message: `“${source.name}” is read by its converter’s own fetchAll${typeof source.converter?.code !== 'string' ? ', which is missing' : ''}: only the author changes how it is read, in Connect external source.`
      };
    return { project, source };
  };

  const inspect = async (sourceId: string, fingerprint: string, signal: AbortSignal): Promise<SourceInspectResult> => {
    const found = await named(sourceId);
    if ('message' in found) return { ok: false, ...(found.code ? { code: found.code } : {}), message: found.message };
    // Read for the settings the run read: records of other settings would be shown beside these.
    const stale = {
      ok: false as const,
      code: 'stale',
      message: `The source ${sourceId} changed while it was being read. Read the project again.`
    };
    if (sourceFingerprint(found.source) !== fingerprint) return stale;
    const r = await inspectSource({ runner: deps.runner, ...deps.stores(found.project), signal }, found.project.state, found.source);
    if (deps.project() !== found.project) return { ok: false, message: 'The project was closed before the source was read.' };
    const now = Object.hasOwn(found.project.state.sources ?? {}, sourceId) ? found.project.state.sources![sourceId] : undefined;
    return now && sourceFingerprint(now) === fingerprint ? r : stale;
  };

  /**
   * Why a source's saved settings cannot be shown or tested by the assistant when they hold one of the user's secrets
   * (settings edited outside the app can hold anything, its name and its converter included), or null. Said by its ID.
   */
  const holdsUserSecret = async (
    project: AgentSourceProject,
    source: SourceDoc
  ): Promise<{ ok: false; code: string; message: string } | null> => {
    let values: string[];
    try {
      values = await deps.stores(project).secrets.values(project.state.manifest.projectId);
    } catch (e) {
      return { ok: false, code: 'secrets', message: `${(e as Error).message} The source cannot be checked for them.` };
    }
    return holdsSecret(sourceFingerprint(source), values)
      ? {
          ok: false,
          code: 'secret',
          message: `The settings of the source ${source.id} hold one of your secrets, which is never shown. The author takes it out in Connect external source.`
        }
      : null;
  };

  const verify: (
    sourceId: string,
    change: Parameters<SourceToolHost['verify']>[1],
    signal: AbortSignal
  ) => Promise<SourceVerifyResult> = async (sourceId, change, signal) => {
    const fail = (message: string, issues: SourceToolIssue[] = [], recoverable = true): SourceVerifyResult => ({
      ok: false,
      message,
      ...(issues.length ? { issues } : {}),
      recoverable
    });
    const found = await named(sourceId);
    if ('message' in found) return { ...fail(found.message, [], false), ...(found.code ? { code: found.code } : {}) };
    const { project, source } = found;
    if ('converter' in change) {
      const problems = converterProblems(change.converter);
      if (problems.length)
        return fail(
          'The converter cannot be run.',
          problems.map((p) => ({ stage: 'check' as const, ...p }))
        );
      if (readsItsOwnWay(change.converter))
        return fail('The converter cannot be saved.', [
          {
            stage: 'check',
            message:
              'It names fetchAll: a converter the assistant writes is given the records the source’s settings read, and only puts them in shape.'
          }
        ]);
    }
    // Only how its records are put in shape changes: where it is read, and with which secrets, stay as the author saved them.
    const draft = {
      sourceId,
      name: source.name,
      adapter: source.adapter,
      collectionId: source.collectionId,
      config: structuredClone(source.config),
      ...('converter' in change ? { converter: change.converter } : { mapping: change.mapping }),
      ...(source.removal !== undefined ? { removal: source.removal } : {})
    } as SourceSettingsDraft;
    const { secrets, approvals } = deps.stores(project);
    if (!(await signInApproved(approvals, project.state.manifest.projectId, source))) return fail(unapprovedMessage(source), [], false);
    // A source that signs in with nothing reads without an approval, but only one the author approved here is synced
    // by the assistant (sync below): its change is approved only over settings that were.
    const approved = await approvals.approved(project.state.manifest.projectId, source).catch(() => false);
    const made = await sourceDraftState(project.state, draft, secrets);
    if ('message' in made) return fail(made.message, [{ stage: 'settings', message: made.message }]);
    const base = sourceFingerprint(source);
    // Offline: no name a picture's address gives is looked up while nothing is saved.
    const r = await sampleSource({ runner: deps.runner, secrets, signal }, made.state, made.source, { offline: true });
    if (deps.project() !== project) return fail('The project was closed before the source was tested.', [], false);
    if (!r.ok) {
      // What can be put right by writing it again: its code, the records it gives, or how they fit the collection.
      const recoverable = r.code === 'converter' || r.code === 'invalid' || r.code === 'image';
      const stage: SourceToolIssue['stage'] =
        r.code === 'converter' ? 'run' : /could not be synced as it is/.test(r.message) ? 'collection' : 'records';
      const line = /\(line (\d+)\)/.exec(r.message)?.[1];
      return fail(r.message, recoverable ? [{ stage, message: r.message, ...(line ? { line: Number(line) } : {}) }] : [], recoverable);
    }
    // Records read and records given: one that makes up an entry shows nothing of the source, and one that gives none
    // would have its next sync draft or remove every entry the source has.
    if (r.raw.length && !r.total)
      return fail(
        `The ${'converter' in change ? 'converter' : 'mapping'} gives no entries for the ${r.raw.length === 1 ? 'record' : 'records'} “${source.name}” has, so its next sync would take away every entry it synced.`,
        [{ stage: 'records', message: 'It gives no entries.' }]
      );
    if (!r.raw.length)
      return fail(
        `“${source.name}” has no records now, so nothing shows the ${'converter' in change ? 'converter' : 'mapping'} is right. Ask the author to add one at the source first.`,
        [],
        false
      );
    const ticket = randomUUID();
    tickets.set(ticket, { project: new WeakRef(project), sourceId, candidate: sourceFingerprint(made.source), approved });
    // A run that never applied what it tested leaves nothing behind for long.
    while (tickets.size > 20) tickets.delete(tickets.keys().next().value!);
    return {
      ok: true,
      operation: { ...draft, type: 'source.upsert' } as EditOperation,
      grant: { sourceId, base, change: sourceConversionKey(draft) },
      ticket,
      records: r.records,
      total: r.total,
      created: r.created,
      updated: r.updated,
      unchanged: r.unchanged,
      unpublished: r.unpublished,
      removed: r.removed,
      kept: r.kept,
      ...(r.droppedLinks ? { droppedLinks: r.droppedLinks } : {}),
      ...(r.cutText ? { cutText: r.cutText } : {}),
      ...(r.struckText ? { struckText: r.struckText } : {})
    };
  };

  /**
   * Once the change a ticket names has landed exactly as it was tested, the source goes on signing in with the user's
   * secrets: its settings were approved before it (checked when it was tested), and what changed reads nothing its own
   * way. False when there is nothing to approve it for, or the approval could not be kept.
   */
  const approve = async (ticket: string): Promise<boolean> => {
    const t = tickets.get(ticket);
    tickets.delete(ticket);
    const project = t?.project.deref();
    if (!t || !project || deps.project() !== project) return false;
    const now = Object.hasOwn(project.state.sources ?? {}, t.sourceId) ? project.state.sources![t.sourceId] : undefined;
    if (!now || sourceFingerprint(now) !== t.candidate || readByItsCode(now)) return false;
    if (!sourceSecretNames(now).length && !t.approved) return true;
    try {
      await deps.stores(project).approvals.approve(project.state.manifest.projectId, now);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Whether `url` asks a Shopify store's API: a store's own address (`*.myshopify.com`), a Mock.shop demo's, or any
   * address with the Storefront API's path (`/api/{version}/graphql.json`, a live store's own domain included).
   */
  const shopifyApiAddress = (url: unknown): boolean => {
    if (typeof url !== 'string') return false;
    let u: URL;
    try {
      u = new URL(url.trim());
    } catch {
      return false;
    }
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (host === 'myshopify.com' || host.endsWith('.myshopify.com') || host === 'mock.shop' || host.endsWith('.mock.shop')) return true;
    let path = u.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // A path that does not decode is looked at as it is.
    }
    return /\/api\/(?:unstable|\d{4}-\d{2})\/graphql(?:\.json)?\/?$/i.test(path.replace(/\/{2,}/g, '/'));
  };

  /**
   * The settings `change` makes of collection `change.collectionId`'s source (#1964): over its saved ones when it has
   * a source of that kind (each setting left out stays), afresh for a new source or another kind. Its mapping or
   * converter stays unless a mapping is given, and a converter is only ever the author's to change here.
   */
  const draftOf = (
    state: AgentSourceProject['state'],
    change: SourceConnectChange,
    existing: SourceDoc | undefined
  ): SourceSettingsDraft | { message: string } => {
    const collection = state.collections[change.collectionId];
    const adapter = change.adapter ?? existing?.adapter;
    if (!adapter) return { message: 'Name the kind of source (adapter) for a new connection.' };
    if (!Object.hasOwn(SOURCE_ADAPTERS, adapter)) return { message: `The app reads no kind of source called ${adapter.slice(0, 40)}.` };
    const spec = SOURCE_ADAPTERS[adapter];
    const same = !!existing && existing.adapter === adapter;
    // As Connect external source: a source a collection is synced from keeps its kind, whose records its entries are.
    if (existing && !same && collection.settings.sourceId === existing.id)
      return {
        message: `${collection.settings.name} is synced from “${existing.name}”, which keeps its kind. Another kind needs an empty collection, and detaching keeps its entries.`
      };
    const given = change.config ?? {};
    // Whether a Sanity source's drafts are edited in SiteOrigin Studio (#4651), and with which secret, is the author's own choice,
    // in Connect external source: the assistant never turns it on, off, or points it anywhere.
    if (Object.hasOwn(given, 'editing'))
      return {
        message: 'Whether a Sanity source’s drafts are edited in SiteOrigin Studio is the author’s to choose, in its Source settings.'
      };
    const stray = Object.keys(given).filter((k) => !spec.keys.includes(k));
    if (stray.length) return { message: `A ${spec.label} source takes no ${stray.join(', ')}. It takes ${spec.keys.join(', ')}.` };
    if (change.token !== undefined && !Object.hasOwn(spec.credentials, 'token'))
      return { message: `A ${spec.label} source signs in with no token: name a secret in a header instead, as \${secret:NAME}.` };
    const { credentials: kept, ...saved }: SourceConfig = same ? structuredClone(existing!.config) : {};
    // A new read token keeps the secret its drafts are edited with, which only the author names.
    const write = kept?.[WRITE_TOKEN_SLOT];
    const credentials =
      change.token !== undefined ? { ...(write ? { [WRITE_TOKEN_SLOT]: write } : {}), token: { $secret: change.token } } : kept;
    const config = { ...saved, ...structuredClone(given), ...(credentials && Object.keys(credentials).length ? { credentials } : {}) };
    // An empty operation name clears the one kept: the query has a single operation now.
    if (config.operationName === '') delete config.operationName;
    // A Storyblok source's filters are cleared by "", and its region in Europe is saved as none, as the dialog saves it.
    if (adapter === 'storyblok') {
      if (config.contentType === '') delete config.contentType;
      if (config.startsWith === '') delete config.startsWith;
      if (config.resolveRelations === '') delete config.resolveRelations;
      // Saved as it is sent, as the dialog saves it: a space after a comma is no change to what it reads.
      const relations = storyblokRelations(config.resolveRelations);
      if (relations) config.resolveRelations = relations.join(',');
      if (config.region === 'eu') delete config.region;
    }
    // A sheet's link is saved as the address it is read at (#4556), as Connect external source saves it.
    if (adapter === 'csv' && typeof config.url === 'string') {
      const link = csvLink(config.url);
      if (!link.ok) return { message: link.problem };
      config.url = link.url;
    }
    if (change.mapping && existing?.converter)
      return {
        message: `“${existing.name}” puts its records in shape with its converter.mjs: change it with write_source_converter, not a mapping.`
      };
    const shape = change.mapping
      ? { mapping: change.mapping }
      : existing?.converter && typeof existing.converter.code === 'string'
        ? { converter: existing.converter.code }
        : existing?.mapping
          ? { mapping: structuredClone(existing.mapping) }
          : {};
    const removal = change.removal ?? existing?.removal;
    return {
      sourceId: existing?.id ?? freeSourceId(state, change.collectionId),
      name: (change.name ?? existing?.name ?? `${collection.settings.name} source`).trim(),
      adapter,
      collectionId: change.collectionId,
      config,
      ...shape,
      ...(removal !== undefined ? { removal } : {})
    } as SourceSettingsDraft;
  };

  const connect = async (
    change: SourceConnectChange,
    confirm: (review: SourceConnectReview) => Promise<boolean>,
    signal: AbortSignal
  ): Promise<SourceConnectResult> => {
    const fail = (message: string, recoverable = true, extra: { code?: string; issues?: SourceToolIssue[] } = {}): SourceConnectResult => ({
      ok: false,
      message,
      recoverable,
      ...extra
    });
    const project = deps.project();
    if (!project) return fail('No project is open.', false);
    const { state } = project;
    if (!Object.hasOwn(state.collections ?? {}, change.collectionId))
      return fail(`There is no collection "${change.collectionId.slice(0, 60)}".`);
    const existing = sourceOfCollection(state, change.collectionId);
    if (existing) {
      const leaked = await holdsUserSecret(project, existing);
      if (leaked) return fail(leaked.message, false, { code: leaked.code });
      // Where a source its own code reads is read from is the author's to change, as its converter is.
      if (readByItsCode(existing))
        return fail(
          `“${existing.name}” is read by its converter’s own fetchAll${typeof existing.converter?.code !== 'string' ? ', which is missing' : ''}: only the author changes how it is read, in Connect external source.`,
          false,
          { code: 'converter' }
        );
    }
    const draft = draftOf(state, change, existing);
    if ('message' in draft) return fail(draft.message, true, { issues: [{ stage: 'settings', message: draft.message }] });
    // A Shopify store is read only through the assistant's Shopify tools and their fixed requests (#3222), never with
    // a query of the model's own, whatever kind of source would send it.
    if (shopifyApiAddress(draft.config.url)) {
      const message =
        'That address is a Shopify store’s API, which the assistant reads only through its Shopify tools (list_shopify_catalogue), never with a query of its own. Nothing was connected.';
      return fail(message, false, { code: 'shopify', issues: [{ stage: 'settings', message }] });
    }
    const { secrets, approvals } = deps.stores(project);
    const made = await sourceDraftState(state, draft, secrets);
    if ('message' in made) return fail(made.message, true, { issues: [{ stage: 'settings', message: made.message }] });
    const projectId = state.manifest.projectId;
    // Each secret it names is one the author saved on this computer: the assistant names them, the author keeps them.
    let saved: string[];
    try {
      saved = await secrets.names(projectId);
    } catch (e) {
      return fail(`${(e as Error).message} The secrets it signs in with cannot be checked.`, false, { code: 'secrets' });
    }
    // Only those its Test and syncs read with: the secret a Sanity source edits drafts with is the author's alone (#4651).
    const named = sourceReadSecretNames(made.source);
    const missing = named.filter((n) => !saved.includes(n));
    const base = sourceFingerprint(existing ?? null);
    // Asked when it would be read somewhere the author has not allowed here: a new source, settings of one that send
    // anything else (or another secret, or in another place), or settings no one approved on this computer. Asked too
    // before Connect external source opens with them for a secret not saved yet: its Test would send them.
    const approved = !!existing && (await approvals.approved(projectId, existing).catch(() => false));
    const asked = !approved || sourceSendingKey(existing!) !== sourceSendingKey(made.source);
    // A request sent with POST may change something where it goes: only the author points one anywhere new, in Connect
    // external source. Settings of one they approved here, sending the same, are only tested as they approved them.
    if (asked && made.source.adapter === 'rest' && made.source.config.method === 'POST')
      return fail(
        `“${made.source.name}” is asked with POST, which may change something where it is sent: the author changes where and what it sends in Connect external source. Nothing was read or saved.`,
        false,
        { code: 'post' }
      );
    if (asked) {
      const review: SourceConnectReview = {
        collection: state.collections[change.collectionId].settings.name,
        kind: SOURCE_ADAPTERS[made.source.adapter].label,
        created: !existing,
        ...(existing ? { before: sourceEndpoint(existing) } : {}),
        after: sourceEndpoint(made.source),
        secrets: named,
        missing,
        changes: existing ? sourceRequestChanges(existing, made.source) : []
      };
      const allowed = await confirm(review);
      if (signal.aborted) return fail('Canceled', false, { code: 'cancelled' });
      if (!allowed) return fail('The author chose not to connect it. Nothing was read or saved.', false, { code: 'declined' });
    }
    if (missing.length)
      return { ok: false, code: 'missing-secrets', message: `Not saved on this computer yet: ${missing.join(', ')}.`, draft, missing };
    // Read only for the settings the author was asked about, in the project they were asked in.
    const now = deps.project();
    if (now !== project || sourceFingerprint(sourceOfCollection(now.state, change.collectionId) ?? null) !== base)
      return fail('The project changed while the author was asked. Nothing was read or saved: connect it again.', true, { code: 'stale' });
    // Offline: no name a picture's address gives is looked up while nothing is saved.
    const r = await sampleSource({ runner: deps.runner, secrets, signal }, made.state, made.source, { offline: true });
    if (deps.project() !== project) return fail('The project was closed before the source was tested.', false);
    if (!r.ok) {
      const line = /\(line (\d+)\)/.exec(r.message)?.[1];
      const stage: SourceToolIssue['stage'] =
        r.code === 'converter' ? 'run' : /could not be synced as it is/.test(r.message) ? 'collection' : 'records';
      // A website's address in place of its feed's (#4557): the feeds its page names, to connect one of them instead.
      if (r.feeds)
        return fail(
          // Without a signature any address may carry (#5364), as everything else a Test shows the assistant.
          withoutSignedUrls(
            `${r.message}\nThe feeds it names: ${r.feeds.feeds.map((f) => `${f.url}${f.title ? ` (“${f.title}”)` : ''}`).join(', ')}. Connect one as settings.url: the one the author asked for, or ask them which when it isn’t plain.`
          ),
          true,
          { ...(r.code ? { code: r.code } : {}), issues: [{ stage: 'records', message: 'The address is a website, not a feed.' }] }
        );
      return fail(r.message, r.code !== 'secrets' && r.code !== 'secret', {
        ...(r.code ? { code: r.code } : {}),
        issues: [{ stage, message: r.message, ...(line ? { line: Number(line) } : {}) }]
      });
    }
    if (r.raw.length && !r.total)
      return fail(
        `Its mapping gives no entries for the ${r.raw.length === 1 ? 'record' : 'records'} it read, so it would sync none: map where each record keeps its ID and title.`,
        true,
        { issues: [{ stage: 'records', message: 'It gives no entries.' }] }
      );
    const ticket = randomUUID();
    connections.set(ticket, {
      project: new WeakRef(project),
      sourceId: draft.sourceId,
      candidate: sourceFingerprint(made.source),
      was: existing ?? null
    });
    while (connections.size > 20) connections.delete(connections.keys().next().value!);
    return {
      ok: true,
      operation: { ...draft, type: 'source.upsert' } as EditOperation,
      grant: { sourceId: draft.sourceId, base, candidate: sourceFingerprint(draft as unknown as SourceDoc) },
      ticket,
      sourceId: draft.sourceId,
      isNew: !existing,
      asked,
      records: r.records,
      total: r.total,
      created: r.created,
      updated: r.updated,
      unchanged: r.unchanged,
      unpublished: r.unpublished,
      removed: r.removed,
      kept: r.kept,
      ...(r.droppedLinks ? { droppedLinks: r.droppedLinks } : {}),
      ...(r.cutText ? { cutText: r.cutText } : {}),
      ...(r.struckText ? { struckText: r.struckText } : {})
    };
  };

  /**
   * Once a tested connection has landed exactly as it was tested: its settings may be read, and sign in with the
   * secrets they name, on this computer. The author allowed them (or they send only what settings approved here did).
   */
  const approveConnect = async (ticket: string, runId: string | undefined): Promise<boolean> => {
    const t = connections.get(ticket);
    connections.delete(ticket);
    const project = t?.project.deref();
    if (!t || !project || deps.project() !== project) return false;
    const now = Object.hasOwn(project.state.sources ?? {}, t.sourceId) ? project.state.sources![t.sourceId] : undefined;
    if (!now || sourceFingerprint(now) !== t.candidate) return false;
    deps.landed?.(project, t.sourceId, t.was, runId);
    try {
      await deps.stores(project).approvals.approve(project.state.manifest.projectId, now);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Sync a source for run `runId` (#1964), only while its settings, as they are, were approved on this computer (saved
   * in Connect external source, or allowed when the assistant connected it): even one that signs in with nothing, so
   * an address changed outside the app is never read on the assistant's word.
   */
  const sync = async (sourceId: string, runId: string | undefined, signal: AbortSignal, allow?: string): Promise<SourceSyncResult> => {
    const project = deps.project();
    if (!project) return { ok: false, message: 'No project is open.' };
    if (!deps.sync || !runId) return { ok: false, message: 'Syncing a source is not available here.' };
    const source = Object.hasOwn(project.state.sources ?? {}, sourceId) ? project.state.sources![sourceId] : undefined;
    if (!source) return { ok: false, message: 'That source is no longer in the project.' };
    const leaked = await holdsUserSecret(project, source);
    if (leaked) return { ok: false, code: leaked.code, message: leaked.message };
    if (
      !(await deps
        .stores(project)
        .approvals.approved(project.state.manifest.projectId, source)
        .catch(() => false))
    )
      return {
        ok: false,
        code: 'unapproved',
        message: `“${source.name}”’s settings, as they are, were not saved or allowed on this computer, so the assistant does not sync it. Connect it again with connect_external_source (the author is asked first), or the author saves it in Connect external source.`
      };
    // Stopped while it waits its turn behind another import: the run hears so at once, and the sync, when its turn
    // comes, lands nothing (its project's sync sees the run has ended).
    const stopped = new Promise<SourceSyncResult>((resolve) => {
      if (signal.aborted) resolve({ ok: false, message: 'Canceled' });
      else signal.addEventListener('abort', () => resolve({ ok: false, message: 'Canceled' }), { once: true });
    });
    return Promise.race([deps.sync(project, sourceId, runId, signal, allow), stopped]);
  };

  /**
   * `r` with none of the user's saved secrets in its message (#1964): a failure can quote any source's name, and
   * settings edited outside the app can hold anything in one, another source's too.
   */
  const redacted = async <T extends { ok: boolean; message?: string; issues?: SourceToolIssue[] }>(
    r: T,
    project: AgentSourceProject | null
  ): Promise<T> => {
    if (r.ok || !project) return r;
    let values: string[];
    try {
      values = await deps.stores(project).secrets.values(project.state.manifest.projectId);
    } catch {
      return {
        ...r,
        message: 'It could not be checked for your secrets, so what went wrong is not shown.',
        ...(r.issues ? { issues: [] } : {})
      } as T;
    }
    return {
      ...r,
      ...(typeof r.message === 'string' ? { message: redactSecrets(r.message, values) } : {}),
      ...(r.issues ? { issues: r.issues.map((i) => ({ ...i, message: redactSecrets(i.message, values) })) } : {})
    } as T;
  };

  return (signal, runId, reads = signal) => ({
    inspect: (sourceId, fingerprint) => linked(reads, (s) => inspect(sourceId, fingerprint, s)),
    verify: (sourceId, change) => linked(reads, (s) => verify(sourceId, change, s)),
    approve,
    // Redacted with the secrets of the project the call began in, even one closed since.
    connect: (change, confirm) => {
      const project = deps.project();
      return linked(reads, (s) => connect(change, confirm, s)).then((r) => redacted(r, project));
    },
    approveConnect: (ticket) => approveConnect(ticket, runId),
    sync: (sourceId, allow) => {
      const project = deps.project();
      return linked(signal, (s) => sync(sourceId, runId, s, allow)).then((r) => redacted(r, project));
    }
  });
}
