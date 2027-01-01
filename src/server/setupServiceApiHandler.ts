import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type {
  PlatformSetupServiceConfig,
  PlatformSetupServiceItem,
  PlatformSetupServiceRequest,
  SetupServicePaymentStatus,
  SetupServiceExecutionStatus,
} from '../types';
import {
  offloadBase64ToDisk,
  readJsonFileSync,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  listCollectionFromFirebaseServer,
  ensureLocalImagePersistedToCloudFirestore,
} from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  requireTenantAdmin,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import { calculatePaymentCommission } from '../utils/paymentCommissionEngine';
import { upsertVerifiedGatewayCommissionRecord, voidCommissionRecord } from './commissionLedger';

export const DEFAULT_SETUP_SERVICE_ITEMS: PlatformSetupServiceItem[] = [
  {
    id: 'item_interface',
    title: 'إعداد الواجهة الإلكترونية',
    description: 'تصميم وتجهيز واجهة خاصة بجمعيتك تعكس هويتها وأهدافها.',
  },
  {
    id: 'item_info',
    title: 'إضافة معلومات الجمعية',
    description: 'إدخال الاسم الرسمي للجمعية، والشعار، والعنوان، ومعلومات التواصل، والحساب البنكي.',
  },
  {
    id: 'item_card',
    title: 'تجهيز بطاقة الانخراط',
    description: 'تنسيق وإعداد بطاقة انخراط احترافية خاصة بأعضاء الجمعية.',
  },
  {
    id: 'item_stamps',
    title: 'إعداد الأختام والتوقيعات',
    description: 'إضافة ختم الجمعية وختم رئيس الجمعية، وتجهيزهما للاستخدام ضمن الوثائق والنماذج المتاحة على المنصة.',
  },
  {
    id: 'item_sections',
    title: 'تنظيم أقسام المنصة',
    description: 'إعداد الأقسام المختلفة وترتيبها بما يتناسب مع احتياجات الجمعية ويسهّل إدارة شؤونها.',
  },
  {
    id: 'item_activities',
    title: 'إضافة الأنشطة والمشاريع',
    description: 'إدخال أنشطة الجمعية ومشاريعها التنموية والاجتماعية، إذا كانت متوفرة لدى الجمعية.',
  },
  {
    id: 'item_board',
    title: 'إضافة أعضاء مكتب الجمعية',
    description: 'تسجيل بيانات أعضاء المكتب المسير وتنظيم معلوماتهم وفقًا للبيانات المقدمة.',
  },
  {
    id: 'item_members',
    title: 'إضافة المنخرطين',
    description: 'إدخال بيانات المنخرطين الحاليين في الجمعية، إذا توفرت قوائمهم ومعلوماتهم.',
  },
];

export const DEFAULT_SETUP_SERVICE_BASELINE_ISO = '2026-12-10T00:00:00.000Z';
export const DEFAULT_SETUP_SERVICE_BASELINE_VERSION = 4;

export const DEFAULT_SETUP_SERVICE_CONFIG: PlatformSetupServiceConfig = {
  id: 'config',
  serviceFeeMad: 100,
  currency: 'MAD',
  title: 'سنقوم بإعداد منصة جمعيتك نيابة عنك',
  introText:
    'سنتولى إعداد وتجهيز واجهة منصة جمعيتك بعناية واحترافية، مع إدخال جميع معلوماتها وبياناتها الأساسية، لتكون جاهزة للاستخدام وتسهيل عملية إدارة أنشطتها وتنظيم شؤونها.',
  servicesHeading: 'تشمل خدمتنا:',
  serviceItems: DEFAULT_SETUP_SERVICE_ITEMS,
  goalText: '🤝 هدفنا هو أن نوفّر عليك الوقت والجهد، ونجعل منصة جمعيتك جاهزة للانطلاق.',
  updatedAt: DEFAULT_SETUP_SERVICE_BASELINE_ISO,
  updatedBy: 'النظام الرئيسي',
  version: DEFAULT_SETUP_SERVICE_BASELINE_VERSION,
};

