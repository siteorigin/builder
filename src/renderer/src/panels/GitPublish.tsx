import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { CircleCheck, ExternalLink, GitBranch, RefreshCw } from 'lucide-react';
import {
  authorEmailProblem,
  authorNameProblem,
  DEFAULT_PUBLISH_BRANCH,
  isSharedBranch,
  publishBranchProblem,
  type GitPublicationAuthor,
  type GitRemote,
  type GitRemoteCheckResult,
  type GitRemoteFailure,
  type GitRemoteRelation
} from '@shared/git-publish';
import { runsOnNode } from '@shared/deploy-target';
import type { CloudHostingProviderId } from '@shared/hosting';
import { api, confirmDialog, confirmRemembering, getState, useStore, withdrawConfirm } from '../store';
import { ignoreHeldKey, Spinner, SwitchRow } from '../components/ui';
import { nextScheduledTime } from '@shared/generation-day';
import { DEPLOY_HOOK_SECRET, SCHEDULED_WORKFLOW, isGitHubRepository } from '@shared/scheduled-publish';
import { settleEdits } from '../lib/leave';
import { afterEditsSettle } from '../lib/pending';
import { noteSitePublished } from './FirstSteps';
import { Disclosure } from '../components/Disclosure';
import { HostBlocked, HostHead, HostLink, HostProblem, HostStatus, refusedStatus, TOKEN_KEPT } from './HostPanelParts';

/** What the Git repository section is doing: connecting, asking the host, publishing, pulling (#3896), disconnecting, or saving who publishes. */
export type GitBusy = 'connect' | 'check' | 'publish' | 'pull' | 'disconnect' | 'author' | 'scheduled';

/**
 * The hosts that can build the website from the repository and publish it on every push (#2662), each with the page
 * that imports a repository.
 */
export const GIT_HOSTS: ReadonlyArray<{ name: string; url: string; provider: CloudHostingProviderId }> = [
  { name: 'Cloudflare', url: 'https://dash.cloudflare.com/?to=/:account/workers-and-pages', provider: 'cloudflare' },
  { name: 'Netlify', url: 'https://app.netlify.com/start', provider: 'netlify' },
  { name: 'Vercel', url: 'https://vercel.com/new', provider: 'vercel' }
];

/**
 * What can be done about a branch that went on without this project (#3896), from the check or the push that found it,
 * for the connection it was found through: bring in the pushes made elsewhere (`pull`, from the publication `local`
 * here to the host's `tip`), or publish over the host's own history (`over`, at its `tip`).
 */
export type BranchAction =
  | { kind: 'pull'; bindingId: string; local: string; tip: string }
  | { kind: 'over'; bindingId: string; tip: string; host?: (typeof GIT_HOSTS)[number]['provider'] };

/** What a push, a pull or a check was asked to do, so Try again asks for it once more (#4625). */
type Retry =
  | { kind: 'publish'; host?: (typeof GIT_HOSTS)[number]['provider']; over?: { bindingId: string; tip: string } }
  | { kind: 'pull'; action: Extract<BranchAction, { kind: 'pull' }> }
  | { kind: 'check' };

/**
 * What can be done about a failure (#4625), for connection `bindingId`: ask the host what the branch holds (`check`: a
 * push whose outcome is unknown, or a branch that moved), do again what a host out of reach, out of time, or a branch
 * another Git held stopped (`retry`), or push to another branch (`branch`: the host refused the update).
 */
type Recover = { bindingId: string } & ({ kind: 'check' } | { kind: 'retry'; run: Retry } | { kind: 'branch' });

/** Failures that doing it again may get past: the host out of reach or out of time, or a branch another Git held. */
const TRANSIENT: ReadonlySet<string> = new Set(['unreachable', 'timeout', 'locked']);

/** Said of a branch the host refused to move (#4625): the usual reasons, and what to do. */
const REJECTED_DETAIL = (branch: string) =>
  `Hosts refuse a push when “${branch}” is protected (it takes changes only through pull requests, or only from some people) or when a hook on the repository turns it down. Push to another branch, or allow pushes to this one at the host.`;

/**
 * A failure as the section says it (#4625), with what can be done about it, for the connection `shown`: `retry` is what
 * Try again asks for. Nothing a failure says names a credential: the main process takes them out first.
 */
function failed(r: GitRemoteFailure, shown: Pick<GitRemote, 'bindingId' | 'branch'>, retry: Retry): Outcome {
  const { bindingId } = shown;
  if (r.code === 'outcome-unknown')
    return {
      tone: 'danger',
      message: r.message,
      detail: 'Check the branch to see whether it arrived.',
      recover: { bindingId, kind: 'check' }
    };
  if (r.code === 'conflict')
    return {
      tone: 'danger',
      message: r.message,
      detail: 'Check the branch again to see what it holds now.',
      recover: { bindingId, kind: 'check' }
    };
  if (r.code === 'rejected')
    return { tone: 'danger', message: r.message, detail: REJECTED_DETAIL(shown.branch), recover: { bindingId, kind: 'branch' } };
  if (TRANSIENT.has(r.code)) return { tone: 'danger', message: r.message, recover: { bindingId, kind: 'retry', run: retry } };
  return { tone: 'danger', message: r.message };
}

/** The choice about the branch that a Try again makes again (publishing over a commit, or pulling), if any. */
function retriedChoice(recover: Extract<Recover, { kind: 'retry' }>): BranchAction | undefined {
  const run = recover.run;
  if (run.kind === 'pull') return run.action;
  if (run.kind === 'publish' && run.over) return { kind: 'over', bindingId: run.over.bindingId, tip: run.over.tip };
  return undefined;
}

/**
 * What the last action came to: news (`info`), a success, or a failure, said in the section, with what can be done next.
 * `quiet`: only announced, where the panel already shows it (connected, say).
 */
type Outcome = {
  tone: 'ok' | 'info' | 'danger';
  message: string;
  detail?: string;
  action?: BranchAction;
  /** A failure's way on (#4625): drawn with it, in place of the section's own actions. */
  recover?: Recover;
  quiet?: boolean;
  /** A first push: what to do next is importing the repository at a host, not pushing again. */
  next?: 'import';
  /**
   * Said of what a check of the branch found (branchSeen), or of a check that failed (`failed`): a later check, in the
   * background too (#4622), may say something else in its place, and says nothing when it found what is said already.
   */
  check?: string;
};

/** How often what the branch holds is asked again while Git Publish is on show (#4622). */
const BRANCH_POLL_MS = 60_000;
/** The least time between two checks of the branch taken in the background: a burst of focus asks once. */
const BRANCH_POLL_GAP_MS = 5_000;
/** Work that finds out what the branch holds, or moves it: a check in the background held back by it isn't owed after. */
const BRANCH_WORK: ReadonlySet<GitBusy> = new Set(['check', 'publish', 'pull', 'connect']);

const shortCommit = (oid: string) => oid.slice(0, 7);

