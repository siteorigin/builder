import { useSyncExternalStore } from 'react';
import { Download, FileText } from 'lucide-react';
import { type ChatGeneratedFile } from '@shared/api';
import { api, getState, toast, useStore } from '../../store';
import { sizeLabel } from '@shared/chat-text-files';
import { downloadFormatLabel } from '@shared/chat-downloads';
import { Tooltip } from '../../components/Tooltip';

/** The generated files being saved now, by opening, conversation and file, and the rows showing them (see GeneratedFileRow). */
const savingFiles = new Set<string>();
const savingRows = new Set<() => void>();
const watchSaving = (row: () => void) => {
  savingRows.add(row);
  return () => void savingRows.delete(row);
};
const markSaving = (key: string, on: boolean) => {
  if (on) savingFiles.add(key);
  else savingFiles.delete(key);
  for (const row of savingRows) row();
};

/** The files a turn made for the author to save (#1926), each with its name, format, size and Save…. */
export function GeneratedFiles({ files }: { files: ChatGeneratedFile[] }) {
  return (
    <ul className="generated-files" aria-label="Files to save">
      {files.map((f) => (
        <GeneratedFileRow key={f.id} file={f} />
      ))}
    </ul>
  );
}

/**
 * One generated file and its Save…: the chooser offers its name with its format's extension. Closing the chooser says
 * nothing; what came of it is said in a toast.
 */
function GeneratedFileRow({ file }: { file: ChatGeneratedFile }) {
  const conversationId = useStore((s) => s.conversation?.id ?? null);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const key = `${opening}\n${conversationId}\n${file.id}`;
  // Held across the row going and coming back (another thread opened meanwhile): one save of a file at a time.
  const saving = useSyncExternalStore(watchSaving, () => savingFiles.has(key));
  const save = async () => {
    if (savingFiles.has(key) || !conversationId || !opening) return;
    markSaving(key, true);
    try {
      const r = await api.ai.saveGeneratedFile(conversationId, file.id, opening);
      // Another project opened meanwhile: what came of it is not this one's to say.
      if (getState().snapshot?.workspaceKey !== opening) return;
      if (r.ok) toast(r.message, 'success', { label: 'Show file', run: () => void api.projects.reveal(r.path) });
      else if (r.message) toast(r.message, 'error');
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast(`“${file.name}” was not saved: ${(e as Error).message}`, 'error');
    } finally {
      markSaving(key, false);
    }
  };
  const format = downloadFormatLabel(file.format);
  return (
    <li>
      <FileText className="generated-file-icon" aria-hidden="true" />
      <span className="generated-file-text">
        <span className="generated-file-name">{file.name}</span>{' '}
        <span className="generated-file-meta">
          {format} · {sizeLabel(file.bytes)}
        </span>
      </span>
      {/* Held, not disabled, while the chooser is open: the button keeps focus for when it closes. */}
      <Tooltip state={`Save this ${format} file`}>
        <button
          className="btn btn-sm"
          onClick={() => void save()}
          aria-disabled={saving || undefined}
          aria-busy={saving || undefined}
          aria-label={`Save ${file.name}…`}
        >
          <Download aria-hidden="true" /> Save…
        </button>
      </Tooltip>
    </li>
  );
}
