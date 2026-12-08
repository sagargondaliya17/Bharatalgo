import express, { NextFunction, Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  fetchDhanExpiredOptionCandles,
  fetchDhanIndividualOptionCandles,
  fetchDhanHistoricalCandles,
  fetchDhanHistoricalCandlesCached,
  filterDhanIntradaySessionCandles,
  fetchDhanOptionChain,
  fetchDhanOptionExpiries,
  fetchDhanQuotes,
  resolveDhanLiveQuoteInstruments,
  getDhanOptionContracts,
  getDhanOptionMasterDiagnostics,
  getDhanOptionMasterStatus,
  dhanIndividualSeriesCacheKey,
  dhanRollingSeriesCacheKey,
  groupDhanTradingDateRanges,
  dateChunks,
  dhanAtmStrike,
  dhanOptionStrikeInterval,
  probeDhanOptionContractHistory,
  probeDhanRollingOptionHistory,
  getDhanSummary,
  describeDhanAuthenticationFailure,
  getDhanMarketFeedCredentials,
  invalidateDhanSessionCache,
  initializeDhanService,
  isDhanConfigured,
  renewDhanAccessToken,
  saveDhanCredentials,
  testDhanHandshake,
} from './src/core/dhanService';
import {
  getOrUpdateCandles,
  clampRangeForInterval,
  listCachedFiles,
  formatCandleTime,
  appendRealTimeCandle,
  readCachedCandles,
  writeCachedCandles,
  mergeAndAppendCandles,
} from './src/core/candleStore';
import {
  DataBrokerProvider,
  getOfficialNseLotSize,
  STRIKE_STEPS,
} from './src/core/calculations';
import { getOptionSnapshotCollectorConfig, optionSnapshotStatus, readOptionSnapshots, saveOptionSnapshot, saveOptionSnapshotCollectorConfig, OptionSnapshotRow } from './src/core/optionSnapshotStore';
import { createOrReuseActiveExportJob, getExportJob, listRecoverableExportJobs, updateExportJob } from './src/core/adminExportJobStore';
import { countUnmappedHistoricalOptionRows, createHistoricalOptionImport, getHistoricalOptionImport, historicalOptionArchiveStatus, listRecoverableHistoricalOptionImports, readHistoricalOptionRows, updateHistoricalOptionImport } from './src/core/historicalOptionArchiveStore';
import { resumeHistoricalOptionImports, runHistoricalOptionImport } from './src/core/historicalOptionArchiveImporter';
import { buildDhanOptionFeasibility, dhanFiveYearApiStart, expiryForSession, indexOptionCycleUnavailableReason, isSupportedDhanIndexOptionSymbol, RetrievalMode } from './src/core/dhanOptionFeasibility';
import {
  getDhanOptionProbeLogs,
  getDhanOptionTaskFailures,
  getUnfinishedDhanOptionTasks,
  markOrphanedDhanOptionTasks,
  getDhanOptionDatabaseOverview,
  isVerifiedDhanHistoricalOptionRow,
  reconcileDhanOptionDayCompleteness,
  listDhanHistoricalOptionCoverage,
  readDhanOptionContracts,
  listDhanHistoricalOptionExportGroups,
  readDhanHistoricalOptionRows,
  countDhanHistoricalOptionConflicts,
  deleteDhanHistoricalOptionRows,
  summarizeDhanHistoricalOptionDataset,
  streamDhanHistoricalOptionRows,
  storeDhanHistoricalOptionRows,
  summarizeDhanHistoricalOptionCoverage,
  recordDhanHistoricalOptionGapBatch,
  listDhanHistoricalOptionGaps,
  summarizeDhanHistoricalOptionGaps,
  updateDhanOptionTask,
} from './src/core/dhanHistoricalOptionStore';
import { finishAdminActivity, listAdminActivityEvents, startAdminActivity, updateAdminActivity } from './src/core/adminActivityLog';
import { getDataDirectory, getDataRoot } from './src/core/dataDirectory';
import { buildDhanOptionContractPlan, buildDhanOptionRows, buildDhanRollingOptionRows, buildDhanRollingOptionRowsWithDiagnostics, formatDhanOptionTxtRow } from './src/core/dhanHistoricalOptionEngine';
import { expiryForSession } from './src/core/dhanOptionFeasibility';
import { resolveNseIndexOptionExpiry } from './src/core/historicalIndexExpiryCalendar';
import { expiryForStoredSession, filterVerifiedOptionContractCandles, findMissingExpectedCandles, findMissingExpectedTimestamps, selectStoredOptionCandlesForLeg } from './src/core/historicalOptionBacktest';
import { isSupportedHistoricalOptionInterval, validateHistoricalOptionBacktestRequest } from './src/core/historicalOptionRequest';
import { listFnoOptionCoverageRanges, readFnoOptionSeries, writeFnoOptionSeries } from './src/core/fnoTimeSeriesStore';
import { checkSqliteDatabaseFile } from './src/core/sqliteHealth';
import { pruneOperationalLogs } from './src/core/operationalLogRetention';
import { expectedIndexOptionSessionCandles, expectedIndexSessionCandles, listIndexTradingSessions } from './src/core/nseTradingSessions';
import { datesMissingOptionCoverage, findMissingOptionSeriesMinutes, isOptionDateCovered, isOptionRangeCovered } from './src/core/historicalOptionCoveragePlan';
import { getPaperTradingState, listPaperTradingStates, readPaperRuntimeCandles, savePaperRuntimeCandle, savePaperTradingState, savePaperTradingStateAndHalt, setPaperEngineHalted } from './src/core/paperTradingStore';
import { mergePaperRuntimeState, normalizePaperTradingPayload } from './src/core/paperTradingState';
import { getUserWorkspaceState, saveUserWorkspaceState } from './src/core/userWorkspaceStore';
import { normalizeUserWorkspacePayload } from './src/core/userWorkspaceState';
import { PaperQuoteCandleBuilder, aggregateCompletePaperCandles } from './src/core/paperQuoteCandleBuilder';
import { advancePaperBotOnSampleCandles } from './src/core/paperTradingWorker';
import { applyPaperDailyLossLimit } from './src/core/paperTradingRisk';
import { applyPaperKillSwitch } from './src/core/paperTradingControls';
import { brokerCredentialEncryptionConfigured, deleteBrokerCredentials, getBrokerConnectionStatus, getDhanCredentials, saveDhanCredentials as saveEncryptedDhanCredentials } from './src/core/brokerCredentialStore';
import { DhanExecutionAdapter, DhanExecutionApiError, type DhanExchangeSegment } from './src/core/dhanExecutionAdapter';
import { DhanQuoteStreamManager, fetchTimestampedDhanOptionChains, type TimestampedDhanQuote } from './src/core/dhanLiveMarketFeed';
import { assessDhanOrderIpReadiness } from './src/core/dhanOrderReadiness';
import { buildDhanAccountReadModel } from './src/core/dhanAccountReadModel';
import { assessLiveDailyLoss } from './src/core/liveDailyRisk';
import {
  confirmLiveOrderPreviewGroup,
  createLiveOrderPreviewGroup,
  getLiveExecutionControl,
  listLiveOrderEvents,
  listLiveOrderIntents,
  listLiveOrderIntentGroup,
  setLiveExecutionHalted,
} from './src/core/liveExecutionStore';
import { dispatchConfirmedLiveOrderGroup, reconcileUnknownLiveOrderIntent } from './src/core/liveExecutionCoordinator';
import { indicativeOptionExecutionPrice } from './src/core/liveOrderPreview';
import { resolvePaperOptionLeg, type PaperOptionQuote, type PaperResolvedOptionContract } from './src/core/paperOptionContractResolver';
import {
  clearFyersRuntimeSession,
  exchangeFyersAuthCode,
  fetchFyersExpiredOptionOffsetSeries,
  getFyersExpiredFnoQuotaStatus,
  getFyersSummary,
  isFyersConfigured,
  testFyersHandshake,
} from './src/core/fyersService';
import { evaluateFyersSessionHealth } from './src/core/fyersTokenGuard';
import { getKotakNeoSummary, testKotakNeoHandshake } from './src/core/kotakNeoService';
import { makeZip, ZipEntry } from './src/core/zipArchive';
import { StreamingZipEntry, writeStreamingZip } from './src/core/streamZipArchive';
import {
  aggregateCandles,
  aggregateMinuteCandles,
  normalizeTimeframe,
  ValidTimeframe,
} from './src/core/realMarketDataEngine';
import { parseStrategyPromptFallback } from './src/core/strategyPromptParser';
import { getExpectedBarsForRange } from './src/core/marketDataRanges';
import {
  analyzeStrategyDataInterval,
  orderLegsBuyFirst,
} from './src/core/executionGuards';
import { Candle, ExecutedTrade, PaperBot, StrategyOptionLeg } from './src/types/trading';
import {
  bootstrapAdminFromEnvironment,
  clearSessionCookie,
  changeSessionPassword,
  createBrokerLinkRequest,
  destroySession,
  getSessionUser,
  loginAccount,
  listAccounts,
  listBrokerLinkRequests,
  markBrokerLinkRequestReviewed,
  setAccountTier,
  registerAccount,
  verifySessionPassword,
} from './src/core/authService';

const serverEntryDirectory=path.dirname(fileURLToPath(import.meta.url));
const loadedDotenv = dotenv.config({path:path.join(serverEntryDirectory,'.env')});
let lastDotenvDhanCredentials = {
  clientId: loadedDotenv.parsed?.DHAN_CLIENT_ID,
  accessToken: loadedDotenv.parsed?.DHAN_ACCESS_TOKEN,
};

/** Pick up Dhan-only .env edits made while the dev server is running. Preserve shell/container overrides. */
function refreshManagedDhanEnvironment(): boolean {
  try {
    const envPath = path.join(serverEntryDirectory, '.env');
    const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    const clientId = parsed.DHAN_CLIENT_ID;
    const accessToken = parsed.DHAN_ACCESS_TOKEN;
    let changed = false;
    if (process.env.DHAN_CLIENT_ID === lastDotenvDhanCredentials.clientId || process.env.DHAN_CLIENT_ID === undefined) {
      if (clientId === undefined) delete process.env.DHAN_CLIENT_ID;
      else process.env.DHAN_CLIENT_ID = clientId;
      changed ||= process.env.DHAN_CLIENT_ID !== lastDotenvDhanCredentials.clientId;
    }
    if (process.env.DHAN_ACCESS_TOKEN === lastDotenvDhanCredentials.accessToken || process.env.DHAN_ACCESS_TOKEN === undefined) {
      if (accessToken === undefined) delete process.env.DHAN_ACCESS_TOKEN;
      else process.env.DHAN_ACCESS_TOKEN = accessToken;
      changed ||= process.env.DHAN_ACCESS_TOKEN !== lastDotenvDhanCredentials.accessToken;
    }
    lastDotenvDhanCredentials = { clientId, accessToken };
    if (changed) invalidateDhanSessionCache();
    return changed;
  } catch {
    return false;
  }
}

initializeDhanService();
await bootstrapAdminFromEnvironment();

const OPERATIONAL_LOG_PRUNE_INTERVAL_MS=15*60_000;
function scheduleOperationalLogCleanup():void{
  try{pruneOperationalLogs();}catch(error){console.warn('Operational log retention cleanup failed:',error instanceof Error?error.message:'database error');}
  const timer=setTimeout(()=>scheduleOperationalLogCleanup(),OPERATIONAL_LOG_PRUNE_INTERVAL_MS);
  timer.unref();
}
scheduleOperationalLogCleanup();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));

function summarizeGeminiError(error: unknown): string {
  const value = error && typeof error === 'object' ? error as Record<string, any> : {};
  const nested = value.error && typeof value.error === 'object' ? value.error : {};
  const status = value.status || nested.code;
  const rawMessage = typeof nested.message === 'string'
    ? nested.message
    : typeof value.message === 'string' ? value.message : 'Unknown model error';
  const message = rawMessage.replace(/\s+/g, ' ').slice(0, 180);
  return `${status ? `HTTP ${status}: ` : ''}${message}`;
}

// Initialize Google Gen AI client with required telemetry header
let genAI: GoogleGenAI | null = null;
let geminiSynthesisUnavailableUntil = 0;
if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
  try {
    genAI = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        retryOptions: {
          attempts: 2,
          initialDelay: 0.4,
          maxDelay: 1,
          expBase: 2,
          jitter: 0.25,
          httpStatusCodes: [408, 429, 500, 502, 504],
        },
      },
    });
  } catch (err) {
    console.warn('Google GenAI initialization failed:', summarizeGeminiError(err));
  }
}

/**
 * Health check endpoint
 */
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

const authAttempts = new Map<string, { count: number; resetAt: number }>();
function authRateLimited(ip: string): boolean {
  const now = Date.now();
  for (const [key, value] of authAttempts) if (value.resetAt <= now) authAttempts.delete(key);
  const current = authAttempts.get(ip);
  if (!current || current.resetAt <= now) {
    authAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return false;
  }
  current.count += 1;
  return current.count > 12;
}

const expensiveApiAttempts = new Map<string, { count: number; resetAt: number }>();
function expensiveApiRateLimited(ip: string): boolean {
  const now = Date.now();
  for (const [key, value] of expensiveApiAttempts) if (value.resetAt <= now) expensiveApiAttempts.delete(key);
  const current = expensiveApiAttempts.get(ip);
  if (!current || current.resetAt <= now) { expensiveApiAttempts.set(ip, { count: 1, resetAt: now + 60_000 }); return false; }
  current.count++;
  return current.count > 10;
}

const paperStateAttempts = new Map<string, { count: number; resetAt: number }>();
function paperStateWriteRateLimited(userId: string): boolean {
  const now = Date.now();
  const current = paperStateAttempts.get(userId);
  if (!current || current.resetAt <= now) {
    paperStateAttempts.set(userId, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  current.count++;
  return current.count > 60;
}

function isSecureRequest(req: Request): boolean {
  return process.env.NODE_ENV === 'production' || req.secure;
}

function requireAdmin(req: Request, res: Response): boolean {
  const user = getSessionUser(req.headers.cookie);
  if (user?.role === 'admin') return true;
  res.status(user ? 403 : 401).json({ error: 'Administrator authentication is required.' });
  return false;
}

function requireAuthenticated(req: Request, res: Response): boolean {
  if (getSessionUser(req.headers.cookie)) return true;
  res.status(401).json({ error: 'Sign in to use historical market-data services.' });
  return false;
}

app.get('/api/auth/session', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ authenticated: false });
  return res.json({ authenticated: true, user });
});

app.get('/api/paper/state', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to load paper trading state.' });
  try {
    return res.json({ state: getPaperTradingState(user.id) });
  } catch (error) {
    console.error('Paper state read failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Paper trading state could not be loaded.' });
  }
});

app.put('/api/paper/state', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to save paper trading state.' });
  if (paperStateWriteRateLimited(user.id)) return res.status(429).json({ error: 'Paper state is being saved too often. Wait before retrying.' });
  try {
    const state = normalizePaperTradingPayload(req.body, user);
    const current = getPaperTradingState(user.id);
    const merged = mergePaperRuntimeState(state, current);
    const saved = savePaperTradingState(user.id, merged.bots, merged.tradeHistory);
    return res.json({ saved: true, updatedAt: saved.updatedAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save paper trading state.';
    const errorCode = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code || '') : '';
    if (errorCode.includes('SQLITE_BUSY') || errorCode.includes('SQLITE_LOCKED') || /database is locked|database table is locked/i.test(message)) {
      res.setHeader('Retry-After', '1');
      return res.status(503).json({ error: 'Paper trading storage is busy with another save. Your update was not applied; retry shortly.' });
    }
    return res.status(400).json({ error: message });
  }
});

app.get('/api/workspace/state', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to load workspace state.' });
  try {
    return res.json({ state: getUserWorkspaceState(user.id) });
  } catch (error) {
    console.error('Workspace state read failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Workspace state could not be loaded.' });
  }
});

app.put('/api/workspace/state', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to save workspace state.' });
  if (paperStateWriteRateLimited(user.id)) return res.status(429).json({ error: 'Workspace state is being saved too often. Wait before retrying.' });
  try {
    const state = normalizeUserWorkspacePayload(req.body, user);
    const saved = saveUserWorkspaceState(user.id, state.strategies, state.settings);
    return res.json({ saved: true, updatedAt: saved.updatedAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save workspace state.';
    return res.status(400).json({ error: message });
  }
});

app.post('/api/auth/register', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ error: 'Too many sign-in attempts. Wait a few minutes and try again.' });
  try {
    const result = await registerAccount({ name: String(req.body?.name || ''), email: String(req.body?.email || ''), password: String(req.body?.password || '') }, isSecureRequest(req));
    res.setHeader('Set-Cookie', result.cookie);
    return res.status(201).json({ user: result.user });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Could not create account.' });
  }
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ error: 'Too many sign-in attempts. Wait a few minutes and try again.' });
  try {
    const result = await loginAccount(String(req.body?.email || ''), String(req.body?.password || ''), isSecureRequest(req));
    res.setHeader('Set-Cookie', result.cookie);
    return res.json({ user: result.user });
  } catch (error) {
    return res.status(401).json({ error: error instanceof Error ? error.message : 'Could not sign in.' });
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  destroySession(req.headers.cookie);
  res.setHeader('Set-Cookie', clearSessionCookie(isSecureRequest(req)));
  return res.status(204).end();
});

app.post('/api/auth/verify-password', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ error: 'Too many verification attempts. Wait a few minutes and try again.' });
  const valid = await verifySessionPassword(req.headers.cookie, String(req.body?.password || ''));
  return valid ? res.json({ valid: true }) : res.status(401).json({ valid: false, error: 'Password verification failed.' });
});

app.post('/api/auth/change-password', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ error: 'Too many password attempts. Wait a few minutes and try again.' });
  try {
    await changeSessionPassword(req.headers.cookie, String(req.body?.currentPassword || ''), String(req.body?.newPassword || ''));
    return res.json({ success: true });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Could not update password.' });
  }
});

app.post('/api/broker/link-requests', (req: Request, res: Response) => {
  try {
    const request = createBrokerLinkRequest(req.headers.cookie, String(req.body?.broker || '').toLowerCase());
    return res.status(201).json({ request, message: 'Your request was sent to administrator support. This does not connect a broker or enable real orders.' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not create broker-link request.';
    return res.status(message.includes('Sign in') ? 401 : 400).json({ error: message });
  }
});

app.get('/api/admin/broker-link-requests', (req: Request, res: Response) => {
  try { return res.json({ requests: listBrokerLinkRequests(req.headers.cookie) }); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load broker-link requests.';
    return res.status(message.includes('Administrator') ? (getSessionUser(req.headers.cookie) ? 403 : 401) : 500).json({ error: message });
  }
});

app.post('/api/admin/broker-link-requests/:id/review', (req: Request, res: Response) => {
  try {
    const reviewed = markBrokerLinkRequestReviewed(req.headers.cookie, req.params.id);
    return reviewed ? res.json({ reviewed: true }) : res.status(404).json({ error: 'Pending request not found.' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not update broker-link request.';
    return res.status(message.includes('Administrator') ? (getSessionUser(req.headers.cookie) ? 403 : 401) : 500).json({ error: message });
  }
});

app.post('/api/admin/users/:id/tier', (req: Request, res: Response) => {
  try {
    const updated = setAccountTier(req.headers.cookie, req.params.id, String(req.body?.tier || ''));
    return updated ? res.json({ updated: true }) : res.status(404).json({ error: 'Trader account not found.' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not update account tier.';
    return res.status(message.includes('Administrator') ? (getSessionUser(req.headers.cookie) ? 403 : 401) : 400).json({ error: message });
  }
});

app.get('/api/admin/users', (req: Request, res: Response) => {
  try { return res.json({ users: listAccounts(req.headers.cookie) }); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load trader accounts.';
    return res.status(message.includes('Administrator') ? (getSessionUser(req.headers.cookie) ? 403 : 401) : 500).json({ error: message });
  }
});

/**
 * Endpoint to parse natural language prompt into structured trading strategy
 */
app.post('/api/ai/strategy-from-prompt', async (req: Request, res: Response) => {
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  const { prompt, segment: requestedSegment, defaultSymbol } = req.body;

  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Prompt is required' });
  }

  const promptLower = prompt.toLowerCase();

  // Smart symbol detection from prompt text
  let symbol = defaultSymbol || 'NIFTY';
  if (promptLower.includes('banknifty') || promptLower.includes('bank nifty') || promptLower.includes('nifty bank')) {
    symbol = 'BANKNIFTY';
  } else if (promptLower.includes('finnifty') || promptLower.includes('fin nifty') || promptLower.includes('nifty financial')) {
    symbol = 'FINNIFTY';
  } else if (promptLower.includes('midcpnifty') || promptLower.includes('midcap nifty') || promptLower.includes('mid cap')) {
    symbol = 'MIDCPNIFTY';
  } else if (promptLower.includes('sensex') || promptLower.includes('bsesn') || promptLower.includes('bse 30')) {
    symbol = 'SENSEX';
  } else if (promptLower.includes('reliance')) {
    symbol = 'RELIANCE';
  } else if (promptLower.includes('tata motors') || promptLower.includes('tatamotors') || promptLower.includes('tmcv')) {
    symbol = 'TATAMOTORS';
  } else if (promptLower.includes('tcs')) {
    symbol = 'TCS';
  } else if (promptLower.includes('infy') || promptLower.includes('infosys')) {
    symbol = 'INFY';
  } else if (promptLower.includes('hdfc bank') || promptLower.includes('hdfcbank')) {
    symbol = 'HDFCBANK';
  } else if (promptLower.includes('nifty 50') || promptLower.includes('nifty50') || promptLower.includes('nifty')) {
    symbol = 'NIFTY';
  }

  // Smart segment detection
  const isFnoExplicit =
    promptLower.includes('ce') ||
    promptLower.includes('pe') ||
    promptLower.includes('call') ||
    promptLower.includes('put') ||
    promptLower.includes('option') ||
    promptLower.includes('strangle') ||
    promptLower.includes('straddle') ||
    promptLower.includes('expiry') ||
    promptLower.includes('lots') ||
    promptLower.includes('strike');

  const isCashExplicit =
    promptLower.includes('cash') ||
    promptLower.includes('equity') ||
    promptLower.includes('delivery') ||
    promptLower.includes('shares') ||
    promptLower.includes('cnc');

  const targetSegment = isCashExplicit && !isFnoExplicit ? 'EQUITY' : (isFnoExplicit ? 'FNO' : (requestedSegment === 'EQUITY' ? 'EQUITY' : 'FNO'));
  const stdLotSize = getOfficialNseLotSize(symbol, targetSegment);

  // Common, explicitly rule-based strategies are fully handled by the local
  // parser. Avoid adding an external model dependency or latency to these.
  const deterministicPrompt = /\b(strangle|straddle|opening range|orb|ema|sma|rsi|supertrend|vwap|macd|bollinger|breakout|crossover|crosses above|crosses below|\b(?:buy|sell)\b.*\b(?:ce|pe|call|put|option)s?\b|\b(?:ce|pe|call|put)\b.*\b(?:buy|sell)\b)\b/i.test(prompt);
  if (genAI && !deterministicPrompt && Date.now() >= geminiSynthesisUnavailableUntil) {
    try {
      const systemInstruction = `You are a world-class institutional quantitative algorithmic strategist and options architect for Indian Financial Markets (NSE/BSE).
Your mission is to parse any natural language prompt, no matter how complex or custom, into an exact, production-grade JSON algorithmic strategy.

The user can express ideas across ALL directions:
1. Multi-Leg Options: Straddles, Strangles, Premium targeting (e.g. "Sell INR 25 options of CE and PE both", "ATM straddle"), Expiry selection ("current +1 expiry" -> "NEXT_WEEKLY"), Adjustments ("when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same").
2. Opening Range Breakout (ORB): Time-based high/low markings (e.g. "Wait for 9:15 to 9:30, mark high or low of nifty and buy CE or PE on either side breakout according to the direction. Square off on the same day.").
3. Technical Indicators: Multi-timeframe trend filters, EMA/SMA crossovers (9/21, 20/50, 50/200), RSI momentum (>55 or <30), Supertrend, VWAP pullbacks, Bollinger squeezes, MACD.
4. Price Action & Cash Equity: High/Low breakouts, Support/Resistance retests, Swing delivery, Intraday MIS.

CRITICAL PROMPT FIDELITY RULES:
- Copy explicit entry, start, exit, square-off, close, and stop-monitor times from the user's prompt exactly into backtestConfig and autoSquareOffTime. Do not replace a stated time with a default.
- A time range such as "trade from 10:00 to 14:30" sets entryTime=10:00 and exitTime=14:30. It is an ORB only when the prompt explicitly describes an opening range / ORB / high-low breakout.
- Preserve every user-specified option leg, action (BUY/SELL), option type (CE/PE), expiry, strike criterion, premium, and lot count. Do not return placeholder legs.

Output STRICT JSON matching this comprehensive schema:
{
  "name": "Concise Descriptive Strategy Title",
  "description": "Comprehensive 2-3 sentence overview of entry rules, legs, risk management, and re-entry/adjustment logic",
  "strategyType": "MULTI_LEG_OPTIONS" | "ORB_BREAKOUT" | "INDICATOR_CROSSOVER" | "PRICE_ACTION" | "TIME_BASED",
  "segment": "FNO" | "EQUITY",
  "symbol": "${symbol}",
  "timeframe": "1m" | "5m" | "15m" | "1h" | "1D",
  "productType": "MIS" | "CNC" | "NRML",
  "stopLossPercent": number,
  "targetPercent": number,
  "trailingStopLossPercent": number optional,
  "autoSquareOffTime": "15:15",
  "fnoConfig": {
    "contractType": "CE" | "PE" | "FUT",
    "strikeOffset": "ATM" | "ITM_1" | "OTM_1",
    "expiry": "Current Weekly" | "Next Weekly" | "Current Monthly",
    "lotSize": ${stdLotSize},
    "numLots": number,
    "quantity": number
  } optional,
  "multiLegs": [
    {
      "id": "leg-1",
      "name": "Leg Label (e.g. Sell 25 CE Next Expiry)",
      "action": "BUY" | "SELL",
      "optionType": "CE" | "PE" | "FUT",
      "expiryType": "CURRENT_WEEKLY" | "NEXT_WEEKLY" | "CURRENT_MONTHLY" | "NEXT_MONTHLY",
      "strikeSelection": "ATM" | "PREMIUM_CLOSEST" | "DELTA_CLOSEST" | "OTM_1" | "ITM_1",
      "targetPremium": number optional (e.g. 25 if specified in prompt),
      "targetDelta": number optional,
      "lots": number,
      "lotSize": ${stdLotSize},
      "quantity": number (lots * lotSize),
      "stopLossType": "PREMIUM_PRICE" | "POINTS" | "PERCENT",
      "stopLossValue": number optional (e.g. 30 if user specified "price increases to 30"),
      "takeProfitType": "PREMIUM_PRICE" | "POINTS" | "PERCENT" optional,
      "takeProfitValue": number optional,
      "reEntryMode": "ASAP" | "RE_COST" | "NONE",
      "maxReEntries": number optional
    }
  ] optional,
  "orbConfig": {
    "enabled": boolean,
    "rangeStartTime": "09:15",
    "rangeEndTime": "09:30",
    "referenceCandleTimeframe": "15m" | "5m" | "30m",
    "breakoutType": "HIGH_LOW_BREAKOUT" | "HIGH_ONLY" | "LOW_ONLY",
    "upperBreakoutAction": "BUY_CE" | "BUY_FUT",
    "lowerBreakdownAction": "BUY_PE" | "SELL_FUT",
    "strikeOffset": "ATM" | "ITM_1" | "OTM_1",
    "lots": number,
    "sameDaySquareOff": boolean,
    "squareOffTime": "15:15"
  } optional,
  "adjustmentRules": [
    {
      "triggerType": "ANY_LEG_PRICE_REACHED" | "PORTFOLIO_MTM_LOSS" | "PORTFOLIO_MTM_PROFIT" | "TIME_ELAPSED",
      "triggerValue": number (e.g. 30),
      "actionOnTrigger": "SQUARE_OFF_ALL_AND_REENTER" | "SQUARE_OFF_ALL" | "SQUARE_OFF_LEG",
      "reEntryMode": "ASAP_SAME_RULE" | "RE_COST" | "NONE",
      "continuousRepeat": boolean,
      "maxRepeats": number optional
    }
  ] optional,
  "indicators": [
    { "type": "EMA" | "SMA" | "RSI" | "MACD" | "SUPERTREND" | "VWAP" | "BOLLINGER", "period": number, "multiplier": number optional }
  ],
  "entryRules": [
    { "id": "r1", "indicatorA": string, "operator": "CROSSES_ABOVE" | "CROSSES_BELOW" | "GREATER_THAN" | "LESS_THAN", "indicatorB": string, "thresholdValue": number optional }
  ],
  "entryRuleLogic": "AND" | "OR",
  "exitRules": [
    { "id": "e1", "indicatorA": string, "operator": "CROSSES_ABOVE" | "CROSSES_BELOW" | "GREATER_THAN" | "LESS_THAN", "indicatorB": string, "thresholdValue": number optional }
  ],
  "exitRuleLogic": "AND" | "OR",
  "equityShares": number optional,
  "backtestConfig": {
    "segmentTab": "INDEX_FNO" | "STOCKS_CASH_FNO",
    "underlyingFrom": "CASH" | "FUTURES",
    "strategyMode": "Intraday" | "BTST" | "Positional",
    "entryTime": "09:15",
    "exitTime": "15:15",
    "noReentryAfterEnabled": boolean,
    "noReentryAfterTime": "14:45",
    "stopMonitoringAfterEnabled": boolean,
    "stopMonitoringAfterTime": "15:14",
    "squareOffMode": "PARTIAL" | "COMPLETE",
    "trailSlToBreakEven": boolean,
    "breakEvenScope": "ALL_LEGS" | "SL_LEGS",
    "overallStopLoss": { "enabled": boolean, "type": "MAX_AMOUNT" | "PERCENT" | "POINTS", "value": number },
    "overallTarget": { "enabled": boolean, "type": "MAX_AMOUNT" | "PERCENT" | "POINTS", "value": number },
    "overallMomentum": { "enabled": boolean, "type": "ANY_LEG_PRICE" | "POINTS_UP" | "POINTS_DOWN" | "PERCENT", "value": number },
    "overallReentryOnSl": { "enabled": boolean, "mode": "RE_ASAP" | "RE_COST" | "RE_EXECUTE", "maxCount": number },
    "overallReentryOnTarget": { "enabled": boolean, "mode": "RE_ASAP" | "RE_COST" | "RE_EXECUTE", "maxCount": number },
    "trailingOptions": { "enabled": boolean, "mode": "LOCK" | "LOCK_AND_TRAIL" | "TRAIL_SL", "ifProfitReaches": number, "lockProfit": number, "increaseProfitBy": number, "trailBy": number }
  } optional
}

Note: Official NSE lot size for ${symbol} is ${stdLotSize}. Always set quantity = lots * ${stdLotSize}.`;

      const geminiPromise = genAI.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: `Parse and synthesize this exact algorithmic trading strategy: "${prompt}". Segment: ${targetSegment}, Target Symbol: ${symbol}`,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          abortSignal: AbortSignal.timeout(15000),
          httpOptions: {
            timeout: 15000,
            retryOptions: {
              attempts: 2,
              initialDelay: 0.4,
              maxDelay: 1,
              expBase: 2,
              jitter: 0.25,
            httpStatusCodes: [408, 429, 500, 502, 504],
            },
          },
        },
      });

      const response = await geminiPromise;

      const text = response.text;
      if (text) {
        const parsed = JSON.parse(text);
        const baseline = parseStrategyPromptFallback(prompt, targetSegment, symbol);
        const promptRequestsSimplePair =
          (/\b(?:strangle|straddle)\b/.test(promptLower) ||
            ((/\b(?:ce|calls?)\b/.test(promptLower)) && (/\b(?:pe|puts?)\b/.test(promptLower)))) &&
          !/\b(?:iron\s*condor|iron\s*fly)\b/.test(promptLower);
        const parsedLegs = Array.isArray(parsed.multiLegs) ? parsed.multiLegs : [];
        const merged = {
          ...baseline,
          ...parsed,
          id: baseline.id,
          promptOriginal: prompt,
          promptMeta: baseline.promptMeta,
          symbol: baseline.symbol,
          segment: baseline.segment,
          // Keep condition combination deterministic from the user's wording;
          // older or incomplete model responses must not turn AND into OR.
          entryRuleLogic: baseline.entryRuleLogic || parsed.entryRuleLogic || 'OR',
          exitRuleLogic: baseline.exitRuleLogic || parsed.exitRuleLogic || 'OR',
          strategyType: baseline.strategyType === 'MULTI_LEG_OPTIONS' || baseline.strategyType === 'ORB_BREAKOUT'
            ? baseline.strategyType
            : parsed.strategyType || baseline.strategyType,
          autoSquareOffTime: baseline.autoSquareOffTime,
          multiLegs: promptRequestsSimplePair && baseline.multiLegs?.length === 2
            ? baseline.multiLegs
            : parsedLegs.length > 0
            ? parsedLegs
            : baseline.multiLegs,
          orbConfig: baseline.orbConfig?.enabled
            ? { ...parsed.orbConfig, ...baseline.orbConfig }
            : parsed.orbConfig || baseline.orbConfig,
          backtestConfig: {
            ...baseline.backtestConfig,
            ...(parsed.backtestConfig || {}),
            // Deterministic prompt extraction remains authoritative for times so
            // Gemini defaults cannot erase an explicit user schedule.
            entryTime: baseline.backtestConfig?.entryTime || '09:15',
            exitTime: baseline.backtestConfig?.exitTime || '15:15',
            noReentryAfterEnabled: baseline.backtestConfig?.noReentryAfterEnabled || false,
            noReentryAfterTime: baseline.backtestConfig?.noReentryAfterTime || '14:45',
            stopMonitoringAfterEnabled: baseline.backtestConfig?.stopMonitoringAfterEnabled || false,
            stopMonitoringAfterTime: baseline.backtestConfig?.stopMonitoringAfterTime || '15:14',
            overallStopLoss: {
              ...baseline.backtestConfig?.overallStopLoss,
              ...(parsed.backtestConfig?.overallStopLoss || {}),
            },
            overallTarget: {
              ...baseline.backtestConfig?.overallTarget,
              ...(parsed.backtestConfig?.overallTarget || {}),
            },
            overallMomentum: {
              ...baseline.backtestConfig?.overallMomentum,
              ...(parsed.backtestConfig?.overallMomentum || {}),
            },
            overallReentryOnSl: {
              ...baseline.backtestConfig?.overallReentryOnSl,
              ...(parsed.backtestConfig?.overallReentryOnSl || {}),
            },
            overallReentryOnTarget: {
              ...baseline.backtestConfig?.overallReentryOnTarget,
              ...(parsed.backtestConfig?.overallReentryOnTarget || {}),
            },
            trailingOptions: {
              ...baseline.backtestConfig?.trailingOptions,
              ...(parsed.backtestConfig?.trailingOptions || {}),
            },
          },
        };
        return res.json({ strategy: merged, source: 'gemini' });
      }
    } catch (err) {
      const summary=summarizeGeminiError(err);
      if (/\b503\b|UNAVAILABLE/i.test(summary)) geminiSynthesisUnavailableUntil=Date.now()+60_000;
      console.warn('Gemini strategy synthesis unavailable; using deterministic parser:', summary);
    }
  }

  // High-Capability Deterministic Natural Language Parser (Modular & Tested)
  const fallbackStrategy = parseStrategyPromptFallback(prompt, targetSegment, symbol);
  res.json({ strategy: fallbackStrategy, source: 'deterministic-parser' });
});

/**
 * Endpoint to generate a fresh AI trade suggestion with quantitative confidence rating
 */
app.post('/api/ai/generate-suggestion', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  const { symbol, segment, tradeType } = req.body;
  const targetSymbol = (symbol || 'NIFTY').toUpperCase();
  const targetSegment = segment || 'FNO';
  const targetTradeType = tradeType || 'Intraday';

  if (genAI) {
    try {
      const response = await genAI.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: `Generate a quantitative high-confidence trading suggestion for Indian market: Symbol: ${targetSymbol}, Segment: ${targetSegment}, Type: ${targetTradeType}.
Provide JSON:
{
  "symbol": "${targetSymbol}",
  "segment": "${targetSegment}",
  "contractDisplay": "e.g. ${targetSymbol} 24800 CE or ${targetSymbol} Cash",
  "direction": "BUY" | "SELL",
  "tradeType": "${targetTradeType}",
  "timeHorizon": string,
  "confidenceScore": number between 75 and 93,
  "entryRange": string,
  "target1": number,
  "target2": number,
  "stopLoss": number,
  "riskRewardRatio": "1:2.2",
  "technicalThesis": "Detailed 2-3 sentence thesis with multi-timeframe confluence",
  "confluenceFactors": ["string1", "string2", "string3", "string4"]
}`,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.3,
        },
      });

      const text = response.text;
      if (text) {
        const suggestion = JSON.parse(text);
        suggestion.id = `sug-${Date.now()}`;
        suggestion.status = 'ACTIVE';
        suggestion.publishedAt = new Date().toISOString();
        return res.json({ suggestion });
      }
    } catch (err) {
      console.warn('Gemini suggestion generation fallback:', err);
    }
  }

  return res.status(503).json({ error: 'AI suggestions are unavailable because no AI provider is configured. No market-backed suggestion was generated.' });
});

