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

const lower = (name: string) => (name.startsWith('The form') ? 'the form' + name.slice('The form'.length) : name);

/**
 * What happened to a send, in the editor's words. `named` says which form it was, for a page with several, where
 * nothing else in a report would.
 */
export function formSendNote(send: FormSend, form?: PreviewForm, named?: string, site?: SiteAddress): string {
  const to = send.destination || form?.destination;
  const where = to ? testDestination(to, site) : 'the form service';
  const it = named ? lower(named) : 'the form';
  const from = named ? ` from ${lower(named)}` : '';
  if (send.kind === 'practice') {
    if (send.result === 'sending') return 'The form is answering in the page. Nothing is being sent.';
    return `${named ?? 'The form'} showed its ${send.result === 'error' ? 'error' : 'success'} message. Nothing was sent.`;
  }
  switch (send.result) {
    case 'sending':
      return `Sending one real test message${from} to ${where}…`;
    case 'sent':
      return `Real test${from} sent to ${where}${passedOn(send, site)}. Check the service to see the message arrived.`;
    case 'refused':
      return `Real test${from} sent to ${where}${passedOn(send, site)}, but the service refused it (status ${send.status}). Check the form’s settings with the service.`;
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
