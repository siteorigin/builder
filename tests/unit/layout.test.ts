import { describe, expect, it } from 'vitest';
import {
  CANVAS_MIN,
  DEFAULT_VIEWPORT,
  FRAME_KEY_STEP,
  INSERT_NARROW_MAX,
  INSERT_WIDE_MIN,
  PANEL_DEFAULTS,
  PANEL_LIMITS,
  RAILS_WIDTH,
  VIEWPORT_LIMITS,
  ZOOM_LEVELS,
  canvasClientSize,
  clampViewport,
  compactSidePanels,
  dockWaitsAtOpening,
  fitPanels,
  frameKeyResize,
  narrowLayout,
  wideLayout,
  panelMax,
  resizePanel,
  restorePanelWidth,
  restoreViewport,
  restoreZoom,
  toolbarTier,
  MAC_TOOLBAR_CHROME
} from '../../src/renderer/src/lib/layout';
import { DEFAULT_WINDOW } from '../../src/shared/window-chrome';

const canvas = (win: number, w: { left: number; right: number }) => win - RAILS_WIDTH - w.left - w.right;

describe('the room Fit can use', () => {
  it('keeps the preview inside the canvas when Windows at 125% rounds both dimensions up', () => {
    const bounds = { width: 439.6, height: 585.8 };
    const box = { offsetWidth: 440, offsetHeight: 586, clientWidth: 440, clientHeight: 586 };
    expect(canvasClientSize(bounds, box)).toEqual({ w: 439, h: 585 });
    // The same layout with both scrollbars still showing after zooming out.
    expect(canvasClientSize(bounds, { ...box, clientWidth: 429, clientHeight: 575 })).toEqual({ w: 428, h: 574 });
  });

  it('uses every whole pixel and takes only the scrollbar that is there', () => {
    const bounds = { width: 440, height: 586 };
    const box = { offsetWidth: 440, offsetHeight: 586, clientWidth: 440, clientHeight: 586 };
    expect(canvasClientSize(bounds, box)).toEqual({ w: 440, h: 586 });
    expect(canvasClientSize(bounds, { ...box, clientWidth: 429 })).toEqual({ w: 429, h: 586 });
    expect(canvasClientSize(bounds, { ...box, clientHeight: 575 })).toEqual({ w: 440, h: 575 });
  });
});

