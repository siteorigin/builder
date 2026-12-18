/**
 * The website's Public URL against the address its publish target is served at (#2641), in the Publish dialog. A publish
 * with no Public URL (or a placeholder one) sets it to that address before the website is built, as an edit like any
 * other, and says so; where the host has no address to give, or the edit can't be made, the author is asked first. A
 * Public URL that is another address is said, with the switch to the live one and a way to keep it. It never changes
 * without being said.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleCheck, Info, TriangleAlert } from 'lucide-react';
import {
  HOSTING_PROVIDER_LABELS,
  webServerAddressStandIn,
  webServerPublicUrl,
  type HostingBinding,
  type HostingProductionUrlResult
} from '@shared/hosting';
import { checkPublicUrl, hostPublicUrl, publicUrl, publicUrlStanding, publicUrlUnset, siteMount } from '@shared/public-url';
import { api, applyOps, getState, keepPublicUrl, toast, useStore } from '../store';
import { DESIGN_CHANGED } from '../lib/canvas-branch';
import { contentMode } from '../lib/content-mode';
import type { PublishPress } from './PublishPanel';

/** What the host said of the target's address: the address, or none, with why when it didn't say. */
interface Answer {
  url: string | null;
  message: string;
  /** The project no longer publishes to the target asked about. */
  moved?: boolean;
  /** The address the host gave when it is a stand-in (`https://example.com`, #4728), which `url` never is. */
  standIn?: string;
}

const NOT_READ = 'The host didn’t say where the site is served.';

function answerOf(r: HostingProductionUrlResult | null): Answer {
  if (r?.ok !== true) return { url: null, message: typeof r?.message === 'string' ? r.message : NOT_READ, moved: r?.code === 'not-bound' };
  if (r.url === null) return { url: null, message: '' };
  const url = hostPublicUrl(r.url);
  if (url) return { url, message: '' };
  const given = webServerPublicUrl(r.url);
  return { url: null, message: NOT_READ, ...(given && webServerAddressStandIn(given) ? { standIn: given } : {}) };
}

/** Why the author is asked for the address: what the host said of it, for the target asked about. */
interface Ask extends Answer {
  key: string;
  /** How Publish was pressed for the publish that asked: answered, that publish goes on the same way (#3882). */
  press?: PublishPress;
}

/** A publish asked for from the ask form once it is answered: its target, and the Public URL it goes with unset. */
export interface PublishResume {
  key: string;
  /** The saved Public URL the author chose to publish as it is, though it counts as none; null when one was saved. */
  without: string | null;
  /** How Publish was pressed for the publish that asked (a preview, say): never how another was pressed since. */
  press?: PublishPress;
}

/** What one publish was asked with, taken as it was asked for: nothing of it carries to the next. */
export interface PublishAsked {
  /** The target it was asked for: nothing is read or set for it once the dialog shows another. */
  key: string | null;
  /** The saved Public URL, when it had been shown against the target's address; else null. */
  seen: string | null;
  without: string | null;
  /** How Publish was pressed for it, kept with the question it may ask. */
  press?: PublishPress;
}

export interface PublicAddress {
  /** The open project and its target, which everything below was read or asked for; null when there is none to read. */
  key: string | null;
  host: string;
  /**
   * The website is published there only at this address: a folder on the author's own web server, reached at the
   * Public URL its author gave (#2659). Keeping another Public URL is not offered.
   */
  fixed: boolean;
  /** The target's address as last read, or null until then and when the host has none to give. */
  live: string | null;
  ask: Ask | null;
  /** The address the Public URL was set to here, to say so. */
  told: string | null;
  /** The website went live since `told` was set: until then its files still hold the address before it (#6871). */
  toldLive: boolean;
  /** What a publish is asked with, taken as Publish is pressed (`without`: from the ask form). */
  asked(without: string | null, press?: PublishPress): PublishAsked;
  /**
   * Asked once a publish's edits are saved, before anything is built: the Public URL to build with ("" for none), or
   * null to stop there. `stopped` says the publish was called off meanwhile, so nothing is changed for it.
   */
  prepare(asked: PublishAsked, stopped: () => boolean): Promise<string | null>;
  /** Set the Public URL, as an edit of the project as it is now. False when it wasn't made (said where edits say it). */
  save(url: string): Promise<boolean>;
  /** Ask the host for the target's live address again, dropping any earlier read. */
  refresh(): void;
  /** The question answered without an address. */
  dismiss(): void;
}

