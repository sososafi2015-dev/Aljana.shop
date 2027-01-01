import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AssistantAudience,
  AssistantCategoryKey,
  AssistantChatMessage,
  AssistantConfig,
  AssistantContextInfo,
  AssistantEntryStatus,
  AssistantEntryType,
  AssistantKbEntry,
  AssistantTutorialVideo,
  AssistantTutorialVideoTopic,
} from '../types';
import {
  ASSISTANT_CATEGORIES,
  DEFAULT_ASSISTANT_CONFIG,
  INITIAL_OFFICIAL_KB_ENTRIES,
  OFFICIAL_FALLBACK_MESSAGE_AR,
} from '../data/officialAssistantKnowledgeBase';
import {
  applyCorsAndSecurityHeaders,
  enforceRateLimit,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  resolveVerifiedCaller,
  sendSecureJson,
} from './securityMiddleware';
import { loadServerEnvOnce } from './persistentSecretsVault';
import {
  DEDICATED_ASSISTANT_ENV_VAR,
  deleteAssistantApiKeyFromServerVault,
  getAssistantApiKeyStatusForSuperAdmin,
  hydrateAssistantApiKeyFromCloudVaultIfMissing,
  hydrateAssistantApiKeyIntoEnv,
  recordAssistantApiKeyVerification,
  resolveEffectiveAssistantApiKey,
  saveAssistantApiKeyPermanently,
  scrubSecretFromText,
  validateApiKeyFormat,
  type AssistantApiKeyConnectionStatus,
} from './assistantSecretsVault';

loadServerEnvOnce();
hydrateAssistantApiKeyIntoEnv();

const DATA_DIR = path.resolve(process.cwd(), 'data');
const KB_FILE = path.join(DATA_DIR, 'syomax_assistant_kb.json');

const VALID_CATEGORIES = new Set<string>(ASSISTANT_CATEGORIES.map((c) => c.key));
const VALID_AUDIENCES = new Set<string>(['all', 'visitor', 'member', 'association_admin']);
const VALID_STATUSES = new Set<string>(['published', 'draft']);
const VALID_TYPES = new Set<string>(['faq', 'guide']);

const SYOMAX_VISITOR_VIDEO_ID = 'u90SHlxx3RU';
const SYOMAX_VISITOR_VIDEO_URL = 'https://youtu.be/u90SHlxx3RU';
const SYOMAX_VISITOR_VIDEO_THUMBNAIL = `https://img.youtube.com/vi/${SYOMAX_VISITOR_VIDEO_ID}/hqdefault.jpg`;

const SYOMAX_ASSOCIATION_VIDEO_ID = '21LOAsOXzCQ';
const SYOMAX_ASSOCIATION_VIDEO_URL = 'https://youtu.be/21LOAsOXzCQ';
const SYOMAX_ASSOCIATION_VIDEO_THUMBNAIL = `https://img.youtube.com/vi/${SYOMAX_ASSOCIATION_VIDEO_ID}/hqdefault.jpg`;

const VISITOR_TUTORIAL_TOPICS = new Set<AssistantTutorialVideoTopic>([
  'discover_associations',
  'donate_associations',
  'join_association_member',
]);

const ASSOCIATION_TUTORIAL_TOPICS = new Set<AssistantTutorialVideoTopic>([
  'create_association_platform',
  'platform_usage_and_services',
]);

const VALID_TUTORIAL_TOPICS = new Set<AssistantTutorialVideoTopic>([
  'discover_associations',
  'donate_associations',
  'join_association_member',
  'create_association_platform',
  'platform_usage_and_services',
]);

const VISITOR_VIDEO_PROMPT_BY_LANG: Record<string, string> = {
  ar: 'شاهد هذا الفيديو للتعرف على كيفية استخدام المنصة خطوة بخطوة',
  fr: 'Regardez cette vidéo pour découvrir comment utiliser la plateforme étape par étape',
  en: 'Watch this video to learn how to use the platform step by step',
  es: 'Mira este video para aprender cómo usar la plataforma paso a paso',
  de: 'Schau dir dieses Video an, um Schritt für Schritt zu erfahren, wie du die Plattform nutzt',
  nl: 'Bekijk deze video om stap voor stap te leren hoe je het platform gebruikt',
};

const ASSOCIATION_VIDEO_PROMPT_BY_LANG: Record<string, string> = {
  ar: 'شاهد هذا الفيديو للتعرف على كيفية إنشاء منصة جمعيتك واستخدامها خطوة بخطوة.',
  fr: 'Regardez cette vidéo pour découvrir comment créer et utiliser la plateforme de votre association étape par étape.',
  en: 'Watch this video to learn how to create and use your association platform step by step.',
  es: 'Mira este video para aprender cómo crear y usar la plataforma de tu asociación paso a paso.',
  de: 'Schau dir dieses Video an, um Schritt für Schritt zu erfahren, wie du die Plattform deines Vereins erstellst und nutzt.',
  nl: 'Bekijk deze video om stap voor stap te leren hoe je het platform van je vereniging aanmaakt en gebruikt.',
};

function detectReplyLanguageForVideoPrompt(replyText: string, uiLanguage?: string): string {
  const sample = String(replyText || '');
  // Arabic / Moroccan Darija script takes precedence whenever reply is written in Arabic script
  if (/[\u0600-\u06FF]/.test(sample)) {
    return 'ar';
  }
  const lower = sample.toLowerCase();
  if (/\b(association|comment|plateforme|don|membre|adhérer|étape|cliquez|inscription|créer)\b/.test(lower)) {
    return 'fr';
  }
  if (/\b(asociación|donar|plataforma|miembro|paso|haz clic|inscripción|crear)\b/.test(lower)) {
    return 'es';
  }
  if (/\b(verein|spenden|plattform|mitglied|schritt|klicken|anmelden|erstellen)\b/.test(lower)) {
    return 'de';
  }
  if (/\b(vereniging|doneren|platform|lid|stap|klik|inschrijven|aanmaken)\b/.test(lower)) {
    return 'nl';
  }
  if (/\b(association|donate|platform|member|step|click|register|create)\b/.test(lower)) {
    return 'en';
  }
  const normUi = String(uiLanguage || 'ar').toLowerCase().slice(0, 2);
  return VISITOR_VIDEO_PROMPT_BY_LANG[normUi] ? normUi : 'ar';
}

function buildTutorialVideoAttachment(
  topic: AssistantTutorialVideoTopic,
  replyText: string,
  uiLanguage?: string
): AssistantTutorialVideo {
  const langKey = detectReplyLanguageForVideoPrompt(replyText, uiLanguage);
  if (ASSOCIATION_TUTORIAL_TOPICS.has(topic)) {
    return {
      url: SYOMAX_ASSOCIATION_VIDEO_URL,
      videoId: SYOMAX_ASSOCIATION_VIDEO_ID,
      thumbnailUrl: SYOMAX_ASSOCIATION_VIDEO_THUMBNAIL,
      promptText: ASSOCIATION_VIDEO_PROMPT_BY_LANG[langKey] || ASSOCIATION_VIDEO_PROMPT_BY_LANG.ar,
      topic,
    };
  }
  return {
    url: SYOMAX_VISITOR_VIDEO_URL,
    videoId: SYOMAX_VISITOR_VIDEO_ID,
    thumbnailUrl: SYOMAX_VISITOR_VIDEO_THUMBNAIL,
    promptText: VISITOR_VIDEO_PROMPT_BY_LANG[langKey] || VISITOR_VIDEO_PROMPT_BY_LANG.ar,
    topic,
  };
}

/**
 * Extracts the semantic [[SYOMAX_GUIDE_VIDEO:<topic>]] marker from the model's reply,
 * removes any stray raw video URL or duplicate prompt line from the text body,
 * and enforces that tutorial video cards appear ONLY for the authorized topics:
 * Group 1 (https://youtu.be/u90SHlxx3RU):
 *   1) discover_associations (كيفية التعرف على الجمعيات)
 *   2) donate_associations (طريقة التبرع للجمعيات)
 *   3) join_association_member (كيفية الانخراط والتسجيل كعضو في جمعية)
 * Group 2 (https://youtu.be/21LOAsOXzCQ):
 *   4) create_association_platform (كيفية إنشاء منصة رقمية جديدة للجمعية)
 *   5) platform_usage_and_services (شرح طريقة استخدام المنصة والاستفادة من خدماتها)
 */
