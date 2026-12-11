import type { ComponentDefinition, ProjectState } from '@shared/types';
import { isBinding } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { BUILTIN_FORM_ROUTE, BUILTIN_FORM_RUNTIME_FILE, sendsToBuiltIn, TURNSTILE_PROP } from '@shared/form-contract';
import { holdingMode } from '@shared/site-visibility';
import { allTrees } from '@engine/tree';
import { publishedState } from '@engine/published-state';
import { derived } from './cache';

/**
 * The site's built-in form handler (#5503, shared/form-contract.ts BUILTIN_FORM_ROUTE): on a site with a server whose
 * forms send with it, an endpoint of the website's own that takes each message, checks it (its size, the honeypot, the
 * required fields, Cloudflare Turnstile's token and how often the same visitor sends) and delivers it by email through
 * Resend or to a webhook, as the server's environment says. Plain SvelteKit: nothing of SiteOrigin Builder runs there,
 * and no secret is written into the website: every address and key is read from the environment as a message arrives.
 *
 * Each message says which form it is from, and what that form asks (BUILTIN_SPEC_SOURCE): the handler needs no list
 * of the site's forms, so a form wherever it is placed (a list's rows, an entry's layout, a design, code) sends with it
 * alike. Nothing a sender could gain from lying about is the message's to say: whether a message needs a Turnstile
 * token is the server's (its secret key is set), where messages go is its environment's, and what a message says of its
 * form only heads and labels what is delivered.
 *
 * The forms send to it through a module of the website's runtime that holds its address, "" on a site without it.
 */

/** The endpoint's file. */
export const BUILTIN_FORM_ENDPOINT_FILE = `src/routes${BUILTIN_FORM_ROUTE}/+server.js`;

/** The variables of the server's environment the handler reads, by what each is for. */
export const BUILTIN_FORM_ENV = {
  emailTo: 'SITEORIGIN_FORM_EMAIL_TO',
  emailFrom: 'SITEORIGIN_FORM_EMAIL_FROM',
  resendKey: 'SITEORIGIN_FORM_RESEND_API_KEY',
  webhook: 'SITEORIGIN_FORM_WEBHOOK_URL',
  turnstileSecret: 'SITEORIGIN_TURNSTILE_SECRET_KEY'
} as const;

/** The site's built-in forms, as far as the handler needs them. */
export interface BuiltinForms {
  /**
   * Whether a form anywhere in the state sends with the handler (or may, its service bound from outside): a page, the
   * header and footer, a collection's layouts, a design, whatever decides whether it shows. Counting one that never
   * shows costs a server it didn't need; missing one would leave a form with nowhere to send.
   */
  placed: boolean;
  /** Whether some of them ask for Turnstile's check (or may). */
  someChecked: boolean;
}

/** A placed form's value for a setting: its own, else the schema default. */
function valueOf(def: ComponentDefinition, props: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(def.properties, key) ? (props[key] ?? def.properties[key].default) : undefined;
}

function findBuiltinForms(state: ProjectState): BuiltinForms {
  let placed = false;
  let someChecked = false;
  for (const { tree } of allTrees(state))
    for (const node of Object.values(tree?.nodes ?? {})) {
      if (node?.kind !== 'instance' || !Object.hasOwn(state.components, node.definitionId)) continue;
      const def = state.components[node.definitionId];
      // Any form whose code takes part counts, a theme's own or not: it sends to the handler all the same.
      if (!sendsToBuiltIn(def)) continue;
      const props = (node.props ?? {}) as Record<string, unknown>;
      const provider = valueOf(def, props, 'provider');
      if (provider !== 'builtin' && !isBinding(provider)) continue;
      placed = true;
      const key = valueOf(def, props, TURNSTILE_PROP);
      if (isBinding(key) || (typeof key === 'string' && key.trim())) someChecked = true;
    }
  return { placed, someChecked };
}

/** The site's built-in forms, worked out once per state of a cached run. */
export const builtinForms = (state: ProjectState): BuiltinForms => derived(state, 'builtin-forms', findBuiltinForms);