/**
 * The target's address for the dialog opened on `opening`, read while its host is connected (`readable`), and again
 * after each publish that goes live (`delivered`: the one just said, before the target's own receipt is read again).
 * `wentLive` names the result on show of a publish that went live there, one name for each.
 */
export function usePublicAddress(
  opening: string | undefined,
  binding: HostingBinding | null,
  readable: boolean,
  delivered?: string,
  wentLive?: string
): PublicAddress {
  const key = opening && binding && readable ? `${opening}\n${binding.id}` : null;
  const deployed = delivered ?? binding?.receipt?.deployId ?? '';
  const current = useRef(key);
  current.current = key;
  const fixed = useRef(false);
  fixed.current = !!binding?.server;
  const [read, setRead] = useState<(Answer & { key: string }) | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  // `before`: the result on show as it was set, which says nothing of it; `live`: a publish has gone live with it since.
  const [told, setTold] = useState<{ key: string | null; url: string; before?: string; live?: true } | null>(null);
  const shownLive = useRef(wentLive);
  shownLive.current = wentLive;
  const going = useRef<{ key: string; answer: Promise<Answer> } | null>(null);
  const latest = useRef<{ key: string; answer: Promise<Answer> } | null>(null);
  // The target whose address has been read and shown since it was last asked about.
  const answered = useRef<string | null>(null);

  // One read at a time for a target; what comes back for another target, or after a later read, is not shown.
  const readNow = useCallback(function readNow(): Promise<Answer> {
    const at = current.current;
    if (!at) return Promise.resolve({ url: null, message: '' });
    if (going.current?.key === at) return going.current.answer;
    const asked: { key: string; answer: Promise<Answer> } = { key: at, answer: undefined as never };
    going.current = asked;
    latest.current = asked;
    asked.answer = Promise.resolve()
      // Of the target shown here and no other: one changed meanwhile is not answered for.
      .then(() => api.project.hostingProductionUrl(at.slice(at.indexOf('\n') + 1)))
      .catch(() => null)
      .then((r) => {
        const answer = answerOf(r);
        // Overtaken by a later read of the same target: return that later read's answer without starting another.
        if (going.current !== asked) return latest.current?.key === at && latest.current !== asked ? latest.current.answer : answer;
        going.current = null;
        if (current.current === at) {
          // Only an address can have been seen against the Public URL.
          answered.current = answer.url ? at : null;
          setRead({ key: at, ...answer });
        }
        return answer;
      });
    return asked.answer;
  }, []);

  const refresh = useCallback(() => {
    // What was read before this change, or for another target, is no longer acted on: asked again.
    going.current = null;
    latest.current = null;
    answered.current = null;
    setRead(null);
    void readNow();
  }, [readNow]);

  useEffect(() => {
    refresh();
  }, [key, deployed, refresh]);

  // Kept once seen: the result that says it went live is put away by the next publish.
  useEffect(() => {
    if (wentLive) setTold((t) => (t && t.key === current.current && !t.live && t.before !== wentLive ? { ...t, live: true } : t));
  }, [wentLive]);

  // What was asked of one target is not asked again once the dialog has shown another.
  useEffect(() => setAsk(null), [key]);

  const save = useCallback(
    async (url: string) => {
      const snap = getState().snapshot;
      if (!snap || snap.workspaceKey !== opening) return false;
      if (!(await applyOps([{ type: 'site.update', baseUrl: url }], 'Set the Public URL', undefined, snap.revision))) return false;
      setTold({ key: current.current, url, before: shownLive.current });
      setAsk(null);
      return true;
    },
    [opening]
  );

  const asked = useCallback(
    (without: string | null, press?: PublishPress): PublishAsked => ({
      key: current.current,
      seen: answered.current && answered.current === current.current ? (getState().snapshot?.state.site.baseUrl ?? '') : null,
      without,
      ...(press ? { press } : {})
    }),
    []
  );

  const prepare = useCallback(
    async ({ key: asking, seen, without, press }: PublishAsked, stopped: () => boolean) => {
      const at = current.current;
      const snap = getState().snapshot;
      const dialog = getState().modal;
      // Set the other way, or to another site, since it was asked: the publish says so, and nothing is set for it.
      if (!at || at !== asking || !snap) return null;
      const saved = snap.state.site.baseUrl ?? '';
      // As the author saw it when they asked: a Public URL already shown against the address, or none, chosen as it is.
      // One with a folder is read again: it is never published at an address served from another folder.
      if (saved === (publicUrlUnset(saved) ? without : seen) && !folderOf(saved)) return saved;
      const answer = await readNow();
      const now = getState().snapshot;
      // Called off, or the project, the target or the dialog gone while the host answered: nothing is changed.
      if (stopped() || !now || now.workspaceKey !== snap.workspaceKey || getState().modal !== dialog || current.current !== at) return null;
      const latest = now.state.site.baseUrl ?? '';
      // Published elsewhere now: nothing is asked or set for the target shown, and main refuses the publish, saying so.
      if (answer.moved) return latest;
      // A web server folder saved at a stand-in address publishes nowhere, whatever the Public URL (#4728): its Website
      // address is what changes, so that is asked for.
      if (fixed.current && answer.standIn) {
        setAsk({ key: at, ...answer, ...(press ? { press } : {}) });
        return null;
      }
      if (!publicUrlUnset(latest)) {
        // The host serves the website from another folder than the one it is built for (#2916): its pages would load from
        // none, so nothing is published until the two agree.
        if (answer.url && folderOf(latest) !== folderOf(answer.url)) return null;
        // Another address, not yet said or kept: it is said first, and the next publish goes.
        const kept = getState().keptPublicUrl;
        return answer.url && publicUrlStanding(latest, answer.url) === 'other' && !(kept?.url === latest && kept.live === answer.url)
          ? null
          : latest;
      }
      if (contentMode(now) || !answer.url) {
        setAsk({ key: at, ...answer, ...(press ? { press } : {}) });
        return null;
      }
      return (await save(answer.url)) ? answer.url : null;
    },
    [readNow, save]
  );

  const dismiss = useCallback(() => setAsk(null), []);

  return {
    key,
    host: binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '',
    fixed: !!binding?.server,
    live: read && read.key === key ? read.url : null,
    ask: ask && ask.key === key ? ask : null,
    told: told && told.key === key ? told.url : null,
    toldLive: !!told && told.key === key && (!!told.live || (!!wentLive && wentLive !== told.before)),
    asked,
    prepare,
    save,
    refresh,
    dismiss
  };
}

