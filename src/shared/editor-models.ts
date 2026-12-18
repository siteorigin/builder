import type { LocalStudent } from './ai-students';

/** Leave a full reply after the page, component and layout results for a new section.
 * Both native runners announce this limit before accepting their first prompt. */
export const EDITOR_CONTEXT = 24_576;
export const EDITOR_OUTPUT = 1_024;

/** Editor downloads are independent of the Welcome assistant, dictation and compatible servers. */
export type EditorModelPlatform = 'darwin-arm64' | 'win32-x64' | 'linux-x64';
/** Only shipped variants can be installed. A different working buffer uses the same files. */
export const EDITOR_PRECISIONS = ['q6', 'q4', 'q5', 'q8'] as const;
export type EditorPrecision = (typeof EDITOR_PRECISIONS)[number];
export const EDITOR_PERFORMANCE = ['auto', 'compact', 'balanced', 'fast'] as const;
export type EditorPerformance = (typeof EDITOR_PERFORMANCE)[number];
export type EditorBuffers = Exclude<EditorPerformance, 'auto'>;

/** A planning target in GiB. Zero leaves the recommendation to Studio. */
export const EDITOR_MEMORY_TARGETS = [0, 2, 3, 4, 5, 6, 8] as const;
export type EditorMemoryTarget = (typeof EDITOR_MEMORY_TARGETS)[number];
export function isEditorMemoryTarget(v: unknown): v is EditorMemoryTarget {
  return EDITOR_MEMORY_TARGETS.some((size) => size === v);
}

export function isEditorPrecision(v: unknown): v is EditorPrecision {
  return EDITOR_PRECISIONS.some((p) => p === v);
}
export function isEditorPerformance(v: unknown): v is EditorPerformance {
  return EDITOR_PERFORMANCE.some((p) => p === v);
}

export type EditorBackend = 'mlx' | 'vulkan' | 'cpu';
export type EditorModelPhase =
  'available' | 'update' | 'downloading' | 'paused' | 'verifying' | 'installed' | 'loading' | 'ready' | 'error';

export interface EditorModelInfo {
  target: LocalStudent;
  precision: EditorPrecision;
  /** Estimated working memory for this helper and its weights, excluding Studio. */
  memoryBytes: number;
  version: string;
  bytes: number;
  received: number;
  phase: EditorModelPhase;
  /** Last successfully tested engine for this installation in the current app session. */
  backend?: EditorBackend;
  /** A ready chat can be on standby, with no model in memory. */
  inMemory?: boolean;
  /** A startup failure can be retried without a network request. */
  canReload?: boolean;
  error?: string;
}

export interface EditorMemory {
  /** Physical or process limit, and currently available memory, in bytes. */
  total: number;
  available: number;
}

export interface EditorModelStatus {
  sequence: number;
  platform: EditorModelPlatform | null;
  /** Available even when offline. Download permission is checked only on an explicit download. */
  downloads: boolean;
  memory: EditorMemory;
  recommended: LocalStudent | null;
  recommendedPrecision: EditorPrecision;
  performance: EditorPerformance;
  memoryTarget: EditorMemoryTarget;
  resolvedPerformance: EditorBuffers;
  activePrecision: EditorPrecision | null;
  models: EditorModelInfo[];
  active: LocalStudent | null;
  unavailable?: string;
}

export type EditorModelAction = 'download' | 'pause' | 'reload' | 'unload' | 'remove';
