import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import 'dotenv/config';
import crypto from 'node:crypto';
import {
  DatabaseConfigError,
  ensureSchemaInitialized,
  getDb,
  isDatabaseConfigured,
  mapClusterRow,
  mapRegistrationRow,
  type ClusterRow,
  type RegistrationRow,
} from './db.ts';

const UNIQUE_ID_REGEX = /^DCDB-[A-Z0-9]{6}$/;
const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_RESOURCE_TYPES = new Set(['Cow Dung', 'Agricultural Residue', 'Both']);
const VALID_STATUSES = new Set([
  'Pending Verification',
  'Verified',
  'Scheduled for Milk-Run',
  'Collected',
  'At Biogas Plant',
  'Bio-Slurry Returned',
]);

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const GPS_CLUSTER_RADIUS_KM = 15;

// Connected SSE clients for instant zero-PII live refresh in local dev
const sseClients = new Set<Response>();

function broadcastLiveRefresh() {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify({ type: 'refresh', ts: Date.now() })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function sanitizeSingleLine(input: unknown, maxLen: number): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[\r\n\t\x00-\x1F\x7F]/g, ' ').trim().slice(0, maxLen);
}

/**
 * Normalizes phone numbers such as "9876543210", "09876543210", "919876543210",
 * "+91 98765 43210", or "+919876543210" into strict E.164 format (+919876543210).
 */
function normalizePhoneToE164(rawInput: unknown, defaultCountryCode = '+91'): string {
  if (typeof rawInput !== 'string') return '';
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  const compact = trimmed.replace(/[\s\-().]/g, '');
  if (compact.startsWith('+')) {
    const digits = compact.slice(1).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  if (compact.startsWith('00')) {
    const digits = compact.slice(2).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }

  const digitsOnly = compact.replace(/\D/g, '').replace(/^0+/, '');
  if (!digitsOnly) return '';

  if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
    return `+${digitsOnly}`;
  }

  const code = defaultCountryCode.startsWith('+')
    ? defaultCountryCode
    : `+${defaultCountryCode}`;
  return `${code}${digitsOnly}`;
}

function maskPhoneNumber(phone: string): string {
  if (phone.length <= 6) return phone;
  const prefix = phone.slice(0, 3);
  const suffix = phone.slice(-4);
  return `${prefix}${'•'.repeat(Math.max(2, phone.length - 7))}${suffix}`;
}

function readRuntimeSecret(name: string): string {
  return (process.env[name] || '').trim();
}

async function generateServerUniqueId(): Promise<string> {
  const sql = await getDb();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = crypto.randomBytes(6);
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += alphabet[bytes[i] % alphabet.length];
    }
    const candidate = `DCDB-${suffix}`;
    const existing = await sql`
      SELECT 1 FROM registrations WHERE unique_id = ${candidate} LIMIT 1
    `;
    if (existing.length === 0) {
      return candidate;
    }
  }
  throw new Error('Failed to generate unique ID');
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function assignServerCluster(
  latitude: number,
  longitude: number,
  hasGps: boolean,
  address: string
): Promise<{
  clusterId: string;
  clusterName: string;
}> {
  const sql = await getDb();

  if (hasGps && Number.isFinite(latitude) && Number.isFinite(longitude)) {
    const gpsClusterRows = await sql`
      SELECT * FROM clusters WHERE has_gps = TRUE
    `;
    const gpsClusters = gpsClusterRows.map(mapClusterRow);

    let nearest: ClusterRow | undefined;
    let minDistance = Infinity;

    for (const cluster of gpsClusters) {
      const dist = haversineKm(
        latitude,
        longitude,
        cluster.centroidLat,
        cluster.centroidLng
      );
      if (dist <= GPS_CLUSTER_RADIUS_KM && dist < minDistance) {
        minDistance = dist;
        nearest = cluster;
      }
    }

    if (nearest) {
      return {
        clusterId: nearest.clusterId,
        clusterName: nearest.clusterName,
      };
    }

    const latGrid = latitude.toFixed(1);
    const lngGrid = longitude.toFixed(1);
    const safeLat = latGrid.replace('-', 'S').replace('.', '_');
    const safeLng = lngGrid.replace('-', 'W').replace('.', '_');
    const latDir = latitude >= 0 ? 'N' : 'S';
    const lngDir = longitude >= 0 ? 'E' : 'W';
    const baseId = `gps_${safeLat}_${safeLng}`.slice(0, 56);
    const existingSameGrid = await sql`
      SELECT 1 FROM clusters WHERE cluster_id = ${baseId} LIMIT 1
    `;
    const clusterId =
      existingSameGrid.length > 0
        ? `${baseId}_${crypto.randomBytes(2).toString('hex')}`
        : baseId;

    return {
      clusterId,
      clusterName: `Milk-Run Zone ${Math.abs(Number(latGrid)).toFixed(1)}°${latDir}, ${Math.abs(Number(lngGrid)).toFixed(1)}°${lngDir}`,
    };
  }

  const normalized = address
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const areaToken = normalized[normalized.length - 1] || 'central';
  const cleanSlug = areaToken.replace(/[^a-z0-9]/g, '').slice(0, 24) || 'central';
  const prettyName = cleanSlug.charAt(0).toUpperCase() + cleanSlug.slice(1);

  return {
    clusterId: `zone_${cleanSlug}`,
    clusterName: `${prettyName} Catchment Cluster`,
  };
}

function getEnvPasscode(): string {
  return readRuntimeSecret('ADMIN_PASSCODE');
}

async function getClaimedPasscodeHash(): Promise<{ salt: string; hash: string } | null> {
  const sql = await getDb();
  const rows = await sql`
    SELECT value FROM admin_config WHERE key = 'passcode_hash' LIMIT 1
  `;
  const val = rows[0]?.value;
  if (typeof val !== 'string' || !val.includes(':')) return null;
  const [salt, hash] = val.split(':');
  return salt && hash ? { salt, hash } : null;
}