describe('editor width budget', () => {
  it('keeps both panels at the 1100px minimum window, the defaults giving way for a comfortable canvas, the sidebar first', () => {
    const w = fitPanels(1100, { left: 260, right: 320 });
    // 1100 - 96 - 640 = 364 for a comfortable canvas: both defaults go to their minimums (200 and 300), and the canvas
    // gets 504, above CANVAS_MIN.
    expect(w).toEqual({ left: 200, right: 300 });
    expect(canvas(1100, w)).toBe(504);
    // At 1180 the canvas gets 584 (it got 504 at the old defaults); at 1440 there is room for both defaults.
    expect(fitPanels(1180, { left: 260, right: 320 })).toEqual({ left: 200, right: 300 });
    expect(fitPanels(1280, { left: 260, right: 320 })).toEqual({ left: 224, right: 320 });
    expect(fitPanels(1440, { left: 260, right: 320 })).toEqual({ left: 260, right: 320 });
  });

  it('keeps a width set by hand down to CANVAS_MIN, never the comfortable canvas', () => {
    // A hand-set sidebar at 300 in a 1180 window: the canvas goes below 640 but stays above 440.
    expect(fitPanels(1180, { left: 300, right: 320 })).toEqual({ left: 300, right: 300 });
    // A drag never lands on the default itself, which gives way for comfort: it would snap the panel narrow mid-drag.
    expect(resizePanel('left', PANEL_DEFAULTS.left, 1180, { left: 200, right: 320 })).toBe(PANEL_DEFAULTS.left + 1);
  });

  it('keeps the canvas minimum when both panels were left at their maxima', () => {
    // The reported case: both splitters at their maxima in an 1100px window left the preview 76px wide.
    // The left panel gives way first, then the right dock.
    expect(fitPanels(1100, { left: 420, right: 560 })).toEqual({
      left: 200,
      right: 364
    });
    expect(fitPanels(1440, { left: 420, right: 560 })).toEqual({
      left: 344,
      right: 560
    });
    expect(fitPanels(1516, { left: 420, right: 560 })).toEqual({
      left: 420,
      right: 560
    });
  });

  it('gives the preferred widths back in a wider window', () => {
    const prefs = { left: 400, right: 500 };
    expect(fitPanels(1100, prefs)).toEqual({ left: 200, right: 364 });
    expect(prefs).toEqual({ left: 400, right: 500 });
    expect(fitPanels(1600, prefs)).toEqual(prefs);
  });

  it('lets one open panel use the room a closed one leaves', () => {
    expect(fitPanels(1100, { left: 420, right: null })).toEqual({
      left: 420,
      right: 0
    });
    expect(fitPanels(1100, { left: null, right: 560 })).toEqual({
      left: 0,
      right: 560
    });
    expect(fitPanels(900, { left: null, right: 560 })).toEqual({
      left: 0,
      right: 900 - RAILS_WIDTH - CANVAS_MIN
    });
    expect(fitPanels(1100, { left: null, right: null })).toEqual({
      left: 0,
      right: 0
    });
    // A lone sidebar still leaves the canvas its minimum.
    expect(fitPanels(800, { left: 420, right: null })).toEqual({
      left: 800 - RAILS_WIDTH - CANVAS_MIN,
      right: 0
    });
  });

  it('keeps panels at their minimums when even those leave less than the canvas minimum', () => {
    // 96 + 200 + 300 + 440 = 1036 is the narrowest window where all three floors hold, beside both rails.
    expect(fitPanels(1036, { left: 300, right: 400 })).toEqual({
      left: 200,
      right: 300
    });
    expect(fitPanels(800, { left: 300, right: 400 })).toEqual({
      left: 200,
      right: 300
    });
  });

  it('uses one side panel before the two minimum widths leave too little canvas for editing', () => {
    expect(compactSidePanels(1100)).toBe(false);
    expect(compactSidePanels(1036)).toBe(false);
    expect(compactSidePanels(1035)).toBe(true);
    expect(compactSidePanels(860)).toBe(true);
    expect(compactSidePanels(550)).toBe(true);
  });

  it('clamps preferences outside the panel limits', () => {
    expect(fitPanels(2000, { left: 9999, right: 10 })).toEqual({
      left: 420,
      right: 300
    });
    expect(fitPanels(2000, { left: 10, right: 9999 })).toEqual({
      left: 200,
      right: 560
    });
  });

  it('never squeezes the canvas below its minimum at a supported size, whatever the preferences', () => {
    for (let win = 1036; win <= 1700; win += 7)
      for (let l = 200; l <= 420; l += 13)
        for (let r = 300; r <= 560; r += 17) {
          const w = fitPanels(win, { left: l, right: r });
          expect(Number.isInteger(w.left) && Number.isInteger(w.right)).toBe(true);
          expect(w.left).toBeGreaterThanOrEqual(200);
          expect(w.right).toBeGreaterThanOrEqual(300);
          expect(w.left).toBeLessThanOrEqual(l);
          expect(w.right).toBeLessThanOrEqual(r);
          expect(canvas(win, w)).toBeGreaterThanOrEqual(CANVAS_MIN);
          // A panel only gives way when the canvas is at its minimum.
          if (w.left < l || w.right < r) expect(canvas(win, w)).toBe(CANVAS_MIN);
        }
  });
});

