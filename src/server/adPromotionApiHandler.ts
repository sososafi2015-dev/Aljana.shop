import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { AdPromotionConfig, AdPromotionAuditLogEntry } from '../types';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
} from './securityMiddleware';

const DATA_DIR = path.join(process.cwd(), 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'platform_ad_promotion_config.json');
const AUDIT_LOGS_FILE = path.join(DATA_DIR, 'platform_ad_promotion_logs.json');
const PAYMENT_SETTINGS_FILE = path.join(DATA_DIR, 'platform_payment_settings.json');

export const DEFAULT_SERVER_AD_PROMOTION_CONFIG: AdPromotionConfig = {
  id: 'config',
  adCreationFeeMad: 199,
  adCreationFeeUsd: 20,
  exchangeRate: 9.95,

  badgeText: 'خدمة الترويج والظهور المميز للمشاريع',
  mainTitle: 'إنشاء إعلان',
  subtitle: 'سيتم إظهار جمعيتك في الصفحة الأولى بواجهة المنصة في قسم تلقي التبرعات.',
  rateBadgeLabel: 'سعر الإعلان الشهري المعتمد:',
  rateAuthorityNote: 'محدد ومعتمد من الإدارة العامة للمنصة',
  formSectionTitle: 'تحديد مدة وفترة الإعلان',
  formSectionSubtitle: 'حدد تاريخ بداية ونهاية الحملة الإعلانية، أو اختر المدة بالشهور مباشرة.',
  minDurationBadge: 'الحد الأدنى: شهر واحد',

  campaignTitleLabel: 'عنوان الإعلان / الحملة الترويجية',
  campaignTitleHint: 'يظهر في تقرير الحملات والواجهة',
  campaignTitlePlaceholder: 'مثال: إعلان مشاريع جمعية النور للتنمية والتضامن',
  benefitsHeading: 'مميزات الظهور الإعلاني:',
  benefitsList: [
    'إظهار مشاريع وتبرعات الجمعية في واجهة المنصة بالصفحة الأولى.',
    'أولوية في ترتيب الظهور لجذب المحسنين والمتبرعين.',
    'شعار وبطاقة الجمعية مع رابط مباشر لصفحة جمع التبرعات.',
  ],
  rulesHeading: 'ضوابط مدة الإعلان والظهور:',
  rulesItems: [
    'مدة الإعلان محددة بالشهور فقط، ولا يسمح النظام بأي إعلان يقل عن شهر كامل (30 يوماً).',
    'يبدأ ظهور الجمعية فور تأكيد الدفع من الإدارة العامة، ويستمر طوال فترة الحملة المحددة.',
  ],
  historyHeading: 'سجل طلبات تدشين الحملات الإعلانية للجمعية',
  historyEmptyText: 'لا توجد طلبات إعلانات سابقة لهذه الجمعية حتى الآن.',
  costSummaryTitle: 'ملخص التكلفة والحساب',
  officialRateBadge: 'تسعيرة رسمية',

  primaryCtaText: 'الانتقال إلى خطوة الدفع والتدشين',
  previewButtonText: 'مشاهدة الحملة الإعلانية',
  headerPreviewButtonText: 'مشاهدة الحملة الإعلانية',
  saveDraftButtonText: 'حفظ بيانات الحملة الإعلانية',
  publicDonationsPreviewButtonText: 'معاينة قسم التبرعات في الصفحة الأولى',

  updatedAt: '2025-01-01T00:00:00.000Z',
  updatedBy: 'النظام الرئيسي',
  updatedByUid: 'system',
  version: 1,
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function cleanStr(val: any, fallback: string, maxLen: number): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function cleanStrArray(val: any, fallback: string[], maxItems = 12, maxLen = 500): string[] {
  if (!Array.isArray(val)) return [...fallback];
  const list = val
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, maxLen) : ''))
    .filter((x) => x.length > 0)
    .slice(0, maxItems);
  return list.length > 0 ? list : [...fallback];
}

