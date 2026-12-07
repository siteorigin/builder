import { describe, expect, it } from 'vitest';
import type { HeldCopy } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { AppClipboard, componentCopy } from '../../src/main/app-clipboard';
import { definitionHash } from '@shared/definition-hash';
import { applyOperations } from '@pipeline/apply';

// The app's one clipboard for the editor's Copy (#3467): the latest Copy wins, of content or of a component, in the
// order the Copies were asked for, and a refused one leaves what was held.
const element: HeldCopy = { kind: 'element', dir: '/sites/a', projectId: 'p1' };
const pricing: HeldCopy = {
  kind: 'component',
  id: 'cp_pricing',
  dir: '/sites/a',
  projectId: 'p1',
  definitionId: 'pricingCard',
  label: 'Pricing card',
  role: 'section'
};

/** A Copy whose project takes it only when told to. */
function deferred<T>() {
  let settle!: (v: T) => void;
  const promise = new Promise<T>((r) => (settle = r));
  return { promise, settle };
}

describe('the app’s clipboard', () => {
  it('holds nothing until something is copied, then the latest copy of either kind', async () => {
    const clip = new AppClipboard();
    expect(clip.get()).toBeNull();
    await clip.copy(
      () => ({ ok: true }),
      () => element
    );
    expect(clip.get()).toEqual(element);
    // A component copy replaces copied content, and copied content a component.
    await clip.copy(
      () => ({ ok: true }),
      () => pricing
    );
    expect(clip.get()).toEqual(pricing);
    await clip.copy(
      () => ({ ok: true }),
      () => element
    );
    expect(clip.get()).toEqual(element);
  });

  it('keeps what it held when a copy is refused', async () => {
    const clip = new AppClipboard();
    await clip.copy(
      () => ({ ok: true }),
      () => pricing
    );
    const answer = await clip.copy(
      () => ({ ok: false, message: 'That project is no longer open.' }),
      () => null
    );
    expect(answer).toEqual({ ok: false, message: 'That project is no longer open.' });
    expect(clip.get()).toEqual(pricing);
  });

  it('never lets a copy taken late replace one asked for after it', async () => {
    const clip = new AppClipboard();
    // Content is copied, and its project takes a while; a component is copied meanwhile, and is held at once.
    const slow = deferred<{ ok: boolean }>();
    const first = clip.copy(
      () => slow.promise,
      (r) => (r.ok ? element : null)
    );
    await clip.copy(
      () => ({ ok: true }),
      () => pricing
    );
    expect(clip.get()).toEqual(pricing);
    slow.settle({ ok: true });
    await first;
    expect(clip.get()).toEqual(pricing);
    // The other way round: a component copy taken after content copied later.
    const later = deferred<{ ok: boolean }>();
    const second = clip.copy(
      () => later.promise,
      (r) => (r.ok ? pricing : null)
    );
    await clip.copy(
      () => ({ ok: true }),
      () => element
    );
    later.settle({ ok: true });
    await second;
    expect(clip.get()).toEqual(element);
  });

  it('keeps what a component copy captured beside it, for that copy only, until anything else is copied (#3475)', async () => {
    const clip = new AppClipboard();
    const captured = { ok: false as const, message: 'It can’t travel.' };
    await clip.copy(
      () => ({ ok: true }),
      () => pricing,
      () => captured
    );
    // The editor is told only of the copy.
    expect(clip.get()).toEqual(pricing);
    expect(clip.component('cp_pricing')).toEqual({ copy: pricing, capture: captured });
    expect(clip.component('cp_other')).toBeNull();
    // A refused copy leaves it; one taken late never replaces it; any later copy does.
    await clip.copy(
      () => ({ ok: false }),
      () => null,
      () => ({ ok: false as const, message: 'Another.' })
    );
    expect(clip.component('cp_pricing')?.capture).toBe(captured);
    const slow = deferred<{ ok: boolean }>();
    const first = clip.copy(
      () => slow.promise,
      (r) => (r.ok ? { ...pricing, id: 'cp_late' } : null),
      () => ({ ok: false as const, message: 'Late.' })
    );
    await clip.copy(
      () => ({ ok: true }),
      () => element
    );
    slow.settle({ ok: true });
    await first;
    expect(clip.get()).toEqual(element);
    expect(clip.component('cp_pricing')).toBeNull();
    expect(clip.component('cp_late')).toBeNull();
  });
});

