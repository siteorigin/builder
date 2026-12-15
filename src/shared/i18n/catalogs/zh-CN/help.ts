import type english from '../en/help';
import type { Translation } from '../../types';

/** Studio Help’s own words, in Simplified Chinese. */
export default {
  title: 'Studio 帮助',
  topics: '主题',
  back: '返回',
  allTopics: '所有主题',
  readGuide: '从头阅读',
  close: '关闭',
  loading: '正在打开帮助…',
  retry: '重试',
  'search.label': '搜索帮助',
  'search.clear': '清除搜索',
  'search.searching': '正在搜索帮助…',
  'search.count': { other: '有 {count} 个章节匹配。' },
  'search.none': '没有与“{query}”匹配的章节。请换个词，或清除搜索以查看所有主题。',
  'search.busy': '帮助正忙于其他搜索，请稍后重试。',
  'search.failed': '目前无法搜索帮助。你仍可以清除搜索并阅读任何主题。',
  'english.all': '此主题尚未翻译，因此以英文显示。',
  'english.some': '此主题的部分内容尚未翻译，因此这些部分以英文显示。',
  'missing.title': '帮助中没有此页面',
  'missing.text': '它可能已被移动或移除。请改为在主题列表中查找。',
  'unavailable.title': '无法打开帮助',
  'unavailable.text': '无法读取 SiteOrigin Studio 附带的文章。如果问题持续出现，请重新安装 SiteOrigin Studio。',
  'action.import.wordpress': '打开 WordPress 导入',
  'action.welcome.wordpress': '显示 WordPress 导入指南',
  'action.history.versions': '打开已保存的版本',
  'blocked.host': '此操作需在主持此实时会话的电脑上进行。',
  'blocked.readOnly': '此项目以只读方式打开，因此无法向其中导入任何内容。',
  'blocked.viewAs': '以其他角色查看编辑器时无法执行。请先返回你自己的编辑器。',
  'blocked.busy': '此项目中有另一个导入正在进行。请关闭帮助查看，待其完成后再试。',
  'blocked.unsaved': '你正在编写的条目有一项更改无法保存。请关闭帮助查看旁边的提示，然后重试。',
  'blocked.dialog': '请先关闭另一个对话框，然后重试。'
} satisfies Translation<typeof english>;
