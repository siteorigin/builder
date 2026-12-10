/**
 * Stepping History to an entry chosen in it (#199): several entries back or ahead in one change, which survives
 * reopening, keeps what was undone redoable until a new change is made, and is refused whole, changing nothing, when
 * any entry on the way no longer matches the project or History has moved since the entry was shown.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { appliedCount, guestUndo, historyStep } from '../../src/renderer/src/lib/history-steps';
import { historyNotice } from '../../src/renderer/src/lib/history-notice';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A project with four changes, oldest first: the site renamed, then the browser titles of Home, About and Contact. */
async function fourChanges() {
  const dir = mkdtempSync(join(tmpdir(), 'so-steps-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Steps', false));
  const [home, about, contact] = s.state.site.pageOrder;
  const start = shown(s, [home, about, contact]);
  const ok = async (p: ReturnType<ProjectSession['apply']>) => expect((await p).ok).toBe(true);
  await ok(s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename site' }));
  await ok(s.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Home title' }] }, { label: 'Title Home' }));
  await ok(s.apply({ operations: [{ type: 'page.update', pageId: about, seoTitle: 'About title' }] }, { label: 'Title About' }));
  await ok(s.apply({ operations: [{ type: 'page.update', pageId: contact, seoTitle: 'Contact title' }] }, { label: 'Title Contact' }));
  const ids = s.historyInfo().entries.map((e) => e.id);
  return { dir, s, home, about, contact, ids, start };
}

/** What each change set, read from the project: the site name and the three titles. */
const shown = (s: ProjectSession, pages: string[]) => [s.state.site.name, ...pages.map((id) => s.state.pages[id].seo.title ?? null)];
const applied = (s: ProjectSession) => s.historyInfo().entries.map((e) => e.applied);
const unchanged = (s: ProjectSession) => ({ revision: s.revision, history: s.historyInfo(), state: structuredClone(s.state) });

describe('stepping History to a chosen entry', () => {
  it('undoes several entries back in one change, and redoes them again in one', async () => {
    const { s, home, about, contact, ids, start } = await fourChanges();
    const pages = [home, about, contact];
    const titles = shown(s, pages);
    const rev = s.revision;
    // Undo back through "Title Home": it and the two after it go, the rename stays.
    const r = await s.stepTo(ids[1], 'undo');
    expect(r.ok).toBe(true);
    expect(s.revision).toBe(rev + 1);
    expect(shown(s, pages)).toEqual(['Renamed', ...start.slice(1)]);
    expect(applied(s)).toEqual([true, false, false, false]);
    expect(s.historyInfo()).toMatchObject({ canUndo: true, canRedo: true, undoLabel: 'Rename site', redoLabel: 'Title Home' });
    // Redo forward up to "Title About": two entries come back, "Title Contact" stays undone.
    expect((await s.stepTo(ids[2], 'redo')).ok).toBe(true);
    expect(s.revision).toBe(rev + 2);
    expect(shown(s, pages)).toEqual(['Renamed', 'Home title', 'About title', start[3]]);
    expect(applied(s)).toEqual([true, true, true, false]);
    // And the rest of the way, back where it started.
    expect((await s.stepTo(ids[3], 'redo')).ok).toBe(true);
    expect(shown(s, pages)).toEqual(titles);
    expect(applied(s)).toEqual([true, true, true, true]);
    await s.close();
  });

  it('undoes everything from the oldest entry, and the jump survives reopening', async () => {
    const { dir, s, home, about, contact, ids, start } = await fourChanges();
    expect((await s.stepTo(ids[0], 'undo')).ok).toBe(true);
    expect(shown(s, [home, about, contact])).toEqual(start);
    expect(s.historyInfo()).toMatchObject({ canUndo: false, canRedo: true, redoLabel: 'Rename site' });
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(shown(again, [home, about, contact])).toEqual(start);
    expect(applied(again)).toEqual([false, false, false, false]);
    expect((await again.stepTo(ids[3], 'redo')).ok).toBe(true);
    expect(shown(again, [home, about, contact])).toEqual(['Renamed', 'Home title', 'About title', 'Contact title']);
    await again.close();
  });

  it('keeps what was undone redoable, step by step too, until a new change is made', async () => {
    const { s, about, ids } = await fourChanges();
    await s.stepTo(ids[1], 'undo');
    // Single steps carry on from where the jump left History.
    expect((await s.redo()).ok).toBe(true);
    expect(s.historyInfo()).toMatchObject({ undoLabel: 'Title Home', redoLabel: 'Title About' });
    expect((await s.undo()).ok).toBe(true);
    expect(s.historyInfo().redoLabel).toBe('Title Home');
    // A new change drops the undone entries, as it does after a single Undo.
    await s.apply({ operations: [{ type: 'page.update', pageId: about, seoTitle: 'Fresh' }] }, { label: 'Title About again' });
    expect(s.historyInfo().entries.map((e) => e.label)).toEqual(['Rename site', 'Title About again']);
    expect(s.historyInfo().canRedo).toBe(false);
    expect(await s.stepTo(ids[3], 'redo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'That change is no longer in History.' }
    });
    await s.close();
  });

  it('names one entry like Undo and Redo, and several by how many', async () => {
    const { s, ids } = await fourChanges();
    const labels: string[] = [];
    s.on('changed', (e: { label: string }) => labels.push(e.label));
    await s.stepTo(ids[3], 'undo');
    await s.stepTo(ids[0], 'undo');
    await s.stepTo(ids[0], 'redo');
    await s.stepTo(ids[3], 'redo');
    await s.stepTo(ids[0], 'undo');
    await s.stepTo(ids[3], 'redo');
    // One change event for each step, however many entries it takes.
    expect(labels).toEqual([
      'Undo Title Contact',
      'Undo 3 changes',
      'Redo Rename site',
      'Redo 3 changes',
      'Undo 4 changes',
      'Redo 4 changes'
    ]);
    await s.close();
  });

  it('refuses an entry that History has already moved past, changing nothing', async () => {
    const { s, ids } = await fourChanges();
    await s.stepTo(ids[2], 'undo');
    const before = unchanged(s);
    // Shown as applied, then undone (by Cmd+Z, say) before the click arrived: the nearest undone one too.
    expect(await s.stepTo(ids[2], 'undo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: '“Title About” was already undone.' }
    });
    expect(await s.stepTo(ids[3], 'undo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: '“Title Contact” was already undone.' }
    });
    // Shown as undone, then redone.
    expect(await s.stepTo(ids[1], 'redo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: '“Title Home” was already redone.' }
    });
    expect(await s.stepTo('h_missing', 'undo')).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'That change is no longer in History.' }
    });
    expect(unchanged(s)).toEqual(before);
    await s.close();
  });

  it('refuses a step chosen before the project moved on, even one folded into the same entry', async () => {
    const { s, contact } = await fourChanges();
    const typed = (seoTitle: string) =>
      s.apply(
        { operations: [{ type: 'page.update', pageId: contact, seoTitle }] },
        { label: 'Type Contact title', coalesceKey: 'contact-title' }
      );
    expect((await typed('Typed')).ok).toBe(true);
    const shown = { entries: s.historyInfo().entries.map((e) => e.id), revision: s.revision };
    // Typed into the same field again: the change joins the same entry, so the row still offers one change.
    expect((await typed('Typed further')).ok).toBe(true);
    expect(s.historyInfo().entries.map((e) => e.id)).toEqual(shown.entries);
    const before = unchanged(s);
    const id = shown.entries.at(-1)!;
    expect(await s.stepTo(id, 'undo', { revision: shown.revision, count: 1 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION', message: 'History changed. Choose the change again.' }
    });
    expect(unchanged(s)).toEqual(before);
    expect((await s.stepTo(id, 'undo', { revision: s.revision, count: 1 })).ok).toBe(true);
    expect(s.state.pages[contact].seo.title).toBe('Contact title');
    await s.close();
  });

  it('refuses a step that would take back an AI turn recorded since it was shown, at the same revision', async () => {
    const { s, ids } = await fourChanges();
    expect(await s.beginRun('run_steps')).toBeNull();
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'By the AI' }] },
          { label: 'AI', source: 'ai', runId: 'run_steps', history: false }
        )
      ).ok
    ).toBe(true);
    // History shown now offers to undo "Title Contact" alone; the AI's turn is not in it yet.
    const shown = { revision: s.revision, count: 1 };
    expect(await s.completeRun('AI: rename the site')).toBe(true);
    expect(s.revision).toBe(shown.revision);
    const before = unchanged(s);
    expect(await s.stepTo(ids[3], 'undo', shown)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(unchanged(s)).toEqual(before);
    expect(s.state.site.name).toBe('By the AI');
    // Chosen again from History as it is now, it takes both.
    expect((await s.stepTo(ids[3], 'undo', { revision: s.revision, count: 2 })).ok).toBe(true);
    expect(s.state.site.name).toBe('Renamed');
    await s.close();
  });

  it('waits for an outside edit to a page the jump changes and changes back', async () => {
    const { dir, s, home, about } = await fourChanges();
    await s.apply({ operations: [{ type: 'page.update', pageId: about, seoTitle: 'Second' }] }, { label: 'Title About again' });
    await s.apply({ operations: [{ type: 'page.update', pageId: about, seoTitle: 'About title' }] }, { label: 'Title About back' });
    await s.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Home again' }] }, { label: 'Title Home again' });
    const second = s.historyInfo().entries.find((e) => e.label === 'Title About again')!.id;
    // About's file edited outside the app, not loaded yet. Undoing back through "Title About again" leaves About's
    // page as it is in the app, so the save would not look at it.
    const aboutPath = join(dir, `siteorigin/pages/${about}.json`);
    writeFileSync(aboutPath, JSON.stringify({ ...JSON.parse(readFileSync(aboutPath, 'utf8')), seo: { title: 'By hand' } }, null, 2) + '\n');
    const before = unchanged(s);
    const r = await s.stepTo(second, 'undo', { revision: s.revision });
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', recoverable: true } });
    expect(r.error?.message).toBe(
      `Cannot undo 3 changes yet: ${s.state.pages[about].title} changed outside the app. Try again in a moment.`
    );
    expect(unchanged(s)).toEqual(before);
    expect(JSON.parse(readFileSync(aboutPath, 'utf8')).seo.title).toBe('By hand');
    await s.close();
  });

  it('steps across a page made and removed, both ways', async () => {
    const { s, ids } = await fourChanges();
    const made = await s.apply({ operations: [{ type: 'page.create', title: 'Experiments' }] }, { label: 'Add page Experiments' });
    const page = Object.values(s.state.pages).find((p) => p.title === 'Experiments')!.id;
    await s.apply({ operations: [{ type: 'page.update', pageId: page, seoTitle: 'Trying things' }] }, { label: 'Title Experiments' });
    await s.apply({ operations: [{ type: 'page.remove', pageId: page }] }, { label: 'Delete page Experiments' });
    expect(Object.hasOwn(s.state.pages, page)).toBe(false);
    // Back to before the page was made: it is not brought back on the way through.
    expect((await s.stepTo(made.entryId!, 'undo', { revision: s.revision })).ok).toBe(true);
    expect(Object.hasOwn(s.state.pages, page)).toBe(false);
    expect(s.state.site.pageOrder).not.toContain(page);
    // Forward to just before it was removed: the page is back, with its title.
    const titled = s.historyInfo().entries.find((e) => e.label === 'Title Experiments')!.id;
    expect((await s.stepTo(titled, 'redo', { revision: s.revision })).ok).toBe(true);
    expect(s.state.pages[page].seo.title).toBe('Trying things');
    expect(s.state.site.pageOrder).toContain(page);
    // And all the way back to the start, then forward through all of it.
    expect((await s.stepTo(ids[0], 'undo', { revision: s.revision })).ok).toBe(true);
    expect(s.state.site.name).toBe('Steps');
    const last = s.historyInfo().entries.at(-1)!.id;
    expect((await s.stepTo(last, 'redo', { revision: s.revision })).ok).toBe(true);
    expect(Object.hasOwn(s.state.pages, page)).toBe(false);
    expect(s.state.site.name).toBe('Renamed');
    await s.close();
  });

  it('refuses the whole jump when an entry on the way no longer matches the project, undoing none of it', async () => {
    const { dir, s, about, contact, ids } = await fourChanges();
    await s.close();
    // About's page edited by hand: "Title About" can no longer be taken back, nor anything before it.
    const aboutPath = join(dir, `siteorigin/pages/${about}.json`);
    writeFileSync(aboutPath, JSON.stringify({ ...JSON.parse(readFileSync(aboutPath, 'utf8')), seo: { title: 'By hand' } }, null, 2) + '\n');
    const again = await ProjectSession.open(dir, 'test');
    const before = unchanged(again);
    const r = await again.stepTo(ids[0], 'undo');
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(r.error?.message).toBe(`Cannot undo "Title About" because ${again.state.pages[about].title} has changed since.`);
    // "Title Contact", nearer the present, was not undone on its own either: not in the app, nor on disk.
    expect(unchanged(again)).toEqual(before);
    await again.close();
    const reread = await ProjectSession.open(dir, 'test');
    expect(applied(reread)).toEqual([true, true, true, true]);
    expect(reread.state.pages[contact].seo.title).toBe('Contact title');
    await reread.close();
    const back = await ProjectSession.open(dir, 'test');
    // Back to just after it still works.
    expect((await back.stepTo(ids[3], 'undo')).ok).toBe(true);
    expect(back.state.pages[about].seo.title).toBe('By hand');
    await back.close();
  });
});

