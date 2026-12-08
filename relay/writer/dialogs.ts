import type { EditorialLink } from '../../src/shared/editorial/content';
import { h, uid } from './dom';
import { linkFrom, WRITER_LINK_TYPES } from './editable';

/**
 * The writer's modal dialogs, each a native `<dialog>`: the browser keeps focus inside it, closes it on Escape and
 * hands focus back to what opened it.
 */

/** Every dialog open now, each with how to cancel it. */
const open = new Set<() => void>();

/** Cancel every open dialog, as Escape would: the page it belonged to is going away. */
export function dismissDialogs(): void {
  for (const cancel of [...open]) cancel();
}

function modal<T>(build: (close: (value: T) => void) => { title: string; body: Node[]; cancelValue: T }): Promise<T> {
  return new Promise((resolve) => {
    const titleId = uid('dialog-title');
    let settled = false;
    const dialog = h('dialog', { class: 'dialog', 'aria-labelledby': titleId });
    const close = (value: T) => {
      if (settled) return;
      settled = true;
      open.delete(cancel);
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    const { title, body, cancelValue } = build(close);
    const cancel = () => close(cancelValue);
    open.add(cancel);
    dialog.append(h('h2', { id: titleId }, title), ...body);
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(cancelValue);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Ask a yes-or-no question; true when the writer confirms. */
export function confirmDialog(title: string, message: string, confirm: string, danger = false): Promise<boolean> {
  return modal<boolean>((close) => ({
    title,
    cancelValue: false,
    body: [
      h('p', {}, message),
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'button', on: { click: () => close(false) } }, 'Cancel'),
        h('button', { type: 'button', class: danger ? 'button danger' : 'button primary', on: { click: () => close(true) } }, confirm)
      )
    ]
  }));
}

/** What the link dialog answers: a link to set, 'remove' to unlink, or null when the writer cancelled. */
export type LinkAnswer = EditorialLink | 'remove' | null;

/** Ask where a link goes, starting from the link the text has now, if any. */
export function linkDialog(current: EditorialLink | null): Promise<LinkAnswer> {
  return modal<LinkAnswer>((close) => {
    const typeId = uid('link-type');
    const targetId = uid('link-target');
    const errorId = uid('link-error');
    const known = WRITER_LINK_TYPES.some((t) => t.type === current?.type);
    const type = h(
      'select',
      { id: typeId, class: 'input' },
      ...WRITER_LINK_TYPES.map((t) =>
        h('option', { value: t.type, selected: known ? current?.type === t.type : t.type === 'url' }, t.label)
      )
    );
    const target = h('input', {
      id: targetId,
      class: 'input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: false,
      value: known ? current!.target : '',
      'aria-describedby': errorId
    });
    const newTab = h('input', { type: 'checkbox', checked: !!current?.newTab });
    const error = h('p', { id: errorId, class: 'field-error', role: 'alert', hidden: true });
    const placeholder = () => {
      target.placeholder = WRITER_LINK_TYPES.find((t) => t.type === type.value)?.placeholder ?? '';
    };
    type.addEventListener('change', placeholder);
    placeholder();
    const apply = (e: Event) => {
      e.preventDefault();
      const link = linkFrom(type.value, target.value, newTab.checked);
      if (typeof link === 'string') {
        error.textContent = link;
        error.hidden = false;
        target.setAttribute('aria-invalid', 'true');
        target.focus();
        return;
      }
      close(link);
    };
    const form = h(
      'form',
      { class: 'dialog-form', on: { submit: apply } },
      h('label', { class: 'label', for: typeId }, 'Link to'),
      type,
      h('label', { class: 'label', for: targetId }, 'Address'),
      target,
      error,
      h('label', { class: 'check' }, newTab, 'Open in a new tab'),
      h(
        'div',
        { class: 'dialog-actions' },
        current ? h('button', { type: 'button', class: 'button danger', on: { click: () => close('remove') } }, 'Remove link') : null,
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'button', on: { click: () => close(null) } }, 'Cancel'),
        h('button', { type: 'submit', class: 'button primary' }, current ? 'Update link' : 'Add link')
      )
    );
    queueMicrotask(() => target.focus());
    return { title: current ? 'Edit link' : 'Add a link', cancelValue: null, body: [form] };
  });
}

/** One picture the writer can choose: a photo attached to the draft, with its preview. */
export interface PictureChoice {
  attachmentId: string;
  name: string;
  url: string | null;
}

/**
 * Ask which photo to place: one already attached, or a new one, which `attach` checks and adds to the draft (answering
 * its attachment ID, or a problem to show). Null when the writer cancelled.
 */
export function pictureDialog(
  choices: PictureChoice[],
  attach: (file: File) => Promise<{ attachmentId: string } | { problem: string }>
): Promise<string | null> {
  return modal<string | null>((close) => {
    const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const file = h('input', {
      type: 'file',
      accept: 'image/jpeg,image/png,image/webp',
      class: 'visually-hidden',
      on: {
        change: () =>
          void (async () => {
            const chosen = file.files?.[0];
            file.value = '';
            if (!chosen) return;
            const added = await attach(chosen);
            if ('attachmentId' in added) close(added.attachmentId);
            else {
              error.textContent = added.problem;
              error.hidden = false;
            }
          })()
      }
    }) as HTMLInputElement;
    const grid = h(
      'div',
      { class: 'picture-grid' },
      ...choices.map((c) =>
        h(
          'button',
          { type: 'button', class: 'picture-choice', on: { click: () => close(c.attachmentId) } },
          c.url ? h('img', { src: c.url, alt: '' }) : h('span', { class: 'picture-missing' }, 'No preview'),
          h('span', { class: 'picture-name' }, c.name)
        )
      )
    );
    return {
      title: 'Place a photo',
      cancelValue: null,
      body: [
        choices.length ? grid : h('p', { class: 'muted' }, 'No photos are attached yet.'),
        error,
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'button', on: { click: () => file.click() } }, 'Attach a new photo'),
          file,
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'button', on: { click: () => close(null) } }, 'Cancel')
        )
      ]
    };
  });
}