/** When the host last took a publication: the time today, or the date and time on an earlier day. */
function takenAt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today at ${time}`
    : `on ${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} at ${time}`;
}

/** What the host's branch holds, in the author's words, and what publishing would do to it (#2289). */
export function relationText(relation: GitRemoteRelation, branch: string, tip: string | null): Outcome {
  switch (relation) {
    case 'absent':
      return { tone: 'info', message: `The branch “${branch}” isn’t in the repository yet. Pushing makes it.` };
    case 'current':
      return {
        tone: 'ok',
        message: `The branch “${branch}” holds this project’s latest push${tip ? ` (${shortCommit(tip)})` : ''}.`,
        detail: 'Edits made since go out the next time you push.'
      };
    case 'behind':
      return { tone: 'info', message: `The branch “${branch}” holds an earlier push of this project. Pushing moves it forward.` };
    case 'ahead':
      return {
        tone: 'info',
        message: `Another computer has pushed to “${branch}”${tip ? ` (now at ${shortCommit(tip)})` : ''} since this one did.`,
        detail:
          'Pull brings those commits into this project’s history without changing your pages, so your next push builds on them. Push sends your website as it is now, and keeps those commits beneath it in the branch’s history.'
      };
    case 'diverged':
      return {
        tone: 'danger',
        message: `The branch “${branch}” holds history this project didn’t push, so pushing leaves it as it is.`,
        detail: tip
          ? `Choose another branch that is empty or holds only this project’s pushes, such as gh-pages, or publish over this one: its files are replaced by your website, and its earlier commits (to ${shortCommit(tip)}) are kept beneath.`
          : 'Choose another branch that is empty or holds only this project’s pushes, such as gh-pages.'
      };
  }
}

/** The question a push asks before it writes anything (#4623): taken back unanswered once it no longer applies. */
const CONFIRM_KEY = 'git-publish-confirm';

/** What a check found, for which opening, connection and branch (#4622): the same answer again is no news. */
function branchSeen(
  opening: string | undefined,
  remote: Pick<GitRemote, 'bindingId' | 'branch'>,
  r: { relation: GitRemoteRelation; tip: string | null; local?: string | null }
): string {
  return JSON.stringify([opening ?? null, remote.bindingId, remote.branch, r.relation, r.tip, r.local ?? null]);
}

/** Whether two choices about a branch are the same: the same kind, for the same connection, at the same commits. */
function sameChoice(a: BranchAction, b: BranchAction): boolean {
  return (
    a.kind === b.kind && a.bindingId === b.bindingId && a.tip === b.tip && (a.kind !== 'pull' || (b.kind === 'pull' && a.local === b.local))
  );
}

/**
 * Where the yes to pushing to a shared branch is kept (#4623): this project, in this folder, publishing to this repository's
 * branch. Another repository, or another copy of the project, asks again; connecting again to the same one does not.
 */
export function sharedBranchKey(projectId: string, dir: string, remote: Pick<GitRemote, 'url' | 'branch'>): string {
  return `git-shared-branch-ok:${JSON.stringify([projectId, dir, remote.url, remote.branch])}`;
}
/** The open project's key for `remote`, or null when no project is open. */
function openSharedBranchKey(remote: GitRemote): string | null {
  const snap = getState().snapshot;
  return snap ? sharedBranchKey(snap.state.manifest.projectId, snap.dir, remote) : null;
}
function sharedBranchRemembered(k: string | null): boolean {
  try {
    return !!k && localStorage.getItem(k) === '1';
  } catch {
    // Not readable: asked each time.
    return false;
  }
}
function rememberSharedBranch(k: string | null) {
  try {
    if (k) localStorage.setItem(k, '1');
  } catch {
    // Not kept: asked again next time.
  }
}

/** What the check before a push came to (#4623): go ahead (over the host's `over`, with a yes to a shared branch), stay as it was, or say this. */
type Consent =
  | { kind: 'go'; over?: string; shared: boolean }
  | { kind: 'cancel' }
  | { kind: 'said'; outcome: Outcome }
  | { kind: 'failed'; outcome: Outcome }
  | { kind: 'refused' };

/** What can be done about the branch a check found (#3896), for connection `bindingId`, or nothing. */
export function branchAction(
  bindingId: string,
  relation: GitRemoteRelation,
  tip: string | null,
  local: string | null
): BranchAction | undefined {
  if (relation === 'ahead' && tip && local) return { kind: 'pull', bindingId, local, tip };
  if (relation === 'diverged' && tip) return { kind: 'over', bindingId, tip };
  return undefined;
}

/**
 * Publishing to a Git repository in the Export dialog (#2289): the website, as a SvelteKit project, pushed over HTTPS to
 * a branch of a repository the author names (`siteorigin-publish` unless they choose `main`, `gh-pages` or another),
 * for a host that builds from it. A branch is only ever moved forward, from nothing or from this project's own
 * publications: one with any other history is left as it is, and the section says so before and when publishing.
 * The token goes to the main process once, to connect, and is never shown or sent back. One of Publish to web's
 * destinations, beside the hosts.
 */
export function GitPublish({
  workspaceKey,
  readOnly,
  blocked,
  otherBusy,
  busy,
  onBusy,
  stopper,
  shown: panelShown = true,
  onConnected
}: {
  workspaceKey: string | undefined;
  readOnly: boolean;
  blocked: boolean;
  otherBusy: boolean;
  busy: GitBusy | null;
  onBusy: (b: GitBusy | null) => void;
  /** Set to how a publish is stopped, for the dialog's Escape. */ stopper?: MutableRefObject<(() => void) | null>;
  /** On show: chosen as the destination, on the tab that is open. What the branch holds is checked again meanwhile (#4622). */ shown?: boolean;
  /** Told whether a repository is connected, once that is read: Publish to web opens on it for a project that publishes there. */ onConnected?: (
    connected: boolean
  ) => void;
}) {
  const bodyId = useId();
  const formId = useId();
  // Read as the dialog opens, shown or not, so the dialog knows whether this project publishes to a repository; kept
  // from then on, so switching destinations never loses what is being typed.
  const open = true;
  // What the host said when connecting failed: under the address or the sign-in when it is about one of them, else beside
  // Test and connect (`form`: the host couldn't be reached, say), with the fields left as they are.
  const [connectProblem, setConnectProblem] = useState<{ field: 'url' | 'token' | 'form'; message: string } | null>(null);
  // Branch and author, folded under the connection's own fields.
  const [moreOpen, setMoreOpen] = useState(false);
  // undefined: not read yet; null: not connected.
  const [remote, setRemote] = useState<GitRemote | null | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [url, setUrl] = useState('');
  // Empty: chosen on connecting (#2662), the host's default branch for an empty repository.
  const [branch, setBranch] = useState('');
  // Who publishes (#2662): undefined until read, null until the user says; the form's fields, and whether it is open.
  const [author, setAuthor] = useState<GitPublicationAuthor | null | undefined>(undefined);
  // A site with a server is built by the host with that host's own build tools (#3820): importing it pushes them first.
  const server = useStore((s) => (s.snapshot ? runsOnNode(s.snapshot.state.site) : false));
  // Whether a scheduled entry is waiting for its time (#5510): the switch that publishes them from the repository is
  // offered then, and kept while it is on, so it can be turned off once none is.
  const waitingEntries = useStore((s) => (s.snapshot ? nextScheduledTime(s.snapshot.state) !== undefined : false));
  // The host a push is for, while Push and import runs.
  const [importing, setImporting] = useState<(typeof GIT_HOSTS)[number] | null>(null);
  // A push checking the branch again and asking about it before it writes anything (#4623).
  const [asking, setAsking] = useState(false);
  const [authorName, setAuthorName] = useState('');
  const [authorEmail, setAuthorEmail] = useState('');
  const [editingAuthor, setEditingAuthor] = useState(false);
  const [authorTried, setAuthorTried] = useState(false);
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [tried, setTried] = useState(false);
  // Another branch of the connected repository being chosen (null: not), signed in to with the token kept for it.
  const [branchEdit, setBranchEdit] = useState<string | null>(null);
  const [branchEditProblem, setBranchEditProblem] = useState('');
  // The saved sign-in the repository refused (a token that expired or was deleted), as a check, push or pull found: said
  // in the head, with Replace token, which keeps the connection, its branch and its last push. `replacing`: its form is open.
  const [refusedSaved, setRefusedSaved] = useState(false);
  const [replacing, setReplacing] = useState(false);
  // What replacing it said, and which field it is about (`both`: the host refused the pair; none: anything else).
  const [replaceProblem, setReplaceProblem] = useState<{ field: 'user' | 'token' | 'both' | null; message: string } | null>(null);
  // A branch the author asked for when the refusal was found: offered again once the token is replaced.
  const [retryBranch, setRetryBranch] = useState<string | null>(null);
  // Build it at Cloudflare, Netlify or Vercel: opened for the author after a first push, as importing is what comes next.
  const [hostsOpen, setHostsOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  // The control that opened the branch field (Change branch, or Choose another branch): focus goes back to it on Cancel.
  const branchOpener = useRef<string | null>(null);
  // The publish under way, each its own: whether the author asked to stop it (one whose edits are still being saved is
  // then never asked for, even once another has started), whether it was asked of the main process, and how one still
  // waiting on its edits is ended at once.
  const attempt = useRef<{ stopped: boolean; asked: boolean; checking: boolean; end: () => void } | null>(null);
  // Whether the section is still there: a push whose check of the branch comes back once it is gone asks nothing (#4623).
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  // An answer for a project no longer open is never shown.
  const key = useRef(workspaceKey);
  key.current = workspaceKey;
  const asked = useRef(0);
  // The connection couldn't be read: the dialog is not told there is none.
  const unread = useRef(false);
  const load = async (opening = workspaceKey) => {
    const n = ++asked.current;
    const r = await api.project.gitRemoteStatus().catch(() => null);
    if (key.current !== opening || n !== asked.current) return;
    // Only an answer shaped as one is shown: anything else is no connection the section can name.
    if (r?.ok === true && (r.remote === null || typeof r.remote?.bindingId === 'string')) {
      unread.current = false;
      setRemote(r.remote);
    } else {
      unread.current = true;
      setRemote(null);
      if (r?.ok === false && typeof r.message === 'string') setOutcome({ tone: 'danger', message: r.message });
    }
  };
  // Work the author started (#4622): each start is counted, so a check taken in the background before it says nothing
  // after it. Connecting or disconnecting also lets a read of the connection under way go. Work on the branch (BRANCH_WORK)
  // is news of it: its end counts as a check for the poll's gap, and a check held back by it isn't owed after it.
  const started = useRef(0);
  // The control that started the work under way, or the last: the author on it when a failure is said is still with it.
  const workOpener = useRef<HTMLElement | null>(null);
  const lastCheck = useRef(0);
  const working = useRef<GitBusy | null>(null);
  // A check in the background held back by other work or an open editor: taken as soon as it can be, gap or not.
  const owed = useRef(false);
  const setBusy = (b: GitBusy | null) => {
    if (b) {
      // What started it (#4625): the author still on it when the work ends is still with the work.
      const at = document.activeElement;
      workOpener.current = at instanceof HTMLElement && section.current?.contains(at) ? at : null;
      started.current++;
      if (b === 'connect' || b === 'disconnect') asked.current++;
      if (BRANCH_WORK.has(b)) {
        owed.current = false;
        branchWork.current++;
      }
      setPollProblem(null);
    } else if (working.current && BRANCH_WORK.has(working.current)) lastCheck.current = Date.now();
    working.current = b;
    onBusy(b);
  };
  // The check of the branch in the background under way (#4622), if any: one at a time, until its answer comes. Each
  // showing of the panel, and each start of work on the branch, is counted, to tell an answer let go for news of the
  // branch from one let go for anything else.
  const polling = useRef(0);
  const polls = useRef(0);
  const showing = useRef(0);
  const branchWork = useRef(0);
  // Said quietly when a check in the background couldn't reach the host: what was said before stays.
  const [pollProblem, setPollProblem] = useState<string | null>(null);
  // Read once for the card: a fold and reopen keeps what is being typed, and a save made meanwhile wins over the read.
  const authorAsked = useRef(0);
  const loadAuthor = async () => {
    const n = ++authorAsked.current;
    const r = await api.project.gitPublicationAuthor().catch(() => null);
    if (n !== authorAsked.current) return;
    if (!r?.ok) return setAuthor(null);
    setAuthor(r.saved);
    // The form starts from what is saved, or else from the user's own Git settings.
    setAuthorName(r.saved?.name ?? r.suggested.name ?? '');
    setAuthorEmail(r.saved?.email ?? r.suggested.email ?? '');
  };
  // Read again each time the section opens; what the last action said stays, folded or not, for this opening.
  useEffect(() => {
    setRemote(undefined);
    if (open) void load();
  }, [open, workspaceKey]);
  useEffect(() => {
    if (open && author === undefined) void loadAuthor();
  }, [open]);
  const told = useRef(onConnected);
  told.current = onConnected;
  useEffect(() => {
    if (remote) unread.current = false;
    if (remote !== undefined && !unread.current) told.current?.(!!remote);
  }, [remote]);
  const anyBusy = otherBusy || !!busy;
  // Where focus goes once the work ends, when what had it went with the work (the form that connected, say): what to do
  // next. A result is announced where it is said, and never takes the focus from a button that is still there.
  const focusAfter = useRef<string | null>(null);
  // Set with focusAfter for a failure the author moved away from (#4625): it takes the focus only if what they moved to
  // went with what changed, so their focus is never lost and never taken.
  const focusIfLost = useRef<string | null>(null);
  useEffect(() => {
    if (busy || !focusAfter.current) return;
    const id = focusAfter.current;
    // Only for the request it was set with: one made since, for other work, moves the focus as ever.
    const onlyIfLost = focusIfLost.current === id;
    focusAfter.current = null;
    focusIfLost.current = null;
    // The control asked for, or else the next one there, when what the work found took it away (Push, once the branch
    // turned out to hold history of its own, say). Only for someone who stayed with the work: focus taken elsewhere stays.
    const next = [id, ...['push', 'choose-branch', 'pull', 'retry', 'replace', 'check'].map((n) => `${formId}-${n}`)];
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && (onlyIfLost || !section.current?.contains(at))) return;
      next
        .map((n) => document.getElementById(n))
        .find(Boolean)
        ?.focus();
    });
  }, [busy, remote, branchEdit, editingAuthor, outcome, refusedSaved, replacing]);
  /** Focus whose control went with the work it started (a choice's own Push, say) waits on Stop meanwhile. */
  const holdOnStop = () =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body) document.getElementById(`${formId}-stop`)?.focus();
    });
  // Another connection, or none: what was found of the one before's sign-in goes with it.
  useEffect(() => {
    setRefusedSaved(false);
    setReplacing(false);
    setReplaceProblem(null);
    setRetryBranch(null);
    setHostsOpen(false);
  }, [remote?.bindingId]);
  const say = (o: Outcome | null) => setOutcome(o);
  const branchProblem = branch ? publishBranchProblem(branch) : null;
  const authorProblem = authorNameProblem(authorName) ?? authorEmailProblem(authorEmail);
  const askingAuthor = author === null || editingAuthor;
  // An editor that is open (another branch, the author, a new token) has the panel's next action alone.
  const editorOpen = branchEdit !== null || askingAuthor || replacing;
  /**
   * The repository refused the saved sign-in: said by the head and the block under it, not as a failure of its own.
   * Found by the author's own work, the block has the focus once the work ends, so it is read out with its way on (#4625).
   */
  const refusedFound = () => {
    focusAfter.current = `${formId}-refused`;
    focusIfLost.current = withTheWork() ? null : focusAfter.current;
    setRefusedSaved(true);
    say(null);
  };
  /** A failure of the author's own work, said with its way on, and focused once the work ends so it is read out (#4625). */
  const fail = (o: Outcome) => {
    // Focus taken elsewhere stays there, unless what it was on went with what changed.
    focusAfter.current = `${formId}-outcome`;
    focusIfLost.current = withTheWork() ? null : focusAfter.current;
    say(o);
  };
  /**
   * Whether the author is still with the work that ended: focus on nothing, on Stop, on the control that started it, or
   * on what the last work said. Focus taken to anything else (the hosts' links, say) is left where it is.
   */
  const withTheWork = () => {
    const at = document.activeElement;
    if (!at || at === document.body || at === workOpener.current) return true;
    return ['stop', 'outcome', 'refused'].some((n) => at.id === `${formId}-${n}`);
  };

  const saveAuthor = async (e: FormEvent) => {
    e.preventDefault();
    setAuthorTried(true);
    if (anyBusy || authorProblem) return;
    authorAsked.current++;
    setBusy('author');
    try {
      const r = await api.project.gitSetPublicationAuthor({ name: authorName.trim(), email: authorEmail.trim() });
      if (r.ok) {
        setAuthor(r.author);
        setEditingAuthor(false);
        setAuthorTried(false);
        focusAfter.current = `${formId}-push`;
        say({ tone: 'ok', message: `Commits are now by ${r.author.name} <${r.author.email}>.` });
      } else say({ tone: 'danger', message: r.message });
    } catch {
      say({ tone: 'danger', message: 'Who you push as could not be saved.' });
    } finally {
      setBusy(null);
    }
  };
  /** Close the author's fields unchanged, back to the line with its Change. */
  const cancelAuthor = () => {
    if (!author) return;
    setEditingAuthor(false);
    setAuthorTried(false);
    setAuthorName(author.name);
    setAuthorEmail(author.email);
    focusAfter.current = `${formId}-change-author`;
  };
  const missing = !url.trim()
    ? 'Give the repository’s https:// address.'
    : !username.trim()
      ? 'Give the user name to sign in with.'
      : !token.trim()
        ? 'Give an access token that can push to the repository.'
        : null;
  // The field a missing value is about: said under the fields and tied to that one.
  const missingField = !url.trim() ? 'url' : !username.trim() ? 'user' : !token.trim() ? 'token' : null;
  const formProblem = branchProblem ?? missing;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    // Who publishes, new or being changed, is saved with the connection: checked once the connection's own fields are
    // complete, one thing at a time, its fold opened on a problem.
    const authorPending = author === null || editingAuthor;
    // What is missing or wrong is focused where it is, opening the fold it is in.
    const focus = (field: string) => requestAnimationFrame(() => document.getElementById(`${formId}-${field}`)?.focus());
    if (branchProblem) (setMoreOpen(true), focus('branch'));
    else if (missingField) focus(missingField);
    if (anyBusy || readOnly || formProblem) return;
    if (authorPending) setAuthorTried(true);
    if (authorPending && authorProblem) {
      setMoreOpen(true);
      focus(authorNameProblem(authorName) ? 'author-name' : 'author-email');
      return;
    }
    const opening = workspaceKey;
    let checkNext: GitRemote | null = null;
    setBusy('connect');
    try {
      const r = await api.project.gitRemoteConnect({ url: url.trim(), username: username.trim(), token, ...(branch ? { branch } : {}) });
      if (key.current !== opening) return;
      // Said at the field it is about from here: a field emptied to type it again isn't called missing meanwhile.
      if (!r.ok) setTried(false);
      if (r.ok) {
        // Who publishes is kept once the repository took the sign-in, never for a connection that was refused. The name
        // and email it suggests (from the user's own Git settings) are kept too, so Publish is not held back by a form the
        // author never saw. One that can't be kept is asked for again on the connected panel.
        let authorFailed: Outcome | null = null;
        if (authorPending) {
          authorAsked.current++;
          const a = await api.project.gitSetPublicationAuthor({ name: authorName.trim(), email: authorEmail.trim() }).catch(() => null);
          if (a?.ok) {
            setAuthor(a.author);
            setEditingAuthor(false);
            setAuthorTried(false);
          } else authorFailed = { tone: 'danger', message: a && !a.ok ? a.message : 'Who you push as could not be saved.' };
        }
        if (key.current !== opening) return;
        setRemote(r.remote);
        // Kept by the main process alone from now on.
        setToken('');
        setTried(false);
        setConnectProblem(null);
        focusAfter.current = authorFailed ? `${formId}-author-name` : `${formId}-push`;
        // The head now says it is connected: this is only announced.
        say(
          authorFailed ?? {
            tone: 'ok',
            quiet: true,
            message: `Connected. Pushing sends the website’s source to the branch “${r.remote?.branch ?? branch}”.`
          }
        );
        // What the branch holds is known before the first push is offered: one with history of its own says so now.
        if (!authorFailed && r.remote) checkNext = r.remote;
      } else if (r.code === 'auth-rejected') {
        // A refused sign-in is said under the user name and token, both marked, with focus on the token to paste it again.
        setConnectProblem({
          field: 'token',
          message: 'The repository refused this sign-in. Check the user name, and that the token hasn’t expired and can push to it.'
        });
        requestAnimationFrame(() => document.getElementById(`${formId}-token`)?.focus());
      } else if (r.code === 'invalid' || r.code === 'not-found' || r.code === 'redirect-refused') {
        // About the address: said under it, with focus there.
        setConnectProblem({ field: 'url', message: r.message });
        requestAnimationFrame(() => document.getElementById(`${formId}-url`)?.focus());
      } else {
        // The host couldn't be reached, or stopped answering: nothing about a field is wrong, so it is said beside Test and
        // connect, which is what to do again.
        setConnectProblem({ field: 'form', message: r.message });
        requestAnimationFrame(() => document.getElementById(`${formId}-connect`)?.focus());
      }
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The repository could not be connected.' });
    } finally {
      setBusy(null);
    }
    if (checkNext && key.current === opening) void runCheck(checkNext, opening, true);
  };

  const check = () => {
    if (anyBusy || !remote || editorOpen) return;
    void runCheck(remote, workspaceKey);
  };
  /**
   * Ask the host what the branch of connection `shown` holds: from Check, or (`connected`) just after connecting to it,
   * when only a branch that needs a choice (history of its own, or newer pushes) is worth saying more than Connected.
   */
  const runCheck = async (shown: GitRemote, opening: string | undefined, connected = false) => {
    // Check is drawn with what it found (beside a choice, or the refusal): focus stays on it there. Push, which a branch
    // with history of its own takes away, hands it on to what is offered instead.
    const at = document.activeElement?.id;
    if (!focusAfter.current && (at === `${formId}-check` || at === `${formId}-push`)) focusAfter.current = at;
    setBusy('check');
    try {
      const r: GitRemoteCheckResult = await api.project.gitRemoteCheck(shown.bindingId);
      if (key.current !== opening) return;
      if (r.ok) {
        setRefusedSaved(false);
        const action = branchAction(shown.bindingId, r.relation, r.tip, r.local ?? null);
        if (!connected || action)
          say({ ...relationText(r.relation, shown.branch, r.tip), ...(action ? { action } : {}), check: branchSeen(opening, shown, r) });
      } else if (r.code === 'auth-rejected') refusedFound();
      else fail({ ...failed(r, shown, { kind: 'check' }), check: 'failed' });
      if (!r.ok && r.code === 'not-bound') void load(opening);
    } catch {
      if (key.current === opening) fail({ tone: 'danger', message: 'The repository could not be checked.', check: 'failed' });
    } finally {
      setBusy(null);
    }
  };

  // What a check in the background reads as it is asked and as its answer comes: the panel as last drawn.
  const latest = useRef({ remote, anyBusy, editorOpen, refusedSaved, outcome, panelShown, workspaceKey });
  latest.current = { remote, anyBusy, editorOpen, refusedSaved, outcome, panelShown, workspaceKey };
  /**
   * Ask again, in the background, what the branch holds (#4622): on show, on the window's focus, and every
   * BRANCH_POLL_MS while Git Publish is on show, so a branch another computer moved is known before a push is built.
   * Never while anything else is at work, an editor is open or the saved sign-in was refused, never two at once, and
   * never sooner than BRANCH_POLL_GAP_MS after the last check. Nothing is shown busy and nothing is disabled: what was
   * said stays until the answer differs. An answer for another project, connection or branch, or one asked before work
   * the author started since, is let go. It only reads: the main process sends and writes nothing for it.
   */
  const poll = (owing = false) => {
    const at = latest.current;
    const shown = at.remote;
    if (!at.panelShown || !shown || at.refusedSaved || polling.current) return;
    if (document.hidden || (!owing && Date.now() - lastCheck.current < BRANCH_POLL_GAP_MS)) return;
    if (at.anyBusy || at.editorOpen || attempt.current) {
      // Owed once it ends, unless that work finds out what the branch holds itself.
      if (!working.current || !BRANCH_WORK.has(working.current)) owed.current = true;
      return;
    }
    owed.current = false;
    lastCheck.current = Date.now();
    const id = ++polls.current;
    polling.current = id;
    const opening = at.workspaceKey;
    const before = started.current;
    const branchWorkBefore = branchWork.current;
    const shownAs = showing.current;
    // Still the question on show: the same showing, opening, connection and branch, with nothing started and no editor
    // opened since.
    const current = () => {
      const now = latest.current;
      return (
        polling.current === id &&
        live.current &&
        now.panelShown &&
        showing.current === shownAs &&
        key.current === opening &&
        started.current === before &&
        now.remote?.bindingId === shown.bindingId &&
        now.remote.branch === shown.branch &&
        !now.anyBusy &&
        !now.editorOpen
      );
    };
    // Let go for a reason that isn't news of the branch (shown again since, or work that didn't look at it): asked again.
    let askAgain = false;
    void api.project
      .gitRemoteCheck(shown.bindingId, { background: true })
      .catch((): GitRemoteCheckResult => ({ ok: false, code: 'failed', message: 'The repository could not be checked.' }))
      .then((r) => {
        if (!current()) {
          askAgain = showing.current !== shownAs || (started.current !== before && branchWork.current === branchWorkBefore);
          return;
        }
        const said = latest.current.outcome;
        if (r.ok) {
          setPollProblem(null);
          const found = branchSeen(opening, shown, r);
          // Said already: nothing changes on screen, and nothing is announced again.
          if (said?.check === found) return;
          const action = branchAction(shown.bindingId, r.relation, r.tip, r.local ?? null);
          // The same choice offered already (by a push that found it, with the host it was for): it stays as it is. So does
          // a failure whose Try again is that choice made already (publishing over this commit, or pulling these): #4625.
          if (action && said?.action && sameChoice(action, said.action)) return;
          const retried = said?.recover?.kind === 'retry' ? retriedChoice(said.recover) : undefined;
          if (action && retried && sameChoice(action, retried)) return;
          // In place of what a check said, or a choice the branch has moved on from; a push's or a pull's own result, or a
          // failure to act on, stays unless the branch now needs a choice.
          if (!said || said.check || said.action || action) {
            const next: Outcome = { ...relationText(r.relation, shown.branch, r.tip), ...(action ? { action } : {}), check: found };
            keepFocus(next);
            say(next);
          }
        } else if (r.code === 'auth-rejected') {
          // Said by the head, as a check says it, with Update access token: asked again once it is updated. A failure
          // said before goes with it: the refusal is what to act on now.
          keepFocus('refused');
          setRefusedSaved(true);
          if (said?.check || said?.action || said?.recover || said?.tone === 'danger') say(null);
        } else if (r.code === 'not-bound') {
          // The connection went: what was said of its branch goes with it, and the connection is read again.
          setPollProblem(null);
          if (said?.check || said?.action) say(null);
          void load(opening);
        } else if (r.code !== 'cancelled' && r.code !== 'closed')
          setPollProblem('The host couldn’t be reached to check the branch again. It is asked again in a minute.');
      })
      .finally(() => {
        if (polling.current !== id) return;
        polling.current = 0;
        if (askAgain && live.current) pollNow.current(true);
      });
  };
  const pollNow = useRef(poll);
  pollNow.current = poll;
  // What had the focus when a check in the background changed what is said: when it went with what was there before
  // (Check, moved into a choice's block), it goes to the control drawn in its place, and never from where the author is.
  // When that control went too (Push, once the branch has history of its own), the next action there has it, as after
  // the author's own work. Kept for what the check said (`for`: that outcome, or the refusal) and only until it is drawn:
  // one superseded before then is let go.
  const refocus = useRef<{ id: string; for: Outcome | 'refused' } | null>(null);
  const keepFocus = (said: Outcome | 'refused') => {
    const at = document.activeElement;
    refocus.current = at instanceof HTMLElement && at.id && section.current?.contains(at) ? { id: at.id, for: said } : null;
  };
  useEffect(() => {
    const kept = refocus.current;
    refocus.current = null;
    if (!kept || (kept.for === 'refused' ? !refusedSaved : kept.for !== outcome)) return;
    const next = [kept.id, ...['push', 'choose-branch', 'pull', 'retry', 'replace', 'check'].map((n) => `${formId}-${n}`)];
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body) return;
      next
        .map((n) => document.getElementById(n))
        .find(Boolean)
        ?.focus();
    });
  }, [outcome, refusedSaved]);
  // While on show: again every BRANCH_POLL_MS, on the window's focus, and as the window is seen again. Gone with the
  // panel, its project or its connection: no more checks, and the showing is counted, so an answer still on its way is
  // let go when it comes (`current`) and asked again for the showing then, if any. Before the effect below, so a check
  // asked on show is of this showing.
  const pollable = panelShown && !!remote;
  useEffect(() => {
    if (!pollable) return;
    showing.current++;
    const again = () => pollNow.current(owed.current);
    const seenAgain = () => {
      if (!document.hidden) pollNow.current(owed.current);
    };
    const every = window.setInterval(again, BRANCH_POLL_MS);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', seenAgain);
    return () => {
      showing.current++;
      window.clearInterval(every);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', seenAgain);
    };
  }, [pollable, remote?.bindingId, remote?.branch]);
  // On show, and whenever what held a check back is gone: the gap keeps it to one, after a check or a push included, but
  // a check owed since other work or an editor held it back is taken at once.
  useEffect(() => {
    pollNow.current(owed.current);
  }, [panelShown, remote?.bindingId, remote?.branch, anyBusy, editorOpen, refusedSaved]);

  /**
   * Push the website. Given `host`, for that host to import (#3820): its build tools added first, its page opened once
   * pushed. Given `over`, the host's commit the author chose to publish over (#3896), for that connection alone.
   */
  const publish = async ({ host, over }: { host?: (typeof GIT_HOSTS)[number]; over?: { bindingId: string; tip: string } } = {}) => {
    // One at a time, a second click before the section shows it busy included.
    if (anyBusy || blocked || !remote || attempt.current) return;
    if (over && over.bindingId !== remote.bindingId) return;
    if (!author || editingAuthor) {
      say({
        tone: 'danger',
        message: author
          ? 'Save or cancel the change to who you push as first.'
          : 'Say who you push as first: your name and the email address your Git host knows you by.'
      });
      return;
    }
    const opening = workspaceKey;
    const shown = remote;
    const dialog = getState().modal;
    // The design it is asked for on (#5406): main stops it if another lands before its capture.
    const designSeen = getState().snapshot?.designPuts;
    // Push can go with what the push finds (history of its own on the branch): focus then goes to what is there instead.
    if (!focusAfter.current && document.activeElement?.id === `${formId}-push`) focusAfter.current = `${formId}-push`;
    // Publishing over the host's history is asked every time; a shared branch holding commits, until the author says to
    // stop asking for it (#4623). Either is checked again first, so the question is about the branch as it is now.
    const shared = !over && isSharedBranch(shown.branch);
    // Taken as it starts: a yes is kept for the project it was asked in, whatever is open by the time it comes.
    const rememberKey = shared ? openSharedBranchKey(shown) : null;
    const remembered = shared && sharedBranchRemembered(rememberKey);
    // Where focus goes back to once a question is cancelled, should what had it (Stop pushing) be gone by then.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const asks = !!over || (shared && !remembered);
    setBusy('publish');
    setImporting(host ?? null);
    // What the section said stays until the author says yes: a Cancel leaves it as it was.
    if (asks) setAsking(true);
    else say(null);
    holdOnStop();
    const first = !shown.acknowledged;
    // What Try again asks for, should a host out of reach stop it: the same push, for the same host and commit (#4625).
    let retry: Retry = { kind: 'publish', ...(host ? { host: host.provider } : {}), ...(over ? { over } : {}) };
    const STOPPED_EARLY: GitRemoteFailure = { ok: false, code: 'cancelled', message: 'Pushing was stopped, so nothing was sent.' };
    // Stopped while the edits are still being saved: the section is free again at once, and the publish never asked for.
    const mine = { stopped: false, asked: false, checking: false, end: () => undefined as void };
    attempt.current = mine;
    const waiting = new Promise<'stopped'>((resolve) => (mine.end = () => resolve('stopped')));
    // Whether this attempt is still the one the author is looking at.
    const current = () =>
      !mine.stopped &&
      live.current &&
      attempt.current === mine &&
      !!opening &&
      key.current === opening &&
      getState().snapshot?.workspaceKey === opening &&
      getState().modal === dialog;
    /** Check the branch again and ask about it (#4623): nothing is prepared or sent before a yes. */
    const consent = async (): Promise<Consent> => {
      let r: GitRemoteCheckResult;
      mine.checking = true;
      try {
        r = await api.project.gitRemoteCheck(shown.bindingId);
      } catch {
        mine.checking = false;
        return current()
          ? {
              kind: 'failed',
              outcome: {
                tone: 'danger',
                message: 'The repository could not be checked.',
                recover: { bindingId: shown.bindingId, kind: 'retry', run: retry }
              }
            }
          : { kind: 'cancel' };
      }
      mine.checking = false;
      if (!current()) return { kind: 'cancel' };
      if (!r.ok) {
        if (r.code === 'not-bound') void load(opening);
        // The saved sign-in refused: said as any refusal is, with Update access token.
        if (r.code === 'auth-rejected') return { kind: 'refused' };
        return { kind: 'failed', outcome: failed(r, shown, retry) };
      }
      // The branch as the check found it, said as Check branch says it: with publishing over it for the host asked for.
      const found = (): Consent => {
        const action = branchAction(shown.bindingId, r.relation, r.tip, r.local ?? null);
        return {
          kind: 'said',
          outcome: {
            ...relationText(r.relation, shown.branch, r.tip),
            ...(action ? { action: action.kind === 'over' && host ? { ...action, host: host.provider } : action } : {})
          }
        };
      };
      const branch = `“${shown.branch}”`;
      if (over) {
        // Gone its own way no longer (or no longer at a commit to publish over): what it holds now is said instead.
        if (r.relation !== 'diverged' || !r.tip) return found();
        const tip = shortCommit(r.tip);
        const yes = await confirmDialog({
          title: `Publish over ${branch}?`,
          body: `Your website replaces every file on the branch ${branch}. Its earlier commits stay in its history, beneath yours.`,
          subject: `${shown.branch} at ${tip}`,
          subjectNote: 'The commit your push supersedes, which this project didn’t push',
          details: [
            { kind: 'risk', text: 'A host that builds from this branch puts your website live in place of what it holds.' },
            { kind: 'keep', text: `Commit ${tip} and everything before it stay in the branch’s history, where they can be brought back.` }
          ],
          icon: 'replace',
          tone: 'danger',
          confirmLabel: `Publish over ${branch}`,
          key: CONFIRM_KEY
        });
        return yes === true && current() ? { kind: 'go', over: r.tip, shared: false } : { kind: 'cancel' };
      }
      // Nothing there yet: pushing makes it, and there is nothing to ask about.
      if (!r.tip) return { kind: 'go', shared: false };
      // History of its own: the push would be refused, so what can be done is said instead.
      if (r.relation === 'diverged') return found();
      const tip = shortCommit(r.tip);
      const answer = await confirmRemembering({
        title: `Push to ${branch}?`,
        body: `${branch} is usually a repository’s main branch, which other people and hosts build from, and it already holds commits.`,
        subject: `${shown.branch} at ${tip}`,
        subjectNote: 'The commit the branch is at now',
        details: [
          { kind: 'risk', text: 'A host that builds from this branch puts your website live as soon as it arrives.' },
          { kind: 'keep', text: 'The commits already there stay in the branch’s history.' }
        ],
        icon: 'publish-site',
        confirmLabel: `Push to ${branch}`,
        remember: `Don’t ask again for ${branch} in this project`,
        key: CONFIRM_KEY
      });
      if (answer.ok !== true || !current()) return { kind: 'cancel' };
      if (answer.remember) rememberSharedBranch(rememberKey);
      return { kind: 'go', shared: true };
    };
    try {
      let overTip = over?.tip;
      let sharedConfirmed = remembered;
      if (asks) {
        const said = await Promise.race([consent(), waiting]);
        if (key.current !== opening) return;
        if (said === 'stopped') {
          say({ tone: 'info', message: STOPPED_EARLY.message });
          return;
        }
        // Cancelled, dismissed, or asked of a section or project no longer shown: nothing changes. Focus goes back to
        // what started it when what the dialog would hand it to (Stop pushing) is gone.
        if (said.kind === 'cancel') {
          requestAnimationFrame(() => {
            if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
          });
          return;
        }
        if (said.kind === 'refused') {
          refusedFound();
          return;
        }
        if (said.kind === 'failed') {
          fail(said.outcome);
          return;
        }
        if (said.kind === 'said') {
          say(said.outcome);
          return;
        }
        overTip = said.over;
        // Published over the commit the author said yes to, which Try again is about from here.
        if (over && overTip) retry = { ...retry, over: { bindingId: over.bindingId, tip: overTip } };
        sharedConfirmed = said.shared;
        setAsking(false);
        say(null);
      }
      // What is still being typed is saved first, so what is published is what is on screen.
      const settled = afterEditsSettle(
        () => settleEdits(),
        async () => {
          if (!opening || getState().snapshot?.workspaceKey !== opening || getState().modal !== dialog) return null;
          // Stopped while the edits were saved: never asked for.
          if (mine.stopped) return STOPPED_EARLY;
          mine.asked = true;
          return api.project.gitRemotePublish({
            bindingId: shown.bindingId,
            opening,
            ...(host ? { host: host.provider } : {}),
            ...(overTip ? { over: overTip } : {}),
            ...(sharedConfirmed ? { sharedBranchConfirmed: true as const } : {}),
            ...(designSeen !== undefined ? { designSeen } : {})
          });
        }
      );
      const started = await Promise.race([settled, waiting]);
      // The repository took it, whether or not this section is still there to say so. It finishes Get started's step,
      // but a host still has to build the branch, so the site is not said to be online.
      if (started !== 'stopped' && started.ok && started.value?.ok) noteSitePublished(opening, 'pushed');
      if (key.current !== opening) return;
      if (started === 'stopped') {
        say({ tone: 'info', message: STOPPED_EARLY.message });
        return;
      }
      if (!started.ok) {
        say({
          tone: 'danger',
          message: 'The website wasn’t pushed, because a change isn’t saved yet. Save or discard it, then push again.',
          detail: started.problems.join(' ')
        });
        return;
      }
      const r = started.value;
      if (!r) return;
      if (r.ok) {
        setRefusedSaved(false);
        // The host's import page, once the branch holds what it builds.
        if (host) void api.app.openExternal(host.url);
        // A first push, with no host asked for: importing the repository at one is what comes next, so its links open.
        const importNext = first && r.uploaded && !host && !over;
        if (importNext) setHostsOpen(true);
        say({
          ...(importNext ? { next: 'import' as const } : {}),
          tone: 'ok',
          message: r.uploaded
            ? over
              ? `Published over “${shown.branch}” (${shortCommit(r.commit)}). Its earlier history is kept beneath it.`
              : `Pushed to “${shown.branch}” (${shortCommit(r.commit)}).`
            : `“${shown.branch}” already holds this push (${shortCommit(r.commit)}), so nothing was sent.`,
          detail: [
            r.reconciled
              ? 'The host’s reply was lost, but its branch shows the push arrived.'
              : host
                ? `${host.name} is open in your browser: import the repository there, with “${shown.branch}” as its production branch.`
                : importNext
                  ? `Next, import the repository at a host that builds from it, with “${shown.branch}” as its production branch: the links are below.`
                  : 'A host that builds from this branch can put the website live from it.',
            ...(r.warnings ?? [])
          ].join(' ')
        });
      } else if (r.code === 'cancelled' || r.code === 'confirm-shared') say({ tone: 'info', message: r.message });
      else if (r.code === 'auth-rejected') refusedFound();
      else if (r.code === 'diverged') {
        // The branch went its own way: said as a check says it, with publishing over it on offer (#3896).
        // Asked to push for a host to import (#3820): publishing over it is for that host too.
        const action = branchAction(shown.bindingId, 'diverged', r.actual ?? null, null);
        say({
          ...relationText('diverged', shown.branch, r.actual ?? null),
          ...(action ? { action: action.kind === 'over' && host ? { ...action, host: host.provider } : action } : {})
        });
      } else fail(failed(r, shown, retry));
      // What the host took, kept with the connection: read again.
      void load(opening);
    } catch {
      if (key.current === opening) fail({ tone: 'danger', message: 'The website could not be pushed.' });
    } finally {
      if (attempt.current === mine) attempt.current = null;
      setAsking(false);
      setImporting(null);
      setBusy(null);
    }
  };

  /** Bring the pushes made elsewhere into this project (#3896), from the publication and to the commit the check showed. */
  const pull = async (action: Extract<BranchAction, { kind: 'pull' }>) => {
    if (anyBusy || readOnly || !remote || action.bindingId !== remote.bindingId) return;
    const opening = workspaceKey;
    const shown = remote;
    if (!opening) return;
    setBusy('pull');
    say(null);
    // Its button goes with the recovery: focus waits on Stop pulling, then comes back to Push.
    focusAfter.current = `${formId}-push`;
    requestAnimationFrame(() => document.getElementById(`${formId}-stop`)?.focus());
    try {
      const r = await api.project.gitRemotePull({ bindingId: shown.bindingId, opening, local: action.local, tip: action.tip });
      if (key.current !== opening) return;
      if (r.ok)
        say({
          tone: 'ok',
          message: `Pulled “${shown.branch}” (${shortCommit(r.commit)}). The next push builds on it.`,
          detail: 'Your website wasn’t changed: pushing sends it as it is now.'
        });
      else if (r.code === 'cancelled') say({ tone: 'info', message: r.message });
      else if (r.code === 'auth-rejected') refusedFound();
      else if (r.code === 'diverged') {
        const over = branchAction(shown.bindingId, 'diverged', r.actual ?? null, null);
        say({ ...relationText('diverged', shown.branch, r.actual ?? null), ...(over ? { action: over } : {}) });
      } else fail(failed(r, shown, { kind: 'pull', action }));
      if (!r.ok && r.code === 'not-bound') void load(opening);
    } catch {
      if (key.current === opening) fail({ tone: 'danger', message: 'The branch could not be pulled.' });
    } finally {
      setBusy(null);
    }
  };

  // Stop publishing or pulling (or Escape, from the dialog): what was already sent to the host is said as unknown, never undone.
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (busy !== 'publish' && busy !== 'pull') setStopping(false);
  }, [busy]);
  // A question still open for a project no longer shown, or a section no longer there, is taken back unanswered.
  useEffect(() => () => withdrawConfirm(CONFIRM_KEY), [workspaceKey]);
  const stop = () => {
    // Stop goes once the work does: focus then comes back to Push.
    if (document.activeElement?.id === `${formId}-stop`) focusAfter.current = `${formId}-push`;
    if (busy === 'pull' && !stopping) {
      setStopping(true);
      void api.project.gitRemoteCancel().catch(() => setStopping(false));
      return;
    }
    if (busy !== 'publish' || stopping) return;
    const current = attempt.current;
    if (!current) return;
    current.stopped = true;
    setStopping(true);
    if (!current.asked) {
      // Stopped while the branch is checked again (#4623): the check is called off too, so it holds nothing up.
      if (current.checking) void api.project.gitRemoteCancel().catch(() => undefined);
      return current.end();
    }
    void api.project.gitRemoteCancel().catch(() => setStopping(false));
  };
  if (stopper) stopper.current = stop;

  const disconnect = async () => {
    if (anyBusy || readOnly || !remote) return;
    const opening = workspaceKey;
    setBusy('disconnect');
    try {
      const r = await api.project.gitRemoteDisconnect();
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(null);
        setBranchEdit(null);
        setToken('');
        setEditingAuthor(false);
        focusAfter.current = `${formId}-url`;
        say({ tone: 'info', message: 'Disconnected. The token saved for this repository was forgotten; nothing at the host was changed.' });
      } else say({ tone: 'danger', message: r.message });
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The repository could not be disconnected.' });
    } finally {
      setBusy(null);
    }
  };

  /** Turn publishing scheduled entries from the repository on or off (#5510): kept with the connection, for the next push. */
  const setScheduled = async (on: boolean) => {
    if (anyBusy || readOnly || !remote) return;
    const opening = workspaceKey;
    setBusy('scheduled');
    try {
      const r = await api.project.gitRemoteSetScheduled({ bindingId: remote.bindingId, on });
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(r.remote);
        say({
          tone: 'info',
          message: on
            ? `The next push includes the scheduled posts and the GitHub Actions workflow that publishes them. GitHub runs it from the repository’s default branch only: if that isn’t “${remote.branch}”, copy ${SCHEDULED_WORKFLOW} there.`
            : 'The next push leaves the scheduled posts and their workflow out.'
        });
      } else say({ tone: 'danger', message: r.message });
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'Publishing scheduled posts from the repository could not be changed.' });
    } finally {
      setBusy(null);
    }
  };

  /** Open the field for another branch, from the line that names the branch or from a branch that holds history of its own. */
  const editBranch = () => {
    if (anyBusy || readOnly || !remote || branchEdit !== null || askingAuthor || replacing || refusedSaved) return;
    branchOpener.current = document.activeElement?.id ?? null;
    setBranchEditProblem('');
    // What was said before is about the branch being left; a choice found (history of its own), or a branch the host
    // refused to move (#4625), comes back on Cancel.
    if (!outcome?.action && outcome?.recover?.kind !== 'branch') say(null);
    setBranchEdit(remote.branch);
  };
  const closeBranchEdit = () => {
    setBranchEdit(null);
    setBranchEditProblem('');
    focusAfter.current = branchOpener.current || `${formId}-change-branch`;
  };
  /** Connect another branch of the same repository with the token kept for it (empty, it is never asked for again). */
  const changeBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (anyBusy || readOnly || !remote || branchEdit === null) return;
    const next = branchEdit.trim();
    const problem = next ? publishBranchProblem(next) : 'Give the branch to push to.';
    if (problem) {
      setBranchEditProblem(problem);
      document.getElementById(`${formId}-new-branch`)?.focus();
      return;
    }
    if (next === remote.branch) {
      setBranchEditProblem(`“${next}” is the branch already connected. Name another, or cancel.`);
      document.getElementById(`${formId}-new-branch`)?.focus();
      return;
    }
    const opening = workspaceKey;
    let checkNext: GitRemote | null = null;
    setBusy('connect');
    try {
      const r = await api.project.gitRemoteConnect({ url: remote.url, username: '', token: '', branch: next });
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(r.remote);
        setBranchEdit(null);
        setBranchEditProblem('');
        focusAfter.current = `${formId}-push`;
        say({ tone: 'ok', message: `Connected to the branch “${next}”. Nothing was sent: push when you’re ready.` });
        if (r.remote) checkNext = r.remote;
      } else if (r.code === 'auth-rejected') {
        // The kept token is what was refused, not the branch: said as the connection's, with Replace token. The branch
        // asked for is kept, to connect once the token is replaced.
        setBranchEdit(null);
        setBranchEditProblem('');
        setRetryBranch(next);
        focusAfter.current = `${formId}-replace`;
        refusedFound();
      } else {
        setBranchEditProblem(r.message);
        document.getElementById(`${formId}-new-branch`)?.focus();
      }
    } catch {
      if (key.current === opening) setBranchEditProblem('The branch could not be changed.');
    } finally {
      setBusy(null);
    }
    if (checkNext && key.current === opening) void runCheck(checkNext, opening, true);
  };

  /** Open the form for a new token in place of the refused one, starting from the user name it was kept with. */
  const startReplace = () => {
    if (anyBusy || readOnly || !remote) return;
    setUsername(remote.username ?? '');
    setToken('');
    setReplaceProblem(null);
    setReplacing(true);
    focusAfter.current = remote.username ? `${formId}-replace-token` : `${formId}-replace-user`;
  };
  const cancelReplace = () => {
    setReplacing(false);
    setReplaceProblem(null);
    setToken('');
    focusAfter.current = `${formId}-replace`;
  };
  /** The new sign-in, tested with the repository, then kept for this connection: its branch and last push stay as they are. */
  const replaceToken = async (e: FormEvent) => {
    e.preventDefault();
    if (anyBusy || readOnly || !remote) return;
    const field = !username.trim() ? 'user' : !token.trim() ? 'token' : null;
    if (field) {
      setReplaceProblem({
        field,
        message: field === 'user' ? 'Give the user name to sign in with.' : 'Give an access token that can push to the repository.'
      });
      document.getElementById(`${formId}-replace-${field}`)?.focus();
      return;
    }
    const opening = workspaceKey;
    const shown = remote;
    setBusy('connect');
    try {
      const r = await api.project.gitRemoteConnect({
        url: shown.url,
        username: username.trim(),
        token,
        branch: shown.branch,
        keep: shown.bindingId
      });
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(r.remote);
        setToken('');
        setReplacing(false);
        setRefusedSaved(false);
        setReplaceProblem(null);
        if (retryBranch) {
          // The branch asked for before the refusal, ready to connect with the new token.
          setBranchEditProblem('');
          setBranchEdit(retryBranch);
          setRetryBranch(null);
          say({ tone: 'ok', message: `Access token updated. Connect “${retryBranch}” to push there with it.` });
        } else {
          focusAfter.current = `${formId}-push`;
          say({ tone: 'ok', message: 'Access token updated. Pushing signs in with the new one.' });
        }
      } else {
        setReplaceProblem(
          r.code === 'auth-rejected'
            ? {
                field: 'both',
                message: 'The repository refused this token too. Check the user name, and that the token hasn’t expired and can push to it.'
              }
            : { field: null, message: r.message }
        );
        requestAnimationFrame(() => document.getElementById(`${formId}-replace-token`)?.focus());
        if (r.code === 'not-bound') void load(opening);
      }
    } catch {
      if (key.current === opening) setReplaceProblem({ field: null, message: 'The access token could not be updated.' });
    } finally {
      setBusy(null);
    }
  };

  /** Do again what a host out of reach or out of time, or a branch another Git held, stopped (#4625). */
  const tryAgain = (recover: Extract<Recover, { kind: 'retry' }>) => {
    if (anyBusy || !remote || recover.bindingId !== remote.bindingId) return;
    const run = recover.run;
    // Its button goes while the work runs: focus comes to what the work leaves (Stop meanwhile, for a push or a pull).
    const fromRetry = document.activeElement?.id === `${formId}-retry`;
    if (run.kind === 'check') {
      if (fromRetry) focusAfter.current = `${formId}-check`;
      return check();
    }
    if (readOnly || (run.kind === 'publish' && blocked)) return;
    if (fromRetry) focusAfter.current = `${formId}-push`;
    if (run.kind === 'pull') return void pull(run.action);
    void publish({ host: GIT_HOSTS.find((h) => h.provider === run.host), ...(run.over ? { over: run.over } : {}) });
  };

  const busyText =
    busy === 'author' || busy === 'scheduled'
      ? 'Saving…'
      : busy === 'connect'
        ? '' // Shown on the button that connects; announced quietly below.
        : busy === 'check'
          ? 'Asking the host what the branch holds…'
          : busy === 'publish'
            ? asking
              ? 'Asking the host what the branch holds…'
              : importing && server
                ? `Adding the build tools for ${importing.name} if the project lacks them, then pushing…`
                : 'Preparing the push and sending it…'
            : busy === 'pull'
              ? 'Bringing the branch’s pushes here…'
              : '';
  const shownProblem = tried ? formProblem : branchProblem;
  const shownAuthorProblem = authorTried ? authorProblem : null;
  // Test and connect is what to do next once there is something to test, and nothing said against it: before that, and
  // after the repository refused what is there, the fields are.
  const filled = !!(url.trim() && username.trim() && token.trim());
  const connectReady = filled && (!connectProblem || connectProblem.field === 'form') && !branchProblem && !shownAuthorProblem;
  // Another branch is connected once one is named that isn't the one connected now.
  const nextBranch = branchEdit?.trim() ?? '';
  const branchReady = !!nextBranch && nextBranch !== remote?.branch && !branchEditProblem && !publishBranchProblem(nextBranch);
  // What a check or a push found to choose between, for the connection shown: its first choice is then the primary.
  // An editor that is open has the panel's next action alone: the choice, and what was said of it, wait until it closes.
  const pending = remote && outcome?.action?.bindingId === remote.bindingId ? outcome.action : undefined;
  // Kept while Check runs again, so the Check that was pressed stays where it is.
  const recovery = (!busy || busy === 'check') && !editorOpen ? pending : undefined;
  // A failure's way on (#4625), for the connection shown: like a choice, it waits while an editor is open.
  const failing = remote && outcome?.recover?.bindingId === remote.bindingId ? outcome.recover : undefined;
  const shownOutcome = outcome && (!busy || (busy === 'publish' && asking)) && !((pending || failing) && editorOpen) ? outcome : null;
  const failure = shownOutcome && !refusedSaved ? failing : undefined;
  // After a first push, importing at a host is what comes next: Push is then one of the actions, not the one.
  const pushPrimary = !recovery && !failure && !editorOpen && !refusedSaved && shownOutcome?.next !== 'import';
  const authorDescribedBy = [...(shownAuthorProblem ? [`${formId}-author-problem`] : []), `${formId}-author-hint`].join(' ');
  const authorPair = (
    <div className="git-publish-pair">
      <div className="field">
        <label htmlFor={`${formId}-author-name`}>Your name</label>
        <input
          id={`${formId}-author-name`}
          className="input"
          autoComplete="name"
          autoFocus={editingAuthor}
          aria-describedby={authorDescribedBy}
          value={authorName}
          aria-invalid={(!!shownAuthorProblem && !!authorNameProblem(authorName)) || undefined}
          onChange={(e) => setAuthorName(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={`${formId}-author-email`}>Email</label>
        <input
          id={`${formId}-author-email`}
          className="input"
          type="email"
          autoComplete="email"
          spellCheck={false}
          aria-describedby={authorDescribedBy}
          value={authorEmail}
          aria-invalid={(!!shownAuthorProblem && !authorNameProblem(authorName) && !!authorEmailProblem(authorEmail)) || undefined}
          onChange={(e) => setAuthorEmail(e.target.value)}
        />
      </div>
    </div>
  );
  const authorHint = (
    <span className="field-hint" id={`${formId}-author-hint`}>
      Commits name you as their author: use your Git account’s name and email. Vercel, for one, builds a private repository only from
      authors it knows.
    </span>
  );
  // Who publishes, once connected: never asked yet (its Save is then what to do next), or being changed.
  const authorForm = (
    <form
      className="git-publish-author"
      onSubmit={(e) => void saveAuthor(e)}
      onKeyDown={(e) => e.key === 'Escape' && author && !anyBusy && (e.stopPropagation(), cancelAuthor())}
      noValidate
      data-testid="git-publish-author-form"
    >
      <fieldset disabled={anyBusy}>
        {authorPair}
        {shownAuthorProblem && <HostProblem id={`${formId}-author-problem`}>{shownAuthorProblem}</HostProblem>}
        {authorHint}
        <div className="host-panel-actions">
          {/* What to do next while it is open: Push waits until it is saved or closed. */}
          <button type="submit" className="btn btn-primary" aria-disabled={anyBusy || undefined}>
            Save author
          </button>
          {author && (
            <button type="button" className="btn host-panel-cancel" onClick={cancelAuthor}>
              Cancel
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
  // Who publishes, inside the connect form while not connected: saved as the repository is connected.
  const authorFields = (
    <div
      className="git-publish-author"
      data-testid="git-publish-author-form"
      onKeyDown={(e) => e.key === 'Escape' && author && editingAuthor && !anyBusy && (e.stopPropagation(), cancelAuthor())}
    >
      {authorPair}
      {shownAuthorProblem && <HostProblem id={`${formId}-author-problem`}>{shownAuthorProblem}</HostProblem>}
      {authorHint}
      {author && editingAuthor && (
        <div className="host-panel-actions">
          <button type="button" className="btn host-panel-cancel" onClick={cancelAuthor}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
  const authorLine = author && !editingAuthor && (
    <p className="host-panel-text" data-testid="git-publish-author">
      Commits by <strong>{author.name}</strong> &lt;{author.email}&gt;.{' '}
      <button
        type="button"
        id={`${formId}-change-author`}
        className="link-btn"
        aria-disabled={anyBusy || readOnly || branchEdit !== null || replacing || refusedSaved || undefined}
        onClick={() => !anyBusy && !readOnly && branchEdit === null && !replacing && !refusedSaved && setEditingAuthor(true)}
      >
        Change
      </button>
    </p>
  );
  const hostsHelp = (
    <Disclosure
      className="host-panel-more"
      summary="Build it at Cloudflare, Netlify or Vercel"
      testId="git-publish-hosts"
      open={hostsOpen}
      onToggle={(e) => setHostsOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <p className="host-panel-text">
        Each can build the site from this repository and publish it on every push, when the repository is on a Git host they connect to,
        such as GitHub or GitLab. Import the repository there, and choose {remote ? <>“{remote.branch}”</> : 'the branch you connect'} as
        its production branch.
        {server &&
          (remote
            ? ' This site has a server, which each host builds with its own build tools: Push and import adds them to the project if it lacks them, pushes, then opens the host.'
            : ' This site has a server, which each host builds with its own build tools: connect the repository first, then push and import from here, which adds them.')}
      </p>
      <div className="host-connect-links">
        {GIT_HOSTS.map((h) =>
          server ? (
            <button
              key={h.name}
              type="button"
              className="link-btn host-plan-link"
              aria-disabled={anyBusy || blocked || readOnly || !remote || editorOpen || refusedSaved || undefined}
              data-testid={`git-publish-import-${h.provider}`}
              onClick={() => void (!readOnly && remote && !editorOpen && !refusedSaved && publish({ host: h }))}
              {...ignoreHeldKey}
            >
              Push and import to {h.name} <ExternalLink size={12} aria-hidden />
            </button>
          ) : (
            <HostLink key={h.name} url={h.url}>
              Import to {h.name}
            </HostLink>
          )
        )}
      </div>
    </Disclosure>
  );
  // Another branch of the connected repository, in place of the line that names it.
  const branchForm = remote && branchEdit !== null && (
    <form
      className="host-panel-form"
      onSubmit={(e) => void changeBranch(e)}
      onKeyDown={(e) => e.key === 'Escape' && busy !== 'connect' && (e.stopPropagation(), closeBranchEdit())}
      noValidate
      data-testid="git-publish-branch-form"
    >
      <div className="field">
        <label htmlFor={`${formId}-new-branch`}>Branch</label>
        <div className="host-panel-row">
          <input
            id={`${formId}-new-branch`}
            className="input"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            readOnly={anyBusy || readOnly}
            value={branchEdit}
            aria-invalid={!!branchEditProblem || undefined}
            aria-describedby={[...(branchEditProblem ? [`${formId}-new-branch-problem`] : []), `${formId}-new-branch-hint`].join(' ')}
            onChange={(e) => (setBranchEdit(e.target.value), setBranchEditProblem(''))}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="submit"
            className={branchReady || busy === 'connect' ? 'btn btn-primary host-panel-test' : 'btn host-panel-test'}
            aria-disabled={anyBusy || readOnly || undefined}
            aria-busy={busy === 'connect' || undefined}
          >
            <span className={busy === 'connect' ? 'is-hidden' : undefined}>Connect</span>
            <span className={busy === 'connect' ? undefined : 'is-hidden'}>
              <Spinner decorative /> Connecting…
            </span>
          </button>
          <button
            type="button"
            className="btn host-panel-cancel"
            aria-disabled={busy === 'connect' || undefined}
            onClick={() => busy !== 'connect' && closeBranchEdit()}
          >
            Cancel
          </button>
        </div>
        {branchEditProblem && <HostProblem id={`${formId}-new-branch-problem`}>{branchEditProblem}</HostProblem>}
        <span className="field-hint" id={`${formId}-new-branch-hint`}>
          Signs in with the token already kept. The branch must be empty or hold only this project’s pushes, such as gh-pages.
        </span>
      </div>
    </form>
  );
  const replaceDescribedBy = [...(replaceProblem ? [`${formId}-replace-problem`] : []), `${formId}-replace-hint`].join(' ');
  const replaceInvalid = (field: 'user' | 'token') => replaceProblem?.field === field || replaceProblem?.field === 'both' || undefined;
  const replaceForm = remote && replacing && (
    <form
      className="host-panel-form git-publish-replace"
      onSubmit={(e) => void replaceToken(e)}
      onKeyDown={(e) => e.key === 'Escape' && busy !== 'connect' && (e.stopPropagation(), cancelReplace())}
      noValidate
      data-testid="git-publish-replace"
    >
      <div className="field">
        <div className="git-publish-pair">
          <div className="field">
            <label htmlFor={`${formId}-replace-user`}>User name</label>
            <input
              id={`${formId}-replace-user`}
              className="input"
              autoComplete="off"
              spellCheck={false}
              readOnly={anyBusy || readOnly}
              value={username}
              aria-invalid={replaceInvalid('user')}
              aria-describedby={replaceDescribedBy}
              onChange={(e) => (setUsername(e.target.value), setReplaceProblem(null))}
            />
          </div>
          <div className="field">
            <label htmlFor={`${formId}-replace-token`}>New access token</label>
            <input
              id={`${formId}-replace-token`}
              className="input"
              type="password"
              autoComplete="off"
              readOnly={anyBusy || readOnly}
              value={token}
              aria-invalid={replaceInvalid('token')}
              aria-describedby={replaceDescribedBy}
              onChange={(e) => (setToken(e.target.value), setReplaceProblem(null))}
            />
          </div>
        </div>
        {replaceProblem && <HostProblem id={`${formId}-replace-problem`}>{replaceProblem.message}</HostProblem>}
        <span className="field-hint" id={`${formId}-replace-hint`}>
          A token that can push to the repository. The branch and the last push stay as they are. {TOKEN_KEPT}
        </span>
      </div>
      <div className="host-panel-actions">
        <button
          type="submit"
          className={
            (username.trim() && token.trim() && !replaceProblem) || busy === 'connect'
              ? 'btn btn-primary host-panel-test'
              : 'btn host-panel-test'
          }
          aria-disabled={anyBusy || readOnly || undefined}
          aria-busy={busy === 'connect' || undefined}
        >
          <span className={busy === 'connect' ? 'is-hidden' : undefined}>Test and connect</span>
          <span className={busy === 'connect' ? undefined : 'is-hidden'}>
            <Spinner decorative /> Testing…
          </span>
        </button>
        <button
          type="button"
          className="btn host-panel-cancel"
          aria-disabled={busy === 'connect' || undefined}
          onClick={() => busy !== 'connect' && cancelReplace()}
        >
          Cancel
        </button>
      </div>
    </form>
  );
  // Check, wherever what it found is drawn: in the actions, beside a choice, or beside the refusal.
  const checkButton = (label: string) => (
    <button type="button" id={`${formId}-check`} className="btn" aria-disabled={anyBusy || editorOpen || undefined} onClick={check}>
      {label}
    </button>
  );
  const said =
    shownOutcome && !recovery && shownOutcome.tone !== 'danger' && !shownOutcome.quiet ? (
      <span className="git-publish-said" data-testid="git-publish-outcome">
        {shownOutcome.tone === 'ok' && <CircleCheck className="git-publish-ok" aria-hidden />}
        <span>
          {shownOutcome.message}
          {shownOutcome.detail && <span className="git-publish-said-detail"> {shownOutcome.detail}</span>}
        </span>
      </span>
    ) : undefined;
  return (
    <section ref={section} className="git-publish host-panel" aria-labelledby={`${bodyId}-title`} data-testid="git-publish">
      <HostHead
        mark={<GitBranch className="host-panel-mark" aria-hidden />}
        title="Git repository"
        titleId={`${bodyId}-title`}
        connected={!!remote}
        refused={!!remote && refusedSaved}
        status={
          remote === undefined
            ? open
              ? 'Checking…'
              : ''
            : remote
              ? refusedSaved
                ? refusedStatus('The repository', null, remote.username ?? undefined)
                : remote.username
                  ? `Connected as ${remote.username}`
                  : 'Connected'
              : 'Not connected'
        }
        statusTestId="git-publish-state"
      >
        {remote && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-disabled={anyBusy || readOnly || undefined}
            onClick={() => void disconnect()}
          >
            {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
          </button>
        )}
      </HostHead>
      <div className="git-publish-body" id={bodyId} hidden={!open}>
        {remote === undefined ? (
          open && <p className="git-publish-empty">Loading…</p>
        ) : remote ? (
          <>
            {branchForm || (
              <p className="host-panel-text git-publish-where" data-testid="git-publish-binding">
                Pushes to the branch <strong>{remote.branch}</strong> of <span>{remote.url.replace(/^https:\/\//, '')}</span>
                {remote.acknowledged
                  ? `, last pushed ${takenAt(remote.acknowledged.at)} (${shortCommit(remote.acknowledged.commit)}).`
                  : '. Nothing pushed yet.'}{' '}
                <button
                  type="button"
                  id={`${formId}-change-branch`}
                  className="link-btn"
                  aria-disabled={anyBusy || readOnly || askingAuthor || replacing || refusedSaved || undefined}
                  onClick={editBranch}
                >
                  Change branch
                </button>
              </p>
            )}
            {author === undefined ? null : askingAuthor ? authorForm : authorLine}
            {((waitingEntries && isGitHubRepository(remote.url)) || remote.scheduledRebuild) && !editorOpen && (
              <div className="git-publish-scheduled" data-testid="git-publish-scheduled">
                <SwitchRow
                  id={`${formId}-scheduled`}
                  checked={remote.scheduledRebuild}
                  onChange={(on) => void setScheduled(on)}
                  disabled={anyBusy || readOnly}
                  label="Publish scheduled posts while the app is closed"
                  hint={
                    <>
                      Each push includes the scheduled posts and a GitHub Actions workflow that publishes each one when its time comes.
                      Anyone who can read the repository can read them before then.
                    </>
                  }
                  info={
                    <>
                      GitHub runs the workflow from the repository’s default branch only. If that isn’t “{remote.branch}”, copy{' '}
                      <code>{SCHEDULED_WORKFLOW}</code> to the default branch. The access token needs permission to change workflows, and
                      drafts are never pushed. A host that deploys from a deploy hook, rather than from each push, needs the hook’s address
                      as the repository secret <code>{DEPLOY_HOOK_SECRET}</code>. On a public repository GitHub turns the schedule off after
                      60 days without activity: turn it on again in the repository’s Actions tab.
                    </>
                  }
                  infoLabel="About publishing scheduled posts"
                />
              </div>
            )}
            {replaceForm}
            {refusedSaved && !editorOpen && (
              <HostBlocked
                tone="refused"
                testId="git-publish-refused"
                id={`${formId}-refused`}
                actions={
                  <>
                    <button
                      type="button"
                      id={`${formId}-replace`}
                      className="btn btn-primary"
                      aria-disabled={anyBusy || readOnly || undefined}
                      onClick={startReplace}
                    >
                      Update access token
                    </button>
                    <button type="button" id={`${formId}-check`} className="btn" aria-disabled={anyBusy || undefined} onClick={check}>
                      <RefreshCw size={13} aria-hidden /> Check again
                    </button>
                  </>
                }
              >
                The token may have been deleted or have expired. Update it to keep pushing: the branch and the last push stay as they are.
              </HostBlocked>
            )}
            {/* Beside a choice, a failure or a refusal, their own actions take the place of these, after what they say. */}
            {!recovery && !failure && !editorOpen && !refusedSaved && (
              <div className="host-panel-actions">
                <button
                  type="button"
                  id={`${formId}-push`}
                  className={pushPrimary ? 'btn btn-primary' : 'btn'}
                  aria-disabled={anyBusy || blocked || !author || editorOpen || undefined}
                  onClick={() => !editorOpen && void publish()}
                  {...ignoreHeldKey}
                >
                  Push to branch
                </button>
                {checkButton('Check branch')}
              </div>
            )}
          </>
        ) : (
          <form id={formId} className="git-publish-form host-panel-form" onSubmit={(e) => void connect(e)} noValidate>
            <fieldset disabled={anyBusy || readOnly}>
              <div className="field">
                <label htmlFor={`${formId}-url`}>Repository address</label>
                <input
                  id={`${formId}-url`}
                  className="input"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://github.com/you/site.git"
                  value={url}
                  aria-invalid={(tried && missingField === 'url') || connectProblem?.field === 'url' || undefined}
                  aria-describedby={
                    connectProblem?.field === 'url'
                      ? `${formId}-connect-problem`
                      : tried && !branchProblem && missingField === 'url'
                        ? `${formId}-problem`
                        : undefined
                  }
                  onChange={(e) => (setUrl(e.target.value), connectProblem?.field === 'url' && setConnectProblem(null))}
                />
                {connectProblem?.field === 'url' && <HostProblem id={`${formId}-connect-problem`}>{connectProblem.message}</HostProblem>}
                {shownProblem && !branchProblem && missingField === 'url' && (
                  <HostProblem id={`${formId}-problem`}>{shownProblem}</HostProblem>
                )}
              </div>
              <div className="field">
                <div className="git-publish-pair">
                  <div className="field">
                    <label htmlFor={`${formId}-user`}>User name</label>
                    <input
                      id={`${formId}-user`}
                      className="input"
                      autoComplete="off"
                      spellCheck={false}
                      value={username}
                      aria-invalid={connectProblem?.field === 'token' || (tried && missingField === 'user') || undefined}
                      aria-describedby={
                        connectProblem?.field === 'token'
                          ? `${formId}-connect-problem`
                          : tried && !branchProblem && missingField === 'user'
                            ? `${formId}-problem`
                            : undefined
                      }
                      onChange={(e) => (setUsername(e.target.value), connectProblem?.field === 'token' && setConnectProblem(null))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${formId}-token`}>Access token</label>
                    <input
                      id={`${formId}-token`}
                      className="input"
                      type="password"
                      autoComplete="off"
                      value={token}
                      aria-invalid={connectProblem?.field === 'token' || (tried && missingField === 'token') || undefined}
                      aria-describedby={[
                        ...(connectProblem?.field === 'token' ? [`${formId}-connect-problem`] : []),
                        ...(shownProblem && !branchProblem && missingField === 'token' ? [`${formId}-problem`] : []),
                        `${formId}-token-hint`
                      ].join(' ')}
                      onChange={(e) => (setToken(e.target.value), connectProblem?.field === 'token' && setConnectProblem(null))}
                    />
                  </div>
                </div>
                {connectProblem?.field === 'token' && <HostProblem id={`${formId}-connect-problem`}>{connectProblem.message}</HostProblem>}
                {shownProblem && !branchProblem && missingField !== 'url' && (
                  <HostProblem id={`${formId}-problem`}>{shownProblem}</HostProblem>
                )}
                <span className="field-hint" id={`${formId}-token-hint`}>
                  A token that can push to the repository. {TOKEN_KEPT}
                </span>
              </div>
              <Disclosure
                className="host-panel-more"
                summary="Branch and author"
                open={moreOpen || !!branchProblem || !!shownAuthorProblem || undefined}
                onToggle={(e) => setMoreOpen((e.currentTarget as HTMLDetailsElement).open)}
              >
                <div className="field">
                  <label htmlFor={`${formId}-branch`}>Branch</label>
                  <input
                    id={`${formId}-branch`}
                    className="input"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Chosen when connecting"
                    value={branch}
                    aria-invalid={!!branchProblem || undefined}
                    aria-describedby={[...(branchProblem ? [`${formId}-problem`] : []), `${formId}-branch-hint`].join(' ')}
                    onChange={(e) => setBranch(e.target.value)}
                  />
                  {shownProblem && branchProblem && <HostProblem id={`${formId}-problem`}>{shownProblem}</HostProblem>}
                  <span className="field-hint" id={`${formId}-branch-hint`}>
                    Left empty: the host’s default for an empty repository, or “{DEFAULT_PUBLISH_BRANCH}” beside existing history. A branch
                    you name must be empty or hold only this project’s pushes.
                  </span>
                </div>
                {author !== undefined && (editingAuthor || author === null ? authorFields : authorLine)}
              </Disclosure>
              {connectProblem?.field === 'form' && <HostProblem id={`${formId}-connect-problem`}>{connectProblem.message}</HostProblem>}
              <div className="host-panel-actions">
                <button
                  type="submit"
                  id={`${formId}-connect`}
                  className={connectReady || busy === 'connect' ? 'btn btn-primary host-panel-test' : 'btn host-panel-test'}
                  aria-disabled={anyBusy || readOnly || undefined}
                  aria-busy={busy === 'connect' || undefined}
                  aria-describedby={connectProblem?.field === 'form' ? `${formId}-connect-problem` : undefined}
                >
                  <span className={busy === 'connect' ? 'is-hidden' : undefined}>Test and connect</span>
                  <span className={busy === 'connect' ? undefined : 'is-hidden'}>
                    <Spinner decorative /> Testing…
                  </span>
                </button>
              </div>
            </fieldset>
          </form>
        )}
        {recovery && outcome && (
          <HostBlocked
            testId="git-publish-outcome"
            tone={recovery.kind === 'pull' ? 'info' : 'warning'}
            actions={
              <span className="git-publish-recovery" data-testid="git-publish-recovery">
                {recovery.kind === 'pull' ? (
                  <>
                    <button
                      type="button"
                      id={`${formId}-pull`}
                      className="btn btn-primary"
                      aria-disabled={anyBusy || readOnly || undefined}
                      onClick={() => void pull(recovery)}
                      {...ignoreHeldKey}
                    >
                      Pull from branch
                    </button>
                    <button
                      type="button"
                      id={`${formId}-push`}
                      className="btn"
                      aria-disabled={anyBusy || blocked || !author || undefined}
                      onClick={() => void publish()}
                      {...ignoreHeldKey}
                    >
                      Push to branch
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      id={`${formId}-choose-branch`}
                      className="btn btn-primary"
                      aria-disabled={anyBusy || readOnly || undefined}
                      onClick={editBranch}
                    >
                      Choose another branch
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-disabled={anyBusy || blocked || !author || undefined}
                      onClick={() => {
                        if (anyBusy || blocked || !author) return;
                        // Its button goes with the recovery while it publishes: focus waits on Stop pushing, then comes to Push.
                        focusAfter.current = `${formId}-push`;
                        requestAnimationFrame(() => document.getElementById(`${formId}-stop`)?.focus());
                        void publish({
                          over: recovery,
                          host: GIT_HOSTS.find((h) => h.provider === recovery.host)
                        });
                      }}
                    >
                      Publish over “{remote?.branch}”
                    </button>
                  </>
                )}
                {checkButton('Check branch')}
              </span>
            }
          >
            <strong>{outcome.message}</strong> {outcome.detail}
          </HostBlocked>
        )}
        {failure && shownOutcome && (
          <HostBlocked
            testId="git-publish-outcome"
            id={`${formId}-outcome`}
            actions={
              <span className="git-publish-recovery" data-testid="git-publish-recovery">
                {failure.kind === 'check' ? (
                  <button
                    type="button"
                    id={`${formId}-check`}
                    className="btn btn-primary"
                    aria-disabled={anyBusy || editorOpen || undefined}
                    onClick={check}
                  >
                    Check branch now
                  </button>
                ) : failure.kind === 'branch' ? (
                  <>
                    <button
                      type="button"
                      id={`${formId}-choose-branch`}
                      className="btn btn-primary"
                      aria-disabled={anyBusy || readOnly || undefined}
                      onClick={editBranch}
                    >
                      Choose another branch
                    </button>
                    {checkButton('Check branch')}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      id={`${formId}-retry`}
                      className="btn btn-primary"
                      aria-disabled={
                        anyBusy || (failure.run.kind !== 'check' && readOnly) || (failure.run.kind === 'publish' && blocked) || undefined
                      }
                      onClick={() => tryAgain(failure)}
                      {...ignoreHeldKey}
                    >
                      Try again
                    </button>
                    {failure.run.kind !== 'check' && checkButton('Check branch')}
                  </>
                )}
              </span>
            }
          >
            <strong>{shownOutcome.message}</strong>
            {shownOutcome.detail ? ` ${shownOutcome.detail}` : ''}
          </HostBlocked>
        )}
        {shownOutcome && !recovery && !failure && shownOutcome.tone === 'danger' && (
          <HostProblem testId="git-publish-outcome" id={`${formId}-outcome`} focusable>
            {shownOutcome.message}
            {shownOutcome.detail ? ` ${shownOutcome.detail}` : ''}
          </HostProblem>
        )}
        <div className="git-publish-progress">
          <HostStatus
            busy={busy && busyText ? busyText : undefined}
            said={said}
            quiet={
              busy === 'connect'
                ? 'Testing the connection…'
                : // News to act on (pushes made elsewhere) is drawn in a block that is mounted with it: said here as well.
                  recovery?.kind === 'pull' && outcome
                  ? `${outcome.message} ${outcome.detail ?? ''}`.trim()
                  : outcome?.quiet && !busy
                    ? outcome.message
                    : undefined
            }
          />
          {(busy === 'publish' || busy === 'pull') && (
            // Focus is handed here from Push or Pull as the work starts: a key still held from that press never stops it.
            <button
              type="button"
              id={`${formId}-stop`}
              className="btn btn-sm"
              aria-disabled={stopping || undefined}
              onClick={stop}
              {...ignoreHeldKey}
            >
              {stopping ? 'Stopping…' : busy === 'pull' ? 'Stop pulling' : 'Stop pushing'}
            </button>
          )}
        </div>
        {/* A check in the background that couldn't reach the host (#4622): said quietly, under what was said before. */}
        {pollProblem && remote && !busy && !refusedSaved && (
          <p className="git-publish-poll-note" data-testid="git-publish-poll-note">
            {pollProblem}
          </p>
        )}
      </div>
      {remote !== undefined && hostsHelp}
    </section>
  );
}
