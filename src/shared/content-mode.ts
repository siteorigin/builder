/**
 * Content mode (#2403), as the editor and the main process both read it: whether a project's manifest has it on, and
 * what a refusal adds. What it lets through is pipeline/content-mode.ts's to decide.
 */
import type { ProjectManifest } from './types';

/** Whether a project is in Content mode. */
export const contentModeOn = (state: { manifest: Pick<ProjectManifest, 'editingMode'> } | null | undefined): boolean =>
  state?.manifest.editingMode === 'content';

/** What a refusal adds, so the author knows how to make the change anyway. */
export const CONTENT_MODE_UNLOCK = 'Content mode protects the site’s design: unlock design editing to change it.';
