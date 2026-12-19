import './BackupSettings.css';
/**
 * Whether the project has a copy off this computer, and its automatic backups (#5514): the status Project health and
 * Saved versions show (BackupStatusLine), and Site settings' Backups card in the Project group (BackupSettingsCard),
 * which leads with the same verdict, then what there is to recover from and where, then the controls that set a backup
 * folder, how often and how many, Back up now and Turn off, and last what a backup holds (#6857). Where backups go is
 * this computer's setting, never the project's: a project handed over or synced elsewhere doesn't take it along.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, FolderOpen, PowerOff, Stethoscope, TriangleAlert } from 'lucide-react';
import {
  BACKUP_INTERVALS,
  BACKUP_KEEP_MAX,
  BACKUP_KEEP_MIN,
  DEFAULT_BACKUP_INTERVAL,
  DEFAULT_BACKUP_KEEP,
  backupPlace,
  backupSummary,
  folderName,
  intervalLabel,
  type AutomaticBackup,
  FIRST_MAKING,
  type BackupFact,
  type BackupStatus,
  type BackupSummary
} from '@shared/backup';
import { dayAndTime } from '@shared/when';
import { api, dismissToast, getState, setState, toast, toastWithId, useStore } from '../store';
import { Facts, Field, Spinner } from '../components/ui';
import { openProjectSettings } from '../lib/site-settings';

/** The verdict's mark: a check, a warning or a failure, or a spinner while the first backup being made is the verdict. */
function BackupIcon({ summary }: { summary: BackupSummary }) {
  if (summary.title === FIRST_MAKING) return <Spinner decorative />;
  if (summary.tone === 'ok') return <CircleCheck aria-hidden="true" />;
  if (summary.tone === 'danger') return <CircleAlert aria-hidden="true" />;
  return <TriangleAlert aria-hidden="true" />;
}

/**
 * The verdict and what to do, said politely as it changes (WCAG 2.2 4.1.3) without moving focus; the reason as the app
 * was given it after it, in smaller type. A new backup in the folder is said too, with what the folder holds then, though
 * the verdict stays the same.
 */
function BackupVerdict({ summary, status, action }: { summary: BackupSummary; status: BackupStatus; action?: ReactNode }) {
  const made = useNewBackup(status);
  return (
    <>
      <BackupIcon summary={summary} />
      <div className="backup-status-words">
        <p className="backup-status-text" role="status">
          <strong>{summary.title}</strong>
          {summary.advice && <> {summary.advice}</>}
        </p>
        {summary.detail && <p className="backup-status-detail">{summary.detail}</p>}
        {action}
        <span className="sr-only" role="status">
          {made}
        </span>
      </div>
    </>
  );
}

/**
 * What is said when a backup has just been made into the folder shown (its record's time moved on and it is the newest
 * there), with what the folder holds then; for a while, then nothing, so it is never read out stale. A folder chosen
 * since starts afresh: backups found there weren't made now.
 */
function useNewBackup(status: BackupStatus): string {
  const auto = status.automatic;
  const folder = auto?.folder ?? null;
  const lastAt = auto?.lastAt ?? null;
  const seen = useRef({ folder, lastAt });
  const [said, setSaid] = useState('');
  useEffect(() => {
    const was = seen.current;
    seen.current = { folder, lastAt };
    if (was.folder !== folder) return setSaid('');
    if (lastAt === null || lastAt === was.lastAt || auto?.newestAt !== lastAt) return;
    const n = auto.count;
    setSaid(`Backup made, ${dayAndTime(new Date(lastAt).toISOString())}. The folder holds ${n} ${n === 1 ? 'backup' : 'backups'}.`);
  }, [folder, lastAt, auto?.newestAt, auto?.count]);
  // Each thing said goes after a while on its own, whatever changes meanwhile.
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(''), 10_000);
    return () => clearTimeout(t);
  }, [said]);
  return said;
}

/** A fact's value, with what qualifies it after it in lighter type. */
function FactValue({ fact }: { fact: BackupFact }) {
  return (
    <>
      <span className={fact.file ? 'backup-fact-file' : undefined}>{fact.value}</span>
      {fact.note && (
        <span className="backup-fact-note">
          , <span className={fact.noteWarn ? 'warn' : undefined}>{fact.note}</span>
        </span>
      )}
    </>
  );
}

/**
 * The project's backup status in a sentence or two, with what there is to recover from and the way to its settings: the
 * same words wherever it is shown. A dialog provides `onOpenSettings` to close itself before opening the card.
 */
