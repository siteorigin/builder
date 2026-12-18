import { createHash } from 'node:crypto';
import type { LocalStudent } from '@shared/ai-students';
import { EDITOR_PRECISIONS, type EditorModelPlatform, type EditorPrecision, type EditorBuffers } from '@shared/editor-models';
import { QWEN35_TOKENIZER_SHA256 } from './qwen35-tokenizer';
import release from './release.json';

export const MODEL_ORIGIN = 'https://siteorigin-studio-models.siteorigin.workers.dev';

export interface Artifact {
  name: string;
  bytes: number;
  sha256: string;
  parts?: string[];
}

export interface EditorPlan {
  target: LocalStudent;
  precision: EditorPrecision;
  buffers: EditorBuffers;
  version: string;
  pin: string;
  platform: EditorModelPlatform;
  files: Artifact[];
  block: number;
  bytes: number;
  executable: string;
  sectionEdits: boolean;
  sectionInserts: boolean;
  pageEvidence: boolean;
}

/** Distinct download directories. Switching quality never deletes another install. */
export function editorInstallKey(target: LocalStudent, precision: EditorPrecision) {
  return precision === 'q6' ? target : `${target}-${precision}`;
}

type Weights = { mlx?: Artifact[]; gguf?: Artifact[] };
function variants(target: LocalStudent): Partial<Record<EditorPrecision, Weights>> {
  return release.targets[target].variants;
}

export function editorPrecisions(platform: EditorModelPlatform, target: LocalStudent) {
  const available = variants(target);
  const backend = platform === 'darwin-arm64' ? 'mlx' : 'gguf';
  if (!available.q6?.[backend]) throw new Error('Missing standard on-device download.');
  return EDITOR_PRECISIONS.filter((precision) => !!available[precision]?.[backend]);
}

/** Only the copy shipped in Studio defines what to install. Neither the network
 * nor a renderer can choose an executable, a path, a URL or an expected digest. */
export function editorPlan(
  platform: EditorModelPlatform,
  target: LocalStudent,
  precision: EditorPrecision = 'q6',
  buffers: EditorBuffers = 'balanced'
): EditorPlan {
  const model = release.targets[target];
  const apple = platform === 'darwin-arm64';
  const executable = apple ? 'studio-mlx' : platform === 'win32-x64' ? 'studio-gguf.exe' : 'studio-gguf';
  const weights = variants(target)[precision]?.[apple ? 'mlx' : 'gguf'];
  if (!weights) throw new Error('Unavailable on-device model quality.');
  const files: Artifact[] = [...release.shared, ...release.engines[platform], ...weights];
  const { block } = release;
  const names = new Set(files.map((f) => f.name));
  if (
    !names.has(executable) ||
    !names.has(apple ? 'model.safetensors' : 'model.gguf') ||
    (apple && !names.has('config.json')) ||
    !names.has('NOTICES.txt') ||
    names.size !== files.length ||
    !files.some((f) => f.name === 'tokenizer.json' && f.sha256 === QWEN35_TOKENIZER_SHA256)
  )
    throw new Error('Invalid on-device model release.');
  for (const file of files) {
    if (
      !/^[a-z0-9][a-z0-9._-]*$/iu.test(file.name) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes <= 0 ||
      (file.parts?.length ?? 1) !== Math.ceil(file.bytes / block) ||
      ![file.sha256, ...(file.parts ?? [])].every((s) => /^[a-f0-9]{64}$/u.test(s))
    )
      throw new Error('Invalid on-device model file.');
  }
  const { version, sectionEdits, pageEvidence } = model;
  const sectionInserts = 'sectionInserts' in model && model.sectionInserts === true;
  if (sectionInserts && !sectionEdits) throw new Error('Section insertion needs the section editing profile.');
  const pin = createHash('sha256')
    .update(JSON.stringify({ version, sectionEdits, pageEvidence, ...(sectionInserts ? { sectionInserts } : {}), files }))
    .digest('hex')
    .slice(0, 24);
  return {
    target,
    precision,
    buffers,
    version,
    pin,
    platform,
    files,
    block,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
    executable,
    sectionEdits,
    sectionInserts,
    pageEvidence
  };
}

export function editorPlatform(os: string, arch: string, system: string, glibc?: string): EditorModelPlatform | null {
  if (os === 'darwin' && arch === 'arm64' && Number(system.split('.')[0]) >= 14) return 'darwin-arm64';
  if (os === 'win32' && arch === 'x64') return 'win32-x64';
  if (os === 'linux' && arch === 'x64' && glibc) {
    const [major, minor] = glibc.split('.').map(Number);
    if (major > 2 || (major === 2 && minor >= 34)) return 'linux-x64';
  }
  return null;
}
