/** The model IDs used by the editor, recording switch, driver and training exporter. This module
 * is also loaded directly by Node when launching a teacher session, before the editor starts. */
export const LOCAL_STUDENTS = {
  'local-0.8b': 'siteorigin-qwen3.5-0.8b',
  'local-2b': 'siteorigin-qwen3.5-2b'
} as const;

export const STUDENT_MODELS = { siteorigin: 'siteorigin-qwen4-35b-a3b', ...LOCAL_STUDENTS } as const;
export type TeacherTarget = keyof typeof STUDENT_MODELS;
export type LocalStudent = keyof typeof LOCAL_STUDENTS;
export const isLocalStudent = (v: unknown): v is LocalStudent => typeof v === 'string' && Object.hasOwn(LOCAL_STUDENTS, v);
export const TEACHER_TARGETS = Object.keys(STUDENT_MODELS) as TeacherTarget[];
export const isTeacherTarget = (v: unknown): v is TeacherTarget => typeof v === 'string' && Object.hasOwn(STUDENT_MODELS, v);
export const studentModel = (target: TeacherTarget): string => STUDENT_MODELS[target];

/**
 * How Builder's own students take a request, wherever they run on this computer (on-device.ts, the composer's meter):
 * native tool calls, the short instructions their fine-tune needs and the compact tool set (#3862).
 */
export const STUDENT_PROFILE = { toolCalling: 'native', prompt: 'minimal', toolSelection: 'compact' } as const;

export const localStudentName = (target: LocalStudent) => (target === 'local-2b' ? 'Qwen3.5 2B' : 'Qwen3.5 0.8B');
