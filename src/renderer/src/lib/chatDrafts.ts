import { MAX_CHAT_SCREENSHOTS, readScreenshots, type ChatScreenshot } from '@shared/chat-screenshots';
import type { ChatDraftTarget, ChatImageRef, ChatTextFile, LocalWorkspaceState } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { documentFormat, documentTypeLabel } from '@shared/document-files';
import { filesBytes, MAX_TEXT_FILES, readTextFile, textFileName, textFileRoom, textFileRoomNote } from '@shared/chat-text-files';
import { MAX_CHAT_IMAGES } from '@shared/page-folder';
import { newId } from '@shared/ids';
import { plural } from './storage';
import { readPageRef } from './page-place';

/**
 * A library record as a message attaches it (#1924): an image, a downloadable document with what it is ("PDF"), or a
 * font file with the family it belongs to (#2021), by name and asset ID. Null for anything that is not a library
 * record (a hand-edited library's odd entry).
 */
export function attachableRef(a: AssetRecord | null | undefined): ChatImageRef | null {
  if (!a || typeof a.id !== 'string' || (a.kind !== 'image' && a.kind !== 'document' && a.kind !== 'font')) return null;
  const name = typeof a.name === 'string' ? a.name.trim() : '';
  if (a.kind === 'image') return { assetId: a.id, name: name || 'Untitled image' };
  if (a.kind === 'font')
    return {
      assetId: a.id,
      name: name || 'Untitled font',
      kind: 'font',
      format: typeof a.font?.family === 'string' ? a.font.family : undefined
    };
  return {
    assetId: a.id,
    name: name || 'Untitled document',
    kind: 'document',
    format: documentTypeLabel(a.mime, typeof a.originalName === 'string' ? a.originalName : a.file)
  };
}

/** Text files are documents in Assets, but a dropped one is never imported as one: it could be anything. */
const TEXT_DOCUMENTS = new Set(['txt', 'csv']);

/** Whether a dropped file is a web font the composer imports as one (#2021): .woff2, .woff, .ttf or .otf. */
export const isDroppedFont = (path: string): boolean => /\.(woff2?|ttf|otf)$/i.test(path);

/** Whether a dropped file is a downloadable document the composer imports as one (#1924): a PDF, an Office file, a ZIP. */
export const isDroppedDocument = (path: string): boolean => {
  const f = documentFormat(path.split(/[\\/]/).pop() ?? '');
  return !!f && !TEXT_DOCUMENTS.has(f.ext);
};

/**
 * Unsent AI messages, one per conversation, so each thread keeps its own composer text. They are saved in the
 * project's workspace state, which belongs to that project alone.
 */
export type ChatDrafts = Record<string, string>;

export type ChatDraftSettings = NonNullable<LocalWorkspaceState['chatDraftSettings']>;

function savedTarget(raw: unknown): ChatDraftTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const { key, label, designId, pageId, selection } = raw as Record<string, unknown>;
  if (typeof key !== 'string' || !key || typeof label !== 'string' || !label) return null;
  const base = { key, label, ...(typeof designId === 'string' && /^c_[a-z0-9]+$/.test(designId) ? { designId } : {}) };
  if (typeof pageId !== 'string' || !pageId) return base;
  if (selection === undefined) return { ...base, pageId };
  // A broken reference can still explain the change, but must never turn into a return to the whole page.
  const ref = readPageRef(selection);
  return ref ? { ...base, pageId, selection: ref } : base;
}

/** A stored draft may narrow the next message, never grant access to the whole site. */
export function cleanDraftSettings(raw: unknown): ChatDraftSettings {
  const out: ChatDraftSettings = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    if (!/^c_[a-z0-9]+$/.test(id) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const { mode, pageOnly, target } = value as Record<string, unknown>;
    const kept = mode === 'edit' && savedTarget(target);
    if (mode === 'ask' || mode === 'edit')
      out[id] = { mode, ...(pageOnly === true ? { pageOnly: true } : {}), ...(kept ? { target: kept } : {}) };
  }
  return out;
}

/** Keep the draft's settings with its text and attachments and forget them when the last of them goes. */
export function withDraftSettings(preferences: ChatDraftSettings, id: string, next?: ChatDraftSettings[string]): ChatDraftSettings {
  const prev = preferences[id];
  if (next?.mode === 'edit' && !next.target && prev?.target) next = { ...next, target: prev.target };
  if (prev?.mode === next?.mode && prev?.pageOnly === next?.pageOnly && prev?.target === next?.target) return preferences;
  if (next) return { ...preferences, [id]: next };
  const { [id]: _drop, ...rest } = preferences;
  return rest;
}

