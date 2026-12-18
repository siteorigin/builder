import { compileHelp } from '@shared/help-docs/bundle';
import { readHelpCorpus } from '@shared/help-docs/corpus';

// Exercise the same links and competing search results as the installed manual.
// A list containing just the article under test omits its linked sections.
const english = import.meta.glob<string>('../../../documentation/en/**/*.md', { query: '?raw', import: 'default', eager: true });
const corpus = readHelpCorpus(
  Object.entries(english).map(([path, source]) => ({ path: path.slice('../../../documentation/'.length), source }))
);
if (corpus.problems.length) throw new Error(`The articles have problems: ${JSON.stringify(corpus.problems)}`);
export const HELP = compileHelp(corpus);
