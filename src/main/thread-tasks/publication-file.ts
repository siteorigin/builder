/**
 * A file of a Git publication (#4288): its blob named as Git names it, and its text searched for the user's secrets and
 * for credentials, as publication-scan.ts does it, off the main process. Its answer carries the name and a verdict,
 * never what it found.
 */
import { publicationFileWork, type PublicationFileInput, type PublicationFileOutput } from '../publication-scan';
import type { ThreadTask } from '../thread-protocol';

const publicationFile: ThreadTask<PublicationFileInput, PublicationFileOutput> = (input) => ({ value: publicationFileWork(input) });

export default publicationFile;
