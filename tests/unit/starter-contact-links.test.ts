/**
 * The email and phone links a site kit writes itself (#6416): recorded as the site is made, and reviewed before export
 * until each one leads somewhere, beside the catalogue's own sample details.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstanceNode, LinkValue, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { defaultTheme, listThemes, registerPacks } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { planReplace, sampleContactMatches, sampleScan } from '@shared/find-content';
import { starterContacts } from '@shared/sample-contact';
import { sampleDiagnostics, sampleKeyOf } from '../../src/renderer/src/lib/sample-review';

const KIT_EMAIL = 'hello@harbourplumbing.example';
const KIT_PHONE = '+1 555 0142';
const KIT_DIAL = '+15550142';

const themes = listThemes();
afterEach(() => {
  registerPacks(themes);
  vi.useRealTimers();
});

/**
 * The default theme with a copy of its Business kit, `harbour`, whose shared footer links to a plumber's own sample
 * address and number, as a theme's kit writes them (Purlin's Harbour Plumbing), beside the catalogue's sample address.
 */
function registerHarbour(extra: Array<Record<string, unknown>> = []): void {
  const theme = defaultTheme();
  const business = theme.siteKits!.find((k) => k.id === 'business')!;
  const footer = structuredClone(business.footer!);
  const node = Object.values(footer.nodes)[0] as { props: Record<string, unknown> };
  node.props.contact = [
    { id: 'c1', label: KIT_EMAIL, link: { type: 'email', target: KIT_EMAIL } },
    { id: 'c2', label: KIT_PHONE, link: { type: 'tel', target: KIT_DIAL } },
    { id: 'c3', label: 'hello@example.com', link: { type: 'email', target: 'hello@example.com' } },
    ...extra
  ];
  const harbour = { ...structuredClone(business), id: 'harbour', name: 'Harbour', footer };
  registerPacks([...themes.filter((t) => t.id !== theme.id), { ...theme, siteKits: [...theme.siteKits!, harbour] }]);
}

const harbour = (): ProjectState => {
  registerHarbour();
  return createStarterState('harbour', 'Harbour Plumbing', false);
};

const footer = (s: ProjectState) => Object.values(s.site.shell.footer.nodes)[0] as InstanceNode;

/** The shared footer with each contact link sending to `link` in place of the kit's own. */
function relinkFooter(s: ProjectState, from: (l: LinkValue) => boolean, to: LinkValue): ProjectState {
  const node = footer(s);
  const contact = (node.props.contact as Array<{ id: string; link?: LinkValue }>).map((c) =>
    c.link && from(c.link) ? { ...c, link: to } : c
  );
  return applyOperations(s, [
    { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: node.id, prop: 'contact', value: contact }
  ]).state;
}

