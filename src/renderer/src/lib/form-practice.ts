/**
 * Forms in Preview (issue #193): what the preview bridge reports about the page's forms and their sends, and what the
 * editor says about them. In Preview a form's send is a practice run answered inside the page; only a live test the
 * author confirmed sends one real message.
 */

/** A form on the previewed page that posts, as the bridge lists it. */
export interface PreviewForm {
  /** Changes with the form's settings, so a live test confirmed for old settings no longer matches. */
  id: string;
  /** Its heading, or '' when it has none. */
  label: string;
  place: 'page' | 'header' | 'footer';
  /** `endpoint`: it posts to an address of its own; `netlify`: Netlify Forms; `none`: not connected yet. */
  service: 'endpoint' | 'netlify' | 'none';
  /** Where it posts, without the fragment; '' unless `service` is `endpoint`. */
  destination: string;
  /** Whether a live test can reach its service from the editor. */
  live: boolean;
}

/** The reply practice sends get. */
export type PracticeResult = 'success' | 'error';

/** What the bridge reported about one send. */
export interface FormSend {
  id: string;
  /** The live test it answers. */
  requestId?: string;
  kind: 'practice' | 'live';
  result: 'sending' | 'success' | 'error' | 'sent' | 'refused' | 'unreadable' | 'invalid' | 'not-sent' | 'unavailable';
  /** The service's HTTP status, for a live test that got a reply. */
  status?: number;
  /** Where a live test went. */
  destination?: string;
  /** Where the service passed a live test on to, when it redirected it. */
  redirected?: string;
}

/** The results each kind of send can report. */
const RESULTS: Record<FormSend['kind'], ReadonlySet<string>> = {
  practice: new Set(['sending', 'success', 'error']),
  live: new Set(['sending', 'sent', 'refused', 'unreadable', 'invalid', 'not-sent', 'unavailable'])
};
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
/** The longest form address the editor shows. */
const MAX_DESTINATION = 2000;

/** The bridge's list of forms, or none when it is not one. */
export function formsOf(value: unknown): PreviewForm[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((f): PreviewForm[] => {
    if (!f || typeof f !== 'object') return [];
    const r = f as Record<string, unknown>;
    const id = str(r.id, 100);
    if (!id) return [];
    const service = r.service === 'endpoint' || r.service === 'netlify' ? r.service : 'none';
    const whole = service === 'endpoint' && typeof r.destination === 'string' ? r.destination : '';
    // An address too long to show whole is shown cut short, and never offered for a live test: the author would confirm
    // an address they could not read, and the page would refuse the shortened one.
    const destination = whole.slice(0, MAX_DESTINATION);
    return [
      {
        id,
        label: str(r.label, 80),
        place: r.place === 'header' || r.place === 'footer' ? r.place : 'page',
        service,
        destination,
        live: r.live === true && !!destination && destination === whole
      }
    ];
  });
}

/**
 * What the page says about the form it has ringed for a real test (#6852): whether it shows at all and is in view now,
 * how many of its fields have an answer, and the required ones still empty, by name. Never the answers themselves.
 * `gone`: the form has left the page, or the ring was taken off.
 */
export interface FormMarked {
  id: string;
  gone?: boolean;
  shown: boolean;
  inView: boolean;
  fields: number;
  answered: number;
  /** Its required fields still empty, by name: the page would not send it until they are answered. */
  missing: string[];
}

/**
 * Where the panel shows a send the page reports (#6852). A practice send made while a real test is on its way goes
 * beside the test's status, never in its place, and so does its reply when the test settles first: `overlapping` is
 * the form of a practice send begun beside a test and not yet answered. A real test's report takes the last send's
 * place and leaves the one beside it; any other send, or none, takes the place of both. Each field left undefined
 * keeps what is shown.
 */
export function placeSend(
  send: FormSend | null,
  liveBusy: boolean,
  overlapping: string | null
): { last?: FormSend | null; aside?: FormSend | null; overlapping: string | null } {
  if (send?.kind === 'practice' && (liveBusy || overlapping === send.id))
    return { aside: send, overlapping: send.result === 'sending' ? send.id : null };
  if (send?.kind === 'live') return { last: send, overlapping };
  return { last: send, aside: null, overlapping: null };
}

/** The bridge's report on a ringed form, or null when it is not one. */
export function formMarkedOf(p: Record<string, unknown>): FormMarked | null {
  const id = str(p.id, 100);
  if (!id) return null;
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1000 ? v : 0);
  const fields = count(p.fields);
  return {
    id,
    ...(p.gone === true ? { gone: true } : {}),
    shown: p.shown === true,
    inView: p.inView === true,
    fields,
    answered: Math.min(count(p.answered), fields),
    missing: Array.isArray(p.missing) ? p.missing.flatMap((m) => (typeof m === 'string' && m.trim() ? [str(m, 60)] : [])).slice(0, 8) : []
  };
}

