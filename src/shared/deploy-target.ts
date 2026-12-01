/**
 * How the website is built and deployed (SiteDoc.deployTarget). A static website is every page prerendered into plain
 * files, which any static host serves; it cannot answer a request that needs code to run, so an API endpoint of the
 * project's own (`src/routes/**\/+server.js` or `.ts`) that is not prerendered stops its build. A Node.js server is built
 * with SvelteKit's adapter-node: its pages are prerendered all the same, and it also runs the endpoints when visitors
 * ask. The generated project's vite.config.js reads the choice from src/lib/siteorigin/paths.json at build time.
 *
 * A server is built for Node.js unless a build names a host (SERVER_HOSTS): the project's `SITEORIGIN_ADAPTER` then
 * builds it with that host's own SvelteKit adapter instead, for that build alone, so the same site can be exported as
 * a Node.js server and published to a host without changing its settings. A static website ignores it. A host that builds
 * from the Git repository itself is told apart by its own variables (VERCEL, NETLIFY, CF_PAGES, WORKERS_CI), which
 * the app's own builds never carry.
 */
import type { DeployTarget, SiteDoc } from './types';

export const DEPLOY_TARGETS: readonly DeployTarget[] = ['static', 'node'];

/** The site's deployment target: a static website unless it names a Node.js server. */
export function deployTarget(site: Pick<SiteDoc, 'deployTarget'>): DeployTarget {
  return site.deployTarget === 'node' ? 'node' : 'static';
}

/** Whether the site is built as a Node.js server. */
export const runsOnNode = (site: Pick<SiteDoc, 'deployTarget'>): boolean => deployTarget(site) === 'node';

/**
 * Each target as Site settings › Deployment and the Publish dialog's Publish to web tab name it (#2525): the same
 * setting in both places, a full site being a website set to run as a server (shared/hosting.ts, HostingPublishMode).
 */
export const DEPLOY_TARGET_LABELS: Record<DeployTarget, string> = {
  static: 'Static site',
  node: 'Full site'
};

/** What each target delivers, as Site settings explains it. */
export const DEPLOY_TARGET_HINTS: Record<DeployTarget, string> = {
  static: 'Every page is built into plain files that any host serves. API endpoints that need a server stop the build: choose Full site to publish them.',
  node: 'Your site’s own server code (API endpoints, server hooks) goes with its pages, which are still prerendered. Publish it to Vercel, Netlify or Cloudflare under Publish › Publish to web, or export it as a Node.js server (SvelteKit adapter-node) under Export files and start it with node index.js on any host that runs Node.js 22 or later.'
};

/** The hosts a server can be built for with their own SvelteKit adapter, besides Node.js (adapter-node). */
export const SERVER_HOSTS = ['vercel', 'netlify', 'cloudflare'] as const;
export type ServerHost = (typeof SERVER_HOSTS)[number];

/** The variable the project's vite.config.js reads the host of one server build from (unset: a Node.js server). */
export const SERVER_HOST_VARIABLE = 'SITEORIGIN_ADAPTER';

/** The command that starts an exported Node.js server, from inside its folder. */
export const NODE_START_COMMAND = 'node index.js';