// ==========================================
// REAL-TIME & HISTORICAL DATA ROUTES
// ==========================================

let activeDataBroker: DataBrokerProvider = 'dhan';
let cachedQuotes: any[] = [];
let cachedQuotesBroker: DataBrokerProvider | null = null;
let cachedQuotesSource = 'dhan-api-v2';
let lastQuotesFetchTime = 0;
let quoteFetchInFlight: Promise<any[]> | null = null;
let quoteGeneration = 0;
let quoteRetryAfter = 0;
let quoteRetryError = '';
let quoteFailureCategory: string | null = null;
let quoteLastFailureAt = 0;
let quoteRateLimitFailures = 0;
const QUOTE_CACHE_TTL_MS = 10_000;
let quoteStreamCredentialFingerprint = '';
let quoteStreamSetup: Promise<void> | null = null;
let quoteStreamInstruments = new Map<string, { symbol: string; name: string; segment: string; lotSize: number; strikeStep: number }>();

function acceptDhanStreamQuotes(quotes: TimestampedDhanQuote[]): void {
  const normalized = quotes.flatMap((quote) => {
    const instrument = quoteStreamInstruments.get(`${quote.exchangeSegment}|${quote.securityId}`);
    const previous = cachedQuotes.find((item) => item.symbol === instrument?.symbol);
    const previousClose = quote.previousClose || previous?.prevClose || 0;
    if (!instrument || quote.lastPrice <= 0 || previousClose <= 0) return [];
    const change = Number((quote.lastPrice - previousClose).toFixed(2));
    const tickerOnly = quote.exchangeSegment === 'IDX_I';
    return [{ ...previous, ...instrument, lastPrice: quote.lastPrice, change,
      changePercent: Number((change / previousClose * 100).toFixed(2)),
      open: tickerOnly ? previous?.open : quote.open,
      high: tickerOnly ? previous?.high : quote.high,
      low: tickerOnly ? previous?.low : quote.low,
      prevClose: previousClose, volume: tickerOnly ? previous?.volume || 'N/A' : 'N/A',
      updatedAt: quote.receivedAt, lastTradeAt: quote.lastTradeAt,
      priceSource: 'dhan-websocket-v2', source: 'dhan-websocket-v2' }];
  });
  if (!normalized.length) return;
  const bySymbol = new Map(cachedQuotes.map((quote) => [quote.symbol, quote]));
  for (const quote of normalized) bySymbol.set(quote.symbol, quote);
  if (bySymbol.size !== quoteStreamInstruments.size) return;
  cachedQuotes = [...bySymbol.values()];
  cachedQuotesBroker = 'dhan';
  cachedQuotesSource = normalized.length === quoteStreamInstruments.size ? 'dhan-websocket-v2' : 'dhan-websocket-v2+rest-snapshot';
  lastQuotesFetchTime = Math.min(...normalized.map((quote) => Date.parse(quote.updatedAt)));
  quoteRetryAfter = 0;
  quoteRetryError = '';
  quoteFailureCategory = null;
  quoteLastFailureAt = 0;
  quoteRateLimitFailures = 0;
}

const dhanQuoteStream = new DhanQuoteStreamManager({ onUpdate: (quotes) => acceptDhanStreamQuotes(quotes) });

async function ensureDhanQuoteStream(): Promise<TimestampedDhanQuote[]> {
  const credentials = getDhanMarketFeedCredentials();
  if (!credentials) {
    quoteStreamCredentialFingerprint = '';
    quoteStreamInstruments.clear();
    dhanQuoteStream.stop();
    return [];
  }
  const fingerprint = createHash('sha256').update(`${credentials.clientId}:${credentials.accessToken}`).digest('hex');
  if (fingerprint !== quoteStreamCredentialFingerprint) {
    if (quoteStreamSetup) await quoteStreamSetup;
    if (fingerprint !== quoteStreamCredentialFingerprint) {
      const setup = (async () => {
        const instruments = await resolveDhanLiveQuoteInstruments(AbortSignal.timeout(10_000));
        const latestCredentials = getDhanMarketFeedCredentials();
        if (!latestCredentials || createHash('sha256').update(`${latestCredentials.clientId}:${latestCredentials.accessToken}`).digest('hex') !== fingerprint) return;
        quoteStreamInstruments = new Map(instruments.map((instrument) => [`${instrument.exchangeSegment}|${instrument.securityId}`, {
          symbol: instrument.symbol, name: instrument.name, segment: instrument.segment,
          lotSize: instrument.lotSize, strikeStep: instrument.strikeStep,
        }]));
        dhanQuoteStream.configure(credentials, instruments.map(({ exchangeSegment, securityId }) => ({
          exchangeSegment: exchangeSegment as TimestampedDhanQuote['exchangeSegment'], securityId,
        })));
        quoteStreamCredentialFingerprint = fingerprint;
      })();
      quoteStreamSetup = setup;
      try { await setup; }
      finally { if (quoteStreamSetup === setup) quoteStreamSetup = null; }
    }
  }
  const current = dhanQuoteStream.snapshot();
  if (current.length === quoteStreamInstruments.size) return current;
  return dhanQuoteStream.waitForSnapshot(1_500);
}

function clearQuoteRefreshState(): void {
  quoteGeneration++;
  quoteFetchInFlight = null;
  cachedQuotes = [];
  cachedQuotesBroker = null;
  lastQuotesFetchTime = 0;
  quoteRetryAfter = 0;
  quoteRetryError = '';
  quoteFailureCategory = null;
  quoteLastFailureAt = 0;
  quoteRateLimitFailures = 0;
  quoteStreamCredentialFingerprint = '';
  quoteStreamInstruments.clear();
  quoteStreamSetup = null;
  dhanQuoteStream.stop();
}

function marketFailureCategory(error: unknown): string {
  let current: any = error;
  for (let depth = 0; current && depth < 4; depth++, current = current.cause) {
    const code = String(current.code || '').toUpperCase();
    if (current.name === 'TimeoutError' || /timed?\s*out|timeout/i.test(String(current.message || ''))) return 'NETWORK';
    if (['ENOTFOUND','EAI_AGAIN','EAI_FAIL','ENODATA'].includes(code)) return 'DNS';
    if (['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH'].includes(code)) return 'NETWORK';
  }
  const message=error instanceof Error?error.message:String(error||'');
  if(/HTTP 401\b|HTTP 403\b|unauthori[sz]ed|forbidden|invalid token/i.test(message))return 'AUTH';
  if(/HTTP 429\b|rate.?limit/i.test(message))return 'RATE_LIMIT';
  if(/data plan|subscription/i.test(message))return 'DATA_PLAN';
  if(/instrument master|could not resolve|no exact .* instrument/i.test(message))return 'INSTRUMENT';
  if(/invalid candle|did not contain timestamp|OHLCV arrays|returned no quotes/i.test(message))return 'INVALID_RESPONSE';
  if(/fetch failed|network|socket|connection/i.test(message))return 'NETWORK';
  return 'UPSTREAM';
}

/** Share one paced Dhan refresh between browser requests and the paper-trading worker. */
async function refreshCachedDhanQuotes(maxAgeMs = inIndianMarketHours() ? QUOTE_CACHE_TTL_MS : 300_000): Promise<any[]> {
  const now = Date.now();
  try { await ensureDhanQuoteStream(); } catch { /* REST remains a paced fallback if stream setup fails. */ }
  if (cachedQuotes.length > 0 && cachedQuotesSource === 'dhan-websocket-v2' && now - lastQuotesFetchTime < maxAgeMs) return cachedQuotes;
  if (cachedQuotes.length > 0 && now - lastQuotesFetchTime < maxAgeMs) return cachedQuotes;
  if (quoteFetchInFlight) return quoteFetchInFlight;
  if (now < quoteRetryAfter) {
    if (cachedQuotes.length > 0) return cachedQuotes;
    throw new Error(quoteRetryError || 'Dhan quote refresh is temporarily delayed.');
  }

  const generation = quoteGeneration;
  const request = (async () => {
    try {
      const quotes = await fetchDhanQuotes();
      if (generation !== quoteGeneration) throw new Error('Dhan credentials changed during quote refresh.');
      if (!quotes.length) throw new Error('The market data service returned no quotes for the configured instruments.');
      cachedQuotes = quotes;
      cachedQuotesBroker = 'dhan';
      cachedQuotesSource = 'dhan-api-v2-rest-fallback';
      lastQuotesFetchTime = Date.now();
      quoteRetryAfter = 0;
      quoteRetryError = '';
      quoteFailureCategory = null;
      quoteLastFailureAt = 0;
      quoteRateLimitFailures = 0;
      return quotes;
    } catch (error) {
      if (generation !== quoteGeneration) throw error;
      const category = marketFailureCategory(error);
      quoteRetryError = marketFailureUserMessage(category, error);
      quoteFailureCategory = category;
      quoteLastFailureAt = Date.now();
      if (category === 'RATE_LIMIT') {
        quoteRateLimitFailures++;
        const backoffMs = Math.min(60_000 * 2 ** Math.min(quoteRateLimitFailures - 1, 2), 300_000);
        quoteRetryAfter = Date.now() + backoffMs;
      } else {
        quoteRetryAfter = Date.now() + 12_000;
      }
      console.warn('Live market quote refresh failed:', marketUserError(error, 'Live quote request failed.')
        .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g, '[redacted]'));
      // Keep the last good values for display during a provider cooldown. Callers
      // decide whether stale values are safe for their use (the paper worker does not).
      if (cachedQuotes.length > 0) return cachedQuotes;
      throw error;
    }
  })();
  quoteFetchInFlight = request;
  try { return await request; }
  finally { if (quoteFetchInFlight === request) quoteFetchInFlight = null; }
}

function marketFailureUserMessage(category: string, error: unknown): string {
  if(category==='DNS')return 'Market data DNS lookup failed. Check the network or DNS resolver, then retry.';
  if(category==='NETWORK')return 'Market data connection failed. Check network access and retry.';
  if(category==='AUTH')return 'Dhan rejected the configured access token. Save the current token in .env and retry the feed.';
  if(category==='RATE_LIMIT')return 'Dhan quote rate limit reached. The app is backing off automatically; the last saved quote remains visible until refresh succeeds.';
  if(category==='DATA_PLAN')return 'The Dhan Data API plan is unavailable for this account. Verify the Data APIs subscription.';
  if(category==='INSTRUMENT')return 'Dhan instrument lookup failed. Refresh the instrument master and verify the requested symbols.';
  if(category==='INVALID_RESPONSE')return 'Dhan returned an invalid market-data response. No invalid candles or quotes were used.';
  return marketUserError(error,'Live quote request failed.')
    .replace(/(access[-_ ]?token|authorization|password)\s*[:=]\s*\S+/ig,'$1=[redacted]')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,'[redacted]')
    .slice(0,240);
}

app.use(['/api/market', '/api/dhan', '/api/admin/market-data'], (_req: Request, _res: Response, next: NextFunction) => {
  if (refreshManagedDhanEnvironment()) {
    clearQuoteRefreshState();
  }
  next();
});

function resolveRequestedBroker(req: Request): DataBrokerProvider {
  return 'dhan';
}

function dhanSpotSeriesKey(symbolInput:string):string{
  const normalized=String(symbolInput).trim().toUpperCase().replace(/\.(NS|BO)$/i,'');
  const canonical=normalized==='NIFTY50'||normalized==='NIFTY 50'?'NIFTY'
    :normalized==='NIFTYBANK'||normalized==='NIFTY BANK'?'BANKNIFTY':normalized;
  return `DHAN_SPOT:${canonical.replace(/[^A-Z0-9_-]/g,'_')}`;
}

function marketUserError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return message
    .replace(/dhan(?:\s+data\s+apis?)?/gi, 'market data service')
    .replace(/DH-\d+/gi, 'provider validation error')
    .replace(/\/charts\/rollingoption/gi, 'historical options request');
}

async function fetchCandlesViaDataBroker(
  symbol: string,
  range: string,
  interval: ValidTimeframe,
  broker: DataBrokerProvider,
  signal?: AbortSignal
): Promise<{ candles: Candle[] | null; dataProvider: string }> {
  if (!isDhanConfigured()) throw new Error('Dhan Data APIs are not configured. Connect Dhan in Admin → Data Manager.');
  const to = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const days = range === '5y' ? 1826 : range === '3y' ? 1096 : range === '2y' ? 731 : range === '1y' ? 366 : range === '6mo' ? 183 : range === '3mo' ? 93 : range === '2mo' ? 61 : range === '1mo' ? 32 : 8;
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  return { candles: await fetchDhanHistoricalCandles(symbol, interval, from, to, signal), dataProvider: 'dhan-api-v2' };
}

/**
 * Active Data Broker Selector Endpoints
 */
app.get('/api/market/data-broker', (_req: Request, res: Response) => {
  res.json({ dataAvailable: isDhanConfigured(), timestamp: new Date().toISOString() });
});

app.post('/api/market/data-broker', (req: Request, res: Response) => {
  void req.body?.broker;
  activeDataBroker = 'dhan';
  clearQuoteRefreshState();
  res.json({ dataAvailable: isDhanConfigured(), timestamp: new Date().toISOString() });
});

app.get('/api/dhan/status', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  return res.json(getDhanSummary());
});

app.get('/api/admin/operational-log', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const recoverableJobs=listRecoverableExportJobs();
    const activeJobIds=new Set(recoverableJobs.map(job=>job.id));
    markOrphanedDhanOptionTasks([...activeJobIds]);
    const jobs=recoverableJobs.map(job=>({id:job.id,status:job.status,phase:job.phase,progress:job.progress,total:job.total,
      startedAt:job.startedAt,updatedAt:job.updatedAt,estimatedRemainingMs:job.estimatedRemainingMs,
      source:String(job.params.source||'historical-export'),symbol:typeof job.params.symbol==='string'?job.params.symbol:null,
      startDate:typeof job.params.startDate==='string'?job.params.startDate:null,endDate:typeof job.params.endDate==='string'?job.params.endDate:null,
      error:job.error?String(job.error).replace(/(access[-_ ]?token|authorization|password)\s*[:=]\s*\S+/ig,'$1=[redacted]').slice(0,220):null}));
    // Task rows can remain marked "running" if an administrator cancelled a
    // parent job or the process exited between the provider response and the
    // task update. Only expose tasks whose parent job is actually recoverable.
    const pendingTasks=getUnfinishedDhanOptionTasks(100).filter(task=>activeJobIds.has(task.jobId)).map(task=>({jobId:task.jobId,taskKey:task.taskKey,status:task.status,attempts:task.attempts,
      updatedAt:task.updatedAt,error:task.error?String(task.error).replace(/(?:access[-_ ]?token|authorization|password)\s*[:=]\s*\S+/ig,'[credential redacted]').slice(0,220):null}));
    const pendingImports=listRecoverableHistoricalOptionImports().map(job=>({id:job.id,status:job.status,phase:job.phase,symbol:job.symbol,
      progress:job.progress,total:job.total,updatedAt:job.updatedAt,error:job.error?String(job.error).slice(0,220):null}));
    const databaseStatus={
      fnoMarketStore:checkSqliteDatabaseFile('fno_market.sqlite'),
      dhanHistoricalOptionStore:checkSqliteDatabaseFile('dhan_historical_options.sqlite'),
      historicalArchiveStore:checkSqliteDatabaseFile('historical_options.sqlite'),
      optionSnapshotStore:checkSqliteDatabaseFile('option_snapshots.sqlite'),
      exportJobStore:checkSqliteDatabaseFile('admin_export_jobs.sqlite'),
      authStore:checkSqliteDatabaseFile('auth.sqlite'),
      brokerCredentialStore:checkSqliteDatabaseFile('broker_connections.sqlite'),
      workspaceStore:checkSqliteDatabaseFile('user_workspace.sqlite'),
      liveExecutionStore:checkSqliteDatabaseFile('live_execution.sqlite'),
      paperTradingStore:checkSqliteDatabaseFile('paper_trading.sqlite'),
      activityStore:checkSqliteDatabaseFile('admin_activity.sqlite'),
    };
    res.setHeader('Cache-Control','no-store');
    return res.json({timestamp:new Date().toISOString(),server:{pid:process.pid,uptimeSeconds:Math.floor(process.uptime()),dataDirectory:getDataRoot()},
      marketFeed:{configured:isDhanConfigured(),state:cachedQuotes.length&&Date.now()-lastQuotesFetchTime<=20_000?'live':cachedQuotes.length?'stale':'unavailable',
        source:cachedQuotesSource,stream:{...dhanQuoteStream.status(),missingSymbols:dhanQuoteStream.missingInstruments().map((item)=>quoteStreamInstruments.get(`${item.exchangeSegment}|${item.securityId}`)?.symbol||item.securityId)},
        lastSuccessAt:lastQuotesFetchTime?new Date(lastQuotesFetchTime).toISOString():null,ageMs:lastQuotesFetchTime?Math.max(0,Date.now()-lastQuotesFetchTime):null,
        lastFailureAt:quoteLastFailureAt?new Date(quoteLastFailureAt).toISOString():null,failureCategory:quoteFailureCategory,
        lastFailure:quoteRetryError||null,retryAfter:quoteRetryAfter>Date.now()?new Date(quoteRetryAfter).toISOString():null},
      databaseStatus,
      events:listAdminActivityEvents(100),activeJobs:jobs,pendingDownloadTasks:pendingTasks,pendingImports});
  } catch(error) {
    console.error('Admin operational log read failed:',error instanceof Error?error.message:'unknown error');
    return res.status(503).json({error:'Operational status is temporarily unavailable.'});
  }
});

app.post('/api/admin/operational-log/simulation', (req: Request, res: Response) => {
  if(!requireAdmin(req,res))return;
  const status=String(req.body?.status||'');
  const details=req.body?.details&&typeof req.body.details==='object'?req.body.details:{};
  if(status==='running'){
    const eventId=startAdminActivity('backtest','Backtest simulation started',details);
    return res.status(201).json({eventId});
  }
  if(status==='phase'&&typeof req.body?.eventId==='string'&&req.body.eventId.length<=100){
    const message=typeof req.body?.message==='string'?req.body.message:'Backtest processing';
    updateAdminActivity(req.body.eventId,message,details);
    return res.json({updated:true});
  }
  if(!['complete','failed','cancelled'].includes(status)||typeof req.body?.eventId!=='string'||req.body.eventId.length>100)
    return res.status(400).json({error:'Invalid backtest activity update.'});
  finishAdminActivity(req.body.eventId,status as 'complete'|'failed'|'cancelled',status==='complete'?'Backtest simulation completed':status==='cancelled'?'Backtest simulation cancelled':'Backtest simulation failed',details);
  return res.json({updated:true});
});

// Market data is provided by the platform account; provider credentials never reach trader clients.
app.get('/api/market/options-expiries', async (req: Request, res: Response) => {
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  const symbol = String(req.query.symbol || 'NIFTY').toUpperCase();
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Live derivatives data is temporarily unavailable.' });
  try {
    return res.json({ symbol, expiries: await fetchDhanOptionExpiries(symbol) });
  } catch (err) {
    return res.status(502).json({ error: marketUserError(err, 'Could not load option expiries.') });
  }
});

app.get('/api/market/options-chain', async (req: Request, res: Response) => {
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  const symbol = String(req.query.symbol || 'NIFTY').toUpperCase();
  const expiry = String(req.query.expiry || '');
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Live derivatives data is temporarily unavailable.' });
  try {
    const chain = await fetchDhanOptionChain(symbol, expiry);
    return res.setHeader('Cache-Control', 'private, max-age=2').json(chain);
  } catch (err) {
    const message = marketUserError(err, 'Could not load the live option chain.');
    return res.status(/rate limit|too many requests/i.test(message) ? 429 : 502).json({ error: message });
  }
});

type SnapshotCollectorConfig = { running: boolean; symbol: string; expiry: string; intervalMinutes: 1 | 5; offsetBelow: number; offsetAbove: number; lastCapture: string | null; lastError: string | null; inFlight: boolean };
const savedCollectorConfig = getOptionSnapshotCollectorConfig();
const snapshotCollector: SnapshotCollectorConfig = {
  running: Boolean(savedCollectorConfig?.running), symbol: savedCollectorConfig?.symbol || 'NIFTY',
  expiry: savedCollectorConfig?.expiry || '', intervalMinutes: savedCollectorConfig?.intervalMinutes || 1,
  offsetBelow: savedCollectorConfig?.offsetBelow ?? 30, offsetAbove: savedCollectorConfig?.offsetAbove ?? 30,
  lastCapture: savedCollectorConfig?.running ? optionSnapshotStatus(savedCollectorConfig.symbol).lastCapture || null : null,
  lastError: null, inFlight: false,
};
function inIndianMarketHours(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  const weekday = get('weekday'); const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return ['Mon','Tue','Wed','Thu','Fri'].includes(weekday) && minutes >= 555 && minutes <= 930;
}
async function captureOptionSnapshot() {
  if (!snapshotCollector.running || snapshotCollector.inFlight || !inIndianMarketHours()) return;
  if (!isDhanConfigured()) { snapshotCollector.lastError = 'Configure Dhan Data API credentials to resume option-chain capture.'; return; }
  const now = Date.now();
  if (snapshotCollector.lastCapture && now - Date.parse(snapshotCollector.lastCapture) < snapshotCollector.intervalMinutes * 60_000) return;
  snapshotCollector.inFlight = true;
  try {
    const chain = await fetchDhanOptionChain(snapshotCollector.symbol, snapshotCollector.expiry);
    const step = STRIKE_STEPS[chain.symbol] || 50;
    const atm = Math.round(chain.underlyingPrice / step) * step;
    const rows: OptionSnapshotRow[] = chain.quotes
      .map(q => ({ ...q, offset: Math.round((q.strike - atm) / step) }))
      .filter(q => q.offset >= -snapshotCollector.offsetBelow && q.offset <= snapshotCollector.offsetAbove)
      .map(q => ({
        capturedAt: chain.updatedAt, symbol: chain.symbol, expiry: chain.expiry,
        underlyingPrice: chain.underlyingPrice, strike: q.strike, offset: q.offset, optionType: q.optionType,
        securityId: q.securityId, lastPrice: q.lastPrice, bid: q.bid, ask: q.ask, volume: q.volume,
        openInterest: q.openInterest, impliedVolatility: q.impliedVolatility,
        delta: q.delta, gamma: q.gamma, theta: q.theta, vega: q.vega,
      }));
    const count = saveOptionSnapshot(rows);
    if (!count) throw new Error('No ATM-relative strike quotes with valid prices were returned by Dhan.');
    snapshotCollector.lastCapture = chain.updatedAt;
    snapshotCollector.lastError = null;
  } catch (error) {
    snapshotCollector.lastError = error instanceof Error ? error.message : 'Option chain capture failed.';
  } finally { snapshotCollector.inFlight = false; }
}
setInterval(() => { void captureOptionSnapshot(); }, 15_000).unref();

app.get('/api/admin/option-snapshot-collector', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  return res.json({ ...snapshotCollector, stored: optionSnapshotStatus(snapshotCollector.symbol) });
});
app.post('/api/admin/option-snapshot-collector', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const action = String(req.body?.action || '');
  if (action === 'stop') {
    snapshotCollector.running = false;
    saveOptionSnapshotCollectorConfig({ symbol: snapshotCollector.symbol, expiry: snapshotCollector.expiry, intervalMinutes: snapshotCollector.intervalMinutes, running: false, offsetBelow: snapshotCollector.offsetBelow, offsetAbove: snapshotCollector.offsetAbove });
    return res.json({ ...snapshotCollector, stored: optionSnapshotStatus(snapshotCollector.symbol) });
  }
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Configure Dhan Data API credentials before starting option-chain capture.' });
  const symbol = String(req.body?.symbol || '').toUpperCase();
  const expiry = String(req.body?.expiry || '');
  const intervalMinutes = Number(req.body?.intervalMinutes);
  const offsetBelow = Number(req.body?.offsetBelow);
  const offsetAbove = Number(req.body?.offsetAbove);
  if (action !== 'start' || !['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'].includes(symbol) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(Date.parse(`${expiry}T00:00:00Z`)) || ![1,5].includes(intervalMinutes) ||
      !Number.isInteger(offsetBelow) || offsetBelow < 0 || offsetBelow > 100 || !Number.isInteger(offsetAbove) || offsetAbove < 0 || offsetAbove > 100 || offsetBelow + offsetAbove === 0) {
    return res.status(400).json({ error: 'Choose a supported index, valid expiry, 1 or 5 minute frequency, and 1 to 100 strikes on either side.' });
  }
  snapshotCollector.symbol = symbol; snapshotCollector.expiry = expiry;
  snapshotCollector.intervalMinutes = intervalMinutes as 1 | 5;
  snapshotCollector.offsetBelow = offsetBelow; snapshotCollector.offsetAbove = offsetAbove;
  snapshotCollector.running = true; snapshotCollector.lastError = null;
  saveOptionSnapshotCollectorConfig({ symbol, expiry, intervalMinutes: snapshotCollector.intervalMinutes, running: true, offsetBelow, offsetAbove });
  void captureOptionSnapshot();
  return res.json({ ...snapshotCollector, stored: optionSnapshotStatus(symbol) });
});

app.get('/api/admin/option-snapshots.csv', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.query.symbol || '').toUpperCase();
  const from = String(req.query.from || ''); const to = String(req.query.to || '');
  if (!['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'].includes(symbol) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
      !Number.isFinite(Date.parse(`${from}T00:00:00Z`)) || !Number.isFinite(Date.parse(`${to}T00:00:00Z`)) || from > to) {
    return res.status(400).json({ error: 'Choose a supported index and valid date range.' });
  }
  const rows = readOptionSnapshots(symbol, from, to);
  if (!rows.length) return res.status(404).json({ error: 'No captured option-chain snapshots exist for this index and date range.' });
  const headers = ['CapturedAt','Symbol','Expiry','UnderlyingPrice','Strike','ATMOffset','OptionType','SecurityId','LTP','Bid','Ask','DayVolume','OpenInterest','IV','Delta','Gamma','Theta','Vega'];
  const csv = [headers, ...rows.map(row => [row.capturedAt,row.symbol,row.expiry,row.underlyingPrice,row.strike,row.offset,row.optionType,row.securityId,row.lastPrice,row.bid,row.ask,row.volume,row.openInterest,row.impliedVolatility,row.delta,row.gamma,row.theta,row.vega])]
    .map(row => row.map(value => `"${String(value ?? '').replace(/"/g,'""')}"`).join(',')).join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');
  res.setHeader('Content-Disposition',`attachment; filename="${symbol}_option_chain_snapshots_${from}_${to}.csv"`);
  res.setHeader('Cache-Control','no-store'); return res.send('\uFEFF' + csv);
});
app.post('/api/dhan/configure', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const status = saveDhanCredentials(String(req.body?.clientId || ''), String(req.body?.accessToken || ''));
    clearQuoteRefreshState();
    return res.json({ success: true, status });
  } catch (err) {
    return res.status(400).json({ success: false, error: err instanceof Error ? err.message : 'Invalid Dhan credentials.' });
  }
});
app.post('/api/dhan/renew', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await renewDhanAccessToken();
    clearQuoteRefreshState();
    return res.json(result);
  } catch (err) {
    return res.status(502).json({ success: false, error: err instanceof Error ? err.message : 'Dhan token renewal failed.' });
  }
});
app.get('/api/fyers/status', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  return res.json({ status: getFyersSummary() });
});
app.get('/api/fyers/callback', (req: Request, res: Response) => {
  const receivedCode = typeof req.query.auth_code === 'string' && req.query.auth_code.length > 0;
  const failed = typeof req.query.error === 'string' && req.query.error.length > 0;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  res.type('html').status(failed || !receivedCode ? 400 : 200).send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fyers authorization</title><body style="font:16px system-ui;max-width:42rem;margin:12vh auto;padding:0 1rem;background:#0b1020;color:#e2e8f0"><h1>Fyers authorization ${failed || !receivedCode ? 'not completed' : 'received'}</h1><p>${failed ? 'Fyers did not complete authorization. Return to AlgoTrade and start login again.' : !receivedCode ? 'No authorization code was received. Return to AlgoTrade and start login again.' : 'Return to the authenticated AlgoTrade Data Manager. Paste this page’s full address into the Fyers authorization field and submit it to exchange the code.'}</p><p>The code is not exchanged on this page. Only the authenticated administrator flow can activate the daily token.</p></body></html>`);
});
app.post('/api/fyers/validate-session', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const status = getFyersSummary();
  const handshake = status.configured ? await testFyersHandshake() : null;
  return res.json({ status: getFyersSummary(), handshake, evaluation: evaluateFyersSessionHealth(status, handshake) });
});
app.post('/api/fyers/test', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const result = await testFyersHandshake();
  return res.status(result.success ? 200 : 502).json(result);
});
app.post('/api/fyers/exchange-authcode', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  if (!isSafeBrokerCredentialRequest(req)) return res.status(400).json({ success: false, message: 'Fyers authorization codes can only be exchanged over HTTPS or localhost.' });
  const authCodeOrUrl = typeof req.body?.authCodeOrUrl === 'string' ? req.body.authCodeOrUrl.trim() : '';
  if (!authCodeOrUrl || authCodeOrUrl.length > 8192) return res.status(400).json({ success: false, message: 'Provide a valid Fyers redirect URL or authorization code.' });
  try {
    const { accessToken: _privateToken, ...safeResult } = await exchangeFyersAuthCode(authCodeOrUrl);
    return res.status(safeResult.success ? 200 : 502).json({ ...safeResult, status: getFyersSummary() });
  } catch {
    return res.status(502).json({ success: false, message: 'Fyers authorization-code exchange failed.' });
  }
});
app.post('/api/fyers/clear-token', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  clearFyersRuntimeSession();
  return res.json({ success: true, status: getFyersSummary() });
});
app.post('/api/kotak-neo/test', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const result = await testKotakNeoHandshake();
  return res.status(result.success ? 200 : 502).json(result);
});
app.get('/api/kotak-neo/status', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  return res.json({ status: getKotakNeoSummary() });
});
app.post('/api/dhan/test', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try { return res.json(await testDhanHandshake()); }
  catch (err) { return res.status(502).json({ success: false, message: err instanceof Error ? err.message : 'Dhan handshake failed.' }); }
});

/** Returns the platform live market feed without exposing its internal provider configuration. */
app.get('/api/market/quotes', async (_req: Request, res: Response) => {
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Live market data is temporarily unavailable.' });
  let previousFetchAt = lastQuotesFetchTime;
  try {
    const quotes = await refreshCachedDhanQuotes();
    const marketOpen = inIndianMarketHours();
    const freshnessLimitMs = marketOpen ? 15_000 : 300_000;
    const stale = Date.now() - lastQuotesFetchTime > freshnessLimitMs;
    const streamState = {...dhanQuoteStream.status(),missingSymbols:dhanQuoteStream.missingInstruments().map((item)=>quoteStreamInstruments.get(`${item.exchangeSegment}|${item.securityId}`)?.symbol||item.securityId)};
    return res.json({ quotes, source: cachedQuotesSource, feedState: streamState, cached: previousFetchAt === lastQuotesFetchTime,
      stale, marketOpen,
      error: stale ? quoteRetryError || 'Showing the last saved quote while Dhan refresh is delayed.'
        : marketOpen ? null : 'The Indian market is closed. Showing Dhan\'s last returned prices.',
      timestamp: new Date(lastQuotesFetchTime).toISOString() });
  } catch (err) {
    const category = marketFailureCategory(err);
    const retryAfterSeconds = quoteRetryAfter > Date.now() ? Math.ceil((quoteRetryAfter - Date.now()) / 1000) : 0;
    return res.status(502).json({ error: quoteRetryError || marketFailureUserMessage(category, err), category, retryAfterSeconds });
  }
});

/**
 * Inspect currently stored cache files on disk without triggering any network download
 */
app.get('/api/market/cache-status', (_req: Request, res: Response) => {
  res.json({
    files: listCachedFiles(),
    activeBroker: activeDataBroker,
    timestamp: new Date().toISOString(),
  });
});

/** Read one persistent candle file for the admin cache inspector without updating it from a broker. */
app.get('/api/market/cache-file', (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  const interval = String(req.query.interval || '').trim().toLowerCase();
  if (!/^[A-Z0-9_-]+$/.test(symbol) || !/^(1m|5m|15m|30m|1h|4h|1d|1w)$/.test(interval)) {
    return res.status(400).json({ error: 'A valid symbol and interval are required.' });
  }
  const stored = readCachedCandles(symbol, interval);
  if (!stored) return res.status(404).json({ error: 'No persistent candle file exists for that symbol and interval.' });
  return res.json({ symbol, interval, candles: stored.candles });
});

app.get('/api/market/cache-file.csv', (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  const interval = String(req.query.interval || '').trim().toLowerCase();
  if (!/^[A-Z0-9_-]+$/.test(symbol) || !/^(1m|5m|15m|30m|1h|4h|1d|1w)$/.test(interval)) {
    return res.status(400).json({ error: 'A valid symbol and interval are required.' });
  }
  const stored = readCachedCandles(symbol, interval);
  if (!stored) return res.status(404).json({ error: 'No persistent candle file exists for that symbol and interval.' });
  const csv = [
    'Time,Timestamp,Open,High,Low,Close,Volume',
    ...stored.candles.map((candle) => `${candle.time},${candle.timestamp},${candle.open.toFixed(2)},${candle.high.toFixed(2)},${candle.low.toFixed(2)},${candle.close.toFixed(2)},${candle.volume}`),
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${symbol}_${interval}_Persistent_Candles.csv"`);
  return res.send(csv);
});

/**
 * Historical OHLCV Candle Endpoint. Cache is accepted only when tagged as Dhan data.
 */