export function BackupStatusLine({
  status,
  onOpenSettings,
  held
}: {
  status: BackupStatus;
  onOpenSettings?: () => void;
  /** The way to the settings waits (the dialog it is in has work under way it must not be closed on). */
  held?: boolean;
}) {
  if (status.checking) return null;
  const summary = backupSummary(status);
  // Where they go, by the folder's name: the card beside the settings shows the folder itself, so only here.
  const facts: BackupFact[] = status.automatic
    ? [...summary.facts, { label: 'Backup folder', value: folderName(status.automatic.folder) }]
    : summary.facts;
  return (
    <div className={`backup-status ${summary.tone}`} data-backup-tone={summary.tone}>
      <div className="backup-status-verdict">
        <BackupVerdict summary={summary} status={status} />
      </div>
      {facts.length > 0 && (
        <Facts className="backup-status-facts">
          {facts.map((f) => (
            <span key={f.label} className={f.warn ? 'backup-fact-warn' : undefined}>
              {f.label}:{' '}
              <b>
                <FactValue fact={f} />
              </b>
            </span>
          ))}
        </Facts>
      )}
      {onOpenSettings && !status.unavailable && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={held}
          onClick={() => {
            onOpenSettings();
            openProjectSettings('backups');
          }}
        >
          {status.automatic || status.unreadable ? 'Backup settings…' : 'Set up backups…'}
        </button>
      )}
    </div>
  );
}

/**
 * Site settings' Backups card: the verdict first, then what there is to recover from and where it is kept, then how
 * often and how many with what the next backup will remove, then what a backup holds. Before a folder is chosen,
 * choosing one is the card's one action.
 */
