// ---------------------------------------------------------------------------
// Forms (issue #193)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { send } from './dom.js';

// The editor never sends a message from the site on the author's behalf. In Preview a form that posts runs its own
// checks and shows its own sending, sent and error states, but what it sends (with fetch or XMLHttpRequest) is
// answered here, after a pause, with the reply the author chose to practise. Only a live test the author confirmed
// in the editor lets one message through, from that form, to the address they were shown.

/** How long a practice send waits for its reply, so the form's sending state can be seen. */
const PRACTICE_DELAY = 800;
/** A send this soon after a form was submitted is that form's, even when the form's code waited before sending. */
const SUBMIT_WINDOW = 10000;
/** Form ids from an earlier page load never match a form of this one. */
const loadId = Math.random().toString(36).slice(2, 8);
const formNumbers = new WeakMap();
let formCount = 0;

// A form's fields are also its properties (a field named "action" or "closest" hides the form's own), so the form's
// attributes and methods are reached through the prototypes.
const formAttr = (form, name) => Element.prototype.getAttribute.call(form, name);
const postsForm = (form) => form instanceof HTMLFormElement && (formAttr(form, 'method') || '').toLowerCase() === 'post';
const isNetlify = (form) => formAttr(form, 'data-netlify') === 'true';
const formsOnPage = () => [...document.querySelectorAll('form')].filter(postsForm);

/** Where an address goes, without its query or fragment: how a send is matched to the form that posts there. */
function destinationOf(url) {
  try {
    const u = new URL(url, document.baseURI);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin + u.pathname : '';
  } catch {
    return '';
  }
}
/** The whole address a send goes to, query included (a service can choose its inbox there), without the fragment. */
function targetOf(url) {
  try {
    const u = new URL(url, document.baseURI);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin + u.pathname + u.search : '';
  } catch {
    return '';
  }
}
/** Where a form posts: its action, or the page itself when it has none (as Netlify Forms do). */
const postsTo = (form) => destinationOf(formAttr(form, 'action') || location.href);
/**
 * Whether a write to `to` is the just-submitted form's: to where it posts, or for a Netlify form to the page itself too,
 * where the theme's form sends from its code while its action names the page Netlify shows after a send without
 * JavaScript.
 */
const postsHere = (form, to) => postsTo(form) === to || (isNetlify(form) && destinationOf(location.href) === to);
/** Whether a destination is one of this site's own API endpoints (/api/…), which the preview's server runs. */
function ownApi(to) {
  if (!to) return false;
  const u = new URL(to);
  return u.origin === location.origin && u.pathname.startsWith('/api/');
}
/**
 * Where a form would send a live test: an address of its own on another site, or one of this site's own API endpoints
 * (/api/…, #1879), which the preview's server runs, from a theme form that says it sends to one (data-project-endpoint)
 * and so sends from its own code, where a live test is seen. Netlify only receives on the deployed site, and a form with
 * Cloudflare Turnstile's check sends only with a token, which the editor never asks for.
 */
function liveTarget(form) {
  if (Element.prototype.querySelector.call(form, '[data-so-check]')) return '';
  const to = formAttr(form, 'action') && !isNetlify(form) ? targetOf(formAttr(form, 'action')) : '';
  if (!to) return '';
  const u = new URL(to);
  return u.origin !== location.origin ||
    (Element.prototype.hasAttribute.call(form, 'data-project-endpoint') && u.pathname.startsWith('/api/'))
    ? to
    : '';
}

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
/**
 * A form's id for the editor. It changes with the form's settings (where it posts and its hidden fields, a service's
 * key among them), so a live test the author confirmed for the old settings no longer matches the form.
 */
function formIdOf(form) {
  let n = formNumbers.get(form);
  if (!n) formNumbers.set(form, (n = ++formCount));
  const hidden = [...Element.prototype.querySelectorAll.call(form, 'input[type="hidden"]')].map((i) => `${i.name}=${i.value}`).join('&');
  // The address as it resolves now: a relative action means something else once the page's base changes.
  return `${loadId}-${n}-${hash(`${targetOf(formAttr(form, 'action') || location.href)}|${isNetlify(form)}|${hidden}`)}`;
}

