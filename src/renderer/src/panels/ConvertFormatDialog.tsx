import { useId, useState } from 'react';
import { FileImage } from 'lucide-react';
import type { AssetRecord } from '@shared/types';
import { CONVERT_LABELS, convertTargets, type ConvertMime } from '@shared/picture-formats';
import { Modal, Segmented, Spinner } from '../components/ui';
import { formatBytes } from '../lib/storage';

const DETAILS: Record<ConvertMime, string> = {
  'image/avif': 'Usually the smallest. Every current browser shows it.',
  'image/webp': 'Small, and quicker to make. Every current browser shows it.'
};

/**
 * Convert format… for a library image (#4635): AVIF (the default) or WebP, whichever the image is not already. The
 * picture keeps its place everywhere it is used; the conversion is one step that can be undone. `busy` while it runs.
 * A conversion refused leaves it open, so the other format can be tried.
 */
export function ConvertFormatDialog({
  asset,
  busy,
  onConvert,
  onClose
}: {
  asset: AssetRecord;
  busy: boolean;
  onConvert: (target: ConvertMime) => void;
  onClose: () => void;
}) {
  const targets = convertTargets(asset);
  const [target, setTarget] = useState<ConvertMime>(targets[0] ?? 'image/avif');
  const lead = useId();
  const cropped = !!asset.edit;
  return (
    <Modal
      title="Convert format"
      icon={<FileImage aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      describedBy={lead}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            data-testid="asset-convert-go"
            data-autofocus
            disabled={busy || !targets.includes(target)}
            onClick={() => onConvert(target)}
          >
            {busy ? <Spinner decorative /> : null} {busy ? 'Converting…' : `Convert to ${CONVERT_LABELS[target]}`}
          </button>
        </>
      }
    >
      <div className="convert-format" data-testid="asset-convert-dialog">
        <p id={lead}>
          The {formatBytes(asset.bytes)} file becomes the same picture in a lighter format, wherever it’s used. Its alt text and
          credits stay.{cropped ? ' The crop becomes part of the picture; Undo brings back the editable original.' : ''}
        </p>
        <Segmented
          cards
          label="Format"
          value={target}
          onChange={setTarget}
          options={targets.map((m) => ({ value: m, label: CONVERT_LABELS[m], detail: DETAILS[m], disabled: busy }))}
        />
      </div>
    </Modal>
  );
}
