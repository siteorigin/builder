import { useMemo, useState } from 'react';
import { Check, Expand, FileText, X } from 'lucide-react';
import type { ChatImageRef, ChatTextFile } from '@shared/api';
import { sizeLabel, textBytes, textFileKind } from '@shared/chat-text-files';
import type { AssetRecord } from '@shared/types';
import { useStore } from '../store';
import { imageLabels } from '../lib/chatQuestions';
import { attachableRef } from '../lib/chatDrafts';
import { Picture, Thumb } from './AssetPicture';
import { Modal } from './ui';
import { Tooltip } from './Tooltip';

/** The local preview server the pictures load from, or null until the site preview is running. */
export function useDevUrl(): string | null {
  return useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
}

/** A library image as the project has it now: null once it has been removed (or for a font). */
export function useLibraryImage(assetId: string): AssetRecord | null {
  return useStore((s) => {
    const a = s.snapshot && Object.hasOwn(s.snapshot.state.assets.assets, assetId) ? s.snapshot.state.assets.assets[assetId] : null;
    return a?.kind === 'image' ? a : null;
  });
}

/** A library document or font file as the project has it now: null once it has been removed (or for anything else). */
function useLibraryDocument(assetId: string): AssetRecord | null {
  return useStore((s) => {
    const a = s.snapshot && Object.hasOwn(s.snapshot.state.assets.assets, assetId) ? s.snapshot.state.assets.assets[assetId] : null;
    return a?.kind === 'document' || a?.kind === 'font' ? a : null;
  });
}

/** Every image and document in the library by ID and name, so a name shared with any of them is told apart. */
function useLibraryRefs(): ChatImageRef[] {
  const doc = useStore((s) => s.snapshot?.state.assets.assets);
  return useMemo(() => Object.values(doc ?? {}).flatMap((a) => (attachableRef(a) && typeof a.name === 'string' ? [{ assetId: a.id, name: a.name }] : [])), [doc]);
}

/**
 * Images as the library names them now (a renamed one by its new name), each told apart from any that share it in
 * the library or `among` (the images they were shown with, such as a question's offer, as they were named then).
 */
function useLabelled<T extends ChatImageRef>(images: T[], among: ChatImageRef[] = []) {
  const library = useLibraryRefs();
  return useMemo(() => {
    const live = new Map(library.map((r) => [r.assetId, r.name.trim()]));
    return imageLabels(
      images.map((i) => ({ ...i, name: live.get(i.assetId) || i.name })),
      [...library, ...among]
    );
  }, [images, library, among]);
}

/** Changes when an image's file goes missing or comes back, so a picture that failed to load tries again. */
function useFileState(assetId: string): string {
  return useStore((s) => {
    const m = s.snapshot?.missingAssets?.find((x) => x.assetId === assetId);
    return m ? `missing-${m.original}-${m.variants.join('|')}` : 'present';
  });
}

/** The tile of a library image, loaded again once a missing file is back. */
function ChatThumb({ assetId }: { assetId: string }) {
  const live = useLibraryImage(assetId);
  const devUrl = useDevUrl();
  const fileState = useFileState(assetId);
  return <Thumb key={fileState} a={live} devUrl={devUrl} />;
}

const sizeOf = (a: AssetRecord | null) => (a?.width && a.height ? `${a.width} × ${a.height}` : '');

/**
 * One image named in a message: its picture and name, the asset ID when another image shown with it has the same
 * name, and (in the message being written) a button that takes it out again. The picture and name open it larger,
 * with its size and description, so those are never only in a tooltip. One no longer in Assets says so in words.
 */
export function ImageChip({ image, label, sharedName, onRemove }: { image: ChatImageRef; label: string; sharedName: boolean; onRemove?: () => void }) {
  if (image.kind === 'document' || image.kind === 'font') return <DocumentChip image={image} label={label} sharedName={sharedName} onRemove={onRemove} />;
  return <PictureChip image={image} label={label} sharedName={sharedName} onRemove={onRemove} />;
}

/**
 * A downloadable document (#1924) or a font file (#2021, its family in place of a format) named in a message: a file glyph, its name and format, the asset ID when another
 * shown with it has the same name, and the remove button. It has nothing to show larger.
 */
