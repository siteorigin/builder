/** Drive the real Welcome composer. The signed gallery fixture is installed before launch.
 * Keep a handle to this session's events. Only explicitly seeded test projects can open. */
import { join } from 'node:path';
import { rename } from 'node:fs/promises';
import type { ProjectSeed } from '../../scripts/learning/recent-projects.ts';
import type { Page } from 'playwright';
import type { BuilderApi } from '../../src/shared/api.ts';
import type { StartupChatEvent } from '../../src/shared/startup-chat.ts';
import { setTimeout as delay } from 'node:timers/promises';

type Studio = { builder: BuilderApi };
type TestProject = ProjectSeed & { dir: string; id: string };

/** Create and close real blank projects before starting the recording. The missing project
 * is moved aside inside the same disposable session. Never seed an existing profile. */
export async function seedWelcome(page: Page, parentDir: string, sites: readonly ProjectSeed[]) {
  const list = () =>
    page.evaluate(async () =>
      (await (globalThis as unknown as Studio).builder.projects.recents()).map(
        ({ dir, name, projectId, description, missing, pinned }) => ({ dir, name, projectId, description, missing, pinned })
      )
    );
  if ((await list()).length) throw new Error('Welcome workspace is not empty.');
  const projects: TestProject[] = [];
  for (let i = sites.length - 1; i >= 0; i--) {
    const site = sites[i];
    const folder = 'welcome-' + i;
    const dir = join(parentDir, folder);
    const result = await page.evaluate((args) => (globalThis as unknown as Studio).builder.projects.create(args), {
      name: site.name,
      folder,
      parentDir,
      starter: 'blank',
      sampleImages: false
    });
    if (!result.ok) throw new Error('Could not create Welcome project ' + site.name + ': ' + result.message);
    await page.locator('.editor').waitFor({ timeout: 20_000 });
    const id = await page.evaluate(
      async ({ dir, description }) => {
        const { project } = (globalThis as unknown as Studio).builder;
        const snapshot = await project.snapshot();
        if (!snapshot || snapshot.dir !== dir) throw new Error('Unexpected Welcome project location.');
        if (
          description &&
          !(await project.apply({ operations: [{ type: 'brief.update', description, notes: '' }] }, { label: 'Describe site' })).ok
        )
          throw new Error('Could not set the Welcome fixture brief.');
        return snapshot.state.manifest.projectId;
      },
      { dir, description: site.description }
    );
    const closed = await page.evaluate(() => (globalThis as unknown as Studio).builder.projects.close());
    if (!closed.ok) throw new Error('Could not close a Welcome project.');
    await page.locator('.welcome').waitFor({ timeout: 20_000 });
    if (site.pinned && !(await page.evaluate((p) => (globalThis as unknown as Studio).builder.projects.pinRecent(p, true), dir)))
      throw new Error('Failed to pin Welcome project.');
    if (site.missing) await rename(dir, dir + '-moved');
    projects.unshift({ ...site, id, dir });
  }
  const rows = await list();
  if (
    rows.length !== projects.length ||
    !projects.every((p, i) => {
      const r = rows[i];
      return (
        p.dir === r.dir &&
        p.name === r.name &&
        r.projectId === p.id &&
        !!p.pinned === !!r.pinned &&
        !!p.missing === !!r.missing &&
        (r.description ?? '') === p.description
      );
    })
  )
    throw new Error('Seeded projects differ from the Welcome recent list.');
  return projects;
}

export function observedProject(projects: TestProject[], row: { dir: string; name: string; missing?: boolean }) {
  const p = projects.find((x) => x.dir === row.dir && x.name === row.name && !!x.missing === !!row.missing);
  if (!p) throw new Error('Welcome returned a project outside its fixture.');
  return p;
}
// A limit reached by the model after it started is a failed goal. Keep host and launch failures fatal to the batch.
export function welcomeLimit(e: Extract<StartupChatEvent, { type: 'failed' }>, model: string | undefined) {
  if (e.error.code === 'limit' && model) return { model, recommendations: [], error: e.error.message };
}

export function matchWelcomeCards(
  picks: readonly { themeId: string; kitId: string; kitName: string }[],
  cards: readonly { id: string | null; name: string | undefined }[]
) {
  return picks.length === cards.length && picks.every((p, i) => cards[i].id === p.themeId + '/' + p.kitId && cards[i].name === p.kitName);
}

