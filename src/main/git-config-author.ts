/**
 * Who the user is to Git (#2662), to suggest as a publication's author: `user.name` and `user.email` from their own
 * global Git settings, the XDG file (`$XDG_CONFIG_HOME/git/config`, `~/.config/git/config` by default) and then
 * `~/.gitconfig`, the later winning, as Git reads them. Only those two values are taken, from the `[user]` section
 * alone; an `[include]` is not followed, and a file that is missing, unreadable or too large adds nothing. Nothing is
 * written, and no Git is run.
 */
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { authorEmailProblem, authorNameProblem, type GitPublicationAuthor } from '@shared/git-publish';

/** The largest settings file read: anything bigger is no hand-kept Git configuration. */
const MAX_CONFIG_BYTES = 1024 * 1024;

/** A value as Git's configuration writes it: quotes joined and dropped, escapes read, a comment outside quotes ending it, and the spaces around it trimmed. */
function configValue(raw: string): string {
  let out = '';
  let quoted = false;
  // Spaces held back until something follows them, so trailing ones are dropped.
  let pending = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\') {
      const n = raw[++i];
      // \b is a backspace, as Git reads it: kept, so the name is refused rather than read as another.
      out += pending + (n === 'n' ? '\n' : n === 't' ? '\t' : n === 'b' ? '\b' : (n ?? ''));
      pending = '';
    } else if (c === '"') {
      out += pending;
      pending = '';
      quoted = !quoted;
    } else if (!quoted && (c === '#' || c === ';')) break;
    else if (!quoted && (c === ' ' || c === '\t')) pending += out ? c : '';
    else {
      out += pending + c;
      pending = '';
    }
  }
  return out;
}

/** `user.name` and `user.email` from the text of one Git configuration file, each only when it is set. */
export function userFromConfig(text: string): Partial<GitPublicationAuthor> {
  const found: Partial<GitPublicationAuthor> = {};
  let inUser = false;
  // A backslash at a line's end continues it on the next, as Git reads it.
  for (const line of text.replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith(';')) continue;
    const section = /^\[([^\]]*)\](.*)$/.exec(t);
    let body = t;
    if (section) {
      // `[user]` only: `[user "x"]` is another section, and a section's name is not case-sensitive.
      inUser = section[1].trim().toLowerCase() === 'user';
      body = section[2].trim();
      if (!body) continue;
    }
    if (!inUser) continue;
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=(.*))?$/.exec(body);
    if (!kv || kv[2] === undefined) continue;
    const key = kv[1].toLowerCase();
    if (key === 'name' || key === 'email') found[key] = configValue(kv[2]);
  }
  return found;
}

async function readSmall(path: string): Promise<string | null> {
  try {
    const st = await fs.stat(path);
    if (!st.isFile() || st.size > MAX_CONFIG_BYTES) return null;
    return await fs.readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The user's Git name and email to suggest as a publication's author, each left out when their Git settings set none or
 * one a commit cannot name (authorNameProblem, authorEmailProblem).
 */
export async function gitConfigAuthor(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): Promise<Partial<GitPublicationAuthor>> {
  const xdg = env.XDG_CONFIG_HOME?.trim() ? env.XDG_CONFIG_HOME : join(home, '.config');
  const merged: Partial<GitPublicationAuthor> = {};
  for (const path of [join(xdg, 'git', 'config'), join(home, '.gitconfig')]) {
    const text = await readSmall(path);
    if (text !== null) Object.assign(merged, userFromConfig(text));
  }
  const out: Partial<GitPublicationAuthor> = {};
  if (merged.name !== undefined && !authorNameProblem(merged.name)) out.name = merged.name.trim();
  if (merged.email !== undefined && !authorEmailProblem(merged.email)) out.email = merged.email.trim();
  return out;
}
