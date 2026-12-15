import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, GraphNode, InstanceNode, LinkValue, ListItem, ProjectState, PropSchema } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  contactInText,
  contactMismatch,
  followText,
  joinedLines,
  numberAt,
  numbersInText,
  sameContact,
  type Contact
} from '@shared/contact-links';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { itemLinkPairs, itemSharedTexts, propLinkPairs } from '@engine/tree';
import { generateProject } from '@generator/index';
import { contactLinkDiagnostics } from '@pipeline/validate';
import { describeOps } from '@agent/report';
import { followStoredLinks, withStoredFields } from '@agent/macros';
import { ProjectSession } from '../../src/main/project/session';
import { managedDesign, withManagedContact } from './fixtures/contact-links-designs';
import { item as itemField, prop } from '@catalogue/dsl';
import { cpuTime } from './cpu-time';

/** The business starter as it ships, its Contact details and footer the release's code components. */
const release = () => createStarterState('business', 'Kloof', false);
/**
 * The business starter with its Contact details and footer drawn as managed designs (fixtures/contact-links-designs.ts),
 * whose links the editor pairs with their text from the design's tree; the release's are read from its code (the shipped theme tests at the end).
 */
const fresh = () => withManagedContact(release());
const contactPage = (s: ProjectState) => s.site.pageOrder.find((id) => s.pages[id].route === '/contact/')!;
const details = (s: ProjectState) => {
  const page = s.pages[contactPage(s)];
  return page.rootIds
    .map((id) => page.nodes[id] as InstanceNode)
    .find((n) => s.components[n.definitionId]?.componentId === 'contact.details')!;
};
const items = (s: ProjectState) => details(s).props.items as ListItem[];
const item = (s: ProjectState, icon: string) => items(s).find((i) => i.icon === icon)!;
const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const setField = (s: ProjectState, itemId: string, field: string, value: unknown): EditOperation => ({
  type: 'instance.setProp',
  owner: { kind: 'page', id: contactPage(s) },
  nodeId: details(s).id,
  prop: 'items',
  itemId,
  field,
  value
});
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const exported = (s: ProjectState) => generateProject(s).get('src/routes/contact/+page.svelte')!;
const email = (target: string): LinkValue => ({ type: 'email', target });
const tel = (target: string): LinkValue => ({ type: 'tel', target });
const contact = (text: string) => contactInText(text) as Contact;

describe('contact text and links', () => {
  it('reads addresses and numbers, and leaves labels as labels', () => {
    expect(contactInText(' design@kloof.example ')).toEqual({ kind: 'email', address: 'design@kloof.example' });
    expect(contactInText('+1 202 555 0142')).toEqual({ kind: 'tel', digits: '+12025550142' });
    expect(contactInText('(202) 555-0142')).toEqual({ kind: 'tel', digits: '2025550142' });
    // Numbers pasted with non-breaking spaces or hyphens read the same; a 00 prefix dials as written.
    expect(contactInText('+1\u00a0202\u202f555\u00a00142')).toEqual({ kind: 'tel', digits: '+12025550142' });
    expect(contactInText('202\u2011555\u20100142')).toEqual({ kind: 'tel', digits: '2025550142' });
    expect(contactInText('0044 20 7946 0018')).toEqual({ kind: 'tel', digits: '00442079460018' });
    // A bracketed trunk zero is left out from abroad, except in countries whose numbers keep it; the other
    // reading still counts as the same number.
    expect(contactInText('+44 (0)20 7946 0018')).toEqual({ kind: 'tel', digits: '+442079460018', alt: '+4402079460018' });
    expect(contactInText('+39 (0)6 3691 2666')).toEqual({ kind: 'tel', digits: '+390636912666', alt: '+39636912666' });
    expect(contactInText('+49(0) 8151/998 94 94')).toEqual({ kind: 'tel', digits: '+4981519989494', alt: '+49081519989494' });
    expect(contactInText('(0)20 7946 0018')).toEqual({ kind: 'tel', digits: '02079460018' });
    // A slash between two whole numbers lists two of them; a slash after an area code is one number.
    expect(contactInText('030 / 123 456 78')).toEqual({ kind: 'tel', digits: '03012345678' });
    expect(contactInText('021 555 0142 / 082 555 0199')).toBeNull();
    for (const label of [
      'Call reception',
      'Email us',
      '',
      'Monday to Friday, 9am – 5pm',
      '12 Harbour Lane, Millbrook',
      '911',
      '2026',
      '+1 202 555 0142 ext 4',
      'a@b',
      'design@kloof.example?subject=Hi',
      '1234 5678 9012 3456',
      '911\n988\n211',
      '2026\t05\t31'
    ])
      expect(contactInText(label), label).toBeNull();
  });

  it('treats one number written for home and abroad as the same number', () => {
    expect(sameContact(contact('+1 555 0134'), contact('+15550134'))).toBe(true);
    expect(sameContact(contact('(202) 555-0142'), contact('+12025550142'))).toBe(true);
    expect(sameContact(contact('1 (202) 555-0142'), contact('+12025550142'))).toBe(true);
    expect(sameContact(contact('020 7946 0018'), contact('+442079460018'))).toBe(true);
    expect(sameContact(contact('0044 20 7946 0018'), contact('+442079460018'))).toBe(true);
    expect(sameContact(contact('02 9876 5432'), contact('+61298765432'))).toBe(true);
    expect(sameContact(contact('+44 (0)20 7946 0018'), contact('+442079460018'))).toBe(true);
    expect(sameContact(contact('+39 (0)6 3691 2666'), contact('+390636912666'))).toBe(true);
    expect(sameContact(contact('+12025550142'), contact('555-0142'))).toBe(true);
    // A local number without its area code is that number too.
    expect(sameContact(contact('555-0142'), contact('+12025550142'))).toBe(true);
    expect(sameContact(contact('Design@Kloof.example'), contact('design@kloof.example'))).toBe(true);
    // Two international numbers are the same only digit for digit.
    expect(sameContact(contact('+1 202 555 0142'), contact('+44 202 555 0142'))).toBe(false);
    expect(sameContact(contact('(202) 555-0199'), contact('+12025550142'))).toBe(false);
    expect(sameContact(contact('design@kloof.example'), contact('+12025550142'))).toBe(false);
  });

  it('moves a link only from text that showed it to text that shows something else', () => {
    expect(followText('design@kloof.example', 'bookings@kloof.example', email('design@kloof.example'))).toEqual(
      email('bookings@kloof.example')
    );
    expect(followText('+1 555 0134', '+1 202 555 0142', tel('+15550134'))).toEqual(tel('+12025550142'));
    // A deliberate label, a pair that already disagreed, and a change of formatting leave the link alone.
    expect(followText('+1 555 0134', 'Call reception', tel('+15550134'))).toBeNull();
    expect(followText('Call reception', '+1 202 555 0142', tel('+15550134'))).toBeNull();
    expect(followText('bookings@kloof.example', 'info@kloof.example', email('design@kloof.example'))).toBeNull();
    expect(followText('+1 555 0134', '+1 (555) 0134', tel('+15550134'))).toBeNull();
    expect(followText('+44 20 7946 0018', '+44 (0)20 7946 0018', tel('+442079460018'))).toBeNull();
    expect(followText('+39 06 3691 2666', '+39 (0)6 / 3691 2666', tel('+390636912666'))).toBeNull();
    expect(followText('+39 06 3691 2666', '+39 (0)6 9999 0000', tel('+390636912666'))).toEqual(tel('+390699990000'));
    // A link that dialled the other reading of the zero keeps doing so.
    expect(followText('+225 (0) 7 00 26 96 25', '+225 (0) 7 11 22 33 44', tel('+2250700269625'))).toEqual(tel('+2250711223344'));
    expect(followText('+33 (0)1 42 68 53 00', '+33 (0)1 42 68 53 99', tel('+330142685300'))).toEqual(tel('+330142685399'));
    // A trunk zero pasted after a non-breaking hyphen is left out as well (#905).
    expect(followText('+44 20 7946 0018', '+44\u2011(0)20 7946 0019', tel('+442079460018'))).toEqual(tel('+442079460019'));
    // A second number added beside the first is not one number to dial.
    expect(followText('021 555 0142', '021 555 0142 / 082 555 0199', tel('+27215550142'))).toBeNull();
    expect(followText('555-0142', '555-0142 555-0199', tel('5550142'))).toBeNull();
    expect(followText('020 7946 0018', '020 7946 0018 / 123', tel('+442079460018'))).toBeNull();
    // An existing mismatch on a phone stays too.
    expect(followText('+1 202 555 0199', '+1 202 555 0123', tel('+15550134'))).toBeNull();
    expect(followText('hello@example.com', 'Hello@Example.com', email('hello@example.com'))).toBeNull();
    // Only email and phone links take part.
    expect(followText('hello@example.com', 'bookings@kloof.example', { type: 'url', target: 'https://example.com' })).toBeNull();
  });

  it('keeps what the link adds when it moves', () => {
    expect(
      followText('design@kloof.example', 'bookings@kloof.example', {
        type: 'email',
        target: 'design@kloof.example?subject=Booking%20request',
        newTab: true
      })
    ).toEqual({ type: 'email', target: 'bookings@kloof.example?subject=Booking%20request', newTab: true });
    // A number written for home keeps the country code its link dialled, when it is the same shape of number.
    expect(followText('(202) 555-0142', '(202) 555-0199', tel('+12025550142'))).toEqual(tel('+12025550199'));
    expect(followText('020 7946 0018', '020 7946 0999', tel('+442079460018'))).toEqual(tel('+442079460999'));
    expect(followText('1 (202) 555-0142', '1 (202) 555-0199', tel('+12025550142'))).toEqual(tel('+12025550199'));
    // A shorter number may have lost its area code, and a number with its own + brings its own country code.
    expect(followText('(202) 555-0142', '555-0199', tel('+12025550142'))).toEqual(tel('5550199'));
    expect(followText('(202) 555-0142', '+44 20 7946 0018', tel('+12025550142'))).toEqual(tel('+442079460018'));
    // A 00 number dials as written: it may carry a carrier code rather than a country code.
    expect(followText('030 1234 5678', '0045 32 12 34 56', tel('+493012345678'))).toEqual(tel('004532123456'));
    // The bracketed zero is dialled only where numbers keep it.
    expect(followText('+39 (0)6 3691 2666', '+39 (0)6 9999 0000', tel('+390636912666'))).toEqual(tel('+390699990000'));
    expect(followText('+44 (0)20 7946 0018', '+44 (0)20 7946 0999', tel('+442079460018'))).toEqual(tel('+442079460999'));
    expect(followText('555-0142', '555-0199', tel('+12025550142'))).toEqual(tel('+12025550199'));
    expect(followText('+1 555 0134', '+1\u00a0202\u00a0555\u00a00142', tel('+15550134'))).toEqual(tel('+12025550142'));
    // A subject an older document stored raw is escaped, so the moved link stays valid.
    expect(followText('design@kloof.example', 'bookings@kloof.example', email('design@kloof.example?subject=Ask @reception'))).toEqual(
      email('bookings@kloof.example?subject=Ask%20%40reception')
    );
  });

  it('joins the lines of one-line text, unless each line is an address or number of its own', () => {
    expect(joinedLines('+1 202\n555 0142')).toBe('+1 202 555 0142');
    expect(joinedLines('555-0142\n555-0199')).toBeNull();
    expect(joinedLines('hello@example.com\n+1 555 0134')).toBeNull();
    expect(joinedLines('Call us')).toBe('Call us');
  });

  it('changes the kind of link when the text changes kind', () => {
    expect(followText('design@kloof.example', '+1 202 555 0142', { type: 'email', target: 'design@kloof.example?subject=Hi' })).toEqual(
      tel('+12025550142')
    );
    expect(followText('+1 555 0134', 'bookings@kloof.example', tel('+15550134'))).toEqual(email('bookings@kloof.example'));
  });

  it('reports a mismatch only between two real addresses or numbers', () => {
    expect(contactMismatch('bookings@kloof.example', email('design@kloof.example'))).toEqual({
      kind: 'email',
      shown: 'bookings@kloof.example',
      opens: 'mailto:design@kloof.example',
      repair: email('bookings@kloof.example')
    });
    expect(contactMismatch('+1 202 555 0142', tel('+15550134'))).toEqual({
      kind: 'tel',
      shown: '+1 202 555 0142',
      opens: 'tel:+15550134',
      repair: tel('+12025550142')
    });
    expect(contactMismatch('+1 202 555 0142', email('design@kloof.example'))).toMatchObject({
      kind: 'tel',
      opens: 'mailto:design@kloof.example',
      repair: tel('+12025550142')
    });
    expect(contactMismatch('bookings@kloof.example', email('design@kloof.example'))?.opens).toBe('mailto:design@kloof.example');
    // A link target is read exactly as the export dials it: a stored trunk zero is left out from abroad, and kept
    // where numbers keep it, so only the second is a different number.
    expect(contactMismatch('+44 20 7946 0018', tel('+44 (0)20 7946 0018'))).toBeNull();
    expect(contactMismatch('+27 21 555 0100', tel('+27 (0)21 555-0100'))).toBeNull();
    expect(contactMismatch('+39 6 3691 2666', tel('+39 (0)6 3691 2666'))).toMatchObject({
      opens: 'tel:+390636912666',
      repair: tel('+39636912666')
    });
    expect(contactMismatch('+39 (0)6 3691 2666', tel('+390699990000'))?.repair).toEqual(tel('+390636912666'));
    expect(contactMismatch('+44 (0)20 7946 0018', tel('+442079460999'))?.repair).toEqual(tel('+442079460018'));
    // A repair keeps an email link's subject.
    expect(contactMismatch('bookings@kloof.example', email('design@kloof.example?subject=Hi'))?.repair).toEqual(
      email('bookings@kloof.example?subject=Hi')
    );
    for (const [text, link] of [
      ['Call reception', tel('+15550134')],
      ['Email us', email('design@kloof.example')],
      ['hello@example.com', email('Hello@example.com?subject=Hi')],
      ['(202) 555-0142', tel('+12025550142')],
      ['1 (202) 555-0142', tel('+12025550142')],
      ['555-0142', tel('+12025550142')],
      ['+44 (0)20 7946 0018', tel('+442079460018')],
      ['+39 (0)6 3691 2666', tel('+390636912666')],
      ['+225 (0) 7 00 26 96 25', tel('+2250700269625')],
      // Text that shows the linked number and another one is a list, not a different number.
      ['555-0142 555-0199', tel('5550142')],
      ['020 7946 0018 / 123', tel('+442079460018')],
      ['hello@example.com', { type: 'none', target: '' }],
      ['hello@example.com', { type: 'page', target: 'p_home' }]
    ] as Array<[string, LinkValue]>)
      expect(contactMismatch(text, link), text).toBeNull();
  });
});

