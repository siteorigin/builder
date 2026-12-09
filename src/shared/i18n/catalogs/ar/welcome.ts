import type english from '../en/welcome';
import type { Translation } from '../../types';

/** Welcome, in Arabic. */
export default {
  'actions.newProject': 'مشروع جديد…',
  'actions.newProjectHint': 'ابدأ بموقع جاهز',
  'actions.themes': 'القوالب',
  'actions.themesNew': 'جديد',
  'actions.themesNewHint': 'تصاميم جديدة منذ آخر مرة نظرت فيها',
  'actions.wordpress': 'البدء من موقع WordPress…',
  'actions.wordpressHint': 'انقل مقالاته وصفحاته إلى مشروع جديد',
  'actions.open': 'فتح مشروع…',
  'actions.openHintFolders': 'مجلد مشروع أو ملف ZIP',
  'actions.openHintFiles': 'ملف مشروع أو ملف ZIP',
  'actions.openFolder': 'فتح مجلد مشروع…',
  'actions.openFolderHint': 'المجلد الذي يوجد فيه المشروع',
  'actions.opening': 'جارٍ الفتح…',
  'actions.joinLive': 'الانضمام إلى جلسة مباشرة…',
  'actions.joinLiveHint': 'حرّر عبر رابط دعوة',
  'foot.settings': 'إعدادات التطبيق',
  'foot.about': 'مجاني ومفتوح المصدر، من صانعي SiteOrigin Page Builder.',
  'recents.title': 'المشاريع الأخيرة',
  'recents.lead': 'تابع من حيث توقفت.',
  'recents.shownOf': {
    zero: '{shown} من {count} مشروع',
    one: '{shown} من مشروع واحد',
    two: '{shown} من مشروعين',
    few: '{shown} من {count} مشاريع',
    many: '{shown} من {count} مشروعًا',
    other: '{shown} من {count} مشروع'
  },
  'recents.filterPlaceholder': 'التصفية حسب الاسم أو المجلد أو الوصف',
  'recents.filterLabel': 'تصفية المشاريع الأخيرة',
  'recents.clearFilter': 'مسح التصفية',
  'recents.noMatches': 'لا توجد مشاريع حديثة تطابق <query>{query}</query>.',
  'recents.statusNone': 'لا توجد مشاريع مطابقة',
  'recents.statusMatches': {
    zero: 'لا توجد مشاريع مطابقة.',
    one: 'مشروع واحد مطابق.',
    two: 'مشروعان مطابقان.',
    few: '{count} مشاريع مطابقة.',
    many: '{count} مشروعًا مطابقًا.',
    other: '{count} مشروع مطابق.'
  },
  'recents.statusEnterOpens': 'يفتح Enter المشروع {name}.',
  'recents.statusEnterFinds': 'يبحث Enter عن مجلد {name}.',
  'recents.statusAll': {
    zero: 'عرض جميع المشاريع ({count})',
    one: 'عرض المشروع الوحيد',
    two: 'عرض المشروعين كليهما',
    few: 'عرض جميع المشاريع ({count})',
    many: 'عرض جميع المشاريع ({count})',
    other: 'عرض جميع المشاريع ({count})'
  },
  'recents.lastOpened': 'آخر مشروع فُتح',
  'recents.pinned': 'المثبّتة',
  'recents.pinnedList': 'المشاريع المثبّتة',
  'recents.recent': 'الأخيرة',
  'siteType.business': 'الأعمال والخدمات',
  'siteType.portfolio': 'معارض الأعمال والمشاريع الإبداعية',
  'siteType.publication': 'مدونة ومنشورات',
  'siteType.hospitality': 'مطاعم ومقاهٍ وأماكن الفعاليات',
  'siteType.shop': 'متجر',
  'siteType.community': 'مجتمع ومنظمات غير ربحية',
  'siteType.personal': 'شخصي',
  'siteType.product': 'منتج وتطبيق',
  'siteType.other': 'أخرى'
} satisfies Translation<typeof english>;
