import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  MessageSquare,
  X,
  Send,
  Trash2,
  ShieldCheck,
  Loader2,
  Compass,
  AlertCircle,
  Minimize2,
} from 'lucide-react';
import type {
  AssistantChatMessage,
  AssistantConfig,
  AssistantContextInfo,
  Language,
} from '../types';
import {
  DEFAULT_ASSISTANT_CONFIG,
  QUICK_PROMPTS_BY_ROLE,
} from '../data/officialAssistantKnowledgeBase';
import {
  apiFetchPublicAssistantInfo,
  apiSendAssistantChat,
  clearScopedConversationLocal,
  getCachedAssistantConfig,
  loadScopedConversationLocal,
  saveCachedAssistantConfig,
  saveScopedConversationLocal,
  subscribeAssistantConfigRealtime,
  syncConversationToFirestoreIfAuthenticated,
} from '../api/assistantApi';

interface SyomaxSmartAssistantProps {
  context: AssistantContextInfo;
  lang?: Language;
  /** True when mobile BottomNav is rendered on screen so floating launcher stays safely above it */
  hasMobileBottomNav?: boolean;
  accentColor?: string;
}

/**
 * Safe lightweight formatter for assistant responses:
 * renders numbered steps, bullet points, paragraphs, and **bold** spans without raw HTML injection.
 */
function renderSafeFormattedText(text: string): React.ReactNode {
  const lines = String(text || '').split('\n');

  const renderInlineBold = (line: string, lineKey: string) => {
    const segments = line.split(/(\*\*[^*]+\*\*)/g);
    return segments.map((seg, idx) => {
      if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
        return (
          <strong key={`${lineKey}_b_${idx}`} className="font-semibold text-slate-900">
            {seg.slice(2, -2)}
          </strong>
        );
      }
      return <React.Fragment key={`${lineKey}_t_${idx}`}>{seg}</React.Fragment>;
    });
  };

  return (
    <div className="space-y-1.5 leading-relaxed">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={`sp_${idx}`} className="h-1" />;
        }
        const numberedMatch = line.match(/^(\d+)[.)\-]\s+(.*)$/);
        if (numberedMatch) {
          return (
            <div key={`num_${idx}`} className="flex items-start gap-2">
              <span className="font-mono tabular-nums text-xs font-semibold text-emerald-700 mt-0.5 shrink-0">
                {numberedMatch[1]}.
              </span>
              <span className="flex-1">{renderInlineBold(numberedMatch[2], `n_${idx}`)}</span>
            </div>
          );
        }
        const bulletMatch = line.match(/^[-•*]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={`bul_${idx}`} className="flex items-start gap-2">
              <span className="text-slate-400 mt-0.5 shrink-0" aria-hidden="true">
                ·
              </span>
              <span className="flex-1">{renderInlineBold(bulletMatch[1], `b_${idx}`)}</span>
            </div>
          );
        }
        return (
          <p key={`p_${idx}`} className="m-0">
            {renderInlineBold(line, `p_${idx}`)}
          </p>
        );
      })}
    </div>
  );
}

