/**
 * What a starting point makes, pictured as New project and the design gallery show it (#4988): an installed theme's kit
 * by its release's cover of Home, and the blank site, the showcase and a kit without covers drawn as its pages in the
 * site's own colours and type. Only an installed theme's starters are drawn here; a kit the catalogue offers before its
 * theme is downloaded is pictured by its covers (DesignPicture, DesignGallery.tsx).
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { findTheme, getTheme } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import { showcaseHome, showcasePages } from '@catalogue/showcase';
import { kitSheetPages, sheetPreviewFile, type SheetSection } from '@catalogue/kit-sheets';
import { installedKitCovers } from '@catalogue/kit-covers';
import { siteLookVars } from '../lib/site-look';
import { usePackPreview, usePreviewExtent } from './PackPreview';
import { hasCovers, installedVariation, KitCoverCard } from './KitCoverPreview';
import './StarterPicture.css';

type PageSketch = { name: string; sections: Array<SheetSection & { whole?: boolean }> };

/** A starter's pages on this theme: a kit's pages and sections, or the showcase's kinds of component (catalogue/showcase.ts). */
function starterPages(starter: StarterId, themeId: string): PageSketch[] {
  if (starter === 'blank') return [{ name: 'Home', sections: [] }];
  if (starter !== 'showcase') {
    const theme = getTheme(themeId);
    const kit = theme.siteKits?.find((k) => k.id === starter);
    return kit ? kitSheetPages(theme, kit) : [{ name: 'Home', sections: [] }];
  }
  const kinds = showcasePages(themeId);
  return [
    { name: 'Home', sections: showcaseHome(themeId).map((componentId) => ({ componentId })) },
    ...kinds.map((k) => ({
      name: k.title,
      sections: k.components.filter((c) => c.insertAs !== 'element').map((c) => ({ componentId: c.componentId }))
    }))
  ];
}

/**
 * The site's own colours and type, from the theme it starts with, so the sketch around the thumbnails matches them.
 * The fonts are the theme's stacks: the editor does not load a pack's font files, so each falls back to a face of
 * its own kind (a serif display stays a serif), which keeps a theme's character even on a blank page.
 */
function siteLook(themeId: string, variationId?: string): CSSProperties {
  const theme = getTheme(themeId);
  return siteLookVars(theme.tokens, variationId ? theme.styleVariations?.find((v) => v.id === variationId) : undefined) as CSSProperties;
}

/**
 * One section's thumbnail, cropped to where its content ends, as the Insert panel shows it: in the style variation the
 * sheet is drawn in when the theme drew the section in it (#4053), so the page and its sections share one look.
 */
function SectionShot({
  themeId,
  section,
  variation,
  whole,
  onReady
}: {
  themeId: string;
  section: SheetSection;
  variation?: string;
  whole?: boolean;
  onReady: (ready: boolean) => void;
}) {
  const file = sheetPreviewFile(getTheme(themeId).previews?.[section.componentId], section, variation);
  const url = usePackPreview(file ? themeId : undefined, file);
  // Cropped where its content ends, unless that content is drawn too close to the page colour to be told from it.
  const measured = usePreviewExtent(file && !whole ? themeId : undefined, file, url);
  const extent = whole ? 1 : measured;
  const ready = !file || !!url;
  useEffect(() => onReady(ready), [ready, onReady]);
  // A thumbnail taken away while it loads (the sheets of another theme, another kit's pages) is no longer waited for.
  const report = useRef(onReady);
  useEffect(() => {
    report.current = onReady;
  });
  useEffect(() => () => report.current(true), []);
  // Another style's thumbnail is fetched when the style changes: the one shown until then stays while it comes, so
  // the sheet keeps its height rather than closing up and opening again.
  const [held, setHeld] = useState<{ url: string; extent: number } | null>(null);
  useEffect(() => {
    if (url) setHeld({ url, extent });
  }, [url, extent]);
  const shown = url ? { url, extent } : file ? held : null;
  if (!shown || shown.extent <= 0) return null;
  return (
    <div className="sheet-shot" style={{ aspectRatio: `320 / ${Math.max(24, Math.round(200 * shown.extent))}` }}>
      <img src={shown.url} alt="" draggable={false} />
    </div>
  );
}

/**
 * A page of the site: its header (with the name being typed, as the site's own header has it) and its sections. `at`
 * is its place among the starter's pages, which tells two pages of one title apart.
 */
