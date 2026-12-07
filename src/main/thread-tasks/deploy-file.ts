/**
 * A file of a website about to be handed to a host (#4285): hashed, and searched for the user's secrets, as
 * hosting/deploy-scan.ts does it, off the main process. Its answer carries digests and a verdict, never what it found.
 */
import { deployFileWork, type DeployFileInput, type DeployFileOutput } from '../hosting/deploy-scan';
import type { ThreadTask } from '../thread-protocol';

const deployFile: ThreadTask<DeployFileInput, DeployFileOutput> = (input) => ({ value: deployFileWork(input) });

export default deployFile;
