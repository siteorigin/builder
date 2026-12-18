/**
 * The site's business details where its sections show them (#1368): Site details' email, telephone, address and
 * opening hours show in the Contact details section, its action and the shared footer, and changing one there
 * changes every place that showed it (or the catalogue's sample). A place given a value of its own keeps it.
 */
import { describe, expect, it } from 'vitest';
import type { GraphNode, InstanceNode, LinkValue, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateLayout, generatePage } from '@generator/routes';
import { generateProject } from '@generator/index';
import {
  clearedDetailNotes,
  clearedPlaces,
  clearingDetailNote,
  departedDetails,
  detailOffer,
  detailPlaces,
  fillBusinessDetails,
  placeNote,
  publisherDetailNotes,
  publishesLocalBusiness,
  renameDetailKeeps,
  siteContactLink,
  type BusinessDetail
} from '@engine/business-details';
import { planComponentPackage } from '@engine/component-package';
import { ownContactLinks, ownLinksNote } from '../../src/renderer/src/lib/own-contact-links';
import { visibleReach } from '@agent/preview-check';
import { adviceValidation, contactLinkDiagnostics } from '@pipeline/validate';
import { checkEmail, checkTelephone, openingHoursText } from '@shared/site-identity';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { readField } from '@shared/held';

const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const business = () => createStarterState('business', 'Fern & Field', false);
const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const contactPage = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;
const placed = (s: ProjectState, pageId: string, componentId: string) =>
  Object.values(s.pages[pageId].nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === componentId
  )!;
const contactSection = (s: ProjectState) => placed(s, contactPage(s).id, 'contact.details');
const rows = (node: InstanceNode, prop: string) => node.props[prop] as ListItem[];
const details = (s: ProjectState) => rows(contactSection(s), 'items').map((i) => [i.value, i.link]);
const footerRows = (s: ProjectState) => rows(footer(s), 'contact').map((i) => [i.label, i.link]);
const identity = (patch: Record<string, unknown>): EditOperation => ({ type: 'site.update', identity: patch }) as EditOperation;
const reconnect = (...reconnectDetails: BusinessDetail[]): EditOperation => ({ type: 'site.update', reconnectDetails }) as EditOperation;

/** Sets the Contact section's action to a call: its words, and the number it dials. */
const callAction = (s: ProjectState, label: string, target: string): EditOperation[] => {
  const owner = { kind: 'page' as const, id: contactPage(s).id };
  const nodeId = contactSection(s).id;
  return [
    { type: 'instance.setProp', owner, nodeId, prop: 'actionLabel', value: label },
    { type: 'instance.setProp', owner, nodeId, prop: 'actionLink', value: { type: 'tel', target } }
  ];
};
const action = (s: ProjectState) => [contactSection(s).props.actionLabel, contactSection(s).props.actionLink];

const FLORIST = {
  kind: 'LocalBusiness',
  email: 'orders@fernfield.co.za',
  telephone: '+27 21 555 0199',
  address: '4 Bree Street, Cape Town',
  openingHours: ['Mo-Fr 08:30-17:30', 'Sa 09:00-13:00']
};
const FLORIST_HOURS = 'Monday to Friday, 8:30am – 5:30pm; Saturday, 9am – 1pm';

