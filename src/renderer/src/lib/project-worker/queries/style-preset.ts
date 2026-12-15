import type { PresetPlan, PresetUpdates } from '@engine/style-preset';
import type { PresetStyles } from '@shared/style-preset';
import { projectQuery } from '../protocol';

/**
 * What applying saved styles would do to the project (panels/PersonalStyles.tsx, #5312), worked out by the project
 * worker: a site with many styles can take a while, and the review is never the editor's thread's to wait on. `update`:
 * the site's styles the author chose to have a tokens file update (#5915).
 */
export const reviewStylePreset = projectQuery<{ styles: PresetStyles; update?: PresetUpdates }, PresetPlan>('style-preset');