app.get('/api/market/history', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many historical-data requests. Wait a minute and try again.' });
  const symbol = ((req.query.symbol as string) || 'NIFTY').toUpperCase();
  const range = (req.query.range as string) || '1y';
  const rawInterval = (req.query.interval as string) || '1d';
  const interval = normalizeTimeframe(rawInterval);
  if(req.query.backtestCanonical==='1'&&!isSupportedHistoricalOptionInterval(rawInterval))return res.status(400).json({error:'Choose a supported backtest interval (1–240 minutes, 1d, or 1w).'});
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
  const exactDateRange = startDate || endDate ? { from: startDate, to: endDate } : undefined;
  if (exactDateRange && (!startDate || !endDate)) {
    return res.status(400).json({ error: 'Both startDate and endDate are required for an exact backtest history request.' });
  }
  const requestAbort = new AbortController();
  req.once('aborted', () => requestAbort.abort());
  res.once('close', () => { if (!res.writableFinished) requestAbort.abort(); });
  const forceAppend = req.query.append === 'true';
  const broker = resolveRequestedBroker(req);
  const canonicalBacktest=req.query.backtestCanonical==='1';
  const baseInterval: ValidTimeframe = canonicalBacktest ? '1m' :
    interval === '30m' ? '15m' :
    interval === '4h' ? '1h' :
    interval === '1w' ? '1d' : interval;
  const requireFreshDhan = req.query.fresh === 'true';
  if (requireFreshDhan) {
    if (!isDhanConfigured()) {
      return res.status(503).json({ error: 'Live market data is temporarily unavailable. Contact support if the issue continues.' });
    }
    try {
      const to = exactDateRange?.to || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const dayCount = range === '5y' ? 1826 : range === '3y' ? 1096 : range === '2y' ? 731 : range === '1y' ? 366 : range === '6mo' ? 183 : range === '3mo' ? 93 : range === '2mo' ? 61 : range === '1mo' ? 32 : 8;
      const from = exactDateRange?.from || new Date(Date.parse(`${to}T00:00:00Z`) - dayCount * 86400000).toISOString().slice(0, 10);
      const candles = await fetchDhanHistoricalCandles(symbol, baseInterval, from, to, requestAbort.signal);
      if (!candles || candles.length < 2) {
        return res.status(502).json({ error: `The market data service returned fewer than two historical candles for ${symbol} (${interval}, ${from} to ${to}).` });
      }
      const spotKey=dhanSpotSeriesKey(symbol);
      writeFnoOptionSeries(spotKey,baseInterval,from,to,candles,'dhan-api-v2-spot-fresh');
      const sqlState=readFnoOptionSeries(spotKey,baseInterval,from,to);
      const sqlTimestamps=new Set(sqlState.candles.map(candle=>candle.timestamp));
      const sqlHasEveryFreshCandle=candles.every(candle=>sqlTimestamps.has(candle.timestamp));
      const previous = readCachedCandles(symbol, baseInterval);
      const rangeStartTs = Date.parse(`${from}T00:00:00Z`);
      const rangeEndTs = Date.parse(`${to}T23:59:59.999Z`);
      const mergedCandles = [
        ...(previous?.candles || []).filter((candle) => candle.timestamp < rangeStartTs || candle.timestamp > rangeEndTs),
        ...candles,
      ].sort((a, b) => a.timestamp - b.timestamp);
      writeCachedCandles(symbol, baseInterval, mergedCandles, previous?.updateCount || 0);
      const finalCandles = interval === baseInterval
        ? candles
        : aggregateCandles(candles, interval);
      return res.json({ symbol, range, interval, baseInterval, dataProvider: 'platform-market-data', source: 'live-fetch', count: finalCandles.length,
        sqlCache:{status:sqlHasEveryFreshCandle?'stored':'partial',database:'fno_market.sqlite',seriesKey:spotKey,candles:sqlState.candles.length,
          requestedBars:candles.length,
          coverageMarker:sqlState.covered?'provider-window':'partial'},candles: finalCandles });
    } catch (err) {
      if (requestAbort.signal.aborted || res.destroyed) return;
      console.warn(`Dhan backtest history fetch failed for ${symbol}:`, String(err instanceof Error?err.message:err).replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,'[redacted]'));
      const message = marketUserError(err, 'Historical data request failed.');
      return res.status(502).json({ error: `Historical market data is unavailable: ${message} No backtest was run.` });
    }
  }

  // Exact completed backtest windows use the SQLite range cache. The general
  // cache updater refreshes its recent tail by design, which caused repeated
  // 5-day provider downloads for an older, already-covered backtest window.
  if (exactDateRange && broker === 'dhan') {
    const { from, to } = exactDateRange;
    const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    try {
      const spotKey = dhanSpotSeriesKey(symbol);
      const before = readFnoOptionSeries(spotKey, baseInterval, from, to);
      if(canonicalBacktest){
        const staged=await fetchDhanHistoricalCandlesCached(symbol,'1m',from,to,requestAbort.signal);
        if(requestAbort.signal.aborted||res.destroyed)return;
        if(staged.length){
          const beforeTimes=new Set(before.candles.map(candle=>candle.timestamp));
          const newRows=staged.filter(candle=>!beforeTimes.has(candle.timestamp));
          if(newRows.length||!before.covered)writeFnoOptionSeries(spotKey,'1m',from,to,staged,'backtest-canonical-1m');
        }
        const sql=readFnoOptionSeries(spotKey,'1m',from,to);
        const persisted=sql.candles.filter(candle=>candle.time.slice(0,10)>=from&&candle.time.slice(0,10)<=to);
        const allStagedPersisted=staged.every(candle=>sql.candles.some(row=>row.timestamp===candle.timestamp));
        if(persisted.length<2||!allStagedPersisted)return res.status(503).json({error:'One-minute underlying data could not be confirmed in SQLite. No backtest was run.',sqlStatus:'incomplete'});
        const evaluated=aggregateMinuteCandles(filterDhanIntradaySessionCandles(persisted,'1m',String(symbol)),interval);
        if(evaluated.length<2)return res.status(422).json({error:`Fewer than two complete ${interval} bars could be aggregated from stored one-minute candles. No backtest was run.`});
        return res.json({symbol,range,interval,baseInterval:'1m',dataProvider:before.covered&&to<todayIst?'SQLite one-minute cache':'Dhan fetched missing one-minute bars and confirmed SQLite persistence',
          source:before.covered&&to<todayIst?'cache':'incremental_append',count:evaluated.length,wasClamped:false,maxAllowed:'5y',
          sqlCache:{status:'stored',database:'fno_market.sqlite',seriesKey:spotKey,candles:sql.candles.length,requestedBars:staged.length,
            requiredBarsPersisted:staged.length,coverageMarker:sql.covered?'provider-window':'partial',storageInterval:'1m',derivedInterval:interval},candles:evaluated});
      }
      let exactCandles: Candle[];
      if (forceAppend) {
        exactCandles = await fetchDhanHistoricalCandles(symbol, baseInterval, from, to, requestAbort.signal);
        if (exactCandles.length) writeFnoOptionSeries(spotKey, baseInterval, from, to, exactCandles, 'dhan-api-v2-spot');
      } else {
        exactCandles = await fetchDhanHistoricalCandlesCached(symbol, baseInterval, from, to, requestAbort.signal);
      }
      if (exactCandles.length < 2) {
        return res.status(502).json({ error: `The market data service returned fewer than two historical candles for ${symbol} (${interval}, ${from} to ${to}).` });
      }
      const previous = readCachedCandles(symbol, baseInterval);
      const merged = mergeAndAppendCandles(previous?.candles || [], exactCandles);
      if (!previous || merged.length !== previous.candles.length || forceAppend) {
        writeCachedCandles(symbol, baseInterval, merged, previous?.updateCount || 0);
      }
      const finalCandles = interval === baseInterval ? exactCandles : aggregateCandles(exactCandles, interval);
      const cacheHit = before.covered && to < todayIst && !forceAppend;
      const sqlAfter=readFnoOptionSeries(spotKey,baseInterval,from,to);
      return res.json({
        symbol, range, interval, baseInterval, dataProvider: cacheHit ? 'dhan-api-v2 SQLite history cache' : 'dhan-api-v2',
        source: cacheHit ? 'cache' : 'incremental_append', count: finalCandles.length, wasClamped: false,
        maxAllowed: baseInterval === '1h' ? '2y' : '5y',
        sqlCache:{status:sqlAfter.covered?'stored':'partial',database:'fno_market.sqlite',candles:sqlAfter.candles.length,
          coverageMarker:sqlAfter.covered?'provider-window':'partial'},
        meta: {
          fileName: `${symbol.toUpperCase()}_${baseInterval}.json`, symbol: symbol.toUpperCase(), interval: baseInterval,
          totalStoredBars: merged.length, newlyAppendedBars: Math.max(0, merged.length - (previous?.candles.length || 0)),
          earliestBarTime: merged[0]?.time || '', latestBarTime: merged.at(-1)?.time || '', lastUpdatedIso: new Date().toISOString(),
        },
        candles: finalCandles,
      });
    } catch (err) {
      if (requestAbort.signal.aborted || res.destroyed) return;
      console.warn(`Exact Dhan history retrieval failed for ${symbol}:`, String(err instanceof Error?err.message:err).replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,'[redacted]'));
      return res.status(502).json({ error: marketUserError(err, 'Historical market data is unavailable.') });
    }
  }

  let dataProvider = 'dhan-api-v2';

  try {
    const providerFetchedCandles:Candle[]=[];
    const storeResult = await getOrUpdateCandles(
      symbol,
      baseInterval,
      range,
      async (sym, rng, int) => {
        const fetched = await fetchCandlesViaDataBroker(sym, rng, normalizeTimeframe(int), broker, requestAbort.signal);
        dataProvider = fetched.dataProvider;
        if(Array.isArray(fetched.candles))providerFetchedCandles.push(...fetched.candles);
        return fetched.candles;
      },
      forceAppend
    );

    if (storeResult.source === 'cache') {
      dataProvider = 'dhan-api-v2 persistent cache';
    }

    const historyCandles=filterDhanIntradaySessionCandles(storeResult.candles,baseInterval,symbol);
    let sqlCache:Record<string,unknown>={status:'not-written'};
    if(broker==='dhan'&&historyCandles.length){
      const sqlFrom=historyCandles[0].time.slice(0,10);
      const sqlTo=historyCandles[historyCandles.length-1].time.slice(0,10);
      const seriesKey=dhanSpotSeriesKey(symbol);
      try{
        const beforeSql=readFnoOptionSeries(seriesKey,baseInterval,sqlFrom,sqlTo);
        const storedTimestamps=new Set(beforeSql.candles.map(candle=>candle.timestamp));
        const missingSqlCandles=historyCandles.filter(candle=>!storedTimestamps.has(candle.timestamp));
        if(missingSqlCandles.length||!beforeSql.covered){
          writeFnoOptionSeries(seriesKey,baseInterval,sqlFrom,sqlTo,missingSqlCandles,'dhan-api-v2-general-history');
        }
        if(providerFetchedCandles.length){
          const freshFrom=providerFetchedCandles[0].time.slice(0,10);
          const freshTo=providerFetchedCandles[providerFetchedCandles.length-1].time.slice(0,10);
          writeFnoOptionSeries(seriesKey,baseInterval,freshFrom,freshTo,providerFetchedCandles,'dhan-api-v2-general-history');
        }
        const sqlState=readFnoOptionSeries(seriesKey,baseInterval,sqlFrom,sqlTo);
        const sqlTimestamps=new Set(sqlState.candles.map(candle=>candle.timestamp));
        const requiredBarsPersisted=historyCandles.filter(candle=>sqlTimestamps.has(candle.timestamp)).length;
        sqlCache={status:requiredBarsPersisted===historyCandles.length?'stored':'partial',database:'fno_market.sqlite',seriesKey,from:sqlFrom,to:sqlTo,
          requestedBars:historyCandles.length,requiredBarsPersisted,
          candles:sqlState.candles.length,coverageMarker:sqlState.covered?'provider-window':'partial'};
      }catch(error){
        const message=error instanceof Error?error.message:'SQLite persistence failed.';
        const safeError=/SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(message)
          ?'SQLite is busy; the historical SQL mirror was not updated.'
          :'Historical SQL persistence failed; check the server log.';
        sqlCache={status:'failed',database:'fno_market.sqlite',seriesKey,error:safeError};
        console.error(`Dhan history SQLite persistence failed for ${symbol}:`,message.slice(0,180));
      }
    }

    let finalCandles = historyCandles;
    if (interval !== baseInterval) {
      finalCandles = aggregateCandles(historyCandles, interval);
    }

    return res.json({
      symbol,
      range: storeResult.clampedRange,
      requestedRange: range,
      interval,
      baseInterval,
      dataProvider: 'platform-market-data',
      count: finalCandles.length,
      source: storeResult.source,
      wasClamped: storeResult.wasClamped,
      maxAllowed: storeResult.maxAllowed,
      meta: storeResult.meta,
      sqlCache,
      candles: finalCandles,
    });
  } catch (err) {
    if(requestAbort.signal.aborted||res.destroyed)return;
    console.warn(`CandleStore retrieval error for ${symbol}:`, err);
    return res.status(502).json({ error: marketUserError(err, 'Historical market data is unavailable.') });
  }
});

/** Fetch real, expired option contract candles for every configured strategy leg. */
function getFnoMissingRanges(
  spotCandles: Candle[],
  legSeries: Array<{ legId: string; candles: Candle[] }>
): Array<{ from: string; to: string; legIds: string[]; bars: number }> {
  const timestampsByLeg = new Map(legSeries.map((series) => [
    series.legId,
    new Set(series.candles.map((candle) => candle.timestamp)),
  ]));
  const ranges: Array<{ from: string; to: string; legIds: string[]; bars: number }> = [];
  let current: { from: string; to: string; legIds: string[]; bars: number } | null = null;
  let previousSpotIndex = -2;
  const formatTime = (timestamp: number) => new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));

  for (let index = 0; index < spotCandles.length; index++) {
    const candle = spotCandles[index];
    const missingLegIds = legSeries
      .filter((series) => !timestampsByLeg.get(series.legId)?.has(candle.timestamp))
      .map((series) => series.legId)
      .sort();
    if (!missingLegIds.length) {
      current = null;
      previousSpotIndex = -2;
      continue;
    }
    if (current && previousSpotIndex === index - 1 && current.legIds.join(',') === missingLegIds.join(',')) {
      current.to = formatTime(candle.timestamp);
      current.bars++;
    } else {
      current = {
        from: formatTime(candle.timestamp),
        to: formatTime(candle.timestamp),
        legIds: missingLegIds,
        bars: 1,
      };
      ranges.push(current);
    }
    previousSpotIndex = index;
  }
  return ranges;
}

function getMissingCandleRanges(
  expectedCandles: Candle[],
  actualTimestamps: Iterable<number>
): Array<{ from: string; to: string; bars: number }> {
  const actual = new Set(actualTimestamps);
  const missing = expectedCandles.filter(candle => !actual.has(candle.timestamp));
  const ranges: Array<{ from: string; to: string; bars: number }> = [];
  const formatTime = (timestamp: number) => new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(timestamp));
  for (let index = 0; index < missing.length; index++) {
    const candle = missing[index];
    const current = ranges[ranges.length - 1];
    const previous = missing[index - 1];
    if (current && previous && previous.timestamp + 60_000 === candle.timestamp) {
      current.to = formatTime(candle.timestamp);
      current.bars++;
    } else {
      ranges.push({ from: formatTime(candle.timestamp), to: formatTime(candle.timestamp), bars: 1 });
    }
  }
  return ranges;
}

function tradingSessionDates(candles: Candle[]): string[] {
  return [...new Set(candles.map((candle) => candle.time.slice(0, 10)))]
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
}

type DhanRollingDownloadTask = { key:string; side:'CE'|'PE'; offset:number; from:string; to:string; dates:string[] };
type DhanIndividualDownloadTask = { key:string; contract:any; from:string; to:string };
type FyersExpiredDownloadTask = {key:string;side:'CE'|'PE';offset:number;from:string;to:string;dates:string[]};

function buildDhanDownloadPlan(input:{
  symbol:string;startDate:string;endDate:string;interval:string;cycle:'WEEKLY'|'MONTHLY';expiryStep:0|1;mode:RetrievalMode;
  optionTypes:Array<'CE'|'PE'>;offsets:number[];spotCandles:Candle[];contracts:any[];
  rollingVerified:boolean;individualVerified:boolean;fyersVerified:boolean;spotRequests?:number;storedRows?:ReturnType<typeof readDhanHistoricalOptionRows>;
}) {
  const {symbol,startDate,endDate,interval,cycle,expiryStep,mode,optionTypes,offsets,spotCandles,contracts} = input;
  const today = new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  const apiRangeStart = dhanFiveYearApiStart(today);
  const strikeInterval = dhanOptionStrikeInterval(contracts);
  const contractByKey = new Map(contracts.map(contract => [`${contract.expiryDate}|${contract.optionType}|${contract.strike}`,contract]));
  const dateAtms = new Map<string,Set<number>>();
  for (const candle of spotCandles) {
    if (!strikeInterval || candle.time.slice(0,10)<startDate || candle.time.slice(0,10)>endDate) continue;
    const date = candle.time.slice(0,10), atms = dateAtms.get(date) || new Set<number>();
        atms.add(dhanAtmStrike(candle.close,strikeInterval)); dateAtms.set(date,atms);
  }
  const sessionCalendar=listIndexTradingSessions(symbol,startDate,endDate);
  const sessions=sessionCalendar.filter(session=>session.kind==='regular'||session.kind==='special').map(session=>session.date);
  const unsupportedCycleDates=sessions.filter(date=>indexOptionCycleUnavailableReason(symbol,cycle,date)!==null);
  const expiryUnresolvedDates=sessions.filter(date=>!unsupportedCycleDates.includes(date)&&!expiryForSession(date,cycle,contracts,expiryStep,symbol));
  const eligibleCycleSessions=sessions.filter(date=>!unsupportedCycleDates.includes(date)&&!expiryUnresolvedDates.includes(date));
  const unknownCalendarDates=sessionCalendar.filter(session=>session.kind==='calendar-unknown').map(session=>session.date);
  const missingSpotDates=eligibleCycleSessions.filter(date=>!dateAtms.has(date));
  // Option coverage must be measured against the exchange session clock, not
  // the spot response: spot itself can have missing minutes and would hide the
  // same missing option timestamps from the repair planner.
  const expectedTimestampsByDate=new Map<string,Set<number>>();
  const expectedCandlesByDate=new Map<string,ReturnType<typeof expectedIndexOptionSessionCandles>>();
  for(const date of eligibleCycleSessions){
    const expected=expectedIndexOptionSessionCandles(symbol,[date],sessionDate=>expiryForSession(sessionDate,cycle,contracts,expiryStep,symbol));
    expectedCandlesByDate.set(date,expected);
    expectedTimestampsByDate.set(date,new Set(expected.map(candle=>candle.timestamp)));
  }
  const storedTimestampsBySeriesDate=new Map<string,Set<number>>();
  const plannerStoredRows:ReturnType<typeof readDhanHistoricalOptionRows>=[];
  for(const row of input.storedRows||[]){
    if(row.expiryCycle!==cycle||(row.expiryStep??0)!==expiryStep)continue;
    if(!isVerifiedDhanHistoricalOptionRow(row))continue;
    if(row.expiryDate.startsWith('ROLLING_')&&row.expiryDate!==`ROLLING_${cycle}_${expiryStep}`)continue;
    const selectedExpiry=expiryForSession(row.time.slice(0,10),cycle,contracts,expiryStep,symbol);
    if(selectedExpiry&&row.expiryDate!==selectedExpiry)continue;
    plannerStoredRows.push(row);
    const key=`${row.time.slice(0,10)}|${row.optionType}|${row.atmOffset}`;
    const timestamps=storedTimestampsBySeriesDate.get(key)||new Set<number>();timestamps.add(row.timestamp);storedTimestampsBySeriesDate.set(key,timestamps);
  }
  const individualOffsets = !input.individualVerified || mode === 'ROLLING_API' ? []
    : mode === 'INDIVIDUAL_CONTRACT' ? offsets
      : input.rollingVerified ? offsets.filter(offset=>Math.abs(offset)>10) : offsets;
  const individualDates = new Map<string,{contract:any;dates:Set<string>}>();
  if (individualOffsets.length) for (const date of eligibleCycleSessions) {
    const expiry = expiryForSession(date,cycle,contracts,expiryStep,symbol);
    if (!expiry) continue;
    const atms = dateAtms.get(date) || new Set<number>();
    for (const side of optionTypes) for (const offset of individualOffsets) for (const atm of atms) {
      const strike = Number((atm+offset*(strikeInterval||0)).toFixed(6));
      const contract = contractByKey.get(`${expiry}|${side}|${strike}`);
      // Dhan's individual intraday endpoint only has active contracts. A past
      // expiry must use the rolling endpoint or remain unavailable.
      if (!contract || contract.expiryDate < today) continue;
      const entry = individualDates.get(contract.securityId) || {contract,dates:new Set<string>()};
      entry.dates.add(date); individualDates.set(contract.securityId,entry);
    }
  }
  const individualTasks:DhanIndividualDownloadTask[] = [];
  let individualRequests = 0, individualPlanned = 0;
  for (const {contract,dates} of individualDates.values()) {
    const sorted = [...dates].sort(), from = sorted[0], to = sorted.at(-1)!;
    const cacheKey = dhanIndividualSeriesCacheKey(contract);
    const ranges = listFnoOptionCoverageRanges(cacheKey,interval);
    const chunks = dateChunks(from,to,90);
    individualPlanned += chunks.length;
    for (const chunk of chunks) {
      if (isOptionRangeCovered(ranges,chunk.from,chunk.to)) continue;
      individualRequests++;
      individualTasks.push({key:`individual|${contract.securityId}|${contract.expiryDate}|${chunk.from}|${chunk.to}`,contract,from:chunk.from,to:chunk.to});
    }
  }

  const rollingDatesBySeries = new Map<string,Set<string>>();
  const rollingOffsets = mode === 'INDIVIDUAL_CONTRACT' || !input.rollingVerified ? [] : offsets.filter(offset=>Math.abs(offset)<=10);
  for (const date of eligibleCycleSessions) {
    if (date < apiRangeStart) continue;
    const atms = dateAtms.get(date) || new Set<number>();
    if (!atms.size) continue;
    for (const side of optionTypes) for (const offset of rollingOffsets) {
      // Rolling option requests take an underlying ID and ATM offset; they do
      // not need a historical option Security ID from the current master.
      const key = `${side}|${offset}`, dates = rollingDatesBySeries.get(key) || new Set<string>();
      dates.add(date); rollingDatesBySeries.set(key,dates);
    }
  }
  const rollingTasks:DhanRollingDownloadTask[] = [];
  let rollingRequests = 0, rollingPlanned = 0;
  for (const [series,dates] of rollingDatesBySeries) {
    const [side,rawOffset] = series.split('|') as ['CE'|'PE',string];
    const offset = Number(rawOffset), cacheKey = dhanRollingSeriesCacheKey(symbol,cycle,side,offset,expiryStep);
    const ranges = [...listFnoOptionCoverageRanges(cacheKey,interval),...listDhanHistoricalOptionCoverage({underlying:symbol,interval,expiryCycle:cycle,
      expiryStep,optionType:side,atmOffset:offset})];
    const eligibleDates = [...dates].sort();
    const fullChunks = groupDhanTradingDateRanges(eligibleDates,30);
    const timestampGaps=eligibleDates.filter(date=>{
      const expected=expectedTimestampsByDate.get(date);if(!expected?.size)return false;
      const present=storedTimestampsBySeriesDate.get(`${date}|${side}|${offset}`);
      return !present||[...expected].some(timestamp=>!present.has(timestamp));
    });
    const missingDates = [...new Set([...datesMissingOptionCoverage(eligibleDates,ranges),...timestampGaps])].sort();
    rollingPlanned += fullChunks.length;
    const missingChunks = groupDhanTradingDateRanges(missingDates,30);
    rollingRequests += missingChunks.length;
    for (const chunk of missingChunks) {
      rollingTasks.push({key:`rolling|${chunk.from}|${chunk.to}|${side}|${offset}|expiry${expiryStep}`,side,offset,from:chunk.from,to:chunk.to,dates:chunk.sessions});
    }
  }
  const fyersDates=eligibleCycleSessions.filter(date=>date>='2018-10-10'&&date<today);
  const fyersFallbackOffsets=offsets.filter(offset=>Math.abs(offset)<=20);
  const fyersTasks:FyersExpiredDownloadTask[]=[];
  if(mode==='HYBRID'&&input.fyersVerified&&fyersDates.length){
    const gapKeys=new Set(findMissingOptionSeriesMinutes({dates:fyersDates,optionTypes,offsets:fyersFallbackOffsets,
      expectedByDate:expectedCandlesByDate,storedRows:plannerStoredRows})
      .map(gap=>`${gap.date}|${gap.optionType}|${gap.atmOffset}`));
    for(const side of optionTypes)for(const offset of fyersFallbackOffsets){
      const missingDates=fyersDates.filter(date=>gapKeys.has(`${date}|${side}|${offset}`));
      for(const chunk of groupDhanTradingDateRanges(missingDates,30)){
        fyersTasks.push({key:`fyers-expired|${side}|${offset}|${chunk.from}|${chunk.to}`,side,offset,from:chunk.from,to:chunk.to,dates:chunk.sessions});
      }
    }
  }
  const expiryBuckets=new Set(fyersDates.map(date=>cycle==='WEEKLY'?date.slice(0,4)+'|'+Math.floor((Date.parse(`${date}T00:00:00Z`)-Date.parse(`${date.slice(0,4)}-01-01T00:00:00Z`))/604800000):date.slice(0,7))).size;
  const fyersMasterRequests=fyersTasks.length?Math.ceil((Date.parse(`${fyersDates.at(-1)}T00:00:00Z`)-Date.parse(`${fyersDates[0]}T00:00:00Z`))/86400000/365)+expiryBuckets:0;
  // Cold-cache upper estimate: one historical candle query per requested
  // outer side/offset and expiry, plus expiry/contract discovery calls.
  const fyersHistoryRequests=fyersTasks.length?fyersTasks.length*expiryBuckets:0;
  const fyersRequests=fyersTasks.length?fyersMasterRequests+fyersHistoryRequests:0;
  const cachedRequests = Math.max(0,individualPlanned+rollingPlanned-individualRequests-rollingRequests);
  const spotRequests=input.spotRequests||0;
  return {strikeInterval,sessions,eligibleCycleSessions,unsupportedCycleDates,expiryUnresolvedDates,unknownCalendarDates,missingSpotDates,individualTasks,rollingTasks,fyersTasks,spotRequests,individualRequests,rollingRequests,fyersRequests,fyersHistoryRequests,
    fyersMasterRequests,fyersExpiryBuckets:expiryBuckets,cachedRequests,
    totalRequests:spotRequests+individualRequests+rollingRequests+fyersRequests,eligibleDates:eligibleCycleSessions.filter(date=>date>=apiRangeStart).length};
}

