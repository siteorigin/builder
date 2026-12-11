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
  if (typeof name !== 'string' || !name.trim()) return 'Name the branch to push to.';
  if (name.length > MAX_PUBLISH_BRANCH) return `A branch name is at most ${MAX_PUBLISH_BRANCH} characters.`;
  // What was typed is never said back: it may be a token pasted into the wrong field.
  if (name.startsWith('refs/')) return 'Give the branch’s short name, such as “main”, without “refs/heads/”.';
  // Any space (a no-break space too, which a host's list of branches can lose), and any control, format or unpaired
  // surrogate character, which can reach a host as another name than the one checked here.
  if (/[\s~^:?*[\\]/u.test(name) || /\p{C}/u.test(name)) return 'A branch name has no spaces and none of ~ ^ : ? * [ or \\.';
  if (
    name === 'HEAD' ||
    name === '@' ||
    name.startsWith('-') ||
    name.endsWith('.') ||
    name.includes('..') ||
    name.includes('@{') ||
    name.split('/').some((c) => !c || c.startsWith('.') || c.endsWith('.lock'))
  )
    return 'That is not a name Git takes for a branch.';
  return null;
}

/**
 * The branches a repository's own work usually lives on, which other people and hosts build from (#4623): a push to one
 * that already holds commits is asked about first, and the main process refuses it until the author has said yes.
 * Matched exactly, as Git names them.
 */
export const SHARED_BRANCHES: readonly string[] = ['main', 'master'];

/** Whether `name` is one of the SHARED_BRANCHES. */
export const isSharedBranch = (name: string): boolean => SHARED_BRANCHES.includes(name);

/** Whether `name` is a branch a publication can be pushed to (publishBranchProblem). */
export const publishBranchOk = (name: unknown): name is string => publishBranchProblem(name) === null;

/** The full name of branch `name` at the host. */
export const publishBranchRef = (name: string): `refs/heads/${string}` => `refs/heads/${name}`;

/** Whether `ref` is the full name of a branch a publication can be pushed to. */
export const publishRefOk = (ref: unknown): ref is `refs/heads/${string}` =>
  typeof ref === 'string' && ref.startsWith('refs/heads/') && publishBranchOk(ref.slice('refs/heads/'.length));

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
  /** Whom it signs in as, once the credential kept for it is read: never the token. */
  username?: string | null;
  /** The publication the host last said its branch holds, and when. */
  acknowledged: { commit: string; at: string } | null;
  /** Whether the publication publishes its scheduled entries itself once their time comes (#5510, gitRemoteSetScheduled). */
  scheduledRebuild: boolean;
}

/** Turn publishing scheduled entries from the repository (#5510) on or off for connection `bindingId`. */
export interface GitRemoteScheduledRequest {
  bindingId: string;
  on: boolean;
}

/** The open project's connection to a Git repository (null: none), or why it could not be read or changed. */
export type GitRemoteResult = { ok: true; remote: GitRemote | null } | GitRemoteFailure;

export interface GitRemoteConnectRequest {
  /** The repository's HTTPS address. */
  url: string;
  username: string;
  /**
   * An access token: kept in the user's own credential file once connected, and never sent back. Empty, to connect
   * another branch of the repository connected now with the credential kept for it, so it is never asked for again.
   */
  token: string;
  /**
   * The branch there to publish to, by its short name (publishBranchProblem). Left out, it is chosen on connecting
   * (#2662): the branch the host names as its default for an empty repository (`main` when it names none), and
   * `siteorigin-publish` for one with history.
   */
  branch?: string;
  /**
   * The connection whose sign-in is replaced (a token that expired, say): its address, branch and what it published stay
   * as they are, and only the credential kept for it changes, once the host takes the new one. `url` and `branch` are
   * then the connection's own.
   */
  keep?: string;
}

/** The branch an empty repository's publication goes to when its host names no default (#2662). */
export const EMPTY_REPOSITORY_BRANCH = 'main';

// ---------------------------------------------------------------------------
// Who a publication is by (#2662): the person publishing, asked once, kept for every project
// ---------------------------------------------------------------------------

/** The author a publication's commit names: the person publishing, as their Git host knows them. Its committer stays the app's marker. */
export interface GitPublicationAuthor {
  name: string;
  email: string;
}

/** The longest name and email address taken. */
export const MAX_AUTHOR_NAME = 256;
export const MAX_AUTHOR_EMAIL = 254;

/** Characters no Git identity can carry: what ends a commit's header line, and the brackets around its address. */
// eslint-disable-next-line no-control-regex
const IDENTITY_BREAKERS = /[\u0000-\u001f\u007f<>\u2028\u2029]/;

/** Why `name` cannot be a publication's author's name, in the app's words, or null. What was typed is never said back. */
export function authorNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Give the name to push as.';
  if (name.length > MAX_AUTHOR_NAME) return `A name is at most ${MAX_AUTHOR_NAME} characters.`;
  if (IDENTITY_BREAKERS.test(name)) return 'A name has no line breaks and none of < or >.';
  return null;
}