describe('Undo and Redo pressed while another was on its way (#4058)', () => {
  const refused = { ok: false, error: { code: 'STALE_REVISION' } };

  it('takes the step only while History stands at the revision and entry the editor showed', async () => {
    const { s, ids } = await fourChanges();
    // As shown: the project's revision now, with "Title Contact" next to undo.
    expect((await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3] })).ok).toBe(true);
    expect(applied(s)).toEqual([true, true, true, false]);
    const before = unchanged(s);
    // Sent with History as it stood before that Undo, or naming an entry that is not the next: refused, changing nothing.
    expect(await s.undo(undefined, undefined, { revision: s.revision - 1, entryId: ids[2] })).toMatchObject(refused);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3] })).toMatchObject(refused);
    expect(await s.redo({ revision: s.revision - 1, entryId: ids[3] })).toMatchObject(refused);
    expect(await s.redo({ revision: s.revision, entryId: ids[2] })).toMatchObject(refused);
    expect(unchanged(s)).toEqual(before);
    expect((await s.redo({ revision: s.revision, entryId: ids[3] })).ok).toBe(true);
    expect(applied(s)).toEqual([true, true, true, true]);
    await s.close();
  });

  it.each(['undo', 'redo'] as const)(
    'refuses a %s sent while an edit is ahead of it in the project’s queue, though History matched when it was sent',
    async (direction) => {
      const { s, home, ids } = await fourChanges();
      if (direction === 'redo') expect((await s.undo()).ok).toBe(true);
      const shownAs = { revision: s.revision, entryId: ids[3] };
      // The edit is on its way first; the step is sent before it has been saved.
      const edit = s.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Typed first' }] }, { label: 'Title Home again' });
      const step = direction === 'undo' ? s.undo(undefined, undefined, shownAs) : s.redo(shownAs);
      expect((await edit).ok).toBe(true);
      expect(await step).toMatchObject(refused);
      expect(s.state.pages[home].seo.title).toBe('Typed first');
      expect(s.historyInfo().entries.at(-1)).toMatchObject({ label: 'Title Home again', applied: true });
      await s.close();
    }
  );

  it('refuses one sent before an edit the project has saved since, never undoing that edit in its place', async () => {
    const { s, home, ids } = await fourChanges();
    const shownAs = { revision: s.revision, entryId: ids[3] };
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Typed since' }] }, { label: 'Title Home again' })).ok
    ).toBe(true);
    const before = unchanged(s);
    expect(await s.undo(undefined, undefined, shownAs)).toMatchObject(refused);
    expect(unchanged(s)).toEqual(before);
    expect(s.state.pages[home].seo.title).toBe('Typed since');
    await s.close();
  });

  it('refuses one sent before an AI turn recorded since, at the same revision', async () => {
    const { s, ids } = await fourChanges();
    expect(await s.beginRun('run_pressed')).toBeNull();
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'By the AI' }] },
          { label: 'AI', source: 'ai', runId: 'run_pressed', history: false }
        )
      ).ok
    ).toBe(true);
    const shownAs = { revision: s.revision, entryId: ids[3] };
    expect(s.historyInfo().entries.at(-1)!.id).toBe(ids[3]);
    expect(await s.completeRun('AI: rename the site')).toBe(true);
    expect(s.revision).toBe(shownAs.revision);
    expect(s.historyInfo().entries.at(-1)!.id).not.toBe(ids[3]);
    const before = unchanged(s);
    expect(await s.undo(undefined, undefined, shownAs)).toMatchObject(refused);
    expect(unchanged(s)).toEqual(before);
    expect(s.state.site.name).toBe('By the AI');
    await s.close();
  });
});