describe('the kit’s own contact links (#6416)', () => {
  it('are recorded as the site is made, apart from the catalogue’s own samples', () => {
    const s = harbour();
    expect(s.manifest.starterKit?.contacts).toEqual([
      { kind: 'email', value: KIT_EMAIL },
      { kind: 'phone', value: KIT_DIAL }
    ]);
    // The Business kit itself links only to the catalogue's samples, which are reviewed by themselves.
    expect(createStarterState('business', 'Test Studio', false).manifest.starterKit?.contacts).toBeUndefined();
  });

  it('are named by their destination wherever a published page or shared part still links to them', () => {
    const s = harbour();
    const groups = sampleContactMatches(s);
    const email = groups.find((g) => g.key === `email:${KIT_EMAIL}`);
    const phone = groups.find((g) => g.key === `phone:${KIT_DIAL}`);
    expect(email).toMatchObject({ kind: 'email', value: KIT_EMAIL, starter: true });
    expect(phone).toMatchObject({ kind: 'phone', starter: true });
    // Only links: the words beside them may as well be the business's own.
    expect(email!.matches.length).toBeGreaterThan(0);
    expect(email!.matches.every((m) => m.kind === 'link')).toBe(true);
    expect(phone!.matches.every((m) => m.kind === 'link')).toBe(true);
    expect(email!.matches.some((m) => m.field.owner.kind === 'shell' && m.field.owner.id === 'footer')).toBe(true);
    // Neither has a field in Site settings to change instead.
    expect(email).not.toHaveProperty('identity');
    expect(email).not.toHaveProperty('unset');
    // Project health and the export name each by its own key, so two email addresses never stand for each other.
    const warned = sampleDiagnostics(groups, []);
    expect(warned.map(sampleKeyOf)).toEqual(expect.arrayContaining([`email:${KIT_EMAIL}`, `phone:${KIT_DIAL}`]));
    expect(warned.find((d) => sampleKeyOf(d) === `email:${KIT_EMAIL}`)!.message).toContain(KIT_EMAIL);
    // Kept on purpose, by its value, it is named no more.
    expect(sampleDiagnostics(groups, [KIT_EMAIL]).map(sampleKeyOf)).not.toContain(`email:${KIT_EMAIL}`);
  });

  it('clear from a place once its link sends somewhere else, and only from there', () => {
    let s = harbour();
    const scan = sampleScan();
    const before = sampleContactMatches(s, scan).find((g) => g.key === `email:${KIT_EMAIL}`)!.matches.length;
    s = relinkFooter(s, (l) => l.type === 'email', { type: 'email', target: 'jobs@harbour.co.nz' });
    const after = sampleContactMatches(s, scan).find((g) => g.key === `email:${KIT_EMAIL}`);
    const footerLinks = (g: typeof after) => (g?.matches ?? []).filter((m) => m.field.owner.kind === 'shell').length;
    expect(footerLinks(after)).toBe(0);
    expect(after?.matches.length ?? 0).toBeLessThan(before);
    // The carried scan says what a fresh one does.
    expect(sampleContactMatches(s).find((g) => g.key === `email:${KIT_EMAIL}`)?.matches.length ?? 0).toBe(after?.matches.length ?? 0);
  });

  it('never name a number that only looks like the kit’s', () => {
    let s = harbour();
    s = relinkFooter(s, (l) => l.type === 'tel', { type: 'tel', target: '+64 4 555 01421' });
    const phone = sampleContactMatches(s).find((g) => g.key === `phone:${KIT_DIAL}`);
    expect((phone?.matches ?? []).some((m) => m.field.owner.kind === 'shell')).toBe(false);
    // Nor is the business's own number one of the catalogue's samples.
    expect(
      sampleContactMatches(s)
        .find((g) => g.key === 'phone')
        ?.matches.some((m) => m.field.owner.kind === 'shell')
    ).not.toBe(true);
  });

  it('are found in a link that copies the address in, and not in one that only mentions it', () => {
    const s = harbour();
    const node = footer(s);
    const contact = node.props.contact as Array<{ id: string; link?: LinkValue }>;
    const at = contact.findIndex((c) => c.link?.type === 'email');
    const with_ = (target: string) =>
      applyOperations(s, [
        {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: 'footer' },
          nodeId: node.id,
          prop: 'contact',
          value: contact.map((c, i) => (i === at ? { ...c, link: { type: 'email', target } } : c))
        }
      ]).state;
    const inFooter = (st: ProjectState) =>
      (sampleContactMatches(st).find((g) => g.key === `email:${KIT_EMAIL}`)?.matches ?? []).filter((m) => m.field.owner.kind === 'shell')
        .length;
    expect(inFooter(with_(`jobs@harbour.co.nz?cc=${encodeURIComponent(KIT_EMAIL.toUpperCase())}`))).toBe(1);
    expect(inFooter(with_(`jobs@harbour.co.nz?subject=${encodeURIComponent(`Was ${KIT_EMAIL}`)}`))).toBe(0);
  });
});

describe('the kit’s contact links as recorded', () => {
  it('looks through the theme only when the starter has a contact to check, once for all its links', () => {
    registerHarbour();
    const pack = defaultTheme();
    let reads = 0;
    const watched = {
      ...pack,
      toJSON() {
        reads++;
        return pack;
      }
    };
    registerPacks(listThemes().map((t) => (t === pack ? watched : t)));
    expect(createStarterState('business', 'Test Studio', false).manifest.starterKit?.contacts).toBeUndefined();
    expect(reads).toBe(0);
    expect(createStarterState('harbour', 'Test Studio', false).manifest.starterKit?.contacts).toHaveLength(2);
    expect(reads).toBe(1);
  });

  it('take in an address only copied in, and leave out one made from the site’s name', () => {
    registerHarbour([
      {
        id: 'c4',
        label: 'Bookings',
        link: { type: 'email', target: 'bookings@harbourplumbing.example?cc=jobs%40harbourplumbing.example' }
      },
      { id: 'c5', label: 'Office', link: { type: 'email', target: 'office@{siteName}.example' } }
    ]);
    const s = createStarterState('harbour', 'Kowhai', false);
    const emails = s.manifest.starterKit!.contacts!.filter((c) => c.kind === 'email').map((c) => c.value);
    expect(emails).toEqual([KIT_EMAIL, 'bookings@harbourplumbing.example', 'jobs@harbourplumbing.example']);
    // The site's name made it, so it may be the business's own mailbox: never named as the kit's.
    const footerLinks = (footer(s).props.contact as Array<{ link?: LinkValue }>).map((c) => c.link?.target);
    expect(footerLinks.some((t) => /^office@kowhai\.example$/i.test(t ?? ''))).toBe(true);
    expect(emails.some((e) => e.startsWith('office@'))).toBe(false);
  });
});

