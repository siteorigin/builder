/**
 * The Map and Embed sections and their compact blocks (#1933): found in Insert, placed and edited through the
 * ordinary operations, written into the site with their frames, read by the page checks, and loaded only on a
 * visitor's press. In the editor's preview only a map the builder builds may load; embedded content never does.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent, catalogueEntries, getTheme, searchCatalogue } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { emptySections, headingOutline } from '@generator/checks';
import { pageText } from '@generator/search';
import { MAP_FRAME_FILE, MAP_HELPER_FILE, MAP_JS, mapFrameSvelte, usesMap } from '@generator/map';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, embedFrameSvelte, embedJs, usesEmbed } from '@generator/embed';
import {
  checkMap,
  isMapFrameUrl,
  mapDirectionsUrl,
  mapFieldNotes,
  mapFrameUrl,
  readMap,
  showsWithGoogle,
  type MapPlace
} from '@shared/map';
import { EMBED_SANDBOX, checkEmbedUrl, embedFieldNotes, embedFrameStyle, parseEmbedUrl } from '@shared/embed';
import { checkSvelteSource } from '../../src/main/codecheck';
import { playerFrameAllowed, type FrameView } from '../../src/main/player-frames';

const BRISTOL = { latitude: '51.4545', longitude: '-2.5879' };
const OSM = { provider: 'openstreetmap', ...BRISTOL };
const GOOGLE = { provider: 'google', address: '12 Harbour Street, Bristol BS1 4RN' };

/** Map settings both readers read as the same place. */
const PLACES: Record<string, unknown>[] = [
  OSM,
  { ...OSM, address: '12 Harbour Street' },
  { provider: 'openstreetmap', latitude: ' +0 ', longitude: '0' },
  { provider: 'openstreetmap', latitude: '-33.8688', longitude: '151.2093' },
  { provider: 'openstreetmap', latitude: '85.05', longitude: '180' },
  { provider: 'openstreetmap', latitude: '-85.05', longitude: '-180' },
  { provider: 'openstreetmap', latitude: 51.4545, longitude: -2.5879 },
  { provider: 'openstreetmap', latitude: '51.45451234', longitude: '-2.58790049' },
  GOOGLE,
  { provider: 'google', address: 'Café “Zürich” & Co, Straße 1 #2 + 3' },
  { provider: 'google', ...BRISTOL },
  { provider: 'google', address: '  Harbour   Street\n Bristol ', ...BRISTOL },
  { address: '', ...BRISTOL }
];
/** Map settings both readers refuse. */
const NO_PLACES: Record<string, unknown>[] = [
  {},
  { provider: 'openstreetmap', address: '12 Harbour Street' },
  { provider: 'openstreetmap', latitude: '51.4545' },
  { provider: 'openstreetmap', latitude: '51.4545', longitude: '' },
  { provider: 'openstreetmap', latitude: '90', longitude: '0' },
  { provider: 'openstreetmap', latitude: '51.4545', longitude: '181' },
  { provider: 'openstreetmap', latitude: 'NaN', longitude: '0' },
  { provider: 'openstreetmap', latitude: '51.4545abc', longitude: '0' },
  { provider: 'openstreetmap', latitude: '1e1', longitude: '0' },
  { provider: 'google', address: 'x'.repeat(301) },
  { provider: 'google', address: '', latitude: '51.4545' },
  { provider: 'google', address: 'https://maps.app.goo.gl/abc123' },
  { provider: 'google', address: 'maps.app.goo.gl/abc123' },
  { provider: 'google', address: 'geo:90,0' },
  { provider: 'google', address: 'https://www.google.com/maps/place/Table+Mountain' },
  { provider: 'google', address: 'https://www.openstreetmap.org/#map=15/51.45/-2.58' },
  { provider: 'google', address: '<iframe src="https://www.google.com/maps?q=x"></iframe>' }
];

describe('an address that is a map link (#4678)', () => {
  it("says why at Address, with the paste's message for a short link", () => {
    const c = checkMap({ provider: 'google', address: 'https://maps.app.goo.gl/abc123' });
    expect(c).toMatchObject({ status: 'unsupported', field: 'address' });
    expect(c.status === 'unsupported' && c.message).toContain('A short map link does not say where the place is');
    expect(mapFieldNotes({ provider: 'google', address: 'https://maps.app.goo.gl/abc123' }).address?.error).toContain(
      'Visitors see no map'
    );
  });
  it('still takes ordinary addresses, even ones that mention a map', () => {
    for (const address of [
      '12 Harbour Street',
      'Google Building, 1600 Amphitheatre Pkwy',
      'osm.org Cafe, Bristol',
      'osm.org/ 12 Harbour Street, Bristol'
    ])
      expect(readMap({ provider: 'google', address })).not.toBeNull();
  });
});

