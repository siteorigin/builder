/**
 * The designs a startup assistant's answer recommends (#5340), as cards in the gallery's own words and pictures: the
 * design's cover in the style recommended, its name, its theme (Installed when it is on this computer), that style by
 * its colours, and why it fits. Preview opens it in the Themes view, on its stage, in that style; Start with this design
 * opens New project on naming the site, with the design, its style and the name suggested for the site.
 *
 * Each recommendation names the release it was checked against (RecommendedDesign), and is read again from the designs
 * on offer now (chosenDesignTheme): one whose theme, release or style went since is said to be no longer available,
 * with why it was recommended. A theme to download that can't be now (a saved copy of the catalogue) can still be
 * previewed, and says why it can't be started from yet, with Try again, as the gallery's preview does (#5137).
 */
import { useEffect, useId, useMemo, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { Eye, Info } from 'lucide-react';
import { findTheme } from '@catalogue/index';
import type { StartupBrief } from '@shared/startup-brief';
import type { RecommendedDesign } from '@shared/startup-chat';
import { setState } from '../store';
import { chosenDesignTheme, designDownloadsFirst } from '../lib/design-gallery';
import type { ChosenDesign } from '../lib/design-gallery-state';
import { useProjectThemes } from '../lib/project-themes';
import { useRefusedStarters } from '../lib/starter-refusals';
import { DesignName, DesignPicture, DownloadBlocked, StyleSwatches, ThemeLine, shownVariation } from './DesignGallery';
import { Spinner } from './ui';

/**
 * The card keyboard focus was last in, by its ID: the one whose control, removed or disabled under the focus, hands it
 * on to another control of the same card. Focus that went elsewhere since is somewhere else, and is left there.
 */
let focusedCard: string | null = null;

/** A held key presses once: its repeats don't press the control that took the place of the one pressed. */
const oncePerPress = (e: KeyboardEvent) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.repeat) e.preventDefault();
};

/** What a card says of a recommended design that isn't on offer any more. */
export const RECOMMENDATION_GONE = 'This design is no longer available.';

/**
 * The design a recommendation names, as the Themes view and New project are handed it, with the brief its answer gave
 * (#5341).
 */
export function recommendedChoice(d: RecommendedDesign, brief?: StartupBrief): ChosenDesign {
  return {
    themeId: d.themeId,
    starter: d.kitId,
    release: d.version,
    ...(d.digest !== undefined ? { digest: d.digest } : {}),
    ...(d.variation ? { variation: d.variation } : {}),
    ...(d.suggestedSiteName?.trim() ? { siteName: d.suggestedSiteName.trim() } : {}),
    ...(brief ? { startupBrief: brief } : {})
  };
}

/**
 * The cards of one answer's recommendations, best first. `disabled`: nothing here is acted on (Welcome is covered by a
 * project opening). `onStart`: New project, on naming the site, for the design chosen. `brief`: what the author said
 * about the site, as the answer summed it up (#5341), which goes with each design chosen.
 */
export function RecommendedDesigns({
  designs,
  brief,
  disabled,
  onStart
}: {
  designs: readonly RecommendedDesign[];
  brief?: StartupBrief;
  disabled?: boolean;
  onStart(design: ChosenDesign): void;
}) {
  // The designs on offer as the catalogue was last read: the finder never sets off a check of its own, only Try again.
  const { themes: offered, retry, revoked } = useProjectThemes({ passive: true });
  const refused = useRefusedStarters();
  const uid = useId();
  return (
    <section className="finder-recs" aria-label="Recommended designs">
      <ol className="finder-rec-list">
        {designs.map((d, i) => (
          <RecommendedCard
            key={`${d.themeId}/${d.kitId}/${d.variation ?? ''}`}
            d={d}
            brief={brief}
            id={`${uid}-${i}`}
            offered={offered}
            refused={refused}
            revoked={revoked}
            retry={retry}
            disabled={disabled}
            onStart={onStart}
          />
        ))}
      </ol>
    </section>
  );
}

type Offered = ReturnType<typeof useProjectThemes>;