export function isLegacyUntouchedDefaultSetupConfig(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const fee = Number(raw.serviceFeeMad);
  if (fee !== 150) return false;
  const updatedBy = typeof raw.updatedBy === 'string' ? raw.updatedBy.trim() : 'النظام الرئيسي';
  if (updatedBy && updatedBy !== 'النظام الرئيسي') return false;
  const ver = Number(raw.version || 1);
  if (ver > 3) return false;
  const updatedMs = Date.parse(String(raw.updatedAt || raw._updatedAt || '')) || 0;
  return updatedMs === 0 || updatedMs < Date.parse('2026-12-01T00:00:00.000Z');
}

function getDataDir(): string {
  const dir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getConfigFilePath(): string {
  return path.join(getDataDir(), 'platform_setup_service_config.json');
}

function getRequestsFilePath(): string {
  return path.join(getDataDir(), 'platform_setup_service_requests.json');
}

export function sanitizeSetupServiceConfig(raw: any, fallbackVersion = DEFAULT_SETUP_SERVICE_BASELINE_VERSION): PlatformSetupServiceConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETUP_SERVICE_CONFIG };
  }

  const isLegacyDefault = isLegacyUntouchedDefaultSetupConfig(raw);
  const parsedFee = isLegacyDefault ? DEFAULT_SETUP_SERVICE_CONFIG.serviceFeeMad : Number(raw.serviceFeeMad);
  const serviceFeeMad = Number.isFinite(parsedFee) && parsedFee > 0 ? Math.round(parsedFee * 100) / 100 : DEFAULT_SETUP_SERVICE_CONFIG.serviceFeeMad;

  const rawItems = Array.isArray(raw.serviceItems) && raw.serviceItems.length > 0
    ? raw.serviceItems
    : DEFAULT_SETUP_SERVICE_ITEMS;

  const serviceItems: PlatformSetupServiceItem[] = rawItems
    .map((item: any, idx: number) => ({
      id: typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : `item_${idx + 1}`,
      title: typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : DEFAULT_SETUP_SERVICE_ITEMS[idx]?.title || `خدمة ${idx + 1}`,
      description: typeof item?.description === 'string' && item.description.trim() ? item.description.trim() : DEFAULT_SETUP_SERVICE_ITEMS[idx]?.description || '',
    }))
    .filter((item: PlatformSetupServiceItem) => item.title.length > 0);

  return {
    id: 'config',
    serviceFeeMad,
    currency: typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim() : 'MAD',
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : DEFAULT_SETUP_SERVICE_CONFIG.title,
    introText: typeof raw.introText === 'string' && raw.introText.trim() ? raw.introText.trim() : DEFAULT_SETUP_SERVICE_CONFIG.introText,
    servicesHeading: typeof raw.servicesHeading === 'string' && raw.servicesHeading.trim() ? raw.servicesHeading.trim() : DEFAULT_SETUP_SERVICE_CONFIG.servicesHeading,
    serviceItems: serviceItems.length > 0 ? serviceItems : DEFAULT_SETUP_SERVICE_ITEMS,
    goalText: typeof raw.goalText === 'string' && raw.goalText.trim() ? raw.goalText.trim() : DEFAULT_SETUP_SERVICE_CONFIG.goalText,
    updatedAt: isLegacyDefault
      ? DEFAULT_SETUP_SERVICE_BASELINE_ISO
      : typeof raw.updatedAt === 'string' && raw.updatedAt
      ? raw.updatedAt
      : DEFAULT_SETUP_SERVICE_CONFIG.updatedAt,
    updatedBy: typeof raw.updatedBy === 'string' && raw.updatedBy ? raw.updatedBy : DEFAULT_SETUP_SERVICE_CONFIG.updatedBy,
    ...(typeof raw.updatedByUid === 'string' && raw.updatedByUid ? { updatedByUid: raw.updatedByUid } : {}),
    version: isLegacyDefault
      ? DEFAULT_SETUP_SERVICE_BASELINE_VERSION
      : typeof raw.version === 'number' && raw.version > 0
      ? raw.version
      : fallbackVersion,
  };
}