describe('restoring saved widths', () => {
  it('uses the saved width within the panel limits', () => {
    expect(restorePanelWidth('left', 333)).toBe(333);
    expect(restorePanelWidth('right', 9000)).toBe(PANEL_LIMITS.right.max);
    expect(restorePanelWidth('left', 12.6)).toBe(PANEL_LIMITS.left.min);
    expect(restorePanelWidth('left', 300.6)).toBe(301);
  });

  it('falls back to the default for a project saved before widths were kept, or a broken value', () => {
    expect(restorePanelWidth('left', undefined)).toBe(PANEL_DEFAULTS.left);
    expect(restorePanelWidth('right', '400')).toBe(PANEL_DEFAULTS.right);
    expect(restorePanelWidth('right', Number.NaN)).toBe(PANEL_DEFAULTS.right);
    expect(restorePanelWidth('left', Number.POSITIVE_INFINITY)).toBe(PANEL_DEFAULTS.left);
    expect(restorePanelWidth('right', Number.NEGATIVE_INFINITY)).toBe(PANEL_DEFAULTS.right);
  });

  it('a saved wide layout opened in a small window still leaves the canvas its minimum', () => {
    const prefs = {
      left: restorePanelWidth('left', 420),
      right: restorePanelWidth('right', 560)
    };
    expect(canvas(1100, fitPanels(1100, prefs))).toBe(CANVAS_MIN);
  });
});

describe('splitter limits', () => {
  const defaults = { left: 260, right: 340 };

  it('stops a drag where the canvas would drop below its minimum', () => {
    expect(panelMax('left', 1100, defaults)).toBe(1100 - RAILS_WIDTH - CANVAS_MIN - 340);
    expect(resizePanel('left', 999, 1100, defaults)).toBe(224);
    expect(resizePanel('left', 220, 1100, defaults)).toBe(220);
    // The dock may take the sidebar down to its minimum, as a smaller window would.
    expect(resizePanel('right', 999, 1100, defaults)).toBe(1100 - RAILS_WIDTH - CANVAS_MIN - PANEL_LIMITS.left.min);
    expect(fitPanels(1100, { left: 260, right: 364 })).toEqual({
      left: 200,
      right: 364
    });
  });

  it('lets the dock retrace a step after the sidebar took the room back', () => {
    // At 1100 with both preferences at their maxima, the panels show 200 and 364, each at its limit.
    const prefs = { left: 420, right: 560 };
    expect(fitPanels(1100, prefs)).toEqual({ left: 200, right: 364 });
    expect(panelMax('right', 1100, prefs)).toBe(364);
    expect(panelMax('left', 1100, prefs)).toBe(200);
    // Narrowing the dock gives the sidebar the room at once...
    const narrower = resizePanel('right', 364 - 16, 1100, prefs);
    expect(narrower).toBe(348);
    expect(fitPanels(1100, { left: 420, right: narrower })).toEqual({
      left: 216,
      right: 348
    });
    // ...and the reverse step is still allowed: the dock takes it back from the sidebar.
    expect(panelMax('right', 1100, { left: 420, right: narrower })).toBe(364);
    expect(resizePanel('right', 348 + 16, 1100, { left: 420, right: narrower })).toBe(364);
  });

  it('keeps the panel limits in a wide window', () => {
    expect(resizePanel('left', 999, 2400, { left: 300, right: 560 })).toBe(420);
    expect(resizePanel('right', 10, 2400, { left: 420, right: 400 })).toBe(300);
    expect(resizePanel('right', 450, 2400, { left: 420, right: 400 })).toBe(450);
  });

  it('never goes below the panel minimum, even with no room left', () => {
    expect(panelMax('left', 900, { left: 300, right: 560 })).toBe(200);
    expect(resizePanel('left', 150, 900, { left: 300, right: 560 })).toBe(200);
    expect(resizePanel('left', 250, 900, { left: 300, right: 560 })).toBe(200);
    expect(panelMax('right', 900, { left: 300, right: 400 })).toBe(300);
    expect(resizePanel('right', 250, 900, { left: 300, right: 400 })).toBe(300);
    expect(panelMax('right', 900, { left: null, right: 400 })).toBe(900 - RAILS_WIDTH - CANVAS_MIN);
  });

  it('uses the whole budget when the other panel is closed', () => {
    expect(resizePanel('right', 999, 1100, { left: null, right: 340 })).toBe(560);
    expect(resizePanel('right', 999, 1000, { left: null, right: 340 })).toBe(1000 - RAILS_WIDTH - CANVAS_MIN);
    expect(resizePanel('left', 999, 800, { left: 260, right: null })).toBe(800 - RAILS_WIDTH - CANVAS_MIN);
  });
});

