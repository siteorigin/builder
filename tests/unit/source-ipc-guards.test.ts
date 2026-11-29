/**
 * The source and generated-file requests the renderer sends (#1807): an argument of the wrong type, a stale id or a
 * name only the object prototype has fails with a plain error, and no project open fails the same way, never with a
 * TypeError from inside the controller.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  BrowserWindow: class {},
  shell: {}
}));

const { Controller } = await import('../../src/main/controller');

/** A controller with a stand-in session holding one code component, `hero`, and no pages, recording each restore. */
function withSession() {
  const c = new Controller(() => null);
  const restored: string[] = [];
  const hero = { id: 'hero', kind: 'code', owner: 'project', source: '<h1>Hero</h1>\n' };
  c.session = { state: { components: { hero }, pages: {} }, restoreGeneratedFile: async (p: string) => void restored.push(p) } as never;
  return { c, restored };
}

const plainError = async (p: Promise<unknown> | (() => unknown), message: string) => {
  const run = typeof p === 'function' ? Promise.resolve().then(p) : p;
  const e = await run.then(
    () => null,
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(Error);
  expect(e).not.toBeInstanceOf(TypeError);
  expect((e as Error).message).toBe(message);
};

describe('source requests from the renderer', () => {
  it('refuses each request while no project is open', async () => {
    const c = new Controller(() => null);
    await plainError(() => c.readSource('hero'), 'No project is open.');
    await plainError(() => c.generatedSource('page', 'home'), 'No project is open.');
    await plainError(() => c.restoreGenerated('src/routes/+page.svelte'), 'No project is open.');
  });

  it('refuses a component id that is missing, not a string, or only on the prototype', async () => {
    const { c } = withSession();
    expect(c.readSource('hero').source).toBe('<h1>Hero</h1>\n');
    expect(c.generatedSource('component', 'hero')).toBe('<h1>Hero</h1>\n');
    for (const id of ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'gone', undefined, 42, null, {}, ['hero']]) {
      await plainError(() => c.readSource(id), 'Unknown component.');
      await plainError(() => c.generatedSource('component', id), 'Unknown component.');
    }
  });

  it('refuses a page id that is missing, not a string, or only on the prototype', async () => {
    const { c } = withSession();
    for (const id of ['nonexistent_page_id', 'toString', '__proto__', 'valueOf', 'hero', undefined, 7, null, [], ['home']]) await plainError(() => c.generatedSource('page', id), 'Unknown page.');
  });

  it('refuses a kind it does not know, even for an id that is a real component', async () => {
    const { c } = withSession();
    for (const kind of ['section', undefined, 1, 'toString', ['component']]) await plainError(() => c.generatedSource(kind, 'hero'), 'Unknown source kind.');
  });

  it('refuses a generated file path that is not a string, and passes a string through', async () => {
    const { c, restored } = withSession();
    for (const p of [undefined, null, 3, {}, ['src/app.html']]) await plainError(() => c.restoreGenerated(p), 'That file is no longer generated.');
    expect(restored).toEqual([]);
    await c.restoreGenerated('src/app.html');
    expect(restored).toEqual(['src/app.html']);
  });
});
