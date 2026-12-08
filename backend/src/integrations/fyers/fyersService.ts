/**
 * Fyers API v3 Market & Historical Data Integration Service
 *
 * Strictly server-side integration using canonical environment variables:
 * - FYERS_APP_ID (e.g. XXXXXXXXXX-100)
 * - FYERS_SECRET_KEY
 * - FYERS_ACCESS_TOKEN (or daily OAuth session stored in data/fyers_session.json)
 * - FYERS_REDIRECT_URI (e.g. https://trade.fyers.in/api-login/redirect-uri/index.html or /api/fyers/callback)
 *
 * Daily Token Lifecycle:
 * - Fyers access tokens expire every day at 06:30 AM IST.
 * - Supports generate-authcode URL creation, smart auth_code extraction from redirect URLs,
 *   SHA-256 validate-authcode exchange, and local server persistence across restarts.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Candle, StrategyOptionLeg } from '../types/trading';
import { getDataFilePath, getProjectRootDirectory } from './dataDirectory';
import {
  INSTRUMENT_REGISTRY,
  FYERS_SYMBOL_MAP,
  LOT_SIZES,
  STRIKE_STEPS,
} from './calculations';
import {
  ValidTimeframe,
  formatRealCandleTime,
  normalizeTimeframe,
} from './realMarketDataEngine';
import { isFyersAuthFailureResponse } from './fyersTokenGuard';
import {
  getFnoDailyApiUsage,
  readFnoExpiredContracts,
  readFnoExpiryDates,
  readFnoOptionSeries,
  reserveFnoDailyApiRequest,
  writeFnoExpiredContracts,
  writeFnoExpiryDates,
  writeFnoOptionSeries,
} from './fnoTimeSeriesStore';

export { FYERS_SYMBOL_MAP };

export interface FyersConfig {
  appId: string;
  secretKey: string;
  accessToken: string;
  redirectUri: string;
  authBaseUrl: string;
  dataBaseUrl: string;
}

export interface FyersSessionRecord {
  accessToken: string;
  appId: string;
  generatedAtIso: string;
  expiresAtIso: string;
}

export interface FyersQuote {
  symbol: string;
  fyersSymbol: string;
  name: string;
  segment: 'EQUITY' | 'FNO';
  lastPrice: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  open: number;
  prevClose: number;
  volume: string;
  lotSize?: number;
  strikeStep?: number;
  timestamp: string;
  source: 'fyers-api-v3';
}

export interface FyersDateChunk {
  rangeFromSec: number;
  rangeToSec: number;
}

const fyersSessionFile = () => getDataFilePath('fyers_session.json');
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
// Standard data access is also capped at 50 requests/minute. Keep this process
// below that rolling limit (46/minute), with some headroom for clock jitter.
const FYERS_DATA_REQUEST_INTERVAL_MS = 1_300;
const FYERS_RATE_LIMIT_COOLDOWN_MS = 60_000;
const FYERS_EXPIRED_HISTORY_QUOTA_KEY = 'fyers-expired-fno-intraday';
let fyersDataRequestQueue: Promise<void> = Promise.resolve();
let nextFyersDataRequestAt = 0;
const fyersExpiredMetadataInFlight = new Map<string, Promise<any>>();
const fyersExpiredMetadataCache = new Map<string, any>();

let runtimeSession: FyersSessionRecord | null = null;
let sessionLoadedFromDisk = false;

function throwIfFyersRequestCancelled(cancelled?: () => boolean) {
  if (cancelled?.()) throw new Error('Fyers history task cancelled.');
}

async function fyersDataFetch(input: string | URL, init?: RequestInit, cancelled?: () => boolean): Promise<Response> {
  const scheduled = fyersDataRequestQueue.then(async () => {
    throwIfFyersRequestCancelled(cancelled);
    if (isFyersExpiredHistoryRequest(input)) await reserveFyersExpiredHistoryQuota(cancelled);
    throwIfFyersRequestCancelled(cancelled);
    while (Date.now() < nextFyersDataRequestAt) {
      await new Promise((resolve) => setTimeout(resolve, nextFyersDataRequestAt - Date.now()));
    }
    nextFyersDataRequestAt = Date.now() + FYERS_DATA_REQUEST_INTERVAL_MS;
  });
  // Keep the queue alive if a scheduler step is ever rejected.
  fyersDataRequestQueue = scheduled.catch(() => undefined);
  await scheduled;
  const response = await fetch(input, init);
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get('retry-after'));
    const cooldown = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.max(FYERS_RATE_LIMIT_COOLDOWN_MS, retryAfter * 1000)
      : FYERS_RATE_LIMIT_COOLDOWN_MS;
    nextFyersDataRequestAt = Math.max(nextFyersDataRequestAt, Date.now() + cooldown);
  }
  return response;
}

function istDateKey(epochMs = Date.now()): string {
  return new Date(epochMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function nextIstMidnightEpoch(epochMs = Date.now()): number {
  const istNow = new Date(epochMs + IST_OFFSET_MS);
  const midnightIstAsUtc = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1);
  return midnightIstAsUtc - IST_OFFSET_MS;
}

function fyersExpiredDailyLimit(): number {
  const raw = process.env.FYERS_EXPIRED_FNO_DAILY_LIMIT ?? readServerEnvFallback('FYERS_EXPIRED_FNO_DAILY_LIMIT');
  if (raw === undefined || raw.trim() === '') return 10; // conservative default: FYERS Standard expired-intraday allowance
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 10;
}

function isFyersExpiredHistoryRequest(input: string | URL): boolean {
  try {
    const url = input instanceof URL ? input : new URL(String(input));
    return url.pathname.endsWith('/history/fno/expired/historical-data');
  } catch { return false; }
}

export function reserveFyersExpiredHistoryQuotaRequest(epochMs = Date.now()) {
  const limit = fyersExpiredDailyLimit();
  if (limit <= 0) return {allowed:true,used:0,remaining:Number.POSITIVE_INFINITY};
  const usageDate = istDateKey(epochMs);
  const reservation = reserveFnoDailyApiRequest(FYERS_EXPIRED_HISTORY_QUOTA_KEY, usageDate, limit);
  if (!reservation.allowed) {
    const retryAt = new Date(nextIstMidnightEpoch(epochMs)).toLocaleString('en-IN', {timeZone:'Asia/Kolkata',hour12:false});
    throw new Error(`FYERS expired-history daily request limit reached (${reservation.used}/${limit}); resume after ${retryAt} IST.`);
  }
  return reservation;
}

function reserveFyersExpiredHistoryQuota(cancelled?: () => boolean): void {
  throwIfFyersRequestCancelled(cancelled);
  reserveFyersExpiredHistoryQuotaRequest();
}

/** Local account-plan quota status. The configured limit defaults to FYERS Standard's 10 expired intraday requests/day. */
export function getFyersExpiredFnoQuotaStatus(epochMs = Date.now()) {
  const limit = fyersExpiredDailyLimit();
  const date = istDateKey(epochMs);
  const used = limit > 0 ? getFnoDailyApiUsage(FYERS_EXPIRED_HISTORY_QUOTA_KEY, date) : 0;
  return { limit:limit || null, used, remaining:limit > 0 ? Math.max(0,limit-used) : null,
    usageDate:date, resetAt:new Date(nextIstMidnightEpoch(epochMs)).toISOString(),
    source:'Local request counter; provider-side calls from outside this app are not included.' };
}