/** The forms on the page that post, as the editor shows them. */
function pageForms() {
  return formsOnPage()
    .slice(0, 20)
    .map((form) => {
      const by = formAttr(form, 'aria-labelledby');
      const heading = by ? document.getElementById(by.split(/\s+/)[0]) : null;
      const label = (heading?.textContent || formAttr(form, 'aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const shell = Element.prototype.closest.call(form, '[data-so-ctx^="shell:"]')?.getAttribute('data-so-ctx').slice(6).split('|')[0];
      const action = formAttr(form, 'action');
      return {
        id: formIdOf(form),
        label,
        place: shell === 'header' || shell === 'footer' ? shell : 'page',
        service: isNetlify(form) ? 'netlify' : action ? 'endpoint' : 'none',
        destination: isNetlify(form) || !action ? '' : targetOf(action),
        live: !!liveTarget(form)
      };
    });
}
let formsReported = null;
let formsTimer = 0;
export function reportForms() {
  formsTimer = 0;
  const forms = pageForms();
  const key = JSON.stringify(forms);
  if (key === formsReported) return;
  formsReported = key;
  send('forms', { forms });
}
export const scheduleForms = () => (formsTimer ||= setTimeout(reportForms, 100));
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installForms() {
  // The whole document: a <base href> in the head changes where a relative action goes.
  new MutationObserver(scheduleForms).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['action', 'method', 'data-netlify', 'value', 'aria-labelledby', 'aria-label', 'href']
  });

  // Loaded after the site's own scripts, so every send the page makes comes through here.
  const nativeFetch = window.fetch;
  window.fetch = function fetch(input, init) {
    const request = input instanceof Request ? input : null;
    const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
    const url = request ? request.url : String(input);
    // A body of null or undefined is none given: the request's own is sent.
    const body = init?.body != null ? init.body : request?.body ? UNREADABLE : undefined;
    const form = sendingForm(url, method, body);
    if (!form) return nativeFetch.call(window, input, init);
    const test = liveFor(form, url);
    // A signal given as undefined is no signal given: the request's own still counts.
    if (!test) return practise(form, init?.signal !== undefined ? init.signal : request?.signal);
    const reply = liveReply(test);
    reply('sending');
    return nativeFetch.call(window, input, init).then(
      // A reply the page may not read (an opaque one) says nothing about whether the message arrived.
      (response) => (
        reply(
          !response.status ? 'unreadable' : response.ok ? 'sent' : 'refused',
          response.status,
          response.redirected ? targetOf(response.url) : ''
        ),
        response
      ),
      (error) => {
        reply('unreadable');
        throw error;
      }
    );
  };

  // The same for XMLHttpRequest. A practice success is answered with a small JSON reply, a practice error with a failed
  // request (a data: address with no data), neither of which leaves the page.
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrAbort = XMLHttpRequest.prototype.abort;
  const DATA_OK = 'data:application/json,%7B%22ok%22%3Atrue%7D';
  /** Each request's method and address as the browser opened it, and its outcome once it has one. */
  const xhrTargets = new WeakMap();
  const xhrWatched = new WeakSet();
  XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
    // Recorded before the browser opens it (its readystatechange handlers can send at once), and put back if the open
    // throws, which leaves the earlier one in place.
    const before = xhrTargets.get(this);
    xhrTargets.set(this, { method: String(method).toUpperCase(), url: new URL(String(url), document.baseURI).href });
    let opened;
    try {
      opened = xhrOpen.call(this, method, url, ...rest);
    } catch (error) {
      if (before) xhrTargets.set(this, before);
      else xhrTargets.delete(this);
      throw error;
    }
    if (!xhrWatched.has(this)) {
      xhrWatched.add(this);
      // Added when the request is first opened, ahead of handlers that could open it again before loadend.
      this.addEventListener('readystatechange', () => {
        const target = this.readyState === 4 ? xhrTargets.get(this) : null;
        if (target) Object.assign(target, { status: this.status, responseURL: this.responseURL });
      });
    }
    return opened;
  };
  XMLHttpRequest.prototype.abort = function abort() {
    const target = xhrTargets.get(this);
    if (target?.practising) {
      // A practice send the page gives up before its reply: the page hears the abort as it would from the network.
      clearTimeout(target.practising);
      target.practising = 0;
      xhrOpen.call(this, 'GET', DATA_OK);
      xhrSend.call(this);
    }
    return xhrAbort.call(this);
  };
  XMLHttpRequest.prototype.send = function send(body) {
    const target = xhrTargets.get(this);
    const form = target ? sendingForm(target.url, target.method, body) : null;
    if (!form) return xhrSend.call(this, body);
    const test = liveFor(form, target.url);
    if (test) {
      const reply = liveReply(test);
      reply('sending');
      this.addEventListener(
        'loadend',
        () =>
          reply(
            !target.status ? 'unreadable' : target.status < 400 ? 'sent' : 'refused',
            target.status,
            target.responseURL && targetOf(target.responseURL) !== test.target ? targetOf(target.responseURL) : ''
          ),
        { once: true }
      );
      return xhrSend.call(this, body);
    }
    const report = practiceReports(form);
    const result = bridge.practiceResult;
    report('sending');
    target.practising = setTimeout(() => {
      target.practising = 0;
      // The page opened the request again for something else while it waited.
      if (xhrTargets.get(this) !== target) return;
      this.addEventListener('loadend', () => report(target.status === 200 ? 'success' : 'error'), { once: true });
      xhrOpen.call(this, 'GET', result === 'success' ? DATA_OK : 'data:');
      xhrSend.call(this);
    }, PRACTICE_DELAY);
  };
  // A beacon has no reply to practise with: one from a form is dropped, and reports itself queued.
  if (navigator.sendBeacon) {
    const beacon = navigator.sendBeacon;
    navigator.sendBeacon = function sendBeacon(url, data) {
      return sendingForm(String(url), 'POST', data, true) ? true : beacon.call(navigator, url, data);
    };
  }
}