describe('toolbar tiers', () => {
  const mac = MAC_TOOLBAR_CHROME;
  it('compacts the toolbar at the 1100px minimum on macOS, and shows it all from 1160px, the names shortening first', () => {
    expect(toolbarTier(1100, mac)).toBe('compact');
    expect(toolbarTier(1159, mac)).toBe('compact');
    expect(toolbarTier(1160, mac)).toBe('full');
    expect(toolbarTier(1440, mac)).toBe('full');
  });

  it('shows a live session’s wider toolbar in full only once it fits (#1342)', () => {
    // A host's live Share pill, with its time, people and waiting counts.
    // With no panel buttons in the bar (#2966), a 1440px window has it in full.
    expect(toolbarTier(1439, mac, 'hosting')).toBe('compact');
    expect(toolbarTier(1440, mac, 'hosting')).toBe('full');
    // A guest's session pill and Leave session: a 1440px window gives Leave session its icon, not its words.
    expect(toolbarTier(1440, mac, 'guest')).toBe('compact');
    expect(toolbarTier(1479, mac, 'guest')).toBe('compact');
    expect(toolbarTier(1480, mac, 'guest')).toBe('full');
    // The compact toolbar has room for a guest's at the minimum window, so the More menu comes no sooner.
    expect(toolbarTier(1100, mac, 'guest')).toBe('compact');
    expect(toolbarTier(1080, mac, 'guest')).toBe('compact');
    expect(toolbarTier(1079, mac, 'guest')).toBe('overflow');
    // A host's, beside a three-option Mode group (#1583), moves Zoom and Settings into More a little sooner.
    expect(toolbarTier(1120, mac, 'hosting')).toBe('compact');
    expect(toolbarTier(1119, mac, 'hosting')).toBe('overflow');
    expect(toolbarTier(1100, mac, 'hosting')).toBe('overflow');
  });

  it('moves controls into the More menu only below the compact toolbar’s room', () => {
    expect(toolbarTier(1080, mac)).toBe('compact');
    expect(toolbarTier(1079, mac)).toBe('overflow');
    // A zoomed-in interface at the minimum window: 1100px at 110% is 1000 CSS pixels.
    expect(toolbarTier(1000, mac)).toBe('overflow');
  });

  it('takes the menu button’s room on Linux, and the caption buttons’ too on Windows (#1355)', () => {
    const linux = { start: 36, end: 0, fullStart: 36 };
    expect(toolbarTier(1166, linux)).toBe('full');
    expect(toolbarTier(1165, linux)).toBe('compact');
    expect(toolbarTier(1446, linux, 'hosting')).toBe('full');
    expect(toolbarTier(1445, linux, 'hosting')).toBe('compact');
    expect(toolbarTier(1086, linux, 'hosting')).toBe('compact');
    expect(toolbarTier(1085, linux, 'hosting')).toBe('overflow');
    expect(toolbarTier(1486, linux, 'guest')).toBe('full');
    expect(toolbarTier(1485, linux, 'guest')).toBe('compact');
    expect(toolbarTier(1100, linux)).toBe('compact');
    expect(toolbarTier(1046, linux)).toBe('compact');
    expect(toolbarTier(1045, linux)).toBe('overflow');
    // Windows's three 46px caption buttons: the minimum window has room only for the overflow toolbar.
    const windows = { start: 36, end: 138, fullStart: 36 };
    expect(toolbarTier(1304, windows)).toBe('full');
    expect(toolbarTier(1303, windows)).toBe('compact');
    expect(toolbarTier(1624, windows, 'guest')).toBe('full');
    expect(toolbarTier(1623, windows, 'guest')).toBe('compact');
    expect(toolbarTier(1184, windows)).toBe('compact');
    expect(toolbarTier(1183, windows)).toBe('overflow');
    expect(toolbarTier(1224, windows, 'hosting')).toBe('compact');
    expect(toolbarTier(1223, windows, 'hosting')).toBe('overflow');
    expect(toolbarTier(1100, windows)).toBe('overflow');
    // Full screen hides the caption buttons, and their room comes back.
    expect(toolbarTier(1166, { ...windows, end: 0 })).toBe('full');
    // Zoomed in to 125%, the caption buttons take 111 CSS pixels: what the window reports is what the tier takes.
    expect(toolbarTier(1277, { ...windows, end: 111 })).toBe('full');
    expect(toolbarTier(1276, { ...windows, end: 111 })).toBe('compact');
  });
});

