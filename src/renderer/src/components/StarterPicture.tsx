/**
 * What a starting point makes, pictured as New project and the design gallery show it (#4988): an installed theme's kit
 * by the catalogue's cover of its Home page, and the blank site, the showcase and a kit without covers drawn as its pages in the
 * site's own colours and type. Only an installed theme's starters are drawn here; a kit the catalogue offers before its
 * theme is downloaded is pictured by its covers (DesignPicture, DesignGallery.tsx).
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { findTheme, getTheme } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import { showcaseHome, showcasePages } from '@catalogue/showcase-pages';
import { isSketch, kitSheetPages, sheetPreviewFile, type SheetPart, type SheetSection, type SketchMark } from '@catalogue/kit-sheets';
import type { KitCoverPage } from '@catalogue/kit-covers';
import { siteLookVars } from '@catalogue/site-look';
import { openingSections } from '@catalogue/opening-sections';
import { SectionPicture } from './SectionPicture';
import { usePackPreviewState, usePreviewExtent } from './PackPreview';
import { hasCovers, installedVariation, KitCoverCard } from './KitCoverPreview';
import './StarterPicture.css';

type PageSketch = { name: string; sections: SheetPart[] };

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
    { name: 'Home', sections: showcaseHome(kinds).map((componentId) => ({ componentId })) },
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

/** What a section is drawn as when there is nothing to draw it from: some content, never a gap or an empty page. */
const UNPICTURED: SketchMark[] = [{ kind: 'heading' }, { kind: 'text' }];

/**
 * A section drawn as what it holds (#5895): its headings in the site's own face, and shapes in the site's colours for
 * its text, pictures and the rest. Nothing is fetched for it, so no sheet waits for one.
 */
function SectionSketch({ marks, fill = (t) => t }: { marks: readonly SketchMark[]; fill?: (text: string) => string }) {
  return (
    <div className="sheet-sketch">
      {(marks.length ? marks : UNPICTURED).map((m, i) =>
        m.kind === 'heading' && m.text ? (
          <b key={i}>{fill(m.text)}</b>
        ) : m.kind === 'cards' ? (
          <span key={i} className="mark cards">
            {[0, 1, 2].map((c) => (
              <span key={c} className={m.picture ? 'pictured' : undefined} />
            ))}
          </span>
        ) : (
          <span key={i} className={`mark ${m.kind}`} />
        )
      )}
    </div>
  );
}

/**
 * One section's thumbnail, cropped to where its content ends, as the Insert panel shows it: in the style variation the
 * sheet is drawn in when the theme drew the section in it (#4053), so the page and its sections share one look.
 */
