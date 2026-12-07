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
import { catalogueComponent } from '@catalogue/index';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import { checkEditBatch } from '@shared/live/capabilities';
import type { ToolHost } from '@agent/tools';

const pageAt = (s: ProjectState, route: string): PageDoc => Object.values(s.pages).find((p) => p.route === route)!;
const plansOn = (s: ProjectState, route = '/pricing/'): InstanceNode => {
  const p = pageAt(s, route);
  return Object.values(p.nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'pricing.plans'
  )!;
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

const plan = (name: string, price: string) => ({
  name,
  price,
  period: 'per visit',
  features: `${name} visit`,
  actionLabel: 'Book',
  actionLink: '/contact/'
});
const pricing = (plans: unknown[], samplePrices?: string[]) => ({
  slug: 'pricing',
  title: 'Pricing',
  sections: [
    { componentId: 'intro.page', props: { heading: 'Pricing' } },
    { componentId: 'pricing.plans', props: { heading: 'Garden care plans', plans } }
  ],
  ...(samplePrices ? { samplePrices } : {})
});

async function built(samplePrices: string[] | undefined = ['sections[1].props.plans[0].price'], send = true) {
  const { host, now, set } = hostFor(createStarterState('blank', 'Garden Co', false));
  const out = await runUpsert(
    pricing([plan('Tidy', '$90'), plan('Care', '$290')], send ? samplePrices : undefined),
    host,
    'c1',
    newMacroMemory()
  );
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
    const sections = (
      pageDetail(now(), pageAt(now(), '/pricing/').id) as { sections: Array<{ componentId?: string; samplePrices?: string[] }> }
    ).sections;
    expect(sections.find((x) => x.componentId === 'pricing.plans')?.samplePrices).toEqual(['plans[0].price']);
  });

  it('names nothing for prices the author gave, named or left out', async () => {
    const { now } = await built([]);
    expect(prices(now())).toEqual([]);
    expect(plansOn(now()).samplePrices).toBeUndefined();
    const { now: omitted } = await built(undefined, false);
    expect(prices(omitted())).toEqual([]);
    expect(plansOn(omitted()).samplePrices).toBeUndefined();
  });

  it('stops naming a price the author writes over, and does not name it again when it is written back', async () => {
    const { now } = await built(['sections[1].props.plans[0].price', 'sections[1].props.plans[1].price']);
    const n = plansOn(now());
    const owner: OwnerRef = { kind: 'page', id: pageAt(now(), '/pricing/').id };
    const tidy = itemsOf(n)[0].id;
    const edited = applyOperations(now(), [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'price', value: '$95' }
    ]).state;
    // Only the price written over goes: the other plan's is still a sample.
    expect(named(edited)).toEqual(['Care price $290']);
    expect(plansOn(edited).samplePrices).toEqual([{ prop: 'plans', itemId: itemsOf(n)[1].id, field: 'price', value: '$290' }]);
    const back = applyOperations(edited, [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'price', value: '$90' }
    ]).state;
    expect(named(back)).toEqual(['Care price $290']);
    // Another field's edit leaves the plan's price named.
    const other = applyOperations(now(), [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'name', value: 'Tidy up' }
    ]).state;
    expect(named(other)).toEqual(['Care price $290', 'Tidy up price $90']);
  });

  it('keeps a price kept as it is out of Project health, at that place and with that text alone', async () => {
    const { now, host } = await built(['sections[1].props.plans[0].price', 'sections[1].props.plans[1].price']);
    const all = validateState(now());
    const tidy = prices(now()).find((d) => d.message.includes('$90'))!;
    const kept = new Set([keptSampleKey(tidy)]);
    const left = withoutKeptSamples(all, kept, new Set()).filter((d) => d.code === 'SAMPLE_PRICE');
    expect(left.map((d) => d.message.includes('$290'))).toEqual([true]);
    // Another sample price made up for the same plan is named again.
    const [first, second] = itemsOf(plansOn(now()));
    const out = await runUpsert(
      {
        slug: 'pricing',
        sections: [
          {
            componentId: 'pricing.plans',
            props: {
              plans: [
                { id: first.id, name: 'Tidy', price: '$80' },
                { id: second.id, name: 'Care' }
              ]
            }
          }
        ],
        samplePrices: ['sections[0].props.plans[0].price']
      },
      host,
      'c2',
      newMacroMemory()
    );
    expect(out.ok).toBe(true);
    expect(
      withoutKeptSamples(validateState(now()), kept, new Set())
        .filter((d) => d.code === 'SAMPLE_PRICE')
        .map((d) => /\$80|\$290/.exec(d.message)?.[0])
        .sort()
    ).toEqual(['$290', '$80']);
  });

  it('keeps a sample price the call sends again as it was, wherever its plan moves, and lets go of one it changes', async () => {
    const { host, now } = await built(['sections[1].props.plans[0].price', 'sections[1].props.plans[1].price']);
    const [tidy, care] = itemsOf(plansOn(now()));
    // Reordered, Tidy without its price and Care with its own unchanged: both stay samples, the page's reply told so.
    const out = await runUpsert(
      {
        slug: 'pricing',
        sections: [
          {
            componentId: 'pricing.plans',
            props: {
              heading: 'Plans for every garden',
              plans: [
                { id: care.id, name: 'Care', price: '$290' },
                { id: tidy.id, name: 'Tidy' }
              ]
            }
          }
        ]
      },
      host,
      'c2',
      newMacroMemory()
    );
    expect(out.ok).toBe(true);
    expect(itemsOf(plansOn(now())).map((x) => x.name)).toEqual(['Care', 'Tidy']);
    expect(named(now())).toEqual(['Care price $290', 'Tidy price $90']);
    // The author's real price for Care, written by the call without naming it, is theirs.
    await runUpsert(
      {
        slug: 'pricing',
        sections: [
          {
            componentId: 'pricing.plans',
            props: {
              plans: [
                { id: care.id, name: 'Care', price: '$310' },
                { id: tidy.id, name: 'Tidy' }
              ]
            }
          }
        ]
      },
      host,
      'c3',
      newMacroMemory()
    );
    expect(named(now())).toEqual(['Tidy price $90']);
  });

  it('names a price written by the author first and made a sample later, and tells the model to say so', async () => {
    const { host, now } = await built([]);
    const [tidy, care] = itemsOf(plansOn(now()));
    const out = (await runUpsert(
      {
        slug: 'pricing',
        sections: [
          {
            componentId: 'pricing.plans',
            props: {
              plans: [
                { id: tidy.id, name: 'Tidy', price: '$90' },
                { id: care.id, name: 'Care' }
              ]
            }
          }
        ],
        samplePrices: ['sections[0].props.plans[0].price']
      },
      host,
      'c2',
      newMacroMemory()
    )) as { ok: boolean; content: { samplePrices?: { prices: string[]; note: string } } };
    expect(out.ok).toBe(true);
    expect(named(now())).toEqual(['Tidy price $90']);
    expect(out.content.samplePrices).toMatchObject({
      prices: ['$90'],
      note: expect.stringContaining('sample prices for the author to replace')
    });
  });

  it('names a made-up price on a plan that matches one its design starts with, beside the plan whole', async () => {
    const { host, now } = hostFor(createStarterState('blank', 'Garden Co', false));
    const seeded = (catalogueComponent(now().site.themeId, 'pricing.plans')!.properties.plans as { default: ListItem[] }).default[0];
    const first = Object.fromEntries(Object.entries(seeded).filter(([k]) => k !== 'id'));
    // Unmarked, the design's own plan is named whole.
    const plain = await runUpsert(pricing([first]), host, 'c0', newMacroMemory());
    expect(plain.ok).toBe(true);
    const findings = () => {
      const n = plansOn(now());
      return validateState(now())
        .filter((d) => d.nodeId === n.id && d.code.startsWith('SAMPLE_') && (samplePlace(d) as { prop?: string })?.prop === 'plans')
        .map((d) => [d.code, (samplePlace(d) as { field?: string }).field]);
    };
    expect(findings()).toEqual([['SAMPLE_DEFAULT', 'name']]);
    const made = await runUpsert({ ...pricing([first]), samplePrices: ['sections[1].props.plans[0].price'] }, host, 'c1', newMacroMemory());
    expect(made.ok).toBe(true);
    // Marked, its price is named too, so keeping the plan as it is still leaves the made-up price to replace.
    expect(findings()).toEqual([
      ['SAMPLE_DEFAULT', 'name'],
      ['SAMPLE_PRICE', 'price']
    ]);
  });

  it('carries a sample price through a change of design that carries its text', async () => {
    const { now } = await built(['sections[1].props.plans[0].price']);
    const n = plansOn(now());
    const owner: OwnerRef = { kind: 'page', id: pageAt(now(), '/pricing/').id };
    const swapped = applyOperations(now(), [
      { type: 'instance.swapComponent', owner, nodeId: n.id, componentId: 'pricing.menu', allowDrops: true }
    ]).state;
    const menu = pageAt(swapped, '/pricing/').nodes[n.id] as InstanceNode;
    const tidy = (menu.props.items as ListItem[]).find((it) => it.price === '$90')!;
    expect(menu.samplePrices).toEqual([{ prop: 'items', itemId: tidy.id, field: 'price', value: '$90' }]);
    expect(prices(swapped).map((d) => d.message.includes('“$90”'))).toEqual([true]);
  });

  it('repairs a section keeping only the draft’s sample prices still in place', async () => {
    const { host, now } = hostFor(createStarterState('blank', 'Garden Co', false));
    const memory = newMacroMemory();
    const bad = await runUpsert(
      {
        ...pricing([plan('Tidy', '$90'), plan('Care', '$290')]),
        sections: [
          pricing([]).sections[0],
          { componentId: 'pricing.plans', props: { plans: [plan('Tidy', '$90'), plan('Care', '$290')], nope: 1 } }
        ],
        samplePrices: ['sections[1].props.plans[0].price']
      },
      host,
      'r1',
      memory
    );
    expect(bad.ok).toBe(false);
    // Care first in the repair: the draft's mark on the first plan's $90 is not moved onto Care's $290.
    const fixed = await runUpsert(
      {
        slug: 'pricing',
        repair: true,
        sections: [{ index: 1, componentId: 'pricing.plans', props: { plans: [plan('Care', '$290'), plan('Tidy', '$90')] } }]
      },
      host,
      'r2',
      memory
    );
    expect(fixed.ok).toBe(true);
    expect(named(now())).toEqual([]);
    // A repair of the same plans keeps it.
    const memory2 = newMacroMemory();
    const { host: host2, now: now2 } = hostFor(createStarterState('blank', 'Garden Co', false));
    await runUpsert(
      {
        ...pricing([]),
        sections: [pricing([]).sections[0], { componentId: 'pricing.plans', props: { plans: [plan('Tidy', '$90')], nope: 1 } }],
        samplePrices: ['sections[1].props.plans[0].price']
      },
      host2,
      'r1',
      memory2
    );
    expect(
      (
        await runUpsert(
          {
            slug: 'pricing',
            repair: true,
            sections: [{ index: 1, componentId: 'pricing.plans', props: { plans: [plan('Tidy', '$90')] } }]
          },
          host2,
          'r2',
          memory2
        )
      ).ok
    ).toBe(true);
    expect(named(now2())).toEqual(['Tidy price $90']);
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
    expect(await bad(['sections[1].props.plans[0].description'])).toContain('the call sends no price there');
    expect(await bad(['sections[1].props.lead'])).toContain('the call sends no lead');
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

  it('lets a live copy editor replace a sample price, but never name or alter one', async () => {
    const { now } = await built();
    const n = plansOn(now());
    const owner: OwnerRef = { kind: 'page', id: pageAt(now(), '/pricing/').id };
    const ops: EditOperation[] = [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: itemsOf(n)[0].id, field: 'price', value: '$95' }
    ];
    const after = applyOperations(now(), ops).state;
    expect(plansOn(after).samplePrices).toBeUndefined();
    expect(copyEditorBatchProblem(now(), after, ops)).toBeNull();
    // Written over and back in one batch, the price is still the sample: the mark may not go.
    const roundTrip: EditOperation[] = [ops[0], { ...ops[0], value: '$90' } as EditOperation];
    const back = applyOperations(now(), roundTrip).state;
    expect(plansOn(back).samplePrices).toBeUndefined();
    expect(copyEditorBatchProblem(now(), back, roundTrip)).not.toBeNull();
    // Naming the other plan's price a sample is no edit of its words.
    const naming: EditOperation[] = [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', value: itemsOf(n), samplePrices: ['plans[1].price'] }
    ];
    const named2 = applyOperations(now(), naming).state;
    expect(plansOn(named2).samplePrices).toHaveLength(2);
    expect(copyEditorBatchProblem(now(), named2, naming)).not.toBeNull();
    // A collaborator's AI request is checked as the collaborator's own edits are, and may name its sample prices.
    expect(checkEditBatch('collaborator', { operations: naming }).ok).toBe(true);
  });

  it('carries a mark through a swap to the price, never to other text that matches it', async () => {
    const { now } = await built();
    const n = plansOn(now());
    const owner: OwnerRef = { kind: 'page', id: pageAt(now(), '/pricing/').id };
    const tidy = itemsOf(n)[0].id;
    // Its badge says the same as its price; the menu's items have no badge, and carry the price.
    const badged = applyOperations(now(), [
      { type: 'instance.setProp', owner, nodeId: n.id, prop: 'plans', itemId: tidy, field: 'badge', value: '$90' }
    ]).state;
    const swapped = applyOperations(badged, [
      { type: 'instance.swapComponent', owner, nodeId: n.id, componentId: 'pricing.menu', allowDrops: true }
    ]).state;
    const menu = pageAt(swapped, '/pricing/').nodes[n.id] as InstanceNode;
    expect(menu.samplePrices?.map((m) => m.field)).toEqual(['price']);
  });

  it('offers samplePrices to the model', () => {
    const state = createStarterState('blank', 'Garden Co', false);
    const schema = upsertToolSchema(state) as { properties: Record<string, { type?: string; description?: string }> };
    expect(schema.properties.samplePrices).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(UPSERT_ARGS.safeParse({ slug: 'pricing', samplePrices: [3] }).success).toBe(false);
    expect(schema.properties.samplePrices.description).toContain('sections[2].props.plans[0].price');
    expect(UPSERT_ARGS.shape.samplePrices).toBeDefined();
  });
});
