import type { LocalStudent } from './ai-students';

/** Leave a full reply after the page, component and layout results for a new section.
 * Both native runners announce this limit before accepting their first prompt. */
export const EDITOR_CONTEXT = 24_576;
export const EDITOR_OUTPUT = 1_024;

/** Editor downloads are independent of the Welcome assistant, dictation and compatible servers. */
export type EditorModelPlatform = 'darwin-arm64' | 'win32-x64' | 'linux-x64';
export type EditorBackend = 'mlx' | 'vulkan' | 'cpu';
export type EditorModelPhase =
  'available' | 'update' | 'downloading' | 'paused' | 'verifying' | 'installed' | 'loading' | 'ready' | 'error';

export interface EditorModelInfo {
  target: LocalStudent;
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
  models: EditorModelInfo[];
  active: LocalStudent | null;
  unavailable?: string;
}

export type EditorModelAction = 'download' | 'pause' | 'reload' | 'unload' | 'remove';