/** Names in a run, as a sentence says them: "Name, Email and Message". */
export function nameRun(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/**
 * What a form holds before a real test is sent from it, in the editor's words: how many fields have an answer, and
 * which required ones are empty, which the page would not send without (`short`: true when that is so).
 */
export function fillNote(marked: FormMarked): { text: string; short: boolean } {
  const { fields, answered, missing } = marked;
  const who = nameRun(missing);
  // A sentence starts with a capital, unless the name is written with one of its own inside it ("iPhone model").
  const lead = /^[a-z](?![A-Z])/.test(who) ? `${who.charAt(0).toUpperCase()}${who.slice(1)}` : who;
  const needed = missing.length ? ` ${lead} ${missing.length > 1 ? 'are' : 'is'} required.` : '';
  if (!fields) return { text: 'This form has no fields to fill in.', short: false };
  if (!answered) return { text: `None filled in yet.${needed}`, short: !!missing.length };
  // Every field has an answer, yet a required box among a group is unticked ("I agree"): that is what to say.
  if (answered === fields && missing.length) return { text: needed.trim(), short: true };
  if (answered === fields) return { text: fields === 1 ? 'Filled in.' : `All ${fields} filled in.`, short: false };
  // Some left empty: whether the page would send it is the question, so it is said either way.
  if (!missing.length) return { text: `${answered} of ${fields} filled in. Only optional fields are blank.`, short: false };
  return { text: `${answered} of ${fields} filled in.${needed}`, short: true };
}

/**
 * An address broken for a narrow line only after its separators (/ . ? & =), never inside a word or at a hyphen, so
 * "harbour-lane" never splits across two lines. The pieces, each to be kept whole, in order.
 */
export function addressPieces(address: string): string[] {
  return address.split(/(?<=[/.?&=])/).filter(Boolean);
}

/** The bridge's report of a send, or null when it is not one. */
export function formSendOf(p: Record<string, unknown>): FormSend | null {
  const kind = p.kind === 'practice' || p.kind === 'live' ? p.kind : null;
  const result = kind && typeof p.result === 'string' && RESULTS[kind].has(p.result) ? (p.result as FormSend['result']) : null;
  const id = str(p.id, 100);
  if (!kind || !result || !id) return null;
  const status = typeof p.status === 'number' && Number.isInteger(p.status) && p.status >= 100 && p.status < 600 ? p.status : undefined;
  // A reply from the service is the only way a live test is sent or refused.
  if ((result === 'sent' || result === 'refused') && status === undefined) return null;
  return {
    id,
    requestId: str(p.requestId, 100) || undefined,
    kind,
    result,
    status,
    destination: str(p.destination, 2000) || undefined,
    redirected: str(p.redirected, 2000) || undefined
  };
}

/** An address as the author reads it: host, path and query, without the scheme. */
export function shortDestination(url: string): string {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === '/' && !u.search ? '' : u.pathname) + u.search;
  } catch {
    return url;
  }
}

/**
 * Where the previewed site is, for naming an address of its own (#2235): `origin` is the preview server's, whose port
 * changes every run, and `base` the site's public URL ('' when it has none).
 */
export interface SiteAddress {
  origin?: string | null;
  base?: string;
}

/**
 * What leaves the page in Preview, after "Form sends are practice in Preview.": only a confirmed real test, and a send
 * to one of the site's own API endpoints (/api/…), which the preview's server runs and answers for real (#2828) unless
 * the form is one a real test is offered for. Component Studio (`studio`) offers no real test, and reaches the site's
 * own API from a component's code too (#3039): a form there that is not one a real test would be offered for may
 * send there from its code, whatever its action says (a form of a code component often has none).
 */
export function practiceSentNote(forms: PreviewForm[], origin: string | null | undefined, studio = false): string {
  if (studio) return forms.some((f) => !f.live) ? 'A send from its code to the site’s own API is real.' : 'Nothing is sent.';
  const live = forms.some((f) => f.live);
  const ownApi = forms.some((f) => !f.live && f.service === 'endpoint' && (siteRoute(f.destination, { origin }) ?? '').startsWith('/api/'));
  if (ownApi) return live ? 'Only a real test, and a send to the site’s own API, is sent.' : 'Only a send to the site’s own API is sent.';
  return live ? 'Only a real test is sent.' : 'Nothing is sent.';
}

/** The route of an address on the previewed site itself (path and query), or null when it is elsewhere. */
function siteRoute(url: string, site: SiteAddress | undefined): string | null {
  if (!site?.origin) return null;
  try {
    const u = new URL(url);
    return u.origin === site.origin ? u.pathname + u.search : null;
  } catch {
    return null;
  }
}

