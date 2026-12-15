import type english from '../en/help';
import type { Translation } from '../../types';

/** Studio Help’s own words, in Arabic. */
export default {
  title: 'مساعدة Studio',
  topics: 'المواضيع',
  back: 'رجوع',
  allTopics: 'كل المواضيع',
  readGuide: 'اقرأ من البداية',
  close: 'إغلاق',
  loading: 'جارٍ فتح المساعدة…',
  retry: 'حاول مجددًا',
  'search.label': 'البحث في المساعدة',
  'search.clear': 'مسح البحث',
  'search.searching': 'جارٍ البحث في المساعدة…',
  'search.count': {
    zero: 'لا يطابق أي قسم.',
    one: 'يطابق قسم واحد.',
    two: 'يطابق قسمان.',
    few: 'يطابق {count} أقسام.',
    many: 'يطابق {count} قسمًا.',
    other: 'يطابق {count} قسم.'
  },
  'search.none': 'لا يوجد قسم يطابق «{query}». جرّب كلمات أخرى، أو امسح البحث لعرض كل المواضيع.',
  'search.busy': 'المساعدة مشغولة بعمليات بحث أخرى. حاول مجددًا بعد قليل.',
  'search.failed': 'تعذّر البحث في المساعدة الآن. لا يزال بإمكانك مسح البحث وقراءة أي موضوع.',
  'english.all': 'لم يُترجم هذا الموضوع بعد، لذا يظهر بالإنجليزية.',
  'english.some': 'لم تُترجم بعض أجزاء هذا الموضوع بعد، لذا تظهر بالإنجليزية.',
  'missing.title': 'هذه الصفحة ليست في المساعدة',
  'missing.text': 'ربما نُقلت أو أُزيلت. ابحث عنها في قائمة المواضيع بدلًا من ذلك.',
  'unavailable.title': 'تعذّر فتح المساعدة',
  'unavailable.text': 'تعذّرت قراءة المقالات المرفقة مع SiteOrigin Studio. إذا تكرر ذلك، فأعد تثبيت SiteOrigin Studio.',
  'action.import.wordpress': 'فتح استيراد WordPress',
  'action.welcome.wordpress': 'إظهار دليل استيراد WordPress',
  'action.history.versions': 'فتح الإصدارات المحفوظة',
  'blocked.host': 'يتم ذلك على الحاسوب الذي يستضيف هذه الجلسة المباشرة.',
  'blocked.readOnly': 'هذا المشروع مفتوح للقراءة فقط، لذا لا يمكن استيراد أي شيء إليه.',
  'blocked.viewAs': 'ليس أثناء عرض المحرر بدور آخر. عُد إلى محررك أولًا.',
  'blocked.busy': 'هناك استيراد آخر جارٍ في هذا المشروع. أغلق المساعدة لتراه، وحاول مجددًا بعد انتهائه.',
  'blocked.unsaved': 'في المحتوى الذي تكتبه تغيير تعذّر حفظه. أغلق المساعدة لترى الملاحظة بجانبه، ثم حاول مجددًا.',
  'blocked.dialog': 'أغلق مربع الحوار الآخر أولًا، ثم حاول مجددًا.',
  'sources.label': 'من مساعدة Studio',
  'sources.read': 'اقرأ في مساعدة Studio',
  'answer.blocked.busy': 'هناك استيراد آخر جارٍ في هذا المشروع. حاول مجددًا بعد انتهائه.',
  'answer.blocked.unsaved': 'في المحتوى الذي تكتبه تغيير تعذّر حفظه. اطّلع على الملاحظة بجانبه، ثم حاول مجددًا.'
} satisfies Translation<typeof english>;
