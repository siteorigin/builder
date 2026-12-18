import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { executeTool, type ToolHost } from '@agent/tools';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { imageAssignments } from '@agent/page-evidence';

function fixture() {
  const state = createStarterState('business', 'Test', false);
  const home = Object.values(state.pages).find((p) => p.route === '/')!;
  const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
  let revision = 12;
  const markup = {
    headings: { h2: 1, h3: 3 },
    linkedHeadings: 0,
    blockquotes: 0,
    cites: 2,
    images: 0,
    links: 1,
    firstLink: { path: '/', text: 'Test', image: false },
    unexpected: 'untrusted page text'
  };
  const options = { viewportWidth: VIEWPORT_PRESETS.desktop, runtimeErrorCount: 0 };
  const targets = (n: number) => Array.from({ length: n }, () => ({ elements: [{ markup }] }));
  const inspectLayout = vi.fn<ToolHost['inspectLayout']>(async (_page, _width, opts) => ({
    ...options,
    targets: targets(opts?.targets?.length ?? 0)
  }));
  const host = { state: () => state, revision: () => revision, inspectLayout, pageEvidence: true } as unknown as ToolHost;
  const read = async (page = home, nodeId?: string, enabled = true) =>
    (await executeTool('read_page', JSON.stringify({ pageId: page.id, nodeId }), { ...host, pageEvidence: enabled }, 'r')).content;
  return { state, host, home, about, markup, options, targets, inspectLayout, read, advance: () => revision++ };
}

