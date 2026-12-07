import { SquareDashed } from 'lucide-react';
import type { ElementRef } from '@shared/types';
import { Tooltip } from '../../components/Tooltip';
import { Header } from './chrome';
import { selectAndFocus } from './reveal';

/**
 * A slot of a placement, picked by its empty box (#652). It has no settings or styles of its own: what is clicked in
 * Insert, or dragged onto it, goes in it. Its placement's own settings are one click away.
 */
export function SlotInspector({
  label,
  description,
  placement,
  placementName
}: {
  label: string;
  description?: string;
  placement: ElementRef;
  placementName: string;
}) {
  return (
    <>
      <Header
        title={label}
        icon={<SquareDashed />}
        kind={
          <>
            Place for content in{' '}
            <Tooltip state="Select the whole component" shortcut="stepOut">
              <button className="link-btn" onClick={() => selectAndFocus(placement)}>
                {placementName}
              </button>
            </Tooltip>
          </>
        }
      />
      {description?.trim() ? <p className="insp-note">{description.trim()}</p> : null}
      <p className="insp-note muted">Click an element or component in Insert, or drag one onto this place, to put it here.</p>
    </>
  );
}
