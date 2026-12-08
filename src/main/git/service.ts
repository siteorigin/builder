/**
 * The Git worker's side of the protocol (#1152), apart from the process it runs in: each request is an operation on a
 * project's repository, answered once; a `cancel` for one in progress is taken while it runs, and stops it at the
 * next file, or before its branch moves. worker.ts gives it Electron's port; tests give it a function.
 */
import { isAbsolute } from 'node:path';
import git from 'isomorphic-git';
import { openRepo, type Repo, type RepoOptions } from './repo';
import { adoptRemote, compareRemote, pullRemote, pushCommit, remoteHead, remoteTip, type RemoteOptions } from './remote';
import { GitError, type GitOp, type GitReply, type GitRequest } from './protocol';

export interface GitService {
  /** Take one message; resolves once it is answered (a cancel is never answered). */
  handle(message: GitRequest): Promise<void>;
}

/** A request in progress: told to stop when its cancel comes, which a push hears at once through its signal. */
interface Running {
  cancelled: boolean;
  abort: AbortController;
}

export interface ServiceOptions extends RepoOptions {
  remote?: RemoteOptions;
  /**
   * How long after a branch moves its repository's loose objects are looked at (#3895), once the save has its answer;
   * null never. Saves within that time of the first are looked at together.
   */
  compactAfterMs?: number | null;
}

/** A second after a branch last moved: a save's own requests are all answered by then. */
const COMPACT_AFTER_MS = 1000;

export function createGitService(send: (reply: GitReply) => void, opts: ServiceOptions = {}): GitService {
  const repos = new Map<string, Repo>();
  const running = new Map<number, Running>();
  const compactAfter = opts.compactAfterMs === undefined ? COMPACT_AFTER_MS : opts.compactAfterMs;
  /** Repositories waiting for, or in, a compaction: one at a time each, and one more asked for while it runs. */
  const compacting = new Map<string, { timer: ReturnType<typeof setTimeout> | null; again: boolean }>();
  /**
   * Compact `root`'s repository a pass at a time, each queued behind whatever this worker is writing, so a save asked
   * for meanwhile goes between two passes; a pass that fails is left for the next branch move to try again.
   */
  const scheduleCompaction = (root: string) => {
    if (compactAfter === null) return;
    const now = compacting.get(root);
    if (now) {
      // Waiting: it starts when it was going to, saves meanwhile or not, so a run of quick saves cannot put it off.
      // Running: one more follows it.
      if (!now.timer) now.again = true;
      return;
    }
    const entry = { timer: null as ReturnType<typeof setTimeout> | null, again: false };
    compacting.set(root, entry);
    entry.timer = setTimeout(
      () =>
        void (async () => {
          entry.timer = null;
          try {
            for (let pass = 0; pass < 1000; pass++) {
              const r = await repo(root).compact();
              if (!r.more) break;
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
          } catch {
            // Nothing to compact, or the repository could not be read: the save that moved the branch has its answer.
          }
          compacting.delete(root);
          if (entry.again) scheduleCompaction(root);
        })(),
      compactAfter
    );
    // A worker with nothing else to do is not kept running for this.
    entry.timer.unref?.();
  };
  const repo = (root: unknown): Repo => {
    if (typeof root !== 'string' || !isAbsolute(root)) throw new GitError('invalid', 'A repository request needs the project’s folder.');
    let r = repos.get(root);
    if (!r) repos.set(root, (r = openRepo(root, opts)));
    return r;
  };
  const run = (m: GitOp, token: Running): Promise<unknown> => {
    switch (m.op) {
      case 'version':
        return Promise.resolve(git.version());
      case 'init':
        return repo(m.root).init();
      case 'exists':
        return repo(m.root).exists();
      case 'writeBlob':
        return repo(m.root).writeBlob(m.input, token);
      case 'writeFiles':
        return repo(m.root).writeFiles(m.files, token);
      case 'writeCommit':
        return repo(m.root).writeCommit(m.commit, token);
      case 'readBlob':
        return repo(m.root).readBlob(m.oid, m.filepath);
      case 'readTree':
        return repo(m.root).readTree(m.oid);
      case 'readCommit':
        return repo(m.root).readCommit(m.oid);
      case 'listCommits':
        return repo(m.root).listCommits(m.ref, m.limit);
      case 'resolveRef':
        return repo(m.root).resolveRef(m.ref);
      case 'advanceRef':
        return repo(m.root).advanceRef(m.ref, m.next, m.expected, token);
      case 'push':
        return pushCommit(repo(m.root), m.target, m.commit, m.secrets, token.abort.signal, opts.remote, m.over);
      case 'remoteTip':
        return remoteTip(m.target, token.abort.signal, opts.remote);
      case 'compareRemote':
        return compareRemote(repo(m.root), m.target, token.abort.signal, opts.remote);
      case 'pullRemote':
        return pullRemote(repo(m.root), m.target, m.local, m.tip, token.abort.signal, opts.remote);
      case 'adoptRemote':
        return adoptRemote(repo(m.root), m.target, m.tip, token.abort.signal, opts.remote);
      case 'remoteHead':
        return remoteHead(m.target, token.abort.signal, opts.remote);
      default:
        throw new GitError('invalid', 'The versions repository was asked for something it does not do.');
    }
  };
  return {
    async handle(m) {
      if (!m || typeof m.id !== 'number') return;
      if (m.op === 'cancel') {
        const token = running.get(m.target);
        if (token) {
          token.cancelled = true;
          token.abort.abort();
        }
        return;
      }
      const token: Running = { cancelled: false, abort: new AbortController() };
      running.set(m.id, token);
      let reply: GitReply;
      try {
        reply = { id: m.id, ok: true, value: (await run(m, token)) ?? null };
      } catch (e) {
        const g =
          e instanceof GitError ? e : new GitError('failed', e instanceof Error ? e.message : 'The versions repository could not be used.');
        reply = { id: m.id, ok: false, code: g.code, message: g.message, ...(g.actual !== undefined ? { actual: g.actual } : {}) };
      } finally {
        running.delete(m.id);
      }
      send(reply);
      if (m.op === 'advanceRef' && reply.ok) scheduleCompaction(m.root);
    }
  };
}
