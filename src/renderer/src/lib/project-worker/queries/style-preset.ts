import type { PresetPlan } from '@engine/style-preset';
import type { PresetStyles } from '@shared/style-preset';
import { projectQuery } from '../protocol';

/**
 * What applying saved styles would do to the project (panels/PersonalStyles.tsx, #5312), worked out by the project
 * worker: a site with many styles can take a while, and the review is never the editor's thread's to wait on.
 */
export const reviewStylePreset = projectQuery<{ styles: PresetStyles }, PresetPlan>('style-preset');