export function readServerSetupServiceConfig(): PlatformSetupServiceConfig {
  const filePath = getConfigFilePath();
  try {
    const parsed = readJsonFileSync<any>(filePath, null);
    if (parsed && typeof parsed === 'object') {
      const sanitized = sanitizeSetupServiceConfig(parsed);
      if (isLegacyUntouchedDefaultSetupConfig(parsed)) {
        try {
          writeJsonFileAtomicSync(filePath, sanitized, 'setup_service');
        } catch {}
      }
      return sanitized;
    }
  } catch (err) {
    console.error('Failed to read setup service config:', err);
  }
  return { ...DEFAULT_SETUP_SERVICE_CONFIG };
}

export function writeServerSetupServiceConfig(
  incoming: Partial<PlatformSetupServiceConfig>,
  updatedBy = 'الإدارة العامة للمنصة'
): PlatformSetupServiceConfig {
  const current = readServerSetupServiceConfig();
  const nextVersion = Math.max(
    DEFAULT_SETUP_SERVICE_BASELINE_VERSION + 1,
    (current.version || DEFAULT_SETUP_SERVICE_BASELINE_VERSION) + 1
  );
  const merged = sanitizeSetupServiceConfig(
    {
      ...current,
      ...incoming,
      id: 'config',
      updatedAt: new Date().toISOString(),
      updatedBy: incoming.updatedBy || updatedBy,
      version: nextVersion,
    },
    nextVersion
  );

  const filePath = getConfigFilePath();
  writeJsonFileAtomicSync(filePath, merged, 'setup_service');
  return readServerSetupServiceConfig();
}

export function readServerSetupServiceRequests(): PlatformSetupServiceRequest[] {
  const filePath = getRequestsFilePath();
  try {
    const parsed = readJsonFileSync<any>(filePath, () => []);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Failed to read setup service requests:', err);
    return [];
  }
}

export function writeServerSetupServiceRequests(requests: PlatformSetupServiceRequest[]): PlatformSetupServiceRequest[] {
  const filePath = getRequestsFilePath();
  const clean = Array.isArray(requests) ? requests : [];
  writeJsonFileAtomicSync(filePath, clean, 'setup_service');
  return clean;
}

function sendJson(res: ServerResponse, statusCode: number, payload: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, payload);
}

function parseJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 25 * 1024 * 1024) {
        reject(new Error('Payload too large'));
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

export async function handleSetupServiceApi(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const rawUrl = req.url || '';
  const urlObj = new URL(rawUrl, 'http://localhost');
  const pathname = urlObj.pathname;

  if (!pathname.startsWith('/api/setup-service')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  try {
    // 1. GET /api/setup-service/config (Public pricing & service items display)
    if (pathname === '/api/setup-service/config' && req.method === 'GET') {
      let config = readServerSetupServiceConfig();
      try {
        const cloudConfig = await getDocFromFirebaseServer<PlatformSetupServiceConfig>('platform_setup_service', 'config');
        if (
          cloudConfig &&
          !isLegacyUntouchedDefaultSetupConfig(cloudConfig) &&
          typeof cloudConfig.serviceFeeMad === 'number' &&
          cloudConfig.serviceFeeMad > 0
        ) {
          const cloudVer = Number(cloudConfig.version || 0);
          const localVer = Number(config.version || 0);
          if (cloudVer > localVer || (config.updatedAt === DEFAULT_SETUP_SERVICE_BASELINE_ISO && cloudConfig.updatedAt !== DEFAULT_SETUP_SERVICE_BASELINE_ISO)) {
            config = sanitizeSetupServiceConfig(cloudConfig, cloudVer || DEFAULT_SETUP_SERVICE_BASELINE_VERSION);
            const filePath = getConfigFilePath();
            fs.writeFileSync(filePath, JSON.stringify(config, null, 2), 'utf-8');
          }
        }
      } catch (err) {
        console.warn('[SetupServiceAPI] Cloud config check warning:', err);
      }
      sendJson(res, 200, { ok: true, config }, req);
      return true;
    }

    // 2. PUT or POST /api/setup-service/config (Platform Admin ONLY)
    if (pathname === '/api/setup-service/config' && (req.method === 'PUT' || req.method === 'POST')) {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'associations_manage']);
      if (!caller) return true;

      const body = await parseJsonBody(req);
      const rawConfig = body.config || body;

      const feeNum = Number(rawConfig?.serviceFeeMad);
      if (!Number.isFinite(feeNum) || feeNum <= 0) {
        sendJson(res, 400, {
          ok: false,
          error: 'يرجى إدخال مبلغ صحيح وأكبر من صفر لرسوم الخدمة (لا يُسمح بالقيم السالبة أو الصفرية).',
        }, req);
        return true;
      }

      const saved = writeServerSetupServiceConfig(rawConfig, caller.displayName || 'الإدارة العامة للمنصة');

      let cloudPersisted = false;
      try {
        cloudPersisted = await saveDocToFirebaseServer('platform_setup_service', 'config', saved);
      } catch (cloudErr) {
        console.warn('[SetupServiceAPI] Cloud Firestore save warning:', cloudErr);
      }

      const verified = readServerSetupServiceConfig();
      sendJson(res, 200, {
        ok: true,
        cloudPersisted,
        config: verified,
        message: 'تم حفظ التعديلات بنجاح',
      }, req);
      return true;
    }

    // 3. GET /api/setup-service/requests (Platform Admin OR Owning Tenant Admin)
    if (pathname === '/api/setup-service/requests' && req.method === 'GET') {
      const caller = resolveVerifiedCaller(req);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'غير مصرح بالوصول: يلزم تسجيل الدخول لعرض طلبات الإعداد.' }, req);
        return true;
      }

      const isPlatformViewer =
        caller.role === 'master_super_admin' ||
        (caller.role === 'platform_sub_admin' &&
          Boolean(
            caller.platformPermissions?.payments_manage ||
              caller.platformPermissions?.associations_manage ||
              caller.platformPermissions?.associations_view ||
              caller.platformPermissions?.tenants_requests_manage
          ));

      if (!isPlatformViewer && caller.role !== 'admin' && caller.role !== 'sub_admin') {
        sendJson(res, 403, { ok: false, error: 'ممنوع: لا تملك صلاحية عرض طلبات خدمة الإعداد.' }, req);
        return true;
      }

      const tenantIdFilter = urlObj.searchParams.get('tenantId')?.trim() || '';
      if (!isPlatformViewer && tenantIdFilter && tenantIdFilter !== caller.tenantId) {
        sendJson(res, 403, { ok: false, error: 'ممنوع: غير مصرح بعرض طلبات جمعية أخرى.' }, req);
        return true;
      }

      let requests = readServerSetupServiceRequests();

      try {
        const cloudDocs = await listCollectionFromFirebaseServer<PlatformSetupServiceRequest>('setup_service_requests');
        if (Array.isArray(cloudDocs) && cloudDocs.length > 0) {
          const mapById = new Map<string, PlatformSetupServiceRequest>();
          for (const r of requests) {
            if (r && r.id) mapById.set(r.id, r);
          }
          let changed = false;
          for (const c of cloudDocs) {
            if (c && c.id) {
              const existing = mapById.get(c.id);
              if (!existing || (c.updatedAt && (!existing.updatedAt || c.updatedAt > existing.updatedAt))) {
                mapById.set(c.id, c);
                changed = true;
              }
            }
          }
          if (changed) {
            requests = Array.from(mapById.values()).sort(
              (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
            );
            writeServerSetupServiceRequests(requests);
          }
        }
      } catch (err) {
        console.warn('[SetupServiceAPI] Cloud requests merge warning:', err);
      }

      const sorted = [...requests].sort(
        (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
      );
      const filtered = !isPlatformViewer
        ? sorted.filter((r) => r.tenantId === caller.tenantId)
        : tenantIdFilter
        ? sorted.filter((r) => r.tenantId === tenantIdFilter)
        : sorted;

      sendJson(res, 200, { ok: true, requests: filtered }, req);
      return true;
    }

    // 4. POST /api/setup-service/requests (Tenant Admin or Platform Admin)
    if (pathname === '/api/setup-service/requests' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const reqData = body.request || body;

      const tenantId = typeof reqData.tenantId === 'string' ? reqData.tenantId.trim() : '';
      const tenantName = typeof reqData.tenantName === 'string' ? reqData.tenantName.trim() : '';
      if (!tenantId || !tenantName) {
        sendJson(res, 400, {
          ok: false,
          error: 'بيانات الجمعية غير مكتملة (معرف الجمعية واسمها مطلوبان لربط الطلب).',
        }, req);
        return true;
      }

      if (!requireTenantAdmin(req, res, tenantId)) return true;

      const currentConfig = readServerSetupServiceConfig();
      const amount = currentConfig.serviceFeeMad;

      let proofDocumentUrl = typeof reqData.proofDocumentUrl === 'string' ? reqData.proofDocumentUrl : '';
      if (proofDocumentUrl && proofDocumentUrl.startsWith('data:')) {
        const commaIdx = proofDocumentUrl.indexOf(',');
        if (commaIdx === -1) {
          sendJson(res, 400, { ok: false, error: 'صيغة ملف الإثبات غير صالحة.' }, req);
          return true;
        }
        const header = proofDocumentUrl.slice(5, commaIdx);
        const declaredMime = header.split(';')[0].trim();
        if (!header.includes(';base64')) {
          sendJson(res, 400, { ok: false, error: 'يُمنع رفع ملفات نصية غير آمنة.' }, req);
          return true;
        }
        const buf = Buffer.from(proofDocumentUrl.slice(commaIdx + 1), 'base64');
        const check = validateSafeUploadedBuffer(buf, declaredMime, reqData.proofFileName);
        if (!check.ok) {
          sendJson(res, 400, { ok: false, error: (check as any).error }, req);
          return true;
        }
        proofDocumentUrl = offloadBase64ToDisk(proofDocumentUrl, 'setup_service') || '';
      }

      const nowIso = new Date().toISOString();
      const chosenMethod = reqData.paymentMethod || 'bank_transfer';
      const chosenCurrency = currentConfig.currency || 'MAD';
      const pendingComm = calculatePaymentCommission({
        originalAmount: amount,
        currency: chosenCurrency,
        paymentMethod: chosenMethod,
        status: 'pending_review',
        paymentStatus: 'pending_review',
      });
      const newRequest: PlatformSetupServiceRequest = {
        id: `setup_req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        tenantId,
        tenantName,
        tenantSlug: reqData.tenantSlug || '',
        tenantCity: reqData.tenantCity || '',
        tenantCountry: reqData.tenantCountry || 'المغرب',
        ownerId: reqData.ownerId || '',
        ownerName: reqData.ownerName || 'مسؤول الجمعية',
        ownerPhone: reqData.ownerPhone || '',
        amount,
        originalAmount: pendingComm.originalAmount,
        currency: chosenCurrency,
        paymentMethod: chosenMethod,
        paymentMethodLabel:
          reqData.paymentMethodLabel ||
          (chosenMethod === 'bank_transfer_cih'
            ? 'تحويل بنكي (CIH Bank)'
            : chosenMethod === 'bank_transfer'
            ? 'تحويل بنكي (Attijariwafa Bank)'
            : chosenMethod === 'cash_plus'
            ? 'تحويل Cash Plus'
            : 'تحويل بنكي'),
        proofDocumentUrl,
        proofFileName: reqData.proofFileName || '',
        transactionReference: reqData.transactionReference || '',
        notes: reqData.notes || '',
        paymentStatus: 'pending_review',
        serviceStatus: 'pending_review',
        grossAmount: pendingComm.grossAmount,
        commissionRate: pendingComm.commissionRate,
        commissionAmount: pendingComm.commissionAmount,
        netAmount: pendingComm.netAmount,
        commissionStatus: pendingComm.commissionStatus,
        submittedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const existing = readServerSetupServiceRequests();
      const updated = [newRequest, ...existing];
      writeServerSetupServiceRequests(updated);

      try {
        if (proofDocumentUrl && proofDocumentUrl.startsWith('/api/images/')) {
          await ensureLocalImagePersistedToCloudFirestore(proofDocumentUrl, {
            tenantId,
            category: 'setup_receipts',
            originalName: reqData.proofFileName,
            uploadedBy: newRequest.ownerName,
          }).catch(() => false);
        }
        await saveDocToFirebaseServer('setup_service_requests', newRequest.id, newRequest);
      } catch (err) {
        console.warn('[SetupServiceAPI] Cloud Firestore request save warning:', err);
      }

      sendJson(res, 200, {
        ok: true,
        request: newRequest,
        message: 'شكراً لكم! تم استلام طلب تأكيد الدفع وإثبات التحويل بنجاح وهو الآن قيد المراجعة الإدارية.',
      }, req);
      return true;
    }

    // 5. PUT or POST /api/setup-service/requests/status (Platform Admin ONLY)
    if (pathname === '/api/setup-service/requests/status' && (req.method === 'PUT' || req.method === 'POST')) {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'associations_manage', 'tenants_requests_manage']);
      if (!caller) return true;

      const body = await parseJsonBody(req);
      const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
      if (!requestId) {
        sendJson(res, 400, { ok: false, error: 'معرف الطلب مطلوب.' }, req);
        return true;
      }

      const requests = readServerSetupServiceRequests();
      const idx = requests.findIndex((r) => r.id === requestId);
      if (idx === -1) {
        sendJson(res, 404, { ok: false, error: 'لم يتم العثور على الطلب المحدد.' }, req);
        return true;
      }

      const target = requests[idx];
      const nextPaymentStatus: SetupServicePaymentStatus = body.paymentStatus || target.paymentStatus;
      let nextServiceStatus: SetupServiceExecutionStatus = body.serviceStatus || target.serviceStatus;

      if (nextPaymentStatus !== 'verified' && (nextServiceStatus === 'in_progress' || nextServiceStatus === 'completed')) {
        sendJson(res, 400, {
          ok: false,
          error: 'لا يمكن اعتبار الخدمة مدفوعة أو مكتملة قبل التحقق من الدفع وتأكيده أولاً.',
        }, req);
        return true;
      }

      if (nextPaymentStatus === 'rejected' || nextPaymentStatus === 'refunded' || nextPaymentStatus === 'cancelled') {
        nextServiceStatus = 'rejected';
      } else if (nextPaymentStatus === 'verified' && nextServiceStatus === 'pending_review') {
        nextServiceStatus = 'in_progress';
      }

      const nowIso = new Date().toISOString();
      const calcComm = calculatePaymentCommission({
        originalAmount: Number(target.originalAmount ?? target.amount) || 0,
        currency: target.currency || 'MAD',
        paymentMethod: target.paymentMethodLabel || target.paymentMethod,
        status: nextPaymentStatus,
        paymentStatus: nextPaymentStatus,
        paidOriginalAmount: target.paidOriginalAmount ?? target.paidNetAmount,
        paidGrossAmount: target.paidGrossAmount ?? target.paidAmount,
        paidCurrency: target.paidCurrency,
      });

      const updatedRequest: PlatformSetupServiceRequest = {
        ...target,
        paymentStatus: nextPaymentStatus,
        serviceStatus: nextServiceStatus,
        rejectionReason: body.rejectionReason !== undefined ? body.rejectionReason : target.rejectionReason,
        adminNotes: body.adminNotes !== undefined ? body.adminNotes : target.adminNotes,
        originalAmount: calcComm.originalAmount,
        grossAmount: calcComm.grossAmount,
        commissionRate: calcComm.commissionRate,
        commissionAmount: calcComm.commissionAmount,
        netAmount: calcComm.netAmount,
        commissionStatus: calcComm.commissionStatus,
        ...(calcComm.paidGrossAmount !== undefined
          ? {
              paidOriginalAmount: calcComm.paidOriginalAmount,
              paidGrossAmount: calcComm.paidGrossAmount,
              paidCommissionAmount: calcComm.paidCommissionAmount,
              paidNetAmount: calcComm.paidNetAmount,
            }
          : {}),
        reviewedAt: nowIso,
        reviewedBy: caller.displayName || 'الإدارة العامة للمنصة',
        updatedAt: nowIso,
      };

      if (calcComm.isCountable && nextPaymentStatus === 'verified') {
        const commRec = await upsertVerifiedGatewayCommissionRecord({
          sourceRecordId: updatedRequest.id,
          purpose: 'setup_service',
          tenantId: updatedRequest.tenantId,
          tenantName: updatedRequest.tenantName,
          payerName: updatedRequest.ownerName,
          paymentMethod: String(updatedRequest.paymentMethodLabel || updatedRequest.paymentMethod || 'paypal'),
          paypalOrderId: updatedRequest.paypalOrderId || updatedRequest.transactionReference,
          transactionId: updatedRequest.transactionId,
          originalAmount: calcComm.originalAmount,
          grossAmount: calcComm.grossAmount,
          currency: calcComm.currency,
          paidOriginalAmount: calcComm.paidOriginalAmount,
          paidGrossAmount: calcComm.paidGrossAmount,
          paidCurrency: calcComm.paidCurrency,
          status: 'confirmed',
          paymentStatus: 'verified',
        });
        if (commRec) {
          updatedRequest.commissionRecordId = commRec.id;
        }
      } else if (nextPaymentStatus === 'rejected' || nextPaymentStatus === 'refunded' || nextPaymentStatus === 'cancelled') {
        await voidCommissionRecord({
          commissionId: target.commissionRecordId,
          orderId: target.paypalOrderId || target.transactionReference,
          captureId: target.transactionId,
          sourceRecordId: target.id,
          targetStatus: nextPaymentStatus === 'refunded' ? 'refunded' : nextPaymentStatus === 'cancelled' ? 'cancelled' : 'failed',
          reason: body.rejectionReason || 'تحديث حالة دفع خدمة الإعداد إلى مستبعد.',
          actorName: caller.displayName || 'الإدارة العامة للمنصة',
        }).catch(() => null);
      }

      requests[idx] = updatedRequest;
      writeServerSetupServiceRequests(requests);

      try {
        await saveDocToFirebaseServer('setup_service_requests', updatedRequest.id, updatedRequest);
      } catch (err) {
        console.warn('[SetupServiceAPI] Cloud Firestore status update warning:', err);
      }

      sendJson(res, 200, {
        ok: true,
        request: updatedRequest,
        message: 'تم تحديث حالة الطلب بنجاح.',
      }, req);
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'Setup service endpoint not found' }, req);
    return true;
  } catch (err: any) {
    console.error('SetupService API Error:', err);
    sendJson(res, 500, { ok: false, error: err?.message || 'Internal Server Error' }, req);
    return true;
  }
}
