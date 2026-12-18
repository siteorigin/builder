/**
 * Publishing a website straight to a hosting provider (#2490, #2492): the providers, what the editor is told of a
 * connection, a project's deployment target, and a publish run's stages and results. A website goes out as a static
 * site (every page prebuilt into plain files) or, where the host can take one, as a full site, with its own server code
 * and the environment variables its endpoints read (#2521, #2522). A provider's API token is the main process's alone
 * (main/hosting/credentials.ts): the editor sends one only to connect, and is never sent one back. Nor is it ever sent
 * the value of a variable set on a host.
 */
import type { HostingDestination } from './hosting-destinations';
import type { ExportBrowserCheck, ExportNote } from './api';
import { withArticle } from './collections';
import { checkPublicUrl, placeholderHost } from './public-url';
import type { WebServerHostReport, WebServerNodeApp } from './web-server-app';

/**
 * The hosting providers a static website can be published to directly, and `web-server`: a folder on the author's own
 * web server (#2659), reached over SFTP or FTPS with a credential kept for that one target rather than a token.
 */
export type HostingProviderId = 'vercel' | 'netlify' | 'cloudflare' | 'web-server';
/** In the order the editor lists them, the recommended one first: it is shown when the project has no host yet. */
export const HOSTING_PROVIDERS: readonly HostingProviderId[] = ['cloudflare', 'netlify', 'vercel', 'web-server'];
/** The hosting providers whose API the app signs in to with a token: every one but the author's own web server. */
export type CloudHostingProviderId = Exclude<HostingProviderId, 'web-server'>;
export const CLOUD_HOSTING_PROVIDERS: readonly CloudHostingProviderId[] = ['cloudflare', 'netlify', 'vercel'];
export const isCloudHostingProvider = (v: unknown): v is CloudHostingProviderId =>
  typeof v === 'string' && (CLOUD_HOSTING_PROVIDERS as readonly string[]).includes(v);
export const isHostingProvider = (v: unknown): v is HostingProviderId =>
  typeof v === 'string' && (HOSTING_PROVIDERS as readonly string[]).includes(v);

/** Each provider as the editor names it. */
export const HOSTING_PROVIDER_LABELS: Record<HostingProviderId, string> = {
  vercel: 'Vercel',
  netlify: 'Netlify',
  cloudflare: 'Cloudflare',
  'web-server': 'Web server'
};

/** The host the editor recommends, for a static site. */
export const RECOMMENDED_STATIC_HOST: HostingProviderId = 'cloudflare';

/**
 * How that host is marked recommended wherever it is offered (#4003): these words, first in the line that says what
 * makes it so (its free plan), in that line's own ink. Never a tag beside its name.
 */
export const RECOMMENDED_HOST_NOTE = 'Recommended for this site.';

/**
 * What someone choosing a host is told of it, in one line: what it does, then its free plan, with the host's own page of its plans (the terms
 * change, so the line is never the last word) and where a free account is made. `serverLine` is said instead for a site with a server,
 * where the host's free plan says something different: Cloudflare's unlimited visitors hold for static files only, while the
 * Worker that runs the site's server code has a daily allowance of requests.
 */
export const HOSTING_FREE_PLANS: Record<
  CloudHostingProviderId,
  { line: string; serverLine?: string; plansUrl: string; signUpUrl: string }
> = {
  cloudflare: {
    line: 'Puts your website online for free. Business sites are allowed, with unlimited visitors.',
    serverLine:
      'Puts your website online for free. Business sites are allowed. The free plan includes a daily allowance for server requests.',
    plansUrl: 'https://www.cloudflare.com/plans/developer-platform/',
    signUpUrl: 'https://dash.cloudflare.com/sign-up'
  },
  netlify: {
    line: 'Puts your website online, free up to a monthly allowance. Each publish uses part of it, and if it runs out every site on the account pauses until the next billing month.',
    plansUrl: 'https://www.netlify.com/pricing/',
    signUpUrl: 'https://app.netlify.com/signup'
  },
  vercel: {
    line: 'Puts your website online. The free plan is for personal, non-commercial sites: business sites need a paid plan.',
    plansUrl: 'https://vercel.com/pricing',
    signUpUrl: 'https://vercel.com/signup'
  }
};

/**
 * Each destination in a few words, for someone who has never heard of it: what choosing it means and, for a hosting
 * service, what it costs (the free plan's full line, HOSTING_FREE_PLANS, is said once it is chosen).
 */
export const HOSTING_SUMMARIES: Record<HostingProviderId, string> = {
  cloudflare: 'Free, business sites included, with unlimited visitors.',
  netlify: 'Free plan with a monthly allowance.',
  vercel: 'Free for personal sites. Business sites need a paid plan.',
  'web-server': 'Hosting you already have, such as cPanel.'
};

/** The summaries that differ for a site with a server (see HOSTING_FREE_PLANS' serverLine). */
const HOSTING_SERVER_SUMMARIES: Partial<Record<HostingProviderId, string>> = {
  cloudflare: 'Free, business sites included. The free plan includes a daily allowance for server requests.'
};

/** A host's free plan in its full line, for the way this site publishes. */
export const hostingPlanLine = (provider: CloudHostingProviderId, mode: HostingPublishMode): string => {
  const plan = HOSTING_FREE_PLANS[provider];
  return (mode === 'full' && plan.serverLine) || plan.line;
};

/** A host in a few words, for the way this site publishes. */
export const hostingSummary = (provider: HostingProviderId, mode: HostingPublishMode): string =>
  (mode === 'full' && HOSTING_SERVER_SUMMARIES[provider]) || HOSTING_SUMMARIES[provider];

/**
 * What the first-ready card says of a host's plan, where its few words (HOSTING_SUMMARIES) leave out a consequence that
 * belongs at the moment of publishing: an account connected earlier never saw the full line under its connect step, and
 * a Netlify publish spends an allowance whose end pauses every site on the account.
 */
const HOSTING_READY_NOTES: Partial<Record<HostingProviderId, string>> = {
  netlify:
    'On the free plan, each publish uses part of your monthly allowance. Running out pauses every site on the account until the next billing month.'
};

/** A host's plan as Publish's first-ready card says it: its consequence for publishing when it has one, else its few words. */
export const hostingReadyLine = (provider: HostingProviderId, mode: HostingPublishMode): string =>
  HOSTING_READY_NOTES[provider] ?? hostingSummary(provider, mode);

/** A Pages project's name: lowercase letters, digits and hyphens, starting and ending with a letter or digit. */
export const PAGES_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/;

/** One label of an address made of `name`, at most `max` long: lowercase letters, digits and inner hyphens, or ''. */
function addressLabel(name: string, max: number): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/** A project name made of `name`: what Cloudflare accepts, or '' when nothing of it is left. */
export function pagesProjectName(name: string): string {
  return addressLabel(name, 58);
}

/** Where a Netlify site's Project visibility is set in Netlify's dashboard (#2815). */
export const netlifyVisibilityUrl = (siteName: string): string =>
  `https://app.netlify.com/projects/${encodeURIComponent(siteName)}/configuration/general#project-visibility`;

/** A Netlify site's name made of `name` (#2815): the start of its address, `{name}.netlify.app`, or '' when nothing of it is left. */
export function netlifySiteName(name: string): string {
  return addressLabel(name, 63);
}

/**
 * A Netlify site's name as it is being typed (#2815): what netlifySiteName makes of it, except that a hyphen it ends in
 * is kept, so “M&M Villas” can be typed letter by letter. netlifySiteName finishes it.
 */
export function netlifySiteNameTyped(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 63);
}

/** A Cloudflare Worker's name the app makes or publishes to: what workers.dev serves as one label of its address. */
export const WORKER_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A Worker's name made of `name`: what Cloudflare and workers.dev accept, or '' when nothing of it is left. */
export function workerName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
}

/** The shortest and longest API token kept: no provider issues one shorter, and a value this long is no token. */
export const MIN_HOSTING_TOKEN = 16;
export const MAX_HOSTING_TOKEN = 4096;

/** Whether `token` is one a provider could have issued: one line, no spaces, of a token's length. */
export const hostingTokenOk = (token: unknown): token is string =>
  typeof token === 'string' && token.length >= MIN_HOSTING_TOKEN && token.length <= MAX_HOSTING_TOKEN && /^[\x21-\x7e]+$/.test(token);

/**
 * How a website goes out: `static`, every page prebuilt into plain files any host serves; `full`, the site's own server
 * code with it (API endpoints, server hooks), built with the host's SvelteKit adapter. The same choice as Site
 * settings › Deployment: a full site is a website set to run as a server (shared/deploy-target.ts).
 */
export type HostingPublishMode = 'static' | 'full';
export const HOSTING_PUBLISH_MODES: readonly HostingPublishMode[] = ['static', 'full'];
export const isHostingPublishMode = (v: unknown): v is HostingPublishMode => v === 'static' || v === 'full';

/**
 * What a target at a host is: a `site` (Netlify's site, Vercel's project) takes a static or a full site; Cloudflare
 * keeps them apart, a static site in a `pages` project and a full site in a `worker`, each with IDs of its own. So does
 * the author's own web server: a static site in a `folder`, a full site in a Node.js `app` (#3333).
 */
export type HostingTargetKind = 'site' | 'pages' | 'worker' | 'folder' | 'app';
export const HOSTING_TARGET_KINDS: readonly HostingTargetKind[] = ['site', 'pages', 'worker', 'folder', 'app'];
export const isHostingTargetKind = (v: unknown): v is HostingTargetKind =>
  typeof v === 'string' && (HOSTING_TARGET_KINDS as readonly string[]).includes(v);

/** The kinds of target each provider has, its static one first. */
export const HOSTING_PROVIDER_KINDS: Record<HostingProviderId, readonly HostingTargetKind[]> = {
  vercel: ['site'],
  netlify: ['site'],
  cloudflare: ['pages', 'worker'],
  'web-server': ['folder', 'app']
};

/** The ways of publishing each kind of target can take, whatever an adapter claims. */
export const HOSTING_KIND_MODES: Record<HostingTargetKind, readonly HostingPublishMode[]> = {
  site: ['static', 'full'],
  pages: ['static'],
  worker: ['full'],
  // A web server's folder takes the built files alone: Apache runs no Node.js server code.
  folder: ['static'],
  // A Node.js app runs the site's server code (shared/web-server-app.ts), as cPanel's Setup Node.js App sets one up (#3339).
  app: ['full']
};