function PageSheet({
  themeId,
  variation,
  at,
  page,
  nav,
  siteName,
  className,
  onReady
}: {
  themeId: string;
  variation?: string;
  at: number;
  page: PageSketch;
  nav: string[];
  siteName: string;
  className: string;
  onReady: (key: string, ready: boolean) => void;
}) {
  return (
    <div className={`sheet ${className}`}>
      <div className="sheet-head">
        <b className="ellipsis">{siteName}</b>
        <span className="sheet-nav">
          {nav.map((p, k) => (
            <span key={`${k}:${p}`} className={p === page.name ? 'here' : undefined}>
              {p}
            </span>
          ))}
        </span>
      </div>
      {page.sections.length ? (
        <div className="sheet-page">
          {page.sections.map((s, i) => (
            <SectionShot
              key={`${i}:${s.componentId}`}
              themeId={themeId}
              section={s}
              variation={variation}
              whole={s.whole}
              onReady={(r) => onReady(`${at}:${i}:${s.componentId}`, r)}
            />
          ))}
        </div>
      ) : (
        <>
          <div className="sheet-empty">
            <span>Your first section</span>
          </div>
          <div className="sheet-foot">
            <span className="ellipsis">
              © {new Date().getFullYear()} {siteName}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What a starter makes, drawn as its pages in the site's own colours: Home as a tall sheet built from the theme's
 * real section thumbnails in the order the starter builds it, and each other page beside it, showing its top. A
 * blank site is its one empty page, at the same scale.
 */
function StarterArt({
  starter,
  siteName,
  themeId,
  variation
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
}) {
  // The showcase draws Home and the first two of its kind pages, each showing its top; the rest would be slivers.
  const pages = starter === 'showcase' ? starterPages(starter, themeId).slice(0, 3) : starterPages(starter, themeId);
  const keys = () => pages.flatMap((p, at) => p.sections.map((s, i) => `${at}:${i}:${s.componentId}`));
  const [waiting, setWaiting] = useState<Set<string>>(() => new Set(keys()));
  const onReady = useRef((key: string, ready: boolean) =>
    setWaiting((w) => {
      if (ready === !w.has(key)) return w;
      const next = new Set(w);
      if (ready) next.delete(key);
      else next.add(key);
      return next;
    })
  ).current;
  const [home, ...rest] = pages;
  const name = siteName.trim() || 'Your site';
  const nav = pages.map((p) => p.name);
  return (
    <div
      className={`starter-art ${starter === 'blank' || starter === 'showcase' ? starter : 'kit'}`}
      aria-hidden="true"
      data-loading={waiting.size ? '' : undefined}
      data-theme={themeId}
      style={siteLook(themeId, variation)}
    >
      <PageSheet
        key={themeId}
        themeId={themeId}
        variation={variation}
        at={0}
        page={home}
        nav={nav}
        siteName={name}
        className="home"
        onReady={onReady}
      />
      {rest.length > 0 && (
        <div className="sheet-side">
          {rest.map((p, k) => (
            <PageSheet
              key={`${themeId}:${k + 1}`}
              themeId={themeId}
              variation={variation}
              at={k + 1}
              page={p}
              nav={[p.name]}
              siteName={name}
              className="side"
              onReady={onReady}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A kit starter's covers in style `variation` (none: the kit's own) from the theme's installed release (#4990, #5133);
 * none for the blank site, the showcase or a kit without.
 */
function starterCovers(themeId: string, starter: StarterId, variation: string | undefined) {
  const theme = findTheme(themeId);
  const kit = starter === 'blank' || starter === 'showcase' ? undefined : theme?.siteKits?.find((k) => k.id === starter);
  return theme && kit ? { theme, kit, pages: installedKitCovers(theme.id, kit, variation) } : null;
}

/**
 * What a starter makes, as New project pictures it: a site kit by its release's cover of Home in the style it will be
 * made in (#4990, #5133), that style named beside it unless `nameStyle` is false (a gallery card, whose picture is
 * always in the style it is offered in); the blank site, the showcase and a kit its release drew no covers of in that
 * style by StarterArt.
 */
export function StarterPicture({
  starter,
  siteName,
  themeId,
  variation,
  nameStyle = true
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
  nameStyle?: boolean;
}) {
  const art = <StarterArt starter={starter} siteName={siteName} themeId={themeId} variation={variation} />;
  const covers = starterCovers(themeId, starter, variation);
  if (!covers || !hasCovers(covers.pages)) return art;
  return (
    <KitCoverCard
      className="starter-art cover"
      pages={covers.pages}
      variation={nameStyle ? installedVariation(covers.theme, variation) : undefined}
      fallback={art}
    />
  );
}
