// The icon catalogue (#1915): the platform marks a site's footer needs, every drawing something the generated site's
// Icon component can draw, the picker's groups and search over all of it, and refusals that stay short.
import { describe, expect, it } from 'vitest';
import { ICON_NAMES } from '@shared/icon-names';
import { ICONS } from '@shared/icons';
import { closeIcons, unknownIconMessage } from '@shared/icon-suggest';
import { iconSvelte } from '@generator/runtime-files';
import { ICON_GROUPS, ICON_ORDER, iconName, searchIcons } from '../../src/renderer/src/lib/icon-search';

const PLATFORMS = [
  'instagram',
  'facebook',
  'linkedin',
  'youtube',
  'github',
  'x-twitter',
  'tiktok',
  'bluesky',
  'threads',
  'mastodon',
  'discord',
  'whatsapp',
  'pinterest',
  'spotify',
  'apple-podcasts',
  'substack',
  'vimeo',
  'dribbble',
  'behance',
  'telegram',
  'rss'
];

describe('icon catalogue', () => {
  it('checks and suggests exactly the available drawings, in catalogue order', () => {
    expect([...ICON_NAMES]).toEqual(Object.keys(ICONS));
  });

  it('has a mark for every platform the issue names, and keeps X the brand apart from x the cross', () => {
    for (const k of PLATFORMS) {
      expect(Object.hasOwn(ICONS, k), k).toBe(true);
      expect(ICONS[k].length, k).toBeGreaterThan(0);
    }
    // Every mark is its own drawing, not another's copied under a new name.
    expect(new Set(PLATFORMS.map((k) => JSON.stringify(ICONS[k]))).size).toBe(PLATFORMS.length);
    expect(ICONS.x).not.toEqual(ICONS['x-twitter']);
    expect(Object.keys(ICONS).length).toBeGreaterThan(250);
  });

  it('draws the brand marks filled in the current colour, inside the outline icons’ live area', () => {
    for (const k of PLATFORMS) {
      for (const [, attrs] of ICONS[k]) {
        expect(attrs.fill, k).toBe('currentColor');
        expect(attrs.stroke, k).toBe('none');
        expect(attrs.transform, k).toMatch(/^translate\(2 2\) scale\(0\.83/);
      }
    }
  });

  it('uses only elements the generated site’s Icon component draws', () => {
    const drawn = new Set([...iconSvelte().matchAll(/tag === '([a-z]+)'/g)].map((m) => m[1]));
    const used = new Set(Object.values(ICONS).flatMap((nodes) => nodes.map(([tag]) => tag)));
    expect(used.has('polygon')).toBe(true);
    for (const tag of used) {
      expect(drawn.has(tag), tag).toBe(true);
      // The branch draws the element with the drawing's own attributes, not an empty one.
      expect(iconSvelte()).toMatch(new RegExp(`tag === '${tag}'\\}<${tag}\\s+\\{\\.\\.\\.attrs\\}`));
    }
  });

  it('gives each drawing only the attributes an SVG shape takes, as plain values', () => {
    for (const [k, nodes] of Object.entries(ICONS))
      for (const [, attrs] of nodes)
        for (const [name, v] of Object.entries(attrs)) {
          expect(name, k).toMatch(/^[a-z][a-z-]*[a-z0-9]?$/);
          expect(['string', 'number'], k).toContain(typeof v);
        }
    // Each shape has the geometry it is drawn from.
    const needs: Record<string, string[]> = {
      path: ['d'],
      polygon: ['points'],
      polyline: ['points'],
      circle: ['r'],
      ellipse: ['rx', 'ry'],
      line: ['x1', 'x2', 'y1', 'y2'],
      rect: ['width', 'height']
    };
    for (const [k, nodes] of Object.entries(ICONS))
      for (const [tag, attrs] of nodes) for (const a of needs[tag] ?? []) expect(attrs[a], `${k} ${tag} ${a}`).toBeTruthy();
  });
});

describe('icon picker search', () => {
  it('lists every icon in exactly one group', () => {
    expect([...ICON_ORDER].sort()).toEqual(Object.keys(ICONS).sort());
    expect(new Set(ICON_ORDER).size).toBe(ICON_ORDER.length);
    expect(ICON_GROUPS.some((g) => g.name === 'More')).toBe(false);
  });

  it('gives no two icons the same name', () => {
    const names = ICON_ORDER.map((k) => iconName(k).toLowerCase());
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('finds a platform by its name first, with its proper spelling', () => {
    expect(searchIcons('tiktok')[0]).toBe('tiktok');
    expect(searchIcons('map')[0]).toBe('map');
    expect(searchIcons('arrow left')).toEqual(['arrow-left']);
    expect(searchIcons('Apple Podcasts')[0]).toBe('apple-podcasts');
    expect(searchIcons('whatsapp')[0]).toBe('whatsapp');
    expect(iconName('tiktok')).toBe('TikTok');
    expect(searchIcons('social')).toEqual(expect.arrayContaining(PLATFORMS));
  });

  it('finds icons by what a business does', () => {
    expect(searchIcons('plumber')).toContain('wrench');
    expect(searchIcons('solicitor')).toEqual(expect.arrayContaining(['scale', 'gavel']));
    expect(searchIcons('salon')).toContain('scissors');
    expect(searchIcons('podcast')).toEqual(expect.arrayContaining(['mic', 'apple-podcasts']));
    expect(searchIcons('vet')).toContain('paw-print');
  });

  it('finds an icon by either spelling of a word', () => {
    for (const word of ['defense', 'defence']) expect(searchIcons(word)).toContain('shield');
    for (const word of ['license', 'licence']) expect(searchIcons(word)).toContain('id-card');
    for (const word of ['call center', 'call centre']) expect(searchIcons(word)).toContain('headset');
  });

  it('finds an icon from the symbol it draws', () => {
    expect(searchIcons('$')).toEqual(['dollar-sign']);
    expect(searchIcons('£')).toEqual(['pound-sterling']);
    expect(searchIcons('?')).toEqual(['circle-question-mark']);
    expect(searchIcons('@')[0]).toBe('at-sign');
    expect(searchIcons('❤️')).toEqual(['heart']);
  });

  it('keeps a search by name narrow', () => {
    const arrows = searchIcons('arrow');
    expect(arrows.length).toBeGreaterThan(0);
    expect(arrows.length).toBeLessThan(10);
    expect(arrows).toEqual(expect.arrayContaining(['arrow-right', 'arrow-left', 'arrow-up', 'arrow-down', 'arrow-up-right']));
  });
});

describe('unknown icon refusal', () => {
  it('names close icons rather than the whole catalogue', () => {
    const msg = unknownIconMessage('phone-ringing');
    expect(msg).toMatch(/^"phone-ringing" is not an available icon\. Close names: phone/);
    expect(msg).toContain('read_project with sections ["icons"]');
    expect(msg.length).toBeLessThan(300);
    expect(closeIcons('instagram-logo')).toContain('instagram');
    expect(closeIcons('blue-sky')).toContain('bluesky');
    // A short word counts only whole: "tv" finds the TV, and "set" is no reason to offer it Settings first.
    expect(closeIcons('tv-set')[0]).toBe('tv');
  });

  it('falls back to common icons when nothing is close', () => {
    expect(unknownIconMessage('flux-capacitor')).toMatch(/Icons include sparkles/);
    expect(unknownIconMessage(3)).toMatch(/^expected an icon name, such as sparkles.*sections \["icons"\]/);
    expect(unknownIconMessage('flux-capacitor').length).toBeLessThan(300);
  });
});
