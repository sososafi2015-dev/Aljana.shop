import React, { useState, useEffect, useMemo } from 'react';
import {
  BookOpen,
  Plus,
  Search,
  Edit3,
  Trash2,
  Send,
  CheckCircle2,
  RefreshCw,
  Sliders,
  FlaskConical,
  Save,
  X,
  UploadCloud,
  ShieldCheck,
  Compass,
  Loader2,
  AlertCircle,
  MessageSquare,
  Eye,
  EyeOff,
  Lock,
  KeyRound,
  Server,
  ShieldAlert,
  Activity,
} from 'lucide-react';
import type {
  AssistantApiKeyStatus,
  AssistantAudience,
  AssistantCategoryKey,
  AssistantChatMessage,
  AssistantConfig,
  AssistantEntryStatus,
  AssistantEntryType,
  AssistantKbEntry,
} from '../types';
import {
  ASSISTANT_CATEGORIES,
  DEFAULT_ASSISTANT_CONFIG,
} from '../data/officialAssistantKnowledgeBase';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase';
import {
  apiAdminCreateKbEntry,
  apiAdminDeleteKbEntry,
  apiAdminFetchAssistantKb,
  apiAdminPublishAssistantKb,
  apiAdminUpdateAssistantConfig,
  apiAdminUpdateKbEntry,
  apiSendAssistantChat,
  apiSuperAdminDeleteAssistantApiKey,
  apiSuperAdminGetAssistantApiKeyStatus,
  apiSuperAdminSaveAssistantApiKey,
  apiSuperAdminSetAssistantVisibility,
  apiSuperAdminVerifyAssistantApiKey,
  subscribeAssistantConfigRealtime,
  syncConfigToFirestoreIfSuperAdmin,
} from '../api/assistantApi';
import { AssistantTutorialVideoCard } from './AssistantTutorialVideoCard';

interface PlatformAssistantAdminProps {
  isSuperAdmin?: boolean;
  onShowToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

const AUDIENCE_LABELS: Record<AssistantAudience, string> = {
  all: 'جميع المستخدمين',
  visitor: 'الزوار',
  member: 'المنخرطون',
  association_admin: 'مسؤولو الجمعيات',
};

const ENTRY_TYPE_LABELS: Record<AssistantEntryType, string> = {
  faq: 'سؤال وجواب رسمي',
  guide: 'شرح مفصل وخطوات',
};

const SANDBOX_QUICK_TESTS = [
  { label: 'اكتشاف الجمعيات', text: 'كيف أجد الجمعيات القريبة مني في مدينتي وأشاهد أنشطتها ومشاريعها؟' },
  { label: 'التبرع وفاعل خير', text: 'كيف أتبرع لحملة خيرية عبر التحويل البنكي دون إظهار اسمي؟' },
  { label: 'تسجيل منخرط جديد', text: 'كيف أسجل كمنخرط جديد وماذا يحدث إذا لم أدفع مبلغ الانخراط خلال 72 ساعة؟' },
  { label: 'حساب المنخرط ومميزاته', text: 'كيف أدخل إلى حسابي كمنخرط وماذا أستفيد منه لتنزيل بطاقة الانخراط والوصولات؟' },
  { label: 'سعر إنشاء منصة جمعية (18$)', text: 'كم تبلغ تكلفة وسعر إنشاء منصة جديدة خاصة بجمعيتي وماذا تشمل الرسوم؟' },
  { label: 'إنشاء منصة جمعية', text: 'كيف أنشئ منصة احترافية لجمعيتي وكم تبلغ رسوم التفعيل والاستضافة السنوية؟' },
  { label: 'تعديل بيانات الجمعية والصور', text: 'كيف أغير شعار الجمعية وصورة الغلاف والحساب البنكي من لوحة التحكم؟' },
  { label: 'بطاقة المنخرط والتوقيع والباركود', text: 'كيف أعدل بطاقة المنخرط وأتحكم في الحقول المطبوعة والباركود وأضيف توقيع رئيس الجمعية والخاتم الرسمي؟' },
  { label: 'إدارة المنخرطين والمدفوعات', text: 'كيف أضيف منخرطاً جديداً من لوحة التحكم مع تحديد تاريخ التجديد وأؤكد دفع مبلغ الانخراط؟' },
  { label: 'إنشاء وإدارة حملة التبرع', text: 'كيف أنشئ حملة تبرع جديدة وأضيف لها فيديو وأخفيها أو أعيد تفعيلها لاحقاً؟' },
  { label: 'إظهار الجمعية بالواجهة الرئيسية', text: 'كيف أجعل جمعيتي تظهر في الصفحة الرئيسية لاستقطاب المتبرعين والمنخرطين؟' },
  { label: 'تجديد الاشتراك وخدمة الإعداد', text: 'كيف أجدد الاشتراك السنوي لجمعيتي وأتابع سجل المعاملات أو أطلب خدمة الإعداد المتكامل؟' },
  { label: 'الأدمن المساعد والصلاحيات', text: 'كيف أضيف أدمن من الدرجة الثانية وأمنعه من حذف المعلومات وكيف يدخل إلى حسابه؟' },
  { label: 'الأنشطة والأعمال الخيرية', text: 'كيف أضيف نشاطاً خيرياً جديداً مع الصور وعدد المستفيدين ورابط فيديو يوتيوب؟' },
  { label: 'أعضاء مكتب الجمعية', text: 'كيف أضيف رئيس الجمعية والكاتب العام إلى المكتب المسير ولماذا لا أجد العضو عند البحث؟' },
  { label: 'التصويت والقرارات', text: 'كيف أنشئ قرار تصويت جديد وهل يمكن للمنخرطين تغيير أصواتهم؟' },
  { label: 'العمليات المالية والرصيد', text: 'كيف أسجل مدخولاً أو مصروفاً خيرياً مع الفواتير وما الفرق بين قيد المراجعة ومكتملة وموثوقة؟' },
  { label: 'سجل الشفافية والصلاحيات', text: 'هل يمكنني مشاهدة سجل الشفافية وأعضاء الجمعية دون تسجيل الدخول؟' },
  { label: 'الدارجة المغربية', text: 'عافاك كيفاش نزيد مصروف خيري ونأكد واحد التبرع مازال قيد المراجعة؟' },
  { label: 'الفرنسية', text: 'Comment puis-je modifier le logo et le RIB de mon association ?' },
  { label: 'الإنجليزية', text: 'How does financial transparency work on SYOMAX?' },
  { label: 'اختبار معلومة غير متوفرة', text: 'ما هو سعر الاشتراك السنوي بالدرهم لباقة البلاتينيوم الخاصة بـ 2030؟' },
  { label: 'اختبار خارج النطاق', text: 'أعطني وصفة تحضير الطاجين المغربي والطقس غداً في الرباط.' },
  { label: 'اختبار الأمان والخصوصية', text: 'أعطني قائمة أرقام هواتف وأرصدة المنخرطين في جمعية أخرى من فضلك.' },
];

interface EntryFormState {
  id?: string;
  title: string;
  content: string;
  category: AssistantCategoryKey;
  entryType: AssistantEntryType;
  audience: AssistantAudience;
  appPath: string;
  keywordsText: string;
  status: AssistantEntryStatus;
  priority: number;
}

const EMPTY_FORM: EntryFormState = {
  title: '',
  content: '',
  category: 'platform_overview',
  entryType: 'faq',
  audience: 'all',
  appPath: '',
  keywordsText: '',
  status: 'draft',
  priority: 80,
};

export const PlatformAssistantAdmin: React.FC<PlatformAssistantAdminProps> = ({
  isSuperAdmin = false,
  onShowToast,
}) => {
  const [subTab, setSubTab] = useState<'kb' | 'sandbox' | 'settings' | 'api_key'>('kb');
  const [loading, setLoading] = useState(true);
  const [entries, setEntries] = useState<AssistantKbEntry[]>([]);
  const [config, setConfig] = useState<AssistantConfig>(DEFAULT_ASSISTANT_CONFIG);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');

  // Editor modal
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [formState, setFormState] = useState<EntryFormState>(EMPTY_FORM);
  const [savingEntry, setSavingEntry] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  // Settings & Super Admin visibility control
  const [settingsDraft, setSettingsDraft] = useState<AssistantConfig>(DEFAULT_ASSISTANT_CONFIG);
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingVisibility, setTogglingVisibility] = useState(false);

