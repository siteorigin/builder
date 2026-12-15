import { MAX_LIST_DEPTH, MAX_TABLE_COLUMNS, type EditorialRichText, type EditorialRun } from '../../src/shared/editorial/content';
import { linkDialog } from './dialogs';
import { announce, h, icon, ICONS, uid } from './dom';
import { drawRun, readRun, select, selectionIn } from './editable';
import {
  blockRuns,
  cleanRichText,
  convertBlock,
  insertText,
  isTextType,
  joinRuns,
  linkRange,
  listNumbers,
  normalizeBlocks,
  plainRun,
  runText,
  setLink,
  splitRun,
  toggleMark,
  type Block,
  type ListType,
  type Mark,
  type TextType
} from '../../src/shared/editorial/runs';

/**
 * The writer's rich text editor: a document's blocks (paragraphs, headings, quotes, code, lists, tables, rules and
 * photos) held in the protocol's own model and drawn on the page. Typing edits each run in place and is read back
 * after every change; everything structural (Enter, Backspace at a block's start, Tab in a list, the toolbar, a paste)
 * changes the model and redraws it, so what the editor holds is always what it sends. A paste arrives as plain text.
 */

/** How the editor finds and shows the draft's photos. */
export interface PictureHost {
  url(attachmentId: string): string | null;
  name(attachmentId: string): string | null;
  /**
   * Ask the writer for a photo to place; its attachment ID, or null. Absent when the link takes no attached photos
   * (GrantScope.allowAttachments): nothing offers to place one then.
   */
  pick: (() => Promise<string | null>) | null;
}

const BLOCK_TYPES: { value: TextType | ListType | 'pre'; label: string }[] = [
  { value: 'p', label: 'Paragraph' },
  { value: 'h2', label: 'Heading' },
  { value: 'h3', label: 'Subheading' },
  { value: 'h4', label: 'Minor heading' },
  { value: 'blockquote', label: 'Quote' },
  { value: 'ul', label: 'Bulleted list' },
  { value: 'ol', label: 'Numbered list' },
  { value: 'check', label: 'Checklist' },
  { value: 'pre', label: 'Code' }
];
const BLOCK_LABEL = Object.fromEntries(BLOCK_TYPES.map((t) => [t.value, t.label]));
const HISTORY = 100;
const isMod = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

/**
 * What an editor offers, for text whose destination takes less than an entry's body does (a page's prose, a page's
 * copy): the block styles, in the order shown, and whether code can be marked, links made or changed, photos placed,
 * tables and dividers inserted, and list items indented. Everything, unless said otherwise.
 */
export interface RichTextOptions {
  types?: readonly (TextType | ListType | 'pre')[];
  code?: boolean;
  links?: boolean;
  photos?: boolean;
  tables?: boolean;
  rules?: boolean;
  nesting?: boolean;
  /**
   * Keep the text's structure as it is (a page's copy, which is reworded and never rearranged): a heading or a quote
   * stays one line of its kind and a checklist as many items, and pictures, tables and dividers stay where they are.
   * Enter, Backspace and a paste change only paragraphs and bulleted or numbered lists.
   */
  keepStructure?: boolean;
}

/** The blocks rewording may add, join or remove: paragraphs and bulleted or numbered lists. */
const PROSE = new Set<string>(['p', 'ul', 'ol']);

/** A run's place: its block, and its item, or its row and cell. */
type Path = [number] | [number, number] | [number, number, number];

/** The items after a place a list is split at: they count on from what is before them, or from 1, never from where the whole list began. */
function itemsAfter({ start: _start, ...list }: Extract<Block, { items: unknown }>, items: EditorialRun[]): Block {
  return { ...list, items };
}

export class RichTextEditor {
  readonly element: HTMLElement;
  private blocks: Block[];
  private readonly body: HTMLElement;
  private readonly kind: HTMLSelectElement;
  private active: HTMLElement | null = null;
  private past: string[] = [];
  private future: string[] = [];
  private typedAt = 0;
  private readonly offers: Required<Omit<RichTextOptions, 'types'>> & { types: ReadonlySet<string> };

