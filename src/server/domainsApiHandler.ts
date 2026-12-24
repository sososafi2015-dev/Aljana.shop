import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import dns from 'dns';
import net from 'net';
import tls from 'tls';
import http from 'http';
import https from 'https';
import crypto from 'crypto';
import type {
  DnsRecordItem,
  DnsRecordType,
  DomainAuditLogEntry,
  DomainConnectionStatus,
  DomainVerificationResult,
  PlatformDomainConfig,
} from '../types';
import { readLargeJsonBody, sendNoCacheJson, writeJsonFileAtomicSync } from './storageEngine';
import {
  deleteDocFromFirebaseServer,
  listCollectionFromFirebaseServer,
  saveDocToFirebaseServer,
} from './firebaseServerStorage';

import {
  sendSecureJson,
  requireMasterSuperAdmin,
  assertSafeExternalDomainOrUrl,
  isPrivateOrReservedIp,
} from './securityMiddleware';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'platform_domains_database.json');
const FIRESTORE_DOMAINS_COLLECTION = 'platform_domains';
const FIRESTORE_AUDIT_COLLECTION = 'domain_audit_logs';

export const GOOGLE_CLOUD_DNS_DEFAULT_NAMESERVERS = [
  'ns-cloud-d1.googledomains.com',
  'ns-cloud-d2.googledomains.com',
  'ns-cloud-d3.googledomains.com',
  'ns-cloud-d4.googledomains.com',
];

// Legacy fallback constant retained for backward compatibility only (Hostinger is hosting-only)
export const HOSTINGER_DEFAULT_NAMESERVERS = [
  'ns1.dns-parking.com',
  'ns2.dns-parking.com',
];

interface DomainsDatabaseFile {
  domains: PlatformDomainConfig[];
  auditLogs: DomainAuditLogEntry[];
  updatedAt: string;
}

const VALID_RECORD_TYPES: DnsRecordType[] = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

export const OFFICIAL_PLATFORM_DOMAIN = 'syomax.com';
export const OFFICIAL_PLATFORM_URL = 'https://syomax.com';

