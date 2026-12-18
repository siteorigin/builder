// ---------------------------------------------------------------------------
// What the bridge is (its session, the frame it answers, whether it measures for the editor rather than drawing
// the canvas) and the state its modules share. Every variable more than one module reads or sets lives on
// `bridge`; one only its own module uses stays there, and a collection shared by reference (a Map, a Set, an
// array changed in place) stays exported by the module that keeps it.
// ---------------------------------------------------------------------------

export const PROTOCOL = 1;
export const sessionId = window.name || '';
export const parentWin = window.parent;
/**
 * The editor measures this page in a frame of its own (a page check, a component preview), named so from its first
 * load and through any reload (MEASURING_SESSION_PREFIX in the editor): it never speaks for the canvas, so it
 * acknowledges no update the preview server waits on before the next save replaces files.
 */
export const measuring = sessionId.startsWith('so-measure-');
/**
 * An artboard on Design Variations' stage (#5408), one of those measuring frames (BOARD_SESSION_PREFIX in the editor):
 * a pinch or Ctrl/Cmd+wheel over its page zooms the stage (board-zoom.js).
 */
export const onBoard = sessionId.startsWith('so-measure-board-');
/**
 * Whether this page asks the editor before it reloads (reload-hold.js): the canvas's frame and the writer's page view
 * (LIVE_SESSION_PREFIX in the editor), which the editor takes to the page's new address when its address changes.
 * Nobody answers in any other frame.
 */
export const asksToReload = parentWin !== window && sessionId.startsWith('so-') && (!measuring || sessionId.startsWith('so-measure-live-'));
/** Larger commits than this would be dropped by the editor's message size check, or refused by the editor. */
export const MAX_COMMIT_CHARS = 150000;
export const MAX_TEXT_CHARS = 20000;
/** The most elements and pieces of text an edit's rich text hands back (richCopy): past it, the edit is too large to commit. */
export const RICH_COPY_NODES = 4000;
/**
 * This document's own name, so a later load of the same page is never taken for it, and how many times it has moved
 * to another page in place: together they name the navigation each message comes from. The editor drops what
 * a navigation it has moved past reports about the page.
 */
export const documentId = 'd' + Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('');

/**
 * The state the bridge's modules share, each value under the name it had when the bridge was one file. Values
 * first kept by one module and read or changed by others are grouped under that module's name.
 */
