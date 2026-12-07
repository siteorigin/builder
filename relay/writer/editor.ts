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
import { all, get, keepPhoto, saveDraft, type DraftAttachment, type DraftRecord, type GrantRecord } from './db';
import { confirmDialog, pictureDialog } from './dialogs';
import { announce, h, icon, ICONS, uid } from './dom';
import { fieldControl, imagePicker, type FieldControl } from './fields';
import { historyList } from './history';
import { draftIssues, sealDraft, send, submissionBody } from './outbox';
import { checkPhoto, MB } from './photos';
import { RichTextEditor, type PictureHost } from './richtext';
import { formatTime } from './status';

/**
 * The entry writer: one assignment's brief, a quiet form for the entry it asks for, the photos attached to it, and
 * what was sent. The draft is saved in this browser as it is written; sending seals the saved draft for the owner
 * and the assignment's reviewers and queues it in the site's mailbox.
 */

export interface WriterView {
  element: HTMLElement;
  /** Show what changed in the outbox since. */
  refresh(): Promise<void>;
  /** Save what is unsaved now, before the page goes away: whether everything on the form is saved. */
  flush(): Promise<boolean>;
  dispose(): void;
}

const SAVE_DELAY = 500;
const draftKey = (grant: GrantRecord, brief: EntryBrief) => `${grant.key}/${brief.assignmentId}`;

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