function isPlaceholderValue(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || trimmed.startsWith('your_') || trimmed.startsWith('MY_');
}

/**
 * Reads a key from .env / .env.example on server disk ONLY if process.env lacks a non-placeholder value
 */
function readServerEnvFallback(key: string): string {
  const candidates = [
    path.join(getProjectRootDirectory(), '.env'),
    path.join(getProjectRootDirectory(), '.env.example'),
  ];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf-8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const k = trimmed.slice(0, eqIdx).trim();
        if (k !== key) continue;
        let v = trimmed.slice(eqIdx + 1).trim();
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        ) {
          v = v.slice(1, -1).trim();
        }
        if (!isPlaceholderValue(v)) return v;
      }
    } catch {
      // ignore read errors
    }
  }
  return '';
}

function resolveEnvValue(key: string): string {
  const direct = (process.env[key] || '').trim();
  if (!isPlaceholderValue(direct)) return direct;
  return readServerEnvFallback(key);
}

/**
 * Computes the next 06:30 AM IST expiry timestamp after generatedAtMs.
 * 06:30 AM IST equals 01:00 AM UTC.
 */
export function computeNextFyersExpiryIst(generatedAtMs: number = Date.now()): Date {
  const istNow = new Date(generatedAtMs + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();

  // 06:30 AM IST in UTC epoch ms
  let expiryMs = Date.UTC(year, month, day, 6, 30, 0, 0) - IST_OFFSET_MS;
  if (generatedAtMs >= expiryMs) {
    expiryMs += 24 * 60 * 60 * 1000;
  }
  return new Date(expiryMs);
}

export function formatIstDateTime(isoOrMs: string | number): string {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return (
    d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST'
  );
}

export function isFyersTokenExpired(
  session: Pick<FyersSessionRecord, 'expiresAtIso'> | null,
  nowMs: number = Date.now()
): boolean {
  if (!session?.expiresAtIso) return false;
  const expMs = new Date(session.expiresAtIso).getTime();
  if (!Number.isFinite(expMs)) return false;
  return nowMs >= expMs;
}

function loadSessionFromDisk(): FyersSessionRecord | null {
  if (sessionLoadedFromDisk) return runtimeSession;
  sessionLoadedFromDisk = true;
  try {
    const filePath=fyersSessionFile();
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as FyersSessionRecord;
    if (parsed && parsed.accessToken) {
      runtimeSession = parsed;
      return runtimeSession;
    }
  } catch {
    // ignore corrupted session file
  }
  return null;
}

function saveSessionToDisk(record: FyersSessionRecord): void {
  try {
    fs.writeFileSync(fyersSessionFile(), JSON.stringify(record, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Could not persist Fyers daily session:', err);
  }
}

/**
 * Saves a fresh daily access token in server runtime memory and on local server disk
 */
export function setFyersRuntimeAccessToken(token: string, appIdOverride?: string): FyersSessionRecord | null {
  const clean = (token || '').trim();
  if (!clean) return null;
  const nowMs = Date.now();
  const appId = appIdOverride || resolveEnvValue('FYERS_APP_ID');
  const record: FyersSessionRecord = {
    accessToken: clean,
    appId,
    generatedAtIso: new Date(nowMs).toISOString(),
    expiresAtIso: computeNextFyersExpiryIst(nowMs).toISOString(),
  };
  runtimeSession = record;
  sessionLoadedFromDisk = true;
  process.env.FYERS_ACCESS_TOKEN = clean;
  saveSessionToDisk(record);
  return record;
}

export function clearFyersRuntimeSession(): void {
  runtimeSession = null;
  sessionLoadedFromDisk = true;
  delete process.env.FYERS_ACCESS_TOKEN;
  try {
    if (fs.existsSync(fyersSessionFile())) {
      fs.unlinkSync(fyersSessionFile());
    }
  } catch {
    // ignore unlink error
  }
}

/**
 * Extracts Fyers auth_code from either:
 * 1. Full Fyers redirect URL (e.g. https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=eyJ...&state=...)
 * 2. Query string containing auth_code=...
 * 3. Raw auth_code JWT string
 */
export function extractFyersAuthCode(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';

  if (trimmed.includes('auth_code=') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const normalizedUrl = trimmed.startsWith('http')
        ? trimmed
        : `https://dummy.local/${trimmed.startsWith('?') ? trimmed : `?${trimmed}`}`;
      const url = new URL(normalizedUrl);
      const authCode = url.searchParams.get('auth_code');
      if (authCode) return authCode.trim();
      const code = url.searchParams.get('code');
      if (code && code !== '200') return code.trim();
    } catch {
      const match = trimmed.match(/auth_code=([^&\s]+)/i);
      if (match?.[1]) return decodeURIComponent(match[1]).trim();
    }
  }

  return trimmed;
}

/**
 * Resolves Fyers API v3 configuration from process.env, daily runtime session, or server env fallback
 */
export function getFyersConfig(): FyersConfig {
  const appId = resolveEnvValue('FYERS_APP_ID');
  const secretKey = resolveEnvValue('FYERS_SECRET_KEY');

  const envToken = (process.env.FYERS_ACCESS_TOKEN || '').trim();
  const diskSession = loadSessionFromDisk();
  const activeDiskToken =
    diskSession &&
    diskSession.accessToken &&
    (!diskSession.appId || !appId || diskSession.appId === appId) &&
    !isFyersTokenExpired(diskSession)
      ? diskSession.accessToken
      : '';

  const accessToken =
    (!isPlaceholderValue(envToken) ? envToken : '') ||
    activeDiskToken ||
    readServerEnvFallback('FYERS_ACCESS_TOKEN');

  const appBase = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  const redirectUri =
    resolveEnvValue('FYERS_REDIRECT_URI') || `${appBase}/api/fyers/callback`;

  return {
    appId,
    secretKey,
    accessToken,
    redirectUri,
    authBaseUrl: 'https://api-t1.fyers.in/api/v3',
    dataBaseUrl: 'https://api-t1.fyers.in/data',
  };
}

/**
 * Checks whether Fyers API credentials are non-empty, not placeholders, and not expired
 */
export function isFyersConfigured(): boolean {
  const cfg = getFyersConfig();
  const hasAppId = !isPlaceholderValue(cfg.appId);
  const hasToken = !isPlaceholderValue(cfg.accessToken);
  if (!hasAppId || !hasToken) return false;

  const session = loadSessionFromDisk();
  if (session && session.accessToken === cfg.accessToken && isFyersTokenExpired(session)) {
    return false;
  }
  return true;
}

/**
 * Builds Fyers API v3 Authorization header: "<app_id>:<access_token>"
 */
export function getFyersAuthHeader(): string {
  const cfg = getFyersConfig();
  return `${cfg.appId}:${cfg.accessToken}`;
}

/**
 * Computes SHA-256 appIdHash required by Fyers /validate-authcode
 */
export function computeFyersAppIdHash(appId: string, secretKey: string): string {
  return crypto.createHash('sha256').update(`${appId}:${secretKey}`).digest('hex');
}

/**
 * Generates Fyers v3 OAuth login URL so the user can authorize and refresh FYERS_ACCESS_TOKEN daily
 */
export function buildFyersAuthUrl(state: string = 'algotrade_in'): string | null {
  const cfg = getFyersConfig();
  if (isPlaceholderValue(cfg.appId)) return null;

  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    state,
  });

  return `${cfg.authBaseUrl}/generate-authcode?${params.toString()}`;
}