export function sanitizeServerAdPromotionConfig(
  raw: any,
  fallbackVersion = 1
): AdPromotionConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SERVER_AD_PROMOTION_CONFIG };
  }

  const parsedMad = Number(raw.adCreationFeeMad);
  const adCreationFeeMad =
    Number.isFinite(parsedMad) && parsedMad > 0 && parsedMad <= 1000000
      ? Math.round(parsedMad * 100) / 100
      : DEFAULT_SERVER_AD_PROMOTION_CONFIG.adCreationFeeMad;

  const parsedRate = Number(raw.exchangeRate);
  const exchangeRate =
    Number.isFinite(parsedRate) && parsedRate >= 0.1 && parsedRate <= 10000
      ? Math.round(parsedRate * 100) / 100
      : DEFAULT_SERVER_AD_PROMOTION_CONFIG.exchangeRate;

  const parsedUsd = Number(raw.adCreationFeeUsd);
  const adCreationFeeUsd =
    Number.isFinite(parsedUsd) && parsedUsd > 0 && parsedUsd <= 1000000
      ? Math.round(parsedUsd * 100) / 100
      : Math.max(1, Math.round(adCreationFeeMad / exchangeRate));

  const parsedVersion = Number(raw.version);

  return {
    id: 'config',
    adCreationFeeMad,
    adCreationFeeUsd,
    exchangeRate,

    badgeText: cleanStr(raw.badgeText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.badgeText, 240),
    mainTitle: cleanStr(raw.mainTitle, DEFAULT_SERVER_AD_PROMOTION_CONFIG.mainTitle, 240),
    subtitle: cleanStr(raw.subtitle, DEFAULT_SERVER_AD_PROMOTION_CONFIG.subtitle, 1000),
    rateBadgeLabel: cleanStr(raw.rateBadgeLabel, DEFAULT_SERVER_AD_PROMOTION_CONFIG.rateBadgeLabel, 200),
    rateAuthorityNote: cleanStr(raw.rateAuthorityNote, DEFAULT_SERVER_AD_PROMOTION_CONFIG.rateAuthorityNote, 240),
    formSectionTitle: cleanStr(raw.formSectionTitle, DEFAULT_SERVER_AD_PROMOTION_CONFIG.formSectionTitle, 240),
    formSectionSubtitle: cleanStr(raw.formSectionSubtitle, DEFAULT_SERVER_AD_PROMOTION_CONFIG.formSectionSubtitle, 600),
    minDurationBadge: cleanStr(raw.minDurationBadge, DEFAULT_SERVER_AD_PROMOTION_CONFIG.minDurationBadge, 120),

    campaignTitleLabel: cleanStr(raw.campaignTitleLabel, DEFAULT_SERVER_AD_PROMOTION_CONFIG.campaignTitleLabel, 240),
    campaignTitleHint: cleanStr(raw.campaignTitleHint, DEFAULT_SERVER_AD_PROMOTION_CONFIG.campaignTitleHint, 240),
    campaignTitlePlaceholder: cleanStr(raw.campaignTitlePlaceholder, DEFAULT_SERVER_AD_PROMOTION_CONFIG.campaignTitlePlaceholder, 300),
    benefitsHeading: cleanStr(raw.benefitsHeading, DEFAULT_SERVER_AD_PROMOTION_CONFIG.benefitsHeading, 240),
    benefitsList: cleanStrArray(raw.benefitsList, DEFAULT_SERVER_AD_PROMOTION_CONFIG.benefitsList, 12, 500),
    rulesHeading: cleanStr(raw.rulesHeading, DEFAULT_SERVER_AD_PROMOTION_CONFIG.rulesHeading, 240),
    rulesItems: cleanStrArray(raw.rulesItems, DEFAULT_SERVER_AD_PROMOTION_CONFIG.rulesItems, 12, 500),
    historyHeading: cleanStr(raw.historyHeading, DEFAULT_SERVER_AD_PROMOTION_CONFIG.historyHeading, 240),
    historyEmptyText: cleanStr(raw.historyEmptyText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.historyEmptyText, 400),
    costSummaryTitle: cleanStr(raw.costSummaryTitle, DEFAULT_SERVER_AD_PROMOTION_CONFIG.costSummaryTitle, 200),
    officialRateBadge: cleanStr(raw.officialRateBadge, DEFAULT_SERVER_AD_PROMOTION_CONFIG.officialRateBadge, 120),

    primaryCtaText: cleanStr(raw.primaryCtaText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.primaryCtaText, 180),
    previewButtonText: cleanStr(raw.previewButtonText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.previewButtonText, 180),
    headerPreviewButtonText: cleanStr(raw.headerPreviewButtonText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.headerPreviewButtonText, 180),
    saveDraftButtonText: cleanStr(raw.saveDraftButtonText, DEFAULT_SERVER_AD_PROMOTION_CONFIG.saveDraftButtonText, 180),
    publicDonationsPreviewButtonText: cleanStr(
      raw.publicDonationsPreviewButtonText,
      DEFAULT_SERVER_AD_PROMOTION_CONFIG.publicDonationsPreviewButtonText,
      180
    ),

    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt.trim()
        : DEFAULT_SERVER_AD_PROMOTION_CONFIG.updatedAt,
    updatedBy: cleanStr(raw.updatedBy, DEFAULT_SERVER_AD_PROMOTION_CONFIG.updatedBy, 160),
    updatedByUid: cleanStr(raw.updatedByUid, 'master_super_admin', 128),
    version:
      Number.isFinite(parsedVersion) && parsedVersion >= 1
        ? Math.floor(parsedVersion)
        : fallbackVersion,
  };
}