export function moveDraftSettings(preferences: ChatDraftSettings, from: string, to: string): ChatDraftSettings {
  return from === to || !preferences[from] ? preferences : withDraftSettings(withDraftSettings(preferences, from), to, preferences[from]);
}

/** The unsent message for a conversation: '' when it has none, or before any conversation is shown. */
export function draftFor(drafts: ChatDrafts, conversationId: string | null | undefined): string {
  return (conversationId && Object.hasOwn(drafts, conversationId) && drafts[conversationId]) || '';
}

/** The drafts with one conversation's text replaced. Empty text removes its entry; no change returns the same object. */
export function withDraft(drafts: ChatDrafts, conversationId: string, text: string): ChatDrafts {
  if (draftFor(drafts, conversationId) === text) return drafts;
  const next = { ...drafts };
  if (text) next[conversationId] = text;
  else delete next[conversationId];
  return next;
}

/**
 * An answer typed to a waiting question and left unsent, kept as the conversation's unsent message when the project is
 * left (the request stops, and the question comes back as not answered): after any message already being written, so
 * neither is lost.
 */
export function keepAnswer(drafts: ChatDrafts, conversationId: string, answer: string): ChatDrafts {
  if (!answer.trim()) return drafts;
  const draft = draftFor(drafts, conversationId);
  return withDraft(drafts, conversationId, draft.trim() ? `${draft.replace(/\s+$/, '')}\n\n${answer}` : answer);
}

/** Clear a sent message from its conversation, unless the draft has changed since it was sent. */
export function afterSend(drafts: ChatDrafts, conversationId: string, sent: string): ChatDrafts {
  return draftFor(drafts, conversationId) === sent ? withDraft(drafts, conversationId, '') : drafts;
}

/** The drafts with one conversation's draft moved to another (a new conversation standing in for an unsaved one). */
export function moveDraft(drafts: ChatDrafts, from: string, to: string): ChatDrafts {
  if (from === to || !draftFor(drafts, from)) return drafts;
  return withDraft(withDraft(drafts, to, draftFor(drafts, from)), from, '');
}

interface DraftState {
  chatDrafts: ChatDrafts;
  chatImages: ChatImages;
  chatTextFiles: ChatTextFiles;
  chatCopiedComponent: Record<string, unknown>;
  chatScreenshots: ChatScreenshots;
}

function attachmentCount(s: DraftState, id: string): number {
  return (
    imagesFor(s.chatImages, id).length +
    textFilesFor(s.chatTextFiles, id).length +
    screenshotsFor(s.chatScreenshots, id).length +
    (Object.hasOwn(s.chatCopiedComponent, id) ? 1 : 0)
  );
}

/** A draft can be just an attachment. Use the same test for starting a chat, listing drafts and warning on deletion. */
export function hasChatDraft(s: DraftState, id: string): boolean {
  return !!(draftFor(s.chatDrafts, id).trim() || attachmentCount(s, id));
}

/**
 * Drafts written in an unnamed new conversation that was left before anything was sent. Such a conversation is never saved,
 * so these are listed with the earlier conversations, where the draft can be picked up again.
 */
export function unsentDrafts(
  drafts: ChatDrafts,
  savedIds: string[],
  openId: string | null | undefined,
  images: ChatImages = {},
  files: ChatTextFiles = {},
  copies: Record<string, unknown> = {},
  shots: ChatScreenshots = {}
): Array<{ id: string; text: string; images?: number }> {
  const saved = new Set(savedIds);
  // A message with only images, text files, a copied component (#3476) or canvas screenshots (#4538) attached so far is
  // a draft too; `images` counts every attachment.
  const ids = [
    ...new Set([...Object.keys(drafts), ...Object.keys(images), ...Object.keys(files), ...Object.keys(copies), ...Object.keys(shots)])
  ];
  const state = { chatDrafts: drafts, chatImages: images, chatTextFiles: files, chatCopiedComponent: copies, chatScreenshots: shots };
  return ids.flatMap((id) => {
    if (id === openId || saved.has(id)) return [];
    const text = draftFor(drafts, id);
    const count = attachmentCount(state, id);
    return text.trim() || count ? [{ id, text, ...(count ? { images: count } : {}) }] : [];
  });
}

