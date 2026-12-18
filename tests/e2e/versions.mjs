// Saved versions (#260): an author saves a named version from the project menu, changes the site, reviews what
// restoring the version would change, and restores it. The work it replaced is kept as a version of its own, and the
// notification's Undo takes the restore back in one step. The list survives closing and reopening the project, and
// a version is deleted only after the author confirms.
//
// It runs twice (#1153): with the default store, which never makes a Git repository, and with Git snapshots on in
// Settings, where every version is a commit in the project's .siteorigin/versions.git/, a restore also saves the site as
// it left it on top of that history (#1155), and versions saved that way are still restored once the setting is turned
// off again.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

for (const mode of ['default', 'git']) await run(mode);
console.log('\nversions: passed');

/** The whole scenario, in a fresh profile and project: `mode` 'git' with Git snapshots on. */
async function run(mode) {
  const inGit = mode === 'git';
  const { WORK, cleanup } = scratch(`versions-${mode}`);
  const { app, win, errors } = await launch(WORK);
  try {
    if (inGit) {
      step('[git] turn on Git snapshots in Settings: the built-in Git is ready at once');
      // Through the switch, so the editor knows it as main does (#4218).
      await win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }).click();
      const settings = win.getByRole('dialog', { name: 'App settings' });
      await settings.getByRole('switch', { name: 'Git snapshots' }).click();
      await eventually(async () => assert.equal((await win.evaluate(() => window.builder.app.getSettings())).gitSnapshots, true));
      await win.keyboard.press('Escape');
      await settings.waitFor({ state: 'detached' });
      const runtime = await win.evaluate(() => window.builder.app.gitRuntime());
      assert.equal(runtime.bundled.ready, true, `the built-in Git starts: ${runtime.bundled.reason ?? ''}`);
      assert.ok(['present', 'missing', 'unusable'].includes(runtime.system.status), 'the computer’s own Git is looked for');
    }
    await createProject(win, { name: 'Version Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
    const versionsGit = async () =>
      existsSync(join((await win.evaluate(() => window.builder.project.snapshot())).dir, '.siteorigin', 'versions.git'));

    const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
    const apply = (operations, label) =>
      win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
    const versionNames = async () => (await snapshot()).versions.list.map((v) => [v.name, v.auto]);
    const history = win.getByRole('dialog', { name: 'History' });
    const projectMenu = async (item) => {
      await win.locator('.toolbar-project').click();
      await win.locator('[role="menu"]').waitFor();
      await win.locator('[role="menu"] [role^="menuitem"]', { hasText: item }).click();
    };

    step(`[${mode}] a new project starts with its starting version (#1156)`);
    await eventually(async () => assert.deepEqual(await versionNames(), [['Starting version', true]]));
    assert.equal(
      await versionsGit(),
      inGit,
      inGit ? 'the starting version is in the project’s Git repository' : 'no Git repository is made with the setting off'
    );

    step(`[${mode}] add a post, which the version will hold (#5897)`);
    {
      const r = await win.evaluate(
        (ops) => window.builder.project.apply({ operations: ops }, { label: 'Add a post' }),
        [
          { type: 'collection.create', collectionId: 'posts' },
          {
            type: 'entry.create',
            collectionId: 'posts',
            entryId: 'en_chairpost',
            title: 'Start with the chair',
            publishedAt: '2026-11-01',
            body: ['The earlier ending.']
          }
        ]
      );
      assert.ok(r.ok, `the post is added: ${r.message ?? ''}`);
    }

    step(`[${mode}] save a version from the project menu`);
    const started = Date.now();
    await projectMenu('Save version…');
    const name = history.getByRole('textbox', { name: 'Version name' });
    await name.waitFor();
    await eventually(async () =>
      assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Version name', 'the name field has focus')
    );
    await win.keyboard.type('Approved by client');
    await win.keyboard.press('Enter');
    await eventually(async () =>
      assert.deepEqual(await versionNames(), [
        ['Approved by client', false],
        ['Starting version', true]
      ])
    );
    const savedAt = Date.parse((await snapshot()).versions.list[0].time);
    assert.ok(savedAt >= started - 1000 && savedAt <= Date.now(), 'it records when it was saved');
    const row = history.locator('.versions-list li', { hasText: 'Approved by client' });
    await row.waitFor();
    assert.match(await row.innerText(), /Today, \d{1,2}:\d{2}/, 'the row says when it was saved, the day included');
    assert.equal(await name.inputValue(), '', 'the name field is cleared for the next version');
    assert.equal(
      await versionsGit(),
      inGit,
      inGit ? 'the version is in the project’s Git repository' : 'no Git repository is made with the setting off'
    );
    assert.equal((await snapshot()).versions.list[0].bytes === null, inGit, 'a version in Git frees nothing when deleted');
    const gitNote = history.getByTestId('versions-git');
    if (inGit) {
      await eventually(async () => assert.match(await gitNote.innerText(), /Git snapshots is on.*not the project’s \.git/));
      await eventually(async () => assert.match(await row.innerText(), /In Git/, 'the row says it is in Git'));
    } else assert.doesNotMatch(await history.innerText(), /\bGit\b/, 'nothing of Git with the setting off (#1153)');

    step(`[${mode}] change the site, then review what restoring the version changes`);
    const approved = (await snapshot()).state.site.name;
    assert.ok((await apply([{ type: 'site.update', name: 'Redesign' }], 'Rename site')).ok);
    assert.ok((await apply([{ type: 'page.create', title: 'Experiments' }], 'Add page')).ok);
    assert.ok(
      (
        await apply(
          [
            {
              type: 'entry.update',
              collectionId: 'posts',
              entryId: 'en_chairpost',
              title: 'Start with the sofa',
              body: ['A later ending.']
            }
          ],
          'Rewrite post'
        )
      ).ok
    );
    const view = history.getByTestId('version-view');
    const footer = win.locator('.modal-foot');
    /** The saved page the view shows has mounted in its frame: its header, its main content, and a title naming it. */
    const viewed = async (page) => {
      // Its title goes on to say how wide it is laid out (#5730).
      const title = `“${page}” as saved in “Approved by client”, `;
      await view.locator(`.version-view-frame[data-state="ready"] iframe[title^=${JSON.stringify(title)}]`).waitFor({ timeout: 60_000 });
      const inside = view.frameLocator('.version-view-frame iframe');
      await inside.locator('main#main').waitFor();
      assert.ok((await inside.locator('main#main').innerText()).trim().length > 0, 'the saved page’s content is shown');
      // The header as it was saved: the site's name then, not the one it has now.
      const header = await inside.locator('header').first().innerText();
      assert.ok(header.includes(approved) && !header.includes('Redesign'), `the header it was saved with: ${header}`);
    };

    step(`[${mode}] look at the version’s pages as they were saved, from its row and from its review (#4062)`);
    const unlooked = await snapshot();
    await row.getByRole('button', { name: 'View “Approved by client” as it was saved' }).click();
    await viewed('Home');
    assert.match(await view.innerText(), /These are this version’s pages as it saved them, not as they are now/);
    const pages = await view.getByRole('combobox', { name: 'Page' }).locator('option').allTextContents();
    assert.ok(pages.length > 1 && pages[0] === 'Home (/)', `its pages, Home first: ${pages.join(', ')}`);
    assert.ok(!pages.some((p) => p.startsWith('Experiments')), 'the page added since isn’t one of its pages');
    const about = pages.find((p) => p !== 'Home (/)');
    await view.getByRole('combobox', { name: 'Page' }).selectOption({ label: about });
    await viewed(about.replace(/ \(.*\)$/, ''));
    // The same page at a phone's width and a desktop's: the saved header swaps its links for its menu (#6986).
    const canvasAt = await win
      .getByRole('radiogroup', { name: 'Preview width', includeHidden: true })
      .locator('[aria-checked="true"]')
      .getAttribute('aria-label');
    const savedNav = view.frameLocator('.version-view-frame iframe').locator('header').first();
    for (const [size, width] of [
      ['Phone', 390],
      ['Desktop', 1280]
    ]) {
      await view.getByRole('radiogroup', { name: 'Page width' }).getByRole('radio', { name: size, exact: true }).click();
      await viewed(about.replace(/ \(.*\)$/, ''));
      await eventually(async () => {
        assert.equal(await savedNav.evaluate(() => innerWidth), width);
        assert.equal(await savedNav.locator('button[aria-expanded]').first().isVisible(), size === 'Phone', `the menu button at ${size}`);
      });
    }
    assert.equal(
      await win
        .getByRole('radiogroup', { name: 'Preview width', includeHidden: true })
        .locator('[aria-checked="true"]')
        .getAttribute('aria-label'),
      canvasAt,
      'the canvas keeps its own width'
    );
    await footer.getByRole('button', { name: 'All saved versions' }).click();
    await row.waitFor();
    const looked = await snapshot();
    assert.equal(looked.state.site.name, 'Redesign', 'looking changes nothing');
    assert.equal(looked.revision, unlooked.revision, 'looking makes no revision');
    assert.deepEqual(
      looked.history.entries.map((e) => e.id),
      unlooked.history.entries.map((e) => e.id),
      'nor a step in History'
    );
    assert.deepEqual(looked.versions.list, unlooked.versions.list, 'nor a version');
    await row.getByRole('button', { name: 'Restore “Approved by client”…' }).click();
    const review = history.getByTestId('version-review');
    await eventually(async () => {
      const text = await review.innerText();
      assert.match(text, /Removes\n1 page\nExperiments\n/);
      assert.match(text, /Changes site settings/);
    });
    await footer.getByRole('button', { name: 'View pages' }).click();
    await viewed('Home');
    await footer.getByRole('button', { name: 'Back to review' }).click();
    await eventually(async () => assert.match(await review.innerText(), /Removes\n1 page\nExperiments\n/));
    assert.equal((await snapshot()).state.site.name, 'Redesign', 'reviewing changes nothing');

    step(`[${mode}] read the post as the version has it from its row in the review, and go back to the review (#5897)`);
    const reviewing = await snapshot();
    const viewPost = review.getByRole('button', { name: 'View entry “Start with the chair” as saved' });
    await viewPost.click();
    await viewed('Start with the chair');
    const post = await view.frameLocator('.version-view-frame iframe').locator('main#main').innerText();
    assert.ok(post.includes('The earlier ending.') && !post.includes('A later ending.'), `the post as it was saved: ${post}`);
    assert.equal(
      await view.getByRole('combobox', { name: 'Page' }).locator('option:checked').textContent(),
      'Start with the chair (/blog/start-with-the-chair/)',
      'the post is the one chosen'
    );
    await footer.getByRole('button', { name: 'Back to review' }).click();
    await eventually(async () =>
      assert.equal(
        await win.evaluate(() => document.activeElement?.getAttribute('aria-label')),
        'View entry “Start with the chair” as saved',
        'focus is back on the post’s View'
      )
    );
    assert.match(await review.innerText(), /Removes\n1 page\nExperiments\n/);
    const read = await snapshot();
    assert.equal(read.revision, reviewing.revision, 'reading the post makes no revision');
    assert.equal(read.state.collections.posts.entries.en_chairpost.title, 'Start with the sofa', 'nor changes the post');
    assert.deepEqual(errors, [], 'no page errors while looking');

    step(`[${mode}] restore it: the replaced work is kept, and Undo takes the restore back`);
    await history.getByTestId('restore-version').click();
    await history.waitFor({ state: 'detached' });
    await eventually(async () => {
      const s = await snapshot();
      assert.equal(s.state.site.name, approved);
      assert.ok(!Object.values(s.state.pages).some((p) => p.title === 'Experiments'), 'the page added since is gone');
    });
    assert.deepEqual(await versionNames(), [
      ...(inGit ? [['Restored “Approved by client”', true]] : []),
      ['Before restoring “Approved by client”', true],
      ['Approved by client', false],
      ['Starting version', true]
    ]);
    const notice = win.locator('.toast', { hasText: 'Restored “Approved by client”' });
    await notice.waitFor();
    assert.match(await notice.innerText(), /kept in Saved versions/);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await eventually(async () => {
      const s = await snapshot();
      assert.equal(s.state.site.name, 'Redesign');
      assert.ok(
        Object.values(s.state.pages).some((p) => p.title === 'Experiments'),
        'the page is back'
      );
    });

    step(`[${mode}] the versions are still there after closing and reopening the project`);
    const { dir, versions: before } = await snapshot();
    await win.evaluate(() => window.builder.projects.close());
    await win.waitForSelector('.welcome');
    const reopened = await win.evaluate((d) => window.builder.projects.open(d), dir);
    assert.equal(reopened.ok, true, `the project opens: ${reopened.message ?? ''}`);
    await win.waitForSelector('.editor');
    await eventually(async () =>
      assert.deepEqual((await snapshot()).versions, before, 'the same versions, saved at the same times, holding as much')
    );

    step(`[${mode}] delete a version once the author confirms`);
    await projectMenu('Version history…');
    // It lands on the saved versions, not the undo list (#4217).
    assert.equal(await history.getByRole('tab', { name: 'Saved versions' }).getAttribute('aria-selected'), 'true');
    if (inGit)
      await history
        .locator('.versions-list li', { hasText: 'Restored “Approved by client”' })
        .getByText(/^Saved automatically after a restore/)
        .waitFor();
    await history.getByRole('button', { name: 'Delete “Approved by client”' }).click();
    const confirm = win.getByRole('dialog', { name: 'Delete saved version?' });
    await confirm.waitFor();
    if (inGit)
      assert.match(
        await confirm.innerText(),
        /Its snapshot stays in the project’s version history/,
        'deleting a version in Git says its snapshot stays'
      );
    else assert.doesNotMatch(await confirm.innerText(), /version history/, 'deleting a plain version says nothing of history');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await confirm.waitFor({ state: 'detached' });
    assert.equal((await versionNames()).length, inGit ? 4 : 3, 'cancelling keeps it');
    await history.getByRole('button', { name: 'Delete “Approved by client”' }).click();
    await confirm.getByRole('button', { name: 'Delete version' }).click();
    await eventually(async () =>
      assert.deepEqual(await versionNames(), [
        ...(inGit ? [['Restored “Approved by client”', true]] : []),
        ['Before restoring “Approved by client”', true],
        ['Starting version', true]
      ])
    );
    await history
      .locator('.versions-list li', { hasText: 'Approved by client' })
      .filter({ hasNotText: 'Before restoring' })
      .filter({ hasNotText: 'Restored' })
      .waitFor({ state: 'detached' });
    assert.ok(await history.isVisible(), 'History stays open after deleting');
    assert.match(await win.locator('.toast', { hasText: 'Deleted “Approved by client”' }).innerText(), /Deleted/);

    if (inGit) {
      step('[git] turn Git snapshots off: the version in Git is still reviewed and restored');
      await gitNote.getByRole('button', { name: 'Git snapshots setting' }).click();
      const settings = win.getByRole('dialog', { name: 'App settings' });
      const toggle = settings.getByRole('switch', { name: 'Git snapshots' });
      await eventually(async () =>
        assert.ok(await toggle.evaluate((el) => el === document.activeElement), 'the note leads to the switch, with focus on it')
      );
      await toggle.click();
      await eventually(async () => assert.equal((await win.evaluate(() => window.builder.app.getSettings())).gitSnapshots, false));
      await win.keyboard.press('Escape');
      await settings.waitFor({ state: 'detached' });
      await projectMenu('Version history…');
      await history.getByRole('tab', { name: 'Saved versions' }).click();
      await eventually(async () => assert.match(await gitNote.innerText(), /Git snapshots is off/, 'versions still in Git are spoken of'));
      assert.ok((await apply([{ type: 'site.update', name: 'Third' }], 'Rename again')).ok);
      await history.getByRole('button', { name: 'Restore “Before restoring “Approved by client””…' }).click();
      await eventually(async () => assert.match(await review.innerText(), /Changes site settings/));
      await history.getByTestId('restore-version').click();
      await history.waitFor({ state: 'detached' });
      await eventually(async () => assert.equal((await snapshot()).state.site.name, 'Redesign'));
      const [backup] = (await snapshot()).versions.list;
      assert.equal(backup.name, 'Before restoring “Before restoring “Approved by client””', 'the work the restore replaced is saved');
      assert.equal(backup.auto, true);
      assert.notEqual(backup.bytes, null, 'with Git snapshots off, it is saved in the plain store');
    } else {
      step('[default] Set up backups goes straight to the folder choice, with no link back to the same settings');
      await history.getByRole('button', { name: 'Set up backups…' }).click();
      const settings = win.locator('#project-backups-row');
      await settings.getByRole('button', { name: 'Choose folder…' }).waitFor();
      await eventually(async () =>
        assert.ok(await settings.locator('#project-backup-choose').evaluate((el) => el === document.activeElement))
      );
      assert.equal(await settings.getByRole('button', { name: /Set up backups|Backup settings/ }).count(), 0);
    }

    assert.deepEqual(errors, [], 'no uncaught errors in the editor');
  } finally {
    await app.close();
    cleanup();
  }
}
