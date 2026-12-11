/**
 * Copy component in one project, Paste in another (#3475): Copy captures the component with what it places, its site
 * styles and its pictures, so the paste still works once the project it was copied in has closed (and its folder has
 * gone). The paste follows the package import's rules (#3468): absent, it lands; identical, the one here is used;
 * changed here, it is kept beside it as "Pricing card 2". It is one History step, and what stays behind is said.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentCopy, SavedInsertPlace } from '@shared/api';
import type { VariantRequest } from '../../src/main/project/media-client';

/** Electron's utility process: the preview's worker, which starts at once, and the media worker, run inline. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type?: string } & Partial<VariantRequest>) {
    if (m.type === 'start') return queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') return void this.kill();
    if (m.type === undefined)
      void import('../../src/main/project/image-variants')
        .then(({ handleVariantRequest }) => handleVariantRequest(m as VariantRequest))
        .then((r) => this.emit('message', r));
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '', answers: [] as number[], asked: [] as string[] }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async (_w: unknown, o: { message: string }) => {
      env.asked.push(o.message);
      return { response: env.answers.shift() ?? 0 };
    }
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { validateState } = await import('@pipeline/validate');
const { ProjectSession } = await import('../../src/main/project/session');
const { importAsset, stopMediaWorker } = await import('../../src/main/project/assets');
const { collectionsRead } = await import('@engine/component-package');
const { Controller } = await import('../../src/main/controller');
const { updateSettings } = await import('../../src/main/settings');
const { installComponent } = await import('@engine/install');
const { themeUpdates } = await import('@engine/theme-updates');
const { findTheme } = await import('@catalogue/index');
const { definitionHash } = await import('@shared/definition-hash');

type Session = InstanceType<typeof ProjectSession>;
type Ctl = InstanceType<typeof Controller>;

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const controllers: Ctl[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  env.answers = [];
  env.asked = [];
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

const ok = <T extends { ok: boolean; error?: { message: string } }>(r: T): T => {
  expect(r.ok, r.error?.message).toBe(true);
  return r;
};
const home = (s: Session) => ({ kind: 'page' as const, id: s.state.site.homePageId });
const png = (color: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: color } })
    .png()
    .toBuffer();

/** A project folder made from a blank site, closed, ready for the Controller to open, after `build` has run on it. */
async function projectFolder(name: string, build?: (s: Session) => Promise<void>): Promise<string> {
  const dir = tmp('so-cross-paste-');
  const s = await ProjectSession.create(dir, createStarterState('blank', name, false));
  await build?.(s);
  await s.close();
  return dir;
}

/**
 * "Pricing card" on a blank site: the theme's Section holding a "Plan title" component of the project's own (a heading
 * in the site's own Sea colour), a picture from the library, and a button that goes to the site's About page.
 */
async function pricingCard(s: Session): Promise<void> {
  const owner = home(s);
  const file = join(tmp('so-cross-paste-img-'), 'Waves.png');
  writeFileSync(file, await png('#0a6e8a'));
  const { record } = await importAsset(s.dir, file, Object.values(s.state.assets.assets));
  ok(await s.apply({ operations: [{ type: 'asset.add', asset: record }] }, { label: 'Import image' }));
  const token = ok(
    await s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add style' })
  ).results![0].tokenId as string;
  const about = ok(await s.apply({ operations: [{ type: 'page.create', title: 'About' }] }, { label: 'Page' })).results![0]
    .pageId as string;
  const section = ok(
    await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
  ).results![0].nodeId as string;
  const filled = ok(
    await s.apply(
      {
        operations: [
          { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Pro plan' },
          { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' },
          { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'button', text: 'About us' }
        ]
      },
      { label: 'Fill' }
    )
  );
  const [heading, image, button] = filled.results!.map((r) => r.nodeId as string);
  ok(
    await s.apply(
      {
        operations: [
          { type: 'node.setStyle', owner, nodeId: heading, scope: 'base', property: 'color', value: { token } },
          { type: 'node.setContent', owner, nodeId: image, field: 'image', value: { assetId: record.id, alt: 'Waves' } },
          { type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'page', target: about } }
        ]
      },
      { label: 'Style' }
    )
  );
  ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: heading, name: 'Plan title' }] }, { label: 'Create' })
  );
  ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Pricing card' }] }, { label: 'Create' })
  );
}