const UI_COPY = {
  ar: {
    launcherLabel: 'مساعدك الذكي',
    subtitlePortal: 'الدعم الرقمي الرسمي · الواجهة العامة',
    subtitleDashboard: 'الدعم الرقمي الرسمي · لوحة تحكم الجمعية',
    subtitleAssociation: 'الدعم الرقمي الرسمي · منصة الجمعية',
    subtitleMaster: 'الدعم الرقمي الرسمي · الإدارة العامة',
    inputPlaceholder: 'اكتب سؤالك بأي لغة (العربية، الدارجة، FR، EN...)',
    send: 'إرسال',
    clear: 'مسح المحادثة',
    close: 'إغلاق',
    thinking: 'جاري صياغة الإجابة الرسمية...',
    privacyNote: 'لا تشارك كلمات المرور أو رموز OTP أو بيانات البطاقات البنكية.',
    pathLabel: 'المسار داخل المنصة',
    quickTitle: 'أسئلة شائعة مقترحة',
    errorPrefix: 'تعذر إرسال الرسالة:',
  },
  fr: {
    launcherLabel: 'Votre Assistant Intelligent',
    subtitlePortal: 'Support officiel · Portail public',
    subtitleDashboard: 'Support officiel · Tableau de bord',
    subtitleAssociation: 'Support officiel · Espace association',
    subtitleMaster: 'Support officiel · Administration générale',
    inputPlaceholder: 'Posez votre question (FR, AR, Darija, EN, ES, DE, NL)...',
    send: 'Envoyer',
    clear: 'Effacer',
    close: 'Fermer',
    thinking: 'Préparation de la réponse officielle...',
    privacyNote: 'Ne partagez jamais de mot de passe, code OTP ou carte bancaire.',
    pathLabel: 'Chemin dans l’application',
    quickTitle: 'Questions rapides',
    errorPrefix: 'Erreur :',
  },
  en: {
    launcherLabel: 'Your Smart Assistant',
    subtitlePortal: 'Official Support · Public Portal',
    subtitleDashboard: 'Official Support · Association Dashboard',
    subtitleAssociation: 'Official Support · Association Space',
    subtitleMaster: 'Official Support · Platform Admin',
    inputPlaceholder: 'Ask in Arabic, Darija, French, English, Spanish, German, Dutch...',
    send: 'Send',
    clear: 'Clear chat',
    close: 'Close',
    thinking: 'Preparing official guidance...',
    privacyNote: 'Never share passwords, OTP codes, bank cards, or API keys.',
    pathLabel: 'In-app path',
    quickTitle: 'Suggested questions',
    errorPrefix: 'Error:',
  },
};

