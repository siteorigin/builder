/**
 * The client handover note (#2406): `siteorigin/handover.json`, edited through `handover.update` (undo, redo, History),
 * written in the editor alone, carried by editable project exports (unlike the private brief), kept from guests of a
 * live session, and shown once on each computer it reaches: never on the one it was written on.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { validateOperation } = await import('@shared/ops');
const { HANDOVER_FILE, handoverNote, handoverNoteKey } = await import('@shared/handover-note');
const { BRIEF_FILE } = await import('@shared/brief');
const { TEXT_LIMITS } = await import('@shared/text-limits');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { contentModeRefusal } = await import('@pipeline/content-mode');
const { liveSnapshot } = await import('@shared/live/snapshot');
const { isCanonicalPath, foreignDocument, readState, stateToDocs, ProjectFormatError } = await import('../../src/main/project/documents');
const { ProjectSession } = await import('../../src/main/project/session');
const { docChanges } = await import('../../src/main/project/turn-review');
const { copyProjectSource, isHandoverNote } = await import('../../src/main/export');
const { createPreviewStage, removePreviewStage, syncPreviewStage } = await import('../../src/main/runtime/stage');
const { previewFsPolicy } = await import('../../src/runtime/policy');
const { publicationState } = await import('../../src/main/publication');
const { canEditOperation } = await import('@shared/live/capabilities');
const { handoverCardOnOpen, handoverUnseen, markHandoverSeen } = await import('../../src/renderer/src/lib/handover-seen');
const { checkHeld, placeOf, readField, shownField, typedText } = await import('@shared/held');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-handover-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const NOTE = 'Hi Ana!\n\nChange the class times on the Classes page. To publish, use Export › Website.\n\n– Sam ✨';

describe('the handover.update operation', () => {
  it('takes a note up to its limit, and refuses longer text whole', () => {
    expect(validateOperation({ type: 'handover.update', note: NOTE }).ok).toBe(true);
    expect(validateOperation({ type: 'handover.update', note: 'x'.repeat(TEXT_LIMITS.handoverNote) }).ok).toBe(true);
    expect(validateOperation({ type: 'handover.update', note: 'x'.repeat(TEXT_LIMITS.handoverNote + 1) }).ok).toBe(false);
    expect(validateOperation({ type: 'handover.update' }).ok).toBe(false);
    expect(validateOperation({ type: 'handover.update', note: 42 }).ok).toBe(false);
  });

  it('keeps the note as typed, and is no document once it holds nothing but spaces', () => {
    const noted = apply(fresh(), [{ type: 'handover.update', note: `  ${NOTE}\n` }]);
    expect(noted.handover).toEqual({ schemaVersion: SCHEMA_VERSION, note: `  ${NOTE}\n` });
    expect(apply(noted, [{ type: 'handover.update', note: ' \n ' }]).handover).toBeUndefined();
    expect(apply(noted, [{ type: 'handover.update', note: '' }]).handover).toBeUndefined();
  });

  it('is allowed in Content mode, which protects only the site’s design', () => {
    const s = fresh();
    s.manifest.editingMode = 'content';
    expect(contentModeRefusal(s, [{ type: 'handover.update', note: NOTE }])).toBeNull();
  });
});

describe('the handover note on disk', () => {
  it('is a canonical document, written only while it holds a note, and read back as it was', async () => {
    expect(isCanonicalPath(HANDOVER_FILE)).toBe(true);
    expect(stateToDocs(fresh()).has(HANDOVER_FILE)).toBe(false);
    const noted = apply(fresh(), [{ type: 'handover.update', note: NOTE }]);
    const docs = stateToDocs(noted);
    expect(JSON.parse(docs.get(HANDOVER_FILE)!)).toEqual({ schemaVersion: SCHEMA_VERSION, note: NOTE });
    const dir = temp('disk');
    for (const [path, text] of docs) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    expect((await readState(dir)).handover).toEqual(noted.handover);
    writeFileSync(join(dir, HANDOVER_FILE), JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, note: NOTE }));
    expect(await foreignDocument(dir)).toEqual({ path: HANDOVER_FILE, version: SCHEMA_VERSION + 1 });
    await expect(readState(dir)).rejects.toThrow(/siteorigin\/handover\.json is in format/);
    writeFileSync(join(dir, HANDOVER_FILE), JSON.stringify({ note: NOTE }));
    await expect(readState(dir)).rejects.toThrow(/siteorigin\/handover\.json has no schema version/);
    writeFileSync(join(dir, HANDOVER_FILE), JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: ['not', 'text'] }));
    await expect(readState(dir)).rejects.toThrow(ProjectFormatError);
    await expect(readState(dir)).rejects.toThrow(/siteorigin\/handover\.json is not a handover note/);
  });
});

describe('the handover note in a project session', () => {
  async function session() {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, fresh());
    return { dir, s };
  }
  const onDisk = (dir: string) =>
    existsSync(join(dir, HANDOVER_FILE)) ? JSON.parse(readFileSync(join(dir, HANDOVER_FILE), 'utf8')) : null;

  it('saves each edit, survives reopening, and undoes and redoes back to no note at all', async () => {
    const { dir, s } = await session();
    expect((await s.apply({ operations: [{ type: 'handover.update', note: 'Hi' }] }, { label: 'Edit handover note' })).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'handover.update', note: NOTE }] }, { label: 'Edit handover note' })).ok).toBe(true);
    expect(onDisk(dir)).toEqual({ schemaVersion: SCHEMA_VERSION, note: NOTE });
    await s.close();

    const again = await ProjectSession.open(dir, 'test');
    expect(handoverNote(again.state.handover)).toBe(NOTE);
    expect((await again.undo()).ok).toBe(true);
    expect(handoverNote(again.state.handover)).toBe('Hi');
    expect((await again.undo()).ok).toBe(true);
    // The first edit made the file: undoing it removes the file.
    expect(again.state.handover).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    expect((await again.redo()).ok).toBe(true);
    expect((await again.redo()).ok).toBe(true);
    expect(onDisk(dir)).toEqual({ schemaVersion: SCHEMA_VERSION, note: NOTE });
    await again.close();
  });

  it('is never written by the AI, however a run asks', async () => {
    const { dir, s } = await session();
    const r = await s.apply({ operations: [{ type: 'handover.update', note: 'Written by a model' }] }, { label: 'AI', source: 'ai' });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(s.state.handover).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    await s.close();
  });
});

describe('copies of the project', () => {
  function project(): string {
    const src = temp('src');
    mkdirSync(join(src, 'siteorigin'), { recursive: true });
    writeFileSync(join(src, 'siteorigin.project.json'), '{}');
    writeFileSync(join(src, 'siteorigin/site.json'), '{}');
    writeFileSync(join(src, HANDOVER_FILE), JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: NOTE }));
    writeFileSync(join(src, BRIEF_FILE), JSON.stringify({ schemaVersion: SCHEMA_VERSION, notes: 'private' }));
    return src;
  }

  it('carry the handover note in an editable export and the project’s own copy, and never into what builds the website', async () => {
    const src = project();
    const editable = join(temp('export'), 'site');
    await copyProjectSource(src, editable, { handover: true });
    expect(readFileSync(join(editable, HANDOVER_FILE), 'utf8')).toBe(readFileSync(join(src, HANDOVER_FILE), 'utf8'));
    expect(existsSync(join(editable, BRIEF_FILE))).toBe(false);
    const duplicate = join(temp('dup'), 'site');
    await copyProjectSource(src, duplicate, { keepPrivate: true });
    expect(existsSync(join(duplicate, HANDOVER_FILE))).toBe(true);
    // The copy a website export or a publication builds from.
    const build = join(temp('build'), 'site');
    await copyProjectSource(src, build);
    expect(existsSync(join(build, HANDOVER_FILE))).toBe(false);
    expect(existsSync(join(build, 'siteorigin/site.json'))).toBe(true);
    for (const p of [
      'siteorigin/handover.json',
      'siteorigin/Handover.JSON',
      'siteorigin/handover.json~',
      'siteorigin/.handover.json.swp',
      'siteorigin/Copy of handover.json',
      'siteorigin/handover (1).json'
    ])
      expect(isHandoverNote(src, join(src, p)), p).toBe(true);
    // A stale copy beside the note goes nowhere but the project's own copy.
    writeFileSync(join(src, 'siteorigin', 'Copy of handover.json'), '{"note":"Older"}');
    const again = join(temp('export2'), 'site');
    await copyProjectSource(src, again, { handover: true });
    expect(existsSync(join(again, HANDOVER_FILE))).toBe(true);
    expect(existsSync(join(again, 'siteorigin', 'Copy of handover.json'))).toBe(false);
    for (const p of ['siteorigin/site.json', 'handover.json', 'siteorigin/pages/handover.json'])
      expect(isHandoverNote(src, join(src, p)), p).toBe(false);
  });

  it('keep the note out of the preview’s copy, what the preview server serves, and a publication', async () => {
    const src = project();
    // The preview runs on the project's installed tools, which its copy takes along.
    mkdirSync(join(src, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(src, 'node_modules', 'pkg', 'index.js'), '');
    const stage = await createPreviewStage(src, temp('stages'));
    try {
      expect(existsSync(join(stage, 'siteorigin/site.json'))).toBe(true);
      expect(existsSync(join(stage, HANDOVER_FILE))).toBe(false);
      writeFileSync(join(src, HANDOVER_FILE), JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: 'Changed' }));
      await syncPreviewStage(src, stage);
      expect(existsSync(join(stage, HANDOVER_FILE))).toBe(false);
    } finally {
      await removePreviewStage(stage);
    }
    // The note and the copies an editor leaves beside it.
    expect(previewFsPolicy('/p').deny).toContain('**/siteorigin/*handover*.json*');
    const state = apply(fresh(), [{ type: 'handover.update', note: NOTE }]);
    expect(publicationState(state).handover).toBeUndefined();
  });

  it('keep the note from the guests of a live session', () => {
    const state = apply(fresh(), [{ type: 'handover.update', note: NOTE }]);
    const snap = liveSnapshot(
      { state, revision: 1, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect('handover' in snap.state).toBe(false);
    // Nor can a guest write it.
    for (const role of ['collaborator', 'copy-editor', 'viewer'] as const)
      expect(canEditOperation(role, 'handover.update'), role).toBe(false);
    expect(JSON.stringify(snap)).not.toContain('Change the class times');
  });
});

describe('History and held edits', () => {
  it('name the note as changed, added or removed', () => {
    const state = fresh();
    expect(docChanges({ path: HANDOVER_FILE, before: null, after: { note: NOTE } }, state)).toEqual([
      { owner: 'Project', property: 'Handover note', change: 'added' }
    ]);
    expect(docChanges({ path: HANDOVER_FILE, before: { note: 'Hi' }, after: { note: NOTE } }, state)).toEqual([
      { owner: 'Project', property: 'Handover note', change: 'changed' }
    ]);
    expect(docChanges({ path: HANDOVER_FILE, before: { note: NOTE }, after: null }, state)).toEqual([
      { owner: 'Project', property: 'Handover note', change: 'removed' }
    ]);
  });

  it('hold typing in the note as an edit of its own field, applied unless the note changed meanwhile', () => {
    const s = fresh();
    const op: EditOperation = { type: 'handover.update', note: NOTE };
    expect(readField(s, op)).toEqual({ found: true, value: { note: '' } });
    expect(typedText(op)).toBe(NOTE);
    expect(placeOf(s, op)).toBe('Handover note');
    expect(shownField(op, { note: 'Earlier note' })).toBe('Earlier note');
    expect(checkHeld(apply(s, [{ type: 'brief.update', notes: 'Elsewhere' }]), [op], [{ note: '' }])).toEqual({ kind: 'apply' });
    expect(checkHeld(apply(s, [{ type: 'handover.update', note: 'Changed elsewhere' }]), [op], [{ note: '' }]).kind).toBe('changed');
  });
});

describe('the welcome card on this computer', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const doc = (note: string) => ({ schemaVersion: SCHEMA_VERSION, note });

  it('greets a note not seen here yet, once, and never an empty one', () => {
    expect(handoverUnseen(undefined)).toBe(false);
    expect(handoverUnseen(doc('  '))).toBe(false);
    expect(handoverUnseen(doc(NOTE))).toBe(true);
    markHandoverSeen(NOTE);
    expect(handoverUnseen(doc(NOTE))).toBe(false);
    // The same note in a copy of the project is the same note; a rewritten one greets again.
    expect(handoverUnseen(doc(`${NOTE} `))).toBe(true);
  });

  it('keeps no note’s text in this computer’s storage, and remembers only so many', () => {
    markHandoverSeen(NOTE);
    expect([...store.values()].join('')).not.toContain('Ana');
    // Seen again, a note is remembered once, as the newest.
    markHandoverSeen(NOTE);
    expect(JSON.parse(store.get('handover-notes-seen')!)).toHaveLength(1);
    for (let i = 0; i < 5050; i++) markHandoverSeen(`note ${i}`);
    expect(JSON.parse(store.get('handover-notes-seen')!)).toHaveLength(5000);
    expect(handoverUnseen(doc('note 5049'))).toBe(false);
    expect(handoverUnseen(doc('note 0'))).toBe(true);
  });

  it('is shown as a project opens, only for an unseen note of a project of this computer’s with no dialog up', () => {
    const snap = { workspaceKey: 'w1', state: { handover: doc(NOTE) } };
    expect(handoverCardOnOpen(snap, { remote: false, dialogOpen: false })).toEqual({ kind: 'handover', opening: 'w1' });
    expect(handoverCardOnOpen(snap, { remote: true, dialogOpen: false })).toBeNull();
    expect(handoverCardOnOpen(snap, { remote: false, dialogOpen: true })).toBeNull();
    expect(handoverCardOnOpen({ workspaceKey: 'w1', state: {} }, { remote: false, dialogOpen: false })).toBeNull();
    // Written on this computer (the Project panel marks it), it never greets its author.
    markHandoverSeen(NOTE);
    expect(handoverCardOnOpen(snap, { remote: false, dialogOpen: false })).toBeNull();
  });

  it('knows a note by a short, stable key of its text', () => {
    expect(handoverNoteKey(NOTE)).toBe(handoverNoteKey(NOTE));
    expect(handoverNoteKey(NOTE)).toMatch(/^[0-9a-f]{28}$/);
    expect(handoverNoteKey('a')).not.toBe(handoverNoteKey('b'));
    // Two notes that differ early and share a long ending, which an earlier key took for one.
    const tail = '\nUse the Project panel to read these instructions again.';
    expect(handoverNoteKey(`Your reference number is 2795235770.${tail}`)).not.toBe(
      handoverNoteKey(`Your reference number is 2206905225.${tail}`)
    );
    // Both halves of the key depend on the text.
    const [a, b] = [handoverNoteKey('first note'), handoverNoteKey('second note')];
    expect(a.slice(0, 14)).not.toBe(b.slice(0, 14));
    expect(a.slice(14)).not.toBe(b.slice(14));
  });

  it('still greets, and never fails, when this computer’s storage cannot be read', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      }
    });
    expect(() => markHandoverSeen(NOTE)).not.toThrow();
    expect(handoverUnseen(doc(NOTE))).toBe(true);
  });
});