export function normalizeDomainName(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let clean = raw.trim().toLowerCase();
  clean = clean.replace(/^https?:\/\//, '');
  clean = clean.split('/')[0].split('?')[0].split('#')[0];
  clean = clean.split(':')[0];
  clean = clean.replace(/\.+$/, '');
  if (clean.endsWith('.ai.studio') || clean === 'www.syomax.com') {
    return OFFICIAL_PLATFORM_DOMAIN;
  }
  return clean;
}

export function isValidDomainName(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  return /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(domain);
}

export function normalizeTargetUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.ai.studio') || host === 'www.syomax.com') {
      const pathAndQuery = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`;
      return `${OFFICIAL_PLATFORM_URL}${pathAndQuery}`.replace(/\/+$/, '');
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function sanitizeDnsRecords(records: any[]): DnsRecordItem[] {
  if (!Array.isArray(records)) return [];
  const now = new Date().toISOString();
  const result: DnsRecordItem[] = [];
  for (const item of records.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').toUpperCase() as DnsRecordType;
    if (!VALID_RECORD_TYPES.includes(type)) continue;
    const host = String(item.host || '@').trim().slice(0, 253) || '@';
    const value = String(item.value || '').trim().slice(0, 1000);
    if (!value) continue;
    const rawTtl = Number(item.ttl);
    const ttl = Number.isFinite(rawTtl) && rawTtl >= 60 && rawTtl <= 604800 ? Math.round(rawTtl) : 3600;
    const rawPriority = item.priority !== undefined && item.priority !== '' && item.priority !== null
      ? Number(item.priority)
      : undefined;
    const priority =
      rawPriority !== undefined && Number.isFinite(rawPriority) && rawPriority >= 0 && rawPriority <= 65535
        ? Math.round(rawPriority)
        : type === 'MX'
        ? 10
        : undefined;

    result.push({
      id: String(item.id || `dns_${crypto.randomBytes(4).toString('hex')}`),
      type,
      host,
      value,
      ttl,
      ...(priority !== undefined ? { priority } : {}),
      createdAt: String(item.createdAt || now),
      updatedAt: String(item.updatedAt || now),
    });
  }
  return result;
}

function sanitizeNameservers(nameservers: any[]): string[] {
  if (!Array.isArray(nameservers)) return [...GOOGLE_CLOUD_DNS_DEFAULT_NAMESERVERS];
  const cleaned = nameservers
    .map((ns) => normalizeDomainName(String(ns || '')))
    .filter((ns) => ns.length > 0 && ns.length <= 253)
    .slice(0, 10);
  return cleaned;
}

function readLocalDomainsDb(): DomainsDatabaseFile {
  ensureDataDir();
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          domains: Array.isArray(parsed.domains) ? parsed.domains : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        };
      }
    }
  } catch (err) {
    console.warn('[DomainsDB] Read disk notice:', err);
  }
  return {
    domains: [],
    auditLogs: [],
    updatedAt: new Date().toISOString(),
  };
}

function writeLocalDomainsDb(db: DomainsDatabaseFile): void {
  ensureDataDir();
  writeJsonFileAtomicSync(DB_FILE, db, 'platform_domains');
}

async function syncDomainsFromFirestoreAndDisk(): Promise<DomainsDatabaseFile> {
  const local = readLocalDomainsDb();
  try {
    const [remoteDomains, remoteLogs] = await Promise.all([
      listCollectionFromFirebaseServer<PlatformDomainConfig>(FIRESTORE_DOMAINS_COLLECTION),
      listCollectionFromFirebaseServer<DomainAuditLogEntry>(FIRESTORE_AUDIT_COLLECTION),
    ]);

    const domainMap = new Map<string, PlatformDomainConfig>();
    for (const d of local.domains) {
      if (d && d.id) domainMap.set(d.id, d);
    }
    for (const d of remoteDomains) {
      if (!d || !d.id || !d.domainName) continue;
      const existing = domainMap.get(d.id);
      if (!existing || new Date(d.updatedAt || 0).getTime() >= new Date(existing.updatedAt || 0).getTime()) {
        domainMap.set(d.id, d);
      }
    }

    const logMap = new Map<string, DomainAuditLogEntry>();
    for (const l of local.auditLogs) {
      if (l && l.id) logMap.set(l.id, l);
    }
    for (const l of remoteLogs) {
      if (l && l.id) logMap.set(l.id, l);
    }

    const mergedDomains = Array.from(domainMap.values()).sort(
      (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
    );
    const mergedLogs = Array.from(logMap.values())
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 300);

    const merged: DomainsDatabaseFile = {
      domains: mergedDomains,
      auditLogs: mergedLogs,
      updatedAt: new Date().toISOString(),
    };
    writeLocalDomainsDb(merged);
    return merged;
  } catch (err) {
    console.warn('[DomainsDB] Firestore sync fallback to disk:', err);
    return local;
  }
}

async function persistDomainToFirestoreAndDisk(
  domain: PlatformDomainConfig,
  auditEntry?: DomainAuditLogEntry
): Promise<DomainsDatabaseFile> {
  const db = readLocalDomainsDb();
  const idx = db.domains.findIndex((d) => d.id === domain.id);
  const existingAudit = idx >= 0 && Array.isArray(db.domains[idx].auditLogs) ? db.domains[idx].auditLogs! : [];
  const nextDomainAudit = auditEntry
    ? [auditEntry, ...existingAudit].slice(0, 100)
    : Array.isArray(domain.auditLogs)
    ? domain.auditLogs.slice(0, 100)
    : existingAudit;

  const fullDomain: PlatformDomainConfig = {
    ...domain,
    auditLogs: nextDomainAudit,
  };

  if (idx >= 0) {
    db.domains[idx] = fullDomain;
  } else {
    db.domains.unshift(fullDomain);
  }

  if (auditEntry) {
    db.auditLogs = [auditEntry, ...db.auditLogs].slice(0, 300);
  }
  db.updatedAt = new Date().toISOString();
  writeLocalDomainsDb(db);

  // Persist to Firebase Firestore in parallel
  const saves: Promise<any>[] = [
    saveDocToFirebaseServer(FIRESTORE_DOMAINS_COLLECTION, fullDomain.id, fullDomain),
  ];
  if (auditEntry) {
    saves.push(saveDocToFirebaseServer(FIRESTORE_AUDIT_COLLECTION, auditEntry.id, auditEntry));
  }
  await Promise.all(saves);

  return db;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallbackValue: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallbackValue), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallbackValue);
      });
  });
}

function createSafePinnedLookup(pinnedIp?: string) {
  return (
    hostname: string,
    options: any,
    callback?: any
  ) => {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : (options || {});
    if (pinnedIp) {
      const family = net.isIP(pinnedIp);
      if ((family === 4 || family === 6) && !isPrivateOrReservedIp(pinnedIp)) {
        if (opts && opts.all) {
          cb(null, [{ address: pinnedIp, family }]);
        } else {
          cb(null, pinnedIp, family);
        }
        return;
      }
      cb(new Error('Blocked private or invalid pinned IP address'));
      return;
    }

    dns.lookup(hostname, { all: true }, (err, addresses) => {
      if (err) {
        cb(err);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        cb(new Error('No DNS records resolved'));
        return;
      }
      for (const entry of list) {
        if (isPrivateOrReservedIp(entry.address)) {
          cb(new Error('Blocked private or reserved IP address during lookup'));
          return;
        }
      }
      if (opts && opts.all) {
        cb(null, list);
      } else {
        cb(null, list[0].address, list[0].family);
      }
    });
  };
}

async function probeTlsCertificate(hostname: string, timeoutMs = 5500, pinnedIp?: string): Promise<{
  sslEnabled: boolean;
  sslAuthorized: boolean;
  issuer?: string;
  subject?: string;
  validTo?: string;
  error?: string;
}> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: {
      sslEnabled: boolean;
      sslAuthorized: boolean;
      issuer?: string;
      subject?: string;
      validTo?: string;
      error?: string;
    }) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };

    try {
      const socket = tls.connect(
        {
          host: hostname,
          port: 443,
          servername: hostname,
          rejectUnauthorized: false,
          timeout: timeoutMs,
          lookup: createSafePinnedLookup(pinnedIp) as any,
        },
        () => {
          try {
            const cert = socket.getPeerCertificate(false);
            const authorized = socket.authorized;
            const authError = socket.authorizationError ? String(socket.authorizationError) : undefined;
            const hasCert = cert && Object.keys(cert).length > 0;
            const validToStr = cert?.valid_to;
            const notExpired = validToStr ? new Date(validToStr).getTime() > Date.now() : false;
            const normalizeCertStr = (v: unknown): string | undefined =>
              Array.isArray(v) ? (v[0] ? String(v[0]) : undefined) : v ? String(v) : undefined;
            const issuer = normalizeCertStr(cert?.issuer?.O) || normalizeCertStr(cert?.issuer?.CN);
            const subject = normalizeCertStr(cert?.subject?.CN);

            socket.end();

            if (hasCert && authorized && notExpired) {
              finish({
                sslEnabled: true,
                sslAuthorized: true,
                issuer,
                subject,
                validTo: validToStr,
              });
            } else {
              finish({
                sslEnabled: false,
                sslAuthorized: Boolean(authorized),
                issuer,
                subject,
                validTo: validToStr,
                error: !hasCert
                  ? 'لم يتم العثور على شهادة SSL صالحة'
                  : !notExpired
                  ? 'شهادة SSL منتهية الصلاحية'
                  : authError || 'شهادة SSL غير موثوقة أو لا تطابق الدومين',
              });
            }
          } catch (e: any) {
            socket.destroy();
            finish({
              sslEnabled: false,
              sslAuthorized: false,
              error: e?.message || 'فشل فحص شهادة SSL',
            });
          }
        }
      );

      socket.setTimeout(timeoutMs, () => {
        socket.destroy();
        finish({
          sslEnabled: false,
          sslAuthorized: false,
          error: 'انتهت مهلة الاتصال بالمنفذ الآمن HTTPS (443)',
        });
      });

      socket.on('error', (err: any) => {
        socket.destroy();
        finish({
          sslEnabled: false,
          sslAuthorized: false,
          error: err?.code || err?.message || 'تعذر الاتصال بالمنفذ 443',
        });
      });
    } catch (err: any) {
      finish({
        sslEnabled: false,
        sslAuthorized: false,
        error: err?.message || 'فشل تهيئة فحص SSL',
      });
    }
  });
}

async function probeHttpReachability(
  hostname: string,
  useHttps: boolean,
  timeoutMs = 5500,
  pinnedIp?: string
): Promise<{
  reachable: boolean;
  statusCode: number | null;
  error?: string;
}> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { reachable: boolean; statusCode: number | null; error?: string }) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const mod = useHttps ? https : http;
      const req = mod.request(
        {
          hostname,
          port: useHttps ? 443 : 80,
          path: '/',
          method: 'HEAD',
          timeout: timeoutMs,
          lookup: createSafePinnedLookup(pinnedIp) as any,
          headers: {
            Host: hostname,
            'User-Agent': 'PlatformDomainVerifier/1.0',
          },
        },
        (response) => {
          response.resume();
          finish({
            reachable: true,
            statusCode: response.statusCode || 200,
          });
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        finish({ reachable: false, statusCode: null, error: 'انتهت مهلة الاستجابة' });
      });

      req.on('error', (err: any) => {
        req.destroy();
        finish({
          reachable: false,
          statusCode: null,
          error: err?.code || err?.message || 'تعذر الوصول إلى الدومين',
        });
      });

      req.end();
    } catch (err: any) {
      finish({
        reachable: false,
        statusCode: null,
        error: err?.message || 'فشل اختبار الاتصال',
      });
    }
  });
}

async function performRealDomainVerification(domainConfig: PlatformDomainConfig): Promise<DomainVerificationResult> {
  const checkedAt = new Date().toISOString();
  const domain = normalizeDomainName(domainConfig.domainName);
  const issuesAr: string[] = [];

  if (!isValidDomainName(domain)) {
    return {
      checkedAt,
      status: 'dns_error',
      sslEnabled: false,
      targetReachable: false,
      nameserversMatch: false,
      resolvedNameservers: [],
      resolvedARecords: [],
      resolvedAaaaRecords: [],
      resolvedCnameRecords: [],
      resolvedTxtRecords: [],
      resolvedMxRecords: [],
      targetResolvedARecords: [],
      httpStatus: null,
      summaryAr: 'صيغة اسم الدومين غير صالحة. يرجى إدخال اسم دومين صحيح مثل syomax.com.',
      issuesAr: ['اسم الدومين المدخل لا يتوافق مع معايير أسماء النطاقات الصحيحة.'],
    };
  }

  const ssrfDomainCheck = await assertSafeExternalDomainOrUrl(domain, { isDomainOnly: true });
  if (!ssrfDomainCheck.ok) {
    return {
      checkedAt,
      status: 'dns_error',
      sslEnabled: false,
      targetReachable: false,
      nameserversMatch: false,
      resolvedNameservers: [],
      resolvedARecords: [],
      resolvedAaaaRecords: [],
      resolvedCnameRecords: [],
      resolvedTxtRecords: [],
      resolvedMxRecords: [],
      targetResolvedARecords: [],
      httpStatus: null,
      summaryAr: ssrfDomainCheck.error,
      issuesAr: [ssrfDomainCheck.error],
    };
  }

  let dnsFatalError = '';
  let sawNxDomain = false;
  const DNS_TYPE_CODES: Record<string, number> = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28 };
  const queryDoH = async (host: string, type: string): Promise<string[]> => {
    try {
      const resp = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=${encodeURIComponent(type)}`);
      if (!resp.ok) return [];
      const data: any = await resp.json();
      if (data?.Status === 3) {
        sawNxDomain = true;
        return [];
      }
      if (!Array.isArray(data?.Answer)) return [];
      const expectedCode = DNS_TYPE_CODES[type];
      return data.Answer
        .filter((a: any) => !expectedCode || a?.type === expectedCode)
        .map((a: any) => String(a?.data || '').trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  };

  const safeResolveNs = async () => {
    try {
      const res = await dns.promises.resolveNs(domain);
      if (res.length > 0) return res;
    } catch (err: any) {
      if (err?.code === 'ESERVFAIL' || err?.code === 'EREFUSED' || err?.code === 'EFORMERR') {
        dnsFatalError = err.code;
      }
    }
    return queryDoH(domain, 'NS');
  };
  const safeResolve4 = async (host: string) => {
    try {
      const res = await dns.promises.resolve4(host);
      if (res.length > 0) return res;
    } catch (err: any) {
      if (err?.code === 'ESERVFAIL' || err?.code === 'EREFUSED') {
        dnsFatalError = dnsFatalError || err.code;
      }
    }
    return queryDoH(host, 'A');
  };
  const safeResolve6 = async () => {
    try {
      const res = await dns.promises.resolve6(domain);
      if (res.length > 0) return res;
    } catch {}
    return queryDoH(domain, 'AAAA');
  };
  const safeResolveCname = async () => {
    const rootCname = await dns.promises.resolveCname(domain).catch(() => queryDoH(domain, 'CNAME'));
    const wwwCname = await dns.promises.resolveCname(`www.${domain}`).catch(() => queryDoH(`www.${domain}`, 'CNAME'));
    return Array.from(new Set([...rootCname, ...wwwCname]));
  };
  const safeResolveTxt = async () => {
    try {
      const txt = await dns.promises.resolveTxt(domain);
      if (txt.length > 0) return txt.map((chunks) => chunks.join('')).slice(0, 20);
    } catch {}
    const dohTxt = await queryDoH(domain, 'TXT');
    return dohTxt.map((entry) => entry.replace(/^"+|"+$/g, '')).slice(0, 20);
  };
  const safeResolveMx = async () => {
    try {
      const mx = await dns.promises.resolveMx(domain);
      if (mx.length > 0) return mx.map((m) => ({ exchange: m.exchange, priority: m.priority })).slice(0, 10);
    } catch {}
    const dohMx = await queryDoH(domain, 'MX');
    return dohMx
      .map((entry) => {
        const parts = entry.trim().split(/\s+/);
        const priority = Number(parts[0]);
        const exchange = normalizeDomainName(parts[1] || '');
        if (!Number.isFinite(priority) || !exchange) return null;
        return { priority, exchange };
      })
      .filter((m): m is { exchange: string; priority: number } => Boolean(m))
      .slice(0, 10);
  };

  let targetHost = '';
  let isLocalTarget = false;
  try {
    const normalizedUrl = normalizeTargetUrl(domainConfig.targetUrl);
    if (normalizedUrl) {
      const u = new URL(normalizedUrl);
      targetHost = u.hostname.toLowerCase();
      isLocalTarget =
        targetHost === 'localhost' ||
        targetHost === '127.0.0.1' ||
        targetHost.endsWith('.local') ||
        targetHost.endsWith('.internal') ||
        netIsPrivateHost(targetHost);
    }
  } catch {}

  const wwwHost = `www.${domain}`;
  const [
    resolvedNameserversRaw,
    resolvedARecords,
    resolvedAaaaRecords,
    resolvedCnameRecordsRaw,
    resolvedTxtRecords,
    resolvedMxRecords,
    wwwResolvedARecords,
    targetResolvedARecords,
  ] = await Promise.all([
    withTimeout(safeResolveNs(), 5000, [] as string[]),
    withTimeout(safeResolve4(domain), 5000, [] as string[]),
    withTimeout(safeResolve6(), 5000, [] as string[]),
    withTimeout(safeResolveCname(), 5000, [] as string[]),
    withTimeout(safeResolveTxt(), 5000, [] as string[]),
    withTimeout(safeResolveMx(), 5000, [] as Array<{ exchange: string; priority: number }>),
    withTimeout(safeResolve4(wwwHost), 5000, [] as string[]),
    targetHost && !isLocalTarget && targetHost !== domain
      ? withTimeout(safeResolve4(targetHost), 5000, [] as string[])
      : Promise.resolve([] as string[]),
  ]);

  const resolvedNameservers = resolvedNameserversRaw.map((ns) => normalizeDomainName(ns)).filter(Boolean);
  const resolvedCnameRecords = resolvedCnameRecordsRaw.map((c) => normalizeDomainName(c)).filter(Boolean);

  // If domain has NXDOMAIN / no nameservers, inspect RDAP for registrar clientHold or misdelegated nameservers
  let registrarClientHold = false;
  let rdapNameservers: string[] = [];
  if (resolvedNameservers.length === 0 && domain.endsWith('.com')) {
    try {
      const rdapResp = await withTimeout(
        fetch(`https://rdap.verisign.com/com/v1/domain/${encodeURIComponent(domain)}`),
        4500,
        null as Response | null
      );
      if (rdapResp && rdapResp.ok) {
        const rdapJson: any = await rdapResp.json();
        const statuses: string[] = Array.isArray(rdapJson?.status) ? rdapJson.status : [];
        if (statuses.some((s) => String(s).toLowerCase().includes('client hold'))) {
          registrarClientHold = true;
        }
        if (Array.isArray(rdapJson?.nameservers)) {
          rdapNameservers = rdapJson.nameservers
            .map((ns: any) => normalizeDomainName(String(ns?.ldhName || '')))
            .filter(Boolean);
        }
      }
    } catch {}
  }

  const configuredNs = (domainConfig.nameservers || [])
    .map((ns) => normalizeDomainName(ns))
    .filter(Boolean);

  const nameserversMatch =
    configuredNs.length > 0 &&
    resolvedNameservers.length > 0 &&
    configuredNs.every((ns) => resolvedNameservers.includes(ns));

  const hasAnyDnsResolution =
    resolvedARecords.length > 0 ||
    resolvedAaaaRecords.length > 0 ||
    resolvedCnameRecords.length > 0;

  // SSRF Guard: Refuse TLS/HTTP outbound connections if any resolved IP is private/loopback/link-local/metadata
  const hasPrivateResolvedIp =
    resolvedARecords.some((ip) => isPrivateOrReservedIp(ip)) ||
    resolvedAaaaRecords.some((ip) => isPrivateOrReservedIp(ip)) ||
    wwwResolvedARecords.some((ip) => isPrivateOrReservedIp(ip));

  if (hasPrivateResolvedIp) {
    return {
      checkedAt,
      status: 'dns_error',
      sslEnabled: false,
      targetReachable: false,
      nameserversMatch,
      resolvedNameservers,
      resolvedARecords,
      resolvedAaaaRecords,
      resolvedCnameRecords,
      resolvedTxtRecords,
      resolvedMxRecords,
      targetResolvedARecords,
      httpStatus: null,
      summaryAr: 'تم حظر فحص الاتصال لأن سجلات DNS للدومين تشير إلى عنوان شبكة داخلية أو محجوزة.',
      issuesAr: ['تم منع فحص HTTP/TLS لأسباب أمنية (عنوان IP داخلي أو محجوز).'],
    };
  }

  const configuredARecords = (domainConfig.dnsRecords || [])
    .filter((r) => r.type === 'A' && (r.host === '@' || r.host === domain))
    .map((r) => r.value.trim());

  const configuredCnameTargets = (domainConfig.dnsRecords || [])
    .filter((r) => r.type === 'CNAME')
    .map((r) => normalizeDomainName(r.value));

  const ipMatchesTarget =
    targetResolvedARecords.length > 0 &&
    resolvedARecords.some((ip) => targetResolvedARecords.includes(ip));

  const ipMatchesConfiguredA =
    configuredARecords.length > 0 &&
    resolvedARecords.some((ip) => configuredARecords.includes(ip));

  const cnameMatchesTargetOrConfig =
    resolvedCnameRecords.length > 0 &&
    ((targetHost && resolvedCnameRecords.some((c) => c === targetHost || c.endsWith(`.${targetHost}`))) ||
      configuredCnameTargets.some((c) => resolvedCnameRecords.includes(c)));

  let tlsCheck: Awaited<ReturnType<typeof probeTlsCertificate>> = {
    sslEnabled: false,
    sslAuthorized: false,
    error: 'لم يبدأ فحص SSL لأن الدومين لم يوجّه بعد إلى عنوان IP صالح.',
  };
  let httpProbe: Awaited<ReturnType<typeof probeHttpReachability>> = {
    reachable: false,
    statusCode: null,
  };

  const pinnedRootIp = resolvedARecords[0] || resolvedAaaaRecords[0];
  const pinnedWwwIp = wwwResolvedARecords[0];

  if (hasAnyDnsResolution && !hasPrivateResolvedIp) {
    tlsCheck = await probeTlsCertificate(domain, 5500, pinnedRootIp);
    httpProbe = await probeHttpReachability(domain, tlsCheck.sslEnabled, 5500, pinnedRootIp);
    if (!httpProbe.reachable && tlsCheck.sslEnabled) {
      httpProbe = await probeHttpReachability(domain, false, 4500, pinnedRootIp);
    }
  }

  const hasWwwResolution = wwwResolvedARecords.length > 0 || resolvedCnameRecords.length > 0;
  if (hasAnyDnsResolution && !hasWwwResolution) {
    issuesAr.push(`النطاق الفرعي ${wwwHost} غير موجّه بعد بسجل CNAME أو A.`);
  } else if (hasWwwResolution && !hasPrivateResolvedIp) {
    const wwwTls = await probeTlsCertificate(wwwHost, 4500, pinnedWwwIp);
    if (!wwwTls.sslEnabled) {
      issuesAr.push(`شهادة SSL للنطاق الفرعي ${wwwHost} غير مفعلة أو غير مكتملة (${wwwTls.error || 'خطأ TLS'}).`);
    }
  }

  if (isLocalTarget) {
    issuesAr.push(
      `عنوان الموقع المستهدف (${domainConfig.targetUrl}) هو رابط تطوير محلي؛ لكي يكتمل الربط الحي على الإنترنت يجب استبداله برابط المنصة الفعلي المنشور.`
    );
  }

  const effectiveNameservers = resolvedNameservers.length > 0 ? resolvedNameservers : rdapNameservers;
  const pointsToLegacyHostingerDns = effectiveNameservers.some((ns) => ns.endsWith('.dns-parking.com'));

  if (registrarClientHold) {
    issuesAr.unshift(
      'تنبيه حرج: الدومين في حالة تعليق (clientHold) لدى مسجل النطاق (Squarespace/Google Cloud Domains)، مما يوقف حل جميع سجلات DNS عالمياً (NXDOMAIN). يجب تفعيل/تأكيد الدومين لدى المسجل أولاً.'
    );
  } else if (pointsToLegacyHostingerDns && domainConfig.providerPreset !== 'hostinger') {
    issuesAr.unshift(
      `خوادم الأسماء لدى مسجل النطاق ما زالت تشير إلى خوادم Hostinger (${effectiveNameservers.join(', ')}) بدلاً من خوادم Google Cloud DNS الرسمية (${configuredNs.join(', ')}). يجب اعتماد خوادم أسماء Google Cloud DNS لدى المسجل وداخل سجل NS في Cloud DNS.`
    );
  } else if (configuredNs.length > 0 && resolvedNameservers.length === 0) {
    issuesAr.push(
      sawNxDomain
        ? 'الدومين يعيد NXDOMAIN في شبكة DNS العالمية — تحقق من ضبط خوادم أسماء Google Cloud DNS لدى مسجل النطاق ومن مطابقة سجل NS داخل منطقة Google Cloud DNS.'
        : 'لم تُنشر خوادم الأسماء (Nameservers) بعد في شبكة DNS العالمية.'
    );
  } else if (configuredNs.length > 0 && !nameserversMatch) {
    issuesAr.push(
      `خوادم الأسماء الفعلية الحالية (${resolvedNameservers.join(', ')}) تختلف عن خوادم Google Cloud DNS المضبوطة (${configuredNs.join(', ')}).`
    );
  }

  if (!hasAnyDnsResolution) {
    issuesAr.push('لا توجد سجلات A أو AAAA أو CNAME نشطة لهذا الدومين حتى الآن.');
  } else {
    if (targetHost && !isLocalTarget && targetResolvedARecords.length > 0 && !ipMatchesTarget && !cnameMatchesTargetOrConfig) {
      issuesAr.push(
        `عناوين IP الحالية للدومين (${resolvedARecords.join(', ') || 'غير محددة'}) لا تطابق عنوان الموقع المستهدف (${targetResolvedARecords.join(', ')}).`
      );
    }
    if (configuredARecords.length > 0 && !ipMatchesConfiguredA) {
      issuesAr.push(
        `سجل A الفعلي (${resolvedARecords.join(', ') || 'غير موجود'}) لا يطابق سجل A المسجل في الإعدادات (${configuredARecords.join(', ')}).`
      );
    }
  }

  if (!tlsCheck.sslEnabled && tlsCheck.error) {
    issuesAr.push(`حالة SSL: ${tlsCheck.error}`);
  }

  if (hasAnyDnsResolution && !httpProbe.reachable) {
    issuesAr.push(
      `الدومين يحل عنوان DNS لكن الخادم المستضيف لم يستجب عبر HTTP/HTTPS${httpProbe.error ? ` (${httpProbe.error})` : ''}.`
    );
  }

  let status: DomainConnectionStatus = 'pending_dns';
  let summaryAr = '';

  const pointsToConfiguredOrTarget =
    !isLocalTarget &&
    (ipMatchesTarget ||
      cnameMatchesTargetOrConfig ||
      (configuredARecords.length > 0 && ipMatchesConfiguredA && nameserversMatch) ||
      (targetHost === domain && configuredARecords.length === 0 && nameserversMatch));

  if (registrarClientHold) {
    status = 'dns_error';
    summaryAr =
      'الدومين معلّق حالياً لدى مسجل النطاق بحالة (clientHold)، لذا لا يعمل DNS أو الموقع أو SSL حتى يتم رفع التعليق لدى المسجل واعتماد خوادم Google Cloud DNS.';
  } else if (pointsToLegacyHostingerDns && !hasAnyDnsResolution && domainConfig.providerPreset !== 'hostinger') {
    status = 'dns_error';
    summaryAr =
      'النطاق ما زال مفوضاً لدى المسجّل إلى خوادم Hostinger (dns-parking.com) التي تعيد NXDOMAIN؛ يجب تحويل خوادم الأسماء لدى المسجل وداخل Google Cloud DNS إلى خوادم Google Cloud DNS الرسمية لتفعيل التوجيه نحو استضافة Hostinger.';
  } else if (dnsFatalError) {
    status = 'dns_error';
    summaryAr = `تعذر الاستعلام عن DNS للدومين (${dnsFatalError}). يوجد خطأ في إعدادات DNS لدى مزود النطاق.`;
  } else if (!hasAnyDnsResolution && resolvedNameservers.length === 0) {
    status = 'pending_dns';
    summaryAr =
      'الدومين محفوظ داخل المنصة، لكن سجلات Google Cloud DNS لم تنشر عالمياً بعد أو أن تحديث خوادم الأسماء لدى مسجل النطاق ما زال قيد الانتشار (DNS Propagation).';
  } else if (hasAnyDnsResolution && !isLocalTarget && !pointsToConfiguredOrTarget && (targetResolvedARecords.length > 0 || configuredARecords.length > 0 || (configuredNs.length > 0 && !nameserversMatch))) {
    status = 'dns_error';
    summaryAr =
      'الدومين يشير حالياً إلى خادم مختلف أو توجد سجلات DNS متعارضة مع عنوان استضافة Hostinger وإعدادات Google Cloud DNS المعتمدة.';
  } else if (hasAnyDnsResolution && httpProbe.reachable && pointsToConfiguredOrTarget && (configuredNs.length === 0 || nameserversMatch || ipMatchesTarget)) {
    status = 'connected';
    summaryAr = tlsCheck.sslEnabled
      ? 'تم التحقق الفعلي من سجلات Google Cloud DNS وتوجيه الاستضافة (Hostinger) وشهادة SSL بنجاح — الدومين متصل ويعمل بشكل سليم.'
      : 'تم التحقق الفعلي من توجيه Google Cloud DNS واستجابة الخادم المستضيف، لكن شهادة SSL غير مفعلة أو غير مكتملة بعد.';
  } else if (resolvedNameservers.length > 0 && !nameserversMatch && !hasAnyDnsResolution) {
    status = 'pending_dns';
    summaryAr =
      'في انتظار تحديث خوادم الأسماء (Nameservers) إلى Google Cloud DNS لدى مسجل النطاق أو اكتمال انتشار DNS.';
  } else if (hasAnyDnsResolution && !httpProbe.reachable) {
    status = 'dns_error';
    summaryAr =
      'تم العثور على سجلات DNS لكن الخادم المستضيف لا يستجيب على الدومين حتى الآن.';
  } else {
    status = 'pending_dns';
    summaryAr = isLocalTarget
      ? 'لا يمكن إتمام التحقق الخارجي الكامل لأن عنوان الموقع المستهدف محلي (localhost). يرجى ضبط رابط المنصة العام ثم إعادة التحقق.'
      : 'في انتظار اكتمال انتشار سجلات Google Cloud DNS وتوجيهها إلى استضافة الموقع.';
  }

  return {
    checkedAt,
    status,
    sslEnabled: Boolean(tlsCheck.sslEnabled),
    sslIssuer: tlsCheck.issuer,
    sslSubject: tlsCheck.subject,
    sslValidTo: tlsCheck.validTo,
    sslAuthorized: tlsCheck.sslAuthorized,
    sslError: tlsCheck.error,
    httpStatus: httpProbe.statusCode,
    targetReachable: Boolean(httpProbe.reachable),
    nameserversMatch,
    resolvedNameservers: effectiveNameservers,
    resolvedARecords,
    resolvedAaaaRecords,
    resolvedCnameRecords,
    resolvedTxtRecords,
    resolvedMxRecords,
    targetResolvedARecords,
    summaryAr,
    issuesAr,
  };
}

