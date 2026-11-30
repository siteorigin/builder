import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { sitePublisher } from '@shared/site-identity';
import { contentTarget, findContent, literalResult, planReplace, type ContentMatch } from '../../src/renderer/src/lib/find-content';

const PHONE = '+47 22 55 01 90';

/** A local business publishing the site, with every detail Published by keeps as text. */
function business(): ProjectState {
  const s = createStarterState('business', 'Quill Harbour', false);
  return applyOperations(s, [
    {
      type: 'site.update',
      identity: { kind: 'LocalBusiness', name: 'Quill Harbour AS', telephone: PHONE, email: 'post@quill.example', address: 'Akersgata 1, 0158 Oslo, Norway', openingHours: ['Mo-Fr 09:00-17:00', 'Sa 10:00-14:00'] }
    }
  ]).state;
}

/** Every telephone link the pages and the shared header and footer hold, as stored. */
const telLinks = (s: ProjectState) => [...JSON.stringify({ pages: s.pages, shell: s.site.shell }).matchAll(/"type":"tel","target":"([^"]*)"/g)].map((m) => m[1]);
const mailLinks = (s: ProjectState) => [...JSON.stringify({ pages: s.pages, shell: s.site.shell }).matchAll(/"type":"email","target":"([^"]*)"/g)].map((m) => m[1]);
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

  it('replaces the telephone with everything else that shows it, so the structured data publishes the new number', () => {
    const s = business();
    const { plan, after } = replaced(s, findContent(s, PHONE), '+47 21 00 00 00');
    expect(plan.operations[0]).toMatchObject({ type: 'site.update', identity: { telephone: '+47 21 00 00 00' } });
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => [c.field.label, c.before, c.after])).toContainEqual(['Telephone', PHONE, '+47 21 00 00 00']);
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
    const { after } = replaced(s, findContent(s, PHONE).filter((m) => !m.field.setting), '+47 21 00 00 00');
    expect(after.site.identity?.telephone).toBe(PHONE);
    expect(new Set(telLinks(after))).toEqual(new Set(['+4722550190']));
  });

  it('changes one opening period and keeps the others, and the address, email and name in one edit', () => {
    const s = business();
    const { plan, after } = replaced(s, publishedBy(findContent(s, '17:00')), '18:00');
    expect(plan.operations).toEqual([{ type: 'site.update', identity: { openingHours: ['Mo-Fr 09:00-18:00', 'Sa 10:00-14:00'] } }]);
    expect(after.site.identity?.openingHours).toEqual(['Mo-Fr 09:00-18:00', 'Sa 10:00-14:00']);
    expect(plan.changes.filter((c) => !c.knockOn).map((c) => [c.field.label, c.before, c.after])).toEqual([['Opening hours', 'Mo-Fr 09:00-17:00 / Sa 10:00-14:00', 'Mo-Fr 09:00-18:00 / Sa 10:00-14:00']]);
    const both = replaced(s, publishedBy(findContent(s, 'Quill', { matchCase: true })), 'Tide');
    expect(both.after.site.identity).toMatchObject({ name: 'Tide Harbour AS', email: 'post@quill.example' });
    const words = replaced(s, publishedBy(findContent(s, 'quill', { matchCase: true })), 'tide');
    expect(words.after.site.identity?.email).toBe('post@tide.example');
    const street = replaced(s, publishedBy(findContent(s, 'Akersgata 1')), 'Karl Johans gate 2');
    expect(street.plan.operations).toEqual([{ type: 'site.update', identity: { address: 'Karl Johans gate 2, 0158 Oslo, Norway' } }]);
  });

  it('changes the publisher’s details before renaming the site, so a header given the new name is not taken for the old address', () => {
    const s = createStarterState('business', 'Studio 1', false);
    const brand = (st: ProjectState) => (st.site.shell.header.nodes[st.site.shell.header.rootIds[0]] as InstanceNode).props.siteName;
    expect(brand(s)).toBe('Studio 1');
    const t = applyOperations(s, [{ type: 'site.update', identity: { address: 'Studio 11' } }]).state;
    const chosen = findContent(t, '1').filter((m) => m.field.owner.kind === 'site' && m.field.label !== 'Default description');
    expect(chosen.map((m) => m.field.label)).toEqual(['Site name', 'Address', 'Address']);
    const { plan, after } = replaced(t, chosen, '11');
    expect(plan.operations.slice(0, 2)).toEqual([
      { type: 'site.update', identity: { address: 'Studio 1111' } },
      { type: 'site.update', name: 'Studio 11' }
    ]);
    expect(after.site.name).toBe('Studio 11');
    expect(after.site.identity?.address).toBe('Studio 1111');
    expect(brand(after)).toBe('Studio 11');
  });

  it('renames first a site named as the address that changes with it, so its header goes on following the name', () => {
    const s = createStarterState('business', 'Studio 11', false);
    const brand = (st: ProjectState) => (st.site.shell.header.nodes[st.site.shell.header.rootIds[0]] as InstanceNode).props.siteName;
    const t = applyOperations(s, [{ type: 'site.update', identity: { address: 'Studio 11' } }]).state;
    const chosen = findContent(t, '1').filter((m) => m.field.owner.kind === 'site' && m.field.label !== 'Default description');
    expect(chosen.map((m) => m.field.label)).toEqual(['Site name', 'Site name', 'Address', 'Address']);
    const { plan, after } = replaced(t, chosen, '2');
    expect(plan.operations.slice(0, 2)).toEqual([
      { type: 'site.update', name: 'Studio 22' },
      { type: 'site.update', identity: { address: 'Studio 22' } }
    ]);
    expect([after.site.name, after.site.identity?.address, brand(after)]).toEqual(['Studio 22', 'Studio 22', 'Studio 22']);
    // Still the site's name, not words of the header's own: the next rename carries into it.
    expect(brand(applyOperations(after, [{ type: 'site.update', name: 'Tide' }]).state)).toBe('Tide');
  });

  it('removes an opening period replaced with nothing, reviewed as a change of the hours, and one written as another is kept once', () => {
    const s = business();
    const removed = replaced(s, publishedBy(findContent(s, 'Mo-Fr 09:00-17:00')), '');
    expect(removed.after.site.identity?.openingHours).toEqual(['Sa 10:00-14:00']);
    expect(removed.plan.changes.filter((c) => c.field.setting?.kind === 'identity').map((c) => [c.before, c.after])).toEqual([['Mo-Fr 09:00-17:00 / Sa 10:00-14:00', 'Sa 10:00-14:00']]);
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
    expect(planReplace(s, publishedBy(findContent(s, '@')), ' at ')).toMatchObject({ operations: [], error: expect.stringMatching(/not an email address/) });
    expect(planReplace(s, publishedBy(findContent(s, '09:00')), 'nine')).toMatchObject({ operations: [], error: expect.any(String) });
    expect(planReplace(s, publishedBy(findContent(s, PHONE)), 'call us')).toMatchObject({ operations: [], error: expect.any(String) });
    // Anything but a period a hand edit left in the list is refused with it, not dropped unseen.
    (s.site.identity!.openingHours as unknown[]).push(42);
    expect(planReplace(s, publishedBy(findContent(s, '17:00')), '18:00')).toMatchObject({ operations: [], error: expect.stringMatching(/openingHours/) });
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
