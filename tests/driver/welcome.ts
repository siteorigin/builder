/** Drive the real Welcome composer. The signed gallery fixture is installed before launch.
 * Keep a server-side handle to this session's events. Do not patch the renderer or create a project. */
import type { Page } from 'playwright';
import type { BuilderApi } from '../../src/shared/api.ts';
import type { StartupChatEvent } from '../../src/shared/startup-chat.ts';
import { setTimeout as delay } from 'node:timers/promises';

type Studio = { builder: BuilderApi };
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

export async function driveWelcome(page: Page, text: string, timeoutMs: number, started: (runId: string) => void) {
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
          return {
            steps,
            status: e.incomplete ? ('partial' as const) : ('no-changes' as const),
            reply: e.message.text,
            summary: { screen: 'welcome' as const, runId: id, model: model.id, themes, recommendations, brief }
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