/** The form on the page the editor names by `id`, or null once it has gone or its settings have changed. */
export const formWithId = (id) => (id ? (formsOnPage().find((f) => formIdOf(f) === id) ?? null) : null);

/**
 * Whether a form shows on the page now: it takes room, and nothing hides it (display, or visibility: an inactive tab's
 * panel kept in the layout). Not its opacity: a section that fades in as it is scrolled to is there all along, and
 * bringing it into view is what shows it.
 */
export function formShows(form) {
  const r = Element.prototype.getBoundingClientRect.call(form);
  if (!r.width && !r.height) return false;
  const check = Element.prototype.checkVisibility;
  return !check || check.call(form, { visibilityProperty: true, checkVisibilityCSS: true });
}

/** Kinds of input that hold no answer of the visitor's. */
const NO_ANSWER = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
/** A field's name as the visitor reads it: its label's words, without the marks beside them (a required star). */
function fieldName(el, own = false) {
  const group = !own && (el.type === 'radio' || el.type === 'checkbox') ? Element.prototype.closest.call(el, 'fieldset') : null;
  const legend = group && group.querySelector(':scope > legend');
  const label = legend || (el.labels && el.labels[0]);
  let words = '';
  if (label) {
    const copy = label.cloneNode(true);
    for (const hidden of copy.querySelectorAll('[aria-hidden="true"], input, select, textarea')) hidden.remove();
    words = copy.textContent;
  }
  words = (words || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '').replace(/\s+/g, ' ').trim();
  return words.slice(0, 60);
}
/**
 * What a form holds now, said before a real test from it (#6852): how many of the visitor's fields have an answer, and
 * the required ones still empty, by name. Never the answers themselves. A field the visitor never sees or reaches (a
 * spam trap) is not one of theirs; a group of radio buttons or checkboxes is one field.
 */