/**
 * Whether the state places a form that sends with the built-in handler, so a site with a server runs it: the editor's
 * whole project for its preview (drafts too), the published one for the website.
 */
export const placesBuiltinForms = (state: ProjectState): boolean => builtinForms(state).placed;

/**
 * Whether the website as published places a form that sends with the built-in handler, which needs a server to run
 * it: drafts left out, and none while it is Coming soon or in Maintenance, whose holding page has no forms.
 */
export const publishesBuiltinForms = (state: ProjectState): boolean =>
  !holdingMode(state.site) && derived(state, 'builtin-forms-published', (s) => placesBuiltinForms(publishedState(s)));

/** Whether the website runs the built-in handler: a site with a server that places a form sending with it. */
export const servesBuiltinForms = (state: ProjectState): boolean => runsOnNode(state.site) && placesBuiltinForms(state);

/**
 * The variables of the server's environment the handler reads on this site, for whoever runs it to set: the email's
 * and the webhook's (either will do), and Turnstile's secret where a form has the check. None on a site without it.
 */
export function builtinFormEnvNames(state: ProjectState): string[] {
  if (!servesBuiltinForms(state)) return [];
  const E = BUILTIN_FORM_ENV;
  return [E.emailTo, E.emailFrom, E.resendKey, E.webhook, ...(builtinForms(state).someChecked ? [E.turnstileSecret] : [])];
}

/** How a component's code reads the handler's address, however a copy of the form changed the rest of it. */
const READS_ACTION = new RegExp(`/runtime/${BUILTIN_FORM_RUNTIME_FILE.replace('.', '\\.')}['"]`);

/** Whether a component of the site reads the handler's address, so the website needs the module that holds it. */
export const readsBuiltinAction = (state: ProjectState): boolean =>
  Object.values(state.components).some(
    (def) => !!def && def.kind === 'code' && typeof def.source === 'string' && READS_ACTION.test(def.source)
  );

/** The runtime module holding the handler's address: the endpoint, through resolve() for a site under a sub-path, or "". */
export function builtinFormRuntimeJs(serves: boolean): string {
  return serves
    ? `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// Where the site's built-in forms send: the site's own form handler.
import { resolve } from '$app/paths';

export const builtinFormAction = resolve(${JSON.stringify(BUILTIN_FORM_ROUTE)});
`
    : `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// Where the site's built-in forms send: nowhere, as the site has no server to run its form handler.
export const builtinFormAction = '';
`;
}

/**
 * The handler itself, as plain JavaScript that runs on a Node.js server and in Cloudflare's Workers runtime alike: its
 * limits, its checks and its deliveries, ending in `receive(request, url, env, getClientAddress)`, which answers one
 * message. Whatever runs it defines `rootOf(url)`, the full address the site is published at, and passes the
 * environment its variables are read from (BUILTIN_FORM_ENV) with each message.
 */