describe('the site’s business details on its pages', () => {
  it('shows what Site details says in the Business starter’s Contact section, its action and the footer', () => {
    const before = business();
    const s = apply(before, identity(FLORIST));
    expect(details(s)).toEqual([
      ['orders@fernfield.co.za', { type: 'email', target: 'orders@fernfield.co.za' }],
      ['+27 21 555 0199', { type: 'tel', target: '+27215550199' }],
      ['4 Bree Street, Cape Town', { type: 'none', target: '' }],
      [FLORIST_HOURS, { type: 'none', target: '' }]
    ]);
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'orders@fernfield.co.za' });
    expect(footerRows(s)).toEqual([
      ['orders@fernfield.co.za', { type: 'email', target: 'orders@fernfield.co.za' }],
      ['+27 21 555 0199', { type: 'tel', target: '+27215550199' }],
      ['4 Bree Street, Cape Town', { type: 'none', target: '' }]
    ]);
    // The rows keep their IDs and the fields nothing showed: the labels and icons.
    expect(rows(contactSection(s), 'items').map((i) => [i.id, i.label, i.icon])).toEqual(
      rows(contactSection(before), 'items').map((i) => [i.id, i.label, i.icon])
    );
    expect(rows(footer(s), 'contact').map((i) => i.id)).toEqual(rows(footer(before), 'contact').map((i) => i.id));
    // Nothing else on the site mentions the samples any more.
    expect(JSON.stringify(s.pages)).not.toContain(SAMPLE_CONTACT.email);
    expect(JSON.stringify(s.site.shell)).not.toContain(SAMPLE_CONTACT.address);
  });

  it('carries a later change from the old value to the new one, one detail at a time', () => {
    let s = apply(business(), identity(FLORIST));
    s = apply(s, identity({ email: 'hello@fernfield.co.za' }));
    expect(details(s)[0]).toEqual(['hello@fernfield.co.za', { type: 'email', target: 'hello@fernfield.co.za' }]);
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'hello@fernfield.co.za' });
    expect(footerRows(s)[0]).toEqual(['hello@fernfield.co.za', { type: 'email', target: 'hello@fernfield.co.za' }]);
    expect(details(s)[1][0]).toBe('+27 21 555 0199');
    s = apply(s, identity({ openingHours: ['Tu-Sa 10:00-16:00'] }));
    expect(details(s)[3][0]).toBe('Tuesday to Saturday, 10am – 4pm');
    // The same number written another way is shown as Site details writes it; the number its links dial stays.
    s = apply(s, identity({ telephone: '+27 (21) 555-0199' }));
    expect(details(s)[1]).toEqual(['+27 (21) 555-0199', { type: 'tel', target: '+27215550199' }]);
    expect(footerRows(s)[1][0]).toBe('+27 (21) 555-0199');
  });

  it('keeps a value a place was given of its own, and the words of a deliberate label', () => {
    let s = business();
    const owner = { kind: 'shell' as const, id: 'footer' };
    const [email, phone] = rows(footer(s), 'contact');
    s = apply(
      s,
      {
        type: 'instance.setProp',
        owner,
        nodeId: footer(s).id,
        prop: 'contact',
        itemId: email.id,
        value: { label: 'bookings@fernfield.co.za', link: { type: 'email', target: 'bookings@fernfield.co.za' } }
      },
      { type: 'instance.setProp', owner, nodeId: footer(s).id, prop: 'contact', itemId: phone.id, field: 'label', value: 'Call the shop' }
    );
    s = apply(s, identity(FLORIST));
    expect(footerRows(s)[0]).toEqual(['bookings@fernfield.co.za', { type: 'email', target: 'bookings@fernfield.co.za' }]);
    // The label says no number, so only the number it dials follows.
    expect(footerRows(s)[1]).toEqual(['Call the shop', { type: 'tel', target: '+27215550199' }]);
  });

  it('moves the number inside a call button’s label with the number it dials (#6075)', () => {
    let s = apply(business(), identity({ telephone: '+49 30/1234567' }));
    s = apply(s, ...callAction(s, 'Call +49 30/1234567', '+49301234567'));
    // Between two numbers of the site's own: the words around the number stay, and the label and link move together.
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(action(s)).toEqual(['Call +27 21 555 0150', { type: 'tel', target: '+27215550150' }]);
    // The sample number in a label moves on the first save too.
    let first = business();
    first = apply(first, ...callAction(first, 'Call +1 555 0134 today', '+15550134'));
    first = apply(first, identity({ telephone: '+49 30/1234567' }));
    expect(action(first)).toEqual(['Call +49 30/1234567 today', { type: 'tel', target: '+49301234567' }]);
    // The label shows the site's number, and nothing is left for Project health to flag.
    expect(detailPlaces(first).filter((p) => p.prop === 'actionLabel')).toMatchObject([
      { detail: 'telephone', kind: 'text', shows: 'site' }
    ]);
    expect(contactLinkDiagnostics(s)).toEqual([]);
    expect(contactLinkDiagnostics(first)).toEqual([]);
  });

  it('keeps a call button’s brackets and words through each change, and follows a short number (#6075)', () => {
    let s = apply(business(), identity({ telephone: '+49 30/1234567' }));
    s = apply(s, ...callAction(s, 'Phone (+49 30/1234567), for bookings', '+49301234567'));
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(action(s)).toEqual(['Phone (+27 21 555 0150), for bookings', { type: 'tel', target: '+27215550150' }]);
    s = apply(s, identity({ telephone: '021 555 0142' }));
    expect(action(s)).toEqual(['Phone (021 555 0142), for bookings', { type: 'tel', target: '0215550142' }]);
    let short = business();
    short = apply(short, ...callAction(short, 'Call +1 555 0134', '+15550134'));
    short = apply(short, identity({ telephone: '116117' }));
    expect(action(short)).toEqual(['Call 116117', { type: 'tel', target: '116117' }]);
    short = apply(short, identity({ telephone: '+27 21 555 0150' }));
    expect(action(short)).toEqual(['Call +27 21 555 0150', { type: 'tel', target: '+27215550150' }]);
    // A bracketed area code keeps both its brackets.
    let us = apply(business(), identity({ telephone: '202-555-0142' }));
    us = apply(us, ...callAction(us, 'Call (202) 555-0142 for bookings', '2025550142'));
    us = apply(us, identity({ telephone: '415-555-0199' }));
    expect(action(us)).toEqual(['Call 415-555-0199 for bookings', { type: 'tel', target: '4155550199' }]);
    // A short number beside another one is ambiguous: only the link follows.
    let codes = apply(business(), identity({ telephone: '116117' }));
    codes = apply(codes, ...callAction(codes, 'Call 116117 or 911', '116117'));
    codes = apply(codes, identity({ telephone: '+27 21 555 0150' }));
    expect(action(codes)).toEqual(['Call 116117 or 911', { type: 'tel', target: '+27215550150' }]);
    expect(contactLinkDiagnostics(codes)).toMatchObject([{ code: 'CONTACT_LINK_MISMATCH', at: { prop: 'actionLabel' } }]);
    // A number with dashes no calendar can read stays a number, and follows.
    let dashed = apply(business(), identity({ telephone: '12-34-5678' }));
    dashed = apply(dashed, ...callAction(dashed, 'Call 12-34-5678', '12345678'));
    dashed = apply(dashed, identity({ telephone: '+27 21 555 0150' }));
    expect(action(dashed)).toEqual(['Call +27 21 555 0150', { type: 'tel', target: '+27215550150' }]);
  });

  it('lets a button’s words that are a detail whole follow that detail, not the number inside them (#6075)', () => {
    const note = 'By appointment, call 202-555-0142';
    let s = apply(business(), identity({ kind: 'LocalBusiness', telephone: '202-555-0142', hoursNote: note }));
    s = apply(s, ...callAction(s, note, '2025550142'));
    s = apply(s, identity({ telephone: '+44 20 7946 0018', hoursNote: 'Closed for renovations' }));
    expect(action(s)).toEqual(['Closed for renovations', { type: 'tel', target: '+442079460018' }]);
    // A change of the number alone leaves the note's words, which are still the note.
    let only = apply(business(), identity({ kind: 'LocalBusiness', telephone: '202-555-0142', hoursNote: note }));
    only = apply(only, ...callAction(only, note, '2025550142'));
    only = apply(only, identity({ telephone: '+44 20 7946 0018' }));
    expect(action(only)).toEqual([note, { type: 'tel', target: '+442079460018' }]);
    // So does a change of the number alone while the site also has opening hours, which the note follows.
    let hours = apply(
      business(),
      identity({ kind: 'LocalBusiness', telephone: '202-555-0142', hoursNote: note, openingHours: ['Mo-Fr 09:00-17:00'] })
    );
    hours = apply(hours, ...callAction(hours, note, '2025550142'));
    hours = apply(hours, identity({ telephone: '+44 20 7946 0018' }));
    expect(action(hours)).toEqual([note, { type: 'tel', target: '+442079460018' }]);
    // And when the note itself is replaced in the same save, the words copied from the old note stay.
    let replaced = apply(
      business(),
      identity({ kind: 'LocalBusiness', telephone: '202-555-0142', hoursNote: note, openingHours: ['Mo-Fr 09:00-17:00'] })
    );
    replaced = apply(replaced, ...callAction(replaced, note, '2025550142'));
    replaced = apply(replaced, identity({ telephone: '+44 20 7946 0018', hoursNote: 'Closed for renovations' }));
    expect(action(replaced)).toEqual([note, { type: 'tel', target: '+442079460018' }]);
  });

  it('moves the number inside a Contact details row’s words with its link (#6075)', () => {
    let s = apply(business(), identity({ telephone: '+27 21 555 0199' }));
    const row = rows(contactSection(s), 'items')[1];
    s = apply(s, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: contactPage(s).id },
      nodeId: contactSection(s).id,
      prop: 'items',
      itemId: row.id,
      field: 'value',
      value: 'Front desk: +27 21 555 0199'
    });
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(details(s)[1]).toEqual(['Front desk: +27 21 555 0150', { type: 'tel', target: '+27215550150' }]);
  });

  it('leaves a call button’s words the new number has no room in, and still saves (#6075)', () => {
    let s = business();
    s = apply(s, ...callAction(s, 'Call +1 555 0134', '+15550134'));
    const def = s.components[contactSection(s).definitionId];
    (def.properties.actionLabel as { maxLength?: number }).maxLength = 16;
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(s.site.identity?.telephone).toBe('+27 21 555 0150');
    expect(action(s)).toEqual(['Call +1 555 0134', { type: 'tel', target: '+27215550150' }]);
    expect(contactLinkDiagnostics(s)).toMatchObject([{ at: { prop: 'actionLabel' } }]);
  });

  it('keeps a call button’s words with a link of the author’s own (#6075)', () => {
    // The site comes to have the number the button already calls: both are the author's own, and kept.
    let s = apply(business(), identity({ telephone: '+27 21 555 0199' }));
    s = apply(s, ...callAction(s, 'Call +44 20 7946 0018', '+442079460018'));
    s = apply(s, identity({ telephone: '+44 20 7946 0018' }));
    // Editing the words alone leaves the link kept, so the words stay with it when the site's number changes again.
    s = apply(s, callAction(s, 'Ring +44 20 7946 0018', '+442079460018')[0]);
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(action(s)).toEqual(['Ring +44 20 7946 0018', { type: 'tel', target: '+442079460018' }]);
    expect(contactLinkDiagnostics(s)).toEqual([]);

    // A section placed with a link of its own keeps the number in the words beside it.
    const site = apply(business(), identity({ telephone: '+27 21 555 0150' }));
    const node = structuredClone(contactSection(site));
    node.props.actionLabel = 'Call +1 555 0134';
    node.props.actionLink = { type: 'tel', target: '+15550134' };
    fillBusinessDetails(site, { kind: 'page', id: contactPage(site).id }, node, { actionLink: node.props.actionLink });
    expect([node.props.actionLabel, node.props.actionLink]).toEqual(['Call +1 555 0134', { type: 'tel', target: '+15550134' }]);
    // Without one, both fill.
    const filled = structuredClone(node);
    fillBusinessDetails(site, { kind: 'page', id: contactPage(site).id }, filled, {});
    expect([filled.props.actionLabel, filled.props.actionLink]).toEqual(['Call +27 21 555 0150', { type: 'tel', target: '+27215550150' }]);
  });

  it('leaves a call button’s words it cannot change on their own, and Project health flags them (#6075)', () => {
    const start = apply(business(), identity({ telephone: '+49 30/1234567' }));
    const moved = (label: string, target: string) =>
      action(apply(apply(start, ...callAction(start, label, target)), identity({ telephone: '+27 21 555 0150' })));
    // A short number beside the old one makes the words ambiguous too.
    expect(moved('Call +49 30/1234567 or 116117', '+49301234567')).toEqual([
      'Call +49 30/1234567 or 116117',
      { type: 'tel', target: '+27215550150' }
    ]);
    // Two numbers in the words, the old one among them: the link follows, the words stay, and the two disagree.
    const two = 'Call +49 30/1234567 or +49 30/12345678';
    expect(moved(two, '+49301234567')).toEqual([two, { type: 'tel', target: '+27215550150' }]);
    // A number of its own in the words: the same.
    expect(moved('Call +44 20 7946 0018', '+49301234567')).toEqual(['Call +44 20 7946 0018', { type: 'tel', target: '+27215550150' }]);
    // A destination of its own: neither moves, though the words show the site's old number.
    expect(moved('Call +49 30/1234567', '+442079460018')).toEqual(['Call +49 30/1234567', { type: 'tel', target: '+442079460018' }]);
    // Words with no number stay, and are never flagged.
    expect(moved('Call reception', '+49301234567')).toEqual(['Call reception', { type: 'tel', target: '+27215550150' }]);

    let s = apply(start, ...callAction(start, two, '+49301234567'));
    s = apply(s, identity({ telephone: '+27 21 555 0150' }));
    expect(contactLinkDiagnostics(s)).toMatchObject([
      {
        severity: 'warning',
        code: 'CONTACT_LINK_MISMATCH',
        owner: { kind: 'page', id: contactPage(s).id },
        nodeId: contactSection(s).id,
        at: { prop: 'actionLabel' }
      }
    ]);
    expect(contactLinkDiagnostics(s)[0].message).toContain(`says “${two}”, but its link calls +27215550150`);
    // An address beside a call link is said to call.
    expect(contactLinkDiagnostics(apply(s, ...callAction(s, 'hello@example.com', '+27215550150')))[0].message).toContain(
      'its link calls +27215550150'
    );
    // Project health lists it among its advice.
    expect(adviceValidation(s)[1].filter((d) => d.code === 'CONTACT_LINK_MISMATCH')).toHaveLength(1);
    // A Contact details row whose number and link disagree is flagged at its row.
    const row = rows(contactSection(s), 'items')[1];
    s = apply(s, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: contactPage(s).id },
      nodeId: contactSection(s).id,
      prop: 'items',
      itemId: row.id,
      field: 'link',
      value: { type: 'tel', target: '+442079460018' }
    });
    expect(contactLinkDiagnostics(s).map((d) => d.at)).toEqual([
      { prop: 'actionLabel' },
      { prop: 'items', itemId: row.id, field: 'value' }
    ]);
    // A section inside one of the project's own designs is flagged there.
    const wrapped = apply(s, {
      type: 'component.createFromNode',
      owner: { kind: 'page', id: contactPage(s).id },
      nodeId: contactSection(s).id,
      name: 'Contact block'
    } as EditOperation);
    const design = Object.values(wrapped.components).find((d) => d.name === 'Contact block')!;
    expect(contactLinkDiagnostics(wrapped).filter((d) => d.owner?.kind === 'component')).toMatchObject([
      { owner: { kind: 'component', id: design.id }, at: { prop: 'actionLabel' } },
      { owner: { kind: 'component', id: design.id }, at: { prop: 'items', field: 'value' } }
    ]);
    // Words put right clear it.
    s = apply(s, ...callAction(s, 'Call +27 21 555 0150', '+27215550150'));
    expect(contactLinkDiagnostics(s).map((d) => d.at)).toEqual([{ prop: 'items', itemId: row.id, field: 'value' }]);
  });

  it('keeps what an email link adds after the address, and follows a number however it is written', () => {
    let s = business();
    const page = { kind: 'page' as const, id: contactPage(s).id };
    const section = contactSection(s);
    const phone = rows(section, 'items')[1];
    s = apply(
      s,
      {
        type: 'instance.setProp',
        owner: page,
        nodeId: section.id,
        prop: 'actionLink',
        value: { type: 'email', target: 'hello@example.com?subject=Flowers', newTab: true }
      },
      { type: 'instance.setProp', owner: page, nodeId: section.id, prop: 'items', itemId: phone.id, field: 'value', value: '+1 (555) 0134' }
    );
    s = apply(s, identity({ email: 'orders@fernfield.co.za', telephone: '021 555 0199' }));
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'orders@fernfield.co.za?subject=Flowers', newTab: true });
    expect(details(s)[1]).toEqual(['021 555 0199', { type: 'tel', target: '0215550199' }]);
    // A new number follows from the old one, in the text and the number its links dial.
    s = apply(s, identity({ telephone: '+27 82 555 0111' }));
    expect(details(s)[1]).toEqual(['+27 82 555 0111', { type: 'tel', target: '+27825550111' }]);
    expect(footerRows(s)[1]).toEqual(['+27 82 555 0111', { type: 'tel', target: '+27825550111' }]);
    // A correction of case alone reaches the text too.
    s = apply(s, identity({ address: '4 BREE STREET' }));
    s = apply(s, identity({ address: '4 Bree Street' }));
    expect(details(s)[2][0]).toBe('4 Bree Street');
    s = apply(s, identity({ email: 'Orders@FernField.co.za' }));
    expect(details(s)[0]).toEqual(['Orders@FernField.co.za', { type: 'email', target: 'Orders@FernField.co.za' }]);
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'Orders@FernField.co.za?subject=Flowers', newTab: true });
  });

  it('shows natural hours as Site details keeps them, and an hours note with the periods or on its own (#2123)', () => {
    let s = apply(business(), identity({ kind: 'LocalBusiness', openingHours: ['Mon-Fri 9am-5pm', 'Saturday 10-2pm'] }));
    expect(s.site.identity?.openingHours).toEqual(['Mo-Fr 09:00-17:00', 'Sa 10:00-14:00']);
    expect(details(s)[3][0]).toBe('Monday to Friday, 9am – 5pm; Saturday, 10am – 2pm');
    // A note follows the periods wherever they show, and the hours there follow it.
    s = apply(s, identity({ hoursNote: 'Closed public holidays' }));
    expect(details(s)[3][0]).toBe('Monday to Friday, 9am – 5pm; Saturday, 10am – 2pm; Closed public holidays');
    // A business with no fixed hours says the note alone.
    s = apply(s, identity({ openingHours: [], hoursNote: 'By appointment only' }));
    expect(s.site.identity).toMatchObject({ hoursNote: 'By appointment only' });
    expect(s.site.identity?.openingHours).toBeUndefined();
    expect(details(s)[3][0]).toBe('By appointment only');
    // A note-only schedule follows a new note.
    s = apply(s, identity({ hoursNote: 'Call to book a visit' }));
    expect(details(s)[3][0]).toBe('Call to book a visit');
    s = apply(s, identity({ hoursNote: 'By appointment only' }));
    // Periods again: the note stays with them, and clearing it leaves the periods.
    s = apply(s, identity({ openingHours: ['Tue-Sat 10am-4pm'] }));
    expect(details(s)[3][0]).toBe('Tuesday to Saturday, 10am – 4pm; By appointment only');
    s = apply(s, identity({ hoursNote: null }));
    expect(details(s)[3][0]).toBe('Tuesday to Saturday, 10am – 4pm');
  });

  it('replaces the sample hours with a note given alone, and counts the change in what a preview reaches (#2123)', () => {
    const s0 = business();
    const op = identity({ kind: 'LocalBusiness', hoursNote: 'By appointment only' });
    const s = apply(s0, op);
    expect(details(s)[3][0]).toBe('By appointment only');
    expect(JSON.stringify(s.pages)).not.toContain(SAMPLE_CONTACT.hours);
    expect(visibleReach([op], s0).pages.has(contactPage(s0).id)).toBe(true);
  });

  it('leaves the places as they are when a detail is cleared', () => {
    const s0 = apply(business(), identity(FLORIST));
    let s = apply(s0, identity({ email: null, telephone: null, address: null }));
    expect(s.site.identity?.email).toBeUndefined();
    expect(details(s)).toEqual(details(s0));
    expect(footerRows(s)).toEqual(footerRows(s0));
    expect(contactSection(s).props.actionLink).toEqual(contactSection(s0).props.actionLink);
    // A new email changes nothing that shows the old one until it is asked to (#6841).
    s = apply(s, identity({ email: 'new@fernfield.co.za' }));
    expect(details(s)[0]).toEqual(details(s0)[0]);
    // Choosing another kind of publisher clears the hours, which changes nothing on the page either.
    s = apply(s, identity({ kind: 'Organization' }));
    expect(s.site.identity?.openingHours).toBeUndefined();
    expect(details(s)[3][0]).toBe(FLORIST_HOURS);
  });

  describe('clearing a detail and giving it another value later (#6841)', () => {
    const OLD = { email: 'me@home.test', telephone: '+27 21 555 0148', address: '9 Home Road, Cape Town' };
    const NEW = { email: 'shop@fernfield.co.za', telephone: '+27 21 555 0166', address: '4 Bree Street, Cape Town' };
    const NONE = { email: null, telephone: null, address: null };
    const KEYS = ['email', 'telephone', 'address'] as const;
    const started = () => apply(business(), identity(OLD));
    const notes = (s: ProjectState) => clearedDetailNotes(s);
    const contact = (s: ProjectState) => ({ kind: 'page' as const, id: contactPage(s).id });
    const setRow = (s: ProjectState, row: number, field: string, value: unknown): EditOperation =>
      ({
        type: 'instance.setProp',
        owner: contact(s),
        nodeId: contactSection(s).id,
        prop: 'items',
        itemId: rows(contactSection(s), 'items')[row].id,
        field,
        value
      }) as EditOperation;
    /** Every file the export writes for the pages, joined: what visitors read and what the links open. */
    const exported = (s: ProjectState) =>
      [...generateProject(s)]
        .filter(([path]) => path.startsWith('src/routes/'))
        .map(([, text]) => (typeof text === 'string' ? text : ''))
        .join('\n');

    it('names the places that keep the old value, before and after, and gives them the new one when asked', () => {
      const s0 = started();
      const name = { email: 'email address', telephone: 'telephone number', address: 'address' };
      for (const key of KEYS) {
        expect(clearingDetailNote(s0, key)).toBe(
          `The footer and “Contact” will go on using “${OLD[key]}” and stop following Site details. To change them too, type the new ${name[key]} over the old one. To take the old one off the website, clear it here and then remove it there.`
        );
        let s = apply(s0, identity({ [key]: null }));
        expect(details(s)).toEqual(details(s0));
        expect(clearingDetailNote(s, key)).toBeUndefined();
        expect(Object.keys(notes(s))).toEqual([key]);
        expect(notes(s)[key]!.text).toBe(
          `“${OLD[key]}” is still in the footer and “Contact”. Remove it there, or enter the new ${name[key]} here to use it there instead.`
        );
        expect(notes(s)[key]!.places.map((p) => [p.words, p.place.owner.kind, p.place.prop])).toEqual([
          ['the footer', 'shell', 'contact'],
          ['“Contact”', 'page', 'items']
        ]);

        // The new value alone changes nothing on the pages, which still say so and offer it.
        s = apply(s, identity({ [key]: NEW[key] }));
        expect(details(s)).toEqual(details(s0));
        expect(footerRows(s)).toEqual(footerRows(s0));
        expect(notes(s)[key]).toMatchObject({
          text: `“${OLD[key]}” is still in the footer and “Contact”.`,
          use: `Use the new ${name[key]} there`
        });

        // Given it, they are as if it had been typed over the old one, and they follow the next change.
        const given = apply(s, reconnect(key));
        expect(given).toEqual(apply(s0, identity({ [key]: NEW[key] })));
        expect(notes(given)).toEqual({});
        expect(details(apply(given, identity({ [key]: OLD[key] })))).toEqual(details(s0));
      }
    });

    it('exports the new text and the new link targets everywhere, cleared first or typed over', () => {
      const s0 = started();
      expect(exported(s0)).toContain('tel:+27215550148');
      const cleared = apply(s0, identity(NONE), identity(NEW));
      expect(exported(cleared)).toContain('tel:+27215550148');
      for (const s of [apply(cleared, reconnect(...KEYS)), apply(s0, identity(NEW))]) {
        const files = exported(s);
        const layout = generateProject(s).get('src/routes/+layout.svelte') as string;
        for (const [field, source] of [
          ['label', layout],
          ['value', files]
        ] as const) {
          expect(source).toContain(`"${field}":"${NEW.telephone}","link":{"href":"tel:+27215550166"}`);
          expect(source).toContain(`"${field}":"${NEW.email}","link":{"href":"mailto:${NEW.email}"}`);
          expect(source).toContain(`"${field}":"${NEW.address}"`);
        }
        for (const old of [OLD.telephone, 'tel:+27215550148', OLD.email, OLD.address]) expect(files).not.toContain(old);
      }
    });

    it('is not said to be a link’s own number, as the author’s own beside it is (#6856)', () => {
      let s = started();
      s = apply(s, ...callAction(s, 'Call the branch', '+27115550122'));
      const own = '“Call the branch” on “Contact” dials +27115550122. Changing Telephone here won’t change that link.';
      expect(ownNote(s, 'telephone')).toBe(own);
      for (const patch of [{ telephone: null }, { telephone: NEW.telephone }]) {
        s = apply(s, identity(patch));
        expect(notes(s).telephone!.places.map((p) => p.words)).toEqual(['the footer', '“Contact”']);
        expect(ownNote(s, 'telephone')).toBe(own);
      }
      expect(ownNote(apply(s, reconnect('telephone')), 'telephone')).toBe(own);
    });

    it('takes the clear, the new value and the pages’ change in one operation', () => {
      const s0 = started();
      const s = apply(s0, identity({ telephone: null }), {
        type: 'site.update',
        identity: { telephone: NEW.telephone },
        reconnectDetails: ['telephone']
      } as EditOperation);
      expect(s).toEqual(apply(s0, identity({ telephone: NEW.telephone })));
      // Nothing left behind, or no value to give: nothing changes.
      expect(apply(s, reconnect('telephone', 'email'))).toEqual(s);
      const none = apply(s0, identity({ telephone: null }));
      expect(apply(none, reconnect('telephone'))).toEqual(none);
    });

    it('leaves a contact detail of the author’s own, and one typed after the clear', () => {
      // The button dialled it before the site changed to it: the author's own, never named nor changed.
      let s = apply(business(), identity({ ...OLD, telephone: '+27 21 555 0100' }));
      s = apply(s, ...callAction(s, 'Call Greg', '+27215550148'));
      s = apply(s, identity(OLD), identity({ telephone: null }));
      expect(clearedPlaces(s).map((p) => p.prop)).toEqual(['contact', 'contact', 'items', 'items']);
      s = apply(s, identity({ telephone: NEW.telephone }), reconnect('telephone'));
      expect(action(s)).toEqual(['Call Greg', { type: 'tel', target: '+27215550148' }]);
      expect(details(s)[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);

      // A row reworded since is the author's choice, even put back to the old number; the others still take the new one.
      let t = apply(started(), identity({ telephone: null }));
      t = apply(t, setRow(t, 1, 'value', '+27 82 555 0100'));
      t = apply(t, setRow(t, 1, 'value', OLD.telephone));
      expect(notes(t).telephone!.places.map((p) => p.words)).toEqual(['the footer']);
      t = apply(t, identity({ telephone: NEW.telephone }), reconnect('telephone'));
      expect(details(t)[1]).toEqual([OLD.telephone, { type: 'tel', target: '+27215550148' }]);
      expect(footerRows(t)[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);
      // A row removed leaves nothing to say of it.
      let u = apply(started(), identity({ telephone: null }));
      u = apply(u, {
        type: 'instance.listRemove',
        owner: contact(u),
        nodeId: contactSection(u).id,
        prop: 'items',
        itemId: rows(contactSection(u), 'items')[1].id
      } as EditOperation);
      expect(notes(u).telephone!.places.map((p) => p.words)).toEqual(['the footer']);
    });

    it('never takes another number or address of the author’s own for the site’s, whichever is entered next', () => {
      const BRANCH = '+27 11 555 0122';
      let s = started();
      s = apply(s, ...callAction(s, 'Call the branch', '+27115550122'), identity({ telephone: null }));
      // The site takes the branch's number for a while: the button dials it as before, and goes on doing so.
      s = apply(s, identity({ telephone: BRANCH }), identity({ telephone: NEW.telephone }));
      expect(action(s)).toEqual(['Call the branch', { type: 'tel', target: '+27115550122' }]);
      // A row of the branch's, spaced another way since, keeps its words and its link together.
      let row = started();
      row = apply(row, setRow(row, 1, 'value', BRANCH), identity({ telephone: null }));
      row = apply(row, setRow(row, 1, 'value', '+27 (11) 555-0122'));
      row = apply(row, identity({ telephone: BRANCH }), identity({ telephone: NEW.telephone }));
      expect(details(row)[1]).toEqual(['+27 (11) 555-0122', { type: 'tel', target: '+27115550122' }]);
      // A place corrected by hand since the clear does follow: it was given the site's new number on purpose.
      let t = apply(started(), identity({ telephone: null }));
      t = apply(t, setRow(t, 1, 'value', NEW.telephone), identity({ telephone: NEW.telephone }));
      expect(notes(t).telephone!.places.map((p) => p.words)).toEqual(['the footer']);
      expect(details(apply(t, identity({ telephone: BRANCH })))[1]).toEqual([BRANCH, { type: 'tel', target: '+27115550122' }]);
    });

    it('follows again when an email comes back in other capitals, its links with its words', () => {
      const s = apply(started(), identity({ email: null }), identity({ email: 'Me@home.test' }));
      expect(notes(s)).toEqual({});
      expect(details(s)[0]).toEqual(['Me@home.test', { type: 'email', target: 'Me@home.test' }]);
      expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'Me@home.test' });
    });

    it('names two pages of one title each, and each old value a page holds, as a place of its own', () => {
      let s = started();
      const page = contactPage(s);
      s = apply(s, { type: 'page.duplicate', pageId: page.id, title: page.title } as EditOperation);
      s = apply(s, identity({ telephone: null }));
      const places = notes(s).telephone!.places;
      expect(places.map((p) => p.words)).toEqual(['the footer', '“Contact”', '“Contact”']);
      expect(new Set(places.map((p) => p.place.owner.id)).size).toBe(3);
    });

    it('follows again by itself when the site is given the same value back', () => {
      const s0 = started();
      const s = apply(s0, identity({ telephone: null }), identity({ telephone: '+27 (21) 555-0148' }));
      expect(notes(s)).toEqual({});
      expect(details(s)[1]).toEqual(['+27 (21) 555-0148', { type: 'tel', target: '+27215550148' }]);
      expect(contactSection(s).keepsText).toBeUndefined();
      expect(details(apply(s, identity({ telephone: NEW.telephone })))[1][0]).toBe(NEW.telephone);
    });

    it('keeps an email link’s subject, and the words around a button’s number', () => {
      const start = business();
      let s = apply(
        start,
        identity(OLD),
        {
          type: 'instance.setProp',
          owner: contact(start),
          nodeId: contactSection(start).id,
          prop: 'actionLink',
          value: { type: 'email', target: `${OLD.email}?subject=Flowers` }
        } as EditOperation,
        identity({ email: null }),
        identity({ email: NEW.email }),
        reconnect('email')
      );
      expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: `${NEW.email}?subject=Flowers` });
      s = apply(business(), identity(OLD));
      s = apply(s, ...callAction(s, `Call ${OLD.telephone} today`, '+27215550148'));
      s = apply(s, identity({ telephone: null }), identity({ telephone: NEW.telephone }), reconnect('telephone'));
      expect(action(s)).toEqual([`Call ${NEW.telephone} today`, { type: 'tel', target: '+27215550166' }]);
    });

    it('takes a number or address written another way for the same one, and changes its words and link together', () => {
      const given = (s: ProjectState) => apply(s, identity(NEW), reconnect('telephone', 'email'));
      let s = apply(started(), identity(NONE));
      s = apply(s, setRow(s, 1, 'value', '+27 (21) 555-0148'));
      expect(notes(s).telephone!.places.map((p) => p.words)).toEqual(['the footer', '“Contact”']);
      expect(details(given(s))[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);
      // Written for home, its link still dials the same number from abroad: neither is left without the other.
      s = apply(s, setRow(s, 1, 'value', '021 555 0148'));
      expect(details(s)[1]).toEqual(['021 555 0148', { type: 'tel', target: '+27215550148' }]);
      expect(notes(s).telephone!.text).toMatch(/^“\+27 21 555 0148” is still in the footer and “Contact”\. Remove it there/);
      expect(details(given(s))[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);
      // So does a link written for home beside words that are not; the same number given back joins them up again.
      const home = apply(started(), identity(NONE));
      const dialled = apply(home, setRow(home, 1, 'link', { type: 'tel', target: '0215550148' }));
      expect(details(given(dialled))[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);
      const rejoined = apply(dialled, identity({ telephone: OLD.telephone }));
      expect(notes(rejoined).telephone).toBeUndefined();
      expect(details(rejoined)[1]).toEqual([OLD.telephone, { type: 'tel', target: '+27215550148' }]);
      // A row with no link to go by: an address spaced and cased another way.
      s = apply(s, setRow(s, 2, 'value', '9 home road,  Cape Town'));
      expect(contactSection(s).keepsText).toContain(`cleared:address:items[${rows(contactSection(s), 'items')[2].id}].value`);
      expect(details(apply(s, identity(NEW), reconnect('address')))[2][0]).toBe(NEW.address);

      // The words around a button's number are the author's; the number among them goes where its link goes.
      s = apply(business(), identity(OLD));
      s = apply(s, ...callAction(s, `Call ${OLD.telephone} today`, '+27215550148'), identity(NONE));
      s = apply(s, ...callAction(s, 'Ring +27 21 555 0148', '+27215550148').slice(0, 1));
      expect(action(given(s))).toEqual([`Ring ${NEW.telephone}`, { type: 'tel', target: '+27215550166' }]);
      // Words that name no number stay as they are, beside the link that dials the new one.
      s = apply(s, ...callAction(s, 'Ring the shop', '+27215550148').slice(0, 1));
      expect(action(given(s))).toEqual(['Ring the shop', { type: 'tel', target: '+27215550166' }]);

      // A button whose words and link write the number two ways changes both, its words kept or put another way since.
      for (const words of [`Call ${OLD.telephone} today`, `Ring ${OLD.telephone}`]) {
        s = apply(business(), identity(OLD));
        s = apply(s, ...callAction(s, `Call ${OLD.telephone} today`, '+27215550148'), identity(NONE));
        s = apply(s, ...callAction(s, words, '0215550148'));
        expect(action(given(s))).toEqual([words.replace(OLD.telephone, NEW.telephone), { type: 'tel', target: '+27215550166' }]);
      }
      // So does one that dials a short number.
      s = apply(business(), identity({ ...OLD, telephone: '116117' }));
      s = apply(s, ...callAction(s, 'Call 116117', '116117'), identity(NONE));
      expect(action(given(s))).toEqual([`Call ${NEW.telephone}`, { type: 'tel', target: '+27215550166' }]);
      // Words written for home before the clear go with their link, and stay as written when the same number comes back.
      s = started();
      s = apply(s, setRow(s, 1, 'value', '021 555 0148'), identity(NONE));
      expect(details(given(s))[1]).toEqual([NEW.telephone, { type: 'tel', target: '+27215550166' }]);
      expect(details(apply(s, identity(OLD)))[1]).toEqual(['021 555 0148', { type: 'tel', target: '+27215550148' }]);

      // A mailbox in other capitals may be another one, the author's choice; a domain in other capitals is the same.
      for (const [target, then] of [
        ['Me@home.test', 'Me@home.test'],
        ['me@Home.test', NEW.email]
      ]) {
        s = apply(started(), identity(NONE));
        s = apply(s, {
          type: 'instance.setProp',
          owner: contact(s),
          nodeId: contactSection(s).id,
          prop: 'actionLink',
          value: { type: 'email', target }
        } as EditOperation);
        expect(contactSection(given(s)).props.actionLink).toEqual({ type: 'email', target: then });
      }

      // A subject added to an email link still opens the same inbox.
      s = apply(started(), identity(NONE));
      s = apply(s, {
        type: 'instance.setProp',
        owner: contact(s),
        nodeId: contactSection(s).id,
        prop: 'actionLink',
        value: { type: 'email', target: `${OLD.email}?subject=Flowers` }
      } as EditOperation);
      expect(contactSection(given(s)).props.actionLink).toEqual({ type: 'email', target: `${NEW.email}?subject=Flowers` });
    });

    it('goes on naming what a section left behind shows once it becomes another design', () => {
      const s0 = apply(started(), identity({ email: null }));
      const { id } = contactSection(s0);
      const swapped = apply(s0, {
        type: 'instance.swapComponent',
        owner: contact(s0),
        nodeId: id,
        componentId: 'block.callout',
        allowDrops: true
      } as EditOperation);
      const button = (s: ProjectState) => (contactPage(s).nodes[id] as InstanceNode).props.actionLink;
      expect(button(swapped)).toEqual({ type: 'email', target: OLD.email });
      expect(notes(swapped).email!.places.map((p) => [p.words, p.place.prop])).toEqual([
        ['the footer', 'contact'],
        ['“Contact”', 'actionLink']
      ]);
      const s = apply(swapped, identity({ email: NEW.email }), reconnect('email'));
      expect(button(s)).toEqual({ type: 'email', target: NEW.email });

      // A button that opened the same inbox by the author's choice is no more the site's in the new design.
      let own = apply(business(), identity({ email: 'first@home.test' }));
      own = apply(
        own,
        {
          type: 'instance.setProp',
          owner: contact(own),
          nodeId: contactSection(own).id,
          prop: 'actionLink',
          value: { type: 'email', target: OLD.email }
        } as EditOperation,
        identity({ email: OLD.email }),
        identity({ email: null })
      );
      const at = contactSection(own).id;
      own = apply(
        own,
        {
          type: 'instance.swapComponent',
          owner: contact(own),
          nodeId: at,
          componentId: 'block.callout',
          allowDrops: true
        } as EditOperation,
        identity({ email: NEW.email }),
        reconnect('email')
      );
      expect((contactPage(own).nodes[at] as InstanceNode).props.actionLink).toEqual({ type: 'email', target: OLD.email });

      // Two buttons that open one inbox, the first following the site and the second the author's own: each is told by
      // where the new design has it, whatever its name there.
      for (const follows of ['primaryLink', 'secondaryLink']) {
        let t = apply(business(), identity({ email: follows === 'primaryLink' ? OLD.email : 'first@home.test' }));
        t = apply(t, {
          type: 'node.insert',
          owner: contact(t),
          componentId: 'hero.centered',
          props: { primaryLabel: 'Write to us', primaryLink: { type: 'email', target: OLD.email } }
        } as EditOperation);
        const hero = placed(t, contactPage(t).id, 'hero.centered').id;
        t = apply(
          t,
          identity({ email: OLD.email }),
          identity({ email: null }),
          {
            type: 'instance.swapComponent',
            owner: contact(t),
            nodeId: hero,
            componentId: 'block.callout',
            allowDrops: true
          } as EditOperation,
          identity({ email: NEW.email }),
          reconnect('email')
        );
        expect((contactPage(t).nodes[hero] as InstanceNode).props.actionLink, follows).toEqual({
          type: 'email',
          target: follows === 'primaryLink' ? NEW.email : OLD.email
        });
      }
    });

    it('tells a list’s rows and the author’s own words apart once a section becomes another design', () => {
      const swap = (s: ProjectState, componentId: string) =>
        ({
          type: 'instance.swapComponent',
          owner: contact(s),
          nodeId: contactSection(s).id,
          componentId,
          allowDrops: true
        }) as EditOperation;
      const BRANCH = '+27 11 555 0122';

      // The rows of a list each take their own: the site's number, and an address of the author's.
      let s = started();
      s = apply(s, setRow(s, 0, 'value', 'branch@home.test'), setRow(s, 0, 'link', { type: 'email', target: 'branch@home.test' }));
      s = apply(s, identity(NONE));
      const { id } = contactSection(s);
      s = apply(s, swap(s, 'block.facts'));
      const facts = (t: ProjectState) => rows(contactPage(t).nodes[id] as InstanceNode, 'items').map((i) => [i.value, i.link]);
      expect(facts(s).slice(0, 2)).toEqual([
        ['branch@home.test', { type: 'email', target: 'branch@home.test' }],
        [OLD.telephone, { type: 'tel', target: '+27215550148' }]
      ]);
      // The site takes the author's address for a while, and the rows keep to their own.
      s = apply(
        s,
        identity({ email: 'branch@home.test', telephone: NEW.telephone }),
        reconnect('telephone'),
        identity({ email: NEW.email })
      );
      expect(facts(s).slice(0, 2)).toEqual([
        ['branch@home.test', { type: 'email', target: 'branch@home.test' }],
        [NEW.telephone, { type: 'tel', target: '+27215550166' }]
      ]);

      // Two rows that show one number, the author's and the site's, are told apart by their row.
      let two = apply(business(), identity({ ...OLD, telephone: BRANCH }));
      two = apply(two, setRow(two, 0, 'value', OLD.telephone), setRow(two, 0, 'link', { type: 'tel', target: '+27215550148' }));
      two = apply(two, identity({ telephone: OLD.telephone }), identity({ telephone: null }));
      two = apply(two, swap(two, 'block.facts'), identity({ telephone: NEW.telephone }), reconnect('telephone'));
      const shown = Object.values(contactPage(two).nodes).find(
        (n): n is InstanceNode => n.kind === 'instance' && two.components[n.definitionId]?.componentId === 'block.facts'
      )!;
      expect(
        rows(shown, 'items')
          .slice(0, 2)
          .map((i) => [i.value, i.link])
      ).toEqual([
        [OLD.telephone, { type: 'tel', target: '+27215550148' }],
        [NEW.telephone, { type: 'tel', target: '+27215550166' }]
      ]);

      // Words of the author's own beside a link that followed the site stay theirs, whether the new number is in or not.
      for (const entered of [false, true]) {
        let t = started();
        t = apply(t, ...callAction(t, BRANCH, '+27215550148'), identity({ telephone: BRANCH }), identity({ telephone: null }));
        expect(action(t)).toEqual([BRANCH, { type: 'tel', target: '+27115550122' }]);
        const at = contactSection(t).id;
        const given = identity({ telephone: NEW.telephone });
        t = entered ? apply(t, given, swap(t, 'block.callout')) : apply(t, swap(t, 'block.callout'), given);
        t = apply(t, reconnect('telephone'));
        const { actionLabel, actionLink } = (contactPage(t).nodes[at] as InstanceNode).props;
        expect([actionLabel, actionLink], String(entered)).toEqual([BRANCH, { type: 'tel', target: '+27215550166' }]);
      }
    });

    it('leaves a design’s new default alone, and takes nothing of the clear to another project', () => {
      let s = started();
      const { id } = contactSection(s);
      s = apply(s, { type: 'component.makeUnique', owner: contact(s), nodeId: id, name: 'Reach us' } as EditOperation);
      const node = (t: ProjectState) => contactPage(t).nodes[id] as InstanceNode;
      const definitionId = node(s).definitionId;
      const opens = (target: string) =>
        ({ type: 'component.setPropDefault', definitionId, prop: 'actionLink', value: { type: 'email', target } }) as EditOperation;
      const button = (t: ProjectState) =>
        node(t).props.actionLink ?? (t.components[definitionId].properties.actionLink as { default: unknown }).default;
      s = apply(s, opens(OLD.email), {
        type: 'instance.resetProp',
        owner: contact(s),
        nodeId: id,
        prop: 'actionLink'
      } as EditOperation);
      s = apply(s, identity({ email: null }));
      expect(node(s).keepsText).toContain('cleared:email:actionLink');
      // Put back to a default that opens the same inbox, the button is left behind as it was.
      const reset = apply(
        s,
        {
          type: 'instance.setProp',
          owner: contact(s),
          nodeId: id,
          prop: 'actionLink',
          value: { type: 'email', target: `${OLD.email}?subject=Hi` }
        } as EditOperation,
        { type: 'instance.resetProp', owner: contact(s), nodeId: id, prop: 'actionLink' } as EditOperation
      );
      expect(button(apply(reset, identity({ email: NEW.email }), reconnect('email')))).toEqual({ type: 'email', target: NEW.email });
      // The design opens an inbox of its own from now on: the author's, never the new email's to take.
      const own = apply(s, opens('press@home.test'), identity({ email: NEW.email }), reconnect('email'));
      expect(button(own)).toEqual({ type: 'email', target: 'press@home.test' });
      expect(button(apply(s, identity({ email: NEW.email }), reconnect('email')))).toEqual({ type: 'email', target: NEW.email });

      // A component holding the section, sent to another project.
      let t = started();
      t = apply(t, {
        type: 'component.createFromNode',
        owner: contact(t),
        nodeId: contactSection(t).id,
        name: 'Contact block'
      } as EditOperation);
      t = apply(t, identity(NONE));
      const made = Object.values(t.components).find((c) => c.name === 'Contact block')!;
      const marks = (nodes: object) => JSON.stringify(nodes).match(/cleared:/g)?.length ?? 0;
      expect(marks(made.tree!.nodes)).toBeGreaterThan(0);
      expect(marks(planComponentPackage(t, made.id).pkg.definitions)).toBe(0);
      expect(marks(t.components[made.id].tree!.nodes)).toBeGreaterThan(0);
    });

    it('names each old value left by more than one clear, and gives them all the newest', () => {
      let s = apply(started(), identity({ telephone: null }), identity({ telephone: NEW.telephone }));
      // The footer is given the new number by hand, so it follows that one until it is cleared too.
      const row = rows(footer(s), 'contact')[1].id;
      s = apply(s, {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: footer(s).id,
        prop: 'contact',
        itemId: row,
        field: 'label',
        value: NEW.telephone
      } as EditOperation);
      s = apply(s, identity({ telephone: null }));
      expect(notes(s).telephone!.text).toBe(
        `“${NEW.telephone}” is still in the footer. “${OLD.telephone}” is still in “Contact”. Remove them there, or enter the new telephone number here to use it there instead.`
      );
      s = apply(s, identity({ telephone: '+27 21 555 0177' }), reconnect('telephone'));
      expect([footerRows(s)[1][0], details(s)[1][0]]).toEqual(['+27 21 555 0177', '+27 21 555 0177']);
      expect(notes(s)).toEqual({});
    });

    it('refuses a value a place has no room for, naming it and changing nothing', () => {
      let s = started();
      const section = contactSection(s);
      const def = structuredClone(s.components[section.definitionId]);
      const value = (def.properties.items as { fields: Record<string, { maxLength?: number }> }).fields.value;
      value.maxLength = 30;
      s = { ...s, components: { ...s.components, [section.definitionId]: def } };
      s = apply(s, identity({ address: null }), identity({ address: `${NEW.address}, Western Cape, 8001` }));
      expect(notes(s).address!.use).toBe('Use the new address there');
      const before = structuredClone(s);
      expect(() => apply(s, reconnect('address'))).toThrow(/^“?Contact.*address in .*, which holds at most 30 characters/);
      expect(s).toEqual(before);
    });

    it('counts the pages it changes in what a preview reaches, and is nothing to hold while the AI works', () => {
      const s = apply(started(), identity({ telephone: null }), identity({ telephone: NEW.telephone }));
      const reach = visibleReach([reconnect('telephone')], s);
      expect(reach.pages.has(contactPage(s).id)).toBe(true);
      expect(reach.everywhere).toBe(true);
      expect(readField(s, reconnect('telephone'))).toBeNull();
    });
  });

  describe('clearing the last of the opening hours (#6528)', () => {
    const NOTE = 'By appointment only. Email before coming to the studio.';
    const WEEKDAYS = 'Monday to Friday, 9am – 5pm';
    const noted = () => apply(business(), identity({ kind: 'LocalBusiness', hoursNote: NOTE }));
    const hoursRow = (s: ProjectState) => details(s)[3][0];
    const setHoursRow = (s: ProjectState, value: string) =>
      apply(s, {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contactPage(s).id },
        nodeId: contactSection(s).id,
        prop: 'items',
        value: rows(contactSection(s), 'items').map((r, i) => (i === 3 ? { ...r, value } : r))
      } as EditOperation);

    const left = (s: ProjectState) => clearedDetailNotes(s).openingHours;

    it('says which page keeps the old words, before and after, and has it follow again', () => {
      const s0 = noted();
      expect(clearingDetailNote(s0, 'hoursNote')).toBe(
        `“Contact” will go on saying “${NOTE}” and stop following Site details. To change it too, press Escape to keep the note, enter the opening hours, then clear the note.`
      );
      expect(clearingDetailNote(s0, 'openingHours')).toBeUndefined();
      expect(left(s0)).toBeUndefined();

      let s = apply(s0, identity({ hoursNote: null }));
      expect(left(s)!.text).toBe(
        `“${NOTE}” is still in “Contact”. Remove them there, or enter the new opening hours here to use them there instead.`
      );
      expect(left(s)!.use).toBeUndefined();

      s = apply(s, identity({ openingHours: ['Mo-Fr 09:00-17:00'] }));
      expect(hoursRow(s)).toBe(NOTE);
      expect(left(s)).toMatchObject({ text: `“${NOTE}” is still in “Contact”.`, use: 'Use the new opening hours there' });
      // Changed on the page by hand, or from Site details: nothing is left behind, and the row follows again.
      for (const fixed of [setHoursRow(s, WEEKDAYS), apply(s, reconnect('openingHours'))]) {
        expect(hoursRow(fixed)).toBe(WEEKDAYS);
        expect(left(fixed)).toBeUndefined();
        expect(hoursRow(apply(fixed, identity({ openingHours: ['Tu-Sa 10:00-16:00'] })))).toBe('Tuesday to Saturday, 10am – 4pm');
      }
    });

    it('says nothing when the hours given first are followed, or part of them stays', () => {
      const both = apply(noted(), identity({ openingHours: ['Mo-Fr 09:00-17:00'] }));
      expect(clearingDetailNote(both, 'hoursNote')).toBeUndefined();
      expect(clearingDetailNote(both, 'openingHours')).toBeUndefined();
      const s = apply(both, identity({ hoursNote: null }));
      expect(hoursRow(s)).toBe(WEEKDAYS);
      expect(left(s)).toBeUndefined();
      expect(left(apply(both, identity({ openingHours: [] })))).toBeUndefined();
      for (const t of [s, apply(both, identity({ openingHours: [] }))])
        expect(JSON.stringify([t.pages, t.site.shell])).not.toContain('cleared:openingHours');
    });

    it('warns of a schedule with no note the same way', () => {
      expect(clearingDetailNote(apply(business(), identity(FLORIST)), 'openingHours')).toBe(
        `“Contact” will go on saying “${FLORIST_HOURS}” and stop following Site details. To change it too, press Escape to keep these hours, then type the new ones over them or add an hours note before clearing them.`
      );
    });

    it('leaves out a text of the page’s own, and the sample, which the next hours replace', () => {
      // Written on the page before the site came to say the same: the page's own.
      const own = apply(setHoursRow(apply(business(), identity(FLORIST)), NOTE), identity({ openingHours: [], hoursNote: NOTE }));
      expect(hoursRow(own)).toBe(NOTE);
      expect(clearingDetailNote(own, 'hoursNote')).toBeUndefined();
      expect(left(apply(own, identity({ hoursNote: null })))).toBeUndefined();

      // Another field given the same words after the clear never followed them: only the row that did is named.
      const s0 = noted();
      expect(clearedPlaces(apply(s0, identity({ hoursNote: null })))).toHaveLength(1);
      const moved = apply(setHoursRow(apply(s0, identity({ hoursNote: null })), 'Ask at the desk'), {
        type: 'instance.setProp',
        owner: { kind: 'page', id: contactPage(s0).id },
        nodeId: contactSection(s0).id,
        prop: 'actionLabel',
        value: NOTE
      } as EditOperation);
      expect(detailPlaces(moved, undefined, { openingHours: NOTE }).filter((p) => p.shows === 'site')).toHaveLength(1);
      expect(left(moved)).toBeUndefined();

      const sample = apply(business(), identity({ kind: 'LocalBusiness', openingHours: ['Mo-Fr 09:00-17:00'] }));
      expect(hoursRow(sample)).toBe(SAMPLE_CONTACT.hours);
      expect(clearingDetailNote(sample, 'openingHours')).toBeUndefined();
      const next = apply(sample, identity({ openingHours: [] }), identity({ hoursNote: NOTE }));
      expect(hoursRow(next)).toBe(NOTE);
    });

    it('counts choosing another kind of publisher, which clears the hours', () => {
      const s0 = apply(business(), identity(FLORIST));
      const s = apply(s0, identity({ kind: 'Organization' }));
      expect(left(s)!.text).toBe(`“${FLORIST_HOURS}” is still in “Contact”. Edit the text there if it is out of date.`);
    });
  });

  it('keeps a value of the author’s own that the site’s detail comes to match, until the author edits it', () => {
    let s = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: contactSection(s).id,
      prop: 'actionLink',
      value: { type: 'email', target: 'press@fernfield.co.za' }
    });
    // The site takes the press address: nothing changes on the page, and the action stays the author's.
    s = apply(s, identity({ email: 'press@fernfield.co.za' }));
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'press@fernfield.co.za' });
    expect(detailPlaces(s, { owner: page, node: contactSection(s) }).find((p) => p.prop === 'actionLink')).toMatchObject({
      shows: 'site',
      kept: true
    });
    s = apply(s, identity({ email: 'bookings@fernfield.co.za' }));
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'press@fernfield.co.za' });
    expect(details(s)[0][0]).toBe('bookings@fernfield.co.za');
    expect(contactSection(s).keepsText).toBeUndefined();
    // Choosing the site's address again, by editing the action, makes it follow.
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: contactSection(s).id,
      prop: 'actionLink',
      value: { type: 'email', target: 'bookings@fernfield.co.za' }
    });
    s = apply(s, identity({ email: 'press@fernfield.co.za' }));
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: contactSection(s).id,
      prop: 'actionLink',
      value: { type: 'email', target: 'press@fernfield.co.za' }
    });
    s = apply(s, identity({ email: 'hello@fernfield.co.za' }));
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'hello@fernfield.co.za' });
    // A text of the author's own is kept the same way; editing another row of its list leaves it kept, and so does a
    // copy of the section.
    let k = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    const kPage = { kind: 'page' as const, id: contactPage(k).id };
    const [emailRow, phoneRow] = rows(contactSection(k), 'items');
    k = apply(k, {
      type: 'instance.setProp',
      owner: kPage,
      nodeId: contactSection(k).id,
      prop: 'items',
      itemId: emailRow.id,
      value: { value: 'press@fernfield.co.za', link: { type: 'email', target: 'press@fernfield.co.za' } }
    });
    k = apply(k, identity({ email: 'press@fernfield.co.za' }));
    k = apply(k, {
      type: 'instance.setProp',
      owner: kPage,
      nodeId: contactSection(k).id,
      prop: 'items',
      itemId: phoneRow.id,
      field: 'value',
      value: '+27 21 555 0100'
    });
    k = apply(k, { type: 'node.duplicate', owner: kPage, nodeId: contactSection(k).id } as EditOperation);
    k = apply(k, identity({ email: 'bookings@fernfield.co.za' }));
    const sections = Object.values(k.pages[kPage.id].nodes).filter(
      (n): n is InstanceNode => n.kind === 'instance' && k.components[n.definitionId]?.componentId === 'contact.details'
    );
    expect(sections).toHaveLength(2);
    for (const section of sections)
      expect(rows(section, 'items')[0]).toMatchObject({
        value: 'press@fernfield.co.za',
        link: { type: 'email', target: 'press@fernfield.co.za' }
      });
    expect(footerRows(k)[0][0]).toBe('bookings@fernfield.co.za');
    // Editing a row's label alone leaves its kept link kept; editing its address away and back releases the link that
    // moved with it, so the row follows again as a whole.
    let p = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    const pPage = { kind: 'page' as const, id: contactPage(p).id };
    const pRow = rows(contactSection(p), 'items')[0];
    p = apply(p, {
      type: 'instance.setProp',
      owner: pPage,
      nodeId: contactSection(p).id,
      prop: 'items',
      itemId: pRow.id,
      value: { value: 'press@fernfield.co.za', link: { type: 'email', target: 'press@fernfield.co.za' } }
    });
    p = apply(p, identity({ email: 'press@fernfield.co.za' }));
    p = apply(p, {
      type: 'instance.setProp',
      owner: pPage,
      nodeId: contactSection(p).id,
      prop: 'items',
      itemId: pRow.id,
      value: { label: 'Press desk' }
    });
    const pressed = apply(p, identity({ email: 'bookings@fernfield.co.za' }));
    expect(rows(contactSection(pressed), 'items')[0]).toMatchObject({
      label: 'Press desk',
      value: 'press@fernfield.co.za',
      link: { type: 'email', target: 'press@fernfield.co.za' }
    });
    p = apply(p, {
      type: 'instance.setProp',
      owner: pPage,
      nodeId: contactSection(p).id,
      prop: 'items',
      itemId: pRow.id,
      field: 'value',
      value: 'other@fernfield.co.za'
    });
    p = apply(p, {
      type: 'instance.setProp',
      owner: pPage,
      nodeId: contactSection(p).id,
      prop: 'items',
      itemId: pRow.id,
      field: 'value',
      value: 'press@fernfield.co.za'
    });
    p = apply(p, identity({ email: 'bookings@fernfield.co.za' }));
    expect(rows(contactSection(p), 'items')[0]).toMatchObject({
      value: 'bookings@fernfield.co.za',
      link: { type: 'email', target: 'bookings@fernfield.co.za' }
    });
    // A row whose ID has brackets in it keeps its kept value through a copy too.
    let q = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    const qPage = { kind: 'page' as const, id: contactPage(q).id };
    const qSection = contactSection(q);
    qSection.props.items = [
      {
        ...rows(qSection, 'items')[0],
        id: 'sales]west.1',
        value: 'press@fernfield.co.za',
        link: { type: 'email', target: 'press@fernfield.co.za' }
      }
    ];
    q = apply(q, identity({ email: 'press@fernfield.co.za' }));
    q = apply(q, { type: 'node.duplicate', owner: qPage, nodeId: qSection.id } as EditOperation);
    q = apply(q, identity({ email: 'bookings@fernfield.co.za' }));
    const copies = Object.values(q.pages[qPage.id].nodes).filter(
      (n): n is InstanceNode => n.kind === 'instance' && q.components[n.definitionId]?.componentId === 'contact.details'
    );
    expect(copies.map((c) => rows(c, 'items')[0].value)).toEqual(['press@fernfield.co.za', 'press@fernfield.co.za']);
    // A property renamed in its design keeps its kept values under the new name; one kept under that name before goes.
    const renamedNode = {
      ...structuredClone(contactSection(p)),
      keepsText: ['siteName', 'detail:email:actionLink', 'detail:email:items[a%5Db].value', 'detail:email:primary']
    } as InstanceNode;
    renameDetailKeeps(
      renamedNode,
      new Map([
        ['actionLink', 'primary'],
        ['items', 'ways']
      ])
    );
    expect(renamedNode.keepsText).toEqual(['siteName', 'detail:email:primary', 'detail:email:ways[a%5Db].value']);
    // A detail the site fills in for the first time is taken up by the places that already show it.
    let t = business();
    const tPage = { kind: 'page' as const, id: contactPage(t).id };
    t = apply(t, {
      type: 'instance.setProp',
      owner: tPage,
      nodeId: contactSection(t).id,
      prop: 'items',
      itemId: rows(contactSection(t), 'items')[0].id,
      field: 'value',
      value: 'orders@fernfield.co.za'
    });
    t = apply(t, identity({ email: 'orders@fernfield.co.za' }), identity({ email: 'shop@fernfield.co.za' }));
    expect(details(t)[0]).toEqual(['shop@fernfield.co.za', { type: 'email', target: 'shop@fernfield.co.za' }]);
  });

  it('never touches a contact form’s settings, fields or placeholders', () => {
    let s = business();
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(s, {
      type: 'node.insert',
      owner: page,
      componentId: 'contact.form',
      newNodeId: 'n_form',
      props: { provider: 'netlify', formName: '4 Bree Street' }
    } as EditOperation);
    const fields = (s.pages[page.id].nodes.n_form as InstanceNode).props.fields as ListItem[];
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: 'n_form',
      prop: 'fields',
      itemId: fields[0].id,
      field: 'placeholder',
      value: SAMPLE_CONTACT.email
    } as EditOperation);
    const before = structuredClone((s.pages[page.id].nodes.n_form as InstanceNode).props);
    // A copy of the theme's form, under a name of its own, is a form too, and so is any design whose code sends one.
    const coded = {
      ...structuredClone(s.components[(s.pages[page.id].nodes.n_form as InstanceNode).definitionId]),
      id: 'project.coded-form',
      componentId: 'coded.form',
      owner: 'project' as const
    };
    delete (coded as { provenance?: unknown }).provenance;
    s.components[coded.id] = coded as never;
    s.pages[page.id].nodes.n_coded = {
      ...structuredClone(s.pages[page.id].nodes.n_form as InstanceNode),
      id: 'n_coded',
      definitionId: coded.id
    };
    s.pages[page.id].rootIds.push('n_coded');
    const form = s.pages[page.id].nodes.n_form as InstanceNode;
    const copy = {
      ...structuredClone(s.components[form.definitionId]),
      id: 'project.my-form',
      componentId: 'my.form',
      owner: 'project' as const,
      provenance: { pack: 'foundation', packVersion: '0', componentId: 'contact.form' }
    };
    s.components[copy.id] = copy as never;
    s.pages[page.id].nodes.n_copy = { ...structuredClone(form), id: 'n_copy', definitionId: copy.id };
    s.pages[page.id].rootIds.push('n_copy');
    s = apply(s, identity({ address: '4 Bree Street', email: 'orders@fernfield.co.za' }), identity({ address: '9 Long Street' }));
    expect((s.pages[page.id].nodes.n_form as InstanceNode).props).toEqual(before);
    expect((s.pages[page.id].nodes.n_copy as InstanceNode).props).toEqual(before);
    expect((s.pages[page.id].nodes.n_coded as InstanceNode).props).toEqual(before);
  });

  it('fills the details into a Contact section placed afterwards, and into a new Contact page', () => {
    let s = apply(business(), identity(FLORIST));
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    s = apply(s, { type: 'node.insert', owner: { kind: 'page', id: about.id }, componentId: 'contact.details' } as EditOperation);
    const added = placed(s, about.id, 'contact.details');
    const filled = [
      ['orders@fernfield.co.za', { type: 'email', target: 'orders@fernfield.co.za' }],
      ['+27 21 555 0199', { type: 'tel', target: '+27215550199' }],
      ['4 Bree Street, Cape Town', { type: 'none', target: '' }],
      [FLORIST_HOURS, { type: 'none', target: '' }]
    ];
    expect(rows(added, 'items').map((i) => [i.value, i.link])).toEqual(filled);
    expect(added.props.actionLink).toEqual({ type: 'email', target: 'orders@fernfield.co.za' });
    s = apply(s, { type: 'page.create', title: 'Visit', route: '/visit/', layoutId: 'contact' } as EditOperation);
    const visit = Object.values(s.pages).find((p) => p.route === '/visit/')!;
    const started = placed(s, visit.id, 'contact.details');
    expect(rows(started, 'items').map((i) => [i.value, i.link])).toEqual(filled);
    expect(started.props.actionLink).toEqual({ type: 'email', target: 'orders@fernfield.co.za' });
  });

  it('keeps the values an insert gives, and the samples of a detail a field has no room for', () => {
    let s = apply(business(), identity(FLORIST));
    const about = { kind: 'page' as const, id: Object.values(s.pages).find((p) => p.route === '/about/')!.id };
    s = apply(s, {
      type: 'node.insert',
      owner: about,
      componentId: 'cta.banner',
      newNodeId: 'n_sample',
      props: { primaryLink: { type: 'email', target: SAMPLE_CONTACT.email } }
    } as EditOperation);
    expect((s.pages[about.id].nodes.n_sample as InstanceNode).props.primaryLink).toEqual({ type: 'email', target: SAMPLE_CONTACT.email });
    const def = s.components[contactSection(s).definitionId];
    const items = def.properties.items;
    if (items.type !== 'list' || items.fields.value.type !== 'string') throw new Error('unexpected section');
    items.fields.value.maxLength = 20;
    s = apply(s, { type: 'node.insert', owner: about, componentId: 'contact.details', newNodeId: 'n_short' } as EditOperation);
    const short = s.pages[about.id].nodes.n_short as InstanceNode;
    // The email, address and hours do not fit in 20 characters: each keeps its sample, its links too. The number fits.
    expect(rows(short, 'items').map((i) => [i.value, i.link])).toEqual([
      [SAMPLE_CONTACT.email, { type: 'email', target: SAMPLE_CONTACT.email }],
      ['+27 21 555 0199', { type: 'tel', target: '+27215550199' }],
      [SAMPLE_CONTACT.address, { type: 'none', target: '' }],
      [SAMPLE_CONTACT.hours, { type: 'none', target: '' }]
    ]);
    expect(short.props.actionLink).toEqual({ type: 'email', target: SAMPLE_CONTACT.email });
  });

  it('fills an object’s fields an insert leaves to the design', () => {
    let s = apply(business(), identity({ email: 'orders@fernfield.co.za' }));
    const def = s.components[contactSection(s).definitionId];
    def.properties.card = {
      type: 'object',
      label: 'Card',
      fields: {
        title: { type: 'string', label: 'Title', default: 'Write' },
        link: { type: 'link', label: 'Link', default: { type: 'email', target: SAMPLE_CONTACT.email } }
      },
      default: { title: 'Write', link: { type: 'email', target: SAMPLE_CONTACT.email } }
    } as never;
    const about = { kind: 'page' as const, id: Object.values(s.pages).find((p) => p.route === '/about/')!.id };
    s = apply(s, {
      type: 'node.insert',
      owner: about,
      definitionId: def.id,
      newNodeId: 'n_card',
      props: { card: { title: 'Say hello' } }
    } as EditOperation);
    expect((s.pages[about.id].nodes.n_card as InstanceNode).props.card).toEqual({
      title: 'Say hello',
      link: { type: 'email', target: 'orders@fernfield.co.za' }
    });
  });

  it('follows the footer’s design defaults when it keeps none of its own, keeping the rows’ IDs and styles', () => {
    const s0 = business();
    delete footer(s0).props.contact;
    const defaults = s0.components[footer(s0).definitionId].properties.contact.default as ListItem[];
    const was = structuredClone(defaults);
    footer(s0).itemOverrides = { link: { list: 'contact', items: { [defaults[0].id]: { base: { color: 'red' } } } } } as never;
    const s = apply(s0, identity({ address: '4 Bree Street, Cape Town' }));
    const list = rows(footer(s), 'contact');
    expect(list.map((i) => [i.id, i.label])).toEqual([
      [defaults[0].id, SAMPLE_CONTACT.email],
      [defaults[1].id, SAMPLE_CONTACT.phone],
      [defaults[2].id, '4 Bree Street, Cape Town']
    ]);
    expect(footer(s).itemOverrides).toEqual({ link: { list: 'contact', items: { [defaults[0].id]: { base: { color: 'red' } } } } });
    expect(s.components[footer(s).definitionId].properties.contact.default).toEqual(was);
  });

  it('keeps a link a placement leaves to its design kept through an edit of the field beside it', () => {
    let s = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    const page = { kind: 'page' as const, id: contactPage(s).id };
    const def = s.components[contactSection(s).definitionId];
    def.properties.card = {
      type: 'object',
      label: 'Card',
      fields: {
        title: { type: 'string', label: 'Title', default: 'Write' },
        link: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
      },
      default: { title: 'Press', link: { type: 'email', target: 'press@fernfield.co.za' } }
    } as never;
    contactSection(s).props.card = { title: 'Press desk' };
    s = apply(s, identity({ email: 'press@fernfield.co.za' }));
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: contactSection(s).id,
      prop: 'card',
      field: 'title',
      value: 'Press office'
    });
    s = apply(s, identity({ email: 'bookings@fernfield.co.za' }));
    expect(contactSection(s).props.card).toMatchObject({ title: 'Press office', link: { type: 'email', target: 'press@fernfield.co.za' } });
  });

  it('leaves a link to a mailbox written in another case, which a mail host may tell apart', () => {
    let s = apply(business(), identity({ email: 'press@fernfield.co.za' }));
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(s, {
      type: 'instance.setProp',
      owner: page,
      nodeId: contactSection(s).id,
      prop: 'actionLink',
      value: { type: 'email', target: 'PRESS@FernField.co.za' }
    });
    s = apply(s, identity({ email: 'Press@fernfield.co.za' }));
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: 'PRESS@FernField.co.za' });
    expect(details(s)[0]).toEqual(['Press@fernfield.co.za', { type: 'email', target: 'Press@fernfield.co.za' }]);
    // A row ID of any characters is a name, never a failure.
    const t = apply(business(), identity({ email: 'info@fernfield.co.za' }));
    contactSection(t).props.items = [
      {
        ...rows(contactSection(t), 'items')[0],
        id: '\ud800%5d]',
        value: 'press@fernfield.co.za',
        link: { type: 'email', target: 'press@fernfield.co.za' }
      }
    ];
    const u = apply(apply(t, identity({ email: 'press@fernfield.co.za' })), identity({ email: 'bookings@fernfield.co.za' }));
    expect(rows(contactSection(u), 'items')[0].value).toBe('press@fernfield.co.za');
  });

  it('follows the fields of an object as the site build shows them', () => {
    const s0 = business();
    const def = s0.components[contactSection(s0).definitionId];
    def.properties.card = {
      type: 'object',
      label: 'Card',
      fields: {
        title: { type: 'string', label: 'Title', default: 'Write' },
        link: { type: 'link', label: 'Link', default: { type: 'email', target: SAMPLE_CONTACT.email } }
      },
      default: { title: 'Press', link: { type: 'email', target: 'press@fernfield.co.za' } }
    } as never;
    contactSection(s0).props.card = { title: 'Press desk' };
    const s = apply(s0, identity({ email: 'orders@fernfield.co.za' }));
    // The object's default opens the press desk, which the placement shows: that is not the sample.
    expect(contactSection(s).props.card).toEqual({ title: 'Press desk' });
    // A field the placement shows the sample in follows.
    const t = structuredClone(s0);
    contactSection(t).props.card = { title: 'Write', link: { type: 'email', target: SAMPLE_CONTACT.email } };
    expect(contactSection(apply(t, identity({ email: 'orders@fernfield.co.za' }))).props.card).toEqual({
      title: 'Write',
      link: { type: 'email', target: 'orders@fernfield.co.za' }
    });
  });

  it('follows in the project’s own designs, and leaves a plain button the author filled in', () => {
    let s = business();
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(s, {
      type: 'component.createFromNode',
      owner: page,
      nodeId: contactSection(s).id,
      name: 'Our contact card'
    } as EditOperation);
    s = apply(s, { type: 'node.insert', owner: page, primitive: 'button', newNodeId: 'n_write' } as EditOperation);
    const button = s.pages[page.id].nodes.n_write as unknown as { kind: string; label: unknown; link: unknown };
    expect(button.kind).toBe('link');
    Object.assign(button, { label: SAMPLE_CONTACT.email, link: { type: 'email', target: SAMPLE_CONTACT.email } });
    s = apply(s, identity({ email: 'orders@fernfield.co.za' }));
    const card = Object.values(s.components).find((d) => d.name === 'Our contact card')!;
    expect(JSON.stringify(card.tree)).toContain('orders@fernfield.co.za');
    expect(JSON.stringify(card.tree)).not.toContain(SAMPLE_CONTACT.email);
    // A primitive holds only what the author typed into it.
    const link = s.pages[page.id].nodes.n_write as unknown as { label: string; link: unknown };
    expect([link.label, link.link]).toEqual([SAMPLE_CONTACT.email, { type: 'email', target: SAMPLE_CONTACT.email }]);
  });

  it('never touches a design’s property that it hands on to a form inside it', () => {
    let s = business();
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(s, {
      type: 'node.insert',
      owner: page,
      componentId: 'contact.form',
      newNodeId: 'n_form',
      props: { provider: 'netlify' }
    } as EditOperation);
    s = apply(s, { type: 'component.createFromNode', owner: page, nodeId: 'n_form', name: 'Booking form' } as EditOperation);
    const design = Object.values(s.components).find((d) => d.name === 'Booking form')!;
    const inner = Object.values(design.tree!.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
    design.properties.bookingName = { type: 'string', label: 'Booking name', default: '' } as never;
    inner.props.formName = { $prop: 'bookingName' };
    const placedDesign = Object.values(s.pages[page.id].nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === design.id
    )!;
    placedDesign.props.bookingName = '4 Bree Street';
    s = apply(s, identity({ address: '4 Bree Street' }), identity({ address: '9 Long Street' }));
    expect((s.pages[page.id].nodes[placedDesign.id] as InstanceNode).props.bookingName).toBe('4 Bree Street');
  });

  it('refuses a detail too long for a place that shows it, changing nothing', () => {
    const s0 = business();
    const def = s0.components[footer(s0).definitionId];
    const contact = def.properties.contact;
    if (contact.type !== 'list' || contact.fields.label.type !== 'string') throw new Error('unexpected footer');
    contact.fields.label.maxLength = 20;
    const snapshot = structuredClone(s0);
    expect(() => apply(s0, identity({ email: 'a@fernfield.co.za', address: '4 Bree Street, Gardens, Cape Town' }))).toThrow(
      "The footer shows the site's address in Contact details → Text shown, which holds at most 20 characters. Use a shorter address, or give it its own text first."
    );
    expect(s0).toEqual(snapshot);
  });

  it('writes the hours out again when the site’s language changes', () => {
    let s = apply(business(), identity(FLORIST));
    s = apply(s, { type: 'site.update', language: 'fr' });
    expect(details(s)[3][0]).toBe('Lundi – vendredi, 8:30 – 17:30; Samedi, 9:00 – 13:00');
    s = apply(s, { type: 'site.update', language: 'de' });
    expect(details(s)[3][0]).toBe('Montag – Freitag, 8:30 – 17:30; Samstag, 9:00 – 13:00');
  });

  it('says where each detail shows, and where only its sample is left', () => {
    const s0 = business();
    const sample = (s: ProjectState, detail: string) =>
      detailPlaces(s)
        .filter((p) => p.detail === detail)
        .map((p) => [p.where, p.prop, p.kind, p.shows]);
    expect(sample(s0, 'telephone')).toEqual([
      ['Footer', 'contact', 'text', 'sample'],
      ['Footer', 'contact', 'link', 'sample'],
      ['Contact', 'items', 'text', 'sample'],
      ['Contact', 'items', 'link', 'sample']
    ]);
    const s = apply(s0, identity({ email: 'orders@fernfield.co.za' }));
    expect(sample(s, 'email')).toEqual([
      ['Footer', 'contact', 'text', 'site'],
      ['Footer', 'contact', 'link', 'site'],
      ['Contact', 'items', 'text', 'site'],
      ['Contact', 'items', 'link', 'site'],
      ['Contact', 'actionLink', 'link', 'site']
    ]);
    expect(sample(s, 'telephone')).toEqual(sample(s0, 'telephone'));
    expect(sample(s, 'address')).toEqual([
      ['Footer', 'contact', 'text', 'sample'],
      ['Contact', 'items', 'text', 'sample']
    ]);
    expect(sample(s, 'openingHours')).toEqual([['Contact', 'items', 'text', 'sample']]);
  });

  it('lets one detail change a place another detail already shows as it is', () => {
    let s = apply(business(), identity({ telephone: '1 234', address: '1234' }));
    expect(details(s)[2][0]).toBe('1234');
    s = apply(s, identity({ telephone: '1234', address: '5 Long Street' }));
    expect(details(s)[2][0]).toBe('5 Long Street');
  });

  it('replaces samples left behind only for the details an edit names', () => {
    let s = apply(business(), identity({ email: 'orders@fernfield.co.za', address: '4 Bree Street' }));
    const about = { kind: 'page' as const, id: Object.values(s.pages).find((p) => p.route === '/about/')!.id };
    s = apply(s, { type: 'node.insert', owner: about, componentId: 'contact.details', newNodeId: 'n_left' } as EditOperation);
    const left = s.pages[about.id].nodes.n_left as InstanceNode;
    left.props = {
      ...left.props,
      items: rows(left, 'items').map((i, n) =>
        n === 0 ? { ...i, value: SAMPLE_CONTACT.email } : n === 2 ? { ...i, value: SAMPLE_CONTACT.address } : i
      )
    };
    s = apply(s, identity({ twitterSite: '@fernfield' }));
    expect(
      rows(s.pages[about.id].nodes.n_left as InstanceNode, 'items')
        .map((i) => i.value)
        .slice(0, 3)
    ).toEqual([SAMPLE_CONTACT.email, '+1 555 0134', SAMPLE_CONTACT.address]);
    s = apply(s, identity({ email: 'orders@fernfield.co.za' }));
    expect(
      rows(s.pages[about.id].nodes.n_left as InstanceNode, 'items')
        .map((i) => i.value)
        .slice(0, 3)
    ).toEqual(['orders@fernfield.co.za', '+1 555 0134', SAMPLE_CONTACT.address]);
  });
});

