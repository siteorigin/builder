import { useEffect, useRef, useState } from 'react';
import { Check, Download, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import type { EditorModelAction, EditorModelInfo, EditorModelStatus } from '@shared/editor-models';
import { localStudentBase, localStudentName, STUDIO_ONE, type LocalStudent } from '@shared/ai-students';
import { api, confirmDialog, saveSettings, toast, useStore } from '../store';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { formatBytes } from '../lib/storage';
import { useOffline } from '../lib/connection';
import './EditorModels.css';

function memoryGB(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GB';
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
      return target === 'local-2b' ? 'More capable for everyday editing' : 'Uses less memory on smaller computers';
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
  const [pending, setPending] = useState<LocalStudent | null>(null);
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
  const busy = status.models.some((m) => m.phase === 'verifying' || m.phase === 'loading' || m.phase === 'downloading');
  const locked = !!pending || saving;
  async function change(info: EditorModelInfo, action: EditorModelAction | 'use') {
    const { target } = info;
    if (locked) {
      if (action === 'pause' && pending === target) {
        await api.app.changeEditorModel(target, 'pause').catch(() => toast('Studio could not cancel loading the model.', 'error'));
      }
      return;
    }
    setPending(target);
    try {
      if (
        action === 'remove' &&
        !(await confirmDialog({
          title: 'Remove ' + localStudentName(target) + '?',
          body: 'This removes the model files from this computer. Your projects and chat history stay here. Chats using this model will wait until you download it again or choose another model.',
          confirmLabel: 'Remove model'
        }))
      )
        return;
      if (action === 'use') {
        await saveSettings({ ai: { editorModel: target, routing: 'fixed', setupAcknowledged: true } });
      } else await api.app.changeEditorModel(target, action);
    } catch {
      toast('Studio could not update the offline model. Try again.', 'error');
    } finally {
      setPending(null);
    }
  }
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
                  : 'Memory is low. Close other apps before starting a model.'}
              </p>
              {inChat && <p>Wait for the current request to finish before switching models.</p>}
            </div>
            {status.models.map((info) => {
              const { target, phase, bytes, received } = info;
              const name = localStudentName(target);
              const recommended = target === status.recommended;
              const selected = ai.editorModel === target;
              const chosen = selected && ai.routing !== 'automatic';
              const running = phase === 'downloading';
              const paused = phase === 'paused';
              const starting = phase === 'loading' || phase === 'verifying';
              const installed = phase === 'installed' || phase === 'ready' || (info.canReload && !selected);
              const failed = phase === 'error';
              const update = phase === 'update';
              const verb = paused ? 'Resume' : failed ? 'Repair' : update ? 'Update' : 'Download';
              const reload = failed && info.canReload && selected;
              const size = formatBytes(bytes);
              const caption = describe(info, status, selected, chosen);
              return (
                <div
                  key={target}
                  className="settings-row editor-model"
                  data-editor-model={target}
                  data-phase={phase}
                  role="group"
                  aria-label={name}
                  aria-describedby={`editor-model-${target}-state`}
                  tabIndex={-1}
                >
                  <div className="editor-model-line">
                    <div className="editor-model-title">
                      <strong>{name}</strong>
                      {recommended && !chosen && <span className="editor-model-tag">Recommended</span>}
                      {phase === 'ready' && (
                        <span className="editor-model-tag">
                          <Check aria-hidden="true" />
                          Ready
                        </span>
                      )}
                    </div>
                    <span className="editor-model-size">{size}</span>
                  </div>
                  <div className="editor-model-line">
                    <div className="editor-model-copy">
                      <p id={`editor-model-${target}-state`}>{caption}</p>
                      <small>6-bit {engine(info, status)}</small>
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
                              disabled={locked && pending !== target}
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
                            disabled={locked || (inChat && status.active === target)}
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
                  <small>
                    Based on {localStudentBase(target)}.{installed && ' Version ' + info.version}
                  </small>
                </div>
              );
            })}
            <p className="settings-row">
              SiteOrigin fine-tuned {STUDIO_ONE} for editing websites. Each download includes the Apache 2.0 license and notices. Theme
              search and image descriptions use separate settings.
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