describe('preview width and zoom', () => {
  it('gives the frame handles the width field’s range, so a drag moves on from any width the field allows', () => {
    expect(VIEWPORT_LIMITS).toEqual({ min: 240, max: 2560 });
    // The reported jumps: a few pixels of drag from 2400 or 280 snapped the frame to 1920 or 320.
    expect(clampViewport(2400 + 3)).toBe(2403);
    expect(clampViewport(280 - 3)).toBe(277);
    expect(clampViewport(2600)).toBe(2560);
    expect(clampViewport(100)).toBe(240);
    expect(clampViewport(1280.4)).toBe(1280);
    expect(clampViewport(1280.6)).toBe(1281);
    expect(clampViewport(1280.5)).toBe(1281);
  });

  it('resizes the frame from the keyboard, each handle in the direction it is dragged', () => {
    // Each press changes the width by the splitters' 16px step.
    expect(FRAME_KEY_STEP).toBe(16);
    expect(frameKeyResize('right', 'ArrowRight', 1280)).toBe(1296);
    expect(frameKeyResize('right', 'ArrowLeft', 1280)).toBe(1264);
    expect(frameKeyResize('left', 'ArrowLeft', 1280)).toBe(1296);
    expect(frameKeyResize('left', 'ArrowRight', 1280)).toBe(1264);
    // Up to each limit, then no further.
    expect(frameKeyResize('right', 'ArrowRight', 2550)).toBe(2560);
    expect(frameKeyResize('right', 'ArrowRight', 2560)).toBeNull();
    expect(frameKeyResize('right', 'ArrowLeft', 245)).toBe(240);
    expect(frameKeyResize('left', 'ArrowLeft', 2550)).toBe(2560);
    expect(frameKeyResize('left', 'ArrowRight', 245)).toBe(240);
    expect(frameKeyResize('left', 'ArrowRight', 240)).toBeNull();
    expect(frameKeyResize('right', 'ArrowUp', 1280)).toBeNull();
  });

  it('restores a saved width and zoom only when the editor could have chosen them', () => {
    expect(restoreViewport(2400)).toBe(2400);
    expect(restoreViewport(240)).toBe(240);
    expect(restoreViewport(2560)).toBe(2560);
    for (const bad of [undefined, null, '834', 239, 2561, 834.5, Number.NaN]) expect(restoreViewport(bad)).toBe(DEFAULT_VIEWPORT);
    expect(DEFAULT_VIEWPORT).toBe(1280);
    expect(restoreZoom('fit')).toBe('fit');
    expect(ZOOM_LEVELS).toEqual([0.5, 0.75, 1, 1.25]);
    for (const z of [0.5, 0.75, 1, 1.25]) expect(restoreZoom(z)).toBe(z);
    // The canvas divides by the zoom: nothing else is restored, not even a level between the menu's.
    for (const bad of [undefined, 0, -1, 0.6, 1.5, 3, '0.5', Number.NaN]) expect(restoreZoom(bad)).toBe('fit');
  });
});