/** Why `email` cannot be a publication's author's address, in the app's words, or null: one address, as name@host. */
export function authorEmailProblem(email: unknown): string | null {
  if (typeof email !== 'string' || !email.trim()) return 'Give the email address to push as.';
  if (email.length > MAX_AUTHOR_EMAIL) return `An email address is at most ${MAX_AUTHOR_EMAIL} characters.`;
  // One address: no list separators, quotes or brackets, and a host that neither starts nor ends with a dot.
  if (IDENTITY_BREAKERS.test(email) || !/^[^\s@,;"()[\]\\]+@(?!\.)[^\s@,;"()[\]\\]+(?<!\.)$/u.test(email.trim()))
    return 'Give one email address, such as name@example.com.';
  return null;
}

/** `author` as a publication may name it (trimmed), or null when either part is not one (authorNameProblem, authorEmailProblem). */
export function checkedAuthor(author: unknown): GitPublicationAuthor | null {
  const a = author as GitPublicationAuthor;
  if (!a || typeof a !== 'object' || authorNameProblem(a.name) || authorEmailProblem(a.email)) return null;
  return { name: a.name.trim(), email: a.email.trim() };
}

/**
 * Who the open project's publications are by: the author saved (null: not asked yet), and what to suggest in their
 * place, from the user's own Git settings (`user.name` and `user.email`), each left out when there is none.
 */
export type GitPublicationAuthorResult =
  { ok: true; saved: GitPublicationAuthor | null; suggested: Partial<GitPublicationAuthor> } | GitRemoteFailure;

/** The author saved, or why it was not. */
export type GitSetPublicationAuthorResult = { ok: true; author: GitPublicationAuthor } | GitRemoteFailure;

/**
 * What the host's branch holds, against this project's publications: `absent` (no such branch yet: publishing makes it),
 * `current` (the publication last prepared), `behind` (an earlier publication: publishing moves it forward), `ahead`
 * (#3896: publications made elsewhere after the last one here, which a pull brings here and publishing builds on), or
 * `diverged` (history of its own, which publishing leaves as it is unless the author chooses to publish over it).
 */
export type GitRemoteRelation = 'absent' | 'current' | 'behind' | 'ahead' | 'diverged';

/** `tip`: the host's commit; `local`: the publication's here (null: none yet), which a pull moves from. */
export type GitRemoteCheckResult = { ok: true; relation: GitRemoteRelation; tip: string | null; local: string | null } | GitRemoteFailure;

export interface GitRemotePublishRequest {
  /** The snapshot's designPuts as it was asked for (#5406): another design landed since stops it. */
  designSeen?: number;
  /** The connection the author was shown (GitRemote.bindingId): one changed since publishes nothing. */
  bindingId: string;
  /** The opening of the project the author asked in (ProjectSnapshot.workspaceKey): one closed since publishes nothing. */
  opening: string;
  /**
   * The host the author is about to import the repository into (#3820): a site with a server gets that host's build
   * tools in its package files first, so the host's build of what is pushed has them. Left out, nothing is added.
   */
  host?: 'vercel' | 'netlify' | 'cloudflare';
  /**
   * The host's commit the author chose to publish over (#3896), as a check or a refused publish showed it (`diverged`):
   * the publication then builds on the host's own history, which stays in the branch's history, and replaces its files.
   * Only while the host's branch is still there; any other commit is a `conflict` to check again.
   */
  over?: string;
  /**
   * The author said yes to pushing to a shared branch (isSharedBranch) that holds commits (#4623), just now or once for
   * this project and branch. Left out, a push to one that holds any is refused (`confirm-shared`) before anything is
   * prepared, pulled or sent, so a branch that gained history after it was checked is still asked about.
   */
  sharedBranchConfirmed?: true;
}

/**
 * Bring the publications the host's branch holds after the last one here into the project (#3896, `ahead`): from the
 * publication `local` the author was shown to the host's `tip`, both as the check said. Sends nothing to the host, and
 * changes nothing of the website: the next publish builds on what was brought in.
 */
export interface GitRemotePullRequest {
  bindingId: string;
  opening: string;
  local: string;
  tip: string;
}

/** What a pull did: the publication here is now the host's commit `commit`. */
export type GitRemotePullResult = { ok: true; commit: string } | GitRemoteFailure;

/**
 * What publishing did: the publication prepared from the website as it is and pushed to the branch. `uploaded` is false
 * when the host already held it; `reconciled` when the reply was lost and the host's branch showed it had landed.
 * `warnings`: what the project could not keep of it, such as its version in Saved versions (#2649).
 */
export type GitRemotePublishResult =
  { ok: true; commit: string; uploaded: boolean; reconciled: boolean; warnings?: string[] } | GitRemoteFailure;
