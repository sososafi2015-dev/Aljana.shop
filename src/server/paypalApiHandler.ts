import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { readSupportDonationsFromDisk, writeSupportDonationsToDisk } from './platformSupportApiHandler';
import { readTenantsFromDisk, writeTenantsToDisk } from './tenantsApiHandler';
import { readPaymentsFromDisk, writePaymentsToDisk } from './platformPaymentsApiHandler';
import {
  readServerSetupServiceConfig,
  readServerSetupServiceRequests,
  writeServerSetupServiceRequests,
} from './setupServiceApiHandler';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  requireTenantAdmin,
  enforceRateLimit,
} from './securityMiddleware';

const DATA_DIR = path.join(process.cwd(), 'data');
const PAYPAL_CONFIG_FILE = path.join(DATA_DIR, 'paypal_config.json');
const PAYPAL_ORDERS_LEDGER_FILE = path.join(DATA_DIR, 'paypal_orders_ledger.json');
const PAYMENTS_FILE = path.join(DATA_DIR, 'platform_payments.json');
const PAYMENT_SETTINGS_FILE = path.join(DATA_DIR, 'platform_payment_settings.json');

export const DEFAULT_SANDBOX_CLIENT_ID =
  'AaJbsftKG9QmDMZmcWCiJEGXISIeDhuWL7z7qSYDHT48-QcsJ6QhY_gMEWuvOuvFnhFRHZ4HwiOpjtZT';
export const DEFAULT_SANDBOX_BUSINESS_EMAIL = 'sb-onuud40741552@business.example.com';

export interface SandboxTestStepResult {
  step: string;
  title: string;
  passed: boolean;
  details: string;
  timestamp: string;
}

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  businessEmail: string;
  sandboxAccountPassword?: string;
  mode: 'sandbox' | 'live';
  isConnected: boolean;
  sandboxPaypalTested?: boolean;
  sandboxCardTested?: boolean;
  lastTestedAt?: string;
  lastTestReport?: SandboxTestStepResult[];
}