describe('Insert panel layout', () => {
  it('is narrow at its own width or under, scrollbar included', () => {
    expect(narrowLayout(INSERT_NARROW_MAX, false)).toBe(true);
    expect(narrowLayout(INSERT_NARROW_MAX + 1, true)).toBe(false);
    // The sidebar at its usual width, as Windows draws it at 125%: not narrow.
    expect(narrowLayout(PANEL_DEFAULTS.left - 1, false)).toBe(false);
  });

  it('keeps its layout while hidden, so opening it never shows the narrow one first', () => {
    // Mounted behind another sidebar tab, the panel has no width: that is not a narrow panel.
    expect(narrowLayout(0, false)).toBe(false);
    expect(narrowLayout(0, true)).toBe(true);
  });

  it('puts three column layouts to a row only once a card keeps a usable picture, never at its usual width (#6831)', () => {
    expect(wideLayout(INSERT_WIDE_MIN, false)).toBe(true);
    expect(wideLayout(INSERT_WIDE_MIN - 1, true)).toBe(false);
    expect(wideLayout(PANEL_DEFAULTS.left, false)).toBe(false);
    expect(INSERT_WIDE_MIN).toBeGreaterThan(INSERT_NARROW_MAX);
    // Hidden, it keeps the layout it had.
    expect(wideLayout(0, true)).toBe(true);
    expect(wideLayout(0, false)).toBe(false);
  });
});

describe("the right side's one width (#3021)", () => {
  it('has one default for the AI, the Inspector and Site styles, so 1440px with the sidebar gives the canvas more than the old 340px default (#2964)', () => {
    expect(PANEL_DEFAULTS).toEqual({ left: 260, right: 320 });
    expect(Object.keys(PANEL_LIMITS)).toEqual(['left', 'right']);
    expect(PANEL_DEFAULTS.right).toBeGreaterThanOrEqual(PANEL_LIMITS.right.min);
    const w = fitPanels(1440, { left: PANEL_DEFAULTS.left, right: PANEL_DEFAULTS.right });
    expect(w).toEqual({ left: 260, right: 320 });
    // 1440 - 96 - 260 - 340 = 744 beside the old default; 764 now.
    expect(canvas(1440, w)).toBe(764);
    expect(canvas(1440, w)).toBeGreaterThan(1440 - RAILS_WIDTH - 260 - 340);
  });

  it('gives way the same in a small window whichever section shows, the sidebar first, and gets the room back', () => {
    // 1100 - 96 - 640 = 364 for a comfortable canvas: the sidebar, still at its default, gives way to its 200 minimum
    // first; the right side's 360 was set by hand, so it stays while the canvas keeps its 440 floor.
    expect(fitPanels(1100, { left: 260, right: 360 })).toEqual({ left: 200, right: 360 });
    // Wide preferences: the sidebar goes to its minimum, then the right side.
    expect(fitPanels(1100, { left: 420, right: 560 })).toEqual({ left: 200, right: 364 });
    // The compact layout: the right side alone takes what the canvas leaves.
    expect(fitPanels(900, { left: null, right: 560 })).toEqual({ left: 0, right: 900 - RAILS_WIDTH - CANVAS_MIN });
    // A wider window gives the preference back.
    expect(fitPanels(1728, { left: 420, right: 560 })).toEqual({ left: 420, right: 560 });
  });

  it('resizes and restores the one width within its limits and room', () => {
    const prefs = { left: 260, right: 320 };
    // The right side may squeeze the sidebar to its minimum.
    expect(panelMax('right', 1100, prefs)).toBe(1100 - RAILS_WIDTH - CANVAS_MIN - 200);
    expect(resizePanel('right', 999, 1100, prefs)).toBe(364);
    expect(resizePanel('right', 10, 1100, prefs)).toBe(PANEL_LIMITS.right.min);
    expect(panelMax('right', 1728, prefs)).toBe(PANEL_LIMITS.right.max);
    expect(restorePanelWidth('right', 400)).toBe(400);
    expect(restorePanelWidth('right', 9999)).toBe(PANEL_LIMITS.right.max);
    expect(restorePanelWidth('right', undefined)).toBe(PANEL_DEFAULTS.right);
  });
});