describe('a contact detail the author changes in one place on a page (#6839)', () => {
  const site = () => apply(business(), identity(FLORIST));
  const contact = (s: ProjectState) => ({ owner: { kind: 'page' as const, id: contactPage(s).id }, nodeId: contactSection(s).id });
  /** The Contact section's row `i` (0 the email, 1 the number) given another text, as typing on the page saves it. */
  const row = (s: ProjectState, i: number, value: string): EditOperation => ({
    type: 'instance.setProp',
    ...contact(s),
    prop: 'items',
    itemId: rows(contactSection(s), 'items')[i].id,
    field: 'value',
    value
  });
  const edited = (before: ProjectState, ...ops: EditOperation[]) => {
    const after = apply(before, ...ops);
    return { after, departed: departedDetails(before, after, ops) };
  };
  const mail = (target: string) => ({ type: 'email', target });

  it('says where the old email address still shows, and takes the new one to each place that follows Site details', () => {
    const before = site();
    const { after, departed } = edited(before, row(before, 0, 'repairs@fernfield.co.za'));
    // Only that row and its own link changed (#1352).
    expect(details(after)[0]).toEqual(['repairs@fernfield.co.za', mail('repairs@fernfield.co.za')]);
    expect(contactSection(after).props.actionLink).toEqual(mail(FLORIST.email));
    expect(departed).toEqual([
      { detail: 'email', from: FLORIST.email, spots: [expect.objectContaining(contact(before)), expect.objectContaining(contact(before))] }
    ]);
    const offer = detailOffer(after, departed[0])!;
    expect(offer.to).toBe('repairs@fernfield.co.za');
    expect(offer.still).toBe(`Other parts of “Contact” and the footer still use ${FLORIST.email}.`);
    let s = apply(after, ...offer.operations);
    for (const email of ['repairs@fernfield.co.za', 'later@fernfield.co.za']) {
      expect(details(s)[0]).toEqual([email, mail(email)]);
      expect(contactSection(s).props.actionLink).toEqual(mail(email));
      expect(footerRows(s)[0]).toEqual([email, mail(email)]);
      // The row edited follows Site details again, as every other place does: the next change reaches it too.
      s = apply(s, identity({ email: 'later@fernfield.co.za' }));
    }
    expect(detailOffer(s, departed[0])).toBeNull();
  });

  it('offers a corrected number the same way, written as the author wrote it', () => {
    const before = site();
    const { after, departed } = edited(before, row(before, 1, '+27 (21) 555-0111'));
    expect(departed.map((d) => d.detail)).toEqual(['telephone']);
    const s = apply(after, ...detailOffer(after, departed[0])!.operations);
    expect(details(s)[1]).toEqual(['+27 (21) 555-0111', { type: 'tel', target: '+27215550111' }]);
    expect(footerRows(s)[1]).toEqual(['+27 (21) 555-0111', { type: 'tel', target: '+27215550111' }]);
    expect(details(apply(s, identity({ telephone: '+27 21 555 0122' })))[1][0]).toBe('+27 21 555 0122');
  });

  it('offers the number of a call button, keeping the words around it', () => {
    const start = site();
    const before = apply(start, ...callAction(start, 'Call +27 21 555 0199', '+27215550199'));
    const { after, departed } = edited(before, ...callAction(before, 'Ring us on +27 21 555 0111', '+27215550111'));
    const offer = detailOffer(after, departed[0])!;
    expect(offer.to).toBe('+27 21 555 0111');
    const s = apply(after, ...offer.operations);
    expect(action(s)).toEqual(['Ring us on +27 21 555 0111', { type: 'tel', target: '+27215550111' }]);
    expect(action(apply(s, identity({ telephone: '+27 21 555 0122' })))).toEqual([
      'Ring us on +27 21 555 0122',
      { type: 'tel', target: '+27215550122' }
    ]);
  });

  it('offers what a button’s link alone was changed to, keeping the subject it adds', () => {
    const before = site();
    const target = 'repairs@fernfield.co.za?subject=Repairs';
    const { after, departed } = edited(before, {
      type: 'instance.setProp',
      ...contact(before),
      prop: 'actionLink',
      value: mail(target)
    } as EditOperation);
    const offer = detailOffer(after, departed[0])!;
    expect(offer.to).toBe('repairs@fernfield.co.za');
    const s = apply(after, ...offer.operations);
    expect(contactSection(s).props.actionLink).toEqual(mail(target));
    expect(details(s)[0]).toEqual(['repairs@fernfield.co.za', mail('repairs@fernfield.co.za')]);
    // The button follows Site details again too.
    expect(contactSection(apply(s, identity({ email: 'later@fernfield.co.za' }))).props.actionLink).toEqual(
      mail('later@fernfield.co.za?subject=Repairs')
    );
  });

  it('changes nothing of the place edited but that it follows Site details: its words, its link, its length', () => {
    const start = apply(business(), identity({ telephone: '020 7946 0018' }));
    const link = (target: string): EditOperation =>
      ({ ...row(start, 1, ''), field: 'link', value: { type: 'tel', target } }) as EditOperation;
    // A link of its own, which dials the number typed with its country code, is left as it is.
    let before = apply(start, link('+442079460020'));
    let edit = edited(before, row(before, 1, '020 7946 0020'));
    let s = apply(edit.after, ...detailOffer(edit.after, edit.departed[0])!.operations);
    expect(details(s)[1]).toEqual(['020 7946 0020', { type: 'tel', target: '+442079460020' }]);
    expect(footerRows(s)[1][0]).toBe('020 7946 0020');
    expect(details(apply(s, identity({ telephone: '020 7946 0033' })))[1][0]).toBe('020 7946 0033');

    // Words given to a button that already dialled the new number stay.
    const florist = site();
    before = apply(florist, ...callAction(florist, '+27 21 555 0199', '+27215550111'));
    edit = edited(before, callAction(before, 'Call +27 21 555 0111', '')[0]);
    s = apply(edit.after, ...detailOffer(edit.after, edit.departed[0])!.operations);
    expect(action(s)).toEqual(['Call +27 21 555 0111', { type: 'tel', target: '+27215550111' }]);
    expect(action(apply(s, identity({ telephone: '+27 21 555 0122' })))[0]).toBe('Call +27 21 555 0122');
  });

  it('never needs room for the old value where the new one fits', () => {
    let before = site();
    before = structuredClone(apply(before, ...callAction(before, '+27215550199', '+27215550199')));
    (before.components[contactSection(before).definitionId].properties.actionLabel as { maxLength?: number }).maxLength = 12;
    const { after, departed } = edited(before, ...callAction(before, '+27215550111', '+27215550111'));
    const s = apply(after, ...detailOffer(after, departed[0])!.operations);
    expect(action(s)).toEqual(['+27215550111', { type: 'tel', target: '+27215550111' }]);
    expect(s.site.identity?.telephone).toBe('+27215550111');
  });

  it('takes a short number from a button’s words as they write it', () => {
    const start = apply(business(), identity({ telephone: '116 000' }));
    const before = apply(start, ...callAction(start, 'Call 116 000', '116000'));
    const { after, departed } = edited(before, ...callAction(before, 'Call 116 117', '116117'));
    const offer = detailOffer(after, departed[0])!;
    expect(offer.to).toBe('116 117');
    const s = apply(after, ...offer.operations);
    expect(action(s)[0]).toBe('Call 116 117');
    expect(action(apply(s, identity({ telephone: '116 000' })))).toEqual(['Call 116 000', { type: 'tel', target: '116000' }]);
  });

  it('takes a number with a bracketed zero from a button’s words, which its link leaves out', () => {
    const start = site();
    const before = apply(start, ...callAction(start, 'Call +27 21 555 0199', '+27215550199'));
    const { after, departed } = edited(before, ...callAction(before, 'Call +44 (0)20 7946 0020', '+442079460020'));
    const offer = detailOffer(after, departed[0])!;
    expect(offer.to).toBe('+44 (0)20 7946 0020');
    const s = apply(after, ...offer.operations);
    expect(action(s)).toEqual(['Call +44 (0)20 7946 0020', { type: 'tel', target: '+442079460020' }]);
    expect(action(apply(s, identity({ telephone: '+27 21 555 0122' })))).toEqual([
      'Call +27 21 555 0122',
      { type: 'tel', target: '+27215550122' }
    ]);
  });

  it('brings a button’s words along when only its link was given the new number', () => {
    const start = site();
    const before = apply(start, ...callAction(start, 'Call +27 21 555 0199 today', '+27215550199'));
    const { after, departed } = edited(before, callAction(before, '', '+27215550111')[1]);
    expect(action(after)[0]).toBe('Call +27 21 555 0199 today');
    const offer = detailOffer(after, departed[0])!;
    const s = apply(after, ...offer.operations);
    expect(action(s)).toEqual([`Call ${offer.to} today`, { type: 'tel', target: '+27215550111' }]);
    expect(action(apply(s, identity({ telephone: '+27 21 555 0122' })))[0]).toBe('Call +27 21 555 0122 today');
    expect(footerRows(s)[1]).toEqual([offer.to, { type: 'tel', target: '+27215550111' }]);
    // Words that showed another number, the catalogue's sample even, never followed the site's.
    const other = apply(start, ...callAction(start, `Call ${SAMPLE_CONTACT.phone}`, '+27215550199'));
    const moved = edited(other, callAction(other, '', '+27215550111')[1]);
    const adopted = apply(moved.after, ...detailOffer(moved.after, moved.departed[0])!.operations);
    expect(action(adopted)).toEqual([`Call ${SAMPLE_CONTACT.phone}`, { type: 'tel', target: '+27215550111' }]);
  });

  it('offers the address a link was given after its words became a label', () => {
    const before = site();
    const words = edited(before, row(before, 0, 'Email'));
    expect(detailOffer(words.after, words.departed[0])!.to).toBeNull();
    const link = edited(words.after, {
      ...row(words.after, 0, ''),
      field: 'link',
      value: mail('repairs@fernfield.co.za')
    } as EditOperation);
    // In either order of the edits: a label is never taken for an address half typed.
    const joined = { ...words.departed[0], spots: [...link.departed[0].spots, ...words.departed[0].spots] };
    const offer = detailOffer(link.after, joined)!;
    expect(offer.to).toBe('repairs@fernfield.co.za');
    expect(detailOffer(link.after, { ...joined, spots: [...joined.spots].reverse() })!.to).toBe('repairs@fernfield.co.za');
    const s = apply(link.after, ...offer.operations);
    expect(details(s)[0]).toEqual(['Email', mail('repairs@fernfield.co.za')]);
    expect(details(apply(s, identity({ email: 'later@fernfield.co.za' })))[0]).toEqual(['Email', mail('later@fernfield.co.za')]);
  });

  it('notices a value put back to a design default that shows another address', () => {
    const before = structuredClone(site());
    const node = contactSection(before);
    before.components[node.definitionId].properties.actionLink.default = mail('default@fernfield.co.za') as never;
    const { departed } = edited(before, { type: 'instance.resetProp', ...contact(before), prop: 'actionLink' });
    expect(departed).toEqual([{ detail: 'email', from: FLORIST.email, spots: [{ ...contact(before), key: 'actionLink' }] }]);
  });

  it('reads a number among a button’s words as a change of Site details would', () => {
    // Words kept with a link of the author's own never followed the site's number.
    let kept = apply(business(), identity({ telephone: '+27 21 555 0199' }));
    kept = apply(kept, ...callAction(kept, 'Call +44 20 7946 0018', '+442079460018'));
    kept = apply(kept, identity({ telephone: '+44 20 7946 0018' }));
    kept = apply(kept, callAction(kept, 'Ring +44 20 7946 0018', '+442079460018')[0]);
    expect(edited(kept, callAction(kept, 'Ring +44 20 7946 0099', '')[0]).departed).toEqual([]);
    // Nor did the words of an hours note that mentions it.
    const note = 'By appointment, call +27 21 555 0199';
    let hours = apply(business(), identity({ kind: 'LocalBusiness', telephone: '+27 21 555 0199', hoursNote: note }));
    hours = apply(hours, ...callAction(hours, note, '+27215550199'));
    const { departed } = edited(hours, ...callAction(hours, 'Call +27 21 555 0111', '+27215550111'));
    expect(departed.flatMap((d) => d.spots.map((p) => p.key))).toEqual(['actionLink']);
  });

  it('leaves the places with a value of their own alone', () => {
    const start = site();
    const own = rows(footer(start), 'contact')[0];
    const press = { label: 'press@fernfield.co.za', link: mail('press@fernfield.co.za') };
    const before = apply(start, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: footer(start).id,
      prop: 'contact',
      itemId: own.id,
      value: press
    } as EditOperation);
    const { after, departed } = edited(before, row(before, 0, 'repairs@fernfield.co.za'));
    const offer = detailOffer(after, departed[0])!;
    expect(offer.still).toBe(`Other parts of “Contact” still use ${FLORIST.email}.`);
    expect(footerRows(apply(after, ...offer.operations))[0]).toEqual([press.label, press.link]);
  });

  it('follows an address still being typed to its end, and offers none that is not whole', () => {
    const before = site();
    const { after: half, departed } = edited(before, row(before, 0, 'repairs@'));
    expect(detailOffer(half, departed[0])).toMatchObject({ to: null, operations: [] });
    // Nor the address typed before it, which the link beside it still opens.
    const whole = edited(before, row(before, 0, 'first@fernfield.co.za'));
    for (const text of ['second@', 'second@fernfield', '']) {
      const again = apply(whole.after, row(whole.after, 0, text));
      expect(details(again)[0]).toEqual([text, mail('first@fernfield.co.za')]);
      expect(detailOffer(again, whole.departed[0]), text).toMatchObject({ to: null, operations: [] });
    }
    const next = edited(half, row(half, 0, 'repairs@fernfield.co.za'));
    // The row had stopped following already: the first edit's departure still tells what to offer.
    expect(next.departed).toEqual([]);
    const s = apply(next.after, ...detailOffer(next.after, departed[0])!.operations);
    expect(details(s)[0]).toEqual(['repairs@fernfield.co.za', mail('repairs@fernfield.co.za')]);
    expect(contactSection(s).props.actionLink).toEqual(mail('repairs@fernfield.co.za'));
  });

  it('has nothing to offer once the edit is undone, Site details changes, or nothing else shows the old value', () => {
    const before = site();
    const { after, departed } = edited(before, row(before, 0, 'repairs@fernfield.co.za'));
    expect(detailOffer(before, departed[0])).toBeNull();
    expect(detailOffer(apply(after, identity({ email: 'new@fernfield.co.za' })), departed[0])).toBeNull();
    const email = rows(footer(after), 'contact')[0];
    const alone = apply(
      after,
      { type: 'instance.setProp', ...contact(after), prop: 'actionLink', value: { type: 'none', target: '' } } as EditOperation,
      { type: 'instance.listRemove', owner: { kind: 'shell', id: 'footer' }, nodeId: footer(after).id, prop: 'contact', itemId: email.id }
    );
    expect(detailOffer(alone, departed[0])).toBeNull();
  });

  it('notices no departure where none was made: the same number respaced, a place of its own, another field', () => {
    const before = site();
    expect(edited(before, row(before, 1, '+27 (21) 555-0199')).departed).toEqual([]);
    const own = apply(before, row(before, 0, 'repairs@fernfield.co.za'));
    expect(edited(own, row(own, 0, 'other@fernfield.co.za')).departed).toEqual([]);
    expect(edited(before, { ...row(before, 0, 'Write to us'), field: 'label' } as EditOperation).departed).toEqual([]);
    expect(edited(before, identity({ email: 'new@fernfield.co.za' })).departed).toEqual([]);
    // Nothing in Site details yet: the sample is replaced as it always was.
    const samples = business();
    expect(edited(samples, row(samples, 0, 'repairs@fernfield.co.za')).departed).toEqual([]);
  });
});