export function BackupSettingsCard() {
  const status = useStore((s) => s.snapshot?.backup);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const [busy, setBusy] = useState<null | 'folder' | 'now' | 'off' | 'schedule'>(null);
  const [error, setError] = useState<{ kind: NonNullable<typeof busy>; message: string } | null>(null);
  // The control an action was started from, given focus back once it is done if focus was lost meanwhile (its button
  // disabled while it ran, or gone: turned off, the folder chosen); to the folder button when it is gone.
  const from = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy !== null || !from.current) return;
    const was = from.current;
    from.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const to =
      was.isConnected && !was.matches(':disabled')
        ? was
        : (document.querySelector<HTMLElement>('#project-backup-choose:not(:disabled)') ?? document.getElementById('project-backups-row'));
    to?.focus();
  }, [busy]);
  // The schedule chosen and not yet seen in the status: each change sends the whole of it, one save at a time, so a
  // change made while another is saved never sends the other's old value; the selects show it meanwhile.
  const auto = status?.automatic ?? null;
  const want = useRef<Schedule | null>(null);
  const saving = useRef(false);
  // The save under way, which a backup asked for meanwhile waits on: it is made with the number to keep shown, or not at
  // all if that couldn't be saved.
  const pendingSave = useRef<Promise<boolean> | null>(null);
  const [shown, setShown] = useState<Schedule | null>(null);
  const seen = (w: Schedule | null) => {
    const now = getState().snapshot?.backup?.automatic;
    return !!w && !!now && now.intervalHours === w.intervalHours && now.keep === w.keep;
  };
  useEffect(() => {
    if (!saving.current && shown && seen(shown)) {
      want.current = null;
      setShown(null);
    }
  }, [auto?.intervalHours, auto?.keep, shown]);
  if (!status || !opening) return null;
  // Open read-only, or with the records unreadable, nothing can be changed here (#6462): every control waits.
  const locked = !!status.unavailable || !!status.unreadable;
  const held = locked || busy !== null;
  const summary = backupSummary(status, { card: true });
  const act = async (
    kind: NonNullable<typeof busy>,
    run: () => Promise<{ ok: boolean; message?: string; warning?: string; canceled?: true }>,
    done?: string
  ) => {
    from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(kind);
    setError(null);
    // An answer for an opening of the project gone since (closed, or opened again) is said nowhere.
    const current = () => getState().snapshot?.workspaceKey === opening;
    try {
      const r = await run();
      if (!current()) return;
      if (!r.ok && !r.canceled) setError({ kind, message: r.message ?? 'That didn’t work. Try again.' });
      // Made, but without files the site uses: said as a problem, which stays until dismissed.
      else if (r.ok && r.warning) toast(`Backup made, with files missing. ${r.warning}`, 'error');
      else if (r.ok && done) toast(done);
    } catch (e) {
      if (current()) setError({ kind, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const schedule = (change: Partial<Schedule>) => {
    if (!auto) return;
    want.current = { intervalHours: auto.intervalHours, keep: auto.keep, ...shown, ...want.current, ...change };
    setShown(want.current);
    setError(null);
    if (!saving.current) pendingSave.current = saveSchedule();
  };
  const saveSchedule = async (): Promise<boolean> => {
    saving.current = true;
    const current = () => getState().snapshot?.workspaceKey === opening;
    let sent: Schedule | null = null;
    let saved = true;
    try {
      while (want.current && want.current !== sent) {
        sent = want.current;
        const r = await api.project
          .setBackupSchedule(opening, sent.intervalHours, sent.keep)
          .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
        if (!current()) return false;
        if (!r.ok) {
          // Not saved: the selects show what is set again, and why is said under the actions.
          setError({ kind: 'schedule', message: r.message ?? 'That didn’t work. Try again.' });
          want.current = null;
          saved = false;
        }
      }
      return saved;
    } finally {
      saving.current = false;
      pendingSave.current = null;
      // Kept on show until the status says it: the answer and the status come by separate ways, so the status may follow.
      if (!want.current || seen(want.current)) {
        want.current = null;
        setShown(null);
      } else {
        const waited = want.current;
        setTimeout(() => {
          if (want.current !== waited || saving.current) return;
          want.current = null;
          setShown(null);
        }, 3000);
      }
    }
  };
  const interval = shown?.intervalHours ?? auto?.intervalHours ?? DEFAULT_BACKUP_INTERVAL;
  const keep = shown ? shown.keep : (auto?.keep ?? null);
  // Said beside what it is about: a folder that couldn't be chosen under the folder, anything else under the actions.
  const errorFor = (kinds: Array<NonNullable<typeof busy>>) =>
    error && kinds.includes(error.kind) ? (
      <p className="field-error" role="alert">
        {error.message}
      </p>
    ) : null;
  const choose = (primary: boolean) => (
    <button
      type="button"
      id="project-backup-choose"
      className={`btn btn-sm${primary ? ' btn-primary' : ''}`}
      disabled={held}
      onClick={() => void act('folder', () => api.project.chooseBackupFolder(opening))}
    >
      {busy === 'folder' ? <Spinner decorative /> : <FolderOpen aria-hidden="true" />} {auto ? 'Change folder…' : 'Choose backup folder…'}
    </button>
  );
  return (
    <section className="ssv-card backup-settings" id="project-backups-row" tabIndex={-1} aria-labelledby="project-backups-title">
      <h3 className="ssv-card-title" id="project-backups-title">
        Backups
      </h3>
      {!status.checking && (
        <div className={`backup-status ${summary.tone}`} data-backup-tone={summary.tone}>
          <div className="backup-status-verdict">
            <BackupVerdict
              summary={summary}
              status={status}
              action={
                // The way to what the verdict says to do, where the files a backup lacks are put back.
                !!auto?.lacking && (
                  <button type="button" className="btn btn-sm backup-status-action" onClick={() => setState({ modal: { kind: 'health' } })}>
                    <Stethoscope aria-hidden="true" /> Open Project health…
                  </button>
                )
              }
            />
          </div>
        </div>
      )}
      {auto ? (
        <>
          <dl className="backup-facts">
            {summary.facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd className={f.warn ? 'backup-fact-warn' : undefined}>
                  <FactValue fact={f} />
                </dd>
              </div>
            ))}
            <div>
              <dt>Backup folder</dt>
              <dd className="backup-folder">
                <BackupFolder auto={auto} />
                {/* The way out of the same-drive risk the verdict names is the card's first action then. */}
                {choose(!!auto.sameDisk && !auto.provider && !auto.failure && !(auto.lastAt !== null && !auto.count))}
                <BackupPath path={auto.folder} />
              </dd>
            </div>
          </dl>
          {errorFor(['folder'])}
          <h4 className="ssv-card-part">Automatic backups on this computer</h4>
          <div className="backup-schedule">
            <Field label="How often">
              <select
                id="project-backup-interval"
                className="select"
                value={interval}
                // Not while its own change is saved: a select disabled under the keyboard loses focus.
                disabled={locked}
                onChange={(e) => schedule({ intervalHours: Number(e.target.value) })}
              >
                {BACKUP_INTERVALS.map((h) => (
                  <option key={h} value={h}>
                    {intervalLabel(h)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="How many to keep">
              <select
                id="project-backup-keep"
                className="select"
                value={keep ?? ''}
                disabled={locked}
                aria-describedby="project-backup-keep-note"
                onChange={(e) => schedule({ keep: Number(e.target.value) })}
              >
                {/* The number recorded can't be kept (#6459): none is shown chosen until the owner picks one. */}
                {keep === null && (
                  <option value="" disabled>
                    Choose how many
                  </option>
                )}
                {keepChoices(keep).map((n) => (
                  <option key={n} value={n}>
                    {keepLabel(n)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {/* Nothing is removed by a number that can't be changed here: said only where it can be. */}
          {!locked && <KeepNote auto={{ ...auto, keep }} />}
          <div className="backup-actions">
            <button
              type="button"
              // The first action while the last one failed or the folder holds none.
              className={`btn btn-sm${auto.failure || (auto.lastAt !== null && !auto.count) ? ' btn-primary' : ''}`}
              // Held (#6419): the status says why and to back up again once it is over. A backup asked for while it is
              // still held is refused with the reason, said under the actions; the status can lag the reason by a minute.
              disabled={held || auto.running}
              onClick={() =>
                void act(
                  'now',
                  async () => {
                    // A number to keep chosen and not yet saved: saved first, or no backup is made by the old one.
                    if (pendingSave.current && !(await pendingSave.current)) return { ok: false, canceled: true };
                    return api.project.backUpNow(opening);
                  },
                  'Backup made.'
                )
              }
            >
              {/* The first backup's spinner is the verdict's. */}
              {busy === 'now' || (auto.running && summary.title !== FIRST_MAKING) ? <Spinner decorative /> : null} Back up now
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost backup-off"
              disabled={held}
              onClick={() =>
                void act(
                  'off',
                  () => api.project.turnOffBackups(opening),
                  'Automatic backups turned off. The backups made stay in their folder.'
                )
              }
            >
              <PowerOff aria-hidden="true" /> Turn off backups
            </button>
          </div>
          {errorFor(['now', 'off', 'schedule'])}
        </>
      ) : (
        <div className="backup-setup">
          {choose(!locked)}
          <p className="field-hint">
            Choose a folder your cloud drive syncs, or one on another drive. Backups are then made{' '}
            {intervalLabel(DEFAULT_BACKUP_INTERVAL).toLowerCase()}, and the newest {DEFAULT_BACKUP_KEEP} are kept.
          </p>
          {errorFor(['folder', 'now', 'off', 'schedule'])}
        </div>
      )}
      <h4 className="ssv-card-part">What a backup holds</h4>
      <p className="field-hint">
        Each automatic backup is a ZIP file of the editable project as it was when the backup was made, drafts, brief and to-do list
        included. File › Open Project opens it as a separate project. Private files such as .env stay out.
      </p>
      <p className="field-hint" id="project-backups-history">
        Saved versions, pinned ones included, and local Git history stay with this project and aren’t in its backups. How many backups you
        keep decides which earlier states of the site you can recover from them.
      </p>
    </section>
  );
}

/** The backup folder as its owner knows it: its own name, and where it is as a badge. */
function BackupFolder({ auto }: { auto: AutomaticBackup }) {
  const place = backupPlace(auto);
  return (
    <span className="backup-folder-name">
      <span>{folderName(auto.folder)}</span>
      {place && <span className={`badge${place.tone ? ` ${place.tone}` : ''}`}>{place.label}</span>}
    </span>
  );
}

/**
 * The whole path, under the folder's name and the width of the card: each part of it whole on a line where it fits, so
 * it wraps between folders, never at a space inside one's name.
 */
function BackupPath({ path }: { path: string }) {
  return (
    <span className="backup-folder-path">
      {path.split(/(?<=[\\/])/).map((part, i) => (
        <span key={i}>{part}</span>
      ))}
    </span>
  );
}

/**
 * What the number kept does as the next backup is made, and what that leaves to recover (#6857): a warning when that
 * backup removes more than the oldest one, which happens only once the number kept is lowered below what the folder
 * holds, with the smallest number that keeps them all. Backups are removed only once the new one is safely written, and
 * that one counts among those kept, so keeping N removes all but N − 1 of the backups there now. Said politely as it
 * changes, beside the choice it follows from.
 */
function KeepNote({ auto }: { auto: AutomaticBackup }) {
  const { keep, count } = auto;
  // While the newest lacks files the site uses, the newest made with them stay too (#6475), past the number kept.
  const spared = auto.lacking && !auto.newerMissing ? auto.lastWith.length : 0;
  let warning: string | null = null;
  let note: string;
  if (keep === null) {
    warning = 'The number to keep recorded on this computer can’t be used.';
    note = 'No backup is removed until you choose how many to keep.';
  } else if (count > keep) {
    const removed = count + 1 - keep;
    const which = spared
      ? `the backups in the folder are removed down to the newest ${keep === 1 ? 'one' : keep}, apart from ${spared === 1 ? 'the one' : 'those'} kept for the missing files`
      : `${removed >= count ? (count === 2 ? 'both backups' : `all ${count} backups`) : `the oldest ${removed} of the ${count} backups`} in the folder are removed, leaving ${keep === 1 ? 'only the new one' : `the newest ${keep}`}`;
    // After a failure the count is the one last seen.
    warning = `${auto.failure ? `When last checked, the folder held ${count} backups. ` : ''}Once the next backup is safely written, ${which}.`;
    const enough = keepChoices(keep).find((n) => n > count);
    note = enough
      ? `Choose “${keepLabel(enough)}” or more to keep ${count === 2 ? 'both' : `all ${count}`}, as the new one counts among those kept.`
      : `Even the most that can be kept, ${BACKUP_KEEP_MAX}, removes the oldest of them${spared ? ', apart from those kept for the missing files' : ''}.`;
  } else if (count === keep)
    note =
      keep === 1
        ? 'Only the newest is kept, so each new backup replaces the one before it.'
        : `Each new backup removes the oldest, so the newest ${keep} are kept.`;
  else note = `No backup is removed until there are more than ${keep}.`;
  // Kept past the number for the files the newest lacks, which the rule above doesn't say (the warning does, past it).
  if (spared && count === keep)
    note += ` ${spared === 1 ? 'The backup' : 'The backups'} kept for the missing files ${spared === 1 ? 'stays' : 'stay'} as well.`;
  return (
    <div className="backup-keep-note" id="project-backup-keep-note" aria-live="polite">
      {warning && (
        <p className="backup-keep-warning">
          <TriangleAlert aria-hidden="true" />
          <span>{warning}</span>
        </p>
      )}
      <p className="field-hint">{note}</p>
    </div>
  );
}

type Schedule = { intervalHours: number; keep: number | null };

const keepLabel = (n: number) => (n === 1 ? 'The newest only' : `The newest ${n}`);

/** The numbers of backups offered to keep, with the one set now among them. */
function keepChoices(now: number | null): number[] {
  return [...new Set([...BACKUP_KEEPS, ...(now === null ? [] : [now])])]
    .filter((n) => n >= BACKUP_KEEP_MIN && n <= BACKUP_KEEP_MAX)
    .sort((a, b) => a - b);
}
const BACKUP_KEEPS = [1, 2, 3, 5, 7, 10, 14, 20, 30, 50];

/**
 * Tells the author once when automatic backups start failing in the project open now, without stopping anything: the
 * status in Project health and Saved versions keeps saying why until a backup succeeds. A failure the project opened
 * with is said there, not here. The notice goes once a backup succeeds, or the project closes.
 */
export function BackupFailureNotice() {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const failure = useStore((s) => s.snapshot?.backup?.automatic?.failure ?? null);
  // Known once looked at: the first status of an opening, still being checked, says nothing of a failure on record.
  const known = useStore((s) => !!s.snapshot?.backup && !s.snapshot.backup.checking);
  const seen = useRef<{ opening: string | undefined; failing: boolean | null; notice: number | null }>({
    opening: undefined,
    failing: null,
    notice: null
  });
  useEffect(() => {
    const at = seen.current;
    if (at.opening !== opening) {
      if (at.notice !== null) dismissToast(at.notice);
      seen.current = { opening, failing: null, notice: null };
    }
    if (!known) return;
    const now = seen.current;
    const was = now.failing;
    now.failing = !!failure;
    if (failure && was === false)
      now.notice = toastWithId(`Automatic backup failed. ${failure.message} Editing goes on as usual.`, 'error');
    if (!failure && now.notice !== null) {
      dismissToast(now.notice);
      now.notice = null;
    }
  }, [opening, failure, known]);
  return null;
}
