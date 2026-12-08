import { useId, useState } from 'react';
import { FileImage } from 'lucide-react';
import type { AssetRecord } from '@shared/types';
import { CONVERT_LABELS, convertTargets, MODERN_FORMATS, type ConvertMime } from '@shared/picture-formats';
import { Modal, Segmented, Spinner } from '../components/ui';
import { formatBytes, plural } from '../lib/storage';

const DETAILS: Record<ConvertMime, string> = {
  'image/avif': 'Usually the smallest. Every current browser shows it.',
  'image/webp': 'Small, and quicker to make. Every current browser shows it.'
};

/** How a selection of images (#4636) divides for one format: the ones it converts, the ones already in it, the rest. */
export function convertPlan(assets: readonly AssetRecord[], target: ConvertMime, unavailable?: ReadonlySet<string>) {
  const eligible: AssetRecord[] = [];
  let already = 0;
  let other = 0;
  for (const a of assets) {
    if (a.mime === target) already++;
    // A picture that moves stays as it is: the conversion refuses it, which would stop the run.
    else if (!a.animated && !unavailable?.has(a.id) && convertTargets(a).includes(target)) eligible.push(a);
    else other++;
  }
  return { eligible, already, other };
}

/** The formats any of these images can be converted to, best first. */
function batchTargets(assets: readonly AssetRecord[], unavailable?: ReadonlySet<string>): ConvertMime[] {
  return MODERN_FORMATS.filter((m) => assets.some((a) => !a.animated && !unavailable?.has(a.id) && convertTargets(a).includes(m)));
}

/** What a selection leaves as it is for a format, in words: "1 is already AVIF, 2 can’t be converted". */
function skipWords(plan: { already: number; other: number }, target: ConvertMime): string {
  const parts = [
    plan.already ? `${plan.already} ${plan.already === 1 ? 'is' : 'are'} already ${CONVERT_LABELS[target]}` : '',
    plan.other ? `${plan.other} can’t be converted now` : ''
  ].filter(Boolean);
  return parts.join(', and ');
}

/**
 * Convert format… for library images (#4635): AVIF (the default) or WebP, whichever an image is not already. A picture
 * keeps its place everywhere it is used; each conversion is one step that can be undone. `busy` while it runs. A
 * conversion refused leaves it open with `error`, its reason, until another format is chosen (`onChoose`), so the
 * other format can be tried.
 *
 * Given several images (selected in Assets, #4636), it says how many the chosen format converts and how many it skips
 * (already in that format, or not a picture that can be converted: `unavailable` are those whose file is missing),
 * and `progress` while they are converted one after another. `onStop`, while busy, stops after the image converting.
 * `batch`: it was opened on a selection, however many it holds, rather than on one image's details.
 */
export function ConvertFormatDialog({
  batch = false,
  assets,
  unavailable,
  busy,
  progress,
  error,
  onChoose,
  onConvert,
  onStop,
  onClose
}: {
  batch?: boolean;
  assets: readonly AssetRecord[];
  unavailable?: ReadonlySet<string>;
  busy: boolean;
  progress?: { at: number; total: number } | null;
  error: string | null;
  onChoose: () => void;
  onConvert: (target: ConvertMime) => void;
  onStop?: () => void;
  onClose: () => void;
}) {
  const many = batch;
  const asset = assets[0];
  const targets = many ? batchTargets(assets, unavailable) : convertTargets(asset);
  const [target, setTarget] = useState<ConvertMime>(targets[0] ?? 'image/avif');
  const lead = useId();
  const plan = many ? convertPlan(assets, target, unavailable) : null;
  const ready = plan ? plan.eligible.length > 0 : targets.includes(target);
  // A crop or turn becomes part of the picture: said in the words Assets uses for the edit.
  const edited =
    !many && asset.edit && (asset.edit.crop && asset.edit.rotate ? 'crop and rotation' : asset.edit.crop ? 'crop' : 'rotation');
  const anyEdited = !!plan && plan.eligible.some((a) => a.edit && (a.edit.crop || a.edit.rotate));
  const name = asset ? asset.name.trim() || 'This image' : '';
  const skipped = plan ? skipWords(plan, target) : '';
  const working = busy && progress ? `Converting ${progress.at} of ${progress.total}…` : 'Converting…';
  return (
    <Modal
      title="Convert format"
      icon={<FileImage aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      onBusyEscape={onStop}
      describedBy={lead}
      footer={
        <>
          {busy && onStop ? (
            <button className="btn" onClick={onStop} data-testid="asset-convert-stop">
              Stop
            </button>
          ) : (
            <button className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
          )}
          <button
            className="btn btn-primary"
            data-testid="asset-convert-go"
            data-autofocus
            disabled={busy || !ready}
            onClick={() => onConvert(target)}
          >
            {busy ? <Spinner decorative /> : null}{' '}
            {busy
              ? working
              : plan
                ? `Convert ${plural(plan.eligible.length, 'image', 'images')} to ${CONVERT_LABELS[target]}`
                : `Convert to ${CONVERT_LABELS[target]}`}
          </button>
        </>
      }
    >
      <div className="convert-format" data-testid="asset-convert-dialog">
        {plan ? (
          <p id={lead}>
            {plural(assets.length, 'selected image', 'selected images')}: each one converted becomes the same picture in a lighter format,
            wherever it’s used, one after another. Their alt text and credits stay.
            {anyEdited ? ' A crop or rotation becomes part of its picture; Undo brings back the editable original.' : ''}
          </p>
        ) : (
          <p id={lead}>
            <b>{name}</b>’s {formatBytes(asset.bytes)} file becomes the same picture in a lighter format, wherever it’s used. Its alt text
            and credits stay.
            {edited ? ` The ${edited} becomes part of the picture; Undo brings back the editable original.` : ''}
          </p>
        )}
        {targets.length > 0 && (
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
        )}
        {plan && (
          <p className="convert-format-plan" data-testid="asset-convert-plan">
            {!targets.length
              ? `None of the ${plural(assets.length, 'selected image', 'selected images')} can be converted now: each is already a modern format, moves, has a missing file, or is a kind of file that can’t be.`
              : skipped
                ? `${plural(plan.eligible.length, 'image is', 'images are')} converted to ${CONVERT_LABELS[target]}. ${plural(plan.already + plan.other, 'is', 'are')} skipped: ${skipped}.`
                : `All ${plural(plan.eligible.length, 'image is', 'images are')} converted to ${CONVERT_LABELS[target]}.`}
          </p>
        )}
        {plan && (
          <p className="sr-only" role="status" data-testid="asset-convert-progress">
            {busy && progress ? working : ''}
          </p>
        )}
        {error && (
          <p className="field-error" role="alert" data-testid="asset-convert-error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
