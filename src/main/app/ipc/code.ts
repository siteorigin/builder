/**
 * The editor's requests about a project's code, packages, files on disk, and the drafts of both.
 */
import { app } from 'electron';
import { join } from 'node:path';
import type { ConflictChoice, SourceManifest } from '@shared/api';
import type { ComponentPreviewStep } from '@shared/component-preview';
import { sourceExportOptions, BAD_SOURCE_EXPORT_OPTIONS } from '../../controller';
import { projectTokenVars } from '../../codecheck';
import { codeContractNames, codePropsTaken, checkSvelteSource } from '../../codecheck-offload';
import { designCalled } from '@generator/index';
import { normalizeProperties } from '@engine/schema';
import { createDraftCopies } from '../../draft-copies';
import { declareCodeNames } from '@engine/definitions';
import { controlParts } from '@shared/part-variables';
import type { ComponentDefinition } from '@shared/types';
import { controller } from '../services';
import { previewComponents, inspectLayout } from '../preview-requests';
import { responsiveChecks } from '../assistant';
import { handle } from './handle';

export function registerCodeRequests() {
  handle('project:retryPreview', (attempt?: unknown) => controller.retryPreview(attempt));
  handle('project:prepareComponentPreview', (spec: unknown) => controller.prepareComponentPreview(spec));
  handle('project:releaseComponentPreview', (key: unknown) => controller.releaseComponentPreview(key));
  handle('project:componentThumb', (definitionId: unknown, opening: unknown, have?: unknown, variants?: unknown) =>
    controller.componentThumb(definitionId, opening, have, variants)
  );
  handle('project:repairDependencies', () => controller.repairDependencies());
  handle('project:packages', () => controller.projectPackages());
  handle('project:reviewPackageChange', (change: unknown, opening: unknown, id: unknown) =>
    controller.reviewPackageChange(change, opening, id)
  );
  handle('project:applyPackageChange', (opening: unknown, token: unknown, id: unknown) =>
    controller.applyPackageChange(opening, token, id)
  );
  handle('project:rollbackPackageChange', (opening: unknown, undo: unknown, id: unknown) =>
    controller.rollbackPackageChange(opening, undo, id)
  );
  handle('project:cancelPackageChange', (opening: unknown, id?: unknown) => controller.cancelPackageChange(opening, id));
  handle('project:setPackageRegistryConsent', (opening: unknown, allowed: unknown) =>
    controller.setPackageRegistryConsent(opening, allowed)
  );
  handle('project:searchPackages', (opening: unknown, query: unknown) => controller.searchPackages(opening, query));
  handle('project:packageDetails', (opening: unknown, name: unknown, version: unknown) =>
    controller.packageDetails(opening, name, version)
  );
  handle('project:cancelPackageLookups', (opening: unknown) => controller.cancelPackageLookups(opening));
  handle('project:checkPackageUpdates', (opening: unknown) => controller.checkPackageUpdates(opening));
  handle('project:checkPackageAdvisories', (opening: unknown) => controller.checkPackageAdvisories(opening));
  handle('project:setPackageAdvisoryConsent', (opening: unknown, allowed: unknown) =>
    controller.setPackageAdvisoryConsent(opening, allowed)
  );
  handle('project:cancelPackageChecks', (opening: unknown) => controller.cancelPackageChecks(opening));
  handle('project:checkResponsiveLayout', (opening: unknown, pageId: unknown) => responsiveChecks.check(opening, pageId));
  handle('project:cancelResponsiveLayout', (opening: unknown) => responsiveChecks.cancel(opening));
  handle('project:packageUsage', (opening: unknown, name: unknown) => controller.packageUsage(opening, name));
  handle('project:readSource', (id: unknown) => controller.readSource(id));
  handle('project:codeFiles', (opening: string) => controller.codeFiles(opening));
  handle('project:readCodeFile', (opening: string, path: string) => controller.readCodeFile(opening, path));
  handle('project:saveCodeFile', (opening: string, path: string, text: string, expectedHash: string) =>
    controller.saveCodeFile(opening, path, text, expectedHash)
  );
  handle('project:createCodeFile', (opening: unknown, path: unknown) => controller.createCodeFile(opening, path));
  handle('project:renameCodeFile', (opening: unknown, from: unknown, to: unknown, expectedHash: unknown) =>
    controller.renameCodeFile(opening, from, to, expectedHash)
  );
  handle('project:deleteCodeFile', (opening: unknown, path: unknown, expectedHash: unknown) =>
    controller.deleteCodeFile(opening, path, expectedHash)
  );
  handle('project:openInEditor', (opening: string, target: unknown) => controller.openInEditor(opening, target));
  handle('project:runCheck', (opening: string, task: unknown) => controller.runProjectCheck(opening, task));
  handle('project:stopCheck', (opening: string, runId: string) => controller.stopProjectCheck(opening, runId));
  handle('project:checks', (opening: string) => controller.projectChecks(opening));
  handle('project:previewLog', (opening: string, since: number) => controller.previewLog(opening, since));
  handle('project:codeIntel', (opening: unknown, query: unknown) => controller.codeIntel(opening, query));
  handle('project:generatedSource', (kind: unknown, id: unknown) => controller.generatedSource(kind, id));
  handle('project:restoreGenerated', (p: unknown) => controller.restoreGenerated(p));
  handle(
    'project:resolveConflict',
    (p: string, choice: ConflictChoice, opts?: { expect?: unknown; opening?: unknown; content?: unknown }) =>
      controller.resolveConflict(p, choice, opts && typeof opts === 'object' ? opts : undefined)
  );
  handle('project:compareConflict', (p: unknown) =>
    typeof p === 'string' ? controller.compareConflict(p) : { ok: false, message: 'That file is no longer in conflict.' }
  );
  handle('project:compareCloudCopy', (p: unknown) => controller.compareCloudCopy(p));
  handle('project:resolveCloudCopy', (p: unknown, choice: unknown, opts?: { expect?: unknown; opening?: unknown }) =>
    controller.resolveCloudCopy(p, choice, opts && typeof opts === 'object' ? opts : undefined)
  );
  handle('project:readSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.readSavedCopy(id) : { ok: false, message: 'That saved copy is no longer listed.' }
  );
  handle('project:dismissSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.dismissSavedCopy(id) : { ok: false, message: 'That saved copy is no longer listed.' }
  );
  handle('project:restoreSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.restoreSavedCopy(id) : { ok: false, message: 'That saved copy can’t be put back on the list.' }
  );
  handle('project:unlock', () => controller.unlock());
  handle('project:setEditingMode', (opening: unknown, mode: unknown) => controller.setEditingMode(opening, mode));
  handle('project:setPublishPostsLive', (opening: unknown, on: unknown) => controller.setPublishPostsLive(opening, on));
  handle('project:setProjectName', (opening: unknown, name: unknown) => controller.setProjectName(opening, name));
  handle('project:saveLocalState', (s, key) => controller.saveLocalState(s, key));
  handle('project:dismissStartupBrief', (opening) => controller.dismissStartupBrief(opening));
  handle('project:keptDrafts', (opening: unknown) => controller.keptDraftsOf(opening));
  handle('project:keepDraft', (opening: unknown, draft: unknown) => controller.keepDraft(opening, draft));
  handle('project:dropDraft', (opening: unknown, id: unknown, upTo: unknown) => controller.dropDraft(opening, id, upTo));
  handle('project:validateSource', async (source: string, manifest?: unknown) => {
    // The project the code is checked against, taken before anything is awaited: the checks run in the compile workers
    // (#4280), and the project may change while they do.
    const session = controller.session;
    const state = session?.state;
    // The slots and parts the code declares by itself, as saving it declares them, so a slot it shows is checked.
    const contract: Pick<ComponentDefinition, 'kind' | 'parts' | 'slots' | 'handles'> = {
      kind: 'code',
      parts: { root: { nodeId: 'root', label: 'Root' } }
    };
    // The properties being edited (or the component's own) and its axes, which a user's code is warned against.
    const given = manifest && typeof manifest === 'object' ? (manifest as SourceManifest) : {};
    const def =
      typeof given.definitionId === 'string' && state && Object.hasOwn(state.components, given.definitionId)
        ? state.components[given.definitionId]
        : undefined;
    const draft =
      given.properties && typeof given.properties === 'object' && !Array.isArray(given.properties)
        ? (given.properties as Record<string, unknown>)
        : undefined;
    // The draft as saving would store it, its defaults filled in; one saving would refuse is checked as it stands.
    let properties = draft ? (draft as ComponentDefinition['properties']) : def?.properties;
    if (draft && state)
      try {
        properties = normalizeProperties(draft, state);
      } catch {
        // Saving refuses the draft and says why; the code is still held to what the draft names.
      }
    const held = properties
      ? { manifest: { properties, variantAxes: def?.variantAxes, designFile: !!(state && def && designCalled(state, def)) } }
      : {};
    // Every project file it imports must be there: compiling it alone never notices one missing.
    const modules = session
      ? { modules: session.draftModules(String(source), typeof given.definitionId === 'string' ? given.definitionId : undefined) }
      : {};
    const tokens = state ? { tokens: projectTokenVars(state) } : {};
    // The npm packages the project declares, which a developer's code may import (#1480).
    const packages = session ? { packages: await session.declaredPackages() } : {};
    // What the code takes from $props(), so the editor can declare its properties from it: asked with its names.
    const [names, props] = await Promise.all([
      codeContractNames(String(source)),
      codePropsTaken(String(source), {
        variantAxes: def?.variantAxes,
        designFile: !!(state && def && designCalled(state, def)),
        // Its defaults compared with the properties' as the check below compares them, so the editor's review of the
        // differences and its warnings agree (#5954).
        ...(properties ? { properties } : {})
      })
    ]);
    // The parts its layout controls are set on or drag (#6333), which the code must keep showing, setting and reading, as
    // saving it will hold it to.
    if (def?.kind === 'code' && def.owner === 'project') {
      for (const id of controlParts(def)) contract.parts[id] = def.parts[id];
      if (def.handles) contract.handles = def.handles;
    }
    if (names) declareCodeNames(contract, names);
    const problems = await checkSvelteSource(String(source), { contract, ...held, ...modules, ...packages, ...tokens });
    const errors = problems.filter((p) => p.severity === 'error');
    return {
      ok: errors.length === 0,
      errors: errors.map((e) => (e.line ? `Line ${e.line}: ` : '') + e.message),
      diagnostics: problems,
      props
    };
  });
  // Save's last step: resolves once the project's queued writes are on disk, saying whether they all got there.
  handle('project:flush', (opening?: unknown) => controller.flush(typeof opening === 'string' ? opening : undefined));
  // Text typed and not saved yet (#3838): kept in the app's own data folder for the project open, read back by the
  // editor that opens it next (after a crash, or the app killed).
  const draftCopies = createDraftCopies({
    root: () => join(app.getPath('userData'), 'editor-drafts'),
    project: (opening) => controller.draftCopyProject(opening)
  });
  handle('project:draftCopies', (opening: unknown) => draftCopies.list(opening));
  handle('project:keepDraftCopies', (opening: unknown, token: unknown, seq: unknown, copies: unknown) =>
    draftCopies.keep(opening, token, seq, copies)
  );
  // Development-only hooks used by the end-to-end tests in place of native save dialogs.
  if (!app.isPackaged) {
    handle('test:exportStatic', (dest: string, format?: unknown) => controller.buildStaticTo(dest, format === 'zip' ? 'zip' : 'folder'));
    handle('test:exportSource', (dest: string, format?: unknown, options?: unknown) => {
      const opts = sourceExportOptions(options);
      return opts
        ? controller.exportSourceTo(dest, format === 'zip' ? 'zip' : 'folder', undefined, opts)
        : { ok: false, message: BAD_SOURCE_EXPORT_OPTIONS, warnings: [] };
    });
    // The publication history (#1154) has no window of its own yet: the export script prepares one to build it.
    handle('test:preparePublication', () => controller.preparePublication());
    handle('test:publicationStatus', () => controller.publicationStatus());
    handle('test:previewComponent', (steps: unknown) => previewComponents(Array.isArray(steps) ? (steps as ComponentPreviewStep[]) : []));
    handle('test:thumbCaptures', () => controller.thumbs.captures);
    handle('test:exportComponent', (id: unknown, dest: unknown) => controller.exportComponent(String(id), String(dest)));
    handle('test:importComponent', (path: unknown, update: unknown) => controller.importComponent(String(path), update === true));
    handle('test:inspectLayout', (pageId: unknown, width: unknown) =>
      inspectLayout(String(pageId), Number.isFinite(width) ? Math.min(4000, Math.max(200, Math.round(width as number))) : 390)
    );
  }
}
