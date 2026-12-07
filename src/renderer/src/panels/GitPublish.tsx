import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { CircleAlert, CircleCheck, GitBranch, Info } from 'lucide-react';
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
import { Spinner } from '../components/ui';
import { settleEdits } from '../lib/leave';
import { afterEditsSettle } from '../lib/pending';
import { noteSiteOnline } from './FirstSteps';
import { Disclosure } from '../components/Disclosure';
import { HostHead, HostLink, HostProblem } from './HostPanelParts';

/** What the Git repository section is doing: connecting, asking the host, publishing, pulling (#3896), disconnecting, or saving who publishes. */
export type GitBusy = 'connect' | 'check' | 'publish' | 'pull' | 'disconnect' | 'author';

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

/** What the last action came to: news (`info`), a success, or a failure, said in the section, with what can be done next. */
type Outcome = { tone: 'ok' | 'info' | 'danger'; message: string; detail?: string; action?: BranchAction };

const shortCommit = (oid: string) => oid.slice(0, 7);

/** When the host last took a publication: the time today, or the date and time on an earlier day. */
function takenAt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today, ${time}`
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}, ${time}`;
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
        message: `The branch “${branch}” holds pushes made elsewhere since this computer’s last${tip ? ` (${shortCommit(tip)})` : ''}. Pushing keeps them in the branch’s history, with your website as it is now on top.`,
        detail:
          'Pull them to bring them here first. Pulling only reads the branch: it changes nothing at the host, and leaves your website as it is.'
      };
    case 'diverged':
      return {
        tone: 'danger',
        message: `The branch “${branch}” holds history of its own${tip ? ` (${shortCommit(tip)})` : ''}, which this project didn’t push, so pushing will leave it as it is.`,
        detail: tip
          ? 'Publish over it to put your website on the branch with that history kept beneath it (its files are replaced; nothing is lost from its history), or connect again with another branch, such as gh-pages.'
          : 'Push to a branch that is empty or holds only this project’s pushes, such as gh-pages: connect again with that branch.'
      };
  }
}

