/**
 * Canvas screenshots attached to an AI message (#4538): each a chip with its picture, its number and what it shows,
 * which opens it larger with the page, width and region it was taken of; in the message being written, a button takes
 * it out again. The picture is read from the project's private chat folder, never from Assets.
 */
import { useEffect, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { screenshotCaption, type ChatScreenshot } from '@shared/chat-screenshots';
import { api, useStore } from '../store';
import { Modal } from './ui';
import { Tooltip } from './Tooltip';

/** The pictures read in this window, by screenshot ID: an ID names one picture only, whatever opening reads it. */
const read = new Map<string, string>();
const READ_KEPT = 24;

/** A screenshot's picture as a data URL: undefined while it is read, null when it can't be. */
function useScreenshotUrl(s: ChatScreenshot): string | null | undefined {
  const opening = useStore((st) => st.snapshot?.workspaceKey);
  const [url, setUrl] = useState<string | null | undefined>(() => read.get(s.id));
  useEffect(() => {
    const known = read.get(s.id);
    if (known) return setUrl(known);
    if (!opening) return setUrl(null);
    let live = true;
    setUrl(undefined);
    void api.ai
      .screenshot({ id: s.id, mediaType: s.mediaType }, opening)
      .catch(() => null)
      .then((u) => {
        if (u) {
          read.set(s.id, u);
          // The oldest read goes first: a long conversation's pictures are read again when they show again.
          if (read.size > READ_KEPT) read.delete(read.keys().next().value!);
        }
        if (live) setUrl(u ?? null);
      });
    return () => {
      live = false;
    };
  }, [s.id, s.mediaType, opening]);
  return url;
}

function ScreenshotChip({
  shot,
  n,
  onRemove,
  removeLabel
}: {
  shot: ChatScreenshot;
  n: number;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const url = useScreenshotUrl(shot);
  const [open, setOpen] = useState(false);
  const name = `Screenshot ${n}`;
  const caption = screenshotCaption(shot);
  const body = (
    <>
      {url ? (
        <img className="asset-thumb screenshot-thumb" src={url} alt="" draggable={false} />
      ) : (
        <Camera className="document-chip-icon" aria-hidden="true" />
      )}
      <span className="image-chip-text">
        <span className="ellipsis">{name}</span>
        <span className="image-chip-id">{url === null ? 'Picture not found' : caption}</span>
      </span>
    </>
  );
  return (
    <span
      className={`image-chip screenshot-chip${url === null ? ' missing' : ''}${onRemove ? ' removable' : ''}`}
      data-screenshot-id={shot.id}
    >
      {url ? (
        <Tooltip label="See larger" state={caption}>
          <button type="button" className="image-chip-open" aria-label={`See ${name} larger`} onClick={() => setOpen(true)}>
            {body}
          </button>
        </Tooltip>
      ) : (
        <span className="image-chip-open">{body}</span>
      )}
      {onRemove && (
        <Tooltip label={removeLabel ?? 'Remove from message'}>
          <button
            type="button"
            className="image-chip-remove"
            aria-label={removeLabel ? `${removeLabel}: ${name}` : `Remove ${name} from the message`}
            onClick={onRemove}
          >
            <X />
          </button>
        </Tooltip>
      )}
      {open && url && (
        <Modal
          title={name}
          wide
          onClose={() => setOpen(false)}
          footer={
            <button className="btn" onClick={() => setOpen(false)}>
              Close
            </button>
          }
        >
          <div className="image-preview">
            <div className="image-preview-frame">
              <img src={url} alt={`${name}: ${caption}`} />
            </div>
            <p className="image-preview-meta">
              {caption}: the region {shot.region.width} × {shot.region.height} px at {shot.region.x}, {shot.region.y} of the page
            </p>
          </div>
        </Modal>
      )}
    </span>
  );
}

/** The screenshots of a message, in the order attached. */
export function ScreenshotChips({
  shots,
  onRemove,
  label,
  removeLabel
}: {
  shots: readonly ChatScreenshot[];
  onRemove?: (id: string) => void;
  label: string;
  /** What the remove button says, when it is not "Remove from message" (a comment pin's crop, #4547). */
  removeLabel?: string;
}) {
  if (!shots.length) return null;
  return (
    <div className="image-chips" role="group" aria-label={label}>
      {shots.map((s, i) => (
        <ScreenshotChip key={s.id} shot={s} n={i + 1} onRemove={onRemove ? () => onRemove(s.id) : undefined} removeLabel={removeLabel} />
      ))}
    </div>
  );
}
