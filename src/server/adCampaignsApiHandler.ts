import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { PlatformAdCampaign, AdCampaignRequest } from '../types';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  listCollectionFromFirebaseServer,
  deleteDocFromFirebaseServer,
} from './firebaseServerStorage';
import {
  offloadBase64ToDisk,
  readJsonFileSync,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  requireTenantAdmin,
  validateSafeUploadedBuffer,
  stripSecretsDeep,
} from './securityMiddleware';
import { readTenantsFromDisk } from './tenantsApiHandler';
import { calculatePaymentCommission } from '../utils/paymentCommissionEngine';
import { upsertVerifiedGatewayCommissionRecord, voidCommissionRecord } from './commissionLedger';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'ad_campaigns_database.json');
const REQUESTS_DB_FILE = path.join(DATA_DIR, 'ad_campaign_requests_database.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'platform_payment_settings.json');
const AD_PROMO_CONFIG_FILE = path.join(DATA_DIR, 'platform_ad_promotion_config.json');

function readAuthoritativeAdRate(): { adCreationFeeMad: number; adCreationFeeUsd: number } {
  let adCreationFeeMad = 199;
  let adCreationFeeUsd = 20;
  let baseTs = 0;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
      if (Number(parsed?.adCreationFeeMad) > 0) adCreationFeeMad = Number(parsed.adCreationFeeMad);
      if (Number(parsed?.adCreationFeeUsd) > 0) adCreationFeeUsd = Number(parsed.adCreationFeeUsd);
      baseTs = parsed?.lastUpdated ? Date.parse(parsed.lastUpdated) || 0 : 0;
    }
  } catch {}
  try {
    if (fs.existsSync(AD_PROMO_CONFIG_FILE)) {
      const promo = JSON.parse(fs.readFileSync(AD_PROMO_CONFIG_FILE, 'utf-8'));
      const promoTs = promo?.updatedAt ? Date.parse(promo.updatedAt) || 0 : 0;
      if (promoTs >= baseTs) {
        if (Number(promo?.adCreationFeeMad) > 0) adCreationFeeMad = Number(promo.adCreationFeeMad);
        if (Number(promo?.adCreationFeeUsd) > 0) adCreationFeeUsd = Number(promo.adCreationFeeUsd);
      }
    }
  } catch {}
  return { adCreationFeeMad, adCreationFeeUsd };
}

function validateAdProofDataUrl(val: any): { ok: true } | { ok: false; error: string } {
  if (typeof val !== 'string' || !val.startsWith('data:')) return { ok: true };
  const commaIdx = val.indexOf(',');
  if (commaIdx === -1) return { ok: false, error: 'صيغة ملف الإثبات المرفق غير صالحة.' };
  const header = val.slice(5, commaIdx);
  const declaredMime = header.split(';')[0].trim();
  if (!header.includes(';base64')) {
    return { ok: false, error: 'يُمنع رفع مستندات نصية غير آمنة.' };
  }
  const buf = Buffer.from(val.slice(commaIdx + 1), 'base64');
  const check = validateSafeUploadedBuffer(buf, declaredMime);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true };
}

let adCampaignsCloudReconcileLastTs = 0;
let adRequestsCloudReconcileLastTs = 0;
const AD_RECONCILE_TTL_MS = 5 * 60_000;

const SEED_HIST_ISO = '2025-01-01T00:00:00.000Z';

const defaultCampaigns: PlatformAdCampaign[] = [
  {
    id: 'ad_camp_default_1',
    tenantId: 'tenant_nour',
    tenantName: 'جمعية النور للتنمية والتضامن',
    tenantSlug: 'nour',
    tenantLogoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=200&q=80',
    tenantCity: 'الدار البيضاء',
    tenantCountry: 'المغرب',
    priorityOrder: 1,
    startDate: '2025-01-01T00:00:00.000Z',
    endDate: '2027-12-31T23:59:59.000Z',
    title: 'حملة ترويجية للمشاريع التنموية الكبرى',
    notes: 'حملة إعلانية مميزة لتصدر مشاريع التنمية في الصفحة الأولى',
    enabled: true,
    createdAt: SEED_HIST_ISO,
    createdBy: 'Super Admin',
  },
  {
    id: 'ad_camp_default_2',
    tenantId: 'tenant_amal_atlas',
    tenantName: 'جمعية أمل الأطلس لرعاية الأيتام',
    tenantSlug: 'amal-atlas',
    tenantLogoUrl: 'https://images.unsplash.com/photo-1542810634-71277d95dcbb?auto=format&fit=crop&w=200&q=80',
    tenantCity: 'مراكش',
    tenantCountry: 'المغرب',
    priorityOrder: 2,
    startDate: '2025-01-01T00:00:00.000Z',
    endDate: '2027-12-31T23:59:59.000Z',
    title: 'رعاية ودعم المبادرات التعليمية واليتامى',
    notes: 'ترتيب متقدم ضمن قائمة الجمعيات الأكثر نشاطاً',
    enabled: true,
    createdAt: SEED_HIST_ISO,
    createdBy: 'Super Admin',
  },
];

