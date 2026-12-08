import type english from '../en/settings';
import type { Translation } from '../../types';

/** App settings, in Arabic. */
export default {
  title: 'إعدادات التطبيق',
  sections: 'أقسام إعدادات التطبيق',
  'tabs.general': 'عام',
  'tabs.themes': 'القوالب',
  'tabs.ai': 'مساعد الذكاء الاصطناعي',
  'tabs.hosting': 'الاستضافة',
  'foot.note': 'تُطبَّق التغييرات فور إجرائها.',
  'foot.close': 'إغلاق',
  'foot.closeWaits': 'متاح بعد انتهاء التحقق من المفتاح.',
  'general.appearance': 'المظهر',
  'general.appearanceHint': 'شكل SiteOrigin Builder. تُضبط ألوان موقعك في أنماط الموقع.',
  'general.appearanceSystem': 'النظام',
  'general.appearanceLight': 'فاتح',
  'general.appearanceDark': 'داكن',
  'general.language': 'اللغة',
  'general.languageHint': 'اللغة التي تُعرض بها قوائم SiteOrigin Builder وشاشاته. تُضبط لغات موقعك في إعدادات الموقع.',
  'general.languageSystem': 'افتراضي النظام',
  'general.languageFailed': 'تعذّر حفظ اللغة، لذا يبقى SiteOrigin Builder على اللغة السابقة. حاول مجددًا.',
  'general.developerMode': 'وضع المطوّر',
  'general.developerModeHint': 'يعرض مكوّنات الكود وطرق عرض المصدر، لمن يرتاح لتحرير Svelte. يُفحص الكود قبل حفظه.',
  'general.codeEditor': 'محرّر الكود',
  'general.codeEditorHintApp': 'تفتح مساحة عمل الكود الملفات ومجلد المشروع في {app}.',
  'general.codeEditorHintSystem':
    'تفتح مساحة عمل الكود كل ملف في التطبيق الذي يستخدمه جهازك له. اختر محرّرًا، مثل Visual Studio Code أو Cursor، لفتح الملفات ومجلد المشروع فيه.',
  'general.codeEditorSystem': 'الافتراضي في النظام',
  'general.codeEditorChange': 'تغيير…',
  'general.codeEditorChoose': 'اختيار…',
  'general.codeEditorUseSystem': 'استخدام الافتراضي في النظام',
  'general.codeEditorFailed': 'تعذّر اختيار محرّر الكود. حاول مرة أخرى.',
  'general.gitSnapshots': 'لقطات Git',
  'general.gitSnapshotsHint':
    'تحتفظ النسخ المحفوظة أيضًا بلقطة للموقع كاملًا في مستودع Git داخل المشروع، باستخدام Git المدمج في SiteOrigin Builder. استعادة إحداها تعيد صفحاتها وإعداداتها ووسائطها.',
  'general.gitChecking': 'جارٍ التحقق من Git…',
  'general.gitCheckFailed': 'تعذّر على SiteOrigin Builder التحقق من Git المدمج.',
  'general.gitBundledReady': 'Git المدمج {version} جاهز.',
  'general.gitBundledFailed': 'تعذّر تشغيل Git المدمج، لذا لا يمكن حفظ النسخ حتى يعمل: {reason}',
  'general.gitSystemPresent': 'Git {version} مثبّت أيضًا على هذا الكمبيوتر.',
  'general.gitSystemUnusable': 'تعذّر استخدام Git موجود على هذا الكمبيوتر.',
  'general.gitSystemNone': 'لا حاجة إلى Git آخر.',
  'general.history': 'يحتفظ كل مشروع بآخر 100 تغيير، لذا يعمل التراجع حتى بعد إعادة فتحه. يبقى هذا السجل على جهازك ولا يُصدَّر أبدًا.',
  'general.credentials': 'المفاتيح وكلمات المرور المحفوظة',
  'general.shortcuts': 'اختصارات لوحة المفاتيح'
} satisfies Translation<typeof english>;
