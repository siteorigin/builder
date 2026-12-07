import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NAME_TAIL, ProjectName } from '../../src/renderer/src/panels/ProjectName';

const html = (name: string, split: boolean) => renderToStaticMarkup(createElement(ProjectName, { name, split }));

describe('ProjectName (#4145)', () => {
  it("splits a working copy's long name so its end stays visible, and reads whole", () => {
    const name = 'Harbor Press — Client Redesign copy';
    const out = html(name, true);
    expect(out).toContain('class="site split"');
    expect(out).toContain(`<span class="sr-only">${name}</span>`);
    expect(out).toContain(`<span class="tail" aria-hidden="true">${name.slice(-NAME_TAIL)}</span>`);
  });
  it('never splits inside a surrogate pair', () => {
    const out = html('Harbor campaign Press copy 🌸🌸🌸🌸🌸🌸🌸🌸🌸🌸🌸', true);
    expect(out).toContain('<span class="tail" aria-hidden="true">🌸🌸🌸🌸🌸🌸🌸🌸🌸🌸</span>');
  });
  it('leaves an ordinary or short name whole', () => {
    expect(html('Harbor Press — Client Redesign copy', false)).toContain('class="site ellipsis"');
    expect(html('Harbor copy', true)).toContain('class="site ellipsis"');
  });
});

describe('ProjectName edge cases (#4145)', () => {
  it('keeps a skin-toned emoji whole and a right-to-left name unsplit', () => {
    expect(html('Campaign launch 👍🏽123456789', true)).toContain('<span class="tail" aria-hidden="true">👍🏽123456789</span>');
    expect(html('النسخة التجريبية للموقع', true)).toContain('class="site ellipsis"');
  });
});