function DocumentChip({ image, label, sharedName, onRemove }: { image: ChatImageRef; label: string; sharedName: boolean; onRemove?: () => void }) {
  const live = useLibraryDocument(image.assetId);
  const format = (live ? attachableRef(live)?.format : image.format) || (image.kind === 'font' ? 'Font' : 'Document');
  return (
    <span className={`image-chip document-chip${live ? '' : ' missing'}${onRemove ? ' removable' : ''}`} data-asset-id={image.assetId}>
      <Tooltip label={live ? image.name : undefined}>
        <span className="image-chip-open">
          <FileText className="document-chip-icon" aria-hidden="true" />
          <span className="image-chip-text">
            <span className={live ? 'ellipsis' : 'image-chip-name'}>{image.name}</span>
            <span className="image-chip-id">{live ? (sharedName ? `${format} · ${image.assetId}` : format) : 'Not in Assets'}</span>
          </span>
        </span>
      </Tooltip>
      {onRemove && (
        <Tooltip label="Remove from message">
          <button type="button" className="image-chip-remove" aria-label={`Remove ${label} from the message`} onClick={onRemove}>
            <X />
          </button>
        </Tooltip>
      )}
    </span>
  );
}

function PictureChip({ image, label, sharedName, onRemove }: { image: ChatImageRef; label: string; sharedName: boolean; onRemove?: () => void }) {
  const live = useLibraryImage(image.assetId);
  const [open, setOpen] = useState(false);
  const name = image.name;
  const body = (
    <>
      <ChatThumb assetId={image.assetId} />
      <span className="image-chip-text">
        <span className={live ? 'ellipsis' : 'image-chip-name'}>{name}</span>
        {sharedName && <span className="image-chip-id">{image.assetId}</span>}
        {!live && <span className="image-chip-id">Not in Assets</span>}
      </span>
    </>
  );
  return (
    <span className={`image-chip${live ? '' : ' missing'}${onRemove ? ' removable' : ''}`} data-asset-id={image.assetId}>
      {live ? (
        <Tooltip label="See larger" state={name}>
          <button type="button" className="image-chip-open" aria-label={`See ${label} larger`} onClick={() => setOpen(true)}>
            {body}
          </button>
        </Tooltip>
      ) : (
        <span className="image-chip-open">{body}</span>
      )}
      {onRemove && (
        <Tooltip label="Remove from message">
          <button type="button" className="image-chip-remove" aria-label={`Remove ${label} from the message`} onClick={onRemove}>
            <X />
          </button>
        </Tooltip>
      )}
      {open && <ImagePreview img={{ ...image, label, sharedName }} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** Images and documents named in a message, in order, each told apart from the others. */
export function ImageChips({ images, onRemove, label, among }: { images: ChatImageRef[]; onRemove?: (assetId: string) => void; label: string; among?: ChatImageRef[] }) {
  const labelled = useLabelled(images, among);
  if (!images.length) return null;
  return (
    <div className="image-chips" role="group" aria-label={label}>
      {labelled.map((i) => (
        <ImageChip key={i.assetId} image={i} label={i.label} sharedName={i.sharedName} onRemove={onRemove ? () => onRemove(i.assetId) : undefined} />
      ))}
    </div>
  );
}

/**
 * Text files attached to a message as source copy (#1925): a file glyph, the name, what it is and its size, and (in the
 * message being written) the button that takes it out again. Their text goes with the message.
 */
export function TextFileChips({ files, onRemove, label }: { files: readonly ChatTextFile[]; onRemove?: (id: string) => void; label: string }) {
  if (!files.length) return null;
  return (
    <div className="image-chips" role="group" aria-label={label}>
      {files.map((f) => {
        const about = `${textFileKind(f.name)} · ${sizeLabel(textBytes(f.text))}`;
        return (
          <span key={f.id} className={`image-chip document-chip text-file-chip${onRemove ? ' removable' : ''}`} data-file-id={f.id}>
            <Tooltip label={f.name}>
              <span className="image-chip-open">
                <FileText className="document-chip-icon" aria-hidden="true" />
                <span className="image-chip-text">
                  <span className="ellipsis">{f.name}</span>
                  <span className="image-chip-id">{about}</span>
                </span>
              </span>
            </Tooltip>
            {onRemove && (
              <Tooltip label="Remove from message">
                <button type="button" className="image-chip-remove" aria-label={`Remove ${f.name} from the message`} onClick={() => onRemove(f.id)}>
                  <X />
                </button>
              </Tooltip>
            )}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The pictures a waiting question offers. The picture itself opens a larger preview, and a labelled Choose button
 * answers with it in one click, so looking at a photo can never answer by accident; previewing (and closing the
 * preview, Escape included) never answers. The pictures come from the local preview: nothing is sent anywhere.
 */
export function ImageChoices({ images, onChoose, disabled = false }: { images: ChatImageRef[]; onChoose: (img: ChatImageRef) => void; disabled?: boolean }) {
  const [preview, setPreview] = useState<string | null>(null);
  const labelled = useLabelled(images);
  const shown = labelled.find((i) => i.assetId === preview) ?? null;
  return (
    <>
      <ul className="image-choices" aria-label="Pictures to choose from">
        {labelled.map((img) => (
          <ImageChoice key={img.assetId} img={img} disabled={disabled} onChoose={() => onChoose(img)} onPreview={() => setPreview(img.assetId)} />
        ))}
      </ul>
      {shown && (
        <ImagePreview
          img={shown}
          onClose={() => setPreview(null)}
          onChoose={() => {
            setPreview(null);
            onChoose(shown);
          }}
        />
      )}
    </>
  );
}

function ImageChoice({ img, onChoose, onPreview, disabled }: { img: ChatImageRef & { label: string; sharedName: boolean }; onChoose: () => void; onPreview: () => void; disabled: boolean }) {
  const live = useLibraryImage(img.assetId);
  const devUrl = useDevUrl();
  const fileState = useFileState(img.assetId);
  const detail = [sizeOf(live), live?.description?.trim()].filter(Boolean).join(' · ');
  return (
    <li className={`image-choice${live ? '' : ' missing'}`} data-asset-id={img.assetId}>
      <Tooltip label="Preview larger" state={!live ? `${img.name} is no longer in Assets` : undefined}>
        <button type="button" className="image-choice-preview" disabled={!live} aria-label={`Preview ${img.label}`} onClick={onPreview}>
          <Thumb key={fileState} a={live} devUrl={devUrl} />
          {live && (
            <span className="image-choice-zoom" aria-hidden="true">
              <Expand />
            </span>
          )}
        </button>
      </Tooltip>
      <span className="image-choice-name">
        {/* A missing picture is told apart by its full name alone, so it wraps rather than clip. */}
        <span className={live ? 'ellipsis' : 'image-chip-name'}>{img.name}</span>
        {img.sharedName && <span className="image-chip-id">{img.assetId}</span>}
        {!live && <span className="image-chip-id">Not in Assets</span>}
      </span>
      <Tooltip state={live ? `Answer with ${img.name}` : `${img.name} is no longer in Assets`}>
        <button
          type="button"
          className="btn btn-sm image-choice-pick"
          disabled={!live || disabled}
          aria-label={live ? `Choose ${img.label}${detail ? `, ${detail}` : ''}` : `${img.label} is no longer in Assets`}
          onClick={(e) => e.detail <= 1 && onChoose()}
        >
          Choose
        </button>
      </Tooltip>
    </li>
  );
}

/** A library image larger, with its size and description; offered as an answer, it can be chosen from here. */
function ImagePreview({ img, onClose, onChoose }: { img: ChatImageRef & { label: string; sharedName: boolean }; onClose: () => void; onChoose?: () => void }) {
  const live = useLibraryImage(img.assetId);
  const devUrl = useDevUrl();
  const fileState = useFileState(img.assetId);
  // Removed while it was open: there is nothing left to show or choose.
  if (!live) return null;
  return (
    <Modal
      title={img.sharedName ? img.label : img.name}
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          {/* Not focused on open: an Enter held down on Preview never chooses before the picture has been seen. */}
          {onChoose && (
            <button className="btn btn-primary" onClick={(e) => e.detail <= 1 && onChoose()}>
              <Check /> Choose this picture
            </button>
          )}
        </>
      }
    >
      <div className="image-preview">
        <div className="image-preview-frame">
          <Picture key={fileState} a={live} devUrl={devUrl} original />
          {/* Its details are here whatever the preview is doing; the picture itself loads from it. */}
          {!devUrl && <p className="image-preview-wait">The picture appears once the site preview is running.</p>}
        </div>
        <p className="image-preview-meta">{[sizeOf(live), live.description?.trim()].filter(Boolean).join(' · ') || 'No description yet.'}</p>
      </div>
    </Modal>
  );
}
