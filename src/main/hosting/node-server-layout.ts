/**
 * How a Node.js server's build (SvelteKit's adapter-node) is laid out to be published to a Node.js app on a web server
 * (#3333), as the parts every full site's build is handed over in (provider.ts, StagedServerBuild). The build's root is
 * the app's folder: each part's `dir` is '', so every file keeps its place in the app.
 *
 * - `assets`: the files visitors are served as they are, under `client/` and `prerendered/`, where the server itself
 *   reads them (the site's base path is a folder inside each).
 * - `server`: the server's code, with one entry: the file Passenger starts (the target's `app.startupFile`).
 * - `config`: `package.json`, and any other file the server needs beside its code.
 *
 * Nothing Passenger serves by itself, and nothing cPanel keeps in an app's folder, is part of a build.
 */
import { webServerStartupFile } from '@shared/web-server-app';
import type { StagedServerBuild } from './provider';

/** The folders of a build whose files visitors are served. */
export const NODE_SERVER_SERVED_DIRS: readonly string[] = ['client', 'prerendered'];

/**
 * What an app's folder has that is never a build's, by the first part of a path: what Passenger serves as files
 * (`public`), what restarts the app (`tmp`), and what cPanel puts there (the link to its installed packages, its rules, its log).
 */
export const NODE_SERVER_RESERVED: readonly string[] = ['public', 'tmp', 'node_modules', '.htaccess', 'stderr.log'];

/** Why `build` is not laid out as a Node.js server's build for a web server, or null when it is. Its paths are checked as any build's by serverArtifact (publish.ts). */
export function nodeServerLayoutProblem(build: StagedServerBuild): string | null {
  const { assets, server, config } = build;
  if (assets.dir !== '' || server.dir !== '' || config.dir !== '') return 'its parts are not in the app’s own folder';
  if (server.links?.length) return 'it has links, which an upload can’t make';
  // As a disk that ignores case would find it.
  const top = (f: string) => f.split('/')[0].toLowerCase();
  const reserved = [...assets.files, ...server.files, ...config.files].find((f) => NODE_SERVER_RESERVED.includes(top(f)));
  if (reserved !== undefined) return `${reserved} is in a place the host keeps for itself`;
  const servedAt = (f: string) => f.includes('/') && NODE_SERVER_SERVED_DIRS.includes(f.split('/')[0]);
  const stray = assets.files.find((f) => !servedAt(f));
  if (stray !== undefined) return `${stray} is a file for visitors outside ${NODE_SERVER_SERVED_DIRS.join('/ and ')}/`;
  const exposed = [...server.files, ...config.files].find((f) => NODE_SERVER_SERVED_DIRS.includes(top(f)));
  if (exposed !== undefined) return `${exposed} is server code where visitors are served files`;
  if (server.entries.length !== 1 || webServerStartupFile(server.entries[0]) === null || !server.files.includes(server.entries[0])) return 'it doesn’t name the one file that starts it';
  if (!config.files.includes('package.json')) return 'it has no package.json';
  return null;
}
