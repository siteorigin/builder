/**
 * Commands besides the edit pipeline itself: the editing mode, recording publications, the clipboard, form routing
 * grants, asset files, and the checks worked out from a state (diagnostics, saving problems, usages, theme updates).
 * ProjectSession delegates each of these to the function of the same name here, handing itself over as the host:
 * serialization, revision order and the commit pipeline stay the session's.
 */
import { readFileSync } from 'node:fs';
import { MAX_COPY_NAME, ownProjectName } from '@shared/project-name';
import type { ComponentDefinition, ProjectState, PublishedDoc } from '@shared/types';
import { PUBLISHED_FILE, withPublished } from '@shared/published';
import { deliveredEntries, scheduleClock } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { MissingAssetFiles } from '@shared/api';
import { assetUsages as assetUsagesOf, captureClipboard, type Clipboard } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { frozen } from '@shared/frozen';
import { getTheme, NO_THEME, packsGeneration, themePinProblem } from '@catalogue/index';
import type { FormRoutingGrant } from '@engine/form-routing';
import type { FormRoutingGrants } from './form-routing-grants';
import {
  adviceValidation,
  type AdviceValidation,
  blocksSaving,
  coreValidation,
  type CoreValidation,
  type Diagnostic,
  introducedDiagnostics,
  joinValidation
} from '@pipeline/validate';
import { isSampleFinding, keptSampleKey, withoutKeptSamples } from '@pipeline/sample-content';
import { contentModeOn } from '@pipeline/content-mode';
import { findMissingAssetFiles } from './asset-files';
import type { WriteFailure } from './save-error';
import { type ThemeUpdates, themeUpdates as themeUpdatesOf } from '@engine/theme-updates';
import { generationDay } from '@generator/collection-query';
import type { Keeper, ValidationCache } from '@engine/validation-cache';
import { toJson } from './fsutil';
import { collectionPathOf, DOC_DIR, MANIFEST_FILE } from './documents';
import type { ActiveRunInfo, PersistOptions, ReadOnlyInfo, SessionEvent } from './session-types';
import { browserGlobalDiagnostics, DiskConflictError, FATAL_CODES, missingCodeMessage, PAGE_DOC } from './session-shared';
import { codeMarkupDiagnostics } from './code-markup-health';
import { cachedCodeNames } from '../code-names-cache';

const SITE_DOC = `${DOC_DIR}/site.json`;

/** How many recent copies a session keeps for Paste. */
const CLIPBOARD_LIMIT = 5;

/** `state` with `published` as its record of exported addresses (none when it is undefined). */
function withRecord(state: ProjectState, published: PublishedDoc | undefined): ProjectState {
  const next = { ...state };
  if (published) next.published = published;
  else delete next.published;
  return next;
}

/**
 * What these commands and checks needs of the project session: ProjectSession itself, as its delegates hand it over
 * (session.ts checks that it has each of these).
 */