/** Drafts read from a workspace file: only non-empty text keyed by a conversation ID survives. */
export function cleanDrafts(raw: unknown): ChatDrafts {
  const out: ChatDrafts = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, text] of Object.entries(raw)) if (/^c_[a-z0-9]+$/.test(id) && typeof text === 'string' && text) out[id] = text;
  return out;
}

/**
 * The conversations a project's last opening allowed to change the whole site (#1412), as its workspace state kept
 * them: anything else in the file is left out.
 */
export function cleanGrants(raw: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, on] of Object.entries(raw)) if (/^c_[a-z0-9]+$/.test(id) && on === true) out[id] = true;
  return out;
}

/**
 * Which conversation to show when a project opens: the one that was open when it was last used, so its draft comes
 * back with it. A conversation that was never sent to is not saved, so one holding a draft comes back as a new
 * conversation carrying that draft ('fresh'): both are empty, so no other thread's context is involved.
 */
export type RestorePlan = { kind: 'active' } | { kind: 'open'; id: string } | { kind: 'fresh'; from: string };

export function restorePlan(
  remembered: string | undefined,
  activeId: string,
  savedIds: string[],
  drafts: ChatDrafts,
  images: ChatImages = {},
  files: ChatTextFiles = {},
  shots: ChatScreenshots = {}
): RestorePlan {
  if (!remembered || remembered === activeId) return { kind: 'active' };
  if (savedIds.includes(remembered)) return { kind: 'open', id: remembered };
  if (
    draftFor(drafts, remembered) ||
    imagesFor(images, remembered).length ||
    textFilesFor(files, remembered).length ||
    screenshotsFor(shots, remembered).length
  )
    return { kind: 'fresh', from: remembered };
  return { kind: 'active' };
}

export interface ChatPersistState {
  /** The opening of the project (its snapshot's workspaceKey), or null when none is open. */
  key: string | null;
  drafts: ChatDrafts;
  preferences?: ChatDraftSettings;
  /** The images attached to those drafts. */
  images?: ChatImages;
  /** The text files attached to those drafts (#1925). */
  files?: ChatTextFiles;
  /** The canvas screenshots attached to those drafts (#4538). */
  shots?: ChatScreenshots;
  conversationId: string | null;
  /** The conversations allowed to change the whole site (#1412). */
  grants?: Record<string, true>;
}

/**
 * What to save after the composer state changed, and for which opening of a project: edits and conversation
 * switches are saved to the project they happened in. Loading a project's own state, or leaving it, saves nothing.
 */
export function chatStatePatch(prev: ChatPersistState, next: ChatPersistState): { key: string; patch: LocalWorkspaceState } | null {
  if (!next.key || next.key !== prev.key) return null;
  const patch: LocalWorkspaceState = {};
  if (next.drafts !== prev.drafts) patch.chatDrafts = next.drafts;
  if (next.preferences && next.preferences !== prev.preferences) patch.chatDraftSettings = next.preferences;
  if (next.images && next.images !== prev.images) patch.chatImages = next.images;
  if (next.files && next.files !== prev.files) patch.chatTextFiles = next.files;
  if (next.shots && next.shots !== prev.shots) patch.chatScreenshots = next.shots;
  if (next.conversationId && next.conversationId !== prev.conversationId) patch.chatConversation = next.conversationId;
  if (next.grants && next.grants !== prev.grants) patch.chatSiteGrants = next.grants;
  return Object.keys(patch).length ? { key: next.key, patch } : null;
}

/**
 * Library images attached to unsent messages, by asset ID in the order attached, one list per conversation like the
 * drafts they go with. Only the IDs are kept: the pictures stay in the project.
 */
export type ChatImages = Record<string, string[]>;

/** The most images one message can carry (the app checks it again when the message is sent). */
export { MAX_CHAT_IMAGES };

/** One empty list, so a store selector reading a message without images returns the same value each time. */
const NO_IMAGES: string[] = Object.freeze([]) as unknown as string[];

