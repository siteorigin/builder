// SiteOrigin Studio preview bridge.
// Injected only into the editor's in-memory development session; never written to project source.
// It reports selection, geometry and diagnostics and accepts a fixed set of editor commands.
//
// Its modules (./bridge/) only declare when they load. Each one that listens to the page, watches it or patches
// what the page can call does so in its install function, and the calls below run them in the order the bridge
// has always run them: listeners for the same event run in the order they were added.
import { inkBounds } from './ink-bounds.js';
import { bridge, measuring, parentWin, sessionId } from './bridge/state.js';
import { installNavigation, reloadMissingPage, shownPath, shownAddress } from './bridge/navigation.js';
import { layersPassStyle, MOVE_HIDDEN, send } from './bridge/dom.js';
import { installGhost } from './bridge/ghost.js';
import { scheduleRects, UNLINKED_SELECTED } from './bridge/rects.js';
import { installKeepInView } from './bridge/keep-in-view.js';
import { installScrollTo } from './bridge/scroll-to.js';
import { settleDrafts } from './bridge/reveal.js';
import { installEditMode } from './bridge/edit-mode.js';
import { installCursor } from './bridge/cursor.js';
import { installForms, reportForms } from './bridge/forms.js';
import { installTextFocus, reportTextFocus } from './bridge/text-focus.js';
import { installToolbar } from './bridge/toolbar.js';
import { previewState, settled } from './bridge/layout.js';
import { installForcedStates } from './bridge/forced-states.js';
import { installReplay, reducedMotion, stopReplay } from './bridge/replay.js';
import { installScrollMotionPreview, stopScrollMotionPreview } from './bridge/scroll-motion-preview.js';
import { installCommands } from './bridge/commands.js';
import { installBoardZoom } from './bridge/board-zoom.js';
import { livenessPort } from './bridge/liveness.js';
import { endMove, MOVE_INTO, settleMove } from './bridge/move-preview.js';
import { endStandIns, settleStandIns, STAND_IN_BAR, STAND_IN_HIDDEN, STAND_IN_INTO } from './bridge/stand-ins.js';
import { clearVariants, settleVariants } from './bridge/variant-preview.js';
import { DELETE_HIDDEN, endDeletes, settleDeletes } from './bridge/delete-preview.js';
import { installPageWatch } from './bridge/page-watch.js';
import { installFileDrag } from './bridge/file-drag.js';
import { hiddenWatched } from './bridge/hidden-reveal.js';
import { installReporting, reportError, reportHistory, reportRenderErrors, retryRenderErrors } from './bridge/reporting.js';
import { holdReload, holdUpdate } from './bridge/reload-hold.js';
import { buildBroken, installViteOverlay, overlayAtReady, updateApplied, viteErrorReported } from './bridge/vite-overlay.js';
import { EDITOR_FRAME_NAME } from '../shared/preview-frame.ts';

installNavigation();
installGhost();
installKeepInView();
installScrollTo();
installEditMode();
installCursor();
installForms();
installTextFocus();
installToolbar();
installForcedStates();
installReplay();
installScrollMotionPreview();
installCommands();
installBoardZoom();
installPageWatch();
installFileDrag();
installReporting();
installViteOverlay();

// In the editor's own frames and windows the page's scrollbar takes no room from it, as a phone's overlay scrollbar
// takes none (#4138): the page is laid out, measured and pictured at the frame's whole width, and still scrolls. The
// page's head says so before any of it is drawn (HIDE_FRAME_SCROLLBAR_JS); this makes sure of it before the editor
// hears the page is ready, on a page whose head did not.
const editorFrame = EDITOR_FRAME_NAME.test(sessionId);
if (editorFrame) document.documentElement.style.setProperty('scrollbar-width', 'none', 'important');

