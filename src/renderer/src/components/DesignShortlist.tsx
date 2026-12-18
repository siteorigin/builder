/**
 * The designs saved in New project (#6987), together, whatever the gallery is searched or filtered for: each opens its
 * preview in the release and style it was saved in, and can be taken off the list. One whose release can't be had any
 * more stays, saying so, and offers the version there is now for the author to look at: it is never opened in its place
 * unasked. The list itself is lib/design-shortlist.ts.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ArrowRight, Bookmark, LayoutTemplate } from 'lucide-react';
import type { ProjectThemeNotice } from '@catalogue/theme-choices';
import { missingText, savedKey, savedState, type OfferedDesign, type SavedDesign, type SavedDesignNow } from '../lib/design-shortlist';
import { useI18n } from '../lib/i18n';
import { DesignCard, RetryButton } from './DesignGallery';
import { Tooltip } from './Tooltip';
import { Spinner } from './ui';

/** A key held down presses once: focus comes back to what opened a preview, and moves on as a design is removed. */
const oncePerPress = (e: KeyboardEvent) => {
  if (e.repeat && e.key === 'Enter') e.preventDefault();
};

export function DesignShortlist({
  saved,
  savedNow,
  headingRef,
  onOpen,
  onRemove,
  notice,
  onRetry
}: {
  saved: readonly SavedDesign[];
  savedNow: (saved: SavedDesign) => SavedDesignNow;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Opens a design's preview, in the style it was saved in where `design`'s theme has it. */
  onOpen: (saved: SavedDesign, design: OfferedDesign) => void;
  /** Takes a design off the list; false when that couldn't be kept. */
  onRemove: (saved: SavedDesign) => boolean;
  notice: ProjectThemeNotice | null;
  onRetry: () => void;
}) {
  const uid = useId();
  const { t } = useI18n('welcome');
  const listRef = useRef<HTMLUListElement>(null);
  // The place in the list a design was removed from: focus, gone with its button, goes to the one now there, else the
  // one before, else the heading.
  const removedAt = useRef<number | null>(null);
  const [said, setSaid] = useState('');
  useLayoutEffect(() => {
    const at = removedAt.current;
    removedAt.current = null;
    if (at === null) return;
    const removers = listRef.current?.querySelectorAll<HTMLElement>('.np-saved-remove') ?? [];
    (removers[Math.min(at, removers.length - 1)] ?? headingRef.current)?.focus();
  }, [saved, headingRef]);
  const shown = saved.map((design) => ({ design, now: savedNow(design) }));
  // Kept while a check it asked for is under way, so the focus on it keeps its place until the answer comes.
  const unread = shown.some(({ now }) => now.state === 'checking' || (now.state === 'missing' && now.why === 'offline'));
  // What last held the focus, and the design it was of: the catalogue's answers draw a design's card, or the reason
  // there is none, in place of what was there, and Try again goes once it has worked. Focus that went with one of them
  // goes to that design's preview, else to the heading, and never to Remove, which a key meant for the preview would
  // press; anywhere else it stays put.
  const held = useRef<{ el: HTMLElement; tile: Element | null } | null>(null);
  useLayoutEffect(() => {
    const was = held.current;
    if (!was || was.el.isConnected) return;
    held.current = null;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    const tile = was.tile?.isConnected ? was.tile.querySelector<HTMLElement>('button:not(.np-saved-remove)') : null;
    (tile ?? headingRef.current)?.focus();
  });
  // What a check asked for here found, said once it answers.
  const asked = useRef(false);
  const checking = !!notice && notice.kind !== 'online' && notice.checking;
  const ready = shown.filter(({ now }) => now.state === 'ready').length;
  const waiting = shown.some(({ now }) => now.state === 'checking');
  useEffect(() => {
    if (!asked.current || checking || waiting) return;
    asked.current = false;
    setSaid(`Checked again. ${ready} of ${shown.length} saved designs can be previewed as saved.`);
  }, [checking, waiting, ready, shown.length]);
  return (
    <section
      className="np-saved"
      aria-labelledby={`${uid}-title`}
      onFocus={(e) => {
        held.current = { el: e.target, tile: e.target.closest('li') };
      }}
    >
      <div className="np-saved-head">
        <h3 ref={headingRef} id={`${uid}-title`} tabIndex={-1} className="np-preview-title">
          Saved designs
        </h3>
        <p className="muted">
          {saved.length ? 'Kept on this computer until you remove them.' : 'Nothing saved yet. Save a design from its card or its preview.'}
        </p>
        {unread && notice && (
          <RetryButton
            notice={notice}
            onRetry={() => {
              asked.current = true;
              setSaid('');
              onRetry();
            }}
          />
        )}
      </div>
      <div className="sr-only" role="status">
        {said}
      </div>
      <span className="sr-only" id={`${uid}-opens-preview`}>
        {t('designs.opensPreview')}
      </span>
      {shown.length > 0 && (
        <ul ref={listRef} className="design-grid np-saved-list" aria-label="Saved designs">
          {shown.map(({ design, now }, i) => {
            const key = savedKey(design);
            const id = `${uid}-${i}`;
            const about = (
              <span className="design-theme" id={`${id}-theme`}>
                <span className="design-theme-name">
                  {design.themeName} theme{design.variationName ? `, ${design.variationName} style` : ''}
                </span>
                <span className="sr-only">.</span>
              </span>
            );
            return (
              <li key={key} data-saved={key}>
                {now.state === 'ready' ? (
                  <DesignCard
                    theme={now.theme}
                    starter={now.kit.id}
                    variation={design.variation}
                    className="design-card"
                    aria-labelledby={`${id}-name`}
                    aria-describedby={`${id}-theme ${uid}-opens-preview`}
                    onKeyDown={oncePerPress}
                    onClick={() => onOpen(design, now)}
                  >
                    <span className="design-copy">
                      <span className="design-name-row">
                        <span className="design-name">
                          <strong id={`${id}-name`}>{design.name}</strong>
                        </span>
                        <span className="design-go" aria-hidden="true">
                          <span className="design-go-label">{t('designs.preview')}</span>
                          <ArrowRight />
                        </span>
                      </span>
                      {about}
                    </span>
                  </DesignCard>
                ) : (
                  <div className="np-saved-missing" data-state={now.state}>
                    <span className="starter-art design-none" aria-hidden="true">
                      <LayoutTemplate />
                    </span>
                    <span className="design-copy">
                      <span className="design-name">
                        <strong id={`${id}-name`}>{design.name}</strong>
                      </span>
                      {about}
                    </span>
                    <p className="np-saved-why" id={`${id}-why`}>
                      {now.state === 'checking' ? (
                        <>
                          <Spinner decorative /> Checking that this design is still available…
                        </>
                      ) : (
                        missingText(design, now)
                      )}
                    </p>
                  </div>
                )}
                <div className="np-saved-actions">
                  {now.state === 'missing' && now.other && (
                    <button
                      type="button"
                      className="btn btn-sm np-saved-other"
                      aria-describedby={`${id}-name ${id}-why`}
                      onKeyDown={oncePerPress}
                      onClick={() => now.other && onOpen(design, now.other)}
                    >
                      Preview version {now.other.release}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm np-saved-remove"
                    aria-label={`Remove ${design.name} from ${design.themeName}`}
                    onKeyDown={oncePerPress}
                    onClick={() => {
                      removedAt.current = i;
                      if (onRemove(design)) setSaid(`${design.name} from ${design.themeName} removed. ${saved.length - 1} saved.`);
                      else removedAt.current = null;
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Saves the design its preview shows, in the style and release on show (#6987), or takes it off the saved ones. A design
 * saved in another style or from another version says what pressing it keeps instead: what was saved is only replaced
 * by asking.
 */
export function SaveDesignButton({
  saved,
  design,
  onSave,
  onRemove
}: {
  /** What is saved of this design, if anything. */
  saved: SavedDesign | undefined;
  /** The design as it is shown. */
  design: SavedDesign;
  onSave: (design: SavedDesign) => void;
  onRemove: (design: SavedDesign) => void;
}) {
  const state = savedState(saved, design);
  const label = { none: 'Save design', same: 'Saved', style: 'Save this style', version: 'Save this version' }[state];
  const tip =
    state === 'same'
      ? 'Remove from saved designs'
      : state === 'style'
        ? `Replaces the ${saved?.variationName ?? `${design.themeName} default`} style you saved`
        : state === 'version'
          ? saved?.release === design.release
            ? `Replaces another copy of version ${design.release} you saved`
            : `Replaces version ${saved?.release} you saved`
          : undefined;
  return (
    <Tooltip state={tip}>
      <button
        type="button"
        className="btn np-save"
        data-saved={state === 'same' ? '' : undefined}
        onKeyDown={oncePerPress}
        onClick={() => (state === 'same' ? onRemove(design) : onSave(design))}
      >
        <Bookmark aria-hidden="true" />
        {label}
      </button>
    </Tooltip>
  );
}