/** The images attached to a conversation's unsent message: none when it has none. */
export function imagesFor(images: ChatImages, conversationId: string | null | undefined): string[] {
  return (conversationId && Object.hasOwn(images, conversationId) && images[conversationId]) || NO_IMAGES;
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** The images with one conversation's list replaced. An empty list removes its entry; no change returns the same object. */
export function withImages(images: ChatImages, conversationId: string, ids: string[]): ChatImages {
  if (sameIds(imagesFor(images, conversationId), ids)) return images;
  const next = { ...images };
  if (ids.length) next[conversationId] = [...ids];
  else delete next[conversationId];
  return next;
}

/** Attach an image to a conversation's unsent message: once, and only while there is room. */
export function attachImage(
  images: ChatImages,
  conversationId: string,
  assetId: string
): { images: ChatImages; outcome: 'added' | 'already' | 'full' } {
  const ids = imagesFor(images, conversationId);
  if (ids.includes(assetId)) return { images, outcome: 'already' };
  if (ids.length >= MAX_CHAT_IMAGES) return { images, outcome: 'full' };
  return { images: withImages(images, conversationId, [...ids, assetId]), outcome: 'added' };
}

/**
 * Attach several images at once (files dropped on the composer, once imported), in the order given: each once, while
 * there is room. Says how many were added, were already attached, and did not fit.
 */
export function attachImages(
  images: ChatImages,
  conversationId: string,
  assetIds: string[]
): { images: ChatImages; added: string[]; already: number; full: number } {
  let next = images;
  const added: string[] = [];
  let already = 0;
  let full = 0;
  for (const id of new Set(assetIds)) {
    const r = attachImage(next, conversationId, id);
    next = r.images;
    if (r.outcome === 'added') added.push(id);
    else if (r.outcome === 'already') already++;
    else full++;
  }
  return { images: next, added, already, full };
}

/**
 * What ArrowUp in an empty composer brings back (#1410): the text of the last message the author sent in this
 * conversation, to edit and send again. A live-session guest's request is theirs, never brought back as the author's.
 * Null when nothing has been sent in it yet.
 */
export function lastSentText(messages: readonly { role: string; text: string; guest?: unknown }[] | undefined): string | null {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages![i];
    if (m.role === 'user' && !m.guest && typeof m.text === 'string' && m.text.trim()) return m.text;
  }
  return null;
}

/** Whether a drag carries files from the desktop (not text, or an image dragged out of Assets). */
export const isFileDrag = (types: readonly string[]): boolean => types.includes('Files');

/**
 * The pictures a paste into the composer carries (#1410): a screenshot or a copied image. A paste with text keeps to
 * its text, so words copied from a document that also puts a picture of them on the clipboard paste as words.
 */
export function pastedImageFiles<F extends { type: string }>(data: PastedData<F> | null): F[] {
  if (!data || data.getData('text/plain')) return [];
  const files = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
  if (files.length) return files;
  // Some pictures come only as clipboard items, never in the file list.
  return Array.from(data.items).flatMap((i) => {
    const f = i.kind === 'file' && i.type.startsWith('image/') ? i.getAsFile() : null;
    return f ? [f] : [];
  });
}

/** As much of a paste's clipboard data (a DataTransfer) as pastedImageFiles reads. */
export interface PastedData<F> {
  files: ArrayLike<F>;
  items: ArrayLike<{ kind: string; type: string; getAsFile(): F | null }>;
  getData(format: string): string;
}

/**
 * What to say once the dropped images (or, with documents among them, files) are in Assets: how many were attached,
 * and why any were not.
 */
export function droppedImagesNote(r: { added: number; already: number; full: number }, noun: 'image' | 'file' | 'font' = 'image'): string {
  const parts = [
    r.added ? `Attached ${plural(r.added, noun, `${noun}s`)} to your message. ${r.added === 1 ? 'It is' : 'They are'} in Assets too.` : '',
    r.already ? `${plural(r.already, `${noun} is`, `${noun}s are`)} already in your message.` : '',
    r.full
      ? `${plural(r.full, `${noun} is`, `${noun}s are`)} in Assets but not in your message: a message carries at most ${MAX_CHAT_IMAGES} ${noun === 'image' ? 'images' : 'images, documents and fonts'}.`
      : ''
  ];
  return parts.filter(Boolean).join(' ');
}

/** Clear a sent message's images, unless they have changed since it was sent. */
export function afterSendImages(images: ChatImages, conversationId: string, sent: string[]): ChatImages {
  return sameIds(imagesFor(images, conversationId), sent) ? withImages(images, conversationId, []) : images;
}

