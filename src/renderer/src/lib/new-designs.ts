/**
 * The designs Welcome shows (#5151) and whether the theme catalogue has New designs the person hasn't seen in the Themes
 * view yet (#5149). Worked out over the designs the Themes view would show, from the same choices and starting points
 * the engine has refused, so a kit only the catalogue's newest release has, which an installed older release doesn't
 * show, never holds the New mark on, and in its Featured order, so Welcome leads with what the Themes view leads with.
 *
 * It reads the catalogue as the app last verified it, and follows each change, without checking it: the app's own checks
 * keep it current (Welcome on show asks for one, #5138). Nothing here waits on them: Welcome's projects never do.
 */
import { useMemo } from 'react';
import type { Design } from './design-gallery';
import { designThemes, galleryDesigns } from './design-gallery';
import { designDiscovery, hasUnseenDesigns, newDesignKeys, sortDesigns } from './design-order';
import { useSeenDesigns } from './design-seen';
import { useProjectThemes } from './project-themes';
import { useRefusedStarters } from './starter-refusals';

export interface WelcomeDesigns {
  /** Every design the Themes view would show, in its Featured order: empty until the catalogue has been read. */
  designs: readonly Design[];
  /** The designs marked New in the Themes view (newDesignKeys), by key. */
  fresh: ReadonlySet<string>;
  /** Some New design hasn't been shown in the Themes view yet: its entry says so. */
  unseen: boolean;
  /**
   * There are no designs to show yet, but some may come: the catalogue hasn't been read, or this launch's first check of
   * it is still to answer. Once this is false with no designs, there is nothing to show (offline with no saved copy).
   */
  pending: boolean;
}

const NONE: readonly Design[] = [];
const NO_KEYS: ReadonlySet<string> = new Set();

export function useWelcomeDesigns(): WelcomeDesigns {
  const { themes, view } = useProjectThemes({ passive: true });
  const refused = useRefusedStarters();
  const seen = useSeenDesigns();
  return useMemo(() => {
    if (!themes) return { designs: NONE, fresh: NO_KEYS, unseen: false, pending: true };
    const discovery = designDiscovery(view);
    const designs = sortDesigns(galleryDesigns(designThemes(themes.choices, { refused })), 'featured', discovery);
    const now = Date.now();
    return {
      designs,
      fresh: newDesignKeys(designs, discovery, seen, now),
      unseen: hasUnseenDesigns(designs, discovery, seen, now),
      pending: designs.length === 0 && !!view?.unanswered
    };
  }, [themes, view, refused, seen]);
}