describe('Undo and Redo presses sent together (#5305)', () => {
  it('takes several steps back in one change, and forward again, saying how many', async () => {
    const { dir, s, home, about, contact, ids, start } = await fourChanges();
    const pages = [home, about, contact];
    const labels: string[] = [];
    s.on('changed', (e: { label: string }) => labels.push(e.label));
    const rev = s.revision;
    const back = await s.undo(undefined, undefined, { revision: rev, entryId: ids[3], count: 3 });
    expect(back).toMatchObject({ ok: true, revision: rev + 1, historySteps: 3 });
    expect(back.label).toBeUndefined();
    expect(shown(s, pages)).toEqual(['Renamed', ...start.slice(1)]);
    expect(applied(s)).toEqual([true, false, false, false]);
    expect(s.historyInfo()).toMatchObject({ undoLabel: 'Rename site', redoLabel: 'Title Home' });
    const forward = await s.redo({ revision: s.revision, entryId: ids[1], count: 2 });
    expect(forward).toMatchObject({ ok: true, revision: rev + 2, historySteps: 2 });
    expect(shown(s, pages)).toEqual(['Renamed', 'Home title', 'About title', start[3]]);
    expect(s.historyInfo()).toMatchObject({ undoLabel: 'Title About', redoLabel: 'Title Contact' });
    // One change, and one save, for each.
    expect(labels).toEqual(['Undo 3 changes', 'Redo 2 changes']);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(applied(again)).toEqual([true, true, true, false]);
    expect(shown(again, pages)).toEqual(['Renamed', 'Home title', 'About title', start[3]]);
    await again.close();
  });

  it('takes no more steps than History has left, and names a single one as Undo does', async () => {
    const { s, ids } = await fourChanges();
    const heard: string[] = [];
    s.on('changed', (e: { label: string }) => heard.push(e.label));
    s.on('history', () => heard.push('History'));
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3], count: 1 })).toMatchObject({
      ok: true,
      label: 'Title Contact',
      historySteps: 1
    });
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[2], count: 45 })).toMatchObject({
      ok: true,
      historySteps: 3
    });
    // Several steps are told to the editor by their change alone, where one step's History follows it as ever.
    expect(heard).toEqual(['Undo Title Contact', 'History', 'Undo 3 changes']);
    expect(applied(s)).toEqual([false, false, false, false]);
    expect(await s.redo({ revision: s.revision, entryId: ids[0], count: 45 })).toMatchObject({ ok: true, historySteps: 4 });
    expect(applied(s)).toEqual([true, true, true, true]);
    expect(heard.slice(3)).toEqual(['Redo 4 changes']);
    await s.close();
  });

  it('refuses them all, changing nothing, once History is not as it was shown', async () => {
    const { s, ids } = await fourChanges();
    const before = unchanged(s);
    expect(await s.undo(undefined, undefined, { revision: s.revision - 1, entryId: ids[3], count: 3 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[2], count: 3 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(unchanged(s)).toEqual(before);
    await s.close();
  });

  it('stops before a live-session guest’s step on Undo, which is asked about first', async () => {
    const { s, ids } = await fourChanges();
    const site = (name: string) => ({ operations: [{ type: 'site.update' as const, name }] });
    expect((await s.apply(site('By a guest'), { label: 'Rename site', guestName: 'Sam' })).ok).toBe(true);
    expect((await s.apply(site('By the author'), { label: 'Rename site' })).ok).toBe(true);
    const all = s.historyInfo().entries.map((e) => e.id);
    expect(all).toHaveLength(6);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[5], count: 3 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(applied(s)).toEqual([true, true, true, true, true, false]);
    // The next press reaches the guest's step: refused, as one sent alone is, for the editor to ask.
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[4], count: 2 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(s.historyInfo().entries[4].guestName).toBe('Sam');
    // Confirmed, it goes alone, and is said to be a guest's, however many presses were sent with it.
    const heard: string[] = [];
    const confirmed = { entryId: all[4], revision: s.historyInfo().entries[4].revision };
    expect((await s.undo(confirmed, (e) => heard.push(e.guestName), { revision: s.revision, entryId: all[4], count: 2 })).ok).toBe(true);
    expect(heard).toEqual(['Sam']);
    expect(applied(s)).toEqual([true, true, true, true, false, false]);
    // Redo brings a guest's step back with the rest, as one at a time would.
    expect(await s.redo({ revision: s.revision, entryId: all[4], count: 2 })).toMatchObject({ ok: true, historySteps: 2 });
    expect(ids).toEqual(all.slice(0, 4));
    await s.close();
  });

  it('stops before a step Content mode keeps, which a press alone is refused', async () => {
    const { s, home, ids } = await fourChanges();
    expect((await s.setEditingMode('content')).ok).toBe(true);
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Client title' }] }, { label: 'Client title' })).ok
    ).toBe(true);
    const client = s.historyInfo().entries.at(-1)!.id;
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: client, count: 3 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(s.state.pages[home].seo.title).toBe('Home title');
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3], count: 2 })).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    await s.close();
  });

  it('takes the steps it can when one further back can’t be taken, and the press that reaches it is refused as on its own', async () => {
    const { s, about, contact, ids } = await fourChanges();
    // About's title changed since "Title About", in a change History does not hold.
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.update', pageId: about, seoTitle: 'Elsewhere' }] },
          { label: 'Title About', history: false }
        )
      ).ok
    ).toBe(true);
    const back = await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3], count: 3 });
    expect(back).toMatchObject({ ok: true, historySteps: 1, label: 'Title Contact' });
    expect(s.state.pages[contact].seo.title).not.toBe('Contact title');
    expect(applied(s)).toEqual([true, true, true, false]);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[2], count: 2 })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining('Title About') }
    });
    expect(applied(s)).toEqual([true, true, true, false]);
    await s.close();
  });

  it('takes one step when the next one’s version is on disk already, as that press alone would', async () => {
    const { dir, s, contact, ids } = await fourChanges();
    const file = join(dir, `siteorigin/pages/${contact}.json`);
    const titled = readFileSync(file, 'utf8');
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: contact, seoTitle: 'Other' }] }, { label: 'Title Other' })).ok
    ).toBe(true);
    const other = s.historyInfo().entries[4].id;
    // Contact as Undo of "Title Other" leaves it, saved outside the app before the project read it.
    writeFileSync(file, titled);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: other, count: 2 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(s.state.pages[contact].seo.title).toBe('Contact title');
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: ids[3], count: 1 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(applied(s)).toEqual([true, true, true, false, false]);
    await s.close();
  });

  it('takes one step at a time through steps that end where they began, which save nothing together', async () => {
    const { s, contact } = await fourChanges();
    const title = async (t: string) =>
      expect((await s.apply({ operations: [{ type: 'page.update', pageId: contact, seoTitle: t }] }, { label: `Title ${t}` })).ok).toBe(
        true
      );
    await title('Other');
    await title('Contact title');
    const all = s.historyInfo().entries.map((e) => e.id);
    expect(all).toHaveLength(6);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[5], count: 2 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(s.state.pages[contact].seo.title).toBe('Other');
    // Steps that change something between them go together.
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[4], count: 3 })).toMatchObject({
      ok: true,
      historySteps: 3
    });
    expect(applied(s)).toEqual([true, true, false, false, false, false]);
    // And forward the same way.
    expect(await s.redo({ revision: s.revision, entryId: all[2], count: 2 })).toMatchObject({ ok: true, historySteps: 2 });
    expect(await s.redo({ revision: s.revision, entryId: all[4], count: 2 })).toMatchObject({ ok: true, historySteps: 1 });
    expect(s.state.pages[contact].seo.title).toBe('Other');
    expect(applied(s)).toEqual([true, true, true, true, true, false]);
    await s.close();
  });

  it('takes an AI step that wrote API endpoint files on its own, whose routes are checked against the files before it', async () => {
    const { dir, s, about } = await fourChanges();
    const endpoint = join(dir, 'src/routes/api/lead/+server.ts');
    expect(await s.beginRun('run_api')).toBeNull();
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.update', pageId: about, seoTitle: 'About, by AI' }] },
          { label: 'AI', source: 'ai', runId: 'run_api', history: false }
        )
      ).ok
    ).toBe(true);
    expect(
      await s.writeRunFiles('run_api', [
        { path: 'src/routes/api/lead/+server.ts', expected: null, next: 'export const POST = () => new Response("ok");\n' }
      ])
    ).toEqual({ ok: true });
    expect(await s.completeRun('AI: Lead endpoint')).toBe(true);
    const all = s.historyInfo().entries.map((e) => e.id);
    expect(all).toHaveLength(5);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[4], count: 3 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(existsSync(endpoint)).toBe(false);
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: all[3], count: 2 })).toMatchObject({
      ok: true,
      historySteps: 2
    });
    // Forward, the steps before it go together, and then it alone.
    expect(await s.redo({ revision: s.revision, entryId: all[2], count: 3 })).toMatchObject({ ok: true, historySteps: 2 });
    expect(await s.redo({ revision: s.revision, entryId: all[4], count: 1 })).toMatchObject({ ok: true, historySteps: 1 });
    expect(existsSync(endpoint)).toBe(true);
    await s.close();
  });
});

