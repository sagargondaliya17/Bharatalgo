/** Server-side DhanHQ v2 data integration. All returned candles come from Dhan APIs. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Candle } from '../types/trading';
import { INSTRUMENT_REGISTRY } from './calculations';
import { listFnoOptionCoverageRanges, readFnoOptionSeries, writeFnoOptionSeries, writeFnoOptionSeriesSegments } from './fnoTimeSeriesStore';
import { DhanOptionContract, isVerifiedDhanHistoricalOptionRow, latestDhanOptionMasterStatus, listDhanHistoricalOptionCoverage, readDhanHistoricalOptionRows, readDhanOptionContracts, recordDhanOptionProbe, storeDhanOptionMasterSnapshot } from './dhanHistoricalOptionStore';
import { dhanAtmStrike, dhanOptionStrikeInterval } from './dhanOptionContractUtils';
import { getDataFilePath } from './dataDirectory';
import { getIndexOptionTradingSession, getIndexTradingSession } from './nseTradingSessions';
import { dhanRollingContractIdentity, resolveNseIndexOptionExpiry } from './historicalIndexExpiryCalendar';

export { dhanAtmStrike, dhanOptionStrikeInterval } from './dhanOptionContractUtils';

const DHAN_BASE_URL = 'https://api.dhan.co/v2';
const SCRIP_MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';
const sessionFile = () => getDataFilePath('dhan_data_session.json');
// Dhan documents up to 5 Data API requests per second. A 220 ms start
// interval keeps a little headroom while avoiding the old 300 ms (3.3 rps)
// ceiling that unnecessarily slowed cold historical downloads.
const DHAN_DATA_REQUEST_INTERVAL_MS = 220;
const DHAN_REQUEST_TIMEOUT_MS = 30_000;
const SUPPORTED_INTERVALS: Record<string, string> = {
  '1m': '1', '5m': '5', '15m': '15', '1h': '60',
  '1d': 'day', '1w': 'day',
};

interface DhanSession {
  clientId: string;
  accessToken: string;
  savedAt: string;
  expiresAt?: string;
  envTokenFingerprint?: string;
}
interface DhanInstrument {
  securityId: string;
  exchange: string;
  exchangeSegment: string;
  instrument: string;
  symbol: string;
  display: string;
}

let cachedSession: DhanSession | null = null;
let cachedMaster: { expiresAt: number; records: Record<string, string>[]; capturedAt: string } | null = null;
let masterLoad: Promise<Record<string, string>[]> | null = null;
let masterRetryAfter = 0;
let lastMasterLoadError = '';
let requestQueue: Promise<void> = Promise.resolve();
let lastDhanRequestAt = 0;
let quoteRequestQueue: Promise<void> = Promise.resolve();
let lastQuoteRequestAt = 0;
let optionRequestQueue: Promise<void> = Promise.resolve();
let lastOptionRequestAt = 0;
let renewalTimer: ReturnType<typeof setTimeout> | null = null;
const rejectedRollingRequests = new Set<string>();
const spotHistoryFillQueues = new Map<string, Promise<void>>();

function tokenExpiry(accessToken: string): string | undefined {
  try {
    const encoded = accessToken.split('.')[1];
    if (!encoded) return undefined;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    return Number.isFinite(Number(payload.exp)) ? new Date(Number(payload.exp) * 1000).toISOString() : undefined;
  } catch { return undefined; }
}

function saveSessionFile(saved: DhanSession): void {
  const filePath=sessionFile();
  fs.writeFileSync(filePath, JSON.stringify(saved), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* host OS may manage permissions */ }
  cachedSession = saved;
}

function envFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function readSavedSession(): DhanSession | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionFile(), 'utf8')) as DhanSession;
    return parsed.clientId && parsed.accessToken
      ? { ...parsed, expiresAt: parsed.expiresAt || tokenExpiry(parsed.accessToken) }
      : null;
  } catch { return null; }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('Historical data request was cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

async function paceDhanRequest(signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  let release!: () => void;
  const turn = new Promise<void>((resolve) => { release = resolve; });
  const previous = requestQueue;
  requestQueue = turn;
  try {
    await previous;
    throwIfAborted(signal);
    // Dhan currently documents a 5 req/sec Data API limit. Stay below that ceiling
    // while keeping day-by-day rolling-option history practical for backtests.
    const waitMs = Math.max(0, DHAN_DATA_REQUEST_INTERVAL_MS - (Date.now() - lastDhanRequestAt));
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    throwIfAborted(signal);
    lastDhanRequestAt = Date.now();
  } finally {
    release();
  }
}

async function paceDhanQuoteRequest(signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  let release!: () => void;
  const turn = new Promise<void>((resolve) => { release = resolve; });
  const previous = quoteRequestQueue;
  quoteRequestQueue = turn;
  try {
    await previous;
    throwIfAborted(signal);
    // Dhan's market quote APIs have a separate limit of one request per second.
    const waitMs = Math.max(0, 1_000 - (Date.now() - lastQuoteRequestAt));
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    throwIfAborted(signal);
    lastQuoteRequestAt = Date.now();
  } finally {
    release();
  }
}

function session(): DhanSession | null {
  const clientId = (process.env.DHAN_CLIENT_ID || '').trim();
  const accessToken = (process.env.DHAN_ACCESS_TOKEN || '').trim();
  if (cachedSession && cachedSession.clientId === clientId && cachedSession.accessToken === accessToken) return cachedSession;
  if (cachedSession) rejectedRollingRequests.clear();
  const saved = readSavedSession();
  if (clientId && accessToken) {
    const envExpiry = tokenExpiry(accessToken);
    if (
      saved?.savedAt === 'environment-renewal' &&
      saved.envTokenFingerprint === envFingerprint(accessToken) &&
      Date.parse(saved.expiresAt || '') > Date.parse(envExpiry || '')
    ) {
      cachedSession = saved;
      return saved;
    }
    cachedSession = { clientId, accessToken, savedAt: 'environment', expiresAt: envExpiry };
    return cachedSession;
  }
  cachedSession = saved;
  return saved;
}

/** Drop the in-memory session after the server reloads managed .env credentials. */
export function invalidateDhanSessionCache(): void {
  cachedSession = null;
  rejectedRollingRequests.clear();
  if (renewalTimer) clearTimeout(renewalTimer);
  renewalTimer = null;
  scheduleDhanRenewal();
}

export function isDhanConfigured(): boolean { return Boolean(session()); }

/** Internal server-side credentials for the Dhan market-feed WebSocket. Never return this from an API route. */
export function getDhanMarketFeedCredentials(): { clientId: string; accessToken: string } | null {
  const current = session();
  return current ? { clientId: current.clientId, accessToken: current.accessToken } : null;
}

export function getDhanSummary() {
  const current = session();
  const tokenExpiresAt = current?.expiresAt || (current ? tokenExpiry(current.accessToken) : undefined) || null;
  const expiryMs = tokenExpiresAt ? Date.parse(tokenExpiresAt) : Number.NaN;
  const tokenExpired = Number.isFinite(expiryMs) && expiryMs <= Date.now();
  return {
    configured: Boolean(current),
    clientId: current ? `${current.clientId.slice(0, 3)}••••${current.clientId.slice(-2)}` : '',
    accessToken: current ? `${current.accessToken.slice(0, 3)}••••${current.accessToken.slice(-3)}` : '',
    credentialSource: current?.savedAt === 'environment' ? '.env'
      : current?.savedAt === 'environment-renewal' ? 'auto-renewed .env token'
      : current ? 'admin settings' : null,
    tokenExpiresAt,
    tokenExpired,
    automaticRenewal: Boolean(current && Number.isFinite(expiryMs) && expiryMs > Date.now()),
    apiBaseUrl: DHAN_BASE_URL,
    dataPlanRequired: true,
    message: !current ? 'Subscribe to Dhan Data APIs, then enter your Client ID and Access Token.'
      : tokenExpired ? 'The configured Dhan access token has expired. Replace it with a fresh token from Dhan Web.'
      : 'Dhan credentials are configured.',
  };
}

/** A Dhan auth rejection should stop the rest of a large per-series backfill batch. */
export function describeDhanAuthenticationFailure(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  if (!/\bDH-(?:901|808|809|810)\b|Client ID or user generated access token is invalid or expired/i.test(message)) return null;
  return 'Dhan rejected the configured Client ID or access token. Replace the expired or invalid token in Admin → Data Manager, then retry; no missing candles were supplied by this response.';
}

export function saveDhanCredentials(clientIdInput: string, tokenInput: string) {
  const clientId = clientIdInput.trim();
  const accessToken = tokenInput.trim();
  if (!/^\d{6,20}$/.test(clientId) || accessToken.length < 20 || /\s/.test(accessToken)) {
    throw new Error('Enter a valid Dhan Client ID and Access Token.');
  }
  const saved: DhanSession = { clientId, accessToken, savedAt: new Date().toISOString(), expiresAt: tokenExpiry(accessToken) };
  saveSessionFile(saved);
  scheduleDhanRenewal();
  return getDhanSummary();
}

async function renewDhanToken(): Promise<{ expiresAt: string | null }> {
  const current = session();
  if (!current) throw new Error('Dhan credentials are not configured.');
  const expiry = current.expiresAt || tokenExpiry(current.accessToken);
  if (expiry && Date.parse(expiry) <= Date.now()) {
    throw new Error('The Dhan access token has expired. Dhan only renews active tokens; enter a fresh token from Dhan Web.');
  }
  const response = await fetch(`${DHAN_BASE_URL}/RenewToken`, {
    method: 'GET',
    headers: { 'access-token': current.accessToken, dhanClientId: current.clientId, Accept: 'application/json' },
  });
  const body: any = await response.json().catch(() => null);
  if (!response.ok || body?.status === 'failure' || body?.status === 'failed') {
    throw new Error(body?.remarks || body?.message || `Dhan token renewal failed (HTTP ${response.status}).`);
  }
  const renewedToken = typeof body === 'string' ? body : body?.accessToken || body?.access_token || body?.token;
  if (typeof renewedToken !== 'string' || renewedToken.length < 20) {
    throw new Error('Dhan renewal response did not contain a new access token.');
  }
  const saved: DhanSession = {
    clientId: current.clientId,
    accessToken: renewedToken,
    savedAt: current.savedAt === 'environment' || current.savedAt === 'environment-renewal'
      ? 'environment-renewal'
      : new Date().toISOString(),
    expiresAt: body?.expiryTime || tokenExpiry(renewedToken),
    ...(current.savedAt === 'environment' || current.savedAt === 'environment-renewal'
      ? { envTokenFingerprint: current.envTokenFingerprint || envFingerprint((process.env.DHAN_ACCESS_TOKEN || '').trim()) }
      : {}),
  };
  saveSessionFile(saved);
  scheduleDhanRenewal();
  return { expiresAt: saved.expiresAt || null };
}

function scheduleDhanRenewal(): void {
  if (renewalTimer) clearTimeout(renewalTimer);
  const current = session();
  if (!current) return;
  const expiry = Date.parse(current.expiresAt || tokenExpiry(current.accessToken) || '');
  if (!Number.isFinite(expiry)) return;
  const delay = Math.max(0, expiry - Date.now() - 60 * 60 * 1000);
  renewalTimer = setTimeout(async () => {
    try {
      await renewDhanToken();
      console.info('Dhan access token renewed automatically.');
    } catch (error) {
      console.warn('Automatic Dhan token renewal failed:', error instanceof Error ? error.message : 'unknown error');
      const stillActive = session();
      const nextExpiry = Date.parse(stillActive?.expiresAt || tokenExpiry(stillActive?.accessToken || '') || '');
      if (Number.isFinite(nextExpiry) && nextExpiry > Date.now()) {
        renewalTimer = setTimeout(scheduleDhanRenewal, Math.min(15 * 60 * 1000, Math.max(1000, nextExpiry - Date.now() - 60 * 1000)));
        renewalTimer.unref?.();
      }
    }
  }, delay);
  renewalTimer.unref?.();
}

export async function renewDhanAccessToken() {
  const result = await renewDhanToken();
  return { success: true, ...result, status: getDhanSummary() };
}

export function initializeDhanService(): void {
  scheduleDhanRenewal();
}

function authHeaders(): Record<string, string> {
  const current = session();
  if (!current) throw new Error('Dhan Data APIs are not configured. Add the Dhan Client ID and Access Token in Admin → Data Manager.');
  return { 'access-token': current.accessToken, 'client-id': current.clientId, 'Content-Type': 'application/json', Accept: 'application/json' };
}

async function dhanPost(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<any> {
  if (endpoint.startsWith('/marketfeed/') || endpoint.startsWith('/optionchain/')) await paceDhanQuoteRequest(signal);
  else await paceDhanRequest(signal);
  const headers = authHeaders();
  const requestPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? attachDhanClientId(payload as Record<string, unknown>, headers['client-id'])
    : payload;
  const timeout = new AbortController();
  const onAbort = () => timeout.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => timeout.abort(new Error(`Dhan ${endpoint} request timed out.`)), DHAN_REQUEST_TIMEOUT_MS);
  try {
  const response = await fetch(`${DHAN_BASE_URL}${endpoint}`, {
    method: 'POST', headers, body: JSON.stringify(requestPayload), signal: timeout.signal,
  });
  const body: any = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.remarks || body?.message || body?.errorMessage || JSON.stringify(body || response.statusText);
    if (endpoint === '/charts/rollingoption' && body?.errorCode === 'DH-905') {
      const request = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
      const requestSummary = Object.fromEntries(['exchangeSegment','interval','securityId','instrument','expiryFlag','expiryCode','strike','drvOptionType','fromDate','toDate']
        .filter(key => request[key] !== undefined).map(key => [key, request[key]]));
      console.error('[Dhan rolling-options rejected request]', JSON.stringify({ status: response.status, errorCode: body.errorCode, request: requestSummary, detail: String(message).slice(0, 240) }));
      throw new Error(
        `Dhan rejected rolling-option history with DH-905 (missing or invalid request input). ` +
        `Provider detail: ${String(message).slice(0, 240)}. Check the selected underlying, expiry, strike, option type, and session availability. No option backtest was calculated.`
      );
    }
    throw new Error(`Dhan ${endpoint} failed (HTTP ${response.status}${body?.errorCode ? `, ${body.errorCode}` : ''}): ${message}`);
  }
  if (body?.status === 'failure' || body?.status === 'failed') {
    throw new Error(`Dhan ${endpoint} failed: ${body?.remarks || body?.message || 'Request rejected.'}`);
  }
  return body;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.signal.aborted) {
      const timedOut = new Error(`Dhan ${endpoint} request timed out after ${DHAN_REQUEST_TIMEOUT_MS / 1000} seconds.`);
      (timedOut as NodeJS.ErrnoException).code = 'ETIMEDOUT';
      throw timedOut;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function dhanPostWithRetry(endpoint: string, payload: unknown, maxAttempts = 4, signal?: AbortSignal): Promise<any> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    throwIfAborted(signal);
    try { return await dhanPost(endpoint, payload, signal); }
    catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const causeCode=(error as NodeJS.ErrnoException|undefined)?.cause && typeof (error as NodeJS.ErrnoException).cause==='object'
        ? String(((error as NodeJS.ErrnoException).cause as NodeJS.ErrnoException).code||'') : '';
      // DNS failures are often transient on workstation/VPN resolvers. Retry
      // them with the same bounded backoff as fetch/socket failures instead of
      // immediately declaring the Dhan provider ineligible.
      const retryable = !['ECONNREFUSED'].includes(causeCode) &&
        (['ENOTFOUND','EAI_AGAIN','EAI_FAIL','ENODATA'].includes(causeCode) || /HTTP (?:429|500|502|503|504)\b|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/i.test(message));
      if (!retryable || attempt === maxAttempts - 1) throw error;
      const backoffMs = 500 * 2 ** attempt;
      await new Promise(resolve => setTimeout(resolve, Math.round(backoffMs * (0.8 + Math.random() * 0.4))));
      throwIfAborted(signal);
    }
  }
  throw new Error(`Dhan ${endpoint} request failed after retries.`);
}

