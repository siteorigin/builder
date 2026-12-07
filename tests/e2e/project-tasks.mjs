// Project tasks in the toolbar's Notes & tasks popover (#2890): the host switches between Tasks and Notes.
// Cmd/Ctrl+K opens the composer or the Tasks tab without switching the right panel, and Publish's View tasks
// closes Publish, selects Tasks and focuses its tab.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, MOD, scratch, showRightPanel, step, openPublishChecks } from './harness.mjs';

const { WORK, cleanup } = scratch('project-tasks');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Task Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);
const notesBtn = win.getByRole('button', { name: /^Notes & tasks,/ });
const popover = win.getByRole('dialog', { name: 'Notes & tasks', exact: true });
const modal = win.locator('.modal');
const composer = popover.locator('[data-task-composer]');
const tasksTab = popover.getByRole('tab', { name: /^Tasks(?:,|$)/ });
const notesTab = popover.getByRole('tab', { name: /^Notes(?:,|$)/ });
const taskTitle = 'Double-check the launch checklist';
const dismissPopover = async () => {
  await popover.getByRole('button', { name: 'Close', exact: true }).click();
  await popover.waitFor({ state: 'detached' });
};

step('toolbar Notes & tasks opens and switches between Tasks and Notes');
assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, nothing open');
await notesBtn.click();
await popover.waitFor();
await tasksTab.click();
await composer.waitFor();
assert.equal(await tasksTab.getAttribute('aria-selected'), 'true');
await notesTab.click();
await popover.getByText('Pin a note to this page', { exact: true }).waitFor();
assert.equal(await notesTab.getAttribute('aria-selected'), 'true');
await dismissPopover();

step('Cmd/Ctrl+K and Publish open Tasks in the toolbar popover without switching the right panel');
await showRightPanel(win, 'inspect');
await eventually(async () =>
  assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector is active')
);

// Cmd/Ctrl+K -> Add a project task… focuses the new-task composer and keeps Inspector active.
await win.keyboard.press(`${MOD}+k`);
const cmdSearch = win.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
await cmdSearch.waitFor();
await cmdSearch.fill('add a project task');
await eventually(async () => assert.match(await win.locator('[role="option"][aria-selected="true"]').innerText(), /Add a project task/));
await win.keyboard.press('Enter');
await composer.waitFor();
await eventually(async () => assert.equal(await isFocused(composer), true, 'Add a project task focuses the composer'));
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector stays active');
await composer.fill(taskTitle);
await composer.press('Enter');
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, 1 task to do'));
await dismissPopover();

// Cmd/Ctrl+K -> Project tasks focuses the Tasks tab, lists the added task, and keeps Inspector active.
await win.keyboard.press(`${MOD}+k`);
await cmdSearch.waitFor();
await cmdSearch.fill('project tasks');
await eventually(async () => assert.match(await win.locator('[role="option"][aria-selected="true"]').innerText(), /Project tasks/));
await win.keyboard.press('Enter');
await tasksTab.waitFor();
await eventually(async () => assert.equal(await isFocused(tasksTab), true, 'Project tasks focuses the Tasks tab'));
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector stays active');
assert.equal(await popover.locator('.task-title').first().inputValue(), taskTitle);

// Completing a task and pressing Undo / Redo from its checkbox works with the popover open.
const focusStayed = () =>
  eventually(async () =>
    assert.equal(
      await popover.evaluate((el) => el.contains(document.activeElement)),
      true,
      'the popover still holds the keyboard after a task changes groups'
    )
  );
const taskCheck = popover.getByRole('checkbox', { name: `To do: ${taskTitle}`, exact: true });
const done = popover.locator('.tasks-done');
const focusDoneCheck = async () => {
  if (!(await done.evaluate((el) => el.open))) await done.locator('summary').click();
  await done.getByRole('checkbox', { name: `Done: ${taskTitle}`, exact: true }).focus();
};
await taskCheck.focus();
await win.keyboard.press('Space');
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, nothing open'));
await eventually(async () => assert.equal(await isFocused(composer), true, 'finishing the last task focuses the composer'));
await focusDoneCheck();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, 1 task to do'));
await focusStayed();
await taskCheck.focus();
await win.keyboard.press(`Shift+${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, nothing open'));
await focusStayed();
await focusDoneCheck();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, 1 task to do'));
await focusStayed();
await dismissPopover();

// Make Notes the last view the author used, then prove Publish opens Tasks even from there.
const snap = await win.evaluate(() => window.builder.project.snapshot());
const homePageId = snap.state.site.homePageId;
for (let i = 1; i <= 10; i++) {
  await win.evaluate(
    ([key, pid, n]) => window.builder.notes.add(key, { text: `Pinned feedback note ${n}`, pageId: pid, target: null }),
    [snap.workspaceKey, homePageId, i]
  );
}
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks, 1 task to do, 10 notes open'));

await notesBtn.click();
await notesTab.click();
assert.equal(await popover.getByRole('list', { name: 'Open notes' }).getByRole('listitem').count(), 10);
await dismissPopover();

// Publish -> Export files -> Before you publish -> View tasks closes Publish and shows the open task.
await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
await modal.waitFor();
await modal.getByRole('tab', { name: 'Export files' }).click();
await openPublishChecks(modal);
const tasksLine = modal.getByTestId('export-tasks-summary');
await tasksLine.waitFor();
assert.match(await tasksLine.locator('span').first().innerText(), /1 open task is still on your project to-do list\./);
await tasksLine.getByRole('button', { name: 'View tasks' }).click();
await modal.waitFor({ state: 'detached' });
await tasksTab.waitFor();
await eventually(async () => assert.equal(await isFocused(tasksTab), true, 'Publish View tasks focuses the Tasks tab'));
assert.equal(await tasksTab.getAttribute('aria-selected'), 'true');
assert.equal(await popover.locator('.task-title').first().inputValue(), taskTitle);
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector stays active');
await dismissPopover();

// The same for the pinned notes: View notes closes Publish and opens the Notes tab with focus inside it (#4037).
await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
await modal.waitFor();
await modal.getByRole('tab', { name: 'Export files' }).click();
await openPublishChecks(modal);
const notesLine = modal.getByTestId('export-notes-summary');
await notesLine.waitFor();
assert.match(await notesLine.locator('span').first().innerText(), /^10 pinned notes are still open\.$/);
await notesLine.getByRole('button', { name: 'View notes' }).click();
await modal.waitFor({ state: 'detached' });
await eventually(async () =>
  assert.equal(
    await popover.evaluate((el) => !!document.activeElement?.closest('[data-notes-part]') && el.contains(document.activeElement)),
    true,
    'Publish View notes focuses the Notes view'
  )
);
assert.equal(await popover.getByRole('tab', { name: /^Notes/ }).getAttribute('aria-selected'), 'true');
await dismissPopover();

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nproject-tasks: all checks passed');
