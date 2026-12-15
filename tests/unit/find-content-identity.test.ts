import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { sitePublisher } from '@shared/site-identity';
import { generateProject } from '@generator/index';
import { contentTarget, findContent, literalResult, planReplace, type ContentMatch } from '@shared/find-content';

const PHONE = '+47 22 55 01 90';

/** A local business publishing the site, with every detail Published by keeps as text. */
function business(): ProjectState {
  const s = createStarterState('business', 'Quill Harbour', false);
  return applyOperations(s, [
    {
      type: 'site.update',
      identity: {
        kind: 'LocalBusiness',
        name: 'Quill Harbour AS',
        telephone: PHONE,
        email: 'post@quill.example',
        address: 'Akersgata 1, 0158 Oslo, Norway',
        openingHours: ['Mo-Fr 09:00-17:00', 'Sa 10:00-14:00']
      }
    }
  ]).state;
}

/** Every telephone link the pages and the shared header and footer hold, as stored. */
const telLinks = (s: ProjectState) =>
  [...JSON.stringify({ pages: s.pages, shell: s.site.shell }).matchAll(/"type":"tel","target":"([^"]*)"/g)].map((m) => m[1]);
const mailLinks = (s: ProjectState) =>
  [...JSON.stringify({ pages: s.pages, shell: s.site.shell }).matchAll(/"type":"email","target":"([^"]*)"/g)].map((m) => m[1]);
const publishedBy = (ms: ContentMatch[]) => ms.filter((m) => m.field.setting?.kind === 'identity');
const replaced = (s: ProjectState, ms: ContentMatch[], replacement: string) => {
  const plan = planReplace(s, ms, replacement);
  expect(plan.error).toBeUndefined();
  return { plan, after: applyOperations(s, plan.operations).state };
};

