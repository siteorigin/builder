/**
 * Named destinations (#4559): places other than Production that a project publishes to, such as Staging, QA or Client
 * Review, kept beside its Production targets in `.siteorigin/deploy.json`. A destination is either an alias on
 * Production's own static target (a Cloudflare Pages branch, or a Netlify draft alias), which never changes what the
 * live site serves, or a target of its own (another Pages project, Worker, Netlify site or Vercel project) on a
 * connected account. Each keeps its own receipt, so whether it is up to date, where it is and when it was last published
 * are its own.
 *
 * Publishing to a destination fails closed (destinationConflict): it never goes where Production, or another
 * destination, publishes. The comparison is made on what each target resolves to at the host: the project or site and
 * its account, a Worker's name, a Pages alias as Cloudflare cuts it (28 characters), a Netlify alias, and the Git
 * branches the host or the project's own Git publishing deploy from.
 */
import {
  HOSTING_PROVIDER_LABELS,
  type HostingFailure,
  hostingKindNoun,
  type CloudHostingProviderId,
  type HostingPublishMode,
  type HostingTargetKind
} from './hosting';

/** The most destinations a project keeps. */
export const HOSTING_DESTINATIONS_MAX = 10;
/** A destination's ID: random, and nothing else. */
export const HOSTING_DESTINATION_ID_RE = /^hd_[0-9a-f]{24}$/;
/** The longest a destination's name is. */
export const HOSTING_DESTINATION_NAME_MAX = 40;
/** The name the first destination is offered with. */
export const DEFAULT_DESTINATION_NAME = 'Staging';
/** What the editor calls the live site's own targets, which no destination may be named. */
export const PRODUCTION_NAME = 'Production';

/**
 * The branch the single preview of #3882 goes up on (cloudflare.ts, PAGES_PREVIEW_BRANCH): never a destination's alias,
 * so neither replaces the other.
 */
export const PAGES_PREVIEW_BRANCH = 'siteorigin-preview';
/** The longest alias Cloudflare Pages serves a branch at: a longer branch's alias is cut to this. */
export const PAGES_ALIAS_MAX = 28;
/** The longest alias Netlify takes for a draft deploy (its CLI's `--alias` limit). */
export const NETLIFY_ALIAS_MAX = 37;
/** The longest DNS label: a Netlify alias is served at `{alias}--{site}.netlify.app`, one label. */
const DNS_LABEL_MAX = 63;

/** The kinds of target, by provider, a destination can be an alias on (a static site only). */
export const HOSTING_ALIAS_KINDS: Record<CloudHostingProviderId, readonly HostingTargetKind[]> = {
  cloudflare: ['pages'],
  netlify: ['site'],
  vercel: []
};

/** Whether a destination can be an alias on Production's target of `kind` at `provider`, for a site published `mode`. */
export const hostingAliasable = (provider: string, kind: HostingTargetKind, mode: HostingPublishMode): boolean =>
  mode === 'static' && (HOSTING_ALIAS_KINDS as Record<string, readonly HostingTargetKind[] | undefined>)[provider]?.includes(kind) === true;

/** The longest alias a provider takes. */
export const hostingAliasMax = (provider: CloudHostingProviderId): number =>
  provider === 'cloudflare' ? PAGES_ALIAS_MAX : NETLIFY_ALIAS_MAX;

/** Where a destination publishes, by the target it names at the host. */
interface DestinationTargetBase {
  /** The connection it publishes with: its ID alone, never a secret. */
  connectionId: string;
  provider: CloudHostingProviderId;
  accountId: string;
  /** The account's name as the host calls it, for the editor; never an identifier. */
  accountName?: string;
  kind: HostingTargetKind;
  siteId: string;
  siteName: string;
}

/**
 * `alias`: on Production's static target (`bindingId`, the binding it was added for), at an alias of its own: a branch
 * of the Pages project, or a draft alias of the Netlify site. Production chosen again since (another binding) leaves it
 * with nowhere to go until it is added again.
 * `site`: a target of its own. `replaces`: the deployment it served when it was added, which the author agreed to
 * replace; anything else served there that this destination did not publish stops a publish.
 */