describe('a component as the app’s clipboard holds it', () => {
  const state = createStarterState('business', 'Studio', false);
  const placed = (componentId: string) => Object.values(state.components).find((d) => d.componentId === componentId)!;

  it('names the definition and the project it was copied in, and where a theme original came from', () => {
    const gallery = placed('media.gallery');
    expect(gallery.owner).toBe('theme');
    expect(componentCopy(state, '/sites/studio', gallery.id)).toEqual({
      ok: true,
      copy: {
        kind: 'component',
        id: expect.stringMatching(/^cp_/),
        dir: '/sites/studio',
        projectId: state.manifest.projectId,
        definitionId: gallery.id,
        label: gallery.name,
        role: 'section',
        origin: `/${gallery.id}`,
        theme: {
          packId: state.site.themeId,
          packName: 'Foundation',
          componentId: 'media.gallery',
          version: state.themeLock.components[gallery.id].version,
          hash: definitionHash(gallery)
        }
      }
    });
    // Each copy is one of its own, which a Paste into another project names (#3475).
    const [a, b] = [componentCopy(state, '/sites/studio', gallery.id), componentCopy(state, '/sites/studio', gallery.id)];
    expect(a.ok && b.ok && a.copy.id !== b.copy.id).toBe(true);
  });

  it('says when everything it renders is inline, so a Paste elsewhere puts it inside a selected Badge (#4135)', () => {
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const section = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
    const sectionId = section.results[0].nodeId as string;
    const badged = applyOperations(section.state, [
      { type: 'node.insert', owner, parentId: sectionId, slot: 'content', primitive: 'badge' },
      { type: 'node.insert', owner, parentId: sectionId, slot: 'content', primitive: 'stack' }
    ]);
    const [badge, stack] = badged.results.map((r) => r.nodeId as string);
    const made = applyOperations(badged.state, [
      { type: 'component.createFromNode', owner, nodeId: badge, name: 'Pill' },
      { type: 'component.createFromNode', owner, nodeId: stack, name: 'Panel' }
    ]);
    const [pill, panel] = made.results.map((r) => r.definitionId as string);
    expect(componentCopy(made.state, '/sites/studio', pill)).toMatchObject({ ok: true, copy: { inline: true, role: 'element' } });
    const block = componentCopy(made.state, '/sites/studio', panel);
    expect(block.ok && 'inline' in block.copy).toBe(false);
    expect(block.ok).toBe(true);
  });

  it('keeps one changed outside its theme to its own project: it is no longer the theme’s original (#3480)', () => {
    const changed = structuredClone(state);
    const gallery = Object.values(changed.components).find((d) => d.componentId === 'media.gallery')!;
    gallery.description = 'Edited by hand.';
    expect(componentCopy(changed, '/sites/studio', gallery.id)).toMatchObject({
      ok: true,
      copy: {
        theme: { componentId: 'media.gallery', hash: definitionHash(gallery) },
        stays: `Its design was changed outside the Foundation theme, so it is no longer the theme’s own ${gallery.name}.`
      }
    });
    // One the project has no record of installing is no theme original either.
    delete changed.themeLock.components[gallery.id];
    gallery.description = placed('media.gallery').description;
    expect(componentCopy(changed, '/sites/studio', gallery.id)).toMatchObject({
      ok: true,
      copy: { stays: expect.stringMatching(/changed outside/) }
    });
  });

  it('copies one of the site’s theme the project hasn’t installed, as the theme ships it (#3473)', () => {
    const listed = getTheme(state.site.themeId).components.find(
      (c) => c.category !== 'shell' && c.insertAs === 'element' && !Object.hasOwn(state.components, c.id)
    )!;
    expect(listed).toBeTruthy();
    const r = componentCopy(state, '/sites/studio', listed.id);
    expect(r).toMatchObject({
      ok: true,
      copy: {
        definitionId: listed.id,
        label: listed.name,
        role: 'element',
        theme: {
          packId: state.site.themeId,
          componentId: listed.componentId,
          version: getTheme(state.site.themeId).version,
          hash: definitionHash(listed)
        }
      }
    });
    // The theme's original, which travels: nothing says it stays.
    expect(r.ok && r.copy.stays).toBeUndefined();
  });

  it('refuses one the project does not have, and the shared header and footer', () => {
    expect(componentCopy(state, '/sites/studio', 'missing')).toEqual({
      ok: false,
      message: 'That component is no longer in this project.'
    });
    expect(componentCopy(state, '/sites/studio', 'toString').ok).toBe(false);
    const header = Object.values(state.components).find((d) => d.category === 'shell')!;
    expect(componentCopy(state, '/sites/studio', header.id)).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t copied/) });
  });
});