function builtinFormHandlerJs(): string {
  const E = BUILTIN_FORM_ENV;
  return `/** The largest message, in bytes. */
const MAX_BODY = 65536;
/** How long a message may take, from its arrival to its delivery. */
const DEADLINE = 10000;
/** How many messages one visitor may send in WINDOW milliseconds. */
const LIMIT = 5;
const WINDOW = 60000;
/** How many visitors' counts are kept at once: past it, a new visitor waits until the oldest count runs out. */
const MAX_VISITORS = 4096;
/** The most fields a form may have, and the longest name or label kept. */
const MAX_FIELDS = 100;
const MAX_TEXT = 200;
/** The form's own fields: what it is, the honeypot, Turnstile's token and the page to go to after sending. */
const SPEC = 'form-name';
const HONEYPOT = '_gotcha';
const TOKEN = 'cf-turnstile-response';
const REDIRECT = 'redirect';
const OWN = [SPEC, HONEYPOT, TOKEN, REDIRECT];
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';
const HEADERS = { 'cache-control': 'no-store' };

/** Each visitor's messages in the current window, oldest window first. Counts run out; nothing is kept longer. */
const sent = new Map();

/** Counts a message from \`visitor\`: 0 when it may go, else the seconds until it may. */
function admit(visitor, now) {
	for (const [key, count] of sent) {
		if (now - count.start < WINDOW) break;
		sent.delete(key);
	}
	const count = sent.get(visitor);
	if (count) {
		if (count.n >= LIMIT) return Math.max(1, Math.ceil((count.start + WINDOW - now) / 1000));
		count.n++;
		return 0;
	}
	if (sent.size >= MAX_VISITORS) return Math.max(1, Math.ceil((sent.values().next().value.start + WINDOW - now) / 1000));
	sent.set(visitor, { start: now, n: 1 });
	return 0;
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A page of this site, under the address it is published at, as a full address: null for anything else. */
function onSite(path, url) {
	if (typeof path !== 'string' || !path.startsWith('/')) return null;
	try {
		const to = new URL(path, url.origin);
		const root = rootOf(url);
		return to.origin === url.origin && (to.pathname.startsWith(root.pathname) || to.pathname + '/' === root.pathname) ? to.href : null;
	} catch {
		return null;
	}
}

/** Where a visitor without JavaScript goes back to: the page they sent from, on this site, else its home page. */
function backTo(request, url) {
	try {
		const from = new URL(request.headers.get('referer') ?? '');
		if (from.origin === url.origin) return onSite(from.pathname + from.search, url) ?? rootOf(url).href;
	} catch {
		// No page to go back to.
	}
	return rootOf(url).href;
}

const wantsJson = (request) => (request.headers.get('accept') ?? '').includes('application/json');

/**
 * The answer: JSON for the form's own code, which asks for it, and a short page for a browser that posted the form
 * itself, with the way back.
 */
function answer(request, url, status, result, headers = {}) {
	if (wantsJson(request)) return new Response(JSON.stringify(result), { status, headers: { 'content-type': 'application/json', ...HEADERS, ...headers } });
	const title = result.ok ? 'Message sent' : 'Message not sent';
	const said = result.ok ? 'Thank you. Your message was sent.' : result.error.message;
	const page =
		'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>' +
		title +
		'</title></head><body><main><h1>' +
		title +
		'</h1><p>' +
		escape(said) +
		'</p><p><a href="' +
		escape(backTo(request, url)) +
		'">Go back</a></p></main></body></html>';
	return new Response(page, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...HEADERS, ...headers } });
}

/**
 * A sent message's answer. A browser that posted the form itself goes on to the page of this site the form names as
 * the one after sending (its redirect field), and never anywhere else.
 */
function success(request, url, data) {
	const to = data.getAll(REDIRECT);
	const next = !wantsJson(request) && to.length === 1 ? onSite(to[0], url) : null;
	if (next) return new Response(null, { status: 303, headers: { location: next, ...HEADERS } });
	return answer(request, url, 200, { ok: true });
}

const refuse = (request, url, status, code, message, more = {}, headers = {}) =>
	answer(request, url, status, { ok: false, error: { code, message, ...more } }, headers);

/**
 * The request's body, read no further than MAX_BODY bytes (null when it is longer), and no later than \`signal\` allows.
 * Reading stops without tearing the request down, so the visitor still hears why.
 */
async function body(request, signal) {
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	// Past the deadline the reader is let go, which ends the read waiting on it. A runtime that won't let a reader go
	// while a read waits (Cloudflare's) has the body cancelled instead, which ends the read as if the body had.
	const stop = () => {
		try {
			reader.releaseLock();
		} catch {
			if (signal.aborted) reader.cancel(signal.reason).catch(() => {});
		}
	};
	if (signal.aborted) stop();
	else signal.addEventListener('abort', stop, { once: true });
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (signal.aborted) throw signal.reason;
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BODY) return null;
			chunks.push(value);
		}
	} finally {
		signal.removeEventListener('abort', stop);
		stop();
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.byteLength;
	}
	return all;
}

/** What the form says it is (its form-name field): its name, whether it shows Turnstile's check, and its fields. Null when it can't be read. */
function formOf(values) {
	if (values.length !== 1 || typeof values[0] !== 'string') return null;
	let spec;
	try {
		spec = JSON.parse(values[0]);
	} catch {
		return null;
	}
	if (!spec || typeof spec !== 'object' || !Array.isArray(spec.fields) || spec.fields.length > MAX_FIELDS) return null;
	const fields = [];
	for (const field of spec.fields) {
		if (!Array.isArray(field)) return null;
		const [key, label, type, required] = field;
		if (typeof key !== 'string' || !key || OWN.includes(key) || fields.some((f) => f.key === key)) return null;
		fields.push({
			key,
			label: typeof label === 'string' && label.trim() ? label.trim().slice(0, MAX_TEXT) : key,
			type: typeof type === 'string' ? type.slice(0, 40) : 'text',
			required: required === true
		});
	}
	return { name: typeof spec.name === 'string' ? spec.name.trim().slice(0, MAX_TEXT) : '', checked: spec.checked === true, fields };
}

/** An address a webhook may be at: https://, or http:// on this computer, with no user name or password in it. */
function webhookAddress(value) {
	try {
		const url = new URL(value);
		if (url.username || url.password) return null;
		return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ? url.href : null;
	} catch {
		return null;
	}
}

/** A single email address, near enough to give as the one to reply to. */
function emailAddress(value) {
	const at = value.indexOf('@');
	return at > 0 && at === value.lastIndexOf('@') && at < value.length - 1 && !/[\\s<>,;]/.test(value) ? value : undefined;
}

/** The message as text: each answer under its field's label. */
const messageText = (form, answers) =>
	'New message from the ' +
	(form.name ? '“' + form.name + '” form' : 'form') +
	' on your website.\\n\\n' +
	answers.map((a) => a.label + ':\\n' + a.values.join(', ')).join('\\n\\n') +
	'\\n';

/** Whether a delivery was taken: said in the server's log by where it went and how it answered, never by what was in it. */
async function delivered(channel, send) {
	try {
		const response = await send();
		// Only the status is needed: the rest is let go, so the connection is free again.
		response.body?.cancel().catch(() => {});
		if (response.ok) return true;
		console.error('The form handler could not deliver a message by ' + channel + ': it answered ' + response.status + '.');
	} catch {
		console.error('The form handler could not deliver a message by ' + channel + ': it could not be reached in time.');
	}
	return false;
}

/** Sends the message by email through Resend. */
function email(env, form, answers, signal) {
	const replyTo = answers.find((a) => a.type === 'email' && a.values.length === 1 && emailAddress(a.values[0]));
	return fetch(RESEND, {
		method: 'POST',
		headers: { authorization: 'Bearer ' + env.${E.resendKey}, 'content-type': 'application/json' },
		body: JSON.stringify({
			from: env.${E.emailFrom},
			to: env.${E.emailTo}
				.split(',')
				.map((to) => to.trim())
				.filter(Boolean),
			subject: 'New message from ' + (form.name ? 'the “' + form.name + '” form' : 'your website'),
			text: messageText(form, answers),
			...(replyTo ? { reply_to: replyTo.values[0] } : {})
		}),
		redirect: 'manual',
		signal
	});
}

/** Posts the message to the webhook, as JSON: each answer's values as a list, and as one line. */
function webhook(address, form, answers, signal) {
	return fetch(address, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			form: form.name,
			sentAt: new Date().toISOString(),
			fields: answers.map((a) => ({ key: a.key, label: a.label, values: a.values, value: a.values.join(', ') }))
		}),
		redirect: 'manual',
		signal
	});
}

/** What Turnstile says of the token: 'pass', 'fail', or 'unknown' when it could not be asked or could not answer. */
async function challenge(env, token, visitor, signal) {
	try {
		const form = new URLSearchParams({ secret: env.${E.turnstileSecret}, response: token });
		if (visitor !== 'unknown') form.set('remoteip', visitor);
		const response = await fetch(SITEVERIFY, { method: 'POST', body: form, signal });
		if (!response.ok) {
			response.body?.cancel().catch(() => {});
			return 'unknown';
		}
		const result = await response.json();
		if (result?.success === true) return 'pass';
		// Cloudflare's own failure says nothing of the visitor.
		return Array.isArray(result?.['error-codes']) && result['error-codes'].includes('internal-error') ? 'unknown' : 'fail';
	} catch {
		return 'unknown';
	}
}

async function receive(request, url, env, getClientAddress) {
	const type = (request.headers.get('content-type') ?? '').toLowerCase();
	if (!type.startsWith('multipart/form-data') && !type.startsWith('application/x-www-form-urlencoded'))
		return refuse(request, url, 415, 'unsupported', 'Send the form’s answers as a form.');
	if (Number(request.headers.get('content-length')) > MAX_BODY) return refuse(request, url, 413, 'too_large', 'The message is too long to send.');
	const signal = AbortSignal.timeout(DEADLINE);
	let data;
	try {
		const bytes = await body(request, signal);
		if (!bytes) return refuse(request, url, 413, 'too_large', 'The message is too long to send.');
		data = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type') } }).formData();
	} catch {
		return refuse(request, url, 400, 'unreadable', 'The message could not be read. Try sending it again.');
	}
	const form = formOf(data.getAll(SPEC));
	if (!form) return refuse(request, url, 400, 'unknown_form', 'The message did not say which form it is from. Reload the page and send it again.');
	// Bots fill in every field; people never see this one. The message is dropped, and the sender told nothing.
	if (data.getAll(HONEYPOT).some((value) => value !== '')) return success(request, url, data);
	if ([...data.values()].some((value) => typeof value !== 'string')) return refuse(request, url, 415, 'files', 'This form can’t send files.');
	// A question with several answers is a group of checkboxes; any other field has one.
	if (form.fields.some((f) => f.type !== 'checkboxes' && data.getAll(f.key).length > 1))
		return refuse(request, url, 400, 'unreadable', 'The message could not be read. Try sending it again.');
	const missing = form.fields.filter((f) => f.required && !data.getAll(f.key).some((value) => value.trim())).map((f) => f.key);
	if (missing.length) return refuse(request, url, 422, 'required_fields', 'Fill in the required fields.', { fields: missing });
	// Only a message that would be sent counts against its visitor, so what is refused or dropped above (a bot's
	// included) never uses up anyone's messages: behind a proxy that hides who sends, every visitor shares one count.
	let visitor = 'unknown';
	try {
		visitor = getClientAddress() || 'unknown';
	} catch {
		// The server can't say who is sending: every such visitor shares one count.
	}
	const wait = admit(visitor, Date.now());
	if (wait) return refuse(request, url, 429, 'too_many', 'Too many messages were sent from here. Try again in a minute.', {}, { 'retry-after': String(wait) });
	const mail = !!(env.${E.emailTo} && env.${E.emailFrom} && env.${E.resendKey});
	const hookAt = env.${E.webhook} ? webhookAddress(env.${E.webhook}) : null;
	// The server's secret says the site takes messages that pass Turnstile's check alone: what a message says of its
	// own form can't loosen that. A form that shows the check, on a server without the secret, can't be checked.
	const checked = !!env.${E.turnstileSecret};
	if ((!mail && !hookAt) || (form.checked && !checked)) {
		console.error(
			'The form handler has nowhere to deliver messages: set ${E.emailTo}, ${E.emailFrom} and ${E.resendKey}, or ${E.webhook} (an https:// address), and for a form with Turnstile’s check ${E.turnstileSecret}, where the site runs.'
		);
		return refuse(request, url, 503, 'not_configured', 'The site can’t take messages yet. Try again later.');
	}
	if (checked) {
		const tokens = data.getAll(TOKEN);
		const said = tokens.length === 1 && tokens[0] && tokens[0].length <= 2048 ? await challenge(env, tokens[0], visitor, signal) : 'fail';
		if (said === 'unknown') return refuse(request, url, 503, 'challenge_unavailable', 'The check that you are not a robot could not be made. Try again later.');
		if (said !== 'pass') return refuse(request, url, 403, 'challenge', 'The check that you are not a robot did not pass. Try it again.');
	}
	const answers = form.fields.flatMap((f) => {
		const values = data.getAll(f.key).filter((value) => value !== '');
		return values.length ? [{ key: f.key, label: f.label, type: f.type, values }] : [];
	});
	// Taken by either is sent: sending again would only repeat it there.
	const taken = await Promise.all([
		...(mail ? [delivered('email', () => email(env, form, answers, signal))] : []),
		...(hookAt ? [delivered('webhook', () => webhook(hookAt, form, answers, signal))] : [])
	]);
	if (!taken.some(Boolean)) return refuse(request, url, 502, 'delivery_failed', 'The message could not be sent. Try again later.');
	return success(request, url, data);
}
`;
}

