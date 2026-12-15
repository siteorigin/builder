/// <reference types="vite/client" />
/**
 * The editor's chrome reads right to left as well as left to right (#4564): its stylesheets set sides by the reading
 * direction (margin-inline-start, inset-inline-end, text-align: start), never by the screen's left and right. A
 * declaration that must stay tied to the screen says why on its own line: `left: 50%; /* physical: centered by a transform *\/`.
 * Keep the imports so a change to any sheet runs the test. Read its text from disk because the unit runner
 * can replace even a raw CSS import with an empty string.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import postcss, { type Declaration } from 'postcss';
import { describe, expect, it } from 'vitest';

const sheets = import.meta.glob('../../src/renderer/**/*.css', { eager: true });

/** A value's space-separated parts, a function's arguments kept whole however deeply they nest. */
function parts(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value.replace(/\s*!important$/, '').trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Whether a declaration sets something by the screen's left or right. */
function physical(d: Declaration): boolean {
  const v = d.value.trim();
  if (/^(margin|padding)-(left|right)$|^border-(left|right)(-(width|color|style))?$|^border-(top|bottom)-(left|right)-radius$/.test(d.prop))
    return true;
  if (d.prop === 'text-align') return /^(left|right)\b/.test(v);
  if (d.prop === 'float' || d.prop === 'clear') return /^(left|right)$/.test(v);
  if (d.prop === 'left' || d.prop === 'right') {
    // The same from both sides reads the same either way.
    const other = d.prop === 'left' ? 'right' : 'left';
    let same = false;
    d.parent?.each((x) => {
      if (x.type === 'decl' && x.prop === other && x.value.trim() === v) same = true;
    });
    return !same;
  }
  if (/^(margin|padding|inset|border-(width|color|style))$/.test(d.prop)) {
    const p = parts(v);
    return p.length === 4 && p[1] !== p[3];
  }
  if (d.prop === 'clip-path') {
    const inset = /^inset\((.*)\)$/.exec(v);
    const p = inset ? parts(inset[1].replace(/\bround\b.*$/, '')) : [];
    return p.length === 4 && p[1] !== p[3];
  }
  if (d.prop === 'border-radius' && !v.includes('/')) {
    const [tl, tr = tl, br = tl, bl = tr] = parts(v);
    return tl !== tr || bl !== br;
  }
  return false;
}

/** The physical declarations of a stylesheet that don't say, on their own line, why they are physical. */
export function unexplained(css: string, file = 'sheet.css'): string[] {
  const found: string[] = [];
  postcss.parse(css, { from: file }).walkDecls((d) => {
    if (!physical(d)) return;
    const next = d.next();
    const why =
      next?.type === 'comment' && next.source?.start?.line === d.source?.start?.line ? /^physical:\s*(\S.*)$/.exec(next.text) : null;
    if (!why)
      found.push(`${file}:${d.source?.start?.line} ${(d.parent as { selector?: string })?.selector ?? ''} { ${d.prop}: ${d.value} }`);
  });
  return found;
}

describe('the editor’s stylesheets', () => {
  it('are all read', () => {
    const onDisk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? onDisk(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : []
      );
    const files = Object.keys(sheets).map((f) => f.replace('../../', ''));
    expect(files.sort()).toEqual(
      onDisk('src/renderer')
        .map((f) => relative('.', f).split(sep).join('/'))
        .sort()
    );
    expect(files.length).toBeGreaterThan(50);
  });

  it('set sides by the reading direction, or say why a side is the screen’s', () => {
    const found = Object.keys(sheets).flatMap((file) => {
      const path = file.replace('../../', '');
      return unexplained(readFileSync(path, 'utf8'), path);
    });
    expect(found).toEqual([]);
  });

  it('would catch each way of setting a side by the screen', () => {
    const css = `
      .a { margin-left: 4px; padding-right: 2px; border-left: 1px solid; border-right-color: red; }
      .b { text-align: right; float: left; border-top-left-radius: 3px; }
      .c { left: 4px; }
      .d { margin: 0 4px 0 8px; padding: 1px 2px 3px 4px; inset: 0 1px 0 2px; border-width: 0 1px 0 0; }
      .e { border-radius: 4px 0 0 4px; }
      .k { clear: right; margin: 0 calc(var(--a, 4px) + 2px) 0 var(--b); border-radius: 4px 0 0 0; clip-path: inset(0 0 0 11px); }
      .l { clip-path: inset(50%); clip-path: inset(-4px 2px); margin: 0 calc(1px + var(--a)) 0 calc(1px + var(--a)); }
      .m { clip-path: inset(-4px 0 -4px -4px round 4px); clip-path: inset(2px 3px 4px); }
      .f { left: 50%; /* physical: centered by a transform */ }
      .g { left: 0; right: 0; margin: 0 4px; padding: 1px 2px 3px; border-radius: 4px; text-align: center; }
      .h { margin-inline-start: 4px; inset-inline-end: 0; text-align: start; float: inline-end; border-start-end-radius: 2px; }
      .i { right: 0; /* physical: */ }
      .j { right: 0;
        /* physical: on the next line */ }
    `;
    expect(unexplained(css).map((f) => f.replace(/^sheet\.css:\d+ /, ''))).toEqual([
      '.a { margin-left: 4px }',
      '.a { padding-right: 2px }',
      '.a { border-left: 1px solid }',
      '.a { border-right-color: red }',
      '.b { text-align: right }',
      '.b { float: left }',
      '.b { border-top-left-radius: 3px }',
      '.c { left: 4px }',
      '.d { margin: 0 4px 0 8px }',
      '.d { padding: 1px 2px 3px 4px }',
      '.d { inset: 0 1px 0 2px }',
      '.d { border-width: 0 1px 0 0 }',
      '.e { border-radius: 4px 0 0 4px }',
      '.k { clear: right }',
      '.k { margin: 0 calc(var(--a, 4px) + 2px) 0 var(--b) }',
      '.k { border-radius: 4px 0 0 0 }',
      '.k { clip-path: inset(0 0 0 11px) }',
      '.m { clip-path: inset(-4px 0 -4px -4px round 4px) }',
      '.i { right: 0 }',
      '.j { right: 0 }'
    ]);
  });
});