export function formFill(form) {
  const fields = new Map();
  for (const el of Element.prototype.querySelectorAll.call(form, 'input, textarea, select')) {
    if ((el instanceof HTMLInputElement && NO_ANSWER.has(el.type)) || el.disabled || el.tabIndex < 0) continue;
    if (Element.prototype.closest.call(el, '[aria-hidden="true"]') || !el.getClientRects().length) continue;
    const choice = el.type === 'radio' || el.type === 'checkbox';
    // A choice of several is one field. A required radio wants one of its group; a required checkbox wants itself
    // ticked ("I agree"), whatever others share its name, so it is missing on its own.
    const key = choice && el.name ? `choice:${el.name}` : el;
    const was = fields.get(key);
    const answered = choice ? el.checked : String(el.value ?? '').trim() !== '';
    const field = was ?? { name: fieldName(el), answered: false, required: false, unticked: [] };
    field.answered ||= answered;
    if (el.type === 'checkbox') {
      if (el.required && !el.checked) field.unticked.push(el.labels?.[0] ? fieldName(el, true) : field.name);
    } else field.required ||= el.required;
    fields.set(key, field);
  }
  const all = [...fields.values()];
  return {
    fields: all.length,
    answered: all.filter((f) => f.answered).length,
    missing: all
      .flatMap((f) => (f.required && !f.answered ? [f.name] : f.unticked))
      // Every one is counted, a field with no name to give it too, so none reads as answered.
      .map((name) => name || 'a field with no label')
      .slice(0, 8)
  };
}

/** What the visitor typed into a form: its text answers and dates and times, long enough to recognise in a request. */
export function answersOf(form) {
  const answers = [];
  for (const el of Element.prototype.querySelectorAll.call(form, 'input, textarea, select')) {
    if (el instanceof HTMLInputElement && !['text', 'email', 'tel', 'url', 'search', 'number', 'date', 'time'].includes(el.type)) continue;
    const value = String(el.value ?? '').trim();
    if (value.length >= 3) answers.push(value);
  }
  return answers.slice(0, 50);
}

/** A body the page cannot read back without waiting (a Blob, a stream, a request's own body). */
const UNREADABLE = Symbol('unreadable');
/** Whether a request carries any of a submission's answers, in its query or its body. */
function carriesAnswers(submit, url, body) {
  if (
    body === UNREADABLE ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof ReadableStream
  )
    return true;
  const decode = (text) => {
    try {
      return decodeURIComponent(text.replace(/\+/g, ' '));
    } catch {
      return text;
    }
  };
  let text = '';
  try {
    const query = new URL(url, document.baseURI).searchParams;
    // A value in the query counts only whole (an answer of "json" is not ?format=json).
    if ([...query.values()].some((v) => submit.answers.includes(v.trim()))) return true;
  } catch {
    // Not an address: nothing in it.
  }
  if (typeof body === 'string') text += '\n' + body + '\n' + decode(body);
  else if (body instanceof URLSearchParams || body instanceof FormData)
    for (const v of body.values()) if (typeof v === 'string') text += '\n' + v;
  return submit.answers.some((a) => text.includes(a));
}

/**
 * The form a send belongs to, or null when it is not a form's. A write to where a form posts is that form's (the form
 * just submitted first, as two forms can share a service's address). Any other request soon after a submission is
 * that form's only when it carries the visitor's answers: a GET to another site with them in its query counts, while
 * the site's own pages and data, and requests that carry nothing the visitor typed, go out as usual.
 *
 * A write to one of the site's own API endpoints (/api/…), which the preview's server runs, reaches that endpoint, so
 * the page gets its real reply (#2828). Only a theme form that says it sends there (data-project-endpoint), just
 * submitted, keeps its practice send and confirmed live test (#1879). A component previewed on its own in Component
 * Studio's canvas reaches those endpoints too, as its GETs there already do, so its code gets the reply it will get
 * on the site (#3039); its other sends still practise, and it is offered no live test. A component only shown in a
 * frame of the editor's own (Insert, the Inspector, a measurement) practises them.
 */
