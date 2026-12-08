import React, { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  AISuggestion,
  BacktestMetrics,
  Candle,
  ExecutedTrade,
  ExecutionBrokerProvider,
  LiveDeployConditions,
  MarketSegment,
  PaperBot,
  Strategy,
  UserBrokerConnection,
  UserProfile,
  UserRole,
  UserTradingSettings,
  SubscriptionTier,
} from '../types/trading';
import {
  INITIAL_INSTRUMENTS,
  INITIAL_STRATEGIES,
  INITIAL_SUGGESTIONS,
  INITIAL_USERS,
  MarketInstrument,
} from '../data/mockMarketData';
import {
  calculateIndianCharges,
  canUserDeployBot,
  resolveFnoContractDetails,
  formatToIST,
  DataBrokerProvider,
} from '../core/calculations';
import { getExpectedBarsForRange } from '../core/marketDataRanges';
import { executeHistoricalBacktest, SimulationResult } from '../core/backtestEngine';
import { runSimulationInWorker } from '../core/backtestWorkerClient';
import {
  FyersSessionHealth,
  FyersValidityEvaluation,
  evaluateFyersSessionHealth,
  shouldTriggerFyersReloginPrompt,
} from '../core/fyersTokenGuard';
import {
  estimateStrategyRequiredMargin,
  validateTradeMargin,
} from '../core/executionGuards';
import { validateStrategyConditions } from '../core/strategySignalEngine';
import { squareOffPaperOptionPositionsAtLastMark, validatePaperStrategyData } from '../core/paperTradingEngine';

const DEFAULT_USER_SETTINGS: UserTradingSettings = {
  squareOffOnSlJump: true,
  enforceBuyFirstOrder: true,
  defaultProductType: 'MIS',
  maxDailyLossINR: 25000,
  emailAlertsEnabled: true,
  telegramAlertsEnabled: false,
  defaultSlippagePercent: 0.05,
  defaultBidAskSpreadPercent: 0,
  defaultBrokeragePerOrder: 20,
  autoSquareOffTime: '15:15',
  requirePasswordOnKillSwitch: true,
  tradeNotifications: true,
};

const UNPRICED_INSTRUMENTS: MarketInstrument[] = INITIAL_INSTRUMENTS.map((instrument) => ({
  ...instrument, lastPrice: 0, change: 0, changePercent: 0,
  high: 0, low: 0, open: 0, prevClose: 0, volume: 'N/A',
}));

const DEFAULT_BROKER_CONNECTION: UserBrokerConnection = {
  broker: 'zerodha',
  clientId: '',
  apiKey: '',
  apiSecret: '',
  isConnected: false,
  adminApproved: false,
  adminConnectionRequested: false,
  connectionStatus: 'DISCONNECTED',
  availableLiveMargin: 0,
};

function readWorkspaceValue<T>(userId: string, key: string, fallback: T): T {
  try {
    const saved = localStorage.getItem(`algotrade:${userId}:${key}`);
    return saved ? JSON.parse(saved) as T : fallback;
  } catch { return fallback; }
}

function writeWorkspaceValue(userId: string, key: string, value: unknown) {
  try { localStorage.setItem(`algotrade:${userId}:${key}`, JSON.stringify(value)); }
  catch (error) { console.warn(`Could not save ${key} in browser storage.`, error); }
}

function normalizeUsers(users: UserProfile[]): UserProfile[] {
  return users.map((u) => {
    const seed = INITIAL_USERS.find((s) => s.id === u.id || s.email === u.email);
    return {
      ...seed,
      ...u,
      executionPassword: undefined,
      settings: {
        ...DEFAULT_USER_SETTINGS,
        ...(seed?.settings || {}),
        ...(u.settings || {}),
      },
      brokerConnection: {
        ...DEFAULT_BROKER_CONNECTION,
        broker: u.brokerConnection?.broker || seed?.brokerConnection?.broker || DEFAULT_BROKER_CONNECTION.broker,
        clientId: '', apiKey: '', apiSecret: '', isConnected: false,
        adminApproved: false, adminConnectionRequested: false,
        connectionStatus: 'DISCONNECTED', availableLiveMargin: 0,
      },
    };
  });
}

function profileFromAuthUser(authUser: { id: string; name: string; email: string; role: UserRole; tier: SubscriptionTier }): UserProfile {
  return {
    id: authUser.id, name: authUser.name, email: authUser.email, role: authUser.role,
    tier: authUser.tier, phone: '', virtualBalance: 1_000_000, utilizedMargin: 0,
    createdAt: new Date().toISOString(), status: 'active', settings: DEFAULT_USER_SETTINGS,
    brokerConnection: DEFAULT_BROKER_CONNECTION,
  };
}

export interface HistoricalFetchResponse {
  candles: Candle[];
  source: string;
  broker?: DataBrokerProvider;
  dataProvider?: string;
  wasClamped: boolean;
  maxAllowed: string;
  range: string;
  error?: string;
  sqlCache?: { status: string; database?: string; candles?: number; coverageMarker?: string; error?: string };
  meta?: {
    fileName: string;
    symbol: string;
    interval: string;
    totalStoredBars: number;
    newlyAppendedBars: number;
    earliestBarTime: string;
    latestBarTime: string;
    lastUpdatedIso: string;
  };
}

interface TradingContextType {
  currentUser: UserProfile;
  allUsers: UserProfile[];
  isAuthenticated: boolean;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  login: (identifier: string, password: string, mode?: 'login' | 'register', name?: string) => Promise<{ success: boolean; role: UserRole; message: string }>;
  logout: () => void;
  verifyActionPassword: (password: string) => Promise<boolean>;
  changeAccountPassword: (currentPassword: string, newPassword: string) => Promise<{ success: boolean; message: string }>;
  activeSegment: 'ALL' | MarketSegment;
  setActiveSegment: (segment: 'ALL' | MarketSegment) => void;
  instruments: MarketInstrument[];
  strategies: Strategy[];
  paperBots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  aiSuggestions: AISuggestion[];
  isUpgradeModalOpen: boolean;
  setIsUpgradeModalOpen: (open: boolean) => void;

  // Real-time & Historical Data Management
  dataBroker: DataBrokerProvider;
  setDataBroker: (broker: DataBrokerProvider) => Promise<void>;
  activeQuoteSource: string;
  fyersStatus: any | null;
  kotakStatus: any | null;
  fyersSessionHealth: FyersSessionHealth;
  fyersReloginReason: string | null;
  isCheckingFyersSession: boolean;
  checkFyersTokenValidity: (options?: {
    triggerReloginOnFailure?: boolean;
    forcePrompt?: boolean;
  }) => Promise<FyersValidityEvaluation>;
  dismissFyersReloginBanner: () => void;
  refreshBrokerStatuses: () => Promise<void>;
  dataSourceMode: 'live' | 'simulated';
  liveFeedError: string | null;
  marketSessionOpen: boolean | null;
  setDataSourceMode: (mode: 'live' | 'simulated') => void;
  isLiveFeedActive: boolean;
  liveFeedLatency: number;
  isDataManagerOpen: boolean;
  setIsDataManagerOpen: (open: boolean) => void;
  refreshLiveQuotes: (overrideBroker?: DataBrokerProvider) => Promise<void>;
  fetchHistoricalData: (symbol: string, range?: string, interval?: string) => Promise<Candle[]>;
  fetchHistoricalDataWithMeta: (
    symbol: string,
    range?: string,
    interval?: string,
    forceAppend?: boolean,
    overrideBroker?: DataBrokerProvider,
    requireFreshFyers?: boolean,
    exactDateRange?: { from: string; to: string },
    signal?: AbortSignal,
    canonicalOneMinuteBacktest?: boolean
  ) => Promise<HistoricalFetchResponse>;