app.post('/api/market/fno-backtest-history', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many options-history requests. Wait a minute and try again.' });
  const { symbol, interval, startDate, endDate, legs } = req.body || {};
  const validationError = validateHistoricalOptionBacktestRequest({ symbol, startDate, endDate, legs });
  if (validationError) return res.status(400).json({ error: validationError });
  if (!isSupportedHistoricalOptionInterval(interval)) {
    return res.status(400).json({ error: 'Choose a supported candle interval for the historical option backtest.' });
  }
  const requestAbort = new AbortController();
  const backtestActivityId=startAdminActivity('backtest','Historical options backtest data preparation started',{
    symbol:String(symbol).toUpperCase(),interval:String(interval),startDate:String(startDate),endDate:String(endDate),legs:Array.isArray(legs)?legs.length:0,
  });
  const backtestActivityStarted=Date.now();
  let activityFinalized=false;
  const finalizeActivity=(status:'complete'|'failed'|'cancelled',message:string,details:Record<string,unknown>)=>{
    if(activityFinalized)return;
    activityFinalized=true;
    finishAdminActivity(backtestActivityId,status,message,details);
  };
  const cancelBacktestRequest=()=>{
    requestAbort.abort();
    finalizeActivity('cancelled','Historical options preparation cancelled because the client disconnected',{cancelled:true,durationMs:Date.now()-backtestActivityStarted});
  };
  req.once('aborted',cancelBacktestRequest);
  req.socket.once('close',()=>{if(!res.writableFinished)cancelBacktestRequest();});
  res.once('close',()=>{if(!res.writableFinished)cancelBacktestRequest();});
  const yieldForRequestLifecycle=async()=>{
    await new Promise<void>(resolve=>setImmediate(resolve));
    if(requestAbort.signal.aborted||res.destroyed||req.socket.destroyed){
      if(!requestAbort.signal.aborted)cancelBacktestRequest();
      throw Object.assign(new Error('Historical options preparation was cancelled because the client disconnected.'),{name:'AbortError'});
    }
  };
  res.on('finish',()=>finalizeActivity(res.statusCode>=400?'failed':'complete',
    res.statusCode>=400?'Historical options backtest preparation failed':`Historical options backtest data prepared (HTTP ${res.statusCode})`,
    {httpStatus:res.statusCode,durationMs:Date.now()-backtestActivityStarted}));
  try {
    const routeStartedAt=performance.now();
    let spotDownloadMs=0,sqliteLoadMs=0,optionProviderMs=0;
    const requestedInterval = normalizeTimeframe(String(interval || '1m'));
    const baseInterval: ValidTimeframe = '1m';
    const expectedSessions=listIndexTradingSessions(String(symbol),String(startDate),String(endDate));
    const unverifiedSessionDates=expectedSessions.filter(session=>!session.calendarVerified).map(session=>session.date);
    if(unverifiedSessionDates.length){
      return res.status(422).json({error:`The exchange-session calendar is not verified for ${unverifiedSessionDates.slice(0,8).join(', ')}${unverifiedSessionDates.length>8?'…':''}. No option backtest was prepared.`,unverifiedSessionDates});
    }
    const expectedSessionDates=expectedSessions.filter(session=>session.kind==='regular'||session.kind==='special').map(session=>session.date);
    const expectedSpotGrid=expectedIndexSessionCandles(String(symbol),expectedSessionDates);
    if(!expectedSpotGrid.length){
      return res.status(422).json({error:`The selected date range contains no verified ${String(symbol).toUpperCase()==='SENSEX'?'BSE':'NSE'} trading-session candles. No option backtest was prepared.`});
    }
    const expectedSpotTimestamps=new Set(expectedSpotGrid.map(candle=>candle.timestamp));
    const spotCacheKey=dhanSpotSeriesKey(String(symbol));
    const spotSqlBefore=readFnoOptionSeries(spotCacheKey,baseInterval,String(startDate),String(endDate));
    updateAdminActivity(backtestActivityId,spotSqlBefore.covered?'Checking SQL: underlying data is cached':'Checking SQL: underlying data missing; downloading and storing',{
      phase:'SQL coverage',sqlStatus:spotSqlBefore.covered?'cached':'missing',cachedBars:spotSqlBefore.candles.length,downloadedBars:0});
    const spotStartedAt=performance.now();
    let stagedSpotCandles:Candle[]=[];
    stagedSpotCandles = await fetchDhanHistoricalCandlesCached(String(symbol), '1m', String(startDate), String(endDate), requestAbort.signal);
    spotDownloadMs=performance.now()-spotStartedAt;
    let spotSqlAfter=readFnoOptionSeries(spotCacheKey,'1m',String(startDate),String(endDate));
    const sqlSpotTimestamps=new Set(spotSqlAfter.candles.map(candle=>candle.timestamp));
    const missingSpotSqlCandles=stagedSpotCandles.filter(candle=>!sqlSpotTimestamps.has(candle.timestamp));
    if(missingSpotSqlCandles.length||(!spotSqlAfter.covered&&stagedSpotCandles.length)){
      writeFnoOptionSeries(spotCacheKey,'1m',String(startDate),String(endDate),stagedSpotCandles,'backtest-canonical-1m');
      spotSqlAfter=readFnoOptionSeries(spotCacheKey,'1m',String(startDate),String(endDate));
    }
    const persistedSpotTimestamps=new Set(spotSqlAfter.candles.map(candle=>candle.timestamp));
    const sqlSpotReady=stagedSpotCandles.length>=2&&stagedSpotCandles.every(candle=>persistedSpotTimestamps.has(candle.timestamp));
    // Compare the provider/cache result to the exchange's expected 1m grid.
    // Deriving the backtest timeline only from returned spot rows would hide
    // missing underlying minutes and let incomplete option history pass.
    const rawSpotCandles=spotSqlAfter.candles.filter(candle=>expectedSpotTimestamps.has(candle.timestamp))
      .sort((a,b)=>a.timestamp-b.timestamp);
    updateAdminActivity(backtestActivityId,sqlSpotReady
      ?`Underlying data ready in SQLite (${rawSpotCandles.length} required bars persisted)`
      :`Underlying SQL incomplete (${persistedSpotTimestamps.size}/${rawSpotCandles.length} required bars persisted)`,{
      phase:'Underlying SQL ready',sqlStatus:sqlSpotReady?'complete':'partial',cachedBars:spotSqlBefore.candles.length,
      downloadedBars:missingSpotSqlCandles.length,bars:spotSqlAfter.candles.length,requiredBars:rawSpotCandles.length});
    if(!sqlSpotReady){
      return res.status(503).json({error:'Underlying history could not be confirmed in SQLite. No option data was prepared and no backtest was run.'});
    }
    const missingSpotTimestamps=findMissingExpectedTimestamps(expectedSpotGrid.map(candle=>candle.timestamp),rawSpotCandles.map(candle=>candle.timestamp));
    const spotMissingRanges=getMissingCandleRanges(expectedSpotGrid,rawSpotCandles.map(candle=>candle.timestamp));
    const spotCandles = aggregateMinuteCandles(rawSpotCandles, requestedInterval);
    if (!spotCandles || spotCandles.length < 2) {
      return res.status(422).json({ error: 'Fewer than two underlying candles were available for the selected dates. No option backtest was run.' });
    }
    // Use the actual underlying sessions to avoid requesting holidays or
    // weekends. The live rolling-options endpoint rejects wider windows even
    // though its published contract describes a 30-day maximum.
    const optionTradingDates = tradingSessionDates(rawSpotCandles);
    const legSeries: Array<{ legId: string; candles: Candle[]; providers: string[]; storedBars: number; fetchedBars: number; conflicts: number; sqlBeforeBars:number; sqlAfterBars:number; sqlCovered:boolean }> = [];
    const datasetSummaries: Array<{legId:string;bars:number;firstTime:string|null;lastTime:string|null;providers:Array<{dataSource:string;bars:number}>;jobs:Array<{downloadJobId:string;bars:number}>;expiryCycle:'WEEKLY'|'MONTHLY';expiryStep:number;expiryDates:string[];strikeSelection:string;exactStrike?:number;targetPremium?:number;targetDelta?:number;deltaSelectionMethod?:string;conflicts:number}> = [];
    const optionFallbackWarnings: string[] = [];
    // Load common metadata/history once for the entire strategy; legs then filter
    // these prepared arrays in memory instead of reopening SQLite per leg.
    const sqliteStartedAt=performance.now();
    const routeContracts = readDhanOptionContracts(String(symbol).toUpperCase());
    const storedOptionTypes = [...new Set((legs as StrategyOptionLeg[]).map(leg=>String(leg.optionType).toUpperCase()).filter(type=>type==='CE'||type==='PE'))];
    const storedOffsets = new Set<number>();
    const storedStrikes = new Set<number>();
    for (const leg of legs as StrategyOptionLeg[]) {
      if (leg.optionType === 'FUT') continue;
      const selection=String(leg.strikeSelection||'ATM').toUpperCase();
      if (selection==='POINTS_OFFSET') {
        const strike=Number(leg.strikePrice);
        if(Number.isFinite(strike)&&strike>0)storedStrikes.add(strike);
      } else if (selection==='PREMIUM_CLOSEST'||selection==='DELTA_CLOSEST') {
        for(let offset=-10;offset<=10;offset++)storedOffsets.add(offset);
      } else {
        const match=selection.match(/^(?:ATM([+-])(\d+)|(?:ITM|OTM)_(\d+))$/);
        let offset=0;
        if(match?.[1])offset=Number(match[2])*(match[1]==='+'?1:-1);
        else if(match?.[3]){const count=Number(match[3]),itm=selection.startsWith('ITM_');offset=(itm?leg.optionType==='PE':leg.optionType==='CE')?count:-count;}
        storedOffsets.add(offset);
      }
    }
    const routeStoredRows = readDhanHistoricalOptionRows({ underlying:String(symbol).toUpperCase(),from:String(startDate),to:String(endDate),interval:'1m',
      ...(storedOptionTypes.length?{optionTypes:storedOptionTypes}:{}),...(storedOffsets.size?{offsets:[...storedOffsets]}:{}),
      ...(storedStrikes.size?{strikes:[...storedStrikes]}:{}) });
    sqliteLoadMs=performance.now()-sqliteStartedAt;
    await yieldForRequestLifecycle();
    for (const leg of legs as StrategyOptionLeg[]) {
      updateAdminActivity(backtestActivityId,`Checking SQL and preparing option leg ${String(leg.id)}`,{phase:'Option SQL coverage'});
      const selection = String(leg.strikeSelection || 'ATM').toUpperCase();
      const exactStrike = selection === 'POINTS_OFFSET' ? Number(leg.strikePrice) : undefined;
      if (selection === 'POINTS_OFFSET' && (!Number.isFinite(exactStrike) || (exactStrike || 0) <= 0)) {
        return res.status(422).json({ error: `Leg ${leg.id} requires a positive exact strike price. No option backtest was run.` });
      }
      const offsetMatch = selection.match(/^(?:ATM([+-])(\d+)|(?:ITM|OTM)_(\d+))$/);
      let savedOffset = 0;
      if (offsetMatch?.[1]) savedOffset = Number(offsetMatch[2]) * (offsetMatch[1] === '+' ? 1 : -1);
      else if (offsetMatch?.[3]) {
        const count = Number(offsetMatch[3]); const itm = selection.startsWith('ITM_');
        savedOffset = (itm ? leg.optionType === 'PE' : leg.optionType === 'CE') ? count : -count;
      }
      const isOffsetStrikeResolvable = ['ATM','ITM_','OTM_'].some(prefix => selection === 'ATM' || selection.startsWith(prefix));
      const marketBasedSelection = selection === 'PREMIUM_CLOSEST' || selection === 'DELTA_CLOSEST';
      const isSavedStrikeResolvable = leg.optionType !== 'FUT' && (isOffsetStrikeResolvable || selection === 'POINTS_OFFSET' || marketBasedSelection);
      let rawOptionCandles: Candle[] = [];
      let storedRows: ReturnType<typeof readDhanHistoricalOptionRows> = [];
      const providers = new Set<string>();
      if (isSavedStrikeResolvable) {
        const cycle = String(leg.expiryType).includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
        const expiryStep = String(leg.expiryType).startsWith('NEXT_') ? 1 : 0;
        const masterContracts = routeContracts;
        storedRows = routeStoredRows.filter(row => row.optionType === leg.optionType);
        const expiryAtSession=(date:string)=>expiryForSession(date,cycle,masterContracts,expiryStep,String(symbol))||expiryForStoredSession(date,cycle,expiryStep,storedRows);
        storedRows = storedRows.filter(row => {
          if(!isVerifiedDhanHistoricalOptionRow(row))return false;
          if ((row.expiryStep??0)!==expiryStep) return false;
          const rollingMarker=`ROLLING_${cycle}_${expiryStep}`;
          if(row.expiryDate===rollingMarker)return row.dataSource==='dhan-rolling'&&row.expiryCycle===cycle;
          const expectedExpiry=expiryAtSession(row.time.slice(0,10));
          return expectedExpiry!==null&&expectedExpiry===row.expiryDate&&(row.expiryCycle===cycle||row.expiryCycle==='UNKNOWN');
        });
        const summaryOffsets = marketBasedSelection ? [...new Set(storedRows.map(row=>row.atmOffset))] : [savedOffset];
        const summary = summarizeDhanHistoricalOptionDataset({ underlying:String(symbol).toUpperCase(),from:String(startDate),to:String(endDate),
          interval:baseInterval,offsets:summaryOffsets,optionTypes:[leg.optionType],expiryDates:[...new Set(storedRows.map(row=>row.expiryDate))],validatedOnly:true });
        datasetSummaries.push({legId:String(leg.id),...summary,strikeSelection:selection,...(exactStrike!==undefined?{exactStrike}:{}),
          ...(selection==='PREMIUM_CLOSEST'?{targetPremium:Number(leg.targetPremium)}:{}),
          ...(selection==='DELTA_CLOSEST'?{targetDelta:Number(leg.targetDelta),deltaSelectionMethod:'Black-Scholes from archived IV percent and timestamped underlying spot; 6.5% annual risk-free rate; expiry at 15:30 IST'}:{}),
          expiryCycle:cycle,expiryStep,expiryDates:[...new Set(storedRows.map(row=>row.expiryDate))].sort(),
          conflicts:countDhanHistoricalOptionConflicts({underlying:String(symbol).toUpperCase(),from:String(startDate),to:String(endDate),interval:baseInterval,
            optionTypes:[leg.optionType],expiryCycle:cycle,expiryStep})});
        const intervalStep=dhanOptionStrikeInterval(masterContracts)||10;
        rawOptionCandles=selectStoredOptionCandlesForLeg({rows:storedRows,spotCandles:rawSpotCandles,strikeInterval:intervalStep,offset:savedOffset,exactStrike,
          optionType:leg.optionType as 'CE'|'PE',expiryCycle:cycle,expiryStep,rollingExpiryMarker:`ROLLING_${cycle}_${expiryStep}`,
          ...(selection === 'PREMIUM_CLOSEST' ? { selection: { type: 'PREMIUM_CLOSEST' as const, targetPremium: Number(leg.targetPremium) } } : {}),
          ...(selection === 'DELTA_CLOSEST' ? { selection: { type: 'DELTA_CLOSEST' as const, targetDelta: Number(leg.targetDelta) } } : {}),
          expectedExpiryAt:(timestamp)=>expiryAtSession(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}))});
        if (selection === 'DELTA_CLOSEST' && rawOptionCandles.length === 0 && storedRows.length > 0 &&
            !storedRows.some(row => Number.isFinite(row.impliedVolatilityPercent) && (row.impliedVolatilityPercent || 0) > 0)) {
          return res.status(422).json({ error: `Archived option candles exist for leg ${leg.id}, but they contain no implied volatility. Delta-based selection requires real IV-bearing history; import or download data with IV before running this backtest.` });
        }
        for(const row of storedRows)providers.add(row.dataSource);
      }
      const cycle = String(leg.expiryType).includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
      const expiryStep = String(leg.expiryType).startsWith('NEXT_') ? 1 : 0;
      const seriesSqlKey=leg.optionType==='FUT'||selection==='POINTS_OFFSET'||marketBasedSelection?'':dhanRollingSeriesCacheKey(String(symbol),cycle,leg.optionType as 'CE'|'PE',savedOffset,expiryStep);
      const legSqlBefore=seriesSqlKey?readFnoOptionSeries(seriesSqlKey,baseInterval,String(startDate),String(endDate)):null;
      const masterContracts = routeContracts;
      const strikeStep=dhanOptionStrikeInterval(masterContracts)||10;
      const spotByTimestamp=new Map(rawSpotCandles.map(candle=>[candle.timestamp,candle.close]));
      const resolveExpiryAt=(timestamp:number)=>{
        const date=new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
        return expiryForSession(date,cycle,masterContracts,expiryStep,String(symbol))||expiryForStoredSession(date,cycle,expiryStep,storedRows);
      };
      const targetStrikeAt=(timestamp:number)=>{
        if(exactStrike!==undefined)return exactStrike;
        const spot=spotByTimestamp.get(timestamp); if(spot===undefined)return null;
        const atm=dhanAtmStrike(spot,strikeStep);
        return Number((atm+savedOffset*strikeStep).toFixed(6));
      };
      const rollingExpiryMarker=`ROLLING_${cycle}_${expiryStep}`;
      if (!marketBasedSelection) {
        rawOptionCandles=filterVerifiedOptionContractCandles({candles:rawOptionCandles,expectedStrikeAt:targetStrikeAt,expectedExpiryAt:resolveExpiryAt,rollingExpiryMarker});
      }
      // Only exact, expiry-verified option rows in the option-history store
      // count as backtest coverage. The separate rolling cache lacks contract
      // expiry evidence and cannot make an otherwise incomplete leg complete.
      const sqlBeforeBars=rawOptionCandles.length;
      // The rolling-series SQLite store contains Dhan candles keyed by the
      // requested index/expiry-cycle/offset/side series. Its schema intentionally
      // omits contract metadata, so restore only metadata derivable from that
      // series key plus the same-session underlying and current expiry master.
      // Normalized exact/archived rows remain preferred when both stores have a bar.
      if(seriesSqlKey&&Math.abs(savedOffset)<=10&&legSqlBefore?.candles.length){
        const normalizedTimestamps=new Set(rawOptionCandles.map(candle=>candle.timestamp));
        const sqlRollingCandles=legSqlBefore.candles.flatMap(candle=>{
          if(normalizedTimestamps.has(candle.timestamp))return [];
          const strike=targetStrikeAt(candle.timestamp);
          const spot=spotByTimestamp.get(candle.timestamp);
          if(strike===null||strike===undefined||spot===undefined||![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite)||
            candle.close<=0||candle.high<Math.max(candle.open,candle.close)||candle.low>Math.min(candle.open,candle.close))return [];
          return [{...candle,strike,underlyingSpot:spot,expiryDate:rollingExpiryMarker,
            contractSymbol:`DHAN_ROLLING:${cycle}:${expiryStep}:${leg.optionType}:${savedOffset}`}];
        });
        rawOptionCandles=[...rawOptionCandles,...sqlRollingCandles].sort((a,b)=>a.timestamp-b.timestamp);
      }
      const storedTimestamps = new Set(rawOptionCandles.map(candle=>candle.timestamp));
      const missingTimestamps = new Set(rawSpotCandles.map(candle=>candle.timestamp).filter(timestamp=>!storedTimestamps.has(timestamp)));
      let fetchedMissing: Candle[] = [];
      let conflicts = 0;
      if(missingTimestamps.size&&(selection==='POINTS_OFFSET'||marketBasedSelection)&&Math.abs(savedOffset)<=10){
        // Exact-strike and premium/delta selections cannot be resolved from one
        // relative series. Fill the supported rolling ±10 SQL series once, then
        // choose the requested contract entirely from the persisted one-minute rows.
        const offsetsToFill=Array.from({length:21},(_,index)=>index-10);
        let nextOffsetIndex=0,completedOffsets=0;
        const fillOffset=async()=>{
          while(nextOffsetIndex<offsetsToFill.length){
            const offsetIndex=nextOffsetIndex++,offset=offsetsToFill[offsetIndex];
            if(requestAbort.signal.aborted)throw Object.assign(new Error('Historical options preparation was cancelled.'),{name:'AbortError'});
            const requestLeg={...leg,strikeSelection:offset===0?'ATM':`ATM${offset>0?'+':''}${offset}`};
            await fetchDhanExpiredOptionCandles(String(symbol),requestLeg,String(startDate),String(endDate),'1m',optionTradingDates,
              requestAbort.signal,rawSpotCandles,(progress)=>updateAdminActivity(backtestActivityId,
                `Caching option offset ${offsetIndex+1}/${offsetsToFill.length} (${requestLeg.strikeSelection}); sessions ${progress.completed}/${progress.total}`,
                {phase:'Download and store one-minute option rows',offset,progress:progress.completed,total:progress.total}),
              batch=>{
                const normalizedRows=buildDhanRollingOptionRows({candles:batch.candles,underlying:String(symbol).toUpperCase(),optionType:leg.optionType as 'CE'|'PE',
                  requestedOffset:offset,spotByTimestamp,strikeInterval:strikeStep,interval:'1m',jobId:'backtest-cache-fill',cycle,contracts:masterContracts,expiryStep,
                  expiryForTimestamp:timestamp=>resolveNseIndexOptionExpiry(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}),String(symbol),cycle,expiryStep)});
                storeDhanHistoricalOptionRows(normalizedRows,{underlying:String(symbol).toUpperCase(),interval:'1m',expiryCycle:cycle,expiryStep,
                  optionType:leg.optionType as 'CE'|'PE',atmOffset:offset,rangeFrom:batch.from,rangeTo:batch.to});
              });
            completedOffsets++;
            updateAdminActivity(backtestActivityId,`Cached ${completedOffsets}/${offsetsToFill.length} option offsets`,
              {phase:'Download and store one-minute option rows',completed:completedOffsets,total:offsetsToFill.length});
          }
        };
        // The shared provider limiter still enforces Dhan's request ceiling;
        // keeping five series active prevents response latency from idling it.
        await Promise.all(Array.from({length:Math.min(5,offsetsToFill.length)},()=>fillOffset()));
      }
      if (missingTimestamps.size && selection !== 'POINTS_OFFSET' && !marketBasedSelection) {
        let fetched:Candle[]=[];
        const providerStartedAt=performance.now();
        try {
          updateAdminActivity(backtestActivityId,`Downloading missing option data for leg ${String(leg.id)}; storing in SQLite`,{
            phase:'Download and store',sqlStatus:'missing',cachedBars:legSqlBefore?.candles.length||storedRows.length,downloadedBars:0});
          if(Math.abs(savedOffset)<=10) fetched=await fetchDhanExpiredOptionCandles(String(symbol),leg,String(startDate),String(endDate),baseInterval,optionTradingDates,
            requestAbort.signal,rawSpotCandles,(progress)=>updateAdminActivity(backtestActivityId,
              `Downloading option sessions ${progress.completed}/${progress.total}: ${progress.from} to ${progress.to}`,
              {phase:'Download and store',sqlStatus:'missing',progress:progress.completed,total:progress.total,startDate:progress.from,endDate:progress.to}),
            batch=>{
              const normalizedRows=buildDhanRollingOptionRows({candles:batch.candles,underlying:String(symbol).toUpperCase(),
                optionType:leg.optionType as 'CE'|'PE',requestedOffset:savedOffset,spotByTimestamp,strikeInterval:strikeStep,
                interval:baseInterval,jobId:'backtest-cache-fill',cycle,contracts:masterContracts,expiryStep,
                expiryForTimestamp:timestamp=>resolveNseIndexOptionExpiry(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}),String(symbol),cycle,expiryStep)});
              storeDhanHistoricalOptionRows(normalizedRows,{underlying:String(symbol).toUpperCase(),interval:'1m',expiryCycle:cycle,expiryStep,
                optionType:leg.optionType as 'CE'|'PE',atmOffset:savedOffset,rangeFrom:batch.from,rangeTo:batch.to});
            });
          else if(Math.abs(savedOffset)<=20&&isFyersConfigured()) fetched=await fetchFyersExpiredOptionOffsetSeries({underlying:String(symbol),optionType:leg.optionType as 'CE'|'PE',offset:savedOffset,
            cycle,expiryStep,spotCandles:rawSpotCandles,from:String(startDate),to:String(endDate),interval:baseInterval,
            cancelled:()=>requestAbort.signal.aborted,signal:requestAbort.signal});
        } catch(error) {
          if(requestAbort.signal.aborted)throw error;
          const warning = error instanceof Error ? error.message : 'The historical option provider request failed.';
          optionFallbackWarnings.push(`${leg.id}: ${warning}`);
          console.warn(`Option fallback unavailable for ${leg.id}: ${warning}`);
        }
        optionProviderMs+=performance.now()-providerStartedAt;
        if(fetched.length&&Math.abs(savedOffset)>10&&Math.abs(savedOffset)<=20){
          const normalizedRows=fetched.flatMap(candle=>{
            const expiryDate=candle.expiryDate,strike=Number(candle.strike),spot=spotByTimestamp.get(candle.timestamp);
            if(!expiryDate||!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)||!Number.isFinite(strike)||!Number.isFinite(spot)||Number(spot)<=0||!candle.contractSymbol)return [];
            const atm=dhanAtmStrike(Number(spot),strikeStep),rawOffset=(strike-atm)/strikeStep,offset=Math.round(rawOffset);
            if(Math.abs(rawOffset-offset)>1e-5||Math.abs(offset)<11||Math.abs(offset)>20||offset!==savedOffset)return [];
            return [{underlying:String(symbol).toUpperCase(),securityId:'',providerContractId:candle.contractSymbol,expiryDate,optionType:leg.optionType as 'CE'|'PE',
              strike,atmOffset:offset,expiryStep:expiryStep as 0|1,expiryCycle:cycle as 'WEEKLY'|'MONTHLY',timestamp:candle.timestamp,time:candle.time,interval:'1m',open:candle.open,high:candle.high,low:candle.low,close:candle.close,volume:candle.volume,
              underlyingSpot:Number(spot),dataSource:'fyers-expired' as const,downloadJobId:'backtest-cache-fill',...(candle.iv?{impliedVolatilityPercent:candle.iv}:{})}];
          });
          if(normalizedRows.length)storeDhanHistoricalOptionRows(normalizedRows);
        }
        const expectedExpiryByTimestamp=new Map<number,string|null>();
        for(const timestamp of missingTimestamps)expectedExpiryByTimestamp.set(timestamp,expiryForSession(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}),cycle,masterContracts,expiryStep,String(symbol)));
        const expectedStrikeByTimestamp=new Map<number,number>();
        for(const timestamp of missingTimestamps){const spot=spotByTimestamp.get(timestamp);if(spot!==undefined){const atm=dhanAtmStrike(spot,strikeStep);expectedStrikeByTimestamp.set(timestamp,Number((atm+savedOffset*strikeStep).toFixed(6)));}}
        fetchedMissing = fetched.map(candle=>Math.abs(savedOffset)<=10&&candle.strike!==undefined
          ? {...candle,expiryDate:candle.expiryDate||rollingExpiryMarker,contractSymbol:`DHAN_ROLLING:${cycle}:${expiryStep}:${leg.optionType}:${savedOffset}`}
          : candle).filter(candle=>{
          if(!missingTimestamps.has(candle.timestamp))return false;
          const expiry=expectedExpiryByTimestamp.get(candle.timestamp),strike=expectedStrikeByTimestamp.get(candle.timestamp);
          const rollingMatch=Math.abs(savedOffset)<=10&&candle.expiryDate===rollingExpiryMarker;
          const fyersExpiryMatch=Math.abs(savedOffset)>10&&Boolean(candle.expiryDate&&/^\d{4}-\d{2}-\d{2}$/.test(candle.expiryDate)&&candle.contractSymbol);
          return (rollingMatch||fyersExpiryMatch||(expiry!==null&&expiry!==undefined&&candle.expiryDate===expiry))&&strike!==undefined&&candle.strike===strike&&Boolean(candle.contractSymbol);
        });
        const savedOptionsByTimestamp=new Map(rawOptionCandles.map(candle=>[candle.timestamp,candle]));
        for (const fallback of fetched.filter(candle=>storedTimestamps.has(candle.timestamp))) {
          const saved=savedOptionsByTimestamp.get(fallback.timestamp);
          if(saved&&(saved.open!==fallback.open||saved.high!==fallback.high||saved.low!==fallback.low||saved.close!==fallback.close)) conflicts++;
        }
      }
      if(fetchedMissing.length) providers.add(Math.abs(savedOffset)>10?'fyers-expired':'dhan-rolling');
      const resolvedExpiries=new Set(rawOptionCandles.map(candle=>candle.expiryDate).filter(Boolean));
      const fetchedExpiryByTimestamp=new Map(fetchedMissing.map(candle=>[candle.timestamp,candle.expiryDate||'']));
      const combinedCandles=[...rawOptionCandles,...fetchedMissing].filter(candle=>!resolvedExpiries.size||resolvedExpiries.has(candle.expiryDate || ''));
      rawOptionCandles = marketBasedSelection ? combinedCandles.sort((a,b)=>a.timestamp-b.timestamp) : filterVerifiedOptionContractCandles({
        candles:combinedCandles,
        expectedStrikeAt:targetStrikeAt,
        expectedExpiryAt:(timestamp)=>resolveExpiryAt(timestamp)||fetchedExpiryByTimestamp.get(timestamp)||null,
        rollingExpiryMarker,
      }).sort((a,b)=>a.timestamp-b.timestamp);
      // A provider response is only a cache-fill input. Backtests consume the
      // canonical rows re-read from SQLite after each write, never response data.
      if(isSavedStrikeResolvable){
        const sqlSelectionFilter=selection==='POINTS_OFFSET'?{strikes:[exactStrike!]}:
          selection==='PREMIUM_CLOSEST'||selection==='DELTA_CLOSEST'?{offsets:Array.from({length:21},(_,index)=>index-10)}:{offsets:[savedOffset]};
        const sqlRows=readDhanHistoricalOptionRows({underlying:String(symbol).toUpperCase(),from:String(startDate),to:String(endDate),interval:'1m',
          optionTypes:[leg.optionType],expiryCycle:cycle,expiryStep, ...sqlSelectionFilter});
        const expiryAtStoredSession=(date:string)=>expiryForSession(date,cycle as 'WEEKLY'|'MONTHLY',masterContracts,expiryStep,String(symbol))||expiryForStoredSession(date,cycle as 'WEEKLY'|'MONTHLY',expiryStep,sqlRows);
        storedRows=sqlRows.filter(row=>{
          if(!isVerifiedDhanHistoricalOptionRow(row))return false;
          if((row.expiryStep??0)!==expiryStep)return false;
          const marker=`ROLLING_${cycle}_${expiryStep}`;
          if(row.expiryDate===marker)return row.dataSource==='dhan-rolling'&&row.expiryCycle===cycle;
          const expected=expiryAtStoredSession(row.time.slice(0,10));
          return expected!==null&&expected===row.expiryDate&&(row.expiryCycle===cycle||row.expiryCycle==='UNKNOWN');
        });
        rawOptionCandles=selectStoredOptionCandlesForLeg({rows:storedRows,spotCandles:rawSpotCandles,strikeInterval:strikeStep,offset:savedOffset,exactStrike,
          optionType:leg.optionType as 'CE'|'PE',expiryCycle:cycle,expiryStep,rollingExpiryMarker,
          ...(selection==='PREMIUM_CLOSEST'?{selection:{type:'PREMIUM_CLOSEST' as const,targetPremium:Number(leg.targetPremium)}}:{}),
          ...(selection==='DELTA_CLOSEST'?{selection:{type:'DELTA_CLOSEST' as const,targetDelta:Number(leg.targetDelta)}}:{}),
          expectedExpiryAt:(timestamp)=>expiryAtStoredSession(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}))});
        for(const row of storedRows)providers.add(row.dataSource);
        const normalizedTimes=new Set(rawOptionCandles.map(candle=>candle.timestamp));
        const legSqlAfter=seriesSqlKey?readFnoOptionSeries(seriesSqlKey,'1m',String(startDate),String(endDate)):null;
        if(seriesSqlKey&&Math.abs(savedOffset)<=10&&legSqlAfter?.candles.length){
          const cached=legSqlAfter.candles.flatMap(candle=>{
            if(normalizedTimes.has(candle.timestamp))return [];
            const strike=targetStrikeAt(candle.timestamp),spot=spotByTimestamp.get(candle.timestamp);
            if(strike==null||spot==null||![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite)||candle.close<=0||candle.high<Math.max(candle.open,candle.close)||candle.low>Math.min(candle.open,candle.close))return [];
            return [{...candle,strike,underlyingSpot:spot,expiryDate:rollingExpiryMarker,contractSymbol:`DHAN_ROLLING:${cycle}:${expiryStep}:${leg.optionType}:${savedOffset}`}];
          });
          if(cached.length)providers.add('dhan-rolling-sqlite');
          rawOptionCandles=[...rawOptionCandles,...cached].sort((a,b)=>a.timestamp-b.timestamp);
        }
        rawOptionCandles=marketBasedSelection?rawOptionCandles:filterVerifiedOptionContractCandles({candles:rawOptionCandles,expectedStrikeAt:targetStrikeAt,expectedExpiryAt:resolveExpiryAt,rollingExpiryMarker});
      }
      const legSqlAfter=seriesSqlKey?readFnoOptionSeries(seriesSqlKey,baseInterval,String(startDate),String(endDate)):null;
      const persistedOptionTimestamps=new Set<number>(rawOptionCandles.map(candle=>candle.timestamp));
      if(seriesSqlKey&&Math.abs(savedOffset)<=10&&(leg.optionType==='CE'||leg.optionType==='PE')){
        const expectedOptionGrid=expectedIndexOptionSessionCandles(String(symbol),optionTradingDates,
          date=>expiryForSession(date,cycle,masterContracts,expiryStep,String(symbol)));
        const missingOptionCandles=findMissingExpectedCandles(expectedOptionGrid,persistedOptionTimestamps);
        if(missingOptionCandles.length)recordDhanHistoricalOptionGapBatch([{
          underlying:String(symbol).toUpperCase(),interval:'1m',expiryCycle:cycle,expiryStep:expiryStep as 0|1,
          optionType:leg.optionType,atmOffset:savedOffset,jobId:backtestActivityId,
          reason:`Backtest preparation still lacked ${missingOptionCandles.length} expected one-minute candle(s) after SQL/provider preparation; no substitute candles were created.`,
          missing:missingOptionCandles,
        }]);
      }
      const sqlReady=rawSpotCandles.length>0&&rawSpotCandles.every(candle=>persistedOptionTimestamps.has(candle.timestamp));
      const sqlAfterBars=rawOptionCandles.length;
      updateAdminActivity(backtestActivityId,`Option leg ${String(leg.id)} ready: ${sqlAfterBars} bars in SQLite`,{
        phase:'Option SQL ready',sqlStatus:sqlReady?'complete':sqlAfterBars?'partial':'missing',cachedBars:sqlBeforeBars,
        downloadedBars:Math.max(0,sqlAfterBars-sqlBeforeBars),bars:rawOptionCandles.length});
      legSeries.push({
        legId: String(leg.id),
        candles: aggregateMinuteCandles(rawOptionCandles, requestedInterval),
        providers:[...providers],storedBars:storedRows.length,fetchedBars:fetchedMissing.length,conflicts,
        sqlBeforeBars,sqlAfterBars,sqlCovered:sqlReady,
      });
      await yieldForRequestLifecycle();
      if (!datasetSummaries.some(item=>item.legId===String(leg.id))) datasetSummaries.push({legId:String(leg.id),bars:0,firstTime:null,lastTime:null,providers:[],jobs:[],
        strikeSelection:selection,expiryCycle:cycle,expiryStep,expiryDates:[],...(exactStrike!==undefined?{exactStrike}:{}),
        ...(selection==='PREMIUM_CLOSEST'?{targetPremium:Number(leg.targetPremium)}:{}),
        ...(selection==='DELTA_CLOSEST'?{targetDelta:Number(leg.targetDelta),deltaSelectionMethod:'Black-Scholes from archived IV percent and timestamped underlying spot; 6.5% annual risk-free rate; expiry at 15:30 IST'}:{}),
        conflicts:countDhanHistoricalOptionConflicts({underlying:String(symbol).toUpperCase(),from:String(startDate),to:String(endDate),interval:baseInterval,
          optionTypes:[leg.optionType],expiryCycle:cycle,expiryStep})});
    }
    if (legSeries.some((series) => series.candles.length === 0)) {
      const missingLegIds = legSeries.filter((series) => series.candles.length === 0).map((series) => series.legId);
      return res.status(422).json({
        error: `No real option candles were available for leg(s) ${missingLegIds.join(', ')}. There are no complete timestamps to calculate an actual multi-leg result.`,
        ...(optionFallbackWarnings.length ? { dataWarnings: optionFallbackWarnings } : {}),
      });
    }
    const missingRanges = getFnoMissingRanges(spotCandles, legSeries);
    const optionTimesByLeg=legSeries.map(series=>new Set(series.candles.map(option=>option.timestamp)));
    const completeBars = spotCandles.reduce((count,candle)=>count+(optionTimesByLeg.every(times=>times.has(candle.timestamp))?1:0),0);
    if (completeBars < 2) {
      return res.status(422).json({
        error: `Only ${completeBars} timestamps have real candles for the underlying and every option leg; at least two are required.`,
        ...(optionFallbackWarnings.length ? { dataWarnings: optionFallbackWarnings } : {}),
        coverage: { expectedSpotBars: expectedSpotGrid.length, storedSpotBars: rawSpotCandles.length, requestedSpotBars: spotCandles.length, completeBars },
        spotMissingRanges,
        missingRanges,
      legCoverage: legSeries.map(({legId,candles,providers,storedBars,fetchedBars,conflicts,sqlBeforeBars,sqlAfterBars,sqlCovered})=>({legId,providers,storedBars,fetchedBars,conflicts,bars:candles.length,sqlStatus:sqlCovered?'complete':sqlAfterBars?'partial':'missing',sqlCachedBars:sqlBeforeBars,sqlStoredBars:sqlAfterBars})),
      });
    }
    const sourceNames=[...new Set(legSeries.flatMap(series=>series.providers))];
    await yieldForRequestLifecycle();
    const dataWarnings=[
      ...(missingSpotTimestamps.length ? [`Underlying history is incomplete: ${rawSpotCandles.length}/${expectedSpotGrid.length} expected 1m candles are available; ${missingSpotTimestamps.length} missing candle(s) were skipped.`] : []),
      ...(completeBars<spotCandles.length ? [`Option history is incomplete at ${spotCandles.length-completeBars} timestamp(s); those timestamps will be skipped for every leg.`] : []),
      ...optionFallbackWarnings,
    ];
    return res.json({ symbol, interval, source:sourceNames.join('+')||'no-option-data', dataProvider:sourceNames, datasetVersion:'dhan_historical_options.sqlite:v3',
      datasetSummaries,underlyingSql:{beforeStatus:spotSqlBefore.covered?'complete':'partial-or-missing',beforeBars:spotSqlBefore.candles.length,
        afterStatus:spotSqlAfter.covered?'complete':'partial',afterBars:spotSqlAfter.candles.length,downloadedBars:Math.max(0,spotSqlAfter.candles.length-spotSqlBefore.candles.length)},
      legCoverage:legSeries.map(({legId,candles,providers,storedBars,fetchedBars,conflicts,sqlBeforeBars,sqlAfterBars,sqlCovered})=>({legId,providers,storedBars,fetchedBars,conflicts,bars:candles.length,sqlStatus:sqlCovered?'complete':sqlAfterBars?'partial':'missing',sqlCachedBars:sqlBeforeBars,sqlStoredBars:sqlAfterBars})),
      executionAssumptions:{
        priceBasis:'OHLC_CLOSE',
        slippage:'Backtest setting applied adversely to each fill',
        bidAskSpread:'Not available in historical OHLC; configured spread assumption is applied at half-spread per fill',
        charges:'Entry and exit IST dates select the applicable statutory F&O schedule; pre-2024-10-01 exchange charges use an estimated legacy rate',
      },
      legSeries:legSeries.map(({legId,candles})=>({legId,candles})),
      coverage:{expectedSpotBars:expectedSpotGrid.length,storedSpotBars:rawSpotCandles.length,requestedSpotBars:spotCandles.length,completeBars,
        missingSpotCandles:missingSpotTimestamps.length,missingRanges},spotMissingRanges,missingRanges,dataWarnings,
      timingsMs:{spotDownloadAndCache:Math.round(spotDownloadMs),sqliteLoad:Math.round(sqliteLoadMs),optionProviderFallback:Math.round(optionProviderMs),totalPreparation:Math.round(performance.now()-routeStartedAt)} });
  } catch (err) {
    if(requestAbort.signal.aborted||res.destroyed)return;
    const message = marketUserError(err, 'Historical option data request failed.');
    console.warn('Dhan F&O history fetch failed:', message.replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,'[redacted]'));
    return res.status(502).json({ error: message });
  }
});

/**
 * Real Options Historical OHLCV Endpoint
 * Computes institutional multi-timeframe options bars for any underlying index or stock
 */
app.get('/api/market/options-history', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many options-history requests. Wait a minute and try again.' });
  const symbol = ((req.query.symbol as string) || 'NIFTY').toUpperCase();
  const optionType = ((req.query.optionType as string) || 'CE').toUpperCase() as 'CE' | 'PE';
  const rawInterval = (req.query.interval as string) || '1d';
  const interval = normalizeTimeframe(rawInterval);
  const range = (req.query.range as string) || '1y';
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Historical option data is temporarily unavailable. Contact support if the issue continues.' });
  try {
    const requested = interval;
    const baseInterval: ValidTimeframe = requested === '30m' ? '15m' :
      requested === '4h' || requested === '1d' || requested === '1w' ? '1h' : requested;
    const to = typeof req.query.endDate === 'string' ? req.query.endDate : new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const spanDays = range === '5y' ? 1826 : range === '3y' ? 1096 : range === '2y' ? 731 : range === '1y' ? 366 : range === '6mo' ? 183 : range === '3mo' ? 93 : range === '2mo' ? 61 : range === '1mo' ? 32 : 8;
    const from = typeof req.query.startDate === 'string' ? req.query.startDate : new Date(Date.parse(`${to}T00:00:00Z`) - spanDays * 86400000).toISOString().slice(0, 10);
    const expiryType = String(req.query.expiryType || 'CURRENT_WEEKLY');
    const underlyingCandles = await fetchDhanHistoricalCandles(symbol, baseInterval, from, to);
    const optionCandlesRaw = await fetchDhanExpiredOptionCandles(symbol, {
      id: 'options-inspector', optionType, expiryType, strikeSelection: 'ATM',
    }, from, to, baseInterval, tradingSessionDates(underlyingCandles));
    const optionsCandles = requested === baseInterval ? optionCandlesRaw : aggregateCandles(optionCandlesRaw, requested);
    if (!optionsCandles.length) return res.status(404).json({ error: 'No real option candles were available for this date window.' });

    return res.json({
      symbol,
      contract: `${symbol} ${expiryType} rolling ATM ${optionType}`,
      strike: null,
      optionType,
      range: `${from} to ${to}`,
      interval,
      dataProvider: 'platform-market-data',
      strikeSelection: 'ATM rolling contract',
      candles: optionsCandles,
      count: optionsCandles.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    const message = marketUserError(err, 'Historical option data is unavailable.');
      console.warn(`Dhan options history failed for ${symbol}:`, String(err instanceof Error?err.message:err).replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,'[redacted]'));
    return res.status(502).json({ error: message });
  }
});

/**
 * Download Historical CSV Endpoint
 * Uses selected Data Broker + single persistent incremental cache file
 */
app.get('/api/market/download-csv', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many data-export requests. Wait a minute and try again.' });
  const symbol = ((req.query.symbol as string) || 'NIFTY').toUpperCase();
  const rawInterval = ((req.query.interval as string) || '1d').toLowerCase();
  const interval = normalizeTimeframe(rawInterval);
  const range = (req.query.range as string) || (interval === '1h' ? '1y' : '5y');
  const broker = resolveRequestedBroker(req);

  try {
    const baseInterval: ValidTimeframe =
      interval === '30m' ? '15m' :
      interval === '4h' ? '1h' :
      interval === '1w' ? '1d' : interval;

    const storeResult = await getOrUpdateCandles(
      symbol,
      baseInterval,
      range,
      async (sym, rng, int) => {
        const fetched = await fetchCandlesViaDataBroker(sym, rng, normalizeTimeframe(int), broker);
        return fetched.candles;
      }
    );

    let finalCandles = storeResult.candles;
    if (interval !== baseInterval) {
      finalCandles = aggregateCandles(storeResult.candles, interval);
    }

    let csv = 'Time,Timestamp,Open,High,Low,Close,Volume\n';
    for (const c of finalCandles) {
      csv += `${c.time},${c.timestamp},${c.open.toFixed(2)},${c.high.toFixed(2)},${c.low.toFixed(2)},${c.close.toFixed(2)},${c.volume}\n`;
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${symbol}_${storeResult.clampedRange.toUpperCase()}_${interval.toUpperCase()}_Market_Data_Historical.csv"`
    );
    return res.send(csv);
  } catch (err) {
    console.warn('CSV export error:', err);
    res.status(500).json({ error: 'Failed to export historical CSV from incremental store' });
  }
});

