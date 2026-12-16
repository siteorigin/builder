import { mediaCueMarkup } from './media-cue';
import { isBinding, type ComponentDefinition, type ProjectState } from '@shared/types';
import {
  CALCOM_CODE,
  CALCOM_FRAME_ORIGIN,
  CALCOM_LOADER,
  CALCOM_MENTION,
  CALCOM_NAME,
  CALCOM_RESERVED,
  CALCOM_SCRIPTS,
  CALCOM_TOKEN,
  EMBED_ALLOW,
  EMBED_SANDBOX,
  EMBED_SANDBOX_OWN_SITE,
  isEmbedContract,
  parseEmbedUrl,
  passesProps,
  type EmbedSource
} from '@shared/embed';
import { BOOKING_PRESETS, type BookingPreset } from '@shared/booking-presets';
import { CONSENT_PURPOSE_ATTRS, asksConsent } from '@shared/integrations';
import { siteWidgets } from '@engine/widgets';
import { allTrees } from '@engine/tree';
import { defFile } from '@shared/component-paths';
import { derived } from './cache';
import { CONSENT_CHOICE_EVENT } from './turnstile';

/**
 * The embedded content frame written into a site that shows one: a small Svelte helper and the address reader it
 * uses. Both are plain, portable source. The reader is the site's copy of src/shared/embed.ts (tests keep the two in
 * step). The editor's variant never loads the content: the editor's preview frames nothing but the project and the
 * players and maps the builder writes itself, so it shows where the content comes from instead, and the author why
 * an embed shows nothing yet, a note visitors never get.
 *
 * A third-party widget (#5511) is shown by the same frame: the reader knows the widget snippets the author placed
 * (engine/widgets.ts), each as the editor's reader checked it, and the frame builds the widget's markup and adds its
 * scripts itself, once the visitor lets it: on a site that asks for consent, after they accept, and unless the placement
 * loads it at once, after they press Show. The editor's variant never runs a widget: it says where its scripts load from.
 *
 * A booking calendar (#5769, shared/booking-presets.ts) is framed content like any other, read by both readers from the
 * same list of services, and waits for the visitor's yes as a widget does on a site that asks for consent.
 */

export const EMBED_HELPER_FILE = 'embed.js';
export const EMBED_FRAME_FILE = 'EmbedFrame.svelte';

/** The site's widgets as plain entries, which the cache compares field for field (a Map is only ever itself). */
const widgetEntries = (state: ProjectState): Array<[string, EmbedSource]> => [...siteWidgets(state)];
/** The site's widgets, by their code (engine/widgets.ts), worked out once per state. */
export const placedWidgets = (state: ProjectState): Map<string, EmbedSource> => new Map(derived(state, 'widgets', widgetEntries));

/**
 * The sites the site's booking calendars load from (#5769), each once, in a fixed order: what a site that asks for
 * consent holds back until the visitor's yes (generator/privacy-consent.ts). Each embed's own address, and each embed
 * design's default, that a booking service in `presets` recognises counts by its frame's site. An address only known
 * where the page renders (one bound to data, one a design's own code hands its frame, or anything code written in the
 * project shows) could be any service's, so it counts every service's sites: the site then asks for each of them, never
 * shows one unasked.
 */
export function bookingHosts(state: ProjectState, presets: readonly BookingPreset[] = BOOKING_PRESETS): string[] {
  if (!presets.length) return [];
  const hosts = new Set<string>();
  let unknown = false;
  const add = (value: unknown) => {
    if (isBinding(value)) {
      unknown = true;
      return;
    }
    const source = parseEmbedUrl(value, presets);
    if (source?.booking) hosts.add(new URL(source.src).hostname.replace(/^www\./, ''));
  };
  const components = state.components ?? {};
  // The theme's embed, or a copy that still hands its url to the frame, shows what its placements say.
  const passesUrl = (def: ComponentDefinition) =>
    isEmbedContract(def.componentId) || (isEmbedContract(def.provenance?.componentId) && passesProps(def.source, 'EmbedFrame', ['url']));
  // The files of the designs that show the frame, by the name a code component imports one by.
  const embedFiles = Object.values(components)
    .filter((d) => d && (passesUrl(d) || showsEmbed(d)))
    .map((d) => `/${defFile(d).split('/').pop()}`);
  for (const def of Object.values(components)) {
    if (!def) continue;
    if (passesUrl(def)) add(def.properties?.url?.default);
    // The theme's own embed shows what its placements say.
    if (isEmbedContract(def.componentId) || def.kind !== 'code') continue;
    const source = typeof def.source === 'string' ? def.source : '';
    // Code written in the project (Developer mode) can reach the frame any way it likes, through a module of its own,
    // say, so whatever it shows could be a calendar.
    if (def.owner === 'project' && !def.provenance) unknown = true;
    // A copy of a theme's design whose code shows the frame other than to hand it its own address, or places a design
    // that shows it, hands it an address of its own.
    else if ((!passesUrl(def) && showsEmbed(def)) || embedFiles.some((f) => source.includes(f))) unknown = true;
  }
  if (!unknown)
    for (const { tree } of allTrees(state))
      for (const n of Object.values(tree.nodes ?? {})) {
        if (n.kind !== 'instance' || !n.props || !Object.hasOwn(n.props, 'url')) continue;
        const def = Object.hasOwn(components, n.definitionId) ? components[n.definitionId] : undefined;
        if (def && passesUrl(def)) add(n.props.url);
      }
  if (unknown) for (const p of presets) for (const h of p.hosts) hosts.add(h);
  return [...hosts].sort();
}

/** The sites the site's booking calendars load from (bookingHosts), worked out once per state. */
export const siteBookingHosts = (state: ProjectState): string[] => derived(state, 'bookingHosts', bookingHosts);

