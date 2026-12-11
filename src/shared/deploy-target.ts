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
import { isShopifyConnection } from './shopify/connection';

export const DEPLOY_TARGETS: readonly DeployTarget[] = ['static', 'node'];

/** The site's deployment target: a static website unless it names a Node.js server. */
export function deployTarget(site: Pick<SiteDoc, 'deployTarget'>): DeployTarget {
  return site.deployTarget === 'node' ? 'node' : 'static';
}

/** Whether the site is built as a Node.js server. */
export const runsOnNode = (site: Pick<SiteDoc, 'deployTarget'>): boolean => deployTarget(site) === 'node';

/**
 * Each target as Site settings › Deployment and the Publish dialog's Publish to web tab name it (#2525, #2798): the
 * same setting in both places, a site with a server being a website set to run as one (shared/hosting.ts,
 * HostingPublishMode `full`).
 */
export const DEPLOY_TARGET_LABELS: Record<DeployTarget, string> = {
  static: 'Static site',
  node: 'Site with server'
};

/** What each target is, under its name wherever the choice shows (#2798). */
export const DEPLOY_TARGET_DETAILS: Record<DeployTarget, string> = {
  static: 'Pages built ahead of time, which any host can serve. Right for business sites, blogs and portfolios.',
  node: 'Also runs your site’s own code on each visit, such as API endpoints and server hooks.'
};

/**
 * The site's own server code, as the main process finds it (main/controller.ts, staticExportEndpoints): the routes of
 * its API endpoints that are not prerendered, and its own server hook (src/hooks.server.ts, say), never the generated
 * one every site has.
 */
export interface ServerCode {
  routes: readonly string[];
  hook?: string;
  /** The website places a form that sends with the site's built-in form handler (#5503), which runs on its server. */
  forms?: boolean;
}

/** The way SiteOrigin Builder picks for a site from what it contains (#2798): with a server while it has server code. */
export const pickedDeployTarget = (code: ServerCode): DeployTarget => (code.routes.length || code.hook || code.forms ? 'node' : 'static');

/**
 * Whether the author chooses how the site is published: in Developer mode, and on a site connected to a Shopify store
 * (#3219), whose product pages a server makes on each visit and a static website builds ahead.
 */
export const choosesDeployTarget = (site: Pick<SiteDoc, 'shopify'>, developer: boolean): boolean =>
  developer || isShopifyConnection(site.shopify);

/**
 * How Publish to web publishes the site (#2798): always with a server while an API endpoint needs one; else, where the
 * author chooses (choosesDeployTarget), as they set it under Deployment; and otherwise as SiteOrigin Builder picks from what the site
 * contains (pickedDeployTarget).
 */
export function publishDeployTarget(site: Pick<SiteDoc, 'deployTarget' | 'shopify'>, code: ServerCode, developer: boolean): DeployTarget {
  if (code.routes.length) return 'node';
  if (choosesDeployTarget(site, developer) && site.deployTarget) return site.deployTarget;
  return pickedDeployTarget(code);
}

/**
 * The way Publish to web publishes the site as far as a scan of its server code settles it (#2798): a scan that could
 * look everywhere settles it either way; one that couldn't only when what it did find already needs a server, since
 * anything more it missed could only add server code. Null while it isn't settled.
 */
export function settledDeployTarget(
  site: Pick<SiteDoc, 'deployTarget' | 'shopify'>,
  code: ServerCode & { complete: boolean },
  developer: boolean
): DeployTarget | null {
  const target = publishDeployTarget(site, code, developer);
  return code.complete || target === 'node' ? target : null;
}

/** What each target delivers, as Site settings explains it. */
export const DEPLOY_TARGET_HINTS: Record<DeployTarget, string> = {
  static:
    'Every page is built into plain files that any host serves. Publish to web adds a server by itself while an API endpoint needs one. To export the site with its endpoints, choose Site with server.',
  node: 'Your site’s own server code (API endpoints, server hooks) goes with its pages, which are still prerendered. Publish it to Vercel, Netlify or Cloudflare under Publish › Publish to web, or export it as a Node.js server (SvelteKit adapter-node) under Export files and start it with node index.js on any host that runs Node.js 22 or later.'
};

/** The hosts a server can be built for with their own SvelteKit adapter, besides Node.js (adapter-node). */
export const SERVER_HOSTS = ['vercel', 'netlify', 'cloudflare'] as const;
export type ServerHost = (typeof SERVER_HOSTS)[number];

/** The variable the project's vite.config.js reads the host of one server build from (unset: a Node.js server). */
export const SERVER_HOST_VARIABLE = 'SITEORIGIN_ADAPTER';

/** The oldest Node.js a website built as a Node.js server runs on. */
export const NODE_SERVER_MIN_VERSION = '22.17.0';

/** The command that starts an exported Node.js server, from inside its folder. */
export const NODE_START_COMMAND = 'node index.js';