  constructor(
    blocks: EditorialRichText,
    private readonly host: PictureHost,
    private readonly onChange: () => void,
    label: string,
    options: RichTextOptions = {}
  ) {
    this.offers = {
      types: new Set(options.types ?? BLOCK_TYPES.map((t) => t.value)),
      code: options.code ?? true,
      links: options.links ?? true,
      photos: (options.photos ?? true) && !!host.pick,
      tables: options.tables ?? true,
      rules: options.rules ?? true,
      nesting: options.nesting ?? true,
      keepStructure: options.keepStructure ?? false
    };
    this.blocks = blocks.length ? structuredClone(blocks) : [{ type: 'p', spans: [] }];
    const kindId = uid('block-kind');
    // A style the editor does not offer is still named, for a block that already has it, but cannot be chosen.
    const offered = options.types
      ? [...options.types, ...BLOCK_TYPES.map((t) => t.value).filter((t) => !options.types!.includes(t))]
      : null;
    this.kind = h(
      'select',
      { id: kindId, class: 'input compact', 'aria-label': 'Block style', on: { change: () => this.setType(this.kind.value as TextType) } },
      ...(offered ?? BLOCK_TYPES.map((t) => t.value)).map((value) =>
        h('option', { value, ...(this.offers.types.has(value) ? {} : { hidden: true, disabled: true }) }, BLOCK_LABEL[value])
      )
    );
    const tool = (title: string, content: Node | string, action: () => void, extra: Record<string, unknown> = {}) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tool',
          title,
          'aria-label': title,
          on: { mousedown: (e) => e.preventDefault(), click: action },
          ...extra
        },
        content
      );
    const { code, links, photos, tables, rules } = this.offers;
    const toolbar = h(
      'div',
      { class: 'rt-toolbar', role: 'toolbar', 'aria-label': `${label} formatting` },
      this.kind,
      tool('Bold (Ctrl+B)', h('strong', {}, 'B'), () => this.format('strong')),
      tool('Italic (Ctrl+I)', h('em', {}, 'I'), () => this.format('em')),
      code ? tool('Code (Ctrl+E)', h('code', {}, '</>'), () => this.format('code')) : null,
      links ? tool('Link (Ctrl+K)', icon(ICONS.link), () => void this.link()) : null,
      photos || tables || rules ? h('span', { class: 'rt-divider', 'aria-hidden': 'true' }) : null,
      photos ? tool('Place a photo', icon(ICONS.image), () => void this.insertPhoto()) : null,
      tables
        ? tool('Insert a table', h('span', { 'aria-hidden': 'true' }, '▦'), () =>
            this.insert({
              type: 'table',
              head: true,
              rows: [
                [[], []],
                [[], []]
              ]
            })
          )
        : null,
      rules ? tool('Insert a divider', h('span', { 'aria-hidden': 'true' }, '—'), () => this.insert({ type: 'hr' })) : null
    );
    this.body = h('div', { class: 'rt-body', role: 'group', 'aria-label': label });
    this.element = h('div', { class: 'rt' }, toolbar, this.body);
    this.listen();
    this.draw();
  }

  /** Start again from `blocks`, as a step the writer can undo. */
  reset(blocks: EditorialRichText): void {
    this.checkpoint();
    this.blocks = blocks.length ? structuredClone(blocks) : [{ type: 'p', spans: [] }];
    this.changed(null);
  }

  /** What the editor holds, without its empty paragraphs and list items. */
  value(): EditorialRichText {
    return cleanRichText(this.blocks);
  }

  // ---- The model ----

  private runAt([b, i, c]: Path): EditorialRun {
    const block = this.blocks[b];
    if (block.type === 'table') return block.rows[i!][c!];
    if ('items' in block) return block.items[i!];
    return 'spans' in block ? block.spans : [];
  }

  private setRun([b, i, c]: Path, run: EditorialRun): void {
    const block = this.blocks[b];
    if (block.type === 'table') block.rows[i!][c!] = run;
    else if ('items' in block) block.items[i!] = run;
    else if ('spans' in block) block.spans = run;
  }

  /** The position of a run among every run the editor holds, which redrawing and joining lists keep. */
  private ordinal(b: number, k = 0): number {
    let n = 0;
    for (let j = 0; j < b; j++) n += blockRuns(this.blocks[j]).length;
    return n + k;
  }

  private checkpoint(): void {
    this.past.push(JSON.stringify(this.blocks));
    if (this.past.length > HISTORY) this.past.shift();
    this.future = [];
    // Typing after a structural edit is a step of its own.
    this.typedAt = 0;
  }

  /** Undo or redo: the caret stays in the same run, at the same place where it can. */
  private restore(from: string[], to: string[]): void {
    const state = from.pop();
    if (!state) return;
    const runs = [...this.body.querySelectorAll<HTMLElement>('[data-path]')];
    const focus = this.active ? runs.indexOf(this.active) : -1;
    const at = (this.active && !(this.active instanceof HTMLTextAreaElement) && selectionIn(this.active)?.[0]) || 0;
    to.push(JSON.stringify(this.blocks));
    this.typedAt = 0;
    this.blocks = JSON.parse(state) as Block[];
    this.changed(focus < 0 ? null : focus, at);
  }

  /** After a structural change: tidy the model, redraw, and put the caret at run `focus`, offset `at`. */
  private changed(focus: number | null, at = 0): void {
    this.blocks = normalizeBlocks(this.blocks);
    if (!this.blocks.length) this.blocks = [{ type: 'p', spans: [] }];
    this.draw();
    if (focus !== null) {
      const runs = this.body.querySelectorAll<HTMLElement>('[data-path]');
      const el = runs[Math.min(focus, runs.length - 1)];
      if (el instanceof HTMLTextAreaElement) {
        el.focus();
        el.setSelectionRange(at, at);
      } else if (el) select(el, Math.min(at, el.textContent?.length ?? 0));
    }
    this.onChange();
  }

  // ---- Drawing ----

  private draw(): void {
    this.active = null;
    const numbers = listNumbers(this.blocks);
    this.body.replaceChildren(...this.blocks.map((block, b) => this.drawBlock(block, b, numbers.get(block))));
  }

  private editable(
    tag: 'p' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'li' | 'td' | 'th',
    path: Path,
    run: EditorialRun,
    label: string
  ): HTMLElement {
    const el = h(tag, {
      class: 'rt-text',
      contentEditable: 'true',
      role: 'textbox',
      'aria-label': label,
      'data-path': path.join('.'),
      'data-placeholder': path[0] === 0 && tag === 'p' && this.blocks.length === 1 ? 'Start writing…' : null
    });
    drawRun(el, run);
    el.toggleAttribute('data-empty', !run.length);
    return el;
  }

  private drawBlock(block: Block, b: number, number?: number): HTMLElement {
    switch (block.type) {
      case 'p':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'blockquote':
        return h('div', { class: `rt-block rt-${block.type}` }, this.editable(block.type, [b], block.spans, BLOCK_LABEL[block.type]));
      case 'pre': {
        const code = h('textarea', {
          class: 'rt-code',
          rows: Math.max(3, runText(block.spans).split('\n').length),
          spellcheck: false,
          'aria-label': 'Code',
          'data-path': String(b),
          value: runText(block.spans),
          on: {
            input: () => {
              this.typing();
              block.spans = plainRun(code.value);
              this.onChange();
            },
            focus: () => this.focused(code)
          }
        }) as HTMLTextAreaElement;
        const lang = h('input', {
          class: 'input compact',
          type: 'text',
          placeholder: 'Language',
          'aria-label': 'Code language',
          spellcheck: false,
          value: block.lang ?? '',
          on: {
            input: () => {
              const value = lang.value.trim();
              if (/^[\w+#.-]{1,40}$/.test(value)) block.lang = value;
              else delete block.lang;
              this.onChange();
            }
          }
        }) as HTMLInputElement;
        return h('div', { class: 'rt-block rt-pre' }, code, this.blockTools(b, lang));
      }
      case 'ul':
      case 'ol':
      case 'check': {
        const list = h(block.type === 'ol' ? 'ol' : 'ul', {
          class: `rt-list rt-${block.type}`,
          'data-depth': block.depth ?? 1,
          start: number
        });
        block.items.forEach((item, i) => list.append(this.editable('li', [b, i], item, `${BLOCK_LABEL[block.type]} item ${i + 1}`)));
        return h('div', { class: 'rt-block' }, list);
      }
      case 'table': {
        const table = h('table', { class: 'rt-table' });
        block.rows.forEach((row, r) =>
          table.append(
            h(
              'tr',
              {},
              ...row.map((cell, c) => this.editable(block.head && r === 0 ? 'th' : 'td', [b, r, c], cell, `Row ${r + 1}, column ${c + 1}`))
            )
          )
        );
        const width = block.rows[0].length;
        const edit = (change: () => void) => () => {
          this.checkpoint();
          change();
          this.changed(this.ordinal(b));
        };
        const head = h('input', {
          type: 'checkbox',
          checked: !!block.head,
          on: { change: edit(() => (block.head ? delete block.head : (block.head = true))) }
        });
        return h(
          'div',
          { class: 'rt-block rt-table-block' },
          h('div', { class: 'rt-table-scroll' }, table),
          this.blockTools(
            b,
            h('label', { class: 'check' }, head, 'Header row'),
            h(
              'button',
              {
                type: 'button',
                class: 'button small',
                on: { click: edit(() => block.rows.push(Array.from({ length: width }, () => []))) }
              },
              'Add row'
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'button small',
                disabled: width >= MAX_TABLE_COLUMNS,
                on: { click: edit(() => block.rows.forEach((row) => row.push([]))) }
              },
              'Add column'
            ),
            h(
              'button',
              { type: 'button', class: 'button small', disabled: block.rows.length < 2, on: { click: edit(() => block.rows.pop()) } },
              'Remove last row'
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'button small',
                disabled: width < 2,
                on: { click: edit(() => block.rows.forEach((row) => row.pop())) }
              },
              'Remove last column'
            )
          )
        );
      }
      case 'hr':
        return h('div', { class: 'rt-block rt-hr' }, h('hr'), this.blockTools(b));
      case 'image':
        return this.drawFigure(block, b);
    }
  }

  private drawFigure(block: Extract<Block, { type: 'image' }>, b: number): HTMLElement {
    const source = block.image.source;
    const url = source && 'attachmentId' in source ? this.host.url(source.attachmentId) : null;
    const name = source && 'attachmentId' in source ? this.host.name(source.attachmentId) : null;
    const altId = uid('alt');
    const alt = h('input', {
      id: altId,
      class: 'input',
      type: 'text',
      value: block.image.alt,
      disabled: !!block.image.decorative,
      placeholder: 'What the photo shows, for people who cannot see it',
      on: {
        input: () => {
          block.image.alt = alt.value;
          this.onChange();
        }
      }
    }) as HTMLInputElement;
    const decorative = h('input', {
      type: 'checkbox',
      checked: !!block.image.decorative,
      on: {
        change: () => {
          if (decorative.checked) {
            block.image.decorative = true;
            block.image.alt = '';
          } else delete block.image.decorative;
          alt.value = block.image.alt;
          alt.disabled = decorative.checked;
          this.onChange();
        }
      }
    }) as HTMLInputElement;
    const caption = h('input', {
      class: 'input',
      type: 'text',
      value: block.caption ?? '',
      placeholder: 'Caption (optional)',
      'aria-label': 'Caption',
      on: {
        input: () => {
          if (caption.value) block.caption = caption.value;
          else delete block.caption;
          this.onChange();
        }
      }
    }) as HTMLInputElement;
    const preview = url
      ? h('img', { src: url, alt: '', class: 'rt-figure-img' })
      : h(
          'div',
          { class: 'rt-figure-missing' },
          source && 'assetId' in source ? 'A picture from the site’s library' : 'This photo is no longer attached'
        );
    return h(
      'figure',
      { class: 'rt-block rt-figure' },
      preview,
      h(
        'figcaption',
        { class: 'rt-figure-fields' },
        name ? h('span', { class: 'muted' }, name) : null,
        h('label', { class: 'label', for: altId }, 'Description'),
        alt,
        h('label', { class: 'check' }, decorative, 'Decorative: it adds nothing to the words'),
        caption
      ),
      this.blockTools(b)
    );
  }

  /** The controls of a block that is not text: move it, remove it, and its own controls. */
  private blockTools(b: number, ...extra: Node[]): HTMLElement {
    const what =
      BLOCK_LABEL[this.blocks[b].type] ?? (this.blocks[b].type === 'hr' ? 'divider' : this.blocks[b].type === 'image' ? 'photo' : 'table');
    if (this.offers.keepStructure) return h('div', { class: 'rt-block-tools' }, ...extra);
    const move = (to: number) => () => {
      this.checkpoint();
      const [block] = this.blocks.splice(b, 1);
      this.blocks.splice(to, 0, block);
      this.changed(null);
      announce(`Moved the ${what.toLowerCase()}.`);
    };
    return h(
      'div',
      { class: 'rt-block-tools' },
      ...extra,
      h('span', { class: 'spacer' }),
      h(
        'button',
        {
          type: 'button',
          class: 'tool',
          title: 'Move up',
          'aria-label': `Move the ${what.toLowerCase()} up`,
          disabled: b === 0,
          on: { click: move(b - 1) }
        },
        icon(ICONS.up)
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'tool',
          title: 'Move down',
          'aria-label': `Move the ${what.toLowerCase()} down`,
          disabled: b === this.blocks.length - 1,
          on: { click: move(b + 1) }
        },
        icon(ICONS.down)
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'tool',
          title: 'Remove',
          'aria-label': `Remove the ${what.toLowerCase()}`,
          on: {
            click: () => {
              this.checkpoint();
              this.blocks.splice(b, 1);
              this.changed(null);
              announce(`Removed the ${what.toLowerCase()}.`);
            }
          }
        },
        icon(ICONS.remove)
      )
    );
  }

  // ---- Events ----

  private pathOf(el: Element | null): Path | null {
    const raw = el instanceof HTMLElement && !(el instanceof HTMLTextAreaElement) ? el.dataset.path : undefined;
    return raw ? (raw.split('.').map(Number) as Path) : null;
  }

  private focused(el: HTMLElement): void {
    this.active = el;
    const b = Number(el.dataset.path?.split('.')[0]);
    const type = this.blocks[b]?.type;
    if (type && type in BLOCK_LABEL) this.kind.value = type;
    // A block whose style the editor does not offer keeps it: neither it nor anything else can be chosen for it.
    this.kind.disabled = type === 'table' || !type || (type in BLOCK_LABEL && !this.offers.types.has(type));
  }

  private typing(): void {
    const now = Date.now();
    if (now - this.typedAt > 1000) this.checkpoint();
    this.typedAt = now;
  }

  private listen(): void {
    const body = this.body;
    body.addEventListener('focusin', (e) => {
      if (e.target instanceof HTMLElement && e.target.dataset.path) this.focused(e.target);
    });
    body.addEventListener('beforeinput', (e) => {
      const el = e.target as HTMLElement;
      const path = this.pathOf(el);
      // An input method composing text is left to it: what it commits is read back on input.
      if (!path || e.isComposing) return;
      const type = e.inputType;
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        e.preventDefault();
        this.enter(el, path);
      } else if (type === 'historyUndo' || type === 'historyRedo') {
        e.preventDefault();
        if (type === 'historyUndo') this.restore(this.past, this.future);
        else this.restore(this.future, this.past);
      } else if (type.startsWith('format') || type === 'insertFromDrop' || type === 'insertFromPaste' || type === 'insertLink') {
        // Formatting goes through the model, and a paste through `paste` below.
        e.preventDefault();
      } else if (type === 'deleteContentBackward') {
        const at = selectionIn(el);
        if (at && at[0] === 0 && at[1] === 0) {
          e.preventDefault();
          this.backspace(path);
        }
      }
    });
    body.addEventListener('input', (e) => {
      const el = e.target as HTMLElement;
      const path = this.pathOf(el);
      if (!path) return;
      this.typing();
      const run = readRun(el);
      this.setRun(path, run);
      // A line break or a line the browser made itself is drawn again as the one line the model holds, so the page
      // and the caret's offsets agree with it.
      if (el.querySelector('br:not(:last-child), div, p')) {
        const at = selectionIn(el);
        drawRun(el, run);
        if (at) select(el, Math.min(at[0], runText(run).length));
      }
      el.toggleAttribute('data-empty', !run.length);
      this.onChange();
    });
    body.addEventListener('paste', (e) => {
      const el = e.target instanceof HTMLElement ? (e.target.closest('[data-path]') as HTMLElement | null) : null;
      const path = this.pathOf(el);
      if (!el || !path) return;
      e.preventDefault();
      // Only text is taken: a clipboard with none (a picture alone) changes nothing.
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text) this.paste(el, path, text);
    });
    body.addEventListener('dragover', (e) => {
      if (this.pathOf(e.target as Element)) e.preventDefault();
    });
    body.addEventListener('drop', (e) => {
      if (this.pathOf((e.target as Element).closest?.('[data-path]') ?? null)) e.preventDefault();
    });
    body.addEventListener('keydown', (e) => {
      const el = e.target as HTMLElement;
      const path = this.pathOf(el);
      if (!path || e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (isMod(e) && !e.altKey && ['b', 'i', 'e', 'k', 'z', 'y'].includes(key)) {
        e.preventDefault();
        if (key === 'b') this.format('strong');
        else if (key === 'i') this.format('em');
        else if (key === 'e') {
          if (this.offers.code) this.format('code');
        } else if (key === 'k') {
          if (this.offers.links) void this.link();
        } else if ((key === 'z' && e.shiftKey) || key === 'y') this.restore(this.future, this.past);
        else this.restore(this.past, this.future);
      } else if (e.key === 'Tab' && this.offers.nesting && path.length === 2 && 'items' in this.blocks[path[0]]) {
        // Tab indents a list item, and once it can go no further moves on as everywhere else, so focus never sticks.
        const block = this.blocks[path[0]] as Extract<Block, { items: unknown }>;
        const depth = block.depth ?? 1;
        if (e.shiftKey ? depth <= 1 : depth >= MAX_LIST_DEPTH) return;
        e.preventDefault();
        this.indent(el, path, e.shiftKey ? -1 : 1);
      }
    });
  }

  // ---- Structural edits ----

  private enter(el: HTMLElement, path: Path): void {
    const [start, end] = selectionIn(el) ?? [0, 0];
    const [run] = insertText(readRun(el), start, end, '');
    const [head, tail] = splitRun(run, start);
    const b = path[0];
    const block = this.blocks[b];
    if (block.type === 'table') return;
    // A checklist keeps as many items as it has, and a heading or a quote stays whole: only at its very end does Enter
    // start a paragraph after it.
    const keep = this.offers.keepStructure && !PROSE.has(block.type);
    if (keep && ('items' in block || tail.length || start !== end)) return;
    this.checkpoint();
    if ('items' in block) {
      const i = path[1]!;
      if (!runText(run).trim() && !tail.length) {
        // Enter on an empty item ends the list there with a paragraph.
        const after = block.items.slice(i + 1);
        block.items = block.items.slice(0, i);
        const rest: Block[] = [{ type: 'p', spans: [] }, ...(after.length ? [itemsAfter(block, after)] : [])];
        this.blocks.splice(b + 1, 0, ...rest);
        const focus = this.ordinal(b) + block.items.length;
        if (!block.items.length) this.blocks.splice(b, 1);
        this.changed(focus);
        return;
      }
      block.items.splice(i, 1, head, tail);
      this.changed(this.ordinal(b, i + 1));
      return;
    }
    if ('spans' in block) {
      block.spans = head;
      // A quote goes on in another quote, unless the text keeps its structure: then a paragraph follows it.
      const next: TextType = block.type === 'blockquote' && !keep ? 'blockquote' : 'p';
      this.blocks.splice(b + 1, 0, { type: next, spans: tail });
      this.changed(this.ordinal(b + 1));
    }
  }

  private backspace(path: Path): void {
    const b = path[0];
    const block = this.blocks[b];
    if (block.type === 'table') return;
    const keep = this.offers.keepStructure;
    if ('items' in block) {
      if (keep && !PROSE.has(block.type)) return;
      const i = path[1]!;
      this.checkpoint();
      if (i > 0) {
        const at = runText(block.items[i - 1]).length;
        block.items[i - 1] = joinRuns(block.items[i - 1], block.items[i]);
        block.items.splice(i, 1);
        this.changed(this.ordinal(b, i - 1), at);
      } else {
        // At the first item: it leaves the list as a paragraph.
        const [first, ...rest] = block.items;
        this.blocks.splice(b, 1, { type: 'p', spans: first }, ...(rest.length ? [itemsAfter(block, rest)] : []));
        this.changed(this.ordinal(b));
      }
      return;
    }
    if (!('spans' in block) || block.type === 'pre') return;
    // A heading or a quote stays one, and a divider stays where it is.
    if (keep && (block.type !== 'p' || this.blocks[b - 1]?.type === 'hr')) return;
    this.checkpoint();
    if (block.type !== 'p') {
      this.blocks[b] = { type: 'p', spans: block.spans };
      this.changed(this.ordinal(b));
      return;
    }
    const prev = this.blocks[b - 1];
    if (!prev) return;
    if (keep && !PROSE.has(prev.type)) {
      // A paragraph never joins a heading, a quote or a checklist the text keeps as it is; an empty one just goes.
      if (runText(block.spans)) return;
      this.blocks.splice(b, 1);
      if ('spans' in prev) this.changed(this.ordinal(b - 1), runText(prev.spans).length);
      else if ('items' in prev) this.changed(this.ordinal(b - 1, prev.items.length - 1), runText(prev.items.at(-1)!).length);
      else this.changed(null);
      return;
    }
    if (prev.type === 'hr') {
      this.blocks.splice(b - 1, 1);
      this.changed(this.ordinal(b - 1));
    } else if ('spans' in prev && prev.type !== 'pre') {
      const at = runText(prev.spans).length;
      prev.spans = joinRuns(prev.spans, block.spans);
      this.blocks.splice(b, 1);
      this.changed(this.ordinal(b - 1), at);
    } else if ('items' in prev) {
      const last = prev.items.length - 1;
      const at = runText(prev.items[last]).length;
      prev.items[last] = joinRuns(prev.items[last], block.spans);
      this.blocks.splice(b, 1);
      this.changed(this.ordinal(b - 1, last), at);
    } else if (!runText(block.spans)) {
      this.blocks.splice(b, 1);
      this.changed(null);
    }
  }

  /** Move a list item one level in or out: the list splits around it, and joins any neighbour at its new depth. */
  private indent(el: HTMLElement, [b, i]: Path, by: 1 | -1): void {
    const block = this.blocks[b];
    if (!('items' in block)) return;
    const depth = Math.min(Math.max((block.depth ?? 1) + by, 1), MAX_LIST_DEPTH);
    if (depth === (block.depth ?? 1)) return;
    const at = selectionIn(el)?.[0] ?? 0;
    this.checkpoint();
    const before = block.items.slice(0, i!);
    const after = block.items.slice(i! + 1);
    const moved: Block = { type: block.type as ListType, items: [block.items[i!]], ...(depth > 1 ? { depth } : {}) };
    const parts: Block[] = [
      ...(before.length ? [{ ...block, items: before }] : []),
      moved,
      ...(after.length ? [before.length ? itemsAfter(block, after) : { ...block, items: after }] : [])
    ];
    const focus = this.ordinal(b, i!);
    this.blocks.splice(b, 1, ...parts);
    this.changed(focus, at);
  }

  private paste(el: HTMLElement, path: Path, text: string): void {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const [start, end] = selectionIn(el) ?? [0, 0];
    const run = readRun(el);
    this.checkpoint();
    const block = this.blocks[path[0]];
    if (lines.length === 1 || block.type === 'table' || (this.offers.keepStructure && !PROSE.has(block.type))) {
      const [next, at] = insertText(run, start, end, lines.join(' '));
      this.setRun(path, next);
      drawRun(el, next);
      select(el, at);
      el.toggleAttribute('data-empty', !next.length);
      this.onChange();
      return;
    }
    const [cleared] = insertText(run, start, end, '');
    const [head, tail] = splitRun(cleared, start);
    const runs = lines.map(plainRun);
    runs[0] = joinRuns(head, runs[0]);
    const last = runs.length - 1;
    const at = runText(runs[last]).length;
    runs[last] = joinRuns(runs[last], tail);
    const b = path[0];
    if ('items' in block) {
      block.items.splice(path[1]!, 1, ...runs);
      this.changed(this.ordinal(b, path[1]! + last), at);
    } else if ('spans' in block) {
      const type: TextType = isTextType(block.type) ? block.type : 'p';
      // A heading's first line is the heading still, with the ID links to it name.
      const id = 'id' in block ? block.id : undefined;
      this.blocks.splice(
        b,
        1,
        ...runs.map(
          (spans, k) => ({ type: k === 0 ? type : type.startsWith('h') ? 'p' : type, spans, ...(k === 0 && id ? { id } : {}) }) as Block
        )
      );
      this.changed(this.ordinal(b) + last, at);
    }
  }

  private activePath(): Path | null {
    return this.active && this.body.contains(this.active) ? (this.pathOf(this.active) ?? [Number(this.active.dataset.path)]) : null;
  }

  private setType(type: TextType | ListType | 'pre'): void {
    const path = this.activePath();
    if (!path || !this.offers.types.has(type)) return;
    const b = path[0];
    if (this.blocks[b].type === type || this.blocks[b].type === 'table') return;
    this.checkpoint();
    const focus = this.ordinal(b, path.length === 2 ? path[1] : 0);
    this.blocks.splice(b, 1, ...convertBlock(this.blocks[b], type));
    this.changed(type === 'pre' ? this.ordinal(b) : focus);
    announce(`${BLOCK_LABEL[type]}.`);
  }

  private format(mark: Mark): void {
    const el = this.active;
    const path = this.pathOf(el);
    const at = el && selectionIn(el);
    if (!el || !path || !at) return;
    if (at[0] === at[1]) {
      announce('Select some words first.');
      return;
    }
    this.checkpoint();
    const run = toggleMark(readRun(el), at[0], at[1], mark);
    this.setRun(path, run);
    drawRun(el, run);
    select(el, at[0], at[1]);
    this.onChange();
  }

  private async link(): Promise<void> {
    const el = this.active;
    const path = this.pathOf(el);
    let at = el && selectionIn(el);
    if (!el || !path || !at) return;
    const found = linkRange(readRun(el), at[0], at[1]);
    if (at[0] === at[1]) {
      if (!found) {
        announce('Select the words to link first.');
        return;
      }
      at = [found.start, found.end];
    }
    const answer = await linkDialog(found?.link ?? null);
    if (answer === null) {
      select(el, at[0], at[1]);
      return;
    }
    this.checkpoint();
    const next = setLink(readRun(el), at[0], at[1], answer === 'remove' ? null : answer);
    this.setRun(path, next);
    drawRun(el, next);
    select(el, at[1]);
    this.onChange();
  }

  private insert(block: Block): void {
    const path = this.activePath();
    const b = path ? path[0] + 1 : this.blocks.length;
    this.checkpoint();
    this.blocks.splice(b, 0, block);
    // Something to keep writing in after it.
    const after = this.blocks[b + 1];
    if (!after || !isTextType(after.type)) this.blocks.splice(b + 1, 0, { type: 'p', spans: [] });
    this.changed(block.type === 'table' ? this.ordinal(b) : this.ordinal(b + 1));
  }

  private async insertPhoto(): Promise<void> {
    const attachmentId = await this.host.pick?.();
    if (attachmentId) this.insert({ type: 'image', image: { source: { attachmentId }, alt: '' } });
  }
}