describe('what Undo presses sent together say about pages out of sight (#5305)', () => {
  it('says how many steps they took, and where, in place of one step’s label', () => {
    const state = createStarterState('business', 'Notice', false);
    const [home, about, contact] = state.site.pageOrder;
    const place = {
      pageId: home,
      definitionMode: null,
      templateMode: null,
      workspace: null,
      postView: 'write' as const,
      mode: 'edit' as const,
      post: null
    };
    const changed = [`siteorigin/pages/${about}.json`, `siteorigin/pages/${contact}.json`];
    const where = `${state.pages[about].title} and ${state.pages[contact].title}`;
    expect(historyNotice('undo', undefined, changed, place, state, state, 4)?.text).toBe(`Undid 4 changes on ${where}.`);
    expect(historyNotice('redo', 'Title About', changed, place, state, state, 2)?.text).toBe(`Redid 2 changes on ${where}.`);
    // Some of them on the page on screen, or the site's settings: still all of them counted, and the pages out of sight
    // named as some of where.
    for (const also of [`siteorigin/pages/${home}.json`, 'siteorigin/site.json'])
      expect(historyNotice('undo', undefined, [also, ...changed], place, state, state, 3)?.text).toBe(
        `Undid 3 changes, including changes on ${where}.`
      );
    // One step is named by its label, as ever.
    expect(historyNotice('undo', 'Title About', changed, place, state, state, 1)?.text).toBe(`Undid “Title About” on ${where}.`);
  });
});

