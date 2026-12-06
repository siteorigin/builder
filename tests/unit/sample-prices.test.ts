/**
 * Prices the AI makes up as placeholders (#3961): a Pricing page built without the author's prices gets plans with
 * sample prices, which the page tool names (samplePrices) and Project health asks the author to replace, while the
 * place still shows the text written there.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, OwnerRef, PageDoc, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState, type Diagnostic } from '@pipeline/validate';
import { keptSampleKey, samplePlace, withoutKeptSamples } from '@pipeline/sample-content';
import { newMacroMemory, runUpsert, upsertToolSchema, UPSERT_ARGS } from '@agent/macros';
import { pageDetail } from '@agent/context';
import type { ToolHost } from '@agent/tools';

const pageAt = (s: ProjectState, route: string): PageDoc => Object.values(s.pages).find((p) => p.route === route)!;
const plansOn = (s: ProjectState, route = '/pricing/'): InstanceNode => {
  const p = pageAt(s, route);
  return Object.values(p.nodes).find((n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'pricing.plans')!;
};
const itemsOf = (n: InstanceNode) => n.props.plans as ListItem[];
const prices = (s: ProjectState): Diagnostic[] => validateState(s).filter((d) => d.code === 'SAMPLE_PRICE');
/** Each sample price Project health names: the plan's name and its price. */
const named = (s: ProjectState, route = '/pricing/') => {
  const n = plansOn(s, route);
  return prices(s)
    .filter((d) => d.nodeId === n.id)
    .map((d) => {
      const at = samplePlace(d) as { prop: string; itemId: string; field: string };
      const it = itemsOf(n).find((x) => x.id === at.itemId)!;
      return `${it.name} ${at.field} ${it[at.field]}`;
    })
    .sort();
};