function sendingForm(url, method, body, beacon = false) {
  const write = method !== 'GET' && method !== 'HEAD';
  const to = destinationOf(url);
  // Still counted once the form has left the page or the visitor has moved on: its code may be sending yet.
  const recent = bridge.lastSubmit && Date.now() - bridge.lastSubmit.at < SUBMIT_WINDOW ? bridge.lastSubmit : null;
  // A beacon has no reply for the page to read, and one from a form is still dropped.
  if (write && !beacon && bridge.mode === 'preview' && ownApi(to) && (!window.__siteoriginPreview || bridge.canvasFrame)) {
    const declares = (form) =>
      postsForm(form) && Element.prototype.hasAttribute.call(form, 'data-project-endpoint') && postsTo(form) === to;
    if (recent) return declares(recent.form) ? recent.form : null;
    // With no submission just made, a theme form that sends there still owns the send (its code may have waited).
    return formsOnPage().find(declares) ?? null;
  }
  if (write) {
    if (recent && postsForm(recent.form) && postsHere(recent.form, to)) return recent.form;
    // A Netlify form posts to its page, whatever its action names (the page Netlify shows after a send without JavaScript).
    const posting = to && formsOnPage().find((f) => (isNetlify(f) ? destinationOf(location.href) : postsTo(f)) === to);
    if (posting) return posting;
  } else if (!to || new URL(to).origin === location.origin) return null;
  return recent && carriesAnswers(recent, url, body) ? recent.form : null;
}

/** The confirmed live test this send is, or null: the form and the whole address must be the ones confirmed. */
function liveFor(form, url) {
  const test = bridge.liveTest;
  return bridge.mode === 'preview' &&
    test &&
    test.form === form &&
    test.submitted &&
    !test.void &&
    !test.sent &&
    targetOf(url) === test.target
    ? test
    : null;
}
/** Reports on a live test, with where it went and, when the service passed it on, where it ended up. */
function liveReply(test) {
  test.sent = true;
  return (result, status, redirected) =>
    send('formResult', {
      id: test.id,
      requestId: test.requestId,
      kind: 'live',
      result,
      destination: test.target,
      ...(status ? { status } : {}),
      ...(redirected ? { redirected } : {})
    });
}

/** A practice send's reports, while they still describe the page shown. */
function practiceReports(form) {
  const id = formIdOf(form);
  const epoch = bridge.formEpoch;
  return (result) => epoch === bridge.formEpoch && form.isConnected && send('formResult', { id, kind: 'practice', result });
}

/** The practice reply to a fetch: the form's own code reads it as the service's answer. */
function practise(form, signal) {
  const report = practiceReports(form);
  const result = bridge.practiceResult;
  const aborted = () => signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  if (signal?.aborted) return Promise.reject(aborted());
  report('sending');
  return new Promise((resolve, reject) => {
    const onAbort = () => (clearTimeout(timer), reject(aborted()));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      report(result);
      resolve(
        new Response(JSON.stringify({ ok: result === 'success' }), {
          status: result === 'success' ? 200 : 503,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    }, PRACTICE_DELAY);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Send one real message from a form the author confirmed, with the answers in it now, to the address they were shown.
 * Only a send the form makes while this submission is dispatched can use the confirmation.
 */
export function liveTestForm(id, target, requestId) {
  const reply = (result) => send('formResult', { id, requestId, kind: 'live', result });
  // No live test of a component previewed on its own: it is not a form of the website's.
  const form = bridge.mode === 'preview' && !window.__siteoriginPreview ? formsOnPage().find((f) => formIdOf(f) === id) : null;
  // The form must still be there with the settings the author confirmed (its id changes with them), sending where
  // the author was told it would.
  // Nor hidden since it was confirmed: what it sends would be answers the author could not see.
  if (!form || !target || liveTarget(form) !== target || !formShows(form)) return reply('unavailable');
  const test = { form, id, target, requestId, submitted: false, sent: false };
  bridge.liveTest = test;
  try {
    // The browser checks the answers first; a form that is not valid is never submitted.
    HTMLFormElement.prototype.requestSubmit.call(form);
  } finally {
    bridge.liveTest = null;
  }
  if (!test.submitted) reply('invalid');
  else if (!test.sent) reply('not-sent');
}