describe('Find and replace in Published by (#2172)', () => {
  it('finds each of the publisher’s details, named as Site details names them, and opens Published by', () => {
    const s = business();
    const found = (q: string) => publishedBy(findContent(s, q)).map((m) => [m.field.where, m.field.section, m.field.label, m.match]);
    expect(found(PHONE)).toEqual([['Site details', 'Published by', 'Telephone', PHONE]]);
    expect(found('quill.example')).toEqual([['Site details', 'Published by', 'Email', 'quill.example']]);
    expect(found('Akersgata')).toEqual([['Site details', 'Published by', 'Address', 'Akersgata']]);
    expect(found('Quill Harbour AS')).toEqual([['Site details', 'Published by', 'Name', 'Quill Harbour AS']]);
    expect(found('09:00')).toEqual([['Site details', 'Published by', 'Opening hours', '09:00']]);
    for (const q of [PHONE, 'quill.example', 'Akersgata', 'Quill Harbour AS', '09:00']) {
      const [m] = publishedBy(findContent(s, q));
      expect(m.field.owner).toEqual({ kind: 'site', id: 'site' });
      expect(m.field.destination).toEqual({ kind: 'site', field: 'identity' });
      expect(m.blocked).toBeUndefined();
      expect(contentTarget(s, m.field, null)).toBeNull();
    }
    // Each period is searched on its own: no match runs from the end of one into the next.
    expect(found('17:00 Sa')).toEqual([]);
    expect(found('17:00\nSa')).toEqual([]);
  });

  it('finds and replaces the hours note, and the sections showing the hours follow it (#2123)', () => {
    const s = applyOperations(business(), [{ type: 'site.update', identity: { hoursNote: 'Closed public holidays' } }]).state;
    expect(publishedBy(findContent(s, 'public holidays')).map((m) => [m.field.label, m.match])).toEqual([
      ['Hours note', 'public holidays']
    ]);
    const { plan, after } = replaced(s, publishedBy(findContent(s, 'public holidays')), 'Easter and Christmas');
    expect(plan.operations[0]).toMatchObject({ type: 'site.update', identity: { hoursNote: 'Closed Easter and Christmas' } });
    expect(after.site.identity?.hoursNote).toBe('Closed Easter and Christmas');
    expect(JSON.stringify(after.pages)).toContain('Saturday, 10am – 2pm; Closed Easter and Christmas');
    // Another kind of publisher does not publish it, so Find does not read it.
    const org = { ...s, site: { ...s.site, identity: { ...s.site.identity!, kind: 'Organization' as const } } };
    expect(publishedBy(findContent(org, 'public holidays'))).toEqual([]);
  });

  it('replaces the telephone with everything else that shows it, so the structured data publishes the new number', () => {
    const s = business();
    const { plan, after } = replaced(s, findContent(s, PHONE), '+47 21 00 00 00');
    expect(plan.operations[0]).toMatchObject({ type: 'site.update', identity: { telephone: '+47 21 00 00 00' } });
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => [c.field.label, c.before, c.after])).toContainEqual([
      'Telephone',
      PHONE,
      '+47 21 00 00 00'
    ]);
    expect(after.site.identity?.telephone).toBe('+47 21 00 00 00');
    expect(sitePublisher(after.site, () => true).telephone).toBe('+47 21 00 00 00');
    expect(findContent(after, PHONE)).toEqual([]);
    // The links beside the numbers replaced dial the new one, as the change to Published by carries them, not the old.
    expect(telLinks(s)).toContain('+4722550190');
    expect(telLinks(after).length).toBe(telLinks(s).length);
    expect(new Set(telLinks(after))).toEqual(new Set(['+4721000000']));
  });

  it('carries a new email domain into the email links beside the addresses replaced', () => {
    const s = business();
    expect(mailLinks(s)).toContain('post@quill.example');
    const { after } = replaced(s, findContent(s, 'quill.example'), 'tide.example');
    expect(after.site.identity?.email).toBe('post@tide.example');
    expect(new Set(mailLinks(after))).toEqual(new Set(['post@tide.example']));
  });

  it('keeps the old links beside the numbers replaced when Published by is left out, as a link moves only when chosen', () => {
    const s = business();
    const { after } = replaced(
      s,
      findContent(s, PHONE).filter((m) => !m.field.setting),
      '+47 21 00 00 00'
    );
    expect(after.site.identity?.telephone).toBe(PHONE);
    expect(new Set(telLinks(after))).toEqual(new Set(['+4722550190']));
  });

  it('changes one opening period and keeps the others, and the address, email and name in one edit', () => {
    const s = business();
    const { plan, after } = replaced(s, publishedBy(findContent(s, '17:00')), '18:00');
    expect(plan.operations).toEqual([{ type: 'site.update', identity: { openingHours: ['Mo-Fr 09:00-18:00', 'Sa 10:00-14:00'] } }]);
    expect(after.site.identity?.openingHours).toEqual(['Mo-Fr 09:00-18:00', 'Sa 10:00-14:00']);
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => [c.field.label, c.before, c.after])).toEqual([
      ['Opening hours', 'Mo-Fr 09:00-17:00 / Sa 10:00-14:00', 'Mo-Fr 09:00-18:00 / Sa 10:00-14:00']
    ]);
    const both = replaced(s, publishedBy(findContent(s, 'Quill', { matchCase: true })), 'Tide');
    expect(both.after.site.identity).toMatchObject({ name: 'Tide Harbour AS', email: 'post@quill.example' });
    const words = replaced(s, publishedBy(findContent(s, 'quill', { matchCase: true })), 'tide');
    expect(words.after.site.identity?.email).toBe('post@tide.example');
    const street = replaced(s, publishedBy(findContent(s, 'Akersgata 1')), 'Karl Johans gate 2');
    expect(street.plan.operations).toEqual([{ type: 'site.update', identity: { address: 'Karl Johans gate 2, 0158 Oslo, Norway' } }]);
  });

  it('changes the publisher’s details before renaming the site, and the header goes on following the name', () => {
    const s = business();
    const brand = (st: ProjectState) => (st.site.shell.header.nodes[st.site.shell.header.rootIds[0]] as InstanceNode).props.siteName;
    const chosen = findContent(s, 'quill').filter(
      (m) => (m.field.label === 'Site name' && m.field.owner.kind === 'site') || m.field.setting?.kind === 'identity'
    );
    expect(chosen.map((m) => m.field.label)).toEqual(['Site name', 'Name', 'Email']);
    const { plan, after } = replaced(s, chosen, 'Tide');
    expect(plan.operations.slice(0, 2)).toEqual([
      { type: 'site.update', identity: { name: 'Tide Harbour AS', email: 'post@Tide.example' } },
      { type: 'site.update', name: 'Tide Harbour' }
    ]);
    expect([after.site.name, brand(after), new Set(mailLinks(after))]).toEqual([
      'Tide Harbour',
      'Tide Harbour',
      new Set(['post@Tide.example'])
    ]);
    expect(brand(applyOperations(after, [{ type: 'site.update', name: 'Saltmarsh' }]).state)).toBe('Saltmarsh');
  });

  it('refuses changing the site’s name or description together with a detail that reads the same, before or after', () => {
    const settings = (st: ProjectState, q: string, labels: string[]) =>
      findContent(st, q).filter((m) => m.field.owner.kind === 'site' && labels.includes(m.field.label));
    const refusal = /site’s name or description and its (address|opening hours) together .* Replace them one at a time\./;
    // The new name reads as the old address: the address's change would carry into the renamed header.
    const s1 = applyOperations(createStarterState('business', 'Studio 1', false), [
      { type: 'site.update', identity: { address: 'Studio 11' } }
    ]).state;
    expect(planReplace(s1, settings(s1, '1', ['Site name', 'Address']), '11')).toMatchObject({
      operations: [],
      error: expect.stringMatching(refusal)
    });
    // The old name reads as the old address: the address's change would carry the header off the name.
    const s2 = applyOperations(createStarterState('business', 'Studio 11', false), [
      { type: 'site.update', identity: { address: 'Studio 11' } }
    ]).state;
    expect(planReplace(s2, settings(s2, '1', ['Site name', 'Address']), '2')).toMatchObject({
      operations: [],
      error: expect.stringMatching(refusal)
    });
    // The description, which a footer can follow, as the address.
    const s3 = applyOperations(s2, [{ type: 'site.update', name: 'Harbour', description: 'Studio 11' }]).state;
    expect(planReplace(s3, settings(s3, '1', ['Default search description', 'Address']), '2')).toMatchObject({
      operations: [],
      error: expect.stringMatching(refusal)
    });
    // The name as the opening hours read in the site's language.
    const s4 = applyOperations(createStarterState('business', 'Monday, 9:30am – 5pm', false), [
      { type: 'site.update', identity: { kind: 'LocalBusiness', openingHours: ['Mo 09:30-17:00'] } }
    ]).state;
    expect(planReplace(s4, settings(s4, '30', ['Site name', 'Opening hours']), '45')).toMatchObject({
      operations: [],
      error: expect.stringMatching(refusal)
    });
    // One at a time, each goes through.
    expect(planReplace(s2, settings(s2, '1', ['Address']), '2').error).toBeUndefined();
    expect(planReplace(s2, settings(s2, '1', ['Site name']), '2').error).toBeUndefined();
  });

  it('makes two opening periods of a replacement on two lines, kept within what the list holds', () => {
    const s = business();
    const { after } = replaced(s, publishedBy(findContent(s, 'Mo-Fr 09:00-17:00')), 'Mo-Th 09:00-17:00\nFr 09:00-14:00');
    expect(after.site.identity?.openingHours).toEqual(['Mo-Th 09:00-17:00', 'Fr 09:00-14:00', 'Sa 10:00-14:00']);
    const first = publishedBy(findContent(s, 'Mo-Fr 09:00-17:00'));
    expect(literalResult(first[0], first, 'Mo-Th 09:00-17:00\nFr 09:00-14:00')).toBe('Mo-Th 09:00-17:00 / Fr 09:00-14:00 / Sa 10:00-14:00');
    // Fourteen periods, one split into two it already has: still fourteen once each is kept once.
    const days = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
    const full = applyOperations(s, [
      { type: 'site.update', identity: { openingHours: [...days.map((d) => `${d} 09:00-12:00`), ...days.map((d) => `${d} 13:00-17:00`)] } }
    ]).state;
    const mo = publishedBy(findContent(full, 'Mo 09:00-12:00'));
    const plan = planReplace(full, mo, 'Mo 09:00-12:00\nMo 13:00-17:00');
    expect(plan.error).toBeUndefined();
    const hours = applyOperations(full, plan.operations).state.site.identity?.openingHours;
    expect(hours).toHaveLength(14);
    expect(hours?.slice(0, 2)).toEqual(['Mo 09:00-12:00', 'Mo 13:00-17:00']);
  });

  it('removes an opening period replaced with nothing, reviewed as a change of the hours, and one written as another is kept once', () => {
    const s = business();
    const removed = replaced(s, publishedBy(findContent(s, 'Mo-Fr 09:00-17:00')), '');
    expect(removed.after.site.identity?.openingHours).toEqual(['Sa 10:00-14:00']);
    expect(removed.plan.changes.filter((c) => c.field.setting?.kind === 'identity').map((c) => [c.before, c.after])).toEqual([
      ['Mo-Fr 09:00-17:00 / Sa 10:00-14:00', 'Sa 10:00-14:00']
    ]);
    // The dialog's preview of a removal says what the list is left with, not that the field empties.
    const first = publishedBy(findContent(s, 'Mo-Fr 09:00-17:00'));
    expect(literalResult(first[0], first, '')).toBe('Sa 10:00-14:00');
    const both = publishedBy(findContent(s, '0-1'));
    expect(both.map((m) => m.part)).toEqual(['h0', 'h1']);
    expect(literalResult(both[1], both, '0–1')).toBe('Mo-Fr 09:00–17:00 / Sa 10:00–14:00');
    const merged = replaced(s, publishedBy(findContent(s, 'Mo-Fr 09:00-17:00')), 'Sa 10:00-14:00');
    expect(merged.after.site.identity?.openingHours).toEqual(['Sa 10:00-14:00']);
    // Spaced as Published by would not keep it, the number reads back as stored: nothing to change.
    const same = planReplace(s, publishedBy(findContent(s, PHONE)), ` ${PHONE} `);
    expect([same.operations, same.changes, same.replaced]).toEqual([[], [], []]);
  });

  it('refuses a replacement Published by would refuse, before anything changes', () => {
    const s = business();
    expect(planReplace(s, publishedBy(findContent(s, '@')), ' at ')).toMatchObject({
      operations: [],
      error: expect.stringMatching(/not an email address/)
    });
    expect(planReplace(s, publishedBy(findContent(s, '09:00')), 'nine')).toMatchObject({ operations: [], error: expect.any(String) });
    expect(planReplace(s, publishedBy(findContent(s, PHONE)), 'call us')).toMatchObject({ operations: [], error: expect.any(String) });
    // Anything but a period a hand edit left in the list is refused with it, not dropped unseen.
    (s.site.identity!.openingHours as unknown[]).push(42);
    expect(planReplace(s, publishedBy(findContent(s, '17:00')), '18:00')).toMatchObject({
      operations: [],
      error: expect.stringMatching(/openingHours/)
    });
  });

  it('finds one period a hand edit wrote as text, and leaves out hours a publisher other than a local business keeps', () => {
    const s = business();
    (s.site.identity as { openingHours: unknown }).openingHours = 'Mo-Fr 09:00-17:00';
    const { after } = replaced(s, publishedBy(findContent(s, '17:00')), '18:00');
    expect(after.site.identity?.openingHours).toEqual(['Mo-Fr 09:00-18:00']);
    const org = business();
    org.site.identity!.kind = 'Organization';
    expect(publishedBy(findContent(org, '09:00'))).toEqual([]);
    expect(publishedBy(findContent(org, PHONE))).toHaveLength(1);
  });

  it('finds nothing in Published by when the site has no publisher details', () => {
    const s = createStarterState('business', 'Quill Harbour', false);
    delete s.site.identity;
    expect(publishedBy(findContent(s, 'Quill'))).toEqual([]);
  });
});