  // Risk Governance, Kill Switch, Profile, Settings, & Broker Execution
  algoEngineHalted: boolean;
  isKillSwitchModalOpen: boolean;
  setIsKillSwitchModalOpen: (open: boolean) => void;
  lastRiskAlert: string | null;
  clearRiskAlert: () => void;
  updateUserProfile: (patch: {
    name?: string;
    email?: string;
    phone?: string;
  }) => { success: boolean; message: string };
  updateUserSettings: (patch: Partial<UserTradingSettings>) => void;
  toggleBrokerConnection: (enable: boolean) => { success: boolean; message: string };
  requestAdminBrokerConnection: (broker?: ExecutionBrokerProvider) => Promise<{ success: boolean; message: string }>;
  deployLiveBot: (
    strategyId: string,
    conditions: LiveDeployConditions,
    password: string
  ) => Promise<{
    success: boolean;
    message: string;
    requiresAdminBrokerContact?: boolean;
  }>;
  killSingleBot: (botId: string) => { success: boolean; message: string };
  executeGlobalKillSwitch: (
    password: string
  ) => Promise<{ success: boolean; message: string; squaredOffCount: number }>;
  resumeAlgoEngine: () => void;

  // Actions
  switchUserRole: (role: UserRole) => void;
  setUserTier: (userId: string, tier: SubscriptionTier) => Promise<{ success: boolean; message: string }>;
  addStrategy: (strategy: Strategy) => void;
  deployBot: (strategyId: string, capitalINR?: number) => { success: boolean; message: string };
  pauseBot: (botId: string) => void;
  resumeBot: (botId: string) => void;
  squareOffBot: (botId: string, exit?: { price?: number; status?: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' }) => boolean;
  deleteBot: (botId: string) => boolean;
  updateBot: (botId: string, updates: Partial<PaperBot>) => void;
  deleteStrategy: (strategyId: string) => void;
  updateStrategy: (strategy: Strategy) => void;
  publishSuggestion: (suggestion: AISuggestion) => void;
  runBacktest: (strategy: Strategy, periodMonths?: number, customCandles?: Candle[]) => BacktestMetrics;
  runTickSimulation: (
    strategy: Strategy,
    periodMonths?: number,
    customCandles?: Candle[],
    dateFilter?: { startDate?: string; endDate?: string },
    optionCandlesByLeg?: Record<string, Candle[]>,
    initialCapital?: number,
    includeTicks?: boolean,
    signal?: AbortSignal
  ) => Promise<SimulationResult>;
  selectedInstrument: MarketInstrument;
  setSelectedInstrument: (inst: MarketInstrument) => void;
}

const TradingContext = createContext<TradingContextType | undefined>(undefined);

export const TradingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [allUsers, setAllUsers] = useState<UserProfile[]>(() => normalizeUsers(INITIAL_USERS));

  const [currentUserId, setCurrentUserId] = useState<string>(() => {
    return 'user-trader-1';
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    return false;
  });

  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);

  const [activeSegment, setActiveSegment] = useState<'ALL' | MarketSegment>('ALL');
  const [instruments, setInstruments] = useState<MarketInstrument[]>(UNPRICED_INSTRUMENTS);
  const [selectedInstrument, setSelectedInstrument] = useState<MarketInstrument>(UNPRICED_INSTRUMENTS[0]);

  const [strategies, setStrategies] = useState<Strategy[]>(() => readWorkspaceValue('user-trader-1', 'strategies', INITIAL_STRATEGIES));
  const [workspaceStateReadyUserId, setWorkspaceStateReadyUserId] = useState<string | null>(null);

  const [paperBots, setPaperBots] = useState<PaperBot[]>(() => readWorkspaceValue('user-trader-1', 'bots', []));

  const [tradeHistory, setTradeHistory] = useState<ExecutedTrade[]>(() => readWorkspaceValue('user-trader-1', 'trades', []));
  const [paperStateReadyUserId, setPaperStateReadyUserId] = useState<string | null>(null);
  const paperServerUpdatedAtRef = useRef(0);

