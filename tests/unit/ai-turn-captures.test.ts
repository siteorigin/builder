/**
 * Pictures of a component before and after an AI turn changed it (#3466): which components a turn changed in place
 * and the History step that names them, the previews each revision is pictured from (its own stylesheets and theme
 * fonts, the same variant and sample content), the pairs kept in the editor's cache (bounded, pruned oldest first,
 * gone once pruned, never shown as another turn's), and a render that fails.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { AiTurnCapture } from '@shared/api';
import { PREVIEW_MODULE, PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES, type ComponentPreviewSpec } from '@shared/component-preview';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { comparisonSpecs, generateComponentPreview, OWN_STYLE_FILES, rootedUrls } from '@generator/preview';
import { packFileCopies, type FileMap } from '@generator/index';
import { previewEntry, devPlugin } from '@runtime/dev-plugin';
import { ProjectSession, type AiTurnCommitted } from '../../src/main/project/session';
import { componentDocPath } from '../../src/main/project/documents';
import { writeComponentPreview } from '../../src/main/runtime/component-preview';
import {
  changedComponents,
  inlinePackFonts,
  readTurnCapture,
  TURN_CAPTURES_DIR,
  TURN_CAPTURES_KEPT,
  TurnCaptures,
  turnCaptureKey,
  writeTurnCapture,
  type TurnCaptureHost,
  type TurnCaptureRecord
} from '../../src/main/runtime/ai-turn-captures';
import type { CaptureResult } from '../../src/main/runtime/component-thumbs';
import { readPackFile } from '../../src/main/packs/files';
import { prop } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';

const apply = (state: ProjectState, operations: unknown[]) => applyOperations(state, operations as Parameters<typeof applyOperations>[1]);

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-turn-captures-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A project with a managed "Card" (a heading from a Title property, with a Tone variant) and a code "Badge". */
function project() {
  const state = createStarterState('business', 'Turn Studio', false);
  projectDesign(state, {
    componentId: 'project.card',
    name: 'Card',
    properties: { title: { type: 'string', label: 'Title', default: 'Opening hours' } },
    parts: {},
    build: (b) => b.el('root', 'article', {}, [b.text('title', 'h3', prop('title'))])
  });
  const card = Object.values(state.components).find((d) => d.name === 'Card')!.id;
  const r = apply(state, [
    {
      type: 'component.setVariant',
      definitionId: card,
      axis: 'tone',
      axisLabel: 'Tone',
      variant: 'plain',
      label: 'Plain',
      makeDefault: true
    },
    { type: 'component.setVariant', definitionId: card, axis: 'tone', variant: 'loud', label: 'Loud' },
    { type: 'component.createCode', name: 'Badge', source: '<p class="badge">New</p>\n' }
  ]);
  const badge = Object.values(r.state.components).find((d) => d.name === 'Badge')!.id;
  return { state: r.state, card, badge };
}

const rootOf = (state: ProjectState, id: string) => state.components[id].tree!.rootIds[0];
const restyle = (definitionId: string, nodeId: string, value: string) => ({
  type: 'node.setStyle' as const,
  owner: { kind: 'component' as const, id: definitionId },
  nodeId,
  scope: 'base' as const,
  property: 'background',
  value
});

async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}