/**
 * The address reader, as the site runs it. Mirrors parseEmbedUrl and embedFrameStyle in src/shared/embed.ts: for a
 * widget, it knows only the `widgets` given, as the editor's reader read them, and whether the site `asks` visitors for
 * consent before a widget's scripts run or a booking calendar loads. It knows the booking services in `presets`, as the
 * editor's reader does.
 */
export function embedJs(
  widgets: ReadonlyMap<string, EmbedSource> = new Map(),
  asks = false,
  presets: readonly BookingPreset[] = BOOKING_PRESETS
): string {
  const known = Object.fromEntries([...widgets].map(([code, source]) => [code, source]));
  const bookings = presets.map((p) => ({ id: p.id, hosts: [...p.hosts] }));
  return String.raw`// Generated by SiteOrigin Studio. Do not edit: changes are overwritten.
// Reads the address of embedded content, or the one <iframe> of pasted embed code, and nothing else of it; or a
// widget the site's author placed, as SiteOrigin Studio checked it.

const MAX_PASTE = 4096;
const MAX_URL = 2048;
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
const IFRAME_OPEN = /^<iframe(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>${'`'}]+)))?/g;
const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', sol: '/', colon: ':', quest: '?', equals: '=', num: '#', percnt: '%', plus: '+', comma: ',', period: '.', semi: ';', excl: '!', lpar: '(', rpar: ')', lowbar: '_' };
const SIZES = { '16:9': '16 / 9', '4:3': '4 / 3', '1:1': '1 / 1', fixed: null };
const HEIGHT = { min: 100, max: 1600, default: 480 };

/** What the frame may do: its own script and storage, its forms, and windows of its own; never the page around it. */
export const EMBED_SANDBOX = '${EMBED_SANDBOX}';
/** The same for content from the page's own site, without the site's origin, so it cannot reach the page. */
export const EMBED_SANDBOX_OWN_SITE = '${EMBED_SANDBOX_OWN_SITE}';
export const EMBED_ALLOW = '${EMBED_ALLOW}';
/** Whether a widget's scripts, and a booking calendar, wait for the visitor to accept the site's optional services. */
export const EMBEDS_ASK = ${asks};

/** The widgets the site's author placed, by their code: the markup the frame builds, and the scripts it adds. */
const WIDGETS = ${JSON.stringify(known, null, '	')};

/** The booking services the site recognises, each by the sites its pages are served from. */
const BOOKINGS = ${JSON.stringify(bookings)};

function decode(s) {
	return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name) => {
		if (name[0] === '#') {
			const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
	});
}

