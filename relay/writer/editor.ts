import type { EntryBrief, EntryDraft } from '../../src/shared/editorial/briefs';
import {
  creditKey,
  fieldEmpty,
  fieldImages,
  imageRefSources,
  LINE_MAX,
  richTextImages,
  TEXT_MAX,
  type Credit
} from '../../src/shared/editorial/content';
import type { MailboxClient } from './api';
import type { GrantRecord } from './db';
import { h, icon, ICONS } from './dom';
import { fieldControl, imagePicker, type FieldControl } from './fields';
import type { DraftIssue } from './outbox';
import { RichTextEditor } from './richtext';
import { briefHeader, formSection, labelled, openSession, type WriterView } from './session';

export type { WriterView } from './session';

/**
 * The entry writer: one assignment's brief and a quiet form for the entry it asks for: its title, summary and body,
 * the photos attached to it, its featured image, byline, terms, the collection's own fields and its search text. The
 * session (session.ts) keeps the draft, the photos and what was sent.
 */

/** Every attachment an entry draft places, by its ID. */
function placed(brief: EntryBrief, draft: EntryDraft): Set<string> {
  const fields = new Map(brief.fields.map((f) => [f.name, f]));
  const sources = [
    ...imageRefSources(draft.featuredImage),
    ...richTextImages(draft.body),
    ...Object.entries(draft.values).flatMap(([name, value]) => {
      const field = fields.get(name);
      return field ? fieldImages(field, value) : [];
    })
  ];
  return new Set(sources.flatMap((s) => ('attachmentId' in s ? [s.attachmentId] : [])));
}

