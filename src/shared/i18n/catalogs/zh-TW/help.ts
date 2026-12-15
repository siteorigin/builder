import type english from '../en/help';
import type { Translation } from '../../types';

/** Studio Help’s own words, in Traditional Chinese. */
export default {
  title: 'Studio 輔助說明',
  topics: '主題',
  back: '返回',
  allTopics: '所有主題',
  readGuide: '從頭閱讀',
  close: '關閉',
  loading: '正在開啟輔助說明…',
  retry: '再試一次',
  'search.label': '搜尋輔助說明',
  'search.clear': '清除搜尋',
  'search.searching': '正在搜尋輔助說明…',
  'search.count': { other: '有 {count} 個章節相符。' },
  'search.none': '沒有與「{query}」相符的章節。請換個字詞，或清除搜尋以查看所有主題。',
  'search.busy': '輔助說明正忙於其他搜尋，請稍後再試。',
  'search.failed': '目前無法搜尋輔助說明。你仍可以清除搜尋並閱讀任何主題。',
  'english.all': '此主題尚未翻譯，因此以英文顯示。',
  'english.some': '此主題的部分內容尚未翻譯，因此這些部分以英文顯示。',
  'missing.title': '輔助說明中沒有此頁面',
  'missing.text': '它可能已移動或移除。請改為在主題清單中尋找。',
  'unavailable.title': '無法開啟輔助說明',
  'unavailable.text': '無法讀取 SiteOrigin Studio 隨附的文章。如果問題持續發生，請重新安裝 SiteOrigin Studio。',
  'action.import.wordpress': '開啟 WordPress 匯入',
  'action.welcome.wordpress': '顯示 WordPress 匯入指南',
  'action.history.versions': '開啟已儲存的版本',
  'blocked.host': '此操作需在主持此即時工作階段的電腦上進行。',
  'blocked.readOnly': '此專案以唯讀方式開啟，因此無法匯入任何內容。',
  'blocked.viewAs': '以其他角色檢視編輯器時無法執行。請先返回你自己的編輯器。',
  'blocked.busy': '此專案中有另一個匯入正在進行。請關閉輔助說明查看，待其完成後再試一次。',
  'blocked.unsaved': '你正在撰寫的項目有一項變更無法儲存。請關閉輔助說明查看旁邊的提示，然後再試一次。',
  'blocked.dialog': '請先關閉另一個對話方塊，然後再試一次。'
} satisfies Translation<typeof english>;