/** The images with one conversation's list moved to another, as its draft moves (see moveDraft). */
export function moveImages(images: ChatImages, from: string, to: string): ChatImages {
  if (from === to || !imagesFor(images, from).length) return images;
  return withImages(withImages(images, to, imagesFor(images, from)), from, []);
}

/** Images read from a workspace file: distinct asset IDs, at most a message's worth, keyed by a conversation ID. */
export function cleanImages(raw: unknown): ChatImages {
  const out: ChatImages = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, ids] of Object.entries(raw)) {
    if (!/^c_[a-z0-9]+$/.test(id) || !Array.isArray(ids)) continue;
    const clean = [...new Set(ids.filter((x): x is string => typeof x === 'string' && !!x))].slice(0, MAX_CHAT_IMAGES);
    if (clean.length) out[id] = clean;
  }
  return out;
}

/**
 * Clear a sent message from its conversation: the images it carried are taken out (they went with it), and its text
 * is cleared unless it has changed since. Text typed, or images attached, while the request was starting stay for the
 * next message, without the ones already sent.
 */
export function afterSendMessage(
  drafts: ChatDrafts,
  images: ChatImages,
  conversationId: string,
  text: string,
  ids: string[]
): { drafts: ChatDrafts; images: ChatImages } {
  const sent = new Set(ids);
  return {
    drafts: afterSend(drafts, conversationId, text),
    images: withImages(
      images,
      conversationId,
      imagesFor(images, conversationId).filter((id) => !sent.has(id))
    )
  };
}

/**
 * Text files attached to unsent messages as source copy (#1925), one list per conversation like the drafts they go
 * with, each kept whole (its name and text), in the order attached: nothing else holds them.
 */
export type ChatTextFiles = Record<string, ChatTextFile[]>;

const NO_FILES: ChatTextFile[] = Object.freeze([]) as unknown as ChatTextFile[];

/** The text files attached to a conversation's unsent message: none when it has none. */
export function textFilesFor(files: ChatTextFiles | undefined, conversationId: string | null | undefined): ChatTextFile[] {
  return (files && conversationId && Object.hasOwn(files, conversationId) && files[conversationId]) || NO_FILES;
}

const sameFiles = (a: readonly ChatTextFile[], b: readonly ChatTextFile[]) => a.length === b.length && a.every((f, i) => f.id === b[i].id);

/** The text files with one conversation's list replaced. An empty list removes its entry; no change returns the same object. */
export function withTextFiles(files: ChatTextFiles, conversationId: string, list: readonly ChatTextFile[]): ChatTextFiles {
  if (sameFiles(textFilesFor(files, conversationId), list)) return files;
  const next = { ...files };
  if (list.length) next[conversationId] = [...list];
  else delete next[conversationId];
  return next;
}

/** How much text every unsent message holds in its files, in bytes. */
export const draftTextBytes = (files: ChatTextFiles): number => Object.values(files).reduce((n, list) => n + filesBytes(list), 0);

/**
 * Attach text files, as read, to a conversation's unsent message, in the order given: each once, while the message
 * and the project's unsent messages have room. Says which were added, and why each other one was not.
 */
export function attachTextFiles(
  files: ChatTextFiles,
  conversationId: string,
  read: ReadonlyArray<{ name: string; text: string }>
): { files: ChatTextFiles; added: ChatTextFile[]; notes: string[] } {
  const held = [...textFilesFor(files, conversationId)];
  const elsewhere = draftTextBytes(files) - filesBytes(held);
  const added: ChatTextFile[] = [];
  const notes: string[] = [];
  for (const r of read) {
    const f = { name: textFileName(r.name), text: r.text };
    const why = textFileRoom(held, f, elsewhere + filesBytes(held));
    if (why) {
      notes.push(textFileRoomNote(f.name, why));
      continue;
    }
    const file = { id: newId('tf'), name: f.name, text: f.text };
    held.push(file);
    added.push(file);
  }
  return { files: added.length ? withTextFiles(files, conversationId, held) : files, added, notes };
}

/** The text files with one conversation's list moved to another, as its draft moves (see moveDraft). */
export function moveTextFiles(files: ChatTextFiles, from: string, to: string): ChatTextFiles {
  if (from === to || !textFilesFor(files, from).length) return files;
  return withTextFiles(withTextFiles(files, to, textFilesFor(files, from)), from, []);
}