  const [aiSuggestions, setAiSuggestions] = useState<AISuggestion[]>(() => {
    return readWorkspaceValue('user-trader-1', 'suggestions', INITIAL_SUGGESTIONS);
  });

  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);

  const [algoEngineHalted, setAlgoEngineHalted] = useState<boolean>(() => {
    return readWorkspaceValue('user-trader-1', 'engine-halted', false);
  });
  const [isKillSwitchModalOpen, setIsKillSwitchModalOpen] = useState<boolean>(false);
  const [lastRiskAlert, setLastRiskAlert] = useState<string | null>(null);
  const clearRiskAlert = useCallback(() => setLastRiskAlert(null), []);

  const [dataBroker, setDataBrokerState] = useState<DataBrokerProvider>(() => {
    return 'dhan';
  });
  const [activeQuoteSource, setActiveQuoteSource] = useState<string>('Not connected');
  const [fyersStatus, setFyersStatus] = useState<any | null>(null);
  const [kotakStatus, setKotakStatus] = useState<any | null>(null);
  const [fyersSessionHealth, setFyersSessionHealth] = useState<FyersSessionHealth>('unconfigured');
  const [fyersReloginReason, setFyersReloginReason] = useState<string | null>(null);
  const [isCheckingFyersSession, setIsCheckingFyersSession] = useState<boolean>(false);
  const [dataSourceMode, setDataSourceMode] = useState<'live' | 'simulated'>('live');
  const [liveFeedError, setLiveFeedError] = useState<string | null>(null);
  const [marketSessionOpen, setMarketSessionOpen] = useState<boolean | null>(null);
  const [isLiveFeedActive, setIsLiveFeedActive] = useState<boolean>(false);
  const [liveFeedLatency, setLiveFeedLatency] = useState<number>(0);
  const [isDataManagerOpen, setIsDataManagerOpen] = useState<boolean>(false);
  const hasTriggeredAutoReloginRef = useRef<boolean>(false);
  const paperSquareOffInProgressRef = useRef<Set<string>>(new Set());

  const loadWorkspace = (userId: string) => {
    setStrategies(readWorkspaceValue(userId, 'strategies', INITIAL_STRATEGIES));
    setPaperBots(readWorkspaceValue<PaperBot[]>(userId, 'bots', []).filter((bot) => bot.userId === userId && bot.executionMode === 'PAPER'));
    setTradeHistory(readWorkspaceValue(userId, 'trades', []));
    setAiSuggestions(readWorkspaceValue(userId, 'suggestions', INITIAL_SUGGESTIONS));
    setAlgoEngineHalted(readWorkspaceValue(userId, 'engine-halted', false));
  };

  const restoreUserWorkspaceState = async (userId: string, fallbackSettings: UserTradingSettings): Promise<UserTradingSettings> => {
    const localStrategies = readWorkspaceValue<Strategy[]>(userId, 'strategies', INITIAL_STRATEGIES);
    const localSettings = { ...DEFAULT_USER_SETTINGS, ...readWorkspaceValue<Partial<UserTradingSettings>>(userId, 'settings', fallbackSettings) };
    try {
      const response = await fetch('/api/workspace/state', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Workspace state request failed (HTTP ' + response.status + ').');
      const payload = await response.json();
      const serverState = payload?.state;
      if (serverState && Array.isArray(serverState.strategies) && serverState.settings && typeof serverState.settings === 'object') {
        setStrategies(serverState.strategies);
        writeWorkspaceValue(userId, 'strategies', serverState.strategies);
        writeWorkspaceValue(userId, 'settings', serverState.settings);
        setWorkspaceStateReadyUserId(userId);
        return { ...DEFAULT_USER_SETTINGS, ...serverState.settings };
      }
      setStrategies(localStrategies);
      writeWorkspaceValue(userId, 'settings', localSettings);
      const migration = await fetch('/api/workspace/state', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategies: localStrategies, settings: localSettings }),
      });
      if (!migration.ok) console.warn('Existing browser workspace remains local because server migration was rejected.');
      setWorkspaceStateReadyUserId(userId);
      return localSettings;
    } catch (error) {
      setStrategies(localStrategies);
      writeWorkspaceValue(userId, 'settings', localSettings);
      setWorkspaceStateReadyUserId(userId);
      console.warn('Persistent workspace state is unavailable; this session is using the user-scoped browser copy.', error);
      return localSettings;
    }
  };

  const restorePaperTradingState = async (userId: string) => {
    const localBots = readWorkspaceValue<PaperBot[]>(userId, 'bots', []).filter((bot) => bot.userId === userId && bot.executionMode === 'PAPER');
    const localTrades = readWorkspaceValue<ExecutedTrade[]>(userId, 'trades', []);
    try {
      const response = await fetch('/api/paper/state', { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Paper state request failed (${response.status}).`);
      const payload = await response.json();
      const serverState = payload?.state;
      if (serverState && Array.isArray(serverState.bots) && Array.isArray(serverState.tradeHistory)) {
        const safeBots = serverState.bots.filter((bot: PaperBot) => bot.userId === userId && bot.executionMode === 'PAPER');
        paperServerUpdatedAtRef.current = Number(serverState.updatedAt || 0);
        setPaperBots(safeBots);
        setTradeHistory(serverState.tradeHistory);
        setAlgoEngineHalted(serverState.engineHalted === true);
      } else {
        setPaperBots(localBots);
        setTradeHistory(localTrades);
        setAlgoEngineHalted(false);
        if (localBots.length || localTrades.length) {
          const migration = await fetch('/api/paper/state', {
            method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bots: localBots, tradeHistory: localTrades }),
          });
          if (!migration.ok) console.warn('Existing browser paper history remains local because server migration was rejected.');
          else {
            const saved = await migration.json().catch(() => ({}));
            paperServerUpdatedAtRef.current = Number(saved.updatedAt || 0);
          }
        }
      }
      setPaperStateReadyUserId(userId);
    } catch (error) {
      setPaperBots(localBots);
      setTradeHistory(localTrades);
      paperServerUpdatedAtRef.current = 0;
      setPaperStateReadyUserId(userId);
      console.warn('Persistent paper state is unavailable; this session is using the user-scoped browser copy.', error);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/session', { credentials: 'same-origin' })
      .then(async (response) => response.ok ? response.json() : null)
      .then(async (payload) => {
        if (cancelled || !payload?.user) return;
        const authUser = payload.user;
        const account = profileFromAuthUser(authUser);
        setPaperStateReadyUserId(null);
        setWorkspaceStateReadyUserId(null);
        setCurrentUserId(account.id);
        loadWorkspace(account.id);
        const workspaceSettings = await restoreUserWorkspaceState(account.id, account.settings || DEFAULT_USER_SETTINGS);
        const accountWithSettings = { ...account, settings: workspaceSettings };
        await restorePaperTradingState(account.id);
        if (cancelled) return;
        if (authUser.role === 'admin') {
          const response = await fetch('/api/admin/users', { credentials: 'same-origin' });
          const accounts = response.ok ? (await response.json()).users : [];
          const traderProfiles = accounts.map((user: any) => profileFromAuthUser(user));
          setAllUsers([accountWithSettings, ...traderProfiles]);
        } else {
          setAllUsers([accountWithSettings]);
        }
        setCurrentUserId(account.id);
        setIsAuthenticated(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (workspaceStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    writeWorkspaceValue(currentUserId, 'strategies', strategies);
  }, [currentUserId, isAuthenticated, workspaceStateReadyUserId, strategies]);

  useEffect(() => {
    if (paperStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    writeWorkspaceValue(currentUserId, 'bots', paperBots);
  }, [currentUserId, isAuthenticated, paperStateReadyUserId, paperBots]);

  useEffect(() => {
    if (!isAuthenticated || paperStateReadyUserId !== currentUserId) return;
    let cancelled = false;
    let retryTimer: number | undefined;
    const persist = async (attempt = 0): Promise<void> => {
      if (cancelled) return;
      try {
        const response = await fetch('/api/paper/state', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bots: paperBots, tradeHistory }),
        });
        if (response.ok) {
          const payload = await response.json();
          if (payload?.updatedAt) paperServerUpdatedAtRef.current = Number(payload.updatedAt);
          return;
        }
        if (![429, 503].includes(response.status) || attempt >= 3) {
          console.warn(`Paper state persistence failed (HTTP ${response.status}).`);
          return;
        }
      } catch (error) {
        if (attempt >= 3) {
          console.warn('Paper state persistence is unavailable after retries.', error);
          return;
        }
      }
      if (!cancelled) retryTimer = window.setTimeout(() => { void persist(attempt + 1); }, Math.min(8000, 1000 * 2 ** attempt));
    };
    const timer = window.setTimeout(() => { void persist(); }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [currentUserId, isAuthenticated, paperStateReadyUserId, paperBots, tradeHistory]);

  useEffect(() => {
    if (!isAuthenticated || paperStateReadyUserId !== currentUserId) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const response = await fetch('/api/paper/state', { credentials: 'same-origin' });
        if (!response.ok) return;
        const payload = await response.json();
        const state = payload?.state;
        if (cancelled || !state || !Array.isArray(state.bots) || !Array.isArray(state.tradeHistory)) return;
        const updatedAt = Number(state.updatedAt || 0);
        if (updatedAt <= paperServerUpdatedAtRef.current) return;
        paperServerUpdatedAtRef.current = updatedAt;
        setPaperBots(state.bots.filter((bot: PaperBot) => bot.userId === currentUserId && bot.executionMode === 'PAPER'));
        setTradeHistory(state.tradeHistory);
        setAlgoEngineHalted(state.engineHalted === true);
      } catch { /* the server state is retried on the next poll */ }
    };
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [currentUserId, isAuthenticated, paperStateReadyUserId]);

  useEffect(() => {
    if (workspaceStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    const settings = allUsers.find((user) => user.id === currentUserId)?.settings || DEFAULT_USER_SETTINGS;
    writeWorkspaceValue(currentUserId, 'settings', settings);
  }, [currentUserId, isAuthenticated, workspaceStateReadyUserId, allUsers]);

  useEffect(() => {
    if (!isAuthenticated || workspaceStateReadyUserId !== currentUserId) return;
    const timer = window.setTimeout(() => {
      const settings = allUsers.find((user) => user.id === currentUserId)?.settings || DEFAULT_USER_SETTINGS;
      fetch('/api/workspace/state', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategies, settings }),
      }).then((response) => {
        if (!response.ok) console.warn('Workspace state persistence failed (HTTP ' + response.status + ').');
      }).catch((error) => console.warn('Workspace state persistence is unavailable.', error));
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [currentUserId, isAuthenticated, workspaceStateReadyUserId, strategies, allUsers]);

  useEffect(() => {
    if (paperStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    writeWorkspaceValue(currentUserId, 'trades', tradeHistory);
  }, [currentUserId, isAuthenticated, paperStateReadyUserId, tradeHistory]);

  useEffect(() => {
    if (workspaceStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    writeWorkspaceValue(currentUserId, 'suggestions', aiSuggestions);
  }, [currentUserId, isAuthenticated, workspaceStateReadyUserId, aiSuggestions]);

  useEffect(() => {
    if (workspaceStateReadyUserId !== currentUserId && (isAuthenticated || currentUserId !== 'user-trader-1')) return;
    writeWorkspaceValue(currentUserId, 'engine-halted', algoEngineHalted);
  }, [currentUserId, isAuthenticated, workspaceStateReadyUserId, algoEngineHalted]);

  // Enforce strict role security: if not authenticated, never allow admin role
  const currentUser = useMemo(() => {
    const found = allUsers.find((u) => u.id === currentUserId) || allUsers[0];
    if (!isAuthenticated && found.role === 'admin') {
      return allUsers.find((u) => u.role === 'trader') || allUsers[0];
    }
    return found;
  }, [allUsers, currentUserId, isAuthenticated]);

  const refreshBrokerStatuses = async () => {
    if (!isAuthenticated || currentUser.role !== 'admin') return;
    try {
      const [fyersRes, kotakRes] = await Promise.all([
        fetch('/api/fyers/status').catch(() => null),
        fetch('/api/kotak-neo/status').catch(() => null),
      ]);
      if (fyersRes?.ok) {
        const payload = await fyersRes.json();
        if (payload.status) setFyersStatus(payload.status);
      }
      if (kotakRes?.ok) {
        const payload = await kotakRes.json();
        if (payload.status) setKotakStatus(payload.status);
      }
    } catch {
      // ignore offline status polling error
    }
  };

  const dismissFyersReloginBanner = useCallback(() => {
    setFyersReloginReason(null);
  }, []);

  /**
   * Automated Fyers Session Validity Job:
   * Validates daily Fyers OAuth token on app load, sign-in, broker switch, and 60s intervals.
   * Triggers the re-login flow automatically when expired (06:30 AM IST) or rejected.
   */
  const checkFyersTokenValidity = useCallback(
    async (options?: {
      triggerReloginOnFailure?: boolean;
      forcePrompt?: boolean;
    }): Promise<FyersValidityEvaluation> => {
      setIsCheckingFyersSession(true);
      try {
        const res = await fetch('/api/fyers/validate-session', { method: 'POST' });
        if (!res.ok) {
          const fallbackEval: FyersValidityEvaluation = {
            health: 'unconfigured',
            needsRelogin: false,
            reason: 'Unable to reach Fyers session validation endpoint.',
          };
          setFyersSessionHealth(fallbackEval.health);
          return fallbackEval;
        }

        const data = await res.json();
        if (data.status) {
          setFyersStatus(data.status);
        }

        const evaluation: FyersValidityEvaluation =
          data.evaluation || evaluateFyersSessionHealth(data.status, data.handshake);

        setFyersSessionHealth(evaluation.health);

        if (evaluation.needsRelogin) {
          setFyersReloginReason(evaluation.reason);
          // Data broker re-login flow is strictly an Admin panel task
          const isAdminUser = isAuthenticated && currentUser.role === 'admin';
          const shouldOpenFlow =
            isAdminUser &&
            (options?.forcePrompt ||
              (options?.triggerReloginOnFailure !== false &&
                shouldTriggerFyersReloginPrompt({
                  isAuthenticated,
                  dataBroker,
                  evaluation,
                  alreadyPromptedThisCycle: hasTriggeredAutoReloginRef.current,
                })));

          if (shouldOpenFlow) {
            hasTriggeredAutoReloginRef.current = true;
            setIsDataManagerOpen(true);
          }
        } else {
          setFyersReloginReason(null);
          hasTriggeredAutoReloginRef.current = false;
        }

        return evaluation;
      } catch {
        const offlineEval: FyersValidityEvaluation = {
          health: 'unconfigured',
          needsRelogin: false,
          reason: 'Network error during Fyers token validation.',
        };
        return offlineEval;
      } finally {
        setIsCheckingFyersSession(false);
      }
    },
    [isAuthenticated, dataBroker, currentUser.role]
  );

  const setDataBroker = async (broker: DataBrokerProvider) => {
    setDataBrokerState('dhan');
    try {
      await fetch('/api/market/data-broker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ broker: 'dhan' }),
      });
    } catch {
      // server sync fallback
    }
    await refreshLiveQuotes('dhan');
  };

  const refreshLiveQuotes = async (overrideBroker?: DataBrokerProvider) => {
    const broker: DataBrokerProvider = 'dhan';
    const t0 = performance.now();
    try {
      const res = await fetch('/api/market/quotes');
      if (res.ok) {
        const data = await res.json();
        setMarketSessionOpen(typeof data.marketOpen === 'boolean' ? data.marketOpen : null);
        setLiveFeedError(data.stale ? (data.error || 'Showing stale quotes while Dhan refresh is delayed.') : null);
        const latency = Math.round(performance.now() - t0);
        setLiveFeedLatency(latency);
        setIsLiveFeedActive(!data.stale && data.marketOpen !== false);
        if (data.source) {
          setActiveQuoteSource(data.source);
        }

        if (Array.isArray(data.quotes) && data.quotes.length > 0) {
          setSelectedInstrument((current) => {
            const live = data.quotes.find((quote: any) => quote.symbol === current.symbol);
            return live ? { ...current, ...live } : current;
          });
          setInstruments((prev) => {
            const quoteMap = new Map(data.quotes.map((q: any) => [q.symbol, q]));
            return prev.map((inst) => {
              const live = quoteMap.get(inst.symbol) as any;
              if (live) {
                return {
                  ...inst,
                  lastPrice: live.lastPrice,
                  change: live.change,
                  changePercent: live.changePercent,
                  high: live.high,
                  low: live.low,
                  open: live.open,
                  prevClose: live.prevClose,
                  updatedAt: live.updatedAt,
                  volume: live.volume || 'N/A',
                };
              }
              return inst;
            });
          });
        }
      } else {
        const data = await res.json().catch(() => ({}));
        setMarketSessionOpen(null);
        setLiveFeedError(data.error || `Live market quote request failed (HTTP ${res.status}).`);
        setIsLiveFeedActive(false);
      }
    } catch (err) {
      console.warn('Live market quote request failed:', err);
      setMarketSessionOpen(null);
      setLiveFeedError(err instanceof Error ? err.message : 'Could not reach the Dhan quote service.');
      setIsLiveFeedActive(false);
    }
  };

  /**
   * On-Demand Historical Candle Fetch + Incremental Append with full storage metadata
   */
  const fetchHistoricalDataWithMeta = async (
    symbol: string,
    range: string = '1y',
    interval: string = '1d',
    forceAppend: boolean = false,
    overrideBroker?: DataBrokerProvider,
    requireFreshFyers: boolean = false,
    exactDateRange?: { from: string; to: string },
    signal?: AbortSignal,
    canonicalOneMinuteBacktest?: boolean
  ): Promise<HistoricalFetchResponse> => {
    const broker = overrideBroker || dataBroker;
    try {
      const url = `/api/market/history?symbol=${encodeURIComponent(symbol)}&range=${encodeURIComponent(
        range
      )}&interval=${encodeURIComponent(interval)}${
        forceAppend ? '&append=true' : ''
      }${requireFreshFyers ? '&fresh=true' : ''}${canonicalOneMinuteBacktest ? '&backtestCanonical=1' : ''}${exactDateRange ? `&startDate=${encodeURIComponent(exactDateRange.from)}&endDate=${encodeURIComponent(exactDateRange.to)}` : ''}`;
      const res = await fetch(url, { signal });
      const responseData = await res.json().catch(() => ({}));
      if (res.ok) {
        const data = responseData;
        if (Array.isArray(data.candles) && data.candles.length > 0) {
          return {
            candles: data.candles,
            source: data.source || 'cache',
            broker: data.broker || broker,
            dataProvider: data.dataProvider || broker,
            wasClamped: Boolean(data.wasClamped),
            maxAllowed: data.maxAllowed || (interval === '1h' ? '1y' : '5y'),
            range: data.range || range,
            meta: data.meta,
            sqlCache: data.sqlCache && typeof data.sqlCache === 'object' ? data.sqlCache : undefined,
          };
        }
      }
      return {
        candles: [], source: 'fetch-error', broker, dataProvider: 'platform-market-data',
        wasClamped: false, maxAllowed: interval === '1h' ? '2y' : '5y', range,
        error: responseData.error || `Historical data request failed (${res.status}).`,
      };
    } catch (err) {
      console.warn('Failed to fetch real historical data from API:', err);
    }

    return {
      candles: [],
      source: 'offline-cache-pending',
      broker,
      dataProvider: 'offline-cache-pending',
      wasClamped: false,
      maxAllowed: interval === '1h' || interval === '4h' ? '2y' : '5y',
      range,
      error: 'Could not reach the historical data service.',
    };
  };

  const fetchHistoricalData = async (
    symbol: string,
    range: string = '1y',
    interval: string = '1d'
  ): Promise<Candle[]> => {
    const resp = await fetchHistoricalDataWithMeta(symbol, range, interval, false);
    return resp.candles;
  };

  // Lock market data routing to Dhan; data feeds never fall back to another broker or generated prices.
  useEffect(() => {
    refreshBrokerStatuses();
    fetch('/api/market/data-broker', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker: 'dhan' }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    refreshLiveQuotes(dataBroker);
    // Poll the server cache frequently so the UI recovers quickly after a
    // transient failure; the server's quote cache and Dhan limiter prevent
    // this from becoming another provider request on every poll.
    const interval = setInterval(() => refreshLiveQuotes(dataBroker), 5000);
    return () => clearInterval(interval);
  }, [dataSourceMode, dataBroker]);

  /** Server session assigns account identity and role. */
  const login = async (identifier: string, password: string, mode: 'login' | 'register' = 'login', name = '') => {
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'register' ? { name, email: identifier, password } : { email: identifier, password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.user) {
        return { success: false, role: 'trader' as UserRole, message: payload.error || 'Authentication failed.' };
      }
      const authUser = payload.user;
      const account = profileFromAuthUser(authUser);
      setIsAuthenticated(false);
      setPaperStateReadyUserId(null);
      setWorkspaceStateReadyUserId(null);
      setCurrentUserId(account.id);
      loadWorkspace(account.id);
      const workspaceSettings = await restoreUserWorkspaceState(account.id, account.settings || DEFAULT_USER_SETTINGS);
      const accountWithSettings = { ...account, settings: workspaceSettings };
      await restorePaperTradingState(account.id);
      if (authUser.role === 'admin') {
        const usersResponse = await fetch('/api/admin/users', { credentials: 'same-origin' });
        const accounts = usersResponse.ok ? (await usersResponse.json()).users : [];
        setAllUsers([accountWithSettings, ...accounts.map((user: any) => profileFromAuthUser(user))]);
      } else {
        setAllUsers([accountWithSettings]);
      }
      setCurrentUserId(account.id);
      setIsAuthenticated(true);
      return { success: true, role: authUser.role as UserRole, message: mode === 'register' ? 'Account created securely.' : `Signed in as ${authUser.name}.` };
    } catch {
      return { success: false, role: 'trader' as UserRole, message: 'Could not reach the account service.' };
    }
  };

  const logout = () => {
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    setIsAuthenticated(false);
    setPaperStateReadyUserId(null);
    setWorkspaceStateReadyUserId(null);
    setCurrentUserId('user-trader-1');
    loadWorkspace('user-trader-1');
  };

  const verifyActionPassword = async (password: string): Promise<boolean> => {
    try {
      const response = await fetch('/api/auth/verify-password', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      return response.ok;
    } catch { return false; }
  };

  const changeAccountPassword = async (currentPassword: string, newPassword: string) => {
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const payload = await response.json().catch(() => ({}));
      return response.ok ? { success: true, message: 'Account password updated.' } : { success: false, message: payload.error || 'Could not update password.' };
    } catch { return { success: false, message: 'Could not reach the account service.' }; }
  };

  const switchUserRole = (_role: UserRole) => { /* Role changes require a server authenticated account. */ };

  const setUserTier = async (userId: string, tier: SubscriptionTier) => {
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/tier`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return { success: false, message: payload.error || 'Only an administrator can change account tiers.' };
    setAllUsers((prev) => {
      const next = prev.map((u) => (u.id === userId ? { ...u, tier } : u));
      return next;
    });
      return { success: true, message: 'Account tier updated.' };
    } catch { return { success: false, message: 'Could not reach the account service.' }; }
  };

  const addStrategy = (strategy: Strategy) => {
    setStrategies((prev) => [strategy, ...prev]);
  };

  const updateUserProfile = (patch: {
    name?: string;
    email?: string;
    phone?: string;
  }) => {
    setAllUsers((prev) =>
      prev.map((u) => {
        if (u.id !== currentUser.id) return u;
        return {
          ...u,
          name: patch.name !== undefined ? patch.name : u.name,
          email: patch.email !== undefined ? patch.email : u.email,
          phone: patch.phone !== undefined ? patch.phone : u.phone,
        };
      })
    );
    return { success: true, message: 'Profile details updated.' };
  };

  const updateUserSettings = (patch: Partial<UserTradingSettings>) => {
    setAllUsers((prev) =>
      prev.map((u) => {
        if (u.id !== currentUser.id) return u;
        return {
          ...u,
          settings: {
            ...DEFAULT_USER_SETTINGS,
            ...(u.settings || {}),
            ...patch,
          },
        };
      })
    );
  };

  const requestAdminBrokerConnection = async (broker?: ExecutionBrokerProvider) => {
    if (!broker) return { success: false, message: 'Choose a broker before sending a support request.' };
    try {
      const response = await fetch('/api/broker/link-requests', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ broker }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return { success: false, message: payload.error || 'Could not send the broker-link request.' };
    setAllUsers((prev) =>
      prev.map((u) => {
        if (u.id !== currentUser.id) return u;
        return {
          ...u,
          brokerConnection: {
            ...(u.brokerConnection || DEFAULT_BROKER_CONNECTION),
            ...(broker ? { broker } : {}),
            adminConnectionRequested: true,
            connectionStatus: 'PENDING_ADMIN',
            isConnected: false,
          },
        };
      })
    );
    return {
      success: true,
      message: payload.message || 'Your request was sent to administrator support. This does not connect a broker or enable real orders.',
    };
    } catch {
      return { success: false, message: 'Could not reach administrator support. No broker-link request was sent.' };
    }
  };

  const toggleBrokerConnection = (enable: boolean) => {
    const conn = currentUser.brokerConnection || DEFAULT_BROKER_CONNECTION;
    if (enable) {
      const msg = 'Live order routing is not enabled for this account. Keep using virtual trading until a secure personal broker adapter is linked and verified.';
      setLastRiskAlert(msg);
      return { success: false, message: msg };
    }
    setAllUsers((prev) =>
      prev.map((u) => {
        if (u.id !== currentUser.id) return u;
        return {
          ...u,
          brokerConnection: {
            ...(u.brokerConnection || DEFAULT_BROKER_CONNECTION),
            isConnected: false,
            connectedAt: undefined,
          },
        };
      })
    );
    return {
      success: true,
      message: `Live connection switched OFF (${conn.broker.toUpperCase()}).`,
    };
  };

  const deployBot = (strategyId: string, capitalINR: number = 50000): { success: boolean; message: string } => {
    if (!isAuthenticated || paperStateReadyUserId !== currentUser.id || workspaceStateReadyUserId !== currentUser.id) {
      return { success: false, message: 'Sign in and wait for your paper account and strategy workspace to finish loading before deployment.' };
    }
    if (algoEngineHalted) {
      const msg = 'Algo Engine is currently HALTED by the Emergency Kill Switch. Reset engine before deploying strategies.';
      setLastRiskAlert(msg);
      return { success: false, message: msg };
    }

    const strat = strategies.find((s) => s.id === strategyId);
    if (!strat) return { success: false, message: 'Strategy not found' };

    const userActiveBots = paperBots.filter(
      (b) => b.userId === currentUser.id && b.status === 'active'
    ).length;

    const validation = canUserDeployBot(userActiveBots, currentUser.tier);
    if (!validation.allowed) {
      setIsUpgradeModalOpen(true);
      return { success: false, message: validation.reason || 'Upgrade required' };
    }

    const inst = instruments.find((i) => i.symbol === strat.symbol);
    if (!isLiveFeedActive || !inst || !Number.isFinite(inst.lastPrice) || inst.lastPrice <= 0) {
      return { success: false, message: 'Cannot deploy: a verified live market quote for ' + strat.symbol + ' is not currently available.' };
    }
    const conditionErrors = validateStrategyConditions(strat);
    if (conditionErrors.length) {
      return { success: false, message: `Cannot deploy an invalid strategy: ${conditionErrors.join(' ')}` };
    }
    const dataIssues = validatePaperStrategyData(strat);
    if (dataIssues.length) return { success: false, message: `Cannot deploy this paper strategy: ${dataIssues.join(' ')}` };
    // Rule 7: Insufficient Margin Fallback (Virtual Paper Trades)
    const availableVirtualMargin = Math.max(
      0,
      currentUser.virtualBalance - currentUser.utilizedMargin
    );
    const estRequiredMargin = Math.max(
      capitalINR,
      estimateStrategyRequiredMargin(strat, inst.lastPrice)
    );
    const marginCheck = validateTradeMargin({
      tradeKind: 'VIRTUAL_PAPER',
      availableMargin: availableVirtualMargin,
      requiredMargin: estRequiredMargin,
      symbol: strat.symbol,
    });
    if (!marginCheck.allowed) {
      const msg = marginCheck.reason || 'Insufficient margin to deploy strategy.';
      setLastRiskAlert(msg);
      return { success: false, message: msg };
    }

    if (strat.segment === 'EQUITY') {
      const quantity = Math.floor(strat.equityShares || 1);
      if (!Number.isFinite(quantity) || quantity < 1 || quantity * inst.lastPrice > capitalINR) {
        return { success: false, message: 'Allocated paper capital is insufficient for the configured equity quantity.' };
      }
    }
    const contractDisplay = strat.symbol;
    const orderSequenceStrings = ['Waiting for the next completed-candle strategy signal'];

    const newBot: PaperBot = {
      id: `bot-${Date.now()}`,
      strategyId: strat.id,
      strategyName: strat.name,
      userId: currentUser.id,
      userName: currentUser.name,
      segment: strat.segment,
      symbol: strat.symbol,
      contractDisplay,
      status: 'active',
      allocatedCapital: capitalINR,
      requiredMargin: marginCheck.requiredMargin,
      executionMode: 'PAPER',
      orderSequenceLog: orderSequenceStrings,
      realizedPnl: 0,
      runtimeUpdatedAt: Date.now(),
      controlUpdatedAt: Date.now(),
      currentPnl: 0,
      currentPnlPercent: 0,
      tradesCount: 0,
      winCount: 0,
      createdAt: new Date().toISOString(),
    };

    setAllUsers((prev) =>
      prev.map((u) =>
        u.id === currentUser.id
          ? { ...u, utilizedMargin: u.utilizedMargin + marginCheck.requiredMargin }
          : u
      )
    );
    setPaperBots((prev) => [newBot, ...prev]);
    setLastRiskAlert(null);
    return {
      success: true,
      message: `Paper strategy started for ${contractDisplay}. It is waiting for a completed-candle entry signal; F&O legs will require fresh exact Dhan contract quotes. No position has been opened yet.`,
    };
  };

  const deployLiveBot = async (
    _strategyId: string,
    _conditions: LiveDeployConditions,
    _password: string
  ): Promise<{ success: boolean; message: string; requiresAdminBrokerContact?: boolean }> => {
    return {
      success: false,
      message: 'Live routing is unavailable on this server. No broker request was made and no live bot was created.',
    };
  };

  const pauseBot = (botId: string) => {
    setPaperBots((prev) => prev.map((b) => (b.id === botId ? { ...b, status: 'paused', controlUpdatedAt: Date.now() } : b)));
  };

  const resumeBot = (botId: string) => {
    if (algoEngineHalted) {
      setLastRiskAlert('Algo Engine is halted by Global Kill Switch. Reset engine before resuming strategies.');
      return;
    }
    setPaperBots((prev) => prev.map((b) => (b.id === botId ? { ...b, status: 'active', controlUpdatedAt: Date.now() } : b)));
  };

  const squareOffBot = (botId: string, exit?: { price?: number; status?: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' }) => {
    const targetBot = paperBots.find((b) => b.id === botId);
    if (!targetBot || targetBot.status === 'stopped' || paperSquareOffInProgressRef.current.has(botId)) return false;
    paperSquareOffInProgressRef.current.add(botId);

    let realizedNetPnl: number | null = null;
    const hasOptionPosition = Boolean(targetBot.activeOptionPositions?.length);
    if (targetBot.segment === 'FNO' && targetBot.activePosition && !hasOptionPosition) {
      setLastRiskAlert('This legacy F&O position has no verified option contract and cannot be safely squared off from its stored price.');
      paperSquareOffInProgressRef.current.delete(botId);
      return false;
    }
    if (hasOptionPosition) {
      const strategy = strategies.find((item) => item.id === targetBot.strategyId);
      if (!strategy) {
        setLastRiskAlert('Cannot square off this F&O paper position because its saved strategy is unavailable.');
        paperSquareOffInProgressRef.current.delete(botId);
        return false;
      }
      try {
        const defaults = allUsers.find((user) => user.id === targetBot.userId)?.settings;
        const result = squareOffPaperOptionPositionsAtLastMark({
          bot: targetBot,
          strategy,
          timestamp: Date.now(),
          assumptions: {
            slippagePercent: defaults?.defaultSlippagePercent ?? 0.05,
            bidAskSpreadPercent: defaults?.defaultBidAskSpreadPercent ?? 0,
            brokeragePerOrder: defaults?.defaultBrokeragePerOrder ?? 20,
          },
          auditLabel: 'USER PAPER SQUARE-OFF',
        });
        if (!result.trade) {
          paperSquareOffInProgressRef.current.delete(botId);
          return false;
        }
        realizedNetPnl = result.trade.netPnl;
        setTradeHistory((prev) => [result.trade!, ...prev]);
      } catch (error) {
        setLastRiskAlert(error instanceof Error ? error.message : 'F&O paper square-off failed because a fresh verified option quote is unavailable.');
        paperSquareOffInProgressRef.current.delete(botId);
        return false;
      }
    } else if (targetBot.activePosition) {
      const squareOffTime = formatToIST(Date.now());
      const exitPrice = Number.isFinite(exit?.price) && Number(exit?.price) > 0
        ? Number(exit?.price)
        : targetBot.activePosition.currentPrice;
      const charges = calculateIndianCharges({
        segment: targetBot.segment,
        isOptions: targetBot.segment === 'FNO',
        buyPrice: targetBot.activePosition.side === 'BUY' ? targetBot.activePosition.entryPrice : exitPrice,
        sellPrice: targetBot.activePosition.side === 'BUY' ? exitPrice : targetBot.activePosition.entryPrice,
        quantity: targetBot.activePosition.quantity,
        buyDate: targetBot.activePosition.side === 'BUY' ? targetBot.activePosition.entryTime : squareOffTime,
        sellDate: targetBot.activePosition.side === 'BUY' ? squareOffTime : targetBot.activePosition.entryTime,
        brokeragePerOrder: allUsers.find((user) => user.id === targetBot.userId)?.settings?.defaultBrokeragePerOrder ?? 20,
      });

      const newTrade: ExecutedTrade = {
        id: `tr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        botId: targetBot.id,
        strategyName: targetBot.strategyName,
        segment: targetBot.segment,
        symbol: targetBot.symbol,
        contractDisplay: targetBot.contractDisplay,
        side: targetBot.activePosition.side,
        entryPrice: targetBot.activePosition.entryPrice,
        exitPrice,
        quantity: targetBot.activePosition.quantity,
        grossPnl: charges.grossPnl,
        brokerageAndTaxes: charges.totalCharges,
        netPnl: charges.netPnl,
        chargeBreakdown: {
          brokerage: charges.brokerage,
          stt: charges.stt,
          exchangeTurnoverCharges: charges.exchangeTurnoverCharges,
          gst: charges.gst,
          sebiCharges: charges.sebiCharges,
          stampDuty: charges.stampDuty,
          totalCharges: charges.totalCharges,
          scheduleId: charges.scheduleId,
          usesEstimatedLegacyExchangeRates: charges.usesEstimatedLegacyExchangeRates,
        },
        entryTime: targetBot.activePosition.entryTime,
        exitTime: squareOffTime,
        status: exit?.status || 'SQUARED_OFF',
      };

      realizedNetPnl = newTrade.netPnl;
      setTradeHistory((prev) => [newTrade, ...prev]);
    }

    // Release margin back to user
    const releaseAmount = targetBot.requiredMargin || targetBot.allocatedCapital || 0;
    if (releaseAmount > 0) {
      setAllUsers((prev) =>
        prev.map((u) => {
          if (u.id !== targetBot.userId) return u;
          if (targetBot.executionMode === 'LIVE_BROKER' && u.brokerConnection) {
            return {
              ...u,
              brokerConnection: {
                ...u.brokerConnection,
                availableLiveMargin: (u.brokerConnection.availableLiveMargin || 0) + releaseAmount,
              },
            };
          }
          return {
            ...u,
            utilizedMargin: Math.max(0, u.utilizedMargin - releaseAmount),
          };
        })
      );
    }

    setPaperBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              status: 'stopped',
              tradesCount: targetBot.activePosition || hasOptionPosition ? b.tradesCount + 1 : b.tradesCount,
              winCount: realizedNetPnl !== null && realizedNetPnl > 0 ? b.winCount + 1 : b.winCount,
              currentPnl: realizedNetPnl !== null ? Number(((b.realizedPnl || 0) + realizedNetPnl).toFixed(2)) : b.currentPnl,
              activePosition: undefined,
              activeOptionPositions: undefined,
              openPnlPeak: undefined,
              realizedPnl: realizedNetPnl !== null ? (b.realizedPnl || 0) + realizedNetPnl : b.realizedPnl,
              runtimeUpdatedAt: Date.now(),
              controlUpdatedAt: Date.now(),
            }
          : b
      )
    );
    paperSquareOffInProgressRef.current.delete(botId);
    return true;
  };

  // Rule 9: Individual Strategy Killing Switch
  const killSingleBot = (botId: string) => {
    const targetBot = paperBots.find((b) => b.id === botId);
    if (!targetBot) return { success: false, message: 'Strategy bot not found.' };
    const closed = squareOffBot(botId);
    if ((targetBot.activePosition || targetBot.activeOptionPositions?.length) && !closed) {
      return { success: false, message: 'The position remains open because its verified market quote is unavailable or stale.' };
    }
    setPaperBots((prev) =>
      prev.map((b) =>
        b.id === botId
          ? {
              ...b,
              status: 'stopped',
              killedIndividually: true,
              killedAt: formatToIST(Date.now()),
              activePosition: undefined,
              activeOptionPositions: undefined,
              controlUpdatedAt: Date.now(),
            }
          : b
      )
    );
    return {
      success: true,
      message: `Individual Strategy Kill Switch triggered: Squared off and stopped "${targetBot.strategyName}".`,
    };
  };

  const deleteBot = (botId: string) => {
    const target = paperBots.find((b) => b.id === botId);
    if (!target) return false;
    if (target && (target.activePosition || target.activeOptionPositions?.length)) {
      if (!squareOffBot(botId)) return false;
    }
    setPaperBots((prev) => {
      const next = prev.filter((b) => b.id !== botId);
      return next;
    });
    return true;
  };

  const updateBot = (botId: string, updates: Partial<PaperBot>) => {
    setPaperBots((prev) => {
      const next = prev.map((b) => {
        if (b.id !== botId) return b;
        const updated = { ...b, ...updates };
        if (updates.activePosition && b.activePosition) {
          updated.activePosition = { ...b.activePosition, ...updates.activePosition };
        }
        return updated;
      });
      return next;
    });
  };

  const deleteStrategy = (strategyId: string) => {
    setStrategies((prev) => {
      const next = prev.filter((s) => s.id !== strategyId);
      return next;
    });
  };

  const updateStrategy = (updated: Strategy) => {
    setStrategies((prev) => {
      const next = prev.map((s) => (s.id === updated.id ? updated : s));
      return next;
    });
  };

  // This stops the authenticated account's server-side paper entries; it never dispatches broker orders.
  const executeGlobalKillSwitch = async (password: string) => {
    try {
      const response = await fetch('/api/broker/kill-switch', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.success !== true) {
        const message = `Server paper halt was not confirmed: ${payload?.error || `HTTP ${response.status}`}. The server may still be running paper strategies.`;
        setLastRiskAlert(message);
        return { success: false, message, squaredOffCount: 0 };
      }
      const state = payload.state;
      if (state && Array.isArray(state.bots) && Array.isArray(state.tradeHistory)) {
        const serverBots = state.bots.filter((bot: PaperBot) => bot.userId === currentUser.id && bot.executionMode === 'PAPER');
        setPaperBots(serverBots);
        setTradeHistory(state.tradeHistory);
        paperServerUpdatedAtRef.current = Number(state.updatedAt || 0);
        const serverById = new Map<string, PaperBot>(serverBots.map((bot: PaperBot) => [bot.id, bot] as const));
        const marginToRelease = paperBots
          .filter((bot) => (bot.status === 'active' || Boolean(bot.activePosition)) && !serverById.get(bot.id)?.activePosition)
          .reduce((sum, bot) => sum + (bot.requiredMargin || bot.allocatedCapital || 0), 0);
        if (marginToRelease > 0) {
          setAllUsers((prev) => prev.map((user) => user.id === currentUser.id
            ? { ...user, utilizedMargin: Math.max(0, user.utilizedMargin - marginToRelease) }
            : user));
        }
      }
      setAlgoEngineHalted(true);
      const pending = Number(payload.positionsAwaitingQuote || 0);
      const unsupported = Number(payload.positionsUnsupportedForExit || 0);
      const squaredOffCount = Number(payload.squaredOffCount || 0);
      const message = pending || unsupported
        ? `Server paper engine halted. ${squaredOffCount} virtual position(s) squared off; ${pending} await a fresh equity quote under exit monitoring and ${unsupported} lack supported exit pricing and remain paused for review. No broker orders were sent.`
        : `Server paper engine halted. ${squaredOffCount} virtual position(s) squared off and ${Number(payload.stoppedCount || 0)} bot(s) stopped. No broker orders were sent.`;
      setLastRiskAlert(message);
      return { success: true, message, squaredOffCount };
    } catch {
      const message = 'Could not confirm the server paper halt. The server may still be running strategies; restore the connection and check the saved paper state before relying on the halt.';
      setLastRiskAlert(message);
      return { success: false, message, squaredOffCount: 0 };
    }
  };

  const resumeAlgoEngine = () => {
    if (!isAuthenticated) {
      setAlgoEngineHalted(false);
      setLastRiskAlert(null);
      return;
    }
    fetch('/api/paper/resume', { method: 'POST', credentials: 'same-origin' })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.success !== true) throw new Error(payload?.error || `HTTP ${response.status}`);
        if (payload.state && Array.isArray(payload.state.bots) && Array.isArray(payload.state.tradeHistory)) {
          setPaperBots(payload.state.bots.filter((bot: PaperBot) => bot.userId === currentUser.id && bot.executionMode === 'PAPER'));
          setTradeHistory(payload.state.tradeHistory);
          paperServerUpdatedAtRef.current = Number(payload.state.updatedAt || 0);
        }
        setAlgoEngineHalted(false);
        setLastRiskAlert(null);
      })
      .catch((error) => setLastRiskAlert(`The server paper engine remains halted: ${error instanceof Error ? error.message : 'reset failed.'}`));
  };

  const publishSuggestion = (suggestion: AISuggestion) => {
    setAiSuggestions((prev) => [suggestion, ...prev]);
  };

  const runBacktest = (
    strategy: Strategy,
    periodMonths: number = 6,
    customCandles?: Candle[]
  ): BacktestMetrics => {
    const candles = resolveStrategyCandles(strategy, periodMonths, customCandles);
    const availableCap = Math.max(0, currentUser.virtualBalance - currentUser.utilizedMargin);
    return executeHistoricalBacktest(candles, strategy, {
      initialCapital: availableCap > 0 ? availableCap : 100000,
      slippagePercent: currentUser.settings?.defaultSlippagePercent ?? 0.05,
      bidAskSpreadPercent: currentUser.settings?.defaultBidAskSpreadPercent ?? 0,
      brokeragePerOrder: currentUser.settings?.defaultBrokeragePerOrder ?? 20,
      squareOffOnSlJump: currentUser.settings?.squareOffOnSlJump ?? true,
    });
  };

  const resolveStrategyCandles = (
    strategy: Strategy,
    periodMonths: number,
    customCandles?: Candle[]
  ): Candle[] => {
    if (customCandles && customCandles.length > 0) {
      return customCandles;
    }
    const range = periodMonths >= 36 ? '5y' : periodMonths >= 12 ? '1y' : periodMonths >= 6 ? '6mo' : '3mo';
    const sym = strategy?.symbol || 'NIFTY';
    return [];
  };

  const runTickSimulation = (
    strategy: Strategy,
    periodMonths: number = 6,
    customCandles?: Candle[],
    dateFilter?: { startDate?: string; endDate?: string },
    optionCandlesByLeg?: Record<string, Candle[]>,
    initialCapitalOverride?: number,
    includeTicks = true,
    signal?: AbortSignal
  ): Promise<SimulationResult> => {
    const candles = resolveStrategyCandles(strategy, periodMonths, customCandles);
    const availableCap = Math.max(0, currentUser.virtualBalance - currentUser.utilizedMargin);
    const initialCapital = Number.isFinite(initialCapitalOverride) && (initialCapitalOverride || 0) > 0
      ? Number(initialCapitalOverride)
      : availableCap > 0 ? availableCap : 100000;
    return runSimulationInWorker(strategy, candles, {
      initialCapital,
      slippagePercent: currentUser.settings?.defaultSlippagePercent ?? 0.05,
      bidAskSpreadPercent: currentUser.settings?.defaultBidAskSpreadPercent ?? 0,
      brokeragePerOrder: currentUser.settings?.defaultBrokeragePerOrder ?? 20,
      startDate: dateFilter?.startDate,
      endDate: dateFilter?.endDate,
      squareOffOnSlJump: currentUser.settings?.squareOffOnSlJump ?? true,
      optionCandlesByLeg,
      requireRealFnoData: strategy.segment === 'FNO' && (strategy.multiLegs?.length || 0) > 0,
      includeTicks,
    }, signal);
  };

  return (
    <TradingContext.Provider
      value={{
        currentUser,
        allUsers,
        isAuthenticated,
        isAuthModalOpen,
        setIsAuthModalOpen,
        login,
        logout,
        verifyActionPassword,
        changeAccountPassword,
        activeSegment,
        setActiveSegment,
        instruments,
        strategies,
        paperBots,
        tradeHistory,
        aiSuggestions,
        isUpgradeModalOpen,
        setIsUpgradeModalOpen,
        dataBroker,
        setDataBroker,
        activeQuoteSource,
        fyersStatus,
        kotakStatus,
        fyersSessionHealth,
        fyersReloginReason,
        isCheckingFyersSession,
        checkFyersTokenValidity,
        dismissFyersReloginBanner,
        refreshBrokerStatuses,
        dataSourceMode,
        liveFeedError,
        marketSessionOpen,
        setDataSourceMode: () => setDataSourceMode('live'),
        isLiveFeedActive,
        liveFeedLatency,
        isDataManagerOpen,
        setIsDataManagerOpen,
        refreshLiveQuotes,
        fetchHistoricalData,
        fetchHistoricalDataWithMeta,
        algoEngineHalted,
        isKillSwitchModalOpen,
        setIsKillSwitchModalOpen,
        lastRiskAlert,
        clearRiskAlert,
        updateUserProfile,
        updateUserSettings,
        toggleBrokerConnection,
        requestAdminBrokerConnection,
        deployLiveBot,
        killSingleBot,
        executeGlobalKillSwitch,
        resumeAlgoEngine,
        switchUserRole,
        setUserTier,
        addStrategy,
        deployBot,
        pauseBot,
        resumeBot,
        squareOffBot,
        deleteBot,
        updateBot,
        deleteStrategy,
        updateStrategy,
        publishSuggestion,
        runBacktest,
        runTickSimulation,
        selectedInstrument,
        setSelectedInstrument,
      }}
    >
      {children}
    </TradingContext.Provider>
  );
};

export const useTrading = () => {
  const context = useContext(TradingContext);
  if (!context) {
    throw new Error('useTrading must be used within a TradingProvider');
  }
  return context;
};