function netIsPrivateHost(host: string): boolean {
  return host.startsWith('192.168.') || host.startsWith('10.') || host.startsWith('169.254.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

export async function handleDomainsApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/platform-domains')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  // Strictly enforce verified Master Super Admin Bearer JWT on ALL /api/platform-domains routes
  const masterCaller = requireMasterSuperAdmin(req, res);
  if (!masterCaller) {
    return true;
  }
  const auth = {
    adminName: masterCaller.displayName || 'الأدمين الرئيسي (Super Admin)',
  };

  const cleanPath = url.split('?')[0];

  // GET /api/platform-domains
  if (cleanPath === '/api/platform-domains' && req.method === 'GET') {
    const db = await syncDomainsFromFirestoreAndDisk();
    sendJson(res, 200, {
      success: true,
      domains: db.domains,
      auditLogs: db.auditLogs,
      updatedAt: db.updatedAt,
    }, req);
    return true;
  }

  // POST /api/platform-domains (Create or Update domain & DNS records)
  if (cleanPath === '/api/platform-domains' && req.method === 'POST') {
    const body = await readLargeJsonBody(req);
    const domainName = normalizeDomainName(body?.domainName);
    const targetUrl = normalizeTargetUrl(body?.targetUrl);

    if (!isValidDomainName(domainName)) {
      sendJson(res, 400, {
        success: false,
        error: 'يرجى إدخال اسم دومين صحيح مثل syomax.com بدون مسافات أو بروتوكول.',
      }, req);
      return true;
    }

    const domainSafe = await assertSafeExternalDomainOrUrl(domainName, { isDomainOnly: true });
    if (!domainSafe.ok) {
      sendJson(res, 400, { success: false, error: domainSafe.error }, req);
      return true;
    }

    if (!targetUrl) {
      sendJson(res, 400, {
        success: false,
        error: 'يرجى إدخال عنوان الموقع المستهدف بشكل صحيح (مثال: https://syomax.com).',
      }, req);
      return true;
    }

    const targetSafe = await assertSafeExternalDomainOrUrl(targetUrl);
    if (!targetSafe.ok) {
      sendJson(res, 400, { success: false, error: targetSafe.error }, req);
      return true;
    }

    const db = await syncDomainsFromFirestoreAndDisk();
    const now = new Date().toISOString();
    const existingById = body?.id ? db.domains.find((d) => d.id === body.id) : undefined;
    const duplicateName = db.domains.find(
      (d) => normalizeDomainName(d.domainName) === domainName && d.id !== body?.id
    );

    if (duplicateName) {
      sendJson(res, 409, {
        success: false,
        error: `الدومين «${domainName}» مسجل بالفعل في النظام.`,
      }, req);
      return true;
    }

    const nameservers = sanitizeNameservers(body?.nameservers);
    if (nameservers.length < 2) {
      sendJson(res, 400, {
        success: false,
        error: 'يجب إدخال خادمي DNS على الأقل (Nameserver 1 و Nameserver 2).',
      }, req);
      return true;
    }

    const dnsRecords = sanitizeDnsRecords(body?.dnsRecords || existingById?.dnsRecords || []);
    const providerPreset: PlatformDomainConfig['providerPreset'] =
      body?.providerPreset === 'custom'
        ? 'custom'
        : body?.providerPreset === 'hostinger'
        ? 'hostinger'
        : 'google_cloud_dns';

    const actionType: DomainAuditLogEntry['action'] =
      body?.auditAction || (existingById ? 'update' : 'create');
    const actionLabelMap: Record<DomainAuditLogEntry['action'], string> = {
      create: 'إضافة دومين جديد',
      update: 'تحديث إعدادات الدومين و DNS',
      dns_add: 'إضافة سجل DNS جديد',
      dns_update: 'تعديل سجل DNS',
      dns_delete: 'حذف سجل DNS',
      verify: 'التحقق من إعدادات الدومين',
      delete: 'حذف الدومين',
    };

    const routingChanged =
      !existingById ||
      existingById.domainName !== domainName ||
      existingById.targetUrl !== targetUrl ||
      JSON.stringify(existingById.nameservers) !== JSON.stringify(nameservers) ||
      JSON.stringify(existingById.dnsRecords) !== JSON.stringify(dnsRecords);

    const nextStatus: DomainConnectionStatus = routingChanged
      ? 'not_linked'
      : existingById?.status || 'not_linked';

    const nextSsl = routingChanged ? false : Boolean(existingById?.sslEnabled);

    const savedDomain: PlatformDomainConfig = {
      id: existingById?.id || String(body?.id || `dom_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`),
      domainName,
      targetUrl,
      providerPreset,
      nameservers,
      dnsRecords,
      status: nextStatus,
      sslEnabled: nextSsl,
      lastVerification: routingChanged ? null : existingById?.lastVerification || null,
      createdAt: existingById?.createdAt || now,
      updatedAt: now,
      createdBy: existingById?.createdBy || auth.adminName,
      updatedBy: auth.adminName,
    };

    const auditEntry: DomainAuditLogEntry = {
      id: `domlog_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      domainId: savedDomain.id,
      domainName: savedDomain.domainName,
      action: actionType,
      actionLabelAr: actionLabelMap[actionType] || 'تحديث الدومين',
      details:
        String(body?.auditDetails || '').trim().slice(0, 500) ||
        (existingById
          ? `تم حفظ تعديلات الدومين (${domainName}) وعدد ${dnsRecords.length} سجل DNS و ${nameservers.length} خادم أسماء.`
          : `تم تسجيل الدومين (${domainName}) وربطه مبدئياً بعنوان (${targetUrl}) في قاعدة البيانات.`),
      performedBy: auth.adminName,
      timestamp: now,
    };

    const updatedDb = await persistDomainToFirestoreAndDisk(savedDomain, auditEntry);
    const returnedDomain = updatedDb.domains.find((d) => d.id === savedDomain.id) || savedDomain;

    sendJson(res, existingById ? 200 : 201, {
      success: true,
      domain: returnedDomain,
      domains: updatedDb.domains,
      auditLogs: updatedDb.auditLogs,
      message: existingById
        ? 'تم حفظ إعدادات الدومين وسجلات DNS في Firebase Firestore بنجاح.'
        : 'تم إضافة وحفظ الدومين في Firebase Firestore بنجاح.',
    }, req);
    return true;
  }

  // POST /api/platform-domains/:id/verify -> Real live DNS & TLS verification
  if (cleanPath.startsWith('/api/platform-domains/') && cleanPath.endsWith('/verify') && req.method === 'POST') {
    const id = decodeURIComponent(
      cleanPath.replace('/api/platform-domains/', '').replace('/verify', '')
    ).trim();
    const db = await syncDomainsFromFirestoreAndDisk();
    const targetDomain = db.domains.find((d) => d.id === id);

    if (!targetDomain) {
      sendJson(res, 404, {
        success: false,
        error: 'تعذر العثور على الدومين المطلوب للتحقق.',
      }, req);
      return true;
    }

    const verification = await performRealDomainVerification(targetDomain);
    const now = new Date().toISOString();

    const updatedDomain: PlatformDomainConfig = {
      ...targetDomain,
      status: verification.status,
      sslEnabled: verification.sslEnabled,
      lastVerification: verification,
      updatedAt: now,
      updatedBy: auth.adminName,
    };

    const auditEntry: DomainAuditLogEntry = {
      id: `domlog_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      domainId: targetDomain.id,
      domainName: targetDomain.domainName,
      action: 'verify',
      actionLabelAr: 'التحقق الفعلي من الدومين و DNS',
      details: `نتيجة الفحص: ${verification.status} | SSL: ${verification.sslEnabled ? 'مفعلة' : 'غير مفعلة'} — ${verification.summaryAr}`,
      performedBy: auth.adminName,
      timestamp: now,
    };

    const updatedDb = await persistDomainToFirestoreAndDisk(updatedDomain, auditEntry);
    const returnedDomain = updatedDb.domains.find((d) => d.id === targetDomain.id) || updatedDomain;

    sendJson(res, 200, {
      success: true,
      domain: returnedDomain,
      verification,
      domains: updatedDb.domains,
      auditLogs: updatedDb.auditLogs,
    }, req);
    return true;
  }

  // DELETE /api/platform-domains/:id
  if (cleanPath.startsWith('/api/platform-domains/') && req.method === 'DELETE') {
    const id = decodeURIComponent(cleanPath.replace('/api/platform-domains/', '')).trim();
    if (!id) {
      sendJson(res, 400, { success: false, error: 'معرف الدومين مطلوب للحذف.' }, req);
      return true;
    }

    const db = await syncDomainsFromFirestoreAndDisk();
    const target = db.domains.find((d) => d.id === id);
    if (!target) {
      sendJson(res, 404, { success: false, error: 'الدومين غير موجود أو تم حذفه مسبقاً.' }, req);
      return true;
    }

    const now = new Date().toISOString();
    const auditEntry: DomainAuditLogEntry = {
      id: `domlog_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      domainId: target.id,
      domainName: target.domainName,
      action: 'delete',
      actionLabelAr: 'حذف الدومين',
      details: `تم حذف الدومين (${target.domainName}) وإزالة سجلاته من المنصة.`,
      performedBy: auth.adminName,
      timestamp: now,
    };

    db.domains = db.domains.filter((d) => d.id !== id);
    db.auditLogs = [auditEntry, ...db.auditLogs].slice(0, 300);
    db.updatedAt = now;
    writeLocalDomainsDb(db);

    await Promise.all([
      deleteDocFromFirebaseServer(FIRESTORE_DOMAINS_COLLECTION, id),
      saveDocToFirebaseServer(FIRESTORE_AUDIT_COLLECTION, auditEntry.id, auditEntry),
    ]);

    sendJson(res, 200, {
      success: true,
      domains: db.domains,
      auditLogs: db.auditLogs,
      message: `تم حذف الدومين «${target.domainName}» بنجاح.`,
    }, req);
    return true;
  }

  return false;
}
