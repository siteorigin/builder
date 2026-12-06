/**
 * Pushing a publication to a host (#1157), in a Git worker: the bundled Git's push, over HTTPS alone, of one pinned
 * commit of the publication's branch (`refs/heads/siteorigin-publish`) to one branch there, the one the project is
 * connected to (#2289: `siteorigin-publish` by default, or `main`, `gh-pages` and the like), fast-forward only. No tag
 * follows it, no other branch goes with it, and nothing is ever forced: a host whose branch holds a commit the
 * publication does not follow (a README, a site of another project's, anything else) is told nothing and left as it is
 * (`diverged`), and every commit of the publication's history, sent or not, must be a publication's, so no other
 * history is ever built on either.
 *
 * The commit pushed must be the one the publication's branch points at as the push begins, so a saved version's
 * commit, whose history holds drafts and everything else a publication leaves out, can never be sent. What is sent is
 * that commit and what it holds that the host does not have yet, worked out from the host's own branches.
 *
 * The HTTP client is the app's own: it sends only the push's two requests (the host's list of branches, then the push
 * itself), to the approved repository alone, and follows no redirect, to the same host or any other: the bundled Git
 * would ask for a credential at one address and send the push to the first, so a redirect is refused before anything
 * else is sent (`redirect-refused`). The credential is given only after the host asks for one at that address, as
 * Basic authentication; it is never put in an address, a file or an error, and nothing the host says is passed on
 * either, since a host's error page or hook can repeat a credential.
 *
 * The repository is read through a view that writes nothing (the bundled Git would record where it left the host's
 * branch as a branch of its own, which the app does not keep). Once the push has been sent, a failure (a lost
 * connection, a reply that cannot be read, the push stopped) leaves whether the host moved its branch unknown:
 * `outcome-unknown`, which the caller settles by asking the host where its branch is (remoteTip).
 *
 * A host's branch that went on without this project (#3896: publications made on another computer, an edit made on
 * the host's own site) is read, to tell the two apart, into a repository of its own in the system's temporary folder,
 * through the same client asking only for that branch and telling the host of nothing this computer holds; it is
 * let go once looked at. Only a pull of publications that follow this project's last one, or the author's own choice
 * to publish over what the host holds, brings any of it into the versions repository, object by object, each checked
 * to be what it is named; neither moves a branch there.
 */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as nodeFs } from 'node:fs';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import git, { type GitHttpRequest, type GitHttpResponse, type HttpClient, type PromiseFsClient } from 'isomorphic-git';
import {
  ADOPTED_FILE,
  approveEndpoint,
  buildsOn,
  GIT_LIMITS,
  GitError,
  MIN_REMOTE_TOKEN,
  OID_RE,
  PUBLISH_BRANCH,
  PUBLISH_EMAIL,
  remoteAuthOk,
  SAVED_EMAIL,
  type GitErrorCode,
  type GitLimits,
  type HostCommit,
  type Oid,
  type PushReply,
  type RemoteAuth,
  type RemoteComparison,
  type RemoteHead,
  type RemoteRepository,
  type RemoteTarget
} from './protocol';
import { holdsSecretValue } from '@shared/sources';
import { publishBranchOk, publishRefOk } from '@shared/git-publish';
import type { CancelToken, ImportedObject, Repo } from './repo';
import type { RepoFs } from './fs';

/** How Git names a branch that is not there. */
const NONE = '0'.repeat(40);
/** The most a host's answer may hold: a list of its branches, or a push's report. */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export interface RemoteOptions {
  /** For tests only: the one certificate authority a host is trusted under. The app trusts the system's. */
  ca?: string;
}

/** `target` as a push may use it, or throws `invalid`: an approved address, as approved; a branch there (publishRefOk); a credential or none. */
export function checkTarget(target: unknown): RemoteTarget {
  const t = target as RemoteTarget;
  if (!t || typeof t !== 'object' || typeof t.url !== 'string' || approveEndpoint(t.url) !== t.url)
    throw new GitError('invalid', 'A push needs an approved repository address.');
  if (!publishRefOk(t.ref)) throw new GitError('invalid', 'A website is only pushed to a branch named as Git names one.');
  if (t.auth !== null && !remoteAuthOk(t.auth)) throw new GitError('invalid', 'That credential cannot be sent.');
  return { url: t.url, ref: t.ref, auth: t.auth ? { username: t.auth.username, password: t.auth.password } : null };
}

/** `target` as a look at a repository's branches may use it, or throws `invalid`: an approved address, as approved, and a credential or none. */
export function checkRepository(target: unknown): RemoteRepository {
  const t = target as RemoteRepository;
  if (!t || typeof t !== 'object' || typeof t.url !== 'string' || approveEndpoint(t.url) !== t.url)
    throw new GitError('invalid', 'A repository address that was approved is needed.');
  if (t.auth !== null && !remoteAuthOk(t.auth)) throw new GitError('invalid', 'That credential cannot be sent.');
  return { url: t.url, auth: t.auth ? { username: t.auth.username, password: t.auth.password } : null };
}

/** A response's headers as the bundled Git reads them: one string each. */
function flatHeaders(res: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}

/** A response's body, given up once it holds more than any Git host sends (`max`), or than a fetch takes in (#3896). */
async function* bounded(res: IncomingMessage, max = MAX_RESPONSE_BYTES): AsyncGenerator<Uint8Array> {
  let n = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    n += chunk.byteLength;
    if (n > max) {
      res.destroy();
      throw max === MAX_RESPONSE_BYTES
        ? new GitError('unreachable', 'The host answered with more than a Git host sends.')
        : new GitError('too-large', 'The host’s branch holds more than the app brings in, so nothing was changed.');
    }
    yield chunk;
  }
}

/** Send a request's body, waiting whenever the connection is full, then end it. */
async function sendBody(req: ClientRequest, body: GitHttpRequest['body']) {
  if (body) for await (const chunk of body) if (!req.write(chunk)) await once(req, 'drain');
  req.end();
}

interface RemoteHttp extends HttpClient {
  /** Close every connection still open (a reply the bundled Git did not read to its end). */
  close(): void;
}

/**
 * Let go of a response that is not the Git data asked for (a 401's sign-in page), unread: what a host says is never
 * shown, and a body it never finishes would otherwise hold its connection, and the push, up.
 */
function letGo(res: IncomingMessage): void {
  res.destroy();
}