describe('numbers among a button’s words (#6075)', () => {
  const shown = (t: string) => numbersInText(t).map((n) => [t.slice(n.start, n.end), n.contact?.kind === 'tel' ? n.contact.digits : null]);

  it('finds each number with the words around it left out', () => {
    expect(shown('Call +49 30/1234567')).toEqual([['+49 30/1234567', '+49301234567']]);
    expect(shown('Call us (+27 21 555 0150).')).toEqual([['+27 21 555 0150', '+27215550150']]);
    expect(shown('Ring (021) 555-0142, any time')).toEqual([['(021) 555-0142', '0215550142']]);
    expect(shown('Call 021 555 0142 / 082 555 0199')).toEqual([
      ['021 555 0142', '0215550142'],
      ['082 555 0199', '0825550199']
    ]);
    expect(shown('Call +49 30/12345678 or +49 30/1234567')).toEqual([
      ['+49 30/12345678', '+493012345678'],
      ['+49 30/1234567', '+49301234567']
    ]);
    // Too many digits for one number: still a number-like run, which no link can be matched to.
    expect(shown('Call 021 555 0142 082 555 0199')).toEqual([['021 555 0142 082 555 0199', null]]);
    // A slash between two numbers of six digits or more is two numbers; an area code before one is not.
    expect(numbersInText('Call 030 123456 / 116117', 5).map((n) => n.text)).toEqual(['030 123456', '116117']);
    expect(contactMismatch('Call 030 123456 / 116117', tel('+27215550150'))).toMatchObject({ repair: null });
    expect(shown('Call 06221/54321').map((n) => n[0])).toEqual(['06221/54321']);
    // A bracketed note after the number is words.
    expect(shown('Call +1 555 0134 (24/7)')).toEqual([['+1 555 0134', '+15550134']]);
    // A bracket the number never closes stays with the words.
    expect(shown('Call (021 555 0142, any time')).toEqual([['021 555 0142', '0215550142']]);
    // Short codes, rooms, times and dates are words.
    for (const t of [
      'Call reception',
      'Call room 12',
      'Open 9 – 5',
      'Dial 911',
      'Booking ref A1234567',
      'Open from 2026-12-14',
      'Since 14.12.2026',
      'Since 14/12/2026',
      'Since 12/25/2026',
      'Opens 2026-12-14 09:00'
    ])
      expect(shown(t), t).toEqual([]);
    // A run of digits no calendar has is a number, and so is a date-like run with no minutes after it.
    expect(shown('Call 12-34-5678')).toEqual([['12-34-5678', '12345678']]);
    expect(shown('Call 2026-12-14 09')).toEqual([['2026-12-14 09', '2026121409']]);
    // A shorter number is found when it is looked for.
    expect(numbersInText('Call 116117', 6).map((n) => n.text)).toEqual(['116117']);
  });

  it('finds the site’s number among a button’s words only when nothing else there could be a number', () => {
    const at = (t: string, v: string) => {
      const r = numberAt(t, v);
      return r && t.slice(r.start, r.end);
    };
    expect(at('Call +49 30/1234567', '+49 30/1234567')).toBe('+49 30/1234567');
    expect(at('Call us (+49 30 123 4567), for bookings', '+49 30/1234567')).toBe('+49 30 123 4567');
    expect(at('Call 116117', '116117')).toBe('116117');
    // A bracketed area code is the number's, both brackets.
    expect(at('Call (202) 555-0142 for bookings', '202-555-0142')).toBe('(202) 555-0142');
    expect(at('Call ( 202) 555-0142 for bookings', '202-555-0142')).toBe('( 202) 555-0142');
    // Typeset dashes are a number's too.
    expect(at('Call 202\u2013555\u20130142', '202-555-0142')).toBe('202\u2013555\u20130142');
    for (const [t, value] of [
      ['Call +49 30/1234567 or +49 30/12345678', '+49 30/1234567'],
      ['Call 021 555 0142 (082 555 0199)', '021 555 0142'],
      ['Call 116117 or 911', '116117'],
      ['Call +49 30/1234567 after 2026-12-14', '+49 30/1234567'],
      ['Call +49 30/1234567 or +49 30/1234567', '+49 30/1234567'],
      ['Call +49 30/12345678', '+49 30/1234567'],
      ['Call +49 30/1234567-89', '+49 30/1234567'],
      ['Call +49 30/1234567 - 89', '+49 30/1234567'],
      ['Call +44 (0)20 7946 0018', '020 7946 0018'],
      ['Call +33 1 42 68 53 00 or 01 42 68 53 00', '+33 1 42 68 53 00'],
      ['Call +33 1 42 68 53 00 or 01.42.68.53.00', '+33 1 42 68 53 00'],
      // Any other digit leaves the words to the author: a note, hours.
      ['Call +1 555 0134 (24/7)', '+1 555 0134'],
      ['Call +1 555 0134, 09.00-17.00', '+1 555 0134'],
      ['Call reception', '+49 30/1234567'],
      // A + before the digits, even spaced, makes it a longer number.
      ['Call + 1 202 555 0142', '1 202 555 0142'],
      ['Call +(1) 202 555 0142', '1 202 555 0142'],
      // A number run into an address, or too short to be told from a year or a quantity.
      ['Call or email 555-0142@example.org', '555-0142'],
      ['Call about the 2026 intake', '2026'],
      ['Call or email "555-0142"@example.org', '555-0142'],
      // A site number written like a date never rewrites a date.
      ['Bookings open 2026-12-14', '20 26 12 14'],
      ['Call about the 2026\u201312\u201314 booking', '20261214'],
      // The same number in other digits beside it.
      ['Call 020 7946 0018 (\u0660\u0662\u0660 \u0667\u0669\u0664\u0666 \u0660\u0660\u0661\u0668)', '020 7946 0018'],
      // Digits inside a word are part of it.
      ['Call reception for SKU ABC5550142XYZ', '5550142']
    ])
      expect(at(t, value), t).toBeNull();
  });

  it('flags a call button whose words show a number it does not dial, offering no guess at a repair', () => {
    expect(contactMismatch('Call +49 30/1234567', tel('+27215550150'))).toEqual({
      kind: 'tel',
      shown: 'Call +49 30/1234567',
      opens: 'tel:+27215550150',
      repair: null
    });
    expect(contactMismatch('Call +49 30/12345678 or +49 30/1234567', tel('+27215550150'))).toMatchObject({ repair: null });
    // A run too long to be one number is numbers the link doesn't dial, and none of them can be chosen.
    expect(contactMismatch('Call 021 555 0142 082 555 0199', tel('+27215550150'))).toMatchObject({ repair: null });
    expect(contactMismatch('Call 021 555 0142 082 555 0199 or 021 555 0100', tel('+27215550150'))).toMatchObject({ repair: null });
    expect(contactMismatch('Call 021 555 0100 or 021 555 0142 082 555 0199', tel('+27215550150'))).toMatchObject({ repair: null });
    expect(contactMismatch('Call reception on 2026-12-14 09:00', tel('+27215550150'))).toBeNull();
    expect(contactMismatch('Call reception after 2026-12-14 9am', tel('+27215550150'))).toBeNull();
    // A bracketed number after other digits is a number, not a note.
    expect(contactMismatch('Call 24/7 (020 7946 0018)', tel('02079460100'))).toMatchObject({ repair: null });
    expect(contactMismatch('Call +1 555 0134 (24/7)', tel('+15550199'))).toMatchObject({ repair: null });
    expect(contactMismatch('Call +1 555 0134 (24/7)', tel('+15550134'))).toBeNull();
    // A whole number shown beside a short number the link dials.
    expect(contactMismatch('030 1234567', tel('116117'))).toMatchObject({ opens: 'tel:116117', repair: null });
    // A short number the site may have counts; an emergency number or a room doesn't.
    expect(contactMismatch('Call 116117 or 911', tel('+27215550150'))).toMatchObject({ repair: null });
    expect(contactMismatch('Dial 911 or room 101', tel('+27215550150'))).toBeNull();
    // A short number the link dials is compared with the words around a number too.
    expect(contactMismatch('Call +49 (0)30/1234567', tel('116117'))).toMatchObject({ opens: 'tel:116117', repair: null });
    expect(contactMismatch('Call 116117', tel('116117'))).toBeNull();
    // A typeset dash reads as a hyphen, so the number compares as one written plainly.
    expect(contactMismatch('Call 020\u20137946\u20130018', tel('+442079460018'))).toBeNull();
    expect(contactMismatch('Call 202\u2013555\u20130142', tel('4155550199'))).toMatchObject({ repair: null });
    for (const [text, link] of [
      ['Call +27 21 555 0150', tel('+27215550150')],
      ['Call +49 30/1234567 or +49 30/12345678', tel('+49301234567')],
      ['Call +49 30/12345678 or +49 30/1234567', tel('+493012345678')],
      ['Call reception after 2026-12-14', tel('+27215550150')],
      ['Call 021 555 0150 today', tel('+27215550150')],
      ['Call +49 30/12345678 or +49 30/1234567', tel('+49301234567')],
      ['Call room 12', tel('+27215550150')],
      // An email link's words are its own to choose.
      ['Call +49 30/1234567', email('design@kloof.example')]
    ] as Array<[string, LinkValue]>)
      expect(contactMismatch(text, link), text).toBeNull();
  });
});

