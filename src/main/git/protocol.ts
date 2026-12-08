/**
 * The project's versions repository (#1152): a bare Git repository at `.siteorigin/versions.git/`, written by the bundled
 * pure-JavaScript Git in a worker of its own (worker.ts), and what the main process and that worker say to each other.
 *
 * Nothing here names the Git that does the work: a repository is objects addressed by their SHA-1 and branches that
 * point at commits, in Git's own format, so a native Git (the computer's, or one downloaded later) could take the
 * worker's place and read and write the same repository without converting it. The user's own `.git/` is never part of it.
 */

/** A Git object's name: the SHA-1 of its content, as 40 lowercase hex digits. */
export type Oid = string;
export const OID_RE = /^[0-9a-f]{40}$/;

/** The repository, relative to the project's folder. */
export const VERSIONS_GITDIR = '.siteorigin/versions.git';
/** The branch a new repository's HEAD names; it exists once a commit is published to it. */
export const VERSIONS_BRANCH = 'refs/heads/siteorigin-versions';
/**
 * The branches the app writes: `refs/heads/siteorigin-` and a lowercase name (`siteorigin-versions`, and the publishing
 * history's `siteorigin-publish` later). No other ref is ever read or moved.
 */
export const BRANCH_RE = /^refs\/heads\/siteorigin-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * The publication's history (#1154): a branch of its own, never one with a saved version in it, and the one branch a
 * push sends from (#1157), to the branch the project is connected to at its host (#2289; this name by default).
 */
export const PUBLISH_BRANCH = 'refs/heads/siteorigin-publish';
/**
 * Who commits every publication (publicationIdentity), and no saved version: a push checks it. A publication's author is
 * the person publishing (#2662), or the app for one made before.
 */
export const PUBLISH_EMAIL = 'publish@siteorigin.invalid';

/** Who commits every saved version (versions-git.ts), and no publication. */
export const SAVED_EMAIL = 'versions@siteorigin.invalid';

/**
 * The trailer of a publication made over a host's own history at the author's word (#3896): it names the one commit
 * of the host's it follows, which the author was shown and chose to build on. Only that commit's history may be other
 * than publications in a publication's history; whatever a push sends must still be publications all the same.
 */
/**
 * The file in the versions repository's folder that lists, one a line, each host commit the author chose to publish
 * over (#3896): that history is another's, however its commits are made, and never taken for this project's own.
 */
export const ADOPTED_FILE = 'siteorigin-adopted';
export const BUILDS_ON = 'Builds-on';

/** The commit the publication's message `message` names as the host's history it builds on (BUILDS_ON), or null. */
export function buildsOn(message: string): Oid | null {
  const m = /(?:^|\n)Builds-on: ([0-9a-f]{40})\s*$/.exec(message);
  return m ? m[1] : null;
}

/**
 * Who made a commit and when: `timestamp` in seconds since 1970, `timezoneOffset` in minutes as JavaScript's
 * `Date.getTimezoneOffset` gives it (west of UTC is positive). Always given explicitly, so the repository never takes a
 * name, address or clock from the computer it is written on.
 */
export interface Identity {
  name: string;
  email: string;
  timestamp: number;
  timezoneOffset: number;
}

/**
/**
 * One file of a tree, by its path in the tree (`siteorigin/site.json`): its bytes, a project-relative file the worker
 * reads itself, so a large picture never passes through the main process, or a blob already in the repository (written
 * by writeBlob), so a tree of files from outside the project (a publication's staged copy, #1154) is written a file per
 * request rather than all in one. With `sha256`, a project file must still hold the bytes the caller hashed: the worker
 * checks the very bytes it stores, and fails the write as `changed` when they are others, so a file replaced after the
 * caller looked at it is never saved under the caller's hash.
 */
export type FileInput = (
  { path: string; bytes: Uint8Array } | { path: string; source: string; sha256?: string } | { path: string; oid: Oid }
) & {
  /** Git's mode for it: `100755` for a file that can be run; `100644`, the default, for any other. */
  mode?: '100644' | '100755';
};
/**
 * A blob's content, as for FileInput. With `oid`, the bytes must be those the caller named: the worker checks the very
 * bytes it would store, and fails the write as `changed` before storing anything when they are others (#4288), so a
 * file replaced after the caller searched it is never stored.
 */
export type BlobInput = { bytes: Uint8Array; oid?: Oid } | { source: string };

export interface TreeEntry {
  /** `100644` for a file, `100755` for one that can be run, `040000` for a folder. */
  mode: string;
  /** Its name in the tree. */
  path: string;
  oid: Oid;
  type: 'blob' | 'tree' | 'commit';
}

export interface CommitInput {
  tree: Oid;
  /** None for a first commit, and for the root of a history of its own. */
  parents: Oid[];
  author: Identity;
  committer: Identity;
  /**
   * Stored as Git stores a message: carriage returns dropped, blank lines at its start and end trimmed, and ending in
   * one line break, so `Saved` reads back as `Saved\n`.
   */
  message: string;
}

export interface CommitInfo extends CommitInput {
  oid: Oid;
}

/**
 * How much one request may hold, so a folder of large media cannot exhaust the worker's memory or the disk with
 * a write that would then be refused. The bundled Git holds a whole object in memory, twice over while it is
 * compressed, so a blob is held well under what a worker can allocate; the image library stores files of 25 MiB at most.
 */
export interface GitLimits {
  /** One file. */
  maxBlobBytes: number;
  /** Every file of one tree written together. */
  maxTotalBytes: number;
  /** The bytes a request carries itself (documents), as opposed to files the worker reads. */
  maxInlineBytes: number;
  /** Files in one tree written together. */
  maxEntries: number;
  /** A path in a tree, in UTF-8 bytes. */
  maxPathBytes: number;
  /** Folders deep. */
  maxDepth: number;
  /** A commit's message, in UTF-8 bytes. */
  maxMessageBytes: number;
  /** Commits one listing returns. */
  maxLogDepth: number;
}

export const GIT_LIMITS: GitLimits = {
  maxBlobBytes: 64 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxInlineBytes: 64 * 1024 * 1024,
  maxEntries: 20_000,
  maxPathBytes: 1024,
  maxDepth: 32,
  maxMessageBytes: 64 * 1024,
  maxLogDepth: 1000
};

/**
 * Why a repository operation failed.
 * - `not-found`: no repository, object or branch there.
 * - `invalid`: the request itself is wrong (a path, a name, an identity).
 * - `too-large`: over a limit (GitLimits); nothing was written.
 * - `changed`: a file being read changed meanwhile; nothing was published.
 * - `conflict`: the branch was not where the caller expected (`actual` says where it is); it was not moved.
 * - `locked`: another writer holds the branch; it was not moved.
 * - `corrupt`: the repository is damaged or is not one the app made.
 * - `cancelled`, `timeout`: stopped before it finished; a branch was not moved.
 * - `outcome-unknown`: the worker stopped while it was moving a branch, which may or may not have moved: read it again.
 * - `crashed`, `stopped`, `busy`, `failed`: the worker went down, the app is quitting, too much is waiting, or anything else.
 *
 * And of a push to a host (#1157), none of which moved its branch, except `outcome-unknown`, which may have:
 * - `auth-rejected`: the host asked to be signed in to and refused the credential (or there was none to give).
 * - `redirect-refused`: the host answered with a redirect, which is never followed; nothing was sent there.
 * - `diverged`: the host's branch holds a commit the publication does not follow (`actual` says which).
 * - `rejected`: the host refused the update for a reason of its own (a hook, a protected branch).
 * - `unreachable`: the host could not be reached, or answered as no Git host does, before anything was sent.
 */
export type GitErrorCode =
  | 'not-found'
  | 'invalid'
  | 'too-large'
  | 'changed'
  | 'conflict'
  | 'locked'
  | 'corrupt'
  | 'cancelled'
  | 'timeout'
  | 'outcome-unknown'
  | 'crashed'
  | 'stopped'
  | 'busy'
  | 'failed'
  | 'auth-rejected'
  | 'redirect-refused'
  | 'diverged'
  | 'rejected'
  | 'unreachable';

export class GitError extends Error {
  constructor(
    public readonly code: GitErrorCode,
    message: string,
    /** For a conflict or a divergence: the commit the branch is at, or null when it does not exist. */
    public readonly actual?: Oid | null
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * The repository of one project, as the rest of the app uses it. Every write is content-addressed and moves no branch:
 * only `advanceRef` publishes, and only from the commit the caller last saw.
 */
export interface GitRepository {
  /** Make the repository if it is not there yet; an existing one is checked, never replaced. */
  init(opts?: CallOptions): Promise<void>;
  /** Whether the repository exists. Creates nothing. */
  exists(opts?: CallOptions): Promise<boolean>;
  writeBlob(input: BlobInput, opts?: CallOptions): Promise<Oid>;
  /** Every file as one tree, its folders made from their paths; the root tree's name. */
  writeFiles(files: readonly FileInput[], opts?: CallOptions): Promise<Oid>;
  writeCommit(commit: CommitInput, opts?: CallOptions): Promise<Oid>;
  /** A blob's bytes, or with `filepath` the bytes of that file in the tree of commit or tree `oid`. */
  readBlob(oid: Oid, filepath?: string, opts?: CallOptions): Promise<Uint8Array>;
  readTree(oid: Oid, opts?: CallOptions): Promise<TreeEntry[]>;
  readCommit(oid: Oid, opts?: CallOptions): Promise<CommitInfo>;
  /** The branch's commits, newest first, at most `limit`; none when the branch does not exist. */
  listCommits(ref: string, limit: number, opts?: CallOptions): Promise<CommitInfo[]>;
  /** The commit a branch points at, or null when it does not exist. */
  resolveRef(ref: string, opts?: CallOptions): Promise<Oid | null>;
  /**
   * Point `ref` at commit `next`, only if it points at `expected` now (null: only if it does not exist yet). Rejects
   * with `conflict` (and the commit it is at) when it does not, and never retries by itself.
   */
  advanceRef(ref: string, next: Oid, expected: Oid | null, opts?: CallOptions): Promise<void>;
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** One request to the worker: an operation on the repository of the project at `root`. */
export type GitOp =
  | { op: 'version' }
  | { op: 'init'; root: string }
  | { op: 'exists'; root: string }
  | { op: 'writeBlob'; root: string; input: BlobInput }
  | { op: 'writeFiles'; root: string; files: FileInput[] }
  | { op: 'writeCommit'; root: string; commit: CommitInput }
  | { op: 'readBlob'; root: string; oid: Oid; filepath?: string }
  | { op: 'readTree'; root: string; oid: Oid }
  | { op: 'readCommit'; root: string; oid: Oid }
  | { op: 'listCommits'; root: string; ref: string; limit: number }
  | { op: 'resolveRef'; root: string; ref: string }
  | { op: 'advanceRef'; root: string; ref: string; next: Oid; expected: Oid | null }
  | { op: 'push'; root: string; target: RemoteTarget; commit: Oid; secrets: string[]; over?: Oid }
  | { op: 'remoteTip'; target: RemoteTarget }
  | { op: 'compareRemote'; root: string; target: RemoteTarget }
  | { op: 'pullRemote'; root: string; target: RemoteTarget; local: Oid; tip: Oid }
  | { op: 'adoptRemote'; root: string; target: RemoteTarget; tip: Oid }
  | { op: 'remoteHead'; target: RemoteRepository };

export type GitRequest = ({ id: number } & GitOp) | { id: number; op: 'cancel'; target: number };
export type GitReply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; code: GitErrorCode; message: string; actual?: Oid | null };

/** The bytes a request carries itself, counted against the limits before it is sent. */
export function inlineBytes(op: GitOp): number {
  if (op.op === 'writeBlob') return 'bytes' in op.input ? op.input.bytes.byteLength : 0;
  if (op.op === 'writeFiles') return op.files.reduce((n, f) => n + ('bytes' in f ? f.bytes.byteLength : 0), 0);
  return 0;
}

// ---------------------------------------------------------------------------
// Pushing a publication to a host (#1157)
// ---------------------------------------------------------------------------

/** What a host is signed in to with: a username and an access token, sent only as Basic authentication. */
export interface RemoteAuth {
  username: string;
  password: string;
}

/**
 * Where a push goes: an approved repository address (approveEndpoint), the one branch there a publication is pushed to
 * (`refs/heads/<name>`, publishRefOk), and the credential to answer the host with, if it asks. The worker gives the
 * credential only to that address, only once the host has asked for one, and never puts it in a URL, a file or a message.
 */
export interface RemoteTarget {
  url: string;
  ref: `refs/heads/${string}`;
  auth: RemoteAuth | null;
}

/** A repository at a host, as a look at its branches needs it: RemoteTarget without a branch. */
export type RemoteRepository = Omit<RemoteTarget, 'ref'>;

/**
 * What a repository at a host holds, as connecting needs it to choose a branch (#2662): `empty` when it has no branch
 * or tag at all, and `head`, for an empty one, the branch its HEAD names (`main`, say, by its short name), or null when
 * the host does not say.
 */
export interface RemoteHead {
  empty: boolean;
  head: string | null;
}

/**
 * Where the host's branch stands against the publication's history here (#2289), as a push would find it: `absent`
 * (the host has no such branch: a push makes it), `current` (it is at the publication last prepared), `behind` (it is
 * at an earlier publication of this project: a push moves it forward), `ahead` (#3896: it holds publications made
 * elsewhere after the last one here, one after another, which a pull brings here), or `diverged` (it holds history of
 * its own, which a push never overwrites unless the author chooses to build on it). `tip` is the host's commit, `local`
 * the publication branch's here (null: none yet).
 */
export interface RemoteComparison {
  relation: 'absent' | 'current' | 'behind' | 'ahead' | 'diverged';
  tip: Oid | null;
  local: Oid | null;
}

/** A commit of the host's brought into the versions repository (#3896): the commit, and its tree. */
export interface HostCommit {
  commit: Oid;
  tree: Oid;
}

/** What a push did: the commit the host's branch was at before (null: it had none), and whether anything was sent. */
export interface PushReply {
  previous: Oid | null;
  /** False when the host already held the commit there, so nothing was sent. */
  uploaded: boolean;
}

/** The longest repository address taken. */
const MAX_URL_LENGTH = 2048;

/**
 * The repository address `url` as a push may use it, or throws `invalid`: HTTPS only; no username or password in it,
 * since a credential is never part of an address; no query or fragment, which Git's smart HTTP has no use for; a host
 * named; and the address as written, without a trailing slash, so `/site.git` and `/site.git/` are one repository.
 */
export function approveEndpoint(url: unknown): string {
  if (typeof url !== 'string' || !url || url.length > MAX_URL_LENGTH)
    throw new GitError('invalid', 'A repository address is needed to publish to.');
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new GitError('invalid', 'That is not a web address.');
  }
  if (u.protocol !== 'https:') throw new GitError('invalid', 'A website is only published to an https:// address.');
  if (u.username || u.password)
    throw new GitError('invalid', 'A repository address cannot carry a username or password: sign in with them instead.');
  if (u.search || u.hash || url.includes('?') || url.includes('#'))
    throw new GitError('invalid', 'A repository address has no ? or # part.');
  if (!u.hostname) throw new GitError('invalid', 'A repository address names a host.');
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${path}`;
}

/** The longest username and token a credential holds, and the shortest token: shorter is no access token. */
export const MAX_REMOTE_USERNAME = 256;
export const MAX_REMOTE_TOKEN = 16_384;
export const MIN_REMOTE_TOKEN = 8;

/** Whether `auth` is a credential the worker can send: a username Basic authentication can carry (no colon), and a token of 8 characters or more. */
export function remoteAuthOk(auth: unknown): auth is RemoteAuth {
  const a = auth as RemoteAuth;
  // eslint-disable-next-line no-control-regex
  const plain = (s: unknown, max: number) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s);
  return (
    !!a &&
    typeof a === 'object' &&
    plain(a.username, MAX_REMOTE_USERNAME) &&
    !a.username.includes(':') &&
    plain(a.password, MAX_REMOTE_TOKEN) &&
    a.password.length >= MIN_REMOTE_TOKEN
  );
}