describe('the components a turn changed', () => {
  it('are those there before and after whose own design or code changed, named on the AI step and handed over once it is kept', async () => {
    const { state, card, badge } = project();
    const dir = tempDir();
    const s = await ProjectSession.create(dir, state);
    sessions.push(s);
    const turns: AiTurnCommitted[] = [];
    const seen: unknown[] = [];
    s.on('ai-turn', (t: AiTurnCommitted) => {
      turns.push(t);
      // Told once the step is History's.
      seen.push(s.aiTurnComponents(t.entryId));
    });
    const before = s.state;
    expect(await s.beginRun('run_restyle')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            restyle(card, rootOf(s.state, card), '#ff0000'),
            { type: 'component.updateSource', definitionId: badge, source: '<p class="badge loud">New!</p>\n' },
            { type: 'component.createCode', name: 'Ribbon', source: '<p>ribbon</p>\n' },
            { type: 'token.set', tokenId: 'color.brand', value: '#123456' }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_restyle', history: false }
      )
    );
    expect(await s.completeRun('AI: Restyle the card')).toBe(true);
    const entry = s.historyInfo().entries.at(-1)!;
    const named = [
      { id: badge, name: 'Badge' },
      { id: card, name: 'Card' }
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    // The new Ribbon has nothing to set beside it.
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ entryId: entry.id, runId: 'run_restyle', components: named });
    expect(turns[0].before).toBe(before);
    expect(turns[0].after).toBe(s.state);
    expect(s.aiTurnComponents(entry.id)).toEqual({ entryId: entry.id, runId: 'run_restyle', components: named });
    // The editor is told how many it pictures, so the turn's chat result and review show them (#3477).
    expect(entry.components).toBe(2);
    expect(seen).toEqual([{ entryId: entry.id, runId: 'run_restyle', components: named }]);

    // A turn that changed no component's own design hands nothing over, and its step names none.
    expect(await s.beginRun('run_copy')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#654321' }] },
        { label: 'AI', source: 'ai', runId: 'run_copy', history: false }
      )
    );
    expect(await s.completeRun('AI: Recolour')).toBe(true);
    expect(turns).toHaveLength(1);
    const plain = s.historyInfo().entries.at(-1)!;
    expect(s.aiTurnComponents(plain.id)).toEqual({ entryId: plain.id, runId: 'run_copy', components: [] });
    expect(plain).not.toHaveProperty('components');
    // A step that is not an AI turn's, or one History does not hold, is none.
    expect(s.aiTurnComponents('h-missing')).toBeNull();

    // Undone, the step still names them.
    await ok(s.undo());
    await ok(s.undo());
    expect(s.aiTurnComponents(entry.id)).toEqual({ entryId: entry.id, runId: 'run_restyle', components: named });
    // The step keeps naming them once the project is opened again.
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.aiTurnComponents(entry.id)).toEqual({ entryId: entry.id, runId: 'run_restyle', components: named });
  });

  it('leave out one only placed, made or removed', () => {
    const { state, card, badge } = project();
    const after = apply(state, [{ type: 'component.remove', definitionId: badge }]).state;
    const paths = [componentDocPath('x'), componentDocPath(badge), state.components[badge].sourcePath!];
    expect(changedComponents(state, after, paths)).toEqual([]);
    // Its code alone changed.
    const recoded = apply(state, [{ type: 'component.updateSource', definitionId: badge, source: '<b>x</b>\n' }]).state;
    expect(changedComponents(state, recoded, [state.components[badge].sourcePath!])).toEqual([badge]);
    expect(changedComponents(state, recoded, [])).toEqual([]);
    expect(changedComponents(state, state, [componentDocPath(card)])).toEqual([card]);
    // Its code moved to a file of another name: the new file is the one the turn wrote.
    const moved = structuredClone(recoded) as ProjectState;
    moved.components[badge].sourcePath = moved.components[badge].sourcePath!.replace(/\.svelte$/, '-2.svelte');
    expect(changedComponents(state, moved, [moved.components[badge].sourcePath!])).toEqual([badge]);
    expect(changedComponents(state, moved, [state.components[badge].sourcePath!])).toEqual([badge]);
    // One the turn made, and a page the turn placed the card on, are not components it changed.
    const made = apply(state, [{ type: 'component.createCode', name: 'Ribbon', source: '<p>r</p>\n' }]).state;
    const ribbon = Object.values(made.components).find((d) => d.name === 'Ribbon')!;
    expect(
      changedComponents(state, made, [componentDocPath(ribbon.id), ribbon.sourcePath!, `siteorigin/pages/${state.site.homePageId}.json`])
    ).toEqual([]);
  });
});

