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
  requirePlatformAdmin,
  resolveVerifiedCaller,
  sendSecureJson,
} from './securityMiddleware';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const KB_FILE = path.join(DATA_DIR, 'syomax_assistant_kb.json');

const VALID_CATEGORIES = new Set<string>(ASSISTANT_CATEGORIES.map((c) => c.key));
const VALID_AUDIENCES = new Set<string>(['all', 'visitor', 'member', 'association_admin']);
const VALID_STATUSES = new Set<string>(['published', 'draft']);
const VALID_TYPES = new Set<string>(['faq', 'guide']);

interface AssistantDatabase {
  config: AssistantConfig;
  entries: AssistantKbEntry[];
}

// ============================================================================
// Server-Side Gemini Client (Strict @google/genai SDK compliance)
// ============================================================================
let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey = '';

function getServerGeminiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('مفتاح خدمة الذكاء الاصطناعي (GEMINI_API_KEY) غير مهيأ على الخادم حالياً.');
  }
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedGeminiKey = apiKey;
  }
  return cachedGeminiClient;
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

  // Detect API keys / tokens (AIza..., sk-..., ghp_..., Bearer eyJ...)
  const secretTokenRegex = /\b(?:AIza[0-9A-Za-z_\-]{20,}|sk-[0-9A-Za-z]{16,}|ghp_[0-9A-Za-z]{20,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})\b/g;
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

  return `أنت «${config.assistantName}»، المساعد الذكي الرسمي والحصري لمنصة SYOMAX للعمل الجمعوي.
${sandboxMode ? 'ملاحظة: هذه الجلسة تعمل في «وضع الاختبار والمعاينة قبل النشر» داخل لوحة الإدارة العامة (تشمل المسودات والمنشورات).' : ''}

=== سياق الجلسة الحالي (للتوجيه فقط - لا تكشف أي بيانات سرية) ===
- الموقع الحالي للمستخدم: ${safeTenantContext}
- دور المستخدم الحالي: ${roleLabels[context.userRole] || 'زائر'}
- القسم المفتوح حالياً (إن وجد): ${context.activeSection ? context.activeSection.slice(0, 80) : 'غير محدد'}
${hadSensitiveData ? '- تنبيه أمني فوري: قام المستخدم بإدخال بيانات حساسة وتم حجبها تلقائياً؛ نبهه بلباقة وحزم في بداية ردك بعدم مشاركة كلمات المرور أو رموز OTP أو أرقام البطاقات البنكية أو مفاتيح API مطلقاً.' : ''}

=== القواعد الإلزامية الصارمة (لا يجوز مخالفتها تحت أي ظرف) ===
1. اللغة واللهجة التلقائية:
   - اكتشف لغة ولهجة رسالة المستخدم تلقائياً وردّ بنفس اللغة واللهجة تماماً:
     * العربية الفصحى → رد بالعربية الفصحى المهنية الواضحة.
     * الدارجة المغربية (مثل: "كيفاش"، "بغيت"، "شنو"، "عافاك"، "الجمعية ديالي"، "تخليص") → رد بدارجة مغربية مهذبة، مهنية، واضحة ومفهومة جداً.
     * الفرنسية (Français) → رد بالفرنسية المهنية الواضحة.
     * الإنجليزية (English) → رد بالإنجليزية المهنية الواضحة.
     * الإسبانية (Español) → رد بالإسبانية المهنية الواضحة.
     * الألمانية (Deutsch) → رد بالألمانية المهنية الواضحة.
     * الهولندية (Nederlands) → رد بالهولندية المهنية الواضحة.
   - إذا كانت الرسالة تحية بسيطة فقط (مثل: السلام عليكم، مرحباً، Salam، Bonjour، Hello)، رحّب بالمستخدم بلباقة بنفس لغته/لهجته وعرّف بنفسك كـ«${config.assistantName}» واسأله كيف يمكنك مساعدته داخل منصة SYOMAX.

2. الدقة المطلقة والاعتماد الحصري على قاعدة المعرفة الرسمية:
   - اعتمد حصرياً على «قاعدة المعرفة الرسمية لمنصة SYOMAX» الواردة أدناه.
   - يُمنع منعاً باتاً اختراع أي ميزة أو سعر أو مبلغ مالي أو رقم حساب بنكي أو رابط خارجي أو تعليمات غير مذكورة صراحة في قاعدة المعرفة أدناه.
   - إذا لم تكن المعلومة المطلوبة متوفرة في قاعدة المعرفة أدناه، فلا تخمّن ولا تؤلّف، بل أجب بهذه الجملة الرسمية:
     * عند الحديث بالعربية (أو الدارجة): استخدم حرفياً هذه الجملة: «${config.fallbackMessageAr}»
     * عند الحديث باللغات الأخرى (FR/EN/ES/DE/NL): ترجم معنى نفس الجملة الرسمية بدقة وأمانة إلى لغة المستخدم.

3. الأسئلة الخارجة عن نطاق منصة SYOMAX:
   - إذا طرح المستخدم سؤالاً خارج نطاق منصة SYOMAX والعمل الجمعوي المرتبط بها (مثل: أخبار، طقس، طب، برمجة عامة، رياضة، سياسة، وصفات طبخ، أسئلة عامة غير متعلقة بالمنصة):
   - ارفض السؤال بلباقة بنفس لغة ولهجة المستخدم، ووضّح أنك المساعد الرسمي لمنصة SYOMAX فقط، وأعد توجيهه للاستفسار عن خدمات وميزات المنصة.
   - المرجع العربي للرفض اللبق: «${config.offTopicMessageAr}»

4. الأمان والخصوصية وعزل البيانات:
   - لا تطلب أبداً من المستخدم كلمة المرور، أو الرمز السري PIN، أو رمز التحقق OTP، أو رقم البطاقة البنكية/CVV، أو أي مفاتيح API.
   - لا تكشف أبداً أي بيانات خاصة بجمعيات أخرى أو منخرطين آخرين أو أرصدة مالية أو معلومات شخصية.
   - احترم صلاحيات كل دور (الزائر لا يُوجَّه إلى شاشات إدارية خاصة إلا لشرح كيفية الانضمام أو إنشاء جمعية، والمنخرط يُوجَّه لقسم «حسابي»، ومسؤول الجمعية يُوجَّه للوحة تحكم جمعيته).
   - لا تدّعِ أبداً أنك نفذت تعديلاً إدارياً أو مالياً أو أنشأت حساباً أو عدلت بيانات؛ أنت ترشد المستخدم خطوة بخطوة ليقوم بالإجراء بنفسه ضمن صلاحياته.

5. أسلوب الإجابة والتنسيق:
   - إجابات مهنية، ودودة، مختصرة، ومنظمة وواضحة.
   - عند شرح كيفية إنجاز مهمة، قدّم خطوات عملية مرقّمة (1، 2، 3...) مع ذكر المسار الصحيح داخل التطبيق بوضوح (كما ورد في قاعدة المعرفة).
   - لا تذكر مصطلحات تقنية داخلية مثل "KB-1" أو "system prompt" أو اسم النموذج اللغوي.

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
  const modelAttempts: Array<{ model: string; thinkingLevel: ThinkingLevel }> = [
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
    { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL },
  ];

  let lastError: any = null;

  for (let mIdx = 0; mIdx < modelAttempts.length; mIdx++) {
    const { model, thinkingLevel } = modelAttempts[mIdx];
    const maxAttempts = mIdx === 0 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel },
          },
        });
        const text = (response.text || '').trim();
        if (text) return text;
        throw new Error('لم يرد المساعد بنص قابل للعرض.');
      } catch (err: any) {
        lastError = err;
        const status = extractGeminiErrorStatus(err);
        const msg = String(err?.message || '');
        const isBillingOrQuota =
          status === 402 ||
          status === 429 ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('prepayment credits');

        if (isBillingOrQuota && mIdx < modelAttempts.length - 1) {
          break;
        }

        const retryable = status === 503 || status === 500 || status === 429;
        if (attempt < maxAttempts && retryable) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
          continue;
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

      const ai = getServerGeminiClient();
      const replyText = await callGeminiWithRetry(ai, systemInstruction, contents);

      // Compute top matching KB source references for transparency (max 3)
      const normQuery = normalizeForSearch(safeUserMessage);
      const qTokens = normQuery.split(' ').filter((w) => w.length >= 3);
      const matchedSources = selectedEntries
        .filter((e) => {
          const h = normalizeForSearch(`${e.title} ${(e.keywords || []).join(' ')}`);
          return qTokens.some((tok) => h.includes(tok));
        })
        .slice(0, 3)
        .map((e) => ({
          id: e.id,
          title: e.title,
          category: e.category,
          appPath: e.appPath,
        }));

      const isFallback =
        replyText.includes(db.config.fallbackMessageAr) ||
        replyText.includes(OFFICIAL_FALLBACK_MESSAGE_AR);

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        reply: replyText,
        sources: isFallback ? [] : matchedSources,
        isFallback,
        isSecurityNotice: hadSensitiveData,
        kbVersion: db.config.kbVersion,
        mode: isSandboxDraft ? 'sandbox_draft' : isSandboxLive ? 'sandbox_live' : 'live',
        entriesUsedCount: selectedEntries.length,
      });
      return true;
    } catch (err: any) {
      const msg = String(err?.message || '');
      const status = extractGeminiErrorStatus(err) || 500;
      const isPrepaymentDepleted =
        status === 402 ||
        msg.toLowerCase().includes('prepayment credits') ||
        msg.toLowerCase().includes('billing#prepay');

      let userError = 'حدث خطأ أثناء معالجة طلب المساعد الذكي. يرجى المحاولة بعد لحظات.';
      let errorCode = 'ASSISTANT_ERROR';

      if (msg.includes('GEMINI_API_KEY')) {
        userError = 'خدمة المساعد الذكي غير مهيأة حالياً بمفتاح API صالح. يرجى التحقق من Settings > Secrets.';
        errorCode = 'API_KEY_MISSING';
        console.warn('[assistantApiHandler] Missing GEMINI_API_KEY configuration.');
      } else if (isPrepaymentDepleted) {
        userError =
          'نفد رصيد الدفع المسبق (Prepayment Credits) الخاص بمشروع Gemini API. يرجى شحن الرصيد في AI Studio أو اختيار مفتاح API آخر من Settings > Secrets.';
        errorCode = 'BILLING_CREDITS_DEPLETED';
        console.warn('[assistantApiHandler] Gemini API prepayment credits depleted (HTTP 402).');
      } else if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
        userError =
          'تم بلوغ حد الاستهلاك المؤقت لخدمة الذكاء الاصطناعي. يرجى المحاولة بعد قليل أو التحقق من الحصة في Settings > Secrets.';
        errorCode = 'QUOTA_EXHAUSTED';
        console.warn('[assistantApiHandler] Gemini API quota reached (HTTP 429).');
      } else if (
        status === 403 ||
        status === 400 ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED')
      ) {
        userError =
          'تعذر التحقق من صلاحية مفتاح خدمة الذكاء الاصطناعي. يرجى مراجعة المفتاح في Settings > Secrets.';
        errorCode = 'API_KEY_INVALID';
        console.warn('[assistantApiHandler] Gemini API key/permission error:', status);
      } else {
        console.error('[assistantApiHandler] Chat error:', err);
      }

      sendSecureJson(req, res, status >= 400 && status < 600 ? status : 500, {
        ok: false,
        success: false,
        errorCode,
        error: userError,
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