export interface CommandsHost {
  readonly absentSources: Set<string>;
  readonly activeRun: ActiveRunInfo | null;
  assetCheck: number;
  assetLook: Promise<boolean>;
  checksOf: (state: ProjectState) => {
    core?: CoreValidation;
    advice?: AdviceValidation;
    diagnostics?: Diagnostic[];
    saving?: Diagnostic[];
    usages?: Record<string, number>;
    updates?: ThemeUpdates;
  };
  clipboards: Clipboard[];
  coreOf: (state: ProjectState) => CoreValidation;
  readonly derived: WeakMap<
    ProjectState,
    {
      packs: number;
      day: string;
      core?: CoreValidation;
      advice?: AdviceValidation;
      diagnostics?: Diagnostic[];
      saving?: Diagnostic[];
      usages?: Record<string, number>;
      updates?: ThemeUpdates;
    }
  >;
  readonly dir: string;
  diskConflict: (e: DiskConflictError) => NonNullable<ApplyResult['error']>;
  documentDiagnostics: (state: ProjectState) => Diagnostic[];
  keptSamples: { kept: ReadonlySet<string>; fixtures: ReadonlySet<string> };
  local: (...parts: string[]) => string;
  memo: <K extends 'advice' | 'diagnostics' | 'saving' | 'usages' | 'updates'>(
    state: ProjectState,
    key: K,
    compute: (state: ProjectState) => NonNullable<
      {
        core?: CoreValidation;
        advice?: AdviceValidation;
        diagnostics?: Diagnostic[];
        saving?: Diagnostic[];
        usages?: Record<string, number>;
        updates?: ThemeUpdates;
      }[K]
    >
  ) => {
    core?: CoreValidation;
    advice?: AdviceValidation;
    diagnostics?: Diagnostic[];
    saving?: Diagnostic[];
    usages?: Record<string, number>;
    updates?: ThemeUpdates;
  }[K] & {};
  missingAssets: MissingAssetFiles[];
  missingCode: () => Diagnostic[];
  readonly pending: Map<string, string | null>;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  problemsOf: (state: ProjectState) => Diagnostic[];
  readonly readOnly: ReadOnlyInfo | null;
  readonly revision: number;
  readonly routingGrants: FormRoutingGrants;
  savingProblems: (state: ProjectState) => Diagnostic[];
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly state: ProjectState;
  usageParts: (state: ProjectState) => Keeper | undefined;
  readonly validation: ValidationCache;
  writeBlocked: () => Promise<ApplyResult | null>;
  readonly writeFailures: WeakMap<object, WriteFailure>;
}

/**
 * Whether `e` is what a save this session tried to write threw, and if so what became of that save (see WriteFailure).
 * Null for any other error.
 */
export function writeFailure(session: CommandsHost, e: unknown): WriteFailure | null {
  return e && typeof e === 'object' ? (session.writeFailures.get(e) ?? null) : null;
}

/** Whether the journal on disk still names the revision a save making `revision` gave it: not one put in its place since. */
export function journalOf(session: CommandsHost, revision: number): boolean {
  try {
    return (JSON.parse(readFileSync(session.local('journal.json'), 'utf8')) as { revision?: unknown } | null)?.revision === revision;
  } catch {
    return false;
  }
}

/**
 * Record the page addresses an export delivered (`live`, the published project it was built from), its posts' among
 * them, so a page or post that moves from one keeps it working (see shared/published). `day` is the one its files
 * listed dated entries on (#4227): an index's pages and archives are those it had that day. Only the record is written, outside History: no undo, and
 * no AI request running meanwhile, takes back an export. Null once it is recorded, or the reason it could not be.
 */
export function recordPublished(session: CommandsHost, live: ProjectState, day?: string): Promise<string | null> {
  return session.serialize(async () => {
    const published = withPublished(session.state.published, live, deliveredEntries(live), deliveredArchives(live, day));
    if (!published) return null;
    const blocked = await session.writeBlocked();
    if (blocked) return blocked.error?.message ?? 'The project can’t be saved right now.';
    // An AI request running now started before the record changed: the record is part of where it started, so
    // finishing, undoing or reverting the request never adds or takes back the export.
    const run = session.activeRun;
    const started = run ? { before: run.before.get(PUBLISHED_FILE), state: run.beforeState } : null;
    if (run) {
      run.before.set(PUBLISHED_FILE, toJson(published));
      run.beforeState = withRecord(run.beforeState, published);
    }
    try {
      await session.persist(withRecord(session.state, published), { label: 'Record exported addresses', history: false, source: 'system' });
    } catch (e) {
      if (run && started) {
        if (started.before === undefined) run.before.delete(PUBLISHED_FILE);
        else run.before.set(PUBLISHED_FILE, started.before);
        run.beforeState = started.state;
      }
      return e instanceof Error && e.message ? e.message : String(e);
    }
    return null;
  });
}

/**
 * Turn Content mode (#2403) on or off: how this working copy opens for editing, kept in its manifest. Saved outside
 * History, so no Undo turns it on or off, and never while the AI works (its checkpoint holds the manifest as it was).
 */