describe('what choosing a row in History does', () => {
  const entry = (label: string, applied: boolean) => ({
    id: label,
    label,
    source: 'user',
    time: '2026-11-24T10:00:00.000Z',
    revision: 1,
    applied
  });
  // Oldest first: three applied, two undone.
  const entries = [
    entry('Rename site', true),
    entry('Duplicate Split hero on Home', true),
    entry('Edit Heading on About', true),
    entry('Delete Logo strip on Home', false),
    entry('Insert Gallery on Home', false)
  ];

  it('undoes an applied row with every change after it', () => {
    expect(appliedCount(entries)).toBe(3);
    expect(historyStep(entries, 2)).toEqual({
      direction: 'undo',
      count: 1,
      text: 'Undo',
      name: 'Undo “Edit Heading on About”',
      done: 'Undid “Edit Heading on About”.'
    });
    expect(historyStep(entries, 0)).toEqual({
      direction: 'undo',
      count: 3,
      text: 'Undo 3 changes',
      name: 'Undo “Rename site” and 2 changes after it',
      done: 'Undid 3 changes, back to before “Rename site”.'
    });
    expect(historyStep(entries, 1)).toEqual({
      direction: 'undo',
      count: 2,
      text: 'Undo 2 changes',
      name: 'Undo “Duplicate Split hero on Home” and 1 change after it',
      done: 'Undid 2 changes, back to before “Duplicate Split hero on Home”.'
    });
  });

  it('redoes an undone row with every undone change before it', () => {
    expect(historyStep(entries, 3)).toEqual({
      direction: 'redo',
      count: 1,
      text: 'Redo',
      name: 'Redo “Delete Logo strip on Home”',
      done: 'Redid “Delete Logo strip on Home”.'
    });
    expect(historyStep(entries, 4)).toEqual({
      direction: 'redo',
      count: 2,
      text: 'Redo 2 changes',
      name: 'Redo 2 changes, up to “Insert Gallery on Home”',
      done: 'Redid 2 changes, up to “Insert Gallery on Home”.'
    });
  });

  it('counts from the start when everything is undone, and from the end when nothing is', () => {
    const none = entries.map((e) => ({ ...e, applied: false }));
    expect(appliedCount(none)).toBe(0);
    expect(historyStep(none, 4)).toMatchObject({ direction: 'redo', count: 5 });
    const every = entries.map((e) => ({ ...e, applied: true }));
    expect(appliedCount(every)).toBe(5);
    expect(historyStep(every, 0)).toMatchObject({ direction: 'undo', count: 5, text: 'Undo 5 changes' });
    expect(appliedCount(every.slice(0, 2))).toBe(2);
    expect(appliedCount([])).toBe(0);
    expect(historyStep(none, 2)).toMatchObject({ direction: 'redo', count: 3, name: 'Redo 3 changes, up to “Edit Heading on About”' });
  });
});

