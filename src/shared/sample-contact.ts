import type { NodeTree, ProjectState, StarterContact } from './types';
import { dialString } from './contact-links';

/**
 * The contact details the catalogue's sections start with (Contact details, the shared footer). They are fictional:
 * a website that still shows them sends visitors' enquiries nowhere, so the export reviews them before publishing.
 */
export const SAMPLE_CONTACT = {
  email: 'hello@example.com',
  /** The telephone number as the sections show it, and as their links dial it. */
  phone: '+1 555 0134',
  phoneDial: '+15550134',
  address: '12 Harbor Lane, Millbrook',
  /** The opening hours Contact details shows: plausible ones, so the export review does not list them. */
  hours: 'Monday to Friday, 9am – 5pm'
} as const;

export type SampleContactKind = 'email' | 'phone' | 'address';

/** Each sample detail, by the value the review names it with, in the order the review lists them. */
export const SAMPLE_CONTACT_VALUES: Array<{ kind: SampleContactKind; value: string; label: string }> = [
  { kind: 'email', value: SAMPLE_CONTACT.email, label: 'Sample email address' },
  { kind: 'phone', value: SAMPLE_CONTACT.phone, label: 'Sample phone number' },
  { kind: 'address', value: SAMPLE_CONTACT.address, label: 'Sample street address' }
];

/** What may stand between the digits of a written telephone number: spaces (\s covers the non-breaking ones), dots, dashes and brackets. */
const DIAL_GAP = '[\\s().\\p{Pd}]*';
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Each sample detail as visitors may read it, found generously so none goes out unreviewed: the address not inside a
 * longer mailbox or domain (myhello@…, …example.com.au), the number's digits in order with any spacing, the street
 * address with any spacing.
 */
export const SAMPLE_PATTERNS: Record<SampleContactKind, RegExp> = {
  email: new RegExp(`(?<![\\p{L}\\p{N}_.+-])${escapeRe(SAMPLE_CONTACT.email)}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'giu'),
  phone: new RegExp(
    `(?<![\\p{N}_+])(?:\\+${DIAL_GAP})?${[...SAMPLE_CONTACT.phoneDial.replace(/\D/g, '')].join(DIAL_GAP)}(?![\\p{N}_])`,
    'gu'
  ),
  address: new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRe(SAMPLE_CONTACT.address).replace(/,\s*/g, ',\\s*').replace(/ +/g, '\\s+')}(?![\\p{L}\\p{N}_])`,
    'giu'
  )
};

/**
 * Whether words hold one of the sample details, as the export's review of them finds it (SAMPLE_PATTERNS): what that
 * review names already, so no other check names it again.
 */
export function holdsSampleContact(text: string): boolean {
  return Object.values(SAMPLE_PATTERNS).some((re) => new RegExp(re.source, re.flags.replace('g', '')).test(text));
}

/** Whether a number dials the catalogue's sample: its digits, as a telephone link sends them, with or without the leading +. */
export const dialsSample = (t: string): boolean => {
  const dial = t.replace(/[^+\d]/g, '');
  return dial === SAMPLE_CONTACT.phoneDial || dial === SAMPLE_CONTACT.phoneDial.replace(/^\+/, '');
};

/** The recipients an email link's destination sends to before its query (`a@x.com,b@y.com?subject=…`), as written. */
export function linkRecipients(target: string): Array<{ address: string; start: number; end: number }> {
  const to = target.split('?')[0];
  const out: Array<{ address: string; start: number; end: number }> = [];
  for (const m of to.matchAll(/[^,]+/g)) {
    const lead = m[0].length - m[0].trimStart().length;
    const address = m[0].trim();
    if (address) out.push({ address, start: (m.index ?? 0) + lead, end: (m.index ?? 0) + lead + address.length });
  }
  return out;
}

/** The addresses an email link's query copies in (`?cc=…&bcc=…`), in lower case. */
export function copiedRecipients(target: string): string[] {
  const q = target.indexOf('?');
  if (q < 0) return [];
  const out: string[] = [];
  for (const pair of target.slice(q + 1).split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0 || !/^(cc|bcc|to)$/i.test(pair.slice(0, eq))) continue;
    let v = pair.slice(eq + 1);
    try {
      v = decodeURIComponent(v);
    } catch {
      // Left as written.
    }
    for (const a of v.split(',')) if (a.trim()) out.push(a.trim().toLowerCase());
  }
  return out;
}

/** Every email and telephone link destination in a value, however deep (a list item's, a rich text span's). */
function eachContactLink(v: unknown, found: (type: 'email' | 'tel', target: string) => void): void {
  if (Array.isArray(v)) {
    for (const x of v) eachContactLink(x, found);
    return;
  }
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if ((o.type === 'email' || o.type === 'tel') && typeof o.target === 'string') found(o.type, o.target);
  for (const x of Object.values(o)) if (x && typeof x === 'object') eachContactLink(x, found);
}

/**
 * The email and phone links a site kit wrote into a new site's pages and its shared header and footer (#6416), besides
 * the catalogue's own samples, which are reviewed by themselves: each address once in lower case (a recipient copied in
 * too), each number once by what it dials, as its first link writes it. Read from the site as the kit made it, before
 * anyone changes it. `written` says whether the theme spells a destination out itself: one a placeholder made from the
 * site's name ("hello@{siteName}.com") may be the business's own mailbox, so it is left out.
 */
export function starterContacts(state: ProjectState, written: (destination: string) => boolean = () => true): StarterContact[] {
  const out: StarterContact[] = [];
  const seen = new Set<string>();
  const add = (c: StarterContact, key: string) => {
    if (seen.has(key) || !written(c.value)) return;
    seen.add(key);
    out.push(c);
  };
  const trees: NodeTree[] = [...Object.values(state.pages), state.site.shell.header, state.site.shell.footer];
  for (const t of trees)
    // The whole node: a section's properties, and an element's own link and text.
    for (const node of Object.values(t?.nodes ?? {}))
      eachContactLink(node, (type, target) => {
        if (type === 'email') {
          for (const value of [...linkRecipients(target).map((r) => r.address.toLowerCase()), ...copiedRecipients(target)])
            if (value.includes('@') && value !== SAMPLE_CONTACT.email) add({ kind: 'email', value }, `email:${value}`);
          return;
        }
        const dial = dialString(target);
        if (dial.replace(/\D/g, '').length >= 3 && !dialsSample(dial)) add({ kind: 'phone', value: target.trim() }, `phone:${dial}`);
      });
  return out;
}