function SectionShot({
  themeId,
  section,
  variation,
  onReady
}: {
  themeId: string;
  section: SheetSection;
  variation?: string;
  onReady: (ready: boolean) => void;
}) {
  const file = sheetPreviewFile(getTheme(themeId).previews?.[section.componentId], section, variation);
  const preview = usePackPreviewState(themeId, file);
  const url = preview.state === 'ready' ? preview.url : null;
  // Cropped where its content ends, unless that content is drawn too close to the page colour to be told from it.
  const extent = usePreviewExtent(file ? themeId : undefined, file, url);
  const ready = preview.state !== 'loading';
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
  // None to show, or one so near the page's colour that nothing in it can be seen.
  if (preview.state === 'missing' || (url && extent <= 0)) return <SectionSketch marks={UNPICTURED} />;
  const shown = url ? { url, extent } : held;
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
  // A blank page's opening sections, as the canvas will offer them on it (catalogue/opening-sections).
  const starts = page.sections.length ? [] : openingSections(getTheme(themeId), { variation, home: at === 0 });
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
          {page.sections.map((s, i) =>
            isSketch(s) ? (
              <SectionSketch
                key={`${i}:sketch`}
                marks={s.marks}
                fill={(t) => t.replaceAll('{siteName}', () => siteName).replaceAll('{pageTitle}', () => page.name)}
              />
            ) : (
              <SectionShot
                key={`${i}:${s.componentId}`}
                themeId={themeId}
                section={s}
                variation={variation}
                onReady={(r) => onReady(`${at}:${i}:${s.componentId}`, r)}
              />
            )
          )}
        </div>
      ) : (
        <>
          {/* The room the first section goes in, as the canvas draws it once the site is made (EmptyPageCard), with the
              theme's opening sections it will offer there, pictured in the style chosen. */}
          <div className="sheet-empty">
            <b>Your first section</b>
            <span className="sheet-empty-note">
              {starts.length
                ? 'On the canvas, start from one of these layouts or leave it empty'
                : 'Add it on the canvas, or leave it empty'}
            </span>
            {starts.length > 0 && (
              <span className="sheet-starts">
                {starts.map((s) => (
                  <span key={s.componentId} className="sheet-start">
                    <SectionPicture
                      parts={[{ ref: { pack: themeId, file: s.file }, componentId: s.componentId }]}
                      size="tile"
                      fallback={<SectionSketch marks={UNPICTURED} />}
                    />
                    <span className="sheet-start-name ellipsis">{s.name}</span>
                  </span>
                ))}
              </span>
            )}
          </div>
          <div className="sheet-foot">
            <span className="sheet-foot-row">
              <b className="ellipsis">{siteName}</b>
              <span className="sheet-nav">
                {nav.map((p, k) => (
                  <span key={`${k}:${p}`}>{p}</span>
                ))}
              </span>
            </span>
            <span className="sheet-foot-legal ellipsis">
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
 * real section thumbnails in the order the starter builds it (a section of basic elements sketched, SectionSketch), and each other page beside it, showing its top. A
 * blank site is its one empty page, at the same scale. `homeOnly`: a kit on a card, where the picture is the card's
 * own (tokens.css), is its Home alone, edge to edge from the top, as a cover would show it; its header still lists
 * every page.
 */
function StarterArt({
  starter,
  siteName,
  themeId,
  variation,
  homeOnly = false
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
  homeOnly?: boolean;
}) {
  // The showcase draws Home and the first two of its kind pages, each showing its top; the rest would be slivers.
  const all = starter === 'showcase' ? starterPages(starter, themeId).slice(0, 3) : starterPages(starter, themeId);
  const single = homeOnly && starter !== 'blank' && starter !== 'showcase';
  // Only the pages drawn are waited for.
  // A card has one picture: where a kit leaves its Home empty, a page it fills says more of it (#5895).
  const pages = single ? [all.find((p) => p.sections.length) ?? all[0]] : all;
  const keys = () => pages.flatMap((p, at) => p.sections.flatMap((s, i) => (isSketch(s) ? [] : [`${at}:${i}:${s.componentId}`])));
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
  // A blank site's one page has no menu (#6866).
  const nav = starter === 'blank' ? [] : all.map((p) => p.name);
  return (
    <div
      className={`starter-art ${starter === 'blank' || starter === 'showcase' ? starter : 'kit'}${single ? ' home-only' : ''}`}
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
 * What a starter makes, as New project pictures it: a site kit by its cover of Home in the style it will be made in
 * (#4990, #5133), from `covers`, the kit's pictures in that style as the catalogue lists them for the installed
 * release (design-gallery.ts coversIn), that style named beside it unless `nameStyle` is false (a gallery card, whose
 * picture is always in the style it is offered in); the blank site, the showcase and a kit the catalogue has no covers
 * of in that style by StarterArt, `homeOnly` on a card.
 */
export function StarterPicture({
  starter,
  siteName,
  themeId,
  variation,
  covers,
  flick,
  nameStyle = true,
  homeOnly = false,
  lead
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
  covers: readonly KitCoverPage[];
  flick?: boolean;
  nameStyle?: boolean;
  homeOnly?: boolean;
  /** The key of the page to picture a kit by, where it has a cover of it (KitCoverCard), rather than Home. */
  lead?: string;
}) {
  const art = <StarterArt starter={starter} siteName={siteName} themeId={themeId} variation={variation} homeOnly={homeOnly} />;
  const theme = findTheme(themeId);
  if (!theme || starter === 'blank' || starter === 'showcase' || !hasCovers(covers)) return art;
  return (
    <KitCoverCard
      className="starter-art cover"
      pages={covers}
      lead={lead}
      flick={flick}
      variation={nameStyle ? installedVariation(theme, variation) : undefined}
      fallback={art}
    />
  );
}