export function readServerAdPromotionConfig(): AdPromotionConfig {
  ensureDataDir();
  let config: AdPromotionConfig;

  if (!fs.existsSync(CONFIG_FILE)) {
    config = { ...DEFAULT_SERVER_AD_PROMOTION_CONFIG };
    try {
      if (fs.existsSync(PAYMENT_SETTINGS_FILE)) {
        const ps = JSON.parse(fs.readFileSync(PAYMENT_SETTINGS_FILE, 'utf-8'));
        if (ps && Number(ps.adCreationFeeMad) > 0) {
          config = sanitizeServerAdPromotionConfig({
            ...config,
            adCreationFeeMad: ps.adCreationFeeMad,
            adCreationFeeUsd: ps.adCreationFeeUsd || config.adCreationFeeUsd,
            exchangeRate: ps.exchangeRate || config.exchangeRate,
          });
        }
      }
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
    } catch (err) {
      console.error('[adPromotionApiHandler] Init config error:', err);
    }
    return config;
  }

  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
    config = sanitizeServerAdPromotionConfig(JSON.parse(raw));
  } catch (err) {
    console.error('[adPromotionApiHandler] Read config error:', err);
    return { ...DEFAULT_SERVER_AD_PROMOTION_CONFIG };
  }

  return config;
}

