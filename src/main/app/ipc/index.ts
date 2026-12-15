/**
 * Every request the editor makes of the main process (src/shared/ipc-contract.ts), registered once at launch.
 */
import { whenPrepared } from '../../ipc-handle';
import { projectAssistant } from '../assistant';
import { handle } from './handle';
import { registerAppRequests } from './app';
import { registerProjectRequests, registerLiveRequests } from './projects';
import { registerEditingRequests } from './editing';
import { registerAssetRequests, registerImportRequests } from './imports';
import { registerServiceRequests, registerExportRequests, registerPublishingRequests } from './publishing';
import { registerVersionRequests } from './versions';
import { registerCodeRequests } from './code';
import { registerConversations } from './conversations';
import { registerAssistantTools, registerProviderRequests } from './ai';
import { registerEditorEvents } from './events';

export function registerIpc() {
  registerAppRequests();
  registerProjectRequests();
  registerLiveRequests();
  registerEditingRequests();
  registerAssetRequests();
  registerImportRequests();
  registerServiceRequests();
  registerExportRequests();
  registerPublishingRequests();
  registerVersionRequests();
  registerCodeRequests();
  registerProviderRequests();
  registerConversations(whenPrepared(handle, projectAssistant.prepare));
  registerAssistantTools();
  registerEditorEvents();
}
