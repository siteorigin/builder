/** Run the editor's own adapter with a developer-supplied checkpoint. Load it once per suite. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deviceAdapter, type LoadedStudent } from '@agent/on-device';
import { studentModel } from '@shared/ai-students';
import { runSuite, type EvalCase, type RunOptions } from './harness';

/** The same generation interface as the app. The CLI also owns releasing the weights at the end. */
export type EvaluationStudent = LoadedStudent & { dispose?(): void | Promise<void> };

export async function runDeviceSuite(file: string, cases: EvalCase[], onCase: RunOptions['onCase']) {
  // Only an explicit local CLI argument selects executable code. Never load a module from a project or a URL.
  const loader = await import(pathToFileURL(resolve(file)).href);
  if (typeof loader.loadStudent !== 'function') throw new Error('--device-loader must export loadStudent().');
  const student: EvaluationStudent = await loader.loadStudent();
  const lifetime = new AbortController();
  try {
    if (typeof student?.generate !== 'function') throw new Error('loadStudent() must return a student with generate().');
    const adapter = deviceAdapter(student, lifetime.signal);
    return await runSuite(
      cases,
      {
        adapterName: 'on-device',
        provider: 'local',
        model: studentModel(student.target),
        onDevice: student.target,
        adapter: () => adapter,
        onCase
      },
      adapter.capabilities()
    );
  } finally {
    lifetime.abort();
    await student?.dispose?.();
  }
}
