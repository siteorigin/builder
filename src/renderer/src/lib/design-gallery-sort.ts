/**
 * The order a gallery of designs is in (#5149), the same wherever the gallery is shown, so the Themes view and New
 * project's first step list the same designs in the same order under the same Sort control: Featured until another is
 * chosen, once there are two designs to order, and Newest offered while some design has a date. One that goes (the
 * designs changed) is Featured again once no check is under way, so a check that brings it back finds it as it was. A
 * search puts the designs it names first in the Featured order; an order chosen by hand (by name, newest first) is kept
 * as chosen.
 */
import { useEffect, useMemo, useState } from 'react';
import { rankGallery, type Design } from './design-gallery';
import { DESIGN_SORTS, hasDesignDates, sortDesigns, type DesignDiscovery, type DesignSort } from './design-order';
import { useI18n } from './i18n';

export function useGallerySort({
  designs,
  found,
  discovery,
  checking,
  query
}: {
  designs: readonly Design[];
  found: readonly Design[];
  discovery: DesignDiscovery;
  checking: boolean;
  query: string;
}) {
  const [chosen, setSort] = useState<DesignSort>('featured');
  const options = useMemo<readonly DesignSort[]>(
    () => (designs.length > 1 ? DESIGN_SORTS.filter((s) => s !== 'newest' || hasDesignDates(designs, discovery)) : ['featured']),
    [designs, discovery]
  );
  const gone = !options.includes(chosen);
  useEffect(() => {
    if (!checking && gone) setSort('featured');
  }, [checking, gone]);
  const sort = gone ? 'featured' : chosen;
  const { t } = useI18n('welcome');
  const ordered = useMemo(() => {
    const sorted = sortDesigns(found, sort, discovery);
    return sort === 'featured' ? rankGallery(sorted, query, (id) => t(`siteType.${id}`)) : sorted;
  }, [found, sort, discovery, query, t]);
  return { sort, options, setSort, ordered };
}