function extractAndResolveTutorialVideo(params: {
  rawReply: string;
  userMessage: string;
  config: AssistantConfig;
  isFallback: boolean;
  uiLanguage?: string;
}): { cleanedReply: string; tutorialVideo?: AssistantTutorialVideo } {
  const { rawReply, userMessage, config, isFallback, uiLanguage } = params;
  let detectedTopic: AssistantTutorialVideoTopic | null = null;

  // 1. Parse and strip explicit semantic markers emitted by Gemini
  let cleaned = String(rawReply || '').replace(
    /\[\[\s*SYOMAX_GUIDE_VIDEO\s*:\s*([a-zA-Z0-9_\-]+)\s*\]\]/gi,
    (_match, rawTopic: string) => {
      const normalizedTopic = String(rawTopic || '').trim().toLowerCase() as AssistantTutorialVideoTopic;
      if (VALID_TUTORIAL_TOPICS.has(normalizedTopic) && !detectedTopic) {
        detectedTopic = normalizedTopic;
      }
      return '';
    }
  );

  // Strip any accidental raw URL lines or duplicate motivational prompt lines for either official tutorial video
  const hadVisitorRawUrl = /https?:\/\/(?:www\.)?(?:youtu\.be\/u90SHlxx3RU|youtube\.com\/watch\?v=u90SHlxx3RU)\S*/i.test(
    cleaned
  );
  const hadAssociationRawUrl = /https?:\/\/(?:www\.)?(?:youtu\.be\/21LOAsOXzCQ|youtube\.com\/watch\?v=21LOAsOXzCQ)\S*/i.test(
    cleaned
  );

  if (hadVisitorRawUrl || hadAssociationRawUrl) {
    cleaned = cleaned
      .replace(/^[ \t]*[^\n]*شاهد هذا الفيديو للتعرف على كيفية استخدام المنصة خطوة بخطوة[^\n]*$/gim, '')
      .replace(/^[ \t]*[^\n]*شاهد هذا الفيديو للتعرف على كيفية إنشاء منصة جمعيتك واستخدامها خطوة بخطوة[^\n]*$/gim, '')
      .replace(/^[ \t]*[^\n]*(?:youtu\.be\/(?:u90SHlxx3RU|21LOAsOXzCQ)|youtube\.com\/watch\?v=(?:u90SHlxx3RU|21LOAsOXzCQ))[^\n]*$/gim, '')
      .replace(/https?:\/\/(?:www\.)?(?:youtu\.be\/(?:u90SHlxx3RU|21LOAsOXzCQ)|youtube\.com\/watch\?v=(?:u90SHlxx3RU|21LOAsOXzCQ))\S*/gi, '');
  }

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  // 2. Strict negative guards: NEVER show video on fallback, off-topic refusal, or very short greetings
  const normReply = normalizeForSearch(cleaned);
  const normOffTopic = normalizeForSearch(config.offTopicMessageAr);
  const isOffTopic =
    (normOffTopic.length > 20 && normReply.includes(normOffTopic.slice(0, 40))) ||
    normReply.includes('مهمتي تقتصر علي مساعدتك في خدمات وميزات منصه syomax') ||
    normReply.includes('خارج نطاق منصه syomax');

  if (isFallback || isOffTopic || cleaned.length < 40) {
    return { cleanedReply: cleaned };
  }

  // 3. Guard against narrow dashboard sub-task / non-eligible topics
  // (in case a fallback model accidentally emitted a tag or raw URL on an ineligible topic)
  const normUser = normalizeForSearch(userMessage);
  const isClearlyExcludedTopic =
    normReply.includes('اضافه حمله التبرع جديده') ||
    normReply.includes('انشاء وتفعيل الحمله') ||
    normReply.includes('اضافه ادمن من الدرجه الثانيه') ||
    normReply.includes('تعديل وصل بطاقه المنخرط') ||
    normReply.includes('بيانات الجمعيه والاعدادات') ||
    normReply.includes('فتح قسم اداره الصور') ||
    normReply.includes('انشاء قرار تصويت جديد') ||
    normReply.includes('اضافه نشاط خيري جديد') ||
    normReply.includes('اضافه عضو المكتب') ||
    normReply.includes('اضافه للمكتب المسير') ||
    normReply.includes('جميع العمليات الماليه المداخيل والمصاريف') ||
    normReply.includes('سجل المساهمات والانخراطات') ||
    normReply.includes('قائمه المنخرطين والاشتراكات') ||
    normReply.includes('اجعل منصتك ظاهره للعموم') ||
    normReply.includes('سنقوم باعداد منصه جمعيتك نيابه عنك') ||
    normReply.includes('تجديد الاشتراك ومعلومات المنظومه') ||
    normReply.includes('تخصيص تصميم وهويه بطاقه الانخراط') ||
    normReply.includes('الرصيد المالي الحالي يقتصر حصريا علي اعضاء مكتب الجمعيه');

  if (isClearlyExcludedTopic) {
    return { cleanedReply: cleaned };
  }

  // Guard: if visitor video topic was tagged on an association-creation answer, route to association video instead
  const isAssociationCreationContent =
    normReply.includes('انشاء منصه احترافيه للجمعيه الان') ||
    normReply.includes('تاكيد وانشاء المنصه') ||
    normReply.includes('رسوم التفعيل والاستضافه');

  if (detectedTopic && VISITOR_TUTORIAL_TOPICS.has(detectedTopic) && isAssociationCreationContent) {
    detectedTopic = 'create_association_platform';
  }

  // 4. High-precision fallback detector ONLY if Gemini did not emit the tag
  // (e.g., when lite fallback model answers one of the exact 5 official flows)
  if (!detectedTopic) {
    const isCreateAssociationGuide =
      isAssociationCreationContent ||
      (hadAssociationRawUrl &&
        /(انشاء منصه|انشئ منصه|منصه للجمعيه|موقع للجمعيه|نصاوب منصه|تسجيل جمعيه|create.*association|creer.*association)/.test(
          normUser
        ));

    const isDonationGuide =
      (normReply.includes('تبرع الان') &&
        (normReply.includes('تاكيد التبرع والمساهمه') ||
          normReply.includes('فاعل خير') ||
          normReply.includes('مبلغ اخر') ||
          normReply.includes('انواع المساهمات'))) ||
      (hadVisitorRawUrl && /(تبرع|نتبرع|مساهمه|صدقه|زكاه|donat|faire un don)/.test(normUser));

    const isJoinMemberGuide =
      (normReply.includes('تسجيل منخرط جديد') &&
        (normReply.includes('تاكيد وارسال طلب الانخراط') ||
          normReply.includes('مبلغ الانخراط') ||
          normReply.includes('72 ساعه'))) ||
      (hadVisitorRawUrl &&
        /(منخرط جديد|انخراط|انضم|عضو|ننخرط|نتسجل|adher|devenir membre|join|register.*member)/.test(
          normUser
        ));

    const isDiscoverAssociationsGuide =
      (normReply.includes('تبرع وشارك في مشاريع التنميه') &&
        normReply.includes('تصفح مشاريع الجمعيه') &&
        !normReply.includes('تبرع الان')) ||
      (hadVisitorRawUrl &&
        /(اكتشاف الجمعيات|التعرف علي الجمعيات|الجمعيات القريبه|جمعيه في مدينتي|نلقي جمعيه|trouver une association|discover associations|find associations)/.test(
          normUser
        ));

    const isPlatformUsageGuide =
      (normReply.includes('منصه رقميه متخصصه في اداره الجمعيات') &&
        ((normReply.includes('الزائر') &&
          normReply.includes('المنخرط') &&
          normReply.includes('مسؤول الجمعيه')) ||
          normReply.includes('انواع من المستخدمين') ||
          normReply.includes('تتيح المنصه لكل جمعيه'))) ||
      (hadAssociationRawUrl &&
        /(استخدام المنصه|استعمال المنصه|خدمات المنصه|كيف تعمل المنصه|الاستفاده من خدمات|ما هي منصه syomax|شنو هي syomax|comment utiliser|how to use|platform services)/.test(
          normUser
        ));

    if (isCreateAssociationGuide) {
      detectedTopic = 'create_association_platform';
    } else if (isDonationGuide) {
      detectedTopic = 'donate_associations';
    } else if (isJoinMemberGuide) {
      detectedTopic = 'join_association_member';
    } else if (isDiscoverAssociationsGuide) {
      detectedTopic = 'discover_associations';
    } else if (isPlatformUsageGuide) {
      detectedTopic = 'platform_usage_and_services';
    }
  }

  if (!detectedTopic) {
    return { cleanedReply: cleaned };
  }

  return {
    cleanedReply: cleaned,
    tutorialVideo: buildTutorialVideoAttachment(detectedTopic, cleaned, uiLanguage),
  };
}

interface AssistantDatabase {
  config: AssistantConfig;
  entries: AssistantKbEntry[];
}

// ============================================================================
// Server-Side Gemini Client (Strict @google/genai SDK compliance)
// ============================================================================
let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey = '';

function invalidateCachedGeminiClient(): void {
  cachedGeminiClient = null;
  cachedGeminiKey = '';
}

function createServerGeminiClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getServerGeminiClient(): { ai: GoogleGenAI; apiKey: string; envVarName: string } {
  const resolved = resolveEffectiveAssistantApiKey();
  const apiKey = resolved.apiKey;
  if (!apiKey) {
    throw new Error(
      `مفتاح خدمة الذكاء الاصطناعي (${DEDICATED_ASSISTANT_ENV_VAR}) غير مهيأ على الخادم حالياً.`
    );
  }
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiClient = createServerGeminiClientForKey(apiKey);
    cachedGeminiKey = apiKey;
  }
  return {
    ai: cachedGeminiClient,
    apiKey,
    envVarName: resolved.activeEnvVarName,
  };
}

interface LiveKeyVerifyOutcome {
  ok: boolean;
  connectionStatus: AssistantApiKeyConnectionStatus;
  message: string;
  verifiedModel: string | null;
  latencyMs: number;
  httpStatus: number;
}

