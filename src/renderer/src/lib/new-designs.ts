/**
 * Whether the theme catalogue has New designs the person hasn't seen in the Themes view yet (#5149), for a surface outside
 * it to say so: Welcome's Themes entry. Worked out over the designs the Themes view would show, from the same choices and
 * starting points the engine has refused, so a kit only the catalogue's newest release has, which an installed older
 * release doesn't show, never holds it on.
 *
 * It reads the catalogue as the app last verified it, and follows each change, without checking it: the app's own checks
 * keep it current.
 */
import { useMemo } from 'react';
import { designThemes, galleryDesigns } from './design-gallery';
import { designDiscovery, hasUnseenDesigns } from './design-order';
import { useSeenDesigns } from './design-seen';
import { useProjectThemes } from './project-themes';
import { useRefusedStarters } from './starter-refusals';

export function useUnseenDesigns(): boolean {
  const { themes, view } = useProjectThemes({ passive: true });
  const refused = useRefusedStarters();
  const seen = useSeenDesigns();
  return useMemo(() => {
    if (!themes) return false;
    const designs = galleryDesigns(designThemes(themes.choices, { refused }));
    return hasUnseenDesigns(designs, designDiscovery(view), seen, Date.now());
  }, [themes, view, refused, seen]);
}
