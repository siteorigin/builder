/**
 * The editor's requests about saved versions, and the variations of a design.
 */
import { designSeen } from '../../design-asked';
import { variationStamp, variationSelection } from '../../project/session-adopt';
import { controller } from '../services';
import { handle } from './handle';

export function registerVersionRequests() {
  // Saved versions (issue 260).
  handle('project:saveVersion', (name: unknown, key: unknown, seen?: unknown) =>
    typeof name === 'string' && typeof key === 'string'
      ? controller.saveVersion(name, key, designSeen(seen))
      : { ok: false, message: 'Give the version a name.' }
  );
  handle('project:reviewVersion', (id: unknown, key: unknown) =>
    typeof id === 'string' && typeof key === 'string'
      ? controller.reviewVersion(id, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:versionDiff', (id: unknown, path: unknown, key: unknown) =>
    typeof id === 'string' && typeof path === 'string' && typeof key === 'string'
      ? controller.versionDiff(id, path, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:cancelVersionDiffs', (key: unknown) => (typeof key === 'string' ? controller.cancelVersionDiffs(key) : undefined));
  handle('project:prepareSavedVersionPage', (id: unknown, pageId: unknown, key: unknown) =>
    typeof id === 'string' && (pageId === null || typeof pageId === 'string') && typeof key === 'string'
      ? controller.prepareSavedVersionPage(id, pageId, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:prepareBranchPagePreview', (request: unknown, key: unknown) =>
    typeof key === 'string'
      ? controller.prepareBranchPagePreview(request, key)
      : { ok: false, reason: 'project-closed', message: 'That project is no longer open.' }
  );
  handle('project:releaseBranchPagePreview', (handle: unknown, key: unknown) =>
    typeof handle === 'string' && typeof key === 'string' ? controller.releaseBranchPagePreview(handle, key) : undefined
  );
  handle('project:prepareThemeReleasePages', (request: unknown, key: unknown) =>
    typeof key === 'string'
      ? controller.prepareThemeReleasePages(request, key)
      : { ok: false, reason: 'failed', message: 'That project is no longer open.' }
  );
  handle('project:reviewVariation', (conversationId: unknown, into: unknown, key: unknown) =>
    typeof conversationId === 'string' && typeof into === 'string' && typeof key === 'string'
      ? controller.reviewVariation(conversationId, into, key)
      : { ok: false, message: 'That design is no longer in this project.' }
  );
  // A stamp a review issued and a selection of its rows, each as a request may hold them; a design applied or checked.
  const adoptArgs = (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const st = variationStamp(stamp);
    const picked = variationSelection(selection);
    return st && picked && typeof title === 'string' && typeof key === 'string' ? { st, picked, title: title.slice(0, 200), key } : null;
  };
  handle('project:checkVariation', (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const a = adoptArgs(stamp, selection, title, key);
    return a ? controller.checkVariation(a.st, a.picked, a.title, a.key) : { ok: false, message: 'That is not a design to apply.' };
  });
  handle('project:adoptVariation', (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const a = adoptArgs(stamp, selection, title, key);
    return a ? controller.adoptVariation(a.st, a.picked, a.title, a.key) : { ok: false, message: 'That is not a design to apply.' };
  });
  const paths = (v: unknown): v is string[] => Array.isArray(v) && v.every((f) => typeof f === 'string');
  handle('project:restoreVersion', (id: unknown, revision: unknown, reviewed: unknown, key: unknown) => {
    const r = reviewed as { files?: unknown; replaced?: unknown; others?: unknown; designOwner?: unknown } | null;
    return typeof id === 'string' &&
      Number.isInteger(revision) &&
      r &&
      paths(r.files) &&
      paths(r.replaced) &&
      (r.others === undefined || paths(r.others)) &&
      (r.designOwner === undefined || r.designOwner === null || typeof r.designOwner === 'string') &&
      typeof key === 'string'
      ? controller.restoreVersion(
          id,
          revision as number,
          {
            files: r.files,
            replaced: r.replaced,
            ...(r.others ? { others: r.others } : {}),
            ...(r.designOwner !== undefined ? { designOwner: r.designOwner as string | null } : {})
          },
          key
        )
      : { ok: false, message: 'That saved version is no longer there.' };
  });
  handle('project:restoreVersionItem', (id: unknown, revision: unknown, target: unknown, key: unknown) => {
    const t = target as { path?: unknown; current?: unknown; replace?: unknown; designOwner?: unknown } | null;
    return typeof id === 'string' &&
      Number.isSafeInteger(revision) &&
      t &&
      typeof t.path === 'string' &&
      (t.current === null || (typeof t.current === 'string' && /^[a-f0-9]{64}$/.test(t.current))) &&
      (t.replace === undefined || typeof t.replace === 'boolean') &&
      (t.designOwner === undefined || t.designOwner === null || typeof t.designOwner === 'string') &&
      typeof key === 'string'
      ? controller.restoreVersionItem(
          id,
          revision as number,
          {
            path: t.path,
            current: t.current,
            ...(t.replace ? { replace: true } : {}),
            ...(t.designOwner !== undefined ? { designOwner: t.designOwner as string | null } : {})
          },
          key
        )
      : { ok: false, message: 'That saved version is no longer there.' };
  });
  handle('project:renameVersion', (id: unknown, name: unknown, key: unknown) =>
    typeof id === 'string' && typeof name === 'string' && typeof key === 'string'
      ? controller.renameVersion(id, name, key)
      : { ok: false, message: 'Give the version a name.' }
  );
  handle('project:pinVersion', (id: unknown, pinned: unknown, key: unknown) =>
    typeof id === 'string' && typeof pinned === 'boolean' && typeof key === 'string'
      ? controller.pinVersion(id, pinned, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:deleteVersion', (id: unknown, key: unknown) =>
    typeof id === 'string' && typeof key === 'string'
      ? controller.deleteVersion(id, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
}