function constantTimeEqualsString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function verifyPasscode(candidate: string): Promise<boolean> {
  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    return constantTimeEqualsString(candidate, envPasscode);
  }
  const claimed = await getClaimedPasscodeHash();
  if (!claimed) return false;
  const derived = crypto.scryptSync(candidate, claimed.salt, 64);
  const stored = Buffer.from(claimed.hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createAdminSession(): Promise<{ token: string; expiresAt: number }> {
  const sql = await getDb();
  const now = Date.now();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresAt = now + SESSION_TTL_MS;

  await sql`DELETE FROM admin_sessions WHERE expires_at <= ${now}`;
  await sql`
    INSERT INTO admin_sessions (token_hash, expires_at)
    VALUES (${tokenHash}, ${expiresAt})
  `;

  return { token, expiresAt };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

async function isValidAdminSession(req: Request): Promise<boolean> {
  const token = extractBearerToken(req);
  if (!token) return false;
  const sql = await getDb();
  const tokenHash = hashSessionToken(token);
  const rows = await sql`
    SELECT expires_at FROM admin_sessions WHERE token_hash = ${tokenHash} LIMIT 1
  `;
  if (rows.length === 0) return false;
  const exp = Number(rows[0].expires_at);
  if (!Number.isFinite(exp) || exp <= Date.now()) {
    await sql`DELETE FROM admin_sessions WHERE token_hash = ${tokenHash}`;
    return false;
  }
  return true;
}

type SmsEnvCheck = {
  TWILIO_ACCOUNT_SID: 'Present' | 'Empty';
  TWILIO_AUTH_TOKEN: 'Present' | 'Empty';
  TWILIO_VERIFY_SERVICE_SID: 'Present' | 'Empty';
};

function getSmsEnvCheck(): SmsEnvCheck {
  return {
    TWILIO_ACCOUNT_SID: readRuntimeSecret('TWILIO_ACCOUNT_SID') ? 'Present' : 'Empty',
    TWILIO_AUTH_TOKEN: readRuntimeSecret('TWILIO_AUTH_TOKEN') ? 'Present' : 'Empty',
    TWILIO_VERIFY_SERVICE_SID: readRuntimeSecret('TWILIO_VERIFY_SERVICE_SID') ? 'Present' : 'Empty',
  };
}

function getTwilioVerifyAuth() {
  const envCheck = getSmsEnvCheck();
  const accountSid = readRuntimeSecret('TWILIO_ACCOUNT_SID');
  const authToken = readRuntimeSecret('TWILIO_AUTH_TOKEN');
  const verifyServiceSid = readRuntimeSecret('TWILIO_VERIFY_SERVICE_SID');
  const apiKey = readRuntimeSecret('TWILIO_API_KEY');
  const apiSecret = readRuntimeSecret('TWILIO_API_SECRET');

  if (!verifyServiceSid) {
    return { basicAuth: '', verifyServiceSid: '', envCheck };
  }

  if (accountSid && authToken) {
    return {
      basicAuth: Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
      verifyServiceSid,
      envCheck,
    };
  }

  if (apiKey && apiSecret) {
    return {
      basicAuth: Buffer.from(`${apiKey}:${apiSecret}`).toString('base64'),
      verifyServiceSid,
      envCheck,
    };
  }

  return { basicAuth: '', verifyServiceSid, envCheck };
}

interface SmsSendResult {
  success: boolean;
  status: 'Sent' | 'Failed';
  provider: 'twilio-verify' | 'twilio' | 'fast2sms' | '';
  messageId: string;
  error: string;
  envCheck: SmsEnvCheck;
}

async function startTwilioVerify(toPhoneRaw: string): Promise<SmsSendResult> {
  const { basicAuth, verifyServiceSid, envCheck } = getTwilioVerifyAuth();
  const toPhone = normalizePhoneToE164(toPhoneRaw, '+91');
  if (!E164_PHONE_REGEX.test(toPhone)) {
    return {
      success: false,
      status: 'Failed',
      provider: '',
      messageId: '',
      error: `Invalid destination phone number format: "${toPhoneRaw}". Expected 10-digit Indian number or E.164 (+91XXXXXXXXXX).`,
      envCheck,
    };
  }

  if (!basicAuth || !verifyServiceSid) {
    const statusSummary = Object.entries(envCheck)
      .map(([key, state]) => `${key}: ${state}`)
      .join(', ');
    return {
      success: false,
      status: 'Failed',
      provider: '',
      messageId: '',
      error: `Missing Twilio Verify credentials. Runtime check -> ${statusSummary}.`,
      envCheck,
    };
  }

  try {
    const endpoint = `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifyServiceSid)}/Verifications`;
    const form = new URLSearchParams({
      To: toPhone,
      Channel: 'sms',
    });

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const rawText = await resp.text();
    let json: {
      sid?: string;
      status?: string;
      code?: number;
      message?: string;
    } = {};
    try {
      json = JSON.parse(rawText);
    } catch {
      // Non-JSON response
    }

    if (!resp.ok) {
      const codePart = json.code
        ? `Twilio Verify Error ${json.code}: `
        : `Twilio Verify HTTP ${resp.status}: `;
      const detail = json.message || rawText || `Request failed with HTTP ${resp.status}`;
      return {
        success: false,
        status: 'Failed',
        provider: 'twilio-verify',
        messageId: '',
        error: sanitizeSingleLine(`${codePart}${detail}`, 500),
        envCheck,
      };
    }

    if (json.status === 'pending' || json.status === 'approved') {
      return {
        success: true,
        status: 'Sent',
        provider: 'twilio-verify',
        messageId: sanitizeSingleLine(json.sid || 'verify-pending', 120),
        error: '',
        envCheck,
      };
    }

    return {
      success: false,
      status: 'Failed',
      provider: 'twilio-verify',
      messageId: '',
      error: sanitizeSingleLine(
        `Unexpected Twilio Verify status: ${json.status || 'unknown'}`,
        500
      ),
      envCheck,
    };
  } catch (err) {
    return {
      success: false,
      status: 'Failed',
      provider: 'twilio-verify',
      messageId: '',
      error: sanitizeSingleLine(
        `Twilio Verify network error: ${err instanceof Error ? err.message : String(err)}`,
        500
      ),
      envCheck,
    };
  }
}

async function checkTwilioVerify(
  toPhoneRaw: string,
  codeRaw: string
): Promise<{
  approved: boolean;
  verifyStatus: string;
  error: string;
  envCheck: SmsEnvCheck;
}> {
  const { basicAuth, verifyServiceSid, envCheck } = getTwilioVerifyAuth();
  const toPhone = normalizePhoneToE164(toPhoneRaw, '+91');
  const code = sanitizeSingleLine(codeRaw, 20).replace(/\s+/g, '');

  if (!/^\d{4,10}$/.test(code)) {
    return {
      approved: false,
      verifyStatus: 'invalid_format',
      error: "Enter the 6-digit OTP received on the farmer's phone.",
      envCheck,
    };
  }

  if (!basicAuth || !verifyServiceSid) {
    const statusSummary = Object.entries(envCheck)
      .map(([key, state]) => `${key}: ${state}`)
      .join(', ');
    return {
      approved: false,
      verifyStatus: 'missing_credentials',
      error: `Missing Twilio Verify credentials. Runtime check -> ${statusSummary}.`,
      envCheck,
    };
  }

  try {
    const endpoint = `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifyServiceSid)}/VerificationCheck`;
    const form = new URLSearchParams({
      To: toPhone,
      Code: code,
    });

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const rawText = await resp.text();
    let json: {
      status?: string;
      valid?: boolean;
      code?: number;
      message?: string;
    } = {};
    try {
      json = JSON.parse(rawText);
    } catch {
      // Non-JSON response
    }

    if (!resp.ok) {
      const codePart = json.code
        ? `Twilio Verify Error ${json.code}: `
        : `Twilio Verify HTTP ${resp.status}: `;
      const detail = json.message || rawText || `Verification check failed with HTTP ${resp.status}`;
      return {
        approved: false,
        verifyStatus: 'failed',
        error: sanitizeSingleLine(`${codePart}${detail}`, 500),
        envCheck,
      };
    }

    if (json.status === 'approved') {
      return {
        approved: true,
        verifyStatus: 'approved',
        error: '',
        envCheck,
      };
    }

    return {
      approved: false,
      verifyStatus: json.status || 'pending',
      error: `Verification rejected (Twilio status: ${json.status || 'pending'}). The OTP did not match or has expired.`,
      envCheck,
    };
  } catch (err) {
    return {
      approved: false,
      verifyStatus: 'failed',
      error: sanitizeSingleLine(
        `Twilio Verify network error: ${err instanceof Error ? err.message : String(err)}`,
        500
      ),
      envCheck,
    };
  }
}

async function dispatchSms(toPhoneRaw: string, messageBody: string): Promise<SmsSendResult> {
  const envCheck = getSmsEnvCheck();
  const toPhone = normalizePhoneToE164(toPhoneRaw, '+91');
  if (!E164_PHONE_REGEX.test(toPhone)) {
    return {
      success: false,
      status: 'Failed',
      provider: '',
      messageId: '',
      error: `Invalid destination phone number format: "${toPhoneRaw}". Expected 10-digit Indian number or E.164 (+91XXXXXXXXXX).`,
      envCheck,
    };
  }

  const twilioSid = readRuntimeSecret('TWILIO_ACCOUNT_SID');
  const twilioToken = readRuntimeSecret('TWILIO_AUTH_TOKEN');
  const twilioFromRaw = readRuntimeSecret('TWILIO_PHONE_NUMBER');
  const twilioFrom = twilioFromRaw
    ? twilioFromRaw.startsWith('+')
      ? twilioFromRaw
      : `+${twilioFromRaw.replace(/\D/g, '')}`
    : '';

  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioSid)}/Messages.json`;
      const form = new URLSearchParams({
        To: toPhone,
        From: twilioFrom,
        Body: messageBody,
      });
      const basicAuth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const rawText = await resp.text();
      let json: { sid?: string; message?: string; code?: number; status?: number } = {};
      try {
        json = JSON.parse(rawText);
      } catch {
        // Non-JSON response
      }

      if (!resp.ok) {
        const codePart = json.code ? `Twilio Error ${json.code}: ` : `Twilio HTTP ${resp.status}: `;
        const detail = json.message || rawText || `Request failed with HTTP ${resp.status}`;
        return {
          success: false,
          status: 'Failed',
          provider: 'twilio',
          messageId: '',
          error: sanitizeSingleLine(`${codePart}${detail}`, 500),
          envCheck,
        };
      }

      return {
        success: true,
        status: 'Sent',
        provider: 'twilio',
        messageId: sanitizeSingleLine(json.sid || 'twilio-sent', 120),
        error: '',
        envCheck,
      };
    } catch (err) {
      return {
        success: false,
        status: 'Failed',
        provider: 'twilio',
        messageId: '',
        error: sanitizeSingleLine(
          `Twilio network error: ${err instanceof Error ? err.message : String(err)}`,
          500
        ),
        envCheck,
      };
    }
  }

  const fast2SmsKey = readRuntimeSecret('FAST2SMS_API_KEY');
  if (fast2SmsKey) {
    try {
      const cleanDigits = toPhone.replace(/^\+/, '');
      const local10DigitNumber =
        cleanDigits.startsWith('91') && cleanDigits.length === 12
          ? cleanDigits.slice(2)
          : cleanDigits;

      const resp = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: fast2SmsKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'q',
          message: messageBody,
          language: 'english',
          flash: 0,
          numbers: local10DigitNumber,
        }),
      });
      const rawText = await resp.text();
      let json: {
        return?: boolean;
        request_id?: string;
        status_code?: number;
        message?: string | string[];
      } = {};
      try {
        json = JSON.parse(rawText);
      } catch {
        // Non-JSON response
      }

      const rawMsg = Array.isArray(json.message) ? json.message.join('; ') : json.message;
      if (!resp.ok || json.return === false) {
        const statusPart = json.status_code ? `Fast2SMS (${json.status_code}): ` : `Fast2SMS HTTP ${resp.status}: `;
        const detail = rawMsg || rawText || `Request failed with HTTP ${resp.status}`;
        return {
          success: false,
          status: 'Failed',
          provider: 'fast2sms',
          messageId: '',
          error: sanitizeSingleLine(`${statusPart}${detail}`, 500),
          envCheck,
        };
      }

      return {
        success: true,
        status: 'Sent',
        provider: 'fast2sms',
        messageId: sanitizeSingleLine(json.request_id || 'fast2sms-sent', 120),
        error: '',
        envCheck,
      };
    } catch (err) {
      return {
        success: false,
        status: 'Failed',
        provider: 'fast2sms',
        messageId: '',
        error: sanitizeSingleLine(
          `Fast2SMS network error: ${err instanceof Error ? err.message : String(err)}`,
          500
        ),
        envCheck,
      };
    }
  }

  const statusSummary = Object.entries(envCheck)
    .map(([key, state]) => `${key}: ${state}`)
    .join(', ');
  return {
    success: false,
    status: 'Failed',
    provider: '',
    messageId: '',
    error: `Missing SMS credentials. Runtime check -> ${statusSummary}.`,
    envCheck,
  };
}

async function logSmsDelivery(params: {
  registrationId: number | null;
  publicRef: string;
  toPhone: string;
  messageType: string;
  smsRes: SmsSendResult;
}) {
  const sql = await getDb();
  const now = new Date().toISOString();
  await sql`
    INSERT INTO sms_logs (
      registration_id, public_ref, to_phone, message_type,
      provider, status, message_id, error, created_at
    )
    VALUES (
      ${params.registrationId},
      ${params.publicRef},
      ${params.toPhone},
      ${params.messageType},
      ${params.smsRes.provider},
      ${params.smsRes.status},
      ${params.smsRes.messageId},
      ${params.smsRes.error},
      ${now}
    )
  `;
}

function toAdminRegistrationDto(row: RegistrationRow) {
  const verified = Boolean(row.isVerified);
  return {
    id: row.id,
    publicRef: row.publicRef,
    uniqueId: verified ? row.uniqueId : null,
    uniqueIdDisplay: verified ? row.uniqueId : 'DCDB-••••••',
    fullName: row.fullName,
    email: verified ? row.email : 'Locked until verified',
    phone: verified ? row.phone : maskPhoneNumber(row.phone),
    contactLocked: !verified,
    resourceType: row.resourceType,
    estimatedKg: row.estimatedKg,
    address: verified ? row.address : 'Locked until verified',
    latitude: verified && row.hasGps ? row.latitude : null,
    longitude: verified && row.hasGps ? row.longitude : null,
    hasGps: Boolean(row.hasGps),
    bioSlurryReturn: Boolean(row.bioSlurryReturn),
    status: row.status,
    isVerified: verified,
    smsStatus: row.smsStatus,
    smsMessageId: row.smsMessageId,
    smsError: row.smsError,
    smsProvider: row.smsProvider,
    clusterId: row.clusterId,
    clusterName: row.clusterName,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function buildMilkRunRouteForCluster(cluster: ClusterRow, members: RegistrationRow[]) {
  if (!cluster.readyForDispatch && cluster.totalKg < cluster.targetKg) {
    return null;
  }
  if (members.length === 0) return null;

  const gpsStops = members.filter((m) => Boolean(m.hasGps));
  const manualStops = members.filter((m) => !m.hasGps);

  const orderedGps: Array<{ row: RegistrationRow; distKm: number }> = [];
  if (gpsStops.length > 0) {
    const remaining = [...gpsStops];
    remaining.sort((a, b) => {
      const distA = haversineKm(cluster.centroidLat, cluster.centroidLng, a.latitude, a.longitude);
      const distB = haversineKm(cluster.centroidLat, cluster.centroidLng, b.latitude, b.longitude);
      return distA - distB || b.estimatedKg - a.estimatedKg;
    });
    const first = remaining.shift()!;
    orderedGps.push({ row: first, distKm: 0 });
    let current = first;

    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = haversineKm(
          current.latitude,
          current.longitude,
          remaining[i].latitude,
          remaining[i].longitude
        );
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const next = remaining.splice(bestIdx, 1)[0];
      orderedGps.push({ row: next, distKm: Number(bestDist.toFixed(2)) });
      current = next;
    }
  }

  const combined = [
    ...orderedGps,
    ...manualStops.map((row) => ({ row, distKm: 0 })),
  ];

  let totalDistanceKm = 0;
  let verifiedStopsCount = 0;
  const stops = combined.map(({ row, distKm }, idx) => {
    totalDistanceKm += distKm;
    const verified = Boolean(row.isVerified);
    if (verified) verifiedStopsCount += 1;
    return {
      stopNumber: idx + 1,
      registrationId: row.id,
      farmerLabel: verified ? row.fullName : `Pending Farm #${row.id}`,
      resourceType: row.resourceType,
      estimatedKg: row.estimatedKg,
      isVerified: verified,
      status: row.status,
      address: verified ? row.address : 'Locked until verified',
      latitude: verified && row.hasGps ? row.latitude : null,
      longitude: verified && row.hasGps ? row.longitude : null,
      hasGps: Boolean(row.hasGps),
      distanceFromPrevKm: distKm,
    };
  });

  return {
    totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
    verifiedStopsCount,
    stops,
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(
    '/api',
    asyncHandler(async (_req: Request, _res: Response, next: NextFunction) => {
      await ensureSchemaInitialized();
      next();
    })
  );

  // --- Healthcheck ---
  app.get('/api/health', (_req: Request, res: Response) => {
    const twilioConfigured = Boolean(
      readRuntimeSecret('TWILIO_ACCOUNT_SID') &&
        readRuntimeSecret('TWILIO_AUTH_TOKEN') &&
        readRuntimeSecret('TWILIO_VERIFY_SERVICE_SID')
    );
    res.json({
      ok: true,
      databaseConfigured: isDatabaseConfigured(),
      databaseMode: (process.env.DATABASE_URL || '').trim()
        ? 'PostgreSQL'
        : 'Local SQLite',
      twilioVerifyConfigured: twilioConfigured,
      smsMode: twilioConfigured ? 'Twilio Verify' : 'Not configured',
    });
  });

  // --- Real-Time SSE Event Stream (Zero PII, Serverless-safe) ---
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    if (process.env.VERCEL === '1') {
      res.write(`retry: 15000\ndata: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
      res.end();
      return;
    }

    res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
    sseClients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // --- Admin Passcode Auth Routes ---
  app.get(
    '/api/admin/auth-status',
    asyncHandler(async (_req: Request, res: Response) => {
      const configuredViaEnv = getEnvPasscode().length > 0;
      let hasClaimedPasscode = false;
      if (isDatabaseConfigured()) {
        hasClaimedPasscode = (await getClaimedPasscodeHash()) !== null;
      }
      res.json({
        configuredViaEnv,
        hasClaimedPasscode,
        databaseConfigured: isDatabaseConfigured(),
      });
    })
  );

  app.post(
    '/api/admin/setup-passcode',
    asyncHandler(async (req: Request, res: Response) => {
      if (getEnvPasscode().length > 0 || (await getClaimedPasscodeHash()) !== null) {
        res.status(409).json({ error: 'Admin passcode is already configured.' });
        return;
      }
      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
      if (passcode.length < 6 || passcode.length > 128) {
        res.status(400).json({ error: 'Passcode must be between 6 and 128 characters.' });
        return;
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = crypto.scryptSync(passcode, salt, 64).toString('hex');
      const now = new Date().toISOString();
      const sql = await getDb();
      const inserted = await sql`
        INSERT INTO admin_config (key, value, updated_at)
        VALUES ('passcode_hash', ${`${salt}:${hash}`}, ${now})
        ON CONFLICT (key) DO NOTHING
        RETURNING key
      `;
      if (inserted.length === 0) {
        res.status(409).json({ error: 'Admin passcode is already configured.' });
        return;
      }
      res.json(await createAdminSession());
    })
  );

  app.post(
    '/api/admin/login',
    asyncHandler(async (req: Request, res: Response) => {
      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
      if (!passcode) {
        res.status(400).json({ error: 'Passcode is required.' });
        return;
      }
      if (getEnvPasscode().length === 0 && (await getClaimedPasscodeHash()) === null) {
        res.status(409).json({ error: 'No admin passcode configured yet. Complete initial setup first.' });
        return;
      }
      if (!(await verifyPasscode(passcode))) {
        res.status(401).json({ error: 'Invalid admin passcode.' });
        return;
      }
      res.json(await createAdminSession());
    })
  );

  app.post(
    '/api/admin/verify-session',
    asyncHandler(async (req: Request, res: Response) => {
      res.json({ valid: await isValidAdminSession(req) });
    })
  );

  app.post(
    '/api/admin/logout',
    asyncHandler(async (req: Request, res: Response) => {
      const token = extractBearerToken(req);
      if (token && isDatabaseConfigured()) {
        const sql = await getDb();
        await sql`DELETE FROM admin_sessions WHERE token_hash = ${hashSessionToken(token)}`;
      }
      res.json({ ok: true });
    })
  );

  // --- 1. Farmer Registration Endpoint ---
  app.post(
    '/api/registrations',
    asyncHandler(async (req: Request, res: Response) => {
      const fullName = sanitizeSingleLine(req.body?.fullName, 120);
      const email = sanitizeSingleLine(req.body?.email, 160);
      const phone = normalizePhoneToE164(req.body?.phone, '+91');
      const resourceType = sanitizeSingleLine(req.body?.resourceType, 30);
      const estimatedKg = Number(req.body?.estimatedKg);
      const address = sanitizeSingleLine(req.body?.address, 300);
      const hasGps = Boolean(req.body?.hasGps);
      const latitude = hasGps ? Number(req.body?.latitude) : 0;
      const longitude = hasGps ? Number(req.body?.longitude) : 0;
      const bioSlurryReturn = Boolean(req.body?.bioSlurryReturn);
      const ownerUid = sanitizeSingleLine(req.body?.ownerUid, 128);

      if (fullName.length < 2) {
        res.status(400).json({ error: 'Full name must be at least 2 characters.' });
        return;
      }
      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({ error: 'Valid email address is required.' });
        return;
      }
      if (!E164_PHONE_REGEX.test(phone)) {
        res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number or E.164 phone (+91XXXXXXXXXX).' });
        return;
      }
      if (!VALID_RESOURCE_TYPES.has(resourceType)) {
        res.status(400).json({ error: 'Invalid resource type.' });
        return;
      }
      if (!Number.isFinite(estimatedKg) || estimatedKg <= 0 || estimatedKg > 100000) {
        res.status(400).json({ error: 'Estimated quantity must be between 1 and 100,000 kg.' });
        return;
      }
      if (address.length < 3) {
        res.status(400).json({ error: 'Farm address is required.' });
        return;
      }
      if (
        hasGps &&
        (!Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180)
      ) {
        res.status(400).json({ error: 'Invalid GPS coordinates.' });
        return;
      }

      const sql = await getDb();
      const uniqueId = await generateServerUniqueId();
      const publicRef = crypto.randomUUID();
      const { clusterId, clusterName } = await assignServerCluster(
        latitude,
        longitude,
        hasGps,
        address
      );
      const now = new Date().toISOString();

      const txResults = await sql.transaction((txn) => [
        txn`
          INSERT INTO registrations (
            public_ref, unique_id, full_name, email, phone, resource_type, estimated_kg,
            address, latitude, longitude, has_gps, bio_slurry_return, status, is_verified,
            sms_status, sms_message_id, sms_error, sms_provider, cluster_id, cluster_name, owner_uid,
            created_at, updated_at
          ) VALUES (
            ${publicRef}, ${uniqueId}, ${fullName}, ${email}, ${phone}, ${resourceType}, ${estimatedKg},
            ${address}, ${latitude}, ${longitude}, ${hasGps}, ${bioSlurryReturn}, 'Pending Verification', FALSE,
            'Pending', '', '', '', ${clusterId}, ${clusterName}, ${ownerUid},
            ${now}, ${now}
          )
          RETURNING id
        `,
        txn`
          INSERT INTO clusters (
            cluster_id, cluster_name, centroid_lat, centroid_lng, has_gps,
            total_kg, target_kg, submission_count, ready_for_dispatch, updated_at
          ) VALUES (
            ${clusterId}, ${clusterName}, ${latitude}, ${longitude}, ${hasGps},
            ${estimatedKg}, 500, 1, ${estimatedKg >= 500}, ${now}
          )
          ON CONFLICT (cluster_id) DO UPDATE SET
            centroid_lat = CASE
              WHEN EXCLUDED.has_gps AND clusters.has_gps
                THEN (clusters.centroid_lat * clusters.submission_count + EXCLUDED.centroid_lat) / (clusters.submission_count + 1)
              WHEN EXCLUDED.has_gps
                THEN EXCLUDED.centroid_lat
              ELSE clusters.centroid_lat
            END,
            centroid_lng = CASE
              WHEN EXCLUDED.has_gps AND clusters.has_gps
                THEN (clusters.centroid_lng * clusters.submission_count + EXCLUDED.centroid_lng) / (clusters.submission_count + 1)
              WHEN EXCLUDED.has_gps
                THEN EXCLUDED.centroid_lng
              ELSE clusters.centroid_lng
            END,
            has_gps = clusters.has_gps OR EXCLUDED.has_gps,
            total_kg = clusters.total_kg + EXCLUDED.total_kg,
            submission_count = clusters.submission_count + 1,
            ready_for_dispatch = (clusters.total_kg + EXCLUDED.total_kg) >= clusters.target_kg,
            updated_at = EXCLUDED.updated_at
        `,
      ]);

      const insertedRegistrationId = Number(txResults[0]?.[0]?.id ?? 0);

      const smsResult = await startTwilioVerify(phone);
      await logSmsDelivery({
        registrationId: insertedRegistrationId || null,
        publicRef,
        toPhone: phone,
        messageType: 'registration_verify',
        smsRes: smsResult,
      });

      let adminNotified = false;
      const adminPhone = normalizePhoneToE164(readRuntimeSecret('ADMIN_PHONE_NUMBER'), '+91');
      if (smsResult.success && E164_PHONE_REGEX.test(adminPhone) && readRuntimeSecret('TWILIO_PHONE_NUMBER')) {
        const adminAlert = `DCDB Alert: New farmer registration from ${fullName} (${phone}) for ${estimatedKg} kg ${resourceType}.`;
        const adminRes = await dispatchSms(adminPhone, adminAlert);
        adminNotified = adminRes.success;
      }

      const updatedAt = new Date().toISOString();
      await sql`
        UPDATE registrations
        SET sms_status = ${smsResult.status},
            sms_message_id = ${smsResult.messageId},
            sms_error = ${smsResult.error},
            sms_provider = ${smsResult.provider},
            updated_at = ${updatedAt}
        WHERE public_ref = ${publicRef}
      `;

      broadcastLiveRefresh();

      res.status(201).json({
        publicRef,
        maskedPhone: maskPhoneNumber(phone),
        resourceType,
        estimatedKg,
        bioSlurryReturn,
        clusterName,
        status: 'Pending Verification',
        smsStatus: smsResult.status,
        smsProvider: smsResult.provider,
        smsMessageId: smsResult.messageId,
        smsError: smsResult.error,
        adminNotified,
        envCheck: smsResult.envCheck,
      });
    })
  );

  // --- 2. Live SMS Route (Supports publicRef resend, normalized phone resend, or admin status_update) ---
  app.post(
    '/api/send-sms',
    asyncHandler(async (req: Request, res: Response) => {
      const sql = await getDb();
      const publicRef = sanitizeSingleLine(req.body?.publicRef, 64);
      const normalizedPhone = normalizePhoneToE164(req.body?.phone, '+91');
      const type = req.body?.type === 'status_update' ? 'status_update' : 'registration';

      if (type === 'status_update') {
        if (!(await isValidAdminSession(req))) {
          res.status(401).json({ success: false, status: 'Failed', error: 'Admin authorization required.' });
          return;
        }
        const uniqueId = sanitizeSingleLine(req.body?.uniqueId, 20).toUpperCase();
        const rows = await sql`
          SELECT * FROM registrations WHERE unique_id = ${uniqueId} LIMIT 1
        `;
        const row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
        if (!row) {
          res.status(404).json({ success: false, status: 'Failed', error: 'Registration not found.' });
          return;
        }
        const status = sanitizeSingleLine(req.body?.status, 40) || row.status;
        const body = `Digital Cow Dung Bank (${row.uniqueId}): Your biomass status is now "${status}".`;
        const smsRes = await dispatchSms(row.phone, body);
        await logSmsDelivery({
          registrationId: row.id,
          publicRef: row.publicRef,
          toPhone: row.phone,
          messageType: 'status_update',
          smsRes,
        });
        const updatedAt = new Date().toISOString();
        await sql`
          UPDATE registrations
          SET sms_status = ${smsRes.status},
              sms_message_id = ${smsRes.messageId},
              sms_error = ${smsRes.error},
              sms_provider = ${smsRes.provider},
              updated_at = ${updatedAt}
          WHERE id = ${row.id}
        `;
        broadcastLiveRefresh();
        res.json({ ...smsRes, updatedAt });
        return;
      }

      let row: RegistrationRow | undefined;
      if (publicRef) {
        const rows = await sql`
          SELECT * FROM registrations WHERE public_ref = ${publicRef} LIMIT 1
        `;
        row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
      } else if (E164_PHONE_REGEX.test(normalizedPhone)) {
        const rows = await sql`
          SELECT * FROM registrations WHERE phone = ${normalizedPhone} ORDER BY created_at DESC LIMIT 1
        `;
        row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
      } else {
        res.status(400).json({
          success: false,
          status: 'Failed',
          error: 'Provide a registration reference or valid phone number.',
        });
        return;
      }

      if (!row) {
        res.status(404).json({ success: false, status: 'Failed', error: 'Registration not found.' });
        return;
      }

      const smsRes = await startTwilioVerify(row.phone);
      await logSmsDelivery({
        registrationId: row.id,
        publicRef: row.publicRef,
        toPhone: row.phone,
        messageType: 'resend_verify',
        smsRes,
      });
      const updatedAt = new Date().toISOString();

      await sql`
        UPDATE registrations
        SET sms_status = ${smsRes.status},
            sms_message_id = ${smsRes.messageId},
            sms_error = ${smsRes.error},
            sms_provider = ${smsRes.provider},
            updated_at = ${updatedAt}
        WHERE id = ${row.id}
      `;

      broadcastLiveRefresh();

      res.json({
        success: smsRes.success,
        status: smsRes.status,
        provider: smsRes.provider,
        messageId: smsRes.messageId,
        error: smsRes.error,
        maskedPhone: maskPhoneNumber(row.phone),
        envCheck: smsRes.envCheck,
        updatedAt,
      });
    })
  );

  // --- 3. Admin Registrations List (with GPS Clusters & Milk-Run Routes) ---
  app.get(
    '/api/registrations',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const sql = await getDb();
      const [rawRows, rawClusters] = await Promise.all([
        sql`SELECT * FROM registrations ORDER BY created_at DESC LIMIT 500`,
        sql`SELECT * FROM clusters ORDER BY updated_at DESC LIMIT 200`,
      ]);

      const rows = rawRows.map(mapRegistrationRow);
      const clusters = rawClusters.map(mapClusterRow);

      const byCluster = new Map<string, RegistrationRow[]>();
      for (const r of rows) {
        const list = byCluster.get(r.clusterId) || [];
        list.push(r);
        byCluster.set(r.clusterId, list);
      }

      res.json({
        registrations: rows.map(toAdminRegistrationDto),
        clusters: clusters.map((c) => {
          const members = byCluster.get(c.clusterId) || [];
          return {
            clusterId: c.clusterId,
            clusterName: c.clusterName,
            totalKg: c.totalKg,
            targetKg: c.targetKg,
            submissionCount: c.submissionCount,
            readyForDispatch: Boolean(c.readyForDispatch || c.totalKg >= c.targetKg),
            milkRunRoute: buildMilkRunRouteForCluster(c, members),
          };
        }),
      });
    })
  );

  // --- 4A. Admin Verify Specific Registration via Twilio Verify Check ---
  app.post(
    '/api/registrations/:id/verify',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const regId = Number(req.params.id);
      if (!Number.isInteger(regId) || regId <= 0) {
        res.status(400).json({ error: 'Invalid registration ID.' });
        return;
      }

      const sql = await getDb();
      const rows = await sql`
        SELECT * FROM registrations WHERE id = ${regId} LIMIT 1
      `;
      const row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;

      if (!row) {
        res.status(404).json({ error: 'Registration record not found.' });
        return;
      }

      const otpCode = sanitizeSingleLine(
        req.body?.code ?? req.body?.otp ?? req.body?.uniqueId,
        20
      );
      const check = await checkTwilioVerify(row.phone, otpCode);
      if (!check.approved) {
        res.status(400).json({
          verified: false,
          verifyStatus: check.verifyStatus,
          error: check.error,
          envCheck: check.envCheck,
        });
        return;
      }

      const now = new Date().toISOString();
      const nextStatus =
        row.status === 'Pending Verification' || row.status === 'Registered'
          ? 'Verified'
          : row.status;

      const updatedRows = await sql`
        UPDATE registrations
        SET is_verified = TRUE, status = ${nextStatus}, updated_at = ${now}
        WHERE id = ${row.id}
        RETURNING *
      `;

      const updated = mapRegistrationRow(updatedRows[0]);
      broadcastLiveRefresh();

      res.json({
        verified: true,
        verifyStatus: 'approved',
        registration: toAdminRegistrationDto(updated),
      });
    })
  );

  // --- 4B. Admin Verify Lookup (POST /api/admin/verify) ---
  app.post(
    '/api/admin/verify',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const sql = await getDb();
      const regId = Number(req.body?.registrationId);
      const rawPhone = normalizePhoneToE164(req.body?.phone, '+91');
      const otpCode = sanitizeSingleLine(
        req.body?.code ?? req.body?.otp ?? req.body?.uniqueId,
        20
      );

      let row: RegistrationRow | undefined;
      if (Number.isInteger(regId) && regId > 0) {
        const rows = await sql`SELECT * FROM registrations WHERE id = ${regId} LIMIT 1`;
        row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
      } else if (E164_PHONE_REGEX.test(rawPhone)) {
        const rows = await sql`
          SELECT * FROM registrations WHERE phone = ${rawPhone} ORDER BY created_at DESC LIMIT 1
        `;
        row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
      } else {
        res.status(400).json({
          error: 'Select a pending farmer registration or provide their phone number with the 6-digit SMS OTP.',
        });
        return;
      }

      if (!row) {
        res.status(404).json({ error: 'Matching farmer registration not found.' });
        return;
      }

      const check = await checkTwilioVerify(row.phone, otpCode);
      if (!check.approved) {
        res.status(400).json({
          verified: false,
          verifyStatus: check.verifyStatus,
          error: check.error,
          envCheck: check.envCheck,
        });
        return;
      }

      const now = new Date().toISOString();
      const nextStatus =
        row.status === 'Pending Verification' || row.status === 'Registered'
          ? 'Verified'
          : row.status;

      const updatedRows = await sql`
        UPDATE registrations
        SET is_verified = TRUE, status = ${nextStatus}, updated_at = ${now}
        WHERE id = ${row.id}
        RETURNING *
      `;
      const updated = mapRegistrationRow(updatedRows[0]);

      broadcastLiveRefresh();

      res.json({
        verified: true,
        verifyStatus: 'approved',
        registration: toAdminRegistrationDto(updated),
      });
    })
  );

  // --- 5. Admin Update Live Milk-Run / Biogas Status ---
  async function handleUpdateRegistrationStatus(
    row: RegistrationRow | undefined,
    status: string,
    sendSms: boolean,
    res: Response
  ) {
    if (!row) {
      res.status(404).json({ error: 'Registration not found.' });
      return;
    }
    if (!row.isVerified) {
      res.status(400).json({ error: 'Verify the farmer Unique ID before updating collection status.' });
      return;
    }

    let smsStatus = row.smsStatus;
    let smsMessageId = row.smsMessageId;
    let smsError = row.smsError;
    let smsProvider = row.smsProvider;

    if (sendSms) {
      const msg = `Digital Cow Dung Bank (${row.uniqueId}): Your biomass status is now "${status}".`;
      const smsRes = await dispatchSms(row.phone, msg);
      await logSmsDelivery({
        registrationId: row.id,
        publicRef: row.publicRef,
        toPhone: row.phone,
        messageType: 'status_update',
        smsRes,
      });
      smsStatus = smsRes.status;
      smsMessageId = smsRes.messageId;
      smsError = smsRes.error;
      smsProvider = smsRes.provider;
    }

    const sql = await getDb();
    const now = new Date().toISOString();
    const updatedRows = await sql`
      UPDATE registrations
      SET status = ${status},
          sms_status = ${smsStatus},
          sms_message_id = ${smsMessageId},
          sms_error = ${smsError},
          sms_provider = ${smsProvider},
          updated_at = ${now}
      WHERE id = ${row.id}
      RETURNING *
    `;

    const updated = mapRegistrationRow(updatedRows[0]);
    broadcastLiveRefresh();

    res.json({
      registration: toAdminRegistrationDto(updated),
      smsSent: sendSms ? smsStatus === 'Sent' : false,
      smsError: sendSms ? smsError : '',
    });
  }

  app.patch(
    '/api/admin/status',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const uniqueId = sanitizeSingleLine(req.body?.uniqueId, 20).toUpperCase();
      const status = sanitizeSingleLine(req.body?.status, 40);
      const sendSms = Boolean(req.body?.sendSms);

      if (!UNIQUE_ID_REGEX.test(uniqueId)) {
        res.status(400).json({ error: 'Invalid Unique ID.' });
        return;
      }
      if (!VALID_STATUSES.has(status)) {
        res.status(400).json({ error: 'Invalid tracking stage.' });
        return;
      }

      const sql = await getDb();
      const rows = await sql`
        SELECT * FROM registrations WHERE unique_id = ${uniqueId} LIMIT 1
      `;
      const row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;

      await handleUpdateRegistrationStatus(row, status, sendSms, res);
    })
  );

  app.patch(
    '/api/registrations/:id/status',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const regId = Number(req.params.id);
      if (!Number.isInteger(regId) || regId <= 0) {
        res.status(400).json({ error: 'Invalid registration ID.' });
        return;
      }
      const status = sanitizeSingleLine(req.body?.status, 40);
      const sendSms = Boolean(req.body?.sendSms);

      if (!VALID_STATUSES.has(status)) {
        res.status(400).json({ error: 'Invalid tracking stage.' });
        return;
      }

      const sql = await getDb();
      const rows = await sql`
        SELECT * FROM registrations WHERE id = ${regId} LIMIT 1
      `;
      const row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;

      await handleUpdateRegistrationStatus(row, status, sendSms, res);
    })
  );

  // --- 5B. Admin Dispatch Ready Cluster Milk-Run ---
  app.post(
    '/api/admin/clusters/:clusterId/dispatch',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await isValidAdminSession(req))) {
        res.status(401).json({ error: 'Admin authorization required.' });
        return;
      }

      const clusterId = sanitizeSingleLine(req.params.clusterId, 80);
      const sql = await getDb();
      const clusterRows = await sql`
        SELECT * FROM clusters WHERE cluster_id = ${clusterId} LIMIT 1
      `;
      const cluster = clusterRows[0] ? mapClusterRow(clusterRows[0]) : undefined;

      if (!cluster) {
        res.status(404).json({ error: 'Cluster not found.' });
        return;
      }
      if (!cluster.readyForDispatch && cluster.totalKg < cluster.targetKg) {
        res.status(400).json({
          error: `Cluster has ${cluster.totalKg} kg logged; ${cluster.targetKg} kg threshold is required before milk-run dispatch.`,
        });
        return;
      }

      const now = new Date().toISOString();
      const updatedRows = await sql`
        UPDATE registrations
        SET status = 'Scheduled for Milk-Run', updated_at = ${now}
        WHERE cluster_id = ${clusterId}
          AND is_verified = TRUE
          AND status IN ('Verified', 'Pending Verification', 'Registered')
        RETURNING id
      `;

      broadcastLiveRefresh();
      res.json({
        dispatched: true,
        clusterId,
        updatedStops: updatedRows.length,
      });
    })
  );

  // --- 6. Farmer Live Tracking Lookup (GET /api/registrations/track & GET /api/track) ---
  const handleTrackLookup = asyncHandler(async (req: Request, res: Response) => {
    const sql = await getDb();
    const uniqueId = sanitizeSingleLine(req.query.uniqueId, 20).toUpperCase();
    const rawPhone = sanitizeSingleLine(req.query.phone, 24);
    const phone = normalizePhoneToE164(rawPhone, '+91');
    const publicRef = sanitizeSingleLine(req.query.publicRef, 64);
    const ownerUid = sanitizeSingleLine(req.query.ownerUid, 128);

    if (ownerUid) {
      const rawRows = await sql`
        SELECT * FROM registrations WHERE owner_uid = ${ownerUid} ORDER BY created_at DESC LIMIT 10
      `;
      const rows = rawRows.map(mapRegistrationRow);
      res.json({
        batches: rows.map((r) => ({
          publicRef: r.publicRef,
          resourceType: r.resourceType,
          estimatedKg: r.estimatedKg,
          status: r.status,
          isVerified: Boolean(r.isVerified),
          createdAt: r.createdAt,
        })),
      });
      return;
    }

    let row: RegistrationRow | undefined;
    if (uniqueId) {
      if (!UNIQUE_ID_REGEX.test(uniqueId)) {
        res.status(400).json({ error: 'Enter a valid Unique ID in DCDB-XXXXXX format.' });
        return;
      }
      const rows = await sql`
        SELECT * FROM registrations WHERE unique_id = ${uniqueId} LIMIT 1
      `;
      row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
    } else if (rawPhone) {
      if (!E164_PHONE_REGEX.test(phone)) {
        res.status(400).json({ error: 'Enter a valid registered phone number.' });
        return;
      }
      const rows = await sql`
        SELECT * FROM registrations WHERE phone = ${phone} ORDER BY created_at DESC LIMIT 1
      `;
      row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
    } else if (publicRef) {
      const rows = await sql`
        SELECT * FROM registrations WHERE public_ref = ${publicRef} LIMIT 1
      `;
      row = rows[0] ? mapRegistrationRow(rows[0]) : undefined;
    } else {
      res.status(400).json({ error: 'Provide a Phone Number or Unique ID to track.' });
      return;
    }

    if (!row) {
      res.status(404).json({ error: 'No matching biomass registration found.' });
      return;
    }

    const clusterRows = await sql`
      SELECT * FROM clusters WHERE cluster_id = ${row.clusterId} LIMIT 1
    `;
    const cluster = clusterRows[0] ? mapClusterRow(clusterRows[0]) : undefined;

    res.json({
      tracking: {
        publicRef: row.publicRef,
        maskedPhone: maskPhoneNumber(row.phone),
        resourceType: row.resourceType,
        estimatedKg: row.estimatedKg,
        bioSlurryReturn: Boolean(row.bioSlurryReturn),
        status: row.status,
        isVerified: Boolean(row.isVerified),
        smsStatus: row.smsStatus,
        clusterId: row.clusterId,
        clusterName: row.clusterName,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      cluster: cluster
        ? {
            clusterId: cluster.clusterId,
            clusterName: cluster.clusterName,
            totalKg: cluster.totalKg,
            targetKg: cluster.targetKg,
            submissionCount: cluster.submissionCount,
            readyForDispatch: Boolean(cluster.readyForDispatch || cluster.totalKg >= cluster.targetKg),
          }
        : null,
    });
  });

  app.get('/api/registrations/track', handleTrackLookup);
  app.get('/api/track', handleTrackLookup);

  // --- JSON Error Middleware ---
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseConfigError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Unexpected internal server error.';
    console.error('[API Error]', err);
    res.status(500).json({ error: sanitizeSingleLine(message, 300) });
  });

  return app;
}

export const app = createApp();
export default app;