describe("the right panel at a project's opening (#3765)", () => {
  // A project with no saved layout: the default panels and the desktop preview at Fit.
  const DEFAULTS = { leftWidth: PANEL_DEFAULTS.left, rightWidth: PANEL_DEFAULTS.right, viewport: DEFAULT_VIEWPORT, zoom: 'fit' as const };
  // The desktop preview's scale at Fit beside both panels at their default widths, as Canvas draws it.
  const fit = (win: number) => {
    const w = fitPanels(win, PANEL_DEFAULTS);
    return (canvas(win, w) - 56) / DEFAULT_VIEWPORT;
  };

  it("waits for a pick in a laptop's window, narrower than the one the app opens at", () => {
    // 1280px: the issue's 584px page at 46%; 1440px: 55%.
    expect(Math.round(fit(1280) * 100)).toBe(46);
    expect(Math.round(fit(1440) * 100)).toBe(55);
    for (const w of [1100, 1280, 1366, 1440, 1463]) expect(dockWaitsAtOpening(w, DEFAULTS), `${w}px`).toBe(true);
    // Saved panel widths of the author's own wait too.
    expect(dockWaitsAtOpening(1280, { ...DEFAULTS, leftWidth: 300, rightWidth: 400 })).toBe(true);
  });

  it('opens with both panels in the window the app opens at, and any wider', () => {
    expect(DEFAULT_WINDOW.width).toBe(1480);
    expect(Math.round(fit(1480) * 100)).toBe(58);
    for (const w of [1480, 1512, 1728, 1920]) expect(dockWaitsAtOpening(w, DEFAULTS), `${w}px`).toBe(false);
    // Framed by the platform (a Linux window manager's borders), the page of that window is a little narrower: still both.
    for (const w of [1464, 1470]) expect(dockWaitsAtOpening(w, DEFAULTS), `${w}px`).toBe(false);
  });

  it("opens with both panels where the right panel's room would not make the page any bigger", () => {
    // A phone's preview is whole beside both panels at 1280px; a tablet's is not.
    expect(dockWaitsAtOpening(1280, { ...DEFAULTS, viewport: 390 })).toBe(false);
    expect(dockWaitsAtOpening(1280, { ...DEFAULTS, viewport: 768 })).toBe(true);
    // Exactly whole: 1280 - 96 - 224 - 320 - 56 = 584.
    expect(dockWaitsAtOpening(1280, { ...DEFAULTS, viewport: 584 })).toBe(false);
    expect(dockWaitsAtOpening(1280, { ...DEFAULTS, viewport: 585 })).toBe(true);
    // A zoom the author chose stays theirs: the room changes nothing of its scale.
    for (const zoom of ZOOM_LEVELS) expect(dockWaitsAtOpening(1280, { ...DEFAULTS, zoom })).toBe(false);
  });

  it('leaves the page at a legible scale without the right panel at 1280px', () => {
    const w = fitPanels(1280, { left: PANEL_DEFAULTS.left, right: null });
    expect(w).toEqual({ left: PANEL_DEFAULTS.left, right: 0 });
    expect(Math.round(((canvas(1280, w) - 56) / DEFAULT_VIEWPORT) * 100)).toBe(68);
  });
});
