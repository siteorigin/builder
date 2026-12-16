import type { Page } from 'playwright';

/** Drive the same review as a user attaching a page folder. No files may be left out. */
export async function waitForPageFolder(page: Page, names: readonly string[]) {
  const refused = page.locator('.import-review-row.refuse');
  const confirm = page.getByTestId('import-review-add');
  const error = page.locator('.toast.error');
  let reviewed = false;
  for (const name of names) {
    const chip = page.getByRole('button', { name: `Remove ${name} from the message`, exact: true });
    const stop = chip.or(error).or(refused);
    await (reviewed ? stop : stop.or(confirm)).first().waitFor({ state: 'visible', timeout: 60_000 });
    if (await refused.first().isVisible()) throw new Error('Studio could not import every picture in the page folder.');
    if (await error.first().isVisible()) throw new Error('Studio reported an error while attaching the page folder.');
    if (!reviewed && (await confirm.isVisible())) {
      // Keep Studio's default choices, including conversions required by the picture format.
      await confirm.click();
      reviewed = true;
      await stop.first().waitFor({ state: 'visible', timeout: 60_000 });
    }
    if (!(await chip.isVisible())) throw new Error('Studio did not attach all the page materials.');
  }
}
