// The preview bridge benchmark's probe (scripts/perf/bridge.ts): a classic script the generated page runs before the
// bridge loads, so every lookup the bridge makes, including methods it keeps a reference to as it loads, goes through
// the counters below. It drives each scenario from inside the page, as the editor's messages and the person's pointer
// reach it, and counts what the bridge does in response, only while a sample is open.
(() => {
  const native = {
    docAll: Document.prototype.querySelectorAll,
    elAll: Element.prototype.querySelectorAll,
    docOne: Document.prototype.querySelector,
    elOne: Element.prototype.querySelector,
    computed: window.getComputedStyle,
    frame: window.requestAnimationFrame.bind(window),
    now: performance.now.bind(performance),
    post: window.parent.postMessage.bind(window.parent)
  };
  const zero = () => ({
    querySelectorAll: 0,
    querySelector: 0,
    markedWalks: 0,
    getComputedStyle: 0,
    handlers: 0,
    handlerMs: 0,
    frames: 0,
    frameMs: 0
  });
  let on = false;
  let counts = zero();
  /** Events now in their listeners: the time the first listener began, for the last to close. */
  const open = new Map();

  // A whole-page walk for the editor's marks: a lookup from the document itself (or its root or body) for a selector
  // naming one of the `data-so-*` attributes. One that finds nothing has still walked every element.
  const whole = (at) => at === document || at === document.documentElement || at === document.body;
  const marked = (selector) => typeof selector === 'string' && selector.includes('[data-so-');
  const lookup = (fn, kind) =>
    function (selector) {
      if (on) {
        counts[kind]++;
        if (whole(this) && marked(selector)) counts.markedWalks++;
      }
      return fn.call(this, selector);
    };
  Document.prototype.querySelectorAll = lookup(native.docAll, 'querySelectorAll');
  Element.prototype.querySelectorAll = lookup(native.elAll, 'querySelectorAll');
  Document.prototype.querySelector = lookup(native.docOne, 'querySelector');
  Element.prototype.querySelector = lookup(native.elOne, 'querySelector');
  window.getComputedStyle = function (...args) {
    if (on) counts.getComputedStyle++;
    return native.computed.apply(window, args);
  };
  // The work the trigger leaves for the next frame (scheduleRects and the like): each callback timed on its own.
  window.requestAnimationFrame = (callback) =>
    native.frame((time) => {
      if (!on) return callback(time);
      const start = native.now();
      try {
        return callback(time);
      } finally {
        counts.frames++;
        counts.frameMs += native.now() - start;
      }
    });

  // The time an event spends in the page's listeners: from this listener, added before any of the bridge's (captured
  // at the window, it runs first), to the one `arm` adds once the bridge has added its own (at the window, after them).
  const TRIGGERS = ['mousemove', 'scroll', 'message'];
  for (const type of TRIGGERS)
    window.addEventListener(
      type,
      (e) => {
        if (on) open.set(e, native.now());
      },
      { capture: true }
    );

  const frames = (n) =>
    new Promise((done) => {
      const step = () => (--n <= 0 ? done() : native.frame(step));
      native.frame(step);
    });
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = async (test, ms, what) => {
    const end = native.now() + ms;
    while (!test()) {
      if (native.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(4);
    }
  };
  const byNode = (id) => native.docOne.call(document, `[data-so-node="${id}"]`);
  const descOf = (el) => ({ ctx: el.getAttribute('data-so-ctx') || '', node: el.getAttribute('data-so-node') || '', items: '' });
  const navigationId = () => document.documentElement.getAttribute('data-so-navigation') || '';
  /** A message from the editor, as the bridge's listener receives one: from the frame's parent, for this session. */
  const command = (type, payload) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { protocolVersion: 1, sessionId: window.name, navigationId: navigationId(), revision: 0, type, payload },
        source: window.parent
      })
    );
  const track = (selected, hovered) => command('track', { selected, hovered, slots: [], marks: [], cursor: false, comment: false });

  // The two placements the scenarios alternate between, so each sample is news to the bridge.
  const target = (i) => byNode(i % 2 ? 'perf-b' : 'perf-a');
  const STYLE_ID = 'perf-style';
  const styleSeq = { n: 0 };
  const stylePick = (i) => ({
    id: STYLE_ID,
    seq: ++styleSeq.n,
    desc: descOf(byNode('perf-a')),
    decls: [['padding-inline-start', `${20 + (i % 2) * 8}px`]],
    base: [],
    times: 1,
    important: false,
    cls: 'so-perf-a',
    edge: false,
    rule: null,
    media: '(min-width: 0px)',
    navigationId: navigationId()
  });

  /**
   * Each scenario: `setup` (before its samples, not counted), `run` (the trigger, inside the sample: what it waits for
   * is part of its own work), `check` (after the sample, not counted: the evidence that the bridge did the job, or a
   * failure). `sync` says how the synchronous time is read: from the listeners' time, or the trigger's own span.
   */
  const SCENARIOS = {
    hover: {
      setup: async () => track(null, null),
      // The pointer reaches another placement (on an unmarked element inside it), the bridge says what is under it, and
      // the editor answers with what that hover means.
      run: async (i) => {
        const el = target(i);
        const inner = native.elOne.call(el, 'p') || el;
        const r = inner.getBoundingClientRect();
        inner.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, cancelable: true, composed: true, clientX: r.left + 2, clientY: r.top + 2 })
        );
        track(null, descOf(el));
        return { node: el.getAttribute('data-so-node') };
      },
      expect: (r) => ({ hover: r.node, rectsHovered: r.node })
    },
    select: {
      setup: async () => track(null, null),
      // The editor says another placement is selected: its outline, spacing and layout are measured in the next frame.
      run: async (i) => {
        const el = target(i);
        track(descOf(el), null);
        return { node: el.getAttribute('data-so-node') };
      },
      expect: (r) => ({ rectsSelected: r.node })
    },
    scroll: {
      setup: async () => {
        track(descOf(byNode('perf-a')), null);
        await frames(2);
      },
      // The page scrolls by one step with a placement selected: the scroll event, then the frame that measures again.
      run: async (i) => {
        const y = 300 + (i % 2) * 200;
        window.scrollTo({ top: y, behavior: 'instant' });
        await until(() => counts.handlers >= 1, 1000, 'the scroll event');
        return { scrollY: Math.round(scrollY) };
      },
      after: async () => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        await frames(2);
      },
      expect: (r) => ({ rectsScrollY: r.scrollY })
    },
    mutation: {
      setup: async () => {
        track(descOf(byNode('perf-a')), null);
        await frames(2);
      },
      // An attribute no part of the bridge watches changes on an element none of the editor's marks name, with a
      // placement selected. Its time runs to the microtask checkpoint, where any observer that saw it would run.
      run: async (i) => {
        const el = native.elOne.call(byNode('perf-c'), 'p');
        const start = native.now();
        el.setAttribute('data-perf-value', String(i));
        await Promise.resolve();
        return { value: el.getAttribute('data-perf-value'), syncMs: native.now() - start, expected: String(i) };
      },
      expect: (r) => ({ attribute: r.expected === r.value })
    },
    style: {
      setup: async () => {
        track(descOf(byNode('perf-a')), null);
        command('stylePreview', stylePick(1));
        await frames(2);
        await sleep(120);
      },
      // A style picked in the Inspector replaces the one shown before it, on the selected placement.
      run: async (i) => {
        const pick = stylePick(i);
        command('stylePreview', pick);
        return { padding: pick.decls[0][1] };
      },
      // The page's own timers a new style sheet starts (the forms report, 100 ms) end outside the next sample.
      after: async () => sleep(120),
      teardown: async () => {
        command('stylePreview', { id: STYLE_ID, seq: styleSeq.n, clear: true, navigationId: navigationId() });
        await frames(2);
        await sleep(120);
      },
      check: (r) => native.computed.call(window, byNode('perf-a')).paddingInlineStart === r.padding,
      expect: () => ({})
    }
  };

  let sampleId = 0;
  window.__perfBridge = {
    scenarios: Object.keys(SCENARIOS),
    /** Adds the listener that closes each event's time: after the bridge's own. */
    arm() {
      for (const type of TRIGGERS)
        window.addEventListener(type, (e) => {
          const start = open.get(e);
          if (start === undefined) return;
          open.delete(e);
          counts.handlers++;
          counts.handlerMs += native.now() - start;
        });
    },
    async setup(name) {
      await SCENARIOS[name].setup();
      await frames(2);
    },
    async teardown(name) {
      await SCENARIOS[name].teardown?.();
      await frames(2);
    },
    /**
     * One sample: the trigger and the two frames after it. Its messages to the editor are told apart by the marks it
     * posts to the parent before and after, from this frame, after every message the bridge sent in between.
     */
    async sample(name, i) {
      const s = SCENARIOS[name];
      await frames(2);
      const id = ++sampleId;
      counts = zero();
      open.clear();
      native.post({ perfBridge: 'start', id }, '*');
      on = true;
      let result;
      try {
        result = await s.run(i);
        await frames(2);
      } finally {
        on = false;
      }
      const unclosed = open.size;
      open.clear();
      native.post({ perfBridge: 'end', id }, '*');
      const ok = s.check ? s.check(result) : true;
      await s.after?.();
      return {
        id,
        counts: { ...counts, syncMs: result.syncMs ?? counts.handlerMs },
        result,
        ok,
        unclosed,
        expect: s.expect(result)
      };
    }
  };
})();