describe('Undo of a live-session guest’s step (#2192)', () => {
  /** Rename the site as the author, then the Home title as the guest Ann, under the admission `grant-ann`. */
  async function guestOnTop() {
    const dir = mkdtempSync(join(tmpdir(), 'so-guest-undo-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('business', 'Steps', false));
    const home = s.state.site.homePageId;
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename site' })).ok).toBe(true);
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.update', pageId: home, seoTitle: 'Ann’s title' }] },
          { label: 'Title Home (Ann)', guestName: 'Ann', guestGrant: 'grant-ann' }
        )
      ).ok
    ).toBe(true);
    const top = s.historyInfo().entries.at(-1)!;
    return { s, home, top };
  }

  it('refuses a plain Undo when the latest step is a guest’s, changing nothing', async () => {
    const { s, home, top } = await guestOnTop();
    const before = unchanged(s);
    const undone: unknown[] = [];
    expect(await s.undo(undefined, (e) => undone.push(e))).toMatchObject({
      ok: false,
      error: {
        code: 'STALE_REVISION',
        message: 'Nothing was undone: the latest change, “Title Home (Ann)”, is a guest’s. Undo again to review it.'
      }
    });
    // Confirmed for another step, or for this one at another revision, the same.
    expect((await s.undo({ entryId: 'h-else', revision: top.revision })).ok).toBe(false);
    expect((await s.undo({ entryId: top.id, revision: top.revision + 1 })).ok).toBe(false);
    expect(unchanged(s)).toEqual(before);
    expect(s.state.pages[home].seo.title).toBe('Ann’s title');
    expect(undone).toEqual([]);
  });

  it('takes back a guest’s step confirmed as shown, says whose it was, and asks nothing for the author’s own', async () => {
    const { s, home, top } = await guestOnTop();
    const undone: unknown[] = [];
    expect((await s.undo({ entryId: top.id, revision: top.revision }, (e) => undone.push(e))).ok).toBe(true);
    expect(s.state.pages[home].seo.title).not.toBe('Ann’s title');
    expect(undone).toEqual([{ label: 'Title Home (Ann)', guestName: 'Ann', guestGrant: 'grant-ann' }]);
    // The author's own step needs no confirmation, and one given for something else is no obstacle.
    expect((await s.undo(undefined, (e) => undone.push(e))).ok).toBe(true);
    expect(s.state.site.name).not.toBe('Renamed');
    expect(undone).toHaveLength(1);
    // Redo brings the guest's step back as it was, and Undo of it again asks again.
    expect((await s.redo()).ok).toBe(true);
    expect((await s.redo()).ok).toBe(true);
    expect((await s.undo()).ok).toBe(false);
  });

  it('takes back the step it was confirmed for or nothing, never a change saved on top of it meanwhile', async () => {
    const { s, home, top } = await guestOnTop();
    // The author's own edit lands while the question is open.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Later' }] }, { label: 'Rename site again' })).ok).toBe(true);
    const before = unchanged(s);
    const undone: unknown[] = [];
    expect(await s.undo({ entryId: top.id, revision: top.revision }, (e) => undone.push(e))).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION', message: expect.stringContaining('“Rename site again” was saved after') }
    });
    expect(unchanged(s)).toEqual(before);
    expect(s.state.site.name).toBe('Later');
    expect(s.state.pages[home].seo.title).toBe('Ann’s title');
    expect(undone).toEqual([]);
  });

  it('never lets an AI request take back a guest’s step, however many it undoes', async () => {
    const { s, home } = await guestOnTop();
    expect(await s.beginRun('run_top')).toBeNull();
    expect(await s.stepHistoryForRun('run_top', 'undo', 1)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    await s.abortRun();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Later' }] }, { label: 'Rename site again' })).ok).toBe(true);
    expect(await s.beginRun('run_undo')).toBeNull();
    expect(await s.stepHistoryForRun('run_undo', 'undo', 2)).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringContaining('“Title Home (Ann)”, a live-session guest’s change') }
    });
    expect(s.state.pages[home].seo.title).toBe('Ann’s title');
    // The author's own step on top is still its to take.
    expect((await s.stepHistoryForRun('run_undo', 'undo', 1)).ok).toBe(true);
    expect(s.state.site.name).toBe('Renamed');
    await s.abortRun();
  });

  it('keeps who made the step and under which admission across reopening', async () => {
    const { s, top } = await guestOnTop();
    const dir = s.dir;
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect((await again.undo()).ok).toBe(false);
    const undone: unknown[] = [];
    expect((await again.undo({ entryId: top.id, revision: top.revision }, (e) => undone.push(e))).ok).toBe(true);
    expect(undone).toEqual([{ label: 'Title Home (Ann)', guestName: 'Ann', guestGrant: 'grant-ann' }]);
    await again.close();
  });
});

