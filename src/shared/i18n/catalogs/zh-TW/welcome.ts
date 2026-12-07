import type english from '../en/welcome';
import type { Translation } from '../../types';

/** Welcome, in Traditional Chinese. */
export default {
  'actions.newProject': '新增專案…',
  'actions.newProjectHint': '從現成的網站開始',
  'actions.wordpress': '從 WordPress 網站開始…',
  'actions.wordpressHint': '將其文章和頁面匯入新專案',
  'actions.open': '開啟專案…',
  'actions.openHintFolders': '專案資料夾或 ZIP 檔案',
  'actions.openHintFiles': '專案檔案或 ZIP 檔案',
  'actions.openFolder': '開啟專案資料夾…',
  'actions.openFolderHint': '專案所在的資料夾',
  'actions.opening': '正在開啟…',
  'actions.joinLive': '加入即時工作階段…',
  'actions.joinLiveHint': '透過邀請連結一起編輯',
  'foot.settings': '應用程式設定',
  'foot.about': '免費且開放原始碼，由 SiteOrigin Page Builder 的開發者打造。',
  'recents.title': '最近的專案',
  'recents.lead': '從上次離開的地方繼續。',
  'recents.shownOf': { other: '{shown} / {count} 個專案' },
  'recents.filterPlaceholder': '依名稱、資料夾或說明篩選',
  'recents.filterLabel': '篩選最近的專案',
  'recents.clearFilter': '清除篩選',
  'recents.noMatches': '沒有符合<query>{query}</query>的最近專案。',
  'recents.statusNone': '沒有符合的專案',
  'recents.statusMatches': { other: '{count} 個專案符合。' },
  'recents.statusEnterOpens': '按 Enter 開啟 {name}。',
  'recents.statusEnterFinds': '按 Enter 尋找 {name} 的資料夾。',
  'recents.statusAll': { other: '顯示全部 {count} 個專案' },
  'recents.lastOpened': '上次開啟的專案',
  'recents.pinned': '已釘選',
  'recents.pinnedList': '已釘選的專案',
  'recents.recent': '最近'
} satisfies Translation<typeof english>;
