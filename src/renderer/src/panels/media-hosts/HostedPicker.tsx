import { useState } from 'react';
import { CloudDownload } from 'lucide-react';
import type { MediaHostFile } from '@shared/media-hosts';
import { getState, useStore } from '../../store';
import { Modal } from '../../components/ui';
import { isRemoteShell } from '../../lib/remote-session';
import { rememberedSource, useMediaHosts } from '../../lib/media-hosts';
import { PROJECT_SOURCE, providerName, type HostedPickKind } from '../../lib/media-host-rules';
import { HostedMedia } from './HostedMedia';

const WHAT: Record<HostedPickKind, string> = { video: 'a video', audio: 'a recording', document: 'a file' };

/**
 * "From a media host…" beside a field that plays a video or a recording, or links to a file, by its address (#4644): a picker over the
 * project's connected hosts, where Use puts the chosen file's public address in the field. Only while the project has a
 * host connected, and never in a live guest's window, which reaches none. Image fields pick from the library alone, so
 * they never offer it.
 */
export function HostedPickButton({
  kind,
  label,
  onPick,
  disabled
}: {
  kind: HostedPickKind;
  /** The field's name, for the button's and the picker's names. */
  label: string;
  onPick: (url: string) => void;
  disabled?: boolean;
}) {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const projectId = useStore((s) => s.snapshot?.state.manifest.projectId ?? '');
  const remote = useStore(isRemoteShell);
  const { connections } = useMediaHosts(remote ? undefined : opening);
  // The picker is for the field as it was opened: the opening and selection then, which a pick must still be at.
  const [open, setOpen] = useState<{ opening: string; selection: string } | null>(null);
  if (remote || !opening || !connections?.length) return null;
  return (
    <>
      <button
        type="button"
        className="btn btn-sm insp-link-import"
        disabled={disabled}
        aria-label={`Choose ${WHAT[kind]} for ${label} from a media host`}
        onClick={() => setOpen({ opening, selection: JSON.stringify(getState().selection ?? null) })}
        data-testid="hosted-pick"
      >
        <CloudDownload />
        From a media host…
      </button>
      {open?.opening === opening && (
        <HostedPicker
          opening={opening}
          start={rememberedSource(projectId)}
          kind={kind}
          label={label}
          onClose={() => setOpen(null)}
          onPick={(file) => {
            setOpen(null);
            const now = getState();
            if (!file.url || now.snapshot?.workspaceKey !== open.opening || JSON.stringify(now.selection ?? null) !== open.selection)
              return;
            onPick(file.url);
          }}
        />
      )}
    </>
  );
}

function HostedPicker({
  opening,
  start,
  kind,
  label,
  onClose,
  onPick
}: {
  opening: string;
  start: string;
  kind: HostedPickKind;
  label: string;
  onClose: () => void;
  onPick: (file: MediaHostFile) => void;
}) {
  const { connections } = useMediaHosts(opening);
  const list = connections ?? [];
  // It opens on the host Assets last showed, or the first; moving to another here is for this pick alone.
  const [chosen, setChosen] = useState(() => (start !== PROJECT_SOURCE && list.some((c) => c.id === start) ? start : list[0]?.id));
  const connection = list.find((c) => c.id === chosen) ?? list[0];
  return (
    <Modal title={`Choose ${WHAT[kind]} for ${label}`} icon={<CloudDownload />} onClose={onClose} wide>
      <div className="mh-picker" data-testid="hosted-picker">
        {list.length > 1 && (
          <label className="mh-picker-host">
            <span>Media host</span>
            <select className="select sm" value={connection?.id} onChange={(e) => setChosen(e.target.value)}>
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({providerName(c)})
                </option>
              ))}
            </select>
          </label>
        )}
        {connection ? (
          <HostedMedia key={connection.id} opening={opening} connection={connection} readOnly={null} pick={{ kind, onPick }} />
        ) : (
          <p className="mh-note">No media host is connected.</p>
        )}
      </div>
    </Modal>
  );
}
