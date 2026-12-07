/**
 * The live session's reload bridge. The relay adds this script to each page of the host's preview that loads in a
 * guest's viewer frame (relay/src/index.ts, withReloadBridge), because the viewer, on another origin, can neither read
 * where its frame is nor reload it in place. The bridge tells the viewer which page is showing, and when the viewer
 * asks, reloads that page and puts its scroll position back, or takes the guest's next click as pointing at what it
 * lands on for the host (#768). It listens to nothing but the viewer that framed it, and neither sends nor keeps
 * anything else: the page's site code is the host's own.
 */
(() => {
  if (window.parent === window) return;
  // This frame belongs to a guest, so the editor-only bridge must not intercept the site's links or forms.
  window.__siteoriginLiveViewer = true;
  // On the relay's own refusal page (relay/src/index.ts, refusedInFrame) the bridge says only that, and nothing else.
  const refused = document.currentScript?.hasAttribute('data-refused') ?? false;
  // The viewer is the preview origin less its first label: `p-<label>.<relay host>` is framed by `<relay host>`.
  const host = location.host;
  const viewer = `${location.protocol}//${host.slice(host.indexOf('.') + 1)}`;
  const KEY = 'siteorigin-live:scroll';
  const path = () => `${location.pathname}${location.search}`;
  if (refused) {
    window.parent.postMessage({ type: 'siteorigin-live:refused' }, viewer);
    return;
  }

  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    sessionStorage.removeItem(KEY);
  } catch {
    saved = null;
  }
  if (saved && saved.href === location.href && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const restore = () => window.scrollTo(saved.x, saved.y);
    if (document.readyState === 'complete') restore();
    else window.addEventListener('load', restore, { once: true });
  }

  // Pointing (#768): while the viewer asks, the guest's next click on the page points at what it landed on, for the
  // host, instead of doing what it would. The page reports the element the editor's preview marks there (its
  // data-so-* attributes, when the page has them) and the point as shares of the page's whole width and height.
  let pointing = false;
  /** The viewer's number for the pointing asked for, said back with what it points at, so an older answer is never taken for it. */
  let pointId = null;
  const MAX_ID = 128;
  const MAX_DEPTH = 16;
  const OWNER = /^(page|shell|component|template|archive):(.+)$/;
  /** The element the editor's preview marks around `el`, as the editor names it, or null. */
  const targetOf = (el) => {
    const marked = el instanceof Element ? el.closest('[data-so-ctx][data-so-node]') : null;
    if (!marked) return null;
    const ctx = marked.getAttribute('data-so-ctx') || '';
    const nodeId = marked.getAttribute('data-so-node') || '';
    const items = marked.getAttribute('data-so-items') || '';
    if (ctx.length > 4096 || items.length > 4096) return null;
    const [head, ...instancePath] = ctx.split('|');
    const owner = OWNER.exec(head);
    const itemPath = items ? items.split(',').map((id) => id.replace(/%(25|2C)/g, (_, c) => (c === '25' ? '%' : ','))) : [];
    const ids = [owner?.[2] ?? '', nodeId, ...instancePath, ...itemPath];
    if (!owner || ids.some((id) => !id || id.length > MAX_ID) || instancePath.length > MAX_DEPTH || itemPath.length > MAX_DEPTH)
      return null;
    return { owner: { kind: owner[1], id: owner[2] }, instancePath, nodeId, ...(itemPath.length ? { itemPath } : {}) };
  };
  const share = (n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
  const stopPointing = () => {
    pointing = false;
    document.documentElement.removeAttribute('data-siteorigin-pointing');
  };
  /** While pointing, the page shows a crosshair everywhere, its links and buttons too. */
  let cursor = null;
  const startPointing = (id) => {
    pointing = true;
    pointId = Number.isSafeInteger(id) ? id : null;
    if (!cursor) {
      cursor = document.createElement('style');
      // An embed (a video player, a map) would take the click itself, out of the bridge's reach: it points at its box instead.
      cursor.textContent =
        'html[data-siteorigin-pointing], html[data-siteorigin-pointing] * { cursor: crosshair !important; } html[data-siteorigin-pointing] :is(iframe, embed, object) { pointer-events: none !important; }';
      (document.head || document.documentElement).append(cursor);
    }
    document.documentElement.setAttribute('data-siteorigin-pointing', '');
  };
  // Captured before the page's own handlers, so the click points and does nothing else: no link followed, no button
  // pressed, no form sent, whether by mouse, touch or a key.
  const swallow = (event) => {
    if (!pointing) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick', 'dblclick', 'submit'])
    window.addEventListener(type, swallow, { capture: true, passive: false });
  // A touch starting is kept from the page's own handlers, but not from scrolling: a swipe moves the page, a tap points.
  // How far the touch has gone from where it started, at the furthest: a drag that comes back is still a swipe.
  let touchFrom = null;
  let touchMoved = 0;
  window.addEventListener(
    'touchstart',
    (event) => {
      if (!pointing) return;
      event.stopImmediatePropagation();
      const touch = event.changedTouches[0];
      touchFrom = touch ? { x: touch.clientX, y: touch.clientY } : null;
      touchMoved = 0;
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    'touchmove',
    (event) => {
      if (!pointing) return;
      event.stopImmediatePropagation();
      const touch = event.changedTouches[0];
      if (touch && touchFrom) touchMoved = Math.max(touchMoved, Math.hypot(touch.clientX - touchFrom.x, touch.clientY - touchFrom.y));
    },
    { capture: true, passive: true }
  );
  /** Point at what is at (x, y) in the page's window, for the host, and stop pointing. */
  const pointAt = (target, x, y) => {
    stopPointing();
    const root = document.documentElement;
    const width = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0, 1);
    const height = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0, 1);
    window.parent.postMessage(
      {
        type: 'siteorigin-live:pointed',
        id: pointId,
        path: path(),
        target: targetOf(target),
        x: share((x + window.scrollX) / width),
        y: share((y + window.scrollY) / height)
      },
      viewer
    );
  };
  window.addEventListener(
    'click',
    (event) => {
      if (!pointing) return;
      swallow(event);
      const [first] = event.composedPath();
      pointAt(first ?? event.target, event.clientX, event.clientY);
    },
    true
  );
  // A tap points where it lands, before the page's own touch handlers, and no click follows it.
  window.addEventListener(
    'touchend',
    (event) => {
      if (!pointing) return;
      swallow(event);
      const touch = event.changedTouches[0];
      const from = touchFrom;
      const moved = from && touch ? Math.max(touchMoved, Math.hypot(touch.clientX - from.x, touch.clientY - from.y)) : 0;
      touchFrom = null;
      touchMoved = 0;
      // A swipe scrolled the page: still pointing, for the tap that follows.
      if (!touch || moved > 10) return;
      pointAt(document.elementFromPoint(touch.clientX, touch.clientY) ?? event.target, touch.clientX, touch.clientY);
    },
    { capture: true, passive: false }
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (!pointing) return;
      // While pointing, the page takes no keys either: Escape stops pointing, and nothing else reaches the site.
      swallow(event);
      if (event.key !== 'Escape') return;
      stopPointing();
      window.parent.postMessage({ type: 'siteorigin-live:point-cancelled', id: pointId }, viewer);
    },
    true
  );
  for (const type of ['keyup', 'keypress']) window.addEventListener(type, swallow, true);

  // Holding (#2185): while the host is away, no other page of the site can load, and a site's own router (SvelteKit's)
  // shows its error page in place of this one when the page it asks for fails. So while the viewer asks, following a
  // link to another of the site's pages, or sending a form, does nothing and the viewer says why; the page on screen
  // stays as it is, to read and scroll, and a jump to a place on it still moves there.
  let holding = false;
  /** The link a click follows, when it would load another page of the site in this frame. */
  const XLINK = 'http://www.w3.org/1999/xlink';
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name);
  const leavingBy = (event) => {
    const link = event
      .composedPath()
      .find(
        (el) =>
          el instanceof Element &&
          (el.localName === 'a' || el.localName === 'area') &&
          (el.hasAttribute('href') || el.hasAttributeNS(XLINK, 'href'))
      );
    if (!link || link.hasAttribute('download')) return null;
    // A new window or tab is the browser's own, and the relay tells it the host isn't connected. The link's own
    // target wins over the page's <base target>; the frame's own name is this frame.
    const target =
      (link.hasAttribute('target') ? attr(link, 'target') : (document.querySelector('base[target]')?.getAttribute('target') ?? '')) || '';
    if (target && target.toLowerCase() !== '_self' && target !== window.name) return null;
    let url;
    try {
      url = new URL(attr(link, 'href') ?? link.getAttributeNS(XLINK, 'href'), document.baseURI);
    } catch {
      return null;
    }
    if (url.origin !== location.origin) return null;
    // A jump to a place on this page (`#`, `#top`) stays on it; `/?#top` from `/` is another document.
    if (url.href.includes('#') && url.href.split('#')[0] === location.href.split('#')[0]) return null;
    return link;
  };
  const hold = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    window.parent.postMessage({ type: 'siteorigin-live:held' }, viewer);
  };
  window.addEventListener(
    'click',
    (event) => {
      // A click with a modifier opens a new window or tab, as a middle click does: the relay tells that the host isn't connected.
      if (
        !holding ||
        pointing ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      if (leavingBy(event)) hold(event);
    },
    true
  );
  window.addEventListener(
    'submit',
    (event) => {
      if (!holding || pointing) return;
      const form = event.target;
      // A submitter's formmethod, when it has one (an empty one is a GET), overrides the form's own method.
      const by = event.submitter;
      const method = (
        (by && by.hasAttribute('formmethod') ? attr(by, 'formmethod') : form instanceof Element ? attr(form, 'method') : '') || ''
      ).toLowerCase();
      if (method !== 'dialog') hold(event);
    },
    true
  );
  // The page is going (a link the site followed, a reload): the viewer stops pointing until the next page's bridge is there.
  window.addEventListener('pagehide', () => {
    stopPointing();
    window.parent.postMessage({ type: 'siteorigin-live:leaving' }, viewer);
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== viewer || !event.data) return;
    if (event.data.type === 'siteorigin-live:hold') {
      holding = event.data.on === true;
      return;
    }
    if (event.data.type === 'siteorigin-live:point') {
      if (event.data.on === true) startPointing(event.data.id);
      else stopPointing();
      return;
    }
    // The viewer asks which page this is (the guest opened Notes): the answer carries its number back.
    if (event.data.type === 'siteorigin-live:where') {
      if (Number.isSafeInteger(event.data.id)) ready(event.data.id);
      return;
    }
    if (event.data.type !== 'siteorigin-live:reload') return;
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ href: location.href, x: window.scrollX, y: window.scrollY }));
    } catch {
      // Without storage the page still reloads; the browser's own scroll restoration may still put it back.
    }
    window.parent.postMessage({ type: 'siteorigin-live:reloading' }, viewer);
    location.reload();
  });

  // The site's own router moves with history.pushState, which raises no history event of its own. The Navigation API
  // says so the moment the address changes, before the router shows the page, so a note the guest begins on the page
  // now on screen is left on that page (#1497). Where the browser has no Navigation API, a cheap look each half second
  // still catches it, without touching the site's code.
  let last = path();
  // The page's title as last told, with its address (#4039): the viewer names the page a note is for by it. The bridge
  // runs before the page's head is read, and a site's router sets the title after it moves, so it is looked at again.
  // Told a moment after the last change, so a router that sets the title and moves in either order, or in steps, names
  // the page it settled on with that page's own title.
  let titled = '';
  let titleTimer = 0;
  const sendTitle = () => {
    titleTimer = 0;
    // Until the head is read the title is not yet the page's: DOMContentLoaded says it then.
    if (document.readyState === 'loading') return;
    // The viewer shows little of it: a page's title of any length is never sent whole.
    const words = document.title.slice(0, 512);
    const now = `${path()}\n${words}`;
    if (now === titled) return;
    titled = now;
    window.parent.postMessage({ type: 'siteorigin-live:titled', path: path(), title: words }, viewer);
  };
  const title = () => {
    clearTimeout(titleTimer);
    titleTimer = setTimeout(sendTitle, 150);
  };
  const ready = (id) => {
    last = path();
    window.parent.postMessage({ type: 'siteorigin-live:ready', path: last, ...(id === undefined ? {} : { id }) }, viewer);
    title();
  };
  const moved = () => {
    if (path() !== last) ready();
  };
  ready();
  window.addEventListener('popstate', () => ready());
  // The document's own title, once its head is read, is this page's: told at once.
  document.addEventListener('DOMContentLoaded', () => {
    clearTimeout(titleTimer);
    sendTitle();
  });
  // A router sets the next page's title after it moves: a change to the head's title says so. Only the head is watched.
  if (document.head) new MutationObserver(title).observe(document.head, { childList: true, subtree: true, characterData: true });
  // A page put back from the browser's back-forward cache runs no script again: it says it is there.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      titled = '';
      ready();
    }
  });
  window.navigation?.addEventListener?.('currententrychange', moved);
  setInterval(moved, 500);
})();