describe('the links a visitor gets from each way of giving an email address (#6362)', () => {
  it('changes one contact method alone, or every sample through Site details, which leaves that method its own', () => {
    const start = business();
    const section = contactSection(start);
    const method = rows(section, 'items').find((i) => i.value === SAMPLE_CONTACT.email)!;
    /** Where the selected method, the section's button and the footer's email row each send a visitor. */
    const visitor = (s: ProjectState) => {
      const sent = (source: string, prop: string) => JSON.parse(new RegExp(`\\b${prop}=\\{(.*)\\}$`, 'm').exec(source)![1]);
      const page = generatePage(s, contactPage(s), {});
      const inFooter = sent(generateLayout(s, {}), 'contact') as { link?: { href: string } }[];
      return {
        method: (sent(page, 'items') as { id: string; link: { href: string } }[]).find((i) => i.id === method.id)!.link.href,
        button: sent(page, 'actionLink').href as string,
        footer: inFooter.find((i) => i.link?.href.startsWith('mailto:'))!.link!.href
      };
    };
    // The Value alone, as typed: its link follows it.
    const local = apply(start, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: contactPage(start).id },
      nodeId: section.id,
      prop: 'items',
      itemId: method.id,
      field: 'value',
      value: 'visits@kloof.test'
    });
    const sample = `mailto:${SAMPLE_CONTACT.email}`;
    expect(visitor(local)).toEqual({ method: 'mailto:visits@kloof.test', button: sample, footer: sample });

    const wide = 'mailto:hello@kloof.test';
    const given = identity({ email: 'hello@kloof.test' });
    expect(visitor(apply(start, given))).toEqual({ method: wide, button: wide, footer: wide });
    expect(visitor(apply(local, given))).toEqual({ method: 'mailto:visits@kloof.test', button: wide, footer: wide });
  });
});