const basic = (auth: RemoteAuth) => `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
const hasAuthorization = (headers: Record<string, string>) => Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');

/**
 * The push's HTTP client for the repository at `endpoint`: its two requests and nothing else, over HTTPS, the host's
 * certificate checked as ever. `posting` is told just before the push itself is sent. A host that lets anyone list its
 * branches but asks to be signed in to for the push itself (a 401 to the push alone) is sent the push once more with
 * `auth`: the bundled Git answers a sign-in request only when listing. With `service` `git-upload-pack`, the two
 * requests are a look at what the repository's HEAD names instead (remoteHead), and nothing is pushed.
 */
function remoteHttp(
  endpoint: string,
  opts: {
    ca?: string;
    signal: AbortSignal;
    auth?: RemoteAuth | null;
    posting?: () => void;
    service?: 'git-receive-pack' | 'git-upload-pack';
    maxBytes?: number;
  }
): RemoteHttp {
  const service = opts.service ?? 'git-receive-pack';
  const discovery = `${endpoint}/info/refs?service=${service}`;
  const push = `${endpoint}/${service}`;
  const open = new Set<ClientRequest>();
  const send = async (
    url: string,
    method: string,
    headers: Record<string, string>,
    body: GitHttpRequest['body']
  ): Promise<{ req: ClientRequest; res: IncomingMessage }> => {
    if (opts.signal.aborted) throw new GitError('cancelled', 'The push was stopped.');
    // No connection is kept for another request: each is the repository's own, with this push's trust.
    const req = httpsRequest(url, { method, headers, signal: opts.signal, agent: false, ...(opts.ca ? { ca: opts.ca } : {}) });
    open.add(req);
    req.once('close', () => open.delete(req));
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      req.once('response', resolve);
      req.once('error', reject);
      sendBody(req, body).catch((e: unknown) => req.destroy(e instanceof Error ? e : new Error(String(e))));
    });
    return { req, res };
  };
  return {
    async request({ url, method = 'GET', headers = {}, body }: GitHttpRequest): Promise<GitHttpResponse> {
      if (!((method === 'GET' && url === discovery) || (method === 'POST' && url === push)))
        throw new GitError('invalid', 'The push asked to reach an address other than the repository’s.');
      if (method === 'POST') opts.posting?.();
      let { req, res } = await send(url, method, headers, body);
      // A push is sent whole (an array of its parts), so it can be sent again once the host has said who may send it.
      if (method === 'POST' && res.statusCode === 401 && opts.auth && !hasAuthorization(headers) && Array.isArray(body)) {
        letGo(res);
        ({ req, res } = await send(url, method, { ...headers, Authorization: basic(opts.auth) }, body));
      }
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        req.destroy();
        throw new GitError(
          'redirect-refused',
          'The host answered with a redirect to another address, which is never followed, so nothing was sent there.'
        );
      }
      const reply = { url, method, statusCode: status, statusMessage: res.statusMessage ?? '', headers: flatHeaders(res) };
      if (status !== 200) {
        letGo(res);
        return { ...reply, body: (async function* (): AsyncGenerator<Uint8Array> {})() };
      }
      return { ...reply, body: bounded(res, method === 'POST' && opts.maxBytes ? opts.maxBytes : MAX_RESPONSE_BYTES) };
    },
    close() {
      for (const req of open) req.destroy();
      open.clear();
    }
  };
}

/** The bundled Git's sign-in callbacks: the credential, given only for the repository itself, once; none after it is refused. */
function signIn(target: RemoteTarget) {
  return {
    onAuth: (url: string) =>
      url === target.url && target.auth ? { username: target.auth.username, password: target.auth.password } : undefined,
    onAuthFailure: () => undefined
  };
}

/**
 * The repository's files as a push reads them: every read the bundled Git makes, and no write. The one write a push
 * makes once it has landed, a note of where it left the host's branch `ref` (`refs/remotes/origin/…`), is taken and
 * dropped, whatever folder the branch's name would put it in.
 */
export function readOnly(gitdir: string, files: RepoFs['promises'], ref: string): PromiseFsClient {
  // The bundled Git joins its paths with forward slashes, on Windows too.
  const slashed = (p: string) => p.replace(/\\/g, '/');
  const note = slashed(join(gitdir, 'refs', 'remotes', 'origin', ...ref.slice('refs/heads/'.length).split('/')));
  let noted = false;
  const refuse = async (): Promise<never> => {
    throw Object.assign(new Error('A push never writes to the versions repository.'), { code: 'EROFS' });
  };
  return {
    promises: {
      ...files,
      writeFile: async (path: string) => {
        if (typeof path === 'string' && slashed(path) === note && !noted) {
          noted = true;
          return;
        }
        return refuse();
      },
      mkdir: refuse,
      rmdir: refuse,
      unlink: refuse,
      symlink: refuse,
      chmod: refuse
    }
  };
}

const TLS_CODES = /^(?:CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|ERR_TLS_|ERR_SSL_)/;
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED'
]);

/**
 * A failure of a push, or of a look at the host's branch, in the app's words, never the host's or the bundled Git's
 * (either can repeat a credential). After the push was sent, anything but the host's own report is `outcome-unknown`.
 */
function remoteFailure(e: unknown, at: { posted: boolean; signal: AbortSignal; previous?: Oid | null }): GitError {
  const fail = (code: GitErrorCode, message: string, actual?: Oid | null) => new GitError(code, message, actual);
  const unknown = () =>
    fail(
      'outcome-unknown',
      'The push was sent, but its reply was lost, so the host may or may not have taken it: look at the host’s branch again.'
    );
  const code = (e as { code?: string })?.code;
  const data = (e as { data?: Record<string, unknown> })?.data ?? {};
  if (code === 'PushRejectedError')
    return fail(
      'diverged',
      'The branch at the host holds history of its own, which this project did not push, so nothing was sent and the branch was left as it is. Push to a branch that is empty or holds only this project’s publications.',
      at.previous ?? null
    );
  if (code === 'HttpError') {
    const status = Number(data.statusCode);
    // A host asks to be signed in to before it reads what is sent: a 401 moved nothing, whenever it came.
    if (status === 401) return fail('auth-rejected', 'The host refused the credential, so nothing was pushed.');
    // Anything else once the push was sent may stand in front of a push the host took (a proxy's page, say).
    if (at.posted) return unknown();
    if (status === 403 || status === 203) return fail('auth-rejected', 'The host refused the credential, so nothing was pushed.');
    return fail(
      'unreachable',
      status === 404
        ? 'The host has no repository at that address.'
        : `The host answered as no Git host does (HTTP ${status}), so nothing was sent.`
    );
  }
  if (e instanceof GitError && e.code === 'invalid') return e;
  if (at.posted) return unknown();
  if (e instanceof GitError && e.code === 'redirect-refused') return e;
  if (at.signal.aborted) return fail('cancelled', 'The push was stopped before anything was sent.');
  if (e instanceof GitError) return e;
  if (code === 'SmartHttpError') return fail('unreachable', 'That address is not a Git repository the app can push to.');
  if (typeof code === 'string' && TLS_CODES.test(code))
    return fail('unreachable', 'The host’s certificate could not be trusted, so nothing was sent.');
  if (typeof code === 'string' && NETWORK_CODES.has(code))
    return fail('unreachable', 'The host could not be reached, so nothing was sent.');
  return fail('failed', 'The push could not be made, and nothing was sent.');
}

/** The most commits a push looks through to see that each is a publication's. */
const MAX_LINEAGE = 200_000;

/**
 * Whether every commit from `commit` back to `until` (or to the first, when the host has none) is a publication's,
 * committed by the app (PUBLISH_EMAIL), as no saved version is: so a publication branch pointed at a saved version some
 * other way (a stock Git moving it) never sends that version's history, drafts and all. Throws `invalid` when one is
 * not. Only the committer marks a publication: its author is the person publishing (#2662), or the app for one made
 * before.
 *
 * `over`, for the history a publication builds on rather than what a push sends: a publication made over the host's
 * own history at the author's word (#3896, BUILDS_ON) stops the walk at the host's commit it names, which is added to
 * `over`. What a push sends is always walked without it, so none of that history ever goes to a host that lacks it.
 */
async function checkLineage(
  fs: PromiseFsClient,
  gitdir: string,
  commit: Oid,
  until: Oid | null,
  cache: object,
  over?: Set<Oid>
): Promise<Oid[]> {
  const seen = new Set<Oid>();
  const queue = [commit];
  while (queue.length) {
    const oid = queue.pop()!;
    if (oid === until || seen.has(oid)) continue;
    seen.add(oid);
    if (seen.size > MAX_LINEAGE) throw new GitError('too-large', 'The publication’s history is too long to push.');
    const { commit: c } = await git.readCommit({ fs, gitdir, oid, cache });
    if (c.committer.email !== PUBLISH_EMAIL)
      throw new GitError(
        'invalid',
        'The publication branch holds a commit that is not a publication’s, so nothing was pushed. Prepare the publication again.'
      );
    const builtOn = over ? buildsOn(c.message) : null;
    for (const p of c.parent) {
      if (p === builtOn) over!.add(p);
      else queue.push(p);
    }
  }
  return [...seen];
}

/** How far into a file Git looks for a NUL to call it binary. */
const TEXT_SAMPLE = 8000;

/** A file's text: UTF-8, or UTF-16 when it starts with UTF-16's byte order mark; null for a binary file (a NUL in its first 8 KB, as Git tells them). */
function textOf(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff)
    return Buffer.from(b.subarray(2, 2 + ((b.length - 2) & ~1)))
      .swap16()
      .toString('utf16le');
  return b.subarray(0, TEXT_SAMPLE).includes(0) ? null : b.toString('utf8');
}

/** `secrets` as a push may look for them (strings, however many the user has saved), or throws `invalid`. */
function checkSecrets(secrets: unknown): string[] {
  if (!Array.isArray(secrets) || !secrets.every((v) => typeof v === 'string'))
    throw new GitError('invalid', 'A push needs the secrets to look for.');
  return secrets;
}

/**
 * Whether what is about to be sent (`commits`, less what the host's commit `previous` already holds, when it is here)
 * carries one of the user's saved secrets or keys (`values`, the token signed in with among them), as the publication
 * is searched for them when it is prepared (#1154: holdsSecretValue, in a text file, or in a file's name): a secret
 * saved after a publication was prepared, signing in to a host for the first time say, is looked for here, in that
 * publication and every earlier one still to be sent.
 */
async function carriesSecret(
  fs: PromiseFsClient,
  gitdir: string,
  commits: readonly Oid[],
  previous: Oid | null,
  values: readonly string[],
  cache: object
): Promise<boolean> {
  const seen = new Set<Oid>();
  /** Mark everything in a tree of the host's as seen (trees only are read); true when a tree of ours carries a secret. */
  const walk = async (tree: Oid, theirs: boolean): Promise<boolean> => {
    if (seen.has(tree)) return false;
    seen.add(tree);
    for (const e of (await git.readTree({ fs, gitdir, oid: tree, cache })).tree) {
      if (!theirs && holdsSecretValue(e.path, values)) return true;
      if (e.type === 'tree') {
        if (await walk(e.oid, theirs)) return true;
      } else if (e.type === 'blob' && !seen.has(e.oid)) {
        seen.add(e.oid);
        if (theirs) continue;
        const text = textOf((await git.readBlob({ fs, gitdir, oid: e.oid, cache })).blob);
        if (text !== null && holdsSecretValue(text, values)) return true;
      }
    }
    return false;
  };
  if (previous) {
    try {
      await walk((await git.readCommit({ fs, gitdir, oid: previous, cache })).commit.tree, true);
    } catch {
      // Not here (another's commit): everything is looked at.
    }
  }
  // A commit's message is the app's own (commitPublication), looked at for secrets too long to be a word of it.
  const long = values.filter((v) => v.length >= MIN_REMOTE_TOKEN);
  for (const oid of commits) {
    const { commit } = await git.readCommit({ fs, gitdir, oid, cache });
    // Its author is the person publishing (#2662), as they typed it: a token pasted there is never sent either.
    // Every saved secret, however short, in an author the person typed (#2662); the app's own, on an earlier
    // publication, is its words, as the message is.
    const typed = !(commit.author.email === PUBLISH_EMAIL && commit.author.name === 'SiteOrigin Builder');
    if (
      holdsSecretValue(commit.message, long) ||
      (typed && holdsSecretValue(`${commit.author.name}\n${commit.author.email}`, values)) ||
      (await walk(commit.tree, false))
    )
      return true;
  }
  return false;
}

/** Whether `ancestor` is in the history of `commit` here (false when it is not, or is not here at all). */
async function follows(fs: PromiseFsClient, gitdir: string, commit: Oid, ancestor: Oid, cache: object): Promise<boolean> {
  try {
    return await git.isDescendent({ fs, gitdir, oid: commit, ancestor, depth: -1, cache });
  } catch {
    return false;
  }
}

/**
 * The commit the host's branch `target.ref` is at, or null when it has none: its own list of branches, the exact name
 * looked for (a longer name sharing its start is another branch, and a tag of the same name no branch at all).
 */
export async function remoteTip(target: unknown, signal: AbortSignal, opts: RemoteOptions = {}): Promise<Oid | null> {
  const t = checkTarget(target);
  const http = remoteHttp(t.url, { ca: opts.ca, signal, auth: t.auth });
  try {
    const refs = await git.listServerRefs({
      http,
      url: t.url,
      forPush: true,
      protocolVersion: 1,
      prefix: t.ref,
      corsProxy: '',
      ...signIn(t)
    });
    const hit = refs.find((r) => r.ref === t.ref);
    if (hit && !OID_RE.test(hit.oid)) throw new GitError('unreachable', 'The host named its branch’s commit in a way no Git host does.');
    return hit ? hit.oid : null;
  } catch (e) {
    throw remoteFailure(e, { posted: false, signal });
  } finally {
    http.close();
  }
}

/** A pkt-line of Git's protocol: its length in four hex digits, then `line`. */
function pkt(line: string): Buffer {
  const b = Buffer.from(line, 'utf8');
  return Buffer.concat([Buffer.from((b.byteLength + 4).toString(16).padStart(4, '0'), 'latin1'), b]);
}

/** The pkt-lines of `buf`, each without its line break, a flush or delimiter as null; throws `unreachable` on anything else. */
function pktLines(buf: Buffer): Array<string | null> {
  const out: Array<string | null> = [];
  const bad = () => new GitError('unreachable', 'The host answered as no Git host does, so its default branch could not be read.');
  let i = 0;
  while (i < buf.byteLength) {
    const head = buf.subarray(i, i + 4).toString('latin1');
    if (!/^[0-9a-f]{4}$/i.test(head)) throw bad();
    const n = parseInt(head, 16);
    // 0000 flush, 0001 delimiter, 0002 end of response; 0003 is no line at all.
    if (n === 3) throw bad();
    if (n < 4) {
      out.push(null);
      i += 4;
      continue;
    }
    if (i + n > buf.byteLength) throw bad();
    const line = buf
      .subarray(i + 4, i + n)
      .toString('utf8')
      .replace(/\n$/, '');
    // The host's own error: what it says is never passed on.
    if (line.startsWith('ERR ')) throw bad();
    out.push(line);
    i += n;
  }
  return out;
}

/** The short name of branch `ref` (`refs/heads/main`: `main`), or null when it is not one a publication can go to. */
const shortBranch = (ref: string | undefined): string | null =>
  ref && publishRefOk(ref) && publishBranchOk(ref.slice('refs/heads/'.length)) ? ref.slice('refs/heads/'.length) : null;

/** What a list of a host's refs holds: a real one (a branch or a tag, not the placeholder an empty repository lists). */
const holdsHistory = (refs: ReadonlyArray<{ ref: string; oid: string }>) =>
  refs.some((r) => r.oid !== NONE && OID_RE.test(r.oid) && r.ref !== 'capabilities^{}');

/**
 * What the repository at `target.url` holds, as connecting needs it to choose the branch to publish to (#2662,
 * RemoteHead): first its branches and tags, as a push lists them; then, for an empty one, the branch its HEAD names,
 * asked of the host through Git's protocol version 2 (`ls-refs` with `unborn`, which stock Git and the large hosts
 * answer), or from a version 0 listing's `symref` when the host speaks no other. Nothing is sent but these looks, and
 * nothing is written anywhere. A host that answers and does not say leaves `head` null. One that lists its branches
 * for a push but will not be read (upload-pack turned off or refused, an answer that cannot be read) is not known to
 * be empty, since a push's listing can hide branches, so it is said as not empty: kept to a branch of its own.
 */
export async function remoteHead(target: unknown, signal: AbortSignal, opts: RemoteOptions = {}): Promise<RemoteHead> {
  const t = checkRepository(target);
  const listing = remoteHttp(t.url, { ca: opts.ca, signal, auth: t.auth });
  try {
    const refs = await git.listServerRefs({
      http: listing,
      url: t.url,
      forPush: true,
      protocolVersion: 1,
      corsProxy: '',
      ...signIn({ ...t, ref: PUBLISH_BRANCH })
    });
    if (holdsHistory(refs)) return { empty: false, head: null };
  } catch (e) {
    throw remoteFailure(e, { posted: false, signal });
  } finally {
    listing.close();
  }
  const http = remoteHttp(t.url, { ca: opts.ca, signal, auth: t.auth, service: 'git-upload-pack' });
  const agent = `git/isomorphic-git@${git.version()}`;
  const read = async (reply: GitHttpResponse) => {
    const chunks: Uint8Array[] = [];
    for await (const c of reply.body ?? []) chunks.push(c);
    return Buffer.concat(chunks);
  };
  const failed = (status: number) => Object.assign(new Error('HTTP'), { code: 'HttpError', data: { statusCode: status } });
  const unsaid: RemoteHead = { empty: true, head: null };
  const unknown: RemoteHead = { empty: false, head: null };
  try {
    const ask = {
      url: `${t.url}/info/refs?service=git-upload-pack`,
      method: 'GET',
      headers: { 'Git-Protocol': 'version=2', 'User-Agent': agent }
    };
    let signed: Record<string, string> = {};
    let r = await http.request(ask);
    // The credential only once the host asks for it, as a push gives it.
    if (r.statusCode === 401 && t.auth) {
      await read(r);
      signed = { Authorization: basic(t.auth) };
      r = await http.request({ ...ask, headers: { ...ask.headers, ...signed } });
    }
    if (r.statusCode !== 200) throw failed(r.statusCode);
    const lines = pktLines(await read(r)).filter((l): l is string => l !== null && !l.startsWith('# service='));
    if (lines[0] !== 'version 2') {
      // Version 0 (or 1): its first line names a ref, or the placeholder an empty repository lists, with what the host
      // can do after a NUL, a `symref=HEAD:refs/heads/…` among them when it says where HEAD points.
      const first = (lines[0] === 'version 1' ? lines[1] : lines[0]) ?? '';
      const [ref, caps = ''] = first.split('\0');
      const [oid, name] = ref.split(' ');
      if (!OID_RE.test(oid ?? '')) return unknown;
      if (oid !== NONE && name !== 'capabilities^{}') return { empty: false, head: null };
      const symref = caps.split(' ').find((c) => c.startsWith('symref=HEAD:'));
      return { empty: true, head: shortBranch(symref?.slice('symref=HEAD:'.length)) };
    }
    const lsRefs = lines.find((l) => l === 'ls-refs' || l.startsWith('ls-refs='));
    if (!lsRefs) return unsaid;
    const unborn = lsRefs.slice('ls-refs='.length).split(' ').includes('unborn');
    // `agent` only when the host offers it, as the protocol asks. Branches and tags are asked for too, so one hidden from
    // a push's listing still counts as history.
    const offersAgent = lines.some((l) => l === 'agent' || l.startsWith('agent='));
    const body = Buffer.concat([
      pkt('command=ls-refs\n'),
      ...(offersAgent ? [pkt(`agent=${agent}\n`)] : []),
      Buffer.from('0001'),
      pkt('symrefs\n'),
      ...(unborn ? [pkt('unborn\n')] : []),
      pkt('ref-prefix HEAD\n'),
      pkt('ref-prefix refs/heads/\n'),
      pkt('ref-prefix refs/tags/\n'),
      Buffer.from('0000')
    ]);
    const answer = await http.request({
      url: `${t.url}/git-upload-pack`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-git-upload-pack-request',
        Accept: 'application/x-git-upload-pack-result',
        'Git-Protocol': 'version=2',
        'User-Agent': agent,
        ...signed
      },
      // Whole, as an array (as the bundled Git sends a push), so it can be sent again once the host asks who sends it.
      body: [new Uint8Array(body)] as unknown as GitHttpRequest['body']
    });
    if (answer.statusCode !== 200) throw failed(answer.statusCode);
    let head: string | null = null;
    for (const line of pktLines(await read(answer))) {
      if (line === null) continue;
      const [obj, name, ...attrs] = line.split(' ');
      // A branch or tag, or a HEAD with a commit: history (made since the push's listing, or hidden from it).
      if (obj !== 'unborn') {
        if (!OID_RE.test(obj)) return unknown;
        if (obj !== NONE) return { empty: false, head: null };
        continue;
      }
      if (name === 'HEAD') head = shortBranch(attrs.find((a) => a.startsWith('symref-target:'))?.slice('symref-target:'.length));
    }
    return { empty: true, head };
  } catch {
    // Stopped by the caller: said as stopped. Anything else of this second look (upload-pack refused or turned off, an
    // answer that cannot be read, the host's own error) leaves whether it is empty unknown.
    if (signal.aborted) throw new GitError('cancelled', 'Connecting was stopped.');
    return unknown;
  } finally {
    http.close();
  }
}

/**
 * Where the host's branch `target.ref` stands against the publication's history in `repo` (RemoteComparison), read as
 * a push reads both: the host's list of branches, and the publication's commits here, every one of which must be a
 * publication's (checkLineage). Writes nothing, here or at the host, and makes no repository.
 */
export async function compareRemote(
  repo: Pick<Repo, 'source' | 'exists'>,
  target: unknown,
  signal: AbortSignal,
  opts: RemoteOptions = {}
): Promise<RemoteComparison> {
  const t = checkTarget(target);
  const tip = await remoteTip(t, signal, opts);
  if (!(await repo.exists())) return { relation: tip ? 'diverged' : 'absent', tip, local: null };
  const { gitdir, files, tip: local } = await repo.source(PUBLISH_BRANCH);
  if (!tip) return { relation: 'absent', tip, local };
  const view = readOnly(gitdir, files, t.ref);
  const cache = {};
  // A commit of a history the author chose to publish over is another's, wherever it is (#3896): theirs to choose again.
  const foreign = await foreignHistory(view, gitdir);
  if (foreign.has(tip)) return { relation: 'diverged', tip, local };
  // The history a publication made over the host's own builds on stops at the host's commit (#3896): that commit is
  // never an earlier publication of this project's, so the host still at it needs the author's word again.
  const history = local ? await checkLineage(view, gitdir, local, null, cache, new Set()) : [];
  if (tip === local) return { relation: 'current', tip, local };
  if (history.includes(tip)) return { relation: 'behind', tip, local };
  // A publication made here that the publication's branch has since moved away from (one published to another branch
  // in between, which starts a history of its own): the host's branch is still this project's, and a publication
  // follows it (commitPublication's `after`). A commit comes in from a host only as publications that follow this
  // project's own (pullRemote), or as history the author chose to publish over, which is no publication's; so one
  // here, a publication's all the way back, is this project's.
  if (await hasCommit(view, gitdir, tip, cache)) {
    // Publications that follow the last one here, brought in by a pull that was stopped before the branch moved.
    if (local && (await publicationsAfter({ fs: view, gitdir, cache }, tip, local, foreign))) return { relation: 'ahead', tip, local };
    const ours = await checkLineage(view, gitdir, tip, null, cache, new Set()).then(
      () => true,
      () => false
    );
    return { relation: ours ? 'behind' : 'diverged', tip, local };
  }
  // The host's own commits, none of them here: read where they touch nothing of the project's, to see whether they are
  // publications that follow the last one here (made on another computer), then let go.
  if (!local) return { relation: 'diverged', tip, local };
  const ahead = await fetchHost(t, tip, signal, opts, (q) => publicationsAfter(q, tip, local, foreign));
  return { relation: ahead ? 'ahead' : 'diverged', tip, local };
}

/**
 * The commits of the histories the author chose to publish over that came here with them (ADOPTED_FILE): never this
 * project's own, whoever made them, so never a branch's to be built on unasked. Empty when there are none, as for
 * most projects.
 */
async function foreignHistory(fs: PromiseFsClient, gitdir: string): Promise<Set<Oid>> {
  const text: string = await fs.promises.readFile(join(gitdir, ADOPTED_FILE), 'utf8').then(
    (t: string | Uint8Array) => String(t),
    (e: unknown) => (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '') ? '' : Promise.reject(e))
  );
  return new Set(text.split('\n').filter((l: string) => OID_RE.test(l)));
}

/** Whether commit `oid` is in the repository (false for anything else, or nothing, under its name). */
async function hasCommit(fs: PromiseFsClient, gitdir: string, oid: Oid, cache: object): Promise<boolean> {
  return git.readCommit({ fs, gitdir, oid, cache }).then(
    () => true,
    () => false
  );
}

// ---------------------------------------------------------------------------
// Reading a host's branch (#3896)
// ---------------------------------------------------------------------------

/** The most a fetch of a host's branch takes in: its whole history, packed, since nothing here is named to the host. */
const MAX_FETCH_BYTES = 128 * 1024 * 1024;
/** The most objects a host's pack may hold: the bundled Git's index of a pack takes time in step with their number. */
const MAX_PACK_OBJECTS = 200_000;
/** The longest chain of deltas a pack may hold, as Git's own most. */
const MAX_DELTA_DEPTH = 4095;
/** The start of the name of a quarantine's folder, then the process that made it (fetchHost). */
const QUARANTINE = 'siteorigin-fetch-';

/** A host's branch, fetched into a bare repository of its own in the system's temporary folder. */
interface Quarantine {
  fs: PromiseFsClient;
  gitdir: string;
  cache: object;
}

/** Git's variable-length size: seven bits a byte, least first, while the top bit is set. Null past `end`. */
function varint(b: Uint8Array, at: number, end: number): { n: number; at: number } | null {
  let n = 0;
  let shift = 0;
  for (;;) {
    if (at >= end || shift > 49) return null;
    const byte = b[at++];
    n += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(byte & 0x80)) return { n, at };
  }
}

/**
 * Refuse a pack a host sent before the bundled Git reads it whole (it inflates every object to index the pack): each
 * object, and each delta's result, no larger than a file of the versions repository may be, all of them together no
 * more than the repository takes, and each inflated at most to the size its header gives, so a small pack that would
 * inflate to far more is refused unread.
 */
export function checkPack(pack: Uint8Array, limits: GitLimits = GIT_LIMITS): void {
  const b = Buffer.from(pack.buffer, pack.byteOffset, pack.byteLength);
  const bad = () => new GitError('unreachable', 'The host sent its branch in a form that cannot be read, so nothing was changed.');
  const big = () => new GitError('too-large', 'The host’s branch holds more than the app brings in, so nothing was changed.');
  if (b.byteLength < 32 || b.toString('latin1', 0, 4) !== 'PACK') throw bad();
  const version = b.readUInt32BE(4);
  if (version !== 2 && version !== 3) throw bad();
  const count = b.readUInt32BE(8);
  if (count > MAX_PACK_OBJECTS) throw big();
  const end = b.byteLength - 20;
  let at = 12;
  let total = 0;
  // Where each entry starts, and how deep a chain of deltas it ends.
  const starts = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    if (at >= end) throw bad();
    const start = at;
    let depth = 0;
    let byte = b[at++];
    const type = (byte >> 4) & 7;
    let size = byte & 15;
    let shift = 4;
    while (byte & 0x80) {
      if (at >= end || shift > 49) throw bad();
      byte = b[at++];
      size += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    }
    if (type === 6) {
      // A delta against an entry earlier in the pack, the distance back to its start in Git's own count (each byte
      // after the first adds one before it shifts): the start of an entry, never a place inside one.
      if (at >= end) throw bad();
      byte = b[at++];
      let distance = byte & 0x7f;
      while (byte & 0x80) {
        if (at >= end || distance > 2 ** 40) throw bad();
        byte = b[at++];
        distance = (distance + 1) * 128 + (byte & 0x7f);
      }
      const base = starts.get(start - distance);
      if (distance === 0 || base === undefined) throw bad();
      depth = base + 1;
      if (depth > MAX_DELTA_DEPTH) throw bad();
    } else if (type === 7) {
      at += 20;
      depth = 1;
    } else if (type < 1 || type > 4) throw bad();
    starts.set(start, depth);
    if (size > limits.maxBlobBytes) throw big();
    total += size;
    if (total > limits.maxTotalBytes) throw big();
    let out: { buffer: Buffer; engine: { bytesWritten: number } };
    try {
      out = inflateSync(b.subarray(at, end), { info: true, maxOutputLength: Math.max(1, size) }) as unknown as typeof out;
    } catch (e) {
      throw (e as { code?: string })?.code === 'ERR_BUFFER_TOO_LARGE' ? big() : bad();
    }
    if (out.buffer.byteLength !== size || out.engine.bytesWritten <= 0) throw bad();
    if (type >= 6) {
      // A delta starts with its base's size, then its result's.
      const base = varint(out.buffer, 0, out.buffer.byteLength);
      const result = base && varint(out.buffer, base.at, out.buffer.byteLength);
      if (!result) throw bad();
      if (result.n > limits.maxBlobBytes) throw big();
      total += result.n;
      if (total > limits.maxTotalBytes) throw big();
    }
    at += out.engine.bytesWritten;
  }
  // Nothing between the last entry and the checksum.
  if (at !== end) throw bad();
}

/** A failure of a fetch of a host's branch, in the app's words: nothing here was changed by it. */
function fetchFailure(e: unknown, signal: AbortSignal): GitError {
  if (signal.aborted) return new GitError('cancelled', 'Reading the host’s branch was stopped, so nothing was changed.');
  if (e instanceof GitError && ['conflict', 'too-large', 'invalid', 'corrupt', 'diverged', 'cancelled'].includes(e.code)) return e;
  const f = remoteFailure(e, { posted: false, signal });
  return f.code === 'failed' ? new GitError('failed', 'The host’s branch could not be read, so nothing was changed.') : f;
}

/**
 * The pack of the host's branch `t.ref`, which must be at `tip`, through Git's protocol version 0, asked for as the
 * least a host answers: its list of refs, then the one commit wanted, with nothing said to be had, so the host learns
 * nothing this computer holds (the project's saved versions, publications never sent) and sends the branch's whole
 * history. The credential only once the host asks for it, as a push gives it. A branch found elsewhere than `tip` (or
 * gone) is a `conflict`, with where it is.
 */
async function uploadPack(t: RemoteTarget, tip: Oid, signal: AbortSignal, opts: RemoteOptions): Promise<Buffer> {
  const http = remoteHttp(t.url, { ca: opts.ca, signal, auth: t.auth, service: 'git-upload-pack', maxBytes: MAX_FETCH_BYTES });
  const agent = `git/isomorphic-git@${git.version()}`;
  const read = async (reply: GitHttpResponse) => {
    const chunks: Uint8Array[] = [];
    for await (const c of reply.body ?? []) chunks.push(c);
    return Buffer.concat(chunks);
  };
  const failed = (status: number) => Object.assign(new Error('HTTP'), { code: 'HttpError', data: { statusCode: status } });
  const unreadable = () => new GitError('unreachable', 'The host answered as no Git host does, so its branch could not be read.');
  try {
    // The bytes as the host has them, never compressed on the way, which no Git reply is read as.
    const ask = {
      url: `${t.url}/info/refs?service=git-upload-pack`,
      method: 'GET',
      headers: { 'User-Agent': agent, 'Accept-Encoding': 'identity' }
    };
    let signed: Record<string, string> = {};
    let r = await http.request(ask);
    if (r.statusCode === 401 && t.auth) {
      await read(r);
      signed = { Authorization: basic(t.auth) };
      r = await http.request({ ...ask, headers: { ...ask.headers, ...signed } });
    }
    if (r.statusCode !== 200) throw failed(r.statusCode);
    let lines: Array<string | null>;
    try {
      lines = pktLines(await read(r));
    } catch {
      throw unreadable();
    }
    const listed = lines.filter((l): l is string => l !== null && !l.startsWith('# service='));
    const [first = '', caps = ''] = (listed[0] ?? '').split('\0');
    const refs = new Map<string, string>();
    for (const line of [first, ...listed.slice(1)]) {
      const [oid, name] = line.split(' ');
      if (oid && name && OID_RE.test(oid)) refs.set(name, oid);
    }
    const at = refs.get(t.ref) ?? null;
    if (at !== tip)
      throw new GitError('conflict', 'The branch at the host changed while it was being read, so nothing was changed. Check it again.', at);
    const offered = new Set(caps.split(' '));
    // Only what the host offers, `agent` too, as the protocol asks.
    const want = [
      ...['ofs-delta', 'no-progress'].filter((c) => offered.has(c)),
      ...([...offered].some((c) => c === 'agent' || c.startsWith('agent=')) ? [`agent=${agent}`] : [])
    ];
    const body = Buffer.concat([pkt(`want ${tip}${want.length ? ` ${want.join(' ')}` : ''}\n`), Buffer.from('0000'), pkt('done\n')]);
    const answer = await http.request({
      url: `${t.url}/git-upload-pack`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-git-upload-pack-request',
        Accept: 'application/x-git-upload-pack-result',
        'Accept-Encoding': 'identity',
        'User-Agent': agent,
        ...signed
      },
      body: [new Uint8Array(body)] as unknown as GitHttpRequest['body']
    });
    if (answer.statusCode !== 200) throw failed(answer.statusCode);
    const reply = await read(answer);
    // One line, NAK (nothing was said to be had), then the pack itself.
    const head = reply.subarray(0, 4).toString('latin1');
    const n = /^[0-9a-f]{4}$/i.test(head) ? parseInt(head, 16) : -1;
    if (n < 4 || reply.subarray(4, n).toString('latin1').replace(/\n$/, '') !== 'NAK') throw unreadable();
    return reply.subarray(n);
  } catch (e) {
    throw fetchFailure(e, signal);
  } finally {
    http.close();
  }
}

/**
 * Fetch the host's branch `t.ref`, which must be at `tip`, into a quarantine (uploadPack), and give it to `use`; the
 * quarantine is removed after, whatever happens. The pack is checked whole (its checksum, and checkPack) before the
 * bundled Git reads any of it.
 */
async function fetchHost<T>(
  t: RemoteTarget,
  tip: Oid,
  signal: AbortSignal,
  opts: RemoteOptions,
  use: (q: Quarantine) => Promise<T>
): Promise<T> {
  const pack = await uploadPack(t, tip, signal, opts);
  if (
    pack.byteLength < 32 ||
    !createHash('sha1')
      .update(pack.subarray(0, pack.byteLength - 20))
      .digest()
      .equals(pack.subarray(pack.byteLength - 20))
  )
    throw new GitError('unreachable', 'The host sent its branch in a form that cannot be read, so nothing was changed.');
  checkPack(pack);
  await sweepQuarantines();
  const gitdir = await nodeFs.mkdtemp(join(tmpdir(), `${QUARANTINE}${process.pid}-`));
  const fs: PromiseFsClient = { promises: nodeFs };
  try {
    const name = `pack-${pack.subarray(pack.byteLength - 20).toString('hex')}.pack`;
    try {
      await git.init({ fs, gitdir, bare: true });
      await nodeFs.writeFile(join(gitdir, 'objects', 'pack', name), pack);
      // The bundled Git joins its paths with forward slashes, on Windows too.
      const { oids } = await git.indexPack({ fs, dir: gitdir, gitdir, filepath: `objects/pack/${name}` });
      // Every object the pack holds, or the bundled Git passed over one it could not read (a delta it could not follow).
      if (oids.length !== pack.readUInt32BE(8))
        throw new GitError('unreachable', 'The host sent its branch in a form that cannot be read, so nothing was changed.');
    } catch (e) {
      if (e instanceof GitError) throw e;
      throw new GitError('unreachable', 'The host sent its branch in a form that cannot be read, so nothing was changed.');
    }
    if (signal.aborted) throw fetchFailure(null, signal);
    return await use({ fs, gitdir, cache: {} });
  } finally {
    await nodeFs.rm(gitdir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Remove the quarantines of processes that have exited (a publishing worker stopped mid-fetch has no `finally`): each
 * named for the process that made it, so a running one's is never touched.
 */
async function sweepQuarantines(): Promise<void> {
  const names = await nodeFs.readdir(tmpdir()).catch(() => [] as string[]);
  for (const name of names) {
    // Exactly as fetchHost names them (mkdtemp adds six characters), and a folder, never a link to one.
    const m = /^siteorigin-fetch-(\d+)-[A-Za-z0-9]{6}$/.exec(name);
    const pid = m ? Number(m[1]) : NaN;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue;
    const path = join(tmpdir(), name);
    if (!(await nodeFs.lstat(path).catch(() => null))?.isDirectory()) continue;
    await nodeFs.rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Whether process `pid` is running on this computer (one that cannot be signalled, another user's, counts as running). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/**
 * Whether the host's history from `tip` is publications, one after another, each with one parent, back to `local`,
 * the last publication here: made on another computer after this one, so the publication branch here can move to it.
 * None of them may be of a history published over (`foreign`), which is another's however it reads.
 */
async function publicationsAfter(q: Quarantine, tip: Oid, local: Oid, foreign: ReadonlySet<Oid>): Promise<boolean> {
  let oid = tip;
  for (let n = 0; n <= MAX_LINEAGE; n++) {
    if (oid === local) return n > 0;
    if (foreign.has(oid)) return false;
    const c = await git.readCommit({ fs: q.fs, gitdir: q.gitdir, oid, cache: q.cache }).catch(() => null);
    if (!c || c.commit.committer.email !== PUBLISH_EMAIL || c.commit.parent.length !== 1) return false;
    oid = c.commit.parent[0];
  }
  return false;
}

/** Whether object `oid` is in the repository: a loose one by its file alone, a packed one (a stock Git's) by reading it. */
async function holds(fs: PromiseFsClient, gitdir: string, oid: Oid, cache: object): Promise<boolean> {
  if (
    await fs.promises.lstat(join(gitdir, 'objects', oid.slice(0, 2), oid.slice(2))).then(
      () => true,
      () => false
    )
  )
    return true;
  return git.readObject({ fs, gitdir, oid, format: 'deflated', cache }).then(
    () => true,
    () => false
  );
}

/**
 * Every object of the host's history from `tip` that the versions repository (`fs`, `gitdir`) does not hold yet, read
 * from quarantine `q`: one held here has all it names here too (the repository's own rule), so the walk stops at it,
 * and says it is relied on. Each comes after everything it names, so an import stopped part way (the app quit) keeps
 * that rule, and the next brings in the rest. Each must be the type the commit or folder naming it says; a
 * submodule's commit, which no publication names, is never brought in.
 */
async function* missingObjects(
  q: Quarantine,
  fs: PromiseFsClient,
  gitdir: string,
  tip: Oid,
  cache: object
): AsyncGenerator<ImportedObject> {
  type Node = { oid: Oid; type: 'commit' | 'tree' | 'blob'; read?: true };
  const content = async (oid: Oid, type: Node['type']): Promise<Uint8Array> => {
    const found = await git.readObject({ fs: q.fs, gitdir: q.gitdir, oid, format: 'content', cache: q.cache }).catch(() => null);
    if (!found || found.type !== type || !(found.object instanceof Uint8Array))
      throw new GitError('unreachable', 'The host sent its branch with part of its history missing, so nothing was changed.');
    return found.object;
  };
  const seen = new Set<Oid>();
  const stack: Node[] = [{ oid: tip, type: 'commit' }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.read) {
      // Everything it names is here now. Read again, so a long history's waiting commits hold only their names.
      stack.pop();
      yield { oid: top.oid, type: top.type, object: await content(top.oid, top.type) };
      continue;
    }
    if (seen.has(top.oid)) {
      stack.pop();
      continue;
    }
    seen.add(top.oid);
    if (await holds(fs, gitdir, top.oid, cache)) {
      stack.pop();
      yield { oid: top.oid, held: true };
      continue;
    }
    await content(top.oid, top.type);
    top.read = true;
    const named: Node[] = [];
    if (top.type === 'commit') {
      const { commit } = await git.readCommit({ fs: q.fs, gitdir: q.gitdir, oid: top.oid, cache: q.cache });
      named.push({ oid: commit.tree, type: 'tree' }, ...commit.parent.map((p) => ({ oid: p, type: 'commit' as const })));
    } else if (top.type === 'tree') {
      for (const e of (await git.readTree({ fs: q.fs, gitdir: q.gitdir, oid: top.oid, cache: q.cache })).tree)
        if (e.type === 'tree' || e.type === 'blob') named.push({ oid: e.oid, type: e.type });
    }
    for (const n of named) if (!seen.has(n.oid)) stack.push(n);
  }
}

/**
 * The history from `tip`, read from quarantine `q` where the versions repository (`here`) lacks a commit: whether it
 * holds a saved version (SAVED_EMAIL), a host's branch pushed there from a project's versions by a stock Git, which
 * publishing over would make part of the publication's history; and the commits not here, which come here as another's
 * (ADOPTED_FILE). Every commit is looked at, here or not, since a commit made by hand on a saved version is no saved
 * version itself.
 */
async function adoptedHistory(q: Quarantine | null, here: Quarantine, tip: Oid): Promise<{ saved: boolean; brought: Oid[] }> {
  const seen = new Set<Oid>();
  const brought: Oid[] = [];
  const queue = [tip];
  const read = (s: Quarantine, oid: Oid) =>
    git.readCommit({ fs: s.fs, gitdir: s.gitdir, oid, cache: s.cache }).then(
      (r) => r.commit,
      () => null
    );
  while (queue.length) {
    const oid = queue.pop()!;
    if (seen.has(oid)) continue;
    seen.add(oid);
    if (seen.size > MAX_LINEAGE) throw new GitError('too-large', 'The host’s branch has too long a history to publish over.');
    let c = await read(here, oid);
    if (!c && q) {
      c = await read(q, oid);
      if (c) brought.push(oid);
    }
    if (!c) throw new GitError('unreachable', 'The host sent its branch with part of its history missing, so nothing was changed.');
    if (c.committer.email === SAVED_EMAIL) return { saved: true, brought };
    queue.push(...c.parent);
  }
  return { saved: false, brought };
}

/** A cancel token stopped with `signal`. */
const tokenOf = (signal: AbortSignal): CancelToken => ({
  get cancelled() {
    return signal.aborted;
  }
});

/** `v` as a commit's name, or throws `invalid`. */
function checkOid(v: unknown, what: string): Oid {
  if (typeof v !== 'string' || !OID_RE.test(v)) throw new GitError('invalid', `${what} needs the commit it is for.`);
  return v;
}

/**
 * Bring the publications the host's branch holds after the last one here into the versions repository (#3896), for
 * the publication branch to move to them: only while the host's branch is at `tip` and the publication branch here at
 * `local`, and only when every commit from `tip` back to `local` is a publication with one parent (`ahead`). Sends the
 * host nothing but the fetch, and moves no branch here: the caller moves the publication branch, from `local`.
 */
export async function pullRemote(
  repo: Pick<Repo, 'source' | 'exists' | 'importObjects' | 'readCommit'>,
  target: unknown,
  local: unknown,
  tip: unknown,
  signal: AbortSignal,
  opts: RemoteOptions = {}
): Promise<HostCommit> {
  const t = checkTarget(target);
  const from = checkOid(local, 'A pull');
  const to = checkOid(tip, 'A pull');
  const now = await remoteTip(t, signal, opts);
  if (now !== to)
    throw new GitError('conflict', 'The branch at the host changed since it was checked, so nothing was brought in. Check it again.', now);
  if (!(await repo.exists()))
    throw new GitError('conflict', 'This project has no publication for the host’s to follow, so nothing was brought in.', null);
  const { gitdir, files, tip: at } = await repo.source(PUBLISH_BRANCH);
  if (at !== from)
    throw new GitError(
      'conflict',
      'The publication here changed since the host was checked, so nothing was brought in. Check it again.',
      at
    );
  const view = readOnly(gitdir, files, t.ref);
  const cache = {};
  await checkLineage(view, gitdir, from, null, cache, new Set());
  const foreign = await foreignHistory(view, gitdir);
  if (foreign.has(to))
    throw new GitError(
      'diverged',
      'The branch at the host is at history that was published over, which is another’s, so nothing was brought in.',
      to
    );
  const notAfter = () =>
    new GitError(
      'diverged',
      'The branch at the host holds history of its own, not only publications that follow this project’s, so nothing was brought in.',
      to
    );
  // Brought in already by a pull stopped before the branch here moved: all it names is here too.
  if (await hasCommit(view, gitdir, to, cache)) {
    if (!(await publicationsAfter({ fs: view, gitdir, cache }, to, from, foreign))) throw notAfter();
  } else
    await fetchHost(t, to, signal, opts, async (q) => {
      if (!(await publicationsAfter(q, to, from, foreign))) throw notAfter();
      await repo.importObjects(missingObjects(q, view, gitdir, to, cache), tokenOf(signal));
    });
  return { commit: to, tree: (await repo.readCommit(to)).tree };
}

/**
 * Bring the host's branch, at `tip`, into the versions repository (#3896), for a publication to be made over it at the
 * author's word (commitPublication's `after`, adopted): the host's own history kept under the publication, nothing of
 * it lost or sent back. Refused (`invalid`) when that history holds a saved version, which would then be part of the
 * publication's. Only while the host's branch is at `tip`; moves no branch here, and makes the repository if the
 * project has none yet.
 */
export async function adoptRemote(
  repo: Pick<Repo, 'init' | 'source' | 'importObjects' | 'noteAdopted' | 'readCommit'>,
  target: unknown,
  tip: unknown,
  signal: AbortSignal,
  opts: RemoteOptions = {}
): Promise<HostCommit> {
  const t = checkTarget(target);
  const to = checkOid(tip, 'Publishing over the host’s branch');
  const now = await remoteTip(t, signal, opts);
  if (now !== to)
    throw new GitError(
      'conflict',
      'The branch at the host changed since it was checked, so nothing was published over it. Check it again.',
      now
    );
  await repo.init();
  const { gitdir, files } = await repo.source(PUBLISH_BRANCH);
  const view = readOnly(gitdir, files, t.ref);
  const cache = {};
  const here: Quarantine = { fs: view, gitdir, cache };
  const saved = () =>
    new GitError(
      'invalid',
      'The branch at the host holds a saved version of a project, so the website was not published over it. Publish to another branch.'
    );
  if (await hasCommit(view, gitdir, to, cache)) {
    if ((await adoptedHistory(null, here, to)).saved) throw saved();
  } else
    await fetchHost(t, to, signal, opts, async (q) => {
      const { saved: holdsSaved, brought } = await adoptedHistory(q, here, to);
      if (holdsSaved) throw saved();
      // Noted before any of it is here, so none of it is ever here unnoted (an import stopped part way included):
      // another's, never taken for the project's own. What was here already is the project's, or noted before.
      await repo.noteAdopted(brought, tokenOf(signal));
      await repo.importObjects(missingObjects(q, view, gitdir, to, cache), tokenOf(signal));
    });
  return { commit: to, tree: (await repo.readCommit(to)).tree };
}

/**
 * Push `commit`, the publication's branch's commit now, to the host's branch `target.ref`, only as a fast-forward of
 * where the host has it, only when every commit of the publication's history is a publication's (none of it another
 * history the host's branch could share), and only when nothing sent holds one of `secrets` or the token signed in
 * with. A host already there is sent nothing. A refusal the host reports after a branch of its moved meanwhile is told
 * apart from one of its own by looking at that branch again.
 */
export async function pushCommit(
  repo: Pick<Repo, 'source'>,
  target: unknown,
  commit: unknown,
  secrets: unknown,
  signal: AbortSignal,
  opts: RemoteOptions = {},
  over?: unknown
): Promise<PushReply> {
  const t = checkTarget(target);
  if (over !== undefined && (typeof over !== 'string' || !OID_RE.test(over)))
    throw new GitError('invalid', 'A push over the host’s branch needs the commit it was checked at.');
  const values = [...new Set([...checkSecrets(secrets), ...(t.auth ? [t.auth.password] : [])])];
  if (typeof commit !== 'string' || !OID_RE.test(commit)) throw new GitError('invalid', 'A push needs the commit to send.');
  const { gitdir, files, tip } = await repo.source(PUBLISH_BRANCH);
  if (tip !== commit)
    throw new GitError(
      'conflict',
      'That is not the publication last prepared, so it was not pushed. Prepare the publication again, then push it.',
      tip
    );
  let posted = false;
  let previous: Oid | null | undefined;
  let held = false;
  const http = remoteHttp(t.url, { ca: opts.ca, signal, auth: t.auth, posting: () => (posted = true) });
  const view = readOnly(gitdir, files, t.ref);
  // One cache of the bundled Git's for the whole push, so a packed history is read once, not once a commit.
  const cache = {};
  try {
    await git.push({
      fs: view,
      cache,
      http,
      gitdir,
      url: t.url,
      ref: commit,
      remoteRef: t.ref,
      remote: 'origin',
      corsProxy: '',
      force: false,
      ...signIn(t),
      onPrePush: async ({ localRef, remoteRef }) => {
        // The one push asked for, to the one branch: a host that lists a longer name the bundled Git took for it is not.
        if (localRef.oid !== commit || remoteRef.ref !== t.ref || !OID_RE.test(remoteRef.oid))
          throw new GitError('invalid', 'The host’s branches are not what a push to it needs.');
        previous = remoteRef.oid === NONE ? null : remoteRef.oid;
        held = previous === commit;
        if (held) return false;
        // Published over the host's own history (#3896): only while the host's branch is where the author saw it.
        if (over !== undefined && previous !== over)
          throw new GitError(
            'conflict',
            'The branch at the host changed since it was checked, so nothing was sent. Check it again.',
            previous
          );
        // The whole history, not only what is sent: a commit of another history the publication was made to follow
        // (the host's README, pointed at here by a stock Git) would otherwise be built on, its branch taken over. One the
        // author chose to publish over (BUILDS_ON) is where that history stops being looked at.
        const builtOver = new Set<Oid>();
        await checkLineage(view, gitdir, commit, null, cache, builtOver);
        // A branch at that very commit is published over only by the push the author asked for, to it: one prepared over
        // it for another branch, or another connection, is not theirs to take over unasked.
        // The same for a branch at any commit of a history published over, which is another's (foreignHistory).
        if (previous !== null && previous !== over && (builtOver.has(previous) || (await foreignHistory(view, gitdir)).has(previous)))
          throw new GitError(
            'diverged',
            'The branch at the host holds history of its own, which this project did not push, so nothing was sent and the branch was left as it is. Check the branch to publish over it.',
            previous
          );
        const sent = await checkLineage(view, gitdir, commit, previous, cache);
        if (await carriesSecret(view, gitdir, sent, previous, values, cache))
          throw new GitError(
            'invalid',
            'What would be sent holds one of your saved secrets or keys, in this publication or an earlier one still to be sent, so nothing was pushed. Take it out of the website, then prepare the publication again.'
          );
        return true;
      }
    });
    return { previous: previous ?? null, uploaded: true };
  } catch (e) {
    if (held && (e as { code?: string })?.code === 'UserCanceledError') return { previous: commit, uploaded: false };
    if ((e as { code?: string })?.code === 'GitPushError') {
      // The host's own report: it did not take this update. Its branch says whether another push moved it meanwhile:
      // to this very commit (published all the same), to one this publication follows or away (push again), or to one
      // of its own (diverged). Not to be read, or where it was, the refusal is the host's own.
      const now = await remoteTip(t, signal, opts).catch(() => undefined);
      if (now === commit) return { previous: previous ?? null, uploaded: true };
      if (now === undefined || now === (previous ?? null)) throw new GitError('rejected', 'The host refused the update to its branch.');
      if (now === null || (await follows(view, gitdir, commit, now, cache)))
        throw new GitError('conflict', 'The branch at the host changed while the push was sent, so it was not moved. Publish again.', now);
      throw new GitError(
        'diverged',
        'The branch at the host moved while the push was sent, to history of its own that this project did not push, so it was left as it is.',
        now
      );
    }
    throw remoteFailure(e, { posted, signal, previous });
  } finally {
    http.close();
  }
}