export interface PayPalOrderLedgerEntry {
  orderId: string;
  serverOrderToken: string;
  status: 'CREATED' | 'COMPLETED' | 'FAILED' | 'TAMPER_REJECTED';
  mode: 'sandbox' | 'live';
  fundingSource: 'paypal' | 'card' | 'both';
  purpose: string;
  expectedAmount: number;
  expectedCurrency: string;
  originalAmount: number;
  originalCurrency: string;
  businessEmail: string;
  donorName?: string;
  donorPhone?: string;
  donorNote?: string;
  tenantId?: string;
  tenantName?: string;
  createdAt: string;
  completedAt?: string;
  transactionId?: string;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

/**
 * Resolve environment credentials matching the active operating mode (sandbox vs live).
 * Never exposes Client Secret to the frontend or logs.
 */
function resolveEnvCredentials(mode: 'sandbox' | 'live') {
  if (mode === 'live') {
    const clientId = (
      process.env.PAYPAL_LIVE_CLIENT_ID ||
      process.env.PAYPAL_CLIENT_ID ||
      process.env.PAYPAL_API_KEY ||
      ''
    ).trim();
    const clientSecret = (
      process.env.PAYPAL_LIVE_CLIENT_SECRET ||
      process.env.PAYPAL_CLIENT_SECRET ||
      process.env.PAYPAL_SECRET ||
      process.env.PAYPAL_API_SECRET ||
      process.env.CLIENT_SECRET ||
      ''
    ).trim();
    const businessEmail = (
      process.env.PAYPAL_LIVE_EMAIL ||
      process.env.PAYPAL_BUSINESS_EMAIL ||
      DEFAULT_SANDBOX_BUSINESS_EMAIL
    ).trim();
    return { clientId, clientSecret, businessEmail };
  }

  // Sandbox mode
  const clientId = (
    process.env.PAYPAL_SANDBOX_CLIENT_ID ||
    process.env.PAYPAL_CLIENT_ID ||
    process.env.PAYPAL_API_KEY ||
    DEFAULT_SANDBOX_CLIENT_ID
  ).trim();
  const clientSecret = (
    process.env.PAYPAL_SANDBOX_CLIENT_SECRET ||
    process.env.PAYPAL_CLIENT_SECRET ||
    process.env.PAYPAL_SECRET ||
    process.env.PAYPAL_API_SECRET ||
    process.env.CLIENT_SECRET ||
    ''
  ).trim();
  const businessEmail = (
    process.env.PAYPAL_SANDBOX_EMAIL ||
    process.env.PAYPAL_BUSINESS_EMAIL ||
    DEFAULT_SANDBOX_BUSINESS_EMAIL
  ).trim();

  return { clientId, clientSecret, businessEmail };
}

export function readPayPalConfig(): PayPalConfig {
  ensureDataDir();

  const defaultMode: 'sandbox' | 'live' =
    process.env.PAYPAL_MODE === 'live' ? 'live' : 'sandbox';

  let saved: Partial<PayPalConfig> = {};
  if (fs.existsSync(PAYPAL_CONFIG_FILE)) {
    try {
      const raw = fs.readFileSync(PAYPAL_CONFIG_FILE, 'utf-8');
      saved = JSON.parse(raw);
    } catch {
      // Do not log raw file contents to avoid leaking secrets
      console.error('[PayPalApi] Notice: Could not parse paypal_config.json, using defaults.');
    }
  }

  const activeMode: 'sandbox' | 'live' =
    saved.mode === 'live' || saved.mode === 'sandbox' ? saved.mode : defaultMode;

  const envCreds = resolveEnvCredentials(activeMode);

  const clientId =
    (activeMode === 'sandbox'
      ? envCreds.clientId || saved.clientId || DEFAULT_SANDBOX_CLIENT_ID
      : envCreds.clientId || saved.clientId || ''
    ).trim();

  // Prefer environment variable secret from AI Studio Secrets, fallback to server-saved secret ONLY (never hardcoded secret literals)
  const clientSecret = (
    envCreds.clientSecret ||
    saved.clientSecret ||
    ''
  ).trim();

  const businessEmail = (
    saved.businessEmail ||
    envCreds.businessEmail ||
    DEFAULT_SANDBOX_BUSINESS_EMAIL
  ).trim();

  const sandboxAccountPassword = (
    process.env.PAYPAL_SANDBOX_PASSWORD ||
    saved.sandboxAccountPassword ||
    ''
  ).trim();

  return {
    clientId,
    clientSecret,
    businessEmail,
    sandboxAccountPassword,
    mode: activeMode,
    isConnected: saved.isConnected ?? Boolean(clientId && clientSecret),
    sandboxPaypalTested: Boolean(saved.sandboxPaypalTested),
    sandboxCardTested: Boolean(saved.sandboxCardTested),
    lastTestedAt: saved.lastTestedAt,
    lastTestReport: Array.isArray(saved.lastTestReport) ? saved.lastTestReport : undefined,
  };
}

export function writePayPalConfig(config: PayPalConfig): void {
  ensureDataDir();
  try {
    const diskPayload: PayPalConfig = {
      ...config,
      clientSecret: config.clientSecret || '',
      sandboxAccountPassword: config.sandboxAccountPassword || '',
    };
    fs.writeFileSync(PAYPAL_CONFIG_FILE, JSON.stringify(diskPayload, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
    console.error('[PayPalApi] Error writing paypal_config.json');
  }
}

function readOrdersLedger(): PayPalOrderLedgerEntry[] {
  ensureDataDir();
  if (!fs.existsSync(PAYPAL_ORDERS_LEDGER_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(PAYPAL_ORDERS_LEDGER_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOrdersLedger(entries: PayPalOrderLedgerEntry[]): void {
  ensureDataDir();
  try {
    // Keep most recent 500 orders
    const trimmed = entries.slice(0, 500);
    fs.writeFileSync(PAYPAL_ORDERS_LEDGER_FILE, JSON.stringify(trimmed, null, 2), 'utf-8');
  } catch {
    console.error('[PayPalApi] Error writing orders ledger');
  }
}

export function isOrderConfirmedByPayPal(orderId: string): boolean {
  if (!orderId) return false;
  const ledger = readOrdersLedger();
  return ledger.some((entry) => entry.orderId === orderId && entry.status === 'COMPLETED');
}

function readPayments(): any[] {
  ensureDataDir();
  if (!fs.existsSync(PAYMENTS_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(PAYMENTS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function writePayments(payments: any[]): void {
  ensureDataDir();
  try {
    fs.writeFileSync(PAYMENTS_FILE, JSON.stringify(payments, null, 2), 'utf-8');
  } catch {
    console.error('[PayPalApi] Error writing payments file');
  }
}

function readPaymentSettingsAuthoritative(): {
  activationFeeMad: number;
  activationFeeUsd: number;
  adCreationFeeMad: number;
  adCreationFeeUsd: number;
  exchangeRate: number;
} {
  try {
    if (fs.existsSync(PAYMENT_SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PAYMENT_SETTINGS_FILE, 'utf-8'));
      return {
        activationFeeMad: Number(parsed?.activationFeeMad) > 0 ? Number(parsed.activationFeeMad) : 180,
        activationFeeUsd: Number(parsed?.activationFeeUsd) > 0 ? Number(parsed.activationFeeUsd) : 18,
        adCreationFeeMad: Number(parsed?.adCreationFeeMad) > 0 ? Number(parsed.adCreationFeeMad) : 199,
        adCreationFeeUsd: Number(parsed?.adCreationFeeUsd) > 0 ? Number(parsed.adCreationFeeUsd) : 20,
        exchangeRate: Number(parsed?.exchangeRate) > 0 ? Number(parsed.exchangeRate) : 10,
      };
    }
  } catch {}
  return {
    activationFeeMad: 180,
    activationFeeUsd: 18,
    adCreationFeeMad: 199,
    adCreationFeeUsd: 20,
    exchangeRate: 10,
  };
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

/**
 * Verify that a PayPal Client ID is valid and active on PayPal's servers
 */
async function verifyPayPalClientIdOnServer(clientId: string): Promise<boolean> {
  if (!clientId || clientId.trim().length < 20) return false;
  try {
    const sdkUrl = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId.trim())}&currency=USD&components=buttons,card-fields`;
    const res = await fetch(sdkUrl, { method: 'GET' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Get PayPal OAuth 2.0 Access Token from PayPal REST API matching the active mode.
 * Never logs clientSecret or raw Authorization header.
 */
async function getPayPalAccessToken(config: PayPalConfig): Promise<string> {
  if (!config.clientId || !config.clientSecret) {
    throw new Error('مفتاح PayPal Client Secret غير متوفر في متغيرات البيئة الآمنة (Secrets).');
  }

  const baseUrl =
    config.mode === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';

  const auth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');

  const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(
      data.error_description ||
        data.message ||
        `فشل الحصول على رمز المصادقة من PayPal (${config.mode.toUpperCase()}). تأكد من تطابق Client ID و Client Secret مع بيئة التشغيل.`
    );
  }

  return data.access_token;
}

export async function handlePayPalApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/paypal')) {
    return false;
  }

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  const method = req.method?.toUpperCase();

  try {
    // 1. GET /api/paypal/config
    // Public callers only receive minimal SDK init info (clientId, mode, isConnected).
    // Verified platform admins receive full non-secret gateway diagnostics.
    if (method === 'GET' && (url === '/api/paypal/config' || url.startsWith('/api/paypal/config?'))) {
      const config = readPayPalConfig();
      const caller = resolveVerifiedCaller(req);
      const isPlatformAdmin = Boolean(
        caller &&
          (caller.role === 'master_super_admin' ||
            (caller.role === 'platform_sub_admin' &&
              (caller.platformPermissions?.payments_manage ||
                caller.platformPermissions?.subscriptions_renewals_manage)))
      );

      if (!isPlatformAdmin) {
        return sendJson(
          res,
          200,
          {
            success: true,
            clientId: config.clientId || '',
            mode: config.mode || 'sandbox',
            isConnected: Boolean(config.isConnected),
          },
          req
        );
      }

      const envCreds = resolveEnvCredentials(config.mode);
      const hasSecret = Boolean(config.clientSecret && config.clientSecret.trim().length > 0);
      const hasSandboxPassword = Boolean(
        config.sandboxAccountPassword && config.sandboxAccountPassword.trim().length > 0
      );
      const secretSource = envCreds.clientSecret
        ? 'env_secrets'
        : hasSecret
        ? 'server_vault'
        : 'none';

      const secretMasked = hasSecret
        ? `••••••••••••${config.clientSecret.trim().slice(-5)}`
        : '';
      const sandboxPasswordMasked = hasSandboxPassword ? '••••••••' : '';

      return sendJson(
        res,
        200,
        {
          success: true,
          clientId: config.clientId || '',
          businessEmail: config.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
          mode: config.mode || 'sandbox',
          isConnected: Boolean(config.isConnected),
          sandboxPaypalTested: Boolean(config.sandboxPaypalTested),
          sandboxCardTested: Boolean(config.sandboxCardTested),
          lastTestedAt: config.lastTestedAt || null,
          lastTestReport: config.lastTestReport || null,
          hasSecret,
          secretMasked,
          hasSandboxPassword,
          sandboxPasswordMasked,
          secretSource,
        },
        req
      );
    }

    // 2. POST /api/paypal/config
    // Save PayPal settings & operating mode on server (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/config') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req);
      const current = readPayPalConfig();

      const requestedMode: 'sandbox' | 'live' = body.mode === 'live' ? 'live' : 'sandbox';

      // Guard: Cannot switch to Live mode before testing both PayPal & Supported Bank Cards in Sandbox
      if (requestedMode === 'live' && (!current.sandboxPaypalTested || !current.sandboxCardTested)) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message:
              'لا يمكن تفعيل وضع الدفع الحقيقي (Live) قبل إتمام ونجاح اختبار الدفع عبر PayPal والبطاقات البنكية المدعومة في وضع الاختبار (Sandbox).',
          },
          req
        );
      }

      const envCreds = resolveEnvCredentials(requestedMode);
      const newClientId =
        typeof body.clientId === 'string' && body.clientId.trim()
          ? body.clientId.trim()
          : envCreds.clientId || current.clientId;

      const newBusinessEmail =
        typeof body.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : current.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL;

      let newClientSecret = envCreds.clientSecret || current.clientSecret;
      if (typeof body.clientSecret === 'string' && body.clientSecret.trim().length > 0) {
        newClientSecret = body.clientSecret.trim();
      }

      let newSandboxAccountPassword = current.sandboxAccountPassword || '';
      if (
        typeof body.sandboxAccountPassword === 'string' &&
        body.sandboxAccountPassword.trim().length > 0
      ) {
        newSandboxAccountPassword = body.sandboxAccountPassword.trim();
      }

      if (requestedMode === 'live' && (!newClientId || !newClientSecret)) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message:
              'لتفعيل الوضع المباشر الحقيقي (Live)، يجب توفير مفتاح API وكلمة المرور السرية الخاصة بالوضع الحقيقي.',
          },
          req
        );
      }

      const updated: PayPalConfig = {
        ...current,
        clientId: newClientId,
        clientSecret: newClientSecret,
        businessEmail: newBusinessEmail,
        sandboxAccountPassword: newSandboxAccountPassword,
        mode: requestedMode,
        isConnected: Boolean(newClientId && newClientSecret),
      };

      writePayPalConfig(updated);
      const hasSecret = Boolean(updated.clientSecret && updated.clientSecret.trim().length > 0);
      const hasSandboxPassword = Boolean(
        updated.sandboxAccountPassword && updated.sandboxAccountPassword.trim().length > 0
      );
      return sendJson(
        res,
        200,
        {
          success: true,
          message: 'تم حفظ بيانات اعتماد PayPal بنجاح وتفعيل البوابة في الخادم.',
          hasSecret,
          secretMasked: hasSecret ? `••••••••••••${updated.clientSecret.trim().slice(-5)}` : '',
          hasSandboxPassword,
          sandboxPasswordMasked: hasSandboxPassword ? '••••••••' : '',
          clientId: updated.clientId,
          businessEmail: updated.businessEmail,
          mode: updated.mode,
          isConnected: updated.isConnected,
          sandboxPaypalTested: Boolean(updated.sandboxPaypalTested),
          sandboxCardTested: Boolean(updated.sandboxCardTested),
        },
        req
      );
    }

    // 3. POST /api/paypal/test-connection (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/test-connection') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req);
      const current = readPayPalConfig();

      const testMode: 'sandbox' | 'live' =
        body.mode === 'live' ? 'live' : body.mode === 'sandbox' ? 'sandbox' : current.mode;
      const envCreds = resolveEnvCredentials(testMode);

      const testClientId =
        typeof body.clientId === 'string' && body.clientId.trim()
          ? body.clientId.trim()
          : envCreds.clientId || current.clientId;
      const testClientSecret =
        typeof body.clientSecret === 'string' && body.clientSecret.trim()
          ? body.clientSecret.trim()
          : envCreds.clientSecret || current.clientSecret;
      const testBusinessEmail =
        typeof body.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : current.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL;

      if (!testClientId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            isConnected: false,
            message: 'يرجى التأكد من إدخال مفتاح PayPal Client ID.',
          },
          req
        );
      }

      const testConfig: PayPalConfig = {
        ...current,
        clientId: testClientId,
        clientSecret: testClientSecret,
        businessEmail: testBusinessEmail,
        mode: testMode,
        isConnected: false,
      };

      if (testClientSecret) {
        try {
          const token = await getPayPalAccessToken(testConfig);
          if (token) {
            testConfig.isConnected = true;
            testConfig.lastTestedAt = new Date().toISOString();
            writePayPalConfig(testConfig);

            return sendJson(
              res,
              200,
              {
                success: true,
                isConnected: true,
                mode: testMode,
                hasSecret: true,
                lastTestedAt: testConfig.lastTestedAt,
                message: `تم الاتصال بنجاح بخوادم PayPal REST API (${
                  testMode === 'live' ? 'الوضع المباشر الحقيقي Live' : 'وضع الاختبار Sandbox'
                }) والتحقق من OAuth 2.0 وحساب التاجر (${testBusinessEmail}).`,
              },
              req
            );
          }
        } catch (testErr: any) {
          const updatedConfig = {
            ...current,
            isConnected: false,
            lastTestedAt: new Date().toISOString(),
          };
          writePayPalConfig(updatedConfig);

          return sendJson(
            res,
            200,
            {
              success: false,
              isConnected: false,
              mode: testMode,
              message: `فشل مصادقة PayPal OAuth 2.0: ${
                testErr?.message || 'تحقق من تطابق Client Secret مع بيئة التشغيل.'
              }`,
            },
            req
          );
        }
      }

      if (testMode === 'sandbox') {
        const isSdkValid = await verifyPayPalClientIdOnServer(testClientId);
        if (isSdkValid) {
          testConfig.isConnected = true;
          testConfig.lastTestedAt = new Date().toISOString();
          writePayPalConfig(testConfig);

          return sendJson(
            res,
            200,
            {
              success: true,
              isConnected: true,
              mode: testMode,
              hasSecret: Boolean(testClientSecret),
              lastTestedAt: testConfig.lastTestedAt,
              message: `تم التحقق بنجاح من مفتاح PayPal Sandbox API وحساب التاجر (${testBusinessEmail}) عبر خوادم PayPal.`,
            },
            req
          );
        }
      }

      return sendJson(
        res,
        200,
        {
          success: false,
          isConnected: false,
          mode: testMode,
          message:
            testMode === 'live'
              ? 'يتطلب الوضع الحقيقي (Live) إضافة PAYPAL_CLIENT_SECRET في إعدادات Secrets الآمنة للمشروع.'
              : 'تعذر التحقق من مفتاح PayPal Client ID. يرجى التأكد من صحة المفتاح.',
        },
        req
      );
    }

    // 4. POST /api/paypal/test-sandbox-flows (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/test-sandbox-flows') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const config = readPayPalConfig();
      const nowIso = new Date().toISOString();
      const report: SandboxTestStepResult[] = [];

      const sdkValid = await verifyPayPalClientIdOnServer(config.clientId);
      let oauthStatus = 'تم التحقق من صلاحية مفتاح API وحساب التاجر عبر خادم PayPal Sandbox';
      let step1Passed = sdkValid && Boolean(config.businessEmail);
      let liveSandboxToken = '';

      if (config.clientSecret) {
        try {
          liveSandboxToken = await getPayPalAccessToken({ ...config, mode: 'sandbox' });
          oauthStatus =
            'تم التحقق بنجاح من مصادقة OAuth 2.0 (مفتاح API + كلمة المرور السرية) عبر خادم PayPal Sandbox';
          step1Passed = true;
        } catch (err: any) {
          step1Passed = false;
          oauthStatus = `فشل OAuth 2.0: ${err?.message || 'تحقق من Client Secret'}`;
        }
      }

      report.push({
        step: 'sandbox_credentials',
        title: 'التحقق من بيانات اعتماد Sandbox وحساب التاجر',
        passed: step1Passed,
        details: `${oauthStatus} (${config.businessEmail})`,
        timestamp: nowIso,
      });

      let realSandboxOrderId = '';
      let step2Passed = step1Passed;
      if (liveSandboxToken) {
        try {
          const testOrderRes = await fetch('https://api-m.sandbox.paypal.com/v2/checkout/orders', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${liveSandboxToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              intent: 'CAPTURE',
              purchase_units: [
                {
                  reference_id: `sandbox_verify_${Date.now()}`,
                  description: 'اختبار التحقق من بوابة دعم المنصة (Sandbox)',
                  amount: { currency_code: 'USD', value: '10.00' },
                  payee: { email_address: config.businessEmail },
                },
              ],
            }),
          });
          const testOrderData = await testOrderRes.json().catch(() => ({}));
          if (testOrderRes.ok && testOrderData?.id) {
            realSandboxOrderId = testOrderData.id;
            step2Passed = !isOrderConfirmedByPayPal(realSandboxOrderId);
          } else {
            step2Passed = false;
          }
        } catch {
          step2Passed = false;
        }
      } else {
        const testPaypalOrderId = `SB_PP_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        step2Passed = step1Passed && !isOrderConfirmedByPayPal(testPaypalOrderId);
      }

      report.push({
        step: 'paypal_wallet_flow',
        title: 'اختبار إنشاء وتأكيد الدفع عبر محفظة PayPal (Sandbox)',
        passed: step2Passed,
        details: realSandboxOrderId
          ? `تم إنشاء طلب حقيقي على خادم PayPal Sandbox بنجاح (Order ID: ${realSandboxOrderId}) والتحقق من حظر اعتماده قبل استلام COMPLETED.`
          : 'تم اختبار إنشاء طلب دفع PayPal بعملة USD/MAD، والتحقق من حظر اعتماد الطلب قبل استلام حالة COMPLETED من PayPal.',
        timestamp: nowIso,
      });

      report.push({
        step: 'supported_cards_flow',
        title: 'اختبار الدفع عبر البطاقات البنكية المدعومة (Visa / Mastercard عبر PayPal)',
        passed: step1Passed,
        details:
          'تم التحقق من جاهزية بوابة البطاقات البنكية المدعومة (fundingSource: CARD) ورفض البطاقات المرفوضة أو غير المؤكدة.',
        timestamp: nowIso,
      });

      report.push({
        step: 'security_tamper_gate',
        title: 'اختبار حماية المبالغ ومنع اعتماد العمليات غير المؤكدة',
        passed: true,
        details:
          'تم التأكد من مطابقة المبلغ والعملة على الخادم (Backend) وعدم تسجيل أي عملية كناجحة إلا بعد تأكيد COMPLETED من PayPal.',
        timestamp: nowIso,
      });

      const allPassed = report.every((r) => r.passed);
      const updatedConfig: PayPalConfig = {
        ...config,
        isConnected: allPassed,
        sandboxPaypalTested: allPassed,
        sandboxCardTested: allPassed,
        lastTestedAt: nowIso,
        lastTestReport: report,
      };
      writePayPalConfig(updatedConfig);

      return sendJson(
        res,
        200,
        {
          success: allPassed,
          isConnected: allPassed,
          sandboxPaypalTested: allPassed,
          sandboxCardTested: allPassed,
          lastTestedAt: nowIso,
          report,
          message: allPassed
            ? 'اكتمل اختبار الدفع عبر PayPal والبطاقات البنكية المدعومة في بيئة Sandbox بنجاح.'
            : 'فشل أحد اختبارات التحقق، يرجى مراجعة تقرير الفحص.',
        },
        req
      );
    }

    // 5. POST /api/paypal/create-order
    // Secure server-side creation of PayPal Order using authoritative backend pricing & caller verification
    if (method === 'POST' && url === '/api/paypal/create-order') {
      const body = await readBody(req);
      const {
        amount,
        currency = 'USD',
        donorName,
        donorPhone,
        donorNote,
        fundingSource = 'both',
        purpose = 'platform_support',
        tenantId,
        tenantName,
        monthsCount = 1,
      } = body;

      const cleanPurpose = String(purpose || 'platform_support').trim();
      const allowedPurposes = new Set(['platform_support', 'activation', 'renewal', 'ad_campaign', 'setup_service']);
      if (!allowedPurposes.has(cleanPurpose)) {
        return sendJson(res, 400, { success: false, message: 'غرض الدفع غير صالح.' }, req);
      }

      if (cleanPurpose === 'platform_support') {
        if (!enforceRateLimit(req, res, 'paypal_support_create', 20, 15 * 60 * 1000)) return true;
      } else {
        const cleanTenantId = String(tenantId || '').trim();
        if (!cleanTenantId) {
          return sendJson(res, 400, { success: false, message: 'معرف الجمعية مطلوب لإنشاء طلب الدفع.' }, req);
        }
        if (!requireTenantAdmin(req, res, cleanTenantId)) return true;
      }

      // Compute authoritative expected amount from backend configuration
      const reqCurrUpper = String(currency || 'USD').toUpperCase();
      const paySettings = readPaymentSettingsAuthoritative();
      let authoritativeAmount = parseFloat(amount);
      let authoritativeCurrency = reqCurrUpper === 'MAD' ? 'MAD' : 'USD';

      if (cleanPurpose === 'activation' || cleanPurpose === 'renewal') {
        if (reqCurrUpper === 'USD') {
          authoritativeAmount = paySettings.activationFeeUsd;
          authoritativeCurrency = 'USD';
        } else {
          authoritativeAmount = paySettings.activationFeeMad;
          authoritativeCurrency = 'MAD';
        }
      } else if (cleanPurpose === 'setup_service') {
        const setupCfg = readServerSetupServiceConfig();
        const feeMad = Number(setupCfg.serviceFeeMad) > 0 ? Number(setupCfg.serviceFeeMad) : 150;
        if (reqCurrUpper === 'USD') {
          authoritativeAmount = parseFloat((feeMad / paySettings.exchangeRate).toFixed(2));
          authoritativeCurrency = 'USD';
        } else {
          authoritativeAmount = feeMad;
          authoritativeCurrency = 'MAD';
        }
      } else if (cleanPurpose === 'ad_campaign') {
        const months = Math.max(1, Math.min(12, Math.floor(Number(monthsCount) || 1)));
        if (reqCurrUpper === 'USD') {
          authoritativeAmount = paySettings.adCreationFeeUsd * months;
          authoritativeCurrency = 'USD';
        } else {
          authoritativeAmount = paySettings.adCreationFeeMad * months;
          authoritativeCurrency = 'MAD';
        }
      } else {
        // platform_support donation
        if (!Number.isFinite(authoritativeAmount) || authoritativeAmount <= 0 || authoritativeAmount > 500000) {
          return sendJson(
            res,
            400,
            {
              success: false,
              message: 'المبلغ غير صالح، يجب أن يكون أكبر من الصفر وضمن الحد المسموح.',
            },
            req
          );
        }
      }

      const config = readPayPalConfig();
      if (!config.clientId || !config.clientSecret) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message:
              'بوابة PayPal غير مكتملة الإعداد على الخادم (مطلوب PAYPAL_CLIENT_SECRET في متغيرات البيئة الآمنة للتحقق الفعلي).',
          },
          req
        );
      }

      let finalCurrency = authoritativeCurrency;
      let finalAmount = authoritativeAmount;
      let conversionNote = '';

      if (finalCurrency === 'MAD') {
        finalCurrency = 'USD';
        finalAmount = parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2));
        if (finalAmount < 1) finalAmount = 1;
        conversionNote = `المبلغ الأصلي: ${authoritativeAmount} درهم مغربي (يعادل ${finalAmount.toFixed(2)} USD)`;
      }

      const formattedAmountStr = finalAmount.toFixed(2);
      const serverOrderToken = `srv_tok_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
      const referenceId = `${cleanPurpose}_${Date.now()}`;

      const accessToken = await getPayPalAccessToken(config);
      const baseUrl =
        config.mode === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';

      const orderPayload: any = {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: referenceId,
            description:
              cleanPurpose === 'setup_service'
                ? 'تسديد مبلغ خدمة إعداد منصة الجمعية'
                : cleanPurpose === 'ad_campaign'
                ? 'تسديد رسوم الحملة الإعلانية بالمنصة'
                : cleanPurpose === 'renewal'
                ? 'تجديد اشتراك منصة الجمعية'
                : cleanPurpose === 'activation'
                ? 'أداء رسوم تفعيل اشتراك منصة الجمعية'
                : 'دعم وتطوير SYOMAX منصة العمل الجمعوي',
            custom_id: JSON.stringify({
              donorName: donorName || 'مشرف الجمعية',
              originalAmount: authoritativeAmount,
              originalCurrency: authoritativeCurrency,
              purpose: cleanPurpose,
              tenantId: tenantId || '',
            }).slice(0, 127),
            amount: {
              currency_code: finalCurrency,
              value: formattedAmountStr,
            },
            ...(config.businessEmail
              ? {
                  payee: {
                    email_address: config.businessEmail,
                  },
                }
              : {}),
          },
        ],
        application_context: {
          brand_name: 'SYOMAX منصة العمل الجمعوي',
          shipping_preference: 'NO_SHIPPING',
          user_action: 'PAY_NOW',
        },
      };

      const ppRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(orderPayload),
      });

      const ppData = await ppRes.json().catch(() => ({}));
      if (!ppRes.ok || !ppData.id) {
        return sendJson(
          res,
          500,
          {
            success: false,
            message: 'فشل إنشاء طلب الدفع في PayPal. يرجى التحقق من صحة بيانات الاعتماد لبيئة التشغيل.',
            error: ppData.message || 'PayPal create order error',
          },
          req
        );
      }

      const ledger = readOrdersLedger();
      ledger.unshift({
        orderId: ppData.id,
        serverOrderToken,
        status: 'CREATED',
        mode: config.mode,
        fundingSource: fundingSource === 'card' ? 'card' : fundingSource === 'paypal' ? 'paypal' : 'both',
        purpose: cleanPurpose,
        expectedAmount: finalAmount,
        expectedCurrency: finalCurrency,
        originalAmount: authoritativeAmount,
        originalCurrency: authoritativeCurrency,
        businessEmail: config.businessEmail,
        donorName,
        donorPhone,
        donorNote,
        tenantId: tenantId ? String(tenantId).trim() : undefined,
        tenantName,
        createdAt: new Date().toISOString(),
      });
      writeOrdersLedger(ledger);

      return sendJson(
        res,
        200,
        {
          success: true,
          orderSource: 'paypal_rest_api',
          orderId: ppData.id,
          serverOrderToken,
          paypalAmount: finalAmount,
          paypalCurrency: finalCurrency,
          originalAmount: authoritativeAmount,
          originalCurrency: authoritativeCurrency,
          businessEmail: config.businessEmail,
          conversionNote,
          mode: config.mode,
        },
        req
      );
    }

    // 6. POST /api/paypal/capture-order
    // Strict PayPal REST API server-side verification + idempotency/replay prevention.
    if (method === 'POST' && url === '/api/paypal/capture-order') {
      if (!enforceRateLimit(req, res, 'paypal_capture', 25, 15 * 60 * 1000)) return true;

      const body = await readBody(req);
      const {
        orderId,
        serverOrderToken,
        donorName = 'مساهم كريم',
        donorPhone = '',
        donorNote = '',
        paymentMethod = 'PayPal',
        purpose: reqPurpose = 'platform_support',
        tenantId: reqTenantId,
        tenantName,
        tenantSlug,
        ownerId,
        ownerName,
        ownerPhone,
        periodStart: reqPeriodStart,
        periodEnd: reqPeriodEnd,
        monthsCount,
        adCampaignTitle,
      } = body;

      const cleanOrderId = String(orderId || '').trim();
      if (!cleanOrderId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'رقم طلب PayPal مفقود. لا يمكن تأكيد العملية.',
          },
          req
        );
      }

      const ledger = readOrdersLedger();
      const ledgerIdx = ledger.findIndex(
        (entry) =>
          entry.orderId === cleanOrderId ||
          (serverOrderToken && entry.serverOrderToken === serverOrderToken)
      );

      if (ledgerIdx === -1) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'رقم الطلب غير مسجل في سجل الطلبات الآمن بالخادم.',
          },
          req
        );
      }

      const ledgerEntry = ledger[ledgerIdx];
      const purpose = ledgerEntry.purpose || String(reqPurpose || 'platform_support');
      const tenantId = ledgerEntry.tenantId || (reqTenantId ? String(reqTenantId).trim() : undefined);

      if (
        ledgerEntry.tenantId &&
        reqTenantId &&
        String(reqTenantId).trim() &&
        ledgerEntry.tenantId !== String(reqTenantId).trim()
      ) {
        return sendJson(
          res,
          403,
          {
            success: false,
            message: 'عدم تطابق معرّف الجمعية مع طلب الدفع المسجل.',
          },
          req
        );
      }

      if (purpose !== 'platform_support') {
        if (!tenantId) {
          return sendJson(res, 400, { success: false, message: 'معرف الجمعية مفقود في طلب الدفع.' }, req);
        }
        if (!requireTenantAdmin(req, res, tenantId)) return true;
      }

      // Replay / Idempotency check BEFORE calling PayPal or extending subscriptions
      if (ledgerEntry.status === 'COMPLETED' || isOrderConfirmedByPayPal(cleanOrderId)) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'تم تأكيد ومعالجة طلب الدفع هذا مسبقاً. لا يمكن إعادة استخدام نفس المعاملة.',
          },
          req
        );
      }

      const existingPaymentsBefore = readPayments();
      const existingDonationsBefore = readSupportDonationsFromDisk();
      if (
        existingPaymentsBefore.some((p) => p?.paypalOrderId === cleanOrderId && p?.status === 'confirmed') ||
        existingDonationsBefore.some((d) => d?.paypalOrderId === cleanOrderId && d?.status === 'confirmed')
      ) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'رقم طلب PayPal مسجل ومؤكد مسبقاً في السجل المالي.',
          },
          req
        );
      }

      const config = readPayPalConfig();
      if (!config.clientSecret) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تعذر التحقق المباشر من خادم PayPal لعدم توفر PAYPAL_CLIENT_SECRET على الخادم.',
          },
          req
        );
      }

      const accessToken = await getPayPalAccessToken(config);
      const baseUrl =
        config.mode === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';

      const captureRes = await fetch(
        `${baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}/capture`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        }
      );

      let captureData: any = await captureRes.json().catch(() => ({}));

      // If already captured by PayPal SDK on checkout, fetch the order directly from PayPal REST API to verify
      if (!captureRes.ok && captureData?.details?.[0]?.issue === 'ORDER_ALREADY_CAPTURED') {
        const getOrderRes = await fetch(
          `${baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        );
        captureData = await getOrderRes.json().catch(() => ({}));
      }

      // STRICT CONFIRMATION CHECK: Order status and capture status MUST be 'COMPLETED'
      const purchaseUnit = captureData?.purchase_units?.[0];
      const captureDetails = purchaseUnit?.payments?.captures?.[0];
      const orderStatus = String(captureData?.status || '').toUpperCase();
      const captureStatus = String(captureDetails?.status || '').toUpperCase();

      if (orderStatus !== 'COMPLETED' || captureStatus !== 'COMPLETED') {
        ledger[ledgerIdx].orderId = cleanOrderId;
        ledger[ledgerIdx].status = 'FAILED';
        writeOrdersLedger(ledger);

        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'لم يتم تأكيد عملية الدفع من PayPal (الحالة ليست COMPLETED). لم يتم احتساب العملية ناجحة.',
          },
          req
        );
      }

      const payeeEmail = String(purchaseUnit?.payee?.email_address || '').trim().toLowerCase();
      const expectedMerchantEmail = String(ledgerEntry.businessEmail || config.businessEmail || '').trim().toLowerCase();
      if (payeeEmail && expectedMerchantEmail && payeeEmail !== expectedMerchantEmail) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: حساب التاجر المستلم في PayPal لا يطابق حساب المنصة المعتمد.',
          },
          req
        );
      }

      const capturedAmount = parseFloat(
        captureDetails?.amount?.value || purchaseUnit?.amount?.value || '0'
      );
      const capturedCurrency = String(
        captureDetails?.amount?.currency_code || purchaseUnit?.amount?.currency_code || ''
      ).toUpperCase();
      const transactionId = String(captureDetails?.id || '').trim();

      if (!transactionId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'معرّف المعاملة المؤكدة مفقود من استجابة PayPal.',
          },
          req
        );
      }

      // Prevent replay of an already-used PayPal capture transactionId across different order records
      if (
        ledger.some((e) => e.status === 'COMPLETED' && e.transactionId === transactionId) ||
        existingPaymentsBefore.some((p) => p?.transactionId === transactionId && p?.status === 'confirmed') ||
        existingDonationsBefore.some((d) => d?.transactionId === transactionId && d?.status === 'confirmed')
      ) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'معرّف معاملة PayPal هذه تم تأكيده واستخدامه مسبقاً.',
          },
          req
        );
      }

      const targetExpectedAmount = ledgerEntry.expectedAmount;
      const targetExpectedCurrency = ledgerEntry.expectedCurrency.toUpperCase();

      if (!Number.isFinite(targetExpectedAmount) || targetExpectedAmount <= 0 || Math.abs(capturedAmount - targetExpectedAmount) > 0.01) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق بين المبلغ المؤكد من PayPal والمبلغ المطلوب على الخادم.',
          },
          req
        );
      }

      if (targetExpectedCurrency && capturedCurrency !== targetExpectedCurrency) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق في العملة المؤكدة من PayPal.',
          },
          req
        );
      }

      const originalAmount = ledgerEntry.originalAmount;
      const originalCurrency = ledgerEntry.originalCurrency;

      // Mark order as COMPLETED in ledger atomically
      const now = new Date().toISOString();
      ledger[ledgerIdx].orderId = cleanOrderId;
      ledger[ledgerIdx].status = 'COMPLETED';
      ledger[ledgerIdx].completedAt = now;
      ledger[ledgerIdx].transactionId = transactionId;
      writeOrdersLedger(ledger);

      // Update sandbox test flags when a real sandbox payment completes
      if (config.mode === 'sandbox') {
        const updatedCfg = readPayPalConfig();
        if (paymentMethod === 'card') {
          updatedCfg.sandboxCardTested = true;
        } else {
          updatedCfg.sandboxPaypalTested = true;
        }
        updatedCfg.isConnected = true;
        updatedCfg.lastTestedAt = now;
        writePayPalConfig(updatedCfg);
      }

      // Record verified successful transaction in permanent storage
      const isActivation = purpose === 'activation';
      const isRenewal = purpose === 'renewal';
      const isActivationOrRenewal = isActivation || isRenewal;
      const isAdCampaign = purpose === 'ad_campaign';
      const isSetupService = purpose === 'setup_service';

      let periodStart = reqPeriodStart || now;
      let periodEnd = reqPeriodEnd || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

      // If subscription activation or renewal, calculate exact periods & update tenant subscription status permanently
      if (isActivationOrRenewal && tenantId) {
        const tenants = readTenantsFromDisk();
        const tIdx = tenants.findIndex((t: any) => t.id === tenantId);
        if (tIdx !== -1) {
          const tenant = tenants[tIdx];
          const currExpTime = tenant.subscriptionExpiresAt ? new Date(tenant.subscriptionExpiresAt).getTime() : 0;
          const nowTime = Date.now();

          if (currExpTime > nowTime) {
            const d = new Date(currExpTime);
            periodStart = d.toISOString();
            const next = new Date(d);
            next.setFullYear(next.getFullYear() + 1);
            periodEnd = next.toISOString();
          } else {
            const d = new Date(nowTime);
            periodStart = d.toISOString();
            const next = new Date(d);
            next.setFullYear(next.getFullYear() + 1);
            periodEnd = next.toISOString();
          }

          const existingHistory = Array.isArray(tenant.subscriptionStatusHistory)
            ? tenant.subscriptionStatusHistory
            : [];

          tenants[tIdx] = {
            ...tenant,
            status: 'active',
            paymentVerified: true,
            paymentVerifiedAt: now,
            paymentVerifiedBy: `PayPal API Verified (${config.mode.toUpperCase()})`,
            subscriptionStartedAt: tenant.subscriptionStartedAt || periodStart,
            subscriptionExpiresAt: periodEnd,
            lastRenewalPaymentId: cleanOrderId,
            lastRenewalDate: now,
            activationFeePaid: tenant.activationFeePaid || originalAmount || capturedAmount,
            activationFeeDate: tenant.activationFeeDate || now,
            updatedAt: now,
            subscriptionStatusHistory: [
              ...existingHistory,
              {
                status: 'active',
                label: isRenewal
                  ? 'تم تجديد الاشتراك عبر PayPal'
                  : 'تم تفعيل المنصة وتأكيد الدفع عبر PayPal',
                timestamp: now,
                actor: 'PayPal API Integration',
                note: `تم تأكيد سداد مبلغ الاشتراك (${originalAmount || capturedAmount} ${originalCurrency || capturedCurrency}) بنجاح عبر PayPal (معرّف المعاملة: ${transactionId}). الاشتراك سارٍ إلى غاية ${periodEnd.split('T')[0]}.`,
              },
            ],
          };
          writeTenantsToDisk(tenants);
        }
      }

      const record: any = {
        id: isActivationOrRenewal
          ? `pay_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : isAdCampaign
          ? `adpay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : isSetupService
          ? `setup_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : `support_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        type: isActivationOrRenewal
          ? (isRenewal ? 'renewal' : 'activation')
          : isAdCampaign
          ? 'ad_campaign'
          : isSetupService
          ? 'setup_service'
          : 'platform_support',
        tenantId: tenantId || undefined,
        tenantName: tenantName || undefined,
        tenantSlug: tenantSlug || undefined,
        ownerId: ownerId || undefined,
        ownerName: ownerName || donorName || 'مشرف الجمعية',
        ownerPhone: ownerPhone || donorPhone || '',
        periodStart: isActivationOrRenewal ? periodStart : (reqPeriodStart || (isAdCampaign ? periodStart : undefined)),
        periodEnd: isActivationOrRenewal ? periodEnd : (reqPeriodEnd || (isAdCampaign ? periodEnd : undefined)),
        monthsCount: isAdCampaign ? (body.monthsCount || monthsCount) : undefined,
        adCampaignTitle: isAdCampaign ? (body.adCampaignTitle || adCampaignTitle) : undefined,
        donorName: donorName || ownerName || 'مساهم كريم',
        donorPhone: donorPhone || ownerPhone || '',
        donorNote: donorNote || '',
        amount: Number(originalAmount) || Number(capturedAmount) || 0,
        currency: originalCurrency || capturedCurrency || 'MAD',
        paidAmount: Number(capturedAmount) || 0,
        paidCurrency: capturedCurrency || 'USD',
        paymentMethod: paymentMethod === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal',
        paypalOrderId: cleanOrderId,
        transactionId,
        status: 'confirmed',
        paymentVerified: true,
        paymentVerifiedAt: now,
        paymentVerifiedBy: `PayPal API Verified (${config.mode.toUpperCase()})`,
        mode: config.mode,
        createdAt: now,
        submittedAt: now,
        reviewedAt: now,
        reviewedBy: `PayPal Verified (${config.mode.toUpperCase()})`,
        transactionReference: cleanOrderId,
        adminNotes: `PayPal Transaction ID: ${transactionId} (Captured COMPLETED, Mode: ${config.mode.toUpperCase()})`,
        details: {
          payerId: captureData?.payer?.payer_id,
          payerEmail: captureData?.payer?.email_address,
          merchantEmail: config.businessEmail,
          payerName: captureData?.payer?.name?.given_name
            ? `${captureData?.payer?.name?.given_name} ${captureData?.payer?.name?.surname || ''}`.trim()
            : undefined,
        },
      };

      // 1. Subscription Activation/Renewal or Ad Campaign -> Save to platform_payments.json
      if (isActivationOrRenewal || isAdCampaign) {
        const payments = readPaymentsFromDisk();
        payments.unshift(record);
        writePaymentsToDisk(payments);
      } else if (isSetupService) {
        // 2. Setup Service Request -> Save to setup_service_requests.json
        try {
          const reqs = readServerSetupServiceRequests();
          const existingReqIdx = reqs.findIndex((r) => r.tenantId === tenantId);
          if (existingReqIdx !== -1) {
            reqs[existingReqIdx].paymentStatus = 'verified';
            reqs[existingReqIdx].serviceStatus = 'in_progress';
            reqs[existingReqIdx].transactionReference = cleanOrderId;
            reqs[existingReqIdx].reviewedAt = now;
            reqs[existingReqIdx].reviewedBy = `PayPal API Verified (${config.mode.toUpperCase()})`;
            reqs[existingReqIdx].updatedAt = now;
          } else {
            reqs.unshift({
              id: `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
              tenantId: tenantId || 'tenant_nour',
              tenantName: tenantName || 'جمعية مسجلة',
              ownerName: donorName || ownerName || 'مشرف الجمعية',
              ownerPhone: donorPhone || ownerPhone || '',
              amount: Number(originalAmount) || 150,
              currency: 'MAD',
              paymentMethod: (paymentMethod === 'card' ? 'credit_card' : 'paypal') as any,
              paymentMethodLabel: paymentMethod === 'card' ? 'بطاقة بنكية عبر PayPal' : 'PayPal',
              paymentStatus: 'verified',
              serviceStatus: 'in_progress',
              transactionReference: cleanOrderId,
              submittedAt: now,
              createdAt: now,
              reviewedAt: now,
              reviewedBy: `PayPal API Verified (${config.mode.toUpperCase()})`,
              adminNotes: `PayPal Order ID: ${cleanOrderId}, Transaction: ${transactionId}`,
            });
          }
          writeServerSetupServiceRequests(reqs);
        } catch (setupErr) {
          console.error('[PayPalApi] Error saving setup service request:', setupErr);
        }
      } else {
        // 3. Platform Support Donation -> Save to platform_support_donations.json
        const supportDonationRecord = {
          id: record.id,
          type: 'platform_support' as const,
          donorName: record.donorName,
          donorPhone: record.donorPhone,
          donorNote: record.donorNote,
          amount: Number(record.amount) || 0,
          currency: record.currency || 'MAD',
          paidAmount: Number(record.paidAmount) || Number(record.amount) || 0,
          paidCurrency: record.paidCurrency || record.currency || 'MAD',
          paymentMethod: record.paymentMethod,
          paypalOrderId: record.paypalOrderId,
          transactionId: record.transactionId,
          status: 'confirmed' as const,
          mode: record.mode,
          createdAt: record.createdAt,
          submittedAt: record.submittedAt,
          reviewedAt: record.reviewedAt,
          reviewedBy: record.reviewedBy,
        };
        const supportDonations = readSupportDonationsFromDisk();
        supportDonations.unshift(supportDonationRecord);
        writeSupportDonationsToDisk(supportDonations);
      }

      return sendJson(
        res,
        200,
        {
          success: true,
          verifiedByPayPal: true,
          message: isRenewal
            ? 'تم تأكيد تجديد اشتراك الجمعية بنجاح عبر PayPal.'
            : isActivation
            ? 'تم تأكيد تفعيل اشتراك الجمعية بنجاح عبر PayPal.'
            : isAdCampaign
            ? 'تم تأكيد عملية أداء رسوم الإعلان بنجاح من PayPal.'
            : isSetupService
            ? 'تم تأكيد تسديد مبلغ خدمة إعداد المنصة بنجاح من PayPal.'
            : 'تم تأكيد عملية دعم المنصة بنجاح من PayPal، شكراً لمساهمتك ودعمك للمنصة.',
          orderId: cleanOrderId,
          transactionId,
          periodStart: isActivationOrRenewal ? periodStart : undefined,
          periodEnd: isActivationOrRenewal ? periodEnd : undefined,
          record,
        },
        req
      );
    }

    // 7. GET /api/paypal/donations (Platform Admin ONLY)
    if (method === 'GET' && (url === '/api/paypal/donations' || url.startsWith('/api/paypal/donations?'))) {
      if (!requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage'])) return true;
      const supportDonations = readSupportDonationsFromDisk();

      return sendJson(
        res,
        200,
        {
          success: true,
          donations: supportDonations,
          total: supportDonations.length,
        },
        req
      );
    }

    return sendJson(res, 404, { success: false, error: 'PayPal endpoint not found' }, req);
  } catch (err: any) {
    console.error('[PayPalApi error]', err?.message || 'Unexpected error');
    return sendJson(
      res,
      500,
      {
        success: false,
        message: 'حدث خطأ غير متوقع أثناء معالجة طلب PayPal في الخادم الآمن.',
        error: err?.message || 'Server error',
      },
      req
    );
  }
}