/** The question a push asks before it writes anything (#4623): taken back unanswered once it no longer applies. */
const CONFIRM_KEY = 'git-publish-confirm';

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
type Consent = { kind: 'go'; over?: string; shared: boolean } | { kind: 'cancel' } | { kind: 'said'; outcome: Outcome };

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
  shown = true,
  onConnected
}: {
  workspaceKey: string | undefined;
  readOnly: boolean;
  blocked: boolean;
  otherBusy: boolean;
  busy: GitBusy | null;
  onBusy: (b: GitBusy | null) => void;
  /** Set to how a publish is stopped, for the dialog's Escape. */ stopper?: MutableRefObject<(() => void) | null>;
  /** Chosen as the destination. */ shown?: boolean;
  /** Told whether a repository is connected, once that is read: Publish to web opens on it for a project that publishes there. */ onConnected?: (
    connected: boolean
  ) => void;
}) {
  const bodyId = useId();
  const formId = useId();
  // Read as the dialog opens, shown or not, so the dialog knows whether this project publishes to a repository; kept
  // from then on, so switching destinations never loses what is being typed.
  const open = true;
  // What the host said when connecting failed, under the fields.
  const [connectProblem, setConnectProblem] = useState('');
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
  const outcomeRef = useRef<HTMLDivElement>(null);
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
  const load = async (opening = workspaceKey) => {
    const n = ++asked.current;
    const r = await api.project.gitRemoteStatus().catch(() => null);
    if (key.current !== opening || n !== asked.current) return;
    // Only an answer shaped as one is shown: anything else is no connection the section can name.
    if (r?.ok === true && (r.remote === null || typeof r.remote?.bindingId === 'string')) setRemote(r.remote);
    else {
      setRemote(null);
      if (r?.ok === false && typeof r.message === 'string') setOutcome({ tone: 'danger', message: r.message });
    }
  };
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
    if (remote !== undefined) told.current?.(!!remote);
  }, [remote]);
  const anyBusy = otherBusy || !!busy;
  // Where focus goes once the work ends: the outcome to read.
  const settle = useRef(false);
  useEffect(() => {
    if (busy || !settle.current) return;
    settle.current = false;
    outcomeRef.current?.focus();
  }, [busy, outcome]);
  const say = (o: Outcome | null) => {
    settle.current = !!o;
    setOutcome(o);
  };
  const branchProblem = branch ? publishBranchProblem(branch) : null;
  const authorProblem = authorNameProblem(authorName) ?? authorEmailProblem(authorEmail);
  const askingAuthor = author === null || editingAuthor;

  const saveAuthor = async (e: FormEvent) => {
    e.preventDefault();
    setAuthorTried(true);
    if (anyBusy || authorProblem) return;
    authorAsked.current++;
    onBusy('author');
    try {
      const r = await api.project.gitSetPublicationAuthor({ name: authorName.trim(), email: authorEmail.trim() });
      if (r.ok) {
        setAuthor(r.author);
        setEditingAuthor(false);
        setAuthorTried(false);
        say({ tone: 'ok', message: `Commits are now by ${r.author.name} <${r.author.email}>.` });
      } else say({ tone: 'danger', message: r.message });
    } catch {
      say({ tone: 'danger', message: 'Who you push as could not be saved.' });
    } finally {
      onBusy(null);
    }
  };
  const missing = !url.trim()
    ? 'Give the repository’s https:// address.'
    : !username.trim()
      ? 'Give the username to sign in with.'
      : !token.trim()
        ? 'Give an access token that can push to the repository.'
        : null;
  // The field a missing value is about: said under the fields and tied to that one.
  const missingField = !url.trim() ? 'url' : !username.trim() ? 'user' : !token.trim() ? 'token' : null;
  const formProblem = branchProblem ?? missing;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    // Who publishes, new or being changed, is saved with the connection: checked first, its fold opened on a problem.
    const authorPending = author === null || editingAuthor;
    if (authorPending) setAuthorTried(true);
    if (!branchProblem && missingField) requestAnimationFrame(() => document.getElementById(`${formId}-${missingField}`)?.focus());
    if (anyBusy || readOnly || formProblem) return;
    if (authorPending && authorProblem) {
      setMoreOpen(true);
      return;
    }
    const opening = workspaceKey;
    onBusy('connect');
    try {
      // The name and email it suggests (from the user's own Git settings) are kept as the repository is connected, so
      // Publish is not held back by a form the author never saw.
      if (authorPending) {
        authorAsked.current++;
        const a = await api.project.gitSetPublicationAuthor({ name: authorName.trim(), email: authorEmail.trim() }).catch(() => null);
        if (!a?.ok) {
          setMoreOpen(true);
          say({ tone: 'danger', message: a && !a.ok ? a.message : 'Who you push as could not be saved.' });
          return;
        }
        setAuthor(a.author);
        setEditingAuthor(false);
        setAuthorTried(false);
      }
      const r = await api.project.gitRemoteConnect({ url: url.trim(), username: username.trim(), token, ...(branch ? { branch } : {}) });
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(r.remote);
        // Kept by the main process alone from now on.
        setToken('');
        setTried(false);
        setConnectProblem('');
        say({
          tone: 'ok',
          message: `Connected. Pushing sends the website’s source to the branch “${r.remote?.branch ?? branch}”.`,
          detail: 'Check what the branch holds before pushing to one with other history.'
        });
      } else if (r.code === 'auth-rejected') {
        // A refused credential is said under the token, with focus there to correct it or paste it again.
        setConnectProblem(r.message);
        requestAnimationFrame(() => document.getElementById(`${formId}-token`)?.focus());
      } else say({ tone: 'danger', message: r.message });
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The repository could not be connected.' });
    } finally {
      onBusy(null);
    }
  };

  const check = async () => {
    if (anyBusy || !remote) return;
    const opening = workspaceKey;
    const shown = remote;
    onBusy('check');
    try {
      const r: GitRemoteCheckResult = await api.project.gitRemoteCheck(shown.bindingId);
      if (key.current !== opening) return;
      if (r.ok) {
        const action = branchAction(shown.bindingId, r.relation, r.tip, r.local ?? null);
        say({ ...relationText(r.relation, shown.branch, r.tip), ...(action ? { action } : {}) });
      } else say({ tone: 'danger', message: r.message });
      if (!r.ok && r.code === 'not-bound') void load(opening);
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The repository could not be checked.' });
    } finally {
      onBusy(null);
    }
  };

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
    // Publishing over the host's history is asked every time; a shared branch holding commits, until the author says to
    // stop asking for it (#4623). Either is checked again first, so the question is about the branch as it is now.
    const shared = !over && isSharedBranch(shown.branch);
    // Taken as it starts: a yes is kept for the project it was asked in, whatever is open by the time it comes.
    const rememberKey = shared ? openSharedBranchKey(shown) : null;
    const remembered = shared && sharedBranchRemembered(rememberKey);
    // Where focus goes back to once a question is cancelled, should what had it (Stop pushing) be gone by then.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const asks = !!over || (shared && !remembered);
    onBusy('publish');
    setImporting(host ?? null);
    // What the section said stays until the author says yes: a Cancel leaves it as it was.
    if (asks) setAsking(true);
    else say(null);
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
          ? { kind: 'said', outcome: { tone: 'danger', message: 'The repository could not be checked.' } }
          : { kind: 'cancel' };
      }
      mine.checking = false;
      if (!current()) return { kind: 'cancel' };
      if (!r.ok) {
        if (r.code === 'not-bound') void load(opening);
        return { kind: 'said', outcome: { tone: 'danger', message: r.message } };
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
        if (said.kind === 'said') {
          say(said.outcome);
          return;
        }
        overTip = said.over;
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
            ...(sharedConfirmed ? { sharedBranchConfirmed: true as const } : {})
          });
        }
      );
      const started = await Promise.race([settled, waiting]);
      // The host took it: the site is online, whether or not this section is still there to say so.
      if (started !== 'stopped' && started.ok && started.value?.ok) noteSiteOnline(opening);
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
        // The host's import page, once the branch holds what it builds.
        if (host) void api.app.openExternal(host.url);
        say({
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
                : 'A host that builds from this branch can put the website live from it.',
            ...(r.warnings ?? [])
          ].join(' ')
        });
      } else if (r.code === 'cancelled' || r.code === 'confirm-shared') say({ tone: 'info', message: r.message });
      else if (r.code === 'diverged') {
        // The branch went its own way: said as a check says it, with publishing over it on offer (#3896).
        // Asked to push for a host to import (#3820): publishing over it is for that host too.
        const action = branchAction(shown.bindingId, 'diverged', r.actual ?? null, null);
        say({
          ...relationText('diverged', shown.branch, r.actual ?? null),
          ...(action ? { action: action.kind === 'over' && host ? { ...action, host: host.provider } : action } : {})
        });
      } else
        say({
          tone: 'danger',
          message: r.message,
          ...(r.code === 'outcome-unknown'
            ? { detail: 'Check the repository to see whether it arrived.' }
            : r.code === 'conflict' && over
              ? { detail: 'Check the branch again to see what it holds now.' }
              : {})
        });
      // What the host took, kept with the connection: read again.
      void load(opening);
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The website could not be pushed.' });
    } finally {
      if (attempt.current === mine) attempt.current = null;
      setAsking(false);
      setImporting(null);
      onBusy(null);
    }
  };

  /** Bring the pushes made elsewhere into this project (#3896), from the publication and to the commit the check showed. */
  const pull = async (action: Extract<BranchAction, { kind: 'pull' }>) => {
    if (anyBusy || readOnly || !remote || action.bindingId !== remote.bindingId) return;
    const opening = workspaceKey;
    const shown = remote;
    if (!opening) return;
    onBusy('pull');
    say(null);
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
      else if (r.code === 'diverged') {
        const over = branchAction(shown.bindingId, 'diverged', r.actual ?? null, null);
        say({ ...relationText('diverged', shown.branch, r.actual ?? null), ...(over ? { action: over } : {}) });
      } else
        say({
          tone: 'danger',
          message: r.message,
          ...(r.code === 'conflict' ? { detail: 'Check the branch again to see what it holds now.' } : {})
        });
      if (!r.ok && r.code === 'not-bound') void load(opening);
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The branch could not be pulled.' });
    } finally {
      onBusy(null);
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
    onBusy('disconnect');
    try {
      const r = await api.project.gitRemoteDisconnect();
      if (key.current !== opening) return;
      if (r.ok) {
        setRemote(null);
        say({ tone: 'info', message: 'Disconnected. The token saved for this repository was forgotten; nothing at the host was changed.' });
      } else say({ tone: 'danger', message: r.message });
    } catch {
      if (key.current === opening) say({ tone: 'danger', message: 'The repository could not be disconnected.' });
    } finally {
      onBusy(null);
    }
  };

  const busyText =
    busy === 'author'
      ? 'Saving…'
      : busy === 'connect'
        ? 'Connecting…'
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
              : busy === 'disconnect'
                ? 'Disconnecting…'
                : '';
  const shownProblem = tried ? formProblem : branchProblem;
  const shownAuthorProblem = authorTried ? authorProblem : null;

  const authorForm = (
    <form
      className="git-publish-form git-publish-author"
      onSubmit={(e) => void saveAuthor(e)}
      noValidate
      data-testid="git-publish-author-form"
    >
      <fieldset disabled={anyBusy}>
        <span className="field-hint" id={`${formId}-author-hint`}>
          Pushed commits name you as their author. Use the name and email of the Git account that can deploy the site: Vercel, for one,
          builds a private repository’s commits only from authors it knows.
        </span>
        <div className="git-publish-pair">
          <div className="field">
            <label htmlFor={`${formId}-author-name`}>Your name</label>
            <input
              id={`${formId}-author-name`}
              className="input"
              autoComplete="name"
              autoFocus={editingAuthor}
              aria-describedby={[...(shownAuthorProblem ? [`${formId}-author-problem`] : []), `${formId}-author-hint`].join(' ')}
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
              aria-describedby={[...(shownAuthorProblem ? [`${formId}-author-problem`] : []), `${formId}-author-hint`].join(' ')}
              value={authorEmail}
              aria-invalid={(!!shownAuthorProblem && !authorNameProblem(authorName) && !!authorEmailProblem(authorEmail)) || undefined}
              onChange={(e) => setAuthorEmail(e.target.value)}
            />
          </div>
        </div>
        {shownAuthorProblem && <HostProblem id={`${formId}-author-problem`}>{shownAuthorProblem}</HostProblem>}
        <div className="git-publish-actions">
          <button type="submit" className="btn" aria-disabled={anyBusy || undefined}>
            Save author
          </button>
          {author && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setEditingAuthor(false);
                setAuthorTried(false);
                setAuthorName(author.name);
                setAuthorEmail(author.email);
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
  // Who publishes, inside the connect form while not connected: saved as the repository is connected.
  const authorFields = (
    <div className="git-publish-author" data-testid="git-publish-author-form">
      <span className="field-hint" id={`${formId}-author-hint`}>
        The name and email of the Git account that can deploy the site. Vercel, for one, builds a private repository’s commits only from
        authors it knows.
      </span>
      <div className="git-publish-pair">
        <div className="field">
          <label htmlFor={`${formId}-author-name`}>Your name</label>
          <input
            id={`${formId}-author-name`}
            className="input"
            autoComplete="name"
            aria-describedby={[...(shownAuthorProblem ? [`${formId}-author-problem`] : []), `${formId}-author-hint`].join(' ')}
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
            aria-describedby={[...(shownAuthorProblem ? [`${formId}-author-problem`] : []), `${formId}-author-hint`].join(' ')}
            value={authorEmail}
            aria-invalid={(!!shownAuthorProblem && !authorNameProblem(authorName) && !!authorEmailProblem(authorEmail)) || undefined}
            onChange={(e) => setAuthorEmail(e.target.value)}
          />
        </div>
      </div>
      {shownAuthorProblem && <HostProblem id={`${formId}-author-problem`}>{shownAuthorProblem}</HostProblem>}
    </div>
  );
  const authorLine = author && !editingAuthor && (
    <p className="host-panel-text" data-testid="git-publish-author">
      Pushed as <strong>{author.name}</strong> &lt;{author.email}&gt;.{' '}
      <button type="button" className="link-btn" aria-disabled={anyBusy || undefined} onClick={() => !anyBusy && setEditingAuthor(true)}>
        Change
      </button>
    </p>
  );
  const hostsHelp = (
    <Disclosure className="host-panel-more" summary="Build it at Cloudflare, Netlify or Vercel" testId="git-publish-hosts">
      <p className="host-panel-text">
        Each can build the site from this repository and publish it on every push, when the repository is on a Git host they connect to,
        such as GitHub or GitLab. Import the repository there, and choose the branch shown here as its production branch.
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
              aria-disabled={anyBusy || blocked || readOnly || !remote || undefined}
              data-testid={`git-publish-import-${h.provider}`}
              onClick={() => void (!readOnly && remote && publish({ host: h }))}
            >
              Push and import to {h.name}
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
  return (
    <section className="git-publish host-panel" aria-labelledby={`${bodyId}-title`} data-testid="git-publish">
      <HostHead
        mark={<GitBranch className="host-panel-mark" aria-hidden />}
        title="Git repository"
        titleId={`${bodyId}-title`}
        connected={!!remote}
        status={remote === undefined ? (open ? 'Checking…' : '') : remote ? `Connected to ${remote.branch}` : 'Not connected'}
        statusTestId="git-publish-state"
      >
        {remote && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-disabled={anyBusy || readOnly || undefined}
            onClick={() => void disconnect()}
          >
            Disconnect
          </button>
        )}
      </HostHead>
      <div className="git-publish-body" id={bodyId} hidden={!open}>
        {remote === undefined ? (
          open && <p className="git-publish-empty">Loading…</p>
        ) : remote ? (
          <>
            <dl className="git-publish-binding">
              <dt>Repository</dt>
              <dd>
                <code>{remote.url}</code>
              </dd>
              <dt>Branch</dt>
              <dd>
                <GitBranch size={12} aria-hidden /> <code>{remote.branch}</code>
              </dd>
              <dt>Last confirmed</dt>
              <dd>{remote.acknowledged ? `${shortCommit(remote.acknowledged.commit)}, ${takenAt(remote.acknowledged.at)}` : 'Not yet'}</dd>
            </dl>
            {author === undefined ? null : askingAuthor ? authorForm : authorLine}
            <div className="git-publish-actions">
              <button
                type="button"
                className="btn btn-primary"
                aria-disabled={anyBusy || blocked || !author || editingAuthor || undefined}
                onClick={() => void publish()}
              >
                Push to branch
              </button>
              <button type="button" className="btn" aria-disabled={anyBusy || undefined} onClick={() => void check()}>
                Check branch
              </button>
            </div>
          </>
        ) : (
          <>
            <form id={formId} className="git-publish-form host-panel-form" onSubmit={(e) => void connect(e)} noValidate>
              <p className="host-panel-text">
                Send your website’s SvelteKit source to a branch of a Git repository for a host that builds from it: Cloudflare, Netlify,
                Vercel, GitLab Pages or your own server. A branch with history of its own is never overwritten.
              </p>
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
                    aria-invalid={(tried && missingField === 'url') || undefined}
                    aria-describedby={tried && !branchProblem && missingField === 'url' ? `${formId}-problem` : undefined}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </div>
                <div className="git-publish-pair">
                  <div className="field">
                    <label htmlFor={`${formId}-user`}>Username</label>
                    <input
                      id={`${formId}-user`}
                      className="input"
                      autoComplete="off"
                      spellCheck={false}
                      value={username}
                      aria-invalid={(tried && missingField === 'user') || undefined}
                      aria-describedby={tried && !branchProblem && missingField === 'user' ? `${formId}-problem` : undefined}
                      onChange={(e) => setUsername(e.target.value)}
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
                      aria-invalid={!!connectProblem || (tried && missingField === 'token') || undefined}
                      aria-describedby={[
                        ...(connectProblem ? [`${formId}-connect-problem`] : []),
                        ...(shownProblem && !branchProblem && missingField === 'token' ? [`${formId}-problem`] : []),
                        `${formId}-token-hint`
                      ].join(' ')}
                      onChange={(e) => (setToken(e.target.value), setConnectProblem(''))}
                    />
                  </div>
                </div>
                {connectProblem && <HostProblem id={`${formId}-connect-problem`}>{connectProblem}</HostProblem>}
                {shownProblem && !branchProblem && <HostProblem id={`${formId}-problem`}>{shownProblem}</HostProblem>}
                <span className="field-hint" id={`${formId}-token-hint`}>
                  The access token is kept on this computer, outside your website’s files, and never shown again.
                </span>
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
                      aria-describedby={[
                        ...(shownProblem === branchProblem && shownProblem ? [`${formId}-problem`] : []),
                        `${formId}-branch-hint`
                      ].join(' ')}
                      onChange={(e) => setBranch(e.target.value)}
                    />
                    <span className="field-hint" id={`${formId}-branch-hint`}>
                      Left empty, an empty repository gets its host’s default branch (main when it names none), and one with history gets “
                      {DEFAULT_PUBLISH_BRANCH}”, a branch of its own. A branch you name, such as gh-pages, must be empty or hold only this
                      project’s pushes.
                    </span>
                  </div>
                  {author !== undefined && (editingAuthor || author === null ? authorFields : authorLine)}
                </Disclosure>
                {shownProblem && branchProblem && <HostProblem id={`${formId}-problem`}>{shownProblem}</HostProblem>}
                <div className="git-publish-actions">
                  <button type="submit" className="btn btn-primary" aria-disabled={anyBusy || readOnly || undefined}>
                    {busy === 'connect' ? 'Testing…' : 'Test and connect'}
                  </button>
                </div>
              </fieldset>
            </form>
          </>
        )}
        <span className="git-publish-hint host-panel-status" role="status">
          {busy && (
            <>
              <Spinner decorative /> {busyText}
            </>
          )}
        </span>
        {(busy === 'publish' || busy === 'pull') && (
          <div className="git-publish-actions">
            <button type="button" className="btn" aria-disabled={stopping || undefined} onClick={stop}>
              {stopping ? 'Stopping…' : busy === 'pull' ? 'Stop pulling' : 'Stop pushing'}
            </button>
          </div>
        )}
        {/* Still shown while a push asks about the branch (#4623), so a Cancel leaves the section as it was. */}
        {outcome && (!busy || (busy === 'publish' && asking)) && (
          <div
            ref={outcomeRef}
            tabIndex={-1}
            className={`scope-note ${outcome.tone === 'ok' ? 'shared' : outcome.tone === 'info' ? 'instance' : 'danger'} git-publish-outcome`}
            role={outcome.tone === 'danger' ? 'alert' : 'status'}
            data-testid="git-publish-outcome"
          >
            {outcome.tone === 'ok' ? <CircleCheck /> : outcome.tone === 'info' ? <Info /> : <CircleAlert />}
            <div className="export-note-body">
              <strong>{outcome.message}</strong>
              {outcome.detail && <span id={`${bodyId}-detail`}>{outcome.detail}</span>}
              {remote && outcome.action?.bindingId === remote.bindingId && (
                <div className="git-publish-actions" data-testid="git-publish-recovery">
                  {outcome.action.kind === 'pull' ? (
                    <button
                      type="button"
                      className="btn"
                      aria-describedby={outcome.detail ? `${bodyId}-detail` : undefined}
                      aria-disabled={anyBusy || readOnly || undefined}
                      onClick={() => outcome.action?.kind === 'pull' && void pull(outcome.action)}
                    >
                      Pull from branch
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      aria-describedby={outcome.detail ? `${bodyId}-detail` : undefined}
                      aria-disabled={anyBusy || blocked || !author || editingAuthor || undefined}
                      onClick={() =>
                        outcome.action?.kind === 'over' &&
                        void publish({
                          over: outcome.action,
                          host: GIT_HOSTS.find((h) => h.provider === (outcome.action?.kind === 'over' ? outcome.action.host : undefined))
                        })
                      }
                    >
                      Publish over “{remote.branch}”
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {remote !== undefined && hostsHelp}
      </div>
    </section>
  );
}
