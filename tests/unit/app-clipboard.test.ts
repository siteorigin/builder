import { describe, expect, it } from 'vitest';
import type { HeldCopy } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { AppClipboard, componentCopy } from '../../src/main/app-clipboard';

// The app's one clipboard for the editor's Copy (#3467): the latest Copy wins, of content or of a component, in the
// order the Copies were asked for, and a refused one leaves what was held.
const element: HeldCopy = { kind: 'element', dir: '/sites/a', projectId: 'p1' };
const pricing: HeldCopy = { kind: 'component', id: 'cp_pricing', dir: '/sites/a', projectId: 'p1', definitionId: 'pricingCard', label: 'Pricing card', role: 'section' };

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
    await clip.copy(() => ({ ok: true }), () => element);
    expect(clip.get()).toEqual(element);
    // A component copy replaces copied content, and copied content a component.
    await clip.copy(() => ({ ok: true }), () => pricing);
    expect(clip.get()).toEqual(pricing);
    await clip.copy(() => ({ ok: true }), () => element);
    expect(clip.get()).toEqual(element);
  });

  it('keeps what it held when a copy is refused', async () => {
    const clip = new AppClipboard();
    await clip.copy(() => ({ ok: true }), () => pricing);
    const answer = await clip.copy(() => ({ ok: false, message: 'That project is no longer open.' }), () => null);
    expect(answer).toEqual({ ok: false, message: 'That project is no longer open.' });
    expect(clip.get()).toEqual(pricing);
  });

  it('never lets a copy taken late replace one asked for after it', async () => {
    const clip = new AppClipboard();
    // Content is copied, and its project takes a while; a component is copied meanwhile, and is held at once.
    const slow = deferred<{ ok: boolean }>();
    const first = clip.copy(() => slow.promise, (r) => (r.ok ? element : null));
    await clip.copy(() => ({ ok: true }), () => pricing);
    expect(clip.get()).toEqual(pricing);
    slow.settle({ ok: true });
    await first;
    expect(clip.get()).toEqual(pricing);
    // The other way round: a component copy taken after content copied later.
    const later = deferred<{ ok: boolean }>();
    const second = clip.copy(() => later.promise, (r) => (r.ok ? pricing : null));
    await clip.copy(() => ({ ok: true }), () => element);
    later.settle({ ok: true });
    await second;
    expect(clip.get()).toEqual(element);
  });

  it('keeps what a component copy captured beside it, for that copy only, until anything else is copied (#3475)', async () => {
    const clip = new AppClipboard();
    const captured = { ok: false as const, message: 'It can’t travel.' };
    await clip.copy(() => ({ ok: true }), () => pricing, () => captured);
    // The editor is told only of the copy.
    expect(clip.get()).toEqual(pricing);
    expect(clip.component('cp_pricing')).toEqual({ copy: pricing, capture: captured });
    expect(clip.component('cp_other')).toBeNull();
    // A refused copy leaves it; one taken late never replaces it; any later copy does.
    await clip.copy(() => ({ ok: false }), () => null, () => ({ ok: false as const, message: 'Another.' }));
    expect(clip.component('cp_pricing')?.capture).toBe(captured);
    const slow = deferred<{ ok: boolean }>();
    const first = clip.copy(() => slow.promise, (r) => (r.ok ? { ...pricing, id: 'cp_late' } : null), () => ({ ok: false as const, message: 'Late.' }));
    await clip.copy(() => ({ ok: true }), () => element);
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
      copy: { kind: 'component', id: expect.stringMatching(/^cp_/), dir: '/sites/studio', projectId: state.manifest.projectId, definitionId: gallery.id, label: gallery.name, role: 'section', origin: `/${gallery.id}`, theme: { packId: state.site.themeId, componentId: 'media.gallery' } }
    });
    // Each copy is one of its own, which a Paste into another project names (#3475).
    const [a, b] = [componentCopy(state, '/sites/studio', gallery.id), componentCopy(state, '/sites/studio', gallery.id)];
    expect(a.ok && b.ok && a.copy.id !== b.copy.id).toBe(true);
  });

  it('refuses one the project does not have, and the shared header and footer', () => {
    expect(componentCopy(state, '/sites/studio', 'missing')).toEqual({ ok: false, message: 'That component is no longer in this project.' });
    expect(componentCopy(state, '/sites/studio', 'toString').ok).toBe(false);
    const header = Object.values(state.components).find((d) => d.category === 'shell')!;
    expect(componentCopy(state, '/sites/studio', header.id)).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t copied/) });
  });
});