if (import.meta.hot) {
  // Sent once the batch's own update has been applied (src/runtime/publication-gate.ts), and acknowledged as this
  // revision even when a later one arrives before the page has painted it.
  import.meta.hot.on('siteorigin:revision', (data) => {
    const applied = data.revision;
    const batch = data.batch;
    bridge.revision = applied;
    // An element asked for at this revision is looked for now (#4516).
    if (hiddenWatched()) bridge.hiddenDirty = true;
    // A move shown before its save gives way to the page, which has rendered the update by now (Vite applies an update
    // before it passes on what was sent after it), and so do stand-ins of elements inserted or duplicated.
    settleMove();
    settleStandIns();
    // An element deleted before its save has been rendered away by now.
    settleDeletes();
    // An option chosen in the Inspector gives way to its save once the page shows it.
    settleVariants();
    // The change shows as designed: a replay of what was there before stops, and a jump through a rise on its way lets go.
    stopReplay();
    stopScrollMotionPreview();
    // A code placement that threw is tried again with the change (#1526).
    retryRenderErrors();
    // The selection's boxes and spacing are reported again before the revision is acknowledged: an update of styles
    // alone changes no element the page watches, and the editor's handles go on what was reported last.
    scheduleRects();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        settleDrafts();
        // A placement still showing its note is reported for this change before the change is said to be shown, so
        // the editor never takes the page as working with it.
        reportRenderErrors();
        // A change shown while a build error still stands (an overlay no update has mended) does not mend it (#4509).
        send('revisionApplied', { revision: applied, ...(buildBroken() ? { buildBroken: true } : {}) });
        // The preview server waits for this before the editor replaces the files of the next save: the canvas's, not a
        // measuring frame's, which may take an update long before the canvas has.
        if (!measuring) import.meta.hot.send('siteorigin:applied', { revision: applied, batch });
      })
    );
  });
  // A build error: an update the editor waits on is not coming (the editor's picks stop waiting for it).
  import.meta.hot.on('vite:error', (data) => {
    const err = data?.err;
    // A move shown before its save shows the page as it is: the save will not reach it. Nor will an insert's, a
    // deletion's (what it took off the page goes back), nor an option of a design chosen in the Inspector.
    endMove();
    endStandIns();
    endDeletes();
    clearVariants();
    const file = err?.loc?.file || err?.id;
    reportError(err?.message || 'Build error', err?.stack, file, true);
    // Vite draws its overlay for this error next (bridge/vite-overlay.js): it is not reported twice.
    viteErrorReported(file);
  });
  // The whole page is about to load again: the editor says whether it does, or is being left (#6937).
  import.meta.hot.on('vite:beforeFullReload', holdReload);
  import.meta.hot.on('vite:beforeUpdate', holdUpdate);
  // An update of the file Vite's overlay named, applied with the overlay gone from the page: its error is mended (#4509).
  import.meta.hot.on('vite:afterUpdate', updateApplied);
}

