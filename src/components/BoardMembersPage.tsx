import React, { useState } from 'react';
import { motion } from 'motion/react';
import { 
  Award, 
  Crown, 
  Briefcase, 
  Phone, 
  Mail, 
  Calendar, 
  Search, 
  ShieldCheck, 
  User, 
  CheckCircle2, 
  MessageCircle,
  ExternalLink,
  ArrowRight,
  ArrowLeft,
  Users,
  Sparkles,
  UserCheck,
  UserPlus
} from 'lucide-react';
import { BoardMember, Member, AssociationSettings, Language, UserRole } from '../types';
import { translations } from '../translations';
import { BackToHomeButton } from './BackToHomeButton';
import { tr } from '../i18n/tr';
import { formatLocalizedDate, getLocalizedAssociationName } from '../utils/languageEngine';

const transparencyPortalBgUrl = new URL(
  '../assets/images/transparency_portal_bg_1795520656509.jpg',
  import.meta.url
).href;

interface BoardMembersPageProps {
  boardMembers: BoardMember[];
  members: Member[];
  settings: AssociationSettings;
  lang: Language;
  role?: UserRole;
  canViewBoardMembers?: boolean;
  onRequestRegister?: () => void;
  onRequestLogin?: () => void;
  onBack: () => void;
}

