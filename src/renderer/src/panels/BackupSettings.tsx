import './BackupSettings.css';
/**
 * Whether the project has a copy off this computer, and its automatic backups (#5514): the status Project health and
 * Saved versions show (BackupStatusLine), and the controls in Site settings' Project group (BackupSettingsCard) that
 * set a backup folder, how often and how many, Back up now and Turn off. Where backups go is this computer's setting,
 * never the project's: a project handed over or synced elsewhere doesn't take it along.
 */
import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, FolderOpen, HardDrive, TriangleAlert } from 'lucide-react';
import {
  BACKUP_INTERVALS,
  BACKUP_KEEP_MAX,
  BACKUP_KEEP_MIN,
  backupSummary,
  intervalLabel,
  type BackupStatus,
  type BackupTone
} from '@shared/backup';
import { Tooltip } from '../components/Tooltip';
import { api, dismissToast, getState, toast, toastWithId, useStore } from '../store';
import { Field, Spinner } from '../components/ui';
import { openProjectSettings } from '../lib/site-settings';

export function BackupIcon({ tone }: { tone: BackupTone }) {
  if (tone === 'ok') return <CircleCheck aria-hidden="true" />;
  if (tone === 'danger') return <CircleAlert aria-hidden="true" />;
  return <TriangleAlert aria-hidden="true" />;
}

/**
 * The project's backup status in a sentence or two, with the way to its settings: the same words wherever it is shown.
 * A dialog provides `onOpenSettings` to close itself before opening the card. On the card itself the next step is
 * choosing a folder, so it shows only the status.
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
  const { tone, title, detail } = backupSummary(status);
  return (
    <div className={`backup-status ${tone}`} data-backup-tone={tone}>
      <BackupIcon tone={tone} />
      <div className="backup-status-text">
        <strong>{title}</strong> {detail}
        {status.unavailable && <> {status.unavailable}</>}
      </div>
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
          {status.automatic ? 'Backup settings…' : 'Set up backups…'}
        </button>
      )}
    </div>
  );
}

/** Site settings' Backups card: where the project is backed up to, how often, how many are kept. */
export function BackupSettingsCard() {
  const status = useStore((s) => s.snapshot?.backup);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const [busy, setBusy] = useState<null | 'folder' | 'now' | 'off' | 'schedule'>(null);
  const [error, setError] = useState<string | null>(null);
  if (!status || !opening) return null;
  const auto = status.automatic;
  const held = !!status.unavailable || busy !== null;
  const act = async (
    kind: NonNullable<typeof busy>,
    run: () => Promise<{ ok: boolean; message?: string; canceled?: true }>,
    done?: string
  ) => {
    setBusy(kind);
    setError(null);
    // An answer for an opening of the project gone since (closed, or opened again) is said nowhere.
    const current = () => getState().snapshot?.workspaceKey === opening;
    try {
      const r = await run();
      if (!current()) return;
      if (!r.ok && !r.canceled) setError(r.message ?? 'That didn’t work. Try again.');
      else if (r.ok && done) toast(done);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="ssv-card backup-settings" id="project-backups-row" tabIndex={-1} aria-labelledby="project-backups-title">
      <h3 className="ssv-card-title" id="project-backups-title">
        Backups
      </h3>
      <BackupStatusLine status={status} />
      <p className="field-hint">
        Automatic backups are ZIP files of the editable project, drafts, brief and to-do list included, that File › Open Project opens.
        Private files such as .env stay out. Choose a folder your cloud drive syncs, or one on another drive.
      </p>
      <div className="backup-folder">
        <HardDrive aria-hidden="true" />
        {auto ? (
          <Tooltip label={auto.folder} clipped>
            <span className="backup-folder-path" tabIndex={0}>
              {auto.folder}
            </span>
          </Tooltip>
        ) : (
          <span className="backup-folder-path">No backup folder</span>
        )}
        <button
          type="button"
          id="project-backup-choose"
          className="btn btn-sm"
          disabled={held}
          onClick={() => void act('folder', () => api.project.chooseBackupFolder(opening))}
        >
          {busy === 'folder' ? <Spinner decorative /> : <FolderOpen aria-hidden="true" />} {auto ? 'Change folder…' : 'Choose folder…'}
        </button>
      </div>
      {auto && (
        <>
          <div className="backup-schedule">
            <Field label="How often">
              <select
                id="project-backup-interval"
                className="input"
                value={auto.intervalHours}
                disabled={held}
                onChange={(e) => void act('schedule', () => api.project.setBackupSchedule(opening, Number(e.target.value), auto.keep))}
              >
                {BACKUP_INTERVALS.map((h) => (
                  <option key={h} value={h}>
                    {intervalLabel(h)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Backups kept" hint="The oldest is removed once there are more.">
              <select
                id="project-backup-keep"
                className="input"
                value={auto.keep}
                disabled={held}
                onChange={(e) =>
                  void act('schedule', () => api.project.setBackupSchedule(opening, auto.intervalHours, Number(e.target.value)))
                }
              >
                {keepChoices(auto.keep).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? 'The newest only' : `The newest ${n}`}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="backup-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={held || auto.running}
              onClick={() => void act('now', () => api.project.backUpNow(opening), 'Backup made.')}
            >
              {busy === 'now' || auto.running ? <Spinner decorative /> : null} Back up now
            </button>
            <button
              type="button"
              className="btn btn-sm quiet"
              disabled={held}
              onClick={() =>
                void act(
                  'off',
                  () => api.project.turnOffBackups(opening),
                  'Automatic backups turned off. The backups made stay in their folder.'
                )
              }
            >
              Turn off
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** The numbers of backups offered to keep, with the one set now among them. */
function keepChoices(now: number): number[] {
  return [...new Set([...BACKUP_KEEPS, now])].filter((n) => n >= BACKUP_KEEP_MIN && n <= BACKUP_KEEP_MAX).sort((a, b) => a - b);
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