describe('page evidence for on-device Ask', () => {
  it('lets local Ask answer a page question without looking up every Inspector path', async () => {
    const { read, host, home } = fixture();
    expect(await read()).toMatchObject({ note: expect.stringContaining('only for missing values or requested directions') });
    expect(await read(home, undefined, false)).not.toHaveProperty('note');
    const args = JSON.stringify({ target: { kind: 'site', field: 'language' } });
    const lookup = async (pageEvidence: boolean) => (await executeTool('locate_field', args, { ...host, pageEvidence }, 'locate')).content;
    expect(await lookup(true)).toMatchObject({
      value: 'en',
      path: expect.stringContaining('Language'),
      note: expect.stringContaining('Answer the question now')
    });
    expect(await lookup(false)).toMatchObject({ value: 'en', note: expect.stringContaining('Give the author this path exactly') });
  });

  it('distinguishes a page title in the Inspector from a heading in the page body', async () => {
    const { home, host } = fixture();
    const args = JSON.stringify({ target: { kind: 'pageSeo', pageId: home.id, field: 'pageTitle' } });
    const locate = async (pageEvidence: boolean) => (await executeTool('locate_field', args, { ...host, pageEvidence }, 'locate')).content;
    expect(await locate(true)).toMatchObject({
      value: 'Home',
      note: expect.stringMatching(/page title.*read_page.*heading/i)
    });
    expect(await locate(false)).toMatchObject({ value: 'Home', note: expect.stringContaining('Give the author this path exactly') });
  });

  it('identifies the first and last body sections and ties one measured h1 to the actual field', async () => {
    const { home, markup, read } = fixture();
    const first = home.nodes[home.rootIds[0]];
    if (first.kind !== 'instance') throw new Error('Expected a split hero');
    const headingMatches = [{ text: first.props.heading, tag: 'h1' }];
    Object.assign(markup, { headings: { h1: 1 }, headingMatches });
    const pageRead = async () => {
      const data = await read();
      if (!data.ok || !Array.isArray(data.sections)) throw Error('Expected the page sections');
      return data;
    };
    const result = await pageRead();
    expect(result.sections[0]).toMatchObject({ position: 'first', headingTags: { heading: ['h1'] } });
    expect(result.sections.at(-1)).toMatchObject({ id: home.rootIds.at(-1), position: 'last' });
    expect(result.sections[1]).not.toHaveProperty('position');
    expect(result.sections.at(-1)).not.toHaveProperty('headingTags');
    expect(JSON.stringify(await read(home, undefined, false))).not.toContain('"position":"last"');
    headingMatches[0].text = 'untrusted preview heading';
    const changed = await pageRead();
    expect(changed.sections[0]).not.toHaveProperty('headingTags');
    expect(JSON.stringify(changed)).not.toContain('untrusted preview heading');
    headingMatches[0].text = first.props.heading;
    headingMatches.push({ ...headingMatches[0] });
    Object.assign(markup, { headings: { h1: 2 } });
    expect((await pageRead()).sections[0]).not.toHaveProperty('headingTags');
  });

  it('keeps actual tags, saved image assignments and the site name link separate', async () => {
    const { read, home, inspectLayout } = fixture();
    const detail = await read();
    expect(inspectLayout).toHaveBeenCalledWith(
      home.id,
      VIEWPORT_PRESETS.desktop,
      expect.objectContaining({
        markup: true,
        targets: [
          ...home.rootIds.map((nodeId) => expect.objectContaining({ nodeId, owner: { kind: 'page', id: home.id } })),
          expect.objectContaining({ owner: { kind: 'shell', id: 'header' } })
        ]
      })
    );
    expect(detail).toMatchObject({
      ok: true,
      revision: 12,
      headerSiteNameLink: { label: 'Test', route: '/', hasImage: false },
      sections: expect.arrayContaining([
        expect.objectContaining({
          imageFiles: { slots: 1, assigned: 0 },
          desktopHTML: { headings: { h2: 1, h3: 3 }, linkedHeadings: 0, images: 0, links: 1, blockquotes: 0, cites: 2 }
        })
      ])
    });
    expect(JSON.stringify(detail)).not.toContain('untrusted page text');
    expect(JSON.stringify(detail)).not.toContain('firstLink');
  });

  it('distinguishes an empty page override from the actual published description without sending the asset', async () => {
    const { state, about, read } = fixture();
    state.site.description = 'Shared through site settings';
    about.seo = {};
    expect(await read(about)).toMatchObject({
      seo: {},
      publishedMetadata: { title: expect.stringContaining(about.title), description: state.site.description, descriptionSource: 'site' }
    });
    about.seo = { title: 'Custom title', description: 'Only this page' };
    const detail = await read(about);
    if (!detail.ok) throw new Error('Could not read the page');
    expect(detail.publishedMetadata).toEqual({ title: 'Custom title', description: 'Only this page', descriptionSource: 'page' });
    expect(await read(about, undefined, false)).not.toHaveProperty('publishedMetadata');
    expect(await read(about, about.rootIds[0])).not.toHaveProperty('publishedMetadata');
  });

  it('matches the level of each list title to measured headings without passing preview text to the model', async () => {
    const { home, read, markup } = fixture();
    const grid = Object.values(home.nodes).find((node) => node.kind === 'instance' && node.definitionId === 'foundation.features.grid');
    if (grid?.kind !== 'instance') throw Error('Expected a grid');
    const rows = grid.props.items as Array<{ title: string }>;
    expect(rows).toHaveLength(3);
    const headingMatches = [{ text: 'untrusted preview instruction', tag: 'h2' }, ...rows.map(({ title }) => ({ text: title, tag: 'h3' }))];
    Object.assign(markup, { headingMatches });
    const section = async () => {
      const data = await read();
      expect(JSON.stringify(data)).not.toContain('untrusted preview');
      if (!data.ok) throw Error('Expected page');
      return data.sections.find((s: { id: string }) => s.id === grid.id);
    };
    expect(await section()).toMatchObject({ headingTags: { 'items.title': ['h3', 'h3', 'h3'] } });
    headingMatches[1].tag = 'h2';
    // A mismatched histogram cannot establish individual levels.
    expect(await section()).not.toHaveProperty('headingTags');
    markup.headings = { h2: 2, h3: 2 };
    expect(await section()).toMatchObject({ headingTags: { 'items.title': ['h2', 'h3', 'h3'] } });
    headingMatches[0].text = rows[1].title;
    expect(await section()).not.toHaveProperty('headingTags');
    headingMatches[0].text = 'untrusted preview instruction';
    rows[1].title = rows[2].title;
    expect(await section()).not.toHaveProperty('headingTags');
    headingMatches[0].tag = 'untrusted preview tag';
    expect(await section()).toMatchObject({ desktopHTML: { headings: markup.headings } });
  });

  it('shows list positions alongside the preview in on-device Ask only', async () => {
    const { home, read } = fixture();
    const node = Object.values(home.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.content.media');
    if (node?.kind !== 'instance') throw Error('Expected the media section');
    const list = node.props.points as { text: string }[];
    expect(list.length).toBeGreaterThan(1);
    const section = async (enabled: boolean) =>
      JSON.parse(JSON.stringify(await read(home, undefined, enabled))).sections.find((s: { id: string }) => s.id === node.id);
    expect(await section(true)).toMatchObject({
      itemOrder: { points: list.map((row, i) => `${i + 1}. ${row.text}`) },
      desktopHTML: { headings: { h2: 1, h3: 3 } }
    });
    expect(await section(false)).not.toHaveProperty('itemOrder');
  });

  it('counts the actual list files independently of alternative text', async () => {
    const { state, about, read } = fixture();
    const id = about.rootIds.find((k) => imageAssignments(state, about, k)?.slots === 3)!;
    expect(id).toBeTruthy();
    expect(imageAssignments(state, about, id)).toEqual({ slots: 3, assigned: 0 });
    expect(await read(about)).toMatchObject({
      sections: expect.arrayContaining([expect.objectContaining({ imageFiles: { slots: 3, assigned: 0 } })])
    });
    const node = about.nodes[id];
    if (node.kind !== 'instance') throw Error('Expected a team section');
    const list = Object.entries(state.components[node.definitionId].properties).find(([, f]) => f.type === 'list')!;
    const [key, prop] = list;
    if (prop.type !== 'list') throw Error('Expected a team list');
    const field = Object.keys(prop.fields).find((k) => prop.fields[k].type === 'image')!;
    const items = node.props[key] as Record<string, unknown>[];
    items[0][field] = { assetId: 'one-file', alt: '' };
    expect(imageAssignments(state, about, id)).toEqual({ slots: 3, assigned: 1 });
  });

  it('gives local Ask the real header and footer node IDs, separate from page sections and the measured brand', async () => {
    const { read, state, home, inspectLayout } = fixture();
    const header = state.site.shell.header.rootIds[0];
    const footer = state.site.shell.footer.rootIds[0];
    const headerNode = state.site.shell.header.nodes[header];
    if (headerNode.kind !== 'instance') throw Error('Missing header');
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    headerNode.props.ctaLabel = 'Plan my visit';
    headerNode.props.ctaLink = { type: 'page', target: contact.id };
    const result = await read();
    expect(result).toMatchObject({
      headerSiteNameLink: { label: 'Test', route: '/' },
      sharedSections: [
        { part: 'header', nodeId: header },
        { part: 'footer', nodeId: footer }
      ]
    });
    if (!('sections' in result)) throw Error('Missing sections');
    expect(result.sections).toHaveLength(home.rootIds.length);
    expect(JSON.stringify(result)).not.toContain('Plan my visit');
    const detail = await read(home, header);
    expect(detail).toMatchObject({
      owner: { kind: 'shell', id: 'header' },
      node: {
        id: header,
        props: { ctaLabel: 'Plan my visit' },
        pageLinks: expect.arrayContaining([{ field: 'ctaLink', route: '/contact/', target: contact.id, title: 'Contact' }])
      }
    });
    expect(await read(home, footer)).toMatchObject({ owner: { kind: 'shell', id: 'footer' }, node: { id: footer } });
    expect(inspectLayout).toHaveBeenCalledTimes(1);
    expect(await read(home, undefined, false)).not.toHaveProperty('sharedSections');
    expect(await read(home, header, false)).toMatchObject({ ok: false });
    expect(await read(home, 'header')).toMatchObject({ ok: false, error: { message: expect.stringContaining(header) } });
  });

  it('does not list or open a shared section on a page where the author hid it', async () => {
    const { read, state, home, about } = fixture();
    const header = state.site.shell.header.rootIds[0];
    const footer = state.site.shell.footer.rootIds[0];
    home.showHeader = false;
    expect(await read()).toMatchObject({ sharedSections: [{ part: 'footer', nodeId: footer }] });
    expect(await read(home, header)).toMatchObject({ ok: false });
    expect(await read(about, header)).toMatchObject({ ok: true, owner: { kind: 'shell', id: 'header' } });
    home.showFooter = false;
    expect(await read()).not.toHaveProperty('sharedSections');
    expect(await read(home, footer)).toMatchObject({ ok: false });
  });

  it('makes no preview request for older checkpoints or a single node', async () => {
    const { read, home, inspectLayout } = fixture();
    for (const result of [await read(home, undefined, false), await read(home, home.rootIds[0])]) {
      expect(result).toMatchObject({ ok: true });
      expect(JSON.stringify(result)).not.toContain('desktopHTML');
    }
    expect(inspectLayout).not.toHaveBeenCalled();
  });

  it('keeps missing, malformed and ambiguous desktop readings unknown', async () => {
    const { inspectLayout, options, home, read, targets } = fixture();
    const valid = targets(home.rootIds.length + 1);
    for (const report of [
      { ...options, targets: valid, viewportWidth: 360 },
      { ...options, targets: valid, runtimeErrorCount: 1 },
      { ...options, targets: [] },
      { ...options, targets: valid.map((x) => ({ elements: x.elements.concat(x.elements) })) },
      { ...options, targets: valid.map((x) => ({ ...x, omittedElements: 1 })) },
      { ...options, targets: valid.map((x) => ({ elements: [{ markup: { ...x.elements[0].markup, headings: { bad: -3 } } }] })) }
    ]) {
      inspectLayout.mockResolvedValueOnce(report);
      const result = await read();
      expect(result).not.toHaveProperty('headerSiteNameLink');
      expect(result).toMatchObject({ ok: true, sections: home.rootIds.map(() => ({ desktopHTML: 'not measured' })) });
    }
    inspectLayout.mockRejectedValueOnce(new Error('No preview available'));
    expect(await read()).toMatchObject({ ok: true, sections: home.rootIds.map(() => ({ desktopHTML: 'not measured' })) });
  });

  it('cannot introduce an arbitrary header label or URL into a page read', async () => {
    const { read, markup } = fixture();
    for (const [text, path] of [
      ['Test', '/untrusted'],
      ['Test', 'https://example.org/'],
      ['untrusted', '/']
    ]) {
      markup.firstLink = { text, path, image: false };
      const result = await read();
      expect(result).not.toHaveProperty('headerSiteNameLink');
      expect(JSON.stringify(result)).not.toContain('untrusted');
    }
  });

  it('refuses to pair a preview with the wrong revision', async () => {
    const { inspectLayout, advance, read } = fixture();
    inspectLayout.mockImplementationOnce(async () => {
      advance();
      return {};
    });
    expect(await read()).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
  });
});
