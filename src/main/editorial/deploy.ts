/**
 * Deploying a contributor's approval unattended (#4341): only when the owner turned it on for the grant and the bound
 * host, and only a website that differs from what the host serves by the approval alone. The project's own "Publish
 * the site with each post" never sends one.
 *
 * Before the approval lands, the project must be exactly what was last published to the bound target: what its
 * documents make of the website (websitePrint) and its hand-written files (ProjectSession.authoredDigest) both as that
 * publish recorded them, the publish confirmed, its check at the host passed, and no later one the binding knows of.
 * That publish's deployment is the baseline. Once the approval lands, what the website is (its print, and the
 * hand-written files as they were) is the only website that may go: the host must still serve the baseline as it is
 * sent (HostingPublishing.publishEditorial), and the website must be built from a capture that is exactly it, checked
 * on the very capture the build used. Anything else is "Accepted for next site publish".
 */
import type { WebsitePrint } from '../later-edits';
import type { PublishRecord } from '../publish-status';

/** What an unattended deploy is held to (HostingPublishing.publishEditorial). */
export interface EditorialDeployGuard {
  /** The deployment the target must be serving: the one last published there from this project. */
  baseline: string;
  /** What the website must be built from: the project's print once the approval landed. */
  print: WebsitePrint;
  /** The hand-written files, as they were when the baseline was published. */
  authored: string;
}

/** Whether two prints are of the very same website: the same parts, each with the same content. */
export function samePrint(a: WebsitePrint, b: WebsitePrint): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && a[k].h === b[k].h);
}

export interface BaselineInput {
  /** The record of the last publish to the bound target's slot (publishSlot('host', mode)). */
  record: PublishRecord | undefined;
  /** The binding the owner allowed unattended deploys to, and the one bound now. */
  bindingId: string;
  bound: { bindingId: string; last: { delivery: string } | null; checkFailed?: string } | null;
  /** The project's folder, canonical. */
  dir: string;
  /** The project before the approval: its print and its hand-written files' digest. */
  print: WebsitePrint;
  authored: string | null;
}

/** The deployment an unattended deploy may replace, or why there is none and the approval waits for the next publish. */
export function deployBaseline(i: BaselineInput): { baseline: string; authored: string } | { reason: string } {
  const r = i.record;
  if (!i.bound || i.bound.bindingId !== i.bindingId) return { reason: 'The site this grant may publish to is no longer the project’s.' };
  if (!r || r.bindingId !== i.bindingId || r.dir !== i.dir) return { reason: 'The site has not been published from this project yet.' };
  if (r.unconfirmed) return { reason: 'The last publish was not seen to finish.' };
  if (i.bound.checkFailed) return { reason: 'The site’s check after its last publish did not pass.' };
  if (i.bound.last && i.bound.last.delivery !== r.delivery)
    return { reason: 'The site was published since in a way this project has no record of.' };
  if (i.authored === null || r.authored === null) return { reason: 'The project’s own files could not be read.' };
  if (r.authored !== i.authored || !samePrint(r.print, i.print)) return { reason: 'Other changes are waiting to be published.' };
  return { baseline: r.delivery, authored: r.authored };
}