export function attachDhanClientId(payload: Record<string, unknown>, clientId: string) {
  return { ...payload, dhanClientId: clientId };
}

function dhanOptionPost(endpoint: string, payload: unknown): Promise<any> {
  const scheduled = optionRequestQueue.then(async () => {
    const waitMs = Math.max(0, 3000 - (Date.now() - lastOptionRequestAt));
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastOptionRequestAt = Date.now();
    return dhanPost(endpoint, payload);
  });
  optionRequestQueue = scheduled.then(() => undefined, () => undefined);
  return scheduled;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && line[i + 1] === '"' && quoted) { cell += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { cells.push(cell); cell = ''; }
    else cell += char;
  }
  cells.push(cell);
  return cells;
}

async function waitForDhanSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Dhan market-data request timed out.');
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      cleanup();
      reject(signal.reason instanceof Error ? signal.reason : new Error('Dhan market-data request timed out.'));
    };
    signal.addEventListener('abort', onAbort, { once:true });
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

async function getScripMaster(signal?: AbortSignal): Promise<Record<string, string>[]> {
  if (cachedMaster && cachedMaster.expiresAt > Date.now()) return cachedMaster.records;
  if (Date.now() < masterRetryAfter) throw new Error(lastMasterLoadError || 'Dhan instrument master retry is temporarily delayed.');
  if (!masterLoad) {
    masterLoad = (async () => {
      const controller = new AbortController();
      // Dhan's full instrument master is currently ~27 MB; allow cold starts
      // enough time to download and parse it on slower environments. The quote
      // caller may stop waiting sooner, but this shared cache fill continues so
      // subsequent feed polls can reuse it instead of restarting the download.
      const timeout = setTimeout(() => controller.abort(), 90000);
      try {
        const response = await fetch(SCRIP_MASTER_URL, { headers: { Accept: 'text/csv' }, signal: controller.signal });
        if (!response.ok) throw new Error(`Could not load Dhan's official instrument master (HTTP ${response.status}).`);
        const text = await response.text();
        const lines = text.split(/\r?\n/).filter(Boolean);
        if (lines.length < 2) throw new Error('Dhan returned an empty instrument master.');
        const headers = parseCsvLine(lines[0]).map((h) => h.trim().replace(/^\uFEFF/, ''));
        const records = lines.slice(1).map((line) => {
          const values = parseCsvLine(line);
          return Object.fromEntries(headers.map((header, index) => [header, values[index]?.trim() || '']));
        });
        const optionContracts = records.flatMap((row) => {
          const parsed = parseDhanOptionMasterRow(row);
          return parsed.contract ? [parsed.contract] : [];
        });
        const capturedAt = new Date().toISOString();
        cachedMaster = { records, expiresAt: Date.now() + 6 * 60 * 60 * 1000, capturedAt };
        masterRetryAfter = 0;
        lastMasterLoadError = '';
        try {
          storeDhanOptionMasterSnapshot(createHash('sha256').update(text).digest('hex'), capturedAt, optionContracts);
        } catch (error) {
          // Live quote resolution needs the parsed in-memory master, not the
          // optional historical contract snapshot. A busy SQLite writer must
          // not make every configured quote symbol appear unresolved.
          const detail = error instanceof Error ? error.message : 'unknown database error';
          console.warn('Dhan option-master snapshot persistence failed; continuing with the in-memory master:', detail.slice(0, 180));
        }
        return records;
      } catch (error) {
        lastMasterLoadError = error instanceof Error ? error.message : 'Dhan instrument master could not be loaded.';
        masterRetryAfter = Date.now() + 30_000;
        throw error;
      } finally {
        clearTimeout(timeout);
        masterLoad = null;
      }
    })();
  }
  return waitForDhanSignal(masterLoad, signal);
}

