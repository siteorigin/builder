import type english from '../en/app';
import type { Translation } from '../../types';

/** What the app says about the screen it shows, in Traditional Chinese. */
export default {
  'opening.named': '正在開啟 {name}…',
  'opening.finding': '正在尋找 {name}…',
  'opening.unnamed': '正在開啟專案…'
} satisfies Translation<typeof english>;
