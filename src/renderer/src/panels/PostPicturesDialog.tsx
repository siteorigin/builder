import { useEffect, useId } from 'react';
import { ImageOff, X } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { assetLabels } from '@shared/asset-order';
import { TEXT_LIMITS } from '@shared/text-limits';
import { Field, Modal, SwitchRow } from '../components/ui';
import { AssetImage } from '../components/AssetImage';
import { fitFor } from '../components/AssetPicture';
import { isImeComposing } from '../lib/ime';

/** One of several pictures dropped at once, waiting to be described before it goes into the text. */
export type BatchPicture = { assetId: string; alt: string; decorative?: boolean; caption: string };

/** The longest caption a picture in the text takes. */
export const MAX_CAPTION = 300;

/** The pictures still in the library, in the order they were dropped: one whose record has gone meanwhile cannot go in. */
export function placeablePictures(pictures: BatchPicture[], state: ProjectState, missing: ProjectSnapshot['missingAssets']): BatchPicture[] {
  const assets = state.assets.assets;
  return pictures.filter((p) => Object.hasOwn(assets, p.assetId) && assets[p.assetId].kind === 'image' && !missing.some((m) => m.assetId === p.assetId && m.original));
}

/** The pictures neither described nor marked decorative. */
export const unsaidPictures = (pictures: BatchPicture[]): string[] => pictures.filter((p) => !p.decorative && !p.alt.trim()).map((p) => p.assetId);

/**
 * Several image files dropped on the text at once (#3033): every picture that arrived in Assets, in the order dropped,
 * each to describe (or mark decorative) and caption, or to leave out, before they all go in together. Nothing reaches the
 * text until Add.
 */
export function PostPicturesDialog({
  pictures,
  unsaid,
  tried,
  state,
  devUrl,
  missing,
  onChange,
  onApply,
  onCancel
}: {
  pictures: BatchPicture[];
  /** The pictures Add found neither described nor decorative. */
  unsaid: string[];
  /** How many times Add found some, so each attempt takes focus to the first. */
  tried: number;
  state: ProjectState;
  devUrl: string | null;
  missing: ProjectSnapshot['missingAssets'];
  onChange: (pictures: BatchPicture[]) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const shown = placeablePictures(pictures, state, missing);
  const labels = assetLabels(shown.map((p) => state.assets.assets[p.assetId]));
  const descId = (i: number) => `${uid}-alt-${i}`;
  // Add pressed with pictures not yet described: to the first one's description, each time.
  useEffect(() => {
    const first = shown.findIndex((p) => unsaid.includes(p.assetId));
    if (first >= 0) document.getElementById(descId(first))?.focus();
  }, [tried]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (assetId: string, patch: Partial<BatchPicture>) => onChange(pictures.map((p) => (p.assetId === assetId ? { ...p, ...patch } : p)));
  const count = shown.length;
  return (
    <Modal
      title="Add pictures"
      onClose={onCancel}
      // Over descriptions not yet in the text: only Cancel, Escape or the close button end it.
      dismissOnBackdrop={false}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!count} onClick={onApply}>
            {count === 1 ? 'Add 1 picture' : `Add ${count} pictures`}
          </button>
        </>
      }
    >
      <p className="post-pictures-note">
        {count ? 'Describe each picture for people who cannot see it, or mark it decorative. They go into the text in this order.' : 'No pictures left to add. They stay in Assets.'}
      </p>
      <ol className="post-pictures" aria-label="Pictures to add">
        {shown.map((p, i) => {
          const asset = state.assets.assets[p.assetId];
          const name = labels.get(p.assetId)?.label ?? asset.name;
          const whole = fitFor(asset).contain;
          const wrong = unsaid.includes(p.assetId) && !p.decorative && !p.alt.trim();
          return (
            <li key={p.assetId} className="post-pictures-item" aria-label={name}>
              <div className="post-pictures-thumb">
                {devUrl ? (
                  <AssetImage asset={asset} devUrl={devUrl} cover={!whole} className={whole ? 'contain' : undefined} alt="" loading="lazy" />
                ) : (
                  <span className="insp-pick-frame" aria-hidden="true">
                    <ImageOff />
                  </span>
                )}
              </div>
              <div className="post-pictures-fields">
                <div className="post-pictures-head">
                  <strong className="ellipsis">{name}</strong>
                  <button type="button" className="btn btn-sm btn-ghost" aria-label={`Leave out ${name}`} onClick={() => onChange(pictures.filter((q) => q.assetId !== p.assetId))}>
                    <X aria-hidden="true" /> Leave out
                  </button>
                </div>
                {!p.decorative && (
                  <Field
                    label="Description"
                    controlId={descId(i)}
                    error={wrong ? 'Describe what the picture shows, or turn on Decorative image.' : undefined}
                    hint={p.alt.trim() ? undefined : 'What the picture shows, for people who cannot see it.'}
                  >
                    <textarea id={descId(i)} className="textarea" rows={2} maxLength={TEXT_LIMITS.imageAlt} value={p.alt} onChange={(e) => update(p.assetId, { alt: e.target.value })} />
                  </Field>
                )}
                <SwitchRow
                  checked={!!p.decorative}
                  // The description is kept while decorative is on, so turning it off brings it back.
                  onChange={(on) => update(p.assetId, { decorative: on ? true : undefined })}
                  label="Decorative image"
                  hint={p.decorative ? 'Screen readers skip it.' : undefined}
                />
                <Field label="Caption" hint="Shown under the picture. Optional.">
                  <input
                    className="input"
                    value={p.caption}
                    maxLength={MAX_CAPTION}
                    onChange={(e) => update(p.assetId, { caption: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || isImeComposing(e)) return;
                      e.preventDefault();
                      if (count) onApply();
                    }}
                  />
                </Field>
              </div>
            </li>
          );
        })}
      </ol>
    </Modal>
  );
}