export type HostingDestinationTarget =
  | (DestinationTargetBase & { via: 'alias'; bindingId: string; alias: string })
  | (DestinationTargetBase & { via: 'site'; replaces: string | null });

/** What the host said of the last publish to a destination. */
export interface HostingDestinationReceipt {
  /** The address the destination serves it at. */
  url: string;
  /** The host's own name for the deployment. */
  deployId: string;
  /** Everything the publish handed the host (main/hosting/publish.ts, deployDigest). */
  digest: string;
  /** The project revision it was built from. */
  revision: number;
  /** When the host confirmed it (ISO 8601). */
  publishedAt: string;
}

export interface HostingDestination {
  id: string;
  name: string;
  /** The way of publishing it takes: a static site, or a site with a server (only to a target of its own). */
  mode: HostingPublishMode;
  target: HostingDestinationTarget;
  receipt: HostingDestinationReceipt | null;
}

/** A destination's change in Publish settings: added, renamed or removed. Where it publishes is never changed. */
export type HostingDestinationChange =
  | {
      kind: 'add';
      name: string;
      /**
       * `alias`: on Production's static target, the binding the editor showed. `site`: a target listed for the
       * connection (hostingListSites), by its ID.
       */
      target:
        | { via: 'alias'; bindingId: string; alias: string }
        | {
            via: 'site';
            connectionId: string;
            provider: CloudHostingProviderId;
            accountId: string;
            kind: HostingTargetKind;
            siteId: string;
          };
    }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'remove'; id: string };

/** What a change to the destinations came to: the list as it is kept now. */
export type HostingDestinationsResult = { ok: true; destinations: HostingDestination[] } | HostingFailure;