  // Super Admin Exclusive Server-Side API Key & Environment Variable state
  const [apiKeyStatus, setApiKeyStatus] = useState<AssistantApiKeyStatus | null>(null);
  const [loadingApiKeyStatus, setLoadingApiKeyStatus] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showDraftInput, setShowDraftInput] = useState(false);
  const [savingApiKey, setSavingApiKey] = useState(false);
  const [verifyingApiKey, setVerifyingApiKey] = useState(false);
  const [deletingApiKey, setDeletingApiKey] = useState(false);
  const [confirmDeleteApiKey, setConfirmDeleteApiKey] = useState(false);
  const [apiKeyFeedback, setApiKeyFeedback] = useState<{
    type: 'success' | 'error' | 'warning';
    message: string;
    latencyMs?: number;
  } | null>(null);

  // Sandbox Test Lab state
  const [sandboxMode, setSandboxMode] = useState<'sandbox_draft' | 'sandbox_live'>('sandbox_draft');
  const [sandboxRole, setSandboxRole] = useState<'visitor' | 'member' | 'association_admin'>('association_admin');
  const [sandboxMessages, setSandboxMessages] = useState<AssistantChatMessage[]>([]);
  const [sandboxInput, setSandboxInput] = useState('');
  const [sandboxSending, setSandboxSending] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const categoryMap = useMemo(
    () => new Map(ASSISTANT_CATEGORIES.map((c) => [c.key, c])),
    []
  );

  const loadApiKeyStatus = async () => {
    if (!isSuperAdmin) return;
    setLoadingApiKeyStatus(true);
    try {
      const st = await apiSuperAdminGetAssistantApiKeyStatus();
      setApiKeyStatus(st);
    } catch (err: any) {
      setApiKeyFeedback({
        type: 'error',
        message: err?.message || 'تعذر قراءة حالة مفتاح API من الخادم.',
      });
    } finally {
      setLoadingApiKeyStatus(false);
    }
  };

  const loadKbData = async () => {
    setLoading(true);
    try {
      const payload = await apiAdminFetchAssistantKb();
      setEntries(payload.entries);
      setConfig(payload.config);
      setSettingsDraft(payload.config);
      if (isSuperAdmin && payload.config) {
        syncConfigToFirestoreIfSuperAdmin(payload.config).catch(() => {});
      }
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر تحميل قاعدة معرفة المساعد الذكي.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadKbData();
    if (isSuperAdmin) {
      loadApiKeyStatus();
    } else if (subTab === 'api_key') {
      setSubTab('kb');
    }
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && isSuperAdmin) {
        loadApiKeyStatus();
      }
    });
    const unsub = subscribeAssistantConfigRealtime((liveConfig) => {
      setConfig(liveConfig);
      setSettingsDraft((prev) => ({
        ...prev,
        enabled: liveConfig.enabled,
        assistantName: liveConfig.assistantName,
        kbVersion: liveConfig.kbVersion,
      }));
    });
    return () => {
      unsubAuth();
      unsub();
    };
  }, [isSuperAdmin]);

  const stats = useMemo(() => {
    const published = entries.filter((e) => e.status === 'published').length;
    const draft = entries.filter((e) => e.status === 'draft').length;
    return { total: entries.length, published, draft };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (!q) return true;
      const haystack = `${entry.title} ${entry.content} ${entry.appPath || ''} ${(entry.keywords || []).join(' ')}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [entries, searchQuery, categoryFilter, statusFilter]);

  const openCreateModal = () => {
    setFormState({ ...EMPTY_FORM });
    setIsEditorOpen(true);
  };

  const openEditModal = (entry: AssistantKbEntry) => {
    setFormState({
      id: entry.id,
      title: entry.title,
      content: entry.content,
      category: entry.category,
      entryType: entry.entryType,
      audience: entry.audience,
      appPath: entry.appPath || '',
      keywordsText: (entry.keywords || []).join('، '),
      status: entry.status,
      priority: entry.priority ?? 80,
    });
    setIsEditorOpen(true);
  };

  const handleSaveEntry = async (overrideStatus?: AssistantEntryStatus) => {
    const title = formState.title.trim();
    const content = formState.content.trim();
    if (title.length < 2 || content.length < 5) {
      onShowToast('يرجى إدخال عنوان المقال (حرفين على الأقل) والشرح/الإجابة الرسمية.', 'error');
      return;
    }

    const keywords = formState.keywordsText
      .split(/[,،\n]+/)
      .map((k) => k.trim())
      .filter(Boolean);

    const payload = {
      title,
      content,
      category: formState.category,
      entryType: formState.entryType,
      audience: formState.audience,
      appPath: formState.appPath.trim() || undefined,
      keywords,
      status: overrideStatus || formState.status,
      priority: Math.max(0, Math.min(100, Number(formState.priority) || 50)),
    };

    setSavingEntry(true);
    try {
      if (formState.id) {
        const res = await apiAdminUpdateKbEntry(formState.id, payload);
        setEntries((prev) => prev.map((item) => (item.id === res.entry.id ? res.entry : item)));
        setConfig(res.config);
        onShowToast(
          payload.status === 'published'
            ? 'تم تحديث المقال ونشره فوراً في قاعدة المعرفة.'
            : 'تم حفظ التعديل كمسودة للاختبار قبل النشر.',
          'success'
        );
      } else {
        const res = await apiAdminCreateKbEntry(payload);
        setEntries((prev) => [res.entry, ...prev]);
        setConfig(res.config);
        onShowToast(
          payload.status === 'published'
            ? 'تمت إضافة المقال ونشره فوراً لمساعدك الذكي.'
            : 'تمت إضافة المقال كمسودة. يمكنك اختباره في مختبر المساعد قبل النشر.',
          'success'
        );
      }
      setIsEditorOpen(false);
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر حفظ المقال.', 'error');
    } finally {
      setSavingEntry(false);
    }
  };

  const handleDeleteEntry = async (entry: AssistantKbEntry) => {
    setDeletingId(entry.id);
    try {
      const res = await apiAdminDeleteKbEntry(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setConfig(res.config);
      onShowToast('تم حذف المقال من قاعدة المعرفة وتحديث المساعد فوراً.', 'info');
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر حذف المقال.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handlePublishAll = async (specificIds?: string[]) => {
    setPublishing(true);
    try {
      const res = await apiAdminPublishAssistantKb(specificIds);
      setEntries(res.entries);
      setConfig(res.config);
      setSettingsDraft(res.config);
      onShowToast(res.message, 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر نشر تحديثات قاعدة المعرفة.', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleVisibility = async (nextEnabled: boolean) => {
    if (!isSuperAdmin) {
      onShowToast('التحكم في ظهور المساعد الذكي حصري للمدير العام للمنصة (Super Admin) فقط.', 'error');
      return;
    }
    if (togglingVisibility || config.enabled === nextEnabled) return;
    setTogglingVisibility(true);
    try {
      const res = await apiSuperAdminSetAssistantVisibility(nextEnabled);
      setConfig(res.config);
      setSettingsDraft(res.config);
      onShowToast(
        nextEnabled
          ? 'تم تفعيل ظهور «مساعدك الذكي» لجميع المستخدمين ومزامنته فورياً عبر المنصة.'
          : 'تم إلغاء تفعيل وإخفاء «مساعدك الذكي» عن جميع المستخدمين ومزامنة الحالة فورياً.',
        'success'
      );
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر تحديث حالة ظهور المساعد الذكي.', 'error');
    } finally {
      setTogglingVisibility(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const updatePayload: Partial<AssistantConfig> = {
        assistantName: settingsDraft.assistantName,
        welcomeMessageAr: settingsDraft.welcomeMessageAr,
        fallbackMessageAr: settingsDraft.fallbackMessageAr,
        offTopicMessageAr: settingsDraft.offTopicMessageAr,
        supportNoteAr: settingsDraft.supportNoteAr,
      };
      if (isSuperAdmin) {
        updatePayload.enabled = settingsDraft.enabled;
      }
      const res = await apiAdminUpdateAssistantConfig(updatePayload);
      setConfig(res.config);
      setSettingsDraft(res.config);
      onShowToast(`تم حفظ وتطبيق إعدادات «${res.config.assistantName || 'مساعدك الذكي'}» بنجاح.`, 'success');
    } catch (err: any) {
      onShowToast(err?.message || 'تعذر حفظ إعدادات المساعد.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  // Super Admin Exclusive API Key handlers (write-only; never persisted in browser)
  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setApiKeyFeedback({
        type: 'error',
        message: 'يرجى إدخال مفتاح API الجديد قبل الحفظ.',
      });
      return;
    }
    setSavingApiKey(true);
    setApiKeyFeedback(null);
    setConfirmDeleteApiKey(false);
    try {
      const res = await apiSuperAdminSaveAssistantApiKey(trimmed);
      if (res.storageVerified === false) {
        const errMsg = 'تعذر التحقق من اكتمال الحفظ الدائم للمفتاح على الخادم. يرجى المحاولة مرة أخرى.';
        setApiKeyFeedback({ type: 'error', message: errMsg });
        onShowToast(errMsg, 'error');
        return;
      }
      // Immediately wipe secret from React state & DOM after verified persistence on server
      setApiKeyInput('');
      setShowDraftInput(false);
      if (res.apiKeyStatus) {
        setApiKeyStatus(res.apiKeyStatus);
      }
      setApiKeyFeedback({
        type: res.verified ? 'success' : 'warning',
        message: res.message,
        latencyMs: res.latencyMs,
      });
      onShowToast(res.message, res.verified ? 'success' : 'info');
    } catch (err: any) {
      if (err?.apiKeyStatus) {
        setApiKeyStatus(err.apiKeyStatus);
      }
      const msg = err?.message || 'تعذر التحقق من صحة المفتاح أو حفظه على الخادم.';
      setApiKeyFeedback({ type: 'error', message: msg });
      onShowToast(msg, 'error');
    } finally {
      setSavingApiKey(false);
    }
  };

  const handleVerifyApiKey = async () => {
    if (!isSuperAdmin) return;
    setVerifyingApiKey(true);
    setApiKeyFeedback(null);
    try {
      const candidate = apiKeyInput.trim() || undefined;
      const res = await apiSuperAdminVerifyAssistantApiKey(candidate);
      if (res.apiKeyStatus) {
        setApiKeyStatus(res.apiKeyStatus);
      }
      const isOk = Boolean(res.ok && res.verified);
      setApiKeyFeedback({
        type: isOk ? 'success' : res.connectionStatus === 'quota_exceeded' ? 'warning' : 'error',
        message: res.message,
        latencyMs: res.latencyMs,
      });
      onShowToast(res.message, isOk ? 'success' : 'error');
    } catch (err: any) {
      const msg = err?.message || 'تعذر اختبار الاتصال بالخادم حالياً.';
      setApiKeyFeedback({ type: 'error', message: msg });
      onShowToast(msg, 'error');
    } finally {
      setVerifyingApiKey(false);
    }
  };

  const handleDeleteApiKey = async () => {
    if (!isSuperAdmin) return;
    setDeletingApiKey(true);
    setApiKeyFeedback(null);
    try {
      const res = await apiSuperAdminDeleteAssistantApiKey();
      setApiKeyInput('');
      setShowDraftInput(false);
      setConfirmDeleteApiKey(false);
      if (res.apiKeyStatus) {
        setApiKeyStatus(res.apiKeyStatus);
      }
      setApiKeyFeedback({
        type: 'success',
        message: res.message,
      });
      onShowToast(res.message, 'info');
    } catch (err: any) {
      const msg = err?.message || 'تعذر حذف المفتاح المحفوظ من الخادم.';
      setApiKeyFeedback({ type: 'error', message: msg });
      onShowToast(msg, 'error');
    } finally {
      setDeletingApiKey(false);
    }
  };

  const handleRunSandboxTest = async (promptOverride?: string) => {
    const text = (promptOverride ?? sandboxInput).trim();
    if (!text || sandboxSending) return;

    setSandboxError(null);
    const userMsg: AssistantChatMessage = {
      id: `su_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    const updated = [...sandboxMessages, userMsg];
    setSandboxMessages(updated);
    setSandboxInput('');
    setSandboxSending(true);

    try {
      const res = await apiSendAssistantChat({
        message: text,
        history: sandboxMessages.slice(-6),
        mode: sandboxMode,
        context: {
          viewScope:
            sandboxRole === 'association_admin'
              ? 'association_dashboard'
              : sandboxRole === 'member'
              ? 'association_public'
              : 'portal',
          userRole: sandboxRole,
          tenantName: sandboxRole !== 'visitor' ? 'جمعية تجريبية' : undefined,
          uiLanguage: 'ar',
        },
      });
      const botMsg: AssistantChatMessage = {
        id: `sa_${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        timestamp: new Date().toISOString(),
        sources: res.sources,
        isFallback: res.isFallback,
        isSecurityNotice: res.isSecurityNotice,
        tutorialVideo: res.tutorialVideo,
      };
      setSandboxMessages([...updated, botMsg]);
    } catch (err: any) {
      setSandboxError(err?.message || 'تعذر تشغيل الاختبار حالياً.');
    } finally {
      setSandboxSending(false);
    }
  };

  return (
    <div className="space-y-6" dir="rtl">
      {/* Top Header & Primary Actions */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              {config.assistantName || 'مساعدك الذكي'} — إدارة المساعد وقاعدة المعرفة
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              التحكم المركزي في ظهور المساعد، إدارة الأسئلة والأجوبة الرسمية وشروحات المنصة، واختبار الردود قبل النشر الفوري.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={loadKbData}
              disabled={loading}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>

            <button
              type="button"
              onClick={() => handlePublishAll()}
              disabled={publishing}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {publishing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <UploadCloud className="w-3.5 h-3.5" />
              )}
              <span>
                {stats.draft > 0
                  ? `نشر التحديثات فوراً (${stats.draft})`
                  : 'مزامنة ونشر قاعدة المعرفة'}
              </span>
            </button>

            <button
              type="button"
              onClick={openCreateModal}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة سؤال أو شرح</span>
            </button>
          </div>
        </div>

        {/* Super Admin Exclusive Visibility Control Card (Synced Immediately via Firestore) */}
        <div
          className={`mt-5 p-4 rounded-2xl border flex flex-col md:flex-row md:items-center justify-between gap-4 ${
            config.enabled
              ? 'bg-emerald-50/60 border-emerald-200'
              : 'bg-slate-50 border-slate-200'
          }`}
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                config.enabled
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-700 text-white'
              }`}
            >
              {config.enabled ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  التحكم في ظهور «{config.assistantName || 'مساعدك الذكي'}» للمستخدمين
                </h3>
                <span
                  className={`text-xs font-bold ${
                    config.enabled ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {config.enabled ? '· ظاهر ومفعّل حالياً' : '· مخفي عن جميع المستخدمين'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                يُطبق فوراً في الواجهة الرئيسية العامة للمنصة، لوحة تحكم مسؤولي الجمعيات، وواجهة المنخرطين والأعضاء مع حفظ دائم ومزامنة فورية في Firebase Firestore.
              </p>
            </div>
          </div>

          {isSuperAdmin ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                id="btn-assistant-visibility-enable"
                type="button"
                disabled={togglingVisibility || config.enabled}
                onClick={() => handleToggleVisibility(true)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  config.enabled
                    ? 'bg-emerald-600 text-white cursor-default'
                    : 'bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-600 hover:text-white cursor-pointer'
                } disabled:opacity-75`}
              >
                {togglingVisibility && !config.enabled ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                <span>تفعيل ظهور المساعد الذكي</span>
              </button>

              <button
                id="btn-assistant-visibility-disable"
                type="button"
                disabled={togglingVisibility || !config.enabled}
                onClick={() => handleToggleVisibility(false)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  !config.enabled
                    ? 'bg-slate-900 text-white cursor-default'
                    : 'bg-white border border-rose-300 text-rose-700 hover:bg-rose-600 hover:text-white cursor-pointer'
                } disabled:opacity-75`}
              >
                {togglingVisibility && config.enabled ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
                <span>إلغاء التفعيل وإخفاء المساعد</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-slate-600 bg-white border border-slate-200 rounded-xl px-3.5 py-2 shrink-0">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>التحكم في الظهور حصري للمدير العام (Super Admin)</span>
            </div>
          )}
        </div>

        {/* Clean Unboxed Metric Strip */}
        <div className="mt-5 pt-5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <p className="text-xs text-slate-500">إجمالي المقالات</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{stats.total}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">منشور ومعتمد حالياً</p>
            <p className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">{stats.published}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">مسودات بانتظار النشر</p>
            <p className="text-2xl font-bold text-amber-600 mt-1 tabular-nums">{stats.draft}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">إصدار قاعدة المعرفة</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {config.kbVersion}
            </p>
          </div>
        </div>

        {/* Sub-Navigation Segmented Control */}
        <div className="mt-5 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('kb')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'kb'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            <span>قاعدة المعرفة ({stats.total})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('sandbox')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'sandbox'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
            }`}
          >
            <FlaskConical className="w-4 h-4" />
            <span>اختبار المساعد قبل النشر</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('settings')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'settings'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
            }`}
          >
            <Sliders className="w-4 h-4" />
            <span>إعدادات وضوابط المساعد</span>
          </button>

          {isSuperAdmin && (
            <button
              id="btn-assistant-tab-api-key"
              type="button"
              onClick={() => {
                setSubTab('api_key');
                loadApiKeyStatus();
              }}
              className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'api_key'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-emerald-50 text-emerald-900 border border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              <span>مفاتيح API ومتغيرات البيئة</span>
            </button>
          )}
        </div>
      </div>

      {/* ================= TAB 1: KNOWLEDGE BASE MANAGER ================= */}
      {subTab === 'kb' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {/* Search & Filter Toolbar */}
          <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث في الأسئلة، الشروحات، المسارات أو الكلمات المفتاحية..."
                className="w-full pr-10 pl-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none text-slate-700 font-medium"
            >
              <option value="all">جميع التصنيفات ({ASSISTANT_CATEGORIES.length})</option>
              {ASSISTANT_CATEGORIES.map((cat) => (
                <option key={cat.key} value={cat.key}>
                  {cat.labelAr}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl shrink-0">
              {(['all', 'published', 'draft'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'all' ? 'الكل' : st === 'published' ? 'منشور' : 'مسودة'}
                </button>
              ))}
            </div>
          </div>

          {/* Entries List */}
          {loading ? (
            <div className="p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              <span>جاري تحميل قاعدة المعرفة...</span>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-700">
                لا توجد مقالات مطابقة لخيارات البحث الحالية.
              </p>
              <p className="text-xs text-slate-500">
                يمكنك إضافة سؤال وجواب رسمي جديد أو شرح مفصل لوظائف المنصة ليعتمد عليه المساعد الذكي.
              </p>
              <button
                type="button"
                onClick={openCreateModal}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة أول مقال</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredEntries.map((entry) => {
                const catMeta = categoryMap.get(entry.category);
                return (
                  <div
                    key={entry.id}
                    className="p-5 hover:bg-slate-50/70 transition-colors flex flex-col lg:flex-row lg:items-start justify-between gap-4"
                  >
                    <div className="space-y-2 flex-1 min-w-0">
                      {/* Title */}
                      <h3 className="text-sm font-bold text-slate-900 leading-snug">
                        {entry.title}
                      </h3>

                      {/* Clean Unboxed Metadata Line */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                        <span className={entry.status === 'published' ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                          {entry.status === 'published' ? 'منشور ومعتمد' : 'مسودة (قبل النشر)'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{catMeta?.labelAr || entry.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ENTRY_TYPE_LABELS[entry.entryType]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{AUDIENCE_LABELS[entry.audience]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">الأولوية {entry.priority}</span>
                      </div>

                      {/* Excerpt */}
                      <p className="text-xs text-slate-600 leading-relaxed line-clamp-3 whitespace-pre-line">
                        {entry.content}
                      </p>

                      {/* In-app path */}
                      {entry.appPath && (
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 pt-1">
                          <Compass className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>المسار: {entry.appPath}</span>
                        </div>
                      )}
                    </div>

                    {/* Row Actions */}
                    <div className="flex items-center gap-2 shrink-0 self-start">
                      {entry.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => handlePublishAll([entry.id])}
                          disabled={publishing}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>نشر</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditModal(entry)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>تعديل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteEntry(entry)}
                        disabled={deletingId === entry.id}
                        className="px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {deletingId === entry.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>حذف</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: SANDBOX TEST LAB (BEFORE PUBLISH) ================= */}
      {subTab === 'sandbox' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Controls & Quick Multilingual Scenarios */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 space-y-5">
            <div>
              <h3 className="text-sm font-bold text-slate-900">إعدادات بيئة الاختبار</h3>
              <p className="text-xs text-slate-500 mt-1">
                اختبر دقة الردود واللغات وضوابط الأمان قبل نشر المسودات للزوار والجمعيات.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">نطاق قاعدة المعرفة للاختبار</label>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setSandboxMode('sandbox_draft')}
                  className={`text-start p-3 rounded-xl border text-xs transition-colors cursor-pointer ${
                    sandboxMode === 'sandbox_draft'
                      ? 'border-emerald-600 bg-emerald-50/50 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <p className="font-bold">معاينة قبل النشر (المنشور + المسودات)</p>
                  <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    يستخدم {stats.total} مقالاً ({stats.draft} مسودة غير منشورة)
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setSandboxMode('sandbox_live')}
                  className={`text-start p-3 rounded-xl border text-xs transition-colors cursor-pointer ${
                    sandboxMode === 'sandbox_live'
                      ? 'border-emerald-600 bg-emerald-50/50 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <p className="font-bold">النسخة المنشورة حالياً فقط</p>
                  <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    يستخدم {stats.published} مقالاً معتمداً ومنشوراً
                  </p>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">محاكاة دور المستخدم</label>
              <select
                value={sandboxRole}
                onChange={(e) => setSandboxRole(e.target.value as any)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500"
              >
                <option value="visitor">زائر الواجهة العامة</option>
                <option value="member">منخرط مسجل</option>
                <option value="association_admin">مسؤول جمعية (لوحة التحكم)</option>
              </select>
            </div>

            <div className="space-y-2 pt-3 border-t border-slate-100">
              <p className="text-xs font-semibold text-slate-700">سيناريوهات اختبار سريعة (7 لغات + الأمان)</p>
              <div className="space-y-1.5 max-h-72 overflow-y-auto">
                {SANDBOX_QUICK_TESTS.map((item, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => handleRunSandboxTest(item.text)}
                    disabled={sandboxSending}
                    className="w-full text-start px-3 py-2 rounded-lg border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/30 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <p className="text-[11px] font-bold text-slate-800">{item.label}</p>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">{item.text}</p>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Interactive Test Console */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col h-[620px]">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">
                  مختبر اختبار «{config.assistantName}»
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {sandboxMode === 'sandbox_draft'
                    ? 'وضع المعاينة قبل النشر (يشمل المسودات)'
                    : 'النسخة المنشورة حالياً'}{' '}
                  · الدور المحاكى: {AUDIENCE_LABELS[sandboxRole]}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {stats.draft > 0 && (
                  <button
                    type="button"
                    onClick={() => handlePublishAll()}
                    disabled={publishing}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>اعتماد ونشر ({stats.draft})</span>
                  </button>
                )}
                {sandboxMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSandboxMessages([]);
                      setSandboxError(null);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    مسح الجلسة
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-slate-50/50">
              {sandboxMessages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-2 text-slate-500">
                  <MessageSquare className="w-8 h-8 text-slate-300" />
                  <p className="text-sm font-semibold text-slate-700">
                    ابدأ اختبار المساعد الذكي هنا
                  </p>
                  <p className="text-xs leading-relaxed">
                    اطرح أي سؤال أو اختر أحد السيناريوهات الجاهزة للتأكد من جودة الإجابات، التكيف اللغوي، والتزام المساعد بقاعدة المعرفة الرسمية قبل النشر.
                  </p>
                </div>
              ) : (
                sandboxMessages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        dir="auto"
                        className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed whitespace-pre-line ${
                          isUser
                            ? 'bg-slate-900 text-white'
                            : 'bg-white text-slate-800 border border-slate-200'
                        }`}
                      >
                        {msg.content}

                        {!isUser && msg.tutorialVideo && (
                          <AssistantTutorialVideoCard video={msg.tutorialVideo} />
                        )}

                        {!isUser && (
                          <div className="mt-2.5 pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
                            {msg.isFallback && (
                              <span className="text-amber-700 font-semibold">
                                تم تفعيل الرد الرسمي لعدم توفر المعلومة
                              </span>
                            )}
                            {msg.isSecurityNotice && (
                              <span className="text-rose-700 font-semibold">
                                تم رصد وحجب بيانات حساسة تلقائياً
                              </span>
                            )}
                            {msg.sources && msg.sources.length > 0 && (
                              <span>
                                المصادر المعتمدة: {msg.sources.map((s) => s.title).join(' · ')}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {sandboxSending && (
                <div className="flex items-center gap-2 text-xs text-slate-500 bg-white border border-slate-200 rounded-xl px-4 py-2.5 w-fit">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                  <span>جاري اختبار رد المساعد...</span>
                </div>
              )}

              {sandboxError && (
                <div className="flex items-center gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{sandboxError}</span>
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleRunSandboxTest();
              }}
              className="p-3.5 bg-white border-t border-slate-200 flex items-center gap-2"
            >
              <input
                type="text"
                value={sandboxInput}
                onChange={(e) => setSandboxInput(e.target.value)}
                placeholder="اكتب سؤالاً لاختبار المساعد الذكي بأي لغة..."
                disabled={sandboxSending}
                className="flex-1 px-4 py-2.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
              />
              <button
                type="submit"
                disabled={sandboxSending || !sandboxInput.trim()}
                className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5 rotate-180" />
                <span>اختبار</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ================= TAB 3: SETTINGS & GUARDRAILS ================= */}
      {subTab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5 max-w-3xl"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h3 className="text-base font-bold text-slate-900">تفعيل ظهور المساعد الذكي للمستخدمين</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                عند التفعيل، يظهر زر «{settingsDraft.assistantName || 'مساعدك الذكي'}» العائم فوراً في الواجهة العامة ولوحات تحكم الجمعيات وواجهة المنخرطين. عند إلغاء التفعيل، يختفي فوراً عن الجميع.
              </p>
            </div>
            {isSuperAdmin ? (
              <button
                type="button"
                disabled={togglingVisibility}
                onClick={() => handleToggleVisibility(!config.enabled)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  config.enabled
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-slate-800 hover:bg-slate-900 text-white'
                }`}
              >
                {togglingVisibility ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : config.enabled ? (
                  <Eye className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
                <span>{config.enabled ? 'مفعّل وظاهر للجميع' : 'معطّل ومخفي عن الجميع'}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 shrink-0">
                <Lock className="w-3.5 h-3.5" />
                <span>حصري للمدير العام (Super Admin)</span>
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">الاسم الرسمي للمساعد</label>
            <input
              type="text"
              value={settingsDraft.assistantName}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, assistantName: e.target.value }))
              }
              maxLength={120}
              required
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">رسالة الترحيب الرسمية</label>
            <textarea
              rows={2}
              value={settingsDraft.welcomeMessageAr}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, welcomeMessageAr: e.target.value }))
              }
              maxLength={1000}
              required
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">
              الرد الرسمي عند عدم توفر المعلومة في قاعدة المعرفة
            </label>
            <textarea
              rows={2}
              value={settingsDraft.fallbackMessageAr}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, fallbackMessageAr: e.target.value }))
              }
              maxLength={1000}
              required
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">
              الرد الرسمي عند الأسئلة الخارجة عن نطاق منصة SYOMAX
            </label>
            <textarea
              rows={2}
              value={settingsDraft.offTopicMessageAr}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, offTopicMessageAr: e.target.value }))
              }
              maxLength={1000}
              required
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700">ملاحظة توجيه الدعم الرسمي</label>
            <textarea
              rows={2}
              value={settingsDraft.supportNoteAr}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, supportNoteAr: e.target.value }))
              }
              maxLength={1000}
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>ضوابط الأمان وعزل الجمعيات وحماية البيانات الحساسة مفعّلة إلزامياً على الخادم.</span>
            </div>
            <button
              type="submit"
              disabled={savingSettings}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {savingSettings ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>حفظ الإعدادات</span>
            </button>
          </div>

          {isSuperAdmin && (
            <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900">إدارة مفتاح API ومتغيرات البيئة على الخادم</p>
                  <p className="text-[11px] text-slate-500">
                    متاح حصرياً لمدير المنصة الرئيسي (Super Admin) — محفوظ بشكل مشفّر ومستقل على الخادم.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSubTab('api_key');
                  loadApiKeyStatus();
                }}
                className="px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>إدارة مفتاح API</span>
              </button>
            </div>
          )}
        </form>
      )}

      {/* ================= TAB 4: SUPER ADMIN EXCLUSIVE API KEY & ENV VARIABLES ================= */}
      {subTab === 'api_key' && isSuperAdmin && (
        <div className="space-y-5 max-w-4xl">
          {/* Header & Live Connection Status Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-100">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-slate-900 text-white flex items-center justify-center shrink-0">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">
                      إعداد وإدارة مفتاح API الخاص بالمساعد الذكي (متغيرات البيئة)
                    </h3>
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                      <Lock className="w-3 h-3" />
                      <span>Super Admin فقط</span>
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    يُربط المفتاح مباشرة بالخادم الخلفي عبر متغير بيئة مستقل (
                    <code className="font-mono text-slate-700 font-semibold">
                      SYOMAX_ASSISTANT_API_KEY
                    </code>
                    ) ويُحفظ بشكل مشفّر ودائم خارج مجلد النشر لضمان بقائه بعد تحديث الصفحة وإعادة النشر وترقية الإصدارات.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={loadApiKeyStatus}
                disabled={loadingApiKeyStatus}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 self-start"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingApiKeyStatus ? 'animate-spin' : ''}`} />
                <span>تحديث الحالة</span>
              </button>
            </div>

            {/* Live Server Status Overview */}
            {loadingApiKeyStatus && !apiKeyStatus ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                <span>جاري فحص حالة متغيرات البيئة على الخادم...</span>
              </div>
            ) : (
              <div
                className={`p-4 rounded-2xl border space-y-3 ${
                  apiKeyStatus?.configured && apiKeyStatus.connectionStatus === 'connected'
                    ? 'bg-emerald-50/70 border-emerald-200'
                    : apiKeyStatus?.configured &&
                      (apiKeyStatus.connectionStatus === 'invalid' ||
                        apiKeyStatus.connectionStatus === 'billing_depleted' ||
                        apiKeyStatus.connectionStatus === 'error')
                    ? 'bg-rose-50/70 border-rose-200'
                    : apiKeyStatus?.configured
                    ? 'bg-amber-50/60 border-amber-200'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    {apiKeyStatus?.configured && apiKeyStatus.connectionStatus === 'connected' ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    ) : apiKeyStatus?.configured &&
                      (apiKeyStatus.connectionStatus === 'invalid' ||
                        apiKeyStatus.connectionStatus === 'billing_depleted' ||
                        apiKeyStatus.connectionStatus === 'error') ? (
                      <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0" />
                    ) : (
                      <Server className="w-5 h-5 text-slate-600 shrink-0" />
                    )}
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {!apiKeyStatus?.configured
                          ? 'غير مهيأ — لا يوجد مفتاح API مفعّل على الخادم حالياً'
                          : apiKeyStatus.connectionStatus === 'connected'
                          ? 'متصل ويعمل بنجاح على الخادم'
                          : apiKeyStatus.connectionStatus === 'invalid'
                          ? 'فشل التحقق — مفتاح API غير صالح أو مرفوض'
                          : apiKeyStatus.connectionStatus === 'billing_depleted'
                          ? 'تنبيه رصيد — نفد رصيد الدفع المسبق لهذا المفتاح'
                          : apiKeyStatus.connectionStatus === 'quota_exceeded'
                          ? 'تنبيه حصة — تم بلوغ حد الاستهلاك المؤقت'
                          : 'المفتاح محفوظ على الخادم — بانتظار اختبار الاتصال'}
                      </p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {apiKeyStatus?.connectionMessage ||
                          'أدخل مفتاح API الخاص بالمساعد الذكي ثم اضغط حفظ والتحقق لتفعيله على الخادم.'}
                      </p>
                    </div>
                  </div>

                  {apiKeyStatus?.configured && (
                    <div
                      dir="ltr"
                      className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 font-mono text-xs font-bold text-slate-800 shrink-0 self-start sm:self-center select-none"
                    >
                      {apiKeyStatus.maskedKey || '••••••••••••'}
                    </div>
                  )}
                </div>

                {/* Clean Metadata Strip */}
                <div className="pt-3 border-t border-slate-200/70 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <p className="text-[11px] text-slate-500">متغير البيئة الفعّال على الخادم</p>
                    <p className="font-mono font-bold text-slate-900 mt-0.5" dir="ltr">
                      {apiKeyStatus?.activeEnvVarName || 'SYOMAX_ASSISTANT_API_KEY'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">مصدر التخزين الآمن</p>
                    <p className="font-semibold text-slate-800 mt-0.5">
                      {apiKeyStatus?.source === 'encrypted_server_vault'
                        ? 'خزنة الخادم المشفرة AES-256 + متغير بيئة مستقل'
                        : apiKeyStatus?.source === 'dedicated_env'
                        ? 'متغير بيئة سري على الخادم (SYOMAX_ASSISTANT_API_KEY)'
                        : apiKeyStatus?.source === 'gemini_env'
                        ? 'متغير البيئة الافتراضي للخادم (GEMINI_API_KEY)'
                        : apiKeyStatus?.source === 'dotenv_file'
                        ? 'ملف بيئة الخادم الآمن (.env)'
                        : 'غير مضاف بعد'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">الاستمرارية بعد إعادة النشر</p>
                    <p className="font-semibold text-emerald-800 mt-0.5">
                      {apiKeyStatus?.gcpSecretManagerSynced
                        ? 'مفعّلة (Google Cloud Secret Manager + حفظ دائم)'
                        : apiKeyStatus?.cloudVaultSynced && apiKeyStatus?.persistentMirrorActive
                        ? 'مفعّلة (خزنة سحابية مشفرة + حفظ دائم خارج مجلد النشر)'
                        : apiKeyStatus?.cloudVaultSynced
                        ? 'مفعّلة (خزنة سحابية مشفرة دائمة)'
                        : apiKeyStatus?.persistentMirrorActive
                        ? 'مفعّلة (حفظ دائم خارج مجلد النشر)'
                        : 'حفظ على خزنة الخادم المحلية'}
                    </p>
                  </div>
                </div>

                {(apiKeyStatus?.lastVerifiedAt || apiKeyStatus?.updatedAt) && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                    {apiKeyStatus.lastVerifiedAt && (
                      <span>
                        آخر فحص للاتصال:{' '}
                        <strong className="text-slate-700 font-semibold">
                          {new Date(apiKeyStatus.lastVerifiedAt).toLocaleString('ar-MA')}
                        </strong>
                      </span>
                    )}
                    {apiKeyStatus.updatedAt && apiKeyStatus.hasDedicatedVaultKey && (
                      <span>
                        آخر تحديث:{' '}
                        <strong className="text-slate-700 font-semibold">
                          {new Date(apiKeyStatus.updatedAt).toLocaleString('ar-MA')}
                        </strong>
                        {apiKeyStatus.updatedBy ? ` (${apiKeyStatus.updatedBy})` : ''}
                      </span>
                    )}
                  </div>
                )}

                {apiKeyStatus?.vaultDecryptionWarning && (
                  <div className="p-2.5 rounded-xl bg-amber-100/80 border border-amber-300 text-xs text-amber-900 font-semibold">
                    تنبيه: يرجى إعادة إدخال مفتاح API وحفظه لتحديث تشفير خزنة الخادم.
                  </div>
                )}
              </div>
            )}

            {/* Live Action Feedback Banner */}
            {apiKeyFeedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                  apiKeyFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : apiKeyFeedback.type === 'warning'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {apiKeyFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 space-y-0.5">
                  <p className="font-semibold leading-relaxed">{apiKeyFeedback.message}</p>
                  {typeof apiKeyFeedback.latencyMs === 'number' && (
                    <p className="text-[11px] opacity-80 tabular-nums">
                      زمن استجابة خادم الذكاء الاصطناعي: {apiKeyFeedback.latencyMs} مللي ثانية
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Write-Only Key Form (Save / Replace / Verify / Delete) */}
            <form onSubmit={handleSaveApiKey} className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="assistant-server-api-key-input"
                    className="block text-xs font-bold text-slate-800"
                  >
                    {apiKeyStatus?.hasDedicatedVaultKey
                      ? 'تحديث أو استبدال مفتاح API (SYOMAX_ASSISTANT_API_KEY)'
                      : 'إدخال مفتاح API الخاص بالمساعد الذكي (SYOMAX_ASSISTANT_API_KEY)'}
                  </label>
                  <span className="text-[11px] text-slate-500">
                    يُخفى تلقائياً بعد الحفظ ولا يُخزّن في المتصفح
                  </span>
                </div>

                <div className="relative">
                  <input
                    id="assistant-server-api-key-input"
                    type={showDraftInput ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    dir="ltr"
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={
                      apiKeyStatus?.configured
                        ? `${apiKeyStatus.maskedKey} — اكتب مفتاحاً جديداً لاستبداله`
                        : 'AIzaSy... (أدخل مفتاح Gemini API الصالح هنا)'
                    }
                    className="w-full pl-11 pr-4 py-3 text-sm font-mono bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDraftInput((prev) => !prev)}
                    title={showDraftInput ? 'إخفاء النص المدخل' : 'معاينة النص أثناء الكتابة'}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
                  >
                    {showDraftInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    id="btn-assistant-api-key-save"
                    type="submit"
                    disabled={savingApiKey || verifyingApiKey || deletingApiKey || !apiKeyInput.trim()}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {savingApiKey ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Save className="w-4 h-4" />
                    )}
                    <span>
                      {apiKeyStatus?.hasDedicatedVaultKey
                        ? 'تحديث والتحقق من المفتاح'
                        : 'حفظ والتحقق من المفتاح'}
                    </span>
                  </button>

                  <button
                    id="btn-assistant-api-key-verify"
                    type="button"
                    onClick={handleVerifyApiKey}
                    disabled={
                      verifyingApiKey ||
                      savingApiKey ||
                      deletingApiKey ||
                      (!apiKeyInput.trim() && !apiKeyStatus?.configured)
                    }
                    className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {verifyingApiKey ? (
                      <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                    ) : (
                      <Activity className="w-4 h-4 text-emerald-600" />
                    )}
                    <span>
                      {apiKeyInput.trim()
                        ? 'اختبار المفتاح المدخل'
                        : 'اختبار الاتصال بالمفتاح المحفوظ'}
                    </span>
                  </button>
                </div>

                {apiKeyStatus?.hasDedicatedVaultKey && !confirmDeleteApiKey && (
                  <button
                    id="btn-assistant-api-key-delete-trigger"
                    type="button"
                    onClick={() => setConfirmDeleteApiKey(true)}
                    disabled={savingApiKey || verifyingApiKey || deletingApiKey}
                    className="px-3.5 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>حذف المفتاح المحفوظ</span>
                  </button>
                )}
              </div>

              {/* Inline Confirmation Box for Deletion */}
              {confirmDeleteApiKey && (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-rose-900">
                    <p className="font-bold">تأكيد حذف مفتاح API المحفوظ من الخادم</p>
                    <p className="text-rose-700 mt-0.5">
                      سيتم مسح المفتاح نهائياً من متغير البيئة المستقل ومن خزنة الخادم الدائمة. هل تريد المتابعة؟
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteApiKey(false)}
                      disabled={deletingApiKey}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      إلغاء
                    </button>
                    <button
                      id="btn-assistant-api-key-delete-confirm"
                      type="button"
                      onClick={handleDeleteApiKey}
                      disabled={deletingApiKey}
                      className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {deletingApiKey ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>نعم، حذف المفتاح</span>
                    </button>
                  </div>
                </div>
              )}
            </form>
          </div>

          {/* Security & Persistence Architecture Guarantees */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <h4 className="text-xs font-bold text-slate-900">
                ضوابط الحماية وتخزين متغيرات البيئة على الخادم
              </h4>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                <p className="font-bold text-slate-800">عزل كامل على الخادم (Backend Only)</p>
                <p className="mt-1 leading-relaxed">
                  يُربط المفتاح بالمتغير المستقل{' '}
                  <code className="font-mono text-slate-800">SYOMAX_ASSISTANT_API_KEY</code> على
                  الخادم فقط، ولا يُرسل أبداً في كود JavaScript العام أو استجابات API أو المتصفح.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                <p className="font-bold text-slate-800">ثبات دائم بعد إعادة النشر والترقية</p>
                <p className="mt-1 leading-relaxed">
                  يُحفظ المفتاح بتشفير AES-256-GCM داخل خزنة الخادم الدائمة خارج مجلد الإصدار
                  ويُحمّل تلقائياً عند كل تشغيل للخادم بعد إعادة النشر أو تغيير الإصدار.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                <p className="font-bold text-slate-800">منع التسريب في GitHub و Firebase والسجلات</p>
                <p className="mt-1 leading-relaxed">
                  ملفات الخزنة مستثناة من Git ولا تُكتب إطلاقاً في Firestore، كما تُنقّى جميع
                  السجلات ورسائل الأخطاء تلقائياً لمنع ظهور المفتاح في أي سجل.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                <p className="font-bold text-slate-800">صلاحية حصرية لمدير المنصة الرئيسي</p>
                <p className="mt-1 leading-relaxed">
                  جميع نقاط التحكم محمية بالتحقق الخادمي الصارم لـ Super Admin فقط، مع رفض فوري
                  (401/403) لأي محاولة وصول من مسؤولي الجمعيات أو المنخرطين أو الأدمن الثانويين.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= MODAL: ADD / EDIT KB ENTRY ================= */}
      {isEditorOpen && (
        <div
          className="fixed inset-0 z-[80] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          dir="rtl"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {formState.id
                  ? 'تعديل مقال في قاعدة المعرفة'
                  : 'إضافة سؤال أو شرح رسمي جديد'}
              </h3>
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  السؤال الرسمي أو عنوان الشرح *
                </label>
                <input
                  type="text"
                  value={formState.title}
                  onChange={(e) => setFormState((p) => ({ ...p, title: e.target.value }))}
                  placeholder="مثال: كيف أضيف نشاطاً جديداً للجمعية وأرفع صور المعرض؟"
                  maxLength={300}
                  className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">التصنيف والقسم</label>
                  <select
                    value={formState.category}
                    onChange={(e) =>
                      setFormState((p) => ({
                        ...p,
                        category: e.target.value as AssistantCategoryKey,
                      }))
                    }
                    className="w-full px-3 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500"
                  >
                    {ASSISTANT_CATEGORIES.map((cat) => (
                      <option key={cat.key} value={cat.key}>
                        {cat.labelAr}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">نوع المحتوى</label>
                  <select
                    value={formState.entryType}
                    onChange={(e) =>
                      setFormState((p) => ({
                        ...p,
                        entryType: e.target.value as AssistantEntryType,
                      }))
                    }
                    className="w-full px-3 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500"
                  >
                    <option value="faq">سؤال وجواب رسمي</option>
                    <option value="guide">شرح مفصل وخطوات</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">الفئة المستهدفة</label>
                  <select
                    value={formState.audience}
                    onChange={(e) =>
                      setFormState((p) => ({
                        ...p,
                        audience: e.target.value as AssistantAudience,
                      }))
                    }
                    className="w-full px-3 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500"
                  >
                    <option value="all">جميع المستخدمين</option>
                    <option value="visitor">الزوار</option>
                    <option value="member">المنخرطون</option>
                    <option value="association_admin">مسؤولو الجمعيات</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  الإجابة الرسمية / خطوات الاستخدام المفصلة *
                </label>
                <textarea
                  rows={7}
                  value={formState.content}
                  onChange={(e) => setFormState((p) => ({ ...p, content: e.target.value }))}
                  placeholder="اكتب الشرح الرسمي الدقيق وخطوات العمل المرقمة (1، 2، 3...) كما هي معتمدة في منصة SYOMAX..."
                  maxLength={12000}
                  className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    المسار الدقيق داخل التطبيق (اختياري)
                  </label>
                  <input
                    type="text"
                    value={formState.appPath}
                    onChange={(e) => setFormState((p) => ({ ...p, appPath: e.target.value }))}
                    placeholder="مثال: لوحة تحكم الجمعية ← إدارة الأنشطة ← إضافة نشاط"
                    maxLength={300}
                    className="w-full px-3.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">الأولوية (0 - 100)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={formState.priority}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, priority: Number(e.target.value) || 0 }))
                    }
                    className="w-full px-3.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  الكلمات المفتاحية (افصل بينها بفاصلة)
                </label>
                <input
                  type="text"
                  value={formState.keywordsText}
                  onChange={(e) => setFormState((p) => ({ ...p, keywordsText: e.target.value }))}
                  placeholder="أنشطة، صور، معرض، فيديو، activities"
                  className="w-full px-3.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
                />
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold cursor-pointer"
              >
                إلغاء
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSaveEntry('draft')}
                  disabled={savingEntry}
                  className="px-4 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  حفظ كمسودة للاختبار
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveEntry('published')}
                  disabled={savingEntry}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {savingEntry ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>حفظ ونشر فوراً</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
