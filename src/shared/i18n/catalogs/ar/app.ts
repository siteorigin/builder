import type english from '../en/app';
import type { Translation } from '../../types';

/** What the app says about the screen it shows, in Arabic. */
export default {
  'opening.named': 'جارٍ فتح {name}…',
  'opening.finding': 'جارٍ البحث عن {name}…',
  'opening.unnamed': 'جارٍ فتح مشروع…'
} satisfies Translation<typeof english>;
