import { useEffect, useId, useRef } from 'react';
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
export type BatchPicture = {
  assetId: string;
  /** Its name when it arrived, said if it leaves the library meanwhile. */ name: string;
  alt: string;
  decorative?: boolean;
  caption: string;
};

/** The longest caption a picture in the text takes. */
export const MAX_CAPTION = 300;

/** Why a picture can't go into the text now: gone from the library, or its file missing. */
export function unplaceable(p: BatchPicture, state: ProjectState, missing: ProjectSnapshot['missingAssets']): 'gone' | 'lost' | null {
  const assets = state.assets.assets;
  if (!Object.hasOwn(assets, p.assetId) || assets[p.assetId].kind !== 'image') return 'gone';
  return missing.some((m) => m.assetId === p.assetId && m.original) ? 'lost' : null;
}

/** The pictures that can go into the text now, in the order they were dropped. */
export const placeablePictures = (
  pictures: BatchPicture[],
  state: ProjectState,
  missing: ProjectSnapshot['missingAssets']
): BatchPicture[] => pictures.filter((p) => !unplaceable(p, state, missing));

/** The pictures neither described nor marked decorative. */
export const unsaidPictures = (pictures: BatchPicture[]): string[] =>
  pictures.filter((p) => !p.decorative && !p.alt.trim()).map((p) => p.assetId);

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
  const list = useRef<HTMLOListElement>(null);
  const ready = placeablePictures(pictures, state, missing);
  const labels = assetLabels(ready.map((p) => state.assets.assets[p.assetId]));
  const descId = (assetId: string) => `${uid}-alt-${assetId}`;
  // Add pressed with pictures not yet described: to the first one's description, each time.
  useEffect(() => {
    const first = ready.find((p) => unsaid.includes(p.assetId));
    if (first) document.getElementById(descId(first.assetId))?.focus();
  }, [tried]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (assetId: string, patch: Partial<BatchPicture>) =>
    onChange(pictures.map((p) => (p.assetId === assetId ? { ...p, ...patch } : p)));
  /** Left out: the focus goes on to the next picture's Leave out (else the one before), never back to the top. */
  const leaveOut = (i: number) => {
    onChange(pictures.filter((_, j) => j !== i));
    requestAnimationFrame(() => {
      const buttons = list.current?.querySelectorAll<HTMLElement>('.post-pictures-leave');
      const next = buttons?.[Math.min(i, buttons.length - 1)];
      if (next) next.focus();
      else list.current?.closest<HTMLElement>('.modal')?.querySelector<HTMLElement>('.btn-primary, .modal-foot .btn')?.focus();
    });
  };
  const count = ready.length;
  const blocked = count !== pictures.length;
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
          <button className="btn btn-primary" disabled={!count || blocked} onClick={onApply}>
            {count === 1 ? 'Add 1 picture' : `Add ${count} pictures`}
          </button>
        </>
      }
    >
      <p className="post-pictures-note">
        {pictures.length
          ? 'Describe each picture for people who cannot see it, or mark it decorative. They go into the text in this order.'
          : 'No pictures left to add. Those left out stay in Assets.'}
      </p>
      <ol className="post-pictures" aria-label="Pictures to add" ref={list}>
        {pictures.map((p, i) => {
          const why = unplaceable(p, state, missing);
          const asset = why === 'gone' ? undefined : state.assets.assets[p.assetId];
          const name = labels.get(p.assetId)?.label ?? asset?.name ?? p.name;
          const leave = (
            <button
              type="button"
              className="btn btn-sm btn-ghost post-pictures-leave"
              aria-label={`Leave out ${name}`}
              onClick={() => leaveOut(i)}
            >
              <X aria-hidden="true" /> Leave out
            </button>
          );
          if (!asset || why)
            return (
              <li key={p.assetId} className="post-pictures-item unavailable" aria-label={name}>
                <div className="post-pictures-thumb">
                  <span className="insp-pick-frame" aria-hidden="true">
                    <ImageOff />
                  </span>
                </div>
                <div className="post-pictures-fields">
                  <div className="post-pictures-head">
                    <strong className="ellipsis">{name}</strong>
                    {leave}
                  </div>
                  <p className="field-error" role="alert">
                    {why === 'gone'
                      ? 'This picture is no longer in Assets. Leave it out to add the rest.'
                      : 'This picture’s file is missing. Leave it out to add the rest, then repair it in Assets.'}
                  </p>
                </div>
              </li>
            );
          const whole = fitFor(asset).contain;
          const wrong = unsaid.includes(p.assetId) && !p.decorative && !p.alt.trim();
          return (
            <li key={p.assetId} className="post-pictures-item" aria-label={name}>
              <div className="post-pictures-thumb">
                {devUrl ? (
                  <AssetImage
                    asset={asset}
                    devUrl={devUrl}
                    cover={!whole}
                    className={whole ? 'contain' : undefined}
                    alt=""
                    loading="lazy"
                  />
                ) : (
                  <span className="insp-pick-frame" aria-hidden="true">
                    <ImageOff />
                  </span>
                )}
              </div>
              <div className="post-pictures-fields">
                <div className="post-pictures-head">
                  <strong className="ellipsis">{name}</strong>
                  {leave}
                </div>
                {!p.decorative && (
                  <Field
                    label="Description"
                    controlId={descId(p.assetId)}
                    error={wrong ? 'Describe what the picture shows, or turn on Decorative image.' : undefined}
                    hint={p.alt.trim() ? undefined : 'What the picture shows, for people who cannot see it.'}
                  >
                    <textarea
                      id={descId(p.assetId)}
                      aria-label={`Description of ${name}`}
                      className="textarea"
                      rows={2}
                      maxLength={TEXT_LIMITS.imageAlt}
                      value={p.alt}
                      onChange={(e) => update(p.assetId, { alt: e.target.value })}
                    />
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
                    aria-label={`Caption for ${name}`}
                    className="input"
                    value={p.caption}
                    maxLength={MAX_CAPTION}
                    onChange={(e) => update(p.assetId, { caption: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || isImeComposing(e)) return;
                      e.preventDefault();
                      if (count && !blocked) onApply();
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