/**
 * The comment at the top of each file that runs the handler: what it does, and the variables it reads, as `where` says
 * they are set, then `after`.
 */
function handlerComment(where: string, after: string): string {
  const E = BUILTIN_FORM_ENV;
  return `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// The site's built-in form handler: takes a message from one of the site's built-in forms, checks it, and delivers it
// by email through Resend, or to a webhook, as ${where}
//
//   ${E.emailTo}          where each message is emailed (several addresses separated by commas)
//   ${E.emailFrom}        who it is from: an address at a domain verified at Resend
//   ${E.resendKey}    a Resend API key that can send email
//   ${E.webhook}       or (and) an https:// address each message is posted to, as JSON
//   ${E.turnstileSecret}   Cloudflare Turnstile's secret key: once it is set, every message needs Turnstile's
//                                     token, so every built-in form of the site needs the check
//
${after}`;
}

/** The handler's endpoint. */
export function builtinFormEndpointJs(): string {
  return `${handlerComment(
    "this server's environment says. Set these where the site runs:",
    "// Behind a proxy, a Node.js server needs to know the visitor's address to limit how often each visitor sends: see\n// ADDRESS_HEADER in SvelteKit's adapter-node documentation.\n"
  )}import { env } from '$env/dynamic/private';
import { resolve } from '$app/paths';

export const prerender = false;
export const trailingSlash = 'never';

/**
 * The address the site is published at, as a full address: resolve() may give it relative to the page asked for, as
 * SvelteKit does with relative paths, so it is read from the request's own address.
 */
const rootOf = (url) => new URL(resolve('/'), url);

${builtinFormHandlerJs()}
export function POST({ request, url, getClientAddress }) {
	return receive(request, url, env, getClientAddress);
}
`;
}

