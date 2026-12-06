// Project tasks in the status bar's Notes & tasks popover (#2890): host toolbar shows Notes & tasks with both sections,
// Cmd/Ctrl+K's Add a project task… and Project tasks open the popover at the composer or heading without switching
// the right panel, and Publish -> Export files -> Before you publish -> View tasks closes Publish and opens the popover at Project
// tasks with focus on its heading.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, MOD, scratch, showRightPanel, step, openPublishChecks } from './harness.mjs';

const { WORK, cleanup } = scratch('project-tasks');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Task Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);
const notesBtn = win.locator('.status-bar .notes-btn');
const popover = win.locator('.notes-popover');
const modal = win.locator('.modal');
const composer = popover.locator('[data-task-composer]');
const tasksHeading = popover.locator('[data-tasks-heading]');
const dismissPopover = async () => {
  // Escape belongs to a tooltip while it is open. Move focus and the pointer away from its control.
  await tasksHeading.focus();
  await tasksHeading.hover();
  await win.locator('.tip').waitFor({ state: 'hidden' });
  await tasksHeading.press('Escape');
  await popover.waitFor({ state: 'detached' });
};

step('status bar Notes & tasks opens with both Pinned notes and Project tasks sections');
assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: none open');
await notesBtn.click();
await popover.waitFor();
assert.equal(await popover.getByRole('heading', { name: 'Pinned notes', level: 3 }).count(), 1);
assert.equal(await popover.getByRole('heading', { name: 'Project tasks', level: 3 }).count(), 1);
await dismissPopover();

step('Cmd/Ctrl+K and Publish open Project tasks in the status bar’s Notes & tasks popover without switching the right panel');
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
await composer.fill('Double-check the launch checklist');
await composer.press('Enter');
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: 1 task open'));
await dismissPopover();

// Cmd/Ctrl+K -> Project tasks focuses the Project tasks heading, lists the added task, and keeps Inspector active.
await win.keyboard.press(`${MOD}+k`);
await cmdSearch.waitFor();
await cmdSearch.fill('project tasks');
await eventually(async () => assert.match(await win.locator('[role="option"][aria-selected="true"]').innerText(), /Project tasks/));
await win.keyboard.press('Enter');
await tasksHeading.waitFor();
await eventually(async () => assert.equal(await isFocused(tasksHeading), true, 'Project tasks focuses the tasks heading'));
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector stays active');
assert.equal(await popover.locator('.task-title').first().inputValue(), 'Double-check the launch checklist');

// Completing a task and pressing Undo / Redo from its checkbox works with the popover open.
const focusStayed = () =>
  eventually(async () =>
    assert.equal(
      await popover.evaluate((el) => el.contains(document.activeElement)),
      true,
      'the popover still holds the keyboard after a task changes groups'
    )
  );
const taskCheck = popover.locator('.task-check').first();
await taskCheck.focus();
await win.keyboard.press('Space');
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: none open'));
await focusStayed();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: 1 task open'));
await focusStayed();
await win.keyboard.press(`Shift+${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: none open'));
await focusStayed();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: 1 task open'));
await focusStayed();
await dismissPopover();

// Seed pinned notes so Project tasks sits below the scroll fold, then prove Publish -> View tasks scrolls it into view.
const snap = await win.evaluate(() => window.builder.project.snapshot());
const homePageId = snap.state.site.homePageId;
for (let i = 1; i <= 10; i++) {
  await win.evaluate(
    ([key, pid, n]) => window.builder.notes.add(key, { text: `Pinned feedback note ${n}`, pageId: pid, target: null }),
    [snap.workspaceKey, homePageId, i]
  );
}
await eventually(async () => assert.equal(await notesBtn.getAttribute('aria-label'), 'Notes & tasks: 10 notes · 1 task open'));

// Publish -> Export files -> Before you publish -> View tasks closes Publish and opens the popover scrolled to Project tasks.
await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
await modal.waitFor();
await modal.getByRole('tab', { name: 'Export files' }).click();
await openPublishChecks(modal);
const tasksLine = modal.getByTestId('export-tasks-summary');
await tasksLine.waitFor();
assert.match(await tasksLine.locator('span').first().innerText(), /1 open task is still on your project to-do list\./);
await tasksLine.getByRole('button', { name: 'View tasks' }).click();
await modal.waitFor({ state: 'detached' });
await tasksHeading.waitFor();
await eventually(async () => assert.equal(await isFocused(tasksHeading), true, 'Publish View tasks focuses the tasks heading'));
await eventually(async () => {
  const visible = await popover.evaluate((el) => {
    const scroller = el.querySelector('.notes-combined-scroll');
    const head = el.querySelector('[data-tasks-heading]');
    if (!scroller || !head) return false;
    const sr = scroller.getBoundingClientRect();
    const hr = head.getBoundingClientRect();
    return hr.top >= sr.top - 1 && hr.bottom <= sr.bottom + 1;
  });
  assert.equal(visible, true, 'Project tasks heading is scrolled into the popover viewport');
});
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true', 'Inspector stays active');
await dismissPopover();

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nproject-tasks: all checks passed');
