/**
 * A theme's contact form that offers its own ways to write beside the form (#6814): Rondo's `directHeading`, a list of
 * `details` rows and an `actionNote`, each marked for typing over on the canvas, the first linked row shown again as a
 * button while the form cannot send. Find and the sample contact review read them as the form's words; its delivery
 * settings and the keys answers are sent under stay out.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, LinkValue, PropSchema } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { applyOperations } from '@pipeline/apply';
import { renderedContent } from '@generator/checks';
import { contentTarget, findContent, planReplace, sampleContactMatches } from '@shared/find-content';
import { placedOn, secondTheme, withSecondTheme } from './fixtures/second-bundled-theme';

const SAMPLE = 'hello@example.com';

/** Acme's contact form, with Rondo's contact rows beside it: one public row rendered twice, and private delivery settings. */
function rondoLikeForm(): ThemePack {
  const pack = secondTheme(['contact.form']);
  const [form] = pack.components;
  Object.assign(form.properties, {
    directHeading: { type: 'string', label: 'Direct heading', default: 'Rather write directly?' },
    details: {
      type: 'list',
      label: 'Contact details',
      itemLabel: 'Detail',
      default: [],
      fields: {
        label: { type: 'string', label: 'Label', default: '' },
        value: { type: 'string', label: 'Value', default: '' },
        link: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
      }
    },
    actionNote: { type: 'string', label: 'Note', default: '' },
    redirectLabel: { type: 'string', label: 'Thank-you page name', default: '' }
  } satisfies Record<string, PropSchema>);
  const rows = [
    `{#snippet instead()}{#if fallback}<SoLink link={fallback.link} appearance="primary">{fallback.value}</SoLink>{/if}{/snippet}`,
    `{@render instead()}`,
    `{#if directHeading}<h3 data-so-text={so_text?.('directHeading')}>{directHeading}</h3>{/if}`,
    `{#each details ?? [] as item (item.id)}<span data-so-text={so_text?.('details.label', item.id)}>{item.label}</span>` +
      `<SoLink data-so-text={so_text?.('details.value', item.id)} link={item.link} appearance="plain">{item.value}</SoLink>{/each}`,
    `{#if actionNote}<p data-so-text={so_text?.('actionNote')}>{actionNote}</p>{/if}`,
    // Markers on what the form's rules decide, which its own markup has no business marking: still never content.
    `<span data-so-text={so_text?.('formName')}>{formName}</span><span data-so-text={so_text?.('redirectLabel')}>{redirectLabel}</span>`,
    `{#each fields ?? [] as field (field.id)}<span data-so-text={so_text?.('fields.name', field.id)}>{field.name}</span>{/each}`
  ].join('\n');
  form.source = form.source!.replace('</section>', `${rows}\n</section>`);
  return pack;
}

const PROPS = {
  directHeading: 'Rather write?',
  details: [
    { id: 'd_email', label: 'Email', value: SAMPLE, link: { type: 'email', target: SAMPLE } },
    { id: 'd_sales', label: 'Bookings', value: 'sales@cedar-field.test', link: { type: 'email', target: 'sales@cedar-field.test' } }
  ],
  actionNote: 'We reply within two working days.',
  // Delivery settings that happen to hold the address: never content.
  formName: SAMPLE,
  endpoint: `https://forms.example.net/${SAMPLE}`,
  accessKey: SAMPLE,
  redirectLabel: 'Thanks',
  redirect: { type: 'url', target: `https://example.net/${SAMPLE}` }
};

describe('a theme form’s own contact rows (#6814)', () => {
  it('finds the row’s words and address, and leaves the delivery settings and submission keys out', async () => {
    const pack = rondoLikeForm();
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack, { 'contact.form': PROPS });
      const formId = placed['contact.form'];
      const found = findContent(state, SAMPLE);
      expect(found.map((m) => [m.field.label, m.kind, m.blocked ?? null])).toEqual([
        [expect.stringMatching(/Email.*Value/), 'text', null],
        [expect.stringMatching(/Email.*Link/), 'link', null]
      ]);
      // Each opens the row it is stored in.
      for (const m of found)
        expect(contentTarget(state, m.field, owner.id)).toMatchObject({
          section: 'content',
          reveal: { prop: 'details', itemId: 'd_email' }
        });
      // The other words beside the form.
      for (const words of ['Rather write?', 'We reply within two working days.', 'Bookings'])
        expect(findContent(state, words).map((m) => m.blocked ?? null)).toEqual([null]);
      // The keys answers are sent under are not words visitors read.
      const listed = renderedContent(state, state.pages[owner.id]).filter((c) => c.nodeId === formId);
      expect(listed.some((c) => c.source?.kind === 'prop' && c.source.field === 'name')).toBe(false);
      expect(
        listed.some(
          (c) => c.source?.kind === 'prop' && ['formName', 'endpoint', 'accessKey', 'provider', 'redirect'].includes(c.source.prop)
        )
      ).toBe(false);

      // Replacing it changes the one row both uses read, and leaves the department's own address alone.
      const plan = planReplace(state, found, 'desk@cedar-field.test');
      const after = applyOperations(state, plan.operations).state;
      const details = (after.pages[owner.id].nodes[formId] as InstanceNode).props.details as Array<Record<string, unknown>>;
      expect(details.map((d) => [d.value, (d.link as LinkValue).target])).toEqual([
        ['desk@cedar-field.test', 'desk@cedar-field.test'],
        ['sales@cedar-field.test', 'sales@cedar-field.test']
      ]);
      expect((after.pages[owner.id].nodes[formId] as InstanceNode).props).toMatchObject({ formName: SAMPLE, accessKey: SAMPLE });
    });
  });

  it('finds the words of a row that links nowhere, and no destination for it', async () => {
    const pack = rondoLikeForm();
    await withSecondTheme(pack, () => {
      const details = [{ id: 'd_email', label: 'Email', value: SAMPLE, link: { type: 'none', target: '' } }];
      const { state } = placedOn(pack, { 'contact.form': { ...PROPS, details } });
      expect(findContent(state, SAMPLE).map((m) => [m.kind, m.blocked ?? null])).toEqual([['text', null]]);
    });
  });

  it('counts the row in the sample contact review', async () => {
    const pack = rondoLikeForm();
    await withSecondTheme(pack, () => {
      const { state } = placedOn(pack, { 'contact.form': PROPS });
      const email = sampleContactMatches(state).find((g) => g.kind === 'email');
      expect(email?.matches.map((m) => [m.kind, m.blocked ?? null])).toEqual([
        ['text', null],
        ['link', null]
      ]);
    });
  });
});