/** The control pressed goes with its note: focus moves to the first one of the note that took its place. */
const focusSoon = (testId: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${testId}"] button:not(:disabled)`)?.focus());

/** The path a public URL is served under ("/handbook" set alone included), "" at the root of its host. */
const folderOf = (url: string) => siteMount({ baseUrl: url });
/** Whether a saved Public URL is a folder alone ("/handbook"), with no address. */
const folderAlone = (url: string) => !!folderOf(url) && !publicUrl({ baseUrl: url });

/** The address asked for, when it can't be read or set: typed and saved, or the publish goes without it. */
function AskPublicUrl({
  address,
  ask,
  saved,
  editable,
  disabled,
  onPublish
}: {
  address: PublicAddress;
  ask: Ask;
  saved: string;
  editable: boolean;
  disabled: boolean;
  onPublish: (resume: PublishResume) => void;
}) {
  const ids = useId();
  const contentOn = useStore((s) => contentMode(s.snapshot));
  const [value, setValue] = useState(ask.url ?? '');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const off = disabled || saving;
  const settable = editable && !contentOn;
  /** Make the edit, then publish: the publish goes only once it has landed, to the target asked about. */
  const then = async (url: string, without: string | null) => {
    setSaving(true);
    // The design it was pressed on (#5406): another put on the canvas while the address is saved publishes nothing.
    const seen = getState().snapshot?.designPuts;
    try {
      if (!(await address.save(url))) return;
      if (getState().snapshot?.designPuts !== seen) return void toast(DESIGN_CHANGED, 'info');
      onPublish({ key: ask.key, without, ...(ask.press ? { press: ask.press } : {}) });
    } finally {
      setSaving(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (off || !settable) return;
    const check = checkPublicUrl(value);
    if (!check.ok) return setProblem(check.message);
    if (publicUrlUnset(check.url)) return setProblem('Enter the address visitors will use, such as https://www.yourbusiness.com.');
    setProblem('');
    void then(check.url, null);
  };
  const publishWithout = () => {
    // A placeholder saved would be built into every page: it is taken out first, where it can be.
    if (saved && settable) return void then('', '');
    address.dismiss();
    onPublish({ key: ask.key, without: saved, ...(ask.press ? { press: ask.press } : {}) });
  };
  const why = contentOn
    ? 'Content mode is on, so the Public URL can’t be set here.'
    : ask.url
      ? `${address.host} serves the website at ${ask.url}.`
      : ask.message
        ? `SiteOrigin Studio couldn’t read it from ${address.host}. ${ask.message}`
        : `${address.host} has no address for this site yet.`;
  return (
    <form
      className="scope-note info export-blocker"
      data-testid="publish-ask-url"
      aria-labelledby={`${ids}-title`}
      noValidate
      onSubmit={submit}
    >
      <TriangleAlert aria-hidden />
      <div className="export-note-body">
        <span className="export-blocker-text" id={`${ids}-why`}>
          <strong id={`${ids}-title`}>{contentOn ? 'The website has no Public URL yet.' : 'What is this website’s address?'}</strong>
          <span>{why} Search engines, social previews, the sitemap and RSS need it.</span>
        </span>
        {!contentOn && (
          <div className="field">
            <label htmlFor={`${ids}-url`}>Public URL</label>
            <input
              id={`${ids}-url`}
              className="input"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://www.yourbusiness.com"
              value={value}
              readOnly={off || !settable}
              aria-invalid={!!problem || undefined}
              aria-describedby={problem ? `${ids}-problem` : `${ids}-why`}
              onChange={(e) => (setValue(e.target.value), setProblem(''))}
            />
            {problem && (
              <span className="field-error" id={`${ids}-problem`} role="alert">
                {problem}
              </span>
            )}
          </div>
        )}
        <span className="export-blocker-actions">
          {!contentOn && (
            <button type="submit" className="btn btn-primary" disabled={off || !settable}>
              Save and publish
            </button>
          )}
          <button type="button" className="btn" disabled={off} aria-describedby={`${ids}-why`} onClick={publishWithout}>
            {!saved ? 'Publish without it' : settable ? `Remove ${saved} and publish` : `Publish with ${saved}`}
          </button>
        </span>
      </div>
    </form>
  );
}

/**
 * A web server folder saved at a stand-in address (#4728): it publishes only there, and nothing can be published there,
 * so no Public URL typed here or taken out would publish. Its Website address is changed instead, under Web server.
 */
function ChangeWebServerAddress({
  address,
  standIn,
  disabled,
  onChange
}: {
  address: PublicAddress;
  standIn: string;
  disabled: boolean;
  onChange?: () => void;
}) {
  const ids = useId();
  return (
    <div className="scope-note info export-blocker" data-testid="publish-change-address">
      <TriangleAlert aria-hidden />
      <div className="export-note-body">
        <span className="export-blocker-text" id={`${ids}-why`}>
          <strong>
            This website can’t be published at <bdi dir="ltr">{shortAddress(standIn)}</bdi>
          </strong>
          <span>
            {address.host} reaches the folder at <bdi dir="ltr">{standIn}</bdi>, but {webServerAddressStandIn(standIn)}. Change Website
            address to the address visitors use, then publish.
          </span>
        </span>
        {onChange && (
          <span className="export-blocker-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={disabled}
              aria-describedby={`${ids}-why`}
              onClick={() => (address.dismiss(), onChange())}
            >
              Change Website address
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** An address as an author reads it: no https://, no trailing slash (www.example.com, example.netlify.app/blog). */
const shortAddress = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/**
 * The Public URL's notes among the dialog's readiness checks. `editable` while the project can be changed (Content mode
 * aside, which is said); `publishing` on Publish to web, where the address is asked for; `onPublish` publishes once it
 * is answered.
 */
export function PublicUrlNotes({
  address,
  editable,
  disabled,
  publishing,
  inReceipt = false,
  onPublish,
  onChangeAddress
}: {
  address: PublicAddress;
  editable: boolean;
  disabled: boolean;
  publishing: boolean;
  /** The address just set is said with the receipt of the publish that set it: here it is only heard. */
  inReceipt?: boolean;
  onPublish: (resume: PublishResume) => void;
  /** Open the web server's controls on Website address, for a folder saved at a stand-in address (#4728). */
  onChangeAddress?: () => void;
}) {
  const saved = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  const kept = useStore((s) => s.keptPublicUrl);
  const contentOn = useStore((s) => contentMode(s.snapshot));
  const ids = useId();
  const { live, ask, told, toldLive, host, key, fixed } = address;
  if (!key) return null;
  // A web server folder saved at a stand-in address: its own address is what changes, whatever the Public URL (#4728).
  const standIn = fixed && ask?.standIn ? ask.standIn : null;
  const asking = !!ask && (!!standIn || publicUrlUnset(saved));
  const other = !asking && !!live && publicUrlStanding(saved, live) === 'other';
  // A web server folder publishes only at its own address (#2659): another Public URL is never kept for it.
  const isKept = other && !fixed && kept?.url === saved && kept.live === live;
  // Said while it is still the Public URL: an Undo takes it back.
  // Shown once nothing runs (a publish that set it says it when it has gone live); heard as it happens.
  const said = !asking && !other && !!told && told === saved;
  const saidShown = said && !disabled && !inReceipt;
  const folder = other ? folderOf(saved) : '';
  // Built for a folder the host doesn't serve the website from (#2916): kept, its pages would load from neither address.
  const moves = other && !!live && folder !== folderOf(live);
  return (
    <>
      {asking && publishing && standIn && (
        <ChangeWebServerAddress address={address} standIn={standIn} disabled={disabled} onChange={onChangeAddress} />
      )}
      {asking && publishing && !standIn && (
        <AskPublicUrl
          key={ask.key}
          address={address}
          ask={ask}
          saved={saved}
          editable={editable}
          disabled={disabled}
          onPublish={onPublish}
        />
      )}
      {isKept && (
        <p className="export-health" data-testid="publish-url-kept">
          <span id={`${ids}-kept`}>
            Search and sharing links keep using <bdi dir="ltr">{shortAddress(saved)}</bdi>, as you chose. {host} serves the website at{' '}
            <bdi dir="ltr">{shortAddress(live)}</bdi>.
          </span>
          <button
            type="button"
            className="link-btn export-health-go"
            disabled={disabled}
            aria-describedby={`${ids}-kept`}
            onClick={() => (keepPublicUrl(null), focusSoon('publish-url-mismatch'))}
          >
            Review it again
          </button>
        </p>
      )}
      {other && !isKept && live && (
        <div className="scope-note info export-blocker" data-testid="publish-url-mismatch">
          <Info aria-hidden />
          <div className="export-note-body">
            <span className="export-blocker-text" id={`${ids}-mismatch`}>
              <strong>
                Use <bdi dir="ltr">{live}</bdi> as your website’s address?
              </strong>
              <span>
                {folderAlone(saved) ? (
                  <>
                    {host} serves the website there, but its saved address, <bdi dir="ltr">{saved}</bdi>, names only a folder, so search
                    results and shared links have no address to point to.
                  </>
                ) : (
                  <>
                    {host} serves the website there, but search results and shared links are set to point to{' '}
                    <bdi dir="ltr">{shortAddress(saved)}</bdi>.
                  </>
                )}{' '}
                A change applies when you next publish.
                {moves &&
                  ` ${host} serves it from ${folderOf(live) ? `the ${folderOf(live)} folder` : 'the root of that address'}${folder ? `, not the ${folder} folder it is built for` : ''}, so it can’t be published until it uses this address${folder ? ', or is exported to be served from its folder' : ''}.`}
                {fixed &&
                  ' This web server folder is published only at the address it is reached at: use it, or change the folder’s address under Web server.'}
                {contentOn && ' Content mode is on, so the address can’t be changed here.'}
              </span>
            </span>
            <span className="export-blocker-actions">
              <button
                type="button"
                className="btn"
                disabled={disabled || !editable || contentOn}
                aria-describedby={`${ids}-mismatch`}
                onClick={() =>
                  void address
                    .save(live)
                    .then((ok) => ok && document.querySelector<HTMLElement>('[data-testid="publish-target"] .publish-go')?.focus())
                }
              >
                <span>
                  Use <bdi dir="ltr">{shortAddress(live)}</bdi>
                </span>
              </button>
              {!fixed && !moves && (
                <button
                  type="button"
                  className="btn"
                  disabled={disabled}
                  aria-describedby={`${ids}-mismatch`}
                  onClick={() => (keepPublicUrl({ url: saved, live }), focusSoon('publish-url-kept'))}
                >
                  <span>
                    Keep <bdi dir="ltr">{shortAddress(saved)}</bdi>
                  </span>
                </button>
              )}
            </span>
          </div>
        </div>
      )}
      {/* Always there, so what it says is announced: the address just set, or (heard only) that the two differ. */}
      <p
        className={saidShown ? 'export-url-set' : 'sr-only'}
        role="status"
        data-testid={said && !inReceipt ? 'publish-url-set' : undefined}
      >
        {said ? (
          <>
            <CircleCheck aria-hidden />
            <span>
              {toldLive ? (
                <>
                  Search and sharing links now use <bdi dir="ltr">{told}</bdi>.
                </>
              ) : (
                <>
                  Your website’s address is now <bdi dir="ltr">{told}</bdi>. The website’s files still need publishing before search and
                  sharing links use it.
                </>
              )}{' '}
              Change it in Site settings.
            </span>
          </>
        ) : other && !isKept ? (
          'Search and sharing links are set to use an address other than the live website’s.'
        ) : null}
      </p>
    </>
  );
}
