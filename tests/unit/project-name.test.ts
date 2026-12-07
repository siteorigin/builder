import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProjectName } from '../../src/renderer/src/panels/ProjectName';

const html = (name: string, split: boolean) => renderToStaticMarkup(createElement(ProjectName, { name, split }));

describe('ProjectName (#4145)', () => {
  it("splits a working copy's long name so its end stays visible", () => {
    const name = 'Harbor Press — Client Redesign copy';
    const out = html(name, true);
    expect(out).toContain('class="site split"');
    expect(out).toContain(`<span class="head">${name.slice(0, -12)}</span><span class="tail">${name.slice(-12)}</span>`);
  });
  it('leaves an ordinary or short name whole', () => {
    expect(html('Harbor Press — Client Redesign copy', false)).toContain('class="site ellipsis"');
    expect(html('Harbor copy', true)).toContain('class="site ellipsis"');
  });
});