/**
 * Returns masked Fyers credential summary & daily token lifecycle status for UI diagnostics (never leaks raw secrets)
 */
export function getFyersSummary() {
  const cfg = getFyersConfig();
  const configured = isFyersConfigured();
  const hasAppId = !isPlaceholderValue(cfg.appId);
  const hasSecret = !isPlaceholderValue(cfg.secretKey);
  const oauthReady = Boolean(hasAppId && hasSecret);
  const authUrl = buildFyersAuthUrl();
  const session = loadSessionFromDisk();
  const sessionMatchesToken = Boolean(session && session.accessToken === cfg.accessToken);
  const expired = Boolean(session && isFyersTokenExpired(session) && !configured);

  const mask = (str?: string) => {
    if (!str || str.length < 6 || isPlaceholderValue(str)) return 'Not Configured';
    return `${str.slice(0, 4)}••••${str.slice(-3)}`;
  };

  let sourceType = 'Unconfigured (Awaiting FYERS_APP_ID & FYERS_ACCESS_TOKEN)';
  if (configured) {
    sourceType = 'Fyers API v3 Data & History (Active)';
  } else if (expired) {
    sourceType = 'Daily Token Expired at 06:30 AM IST — Re-login Required';
  } else if (oauthReady) {
    sourceType = 'OAuth Ready — Generate Daily Access Token';
  }

  return {
    configured,
    appId: mask(cfg.appId),
    accessToken: mask(cfg.accessToken),
    secretConfigured: hasSecret,
    oauthReady,
    authUrl,
    tokenExpired: expired,
    tokenGeneratedAt: sessionMatchesToken ? session?.generatedAtIso : null,
    tokenExpiresAt: sessionMatchesToken ? session?.expiresAtIso : null,
    tokenExpiresAtIst: sessionMatchesToken && session?.expiresAtIso
      ? formatIstDateTime(session.expiresAtIso)
      : '06:30 AM IST Daily',
    redirectUri: cfg.redirectUri,
    authBaseUrl: cfg.authBaseUrl,
    dataBaseUrl: cfg.dataBaseUrl,
    sourceType,
  };
}

/**
 * Maps canonical app symbol (e.g. NIFTY, BANKNIFTY, RELIANCE) to Fyers API v3 symbol
 */
export function resolveFyersSymbol(symbol: string): string {
  const clean = (symbol || 'NIFTY').trim().toUpperCase();
  // FYERS derivative contracts end in CE/PE/FUT without a hyphen (e.g.
  // NSE:NIFTY26N1723800CE). Keep API-returned contract symbols verbatim;
  // otherwise they are incorrectly rewritten as NSE:NSE:<contract>-EQ.
  if (clean.includes(':') && (/(?:CE|PE|FUT)$/.test(clean) || /-(INDEX|EQ|FUT)$/.test(clean))) {
    return clean;
  }
  if (FYERS_SYMBOL_MAP[clean]) {
    return FYERS_SYMBOL_MAP[clean];
  }
  if (clean === 'NIFTY50' || clean === 'NIFTY 50' || clean === '^NSEI') return 'NSE:NIFTY50-INDEX';
  if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK' || clean === '^NSEBANK') return 'NSE:NIFTYBANK-INDEX';
  if (clean === 'FINNIFTY' || clean === 'NIFTY_FIN_SERVICE') return 'NSE:FINNIFTY-INDEX';
  if (clean === 'MIDCPNIFTY' || clean === 'NIFTY_MID_SELECT') return 'NSE:MIDCPNIFTY-INDEX';
  if (clean === 'SENSEX' || clean === '^BSESN') return 'BSE:SENSEX-INDEX';
  return `NSE:${clean.replace(/\.NS$/, '')}-EQ`;
}

/**
 * Maps Fyers API symbol back to canonical app symbol
 */
export function mapFyersSymbolToCanonical(fyersSym: string): string {
  const upper = (fyersSym || '').toUpperCase();
  for (const [key, val] of Object.entries(FYERS_SYMBOL_MAP)) {
    if (val.toUpperCase() === upper) return key;
  }
  if (upper === 'NSE:MIDCPNIFTY-INDEX') return 'MIDCPNIFTY';
  return upper.replace(/^NSE:/, '').replace(/^BSE:/, '').replace(/-(INDEX|EQ|FUT)$/, '');
}

/**
 * Maps app timeframe ('1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w') to Fyers resolution code
 */
export function mapTimeframeToFyersResolution(interval: ValidTimeframe | string): string {
  const norm = normalizeTimeframe(interval);
  switch (norm) {
    case '1m':
      return '1';
    case '5m':
      return '5';
    case '15m':
      return '15';
    case '30m':
      return '30';
    case '1h':
      return '60';
    case '4h':
      return '240';
    case '1w':
      return 'W';
    case '1d':
    default:
      return 'D';
  }
}

/**
 * Converts requested range into bounded sequential Fyers API v3 epoch chunks:
 * - Intraday ('1'..'240'): max ~90 days per request (Fyers cap is 100 days)
 * - Daily / Weekly ('D', 'W'): max ~360 days per request (Fyers cap is 366 days)
 */
