/**
 * Welcome's showcase of designs (#5151): the first designs of the Themes view's Featured order, each by its real cover,
 * opening its preview in the Themes view, and a way to see them all there. A first run leads with it; a short list of
 * projects has a row of it under them.
 *
 * It fills in as the catalogue is read, holding nothing of Welcome up (useWelcomeDesigns): while designs may still come
 * (the first check of a fresh install under way), their places are kept so nothing moves when they arrive.
 */
import { useId, type CSSProperties, type MouseEvent } from 'react';
import { CloudDownload } from 'lucide-react';
import { setState } from '../store';
import type { Design } from '../lib/design-gallery';
import type { ChosenDesign } from '../lib/design-gallery-state';
import { DesignPicture } from './DesignGallery';

/** The design a card opens on, as its cover pictures it: a catalogue theme's at the release shown. */
export function welcomeDesignChoice(d: Design): ChosenDesign {
  const choice = d.theme.choice;
  return {
    themeId: d.theme.id,
    starter: d.kit.id,
    ...(choice.kind === 'available' ? { release: choice.release.version } : {})
  };
}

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
  // As many places as a first check usually brings, so the row doesn't grow as it answers.
  const places = pending && shown.length === 0 ? Math.min(max, 3) : 0;
  const browse = (e: MouseEvent<HTMLButtonElement>, design?: Design) =>
    setState({ themesOpen: true, themesOpener: e.currentTarget, themesDesign: design ? welcomeDesignChoice(design) : null });
  return (
    <section className={`welcome-designs ${className}`.trim()} aria-labelledby={`${uid}-title`} aria-busy={places > 0 || undefined}>
      <header className="welcome-designs-head">
        <h3 id={`${uid}-title`}>{title}</h3>
        <button type="button" className="btn btn-sm btn-ghost" disabled={disabled} onClick={(e) => browse(e)}>
          See all designs
        </button>
      </header>
      <ul className="welcome-design-grid" aria-label="Designs" style={{ '--designs': Math.max(shown.length, places) } as CSSProperties}>
        {shown.map((d, i) => (
          <li key={d.key}>
            <button
              type="button"
              className="design-card welcome-design"
              data-design={d.key}
              disabled={disabled}
              aria-labelledby={`${uid}-${i}-name`}
              aria-describedby={`${uid}-${i}-theme`}
              onClick={(e) => browse(e, d)}
            >
              <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
              <span className="design-copy">
                <strong id={`${uid}-${i}-name`}>{d.kit.name}</strong>
                <span className="design-theme" id={`${uid}-${i}-theme`}>
                  {fresh.has(d.key) && <span className="badge accent design-new">New</span>}
                  <span>{d.theme.name} theme</span>
                  {d.theme.download && (
                    <span className="badge">
                      <CloudDownload aria-hidden="true" />
                      Download
                    </span>
                  )}
                </span>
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
