import { newId } from '../../src/shared/editorial/bytes';
import { MAX_GALLERY_PHOTOS, MAX_LIST_ROWS, TEXT_MAX, type FieldDescriptor, type ImageRef } from '../../src/shared/editorial/content';
import { h, icon, ICONS, uid } from './dom';
import { linkFrom, WRITER_LINK_TYPES } from './editable';
import { RichTextEditor, type PictureHost } from './richtext';

/**
 * A control for each kind of custom field a brief can offer (content.ts, FIELD_DESCRIPTOR_SCHEMA), each holding its
 * value as the protocol has it. A field left empty is left out of the draft (undefined) rather than sent blank, but
 * for a checkbox, whose false is a value.
 */

type Cell = Extract<FieldDescriptor, { kind: 'list' }>['fields'][number];
type AnyField = FieldDescriptor | Cell;

export interface FieldControl {
  element: HTMLElement;
  /** The field's value now; undefined when it is empty. */
  value(): unknown;
  /** Show a problem under the field, or clear it. */
  setError(message: string | null): void;
}

export interface FieldContext {
  pictures: PictureHost;
  onChange(): void;
}

/** A field's label, its help and its problem, around its control. */
function frame(field: AnyField, control: HTMLElement, labelFor: string | null): Pick<FieldControl, 'element' | 'setError'> {
  const errorId = uid('field-error');
  const helpId = uid('field-help');
  const error = h('p', { id: errorId, class: 'field-error', role: 'alert', hidden: true });
  const label = h(
    labelFor ? 'label' : 'span',
    { class: 'label', for: labelFor },
    field.label,
    field.required ? h('span', { class: 'required' }, ' (required)') : null
  );
  const help = field.help ? h('p', { id: helpId, class: 'help' }, field.help) : null;
  // The control is not in the document yet: found inside what it was given.
  const described = labelFor ? (control.id === labelFor ? control : control.querySelector(`#${CSS.escape(labelFor)}`)) : null;
  described?.setAttribute('aria-describedby', [help ? helpId : '', errorId].filter(Boolean).join(' '));
  const element = h(
    labelFor ? 'div' : 'fieldset',
    { class: 'field', 'data-field': field.name },
    labelFor
      ? label
      : h('legend', { class: 'label' }, field.label, field.required ? h('span', { class: 'required' }, ' (required)') : null),
    help,
    control,
    error
  );
  return {
    element,
    setError(message) {
      error.textContent = message ?? '';
      error.hidden = !message;
      element.classList.toggle('invalid', !!message);
    }
  };
}

/**
 * A photo picker for an image value: a preview, a description, and choose, change or remove. With `replace` (a page's
 * picture), it is changed for another but never removed, and whether it is decorative stays as it was; `altMax` bounds
 * its description.
 */
export function imagePicker(
  start: ImageRef | null,
  ctx: FieldContext,
  onChange: (value: ImageRef) => void,
  options: { replace?: boolean; altMax?: number; id?: string } = {}
): { element: HTMLElement; value(): ImageRef; set(next: ImageRef): void } {
  let value: ImageRef = start ? structuredClone(start) : { source: null, alt: '' };
  const element = h('div', { class: 'image-field' });
  const draw = () => {
    const source = value.source;
    const url = source && 'attachmentId' in source ? ctx.pictures.url(source.attachmentId) : null;
    const pick = ctx.pictures.pick;
    const choose = async () => {
      const attachmentId = await pick?.();
      if (!attachmentId) return;
      value = { ...value, source: { attachmentId } };
      onChange(value);
      draw();
    };
    if (!source) {
      element.replaceChildren(
        pick
          ? h('button', { type: 'button', class: 'button', on: { click: () => void choose() } }, icon(ICONS.image), 'Choose a photo')
          : h('p', { class: 'muted small' }, 'This link does not take photos.')
      );
      return;
    }
    const altId = options.id ?? uid('alt');
    const alt = h('input', {
      id: altId,
      class: 'input',
      type: 'text',
      maxLength: options.altMax,
      value: value.alt,
      disabled: !!value.decorative,
      placeholder: 'What the photo shows, for people who cannot see it',
      on: {
        input: () => {
          value.alt = alt.value;
          onChange(value);
        }
      }
    }) as HTMLInputElement;
    const decorative = h('input', {
      type: 'checkbox',
      checked: !!value.decorative,
      disabled: !!options.replace,
      on: {
        change: () => {
          if (decorative.checked) value = { ...value, alt: '', decorative: true };
          else {
            value = { ...value };
            delete value.decorative;
          }
          alt.value = value.alt;
          alt.disabled = decorative.checked;
          onChange(value);
        }
      }
    }) as HTMLInputElement;
    element.replaceChildren(
      url
        ? h('img', { class: 'image-preview', src: url, alt: '' })
        : h(
            'div',
            { class: 'image-preview missing' },
            'assetId' in source ? 'A picture from the site’s library' : 'This photo is no longer attached'
          ),
      h(
        'div',
        { class: 'image-fields' },
        h('label', { class: 'label', for: altId }, 'Description'),
        alt,
        h('label', { class: 'check' }, decorative, 'Decorative: it adds nothing to the words'),
        h(
          'div',
          { class: 'row' },
          pick ? h('button', { type: 'button', class: 'button small', on: { click: () => void choose() } }, 'Change') : null,
          options.replace
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  class: 'button small',
                  on: {
                    click: () => {
                      value = { source: null, alt: '' };
                      onChange(value);
                      draw();
                    }
                  }
                },
                'Remove'
              )
        )
      )
    );
  };
  draw();
  return {
    element,
    value: () => value,
    /** Show `next` in place of what the picker holds. */
    set(next) {
      value = structuredClone(next);
      draw();
    }
  };
}

