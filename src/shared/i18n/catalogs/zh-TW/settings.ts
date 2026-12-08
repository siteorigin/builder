import type english from '../en/settings';
import type { Translation } from '../../types';

/** App settings, in Traditional Chinese. */
export default {
  title: '應用程式設定',
  sections: '應用程式設定區段',
  'tabs.general': '一般',
  'tabs.themes': '佈景主題',
  'tabs.ai': 'AI 助理',
  'tabs.hosting': '代管',
  'foot.note': '變更會立即套用。',
  'foot.close': '關閉',
  'foot.closeWaits': '金鑰檢查完成後即可使用。',
  'general.appearance': '外觀',
  'general.appearanceHint': 'SiteOrigin Builder 的外觀。網站的顏色請在「網站樣式」中設定。',
  'general.appearanceSystem': '跟隨系統',
  'general.appearanceLight': '淺色',
  'general.appearanceDark': '深色',
  'general.language': '語言',
  'general.languageHint': 'SiteOrigin Builder 的選單和畫面所使用的語言。你網站的語言在「網站設定」中設定。',
  'general.languageSystem': '系統預設',
  'general.languageFailed': '無法儲存語言，因此 SiteOrigin Builder 仍使用原來的語言。請再試一次。',
  'general.developerMode': '開發人員模式',
  'general.developerModeHint': '顯示程式碼元件和原始碼檢視，適合熟悉編輯 Svelte 的人。程式碼在儲存前會經過檢查。',
  'general.codeEditor': '程式碼編輯器',
  'general.codeEditorHintApp': '程式碼工作區會在 {app} 中開啟檔案和專案資料夾。',
  'general.codeEditorHintSystem':
    '程式碼工作區會用電腦為每個檔案指定的應用程式開啟它。選擇一個編輯器（例如 Visual Studio Code 或 Cursor），即可在其中開啟檔案和專案資料夾。',
  'general.codeEditorSystem': '系統預設',
  'general.codeEditorChange': '變更…',
  'general.codeEditorChoose': '選擇…',
  'general.codeEditorUseSystem': '使用系統預設',
  'general.codeEditorFailed': '無法選擇程式碼編輯器。請再試一次。',
  'general.gitSnapshots': 'Git 快照',
  'general.gitSnapshotsHint':
    '儲存的版本也會使用 SiteOrigin Builder 內建的 Git，在專案內的 Git 儲存庫中保留整個網站的快照。還原其中一個快照會找回它的頁面、設定和媒體。',
  'general.gitChecking': '正在檢查 Git…',
  'general.gitCheckFailed': 'SiteOrigin Builder 無法檢查其內建的 Git。',
  'general.gitBundledReady': '內建 Git {version} 已就緒。',
  'general.gitBundledFailed': '內建 Git 無法啟動，因此在它啟動前無法儲存版本：{reason}',
  'general.gitSystemPresent': '這台電腦上也安裝了 Git {version}。',
  'general.gitSystemUnusable': '無法使用在這台電腦上找到的 Git。',
  'general.gitSystemNone': '不需要其他 Git。',
  'general.history': '每個專案會保留最近 100 次變更，因此重新開啟後仍可復原。此記錄會保留在你的電腦上，絕不會匯出。',
  'general.credentials': '已儲存的金鑰和密碼',
  'general.shortcuts': '鍵盤快速鍵'
} satisfies Translation<typeof english>;
