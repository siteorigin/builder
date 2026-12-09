/**
 * Welcome's showcase of designs (#5151): the first designs of the Themes view's Featured order, each by its real cover,
 * opening its preview in the Themes view, and a way to see them all there. A first run leads with it; a short list of
 * projects has a row of it under them.
 *
 * It fills in as the catalogue is read, holding nothing of Welcome up (useWelcomeDesigns): while designs may still come
 * (the first check of a fresh install under way), their places are kept so nothing moves when they arrive.
 */
import { useId, type CSSProperties, type MouseEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { setState } from '../store';
import type { Design } from '../lib/design-gallery';
import type { DesignPick } from '../lib/design-gallery-state';
import { DesignName, DesignPicture, ThemeLine } from './DesignGallery';

/** The design a card opens on in the Themes view: opened there as its gallery would open it. */
export const welcomeDesignChoice = (d: Design): DesignPick => ({ themeId: d.theme.id, starter: d.kit.id });

export function WelcomeDesigns({
  designs,
  fresh,
  pending,
  max,
  title,
  disabled = false,
  className = ''
}: {
  designs: readonly Design[];
  fresh: ReadonlySet<string>;
  /** Designs may still come: their places are kept. */
  pending: boolean;
  /** How many designs to show at most. */
  max: number;
  title: string;
  disabled?: boolean;
  className?: string;
}) {
  const uid = useId();
  const shown = designs.slice(0, max);
  // While designs may still come, every place up to `max` is kept, so the showcase never grows under someone reading
  // or aiming at it; places the answer doesn't fill go when it comes.
  const places = pending ? Math.max(0, max - shown.length) : 0;
  const browse = (e: MouseEvent<HTMLButtonElement>, design?: Design) =>
    setState({ themesOpen: true, themesOpener: e.currentTarget, themesDesign: design ? welcomeDesignChoice(design) : null });
  return (
    <section className={`welcome-designs ${className}`.trim()} aria-labelledby={`${uid}-title`} aria-busy={places > 0 || undefined}>
      <header className="welcome-designs-head">
        <h3 id={`${uid}-title`}>{title}</h3>
        <button type="button" className="btn btn-sm btn-ghost" disabled={disabled} onClick={(e) => browse(e)}>
          See all designs
          <ArrowRight aria-hidden="true" />
        </button>
      </header>
      <ul className="welcome-design-grid" aria-label="Designs" style={{ '--designs': shown.length + places } as CSSProperties}>
        {shown.map((d, i) => (
          <li key={d.key}>
            <button
              type="button"
              className="design-card welcome-design"
              data-design={d.key}
              disabled={disabled}
              aria-labelledby={`${uid}-${i}-name`}
              aria-describedby={fresh.has(d.key) ? `${uid}-${i}-new ${uid}-${i}-theme` : `${uid}-${i}-theme`}
              onClick={(e) => browse(e, d)}
            >
              <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
              <span className="design-copy">
                {/* The gallery's own name and theme line, so a design reads the same here as in the Themes view. */}
                <DesignName name={d.kit.name} id={`${uid}-${i}-name`} newId={`${uid}-${i}-new`} isNew={fresh.has(d.key)} />
                <ThemeLine theme={d.theme} id={`${uid}-${i}-theme`} />
              </span>
            </button>
          </li>
        ))}
        {Array.from({ length: places }, (_, i) => (
          <li key={`place-${i}`} className="welcome-design-place" aria-hidden="true">
            <span className="starter-art" />
            <span className="design-copy">
              <span className="welcome-design-line" />
              <span className="welcome-design-line short" />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