/**
 * The control for one field (or one cell of a list field's row), starting from `start`. Until the writer changes it,
 * its value is exactly the value it started from, so a field the writer never touched comes back as it came (an
 * option or a link the form cannot show in full, references in their own order).
 */
export function fieldControl(field: AnyField, start: unknown, ctx: FieldContext): FieldControl {
  let touched = false;
  const control = makeControl(field, start, {
    ...ctx,
    onChange: () => {
      touched = true;
      ctx.onChange();
    }
  });
  return { ...control, value: () => (touched || start === undefined ? control.value() : start) };
}

function makeControl(field: AnyField, start: unknown, ctx: FieldContext): FieldControl {
  const id = uid(`field-${field.name}`);
  const changed = () => ctx.onChange();
  switch (field.kind) {
    case 'string': {
      const attrs = {
        id,
        class: 'input',
        maxLength: field.maxLength ?? TEXT_MAX,
        value: typeof start === 'string' ? start : '',
        on: { input: changed }
      };
      const input = (field.multiline ? h('textarea', { ...attrs, rows: 4 }) : h('input', { ...attrs, type: 'text' })) as
        HTMLInputElement | HTMLTextAreaElement;
      return { ...frame(field, input, id), value: () => (input.value === '' ? undefined : input.value) };
    }
    case 'number': {
      const input = h('input', {
        id,
        class: 'input',
        type: 'number',
        inputmode: field.integer ? 'numeric' : 'decimal',
        step: field.integer ? 1 : 'any',
        min: field.min,
        max: field.max,
        value: typeof start === 'number' ? String(start) : '',
        on: { input: changed }
      }) as HTMLInputElement;
      return {
        ...frame(field, input, id),
        // What the browser could not read as a number is a mistake to show, not an empty field.
        value: () =>
          input.validity.badInput
            ? NaN
            : input.value.trim() === ''
              ? undefined
              : Number.isFinite(input.valueAsNumber)
                ? input.valueAsNumber
                : NaN
      };
    }
    case 'boolean': {
      const input = h('input', { id, type: 'checkbox', checked: start === true, on: { change: changed } }) as HTMLInputElement;
      const control = h('label', { class: 'check' }, input, field.label);
      const framed = frame({ ...field, label: field.label }, control, null);
      framed.element.querySelector('legend')?.classList.add('visually-hidden');
      return { ...framed, value: () => input.checked };
    }
    case 'enum':
    case 'audio': {
      const options =
        field.kind === 'enum'
          ? field.options.map((o) => ({ value: o.value, label: o.label }))
          : field.choices.map((c) => ({ value: c.assetId, label: c.label }));
      const current = field.kind === 'enum' ? start : (start as { assetId?: string } | null)?.assetId;
      const select = h(
        'select',
        { id, class: 'input', on: { change: changed } },
        h('option', { value: '', selected: !current }, field.kind === 'audio' ? 'No recording' : 'Choose…'),
        ...options.map((o) => h('option', { value: o.value, selected: o.value === current }, o.label))
      ) as HTMLSelectElement;
      return {
        ...frame(field, select, id),
        value: () =>
          field.kind === 'audio' ? (select.value ? { assetId: select.value } : null) : select.value === '' ? undefined : select.value
      };
    }
    case 'date': {
      const input = h('input', {
        id,
        class: 'input',
        type: 'date',
        value: typeof start === 'string' ? start : '',
        on: { input: changed }
      }) as HTMLInputElement;
      return { ...frame(field, input, id), value: () => (input.value === '' ? undefined : input.value) };
    }
    case 'reference': {
      if (!field.multiple) {
        const select = h(
          'select',
          { id, class: 'input', on: { change: changed } },
          h('option', { value: '', selected: !start }, 'None'),
          ...field.choices.map((c) => h('option', { value: c.entryId, selected: c.entryId === start }, c.label))
        ) as HTMLSelectElement;
        return { ...frame(field, select, id), value: () => (select.value === '' ? undefined : select.value) };
      }
      const chosen = new Set(Array.isArray(start) ? (start as string[]) : []);
      const boxes = field.choices.map(
        (c) =>
          [
            c.entryId,
            h('input', { type: 'checkbox', checked: chosen.has(c.entryId), on: { change: changed } }) as HTMLInputElement
          ] as const
      );
      const list = h('div', { class: 'choices' }, ...field.choices.map((c, i) => h('label', { class: 'check' }, boxes[i][1], c.label)));
      return {
        ...frame(field, list, null),
        value: () => {
          const ids = boxes.filter(([, box]) => box.checked).map(([entryId]) => entryId);
          return ids.length ? ids : undefined;
        }
      };
    }
    case 'link': {
      const link = start && typeof start === 'object' ? (start as { type: string; target: string; newTab?: boolean }) : null;
      const known = WRITER_LINK_TYPES.some((t) => t.type === link?.type);
      const type = h(
        'select',
        { class: 'input compact', 'aria-label': `${field.label}: kind of link`, on: { change: changed } },
        ...WRITER_LINK_TYPES.map((t) => h('option', { value: t.type, selected: known ? link?.type === t.type : t.type === 'url' }, t.label))
      ) as HTMLSelectElement;
      const target = h('input', {
        id,
        class: 'input',
        type: 'text',
        spellcheck: false,
        value: link?.target ?? '',
        on: { input: changed }
      }) as HTMLInputElement;
      const newTab = h('input', { type: 'checkbox', checked: !!link?.newTab, on: { change: changed } }) as HTMLInputElement;
      const control = h(
        'div',
        { class: 'link-field' },
        h('div', { class: 'row' }, type, target),
        h('label', { class: 'check' }, newTab, 'Open in a new tab')
      );
      return {
        ...frame(field, control, id),
        value: () => {
          if (!target.value.trim()) return undefined;
          // A site link from the brief that this page cannot edit is kept as it came.
          if (link && !known && target.value === link.target) return link;
          const made = linkFrom(type.value, target.value, newTab.checked);
          return typeof made === 'string' ? { type: type.value, target: target.value, ...(newTab.checked ? { newTab: true } : {}) } : made;
        }
      };
    }
    case 'image': {
      const picker = imagePicker((start as ImageRef | null) ?? null, ctx, changed);
      return {
        ...frame(field, picker.element, null),
        value: () => (picker.value().source ? picker.value() : undefined)
      };
    }
    case 'richtext': {
      const editor = new RichTextEditor(Array.isArray(start) ? start : [], ctx.pictures, changed, field.label);
      return {
        ...frame(field, editor.element, null),
        value: () => {
          const blocks = editor.value();
          return blocks.length ? blocks : undefined;
        }
      };
    }
    case 'gallery':
      return galleryControl(field, start, ctx);
    case 'list':
      return listControl(field, start, ctx);
  }
}