const defaultRequests: AdCampaignRequest[] = [
  {
    id: 'ad_req_demo_1',
    tenantId: 'tenant_amal_atlas',
    tenantName: 'جمعية أمل الأطلس لرعاية الأيتام',
    tenantSlug: 'amal-atlas',
    tenantLogoUrl: 'https://images.unsplash.com/photo-1542810634-71277d95dcbb?auto=format&fit=crop&w=200&q=80',
    tenantCity: 'مراكش',
    tenantCountry: 'المغرب',
    ownerId: 'owner_amal',
    ownerName: 'عبد اللطيف التازي',
    ownerPhone: '+212 661-889900',
    campaignTitle: 'حملة إعلان مبادرات التعليم والرعاية المدرسية',
    campaignDescription: 'طلب ترويج مشاريع الجمعية وتصدر قائمة التبرعات في الصفحة الأولى لمدة 3 أشهر خلال الموسم الدراسي الجديد.',
    monthsCount: 3,
    startDate: '2025-01-02',
    endDate: '2025-04-02',
    requestedPriorityOrder: 2,
    amount: 597,
    currency: 'MAD',
    monthlyRate: 199,
    status: 'paid_pending_review',
    paymentStatus: 'pending_verification',
    paymentId: 'pay_ad_demo_1',
    paymentMethod: 'bank_transfer',
    paymentReference: 'TR-BMCE-992014',
    paymentSubmittedAt: SEED_HIST_ISO,
    paymentAmount: 597,
    paymentCurrency: 'MAD',
    proofFileName: 'recu_virement_bmce.jpg',
    proofDocumentUrl: 'https://images.unsplash.com/photo-1554224155-8d04cb21cd6c?auto=format&fit=crop&w=600&q=80',
    createdAt: SEED_HIST_ISO,
    updatedAt: SEED_HIST_ISO,
  },
  {
    id: 'ad_req_demo_2',
    tenantId: 'tenant_nour',
    tenantName: 'جمعية النور للتنمية والتضامن',
    tenantSlug: 'nour',
    tenantLogoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=200&q=80',
    tenantCity: 'الدار البيضاء',
    tenantCountry: 'المغرب',
    ownerId: 'owner_nour',
    ownerName: 'الحاج بوشعيب الزهراني',
    ownerPhone: '+212 661-123456',
    campaignTitle: 'حملة ترويجية للمشاريع التنموية الكبرى',
    campaignDescription: 'إعلان سنوي لتسليط الضوء على مبادرات التنمية المستدامة والتضامن الاجتماعي.',
    monthsCount: 1,
    startDate: '2025-01-01',
    endDate: '2025-02-01',
    requestedPriorityOrder: 1,
    amount: 199,
    currency: 'MAD',
    monthlyRate: 199,
    status: 'approved',
    paymentStatus: 'confirmed',
    paymentId: 'pay_ad_demo_2',
    paymentMethod: 'credit_card',
    paymentReference: 'CMI-8823190',
    paymentSubmittedAt: SEED_HIST_ISO,
    paymentAmount: 199,
    paymentCurrency: 'MAD',
    cardLast4: '4242',
    reviewedAt: SEED_HIST_ISO,
    reviewedBy: 'الإدارة العامة للمنصة',
    approvedCampaignId: 'ad_camp_default_1',
    createdAt: SEED_HIST_ISO,
  },
  {
    id: 'ad_req_demo_3',
    tenantId: 'tenant_basma_takaful',
    tenantName: 'جمعية بسمة للتكافل والعمل الخيري',
    tenantSlug: 'basma-takaful',
    tenantCity: 'طنجة',
    tenantCountry: 'المغرب',
    ownerId: 'owner_basma',
    ownerName: 'فاطمة الزهراء بنجلون',
    ownerPhone: '+212 662-445566',
    campaignTitle: 'تدشين إعلان مشاريع الإطعام وقفة الشتاء',
    campaignDescription: 'الرغبة في ظهور مشاريع الإطعام الدافئ وقوافل المساعدات الشتوية في الواجهة الأمامية للمنصة.',
    monthsCount: 2,
    startDate: '2025-01-03',
    endDate: '2025-03-03',
    requestedPriorityOrder: 3,
    amount: 398,
    currency: 'MAD',
    monthlyRate: 199,
    status: 'pending_payment',
    paymentStatus: 'unpaid',
    createdAt: SEED_HIST_ISO,
  },
  {
    id: 'ad_req_demo_4',
    tenantId: 'tenant_yad_fi_yad',
    tenantName: 'جمعية اليد في اليد لدعم التعليم',
    tenantSlug: 'yad-fi-yad',
    tenantCity: 'فاس',
    tenantCountry: 'المغرب',
    ownerId: 'owner_yad',
    ownerName: 'ياسين الفاسي',
    ownerPhone: '+212 663-778899',
    campaignTitle: 'حملة ترميم المدارس القروية',
    campaignDescription: 'إعلان للتعريف ببرنامج تجهيز وترميم أقسام المدارس بالمناطق النائية.',
    monthsCount: 2,
    startDate: '2025-01-01',
    endDate: '2025-03-01',
    requestedPriorityOrder: 2,
    amount: 398,
    currency: 'MAD',
    monthlyRate: 199,
    status: 'rejected',
    paymentStatus: 'failed',
    rejectionReason: 'وصل التحويل البنكي المرفق غير واضح والمبلغ المحول لا يطابق مدة الشهرين. يرجى إعادة إرسال الطلب مع وصل بنكي مقروء بالمبلغ الصحيح.',
    reviewedAt: SEED_HIST_ISO,
    reviewedBy: 'الإدارة المركزية',
    createdAt: SEED_HIST_ISO,
  }
];

let inMemoryCampaigns: PlatformAdCampaign[] | null = null;
let inMemoryRequests: AdCampaignRequest[] | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readCampaignsFromDisk(): PlatformAdCampaign[] {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(DB_FILE, null);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch (err) {
    console.error('[adCampaignsApiHandler] Error reading ad_campaigns_database.json:', err);
  }
  return defaultCampaigns;
}

function writeCampaignsToDisk(campaigns: PlatformAdCampaign[], syncFirestore = true): void {
  ensureDataDir();
  try {
    writeJsonFileAtomicSync(DB_FILE, campaigns, 'ad_campaigns');
    inMemoryCampaigns = campaigns;
    adCampaignsCloudReconcileLastTs = Date.now();
    if (syncFirestore) {
      const nowIso = new Date().toISOString();
      Promise.all(
        campaigns.map((c) =>
          c && c.id
            ? saveDocToFirebaseServer('ad_campaigns', c.id, {
                ...c,
                isActive: c.enabled !== false,
                _updatedAt: c.updatedAt || c.createdAt || nowIso,
              }).catch(() => {})
            : Promise.resolve()
        )
      ).catch(() => {});
    }
  } catch (err) {
    console.error('[adCampaignsApiHandler] Error writing ad_campaigns_database.json:', err);
  }
}

async function reconcileAdCampaignsFromCloudFirestore(): Promise<PlatformAdCampaign[]> {
  if (!inMemoryCampaigns) {
    inMemoryCampaigns = readCampaignsFromDisk();
  }
  if (Date.now() - adCampaignsCloudReconcileLastTs < AD_RECONCILE_TTL_MS) {
    return inMemoryCampaigns;
  }
  adCampaignsCloudReconcileLastTs = Date.now();

  try {
    const cloudList = await listCollectionFromFirebaseServer<PlatformAdCampaign>('ad_campaigns');
    if (Array.isArray(cloudList) && cloudList.length > 0) {
      let maxCloudTs = 0;
      for (const c of cloudList) {
        const ts = new Date((c as any)._updatedAt || c.updatedAt || c.createdAt || 0).getTime();
        if (ts > maxCloudTs) maxCloudTs = ts;
      }
      let maxLocalTs = 0;
      for (const c of inMemoryCampaigns) {
        const ts = new Date(c.updatedAt || c.createdAt || 0).getTime();
        if (ts > maxLocalTs) maxLocalTs = ts;
      }
      if (maxCloudTs > maxLocalTs || inMemoryCampaigns.length === 0) {
        writeCampaignsToDisk(cloudList, false);
      }
    }
  } catch {}
  return inMemoryCampaigns;
}