describe('maps that show the site’s place (#2124)', () => {
  const PLACE = { ...FLORIST, geo: { latitude: -33.9205, longitude: 18.4185 } };
  const insertMap = (s: ProjectState, componentId: 'media.map' | 'block.map', props?: Record<string, unknown>) => {
    const page = contactPage(s).id;
    const next = apply(s, {
      type: 'node.insert',
      owner: { kind: 'page', id: page },
      componentId,
      ...(props ? { props } : {})
    } as EditOperation);
    return { s: next, map: (t: ProjectState) => placed(t, page, componentId) };
  };
  const place = (n: InstanceNode) => [n.props.address, n.props.latitude, n.props.longitude];

  it('places a Map section or a Compact map at the site’s address and position', () => {
    const s = apply(business(), identity(PLACE));
    for (const id of ['media.map', 'block.map'] as const) {
      const { s: t, map } = insertMap(s, id);
      expect(place(map(t))).toEqual(['4 Bree Street, Cape Town', '-33.9205', '18.4185']);
    }
  });

  it('places a map at the address alone while the site has no position, and leaves a place an insert gives', () => {
    const s = apply(business(), identity(FLORIST));
    const bare = insertMap(s, 'media.map');
    expect(place(bare.map(bare.s))).toEqual(['4 Bree Street, Cape Town', '', '']);
    const given = insertMap(apply(s, identity({ geo: { latitude: -33.9205, longitude: 18.4185 } })), 'media.map', {
      latitude: '51.4545',
      longitude: '-2.5879'
    });
    expect(place(given.map(given.s))).toEqual(['', '51.4545', '-2.5879']);
  });

  it('moves a map that shows the site’s place when the address or position changes, and fills one placed empty', () => {
    const empty = insertMap(business(), 'block.map');
    let s = apply(empty.s, identity(PLACE));
    expect(place(empty.map(s))).toEqual(['4 Bree Street, Cape Town', '-33.9205', '18.4185']);
    s = apply(s, identity({ geo: { latitude: -33.92, longitude: 18.42 } }));
    expect(place(empty.map(s))).toEqual(['4 Bree Street, Cape Town', '-33.92', '18.42']);
    s = apply(s, identity({ address: '9 Long Street, Cape Town' }));
    expect(place(empty.map(s))).toEqual(['9 Long Street, Cape Town', '-33.92', '18.42']);
    // Clearing the position leaves the map where it is.
    s = apply(s, identity({ geo: null }));
    expect(place(empty.map(s))).toEqual(['9 Long Street, Cape Town', '-33.92', '18.42']);
  });

  it('keeps the whole place of a map given one of its own', () => {
    const { s: placedMap, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    // Its own position: the address it shares with the site stays too, so the map never says two places.
    let s = apply(placedMap, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: contactPage(placedMap).id },
      nodeId: map(placedMap).id,
      prop: 'latitude',
      value: '-33.95'
    } as EditOperation);
    s = apply(s, identity({ address: '9 Long Street, Cape Town', geo: { latitude: -33.92, longitude: 18.42 } }));
    expect(place(map(s))).toEqual(['4 Bree Street, Cape Town', '-33.95', '18.4185']);
  });

  it('keeps a map’s own place that the site’s comes to match, until the author edits it', () => {
    const { s: shop, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    const page = contactPage(shop).id;
    const warehouse = { address: '1 Dock Road, Cape Town', geo: { latitude: -33.9, longitude: 18.43 } };
    const set = (prop: string, value: string) =>
      ({ type: 'instance.setProp', owner: { kind: 'page', id: page }, nodeId: map(shop).id, prop, value }) as EditOperation;
    let s = apply(shop, set('address', warehouse.address), set('latitude', '-33.9'), set('longitude', '18.43'));
    // The site moves to the warehouse the map already shows, then on to an office: the map stays at the warehouse.
    s = apply(s, identity(warehouse));
    expect(detailPlaces(s, { owner: { kind: 'page', id: page }, node: map(s) })[0]?.kept).toBe(true);
    s = apply(s, identity({ address: '9 Long Street, Cape Town', geo: { latitude: -33.92, longitude: 18.42 } }));
    expect(place(map(s))).toEqual(['1 Dock Road, Cape Town', '-33.9', '18.43']);
    // Kept only while it matches: back at the warehouse and edited, it is the author's choice again, and follows.
    s = apply(s, identity(warehouse));
    s = apply(s, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: page },
      nodeId: map(s).id,
      prop: 'latitude',
      value: '-33.90'
    } as EditOperation);
    s = apply(s, identity({ address: '9 Long Street, Cape Town', geo: { latitude: -33.92, longitude: 18.42 } }));
    expect(place(map(s))).toEqual(['9 Long Street, Cape Town', '-33.92', '18.42']);
  });

  it('leaves every map where it is when part of the site’s place is cleared, even as the rest changes', () => {
    const { s: placedMap, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    const s = apply(placedMap, identity({ address: '9 Long Street, Cape Town', geo: null }));
    expect(place(map(s))).toEqual(['4 Bree Street, Cape Town', '-33.9205', '18.4185']);
  });

  it('leaves a map behind with the address when it is cleared, and moves it to the new one when asked (#6841)', () => {
    const { s, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    const cleared = apply(s, identity({ address: null }));
    expect(place(map(cleared))).toEqual(place(map(s)));
    expect(clearedPlaces(cleared).map((p) => p.prop)).toEqual(['contact', 'items', 'address']);
    const moved = { address: '9 Long Street, Cape Town', geo: { latitude: -33.9249, longitude: 18.4173 } };
    let t = apply(cleared, identity(moved));
    expect(place(map(t))).toEqual(place(map(s)));
    t = apply(t, reconnect('address'));
    expect(place(map(t))).toEqual(['9 Long Street, Cape Town', '-33.9249', '18.4173']);
    expect(clearedDetailNotes(t)).toEqual({});
    // It follows again, and the old address given back does the same by itself.
    expect(place(map(apply(t, identity({ address: '1 Adderley Street, Cape Town' }))))[0]).toBe('1 Adderley Street, Cape Town');
    const back = apply(cleared, identity({ address: PLACE.address }), identity({ address: '1 Adderley Street, Cape Town' }));
    expect(place(map(back))[0]).toBe('1 Adderley Street, Cape Town');

    // Given back with another position, it moves to that one; another design of map is left behind as this one was.
    const pinned = apply(cleared, identity({ address: PLACE.address, geo: moved.geo }));
    expect(place(map(pinned))).toEqual([PLACE.address, '-33.9249', '18.4173']);
    expect(clearedDetailNotes(pinned)).toEqual({});
    const compact = apply(cleared, {
      type: 'instance.swapComponent',
      owner: { kind: 'page', id: contactPage(cleared).id },
      nodeId: map(cleared).id,
      componentId: 'block.map',
      allowDrops: true
    } as EditOperation);
    const at = (s: ProjectState) => place(contactPage(s).nodes[map(cleared).id] as InstanceNode);
    expect(at(compact)).toEqual(place(map(s)));
    expect(at(apply(compact, identity(moved), reconnect('address')))).toEqual([moved.address, '-33.9249', '18.4173']);

    // Given back with no position, it keeps its old pin and waits: the next address and position move it when asked.
    let waits = apply(cleared, identity({ geo: null }), identity({ address: PLACE.address }));
    expect(place(map(waits))).toEqual(place(map(s)));
    waits = apply(waits, identity(moved));
    expect(clearedDetailNotes(waits).address).toMatchObject({ text: `“${PLACE.address}” is still in “Contact”.` });
    expect(place(map(apply(waits, reconnect('address'))))).toEqual([moved.address, '-33.9249', '18.4173']);

    // With the position gone too, the new address would stand beside the old pin: the map is named, and left to the author.
    let u = apply(cleared, identity({ geo: null }), identity({ address: moved.address }), reconnect('address'));
    expect(place(map(u))).toEqual(place(map(s)));
    expect(clearedDetailNotes(u).address).toEqual({
      text: `“${PLACE.address}” is still in “Contact”. Change it there.`,
      places: [{ words: '“Contact”', place: expect.objectContaining({ prop: 'address', value: PLACE.address }) }]
    });
    // An edit of its place makes it the author's.
    u = apply(u, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: contactPage(u).id },
      nodeId: map(u).id,
      prop: 'latitude',
      value: '-33.9'
    } as EditOperation);
    expect(clearedDetailNotes(u)).toEqual({});
  });

  it('leaves maps where they are when the site’s position goes past the edge of a web map, as when it is cleared', () => {
    const { s: placedMap, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    let s = apply(placedMap, identity({ address: '1 Pole Road', geo: { latitude: 86, longitude: 18 } }));
    expect(place(map(s))).toEqual(['4 Bree Street, Cape Town', '-33.9205', '18.4185']);
    // From then on the map's place is its own: correcting the site's position leaves it.
    s = apply(s, identity({ geo: { latitude: -33.92, longitude: 18.42 } }));
    expect(place(map(s))).toEqual(['4 Bree Street, Cape Town', '-33.9205', '18.4185']);
    const fresh = insertMap(apply(business(), identity({ ...PLACE, geo: { latitude: 86, longitude: 18 } })), 'block.map');
    expect(place(fresh.map(fresh.s))).toEqual(['4 Bree Street, Cape Town', '', '']);
  });

  it('keeps both a map’s own place and a text of its own that the site’s new address comes to match', () => {
    const { s: shop, map } = insertMap(apply(business(), identity(PLACE)), 'block.map');
    const page = contactPage(shop).id;
    const set = (prop: string, value: string) =>
      ({ type: 'instance.setProp', owner: { kind: 'page', id: page }, nodeId: map(shop).id, prop, value }) as EditOperation;
    const B = '1 Dock Road, Cape Town';
    let s = apply(shop, set('address', B), set('latitude', '-33.9'), set('longitude', '18.43'), set('caption', B));
    s = apply(s, identity({ address: B, geo: { latitude: -33.9, longitude: 18.43 } }));
    expect([...(map(s).keepsText ?? [])].sort()).toEqual([
      'detail:address:address',
      'detail:address:caption',
      'detail:address:latitude',
      'detail:address:longitude'
    ]);
    s = apply(s, identity({ address: '9 Long Street, Cape Town', geo: { latitude: -33.92, longitude: 18.42 } }));
    expect([...place(map(s)), map(s).props.caption]).toEqual([B, '-33.9', '18.43', B]);
  });

  it('names the map with the address’s places, and counts a position change in what a preview reaches', () => {
    const { s, map } = insertMap(apply(business(), identity(PLACE)), 'media.map');
    expect(
      detailPlaces(s, { owner: { kind: 'page', id: contactPage(s).id }, node: map(s) }).map((p) => [p.prop, p.detail, p.shows])
    ).toEqual([['address', 'address', 'site']]);
    const moved = visibleReach([identity({ geo: { latitude: -33.92, longitude: 18.42 } })], s);
    expect([...moved.pages]).toEqual([contactPage(s).id]);
    expect(visibleReach([identity({ geo: { latitude: -33.92, longitude: 18.42 } })], apply(business(), identity(PLACE))).pages.size).toBe(
      0
    );
  });
});

