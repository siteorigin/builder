/**
 * How the editor's workers are built and served (#4277). Each is a module of the editor's own, built into a folder of
 * the editor's scripts kept for workers, so the built editor's origin (app://editor) can send each the editor's content
 * security policy (main/editor-security.ts): a worker's policy is the one its own script comes with, not its page's.
 * The renderer build (electron.vite.config.ts) and the tests that build the editor's worker both take their options
 * from here, so a test builds it as the app does.
 */

/** The built editor's folder of worker scripts, under its root. */
export const EDITOR_WORKERS_DIR = 'assets/workers';

/** Whether `path`, a file of the built editor, is one of its worker scripts. */
export const isEditorWorkerScript = (path: string): boolean => /(^|[\\/])assets[\\/]workers[\\/][^\\/]+\.js$/i.test(path);

/**
 * The renderer build's `worker` options, with the plugins its workers are built with: module workers, written as the
 * editor's own scripts are (one byte a character, every function keeping its name), into the workers' folder.
 */
export function editorWorkerBuild<Plugin>(plugins: () => Plugin[]) {
  return {
    format: 'es' as const,
    plugins,
    rolldownOptions: {
      output: {
        charset: 'ascii' as const,
        keepNames: true,
        entryFileNames: `${EDITOR_WORKERS_DIR}/[name]-[hash].js`,
        chunkFileNames: `${EDITOR_WORKERS_DIR}/[name]-[hash].js`
      }
    }
  };
}
