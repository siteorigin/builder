import type english from '../en/settings';
import type { Translation } from '../../types';

/** App settings, in Simplified Chinese. */
export default {
  title: '应用设置',
  sections: '应用设置分区',
  'tabs.general': '常规',
  'tabs.themes': '主题',
  'tabs.ai': 'AI 助手',
  'tabs.hosting': '托管',
  'foot.note': '更改会立即生效。',
  'foot.close': '关闭',
  'foot.closeWaits': '密钥检查完成后可用。',
  'general.appearance': '外观',
  'general.appearanceHint': 'SiteOrigin Builder 的外观。网站的颜色在“网站样式”中设置。',
  'general.appearanceSystem': '跟随系统',
  'general.appearanceLight': '浅色',
  'general.appearanceDark': '深色',
  'general.language': '语言',
  'general.languageHint': 'SiteOrigin Builder 的菜单和界面所使用的语言。你网站的语言在“网站设置”中设置。',
  'general.languageSystem': '系统默认',
  'general.languageFailed': '无法保存语言，因此 SiteOrigin Builder 仍使用原来的语言。请重试。',
  'general.developerMode': '开发者模式',
  'general.developerModeHint': '显示代码组件和源代码视图，适合熟悉编辑 Svelte 的人。代码在保存前会经过检查。',
  'general.codeEditor': '代码编辑器',
  'general.codeEditorHintApp': '代码工作区会在 {app} 中打开文件和项目文件夹。',
  'general.codeEditorHintSystem':
    '代码工作区会用电脑为每个文件指定的应用打开它。选择一个编辑器（例如 Visual Studio Code 或 Cursor），即可在其中打开文件和项目文件夹。',
  'general.codeEditorSystem': '系统默认',
  'general.codeEditorChange': '更改…',
  'general.codeEditorChoose': '选择…',
  'general.codeEditorUseSystem': '使用系统默认',
  'general.codeEditorFailed': '无法选择代码编辑器。请重试。',
  'general.gitSnapshots': 'Git 快照',
  'general.gitSnapshotsHint':
    '保存的版本还会使用 SiteOrigin Builder 内置的 Git，在项目内的 Git 仓库中保留整个网站的快照。恢复某个快照会找回其页面、设置和媒体。',
  'general.gitChecking': '正在检查 Git…',
  'general.gitCheckFailed': 'SiteOrigin Builder 无法检查其内置 Git。',
  'general.gitBundledReady': '内置 Git {version} 已就绪。',
  'general.gitBundledFailed': '内置 Git 无法启动，因此在它启动之前无法保存版本：{reason}',
  'general.gitSystemPresent': '这台电脑上也安装了 Git {version}。',
  'general.gitSystemUnusable': '无法使用在这台电脑上找到的 Git。',
  'general.gitSystemNone': '无需其他 Git。',
  'general.history': '每个项目会保留最近 100 次更改，因此重新打开后仍可撤销。此历史记录保存在你的电脑上，绝不会被导出。',
  'general.credentials': '已保存的密钥和密码',
  'general.shortcuts': '键盘快捷键'
} satisfies Translation<typeof english>;
