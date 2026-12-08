import { useEffect, useState } from 'react';
import { Copy, ExternalLink, Eye } from 'lucide-react';
import type { MediaHostConnection, MediaHostFile, MediaHostPreview } from '@shared/media-hosts';
import { api } from '../../store';
import { CopiedStatus, Facts, Modal, Spinner, useCopyText } from '../../components/ui';
import { formatBytes } from '../../lib/storage';
import { NO_PUBLIC_ADDRESS } from '../../lib/media-host-rules';

/**
 * A hosted file's preview (#4644): the picture, or a player that waits to be started (it never plays by itself), read
 * from the host through a loopback address that ends when the preview closes. Its facts and public address beside it.
 */
export function HostedPreview({
  opening,
  connection,
  file,
  onClose
}: {
  opening: string;
  connection: MediaHostConnection;
  file: MediaHostFile;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<MediaHostPreview | null>(null);
  const [copied, copy] = useCopyText();
  useEffect(() => {
    let live = true;
    let ticket: string | null = null;
    void api.project
      .mediaHostPreview({ id: connection.id, key: file.key }, opening)
      .catch((e: Error) => ({ ok: false as const, message: e.message }))
      .then((r) => {
        if (r?.ok) ticket = r.ticket;
        // A preview that arrives after this one closed ends at once.
        if (!live) return ticket && void api.project.mediaHostPreviewEnd(ticket);
        setPreview(r ?? { ok: false, message: 'The preview could not be started.' });
      });
    return () => {
      live = false;
      if (ticket) void api.project.mediaHostPreviewEnd(ticket);
    };
  }, [opening, connection.id, file.key]);

  return (
    <Modal
      title={file.name}
      icon={<Eye />}
      onClose={onClose}
      wide
      footer={
        <>
          <button
            type="button"
            className="btn"
            disabled={!file.url}
            onClick={() => file.url && copy(file.url)}
            data-testid="mh-preview-copy"
          >
            <Copy aria-hidden="true" /> {copied === 'yes' ? 'Copied' : 'Copy public address'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={!file.url}
            onClick={() => file.url && void api.app.openExternal(file.url)}
            data-testid="mh-preview-open"
          >
            <ExternalLink aria-hidden="true" /> Open in browser
          </button>
          <CopiedStatus copied={copied} />
        </>
      }
    >
      <div className="mh-preview" data-testid="mh-preview">
        <div className="mh-preview-stage">
          {!preview ? (
            <Spinner />
          ) : !preview.ok ? (
            <p className="field-error" role="alert">
              {preview.message}
            </p>
          ) : preview.kind === 'image' ? (
            <img src={preview.url} alt="" />
          ) : preview.kind === 'video' ? (
            // Never playing by itself: the author starts it.
            <video src={preview.url} controls preload="metadata" playsInline data-testid="mh-preview-media" />
          ) : (
            <audio src={preview.url} controls preload="metadata" data-testid="mh-preview-media" />
          )}
        </div>
        <Facts>
          {formatBytes(file.size)}
          {file.modified !== null ? `changed ${new Date(file.modified).toLocaleString()}` : ''}
          {`in ${connection.label}`}
        </Facts>
        <p className="mh-preview-url">{file.url ? <code>{file.url}</code> : NO_PUBLIC_ADDRESS}</p>
      </div>
    </Modal>
  );
}