function hostFor(initial: ProjectState) {
  let state = initial;
  const host = {
    state: () => state,
    revision: () => 0,
    diagnostics: () => [],
    apply: async (ops: EditOperation[]) => {
      try {
        const r = applyOperations(state, ops);
        state = r.state;
        return { ok: true, revision: 1, results: r.results };
      } catch (e) {
        return { ok: false, error: { code: 'INVALID_OPERATION', message: (e as Error).message, recoverable: true } };
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    pageLimit: () => null
  } as unknown as ToolHost;
  return { host, now: () => state, set: (s: ProjectState) => void (state = s) };
}

const plan = (name: string, price: string) => ({ name, price, period: 'per visit', features: `${name} visit`, actionLabel: 'Book', actionLink: '/contact/' });
const pricing = (plans: unknown[], samplePrices?: string[]) => ({
  slug: 'pricing',
  title: 'Pricing',
  sections: [
    { componentId: 'intro.page', props: { heading: 'Pricing' } },
    { componentId: 'pricing.plans', props: { heading: 'Garden care plans', plans } }
  ],
  ...(samplePrices ? { samplePrices } : {})
});

async function built(samplePrices = ['sections[1].props.plans[0].price']) {
  const { host, now, set } = hostFor(createStarterState('blank', 'Garden Co', false));
  const out = await runUpsert(pricing([plan('Tidy', '$90'), plan('Care', '$290')], samplePrices), host, 'c1', newMacroMemory());
  expect(out.ok).toBe(true);
  return { host, now, set };
}

describe('sample prices the AI writes (#3961)', () => {
  it('names a made-up price in Project health, leading to its field, and only that one', async () => {
    const { now } = await built();
    expect(named(now())).toEqual(['Tidy price $90']);
    const [d] = prices(now());
    expect(d.message).toContain('is a sample price, “$90”');
    expect(d.owner).toEqual({ kind: 'page', id: pageAt(now(), '/pricing/').id });
    // read_page says which prices are still samples, by place as the page tool names them.
    const sections = (pageDetail(now(), pageAt(now(), '/pricing/').id) as { sections: Array<{ componentId?: string; samplePrices?: string[] }> }).sections;
    expect(sections.find((x) => x.componentId === 'pricing.plans')?.samplePrices).toEqual(['plans[0].price']);
  });

  it('names nothing for prices the author gave', async () => {
    const { now } = await built([]);
    expect(prices(now())).toEqual([]);
    expect(plansOn(now()).samplePrices).toBeUndefined();
  });

  it('stops naming a price the author writes over, and does not name it again when it is written back', async () => {
    const { now } = await built();
    const n = plansOn(now());
    const owner: OwnerRef = { kind: 'page', id: pageAt(now(), '/pricing/').id };
    const tidy = itemsOf(n)[0].id;
    const edited = applyOperations(now(), [{ type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'price', value: '$95' }]).state;
    expect(named(edited)).toEqual([]);
    expect(plansOn(edited).samplePrices).toBeUndefined();
    const back = applyOperations(edited, [{ type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'price', value: '$90' }]).state;
    expect(named(back)).toEqual([]);
    // Another plan's edit leaves it named.
    const other = applyOperations(now(), [{ type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: itemsOf(n)[1].id, field: 'name', value: 'Full care' }]).state;
    expect(named(other)).toEqual(['Tidy price $90']);
  });

  it('keeps a price kept as it is out of Project health, at that place alone', async () => {
    const { now } = await built(['sections[1].props.plans[0].price', 'sections[1].props.plans[1].price']);
    const all = validateState(now());
    const tidy = prices(now()).find((d) => d.message.includes('$90'))!;
    const left = withoutKeptSamples(all, new Set([keptSampleKey(tidy)]), new Set()).filter((d) => d.code === 'SAMPLE_PRICE');
    expect(left.map((d) => d.message.includes('$290'))).toEqual([true]);
  });

  it('follows a price the call leaves out to the item’s new place, and takes a price sent again unnamed as real', async () => {
    const { host, now } = await built(['sections[1].props.plans[0].price', 'sections[1].props.plans[1].price']);
    const [tidy, care] = itemsOf(plansOn(now()));
    // Reordered: Tidy sent by its id without its price keeps it as a sample; Care's price sent again unnamed is the author's.
    const out = await runUpsert(
      { slug: 'pricing', sections: [{ componentId: 'pricing.plans', props: { plans: [{ id: care.id, name: 'Care', price: '$290' }, { id: tidy.id, name: 'Tidy' }] } }] },
      host,
      'c2',
      newMacroMemory()
    );
    expect(out.ok).toBe(true);
    expect(itemsOf(plansOn(now())).map((x) => x.name)).toEqual(['Care', 'Tidy']);
    expect(named(now())).toEqual(['Tidy price $90']);
    // A later call naming it again keeps it a sample; one sending the price unnamed makes it the author's.
    await runUpsert({ slug: 'pricing', sections: [{ componentId: 'pricing.plans', props: { plans: [{ id: care.id, name: 'Care' }, { id: tidy.id, name: 'Tidy', price: '$90' }] } }], samplePrices: ['sections[0].props.plans[1].price'] }, host, 'c3', newMacroMemory());
    expect(named(now())).toEqual(['Tidy price $90']);
    await runUpsert({ slug: 'pricing', sections: [{ componentId: 'pricing.plans', props: { plans: [{ id: care.id, name: 'Care' }, { id: tidy.id, name: 'Tidy', price: '$90' }] } }] }, host, 'c4', newMacroMemory());
    expect(named(now())).toEqual([]);
  });

  it('refuses a place that holds no price the call sends, applying nothing', async () => {
    const { host, now } = hostFor(createStarterState('blank', 'Garden Co', false));
    const bad = async (samplePrices: string[]) => {
      const out = await runUpsert(pricing([plan('Tidy', '$90')], samplePrices), host, `c${samplePrices[0]}`, newMacroMemory());
      expect(out.ok).toBe(false);
      expect(pageAt(now(), '/pricing/')).toBeUndefined();
      return JSON.stringify(out);
    };
    expect(await bad(['sections[1].props.plans[3].price'])).toContain('the call sends items 0 to 0');
    expect(await bad(['sections[1].props.plans[0].features'])).toContain('not a text field');
    expect(await bad(['sections[1].props.plans'])).toContain('name one item');
    expect(await bad(['sections[0].props.heading.price'])).toContain('has no fields');
    expect(await bad(['sections[4].props.plans[0].price'])).toContain('indexes 0 to 1');
    expect(await bad(['plans[0].price'])).toContain('sections[2].props.plans[0].price');
  });

  it('keeps a copy’s sample prices on the copy’s own plans', async () => {
    const { now } = await built();
    const page = pageAt(now(), '/pricing/');
    const copied = applyOperations(now(), [{ type: 'page.duplicate', pageId: page.id, title: 'Pricing copy' }]).state;
    const copy = Object.values(copied.pages).find((p) => p.title === 'Pricing copy')!;
    const n = plansOn(copied, copy.route);
    expect(n.samplePrices).toEqual([{ prop: 'plans', itemId: itemsOf(n)[0].id, field: 'price', value: '$90' }]);
    expect(itemsOf(n)[0].id).not.toBe(itemsOf(plansOn(copied))[0].id);
    expect(named(copied, copy.route)).toEqual(['Tidy price $90']);
    expect(named(copied)).toEqual(['Tidy price $90']);
  });

  it('offers samplePrices to the model', () => {
    const state = createStarterState('blank', 'Garden Co', false);
    const schema = upsertToolSchema(state) as { properties: Record<string, { type?: string; description?: string }> };
    expect(schema.properties.samplePrices).toMatchObject({ type: 'array' });
    expect(schema.properties.samplePrices.description).toContain('sections[2].props.plans[0].price');
    expect(UPSERT_ARGS.shape.samplePrices).toBeDefined();
  });
});