export async function getDhanOptionContracts(symbolInput = 'NIFTY', expiryDate?: string): Promise<DhanOptionContract[]> {
  const symbol = normalizeSymbol(symbolInput);
  const records = await getScripMaster();
  const currentContracts = records.flatMap((row): DhanOptionContract[] => {
    const parsed = parseDhanOptionMasterRow(row, symbol);
    return parsed.contract ? [parsed.contract] : [];
  });
  const archived = readDhanOptionContracts(symbol, expiryDate);
  const contracts = new Map<string,DhanOptionContract>();
  for (const item of archived) contracts.set(`${item.expiryDate}|${item.optionType}|${item.strike}`, item);
  // The freshly downloaded master is authoritative for contracts it currently lists.
  for (const item of currentContracts) contracts.set(`${item.expiryDate}|${item.optionType}|${item.strike}`, item);
  return [...contracts.values()]
    .filter(item => !expiryDate || item.expiryDate === expiryDate)
    .sort((a,b) => a.expiryDate.localeCompare(b.expiryDate) || a.strike - b.strike || a.optionType.localeCompare(b.optionType));
}

function normalizeMasterSymbol(value: unknown): string {
  const raw = String(value || '').toUpperCase().trim().replace(/\.(NS|BO)$/i, '');
  if (raw === 'NIFTY 50' || raw === 'NIFTY50') return 'NIFTY';
  if (raw === 'NIFTY BANK' || raw === 'NIFTYBANK') return 'BANKNIFTY';
  return raw;
}

function masterRowUnderlying(row: Record<string, string>): string | null {
  const supported = ['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'];
  const symbolFields = [row.SM_SYMBOL_NAME, row.SEM_TRADING_SYMBOL, row.SEM_CUSTOM_SYMBOL]
    .map(value => String(value || '').toUpperCase().trim());
  for (const symbol of supported) {
    if (symbolFields.some(value => value === symbol || value.startsWith(`${symbol}-`) || value.startsWith(`${symbol} `))) return symbol;
  }
  return null;
}

function parseDhanOptionMasterRow(row: Record<string, string>, requestedSymbol?: string): {
  contract: DhanOptionContract | null; underlying: string | null; reason: string | null;
} {
  const underlying = masterRowUnderlying(row);
  const symbol = requestedSymbol ? normalizeSymbol(requestedSymbol) : underlying;
  const exchange = String(row.SEM_EXM_EXCH_ID || '').toUpperCase();
  const segment = String(row.SEM_SEGMENT || '').toUpperCase();
  const instrument = String(row.SEM_INSTRUMENT_NAME || '').toUpperCase();
  const securityId = String(row.SEM_SMST_SECURITY_ID || '').trim();
  const strike = Number(row.SEM_STRIKE_PRICE);
  const optionType = String(row.SEM_OPTION_TYPE || '').toUpperCase();
  const expiryDate = String(row.SEM_EXPIRY_DATE || '').slice(0, 10);
  const expiryFlag = String(row.SEM_EXPIRY_FLAG || '').toUpperCase();
  const expectedExchange = symbol === 'SENSEX' ? 'BSE' : 'NSE';
  let reason: string | null = null;
  if (!underlying || (symbol && underlying !== symbol)) reason = 'Underlying name does not match this index.';
  else if (instrument !== 'OPTIDX' || segment !== 'D') reason = `Not an index option row (segment=${segment || 'blank'}, instrument=${instrument || 'blank'}).`;
  else if (exchange !== expectedExchange) reason = `Wrong exchange for ${symbol} (found ${exchange || 'blank'}).`;
  else if (!/^\d+$/.test(securityId)) reason = 'Missing or invalid Security ID.';
  else if (!Number.isFinite(strike) || strike <= 0) reason = 'Missing or invalid strike price.';
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || !Number.isFinite(Date.parse(`${expiryDate}T00:00:00Z`))) reason = 'Missing or invalid expiry date.';
  else if (optionType !== 'CE' && optionType !== 'PE') reason = 'Option type is not CE or PE.';
  else if (expiryFlag !== 'M' && expiryFlag !== 'W') reason = 'Expiry flag is not M (monthly) or W (weekly).';
  if (reason || !underlying) return { contract: null, underlying, reason };
  return { contract: {
    underlying, securityId, tradingSymbol: String(row.SEM_TRADING_SYMBOL || '').trim(), expiryDate,
    expiryFlag: expiryFlag as 'M'|'W', optionType: optionType as 'CE'|'PE', strike,
    exchangeSegment: exchange === 'BSE' ? 'BSE_FNO' : 'NSE_FNO', instrument: 'OPTIDX',
  }, underlying, reason: null };
}

export async function getDhanOptionMasterDiagnostics(input: {
  symbol?: string; selectedDate?: string; spot?: number; strikeInterval?: number;
  requirements?: Array<{ expiryDate: string | null; optionType: 'CE'|'PE'; strike: number; offset: number }>;
}) {
  const symbol = normalizeSymbol(input.symbol || 'NIFTY');
  const selectedDate = input.selectedDate;
  const records = await getScripMaster();
  const parsed = records.map(row => ({ row, ...parseDhanOptionMasterRow(row, symbol) }))
    .filter(item => item.underlying === symbol || String(item.row.SEM_TRADING_SYMBOL || '').toUpperCase().startsWith(`${symbol}-`));
  const usable = parsed.flatMap(item => item.contract ? [item.contract] : []);
  const requiredExpiry = input.requirements?.find(item => item.expiryDate)?.expiryDate;
  const targetExpiry = requiredExpiry || (selectedDate
    ? [...new Set(usable.filter(contract => contract.expiryDate >= selectedDate).map(contract => contract.expiryDate))].sort()[0]
    : undefined);
  const targetContracts = usable.filter(contract => !targetExpiry || contract.expiryDate === targetExpiry);
  const interval = input.strikeInterval || dhanOptionStrikeInterval(usable) || 50;
  const center = Number.isFinite(input.spot) && Number(input.spot) > 0
    ? dhanAtmStrike(Number(input.spot),interval)
    : targetContracts.length ? targetContracts[Math.floor(targetContracts.length / 2)].strike : 0;
  const requirements = new Map((input.requirements || []).map(item => [`${item.expiryDate}|${item.optionType}|${item.strike}`, item]));
  const sorted = [...parsed].sort((a,b) => {
    const aContract = a.contract, bContract = b.contract;
    const aTarget = aContract && (!targetExpiry || aContract.expiryDate === targetExpiry) ? 0 : 1;
    const bTarget = bContract && (!targetExpiry || bContract.expiryDate === targetExpiry) ? 0 : 1;
    return aTarget - bTarget || Math.abs((aContract?.strike || 0) - center) - Math.abs((bContract?.strike || 0) - center) ||
      (aContract?.optionType || '').localeCompare(bContract?.optionType || '');
  });
  const examples = sorted.slice(0, 40).map(({ row, contract, reason }) => {
    const masterKey = contract ? `${contract.expiryDate}|${contract.optionType}|${contract.strike}` : '';
    const required = contract ? requirements.get(masterKey) : undefined;
    const mappingStatus = !contract ? 'rejected' : required ? 'exact match' : 'valid, not required for selected date';
    const mappingReason = reason || (required ? null : selectedDate && contract!.expiryDate > selectedDate
      ? `Listed contract expires ${contract!.expiryDate}; selected historical session is ${selectedDate}.`
      : 'Valid master row, but its expiry/strike is not an exact requested contract.');
    return {
      tradingSymbol: row.SEM_TRADING_SYMBOL || '', securityId: row.SEM_SMST_SECURITY_ID || '',
      underlying: contract?.underlying || masterRowUnderlying(row) || row.SM_SYMBOL_NAME || '',
      strike: Number.isFinite(Number(row.SEM_STRIKE_PRICE)) ? Number(row.SEM_STRIKE_PRICE) : null,
      expiry: String(row.SEM_EXPIRY_DATE || '').slice(0, 10), optionType: row.SEM_OPTION_TYPE || '',
      exchangeSegment: `${row.SEM_EXM_EXCH_ID || ''}_${row.SEM_SEGMENT || ''}`,
      instrument: row.SEM_INSTRUMENT_NAME || '', mappingStatus, rejectionReason: mappingReason,
    };
  });
  return {
    source: 'Dhan current scrip master', capturedAt: cachedMaster?.capturedAt || new Date().toISOString(), symbol,
    selectedDate: input.selectedDate || null, rowsShown: examples.length, rowsAvailable: parsed.length,
    contractCount: usable.length,
    expiryCoverage: usable.length ? { first: [...usable].map(row => row.expiryDate).sort()[0], last: [...usable].map(row => row.expiryDate).sort().at(-1) } : null,
    expiredContractIds: usable.filter(contract => contract.expiryDate < new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})).length,
    examples,
  };
}

export function resolveDhanOptionContract(contracts: DhanOptionContract[], expiryDate: string, optionType: 'CE' | 'PE', strike: number) {
  return contracts.find(contract => contract.expiryDate === expiryDate && contract.optionType === optionType && contract.strike === strike) || null;
}

export function generateDhanStrikeLadder(spot: number, strikeInterval: number, below = 20, above = 20) {
  if (![spot,strikeInterval].every(Number.isFinite) || spot <= 0 || strikeInterval <= 0 ||
      !Number.isInteger(below) || !Number.isInteger(above) || below < 0 || above < 0 || below > 100 || above > 100) return [];
  const atm = dhanAtmStrike(spot,strikeInterval);
  return Array.from({ length: below + above + 1 }, (_, index) => {
    const offset = index - below;
    return { strike: Number((atm + offset * strikeInterval).toFixed(6)), offset };
  });
}

