import { useEffect, useRef, useState } from 'react';
import { Check, Download, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import {
  EDITOR_MEMORY_TARGETS,
  type EditorMemoryTarget,
  type EditorModelAction,
  type EditorModelInfo,
  type EditorModelStatus,
  type EditorPerformance,
  type EditorPrecision
} from '@shared/editor-models';
import { LOCAL_STUDENTS, localStudentBase, localStudentName, STUDIO_ONE, type LocalStudent } from '@shared/ai-students';
import { api, confirmDialog, saveSettings, toast, useStore } from '../store';
import { Disclosure, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { formatBytes } from '../lib/storage';
import { useOffline } from '../lib/connection';
import { PRECISION, editorProfile, inProgress } from '../lib/editor-profile';
import './EditorModels.css';

function memoryGB(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GB';
}

const PERFORMANCE = { compact: 'Compact', balanced: 'Balanced', fast: 'Fast' } satisfies Record<Exclude<EditorPerformance, 'auto'>, string>;
const fileSize = (bytes: number) => (bytes >= 1024 ** 3 ? memoryGB(bytes) : formatBytes(bytes));

/** One card per size. A precision picked here previews its download without changing the model running in Chat.
 * Keep every other installation, paused download and failure beside it until the user removes it. */
function sizes(
  status: EditorModelStatus,
  selected: LocalStudent | null | undefined,
  precision: EditorPrecision,
  previews: Partial<Record<LocalStudent, EditorPrecision>>
) {
  return (Object.keys(LOCAL_STUDENTS) as LocalStudent[]).flatMap((target) => {
    const profiles = status.models.filter((m) => m.target === target).sort((a, b) => a.precision.localeCompare(b.precision));
    if (!profiles.length) return [];
    const shown = profiles.find((m) => m.precision === previews[target]) ?? editorProfile(status, target, selected, precision);
    if (!shown) return [];
    const others = profiles.filter((m) => m !== shown && m.phase !== 'available');
    return [{ target, profiles, shown, others }];
  });
}

function engine(info: EditorModelInfo, status: EditorModelStatus) {
  if (info.backend === 'cpu') return 'CPU';
  if (info.backend === 'vulkan') return 'Vulkan GPU';
  if (status.platform === 'darwin-arm64') return 'Apple silicon with MLX';
  return status.platform === 'win32-x64' ? 'Vulkan or CPU' : 'CPU';
}

function describe(info: EditorModelInfo, status: EditorModelStatus, selected: boolean, chosen: boolean) {
  const { phase, target, received, bytes } = info;
  switch (phase) {
    case 'downloading':
    case 'paused':
      return formatBytes(received) + ' of ' + formatBytes(bytes) + (phase === 'paused' ? ' downloaded before pausing' : ' downloaded');
    case 'verifying':
      return 'Checking the downloaded files…';
    case 'loading':
      return status.platform === 'win32-x64' ? 'Preparing the model… The first start can take a minute.' : 'Starting on this computer…';
    case 'ready':
      if (!info.inMemory) return chosen ? 'Default for new chats. Loads on your next request.' : 'Loads on your next request.';
      return chosen ? 'Default for new chats' : 'Ready on this computer';
    case 'installed':
      if (chosen) return 'Start the model to use it for new chats';
      return selected ? 'Downloaded. Start the model to edit offline.' : 'Downloaded. To edit with it, choose Use for new chats.';
    case 'update':
      return 'Update to use this model with this version of Studio';
    case 'error':
      return info.canReload ? 'Could not start' : 'Check the download';
    case 'available':
      if (target === 'local-4b') return 'Largest model, usually needs more memory';
      return target === 'local-2b' ? 'Balanced for everyday editing' : 'Uses less memory on smaller computers';
  }
}

export function EditorModels({
  status,
  reveal = null,
  onRevealed
}: {
  status: EditorModelStatus | null;
  /** The size to bring into view and focus once its row is here. Asked once: `onRevealed` withdraws it. */
  reveal?: LocalStudent | null;
  onRevealed?: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const ai = useStore((s) => s.settings?.ai);
  const offline = useOffline();
  const [pending, setPending] = useState<EditorModelInfo | null>(null);
  const [previews, setPreviews] = useState<Partial<Record<LocalStudent, EditorPrecision>>>({});
  const inChat = useStore((s) => !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0);
  const saving = useStore((s) => s.settingsSaving > 0);
  const here = !!status && !!ai?.enabled;
  useEffect(() => {
    if (!reveal || !here) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-editor-model="${reveal}"]`);
    // Settings starts on the section's tab while the models are read. Focus moved on from there is the author's.
    const at = document.activeElement;
    if (row && (!at || at === document.body || at.id === 'settings-tab-ai')) {
      row.scrollIntoView({ block: 'center' });
      // The row, not its button: the button can be off, and changes with the download.
      row.focus({ preventScroll: true });
    }
    onRevealed?.();
  }, [reveal, here, onRevealed]);
  if (!status || !ai?.enabled) return null;
  const busy = status.models.some(inProgress);
  const locked = !!pending || saving;
  const selectedPrecision = ai.editorPrecision ?? 'q6';
  const cards = sizes(status, ai.editorModel, selectedPrecision, previews);
  const choices = cards.filter((card) => card.profiles.length > 1);
  const isPending = (info: EditorModelInfo) => pending?.target === info.target && pending.precision === info.precision;
  const isActive = (info: EditorModelInfo) => status.active === info.target && status.activePrecision === info.precision;
  const isRecommended = (info: EditorModelInfo) => info.target === status.recommended && info.precision === status.recommendedPrecision;
  const isSelected = (info: EditorModelInfo) => info.target === ai.editorModel && info.precision === selectedPrecision;

  const memoryTarget = ai.editorMemoryTarget ?? status.memoryTarget;
  const changeMemory = async (preference: { editorPerformance: EditorPerformance } | { editorMemoryTarget: EditorMemoryTarget }) => {
    if (busy || locked || inChat) return;
    // Changing buffers can briefly reload the active model. Keep its Cancel button available during the save.
    setPending(status.models.find(isActive) ?? null);
    try {
      const updated = await saveSettings({ ai: preference });
      if (updated && Object.entries(preference).some(([key, value]) => updated.ai[key as keyof typeof updated.ai] !== value))
        toast('Studio kept your previous memory settings. Try again when the model is idle.', 'error');
    } catch {
      toast('Studio could not change the working memory setting. Try again.', 'error');
    } finally {
      setPending(null);
    }
  };

  async function change(info: EditorModelInfo, action: EditorModelAction | 'use') {
    const { target, precision } = info;
    if (locked) {
      if (action === 'pause' && isPending(info)) {
        await api.app
          .changeEditorModel(target, 'pause', precision)
          .catch(() => toast('Studio could not cancel loading the model.', 'error'));
      }
      return;
    }
    setPending(info);
    try {
      if (
        action === 'remove' &&
        !(await confirmDialog({
          title: 'Remove ' + localStudentName(target) + ' (' + PRECISION[precision] + ')?',
          body:
            'This removes only this download. Your projects and chat history stay here.' +
            (isSelected(info) || isActive(info)
              ? ' Chats using this model will wait until you download it again or choose another model.'
              : ''),
          confirmLabel: 'Remove model'
        }))
      )
        return;
      if (action === 'use') {
        await saveSettings({ ai: { editorModel: target, editorPrecision: precision, routing: 'fixed', setupAcknowledged: true } });
        setPreviews((current) => ({ ...current, [target]: precision }));
      } else await api.app.changeEditorModel(target, action, precision);
    } catch {
      toast('Studio could not update the offline model. Try again.', 'error');
    } finally {
      setPending(null);
    }
  }

  const download = (info: EditorModelInfo, primary: boolean, several: boolean) => {
    const { target, phase, bytes, received } = info;
    const label = localStudentName(target);
    const version = label + ' (' + PRECISION[info.precision] + ')';
    const name = several ? version : label;
    const recommended = isRecommended(info);
    const selected = isSelected(info);
    const chosen = selected && ai.routing !== 'automatic';
    const running = phase === 'downloading';
    const paused = phase === 'paused';
    const starting = phase === 'loading' || phase === 'verifying';
    const installed = phase === 'installed' || phase === 'ready' || (info.canReload && !selected);
    const failed = phase === 'error';
    const update = phase === 'update';
    const verb = paused ? 'Resume' : failed ? 'Repair' : update ? 'Update' : 'Download';
    const reload = failed && info.canReload && selected;
    const size = fileSize(bytes);
    const caption = describe(info, status, selected, chosen);
    return (
      <div
        key={info.precision}
        className="editor-model-profile"
        data-editor-precision={info.precision}
        data-phase={phase}
        role="group"
        aria-label={version}
      >
        <div className="editor-model-line">
          <div className="editor-model-title">
            {primary ? <strong>{label}</strong> : <span className="editor-model-extra">{PRECISION[info.precision]} version</span>}
            {recommended && !chosen && <span className="editor-model-tag">Recommended</span>}
            {phase === 'ready' && (
              <span className="editor-model-tag">
                <Check aria-hidden="true" />
                Ready
              </span>
            )}
          </div>
          <span className="editor-model-size">
            {size}
            {installed || reload ? ' on disk' : ' download'}
          </span>
        </div>
        <div className="editor-model-line">
          <div className="editor-model-copy">
            <p id={primary ? `editor-model-${target}-state` : undefined}>{caption}</p>
            <small>
              {primary && PRECISION[info.precision] + ' on '}
              {engine(info, status)}. About {memoryGB(info.memoryBytes)} of memory.
              {memoryTarget > 0 && info.memoryBytes > memoryTarget * 1024 ** 3 && ' Above your memory target.'}
            </small>
          </div>
          <div className="editor-model-buttons">
            {running ? (
              <button
                type="button"
                className="btn btn-sm"
                aria-label={'Pause ' + name}
                disabled={locked}
                onClick={() => void change(info, 'pause')}
              >
                <Pause aria-hidden="true" />
                Pause
              </button>
            ) : starting ? (
              <>
                <Spinner decorative />
                {phase === 'loading' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={'Cancel loading ' + name}
                    disabled={locked && !isPending(info)}
                    onClick={() => void change(info, 'pause')}
                  >
                    Cancel
                  </button>
                )}
              </>
            ) : installed ? (
              selected && phase === 'installed' ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-label={'Start ' + name}
                  disabled={locked || busy}
                  onClick={() => void change(info, 'reload')}
                >
                  Start
                </button>
              ) : !chosen ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-label={'Use ' + name + ' for new chats'}
                  disabled={locked || busy || inChat}
                  onClick={() => void change(info, 'use')}
                >
                  Use for new chats
                </button>
              ) : null
            ) : (
              <>
                {reload && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={'Reload ' + name}
                    disabled={busy || locked}
                    onClick={() => void change(info, 'reload')}
                  >
                    <RotateCw aria-hidden="true" />
                    Reload
                  </button>
                )}
                {!reload && (
                  <button
                    type="button"
                    className={'btn btn-sm' + (recommended ? ' btn-primary' : '')}
                    disabled={busy || locked || offline || !status.downloads}
                    aria-label={verb + ' ' + name}
                    onClick={() => void change(info, 'download')}
                  >
                    {paused ? <Play aria-hidden="true" /> : <Download aria-hidden="true" />}
                    {verb}
                  </button>
                )}
              </>
            )}
            {phase === 'ready' && info.inMemory && (
              <Tooltip label="Keep the download and load it again on your next request">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={'Free memory used by ' + name}
                  disabled={locked || inChat}
                  onClick={() => void change(info, 'unload')}
                >
                  Free memory
                </button>
              </Tooltip>
            )}
            {!running && !starting && (received > 0 || failed || update) && (
              <Tooltip label={'Remove ' + name}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={'Remove ' + name}
                  disabled={locked || (inChat && isActive(info))}
                  onClick={() => void change(info, 'remove')}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
        {(running || paused || phase === 'verifying') && (
          <progress max={bytes} value={received} aria-label={'Download progress for ' + name} />
        )}
        {failed && (
          <p className="editor-model-error" role="alert">
            {info.error}
          </p>
        )}
        {(primary || installed) && (
          <small>
            {primary && 'Based on ' + localStudentBase(target) + '. '}
            {installed && 'Version ' + info.version}
          </small>
        )}
      </div>
    );
  };

  return (
    <>
      <h4 className="settings-group-title" id="editor-model-title">
        Offline editor
      </h4>
      <div ref={list} className="settings-group editor-models" role="group" aria-labelledby="editor-model-title">
        {status.unavailable ? (
          <p className="settings-row">{status.unavailable}</p>
        ) : (
          <>
            <div className="settings-row editor-model-intro">
              <strong>SiteOrigin {STUDIO_ONE}</strong>
              <p>
                Download a size and choose <strong>Use for new chats</strong>. Once the model is ready, open a new chat or select{' '}
                {STUDIO_ONE} in an existing chat to make small edits offline.
              </p>
              <p className="editor-model-memory">
                This computer has {memoryGB(status.memory.total)} of memory, with about {memoryGB(status.memory.available)} available.{' '}
                {status.recommended
                  ? 'Studio frees memory when the model is idle.'
                  : memoryTarget && status.models.every((info) => info.memoryBytes > memoryTarget * 1024 ** 3)
                    ? 'No model fits your memory target. Try Compact or raise the target.'
                    : 'Memory is low. Close other apps before starting a model.'}
              </p>
              {inChat && <p>Wait for the current request to finish before switching models.</p>}
            </div>
            <Disclosure row className="settings-advanced editor-model-options" summary="Advanced model options">
              <div className="settings-advanced-body">
                <div className="settings-row">
                  <div className="editor-model-line">
                    <label className="settings-row-label" htmlFor="editor-memory-target">
                      Memory target
                    </label>
                    <select
                      id="editor-memory-target"
                      className="select settings-inline-control"
                      aria-describedby="editor-memory-note"
                      disabled={busy || locked || inChat}
                      value={memoryTarget}
                      onChange={(e) => void changeMemory({ editorMemoryTarget: Number(e.currentTarget.value) as EditorMemoryTarget })}
                    >
                      {EDITOR_MEMORY_TARGETS.map((gb) => (
                        <option key={gb} value={gb}>
                          {gb ? memoryGB(gb * 1024 ** 3) : 'Automatic'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p id="editor-memory-note">
                    Studio uses this target to recommend a model and adjust automatic working memory. You choose which model to use. Actual
                    memory use can be higher.
                  </p>
                </div>
                {choices.length > 0 && (
                  <div className="settings-row" role="group" aria-labelledby="editor-precision-label">
                    <span className="settings-row-label" id="editor-precision-label">
                      Model precision
                    </span>
                    <p id="editor-precision-note">
                      Fewer bits usually save space and memory but can reduce accuracy. Choose a precision to preview the download below.
                    </p>
                    <div className="editor-precision-grid">
                      {choices.map(({ target, profiles, shown }) => (
                        <div key={target}>
                          <label htmlFor={'editor-precision-' + target}>
                            <span className="sr-only">Precision for </span>
                            {localStudentName(target)}
                          </label>
                          <select
                            id={'editor-precision-' + target}
                            className="select"
                            aria-describedby="editor-precision-note"
                            value={shown.precision}
                            onChange={(e) => {
                              const picked = e.currentTarget.value as EditorPrecision;
                              setPreviews((current) => ({ ...current, [target]: picked }));
                            }}
                          >
                            {profiles.map((profile) => (
                              <option key={profile.precision} value={profile.precision}>
                                {PRECISION[profile.precision]}
                                {isRecommended(profile) && ' (recommended)'}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="settings-row">
                  <div className="editor-model-line">
                    <label className="settings-row-label" htmlFor="editor-performance">
                      Working memory
                    </label>
                    <select
                      id="editor-performance"
                      className="select settings-inline-control"
                      aria-describedby="editor-performance-note"
                      disabled={busy || locked || inChat}
                      value={ai.editorPerformance ?? status.performance}
                      onChange={(e) => void changeMemory({ editorPerformance: e.currentTarget.value as EditorPerformance })}
                    >
                      <option value="auto">
                        Automatic{status.performance === 'auto' && ' (' + PERFORMANCE[status.resolvedPerformance] + ')'}
                      </option>
                      {Object.entries(PERFORMANCE).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p id="editor-performance-note">
                    Compact reads requests in smaller {status.platform === 'darwin-arm64' ? 'chunks' : 'batches'} to save memory. Fast can
                    use more memory. Changing this setting restarts a loaded model.
                  </p>
                </div>
              </div>
            </Disclosure>
            {cards.map(({ target, shown, others }) => (
              <div
                key={target}
                className="settings-row editor-model"
                data-editor-model={target}
                data-precision={shown.precision}
                data-phase={shown.phase}
                role="group"
                aria-label={localStudentName(target)}
                aria-describedby={`editor-model-${target}-state`}
                tabIndex={-1}
              >
                {target === status.recommended && !isRecommended(shown) && !others.some(isRecommended) && (
                  <div className="editor-model-line">
                    <button
                      type="button"
                      className="btn btn-sm editor-model-suggestion"
                      onClick={(event) => {
                        const card = event.currentTarget.closest('[data-editor-model]');
                        setPreviews((current) => ({ ...current, [target]: status.recommendedPrecision }));
                        requestAnimationFrame(() =>
                          card?.querySelector<HTMLButtonElement>('.editor-model-profile button:enabled')?.focus()
                        );
                      }}
                    >
                      Preview the recommended {PRECISION[status.recommendedPrecision]} version of {localStudentName(target)}
                    </button>
                  </div>
                )}
                {download(shown, true, others.length > 0)}
                {others.map((m) => download(m, false, true))}
              </div>
            ))}
            <p className="settings-row">
              Each download includes the Apache 2.0 license and notices. Theme search and image descriptions use separate settings.
            </p>
            {(!status.downloads || offline) && status.models.some((m) => m.phase !== 'ready' && m.phase !== 'installed') && (
              <p className="settings-row" role="status">
                {!status.downloads
                  ? 'Preview access is required for downloads and updates. Models marked as ready or downloaded work offline.'
                  : 'Connect to the internet to download or update a model. Models marked as ready or downloaded work offline.'}
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}
