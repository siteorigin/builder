// The preview bridge benchmark's probe (scripts/perf/bridge.ts): a classic script the generated page runs before the
// bridge loads, so every lookup the bridge makes, including methods it keeps a reference to as it loads, goes through
// the counters below. It sets each scenario off from inside the page and counts what the bridge does in response, only
// while a sample is open. The editor's commands come as the editor sends them: `track` posted by the host page (the
// editor's side, bridge-bench.ts) when the probe asks it to, or when the bridge reports a hover; a style pick over the
// port the editor hands the bridge for them (`stylePort`).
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
  /** The sample open now, or 0 between samples. */
  let current = 0;
  let counts = zero();
  /** Events now in their listeners: the time the first listener began, for the last to close. */
  const open = new Map();
  /** Resolved as the listeners' count reaches each one's number. */
  let waiters = [];
  const handled = () => {
    counts.handlers++;
    waiters = waiters.filter((w) => (counts.handlers >= w.n ? (w.done(), false) : true));
  };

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
  // The work the trigger leaves for a frame (scheduleRects and the like): each callback timed on its own, and counted for
  // the sample it was asked for in. One asked for before the sample opened is not the trigger's: it runs with nothing
  // counted, and so does any frame it asks for in turn (a pick's settling loop, started before the sample).
  let foreign = false;
  window.requestAnimationFrame = (callback) => {
    const asked = foreign ? 0 : current;
    return native.frame((time) => {
      if (!on) return callback(time);
      if (!asked || asked !== current) {
        on = false;
        foreign = true;
        try {
          return callback(time);
        } finally {
          foreign = false;
          on = !!current;
        }
      }
      const start = native.now();
      try {
        return callback(time);
      } finally {
        counts.frames++;
        counts.frameMs += native.now() - start;
      }
    });
  };

  // The time an event spends in the page's listeners: from this listener, added before any of the bridge's (captured
  // at the window, it runs first), to the one `arm` adds once the bridge has added its own (at the window, after them).
  const TRIGGERS = ['mousemove', 'scroll', 'message'];
  for (const type of TRIGGERS)
    window.addEventListener(
      type,
      (e) => {
        if (on && !(e.data && e.data.perfBridge)) open.set(e, native.now());
      },
      { capture: true }
    );

  const frames = (n) =>
    new Promise((done) => {
      const step = () => (--n <= 0 ? done() : native.frame(step));
      native.frame(step);
    });
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  /** Resolves once the trigger has left `n` events' listeners, or fails after `ms`. */
  const listened = (n, ms, what) =>
    counts.handlers >= n
      ? Promise.resolve()
      : new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error(`timed out waiting for ${what}`)), ms);
          waiters.push({ n, done: () => (clearTimeout(timer), done()) });
        });
  const byNode = (id) => native.docOne.call(document, `[data-so-node="${id}"]`);
  const descOf = (el) => ({ ctx: el.getAttribute('data-so-ctx') || '', node: el.getAttribute('data-so-node') || '', items: '' });
  const navigationId = () => document.documentElement.getAttribute('data-so-navigation') || '';
  /** A command from the editor: the host page posts it to this frame, as the editor does. */
  const command = (type, payload) => native.post({ perfBridge: 'command', type, payload }, '*');
  const track = (selected, hovered) => command('track', { selected, hovered, slots: [], marks: [], cursor: false, comment: false });
  /** Asks the host for a command and waits until the bridge has heard it, outside any sample. */
  const settled = async (send) => {
    const before = heard;
    send();
    const end = native.now() + 2000;
    while (heard === before) {
      if (native.now() > end) throw new Error('the editor’s command never reached the page');
      await sleep(2);
    }
    await frames(2);
  };
  /** Commands the bridge has heard from the host, outside samples as well. */
  let heard = 0;
  window.addEventListener('message', (e) => {
    if (e.source === window.parent && e.data && e.data.sessionId === window.name) heard++;
  });

  // The two placements the scenarios alternate between, so each sample is news to the bridge.
  const target = (i) => byNode(i % 2 ? 'perf-b' : 'perf-a');
  // The port the editor sends style picks on (`stylePort`), its handler timed as an event's listeners are.
  let stylePort = null;
  const STYLE_ID = 'perf-style';
  let styleSeq = 0;
  const stylePad = (i) => `${20 + (i % 2) * 8}px`;
  const stylePick = (padding) => ({
    id: STYLE_ID,
    seq: ++styleSeq,
    desc: descOf(byNode('perf-a')),
    decls: [['padding-inline-start', padding]],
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
   * Each scenario: `setup` (before its samples, not counted), `run` (the trigger, inside the sample, resolved once the
   * events it sets off have left the page's listeners), `check` (after the sample, not counted: whether the page shows the
   * bridge did the job), and what the editor must have heard (`expect`, checked by the host).
   */
  const SCENARIOS = {
    hover: {
      setup: () => settled(() => track(null, null)),
      // The pointer reaches another placement (on an unmarked element inside it), the bridge says what is under it, and
      // the editor answers with what that hover means (the host posts `track` when it hears the hover).
      run: async (i) => {
        const el = target(i);
        const inner = native.elOne.call(el, 'p') || el;
        const r = inner.getBoundingClientRect();
        inner.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, cancelable: true, composed: true, clientX: r.left + 2, clientY: r.top + 2 })
        );
        await listened(2, 2000, 'the editor’s answer to the hover');
        return { node: el.getAttribute('data-so-node') };
      },
      expect: (r) => ({ hover: r.node, rectsHovered: r.node })
    },
    select: {
      setup: () => settled(() => track(null, null)),
      // The editor says another placement is selected: its outline, spacing and layout are measured in the next frame.
      run: async (i) => {
        const el = target(i);
        track(descOf(el), null);
        await listened(1, 2000, 'the selection');
        return { node: el.getAttribute('data-so-node') };
      },
      expect: (r) => ({ rectsSelected: r.node })
    },
    scroll: {
      setup: () => settled(() => track(descOf(byNode('perf-a')), null)),
      // The page scrolls by one step with a placement selected: the scroll event, then the frame that measures again.
      run: async (i) => {
        const y = 300 + (i % 2) * 200;
        window.scrollTo({ top: y, behavior: 'instant' });
        await listened(1, 2000, 'the scroll event');
        return { scrollY: y };
      },
      check: (r) => Math.round(scrollY) === r.scrollY,
      after: async () => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        await frames(2);
      },
      expect: (r) => ({ rectsScrollY: r.scrollY, rectsSelected: 'perf-a' })
    },
    mutation: {
      setup: () => settled(() => track(descOf(byNode('perf-a')), null)),
      // An attribute no part of the bridge watches changes on an element none of the editor's marks name, with a
      // placement selected. Its time runs to the microtask checkpoint, where any observer that saw it would run.
      run: async (i) => {
        const el = native.elOne.call(byNode('perf-c'), 'p');
        const start = native.now();
        el.setAttribute('data-perf-value', `v${i}`);
        await Promise.resolve();
        return { syncMs: native.now() - start, value: `v${i}` };
      },
      check: (r) => native.elOne.call(byNode('perf-c'), 'p').getAttribute('data-perf-value') === r.value,
      expect: () => ({})
    },
    style: {
      setup: async () => {
        await settled(() => track(descOf(byNode('perf-a')), null));
        // The editor hands the page its port for style picks, as it does every page that reports ready.
        const channel = new MessageChannel();
        native.post({ perfBridge: 'stylePort' }, '*', [channel.port2]);
        stylePort = channel.port1;
        // A pick shown already, so each sample replaces one, as picking along a list of options does.
        stylePort.postMessage(stylePick('12px'));
        const end = native.now() + 2000;
        while (native.computed.call(window, byNode('perf-a')).paddingInlineStart !== '12px') {
          if (native.now() > end) throw new Error('the first style pick never showed');
          await sleep(4);
        }
        await frames(2);
        await sleep(150);
      },
      // A style picked in the Inspector replaces the one shown before it, on the selected placement.
      run: async (i) => {
        stylePort.postMessage(stylePick(stylePad(i)));
        await listened(1, 2000, 'the style pick');
        return { padding: stylePad(i) };
      },
      check: (r) => native.computed.call(window, byNode('perf-a')).paddingInlineStart === r.padding,
      // The page's own timers a new style sheet starts (the forms report, 100 ms on) end outside the next sample.
      after: () => sleep(150),
      teardown: async () => {
        stylePort.postMessage({ id: STYLE_ID, seq: styleSeq, clear: true, navigationId: navigationId() });
        await frames(2);
        await sleep(150);
        // Taken off as the editor asks, the page shows its own padding again.
        if (native.computed.call(window, byNode('perf-a')).paddingInlineStart !== '16px')
          throw new Error('the style pick stayed on the page after the editor took it off');
      },
      expect: () => ({})
    }
  };

  let sampleId = 0;
  window.__perfBridge = {
    scenarios: Object.keys(SCENARIOS),
    /**
     * Adds the listener that closes each event's time, after the bridge's own, and wraps the handler the bridge gives
     * the editor's style port, which hears picks as no event at the window.
     */
    arm() {
      for (const type of TRIGGERS)
        window.addEventListener(type, (e) => {
          const start = open.get(e);
          if (start === undefined) return;
          open.delete(e);
          counts.handlerMs += native.now() - start;
          handled();
        });
      const set = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage').set;
      Object.defineProperty(MessagePort.prototype, 'onmessage', {
        configurable: true,
        get: Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage').get,
        set(fn) {
          set.call(
            this,
            typeof fn !== 'function'
              ? fn
              : function (e) {
                  if (!on) return fn.call(this, e);
                  const start = native.now();
                  try {
                    return fn.call(this, e);
                  } finally {
                    counts.handlerMs += native.now() - start;
                    handled();
                  }
                }
          );
        }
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
     * One sample: the trigger and the two frames after the events it sets off, closed after a task so every callback of
     * the last frame has run. Its messages to the editor are told apart by the marks it posts to the parent before and
     * after, from this frame, after every message the bridge sent in between.
     */
    async sample(name, i) {
      const s = SCENARIOS[name];
      await frames(2);
      const id = ++sampleId;
      counts = zero();
      open.clear();
      waiters = [];
      native.post({ perfBridge: 'start', id }, '*');
      current = id;
      on = true;
      let result;
      try {
        result = await s.run(i);
        await frames(2);
        await sleep(0);
      } finally {
        on = false;
        current = 0;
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