describe('Find and replace in a local business’s service area (#2161)', () => {
  const areas = () => applyOperations(business(), [{ type: 'site.update', identity: { areaServed: ['Oslo Sentrum', 'Bærum'] } }]).state;

  it('finds each area on its own, named Service area, and replaces it so the structured data names the new area', () => {
    const s = areas();
    expect(publishedBy(findContent(s, 'Bærum')).map((m) => [m.field.section, m.field.label, m.match])).toEqual([
      ['Published by', 'Service area', 'Bærum']
    ]);
    expect(publishedBy(findContent(s, 'Sentrum Bærum'))).toEqual([]);
    const { plan, after } = replaced(s, publishedBy(findContent(s, 'Bærum')), 'Asker\nBærum');
    expect(plan.operations).toEqual([{ type: 'site.update', identity: { areaServed: ['Oslo Sentrum', 'Asker', 'Bærum'] } }]);
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => [c.field.label, c.before, c.after])).toEqual([
      ['Service area', 'Oslo Sentrum / Bærum', 'Oslo Sentrum / Asker / Bærum']
    ]);
    expect(sitePublisher(after.site, () => true).areaServed).toEqual(['Oslo Sentrum', 'Asker', 'Bærum']);
    // An area replaced with nothing is removed, as Site details removes an empty line.
    expect(replaced(s, publishedBy(findContent(s, 'Bærum')), '').after.site.identity?.areaServed).toEqual(['Oslo Sentrum']);
  });

  it('does not find areas another kind of publisher keeps from a hand edit, which the website does not publish', () => {
    const s = areas();
    s.site.identity = { kind: 'Organization', areaServed: ['Bærum'] };
    expect(publishedBy(findContent(s, 'Bærum'))).toEqual([]);
  });
});