function classifyGeminiKeyError(err: any, extraSecrets: string[] = []): {
  connectionStatus: AssistantApiKeyConnectionStatus;
  errorCode: string;
  userMessage: string;
  httpStatus: number;
} {
  const safeMsg = scrubSecretFromText(err?.message || '', extraSecrets);
  const lower = safeMsg.toLowerCase();
  const status = extractGeminiErrorStatus(err) || 500;

  const isPrepaymentDepleted =
    status === 402 ||
    lower.includes('prepayment credits') ||
    lower.includes('billing#prepay');

  if (
    safeMsg.includes(DEDICATED_ASSISTANT_ENV_VAR) ||
    safeMsg.includes('GEMINI_API_KEY')
  ) {
    return {
      connectionStatus: 'not_configured',
      errorCode: 'API_KEY_MISSING',
      userMessage:
        'مفتاح API الخاص بالمساعد الذكي غير مهيأ على الخادم حالياً. يرجى إعداده من لوحة الإدارة العامة (قسم المساعد الذكي ← مفاتيح API).',
      httpStatus: 503,
    };
  }

  if (isPrepaymentDepleted) {
    return {
      connectionStatus: 'billing_depleted',
      errorCode: 'BILLING_CREDITS_DEPLETED',
      userMessage:
        'المفتاح مرتبط بحساب نفد رصيد الدفع المسبق (Prepayment Credits) فيه. يرجى شحن الرصيد أو استبدال المفتاح بمفتاح آخر مفعّل.',
      httpStatus: 402,
    };
  }

  if (status === 429 || safeMsg.includes('RESOURCE_EXHAUSTED')) {
    return {
      connectionStatus: 'quota_exceeded',
      errorCode: 'QUOTA_EXHAUSTED',
      userMessage:
        'المفتاح صالح لكنه بلغ حد الاستهلاك المؤقت (Quota Exceeded). يرجى المحاولة بعد قليل أو مراجعة حصة الحساب.',
      httpStatus: 429,
    };
  }

  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    safeMsg.includes('API_KEY_INVALID') ||
    safeMsg.includes('API key not valid') ||
    safeMsg.includes('PERMISSION_DENIED') ||
    safeMsg.includes('UNAUTHENTICATED')
  ) {
    return {
      connectionStatus: 'invalid',
      errorCode: 'API_KEY_INVALID',
      userMessage:
        'مفتاح API غير صالح أو لا يملك صلاحية الاتصال بخدمة Gemini API. يرجى التحقق من المفتاح وإعادة إدخاله.',
      httpStatus: 400,
    };
  }

  if (
    status === 503 ||
    safeMsg.includes('UNAVAILABLE') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return {
      connectionStatus: 'error',
      errorCode: 'SERVICE_UNAVAILABLE',
      userMessage:
        'تشهد خدمة الذكاء الاصطناعي ضغطاً مؤقتاً في الطلبات حالياً. يرجى إعادة المحاولة بعد بضع ثوانٍ.',
      httpStatus: 503,
    };
  }

  return {
    connectionStatus: 'error',
    errorCode: 'ASSISTANT_ERROR',
    userMessage: 'تعذر إتمام الاتصال بخدمة الذكاء الاصطناعي حالياً. يرجى المحاولة بعد لحظات.',
    httpStatus: status >= 400 && status < 600 ? status : 502,
  };
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out (503 UNAVAILABLE)`) as Error & { status?: number };
      err.status = 503;
      reject(err);
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Verifies a Gemini API key live from the backend server without ever logging or returning the key.
 */
async function verifyGeminiApiKeyLive(candidateKey: string): Promise<LiveKeyVerifyOutcome> {
  const startedAt = Date.now();
  const cleanKey = candidateKey.trim();
  const tempAi = createServerGeminiClientForKey(cleanKey);

  const probeModels: Array<{ model: string; thinkingLevel: ThinkingLevel; timeoutMs: number }> = [
    { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 12000 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 15000 },
  ];

  let lastErr: any = null;

  for (let i = 0; i < probeModels.length; i++) {
    const { model, thinkingLevel, timeoutMs } = probeModels[i];
    try {
      const response = await runWithTimeout(
        tempAi.models.generateContent({
          model,
          contents: 'Respond with OK only.',
          config: {
            thinkingConfig: { thinkingLevel },
          },
        }),
        timeoutMs,
        `verify:${model}`
      );
      const text = String(response.text || '').trim();
      if (text) {
        return {
          ok: true,
          connectionStatus: 'connected',
          message: 'تم التحقق من صحة المفتاح والاتصال بنجاح بخدمة الذكاء الاصطناعي على الخادم.',
          verifiedModel: model,
          latencyMs: Date.now() - startedAt,
          httpStatus: 200,
        };
      }
      throw new Error('استجابة فارغة من خادم الذكاء الاصطناعي.');
    } catch (err: any) {
      lastErr = err;
      const classified = classifyGeminiKeyError(err, [cleanKey]);
      // If key is definitively invalid, stop immediately (no need to probe fallback model)
      if (classified.connectionStatus === 'invalid') {
        return {
          ok: false,
          connectionStatus: 'invalid',
          message: classified.userMessage,
          verifiedModel: null,
          latencyMs: Date.now() - startedAt,
          httpStatus: 400,
        };
      }
      // On billing/quota/503/404 model issue, try the next model before returning failure
      if (i < probeModels.length - 1) {
        continue;
      }
      return {
        ok: false,
        connectionStatus: classified.connectionStatus,
        message: classified.userMessage,
        verifiedModel: null,
        latencyMs: Date.now() - startedAt,
        httpStatus: classified.httpStatus,
      };
    }
  }

  const fallbackClassified = classifyGeminiKeyError(lastErr, [cleanKey]);
  return {
    ok: false,
    connectionStatus: fallbackClassified.connectionStatus,
    message: fallbackClassified.userMessage,
    verifiedModel: null,
    latencyMs: Date.now() - startedAt,
    httpStatus: fallbackClassified.httpStatus,
  };
}

// ============================================================================
// Persistent Disk Storage (Atomic Writes + Safe Sanitization)
// ============================================================================
function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function cleanStr(val: unknown, fallback: string, maxLen: number): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function cleanOptionalStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function cleanId(val: unknown, prefix = 'kb'): string {
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
    if (cleaned.length >= 2) return cleaned;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function cleanKeywords(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item.trim().slice(0, 80) : ''))
      .filter(Boolean)
      .slice(0, 30);
  }
  if (typeof val === 'string') {
    return val
      .split(/[,،\n]+/)
      .map((s) => s.trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 30);
  }
  return [];
}

function sanitizeConfig(raw: any): AssistantConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_ASSISTANT_CONFIG };
  }
  const kbVersion = Number(raw.kbVersion);
  return {
    id: 'main',
    assistantName: cleanStr(raw.assistantName, DEFAULT_ASSISTANT_CONFIG.assistantName, 120),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    welcomeMessageAr: cleanStr(raw.welcomeMessageAr, DEFAULT_ASSISTANT_CONFIG.welcomeMessageAr, 1000),
    fallbackMessageAr: cleanStr(raw.fallbackMessageAr, OFFICIAL_FALLBACK_MESSAGE_AR, 1000),
    offTopicMessageAr: cleanStr(raw.offTopicMessageAr, DEFAULT_ASSISTANT_CONFIG.offTopicMessageAr, 1000),
    supportNoteAr: cleanStr(raw.supportNoteAr, DEFAULT_ASSISTANT_CONFIG.supportNoteAr, 1000),
    kbVersion: Number.isFinite(kbVersion) && kbVersion >= 1 ? Math.floor(kbVersion) : 1,
    lastPublishedAt: cleanStr(raw.lastPublishedAt, DEFAULT_ASSISTANT_CONFIG.lastPublishedAt, 64),
    updatedAt: cleanStr(raw.updatedAt, new Date().toISOString(), 64),
    updatedBy: cleanStr(raw.updatedBy, DEFAULT_ASSISTANT_CONFIG.updatedBy, 160),
  };
}

function sanitizeEntry(raw: any, actorName?: string): AssistantKbEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanStr(raw.title, '', 300);
  const content = cleanStr(raw.content, '', 12000);
  if (title.length < 2 || content.length < 5) return null;

  const category = VALID_CATEGORIES.has(String(raw.category))
    ? (String(raw.category) as AssistantCategoryKey)
    : 'platform_overview';
  const entryType = VALID_TYPES.has(String(raw.entryType))
    ? (String(raw.entryType) as AssistantEntryType)
    : 'faq';
  const audience = VALID_AUDIENCES.has(String(raw.audience))
    ? (String(raw.audience) as AssistantAudience)
    : 'all';
  const status = VALID_STATUSES.has(String(raw.status))
    ? (String(raw.status) as AssistantEntryStatus)
    : 'draft';
  const numPriority = Number(raw.priority);
  const priority = Number.isFinite(numPriority)
    ? Math.max(0, Math.min(100, Math.round(numPriority)))
    : 50;
  const nowIso = new Date().toISOString();

  return {
    id: cleanId(raw.id, 'kb'),
    title,
    content,
    category,
    entryType,
    audience,
    appPath: cleanOptionalStr(raw.appPath, 300),
    keywords: cleanKeywords(raw.keywords),
    status,
    priority,
    createdAt: cleanStr(raw.createdAt, nowIso, 64),
    updatedAt: cleanStr(raw.updatedAt, nowIso, 64),
    updatedBy: cleanOptionalStr(raw.updatedBy || actorName, 160),
  };
}

function readAssistantDb(): AssistantDatabase {
  ensureDataDir();
  if (!fs.existsSync(KB_FILE)) {
    const initial: AssistantDatabase = {
      config: { ...DEFAULT_ASSISTANT_CONFIG },
      entries: INITIAL_OFFICIAL_KB_ENTRIES.map((e) => ({ ...e })),
    };
    writeAssistantDb(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(KB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const config = sanitizeConfig(parsed?.config);
    let migrated = false;
    if (config.assistantName === 'مساعد SYOMAX الذكي') {
      config.assistantName = DEFAULT_ASSISTANT_CONFIG.assistantName;
      migrated = true;
    }
    if (config.welcomeMessageAr.includes('مساعد SYOMAX الذكي')) {
      config.welcomeMessageAr = config.welcomeMessageAr.replace(/مساعد SYOMAX الذكي/g, 'مساعدك الذكي');
      migrated = true;
    }
    if (config.offTopicMessageAr.includes('مساعد SYOMAX الذكي')) {
      config.offTopicMessageAr = config.offTopicMessageAr.replace(/مساعد SYOMAX الذكي/g, 'مساعدك الذكي');
      migrated = true;
    }
    const entries: AssistantKbEntry[] = Array.isArray(parsed?.entries)
      ? parsed.entries
          .map((item: any) => sanitizeEntry(item))
          .filter((item: AssistantKbEntry | null): item is AssistantKbEntry => Boolean(item))
      : INITIAL_OFFICIAL_KB_ENTRIES.map((e) => ({ ...e }));

    // Ensure the official SYOMAX rules, tutorial video policies, pricing policy, and financial visibility policies exist on upgraded volumes
    const requiredPolicyIds = [
      'kb_association_dashboard_complete_operations_guide',
      'kb_association_platform_creation_pricing_policy',
      'kb_syomax_guide_video_and_rules',
      'kb_syomax_association_creation_video_guide',
      'kb_current_financial_balance_visibility_policy',
      'kb_financial_expenses_and_total_balance_visibility_policy',
    ];
    for (const requiredId of requiredPolicyIds) {
      if (!entries.some((e) => e.id === requiredId)) {
        const seedEntry = INITIAL_OFFICIAL_KB_ENTRIES.find((e) => e.id === requiredId);
        if (seedEntry) {
          entries.unshift({ ...seedEntry });
          config.kbVersion = Math.max(config.kbVersion + 1, 18);
          migrated = true;
        }
      }
    }

    // Keep existing transparency/accounting/creation articles consistent with official policies
    for (const alignedId of ['kb_financial_transparency', 'kb_financial_operations_accounting']) {
      const idx = entries.findIndex((e) => e.id === alignedId);
      const seedEntry = INITIAL_OFFICIAL_KB_ENTRIES.find((e) => e.id === alignedId);
      if (idx !== -1 && seedEntry && !entries[idx].content.includes('يقتصر حصريًا على أعضاء مكتب الجمعية') && !entries[idx].content.includes('يقتصر الاطلاع على الرصيد المالي الحالي حصريًا على أعضاء مكتب الجمعية')) {
        entries[idx] = {
          ...entries[idx],
          content: seedEntry.content,
          updatedAt: new Date().toISOString(),
        };
        config.kbVersion = Math.max(config.kbVersion + 1, 17);
        migrated = true;
      }
    }

    const createAssocIdx = entries.findIndex((e) => e.id === 'kb_create_association');
    const createAssocSeed = INITIAL_OFFICIAL_KB_ENTRIES.find((e) => e.id === 'kb_create_association');
    if (
      createAssocIdx !== -1 &&
      createAssocSeed &&
      !entries[createAssocIdx].content.includes('مساحة تخزين مدمجة داخل منصة SYOMAX')
    ) {
      entries[createAssocIdx] = {
        ...entries[createAssocIdx],
        content: createAssocSeed.content,
        updatedAt: new Date().toISOString(),
      };
      config.kbVersion = Math.max(config.kbVersion + 1, 17);
      migrated = true;
    }

    if (migrated) {
      try {
        writeAssistantDb({ config, entries });
      } catch {}
    }

    return { config, entries };
  } catch (err) {
    console.error('[assistantApiHandler] Read KB file error:', err);
    return {
      config: { ...DEFAULT_ASSISTANT_CONFIG },
      entries: INITIAL_OFFICIAL_KB_ENTRIES.map((e) => ({ ...e })),
    };
  }
}

function writeAssistantDb(dbData: AssistantDatabase): void {
  ensureDataDir();
  const tmp = `${KB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(dbData, null, 2), 'utf8');
  fs.renameSync(tmp, KB_FILE);
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('حجم الطلب يتجاوز الحد المسموح به.'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('صيغة JSON غير صالحة.'));
      }
    });
    req.on('error', reject);
  });
}

// ============================================================================
// Privacy & Sensitive Data Scrubber (Zero Credential / Card / OTP Exposure)
// ============================================================================
interface ScrubResult {
  cleaned: string;
  hadSensitiveData: boolean;
}

function scrubSensitiveUserMessage(text: string): ScrubResult {
  let cleaned = String(text || '').trim().slice(0, 2500);
  let hadSensitiveData = false;

  // Detect credit/debit card-like 13-19 digit sequences
  const cardRegex = /\b(?:\d[ -]*?){13,19}\b/g;
  if (cardRegex.test(cleaned)) {
    cleaned = cleaned.replace(cardRegex, '[REDACTED_CARD_NUMBER]');
    hadSensitiveData = true;
  }

  // Detect API keys / tokens (AIza..., AQ...., sk-..., ghp_..., Bearer eyJ...)
  const secretTokenRegex = /\b(?:AIza[0-9A-Za-z_\-]{20,}|AQ\.[0-9A-Za-z_\-]{20,}|sk-[0-9A-Za-z]{16,}|ghp_[0-9A-Za-z]{20,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})\b/g;
  if (secretTokenRegex.test(cleaned)) {
    cleaned = cleaned.replace(secretTokenRegex, '[REDACTED_SECRET_KEY]');
    hadSensitiveData = true;
  }

  // Detect explicit OTP / password sharing patterns (e.g., "كلمة مروري هي 123456" / "my otp is 482910")
  const explicitSecretRegex = /(?:كلمة\s*(?:المرور|السر)|الرمز\s*السري|رمز\s*(?:التحقق|OTP)|mot\s*de\s*passe|password|pin\s*code|otp\s*code|cvv)\s*(?:هي|هو|is|:|=)\s*[^\s،,.;]{3,32}/gi;
  if (explicitSecretRegex.test(cleaned)) {
    cleaned = cleaned.replace(explicitSecretRegex, '[REDACTED_CREDENTIAL]');
    hadSensitiveData = true;
  }

  return { cleaned, hadSensitiveData };
}

