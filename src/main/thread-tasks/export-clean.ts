/**
 * A photo, video, recording or built file of a website being exported (#4284), cleaned of its private metadata as
 * export-clean.ts does it, off the main process. Its answer carries the cleaned bytes only when the file is to be
 * written, moved back rather than copied.
 */
import { exportCleanWork, type ExportCleanInput, type ExportCleanOutput } from '../export-clean';
import type { ThreadTask } from '../thread-protocol';

const exportClean: ThreadTask<ExportCleanInput, ExportCleanOutput> = (input) => exportCleanWork(input);

export default exportClean;