function labelled(label: string, control: HTMLElement, help?: string): { element: HTMLElement; setError(message: string | null): void } {
  const id = control.id || uid('input');
  control.id = id;
  const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const element = h(
    'div',
    { class: 'field' },
    h('label', { class: 'label', for: id }, label),
    help ? h('p', { class: 'help' }, help) : null,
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

export async function entryWriter(client: MailboxClient, grant: GrantRecord, brief: EntryBrief): Promise<WriterView> {
  const key = draftKey(grant, brief);
  let record: DraftRecord = (await get('drafts', key)) ?? {
    key,
    grantKey: grant.key,
    assignmentId: brief.assignmentId,
    draft: structuredClone(brief.snapshot),
    note: '',
    attachments: [],
    revision: 0,
    updatedAt: 0
  };
  let attachments: DraftAttachment[] = [...record.attachments];
  const urls = new Map<string, string>();
  for (const a of attachments) {
    const photo = await get('photos', a.attachmentId);
    if (photo) urls.set(a.attachmentId, URL.createObjectURL(photo.blob));
  }

  let disposed = false;
  let conflict = false;
  let dirty = false;
  /** Photos removed from the draft, deleted from the browser with the save that drops them. */
  const dropping = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> = Promise.resolve();
  const saveState = h('span', { class: 'save-state', role: 'status' });
  const setSaved = () => {
    saveState.textContent = record.updatedAt ? `Saved in this browser ${formatTime(record.updatedAt)}` : 'Nothing written yet';
    saveState.dataset.state = 'saved';
  };

  const changed = () => {
    if (conflict || disposed) return;
    dirty = true;
    saveState.textContent = 'Saving…';
    saveState.dataset.state = 'saving';
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), SAVE_DELAY);
    updateSend();
  };

  // ---- Photos ----

  const host: PictureHost = {
    url: (id) => urls.get(id) ?? null,
    name: (id) => attachments.find((a) => a.attachmentId === id)?.name ?? null,
    pick: () =>
      pictureDialog(
        attachments.map((a) => ({ attachmentId: a.attachmentId, name: a.name, url: urls.get(a.attachmentId) ?? null })),
        async (file) => {
          const added = await attach(file);
          return typeof added === 'string' ? { problem: added } : { attachmentId: added.attachmentId };
        }
      )
  };

  const photoProblem = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const photoList = h('ul', { class: 'photos' });
  const photoInput = h('input', {
    type: 'file',
    multiple: true,
    accept: 'image/jpeg,image/png,image/webp',
    class: 'visually-hidden',
    'aria-label': 'Attach photos',
    on: {
      change: async () => {
        const files = [...(photoInput.files ?? [])];
        photoInput.value = '';
        const problems: string[] = [];
        for (const file of files) {
          const added = await attach(file);
          if (typeof added === 'string') problems.push(added);
        }
        photoProblem.textContent = problems.join(' ');
        photoProblem.hidden = !problems.length;
      }
    }
  }) as HTMLInputElement;

  /**
   * Check and keep a photo the writer chose: its attachment, or why it cannot be attached. One at a time, so photos
   * chosen together are counted against the limits one after another.
   */
  let admitting: Promise<unknown> = Promise.resolve();
  function attach(file: File): Promise<DraftAttachment | string> {
    const next = admitting.then(() => admit(file));
    admitting = next.catch(() => {});
    return next;
  }
  async function admit(file: File): Promise<DraftAttachment | string> {
    const checked = await checkPhoto(file, attachments);
    if (!checked.ok) return checked.problem;
    try {
      if (!(await keepPhoto({ attachmentId: checked.attachment.attachmentId, grantKey: grant.key, blob: checked.blob })))
        return 'This link was removed from this browser.';
    } catch {
      return 'This browser has no room to keep the photo. Free some space, or remove other photos, and try again.';
    }
    attachments.push(checked.attachment);
    urls.set(checked.attachment.attachmentId, URL.createObjectURL(checked.blob));
    // Only the list of photos: what is placed in the entry is untouched, and stays where the writer is working.
    drawPhotos();
    changed();
    announce(`Attached ${checked.attachment.name}.`);
    return checked.attachment;
  }

  async function detach(a: DraftAttachment): Promise<void> {
    if (placed(brief, collect()).has(a.attachmentId)) {
      photoProblem.textContent = `${a.name} is placed in the entry. Remove it from there first.`;
      photoProblem.hidden = false;
      return;
    }
    if (!(await confirmDialog('Remove this photo?', `${a.name} is removed from the draft and from this browser.`, 'Remove photo', true)))
      return;
    attachments = attachments.filter((x) => x.attachmentId !== a.attachmentId);
    const url = urls.get(a.attachmentId);
    if (url) URL.revokeObjectURL(url);
    urls.delete(a.attachmentId);
    // Deleted from the browser with the save that drops it from the draft, and only if that save is not stale.
    dropping.add(a.attachmentId);
    changed();
    await flush();
    drawPhotos();
    announce(`Removed ${a.name}.`);
  }

  function drawPhotos(): void {
    photoList.replaceChildren(
      ...attachments.map((a) =>
        h(
          'li',
          { class: 'photo' },
          urls.get(a.attachmentId)
            ? h('img', { src: urls.get(a.attachmentId)!, alt: '' })
            : h('span', { class: 'picture-missing' }, 'No preview'),
          h('span', { class: 'photo-name' }, a.name),
          h('span', { class: 'muted small' }, `${a.width} × ${a.height}, ${(a.bytes / MB).toFixed(1)} MB`),
          h(
            'button',
            { type: 'button', class: 'tool', title: 'Remove', 'aria-label': `Remove ${a.name}`, on: { click: () => void detach(a) } },
            icon(ICONS.remove)
          )
        )
      )
    );
    const total = attachments.reduce((n, a) => n + a.bytes, 0);
    photoCount.textContent = `${attachments.length} of 8 photos, ${(total / MB).toFixed(1)} of 24 MB`;
  }
  const photoCount = h('p', { class: 'muted small' });

  // ---- The draft's controls ----

  const draft = record.draft;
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
  const body = new RichTextEditor(draft.body, host, changed, 'Body');
  const featured = imagePicker(draft.featuredImage, { pictures: host, onChange: changed }, changed);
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
      fieldControl(f, Object.hasOwn(draft.values, f.name) ? draft.values[f.name] : undefined, { pictures: host, onChange: changed })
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
  const note = h('textarea', {
    class: 'input',
    rows: 3,
    maxLength: TEXT_MAX,
    value: record.note,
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

  /**
   * Save the form now, if it changed: one revision more, unless another tab saved this draft since this one read it.
   * Whether everything on the form is saved now: not when the browser refused it, or another tab's draft is newer.
   */
  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    saving = saving.then(async () => {
      // Edits made while a save is under way are saved straight after it.
      while (dirty && !conflict) {
        dirty = false;
        const dropped = [...dropping];
        const next: DraftRecord = {
          ...record,
          // A copy: the controls keep editing their own values, never the saved revision.
          draft: structuredClone(collect()),
          note: note.value,
          attachments: [...attachments],
          revision: record.revision + 1,
          updatedAt: Date.now()
        };
        let outcome;
        try {
          outcome = await saveDraft(next, dropped);
        } catch {
          dirty = true;
          saveState.textContent = 'Not saved: this browser would not keep the draft';
          saveState.dataset.state = 'error';
          return;
        }
        if (outcome !== 'saved') {
          conflict = true;
          conflictBanner.hidden = false;
          form.inert = true;
          saveState.textContent =
            outcome === 'gone' ? 'Not saved: this link was removed from this browser' : 'Not saved: changed in another tab';
          saveState.dataset.state = 'error';
          updateSend();
          return;
        }
        record = next;
        for (const id of dropped) dropping.delete(id);
      }
      if (!conflict && !dirty) setSaved();
    });
    await saving;
    return !dirty && !conflict;
  }

  // ---- Sending ----

  const issues = h('div', { class: 'issues', role: 'alert', hidden: true });
  const sendButton = h(
    'button',
    { type: 'button', class: 'button primary', on: { click: () => void sendNow() } },
    icon(ICONS.send),
    'Send to the site owner'
  ) as HTMLButtonElement;
  const progress = h('span', { class: 'muted small', role: 'status' });
  let sentRevisions = new Set<number>();
  let sending = false;

  function updateSend(): void {
    const unchanged = !dirty && sentRevisions.has(record.revision);
    const ended = grant.claim.expiresAt <= Date.now();
    sendButton.disabled = unchanged || conflict || ended || sending;
    sendButton.title = ended
      ? 'This link has ended: nothing more can be sent with it.'
      : unchanged
        ? 'This version is already sent. Edit the draft to send a new one.'
        : '';
  }

  function showIssues(list: { path: readonly (string | number)[]; message: string }[]): void {
    titleField.setError(null);
    excerptField.setError(null);
    controls.forEach((c) => c.setError(null));
    const general: string[] = [];
    // Required fields first, in the writer's words.
    for (const f of brief.fields) {
      const value = controls.get(f.name)?.value();
      if (f.required && fieldEmpty(f, value)) controls.get(f.name)?.setError('Fill this in before sending.');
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
    issues.replaceChildren(
      h('p', {}, 'The draft cannot be sent yet. Check the fields marked below.'),
      general.length ? h('ul', {}, ...general.map((m) => h('li', {}, m))) : ''
    );
    issues.hidden = false;
    form.querySelector<HTMLElement>('.field.invalid input, .field.invalid textarea, .field.invalid select, .field.invalid button')?.focus();
  }

  async function sendNow(): Promise<void> {
    // One send at a time, and none once the link has ended (the button may not have caught up with the clock).
    if (sending || grant.claim.expiresAt <= Date.now()) {
      updateSend();
      return;
    }
    sending = true;
    updateSend();
    let outcome: string | null = null;
    try {
      outcome = await sealAndSend();
    } catch (error) {
      outcome = error instanceof Error ? error.message : 'The draft could not be sealed.';
    } finally {
      sending = false;
      updateSend();
    }
    await refresh().catch(() => {});
    // Until the next refresh, when the list of what was sent says where it is.
    if (outcome !== null) progress.textContent = outcome;
  }

  /** What the send bar says after sending, or null when the draft could not go (its problems are shown instead). */
  async function sealAndSend(): Promise<string | null> {
    // Only what is saved is sent, and only once all of it is: never an older revision under newer edits.
    if (!(await flush())) return conflict ? null : 'Not sent: the draft could not be saved in this browser first.';
    // The revision saved now, whatever the writer types while it is sealed and sent.
    const saved = record;
    issues.hidden = true;
    const found = draftIssues(brief, submissionBody(brief, saved));
    const missing = brief.fields.some((f) => f.required && fieldEmpty(f, saved.draft.values[f.name]));
    if (found.length || missing) {
      showIssues(found);
      return null;
    }
    showIssues([]);
    issues.hidden = true;
    progress.textContent = 'Sealing…';
    const sealed = await sealDraft(grant, brief, saved);
    sentRevisions.add(saved.revision);
    await refresh();
    progress.textContent = 'Sending…';
    const result = await send(client, grant, sealed, ({ sent, total }) => {
      progress.textContent = total ? `Sending photos: ${sent} of ${total} parts` : 'Sending…';
    });
    announce(result.receipt ? 'Sent. It is queued for the site owner.' : (result.problem ?? 'Not sent yet.'));
    return result.receipt ? 'Queued for the site owner.' : (result.problem ?? '');
  }

  // ---- The page ----

  const history = h('div', {});
  async function refresh(): Promise<void> {
    if (disposed) return;
    const sent = (await all('outbox', { name: 'grantKey', value: grant.key })).filter((s) => s.assignmentId === brief.assignmentId);
    sentRevisions = new Set(sent.map((s) => s.revision));
    if (!sending) progress.textContent = '';
    updateSend();
    history.replaceChildren((await historyList(client, grant, brief.assignmentId, () => void refresh())) ?? '');
  }

  const conflictBanner = h(
    'div',
    { class: 'banner warning', role: 'alert', hidden: true },
    'This draft was changed in another tab. Reload the page to carry on with the latest version.'
  );
  const section = (titleText: string, ...children: (Node | null)[]) =>
    h('section', { class: 'form-section' }, h('h2', { class: 'section-title' }, titleText), ...children);
  const form = h(
    'div',
    { class: 'entry-form' },
    titleField.element,
    excerptField.element,
    h('div', { class: 'field' }, h('span', { class: 'label', id: 'body-label' }, 'Body'), body.element),
    section(
      'Photos',
      h(
        'p',
        { class: 'help' },
        'Up to 8 JPEG, PNG or WebP photos, 8 MB each and 24 MB together. They are encrypted before they leave this browser.'
      ),
      photoList,
      photoCount,
      photoProblem,
      h('button', { type: 'button', class: 'button', on: { click: () => photoInput.click() } }, icon(ICONS.plus), 'Attach photos'),
      photoInput
    ),
    section('Featured image', featured.element),
    brief.credits.length
      ? section('Byline', h('p', { class: 'help' }, 'Who the entry is credited to, in order.'), creditList, creditAdd)
      : null,
    taxonomyFields.length ? section('Filed under', ...taxonomyFields) : null,
    controls.size ? section(`${brief.collection.name} details`, ...[...controls.values()].map((c) => c.element)) : null,
    h(
      'details',
      { class: 'form-section' },
      h('summary', { class: 'section-title' }, 'Search engines'),
      labelled('Search title', seoTitle).element,
      labelled('Search description', seoDescription).element
    ),
    section(
      'Note to the reviewer',
      labelled('Note', note, 'Anything the site owner should know. It is sent with the entry and never published.').element
    )
  );

  const instructions = brief.instructions.trim();
  const element = h(
    'article',
    { class: 'writer' },
    h(
      'header',
      { class: 'brief' },
      h(
        'p',
        { class: 'eyebrow' },
        brief.mode === 'create' ? `New entry in ${brief.collection.name}` : `Revising an entry in ${brief.collection.name}`
      ),
      h('h1', { class: 'brief-title' }, brief.title),
      brief.dueAt ? h('p', { class: 'muted' }, icon(ICONS.clock), ` Due ${formatTime(brief.dueAt)}`) : null,
      instructions ? h('p', { class: 'instructions' }, instructions) : null
    ),
    conflictBanner,
    form,
    h('div', { class: 'send-bar' }, saveState, h('span', { class: 'spacer' }), progress, sendButton),
    issues,
    history
  );

  drawCredits();
  drawPhotos();
  setSaved();
  await refresh();

  const onHide = () => {
    if (document.visibilityState === 'hidden') void flush();
  };
  document.addEventListener('visibilitychange', onHide);
  addEventListener('pagehide', onHide);

  return {
    element,
    refresh,
    flush,
    dispose() {
      disposed = true;
      void flush();
      document.removeEventListener('visibilitychange', onHide);
      removeEventListener('pagehide', onHide);
      for (const url of urls.values()) URL.revokeObjectURL(url);
    }
  };
}