export function setEditingMode(session: CommandsHost, mode: 'full' | 'content'): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'Stop the AI before changing Content mode.', recoverable: true }
      };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    if (contentModeOn(session.state) === (mode === 'content')) return { ok: true, revision: session.revision };
    const { editingMode: _was, ...manifest } = session.state.manifest;
    void _was;
    try {
      await session.persist(
        { ...session.state, manifest: mode === 'content' ? { ...manifest, editingMode: 'content' } : manifest },
        { label: mode === 'content' ? 'Turn on Content mode' : 'Unlock design editing', history: false, source: 'user' }
      );
    } catch (e) {
      if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
      throw e;
    }
    return { ok: true, revision: session.revision };
  });
}

/**
 * Turn on or off updating the live site when publishing posts (#3069), kept in the manifest as Content mode is:
 * saved outside History, so no Undo changes it, and never while the AI works (its checkpoint holds the manifest).
 */
export function setPublishPostsLive(session: CommandsHost, on: boolean): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'Stop the AI before changing how posts are published.', recoverable: true }
      };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    if (!!session.state.manifest.publishPostsLive === on) return { ok: true, revision: session.revision };
    const { publishPostsLive: _was, ...manifest } = session.state.manifest;
    void _was;
    try {
      await session.persist(
        { ...session.state, manifest: on ? { ...manifest, publishPostsLive: true } : manifest },
        {
          label: on ? 'Update the live site when publishing posts' : 'Stop updating the live site when publishing posts',
          history: false,
          source: 'user'
        }
      );
    } catch (e) {
      if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
      throw e;
    }
    return { ok: true, revision: session.revision };
  });
}

/**
 * Give the project a name of its own (#4144), as Recent projects, the toolbar and the window title show it, or clear it
 * with an empty name so it follows its site's name again: ProjectManifest.workingCopyName, which the site's name never
 * changes. Saved outside History, as the other private settings are, and never while the AI works.
 */
export function setProjectName(session: CommandsHost, raw: string): Promise<ApplyResult> {
  return session.serialize(async () => {
    const name = ownProjectName(raw);
    if (name.length > MAX_COPY_NAME)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'INVALID_ARGUMENT', message: `Use a name of up to ${MAX_COPY_NAME} characters.`, recoverable: true }
      };
    if (session.activeRun)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: 'Stop the AI before renaming the project.', recoverable: true }
      };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const { workingCopyName: was, ...manifest } = session.state.manifest;
    if ((was ?? '') === name) return { ok: true, revision: session.revision };
    try {
      await session.persist(
        { ...session.state, manifest: name ? { ...manifest, workingCopyName: name } : manifest },
        { label: name ? 'Rename project' : 'Name project after its site', history: false, source: 'user' }
      );
    } catch (e) {
      if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
      throw e;
    }
    return { ok: true, revision: session.revision };
  });
}

/**
 * Take a copy of page content for the editor's Paste, as it is now, so the paste does not depend on the
 * original. `expectedRevision` is the revision the editor showed when Copy was pressed: a change that landed
 * since (another window, a file edited outside the app) could make the copy differ from what was on screen.
 */
export function copy(
  session: CommandsHost,
  pageId: string,
  nodeId: string | readonly string[],
  expectedRevision: number
): Promise<{ ok: boolean; clipboardId?: string; message?: string }> {
  // Reads the project and keeps the copy in memory: nothing is written, so no lock claim is needed.
  return session.serialize(async () => {
    if (expectedRevision !== session.revision) return { ok: false, message: 'The project changed while copying. Copy it again.' };
    try {
      const clip = captureClipboard(session.state, pageId, nodeId);
      session.clipboards = [...session.clipboards.slice(-(CLIPBOARD_LIMIT - 1)), clip];
      return { ok: true, clipboardId: clip.id };
    } catch (e) {
      if (e instanceof EngineError) return { ok: false, message: e.message };
      throw e;
    }
  }, false);
}

/**
 * The grant for a form routing review this session filed (`apply`'s refusal), once the user allowed it when the app
 * asked them: the app's own call, never the model's (agent/orchestrator.ts). Null when the review is not one this
 * session filed, was already granted, was filed under another run, or the project changed since: what the user saw
 * is no longer what would land.
 */
