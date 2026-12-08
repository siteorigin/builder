import type { CopyField, PageCopyBrief, PageCopyDraft } from '../../src/shared/editorial/briefs';
import { imageRefSources, TEXT_MAX, type EditorialRichText, type EditorialRun, type ImageRef } from '../../src/shared/editorial/content';
import { TEXT_LIMITS } from '../../src/shared/text-limits';
import type { MailboxClient } from './api';
import type { GrantRecord } from './db';
import { h, uid } from './dom';
import { drawRun, readRun, select, selectionIn } from './editable';
import { imagePicker } from './fields';
import type { DraftIssue } from './drafts';
import { copyChanges, copyFieldsOf, copyProblem, copyStart, copyTables, CELL_WORDS, type CopyTable } from './page-rules';
import { RichTextEditor } from './richtext';
import { insertText, runText } from '../../src/shared/editorial/runs';
import { briefHeader, openSession, type WriterView } from './session';

/**
 * The page-copy worksheet: every piece of copy the owner offers on one designed page, section by section in the order
 * the page shows it, each in a control of its kind: a line or paragraph of text, rich text, a picture to replace, and
 * each table as a grid of its column names and cells, keeping its rows, columns and links. The draft is the changes
 * alone, by each field's stable ID, so the owner's Builder puts each back where it came from.
 */

interface CopyControl {
  element: HTMLElement;
  value(): unknown;
  setError(message: string | null): void;
  /** Put the field back as the brief gave it. */
  reset(): void;
}

/** A page's rich text offers rewording only: paragraphs and lists, with emphasis; its links stay as they are. */
const COPY_TEXT = {
  types: ['p', 'ul', 'ol'],
  code: false,
  links: false,
  photos: false,
  tables: false,
  rules: false,
  nesting: false,
  keepStructure: true
} as const;

/** A button that puts a field back as the brief gave it. */
function putBackButton(label: string, onClick: () => void): HTMLElement {
  return h(
    'button',
    { type: 'button', class: 'button small field-reset', 'aria-label': `Put back ${label} as it was`, on: { click: onClick } },
    'Put back as it was'
  );
}

/**
 * A field with its label above, its control, and a problem under it, and a way to put it back as the brief gave it:
 * what a field's control cannot undo once the page is reloaded (a picture replaced, a list item joined to the next).
 */
function framed(
  field: CopyField,
  control: HTMLElement,
  labelFor: string | null,
  reset: () => void
): Pick<CopyControl, 'element' | 'setError'> {
  const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const labelId = uid('copy-label');
  const element = h(
    'div',
    { class: 'field copy-field', 'data-field': field.fieldId, ...(labelFor ? {} : { role: 'group', 'aria-labelledby': labelId }) },
    h(
      'div',
      { class: 'copy-label' },
      labelFor ? h('label', { class: 'label', for: labelFor }, field.label) : h('span', { class: 'label', id: labelId }, field.label),
      putBackButton(field.label, reset)
    ),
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
 * One table cell's words, edited in place as a single line: what it holds is read back after every change, and its
 * links stay where they are (drawn as links with no address, which nothing typed can make). Enter, formatting and
 * dropped content do nothing; a paste arrives as plain text on the one line.
 */
function cellEditor(
  field: CopyField,
  start: EditorialRun,
  onChange: () => void
): { element: HTMLElement; value(): EditorialRun; reset(): void } {
  let run = start;
  const el = h('div', {
    class: 'rt-text copy-cell',
    contentEditable: 'true',
    role: 'textbox',
    'aria-label': field.label,
    'data-field': field.fieldId
  });
  drawRun(el, run);
  el.addEventListener('beforeinput', (e) => {
    const type = e.inputType;
    if (type === 'insertParagraph' || type === 'insertLineBreak' || type.startsWith('format') || type === 'insertFromDrop')
      e.preventDefault();
  });
  el.addEventListener('input', () => {
    run = readRun(el);
    // A line break the browser made itself is drawn again as the one line the cell holds.
    if (el.querySelector('br:not(:last-child), div, p')) {
      const at = selectionIn(el);
      drawRun(el, run);
      if (at) select(el, Math.min(at[0], runText(run).length));
    }
    onChange();
  });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' ');
    if (!text) return;
    const [startAt, endAt] = selectionIn(el) ?? [runText(run).length, runText(run).length];
    const [next, at] = insertText(readRun(el), startAt, endAt, text);
    run = next;
    drawRun(el, run);
    select(el, at);
    onChange();
  });
  el.addEventListener('drop', (e) => e.preventDefault());
  return {
    element: el,
    value: () => run,
    reset() {
      run = field.value as EditorialRun;
      drawRun(el, run);
    }
  };
}