describe('what the editor says about where a detail shows', () => {
  it('names the places beside each Site details field, and the samples still to replace', () => {
    const s0 = business();
    expect(publisherDetailNotes(s0).email).toBe('Replaces the sample email address in the footer and “Contact”.');
    expect(publisherDetailNotes(s0).openingHours).toBe('Replaces the sample opening hours in “Contact”.');
    let s = apply(s0, identity(FLORIST));
    expect(publisherDetailNotes(s).email).toBe('Shown in the footer and “Contact”. Changing it here changes it there too.');
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    // A section placed with the sample shows the site's detail instead; one that still shows it (written in by hand)
    // is named apart.
    s = apply(s, {
      type: 'node.insert',
      owner: { kind: 'page', id: about.id },
      componentId: 'cta.banner',
      newNodeId: 'n_write'
    } as EditOperation);
    expect(publisherDetailNotes(s).email).toBe('Shown in the footer, “About” and “Contact”. Changing it here changes it there too.');
    const banner = s.pages[about.id].nodes.n_write as InstanceNode;
    expect(banner.props.primaryLink).toEqual({ type: 'email', target: 'orders@fernfield.co.za' });
    s.pages[about.id].nodes[banner.id] = {
      ...banner,
      props: { ...banner.props, primaryLink: { type: 'email', target: SAMPLE_CONTACT.email } }
    };
    expect(publisherDetailNotes(s).email).toBe(
      'Shown in the footer and “Contact”. Changing it here changes it there too. The sample is still in “About”.'
    );
    // Sending the site's email again replaces the sample left behind.
    s = apply(s, identity({ email: 'orders@fernfield.co.za' }));
    expect((s.pages[about.id].nodes.n_write as InstanceNode).props.primaryLink).toEqual({
      type: 'email',
      target: 'orders@fernfield.co.za'
    });
    // A detail no page takes from here says who reads it.
    const bare = business();
    const none = apply(
      bare,
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: footer(bare).id,
        prop: 'contact',
        value: []
      } as EditOperation,
      { type: 'node.remove', owner: { kind: 'page', id: contactPage(bare).id }, nodeId: contactSection(bare).id } as EditOperation
    );
    expect(publisherDetailNotes(none).address).toBe(
      'Tells search engines and AI answer engines the publisher’s address. No page takes its address from here.'
    );
    const whole = apply(none, identity({ kind: 'LocalBusiness', address: '4 Bree Street, Cape Town' }));
    expect(publisherDetailNotes(whole).address).toBe(publisherDetailNotes(none).address);
    // Given its parts, the address search engines read is theirs, not this line.
    const parts = apply(none, identity({ kind: 'LocalBusiness', address: '4 Bree Street, Cape Town', streetAddress: '4 Bree Street' }));
    expect(publisherDetailNotes(parts).address).toBe(
      'Search engines and AI answer engines are told the address parts below instead. No page takes its address from here.'
    );
  });

  it('says beside a field whether it shows the site’s detail, a sample, or its own', () => {
    let s = apply(business(), identity({ email: 'orders@fernfield.co.za' }));
    const owner = { kind: 'shell' as const, id: 'footer' };
    const [text, link] = detailPlaces(s, { owner, node: footer(s) });
    expect(placeNote(text)).toBe("Shows the site's email address from Site details, and changes with it.");
    expect(placeNote(link)).toBe("Opens the site's email address from Site details, and changes with it.");
    const phone = detailPlaces(s, { owner, node: footer(s) }).find((p) => p.detail === 'telephone')!;
    expect(placeNote(phone)).toBe("Shows a sample telephone number. The site's telephone number in Site details replaces it.");
    const page = { kind: 'page' as const, id: contactPage(s).id };
    s = apply(
      s,
      {
        type: 'instance.setProp',
        owner: page,
        nodeId: contactSection(s).id,
        prop: 'actionLink',
        value: { type: 'email', target: 'press@fernfield.co.za' }
      },
      identity({ email: 'press@fernfield.co.za' })
    );
    const kept = detailPlaces(s, { owner: page, node: contactSection(s) }).find((p) => p.prop === 'actionLink')!;
    expect(placeNote(kept)).toBe(
      "Opens an email address of its own, the same as the site's for now. Changing the site's in Site details leaves it."
    );
    expect(publisherDetailNotes(s).email).toBe('Shown in the footer and “Contact”. Changing it here changes it there too.');
    expect(ownNote(s, 'email')).toBe(
      `“${contactSection(s).props.actionLabel ?? s.components[contactSection(s).definitionId].properties.actionLabel.default}” on “Contact” writes to press@fernfield.co.za. Changing Email here won’t change that link.`
    );
    // Words of the author's own that match for now are named in the same terms.
    s = apply(
      s,
      { type: 'instance.setProp', owner: page, nodeId: contactSection(s).id, prop: 'actionLabel', value: 'news@fernfield.co.za' },
      identity({ email: 'news@fernfield.co.za' })
    );
    expect(publisherDetailNotes(s).email).toContain(
      '“Contact” has its own email address, the same for now. Changing it here won’t change that one.'
    );
  });
});