const style = document.createElement('style');
// A button with no destination is left out of the site: Edit shows it dashed so it can be fixed, Preview leaves it
// out as visitors will see the page. A note only for the author (a video section with no video yet) is the same.
// A placement's styles for a code component are important, so hiding takes the weight of an id no element has.
style.textContent =
  'html[data-so-editing] a, html[data-so-editing] summary, html[data-so-editing] button { cursor: default; } html[data-so-editing] [contenteditable] { cursor: text; }' +
  // A frame embedded in the page (a video, a map, another site's embed) is a document of its own, which would take the
  // pointer from the bridge: in Edit it takes none, so a hover outlines its component and a click selects it. Preview
  // hands it back, so the author can play the video or move the map.
  ' html[data-so-editing] :is(iframe, embed, object):not(#so-editor) { pointer-events: none !important; }' +
  // An element styled to let the pointer pass through (Pointer events: None) writes it through this variable on the
  // canvas (generator/style-rules.ts, EDITOR_POINTER_VAR): Edit keeps it hoverable, selectable and editable, and
  // Preview, which sets nothing, lets the pointer through as the website does.
  ' html[data-so-editing] { --_so-editor-pointer-events: auto; }' +
  ' html:not([data-so-editing]) :is([data-so-unlinked], [data-so-editor-only]):not(#so-editor) { display: none !important; }' +
  // A blog feed that lists nothing is left off the website (the theme's base styles); Edit shows it, to be changed.
  " html[data-so-editing] :is([class$='-blog-posts__root'], [class*='-blog-posts__root ']):not(:has(li)):not(#so-editor)," +
  " html[data-so-editing] :is([class$='-blog-featured__root'], [class*='-blog-featured__root ']):not(:has([class$='__card'], [class*='__card '])):not(#so-editor) { display: block; }" +
  // In its own colours and shadow, so it can be styled as it will look, and without the dashes while it is selected
  // itself: the editor's rings are around it then, and the Inspector says it has no link (markUnlinked, rects.js).
  ' html[data-so-editing] [data-so-unlinked] { cursor: default; }' +
  ` html[data-so-editing] [data-so-unlinked]:where(:not([${UNLINKED_SELECTED}])) { outline: 2px dashed #d97706; outline-offset: 2px; }` +
  // An empty slot, where the author can put content: a labelled drop area, never part of the site, on a light
  // ground of its own so its words read on a dark section too.
  ' html[data-so-editing] [data-so-slot-empty] { cursor: default; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; box-sizing: border-box; min-height: 72px; padding: 12px 16px; border: 2px dashed rgba(100, 116, 139, 0.55); border-radius: 8px; background: #f8fafc; color: #475569; font: 13px/1.35 system-ui, -apple-system, sans-serif; text-align: center; }' +
  ' html[data-so-editing] [data-so-slot-empty] strong { font-weight: 600; } html[data-so-editing] [data-so-slot-empty] span { opacity: 0.8; }' +
  // A code component that threw while the page rendered (#1526): a note in its place, naming it and the error, on a
  // light ground of its own so its words read on a dark section too. Preview leaves it out, as visitors would see the
  // page without it.
  ' html[data-so-editing] [data-so-render-error] { display: block; box-sizing: border-box; margin: 8px; padding: 12px 16px; border: 2px dashed #dc2626; border-radius: 8px; background: #fef2f2; color: #7f1d1d; font: 13px/1.4 system-ui, -apple-system, sans-serif; text-align: start; overflow-wrap: anywhere; }' +
  ' html[data-so-editing] [data-so-render-error] strong { font-weight: 600; }' +
  // An empty media section (#6771, generator/media-cue.ts): a Video, Map or Embed with nothing to show yet, or a Gallery
  // or Carousel with no images. Where the content will show and in its shape, on a light ground of its own so it reads on
  // a dark section too: the kind drawn as Insert draws it, its name, how it is filled, and the button that opens that
  // field. Sized to the box (container units), so it reads at the canvas's fit zoom and at a phone's width alike. A
  // failed attempt turns its icon and edge to the warning colour.
  ' html[data-so-editing] [data-so-media-cue] { container-type: inline-size; grid-area: 1 / 1; align-self: stretch; cursor: default; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; box-sizing: border-box; width: 100%; min-height: 220px; margin: 0; padding: 28px 24px; border: 2px dashed #94a3b8; border-radius: 12px; background: #f8fafc; color: #334155; text-align: center; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 16px; line-height: 1.45; letter-spacing: normal; text-transform: none; }' +
  ' html[data-so-editing] [data-so-media-cue] > * { max-width: 36em; }' +
  ' html[data-so-editing] [data-so-media-icon] { box-sizing: border-box; width: clamp(56px, 9cqi, 104px); height: auto; aspect-ratio: 1; margin: 0 0 clamp(10px, 1.5cqi, 20px); padding: clamp(12px, 2cqi, 23px); border-radius: 50%; background: #dbe7fb; color: #1d4ed8; }' +
  ' html[data-so-editing] [data-so-media-label] { display: block; color: #0f172a; font-size: clamp(20px, 2.7cqi, 34px); font-weight: 650; line-height: 1.2; }' +
  ' html[data-so-editing] [data-so-media-text] { display: block; margin-top: 0.4em; max-width: 30em; color: #334155; font-size: clamp(16px, 2cqi, 24px); text-wrap: balance; }' +
  ' html[data-so-editing] [data-so-media-action] { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; min-height: clamp(44px, 5.4cqi, 66px); margin-top: clamp(14px, 2cqi, 26px); padding: 0 clamp(18px, 2.6cqi, 32px); border-radius: 8px; background: #2563eb; color: #ffffff; cursor: default; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: clamp(16px, 2cqi, 24px); font-weight: 600; line-height: 1.2; }' +
  ' html[data-so-editing] [data-so-media-action]:hover { background: #1d4ed8; }' +
  ' html[data-so-editing] [data-so-media-action]:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 3px; }' +
  ' html[data-so-editing] [data-so-media-note] { display: block; margin-top: clamp(10px, 1.5cqi, 18px); color: #475569; font-size: clamp(14px, 1.75cqi, 21px); }' +
  ' html[data-so-editing] [data-so-media-cue][data-so-media-problem] { border-color: #d97706; }' +
  ' html[data-so-editing] [data-so-media-cue][data-so-media-problem] [data-so-media-icon] { background: #fdecc8; color: #92400e; }' +
  // An empty container (a Grid, Row or Stack with nothing in it yet): a dashed frame naming its kind, tall enough to
  // see and pick, with a grid's columns ruled in its gaps where its items will go. The label spans every column, so
  // even columns that fit as many as they can are all there. In the container's own colours, so it shows on a dark
  // section too. Preview leaves the container as visitors get it: with nothing in it, often no height at all.
  ' html[data-so-editing] [data-so-empty-layout] { cursor: default; outline: 1px dashed color-mix(in srgb, currentColor 55%, transparent); outline-offset: -1px; column-rule: 1px dashed color-mix(in srgb, currentColor 50%, transparent); column-rule-break: none; }' +
  ' html[data-so-editing] [data-so-empty-layout]::before { content: attr(data-so-empty-layout) / ""; display: block; grid-column: 1 / -1; flex: 1 1 auto; align-self: stretch; box-sizing: border-box; min-block-size: 72px; min-inline-size: 0; padding: 6px 10px; color: color-mix(in srgb, currentColor 80%, transparent); font: 600 12px/1.35 system-ui, -apple-system, sans-serif; letter-spacing: normal; text-align: start; text-transform: none; }' +
  // A move dropped on the canvas, before its save reaches the page (move-preview.js): what it hides takes no room, and an
  // empty container a copy is shown in has no empty frame around it.
  ` [${MOVE_HIDDEN}]:not(#so-editor) { display: none !important; }` +
  ` html[data-so-editing] [data-so-empty-layout][${MOVE_INTO}]:not(#so-editor) { outline: none; column-rule: none; }` +
  ` html[data-so-editing] [data-so-empty-layout][${MOVE_INTO}]:not(#so-editor)::before { content: none; display: none; }` +
  // An element inserted or duplicated, before its save reaches the page (stand-ins.js): the empty slot's placeholder its
  // stand-in shows in place of takes no room, and an empty container it shows in has no empty frame around it. A
  // component with nothing to copy has its place marked by a quiet bar over the page, which moves nothing.
  ` [${STAND_IN_HIDDEN}]:not(#so-editor) { display: none !important; }` +
  // An element deleted, before its save reaches the page, that stands at the top level of a list's row (delete-preview.js):
  // hidden in its place, the row's ends kept where Svelte has them.
  ` [${DELETE_HIDDEN}]:not(#so-editor) { display: none !important; }` +
  ` html[data-so-editing] [data-so-empty-layout][${STAND_IN_INTO}]:not(#so-editor) { outline: none; column-rule: none; }` +
  ` html[data-so-editing] [data-so-empty-layout][${STAND_IN_INTO}]:not(#so-editor)::before { content: none; display: none; }` +
  ` [${STAND_IN_BAR}]:not(#so-editor) { position: absolute; z-index: 2147483000; height: 4px; margin: 0; padding: 0; border: 0; border-radius: 2px; background: rgba(100, 116, 139, 0.35); pointer-events: none; }` +
  ' @keyframes so-stand-in-pulse { from { opacity: 0.45; } }' +
  ` @media screen and (prefers-reduced-motion: no-preference) { [${STAND_IN_BAR}]:not(#so-editor) { animation: so-stand-in-pulse 0.9s ease-in-out infinite alternate; } }` +
  // Edit shows every section as designed: an entrance the site's observer armed (it arms nothing in Edit) never hides one.
  ' html[data-so-editing] [data-appear-state]:not(#so-editor), html[data-so-editing] [data-appear-state] [data-appear-word]:not(#so-editor), html[data-so-editing] [data-appear-state] [data-appear-line] > span:not(#so-editor) { animation: none !important; }' +
  ' html[data-so-editing] [data-appear-state] [data-appear-line]:not(#so-editor) { clip-path: none !important; }' +
  // Edit holds parallax at rest (generator/parallax.ts): a framed picture keeps the crop its author set however the canvas
  // is scrolled, and a box paints its own background picture again, with no layer standing in for it. A replayed
  // entrance still plays on the picture.
  ' html[data-so-editing] .so-px-frame > picture > img:not([data-so-replay]):not(#so-editor) { animation: none !important; }' +
  ' html[data-so-editing] .so-px-layer:not(#so-editor) { display: none !important; }' +
  ' html[data-so-editing] .so-px:not(#so-editor) { --so-px-hide: initial !important; }' +
  // An entrance the Inspector replays (startReplay), in Edit and Preview alike: the site's keyframes and timing
  // (generator/appear.ts, at the site's speed and with a lift's direction) under names of the editor's own, only on
  // screens without reduced motion. The fade's backwards fill holds each staggered or waiting item out of sight until its turn.
  ' @keyframes so-replay-fade { from { opacity: 0; } } @keyframes so-replay-lift { from { transform: translateY(1.25rem); } to { transform: translateY(0); } } @keyframes so-replay-drop { from { transform: translateY(-1.25rem); } to { transform: translateY(0); } } @keyframes so-replay-scale { from { transform: scale(0.96); } to { transform: scale(1); } } @keyframes so-replay-settle { from { transform: scale(1.03); } }' +
  ' @media screen and (prefers-reduced-motion: no-preference) {' +
  ' [data-so-replay]:not(#so-editor) { animation: so-replay-fade var(--so-appear-duration, 0.6s) cubic-bezier(0.22, 1, 0.36, 1) backwards !important; }' +
  ' [data-so-replay="lift"]:not(#so-editor) { animation-name: so-replay-fade, so-replay-lift !important; animation-composition: replace, add !important; }' +
  ' [data-so-replay="lift"][data-appear-from="above"]:not(#so-editor) { animation-name: so-replay-fade, so-replay-drop !important; }' +
  ' [data-so-replay="scale-subtle"]:not(#so-editor) { animation-name: so-replay-fade, so-replay-scale !important; animation-composition: replace, add !important; }' +
  ' .so-img-frame > picture > [data-so-replay="settle"]:not(#so-editor) { animation-name: so-replay-fade, so-replay-settle !important; }' +
  [1, 2, 3, 4, 5, 6]
    .map(
      (i) =>
        ` [data-so-replay][data-so-replay-step="${i}"]:not(#so-editor) { animation-delay: calc(var(--so-appear-step, 90ms) * ${i}) !important; }`
    )
    .join('') +
  ' }' +
  // A component's dialog or drawer in Edit: hidden in its place until the author shows it with the button beside it,
  // then framed, so it reads as content visitors see over the page.
  ' html[data-so-editing] [data-so-overlay]:not([data-so-peek]):not([data-so-overlay-open]):not(#so-editor) { display: none !important; }' +
  ' html[data-so-editing] [data-so-overlay]:is([data-so-peek], [data-so-overlay-open]) { outline: 2px dashed rgba(100, 116, 139, 0.6); outline-offset: 3px; }' +
  ' html[data-so-editing] .so-overlay-peek { display: flex; align-items: center; gap: 8px; box-sizing: border-box; width: 100%; margin: 4px 0; padding: 6px 10px; border: 1px dashed rgba(100, 116, 139, 0.7); border-radius: 6px; background: #f8fafc; color: #334155; font: 600 12px/1.35 system-ui, -apple-system, sans-serif; letter-spacing: normal; text-align: start; text-transform: none; cursor: default; }' +
  ' html[data-so-editing] .so-overlay-peek::after { content: "Show to edit"; margin-inline-start: auto; font-weight: 500; opacity: 0.75; }' +
  ' html[data-so-editing] .so-overlay-peek[aria-expanded="true"]::after { content: "Hide"; }' +
  // A closed disclosure the selection is inside, in Edit (hidden-reveal.js): its content shows without it opening.
  ' html[data-so-editing] details[data-so-shown]::details-content { content-visibility: visible !important; }';
