/**
 * The WordPress site a new project starts from on Welcome (#3698): a file Import reads as a WordPress site, with the
 * site's own name from its export to suggest for the project.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { wordpressStart, wxrSiteName } from '../../src/main/wordpress-start';
import { zipDirectory } from '../../src/main/zip';

const WXR = readFileSync(join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml'), 'utf8');
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-wp-start-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('wxrSiteName', () => {
  it('reads the channel’s own title, never a post’s', () => {
    expect(wxrSiteName(WXR)).toBe('Riverside Bakery');
    expect(wxrSiteName('<rss><channel><item><title>A post</title></item></channel></rss>')).toBeNull();
    expect(wxrSiteName('<rss><channel><description>x</description></channel></rss>')).toBeNull();
    expect(wxrSiteName('<rss><title>Not a channel</title></rss>')).toBeNull();
    // An item with attributes ends the channel's own part too; a title in a comment names nothing.
    expect(wxrSiteName('<channel><item id="1"><title>A post</title></item></channel>')).toBeNull();
    expect(wxrSiteName('<channel><!-- <title>Old Name</title> --><title>New Name</title>')).toBe('New Name');
    expect(wxrSiteName('<channel><title><![CDATA[Studio <!-- archive --> East]]></title>')).toBe('Studio <!-- archive --> East');
    expect(wxrSiteName('<channel><title><![CDATA[Studio <item> East]]></title><item><title>A post</title></item>')).toBe(
      'Studio <item> East'
    );
  });

  it('reads CDATA and entities, folds space and stops at a name’s length', () => {
    expect(wxrSiteName('<channel><title><![CDATA[Fish & Chips <Co>]]></title>')).toBe('Fish & Chips <Co>');
    expect(wxrSiteName('<channel>\n<title>Caf&#233; &amp; Bar &#x2014; &quot;Sea&quot; &bogus;</title>')).toBe(
      'Café & Bar — "Sea" &bogus;'
    );
    expect(wxrSiteName('<channel><title>  Two\n\tlines  </title>')).toBe('Two lines');
    expect(wxrSiteName('<channel><title>   </title>')).toBeNull();
    expect(wxrSiteName(`<channel><title>${'a'.repeat(200)}</title>`)).toBe('a'.repeat(80));
    // Cut by characters, never through one.
    expect(wxrSiteName(`<channel><title>${'a'.repeat(79)}🌸🌸</title>`)).toBe(`${'a'.repeat(79)}🌸`);
  });
});

describe('wordpressStart', () => {
  it('takes a WordPress export, in UTF-8 or UTF-16, and nothing else', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'export.xml'), WXR);
    expect(await wordpressStart(join(dir, 'export.xml'))).toEqual({
      path: join(dir, 'export.xml'),
      file: 'export.xml',
      siteName: 'Riverside Bakery'
    });
    writeFileSync(join(dir, 'utf16.xml'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(WXR, 'utf16le')]));
    expect((await wordpressStart(join(dir, 'utf16.xml')))?.siteName).toBe('Riverside Bakery');
    const be = Buffer.from(WXR, 'utf16le');
    for (let i = 0; i + 1 < be.length; i += 2) [be[i], be[i + 1]] = [be[i + 1], be[i]];
    writeFileSync(join(dir, 'utf16be.xml'), Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
    expect((await wordpressStart(join(dir, 'utf16be.xml')))?.siteName).toBe('Riverside Bakery');
    writeFileSync(join(dir, 'feed.xml'), '<?xml version="1.0"?><rss><channel><title>News</title></channel></rss>');
    expect(await wordpressStart(join(dir, 'feed.xml'))).toBeNull();
    expect(await wordpressStart(dir)).toBeNull();
    await expect(wordpressStart(join(dir, 'gone.xml'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('takes a Duplicator backup of the site, as Import does (#3704), its name left to the import', async () => {
    const { duplicatorZip } = await import('./duplicator-fixture');
    const file = join(tmp(), 'riverside_archive.zip');
    writeFileSync(file, await duplicatorZip());
    expect(await wordpressStart(file)).toEqual({ path: file, file: 'riverside_archive.zip', siteName: null });
  });

  it('takes an export packed in a ZIP file with its uploads, as Import does (#3702), named from the export inside', async () => {
    const dir = tmp();
    const site = join(dir, 'site', 'riverside');
    mkdirSync(join(site, 'uploads', '2024', '01'), { recursive: true });
    writeFileSync(join(site, 'riverside.WordPress.xml'), WXR);
    writeFileSync(join(site, 'uploads', '2024', '01', 'loaf.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const zip = join(dir, 'riverside-backup.zip');
    await zipDirectory(join(dir, 'site'), zip);
    expect(await wordpressStart(zip)).toEqual({ path: zip, file: 'riverside-backup.zip', siteName: 'Riverside Bakery' });
    // A ZIP file of anything else is no WordPress site.
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'notes.txt'), 'hello');
    await zipDirectory(join(dir, 'other'), join(dir, 'notes.zip'));
    expect(await wordpressStart(join(dir, 'notes.zip'))).toBeNull();
  });
});