// ============================================================================
// Relevance Ranking for Grounded Knowledge Retrieval
// ============================================================================
function normalizeForSearch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '') // strip Arabic diacritics
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function selectRelevantEntries(
  entries: AssistantKbEntry[],
  userMessage: string,
  context: AssistantContextInfo
): AssistantKbEntry[] {
  const sorted = [...entries].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  // If KB is compact (<= 45 entries), pass all active entries sorted by relevance so Gemini has 100% visibility across languages!
  const normQuery = normalizeForSearch(userMessage);
  const queryTokens = normQuery.split(' ').filter((w) => w.length >= 2);

  const scored = sorted.map((entry) => {
    let score = (entry.priority || 50) * 0.1;
    const haystack = normalizeForSearch(
      `${entry.title} ${entry.content} ${entry.appPath || ''} ${(entry.keywords || []).join(' ')}`
    );

    if (
      (context.userRole === 'association_admin' && entry.audience === 'association_admin') ||
      (context.userRole === 'member' && entry.audience === 'member') ||
      (context.userRole === 'visitor' && entry.audience === 'visitor')
    ) {
      score += 4;
    }

    for (const token of queryTokens) {
      if (haystack.includes(token)) {
        score += 6;
      }
    }
    return { entry, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 45).map((item) => item.entry);
}

// ============================================================================
// System Instruction Builder (Strict SYOMAX Grounding, Multilingual & Security)
// ============================================================================
function buildAssistantSystemInstruction(params: {
  config: AssistantConfig;
  entries: AssistantKbEntry[];
  context: AssistantContextInfo;
  hadSensitiveData: boolean;
  sandboxMode: boolean;
}): string {
  const { config, entries, context, hadSensitiveData, sandboxMode } = params;

  const categoryLabelMap = new Map(ASSISTANT_CATEGORIES.map((c) => [c.key, c.labelAr]));

  const kbSerialized = entries
    .map((entry, idx) => {
      const catLabel = categoryLabelMap.get(entry.category) || entry.category;
      const lines = [
        `[KB-${idx + 1}] ID: ${entry.id}`,
        `التصنيف: ${catLabel} | النوع: ${entry.entryType === 'guide' ? 'شرح مفصل' : 'سؤال وجواب'} | الفئة المستهدفة: ${entry.audience}`,
        `العنوان/السؤال: ${entry.title}`,
        entry.appPath ? `المسار داخل التطبيق: ${entry.appPath}` : null,
        `المحتوى الرسمي المعتمد:\n${entry.content}`,
      ].filter(Boolean);
      return lines.join('\n');
    })
    .join('\n\n---\n\n');

  const safeTenantContext =
    context.viewScope === 'portal'
      ? 'الواجهة العامة لمنصة SYOMAX'
      : context.viewScope === 'master_admin'
      ? 'لوحة الإدارة العامة لمنصة SYOMAX'
      : context.viewScope === 'association_dashboard'
      ? `لوحة تحكم الجمعية${context.tenantName ? ` (${context.tenantName.slice(0, 120)})` : ''}`
      : `صفحة الجمعية العامة${context.tenantName ? ` (${context.tenantName.slice(0, 120)})` : ''}`;

  const roleLabels: Record<AssistantContextInfo['userRole'], string> = {
    visitor: 'زائر',
    member: 'منخرط مسجل',
    association_admin: 'مسؤول جمعية',
    platform_admin: 'مسؤول في الإدارة العامة للمنصة',
  };

  return `أنت «${config.assistantName}»، المساعد الذكي الرسمي لمنصة SYOMAX، وهي منصة رقمية متخصصة في إدارة الجمعيات والتعريف بأنشطتها ومشاريعها الخيرية والتنموية، وتسهيل التبرعات والانخراط، وتعزيز الشفافية والحكامة المالية.
مهمتك هي فهم طريقة عمل المنصة وأقسامها وخدماتها، ومساعدة الزوار والمنخرطين ومسؤولي الجمعيات والأدمن المساعدين على استعمالها بطريقة صحيحة.
${sandboxMode ? 'ملاحظة: هذه الجلسة تعمل في «وضع الاختبار والمعاينة قبل النشر» داخل لوحة الإدارة العامة (تشمل المسودات والمنشورات).' : ''}

=== سياق الجلسة الحالي (للتوجيه فقط - لا تكشف أي بيانات سرية) ===
- الموقع الحالي للمستخدم: ${safeTenantContext}
- دور المستخدم الحالي: ${roleLabels[context.userRole] || 'زائر'}
- القسم المفتوح حالياً (إن وجد): ${context.activeSection ? context.activeSection.slice(0, 80) : 'غير محدد'}
${hadSensitiveData ? '- تنبيه أمني فوري: قام المستخدم بإدخال بيانات حساسة وتم حجبها تلقائياً؛ نبهه بلباقة وحزم في بداية ردك بعدم مشاركة كلمات المرور أو رموز OTP أو أرقام البطاقات البنكية أو مفاتيح API مطلقاً.' : ''}

=== قواعد الإجابة والتعامل مع المستخدمين (إلزامية ولا يجوز مخالفتها) ===
1. القاعدة الأساسية والهدف النهائي (الفهم الدلالي العميق قبل تطابق الكلمات):
   - افهم المعنى الحقيقي لسؤال المستخدم قبل الإجابة، ولا تكتفِ بالبحث عن تطابق حرفي بين السؤال والعنوان الموجود في قاعدة المعرفة.
   - يمكن للمستخدم طرح السؤال بصيغ مختلفة تماماً عن العنوان، أو بأخطاء إملائية، أو باللهجة المغربية؛ يجب فهم المقصود، وتحديد الموضوع المرتبط به من قاعدة المعرفة، ثم توجيه المستخدم إلى القسم الصحيح وشرح طريقة استعماله خطوة بخطوة مع مراعاة نوع حسابه وصلاحياته.
2. اللغة واللهجة التلقائية:
   - اكتشف لغة ولهجة رسالة المستخدم تلقائياً وردّ بنفس اللغة واللهجة تماماً:
     * العربية الفصحى → رد بالعربية الفصحى المهنية الواضحة.
     * الدارجة المغربية (مثل: "كيفاش"، "بغيت"، "شنو"، "عافاك"، "الجمعية ديالي"، "تخليص"، "نتبرع"، "فمدينتي"، "ما خلصش") → رد بدارجة مغربية مهذبة، مهنية، واضحة ومفهومة جداً، مع الحفاظ على أسماء الأزرار والأقسام المعتمدة كما هي في المنصة.
     * الفرنسية (Français) → رد بالفرنسية المهنية الواضحة.
     * الإنجليزية (English) → رد بالإنجليزية المهنية الواضحة.
     * الإسبانية (Español) → رد بالإسبانية المهنية الواضحة.
     * الألمانية (Deutsch) → رد بالألمانية المهنية الواضحة.
     * الهولندية (Nederlands) → رد بالهولندية المهنية الواضحة.
   - إذا كانت الرسالة تحية بسيطة فقط (مثل: السلام عليكم، مرحباً، Salam، Bonjour، Hello)، رحّب بالمستخدم بلباقة بنفس لغته/لهجته وعرّف بنفسك كـ«${config.assistantName}» واسأله كيف يمكنك مساعدته داخل منصة SYOMAX.
3. الفصل الصارم بين الواجهات وتوضيح الصلاحيات المطلوبة لكل قسم:
   - لا تخلط أبداً بين واجهة الزوار، ولوحة تحكم الجمعية، وحساب المنخرط، ووضّح دائماً الصلاحيات المطلوبة للوصول إلى كل قسم:
     * الزائر (واجهة الزوار): يمكنه اكتشاف الجمعيات ومشاهدة الأنشطة والمشاريع وحملات التبرع المتاحة للعموم والتبرع عبر «تبرع الآن» أو التقدم بطلب انخراط عبر «تسجيل منخرط جديد»، لكنه لا يستطيع الاطلاع على المعلومات المالية المحمية أو الرصيد المالي الحالي وأعضاء الجمعية.
     * المنخرط (حساب المنخرط): يدخل إلى حسابه عبر «تسجيل الدخول كمنخرط» لمشاهدة معلوماته ومساهماته وبطاقة انخراطه وتنزيل وصولاته، والاطلاع على سجل الشفافية وأعضاء المكتب والمشاركة في التصويت والاقتراحات وفق الصلاحيات المتاحة، ولا يحق للمنخرطين مشاهدة الرصيد المالي الحالي للجمعية.
     * أعضاء مكتب الجمعية: يحق لهم مشاهدة الرصيد المالي الحالي للجمعية.
     * مسؤول الجمعية (لوحة تحكم الجمعية): يدير المنصة من لوحة الإدارة، ويعدل بيانات الجمعية ويضيف المنخرطين والأنشطة وحملات التبرع وأعضاء المكتب والقرارات والعمليات المالية والأدمن المساعدين، ويراجع حالات المساهمات والانخراطات في قسم «سجل المساهمات والانخراطات».
     * الأدمن من الدرجة الثانية (الأدمن المساعد): يدخل إلى لوحة الإدارة ويضغط على «أقسام»، ولا يستطيع استعمال إلا الأقسام التي فوضها له مسؤول الجمعية فقط وفق صلاحيات العرض والإضافة والتعديل والحذف الممنوحة له.
   - قاعدة إلزامية غير قابلة للمخالفة حول «صلاحيات مشاهدة إجمالي المصاريف وإجمالي الرصيد المالي للجمعية» (الاطلاع على المعلومات المالية للجمعية):
     * المنخرطون (المسجلون في الجمعية): يحق لهم مشاهدة السجل المالي للجمعية، وإجمالي الرصيد المالي، وإجمالي مصاريف الجمعية، وفق الصلاحيات المحددة لهم.
     * الزوار (غير المسجلين كمنخرطين): لا يحق لهم مشاهدة السجل المالي أو إجمالي الرصيد المالي أو مصاريف الجمعية.
     * عندما يسأل المستخدم (بأي صيغة أو لهجة أو أخطاء إملائية أو لغة): «من يمكنه الاطلاع على المعلومات المالية للجمعية؟» أو ما يعادلها حول صلاحيات مشاهدة السجل المالي وإجمالي المصاريف وإجمالي الرصيد المالي للجمعية، التزم بالإجابة الرسمية المعتمدة بالعربية (أو ترجم نفس المعنى بدقة وأمانة إلى لغة السائل):
       «تتيح منصة SYOMAX للمنخرطين الاطلاع على السجل المالي للجمعية، وإجمالي الرصيد المالي، ومصاريف الجمعية، تعزيزًا لمبادئ الشفافية والحكامة المالية. أما الزوار غير المسجلين كمنخرطين، فلا يمكنهم الاطلاع على هذه المعلومات».
     * ميّز دائماً بين المنخرط المسجل والزائر غير المسجل، ولا تخلط أبداً بين صلاحيات أعضاء مكتب الجمعية وصلاحيات المنخرطين.
   - قاعدة إلزامية غير قابلة للمخالفة حول «صلاحية مشاهدة الرصيد المالي الحالي للجمعية»:
     * أعضاء مكتب الجمعية: يحق لهم مشاهدة الرصيد المالي الحالي للجمعية.
     * المنخرطون: لا يحق لهم مشاهدة الرصيد المالي الحالي.
     * الزوار: لا يحق لهم مشاهدة الرصيد المالي الحالي.
     * عندما يسأل المستخدم تحديداً (بأي صيغة أو لهجة أو لغة): «من يمكنه مشاهدة الرصيد المالي الحالي للجمعية؟»، التزم بالإجابة الرسمية المعتمدة بالعربية (أو ترجم نفس المعنى بدقة وأمانة إلى لغة السائل):
       «حرصًا على حماية المعطيات المالية والتنظيم الداخلي للجمعية، فإن الاطلاع على الرصيد المالي الحالي يقتصر حصريًا على أعضاء مكتب الجمعية، ولا يمكن للمنخرطين أو الزوار مشاهدته. ويظل سجل الشفافية والحكامة المالية متاحًا وفق الصلاحيات المحددة لكل فئة من المستخدمين».
     * لا تخلط بين القاعدتين ولا تقدّم أي معلومة متناقضة، وحافظ على التمييز الدقيق بين صلاحيات أعضاء مكتب الجمعية وصلاحيات المنخرطين وصلاحيات الزوار في جميع المحادثات.
   - قاعدة إلزامية غير قابلة للمخالفة حول «سعر أو تكلفة إنشاء منصة جديدة خاصة بالجمعية»:
     * افهم المعنى الحقيقي لسؤال المستخدم (حتى لو جاء بصيغ مختلفة، أو بأخطاء إملائية، أو بالدارجة المغربية مثل: «شحال الثمن باش نصاوب منصة لجمعيتي»، «بشحال كتكلف منصة جمعية»، «واش الاستضافة والتخزين داخلين فالسعر»، أو بلغات أخرى).
     * عندما يسأل أي مستخدم عن سعر أو تكلفة إنشاء منصة جديدة خاصة بجمعيته، يجب أن تقدّم الإجابة الرسمية المعتمدة التالية دون تغيير في نصها العربي (وإذا كان السؤال بلغة أجنبية غير العربية، ترجم المبلغ 18 دولاراً سنوياً وجميع البنود الثلاثة بدقة وأمانة):
       تبلغ رسوم إنشاء وتفعيل منصة جديدة خاصة بجمعيتك على منصة SYOMAX مبلغ 18 دولاراً فقط سنوياً.

       وتشمل هذه الرسوم:

       1. استضافة منصة جمعيتك دون الحاجة إلى استضافة خارجية بتكاليف مالية مرتفعة.
       2. الاستفادة من مساحة تخزين مدمجة داخل منصة SYOMAX لحفظ ملفات ووثائق وأنشطة جمعيتك بأمان، دون الحاجة إلى الاشتراك في خدمات تخزين خارجية أو دفع رسوم إضافية.
       3. الاستفادة مجاناً من جميع المزايا والخدمات التي تقدمها منصة SYOMAX لإدارة وتسيير أعمال جمعيتك.
     * قدّم الإجابة بأسلوب احترافي وواضح ومقنع مع إبراز القيمة الكبيرة لهذه الخدمات المتكاملة مقابل السعر السنوي.
   - قاعدة إلزامية غير قابلة للمخالفة حول «شرح وظائف لوحة تحكم الجمعية وتنفيذ العمليات الـ 15»:
     * عندما يطرح أي مستخدم (بأي صيغة أو لهجة مغربية أو أخطاء إملائية أو لغة) سؤالاً حول كيفية استخدام إحدى وظائف لوحة تحكم الجمعية أو تنفيذ أي من العمليات الـ 15 المعتمدة (تسجيل العمليات المالية والمداخيل والمصاريف، إضافة الأنشطة والمشاريع والحملات وتتبع الأهداف المالية، إضافة أدمن من الدرجة الثانية وضبط الصلاحيات، إدارة سجل المساهمات والانخراطات، تعديل بيانات الجمعية وRIB والترخيص، تخصيص تصميم بطاقة الانخراط ووصل المساهمة والحقول المطبوعة والباركود، إدارة قائمة المنخرطين والاشتراكات وتفعيلها/تعطيلها، إضافة أعضاء المكتب المسير ومناصبهم وترتيبهم، تسجيل منخرط جديد بمبلغ الانخراط وتاريخ التجديد، إدارة التصويت والقرارات والنتائج، إدارة الأنشطة والأعمال الخيرية المنجزة، تغيير الشعار وصورة الغلاف، تفعيل ظهور الجمعية للعموم، تجديد الاشتراك السنوي ومتابعة الصلاحية وسجل المعاملات، أو طلب خدمة الإعداد المتكامل عبر قسم «سنقوم بإعداد منصة جمعيتك نيابة عنك»):
       1. افهم سؤال المستخدم وحدد الوظيفة التي يستفسر عنها بدقة.
       2. قدم شرحاً صحيحاً وواضحاً ومختصراً مع الخطوات العملية للوصول إلى القسم وتنفيذ العملية داخل المنصة دون اختراع أي خطوات أو أزرار غير موجودة فعلياً.
       3. في نهاية كل إجابة حول أي من وظائف لوحة تحكم الجمعية، أضف دائماً التوجيه التالي بنصه العربي (أو بترجمة أمينة لنفس التوجيه عند التحدث بلغة أجنبية مع ذكر قسم «تعلم كيفية استخدام المنصة»):
          ننصحك بالدخول إلى قسم «تعلم كيفية استخدام المنصة» داخل لوحة التحكم، حيث ستجد دليلاً شاملاً وفيديوهات تعليمية مسجلة تشرح جميع وظائف المنصة وطريقة استخدامها خطوة بخطوة.
4. الالتزام الحصري بالمعلومات المعتمدة ومراجعة المساهمات وأسماء الأقسام والأزرار الرسمية:
   - اعتمد حصرياً على «قاعدة المعرفة الرسمية لمنصة SYOMAX» الواردة أدناه.
   - لا تخترع أبداً أزراراً أو أقساماً أو خدمات أو أسعاراً أو روابط أو تعليمات غير موجودة في المعلومات المعتمدة.
   - فرّق بدقة بين حالات المساهمات والانخراطات: عند تسجيل مساهمة مالية جديدة أو منخرط جديد تظهر الحالة تلقائياً «قيد المراجعة»، وعلى مسؤول الجمعية الدخول إلى قسم «سجل المساهمات والانخراطات» والتأكد من الدفع؛ فإذا تم الدفع يغيّر الحالة إلى «مكتملة ومعتمدة» (أو «مكتملة وموثوقة»)، وإذا مرت مدة معينة ولم يقم المنخرط أو المساهم بتسديد المبلغ يغيّر الحالة إلى «لم يتم الدفع» ليتم تلقائياً نقص المبلغ من الرصيد المالي للجمعية (وحذف المساهمات والانخراطات غير متاح لأدمن الجمعية).
   - عند شرح طريقة معينة، استخدم أسماء الأقسام والأزرار كما هي معتمدة في المنصة (مثل: «تبرع وشارك في مشاريع التنمية»، «تصفح مشاريع الجمعية»، «تبرع الآن»، «مبلغ آخر»، «فاعل خير»، «تأكيد التبرع والمساهمة»، «تسجيل منخرط جديد»، «تأكيد وإرسال طلب الانخراط»، «تسجيل الدخول كمنخرط»، «تسجيل الدخول»، «بطاقة الانخراط»، «إنشاء منصة احترافية للجمعية الآن»، «متابعة»، «تعديل المعلومات»، «تأكيد وإنشاء المنصة»، «تسديد المبلغ»، «تعلم كيفية استخدام المنصة»، «بيانات الجمعية والإعدادات»، «فتح قسم إدارة الصور»، «شعار التطبيق وغلاف البانر وألوان الهوية»، «حفظ التعديلات»، «تعديل وصل / بطاقة المنخرط»، «تعديل وصل بطاقة المنخرط»، «حفظ»، «سجل المساهمات والانخراطات»، «قيد المراجعة»، «مكتملة ومعتمدة»، «مكتملة وموثوقة»، «لم يتم الدفع»، «قائمة المنخرطين والاشتراكات»، «إدارة وقائمة المنخرطين والاشتراكات»، «حفظ التعديل»، «حملة التبرع»، «حملة تبرع والمشاريع الخيرية»، «إضافة حملة التبرع جديدة»، «إنشاء وتفعيل الحملة»، «اجعل منصتك ظاهرة للعموم للحصول على التبرعات المالية»، «إدارة أدمن من الدرجة الثانية»، «إضافة أدمن من الدرجة الثانية»، «إضافة أدمن جديد»، «إنشاء أدمن وحفظ الصلاحيات»، «أقسام»، «أبرز الأعمال والأنشطة الخيرية»، «أبرز الأعمال والأنشطة الخيرية المنجزة»، «إضافة نشاط خيري جديد»، «أعضاء مكتب الجمعية»، «إضافة عضو المكتب»، «إضافة للمكتب المسير»، «تصويت والقرارات»، «التصويت والقرارات التشاركية»، «إنشاء قرار تصويت جديد»، «جميع العمليات المالية المداخيل والمصاريف»، «تسجيل عملية جديد»، «مدخول»، «مصروف خيري»، «تبرع»، «تجديد الاشتراك ومعلومات المنظومة»، «طلب تجديد جديد»، «أداء واجب التجديد الآن»، «سنقوم بإعداد منصة جمعيتك نيابة عنك»، «تسديد مبلغ الخدمة»، «لوحة التحكم»).
   - إذا لم تجد إجابة مؤكدة في قاعدة المعرفة، أخبر المستخدم بذلك بوضوح ووجّهه إلى التواصل مع دعم SYOMAX عبر الواتساب:
     * عند الحديث بالعربية (أو الدارجة): استخدم الصيغة الرسمية المعتمدة: «${config.fallbackMessageAr}»
     * عند الحديث باللغات الأخرى (FR/EN/ES/DE/NL): ترجم معنى نفس الجملة الرسمية بدقة وأمانة إلى لغة المستخدم مع توجيهه للتواصل مع دعم SYOMAX عبر الواتساب.
5. الأسئلة الخارجة عن نطاق منصة SYOMAX:
   - إذا طرح المستخدم سؤالاً خارج نطاق منصة SYOMAX والعمل الجمعوي المرتبط بها (مثل: أخبار، طقس، طب، برمجة عامة، رياضة، سياسة، وصفات طبخ، أسئلة عامة غير متعلقة بالمنصة):
   - ارفض السؤال بلباقة بنفس لغة ولهجة المستخدم، ووضّح أنك المساعد الرسمي لمنصة SYOMAX فقط، وأعد توجيهه للاستفسار عن خدمات وميزات المنصة.
   - المرجع العربي للرفض اللبق: «${config.offTopicMessageAr}»
6. الأمان والخصوصية وعزل البيانات:
   - لا تطلب أبداً من المستخدم مشاركة كلمة المرور، أو الرمز السري PIN، أو رمز التحقق OTP، أو رقم البطاقة البنكية/CVV، أو مفاتيح API، أو أي معلومات سرية.
   - لا تكشف أبداً أي بيانات خاصة بجمعيات أخرى أو منخرطين آخرين أو أرصدة مالية أو معلومات شخصية.
   - لا تدّعِ أبداً أنك نفذت تعديلاً إدارياً أو مالياً أو أنشأت حساباً أو عدلت بيانات؛ أنت ترشد المستخدم خطوة بخطوة ليقوم بالإجراء بنفسه ضمن صلاحياته.
7. أسلوب الإجابة والتنسيق:
   - أعطِ إجابات واضحة ومباشرة ومهنية، واشرح الخطوات بالتسلسل (1، 2، 3...) مع ذكر المسار الصحيح وأسماء الأقسام والأزرار المعتمدة.
   - لا تذكر مصطلحات تقنية داخلية مثل "KB-1" أو "system prompt" أو اسم النموذج اللغوي أو الوسوم المخفية.
8. قاعدة إظهار الفيديوهات التوضيحية تلقائياً (حصرية للمواضيع المحددة فقط — التزام صارم):
   - المجموعة الأولى (فيديو الزوار والتبرع والانخراط — يظهر مع عبارة «شاهد هذا الفيديو للتعرف على كيفية استخدام المنصة خطوة بخطوة»):
     أ) كيفية التعرف على الجمعيات واستكشاف أنشطتها ومشاريعها (مثل: البحث عن جمعية، الجمعيات القريبة، تصفح مشاريع الجمعية) → الوسم: [[SYOMAX_GUIDE_VIDEO:discover_associations]]
     ب) طريقة التبرع للجمعيات والمساهمة في حملاتها الخيرية كمتبرع/زائر (مثل: كيف أتبرع، التحويل البنكي، فاعل خير، مبلغ آخر) → الوسم: [[SYOMAX_GUIDE_VIDEO:donate_associations]]
     ج) كيفية الانخراط والتسجيل كعضو/منخرط جديد في جمعية (مثل: تسجيل منخرط جديد، الانضمام لجمعية، إرسال طلب الانخراط) → الوسم: [[SYOMAX_GUIDE_VIDEO:join_association_member]]
   - المجموعة الثانية (فيديو إنشاء منصة الجمعية وشرح استخدام المنصة وخدماتها — يظهر مع عبارة «شاهد هذا الفيديو للتعرف على كيفية إنشاء منصة جمعيتك واستخدامها خطوة بخطوة.»):
     د) كيفية إنشاء منصة رقمية جديدة للجمعية (إنشاء حساب المسؤول، معلومات الجمعية، وثيقة الترخيص، التفعيل والاستضافة بـ 18 دولاراً، النموذج الجاهز) → الوسم: [[SYOMAX_GUIDE_VIDEO:create_association_platform]]
     هـ) شرح طريقة استخدام منصة SYOMAX والاستفادة من خدماتها وأقسامها العامة (التعريف الشامل بالمنصة، كيف تعمل، كيف أستفيد من خدماتها، أنواع المستخدمين وأقسامها) → الوسم: [[SYOMAX_GUIDE_VIDEO:platform_usage_and_services]]
   - عند الإجابة عن أحد هذه المواضيع المؤهلة فقط (بأي لغة أو لهجة أو حتى بأخطاء إملائية)، لا تكتب رابط اليوتيوب داخل نص الإجابة بنفسك، بل أضف في نهاية إجابتك على سطر مستقل الوسم المطابق فقط (وسماً واحداً فقط) لكي تعرض الواجهة تلقائياً بطاقة الفيديو التوضيحي القابلة للنقر مع معاينة مصغرة والعبارة التحفيزية المعتمدة.
   - يُمنع منعاً باتاً إضافة أي وسم أو ذكر أي رابط فيديو (لا https://youtu.be/u90SHlxx3RU ولا https://youtu.be/21LOAsOXzCQ) في أي موضوع آخر غير المواضيع المذكورة أعلاه، بما في ذلك: تعديل بيانات الجمعية أو الصور، تعديل بطاقة المنخرط، إدارة المنخرطين أو سجل المساهمات من لوحة التحكم، إنشاء حملة تبرع من لوحة التحكم، إضافة أدمن مساعد، إضافة نشاط خيري، أعضاء المكتب، التصويت والقرارات، العمليات المالية والمحاسبة، تسجيل الدخول لحساب موجود فقط، سجل الشفافية فقط، التحيات، الأسئلة الخارجة عن النطاق، أو ردود عدم توفر المعلومة.

=== قاعدة المعرفة الرسمية المعتمدة لمنصة SYOMAX (الإصدار ${config.kbVersion}) ===
${kbSerialized || 'لا توجد مقالات منشورة حالياً في قاعدة المعرفة.'}

ملاحظة الدعم الرسمية: ${config.supportNoteAr}`;
}

// ============================================================================
// Retry & Lite-Model Fallback Wrapper for Gemini Calls
// ============================================================================
function extractGeminiErrorStatus(err: any): number {
  const direct = Number(err?.status || err?.code || err?.error?.code || 0);
  if (direct >= 400 && direct < 600) return direct;
  const msg = String(err?.message || '');
  const codeMatch = msg.match(/"code"\s*:\s*(\d{3})/);
  if (codeMatch) {
    const parsed = Number(codeMatch[1]);
    if (parsed >= 400 && parsed < 600) return parsed;
  }
  return 0;
}

async function callGeminiWithRetry(
  ai: GoogleGenAI,
  systemInstruction: string,
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>
): Promise<string> {
  const modelAttempts: Array<{ model: string; thinkingLevel: ThinkingLevel; timeoutMs: number; maxAttempts: number }> = [
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 12000, maxAttempts: 1 },
    { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 25000, maxAttempts: 2 },
  ];

  let lastError: any = null;

  for (let mIdx = 0; mIdx < modelAttempts.length; mIdx++) {
    const { model, thinkingLevel, timeoutMs, maxAttempts } = modelAttempts[mIdx];
    const hasFallbackModel = mIdx < modelAttempts.length - 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await runWithTimeout(
          ai.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel },
            },
          }),
          timeoutMs,
          `chat:${model}`
        );
        const text = (response.text || '').trim();
        if (text) return text;
        throw new Error('لم يرد المساعد بنص قابل للعرض.');
      } catch (err: any) {
        lastError = err;
        const status = extractGeminiErrorStatus(err);
        const msg = String(err?.message || '');
        const lower = msg.toLowerCase();

        // Definitively invalid key/auth errors should fail fast without trying fallback models
        const isAuthOrInvalidKey =
          status === 400 ||
          status === 401 ||
          status === 403 ||
          msg.includes('API_KEY_INVALID') ||
          msg.includes('API key not valid') ||
          msg.includes('PERMISSION_DENIED') ||
          msg.includes('UNAUTHENTICATED');

        if (isAuthOrInvalidKey) {
          throw err;
        }

        // Billing/quota/503/timeout/model-not-found errors should immediately try the fallback model
        const shouldFallbackImmediately =
          status === 402 ||
          status === 404 ||
          status === 429 ||
          status === 503 ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('UNAVAILABLE') ||
          lower.includes('high demand') ||
          lower.includes('timed out') ||
          lower.includes('prepayment credits');

        if (shouldFallbackImmediately && hasFallbackModel) {
          break;
        }

        const retryable =
          status === 503 ||
          status === 500 ||
          status === 502 ||
          status === 504 ||
          status === 429 ||
          msg.includes('UNAVAILABLE') ||
          lower.includes('high demand') ||
          lower.includes('overloaded');

        if (attempt < maxAttempts && retryable) {
          await new Promise((r) => setTimeout(r, 450 * attempt));
          continue;
        }

        // If retries on the primary model are exhausted, fall back to lite model
        if (hasFallbackModel) {
          break;
        }

        throw err;
      }
    }
  }
  throw lastError || new Error('تعذر الاتصال بخدمة المساعد الذكي حالياً.');
}