export function grantFormRouting(session: CommandsHost, reviewId: string): FormRoutingGrant | null {
  return session.routingGrants.grant(reviewId, session.revision, session.activeRun?.id ?? null);
}

/** The definitions a batch's `component.import` brought or kept from the theme, as they are in `next`. */
export function importedComponents(
  session: CommandsHost,
  next: ProjectState,
  ops: EditOperation[],
  results: Array<Record<string, unknown>>
): ComponentDefinition[] {
  const at = ops.findIndex((o) => o.type === 'component.import');
  const ids = (results[at]?.definitionIds as unknown[] | undefined) ?? [];
  return ids.flatMap((id) => (typeof id === 'string' && Object.hasOwn(next.components, id) ? [next.components[id]] : []));
}

/**
 * Look for the library's image files again. True when what is missing changed; an older check that finishes after a
 * newer one started changes nothing, and resolves only once that newer one has landed, so whoever awaits any check
 * reads `missingAssets` as at least as new as the moment they asked (a folder watch's check starting during an
 * explicit one never leaves the explicit one's caller reading the state from before both).
 */
export function refreshAssetFiles(session: CommandsHost): Promise<boolean> {
  const check = ++session.assetCheck;
  const look = (async () => {
    const found = await findMissingAssetFiles(session.dir, session.state.assets.assets);
    if (check !== session.assetCheck) {
      await session.assetLook.catch(() => false);
      return false;
    }
    if (JSON.stringify(found) === JSON.stringify(session.missingAssets)) return false;
    // Frozen: never changed in place, and the editor's feed turns it into text once (#4291).
    session.missingAssets = frozen(found);
    return true;
  })();
  session.assetLook = look;
  return look;
}

/** What this opening's workspace state says of sample content: kept as it is, and placed by the showcase on purpose. */
export function keepSamples(session: CommandsHost, kept: readonly string[] | undefined, fixtures: readonly string[] | undefined) {
  const strings = (v: readonly unknown[] | undefined) =>
    new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string'));
  session.keptSamples = { kept: strings(kept), fixtures: strings(fixtures) };
}

/**
 * Which of the sample content kept as it is (`kept`) `state` still shows, in order, for an editable export to carry
 * (#6374): never one kept of content changed or removed since, which is no more than this project's past. None when
 * the state cannot be checked.
 */
export function reviewedSamples(session: CommandsHost, state: ProjectState, kept: ReadonlySet<string>): string[] {
  if (!kept.size) return [];
  try {
    const keys = new Set(session.problemsOf(state).filter(isSampleFinding).map(keptSampleKey));
    return [...keys].filter((k) => kept.has(k)).sort();
  } catch {
    return [];
  }
}

/**
 * What Project health and the assistant are told in place of the project's checks while they wait: with no theme
 * installed at all (a fresh install, #5060) every check that reads the theme (site styles, fonts, colours, contrast)
 * would be made against none, so none is made, and this says why, as the command line's doctor does, rather than
 * passing the project as sound. Once its theme is installed and the project opened again, it is checked as ever.
 * Undefined when a theme is registered.
 */
function checksWait(session: CommandsHost): Diagnostic | undefined {
  const { themeId } = session.state.site;
  if (getTheme(themeId) !== NO_THEME) return undefined;
  const why = themePinProblem(session.state) ?? `The theme "${themeId}" is not installed.`;
  return { severity: 'error', code: 'THEME_UNAVAILABLE', message: `${why} The project is checked once its theme is installed.` };
}

/**
 * Document problems, without the sample content the author kept as it is. File conflicts are reported separately
 * (`conflicts`), with their actions, never twice.
 */
export function diagnostics(session: CommandsHost): Diagnostic[] {
  try {
    const missing = session.missingCode();
    const waiting = checksWait(session);
    if (waiting) return [...missing, waiting];
    const problems = session.documentDiagnostics(session.state);
    return missing.length ? [...missing, ...problems] : problems;
  } catch (e) {
    // A project from a newer version may not follow this version's shapes; it is open read-only anyway.
    if (session.readOnly) return [];
    throw e;
  }
}