// The same in the editor's frames for a page whose body scrolls on its own, and for one whose own code replaces the
// style the page's root was given: neither scrollbar takes room from the page.
if (editorFrame) style.textContent += ' html:not(#so-editor), body:not(#so-editor) { scrollbar-width: none !important; }';
document.head.appendChild(style);
document.head.appendChild(layersPassStyle());
document.documentElement.toggleAttribute('data-so-editing', true);
const previewAtStart = previewState();
// An isolated component preview opened on its own, with no editor frame around it: the editor photographs it for
// the thumbnails in Insert (src/main/thumb-capture.ts). It shows as visitors see it, and offers one call that waits
// for its fonts and images, then measures it.
if (parentWin === window && previewAtStart) {
  bridge.mode = 'preview';
  document.documentElement.toggleAttribute('data-so-editing', false);
  window.__siteoriginThumb = async () => {
    await settled(Date.now() + 4000);
    // Whether everything in view had arrived: a picture taken with a font or image still on its way is not kept.
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    // An SVG from Assets shown as an icon is a mask (#2112), whose file is no image of the page's: each in view is
    // fetched (the mask then draws from the cache) and waited for, a frame drawn with it after.
    const masks = new Set();
    for (const el of document.querySelectorAll('.so-icon__mask')) {
      if (!inView(el)) continue;
      const cs = getComputedStyle(el);
      const url = /url\(["']?(.*?)["']?\)/.exec(cs.maskImage || cs.webkitMaskImage || '')?.[1];
      if (url) masks.add(url);
    }
    const masked = masks.size
      ? await Promise.race([
          Promise.all(
            [...masks].map(
              (src) => new Promise((done) => Object.assign(new Image(), { onload: () => done(true), onerror: () => done(false), src }))
            )
          ).then((all) => all.every(Boolean)),
          new Promise((done) => setTimeout(() => done(false), 2000))
        ])
      : true;
    // A frame drawn with them, but never waited for past a moment: a hidden window may draw none.
    if (masks.size)
      await Promise.race([
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        new Promise((done) => setTimeout(done, 250))
      ]);
    const loaded =
      masked && [...document.images].every((i) => i.complete || !inView(i)) && (!document.fonts || document.fonts.status === 'loaded');
    return { ...previewState(), ink: inkBounds(), loaded };
  };
}

if (!reloadMissingPage()) {
  // After a full reload, the old document's revision acknowledgement cannot speak for the new one.
  if (editorFrame && !measuring && import.meta.hot) import.meta.hot.send('siteorigin:loaded', sessionId);
  // With the port the editor asks on whether the page is still there (bridge/liveness).
  const liveness = livenessPort();
  const buildError = overlayAtReady();
  send(
    'ready',
    {
      path: shownPath(),
      ...shownAddress(),
      title: document.title,
      // How the document came: Back or Forward ('back_forward') puts its own scroll back, so the editor leaves it be (#4511).
      navType: performance.getEntriesByType('navigation')[0]?.type ?? null,
      // The HTTP status it came with: a page that answered an error (a Not Found in the site's own words) is no place
      // the author had.
      status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? null,
      // Whether a code placement shows its note (#1526): the page is there, though it answered an error for it.
      ...(bridge.renderBroken ? { broken: true } : {}),
      ...(previewAtStart ? { preview: previewAtStart } : {}),
      // Vite's overlay already over the page (#4509): the page arrived, but broken by a build error.
      ...(buildError ? { buildError } : {})
    },
    liveness ? [liveness] : []
  );
  // Whether the canvas shows reduced motion, for the Inspector's Replay (said again whenever it changes).
  send('motion', { reduce: reducedMotion.matches });
  // A code placement that threw while the page was rendered on the server is the page's problem from the start.
  reportRenderErrors();
}
reportHistory();
reportTextFocus();
reportForms();
