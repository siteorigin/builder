import type { Catalog } from '../../types';

/** Studio Help's own words, around its articles (documentation/). */
export default {
  title: 'Studio Help',
  topics: 'Topics',
  back: 'Back',
  allTopics: 'All topics',
  // Beside a guide's title on the topics, which opens the whole guide at its start rather than at one of its sections.
  readGuide: 'Read from the start',
  close: 'Close',
  loading: 'Opening Help…',
  retry: 'Try again',
  'search.label': 'Search Help',
  'search.clear': 'Clear search',
  'search.searching': 'Searching Help…',
  'search.count': { one: '{count} section matches.', other: '{count} sections match.' },
  'search.none': 'No section matches “{query}”. Try other words, or clear the search to see every topic.',
  'search.busy': 'Help is busy with other searches. Try again in a moment.',
  'search.failed': 'Help can’t be searched right now. You can still clear the search and read any topic.',
  'english.all': 'This topic hasn’t been translated yet, so it is in English.',
  'english.some': 'Some of this topic hasn’t been translated yet, so those parts are in English.',
  'missing.title': 'This page isn’t in Help',
  'missing.text': 'It may have been moved or removed. Look for it in the list of topics instead.',
  'unavailable.title': 'Help can’t be opened',
  'unavailable.text':
    'The articles that come with SiteOrigin Studio couldn’t be read. If this keeps happening, install SiteOrigin Studio again.',
  // What a section can take the person to (#5812): each opens a place and stops there.
  'action.import.wordpress': 'Open WordPress import',
  'action.welcome.wordpress': 'Show the WordPress import guide',
  'action.history.versions': 'Open Saved versions',
  'blocked.host': 'This is done on the computer that hosts this live session.',
  'blocked.readOnly': 'This project is open read-only, so nothing can be imported into it.',
  'blocked.viewAs': 'Not while you’re viewing the editor as another role. Go back to your own editor first.',
  'blocked.busy': 'Another import is under way in this project. Close Help to see it, and try again once it has finished.',
  'blocked.unsaved': 'The entry you’re writing has a change that couldn’t be saved. Close Help to see the note beside it, then try again.',
  'blocked.dialog': 'Close the other dialog first, then try again.',
  // The Help an assistant's answer was given from (#5815), under the answer: each section opens Help at its heading.
  'sources.label': 'From Studio Help',
  'sources.read': 'Read in Studio Help',
  // The same notes as a section's under an answer, where there is no Help to close first.
  'answer.blocked.busy': 'Another import is under way in this project. Try again once it has finished.',
  'answer.blocked.unsaved': 'The entry you’re writing has a change that couldn’t be saved. See the note beside it, then try again.'
} as const satisfies Catalog;