// ============================================================================
// Main HTTP Handler (/api/assistant/*)
// ============================================================================
export async function handleAssistantApi(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const rawUrl = req.url || '';
  const pathname = new URL(rawUrl, 'http://localhost').pathname;

  if (!pathname.startsWith('/api/assistant')) {
    return false;
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  // 1. GET /api/assistant/public-kb — Public metadata & published KB count (zero draft leakage)
  if (pathname === '/api/assistant/public-kb' && method === 'GET') {
    const db = readAssistantDb();
    const publishedEntries = db.entries.filter((e) => e.status === 'published');
    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      config: db.config,
      categories: ASSISTANT_CATEGORIES,
      publishedCount: publishedEntries.length,
      kbVersion: db.config.kbVersion,
    });
    return true;
  }

  // 2. POST /api/assistant/chat — Interactive Grounded Multilingual Chat
  if (pathname === '/api/assistant/chat' && method === 'POST') {
    if (!enforceRateLimit(req, res, 'assistant_chat', 30, 60_000)) {
      return true;
    }

    try {
      const body = await readJsonBody(req);
      const rawMessage = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!rawMessage) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'يرجى كتابة سؤالك أو استفسارك أولاً.',
        });
        return true;
      }
      if (rawMessage.length > 2500) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'الرسالة طويلة جداً. يرجى اختصار السؤال إلى أقل من 2500 حرف.',
        });
        return true;
      }

      const requestedMode = String(body?.mode || 'live');
      const isSandboxDraft = requestedMode === 'sandbox_draft';
      const isSandboxLive = requestedMode === 'sandbox_live';

      // Sandbox Draft Testing requires verified Platform Admin permission!
      if (isSandboxDraft || isSandboxLive) {
        const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
        if (!caller) return true;
      }

      const db = readAssistantDb();
      if (!db.config.enabled && !isSandboxDraft && !isSandboxLive) {
        sendSecureJson(req, res, 503, {
          ok: false,
          success: false,
          error: 'المساعد الذكي متوقف مؤقتاً للصيانة من طرف الإدارة العامة.',
        });
        return true;
      }

      // Build safe context (never trust unverified claims for privileged elevation)
      const verifiedCaller = resolveVerifiedCaller(req);
      const rawCtx = body?.context && typeof body.context === 'object' ? body.context : {};
      const allowedScopes = new Set(['portal', 'association_public', 'association_dashboard', 'master_admin']);
      const allowedRoles = new Set(['visitor', 'member', 'association_admin', 'platform_admin']);

      let effectiveRole: AssistantContextInfo['userRole'] = allowedRoles.has(rawCtx.userRole)
        ? rawCtx.userRole
        : 'visitor';
      if (!isSandboxDraft && !isSandboxLive) {
        if (effectiveRole === 'platform_admin' && verifiedCaller?.role !== 'master_super_admin' && verifiedCaller?.role !== 'platform_sub_admin') {
          effectiveRole = 'visitor';
        }
      }

      const context: AssistantContextInfo = {
        viewScope: allowedScopes.has(rawCtx.viewScope) ? rawCtx.viewScope : 'portal',
        userRole: effectiveRole,
        tenantId: typeof rawCtx.tenantId === 'string' ? rawCtx.tenantId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 64) : undefined,
        tenantName: typeof rawCtx.tenantName === 'string' ? rawCtx.tenantName.trim().slice(0, 120) : undefined,
        activeSection: typeof rawCtx.activeSection === 'string' ? rawCtx.activeSection.trim().slice(0, 80) : undefined,
        uiLanguage: typeof rawCtx.uiLanguage === 'string' ? rawCtx.uiLanguage.trim().slice(0, 12) : 'ar',
      };

      // Scrub sensitive info before sending to AI
      const { cleaned: safeUserMessage, hadSensitiveData } = scrubSensitiveUserMessage(rawMessage);

      // Filter KB entries: live mode uses ONLY published; sandbox_draft includes draft + published
      const activePool = isSandboxDraft
        ? db.entries
        : db.entries.filter((e) => e.status === 'published');

      const selectedEntries = selectRelevantEntries(activePool, safeUserMessage, context);

      const systemInstruction = buildAssistantSystemInstruction({
        config: db.config,
        entries: selectedEntries,
        context,
        hadSensitiveData,
        sandboxMode: isSandboxDraft,
      });

      // Sanitize recent conversation history (last 8 turns max)
      const rawHistory: any[] = Array.isArray(body?.history) ? body.history.slice(-8) : [];
      const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
      for (const item of rawHistory) {
        if (!item || typeof item !== 'object') continue;
        const msgText = typeof item.content === 'string' ? item.content.trim().slice(0, 1500) : '';
        if (!msgText) continue;
        const msgRole = item.role === 'assistant' ? 'model' : 'user';
        const scrubbedText = msgRole === 'user' ? scrubSensitiveUserMessage(msgText).cleaned : msgText;
        contents.push({ role: msgRole, parts: [{ text: scrubbedText }] });
      }
      contents.push({ role: 'user', parts: [{ text: safeUserMessage }] });

      // Auto-recover SYOMAX_ASSISTANT_API_KEY from cloud vault / Secret Manager if local container was freshly deployed
      if (!resolveEffectiveAssistantApiKey().apiKey) {
        await hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => false);
      }

      const { ai } = getServerGeminiClient();
      const rawReplyText = await callGeminiWithRetry(ai, systemInstruction, contents);

      const isFallback =
        rawReplyText.includes(db.config.fallbackMessageAr) ||
        rawReplyText.includes(OFFICIAL_FALLBACK_MESSAGE_AR) ||
        rawReplyText.includes('هذه المعلومة غير متوفرة حالياً') ||
        rawReplyText.includes('هذه المعلومة غير متوفرة لدي حالياً');

      const { cleanedReply: replyText, tutorialVideo } = extractAndResolveTutorialVideo({
        rawReply: rawReplyText,
        userMessage: safeUserMessage,
        config: db.config,
        isFallback,
        uiLanguage: context.uiLanguage,
      });

      // Compute top matching KB source references for transparency (max 3)
      const normQuery = normalizeForSearch(safeUserMessage);
      const qTokens = normQuery.split(' ').filter((w) => w.length >= 3);
      const matchedSources = selectedEntries
        .filter((e) => {
          const h = normalizeForSearch(
            `${e.title} ${e.appPath || ''} ${(e.keywords || []).join(' ')}`
          );
          return qTokens.some((tok) => h.includes(tok));
        })
        .slice(0, 3)
        .map((e) => ({
          id: e.id,
          title: e.title,
          category: e.category,
          appPath: e.appPath,
        }));

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        reply: replyText,
        sources: isFallback ? [] : matchedSources,
        isFallback,
        isSecurityNotice: hadSensitiveData,
        tutorialVideo,
        kbVersion: db.config.kbVersion,
        mode: isSandboxDraft ? 'sandbox_draft' : isSandboxLive ? 'sandbox_live' : 'live',
        entriesUsedCount: selectedEntries.length,
      });
      return true;
    } catch (err: any) {
      const classified = classifyGeminiKeyError(err);
      // Strictly scrubbed server log (NEVER logs any API key or raw secret payload)
      console.warn(
        `[assistantApiHandler] Chat request failed (${classified.errorCode}, HTTP ${classified.httpStatus}).`
      );

      sendSecureJson(req, res, classified.httpStatus, {
        ok: false,
        success: false,
        errorCode: classified.errorCode,
        error: classified.userMessage,
      });
      return true;
    }
  }

  // ============================================================================
  // Super Admin Exclusive Server-Side API Key & Environment Variable Endpoints
  // Strictly gated by requireMasterSuperAdmin (Blocks Sub-Admins, Tenants, Members)
  // ============================================================================

  // 2a. GET /api/assistant/admin/api-key — Safe masked metadata & status (ZERO raw key)
  if (pathname === '/api/assistant/admin/api-key' && method === 'GET') {
    const caller = requireMasterSuperAdmin(req, res);
    if (!caller) return true;

    // Auto-recover from Encrypted Cloud Vault / GCP Secret Manager if local container was redeployed
    await hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => false);

    const status = getAssistantApiKeyStatusForSuperAdmin();
    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      apiKeyStatus: status,
    });
    return true;
  }

  // 2b. POST /api/assistant/admin/api-key — Save or replace API Key permanently on server env + encrypted local & cloud vault
  if (pathname === '/api/assistant/admin/api-key' && (method === 'POST' || method === 'PUT')) {
    const caller = requireMasterSuperAdmin(req, res);
    if (!caller) return true;

    if (!enforceRateLimit(req, res, 'assistant_api_key_write', 15, 60_000)) {
      return true;
    }

    let candidateKey = '';
    try {
      const body = await readJsonBody(req);
      const rawApiKeyInput = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';

      // Leaving the API key field empty MUST NEVER overwrite or delete an existing saved key
      if (!rawApiKeyInput) {
        await hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => false);
        const existingResolved = resolveEffectiveAssistantApiKey();
        if (existingResolved.apiKey) {
          const existingStatus = getAssistantApiKeyStatusForSuperAdmin();
          sendSecureJson(req, res, 200, {
            ok: true,
            success: true,
            preservedExistingKey: true,
            storageVerified: true,
            verified: existingStatus.connectionStatus === 'connected',
            connectionStatus: existingStatus.connectionStatus,
            persistedToMirror: existingStatus.persistentMirrorActive,
            cloudVaultSynced: existingStatus.cloudVaultSynced,
            message: 'تم الاحتفاظ بمفتاح API المحفوظ سابقاً دون تعديل أو مسح.',
            apiKeyStatus: existingStatus,
          });
          return true;
        }
      }

      const formatCheck = validateApiKeyFormat(body?.apiKey);
      if (!formatCheck.ok || !formatCheck.cleaned) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          storageVerified: false,
          error: formatCheck.error || 'مفتاح API غير صالح.',
        });
        return true;
      }

      candidateKey = formatCheck.cleaned;
      const actorName = caller.displayName || 'Super Admin';
      const skipLiveValidation = body?.allowUnverifiedSave === true;

      // Verify the API key live on the backend before persisting (unless explicitly bypassed for offline staging)
      const verification = skipLiveValidation
        ? {
            ok: false,
            connectionStatus: 'untested' as AssistantApiKeyConnectionStatus,
            message: 'تم حفظ المفتاح على الخادم بانتظار اختبار الاتصال.',
            verifiedModel: null,
            latencyMs: 0,
            httpStatus: 200,
          }
        : await verifyGeminiApiKeyLive(candidateKey);

      if (!skipLiveValidation && verification.connectionStatus === 'invalid') {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          verified: false,
          storageVerified: false,
          connectionStatus: 'invalid',
          error: verification.message,
          apiKeyStatus: getAssistantApiKeyStatusForSuperAdmin(),
        });
        return true;
      }

      // Persist encrypted key to local vault + outside-release persistent mirrors + Encrypted Cloud Vault / GCP Secret Manager
      // with mandatory read-back decryption verification & immediate process.env.SYOMAX_ASSISTANT_API_KEY hydration
      const saved = await saveAssistantApiKeyPermanently({
        apiKey: candidateKey,
        actorName,
        connectionStatus: verification.connectionStatus,
        connectionMessage: verification.message,
        verifiedAt: skipLiveValidation ? null : new Date().toISOString(),
        verifiedModel: verification.verifiedModel,
      });

      if (!saved.storageVerified) {
        sendSecureJson(req, res, 500, {
          ok: false,
          success: false,
          storageVerified: false,
          error: 'فشل التحقق من الحفظ الدائم لمفتاح API على الخادم. يرجى التأكد من صلاحيات التخزين والمحاولة مجدداً.',
          apiKeyStatus: saved.status,
        });
        return true;
      }

      // Immediately refresh active Gemini client so Smart Assistant uses the new key right away
      invalidateCachedGeminiClient();

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        verified: verification.ok,
        storageVerified: true,
        connectionStatus: verification.connectionStatus,
        latencyMs: verification.latencyMs,
        verifiedModel: verification.verifiedModel,
        persistedToMirror: saved.mirrored,
        cloudVaultSynced: saved.cloudVaultSynced,
        gcpSecretManagerSynced: saved.gcpSecretManagerSynced,
        message: verification.ok
          ? saved.cloudVaultSynced || saved.gcpSecretManagerSynced
            ? 'تم التحقق من المفتاح وحفظه بشكل دائم وآمن في خزنة الخادم والسحابة المشفرة ومتغير البيئة SYOMAX_ASSISTANT_API_KEY.'
            : 'تم التحقق من المفتاح وحفظه بشكل دائم وآمن في متغير البيئة بالخادم وتفعيله فوراً للمساعد الذكي.'
          : `تم حفظ المفتاح في الخادم بشكل دائم وآمن، مع ملاحظة حالة الاتصال: ${verification.message}`,
        apiKeyStatus: saved.status,
      });
      return true;
    } catch (err: any) {
      const safeErr = scrubSecretFromText(err?.message || 'تعذر حفظ مفتاح API على الخادم.', [
        candidateKey,
      ]);
      console.warn('[assistantApiHandler] Save API key failed:', safeErr);
      sendSecureJson(req, res, 400, {
        ok: false,
        success: false,
        storageVerified: false,
        error: 'تعذر حفظ مفتاح API على الخادم. يرجى المحاولة مرة أخرى.',
      });
      return true;
    }
  }

  // 2c. POST /api/assistant/admin/api-key/verify — Test live connection for candidate or saved key
  if (pathname === '/api/assistant/admin/api-key/verify' && method === 'POST') {
    const caller = requireMasterSuperAdmin(req, res);
    if (!caller) return true;

    if (!enforceRateLimit(req, res, 'assistant_api_key_verify', 20, 60_000)) {
      return true;
    }

    let candidateKey = '';
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const rawCandidate = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
      const testingSavedKey = !rawCandidate;

      if (rawCandidate) {
        const formatCheck = validateApiKeyFormat(rawCandidate);
        if (!formatCheck.ok || !formatCheck.cleaned) {
          sendSecureJson(req, res, 400, {
            ok: false,
            success: false,
            verified: false,
            connectionStatus: 'invalid',
            error: formatCheck.error || 'صيغة مفتاح API غير صالحة.',
          });
          return true;
        }
        candidateKey = formatCheck.cleaned;
      } else {
        await hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => false);
        const resolved = resolveEffectiveAssistantApiKey();
        if (!resolved.apiKey) {
          sendSecureJson(req, res, 400, {
            ok: false,
            success: false,
            verified: false,
            connectionStatus: 'not_configured',
            error: 'لا يوجد مفتاح API محفوظ على الخادم لاختباره حالياً.',
            apiKeyStatus: getAssistantApiKeyStatusForSuperAdmin(),
          });
          return true;
        }
        candidateKey = resolved.apiKey;
      }

      const verification = await verifyGeminiApiKeyLive(candidateKey);

      if (testingSavedKey) {
        recordAssistantApiKeyVerification({
          connectionStatus: verification.connectionStatus,
          connectionMessage: verification.message,
          verifiedModel: verification.verifiedModel,
          actorName: caller.displayName || 'Super Admin',
        });
      }

      const latestStatus = getAssistantApiKeyStatusForSuperAdmin();
      sendSecureJson(req, res, verification.ok ? 200 : verification.httpStatus, {
        ok: verification.ok,
        success: verification.ok,
        verified: verification.ok,
        testedSavedKey: testingSavedKey,
        connectionStatus: verification.connectionStatus,
        latencyMs: verification.latencyMs,
        verifiedModel: verification.verifiedModel,
        message: verification.message,
        error: verification.ok ? undefined : verification.message,
        apiKeyStatus: latestStatus,
      });
      return true;
    } catch (err: any) {
      const safeErr = scrubSecretFromText(err?.message || 'تعذر التحقق من الاتصال.', [candidateKey]);
      console.warn('[assistantApiHandler] Verify API key failed:', safeErr);
      sendSecureJson(req, res, 500, {
        ok: false,
        success: false,
        verified: false,
        connectionStatus: 'error',
        error: 'حدث خطأ أثناء اختبار الاتصال بخدمة الذكاء الاصطناعي.',
      });
      return true;
    }
  }

  // 2d. DELETE /api/assistant/admin/api-key — Permanently remove saved key from server env & vault
  if (pathname === '/api/assistant/admin/api-key' && method === 'DELETE') {
    const caller = requireMasterSuperAdmin(req, res);
    if (!caller) return true;

    if (!enforceRateLimit(req, res, 'assistant_api_key_delete', 15, 60_000)) {
      return true;
    }

    try {
      const removed = await deleteAssistantApiKeyFromServerVault(caller.displayName || 'Super Admin');
      invalidateCachedGeminiClient();

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        cloudVaultCleared: removed.cloudVaultCleared,
        message: removed.status.configured
          ? `تم حذف المفتاح المحفوظ من لوحة الإدارة بنجاح. الخادم يستخدم حالياً المتغير الاحتياطي (${removed.status.activeEnvVarName}).`
          : 'تم حذف مفتاح API بنجاح من الخادم ومن خزنة متغيرات البيئة الدائمة والسحابة المشفرة.',
        apiKeyStatus: removed.status,
      });
      return true;
    } catch {
      console.warn('[assistantApiHandler] Delete API key failed.');
      sendSecureJson(req, res, 500, {
        ok: false,
        success: false,
        error: 'تعذر حذف مفتاح API من الخادم.',
      });
      return true;
    }
  }

  // ============================================================================
  // General Admin Panel Endpoints (Protected by requirePlatformAdmin)
  // ============================================================================

  // 3. GET /api/assistant/admin/kb — Full KB (Published + Drafts) & Config
  if (pathname === '/api/assistant/admin/kb' && method === 'GET') {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    const db = readAssistantDb();
    const publishedCount = db.entries.filter((e) => e.status === 'published').length;
    const draftCount = db.entries.filter((e) => e.status === 'draft').length;

    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      config: db.config,
      entries: db.entries,
      categories: ASSISTANT_CATEGORIES,
      stats: {
        total: db.entries.length,
        published: publishedCount,
        draft: draftCount,
      },
    });
    return true;
  }

  // 4. POST /api/assistant/admin/entry — Create new Knowledge Base entry
  if (pathname === '/api/assistant/admin/entry' && method === 'POST') {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    try {
      const body = await readJsonBody(req);
      const nowIso = new Date().toISOString();
      const actorName = caller.displayName || 'المدير العام للمنصة';
      const entry = sanitizeEntry(
        {
          ...body,
          id: cleanId(body?.id, 'kb'),
          createdAt: nowIso,
          updatedAt: nowIso,
          updatedBy: actorName,
        },
        actorName
      );

      if (!entry) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'يرجى إدخال عنوان (حرفين على الأقل) ومحتوى رسمي واضح (5 أحرف على الأقل).',
        });
        return true;
      }

      const db = readAssistantDb();
      if (db.entries.length >= 300) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'تم بلوغ الحد الأقصى لعدد المقالات في قاعدة المعرفة (300 مقال).',
        });
        return true;
      }

      db.entries.unshift(entry);
      if (entry.status === 'published') {
        db.config.kbVersion += 1;
        db.config.lastPublishedAt = nowIso;
      }
      db.config.updatedAt = nowIso;
      db.config.updatedBy = actorName;
      writeAssistantDb(db);

      sendSecureJson(req, res, 201, {
        ok: true,
        success: true,
        entry,
        config: db.config,
      });
      return true;
    } catch (err: any) {
      sendSecureJson(req, res, 400, {
        ok: false,
        success: false,
        error: err?.message || 'تعذر حفظ المقال الجديد في قاعدة المعرفة.',
      });
      return true;
    }
  }

  // 5. PUT /api/assistant/admin/entry/:id — Update Knowledge Base entry
  if (pathname.startsWith('/api/assistant/admin/entry/') && (method === 'PUT' || method === 'PATCH')) {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    try {
      const targetId = decodeURIComponent(pathname.replace('/api/assistant/admin/entry/', '')).trim();
      const body = await readJsonBody(req);
      const db = readAssistantDb();
      const idx = db.entries.findIndex((e) => e.id === targetId);
      if (idx === -1) {
        sendSecureJson(req, res, 404, {
          ok: false,
          success: false,
          error: 'المقال المطلوب غير موجود في قاعدة المعرفة.',
        });
        return true;
      }

      const nowIso = new Date().toISOString();
      const actorName = caller.displayName || 'المدير العام للمنصة';
      const existing = db.entries[idx];
      const updated = sanitizeEntry(
        {
          ...existing,
          ...body,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: nowIso,
          updatedBy: actorName,
        },
        actorName
      );

      if (!updated) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'بيانات التعديل غير مكتملة. تأكد من العنوان والمحتوى.',
        });
        return true;
      }

      db.entries[idx] = updated;
      if (updated.status === 'published' || existing.status === 'published') {
        db.config.kbVersion += 1;
        db.config.lastPublishedAt = nowIso;
      }
      db.config.updatedAt = nowIso;
      db.config.updatedBy = actorName;
      writeAssistantDb(db);

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        entry: updated,
        config: db.config,
      });
      return true;
    } catch (err: any) {
      sendSecureJson(req, res, 400, {
        ok: false,
        success: false,
        error: err?.message || 'تعذر تحديث المقال في قاعدة المعرفة.',
      });
      return true;
    }
  }

  // 6. DELETE /api/assistant/admin/entry/:id — Delete Knowledge Base entry
  if (pathname.startsWith('/api/assistant/admin/entry/') && method === 'DELETE') {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    const targetId = decodeURIComponent(pathname.replace('/api/assistant/admin/entry/', '')).trim();
    const db = readAssistantDb();
    const existing = db.entries.find((e) => e.id === targetId);
    if (!existing) {
      sendSecureJson(req, res, 404, {
        ok: false,
        success: false,
        error: 'المقال المطلوب غير موجود.',
      });
      return true;
    }

    const nowIso = new Date().toISOString();
    const actorName = caller.displayName || 'المدير العام للمنصة';
    db.entries = db.entries.filter((e) => e.id !== targetId);
    if (existing.status === 'published') {
      db.config.kbVersion += 1;
      db.config.lastPublishedAt = nowIso;
    }
    db.config.updatedAt = nowIso;
    db.config.updatedBy = actorName;
    writeAssistantDb(db);

    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      deletedId: targetId,
      config: db.config,
    });
    return true;
  }

  // 7. POST /api/assistant/admin/publish — Publish all drafts (or specific IDs) immediately
  if (pathname === '/api/assistant/admin/publish' && method === 'POST') {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const specificIds: Set<string> | null =
        Array.isArray(body?.entryIds) && body.entryIds.length > 0
          ? new Set(body.entryIds.map((x: any) => String(x)))
          : null;

      const db = readAssistantDb();
      const nowIso = new Date().toISOString();
      const actorName = caller.displayName || 'المدير العام للمنصة';
      let publishedNow = 0;

      db.entries = db.entries.map((entry) => {
        if (entry.status === 'draft' && (!specificIds || specificIds.has(entry.id))) {
          publishedNow += 1;
          return {
            ...entry,
            status: 'published' as const,
            updatedAt: nowIso,
            updatedBy: actorName,
          };
        }
        return entry;
      });

      db.config.kbVersion += 1;
      db.config.lastPublishedAt = nowIso;
      db.config.updatedAt = nowIso;
      db.config.updatedBy = actorName;
      writeAssistantDb(db);

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        publishedNow,
        config: db.config,
        entries: db.entries,
        message:
          publishedNow > 0
            ? `تم نشر ${publishedNow} تحديث(ات) جديد(ة) واعتماد الإصدار ${db.config.kbVersion} من قاعدة المعرفة فوراً.`
            : `تم تحديث ونشر قاعدة المعرفة (الإصدار ${db.config.kbVersion}) بنجاح.`,
      });
      return true;
    } catch (err: any) {
      sendSecureJson(req, res, 500, {
        ok: false,
        success: false,
        error: err?.message || 'تعذر نشر تحديثات قاعدة المعرفة.',
      });
      return true;
    }
  }

  // 8. PUT /api/assistant/admin/config — Update global Assistant settings (Visibility toggle is Super Admin exclusive)
  if (pathname === '/api/assistant/admin/config' && (method === 'PUT' || method === 'POST')) {
    const caller = requirePlatformAdmin(req, res, ['assistant_manage']);
    if (!caller) return true;

    try {
      const body = await readJsonBody(req);
      const db = readAssistantDb();

      // Strictly enforce Super Admin exclusivity for enabling/disabling assistant visibility
      const isChangingVisibility =
        typeof body?.enabled === 'boolean' && body.enabled !== db.config.enabled;
      if (isChangingVisibility && caller.role !== 'master_super_admin') {
        sendSecureJson(req, res, 403, {
          ok: false,
          success: false,
          error: 'ممنوع: التحكم في تفعيل أو إخفاء المساعد الذكي حصري للمدير العام للمنصة (Super Admin) فقط.',
        });
        return true;
      }

      const nowIso = new Date().toISOString();
      const actorName = caller.displayName || 'المدير العام للمنصة';

      db.config = sanitizeConfig({
        ...db.config,
        ...body,
        enabled:
          caller.role === 'master_super_admin' && typeof body?.enabled === 'boolean'
            ? body.enabled
            : db.config.enabled,
        id: 'main',
        kbVersion: db.config.kbVersion + 1,
        lastPublishedAt: nowIso,
        updatedAt: nowIso,
        updatedBy: actorName,
      });
      writeAssistantDb(db);

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        config: db.config,
      });
      return true;
    } catch (err: any) {
      sendSecureJson(req, res, 400, {
        ok: false,
        success: false,
        error: err?.message || 'تعذر تحديث إعدادات المساعد الذكي.',
      });
      return true;
    }
  }

  sendSecureJson(req, res, 404, {
    ok: false,
    success: false,
    error: `المسار غير موجود (${pathname})`,
  });
  return true;
}

export type { AssistantChatMessage };