type GalleryItem = { id: string; image: ImageRef; caption: string };

function galleryControl(field: Extract<FieldDescriptor, { kind: 'gallery' }>, start: unknown, ctx: FieldContext): FieldControl {
  let items: GalleryItem[] = Array.isArray(start) ? structuredClone(start as GalleryItem[]) : [];
  const max = field.max ?? MAX_GALLERY_PHOTOS;
  const list = h('div', { class: 'gallery' });
  const add = h(
    'button',
    { type: 'button', class: 'button', hidden: !ctx.pictures.pick, on: { click: () => void addPhoto() } },
    icon(ICONS.plus),
    'Add a photo'
  );
  const addPhoto = async () => {
    const attachmentId = await ctx.pictures.pick?.();
    if (!attachmentId) return;
    items.push({ id: newId(), image: { source: { attachmentId }, alt: '' }, caption: '' });
    draw();
    ctx.onChange();
  };
  const draw = () => {
    list.replaceChildren(
      ...items.map((item, i) => {
        const picker = imagePicker(item.image, ctx, (image) => {
          if (!image.source) {
            items.splice(i, 1);
            draw();
          } else item.image = image;
          ctx.onChange();
        });
        const caption = h('input', {
          class: 'input',
          type: 'text',
          maxLength: 300,
          placeholder: 'Caption (optional)',
          'aria-label': `Caption of photo ${i + 1}`,
          value: item.caption,
          on: {
            input: () => {
              item.caption = caption.value;
              ctx.onChange();
            }
          }
        }) as HTMLInputElement;
        return h(
          'div',
          { class: 'gallery-item' },
          picker.element,
          caption,
          rowTools(items, i, `photo ${i + 1}`, () => (draw(), ctx.onChange()))
        );
      })
    );
    add.disabled = items.length >= max;
  };
  draw();
  return {
    ...frame(field, h('div', {}, list, add), null),
    value: () => (items.length ? items : undefined)
  };
}

