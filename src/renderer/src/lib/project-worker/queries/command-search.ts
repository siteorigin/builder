import type { CommandSearchInput, CommandSearchResult } from '../../command-search';
import { projectQuery } from '../protocol';

/** What the command menu finds of the site's content for a search (#4298): see lib/command-search.ts. */
export const commandSearch = projectQuery<CommandSearchInput, CommandSearchResult>('command-search');