export async function fetchDhanIndividualOptionCandles(contract: DhanOptionContract, from: string, to: string, interval: string): Promise<Candle[]> {
  const apiInterval = SUPPORTED_INTERVALS[interval];
  if (!apiInterval || apiInterval === 'day') throw new Error(`Dhan individual option history does not support ${interval} candles.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error('Choose a valid option contract history date range.');
  const seriesKey = dhanIndividualSeriesCacheKey(contract);
  const output = new Map<number,Candle>();
  for (const chunk of dateChunks(from,to,90)) {
    const cached = readFnoOptionSeries(seriesKey,interval,chunk.from,chunk.to);
    for (const candle of cached.candles) output.set(candle.timestamp,candle);
    if (cached.covered) continue;
    const gaps = missingCalendarRanges(chunk.from,chunk.to,listFnoOptionCoverageRanges(seriesKey,interval));
    for (const gap of gaps) for (const missingChunk of dateChunks(gap.from,gap.to,90)) {
      const response = await dhanPostWithRetry('/charts/intraday', {
        securityId: contract.securityId, exchangeSegment: contract.exchangeSegment, instrument: contract.instrument,
        interval: apiInterval, oi: false, fromDate: `${missingChunk.from} 09:15:00`, toDate: `${missingChunk.to} 15:30:00`,
      });
      const candles = candlesFromResponse(response,interval,contract.tradingSymbol,contract.underlying);
      for (const candle of candles) output.set(candle.timestamp,candle);
      if (candles.length) writeFnoOptionSeries(seriesKey,interval,missingChunk.from,missingChunk.to,candles,'dhan-api-v2-individual');
    }
  }
  return [...output.values()].sort((a,b) => a.timestamp-b.timestamp);
}

export function dhanIndividualSeriesCacheKey(contract: DhanOptionContract) {
  return `DHAN_INDIVIDUAL_V1:${contract.securityId}:${contract.exchangeSegment}:${contract.instrument}`;
}

export async function probeDhanOptionContractHistory(contract: DhanOptionContract, date: string) {
  const current = session();
  const endpoint = `${DHAN_BASE_URL}/charts/intraday`;
  const request = { securityId: contract.securityId, exchangeSegment: contract.exchangeSegment, instrument: contract.instrument,
    interval: '1', oi: false, fromDate: `${date} 09:15:00`, toDate: `${date} 15:30:00` };
  if (!current) return { contract, endpoint: 'POST /v2/charts/intraday', request, status: null, errorCode: null, message: 'Dhan credentials are not configured.', candleCount: 0, firstTimestamp: null, lastTimestamp: null, ohlcvAvailable: false, sample: null };
  await paceDhanRequest();
  let responseStatus: number | null = null;
  let result: { status: number | null; errorCode: string | null; message: string | null; candleCount: number;
    firstTimestamp: string | null; lastTimestamp: string | null; ohlcvAvailable: boolean; sample: null | Record<string, number> };
  try {
    const response = await fetch(endpoint,{ method:'POST', headers:authHeaders(), body:JSON.stringify(attachDhanClientId(request,current.clientId)) });
    responseStatus = response.status;
    const body: any = await response.json().catch(() => null);
    let candles: Candle[] = [];
    let parseError: string | null = null;
    if (response.ok && body?.status !== 'failure' && body?.status !== 'failed') {
      try { candles = candlesFromResponse(body,'1m',contract.tradingSymbol,contract.underlying); }
      catch (error) { parseError = error instanceof Error ? error.message : 'Dhan returned an invalid candle response.'; }
    }
    const sample = candles[0] ? { open:candles[0].open,high:candles[0].high,low:candles[0].low,close:candles[0].close,volume:candles[0].volume } : null;
    result = { status:response.status,errorCode:body?.errorCode || null,
      message:!response.ok || body?.status === 'failure' || body?.status === 'failed'
        ? body?.remarks || body?.errorMessage || response.statusText
        : parseError || (candles.length ? null : 'Dhan returned no candles for the full-session probe window.'),
      candleCount:candles.length,firstTimestamp:candles[0]?.time || null,lastTimestamp:candles.at(-1)?.time || null,
      ohlcvAvailable:candles.length > 0 && candles.every(candle => [candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite)),sample };
  } catch (error) {
    result = { status:responseStatus,errorCode:null,message:error instanceof Error ? error.message : 'Dhan feasibility request failed.',
      candleCount:0,firstTimestamp:null,lastTimestamp:null,ohlcvAvailable:false,sample:null };
  }
  const requestLog = { ...request, securityId: contract.securityId };
  console.info('[Dhan option feasibility]',JSON.stringify({ endpoint:'POST /v2/charts/intraday',request:requestLog,responseStatus:result.status,errorCode:result.errorCode,candleCount:result.candleCount,firstTimestamp:result.firstTimestamp,lastTimestamp:result.lastTimestamp }));
  recordDhanOptionProbe({ endpoint:'POST /v2/charts/intraday',request:requestLog,status:result.status,errorCode:result.errorCode,message:result.message,candleCount:result.candleCount,contractState:Date.parse(`${contract.expiryDate}T23:59:59+05:30`) < Date.now() ? 'expired' : 'active' });
  return { contract, endpoint:'POST /v2/charts/intraday', request:requestLog, ...result };
}

export async function probeDhanRollingOptionHistory(symbol: string, date: string, toDateExclusive?: string, expiryStep: 0|1 = 0, cycle: 'WEEKLY'|'MONTHLY' = 'WEEKLY') {
  const current = session();
  const instrument = await resolveDhanInstrument(symbol);
  const endDate = toDateExclusive || new Date(Date.parse(`${date}T00:00:00Z`)+86400000).toISOString().slice(0,10);
  const resolution=resolveNseIndexOptionExpiry(date,normalizeSymbol(symbol),cycle,expiryStep);
  const providerExpiry=resolution?.providerCycle&&resolution.providerExpiryCode
    ?{expiryFlag:resolution.providerCycle==='WEEKLY'?'WEEK' as const:'MONTH' as const,expiryCode:resolution.providerExpiryCode}
    :{expiryFlag:cycle==='MONTHLY'?'MONTH' as const:'WEEK' as const,expiryCode:dhanRollingExpiryCode(expiryStep)};
  const request = buildDhanRollingOptionRequest({ exchangeSegment:instrument.exchange === 'BSE' ? 'BSE_FNO' : 'NSE_FNO',
    interval:'1',securityId:instrument.securityId,instrument:'OPTIDX',expiry:providerExpiry,
    strike:'ATM',optionType:'CE',fromDate:date,toDate:endDate });
  if (!current) return { endpoint:'POST /v2/charts/rollingoption',request,status:null,errorCode:null,message:'Dhan credentials are not configured.',candleCount:0,firstTimestamp:null,lastTimestamp:null,ohlcvAvailable:false,sample:null };
  const waitMs = Math.max(0,3000-(Date.now()-lastOptionRequestAt));
  if (waitMs) await new Promise(resolve => setTimeout(resolve,waitMs));
  lastOptionRequestAt = Date.now();
  let status: number | null = null; let errorCode: string | null = null; let message: string | null = null; let candleCount = 0;
  let firstTimestamp: string | null = null, lastTimestamp: string | null = null, ohlcvAvailable = false;
  let sample: null | Record<string, number> = null;
  try {
    const response = await fetch(`${DHAN_BASE_URL}/charts/rollingoption`,{method:'POST',headers:authHeaders(),body:JSON.stringify(attachDhanClientId(request,current.clientId))});
    status = response.status;
    const body: any = await response.json().catch(() => null);
    errorCode = body?.errorCode || null;
    if (!response.ok || body?.status === 'failure' || body?.status === 'failed') message = body?.remarks || body?.errorMessage || response.statusText;
    else {
      try {
        const candles = candlesFromResponse(body?.data?.ce,'1m',undefined,symbol);
        candleCount = candles.length;
        firstTimestamp = candles[0]?.time || null; lastTimestamp = candles.at(-1)?.time || null;
        sample = candles[0] ? { open:candles[0].open,high:candles[0].high,low:candles[0].low,close:candles[0].close,volume:candles[0].volume } : null;
        ohlcvAvailable = candles.length > 0 && candles.every(candle => [candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite));
        if (!candleCount) message = 'Dhan returned no candles for the rolling-options probe window.';
      } catch (error) { message = error instanceof Error ? error.message : 'Dhan returned an invalid rolling-options response.'; }
    }
  } catch (error) { message = error instanceof Error ? error.message : 'Dhan rolling-option probe failed.'; }
  const requestLog = { ...request };
  console.info('[Dhan option feasibility]',JSON.stringify({endpoint:'POST /v2/charts/rollingoption',request:requestLog,responseStatus:status,errorCode,candleCount,firstTimestamp,lastTimestamp}));
  recordDhanOptionProbe({endpoint:'POST /v2/charts/rollingoption',request:requestLog,status,errorCode,message,candleCount,contractState:'rolling'});
  return {endpoint:'POST /v2/charts/rollingoption',request:requestLog,status,errorCode,message,candleCount,firstTimestamp,lastTimestamp,ohlcvAvailable,sample};
}

export function getDhanOptionMasterStatus(symbol = 'NIFTY') {
  return latestDhanOptionMasterStatus(normalizeSymbol(symbol));
}

function normalizeSymbol(input: string): string {
  const symbol = input.toUpperCase().trim().replace(/\.(NS|BO)$/i, '');
  if (symbol === 'NIFTY50' || symbol === 'NIFTY 50') return 'NIFTY';
  if (symbol === 'NIFTYBANK' || symbol === 'NIFTY BANK') return 'BANKNIFTY';
  return symbol;
}

export async function resolveDhanInstrument(symbolInput: string, signal?: AbortSignal): Promise<DhanInstrument> {
  const symbol = normalizeSymbol(symbolInput);
  const symbolAliases = symbol === 'TATAMOTORS' ? new Set([symbol, 'TMCV']) : new Set([symbol]);
  const records = await getScripMaster(signal);
  const matches = records.filter((row) => {
    const exchange = row.SEM_EXM_EXCH_ID;
    const segment = row.SEM_SEGMENT;
    const instrumentName = row.SEM_INSTRUMENT_NAME;
    const rowSymbols = [row.SM_SYMBOL_NAME, row.SEM_TRADING_SYMBOL, row.SEM_CUSTOM_SYMBOL].map(normalizeSymbol);
    if (symbol === 'NIFTY' || symbol === 'BANKNIFTY' || symbol === 'FINNIFTY' || symbol === 'MIDCPNIFTY' || symbol === 'SENSEX') {
      return (segment === 'I' || instrumentName === 'INDEX') && rowSymbols.some((candidate) => symbolAliases.has(candidate));
    }
    return exchange === 'NSE' && segment === 'E' && instrumentName === 'EQUITY' &&
      rowSymbols.some((candidate) => symbolAliases.has(candidate));
  });
  const row = matches[0];
  if (!row) throw new Error(`Dhan instrument master has no exact ${symbol} spot instrument.`);
  const segmentCode = row.SEM_SEGMENT;
  const exchangeSegment = segmentCode === 'I' ? 'IDX_I' : row.SEM_EXM_EXCH_ID === 'BSE' ? 'BSE_EQ' : 'NSE_EQ';
  return {
    securityId: row.SEM_SMST_SECURITY_ID,
    exchange: row.SEM_EXM_EXCH_ID,
    exchangeSegment,
    instrument: segmentCode === 'I' ? 'INDEX' : 'EQUITY',
    symbol,
    display: row.SEM_CUSTOM_SYMBOL || row.SEM_TRADING_SYMBOL || symbol,
  };
}

function formatCandleTime(timestamp: number, interval: string): string {
  const date = new Date(timestamp);
  const datePart = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (interval === '1d' || interval === '1w') return datePart;
  const timePart = date.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${datePart} ${timePart}`;
}

export function filterDhanIntradaySessionCandles(candles: Candle[], interval: string, symbol?: string,
  dataKind:'SPOT'|'INDEX_OPTIONS'='SPOT',expiryDateForSession?:(date:string)=>string|null): Candle[] {
  if (interval === '1d' || interval === '1w') return candles;
  return candles.filter((candle) => {
    if(symbol){
      const session=dataKind==='INDEX_OPTIONS'
        ?getIndexOptionTradingSession(symbol,candle.time.slice(0,10),expiryDateForSession?.(candle.time.slice(0,10)))
        :getIndexTradingSession(symbol,candle.time.slice(0,10));
      if((session.kind!=='regular'&&session.kind!=='special')||!session.startTime||!session.endTimeExclusive)return false;
      const clock=candle.time.slice(-5);
      return clock>=session.startTime&&clock<session.endTimeExclusive;
    }
    const clock = candle.time.slice(-5);
    return clock >= '09:15' && clock < '15:30';
  });
}

export interface DhanCandleParseDiagnostics {
  providerTimestamps: number;
  parsedOhlcvCandles: number;
  invalidOhlcvRows: number;
  invalidTimestampRows: number;
  invalidPriceRows: number;
  invalidVolumeRows: number;
  inconsistentOhlcRows: number;
  outOfSessionRows: number;
  duplicateTimestamps: number;
  optionalArrayLengthMismatches: string[];
}

export function parseDhanCandleResponse(body: any, interval: string, contractSymbol?: string, sessionSymbol?: string,
  dataKind:'SPOT'|'INDEX_OPTIONS'='SPOT',expiryDateForSession?:(date:string)=>string|null): {
  candles: Candle[]; diagnostics: DhanCandleParseDiagnostics;
} {
  const payload = body?.data && !Array.isArray(body.data) ? body.data : body;
  const times = payload?.timestamp || payload?.timestamps || [];
  const fields = ['open', 'high', 'low', 'close', 'volume'];
  if (!Array.isArray(times) || !fields.every((field) => Array.isArray(payload?.[field]))) {
    const status=String(body?.status||payload?.status||'unknown').slice(0,40);
    const code=String(body?.errorCode||payload?.errorCode||body?.code||'').slice(0,40);
    const detail=String(body?.remarks||body?.message||body?.errorMessage||payload?.remarks||payload?.message||'').replace(/[\r\n\t]+/g,' ').slice(0,180);
    const suffix=[status!=='unknown'?`status ${status}`:'',code?`code ${code}`:'',detail?`detail: ${detail}`:''].filter(Boolean).join(', ');
    throw new Error(`Dhan candle response did not contain timestamp and OHLCV arrays${suffix?` (${suffix})`:''}. Treating as unavailable; no cache coverage was recorded.`);
  }
  const lengths = { timestamp: times.length, ...Object.fromEntries(fields.map(field => [field, payload[field].length])) };
  if (fields.some(field => payload[field].length !== times.length)) {
    const detail = Object.entries(lengths).map(([field, length]) => `${field}=${length}`).join(', ');
    throw new Error(`Dhan candle response has misaligned required OHLCV arrays (${detail}); refusing to truncate or mark this response covered.`);
  }
  const candles: Candle[] = [];
  let invalidOhlcvRows = 0,invalidTimestampRows=0,invalidPriceRows=0,invalidVolumeRows=0,inconsistentOhlcRows=0;
  let duplicateTimestamps = 0;
  const seenTimestamps = new Set<number>();
  const optionalFields = ['strike', 'spot', 'iv', 'oi'];
  const optionalArrayLengthMismatches = optionalFields.filter(field => Array.isArray(payload?.[field]) && payload[field].length !== times.length)
    .map(field => `${field}=${payload[field].length}/${times.length}`);
  for (let i = 0; i < times.length; i++) {
    const rawTs = Number(times[i]);
    const timestamp = rawTs < 100000000000 ? rawTs * 1000 : rawTs;
    const open = Number(payload.open[i]), high = Number(payload.high[i]);
    const low = Number(payload.low[i]), close = Number(payload.close[i]);
    const rawVolume=payload.volume[i],volume=Number(rawVolume);
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      invalidTimestampRows++;invalidOhlcvRows++;
      continue;
    }
    if (![open,high,low,close].every(Number.isFinite) || [open,high,low,close].some(price=>price<=0)) {
      invalidPriceRows++;invalidOhlcvRows++;
      continue;
    }
    if (rawVolume == null || (typeof rawVolume==='string'&&!rawVolume.trim()) || !Number.isFinite(volume) || volume<0) {
      invalidVolumeRows++;invalidOhlcvRows++;
      continue;
    }
    const epsilon=Math.max(Math.abs(open),Math.abs(high),Math.abs(low),Math.abs(close))*1e-8;
    if (high+epsilon<Math.max(open,close) || low-epsilon>Math.min(open,close) || high+epsilon<low) {
      inconsistentOhlcRows++;invalidOhlcvRows++;
      continue;
    }
    if (seenTimestamps.has(timestamp)) duplicateTimestamps++;
    seenTimestamps.add(timestamp);
    const time = formatCandleTime(timestamp, interval);
    candles.push({
      time, timestamp, open, high, low, close,
      volume,
      ...(contractSymbol ? { contractSymbol } : {}),
      ...(Number.isFinite(Number(payload.strike?.[i])) ? { strike: Number(payload.strike[i]) } : {}),
      ...(Number.isFinite(Number(payload.spot?.[i])) ? { underlyingSpot: Number(payload.spot[i]) } : {}),
      ...(Number.isFinite(Number(payload.iv?.[i])) ? { iv: Number(payload.iv[i]) } : {}),
      ...(Number.isFinite(Number(payload.oi?.[i])) ? { openInterest: Number(payload.oi[i]) } : {}),
    });
  }
  const sorted = candles.sort((a, b) => a.timestamp - b.timestamp);
  const sessionCandles = filterDhanIntradaySessionCandles(sorted,interval,sessionSymbol,dataKind,expiryDateForSession);
  return {
    candles: sessionCandles,
    diagnostics: {
      providerTimestamps: times.length,
      parsedOhlcvCandles: candles.length,
      invalidOhlcvRows,
      invalidTimestampRows,
      invalidPriceRows,
      invalidVolumeRows,
      inconsistentOhlcRows,
      outOfSessionRows: candles.length - sessionCandles.length,
      duplicateTimestamps,
      optionalArrayLengthMismatches,
    },
  };
}