describe('contact details keep their link with the visible address or number', () => {
  it('moves an email link that matched the visible address to the edited address, in the export too', () => {
    let s = fresh();
    const email = item(s, 'mail');
    s = apply(s, [
      setField(s, email.id, 'value', 'design@kloof.example'),
      setField(s, email.id, 'link', { type: 'email', target: 'design@kloof.example' })
    ]);
    s = apply(s, [setField(s, email.id, 'value', 'bookings@kloof.example')]);
    expect(item(s, 'mail').value).toBe('bookings@kloof.example');
    expect(item(s, 'mail').link).toEqual({ type: 'email', target: 'bookings@kloof.example' });
    expect(exported(s)).toContain('"value":"bookings@kloof.example","link":{"href":"mailto:bookings@kloof.example"}');
    expect(exported(s)).not.toContain('mailto:design@kloof.example');
  });

  it('moves a phone link that matched the visible number to the edited number, in the export too', () => {
    let s = fresh();
    const phone = item(s, 'phone');
    expect(phone.link).toEqual({ type: 'tel', target: '+15550134' });
    s = apply(s, [setField(s, phone.id, 'value', '+1 202 555 0142')]);
    expect((item(s, 'phone').link as LinkValue).type).toBe('tel');
    expect(exported(s)).toContain('"value":"+1 202 555 0142","link":{"href":"tel:+12025550142"}');
    expect(exported(s)).not.toContain('tel:+15550134');
  });

  it('keeps the destination when the visible text becomes a deliberate label', () => {
    let s = fresh();
    const phone = item(s, 'phone');
    s = apply(s, [setField(s, phone.id, 'value', 'Call reception')]);
    expect(item(s, 'phone').value).toBe('Call reception');
    expect(item(s, 'phone').link).toEqual({ type: 'tel', target: '+15550134' });
  });

  it('keeps the footer contact links with their visible text', () => {
    let s = fresh();
    const f = footer(s);
    const mail = (f.props.contact as ListItem[]).find((i) => (i.link as LinkValue).type === 'email')!;
    s = apply(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: f.id,
        prop: 'contact',
        itemId: mail.id,
        field: 'label',
        value: 'bookings@kloof.example'
      }
    ]);
    const after = (footer(s).props.contact as ListItem[]).find((i) => i.id === mail.id)!;
    expect(after.link).toEqual({ type: 'email', target: 'bookings@kloof.example' });
    const call = (footer(s).props.contact as ListItem[]).find((i) => (i.link as LinkValue).type === 'tel')!;
    s = apply(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: f.id,
        prop: 'contact',
        itemId: call.id,
        field: 'label',
        value: '+1 202 555 0142'
      }
    ]);
    const layout = generateProject(s).get('src/routes/+layout.svelte')!;
    expect(layout).toContain('"label":"bookings@kloof.example","link":{"href":"mailto:bookings@kloof.example"}');
    expect(layout).toContain('"label":"+1 202 555 0142","link":{"href":"tel:+12025550142"}');
  });

  it('keeps an older link with a raw subject valid when it follows its address', () => {
    const s = fresh();
    const mail = item(s, 'mail');
    // Written before links were validated: the engine would refuse this target today.
    (s.pages[contactPage(s)].nodes[details(s).id] as InstanceNode).props.items = items(s).map((i) =>
      i.id === mail.id ? { ...i, link: email('hello@example.com?subject=Ask @reception') } : i
    );
    const r = applyOperations(s, [setField(s, mail.id, 'value', 'bookings@kloof.example')]);
    expect(item(r.state, 'mail').link).toEqual(email('bookings@kloof.example?subject=Ask%20%40reception'));
    expect(r.results).toEqual([{ followed: ['link'] }]);
  });

  it('pairs each repeated link with the item fields it shows and opens', () => {
    const s = fresh();
    expect(itemLinkPairs(s.components[details(s).definitionId], 'items')).toEqual([{ text: 'value', link: 'link' }]);
    expect(itemLinkPairs(s.components[footer(s).definitionId], 'contact')).toEqual([{ text: 'label', link: 'link' }]);
    // The Contact method caption ("Email") is not what the link shows, even when it reads like an address.
    expect(itemLinkPairs(s.components[details(s).definitionId], 'heading')).toEqual([]);
    const code = Object.values(release().components).find((d) => d.kind === 'code')!;
    expect(itemLinkPairs(code, Object.keys(code.properties).find((k) => code.properties[k].type === 'list') ?? 'links')).toEqual([]);
  });

  it('knows an item’s words shown on a link to somewhere else as shared (#6075)', () => {
    const s = release();
    const shipped = s.components[details(s).definitionId];
    const list = (source: string) => itemSharedTexts({ ...shipped, source } as ComponentDefinition, 'items');
    const call = `<SoLink data-so-text={so_text?.('items.value', item.id)} link={item.link}>{item.value}</SoLink>`;
    const chat = `<SoLink data-so-text={so_text?.('items.value', item.id)} link={whatsapp}>{item.value}</SoLink>`;
    expect(list(`{#each items as item}${call}{/each}`)).toEqual(new Set());
    // A managed design's item words read anywhere but their own link (a card's text beside a fixed link) are shared.
    const repeat = (extra: boolean) =>
      itemSharedTexts(
        managedDesign(shipped, (b) =>
          b.el('root', 'section', { name: 'Section' }, [
            b.repeat('rows', 'items', [
              b.el('row', 'li', { name: 'Row' }, [
                b.link('call', itemField('link'), itemField('value'), 'plain', { name: 'Call' }),
                ...(extra ? [b.text('card', 'p', itemField('value'), { name: 'Card' })] : [])
              ])
            ])
          ])
        ),
        'items'
      );
    expect(repeat(false)).toEqual(new Set());
    expect(repeat(true)).toEqual(new Set(['value']));
    expect(list(`{#each items as item}${call}${chat}{/each}`)).toEqual(new Set(['value']));
    // However the other link lays the words out.
    const spanned = `<SoLink data-so-text={so_text?.('items.value', item.id)} link={whatsapp}><span>{item.value}</span></SoLink>`;
    expect(list(`{#each items as item}${call}${spanned}{/each}`)).toEqual(new Set(['value']));
    // Also on a link to another of the item's own fields.
    const other = `<SoLink data-so-text={so_text?.('items.value', item.id)} link={item.chat}><span>{item.value}</span></SoLink>`;
    expect(list(`{#each items as item}${call}${other}{/each}`)).toEqual(new Set(['value']));
    // And on a link whose spread could set its destination.
    const spread = `<SoLink {...buttonAttrs} data-so-text={so_text?.('items.value', item.id)} link={item.chat}>{item.value}</SoLink>`;
    expect(list(`{#each items as item}${call}${spread}{/each}`)).toEqual(new Set(['value']));
    // And on a tag that is no SoLink, which the editor's marker still names.
    const plain = `<a href="tel:+442079460018" data-so-text={so_text?.('items.value', item.id)}>{item.value}</a>`;
    expect(list(`{#each items as item}${call}${plain}{/each}`)).toEqual(new Set(['value']));
    // A list's link with a shorthand attribute pairs nothing, as before the shorthand was read.
    const short = `<SoLink {appearance} data-so-text={so_text?.('items.value', item.id)} link={item.link}>{item.value}</SoLink>`;
    expect(itemLinkPairs({ ...shipped, source: `{#each items as item}${short}{/each}` } as ComponentDefinition, 'items')).toEqual([]);
    // The call pair itself is still the editor's to follow.
    expect(itemLinkPairs({ ...shipped, source: `{#each items as item}${call}${chat}{/each}` } as ComponentDefinition, 'items')).toEqual([
      { text: 'value', link: 'link' }
    ]);
  });

  it('pairs a button’s words and destination when both are properties of the design’s own (#6075)', () => {
    // The release draws Contact details' action as a marked SoLink of its own two properties.
    const s = release();
    const shipped = s.components[details(s).definitionId];
    expect(propLinkPairs(shipped)).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // A managed design's link whose words and destination read the design's own properties.
    const managed = managedDesign(shipped, (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.text('heading', 'h2', prop('heading'), { name: 'Heading' }),
        b.link('action', prop('actionLink'), prop('actionLabel'), 'primary', { name: 'Action' })
      ])
    );
    expect(propLinkPairs(managed)).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // Words the design also hands on to a section inside it may show there beside another destination.
    const nested = structuredClone(managed);
    nested.tree!.nodes.nested = {
      id: 'nested',
      kind: 'instance',
      definitionId: 'c_other',
      props: { label: { $prop: 'actionLabel' } }
    } as unknown as GraphNode;
    expect(propLinkPairs(nested)).toEqual([]);
    // So does an object's whole value handed on, for every field of it.
    const withAction = {
      ...shipped,
      properties: {
        ...shipped.properties,
        action: {
          type: 'object',
          label: 'Action',
          fields: { label: shipped.properties.actionLabel, link: shipped.properties.actionLink },
          default: {}
        }
      }
    } as unknown as ComponentDefinition;
    const objectLink = managedDesign(withAction, (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.link('main', { $prop: 'action', field: 'link' }, { $prop: 'action', field: 'label' }, 'primary', { name: 'Main' })
      ])
    );
    expect(propLinkPairs(objectLink, { object: 'action' })).toEqual([{ text: 'label', link: 'link' }]);
    const forwarded = structuredClone(objectLink);
    forwarded.tree!.nodes.nested = {
      id: 'nested',
      kind: 'instance',
      definitionId: 'c_other',
      props: { action: { $prop: 'action' } }
    } as unknown as GraphNode;
    expect(propLinkPairs(forwarded, { object: 'action' })).toEqual([]);
    expect(propLinkPairs(nested, { every: true })).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // One text shown with two destinations belongs to neither, unless every pair is asked for.
    const twice = managedDesign(shipped, (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.link('one', prop('actionLink'), prop('actionLabel'), 'primary', { name: 'One' }),
        b.link('two', prop('actionLink'), prop('heading'), 'primary', { name: 'Two' })
      ])
    );
    expect(propLinkPairs(twice)).toEqual([]);
    expect(propLinkPairs(twice, { every: true })).toEqual([
      { text: 'actionLabel', link: 'actionLink' },
      { text: 'heading', link: 'actionLink' }
    ]);
    // Words shown with two destinations belong to neither.
    const both = { ...shipped, properties: { ...shipped.properties, otherLink: shipped.properties.actionLink } } as ComponentDefinition;
    const shared = managedDesign(both, (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.link('one', prop('actionLink'), prop('actionLabel'), 'primary', { name: 'One' }),
        b.link('two', prop('otherLink'), prop('actionLabel'), 'primary', { name: 'Two' })
      ])
    );
    expect(propLinkPairs(shared)).toEqual([]);
    // Words also shown on a link to an address of its own are shared too.
    const fixed = managedDesign(shipped, (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.link('one', prop('actionLink'), prop('actionLabel'), 'primary', { name: 'One' }),
        b.link('two', { type: 'tel', target: '2025550142' }, prop('actionLabel'), 'primary', { name: 'Two' })
      ])
    );
    expect(propLinkPairs(fixed)).toEqual([]);
    expect(propLinkPairs(fixed, { every: true })).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    expect(propLinkPairs(shared, { every: true })).toEqual([
      { text: 'actionLabel', link: 'actionLink' },
      { text: 'actionLabel', link: 'otherLink' }
    ]);
    expect(propLinkPairs(fresh().components[details(s).definitionId])).toEqual([]);
    // A code component takes the properties a link shows from `$props()`, as Foundation's do.
    const PROPS = `<script>let { heading, actionLabel = '', actionLink = null, link = null, stickyLink = null, ...rest } = $props();</script>`;
    const code = (source: string) => ({ ...shipped, source: PROPS + source }) as ComponentDefinition;
    const marked = `<SoLink link={actionLink} data-so-text={so_text?.('actionLabel')}>{actionLabel}</SoLink>`;
    expect(propLinkPairs(code(marked))).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // A project's own hand-written component keeps its words: what its markup shows can't be told from its source.
    expect(propLinkPairs({ ...code(marked), owner: 'project' } as ComponentDefinition)).toEqual([]);
    // Foundation's shorthand for a property named as the attribute, `{link}`, is that property.
    const linked = { ...shipped, properties: { ...shipped.properties, link: shipped.properties.actionLink } } as ComponentDefinition;
    expect(
      propLinkPairs({
        ...linked,
        source: `${PROPS}<SoLink data-so-text={so_text?.('actionLabel')} {link} appearance="text">{actionLabel}</SoLink>`
      } as ComponentDefinition)
    ).toEqual([{ text: 'actionLabel', link: 'link' }]);
    expect(
      propLinkPairs({
        ...linked,
        source: `${PROPS}<SoLink data-so-text={so_text?.('actionLabel')} {...rest} {link}>{actionLabel}</SoLink>`
      } as ComponentDefinition)
    ).toEqual([]);
    // A spread is read past, whatever its strings hold, and the links after it still pair.
    expect(propLinkPairs(code(`<SoLink {...{ title: 'Call O\\'Brien' }} link={actionLink}>x</SoLink>${marked}`))).toEqual([
      { text: 'actionLabel', link: 'actionLink' }
    ]);
    // A destination the script doesn't take from the placement under its own name is not the placement's; a helper's
    // own value of the same name inside a function changes nothing.
    const scripted = (script: string) =>
      propLinkPairs({ ...shipped, source: `<script>${script}</script>${marked}` } as ComponentDefinition);
    expect(scripted(`let { actionLabel, actionLink: officeLink } = $props(); const { actionLink } = hotline;`)).toEqual([]);
    expect(scripted(`let { actionLabel } = $props(); const actionLink = $derived(hotline);`)).toEqual([]);
    expect(scripted(`const x = 1;`)).toEqual([]);
    // A destination the script assigns again shows the script's value.
    expect(scripted(`let { actionLabel, actionLink } = $props(); actionLink = { type: 'tel', target: '1' };`)).toEqual([]);
    // An unmarked output of the same words shows them on another link.
    expect(
      propLinkPairs({
        ...shipped,
        source: `${PROPS}${marked}<a href="tel:+442079460018">{actionLabel}</a>`
      } as ComponentDefinition)
    ).toEqual([]);
    // The design's words beside a destination the script makes are shown somewhere else too.
    expect(
      propLinkPairs({
        ...shipped,
        source: `<script>let { actionLabel, actionLink } = $props(); const fixedLink = { type: 'tel', target: '1' };</script>${marked}<SoLink link={fixedLink} data-so-text={so_text?.('actionLabel')}>{actionLabel}</SoLink>`
      } as ComponentDefinition)
    ).toEqual([]);
    // A default with an escaped quote is read to its end.
    expect(scripted(`let { actionLabel = 'Call O\\'Brien', actionLink, so_text } = $props();`)).toEqual([
      { text: 'actionLabel', link: 'actionLink' }
    ]);
    // Comments and a type for the properties say nothing about which the script takes.
    expect(
      scripted(
        `let { actionLabel, /* where it calls */ actionLink = null }: { actionLabel: string; so_text?: (n: string) => string } = $props();`
      )
    ).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    expect(
      scripted(
        `let { actionLabel = 'Call', actionLink = { type: 'tel', target: '' } } = $props(); function to(item) { const actionLink = item.link; return actionLink; }`
      )
    ).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // A block that closes before the link leaves it outside, whatever the block names.
    for (const source of [`{#each rows as actionLink}x{/each}${marked}`])
      expect(propLinkPairs(code(source)), source).toEqual([{ text: 'actionLabel', link: 'actionLink' }]);
    // Words a button inside a block shows with another destination are shared, so neither button's pair is one.
    const sticky = { ...shipped, properties: { ...shipped.properties, stickyLink: shipped.properties.actionLink } } as ComponentDefinition;
    const stuck = `${PROPS}${marked}{#snippet bar()}<SoLink link={stickyLink} data-so-text={so_text?.('actionLabel')}>{actionLabel}</SoLink>{/snippet}`;
    expect(propLinkPairs({ ...sticky, source: stuck } as ComponentDefinition)).toEqual([]);
    // So does one inside a block whose destination the script makes.
    const local = `${PROPS}${marked}{#snippet bar()}<SoLink link={whatsappLink} data-so-text={so_text?.('actionLabel')}>{actionLabel}</SoLink>{/snippet}`;
    expect(propLinkPairs({ ...shipped, source: local } as ComponentDefinition)).toEqual([]);
    // And one on a tag that is no SoLink, which the editor's marker still names.
    const anchor = `${PROPS}${marked}<a href="tel:4155550199" data-so-text={so_text?.('actionLabel')}>{actionLabel}</a>`;
    expect(propLinkPairs({ ...shipped, source: anchor } as ComponentDefinition)).toEqual([]);
    // A snippet that takes nothing names nothing of its own (#6410), so the button in it is a pair of its own too, and
    // Project health checks each.
    expect(propLinkPairs({ ...sticky, source: stuck } as ComponentDefinition, { every: true })).toEqual([
      { text: 'actionLabel', link: 'actionLink' },
      { text: 'actionLabel', link: 'stickyLink' }
    ]);
    // A marker naming another field, a value the markup makes itself, a link inside a loop or snippet, or an href of its
    // own pairs nothing.
    for (const source of [
      `<SoLink link={actionLink} data-so-text={so_text?.('heading')}>{actionLabel}</SoLink>`,
      `{@const actionLabel = 'Call'}${marked}`,
      `{@const actionLink = { type: 'tel', target: '1' }}${marked}`,
      `{@const { actionLink } = regionalOffice}${marked}`,
      `{#await regionalLink then actionLink}${marked}{/await}`,
      `{#snippet button(actionLabel)}${marked}{/snippet}`,
      // Another output of the same name anywhere, a block's own included, may show the words elsewhere.
      `{#snippet caption(actionLabel)}<p>{actionLabel}</p>{/snippet}${marked}`,
      `{#each rows as actionLink}${marked}{/each}`,
      `{#each rows as actionLabel}<!-- {/each} -->${marked}{/each}`,
      `{#each routes as actionLink, i ('route as ' + i)}${marked}{/each}`,
      `{#each routes as [actionLink, kind = fallback as Kind] (actionLink.target)}${marked}{/each}`,
      // Inside any loop, whatever it names.
      `{#each rowsFor(actionLabel) as row}${marked}{/each}`,
      `<script>const opener = '<!--';</script>{#each routes as actionLink}<!-- note -->${marked}{/each}`,
      `<SoLink href="/x" link={actionLink} data-so-text={so_text?.('actionLabel')}>{actionLabel}</SoLink>`
    ])
      expect(propLinkPairs(code(source)), source).toEqual([]);
  });

  it('pairs a header’s call link that shows its number beside an icon or inside a snippet (#6410)', () => {
    const s = release();
    const shipped = s.components[details(s).definitionId];
    const script = (more = '') =>
      `<script>let { heading, actionLabel = '', actionLink = null, so_text } = $props(); let menu = $state(); let openSub = $state(null);
	function closeMenu() { if (menu?.open) menu.open = false; }
	/** Choosing a link closes the menus. */
	function chose() { closeMenu(); openSub = null; }${more}</script>`;
    const code = (source: string, more?: string) => ({ ...shipped, source: script(more) + source }) as ComponentDefinition;
    // Cruet: the number in a marked element beside a phone icon, on a link whose click closes the menu.
    const cruet = `<SoLink link={actionLink} appearance="plain" data-siteorigin-event={actionLink.event} onclick={chose} class={['so-header__phone', so_o?.phone]}>
		<SoIcon name="phone" />
		<bdi class="so-header__number" data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi>
	</SoLink>`;
    // Purlin: the same words and link in two snippets that take nothing, one marked on the link and one on a span in it.
    const purlin = `{#if a}{@render noticeLine()}{/if}{#if b}{@render callLink()}{/if}
{#snippet noticeLine()}<p><span>{notice}</span>{#if shown}<SoLink data-so-text={so_text?.('actionLabel')} link={actionLink} data-siteorigin-event={actionLink.event} onclick={chose} class={['so-header__notice-link']}>{actionLabel}</SoLink>{/if}</p>{/snippet}
{#snippet callLink()}<SoLink link={actionLink} appearance="plain" onclick={chose} class={['so-header__call']}><span class="so-header__call-text" data-so-text={so_text?.('actionLabel')}>{actionLabel}</span></SoLink>{/snippet}`;
    const pair = [{ text: 'actionLabel', link: 'actionLink' }];
    expect(propLinkPairs(code(cruet))).toEqual(pair);
    expect(propLinkPairs(code(purlin))).toEqual(pair);
    // A click handler that could send the visitor elsewhere, or isn't the script's own, still decides the destination.
    for (const more of [
      `\n\tfunction go() { location.href = '/x'; }`,
      `\n\tfunction go() { closeMenu(); window.open(actionLink.href); }`,
      `\n\tfunction go() { navigate(); }`,
      `\n\tfunction go() { routes[selected](); }`,
      `\n\tfunction go() { closeMenu()(); }`,
      `\n\tfunction go() { around(); }\n\tfunction around() { go(); away(); }`,
      `\n\tfunction go() { of(); }\n\tfunction of() { location.href = next; }`,
      `\n\tfunction go() { of?.(); }\n\tfunction of() { location.href = next; }`,
      `\n\tfunction go() { tidy(); }\n\tfunction other() { function tidy() {} }\n\tfunction tidy(ignored) { location.href = next; }`,
      `\n\tfunction go() { openSub = /}/; away(); }`,
      `\n\tfunction go(event) { event.preventDefault(); }`,
      `\n\tfunction go() { closeMenu(); }\n\tgo = () => { history.back(); };`,
      `\n\tfunction go() { away(); }\n\tfunction away() { document.location.assign('/x'); }`
    ])
      expect(propLinkPairs(code(cruet.replace('onclick={chose}', 'onclick={go}'), more)), more).toEqual([]);
    expect(propLinkPairs(code(cruet.replace('onclick={chose}', 'onclick={(e) => e.preventDefault()}')))).toEqual([]);
    // The marked element must show the words alone: other words beside it, an attribute that can change what it shows,
    // or a marker naming something else pairs nothing.
    for (const content of [
      `<SoIcon name="phone" /><bdi data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi> today`,
      `<SoIcon name={icon} /><bdi data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi>`,
      `<OtherNumber kind="main" /><bdi data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi>`,
      `<div data-so-text={so_text?.('actionLabel')}>{actionLabel}</div>`,
      `<bdi hidden data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi>`,
      `<bdi data-so-text={so_text?.('heading')}>{actionLabel}</bdi>`,
      `<bdi data-so-text={so_text?.('actionLabel')}>{heading}</bdi>`,
      `<span><bdi data-so-text={so_text?.('actionLabel')}>{actionLabel}</bdi></span>`
    ])
      expect(propLinkPairs(code(`<SoLink link={actionLink}>${content}</SoLink>`)), content).toEqual([]);
    // A snippet that takes something may name the words or the link itself, as may a snippet of that name, which stands
    // in for the property, and a loop repeats them, as before.
    for (const block of [
      `{#snippet callLink(actionLink)}${cruet}{/snippet}`,
      `{#snippet outer(row)}{#snippet inner()}{/snippet}${cruet}{/snippet}`,
      `{#snippet outer(actionLink)}{#snippet inner()}${cruet}{/snippet}{/snippet}`,
      cruet.replace('onclick={chose}', 'children={alternate}'),
      `{#if a}{#snippet actionLink()}<b>x</b>{/snippet}${cruet}{/if}`,
      `{#each rows as row}${cruet}{/each}`
    ])
      expect(propLinkPairs(code(block)), block).toEqual([]);
    // Markup laid out another way, or a comment that names such a snippet, changes nothing.
    const loose = cruet.replace('name="phone"', "name='phone'").replace('>{actionLabel}<', '>\n\t{actionLabel}\n<');
    expect(propLinkPairs(code(`<!-- {#snippet actionLink()} -->${loose}`))).toEqual(pair);

    // Nor does a snippet of that name in a branch the link is not in; one later in its own block still stands in.
    const named = '{#snippet actionLink()}<b>x</b>{/snippet}';
    for (const other of [`{#if a}${named}{/if}${cruet}`, `{#if a}${named}{:else}${cruet}{/if}`, `${cruet}{#if a}${named}{/if}`])
      expect(propLinkPairs(code(other)), other).toEqual(pair);
    for (const own of [`{#if a}${cruet}${named}{/if}`, `{#if a}${named}{#if b}${cruet}{/if}{/if}`])
      expect(propLinkPairs(code(own)), own).toEqual([]);

    // However many other links, with handlers of their own, come first.
    const others = Array.from({ length: 400 }, (_, i) => `<SoLink link={actionLink} onclick={go${i}}>x</SoLink>`).join('');
    expect(propLinkPairs(code(others + cruet))).toEqual(pair);
    // A snippet whose name only starts like the link's property is another.
    expect(propLinkPairs(code(`{#snippet actionLinké()}x{/snippet}${cruet}`))).toEqual(pair);

    // Placed on a page, the header warns while its words show one number and its link dials another, and not once they
    // agree, for a deliberate label, or for the same number written another way.
    for (const source of [cruet, purlin]) {
      let state = structuredClone(s);
      state.components[shipped.id] = code(source);
      const set = (label: string, target: string) =>
        (state = apply(state, [
          {
            type: 'instance.setProp',
            owner: { kind: 'page', id: contactPage(state) },
            nodeId: details(state).id,
            prop: 'actionLabel',
            value: label
          },
          {
            type: 'instance.setProp',
            owner: { kind: 'page', id: contactPage(state) },
            nodeId: details(state).id,
            prop: 'actionLink',
            value: tel(target)
          }
        ]));
      set('Call +1 202 555 0148', '+15550142');
      expect(contactLinkDiagnostics(state)).toMatchObject([
        { code: 'CONTACT_LINK_MISMATCH', nodeId: details(state).id, at: { prop: 'actionLabel' } }
      ]);
      set('Call +1 (202) 555-0148', '+12025550148');
      expect(contactLinkDiagnostics(state)).toEqual([]);
      set('Call reception', '+15550142');
      expect(contactLinkDiagnostics(state)).toEqual([]);
    }
  });

  it('follows an item patch that names the text but not the link, and says which link moved', () => {
    const s = fresh();
    const phone = item(s, 'phone');
    const r = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contactPage(s) },
        nodeId: details(s).id,
        prop: 'items',
        itemId: phone.id,
        value: { value: '+1 202 555 0142' }
      }
    ]);
    expect(item(r.state, 'phone').link).toEqual(tel('+12025550142'));
    expect(r.results).toEqual([{ followed: ['link'] }]);
    // A formatting change keeps the stored link and moves nothing.
    const again = applyOperations(r.state, [setField(r.state, phone.id, 'value', '+1 (202) 555-0142')]);
    expect(item(again.state, 'phone').link).toEqual(tel('+12025550142'));
    expect(again.results).toEqual([{}]);
  });

  it('leaves the link when an edit lists a second number on another line', () => {
    const s = fresh();
    const phone = item(s, 'phone');
    const r = applyOperations(s, [setField(s, phone.id, 'value', '+1 555 0134\n+1 202 555 0142')]);
    expect(item(r.state, 'phone')).toMatchObject({ value: '+1 555 0134 +1 202 555 0142', link: tel('+15550134') });
    expect(r.results).toEqual([{}]);
  });

  it('never repairs an existing mismatch on its own, and a label typed over with an address leaves the link', () => {
    let s = fresh();
    const mail = item(s, 'mail');
    s = apply(s, [setField(s, mail.id, 'link', email('design@kloof.example')), setField(s, mail.id, 'value', 'bookings@kloof.example')]);
    expect(item(s, 'mail').link).toEqual(email('design@kloof.example'));
    s = apply(s, [setField(s, mail.id, 'value', 'info@kloof.example')]);
    expect(item(s, 'mail').link).toEqual(email('design@kloof.example'));
    const phone = item(s, 'phone');
    s = apply(s, [setField(s, phone.id, 'value', 'Call reception')]);
    s = apply(s, [setField(s, phone.id, 'value', '+1 202 555 0142')]);
    expect(item(s, 'phone').link).toEqual(tel('+15550134'));
    expect(contactMismatch(item(s, 'phone').value, item(s, 'phone').link)?.opens).toBe('tel:+15550134');
  });

  it('lets a link the same batch sets win over its text, in either order and either form', () => {
    const base = (() => {
      const s = fresh();
      const mail = item(s, 'mail');
      return apply(s, [setField(s, mail.id, 'value', 'design@kloof.example'), setField(s, mail.id, 'link', email('design@kloof.example'))]);
    })();
    const mail = item(base, 'mail');
    const phone = item(base, 'phone');
    const page = { kind: 'page' as const, id: contactPage(base) };
    const patch = (itemId: string, value: Record<string, unknown>): EditOperation => ({
      type: 'instance.setProp',
      owner: page,
      nodeId: details(base).id,
      prop: 'items',
      itemId,
      value
    });
    const keepLink = [
      setField(base, mail.id, 'link', email('design@kloof.example')),
      patch(mail.id, { link: email('design@kloof.example') })
    ];
    const newText = [setField(base, mail.id, 'value', 'bookings@kloof.example'), patch(mail.id, { value: 'bookings@kloof.example' })];
    for (const k of keepLink)
      for (const t of newText)
        for (const batch of [
          [k, t],
          [t, k]
        ]) {
          // An edit to another item in the same batch still carries its own link.
          const r = applyOperations(base, [...batch, setField(base, phone.id, 'value', '+1 202 555 0142')]);
          expect(item(r.state, 'mail')).toMatchObject({ value: 'bookings@kloof.example', link: email('design@kloof.example') });
          expect(item(r.state, 'phone').link).toEqual(tel('+12025550142'));
          // The text edit itself never moved the link, even when it ran first.
          expect(r.results).toEqual([{}, {}, { followed: ['link'] }]);
        }
  });

  it('follows in a project copy of the section', () => {
    let s = fresh();
    const nodeId = details(s).id;
    const mail = item(s, 'mail');
    const owner = { kind: 'page' as const, id: contactPage(s) };
    s = apply(s, [{ type: 'component.makeUnique', owner, nodeId, name: 'Kloof contact' }]);
    const node = () => s.pages[owner.id].nodes[nodeId] as InstanceNode;
    expect(s.components[node().definitionId].owner).toBe('project');
    s = apply(s, [
      { type: 'instance.setProp', owner, nodeId, prop: 'items', itemId: mail.id, field: 'value', value: 'bookings@kloof.example' }
    ]);
    expect((node().props.items as ListItem[]).find((i) => i.id === mail.id)!.link).toEqual(email('bookings@kloof.example'));
  });
});