/**
 * Where an address sends once the site is published, as the author reads it. One of the site's own is named under
 * its public URL when that is the domain's root, and otherwise by its route: a form's literal "/api/…" still posts to
 * the root of a site published under a sub-path, while one the site builds goes under the sub-path.
 */
export function publishedDestination(url: string, site?: SiteAddress): string {
  const route = siteRoute(url, site);
  if (route === null) return shortDestination(url);
  try {
    const base = site?.base ? new URL(site.base) : null;
    if (base && base.pathname === '/') return shortDestination(base.origin + route);
  } catch {
    // No public URL to name it under.
  }
  return `this site’s ${route}`;
}

/**
 * Where a real test from the editor goes, as the author reads it. One of the site's own addresses is the endpoint
 * the preview runs, named by its route rather than the preview server's port.
 */
export function testDestination(url: string, site?: SiteAddress): string {
  const route = siteRoute(url, site);
  return route === null ? shortDestination(url) : `this site’s ${route} in Preview`;
}

/** A form as the editor names it: by its heading, and where it is when that is the header or footer. */
export function formName(form: PreviewForm): string {
  const where = form.place === 'page' ? '' : ` in the ${form.place}`;
  return form.label ? `“${form.label}”${where}` : `The form${where}`;
}

/** Where a form sends once the site is published, said before the author sends anything. */
export function formDestinationNote(form: PreviewForm, site?: SiteAddress): string {
  const name = formName(form);
  if (form.service === 'netlify') return `${name} sends to Netlify Forms once the site is deployed on Netlify. Test delivery there.`;
  if (form.service === 'endpoint') return `On the published site, ${lower(name)} sends to ${publishedDestination(form.destination, site)}.`;
  return `${name} is not connected to a form service yet. Choose one in its settings.`;
}

/**
 * Where a form sends once published, for a row of the forms list that already names it: its address, or why it has
 * none. `address` is set for a form with an address of its own, which the list shows in its own type.
 */
export function formRoute(form: PreviewForm, site?: SiteAddress): { address?: string; text: string } {
  if (form.service === 'endpoint') return { address: publishedDestination(form.destination, site), text: '' };
  if (form.service === 'netlify') return { text: 'Netlify Forms, once the site is deployed on Netlify. Test delivery there.' };
  return { text: 'Not connected to a form service yet. Choose one in its settings.' };
}

/** Why a real test is not offered for a form, said beside its name where the forms a real test can use are chosen. */
export function untestedWhy(form: PreviewForm): string {
  if (form.service === 'none') return 'not connected';
  if (form.service === 'netlify') return 'test on Netlify';
  return 'not testable from the editor';
}

const lower = (name: string) => (name.startsWith('The form') ? 'the form' + name.slice('The form'.length) : name);

/**
 * What happened to a send, in the editor's words. `named` says which form it was, for a page with several, where
 * nothing else in a report would.
 */
export function formSendNote(send: FormSend, form?: PreviewForm, named?: string, site?: SiteAddress, beside = false): string {
  const to = send.destination || form?.destination;
  const where = to ? testDestination(to, site) : 'the form service';
  const it = named ? lower(named) : 'the form';
  const from = named ? ` from ${lower(named)}` : '';
  if (send.kind === 'practice') {
    // Beside a real test (`beside`), what sent nothing is said to be the practice send, not the test.
    const it = named ?? 'The form';
    if (send.result === 'sending')
      return `${it} is answering in the page. ${beside ? 'This practice send sends nothing.' : 'Nothing is being sent.'}`;
    return `${it} showed its ${send.result === 'error' ? 'error' : 'success'} message. ${beside ? 'This practice send sent nothing.' : 'Nothing was sent.'}`;
  }
  switch (send.result) {
    case 'sending':
      return `One message${from}, on its way to ${where}…`;
    case 'sent':
      return `Sent${from} to ${where}${passedOn(send, site)}. Check the service to see the message arrived.`;
    case 'refused':
      return `Sent${from} to ${where}${passedOn(send, site)}, but the service refused it (status ${send.status}). Check the form’s settings with the service.`;
    case 'unreadable':
      return `The real test${from} to ${where} got no reply the editor could read. The message may still have arrived: check the service before you test again.`;
    case 'invalid':
      return `Nothing was sent: ${it} has answers missing or not valid. Correct them and test again.`;
    case 'unavailable':
      return `Nothing was sent: ${it} or its settings changed. Check them and test again.`;
    default:
      return `Nothing was sent: ${it} did not send its message.`;
  }
}

/** Where the service passed a real test on to, when it did. */
const passedOn = (send: FormSend, site?: SiteAddress) =>
  send.redirected ? `, which passed it on to ${testDestination(send.redirected, site)}` : '';

/** Whether a send's report is the last word on it, rather than one saying it has started. */
export const sendSettled = (send: FormSend) => send.result !== 'sending';