/**
 * Cloudflare Pages (#5509): a static website there runs the handler as its `_worker.js` (Pages' advanced mode), which
 * Pages runs in place of the files for the addresses its `_routes.json` names, and never serves. Publishing to a Pages
 * project, or exporting a static website for one, writes them (main/pages-form-worker.ts) while the website places a
 * built-in form. Its variables are the Pages project's, set in its settings at Cloudflare. With Password protected on,
 * the password check is the worker instead (main/password-gate-worker.ts), with the handler inside it, past the check.
 */

/** The first line of the worker written for a static website's built-in forms alone: how a publish knows it. */
export const PAGES_FORM_WORKER_NOTE =
  "// Written by SiteOrigin Builder: the site's built-in forms send to this worker on Cloudflare Pages.\n";

/** Whether `text` is a worker written for a static website's built-in forms (pagesFormWorkerJs). */
export const isPagesFormWorker = (text: string): boolean => text.startsWith(PAGES_FORM_WORKER_NOTE);

/** The handler's address on a website published under `base` ("" or "/sub"). */
export const builtinFormPath = (base: string): string => `${base}${BUILTIN_FORM_ROUTE}`;

/**
 * The handler as a part of a Cloudflare Pages worker, for a website published under `base`: `FORM_PATH`, its address,
 * and `formRoute(request, env)`, which answers a request for it. Kept in a scope of its own, so nothing in it meets a
 * name of the module it goes in. Only POST is taken, and only from the site's own pages, as SvelteKit's own check
 * takes a form's message on a server. Each visitor is told apart by the address Cloudflare says they connect from.
 */
