// ---------------------------------------------------------------------------
// Edit-mode interaction
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import {
  chainFrom,
  commandHeld,
  eventTarget,
  followPointer,
  frameAt,
  pinChain,
  pointedAt,
  pointerLeft,
  reachAgain,
  sameDesc,
  send,
  textBindAt,
  typeableRichAt
} from './dom.js';
import { scheduleRects } from './rects.js';
import { toggleOverlayShown } from './overlays.js';
import { declineHidden } from './hidden-reveal.js';
import { toggleDisclosure } from './disclosures.js';
import { occurrence, revealOpened } from './reveal.js';
import { answersOf } from './forms.js';
import { commitEdit, textAt } from './inline-text.js';
import { pointerOnPage } from './cursor.js';
import { ownUi } from './chrome.js';

/** A library file's address in the site, which loaded in the preview's frame would leave it with no page to show. */
const LIBRARY_FILE = /\/assets\/[^/]+-[a-f0-9]{8}\.(?:pdf|docx?|xlsx?|pptx?|od[tsp]|txt|csv|zip|mp3|m4a|ogg|opus|wav|mp4|webm)$/i;

/** The double-clicks so far: each is named by its count, so the edit the editor starts knows which it answers. */
let hitCount = 0;

/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
/** Roles whose keys are their own: a `/` there is typed or chosen, never cursor chat's (#4646). */
const SLASH_ROLES = new Set(['dialog', 'alertdialog', 'menu', 'menubar', 'listbox', 'combobox', 'textbox', 'searchbox']);

/**
 * Whether a key press belongs to the page's own field, editable region, menu or dialog, along the path it took (a field
 * in a shadow root included, whose key reaches the document from its host).
 */
function keepsSlash(e) {
  const path = e.composedPath();
  // A custom element's own closed shadow root hides what has focus inside it (a field, say): its `/` is its own.
  if (path[0] instanceof Element && path[0].localName.includes('-')) return true;
  for (const el of path) {
    if (!(el instanceof Element)) continue;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
    if (el instanceof HTMLElement && el.isContentEditable) return true;
    if (el.tagName === 'DIALOG' || SLASH_ROLES.has(el.getAttribute('role') ?? '')) return true;
  }
  return false;
}

