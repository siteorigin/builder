/**
 * A WordPress export's custom fields (#3879): the plain values its posts' ACF fields and own meta keep are offered, typed
 * from what ACF says of them or from the values, with plugins' and WordPress's own keys and the rows of repeaters left
 * out; those the author ticks become fields of the collection, each entry's value its post's.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { offerCustomFields, sourceNote } from '../../src/main/posts-import/custom-fields';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-fields-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wxr(items: string[]): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Studio</title><link>https://old.example</link><wp:base_blog_url>https://old.example</wp:base_blog_url><wp:wxr_version>1.2</wp:wxr_version>${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}

const field = (k: string, v: string) => `<${k}><![CDATA[${v}]]></${k}>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const entry = (id: number, type: string, title: string, slug: string, extra = '') =>
  `<wp:post_id>${id}</wp:post_id>${field('wp:post_type', type)}${field('title', title)}${field('wp:post_name', slug)}${field('link', `https://old.example/${type}/${slug}/`)}${field('wp:status', 'publish')}${field('wp:post_date', '2021-05-04 10:00:00')}<content:encoded><![CDATA[<p>${title} text.</p>]]></content:encoded>${extra}`;
/** An ACF field as an export defines it: its key the slug, its label the title, its name the excerpt, its settings serialized. */
const acfField = (id: number, key: string, label: string, name: string, type: string, parent = 900) =>
  `<wp:post_id>${id}</wp:post_id>${field('wp:post_type', 'acf-field')}${field('title', label)}${field('wp:post_name', key)}${field('wp:status', 'publish')}${field('wp:post_parent', String(parent))}<excerpt:encoded><![CDATA[${name}]]></excerpt:encoded><content:encoded><![CDATA[a:2:{s:4:"type";s:${type.length}:"${type}";s:8:"required";i:0;}]]></content:encoded>`;
/** A value ACF keeps, with its reference row. */
const acf = (name: string, key: string, value: string) => meta(name, value) + meta(`_${name}`, key);

const EVENTS = [
  entry(
    1,
    'event',
    'Open day',
    'open-day',
    acf('event_date', 'field_date', '20240115') +
      acf('is_free', 'field_free', '1') +
      acf('ticket_code', 'field_code', '00123') +
      acf('venue_url', 'field_url', 'https://venue.example/hall') +
      acf('poster', 'field_poster', '45') +
      acf('speakers', 'field_speakers', '2') +
      acf('speakers_0_name', 'field_speaker_name', 'Ada') +
      acf('speakers_1_name', 'field_speaker_name', 'Grace') +
      meta('capacity', '120') +
      meta('room', 'Hall A') +
      meta('doors', '2024-01-15') +
      meta('featured', 'true') +
      meta('sessions', '1') +
      meta('sessions_0_title', 'Welcome') +
      meta('_edit_lock', '1700000000:1') +
      meta('_thumbnail_id', '') +
      meta('_yoast_wpseo_metadesc', 'An open day.') +
      meta('rank_math_title', 'Open day') +
      meta('panels_data', 'a:0:{}') +
      meta('footnotes', '[]') +
      meta('layout_options', 'a:1:{s:4:"wide";b:1;}') +
      meta('json_settings', '{"a":1}') +
      meta('notes', '[draft]') +
      meta('blank', '  ') +
      // A credential a plugin keeps in a post's meta is never offered.
      meta('stripe_api_key', 'sk_live_x') +
      meta('access_token', 'abc') +
      // A number with notes under its name, never a repeater: none counts as a row of it.
      meta('rating', '5') +
      meta('rating_2025_note', 'Excellent') +
      meta('rating_source', 'Panel') +
      // Rows of one counted under a number, beside a note numbered past its count.
      meta('steps', '1') +
      meta('steps_0_title', 'Arrive') +
      meta('steps_2024_note', 'Revised') +
      // Layouts kept serialized, beside a note numbered like a row of them that ACF keeps no reference for.
      meta('schedule', 'a:1:{i:0;s:4:"talk";}') +
      meta('schedule_2025_note', 'Moved') +
      // Rows counted under a name with a number of its own, and a field inside another that no row number names.
      meta('team_2026', '1') +
      meta('team_2026_0_name', 'Ada') +
      acf('host', 'field_host', 'Lin')
  ),
  entry(
    2,
    'event',
    'Night walk',
    'night-walk',
    acf('event_date', 'field_date', '20240230') +
      acf('is_free', 'field_free', '0') +
      meta('capacity', '40') +
      meta('room', 'Garden\nNorth side') +
      meta('featured', 'FALSE')
  ),
  acfField(901, 'field_date', 'Event date', 'event_date', 'date_picker'),
  acfField(902, 'field_free', 'Free entry', 'is_free', 'true_false'),
  acfField(903, 'field_code', 'Ticket code', 'ticket_code', 'text'),
  acfField(904, 'field_url', 'Venue website', 'venue_url', 'url'),
  acfField(905, 'field_poster', 'Poster', 'poster', 'image'),
  acfField(906, 'field_speakers', 'Speakers', 'speakers', 'repeater'),
  acfField(907, 'field_speaker_name', 'Name', 'name', 'text', 906),
  acfField(908, 'field_host', 'Host', 'host', 'text', 906)
];