export function buildFyersDateChunks(
  range: string,
  interval: ValidTimeframe | string,
  nowMs: number = Date.now()
): FyersDateChunk[] {
  const resolution = mapTimeframeToFyersResolution(interval);
  const isDailyOrWeekly = resolution === 'D' || resolution === '1W';
  const maxChunkDays = isDailyOrWeekly ? 360 : 90;

  let totalDays = 365;
  switch ((range || '1y').toLowerCase()) {
    case '5y':
      totalDays = 1825;
      break;
    case '3y':
      totalDays = 1095;
      break;
    case '2y':
      totalDays = 730;
      break;
    case '1y':
      totalDays = 365;
      break;
    case '6mo':
      totalDays = 182;
      break;
    case '3mo':
      totalDays = 92;
      break;
    case '2mo':
      totalDays = 60;
      break;
    case '1mo':
      totalDays = 31;
      break;
    case '1wk':
    case '5d':
      totalDays = 7;
      break;
    case '1d':
      totalDays = 2;
      break;
    default:
      totalDays = 365;
  }

  const endSec = Math.floor(nowMs / 1000);
  const startSec = endSec - totalDays * 86400;
  const chunkSec = maxChunkDays * 86400;

  const chunks: FyersDateChunk[] = [];
  let cursor = startSec;
  while (cursor < endSec) {
    const chunkEnd = Math.min(endSec, cursor + chunkSec);
    chunks.push({
      rangeFromSec: cursor,
      rangeToSec: chunkEnd,
    });
    cursor = chunkEnd + 1;
  }

  return chunks;
}

/**
 * Parses Fyers v3 historical `candles` array: [[epochSec, open, high, low, close, volume], ...]
 */
