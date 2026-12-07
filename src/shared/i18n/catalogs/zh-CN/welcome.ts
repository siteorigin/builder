import type english from '../en/welcome';
import type { Translation } from '../../types';

/** Welcome, in Simplified Chinese. */
export default {
  'actions.newProject': '新建项目…',
  'actions.newProjectHint': '从现成的网站开始',
  'actions.wordpress': '从 WordPress 网站开始…',
  'actions.wordpressHint': '将其文章和页面导入新项目',
  'actions.open': '打开项目…',
  'actions.openHintFolders': '项目文件夹或 ZIP 文件',
  'actions.openHintFiles': '项目文件或 ZIP 文件',
  'actions.openFolder': '打开项目文件夹…',
  'actions.openFolderHint': '项目所在的文件夹',
  'actions.opening': '正在打开…',
  'actions.joinLive': '加入实时会话…',
  'actions.joinLiveHint': '通过邀请链接一起编辑',
  'foot.settings': '应用设置',
  'foot.about': '免费开源，由 SiteOrigin Page Builder 的开发者打造。',
  'recents.title': '最近的项目',
  'recents.lead': '从上次离开的地方继续。',
  'recents.shownOf': { other: '{shown} / {count} 个项目' },
  'recents.filterPlaceholder': '按名称、文件夹或描述筛选',
  'recents.filterLabel': '筛选最近的项目',
  'recents.clearFilter': '清除筛选',
  'recents.noMatches': '没有与<query>{query}</query>匹配的最近项目。',
  'recents.statusNone': '没有匹配的项目',
  'recents.statusMatches': { other: '{count} 个项目匹配。' },
  'recents.statusEnterOpens': '按 Enter 打开 {name}。',
  'recents.statusEnterFinds': '按 Enter 查找 {name} 的文件夹。',
  'recents.statusAll': { other: '显示全部 {count} 个项目' },
  'recents.lastOpened': '上次打开的项目',
  'recents.pinned': '已固定',
  'recents.pinnedList': '已固定的项目',
  'recents.recent': '最近'
} satisfies Translation<typeof english>;
