/**
 * The branch a publication is pushed to at a host (#2289): `siteorigin-publish` unless the author names another
 * (`main`, `pages`, `gh-pages`, `release/docs`), given as a short name and pushed as `refs/heads/<name>`. Any branch
 * is only ever moved forward, from nothing or from a commit of this project's own publications: one that holds any
 * other history is left as it is (git/remote.ts), so choosing `main` never overwrites what is there.
 */

/** The branch a publication goes to when none is named. */
export const DEFAULT_PUBLISH_BRANCH = 'siteorigin-publish';
/** The longest branch name taken. */
export const MAX_PUBLISH_BRANCH = 200;

/**
 * Why `name` is not a branch a publication can be pushed to, in the app's words, or null when it is one: Git's own rules
 * for a branch's name (git check-ref-format --branch), less the few spellings it allows that would name something else
 * here (`HEAD`, a full `refs/…` name, a name starting with a dash).
 */
export function publishBranchProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Name the branch to publish to.';
  if (name.length > MAX_PUBLISH_BRANCH) return `A branch name is at most ${MAX_PUBLISH_BRANCH} characters.`;
  // What was typed is never said back: it may be a token pasted into the wrong field.
  if (name.startsWith('refs/')) return 'Give the branch’s short name, such as “main”, without “refs/heads/”.';
  // Any space (a no-break space too, which a host's list of branches can lose), and any control, format or unpaired
  // surrogate character, which can reach a host as another name than the one checked here.
  if (/[\s~^:?*[\\]/u.test(name) || /\p{C}/u.test(name)) return 'A branch name has no spaces and none of ~ ^ : ? * [ or \\.';
  if (name === 'HEAD' || name === '@' || name.startsWith('-') || name.endsWith('.') || name.includes('..') || name.includes('@{') || name.split('/').some((c) => !c || c.startsWith('.') || c.endsWith('.lock')))
    return 'That is not a name Git takes for a branch.';
  return null;
}

/** Whether `name` is a branch a publication can be pushed to (publishBranchProblem). */
export const publishBranchOk = (name: unknown): name is string => publishBranchProblem(name) === null;

/** The full name of branch `name` at the host. */
export const publishBranchRef = (name: string): `refs/heads/${string}` => `refs/heads/${name}`;

/** Whether `ref` is the full name of a branch a publication can be pushed to. */
export const publishRefOk = (ref: unknown): ref is `refs/heads/${string}` => typeof ref === 'string' && ref.startsWith('refs/heads/') && publishBranchOk(ref.slice('refs/heads/'.length));

// ---------------------------------------------------------------------------
// What the editor is told of publishing to a Git repository (BuilderApi.project.gitRemote*), never a credential
// ---------------------------------------------------------------------------

/** Why something to do with the Git repository stopped, in the app's words; for a divergence or conflict, the commit there. */
export interface GitRemoteFailure {
  ok: false;
  code: string;
  message: string;
  actual?: string | null;
}

/** The repository the open project publishes to, and what is known of it. */
export interface GitRemote {
  /** Opaque: names this connection, so an action asked for one never reaches another made since. */
  bindingId: string;
  url: string;
  branch: string;
  /** The publication the host last said its branch holds, and when. */
  acknowledged: { commit: string; at: string } | null;
}

/** The open project's connection to a Git repository (null: none), or why it could not be read or changed. */
export type GitRemoteResult = { ok: true; remote: GitRemote | null } | GitRemoteFailure;

export interface GitRemoteConnectRequest {
  /** The repository's HTTPS address. */
  url: string;
  username: string;
  /** An access token: kept in the user's own credential file once connected, and never sent back. */
  token: string;
  /** The branch there to publish to, by its short name (publishBranchProblem). */
  branch: string;
}

/**
 * What the host's branch holds, against this project's publications: `absent` (no such branch yet: publishing makes it),
 * `current` (the publication last prepared), `behind` (an earlier publication: publishing moves it forward), or
 * `diverged` (history of its own, which publishing never overwrites).
 */
export type GitRemoteRelation = 'absent' | 'current' | 'behind' | 'diverged';

export type GitRemoteCheckResult = { ok: true; relation: GitRemoteRelation; tip: string | null } | GitRemoteFailure;

export interface GitRemotePublishRequest {
  /** The connection the author was shown (GitRemote.bindingId): one changed since publishes nothing. */
  bindingId: string;
  /** The opening of the project the author asked in (ProjectSnapshot.workspaceKey): one closed since publishes nothing. */
  opening: string;
}

/**
 * What publishing did: the publication prepared from the website as it is and pushed to the branch. `uploaded` is false
 * when the host already held it; `reconciled` when the reply was lost and the host's branch showed it had landed.
 * `warnings`: what the project could not keep of it, such as its version in Saved versions (#2649).
 */
export type GitRemotePublishResult = { ok: true; commit: string; uploaded: boolean; reconciled: boolean; warnings?: string[] } | GitRemoteFailure;
