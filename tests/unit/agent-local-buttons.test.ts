import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import {
  similarHeadingElsewhere,
  misplacedDestination,
  misplacedHeading,
  misplacedButton,
  misplacedListEntry,
  withSectionCues
} from '@agent/local-buttons';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode } from '@shared/types';

describe('quoted button names in local editing', () => {
  function fixture() {
    const state = createStarterState('business', 'Studio', false);
    const id = state.site.homePageId;
    const page = state.pages[id];
    const first = page.rootIds[0],
      last = page.rootIds.at(-1)!;
    const glance = { id, sections: [{ id: first }, { id: last }] };
    const rename = (nodeId = last, prop = 'primaryLabel'): EditOperation => ({
      type: 'instance.setProp',
      owner: { kind: 'page', id },
      nodeId,
      prop,
      value: 'Our work'
    });
    return { state, glance, first, last, rename, page };
  }

  it('does not let an inferred page route or page ID replace a heading or button caption', () => {
    const { state, page, rename, last, first } = fixture();
    const target = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const request = 'اجعل زر الدعوة إلى الإجراء يفتح صفحة Contact دون تغيير النص.';
    const section = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.testimonials.grid')!;
    const set = (value: unknown, prop = 'heading', nodeId = section.id): EditOperation => ({
      type: 'instance.setProp',
      owner: { kind: 'page', id: page.id },
      nodeId,
      prop,
      value
    });
    expect(misplacedDestination(state, request, [set(target.route)])).toContain('link');
    expect(misplacedDestination(state, request, [rename(), set(target.id, 'primaryLabel', first)])).toContain('link');
    expect(misplacedDestination(state, 'Point the button to Contact.', [set(target.route + '#hours', 'primaryLabel', last)])).toContain(
      'link'
    );
    expect(misplacedDestination(state, 'Use “/contact/” as the heading.', [set(target.route)])).toBeUndefined();
    expect(misplacedDestination(state, 'Use /contact/ for this heading.', [set(target.route)])).toBeUndefined();
    expect(misplacedDestination(state, request, [set('Contact')])).toBeUndefined();
    expect(misplacedDestination(state, request, [set('Visit /contact/ today')])).toBeUndefined();
    expect(misplacedDestination(state, request, [set({ type: 'page', target: target.id }, 'primaryLink', first)])).toBeUndefined();
    expect(misplacedDestination(state, request, [set('/unknown/')])).toBeUndefined();
  });

  it('asks for a comparison only on an unambiguous one-word revision to a different heading', () => {
    const { state, page, first, last } = fixture();
    const proposed = 'Soirées musicales pour les jeunes artistes';
    const existing = 'Soirées musicales pour les artistes';
    const other = page.nodes[last] as InstanceNode;
    const chosen = page.nodes[first] as InstanceNode;
    other.props.heading = existing;
    const rename = (value: string, nodeId = first): EditOperation => ({
      type: 'instance.setProp',
      owner: { kind: 'page', id: page.id },
      nodeId,
      prop: 'heading',
      value
    });
    const check = (value = proposed, nodeId = first) => similarHeadingElsewhere(state, 'Titre «' + value + '»', [rename(value, nodeId)]);
    expect(check()?.other.id).toBe(last);
    expect(check('Soirées musicales pour nos artistes')?.other.id).toBe(last);
    expect(check(proposed, last)).toBeUndefined();
    expect(check('Soirées pour les artistes')).toBeUndefined();
    expect(check('Événements pour nos jeunes artistes')).toBeUndefined();
    expect(check('Soirées musicales pour les artistes du quartier')).toBeUndefined();
    expect(similarHeadingElsewhere(state, 'A brand new heading', [rename(proposed)])).toBeUndefined();
    expect(
      similarHeadingElsewhere(state, 'Change “' + chosen.props.heading + '” to “' + proposed + '”.', [rename(proposed)])
    ).toBeUndefined();
    expect(
      similarHeadingElsewhere(state, 'Rename ' + chosen.props.heading + ' to “' + proposed + '”.', [rename(proposed)])
    ).toBeUndefined();
    expect(similarHeadingElsewhere(state, 'New heading “' + proposed + '”', [rename(proposed), rename('Other', last)])).toBeUndefined();
    chosen.props.heading = 'Soirées musicales pour les meilleurs artistes';
    expect(check()).toBeUndefined();
    chosen.props.heading = 'Our next visits';
    page.rootIds.push('n_copy');
    page.nodes.n_copy = { ...structuredClone(other), id: 'n_copy' };
    expect(check()).toBeUndefined();
  });

  it('requests another read only for a duplicated value and a unique different list heading', () => {
    const {
      state,
      page,
      glance: { id },
      first
    } = fixture();
    const find = (definitionId: string) =>
      Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === definitionId) as InstanceNode;
    const points = find('foundation.content.media'),
      stats = find('foundation.stats.row');
    const text = 'Our team is ready';
    const entry = (nodeId = stats.id, label = text): EditOperation => ({
      type: 'instance.listInsert',
      owner: { kind: 'page', id },
      nodeId,
      prop: 'items',
      item: { value: text, label }
    });
    const heading = String(points.props.heading);
    const request = 'In «' + heading + '», insert «' + text + '».';
    const hint = misplacedListEntry(state, request, [entry()]);
    expect(hint).toContain(points.id);
    expect(hint).toContain('field "points"');
    expect(hint).toContain('values.text');
    expect(hint).not.toContain(text);
    expect(hint).not.toContain(heading);
    expect(misplacedListEntry(state, request, [entry(points.id)])).toBeUndefined();
    expect(misplacedListEntry(state, request, [entry(stats.id, 'Another label')])).toBeUndefined();
    expect(misplacedListEntry(state, request, [entry(), entry()])).toBeUndefined();
    expect(misplacedListEntry(state, request + ' Repeat «' + text + '».', [entry()])).toBeUndefined();
    expect(
      misplacedListEntry(state, 'In «' + (page.nodes[first] as InstanceNode).props.heading + '» insert «' + text + '».', [entry()])
    ).toBeUndefined();
    const fields = state.components[points.definitionId].properties;
    fields.other = fields.points;
    expect(misplacedListEntry(state, request, [entry()])).not.toContain('field "points"');
    delete fields.other;
    fields['misleading name'] = fields.points;
    delete fields.points;
    expect(misplacedListEntry(state, request, [entry()])).not.toContain('misleading name');
    stats.props.heading = heading;
    expect(misplacedListEntry(state, request, [entry()])).toBeUndefined();
  });

  it('shows matching buttons only in the sections already in view, within the existing budget', () => {
    const { state, glance, first, last } = fixture();
    const request = 'Remplace « About the studio » par « Our work ».';
    const actual = withSectionCues(state, glance, request, 1024);
    expect(actual.sections).toEqual([{ id: first, props: { secondaryLabel: 'About the studio' } }, { id: last }]);
    expect(withSectionCues(state, glance, request, JSON.stringify(actual).length - 1)).toBe(glance);
    expect(withSectionCues(state, { ...glance, sections: [{ id: last }] }, request, 1024).sections).toEqual([{ id: last }]);
    expect(withSectionCues(state, glance, 'Change the background.', 1024)).toBe(glance);
  });

  it('shows the quoted label for a single section without confusing it with the heading or the replacement', () => {
    const { state, glance, page, first, last } = fixture();
    const section = page.nodes[first] as InstanceNode;
    section.props.eyebrow = 'Studio team';
    const shown = { ...glance, sections: [{ id: first, text: 'Meet everyone' }, { id: last }] };
    const request = 'Change the heading in “Studio team” to “The people behind it”.';
    const result = withSectionCues(state, shown, request, 1024);
    expect(result.sections).toEqual([{ id: first, text: 'Meet everyone', eyebrow: 'Studio team' }, { id: last }]);
    expect(withSectionCues(state, shown, request, JSON.stringify(result).length - 1)).toBe(shown);
    expect(withSectionCues(state, shown, 'Change the heading.', 1024)).toBe(shown);
  });

  it('distinguishes repeated sections by their short labels without hiding any sections or quoted buttons', () => {
    const { state, glance, page, first, last } = fixture();
    const section = page.nodes[first] as InstanceNode;
    section.props.eyebrow = 'Session 01';
    const other = structuredClone(section);
    other.id = 'n_session2';
    other.props.eyebrow = 'Session 02';
    other.props.secondaryLabel = 'Return';
    page.nodes[other.id] = other;
    page.rootIds.push(other.id);
    const shown = { ...glance, sections: [...glance.sections, { id: other.id }] };
    const request = 'Change the second session’s title.';
    const result = withSectionCues(state, shown, request, 1024);
    expect(result.sections).toEqual([{ id: first, eyebrow: 'Session 01' }, { id: last }, { id: other.id, eyebrow: 'Session 02' }]);
    expect(withSectionCues(state, shown, request, JSON.stringify(result).length - 1)).toBe(shown);
    expect(withSectionCues(state, glance, request, 1024)).toBe(glance);
    const compact = {
      ...shown,
      sections: [{ id: first, props: { secondaryLabel: 'About the studio' } }, { id: last }, { id: other.id }]
    };
    expect(withSectionCues(state, shown, 'Find “About the studio”.', JSON.stringify(compact).length)).toEqual(compact);
    expect(shown.sections).toEqual([{ id: first }, { id: last }, { id: other.id }]);
  });

  it('checks a numbered label against both the request and the order on the page', () => {
    const { state, page, first, rename } = fixture();
    const section = page.nodes[first] as InstanceNode;
    section.props.eyebrow = 'Morning class 01';
    const other = structuredClone(section);
    other.id = 'n_later';
    other.props.eyebrow = 'Morning class 02';
    page.nodes[other.id] = other;
    page.rootIds.push(other.id);
    const requested = 'Set the second morning class title to “Our work”.';
    const wrong = rename(first, 'heading');
    expect(misplacedHeading(state, requested, [wrong])).toContain(other.id);
    expect(misplacedHeading(state, requested, [rename(other.id, 'heading')])).toBeUndefined();
    expect(misplacedHeading(state, requested, [rename(first, 'primaryLabel')])).toBeUndefined();
    expect(misplacedHeading(state, requested, [wrong, rename()])).toBeUndefined();
    expect(misplacedHeading(state, 'Use “Our work” on the first class, keep the second morning class.', [wrong])).toBeUndefined();
    expect(misplacedHeading(state, 'Change the second morning class to “Our work” and “Classes”.', [wrong])).toBeUndefined();
    expect(misplacedHeading(state, 'Give the second morning class a better title.', [wrong])).toBeUndefined();
    page.rootIds.reverse();
    expect(misplacedHeading(state, requested, [wrong])).toBeUndefined();
    other.props.eyebrow = 'Morning class 01';
    expect(misplacedHeading(state, requested, [wrong])).toBeUndefined();
  });

  function photos() {
    const { state, first, page, glance, rename } = fixture();
    const section = page.nodes[first] as InstanceNode;
    const id = 'a_studio';
    state.assets.assets[id] = {
      id,
      kind: 'image',
      name: 'Private asset name',
      file: 'static/assets/private.jpg',
      mime: 'image/jpeg',
      hash: id,
      width: 200,
      height: 120,
      bytes: 1000,
      createdAt: '2025-04-01T00:00:00.000Z'
    };
    section.props.eyebrow = '';
    section.props.image = { assetId: id, alt: 'Lake  at  dusk' };
    const second = structuredClone(section);
    second.id = 'n_second_photo';
    second.props.image = { assetId: id, alt: 'Wide view across the bay' };
    second.props.link = { assetId: id, alt: 'not an image field' };
    page.nodes[second.id] = second;
    page.rootIds.push(second.id);
    const shown = { ...glance, sections: [{ id: first }, { id: second.id }] };
    return { state, first, glance, rename, section, second, shown, id };
  }

  it('checks a unique photo description without disclosing it or the asset to a retry', () => {
    const { state, rename, first, second, section, id } = photos();
    const change = rename(first, 'heading');
    const named = 'Set the heading above the photo of the fishing boats to “Our work”.';
    expect(misplacedHeading(state, named, [change])).toBeUndefined();
    second.props.image = { assetId: id, alt: 'A pier with fishing boats in the morning' };
    const retry = misplacedHeading(state, named, [change]);
    expect(retry).toContain(second.id);
    expect(retry).not.toContain('fishing');
    expect(misplacedHeading(state, named, [rename(second.id, 'heading')])).toBeUndefined();
    expect(misplacedHeading(state, 'Keep the fishing boats and set the other heading to “Our work”.', [change])).toBeUndefined();
    expect(misplacedHeading(state, 'Set the heading above the photo of the boats to “Our work”.', [change])).toBeUndefined();
    expect(misplacedHeading(state, named, [{ ...change, value: 'A new label' } as EditOperation])).toBeUndefined();
    second.props.image = { assetId: id, alt: 'Fishing boats', decorative: true };
    expect(misplacedHeading(state, named, [change])).toBeUndefined();
    section.props.image = second.props.image = { assetId: id, alt: 'Fishing boats' };
    expect(misplacedHeading(state, named, [change])).toBeUndefined();
  });

  it('distinguishes placed photos in the current view from their local alt text without exposing the media library', () => {
    const { state, first, glance, section, second, shown, id } = photos();
    const request = 'En la foto de la bahía, cambia el título.';
    const expected = {
      ...shown,
      sections: [
        { id: first, images: { image: 'Lake at dusk' } },
        { id: second.id, images: { image: 'Wide view across the bay' } }
      ]
    };
    expect(withSectionCues(state, shown, request, 1024)).toEqual(expected);
    expect(withSectionCues(state, shown, 'Change the heading over the picture of the bay.', 1024)).toEqual(expected);
    expect(withSectionCues(state, shown, '把照片的替代文字改成「海湾」', 1024)).toEqual(expected);
    expect(withSectionCues(state, shown, request, JSON.stringify(expected).length - 1)).toBe(shown);
    expect(withSectionCues(state, shown, request, JSON.stringify(expected, null, 2).length - 1, 2)).toBe(shown);
    expect(withSectionCues(state, shown, 'Edit the price.', 1024)).toBe(shown);
    expect(withSectionCues(state, glance, 'Update the photo alt text.', 1024).sections).toEqual([
      { id: first, images: { image: 'Lake at dusk' } },
      glance.sections[1]
    ]);
    for (const image of [
      { assetId: id, alt: 'Decorative', decorative: true },
      { assetId: 'missing', alt: 'Unknown' },
      { assetId: id, alt: '' },
      { assetId: id, alt: 'a'.repeat(161) }
    ]) {
      section.props.image = image;
      expect(withSectionCues(state, glance, request, 1024)).toBe(glance);
    }
    expect(shown.sections).toEqual([{ id: first }, { id: second.id }]);
  });

  it('leaves room for other instructions, repeated names and unrelated properties', () => {
    const { state, first, last, rename, page } = fixture();
    const request = 'Rename "About the studio" to "Our work".';
    expect(misplacedButton(state, request, [rename()])).toContain(first);
    expect((page.nodes[last] as InstanceNode).props.secondaryLabel ?? '').toBe('');
    expect(misplacedButton(state, request, [rename(last, 'secondaryLabel')])).toContain(first);
    expect(misplacedButton(state, 'Replace "" with "Our work".', [rename()])).toBeUndefined();
    expect(misplacedButton(state, request, [rename(first)])).toContain('secondaryLabel');
    expect(misplacedButton(state, request, [rename(first, 'secondaryLabel')])).toBeUndefined();
    expect(misplacedButton(state, request, [rename(last, 'heading')])).toBeUndefined();
    expect(misplacedButton(state, 'Keep "About the studio" and rename the bottom link to "Our work".', [rename()])).toBeUndefined();
    expect(misplacedButton(state, 'Replace “About the studio” with “Get to know us”.', [rename()])).toBeUndefined();
    (page.nodes[last] as InstanceNode).props.primaryLabel = 'About the studio';
    expect(misplacedButton(state, request, [rename(first)])).toBeUndefined();
  });
});