/** Whether `provider` has targets of `kind`, and they can take `mode`. */
export const hostingKindTakes = (provider: HostingProviderId, kind: HostingTargetKind, mode: HostingPublishMode): boolean =>
  HOSTING_PROVIDER_KINDS[provider].includes(kind) && HOSTING_KIND_MODES[kind].includes(mode);

/** Each kind of target as the editor names it, by provider. */
export const HOSTING_KIND_LABELS: Record<HostingTargetKind, string> = {
  site: 'Site',
  pages: 'Pages project',
  worker: 'Worker',
  folder: 'Folder',
  app: 'Node.js app'
};

/** Each kind of target inside a sentence: in lower case, but for a name that isn't written so. */
export const hostingKindNoun = (kind: HostingTargetKind): string =>
  kind === 'app' ? HOSTING_KIND_LABELS.app : HOSTING_KIND_LABELS[kind].toLowerCase();

/**
 * What the app can do at a provider, by kind of target: the ways of publishing it can take there, whether it can
 * read and set the environment variables a full site's endpoints read, and whether it can attach the author's own
 * domains to the target (#2644): where it cannot, the editor links to the provider's own domain settings
 * (HOSTING_DOMAIN_SETTINGS) instead. A kind it lists nothing for is one it cannot publish to; a provider the app has no
 * adapter for lists none.
 */
export interface HostingCapabilities {
  /**
   * `rollback`: the host keeps the target's earlier deployments, and the app can list them and put one back live in
   * place of what it serves (#3880). `previews` (#3882): a static site can be published to the target as a preview
   * first, at an address of its own, without changing the live site, then published live or discarded.
   */
  targets: Partial<
    Record<HostingTargetKind, { modes: HostingPublishMode[]; env: boolean; domains: boolean; rollback?: true; previews?: true }>
  >;
}

/** Whether `caps` lets a target of `kind` take `mode`. */
export const hostingCan = (caps: HostingCapabilities | undefined, kind: HostingTargetKind, mode: HostingPublishMode): boolean =>
  !!caps?.targets[kind]?.modes.includes(mode);

/**
 * The kinds of target, by provider, a static site can be published to as a preview first (#3882): a Cloudflare Pages
 * project, a Netlify site, a Vercel project. Never a web server's folder, which has one address only.
 */
export const HOSTING_PREVIEW_KINDS: Record<HostingProviderId, readonly HostingTargetKind[]> = {
  vercel: ['site'],
  netlify: ['site'],
  cloudflare: ['pages'],
  'web-server': []
};

/** Whether `caps` lets a static site be published to a target of `kind` as a preview first (#3882). */
export const hostingCanPreview = (caps: HostingCapabilities | undefined, kind: HostingTargetKind, mode: HostingPublishMode): boolean =>
  mode === 'static' && hostingCan(caps, kind, mode) && caps?.targets[kind]?.previews === true;

/** Where each provider's own domain settings are, for a target the app cannot attach domains to itself. */
export const HOSTING_DOMAIN_SETTINGS: Record<CloudHostingProviderId, string> = {
  vercel: 'https://vercel.com/dashboard/domains',
  netlify: 'https://app.netlify.com/',
  cloudflare: 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'
};

/**
 * Where an author's own domain is on its way to serving the site (#2644): `waiting-dns`, the host has it but the
 * records it needs are not in place yet (or, with `needsManagedDns`, the domain's DNS is not at the host yet);
 * `verifying`, the host is checking them; `issuing-certificate`, it is securing HTTPS; `live`, the site is served there
 * over HTTPS; `failed`, the host gave up, and says why.
 */
export type HostingDomainStatus = 'waiting-dns' | 'verifying' | 'issuing-certificate' | 'live' | 'failed';
export const HOSTING_DOMAIN_STATUSES: readonly HostingDomainStatus[] = [
  'waiting-dns',
  'verifying',
  'issuing-certificate',
  'live',
  'failed'
];

/**
 * A DNS record the author adds where the domain's DNS is kept. `ALIAS` is a CNAME at the bare domain, which registrars
 * call ALIAS, ANAME or a flattened CNAME.
 */
export type HostingDnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'ALIAS' | 'TXT';
export const HOSTING_DNS_RECORD_TYPES: readonly HostingDnsRecordType[] = ['A', 'AAAA', 'CNAME', 'ALIAS', 'TXT'];

export interface HostingDnsRecord {
  type: HostingDnsRecordType;
  /** The record's full name, without a trailing dot (`www.example.com`, `_netlify-challenge.example.com`). */
  name: string;
  /** Exactly what the record holds: an address, a host name, or a TXT record's text. */
  value: string;
  /** Records any one of which does instead of this one, where the DNS host has no record of its type (an A record for an ALIAS). */
  or?: HostingDnsRecord[];
}

/** One of the author's own domains on a target, as the host reports it. */
export interface HostingDomain {
  /** The domain, in lower case and ASCII (an internationalized name in its `xn--` form): an apex or a subdomain. */
  name: string;
  status: HostingDomainStatus;
  /** Why the host gave up: only a `failed` domain has one. */
  reason?: string;
  /**
   * The records still needed for it to go live, every one of them (each `or` stands in for its own record alone): an
   * ownership check the host asks for first (a TXT record) among them. None once they are in place, or while the host
   * is handling them itself.
   */
  records: HostingDnsRecord[];
  /**
   * The host can take the domain only once its DNS is managed there (an apex on a Cloudflare Pages project), and it is
   * not yet: the author moves its DNS in the host's own dashboard, or uses a subdomain where the host takes one on
   * outside DNS. The app never moves it. A host that will not take the domain at all until then refuses it instead
   * (`managed-dns-required`), as a Cloudflare Worker does a subdomain too.
   */
  needsManagedDns: boolean;
  /**
   * The Cloudflare zone its records go in, and the account that keeps it, when the host found the domain's DNS there
   * but could not add them itself (#3352): the help names it, in place of the company the domain was registered with.
   */
  cloudflareDns?: { zone: string; account: string };
  /**
   * What a browser sign-in can do about the record it waits for (#4006): `allow`, sign in again allowing `permission`, as
   * the sign-in sees no zone for a name whose DNS Cloudflare serves; `add`, add the record itself in `cloudflareDns`, as
   * the sign-in allows that now. None when neither applies, or for a pasted token.
   */
  dnsAction?: { kind: 'allow'; permission: HostingPermissionNeed } | { kind: 'add' };
}

/** A company that runs DNS, and its help on changing DNS records. */
export interface DnsCompany {
  name: string;
  help: string;
}

/** Who runs the DNS of `zone`, a domain or a parent of it, by its nameservers (#3330). */
export interface DnsManager {
  zone: string;
  /** The company, when its nameservers are known: more than one where several share them. */
  companies: DnsCompany[];
  /** Otherwise the domains its nameservers are under (`clusterdns.example`). */
  nameservers: string[];
}

const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * `input` as a domain an author can attach to a target, or null when it is not one: trimmed, in lower case, an
 * internationalized name in its ASCII (`xn--`) form, without a trailing dot. An address with a scheme, path, port or
 * credentials, a wildcard, an IP address, or a single label is refused. Whether it is an apex is the host's to say:
 * the name alone cannot tell (`example.co.uk`).
 */