/**
 * The advice Project health shows of the open project's state (adviceOf), when it has been worked out already, or
 * when it is quick to work out: every document but one (the page an edit of its content changed) has its advice kept
 * from a state validated in the same context. Undefined when more would be checked again (#4292).
 */
export function adviceReady(session: CommandsHost): AdviceValidation | undefined {
  const state = session.state;
  const known = session.checksOf(state).advice;
  if (known || session.validation.unadvised(state) > 1) return known;
  return adviceOf(session, state);
}

/**
 * Document problems as `diagnostics` gives them, but with `advice` in place of the state's own, which is not worked
 * out (#4292): the advice of a state before, shown while this state's is worked out after its snapshot has been sent.
 * The checks of this state that a save gate makes are its own.
 */
export function diagnosticsWith(session: CommandsHost, advice: AdviceValidation): Diagnostic[] {
  try {
    const missing = session.missingCode();
    const waiting = checksWait(session);
    if (waiting) return [...missing, waiting];
    const problems = withoutKeptSamples(
      problemsWith(session, session.state, advice),
      session.keptSamples.kept,
      session.keptSamples.fixtures
    );
    return missing.length ? [...missing, ...problems] : problems;
  } catch (e) {
    if (session.readOnly) return [];
    throw e;
  }
}

/**
 * What Project health finds wrong with `state`'s documents (this session's state or one it held, such as the one a
 * live session's guests are sent), without the sample content the author kept as it is: nothing read from disk, so
 * nothing of this computer's own. Worked out once per state.
 */
export function documentDiagnostics(session: CommandsHost, state: ProjectState): Diagnostic[] {
  try {
    return withoutKeptSamples(session.problemsOf(state), session.keptSamples.kept, session.keptSamples.fixtures);
  } catch (e) {
    if (session.readOnly) return [];
    throw e;
  }
}

/**
 * Project code components whose file was not there when the project was read (#1540), named with their file: their
 * pages can't be built until it is put back or the component is removed. A file held as a conflict is said there.
 */
export function missingCode(session: CommandsHost): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const def of Object.values(session.state.components)) {
    if (
      def.kind !== 'code' ||
      def.owner !== 'project' ||
      !def.sourcePath ||
      !session.absentSources.has(def.sourcePath) ||
      session.pending.has(def.sourcePath)
    )
      continue;
    out.push({
      severity: 'error',
      code: 'CODE_SOURCE_MISSING',
      owner: { kind: 'component', id: def.id },
      site: def.sourcePath,
      message: missingCodeMessage(def.name, def.sourcePath)
    });
  }
  return out;
}

/** How many places use each library asset. */
export function assetUsages(session: CommandsHost): Record<string, number> {
  return session.memo(session.state, 'usages', (st) => assetUsagesOf(st, session.usageParts(st)));
}

/** What asset usage may keep from the last state's count: none when the state cannot be read for validation (read-only). */
export function usageParts(session: CommandsHost, state: ProjectState) {
  try {
    return session.validation.keeper(state);
  } catch {
    return undefined;
  }
}

/** Theme components with a newer version available, judging code versions by what their code shows. */
export function themeUpdates(session: CommandsHost): ThemeUpdates {
  return session.memo(session.state, 'updates', (st) => themeUpdatesOf(st, cachedCodeNames));
}

/** Every problem `validateState` finds in `state`, as Project health shows them, worked out once. */
export function problemsOf(session: CommandsHost, state: ProjectState): Diagnostic[] {
  return session.memo(state, 'diagnostics', (st) => problemsWith(session, st, adviceOf(session, st)));
}

