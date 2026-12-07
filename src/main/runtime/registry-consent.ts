/**
 * The projects whose Packages may ask the public npm registry about packages (#4631), as the author allowed it for
 * each: by a key naming the project (its ID and its folder), in the app's own settings folder, never in the project,
 * so a project handed on, copied or opened from a shared folder never brings the permission with it. A file that is
 * missing or can't be read allows none.
 */
import { promises as fs } from 'node:fs';
import { atomicWrite } from '../project/fsutil';

export const REGISTRY_CONSENT_FILE = 'npm-registry-consent.json';
/** The projects whose security check may send their public packages to npm (#4632), apart from looking packages up. */
export const ADVISORY_CONSENT_FILE = 'npm-advisories-consent.json';

export interface RegistryConsentStore {
  allowed(project: string): Promise<boolean>;
  set(project: string, allowed: boolean): Promise<void>;
}

/** The consent kept in the file at `file()` (read each time, so a second window sees a change). */
export function registryConsentStore(file: () => string): RegistryConsentStore {
  // One change at a time, each over what the last left.
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<string[]> => {
    try {
      const doc = JSON.parse(await fs.readFile(file(), 'utf8')) as { projects?: unknown };
      return Array.isArray(doc?.projects) ? doc.projects.filter((p): p is string => typeof p === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    allowed: async (projectId) => {
      await queue.catch(() => undefined);
      return !!projectId && (await read()).includes(projectId);
    },
    set: (projectId, allowed) => {
      const next = queue
        .catch(() => undefined)
        .then(async () => {
          if (!projectId) return;
          const projects = (await read()).filter((p) => p !== projectId);
          if (allowed) projects.push(projectId);
          await atomicWrite(file(), `${JSON.stringify({ projects }, null, 2)}\n`, { mode: 0o600 });
        });
      queue = next;
      return next;
    }
  };
}
