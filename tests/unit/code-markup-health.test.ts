/**
 * Project health warns about a code component's video that starts by itself without `muted` or a way to stop it, and
 * its link that opens another website in a new tab without `noopener` (#4555), where the website shows it, with the
 * line of the code.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { diagnosticKey } from '@pipeline/validate';
import { ProjectSession } from '../../src/main/project/session';
import { markupReport } from '../../src/main/media-codecheck';

const found = (source: string) =>
  markupReport(source).problems.map((p) => (p.kind === 'video' ? `video:${p.missing.join(',')}` : `link:${p.href}`));

describe('markupReport: autoplaying videos', () => {
  it.each([
    ['<video autoplay src="/a.mp4"></video>', ['video:muted,controls']],
    ['<video autoplay muted src="/a.mp4"></video>', ['video:controls']],
    ['<video autoplay controls src="/a.mp4"></video>', ['video:muted']],
    ['<video autoplay={true} muted={false} controls={false}></video>', ['video:muted,controls']],
    ['<svelte:element this="video" autoplay></svelte:element>', ['video:muted,controls']],
    ['<video autoplay muted="false" controls="false"></video>', []],
    ['<video autoplay muted controls></video>', []],
    ['<video src="/a.mp4"></video>', []],
    ['<video autoplay={false}></video>', []],
    ['{#if false}<video autoplay></video>{/if}', []]
  ])('reads %s', (source, expected) => expect(found(source)).toEqual(expected));

  it.each([
    '<script>let { playing, quiet } = $props();</script><video autoplay={playing}></video>',
    '<script>let { quiet } = $props();</script><video autoplay muted={quiet} controls={!quiet}></video>',
    '<script>let { rest } = $props();</script><video autoplay {...rest}></video>',
    '<script>let quiet = $state(true);</script><video autoplay controls bind:muted={quiet}></video>'
  ])('leaves what the code works out alone: %s', (source) => expect(found(source)).toEqual([]));

  it('still names the safeguard it can see is missing when the other is worked out', () => {
    expect(found('<script>let { quiet } = $props();</script><video autoplay muted={quiet}></video>')).toEqual(['video:controls']);
  });

  const player = (script: string, button: string) =>
    `<script>\n\tlet video;\n\tlet paused = $state(false);\n${script}\n</script>\n<video autoplay muted loop bind:this={video} bind:paused></video>\n${button}\n`;

  it.each([
    ['an inline pause', player('', '<button onclick={() => video.pause()}>Pause</button>')],
    [
      'a function of its own',
      player('\tfunction toggle() {\n\t\tvideo.paused ? video.play() : video.pause();\n\t}', '<button onclick={toggle}>Pause</button>')
    ],
    ['a function that calls another', player('\tconst stop = () => video?.pause();', '<button onclick={() => stop()}>Pause</button>')],
    ['its bound paused', player('', '<button onclick={() => (paused = !paused)}>Pause</button>')]
  ])('counts a button that pauses the video: %s', (_, source) => expect(found(source)).toEqual([]));

  it.each([
    ['a button that does something else', player('', '<button onclick={() => video.play()}>Play</button>')],
    ['a hidden button', player('', '<div hidden><button onclick={() => video.pause()}>Pause</button></div>')],
    ['a pause no button runs', player('\tfunction stop() {\n\t\tvideo.pause();\n\t}', '<p>Playing</p>')]
  ])('does not count %s', (_, source) => expect(found(source)).toEqual(['video:controls']));

  it('gives the line and column of the tag', () => {
    expect(markupReport('<p>x</p>\n  <video autoplay></video>\n').problems[0]).toMatchObject({ line: 2, column: 3 });
  });
});

describe('markupReport: what a visitor is shown, and what the browser reads', () => {
  const link = '<a href="https://example.org" target="_blank">x</a>';

  it.each([
    [`{#snippet unused()}${link}{/snippet}`, []],
    [`{#snippet row()}${link}{/snippet}{@render row()}`, ['link:https://example.org']],
    [`<script>import List from './List.svelte';</script><List>{#snippet row()}${link}{/snippet}</List>`, ['link:https://example.org']],
    [`<svelte:boundary><p>x</p>{#snippet failed()}${link}{/snippet}</svelte:boundary>`, ['link:https://example.org']],
    [`<svelte:boundary><p>x</p>{#snippet helper()}${link}{/snippet}</svelte:boundary>`, []],
    [`<div hidden>${link}</div>`, []],
    [`<div inert>${link}</div>`, []],
    ['<a href="https://example.org" target="_blank" rel="noopenerx">x</a>', ['link:https://example.org']],
    ['<a href="https://example.org" target="_blank" {...{ class: \'a\' }}>x</a>', ['link:https://example.org']],
    ['<a href="https://example.org" target="_blank" {...{ rel: \'noopener\' }}>x</a>', []],
    ["<video autoplay muted {...{ class: 'a' }}></video>", ['video:controls']],
    ['<video autoplay={"yes"} muted={0} controls={0}></video>', ['video:muted,controls']],
    ['<div hidden><video autoplay controls></video></div>', ['video:muted']]
  ])('reads %s', (source, expected) => expect(found(source)).toEqual(expected));

  const player = (button: string) =>
    `<script>\n\tlet refs = {};\n\tlet paused = $state(false);\n</script>\n<video autoplay muted bind:this={refs.video} bind:paused></video>\n${button}\n`;

  it.each([
    '<button onclick={() => refs.video.pause()}>Pause</button>',
    "<button onclick={() => refs.video['pause']()}>Pause</button>",
    '<button on:click={() => (paused = true)}>Pause</button>'
  ])('counts %s', (button) => expect(found(player(button))).toEqual([]));

  it.each([
    '<button onclick={() => (paused = false)}>Play</button>',
    '<button onclick={() => other.pause()}>Pause music</button>',
    '<button disabled onclick={() => refs.video.pause()}>Pause</button>'
  ])('does not count %s', (button) => expect(found(player(button))).toEqual(['video:controls']));

  it('stops at functions that call each other', () => {
    const source =
      '<script>\n\tlet video;\n\tfunction a() {\n\t\tb();\n\t}\n\tfunction b() {\n\t\ta();\n\t}\n</script>\n<video autoplay muted bind:this={video}></video>\n<button onclick={a}>Go</button>\n';
    expect(found(source)).toEqual(['video:controls']);
  });
});

describe('markupReport: new-tab links', () => {
  it.each([
    ['<a href="https://example.com" target="_blank">x</a>', ['link:https://example.com']],
    ['<a href="//example.com/a" target="_BLANK" rel="nofollow">x</a>', ['link://example.com/a']],
    ['<a href="https://example.com" target="_blank" rel="noreferrer">x</a>', ['link:https://example.com']],
    [
      '<script>let { id } = $props();</script><a href="https://example.com/share?u={id}" target="_blank">x</a>',
      ['link:https://example.com/share?u=']
    ],
    ['<script>let { id } = $props();</script><a href={`https://example.com/${id}`} target="_blank">x</a>', ['link:https://example.com/']],
    ['<a href="https://example.com" target="_blank" rel="NoOpener noreferrer">x</a>', []],
    ['<a href="https://example.com">x</a>', []],
    ['<a href="/about" target="_blank">x</a>', []],
    ['<a href="mailto:a@example.com" target="_blank">x</a>', []],
    ['<script>let { url } = $props();</script><a href={url} target="_blank">x</a>', []],
    ['<script>let { sub } = $props();</script><a href="https://{sub}.example.com" target="_blank">x</a>', []],
    ['<script>let { rel } = $props();</script><a href="https://example.com" target="_blank" {rel}>x</a>', []],
    ['<script>let { rest } = $props();</script><a href="https://example.com" target="_blank" {...rest}>x</a>', []]
  ])('reads %s', (source, expected) => expect(found(source)).toEqual(expected));
});

describe('markupReport: what it renders', () => {
  it('lists the components its markup uses, not every import', () => {
    const source = `<script>\n\timport Shown from './Shown.svelte';\n\timport Unused from './Unused.svelte';\n</script>\n<Shown />\n`;
    expect(markupReport(source).renders).toEqual(['./Shown.svelte']);
  });
});

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-code-markup-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  sessions.push(s);
  return s;
}

type Op = Parameters<ProjectSession['apply']>[0]['operations'][number];
const apply = async (s: ProjectSession, operation: Op) => {
  const made = await s.apply({ operations: [operation] }, { label: 'x' });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  return made;
};
const component = async (s: ProjectSession, name: string, source: string) =>
  (await apply(s, { type: 'component.createCode', name, source })).results![0].definitionId as string;
const home = (s: ProjectSession) => ({ kind: 'page' as const, id: s.state.site.homePageId });
const place = (s: ProjectSession, definitionId: string, owner: Extract<Op, { type: 'node.insert' }>['owner'] = home(s)) =>
  apply(s, { type: 'node.insert', owner, parentId: null, index: 0, definitionId });
const markup = (s: ProjectSession) =>
  s.diagnostics().filter((d) => d.code === 'VIDEO_AUTOPLAY_UNSAFE' || d.code === 'LINK_NOOPENER_MISSING');

const PROMO =
  '<video autoplay src="/a.mp4"></video>\n<a href="https://example.org/x" target="_blank">Partner</a>\n<a href="https://mysite.test/y" target="_blank">Ours</a>\n';

describe('Project health on what code components render', () => {
  it('says nothing of a component nothing shows, then names the page, the element and the line once placed', async () => {
    const s = await make();
    const id = await component(s, 'Promo', PROMO);
    expect(markup(s)).toEqual([]);
    await place(s, id);
    const owner = home(s);
    const title = s.state.pages[owner.id].title;
    const [video, link, ours] = markup(s);
    expect(video).toMatchObject({
      severity: 'warning',
      code: 'VIDEO_AUTOPLAY_UNSAFE',
      owner,
      codeLocation: { definitionId: id, line: 1, column: 1 }
    });
    expect(video.message.startsWith(`${title}: the Promo starts a video by itself without muted or controls, on line 1`)).toBe(true);
    expect(s.state.pages[owner.id].nodes[video.nodeId!]).toMatchObject({ definitionId: id });
    expect(link).toMatchObject({ code: 'LINK_NOOPENER_MISSING', codeLocation: { definitionId: id, line: 2, column: 1 } });
    expect(link.message).toContain('opens example.org in a new tab');
    // With no Public URL, nothing says mysite.test is this website.
    expect(ours.message).toContain('mysite.test');
  });

  it('leaves out links to the website itself', async () => {
    const s = await make();
    await place(s, await component(s, 'Promo', PROMO));
    await apply(s, { type: 'site.update', baseUrl: 'https://www.mysite.test' });
    expect(markup(s).map((d) => d.code)).toEqual(['VIDEO_AUTOPLAY_UNSAFE', 'LINK_NOOPENER_MISSING']);
    expect(markup(s)[1].message).toContain('example.org');
  });

  it('tells apart two placements of one component', async () => {
    const s = await make();
    const id = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    await place(s, id);
    await place(s, id);
    const all = markup(s);
    expect(all).toHaveLength(2);
    expect(new Set(all.map((d) => diagnosticKey(d))).size).toBe(2);
  });

  it('follows #lib imports through more than one component', async () => {
    const s = await make();
    const clip = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    const via = (definitionId: string) => s.state.components[definitionId].sourcePath!.replace('src/lib/', '#lib/');
    const middle = await component(s, 'Middle', `<script>\n\timport Clip from '${via(clip)}';\n</script>\n<Clip />\n`);
    const outer = await component(s, 'Outer', `<script>\n\timport Middle from '${via(middle)}';\n</script>\n<Middle />\n`);
    await place(s, outer);
    expect(markup(s).map((d) => d.codeLocation?.definitionId)).toEqual([clip]);
  });

  it('finds a component placed in a collection loop, whatever its rows hold', async () => {
    const s = await make();
    const id = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    await apply(s, {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: {}
    });
    const owner = home(s);
    const box = await apply(s, { type: 'node.insert', owner, parentId: null, primitive: 'container' });
    const parentId = box.results![0].nodeId as string;
    const loop = await apply(s, { type: 'node.insert', owner, parentId, primitive: 'repeat', query: { collectionId: 'team' } });
    await apply(s, { type: 'node.insert', owner, parentId: loop.results![0].nodeId as string, definitionId: id });
    expect(markup(s).map((d) => d.code)).toEqual(['VIDEO_AUTOPLAY_UNSAFE']);
    // Hidden at every size, the loop's link is no link a visitor can follow; its video plays all the same.
    await apply(s, {
      type: 'component.updateSource',
      definitionId: id,
      source: '<video autoplay muted src="/a.mp4"></video>\n<a href="https://example.org" target="_blank">x</a>\n'
    });
    expect(markup(s)).toHaveLength(2);
    await apply(s, { type: 'node.setStyle', owner, nodeId: parentId, scope: 'base', property: 'hidden', value: true });
    expect(markup(s).map((d) => d.code)).toEqual(['VIDEO_AUTOPLAY_UNSAFE']);
  });

  it('finds a component inside a design placed in a loop', async () => {
    const s = await make();
    const id = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    const design = (await apply(s, { type: 'component.create', name: 'Card' })).results![0];
    const inside = { kind: 'component' as const, id: design.definitionId as string };
    await apply(s, { type: 'node.insert', owner: inside, parentId: design.rootNodeId as string, definitionId: id });
    await apply(s, {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: { show: { type: 'boolean', label: 'Show' } }
    });
    const owner = home(s);
    const box = await apply(s, { type: 'node.insert', owner, parentId: null, primitive: 'container' });
    const parentId = box.results![0].nodeId as string;
    const loop = await apply(s, { type: 'node.insert', owner, parentId, primitive: 'repeat', query: { collectionId: 'team' } });
    const placed = await apply(s, {
      type: 'node.insert',
      owner,
      parentId: loop.results![0].nodeId as string,
      definitionId: design.definitionId as string
    });
    const nodeId = placed.results![0].nodeId as string;
    expect(markup(s).map((d) => [d.code, d.nodeId])).toEqual([['VIDEO_AUTOPLAY_UNSAFE', nodeId]]);
    // A row decides whether the design shows it: some row may.
    await apply(s, {
      type: 'component.setPropSchema',
      definitionId: inside.id,
      prop: 'media',
      schema: { type: 'boolean', label: 'Media', default: false }
    });
    const clip = Object.values(s.state.components[inside.id].tree!.nodes).find((n) => n.kind === 'instance')!;
    await apply(s, { type: 'node.setBinding', owner: inside, nodeId: clip.id, field: 'when', binding: { $prop: 'media' } });
    await apply(s, { type: 'node.setBinding', owner, nodeId, field: 'prop', prop: 'media', binding: { $item: 'field.show' } });
    expect(markup(s).map((d) => d.code)).toEqual(['VIDEO_AUTOPLAY_UNSAFE']);
  });

  it('says a collection layout’s once, however many entry pages show it', async () => {
    const s = await make();
    const id = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    await apply(s, {
      type: 'collection.create',
      collectionId: 'work',
      kind: 'structured',
      singularName: 'Project',
      route: '/work/',
      pages: { detail: true, archive: false },
      fields: {}
    });
    await apply(s, { type: 'entry.create', collectionId: 'work', title: 'Mill', draft: false });
    await apply(s, { type: 'entry.create', collectionId: 'work', title: 'Dock', draft: false });
    const owner = { kind: 'template' as const, id: 'work' };
    await apply(s, { type: 'node.insert', owner, parentId: null, definitionId: id });
    expect(markup(s).map((d) => [d.code, d.owner])).toEqual([['VIDEO_AUTOPLAY_UNSAFE', owner]]);
  });

  it('goes once the link has noopener', async () => {
    const s = await make();
    const source = '<a href="https://example.org" target="_blank">x</a>\n';
    const id = await component(s, 'Out', source);
    await place(s, id);
    expect(markup(s)).toHaveLength(1);
    await apply(s, { type: 'component.updateSource', definitionId: id, source: source.replace('>x', ' rel="noopener">x') });
    expect(markup(s)).toEqual([]);
  });

  it('goes once the code is fixed', async () => {
    const s = await make();
    const id = await component(s, 'Promo', PROMO);
    await place(s, id);
    expect(markup(s).length).toBeGreaterThan(0);
    await apply(s, {
      type: 'component.updateSource',
      definitionId: id,
      source: '<video autoplay muted controls src="/a.mp4"></video>\n'
    });
    expect(markup(s)).toEqual([]);
  });

  it('follows a component its markup renders, opening that component’s code and selecting the one placed', async () => {
    const s = await make();
    const childId = await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n');
    const file = s.state.components[childId].sourcePath!.split('/').pop();
    const wrapperId = await component(s, 'Wrapper', `<script>\n\timport Clip from './${file}';\n</script>\n<Clip />\n`);
    await place(s, wrapperId);
    const [d, ...more] = markup(s);
    expect(more).toEqual([]);
    expect(d.codeLocation).toMatchObject({ definitionId: childId, line: 1 });
    expect(d.message).toContain('the Wrapper starts a video');
    expect(d.message).toContain('Clip’s code');
    expect(s.state.pages[home(s).id].nodes[d.nodeId!]).toMatchObject({ definitionId: wrapperId });
  });

  it('says a shared header’s once, under the header', async () => {
    const s = await make();
    await place(s, await component(s, 'Clip', '<video autoplay muted src="/a.mp4"></video>\n'), { kind: 'shell', id: 'header' });
    await apply(s, { type: 'page.create', title: 'Later' });
    expect(markup(s).map((d) => [d.owner, d.message.split(':')[0]])).toEqual([[{ kind: 'shell', id: 'header' }, 'Header']]);
  });
});