export function pagesFormRouteJs(base: string): string {
  return `${handlerComment(
    "the Pages project's variables and secrets say. Set these in the project's settings at Cloudflare, under Variables and Secrets:",
    '// How often each visitor sends is counted by each copy of this worker Cloudflare runs, for as long as it runs.\n'
  )}const FORM_PATH = ${JSON.stringify(builtinFormPath(base))};
const formRoute = (() => {
const rootOf = (url) => new URL(${JSON.stringify(`${base}/`)}, url);

${builtinFormHandlerJs()}
return async (request, env) => {
	if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } });
	const url = new URL(request.url);
	if (request.headers.get('origin') !== url.origin)
		return new Response('Cross-site POST form submissions are forbidden', { status: 403, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
	return receive(request, url, env, () => request.headers.get('cf-connecting-ip') ?? '');
};
})();
`;
}

/** A static website's `_worker.js` for its built-in forms alone: the handler at its address, the files at every other. */
export function pagesFormWorkerJs(base: string): string {
  return `${PAGES_FORM_WORKER_NOTE}${pagesFormRouteJs(base)}
export default {
	fetch(request, env) {
		return new URL(request.url).pathname === FORM_PATH ? formRoute(request, env) : env.ASSETS.fetch(request);
	}
};
`;
}