export function hostingDomainName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  // Control characters are refused rather than dropped, as the URL parser would; the length is checked on the ASCII form.
  if (!raw || raw.length > 1024 || /[\s\x00-\x1f\x7f/\\:@?#*%[\]]/.test(raw)) return null;
  let name: string;
  try {
    // Lower case, the ASCII form of an internationalized name, and its other full stops (`。`) as `.`.
    name = new URL(`http://${raw}`).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  if (name.length > 253) return null;
  const labels = name.split('.');
  if (labels.length < 2 || !labels.every((l) => DOMAIN_LABEL.test(l))) return null;
  // A top-level label is never all digits: that is an IPv4 address (or a shorthand the URL parser expanded into one).
  return /^\d+$/.test(labels[labels.length - 1]) ? null : name;
}

/** The names the hosts give a website for free, under their own domains. */
const HOST_ISSUED_NAME = /\.(pages\.dev|workers\.dev|netlify\.app|vercel\.app)$/;

/**
 * Whether `typed`, a name or an address as pasted (`https://name.pages.dev/about`), is the free address the host gave
 * the website, `address` being the one it was published at. An address at a domain of the author's own never is.
 */
export function isOwnHostAddress(typed: string, address: string | null | undefined): boolean {
  const text = typed.trim();
  if (!text || !address) return false;
  const nameIn = (at: string): string | null => {
    try {
      return new URL(at).hostname.replace(/\.$/, '');
    } catch {
      return null;
    }
  };
  const own = nameIn(address);
  return !!own && HOST_ISSUED_NAME.test(own) && nameIn(/^https?:\/\//i.test(text) ? text : `https://${text}`) === own;
}

/** A provider's account or team, which owns sites. */
export interface HostingAccount {
  id: string;
  name: string;
  /**
   * The kinds of target the token may not use in this account, where the provider says (a Cloudflare token without
   * Workers permission there): listed so the author is told which permission to add. Left out when it may use every kind.
   */
  denied?: HostingTargetKind[];
  /** The account's workers.dev subdomain where it has one (Cloudflare), so a new Worker's address can be shown. */
  workersSubdomain?: string;
}

/** A site (Vercel calls it a project; Cloudflare has Pages projects and Workers) at a provider, in one of its accounts. */
export interface HostingSite {
  id: string;
  name: string;
  accountId: string;
  /** What kind of target it is: its ID is the provider's for that kind alone. */
  kind: HostingTargetKind;
  /** The address the provider serves it at, when it has one yet. */
  url: string | null;
}

/** How a host was connected: an API token the author pasted, or a sign-in through the browser. */
export type HostingConnectionMethod = 'token' | 'oauth';

/** A connection's ID in the user's credential file, which a project's binding names: random, and nothing else. */
export const HOSTING_CONNECTION_ID_RE = /^hc_[0-9a-f]{24}$/;

/** Whether a binding's connection is the one a site was listed with (a site listed with none named is taken as its). */
export const sameConnection = (bound: string, listed: string | undefined): boolean => listed === undefined || bound === listed;

/** The connection a target chosen from a listing publishes with: the listing's, when it named one. */
export const withConnection = (connectionId: string | undefined): { connectionId?: string } => (connectionId ? { connectionId } : {});

/** One account connected at a host (#2653): its connection's ID, the name the host gives it, and how it was connected. */
export interface HostingConnectedAccount {
  id: string;
  name: string;
  method: HostingConnectionMethod;
}

/**
 * Whether a provider can be used here (the app has its adapter), whether any account is connected to it, each account
 * connected (oldest first: a freelancer's own and each client's, #2653), and what it can take. Never a secret.
 */
export interface HostingConnection {
  provider: HostingProviderId;
  available: boolean;
  connected: boolean;
  accounts: HostingConnectedAccount[];
  capabilities: HostingCapabilities;
  /** Present, and true, when the app can sign in to the provider through the browser (hostingSignIn, #2632). */
  browserSignIn?: true;
  /**
   * With `browserSignIn`, what the author is told before the browser opens, where the host's sign-in grants more than
   * publishing needs (Netlify's reaches the whole account, NETLIFY_SIGNIN_NOTICE). Shown before hostingSignIn is asked:
   * that call opens the browser at once.
   */
  browserSignInNotice?: string;
}

/**
 * What a host's browser sign-in is asked to allow, by what the author is doing (#2637): Cloudflare's sign-in asks for the
 * least each needs, and for more only once a feature needs it. The main process turns each into the host's scopes; the
 * editor names features, never scopes. `pages`: publish a static site to a Pages project. `workers`: publish a full site
 * to a Worker. `pages-dns`: add a Pages custom domain's record in Cloudflare DNS. `worker-domains`: attach and detach a
 * Worker's custom domains. `www-redirect`: send www to a bare domain (#3328).
 */
export const HOSTING_SIGNIN_FEATURES = ['pages', 'workers', 'pages-dns', 'worker-domains', 'www-redirect'] as const;
export type HostingSignInFeature = (typeof HOSTING_SIGNIN_FEATURES)[number];
export const isHostingSignInFeature = (v: unknown): v is HostingSignInFeature =>
  typeof v === 'string' && (HOSTING_SIGNIN_FEATURES as readonly string[]).includes(v);

/** What each feature lets SiteOrigin Studio do, worded to follow "allow SiteOrigin Studio to". */
export const HOSTING_SIGNIN_FEATURE_DOING: Readonly<Record<HostingSignInFeature, string>> = {
  pages: 'publish to Cloudflare Pages',
  workers: 'publish to Cloudflare Workers',
  'pages-dns': 'add DNS records in Cloudflare',
  'worker-domains': 'add and remove a Worker’s custom domains',
  'www-redirect': 'send www to your domain'
};

/** Names in a sentence: "A", "A and B", "A, B and C". */
export const namesInWords = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * What a browser sign-in is for (hostingSignIn): the features to allow, and, to allow more on a connection already made
 * (an upgrade), its ID. The sign-in that comes back takes that connection's place, under the same ID, for the same
 * Cloudflare accounts only.
 */
export interface HostingSignInRequest {
  features?: HostingSignInFeature[];
  connectionId?: string;
}

/**
 * A browser sign-in that does not allow what was asked (#2637): signing in again, and allowing `permissions` (the host's
 * own names for them, such as DNS Write), on the connection `connectionId` names, lets the author do `feature`.
 */
export interface HostingPermissionNeed {
  feature: HostingSignInFeature;
  permissions: string[];
  connectionId: string;
}

/** Where a Netlify personal access token is made: the way to connect Netlify when browser sign-in is off or can't start. */
export const NETLIFY_TOKEN_URL = 'https://app.netlify.com/user/applications#personal-access-tokens';
/** Where a Vercel access token is made: the way to connect Vercel when browser sign-in is off or can't start (#3886). */
export const VERCEL_TOKENS_URL = 'https://vercel.com/account/tokens';
/**
 * Netlify's authorized applications page: the only place a Netlify sign-in can be ended, since Netlify has no endpoint
 * for an app to revoke its own token (#2633).
 */
export const NETLIFY_AUTHORIZED_APPS_URL = 'https://app.netlify.com/user/applications';
/**
 * Cloudflare's Connected Applications page (My Profile, Access Management): a sign-out revokes the sign-in, but the app
 * can stay listed there, and only the author can take it off (#4427).
 */
export const CLOUDFLARE_CONNECTED_APPS_URL = 'https://dash.cloudflare.com/profile/access-management/authorization';
/** What the author is told before signing in to Netlify through the browser: its OAuth tokens have no scopes (#2633). */
export const NETLIFY_SIGNIN_NOTICE =
  'Signing in gives SiteOrigin Studio access to your whole Netlify account, not only the sites you publish, until you remove the app from your authorized applications in Netlify.';

/**
 * The Cloudflare permissions publishing needs, as the dashboard's prefilled API-token page names them: reading the
 * token's accounts, Pages projects (a static site), Workers scripts and routes (a full site and its domains), a custom
 * domain's zone and DNS records (#2646, #2647), and the zone's Single Redirect rules, which send www to a bare domain
 * (#3328). The page drops a key it does not know without a word. The browser sign-in's scopes (#2624) take the same
 * Single Redirect permission once it is switched on.
 */
export const CLOUDFLARE_TOKEN_PERMISSIONS = [
  { key: 'account_settings', type: 'read' },
  { key: 'user_details', type: 'read' },
  { key: 'page', type: 'edit' },
  { key: 'workers_scripts', type: 'edit' },
  { key: 'workers_routes', type: 'edit' },
  { key: 'zone', type: 'read' },
  { key: 'dns', type: 'edit' },
  { key: 'dynamic_redirect', type: 'edit' }
] as const;

/**
 * Cloudflare's API-token page with a token for publishing filled in, for every account and zone (#2632): the way to
 * connect Cloudflare when browser sign-in is off, or the loopback ports it comes back to are all taken.
 */
export const CLOUDFLARE_TOKEN_TEMPLATE_URL = `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({ permissionGroupKeys: JSON.stringify(CLOUDFLARE_TOKEN_PERMISSIONS), accountId: '*', zoneId: 'all', name: 'SiteOrigin Studio' }).toString()}`;

/** The account `connectionId` names among `connection`'s, or undefined when it is no longer connected. */
export const connectedAccount = (
  connection: Pick<HostingConnection, 'accounts'> | null | undefined,
  connectionId: string | undefined
): HostingConnectedAccount | undefined =>
  connectionId === undefined ? undefined : connection?.accounts.find((a) => a.id === connectionId);

/** Each account's name as listed: two of the same name (one person's own token and a client's) are told apart by number. */
export function accountLabels(accounts: readonly HostingConnectedAccount[]): Map<string, string> {
  const total = new Map<string, number>();
  for (const a of accounts) total.set(a.name, (total.get(a.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(
    accounts.map((a) => {
      const n = (seen.get(a.name) ?? 0) + 1;
      seen.set(a.name, n);
      return [a.id, (total.get(a.name) ?? 0) > 1 ? `${a.name} (${n})` : a.name];
    })
  );
}

/** The account `connectionId` names, as listed (accountLabels), to say where a target publishes: undefined while it is not connected. */
export const namedAccount = (
  connection: Pick<HostingConnection, 'accounts'> | null | undefined,
  connectionId: string | undefined
): string | undefined => (connectedAccount(connection, connectionId) ? accountLabels(connection!.accounts).get(connectionId!) : undefined);

/**
 * The account a target publishes with, as its card and its publish name it (#2653, #3080): at Cloudflare the account the
 * target is in, since a token is named after only one of the accounts it reaches; at another host the account
 * connected. Undefined while the target's connection is not connected.
 */
export const targetAccountName = (
  connection: Pick<HostingConnection, 'accounts'> | null | undefined,
  binding: { provider: HostingProviderId; accountName?: string; connectionId: string }
): string | undefined =>
  !connectedAccount(connection, binding.connectionId)
    ? undefined
    : binding.provider === 'cloudflare' && binding.accountName
      ? binding.accountName
      : namedAccount(connection, binding.connectionId);

/**
 * A host as a target names it, with the account it publishes with when that is known: “Cloudflare (Client Co)”. The
 * account goes in brackets rather than before the host, since hosts name accounts “<email>’s Account” and a possessive
 * on top of that reads “…’s Account’s Cloudflare” (#3080).
 */
export const hostWithAccount = (provider: HostingProviderId, accountName?: string): string =>
  accountName ? `${HOSTING_PROVIDER_LABELS[provider]} (${accountName})` : HOSTING_PROVIDER_LABELS[provider];

/**
 * Said where another account is connected to a host the browser is already signed in to (#2653, #2636): a browser
 * sign-in uses whichever account the browser is signed in to there.
 */
export const anotherAccountSignInNote = (provider: HostingProviderId): string =>
  `Signing in through the browser uses the account the browser is already signed in to at ${HOSTING_PROVIDER_LABELS[provider]}. To connect another account, sign out of ${HOSTING_PROVIDER_LABELS[provider]} in the browser first, or paste a token for it.`;

/** What a provider said of the last publish that went live from this project. */
export interface HostingReceipt {
  /** The address the deployment is served at. */
  url: string;
  /**
   * The project revision the website was built from: null for a deployment put back live by a rollback (#3880), whose
   * build the project no longer knows.
   */
  revision: number | null;
  /** When the provider confirmed it (ISO 8601). */
  publishedAt: string;
  /** The provider's own name for the deployment. */
  deployId: string;
  /**
   * The deployment the host made of this one as the app set a variable on the site (#2868): a Cloudflare Worker is
   * deployed again with each secret set. Served, it is still this publish, so it is never asked about.
   */
  envDeployId?: string;
  /**
   * The SHA-256 (hex) of everything the publish handed the host, every file's path and bytes (main/hosting/publish.ts,
   * deployDigest): a later build with the same digest, while the host still serves this deployment, is not sent (#2651).
   * Absent from one Check what's live recorded (#2656), which did not see what was handed over: never compared with.
   */
  digest?: string;
  /** The kind of target it went to, and how: always the binding's own. */
  kind: HostingTargetKind;
  mode: HostingPublishMode;
  /**
   * A full site's check at the host once it went live (#2524), and a static one's when it went behind the host's own
   * password protection (#2620); any other static site has none.
   */
  smoke?: HostingSmoke;
  /** It went Password protected behind the host's own protection (#2620): its check was for the host asking. */
  hostProtected?: true;
  /**
   * The forms the website went live with (#2657): a fingerprint of each one's settings, by a fingerprint of the form's
   * place on the website (both 16 hex digits, so the file stays small however the place is named), so the next publish knows which forms are new or changed and asks for a test from them. At most
   * HOSTING_RECEIPT_FORMS of them.
   */
  forms: Record<string, string>;
}

/** The deployments a receipt says this project put live: its publish, and the host's redeploy of it as a variable was set (#2868). */
export const receiptDeployIds = (r: HostingReceipt | null | undefined): string[] =>
  r ? (r.envDeployId ? [r.deployId, r.envDeployId] : [r.deployId]) : [];

/** What a target's record counts as this project's own there: its last publish's, else what the author agreed to replace as they chose it. */
export const ownDeployIds = (b: HostingBinding): string[] => (b.receipt ? receiptDeployIds(b.receipt) : b.replaces ? [b.replaces] : []);

/** The most forms a receipt keeps the fingerprints of. */
export const HOSTING_RECEIPT_FORMS = 500;

/**
 * What a full site's check at the host asked for: a page, an address it does not have, an old address, an endpoint;
 * and first, for a Node.js app on a web server (#3340), whether the app answers as the release just published.
 */
export type HostingSmokeKind = 'release' | 'page' | 'not-found' | 'redirect' | 'endpoint';
export const HOSTING_SMOKE_KINDS: readonly HostingSmokeKind[] = ['release', 'page', 'not-found', 'redirect', 'endpoint'];

/**
 * One request of the check: `passed`, `failed` with what the host answered instead (`HTTP 500`, `no answer`, `a
 * redirect elsewhere`), or `skipped` when the site has nothing of that kind to ask for (no old address kept working,
 * no endpoint that answers GET at a fixed address). `path` is the site's own address that was asked for (under its
 * base path); never the host's address, a header or anything it sent back.
 */
export interface HostingSmokeCheck {
  kind: HostingSmokeKind;
  result: 'passed' | 'failed' | 'skipped';
  path?: string;
  answer?: string;
}

/**
 * A full site's check at the host (#2524): whether the deployment answers as the site should, `interrupted` when the
 * project closed before it finished. It never takes the deployment back: a failure is said on its receipt.
 */
export interface HostingSmoke {
  status: 'passed' | 'failed' | 'interrupted';
  checks: HostingSmokeCheck[];
  /** What the site was expected to answer when checked: its holding page (`unavailable`) or its password (`locked`). */
  expect?: 'unavailable' | 'locked';
  /**
   * What is still to be asked of the site once its app answers as the release published (#3340): kept while the
   * release check failed, so the check made after the app restarts is the one the publish would have made, whatever the
   * project has become since.
   */
  asks?: HostingSmokeAsks;
}

/**
 * The requests of a full site's check besides its release (#3340), as the site that went live has them: each address
 * is the site's own, under its base path (`mount`). Absent: nothing of that kind to ask.
 */
export interface HostingSmokeAsks {
  mount: string;
  /** The page asked for: the home page, or the first the site has. */
  page?: string;
  /** The site is held (Coming soon or Maintenance, #2616): its page is the holding page. */
  held?: true;
  /** In Maintenance on a host that says so (#2617): every address answers HTTP 503 with the holding page. */
  unavailable?: true;
  /** An old address that sends visitors on for good, and the address it is to lead to. */
  redirect?: { path: string; to: string };
  /** One of the site's own endpoints. */
  endpoint?: string;
}

/**
 * Whether `receipt` is a Node.js app's that is to be restarted and checked again (#3340), with what is still to ask
 * kept: the files are on the server, but the app didn't answer as them when checked (a failed release check), or the
 * project was closed before it did (a check interrupted before its release passed).
 */
export const appRestartPending = (receipt: HostingReceipt | null | undefined): boolean => {
  const smoke = receipt?.kind === 'app' ? receipt.smoke : undefined;
  if (!smoke?.asks) return false;
  const release = smoke.checks.find((c) => c.kind === 'release');
  return smoke.status === 'failed' ? release?.result === 'failed' : smoke.status === 'interrupted' && release?.result !== 'passed';
};

/**
 * Where a project publishes to, and how: a target of a kind in an account at a provider, for a static or a full site.
 * Never a token. A target chosen for one way of publishing is never published to the other way: the author chooses
 * one for it again, even the same Netlify site.
 */
export interface HostingTarget {
  provider: HostingProviderId;
  accountId: string;
  /** The account's name as the host calls it (#2655), for the handover note; never an identifier. */
  accountName?: string;
  kind: HostingTargetKind;
  siteId: string;
  siteName: string;
  mode: HostingPublishMode;
  /** The connection to publish with, as the sites were listed with it: left out, the provider's latest. */
  connectionId?: string;
}

/** How SiteOrigin Studio reaches the author's own web server (#2658): SFTP, or FTP with explicit TLS (FTPS). Never plain FTP. */
export type WebServerProtocol = 'sftp' | 'ftps';
export const WEB_SERVER_PROTOCOLS: readonly WebServerProtocol[] = ['sftp', 'ftps'];
export const WEB_SERVER_PROTOCOL_LABELS: Record<WebServerProtocol, string> = { sftp: 'SFTP', ftps: 'FTPS' };
/** Each protocol's usual port, taken when none is given. */
export const WEB_SERVER_DEFAULT_PORTS: Record<WebServerProtocol, number> = { sftp: 22, ftps: 21 };

/**
 * The web server form's Port, as a saved server opens in it: empty when the port is its protocol's default, so it shows
 * as the placeholder and follows a change of protocol, as a new server's does (#3288).
 */
export const webServerPortField = (protocol: WebServerProtocol, port: number): string =>
  port === WEB_SERVER_DEFAULT_PORTS[protocol] ? '' : String(port);

/**
 * The form's Port once the protocol changes from `from` to `to` (#3288): the old protocol's default is cleared, to read
 * as the new one's, and any other port stays as typed.
 */
export const webServerPortOnProtocol = (port: string, from: WebServerProtocol, to: WebServerProtocol): string =>
  from !== to && port.trim() !== '' && Number(port.trim()) === WEB_SERVER_DEFAULT_PORTS[from] ? '' : port;

/**
 * A folder on the author's own web server, as its target keeps it (#2659): where it is and who signs in there, never
 * the password or key, which are kept for the target alone in the user's own file (main/hosting/web-server-credentials.ts).
 */
export interface WebServerFolder {
  protocol: WebServerProtocol;
  /** The server's host name or IP address, in lower case. */
  host: string;
  port: number;
  username: string;
  /** The folder the website is served from: below the account's home folder (`public_html`), or absolute; `.` for the home folder itself. */
  folder: string;
  /** Where visitors reach that folder: the site's Public URL (Site details), as checkPublicUrl writes it. */
  publicUrl: string;
  /** How the author signs in: a password, or (SFTP only) a private key. */
  auth: 'password' | 'key';
  /**
   * The server's identity the author accepted (`SHA256:` and its digest): its SSH host key, which must always match, or
   * an FTPS certificate that does not verify, accepted for this server alone. Null until the author accepts one.
   */
  trustedFingerprint: string | null;
}

/** The longest host name, user name and folder kept. */
const WEB_SERVER_FIELD_MAX = 100;
const WEB_SERVER_FOLDER_MAX = 255;
/** A fingerprint as the app writes one: `SHA256:` and the unpadded base64 of a SHA-256 digest. */
export const WEB_SERVER_FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** `input` as a server's host name or IP address, in lower case, or null when it is neither. */
export function webServerHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const host = input.trim().toLowerCase();
  if (!host || host.length > WEB_SERVER_FIELD_MAX) return null;
  // An IPv6 address, as typed or between brackets.
  const v6 = /^\[?([0-9a-f:.]+)\]?$/.exec(host);
  if (v6 && v6[1].includes(':')) return v6[1];
  return host.split('.').every((l) => HOST_LABEL.test(l)) ? host : null;
}

/** `input` as a user name to sign in with: one line, no space at either end. */
export const webServerUsernameOk = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= WEB_SERVER_FIELD_MAX && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);

/**
 * `input` as the folder on the server a website goes into, or null when it is not one: forward slashes, no `.` or `..`
 * part, no control character, without a trailing slash; `.` for the account's home folder. A leading `/` keeps it absolute.
 */
export function webServerFolder(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const t = input.trim();
  if (t.length > WEB_SERVER_FOLDER_MAX || t.includes('\\') || /[\u0000-\u001f\u007f]/.test(t)) return null;
  if (t === '' || t === '.' || t === './') return '.';
  const absolute = t.startsWith('/');
  const parts = t.split('/').filter((p, i, all) => !(p === '' && (i === 0 || i === all.length - 1)));
  // A part with space at either end is refused, as FTP servers trim a command's argument and would act on another name.
  if (!parts.length) return absolute ? '/' : '.';
  if (!parts.every((p) => p !== '' && p !== '.' && p !== '..' && p === p.trim())) return null;
  return `${absolute ? '/' : ''}${parts.join('/')}`;
}

/** `v` as a Public URL a web server folder can be reached at: https, and as checkPublicUrl writes it; null otherwise. */
export function webServerPublicUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const check = checkPublicUrl(v);
  return check.ok && check.url ? check.url : null;
}

/**
 * What a web server folder's Website address is when it is a stand-in (#4728), or null when it is not one: a placeholder
 * or test host (`example.com`, `studio.test`) is nobody's website, and `localhost` is each visitor's own computer. Such
 * an address counts as no Public URL at publish, so a folder saved at one could never be published there.
 */
export function webServerAddressStandIn(address: string): string | null {
  const stand = placeholderHost(address);
  if (!stand) return null;
  return stand.kind === 'local'
    ? `${stand.host} is this computer, which each visitor’s own computer answers instead`
    : `${stand.host} is a placeholder address that is nobody’s website`;
}

/** Why Website address can't be `address` (as webServerPublicUrl gives it), said under the field; null when it can. */
export function webServerAddressProblem(address: string, app = false): string | null {
  const what = webServerAddressStandIn(address);
  return what ? `${what}. Enter the address visitors reach the ${app ? 'app' : 'folder'} at, such as https://www.yourbusiness.com.` : null;
}

/** Whether `v` is a web server folder as the app writes one. */
export function webServerFolderOk(v: unknown): v is WebServerFolder {
  const f = v as WebServerFolder;
  return (
    !!f &&
    typeof f === 'object' &&
    WEB_SERVER_PROTOCOLS.includes(f.protocol) &&
    // Text, each one: what isn't normalizes to null, as a null of its own would.
    [f.host, f.folder, f.publicUrl].every((x) => typeof x === 'string') &&
    webServerHost(f.host) === f.host &&
    Number.isSafeInteger(f.port) &&
    f.port >= 1 &&
    f.port <= 65535 &&
    webServerUsernameOk(f.username) &&
    webServerFolder(f.folder) === f.folder &&
    webServerPublicUrl(f.publicUrl) === f.publicUrl &&
    (f.auth === 'password' || (f.auth === 'key' && f.protocol === 'sftp')) &&
    (f.trustedFingerprint === null || (typeof f.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(f.trustedFingerprint)))
  );
}

/** The account a web server folder's target is under: who signs in, where, and how. */
export const webServerAccountId = (f: Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username'>): string =>
  `${f.protocol}://${f.username}@${f.host.includes(':') ? `[${f.host}]` : f.host}:${f.port}`;
/** A web server folder's target as the author sees it named: the address visitors reach it at. */
export const webServerSiteName = (f: Pick<WebServerFolder, 'publicUrl'>): string => f.publicUrl.replace(/^https:\/\//, '');

/** The kinds of record that send a name to an address, and so are replaced by the one a domain needs (#3327). */
export type HostingReplacedDnsType = 'A' | 'AAAA' | 'CNAME';

/** A DNS record SiteOrigin Studio replaced, as it was: enough to make it again. */
export interface HostingReplacedDnsRecord {
  type: HostingReplacedDnsType;
  /** Exactly what it held: an IPv4 or IPv6 address, or a host name. */
  content: string;
  proxied: boolean;
  /** In seconds; 1 is the host's automatic TTL. */
  ttl: number;
}

/** The records at a domain's name that adding it replaced (#3327), and the zone they were in. */
export interface HostingReplacedDns {
  zoneId: string;
  records: HostingReplacedDnsRecord[];
}

/** The most records at one name that are replaced and kept, and the most domains a target keeps them for. */
export const HOSTING_REPLACED_RECORDS_MAX = 20;
export const HOSTING_REPLACED_DOMAINS_MAX = 50;

/**
 * The project's own package.json scripts a publish to a target runs (#4560), in Developer mode: `beforePublish` in
 * order once the website is built, before anything is sent (one that fails stops the publish), and `afterPublish` in
 * order once the host confirmed the upload. Each runs in the staging copy the website was built in, never the project.
 */
export interface HostingPublishHooks {
  beforePublish: string[];
  afterPublish: string[];
}

/** The most scripts each list of publish scripts runs. */
export const PUBLISH_HOOKS_MAX = 8;
/** The longest script name a list takes. */
export const PUBLISH_HOOK_NAME_MAX = 128;

/** Why `name` can't be a publish script's name, or null: npm's own words for a script are never one (a leading `-`). */
export function publishHookNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim() || name !== name.trim()) return 'That is not a script’s name.';
  if (name.length > PUBLISH_HOOK_NAME_MAX) return 'That script’s name is too long.';
  // Read by npm as an option, and nothing a script is named with: never sent as one.
  if (name.startsWith('-') || /[\u0000-\u001f\u007f]/.test(name)) return 'That is not a script’s name.';
  return null;
}

/** Why `v` is not a target's publish scripts, or null: each list at most PUBLISH_HOOKS_MAX names, none twice. */
export function publishHooksProblem(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Those are not publish scripts.';
  const hooks = v as Record<string, unknown>;
  if (Object.keys(hooks).some((k) => k !== 'beforePublish' && k !== 'afterPublish')) return 'Those are not publish scripts.';
  for (const key of ['beforePublish', 'afterPublish'] as const) {
    const list = hooks[key];
    if (!Array.isArray(list)) return 'Those are not publish scripts.';
    if (list.length > PUBLISH_HOOKS_MAX)
      return `Choose at most ${PUBLISH_HOOKS_MAX} scripts to run ${key === 'beforePublish' ? 'before' : 'after'} publishing.`;
    for (const name of list) {
      const problem = publishHookNameProblem(name);
      if (problem) return problem;
    }
    if (new Set(list).size !== list.length) return 'A script is chosen twice in the same list.';
  }
  return null;
}

/** A project's deployment target and its last receipt, as kept in `.siteorigin/deploy.json`. */
export interface HostingBinding extends HostingTarget {
  /** Opaque and random; a new one each time the target changes, so a publish never records onto another target. */
  id: string;
  /** The connection it publishes with (HOSTING_CONNECTION_ID_RE): its ID alone, never a secret. */
  connectionId: string;
  receipt: HostingReceipt | null;
  /**
   * The deployment live at the target when it was chosen, which the author agreed to replace (#2656): one SiteOrigin Studio did
   * not put there, or the placeholder a new target was made with. Null when nothing was live. A publish goes over it
   * without asking again; any other deployment live there, without a receipt naming it, is asked about first.
   */
  replaces: string | null;
  /**
   * A folder on the author's own web server (provider `web-server`, #2659): where it is and how it is reached. Its
   * account is webServerAccountId of it, and its name webServerSiteName. Its site ID is its folder for a static site
   * (kind `folder`), and the app's root for a full one (kind `app`). Only a web server's target has one.
   */
  server?: WebServerFolder;
  /**
   * The Node.js app a full site is published to there (kind `app`, #3333), with `server` the connection, the app's
   * folder as the connection sees it, and the address it is mounted at. Only such a target has one.
   */
  app?: WebServerNodeApp;
  /**
   * The records each of the author's own domains replaced when it was added (#3327), by domain: only a Cloudflare
   * Pages project's, and only until the domain is removed, when they can be put back. SiteOrigin Studio keeps no other list of
   * domains, so they go with the target.
   */
  replacedDns?: Record<string, HostingReplacedDns>;
  /**
   * The preview last published to the target (#3882), which its live site does not serve: until it is published live
   * (which uses it up) or discarded. Only a static site's target at a host that makes previews has one.
   */
  preview?: HostingPreview;
  /** The package.json scripts a publish here runs (#4560), in Developer mode; none when left out. */
  publishHooks?: HostingPublishHooks;
}

/**
 * A static site published to a target as a preview (#3882): a deployment of its own at the host, at an address of its
 * own, that leaves the live site as it was. Publishing it live builds the project again, and goes ahead only when that
 * build is the same website (`digest`, as a receipt's), so what goes live is exactly what was previewed.
 */
export interface HostingPreview {
  /** The host's own name for the deployment. */
  deployId: string;
  /** The address of this deployment alone, to share. */
  url: string;
  /** Everything the publish handed the host (main/hosting/publish.ts, deployDigest). */
  digest: string;
  /** The project revision it was built from. */
  revision: number;
  /** When the host confirmed it (ISO 8601). */
  createdAt: string;
  /**
   * The day it was built for (YYYY-MM-DD, the building computer's calendar), which dated lists of entries are built as
   * of: publishing it live builds for the same day, so the website goes live as it was previewed.
   */
  day: string;
  /**
   * The moment (ms since the epoch) it was built for, which scheduled entries are published as of (#5504): publishing
   * it live builds for the same moment, so an entry whose time came since stays out of it, as previewed.
   */
  at: number;
}

/**
 * What a preview's request asks for (#3882): a preview of the website (`preview`), or one preview published live
 * (`promote`); or a publish to a named destination (#4559) by its ID, which never touches Production.
 */
export type HostingPublishIntent =
  { kind: 'preview' } | { kind: 'promote'; deployId: string } | { kind: 'destination'; destinationId: string };

/**
 * The deployment a target serves now, as its host says (#2656): its ID (the same name a receipt keeps), when it went
 * live (ISO 8601, when the host says), and the public address it is served at (when it has one).
 */
export interface HostingLiveDeployment {
  deployId: string;
  deployedAt: string | null;
  url: string | null;
}

/**
 * A project's targets, one for each way of publishing (#2530): its static site's and its full site's, each chosen and
 * kept on its own, so switching between them never publishes to the other's target. Null where it has none.
 */
export type HostingBindings = Record<HostingPublishMode, HostingBinding | null>;

/** The stages of a publish run, in order. */
export type HostingStage =
  'prepare' | 'tools' | 'build' | 'verify' | 'before-scripts' | 'upload' | 'restart' | 'rollback' | 'smoke' | 'after-scripts' | 'finalize';
/**
 * `tools`: a host's build tools being added to the project before its first build for that host (#3820). `restart`: a
 * web server's Node.js app asked to restart again, with nothing built or sent (#3340). `rollback`: the host asked to
 * put an earlier deployment back live, with nothing built or sent (#3880). `smoke`: a full site, live at the host,
 * being checked there (#2524). `before-scripts` and `after-scripts`: the project's publish scripts (#4560), run before
 * anything is sent and once the host has it; `done` and `total` count them.
 */
export const HOSTING_STAGES: readonly HostingStage[] = [
  'prepare',
  'tools',
  'build',
  'before-scripts',
  'verify',
  'upload',
  'restart',
  'rollback',
  'smoke',
  'after-scripts',
  'finalize'
];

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
  /** A web server's identity (its SSH host key, or a certificate that doesn't verify) needs the author's word first. */
  | 'untrusted-server'
  /** The web server folder already holds a website SiteOrigin Studio didn't put there (#2659): the author decides first. */
  | 'existing-site'
  /** The project has no deployment target. */
  | 'not-bound'
  /** The site, account, deployment or domain is not at the provider. */
  | 'not-found'
  /** The domain is already attached to another target, at this provider or under another account. */
  | 'domain-in-use'
  /** The host takes the domain only once its DNS is managed there (#2644): the app never moves it. */
  | 'managed-dns-required'
  /** The website, the host or the target cannot take the way of publishing asked for (a full site to a static host). */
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
  /** A browser sign-in that does not allow this (#2637): signing in again, allowing `permission`, does. */
  | 'permission-required'
  | 'closed'
  | 'read-only'
  /** A named destination (#4559) would publish where Production, or another destination, does: nothing was sent. */
  | 'conflict'
  | 'failed';

export interface HostingFailure {
  ok: false;
  code: HostingErrorCode;
  message: string;
  /** With `permission-required`: what to sign in again to allow, and on which connection. */
  permission?: HostingPermissionNeed;
}

export type HostingStatusResult = { ok: true; connections: HostingConnection[] } | HostingFailure;
/**
 * `user`: who the token belongs to, as the provider names them, where its adapter says. `warning`: signed out here, but
 * something is left at the host: the sign-in could not be revoked, or the host may still list the app. `revokeUrl`: with
 * `warning`, the host's page where the author ends it themselves (Netlify's authorized applications, #2633; Cloudflare's
 * Connected Applications, #4427). `connectionId`: the connection made, or kept in
 * place of the one it replaces (connecting), or forgotten (disconnecting).
 */
export type HostingConnectResult =
  | {
      ok: true;
      connection: HostingConnection;
      connectionId?: string;
      accounts: HostingAccount[];
      user?: string;
      warning?: string;
      revokeUrl?: string;
    }
  | HostingFailure;
/**
 * What signing in through the browser ended with (#2632): connected as a pasted token connects, or a failure. One that
 * could not sign in this way (switched off, or every loopback port taken) carries `fallbackUrl`, the host's page for
 * making an API token to paste instead.
 */
export type HostingSignInResult = HostingConnectResult | (HostingFailure & { fallbackUrl?: string });
/** `connectionId`: the connection the sites were listed or made with, for a binding to name. */
/** `partial`: the host had more sites than are read (a cap on its pages), so one left out may still be there (#3073). */
export type HostingSitesResult =
  | {
      ok: true;
      connectionId: string;
      accounts: HostingAccount[];
      sites: HostingSite[];
      user?: string;
      partial?: true;
      /**
       * What a browser sign-in lacks for each kind of target it may not use (#2637): a kind denied in an account for want of
       * one is allowed by signing in again; one denied without is the account's role refusing it, which signing in again
       * does not change.
       */
      permissions?: HostingPermissionNeed[];
    }
  | HostingFailure;
export type HostingSiteResult = { ok: true; connectionId: string; site: HostingSite } | HostingFailure;
/**
 * A target serving a deployment this project did not put there, as the author is asked about it (#2656):
 * `live-elsewhere` as it is chosen, `live-changed` as it is published to, changed at the host since the last publish
 * from here (another publish, a rollback in the host's dashboard). Nothing was changed; the author confirms replacing
 * that one deployment, by its ID.
 */
export interface HostingLiveFailure {
  ok: false;
  code: 'live-elsewhere' | 'live-changed';
  message: string;
  /** The target's name and the deployment it serves: the author confirms replacing this deployment, by its ID. */
  siteName: string;
  live: HostingLiveDeployment;
}

export type HostingBindingResult = { ok: true; binding: HostingBinding | null } | HostingFailure | HostingLiveFailure;

/**
 * A web server's identity, as the author is asked to accept it (#2658): `host-key`, an SFTP server's SSH host key;
 * `certificate`, an FTPS certificate that does not verify (`reason` says why). `changed`: it differs from the one
 * accepted before.
 */
export interface WebServerIdentityShown {
  kind: 'host-key' | 'certificate';
  fingerprint: string;
  changed: boolean;
  reason?: string;
}

/** A web server whose identity needs the author's word before anything is sent to it: nothing was sent. */
export interface WebServerTrustFailure {
  ok: false;
  code: 'untrusted-server';
  message: string;
  identity: WebServerIdentityShown;
}

/**
 * A web server folder that isn't there, in a folder that is (#3293): Test and connect makes it when it is asked again
 * with `makeFolder`. Nothing was changed.
 */
export interface WebServerMissingFolderFailure {
  ok: false;
  code: 'not-found';
  message: string;
  canMakeFolder: true;
}

/**
 * A web server folder that already holds a website SiteOrigin Studio didn't put there (#2659), found before its first upload:
 * `found`, what showed it (`index.php`, `wp-config.php`, `index.html`). Nothing was changed. The author publishes into
 * a subfolder instead, or confirms replacing it (HostingPublishRequest.replaceSite), which first backs up the files it
 * would replace and the folder's `.htaccess`.
 */
export interface WebServerExistingSiteFailure {
  ok: false;
  code: 'existing-site';
  message: string;
  found: string[];
}

/** A local copy of the files a publish replaced on a web server (#2659): the folder it is in, and how many files. */
export interface WebServerBackup {
  path: string;
  files: number;
}

/**
 * A folder on the author's own web server to publish the open project's static site to (#2659), and how to sign in:
 * a password, or (SFTP) a private key with its passphrase. The password, key and passphrase go from the editor to the
 * main process only here, are kept for the target alone, and are never sent back. Left out when the target is the same
 * server, user and folder as now, the credential kept for it stays.
 */
export interface WebServerBindingRequest {
  /**
   * The way of publishing the target is for (#3339): a static site's folder (`folder`), or a full site's Node.js app
   * (`app`), already set up in cPanel's Setup Node.js App.
   */
  mode: HostingPublishMode;
  protocol: WebServerProtocol;
  host: string;
  port?: number;
  username: string;
  /** The folder the website goes in, as the connection sees it: a full site's is its app's folder. */
  folder: string;
  /** A full site's: its app's folder as cPanel names it (Application root), below the account's home folder (WebServerNodeApp.root). */
  appRoot?: string;
  publicUrl: string;
  auth: 'password' | 'key';
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /**
   * The identity the author accepted (#2660, #3161): one this very server showed a browse of its folders, or the save
   * before this one, from this project. Saving signs in with it, and keeps it with the target once that sign-in works,
   * so the first publish doesn't ask again. Any other fingerprint is not signed in with: the server is asked again.
   */
  trustedFingerprint?: string;
  /**
   * Make the folder when it isn't there and its parent is (#3161): set for a subfolder the author was asked to choose
   * beside a website already in the folder, and when the author says to make one that was refused as missing (#3293).
   * Otherwise a folder that isn't there is refused (`not-found`, with `canMakeFolder` when it can be made). Never a
   * full site's: cPanel makes an app's folder as it sets the app up.
   */
  makeFolder?: true;
}

/**
 * Saving a web server folder (#3161), which first signs in, checks the folder is there and puts a file in it and
 * deletes it again. `existingSite`: the folder holds a website SiteOrigin Studio didn't put there, which the first publish asks
 * about. `hostReport`: what the server was found to run (#3336), with the host report to copy. `untrusted-server` asks for the author's word on the server's identity first: nothing was sent to it, and
 * nothing was saved; saving again with its fingerprint accepts it.
 */
export type WebServerBindingResult =
  | { ok: true; binding: HostingBinding; existingSite: boolean; hostReport: WebServerHostReport }
  | HostingFailure
  | WebServerTrustFailure
  | WebServerMissingFolderFailure
  | WebServerNodeUnavailableFailure
  | WebServerReportedFailure;

/**
 * A site with a server refused for a server Test and connect found to run no Node.js apps (#3343): `message` says why
 * in plain words, and `hostReport` is what was found. Nothing was saved.
 */
export interface WebServerNodeUnavailableFailure {
  ok: false;
  code: 'unsupported-target';
  message: string;
  hostReport: WebServerHostReport;
}

/** A test that stopped at the folder after finding what the server runs (#4241): `message` is the folder error, `hostReport` is offered beside it. */
export interface WebServerReportedFailure {
  ok: false;
  code: Exclude<HostingErrorCode, 'unsupported-target'>;
  message: string;
  hostReport: WebServerHostReport;
}

/**
 * Look at the folders on the author's own web server before choosing one (#2660): the connection as the form holds it
 * (left without a password or key, the one kept for the open project's target on the same account), the folder to list
 * (`.`, the account's home, when left out), and the identity the author accepted when the server asked.
 */
export interface WebServerBrowseRequest {
  /** The way of publishing whose target's password or key is used when none is given; a static site's when left out. */
  mode?: HostingPublishMode;
  protocol: WebServerProtocol;
  host: string;
  port?: number;
  username: string;
  auth: 'password' | 'key';
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /** Below the account's home folder (`public_html/blog`), or absolute; `.` for the home folder itself. */
  directory?: string;
  trustedFingerprint?: string;
}

/** The most folders a browse lists. */
export const WEB_SERVER_BROWSE_MAX = 500;

/**
 * The folders in a folder on a web server (#2660), by name and sorted, as `directory` is written (`.` for the account's
 * home). `untrusted-server` asks for the author's word on the server's identity first: nothing was sent to it.
 */
export type WebServerBrowseResult =
  { ok: true; directory: string; folders: string[]; truncated: boolean } | HostingFailure | WebServerTrustFailure;

/** The most bytes of a password, passphrase or private key kept. */
export const WEB_SERVER_SECRET_MAX = 16 * 1024;
/** Where the host serves a project's target, or null when it has no address yet. */
export type HostingProductionUrlResult = { ok: true; url: string | null } | HostingFailure;

/**
 * Who a target's live address is open to (#2815): anyone, only those signed in to the host's team (Netlify's Project
 * visibility on a new team, say), or not known. A site behind the host's own password is not known here: #2620 says it.
 */
export type HostingVisitorAccess = 'public' | 'team' | 'unknown';
export type HostingVisitorAccessResult = { ok: true; access: HostingVisitorAccess } | HostingFailure;

/**
 * What Check what's live found at the open project's target (#2656): `recorded`, the publish whose upload had an
 * unknown outcome went live, and is now the target's receipt; `unchanged`, the host still serves what it served
 * before that upload (or the last receipt), so it can be published again; `other`, it serves a deployment from
 * somewhere else; `none`, nothing is live there.
 */
export type HostingCheckLiveResult =
  | {
      ok: true;
      status: 'recorded' | 'unchanged' | 'other' | 'none';
      message: string;
      live: HostingLiveDeployment | null;
      binding: HostingBinding;
    }
  | HostingFailure;

/**
 * Where this project published to from the folder it was in before (#2654): the folder moved or was renamed, or this
 * is a copy of it. Neither target is used until the author confirms it for this folder (adoptPublishing).
 */
export interface FormerPublishing {
  /** The folder a target was chosen in is still there: this project is a copy, and the original still publishes there. */
  copy: boolean;
  /** The site it published to straight to a host. */
  host: { bindingId: string; provider: HostingProviderId; siteName: string } | null;
  /** The Git repository it published to. */
  git: { bindingId: string; url: string; branch: string } | null;
}
export type FormerPublishingResult = { ok: true; former: FormerPublishing | null } | HostingFailure;
/** The author's yes to the targets they were shown, for the opening they were shown in. */
export interface AdoptPublishingRequest {
  opening: string;
  copy: boolean;
  host: string | null;
  git: string | null;
}
export type AdoptPublishingResult = { ok: true; host: boolean; git: boolean } | HostingFailure;

/**
 * The page of a form a first publish's next steps open, for a test from it (#3526): the form, the page's title, and
 * its address on the live site.
 */
export interface HostingFormPage {
  form: 'contact' | 'signup';
  title: string;
  url: string;
}

/** A page to send a test from once the website is live, and the kind of form there it tests (#2657, #3679). */
export interface HostingFormTest {
  page: string;
  form: 'contact' | 'signup';
}

export type HostingPublishResult =
  | {
      ok: true;
      /**
       * Nothing was sent (#2651): the website built the same as the last publish to the target, which the host still
       * serves. `receipt` is that publish's, as it was recorded.
       */
      upToDate?: true;
      receipt: HostingReceipt;
      /** False when the provider confirmed the deployment but the project could not record it. */
      receiptSaved: boolean;
      /** The project had no receipt for this target before: its first publish there. */
      firstPublish: boolean;
      warnings: string[];
      notes: ExportNote[];
      /** Pages the browser check could not open before the website went live (ExportResult.browserCheck). */
      browserCheck?: ExportBrowserCheck;
      /** Website content edited while it was built is missing from what went live (ExportResult.laterEdits). */
      laterEdits?: true;
      /** The pages of the forms new or changed since the last publish there, each with its kind, to send a test from (#2657). */
      formTests: HostingFormTest[];
      /** The page of one of them a first publish's next steps open, for a test (#3526). */
      formPage?: HostingFormPage | null;
      /** The files a first publish to a web server replaced, backed up first at the author's word (#2659). */
      backup?: WebServerBackup;
      /** What the project's own scripts run after publishing did not do (#4560): the site was published all the same. */
      afterPublishIssue?: string;
    }
  | {
      /**
       * Live at the host, and recorded as its receipt, but it did not answer as it should when checked there, or the
       * check was interrupted (#2524): its receipt says how. No other failure has this code, or a receipt.
       */
      ok: false;
      code: 'smoke-failed';
      /** Nothing was sent: the website builds the same as what the host serves, and its visitors were asked again (#2815). */
      upToDate?: true;
      message: string;
      receipt: HostingReceipt;
      receiptSaved: boolean;
      firstPublish: boolean;
      warnings: string[];
      notes: ExportNote[];
      laterEdits?: true;
      formTests: HostingFormTest[];
      formPage?: HostingFormPage | null;
      afterPublishIssue?: string;
    }
  | (HostingFailure & { warnings: string[]; details?: string; backup?: WebServerBackup })
  /** The target serves a deployment this project did not put there: nothing was built or sent (#2656). */
  | (HostingLiveFailure & { warnings: string[] })
  /** A web server's identity needs the author's word, or its folder holds a website already (#2659): nothing was sent. */
  | ((WebServerTrustFailure | WebServerExistingSiteFailure) & { warnings: string[]; backup?: WebServerBackup });

/**
 * A preview published (#3882): the host has it at its own address, and the live site is as it was. `previewSaved`:
 * false when the project could not keep it, so it can't be published live or discarded from here.
 */
export interface HostingPreviewPublished {
  ok: true;
  preview: HostingPreview;
  previewSaved: boolean;
  warnings: string[];
  notes: ExportNote[];
  browserCheck?: ExportBrowserCheck;
  laterEdits?: true;
}

/**
 * Published to a named destination (#4559): the destination as it is kept now, with its receipt. `receiptSaved`: false
 * when the host confirmed it but the project could not keep it.
 */
export interface HostingDestinationPublished {
  ok: true;
  destination: HostingDestination;
  /** Nothing was sent: the website builds the same as what the destination's own target still serves. */
  upToDate?: true;
  receiptSaved: boolean;
  warnings: string[];
  notes: ExportNote[];
  browserCheck?: ExportBrowserCheck;
  laterEdits?: true;
}

/**
 * What a publish with an intent comes to (#3882): a preview's is a preview published, a destination's (#4559) a
 * destination published, or the failures a publish has.
 */
export type HostingPublishOutcome = HostingPublishResult | HostingPreviewPublished | HostingDestinationPublished;

/**
 * Restart the Node.js app a site with a server was last published to on a web server, and check it again (#3340): the
 * target the author confirmed (its binding's ID), and as a publish's, `id` for its stages and for calling it off.
 */
export interface HostingRestartAppRequest {
  bindingId: string;
  id?: string;
}

/** The most deployments a target's history lists (#3880): the host's newest, which a rollback can choose from. */
export const HOSTING_HISTORY_MAX = 20;

/**
 * One of a target's earlier deployments, as its host keeps it (#3880): its ID (the same name a receipt keeps), when it
 * was made (ISO 8601, when the host says), and the address it alone is served at (when it has one).
 */
export interface HostingDeployment {
  deployId: string;
  createdAt: string | null;
  url: string | null;
}

/**
 * A target's recent deployments, newest first (#3880): those a rollback can put back live, with what the target serves
 * now (which may be one of them, or none).
 */
export type HostingDeploymentsResult =
  { ok: true; deployments: HostingDeployment[]; live: HostingLiveDeployment | null; bindingId: string } | HostingFailure;

/**
 * Put one of the target's earlier deployments back live (#3880): the target the author confirmed (its binding's ID), the
 * deployment chosen from its history, and what the history said was live as it was chosen, so a rollback over a target
 * that has changed since is refused, never sent. `id` names the run, as a publish's does.
 */
export interface HostingRollbackRequest {
  bindingId: string;
  deployId: string;
  expectedLive: string | null;
  id?: string;
}

/**
 * What a publish asks for: the target the author confirmed (its binding's ID) and the way of publishing they chose,
 * and as exportStatic's, `id` and `published`. A mode that is not the target's, or not Site settings › Deployment's, is
 * refused (`unsupported-target`), never published the other way.
 */
export interface HostingPublishRequest {
  /** The snapshot's designPuts as it was asked for (#5406): another design landed since stops it. */
  designSeen?: number;
  bindingId: string;
  mode: HostingPublishMode;
  /** Up to 64 characters: its stages carry it, and hostingCancel(id) calls it off. */
  id?: string;
  published?: string[];
  /** The Public URL the editor asked with, "" for none (#2641): a website staged with another is not built. */
  publicUrl?: string;
  /**
   * Publish anyway (#2651): send the website even when it built the same as what the host serves, as after a change
   * made at the host (Netlify's form detection turned on, a variable set there).
   */
  force?: boolean;
  /**
   * The project's revision its checks ran on (Publish changes, #2650): one changed since, before the build copies it,
   * is not published, so nothing goes out that those checks didn't see.
   */
  checked?: number;
  /**
   * The deployment live at the target that the author confirmed replacing (HostingLiveFailure.live.deployId, #2656):
   * the publish goes over that one deployment, and still stops for any other.
   */
  replaceLive?: string;
  /**
   * The author confirmed that the host's own password protection is turned on (#2620): a Password protected site is
   * published to Vercel or Netlify only with it, since nothing in the files they serve checks a password.
   */
  hostProtected?: boolean;
  /**
   * The author confirmed replacing the website already in a web server folder (WebServerExistingSiteFailure): the files
   * it would replace, and its `.htaccess`, are backed up first, then the publish goes ahead. For this publish alone.
   */
  replaceSite?: true;
  /**
   * A static site's preview (#3882): `preview` publishes the website as a preview, which changes nothing of the live
   * site or what the project records of it; `promote` publishes the target's preview with that deployment ID live, only
   * when the project still builds the same website. Left out: an ordinary publish to the live site.
   */
  intent?: HostingPublishIntent;
}

/**
 * A publish to a named destination (#4559): the way of publishing, `id`, `published`, `publicUrl` and `checked` as a
 * publish to Production's, and the destination by its ID. Nothing Production alone is published with goes with it.
 */
export interface HostingDestinationPublishRequest {
  mode: HostingPublishMode;
  id?: string;
  published?: string[];
  publicUrl?: string;
  checked?: number;
  intent: { kind: 'destination'; destinationId: string };
}

/** Discard the target's preview (#3882): the binding's ID and the preview's deployment, so an older one is never what goes. */
export interface HostingDiscardPreviewRequest {
  bindingId: string;
  deployId: string;
}

/** What discarding a preview came to: the target as it is kept now, without it. */
export type HostingDiscardPreviewResult = { ok: true; binding: HostingBinding | null } | HostingFailure;

/** Choosing a target (BuilderApi.project.hostingSetBinding): `replaceLive` as a publish's, for what it serves now. */
export interface HostingSetBindingOptions {
  replaceLive?: string;
  /**
   * Chosen from a provider's link file found in the project (#4561), opened as this (its workspace key): saved only while
   * that opening is still the project open and the way it is chosen for still has no target, so neither a target chosen
   * meanwhile nor another project opened since is given the detected site.
   */
  onlyUnboundIn?: string;
}

/** The provider link files a project folder can hold (#4561), as the Vercel, Netlify and Wrangler command lines write them. */
export const HOSTING_LINK_FILES = [
  '.vercel/project.json',
  '.netlify/state.json',
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc'
] as const;
export type HostingLinkFile = (typeof HOSTING_LINK_FILES)[number];

/**
 * What a provider's link file in the project names (#4561): the provider, the file, and whatever it says of the target:
 * its ID (Vercel's project, Netlify's site), its name, its kind (a Wrangler file names a Pages project or a Worker), and
 * the account or team it is in. A file says only some of these: Netlify's names the site alone.
 */
export interface HostingLinkHint {
  provider: CloudHostingProviderId;
  file: HostingLinkFile;
  kind: HostingTargetKind;
  siteId?: string;
  siteName?: string;
  accountId?: string;
}

/**
 * What a link file came to, checked against the accounts connected here (#4561):
 * - `ready`: one site matches, and the file named its account (or needs none): imported with one click.
 * - `confirm`: sites match but the file doesn't settle which (several accounts reach one by that name, or the file names
 *   no account): the author chooses, or confirms the one, before anything is saved.
 * - `not-connected`: no account is connected to the provider here.
 * - `not-found`: no connected account has the site.
 * - `unchecked`: a listing failed or was cut short, or a connected account may not list targets of the kind (a
 *   Cloudflare sign-in allowing Pages alone), so the site may be there unseen: never said to be missing.
 * - `other-mode`: the target takes the other way of publishing (a Pages project a static site, a Worker a full one).
 */
export type HostingLinkState = 'ready' | 'confirm' | 'not-connected' | 'not-found' | 'unchecked' | 'other-mode';

/** A link file found in the project, as Publish offers it: the targets it matches, each chosen as a listed site is. */
export interface HostingDetectedLink {
  hint: HostingLinkHint;
  state: HostingLinkState;
  targets: HostingTarget[];
}

/** The link files found for a way of publishing that has no target yet (BuilderApi.project.hostingDetectLinks). */
export type HostingDetectLinksResult = { ok: true; links: HostingDetectedLink[] } | HostingFailure;

/** What a publish says when the project changed between its checks and the build copying it (HostingPublishRequest.checked). */
export const HOSTING_CHANGED_SINCE_CHECKS =
  'The project changed after its checks ran, so nothing was published. Publish again to check and publish the latest changes.';

/** What calling off a publish did: asked it to stop, came too late (it is being recorded), or found none by that ID. */
export type HostingCancelResult = 'requested' | 'too-late' | 'not-found';

/** What a publish called off says. */
export const HOSTING_CANCELLED = 'Publishing was canceled before the new version went live. The site at the host is unchanged.';
/** What a publish called off or cut off during its upload says. */
export const HOSTING_OUTCOME_UNKNOWN =
  'Publishing stopped during the upload, so the host may or may not have the new version. Check the site at the host before publishing again.';

/**
 * A variable the site's endpoints read (src/env-names.json), and where it is set: on the target (`host`), and in the
 * project's `.env` on this computer (`local`). Never its value, from either.
 */
export interface HostingEnvVariable {
  name: string;
  host: boolean;
  local: boolean;
}

/**
 * Where the author sets a full site's variables when SiteOrigin Studio can't on its web server's Node.js app (#3342): under the
 * app in cPanel's Setup Node.js App (`cpanel`: no commands run there, or no selector SiteOrigin Studio can ask), or from here once
 * the first publish has set the app up (`publish-first`).
 */
export type HostingEnvSetup = 'cpanel' | 'publish-first';

/** The site's variables at its target: where each is set, or (#3342) the names alone, with where the author sets them instead. */
export type HostingEnvResult =
  { ok: true; variables: HostingEnvVariable[] } | { ok: true; setup: HostingEnvSetup; names: string[] } | HostingFailure;

/**
 * Set or replace one variable on the project's target (its binding's ID, as the author confirmed it): to a value the
 * author `entered`, or to the one the project's `.env` holds (`local`), which never leaves the main process. Only a
 * name src/env-names.json declares.
 */
export type HostingSetEnvRequest = { bindingId: string; name: string } & (
  { source: 'entered'; value: string } | { source: 'local'; allow?: string }
);

/**
 * The kind of development value a `.env` value looks like (#3203): a payment provider's `test-key`, a `sandbox`
 * account's, or a `local` address on this computer. A value sent from `.env` that looks like one is sent only once the
 * author confirms it: HostingSetEnvRequest's `allow`, the `confirm` its HostingEnvValueFailure gave.
 */
export type HostingEnvValueWarning = 'test-key' | 'sandbox' | 'local';

/** What the dialog says of a value of each kind, after the variable's name: never any part of the value. */
export const ENV_VALUE_WARNING_TEXT: Record<HostingEnvValueWarning, string> = {
  'test-key': 'looks like a test key',
  sandbox: 'looks like a sandbox value',
  local: 'points to an address only this computer can reach'
};

/**
 * A value in `.env` that looks like one for development (#3203): nothing was sent. The author sends it anyway, with
 * `confirm` as the request's `allow`, or enters another value. Only the kind is said, never the value or any part of
 * it. `confirm` is opaque, and stands for this value alone: one changed in `.env` since is asked about again.
 */
export interface HostingEnvValueFailure {
  ok: false;
  code: 'dev-value';
  message: string;
  warning: HostingEnvValueWarning;
  confirm: string;
}

/**
 * What setting a variable did; never its value. `outcome-unknown`: the host may or may not have the new value. `notice`:
 * set, but not yet in use there, and what to do about it (a web server's app that couldn't be restarted, #3342).
 */
export type HostingSetEnvResult = { ok: true; variable: HostingEnvVariable; notice?: string } | HostingFailure | HostingEnvValueFailure;

/** The scripts the open project's package.json declares, which a target's publish can run (#4560), in Developer mode. */
export type HostingPublishScriptsResult = { ok: true; scripts: string[] } | HostingFailure;

/** The package.json scripts a publish to the project's target (its binding's ID, as the author confirmed it) runs (#4560). */
export interface HostingSetPublishHooksRequest {
  mode: HostingPublishMode;
  bindingId: string;
  hooks: HostingPublishHooks;
}

/** The target as it is kept with them. */
export type HostingSetPublishHooksResult = { ok: true; binding: HostingBinding } | HostingFailure;

/** Remove one variable from the project's target (its binding's ID, as the author confirmed it) (#3202): a declared name. */
export interface HostingRemoveEnvRequest {
  bindingId: string;
  name: string;
}

/** What removing a variable did. `outcome-unknown`: the host may or may not still have it. */
export type HostingRemoveEnvResult = { ok: true; variable: HostingEnvVariable; notice?: string } | HostingFailure;

/** The author's own domains on the project's target (#2645), as the host reports them. */
export type HostingDomainsResult = { ok: true; domains: HostingDomain[] } | HostingFailure;

/** One domain on the project's target (its binding's ID, as the author confirmed it), by the name the author typed. */
export interface HostingDomainRequest {
  bindingId: string;
  name: string;
}

/**
 * Add a domain (#2645). With `www`, the author also asks for `www.<name>` to be sent to it (#3328). `replace`: the
 * `confirm` of the HostingDomainConflictFailure the author agreed to (#3327), so the records it listed, and only those,
 * are replaced by the one the host needs.
 */
export interface HostingAddDomainRequest extends HostingDomainRequest {
  www?: boolean;
  replace?: string;
}

/**
 * Remove a domain (#2645). `restore`: put back the records adding it replaced (#3327), when the target kept them.
 * `confirm`: the HostingDomainDnsResult's, which stands for what was kept when the author was asked: kept since, they
 * are asked again.
 */
export interface HostingRemoveDomainRequest extends HostingDomainRequest {
  restore?: boolean;
  confirm?: string;
}

/** Records in words, for the author: "an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied)". */
export function dnsRecordsInWords(records: readonly { type: string; value: string; proxied?: boolean }[]): string {
  const each = records.map(
    (r) => `${withArticle(r.type)} record${r.value ? ` pointing at ${r.value}` : ''}${r.proxied ? ' (proxied)' : ''}`
  );
  return each.length <= 2 ? each.join(' and ') : `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}`;
}

/** A DNS record at a domain's name that sends visitors elsewhere, as the author is shown it (#3327). */
export interface HostingDnsRecordInWay {
  type: HostingReplacedDnsType;
  /** What it points at: an address, or a host name. */
  value: string;
  /** Whether the host proxies it (Cloudflare's orange cloud). */
  proxied: boolean;
}

/**
 * The domain's name already has records in the host's DNS that send it elsewhere (#3327): nothing was changed. The
 * author replaces them with the one the host needs by adding it again with `confirm` as the request's `replace`, or
 * leaves them. `confirm` is opaque, and stands for these records alone: any changed since is asked about again.
 */
export interface HostingDomainConflictFailure {
  ok: false;
  code: 'dns-conflict';
  message: string;
  /** The zone the records are in, as the host names it. */
  zone: string;
  records: HostingDnsRecordInWay[];
  confirm: string;
}

/**
 * What came of sending `www.<name>` to a bare domain as it was added (#3328): `made`, visitors there are redirected to
 * it (the redirect and the record it needs are in place); `skipped`, it was not set up, and `reason` says why and what
 * the author can do. The domain itself was added either way.
 */
export type HostingWwwRedirect = { status: 'made' } | { status: 'skipped'; reason: string; permission?: HostingPermissionNeed };

/**
 * What adding or checking a domain came to: the domain as the host has it now, and with an add that asked for it, what
 * became of its www. `note`: something the author has to know that nothing else will say (records replaced that could
 * not be kept to put back). `added`: where the add made the domain's DNS record, in words (#3352).
 */
export type HostingDomainResult =
  | { ok: true; domain: HostingDomain; www?: HostingWwwRedirect; note?: string; added?: string }
  | HostingFailure
  | HostingDomainConflictFailure;

/**
 * Whether removing a domain takes something SiteOrigin Studio made with it (#3326), read before the author confirms:
 * `made`, it is there, and goes with the domain; `kept`, there is none (its DNS is kept elsewhere, or what is there is
 * someone else's), so the DNS stays as it is; `unknown`, the host did not say.
 */
export type HostingDnsMade = 'made' | 'kept' | 'unknown';

/** What removing a domain does to its DNS: its own record (#3326), and the redirect from its www with that one's record (#3328). */
export interface HostingDomainDns {
  record: HostingDnsMade;
  www: HostingDnsMade;
}
/**
 * `restore`: the records adding the domain replaced (#3327), which removing it can put back. `confirm` stands for them
 * (or for none), and goes with the removal the author confirms.
 */
export type HostingDomainDnsResult =
  { ok: true; dns: HostingDomainDns; restore?: HostingDnsRecordInWay[]; confirm?: string } | HostingFailure;

/**
 * What removing a domain came to. `left`: the domain is off the target, but the DNS record SiteOrigin Studio made for it
 * is still there, or could not be looked for: which record, why, and what the author does about it.
 */
export type HostingRemoveDomainResult = { ok: true; left?: string } | HostingFailure;
