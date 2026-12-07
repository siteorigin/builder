import type english from '../en/app';
import type { Translation } from '../../types';

/** What the app says about the screen it shows, in Simplified Chinese. */
export default {
  'opening.named': '正在打开 {name}…',
  'opening.finding': '正在查找 {name}…',
  'opening.unnamed': '正在打开项目…'
} satisfies Translation<typeof english>;
