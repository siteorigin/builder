import type { Brief } from '../../src/shared/editorial/briefs';
import { TEXT_MAX } from '../../src/shared/editorial/content';
import type { MailboxClient } from './api';
import { all, get, keepPhoto, saveDraft, type DraftAttachment, type DraftRecord, type GrantRecord, type WriterDraft } from './db';
import { confirmDialog, pictureDialog } from './dialogs';
import { announce, h, icon, ICONS, uid } from './dom';
import { historyList } from './history';
import { draftIssues, submissionBody, type DraftIssue } from './drafts';
import { sealDraft, send } from './outbox';
import { checkPhoto, MB } from './photos';
import type { PictureHost } from './richtext';
import { formatTime } from './status';

/**
 * What every assignment's writer shares, whatever it asks for (an entry, a prose page, a page's copy): the draft kept
 * in this browser as it is written, each save one revision more and never over another tab's newer one; the photos
 * attached to it, kept apart from the draft; the note to the reviewer; and sending, which seals the saved draft for the
 * owner and the assignment's reviewers and queues it in the site's mailbox, then shows what was sent and what the
 * reviewers said. The writer of each kind puts its own form in the middle and says how its draft reads.
 */

export interface WriterView {
  element: HTMLElement;
  /** Show what changed in the outbox since. */
  refresh(): Promise<void>;
  /** Save what is unsaved now, before the page goes away: whether everything on the form is saved. */
  flush(): Promise<boolean>;
  dispose(): void;
}

/** What a writer's own form gives its session. */
export interface SessionForm<D extends WriterDraft> {
  /** The assignment's own controls. */
  element: HTMLElement;
  /** The draft as the form holds it now. */
  collect(): D;
  /** Every photo the draft places, by attachment ID: one placed cannot be removed. */
  placed(draft: D): Set<string>;
  /**
   * Mark on the form's own fields what stops `draft` from being sent: the protocol's issues (`issues`) and the form's
   * own rules, clearing what it marked last time. What it could not mark on a field is listed above the send button;
   * `blocking` is whether the form found a problem of its own.
   */
  check(draft: D, issues: readonly DraftIssue[]): { blocking: boolean; general: string[] };
}

export interface Session<D extends WriterDraft> {
  /** The draft as this browser last saved it, or what the brief starts the writer with. */
  readonly start: D;
  /** The draft's photos, for the form's pictures. */
  readonly pictures: PictureHost;
  /** The photos the draft carries, with the button to attach more: for the form to place where they belong. */
  readonly photos: HTMLElement;
  /** Tell the session the form changed: it is saved shortly. */
  changed(): void;
  /** Put the form on the page, under `header`, with the note, the send bar and what was sent: the writer's view. */
  mount(header: HTMLElement, form: SessionForm<D>): Promise<WriterView>;
}

const SAVE_DELAY = 500;
const draftKey = (grant: GrantRecord, brief: Brief) => `${grant.key}/${brief.assignmentId}`;

/**
 * Open the session of one assignment: its draft as this browser holds it, or `initial` (the brief's starting content)
 * when nothing is saved yet. `noun` names what is written, in the writer's words ("entry", "page").
 */