/** Move up, move down and remove, for one row of a repeating field. */
function rowTools<T>(rows: T[], i: number, what: string, changed: () => void): HTMLElement {
  const move = (to: number) => () => {
    const [row] = rows.splice(i, 1);
    rows.splice(to, 0, row);
    changed();
  };
  return h(
    'div',
    { class: 'row-tools' },
    h(
      'button',
      { type: 'button', class: 'tool', 'aria-label': `Move ${what} up`, title: 'Move up', disabled: i === 0, on: { click: move(i - 1) } },
      icon(ICONS.up)
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'tool',
        'aria-label': `Move ${what} down`,
        title: 'Move down',
        disabled: i === rows.length - 1,
        on: { click: move(i + 1) }
      },
      icon(ICONS.down)
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'tool',
        'aria-label': `Remove ${what}`,
        title: 'Remove',
        on: {
          click: () => {
            rows.splice(i, 1);
            changed();
          }
        }
      },
      icon(ICONS.remove)
    )
  );
}

type ListRow = { id: string; values: Record<string, unknown> };

function listControl(field: Extract<FieldDescriptor, { kind: 'list' }>, start: unknown, ctx: FieldContext): FieldControl {
  const rows: { id: string; cells: Map<string, FieldControl> }[] = [];
  const container = h('div', { class: 'list-rows' });
  const max = field.max ?? MAX_LIST_ROWS;
  const add = h(
    'button',
    { type: 'button', class: 'button', on: { click: () => (addRow(null), draw(), ctx.onChange()) } },
    icon(ICONS.plus),
    `Add ${field.itemLabel.toLowerCase()}`
  );
  const addRow = (row: ListRow | null) =>
    rows.push({
      id: row?.id ?? newId(),
      cells: new Map(
        field.fields.map((cell) => [
          cell.name,
          fieldControl(cell, row && Object.hasOwn(row.values, cell.name) ? row.values[cell.name] : undefined, ctx)
        ])
      )
    });
  if (Array.isArray(start)) for (const row of start as ListRow[]) addRow(row);
  const draw = () => {
    container.replaceChildren(
      ...rows.map((row, i) =>
        h(
          'fieldset',
          { class: 'list-row' },
          h('legend', { class: 'label' }, `${field.itemLabel} ${i + 1}`),
          ...[...row.cells.values()].map((c) => c.element),
          rowTools(rows, i, `${field.itemLabel.toLowerCase()} ${i + 1}`, () => (draw(), ctx.onChange()))
        )
      )
    );
    add.disabled = rows.length >= max;
  };
  draw();
  return {
    ...frame(field, h('div', {}, container, add), null),
    value: () => {
      if (!rows.length) return undefined;
      return rows.map((row) => {
        const values: Record<string, unknown> = {};
        for (const [name, control] of row.cells) {
          const v = control.value();
          if (v !== undefined) values[name] = v;
        }
        return { id: row.id, values };
      });
    }
  };
}