/** Download real Dhan rolling option OHLCV/spot/strike/IV/OI history as CSV. */
app.get('/api/market/download-options-csv', async (req: Request, res: Response) => {
  if (!requireAuthenticated(req, res)) return;
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many data-export requests. Wait a minute and try again.' });
  const symbol = ((req.query.symbol as string) || 'NIFTY').toUpperCase();
  const optionType = ((req.query.optionType as string) || 'CE').toUpperCase() as 'CE' | 'PE';
  const rawInterval = (req.query.interval as string) || '1d';
  const interval = normalizeTimeframe(rawInterval);
  const range = (req.query.range as string) || '1y';
  try {
    const baseInterval: ValidTimeframe = interval === '30m' ? '15m' : interval === '4h' || interval === '1d' || interval === '1w' ? '1h' : interval;
    const to = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const days = range === '5y' ? 1826 : range === '3y' ? 1096 : range === '2y' ? 731 : range === '1y' ? 366 : range === '6mo' ? 183 : range === '3mo' ? 93 : range === '2mo' ? 61 : range === '1mo' ? 32 : 8;
    const from = new Date(Date.parse(`${to}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
    const expiryType = String(req.query.expiryType || 'CURRENT_WEEKLY');
    const underlyingCandles = await fetchDhanHistoricalCandles(symbol, baseInterval, from, to);
    const fetched = await fetchDhanExpiredOptionCandles(symbol, {
      id: 'options-export', optionType, expiryType, strikeSelection: 'ATM',
    }, from, to, baseInterval, tradingSessionDates(underlyingCandles));
    const optionsCandles = interval === baseInterval ? fetched : aggregateCandles(fetched, interval);
    if (!optionsCandles.length) return res.status(404).json({ error: 'No real option candles were available for this date window.' });

    let csv = 'Time,Timestamp,UnderlyingSpot,Strike,OptionType,ExpirySelection,Open,High,Low,Close,Volume,ImpliedVolatility,OpenInterest,ContractSeries\n';
    for (const c of optionsCandles) {
      csv += `${c.time},${c.timestamp},${c.underlyingSpot ?? ''},${c.strike ?? ''},${optionType},${expiryType},${c.open.toFixed(2)},${c.high.toFixed(2)},${c.low.toFixed(2)},${c.close.toFixed(2)},${c.volume},${c.iv ?? ''},${c.openInterest ?? ''},${c.contractSymbol ?? ''}\n`;
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${symbol}_rolling_ATM_${optionType}_${interval.toUpperCase()}_Market_Data.csv"`
    );
    return res.send(csv);
  } catch (err) {
    console.warn('Options CSV export error:', err);
    res.status(502).json({ error: marketUserError(err, 'Failed to export historical option data.') });
  }
});

function financialMonthPath(date: string): string {
  const [year, month] = date.slice(0, 7).split('-').map(Number);
  const monthName = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const fiscalStart = month >= 4 ? year : year - 1;
  const financialYear = `FY${fiscalStart}-${String((fiscalStart + 1) % 100).padStart(2, '0')}`;
  return `${financialYear}/${year}-${String(month).padStart(2, '0')}-${monthName}`;
}

function localSnapshotDate(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (key: string) => parts.find(part => part.type === key)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function localSnapshotTime(iso: string): string {
  return new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16);
}

async function loadDhanSpotCandlesForOptionRange(symbol: string, interval: string, from: string, to: string) {
  const cached = readCachedCandles(symbol, interval);
  const inRange = (cached?.candles || []).filter(candle => candle.time.slice(0, 10) >= from && candle.time.slice(0, 10) <= to)
    .sort((a, b) => a.timestamp - b.timestamp);
  const closeEnoughToBoundary = (actual: string, expected: string) =>
    actual <= expected || Date.parse(`${actual}T00:00:00Z`) - Date.parse(`${expected}T00:00:00Z`) <= 3 * 86400000;
  const cacheCoversRange = inRange.length > 0 && closeEnoughToBoundary(inRange[0].time.slice(0, 10), from) &&
    closeEnoughToBoundary(to, inRange.at(-1)!.time.slice(0, 10));
  const today = new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  const providerBoundary = new Date(`${today}T00:00:00Z`);
  providerBoundary.setUTCFullYear(providerBoundary.getUTCFullYear()-5);
  const providerStart = providerBoundary.toISOString().slice(0,10);
  const fetchFrom = from < providerStart ? providerStart : from;
  const cachedProviderCandles = inRange.filter(candle=>candle.time.slice(0,10)>=fetchFrom);
  const providerCacheCoversRange = cachedProviderCandles.length>0 && closeEnoughToBoundary(cachedProviderCandles[0].time.slice(0,10),fetchFrom) &&
    closeEnoughToBoundary(to,cachedProviderCandles.at(-1)!.time.slice(0,10));
  if (cacheCoversRange || to < providerStart || providerCacheCoversRange) return { candles: inRange, error: null as string | null, fetched: false, requests: 0 };
  try {
    const fetchedCandles = await fetchDhanHistoricalCandles(symbol, interval, fetchFrom, to);
    const merged = mergeAndAppendCandles(cached?.candles || [], fetchedCandles);
    writeCachedCandles(symbol, interval, merged, cached?.updateCount || 0);
    const days = Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${fetchFrom}T00:00:00Z`)) / 86400000) + 1;
    const mergedRange = merged.filter(candle=>candle.time.slice(0,10)>=from&&candle.time.slice(0,10)<=to);
    return { candles: mergedRange, error: null as string | null, fetched: true, requests: Math.max(1, Math.ceil(days / 30)) };
  } catch (error) {
    return { candles: inRange, error: error instanceof Error ? error.message : 'Dhan could not fetch ' + symbol + ' spot history.', fetched: false, requests: 0 };
  }
}

const activeExportJobs = new Set<string>();
const dhanFeasibilityChecks = new Map<string,{fingerprint:string;expiresAt:number;report:any}>();

function dhanFeasibilityFingerprint(input:{symbol:string;startDate:string;endDate:string;interval:string;cycle:string;expiryStep:0|1;mode:string;optionTypes:string[];offsets:number[]}) {
  const canonical={...input,optionTypes:[...input.optionTypes].sort(),offsets:[...input.offsets].sort((a,b)=>a-b)};
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

async function runDhanOptionExportJob(job: NonNullable<ReturnType<typeof getExportJob>>): Promise<void> {
  const params = job.params as {
    symbol: string; startDate: string; endDate: string; interval: string; cycle: 'WEEKLY'|'MONTHLY'; expiryStep?:0|1;
    mode: RetrievalMode; optionTypes: Array<'CE'|'PE'>; offsets: number[]; individualSupported?: boolean; rollingSupported?: boolean;
    fyersSupported?:boolean; feasibilityPartial?: boolean; databaseOnly?: boolean;
  };
  const { symbol, startDate, endDate, interval, cycle, mode, optionTypes, offsets } = params;
  const expiryStep:0|1=params.expiryStep===1?1:0;
  const dhanCredentials=getDhanSummary();
  if(dhanCredentials.tokenExpired){
    throw new Error(dhanCredentials.message||'The Dhan access token has expired. Replace it in Admin → Data Manager before downloading.');
  }
  const startedAt = Date.now();
  updateExportJob(job.id, job.ownerId, { status:'running',phase:'Fetching ' + symbol + ' spot candles',startedAt,updatedAt:Date.now(),progress:0,total:0 });
  const apiInterval = interval;
  const spotRange = await loadDhanSpotCandlesForOptionRange(symbol, apiInterval, startDate, endDate);
  const spotCandles = spotRange.candles;
  if (!spotCandles.length) throw new Error('Dhan returned no underlying spot candles for this range.');
  const spotByTimestamp = new Map(spotCandles.map(candle => [candle.timestamp, candle.close]));
  const preexistingRows=readDhanHistoricalOptionRows({underlying:symbol,from:startDate,to:endDate,interval,offsets,optionTypes,expiryCycle:cycle,expiryStep});
  const contracts = await getDhanOptionContracts(symbol);
  const masterContracts = contracts.filter(contract => cycle === 'MONTHLY' ? contract.expiryFlag === 'M' : true);
  const plan = buildDhanDownloadPlan({symbol,startDate,endDate,interval,cycle,expiryStep,mode,optionTypes,offsets,spotCandles,spotRequests:spotRange.requests,
    contracts:masterContracts,storedRows:preexistingRows,rollingVerified:params.rollingSupported===true,individualVerified:params.individualSupported===true,
    fyersVerified:params.fyersSupported===true});
  if(plan.unknownCalendarDates.length){
    const dates=plan.unknownCalendarDates.slice(0,8).join(', ');
    throw new Error(`Exchange session calendar is not verified for ${dates}${plan.unknownCalendarDates.length>8?'…':''}. No option download was planned for unclassified dates.`);
  }
  const strikeInterval = plan.strikeInterval;
  if (!strikeInterval) throw new Error('The instrument master does not contain a verifiable option strike interval.');
  const taskList: Array<{ key: string; weight:number; run: () => Promise<void> }> = [];

  for (const item of plan.individualTasks) {
    taskList.push({ key:item.key,weight:1,run:async()=>{
      const candles=await fetchDhanIndividualOptionCandles(item.contract,item.from,item.to,apiInterval);
      const rows=buildDhanOptionRows({candles,contract:item.contract,spotByTimestamp,strikeInterval,offsets,
        interval,jobId:job.id,dataSource:'dhan-individual',cycle,contracts:masterContracts,expiryStep});
      storeDhanHistoricalOptionRows(rows);
    }});
  }

  for (const item of plan.rollingTasks) {
    taskList.push({key:item.key,weight:1,run:async()=>{
      const pipeline={providerTimestamps:0,parsedOhlcvCandles:0,invalidOhlcvRows:0,invalidTimestampRows:0,invalidPriceRows:0,invalidVolumeRows:0,
        inconsistentOhlcRows:0,outOfSessionRows:0,duplicateTimestamps:0,
        providerSessionCandles:0,normalizedRows:0,missingSpot:0,invalidStrike:0,offsetMismatch:0,persistedRows:0,
        optionalArrayLengthMismatches:new Set<string>()};
      const expectedForItem=expectedIndexOptionSessionCandles(symbol,item.dates,
        date=>expiryForSession(date,cycle,masterContracts,expiryStep,symbol));
      await fetchDhanExpiredOptionCandles(symbol,{
        id:job.id,optionType:item.side,expiryType:cycle==='WEEKLY'?(expiryStep?'NEXT_WEEKLY':'CURRENT_WEEKLY'):(expiryStep?'NEXT_MONTHLY':'CURRENT_MONTHLY'),
        strikeSelection:item.offset===0?'ATM':`ATM${item.offset>0?'+':''}${item.offset}`,
      },item.from,item.to,apiInterval,item.dates,undefined,expectedForItem,undefined,batch=>{
        pipeline.providerTimestamps+=batch.diagnostics.providerTimestamps;
        pipeline.parsedOhlcvCandles+=batch.diagnostics.parsedOhlcvCandles;
        pipeline.invalidOhlcvRows+=batch.diagnostics.invalidOhlcvRows;
        pipeline.invalidTimestampRows+=batch.diagnostics.invalidTimestampRows;
        pipeline.invalidPriceRows+=batch.diagnostics.invalidPriceRows;
        pipeline.invalidVolumeRows+=batch.diagnostics.invalidVolumeRows;
        pipeline.inconsistentOhlcRows+=batch.diagnostics.inconsistentOhlcRows;
        pipeline.outOfSessionRows+=batch.diagnostics.outOfSessionRows;
        pipeline.duplicateTimestamps+=batch.diagnostics.duplicateTimestamps;
        pipeline.providerSessionCandles+=batch.candles.length;
        for(const mismatch of batch.diagnostics.optionalArrayLengthMismatches)pipeline.optionalArrayLengthMismatches.add(mismatch);
        const normalized=buildDhanRollingOptionRowsWithDiagnostics({candles:batch.candles,underlying:symbol,optionType:item.side,requestedOffset:item.offset,
          spotByTimestamp,strikeInterval,interval,jobId:job.id,cycle,contracts:masterContracts,expiryStep,
          expiryForTimestamp:timestamp=>resolveNseIndexOptionExpiry(new Date(timestamp).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}),symbol,cycle,expiryStep)});
        pipeline.normalizedRows+=normalized.rows.length;
        pipeline.missingSpot+=normalized.missingSpot;
        pipeline.invalidStrike+=normalized.invalidStrike;
        pipeline.offsetMismatch+=normalized.offsetMismatch;
        storeDhanHistoricalOptionRows(normalized.rows,{underlying:symbol,interval,expiryCycle:cycle,expiryStep,optionType:item.side,atmOffset:item.offset,
          rangeFrom:batch.from,rangeTo:batch.to},{insertOnly:true});
        const requestedKeys=new Set(normalized.rows.map(row=>`${row.timestamp}|${row.strike}`));
        if(requestedKeys.size){
          const stored=readDhanHistoricalOptionRows({underlying:symbol,from:batch.from,to:batch.to,interval,expiryCycle:cycle,expiryStep,
            optionTypes:[item.side],offsets:[item.offset]});
          pipeline.persistedRows+=stored.filter(row=>requestedKeys.has(`${row.timestamp}|${row.strike}`)).length;
        }
      });
      // A successful HTTP response or completed fetch loop can still omit
      // timestamps. Do not persist a task as complete unless its normalized
      // rows now cover the exact exchange-session grid in SQLite.
      const expected=expectedForItem;
      const persisted=readDhanHistoricalOptionRows({underlying:symbol,from:item.from,to:item.to,interval,
        expiryCycle:cycle,expiryStep,optionTypes:[item.side],offsets:[item.offset]});
      const expectedTimes=new Set(expected.map(candle=>candle.timestamp));
      const selectedExpiryByDate=new Map(item.dates.map(date=>[date,expiryForSession(date,cycle,masterContracts,expiryStep,symbol)]));
      const actualTimes=persisted.filter(row=>item.dates.includes(row.time.slice(0,10))&&
        row.expiryDate===selectedExpiryByDate.get(row.time.slice(0,10))).map(row=>row.timestamp);
      const missing=findMissingExpectedTimestamps(expected.map(candle=>candle.timestamp),actualTimes);
      if(missing.length){
        const expectedTimeByTimestamp=new Map(expected.map(candle=>[candle.timestamp,candle.time]));
        const optionalShape=pipeline.optionalArrayLengthMismatches.size?`; optional arrays misaligned: ${[...pipeline.optionalArrayLengthMismatches].join(', ')}`:'';
        const audit=`Ingestion audit: provider timestamps ${pipeline.providerTimestamps}; valid OHLCV parsed ${pipeline.parsedOhlcvCandles}; invalid OHLCV ${pipeline.invalidOhlcvRows} (timestamps ${pipeline.invalidTimestampRows}, prices ${pipeline.invalidPriceRows}, volumes ${pipeline.invalidVolumeRows}, inconsistent OHLC ${pipeline.inconsistentOhlcRows}); out-of-session ${pipeline.outOfSessionRows}; duplicate timestamps ${pipeline.duplicateTimestamps}; session candles ${pipeline.providerSessionCandles}; normalized rows ${pipeline.normalizedRows}; rows present in SQLite after write ${pipeline.persistedRows}; dropped for missing spot ${pipeline.missingSpot}, invalid strike ${pipeline.invalidStrike}, or offset mismatch ${pipeline.offsetMismatch}${optionalShape}.`;
        throw new Error(`SQLite still lacks ${missing.length}/${expectedTimes.size} expected candles for ${item.side} ATM${item.offset>0?'+':''}${item.offset} across ${item.dates.length} session(s): ${missing.slice(0,12).map(timestamp=>expectedTimeByTimestamp.get(timestamp)||new Date(timestamp).toISOString()).join(', ')}. ${audit}`);
      }
    }});
  }
  const fyersSpotCandles=spotCandles.filter(candle=>candle.time.slice(0,10)>='2018-10-10'&&candle.time.slice(0,10)<new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}));
  if (!taskList.length&&!plan.fyersTasks.length&&!preexistingRows.length) throw new Error('No selected strikes have a configured provider, eligible dates, or matching SQL history in this range.');
  // taskList is rebuilt from SQL gaps. A prior task marked complete may have
  // returned a partial provider response; if it is still planned, it must run
  // again. Only verified stored coverage removes work from this plan.
  let progress = 0;
  let total = taskList.reduce((sum,task)=>sum+task.weight,0);
  updateExportJob(job.id, job.ownerId, { status: 'running', phase: 'Downloading mapped contract/date chunks', startedAt, updatedAt: Date.now(), progress, total, estimatedRemainingMs: null });
  const runTaskBatch=async(tasks:Array<{key:string;weight:number;run:()=>Promise<void>}>)=>{
    let nextTask=0;
    let authenticationFailure:string|null=null;
    const worker=async()=>{
      while(nextTask<tasks.length&&!authenticationFailure){
        const current=getExportJob(job.id,job.ownerId);
        if(!current||current.status==='cancelled')return;
        const task=tasks[nextTask++];
        updateDhanOptionTask(job.id,task.key,'running');
        let error:string|null=null;
        try{await task.run();}
        catch(reason){
          error=reason instanceof Error?reason.message:'Historical option provider request failed.';
          authenticationFailure=describeDhanAuthenticationFailure(reason)||authenticationFailure;
          if(authenticationFailure)error=authenticationFailure;
        }
        updateDhanOptionTask(job.id,task.key,error?'failed':'complete',error);
        if(error)console.warn('[Historical option task failed]',task.key,error);
        if(!error)progress+=task.weight;
        const elapsed=Date.now()-startedAt;
        updateExportJob(job.id,job.ownerId,{progress,total,updatedAt:Date.now(),
          phase:error?'Continuing after a request gap':'Saving normalized option candles',
          estimatedRemainingMs:progress?Math.round(elapsed*(total-progress)/progress):null});
        await new Promise(resolve=>setTimeout(resolve,0));
      }
    };
    await Promise.all(Array.from({length:Math.min(5,tasks.length)},()=>worker()));
    if(authenticationFailure){
      const unsent=tasks.length-nextTask;
      throw new Error(`${authenticationFailure}${unsent?` Stopped before sending ${unsent} remaining provider requests.`:''}`);
    }
  };
  // Run Dhan first. FYERS is queried only after SQLite shows which exact
  // sessions/series remain incomplete, avoiding a duplicate full-range pull.
  await runTaskBatch(taskList);
  const latest = getExportJob(job.id, job.ownerId);
  if (latest?.status === 'cancelled') return;

  if(mode==='HYBRID'&&params.fyersSupported===true){
    const afterDhanRows=readDhanHistoricalOptionRows({underlying:symbol,from:startDate,to:endDate,interval,offsets,optionTypes,expiryCycle:cycle,expiryStep});
    const fallbackPlan=buildDhanDownloadPlan({symbol,startDate,endDate,interval,cycle,expiryStep,mode,optionTypes,offsets,spotCandles,
      contracts:masterContracts,storedRows:afterDhanRows,rollingVerified:false,individualVerified:false,fyersVerified:true});
    const fyersTasks:Array<{key:string;weight:number;run:()=>Promise<void>}> = fallbackPlan.fyersTasks.map(item=>({key:item.key,weight:1,run:async()=>{
      const candles=await fetchFyersExpiredOptionOffsetSeries({underlying:symbol,optionType:item.side,offset:item.offset,cycle,expiryStep,
        spotCandles:fyersSpotCandles,from:item.from,to:item.to,interval,
        cancelled:()=>getExportJob(job.id,job.ownerId)?.status==='cancelled'});
      const requestedDates=new Set(item.dates);
      const rows=[] as ReturnType<typeof readDhanHistoricalOptionRows>;
      for(const candle of candles){
        if(!requestedDates.has(candle.time.slice(0,10)))continue;
        const expiryDate=candle.expiryDate,strike=Number(candle.strike),spot=spotByTimestamp.get(candle.timestamp);
        if(!expiryDate||!Number.isFinite(strike)||!Number.isFinite(spot)||Number(spot)<=0||!candle.contractSymbol)continue;
        const atm=dhanAtmStrike(Number(spot),strikeInterval);
        const rawOffset=(strike-atm)/strikeInterval,offset=Math.round(rawOffset);
        if(Math.abs(rawOffset-offset)>1e-5||offset!==item.offset||!offsets.includes(offset))continue;
        rows.push({underlying:symbol,securityId:'',providerContractId:candle.contractSymbol,expiryDate,optionType:item.side,strike,atmOffset:offset,
          expiryStep,expiryCycle:cycle,timestamp:candle.timestamp,time:candle.time,interval,open:candle.open,high:candle.high,low:candle.low,close:candle.close,volume:candle.volume,
          underlyingSpot:Number(spot),dataSource:'fyers-expired',downloadJobId:job.id});
      }
      storeDhanHistoricalOptionRows(rows);
      const stored=readDhanHistoricalOptionRows({underlying:symbol,from:item.from,to:item.to,interval,expiryCycle:cycle,expiryStep,
        optionTypes:[item.side],offsets:[item.offset]});
      const expected=expectedIndexOptionSessionCandles(symbol,item.dates,
        date=>expiryForSession(date,cycle,masterContracts,expiryStep,symbol));
      const expectedForDates=expected.filter(candle=>requestedDates.has(candle.time.slice(0,10)));
      const actual=stored.filter(row=>requestedDates.has(row.time.slice(0,10))).map(row=>row.timestamp);
      const missing=findMissingExpectedTimestamps(expectedForDates.map(candle=>candle.timestamp),actual);
      if(missing.length){
        const timeByTimestamp=new Map(expectedForDates.map(candle=>[candle.timestamp,candle.time]));
        throw new Error(`FYERS fallback left ${missing.length} expected ${item.side} ATM${item.offset>0?'+':''}${item.offset} candles missing across ${item.dates.length} session(s): ${missing.slice(0,8).map(timestamp=>timeByTimestamp.get(timestamp)||new Date(timestamp).toISOString()).join(', ')}.`);
      }
    }}));
    if(fyersTasks.length){
      total+=fyersTasks.reduce((sum,task)=>sum+task.weight,0);
      updateExportJob(job.id,job.ownerId,{total,updatedAt:Date.now(),phase:'Repairing remaining gaps with FYERS expired contracts'});
      await runTaskBatch(fyersTasks);
      if(getExportJob(job.id,job.ownerId)?.status==='cancelled')return;
    }
  }

  // A provider task returning HTTP 200 is not proof that every requested
  // session minute reached SQLite. Re-plan from persisted rows and keep the
  // job visibly incomplete when any rolling series still has timestamp gaps.
  if(params.databaseOnly===true&&offsets.every(offset=>Math.abs(offset)<=10)){
      const persistedRows=readDhanHistoricalOptionRows({underlying:symbol,from:startDate,to:endDate,interval,offsets,optionTypes,expiryCycle:cycle,expiryStep})
        .filter(row=>{const selected=expiryForSession(row.time.slice(0,10),cycle,masterContracts,expiryStep,symbol);return !selected||row.expiryDate===selected;});
    const verification=buildDhanDownloadPlan({symbol,startDate,endDate,interval,cycle,expiryStep,mode,optionTypes,offsets,
      spotCandles,contracts:masterContracts,storedRows:persistedRows,rollingVerified:params.rollingSupported===true,
      individualVerified:params.individualSupported===true,fyersVerified:false});
    {
      const missingDetails:Array<{date:string;series:string;times:string[]}>=[];
      const gapReports:Parameters<typeof recordDhanHistoricalOptionGapBatch>[0][number][]=[];
      let missingCandles=0;
      const failedTasks=getDhanOptionTaskFailures(job.id);
      const missingSpotDateSet=new Set(verification.missingSpotDates);
      const expectedByDate=new Map(verification.eligibleCycleSessions.map(date=>[date,expectedIndexOptionSessionCandles(symbol,[date],
        sessionDate=>expiryForSession(sessionDate,cycle,masterContracts,expiryStep,symbol))]));
      const timestampGaps=findMissingOptionSeriesMinutes({dates:verification.eligibleCycleSessions,optionTypes,offsets,expectedByDate,storedRows:persistedRows});
      for(const gap of timestampGaps){
          const {date,missing,optionType:side,atmOffset:offset}=gap;
          const matchingFyersFailure=failedTasks.find(failure=>{const parts=failure.taskKey.split('|');
            return parts[0]==='fyers-expired'&&parts[1]===side&&Number(parts[2])===offset&&date>=parts[3]&&date<=parts[4];});
          const matchingDhanFailure=failedTasks.find(failure=>{const parts=failure.taskKey.split('|');
            return parts[0]==='rolling'&&parts[3]===side&&Number(parts[4])===offset&&parts[5]===`expiry${expiryStep}`&&date>=parts[1]&&date<=parts[2];});
          const reason=matchingFyersFailure?.error||matchingDhanFailure?.error|| (missingSpotDateSet.has(date)
            ? 'Underlying spot candles are unavailable; the ATM contract mapping cannot be verified for this session.'
            : !params.rollingSupported
              ? 'No rolling-options provider was verified for this requested series/session.'
              : 'No normalized SQLite candle exists for this expected rolling-series timestamp after the provider task finished.');
          gapReports.push({underlying:symbol,interval,expiryCycle:cycle,expiryStep,optionType:side,atmOffset:offset,
            jobId:job.id,reason,missing});
          missingCandles+=missing.length;missingDetails.push({date,series:`${side} ATM${offset>0?'+':''}${offset}`,times:missing.map(candle=>candle.time.slice(11))});
      }
      recordDhanHistoricalOptionGapBatch(gapReports);
      const remainingSessions=new Set(missingDetails.map(item=>item.date));
      const remainingSeries=new Set(missingDetails.map(item=>item.series));
      const examples=missingDetails.slice(0,3).map(item=>`${item.date} ${item.series}: ${item.times.slice(0,5).join(',')}`).join('; ');
      const spotGapMessage=verification.missingSpotDates.length?` Underlying spot candles are unavailable for ${verification.missingSpotDates.join(', ')}; ATM contract mapping cannot be verified for those sessions.`:'';
      const expiryUnresolvedMessage=verification.expiryUnresolvedDates.length
        ?` No verified expiry mapping is available for ${symbol} ${cycle.toLowerCase()} sessions ${verification.expiryUnresolvedDates.slice(0,8).join(', ')}${verification.expiryUnresolvedDates.length>8?'...':''}; those dates were not assigned an expiry or requested.`:'';
      const cycleUnavailableMessage=verification.unsupportedCycleDates.length
        ?` ${symbol} ${cycle.toLowerCase()} options were not listed for ${verification.unsupportedCycleDates.slice(0,8).join(', ')}${verification.unsupportedCycleDates.length>8?'â€¦':''}; those dates were excluded from download requests.`:'';
      if(missingCandles||verification.missingSpotDates.length||verification.expiryUnresolvedDates.length){
        const message=`SQLite still lacks ${missingCandles} expected one-minute candles across ${remainingSeries.size} option series and ${remainingSessions.size} session(s). ${verification.rollingTasks.length?'Provider data is incomplete; examples: '+(examples||'see the minute completeness analyzer')+'.':'Some sessions had no scheduled provider task.'}${spotGapMessage}${cycleUnavailableMessage}${expiryUnresolvedMessage} Exact unresolved timestamps and provider/task reasons are recorded in the database gap ledger. Saved rows are retained; retry planning will target uncovered series and sessions.`;
        updateExportJob(job.id,job.ownerId,{status:'failed',phase:'Stored candle verification found gaps',progress:Math.min(progress,total),total,updatedAt:Date.now(),estimatedRemainingMs:null,error:message});
        return;
      }
      if(verification.unsupportedCycleDates.length){
        updateExportJob(job.id,job.ownerId,{status:'complete',phase:`Eligible ${cycle.toLowerCase()} sessions stored; later dates have no listed contracts`,
          progress:total,total,updatedAt:Date.now(),estimatedRemainingMs:0,outputPath:null,error:null});
        return;
      }
    }
  }

  // Collection and archive are separate actions. Database-only jobs stop here;
  // they never run a ZIP writer and the next visit reads these rows from SQL.
  if(params.databaseOnly===true){
    updateExportJob(job.id,job.ownerId,{status:'complete',phase:taskList.length?'Database rows stored':'Database already covers this range',
      progress:total,total,updatedAt:Date.now(),estimatedRemainingMs:0,outputPath:null,error:null});
    return;
  }

  // Historical FYERS contracts are absent from Dhan's current master, so the
  // archive query must use the job/date/side/offset scope without filtering to
  // current-master expiry dates.
  const exportFilter = { underlying: symbol, from: startDate, to: endDate, interval, offsets, optionTypes, expiryCycle:cycle, expiryStep, validatedOnly:true };
  const groups = listDhanHistoricalOptionExportGroups(exportFilter);
  if (!groups.length) throw new Error('No option candles were returned. Dhan did not provide any genuine data for the selected contracts.');
  const archiveRows = groups.reduce((sum, group) => sum + group.bars, 0);
  const sessionsCount = new Set(spotCandles.map(candle => candle.time.slice(0, 10))).size;
  const expectedRowsPerSide = spotCandles.length * offsets.length;
  const coverageBySide = Object.fromEntries(optionTypes.map(type => {
    const actual = groups.filter(group => group.optionType === type).reduce((sum, group) => sum + group.bars, 0);
    return [type, { bars: actual, expectedBars: expectedRowsPerSide,
      percent: expectedRowsPerSide ? Number((Math.min(actual, expectedRowsPerSide) * 100 / expectedRowsPerSide).toFixed(1)) : 0 }];
  }));
  const failures = getDhanOptionTaskFailures(job.id);
  const lowCoverage = Object.entries(coverageBySide).filter(([,value]: any) => value.percent < 100)
    .map(([side,value]: any) => `${side} ${value.percent}%`).join(', ');
  const offsetLabel = (offset: number) => offset === 0 ? 'ATM' : `ATM${offset > 0 ? '+' : ''}${offset}`;
  const fileSummaries = groups.map(group => ({ file: `${financialMonthPath(`${group.month}-01`)}/EXP_${group.expiryDate}/${group.optionType} ${group.strike}.txt`,
    month: group.month, expiry: group.expiryDate, optionType: group.optionType, absoluteStrike: group.strike, rows: group.bars }));
  const storedSeriesCoverage = summarizeDhanHistoricalOptionCoverage({...exportFilter,downloadJobId:job.id});
  const coverageBySeries = optionTypes.flatMap(side=>offsets.map(offset=>{
    const stored=storedSeriesCoverage.find(row=>row.optionType===side&&row.atmOffset===offset);
    const actual=Number(stored?.bars||0),expected=spotCandles.length;
    return {optionType:side,offset,actualBars:actual,expectedSpotAlignedBars:expected,missingSpotAlignedBars:Math.max(0,expected-actual),
      percent:expected?Number((Math.min(actual,expected)*100/expected).toFixed(2)):0};
  }));
  const coverageByBand=Object.fromEntries((['inner','outer'] as const).map(band=>{
    const bandOffsets=offsets.filter(offset=>band==='inner'?Math.abs(offset)<=10:Math.abs(offset)>=11&&Math.abs(offset)<=20);
    const bySide=Object.fromEntries((['CE','PE'] as const).map(side=>{
      const actualBars=bandOffsets.reduce((sum,offset)=>sum+Number(storedSeriesCoverage.find(row=>row.optionType===side&&row.atmOffset===offset)?.bars||0),0);
      const expectedBars=spotCandles.length*bandOffsets.length;
      return [side,{series:bandOffsets.length,actualBars,expectedBars,missingBars:Math.max(0,expectedBars-actualBars),
        percent:expectedBars?Number((Math.min(actualBars,expectedBars)*100/expectedBars).toFixed(2)):0}];
    }));
    const actualBars=Object.values(bySide).reduce((sum:any,row:any)=>sum+row.actualBars,0);
    const expectedBars=Object.values(bySide).reduce((sum:any,row:any)=>sum+row.expectedBars,0);
    return [band,{offsets:bandOffsets,bySide,actualBars,expectedBars,missingBars:Math.max(0,expectedBars-actualBars),
      percent:expectedBars?Number((Math.min(actualBars,expectedBars)*100/expectedBars).toFixed(2)):0}];
  }));
  const mappingPartial=params.feasibilityPartial===true;
  // Do not call an archive complete when its spot-aligned coverage has gaps.
  // The README explains that quiet/no-trade minutes can be naturally absent.
  const archiveCompleteness=mappingPartial||failures.length>0||Boolean(lowCoverage)?'PARTIAL':'COMPLETE';
  const entries: StreamingZipEntry[] = [];
  let archiveProcessed = 0;
  let lastProgressUpdate = Date.now();
  const taskProgress = total;
  const archiveTotal = taskProgress + archiveRows * 2 + 1;
  const archiveStartedAt = Date.now();
  updateExportJob(job.id, job.ownerId, { progress: taskProgress, total: archiveTotal, phase: 'Building streamed ZIP archive',
    updatedAt: Date.now(), estimatedRemainingMs: null });
  const reportArchiveProgress = () => {
    archiveProcessed++;
    const now = Date.now();
    if (archiveProcessed % 250 !== 0 && now - lastProgressUpdate < 1000) return;
    lastProgressUpdate = now;
    const elapsed = now - archiveStartedAt;
    const remaining = archiveRows * 2 - archiveProcessed;
    updateExportJob(job.id, job.ownerId, { progress: taskProgress + archiveProcessed, total: archiveTotal,
      phase: 'Building streamed ZIP archive', updatedAt: now,
      estimatedRemainingMs: archiveProcessed ? Math.round(elapsed * Math.max(0, remaining) / archiveProcessed) : null });
  };
  const ensureNotCancelled = () => {
    if (getExportJob(job.id, job.ownerId)?.status === 'cancelled') throw new Error('Dhan archive export cancelled.');
  };
  for (const group of groups) {
    const name = `${financialMonthPath(`${group.month}-01`)}/EXP_${group.expiryDate}/${group.optionType} ${group.strike}.txt`;
    const source = async function* () {
      let rowCount = 0;
      for await (const row of streamDhanHistoricalOptionRows({ ...exportFilter, expiryDate: group.expiryDate,
        optionTypes: [group.optionType], strike: group.strike, month: group.month })) {
        if (rowCount++ % 256 === 0) ensureNotCancelled();
        reportArchiveProgress();
        yield `${formatDhanOptionTxtRow(row)}\r\n`;
      }
    };
    entries.push({ name, source: Readable.from(source()) });
  }
  const csvCell = (value: string | number) => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const metadataCsv = async function* () {
    yield 'File,Underlying,Expiry,ExpiryCycle,ExpiryStep,OptionType,AbsoluteStrike,TimestampIST,Timestamp,SecurityID,ProviderContractID,Source,ATMOffset,UnderlyingSpot\r\n';
    let rowCount = 0;
    for await (const row of streamDhanHistoricalOptionRows(exportFilter)) {
      if (rowCount++ % 256 === 0) ensureNotCancelled();
      reportArchiveProgress();
      const file = `${financialMonthPath(row.time.slice(0, 10))}/EXP_${row.expiryDate}/${row.optionType} ${row.strike}.txt`;
      yield [file, symbol, row.expiryDate, row.expiryCycle || 'UNKNOWN', row.expiryStep ?? expiryStep, row.optionType, row.strike, row.time, row.timestamp, row.securityId,row.providerContractId||'',
        row.dataSource, row.atmOffset, row.underlyingSpot].map(csvCell).join(',') + '\r\n';
    }
  };
  entries.push({ name: 'metadata.csv', source: Readable.from(metadataCsv()) });
  entries.push({ name: 'metadata.json', source: Buffer.from(JSON.stringify({ symbol, interval, startDate, endDate, cycle, expiryStep,
    expirySelection: expiryStep === 0 ? 'NEAREST_PER_SESSION_ROLLING' : 'NEXT_PER_SESSION_ROLLING', mode,
    archiveCompleteness, coverageBySide,coverageBySeries,coverageByBand, spotSessions: sessionsCount, failedRequests: failures.length,
    estimatedApiRequests:plan.totalRequests,rollingApiRequests:plan.rollingRequests,individualIdRequests:plan.individualRequests,
    fyersExpiredRequestEstimate:plan.fyersRequests,cacheHits:plan.cachedRequests,
    metadataRows: archiveRows, perCandleMapping: 'metadata.csv', optionDataFiles: fileSummaries }, null, 2), 'utf8') });
  entries.push({ name: 'README.txt', source: Buffer.from([
    `${symbol} rolling ATM option OHLCV archive - ${archiveCompleteness}`, `Dates: ${startDate} to ${endDate}`, `Cycle: ${cycle}; retrieval mode: ${mode}`,
    `Expiry selection: ${expiryStep} (${expiryStep === 0 ? 'nearest expiry per session' : 'next expiry per session'}); the selected expiry rolls after each expiry session.`,
    `Strike offsets requested: ${offsetLabel(Math.min(...offsets))} through ${offsetLabel(Math.max(...offsets))}; selected sides: ${optionTypes.join(', ')}`,
    `Spot sessions: ${sessionsCount}; request failures: ${failures.length}`,
    `Coverage by side: ${Object.entries(coverageBySide).map(([side,value]: any) => `${side} ${value.percent}% (${value.bars}/${value.expectedBars} bars)`).join('; ')}`,
    `Inner ATM +/-10: CE ${coverageByBand.inner.bySide.CE.percent}% (${coverageByBand.inner.bySide.CE.actualBars}/${coverageByBand.inner.bySide.CE.expectedBars}); PE ${coverageByBand.inner.bySide.PE.percent}% (${coverageByBand.inner.bySide.PE.actualBars}/${coverageByBand.inner.bySide.PE.expectedBars})`,
    `Outer ATM +/-11 to +/-20: CE ${coverageByBand.outer.bySide.CE.percent}% (${coverageByBand.outer.bySide.CE.actualBars}/${coverageByBand.outer.bySide.CE.expectedBars}); PE ${coverageByBand.outer.bySide.PE.percent}% (${coverageByBand.outer.bySide.PE.actualBars}/${coverageByBand.outer.bySide.PE.expectedBars})`,
    `Total selected ATM +/-20 scope: ${coverageByBand.inner.actualBars+coverageByBand.outer.actualBars}/${coverageByBand.inner.expectedBars+coverageByBand.outer.expectedBars} spot-aligned bars`,
    `Coverage status: ${archiveCompleteness}. ${archiveCompleteness==='PARTIAL'?'The selected range has unsupported contract/date coverage or failed requests.':''}`,
    'TXT rows are genuine returned OHLCV. Missing candles were not synthesized. Files are separated by expiry; metadata.csv maps every candle to its exact expiry, expiry offset, ATM offset, provider contract ID, source, and underlying spot.',
  ].join('\r\n'), 'utf8') });
  const outputDir = getDataDirectory('exports');
  const outputPath = path.join(outputDir, `${job.id}.zip`);
  try {
    await writeStreamingZip(outputPath, entries);
    ensureNotCancelled();
  } catch (error) {
    if (getExportJob(job.id, job.ownerId)?.status === 'cancelled') { try { fs.rmSync(outputPath, { force: true }); } catch {} return; }
    throw error;
  }
  const errorSummary = failures.length || lowCoverage
    ? `${failures.length} API task(s) failed${lowCoverage ? `; observed candle coverage: ${lowCoverage}` : ''}. See metadata.json and metadata.csv for details.` : null;
  updateExportJob(job.id, job.ownerId, { status: 'complete', phase: errorSummary ? 'Archive ready with gaps' : 'Archive ready', progress: archiveTotal, total: archiveTotal,
    updatedAt: Date.now(), estimatedRemainingMs: 0, outputPath, error: errorSummary });
}

async function runStoredDhanOptionArchiveJob(job: NonNullable<ReturnType<typeof getExportJob>>): Promise<void> {
  const p = job.params as { symbol:string; startDate:string; endDate:string; interval:string; cycle:'WEEKLY'|'MONTHLY'; expiryStep:0|1; offsets:number[]; optionTypes:Array<'CE'|'PE'> };
  const rawFilter = { underlying:p.symbol, from:p.startDate, to:p.endDate, interval:p.interval, expiryCycle:p.cycle, expiryStep:p.expiryStep, offsets:p.offsets, optionTypes:p.optionTypes };
  const groups = listDhanHistoricalOptionExportGroups(rawFilter,{includeUnverified:true});
  const unresolvedGaps = listDhanHistoricalOptionGaps({...rawFilter,status:'unresolved'});
  const totalRows = groups.reduce((sum,group)=>sum+Number(group.bars),0);
  const verifiedRows=groups.filter(group=>group.identityStatus==='verified').reduce((sum,group)=>sum+Number(group.bars),0);
  const unverifiedRows=totalRows-verifiedRows;
  if (!totalRows) throw new Error('There are no stored option candles in the selected range and filters to archive.');
  const outputPath = path.join(getDataDirectory('exports'),`${job.id}.zip`);
  const entries: StreamingZipEntry[] = [];
  let progress = 0;
  updateExportJob(job.id,job.ownerId,{status:'running',phase:'Archiving stored candles with identity labels',startedAt:Date.now(),updatedAt:Date.now(),progress:0,total:totalRows});
  const ensureActive=()=>{if(getExportJob(job.id,job.ownerId)?.status==='cancelled')throw new Error('Database archive cancelled.');};
  for(const group of groups){
    const identityFilter={...rawFilter,identityStatus:group.identityStatus};
    const expiryFolder=group.identityStatus==='verified'?`EXP_${group.expiryDate}`:`UNVERIFIED_ROLLING/${p.cycle}_STEP_${p.expiryStep}/EXPIRY_LABEL_${group.expiryDate}`;
    const name=`${financialMonthPath(`${group.month}-01`)}/${expiryFolder}/${group.optionType} ${group.strike}.txt`;
    const source=async function*(){let n=0;for await(const row of streamDhanHistoricalOptionRows({...identityFilter,expiryDate:group.expiryDate,optionTypes:[group.optionType],strike:group.strike,month:group.month})){if(n++%256===0)ensureActive();progress++;if(progress%500===0||progress===totalRows)updateExportJob(job.id,job.ownerId,{progress,updatedAt:Date.now(),phase:'Archiving stored candles with identity labels'});yield `${formatDhanOptionTxtRow(row)}\r\n`;}};
    entries.push({name,source:Readable.from(source())});
  }
  const csvCell=(value:unknown)=>{const text=String(value??'');return /[",\r\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;};
  const metadata=async function*(){yield 'IdentityStatus,ExpiryLabelStatus,CalendarExpectedExpiry,Underlying,ExpiryLabel,ExpiryCycle,ExpiryStep,OptionType,Strike,ATMOffset,TimestampIST,Timestamp,Interval,Open,High,Low,Close,Volume,UnderlyingSpot,Source,SecurityId,ProviderContractId,JobId\r\n';let n=0;for await(const row of streamDhanHistoricalOptionRows(rawFilter)){if(n++%256===0)ensureActive();const expectedExpiry=expiryForSession(row.time.slice(0,10),p.cycle,[],p.expiryStep,p.symbol);const expiryLabelStatus=expectedExpiry?(row.expiryDate===expectedExpiry?'current':'superseded'):'unresolved';yield [isVerifiedDhanHistoricalOptionRow(row)?'verified':'unverified',expiryLabelStatus,expectedExpiry||'',row.underlying,row.expiryDate,row.expiryCycle,row.expiryStep,row.optionType,row.strike,row.atmOffset,row.time,row.timestamp,row.interval,row.open,row.high,row.low,row.close,row.volume,row.underlyingSpot,row.dataSource,row.securityId,row.providerContractId,row.downloadJobId].map(csvCell).join(',')+'\r\n';}};
  entries.push({name:'metadata.csv',source:Readable.from(metadata())});
  const gapCsv=async function*(){
    yield 'Underlying,Interval,ExpiryCycle,ExpiryStep,OptionType,ATMOffset,ExpectedExpiry,ExpectedTimeIST,Timestamp,Status,Attempts,Reason,JobId,FirstSeenAt,LastSeenAt\r\n';
    for(const gap of unresolvedGaps){
      ensureActive();
      const expectedExpiry=expiryForSession(gap.time.slice(0,10),p.cycle,[],p.expiryStep,p.symbol)||'';
      yield [gap.underlying,gap.interval,gap.expiryCycle,gap.expiryStep,gap.optionType,gap.atmOffset,expectedExpiry,gap.time,gap.timestamp,gap.status,gap.attempts,gap.reason,gap.jobId,gap.firstSeenAt,gap.lastSeenAt].map(csvCell).join(',')+'\r\n';
    }
  };
  entries.push({name:'gaps.csv',source:Readable.from(gapCsv())});
  entries.push({name:'metadata.json',source:Buffer.from(JSON.stringify({symbol:p.symbol,startDate:p.startDate,endDate:p.endDate,interval:p.interval,cycle:p.cycle,expiryStep:p.expiryStep,expirySelection:p.expiryStep===0?'NEAREST_PER_SESSION_ROLLING':'NEXT_PER_SESSION_ROLLING',offsets:p.offsets,optionTypes:p.optionTypes,storedRows:totalRows,verifiedRows,unverifiedRows,unresolvedGapCount:unresolvedGaps.length,gapsFile:'gaps.csv',expiryGroups:groups.length,archiveCompleteness:unverifiedRows?'STORED_ROWS_WITH_EXPLICIT_UNVERIFIED_IDENTITY_AND_GAP_LEDGER':'VERIFIED_STORED_ROWS_WITH_GAP_LEDGER',identityPolicy:'Dhan rolling rows are verified when the provider expiry family/code, verified NSE session calendar, returned per-candle strike/spot, option side, and stored expiry agree to form an exact per-candle contract tuple. SecurityId remains blank because the rolling endpoint does not return one. Legacy rows without request-level selector provenance are separated under UNVERIFIED_ROLLING.'},null,2),'utf8')});
  entries.push({name:'README.txt',source:Buffer.from(`${p.symbol} stored rolling-expiry option archive\r\nDates: ${p.startDate} to ${p.endDate}\r\nStored rows: ${totalRows}\r\nContract-verified rows: ${verifiedRows}\r\nUnverified rolling-provider rows: ${unverifiedRows}\r\nUnresolved expected candles: ${unresolvedGaps.length}\r\nExpiry request: ${p.cycle}, offset ${p.expiryStep} (${p.expiryStep===0?'nearest':'next'} expiry per session)\r\n\r\nVerified Dhan rows contain genuine provider OHLCV and the exact per-candle underlying, expiry, side and strike tuple. Their provenance records Dhan's requested expiry family/code and the verified NSE calendar resolution; SecurityId stays blank because the rolling endpoint does not return it. Rows under UNVERIFIED_ROLLING are genuine stored provider candles that lack enough request-level evidence to verify that tuple. Check IdentityStatus, ExpiryLabelStatus, CalendarExpectedExpiry, SecurityId, ProviderContractId and Source in metadata.csv. Exact missing timestamps, expected expiry labels and provider attempt reasons are in gaps.csv. No candles were generated to fill gaps.\r\n`,'utf8')});
  try{await writeStreamingZip(outputPath,entries);ensureActive();}
  catch(error){if(getExportJob(job.id,job.ownerId)?.status==='cancelled'){try{fs.rmSync(outputPath,{force:true});}catch{}return;}throw error;}
  const archiveWarnings:string[]=[];
  if(unverifiedRows)archiveWarnings.push(`${unverifiedRows.toLocaleString()} stored row(s) have unverified rolling-contract identity and are separated in UNVERIFIED_ROLLING.`);
  if(unresolvedGaps.length)archiveWarnings.push(`${unresolvedGaps.length.toLocaleString()} expected candle(s) remain unresolved; exact timestamps and provider reasons are listed in gaps.csv.`);
  updateExportJob(job.id,job.ownerId,{status:'complete',phase:unresolvedGaps.length?`Database archive ready (${unresolvedGaps.length.toLocaleString()} gaps listed)`:unverifiedRows?'Database archive ready (unverified rows labelled)':'Database archive ready',progress:totalRows,total:totalRows,updatedAt:Date.now(),estimatedRemainingMs:0,outputPath,error:archiveWarnings.length?archiveWarnings.join(' '):null});
}

async function runSnapshotExportJob(id: string, ownerId: string): Promise<void> {
  if (activeExportJobs.has(id)) return;
  const job = getExportJob(id, ownerId);
  if (!job || ['complete','downloaded','failed','cancelled'].includes(job.status)) return;
  activeExportJobs.add(id);
  const startedAt = Date.now();
  const activityId=startAdminActivity('download','Historical data export started',{jobId:id,symbol:typeof job.params.symbol==='string'?job.params.symbol:undefined,
    startDate:typeof job.params.startDate==='string'?job.params.startDate:undefined,endDate:typeof job.params.endDate==='string'?job.params.endDate:undefined});
  try {
    if (job.params.source === 'DHAN_NIFTY_OPTIONS' || job.params.source === 'DHAN_INDEX_OPTIONS') {
      await runDhanOptionExportJob(job);
      const result=getExportJob(id,ownerId);
      const activityStatus=result?.status==='cancelled'?'info':result?.status==='failed'?'failed':'complete';
      const activityMessage=result?.status==='cancelled'?'Historical data export cancelled':result?.status==='failed'?'Historical data export failed candle verification':'Historical data export finished';
      finishAdminActivity(activityId,activityStatus,activityMessage,
        {jobId:id,phase:result?.phase,progress:result?.progress,total:result?.total});
      return;
    }
    if (job.params.source === 'DHAN_STORED_OPTIONS') {
      await runStoredDhanOptionArchiveJob(job);
      const result=getExportJob(id,ownerId);
      const activityStatus=result?.status==='cancelled'?'info':result?.status==='failed'?'failed':'complete';
      const activityMessage=result?.status==='cancelled'?'Stored database archive cancelled':result?.status==='failed'?'Stored database archive failed':'Stored database archive finished';
      finishAdminActivity(activityId,activityStatus,activityMessage,
        {jobId:id,phase:result?.phase,progress:result?.progress,total:result?.total});
      return;
    }
    const { symbol, startDate, endDate, optionTypes, offsets } = job.params as {
      symbol: string; startDate: string; endDate: string; optionTypes: string[]; offsets: number[];
    };
    updateExportJob(id, ownerId, { status: 'running', phase: 'Reading imported history and captured snapshots', startedAt, updatedAt: Date.now(), progress: 0, total: 0 });
    const rows = readOptionSnapshots(symbol, startDate, endDate, offsets, optionTypes);
    const archiveRows = isSupportedDhanIndexOptionSymbol(symbol) ? readHistoricalOptionRows(symbol, startDate, endDate, offsets, optionTypes) : [];
    const total = rows.length + archiveRows.length;
    const unmappedLegacyRows = isSupportedDhanIndexOptionSymbol(symbol) ? countUnmappedHistoricalOptionRows(symbol, startDate, endDate, optionTypes) : 0;
    if (!total) {
      if (unmappedLegacyRows) throw new Error(`${unmappedLegacyRows.toLocaleString()} imported ${symbol} option rows exist in this period, but matching ${symbol} spot candles are missing, so their ATM offsets cannot be calculated.`);
      throw new Error('No matching historical option bars or captured option-chain snapshots exist in this date range. Import a legacy TXT/ZIP option archive or start the live collector.');
    }
    updateExportJob(id, ownerId, { total, phase: 'Preparing monthly strike CSVs', updatedAt: Date.now() });
    const groups = new Map<string, unknown[][]>();
    const headers = ['Date','Time','Timestamp','Symbol','Expiry','UnderlyingSpot','Strike','ATMOffset','OptionType','Open','High','Low','Close','LastPrice','Volume','OpenInterest','ImpliedVolatility','Bid','Ask','Delta','Gamma','Theta','Vega','Source'];
    let progress = 0;
    const append = (day: string, optionType: string, offset: number, csvRow: unknown[]) => {
      const monthPath = financialMonthPath(day);
      const strikeLabel = offset === 0 ? 'ATM' : `ATM${offset > 0 ? '+' : ''}${offset}`;
      const key = `${monthPath}/${optionType}_${strikeLabel}.csv`;
      const group = groups.get(key) || [headers]; group.push(csvRow); groups.set(key, group);
    };
    for (const row of archiveRows) {
      if (row.offset == null || row.underlyingSpot == null) continue;
      append(row.tradingDate, row.optionType, row.offset, [row.tradingDate,row.time,row.timestamp,row.symbol,'',row.underlyingSpot,row.strike,row.offset,row.optionType,row.open,row.high,row.low,row.close,'',row.volume,'','','','','','','','',`TXT archive: ${row.sourceFile}`]);
      progress++;
      if (progress % 500 === 0 || progress === total) {
        const elapsed = Date.now() - startedAt;
        updateExportJob(id, ownerId, { progress, phase: 'Writing monthly strike CSVs', updatedAt: Date.now(), estimatedRemainingMs: Math.round(elapsed * (total - progress) / progress) });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    for (const row of rows) {
      const day = localSnapshotDate(row.capturedAt);
      append(day, row.optionType, row.offset, [day,localSnapshotTime(row.capturedAt),Date.parse(row.capturedAt),row.symbol,row.expiry,row.underlyingPrice,row.strike,row.offset,row.optionType,'','','','',row.lastPrice,row.volume,row.openInterest,row.impliedVolatility,row.bid,row.ask,row.delta,row.gamma,row.theta,row.vega,'Dhan option-chain snapshot']);
      progress++;
      if (progress % 500 === 0 || progress === total) {
        const elapsed = Date.now() - startedAt;
        updateExportJob(id, ownerId, { progress, phase: 'Writing monthly strike CSVs', updatedAt: Date.now(), estimatedRemainingMs: progress ? Math.round(elapsed * (total - progress) / progress) : null });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    const entries: ZipEntry[] = [];
    for (const [name, records] of groups) {
      records.sort((a, b) => a === headers ? -1 : b === headers ? 1 : Number(a[2]) - Number(b[2]));
      const body = Buffer.from('\uFEFF' + records.map(row => row.map(value => `"${String(value ?? '').replace(/"/g,'""')}"`).join(',')).join('\r\n'), 'utf8');
      entries.push({ name, body });
    }
    const strikeLabel = (offset: number) => offset === 0 ? 'ATM' : `ATM${offset > 0 ? '+' : ''}${offset}`;
    const requestedSeries = optionTypes.flatMap(type => offsets.map(offset => `${type}_${strikeLabel(offset)}`));
    const includedSeries = new Set([...groups.keys()].map(name => name.slice(name.lastIndexOf('/') + 1).replace(/\.csv$/i, '')));
    const missingSeries = requestedSeries.filter(name => !includedSeries.has(name));
    const manifest = [
      `${symbol} historical option archive`,
      `Requested dates: ${startDate} to ${endDate}`,
      `Requested option side/offset series: ${requestedSeries.length}`,
      `Series with data: ${includedSeries.size}`,
      `Requested series with no rows in this period: ${missingSeries.length ? missingSeries.join(', ') : 'None'}`,
      `Imported ${symbol} contract rows excluded because no matching ${symbol} spot minute was available: ${unmappedLegacyRows.toLocaleString()}`,
      'CSV files contain actual imported option OHLCV bars and/or captured option-chain snapshots. Missing contract history is not synthesized.',
    ].join('\r\n');
    entries.push({ name: 'README.txt', body: Buffer.from(manifest, 'utf8') });
    const outputDir = getDataDirectory('exports');
    const outputPath = path.join(outputDir, `${id}.zip`);
    fs.writeFileSync(outputPath, makeZip(entries));
    updateExportJob(id, ownerId, { status: 'complete', phase: 'Archive ready', progress: total, total, updatedAt: Date.now(), estimatedRemainingMs: 0, outputPath, error: null });
    finishAdminActivity(activityId,'complete','Historical data export finished',{jobId:id,progress:total,total});
  } catch (error) {
    const current=getExportJob(id,ownerId);
    if(current?.status==='cancelled'){
      finishAdminActivity(activityId,'info','Historical data export cancelled',{jobId:id,phase:current.phase,progress:current.progress,total:current.total});
      return;
    }
    const message=error instanceof Error?error.message:'Historical export failed.';
    updateExportJob(id, ownerId, { status: 'failed', phase: 'Export failed', updatedAt: Date.now(), estimatedRemainingMs: null, error: message });
    finishAdminActivity(activityId,'failed','Historical data export failed',{jobId:id,phase:'Export failed'});
  } finally { activeExportJobs.delete(id); }
}

app.post('/api/admin/market-data/historical-option-imports', (req: Request, res: Response, next: NextFunction) => {
  if (!requireAdmin(req, res)) return;
  express.raw({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', 'text/plain'], limit: '50mb' })(req, res, next);
}, (req: Request, res: Response) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Choose a non-empty ZIP or TXT option history file.' });
  let requestedName = req.get('x-file-name') || 'option-history.zip';
  try { requestedName = decodeURIComponent(requestedName); } catch { /* keep the safe raw header */ }
  const fileName = requestedName.replace(/\\/g, '/').split('/').pop() || 'option-history.zip';
  const extension = fileName.toLowerCase().endsWith('.zip') ? 'zip' : fileName.toLowerCase().endsWith('.txt') ? 'txt' : null;
  if (!extension) return res.status(400).json({ error: 'Upload a .zip archive or a .txt contract history file.' });
  const symbol = String(req.get('x-underlying') || 'NIFTY').trim().toUpperCase();
  if (!isSupportedDhanIndexOptionSymbol(symbol)) return res.status(400).json({ error: 'Choose a supported index: NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, or SENSEX.' });
  const user = getSessionUser(req.headers.cookie)!;
  const job = createHistoricalOptionImport(user.id, fileName, extension, symbol);
  try {
    fs.writeFileSync(job.filePath, req.body, { flag: 'wx' });
    setImmediate(() => { void runHistoricalOptionImport(job.id, user.id); });
  } catch (error) {
    updateHistoricalOptionImport(job.id, user.id, { status: 'failed', phase: 'Could not save upload', updatedAt: Date.now(), error: error instanceof Error ? error.message : 'Could not save uploaded archive.' });
    return res.status(500).json({ error: 'Could not save uploaded archive.' });
  }
  const { filePath: _filePath, ownerId: _ownerId, ...publicJob } = job;
  return res.status(202).json(publicJob);
});

app.get('/api/admin/market-data/historical-option-archive', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.query.symbol || 'NIFTY').trim().toUpperCase();
  if (!isSupportedDhanIndexOptionSymbol(symbol)) return res.status(400).json({ error: 'Choose a supported index: NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, or SENSEX.' });
  return res.json(historicalOptionArchiveStatus(symbol));
});

app.get('/api/admin/market-data/dhan-options/database', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.query.symbol || 'NIFTY').trim().toUpperCase();
  const interval = String(req.query.interval || '1m');
  const cycle = String(req.query.cycle || 'WEEKLY').toUpperCase();
  const step = Number(req.query.expiryStep ?? 0);
  const year = Number(req.query.year);
  const month = Number(req.query.month);
  const below = Number(req.query.offsetBelow ?? 20);
  const above = Number(req.query.offsetAbove ?? 20);
  if (!isSupportedDhanIndexOptionSymbol(symbol) || !['1m','5m','15m','1h'].includes(interval) || !['WEEKLY','MONTHLY'].includes(cycle) ||
      ![0,1].includes(step) || !Number.isInteger(year) || year < 2017 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12 ||
      !Number.isInteger(below) || !Number.isInteger(above) || below < 0 || above < 0 || below > 20 || above > 20) {
    return res.status(400).json({ error: 'Choose a supported index, year/month, interval, expiry cycle, and ATM offset range up to 20.' });
  }
  const from = `${year}-${String(month).padStart(2,'0')}-01`;
  const to = new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
  try {
    const overviewBase=getDhanOptionDatabaseOverview({ underlying:symbol,from,to,interval,expiryCycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:step as 0|1,offsetBelow:below,offsetAbove:above });
    const masterContracts=readDhanOptionContracts(symbol);
    const calendarDays=listIndexTradingSessions(symbol,from,to);
    const sessions=calendarDays.filter(session=>session.kind==='regular'||session.kind==='special');
    const sessionDates=sessions.map(session=>session.date);
    const cycleUnavailableDates=sessionDates.filter(date=>indexOptionCycleUnavailableReason(symbol,cycle as 'WEEKLY'|'MONTHLY',date)!==null);
    const cycleAvailableSessions=sessions.filter(session=>!cycleUnavailableDates.includes(session.date));
    const calendarUnknownDates=calendarDays.filter(session=>session.kind==='calendar-unknown').map(session=>session.date);
    const allRows=readDhanHistoricalOptionRows({underlying:symbol,from,to,interval,offsets:Array.from({length:below+above+1},(_,i)=>i-below),optionTypes:['CE','PE'],expiryCycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:step as 0|1});
    const rows=allRows.filter(row=>{const selected=expiryForSession(row.time.slice(0,10),cycle as 'WEEKLY'|'MONTHLY',masterContracts,step as 0|1,symbol);return !selected||row.expiryDate===selected;});
    const dailyCoverage=new Map<string,{bars:number;series:Set<string>;expiries:Set<string>}>();
    for(const row of rows){const date=row.time.slice(0,10),day=dailyCoverage.get(date)||{bars:0,series:new Set<string>(),expiries:new Set<string>()};
      day.bars++;day.series.add(`${row.optionType}:${row.atmOffset}`);day.expiries.add(row.expiryDate);dailyCoverage.set(date,day);}
    const overview={...overviewBase,database:{...overviewBase.database,bars:rows.length},days:overviewBase.days.map(day=>{
      const actual=dailyCoverage.get(day.date);return {...day,bars:actual?.bars||0,series:actual?.series.size||0,expiries:actual?.expiries.size||0};})};
    const gapSummaries=summarizeDhanHistoricalOptionGaps({underlying:symbol,from,to,interval,expiryCycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:step as 0|1,
      offsets:Array.from({length:below+above+1},(_,i)=>i-below),optionTypes:['CE','PE'],status:'unresolved'});
    const gapSummaryBySeriesDate=new Map(gapSummaries.map(gap=>[`${gap.date}|${gap.optionType}:${gap.atmOffset}`,gap]));
    const counts=new Map<string,Set<string>>();
    const unresolvedCounts=new Map<string,number>();
    for(const row of rows){const selectedExpiry=expiryForSession(row.time.slice(0,10),cycle as 'WEEKLY'|'MONTHLY',masterContracts,step as 0|1,symbol);
      if(selectedExpiry&&row.expiryDate!==selectedExpiry)continue;
      const key=row.time.slice(0,16);const series=counts.get(key)||new Set<string>();series.add(`${row.optionType}:${row.atmOffset}`);counts.set(key,series);
      if(!isVerifiedDhanHistoricalOptionRow(row))unresolvedCounts.set(key,(unresolvedCounts.get(key)||0)+1);}
    const expectedSeries=overview.expectedSeries;
    const minuteAudit=cycleAvailableSessions.map(session=>{
      const absent:string[]=[],partial:string[]=[],missingBySeries=new Map<string,string[]>();let missingSeriesCandles=0,unresolvedSeriesRows=0;
      const expectedCandles=expectedIndexOptionSessionCandles(symbol,[session.date],
        date=>expiryForSession(date,cycle as 'WEEKLY'|'MONTHLY',masterContracts,step,symbol));
      for(const candle of expectedCandles){const time=candle.time.slice(11),minuteKey=candle.time,presentSeries=counts.get(minuteKey)||new Set<string>(),present=presentSeries.size;
        if(!present)absent.push(time);else if(present<expectedSeries)partial.push(time);missingSeriesCandles+=expectedSeries-present;
        unresolvedSeriesRows+=unresolvedCounts.get(minuteKey)||0;
        for(const side of ['CE','PE'] as const)for(let offset=-below;offset<=above;offset++)if(!presentSeries.has(`${side}:${offset}`)){
          const key=`${side}:${offset}`,times=missingBySeries.get(key)||[];times.push(time);missingBySeries.set(key,times);}
      }
      return{date:session.date,kind:session.kind,label:session.label,expectedMinutes:expectedCandles.length,
        missingCommonMinuteCount:absent.length,missingCommonTimes:absent,partialMinuteCount:partial.length,partialTimes:partial,missingSeriesCandles,unresolvedSeriesRows,
        missingBySeries:[...missingBySeries].map(([series,missingTimes])=>{const gap=gapSummaryBySeriesDate.get(`${session.date}|${series}`);
          return{series,missingCount:missingTimes.length,missingTimes,reportedGapCount:Number(gap?.gapCount||0),providerAttempts:Number(gap?.totalAttempts||0),
            maxAttempts:Number(gap?.maxAttempts||0),lastAttemptAt:gap?.lastAttemptAt||null,lastJobId:gap?.lastJobId||null,reasons:gap?.reasons||null};})};
    });
    // Make day cards and the detailed analyzer use the same expected minute ×
    // selected-series grid. Series presence alone is insufficient.
    const days=reconcileDhanOptionDayCompleteness(overview.days,minuteAudit,expectedSeries,cycleUnavailableDates);
    return res.json({...overview,days,sessionDates,calendarDays,calendarUnknownDates,cycleUnavailableDates,rowsExcludedForExpiryMismatch:allRows.length-rows.length,
      unresolvedGapCount:gapSummaries.reduce((sum,gap)=>sum+Number(gap.gapCount||0),0),minuteAudit});
  } catch (error) { return res.status(503).json({ error: error instanceof Error ? error.message : 'Could not read the historical options database.' }); }
});

app.delete('/api/admin/market-data/dhan-options/database', (req: Request, res: Response) => {
  if(!requireAdmin(req,res))return;
  const symbol=String(req.body?.symbol||'').trim().toUpperCase();
  const from=String(req.body?.startDate||''),to=String(req.body?.endDate||'');
  const cycle=String(req.body?.cycle||'').toUpperCase();
  const step=Number(req.body?.expiryStep);
  const offsets=Array.isArray(req.body?.offsets)?[...new Set<number>(req.body.offsets.map(Number))]:[];
  const optionTypes=Array.isArray(req.body?.optionTypes)?[...new Set<string>(req.body.optionTypes.map((v:unknown)=>String(v).toUpperCase()))]:[];
  if(!isSupportedDhanIndexOptionSymbol(symbol)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(from)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(to)||from>to||
    !['WEEKLY','MONTHLY'].includes(cycle)||![0,1].includes(step)||!offsets.length||offsets.some(v=>!Number.isInteger(v)||Math.abs(v)>10)||
    !optionTypes.length||optionTypes.some(v=>!['CE','PE'].includes(v)))return res.status(400).json({error:'Select a valid calendar range and rolling index option series (ATM ±10).'});
  try{
    const deletedRows=deleteDhanHistoricalOptionRows({underlying:symbol,from,to,expiryCycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:step as 0|1,
      offsets,optionTypes:optionTypes as Array<'CE'|'PE'>});
    return res.json({deletedRows,symbol,startDate:from,endDate:to});
  }catch(error){return res.status(503).json({error:error instanceof Error?error.message:'Could not delete selected option candles.'});}
});

app.post('/api/admin/market-data/dhan-options/archive', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol=String(req.body?.symbol||'').trim().toUpperCase();
  const startDate=String(req.body?.startDate||'');const endDate=String(req.body?.endDate||'');
  const interval=String(req.body?.interval||'1m');const cycle=String(req.body?.cycle||'WEEKLY').toUpperCase();
  const expiryStep=Number(req.body?.expiryStep??0);
  const offsets=Array.isArray(req.body?.offsets)?[...new Set<number>(req.body.offsets.map(Number))]:[];
  const optionTypes=Array.isArray(req.body?.optionTypes)?[...new Set<string>(req.body.optionTypes.map((v:unknown)=>String(v).toUpperCase()))]:[];
  if(!isSupportedDhanIndexOptionSymbol(symbol)||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||startDate>endDate||
    interval!=='1m'||!['WEEKLY','MONTHLY'].includes(cycle)||![0,1].includes(expiryStep)||!offsets.length||offsets.some(v=>!Number.isInteger(v)||Math.abs(v)>20)||
    !optionTypes.length||optionTypes.some(v=>!['CE','PE'].includes(v)))return res.status(400).json({error:'Choose a valid index, date range, interval, expiry cycle, ATM offsets, and option sides.'});
  try{
    const {job,reused}=createOrReuseActiveExportJob(getSessionUser(req.headers.cookie)!.id,{source:'DHAN_STORED_OPTIONS',symbol,startDate,endDate,interval,cycle,expiryStep:expiryStep as 0|1,offsets,optionTypes});
    setImmediate(()=>{void runSnapshotExportJob(job.id,job.ownerId);});
    return res.status(202).json({...job,reused});
  }catch(error){return res.status(503).json({error:error instanceof Error?error.message:'Could not start stored database archive.'});}
});

app.post('/api/admin/market-data/dhan-options/feasibility', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.body?.symbol || 'NIFTY').toUpperCase();
  const startDate = String(req.body?.startDate || ''); const endDate = String(req.body?.endDate || '');
  const interval = String(req.body?.interval || '1m');
  const cycle = String(req.body?.cycle || 'WEEKLY').toUpperCase();
  const expiryStep=Number(req.body?.expiryStep ?? 0);
  const mode = String(req.body?.mode || 'HYBRID').toUpperCase() as RetrievalMode;
  const optionTypes = [...new Set<string>((Array.isArray(req.body?.optionTypes) ? req.body.optionTypes : ['CE','PE']).map((value: unknown) => String(value).toUpperCase()))]
    .filter((value): value is 'CE'|'PE' => value === 'CE' || value === 'PE');
  const below = Number(req.body?.offsetBelow ?? 20); const above = Number(req.body?.offsetAbove ?? 20);
  if (!isSupportedDhanIndexOptionSymbol(symbol) || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate ||
      interval!=='1m' || !['WEEKLY','MONTHLY'].includes(cycle) || ![0,1].includes(expiryStep) ||
      !['INDIVIDUAL_CONTRACT','ROLLING_API','HYBRID'].includes(mode) || !optionTypes.length ||
      !Number.isInteger(below) || !Number.isInteger(above) || below < 0 || above < 0 || below > 20 || above > 20) {
    return res.status(400).json({ error: 'Choose a supported index, valid dates, and expiry cycle. Historical option data is stored at one-minute resolution only.' });
  }
  const dhanCredentials=getDhanSummary();
  if(!dhanCredentials.configured||dhanCredentials.tokenExpired){
    return res.status(503).json({error:dhanCredentials.message,errorCode:dhanCredentials.tokenExpired?'DHAN_TOKEN_EXPIRED':'DHAN_NOT_CONFIGURED'});
  }
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many API feasibility checks. Wait a minute and try again.' });
  try {
    const allContracts = await getDhanOptionContracts(symbol);
    const flag = cycle === 'WEEKLY' ? 'W' : 'M';
    const contracts = cycle==='WEEKLY'?allContracts:allContracts.filter(contract => contract.expiryFlag === flag);
    const spotRange = await loadDhanSpotCandlesForOptionRange(symbol, interval, startDate, endDate);
    const spotByTime = new Map(spotRange.candles.map(candle => [candle.time, candle.close]));
    const spotCacheError = spotRange.error;
    const strikeInterval = dhanOptionStrikeInterval(contracts);
    const offsets = Array.from({length:below+above+1},(_,index)=>index-below);
    const today = new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
    const recentStart = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 86400000).toISOString().slice(0,10);
    let recentSpotCandles: Candle[] = [];
    try { recentSpotCandles = (await loadDhanSpotCandlesForOptionRange(symbol, '1m', recentStart, today)).candles; } catch { /* use the previous calendar day for a small provider probe */ }
    const previousSpotDate = [...new Set(recentSpotCandles.map(candle=>candle.time.slice(0,10)))].filter(date=>date<today).sort().at(-1);
    const activeProbeDate = previousSpotDate || new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0,10);
    const activeExpiry = expiryForSession(activeProbeDate,cycle as 'WEEKLY'|'MONTHLY',contracts,expiryStep,symbol);
    const probeSpot = [...recentSpotCandles].filter(candle=>candle.time.slice(0,10)===activeProbeDate).at(-1)?.close;
    const activeGroup = activeExpiry ? contracts.filter(contract=>contract.expiryDate===activeExpiry&&contract.optionType==='CE') : [];
    const activeContract = activeGroup.length
      ? [...activeGroup].sort((a,b)=>Math.abs(a.strike-(probeSpot||a.strike))-Math.abs(b.strike-(probeSpot||b.strike)))[0]
      : null;
    const activeProbe = activeContract ? await probeDhanOptionContractHistory(activeContract,activeProbeDate) : null;
    const expiredContracts = allContracts.filter(contract=>contract.expiryDate<today).sort((a,b)=>b.expiryDate.localeCompare(a.expiryDate));
    const expiredContract = expiredContracts.find(contract=>contract.optionType==='CE') || null;
    const expiredProbeDate = expiredContract
      ? new Date(Date.parse(`${expiredContract.expiryDate}T00:00:00Z`)-86400000).toISOString().slice(0,10) : null;
    const expiredProbe = expiredContract && expiredProbeDate ? await probeDhanOptionContractHistory(expiredContract,expiredProbeDate) : null;
    const selectedCycleProbeDate=[...new Set(spotRange.candles.map(candle=>candle.time.slice(0,10)))].sort().reverse()
      .find(date=>indexOptionCycleUnavailableReason(symbol,cycle as 'WEEKLY'|'MONTHLY',date)===null);
    const rollingProbeDate=[previousSpotDate,selectedCycleProbeDate].find((date):date is string=>Boolean(date)&&
      indexOptionCycleUnavailableReason(symbol,cycle as 'WEEKLY'|'MONTHLY',date!)===null);
    const rollingProbe = rollingProbeDate
      ? await probeDhanRollingOptionHistory(symbol,rollingProbeDate,undefined,expiryStep as 0|1,cycle as 'WEEKLY'|'MONTHLY')
      : {endpoint:'POST /v2/charts/rollingoption',request:null,status:null,errorCode:null,
        message:`No ${cycle.toLowerCase()} option expiry was listed for ${symbol} in the selected sessions; the provider probe was skipped.`,
        candleCount:0,firstTimestamp:null,lastTimestamp:null,ohlcvAvailable:false,sample:null};
    const expiredProbeResult = expiredProbe || {contract:null,endpoint:'POST /v2/charts/intraday',request:null,status:null,errorCode:null,
      message:'Not attempted: the current and locally archived Dhan instrument masters contain no expired ' + symbol + ' option Security ID.',
      candleCount:0,firstTimestamp:null,lastTimestamp:null,ohlcvAvailable:false,sample:null};
    const effectiveStatus = (probe: {status:number|null;message:string|null;candleCount?:number}|null) =>
      probe?.status === 200 && !probe.message && (probe.candleCount||0)>0 ? 200 : probe?.status === 200 ? 204 : probe?.status ?? null;
    const activeStatus = effectiveStatus(activeProbe); const expiredStatus = effectiveStatus(expiredProbe); const rollingStatus = effectiveStatus(rollingProbe);
    const successfulSourceStatus = activeStatus === 200 || rollingStatus === 200 ? 200 : activeStatus ?? rollingStatus ?? null;
    const fyersConfigured=isFyersConfigured();
    const fyersQuota=getFyersExpiredFnoQuotaStatus();
    const estimatePlan = buildDhanDownloadPlan({symbol,startDate,endDate,interval,cycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:expiryStep as 0|1,mode,
      optionTypes:optionTypes as Array<'CE'|'PE'>,offsets,spotCandles:spotRange.candles,contracts,
      rollingVerified:rollingStatus===200,individualVerified:activeStatus===200,fyersVerified:fyersConfigured,spotRequests:spotRange.requests});
    const expectedExpiryBySession=new Map([...new Set(spotRange.candles.map(candle=>candle.time.slice(0,10)))].map(date=>[
      date,expiryForSession(date,cycle as 'WEEKLY'|'MONTHLY',contracts,expiryStep,symbol),
    ]));
    const storedRows=readDhanHistoricalOptionRows({underlying:symbol,from:startDate,to:endDate,interval,offsets,optionTypes:['CE','PE']});
    const storedExpiriesBySession=new Map<string,Set<string>>();
    for(const row of storedRows){
      if((row.expiryStep??0)!==expiryStep||row.expiryDate.startsWith('ROLLING_'))continue;
      const key=`${row.time.slice(0,10)}|${row.optionType}|${row.atmOffset}`;
      const expiries=storedExpiriesBySession.get(key)||new Set<string>();expiries.add(row.expiryDate);storedExpiriesBySession.set(key,expiries);
    }
    const storedBarsBySeries=new Map<string,Set<number>>();
    for(const row of storedRows){
      if(!isVerifiedDhanHistoricalOptionRow(row))continue;
      if((row.expiryStep??0)!==expiryStep)continue;
      const selectedExpiry=expectedExpiryBySession.get(row.time.slice(0,10));
      const selectedRolling=row.expiryDate===`ROLLING_${cycle}_${expiryStep}` || (expiryStep===0&&row.expiryDate===`ROLLING_${cycle}`);
      // Only rows with a verified per-candle contract tuple count toward
      // exact expiry completeness.
      if(!selectedRolling&&selectedExpiry&&row.expiryDate!==selectedExpiry)continue;
      if(!selectedRolling&&!selectedExpiry){
        const key=`${row.time.slice(0,10)}|${row.optionType}|${row.atmOffset}`;
        if(storedExpiriesBySession.get(key)?.size!==1)continue;
      }
      const key=`${row.optionType}|${row.atmOffset}`;
      const timestamps=storedBarsBySeries.get(key)||new Set<number>();timestamps.add(row.timestamp);storedBarsBySeries.set(key,timestamps);
    }
    const storedCoverage=[...storedBarsBySeries].map(([key,timestamps])=>{
      const [optionType,rawOffset]=key.split('|');
      return {optionType:optionType as 'CE'|'PE',atmOffset:Number(rawOffset),bars:timestamps.size};
    });
    const providerAuthStatus=successfulSourceStatus===200||fyersConfigured?200:successfulSourceStatus;
    const baseReport = buildDhanOptionFeasibility({ symbol,startDate,endDate,interval,cycle:cycle as 'WEEKLY'|'MONTHLY',expiryStep:expiryStep as 0|1,mode,offsets,optionTypes:optionTypes as Array<'CE'|'PE'>,
      strikeInterval,spotByTime,contracts,authStatus:providerAuthStatus,fyersConfigured,storedCoverage,
      estimate:{spotRequests:spotRange.requests,rollingRequests:estimatePlan.rollingRequests,individualRequests:estimatePlan.individualRequests,
        fyersRequests:estimatePlan.fyersRequests,fyersHistoryRequests:estimatePlan.fyersHistoryRequests,
        fyersDailyLimit:fyersQuota.limit||0,fyersRequestsUsedToday:fyersQuota.used,
        fyersQuotaResetInMs:Math.max(0,Date.parse(fyersQuota.resetAt)-Date.now()),
        cachedRequests:estimatePlan.cachedRequests,secondsPerRequest:0.3,fyersSecondsPerRequest:1.3},
      rollingProbeStatus:rollingStatus,rollingProbeCandles:rollingProbe.candleCount,
      activeContractProbeStatus:activeStatus,activeContractProbeCandles:activeProbe?.candleCount||0,
      expiredContractProbeStatus:expiredStatus,expiredContractProbeCandles:expiredProbe?.candleCount||0 });
    const generatedAt = new Date().toISOString();
    const requestFingerprint = dhanFeasibilityFingerprint({symbol,startDate,endDate,interval,cycle,expiryStep:expiryStep as 0|1,mode,optionTypes,offsets});
    const diagnosticSpot=recentSpotCandles.at(-1)?.close;
    const diagnosticStrikeInterval=dhanOptionStrikeInterval(allContracts);
    const masterDiagnostics=await getDhanOptionMasterDiagnostics({symbol,selectedDate:baseReport.diagnostic.selectedDate||undefined,
      ...(diagnosticSpot == null ? {} : {spot:diagnosticSpot}),...(diagnosticStrikeInterval == null ? {} : {strikeInterval:diagnosticStrikeInterval}),requirements:baseReport.diagnostic.requirements});
    const calendarDays=listIndexTradingSessions(symbol,startDate,endDate);
    const calendarUnknownDates=calendarDays.filter(session=>session.kind==='calendar-unknown').map(session=>session.date);
    const report={...baseReport,canDownload:baseReport.canDownload&&calendarUnknownDates.length===0,
      partial:baseReport.partial||calendarUnknownDates.length>0,calendarDays,calendarUnknownDates,
      expiryStep,requestFingerprint,generatedAt,spotFetchRequests:spotRange.requests,spotFetched:spotRange.fetched,
      spotCacheError,requestPlan:{mappedIndividualContracts:estimatePlan.individualTasks.length,
        rollingChunks:estimatePlan.rollingTasks.length,rollingRequests:estimatePlan.rollingRequests,
        individualRequests:estimatePlan.individualRequests,fyersExpiredSeries:estimatePlan.fyersTasks.length,
        fyersExpiryBuckets:estimatePlan.fyersExpiryBuckets,fyersEstimatedRequests:estimatePlan.fyersRequests,
        fyersHistoryRequests:estimatePlan.fyersHistoryRequests,fyersDailyLimit:fyersQuota.limit,
        fyersRequestsUsedToday:fyersQuota.used,fyersDailyRemaining:fyersQuota.remaining,
        fyersQuotaDays:baseReport.estimate.fyersQuotaDays,
        cachedRequests:estimatePlan.cachedRequests,secondsPerRequest:0.3,fyersSecondsPerRequest:1.3,
        estimatedMs:baseReport.estimate.estimatedMs},
      api:{...baseReport.api,activeContractHttpStatus:activeProbe?.status??null,activeContractVerified:activeStatus===200,
        expiredContractHttpStatus:expiredProbe?.status??null,expiredContractVerified:false,
        rollingHttpStatus:rollingProbe.status,rollingVerified:rollingStatus===200},
      master:{...getDhanOptionMasterStatus(symbol),diagnostics:masterDiagnostics},
      probes:{activeContract:activeProbe,expiredContract:expiredProbeResult,rollingApi:rollingProbe},
      providers:{dhan:{configured:isDhanConfigured(),rollingVerified:rollingStatus===200,activeIndividualVerified:activeStatus===200},
        fyers:{configured:fyersConfigured,expiredOuterCandlesVerified:false,expiredHistoryStart:'2018-10-10',dailyQuota:fyersQuota,
          probe:'Not run during feasibility; returned candle coverage is measured after download.'}},
      expiredContractMasterRows:expiredContracts.length};
    const admin=getSessionUser(req.headers.cookie)!;
    dhanFeasibilityChecks.set(admin.id,{fingerprint:requestFingerprint,expiresAt:Date.now()+15*60_000,report});
    return res.json(report);
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'Could not check Dhan option-history feasibility.' });
  }
});