async function opened(dir: string): Promise<Ctl> {
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return c;
}

const named = (s: Session, name: string) => Object.values(s.state.components).filter((d) => d.name === name);
const counts = (s: Session) => ({
  components: Object.keys(s.state.components).length,
  styles: s.state.tokens.custom.length,
  images: Object.keys(s.state.assets.assets).length
});
const steps = (s: Session) => s.historyInfo().entries.filter((e) => e.applied);
const atEnd = (s: Session): SavedInsertPlace => ({ owner: home(s), parentId: null });

/** Copy component in the project `c` has open: what the app's clipboard would hold, the capture included. */
async function copy(c: Ctl, name: string) {
  const def = named(c.session!, name)[0];
  const r = await c.copyComponent(def.id, c.openingKey!);
  if (!r.ok) throw new Error(r.message);
  return { copy: r.copy, ...(r.capture ? { capture: r.capture } : {}) } as {
    copy: ComponentCopy;
    capture?: NonNullable<Extract<typeof r, { ok: true }>['capture']>;
  };
}

describe('pasting a copied component into another project (#3475)', () => {
  it('pastes after the source has closed and its folder has gone: absent, identical, then changed here, each one step', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const source = await projectFolder('Source', pricingCard);
    const target = await projectFolder('Target');
    const c = await opened(source);
    const held = await copy(c, 'Pricing card');
    expect(held.copy).toMatchObject({ kind: 'component', label: 'Pricing card', role: 'section', dir: source });
    expect(held.capture).toMatchObject({ ok: true, links: 1, collections: [] });
    expect(held.copy.stays).toBeUndefined();
    // The source closes as the target opens, and is then gone altogether: the copy needs nothing of it.
    expect((await c.trustAndOpen(target)).ok).toBe(true);
    rmSync(source, { recursive: true, force: true });
    const s = c.session!;
    const before = counts(s);
    const n = steps(s).length;
    // The theme's Section the card is built on is installed with it, as Insert installs it, when it isn't here yet.
    const section = Object.values(s.state.components).some((d) => d.componentId === 'layout.section') ? 0 : 1;

    // Absent: it lands, with its nested component, its style and its picture, placed, as one step named for the paste.
    const first = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(first).toMatchObject({
      ok: true,
      name: 'Pricing card',
      notes: ['A link to pages or documents of the site it was copied from was left out.']
    });
    const card = s.state.components[first.definitionId!];
    expect(card).toMatchObject({ owner: 'project', name: 'Pricing card', provenance: { importedFrom: held.copy.definitionId } });
    expect(s.state.pages[home(s).id].nodes[first.nodeId!]).toMatchObject({ kind: 'instance', definitionId: card.id });
    expect(counts(s)).toEqual({ components: before.components + 2 + section, styles: before.styles + 1, images: before.images + 1 });
    expect(named(s, 'Plan title')).toHaveLength(1);
    expect(steps(s)).toHaveLength(n + 1);
    expect(steps(s).at(-1)?.label).toBe('Paste Pricing card');
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
    // One Undo takes it all back: the placement, the components, the style and the picture's record.
    ok(await s.undo());
    expect(counts(s)).toEqual(before);
    expect(s.state.pages[home(s).id].nodes[first.nodeId!]).toBeUndefined();
    ok(await s.redo());
    const landed = counts(s);

    // Identical: the one here is used, and only a placement is added, at the place planned for landing as it.
    const atStart = { definitionId: card.id, place: { owner: home(s), parentId: null, index: 0 } };
    const again = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision, atStart);
    expect(again).toMatchObject({ ok: true, definitionId: card.id, name: 'Pricing card' });
    expect(again.nodeId).not.toBe(first.nodeId);
    expect(s.state.pages[home(s).id].rootIds[0]).toBe(again.nodeId);
    expect(counts(s)).toEqual(landed);
    ok(await s.undo());
    expect(s.state.pages[home(s).id].nodes[again.nodeId!]).toBeUndefined();
    expect(s.state.components[card.id]).toEqual(card);

    // Changed here since: the copy lands beside it as "Pricing card 2", and the one here is left as it is.
    const title = named(s, 'Plan title')[0];
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.setStyle',
              owner: { kind: 'component', id: title.id },
              nodeId: title.tree!.rootIds[0],
              scope: 'base',
              property: 'color',
              value: '#123456'
            }
          ]
        },
        { label: 'Recolour' }
      )
    );
    const edited = s.state.components[card.id];
    const kept = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision, atStart);
    expect(kept).toMatchObject({ ok: true, name: 'Pricing card 2' });
    expect(kept.definitionId).not.toBe(card.id);
    // Not the component the place beside was planned for: it goes where one of another goes.
    expect(s.state.pages[home(s).id].rootIds.at(-1)).toBe(kept.nodeId);
    expect(s.state.components[card.id]).toEqual(edited);
    expect(named(s, 'Plan title 2')).toHaveLength(1);
    expect(steps(s).at(-1)?.label).toBe('Paste Pricing card');
    ok(await s.undo());
    expect(named(s, 'Pricing card 2')).toEqual([]);
    expect(s.state.components[card.id]).toEqual(edited);
  });

  it('refuses a project that changed since the place was worked out, and the project it was copied in', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const source = await projectFolder('Source', pricingCard);
    const c = await opened(source);
    const held = await copy(c, 'Pricing card');
    // In its own project, the editor places the component itself: never a copy of it.
    const own = c.session!;
    expect(await c.pasteComponent(held, atEnd(own), c.openingKey!, own.revision)).toMatchObject({ ok: false });
    expect(named(own, 'Pricing card')).toHaveLength(1);
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    const at = s.revision;
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at - 1)).toMatchObject({
      ok: false,
      stale: true,
      message: expect.stringMatching(/pasted\. Paste it again/)
    });
    expect(await c.pasteComponent(held, atEnd(s), 'another opening', at)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/closed/)
    });
    expect(s.revision).toBe(at);
  });

  it('says why one that can’t travel pastes only where it was copied', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const source = await projectFolder('Source', pricingCard);
    const c = await opened(source);
    // The card's picture is gone from the folder: the copy still pastes here, and says why it can't go elsewhere.
    const card = named(c.session!, 'Pricing card')[0];
    const image = Object.values(c.session!.state.assets.assets).find((a) => a.kind === 'image')!;
    rmSync(join(source, image.file));
    const stuck = await copy(c, 'Pricing card');
    expect(stuck.copy.definitionId).toBe(card.id);
    expect(stuck.capture).toMatchObject({ ok: false, message: expect.stringMatching(/Waves/) });
    // The editor is told why, at Copy; a copy that travels says nothing of the kind.
    expect(stuck.copy.stays).toBe((stuck.capture as { message: string }).message);
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    const at = s.revision;
    expect(await c.pasteComponent(stuck, atEnd(s), c.openingKey!, at)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^Nothing was pasted\. Pricing card can’t go into another project: The image “Waves/)
    });
    expect(s.revision).toBe(at);
  });

  it('refuses a design that lists the entries of a collection this project lacks, naming it, and pastes where it has one', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const withPosts = async (s: Session) =>
      void ok(await s.apply({ operations: [{ type: 'collection.create', collectionId: 'posts', name: 'Journal' }] }, { label: 'Blog' }));
    const source = await projectFolder('Source', async (s) => {
      await withPosts(s);
      const owner = home(s);
      const box = ok(
        await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }] }, { label: 'Box' })
      ).results![0].nodeId as string;
      const loop = ok(
        await s.apply(
          { operations: [{ type: 'node.insert', owner, parentId: box, primitive: 'repeat', query: { collectionId: 'posts' } }] },
          { label: 'Loop' }
        )
      ).results![0].nodeId as string;
      ok(
        await s.apply(
          { operations: [{ type: 'node.insert', owner, parentId: loop, primitive: 'heading', text: 'Post' }] },
          { label: 'Title' }
        )
      );
      ok(
        await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: box, name: 'Latest posts' }] }, { label: 'Create' })
      );
    });
    const c = await opened(source);
    const held = await copy(c, 'Latest posts');
    expect(held.capture).toMatchObject({ ok: true, collections: [{ id: 'posts', name: 'Journal', by: 'Latest posts' }] });
    expect((await c.trustAndOpen(await projectFolder('Without posts'))).ok).toBe(true);
    let s = c.session!;
    const at = s.revision;
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at)).toEqual({
      ok: false,
      message:
        'Nothing was pasted. Latest posts shows the entries of “Journal”, a collection of the site it was copied from that this project doesn’t have.'
    });
    expect(s.revision).toBe(at);
    // A project with a collection of that ID lists its own entries there.
    expect((await c.trustAndOpen(await projectFolder('With posts', withPosts))).ok).toBe(true);
    s = c.session!;
    const r = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(r).toMatchObject({ ok: true, name: 'Latest posts' });
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('asks before code comes in, and needs Developer mode for it', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    await updateSettings({ developerMode: true });
    const source = await projectFolder('Source', async (s) => {
      ok(
        await s.apply(
          {
            operations: [
              {
                type: 'component.createCode',
                name: 'Badge',
                source: `<script>\n  let { label = 'New' } = $props();\n</script>\n\n<span>{label}</span>\n`,
                properties: { label: { type: 'string', label: 'Label', default: 'New' } }
              }
            ]
          },
          { label: 'Code', codeAllowed: true }
        )
      );
    });
    const c = await opened(source);
    const held = await copy(c, 'Badge');
    expect(held.capture).toMatchObject({ ok: true });
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    const at = s.revision;
    await updateSettings({ developerMode: false });
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Developer mode/)
    });
    await updateSettings({ developerMode: true });
    // Cancel at the question lands nothing.
    env.answers = [0];
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at)).toEqual({ ok: false });
    expect(env.asked).toEqual(['“Badge” includes code']);
    expect(s.revision).toBe(at);
    env.answers = [1];
    const r = await c.pasteComponent(held, atEnd(s), c.openingKey!, at);
    expect(r).toMatchObject({ ok: true, name: 'Badge' });
    expect(s.state.components[r.definitionId!]).toMatchObject({ kind: 'code', owner: 'project' });
    expect(steps(s).at(-1)?.label).toBe('Paste Badge');
  });
});