describe('contact links in AI edits', () => {
  it('reports the link that moved with its text as part of the same change', () => {
    const s = fresh();
    const ops: EditOperation[] = [setField(s, item(s, 'mail').id, 'value', 'bookings@kloof.example')];
    const r = applyOperations(s, ops);
    expect(describeOps(ops, s, r.state, r.results).map((c) => c.label)).toEqual([
      'Changed the value in contact methods and link in contact methods of Contact details on Contact'
    ]);
    // A label typed over the address leaves the link, and the report says only what changed.
    const label: EditOperation[] = [setField(s, item(s, 'mail').id, 'value', 'Email reception')];
    const r2 = applyOperations(s, label);
    expect(describeOps(label, s, r2.state, r2.results).map((c) => c.label)).toEqual([
      'Changed the value in contact methods of Contact details on Contact'
    ]);
  });

  it('carries the link of an item a page rewrite sends without it', () => {
    const s = fresh();
    const def = s.components[details(s).definitionId];
    const stored = items(s);
    const schema = def.properties.items as Extract<(typeof def.properties)[string], { type: 'list' }>;
    const sent = [
      { label: 'Email', value: 'bookings@kloof.example' },
      { label: 'Phone', value: 'Call reception' },
      { label: 'Studio', value: '1 Dock Road' },
      { label: 'Hours', value: 'Daily' }
    ];
    const merged = withStoredFields(schema, sent, stored);
    const moved = merged.ids.map((id, i) =>
      followStoredLinks(
        def,
        'items',
        stored.find((x) => x.id === id),
        sent[i],
        merged.items[i]
      )
    );
    expect(moved).toEqual([['link'], [], [], []]);
    expect((merged.items[0] as ListItem).link).toEqual(email('bookings@kloof.example'));
    expect((merged.items[1] as ListItem).link).toEqual(tel('+15550134'));
    // A one-line value is compared as it will be stored, with its lines joined.
    const phone = [{ label: 'Phone', value: '+1 202\n555 0142' }];
    const m1 = withStoredFields(schema, phone, stored);
    expect(
      followStoredLinks(
        def,
        'items',
        stored.find((x) => x.id === m1.ids[0]),
        phone[0],
        m1.items[0]
      )
    ).toEqual(['link']);
    expect((m1.items[0] as ListItem).link).toEqual(tel('+12025550142'));
    // Two numbers on two lines are a list, not one number to dial.
    const two = [{ label: 'Phone', value: '+1 555 0134\n+1 202 555 0142' }];
    const m3 = withStoredFields(schema, two, stored);
    expect(
      followStoredLinks(
        def,
        'items',
        stored.find((x) => x.id === m3.ids[0]),
        two[0],
        m3.items[0]
      )
    ).toEqual([]);
    expect((m3.items[0] as ListItem).link).toEqual(tel('+15550134'));
    // A link the rewrite sends is its own.
    const own = [{ label: 'Email', value: 'bookings@kloof.example', link: email('design@kloof.example') }];
    const m2 = withStoredFields(schema, own, stored);
    expect(followStoredLinks(def, 'items', stored[0], own[0], m2.items[0])).toEqual([]);
    expect((m2.items[0] as ListItem).link).toEqual(email('design@kloof.example'));
  });
});