app.get('/api/admin/market-data/dhan-options/probes', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  return res.json({ probes:getDhanOptionProbeLogs(20) });
});

app.post('/api/admin/market-data/dhan-options/jobs', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.body?.symbol || 'NIFTY').toUpperCase();
  const startDate = String(req.body?.startDate || ''); const endDate = String(req.body?.endDate || '');
  const interval = String(req.body?.interval || '1m'); const cycle = String(req.body?.cycle || 'WEEKLY').toUpperCase();
  const expiryStep=Number(req.body?.expiryStep ?? 0);
  const mode = String(req.body?.mode || 'HYBRID').toUpperCase() as RetrievalMode;
  const below = Number(req.body?.offsetBelow ?? 20); const above = Number(req.body?.offsetAbove ?? 20);
  const optionTypes = [...new Set<string>((Array.isArray(req.body?.optionTypes) ? req.body.optionTypes : ['CE','PE']).map((value: unknown) => String(value).toUpperCase()))]
    .filter((value): value is 'CE'|'PE' => value === 'CE' || value === 'PE');
  const allowPartial = req.body?.allowPartial === true;
  if (!isSupportedDhanIndexOptionSymbol(symbol) || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate ||
      interval!=='1m' || !['WEEKLY','MONTHLY'].includes(cycle) || ![0,1].includes(expiryStep) ||
      !['INDIVIDUAL_CONTRACT','ROLLING_API','HYBRID'].includes(mode) || !optionTypes.length ||
      !Number.isInteger(below) || !Number.isInteger(above) || below < 0 || above < 0 || below > 20 || above > 20) {
    return res.status(400).json({ error: 'Choose a supported index, valid dates, and expiry cycle. Historical option data is stored at one-minute resolution only.' });
  }
  if(startDate.slice(0,7)!==endDate.slice(0,7))return res.status(400).json({error:'Historical option downloads are queued one calendar month per persistent job.'});
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many API download requests. Wait a minute and try again.' });
  try {
    const offsets = Array.from({ length: below + above + 1 }, (_, index) => index - below);
    const admin=getSessionUser(req.headers.cookie)!;
    const fingerprint=dhanFeasibilityFingerprint({symbol,startDate,endDate,interval,cycle,expiryStep:expiryStep as 0|1,mode,optionTypes,offsets});
    const checked=dhanFeasibilityChecks.get(admin.id);
    if(!checked||checked.expiresAt<Date.now()||checked.fingerprint!==fingerprint||req.body?.feasibilityFingerprint!==fingerprint){
      return res.status(409).json({error:'Run data feasibility again for these exact dates, sides, offsets, expiry, interval, and source before downloading.'});
    }
    const report=checked.report;
    if(!report.canDownload)return res.status(409).json({error:'No selected series has an eligible provider that returned feasibility candles or is configured for expired outer history. Download is disabled.',feasibility:report});
    if(report.partial&&!allowPartial)return res.status(409).json({error:'This request has missing contract/date coverage. Review the listed gaps and acknowledge a partial archive before downloading.',feasibility:report,requiresPartialAcknowledgement:true});
    const { job, reused } = createOrReuseActiveExportJob(admin.id, {
      source:'DHAN_INDEX_OPTIONS',symbol,startDate,endDate,interval,cycle,expiryStep:expiryStep as 0|1,mode,optionTypes,offsets,
      databaseOnly:req.body?.databaseOnly===true,
      individualSupported:report.api.activeContractVerified,rollingSupported:report.api.rollingVerified,
      fyersSupported:report.providers?.fyers?.configured===true,allowPartial,
      feasibilityPartial:report.partial,feasibilityFingerprint:fingerprint,
    });
    setImmediate(() => { void runSnapshotExportJob(job.id, job.ownerId); });
    return res.status(202).json({ ...job, reused });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'Could not start the Dhan historical option download.' });
  }
});