export async function driveWelcome(
  page: Page,
  text: string,
  timeoutMs: number,
  started: (runId: string) => void,
  projects: TestProject[] = []
) {
  const box = page.locator('.welcome-finder').getByRole('textbox', { name: 'Message the AI', exact: true });
  await box.waitFor({ timeout: 20_000 });
  const [view, packs] = await page.evaluate(async () => {
    const api = (globalThis as unknown as Studio).builder;
    return Promise.all([api.app.themeCatalogue(), api.app.catalogue()]);
  });
  if (view.state !== 'fresh' || !view.themes.length) throw new Error('Welcome did not load the signed catalogue fixture.');
  const { designInventory } = await import('@catalogue/design-inventory');
  const inventory = designInventory(view, packs.packs);
  const themes = inventory.themes.map(({ id, name, availability, kits }) => ({
    id,
    name,
    availability,
    kits: kits.map((k) => ({ id: k.id, name: k.name }))
  }));
  if (themes.length < 2) throw new Error('Welcome needs a multi-theme catalogue for discovery.');
  const capture = await page.evaluateHandle(() => {
    const events: StartupChatEvent[] = [];
    const off = (globalThis as unknown as Studio).builder.on('ai:startupChat', (event) => {
      if (event.type !== 'text' && event.type !== 'state') events.push(event);
    });
    return { events, off };
  });
  let id: string | undefined;
  let steps = 0;
  let teacher: string | undefined;
  const deadline = Date.now() + timeoutMs;
  const startBy = Date.now() + 30_000;
  try {
    await box.fill(text);
    await box.press('Enter');
    while (Date.now() < deadline) {
      const events = await capture.evaluate((state) => state.events.splice(0));
      for (const e of events) {
        if (e.type === 'state') continue;
        if (e.type === 'started') {
          if (e.user.text !== text || id) throw new Error('Welcome sent a different request.');
          id = e.runId;
          started(id);
        }
        if (e.runId !== id) continue;
        if (e.type === 'tool' && e.step.status === 'running') steps++;
        if (e.type === 'model') teacher = e.model.id;
        if (e.type === 'failed') {
          const limit = welcomeLimit(e, teacher);
          if (limit)
            return {
              steps,
              status: 'failed' as const,
              reply: '',
              error: limit.error,
              summary: { screen: 'welcome' as const, runId: id, themes, ...limit }
            };
        }
        if (e.type === 'failed' || e.type === 'stopped')
          throw new Error(e.type === 'failed' ? e.error.message : 'Welcome stopped without an answer.');
        if (e.type === 'answer') {
          const { recommendations, model, brief } = e.message;
          const offered = (e.message.projects ?? []).map((p) => {
            const { name, missing } = observedProject(projects, p);
            return { name, missing: !!missing };
          });
          const summary = {
            screen: 'welcome' as const,
            runId: id,
            model: model.id,
            themes,
            recommendations,
            brief,
            ...(projects.length ? { recent: projects.map(({ name, pinned, missing }) => ({ name, pinned, missing })), offered } : {})
          };
          // A completed open unmounts the composer. Verify the actual editor and manifest
          // instead of waiting on its former footer or trusting the model's words.
          if (e.open) {
            const picked = observedProject(projects, e.open);
            if (e.incomplete || picked.missing || recommendations.length || offered.length !== 1 || offered[0].name !== picked.name)
              throw new Error('Unexpected project open on Welcome.');
            await page.locator('.editor').waitFor({ timeout: 30_000 });
            const verified = await page.evaluate(
              async ({ dir, id }) => {
                const snapshot = await (globalThis as unknown as Studio).builder.project.snapshot();
                return snapshot?.dir === dir && snapshot.state.manifest.projectId === id;
              },
              { dir: picked.dir, id: picked.id }
            );
            if (!verified) throw new Error('Welcome opened the wrong project.');
            return { steps, status: 'no-changes' as const, reply: e.message.text, summary: { ...summary, opened: picked.name } };
          }
          // The answer event can precede the React commit. Also check the empty set once
          // a refusal or clarification has actually appeared on the Welcome screen.
          await page.locator('.welcome-finder .finder-turn-foot').waitFor({ state: 'attached', timeout: 10_000 });
          const cards = page.locator('.welcome-finder .finder-rec[data-design]');
          if (recommendations.length) await cards.nth(recommendations.length - 1).waitFor({ state: 'attached', timeout: 10_000 });
          const visible = await Promise.all(
            (await cards.all()).map(async (card) => ({
              id: await card.getAttribute('data-design'),
              name: (await card.locator('.design-name strong').textContent({ timeout: 10_000 }))?.trim()
            }))
          );
          if (!matchWelcomeCards(recommendations, visible))
            throw new Error('The Welcome cards differ from the recorded recommendation order.');
          const matches = await Promise.all(
            (await page.locator('.welcome-finder .finder-project').all()).map(async (card) => ({
              name: await card.locator('.finder-project-name').textContent({ timeout: 10_000 }),
              missing: (await card.locator('.finder-project-missing').count()) === 1,
              button: (await card.locator('button').count()) === 1
            }))
          );
          if (
            matches.length !== offered.length ||
            !matches.every((x, i) => x.name === offered[i].name && x.missing === offered[i].missing && x.button !== x.missing)
          )
            throw new Error('Visible project choices differ from the Welcome results.');
          if (projects.length && (await page.evaluate(async () => !!(await (globalThis as unknown as Studio).builder.project.snapshot()))))
            throw new Error('Welcome unexpectedly left the recent project list.');
          return {
            steps,
            status: e.incomplete ? ('partial' as const) : ('no-changes' as const),
            reply: e.message.text,
            summary
          };
        }
      }
      if (!id && Date.now() >= startBy) throw new Error('The Welcome chat did not start.');
      await delay(125);
    }
    throw new Error('The Welcome chat did not finish within the allotted time.');
  } finally {
    await capture.evaluate((state) => state.off()).catch(() => undefined);
    await capture.dispose();
  }
}
