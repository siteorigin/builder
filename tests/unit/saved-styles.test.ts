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
import {
  findSavedStyle,
  listSavedStyles,
  removeSavedStyle,
  renameSavedStyle,
  saveStyle,
  savedStyleName
} from '../../src/main/saved-styles';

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
    expect((await findSavedStyle(root, coast.style.id))?.styles.overrides['color.brand']).toBe('#222222');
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

  it('keeps names within the library’s limit', () => {
    expect(savedStyleName('x'.repeat(80))).toHaveLength(60);
    expect(savedStyleName(' \n ')).toBeNull();
    expect(savedStyleName(5)).toBeNull();
  });
});
