/**
 * The personal style library on disk (#5312, src/main/saved-styles.ts): one file a saved style in its own folder,
 * listed by name with damaged files left out, saved again by name, renamed and removed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { captureStylePreset } from '@engine/style-preset';
import type { SavedSiteStyle } from '@shared/style-preset';
import {
  findSavedStyle,
  listSavedStyles,
  removeSavedStyle,
  renameSavedStyle,
  saveColorScheme,
  saveStyle,
  savedStyleName,
  updateColorScheme
} from '../../src/main/saved-styles';
import { captureColorScheme } from '@engine/own-color-scheme';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'saved-styles-lib-'));
  dirs.push(d);
  return d;
};
const styles = captureStylePreset(
  applyOperations(createStarterState('business', 'Coast', false), [
    { type: 'token.set', tokenId: 'color.brand', value: '#0a7a8f' },
    { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' }
  ]).state
);
const theme = { id: 'foundation', name: 'Foundation' };

describe('the personal style library', () => {
  it('saves, lists by name, replaces a saved style of the same name, renames and removes', async () => {
    const root = join(tmp(), 'saved-styles');
    expect(await listSavedStyles(root)).toEqual([]);
    const coast = await saveStyle(root, { name: '  Coast   brand ', styles, from: 'Coast', theme });
    expect(coast.replaced).toBe(false);
    expect(coast.style.name).toBe('Coast brand');
    const alpine = await saveStyle(root, { name: 'Alpine', styles, theme });
    expect((await listSavedStyles(root)).map((s) => s.name)).toEqual(['Alpine', 'Coast brand']);
    expect(await findSavedStyle(root, coast.style.id)).toEqual(coast.style);

    const other = { ...styles, overrides: { 'color.brand': '#222222' } };
    const again = await saveStyle(root, { name: 'coast BRAND', styles: other, theme });
    expect(again).toMatchObject({ replaced: true, style: { id: coast.style.id, name: 'coast BRAND' } });
    expect(((await findSavedStyle(root, coast.style.id)) as SavedSiteStyle | null)?.styles.overrides['color.brand']).toBe('#222222');
    expect(await listSavedStyles(root)).toHaveLength(2);

    expect(await renameSavedStyle(root, alpine.style.id, 'Coast Brand')).toBe('taken');
    expect(await renameSavedStyle(root, alpine.style.id, 'Peaks')).toBe('renamed');
    expect((await findSavedStyle(root, alpine.style.id))?.name).toBe('Peaks');
    expect(await renameSavedStyle(root, 'ss_missing12345', 'X')).toBe('gone');

    expect(await removeSavedStyle(root, alpine.style.id)).toBe('removed');
    expect(await removeSavedStyle(root, alpine.style.id)).toBe('gone');
    expect((await listSavedStyles(root)).map((s) => s.name)).toEqual(['coast BRAND']);
  });

  it('leaves damaged files, linked files and other names out of the list, and never reads outside its folder', async () => {
    const dir = tmp();
    const root = join(dir, 'saved-styles');
    const good = await saveStyle(root, { name: 'Good', styles, theme });
    writeFileSync(join(root, 'ss_damaged12345.json'), '{ not json');
    writeFileSync(join(root, 'ss_wrongid12345.json'), JSON.stringify({ ...good.style, id: 'ss_another12345' }));
    writeFileSync(join(root, 'notes.json'), JSON.stringify(good.style));
    writeFileSync(join(dir, 'outside.json'), JSON.stringify({ ...good.style, id: 'ss_linked123456' }));
    symlinkSync(join(dir, 'outside.json'), join(root, 'ss_linked123456.json'));
    expect((await listSavedStyles(root)).map((s) => s.id)).toEqual([good.style.id]);
    expect(await findSavedStyle(root, '../outside')).toBeNull();
    await expect(saveStyle(root, { name: '   ', styles, theme })).rejects.toThrow(/name/);
    expect(readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('adds, lists, updates by ID, renames and removes a color scheme beside saved styles, one set of names for both (#5601)', async () => {
    const root = join(tmp(), 'saved-styles');
    const colors = captureColorScheme(
      applyOperations(createStarterState('business', 'Coast', false), [{ type: 'token.set', tokenId: 'color.brand', value: '#0a7a8f' }])
        .state
    );
    const site = await saveStyle(root, { name: 'Coast', styles, theme });
    expect(await saveColorScheme(root, { name: 'coast', colors, theme })).toBe('taken');
    const scheme = await saveColorScheme(root, { name: 'Coast colors', colors, from: 'Coast', theme });
    if (scheme === 'taken') throw new Error('taken');
    expect(scheme).toMatchObject({ kind: 'scheme', name: 'Coast colors', from: 'Coast', theme });
    expect(await saveColorScheme(root, { name: 'COAST COLORS', colors, theme })).toBe('taken');
    // Saved styles never replace a color scheme of the same name.
    await expect(saveStyle(root, { name: 'Coast Colors', styles, theme })).rejects.toThrow(/color scheme/);
    expect((await listSavedStyles(root)).map((s) => s.name)).toEqual(['Coast', 'Coast colors']);
    expect(await findSavedStyle(root, scheme.id)).toEqual(scheme);

    const blue = { ...colors, 'color.brand': '#1f4e79' };
    const updated = await updateColorScheme(root, scheme.id, { colors: blue, theme });
    expect(updated).toMatchObject({ id: scheme.id, name: 'Coast colors', from: 'Coast' });
    expect((updated as { colors: unknown }).colors).toEqual(blue);
    expect(await findSavedStyle(root, scheme.id)).toEqual(updated);
    // Only a color scheme of the same theme is updated: saved styles, another theme's scheme and a missing one are not.
    expect(await updateColorScheme(root, site.style.id, { colors: blue, theme })).toBe('gone');
    expect(await updateColorScheme(root, scheme.id, { colors, theme: { id: 'other', name: 'Other' } })).toBe('gone');
    expect(await updateColorScheme(root, 'ss_missing12345', { colors, theme })).toBe('gone');

    expect(await renameSavedStyle(root, scheme.id, 'coast')).toBe('taken');
    expect(await renameSavedStyle(root, scheme.id, 'Harbour')).toBe('renamed');
    expect((await findSavedStyle(root, scheme.id))?.name).toBe('Harbour');
    expect(await removeSavedStyle(root, scheme.id)).toBe('removed');
    expect((await listSavedStyles(root)).map((s) => s.name)).toEqual(['Coast']);
  });

  it('leaves out a color scheme file whose colors are damaged, or an entry of a kind it doesn’t know', async () => {
    const root = join(tmp(), 'saved-styles');
    const scheme = await saveColorScheme(root, { name: 'Coast', colors: { 'color.brand': '#0a7a8f' }, theme });
    if (scheme === 'taken') throw new Error('taken');
    writeFileSync(join(root, 'ss_badcolors1234.json'), JSON.stringify({ ...scheme, id: 'ss_badcolors1234', colors: { brand: '#000' } }));
    writeFileSync(join(root, 'ss_nocolors12345.json'), JSON.stringify({ ...scheme, id: 'ss_nocolors12345', colors: {} }));
    writeFileSync(join(root, 'ss_otherkind1234.json'), JSON.stringify({ ...scheme, id: 'ss_otherkind1234', kind: 'palette', styles }));
    expect((await listSavedStyles(root)).map((s) => s.id)).toEqual([scheme.id]);
  });

  it('keeps names within the library’s limit', () => {
    expect(savedStyleName('x'.repeat(80))).toHaveLength(60);
    expect(savedStyleName(' \n ')).toBeNull();
    expect(savedStyleName(5)).toBeNull();
  });
});