describe('custom fields of a WordPress export (#3879)', () => {
  it('reads each post’s plain values, leaving out WordPress’s and plugins’ own keys, containers and the rows of repeaters', async () => {
    const source = await readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event']);
    const [open, night] = source.posts;
    expect(open.customFields).toEqual({
      event_date: { value: '20240115', acf: 'date_picker', label: 'Event date' },
      is_free: { value: '1', acf: 'true_false', label: 'Free entry' },
      ticket_code: { value: '00123', acf: 'text', label: 'Ticket code' },
      venue_url: { value: 'https://venue.example/hall', acf: 'url', label: 'Venue website' },
      capacity: { value: '120' },
      room: { value: 'Hall A' },
      doors: { value: '2024-01-15' },
      featured: { value: 'true' },
      notes: { value: '[draft]' },
      rating: { value: '5' },
      rating_2025_note: { value: 'Excellent' },
      rating_source: { value: 'Panel' },
      steps_2024_note: { value: 'Revised' },
      schedule_2025_note: { value: 'Moved' }
    });
    expect(Object.keys(night.customFields!)).toEqual(['event_date', 'is_free', 'capacity', 'room', 'featured']);
    // Read again from what the review keeps between its choices (#3699), each post has the same fields, typed alike.
    const dir = mkdtempSync(join(tmpdir(), 'custom-fields-kept-'));
    try {
      const first = await readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event'], undefined, {
        keep: join(dir, 'site.bin')
      });
      const again = await readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event'], undefined, {
        from: { file: join(dir, 'site.bin'), ...first.kept! }
      });
      expect(again.posts.map((p) => p.customFields)).toEqual(source.posts.map((p) => p.customFields));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The ACF field definitions themselves are still left out as before.
    expect(source.skipped).toContain(
      '8 other items (“Event date”, “Free entry”, “Ticket code”, “Venue website”, “Poster”, “Speakers”, “Name” and “Host”): only posts are imported.'
    );
  });

  it('reads the same fields again from what the review keeps, and keeps no credential of a post or a field', async () => {
    const pad = ' '.repeat(4200);
    const items = [
      // A true / false field whose settings hold a default a plugin's secret could be.
      `<wp:post_id>950</wp:post_id>${field('wp:post_type', 'acf-field')}${field('title', 'Doors open?')}${field('wp:post_name', 'field_open')}${field('wp:status', 'publish')}${field('wp:post_parent', '900')}<content:encoded><![CDATA[a:2:{s:4:"type";s:10:"true_false";s:13:"default_value";s:9:"sk_live_z";}]]></content:encoded>`,
      acfField(951, 'field_pin', 'Door code', 'door_code', 'password'),
      acfField(952, 'field_cast', 'Cast', 'cast', 'repeater'),
      entry(
        1,
        'event',
        'Open day',
        'open-day',
        // A repeater's count whose row is longer than a field holds, and layouts longer still beside a row ACF names.
        meta('team', '1') +
          meta('team_0_bio', 'b'.repeat(4200)) +
          meta('sections', `a:1:{i:0;s:${4300}:"${'s'.repeat(4300)}";}`) +
          acf('sections_0_name', 'field_name', 'Jane') +
          meta('venue', `${pad}Hall`) +
          meta('doors_open', '1') +
          meta('_doors_open', `${pad}field_open`) +
          acf('door_code', 'field_pin', '4711') +
          meta('secretary_name', 'Jane') +
          meta('co_author', 'Ada') +
          meta('redis_pass', 'sk_live_n') +
          meta('clientSecretArchive', 'sk_live_l') +
          meta('smtp_pw', 'sk_live_m') +
          meta('oauthAccessToken', 'sk_live_d') +
          meta('stripeWebhookSecret', 'sk_live_e') +
          meta('appPassword', 'sk_live_f') +
          meta('integration_settings', 'a:1:{s:3:"key";s:9:"sk_live_g";}') +
          // A count whose only row is a credential's: neither is a field, read the first time or again.
          meta('crew', '1') +
          meta('crew_0_auth', 'sk_live_h') +
          meta('JWTToken', 'sk_live_i') +
          meta('db_pass', 'sk_live_j') +
          meta('licensekey', 'sk_live_k') +
          meta('password', '007') +
          // A repeater whose count is longer than three digits, and an untyped row of it.
          acf('cast', 'field_cast', '1000') +
          meta('cast_0_name', 'Ada') +
          meta('api-key', 'sk_live_a') +
          meta('webhook_auth', 'sk_live_b') +
          meta('_webhook_auth', 'Bearer sk_live_c')
      )
    ];
    const dir = mkdtempSync(join(tmpdir(), 'custom-fields-kept-'));
    try {
      const keep = join(dir, 'site.bin');
      const first = await readWordPress(wxr(items), {}, undefined, undefined, false, ['event'], undefined, { keep });
      expect(first.posts[0].customFields).toEqual({
        venue: { value: 'Hall' },
        doors_open: { value: '1', acf: 'true_false', label: 'Doors open?' },
        secretary_name: { value: 'Jane' },
        co_author: { value: 'Ada' }
      });
      const again = await readWordPress(wxr(items), {}, undefined, undefined, false, ['event'], undefined, {
        from: { file: keep, ...first.kept! }
      });
      expect(again.posts[0].customFields).toEqual(first.posts[0].customFields);
      for (const secret of ['sk_live', '4711', '007']) expect(readFileSync(keep).includes(Buffer.from(secret)), secret).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('types each field by ACF, else by every value it has, and names it for the collection', async () => {
    const source = await readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event']);
    const offers = offerCustomFields(
      source.posts.map((p) => p.customFields),
      {},
      new Set()
    );
    expect(offers.map(({ key, name, label, type, count }) => [key, name, label, type, count])).toEqual([
      ['event_date', 'eventDate', 'Event date', 'date', 2],
      ['is_free', 'isFree', 'Free entry', 'boolean', 2],
      // ACF says text: the leading zeros stay.
      ['ticket_code', 'ticketCode', 'Ticket code', 'string', 1],
      ['venue_url', 'venueUrl', 'Venue website', 'link', 1],
      ['capacity', 'capacity', 'Capacity', 'number', 2],
      ['room', 'room', 'Room', 'string', 2],
      ['doors', 'doors', 'Doors', 'date', 1],
      ['featured', 'featured', 'Featured', 'boolean', 2],
      ['notes', 'notes', 'Notes', 'string', 1],
      ['rating', 'rating', 'Rating', 'number', 1],
      ['rating_2025_note', 'rating2025Note', 'Rating 2025 note', 'string', 1],
      ['rating_source', 'ratingSource', 'Rating source', 'string', 1],
      ['steps_2024_note', 'steps2024Note', 'Steps 2024 note', 'string', 1],
      ['schedule_2025_note', 'schedule2025Note', 'Schedule 2025 note', 'string', 1]
    ]);
    // Every value counts: a number then a word is text. Two post types keeping one name as different ACF fields are read
    // from the values, as one field must hold both.
    expect(offerCustomFields([{ size: { value: '3' } }, { size: { value: 'Large' } }], {}, new Set())[0].type).toBe('string');
    expect(
      offerCustomFields([{ seats: { value: '120', acf: 'number' } }, { seats: { value: 'Standing only', acf: 'text' } }], {}, new Set())[0]
        .type
    ).toBe('string');
    // Nor does ACF's when a post keeps the same name without it.
    expect(offerCustomFields([{ seats: { value: '1', acf: 'true_false' } }, { seats: { value: '12' } }], {}, new Set())[0].type).toBe(
      'number'
    );
    expect(offers.find((o) => o.key === 'room')?.multiline).toBe(true);
    expect(offers.every((o) => !o.chosen)).toBe(true);

    // A name the collection has for another kind of field, a reserved one, and two keys of one name each get one of their own.
    const named = offerCustomFields(
      [
        {
          capacity: { value: 'Large' },
          class: { value: 'A' },
          prototype: { value: 'B' },
          'venue-url': { value: 'x' },
          venue_url: { value: 'y' },
          '2nd_floor': { value: 'z' }
        }
      ],
      { capacity: { type: 'number' } },
      new Set(['class'])
    );
    expect(named.map(({ key, name, chosen, existing }) => [key, name, chosen, !!existing])).toEqual([
      ['capacity', 'capacity2', false, false],
      ['class', 'wpClass', true, false],
      ['prototype', 'wpPrototype', false, false],
      ['venue-url', 'venueUrl', false, false],
      ['venue_url', 'venueUrl2', false, false],
      ['2nd_floor', 'field2ndFloor', false, false]
    ]);
    // Two keys that would share a field the author made, whatever order the export lists them in, never fill it:
    // neither writes over what the other brought before.
    for (const order of [
      ['venue_url', 'venue-url'],
      ['venue-url', 'venue_url']
    ]) {
      const both = offerCustomFields(
        [Object.fromEntries(order.map((k) => [k, { value: 'https://a.example/' }]))],
        { venueUrl: { type: 'link' } },
        new Set()
      );
      expect(Object.fromEntries(both.map((o) => [o.key, [o.name, !!o.existing]]))).toEqual({
        'venue-url': ['venueUrl2', false],
        venue_url: ['venueUrl3', false]
      });
    }
    // A field an import made for a key is that key's again, whatever its name, and never another key's.
    const again = offerCustomFields(
      [{ 'venue-url': { value: 'https://a.example/' }, venue_url: { value: 'https://b.example/' } }],
      {
        venueUrl: { type: 'link', description: sourceNote('venue_url') },
        venueUrl2: { type: 'link', description: sourceNote('venue-url') }
      },
      new Set()
    );
    expect(Object.fromEntries(again.map((o) => [o.key, [o.name, !!o.existing]]))).toEqual({
      'venue-url': ['venueUrl2', true],
      venue_url: ['venueUrl', true]
    });
    const newcomer = offerCustomFields(
      [{ 'venue-url': { value: 'https://a.example/' }, venue_url: { value: 'https://b.example/' } }],
      { venueUrl: { type: 'link', description: sourceNote('venue_url') } },
      new Set()
    );
    expect(Object.fromEntries(newcomer.map((o) => [o.key, [o.name, !!o.existing]]))).toEqual({
      'venue-url': ['venueUrl2', false],
      venue_url: ['venueUrl', true]
    });
    // A field with a hint may be an import's whose note the author changed: never filled by its name alone.
    expect(
      offerCustomFields(
        [{ venue_url: { value: 'https://a.example/' } }],
        { venueUrl: { type: 'link', description: 'The hall’s own site.' } },
        new Set()
      )[0]
    ).toMatchObject({ name: 'venueUrl2' });
    // One key imported as two kinds over time: each kind is known again by its own field.
    const kinds = {
      seats: { type: 'number', description: sourceNote('seats') },
      seats2: { type: 'string', description: sourceNote('seats') }
    };
    expect(offerCustomFields([{ seats: { value: '12' } }], kinds, new Set())[0]).toMatchObject({ name: 'seats', existing: true });
    expect(offerCustomFields([{ seats: { value: 'Standing' } }], kinds, new Set())[0]).toMatchObject({ name: 'seats2', existing: true });
    // At most 200 are offered, but a ticked one always is.
    const many = offerCustomFields(
      [Object.fromEntries([...Array.from({ length: 250 }, (_, i) => [`k${i}`, { value: 'x' }]), ['late', { value: 'y' }]])],
      {},
      new Set(['late'])
    );
    expect([many.length, many.at(-1)?.key, many.at(-1)?.chosen]).toEqual([201, 'late', true]);
    // A number put on a name never lands on a field already there, nor on another key's own name.
    const numbered = offerCustomFields(
      [{ room2: { value: '8' }, room22: { value: '15' } }],
      { room2: { type: 'string' }, room22: { type: 'number' } },
      new Set()
    );
    expect(Object.fromEntries(numbered.map((o) => [o.key, [o.name, !!o.existing]]))).toEqual({
      room2: ['room23', false],
      room22: ['room22', true]
    });
    // The same name and kind is the collection's own field, filled in.
    expect(offerCustomFields([{ capacity: { value: '3' } }], { capacity: { type: 'number' } }, new Set())[0]).toMatchObject({
      name: 'capacity',
      existing: true
    });
  });

  it('brings nothing of them until ticked, then makes each ticked one a field and fills it in from each post', async () => {
    const state = createStarterState('business', 'Studio', false);
    const read = () => readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event']);

    const unticked = planPostImport(state, await read(), '2026-12-06');
    expect(unticked.problems).toEqual([]);
    expect(postImportPreview('r', unticked).customFields?.map((f) => [f.key, f.chosen])).toContainEqual(['capacity', false]);
    const plain = planOperations(unticked, new Map());
    expect(plain.find((op) => op.type === 'collection.create')).not.toHaveProperty('fields');
    expect(plain.some((op) => op.type === 'entry.create' && 'values' in op)).toBe(false);

    const ticked = planPostImport(state, await read(), '2026-12-06', {
      customFields: ['event_date', 'is_free', 'ticket_code', 'venue_url', 'capacity', 'room', 'featured']
    });
    expect(ticked.problems).toEqual([]);
    expect(
      postImportPreview('r', ticked)
        .customFields?.filter((f) => f.chosen)
        .map((f) => f.name)
    ).toEqual(['eventDate', 'isFree', 'ticketCode', 'venueUrl', 'capacity', 'room', 'featured']);
    const ops = planOperations(ticked, new Map());
    const create = ops.find((op) => op.type === 'collection.create') as { fields?: Record<string, unknown> };
    // Each says which WordPress custom field it came from, which a later import knows it by.
    const from = (key: string) => ({ description: sourceNote(key) });
    expect(create.fields).toEqual({
      eventDate: { type: 'date', label: 'Event date', ...from('event_date') },
      isFree: { type: 'boolean', label: 'Free entry', ...from('is_free') },
      ticketCode: { type: 'string', label: 'Ticket code', ...from('ticket_code') },
      venueUrl: { type: 'link', label: 'Venue website', ...from('venue_url') },
      capacity: { type: 'number', label: 'Capacity', ...from('capacity') },
      room: { type: 'string', label: 'Room', ...from('room'), multiline: true },
      featured: { type: 'boolean', label: 'Featured', ...from('featured') }
    });
    // A day that isn't one is left out, and the post says so.
    expect(ticked.posts[1].notes).toContain('Its Event date (“20240230”) was left out: it is not a date.');

    const after = applyOperations(state, ops).state;
    const entries = Object.values(after.collections.posts.entries);
    const byTitle = (t: string) => entries.find((e) => e.title === t)!;
    expect(byTitle('Open day').values).toEqual({
      eventDate: '2024-01-15',
      isFree: true,
      ticketCode: '00123',
      venueUrl: { type: 'url', target: 'https://venue.example/hall' },
      capacity: 120,
      room: 'Hall A',
      featured: true
    });
    expect(byTitle('Night walk').values).toEqual({ isFree: false, capacity: 40, room: 'Garden\nNorth side', featured: false });
  });

  it('fills a field the collection has already, keeps its other fields, and updates the values of posts already here', async () => {
    let state: ProjectState = createStarterState('business', 'Studio', false);
    state = applyOperations(state, [
      {
        type: 'collection.create',
        collectionId: 'posts',
        fields: { capacity: { type: 'number', label: 'Seats', max: 100 }, subtitle: { type: 'string', label: 'Subtitle' } }
      }
    ]).state;
    const read = () => readWordPress(wxr(EVENTS), {}, undefined, undefined, false, ['event']);
    const first = planPostImport(state, await read(), '2026-12-06', { customFields: ['capacity', 'room'] });
    expect(first.problems).toEqual([]);
    // A value the collection's own field doesn't take is left out, and the post says so; the rest still come.
    expect(first.posts[0].notes).toContain(
      'Its Capacity (“120”) was left out: the Posts collection’s Capacity field doesn’t take it as it is.'
    );
    expect(postImportPreview('r', first).customFields?.find((f) => f.key === 'capacity')).toMatchObject({
      name: 'capacity',
      existing: true,
      chosen: true
    });
    const ops = planOperations(first, new Map());
    const update = ops.find((op) => op.type === 'collection.update') as { fields?: Record<string, { label: string }> };
    expect(Object.keys(update.fields!)).toEqual(['capacity', 'subtitle', 'room']);
    state = applyOperations(state, ops).state;
    expect(state.collections.posts.settings.fields?.capacity.label).toBe('Seats');
    const open = Object.values(state.collections.posts.entries).find((e) => e.title === 'Open day')!;
    expect(open.values).toEqual({ room: 'Hall A' });
    const night = Object.values(state.collections.posts.entries).find((e) => e.title === 'Night walk')!;
    expect(night.values).toEqual({ capacity: 40, room: 'Garden\nNorth side' });

    // Imported again with the values changed: updating puts the ticked field's over them and leaves the rest, skipping
    // leaves them all.
    const again = await readWordPress(
      wxr(EVENTS.map((i) => i.replace('<![CDATA[40]]>', '<![CDATA[45]]>').replace('<![CDATA[Hall A]]>', '<![CDATA[Hall B]]>'))),
      {},
      undefined,
      undefined,
      false,
      ['event']
    );
    const plan = planPostImport(state, again, '2026-12-06', { customFields: ['capacity'] });
    expect(
      planOperations(selectPlan(plan, 'skip'), new Map()).some(
        (op) => op.type === 'collection.update' || (op.type === 'entry.update' && 'values' in op)
      )
    ).toBe(false);
    const updated = applyOperations(state, planOperations(selectPlan(plan, 'update'), new Map())).state;
    const entry = (t: string) => Object.values(updated.collections.posts.entries).find((e) => e.title === t)!;
    expect(entry('Open day').values).toEqual({ room: 'Hall A' });
    expect(entry('Night walk').values).toEqual({ capacity: 45, room: 'Garden\nNorth side' });

    // A single-line field the collection has never takes text with line breaks run onto one line.
    let lined: ProjectState = applyOperations(createStarterState('business', 'Studio', false), [
      { type: 'collection.create', collectionId: 'posts', fields: { room: { type: 'string', label: 'Room' } } }
    ]).state;
    const roomPlan = planPostImport(lined, await read(), '2026-12-06', { customFields: ['room'] });
    expect(roomPlan.posts[1].notes).toContain(
      'Its Room (“Garden\nNorth side”) was left out: the Posts collection’s Room field doesn’t take it as it is.'
    );
    lined = applyOperations(lined, planOperations(roomPlan, new Map())).state;
    expect(
      Object.values(lined.collections.posts.entries)
        .map((e) => e.values.room ?? null)
        .sort()
    ).toEqual(['Hall A', null]);
  });
});