export function installEditMode() {
  document.addEventListener(
    'mousemove',
    (e) => {
      // Text covered by another text's link is reached before it is pressed, while text is edited too.
      const target = followPointer(e);
      if (bridge.mode !== 'edit' || bridge.editing) return;
      // Report what is under the pointer; the editor decides what that hover means (what a click would
      // select) and sends it back with `track`, which is what gets outlined. While the pointer stays on the
      // same element nothing is reported, so the elements around it are only looked at once it reaches another.
      // A part a code component's author marked counts as an element of its own, so moving between two parts is news.
      const at = pointedAt(frameAt(target, e.clientX, e.clientY));
      const el = at ? at.el : null;
      const next = at ? at.desc : null;
      // Another element with the same descriptor is news too: the same part of a component placed in another list item
      // differs only further out, in the items its placement carries.
      const same = sameDesc(next, bridge.pointerAt);
      if (el === bridge.pointerEl && same) return;
      bridge.pointerAt = next;
      bridge.pointerEl = el;
      // Onto another showing of the same part: the editor's hover stays as it was, and its outline moves here.
      if (same && bridge.hovered && typeof bridge.hovered.slot !== 'string') scheduleRects();
      // `at`: when the pointer moved, on the clock the editor's timing marks use, so the time to its outline can be told.
      send('hover', { chain: chainFrom(el, true), at: performance.timeOrigin + e.timeStamp });
    },
    true
  );
  // So it is where the pointer stayed put: let go after a drag, over text the page rendered again under it (the browser
  // tells of the element now there, with no move), or over a page that scrolled.
  // Presses are read as pointer events: Edit cancels those, so the browser sends no mousedown or mouseup for them.
  for (const t of ['pointerdown', 'pointerup', 'mouseover'])
    document.addEventListener(t, (e) => void (e.pointerType !== 'touch' && followPointer(e)), true);
  let scrolled = 0;
  document.addEventListener(
    'scroll',
    () => {
      scrolled ||= requestAnimationFrame(() => {
        scrolled = 0;
        reachAgain();
      });
    },
    { capture: true, passive: true }
  );
  document.documentElement.addEventListener('mouseleave', () => {
    pointerLeft();
    bridge.pointerAt = null;
    bridge.pointerEl = null;
    bridge.hovered = null;
    send('hover', { chain: [] });
    scheduleRects();
  });

  document.addEventListener(
    'click',
    (e) => {
      if (ownUi(e.target)) return;
      // Comment pin mode (#4547): the click drops a pin where it landed, and nothing on the page answers it, not even a
      // shop section's way to its store. A pin dropped over an embedded frame is pinned to the frame's component.
      if (bridge.comment && bridge.mode === 'edit') {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.editing) commitEdit();
        send('commentPoint', { ...pinChain(eventTarget(e)), x: e.clientX, y: e.clientY, scroll: [window.scrollX, window.scrollY] });
        return;
      }
      if (bridge.editing && bridge.editing.el.contains(e.target)) {
        // Clicks place the caret in the text being edited; they never follow a link, toggle a disclosure or reach the
        // site's own click handlers (a button that changes what its component shows).
        if (e.target.closest && e.target.closest('a[href], summary')) e.preventDefault();
        e.stopPropagation();
        return;
      }
      // A shop section's own way to the store it lacks (#4224, generator/commerce/ShopNote.svelte), in Edit and Preview
      // alike: it opens Site settings > Shopify store in the editor, and selects nothing.
      if (e.target.closest && e.target.closest('[data-so-shopify-settings]')) {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.editing) commitEdit();
        send('openShopifySettings', {});
        return;
      }
      // An empty media section's own button (#6771: a Video, Map, Embed or a list of images with nothing chosen yet), in
      // the editor-only placeholder where its content will show: it selects the section and opens the field that fills it.
      const mediaAction = e.target.closest && e.target.closest('[data-so-media-action]');
      if (mediaAction && bridge.mode === 'edit') {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.editing) commitEdit();
        const prop = String(mediaAction.getAttribute('data-so-media-action') || '').slice(0, 100);
        const control = mediaAction.getAttribute('data-so-media-control') === 'replace' ? 'replace' : 'open';
        send('mediaAction', { chain: chainFrom(eventTarget(e), true), prop, control });
        return;
      }
      // Its way to what visitors see without a store (#6474): the editor shows the shop that way, and selects nothing.
      const shopView = e.target.closest && e.target.closest('[data-so-shop-view]');
      if (shopView) {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.editing) commitEdit();
        send('shopView', { view: shopView.getAttribute('data-so-shop-view') });
        return;
      }
      if (bridge.mode !== 'edit') {
        const a = e.target.closest && e.target.closest('a[href]');
        if (a && a.origin !== location.origin) {
          e.preventDefault();
          send('externalLink', { href: a.href });
        } else if (a && a.hasAttribute('download')) {
          // The preview downloads nothing; the editor says what visitors get instead.
          e.preventDefault();
          send('download', { name: String(a.getAttribute('download') || '').slice(0, 300) });
        } else if (a && LIBRARY_FILE.test(a.pathname)) {
          // A library file the link opens: loaded here it would leave the preview with no page to show.
          e.preventDefault();
          send('openFile', { name: String(a.pathname.split('/').pop() || '').slice(0, 300) });
        } else if (a && /^\/rss(?:\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*)?\.xml$/.test(a.pathname)) {
          // One of the site's feeds (#3139, generator/rss.ts) is XML for a feed reader, not a page: loaded here it would
          // leave the preview with no page to show, so it stays, and the editor says what visitors get instead.
          e.preventDefault();
          send('feed', { path: a.pathname });
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // A press that ends an edit of the page's text: one on other text carries the editing there (#5297).
      const fromEdit = !!bridge.editing;
      // Where the keyboard was as it was pressed (the press itself never moves it): an edit begun for the press later
      // leaves it alone if the author has taken it somewhere else on the page since.
      const focusAt = document.activeElement;
      if (bridge.editing) commitEdit();
      // An answer to an earlier press begins nothing once the author has pressed again (the press is set below).
      bridge.clickHit = null;
      // A dialog or drawer's button of the editor's own shows it in place, or hides it, and selects nothing.
      const overlayButton = e.target.closest && e.target.closest('[data-so-overlay-peek]');
      if (overlayButton) {
        // One shown for the moment because the selection is inside it: the press hides it, as its button says. One the
        // author hides stays hidden while the selection is inside it.
        const host = document.getElementById(overlayButton.getAttribute('aria-controls') || '');
        // Still shown by the author's own choice as well (another copy of the same placement shown with its button):
        // that goes too.
        if (!(host && declineHidden(host, 'overlay')) || host.hasAttribute('data-so-peek')) toggleOverlayShown(overlayButton);
        if (host && !host.hasAttribute('data-so-peek')) declineHidden(host, 'overlay');
        scheduleRects();
        return;
      }
      // A disclosure (an FAQ question) still opens and closes while editing, so what is inside can be reached.
      const summary = e.target.closest && e.target.closest('summary');
      const details = summary && summary.parentElement;
      if (details && details.tagName === 'DETAILS') {
        // Shown for the selection without being opened (#4516): the press closes it, as it shows open, and so does a
        // press on one the inspector opened as well.
        if (declineHidden(details, 'details') && !details.open) {
          // Closed for the inspector's reveal too, which would otherwise open it again.
          bridge.revealDeclined.add(occurrence(details));
          revealOpened.delete(details);
          scheduleRects();
          return;
        }
        details.open = !details.open;
        // Closed by the author while the inspector reveals its item: it stays closed, and is no longer the bridge's.
        if (details.open) bridge.revealDeclined.delete(occurrence(details));
        else {
          bridge.revealDeclined.add(occurrence(details));
          revealOpened.delete(details);
        }
        scheduleRects();
      } else if (e.target.closest && toggleDisclosure(e.target)) {
        // A menu's arrow beside a link with others under it shows and hides them too (#6457), without the site's own
        // handler hearing the press.
        scheduleRects();
      }
      // `pointer`: a press of the mouse, a pen or a finger, which hands the keyboard back to the editor. Not Enter or Space
      // on a control reached with Tab (a click with no pointer type) or a click the page's own code made: those keep the
      // keyboard where it is on the page.
      const target = eventTarget(e);
      const pointer = e.isTrusted && !!e.pointerType;
      // A press on text: where it landed, so an edit the editor begins for it (a new site's main heading, #4994) puts the
      // caret there, and the marked text under it, as a double-click names it.
      // Every press replaces the last one's, off text too: an answer to an earlier press begins nothing.
      const at = pointer ? textAt(e.clientX, e.clientY) : null;
      bridge.clickHit = at
        ? { id: String(++hitCount), target: new WeakRef(target), at, click: true, focusAt: focusAt && new WeakRef(focusAt) }
        : null;
      const bind = pointer ? textBindAt(target) : null;
      const rich = bind ? typeableRichAt(target) : null;
      send('select', {
        chain: chainFrom(target, true),
        alt: e.altKey,
        meta: e.metaKey || e.ctrlKey,
        pointer,
        ...(at ? { hit: bridge.clickHit.id } : {}),
        ...(bind ? { bind } : {}),
        ...(rich === null ? {} : { rich }),
        ...(fromEdit ? { fromEdit: true } : {})
      });
    },
    true
  );
  document.addEventListener(
    'dblclick',
    (e) => {
      if (bridge.mode !== 'edit' || bridge.editing) return;
      e.preventDefault();
      e.stopPropagation();
      // In Comment pin mode each click has dropped its pin: nothing is edited (#4547).
      if (bridge.comment) return;
      // The shop section's way to its store, and an empty media section's button, have no text to edit: each of their
      // clicks has answered.
      if (e.target.closest && e.target.closest('[data-so-shopify-settings], [data-so-shop-view], [data-so-media-action]')) return;
      // The embedded frame under the pointer, as a click picks it: its chain, and no text of what is behind it.
      const target = eventTarget(e);
      bridge.pendingHit = { id: String(++hitCount), target: new WeakRef(target), at: textAt(e.clientX, e.clientY) };
      const bind = textBindAt(target);
      send('dblclick', { chain: chainFrom(target, true), hit: bridge.pendingHit.id, ...(bind ? { bind } : {}) });
    },
    true
  );
  document.addEventListener(
    'contextmenu',
    (e) => {
      if (bridge.mode !== 'edit' || ownUi(e.target)) return;
      // A right-click in the text being edited is for that text: the app's writing menu (spelling, cut, copy,
      // paste) opens for the word under the pointer, and the selection stays where it is.
      if (bridge.editing && bridge.editing.el.contains(e.target)) return;
      e.preventDefault();
      // Comment pin mode has no menu for the page's elements (#4547).
      if (bridge.comment) return;
      const target = eventTarget(e);
      const bind = textBindAt(target);
      send('contextmenu', { chain: chainFrom(target, true), x: e.clientX, y: e.clientY, ...(bind ? { bind } : {}) });
    },
    true
  );
  // An isolated component preview (Component Studio) has no site around it: in Preview, a link or form that would
  // replace its document is stopped, and the editor says so. On the window, after the component's own handlers, so a
  // link or form its code handles (a lightbox, a send of its own) works as it does on a page.
  const isolatedLeave = () => bridge.mode === 'preview' && !!window.__siteoriginPreview;
  window.addEventListener('click', (e) => {
    if (!isolatedLeave() || e.defaultPrevented || !(e.target instanceof Element)) return;
    const a = e.target.closest('a[href]');
    // Another site's links and downloads are answered above; a #section of the preview stays in it.
    if (
      !(a instanceof HTMLAnchorElement) ||
      a.origin !== location.origin ||
      (a.href.includes('#') && a.pathname === location.pathname && a.search === location.search)
    )
      return;
    e.preventDefault();
    send('componentLeave', { to: a.pathname.slice(0, 300) });
  });
  window.addEventListener('submit', (e) => {
    if (!isolatedLeave() || e.defaultPrevented || !(e.target instanceof HTMLFormElement)) return;
    // A dialog's form closes its dialog and goes nowhere.
    if ((e.submitter?.getAttribute('formmethod') ?? e.target.getAttribute('method'))?.toLowerCase() === 'dialog') return;
    e.preventDefault();
    send('componentLeave', {});
  });
  // Edit stops every form submission before the site's own code sees it, so nothing is sent however the form is
  // submitted (Enter, a click, or a script calling requestSubmit). Preview lets a form run its own checks and states,
  // and answers what it sends (see Forms below).
  document.addEventListener(
    'submit',
    (e) => {
      if (bridge.mode === 'edit') {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (!(e.target instanceof HTMLFormElement)) return;
      // The storefront's own search (generator/storefront.ts) sends no one's answers: the store it then asks is asked for
      // real (#3219). Any other search form can send what was typed anywhere, so it is practised as every form is.
      if (Element.prototype.hasAttribute.call(e.target, 'data-so-store-search') && e.target.method === 'get') {
        // Submitted inside a confirmed one, it ends that confirmation as any other submission does.
        if (bridge.liveTest && bridge.liveTest.form !== e.target) bridge.liveTest.void = true;
        return;
      }
      // Any form: one without method="post" can still send its answers from its own code.
      bridge.lastSubmit = { form: e.target, at: Date.now(), answers: answersOf(e.target) };
      if (!bridge.liveTest) return;
      if (bridge.liveTest.form === e.target && !bridge.liveTest.submitted) bridge.liveTest.submitted = true;
      // Another submission while the confirmed one is dispatched (the form's code submitting a second form): the
      // confirmation was for one submission only.
      else bridge.liveTest.void = true;
    },
    true
  );
  // The site's Light/Dark switch asks the canvas to preview the other palette (generator/color-scheme.ts), so the
  // canvas's own Light and Dark and the switch never disagree.
  window.addEventListener('siteorigin:color-scheme', (e) => {
    if (e.detail === 'light' || e.detail === 'dark') send('colorScheme', { scheme: e.detail });
  });
  // The layout held every submission until this bridge was running; from here the listener above decides.
  window.__siteoriginBridge = true;
  if (typeof window.__siteoriginHold === 'function') {
    document.removeEventListener('submit', window.__siteoriginHold, true);
    window.__siteoriginHold = undefined;
  }
  for (const t of ['pointerdown', 'mousedown', 'touchstart']) {
    document.addEventListener(
      t,
      (e) => {
        // The link field takes focus from a press. A press on the toolbar keeps it in the text, where its command acts.
        if (bridge.linkEditor && e.target === bridge.linkEditor.host) return;
        // In Comment pin mode (#4547) a press is the start of a pin's click: the page's own code never hears it. A touch
        // goes on to the click it makes (and may scroll the page).
        if (bridge.comment && bridge.mode === 'edit' && !ownUi(e.target)) {
          if (t !== 'touchstart') e.preventDefault();
          e.stopPropagation();
          return;
        }
        // A tap on a shop section's way to its store (#4224), or on an empty media section's button (#6771), is let through
        // to the click it makes: a cancelled touch makes none.
        if (
          t === 'touchstart' &&
          e.target.closest &&
          e.target.closest('[data-so-shopify-settings], [data-so-shop-view], [data-so-media-action]')
        )
          return;
        if (bridge.mode === 'edit' && !(bridge.editing && bridge.editing.el.contains(e.target))) e.preventDefault();
      },
      { capture: true, passive: false }
    );
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (bridge.editing) return;
      // Cmd+K on a Mac and Ctrl+K elsewhere open the editor's command menu in Preview as in Edit, so the page's own use of them away from a
      // field (the header's search link) never acts on the same press. Text being edited, and a field the page's own code
      // handles them in, keep them (Cmd+K adds a link there).
      const field =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable);
      if (commandHeld(e) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K') && !field) e.stopPropagation();
      if (bridge.mode !== 'edit') return;
      // Cursor chat's `/` (#4646): while the editor shares the pointer and it is on the page, a real press away from the
      // page's own fields, menus and dialogs is the editor's. The page never acts on it, and the editor is told, which
      // with the real key press it hears from the main process opens a remark beside the pointer. Held down, it is told
      // once. One the page's own script made is left to the page.
      if (e.isTrusted && pointerOnPage() && e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !keepsSlash(e)) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) send('chatKey', {});
        return;
      }
      // A component's tabs choose their panel from the keyboard in Preview only. In Edit a click on one selects it, and the
      // arrows, Home and End would otherwise change what the canvas shows behind the author's back.
      const plain = !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey);
      if (
        plain &&
        ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) &&
        e.target instanceof Element &&
        e.target.closest('[role="tab"]')
      ) {
        e.stopPropagation();
        return;
      }
      // Forward editor shortcuts so they work while the preview has focus. Delete and Backspace are left to the page: they
      // are never the editor's from here (#1361), and a field the page's own code made (in a shadow root, whose key reaches
      // this listener from its host) keeps deleting what was typed in it.
      if (commandHeld(e) || e.key === 'Escape') {
        if (!(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          (e.target instanceof HTMLElement && e.target.isContentEditable)
        )) {
          e.preventDefault();
          send('key', { key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey });
        }
      }
    },
    true
  );
}