/**
 * A line of text for a column's name, or a field's words. Until the writer types in it, its value is exactly what it
 * started with, line endings and all, so a field left alone is never sent as a change.
 */
function textInput(
  field: CopyField,
  start: string,
  onChange: () => void,
  id?: string
): { input: HTMLInputElement | HTMLTextAreaElement; value(): string; reset(): void } {
  let held = start;
  const multiline = !!field.multiline || start.includes('\n');
  const typed = () => {
    held = input.value;
    onChange();
  };
  const attrs = { id, class: 'input', maxLength: field.maxLength ?? TEXT_MAX, value: start, on: { input: typed } };
  const input = (multiline ? h('textarea', { ...attrs, rows: 3 }) : h('input', { ...attrs, type: 'text' })) as
    HTMLInputElement | HTMLTextAreaElement;
  return {
    input,
    value: () => held,
    reset() {
      held = typeof field.value === 'string' ? field.value : '';
      input.value = held;
    }
  };
}

export async function pageCopyWriter(client: MailboxClient, grant: GrantRecord, brief: PageCopyBrief): Promise<WriterView> {
  const session = await openSession<PageCopyDraft>(client, grant, brief, () => ({ changes: [] }), 'page');
  const changed = session.changed;
  const start = copyStart(brief, session.start);
  const fields = new Map(copyFieldsOf(brief).map((f) => [f.fieldId, f]));
  const controls = new Map<string, CopyControl>();

  /** The control for one field outside a table. */
  function control(field: CopyField): CopyControl {
    const value = start.get(field.fieldId);
    switch (field.kind) {
      case 'text': {
        const id = uid('copy');
        const text = textInput(field, typeof value === 'string' ? value : '', changed, id);
        const reset = () => {
          text.reset();
          changed();
        };
        return { ...framed(field, text.input, id, reset), value: text.value, reset };
      }
      case 'richtext': {
        const editor = new RichTextEditor((value as EditorialRichText) ?? [], session.pictures, changed, field.label, COPY_TEXT);
        // Putting it back is a step of the editor's own, which it reports as a change.
        const reset = () => editor.reset(field.value as EditorialRichText);
        return { ...framed(field, editor.element, null, reset), value: () => editor.value(), reset };
      }
      case 'image': {
        const id = uid('copy-alt');
        const picker = imagePicker(value as ImageRef, { pictures: session.pictures, onChange: changed }, changed, {
          replace: true,
          altMax: TEXT_LIMITS.imageAlt,
          id
        });
        const reset = () => {
          picker.set(field.value as ImageRef);
          changed();
        };
        return { ...framed(field, picker.element, null, reset), value: () => picker.value(), reset };
      }
      case 'cell': {
        // A cell offered without its table's other parts: a line of its own.
        const cell = cellEditor(field, (value as EditorialRun) ?? [], changed);
        const reset = () => {
          cell.reset();
          changed();
        };
        const box = h('div', { class: 'input copy-cell-alone' }, cell.element);
        return { ...framed(field, box, null, reset), value: cell.value, reset };
      }
    }
  }

  /** A table's grid: its column names above, its cells in rows below, each where the table has it. */
  function grid(table: CopyTable): HTMLElement {
    const problems = new Map<string, string>();
    const error = h('div', { class: 'field-error', role: 'alert', hidden: true });
    const firstLabel = fields.get(table.first)?.label ?? '';
    const name = firstLabel.includes(': ') ? firstLabel.slice(0, firstLabel.lastIndexOf(': ')) : 'Table';
    const labelId = uid('copy-table');
    const element = h('div', { class: 'field copy-table', 'data-field': table.first, role: 'group', 'aria-labelledby': labelId });
    /** The fields of this table, for putting it back. */
    const parts: string[] = [];
    const marked = (field: CopyField, holder: HTMLElement) => (message: string | null) => {
      if (message) problems.set(field.fieldId, `${field.label}: ${message}`);
      else problems.delete(field.fieldId);
      holder.classList.toggle('invalid', !!message);
      error.replaceChildren(...[...problems.values()].map((m) => h('p', {}, m)));
      error.hidden = !problems.size;
      element.classList.toggle('invalid', problems.size > 0);
    };
    const head = h(
      'tr',
      {},
      ...table.columns.map((c) => {
        if (!c.field) return h('th', { class: 'copy-fixed' });
        const field = c.field;
        const value = start.get(field.fieldId);
        const text = textInput(field, typeof value === 'string' ? value : '', changed);
        text.input.setAttribute('aria-label', field.label);
        const th = h('th', {}, text.input);
        controls.set(field.fieldId, { element: th, value: text.value, setError: marked(field, th), reset: text.reset });
        parts.push(field.fieldId);
        return th;
      })
    );
    const body = table.rows.map((row) =>
      h(
        'tr',
        {},
        ...table.columns.map((c) => {
          const field = row.cells.get(c.columnId);
          if (!field) return h('td', { class: 'copy-fixed' });
          const cell = cellEditor(field, (start.get(field.fieldId) as EditorialRun) ?? [], changed);
          const td = h('td', {}, cell.element);
          controls.set(field.fieldId, { element: td, value: cell.value, setError: marked(field, td), reset: cell.reset });
          parts.push(field.fieldId);
          return td;
        })
      )
    );
    const putBack = () => {
      for (const id of parts) controls.get(id)?.reset();
      changed();
    };
    element.append(
      h('div', { class: 'copy-label' }, h('span', { class: 'label', id: labelId }, name), putBackButton(name, putBack)),
      h(
        'p',
        { class: 'help' },
        `Reword the column names and cells. A cell holds up to ${CELL_WORDS} characters, and its links stay as they are.`
      ),
      h('div', { class: 'rt-table-scroll' }, h('table', { class: 'rt-table copy-grid' }, h('thead', {}, head), h('tbody', {}, ...body))),
      error
    );
    return element;
  }

  const tables = copyTables(brief);
  const sections = brief.sections.flatMap((section) => {
    const children: HTMLElement[] = [];
    for (const field of section.fields) {
      const table = tables.get(field.fieldId);
      if (table) {
        // Shown once, where its first part comes; its later parts (a long table goes on in a later section) are in it.
        if (table.first === field.fieldId) children.push(grid(table));
        continue;
      }
      const c = control(field);
      controls.set(field.fieldId, c);
      children.push(c.element);
    }
    return children.length
      ? [
          h(
            'section',
            { class: 'form-section', 'data-section': section.sectionId },
            h('h2', { class: 'section-title' }, section.label),
            ...children
          )
        ]
      : [];
  });

  function collect(): PageCopyDraft {
    return { changes: copyChanges(brief, new Map([...controls].map(([id, c]) => [id, c.value()]))) };
  }

  /** The photos a worksheet places: the pictures it replaces. */
  function placed(draft: PageCopyDraft): Set<string> {
    const ids = draft.changes.flatMap((c) =>
      fields.get(c.fieldId)?.kind === 'image' ? imageRefSources(c.value).flatMap((s) => ('attachmentId' in s ? [s.attachmentId] : [])) : []
    );
    return new Set(ids);
  }

  /** Mark what stops the saved draft from going on the fields it changes: the page's own rules, then the protocol's. */
  function check(saved: PageCopyDraft, issues: readonly DraftIssue[]): { blocking: boolean; general: string[] } {
    controls.forEach((c) => c.setError(null));
    let blocking = false;
    for (const change of saved.changes) {
      const field = fields.get(change.fieldId);
      const problem = field ? copyProblem(field, change.value) : null;
      if (problem) {
        controls.get(change.fieldId)?.setError(problem);
        blocking = true;
      }
    }
    const general: string[] = [];
    for (const issue of issues) {
      const [where, what, which] = issue.path;
      const fieldId =
        where === 'draft' && what === 'changes' && typeof which === 'number'
          ? saved.changes[which]?.fieldId
          : /^Field “(.+?)”/.exec(issue.message)?.[1];
      const c = fieldId ? controls.get(fieldId) : undefined;
      if (c) c.setError(issue.message.replace(/^Field “.+?”: /, ''));
      else general.push(issue.message);
    }
    return { blocking, general };
  }

  const hasPictures = copyFieldsOf(brief).some((f) => f.kind === 'image');
  const form = h(
    'div',
    { class: 'entry-fields' },
    h(
      'p',
      { class: 'help' },
      'Reword the page’s copy where it stands. Only what you change is sent, and the page’s layout stays as the site owner made it.'
    ),
    ...sections,
    hasPictures ? session.photos : null
  );

  return session.mount(briefHeader(brief, `The copy of the page “${brief.pageTitle}”`), { element: form, collect, placed, check });
}