const BOOKING = 'https://cal.com/harbour-studio/consultation';
/** Pastes both readers read as the same content: addresses, and embed code with one <iframe>. */
const EMBEDS: [string, string][] = [
  [BOOKING, BOOKING],
  ['cal.com/harbour-studio/consultation', BOOKING],
  ['//cal.com/harbour-studio/consultation', BOOKING],
  [
    '<iframe style="border-radius:12px" src="https://open.spotify.com/embed/show/abc?utm_source=generator&amp;theme=0" width="100%" height="352" frameBorder="0" allowfullscreen="" allow="autoplay; clipboard-write" loading="lazy"></iframe>',
    'https://open.spotify.com/embed/show/abc?utm_source=generator&theme=0'
  ],
  [
    '<IFRAME\n  title="Album > one"\n  SRC=\'https://bandcamp.com/EmbeddedPlayer/album=1/size=large/\' seamless><a href="https://x.bandcamp.com/album/y">Y by X</a></IFRAME>',
    'https://bandcamp.com/EmbeddedPlayer/album=1/size=large/'
  ],
  ['<iframe src=https://embed.podcasts.apple.com/us/podcast/id1></iframe>', 'https://embed.podcasts.apple.com/us/podcast/id1'],
  ['https://www.opentable.com/widget/reservation/loader?rid=1#top', 'https://www.opentable.com/widget/reservation/loader?rid=1#top'],
  // An unquoted value keeps its own '=', and a named character reference reads as HTML reads it.
  ['<iframe src=https://calendar.example/widget?room=west></iframe>', 'https://calendar.example/widget?room=west'],
  ['<iframe src="https://calendar.example/book&sol;intro"></iframe>', 'https://calendar.example/book/intro'],
  // A name that is no character reference, even one every object has, stays as it is.
  ['<iframe src="https://calendar.example/book?a=&constructor;&tilde;"></iframe>', 'https://calendar.example/book?a=&constructor;&tilde;'],
  // Spotify frames only its /embed/ pages, so a page of one track, album, playlist, episode or show becomes its embed.
  ['https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123', 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC'],
  ['open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3/', 'https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3'],
  ['https://OPEN.SPOTIFY.COM/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M', 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M'],
  ['https://open.spotify.com/episode/512ojhOuo1ktJprKbVcKyQ#t=30', 'https://open.spotify.com/embed/episode/512ojhOuo1ktJprKbVcKyQ'],
  ['https://open.spotify.com/show/abc', 'https://open.spotify.com/embed/show/abc'],
  [
    'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=generator',
    'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=generator'
  ],
  // Spotify's own players stay as they are, an artist's and an older podcast player's included.
  ['https://open.spotify.com/embed/artist/0OdUWJ0sBjDrqHygGUXeCF', 'https://open.spotify.com/embed/artist/0OdUWJ0sBjDrqHygGUXeCF'],
  [
    'https://open.spotify.com/embed-podcast/episode/512ojhOuo1ktJprKbVcKyQ',
    'https://open.spotify.com/embed-podcast/episode/512ojhOuo1ktJprKbVcKyQ'
  ],
  ['https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3/', 'https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3/'],
  ['https://open.spotify.com/embed-podcast/show/abc#x', 'https://open.spotify.com/embed-podcast/show/abc#x'],
  ['https://open.spotify.com/intl-pt-BR/TRACK/AbC123', 'https://open.spotify.com/embed/track/AbC123'],
  // Spotify's other addresses are another site's.
  ['https://spotify.link/abc', 'https://spotify.link/abc'],
  ['https://notopen.spotify.com/search/jazz', 'https://notopen.spotify.com/search/jazz']
];
/** Pastes both readers refuse. */
const NOT_EMBEDS = [
  '',
  // Spotify pages it won't let another site frame, and that have no embed of their own.
  'https://open.spotify.com/',
  'https://open.spotify.com/search/jazz',
  'https://open.spotify.com/user/someone',
  'https://open.spotify.com/track/',
  'https://open.spotify.com/track/abc/extra',
  'https://open.spotify.com/track//abc',
  'https://open.spotify.com/track/abc-def',
  'https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF',
  'https://open.spotify.com/embed',
  'https://open.spotify.com/embed/iframe-api/v1',
  'https://open.spotify.com/embed/track/abc/extra',
  'https://open.spotify.com/embed/track/',
  'https://open.spotify.com/EMBED/track/abc',
  'https://open.spotify.com/intl-de/embed/track/abc',
  'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
  '   ',
  'http://cal.com/harbour-studio',
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'https://user:pass@cal.com/x',
  'https://cal.com:8443/x',
  'https://localhost/x',
  'https://127.0.0.1/x',
  'https://[::1]/x',
  'https://cal.com/x y',
  'https://cal.com\\x',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<iframe src="https://a.example/1" src="https://b.example/2"></iframe>',
  '<iframe src="https://a.example/1"></iframe><iframe src="https://b.example/2"></iframe>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<iframe src="&#106;avascript:alert(1)"></iframe>',
  '<iframe width="100%"></iframe>',
  // A path on the site the code came from, a custom element named like a frame, and names that are no website's.
  '<iframe src="/calendar.example/booking"></iframe>',
  '/calendar.example/booking',
  './booking',
  '<iframe-widget src="https://calendar.example/book"></iframe-widget>',
  'https://-calendar.example/book',
  'https://calendar.example./book',
  `https://cal.com/${'x'.repeat(4096)}`
];

describe('the site’s copies of the map and embed readers', () => {
  let dir: string;
  let map: { readMap: (p: unknown) => MapPlace | null; mapFrameUrl: (p: MapPlace) => string; mapDirectionsUrl: (p: MapPlace) => string };
  let embed: {
    parseEmbedUrl: (u: unknown) => { src: string; host: string } | null;
    embedFrameStyle: (s: unknown, h: unknown) => string;
    EMBED_SANDBOX: string;
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'so-map-embed-'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, MAP_HELPER_FILE), MAP_JS);
    writeFileSync(join(dir, EMBED_HELPER_FILE), embedJs());
    map = await import(pathToFileURL(join(dir, MAP_HELPER_FILE)).href);
    embed = await import(pathToFileURL(join(dir, EMBED_HELPER_FILE)).href);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each(PLACES)('reads %j as the same place as the editor does, with the same map and directions', (props) => {
    const ours = readMap(props)!;
    expect(ours).not.toBeNull();
    expect(map.readMap(props)).toEqual(ours);
    expect(map.mapFrameUrl(ours)).toBe(mapFrameUrl(ours));
    expect(map.mapDirectionsUrl(ours)).toBe(mapDirectionsUrl(ours));
  });

  it.each(NO_PLACES)('finds no place in %j, as the editor does', (props) => {
    expect(readMap(props)).toBeNull();
    expect(map.readMap(props)).toBeNull();
  });

  it.each(EMBEDS)('reads %j as the same content as the editor does', (paste, src) => {
    expect(parseEmbedUrl(paste)).toEqual({ src, host: new URL(src).hostname.replace(/^www\./, '') });
    expect(embed.parseEmbedUrl(paste)).toEqual(parseEmbedUrl(paste));
  });

  it.each(NOT_EMBEDS)('refuses %j, as the editor does', (paste) => {
    expect(parseEmbedUrl(paste)).toBeNull();
    expect(embed.parseEmbedUrl(paste)).toBeNull();
  });

  it('sizes the frame the same way, within the allowed heights', () => {
    for (const [size, height] of [
      ['16:9', 480],
      ['4:3', 0],
      ['1:1', 1],
      ['fixed', 650],
      ['fixed', 20],
      ['fixed', 99999],
      ['fixed', Number.NaN],
      ['fixed', '650'],
      ['odd', 1],
      [undefined, undefined]
    ] as const) {
      expect(embed.embedFrameStyle(size, height)).toBe(embedFrameStyle(size, height));
    }
    // Custom properties the frame's spacer reads, so a height or shape set on the frame itself wins (#5626).
    expect(embedFrameStyle('fixed', 650)).toBe('--so-embed-height: 650px');
    expect(embedFrameStyle('fixed', 20)).toBe('--so-embed-height: 100px');
    expect(embedFrameStyle('fixed', 99999)).toBe('--so-embed-height: 1600px');
    expect(embedFrameStyle('4:3', 650)).toBe('--so-embed-ratio: 4 / 3');
    expect(embedFrameStyle('toString', 650)).toBe('--so-embed-ratio: 16 / 9');
    for (const [size, height, style] of [
      ['1:1', 650, '--so-embed-ratio: 1 / 1'],
      ['toString', 650, '--so-embed-ratio: 16 / 9'],
      ['fixed', '480px', '--so-embed-height: 480px'],
      ['fixed', 650.4, '--so-embed-height: 650px'],
      ['fixed', 650.6, '--so-embed-height: 651px']
    ] as const) {
      expect(embed.embedFrameStyle(size, height)).toBe(style);
      expect(embedFrameStyle(size, height)).toBe(style);
    }
    expect(embed.EMBED_SANDBOX).toBe(EMBED_SANDBOX);
  });

  it('import nothing and carry no editor code', () => {
    for (const js of [MAP_JS, embedJs()])
      expect(js).not.toMatch(/\bimport\b|\brequire\(|data-so-|__so|siteorigin-bridge|window\.|document\./);
  });
});

describe('the map’s addresses', () => {
  it('puts the marker in the middle of a few streets of OpenStreetMap, and its directions there', () => {
    const place = readMap(OSM)!;
    expect(mapFrameUrl(place)).toBe(
      'https://www.openstreetmap.org/export/embed.html?bbox=-2.5959%2C51.4505%2C-2.5799%2C51.4585&layer=mapnik&marker=51.4545%2C-2.5879'
    );
    expect(mapDirectionsUrl(place)).toBe('https://www.openstreetmap.org/directions?route=%3B51.4545%2C-2.5879');
  });

  it('writes coordinates to six decimals, and admits a long non-Latin address it builds', () => {
    expect(readMap({ provider: 'openstreetmap', latitude: '51.45451234', longitude: '-2.58790049' })).toMatchObject({
      lat: '51.454512',
      lon: '-2.5879'
    });
    const far = mapFrameUrl(readMap({ provider: 'google', address: '東京都'.repeat(100) })!);
    expect(far.length).toBeGreaterThan(2048);
    expect(isMapFrameUrl(far)).toBe(true);
  });

  it('keeps the span whole at the edge of the map', () => {
    const url = new URL(mapFrameUrl(readMap({ provider: 'openstreetmap', latitude: '85.05', longitude: '180' })!));
    const [west, south, east, north] = url.searchParams.get('bbox')!.split(',').map(Number);
    expect([east, north]).toEqual([180, 85.05]);
    expect(east - west).toBeCloseTo(0.016);
    expect(north - south).toBeCloseTo(0.008);
  });

  it('asks Google for the address, written once, with directions to the same place', () => {
    const place = readMap({ provider: 'google', address: 'Café & Co, 1 #2 + 3', ...BRISTOL })!;
    const frame = new URL(mapFrameUrl(place));
    expect(frame.origin + frame.pathname).toBe('https://www.google.com/maps');
    expect(frame.searchParams.getAll('q')).toEqual(['Café & Co, 1 #2 + 3']);
    expect(frame.searchParams.get('output')).toBe('embed');
    expect(frame.hash).toBe('');
    const directions = new URL(mapDirectionsUrl(place));
    expect(directions.searchParams.get('destination')).toBe('Café & Co, 1 #2 + 3');
    expect(directions.searchParams.get('api')).toBe('1');
    // Coordinates stand in for an address it doesn't have.
    expect(new URL(mapFrameUrl(readMap({ provider: 'google', ...BRISTOL })!)).searchParams.get('q')).toBe('51.4545,-2.5879');
  });

  it('says which setting to fix', () => {
    expect(checkMap({})).toEqual({ status: 'empty' });
    expect(checkMap({ provider: 'openstreetmap', address: 'Harbour Street' })).toMatchObject({
      status: 'unsupported',
      field: 'latitude',
      message: expect.stringMatching(/needs the latitude and longitude\. Paste a link to the place/)
    });
    expect(checkMap({ latitude: '51', longitude: 'east' })).toMatchObject({ status: 'unsupported', field: 'longitude' });
    expect(checkMap({ latitude: '', longitude: '-2' })).toMatchObject({
      status: 'unsupported',
      field: 'latitude',
      message: 'A map needs both the latitude and the longitude.'
    });
  });
});

describe('frames the preview may load', () => {
  const DEV = 'http://127.0.0.1:5173/';
  const frame = (url: string, parent: FrameView | null): FrameView => ({ url, parent });
  const editor = frame('app://editor/index.html', null);
  const slot = frame('', frame('http://127.0.0.1:5173/contact/', editor));

  it('admits exactly a map address the builder writes', () => {
    for (const props of PLACES)
      expect(playerFrameAllowed(mapFrameUrl(readMap(props)!), slot, editor, DEV), JSON.stringify(props)).toBe(true);
    for (const props of PLACES) expect(isMapFrameUrl(mapFrameUrl(readMap(props)!))).toBe(true);
  });

  it('refuses any other address on the map providers, and every embed', () => {
    const osm = mapFrameUrl(readMap(OSM)!);
    for (const url of [
      `${osm}&extra=1`,
      osm.replace('bbox=-2.5959', 'bbox=-2.6'),
      osm.replace('www.openstreetmap.org', 'www.openstreetmap.org.evil.example'),
      osm.replace('https://www.openstreetmap.org', 'https://www.openstreetmap.org:444'),
      `${osm}#x`,
      'https://www.openstreetmap.org/export/embed.html?bbox=1,2,3,4&layer=mapnik&marker=1,2,3',
      'https://www.google.com/maps?q=Bristol&output=embed',
      'https://www.google.com/maps?q=Bristol&z=15&output=embed&q=London',
      'https://www.google.com/search?q=Bristol',
      mapDirectionsUrl(readMap(GOOGLE)!),
      BOOKING,
      'https://open.spotify.com/embed/show/abc'
    ])
      expect(playerFrameAllowed(url, slot, editor, DEV), url).toBe(false);
    expect(playerFrameAllowed(osm, frame('', editor), editor, DEV)).toBe(false);
    expect(playerFrameAllowed(osm, slot, editor, null)).toBe(false);
  });
});

describe('the map and embed helpers', () => {
  it('compile for the browser and the server, for visitors and for the editor', () => {
    for (const [file, svelte] of [
      [MAP_FRAME_FILE, mapFrameSvelte],
      [EMBED_FRAME_FILE, embedFrameSvelte]
    ] as const)
      for (const instrument of [false, true])
        for (const generate of ['client', 'server'] as const)
          expect(() => compile(svelte(instrument), { filename: file, generate, runes: true })).not.toThrow();
  });

  it('keep editor code out of the visitors’ copies', () => {
    // The embed's two references to the published consent banner, which a widget waits on (#5511), are the visitors'
    // own: its button that opens the banner, and the attribute on <html> that holds their choice.
    const embed = embedFrameSvelte(false);
    expect(embed).toContain('data-so-consent="open"');
    expect(embed).toContain("getAttribute('data-so-consent-choice')");
    const visitors = embed.replace('data-so-consent="open"', '').replace("getAttribute('data-so-consent-choice')", '');
    for (const clean of [mapFrameSvelte(false), visitors])
      expect(clean).not.toMatch(/data-so-|__siteoriginBridge|MutationObserver|siteorigin|editor/i);
    const map = mapFrameSvelte(true);
    expect(map).toMatch(/if \(!previewing\(\)\) return;/);
    expect(map).toMatch(/attributeFilter: \['data-so-editing', 'data-so-bridge'\]/);
    expect(map).toMatch(/return \(\) => watch\.disconnect\(\);/);
    expect(map).toContain('data-so-editor-only=""');
  });

  it('loads a map only from the address it builds, on a press, with the directions link there before it', () => {
    const clean = mapFrameSvelte(false);
    expect(clean).toMatch(/const src = \$derived\(place \? mapFrameUrl\(place\) : ''\)/);
    expect(clean).toMatch(/\{#if shown && shown === src\}\s*<iframe bind:this=\{frame\} \{src\} title=\{name\}/);
    expect(clean).toContain('frame?.focus()');
    // In Edit the visitor's note gives way to one saying where the map loads; visitors' pages keep theirs.
    expect(mapFrameSvelte(true)).toContain('Loads in Preview and on your published site, not in Edit.');
    expect(clean).not.toContain('not in Edit');
    // The directions link is outside the press: it is in the page before anything loads.
    expect(clean.indexOf('so-map__directions')).toBeGreaterThan(clean.indexOf('{/if}\n\t\t</div>'));
  });

  it('frames embedded content sandboxed, on a press unless the placement says otherwise, and never in the editor', () => {
    const clean = embedFrameSvelte(false);
    expect(clean).toMatch(/const loads = \$derived\(mounted && \(!clickToLoad \|\| \(!!shown && shown === showing\)\)\)/);
    expect(clean).toMatch(/\{#if loads && !source\.widget\}\s*<iframe/);
    expect(clean).toMatch(/src=\{source\.src\}\s*title=\{name\}\s*\{sandbox\}[\s\S]*loading="lazy"/);
    expect(clean).toMatch(/origin === window\.location\.origin \? EMBED_SANDBOX_OWN_SITE : EMBED_SANDBOX/);
    expect(clean).toContain('(frame ?? box)?.focus()');
    // No button it cannot act on before the page's script runs, and never an empty frame.
    expect(clean).toMatch(/\{:else if mounted\}\s*<button[\s\S]*?\{:else\}\s*<div class="so-embed__show so-embed__show--waiting">/);
    expect(EMBED_SANDBOX.split(' ')).toEqual([
      'allow-scripts',
      'allow-same-origin',
      'allow-forms',
      'allow-popups',
      'allow-popups-to-escape-sandbox'
    ]);
    expect(EMBED_SANDBOX).not.toMatch(/allow-top-navigation|allow-modals|allow-downloads/);
    const dev = embedFrameSvelte(true);
    expect(dev).not.toMatch(/<iframe\s|onclick/);
    expect(dev).toContain('The editor doesn’t load embedded content.');
  });
});

describe('the Map and Embed components', () => {
  const fresh = () => createStarterState('business', 'Kloof', false);
  const contact = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;
  function placed(componentId: string, props: Record<string, unknown> = {}) {
    const s0 = fresh();
    const page = contact(s0);
    const owner = { kind: 'page' as const, id: page.id };
    const r = applyOperations(s0, [{ type: 'node.insert', owner, componentId, index: 1, ...(Object.keys(props).length ? { props } : {}) }]);
    const nodeId = r.results[0].nodeId as string;
    return { s: r.state, owner, nodeId, node: r.state.pages[page.id].nodes[nodeId] as InstanceNode };
  }

  it.each([
    ['media.map', ['map', 'directions', 'location', 'find us', 'OpenStreetMap', 'Google Maps']],
    ['media.embed', ['embed', 'booking', 'calendar', 'Calendly', 'Spotify', 'newsletter', 'iframe']],
    ['block.map', ['map', 'directions']],
    ['block.embed', ['embed', 'booking']]
  ] as const)('finds %s in Insert by the words authors search for', (componentId, words) => {
    for (const pack of ['foundation', 'foundation-alt'])
      expect(catalogueEntries(pack).some((e) => e.componentId === componentId)).toBe(true);
    for (const q of words)
      expect(
        searchCatalogue('foundation', q).map((e) => e.componentId),
        q
      ).toContain(componentId);
  });

  it('is placed with no place or content, so nothing is offered to visitors until the author adds their own', () => {
    expect(placed('media.map').node.props).toMatchObject({
      heading: 'Find us',
      provider: 'openstreetmap',
      address: '',
      latitude: '',
      longitude: '',
      title: ''
    });
    expect(placed('media.embed').node.props).toMatchObject({
      heading: 'Book a time',
      url: '',
      title: '',
      size: '16:9',
      height: 480,
      clickToLoad: true
    });
  });

  it('writes each frame into a site that shows one, and only then, before the code that imports it', () => {
    expect(usesMap(fresh()) || usesEmbed(fresh())).toBe(false);
    expect([...generateProject(fresh()).keys()].some((f) => /MapFrame|EmbedFrame|runtime\/(map|embed)\.js/.test(f))).toBe(false);
    const { s, node } = placed('media.map', OSM);
    expect(usesEmbed(s)).toBe(false);
    const clean = generateProject(s);
    expect(clean.get(`${RUNTIME_DIR}/${MAP_HELPER_FILE}`)).toBe(MAP_JS);
    expect(clean.get(`${RUNTIME_DIR}/${MAP_FRAME_FILE}`)).toBe(mapFrameSvelte(false));
    expect(clean.has(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`)).toBe(false);
    expect(generateProject(s, { instrument: true }).get(`${RUNTIME_DIR}/${MAP_FRAME_FILE}`)).toBe(mapFrameSvelte(true));
    const order = [...clean.keys()];
    expect(order.indexOf(`${RUNTIME_DIR}/${MAP_FRAME_FILE}`)).toBeLessThan(order.indexOf(defFile(s.components[node.definitionId])));
    const e = placed('block.embed', { url: BOOKING, title: 'Book' });
    const files = generateProject(e.s);
    expect(files.get(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`)).toBe(embedFrameSvelte(false));
    expect(files.get(`${RUNTIME_DIR}/${EMBED_HELPER_FILE}`)).toBe(embedJs());
    expect(generateProject(e.s, { instrument: true }).get(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`)).toBe(embedFrameSvelte(true));
  });

  it('keeps the place and content when the theme is switched', () => {
    const { s, owner, nodeId } = placed('media.map', { ...GOOGLE, title: 'Our studio' });
    const alt = applyOperations(s, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    const node = alt.pages[owner.id].nodes[nodeId] as InstanceNode;
    expect(alt.components[node.definitionId].provenance?.pack).toBe('foundation-alt');
    expect(node.props).toMatchObject({ ...GOOGLE, title: 'Our studio' });
    expect(usesMap(alt)).toBe(true);
  });

  it('counts a section’s heading in the outline, and a block’s none', () => {
    const map = placed('media.map', { ...OSM, heading: 'Visit the studio', headingLevel: 'h3' });
    expect(headingOutline(map.s, map.owner.id).some((h) => h.level === 3 && h.text === 'Visit the studio' && h.nodeId === map.nodeId)).toBe(
      true
    );
    const embed = placed('media.embed', { heading: 'Book a consultation' });
    expect(headingOutline(embed.s, embed.owner.id).some((h) => h.level === 2 && h.text === 'Book a consultation')).toBe(true);
  });

  it('shows the place’s address and title as page text only when the map can show it, and never the settings', () => {
    const { s, owner, nodeId } = placed('media.map', { ...GOOGLE, title: 'Our studio' });
    const text = pageText(s, contact(s));
    expect(text).toContain('Our studio');
    expect(text).toContain('12 Harbour Street');
    expect(text).not.toMatch(/google|openstreetmap/i);
    const none = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'address', value: '' }]).state;
    expect(pageText(none, contact(none))).not.toContain('Our studio');
  });

  it('reports a section with nothing to show, and says what fills it', () => {
    const map = placed('media.map');
    expect(emptySections(map.s, contact(map.s)).filter((e) => e.nodeId === map.nodeId)).toEqual([
      expect.objectContaining({ what: 'map', fix: 'Paste a link to the place from a map, or its latitude and longitude' })
    ]);
    const google = placed('media.map', { provider: 'google' });
    expect(emptySections(google.s, contact(google.s)).find((e) => e.nodeId === google.nodeId)?.fix).toBe(
      'Enter the address of the place, or paste a link to it from Google Maps'
    );
    const embed = placed('media.embed', { url: 'http://cal.com/x' });
    expect(emptySections(embed.s, contact(embed.s)).find((e) => e.nodeId === embed.nodeId)?.what).toBe('embedded content');
    for (const [id, props] of [
      ['media.map', OSM],
      ['media.embed', { url: BOOKING }]
    ] as const) {
      const ok = placed(id, props);
      expect(emptySections(ok.s, contact(ok.s)).some((e) => e.nodeId === ok.nodeId)).toBe(false);
    }
  });

  it('advises on a map that names no place, and on embedded content with no title or no usable address', () => {
    const codes = (s: ProjectState) =>
      validateState(s)
        .filter((d) => /^(MAP|EMBED)_/.test(d.code))
        .map((d) => [d.code, d.nodeId]);
    const badMap = placed('block.map', { provider: 'openstreetmap', address: 'Harbour Street' });
    expect(codes(badMap.s)).toEqual([['MAP_PLACE_UNSUPPORTED', badMap.nodeId]]);
    const untitled = placed('media.embed', { url: BOOKING });
    expect(validateState(untitled.s).find((d) => d.code === 'EMBED_TITLE_MISSING')).toMatchObject({
      nodeId: untitled.nodeId,
      message: expect.stringMatching(/has no title\..*“Content from cal\.com”/)
    });
    const unusable = placed('block.embed', { url: '<script src="https://x.example/w.js"></script>', title: 'Book' });
    expect(codes(unusable.s)).toEqual([['EMBED_URL_UNSUPPORTED', unusable.nodeId]]);
    for (const ok of [
      placed('media.map', OSM),
      placed('media.embed', { url: BOOKING, title: 'Book' }),
      placed('media.map'),
      placed('media.embed')
    ])
      expect(codes(ok.s)).toEqual([]);
  });

  it('gives Project health one finding for a map that shows nothing, never both an empty section and an unusable place (#4048)', () => {
    const findings = (s: ProjectState, nodeId: string) =>
      validateState(s)
        .filter((d) => d.nodeId === nodeId && (d.code === 'SECTION_EMPTY' || d.code.startsWith('MAP_')))
        .map((d) => d.code);
    for (const props of [
      {},
      { provider: 'openstreetmap', address: '12 Harbour Street' },
      { provider: 'openstreetmap', latitude: '51.4545' },
      { provider: 'openstreetmap', latitude: '91', longitude: '0' },
      { provider: 'google', address: 'https://maps.app.goo.gl/abc123' }
    ]) {
      const map = placed('media.map', props);
      // A blank map is an empty section; one whose settings fall short says which setting, and why.
      expect(findings(map.s, map.nodeId), JSON.stringify(props)).toEqual([
        Object.keys(props).length ? 'MAP_PLACE_UNSUPPORTED' : 'SECTION_EMPTY'
      ]);
      // The export notes still name every Map section that publishes without a map.
      expect(emptySections(map.s, contact(map.s)).some((e) => e.nodeId === map.nodeId && e.what === 'map')).toBe(true);
    }
  });

  it('writes the place and a directions link into the page’s Markdown, and no embedded address', () => {
    const map = placed('media.map', { ...GOOGLE, heading: 'Find us' });
    const on = applyOperations(map.s, [{ type: 'site.update', markdownMirrors: true }]).state;
    const md = generateProject(on).get('static/contact/index.html.md')!;
    expect(md).toContain('## Find us');
    expect(md).toContain('12 Harbour Street, Bristol BS1 4RN');
    expect(md).toContain(`[Get directions](${mapDirectionsUrl(readMap(GOOGLE)!)})`);
    const embed = placed('media.embed', { heading: 'Book a consultation', url: BOOKING, title: 'Book' });
    const embedMd = generateProject(applyOperations(embed.s, [{ type: 'site.update', markdownMirrors: true }]).state).get(
      'static/contact/index.html.md'
    )!;
    expect(embedMd).toContain('## Book a consultation');
    expect(embedMd).not.toContain('cal.com');
  });

  it('writes a compact map’s place before its caption, with the directions link in the page’s language', () => {
    const block = placed('block.map', { ...GOOGLE, caption: 'Parking behind the building' });
    const fr = applyOperations(block.s, [
      { type: 'site.update', markdownMirrors: true },
      { type: 'page.update', pageId: block.owner.id, language: 'fr' }
    ]).state;
    const md = generateProject(fr).get('static/contact/index.html.md')!;
    expect(md).toContain(`[Itinéraire](${mapDirectionsUrl(readMap(GOOGLE)!)})`);
    expect(md.indexOf('12 Harbour Street')).toBeLessThan(md.indexOf('Parking behind the building'));
    expect(md.indexOf('Itinéraire')).toBeLessThan(md.indexOf('Parking behind the building'));
  });

  it('leaves the caption of a compact map or embed that shows nothing out of the markdown mirror (#4676)', () => {
    for (const [id, props] of [
      ['block.map', {}],
      ['block.embed', {}],
      ['block.embed', { url: 'http://cal.com/harbour-studio/consultation' }]
    ] as const) {
      const block = placed(id, { ...props, caption: 'Hidden words' });
      const md = generateProject(applyOperations(block.s, [{ type: 'site.update', markdownMirrors: true }]).state).get(
        'static/contact/index.html.md'
      )!;
      expect(md, id).not.toContain('Hidden words');
    }
    const shown = placed('block.map', { ...GOOGLE, caption: 'Shown words' });
    const md = generateProject(applyOperations(shown.s, [{ type: 'site.update', markdownMirrors: true }]).state).get(
      'static/contact/index.html.md'
    )!;
    expect(md).toContain('Shown words');
  });

  it('has worked examples that ask the author for their own place and booking page', () => {
    const examples = getTheme('foundation').aiProfile!.examples!;
    for (const id of ['media.map', 'media.embed']) {
      const example = examples.find((e) => e.componentId === id)!;
      expect(example, id).toBeDefined();
      expect(JSON.stringify(example)).not.toMatch(/https?:|\d+\.\d{3}/);
      expect(example.description).toMatch(/ask for (them|it), never make (them|one) up/);
    }
  });

  it.each(['media.map', 'media.embed', 'block.map', 'block.embed'])(
    '%s passes the code checks a developer’s copy of it would face',
    async (id) => {
      const def = catalogueComponent('foundation', id)!;
      expect((await checkSvelteSource(def.source!)).filter((p) => p.severity === 'error')).toEqual([]);
    }
  );
});

describe('what the inspector says at a map’s and an embed’s fields', () => {
  it('says what an empty map’s place fields take, typed or pasted, and nothing more of an empty embed (#4048)', () => {
    for (const props of [{}, { provider: 'openstreetmap' }]) {
      const notes = mapFieldNotes(props);
      expect(notes.address?.hint).toMatch(/Paste a link to the place from Google Maps or OpenStreetMap, or a map’s embed code/);
      expect(notes.latitude?.hint).toMatch(/“latitude, longitude” pair, such as 51\.4545, -2\.5879/);
      expect(Object.values(notes).some((n) => n?.error)).toBe(false);
    }
    expect(mapFieldNotes({ provider: 'google' }).address?.hint).toMatch(/^Type the address, or paste a link/);
    expect(embedFieldNotes({ url: '  ', title: '' })).toEqual({});
  });

  it('says plainly what an OpenStreetMap map with only an address needs, and offers Google Maps only when that alone shows it (#4048)', () => {
    const addressOnly = { provider: 'openstreetmap', address: '12 Harbour Street' };
    expect(mapFieldNotes(addressOnly).latitude?.error).toMatch(
      /can’t find a place from an address alone: it needs the latitude and longitude\. Paste a link to the place or a “latitude, longitude” pair into Address, or choose Google Maps under Map from/
    );
    expect(showsWithGoogle(addressOnly)).toBe(true);
    expect(showsWithGoogle({ address: '12 Harbour Street' })).toBe(true);
    // Settings that show already, that Google can't read either, or that are already Google's are left alone.
    for (const props of [
      OSM,
      GOOGLE,
      {},
      { provider: 'openstreetmap', address: '12 Harbour Street', latitude: '51.4545' },
      { provider: 'openstreetmap', address: 'https://maps.app.goo.gl/abc123' },
      { provider: 'openstreetmap', latitude: '91', longitude: '0' }
    ])
      expect(showsWithGoogle(props), JSON.stringify(props)).toBe(false);
  });

  it('says which map setting keeps the map from showing, and where a map loads from', () => {
    expect(mapFieldNotes({ provider: 'openstreetmap', latitude: '91', longitude: '0' }).latitude?.error).toMatch(
      /between -85\.05 and 85\.05.*Visitors see no map until then/
    );
    expect(mapFieldNotes(GOOGLE).provider?.hint).toMatch(
      /from Google Maps only when they press Show map, in Preview or on your published site\. Edit never loads it\. The directions link works without it\./
    );
  });

  it('says why a paste can’t be shown, where content loads from, and asks for a title', () => {
    expect(embedFieldNotes({ url: 'http://cal.com/x' }).url?.error).toMatch(/secure connection.*Visitors see nothing here until then/);
    expect(checkEmbedUrl('<iframe srcdoc="x"></iframe>')).toMatchObject({
      status: 'unsupported',
      message: expect.stringMatching(/Paste the address of the content instead/)
    });
    const notes = embedFieldNotes({ url: BOOKING, title: '' });
    expect(notes.url?.hint).toMatch(/from cal\.com only when they press Show\. The editor never loads it/);
    expect(notes.title?.error).toMatch(/Add a title/);
    expect(embedFieldNotes({ url: BOOKING, title: 'Book', clickToLoad: false }).url?.hint).toMatch(/as the page opens/);
    // A Spotify page that has no embed says what to paste instead.
    expect(embedFieldNotes({ url: 'https://open.spotify.com/search/jazz' }).url?.error).toMatch(
      /Spotify only shows its content in other sites through its embed code.*Share, then Embed.*Visitors see nothing here until then/
    );
    expect(embedFieldNotes({ url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', title: 'Song' })).toEqual({
      url: { hint: expect.stringMatching(/^Content from open\.spotify\.com\./) }
    });
    // A title of invisible characters says nothing, so it is no title.
    expect(embedFieldNotes({ url: BOOKING, title: '\u200b \ufeff' }).title?.error).toMatch(/Add a title/);
  });
});