describe('Find and replace in a local business’s postal address and price range (#6372)', () => {
  const OLD = '5 Fig Tree Mews';
  const NEW = '18 Pepper Grove';
  const moved = () =>
    applyOperations(business(), [
      {
        type: 'site.update',
        identity: {
          address: `${OLD}, Gardens, Cape Town`,
          streetAddress: `${OLD}, Gardens`,
          addressLocality: 'Cape Town',
          addressRegion: 'Western Cape',
          postalCode: '8001',
          addressCountry: 'ZA',
          priceRange: 'R2,625–R26,500'
        }
      }
    ]).state;

  it('finds each part and the price range, named as Site details names them', () => {
    const s = moved();
    const found = (q: string) => publishedBy(findContent(s, q, { matchCase: true })).map((m) => m.field.label);
    expect(found(OLD)).toEqual(['Address', 'Street address']);
    expect(found('Cape Town')).toEqual(['Address', 'City or locality']);
    expect(found('Western Cape')).toEqual(['Region']);
    expect(found('8001')).toEqual(['Postal code']);
    expect(found('ZA')).toEqual(['Country']);
    expect(found('26,500')).toEqual(['Price range']);
    // Each row writes the value it shows.
    const keys = ['Western Cape', '8001', 'ZA', '26,500'].flatMap((q) =>
      publishedBy(findContent(s, q, { matchCase: true })).map((m) => m.field.setting)
    );
    expect(keys).toEqual(['addressRegion', 'postalCode', 'addressCountry', 'priceRange'].map((field) => ({ kind: 'identity', field })));
  });

  it('replaces the street in the address line and in the structured data’s street, each keeping its own form', () => {
    const s = moved();
    const { plan, after } = replaced(s, findContent(s, OLD), NEW);
    expect(plan.operations[0]).toMatchObject({
      type: 'site.update',
      identity: { address: `${NEW}, Gardens, Cape Town`, streetAddress: `${NEW}, Gardens` }
    });
    expect(sitePublisher(after.site, () => true).postalAddress).toMatchObject({
      streetAddress: `${NEW}, Gardens`,
      addressLocality: 'Cape Town'
    });
    expect(findContent(after, OLD)).toEqual([]);
  });

  it('replaces the street part alone, leaving the address line as written', () => {
    const s = moved();
    const part = findContent(s, OLD).filter((m) => m.field.label === 'Street address');
    const { after } = replaced(s, part, NEW);
    expect(after.site.identity).toMatchObject({ streetAddress: `${NEW}, Gardens`, address: `${OLD}, Gardens, Cape Town` });
  });

  it('exports the new street and price range in the pages’ structured data after replacing every match', () => {
    let s = applyOperations(moved(), [{ type: 'site.update', baseUrl: 'https://quill.example' }]).state;
    s = replaced(s, findContent(s, OLD), NEW).after;
    s = replaced(s, findContent(s, 'R26,500'), 'R29,500').after;
    const pages = [...generateProject(s).values()].filter((file) => file.includes('LocalBusiness'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      expect(page).not.toContain(OLD);
      expect(page).not.toContain('R26,500');
      expect(page).toContain(`${NEW}, Gardens`);
      expect(page).toContain('R2,625–R29,500');
    }
  });

  it('replaces the price range', () => {
    const s = moved();
    const { after } = replaced(s, findContent(s, 'R26,500'), 'R29,500');
    expect(sitePublisher(after.site, () => true).priceRange).toBe('R2,625–R29,500');
  });

  it('reads none of them for another kind of publisher, which does not publish them', () => {
    const s = moved();
    const org = { ...s, site: { ...s.site, identity: { ...s.site.identity!, kind: 'Organization' as const } } };
    expect(publishedBy(findContent(org, OLD)).map((m) => m.field.label)).toEqual(['Address']);
    expect(publishedBy(findContent(org, 'Western Cape'))).toEqual([]);
    expect(publishedBy(findContent(org, '26,500'))).toEqual([]);
  });
});