/** Calendly's inline widget names its scheduling page: that page is framed, and none of the widget's script is run. */
const COMMENT_OR_QUOTED = /<!--[\s\S]*?-->|("[^"]*"|'[^']*')/g;
const ANY_TAG = /<([a-z][a-z0-9-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const CALENDLY_SNIPPET = /^<div(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>\s*<\/div\s*>(?:\s*<script(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>\s*<\/script\s*>)?$/i;
const CALENDLY_SCRIPT = /^(?:https:)?\/\/assets\.calendly\.com\/assets\/external\/widget\.js$/;
const CALENDLY_RESERVED = new Set(('about app assets blog careers compare customers dashboard developers enterprise event_types features help integrations ' +
	'legal log-in login logout password pricing privacy resources scheduling security sign-up signup solutions terms users').split(' '));
const CALENDLY_SEGMENT = /^[A-Za-z0-9_.~-]+$/;
const CALENDLY_TIME = /^\d{4}-\d{2}-\d{2}T[0-9A-Za-z:%+.-]+$/;
const CALENDLY_FLAGS = ['hide_event_type_details', 'hide_gdpr_banner'];
const CALENDLY_COLORS = ['background_color', 'text_color', 'primary_color'];

function attributeValues(raw, name) {
	return [...raw.matchAll(ATTRIBUTE)].filter((m) => m[1].toLowerCase() === name).map((m) => decode(m[2] ?? m[3] ?? m[4] ?? '').trim());
}

function isCalendlyBox(attrs) {
	return attributeValues(attrs, 'class').some((c) => c.split(/\s+/).includes('calendly-inline-widget'));
}

function fromCalendly(src) {
	try {
		return new URL(src, 'https://unnamed.invalid').hostname.replace(/\.$/, '') === 'assets.calendly.com';
	} catch {
		return false;
	}
}

/** The widget's address, undefined for code of Calendly's that can't be read, or null for code that is none of its. */
function calendlySnippet(raw) {
	if (!raw.trim().startsWith('<')) return null;
	const code = raw.replace(COMMENT_OR_QUOTED, (_, quoted) => quoted ?? '').trim();
	const calendly = [...code.matchAll(ANY_TAG)].some(
		([, tag, attrs]) => isCalendlyBox(attrs) || (tag.toLowerCase() === 'script' && attributeValues(attrs, 'src').some(fromCalendly))
	);
	if (!calendly) return null;
	const shape = CALENDLY_SNIPPET.exec(code);
	if (!shape) return undefined;
	const [, box, script] = shape;
	const urls = attributeValues(box, 'data-url');
	const scripts = script === undefined ? null : attributeValues(script, 'src');
	if (!isCalendlyBox(box) || urls.length !== 1 || !urls[0] || (scripts && (scripts.length !== 1 || !CALENDLY_SCRIPT.test(scripts[0])))) return undefined;
	return urls[0];
}

function calendlyQuery(search) {
	const kept = [];
	const settings = new Map();
	for (const piece of search.slice(1).split('&')) {
		if (!piece) continue;
		const [entry] = new URLSearchParams('&' + piece);
		const [key, value] = entry ?? ['', ''];
		if (key === 'embed_domain' || key === 'embed_type') continue;
		if (CALENDLY_FLAGS.includes(key) || CALENDLY_COLORS.includes(key)) settings.set(key, [...(settings.get(key) ?? []), value]);
		else kept.push(piece);
	}
	for (const key of [...CALENDLY_FLAGS, ...CALENDLY_COLORS]) {
		const values = (settings.get(key) ?? []).map((v) => {
			if (CALENDLY_FLAGS.includes(key)) return v === '1' ? v : null;
			const hex = v.trim().replace(/^#/, '').toLowerCase();
			return /^[0-9a-f]{6}$/.test(hex) ? hex : null;
		});
		if (values[0] && values.every((v) => v === values[0])) kept.push(key + '=' + values[0]);
	}
	return kept.length ? '?' + kept.join('&') : '';
}

/** A Calendly scheduling link's frame address; null for another page of Calendly's, undefined for another site's. */
function calendlyAddress(u) {
	if (!/(?:^|\.)calendly\.com$/.test(u.hostname)) return undefined;
	if (u.hostname !== 'calendly.com' && u.hostname !== 'www.calendly.com') return null;
	const parts = u.pathname.replace(/^\/|\/$/g, '').split('/');
	const first = parts[0].toLowerCase();
	const timed = first !== 'd' && parts.length === 3 && CALENDLY_TIME.test(parts[2]);
	const names = timed ? parts.slice(0, 2) : parts;
	if (first === 'd' ? names.length < 2 || names.length > 3 : names.length > 2 || CALENDLY_RESERVED.has(first)) return null;
	if (!names.every((p) => CALENDLY_SEGMENT.test(p))) return null;
	return 'https://calendly.com/' + parts.join('/') + calendlyQuery(u.search);
}

/** Cal.com's inline embed names its booking page (#5782): that page is framed, and none of the embed's script is run. */
const CALCOM_HOSTS = ['cal.com', 'www.cal.com', 'app.cal.com'];
export const CALCOM_FRAME_ORIGIN = '${CALCOM_FRAME_ORIGIN}';
const CALCOM_SETTINGS = ['theme', 'layout', 'hideEventTypeDetails'];
const CALCOM_VALUES = { theme: ['auto', 'light', 'dark'], layout: ['month_view', 'week_view', 'column_view'], hideEventTypeDetails: ['true'] };
const CALCOM_RESERVED = new Set(${JSON.stringify(CALCOM_RESERVED)});
const CALCOM_NAME = /${CALCOM_NAME.source}/u;
const CALCOM_CODE = /${CALCOM_CODE.source}/i;
const CALCOM_SCRIPTS = /${CALCOM_SCRIPTS.source}/gi;
const CALCOM_MENTION = /${CALCOM_MENTION.source}/;
/** The loaders Cal.com's code starts with: compared as text, token for token, and never run. */
const CALCOM_LOADER = new RegExp(${JSON.stringify(CALCOM_LOADER)});
const CALCOM_TOKEN = /${CALCOM_TOKEN.source}/y;
const JS_ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', "'": "'", '\\': '\\', '/': '/' };
const calcomName = (name) => CALCOM_NAME.test(name) && name !== '.' && name !== '..';
function calcomSegment(segment) {
	if (/%[0-7]/.test(segment)) return false;
	try {
		return calcomName(decodeURIComponent(segment));
	} catch {
		return false;
	}
}

function calcomQuery(search) {
	const values = new Map();
	for (const piece of search.slice(1).split('&')) {
		if (!piece) continue;
		const [entry] = new URLSearchParams('&' + piece);
		const [key, value] = entry ?? ['', ''];
		if (CALCOM_SETTINGS.includes(key)) values.set(key, [...(values.get(key) ?? []), value]);
	}
	const kept = [];
	for (const key of CALCOM_SETTINGS) {
		const seen = values.get(key) ?? [];
		if (seen[0] && CALCOM_VALUES[key].includes(seen[0]) && seen.every((v) => v === seen[0])) kept.push(key + '=' + seen[0]);
	}
	return kept.length ? '?' + kept.join('&') : '';
}

/** A Cal.com booking link's stored address, on app.cal.com; null for another page of Cal.com's, undefined for another site's. */
function calcomAddress(u) {
	if (!/(?:^|\.)cal\.com$/.test(u.hostname)) return undefined;
	if (!CALCOM_HOSTS.includes(u.hostname)) return null;
	const parts = u.pathname.replace(/^\/|\/$/g, '').split('/');
	const team = parts[0] === 'team';
	// Cal.com's frame is marked so by its script, or has a name too many: an event may be called "embed".
	const framed = u.searchParams.has('embed') || u.searchParams.has('embedType') || parts.length > (team ? 3 : 2);
	if (parts.length > 1 && parts[parts.length - 1] === 'embed' && framed) parts.pop();
	const names = team ? parts.slice(1) : parts;
	if (names.length < 1 || names.length > 2 || (!team && CALCOM_RESERVED.has(parts[0].toLowerCase()))) return null;
	if (!names.every(calcomSegment)) return null;
	return 'https://app.cal.com/' + parts.join('/') + calcomQuery(u.search);
}

function jsString(quoted) {
	let ok = true;
	const text = quoted.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, e) => {
		if (e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
		if (Object.hasOwn(JS_ESCAPES, e)) return JS_ESCAPES[e];
		ok = false;
		return '';
	});
	return ok ? text : null;
}

/** The calls of Cal.com's code after its loader, each with its namespace and its literal arguments, or null. */
function calcomCalls(code) {
	const tokens = [];
	for (let at = 0; code.slice(at).trim(); ) {
		CALCOM_TOKEN.lastIndex = at;
		const m = CALCOM_TOKEN.exec(code);
		if (!m) return null;
		at = CALCOM_TOKEN.lastIndex;
		if (m[1] === undefined) tokens.push(m[2] !== undefined ? ['id', m[2]] : m[3] !== undefined ? ['n', m[3]] : ['p', m[4]]);
		else {
			const text = jsString(m[1]);
			if (text === null) return null;
			tokens.push(['s', text]);
		}
	}
	let i = 0;
	const peek = (kind, text) => i < tokens.length && tokens[i][0] === kind && (text === undefined || tokens[i][1] === text);
	const take = (kind, text) => (peek(kind, text) ? tokens[i++][1] : null);
	const list = (close, item) => {
		while (take('p', close) === null) {
			if (!item() || (take('p', ',') === null && !peek('p', close))) return false;
		}
		return true;
	};
	const value = (depth) => {
		if (depth > 8 || i >= tokens.length) return null;
		const [kind, text] = tokens[i];
		if (kind === 's') return (i++, { v: text });
		if (kind === 'n') return (i++, { v: Number(text) });
		if (kind === 'id') return text === 'true' || text === 'false' || text === 'null' ? (i++, { v: text === 'null' ? null : text === 'true' }) : null;
		if (take('p', '[') !== null) {
			const items = [];
			return list(']', () => {
				const item = value(depth + 1);
				return !!item && (items.push(item.v), true);
			}) ? { v: items } : null;
		}
		if (take('p', '{') !== null) {
			const entries = new Map();
			return list('}', () => {
				const key = take('id') ?? take('s');
				if (key === null || entries.has(key) || take('p', ':') === null) return false;
				const item = value(depth + 1);
				return !!item && (entries.set(key, item.v), true);
			}) ? { v: entries } : null;
		}
		return null;
	};
	const calls = [];
	while (i < tokens.length) {
		if (take('p', ';') !== null) continue;
		if (take('id', 'Cal') === null) return null;
		let ns = null;
		if (take('p', '.') !== null) {
			if (take('id', 'ns') === null) return null;
			ns = take('p', '.') !== null ? take('id') : take('p', '[') !== null ? take('s') : null;
			if (ns === null || (tokens[i - 1][0] === 's' && take('p', ']') === null)) return null;
		}
		if (take('p', '(') === null) return null;
		const args = [];
		if (!list(')', () => {
			const arg = value(0);
			return !!arg && (args.push(arg.v), true);
		})) return null;
		calls.push({ ns, args });
	}
	return calls;
}

function calcomSettingsOf(from, into) {
	for (const key of CALCOM_SETTINGS) {
		const v = from.get(key);
		const text = typeof v === 'boolean' ? String(v) : v;
		if (typeof text === 'string' && CALCOM_VALUES[key].includes(text)) into.set(key, text);
		else if (key === 'hideEventTypeDetails' && text === 'false') into.set(key, '');
	}
}

function calcomAttributes(raw, allowed) {
	const out = new Map();
	for (const m of raw.matchAll(ATTRIBUTE)) {
		const name = m[1].toLowerCase();
		if (!allowed.includes(name) || out.has(name)) return null;
		out.set(name, decode(m[2] ?? m[3] ?? m[4] ?? '').trim());
	}
	return out;
}

/** The booking link Cal.com's code names, with its settings; undefined for its code that can't be read; null for none of its. */
function calcomSnippet(raw) {
	const code = raw.trim();
	if (!code.startsWith('<') || ![...code.matchAll(CALCOM_SCRIPTS)].some(([, attrs, body]) => CALCOM_MENTION.test(attrs + body))) return null;
	const shape = CALCOM_CODE.exec(code);
	if (!shape) return undefined;
	const [, box, script, body] = shape;
	const boxAttrs = calcomAttributes(box, ['id', 'style', 'class']);
	const scriptAttrs = calcomAttributes(script, ['type']);
	const id = boxAttrs && boxAttrs.get('id');
	if (!id || !scriptAttrs || !['', 'text/javascript'].includes((scriptAttrs.get('type') ?? '').toLowerCase())) return undefined;
	const loader = CALCOM_LOADER.exec(body);
	const calls = calcomCalls(body.slice(loader ? loader[0].length : 0));
	if (!calls || !calls.length) return undefined;
	const [init, ...rest] = calls;
	const named = typeof init.args[1] === 'string';
	const ns = named ? init.args[1] : '';
	const options = init.args[named ? 2 : 1];
	if (init.ns !== null || init.args[0] !== 'init' || init.args.length > (named ? 3 : 2)) return undefined;
	if (options !== undefined) {
		const origin = options instanceof Map ? options.get('origin') : null;
		if (origin !== undefined && (typeof origin !== 'string' || !/^https:\/\/(?:app\.)?cal\.com\/?$/.test(origin))) return undefined;
	}
	let calLink = null;
	const config = new Map();
	const ui = new Map();
	for (const call of rest) {
		const [method, arg, ...extra] = call.args;
		if ((call.ns ?? '') !== ns || extra.length || !(arg instanceof Map)) return undefined;
		if (method === 'ui') calcomSettingsOf(arg, ui);
		else if (method === 'inline' && calLink === null) {
			const link = arg.get('calLink');
			const settings = arg.get('config');
			if (typeof link !== 'string' || arg.get('elementOrSelector') !== '#' + id || (settings !== undefined && !(settings instanceof Map))) return undefined;
			calLink = link;
			if (settings) calcomSettingsOf(settings, config);
		} else return undefined;
	}
	if (calLink === null || !calLink.split('/').every(calcomName)) return undefined;
	for (const [key, value] of ui) {
		if (value) config.set(key, value);
		else config.delete(key);
	}
	const settings = [...config].filter(([, v]) => v).map(([k, v]) => k + '=' + v);
	return 'https://app.cal.com/' + calLink + (settings.length ? '?' + settings.join('&') : '');
}

/**
 * The settings a Cal.com frame takes from the page around it, once it says it is ready: what Cal.com's own
 * Cal("ui", …) would send it. Its theme and layout are in its address too.
 */
export function calcomUi(src) {
	const at = new URL(src).searchParams;
	const ui = {};
	for (const key of CALCOM_SETTINGS) if (at.get(key)) ui[key] = key === 'hideEventTypeDetails' ? true : at.get(key);
	return ui;
}

/**
 * The address the frame asks for. Calendly takes its appearance and cookie settings only from a frame that says which
 * site embeds it, so its address gets that here, never in the link a visitor follows. Cal.com frames its booking page
 * as its embed does, at the page's /embed address with the settings and the namespace this site's frames share.
 */
export function embedFrameAddress(source, domain) {
	if (source.host === 'app.cal.com') {
		const u = new URL(source.src);
		return CALCOM_FRAME_ORIGIN + u.pathname + '/embed?embed=so-embed' + (u.search ? '&' + u.search.slice(1) : '') + '&embedType=inline';
	}
	if (source.host !== 'calendly.com') return source.src;
	return source.src + (source.src.includes('?') ? '&' : '?') + 'embed_domain=' + encodeURIComponent(domain) + '&embed_type=Inline';
}

function pastedAddress(raw) {
	const s = raw.trim();
	if (!s.startsWith('<')) return s;
	const open = IFRAME_OPEN.exec(s);
	if (!open || /<script\b/i.test(s) || (s.match(/<iframe(?=[\s/>])/gi) ?? []).length > 1) return null;
	let src;
	for (const m of open[1].matchAll(ATTRIBUTE)) {
		const name = m[1].toLowerCase();
		if (name === 'srcdoc') return null;
		if (name !== 'src') continue;
		if (src !== undefined) return null;
		src = decode(m[2] ?? m[3] ?? m[4] ?? '');
	}
	return src && src.trim() ? src.trim() : null;
}

/** The content a paste names, as { src, host }, a widget the author placed, or null for anything an embed cannot show. */
export function parseEmbedUrl(raw) {
	if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_PASTE) return null;
	if (Object.hasOwn(WIDGETS, raw.trim())) return WIDGETS[raw.trim()];
	const calendlyCode = calendlySnippet(raw);
	const calcomCode = calendlyCode === null ? calcomSnippet(raw) : null;
	if (calendlyCode === undefined || calcomCode === undefined) return null;
	let s = calendlyCode ?? calcomCode ?? pastedAddress(raw);
	if (s === null || s.length > MAX_URL || CONTROL.test(s) || /[\s\\]/.test(s)) return null;
	if (/^[/.]/.test(s) && !s.startsWith('//')) return null;
	if (s.startsWith('//')) s = 'https:' + s;
	else if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
	let u;
	try {
		u = new URL(s);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:') return null;
	if (u.username || u.password || u.port || !HOSTNAME.test(u.hostname) || /^[\d.]+$/.test(u.hostname)) return null;
	const calendly = calendlyAddress(u);
	if (calendly === null || (calendlyCode !== null && calendly === undefined)) return null;
	const calcom = calcomAddress(u);
	if (calcom === null) return null;
	const src = calendly ?? calcom ?? spotifyEmbed(u);
	if (src === null) return null;
	const source = { src, host: calcom ? 'app.cal.com' : u.hostname.replace(/^www\./, '') };
	const booking = bookingPreset(src);
	if (booking) source.booking = booking;
	if (calcom) source.link = calcom.replace(/\?.*$/, '');
	return source;
}

/** The booking service a frame's address is from, by its site without "www.", or undefined. */
function bookingPreset(src) {
	if (!BOOKINGS.length) return undefined;
	let host;
	try {
		host = new URL(src).hostname.replace(/^www\./, '');
	} catch {
		return undefined;
	}
	const found = BOOKINGS.find((p) => p.hosts.includes(host));
	return found ? found.id : undefined;
}

const SPOTIFY_PAGE = /^\/(?:intl-[a-z]+(?:-[a-z]+)?\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)\/?$/i;
const SPOTIFY_PLAYER = /^\/(?:embed\/(?:track|album|playlist|episode|show|artist)|embed-podcast\/(?:episode|show))\/[A-Za-z0-9]+\/?$/;

/** Spotify lets other sites frame only its players: a track, album, playlist, episode or show page becomes its player. */
function spotifyEmbed(u) {
	if (u.hostname !== 'open.spotify.com' || SPOTIFY_PLAYER.test(u.pathname)) return u.href;
	const page = SPOTIFY_PAGE.exec(u.pathname);
	return page ? 'https://open.spotify.com/embed/' + page[1].toLowerCase() + '/' + page[2] : null;
}

/**
 * The frame's size as the placement chose it: its aspect ratio, or for a fixed size its height in pixels within the
 * allowed range. Custom properties, which a spacer inside the frame reads, so a height or shape set on the frame itself wins.
 */
export function embedFrameStyle(size, height) {
	const ratio = typeof size === 'string' && Object.hasOwn(SIZES, size) ? SIZES[size] : SIZES['16:9'];
	if (ratio) return '--so-embed-ratio: ' + ratio;
	const n = typeof height === 'number' && Number.isFinite(height) ? Math.round(height) : HEIGHT.default;
	return '--so-embed-height: ' + Math.min(HEIGHT.max, Math.max(HEIGHT.min, n)) + 'px';
}
`;
}

/** The reader as this site runs it: its widgets, and whether they wait for consent. */
export const siteEmbedJs = (state: ProjectState): string => embedJs(placedWidgets(state), asksConsent(state.site), BOOKING_PRESETS);

/**
 * The embed helper. With `clickToLoad` (the default) nothing loads from the content's site until the visitor presses
 * Show: the button names the content and the site it comes from, and pressing it adds the sandboxed frame with focus
 * in it. Without it the frame is added as soon as the page runs, loaded lazily. Before then (or without scripts) the
 * frame holds the content's name and nothing to press. A link to the content on its own site
 * shows either way, for a visitor whose browser keeps the frame from working. Visitors get nothing for an empty or
 * unusable address. The editor's variant (`instrument`) never adds the frame: it shows the button's look with a note
 * that the content shows on the published site, and the author why an embed shows nothing yet.
 *
 * A widget (#5511) takes the frame's place once it loads, at its own height: its markup, built from what the reader
 * checked, then its scripts, added in order. On a site that asks for consent, until the visitor accepts, the frame
 * says where the widget loads from, with the Privacy settings button; a withdrawal reloads the page, so a widget that
 * ran stops. It has no link to its own site: its scripts are no page to open.
 */
export function embedFrameSvelte(instrument = false): string {
  const frame = instrument
    ? `
			<div class="so-embed__show so-embed__show--editor">
				<span class="so-embed__label">{name}</span>
				<span class="so-embed__note">{source.widget
					? \`A widget that loads from \${source.widget.hosts.join(', ')} on your published site. The editor doesn’t run widgets.\`
					: \`Loads from \${source.host} on your published site. The editor doesn’t load embedded content.\`}</span>
			</div>`
    : `
			<!-- Until the page's script runs (or without it) nothing can be framed: the content's name, over the link to it. -->
			{#if loads && !source.widget}
				{#key calcom ? address : null}
					<iframe
						bind:this={frame}
						src={address}
						title={name}
						{sandbox}
						name={calcom ? 'cal-embed=so-embed' : undefined}
						allow={calcom ? EMBED_ALLOW + '; payment' : EMBED_ALLOW}
						loading="lazy"
						referrerpolicy="strict-origin-when-cross-origin"
					></iframe>
				{/key}
			{:else if mounted && waits}
				<!-- A widget or a booking calendar on a site that asks waits for the visitor's yes, which the Privacy settings button asks for. -->
				<div class="so-embed__show so-embed__show--consent">
					<span class="so-embed__title">{name}</span>
					<span class="so-embed__note">{fill(text().embedConsent, { host: source.widget ? source.widget.hosts.join(', ') : source.host })}</span>
					<button type="button" class="so-embed__consent" data-so-consent="open">{text().consentSettings}</button>
				</div>
			{:else if mounted}
				<button type="button" class="so-embed__show" onclick={show}>
					<svg class="so-embed__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 4v8h14V9H5z" fill="currentColor" /></svg>
					<span class="so-embed__label">{text().embedShow}</span>
					<span class="so-embed__title">{name}</span>
					<span class="so-embed__note">{fill(text().embedLoads, { host: source.host })}</span>
				</button>
			{:else}
				<div class="so-embed__show so-embed__show--waiting">
					<span class="so-embed__title">{name}</span>
				</div>
			{/if}`;
  const empty = instrument
    ? `
{:else}
	<div class={['so-embed', 'so-embed--empty', className]} {style} data-so-editor-only="">
${mediaCueMarkup(
  {
    kind: 'embed',
    label: 'Embed',
    text: {
      expr: "String(url ?? '').trim() ? 'This address can’t be embedded. Use the address or embed code the content’s own site gives for sharing it.' : 'Paste the address or embed code of a booking calendar, a player or a form.'"
    },
    action: { expr: "String(url ?? '').trim() ? 'Change the address' : 'Add the address'" },
    prop: 'url',
    control: { expr: "String(url ?? '').trim() ? 'replace' : 'open'" },
    problem: "String(url ?? '').trim()"
  },
  2
)}
	</div>`
    : '';
  const script = instrument
    ? ''
    : `
	// The frame is added in the browser, where the page's own site is known: content from it gets no origin of its own.
	let mounted = $state(false);
	// Whether a widget's scripts or a booking calendar may load: always on a site that doesn't ask, else once the visitor
	// accepts Analytics. One listener for the frame's life, whatever it shows meanwhile.
	let consented = $state(!EMBEDS_ASK);
	onMount(() => {
		mounted = true;
		if (!EMBEDS_ASK) return;
		const heard = () => {
			consented = document.documentElement.getAttribute('${CONSENT_PURPOSE_ATTRS.analytics}') === 'accept';
			// A withdrawn yes forgets the press on what waits for it, so a later yes never loads it unasked. Other content the
			// visitor opened stays open: it never waited for their yes.
			if (!consented && source && (source.widget || source.booking)) shown = '';
		};
		heard();
		document.addEventListener('${CONSENT_CHOICE_EVENT}', heard);
		return () => document.removeEventListener('${CONSENT_CHOICE_EVENT}', heard);
	});
	// Read in the browser, where the page's own site is known.
	const address = $derived(mounted && source && !source.widget ? embedFrameAddress(source, window.location.host) : '');
	const sandbox = $derived(address && new URL(address).origin === window.location.origin ? EMBED_SANDBOX_OWN_SITE : EMBED_SANDBOX);
	/**
	 * Whether the frame is Cal.com's booking page, which shows itself only once this page answers it (#5782). Its frame is
	 * made anew for each address, so nothing the last page said is taken for this one's, and named for the namespace
	 * this site's frames share, which no Cal.com code of the page's own uses.
	 */
	const calcom = $derived(!!source && !source.widget && source.host === 'app.cal.com');
	// Cal.com's page stays hidden until the page around it answers its "ready", as Cal.com's own embed script does: this is
	// that script's fixed reply, with the settings its Cal("ui", …) would send, and nothing else of it. Only this frame's
	// own messages from app.cal.com are answered, and only to it, so another frame on the page never gets its reply; a
	// page the frame loads again says it is ready again, and is answered again.
	$effect(() => {
		const into = frame;
		const ui = calcom && address ? calcomUi(source.src) : null;
		if (!into || !ui) return;
		const heard = (event) => {
			const data = event.data;
			if (event.origin !== CALCOM_FRAME_ORIGIN || event.source !== into.contentWindow || !data || data.originator !== 'CAL' || data.type !== '__iframeReady') return;
			into.contentWindow.postMessage({ originator: 'CAL', method: 'parentKnowsIframeReady' }, CALCOM_FRAME_ORIGIN);
			if (Object.keys(ui).length) into.contentWindow.postMessage({ originator: 'CAL', method: 'ui', arg: ui }, CALCOM_FRAME_ORIGIN);
		};
		window.addEventListener('message', heard);
		return () => window.removeEventListener('message', heard);
	});
	/** What the visitor would show: the address, or a widget's code. */
	const showing = $derived(source ? (source.widget ? 'widget:' + String(url).trim() : source.src) : '');
	/** What the visitor chose to show: another address or widget shows its own button again. */
	let shown = $state('');
	let frame = $state();
	let box = $state();
	// A changed address forgets the press, so going back to the first address never loads it unasked.
	$effect.pre(() => {
		if (shown && shown !== showing) shown = '';
	});
	/** Whether what it shows waits for the visitor's yes: a widget's scripts or a booking calendar, until they accept. */
	const waits = $derived(!!source && (!!source.widget || !!source.booking) && !consented);
	/**
	 * Whether the content loads now: once the page runs, and the visitor has said yes where it waits for that, at once or
	 * once they pressed Show for it. The frame is added once and stays while that holds: a new title or size changes it
	 * in place, and only a new address loads anew.
	 */
	const loads = $derived(mounted && !waits && (!clickToLoad || (!!shown && shown === showing)));
	const WIDGET_TAGS = /^(?:div|span|p|a|img|blockquote|br|strong|em|b|i|small)$/;
	/** One element of a widget's markup, or its text, as the reader checked it; anything else is nothing. */
	function build(node) {
		if (typeof node.text === 'string') return document.createTextNode(node.text);
		if (!WIDGET_TAGS.test(node.tag)) return document.createTextNode('');
		const el = document.createElement(node.tag);
		for (const [name, value] of node.attrs) if (!/^on/i.test(name)) el.setAttribute(name, value);
		for (const child of node.children) el.append(build(child));
		return el;
	}
	// A widget, once it may load: its markup, then its scripts, each from its https:// address. Added by a page's script, a
	// script runs as soon as it arrives; one the code did not mark async runs in its turn, as it would in the code.
	$effect(() => {
		const widget = source?.widget;
		// The box as it is now: once it leaves the page, the binding no longer names it.
		const into = box;
		if (!into || !widget) return;
		into.replaceChildren(...widget.nodes.map(build));
		// Deferred scripts and modules run after the code's other scripts, as the page they were written for runs them.
		const has = (s, name) => s.attrs.some((a) => a[0] === name);
		const later = (s) => !has(s, 'async') && (has(s, 'defer') || s.attrs.some((a) => a[0] === 'type' && a[1] === 'module'));
		for (const s of [...widget.scripts.filter((s) => !later(s)), ...widget.scripts.filter(later)]) {
			if (typeof s.src !== 'string' || !s.src.startsWith('https://')) continue;
			const script = document.createElement('script');
			for (const [name, value] of s.attrs) if (!/^on/i.test(name)) script.setAttribute(name, value);
			if (!s.attrs.some(([name]) => name === 'async')) script.async = false;
			script.src = s.src;
			into.append(script);
		}
		return () => into.replaceChildren();
	});
	async function show() {
		shown = showing;
		await tick();
		(frame ?? box)?.focus();
	}`;
  return `<script>
	/**
	 * Shows content embedded from another site in a sandboxed frame: a booking calendar, a player, a form. Unless the
	 * placement turns it off, nothing is loaded from that site until the visitor presses Show: the button names the
	 * content and the site, and pressing it adds the frame with keyboard focus inside it. A link to the content on its
	 * own site shows either way. An empty or unusable address shows nothing.
	 */
	${instrument ? '' : "import { onMount, tick } from 'svelte';\n\t"}import { ${instrument ? '' : 'CALCOM_FRAME_ORIGIN, EMBED_ALLOW, EMBED_SANDBOX, EMBED_SANDBOX_OWN_SITE, EMBEDS_ASK, calcomUi, embedFrameAddress, '}embedFrameStyle, parseEmbedUrl } from './${EMBED_HELPER_FILE}';
	import { fill, visitorText } from './visitor-text.js';
	let { url = '', title = '', size = '16:9', height = 480, clickToLoad = true, class: className = '', frameClass = '' } = $props();
	// The frame's own words, in the language of the page.
	const text = visitorText();
	const source = $derived(parseEmbedUrl(url));
	const style = $derived(embedFrameStyle(size, height));
	// The content's name for screen readers and the frame's title; the site's name stands in until it has one.
	const name = $derived((typeof title === 'string' ? title.replace(/[\\s\\u200b-\\u200d\\u2060\\ufeff]+/g, ' ').trim() : '') || (source ? fill(text().embedFrom, { host: source.host }) : ''));${script}
</script>

{#if source}
	<div class={['so-embed', className]}>${
    instrument
      ? ''
      : `
		{#if source.widget && loads}
			<!-- The widget, at its own height: its markup and scripts are added here once it may load. -->
			<div class="so-embed__widget" tabindex="-1" aria-label={name} role="region" bind:this={box}></div>
		{:else}`
  }
		<div class={['so-embed__frame', frameClass]} {style}>
			<div class="so-embed__viewport">${frame.replace(/\n/g, '\n\t')}
			</div>
		</div>${
      instrument
        ? ''
        : `
		{/if}`
    }
		{#if !source.widget}
			<p class="so-embed__links"><a class="so-embed__open" href={source.link ?? source.src} rel="noopener">{fill(text().embedOpen, { host: source.host })}</a></p>
		{/if}
	</div>${empty}
{/if}

<style>
	.so-embed {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		width: 100%;
		min-width: 0;
		align-self: start;
	}
	/* As wide as its column, in the shape the placement chose, which the spacer below holds it to; a height or aspect
	   ratio a theme or the author sets on the frame itself (its frameClass) wins, and what it shows fills that instead. */
	.so-embed__frame {
		position: relative;
		box-sizing: border-box;
		/* Its own size, never one the box around it squeezes it to. */
		flex: none;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
		width: 100%;
		overflow: hidden;
		border-radius: var(--so-radius-lg, 0);
		border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
		background: color-mix(in srgb, currentColor 5%, transparent);
	}
	/* The placement's shape, as it has always sized the frame's border box (so across its 1px border, and that much less
	   tall), never so short the button is cut off. */
	.so-embed__frame::before {
		content: '';
		grid-area: 1 / 1;
		width: calc(100% + 2px);
		min-height: 100px;
		margin: -1px;
		aspect-ratio: var(--so-embed-ratio, auto);
		height: var(--so-embed-height, auto);
	}
	/* What the frame shows, filling it. Its size is the frame's, never its content's: the button asks how tall it is, so a
	   short one can tighten itself instead of being cut off. */
	.so-embed__viewport {
		position: relative;
		grid-area: 1 / 1;
		display: grid;
		grid-template: minmax(0, 1fr) / minmax(0, 1fr);
		min-width: 0;
		min-height: 0;
		container-type: size;
	}
	.so-embed__frame iframe {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		border: 0;
		background: #ffffff;
	}
	.so-embed__show {
		width: 100%;
		min-width: 0;
		min-height: 0;
		border: 0;
		overflow-wrap: anywhere;
		/* In a frame sized shorter than its words, they start at its top and scroll. */
		overflow: auto;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: safe center;
		gap: 0.35rem;
		padding: 1rem;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: center;
		cursor: pointer;
	}
	.so-embed__icon {
		flex: none;
		max-width: none;
		width: 3.5rem;
		height: 3.5rem;
		margin-block-end: 0.4rem;
		padding: 0.85rem;
		border-radius: 50%;
		background: var(--so-color-brand, #1f2937);
		color: var(--so-color-on-brand, #ffffff);
	}
	.so-embed__show:focus-visible {
		outline: 3px solid currentColor;
		outline-offset: -6px;
	}
	.so-embed__label {
		font-weight: 600;
	}
	.so-embed__title {
		max-width: 40ch;
	}
	/* In a short frame (a compact player's 152px, down to the 100px floor) the icon goes and the spacing tightens, so the
	   line saying which site the content loads from stays inside it. */
	@container (max-height: 200px) {
		.so-embed__show {
			gap: 0.1rem;
			padding: 0.25rem 0.75rem;
			line-height: 1.25;
		}
		.so-embed__icon {
			display: none;
		}
	}
	.so-embed__note {
		font-size: 0.875em;
		opacity: 0.8;
		max-width: 46ch;
	}
	.so-embed__links {
		font-size: 0.875em;
		overflow-wrap: anywhere;
	}
	.so-embed__open {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		color: inherit;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}${
    instrument
      ? `
	.so-embed__show--editor {
		cursor: default;
	}
	/* The editor's placeholder (generator/media-cue.ts), in the shape the placement chose, drawn by the bridge. */
	.so-embed--empty {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}
	.so-embed--empty::before {
		content: '';
		grid-area: 1 / 1;
		width: 100%;
		min-height: 220px;
		aspect-ratio: var(--so-embed-ratio, auto);
		height: var(--so-embed-height, auto);
	}`
      : `
	/* A widget that loaded takes the frame's place, as tall as it makes itself. */
	.so-embed__widget {
		width: 100%;
		min-width: 0;
	}
	.so-embed__widget:focus {
		outline: none;
	}
	.so-embed__show--consent {
		cursor: default;
	}
	.so-embed__consent {
		min-height: 44px;
		padding: 0.25rem 0.75rem;
		border: 1px solid currentColor;
		border-radius: var(--so-radius-md, 0.375rem);
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.so-embed__consent:focus-visible {
		outline: 3px solid currentColor;
		outline-offset: 2px;
	}
	/* Before the page runs there is nothing to press here: the link below opens the content. */
	.so-embed__show--waiting {
		position: absolute;
		inset: 0;
		box-sizing: border-box;
		height: 100%;
		overflow: auto;
		justify-content: safe center;
		cursor: default;
	}`
  }
	/* Printed, a frame with nothing loaded in it (the button nobody pressed, or the name shown before the page runs) is
	   only as tall as the content's name, whatever shape the placement gives it, and the link prints where it leads.
	   Content that loaded keeps its frame. */
	@media print {
		/* Doubled, to outweigh a placement's important size on the frame, which repeats its class three times. */
		.so-embed__frame.so-embed__frame:has(> .so-embed__viewport > .so-embed__show) {
			aspect-ratio: auto !important;
			height: auto !important;
			min-height: 0 !important;
			border: 0;
			background: none;
		}
		.so-embed__frame.so-embed__frame:has(> .so-embed__viewport > .so-embed__show)::before {
			content: none;
		}
		.so-embed__frame > .so-embed__viewport:has(> .so-embed__show) {
			container-type: normal;
		}
		.so-embed__viewport > .so-embed__show {
			position: static;
			height: auto;
			overflow: visible;
			align-items: flex-start;
			padding: 0;
			text-align: start;
		}
		${
      instrument
        ? ''
        : `.so-embed__icon,
		.so-embed__label,
		`
    }.so-embed__note {
			display: none;
		}
		.so-embed__open {
			display: block;
			min-height: 0;
		}
		.so-embed__open::after {
			content: attr(href);
			display: block;
			width: fit-content;
			/* Typed from paper, so exactly as written and on as many lines as it takes, whatever the text around it does. */
			text-transform: none;
			white-space: normal;
			overflow-wrap: anywhere;
			direction: ltr;
			unicode-bidi: isolate;
		}
	}
</style>
`;
}

/** A module path that names the embed helper, however the path leads to it. */
const NAMES_EMBED = /['"`][^'"`\n]*EmbedFrame(?:\.svelte)?['"`]/;

/** Whether a code component shows embedded content: its code names the embed helper. */
export function showsEmbed(def: ComponentDefinition): boolean {
  return def.kind === 'code' && typeof def.source === 'string' && NAMES_EMBED.test(def.source);
}

/** Whether a component of the site shows embedded content (see showsEmbed). */
export function usesEmbed(state: ProjectState): boolean {
  return Object.values(state.components).some(showsEmbed);
}