/** Clear a sent message's text files from its conversation: those it carried went with it; any attached since stay. */
export function afterSendTextFiles(files: ChatTextFiles, conversationId: string, sentIds: readonly string[]): ChatTextFiles {
  const sent = new Set(sentIds);
  return withTextFiles(
    files,
    conversationId,
    textFilesFor(files, conversationId).filter((f) => !sent.has(f.id))
  );
}

/** Text files read from a workspace file: whole, readable ones with distinct IDs, at most a message's worth, keyed by a conversation ID. */
export function cleanTextFiles(raw: unknown): ChatTextFiles {
  const out: ChatTextFiles = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, list] of Object.entries(raw)) {
    if (!/^c_[a-z0-9]+$/.test(id) || !Array.isArray(list)) continue;
    const clean: ChatTextFile[] = [];
    for (const f of list.map(readTextFile)) if (f && !clean.some((x) => x.id === f.id) && clean.length < MAX_TEXT_FILES) clean.push(f);
    if (clean.length) out[id] = clean;
  }
  return out;
}

/**
 * Canvas screenshots attached to unsent messages (#4538), one list per conversation like the drafts they go with, in
 * the order attached. Only what each shows is kept here: its picture is in the project's private chat folder.
 */
export type ChatScreenshots = Record<string, ChatScreenshot[]>;

const NO_SHOTS: ChatScreenshot[] = Object.freeze([]) as unknown as ChatScreenshot[];

/** The screenshots attached to a conversation's unsent message: none when it has none. */
export function screenshotsFor(shots: ChatScreenshots | undefined, conversationId: string | null | undefined): ChatScreenshot[] {
  return (shots && conversationId && Object.hasOwn(shots, conversationId) && shots[conversationId]) || NO_SHOTS;
}

const sameShots = (a: readonly ChatScreenshot[], b: readonly ChatScreenshot[]) =>
  a.length === b.length && a.every((s, i) => s.id === b[i].id);

/** The screenshots with one conversation's list replaced. An empty list removes its entry; no change returns the same object. */
export function withScreenshots(shots: ChatScreenshots, conversationId: string, list: readonly ChatScreenshot[]): ChatScreenshots {
  if (sameShots(screenshotsFor(shots, conversationId), list)) return shots;
  const next = { ...shots };
  if (list.length) next[conversationId] = [...list];
  else delete next[conversationId];
  return next;
}

/** A screenshot attached to a conversation's unsent message, after the others; `full` when it already carries a message's worth. */
export function attachScreenshot(
  shots: ChatScreenshots,
  conversationId: string,
  shot: ChatScreenshot
): { shots: ChatScreenshots; outcome: 'added' | 'full' } {
  const held = screenshotsFor(shots, conversationId);
  if (held.some((s) => s.id === shot.id)) return { shots, outcome: 'added' };
  if (held.length >= MAX_CHAT_SCREENSHOTS) return { shots, outcome: 'full' };
  return { shots: withScreenshots(shots, conversationId, [...held, shot]), outcome: 'added' };
}

/** The screenshots with one conversation's list moved to another, as its draft moves (see moveDraft). */
export function moveScreenshots(shots: ChatScreenshots, from: string, to: string): ChatScreenshots {
  if (from === to || !screenshotsFor(shots, from).length) return shots;
  return withScreenshots(withScreenshots(shots, to, screenshotsFor(shots, from)), from, []);
}

/** Clear a sent message's screenshots from its conversation: those it carried went with it; any captured since stay. */
export function afterSendScreenshots(shots: ChatScreenshots, conversationId: string, sentIds: readonly string[]): ChatScreenshots {
  const sent = new Set(sentIds);
  return withScreenshots(
    shots,
    conversationId,
    screenshotsFor(shots, conversationId).filter((s) => !sent.has(s.id))
  );
}

/** Screenshots read from a workspace file: ones the editor made, each once, at most a message's worth, keyed by a conversation ID. */
export function cleanScreenshots(raw: unknown): ChatScreenshots {
  const out: ChatScreenshots = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, list] of Object.entries(raw)) {
    if (!/^c_[a-z0-9]+$/.test(id)) continue;
    const clean = readScreenshots(list);
    if (clean.length) out[id] = clean;
  }
  return out;
}