export const SyomaxSmartAssistant: React.FC<SyomaxSmartAssistantProps> = ({
  context,
  lang = 'ar',
  hasMobileBottomNav = false,
  accentColor,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [config, setConfig] = useState<AssistantConfig>(
    () => getCachedAssistantConfig() || DEFAULT_ASSISTANT_CONFIG
  );
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const uiLang: 'ar' | 'fr' | 'en' =
    lang === 'fr' ? 'fr' : lang === 'ar' ? 'ar' : 'en';
  const copy = UI_COPY[uiLang];
  const isRtl = lang === 'ar';

  const scopeTenantKey = context.tenantId || 'portal';
  const scopeRoleKey = context.userRole || 'visitor';

  // Subscribe to real-time Firestore assistant_config/main + fallback to public API
  useEffect(() => {
    let active = true;
    let receivedRealtimeConfig = false;

    const unsubscribe = subscribeAssistantConfigRealtime((liveConfig) => {
      if (!active) return;
      receivedRealtimeConfig = true;
      setConfig(liveConfig);
    });

    apiFetchPublicAssistantInfo()
      .then((info) => {
        if (active && info?.config && !receivedRealtimeConfig) {
          saveCachedAssistantConfig(info.config);
          setConfig(info.config);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Immediately close open chat dialog when Super Admin disables visibility
  useEffect(() => {
    if (!config.enabled && isOpen) {
      setIsOpen(false);
    }
  }, [config.enabled, isOpen]);

  // Load privacy-isolated conversation scoped strictly to (tenantId, userRole)
  useEffect(() => {
    const saved = loadScopedConversationLocal(scopeTenantKey, scopeRoleKey);
    setMessages(saved);
    setErrorMsg(null);
  }, [scopeTenantKey, scopeRoleKey]);

  // Scroll to bottom when new messages arrive or panel opens
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen, isSending]);

  // Focus input when opening
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  const quickPrompts = useMemo(() => {
    const roleSet = QUICK_PROMPTS_BY_ROLE[scopeRoleKey] || QUICK_PROMPTS_BY_ROLE.visitor;
    return roleSet[uiLang] || roleSet.ar;
  }, [scopeRoleKey, uiLang]);

  const contextSubtitle = useMemo(() => {
    if (context.viewScope === 'master_admin') return copy.subtitleMaster;
    if (context.viewScope === 'association_dashboard') {
      return context.tenantName
        ? `${copy.subtitleDashboard} · ${context.tenantName}`
        : copy.subtitleDashboard;
    }
    if (context.viewScope === 'association_public') {
      return context.tenantName
        ? `${copy.subtitleAssociation} · ${context.tenantName}`
        : copy.subtitleAssociation;
    }
    return copy.subtitlePortal;
  }, [context.viewScope, context.tenantName, copy]);

  const primaryBrandColor = accentColor || '#059669';

  if (!config.enabled) {
    return null;
  }

  const handleSendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? inputValue).trim();
    if (!text || isSending) return;

    setErrorMsg(null);
    const userMsg: AssistantChatMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInputValue('');
    saveScopedConversationLocal(scopeTenantKey, scopeRoleKey, nextMessages);
    setIsSending(true);

    try {
      const result = await apiSendAssistantChat({
        message: text,
        history: messages.slice(-8),
        context: {
          ...context,
          uiLanguage: lang,
        },
        mode: 'live',
      });

      const assistantMsg: AssistantChatMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: result.reply,
        timestamp: new Date().toISOString(),
        sources: result.sources,
        isFallback: result.isFallback,
        isSecurityNotice: result.isSecurityNotice,
      };

      const finalMessages = [...nextMessages, assistantMsg];
      setMessages(finalMessages);
      saveScopedConversationLocal(scopeTenantKey, scopeRoleKey, finalMessages);

      // Sync to Firestore privately if authenticated with Firebase Auth
      syncConversationToFirestoreIfAuthenticated({
        tenantId: scopeTenantKey,
        userRole: scopeRoleKey,
        messages: finalMessages,
      }).catch(() => {});
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر الاتصال بالمساعد الذكي حالياً.');
    } finally {
      setIsSending(false);
    }
  };

  const handleClearChat = () => {
    setMessages([]);
    setErrorMsg(null);
    clearScopedConversationLocal(scopeTenantKey, scopeRoleKey);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString(lang === 'ar' ? 'ar-MA' : lang, {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  // Position safely above mobile BottomNav when inside tenant storefront
  const launcherPositionClass = hasMobileBottomNav
    ? isRtl
      ? 'bottom-20 left-4 lg:bottom-6 lg:left-6'
      : 'bottom-20 right-4 lg:bottom-6 lg:right-6'
    : isRtl
    ? 'bottom-5 left-5'
    : 'bottom-5 right-5';

  const panelPositionClass = isRtl
    ? 'inset-0 sm:inset-auto sm:bottom-6 sm:left-6'
    : 'inset-0 sm:inset-auto sm:bottom-6 sm:right-6';

  return (
    <>
      {/* Floating Launcher Button */}
      {!isOpen && (
        <button
          id="syomax-assistant-launcher"
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label={config.assistantName || copy.launcherLabel}
          className={`fixed ${launcherPositionClass} z-50 flex items-center gap-2.5 px-4 py-3 rounded-2xl text-white shadow-lg border border-white/15 transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-emerald-500 cursor-pointer select-none min-h-[48px]`}
          style={{
            background: `linear-gradient(135deg, #0f172a 0%, ${primaryBrandColor} 100%)`,
          }}
        >
          <span className="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <MessageSquare className="w-4 h-4 text-white" />
          </span>
          <span className="text-xs sm:text-sm font-bold whitespace-nowrap shrink-0">
            {lang === 'ar' ? config.assistantName : copy.launcherLabel}
          </span>
        </button>
      )}

      {/* Interactive Chat Panel */}
      {isOpen && (
        <div
          id="syomax-assistant-panel"
          role="dialog"
          aria-label={config.assistantName || copy.launcherLabel}
          dir={isRtl ? 'rtl' : 'ltr'}
          className={`fixed ${panelPositionClass} z-[70] flex flex-col bg-white text-slate-900 sm:w-[410px] sm:max-w-[calc(100vw-2rem)] sm:h-[600px] sm:max-h-[calc(100vh-3rem)] sm:rounded-2xl sm:border sm:border-slate-200 shadow-2xl overflow-hidden`}
        >
          {/* Header */}
          <div className="bg-slate-900 text-white px-4 py-3.5 flex items-center justify-between gap-3 shrink-0 border-b border-slate-800">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border border-white/15"
                style={{ backgroundColor: primaryBrandColor }}
              >
                <MessageSquare className="w-5 h-5 text-white" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-white truncate">
                  {lang === 'ar' ? config.assistantName : copy.launcherLabel}
                </h2>
                <p className="text-[11px] text-slate-300 truncate mt-0.5">
                  {contextSubtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearChat}
                  title={copy.clear}
                  aria-label={copy.clear}
                  className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer min-w-[36px] min-h-[36px] flex items-center justify-center"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title={copy.close}
                aria-label={copy.close}
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer min-w-[36px] min-h-[36px] flex items-center justify-center"
              >
                <span className="hidden sm:inline">
                  <Minimize2 className="w-4 h-4" />
                </span>
                <span className="sm:hidden">
                  <X className="w-5 h-5" />
                </span>
              </button>
            </div>
          </div>

          {/* Messages Viewport */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 bg-slate-50/70">
            {/* Official Welcome Message */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs sm:text-[13px] text-slate-700 leading-relaxed" dir="auto">
                {lang === 'ar'
                  ? config.welcomeMessageAr
                  : lang === 'fr'
                  ? 'Bienvenue sur Votre Assistant Intelligent officiel pour SYOMAX. Posez-moi vos questions sur les services de la plateforme ou la gestion de votre association.'
                  : 'Welcome to Your Smart Assistant for SYOMAX. Ask me anything about platform services, features, or your association dashboard.'}
              </p>
              <div className="mt-2.5 pt-2.5 border-t border-slate-100 flex items-center gap-1.5 text-[11px] text-slate-500">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>{copy.privacyNote}</span>
              </div>
            </div>

            {/* Quick Starter Prompts (shown when conversation is empty) */}
            {messages.length === 0 && (
              <div className="space-y-2">
                <p className="text-[11px] font-semibold text-slate-500 px-1">
                  {copy.quickTitle}
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {quickPrompts.map((promptText, idx) => (
                    <button
                      key={`qp_${idx}`}
                      type="button"
                      onClick={() => handleSendMessage(promptText)}
                      disabled={isSending}
                      className="text-start px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/40 text-xs font-medium text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {promptText}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Chat Messages */}
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    dir="auto"
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] ${
                      isUser
                        ? 'bg-slate-900 text-white rounded-ee-sm'
                        : 'bg-white text-slate-800 border border-slate-200 rounded-es-sm'
                    }`}
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap leading-relaxed m-0">{msg.content}</p>
                    ) : (
                      renderSafeFormattedText(msg.content)
                    )}

                    {/* Grounded App Path References (unboxed quiet metadata) */}
                    {!isUser && msg.sources && msg.sources.some((s) => s.appPath) && (
                      <div className="mt-2.5 pt-2 border-t border-slate-100 space-y-1">
                        {msg.sources
                          .filter((s) => s.appPath)
                          .slice(0, 2)
                          .map((src) => (
                            <div
                              key={src.id}
                              className="flex items-start gap-1.5 text-[11px] text-slate-500"
                            >
                              <Compass className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                              <span>
                                {copy.pathLabel}: <span className="font-medium text-slate-700">{src.appPath}</span>
                              </span>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>

                  <span className="text-[10px] text-slate-400 mt-1 px-1 tabular-nums">
                    {formatTime(msg.timestamp)}
                  </span>
                </div>
              );
            })}

            {/* Loading Indicator */}
            {isSending && (
              <div className="flex items-center gap-2 text-xs text-slate-500 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 w-fit">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                <span>{copy.thinking}</span>
              </div>
            )}

            {/* Error Banner */}
            {errorMsg && (
              <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {copy.errorPrefix} {errorMsg}
                </span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="bg-white border-t border-slate-200 p-3 shrink-0"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                rows={1}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={copy.inputPlaceholder}
                maxLength={2500}
                disabled={isSending}
                dir="auto"
                className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:outline-none px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 max-h-28 leading-relaxed"
              />
              <button
                type="submit"
                disabled={isSending || !inputValue.trim()}
                aria-label={copy.send}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed min-h-[42px] shrink-0 whitespace-nowrap"
              >
                {isSending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className={`w-4 h-4 ${isRtl ? 'rotate-180' : ''}`} />
                )}
                <span className="hidden sm:inline">{copy.send}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