describe('starterContacts', () => {
  it('reads every email and phone link of the pages and the shared parts once, leaving out the catalogue’s samples', () => {
    const s = createStarterState('business', 'Test Studio', false);
    expect(starterContacts(s)).toEqual([]);
    const node = footer(s);
    const contact = node.props.contact as Array<Record<string, unknown>>;
    const next = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'footer' },
        nodeId: node.id,
        prop: 'contact',
        value: [
          ...contact,
          { id: 'x1', label: 'Bookings', link: { type: 'email', target: 'Book@Kit.example?subject=Hi' } },
          { id: 'x2', label: 'Bookings', link: { type: 'email', target: 'book@kit.example' } },
          { id: 'x3', label: 'Call', link: { type: 'tel', target: '+1 (555) 0199' } },
          { id: 'x4', label: 'Call', link: { type: 'tel', target: '+15550199' } }
        ]
      }
    ]).state;
    expect(starterContacts(next)).toEqual([
      { kind: 'email', value: 'book@kit.example' },
      { kind: 'phone', value: '+1 (555) 0199' }
    ]);
  });
});

describe('the kit’s contact links in published entries (#6813)', () => {
  /** Harbour with a Services collection whose cards each have a Call row dialling `dial`, one entry left a draft. */
  function withServices(dial = KIT_DIAL, extra: Record<string, unknown> = {}): ProjectState {
    const card = (id: string) => [
      { id: `${id}_call`, label: 'Call', value: '(555) 0142', link: { type: 'tel', target: dial } },
      { id: `${id}_web`, label: 'Visit', value: 'Our yard', link: { type: 'url', target: 'https://harbour.example' } }
    ];
    return applyOperations(harbour(), [
      {
        type: 'collection.create',
        collectionId: 'services',
        name: 'Services',
        kind: 'structured',
        fields: {
          card: {
            type: 'list',
            label: 'Card',
            itemLabel: 'Row',
            titleField: 'label',
            fields: {
              label: { type: 'string', label: 'Label' },
              value: { type: 'string', label: 'Value' },
              link: { type: 'link', label: 'Link' }
            }
          }
        }
      },
      ...[
        ['en_leaks', 'Leaking taps and pipes', false],
        ['en_boilers', 'Boilers', false],
        ['en_drains', 'Drains', true]
      ].map(([entryId, title, draft]) => ({
        type: 'entry.create' as const,
        collectionId: 'services',
        entryId,
        title,
        draft,
        values: { card: card(entryId as string) },
        ...(entryId === 'en_boilers' ? extra : {})
      }))
    ] as Parameters<typeof applyOperations>[1]).state;
  }
  const inEntries = (s: ProjectState, scan = sampleScan()) =>
    (sampleContactMatches(s, scan).find((g) => g.key === `phone:${KIT_DIAL}`)?.matches ?? []).filter((m) => m.field.entry);

  it('are found in each published entry’s link, by its entry and row, and never in a draft’s or in the words beside it', () => {
    const found = inEntries(withServices());
    expect(found.map((m) => [m.field.section, m.field.where, m.field.label, m.kind, m.blocked])).toEqual([
      ['Services', 'Boilers', 'Card › Call › Link', 'link', undefined],
      ['Services', 'Leaking taps and pipes', 'Card › Call › Link', 'link', undefined]
    ]);
    expect(found.map((m) => m.field.entry!.row)).toEqual([
      { id: 'en_boilers_call', cell: 'link' },
      { id: 'en_leaks_call', cell: 'link' }
    ]);
  });

  it('keep the review open while an entry still dials the number, after every page and shared part has moved on', () => {
    const scan = sampleScan();
    let s = withServices();
    expect(inEntries(s, scan)).toHaveLength(2);
    s = relinkFooter(s, (l) => l.type === 'tel', { type: 'tel', target: '+442079460142' });
    const phone = sampleContactMatches(s, scan).find((g) => g.key === `phone:${KIT_DIAL}`);
    expect(phone?.matches.every((m) => m.field.entry)).toBe(true);
    expect(phone?.matches).toHaveLength(2);
    expect(sampleDiagnostics([phone!], []).map(sampleKeyOf)).toEqual([`phone:${KIT_DIAL}`]);
    // Once no entry dials it either, the review has nothing left to name, carried scan or fresh.
    const moved = withServices('+442079460142');
    const relinked = relinkFooter(moved, (l) => l.type === 'tel', { type: 'tel', target: '+442079460142' });
    expect(sampleContactMatches(relinked, scan).find((g) => g.key === `phone:${KIT_DIAL}`)).toBeUndefined();
    expect(sampleContactMatches(relinked).find((g) => g.key === `phone:${KIT_DIAL}`)).toBeUndefined();
  });

  it('clear from an entry once its row dials another number, by the very edit Replace makes, the carried scan agreeing', () => {
    const scan = sampleScan();
    const s = withServices();
    const [boilers] = inEntries(s, scan);
    const { operations, error } = planReplace(s, [boilers], '+442079460142');
    expect(error).toBeUndefined();
    const after = applyOperations(s, operations).state;
    const left = inEntries(after, scan);
    expect(left.map((m) => m.field.where)).toEqual(['Leaking taps and pipes']);
    expect(inEntries(after).map((m) => m.id)).toEqual(left.map((m) => m.id));
    // Only the destination changed: the row still says what it said.
    const row = (after.collections.services.entries.en_boilers.values!.card as Array<Record<string, unknown>>)[0];
    expect(row).toMatchObject({ label: 'Call', value: '(555) 0142', link: { type: 'tel', target: '+442079460142' } });
  });

  it('are found in an entry scheduled for later only once its time has come, the carried scan agreeing', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = Date.parse('2027-03-10T09:00:00Z');
    vi.setSystemTime(at - 60 * 60_000);
    const s = withServices(KIT_DIAL, { publishAt: new Date(at).toISOString() });
    const scan = sampleScan();
    expect(inEntries(s, scan).map((m) => m.field.where)).toEqual(['Leaking taps and pipes']);
    vi.setSystemTime(at + 60_000);
    expect(inEntries(s, scan).map((m) => m.field.where)).toEqual(['Boilers', 'Leaking taps and pipes']);
  });

  it('look only for the kit’s own links in entries, leaving the catalogue’s samples there to Find', () => {
    const s = applyOperations(withServices(), [
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_leaks',
        excerpt: 'Write to hello@example.com or call +1 555 0134.'
      }
    ] as Parameters<typeof applyOperations>[1]).state;
    const groups = sampleContactMatches(s);
    expect(groups.filter((g) => !g.starter).flatMap((g) => g.matches.filter((m) => m.field.entry))).toEqual([]);
    expect(inEntries(s)).toHaveLength(2);
  });

  it('never take the pages’ findings with them when an entry can’t be read', () => {
    const s = structuredClone(withServices());
    const card = s.collections.services.settings.fields!.card as unknown as { fields: Record<string, unknown> };
    card.fields.broken = null;
    const phone = sampleContactMatches(s).find((g) => g.key === `phone:${KIT_DIAL}`);
    expect(phone?.matches.some((m) => m.field.owner.kind === 'shell')).toBe(true);
  });

  it('are found in a synced collection’s entries but held there, and named no more once kept on purpose', () => {
    const s = structuredClone(withServices());
    s.collections.services.settings.sourceId = 'airtable';
    const found = inEntries(s);
    expect(found).toHaveLength(2);
    expect(found.every((m) => /synced from an external source/.test(m.blocked ?? ''))).toBe(true);
    const groups = sampleContactMatches(s);
    expect(sampleDiagnostics(groups, [KIT_DIAL]).map(sampleKeyOf)).not.toContain(`phone:${KIT_DIAL}`);
  });
});
