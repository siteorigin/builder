/**
 * The coordinators a Controller delegates its work to (src/main/controller/, #3716), for tests that stand in for or
 * watch a part of that work: the preview's start, the watches on the project's folder, and so on.
 */
import type { Controller } from '../../src/main/controller';

export type ControllerPart =
  | 'snapshots'
  | 'notes'
  | 'lifecycle'
  | 'creation'
  | 'opener'
  | 'runtime'
  | 'earlyStarts'
  | 'previewStage'
  | 'pagePreviews'
  | 'tools'
  | 'external'
  | 'editing'
  | 'assets'
  | 'library'
  | 'posts'
  | 'sources'
  | 'exports'
  | 'code'
  | 'media'
  | 'hosting';

/** Coordinator `name` of `c`, as `T`: the members the test reaches, private ones among them. */
export function partOf<T extends object = Record<string, unknown>>(c: Controller, name: ControllerPart): T {
  return (c as unknown as Record<ControllerPart, T>)[name];
}