/**
 * The `_routes.json` beside it: Pages runs the worker for the handler's address alone, so every page and file is sent
 * as it is, without counting against the account's Workers requests.
 */
export const pagesFormRoutesJson = (base: string): string =>
  `${JSON.stringify({ version: 1, include: [builtinFormPath(base)], exclude: [] }, null, 2)}\n`;

/**
 * Whether `text` is the `_routes.json` pagesFormRoutesJson writes, for some base path: the handler's address, and
 * nothing else.
 */
export function isPagesFormRoutes(text: string): boolean {
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const { version, include, exclude, ...rest } = v as Record<string, unknown>;
    if (version !== 1 || Object.keys(rest).length || !Array.isArray(exclude) || exclude.length) return false;
    if (!Array.isArray(include) || include.length !== 1 || typeof include[0] !== 'string') return false;
    const path = include[0];
    const base = path.slice(0, -BUILTIN_FORM_ROUTE.length);
    return path.endsWith(BUILTIN_FORM_ROUTE) && text === pagesFormRoutesJson(base) && (base === '' || /^(\/[^/*:\s]+)+$/.test(base));
  } catch {
    return false;
  }
}

/**
 * Whether `routes` is the `_routes.json` pagesFormRoutesJson writes beside the handler in `worker`: its own address
 * alone, not another site's or a sub-path the handler doesn't answer at.
 */
export function pagesFormRoutesFit(worker: string, routes: string): boolean {
  if (!isPagesFormRoutes(routes)) return false;
  const [path] = (JSON.parse(routes) as { include: string[] }).include;
  return worker.includes(`\nconst FORM_PATH = ${JSON.stringify(path)};\n`);
}

/** Whether a Pages password check (main/password-gate-worker.ts) was built with the form handler in it (#5509). */
export const pagesGateRunsForms = (worker: string): boolean =>
  worker.includes('url.pathname === FORM_PATH ? formRoute(request, env) :') &&
  /\nconst FORM_PATH = "[^"\n]*";\n/.test(worker) &&
  worker.includes('\nconst formRoute = (() => {');

/**
 * What a static website's Pages project needs set for its built-in forms (#5509), as its publish or export says: the
 * handler's variables, the Turnstile secret's only where a form has the check (or may).
 */
export function pagesFormNote(state: ProjectState): string {
  const E = BUILTIN_FORM_ENV;
  const checked = builtinForms(state).someChecked ? `, and ${E.turnstileSecret} for Cloudflare Turnstile’s check` : '';
  return `The site’s forms send to its own form handler on Cloudflare Pages. In the Pages project’s settings at Cloudflare, under Variables and Secrets, set ${E.emailTo}, ${E.emailFrom} and ${E.resendKey} to email each message through Resend, or ${E.webhook} to send it to a webhook${checked}.`;
}
