/**
 * Search engine verification (#2047): the code Google Search Console or Bing Webmaster Tools gives a site owner to
 * prove the site is theirs, which the published website carries in a <meta> tag on every page. It is a setting, not
 * code: the author pastes the code or the whole tag, only the code is kept, and the website writes the tag itself, so
 * it needs no Developer mode. Stored under `site.verification` by service while one is set.
 */
import type { SiteDoc, SiteVerification } from './types';

/** The services a site can be verified with, in the order Site settings lists them, each with its tag's name. */
export const VERIFICATION_SERVICES = [
  {
    id: 'google',
    name: 'Google Search Console',
    short: 'Google',
    meta: 'google-site-verification',
    example: 'gH3kQ9rT2vXw7yZ1aB4cD5eF6gH7iJ8kL9mN0pQ1rS2'
  },
  { id: 'bing', name: 'Bing Webmaster Tools', short: 'Bing', meta: 'msvalidate.01', example: '0123456789ABCDEF0123456789ABCDEF' }
] as const;

export type VerificationServiceId = (typeof VERIFICATION_SERVICES)[number]['id'];
export type VerificationService = (typeof VERIFICATION_SERVICES)[number];

/** The longest code kept. Google's are 43 characters and Bing's 32. */
export const VERIFICATION_CODE_MAX = 100;
/** The longest text taken for one, so a whole pasted <meta> tag fits. */
export const VERIFICATION_INPUT_MAX = 400;

/**
 * What a verification code may hold: letters, digits and the few marks base64 codes use, none of which means anything
 * in an HTML attribute, so the tag is written with it as it is.
 */
const CODE = /^[A-Za-z0-9_+/=.-]+$/;
/** The markers Vite's build writes into its output and then replaces: one in a code would stop the build. */
const VITE_MARKER = /__VITE_/;

export const verificationService = (id: VerificationServiceId): VerificationService => VERIFICATION_SERVICES.find((s) => s.id === id)!;

/** Why a bare code cannot be used for a service, or null when it can. */
function codeProblem(service: VerificationService, code: string): string | null {
  // The TXT record a service gives for verifying a domain by DNS names its tag, then "=" and the code: that code
  // proves nothing in a page's <meta> tag, which needs the HTML tag method's own.
  if (VERIFICATION_SERVICES.some((s) => code.toLowerCase().startsWith(`${s.meta}=`)))
    return `This is a DNS record, which goes in your domain’s settings. For the website, choose the HTML tag method in ${service.name} and paste its <meta> tag.`;
  if (code.length > VERIFICATION_CODE_MAX || !CODE.test(code) || VITE_MARKER.test(code))
    return `A ${service.name} verification code is letters and digits, such as ${service.example}. Paste the code, or the whole <meta> tag ${service.name} gives.`;
  return null;
}

/**
 * One attribute of a tag: its name, then its value in either quote or none. Space is HTML's (tab, line feed, form
 * feed, carriage return and space): a no-break space is part of a name there, so it never separates one here.
 */