export function parseFyersCandlesResponse(
  rawCandles: unknown,
  interval: ValidTimeframe | string
): Candle[] {
  if (!Array.isArray(rawCandles)) return [];
  const normInterval = normalizeTimeframe(interval);
  const parsed: Candle[] = [];

  for (const row of rawCandles) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const epochSec = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);

    if (
      !Number.isFinite(epochSec) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close)
    ) {
      continue;
    }

    const tsMs = epochSec > 1e12 ? epochSec : epochSec * 1000;
    parsed.push({
      time: formatRealCandleTime(new Date(tsMs), normInterval),
      timestamp: tsMs,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number.isFinite(volume) ? Math.max(0, Math.round(volume)) : 0,
    });
  }

  // Deduplicate by timestamp & sort chronologically
  const byTs = new Map<number, Candle>();
  for (const c of parsed) {
    byTs.set(c.timestamp, c);
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Exchanges Fyers OAuth auth_code (or full redirect URL) for a live daily access_token
 */
export async function exchangeFyersAuthCode(authCodeOrUrl: string): Promise<{
  success: boolean;
  accessToken?: string;
  expiresAtIst?: string;
  message: string;
}> {
  const cfg = getFyersConfig();
  if (isPlaceholderValue(cfg.appId) || isPlaceholderValue(cfg.secretKey)) {
    return {
      success: false,
      message: 'FYERS_APP_ID and FYERS_SECRET_KEY must be configured on the server to exchange auth_code.',
    };
  }

  const authCode = extractFyersAuthCode(authCodeOrUrl);
  if (!authCode) {
    return {
      success: false,
      message: 'No valid auth_code found. Paste either the Fyers redirect URL or raw auth_code.',
    };
  }

  try {
    const appIdHash = computeFyersAppIdHash(cfg.appId, cfg.secretKey);
    const res = await fetch(`${cfg.authBaseUrl}/validate-authcode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      }),
    });

    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.s === 'ok' && data?.access_token) {
      const saved = setFyersRuntimeAccessToken(data.access_token, cfg.appId);
      const expiresAtIst = saved ? formatIstDateTime(saved.expiresAtIso) : 'Next 06:30 AM IST';
      return {
        success: true,
        accessToken: data.access_token,
        expiresAtIst,
        message: `Fyers daily access token activated (valid until ${expiresAtIst}).`,
      };
    }

    return {
      success: false,
      message: data?.message || `Fyers token exchange returned HTTP ${res.status}`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Fyers auth_code exchange failed: ${err?.message || 'Network error'}`,
    };
  }
}

/**
 * Verifies Fyers API v3 session & connectivity via /api/v3/profile
 */
export async function testFyersHandshake(): Promise<{
  success: boolean;
  latencyMs: number;
  message: string;
  statusCode?: number;
  tokenInvalid?: boolean;
  profileName?: string;
}> {
  const cfg = getFyersConfig();
  const t0 = performance.now();

  if (!isFyersConfigured()) {
    return {
      success: false,
      latencyMs: 0,
      tokenInvalid: true,
      message:
        'Daily Fyers access token is missing or expired (06:30 AM IST reset). Generate today’s auth_code to activate.',
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);

    const res = await fetch(`${cfg.authBaseUrl}/profile`, {
      method: 'GET',
      headers: {
        Authorization: getFyersAuthHeader(),
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);
    const latencyMs = Math.round(performance.now() - t0);
    const body: any = await res.json().catch(() => null);

    if (res.ok && body?.s === 'ok') {
      const profileName = body?.data?.name || body?.data?.fy_id || 'Fyers Trader';
      return {
        success: true,
        latencyMs,
        statusCode: res.status,
        tokenInvalid: false,
        profileName,
        message: `Connected to Fyers API v3 (${profileName}) in ${latencyMs}ms. Data & History endpoints ready.`,
      };
    }

    const tokenInvalid = isFyersAuthFailureResponse(res.status, Number(body?.code), body?.message);
    if (tokenInvalid) {
      clearFyersRuntimeSession();
    }

    return {
      success: false,
      latencyMs,
      statusCode: res.status,
      tokenInvalid,
      message:
        body?.message ||
        `Fyers API responded HTTP ${res.status}. Regenerate daily Fyers access token if expired.`,
    };
  } catch (err: any) {
    const latencyMs = Math.round(performance.now() - t0);
    return {
      success: false,
      latencyMs,
      message: `Failed to connect to Fyers API v3: ${err?.message || 'Network timeout'}`,
    };
  }
}

/**
 * Fetches Live Quotes from Fyers API v3 (/data/quotes)
 */
export async function fetchFyersQuotes(): Promise<FyersQuote[] | null> {
  if (!isFyersConfigured()) return null;

  const cfg = getFyersConfig();
  const symbolKeys = Object.keys(INSTRUMENT_REGISTRY);
  const fyersSymbols = symbolKeys.map((k) => resolveFyersSymbol(k)).join(',');

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    const url = `${cfg.dataBaseUrl}/quotes?symbols=${encodeURIComponent(fyersSymbols)}`;

    const res = await fyersDataFetch(url, {
      method: 'GET',
      headers: {
        Authorization: getFyersAuthHeader(),
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return null;
    const data: any = await res.json().catch(() => null);
    if (data?.s !== 'ok' || !Array.isArray(data?.d)) return null;

    const quotes: FyersQuote[] = [];
    for (const entry of data.d) {
      if (entry?.s !== 'ok' || !entry?.v) continue;
      const v = entry.v;
      const fyersSym = entry.n || '';
      const symKey = mapFyersSymbolToCanonical(fyersSym);
      const meta = INSTRUMENT_REGISTRY[symKey];

      const ltp = Number(v.lp ?? 0);
      if (!Number.isFinite(ltp) || ltp <= 0) continue;

      const prevClose = Number(v.prev_close_price ?? ltp);
      const change = Number((v.ch ?? ltp - prevClose).toFixed(2));
      const changePercent = Number((v.chp ?? ((change / (prevClose || 1)) * 100)).toFixed(2));
      const volNum = Number(v.volume ?? 0);

      quotes.push({
        symbol: symKey,
        fyersSymbol: fyersSym,
        name: meta?.name || v.short_name || symKey,
        segment: meta?.segment || (symKey.includes('NIFTY') || symKey === 'SENSEX' ? 'FNO' : 'EQUITY'),
        lastPrice: Number(ltp.toFixed(2)),
        change,
        changePercent,
        high: Number((v.high_price ?? ltp).toFixed(2)),
        low: Number((v.low_price ?? ltp).toFixed(2)),
        open: Number((v.open_price ?? ltp).toFixed(2)),
        prevClose: Number(prevClose.toFixed(2)),
        volume: volNum > 0 ? `${(volNum / 1000000).toFixed(1)}M` : meta?.seedVolume || '1.5M',
        lotSize: LOT_SIZES[symKey],
        strikeStep: STRIKE_STEPS[symKey],
        timestamp: new Date().toISOString(),
        source: 'fyers-api-v3',
      });
    }

    return quotes.length > 0 ? quotes : null;
  } catch (err) {
    console.warn('Fyers quotes fetch warning:', err);
    return null;
  }
}

/**
 * Fetches multi-year or intraday historical OHLCV candles from Fyers API v3 (/data/history)
 * Automatically chunks date ranges to respect Fyers per-request window caps.
 */
export async function fetchFyersHistoricalCandles(
  symbol: string,
  range: string = '1y',
  interval: ValidTimeframe | string = '1d',
  dateRange?: { from: string; to: string },
  signal?: AbortSignal,
): Promise<Candle[] | null> {
  if (!isFyersConfigured()) return null;

  const cfg = getFyersConfig();
  const fyersSymbol = resolveFyersSymbol(symbol);
  const normInterval = normalizeTimeframe(interval);
  const resolution = mapTimeframeToFyersResolution(normInterval);
  const chunks = dateRange
    ? buildFyersDateChunksForRange(dateRange.from, dateRange.to, normInterval)
    : buildFyersDateChunks(range, normInterval);

  const allCandles: Candle[] = [];

  for (const chunk of chunks) {
    try {
      if (signal?.aborted) throw new Error('Fyers history task cancelled.');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const abortFromCaller = () => controller.abort();
      signal?.addEventListener('abort', abortFromCaller, { once: true });
      const params = new URLSearchParams({
        symbol: fyersSymbol,
        resolution,
        date_format: '0',
        range_from: String(chunk.rangeFromSec),
        range_to: String(chunk.rangeToSec),
        cont_flag: '1',
      });

      const url = `${cfg.dataBaseUrl}/history?${params.toString()}`;
      let res: Response;
      try {
        res = await fyersDataFetch(url, {
          method: 'GET',
          headers: {
            Authorization: getFyersAuthHeader(),
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abortFromCaller);
      }

      if (!res.ok) {
        const responseText = await res.text().catch(() => '');
        throw new Error(`Fyers history request failed (${res.status}) for ${fyersSymbol} ${resolution}: ${responseText || res.statusText}`);
      }
      const body: any = await res.json().catch(() => null);
      if (body?.s === 'ok' && Array.isArray(body?.candles)) {
        const parsed = parseFyersCandlesResponse(body.candles, normInterval);
        allCandles.push(...parsed);
      } else {
        const detail = typeof body?.message === 'string'
          ? body.message
          : body?.message?.message || JSON.stringify(body || 'Empty response');
        throw new Error(`Fyers returned no valid candle payload for ${fyersSymbol} ${resolution}${body?.code !== undefined ? ` (code ${body.code})` : ''}: ${detail}`);
      }
    } catch (err) {
      if (signal?.aborted) throw new Error('Fyers history task cancelled.');
      console.warn(`Fyers history chunk error (${fyersSymbol} ${resolution}):`, err);
      throw err;
    }
  }

  if (allCandles.length === 0) return null;

  // Deduplicate across chunk boundaries & sort chronologically
  const byTs = new Map<number, Candle>();
  for (const c of allCandles) {
    byTs.set(c.timestamp, c);
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/** Build bounded FYERS requests for the exact selected dates instead of a rolling lookback. */
function buildFyersDateChunksForRange(
  rangeFrom: string,
  rangeTo: string,
  interval: ValidTimeframe | string
): FyersDateChunk[] {
  const fromMs = Date.parse(`${rangeFrom}T00:00:00Z`);
  const toMs = Date.parse(`${rangeTo}T23:59:59Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rangeFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(rangeTo) || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
    throw new Error('Invalid selected historical date range.');
  }
  const resolution = mapTimeframeToFyersResolution(interval);
  const maxChunkDays = resolution === 'D' || resolution === '1D' || resolution === '1W' ? 360 : 90;
  const chunks: FyersDateChunk[] = [];
  let cursor = Math.floor(fromMs / 1000);
  const end = Math.floor(toMs / 1000);
  const chunkSeconds = maxChunkDays * 86400;
  while (cursor <= end) {
    const chunkEnd = Math.min(end, cursor + chunkSeconds - 1);
    chunks.push({ rangeFromSec: cursor, rangeToSec: chunkEnd });
    cursor = chunkEnd + 1;
  }
  return chunks;
}

/** FYERS expired F&O history; contract symbols must come verbatim from its expired-contracts endpoint. */
export async function fetchFyersExpiredFnoCandles(
  contractSymbol: string,
  rangeFrom: string,
  rangeTo: string,
  interval: ValidTimeframe | string,
  cancelled?: () => boolean,
): Promise<Candle[]> {
  throwIfFyersRequestCancelled(cancelled);
  const symbol = (contractSymbol || '').trim().toUpperCase();
  if (!/^(NSE|BSE|MCX):[A-Z0-9.]+(CE|PE|FUT)$/.test(symbol)) {
    throw new Error('Invalid Fyers derivative contract symbol. Use the exact symbol returned by FYERS.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rangeFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(rangeTo) || rangeTo < rangeFrom) {
    throw new Error('Invalid date range for Fyers expired F&O history.');
  }
  const cached = readFnoOptionSeries(symbol, normalizeTimeframe(interval), rangeFrom, rangeTo);
  if (cached.covered) return cached.candles;
  if (!isFyersConfigured()) throw new Error('Fyers session is not configured or has expired, and the requested option-contract dates are not in the local cache.');

  const cfg = getFyersConfig();
  const params = new URLSearchParams({
    symbol,
    resolution: mapTimeframeToFyersResolution(interval),
    date_format: '1',
    range_from: rangeFrom,
    range_to: rangeTo,
    include_oi: '1',
    ...(symbol.endsWith('CE') || symbol.endsWith('PE') ? { include_greeks: '1' } : {}),
  });
  const response = await fyersDataFetch(`${cfg.dataBaseUrl}/history/fno/expired/historical-data?${params}`, {
    headers: { Authorization: getFyersAuthHeader() },
  }, cancelled);
  const body: any = await response.json().catch(() => null);
  if (!response.ok || body?.s === 'error') {
    const message = typeof body?.message === 'string' ? body.message : 'request failed';
    const code = body?.code !== undefined ? `, code ${body.code}` : '';
    const fieldDetails = body?.data && typeof body.data === 'object' ? `; fields: ${JSON.stringify(body.data)}` : '';
    throw new Error(
      `Fyers expired F&O history failed for ${symbol} (resolution=${params.get('resolution')}, ${rangeFrom} to ${rangeTo}, date_format=1) (HTTP ${response.status}${code}): ${message}${fieldDetails}`
    );
  }
  if (body?.s === 'no_data') {
    writeFnoOptionSeries(symbol, normalizeTimeframe(interval), rangeFrom, rangeTo, []);
    return [];
  }
  if (body?.s !== 'ok' || !Array.isArray(body.candles)) {
    throw new Error('Fyers returned an invalid expired F&O candle response.');
  }
  const candles = parseFyersCandlesResponse(body.candles, interval)
    .map((candle) => ({ ...candle, contractSymbol: symbol }));
  writeFnoOptionSeries(symbol, normalizeTimeframe(interval), rangeFrom, rangeTo, candles);
  return candles;
}

async function fetchFyersExpiredJson(pathname: string, params: URLSearchParams, requestLabel = '', cancelled?: () => boolean): Promise<any> {
  throwIfFyersRequestCancelled(cancelled);
  if (!isFyersConfigured()) throw new Error('Fyers session is not configured or has expired.');
  const requestKey = `${pathname}?${params.toString()}`;
  const cached = fyersExpiredMetadataCache.get(requestKey);
  if (cached) return cached;
  const inFlight = fyersExpiredMetadataInFlight.get(requestKey);
  if (inFlight) return inFlight;
  const request = (async () => {
  const cfg = getFyersConfig();
  const response = await fyersDataFetch(`${cfg.dataBaseUrl}/history/fno/expired/${pathname}?${params}`, {
    headers: { Authorization: getFyersAuthHeader() },
  }, cancelled);
  const body: any = await response.json().catch(() => null);
  if (!response.ok || body?.s === 'error') {
    const message = typeof body?.message === 'string'
      ? body.message
      : body?.message?.message || '';
    const parameterDetails = body?.data && typeof body.data === 'object'
      ? ` ${JSON.stringify(body.data)}`
      : '';
    const detail = `${message || JSON.stringify(body || `HTTP ${response.status}`)}${parameterDetails}`;
    throw new Error(`Fyers ${pathname} request failed${requestLabel ? ` for ${requestLabel}` : ''} (HTTP ${response.status}${body?.code !== undefined ? `, code ${body.code}` : ''}): ${detail}`);
  }
  if (body?.s !== 'ok') {
    throw new Error(`Fyers ${pathname} returned an unexpected response${requestLabel ? ` for ${requestLabel}` : ''}: ${JSON.stringify(body)}`);
  }
  fyersExpiredMetadataCache.set(requestKey, body);
  return body;
  })();
  fyersExpiredMetadataInFlight.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (fyersExpiredMetadataInFlight.get(requestKey) === request) fyersExpiredMetadataInFlight.delete(requestKey);
  }
}

async function fetchFyersOptionChain(underlyingSymbol: string, expiryEpoch?: string): Promise<any> {
  const cfg = getFyersConfig();
  const params = new URLSearchParams({ symbol: underlyingSymbol, strikecount: '50', greeks: '1' });
  if (expiryEpoch) params.set('timestamp', expiryEpoch);
  const response = await fyersDataFetch(`${cfg.dataBaseUrl}/options-chain-v3?${params}`, {
    headers: { Authorization: getFyersAuthHeader() },
  });
  const body: any = await response.json().catch(() => null);
  if (!response.ok || body?.s === 'error') {
    throw new Error(body?.message || `Fyers option chain request failed (${response.status}).`);
  }
  if (body?.s !== 'ok' || !Array.isArray(body?.data?.optionsChain)) {
    throw new Error('Fyers returned an invalid option-chain response.');
  }
  return body.data;
}

function parseFyersExpiryDate(date: string): string {
  const match = date.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : date;
}

function parseContractStrike(contractSymbol: string): number | null {
  const body = contractSymbol
    .trim()
    .toUpperCase()
    .replace(/^(?:NSE|BSE|MCX):/, '')
    .replace(/(?:CE|PE|FUT)$/, '');
  // FYERS uses both long expiry symbols (NIFTY26OCT23050CE) and compact
  // weekly symbols (NIFTY26N0317000CE). Parse the expiry token first so its
  // year/month/day digits are never mistaken for part of the strike.
  const longMonth = body.match(/\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d+(?:\.\d+)?)$/);
  const compactMonth = body.match(/\d{2}[A-Z]\d{2}(\d+(?:\.\d+)?)$/);
  const strikeText = longMonth?.[1] || compactMonth?.[1];
  if (!strikeText) return null;
  const strike = Number(strikeText);
  return Number.isFinite(strike) && strike > 0 ? strike : null;
}

async function fetchCachedFyersOptionCandles(
  contractSymbol: string,
  rangeFrom: string,
  rangeTo: string,
  interval: ValidTimeframe | string,
  fetcher: () => Promise<Candle[]>
): Promise<Candle[]> {
  const normalizedInterval = normalizeTimeframe(interval);
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const istToday = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()))
    .toISOString().slice(0, 10);
  const includesCurrentDay = rangeTo >= istToday;
  const cached = readFnoOptionSeries(contractSymbol, normalizedInterval, rangeFrom, rangeTo);
  if (cached.covered && !includesCurrentDay) return cached.candles;

  const fetchedCandles = await fetcher();
  const taggedCandles = fetchedCandles.map((candle) => ({ ...candle, contractSymbol }));
  const yesterday = new Date(Date.parse(`${istToday}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const completeThrough = includesCurrentDay ? yesterday : rangeTo;
  if (rangeFrom <= completeThrough) {
    writeFnoOptionSeries(contractSymbol, normalizedInterval, rangeFrom, completeThrough, taggedCandles);
  }
  return includesCurrentDay
    ? taggedCandles
    : readFnoOptionSeries(contractSymbol, normalizedInterval, rangeFrom, rangeTo).candles;
}

/** Resolve one actual expired FYERS option contract per expiry and merge only its returned candles. */
export async function fetchFyersExpiredOptionSeries(
  underlying: string,
  leg: StrategyOptionLeg,
  spotCandles: Candle[],
  rangeFrom: string,
  rangeTo: string,
  interval: ValidTimeframe | string,
  options: { expiredOnly?: boolean; cancelled?: () => boolean; signal?: AbortSignal } = {},
): Promise<Candle[]> {
  throwIfFyersRequestCancelled(options.cancelled);
  if (!spotCandles.length) throw new Error('Underlying Fyers candles are required to select historical option strikes.');
  if (leg.optionType === 'FUT') throw new Error('Futures legs use the standard Fyers history endpoint and cannot be fetched by the expired options selector.');
  if (leg.strikeSelection === 'DELTA_CLOSEST') {
    throw new Error('Delta-based contract selection requires FYERS Greek-column parsing, which is not available in this backtest path. Select ATM, ITM/OTM, or target premium.');
  }

  const underlyingSymbol = resolveFyersSymbol(underlying);
  const fromMs = Date.parse(`${rangeFrom}T00:00:00Z`);
  const toMs = Date.parse(`${rangeTo}T23:59:59Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
    throw new Error('Invalid selected backtest date range.');
  }
  const activeExpiryEpochs = new Map<string, string>();
  const expiryDates: string[] = [];
  const nowIstForChain = new Date(Date.now() + IST_OFFSET_MS);
  const todayIstForChain = new Date(Date.UTC(
    nowIstForChain.getUTCFullYear(), nowIstForChain.getUTCMonth(), nowIstForChain.getUTCDate()
  )).toISOString().slice(0, 10);
  if (rangeTo >= todayIstForChain) {
    throwIfFyersRequestCancelled(options.cancelled);
    const currentChainData = await fetchFyersOptionChain(underlyingSymbol);
    for (const expiry of currentChainData.expiryData || []) {
      const isoDate = parseFyersExpiryDate(String(expiry.date || ''));
      if (isoDate) {
        expiryDates.push(isoDate);
        activeExpiryEpochs.set(isoDate, String(expiry.expiry));
      }
    }
  }
  const maxExpiryRequestDays = 365;
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const istTodayStartUtcMs = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate());
  const yesterdayEndUtcMs = istTodayStartUtcMs - 1000;
  const expiryCalendarToMs = Math.min(toMs, yesterdayEndUtcMs);
  for (let cursor = fromMs; cursor <= expiryCalendarToMs;) {
    throwIfFyersRequestCancelled(options.cancelled);
    const end = Math.min(expiryCalendarToMs, cursor + maxExpiryRequestDays * 86400000 - 1);
    const requestFromDate = new Date(cursor).toISOString().slice(0, 10);
    const requestToDate = new Date(end).toISOString().slice(0, 10);
    const cachedExpiries = readFnoExpiryDates(underlyingSymbol, requestFromDate, requestToDate);
    if (cachedExpiries.covered) {
      expiryDates.push(...cachedExpiries.optionExpiries);
      cursor = end + 1000;
      continue;
    }
    const params = new URLSearchParams({
      symbol: underlyingSymbol,
      range_from: requestFromDate,
      range_to: requestToDate,
      date_format: '1',
    });
    const body = await fetchFyersExpiredJson(
      'expiry-dates',
      params,
      `${underlyingSymbol} ${requestFromDate} to ${requestToDate} (date_format=1)`,
      options.cancelled,
    );
    const fetchedExpiries = body?.data?.expiry_dates?.options || [];
    writeFnoExpiryDates(underlyingSymbol, requestFromDate, requestToDate, fetchedExpiries);
    expiryDates.push(...fetchedExpiries);
    cursor = end + 1000;
  }

  const expiries = Array.from(new Set(expiryDates)).sort();
  const step = STRIKE_STEPS[underlying.replace(/^NSE:|^BSE:/, '').replace(/-INDEX|-EQ$/i, '').toUpperCase()] || 50;
  const output = new Map<number, Candle>();
  const monthlyExpiries = new Set<string>();
  for (const expiry of expiries) {
    const monthExpiries = expiries.filter((d) => d.slice(0, 7) === expiry.slice(0, 7));
    monthlyExpiries.add(monthExpiries[monthExpiries.length - 1]);
  }

  const periodExpiries = leg.expiryType.includes('MONTHLY')
    ? expiries.filter((expiry) => monthlyExpiries.has(expiry))
    : expiries;
  const nextExpiry = leg.expiryType === 'NEXT_WEEKLY' || leg.expiryType === 'NEXT_MONTHLY';

  for (let periodIndex = 0; periodIndex < periodExpiries.length; periodIndex++) {
    throwIfFyersRequestCancelled(options.cancelled);
    const targetIndex = periodIndex + (nextExpiry ? 1 : 0);
    if (targetIndex >= periodExpiries.length) continue;
    const periodExpiry = periodExpiries[periodIndex];
    const contractExpiry = periodExpiries[targetIndex];
    const expiryTs = Date.parse(`${periodExpiry}T23:59:59Z`);
    const previousExpiryTs = periodIndex > 0
      ? Date.parse(`${periodExpiries[periodIndex - 1]}T23:59:59Z`)
      : fromMs - 86400000;
    const firstContractBar = spotCandles.find((c) => c.timestamp > previousExpiryTs && c.timestamp <= expiryTs && c.timestamp >= fromMs);
    if (!firstContractBar) continue;

    const contractExpiryTs = Date.parse(`${contractExpiry}T23:59:59Z`);
    let optionContracts: string[];
    let contractIsActive = contractExpiryTs > Date.now();
    if (options.expiredOnly && contractIsActive) continue;
    if (contractIsActive) {
      const expiryEpoch = activeExpiryEpochs.get(contractExpiry);
      if (!expiryEpoch) throw new Error(`Fyers option chain does not list the selected active expiry ${contractExpiry}.`);
      const chainData = await fetchFyersOptionChain(underlyingSymbol, expiryEpoch);
      optionContracts = (chainData.optionsChain || [])
        .filter((item: any) => item.option_type === leg.optionType && typeof item.symbol === 'string')
        .map((item: any) => String(item.symbol));
    } else {
      const cachedContracts = readFnoExpiredContracts(underlyingSymbol, contractExpiry);
      if (cachedContracts) {
        optionContracts = cachedContracts;
      } else {
        const contractParams = new URLSearchParams({ symbol: underlyingSymbol, expiry_date: contractExpiry });
        try {
          const contractsBody = await fetchFyersExpiredJson('underlying-symbols', contractParams, '', options.cancelled);
          optionContracts = contractsBody?.data?.contracts?.options || [];
          writeFnoExpiredContracts(underlyingSymbol, contractExpiry, optionContracts);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          if (/HTTP (?:404|413|422)\b|no_data|no historical candles/i.test(detail)) continue;
          throw error;
        }
      }
    }
    const sideContracts = optionContracts.filter((contract) => contract.endsWith(leg.optionType));
    if (sideContracts.length === 0) {
      // An unavailable expiry is a data gap, not a reason to discard candles
      // already retrieved for other expiries in this requested window.
      continue;
    }

    const atm = Math.round(firstContractBar.close / step) * step;
    const selection = leg.strikeSelection;
    const offsetMatch = selection.match(/^(ITM|OTM)_(\d+)$/);
    let wantedStrike = atm;
    if (offsetMatch) {
      const distance = Number(offsetMatch[2]) * step;
      const isItm = offsetMatch[1] === 'ITM';
      const increaseStrike = leg.optionType === 'PE' ? isItm : !isItm;
      wantedStrike = atm + (increaseStrike ? distance : -distance);
    }
    const sortedContracts = sideContracts
      .map((symbol) => ({ symbol, strike: parseContractStrike(symbol) }))
      .filter((x): x is { symbol: string; strike: number } => x.strike !== null)
      .sort((a, b) => Math.abs(a.strike - wantedStrike) - Math.abs(b.strike - wantedStrike));
    if (!sortedContracts.length) continue;

    const periodStartMs = Math.max(fromMs, previousExpiryTs + 1);
    const contractStart = new Date(Math.max(periodStartMs, contractExpiryTs - 100 * 86400000)).toISOString().slice(0, 10);
    const contractEnd = new Date(Math.min(toMs, expiryTs, Date.now())).toISOString().slice(0, 10);
    const candidateContracts = leg.strikeSelection === 'PREMIUM_CLOSEST'
      ? sortedContracts.slice(0, 7)
      : sortedContracts.slice(0, 1);
    let chosenSymbol = '';
    let chosenDistance = Infinity;
    let candles: Candle[] = [];
    for (const candidate of candidateContracts) {
      let candidateCandles: Candle[];
      try {
        if (contractIsActive) {
          const lookbackDays = Math.max(1, Math.ceil((Date.now() - Date.parse(`${contractStart}T00:00:00Z`)) / 86400000));
          const fetchRange = lookbackDays <= 31 ? '1mo' : lookbackDays <= 60 ? '2mo' : lookbackDays <= 92 ? '3mo' : lookbackDays <= 182 ? '6mo' : '1y';
          candidateCandles = await fetchCachedFyersOptionCandles(
            candidate.symbol,
            contractStart,
            contractEnd,
            interval,
            async () => {
              const activeCandles = await fetchFyersHistoricalCandles(
                candidate.symbol,
                fetchRange,
                interval,
                { from: contractStart, to: contractEnd },
                options.signal,
              ) || [];
              const startMs = Date.parse(`${contractStart}T00:00:00Z`);
              const endMs = Date.parse(`${contractEnd}T23:59:59Z`);
              return activeCandles.filter((bar) => bar.timestamp >= startMs && bar.timestamp <= endMs);
            }
          );
        } else {
          candidateCandles = await fetchFyersExpiredFnoCandles(candidate.symbol, contractStart, contractEnd, interval, options.cancelled);
        }
      } catch (error) {
        // Expired-contract history can be unavailable or rejected for a particular
        // contract/range (including FYERS 413 limits). Treat that expiry as a data
        // gap and continue with other real contracts. Authentication/configuration
        // and malformed-request errors remain visible to the caller.
        const detail = error instanceof Error ? error.message : String(error);
        if (/HTTP (?:404|413|422)\b|no_data|no historical candles/i.test(detail)) {
          console.warn(`Skipping unavailable FYERS option contract ${candidate.symbol} for ${contractStart} to ${contractEnd}: ${detail}`);
          continue;
        }
        throw error;
      }
      if (leg.strikeSelection !== 'PREMIUM_CLOSEST') {
        chosenSymbol = candidate.symbol;
        candles = candidateCandles;
        break;
      }
      const premiumTarget = leg.targetPremium || 0;
      const bar = candidateCandles.find((item) => item.timestamp >= firstContractBar.timestamp);
      const distance = bar ? Math.abs(bar.close - premiumTarget) : Infinity;
      if (distance < chosenDistance) {
        chosenDistance = distance;
        chosenSymbol = candidate.symbol;
        candles = candidateCandles;
      }
    }
    if (!chosenSymbol || candles.length === 0) {
      // Preserve the remaining real series. The caller reports and skips this gap.
      continue;
    }
    const chosenStrike = parseContractStrike(chosenSymbol) || undefined;
    for (const candle of candles) output.set(candle.timestamp, {
      ...candle, contractSymbol: chosenSymbol, expiryDate: contractExpiry, strike: chosenStrike,
    });
  }

  const underlyingTimestamps = new Set(spotCandles.map((candle) => candle.timestamp));
  return Array.from(output.values())
    .filter((candle) => underlyingTimestamps.has(candle.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/** Map a canonical ATM offset to FYERS' exact contract selection for an option side. */
export function fyersStrikeSelectionForOffset(optionType:'CE'|'PE',offset:number):string {
  if(!Number.isInteger(offset)||Math.abs(offset)>20)throw new Error('FYERS expired option retrieval supports ATM offsets from -20 through +20.');
  if(offset===0)return 'ATM';
  const isItm=optionType==='CE'?offset<0:offset>0;
  return `${isItm?'ITM':'OTM'}_${Math.abs(offset)}`;
}

/** Fetch one ATM-relative series from actual expired FYERS contracts only. */
export async function fetchFyersExpiredOptionOffsetSeries(input: {
  underlying: string; optionType: 'CE'|'PE'; offset: number; cycle: 'WEEKLY'|'MONTHLY'; expiryStep?: 0|1;
  spotCandles: Candle[]; from: string; to: string; interval: ValidTimeframe|string; cancelled?: () => boolean; signal?: AbortSignal;
}): Promise<Candle[]> {
  const {underlying,optionType,offset,cycle,spotCandles,from,to,interval,cancelled,signal}=input;
  const expiryStep=input.expiryStep??0;
  const strikeSelection = fyersStrikeSelectionForOffset(optionType,offset);
  return fetchFyersExpiredOptionSeries(underlying,{
    optionType,expiryType:cycle==='MONTHLY'?(expiryStep?'NEXT_MONTHLY':'CURRENT_MONTHLY'):(expiryStep?'NEXT_WEEKLY':'CURRENT_WEEKLY'),strikeSelection,
  } as StrategyOptionLeg,spotCandles,from,to,interval,{expiredOnly:true,cancelled,signal});
}