describe('contact link edits undo as one step', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('undoes the visible address and the link it carried together', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-contact-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, fresh());
    const mail = item(session.state, 'mail');
    const r = await session.apply(
      { operations: [setField(session.state, mail.id, 'value', 'bookings@kloof.example')] },
      { label: 'Edit Value' }
    );
    expect(r.ok).toBe(true);
    expect(item(session.state, 'mail').link).toEqual({ type: 'email', target: 'bookings@kloof.example' });
    await session.undo();
    expect(item(session.state, 'mail').value).toBe('hello@example.com');
    expect(item(session.state, 'mail').link).toEqual({ type: 'email', target: 'hello@example.com' });
    expect(exported(session.state)).toContain('"value":"hello@example.com","link":{"href":"mailto:hello@example.com"}');
    await session.redo();
    expect(item(session.state, 'mail')).toMatchObject({ value: 'bookings@kloof.example', link: email('bookings@kloof.example') });
    await session.close();
  });

  it('undoes an explicit repair by itself, back to the mismatch it fixed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-contact-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, fresh());
    const mail = item(session.state, 'mail');
    await session.apply({ operations: [setField(session.state, mail.id, 'link', email('design@kloof.example'))] }, { label: 'Edit Link' });
    await session.apply({ operations: [setField(session.state, mail.id, 'value', 'bookings@kloof.example')] }, { label: 'Edit Value' });
    const mismatch = contactMismatch(item(session.state, 'mail').value, item(session.state, 'mail').link)!;
    expect(mismatch).toMatchObject({ shown: 'bookings@kloof.example', opens: 'mailto:design@kloof.example' });
    await session.apply(
      { operations: [setField(session.state, mail.id, 'link', mismatch.repair)] },
      { label: 'Use displayed email as destination' }
    );
    expect(item(session.state, 'mail').link).toEqual(email('bookings@kloof.example'));
    expect(exported(session.state)).toContain('"value":"bookings@kloof.example","link":{"href":"mailto:bookings@kloof.example"}');
    await session.undo();
    expect(item(session.state, 'mail')).toMatchObject({ value: 'bookings@kloof.example', link: email('design@kloof.example') });
    await session.undo();
    expect(item(session.state, 'mail')).toMatchObject({ value: 'hello@example.com', link: email('design@kloof.example') });
    await session.redo();
    await session.redo();
    expect(item(session.state, 'mail').link).toEqual(email('bookings@kloof.example'));
    await session.close();
  });
});

