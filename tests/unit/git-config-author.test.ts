/**
 * Who publishes to a Git repository (#2662): the name and email suggested from the user's own Git settings, and the
 * rules an author's name and address are held to before a commit names them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitConfigAuthor, userFromConfig } from '../../src/main/git-config-author';
import { authorEmailProblem, authorNameProblem, checkedAuthor } from '@shared/git-publish';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'so-git-config-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the author suggested from Git settings', () => {
  it('reads user.name and user.email from the [user] section alone, as Git writes its values', () => {
    const text = [
      '# Global settings',
      '[core]',
      '\tname = Not this one',
      '[user "work"]',
      '\temail = not-this@example.com',
      '[User]',
      '\tName = "Jane  Citizen" ; a comment',
      '\temail = jane@example.com # another',
      '[alias]',
      '\temail = nope@example.com'
    ].join('\n');
    expect(userFromConfig(text)).toEqual({ name: 'Jane  Citizen', email: 'jane@example.com' });
    expect(userFromConfig('[user] email = inline@example.com\r\n')).toEqual({ email: 'inline@example.com' });
    expect(userFromConfig('[user]\n\tname = Ann \\"Q\\" O\\\\Neil\n')).toEqual({ name: 'Ann "Q" O\\Neil' });
    expect(userFromConfig('')).toEqual({});
    // A subsection is another section, whatever comes after it; a line continued with a backslash is one value.
    expect(userFromConfig('[user]\n\temail = a@example.com\n[user "work"]\n\temail = work@example.com\n')).toEqual({
      email: 'a@example.com'
    });
    expect(userFromConfig('[user]\n\tname = Jane \\\nCitizen\n')).toEqual({ name: 'Jane Citizen' });
  });

  it('takes ~/.gitconfig over the XDG file, key by key, and leaves out what a commit cannot name', async () => {
    mkdirSync(join(home, '.config', 'git'), { recursive: true });
    writeFileSync(join(home, '.config', 'git', 'config'), '[user]\n\tname = Xdg Name\n\temail = xdg@example.com\n');
    expect(await gitConfigAuthor(home, {})).toEqual({ name: 'Xdg Name', email: 'xdg@example.com' });
    writeFileSync(join(home, '.gitconfig'), '[user]\n\temail = home@example.com\n');
    expect(await gitConfigAuthor(home, {})).toEqual({ name: 'Xdg Name', email: 'home@example.com' });
    // XDG_CONFIG_HOME moves the XDG file.
    expect(await gitConfigAuthor(home, { XDG_CONFIG_HOME: join(home, 'elsewhere') })).toEqual({ email: 'home@example.com' });
    mkdirSync(join(home, 'moved', 'git'), { recursive: true });
    writeFileSync(join(home, 'moved', 'git', 'config'), '[user]\n\tname = Moved Name\n');
    expect(await gitConfigAuthor(home, { XDG_CONFIG_HOME: join(home, 'moved') })).toEqual({
      name: 'Moved Name',
      email: 'home@example.com'
    });
    writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Bad <name>\n\temail = not an address\n');
    expect(await gitConfigAuthor(home, { XDG_CONFIG_HOME: join(home, 'elsewhere') })).toEqual({});
    rmSync(home, { recursive: true, force: true });
    expect(await gitConfigAuthor(home, {}), 'no settings at all suggest nothing').toEqual({});
  });
});

describe('an author’s name and address', () => {
  it('takes a name and one address, provider noreply and plus addresses included, trimmed', () => {
    expect(checkedAuthor({ name: '  Jane Citizen ', email: ' 12345+jane@users.noreply.github.com ' })).toEqual({
      name: 'Jane Citizen',
      email: '12345+jane@users.noreply.github.com'
    });
    expect(authorNameProblem('Zoë Ñúñez')).toBeNull();
    expect(authorEmailProblem('jane@localhost')).toBeNull();
    expect(authorEmailProblem('jane.doe@studio.example')).toBeNull();
  });

  it('refuses what would break a commit’s header, or is not one address, without saying it back', () => {
    for (const name of ['', '   ', 'a<b', 'a>b', 'line\nbreak', 'nul\0', 'sep ', 'x'.repeat(257), 42])
      expect(authorNameProblem(name), JSON.stringify(name)).not.toBeNull();
    for (const email of [
      '',
      'jane',
      'jane@',
      '@example.com',
      'a@b@c',
      'jane doe@example.com',
      '<jane@example.com>',
      'jane@example.com\n',
      'jane@example.com,',
      'a@x.com;b@y.com',
      'jane@.example.com',
      'jane@example.com.',
      `${'x'.repeat(250)}@e.co`,
      null
    ])
      expect(authorEmailProblem(email), JSON.stringify(email)).not.toBeNull();
    expect(authorEmailProblem('secret-token x@y')).toMatch(/^Give one email address/);
    expect(authorEmailProblem('secret-token x@y')).not.toContain('secret-token');
    expect(authorNameProblem('secret-token <x>')).not.toContain('secret-token');
    expect(checkedAuthor({ name: 'Jane', email: 'jane' })).toBeNull();
    expect(checkedAuthor(null)).toBeNull();
  });
});