function candlesFromResponse(body: any, interval: string, contractSymbol?: string, sessionSymbol?: string): Candle[] {
  return parseDhanCandleResponse(body, interval, contractSymbol, sessionSymbol).candles;
}

export function dateChunks(from: string, to: string, daysPerChunk: number): Array<{ from: string; to: string }> {
  const chunks: Array<{ from: string; to: string }> = [];
  let cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    const chunkEnd = new Date(Math.min(end.getTime(), cursor.getTime() + (daysPerChunk - 1) * 86400000));
    chunks.push({ from: cursor.toISOString().slice(0, 10), to: chunkEnd.toISOString().slice(0, 10) });
    cursor = new Date(chunkEnd.getTime() + 86400000);
  }
  return chunks;
}

export async function fetchDhanHistoricalCandles(
  symbol: string, interval: string, from: string, to: string, signal?: AbortSignal,
  onChunk?: (range: { from: string; to: string }, candles: Candle[]) => void
): Promise<Candle[]> {
  const instrument = await resolveDhanInstrument(symbol);
  const apiInterval = SUPPORTED_INTERVALS[interval];
  if (!apiInterval) throw new Error(`Dhan history does not support ${interval}.`);
  const intraday = interval !== '1d' && interval !== '1w';
  // Dhan's intraday chart endpoint documents up to 90 days per request; using
  // 30-day chunks multiplied spot-history calls without improving safety.
  const chunks = dateChunks(from, to, intraday ? 90 : 365);
  const candles: Candle[] = [];
  for (const chunk of chunks) {
    throwIfAborted(signal);
    const endpoint = intraday ? '/charts/intraday' : '/charts/historical';
    const firstSession=getIndexTradingSession(symbol,chunk.from),lastSession=getIndexTradingSession(symbol,chunk.to);
    const fromClock=firstSession.kind==='special'?firstSession.startTime||'09:15':'09:15';
    const toClock=lastSession.kind==='special'?lastSession.endTimeExclusive||'15:30':'15:30';
    const payload = await dhanPostWithRetry(endpoint, {
      securityId: instrument.securityId,
      exchangeSegment: instrument.exchangeSegment,
      instrument: instrument.instrument,
      ...(intraday ? { interval: apiInterval, oi: false } : { expiryCode: 0, oi: false }),
      fromDate: intraday ? `${chunk.from} ${fromClock}:00` : chunk.from,
      toDate: intraday ? `${chunk.to} ${toClock}:00` : new Date(new Date(`${chunk.to}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10),
    }, 4, signal);
    const chunkCandles = candlesFromResponse(payload, interval,undefined,symbol)
      .filter((candle) => candle.time.slice(0, 10) >= chunk.from && candle.time.slice(0, 10) <= chunk.to);
    candles.push(...chunkCandles);
    onChunk?.(chunk, chunkCandles);
  }
  const unique = new Map(candles.map((candle) => [candle.timestamp, candle]));
  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/** Persistent SQLite cache for completed underlying history used by repeat option backtests. */
export async function fetchDhanHistoricalCandlesCached(
  symbol: string, interval: string, from: string, to: string, signal?: AbortSignal
): Promise<Candle[]> {
  const key=`DHAN_SPOT:${normalizeSymbol(symbol)}|${interval.toLowerCase()}|${from}|${to}`;
  const previous=spotHistoryFillQueues.get(key)||Promise.resolve();
  let release!:()=>void;
  const turn=new Promise<void>(resolve=>{release=resolve;});
  const queued=previous.then(()=>turn);
  spotHistoryFillQueues.set(key,queued);
  void queued.then(()=>{if(spotHistoryFillQueues.get(key)===queued)spotHistoryFillQueues.delete(key);});
  try {
    await waitForSpotHistoryTurn(previous,signal);
    return await fetchDhanHistoricalCandlesCachedUnlocked(symbol,interval,from,to,signal);
  } finally { release(); }
}

function waitForSpotHistoryTurn(previous:Promise<void>,signal?:AbortSignal):Promise<void>{
  if(!signal)return previous;
  throwIfAborted(signal);
  return new Promise((resolve,reject)=>{
    const cleanup=()=>signal.removeEventListener('abort',onAbort);
    const onAbort=()=>{cleanup();reject(Object.assign(new Error('Historical data request was cancelled.'),{name:'AbortError'}));};
    signal.addEventListener('abort',onAbort,{once:true});
    previous.then(()=>{cleanup();try{throwIfAborted(signal);resolve();}catch(error){reject(error);}},error=>{cleanup();reject(error);});
  });
}

async function fetchDhanHistoricalCandlesCachedUnlocked(
  symbol: string, interval: string, from: string, to: string, signal?: AbortSignal
): Promise<Candle[]> {
  throwIfAborted(signal);
  const cacheKey = `DHAN_SPOT:${normalizeSymbol(symbol)}`;
  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const cached = readFnoOptionSeries(cacheKey, interval, from, to);
  if (cached.covered && to < todayIst) return filterDhanIntradaySessionCandles(cached.candles,interval,symbol);
  const result = new Map(filterDhanIntradaySessionCandles(cached.candles,interval,symbol).map(candle => [candle.timestamp, candle]));
  const completedTo = to < todayIst ? to : new Date(Date.parse(`${todayIst}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  if (from <= completedTo) {
    const ranges = listFnoOptionCoverageRanges(cacheKey, interval);
    for (const gap of missingCalendarRanges(from, completedTo, ranges)) {
      throwIfAborted(signal);
      const downloaded = await fetchDhanHistoricalCandles(symbol, interval, gap.from, gap.to, signal, (chunk, chunkCandles) => {
        for (const candle of chunkCandles) result.set(candle.timestamp, candle);
        // Commit every successful provider chunk so a later cancellation or
        // network failure does not discard already completed historical work.
        if (chunkCandles.length) writeFnoOptionSeries(cacheKey, interval, chunk.from, chunk.to, chunkCandles, 'dhan-api-v2-spot');
      });
      for (const candle of downloaded) result.set(candle.timestamp, candle);
      // An empty response is not evidence that market data coverage is complete.
      if (downloaded.length) writeFnoOptionSeries(cacheKey, interval, gap.from, gap.to, downloaded, 'dhan-api-v2-spot');
    }
  }
  const liveFrom = from > completedTo ? from : new Date(Date.parse(`${completedTo}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  if (liveFrom <= to) {
    for (const candle of await fetchDhanHistoricalCandles(symbol, interval, liveFrom, to, signal)) result.set(candle.timestamp, candle);
  }
  return filterDhanIntradaySessionCandles([...result.values()].filter(candle => candle.time.slice(0, 10) >= from && candle.time.slice(0, 10) <= to)
    .sort((a,b) => a.timestamp-b.timestamp),interval,symbol);
}

/** Rolling-options uses 1-based expiry codes; other Dhan endpoints have separate enums. */
export function dhanRollingExpiryCode(expiryStep: 0|1|2): 1|2|3 {
  if (expiryStep !== 0 && expiryStep !== 1 && expiryStep !== 2) throw new Error('Dhan rolling-options expiry step must be near (0), next (1), or far (2).');
  return (expiryStep + 1) as 1|2|3;
}

function missingCalendarRanges(from: string, to: string, covered: Array<{from:string;to:string}>) {
  const ranges: Array<{from:string;to:string}> = [];
  let cursor = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  for (const range of [...covered].sort((a,b)=>a.from.localeCompare(b.from))) {
    const rangeStart = Date.parse(`${range.from}T00:00:00Z`), rangeEnd = Date.parse(`${range.to}T00:00:00Z`);
    if (!Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd) || rangeEnd < cursor || rangeStart > end) continue;
    if (rangeStart > cursor) ranges.push({from:new Date(cursor).toISOString().slice(0,10),to:new Date(Math.min(end,rangeStart-86400000)).toISOString().slice(0,10)});
    cursor = Math.max(cursor, rangeEnd + 86400000);
    if (cursor > end) break;
  }
  if (cursor <= end) ranges.push({from:new Date(cursor).toISOString().slice(0,10),to});
  return ranges;
}

function dhanExpiry(leg: any): { expiryFlag: 'WEEK' | 'MONTH'; expiryCode: 1|2 } {
  const expiry = String(leg?.expiryType || leg?.expiry || 'CURRENT_WEEKLY').trim().toUpperCase();
  if (!['CURRENT_WEEKLY','NEXT_WEEKLY','CURRENT_MONTHLY','NEXT_MONTHLY'].includes(expiry)) throw new Error(`Unsupported Dhan rolling-options expiry selection: ${expiry || '(empty)'}.`);
  const monthly = expiry.includes('MONTH');
  const next = expiry.startsWith('NEXT_') || expiry === 'NEXT';
  const expiryCode = dhanRollingExpiryCode(next ? 1 : 0) as 1|2;
  return { expiryFlag: monthly ? 'MONTH' : 'WEEK', expiryCode };
}

export function dhanRollingSeriesCacheKey(symbolInput: string, cycle: 'WEEKLY'|'MONTHLY', optionType: 'CE'|'PE', offset: number, expiryStep: 0|1 = 0) {
  const expiry = cycle === 'WEEKLY' ? { expiryFlag:'WEEK',expiryCode:expiryStep } : { expiryFlag:'MONTH',expiryCode:expiryStep };
  const strike = offset === 0 ? 'ATM' : `ATM${offset > 0 ? '+' : ''}${offset}`;
  return `DHAN_SESSION_V8:${normalizeSymbol(symbolInput)}:${expiry.expiryFlag}:${expiry.expiryCode}:${strike}:${optionType}`;
}

export function groupDhanTradingDateRanges(inputDates: readonly string[], maxCalendarDays = 2): Array<{ from: string; to: string; sessions: string[] }> {
  const dates = [...new Set(inputDates)].filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  const groups: Array<{ from: string; to: string; sessions: string[] }> = [];
  const limit=Math.max(1,Math.floor(maxCalendarDays));
  let current:string[]=[];
  for(const date of dates){
    const first=current[0];
    if(first&&Date.parse(`${date}T00:00:00Z`)-Date.parse(`${first}T00:00:00Z`) >= limit*86400000){
      groups.push({from:first,to:current.at(-1)!,sessions:current});current=[];
    }
    current.push(date);
  }
  if(current.length){const first=current[0];groups.push({from:first,to:current.at(-1)!,sessions:current});}
  return groups;
}

function dhanStrike(leg: any, maxOffset: number): string {
  const criterion = String(leg.strikeSelection || leg.strikeCriteria || 'ATM').toUpperCase();
  if (/^ATM(?:[+-]\d+)?$/.test(criterion)) {
    const match = criterion.match(/^ATM([+-])(\d+)$/);
    if (!match) return 'ATM';
    const count = Number(match[2]);
    if (count > maxOffset) throw new Error(`Dhan rolling option history supports a maximum ATM offset of ${maxOffset} for this instrument.`);
    return `${criterion.startsWith('ATM-') ? 'ATM-' : 'ATM+'}${count}`;
  }
  if (criterion === 'STRIKE_TYPE') throw new Error('Select an explicit ATM, ITM, or OTM strike. Dhan rolling history does not infer absolute strike selection.');
  if (criterion === 'POINTS_OFFSET') throw new Error('Exact strike history requires stored contract candles; Dhan rolling history only supports ATM, ITM, or OTM offsets.');
  if (criterion === 'PREMIUM_CLOSEST' || criterion === 'DELTA_CLOSEST') {
    throw new Error(`Dhan rolling option history cannot select ${criterion} by historical premium/delta. Choose ATM, ITM, or OTM strike criteria; no premium proxy was used.`);
  }
  const type = String(leg.optionType || '').toUpperCase();
  const put = type === 'PE' || type === 'PUT';
  const itm = criterion.startsWith('ITM');
  const count = Math.max(1, Number(criterion.match(/\d+/)?.[0] || 1));
  if (count > maxOffset) throw new Error(`Dhan rolling option history supports a maximum ATM offset of ${maxOffset} for this instrument.`);
  const positiveOffset = itm ? put : !put;
  return `ATM${positiveOffset ? '+' : '-'}${count}`;
}

export function buildDhanRollingOptionRequest(params: {
  exchangeSegment: string; interval: string; securityId: number | string; instrument: string;
  expiry: { expiryFlag: 'WEEK' | 'MONTH'; expiryCode: number }; strike: string;
  optionType: 'CE' | 'PE'; fromDate: string; toDate: string;
}) {
  const validDate=(value:string)=>{const parsed=Date.parse(`${value}T00:00:00Z`);return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;};
  if (!params.exchangeSegment || !String(params.securityId).trim() || !params.instrument || !['WEEK','MONTH'].includes(params.expiry.expiryFlag) ||
      ![1,2,3].includes(params.expiry.expiryCode) || !/^ATM(?:[+-]\d+)?$/.test(params.strike) || !['CE','PE'].includes(params.optionType) ||
      !validDate(params.fromDate) || !validDate(params.toDate) || params.fromDate > params.toDate ||
      !Number.isFinite(Number(params.interval)) || Number(params.interval) <= 0) {
    throw new Error('Invalid Dhan rolling-options request: validate instrument, WEEK/MONTH expiry, expiryCode 1–3, ATM strike, option side, interval, and date range.');
  }
  return {
    exchangeSegment: params.exchangeSegment,
    interval: Number(params.interval),
    securityId: String(params.securityId),
    instrument: params.instrument,
    expiryFlag: params.expiry.expiryFlag,
    // Support-confirmed rolling-options mapping: 1=near, 2=next, 3=far.
    expiryCode: Number(params.expiry.expiryCode),
    strike: params.strike,
    drvOptionType: params.optionType === 'CE' ? 'CALL' : 'PUT',
    requiredData: ['open', 'high', 'low', 'close', 'iv', 'volume', 'strike', 'oi', 'spot'],
    fromDate: params.fromDate,
    toDate: params.toDate,
  };
}

export async function fetchDhanExpiredOptionCandles(
  symbol: string, leg: any, from: string, to: string, interval: string, tradingDates: readonly string[], signal?: AbortSignal,
  expectedCandles?: readonly Pick<Candle, 'time'|'timestamp'>[],
  onProgress?: (progress: { completed: number; total: number; from: string; to: string }) => void,
  onCandles?: (batch: { from: string; to: string; candles: Candle[]; diagnostics: DhanCandleParseDiagnostics }) => void
): Promise<Candle[]> {
  throwIfAborted(signal);
  const apiInterval = SUPPORTED_INTERVALS[interval];
  if (!apiInterval || apiInterval === 'day') throw new Error(`Dhan rolling option endpoint does not support ${interval} candles.`);
  const configuredExpiry = dhanExpiry(leg);
  const type = String(leg.optionType || '').toUpperCase();
  if (type !== 'CE' && type !== 'PE') throw new Error('Dhan expired option history requires a CE or PE leg.');
  const normalizedSymbol = normalizeSymbol(symbol);
  const isIndex = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'].includes(normalizedSymbol);
  const strike = dhanStrike(leg, isIndex ? 10 : 3);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('Select a valid F&O history date range. The start date must be on or before the end date.');
  }
  // Version the key because earlier cache records were filled using only one
  // of the sessions returned by Dhan's inclusive two-date response.
  const side = type as 'CE'|'PE';
  const cycle = configuredExpiry.expiryFlag === 'WEEK' ? 'WEEKLY' : 'MONTHLY';
  const offsetMatch = strike.match(/^ATM([+-])(\d+)$/);
  const offset = offsetMatch ? Number(offsetMatch[2]) * (offsetMatch[1] === '-' ? -1 : 1) : 0;
  const expiryStep: 0|1 = String(leg.expiryType || '').startsWith('NEXT_') ? 1 : 0;
  const seriesKey = dhanRollingSeriesCacheKey(normalizedSymbol,cycle,side,offset,expiryStep);
  const instrument = await resolveDhanInstrument(symbol);
  const sessions = [...new Set(tradingDates)]
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= from && date <= to)
    .sort();
  const rangeStart = Date.parse(`${from}T00:00:00.000Z`);
  const rangeEnd = Date.parse(`${to}T23:59:59.999Z`);
  // Read the cached window and coverage index once. Opening SQLite once per
  // trading session made warm multi-month/year backtests spend most of their
  // preparation time on connection and schema setup.
  const cachedWindow=readFnoOptionSeries(seriesKey,interval,from,to);
  const normalizedRows=onCandles?readDhanHistoricalOptionRows({underlying:normalizedSymbol,from,to,interval,offsets:[offset],optionTypes:[side],expiryCycle:cycle,expiryStep})
    .filter(row=>{
      if(!isVerifiedDhanHistoricalOptionRow(row))return false;
      if(row.dataSource!=='dhan-rolling')return true;
      const expected=resolveNseIndexOptionExpiry(row.time.slice(0,10),normalizedSymbol,cycle,expiryStep);
      return Boolean(expected&&row.expiryDate===expected.expiryDate);
    }):[];
  const normalizedCandles:Candle[]=normalizedRows.map(row=>({time:row.time,timestamp:row.timestamp,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume,
    contractSymbol:row.providerContractId||`DHAN_ROLLING:${cycle}:${expiryStep}:${side}:${offset}`,underlying:row.underlying,optionType:row.optionType,
    expiryCycle:row.expiryCycle,expiryStep:row.expiryStep??0,atmOffset:row.atmOffset,dataSource:row.dataSource,
    expiryDate:row.expiryDate,strike:row.strike,
    underlyingSpot:row.underlyingSpot,...(row.impliedVolatilityPercent!==undefined?{iv:row.impliedVolatilityPercent}:{})}));
  const coverageRanges=onCandles
    ? [...listFnoOptionCoverageRanges(seriesKey,interval),...listDhanHistoricalOptionCoverage({underlying:normalizedSymbol,interval,expiryCycle:cycle,expiryStep,optionType:side,atmOffset:offset})]
    : listFnoOptionCoverageRanges(seriesKey,interval);
  const expectedTimestampsByDate=new Map<string,Set<number>>();
  for(const candle of expectedCandles||[]){
    const date=candle.time.slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!sessions.includes(date))continue;
    const timestamps=expectedTimestampsByDate.get(date)||new Set<number>();
    timestamps.add(candle.timestamp);
    expectedTimestampsByDate.set(date,timestamps);
  }
  const cachedTimestampsByDate=new Map<string,Set<number>>();
  for(const candle of [...cachedWindow.candles,...normalizedCandles]){
    const date=candle.time.slice(0,10);
    const timestamps=cachedTimestampsByDate.get(date)||new Set<number>();
    timestamps.add(candle.timestamp);
    cachedTimestampsByDate.set(date,timestamps);
  }
  const cachedDates=new Set(sessions.filter(date=>{
    const covered=coverageRanges.some(range=>range.from<=date&&range.to>=date);
    if(!covered)return false;
    const expected=expectedTimestampsByDate.get(date);
    if(!expected?.size)return true;
    const present=cachedTimestampsByDate.get(date);
    return Boolean(present&&[...expected].every(timestamp=>present.has(timestamp)));
  }));
  // Keep partial cached bars available while re-fetching incomplete sessions.
  const candles: Candle[] = [...new Map([...cachedWindow.candles,...normalizedCandles]
    .filter(candle=>sessions.includes(candle.time.slice(0,10))).map(candle=>[candle.timestamp,candle])).values()];
  const missingDates = sessions.filter(date => !cachedDates.has(date));
  // Dhan can return DH-905 for multi-session rolling-option backfills even
  // inside its documented 30-day range. Start with one trading session per
  // request so a provider rejection cannot hold an entire month task open.
  const ranges = groupDhanTradingDateRanges(missingDates,1);
  const fetchRange=async(range:{from:string;to:string;sessions:string[]})=>{
    throwIfAborted(signal);
    const toDate=range.sessions.length>1?range.to:new Date(Date.parse(`${range.from}T00:00:00Z`)+86400000).toISOString().slice(0,10);
    const expiryResolution=resolveNseIndexOptionExpiry(range.from,normalizedSymbol,cycle,expiryStep);
    const providerExpiry=expiryResolution?.providerCycle&&expiryResolution.providerExpiryCode
      ?{expiryFlag:expiryResolution.providerCycle==='WEEKLY'?'WEEK' as const:'MONTH' as const,expiryCode:expiryResolution.providerExpiryCode}
      :configuredExpiry;
    const request=buildDhanRollingOptionRequest({exchangeSegment:instrument.exchange==='BSE'?'BSE_FNO':'NSE_FNO',interval:apiInterval,
      securityId:String(instrument.securityId),instrument:instrument.instrument==='INDEX'?'OPTIDX':'OPTSTK',expiry:providerExpiry,strike,optionType:type,
      fromDate:range.from,toDate});
    const key=JSON.stringify(request);
    if(rejectedRollingRequests.has(key))throw new Error('Dhan previously rejected this exact rolling-options request with DH-905 in this server session; duplicate invalid request suppressed.');
    let payload:any;
    try{payload=await dhanPostWithRetry('/charts/rollingoption',request,4,signal);}
    catch(error){
      const detail=error instanceof Error?error.message:String(error);
      if(/DH-905/i.test(detail)){
        if(rejectedRollingRequests.size>=500)rejectedRollingRequests.clear();
        rejectedRollingRequests.add(key);
        recordDhanOptionProbe({endpoint:'POST /v2/charts/rollingoption',request,status:400,errorCode:'DH-905',
          message:`Provider rejected rolling-history window ${range.from} through ${range.to}.`,candleCount:0,contractState:'rolling'});
      }
      throw error;
    }
    const sideData=payload?.data?.[type==='CE'?'ce':'pe'];
    const parsed=sideData?parseDhanCandleResponse(sideData,interval,seriesKey,normalizedSymbol,'INDEX_OPTIONS',date=>
      resolveNseIndexOptionExpiry(date,normalizedSymbol,cycle,expiryStep)?.expiryDate||null):{
      candles:[],diagnostics:{providerTimestamps:0,parsedOhlcvCandles:0,invalidOhlcvRows:0,invalidTimestampRows:0,invalidPriceRows:0,
        invalidVolumeRows:0,inconsistentOhlcRows:0,outOfSessionRows:0,duplicateTimestamps:0,optionalArrayLengthMismatches:[]},
    };
    const returned=parsed.candles.map(candle=>{
      const sessionDate=candle.time.slice(0,10);
      const expiryResolution=resolveNseIndexOptionExpiry(sessionDate,normalizedSymbol,cycle,expiryStep);
      const contractIdentity=dhanRollingContractIdentity({sessionDate,symbol:normalizedSymbol,cycle,expiryStep,optionType:side,atmOffset:offset});
      return expiryResolution&&contractIdentity?{...candle,contractSymbol:contractIdentity,expiryDate:expiryResolution.expiryDate,
        underlying:normalizedSymbol,optionType:side,expiryCycle:cycle,expiryStep,atmOffset:offset,dataSource:'dhan-rolling'}:candle;
    });
    const rangeCandles:Candle[]=[];
    const sessionWrites:Array<{rangeFrom:string;rangeTo:string;candles:Candle[]}>=[];
    for(const date of range.sessions){
      const dayCandles=returned.filter(candle=>candle.time.slice(0,10)===date&&candle.timestamp>=rangeStart&&candle.timestamp<=rangeEnd);
      if(dayCandles.length)sessionWrites.push({rangeFrom:date,rangeTo:date,candles:dayCandles});
      rangeCandles.push(...dayCandles);candles.push(...dayCandles);
    }
    if(onCandles)onCandles({from:range.from,to:range.to,candles:rangeCandles,diagnostics:parsed.diagnostics});
    else if(sessionWrites.length)writeFnoOptionSeriesSegments(seriesKey,interval,sessionWrites,'dhan-api-v2');
  };
  for (let rangeIndex=0;rangeIndex<ranges.length;rangeIndex++) {
    const range=ranges[rangeIndex];
    throwIfAborted(signal);
    onProgress?.({completed:rangeIndex,total:ranges.length,from:range.from,to:range.to});
    try{await fetchRange(range);}
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if(range.sessions.length<2||!(/DH-905|missing or invalid request/i.test(detail)))throw error;
      for(const smaller of groupDhanTradingDateRanges(range.sessions,2)){
        try{await fetchRange(smaller);}
        catch(smallerError){
          const smallerDetail=smallerError instanceof Error?smallerError.message:String(smallerError);
          if(smaller.sessions.length<2||!(/DH-905|missing or invalid request/i.test(smallerDetail)))throw smallerError;
          for(const single of groupDhanTradingDateRanges(smaller.sessions,1))await fetchRange(single);
        }
      }
    }
    onProgress?.({completed:rangeIndex+1,total:ranges.length,from:range.from,to:range.to});
  }
  const unique = [...new Map(candles.filter(candle => candle.timestamp >= rangeStart && candle.timestamp <= rangeEnd)
    .map(candle => [candle.timestamp, candle])).values()].sort((a, b) => a.timestamp - b.timestamp);
  return unique;
}

export async function fetchDhanQuotes() {
  const requestSignal = AbortSignal.timeout(10_000);
  const resolved = await Promise.allSettled(Object.keys(INSTRUMENT_REGISTRY).map(async (symbol) => ({
    meta: INSTRUMENT_REGISTRY[symbol], instrument: await resolveDhanInstrument(symbol, requestSignal),
  })));
  const instruments = resolved.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
  if (!instruments.length) {
    const reasons = [...new Set(resolved.flatMap((item) => item.status === 'rejected'
      ? [item.reason instanceof Error ? item.reason.message : String(item.reason)] : []))].slice(0, 3);
    throw new Error(`Dhan could not resolve configured quote instruments${reasons.length ? `: ${reasons.join(' | ')}` : '.'}`);
  }
  const grouped: Record<string, number[]> = {};
  for (const { instrument } of instruments) {
    (grouped[instrument.exchangeSegment] ||= []).push(Number(instrument.securityId));
  }
  const payload = await dhanPost('/marketfeed/ohlc', grouped, requestSignal);
  const data = payload?.data || {};
  return instruments.flatMap(({ meta, instrument }) => {
    const quote = data?.[instrument.exchangeSegment]?.[instrument.securityId];
    const ohlc = quote?.ohlc;
    const lastPrice = Number(quote?.last_price);
    const open = Number(ohlc?.open), high = Number(ohlc?.high), low = Number(ohlc?.low), prevClose = Number(ohlc?.close);
    // Dhan returns a valid last price with zero OHLC fields while the exchange
    // is closed / before the session opens. Preserve that last price instead
    // of discarding every instrument; zero OHLC remains explicitly unavailable.
    if (![lastPrice, prevClose].every(Number.isFinite) || lastPrice <= 0 || prevClose <= 0 ||
        ![open, high, low].every(Number.isFinite)) return [];
    const change = Number((lastPrice - prevClose).toFixed(2));
    return [{
      symbol: instrument.symbol, name: meta.name, segment: meta.segment,
      lastPrice, change, changePercent: Number((change / (prevClose || 1) * 100).toFixed(2)),
      high, low, open, prevClose,
      volume: 'N/A', lotSize: meta.lotSize, strikeStep: meta.strikeStep,
      updatedAt: new Date().toISOString(), source: 'dhan-api-v2',
    }];
  });
}

/** Resolve the same canonical underlyings used by the REST quote snapshot for persistent WebSocket subscriptions. */
export async function resolveDhanLiveQuoteInstruments(signal?: AbortSignal): Promise<Array<{
  symbol: string; name: string; segment: string; lotSize: number; strikeStep: number;
  exchangeSegment: string; securityId: string;
}>> {
  const resolved = await Promise.allSettled(Object.keys(INSTRUMENT_REGISTRY).map(async (symbol) => ({
    meta: INSTRUMENT_REGISTRY[symbol], instrument: await resolveDhanInstrument(symbol, signal),
  })));
  const result = resolved.flatMap((item) => item.status === 'fulfilled' ? [{
    symbol: item.value.instrument.symbol,
    name: item.value.meta.name,
    segment: item.value.meta.segment,
    lotSize: item.value.meta.lotSize,
    strikeStep: item.value.meta.strikeStep,
    exchangeSegment: item.value.instrument.exchangeSegment,
    securityId: String(item.value.instrument.securityId),
  }] : []);
  if (!result.length) {
    const reasons = [...new Set(resolved.flatMap((item) => item.status === 'rejected'
      ? [item.reason instanceof Error ? item.reason.message : String(item.reason)] : []))].slice(0, 3);
    throw new Error(`Dhan could not resolve configured quote instruments${reasons.length ? `: ${reasons.join(' | ')}` : '.'}`);
  }
  return result;
}

export interface LiveOptionQuote {
  strike: number;
  optionType: 'CE' | 'PE';
  securityId: string;
  lastPrice: number;
  bid: number;
  ask: number;
  volume: number;
  openInterest: number;
  impliedVolatility: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

async function resolveOptionUnderlying(symbol: string) {
  const instrument = await resolveDhanInstrument(symbol);
  if (instrument.exchangeSegment !== 'IDX_I' && instrument.exchangeSegment !== 'NSE_EQ' && instrument.exchangeSegment !== 'BSE_EQ') {
    throw new Error(`Live option chain is not available for ${symbol}.`);
  }
  return instrument;
}

export async function fetchDhanOptionExpiries(symbol: string): Promise<string[]> {
  const instrument = await resolveOptionUnderlying(symbol);
  const payload = await dhanOptionPost('/optionchain/expirylist', {
    UnderlyingScrip: Number(instrument.securityId),
    UnderlyingSeg: instrument.exchangeSegment,
  });
  const dates: unknown = payload?.data;
  if (!Array.isArray(dates)) throw new Error('The market data service returned an invalid option expiry list.');
  return dates.filter((date): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date));
}

export async function fetchDhanOptionChain(symbol: string, expiry: string): Promise<{
  symbol: string; expiry: string; underlyingPrice: number; quotes: LiveOptionQuote[];
  /** Server receipt time, not the exchange quote time: the REST option-chain payload has no quote timestamp. */
  receivedAt: string; updatedAt: string; timestampQuality: 'RESPONSE_RECEIVED_ONLY';
}> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(Date.parse(`${expiry}T00:00:00Z`))) {
    throw new Error('Select a valid option expiry date.');
  }
  const instrument = await resolveOptionUnderlying(symbol);
  const payload = await dhanOptionPost('/optionchain', {
    UnderlyingScrip: Number(instrument.securityId),
    UnderlyingSeg: instrument.exchangeSegment,
    Expiry: expiry,
  });
  const data = payload?.data;
  const underlyingPrice = Number(data?.last_price);
  if (!Number.isFinite(underlyingPrice) || underlyingPrice <= 0 || !data?.oc || typeof data.oc !== 'object') {
    throw new Error('The market data service returned an incomplete option chain.');
  }
  const quotes: LiveOptionQuote[] = [];
  for (const [strikeText, sides] of Object.entries(data.oc as Record<string, any>)) {
    const strike = Number(strikeText);
    if (!Number.isFinite(strike)) continue;
    for (const [side, type] of [['ce', 'CE'], ['pe', 'PE']] as const) {
      const option = sides?.[side];
      const lastPrice = Number(option?.last_price);
      if (!option || !Number.isFinite(lastPrice) || lastPrice <= 0) continue;
      const greeks = option.greeks || {};
      quotes.push({
        strike, optionType: type, securityId: String(option.security_id || ''), lastPrice,
        bid: Number(option.top_bid_price) || 0, ask: Number(option.top_ask_price) || 0,
        volume: Number(option.volume) || 0, openInterest: Number(option.oi) || 0,
        impliedVolatility: Number(option.implied_volatility) || 0,
        delta: Number(greeks.delta) || 0, gamma: Number(greeks.gamma) || 0,
        theta: Number(greeks.theta) || 0, vega: Number(greeks.vega) || 0,
      });
    }
  }
  const receivedAt = new Date().toISOString();
  return { symbol: instrument.symbol, expiry, underlyingPrice, quotes, receivedAt, updatedAt: receivedAt,
    timestampQuality: 'RESPONSE_RECEIVED_ONLY' };
}

export async function testDhanHandshake() {
  const startedAt = Date.now();
  const current = session();
  if (!current) throw new Error('Dhan Client ID and Access Token are not configured.');
  const profileResponse = await fetch(`${DHAN_BASE_URL}/profile`, {
    headers: { 'access-token': current.accessToken, Accept: 'application/json' },
  });
  const profile: any = await profileResponse.json().catch(() => null);
  if (!profileResponse.ok) throw new Error(profile?.remarks || profile?.message || `Dhan profile check failed (HTTP ${profileResponse.status}).`);
  if (profile?.dataPlan && String(profile.dataPlan).toLowerCase() !== 'active') {
    throw new Error(`Dhan account data plan status is ${profile.dataPlan}. Subscribe to Data APIs to load quotes and history.`);
  }
  const instrument = await resolveDhanInstrument('NIFTY');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const response = await dhanPost('/charts/intraday', {
    securityId: instrument.securityId, exchangeSegment: instrument.exchangeSegment,
    instrument: instrument.instrument, interval: '1', oi: false,
    fromDate: `${today} 09:15:00`, toDate: `${today} 15:30:00`,
  });
  const count = candlesFromResponse(response, '1m').length;
  return { success: true, latencyMs: Date.now() - startedAt, message: `Dhan account verified (${profile?.dataPlan || 'Data APIs'}); history endpoint responded with ${count} current-session candles.`, candles: count, status: getDhanSummary() };
}