const ATTRIBUTE = /[\t\n\f\r ]+([^\t\n\f\r "'<>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'=<>`]+)))?/y;

/** The attributes of a pasted `<meta …>` tag, by lowercase name, or null when the text is not one tag of that kind. */
function metaAttributes(text: string): Map<string, string> | null {
  const open = /^<meta(?=[\t\n\f\r />])/i.exec(text);
  if (!open) return null;
  const attrs = new Map<string, string>();
  let at = open[0].length;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(text);
    if (!m) break;
    const name = m[1].toLowerCase();
    // An attribute given twice leaves it unclear which the code is.
    if (attrs.has(name)) return null;
    attrs.set(name, m[2] ?? m[3] ?? m[4] ?? '');
    at = ATTRIBUTE.lastIndex;
  }
  // The tag ends here, and nothing follows it.
  return /^[\t\n\f\r ]*\/?>$/.test(text.slice(at)) ? attrs : null;
}

/**
 * A service's verification code from what the author typed or pasted: the bare code, or the whole `<meta>` tag the
 * service gives, with only its code kept. "" (or space) removes it. Otherwise why it cannot be used.
 */
export function readVerification(id: VerificationServiceId, input: string): { code: string } | { problem: string } {
  const service = verificationService(id);
  const text = input.trim();
  if (!text) return { code: '' };
  if (!text.startsWith('<')) {
    const problem = codeProblem(service, text);
    return problem ? { problem } : { code: text };
  }
  const tag = `<meta name="${service.meta}" content="…">`;
  const attrs = metaAttributes(text);
  if (!attrs) return { problem: `Paste one ${tag} tag, as ${service.name} gives it, or only the code in its content.` };
  const name = (attrs.get('name') ?? '').trim().toLowerCase();
  const other = VERIFICATION_SERVICES.find((s) => s.id !== id && s.meta === name);
  if (other) return { problem: `This is the tag ${other.name} gives. Paste it into ${other.name}’s field.` };
  if (name !== service.meta || [...attrs.keys()].some((k) => k !== 'name' && k !== 'content'))
    return { problem: `This is not ${service.name}’s tag. Paste its ${tag} tag, or only the code in its content.` };
  const code = (attrs.get('content') ?? '').trim();
  if (!code) return { problem: `The tag has no code in its content. Paste the tag ${service.name} gives, or only its code.` };
  const problem = codeProblem(service, code);
  return problem ? { problem } : { code };
}

/** Why what was typed for a service cannot be used, or null when it can (blank included: that removes it). */
export function verificationProblem(id: VerificationServiceId, input: string): string | null {
  const read = readVerification(id, input);
  return 'problem' in read ? read.problem : null;
}

/** The site's verification settings as stored, or none when a hand edit left them something other than settings. */
function stored(site: Pick<SiteDoc, 'verification'>): Record<string, unknown> {
  const v: unknown = site.verification;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** The code the website uses for a service: none while it has none, or its code (a hand edit) cannot be used. */
export function verificationCode(site: Pick<SiteDoc, 'verification'>, id: VerificationServiceId): string | null {
  const code = stored(site)[id];
  return typeof code === 'string' && code === code.trim() && code && !codeProblem(verificationService(id), code) ? code : null;
}

/** The site's usable verification codes by service, or null while it has none. */
export function verificationCodes(site: Pick<SiteDoc, 'verification'>): SiteVerification | null {
  const out: SiteVerification = {};
  for (const { id } of VERIFICATION_SERVICES) {
    const code = verificationCode(site, id);
    if (code) out[id] = code;
  }
  return Object.keys(out).length ? out : null;
}

/** The services the site has a verification setting for, usable or not, in the order Site settings lists them. */
export function verificationSet(site: Pick<SiteDoc, 'verification'>): VerificationServiceId[] {
  const own = stored(site);
  return VERIFICATION_SERVICES.filter(({ id }) => Object.hasOwn(own, id) && own[id] !== undefined).map(({ id }) => id);
}

/**
 * What a hand edit left unusable, by the field Site settings shows it in: the whole setting when it is not a set of
 * codes, else each service whose code cannot be used.
 */
export function verificationProblems(site: Pick<SiteDoc, 'verification'>): Array<{ field: string; message: string }> {
  const v: unknown = site.verification;
  if (v === undefined) return [];
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return [
      { field: 'verification', message: 'The site’s search engine verification is not a set of codes, so the website is built without it.' }
    ];
  const unusable = verificationSet(site)
    .filter((id) => !verificationCode(site, id))
    .map((id) => ({
      field: `verification.${id}`,
      message: `${verificationService(id).name} has no verification code it can use, so the website is built without it. Enter its code in Site settings.`
    }));
  // A service Builder does not offer (a misspelt key) writes no tag.
  const unknown = Object.keys(v)
    .filter((k) => !VERIFICATION_SERVICES.some((s) => s.id === k))
    .map((k) => ({
      field: `verification.${k}`,
      message: `“${k}” is not a search engine Builder verifies with, so the website writes no tag for it. Search engine verification takes ${VERIFICATION_SERVICES.map((s) => s.name).join(' and ')}.`
    }));
  return [...unusable, ...unknown];
}

/** The verification tags the published website adds to every page's <head>, one per line. The codes need no escaping. */
export function verificationHead(site: Pick<SiteDoc, 'verification'>): string {
  return VERIFICATION_SERVICES.flatMap(({ id, meta }) => {
    const code = verificationCode(site, id);
    return code ? [`<meta name="${meta}" content="${code}">`] : [];
  }).join('\n');
}