function RecommendedCard({
  d,
  brief,
  id,
  offered,
  refused,
  revoked,
  retry,
  disabled,
  onStart
}: {
  d: RecommendedDesign;
  brief?: StartupBrief;
  id: string;
  offered: Offered['themes'];
  refused: ReadonlyMap<string, ReadonlySet<string>>;
  revoked: Offered['revoked'];
  retry: () => void;
  disabled?: boolean;
  onStart(design: ChosenDesign): void;
}) {
  const choice = useMemo(() => recommendedChoice(d, brief), [d, brief]);
  // The design as it is offered now: its theme at the release recommended, in the style recommended, with the kit.
  const theme = useMemo(
    () => (offered ? chosenDesignTheme(offered.choices, choice, refused, revoked) : null),
    [offered, choice, refused, revoked]
  );
  const kit = theme?.kits.find((k) => k.id === d.kitId) ?? null;
  const nameId = `${id}-name`;
  const themeId = `${id}-theme`;
  const styleId = `${id}-style`;
  const whyId = `${id}-why`;
  // A theme to download that can't be now: it can be looked at, and started from once the catalogue is found again.
  const blocked = !!offered && !!theme && designDownloadsFirst(theme, (t) => !!findTheme(t)) && !offered.canDownload;
  const ready = !!theme && !!kit;

  const ref = useRef<HTMLLIElement>(null);
  const onFocus = () => {
    focusedCard = id;
  };
  // Gone to another control outside the card (not nowhere, as a control removed or disabled leaves it): not the card's.
  const onBlur = (e: FocusEvent<HTMLLIElement>) => {
    if (focusedCard === id && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) focusedCard = null;
  };
  // The catalogue found again (Try again gone), lost (Start disabled), or the design gone: focus left nowhere from this
  // card stays in it, on Start when it can be pressed, else Preview, else the card itself.
  useEffect(() => {
    const card = ref.current;
    if (focusedCard !== id || disabled || !card) return;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    const target =
      card.querySelector<HTMLButtonElement>('.finder-rec-actions .finder-rec-start:not(:disabled)') ??
      card.querySelector<HTMLButtonElement>('.finder-rec-actions .btn:not(:disabled)') ??
      card;
    target.focus();
  }, [blocked, ready, disabled, id]);

  if (!theme || !kit) {
    // Still being read, or gone: the card keeps what the answer said of it.
    const loading = !offered;
    return (
      <li
        ref={ref}
        tabIndex={-1}
        onFocus={onFocus}
        onBlur={onBlur}
        className="finder-rec finder-rec-gone"
        aria-labelledby={nameId}
        aria-describedby={`${themeId} ${whyId}`}
        aria-busy={loading || undefined}
      >
        <div className="design-copy finder-rec-copy">
          <span className="design-name">
            <strong id={nameId}>{d.kitName}</strong>
          </span>
          <span className="design-theme" id={themeId}>
            <span className="design-theme-name">
              {d.themeName} theme{d.variationName ? `, in its ${d.variationName} style` : ''}
            </span>
          </span>
          {d.rationale && (
            <p className="finder-rec-why" id={whyId}>
              {d.rationale}
            </p>
          )}
          <p className="finder-rec-status" role="status">
            {loading ? (
              <>
                <Spinner decorative /> Loading designs…
              </>
            ) : (
              <>
                <Info aria-hidden="true" /> {RECOMMENDATION_GONE}
              </>
            )}
          </p>
        </div>
      </li>
    );
  }

  const variation = d.variation ? shownVariation(theme, kit, d.variation) : undefined;
  // Each press is a request of its own, given as a fresh copy: pressed again after another style or design was looked at
  // in the preview, it shows the recommendation again rather than being taken for the request already open.
  const preview = (e: MouseEvent<HTMLButtonElement>) =>
    setState({ themesOpen: true, themesOpener: e.currentTarget, themesDesign: { ...choice } });
  const described = [themeId, variation ? styleId : '', d.rationale ? whyId : ''].filter(Boolean).join(' ');
  return (
    <li
      ref={ref}
      tabIndex={-1}
      onFocus={onFocus}
      onBlur={onBlur}
      className="finder-rec"
      aria-labelledby={nameId}
      aria-describedby={described}
      data-design={`${d.themeId}/${d.kitId}`}
    >
      <DesignPicture theme={theme} starter={kit.id} variation={d.variation ?? kit.variation} anyStyle stylePreview />
      <div className="design-copy finder-rec-copy">
        <DesignName name={kit.name} id={nameId} newId={`${id}-new`} />
        <ThemeLine theme={theme} id={themeId} />
        {variation && (
          <span className="finder-rec-style" id={styleId}>
            <StyleSwatches swatches={variation.swatches} />
            <span className="finder-rec-style-name">In its {variation.name} style</span>
          </span>
        )}
        {d.rationale && (
          <p className="finder-rec-why" id={whyId}>
            {d.rationale}
          </p>
        )}
        <div className="finder-rec-actions">
          <button
            type="button"
            className="btn btn-sm"
            aria-describedby={nameId}
            disabled={disabled}
            onKeyDown={oncePerPress}
            onClick={preview}
          >
            <Eye aria-hidden="true" />
            Preview
          </button>
          <button
            type="button"
            // Not filled: Welcome keeps one primary action, and the card's two actions are choices of the same weight.
            className="btn btn-sm finder-rec-start"
            disabled={disabled || blocked}
            // Focus can land here from Try again under a held key: its repeats start nothing.
            onKeyDown={oncePerPress}
            onClick={() => onStart(choice)}
          >
            {/* Named for its design, so it is never taken for the Start of the preview open beside it. */}
            Start with {kit.name}
          </button>
        </div>
        {blocked && offered && <DownloadBlocked theme={theme.name} notice={offered.notice} onRetry={retry} />}
      </div>
    </li>
  );
}
