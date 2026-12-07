/**
 * A backup of a whole WordPress network (#3710): its sites as a backup lists them, offered by name and address and
 * taken from the import reader only as a list it could have made, each site's tables named as WordPress names them, and
 * each site's pictures found only among its own uploads, never another site's at the same path.
 */
import { describe, expect, it } from 'vitest';
import { blogId, blogPrefix, isOfferedSites, offeredSite, siteAddress } from '../../src/main/posts-import/network';
import { BACKUP_WORDING, networkScoped, type PictureLookup } from '../../src/main/posts-import/pictures';
import type { NetworkPlace } from '../../src/main/posts-import/wordpress-site';

describe('a WordPress network’s sites, as a backup lists them (#3710)', () => {
  it('takes a blog ID only as the positive whole number it is', () => {
    expect([1, '2', ' 7 ', '007', 12345678].map(blogId)).toEqual(['1', '2', '7', '7', '12345678']);
    for (const v of [0, '0', '000', -1, 1.5, '1e3', '', 'two', null, undefined, {}, Number.MAX_SAFE_INTEGER + 2, '1234567890123456789'])
      expect(blogId(v), String(v)).toBeNull();
  });

  it('names each site’s tables as WordPress does, the first site’s with the network’s own prefix', () => {
    expect(blogPrefix('wp_', '1')).toBe('wp_');
    expect(blogPrefix('wp_', '2')).toBe('wp_2_');
    expect(blogPrefix('SERVMASK_PREFIX_', '14')).toBe('SERVMASK_PREFIX_14_');
  });

  it('offers a site by its name as the site shows it, and its first web address, with nothing else of either', () => {
    expect(
      offeredSite(
        '2',
        'Bread &amp; Butter\n\u0007 Co',
        ['javascript:alert(1)', 'https://user:pw@x.example/', 'https://network.example/kitchen/?p=1#top', 'https://other.example'],
        false
      )
    ).toEqual({ id: '2', name: 'Bread & Butter Co', address: 'https://network.example/kitchen' });
    expect(offeredSite('1', 7, [undefined, 'ftp://network.example', 'https://network.example/'], true)).toEqual({
      id: '1',
      name: '',
      address: 'https://network.example',
      main: true
    });
    expect(offeredSite('3', 'x', [], false)).toEqual({ id: '3', name: 'x', address: '' });
    expect([...offeredSite('3', '🍞'.repeat(5000), [], false).name]).toHaveLength(200);
    expect(siteAddress(`https://network.example/${'a'.repeat(3000)}`)).toBeUndefined();
    // Too long once written as an address, though not as given.
    expect(siteAddress(`https://network.example/${'é'.repeat(700)}`)).toBeUndefined();
  });

  it('takes the sites the import reader offers only as a list it could have made', () => {
    const ok = [
      { id: '1', name: 'Riverside Bakery', address: 'https://network.example', main: true },
      { id: '2', name: '', address: '' }
    ];
    expect(isOfferedSites(ok, 10)).toBe(true);
    expect(isOfferedSites(ok, 1)).toBe(false);
    for (const bad of [
      [],
      [ok[0], ok[0]],
      [{ id: '01', name: '', address: '' }],
      [{ id: '1', name: 1, address: '' }],
      [{ id: '1', name: '', address: '', main: false }],
      [{ id: '1', name: 'x'.repeat(401), address: '' }],
      [{ id: '1', name: '', address: 'https://user:pw@network.example' }],
      [{ id: '1', name: '', address: 'https://network.example/?p=1' }],
      [{ id: '1', name: '', address: 'https://network.example/' }],
      [{ id: '1', name: '', address: 'javascript:alert(1)' }],
      [null],
      'sites',
      null
    ]) {
      expect(isOfferedSites(bad, 10), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('a network site’s pictures, among every site’s in a backup (#3710)', () => {
  const paths = [
    'uploads/a.jpg',
    'uploads/sites/2/a.jpg',
    'uploads/sites/3/a.jpg',
    'uploads/sites',
    'blogs.dir/1/files/a.jpg',
    'blogs.dir/2/files/a.jpg',
    'blogs.dir/3/files/a.jpg',
    'themes/bakery/a.jpg',
    'media/sites/2/a.jpg',
    'media/sites/03/a.jpg'
  ];
  /** Which of `paths` (under `content`) site `place` may take: every path is in the backup. */
  async function taken(place: NetworkPlace, content: string[]): Promise<string[]> {
    const lookup: PictureLookup = {
      ...BACKUP_WORDING,
      origin: { kind: 'zip', place: BACKUP_WORDING.place, file: '/backup.zip', stamp: '1', prefix: '' },
      find: async (segments) => ({ path: segments.join('/') })
    };
    const scoped = networkScoped(lookup, place, content);
    const found = await Promise.all(paths.map((p) => scoped.find([...content, ...p.split('/')], 1024)));
    return found.flatMap((f) => (f ? [f.path.split('/').slice(content.length).join('/')] : []));
  }

  it('takes a site’s own uploads and nothing of another site’s, wherever the backup keeps its wp-content', async () => {
    for (const content of [[], ['wp-content']]) {
      expect(await taken({ id: '2', main: false }, content), JSON.stringify(content)).toEqual([
        'uploads/sites/2/a.jpg',
        'blogs.dir/2/files/a.jpg',
        'themes/bakery/a.jpg',
        'media/sites/2/a.jpg'
      ]);
      expect(await taken({ id: '1', main: true }, content), JSON.stringify(content)).toEqual([
        'uploads/a.jpg',
        'uploads/sites',
        'blogs.dir/1/files/a.jpg',
        'themes/bakery/a.jpg'
      ]);
    }
    // A network whose main site is not its first: the first is a site like any other, and the main site keeps the
    // uploads it had as a site of its own as well as the network's.
    expect(await taken({ id: '1', main: false }, [])).toEqual(['blogs.dir/1/files/a.jpg', 'themes/bakery/a.jpg']);
    expect(await taken({ id: '2', main: true }, ['wp-content'])).toEqual([
      'uploads/a.jpg',
      'uploads/sites/2/a.jpg',
      'uploads/sites',
      'blogs.dir/2/files/a.jpg',
      'themes/bakery/a.jpg',
      'media/sites/2/a.jpg'
    ]);
  });

  it('tells a folder’s marks apart without regard to case only for a folder beside a dump, never a backup’s exact members (#4438)', async () => {
    const lookup: PictureLookup = {
      ...BACKUP_WORDING,
      origin: { kind: 'zip', place: BACKUP_WORDING.place, file: '/backup.zip', stamp: '1', prefix: '' },
      find: async (segments) => ({ path: segments.join('/') })
    };
    const site = { id: '2', main: false };
    const folder = networkScoped(networkScoped(lookup, site, [], true), site, ['wp-content'], true);
    for (const path of ['WP-Content/Uploads/a.jpg', 'Uploads/a.jpg', 'uploads/Sites/3/a.jpg'])
      expect(await folder.find(path.split('/'), 1024), path).toBeNull();
    expect(await folder.find('uploads/SITES/2/a.jpg'.split('/'), 1024)).toEqual({ path: 'uploads/SITES/2/a.jpg' });
    // A backup's member is the one its exact name names.
    const backup = networkScoped(lookup, site, ['wp-content']);
    expect(await backup.find('wp-content/Uploads/a.jpg'.split('/'), 1024)).toEqual({ path: 'wp-content/Uploads/a.jpg' });
    expect(await networkScoped(lookup, { id: '1', main: true }, []).find('uploads/Sites/2/a.jpg'.split('/'), 1024)).toEqual({
      path: 'uploads/Sites/2/a.jpg'
    });
  });

  it('looks up a file outside the site’s wp-content as before, unless it is marked as another site’s, and scopes every look', async () => {
    const asked: string[] = [];
    const lookup: PictureLookup = {
      ...BACKUP_WORDING,
      origin: { kind: 'zip', place: BACKUP_WORDING.place, file: '/backup.zip', stamp: '1', prefix: '' },
      find: async (segments) => ({ path: segments.join('/') }),
      oversize: async (segments) => (asked.push(`oversize ${segments.join('/')}`), 1),
      unreadable: async (segments) => (asked.push(`unreadable ${segments.join('/')}`), 'locked')
    };
    const scoped = networkScoped(lookup, { id: '2', main: false }, ['wp-content']);
    expect(await scoped.find(['files', '2019', 'a.jpg'], 1024)).toEqual({ path: 'files/2019/a.jpg' });
    expect(await scoped.find(['files', 'uploads', 'sites', '3', 'a.jpg'], 1024)).toBeNull();
    expect(await scoped.oversize!(['wp-content', 'uploads', '2019', 'a.jpg'], 1024)).toBeNull();
    expect(await scoped.unreadable!(['wp-content', 'uploads', 'sites', '3', 'a.jpg'])).toBeNull();
    expect(await scoped.oversize!(['wp-content', 'uploads', 'sites', '2', 'a.jpg'], 1024)).toBe(1);
    expect(asked).toEqual(['oversize wp-content/uploads/sites/2/a.jpg']);
    expect(networkScoped({ ...lookup, oversize: undefined, unreadable: undefined }, { id: '2', main: false }, []).oversize).toBeUndefined();
  });
});
