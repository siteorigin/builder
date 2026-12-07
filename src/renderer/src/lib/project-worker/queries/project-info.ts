import { projectQuery } from '../protocol';

/** What the project worker says of the project as a whole: what it holds, and the theme it is read with. */
export interface ProjectInfo {
  /** The site's name. */
  name: string;
  pages: number;
  components: number;
  /** Entries across every collection. */
  entries: number;
  /** The theme the project uses, and the version of it the worker has loaded (null when it has none of that ID). */
  theme: { id: string; loaded: string | null };
}

/**
 * The project worker's simplest question: what the copy it holds amounts to. The worker's own tests ask it to see the
 * copy keep up with the editor's; any surface may ask it.
 */
export const projectInfo = projectQuery<void, ProjectInfo>('project-info');