describe('contact links in the shipped theme', () => {
  it('pairs the release’s Contact details links with the value each shows', () => {
    const s = release();
    expect(itemLinkPairs(s.components[details(s).definitionId], 'items')).toEqual([{ text: 'value', link: 'link' }]);
  });

  it('pairs the release footer’s contact links with the label each shows', () => {
    const s = release();
    expect(itemLinkPairs(s.components[footer(s).definitionId], 'contact')).toEqual([{ text: 'label', link: 'link' }]);
  });

  it('moves the email link of the release’s Contact details to the edited address', () => {
    let s = release();
    s = apply(s, [setField(s, item(s, 'mail').id, 'value', 'bookings@kloof.example')]);
    expect(item(s, 'mail').link).toEqual(email('bookings@kloof.example'));
    expect(exported(s)).toContain('"value":"bookings@kloof.example","link":{"href":"mailto:bookings@kloof.example"}');
  });

  it('moves the phone link of the release’s Contact details, and keeps it for a deliberate label', () => {
    let s = release();
    const phone = item(s, 'phone');
    s = apply(s, [setField(s, phone.id, 'value', '+1 202 555 0142')]);
    expect(item(s, 'phone').link).toEqual(tel('+12025550142'));
    expect(exported(s)).toContain('"value":"+1 202 555 0142","link":{"href":"tel:+12025550142"}');
    s = apply(s, [setField(s, phone.id, 'value', 'Call reception')]);
    expect(item(s, 'phone').link).toEqual(tel('+12025550142'));
  });

  it('moves the release footer’s contact link with its label', () => {
    let s = release();
    const f = footer(s);
    const mail = (f.props.contact as ListItem[]).find((i) => (i.link as LinkValue).type === 'email')!;
    s = apply(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: f.id,
        prop: 'contact',
        itemId: mail.id,
        field: 'label',
        value: 'bookings@kloof.example'
      }
    ]);
    expect((footer(s).props.contact as ListItem[]).find((i) => i.id === mail.id)!.link).toEqual(email('bookings@kloof.example'));
  });

  it('reads the pairs of a project’s own code from the field each link’s text marker names', async () => {
    const list = (fields: string[]): PropSchema =>
      ({
        type: 'list',
        label: 'List',
        itemLabel: 'Item',
        default: [],
        fields: Object.fromEntries(
          fields.map((k): [string, PropSchema] => [
            k,
            ['link', 'url', 'alt'].includes(k)
              ? { type: 'link', label: k, default: { type: 'none', target: '' } }
              : { type: 'string', label: k, default: '' }
          ])
        )
      }) as PropSchema;
    // Resolve the placement in its own starter. Building two independent projects per source
    // dominated the CPU time of the markup scan below, even when the component ID matched.
    const code = (lines: string[]): ComponentDefinition => {
      const state = release();
      return {
        ...state.components[details(state).definitionId],
        owner: 'project',
        properties: { ways: list(['text', 'link', 'alt', 'note']), rows: list(['text', 'link']) },
        source: lines.join('\n')
      };
    };
    const pairs = (lines: string[]) => [itemLinkPairs(code(lines), 'ways'), itemLinkPairs(code(lines), 'rows')];
    const marked = (attrs: string, content = '{way.text}') => [`{#each ways as way (way.id)}<SoLink ${attrs}>${content}</SoLink>{/each}`];
    // The marker names the list and field; the link and the text are the same item's.
    expect(
      pairs(
        marked(`class="v" data-so-text={so_text?.('ways.text', way.id)} link={ way . link } aria-label={way.note}`, '\n  { way.text }\n')
      )
    ).toEqual([[{ text: 'text', link: 'link' }], []]);
    expect(pairs(marked(`data-so-text={so_text?.("rows.text", way.id)} link={way.link}`))).toEqual([[], [{ text: 'text', link: 'link' }]]);
    // A snippet that lays the text out (an address with places it may break) still shows that field (#3184); one that
    // ignores what it is given shows other words, and one the source never defines is not known to show it.
    const rendered = (snippet: string, content: string) =>
      pairs([snippet, ...marked(`data-so-text={so_text?.('ways.text', way.id)} link={way.link}`, content)]);
    const breaks = '{#snippet shown(copy)}{#each copy.split(/(?=[.])/) as part, i (i)}{#if i}<wbr />{/if}{part}{/each}{/snippet}';
    expect(rendered(breaks, '{@render shown( way.text )}')).toEqual([[{ text: 'text', link: 'link' }], []]);
    expect(rendered(breaks, '{@render shown(row.text)}')).toEqual([[], []]);
    expect(rendered('{#snippet shown(copy)}Email us{/snippet}', '{@render shown(way.text)}')).toEqual([[], []]);
    expect(rendered('{#snippet shown(copy)}{other.copy}{/snippet}', '{@render shown(way.text)}')).toEqual([[], []]);
    // Named only in a comment or in words, it is not read either.
    expect(rendered('{#snippet shown(copy)}<!-- {copy} -->Email us{/snippet}', '{@render shown(way.text)}')).toEqual([[], []]);
    expect(rendered('{#snippet shown(copy)}<span title="copy">Email us</span>{/snippet}', '{@render shown(way.text)}')).toEqual([[], []]);
    expect(rendered(breaks, '{@render other(way.text)}')).toEqual([[], []]);
    expect(rendered(breaks, '{@html way.text}')).toEqual([[], []]);
    // No marker, a marker for another field or item, or a link or text of another item, pairs nothing.
    for (const attrs of [
      `link={way.link}`,
      `data-so-text={so_text?.('ways.note', way.id)} link={way.link}`,
      `data-so-text={so_text?.('ways.text', row.id)} link={way.link}`,
      `data-so-text={so_text?.('ways.text', way.id)} link={row.link}`
    ])
      expect(pairs(marked(attrs)), attrs).toEqual([[], []]);
    expect(pairs(marked(`data-so-text={so_text?.('ways.text', way.id)} link={way.link}`, '{row.text}'))).toEqual([[], []]);
    // What a quoted attribute says is not where the link goes; one with expressions in it is not read at all.
    expect(pairs(marked(`data-note="opens link=way.link" data-so-text={so_text?.('ways.text', way.id)} link={way.alt}`))).toEqual([
      [{ text: 'text', link: 'alt' }],
      []
    ]);
    expect(pairs(marked(`data-note="opens {way.note}" data-so-text={so_text?.('ways.text', way.id)} link={way.alt}`))).toEqual([[], []]);
    // Spread attributes can replace the link, so what it opens is not known, wherever they sit and whatever comes before.
    for (const attrs of [
      `data-so-text={so_text?.('ways.text', way.id)} link={way.link} {...to}`,
      `{...to} data-so-text={so_text?.('ways.text', way.id)} link={way.link}`,
      `data-debug="{"x"}" data-so-text={so_text?.('ways.text', way.id)} link={way.link} {...to}`
    ])
      expect(pairs(marked(attrs)), attrs).toEqual([[], []]);
    // A quoted value with expressions in it can hide where the tag ends; an href or click handler decides the destination.
    for (const attrs of [
      `data-so-text={so_text?.('ways.text', way.id)} link={way.link} title="{" >{way.text}</SoLink>"}" {...{ link: way.alt }}`,
      `data-so-text={so_text?.('ways.text', way.id)} link={way.link} href={way.alt?.href}`,
      `data-so-text={so_text?.('ways.text', way.id)} link={way.link} onclick={go}`
    ])
      expect(pairs(marked(attrs)), attrs).toEqual([[], []]);
    // Comments and scripts draw no links, and an item made in the markup is not the stored one.
    const good = `<SoLink data-so-text={so_text?.('ways.text', way.id)} link={way.link}>{way.text}</SoLink>`;
    expect(
      pairs([
        `<!-- {#each ways as way}<SoLink data-so-text={so_text?.('ways.text', way.id)} link={way.alt}>{way.text}</SoLink>{/each} -->`,
        `{#each ways as way}${good}{/each}`
      ])
    ).toEqual([[{ text: 'text', link: 'link' }], []]);
    expect(pairs([`<script>const s = '<SoLink title="';</script>`, `{#each ways as way}${good}{/each}`])).toEqual([
      [{ text: 'text', link: 'link' }],
      []
    ]);
    expect(pairs([`{#each ways as row}{@const way = { ...row, link: row.alt }}${good}{/each}`])).toEqual([[], []]);
    // One destination shown by two texts belongs to neither.
    expect(
      itemLinkPairs(
        code([
          `{#each ways as way}<SoLink data-so-text={so_text?.('ways.text', way.id)} link={way.link}>{way.text}</SoLink><SoLink data-so-text={so_text?.('ways.note', way.id)} link={way.link}>{way.note}</SoLink>{/each}`
        ]),
        'ways'
      )
    ).toEqual([]);
    // Markup made to be slow reads in one pass.
    let run = 0;
    const spent = await cpuTime(() => {
      for (const lines of [
        [`<p title="${'<SoLink '.repeat(7000)}"></p>`],
        [`${"<SoLink a={'".repeat(5000)}`],
        [`${'<SoLink a="b">'.repeat(4000)}</SoLink>`],
        [`<SoLink link={${'{'.repeat(50000)}`]
      ])
        itemLinkPairs(code(lines), 'ways');
      // So do click handlers: one with a very long name in it, and very many of them.
      const click = (name: string) => `<SoLink link={way.link} onclick={${name}}>x</SoLink>`;
      run++; // A source of its own each run, as the links of one already read are kept.
      itemLinkPairs(code([`<script>/* ${run} */ function chose() { ${'a'.repeat(78_000)} }</script>${click('chose')}`]), 'ways');
      const many = Array.from({ length: 1000 }, (_, i) => i);
      itemLinkPairs(
        code([
          `<script>/* ${run} */ function shared() { ${'a = b; '.repeat(3000)} }\n${many.map((i) => `function go${i}() { shared(); }`).join('\n')}</script>${many.map((i) => click(`go${i}`)).join('')}`
        ]),
        'ways'
      );
    });
    expect(spent).toBeLessThan(300);
  });
});