export const bridge = {
  mode: 'edit',
  revision: 0,
  /**
   * A move dropped on the canvas is shown before its save reaches the page (move-preview.js): what it hides where the
   * element was is left out of findAll, so every lookup finds the element where the move shows it.
   */
  moving: false,
  selected: null, // descriptor
  /**
   * The part of the selected code placement the Inspector's Style edits (#4179), or null for the whole placement: every
   * element of it is measured with the selection and reported as `stylePart`, for the editor to mark apart from it.
   */
  selectedPart: null,
  /** Whether a size handle's drag on the selection changes every item of its list (#4896). */
  sizeEvery: false,
  /** Whether the selected part of a code placement takes canvas handles (the sizes and spacing it declares), and so is
   *  measured for them (#4900). */
  handlesPart: false,
  /** The parts of the selected placement a split handle names, measured for its divider (handlePartsReport). */
  handleParts: [],
  /**
   * The splits of the selected placement between two parts repeated for each item of a list, measured in one item's row
   * (handleRowsReport): each its two part IDs (`between`) and the item asked for (`item`, '' for the first that shows both).
   */
  handleRows: [],
  hovered: null,
  // The empty slots of the selected placement the editor draws Add buttons in (#657): measured with each outline.
  trackedSlots: [],
  /**
   * What the others in a live session are on (#768), for the editor to outline in their colors: each an element (`desc`)
   * or a point on the page as shares of its whole width and height (`point`), under the editor's own key. Measured with
   * the selection, and reported with it as `marks`: one box each, for those that show.
   */
  trackedMarks: [],
  /** Whether the editor wants the pointer reported for the others in a live session (#4645, cursor.js). */
  cursorOn: false,
  /**
   * Comment pin mode (#4547), as the editor's `track` last said: a click on the page reports where it landed
   * (`commentPoint`) instead of selecting, and nothing on the page is edited, opened or followed by it.
   */
  comment: false,
  /** The innermost element under the pointer, as last reported to the editor. */
  pointerAt: null,
  /** The element `pointerAt` describes. */
  pointerEl: null,
  editing: null, // { el, desc, editId, original, rich }
  /** Ring every text edited, as the last edit begun asked (Live writing's page, #5916): it has no selection outline. */
  ringEdits: false,
  offeredTexts: null, // Map of `${bind} ${rich}` to the element selectedTexts last offered for it
  linkEditor: null, // { host, input, error, range, check }
  toolbar: null, // { host, root, buttons, range, backward }
  /**
   * How much larger the editor draws this page than it is laid out (its canvas zoom), as the editor last said. The
   * editor's own controls drawn here are scaled by its inverse, so they keep the size of the editor's chrome at any zoom.
   */
  chromeScale: 1,

  // link-editor.js
  /** The site's pages, `{ title, route }` in the editor's order, as the editor last said: the link field suggests them. */
  sitePages: [],

  // navigation.js
  navigationId: `${documentId}.0`,

  // dom.js
  /** A page with no sections, as the editor draws its first step on it: { key, header, height }, or null. `height` is
   *  the room that step needs in the empty <main>, so it sits between the shared header and footer, where the page's
   *  sections will go. Held in a stylesheet of the bridge's own that applies only while editing and only while <main>
   *  holds no element: Preview, and a page with content, are left as visitors get them. */
  emptySpace: null,

  // ghost.js
  /**
   * The editor draws the selection's outline over the frame from the boxes this page reports, so while the page scrolls
   * the outline is a frame behind it: the page moves first, on its own compositor, and the editor hears of it after. While
   * the document scrolls, the page draws the outline itself, in the document, where the compositor moves it with
   * everything else in the same frame. The editor sends what to draw (`outlineGhost`: its selection colour, the room it
   * gives the box, its zoom, and a key naming all that), or nothing while it draws anything but the plain outline (text
   * being typed, a block moved, an insertion arriving). Once a frame has shown the page's outline, each report names the
   * key it was drawn for (`ghost`) and the editor, if that is still what it would draw, stops drawing its own; once the
   * scroll has stopped (or the page went elsewhere), the report no longer does, the editor draws its own again where the
   * page's is and says so (`outlineGhostDone`), and only then is the page's taken away. Only for a scroll the person makes
   * (see handScrollAt). At rest the editor's outline is the only one, exactly as before. Left to the editor: a selection
   * that stays put while the document scrolls (sticky, fixed, or laid out as children that are), a box scrolling inside
   * the page, a page whose root is transformed (the outline would be scaled twice), and a page showing something in the
   * top layer (a modal dialog would cover it).
   */
  ghostSpec: null,
  /** The outline the page draws: its host, the boxes drawn, whether a frame has shown it, whether the page still scrolls;
   *  or, for a scroll it is not drawn in, only that (`refused`), so the scroll is not looked at again until it stops. */
  ghost: null,
  /**
   * When the person last scrolled the page themselves (a wheel or trackpad, a touch, a key that scrolls). The page draws
   * the outline for those scrolls, and for the rest of one it started (its smooth animation, its momentum), never for its
   * own: keeping the selection where it was as the width changes, a scroll the editor asked for, a drag's edge scroll.
   * Those leave the editor's outline and its controls as they were, so a handle can be taken at once after a change of
   * width.
   */
  handScrollAt: -Infinity,
  /** Whether a code placement on the page shows its note that it threw (#1526): where the page is scrolled meanwhile is
   *  not where the author had it (#4511). See noteRenderBroken. */
  renderBroken: false,
  /**
   * Where Design Variations last scrolled this page to follow another artboard (#5175; commands.js syncScroll), until
   * the page is scrolled anywhere else: a report made there is the follow's, never a scroll of its own to lead with.
   */
  followedTo: null,

  // rects.js
  /**
   * The last report posted, with the page and revision it was measured on. One the same again is not posted: the editor
   * already draws it. A request from the editor (`track`) clears it, so what the editor asks for is always answered.
   */
  rectsPosted: '',
  /**
   * Whether the editor times the page's work (its timing marks are on): each report then says how long the page spent
   * measuring for it (`measureMs`), with the measurements since the last report it posted that found nothing new.
   */
  timeRects: false,

  // keep-in-view.js
  /** After a change of width: the point to put back, until `until` (performance.now()). */
  keepHold: null,
  /** The width the page was last told about by a resize event. */
  lastWidth: innerWidth,

  // scroll-to.js
  /**
   * A scroll the editor asked for (`scrollTo`) to an element the page does not show yet: one just inserted, which the
   * site's hot update mounts a moment after the editor has selected it (issue #509), or one just moved, whose new place
   * shows once the page has the change's revision (`after`, issue #902). { desc, show, until, after } until it shows,
   * `until` (performance.now()) passes, or the author, a newer request, another page or Preview takes over. For what an
   * Undo or Redo changed (`showChange`, #4060) it is { descs, change: { selected, rev }, until, after } instead: the
   * first of those elements that shows, whatever is selected, until another selection than `change.selected` or a
   * revision past the step's own (`rev`) ends it.
   */
  pendingScroll: null,
  /**
   * An element the editor asked to show, kept in view while the page settles (issue #902): { desc, show, until, still,
   * lastY, at: where on the page it last showed, or null, clear: the most of the frame's top the site's header has
   * covered meanwhile (clearTop) }. A page that has just opened is still laying out (an image, a font, the site's own code moving the page), and
   * a smooth scroll aimed at where the element was can end with only a sliver of it in view, or be cut short. Until
   * `until`, once the page has stopped scrolling (`still` frames without a move), an element that is not in view is put
   * there. The author scrolling, clicking or typing, a newer request, another selection, another page, Preview or an edit
   * in the page ends it. One shown for an Undo or Redo carries its `change` (pendingScroll), and only another selection
   * than the one it was asked under ends it.
   */
  shownHold: null,

  // reveal.js
  /** { ctx, list, items, nodes, within, text?, restore } from the editor (see lib/reveal.ts), or null. */
  reveal: null,
  /**
   * Scroll to the item once it is found, once per item and again after the page changes width ('resize': at once, not
   * smoothly): an update or typed text never scrolls back to it.
   */
  revealScroll: false,
  /** The page changed size: where the item is is checked again before the next frame is drawn (see placeReveal). */
  revealPlace: false,
  /**
   * Disclosures the author closed on the page while their item was revealed, by where they are on the page (so one an
   * update renders afresh stays closed too). They stay closed for that item until its text is typed again.
   */
  revealDeclined: new Set(),
  /** The page changed: the item is brought up to date once, before the next frame is drawn. */
  revealDirty: false,
  /**
   * A code placement's text being typed in the inspector: { ctx, node, items, bind, value, restore } from the editor
   * (see lib/reveal.ts), or null. A null `value` ends the typing; `restore` says it was cancelled.
   */
  typed: null,

  // hidden-reveal.js
  /** The page changed: what the selection needs shown is checked again before the next frame is drawn. */
  hiddenDirty: false,

  // forms.js
  /** The reply practice sends get: 'success' or 'error'. */
  practiceResult: 'success',
  /** The form last submitted in Preview, when, and the answers the visitor typed into it. */
  lastSubmit: null,
  /**
   * A confirmed live test, only while the one submission it starts is being dispatched: { form, id, target, requestId,
   * submitted, sent, void }. A send the form's code makes later (after waiting for something) is a practice like any other,
   * so no other attempt, earlier or later, can ever use the author's confirmation.
   */
  liveTest: null,
  /** Bumped when the mode or the page changes: a practice reply from before no longer describes what is shown. */
  formEpoch: 0,
  /**
   * Whether the editor's canvas shows this page, as it says with each mode: the frame the author uses. A component shown
   * in Insert or the Inspector, or measured, is only looked at, and nothing its code sends after a submission is real.
   */
  canvasFrame: false,

  // inline-text.js
  /**
   * The last double-click, until the editor answers it with an edit (or not): which one it was, the element under the
   * pointer, and the text position there. The edit it starts begins where the author clicked.
   */
  pendingHit: null,
  /**
   * The last press on text, kept as pendingHit is, apart from it so a double-click's second press never takes the place
   * of the double-click: an edit the editor begins for the press puts a caret where it landed (#4994).
   */
  clickHit: null,

  // colors.js
  /**
   * The canvas where nothing is painted (premultiplied): white, or Chromium's dark canvas (#121212) where the page's own
   * color scheme is dark, as a dark palette's is while it shows (#2001): text on a see-through dark background is read
   * against what visitors see behind it.
   */
  canvasMemo: null,

  // forced-states.js
  /**
   * The state the Inspector is editing, shown on the selected element (`{ state, desc, part }`), or null. The page's own
   * stylesheets are rewritten in place so that an element marked with FORCE_ATTR matches `:hover`, `:focus`,
   * `:focus-visible` or `:active` rules as if it were in that state, keeping each rule's order, layer and media query.
   * Nothing of this reaches the exported site: the bridge and its marks live only in the editor's preview.
   */
  forced: null
};