/** The note under Telephone or Email on links of their own, as it reads. */
const ownNote = (s: ProjectState, detail: 'telephone' | 'email') => {
  const note = ownLinksNote(ownContactLinks(s), detail);
  return (
    note &&
    [...note.links.map((l) => `${l.name} ${note.verb} ${l.opens}.`), ...(note.more ? [`${note.more}.`] : []), note.closing].join(' ')
  );
};

describe('what Telephone and Email say of links with their own number or address (#6856)', () => {
  const blank = () => createStarterState('blank', 'Corner Shop', false);
  const home = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
  const hero = (s: ProjectState, primaryLabel: string, primaryLink: LinkValue, id = 'n_hero', owner: OwnerRef = home(s)) =>
    apply(s, {
      type: 'node.insert',
      owner,
      componentId: 'hero.centered',
      newNodeId: id,
      props: { primaryLabel, primaryLink }
    } as EditOperation);
  const tel = (target: string): LinkValue => ({ type: 'tel', target });
  const dialled = (s: ProjectState, id = 'n_hero') => (s.pages[s.site.homePageId].nodes[id] as InstanceNode).props.primaryLink;

  it('names the call button and its number while it matches the site’s and once the two differ', () => {
    let s = apply(hero(blank(), 'Call to book', tel('+27 21 555 0146')), identity({ kind: 'LocalBusiness', telephone: '+27 21 555 0100' }));
    s = apply(s, identity({ telephone: '+27 21 555 0146' }));
    const note = `“Call to book” on “Home” dials ${(dialled(s) as LinkValue).target}. Changing Telephone here won’t change that link.`;
    expect((dialled(s) as LinkValue).target.replace(/\s/g, '')).toBe(s.site.identity!.telephone!.replace(/\s/g, ''));
    expect(ownNote(s, 'telephone')).toBe(note);
    s = apply(s, identity({ telephone: '+27 21 555 0157' }));
    expect(ownNote(s, 'telephone')).toBe(note);
    expect(ownContactLinks(s)[0].place).toEqual({ kind: 'prop', owner: home(s), nodeId: 'n_hero', prop: 'primaryLink' });
    expect((dialled(s) as LinkValue).target.replace(/\s/g, '')).toBe('+27215550146');
    expect(publisherDetailNotes(s).telephone).toBe(
      'Tells search engines and AI answer engines the publisher’s telephone number. No page takes its telephone number from here.'
    );
    expect(ownNote(s, 'email')).toBeUndefined();
  });

  it('says an email button the same way, without the subject it adds', () => {
    const s = apply(hero(blank(), 'Email us', { type: 'email', target: 'book@shop.test?subject=Hi' }), identity({ email: 'hi@shop.test' }));
    expect((dialled(s) as LinkValue).target).toBe('book@shop.test?subject=Hi');
    expect(ownNote(s, 'email')).toBe('“Email us” on “Home” writes to book@shop.test. Changing Email here won’t change that link.');
  });

  it('leaves out a link that follows the site’s number, and one that shows the sample it will replace', () => {
    // The first number the site is given is the button's too, which it follows from then on.
    let s = apply(hero(blank(), 'Call to book', tel('+27 21 555 0146')), identity({ telephone: '+27 21 555 0146' }));
    expect(ownNote(s, 'telephone')).toBeUndefined();
    s = apply(s, identity({ telephone: '+27 21 555 0157' }));
    expect((dialled(s) as LinkValue).target.replace(/\s/g, '')).toBe('+27215550157');
    expect(ownNote(s, 'telephone')).toBeUndefined();
    expect(ownNote(hero(blank(), 'Call', tel(SAMPLE_CONTACT.phone)), 'telephone')).toBeUndefined();
    (s.pages[s.site.homePageId].nodes.n_hero as InstanceNode).props.primaryLink = tel(SAMPLE_CONTACT.phone);
    expect(ownNote(s, 'telephone')).toBeUndefined();
  });

  it('leaves out a button whose words were emptied, which the page no longer shows', () => {
    expect(ownNote(hero(blank(), '', tel('+27215550146')), 'telephone')).toBeUndefined();
    const s = hero(blank(), '  ', tel('+27215550146'));
    expect(ownNote(s, 'telephone')).toBeUndefined();
    // So too in a design that leaves the button out by its words, which it then reads twice.
    const def = s.components[(s.pages[s.site.homePageId].nodes.n_hero as InstanceNode).definitionId];
    def.kind = 'managed';
    def.tree = {
      rootIds: ['n_call'],
      nodes: {
        n_call: {
          id: 'n_call',
          kind: 'link',
          label: { $prop: 'primaryLabel' },
          link: { $prop: 'primaryLink' },
          appearance: 'primary',
          when: { $prop: 'primaryLabel' }
        } as GraphNode
      }
    };
    expect(ownNote(s, 'telephone')).toBeUndefined();
    (s.pages[s.site.homePageId].nodes.n_hero as InstanceNode).props.primaryLabel = 'Call to book';
    expect(ownNote(s, 'telephone')).toBe('“Call to book” on “Home” dials +27215550146. Changing Telephone here won’t change that link.');
    // Two labels for one destination: which of them shows is the design's choice, so neither names it.
    def.tree.nodes.n_other = { ...def.tree.nodes.n_call, id: 'n_other', label: { $prop: 'secondaryLabel' } } as GraphNode;
    (s.pages[s.site.homePageId].nodes.n_hero as InstanceNode).props.secondaryLabel = 'Ring us';
    expect(ownNote(s, 'telephone')).toBe('A call link on “Home” dials +27215550146. Changing Telephone here won’t change that link.');
  });

  it('names a link in a section’s rich text, before the site has a number', () => {
    const s = hero(blank(), '', { type: 'none', target: '' });
    const node = s.pages[s.site.homePageId].nodes.n_hero as InstanceNode;
    s.components[node.definitionId].properties.body = { type: 'richtext', label: 'Body', default: [], codeForm: 'blocks' };
    node.props.body = [{ type: 'p', spans: [{ text: 'Ring Ann', link: tel('+27215550199') }] }];
    expect(ownContactLinks(s).map((l) => [l.name, l.opens, l.place.prop])).toEqual([['“Ring Ann” on “Home”', '+27215550199', 'body']]);
    // A code component given its text as strings shows the words alone.
    s.components[node.definitionId].properties.body = { type: 'richtext', label: 'Body', default: [] };
    expect(ownContactLinks(s)).toEqual([]);
  });

  it('names links in plain buttons and in words, which never follow even while they match', () => {
    const s = apply(blank(), identity({ telephone: '+27 21 555 0146' }));
    const page = s.pages[s.site.homePageId];
    page.nodes.n_button = {
      id: 'n_button',
      kind: 'link',
      label: '+27 21 555 0146',
      link: tel('+27215550146'),
      appearance: 'primary'
    } as GraphNode;
    page.nodes.n_words = {
      id: 'n_words',
      kind: 'text',
      tag: 'div',
      rich: true,
      text: [
        {
          type: 'p',
          spans: [
            { text: 'Or ' },
            { text: 'call ', link: tel('+27215550199') },
            { text: 'Ann', strong: true, link: tel('+27215550199') },
            { text: 'Ben', link: tel('+27215550146') },
            { text: ' or ' },
            { text: 'Ben again', link: tel('+27215550146') }
          ]
        }
      ]
    } as GraphNode;
    page.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Ring the shop', link: tel('+27215550146') } as GraphNode;
    page.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: ['n_button'] } as unknown as GraphNode;
    page.rootIds.push('n_box', 'n_words', 'n_title');
    const names = () => ownContactLinks(s).map((l) => `${l.name} ${l.opens} ${l.place.prop}`);
    const words = [
      '“call Ann” on “Home” +27215550199 text',
      '“Ben” on “Home” +27215550146 text',
      '“Ben again” on “Home” +27215550146 text',
      '“Ring the shop” on “Home” +27215550146 link'
    ];
    const button = 'A call link on “Home” +27215550146 link';
    expect(names()).toEqual([button, ...words]);
    // Hidden at every size, itself or by what holds it, a button dials nothing; hidden at one, it still does.
    page.nodes.n_button.styles = { base: { hidden: true } } as GraphNode['styles'];
    expect(names()).toEqual(words);
    page.nodes.n_button.styles = { phone: { hidden: true } } as GraphNode['styles'];
    expect(names()).toEqual([button, ...words]);
    page.nodes.n_button.styles = {};
    page.nodes.n_box.styles = { base: { hidden: true } } as GraphNode['styles'];
    expect(names()).toEqual(words);
  });

  it('names three and offers the rest', () => {
    let s = blank();
    for (let i = 1; i <= 4; i++) s = hero(s, `Call ${i}`, tel(`+2721555010${i}`), `n_${i}`);
    const start = '“Call 1” on “Home” dials +27215550101. “Call 2” on “Home” dials +27215550102. “Call 3” on “Home” dials +27215550103.';
    const end = 'Changing Telephone here won’t change those links.';
    expect(ownNote(s, 'telephone')).toBe(`${start} Show 1 more call link. ${end}`);
    s = hero(s, 'Call 5', tel('+27215550105'), 'n_5');
    expect(ownNote(s, 'telephone')).toBe(`${start} Show 2 more call links. ${end}`);
    const all = ownLinksNote(ownContactLinks(s), 'telephone', Infinity)!;
    expect(all.links).toHaveLength(5);
    expect(all.more).toBeUndefined();
  });

  it('finds a list’s links in the shared footer, at the item’s own field', () => {
    let s = apply(business(), identity(FLORIST));
    const node = footer(s);
    const items = rows(node, 'contact');
    const at = items.findIndex((i) => (i.link as LinkValue).type === 'tel');
    s = apply(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: node.id,
      prop: 'contact',
      value: items.map((i, n) => (n === at ? { ...i, label: 'Orders line', link: tel('+27215550177') } : i))
    } as EditOperation);
    expect(ownNote(s, 'telephone')).toBe('“Orders line” in the footer dials +27215550177. Changing Telephone here won’t change that link.');
    expect(ownContactLinks(s)[0].place).toEqual({
      kind: 'prop',
      owner: { kind: 'shell', id: 'footer' },
      nodeId: node.id,
      prop: 'contact',
      itemId: items[at].id,
      field: 'link'
    });
  });
});