function readRequestsFromDisk(): AdCampaignRequest[] {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(REQUESTS_DB_FILE, null);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch (err) {
    console.error('[adCampaignsApiHandler] Error reading ad_campaign_requests_database.json:', err);
  }
  return defaultRequests;
}

export function readAdCampaignRequestsFromDisk(): AdCampaignRequest[] {
  if (!inMemoryRequests) {
    inMemoryRequests = readRequestsFromDisk();
  }
  return inMemoryRequests;
}

export function writeAdCampaignRequestsToDisk(requests: AdCampaignRequest[], syncFirestore = true): void {
  writeRequestsToDisk(requests, syncFirestore);
}

function writeRequestsToDisk(requests: AdCampaignRequest[], syncFirestore = true): void {
  ensureDataDir();
  try {
    writeJsonFileAtomicSync(REQUESTS_DB_FILE, requests, 'ad_proof');
    inMemoryRequests = requests;
    adRequestsCloudReconcileLastTs = Date.now();
    if (syncFirestore) {
      const nowIso = new Date().toISOString();
      saveDocToFirebaseServer('settings', 'ad_campaign_requests_bundle', {
        tenantId: 'global',
        requests,
        updatedAt: nowIso,
        _updatedAt: nowIso,
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[adCampaignsApiHandler] Error writing ad_campaign_requests_database.json:', err);
  }
}

async function reconcileAdRequestsFromCloudFirestore(): Promise<AdCampaignRequest[]> {
  if (!inMemoryRequests) {
    inMemoryRequests = readRequestsFromDisk();
  }
  if (Date.now() - adRequestsCloudReconcileLastTs < AD_RECONCILE_TTL_MS) {
    return inMemoryRequests;
  }
  adRequestsCloudReconcileLastTs = Date.now();

  try {
    const cloudBundle = await getDocFromFirebaseServer<any>('settings', 'ad_campaign_requests_bundle');
    if (cloudBundle && Array.isArray(cloudBundle.requests) && cloudBundle.requests.length > 0) {
      const cloudTs = new Date(cloudBundle._updatedAt || cloudBundle.updatedAt || 0).getTime();
      let maxLocalTs = 0;
      for (const r of inMemoryRequests) {
        const ts = new Date(r.updatedAt || r.createdAt || 0).getTime();
        if (ts > maxLocalTs) maxLocalTs = ts;
      }
      if (cloudTs > maxLocalTs) {
        writeRequestsToDisk(cloudBundle.requests, false);
      }
    }
  } catch {}
  return inMemoryRequests;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, data);
  return true;
}

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 5 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!data.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export async function handleAdCampaignsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  const method = req.method?.toUpperCase() || 'GET';

  if (!url.startsWith('/api/ad-campaigns') && !url.startsWith('/api/ad-campaign-requests')) {
    return false;
  }

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  if (!inMemoryCampaigns) {
    inMemoryCampaigns = readCampaignsFromDisk();
  }
  if (!inMemoryRequests) {
    inMemoryRequests = readRequestsFromDisk();
  }

  const cleanUrl = url.split('?')[0];

  // ==================== 0. AD CREATION & CAMPAIGN SETTINGS API ====================
  if (cleanUrl === '/api/ad-campaigns/settings') {
    if (method === 'GET') {
      try {
        if (fs.existsSync(SETTINGS_FILE)) {
          const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
          const parsed = stripSecretsDeep(JSON.parse(raw));
          if (parsed && typeof parsed === 'object' && parsed.paypal && typeof parsed.paypal === 'object') {
            delete parsed.paypal.clientSecret;
          }
          return sendJson(res, 200, { success: true, settings: parsed }, req);
        }
      } catch (err) {
        console.error('[adCampaignsApiHandler] Error reading settings:', err);
      }
      return sendJson(res, 200, {
        success: true,
        settings: { adCreationFeeMad: 199, adCreationFeeUsd: 20, exchangeRate: 9.95 },
      }, req);
    }

    if (method === 'POST') {
      const caller = requirePlatformAdmin(req, res, ['ad_campaigns_manage', 'payments_manage']);
      if (!caller) return true;

      try {
        const body = await readBody(req);
        let existing: any = {};
        if (fs.existsSync(SETTINGS_FILE)) {
          try {
            existing = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
          } catch {}
        }

        const safePatch: Record<string, any> = {};
        const numericFeeFields = ['adCreationFeeMad', 'adCreationFeeUsd', 'exchangeRate'] as const;
        for (const field of numericFeeFields) {
          if (body[field] !== undefined && body[field] !== null && body[field] !== '') {
            const num = Number(body[field]);
            if (!Number.isFinite(num) || num <= 0 || num > 1000000) {
              return sendJson(res, 400, { success: false, error: `قيمة الحقل ${field} غير صالحة.` }, req);
            }
            safePatch[field] = num;
          }
        }

        const allowedStringFields = [
          'currency',
          'bankAccountName',
          'bankName',
          'iban',
          'rib',
          'notes',
          'instructions',
          'contactWhatsapp',
          'contactEmail',
        ] as const;
        for (const field of allowedStringFields) {
          if (typeof body[field] === 'string') {
            safePatch[field] = body[field].trim().slice(0, 1000);
          }
        }

        const allowedBoolFields = ['bankTransferEnabled', 'paypalEnabled'] as const;
        for (const field of allowedBoolFields) {
          if (typeof body[field] === 'boolean') {
            safePatch[field] = body[field];
          }
        }

        const updated = {
          ...existing,
          ...safePatch,
          lastUpdated: new Date().toISOString(),
          updatedBy: caller.displayName || 'الإدارة العامة للمنصة',
        };
        writeJsonFileAtomicSync(SETTINGS_FILE, updated);

        // Keep platform_ad_promotion_config.json price synchronized when updated via ad-campaigns/settings
        try {
          const promoCfgFile = path.join(DATA_DIR, 'platform_ad_promotion_config.json');
          if (fs.existsSync(promoCfgFile) && Number(updated.adCreationFeeMad) > 0) {
            const promoRaw = JSON.parse(fs.readFileSync(promoCfgFile, 'utf-8'));
            promoRaw.adCreationFeeMad = Number(updated.adCreationFeeMad);
            if (Number(updated.adCreationFeeUsd) > 0) {
              promoRaw.adCreationFeeUsd = Number(updated.adCreationFeeUsd);
            }
            if (Number(updated.exchangeRate) > 0) {
              promoRaw.exchangeRate = Number(updated.exchangeRate);
            }
            promoRaw.updatedAt = updated.lastUpdated;
            promoRaw.updatedBy = updated.updatedBy;
            promoRaw.version = (Number(promoRaw.version) || 1) + 1;
            writeJsonFileAtomicSync(promoCfgFile, promoRaw);
          }
        } catch {}

        const safeResponseSettings = stripSecretsDeep(updated);
        if (safeResponseSettings?.paypal && typeof safeResponseSettings.paypal === 'object') {
          delete safeResponseSettings.paypal.clientSecret;
        }
        return sendJson(res, 200, { success: true, settings: safeResponseSettings, message: 'تم حفظ مبلغ وإعدادات إنشاء الإعلان بنجاح.' }, req);
      } catch (err) {
        console.error('[adCampaignsApiHandler] Error saving settings:', err);
        return sendJson(res, 500, { success: false, error: 'فشل في حفظ إعدادات الإعلان' }, req);
      }
    }
  }

  // ==================== 1. AD CAMPAIGN REQUESTS API ====================

  // GET /api/ad-campaign-requests or /api/ad-campaigns/requests
  if ((cleanUrl === '/api/ad-campaign-requests' || cleanUrl === '/api/ad-campaigns/requests') && method === 'GET') {
    const caller = resolveVerifiedCaller(req);
    if (!caller) {
      return sendJson(res, 401, { success: false, error: 'غير مصرح بالوصول: يلزم تسجيل الدخول لعرض طلبات الحملات الإعلانية.' }, req);
    }

    const isPlatformViewer =
      caller.role === 'master_super_admin' ||
      (caller.role === 'platform_sub_admin' &&
        Boolean(
          caller.platformPermissions?.ad_campaigns_manage ||
            caller.platformPermissions?.ad_campaign_requests_manage ||
            caller.platformPermissions?.ad_campaign_approve ||
            caller.platformPermissions?.payments_manage ||
            caller.platformPermissions?.associations_view
        ));

    if (!isPlatformViewer && caller.role !== 'admin' && caller.role !== 'sub_admin') {
      return sendJson(res, 403, { success: false, error: 'ممنوع: لا تملك صلاحية عرض طلبات الحملات الإعلانية.' }, req);
    }

    let requests = await reconcileAdRequestsFromCloudFirestore();
    if (!isPlatformViewer) {
      requests = requests.filter((r) => r && r.tenantId === caller.tenantId);
    }

    return sendJson(res, 200, {
      success: true,
      requests,
      total: requests.length,
      lastUpdated: new Date().toISOString(),
    }, req);
  }

  // POST /api/ad-campaign-requests (Create or Update Request by Owning Tenant Admin or Platform Admin)
  if (cleanUrl === '/api/ad-campaign-requests' && method === 'POST') {
    try {
      const body = await readBody(req);
      const incoming: Partial<AdCampaignRequest> = body.request || body;

      if (!incoming.tenantId || !incoming.campaignTitle) {
        return sendJson(res, 400, {
          success: false,
          error: 'بيانات طلب الحملة غير مكتملة (معرف الجمعية وعنوان الحملة مطلوبان)',
        }, req);
      }

      const caller = requireTenantAdmin(req, res, String(incoming.tenantId).trim(), {
        allowPlatformSubAdminPermission: 'ad_campaign_requests_manage',
      });
      if (!caller) return true;

      const isPlatformCaller =
        caller.role === 'master_super_admin' ||
        (caller.role === 'platform_sub_admin' &&
          Boolean(caller.platformPermissions?.ad_campaign_requests_manage || caller.platformPermissions?.ad_campaigns_manage));

      const proofCheck = validateAdProofDataUrl(incoming.proofDocumentUrl);
      if (!proofCheck.ok) {
        return sendJson(res, 400, { success: false, error: (proofCheck as any).error }, req);
      }
      if (typeof incoming.proofDocumentUrl === 'string' && incoming.proofDocumentUrl.startsWith('data:')) {
        incoming.proofDocumentUrl = offloadBase64ToDisk(incoming.proofDocumentUrl, 'ad_proof') || '';
      }

      const rateCfg = readAuthoritativeAdRate();
      const months = Math.max(1, Math.min(12, Math.floor(Number(incoming.monthsCount) || 1)));
      const expectedMad = rateCfg.adCreationFeeMad * months;

      const nowIso = new Date().toISOString();
      let targetReq: AdCampaignRequest;

      if (incoming.id) {
        const idx = inMemoryRequests.findIndex((r) => r.id === incoming.id);
        if (idx >= 0) {
          const existingReq = inMemoryRequests[idx];
          if (!isPlatformCaller && existingReq.tenantId !== incoming.tenantId) {
            return sendJson(res, 403, { success: false, error: 'ممنوع: لا تملك صلاحية تعديل طلب جمعية أخرى.' }, req);
          }
          const sanitizedIncoming = { ...incoming };
          if (!isPlatformCaller) {
            delete sanitizedIncoming.status;
            delete sanitizedIncoming.paymentStatus;
            delete sanitizedIncoming.approvedCampaignId;
            delete sanitizedIncoming.reviewedAt;
            delete sanitizedIncoming.reviewedBy;
          }
          targetReq = {
            ...existingReq,
            ...sanitizedIncoming,
            monthsCount: months,
            monthlyRate: isPlatformCaller ? Number(incoming.monthlyRate || existingReq.monthlyRate || rateCfg.adCreationFeeMad) : rateCfg.adCreationFeeMad,
            amount: isPlatformCaller ? Number(incoming.amount || expectedMad) : expectedMad,
            updatedAt: nowIso,
          } as AdCampaignRequest;
          inMemoryRequests[idx] = targetReq;
        } else {
          targetReq = {
            ...incoming,
            id: incoming.id,
            monthsCount: months,
            monthlyRate: rateCfg.adCreationFeeMad,
            amount: expectedMad,
            currency: incoming.currency || 'MAD',
            status: 'pending_payment',
            paymentStatus: 'unpaid',
            createdAt: nowIso,
            updatedAt: nowIso,
          } as AdCampaignRequest;
          inMemoryRequests.unshift(targetReq);
        }
      } else {
        targetReq = {
          ...incoming,
          id: `ad_req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          monthsCount: months,
          monthlyRate: rateCfg.adCreationFeeMad,
          amount: expectedMad,
          currency: incoming.currency || 'MAD',
          status: 'pending_payment',
          paymentStatus: 'unpaid',
          createdAt: nowIso,
          updatedAt: nowIso,
        } as AdCampaignRequest;
        inMemoryRequests.unshift(targetReq);
      }

      writeRequestsToDisk(inMemoryRequests);
      return sendJson(res, 200, {
        success: true,
        request: targetReq,
        requests: isPlatformCaller ? inMemoryRequests : inMemoryRequests.filter((r) => r.tenantId === caller.tenantId),
      }, req);
    } catch (err: any) {
      return sendJson(res, 500, { success: false, error: err.message }, req);
    }
  }

  // POST /api/ad-campaign-requests/pay (Link Payment by Owning Tenant Admin)
  if (cleanUrl === '/api/ad-campaign-requests/pay' && method === 'POST') {
    try {
      const body = await readBody(req);
      const { requestId, paymentId, paymentMethod, paymentReference, paymentAmount, paymentCurrency, proofDocumentUrl, proofFileName, cardLast4, notes } = body;

      const idx = inMemoryRequests.findIndex((r) => r.id === requestId);
      if (idx < 0) {
        return sendJson(res, 404, { success: false, error: 'الطلب غير موجود' }, req);
      }

      const targetReq = inMemoryRequests[idx];
      if (!requireTenantAdmin(req, res, targetReq.tenantId, { allowPlatformSubAdminPermission: 'ad_campaign_requests_manage' })) {
        return true;
      }

      if (targetReq.status === 'approved') {
        return sendJson(res, 409, { success: false, error: 'تمت الموافقة على هذا الطلب مسبقاً.' }, req);
      }

      const proofCheck = validateAdProofDataUrl(proofDocumentUrl);
      if (!proofCheck.ok) {
        return sendJson(res, 400, { success: false, error: (proofCheck as any).error }, req);
      }
      let safeProofUrl = proofDocumentUrl || targetReq.proofDocumentUrl;
      if (typeof proofDocumentUrl === 'string' && proofDocumentUrl.startsWith('data:')) {
        safeProofUrl = offloadBase64ToDisk(proofDocumentUrl, 'ad_proof') || '';
      }

      const nowIso = new Date().toISOString();
      const resolvedPayAmount = Number(paymentAmount) > 0 ? Number(paymentAmount) : targetReq.amount;
      const resolvedPayMethod = paymentMethod || targetReq.paymentMethod;
      const resolvedCurrency = paymentCurrency || targetReq.paymentCurrency || targetReq.currency || 'MAD';
      const pendingComm = calculatePaymentCommission({
        originalAmount: resolvedPayAmount,
        currency: resolvedCurrency,
        paymentMethod: resolvedPayMethod,
        status: 'paid_pending_review',
        paymentStatus: 'pending_verification',
      });
      inMemoryRequests[idx] = {
        ...targetReq,
        status: 'paid_pending_review',
        paymentStatus: 'pending_verification',
        paymentId: paymentId || targetReq.paymentId,
        paymentMethod: resolvedPayMethod,
        paymentReference: paymentReference || targetReq.paymentReference,
        paymentAmount: resolvedPayAmount,
        paymentCurrency: resolvedCurrency as any,
        paymentSubmittedAt: nowIso,
        proofDocumentUrl: safeProofUrl,
        proofFileName: proofFileName || targetReq.proofFileName,
        cardLast4: cardLast4 || targetReq.cardLast4,
        adminNotes: notes || targetReq.adminNotes,
        originalAmount: pendingComm.originalAmount,
        grossAmount: pendingComm.grossAmount,
        commissionRate: pendingComm.commissionRate,
        commissionAmount: pendingComm.commissionAmount,
        netAmount: pendingComm.netAmount,
        commissionStatus: pendingComm.commissionStatus,
        updatedAt: nowIso,
      };

      writeRequestsToDisk(inMemoryRequests);
      return sendJson(res, 200, {
        success: true,
        request: inMemoryRequests[idx],
      }, req);
    } catch (err: any) {
      return sendJson(res, 500, { success: false, error: err.message }, req);
    }
  }

  // POST /api/ad-campaign-requests/review (Platform Admin ONLY)
  if (cleanUrl === '/api/ad-campaign-requests/review' && method === 'POST') {
    const caller = requirePlatformAdmin(req, res, ['ad_campaign_approve', 'ad_campaign_requests_manage', 'ad_campaigns_manage']);
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const { requestId, decision, rejectionReason, correctionNotes, adminNotes, priorityOrder, startDate, endDate } = body;

      const idx = inMemoryRequests.findIndex((r) => r.id === requestId);
      if (idx < 0) {
        return sendJson(res, 404, { success: false, error: 'الطلب غير موجود' }, req);
      }

      const nowIso = new Date().toISOString();
      const currentReq = inMemoryRequests[idx];
      const adminActorName = caller.displayName || 'الإدارة العامة للمنصة';
      let activatedCampaign: PlatformAdCampaign | undefined;

      if (decision === 'approve') {
        const finalPriority = priorityOrder !== undefined ? Number(priorityOrder) : (currentReq.requestedPriorityOrder || 1);
        const finalStart = startDate || currentReq.startDate || nowIso;
        let finalEnd = endDate || currentReq.endDate;
        if (!finalEnd) {
          const d = new Date(finalStart);
          d.setMonth(d.getMonth() + (currentReq.monthsCount || 1));
          finalEnd = d.toISOString();
        }

        const campId = currentReq.approvedCampaignId || `ad_camp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const campIdx = inMemoryCampaigns.findIndex((c) => c.id === campId || c.tenantId === currentReq.tenantId);

        if (campIdx >= 0) {
          activatedCampaign = {
            ...inMemoryCampaigns[campIdx],
            priorityOrder: finalPriority,
            startDate: finalStart,
            endDate: finalEnd,
            title: currentReq.campaignTitle,
            notes: adminNotes || currentReq.campaignDescription || 'حملة مفعلة بعد مراجعة الطلب',
            enabled: true,
            updatedAt: nowIso,
          };
          inMemoryCampaigns[campIdx] = activatedCampaign;
        } else {
          activatedCampaign = {
            id: campId,
            tenantId: currentReq.tenantId,
            tenantName: currentReq.tenantName || 'جمعية',
            tenantSlug: currentReq.tenantSlug,
            tenantLogoUrl: currentReq.tenantLogoUrl,
            tenantCity: currentReq.tenantCity,
            tenantCountry: currentReq.tenantCountry,
            priorityOrder: finalPriority,
            startDate: finalStart,
            endDate: finalEnd,
            title: currentReq.campaignTitle,
            notes: adminNotes || currentReq.campaignDescription || 'حملة مفعلة بعد مراجعة الطلب',
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
            createdBy: adminActorName,
          };
          inMemoryCampaigns.push(activatedCampaign);
        }

        writeCampaignsToDisk(inMemoryCampaigns);

        const confirmedComm = calculatePaymentCommission({
          originalAmount: Number(currentReq.originalAmount ?? currentReq.paymentAmount ?? currentReq.amount) || 0,
          currency: currentReq.paymentCurrency || currentReq.currency || 'MAD',
          paymentMethod: currentReq.paymentMethod,
          status: 'confirmed',
          paymentStatus: 'confirmed',
          paidOriginalAmount: (currentReq as any).paidOriginalAmount ?? (currentReq as any).paidNetAmount,
          paidGrossAmount: (currentReq as any).paidGrossAmount,
          paidCurrency: currentReq.paidCurrency,
        });

        const approvedReqDraft: AdCampaignRequest = {
          ...currentReq,
          status: 'approved',
          paymentStatus: 'confirmed',
          approvedCampaignId: activatedCampaign.id,
          startDate: finalStart,
          endDate: finalEnd,
          requestedPriorityOrder: finalPriority,
          reviewedAt: nowIso,
          reviewedBy: adminActorName,
          adminNotes: adminNotes || currentReq.adminNotes,
          originalAmount: confirmedComm.originalAmount,
          grossAmount: confirmedComm.grossAmount,
          commissionRate: confirmedComm.commissionRate,
          commissionAmount: confirmedComm.commissionAmount,
          netAmount: confirmedComm.netAmount,
          commissionStatus: confirmedComm.commissionStatus,
          ...(confirmedComm.paidGrossAmount !== undefined
            ? {
                paidOriginalAmount: confirmedComm.paidOriginalAmount,
                paidGrossAmount: confirmedComm.paidGrossAmount,
                paidCommissionAmount: confirmedComm.paidCommissionAmount,
                paidNetAmount: confirmedComm.paidNetAmount,
              }
            : {}),
          updatedAt: nowIso,
        };

        if (confirmedComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: approvedReqDraft.paymentId || approvedReqDraft.id,
            purpose: 'ad_campaign',
            tenantId: approvedReqDraft.tenantId,
            tenantName: approvedReqDraft.tenantName,
            payerName: approvedReqDraft.ownerName || approvedReqDraft.tenantName,
            paymentMethod: String(approvedReqDraft.paymentMethod || 'paypal'),
            paypalOrderId: approvedReqDraft.paypalOrderId,
            transactionId: approvedReqDraft.transactionId,
            originalAmount: confirmedComm.originalAmount,
            grossAmount: confirmedComm.grossAmount,
            currency: confirmedComm.currency,
            paidOriginalAmount: confirmedComm.paidOriginalAmount,
            paidGrossAmount: confirmedComm.paidGrossAmount,
            paidCurrency: confirmedComm.paidCurrency,
            status: 'confirmed',
            paymentStatus: 'confirmed',
          });
          if (commRec) {
            approvedReqDraft.commissionRecordId = commRec.id;
          }
        }
        inMemoryRequests[idx] = approvedReqDraft;
      } else if (decision === 'reject') {
        const failedComm = calculatePaymentCommission({
          originalAmount: Number(currentReq.originalAmount ?? currentReq.paymentAmount ?? currentReq.amount) || 0,
          currency: currentReq.paymentCurrency || currentReq.currency || 'MAD',
          paymentMethod: currentReq.paymentMethod,
          status: 'rejected',
          paymentStatus: 'failed',
        });
        inMemoryRequests[idx] = {
          ...currentReq,
          status: 'rejected',
          paymentStatus: currentReq.paymentStatus === 'pending_verification' ? 'failed' : currentReq.paymentStatus,
          rejectionReason: rejectionReason || 'تم رفض الطلب لعدم استيفاء الشروط المطلوبة.',
          reviewedAt: nowIso,
          reviewedBy: adminActorName,
          adminNotes: adminNotes || currentReq.adminNotes,
          originalAmount: failedComm.originalAmount,
          grossAmount: failedComm.grossAmount,
          commissionRate: 0,
          commissionAmount: 0,
          netAmount: 0,
          commissionStatus: failedComm.isEligibleMethod ? 'excluded_failed' : 'excluded_method',
          updatedAt: nowIso,
        };
        await voidCommissionRecord({
          commissionId: currentReq.commissionRecordId,
          orderId: currentReq.paypalOrderId,
          sourceRecordId: currentReq.paymentId || currentReq.id,
          targetStatus: 'failed',
          reason: rejectionReason || 'تم رفض طلب الحملة الإعلانية.',
          actorName: adminActorName,
        }).catch(() => null);
      } else if (decision === 'correction_requested') {
        inMemoryRequests[idx] = {
          ...currentReq,
          status: 'correction_requested',
          correctionNotes: correctionNotes || 'يرجى مراجعة تفاصيل الحملة وتحديثها.',
          reviewedAt: nowIso,
          reviewedBy: adminActorName,
          adminNotes: adminNotes || currentReq.adminNotes,
          updatedAt: nowIso,
        };
      }

      writeRequestsToDisk(inMemoryRequests);
      return sendJson(res, 200, {
        success: true,
        request: inMemoryRequests[idx],
        campaign: activatedCampaign,
      }, req);
    } catch (err: any) {
      return sendJson(res, 500, { success: false, error: err.message }, req);
    }
  }

  // DELETE /api/ad-campaign-requests/:id (Platform Admin ONLY)
  const deleteReqMatch = cleanUrl.match(/^\/api\/ad-campaign-requests\/([^/]+)$/);
  if (deleteReqMatch && method === 'DELETE') {
    if (!requirePlatformAdmin(req, res, ['ad_campaign_requests_manage', 'ad_campaigns_manage'])) return true;

    const id = decodeURIComponent(deleteReqMatch[1]);
    const filtered = inMemoryRequests.filter((r) => r.id !== id);
    if (filtered.length === inMemoryRequests.length) {
      return sendJson(res, 404, { success: false, error: 'الطلب غير موجود' }, req);
    }
    inMemoryRequests = filtered;
    writeRequestsToDisk(inMemoryRequests);
    return sendJson(res, 200, { success: true, deletedId: id }, req);
  }

  // ==================== 2. PLATFORM AD CAMPAIGNS API (LIVE RANKING) ====================

  // GET /api/ad-campaigns (Public active showcase listing)
  if (cleanUrl === '/api/ad-campaigns' && method === 'GET') {
    const campaigns = await reconcileAdCampaignsFromCloudFirestore();
    return sendJson(res, 200, {
      success: true,
      campaigns,
      total: campaigns.length,
      lastUpdated: new Date().toISOString(),
    }, req);
  }

  // POST /api/ad-campaigns (Platform Admin ONLY)
  if (cleanUrl === '/api/ad-campaigns' && method === 'POST') {
    const caller = requirePlatformAdmin(req, res, ['ad_campaigns_manage', 'ad_campaign_approve']);
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const incoming: Partial<PlatformAdCampaign> = body.campaign || body;

      if (!incoming.tenantId || !incoming.startDate || !incoming.endDate) {
        return sendJson(res, 400, {
          success: false,
          error: 'بيانات الحملة الإعلانية غير مكتملة (معرف الجمعية، تاريخ البداية والنهاية مطلوبان)',
        }, req);
      }

      const nowIso = new Date().toISOString();
      let targetCampaign: PlatformAdCampaign;

      if (incoming.id) {
        const index = inMemoryCampaigns.findIndex((c) => c.id === incoming.id);
        if (index >= 0) {
          targetCampaign = {
            ...inMemoryCampaigns[index],
            ...incoming,
            priorityOrder: Number(incoming.priorityOrder) || 1,
            updatedAt: nowIso,
          } as PlatformAdCampaign;
          inMemoryCampaigns[index] = targetCampaign;
        } else {
          targetCampaign = {
            id: incoming.id,
            tenantId: incoming.tenantId,
            tenantName: incoming.tenantName || 'جمعية',
            tenantSlug: incoming.tenantSlug,
            tenantLogoUrl: incoming.tenantLogoUrl,
            tenantCity: incoming.tenantCity,
            tenantCountry: incoming.tenantCountry,
            priorityOrder: Number(incoming.priorityOrder) || 1,
            startDate: incoming.startDate,
            endDate: incoming.endDate,
            title: incoming.title || '',
            notes: incoming.notes || '',
            enabled: incoming.enabled !== false,
            createdAt: nowIso,
            updatedAt: nowIso,
            createdBy: caller.displayName || 'Super Admin',
          };
          inMemoryCampaigns.push(targetCampaign);
        }
      } else {
        targetCampaign = {
          id: `ad_camp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          tenantId: incoming.tenantId,
          tenantName: incoming.tenantName || 'جمعية',
          tenantSlug: incoming.tenantSlug,
          tenantLogoUrl: incoming.tenantLogoUrl,
          tenantCity: incoming.tenantCity,
          tenantCountry: incoming.tenantCountry,
          priorityOrder: Number(incoming.priorityOrder) || 1,
          startDate: incoming.startDate,
          endDate: incoming.endDate,
          title: incoming.title || '',
          notes: incoming.notes || '',
          enabled: incoming.enabled !== false,
          createdAt: nowIso,
          updatedAt: nowIso,
          createdBy: caller.displayName || 'Super Admin',
        };
        inMemoryCampaigns.push(targetCampaign);
      }

      writeCampaignsToDisk(inMemoryCampaigns);
      return sendJson(res, 200, {
        success: true,
        campaign: targetCampaign,
        campaigns: inMemoryCampaigns,
      }, req);
    } catch (err: any) {
      return sendJson(res, 500, { success: false, error: err.message }, req);
    }
  }

  // PATCH /api/ad-campaigns/:id/toggle (Platform Admin ONLY)
  const toggleMatch = cleanUrl.match(/^\/api\/ad-campaigns\/([^/]+)\/toggle$/);
  if (toggleMatch && (method === 'PATCH' || method === 'POST')) {
    if (!requirePlatformAdmin(req, res, ['ad_campaigns_manage', 'ad_campaign_approve'])) return true;

    try {
      const id = decodeURIComponent(toggleMatch[1]);
      const body = await readBody(req);
      const index = inMemoryCampaigns.findIndex((c) => c.id === id);

      if (index === -1) {
        return sendJson(res, 404, { success: false, error: 'الحملة الإعلانية غير موجودة' }, req);
      }

      const newEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !inMemoryCampaigns[index].enabled;
      inMemoryCampaigns[index] = {
        ...inMemoryCampaigns[index],
        enabled: newEnabled,
        updatedAt: new Date().toISOString(),
      };

      writeCampaignsToDisk(inMemoryCampaigns);
      return sendJson(res, 200, {
        success: true,
        campaign: inMemoryCampaigns[index],
        campaigns: inMemoryCampaigns,
      }, req);
    } catch (err: any) {
      return sendJson(res, 500, { success: false, error: err.message }, req);
    }
  }

  // DELETE /api/ad-campaigns/:id (Platform Admin ONLY)
  const deleteMatch = cleanUrl.match(/^\/api\/ad-campaigns\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    if (!requirePlatformAdmin(req, res, ['ad_campaigns_manage', 'ad_campaign_approve'])) return true;

    const id = decodeURIComponent(deleteMatch[1]);
    const filtered = inMemoryCampaigns.filter((c) => c.id !== id);

    if (filtered.length === inMemoryCampaigns.length) {
      return sendJson(res, 404, { success: false, error: 'الحملة الإعلانية غير موجودة' }, req);
    }

    inMemoryCampaigns = filtered;
    writeCampaignsToDisk(inMemoryCampaigns, false);
    await deleteDocFromFirebaseServer('ad_campaigns', id).catch(() => {});
    return sendJson(res, 200, {
      success: true,
      deletedId: id,
      campaigns: inMemoryCampaigns,
    }, req);
  }

  return false;
}

export function upsertConfirmedAdCampaignRequestFromPayPal(input: {
  requestId?: string;
  tenantId: string;
  tenantName?: string;
  tenantSlug?: string;
  tenantCity?: string;
  tenantCountry?: string;
  ownerId?: string;
  ownerName?: string;
  ownerPhone?: string;
  campaignTitle?: string;
  campaignDescription?: string;
  monthsCount: number;
  startDate?: string;
  endDate?: string;
  amount: number;
  currency: string;
  monthlyRate: number;
  paymentId: string;
  paymentMethod: 'credit_card' | 'paypal';
  paymentReference: string;
  paymentAmount: number;
  paymentCurrency: string;
  transactionId?: string;
  reviewedBy?: string;
  grossAmount?: number;
  originalAmount?: number;
  commissionRate?: number;
  commissionAmount?: number;
  netAmount?: number;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCommissionAmount?: number;
  paidNetAmount?: number;
  paidCurrency?: string;
  commissionStatus?: AdCampaignRequest['commissionStatus'];
  commissionRecordId?: string;
}): AdCampaignRequest {
  if (!inMemoryRequests) {
    inMemoryRequests = readRequestsFromDisk();
  }

  const tenants = readTenantsFromDisk();
  const matchedTenant = tenants.find((t: any) => t && t.id === input.tenantId);

  const nowIso = new Date().toISOString();
  const months = Math.max(1, Math.min(12, Math.floor(Number(input.monthsCount) || 1)));
  const cleanStart =
    input.startDate && String(input.startDate).trim()
      ? String(input.startDate).trim()
      : nowIso.split('T')[0];

  let cleanEnd = input.endDate && String(input.endDate).trim() ? String(input.endDate).trim() : '';
  if (!cleanEnd) {
    const d = new Date(cleanStart);
    if (!Number.isNaN(d.getTime())) {
      d.setMonth(d.getMonth() + months);
      cleanEnd = d.toISOString().split('T')[0];
    } else {
      cleanEnd = new Date(Date.now() + months * 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    }
  }

  const comm = calculatePaymentCommission({
    originalAmount: input.originalAmount ?? input.amount,
    grossAmount: input.grossAmount,
    currency: input.currency || 'MAD',
    paymentMethod: input.paymentMethod,
    status: 'confirmed',
    paymentStatus: 'confirmed',
    paidOriginalAmount: input.paidOriginalAmount ?? input.paidNetAmount,
    paidGrossAmount: input.paidGrossAmount,
    paidCurrency: input.paidCurrency,
  });

  const cleanRequestId = input.requestId ? String(input.requestId).trim() : '';
  const existingIdx = cleanRequestId
    ? inMemoryRequests.findIndex(
        (r) => r.id === cleanRequestId && r.tenantId === input.tenantId && r.status !== 'approved'
      )
    : -1;

  let savedRequest: AdCampaignRequest;

  if (existingIdx >= 0) {
    const existing = inMemoryRequests[existingIdx];
    savedRequest = {
      ...existing,
      tenantName: matchedTenant?.name || input.tenantName || existing.tenantName,
      tenantSlug: matchedTenant?.slug || input.tenantSlug || existing.tenantSlug,
      tenantLogoUrl: matchedTenant?.logoUrl || existing.tenantLogoUrl,
      tenantCity: matchedTenant?.city || input.tenantCity || existing.tenantCity,
      tenantCountry: matchedTenant?.country || input.tenantCountry || existing.tenantCountry,
      ownerId: matchedTenant?.ownerId || input.ownerId || existing.ownerId,
      ownerName: matchedTenant?.ownerName || input.ownerName || existing.ownerName,
      ownerPhone: matchedTenant?.ownerPhone || input.ownerPhone || existing.ownerPhone,
      campaignTitle: input.campaignTitle || existing.campaignTitle,
      campaignDescription: input.campaignDescription ?? existing.campaignDescription,
      monthsCount: months,
      startDate: cleanStart,
      endDate: cleanEnd,
      amount: input.amount,
      currency: input.currency || existing.currency || 'MAD',
      monthlyRate: input.monthlyRate || existing.monthlyRate,
      status: 'paid_pending_review',
      paymentStatus: 'confirmed',
      paymentId: input.paymentId,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference,
      paypalOrderId: input.paymentReference,
      transactionId: input.transactionId,
      paymentSubmittedAt: nowIso,
      paymentAmount: input.paymentAmount,
      paymentCurrency: (input.paymentCurrency || 'USD') as any,
      originalAmount: input.originalAmount ?? comm.originalAmount,
      grossAmount: input.grossAmount ?? comm.grossAmount,
      commissionRate: input.commissionRate ?? comm.commissionRate,
      commissionAmount: input.commissionAmount ?? comm.commissionAmount,
      netAmount: input.netAmount ?? comm.netAmount,
      ...(comm.paidGrossAmount !== undefined
        ? {
            paidOriginalAmount: input.paidOriginalAmount ?? comm.paidOriginalAmount,
            paidGrossAmount: input.paidGrossAmount ?? comm.paidGrossAmount,
            paidCommissionAmount: input.paidCommissionAmount ?? comm.paidCommissionAmount,
            paidNetAmount: input.paidNetAmount ?? comm.paidNetAmount,
            paidCurrency: input.paidCurrency || comm.paidCurrency,
          }
        : {}),
      commissionStatus: input.commissionStatus || comm.commissionStatus,
      ...(input.commissionRecordId ? { commissionRecordId: input.commissionRecordId } : {}),
      adminNotes: input.transactionId
        ? `تم التحقق وتأكيد الدفع عبر PayPal (Transaction: ${input.transactionId})`
        : existing.adminNotes,
      reviewedAt: nowIso,
      reviewedBy: input.reviewedBy || existing.reviewedBy || 'PayPal API Verified',
      updatedAt: nowIso,
    };
    inMemoryRequests[existingIdx] = savedRequest;
  } else {
    savedRequest = {
      id: `ad_req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      tenantId: input.tenantId,
      tenantName: matchedTenant?.name || input.tenantName || 'جمعية',
      tenantSlug: matchedTenant?.slug || input.tenantSlug,
      tenantLogoUrl: matchedTenant?.logoUrl,
      tenantCity: matchedTenant?.city || input.tenantCity,
      tenantCountry: matchedTenant?.country || input.tenantCountry,
      ownerId: matchedTenant?.ownerId || input.ownerId,
      ownerName: matchedTenant?.ownerName || input.ownerName,
      ownerPhone: matchedTenant?.ownerPhone || input.ownerPhone,
      campaignTitle:
        input.campaignTitle || `حملة ترويجية لـ ${matchedTenant?.name || input.tenantName || 'الجمعية'}`,
      campaignDescription: input.campaignDescription || '',
      monthsCount: months,
      startDate: cleanStart,
      endDate: cleanEnd,
      requestedPriorityOrder: 1,
      amount: input.amount,
      currency: input.currency || 'MAD',
      monthlyRate: input.monthlyRate,
      status: 'paid_pending_review',
      paymentStatus: 'confirmed',
      paymentId: input.paymentId,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference,
      paypalOrderId: input.paymentReference,
      transactionId: input.transactionId,
      paymentSubmittedAt: nowIso,
      paymentAmount: input.paymentAmount,
      paymentCurrency: (input.paymentCurrency || 'USD') as any,
      originalAmount: input.originalAmount ?? comm.originalAmount,
      grossAmount: input.grossAmount ?? comm.grossAmount,
      commissionRate: input.commissionRate ?? comm.commissionRate,
      commissionAmount: input.commissionAmount ?? comm.commissionAmount,
      netAmount: input.netAmount ?? comm.netAmount,
      ...(comm.paidGrossAmount !== undefined
        ? {
            paidOriginalAmount: input.paidOriginalAmount ?? comm.paidOriginalAmount,
            paidGrossAmount: input.paidGrossAmount ?? comm.paidGrossAmount,
            paidCommissionAmount: input.paidCommissionAmount ?? comm.paidCommissionAmount,
            paidNetAmount: input.paidNetAmount ?? comm.paidNetAmount,
            paidCurrency: input.paidCurrency || comm.paidCurrency,
          }
        : {}),
      commissionStatus: input.commissionStatus || comm.commissionStatus,
      ...(input.commissionRecordId ? { commissionRecordId: input.commissionRecordId } : {}),
      adminNotes: input.transactionId
        ? `تم التحقق وتأكيد الدفع عبر PayPal (Transaction: ${input.transactionId})`
        : undefined,
      reviewedAt: nowIso,
      reviewedBy: input.reviewedBy || 'PayPal API Verified',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    inMemoryRequests.unshift(savedRequest);
  }

  writeRequestsToDisk(inMemoryRequests);
  return savedRequest;
}