/** A destination's name as it is kept: trimmed, with its spaces as one. */
export const destinationNameOf = (name: string): string => name.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Why `name` can't name a destination among `others` (their names), or null when it can. */
export function destinationNameProblem(name: string, others: readonly string[]): string | null {
  const kept = destinationNameOf(name);
  if (!kept) return 'Name the destination.';
  if ([...kept].length > HOSTING_DESTINATION_NAME_MAX) return `A destination’s name is at most ${HOSTING_DESTINATION_NAME_MAX} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(kept)) return 'A destination’s name can’t hold control characters.';
  const folded = kept.toLocaleLowerCase('en');
  if (folded === PRODUCTION_NAME.toLowerCase()) return `${PRODUCTION_NAME} is the live site’s own name. Choose another name.`;
  if (others.some((o) => destinationNameOf(o).toLocaleLowerCase('en') === folded)) return `Another destination is named ${kept}.`;
  return null;
}

/** An alias as the editor offers it for a name: the name in lower case, with hyphens for anything else. */
export function suggestedAlias(name: string, provider: CloudHostingProviderId): string {
  const max = hostingAliasMax(provider);
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/**
 * Why `alias` can't be a destination's alias at `provider` on the site `siteName`, or null when it can. It is taken only
 * as one DNS label the host serves as it is: lower-case letters, digits and single hyphens, never at either end, so the
 * address it is served at is the alias itself, not one the host makes of it.
 */
export function destinationAliasProblem(alias: string, provider: CloudHostingProviderId, siteName: string): string | null {
  const max = hostingAliasMax(provider);
  if (!alias) return 'Give the destination an alias.';
  if (!/^[a-z0-9](?:[a-z0-9]|-(?!-))*$/.test(alias) || alias.endsWith('-'))
    return 'An alias is lower-case letters, digits and single hyphens, starting and ending with a letter or digit.';
  if (alias.length > max) return `An alias on ${HOSTING_PROVIDER_LABELS[provider]} is at most ${max} characters.`;
  if (provider === 'netlify') {
    if (/^deploy-preview-\d+$/.test(alias) || /^[0-9a-f]{24}$/.test(alias))
      return 'Netlify uses aliases of that form for its own deploys. Choose another alias.';
    if (`${alias}--${siteName}`.length > DNS_LABEL_MAX)
      return `The alias and the site’s name together are too long for an address at Netlify. Choose an alias of at most ${Math.max(1, DNS_LABEL_MAX - 2 - siteName.length)} characters.`;
  }
  if (
    provider === 'cloudflare' &&
    aliasForms(alias, PAGES_ALIAS_MAX).some((f) => aliasForms(PAGES_PREVIEW_BRANCH, PAGES_ALIAS_MAX).includes(f))
  )
    return 'SiteOrigin Builder publishes its previews at that alias. Choose another alias.';
  return null;
}

/**
 * The addresses a branch name may be served at as an alias, cut to `max` characters: as Cloudflare documents it (lower
 * case, everything but letters and digits a hyphen), and as it is seen to do it (runs of hyphens as one, none at either
 * end). Both are compared, so a branch is never taken as clear of another while either form says they meet.
 */
export function aliasForms(branch: string, max: number): string[] {
  const lower = branch.toLowerCase().replace(/[^a-z0-9]/g, '-');
  const plain = lower.slice(0, max);
  const tidy = lower.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, max).replace(/-$/, '');
  return [...new Set([plain, tidy, plain.replace(/-+$/, '')].filter(Boolean))];
}

/** A target a project publishes to, as the guard compares them: Production's either way, or a destination's. */
export interface ClaimedTarget {
  /** Who it is, as a sentence names it: Production, or the destination's name. */
  label: string;
  /** The destination's ID, or null for Production. */
  destinationId: string | null;
  provider: string;
  accountId: string;
  kind: HostingTargetKind;
  siteId: string;
  siteName: string;
  /** The alias it publishes at on that target, or null when it is the target's own address (the whole target). */
  alias: string | null;
}

/** What the guard knows besides the targets: branches deployed from that an alias must not meet. */
export interface DestinationFacts {
  /** The branch the host deploys the live site from, as it said just now; undefined when it was not asked. */
  productionBranch?: string | null;
  /** The branch the project's own Git publishing pushes to, when the host deploys from that repository. */
  gitBranch?: string | null;
  /** Branches the host deploys from Git besides production, each at an alias of its own (Netlify's branch deploys). */
  branches?: readonly string[];
  /** The host deploys every branch of the repository it is linked to, each at an alias of its own: any alias may meet one. */
  allBranches?: boolean;
}

/** The keys that name a target's resource at its host, whichever connection reached it. */
function resourceKeys(t: Pick<ClaimedTarget, 'provider' | 'accountId' | 'kind' | 'siteId' | 'siteName'>): string[] {
  // A Pages project and a Worker are named within their account: by name, and by the ID the app keeps (also its name).
  if (t.provider === 'cloudflare')
    return [
      `cloudflare:${t.accountId}:${t.kind}:${t.siteId.toLowerCase()}`,
      `cloudflare:${t.accountId}:${t.kind}:${t.siteName.toLowerCase()}`
    ];
  // A Netlify site's and a Vercel project's IDs are the host's own, whatever account reached them. A Netlify site's name
  // is its address, one across Netlify; a Vercel project's is its team's alone.
  return [
    `${t.provider}:id:${t.siteId}`,
    t.provider === 'vercel' ? `vercel:name:${t.accountId}:${t.siteName.toLowerCase()}` : `${t.provider}:name:${t.siteName.toLowerCase()}`
  ];
}

const sameResource = (a: ClaimedTarget, b: ClaimedTarget) => resourceKeys(a).some((k) => resourceKeys(b).includes(k));

/** How a target is named in a sentence: its kind at its host, and its name. */
export const targetPhrase = (t: Pick<ClaimedTarget, 'provider' | 'kind' | 'siteName'>): string =>
  `the ${HOSTING_PROVIDER_LABELS[t.provider as CloudHostingProviderId] ?? t.provider} ${hostingKindNoun(t.kind)} ${t.siteName}`;

/**
 * Where an alias is served, for a sentence: Netlify's address, which its site's name makes; a Pages alias by name, since
 * the project's pages.dev address may not be its name (Cloudflare says it once the alias is published).
 */
export const aliasAddress = (t: Pick<ClaimedTarget, 'provider' | 'siteName' | 'alias'>): string =>
  t.provider === 'netlify' ? `${t.alias}--${t.siteName}.netlify.app` : `the ${t.alias} alias of ${t.siteName}`;

/**
 * Why the destination `mine` would publish where another target does, or null when nothing it resolves to meets them:
 * `others` are Production's targets and every other destination. Two targets meet when they name the same project, site
 * or Worker at the host (by its own ID, or its name in its account), unless one is Production and the other an alias
 * on it; two aliases on one target meet when their served addresses (Pages cuts them to 28 characters) meet. An alias
 * also meets the branch the host deploys the live site from, and the branch the project's Git publishing pushes to.
 */
export function destinationConflict(mine: ClaimedTarget, others: readonly ClaimedTarget[], facts: DestinationFacts = {}): string | null {
  const max = mine.provider === 'cloudflare' ? PAGES_ALIAS_MAX : DNS_LABEL_MAX;
  const forms = (branch: string) => aliasForms(branch, max);
  for (const other of others) {
    if (other.destinationId !== null && other.destinationId === mine.destinationId) continue;
    if (!sameResource(mine, other)) continue;
    // Production's own target, with this an alias on it: a branch or draft the live site never serves.
    if (other.destinationId === null && mine.alias !== null && other.alias === null) continue;
    if (mine.alias !== null && other.alias !== null) {
      if (!forms(mine.alias).some((f) => forms(other.alias!).includes(f))) continue;
      return `${mine.label} and ${other.label} both publish at ${aliasAddress(mine)}.`;
    }
    return `${mine.label} and ${other.label} both publish to ${targetPhrase(mine)}.`;
  }
  if (mine.alias !== null) {
    const own = forms(mine.alias);
    if (mine.provider === 'cloudflare' && own.some((f) => forms(PAGES_PREVIEW_BRANCH).includes(f)))
      return `${mine.label} would publish at the alias SiteOrigin Builder publishes previews at.`;
    const live = facts.productionBranch;
    if (live && forms(live).some((f) => own.includes(f)))
      return `${HOSTING_PROVIDER_LABELS[mine.provider as CloudHostingProviderId]} publishes the live site from the branch ${live}, which ${mine.label}’s alias ${mine.alias} would be published as, so it would replace ${PRODUCTION_NAME}.`;
    const git = facts.gitBranch;
    if (git && forms(git).some((f) => own.includes(f)))
      return `This project’s Git publishing pushes to the branch ${git}, which the host deploys at the same address as ${mine.label}’s alias ${mine.alias}.`;
    if (facts.allBranches)
      return `${HOSTING_PROVIDER_LABELS[mine.provider as CloudHostingProviderId]} deploys every branch of the site’s Git repository at an alias of its own, so ${mine.label}’s alias ${mine.alias} may meet one. Deploy only chosen branches at ${HOSTING_PROVIDER_LABELS[mine.provider as CloudHostingProviderId]}, or choose a site of its own for ${mine.label}.`;
    const branch = facts.branches?.find((b) => forms(b).some((f) => own.includes(f)));
    if (branch)
      return `${HOSTING_PROVIDER_LABELS[mine.provider as CloudHostingProviderId]} deploys the branch ${branch} from Git at the same address as ${mine.label}’s alias ${mine.alias}.`;
  }
  return null;
}

/** A destination as the guard compares it. */
export const destinationClaim = (d: HostingDestination): ClaimedTarget => ({
  label: d.name,
  destinationId: d.id,
  provider: d.target.provider,
  accountId: d.target.accountId,
  kind: d.target.kind,
  siteId: d.target.siteId,
  siteName: d.target.siteName,
  alias: d.target.via === 'alias' ? d.target.alias : null
});

/** Production's target as the guard compares it. */
export const productionClaim = (b: {
  provider: string;
  accountId: string;
  kind: HostingTargetKind;
  siteId: string;
  siteName: string;
}): ClaimedTarget => ({
  label: PRODUCTION_NAME,
  destinationId: null,
  provider: b.provider,
  accountId: b.accountId,
  kind: b.kind,
  siteId: b.siteId,
  siteName: b.siteName,
  alias: null
});