describe('the opening hours hint', () => {
  const hoursPlace = (s: ReturnType<typeof business>) => {
    const owner = { kind: 'page' as const, id: contactPage(s).id };
    return detailPlaces(s, { owner, node: contactSection(s) }).find((p) => p.detail === 'openingHours');
  };

  it('reads as English for a sample, and sends an author without a local-business publisher to Published by', () => {
    const s = business();
    const place = hoursPlace(s)!;
    expect(place).toBeDefined();
    expect(place.shows).toBe('sample');
    expect(placeNote(place, { localBusiness: true })).toBe(
      "Shows sample opening hours. The site's opening hours in Site details replace them."
    );
    expect(placeNote(place, { localBusiness: false })).toBe(
      "Shows sample opening hours. Set Published by to Local business in Site details to add the site's opening hours."
    );
    expect(publishesLocalBusiness(s.site)).toBe(false);
  });

  it('reads as English when following the site’s hours or keeping its own', () => {
    const base = hoursPlace(business())!;
    expect(base).toBeDefined();
    expect(placeNote({ ...base, shows: 'site' })).toBe("Shows the site's opening hours from Site details, and changes with them.");
    expect(placeNote({ ...base, shows: 'site', kept: true })).toBe(
      "Shows opening hours of its own, the same as the site's for now. Changing the site's in Site details leaves them."
    );
  });

  it('knows a local-business publisher', () => {
    const s = apply(business(), identity({ kind: 'LocalBusiness' }));
    expect(publishesLocalBusiness(s.site)).toBe(true);
  });
});

describe('opening hours as visitors read them', () => {
  it('writes Schema.org periods out in English', () => {
    expect(openingHoursText(['Mo-Fr 09:00-17:00'])).toBe(SAMPLE_CONTACT.hours);
    expect(openingHoursText(['Mo,We,Fr 09:30-12:00', 'Sa'])).toBe('Monday, Wednesday and Friday, 9:30am – 12pm; Saturday, all day');
    expect(openingHoursText(['Su 00:00-24:00'], 'en-GB')).toBe('Sunday, 12am – midnight');
    expect(openingHoursText(['Mo-We,Fr 13:15-18:45'])).toBe('Monday to Wednesday and Friday, 1:15pm – 6:45pm');
    // A period Site details would refuse is left out.
    expect(openingHoursText(['Mo-Fr 9-5', 'Sa 10:00-14:00'])).toBe('Saturday, 10am – 2pm');
  });

  it('names the days and hours in the site’s language, and the end of the day as 24:00', () => {
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'fr')).toBe('Lundi – vendredi, 9:00 – 17:00');
    expect(openingHoursText(['Mo-Fr 09:00-17:30'], 'de')).toBe('Montag – Freitag, 9:00 – 17:30');
    expect(openingHoursText(['Su 00:00-24:00', 'Sa'], 'fr')).toBe('Dimanche, 0:00 – 24:00; Samedi, 0:00 – 24:00');
  });

  it('writes a language the platform does not know in English, or in its language alone', () => {
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'fr-12')).toBe('Lundi – vendredi, 9:00 – 17:00');
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'zh-cmn-Hans')).toMatch(/^星期一 – 星期五/);
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'xx-invalid-tag-!')).toBe(SAMPLE_CONTACT.hours);
    // An old name for a language is that language.
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'iw')).toBe(openingHoursText(['Mo-Fr 09:00-17:00'], 'he'));
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'he')).not.toBe(SAMPLE_CONTACT.hours);
    // A language the platform has no names for at all is written in English, not the computer's own language.
    expect(openingHoursText(['Mo-Fr 09:00-17:00'], 'qaa')).toBe(SAMPLE_CONTACT.hours);
  });
});

describe('the site’s email address and number', () => {
  it('takes none with a ?, which would end the address in its email links', () => {
    expect(checkEmail('sales?west@example.org').ok).toBe(false);
    expect(checkEmail('sales@west?.example.org').ok).toBe(false);
    // A # is sent encoded, so it is the mailbox's own.
    expect(checkEmail('sales#west@example.org')).toEqual({ ok: true, value: 'sales#west@example.org' });
    expect(checkEmail('sales+west@example.org')).toEqual({ ok: true, value: 'sales+west@example.org' });
  });

  it('takes a telephone number only when its links can dial it', () => {
    expect(checkTelephone('+358 (0)').ok).toBe(false);
    expect(checkTelephone('+358 (0) 9 123')).toEqual({ ok: true, value: '+358 (0) 9 123' });
    expect(checkTelephone('112')).toEqual({ ok: true, value: '112' });
  });

  it('refuses two numbers in one telephone field but keeps a slash inside one number', () => {
    const two = checkTelephone('021 555 0142 / 082 555 0199');
    expect(two.ok).toBe(false);
    expect(checkTelephone('+49 30/1234567')).toEqual({ ok: true, value: '+49 30/1234567' });
    expect(checkTelephone('021 555 0142/082 555 0199').ok).toBe(false);
    expect(checkTelephone('021 555 0142 /082 555 0199').ok).toBe(false);
    expect(checkTelephone('+49 (0) 6221 / 1234567').ok).toBe(true);
    expect(checkTelephone('+49 30 / 1234567')).toEqual({ ok: true, value: '+49 30 / 1234567' });
  });
});

describe('what the AI’s checks count as changed', () => {
  it('names the pages and shared parts a detail change rewrites, and nothing for one nothing shows', () => {
    const s = business();
    const contact = contactPage(s).id;
    const email = visibleReach([identity({ email: 'orders@fernfield.co.za' })], s);
    expect([email.shared, [...email.pages]]).toEqual([true, [contact]]);
    // The site keeps no other record of its X handle on the pages, and an English site stays English.
    const handle = visibleReach([identity({ twitterSite: '@fernfield' })], s);
    expect([handle.shared, handle.pages.size]).toEqual([false, 0]);
    expect(visibleReach([{ type: 'site.update', language: 'en-AU' } as EditOperation], s).shared).toBe(false);
    // Hours show on Contact only, and in another language they are a change there.
    const open = apply(s, identity(FLORIST));
    const snapshot = structuredClone(open);
    const hours = visibleReach([identity({ openingHours: ['Sa 09:00-12:00'] })], open);
    expect([hours.shared, [...hours.pages]]).toEqual([false, [contact]]);
    expect([...visibleReach([{ type: 'site.update', language: 'fr' } as EditOperation], open).pages]).toEqual([contact]);
    // A patch the engine refuses changes nothing.
    const refused = visibleReach([{ type: 'site.update', language: 'fr', identity: { email: 'not an address' } } as EditOperation], open);
    expect([refused.shared, refused.pages.size]).toEqual([false, 0]);
    // Working it out changes nothing.
    expect(open).toEqual(snapshot);
    // A design shows wherever it is placed.
    const designed = apply(s, {
      type: 'component.createFromNode',
      owner: { kind: 'page', id: contact },
      nodeId: contactSection(s).id,
      name: 'Our contact card'
    } as EditOperation);
    const card = visibleReach([identity({ openingHours: ['Sa 09:00-12:00'], kind: 'LocalBusiness' })], designed);
    expect(card.shared).toBe(true);
    expect(card.components.size).toBe(1);
  });
});

describe('the link offered for words that are the site’s own email or phone (#6868)', () => {
  const site = apply(business(), identity(FLORIST)).site;

  it('opens the detail the words are, shown as Site details has it', () => {
    expect(siteContactLink(site, 'email', ' Orders@FernField.co.za ')).toEqual({ shown: FLORIST.email, target: FLORIST.email });
    expect(siteContactLink(site, 'tel', '+27 (21) 555-0199')).toEqual({ shown: FLORIST.telephone, target: '+27215550199' });
  });

  it('offers nothing for a label, another address, the other kind, or a detail the site has not got', () => {
    expect(siteContactLink(site, 'email', 'Email us')).toBeNull();
    expect(siteContactLink(site, 'email', 'press@fernfield.co.za')).toBeNull();
    expect(siteContactLink(site, 'email', FLORIST.telephone)).toBeNull();
    expect(siteContactLink(site, 'tel', FLORIST.email)).toBeNull();
    expect(siteContactLink(business().site, 'email', SAMPLE_CONTACT.email)).toBeNull();
  });
});