describe('the question an Undo of a guest’s step asks (#2192)', () => {
  let n = 0;
  const entry = (label: string, applied: boolean, more: { guestName?: string; source?: string } = {}) => ({
    id: `h${++n}`,
    label,
    source: 'user',
    time: '2026-11-24T10:00:00.000Z',
    revision: 10 + n,
    applied,
    ...more
  });

  it('names the guest whose step the next Undo takes back, and says who else it reaches while a session runs', () => {
    const entries = [entry('Mine', true), entry('Ann’s edit', true, { guestName: 'Ann' }), entry('Undone', false, { guestName: 'Bob' })];
    expect(guestUndo(entries, true)).toEqual({
      entryId: entries[1].id,
      revision: entries[1].revision,
      label: 'Ann’s edit',
      title: 'Undo Ann’s change?',
      body: 'The latest change is Ann’s, not yours. Undo takes it back for everyone in the live session, and tells Ann if they are still in it. Redo puts it back.'
    });
    expect(guestUndo(entries, false)?.body).toBe('The latest change is Ann’s, not yours. Undo takes it back. Redo puts it back.');
    // An AI step made for a guest is theirs too.
    expect(guestUndo([entry('AI for Ann: Retone', true, { guestName: 'Ann', source: 'ai' })], false)).toMatchObject({
      title: 'Undo the AI’s change for Ann?',
      body: 'The latest change is the AI’s, made for Ann, not yours. Undo takes it back. Redo puts it back.'
    });
  });

  it('asks nothing when the next Undo takes back the author’s own step, or nothing at all', () => {
    expect(guestUndo([entry('Ann’s edit', true, { guestName: 'Ann' }), entry('Mine', true)], true)).toBeNull();
    expect(guestUndo([entry('Ann’s edit', false, { guestName: 'Ann' })], true)).toBeNull();
    expect(guestUndo([], true)).toBeNull();
  });
});