function syncFeeToPaymentSettingsFile(
  config: AdPromotionConfig,
  updatedBy: string
): void {
  try {
    ensureDataDir();
    let existing: Record<string, any> = {};
    if (fs.existsSync(PAYMENT_SETTINGS_FILE)) {
      try {
        existing = JSON.parse(fs.readFileSync(PAYMENT_SETTINGS_FILE, 'utf-8'));
      } catch {}
    }
    const nextPs = {
      ...existing,
      adCreationFeeMad: config.adCreationFeeMad,
      adCreationFeeUsd: config.adCreationFeeUsd,
      exchangeRate: config.exchangeRate,
      lastUpdated: config.updatedAt,
      updatedBy,
    };
    const tmp = `${PAYMENT_SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nextPs, null, 2), 'utf-8');
    fs.renameSync(tmp, PAYMENT_SETTINGS_FILE);
  } catch (err) {
    console.warn('[adPromotionApiHandler] Payment settings disk sync warning:', err);
  }
}

export function readServerAdPromotionAuditLogs(): AdPromotionAuditLogEntry[] {
  ensureDataDir();
  if (!fs.existsSync(AUDIT_LOGS_FILE)) {
    try {
      fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify([], null, 2), 'utf-8');
    } catch {}
    return [];
  }
  try {
    const raw = fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendServerAuditLog(entry: AdPromotionAuditLogEntry): void {
  ensureDataDir();
  const logs = readServerAdPromotionAuditLogs();
  logs.unshift(entry);
  const trimmed = logs.slice(0, 200);
  const tmp = `${AUDIT_LOGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf-8');
  fs.renameSync(tmp, AUDIT_LOGS_FILE);
}

const FIELD_LABELS_AR: Record<string, string> = {
  adCreationFeeMad: 'سعر الإعلان (درهم)',
  adCreationFeeUsd: 'السعر الدولي (دولار)',
  exchangeRate: 'سعر الصرف',
  badgeText: 'شارة الترويج العلوية',
  mainTitle: 'العنوان الرئيسي',
  subtitle: 'الوصف الفرعي العلوي',
  rateBadgeLabel: 'عنوان بطاقة السعر',
  rateAuthorityNote: 'ملاحظة اعتماد السعر',
  formSectionTitle: 'عنوان نموذج الإعلان',
  formSectionSubtitle: 'الوصف الفرعي للنموذج',
  minDurationBadge: 'شارة الحد الأدنى للمدة',
  campaignTitleLabel: 'تسمية حقل عنوان الحملة',
  campaignTitleHint: 'تلميح عنوان الحملة',
  campaignTitlePlaceholder: 'النص التوضيحي لحقل العنوان',
  benefitsHeading: 'عنوان مميزات الظهور',
  benefitsList: 'قائمة مميزات الظهور',
  rulesHeading: 'عنوان ضوابط الإعلان',
  rulesItems: 'بنود ضوابط الإعلان',
  historyHeading: 'عنوان سجل الطلبات',
  historyEmptyText: 'رسالة عدم وجود طلبات',
  costSummaryTitle: 'عنوان ملخص التكلفة',
  officialRateBadge: 'شارة التسعيرة الرسمية',
  primaryCtaText: 'زر الدفع والتدشين الرئيسي',
  previewButtonText: 'زر مشاهدة الحملة',
  headerPreviewButtonText: 'زر مشاهدة الحملة العلوي',
  saveDraftButtonText: 'زر حفظ بيانات الحملة',
  publicDonationsPreviewButtonText: 'زر معاينة التبرعات بالصفحة الأولى',
};

function computeChangedFields(prev: AdPromotionConfig, next: AdPromotionConfig): string[] {
  const changed: string[] = [];
  for (const key of Object.keys(FIELD_LABELS_AR)) {
    const a = (prev as any)[key];
    const b = (next as any)[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      changed.push(key);
    }
  }
  return changed;
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('حجم البيانات المرسلة يتجاوز الحد المسموح به.'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function requireSuperAdminOnly(req: IncomingMessage, res: ServerResponse) {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    sendSecureJson(req, res, 401, {
      ok: false,
      success: false,
      error: 'غير مصرح: يلزم تسجيل الدخول كمدير عام للمنصة.',
      statusCode: 401,
    });
    return null;
  }
  if (caller.role !== 'master_super_admin') {
    sendSecureJson(req, res, 403, {
      ok: false,
      success: false,
      error: 'ممنوع: تعديل إعدادات الإعلان والترويج حصري للمدير العام للمنصة (Super Admin) فقط.',
      statusCode: 403,
    });
    return null;
  }
  return caller;
}

export async function handleAdPromotionApi(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const rawUrl = req.url || '';
  const pathname = new URL(rawUrl, 'http://localhost').pathname;

  if (!pathname.startsWith('/api/ad-promotion')) {
    return false;
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  // GET /api/ad-promotion/config — Public read for all associations & portal views
  if (pathname === '/api/ad-promotion/config' && method === 'GET') {
    const config = readServerAdPromotionConfig();
    sendSecureJson(req, res, 200, { ok: true, success: true, config });
    return true;
  }

  // PUT / POST /api/ad-promotion/config — Super Admin ONLY
  if (pathname === '/api/ad-promotion/config' && (method === 'PUT' || method === 'POST')) {
    const caller = requireSuperAdminOnly(req, res);
    if (!caller) return true;

    try {
      const body = await readJsonBody(req);
      const incoming = body?.config && typeof body.config === 'object' ? body.config : body;

      if (!incoming || typeof incoming !== 'object') {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'بيانات الإعدادات المرسلة غير صالحة.',
        });
        return true;
      }

      const feeNum = Number(incoming.adCreationFeeMad);
      if (!Number.isFinite(feeNum) || feeNum <= 0 || feeNum > 1000000) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'يرجى إدخال سعر صحيح وأكبر من الصفر للإعلان الشهري.',
        });
        return true;
      }

      if (typeof incoming.mainTitle !== 'string' || !incoming.mainTitle.trim()) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'العنوان الرئيسي للإعلان لا يمكن أن يكون فارغاً.',
        });
        return true;
      }

      if (typeof incoming.primaryCtaText !== 'string' || !incoming.primaryCtaText.trim()) {
        sendSecureJson(req, res, 400, {
          ok: false,
          success: false,
          error: 'نص زر الإجراء الرئيسي لا يمكن أن يكون فارغاً.',
        });
        return true;
      }

      const current = readServerAdPromotionConfig();
      const nextVersion = (current.version || 1) + 1;
      const actorName =
        (typeof body?.updatedBy === 'string' && body.updatedBy.trim()) ||
        caller.displayName ||
        'المدير العام للمنصة';

      const merged = sanitizeServerAdPromotionConfig(
        {
          ...current,
          ...incoming,
          id: 'config',
          adCreationFeeMad: Math.round(feeNum * 100) / 100,
          updatedAt: new Date().toISOString(),
          updatedBy: actorName,
          updatedByUid: caller.subjectId || 'master_super_admin',
          version: nextVersion,
        },
        nextVersion
      );

      ensureDataDir();
      const tmp = `${CONFIG_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf-8');
      fs.renameSync(tmp, CONFIG_FILE);

      const persisted = readServerAdPromotionConfig();
      syncFeeToPaymentSettingsFile(persisted, actorName);

      const changedFields = computeChangedFields(current, persisted);
      const changedLabels = changedFields.map((f) => FIELD_LABELS_AR[f] || f);
      const summary =
        changedLabels.length > 0
          ? `تحديث: ${changedLabels.join('، ')}`
          : 'حفظ ومراجعة إعدادات قسم إنشاء الإعلان والترويج';

      const auditEntry: AdPromotionAuditLogEntry = {
        id: `adpromo_log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        actorUid: caller.subjectId || 'master_super_admin',
        actorName,
        actorRole: 'master_super_admin',
        action: 'update',
        summary,
        changedFields,
        previousFeeMad: current.adCreationFeeMad,
        newFeeMad: persisted.adCreationFeeMad,
        createdAt: persisted.updatedAt,
      };
      appendServerAuditLog(auditEntry);

      sendSecureJson(req, res, 200, {
        ok: true,
        success: true,
        config: persisted,
        auditLog: auditEntry,
        message: 'تم حفظ إعدادات الإعلان والترويج وتطبيقها على جميع الجمعيات بنجاح.',
      });
      return true;
    } catch (err: any) {
      sendSecureJson(req, res, 500, {
        ok: false,
        success: false,
        error: err?.message || 'حدث خطأ أثناء حفظ إعدادات الإعلان والترويج.',
      });
      return true;
    }
  }

  // POST /api/ad-promotion/reset — Super Admin ONLY
  if (pathname === '/api/ad-promotion/reset' && method === 'POST') {
    const caller = requireSuperAdminOnly(req, res);
    if (!caller) return true;

    const current = readServerAdPromotionConfig();
    const nextVersion = (current.version || 1) + 1;
    const actorName = caller.displayName || 'المدير العام للمنصة';
    const resetConfig: AdPromotionConfig = {
      ...DEFAULT_SERVER_AD_PROMOTION_CONFIG,
      updatedAt: new Date().toISOString(),
      updatedBy: actorName,
      updatedByUid: caller.subjectId || 'master_super_admin',
      version: nextVersion,
    };

    ensureDataDir();
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(resetConfig, null, 2), 'utf-8');
    fs.renameSync(tmp, CONFIG_FILE);

    syncFeeToPaymentSettingsFile(resetConfig, actorName);

    const auditEntry: AdPromotionAuditLogEntry = {
      id: `adpromo_log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      actorUid: caller.subjectId || 'master_super_admin',
      actorName,
      actorRole: 'master_super_admin',
      action: 'reset',
      summary: 'استعادة الإعدادات الافتراضية لقسم إنشاء الإعلان والترويج',
      changedFields: ['reset_defaults'],
      previousFeeMad: current.adCreationFeeMad,
      newFeeMad: resetConfig.adCreationFeeMad,
      createdAt: resetConfig.updatedAt,
    };
    appendServerAuditLog(auditEntry);

    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      config: resetConfig,
      auditLog: auditEntry,
    });
    return true;
  }

  // GET /api/ad-promotion/audit-logs — Super Admin ONLY
  if (pathname === '/api/ad-promotion/audit-logs' && method === 'GET') {
    const caller = requireSuperAdminOnly(req, res);
    if (!caller) return true;

    const urlObj = new URL(rawUrl, 'http://localhost');
    const limitParam = Math.min(100, Math.max(1, Number(urlObj.searchParams.get('limit')) || 40));
    const logs = readServerAdPromotionAuditLogs().slice(0, limitParam);
    sendSecureJson(req, res, 200, {
      ok: true,
      success: true,
      logs,
      total: logs.length,
    });
    return true;
  }

  sendSecureJson(req, res, 404, {
    ok: false,
    success: false,
    error: `المسار غير موجود (${pathname})`,
  });
  return true;
}