export const BoardMembersPage: React.FC<BoardMembersPageProps> = ({
  boardMembers = [],
  members = [],
  settings,
  lang,
  role = 'user',
  canViewBoardMembers,
  onRequestRegister,
  onRequestLogin,
  onBack,
}) => {
  const t = translations[lang] as any;
  const [searchQuery, setSearchQuery] = useState('');

  const isAuthorized =
    canViewBoardMembers !== undefined ? canViewBoardMembers : role === 'admin';

  // Sorted by order (1, 2, 3...) - only evaluated when authorized
  const sortedBoardMembers = isAuthorized
    ? [...(boardMembers || [])]
        .sort((a, b) => a.order - b.order)
        .filter((bm) => {
          if (!searchQuery.trim()) return true;
          const q = searchQuery.toLowerCase();
          const linked = (members || []).find((m) => m.id === bm.memberId);
          const name = linked?.fullName.toLowerCase() || '';
          const code = linked?.memberCode.toLowerCase() || '';
          const roleName = bm.roleAr.toLowerCase();
          return name.includes(q) || (role === 'admin' && code.includes(q)) || roleName.includes(q);
        })
    : [];

  const isRtl = lang === 'ar';
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  if (!isAuthorized) {
    return (
      <div className="space-y-6 animate-fadeIn pb-12" dir={isRtl ? 'rtl' : 'ltr'}>
        <BackToHomeButton
          onBack={onBack}
          lang={lang}
          currentPageTitle={tr('أعضاء مكتب الجمعية', lang)}
          id="back-to-home-from-board-btn"
        />

        <div className="bg-white rounded-3xl p-8 sm:p-12 border border-slate-200 text-center max-w-xl mx-auto my-8 shadow-sm space-y-5" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto shadow-sm">
            <ShieldCheck className="w-8 h-8" />
          </div>
          <h3 className="text-xl font-bold text-slate-800">
            {tr('قسم «أعضاء مكتب الجمعية» متاح حصرياً للمنخرطين', lang)}
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            {tr('هذا القسم متاح فقط للمنخرطين في الجمعية. يرجى الانخراط في الجمعية لكي تتمكن من الاطلاع على أعضاء مكتب الجمعية.', lang)}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {onRequestRegister && (
              <button
                onClick={onRequestRegister}
                className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                style={{ backgroundColor: settings.themeColors?.buttonColor || settings.themeColors?.primaryColor || '#059669' }}
              >
                <UserPlus className="w-4 h-4" />
                <span>{tr('انخرط الآن', lang)}</span>
              </button>
            )}
            {onRequestLogin && (
              <button
                onClick={onRequestLogin}
                className="px-5 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-sm transition-all flex items-center gap-2 cursor-pointer"
              >
                <UserCheck className="w-4 h-4" />
                <span>{tr('تسجيل الدخول كمنخرط', lang)}</span>
              </button>
            )}
            <button
              onClick={onBack}
              className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm transition-all cursor-pointer"
            >
              {tr('العودة للواجهة الرئيسية', lang)}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fadeIn pb-12" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Top Back Navigation Bar */}
      <BackToHomeButton
        onBack={onBack}
        lang={lang}
        currentPageTitle={tr('أعضاء مكتب الجمعية', lang)}
        id="back-to-home-from-board-btn"
      />

      {/* Hero / Header Card matching Live Transparency Portal cover */}
      <div className="relative overflow-hidden bg-gradient-to-br from-white via-emerald-50/30 to-white p-5 sm:p-7 rounded-3xl border border-slate-200/90 shadow-sm">
        <img
          src={transparencyPortalBgUrl}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-white/78 via-emerald-50/68 to-white/75 backdrop-blur-[1px] pointer-events-none"
        />
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-emerald-500/45 via-orange-400/55 to-emerald-500/40 pointer-events-none"
        />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="flex items-start gap-4 max-w-2xl">
            <div className="p-3.5 rounded-2xl bg-emerald-600 text-white shadow-md shadow-emerald-600/25 flex-shrink-0">
              <Award className="w-7 h-7" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-emerald-800 mb-1">
                <span>{getLocalizedAssociationName(settings, lang) || settings.name}</span>
                <span aria-hidden="true" className="text-emerald-400">·</span>
                <span>{tr('الهيئة التنفيذية والتدبيرية', lang)}</span>
                <span aria-hidden="true" className="text-emerald-400">·</span>
                <span className="tabular-nums text-slate-600">
                  {boardMembers.length} {tr('أعضاء مسيرين', lang)}
                </span>
              </div>

              <h1 className="text-xl sm:text-2xl lg:text-3xl font-black tracking-tight text-slate-900">
                {t.boardMembersTitle || tr('أعضاء مكتب الجمعية', lang)}
              </h1>

              <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                {t.boardMembersDesc || tr('تشكيلة المكتب المسير للجمعية وتوزيع المهام والمسؤوليات الإدارية والتنفيذية وفق مقتضيات القانون الأساسي ومحاضر الجموع العامة.', lang)}
              </p>
            </div>
          </div>

          {/* Quick Search */}
          <div className="w-full md:w-80 shrink-0">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-3.5 start-3.5 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr('ابحث بالاسم أو المنصب...', lang)}
                className="w-full bg-white/90 hover:bg-white focus:bg-white text-slate-900 placeholder-slate-400 rounded-2xl py-2.5 px-10 text-xs sm:text-sm border border-slate-200 focus:border-emerald-500 outline-hidden transition-all shadow-2xs"
              />
            </div>
            {searchQuery && (
              <p className="text-[11px] text-slate-600 font-medium mt-1.5 px-1 tabular-nums">
                {tr('نتائج البحث:', lang)} {sortedBoardMembers.length} {tr('من أصل', lang)} {boardMembers.length}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Grid of Board Members Cards */}
      {sortedBoardMembers.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
          {sortedBoardMembers.map((bm, index) => {
            const linkedMember = (members || []).find((m) => m.id === bm.memberId);
            const isPresident = bm.roleAr.includes('رئيس الجمعية') && !bm.roleAr.includes('نائب');
            const isVicePresident = bm.roleAr.includes('نائب الرئيس');
            const isGeneralSecretary = bm.roleAr.includes('الكاتب العام');
            const isTreasurer = bm.roleAr.includes('أمين المال');

            // Format Role text according to lang
            const roleTitle = lang === 'ar'
              ? bm.roleAr
              : lang === 'fr'
              ? (bm.roleFr || tr(bm.roleAr, lang))
              : lang === 'en'
              ? (bm.roleEn || tr(bm.roleAr, lang))
              : tr(bm.roleAr, lang);

            return (
              <motion.div
                key={bm.id}
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, delay: index * 0.05 }}
                className={`rounded-2xl border transition-all duration-300 flex flex-col justify-between overflow-hidden bg-white shadow-xs hover:shadow-md ${
                  isPresident
                    ? 'border-amber-300 ring-2 ring-amber-400/20'
                    : isVicePresident || isGeneralSecretary || isTreasurer
                    ? 'border-emerald-200 hover:border-emerald-400'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* Card Top Header / Badge */}
                <div
                  className={`px-4 py-2.5 flex items-center justify-between text-xs font-bold ${
                    isPresident
                      ? 'bg-gradient-to-r from-amber-500 to-amber-600 text-white'
                      : isTreasurer || isGeneralSecretary || isVicePresident
                      ? 'bg-gradient-to-r from-emerald-600 to-teal-700 text-white'
                      : 'bg-slate-100 text-slate-700 border-b border-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {isPresident ? (
                      <Crown className="w-4 h-4 text-amber-100 animate-pulse" />
                    ) : (
                      <Award className="w-3.5 h-3.5 opacity-90" />
                    )}
                    <span className="tracking-wide">{roleTitle}</span>
                  </div>

                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/20 backdrop-blur-xs font-mono">
                    {tr('الترتيب #', lang)}{bm.order}
                  </span>
                </div>

                {/* Card Body */}
                <div className="p-5 space-y-4 flex-1">
                  {/* Avatar & Name Info */}
                  <div className="flex items-center gap-3.5">
                    <div className="relative">
                      {linkedMember?.avatarUrl ? (
                        <img
                          src={linkedMember.avatarUrl}
                          alt={linkedMember.fullName}
                          className="w-14 h-14 rounded-2xl object-cover border-2 border-emerald-500/30 shadow-xs"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-700 to-teal-900 text-white flex items-center justify-center font-bold text-lg shadow-xs">
                          {linkedMember?.fullName ? linkedMember.fullName.charAt(0).toUpperCase() : <User className="w-7 h-7" />}
                        </div>
                      )}

                      {/* Online/Active status dot */}
                      {linkedMember?.status === 'active' && (
                        <span className="absolute -bottom-1 -end-1 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white flex items-center justify-center">
                          <CheckCircle2 className="w-2.5 h-2.5 text-white" />
                        </span>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <h3 className="font-black text-slate-900 text-base leading-tight truncate">
                        {linkedMember?.fullName || tr('عضو المكتب', lang)}
                      </h3>
                      <div className="flex items-center gap-1.5 mt-1">
                        {/* Member code shown ONLY for admin */}
                        {role === 'admin' && linkedMember?.memberCode && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 font-mono text-[11px] font-bold border border-emerald-200">
                            {linkedMember.memberCode}
                          </span>
                        )}
                        {linkedMember?.status === 'active' && (
                          <span className="text-[10px] text-emerald-600 font-bold">
                            • {tr('منخرط نشط', lang)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Role in other languages if exists */}
                  {lang === 'ar' && (bm.roleFr || bm.roleEn) && (
                    <div className="p-2 rounded-xl bg-slate-50 border border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
                      <span className="font-semibold text-slate-700">{tr('الصفة باللاتينية:', lang)}</span>
                      <span className="font-medium text-slate-600">{bm.roleFr || bm.roleEn}</span>
                    </div>
                  )}

                  {/* Joined Date */}
                  <div className="flex items-center gap-2 text-xs text-slate-500 pt-1">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <span>{tr('تاريخ التعيين / الانضمام:', lang)}</span>
                    <span className="font-semibold text-slate-700">
                      {formatLocalizedDate(bm.appointedDate || (bm as any).appointedAt || linkedMember?.joinDate, lang) || '---'}
                    </span>
                  </div>
                </div>

                {/* Card Footer (Direct contact buttons and icons hidden from public interface) */}
                <div className="p-2.5 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between gap-2 text-[10px] text-slate-500 font-medium">
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{tr('عضو معتمد بالمكتب المسير', lang)}</span>
                  </span>
                  <span>{tr('الهيئة التنفيذية', lang)}</span>
                </div>
              </motion.div>
            );
          })}
        </div>
      ) : (
        /* Empty State */
        <div className="p-12 text-center bg-white rounded-3xl border border-slate-200 shadow-xs space-y-3">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto">
            <Award className="w-8 h-8" />
          </div>
          <h3 className="font-bold text-slate-900 text-lg">
            {searchQuery
              ? tr('لم يتم العثور على نتائج للبحث', lang)
              : tr('لا يوجد أعضاء مضافون في المكتب المسير حالياً', lang)}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {searchQuery
              ? tr('يرجى تجربة البحث بكلمات أخرى أو التحقق من صحة الاسم والمنصب.', lang)
              : tr('يمكن للأدمن تعيين أعضاء المكتب وتوزيع المهام من خلال لوحة التحكم الإدارية.', lang)}
          </p>
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
            >
              {tr('مسح البحث', lang)}
            </button>
          )}
        </div>
      )}

      {/* Bottom Back Button */}
      <div className="pt-4 flex justify-center">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs sm:text-sm shadow-md transition-all cursor-pointer"
        >
          <BackArrow className="w-4 h-4" />
          <span>{tr('الرجوع إلى واجهة المتجر الرئيسية', lang)}</span>
        </button>
      </div>
    </div>
  );
};