export async function openSession<D extends WriterDraft>(
  client: MailboxClient,
  grant: GrantRecord,
  brief: Brief,
  initial: () => D,
  noun: string
): Promise<Session<D>> {
  const key = draftKey(grant, brief);
  let record = ((await get('drafts', key)) as DraftRecord<D> | undefined) ?? {
    key,
    grantKey: grant.key,
    assignmentId: brief.assignmentId,
    draft: initial(),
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

  let form: SessionForm<D> | null = null;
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
    if (conflict || disposed || !form) return;
    dirty = true;
    saveState.textContent = 'Saving…';
    saveState.dataset.state = 'saving';
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), SAVE_DELAY);
    updateSend();
  };

  // ---- Photos ----

  /** Whether the link takes attached photos (GrantScope.allowAttachments): without, nothing offers to attach one. */
  const photosAllowed = grant.invitation.grant.scope.allowAttachments;
  const pictures: PictureHost = {
    url: (id) => urls.get(id) ?? null,
    name: (id) => attachments.find((a) => a.attachmentId === id)?.name ?? null,
    pick: !photosAllowed
      ? null
      : () =>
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
  const photoCount = h('p', { class: 'muted small' });
  const photoInput = h('input', {
    type: 'file',
    multiple: true,
    accept: 'image/jpeg,image/png,image/webp',
    class: 'visually-hidden',
    'aria-label': 'Attach photos',
    on: {
      change: () =>
        void (async () => {
          const files = [...(photoInput.files ?? [])];
          photoInput.value = '';
          const problems: string[] = [];
          for (const file of files) {
            const added = await attach(file);
            if (typeof added === 'string') problems.push(added);
          }
          photoProblem.textContent = problems.join(' ');
          photoProblem.hidden = !problems.length;
        })()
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
    // The writer left the draft while the photo was read: nothing here is shown or saved any more.
    if (disposed) return 'The draft was closed before the photo was attached.';
    attachments.push(checked.attachment);
    urls.set(checked.attachment.attachmentId, URL.createObjectURL(checked.blob));
    // Only the list of photos: what is placed in the draft is untouched, and stays where the writer is working.
    drawPhotos();
    changed();
    announce(`Attached ${checked.attachment.name}.`);
    return checked.attachment;
  }

  async function detach(a: DraftAttachment): Promise<void> {
    if (form?.placed(form.collect()).has(a.attachmentId)) {
      photoProblem.textContent = `${a.name} is placed in the ${noun}. Remove it from there first.`;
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

  const photos = h(
    'section',
    { class: 'form-section', hidden: !photosAllowed },
    h('h2', { class: 'section-title' }, 'Photos'),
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
  );

  // ---- Saving ----

  const noteId = uid('note');
  const note = h('textarea', {
    id: noteId,
    class: 'input',
    rows: 3,
    maxLength: TEXT_MAX,
    value: record.note,
    on: { input: changed }
  }) as HTMLTextAreaElement;
  const conflictBanner = h(
    'div',
    { class: 'banner warning', role: 'alert', hidden: true },
    'This draft was changed in another tab. Reload the page to carry on with the latest version.'
  );
  const editing = h('div', { class: 'entry-form' });

  /**
   * Save the form now, if it changed: one revision more, unless another tab saved this draft since this one read it.
   * Whether everything on the form is saved now: not when the browser refused it, or another tab's draft is newer.
   */
  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    saving = saving.then(async () => {
      // Edits made while a save is under way are saved straight after it.
      while (dirty && !conflict && form) {
        dirty = false;
        const dropped = [...dropping];
        const next: DraftRecord<D> = {
          ...record,
          // A copy: the controls keep editing their own values, never the saved revision.
          draft: structuredClone(form.collect()),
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
          editing.inert = true;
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

  /** Show what stops the saved draft from going, or clear it: whether anything does. */
  function showIssues(draft: D, found: readonly DraftIssue[]): boolean {
    const marked = form!.check(draft, found);
    if (!found.length && !marked.blocking) {
      issues.hidden = true;
      return false;
    }
    issues.replaceChildren(
      h('p', {}, 'The draft cannot be sent yet. Check the fields marked below.'),
      marked.general.length ? h('ul', {}, ...marked.general.map((m) => h('li', {}, m))) : ''
    );
    issues.hidden = false;
    // The first control marked itself (a table's cell), else the first control of the first field marked.
    const control = 'input, textarea, select, button:not(.field-reset), [contenteditable]';
    const within = (scope: string) =>
      control
        .split(', ')
        .map((c) => `${scope} ${c}`)
        .join(', ');
    (
      editing.querySelector<HTMLElement>(within('.field.invalid .invalid')) ?? editing.querySelector<HTMLElement>(within('.field.invalid'))
    )?.focus();
    return true;
  }

  /** What the send bar says after sending, or null when the draft could not go (its problems are shown instead). */
  async function sealAndSend(): Promise<string | null> {
    // Only what is saved is sent, and only once all of it is: never an older revision under newer edits.
    if (!(await flush())) return conflict ? null : 'Not sent: the draft could not be saved in this browser first.';
    // The revision saved now, whatever the writer types while it is sealed and sent.
    const saved = record;
    if (showIssues(saved.draft, draftIssues(brief, submissionBody(brief, saved)))) return null;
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

  const flushOnHide = () => {
    if (document.visibilityState === 'hidden') void flush();
  };
  // The page going away is the last chance to save, hidden or not.
  const flushOnLeave = () => void flush();

  async function mount(header: HTMLElement, own: SessionForm<D>): Promise<WriterView> {
    form = own;
    editing.replaceChildren(
      own.element,
      h(
        'section',
        { class: 'form-section' },
        h('h2', { class: 'section-title' }, 'Note to the reviewer'),
        h(
          'div',
          { class: 'field' },
          h('label', { class: 'label', for: noteId }, 'Note'),
          h('p', { class: 'help' }, `Anything the site owner should know. It is sent with the ${noun} and never published.`),
          note
        )
      )
    );
    const element = h(
      'article',
      { class: 'writer' },
      header,
      conflictBanner,
      editing,
      h('div', { class: 'send-bar' }, saveState, h('span', { class: 'spacer' }), progress, sendButton),
      issues,
      history
    );
    drawPhotos();
    setSaved();
    await refresh();
    document.addEventListener('visibilitychange', flushOnHide);
    addEventListener('pagehide', flushOnLeave);
    return {
      element,
      refresh,
      flush,
      dispose() {
        if (disposed) return;
        void flush();
        disposed = true;
        document.removeEventListener('visibilitychange', flushOnHide);
        removeEventListener('pagehide', flushOnLeave);
        for (const url of urls.values()) URL.revokeObjectURL(url);
        urls.clear();
      }
    };
  }

  return { start: record.draft, pictures, photos, changed, mount };
}

/** A brief's header: what kind of assignment it is, what it asks for, when it is due and the owner's instructions. */
export function briefHeader(brief: Brief, eyebrow: string): HTMLElement {
  const instructions = brief.instructions.trim();
  return h(
    'header',
    { class: 'brief' },
    h('p', { class: 'eyebrow' }, eyebrow),
    h('h1', { class: 'brief-title' }, brief.title),
    brief.dueAt ? h('p', { class: 'muted' }, icon(ICONS.clock), ` Due ${formatTime(brief.dueAt)}`) : null,
    instructions ? h('p', { class: 'instructions' }, instructions) : null
  );
}

/** A labelled field around a control, which can show a problem under it. */
export function labelled(
  label: string,
  control: HTMLElement,
  help?: string
): { element: HTMLElement; setError(message: string | null): void } {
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

/** A titled section of a form. */
export const formSection = (titleText: string, ...children: (Node | null)[]): HTMLElement =>
  h('section', { class: 'form-section' }, h('h2', { class: 'section-title' }, titleText), ...children);