/** A project folder made from a blank site of the theme `themeId` (the default theme when not named), with `edit` made to its state first. */
async function projectFrom(name: string, themeId?: string, edit?: (state: Session['state']) => void): Promise<string> {
  const dir = tmp('so-cross-paste-');
  const state = createStarterState('blank', name, false, themeId);
  edit?.(state);
  const s = await ProjectSession.create(dir, state);
  await s.close();
  return dir;
}

/** The theme's Pricing placed on the home page of a blank Foundation site, as Insert places it. */
const withPricing = async (s: Session) =>
  void ok(
    await s.apply(
      { operations: [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'pricing.plans' }] },
      { label: 'Insert' }
    )
  );
const PRICING = 'foundation.pricing.plans';

describe('pasting a theme’s component into another project (#3480)', () => {
  it('places the theme’s own version where the project uses the theme, installing it on first use, as one step', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const c = await opened(await projectFolder('Source', withPricing));
    const source = c.session!.state.components[PRICING];
    expect(source).toMatchObject({ owner: 'theme', name: 'Pricing' });
    const held = await copy(c, 'Pricing');
    const version = c.session!.state.themeLock.components[PRICING].version;
    expect(held.copy.theme).toEqual({
      packId: 'foundation',
      packName: 'Foundation',
      componentId: 'pricing.plans',
      version,
      hash: definitionHash(source)
    });
    expect(held.copy.stays).toBeUndefined();
    // Nothing of the project's own is captured: the theme has it.
    expect(held.capture).toBeUndefined();

    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    expect(Object.hasOwn(s.state.components, PRICING)).toBe(false);
    const before = Object.keys(s.state.components).length;
    const n = steps(s).length;
    const first = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    // The same version: placed, with nothing to say.
    expect(first).toMatchObject({ ok: true, definitionId: PRICING, name: 'Pricing' });
    expect(first.notes).toBeUndefined();
    // Installed from the theme, as Insert installs it: the theme's original, locked to its version, never a project copy.
    expect(s.state.components[PRICING]).toEqual(source);
    expect(s.state.themeLock.components[PRICING]).toMatchObject({ componentId: 'pricing.plans', version, hash: definitionHash(source) });
    expect(Object.values(s.state.components).filter((d) => d.owner === 'project')).toEqual([]);
    expect(Object.keys(s.state.components)).toHaveLength(before + 1);
    expect(s.state.pages[home(s).id].nodes[first.nodeId!]).toMatchObject({ kind: 'instance', definitionId: PRICING });
    expect(s.state.pages[home(s).id].rootIds.at(-1)).toBe(first.nodeId);
    expect(steps(s)).toHaveLength(n + 1);
    expect(steps(s).at(-1)?.label).toBe('Paste Pricing');
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
    // One Undo takes back the placement and the install.
    ok(await s.undo());
    expect(Object.hasOwn(s.state.components, PRICING)).toBe(false);
    expect(Object.hasOwn(s.state.themeLock.components, PRICING)).toBe(false);
    ok(await s.redo());
    // Installed now: another paste places the one here again, at the start this time.
    const again = await c.pasteComponent(held, { owner: home(s), parentId: null, index: 0 }, c.openingKey!, s.revision);
    expect(again).toMatchObject({ ok: true, definitionId: PRICING });
    expect(s.state.pages[home(s).id].rootIds[0]).toBe(again.nodeId);
    expect(Object.keys(s.state.components)).toHaveLength(before + 1);
    // A project changed since the place was worked out refuses it, as any paste does.
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision - 1)).toMatchObject({ ok: false, stale: true });
  });

  it('places a block straight onto a page in a section of its own, as Insert does', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const c = await opened(
      await projectFolder('Source', async (s) => {
        const section = ok(
          await s.apply(
            { operations: [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'layout.section' }] },
            { label: 'Section' }
          )
        ).results![0].nodeId as string;
        ok(
          await s.apply(
            { operations: [{ type: 'node.insert', owner: home(s), parentId: section, slot: 'content', componentId: 'block.callout' }] },
            { label: 'Callout' }
          )
        );
      })
    );
    const held = await copy(c, 'Callout box');
    expect(held.copy).toMatchObject({ role: 'element', theme: { componentId: 'block.callout' } });
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    const r = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(r).toMatchObject({ ok: true, definitionId: 'foundation.block.callout' });
    const nodes = s.state.pages[home(s).id].nodes;
    const wrapper = nodes[s.state.pages[home(s).id].rootIds.at(-1)!];
    expect(wrapper).toMatchObject({ kind: 'instance', definitionId: 'foundation.layout.section', slots: { content: [r.nodeId] } });
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('places the version this project has, saying it differs, and that version keeps receiving the theme’s updates', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const c = await opened(await projectFolder('Source', withPricing));
    const held = await copy(c, 'Pricing');
    // The target has Pricing from an earlier release of the theme, which a theme update would bring up to date.
    const target = await projectFrom('Target', undefined, (state) => {
      installComponent(state, 'pricing.plans');
      const def = state.components[PRICING];
      def.provenance = { ...def.provenance!, packVersion: '0.0.9' };
      state.themeLock.components[PRICING] = { ...state.themeLock.components[PRICING], version: '0.0.9', hash: definitionHash(def) };
    });
    expect((await c.trustAndOpen(target)).ok).toBe(true);
    const s = c.session!;
    const older = structuredClone(s.state.components[PRICING]);
    expect(themeUpdates(s.state).available).toMatchObject([{ id: PRICING, name: 'Pricing' }]);
    const before = Object.keys(s.state.components).length;
    const r = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(r).toMatchObject({
      ok: true,
      definitionId: PRICING,
      notes: [`Placed this project’s version of Pricing, from Foundation 0.0.9. The copy was from Foundation ${held.copy.theme!.version}.`]
    });
    // Its own version, unchanged by the paste, and still the theme's: the update is still on offer.
    expect(s.state.components[PRICING]).toEqual(older);
    expect(Object.keys(s.state.components)).toHaveLength(before);
    expect(themeUpdates(s.state).available).toMatchObject([{ id: PRICING, name: 'Pricing' }]);
    expect(s.state.pages[home(s).id].nodes[r.nodeId!]).toMatchObject({ kind: 'instance', definitionId: PRICING });
    // The theme update reaches the pasted placement too: it is the theme's Pricing, brought up to date.
    ok(await s.apply({ operations: [{ type: 'theme.refresh' }] }, { label: 'Update' }));
    expect(s.state.components[PRICING]).toEqual(findTheme('foundation')!.components.find((d) => d.id === PRICING));
    expect(s.state.themeLock.components[PRICING]).toMatchObject({ version: held.copy.theme!.version });
    expect(s.state.pages[home(s).id].nodes[r.nodeId!]).toMatchObject({ kind: 'instance', definitionId: PRICING });
  });

  it('refuses where the project doesn’t use the theme, or has changed its version outside the theme', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    const c = await opened(await projectFolder('Source', withPricing));
    const held = await copy(c, 'Pricing');
    // Another theme, which has a Pricing of its own: not this one, so nothing is placed.
    expect(findTheme('foundation-alt')?.components.some((d) => d.componentId === 'pricing.plans')).toBe(true);
    expect((await c.trustAndOpen(await projectFrom('Elsewhere', 'foundation-alt'))).ok).toBe(true);
    let s = c.session!;
    let at = s.revision;
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at)).toEqual({
      ok: false,
      message: 'Nothing was pasted. Pricing comes with the Foundation theme, which this project doesn’t use.'
    });
    expect(s.revision).toBe(at);
    expect(Object.values(s.state.components).some((d) => d.componentId === 'pricing.plans')).toBe(false);
    // Another theme's site that already places Foundation's Pricing uses that theme for it: the one there is placed.
    const mixed = await projectFrom('Mixed', 'foundation-alt', (state) => void installComponent(state, 'pricing.plans', 'foundation'));
    expect((await c.trustAndOpen(mixed)).ok).toBe(true);
    s = c.session!;
    const placed = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(placed).toMatchObject({ ok: true, definitionId: PRICING });
    expect(placed.notes).toBeUndefined();
    // The theme's Pricing here was changed outside the theme: it is no longer the original, and isn't placed as one.
    const changed = await projectFrom('Changed', undefined, (state) => {
      installComponent(state, 'pricing.plans');
      state.components[PRICING].description = 'Edited by hand.';
    });
    expect((await c.trustAndOpen(changed)).ok).toBe(true);
    s = c.session!;
    at = s.revision;
    expect(await c.pasteComponent(held, atEnd(s), c.openingKey!, at)).toEqual({
      ok: false,
      message:
        'Nothing was pasted. This project’s Pricing was changed outside the Foundation theme, so it is no longer the theme’s own Pricing.'
    });
    expect(s.revision).toBe(at);
    // Copied from there, it pastes in its own project only, and says why at Copy.
    const stuck = await copy(c, 'Pricing');
    expect(stuck.copy.stays).toBe('Its design was changed outside the Foundation theme, so it is no longer the theme’s own Pricing.');
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    s = c.session!;
    at = s.revision;
    expect(await c.pasteComponent(stuck, atEnd(s), c.openingKey!, at)).toEqual({
      ok: false,
      message: `Nothing was pasted. Pricing can’t go into another project: ${stuck.copy.stays}`
    });
    expect(s.revision).toBe(at);
  });

  it('pastes the author’s own version of a theme component as a component of the project’s own, never the theme original', async () => {
    env.userData = tmp('so-cross-paste-userdata-');
    await updateSettings({ developerMode: true });
    const c = await opened(
      await projectFolder('Source', async (s) => {
        await withPricing(s);
        ok(
          await s.apply(
            { operations: [{ type: 'component.duplicate', definitionId: PRICING, name: 'Our pricing' }] },
            { label: 'Duplicate', codeAllowed: true }
          )
        );
      })
    );
    const mine = named(c.session!, 'Our pricing')[0];
    expect(mine).toMatchObject({ owner: 'project' });
    const held = await copy(c, 'Our pricing');
    expect(held.copy.theme).toBeUndefined();
    expect(held.capture).toMatchObject({ ok: true });
    expect((await c.trustAndOpen(await projectFolder('Target'))).ok).toBe(true);
    const s = c.session!;
    env.answers = [1];
    const r = await c.pasteComponent(held, atEnd(s), c.openingKey!, s.revision);
    expect(r).toMatchObject({ ok: true, name: 'Our pricing' });
    expect(r.definitionId).not.toBe(PRICING);
    expect(s.state.components[r.definitionId!]).toMatchObject({
      owner: 'project',
      name: 'Our pricing',
      provenance: { importedFrom: mine.id }
    });
    // The theme's original isn't what landed, nor installed for it.
    expect(Object.hasOwn(s.state.components, PRICING)).toBe(false);
    expect(steps(s).at(-1)?.label).toBe('Paste Our pricing');
  });
});

