/**
 * Deploying a contributor's approval unattended (#4341): only when the owner turned it on for the grant and the bound
 * host, and only a website that differs from what the host serves by the approval alone. The project's own "Publish
 * the site with each post" never sends one.
 *
 * The baseline is the last publish to the bound target as this app recorded it once the host confirmed it, kept beside
 * the owner's keys (keys.ts, PublishedAttest), never the project folder's own record, which anything that can write the
 * folder could rewrite. Before the approval lands, the project must be exactly what that publish sent: what its
 * documents make of the website (the digest of its websitePrint) and its hand-written files (authoredDigest), the same
 * target behind the binding, no later publish the binding knows of, its check at the host passed. That publish's
 * deployment is the baseline. Once the approval lands (as the very next save, nothing else saved between), what the
 * website is then is the only website that may go: the host must still serve the baseline as it is sent
 * (HostingPublishing.publishEditorial), the website must be built from a capture that is exactly it, checked on the very
 * capture the build used, and the owner's trust must still hold at each step. Anything else is "Accepted for next site
 * publish".
 */
import { canonicalJson, digest64 } from '@shared/editorial/bytes';
import type { PublishedAttest } from './keys';
import type { WebsitePrint } from '../later-edits';
import type { PublishRecord } from '../publish-status';

/** The target a publish went to: provider, account, kind and site, and the way it was published. */
export type DeployTarget = PublishedAttest['target'];

/** Whether two targets are the same place, published the same way. */
export const sameDeployTarget = (a: DeployTarget, b: DeployTarget): boolean =>
  a.provider === b.provider && a.accountId === b.accountId && a.kind === b.kind && a.siteId === b.siteId && a.mode === b.mode;

/** What an unattended deploy is held to (HostingPublishing.publishEditorial). */
export interface EditorialDeployGuard {
  /** The deployment the target must be serving: the one last published there from this project. */
  baseline: string;
  /** Where it last went: the binding must still name exactly this target. */
  target: DeployTarget;
  /** What the website must be built from: the project's print once the approval landed. */
  print: WebsitePrint;
  /** The hand-written files, as they were when the baseline was published. */
  authored: string;
  /** Whether the owner's trust in the approval still holds: asked before the upload and again before it goes live. */
  still(): boolean;
}

/** Whether two prints are of the very same website: the same parts, each with the same content. */
export function samePrint(a: WebsitePrint, b: WebsitePrint): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && a[k].h === b[k].h);
}

/** A print's digest, as PublishedAttest keeps it: the same for the same website, part for part. */
export const printDigest = (print: WebsitePrint): Promise<string> => digest64(new TextEncoder().encode(canonicalJson(print)));

/** The deployment an unattended deploy may replace, and what it was made from. */
export interface DeployBaseline {
  baseline: string;
  authored: string;
  /** The digest of the print it was made from (printDigest). */
  print: string;
  target: DeployTarget;
}

/**
 * A baseline as it was judged (#4341): the revision it was judged at, and which scheduled entries were on the website
 * then (#5504, scheduleClock), so an entry whose time comes meanwhile never goes out with an approval unattended.
 */
export type JudgedBaseline = DeployBaseline & { revision: number; clock: string };

export interface BaselineInput {
  /** This app's record of the last publish to the bound target, the way the project publishes now (keys.ts). */
  attested: PublishedAttest | undefined;
  /** The project's own record of it: only whether it is still waiting to be heard from (`unconfirmed`) is taken. */
  record: PublishRecord | undefined;
  /** The binding the owner allowed unattended deploys to. */
  bindingId: string;
  /** The binding now: its target, its receipt's deployment, and whether its check at the host did not pass. */
  bound: { bindingId: string; target: DeployTarget; last: { delivery: string } | null; checkFailed?: string } | null;
  /** The project before the approval: its print's digest and its hand-written files' digest. */
  print: string;
  authored: string | null;
}

/** The deployment an unattended deploy may replace, or why there is none and the approval waits for the next publish. */
export function deployBaseline(i: BaselineInput): DeployBaseline | { reason: string } {
  const a = i.attested;
  if (!i.bound || i.bound.bindingId !== i.bindingId) return { reason: 'The site this grant may publish to is no longer the project’s.' };
  if (!a || a.bindingId !== i.bindingId) return { reason: 'The site has not been published from this project yet.' };
  if (!sameDeployTarget(a.target, i.bound.target)) return { reason: 'The site this grant may publish to is not the one last published.' };
  if (i.record?.unconfirmed) return { reason: 'The last publish was not seen to finish.' };
  if (!i.bound.last || i.bound.last.delivery !== a.delivery)
    return { reason: 'The site was published since in a way this project has no record of.' };
  if (i.bound.checkFailed) return { reason: 'The site’s check after its last publish did not pass.' };
  if (i.authored === null) return { reason: 'The project’s own files could not be read.' };
  if (a.authored !== i.authored || a.print !== i.print) return { reason: 'Other changes are waiting to be published.' };
  return { baseline: a.delivery, authored: a.authored, print: a.print, target: a.target };
}
