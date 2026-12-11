/**
 * The main process's record of what the user allowed of an AI batch that changes where a contact form sends (#1129).
 * A refusal at commit files what the batch would change as a review; only the app, once the user allows it when asked
 * (agent/orchestrator.ts), turns that review into a grant. A grant is a token the session made up, good once, at the
 * revision the batch was refused at, for exactly the batch it was refused for and exactly the changes the user was
 * shown: each placement it reaches, and each setting's value whole (engine/form-routing keys), the site's head code
 * before and after, whole (#2048, engine/head-code-review), and the address Site search sends visitors' searches to
 * before and after (#2269, engine/search-review), and what loads without asking once the site stops asking visitors
 * for consent (#3615, engine/consent-review), and the embedded widgets it adds (#5511, engine/widgets). The batch then lands as
 * it was when the user was shown it (`candidate`), never made again with new IDs. Nothing a model writes, a reply says
 * or a page holds can make one: no value of a review, or of the batch, is a grant.
 */
import { randomBytes } from 'node:crypto';
import type { ProjectState } from '@shared/types';
import type { FormRoutingChange, FormRoutingGrant, FormRoutingReview } from '@engine/form-routing';
import type { HeadCodeChange } from '@engine/head-code-review';
import type { SearchServiceChange } from '@engine/search-review';
import type { ConsentChange } from '@engine/consent-review';
import type { WidgetChange } from '@engine/widgets';

/** What a batch changes beside forms, each with the key a grant names it by. */
export interface KeyedSiteChanges {
  headCode?: HeadCodeChange | null;
  search?: SearchServiceChange | null;
  consent?: ConsentChange | null;
  widgets?: WidgetChange | null;
}

/** What the batch made of the project when it was refused: the project it was made from, and what it left. */
export interface Candidate {
  base: ProjectState;
  state: ProjectState;
  results: Array<Record<string, unknown>>;
}

export interface Filed {
  revision: number;
  /** The AI run the batch was sent under, or null for one sent outside a run. */
  run: string | null;
  /** The batch, as session.apply fingerprints it. */
  operations: string;
  /** Its changes' keys, sorted. */
  keys: string[];
  candidate: Candidate;
}

/** Reviews and grants kept at once: a run asks about one batch at a time, so only a handful ever wait. */
const KEPT = 4;

const keysOf = (changes: readonly FormRoutingChange[], { headCode, search, consent, widgets }: KeyedSiteChanges) =>
  [
    ...new Set([
      ...changes.map((c) => c.key),
      ...(headCode ? [headCode.key] : []),
      ...(search ? [search.key] : []),
      ...(consent ? [consent.key] : []),
      ...(widgets ? [widgets.key] : [])
    ])
  ].sort();
const token = () => randomBytes(32).toString('hex');

export class FormRoutingGrants {
  private reviews = new Map<string, Filed>();
  private grants = new Map<string, Filed>();

  /** Files a refused batch's changes, at `revision` and under `run`, as a review the app may ask the user about. */
  review(
    revision: number,
    run: string | null,
    operations: string,
    changes: FormRoutingChange[],
    site: KeyedSiteChanges,
    candidate: Candidate
  ): FormRoutingReview {
    this.forget(revision);
    const id = token();
    this.reviews.set(id, { revision, run, operations, keys: keysOf(changes, site), candidate });
    trim(this.reviews);
    const { headCode, search, consent, widgets } = site;
    // A copy: what the review shows shares nothing with what the batch lands as.
    return {
      id,
      operations,
      changes: structuredClone(changes),
      ...(headCode ? { headCode: { before: headCode.before, after: headCode.after } } : {}),
      ...(search ? { search: { before: search.before, after: search.after } } : {}),
      ...(consent ? { consent: { loads: [...consent.loads] } } : {}),
      ...(widgets ? { widgets: { added: widgets.added.map((w) => ({ hosts: [...w.hosts], scripts: [...w.scripts] })) } } : {})
    };
  }

  /**
   * The grant for a review the user allowed, or null when there is none to give: a review this session never filed,
   * one already granted, or one filed at a revision the project has moved on from or under a run that is not `run`.
   * The review is used up either way.
   */
  grant(reviewId: string, revision: number, run: string | null): FormRoutingGrant | null {
    const filed = typeof reviewId === 'string' ? this.reviews.get(reviewId) : undefined;
    if (!filed) return null;
    this.reviews.delete(reviewId);
    if (filed.revision !== revision || filed.run !== run) return null;
    const t = token();
    this.grants.set(t, filed);
    trim(this.grants);
    return { token: t };
  }

  /**
   * Takes `grant` out of the ledger, so it is good for one batch at most: what it allows, or null when it is not one
   * this session gave (whatever it looks like) or was already used.
   */
  take(grant: unknown): Filed | null {
    const t = grant && typeof grant === 'object' ? (grant as { token?: unknown }).token : undefined;
    if (typeof t !== 'string' || !this.grants.has(t)) return null;
    const filed = this.grants.get(t)!;
    this.grants.delete(t);
    return filed;
  }

  /** Lets go of everything filed at a revision other than `revision`: none of it can be granted or used again. */
  forget(revision: number): void {
    for (const map of [this.reviews, this.grants]) for (const [k, f] of map) if (f.revision !== revision) map.delete(k);
  }
}

/**
 * What an allowed batch lands as: the project it made when it was refused, while the grant is for this batch, at this
 * revision, under this run, and the project is still the one it was made from. Null otherwise: the batch is made again
 * and checked as any other.
 */
export function reviewed(
  filed: Filed | null,
  base: ProjectState,
  revision: number,
  run: string | null,
  operations: string
): Candidate | null {
  return filed && filed.revision === revision && filed.run === run && filed.operations === operations && filed.candidate.base === base
    ? filed.candidate
    : null;
}

/**
 * Whether a grant taken from the ledger allows a batch: the same batch, at the same revision, under the same run,
 * making exactly the changes it was given for. A batch that changes no form's routing, not the head code, not where
 * Site search sends, keeps the site asking for consent (or releases nothing by not asking), and adds no embedded widget
 * needs none.
 */
export function admits(
  filed: Filed | null,
  revision: number,
  run: string | null,
  operations: string,
  changes: readonly FormRoutingChange[],
  site: KeyedSiteChanges = {}
): boolean {
  if (!changes.length && !site.headCode && !site.search && !site.consent && !site.widgets) return true;
  if (!filed || filed.revision !== revision || filed.run !== run || filed.operations !== operations) return false;
  const keys = keysOf(changes, site);
  return keys.length === filed.keys.length && keys.every((k, i) => k === filed.keys[i]);
}

function trim(map: Map<string, Filed>): void {
  while (map.size > KEPT) map.delete(map.keys().next().value!);
}