app.get('/api/admin/market-data/historical-option-imports/:id', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const user = getSessionUser(req.headers.cookie)!;
  const job = getHistoricalOptionImport(req.params.id, user.id);
  if (!job) return res.status(404).json({ error: 'Historical option import not found.' });
  if (job.status === 'queued' || job.status === 'running') setImmediate(() => { void runHistoricalOptionImport(job.id, user.id); });
  const { filePath: _filePath, ownerId: _ownerId, ...publicJob } = job;
  return res.json(publicJob);
});

resumeHistoricalOptionImports();

app.post('/api/admin/market-data/export-jobs', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = String(req.body?.symbol || '').trim().toUpperCase();
  const startDate = String(req.body?.startDate || ''); const endDate = String(req.body?.endDate || '');
  const rawTypes = Array.isArray(req.body?.optionTypes) ? req.body.optionTypes : [];
  const rawStrikes = Array.isArray(req.body?.strikeSelection) ? req.body.strikeSelection : [];
  const optionTypes = [...new Set<string>((rawTypes as unknown[]).map(value => String(value).toUpperCase()))];
  const labels = [...new Set<string>((rawStrikes as unknown[]).map(value => String(value).toUpperCase()))];
  if (!['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'].includes(symbol) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate ||
      !Number.isFinite(Date.parse(`${startDate}T00:00:00Z`)) || !Number.isFinite(Date.parse(`${endDate}T00:00:00Z`)) ||
      !optionTypes.length || optionTypes.some(type => !['CE','PE'].includes(type)) || !labels.length || labels.length > 201 ||
      labels.some(label => !/^(ATM|ATM\+(?:[1-9]\d?|100)|ATM-(?:[1-9]\d?|100))$/.test(label))) {
    return res.status(400).json({ error: 'Select an index, valid dates, one or both option sides, and strike offsets from ATM to ATM ±100.' });
  }
  const offsets = labels.map(label => label === 'ATM' ? 0 : (label.startsWith('ATM-') ? -1 : 1) * Number(label.slice(4)));
  const { job, reused } = createOrReuseActiveExportJob(getSessionUser(req.headers.cookie)!.id, { symbol, startDate, endDate, optionTypes, offsets });
  setImmediate(() => { void runSnapshotExportJob(job.id, job.ownerId); });
  return res.status(202).json({ ...job, reused });
});

app.get('/api/admin/market-data/export-jobs/:id', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const user = getSessionUser(req.headers.cookie)!;
  const job = getExportJob(req.params.id, user.id);
  if (!job) return res.status(404).json({ error: 'Export job not found.' });
  if (job.status === 'queued' || job.status === 'running') setImmediate(() => { void runSnapshotExportJob(job.id, user.id); });
  const { outputPath: _path, ...publicJob } = job;
  return res.json({ ...publicJob, failedTaskCount:['DHAN_NIFTY_OPTIONS','DHAN_INDEX_OPTIONS'].includes(String(job.params.source)) ? getDhanOptionTaskFailures(job.id).length : 0 });
});

app.post('/api/admin/market-data/export-jobs/:id/cancel', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const user = getSessionUser(req.headers.cookie)!;
  const job = getExportJob(req.params.id, user.id);
  if (!job) return res.status(404).json({ error: 'Export job not found.' });
  if (!['queued','running'].includes(job.status)) return res.status(409).json({ error: 'Only queued or running export jobs can be cancelled.' });
  updateExportJob(job.id, user.id, { status:'cancelled',phase:'Cancelled by administrator',updatedAt:Date.now(),estimatedRemainingMs:null });
  return res.json({ success:true,status:'cancelled' });
});

app.post('/api/admin/market-data/export-jobs/:id/resume', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const user = getSessionUser(req.headers.cookie)!;
  const job = getExportJob(req.params.id, user.id);
  if (!job) return res.status(404).json({ error: 'Export job not found.' });
  const canRetryPartial = job.status === 'complete' && ['DHAN_NIFTY_OPTIONS','DHAN_INDEX_OPTIONS'].includes(String(job.params.source)) && getDhanOptionTaskFailures(job.id).length > 0;
  if (job.status !== 'cancelled' && job.status !== 'failed' && !canRetryPartial) return res.status(409).json({ error: 'Only cancelled, failed, or partially failed Dhan jobs can be resumed.' });
  updateExportJob(job.id, user.id, { status:'queued',phase:'Queued to resume',updatedAt:Date.now(),error:null,estimatedRemainingMs:null });
  setImmediate(() => { void runSnapshotExportJob(job.id,user.id); });
  return res.json({ success:true,status:'queued' });
});

app.get('/api/admin/market-data/export-jobs/:id/download', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const user = getSessionUser(req.headers.cookie)!;
  const job = getExportJob(req.params.id, user.id);
  if (!job) return res.status(404).json({ error: 'Export job not found.' });
  if (job.status !== 'complete' || !job.outputPath || !fs.existsSync(job.outputPath)) return res.status(409).json({ error: 'The archive is not ready to download yet.' });
  res.setHeader('Cache-Control', 'no-store');
  updateExportJob(job.id, user.id, { status: 'downloading', phase: 'Sending archive', updatedAt: Date.now() });
  res.download(job.outputPath, `${job.params.symbol}_historical_options.zip`, error => {
    if (error) {
      updateExportJob(job.id, user.id, { status: 'complete', phase: 'Archive ready to retry', updatedAt: Date.now() });
      return;
    }
    try { fs.rmSync(job.outputPath!, { force: true }); } catch {}
    updateExportJob(job.id, user.id, { status: 'downloaded', phase: 'Downloaded', updatedAt: Date.now(), outputPath: null });
  });
});

const recoverableExportJobs=listRecoverableExportJobs();
markOrphanedDhanOptionTasks(recoverableExportJobs.map(job=>job.id));
for (const job of recoverableExportJobs) setTimeout(() => { void runSnapshotExportJob(job.id, job.ownerId); }, 0).unref();

/** Admin-only archive export. Files are partitioned by Indian financial year/month and cached server-side. */
app.get('/api/admin/market-data/export.zip', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const kind = String(req.query.kind || 'option');
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  const intervalRaw = String(req.query.interval || '1m');
  const startDate = String(req.query.startDate || '');
  const endDate = String(req.query.endDate || '');
  if (!['index', 'spot', 'option'].includes(kind) || !/^[A-Z0-9._-]{1,32}$/.test(symbol) ||
      !/^(1m|5m|15m|30m|1h|4h|1d|1w)$/.test(intervalRaw) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate) {
    return res.status(400).json({ error: 'Choose an instrument, supported interval and valid start/end dates.' });
  }
  if (!isDhanConfigured()) return res.status(503).json({ error: 'Configure and verify the platform market-data account first.' });
  const interval = normalizeTimeframe(intervalRaw);
  const baseInterval: ValidTimeframe = interval === '30m' ? '15m' : interval === '4h' ? '1h' : interval === '1w' ? '1d' : interval;
  try {
    const files: ZipEntry[] = [];
    const asCsv = (rows: unknown[][]) => Buffer.from('\uFEFF' + rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'utf8');
    const addMonthFiles = (candles: Candle[], filename: string, headers: string[], rowFor: (candle: Candle) => unknown[]) => {
      const monthGroups = new Map<string, Candle[]>();
      for (const candle of candles) {
        const monthPath = financialMonthPath(candle.time);
        const group = monthGroups.get(monthPath) || [];
        group.push(candle); monthGroups.set(monthPath, group);
      }
      for (const [monthPath, group] of monthGroups) {
        files.push({ name: `${monthPath}/${filename}.csv`, body: asCsv([headers, ...group.map(rowFor)]) });
      }
    };
    if (kind === 'option') {
      if (!['1m', '5m', '15m', '30m', '1h'].includes(interval)) {
        return res.status(400).json({ error: 'Rolling option history supports minute and hourly intervals only.' });
      }
      const spot = await fetchDhanHistoricalCandles(symbol, baseInterval, startDate, endDate);
      const priorSpot = readCachedCandles(symbol, baseInterval);
      writeCachedCandles(symbol, baseInterval, mergeAndAppendCandles(priorSpot?.candles || [], spot), priorSpot?.updateCount || 0);
      const rawSelections = Array.isArray(req.query.strikeSelection) ? req.query.strikeSelection : [req.query.strikeSelection || 'ATM'];
      const selections = [...new Set(rawSelections.map(value => String(value).toUpperCase()))];
      if (!selections.length || selections.length > 21 || selections.some(selection => !/^(ATM|ATM\+[1-9]|ATM\+10|ATM-[1-9]|ATM-10)$/.test(selection))) {
        return res.status(400).json({ error: 'Strike selection must be ATM or a supported ATM offset from 1 to 10.' });
      }
      const rawTypes = Array.isArray(req.query.optionType) ? req.query.optionType : [req.query.optionType || 'CE'];
      const optionTypes = [...new Set(rawTypes.map(value => String(value).toUpperCase()))];
      if (!optionTypes.length || optionTypes.some(type => type !== 'CE' && type !== 'PE')) return res.status(400).json({ error: 'Choose CE, PE, or both.' });
      if (selections.length * optionTypes.length > 42) return res.status(400).json({ error: 'Choose no more than 42 option side and strike combinations per archive.' });
      const expiryType = String(req.query.expiryType || 'CURRENT_WEEKLY').toUpperCase();
      if (!['CURRENT_WEEKLY', 'CURRENT_MONTHLY'].includes(expiryType)) return res.status(400).json({ error: 'Choose weekly or monthly rolling expiry.' });
      for (const selection of selections) for (const optionType of optionTypes) {
        const raw = await fetchDhanExpiredOptionCandles(symbol, {
          id: 'admin-archive-export', optionType, expiryType, strikeSelection: selection,
        }, startDate, endDate, baseInterval, tradingSessionDates(spot));
        const candles = interval === baseInterval ? raw : aggregateCandles(raw, interval);
        if (!candles.length) continue;
        addMonthFiles(candles, `${optionType}_${selection}`, ['Time','Timestamp','UnderlyingSpot','Strike','OptionType','ExpiryCycle','Open','High','Low','Close','Volume','ImpliedVolatility','OpenInterest'], c => [c.time,c.timestamp,c.underlyingSpot,c.strike,optionType,expiryType,c.open,c.high,c.low,c.close,c.volume,c.iv,c.openInterest]);
      }
    } else {
      const raw = await fetchDhanHistoricalCandles(symbol, baseInterval, startDate, endDate);
      const prior = readCachedCandles(symbol, baseInterval);
      writeCachedCandles(symbol, baseInterval, mergeAndAppendCandles(prior?.candles || [], raw), prior?.updateCount || 0);
      const candles = interval === baseInterval ? raw : aggregateCandles(raw, interval);
      if (!candles.length) return res.status(404).json({ error: 'No candles were returned for that instrument and date range.' });
      addMonthFiles(candles, kind === 'index' ? 'INDEX_OHLCV' : 'SPOT_OHLCV', ['Symbol','Time','Timestamp','Open','High','Low','Close','Volume'], c => [symbol,c.time,c.timestamp,c.open,c.high,c.low,c.close,c.volume]);
    }
    if (!files.length) return res.status(404).json({ error: 'No candles were returned for the selected instruments and date range.' });
    const archive = makeZip(files);
    const safeName = `${symbol}_${kind}_${interval}_${startDate}_${endDate}`.replace(/[^A-Z0-9_-]/gi, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(archive);
  } catch (error) {
    console.warn('Admin historical dataset export failed:', error);
    return res.status(502).json({ error: marketUserError(error, 'Could not fetch this historical dataset.') });
  }
});

/** No personal broker adapters are configured; never report a fabricated connection. */
app.post('/api/broker/test-connection', (_req: Request, res: Response) => {
  return res.status(503).json({ error: 'Personal broker connectivity is not available yet. No credentials were checked and no orders can be sent.' });
});