export async function entryWriter(client: MailboxClient, grant: GrantRecord, brief: EntryBrief): Promise<WriterView> {
  const session = await openSession<EntryDraft>(client, grant, brief, () => structuredClone(brief.snapshot), 'entry');
  const changed = session.changed;

  // ---- The draft's controls ----

  const draft = session.start;
  const title = h('input', {
    class: 'input title-input',
    type: 'text',
    maxLength: LINE_MAX,
    value: draft.title,
    placeholder: 'Title',
    on: { input: changed }
  }) as HTMLInputElement;
  const excerpt = h('textarea', {
    class: 'input',
    rows: 3,
    maxLength: TEXT_MAX,
    value: draft.excerpt,
    on: { input: changed }
  }) as HTMLTextAreaElement;
  const body = new RichTextEditor(draft.body, session.pictures, changed, 'Body');
  const featured = imagePicker(draft.featuredImage, { pictures: session.pictures, onChange: changed }, changed);
  const titleField = labelled('Title', title);
  const excerptField = labelled('Summary', excerpt, 'A sentence or two shown where the entry is listed.');

  let credits: Credit[] = [...draft.credits];
  const creditList = h('ol', { class: 'credits' });
  const creditAdd = h('select', {
    class: 'input compact',
    'aria-label': 'Add a credit',
    on: { change: () => addCredit() }
  }) as HTMLSelectElement;
  const creditName = (c: Credit) => {
    const offer = brief.credits.find((o) => creditKey(o) === creditKey(c));
    return offer ? ('name' in offer ? offer.name : offer.credit) : 'credit' in c ? c.credit : 'A site author';
  };
  function addCredit(): void {
    const offer = brief.credits.find((o) => creditKey(o) === creditAdd.value);
    if (!offer) return;
    credits.push('authorId' in offer ? { authorId: offer.authorId } : { credit: offer.credit });
    drawCredits();
    changed();
  }
  function drawCredits(): void {
    creditList.replaceChildren(
      ...credits.map((c, i) =>
        h(
          'li',
          { class: 'credit' },
          h('span', {}, creditName(c)),
          h('span', { class: 'spacer' }),
          h(
            'button',
            {
              type: 'button',
              class: 'tool',
              'aria-label': `Move ${creditName(c)} up`,
              disabled: i === 0,
              on: { click: () => moveCredit(i, i - 1) }
            },
            icon(ICONS.up)
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'tool',
              'aria-label': `Move ${creditName(c)} down`,
              disabled: i === credits.length - 1,
              on: { click: () => moveCredit(i, i + 1) }
            },
            icon(ICONS.down)
          ),
          h(
            'button',
            { type: 'button', class: 'tool', 'aria-label': `Remove ${creditName(c)}`, on: { click: () => moveCredit(i, -1) } },
            icon(ICONS.remove)
          )
        )
      )
    );
    const chosen = new Set(credits.map(creditKey));
    const left = brief.credits.filter((o) => !chosen.has(creditKey(o)));
    creditAdd.replaceChildren(
      h('option', { value: '' }, left.length ? 'Add a credit…' : 'Every credit is added'),
      ...left.map((o) => h('option', { value: creditKey(o) }, 'name' in o ? o.name : o.credit))
    );
    creditAdd.value = '';
    creditAdd.disabled = !left.length;
  }
  function moveCredit(from: number, to: number): void {
    const [c] = credits.splice(from, 1);
    if (to >= 0) credits.splice(to, 0, c);
    drawCredits();
    changed();
  }

  const termBoxes = new Map<string, Map<string, HTMLInputElement>>();
  const taxonomyFields = brief.taxonomies.map((t) => {
    const chosen = new Set(draft.terms[t.id] ?? []);
    const boxes = new Map(
      t.terms.map((term) => [
        term.id,
        h('input', { type: 'checkbox', checked: chosen.has(term.id), on: { change: changed } }) as HTMLInputElement
      ])
    );
    termBoxes.set(t.id, boxes);
    return h(
      'fieldset',
      { class: 'field' },
      h('legend', { class: 'label' }, t.label),
      t.terms.length
        ? h('div', { class: 'choices' }, ...t.terms.map((term) => h('label', { class: 'check' }, boxes.get(term.id)!, term.label)))
        : h('p', { class: 'muted' }, 'Nothing to choose.')
    );
  });

  const controls = new Map<string, FieldControl>(
    brief.fields.map((f) => [
      f.name,
      fieldControl(f, Object.hasOwn(draft.values, f.name) ? draft.values[f.name] : undefined, {
        pictures: session.pictures,
        onChange: changed
      })
    ])
  );

  const seoTitle = h('input', {
    class: 'input',
    type: 'text',
    maxLength: LINE_MAX,
    value: draft.seo.title,
    on: { input: changed }
  }) as HTMLInputElement;
  const seoDescription = h('textarea', {
    class: 'input',
    rows: 2,
    maxLength: LINE_MAX,
    value: draft.seo.description,
    on: { input: changed }
  }) as HTMLTextAreaElement;

  /** The draft as the form holds it now. */
  function collect(): EntryDraft {
    const featuredValue = featured.value();
    const values: Record<string, unknown> = {};
    for (const [name, control] of controls) {
      const v = control.value();
      if (v !== undefined) values[name] = v;
    }
    const terms: Record<string, string[]> = {};
    for (const [taxonomy, boxes] of termBoxes) {
      const ids = [...boxes].filter(([, box]) => box.checked).map(([id]) => id);
      if (ids.length) terms[taxonomy] = ids;
    }
    return {
      title: title.value,
      excerpt: excerpt.value,
      body: body.value(),
      featuredImage: featuredValue.source ? featuredValue : null,
      credits: [...credits],
      terms,
      values,
      seo: { title: seoTitle.value, description: seoDescription.value }
    };
  }

  /** Mark what stops the draft from going on its fields: required fields first, in the writer's words. */
  function check(saved: EntryDraft, list: readonly DraftIssue[]): { blocking: boolean; general: string[] } {
    titleField.setError(null);
    excerptField.setError(null);
    controls.forEach((c) => c.setError(null));
    const general: string[] = [];
    // Required fields first, in the writer's words.
    let blocking = false;
    for (const f of brief.fields)
      if (f.required && fieldEmpty(f, saved.values[f.name])) {
        controls.get(f.name)?.setError('Fill this in before sending.');
        blocking = true;
      }
    for (const issue of list) {
      const [where, what, name] = issue.path;
      // The brief's own checks name the field in their words rather than by path.
      const named = /^Field “(.+?)”/.exec(issue.message)?.[1];
      if (where === 'draft' && what === 'values' && typeof name === 'string' && controls.has(name))
        controls.get(name)!.setError(issue.message);
      else if (named && controls.has(named) && !issue.message.endsWith(' is required.')) controls.get(named)!.setError(issue.message);
      else if (where === 'draft' && what === 'title') titleField.setError(issue.message);
      else if (where === 'draft' && what === 'excerpt') excerptField.setError(issue.message);
      else if (!/^Field “.+” is required\.$/.test(issue.message)) general.push(issue.message);
    }
    return { blocking, general };
  }

  const form = h(
    'div',
    { class: 'entry-fields' },
    titleField.element,
    excerptField.element,
    h('div', { class: 'field' }, h('span', { class: 'label', id: 'body-label' }, 'Body'), body.element),
    session.photos,
    formSection('Featured image', featured.element),
    brief.credits.length
      ? formSection('Byline', h('p', { class: 'help' }, 'Who the entry is credited to, in order.'), creditList, creditAdd)
      : null,
    taxonomyFields.length ? formSection('Filed under', ...taxonomyFields) : null,
    controls.size ? formSection(`${brief.collection.name} details`, ...[...controls.values()].map((c) => c.element)) : null,
    h(
      'details',
      { class: 'form-section' },
      h('summary', { class: 'section-title' }, 'Search engines'),
      labelled('Search title', seoTitle).element,
      labelled('Search description', seoDescription).element
    )
  );

  drawCredits();
  return session.mount(
    briefHeader(brief, brief.mode === 'create' ? `New entry in ${brief.collection.name}` : `Revising an entry in ${brief.collection.name}`),
    { element: form, collect, placed: (d) => placed(brief, d), check }
  );
}