describe('the collections a copied design reads (#3475)', () => {
  it('names each once: a loop’s, a connected list’s, a form question’s, and the one a list of posts is set to', () => {
    const state = createStarterState('blank', 'Source', false);
    state.collections = {
      posts: { settings: { name: 'Journal' } },
      team: { settings: { name: 'People' } }
    } as unknown as typeof state.collections;
    const feed = {
      id: 'feed',
      name: 'Post list',
      properties: { posts: { type: 'list', feed: 'entries', item: {} }, collection: { type: 'string', default: '' } },
      tree: { rootIds: [], nodes: {} }
    };
    const pinned = {
      ...feed,
      id: 'pinned',
      name: 'Team list',
      properties: { ...feed.properties, collection: { type: 'string', default: 'team' } }
    };
    const card = {
      id: 'card',
      name: 'Card',
      properties: {},
      tree: {
        rootIds: ['loop'],
        nodes: {
          loop: { id: 'loop', kind: 'repeat', list: { $query: { collectionId: 'posts' } }, children: [] },
          list: {
            id: 'list',
            kind: 'instance',
            definitionId: 'other',
            props: {},
            listSources: { people: { query: { collectionId: 'team' }, fields: {} } }
          },
          form: {
            id: 'form',
            kind: 'instance',
            definitionId: 'other',
            props: {},
            choiceSources: { q1: { query: { collectionId: 'events' }, labelField: 'title' } }
          },
          news: { id: 'news', kind: 'instance', definitionId: 'feed', props: { collection: 'news' } },
          any: { id: 'any', kind: 'instance', definitionId: 'feed', props: {} }
        }
      }
    };
    expect(collectionsRead(state, [card, feed, pinned] as never, 'card')).toEqual([
      { id: 'posts', name: 'Journal', by: 'Card' },
      { id: 'team', name: 'People', by: 'Card' },
      { id: 'events', name: 'events', by: 'Card' },
      { id: 'news', name: 'news', by: 'Card' }
    ]);
    // A list of posts with no collection of its own lists whichever the project has: it needs none.
    expect(
      collectionsRead(state, [{ ...card, tree: { rootIds: ['any'], nodes: { any: card.tree.nodes.any } } }, feed] as never, 'card')
    ).toEqual([]);
    // The default of one it places, where that placement chose its own, is never read; pasted itself, it is.
    const wrapper = { ...card, tree: { rootIds: ['news'], nodes: { news: { ...card.tree.nodes.news, definitionId: 'pinned' } } } };
    expect(collectionsRead(state, [wrapper, pinned] as never, 'card')).toEqual([{ id: 'news', name: 'news', by: 'Card' }]);
    expect(collectionsRead(state, [pinned] as never, 'pinned')).toEqual([{ id: 'team', name: 'People', by: 'Team list' }]);
    // One it places with nothing set reads that default.
    const unset = { ...card, tree: { rootIds: ['any'], nodes: { any: { ...card.tree.nodes.any, definitionId: 'pinned' } } } };
    expect(collectionsRead(state, [unset, pinned] as never, 'card')).toEqual([{ id: 'team', name: 'People', by: 'Card' }]);
    // Converted to code, its feed's read is in its source, under a key naming what its placement chose.
    const key = (collection: string) => JSON.stringify(JSON.stringify([collection, '', '', '', null, null]));
    const code = {
      id: 'code',
      name: 'Coded list',
      kind: 'code',
      properties: {},
      source: `{#each so_pages?.entries?.[${key('team')}] ?? [] as p}{/each}{#each so_pages?.entries?.[${key('')}] ?? [] as p}{/each}`
    };
    expect(collectionsRead(state, [code, pinned] as never, 'code')).toEqual([{ id: 'team', name: 'People', by: 'Coded list' }]);
  });
});
