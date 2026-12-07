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
 * A conversion refused leaves it open with `error`, its reason, until another format is chosen (`onChoose`), so the
 * other format can be tried.
 */
export function ConvertFormatDialog({
  asset,
  busy,
  error,
  onChoose,
  onConvert,
  onClose
}: {
  asset: AssetRecord;
  busy: boolean;
  error: string | null;
  onChoose: () => void;
  onConvert: (target: ConvertMime) => void;
  onClose: () => void;
}) {
  const targets = convertTargets(asset);
  const [target, setTarget] = useState<ConvertMime>(targets[0] ?? 'image/avif');
  const lead = useId();
  // A crop or turn becomes part of the picture: said in the words Assets uses for the edit.
  const edited = asset.edit && (asset.edit.crop && asset.edit.rotate ? 'crop and rotation' : asset.edit.crop ? 'crop' : 'rotation');
  const name = asset.name.trim() || 'This image';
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
          <b>{name}</b>’s {formatBytes(asset.bytes)} file becomes the same picture in a lighter format, wherever it’s used. Its alt text and
          credits stay.
          {edited ? ` The ${edited} becomes part of the picture; Undo brings back the editable original.` : ''}
        </p>
        <Segmented
          cards
          label="Format"
          value={target}
          onChange={(m) => {
            // Only another format clears the reason the last one gave (Home on the chosen card changes nothing).
            if (m === target) return;
            setTarget(m);
            onChoose();
          }}
          options={targets.map((m) => ({ value: m, label: CONVERT_LABELS[m], detail: DETAILS[m], disabled: busy }))}
        />
        {error && (
          <p className="field-error" role="alert" data-testid="asset-convert-error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