function isSafeBrokerCredentialRequest(req: Request): boolean {
  if (req.secure) return true;
  const host = req.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function parseDhanTokenExpiry(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [, day, month, year, hour, minute] = match;
  const parsed = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00+05:30`);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

app.get('/api/broker/connection', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to view broker connection status.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const connection = getBrokerConnectionStatus(user.id);
    const encryptionConfigured = brokerCredentialEncryptionConfigured();
    let credentialsReadable = !connection.credentialsStored;
    if (connection.credentialsStored && encryptionConfigured) {
      try { credentialsReadable = Boolean(getDhanCredentials(user.id)); }
      catch { credentialsReadable = false; }
    }
    return res.json({
      connection: { ...connection, isConnected: connection.isConnected && encryptionConfigured && credentialsReadable },
      credentialEncryptionConfigured: encryptionConfigured,
      credentialReadError: connection.credentialsStored && encryptionConfigured && !credentialsReadable,
      liveRoutingAvailable: false,
    });
  } catch (error) {
    console.error('Broker connection status read failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Broker connection status is unavailable.' });
  }
});

app.get('/api/broker/live-control', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to inspect the live order kill switch.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.json({
      ...getLiveExecutionControl(user.id),
      serverRoutingEnabled: process.env.DHAN_LIVE_ROUTING_ENABLED === 'true',
    });
  } catch {
    return res.status(500).json({ error: 'Live order control status is unavailable.' });
  }
});

/** Account-scoped live kill switch. Enabling is an explicit, password-verified action. */
app.post('/api/broker/live-control', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to change the live order kill switch.' });
  res.setHeader('Cache-Control', 'no-store');
  if (!isSafeBrokerCredentialRequest(req)) return res.status(400).json({ error: 'Live order passwords may only be sent over HTTPS or to a local development server.' });
  const halted = req.body?.halted;
  const confirmationText = typeof req.body?.confirmationText === 'string' ? req.body.confirmationText : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (typeof halted !== 'boolean') return res.status(400).json({ error: 'A boolean halted state is required.' });
  if (halted && confirmationText !== 'HALT LIVE ORDER ROUTING') {
    return res.status(400).json({ error: 'Type HALT LIVE ORDER ROUTING to activate the live kill switch.' });
  }
  if (!halted && (process.env.DHAN_LIVE_ROUTING_ENABLED !== 'true' || confirmationText !== 'ENABLE LIVE ORDER ROUTING')) {
    return res.status(409).json({ error: 'Live routing is not enabled by the server, or the enable confirmation did not match.' });
  }
  if (!halted && user.tier !== 'elite' && user.role !== 'admin') {
    return res.status(403).json({ error: 'Live routing requires the Quant Elite tier or administrator access.' });
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ error: 'Too many password attempts. Wait before trying again.' });
  try {
    if (!await verifySessionPassword(req.headers.cookie, password)) {
      return res.status(401).json({ error: 'Password verification failed; live order controls were unchanged.' });
    }
    const control = setLiveExecutionHalted(user.id, halted);
    return res.json({ ...control, serverRoutingEnabled: process.env.DHAN_LIVE_ROUTING_ENABLED === 'true' });
  } catch {
    return res.status(500).json({ error: 'Live order controls could not be persisted.' });
  }
});

/** Read-only readiness check. It never configures an IP or calls an order mutation API. */
app.get('/api/broker/order-readiness', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to inspect Dhan order prerequisites.' });
  res.setHeader('Cache-Control', 'no-store');
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) {
    return res.status(429).json({ error: 'Too many readiness checks. Wait a minute and try again.' });
  }

  const blockers: string[] = [];
  let connection: ReturnType<typeof getBrokerConnectionStatus>;
  try {
    connection = getBrokerConnectionStatus(user.id);
  } catch {
    return res.status(500).json({ error: 'Broker connection status could not be read. Live routing remains disabled.' });
  }
  if (!connection.credentialsStored) blockers.push('Connect a verified Dhan account first.');
  if (!brokerCredentialEncryptionConfigured()) blockers.push('Server-side broker credential encryption is not configured.');
  if (blockers.length) {
    return res.json({ checked: false, tokenValid: false, staticIp: null, liveRoutingAvailable: false, blockers });
  }

  try {
    const credentials = getDhanCredentials(user.id);
    if (!credentials) return res.json({ checked: false, tokenValid: false, staticIp: null, liveRoutingAvailable: false, blockers: ['Connect a verified Dhan account first.'] });
    if (credentials.tokenExpiresAt && Date.parse(credentials.tokenExpiresAt) <= Date.now()) {
      return res.json({ checked: false, tokenValid: false, staticIp: null, liveRoutingAvailable: false, blockers: ['The saved Dhan access token is expired. Connect a current token.'] });
    }

    const adapter = new DhanExecutionAdapter(credentials);
    const profile = await adapter.getProfile();
    const profileExpiry = parseDhanTokenExpiry(profile.tokenValidity);
    if (profileExpiry && Date.parse(profileExpiry) <= Date.now()) {
      return res.json({ checked: true, tokenValid: false, staticIp: null, liveRoutingAvailable: false, blockers: ['Dhan reports that the access token is expired. Connect a current token.'] });
    }
    const [configuredIps, funds, positions] = await Promise.all([adapter.getConfiguredIps(), adapter.getFundLimits(), adapter.getPositions()]);
    const staticIp = assessDhanOrderIpReadiness(process.env.DHAN_ORDER_SOURCE_IP, configuredIps);
    if (!staticIp.ready && staticIp.reason) blockers.push(staticIp.reason);
    if (funds.availableBalance <= 0) blockers.push('Dhan reports no available trading balance.');
    const dailyRisk = assessLiveDailyLoss({
      positions,
      maxDailyLossINR: getUserWorkspaceState(user.id)?.settings.maxDailyLossINR ?? 25_000,
    });
    if (!dailyRisk.verified) blockers.push(dailyRisk.reason || 'Account daily-loss status could not be verified.');
    else if (dailyRisk.enabled && dailyRisk.limitReached) blockers.push('The configured account daily-loss limit has been reached.');
    if (getLiveExecutionControl(user.id).halted) blockers.push('The account live-order kill switch is active.');
    if (process.env.DHAN_LIVE_ROUTING_ENABLED !== 'true') blockers.push('Live order routing is disabled by the server configuration.');
    if (user.tier !== 'elite' && user.role !== 'admin') blockers.push('Live order routing requires the Quant Elite tier or administrator access.');
    const liveRoutingAvailable = blockers.length === 0;
    return res.json({ checked: true, tokenValid: true, staticIp, funds, dailyRisk, liveRoutingAvailable,
      blockers, serverRoutingEnabled: process.env.DHAN_LIVE_ROUTING_ENABLED === 'true' });
  } catch (error) {
    if (error instanceof DhanExecutionApiError && error.status === 401) {
      return res.json({ checked: true, tokenValid: false, staticIp: null, liveRoutingAvailable: false, blockers: ['Dhan rejected the saved access token. Replace it with a current token.'] });
    }
    console.warn(`Dhan read-only order readiness check failed for ${user.id}.`);
    return res.status(502).json({ error: 'Dhan order prerequisites could not be verified. Live routing remains disabled.' });
  }
});

/** Read-only, account-scoped Dhan order/trade/position view for reconciliation. */
app.get('/api/broker/account-activity', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to view your broker account activity.' });
  res.setHeader('Cache-Control', 'no-store');
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) {
    return res.status(429).json({ error: 'Too many account refreshes. Wait a minute and try again.' });
  }
  let connection: ReturnType<typeof getBrokerConnectionStatus>;
  try { connection = getBrokerConnectionStatus(user.id); }
  catch { return res.status(500).json({ error: 'Broker connection status could not be read.' }); }
  if (!connection.credentialsStored) return res.status(409).json({ error: 'Connect a verified Dhan account before loading broker activity.' });
  if (!brokerCredentialEncryptionConfigured()) return res.status(503).json({ error: 'Server-side broker credential encryption is not configured.' });

  try {
    const credentials = getDhanCredentials(user.id);
    if (!credentials) return res.status(409).json({ error: 'Connect a verified Dhan account before loading broker activity.' });
    if (credentials.tokenExpiresAt && Date.parse(credentials.tokenExpiresAt) <= Date.now()) {
      return res.status(409).json({ error: 'The saved Dhan access token is expired. Connect a current token to refresh broker activity.' });
    }
    const adapter = new DhanExecutionAdapter(credentials);
    await adapter.getProfile();
    const [orders, trades, positions] = await Promise.all([adapter.getOrders(), adapter.getTrades(), adapter.getPositions()]);
    return res.json(buildDhanAccountReadModel({ orders, trades, positions }));
  } catch (error) {
    if (error instanceof DhanExecutionApiError && error.status === 401) {
      return res.status(409).json({ error: 'Dhan rejected the saved access token. Replace it with a current token.' });
    }
    console.warn(`Dhan account activity refresh failed for ${user.id}.`);
    return res.status(502).json({ error: 'Dhan orders, trades, and positions could not be refreshed.' });
  }
});

app.post('/api/broker/dhan/connection', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to connect a Dhan account.' });
  res.setHeader('Cache-Control', 'no-store');
  if (!isSafeBrokerCredentialRequest(req)) return res.status(400).json({ error: 'Broker credentials may only be sent over HTTPS or to a local development server.' });
  if (!brokerCredentialEncryptionConfigured()) return res.status(503).json({ error: 'Server-side broker credential encryption is not configured.' });
  if (authRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) return res.status(429).json({ error: 'Too many broker connection attempts. Wait before trying again.' });
  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
  const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
  if (!/^\d{5,15}$/.test(clientId) || accessToken.length < 20 || accessToken.length > 16_384 || /\s/.test(accessToken)) {
    return res.status(400).json({ error: 'Enter a valid Dhan client ID and access token.' });
  }
  try {
    const adapter = new DhanExecutionAdapter({ clientId, accessToken });
    const profile = await adapter.getProfile();
    const tokenExpiresAt = parseDhanTokenExpiry(profile.tokenValidity);
    if (!tokenExpiresAt || Date.parse(tokenExpiresAt) <= Date.now()) {
      return res.status(502).json({ error: 'Dhan did not return a valid future token expiry; the credential was not stored.' });
    }
    const connection = saveEncryptedDhanCredentials(user.id, { clientId, accessToken, tokenExpiresAt });
    return res.status(201).json({
      connection,
      message: 'Dhan access token verified and encrypted on the server. No order was sent; live routing is still disabled.',
      liveRoutingAvailable: false,
    });
  } catch (error) {
    if (error instanceof DhanExecutionApiError) return res.status(401).json({ error: error.message });
    const message = error instanceof Error ? error.message : 'Dhan connection could not be verified.';
    if (message.includes('encryption key')) return res.status(503).json({ error: message });
    console.warn(`Dhan account connection verification failed for ${user.id}.`);
    return res.status(502).json({ error: 'Dhan connection could not be verified. Check the client ID, token, and Dhan service status.' });
  }
});

app.delete('/api/broker/connection', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to disconnect the broker account.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const deleted = deleteBrokerCredentials(user.id);
    return res.json({ disconnected: deleted, connection: getBrokerConnectionStatus(user.id), liveRoutingAvailable: false });
  } catch (error) {
    console.error('Broker credential deletion failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Broker credentials could not be removed from this application.' });
  }
});

/**
 * Admin-Only: Strategy Data Interval Error Analysis Endpoint
 * Inspects Dhan-backed persistent cache coverage and anomalous bars.
 */
app.get('/api/admin/data-diagnostics', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const symbol = ((req.query.symbol as string) || 'NIFTY').toUpperCase();
  const rawInterval = (req.query.interval as string) || '1d';
  const interval = normalizeTimeframe(rawInterval);
  const range = (req.query.range as string) || '1y';
  const strategyId = (req.query.strategyId as string) || '';
  const strategyName = (req.query.strategyName as string) || `${symbol} Strategy`;
  const segment = ((req.query.segment as string) || 'FNO').toUpperCase() as 'EQUITY' | 'FNO';

  const baseInterval: ValidTimeframe =
      interval === '30m' ? '15m' :
    interval === '4h' ? '1h' :
    interval === '1w' ? '1d' : interval;

  const { clampedRange, wasClamped, maxAllowed } = clampRangeForInterval(range, baseInterval);
  const stored = readCachedCandles(symbol, baseInterval);
  const candles = stored?.candles || [];
  const expectedMinBars = Math.min(20, getExpectedBarsForRange(clampedRange, baseInterval));

  let anomalyCount = 0;
  for (const c of candles) {
    const closeRef = Math.max(1, c.close || 1);
    const wickRatio = (c.high - c.low) / closeRef;
    if (wickRatio > 0.08 || c.low > c.high) {
      anomalyCount += 1;
    }
  }

  const diagnostic = analyzeStrategyDataInterval({
    strategy: {
      id: strategyId,
      name: strategyName,
      symbol,
      segment: segment as 'EQUITY' | 'FNO',
    },
    interval,
    range,
    dataBroker: activeDataBroker,
    dhanConfigured: isDhanConfigured(),
    fyersConfigured: false,
    cacheMeta: stored
      ? {
          totalStoredBars: candles.length,
          earliestBarTime: candles[0]?.time,
          latestBarTime: candles[candles.length - 1]?.time,
          hasWickAnomaly: anomalyCount > 0,
        }
      : null,
  });

  res.json({
    symbol,
    interval,
    baseInterval,
    range,
    clampedRange,
    activeDataBroker,
    diagnostic,
    cacheMeta: stored
      ? {
          fileName: `${symbol}_${baseInterval}.json`,
          totalStoredBars: candles.length,
          earliestBarTime: candles[0]?.time || 'N/A',
          latestBarTime: candles[candles.length - 1]?.time || 'N/A',
        }
      : null,
    timestamp: new Date().toISOString(),
  });
});

/**
 * Live Broker Execution Dispatch (Buy-First Sequenced + Condition Validated)
 */
app.get('/api/broker/live-intents', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to view live order intents.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const parsedLimit = Number(req.query.limit ?? 100);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
      return res.status(400).json({ error: 'Limit must be a whole number from 1 to 500.' });
    }
    return res.json({ intents: listLiveOrderIntents(user.id, parsedLimit) });
  } catch (error) {
    console.error('Live order intent read failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Live order intents are unavailable.' });
  }
});

app.get('/api/broker/live-intents/:intentId/events', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to view live order history.' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.json({ events: listLiveOrderEvents(user.id, req.params.intentId) });
  } catch (error) {
    console.error('Live order event read failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Live order history is unavailable.' });
  }
});

/** Read-only broker reconciliation for an ambiguous prior placement; never submits or retries an order. */
app.post('/api/broker/live-intents/:intentId/reconcile', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to reconcile a broker order.' });
  res.setHeader('Cache-Control', 'no-store');
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) {
    return res.status(429).json({ error: 'Too many reconciliation checks. Wait a minute and try again.' });
  }
  if (!brokerCredentialEncryptionConfigured()) return res.status(503).json({ error: 'Server-side broker credential encryption is not configured.' });
  try {
    const credentials = getDhanCredentials(user.id);
    if (!credentials) return res.status(409).json({ error: 'Connect a verified Dhan account before reconciling an order.' });
    if (credentials.tokenExpiresAt && Date.parse(credentials.tokenExpiresAt) <= Date.now()) {
      return res.status(409).json({ error: 'The saved Dhan account token is expired. Reconnect before reconciling.' });
    }
    const adapter = new DhanExecutionAdapter(credentials);
    await adapter.getProfile();
    const intent = await reconcileUnknownLiveOrderIntent({ userId: user.id, intentId: req.params.intentId,
      expectedClientId: credentials.clientId, adapter });
    return res.json({ intent, message: intent.status === 'UNKNOWN'
      ? 'Dhan has not returned a matching order record yet. The intent remains UNKNOWN; no placement was retried.'
      : `Dhan order lookup finished. Current intent status: ${intent.status}. No placement was retried.` });
  } catch (error) {
    if (error instanceof DhanExecutionApiError && error.status === 401) {
      return res.status(409).json({ error: 'Dhan rejected the saved access token. Replace it before reconciliation.' });
    }
    if (error instanceof Error && /not found for this account|Only an unresolved/.test(error.message)) {
      return res.status(409).json({ error: error.message });
    }
    console.warn(`Dhan order reconciliation failed for ${user.id}.`);
    return res.status(502).json({ error: 'Dhan order status could not be reconciled. No order was placed.' });
  }
});

type RawDhanOptionChain = Awaited<ReturnType<typeof fetchDhanOptionChain>>;
type TimestampedDhanOptionChain = Pick<RawDhanOptionChain, 'symbol' | 'expiry' | 'underlyingPrice'> & {
  quotes: Array<RawDhanOptionChain['quotes'][number] & { feedReceivedAt?: string; lastTradeAt?: string | null }>;
  updatedAt: string;
  receivedAt: string;
  timestampQuality: 'STREAM_PACKET_RECEIVED';
};
let timestampedOptionFeedQueue: Promise<void> = Promise.resolve();

/** Refresh option-chain prices from Dhan's timestamped stream; REST remains the contract/Greek source. */
async function fetchTimestampedOptionChains(
  chains: RawDhanOptionChain[],
  contracts: Awaited<ReturnType<typeof getDhanOptionContracts>>,
): Promise<TimestampedDhanOptionChain[]> {
  if (!chains.length) return [];
  const credentials = getDhanMarketFeedCredentials();
  if (!credentials) throw new Error('Dhan market-feed credentials are unavailable.');

  let release!: () => void;
  const turn = new Promise<void>((resolve) => { release = resolve; });
  const previous = timestampedOptionFeedQueue;
  timestampedOptionFeedQueue = turn;
  await previous;
  try {
    return await fetchTimestampedDhanOptionChains({ chains, contracts, credentials, timeoutMs: 5_000 });
  } finally {
    release();
  }
}

/** Reprice the exact preview contracts from a fresh timestamped feed and rerun account-level margin. */
async function recheckLiveStrategyMargin(
  symbol: string,
  intents: ReturnType<typeof listLiveOrderIntentGroup>,
  adapter: DhanExecutionAdapter,
): Promise<{ totalMargin: number; currency: string }> {
  const contracts = await getDhanOptionContracts(symbol);
  const contractByIntent = intents.map((intent) => {
    const contract = contracts.find((item) => item.securityId === intent.request.securityId &&
      item.underlying.toUpperCase() === symbol.toUpperCase() && item.exchangeSegment === intent.request.exchangeSegment);
    if (!contract) throw new Error('A preview contract is no longer present in the current Dhan contract master. Create a fresh preview.');
    return contract;
  });
  const contractsByExpiry = new Map<string, typeof contracts>();
  for (const contract of contractByIntent) {
    const existing = contractsByExpiry.get(contract.expiryDate) || [];
    existing.push(contract);
    contractsByExpiry.set(contract.expiryDate, existing);
  }
  const rawChains = await Promise.all([...contractsByExpiry].map(async ([expiry, expiryContracts]) => {
    const raw = await fetchDhanOptionChain(symbol, expiry);
    const selectedIds = new Set(expiryContracts.map((contract) => contract.securityId));
    return { ...raw, quotes: raw.quotes.filter((quote) => selectedIds.has(quote.securityId)) };
  }));
  const timestamped = new Map((await fetchTimestampedOptionChains(rawChains, contracts)).map((chain) => [chain.expiry, chain]));
  const scripts = intents.map((intent, index) => {
    const contract = contractByIntent[index];
    const quote = timestamped.get(contract.expiryDate)?.quotes.find((item) => item.securityId === contract.securityId);
    if (!quote) throw new Error('A fresh timestamped quote is unavailable for a preview contract. Create a new preview.');
    const price = indicativeOptionExecutionPrice({ action: intent.request.transactionType, bid: quote.bid, ask: quote.ask });
    return {
      exchangeSegment: contract.exchangeSegment as DhanExchangeSegment,
      transactionType: intent.request.transactionType,
      quantity: intent.request.quantity,
      productType: intent.request.productType,
      securityId: contract.securityId,
      price,
    };
  });
  const margin = await adapter.calculateMultiOrderMargin(scripts);
  return { totalMargin: margin.totalMargin, currency: margin.currency };
}

/** Build account-owned, short-lived F&O order previews from saved strategy legs. This route never submits orders. */
app.post('/api/broker/live-preview', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ error: 'Sign in to preview a saved strategy.' });
  if (user.tier !== 'elite' && user.role !== 'admin') return res.status(403).json({ error: 'Live F&O previews require the Quant Elite tier or administrator access.' });
  res.setHeader('Cache-Control', 'no-store');
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) {
    return res.status(429).json({ error: 'Too many live preview requests. Wait before trying again.' });
  }
  const strategyId = typeof req.body?.strategyId === 'string' ? req.body.strategyId : '';
  const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(strategyId) || !/^[A-Za-z0-9_-]{12,80}$/.test(idempotencyKey)) {
    return res.status(400).json({ error: 'A saved strategy ID and valid preview request key are required.' });
  }
  try {
    if (!brokerCredentialEncryptionConfigured()) return res.status(503).json({ error: 'Server-side broker credential encryption is not configured.' });
    const brokerCredentials = getDhanCredentials(user.id);
    if (!brokerCredentials) return res.status(409).json({ error: 'Connect a verified Dhan account before creating a live order preview.' });
    if (brokerCredentials.tokenExpiresAt && Date.parse(brokerCredentials.tokenExpiresAt) <= Date.now()) {
      return res.status(409).json({ error: 'The saved Dhan account token is expired. Reconnect before creating an order preview.' });
    }
    const brokerAdapter = new DhanExecutionAdapter(brokerCredentials);
    const workspace = getUserWorkspaceState(user.id);
    const strategy = workspace?.strategies.find((item) => item.id === strategyId);
    if (!strategy) return res.status(404).json({ error: 'Saved strategy was not found in this account.' });
    if (strategy.segment !== 'FNO' || !strategy.multiLegs?.length || strategy.multiLegs.length > 6) {
      return res.status(422).json({ error: 'Preview requires a saved F&O strategy with one to six option legs.' });
    }
    if (strategy.productType === 'CNC') {
      return res.status(422).json({ error: 'Cash delivery product is not supported for an F&O order preview.' });
    }
    const contracts = await getDhanOptionContracts(strategy.symbol);
    const sessionDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const chains = new Map<string, Awaited<ReturnType<typeof fetchDhanOptionChain>>>();
    const resolved: PaperResolvedOptionContract[] = [];
    for (const leg of orderLegsBuyFirst(strategy.multiLegs)) {
      if (leg.optionType === 'FUT') throw new Error(`Futures preview is unavailable for leg ${leg.id}.`);
      const cycle = leg.expiryType.includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
      const step = leg.expiryType.startsWith('NEXT_') ? 1 : 0;
      const expiry = expiryForSession(sessionDate, cycle, contracts.filter((contract) => contract.expiryFlag === (cycle === 'WEEKLY' ? 'W' : 'M')), step,strategy.symbol);
      if (!expiry) throw new Error(`No current ${cycle.toLowerCase()} expiry is available for leg ${leg.id}.`);
      let chain = chains.get(expiry);
      if (!chain) {
        chain = await fetchDhanOptionChain(strategy.symbol, expiry);
        chains.set(expiry, chain);
      }
    }
    const timestampedChains = new Map((await fetchTimestampedOptionChains([...chains.values()], contracts))
      .map((chain) => [chain.expiry, chain]));
    for (const leg of orderLegsBuyFirst(strategy.multiLegs)) {
      if (leg.optionType === 'FUT') throw new Error(`Futures preview is unavailable for leg ${leg.id}.`);
      const cycle = leg.expiryType.includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
      const step = leg.expiryType.startsWith('NEXT_') ? 1 : 0;
      const expiry = expiryForSession(sessionDate, cycle, contracts.filter((contract) => contract.expiryFlag === (cycle === 'WEEKLY' ? 'W' : 'M')), step,strategy.symbol);
      if (!expiry) throw new Error(`No current ${cycle.toLowerCase()} expiry is available for leg ${leg.id}.`);
      const chain = timestampedChains.get(expiry);
      if (!chain) throw new Error(`No timestamped option-chain snapshot is available for leg ${leg.id}.`);
      const quotes: PaperOptionQuote[] = chain.quotes.map((quote) => ({
        strike: quote.strike, optionType: quote.optionType, securityId: quote.securityId,
        lastPrice: quote.lastPrice, bid: quote.bid, ask: quote.ask, delta: quote.delta,
      }));
      resolved.push(resolvePaperOptionLeg({
        symbol: strategy.symbol, leg, sessionDate, spot: chain.underlyingPrice, contracts,
        chainExpiry: chain.expiry, quotes, quoteUpdatedAt: chain.updatedAt,
      }));
    }
    const quantityOverLimit = resolved.find((leg) => leg.quantity > brokerAdapter.maxOrderQuantity);
    if (quantityOverLimit) {
      throw new Error(`Leg ${quantityOverLimit.legId} quantity ${quantityOverLimit.quantity} exceeds the configured per-order maximum of ${brokerAdapter.maxOrderQuantity}. Reduce its lot count before creating a live preview.`);
    }
    const productType = strategy.productType === 'MIS' ? 'INTRADAY' : 'MARGIN';
    const indicativePrices = resolved.map((leg) => indicativeOptionExecutionPrice(leg));
    const [funds, brokerMargin, positions, configuredIps] = await Promise.all([
      brokerAdapter.getFundLimits(),
      brokerAdapter.calculateMultiOrderMargin(resolved.map((leg, index) => ({
        exchangeSegment: leg.exchangeSegment as DhanExchangeSegment,
        transactionType: leg.action,
        quantity: leg.quantity,
        productType,
        securityId: leg.securityId,
        price: indicativePrices[index],
      }))),
      brokerAdapter.getPositions(),
      brokerAdapter.getConfiguredIps(),
    ]);
    const dailyRisk = assessLiveDailyLoss({
      positions,
      maxDailyLossINR: workspace?.settings.maxDailyLossINR ?? 25_000,
    });
    const marginPreview = {
      requiredMargin: brokerMargin.totalMargin,
      availableBalance: funds.availableBalance,
      spanMargin: brokerMargin.spanMargin,
      exposureMargin: brokerMargin.exposureMargin,
      hedgeBenefit: brokerMargin.hedgeBenefit,
      currency: brokerMargin.currency,
      sufficient: funds.availableBalance >= brokerMargin.totalMargin,
      shortfall: Math.max(0, Number((brokerMargin.totalMargin - funds.availableBalance).toFixed(2))),
      positionsIncluded: true,
      openOrdersIncluded: true,
      calculatedAt: new Date().toISOString(),
    };
    const staticIp = assessDhanOrderIpReadiness(process.env.DHAN_ORDER_SOURCE_IP, configuredIps);
    const groupId = `lopg_${createHash('sha256').update(`${user.id}:${strategy.id}:${idempotencyKey}`).digest('hex').slice(0, 32)}`;
    const batch = createLiveOrderPreviewGroup({
      userId: user.id, strategyId: strategy.id, groupId,
      orders: resolved.map((leg) => ({
        idempotencyKey: `${idempotencyKey}_${createHash('sha256').update(leg.legId).digest('hex').slice(0, 12)}`,
        request: {
          transactionType: leg.action, exchangeSegment: leg.exchangeSegment as DhanExchangeSegment,
          productType, orderType: 'MARKET', validity: 'DAY', securityId: leg.securityId, quantity: leg.quantity,
        },
      })),
    });
    const previews = batch.previews.map((created, index) => {
      const leg = resolved[index];
      const selectedFeedQuote = timestampedChains.get(leg.expiryDate)?.quotes.find((quote) => quote.securityId === leg.securityId);
      return {
        intent: { id: created.intent.id, status: created.intent.status, expiresAt: created.intent.expiresAt },
        previewHash: created.previewHash, created: created.created,
        leg: { id: leg.legId, symbol: leg.symbol, expiry: leg.expiryDate, optionType: leg.optionType,
          strike: leg.strike, action: leg.action, quantity: leg.quantity, quotePrice: leg.quotePrice,
          bid: leg.bid, ask: leg.ask, indicativeExecutionPrice: indicativePrices[index], quoteReceivedAt: selectedFeedQuote?.feedReceivedAt || leg.quoteUpdatedAt,
          lastTradeAt: selectedFeedQuote?.lastTradeAt || null, lastTradeTimestampAvailable: Boolean(selectedFeedQuote?.lastTradeAt) },
      };
    });
    const executionBlockers: string[] = [];
    if (process.env.DHAN_LIVE_ROUTING_ENABLED !== 'true') executionBlockers.push('Live order routing is disabled by the server configuration.');
    if (getLiveExecutionControl(user.id).halted) executionBlockers.push('Enable live routing for this account after reviewing its kill-switch control.');
    if (!staticIp.ready && staticIp.reason) executionBlockers.push(staticIp.reason);
    if (!marginPreview.sufficient) executionBlockers.push('Dhan available balance is below the current-session multi-leg margin estimate.');
    if (!dailyRisk.verified) executionBlockers.push(dailyRisk.reason || 'Daily-loss status could not be verified.');
    else if (dailyRisk.enabled && dailyRisk.limitReached) executionBlockers.push('The configured account daily-loss limit has been reached.');
    return res.status(200).json({ strategyId: strategy.id, strategyName: strategy.name, groupId: batch.groupId, previews, margin: marginPreview, expiresInSeconds: 120,
      dailyRisk,
      executionEligible: executionBlockers.length === 0,
      executionBlockers,
      staticIp,
      message: `Preview only. LTP and top bid/ask come from a Dhan timestamped full-feed packet; option Greeks and contract identity come from the current option-chain response and contract master. Dhan calculated current-session margin including this proposed strategy basket, existing positions, and open orders. BUY estimates use ask and SELL estimates use bid. ${executionBlockers.length ? 'Review the blockers before dispatch.' : 'A separate password and typed confirmation are required before dispatch.'} No broker order was submitted.` });
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Could not create a safe live order preview.' });
  }
});

app.post('/api/broker/live-deploy', async (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ success: false, error: 'Sign in to dispatch a confirmed strategy preview.' });
  if (user.tier !== 'elite' && user.role !== 'admin') return res.status(403).json({ success: false, error: 'Live order dispatch requires the Quant Elite tier or administrator access.' });
  res.setHeader('Cache-Control', 'no-store');
  if (!isSafeBrokerCredentialRequest(req)) return res.status(400).json({ success: false, error: 'Live order passwords may only be sent over HTTPS or to a local development server.' });
  if (process.env.DHAN_LIVE_ROUTING_ENABLED !== 'true') {
    return res.status(503).json({ success: false, error: 'Live order routing is disabled by server configuration.' });
  }
  if (expensiveApiRateLimited(req.ip || req.socket.remoteAddress || 'unknown')) {
    return res.status(429).json({ success: false, error: 'Too many live dispatch requests. Wait before trying again.' });
  }
  const groupId = typeof req.body?.groupId === 'string' ? req.body.groupId : '';
  const previews = req.body?.previews;
  const confirmationText = typeof req.body?.confirmationText === 'string' ? req.body.confirmationText : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^lopg_[a-f0-9]{32}$/.test(groupId) || !Array.isArray(previews) || previews.length < 1 || previews.length > 6 ||
      previews.some((item: any) => !item || typeof item.intentId !== 'string' || typeof item.previewHash !== 'string')) {
    return res.status(400).json({ success: false, error: 'A complete strategy preview group is required.' });
  }
  if (new Set(previews.map((item: any) => item.intentId)).size !== previews.length) {
    return res.status(400).json({ success: false, error: 'Duplicate strategy preview legs were supplied.' });
  }
  if (confirmationText !== 'PLACE THIS LIVE STRATEGY') {
    return res.status(400).json({ success: false, error: 'Type PLACE THIS LIVE STRATEGY to confirm the reviewed preview.' });
  }
  if (getLiveExecutionControl(user.id).halted) {
    return res.status(409).json({ success: false, error: 'The live order kill switch is active for this account.' });
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ success: false, error: 'Too many password attempts. Wait before trying again.' });
  if (!await verifySessionPassword(req.headers.cookie, password)) {
    return res.status(401).json({ success: false, error: 'Password verification failed; no order was submitted.' });
  }
  if (!brokerCredentialEncryptionConfigured()) {
    return res.status(503).json({ success: false, error: 'Server-side broker credential encryption is not configured.' });
  }

  try {
    const credentials = getDhanCredentials(user.id);
    if (!credentials) return res.status(409).json({ success: false, error: 'Connect a verified Dhan account before dispatch.' });
    if (credentials.tokenExpiresAt && Date.parse(credentials.tokenExpiresAt) <= Date.now()) {
      return res.status(409).json({ success: false, error: 'The saved Dhan token is expired. No order was submitted.' });
    }
    const adapter = new DhanExecutionAdapter(credentials);
    const profile = await adapter.getProfile();
    const profileExpiry = parseDhanTokenExpiry(profile.tokenValidity);
    if (profileExpiry && Date.parse(profileExpiry) <= Date.now()) {
      return res.status(409).json({ success: false, error: 'Dhan reports that the access token is expired. No order was submitted.' });
    }
    const orderedIntentIds = previews.map((item: { intentId: string }) => item.intentId);
    let group = listLiveOrderIntentGroup(user.id, groupId);
    if (group.length !== orderedIntentIds.length || group.some((intent, index) =>
      intent.id !== orderedIntentIds[index] || intent.groupOrder !== index)) {
      return res.status(409).json({ success: false, error: 'The complete strategy preview group or its saved leg order changed.' });
    }
    const suppliedPreviewHashes = new Map(previews.map((item: { intentId: string; previewHash: string }) => [item.intentId, item.previewHash]));
    if (group.some((intent) => suppliedPreviewHashes.get(intent.id) !== createHash('sha256')
      .update(`${user.id}:${intent.strategyId}:${intent.idempotencyKey}:${intent.requestHash}`).digest('hex'))) {
      return res.status(409).json({ success: false, error: 'A strategy preview hash changed. Review a fresh preview before continuing.' });
    }
    const isNewPreviewGroup = group.every((intent) => intent.status === 'PREVIEW');
    if (isNewPreviewGroup && group.some((intent) => intent.expiresAt <= Date.now())) {
      return res.status(409).json({ success: false, error: 'The preview expired. Create and review a fresh preview.' });
    }
    if (!isNewPreviewGroup && group.some((intent) => !['CONFIRMED', 'TRADED', 'DISPATCHING', 'UNKNOWN', 'PENDING', 'PART_TRADED'].includes(intent.status))) {
      return res.status(409).json({ success: false, error: 'This strategy group has a rejected, cancelled, or expired leg and cannot be resumed.' });
    }
    for (const intent of group.filter((item) => ['DISPATCHING', 'UNKNOWN', 'PENDING', 'PART_TRADED'].includes(item.status))) {
      await reconcileUnknownLiveOrderIntent({ userId: user.id, intentId: intent.id,
        expectedClientId: credentials.clientId, adapter });
    }
    group = listLiveOrderIntentGroup(user.id, groupId);
    const unresolvedIndex = group.findIndex((intent) => ['DISPATCHING', 'UNKNOWN', 'PENDING', 'PART_TRADED'].includes(intent.status));
    if (unresolvedIndex >= 0) {
      return res.status(202).json({ success: false, status: 'INCOMPLETE',
        intents: group.map((intent) => ({ id: intent.id, status: intent.status,
          request: intent.request, brokerOrderId: intent.brokerOrderId, filledQuantity: intent.filledQuantity,
          averageFillPrice: intent.averageFillPrice, errorCode: intent.errorCode, updatedAt: intent.updatedAt })),
        blockedIntentId: group[unresolvedIndex].id, remainingIntentIds: orderedIntentIds.slice(unresolvedIndex),
        message: 'Dhan has not confirmed every prior leg as fully filled. No new strategy leg was submitted; reconcile again before continuing.' });
    }
    if (group.some((intent) => intent.status === 'TRADED' && intent.filledQuantity !== intent.request.quantity)) {
      return res.status(409).json({ success: false, error: 'A broker leg is not fully filled. Review broker activity and manage the partial position before continuing.' });
    }
    if (!isNewPreviewGroup) {
      let executionStarted = false;
      for (const intent of group) {
        if (intent.status === 'TRADED' && executionStarted) {
          return res.status(409).json({ success: false, error: 'Recorded fills do not follow the stored strategy leg order; manual account review is required.' });
        }
        if (intent.status === 'CONFIRMED') executionStarted = true;
        else if (intent.status !== 'TRADED') {
          return res.status(409).json({ success: false, error: 'The strategy group is not in a resumable state.' });
        }
      }
    }
    if (group.every((intent) => intent.status === 'TRADED')) {
      return res.json({ success: true, status: 'COMPLETED',
        intents: group.map((intent) => ({ id: intent.id, status: intent.status, request: intent.request,
          brokerOrderId: intent.brokerOrderId, filledQuantity: intent.filledQuantity,
          averageFillPrice: intent.averageFillPrice, errorCode: intent.errorCode, updatedAt: intent.updatedAt })),
        remainingIntentIds: [], message: 'Every strategy leg was already confirmed fully filled. No duplicate orders were submitted.' });
    }
    const strategy = getUserWorkspaceState(user.id)?.strategies.find((item) => item.id === group[0]?.strategyId);
    if (!strategy || strategy.segment !== 'FNO' || !strategy.multiLegs?.length) {
      return res.status(409).json({ success: false, error: 'The saved F&O strategy for this preview is no longer available.' });
    }
    const intentsForMargin = isNewPreviewGroup ? group : group.filter((intent) => intent.status === 'CONFIRMED');
    const [configuredIps, funds, positions, currentMargin] = await Promise.all([
      adapter.getConfiguredIps(), adapter.getFundLimits(), adapter.getPositions(),
      recheckLiveStrategyMargin(strategy.symbol, intentsForMargin, adapter),
    ]);
    const staticIp = assessDhanOrderIpReadiness(process.env.DHAN_ORDER_SOURCE_IP, configuredIps);
    if (!staticIp.ready) return res.status(409).json({ success: false, error: staticIp.reason || 'Dhan static-IP readiness could not be verified.' });
    if (currentMargin.currency !== 'INR' || funds.availableBalance < currentMargin.totalMargin) {
      return res.status(409).json({ success: false, error: 'Current Dhan available balance does not cover the freshly calculated strategy margin.' });
    }
    const workspace = getUserWorkspaceState(user.id);
    const dailyRisk = assessLiveDailyLoss({ positions, maxDailyLossINR: workspace?.settings.maxDailyLossINR ?? 25_000 });
    if (!dailyRisk.verified) return res.status(409).json({ success: false, error: dailyRisk.reason || 'Account daily-loss status could not be verified.' });
    if (dailyRisk.enabled && dailyRisk.limitReached) {
      return res.status(409).json({ success: false, error: 'The configured account daily-loss limit has been reached.' });
    }
    if (getLiveExecutionControl(user.id).halted) {
      return res.status(409).json({ success: false, error: 'The live order kill switch was activated before dispatch.' });
    }

    if (isNewPreviewGroup) {
      confirmLiveOrderPreviewGroup({ userId: user.id, groupId, confirmationText,
        previews: previews.map((item: { intentId: string; previewHash: string }) => ({ intentId: item.intentId, previewHash: item.previewHash })) });
    }
    const result = await dispatchConfirmedLiveOrderGroup({
      userId: user.id, groupId, orderedIntentIds, adapter,
      maxDailyLossINR: workspace?.settings.maxDailyLossINR ?? 25_000,
    });
    const statusCode = result.status === 'COMPLETED' ? 200 : result.status === 'RISK_BLOCKED' ? 409 : 202;
    return res.status(statusCode).json({
      success: result.status === 'COMPLETED', status: result.status,
      intents: result.intents.map((intent) => ({ id: intent.id, status: intent.status,
        request: intent.request, brokerOrderId: intent.brokerOrderId, filledQuantity: intent.filledQuantity,
        averageFillPrice: intent.averageFillPrice, errorCode: intent.errorCode, updatedAt: intent.updatedAt })),
      blockedIntentId: result.blockedIntentId, remainingIntentIds: result.remainingIntentIds,
      riskBlockReason: result.riskBlockReason,
      message: result.status === 'COMPLETED' ? 'Dhan reported a full fill for every strategy leg.'
        : result.status === 'RISK_BLOCKED' ? (result.riskBlockReason || 'Dispatch stopped at a safety gate.')
          : 'The strategy group is incomplete. Reconcile any pending or uncertain order before resuming; placements are never blindly retried.',
    });
  } catch (error) {
    if (error instanceof DhanExecutionApiError && error.status === 401) {
      return res.status(409).json({ success: false, error: 'Dhan rejected the saved token. No confirmed order state can be assumed.' });
    }
    if (error instanceof Error && /preview|intent|live order kill switch|confirmation|complete live strategy/i.test(error.message)) {
      return res.status(409).json({ success: false, error: error.message });
    }
    console.warn(`Dhan live dispatch did not complete for authenticated account ${user.id}.`);
    return res.status(502).json({ success: false, error: 'Live dispatch could not be confirmed. Check the account order activity and reconcile by correlation ID before any further attempt.' });
  }
});

/** Authenticated account-level paper halt; it does not dispatch broker orders. */
app.post('/api/broker/kill-switch', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ success: false, error: 'Sign in to stop server-side paper strategies.' });
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (authRateLimited(ip)) return res.status(429).json({ success: false, error: 'Too many password attempts. Wait before trying again.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  return verifySessionPassword(req.headers.cookie, password).then((valid) => {
    if (!valid) return res.status(401).json({ success: false, error: 'Password verification failed; paper strategies are unchanged.' });
    if (paperRuntimeHaltPendingUsers.has(user.id)) return res.status(409).json({ success: false, error: 'A paper-engine halt is already being processed.' });
    paperRuntimeHaltPendingUsers.add(user.id);
    try {
      const current = getPaperTradingState(user.id);
      const workspace = getUserWorkspaceState(user.id);
      const now = Date.now();
      const freshQuotes = Date.now() - lastQuotesFetchTime <= 5_000 ? cachedQuotes : [];
      const quotes = new Map(freshQuotes.map((quote) => [quote.symbol.toUpperCase(), quote.lastPrice]));
      const result = applyPaperKillSwitch({
        bots: current?.bots || [],
        tradeHistory: current?.tradeHistory || [],
        strategies: workspace?.strategies || [],
        quotes,
        now,
        assumptions: paperExecutionAssumptions(workspace),
      });
      const state = savePaperTradingStateAndHalt(user.id, result.bots, result.tradeHistory);
      return res.json({
        success: true, engineHalted: true, brokerDisconnected: false, brokerOrdersSent: false,
        stoppedCount: result.stoppedCount,
        squaredOffCount: result.squaredOffCount,
        positionsAwaitingQuote: result.positionsAwaitingQuote,
        positionsUnsupportedForExit: result.positionsUnsupportedForExit,
        state,
        message: result.positionsAwaitingQuote || result.positionsUnsupportedForExit
          ? 'New paper entries are halted. Positions without a fresh equity quote remain paused under exit monitoring; positions without supported exit pricing remain paused for review.'
          : 'Paper strategy entries are halted. No broker orders were sent.',
      });
    } catch (error) {
      console.error('Paper kill switch failed:', error instanceof Error ? error.message : 'unknown error');
      return res.status(500).json({ success: false, error: 'The paper kill switch could not persist its halted state.' });
    } finally {
      paperRuntimeHaltPendingUsers.delete(user.id);
    }
  }).catch(() => res.status(500).json({ success: false, error: 'The paper kill switch could not verify the account session.' }));
});

app.post('/api/paper/resume', (req: Request, res: Response) => {
  const user = getSessionUser(req.headers.cookie);
  if (!user) return res.status(401).json({ success: false, error: 'Sign in to reset the paper engine.' });
  try {
    const updatedAt = setPaperEngineHalted(user.id, false);
    return res.json({ success: true, updatedAt, state: getPaperTradingState(user.id) });
  } catch (error) {
    console.error('Paper engine reset failed:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ success: false, error: 'The paper engine could not be reset.' });
  }
});

const paperQuoteCandleBuilder = new PaperQuoteCandleBuilder();
const paperRuntimeHaltPendingUsers = new Set<string>();
let paperWorkerRunning = false;

function paperMarketMinute(now: Date): { weekday: string; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { weekday: values.weekday, minute: Number(values.hour) * 60 + Number(values.minute) };
}

function pausePaperBotForRuntimeIssue(bot: PaperBot, message: string) {
  const line = `PAUSED · ${message}`;
  if (bot.status === 'paused' && (bot.orderSequenceLog || []).includes(line)) return bot;
  return {
    ...bot,
    status: 'paused' as const,
    runtimeUpdatedAt: Date.now(),
    orderSequenceLog: (bot.orderSequenceLog || []).includes(line)
      ? bot.orderSequenceLog
      : [...(bot.orderSequenceLog || []), line].slice(-40),
  };
}

function paperExecutionAssumptions(workspace: ReturnType<typeof getUserWorkspaceState>) {
  return {
    slippagePercent: workspace?.settings.defaultSlippagePercent ?? 0.05,
    bidAskSpreadPercent: workspace?.settings.defaultBidAskSpreadPercent ?? 0,
    brokeragePerOrder: workspace?.settings.defaultBrokeragePerOrder ?? 20,
  };
}

function enforcePaperDailyLossLimit(input: {
  userId: string;
  state: { bots: PaperBot[]; tradeHistory: ExecutedTrade[]; changed: boolean };
  workspace: ReturnType<typeof getUserWorkspaceState>;
  quotes: Map<string, number>;
}): boolean {
  const limit = input.workspace?.settings.maxDailyLossINR ?? 25_000;
  const result = applyPaperDailyLossLimit({
    bots: input.state.bots,
    tradeHistory: input.state.tradeHistory,
    strategies: input.workspace?.strategies || [],
    quotes: input.quotes,
    now: Date.now(),
    limitINR: limit,
    assumptions: paperExecutionAssumptions(input.workspace),
  });
  if (result.changed) {
    input.state.bots = result.bots;
    input.state.tradeHistory = result.tradeHistory;
    input.state.changed = true;
    console.warn(`Paper daily-loss limit paused account ${input.userId}; no broker orders were sent.`);
  }
  return result.breached;
}

async function runPaperTradingRuntimeTick(): Promise<void> {
  if (paperWorkerRunning) return;
  paperWorkerRunning = true;
  try {
    const owners = listPaperTradingStates();
    const monitoredBots = owners.flatMap(({ userId, state }) => state.bots
      .filter((bot) => ((bot.status === 'active' && !state.engineHalted) ||
        (bot.status === 'paused' && (bot.activePosition || Boolean(bot.activeOptionPositions?.length)))) &&
        bot.executionMode === 'PAPER' && (bot.segment === 'EQUITY' || bot.segment === 'FNO'))
      .map((bot) => ({ userId, bot })));
    if (!monitoredBots.length) return;

    const marketTime = paperMarketMinute(new Date());
    if (marketTime.weekday === 'Sat' || marketTime.weekday === 'Sun' || marketTime.minute < 555 || marketTime.minute > 930) return;

    const statesToSave = new Map(owners.map((owner) => [owner.userId, {
      bots: owner.state.bots,
      tradeHistory: owner.state.tradeHistory,
      changed: false,
    }]));

    if (!isDhanConfigured()) {
      for (const { userId, bot } of monitoredBots) {
        if (paperRuntimeHaltPendingUsers.has(userId)) continue;
        const state = statesToSave.get(userId)!;
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, 'Dhan market data is unavailable; resume after restoring the data feed.')
          : item);
        if (next.some((item, index) => item !== state.bots[index])) {
          state.bots = next;
          state.changed = true;
        }
      }
      for (const [userId, state] of statesToSave) if (state.changed) savePaperTradingState(userId, state.bots, state.tradeHistory);
      return;
    }

    let quotes: Awaited<ReturnType<typeof fetchDhanQuotes>>;
    try {
      quotes = await refreshCachedDhanQuotes(5_000);
      if (Date.now() - lastQuotesFetchTime > 5_000) throw new Error('Dhan quote cache is stale; paper trading was paused for safety.');
    } catch {
      for (const { userId, bot } of monitoredBots) {
        if (paperRuntimeHaltPendingUsers.has(userId)) continue;
        const state = statesToSave.get(userId)!;
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, 'Dhan quote refresh failed; resume after verifying market data.')
          : item);
        if (next.some((item, index) => item !== state.bots[index])) {
          state.bots = next;
          state.changed = true;
        }
      }
      for (const [userId, state] of statesToSave) if (state.changed) savePaperTradingState(userId, state.bots, state.tradeHistory);
      return;
    }
    const quoteBySymbol = new Map(quotes.map((quote) => [quote.symbol.toUpperCase(), quote]));
    const quotePrices = new Map(quotes.map((quote) => [quote.symbol.toUpperCase(), quote.lastPrice]));
    const workspaces = new Map(owners.map(({ userId }) => [userId, getUserWorkspaceState(userId)]));
    const riskLimitedUsers = new Set<string>();
    for (const [userId, state] of statesToSave) {
      if (paperRuntimeHaltPendingUsers.has(userId)) continue;
      if (enforcePaperDailyLossLimit({ userId, state, workspace: workspaces.get(userId) || null, quotes: quotePrices })) {
        riskLimitedUsers.add(userId);
      }
    }

    const samplesBySymbol = new Map<string, ReturnType<typeof readPaperRuntimeCandles>>();
    const optionContractsBySymbol = new Map<string, Awaited<ReturnType<typeof getDhanOptionContracts>>>();
    const optionChainsByKey = new Map<string, Awaited<ReturnType<typeof fetchDhanOptionChain>>>();
    const timestampedOptionChainsByKey = new Map<string, TimestampedDhanOptionChain>();
    for (const { userId, bot } of monitoredBots) {
      if (riskLimitedUsers.has(userId) || paperRuntimeHaltPendingUsers.has(userId)) continue;
      const state = statesToSave.get(userId)!;
      const workspace = workspaces.get(userId) || null;
      const strategy = workspace?.strategies.find((item) => item.id === bot.strategyId);
      if (!strategy) {
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, 'the stored strategy is missing from this account workspace.')
          : item);
        if (next.some((item, index) => item !== state.bots[index])) { state.bots = next; state.changed = true; }
        continue;
      }
      if (!['1m', '5m', '15m'].includes(strategy.timeframe)) {
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, `the ${strategy.timeframe} paper timeframe is not supported by sampled quote execution.`)
          : item);
        if (next.some((item, index) => item !== state.bots[index])) { state.bots = next; state.changed = true; }
        continue;
      }

      const quote = quoteBySymbol.get(bot.symbol.toUpperCase());
      if (!quote || !Number.isFinite(quote.lastPrice) || quote.lastPrice <= 0) {
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, `no verified Dhan quote is available for ${bot.symbol}.`)
          : item);
        if (next.some((item, index) => item !== state.bots[index])) { state.bots = next; state.changed = true; }
        continue;
      }

      const closedMinute = paperQuoteCandleBuilder.addSample({ symbol: bot.symbol, price: quote.lastPrice, timestamp: Date.now() });
      if (closedMinute) {
        const closedAt = paperMarketMinute(new Date(closedMinute.timestamp));
        if (closedAt.weekday !== 'Sat' && closedAt.weekday !== 'Sun' && closedAt.minute >= 555 && closedAt.minute < 930) {
          savePaperRuntimeCandle(closedMinute.symbol, closedMinute);
        }
      }
      let sampledMinutes = samplesBySymbol.get(bot.symbol.toUpperCase());
      if (!sampledMinutes) {
        sampledMinutes = readPaperRuntimeCandles(bot.symbol, 10_000);
        samplesBySymbol.set(bot.symbol.toUpperCase(), sampledMinutes);
      }
      const timeframe = strategy.timeframe as '1m' | '5m' | '15m';
      const sampledCandles = aggregateCompletePaperCandles(sampledMinutes, timeframe);
      const historicalInterval = timeframe.toLowerCase();
      const historicalCandles = readCachedCandles(bot.symbol, historicalInterval)?.candles || [];
      try {
        let optionMarket: { spot: number; contracts: Awaited<ReturnType<typeof getDhanOptionContracts>>; chains: Array<{ expiry: string; quotes: Awaited<ReturnType<typeof fetchDhanOptionChain>>['quotes']; updatedAt: string }>; now: number } | undefined;
        if (strategy.segment === 'FNO') {
          const symbol = strategy.symbol.trim().toUpperCase();
          let contracts = optionContractsBySymbol.get(symbol);
          if (!contracts) {
            contracts = await getDhanOptionContracts(symbol);
            optionContractsBySymbol.set(symbol, contracts);
          }
          const sessionDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
          const expiries = new Set<string>();
          for (const leg of strategy.multiLegs || []) {
            const cycle = leg.expiryType.includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
            const step = leg.expiryType.startsWith('NEXT_') ? 1 : 0;
            const expiry = expiryForSession(sessionDate, cycle, contracts, step,symbol);
            if (!expiry) throw new Error(`No current ${cycle.toLowerCase()} expiry contract is available for option leg ${leg.id}.`);
            expiries.add(expiry);
          }
          for (const position of bot.activeOptionPositions || []) expiries.add(position.expiryDate);
          const rawChains: Awaited<ReturnType<typeof fetchDhanOptionChain>>[] = [];
          for (const expiry of expiries) {
            const key = `${symbol}|${expiry}`;
            let chain = optionChainsByKey.get(key);
            if (!chain || Date.now() - Date.parse(chain.updatedAt) > 10_000) {
              chain = await fetchDhanOptionChain(symbol, expiry);
              optionChainsByKey.set(key, chain);
            }
            rawChains.push(chain);
          }
          if (!rawChains.length) throw new Error('F&O paper strategy has no resolvable option expiry.');
          const staleChains = rawChains.filter((chain) => {
            const cached = timestampedOptionChainsByKey.get(`${symbol}|${chain.expiry}`);
            return !cached || Date.now() - Date.parse(cached.updatedAt) > 5_000;
          });
          if (staleChains.length) {
            for (const timestamped of await fetchTimestampedOptionChains(staleChains, contracts)) {
              timestampedOptionChainsByKey.set(`${symbol}|${timestamped.expiry}`, timestamped);
            }
          }
          const timestampedChains = rawChains.map((chain) => timestampedOptionChainsByKey.get(`${symbol}|${chain.expiry}`))
            .filter((chain): chain is TimestampedDhanOptionChain => Boolean(chain));
          if (timestampedChains.length !== rawChains.length) throw new Error('The timestamped option-feed snapshot is incomplete.');
          optionMarket = { spot: quote.lastPrice, contracts, chains: timestampedChains, now: Date.now() };
        }
        const result = advancePaperBotOnSampleCandles({
          bot,
          strategy,
          historicalCandles,
          sampledCandles,
          assumptions: paperExecutionAssumptions(workspace),
          ...(optionMarket ? { optionMarket } : {}),
        });
        if (result.processedCandles > 0 || result.trades.length > 0 || Boolean(result.bot.activeOptionPositions?.length) ||
            result.bot.status !== bot.status || result.bot.orderSequenceLog !== bot.orderSequenceLog) {
          state.bots = state.bots.map((item) => item.id === bot.id ? result.bot : item);
          state.tradeHistory = [...state.tradeHistory, ...result.trades].slice(-5000);
          state.changed = true;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'paper strategy configuration is invalid.';
        const next = state.bots.map((item) => item.id === bot.id
          ? pausePaperBotForRuntimeIssue(item, message.slice(0, 180))
          : item);
        if (next.some((item, index) => item !== state.bots[index])) { state.bots = next; state.changed = true; }
      }
    }
    for (const [userId, state] of statesToSave) {
      if (riskLimitedUsers.has(userId) || paperRuntimeHaltPendingUsers.has(userId)) continue;
      if (enforcePaperDailyLossLimit({ userId, state, workspace: workspaces.get(userId) || null, quotes: quotePrices })) {
        riskLimitedUsers.add(userId);
      }
    }
    for (const [userId, state] of statesToSave) {
      if (state.changed && !paperRuntimeHaltPendingUsers.has(userId)) savePaperTradingState(userId, state.bots, state.tradeHistory);
    }
  } catch (error) {
    console.error('Paper strategy runtime tick failed:', error instanceof Error ? error.message : 'unknown runtime error');
  } finally {
    paperWorkerRunning = false;
  }
}

const paperWorkerTimer = setInterval(() => { void runPaperTradingRuntimeTick(); }, 15_000);
paperWorkerTimer.unref();

// In production, serve the dist folder; in development, Vite handles frontend
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.resolve(__dirname, 'dist')));
  app.get('*', (_req: Request, res: Response) => {
    res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
  });
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

function listen(port: number, fallbackAttempts = 0): void {
  const httpServer = app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`);
  });

  httpServer.on('error', (error: Error & { code?: string }) => {
    if (error.code === 'EADDRINUSE' && process.env.NODE_ENV !== 'production' && fallbackAttempts < 20) {
      const nextPort = port + 1;
      console.warn(`Port ${port} is already in use; trying development port ${nextPort}.`);
      listen(nextPort, fallbackAttempts + 1);
      return;
    }
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Stop the existing listener or configure another PORT.`);
    } else {
      console.error(`Could not start the app server on port ${port}:`, error.message);
    }
    process.exit(1);
  });
}

listen(Number(PORT));