describe('what each revision is pictured with', () => {
  it('shows the same variant and sample content in both, the earlier one’s where the later still takes it', () => {
    const { state, card } = project();
    const later = apply(state, [
      { type: 'component.setPropDefault', definitionId: card, prop: 'title', value: 'Hours' },
      { type: 'component.setVariant', definitionId: card, axis: 'tone', variant: 'quiet', label: 'Quiet', makeDefault: true }
    ]).state;
    expect(comparisonSpecs(state, later, card)).toEqual({
      before: { definitionId: card, variants: { tone: 'plain' }, props: { title: 'Opening hours' } },
      after: { definitionId: card, variants: { tone: 'plain' }, props: { title: 'Opening hours' } }
    });
    // An option the later one dropped: the first of the earlier one's both still offer.
    const dropped = structuredClone(later) as ProjectState;
    delete (dropped.components[card].variantAxes!.tone.options as Record<string, unknown>).plain;
    const first = Object.keys(state.components[card].variantAxes!.tone.options).find((o) => o !== 'plain')!;
    expect(first).toBeTruthy();
    expect(comparisonSpecs(state, dropped, card)).toMatchObject({
      before: { variants: { tone: first } },
      after: { variants: { tone: first } }
    });
    // An axis whose options were all replaced has nothing both can show.
    const replaced = structuredClone(later) as ProjectState;
    replaced.components[card].variantAxes!.tone = { label: 'Tone', default: 'calm', options: { calm: { label: 'Calm' } } } as never;
    expect(comparisonSpecs(state, replaced, card)).toEqual({
      error: expect.stringMatching(/Tone variant has no option both before and after/)
    });
    // A property whose value the later one no longer takes, from either start.
    const retyped = structuredClone(state) as ProjectState;
    retyped.components[card].properties.title = {
      type: 'list',
      label: 'Title',
      itemLabel: 'Line',
      fields: { text: { type: 'string', label: 'Text' } },
      default: []
    } as never;
    expect(comparisonSpecs(state, retyped, card)).toEqual({ error: expect.stringMatching(/Title property has no sample value/) });
    // A component on one side only has nothing to compare.
    expect(comparisonSpecs(state, apply(state, [{ type: 'component.remove', definitionId: card }]).state, card)).toEqual({
      error: expect.any(String)
    });
    // A property both start the same is left to each, as an ordinary preview shows it.
    expect(comparisonSpecs(state, state, card)).toEqual({
      before: { definitionId: card, variants: { tone: 'plain' } },
      after: { definitionId: card, variants: { tone: 'plain' } }
    });
  });

  it('falls back to the later start, then to a choice both offer, for a property whose value changed', () => {
    const { state, card } = project();
    const sized = (options: string[], start: string) => {
      const s = structuredClone(state) as ProjectState;
      s.components[card].properties.size = {
        type: 'enum',
        label: 'Size',
        default: start,
        options: options.map((value) => ({ value, label: value }))
      } as never;
      return s;
    };
    // The earlier start is gone from the later's choices, and the later's start is one the earlier offers.
    expect(comparisonSpecs(sized(['small', 'large'], 'small'), sized(['large', 'huge'], 'large'), card)).toMatchObject({
      before: { props: { size: 'large' } },
      after: { props: { size: 'large' } }
    });
    // Neither start is the other's, but a choice is both's.
    expect(comparisonSpecs(sized(['plain', 'shared'], 'plain'), sized(['bold', 'shared'], 'bold'), card)).toMatchObject({
      before: { props: { size: 'shared' } },
      after: { props: { size: 'shared' } }
    });
    expect(comparisonSpecs(sized(['plain'], 'plain'), sized(['bold'], 'bold'), card)).toEqual({
      error: expect.stringMatching(/Size property/)
    });
  });

  it('carries each revision’s own stylesheets, loading what they name from the project’s root, and the preview takes them from its folder', async () => {
    const { state, card } = project();
    const recoloured = apply(state, [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }]).state;
    const made = generateComponentPreview(recoloured, { definitionId: card }, { ownStyles: true });
    if ('error' in made) throw new Error(made.error);
    expect(OWN_STYLE_FILES).toEqual([...PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES]);
    for (const path of OWN_STYLE_FILES) expect(made.files.has(path), path).toBe(true);
    expect(made.files.get(PREVIEW_PROJECT_STYLES[0])).toContain('#123456');
    expect(made.files.get(PREVIEW_PROJECT_STYLES[0])).not.toMatch(/url\(['"]?\.\.\//);
    const earlier = generateComponentPreview(state, { definitionId: card }, { ownStyles: true });
    if ('error' in earlier) throw new Error(earlier.error);
    expect(earlier.files.get(PREVIEW_PROJECT_STYLES[0])).not.toContain('#123456');
    // An ordinary preview loads the project's own, as it is now.
    const plain = generateComponentPreview(state, { definitionId: card });
    if ('error' in plain) throw new Error(plain.error);
    for (const path of OWN_STYLE_FILES) expect(plain.files.has(path), path).toBe(false);

    expect(
      rootedUrls(
        `a { src: url('../fonts/x.woff2') } b { background: url("./y.png") } c { background: url(../../z.svg) } d { background: url(data:image/png;base64,AA) } e { background: url('/abs.png') } f { background: url(paper.png) } g { background: url(https://example.com/p.png) } h { fill: url(#grad) } i { background: url('grain.png') } j::after { content: "url(paper.png)" } /* url(note.png) */ [data-x='url(k.png)'] { color: red }`,
        'src/lib/siteorigin/styles/tokens.css'
      )
    ).toBe(
      `a { src: url('/src/lib/siteorigin/fonts/x.woff2') } b { background: url("/src/lib/siteorigin/styles/y.png") } c { background: url(/src/lib/z.svg) } d { background: url(data:image/png;base64,AA) } e { background: url('/abs.png') } f { background: url(/src/lib/siteorigin/styles/paper.png) } g { background: url(https://example.com/p.png) } h { fill: url(#grad) } i { background: url('/src/lib/siteorigin/styles/grain.png') } j::after { content: "url(paper.png)" } /* url(note.png) */ [data-x='url(k.png)'] { color: red }`
    );

    // The preview's page loads the copies in its folder, in the order the site's layout loads the project's.
    const dir = tempDir();
    const { key } = await writeComponentPreview(dir, made.files);
    const plugin = devPlugin(dir);
    const entry = plugin.load(`\0virtual:siteorigin-component-preview/${key}.js`) as string;
    const base = `/.siteorigin/cache/dev/isolated/${key}`;
    const order = [
      `"${base}/${PREVIEW_PROJECT_STYLES[0]}"`,
      `"${base}/${PREVIEW_PROJECT_STYLES[1]}"`,
      `"${base}/src/lib/siteorigin/styles/components.css"`,
      `"${base}/${PREVIEW_SITE_STYLES}"`,
      `import("${base}/${PREVIEW_MODULE}")`
    ].map((s) => entry.indexOf(s));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(entry).not.toContain(`"/${PREVIEW_PROJECT_STYLES[0]}"`);
    expect(plugin.load(`${dir}/.siteorigin/cache/dev/isolated/${key}/${PREVIEW_PROJECT_STYLES[0]}`)).toBe(
      made.files.get(PREVIEW_PROJECT_STYLES[0])
    );
    // Without copies of its own, the project's.
    const url = (rel: string) => `/k/${rel}`;
    expect(previewEntry('k'.repeat(16), url)).toContain(`"/${PREVIEW_PROJECT_STYLES[0]}"`);
    expect(previewEntry('k'.repeat(16), url, (rel) => rel === PREVIEW_SITE_STYLES)).toContain(`"/k/${PREVIEW_SITE_STYLES}"`);
  });

  it('carries the theme fonts its stylesheets load, as the theme’s pack has them', async () => {
    const { state, card } = project();
    const copies = packFileCopies(state);
    expect(copies.length).toBeGreaterThan(0);
    const made = generateComponentPreview(state, { definitionId: card }, { ownStyles: true });
    if ('error' in made) throw new Error(made.error);
    const tokens = made.files.get(PREVIEW_PROJECT_STYLES[0])!;
    expect(tokens).toContain(`url('/${copies[0].path}')`);
    const inlined = await inlinePackFonts(made.files, state, readPackFile);
    if ('error' in inlined) throw new Error(inlined.error);
    const css = inlined.files.get(PREVIEW_PROJECT_STYLES[0])!;
    // Each face its own file's bytes.
    const loaded = copies.filter((c) => tokens.includes(`url('/${c.path}')`));
    expect(loaded.length).toBeGreaterThan(1);
    for (const c of loaded)
      expect(css, c.path).toContain(`url('data:font/woff2;base64,${(await readPackFile(c.pack, c.file)).toString('base64')}')`);
    // Every face the stylesheet loads, not only the first.
    expect(css).not.toMatch(/url\(['"]?\/src\/lib\/siteorigin\/fonts\//);
    expect(css.match(/url\('data:font\//g)?.length).toBe(tokens.match(/url\('\/src\/lib\/siteorigin\/fonts\//g)?.length);
    // The rest of the preview is as it was.
    expect(inlined.files.get(PREVIEW_MODULE)).toBe(made.files.get(PREVIEW_MODULE));
    // A font that cannot be read leaves the preview unmade.
    expect(await inlinePackFonts(made.files, state, async () => Promise.reject(new Error('gone')))).toEqual({
      error: 'A font of the site could not be read: gone'
    });
  });
});

/** A PNG's bytes standing for a preview: its own module, component styles and token stylesheet, so each revision's tells apart. */
const pictureOf = (files: FileMap) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    createHash('sha256')
      .update(JSON.stringify([...files].filter(([p]) => p === PREVIEW_MODULE || p.endsWith('.css') || p.endsWith('.svelte')).sort()))
      .digest()
  ]);

/** A host whose camera "photographs" the preview's files (pictureOf), with hooks for failures and holding a picture back. */
function fakeHost(root: string | null, opts: { kept?: number; fail?: (shot: number) => CaptureResult | null; hold?: Promise<void> } = {}) {
  const prepared = new Map<string, FileMap>();
  const released: string[] = [];
  let n = 0;
  const host: TurnCaptureHost & { opening: string; prepared: typeof prepared; released: string[]; shots: number } = {
    opening: 'opening-1',
    prepared,
    released,
    shots: 0,
    current: () => (host.opening ? { opening: host.opening, cacheRoot: root } : null),
    server: async () => 'http://127.0.0.1:5173',
    prepare: async (state, spec) => {
      const made = generateComponentPreview(state, spec, { ownStyles: true });
      if ('error' in made) return { ok: false, message: made.error };
      const key = `preview${String(++n).padStart(9, '0')}`;
      prepared.set(key, made.files);
      return { ok: true, key, path: `/__siteorigin/component/${key}/`, definitionId: made.definitionId };
    },
    release: (key) => void released.push(key),
    capture: async (_server, path, frame) => {
      expect(frame).toBe('view');
      await opts.hold;
      const key = path.split('/').at(-2)!;
      const failed = opts.fail?.(++host.shots);
      if (failed) return failed;
      return { ok: true, png: pictureOf(prepared.get(key)!) };
    },
    persist: (at, record) => writeTurnCapture(at, record, opts.kept)
  };
  return host;
}

/** The pictures expected of `id` at a revision: its preview's files made as the pair's are. */
function expected(state: ProjectState, spec: ComponentPreviewSpec) {
  const made = generateComponentPreview(state, spec, { ownStyles: true });
  if ('error' in made) throw new Error(made.error);
  return `data:image/png;base64,${pictureOf(made.files).toString('base64')}`;
}

/** A turn that restyles the card, recodes the badge and changes the brand. */
function turn() {
  const { state, card, badge } = project();
  const after = apply(state, [
    restyle(card, rootOf(state, card), '#ff0000'),
    { type: 'component.updateSource', definitionId: badge, source: '<p class="badge loud">New!</p>\n' },
    { type: 'token.set', tokenId: 'color.brand', value: '#123456' }
  ]).state;
  return { before: state, after, card, badge };
}

describe('the pictures of a turn', () => {
  it('pictures a managed and a code component as each revision shows it, and keeps them in the editor’s cache', async () => {
    const root = tempDir();
    const host = fakeHost(root);
    const captures = new TurnCaptures(host);
    const { before, after, card, badge } = turn();
    const components = [
      { id: badge, name: 'Badge' },
      { id: card, name: 'Card' }
    ];
    captures.add('opening-1', { entryId: 'h1', runId: 'run_1', components, before, after });
    expect(await captures.read(root, 'opening-1', { entryId: 'h1', runId: 'run_1', components })).toEqual(
      components.map((c) => ({ definitionId: c.id, name: c.name, state: 'pending' }))
    );
    await captures.settled();
    const read = await captures.read(root, 'opening-1', { entryId: 'h1', runId: 'run_1', components });
    for (const [i, c] of components.entries()) {
      const specs = comparisonSpecs(before, after, c.id);
      if ('error' in specs) throw new Error(specs.error);
      const pair = read[i] as Extract<AiTurnCapture, { state: 'ready' }>;
      expect(pair).toMatchObject({ definitionId: c.id, name: c.name, state: 'ready' });
      // Each picture is of its own revision: the design or code, and the brand, as they were then.
      expect(pair.before).toBe(expected(before, specs.before));
      expect(pair.after).toBe(expected(after, specs.after));
      expect(pair.before).not.toBe(pair.after);
    }
    // Every preview made for them is let go.
    expect(host.released.sort()).toEqual([...host.prepared.keys()].sort());
    expect(host.prepared.size).toBe(4);
    // Kept in the editor's cache, which exports leave out.
    expect(readdirSync(join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR))).toHaveLength(2);
    // Another turn's step, or the same run under another step, reads as gone, never as these.
    expect(await captures.read(root, 'opening-1', { entryId: 'h2', runId: 'run_1', components })).toEqual(
      components.map((c) => ({ definitionId: c.id, name: c.name, state: 'gone' }))
    );
  });

  it('keeps the newest pairs only, and reads a pruned one as gone', async () => {
    const root = tempDir();
    const host = fakeHost(root, { kept: 3 });
    const captures = new TurnCaptures(host, 3);
    const { before, after, card } = turn();
    const components = [{ id: card, name: 'Card' }];
    for (let i = 1; i <= 5; i++) {
      captures.add('opening-1', { entryId: `h${i}`, runId: `run_${i}`, components, before, after });
      await captures.settled();
      // Kept one after another: the file kept first is the oldest.
      const file = join(
        root,
        '.siteorigin',
        'cache',
        TURN_CAPTURES_DIR,
        `${turnCaptureKey({ entryId: `h${i}`, runId: `run_${i}`, definitionId: card })}.json`
      );
      utimesSync(file, new Date(1_700_000_000_000 + i * 1000), new Date(1_700_000_000_000 + i * 1000));
    }
    const states = await Promise.all(
      [1, 2, 3, 4, 5].map(
        async (i) => (await captures.read(root, 'opening-1', { entryId: `h${i}`, runId: `run_${i}`, components }))[0].state
      )
    );
    // Pruned as the fourth and fifth were kept.
    expect(states).toEqual(['gone', 'gone', 'ready', 'ready', 'ready']);
    expect(readdirSync(join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR)).sort()).toEqual(
      [3, 4, 5].map((i) => `${turnCaptureKey({ entryId: `h${i}`, runId: `run_${i}`, definitionId: card })}.json`).sort()
    );
    expect(TURN_CAPTURES_KEPT).toBe(30);
    // A clock set back since never makes the pair just kept the one pruned: the oldest of the others goes.
    const ahead = (i: number) => new Date(Date.now() + 86_400_000 + i * 1000);
    for (const i of [3, 4, 5])
      utimesSync(
        join(
          root,
          '.siteorigin',
          'cache',
          TURN_CAPTURES_DIR,
          `${turnCaptureKey({ entryId: `h${i}`, runId: `run_${i}`, definitionId: card })}.json`
        ),
        ahead(i),
        ahead(i)
      );
    captures.add('opening-1', { entryId: 'h6', runId: 'run_6', components, before, after });
    await captures.settled();
    const later = await Promise.all(
      [3, 4, 5, 6].map(async (i) => (await captures.read(root, 'opening-1', { entryId: `h${i}`, runId: `run_${i}`, components }))[0].state)
    );
    expect(later).toEqual(['gone', 'ready', 'ready', 'ready']);
    // Nor the one kept before it, while the clock is still behind.
    captures.add('opening-1', { entryId: 'h7', runId: 'run_7', components, before, after });
    await captures.settled();
    const still = await Promise.all(
      [4, 5, 6, 7].map(async (i) => (await captures.read(root, 'opening-1', { entryId: `h${i}`, runId: `run_${i}`, components }))[0].state)
    );
    expect(still).toEqual(['gone', 'ready', 'ready', 'ready']);
    // Waiting pairs are bounded too: the oldest beyond the bound are let go, and read as gone.
    let release!: () => void;
    const held = new TurnCaptures(fakeHost(root, { kept: 3, hold: new Promise<void>((r) => (release = r)) }), 3);
    for (let i = 21; i <= 25; i++) held.add('opening-1', { entryId: `h${i}`, runId: `run_${i}`, components, before, after });
    // Begun once the turn that asked has finished: the queue starts a moment later.
    await new Promise((r) => setTimeout(r, 20));
    for (let i = 26; i <= 27; i++) held.add('opening-1', { entryId: `h${i}`, runId: `run_${i}`, components, before, after });
    const waiting = await Promise.all(
      [21, 22, 23, 24, 25, 26, 27].map(
        async (i) => (await held.read(root, 'opening-1', { entryId: `h${i}`, runId: `run_${i}`, components }))[0].state
      )
    );
    // Of the first five, the oldest two were let go before the queue began and the third is being taken; of the three
    // waiting behind it once two more came, the oldest was let go.
    expect(waiting).toEqual(['gone', 'gone', 'pending', 'gone', 'pending', 'pending', 'pending']);
    release();
    await held.settled();
  });

  it('keeps why a render failed, showing neither picture, and tries a failure that may not be the component’s once more', async () => {
    const root = tempDir();
    const { before, after, card, badge } = turn();
    const components = [{ id: badge, name: 'Badge' }];
    // The code throws after the change: the second picture is not taken.
    const throwing = fakeHost(root, { fail: (n) => (n === 2 ? { ok: false, message: 'The component could not be shown: boom' } : null) });
    const captures = new TurnCaptures(throwing);
    captures.add('opening-1', { entryId: 'h1', runId: 'run_1', components, before, after });
    await captures.settled();
    expect(await captures.read(root, 'opening-1', { entryId: 'h1', runId: 'run_1', components })).toEqual([
      { definitionId: badge, name: 'Badge', state: 'failed', message: 'After the change: The component could not be shown: boom' }
    ]);
    expect(throwing.shots).toBe(2);
    expect(throwing.released).toHaveLength(2);

    // A preview that did not load is tried once more, both pictures again, then kept as failed.
    const flaky = fakeHost(root, {
      fail: (n) => (n === 1 ? { ok: false, message: 'The component preview did not load.', transient: true } : null)
    });
    const retried = new TurnCaptures(flaky);
    retried.add('opening-1', { entryId: 'h2', runId: 'run_2', components: [{ id: card, name: 'Card' }], before, after });
    await retried.settled();
    expect(
      (await retried.read(root, 'opening-1', { entryId: 'h2', runId: 'run_2', components: [{ id: card, name: 'Card' }] }))[0].state
    ).toBe('ready');
    expect(flaky.shots).toBe(3);
    // One that fails as the second picture is taken takes both again, so the two come from one preview server.
    const late = fakeHost(root, {
      fail: (n) => (n === 2 ? { ok: false, message: 'The component preview did not load.', transient: true } : null)
    });
    const again = new TurnCaptures(late);
    again.add('opening-1', { entryId: 'h5', runId: 'run_5', components: [{ id: card, name: 'Card' }], before, after });
    await again.settled();
    expect(
      (await again.read(root, 'opening-1', { entryId: 'h5', runId: 'run_5', components: [{ id: card, name: 'Card' }] }))[0].state
    ).toBe('ready');
    expect(late.shots).toBe(4);
    expect(late.released).toHaveLength(4);
    const down = fakeHost(root, { fail: () => ({ ok: false, message: 'The component preview did not load.', transient: true }) });
    const failing = new TurnCaptures(down);
    failing.add('opening-1', { entryId: 'h3', runId: 'run_3', components: [{ id: card, name: 'Card' }], before, after });
    await failing.settled();
    expect(
      (await failing.read(root, 'opening-1', { entryId: 'h3', runId: 'run_3', components: [{ id: card, name: 'Card' }] }))[0]
    ).toMatchObject({ state: 'failed', message: 'The component preview did not load.' });
    expect(down.shots).toBe(2);

    // Two revisions that cannot show the same thing are kept as failed, with why, and nothing is photographed.
    const replaced = structuredClone(after) as ProjectState;
    replaced.components[card].variantAxes!.tone = { label: 'Tone', default: 'calm', options: { calm: { label: 'Calm' } } } as never;
    const unmatched = fakeHost(root);
    const none = new TurnCaptures(unmatched);
    none.add('opening-1', { entryId: 'h4', runId: 'run_4', components: [{ id: card, name: 'Card' }], before, after: replaced });
    await none.settled();
    expect(
      (await none.read(root, 'opening-1', { entryId: 'h4', runId: 'run_4', components: [{ id: card, name: 'Card' }] }))[0]
    ).toMatchObject({ state: 'failed', message: expect.stringMatching(/Tone variant/) });
    expect(unmatched.shots).toBe(0);
  });

  it('lets go of what was still to take when the project closes or another opens, keeping nothing for it', async () => {
    const root = tempDir();
    let release!: () => void;
    const host = fakeHost(root, { hold: new Promise<void>((r) => (release = r)) });
    const captures = new TurnCaptures(host);
    const { before, after, card, badge } = turn();
    const components = [
      { id: badge, name: 'Badge' },
      { id: card, name: 'Card' }
    ];
    captures.add('opening-1', { entryId: 'h1', runId: 'run_1', components, before, after });
    await new Promise((r) => setTimeout(r, 20));
    // Closed and opened again: the same opening's name, a new count.
    captures.forget();
    release();
    await captures.settled();
    expect(existsSync(join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR))).toBe(false);
    expect(host.released.sort()).toEqual([...host.prepared.keys()].sort());
    expect(await captures.read(root, 'opening-1', { entryId: 'h1', runId: 'run_1', components })).toEqual(
      components.map((c) => ({ definitionId: c.id, name: c.name, state: 'gone' }))
    );
    // Another project opened meanwhile: nothing is kept for the one the turn was made in.
    let hold!: () => void;
    const switched = fakeHost(root, { hold: new Promise<void>((r) => (hold = r)) });
    const other = new TurnCaptures(switched);
    other.add('opening-1', { entryId: 'h2', runId: 'run_2', components, before, after });
    await new Promise((r) => setTimeout(r, 20));
    switched.opening = 'opening-2';
    hold();
    await other.settled();
    expect(existsSync(join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR))).toBe(false);
    expect(switched.released.sort()).toEqual([...switched.prepared.keys()].sort());
    // A pair let go while it waits for a preview stops waiting.
    const waiting = fakeHost(root);
    waiting.server = async (wanted) => {
      while (wanted()) await new Promise((r) => setTimeout(r, 5));
      return null;
    };
    const idle = new TurnCaptures(waiting);
    idle.add('opening-1', { entryId: 'h3', runId: 'run_3', components, before, after });
    await new Promise((r) => setTimeout(r, 20));
    idle.forget();
    await idle.settled();
    expect(waiting.shots).toBe(0);
    // A project this app may not write to keeps none.
    const readOnly = new TurnCaptures(fakeHost(null));
    readOnly.add('opening-1', { entryId: 'h1', runId: 'run_1', components, before, after });
    await readOnly.settled();
    expect(existsSync(join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR))).toBe(false);
  });

  it('reads only a file the editor wrote of exactly that pair', async () => {
    const root = tempDir();
    const id = { entryId: 'h1', runId: 'run_1', definitionId: 'cmp_card' };
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
    const record: TurnCaptureRecord = { ...id, name: 'Card', before: png, after: png };
    await writeTurnCapture(root, record);
    expect(await readTurnCapture(root, id)).toEqual(record);
    const file = join(root, '.siteorigin', 'cache', TURN_CAPTURES_DIR, `${turnCaptureKey(id)}.json`);
    // Another pair's file under this one's name, half a pair, or something else altogether.
    const notPng = Buffer.from('GIF89a, not a PNG at all').toString('base64');
    for (const body of [
      { ...record, runId: 'run_2' },
      { ...record, entryId: 'h2' },
      { ...record, definitionId: 'cmp_other' },
      { ...id, name: 'Card', before: png },
      { ...id, name: 'Card', before: 'not a picture', after: png },
      { ...id, name: 'Card', before: png, after: notPng },
      { ...id, name: 'Card', before: notPng, after: png },
      'x'
    ]) {
      writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
      expect(await readTurnCapture(root, id)).toBeNull();
    }
  });
});