/** The advice only Project health shows of `state` (adviceValidation), worked out once. */
function adviceOf(session: CommandsHost, state: ProjectState): AdviceValidation {
  return session.memo(state, 'advice', (st) => {
    // The save gate's checks first, as the whole check makes them: each document they keep a part of (a theme's
    // component, which the advice never reads) is kept before the advice is, and so counts as advised (#4292).
    session.coreOf(st);
    const advice = adviceValidation(st, session.validation);
    session.validation.advised(st);
    return advice;
  });
}

/** What Project health shows of `state` with `advice` among its other problems, in the order `validateState` gives them. */
function problemsWith(session: CommandsHost, state: ProjectState, advice: AdviceValidation): Diagnostic[] {
  return [...joinValidation(session.coreOf(state), advice), ...browserGlobalDiagnostics(state), ...codeMarkupDiagnostics(state)];
}

/** Problems that stop a state from being saved. */
export function savingProblems(session: CommandsHost, state: ProjectState): Diagnostic[] {
  return session.memo(state, 'saving', (st) => session.coreOf(st).core.filter(blocksSaving));
}

/**
 * What a save gate checks of `state` (`validateState` without the advice), worked out once: the save gate and Project
 * health share it, so the edit that makes a state checks it once and the snapshot adds only the advice. Always worked
 * out inside the check that asks for it (`saving` or `diagnostics`), whose time it is.
 */
export function coreOf(session: CommandsHost, state: ProjectState): CoreValidation {
  const checks = session.checksOf(state);
  return (checks.core ??= coreValidation(state, session.validation));
}

/**
 * What makes `state` unsafe to generate from (FATAL_CODES), in the order Project health lists it: found by the save
 * gate's checks alone (coreOf), so opening or reading a project in again never waits for the advice (#4397). None for a
 * project open read-only whose documents can't be checked, as Project health finds none there (diagnostics).
 */
export function fatalProblems(session: CommandsHost, state: ProjectState): Diagnostic[] {
  try {
    return session.coreOf(state).core.filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  } catch (e) {
    if (session.readOnly) return [];
    throw e;
  }
}

/**
 * The problems stopping `next` from being saved that the open project does not already have: an external change is
 * refused for what it brings in, as an edit is, not for an older problem it leaves as it was.
 */
export function introducedProblems(session: CommandsHost, next: ProjectState): Diagnostic[] {
  return introducedDiagnostics(session.savingProblems(session.state), session.savingProblems(next), { byNode: true });
}

/**
 * What a committed state keeps of the checks of the state it replaced. Its theme updates, while there were none and
 * the commit changed only pages, collection entries, the site document and the manifest (which a site rename keeps
 * in step, #2755), naming the same theme: with none, theme updates read only the installed theme components, the
 * site's theme and the packs, under the same packs (checksOf). Never an offer of a newer release of the site's theme
 * (#5353), which reads the fonts its pages choose.
 */
export function carryChecks(session: CommandsHost, from: ProjectState, to: ProjectState, changed: readonly string[]) {
  const had = session.derived.get(from);
  const updates = had?.packs === packsGeneration() ? had.updates : undefined;
  // A newer release of the site's theme reads its styles and fonts too, which such a commit can change (#5353).
  if (!updates || updates.available.length || updates.kept.length || updates.release || from.site.themeId !== to.site.themeId) return;
  if (
    !changed.every(
      (path) => path === SITE_DOC || path === MANIFEST_FILE || PAGE_DOC.test(path) || collectionPathOf(path)?.entryId !== undefined
    )
  )
    return;
  session.checksOf(to).updates ??= updates;
}

export function checksOf(session: CommandsHost, state: ProjectState) {
  let checks = session.derived.get(state);
  // Worked out under the packs as they were: once they are loaded again (a theme installed, or a development release
  // reloaded, #3781), the theme's components and what is checked against them may have changed. Likewise on another
  // day archives are listed on, when an index listing entries by date (#4227) has other archive pages.
  // And once a scheduled entry's time has come (#5504): its page, and the lists that show it, are checked then.
  const day = `${generationDay(state)} ${scheduleClock(state)}`;
  if (checks?.packs !== packsGeneration() || checks.day !== day) session.derived.set(state, (checks = { packs: packsGeneration(), day }));
  return checks;
}
