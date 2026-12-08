export type MarketSegment = 'EQUITY' | 'FNO';

export type UserRole = 'trader' | 'admin';

export type SubscriptionTier = 'free' | 'pro' | 'elite';

export type ExecutionBrokerProvider =
  | 'zerodha'
  | 'fyers'
  | 'kotak'
  | 'upstox'
  | 'angelone'
  | 'dhan';

export interface UserTradingSettings {
  squareOffOnSlJump: boolean; // "If SL order is jumped, then do you want to square off at the market or not?"
  enforceBuyFirstOrder: boolean;
  defaultProductType?: ProductType;
  maxDailyLossINR?: number;
  emailAlertsEnabled?: boolean;
  telegramAlertsEnabled?: boolean;
  defaultSlippagePercent: number;
  /** Full quoted bid/ask spread assumed when no historical quote data exists. */
  defaultBidAskSpreadPercent?: number;
  /** Per-order brokerage used for modeled backtest/paper charges. */
  defaultBrokeragePerOrder?: number;
  autoSquareOffTime?: string;
  requirePasswordOnKillSwitch?: boolean;
  tradeNotifications?: boolean;
}

export interface UserBrokerConnection {
  broker: ExecutionBrokerProvider;
  clientId: string;
  apiKey: string;
  apiSecret: string;
  isConnected: boolean; // Toggle button Connection with broker On/Off
  adminApproved: boolean; // Admin verification / bridge authorization status
  adminConnectionRequested?: boolean;
  connectionStatus?: 'CONNECTED' | 'DISCONNECTED' | 'PENDING_ADMIN';
  availableLiveMargin: number;
  connectedAt?: string;
  lastConnectedAt?: string;
}

export interface LiveDeployConditions {
  broker?: ExecutionBrokerProvider;
  executionStartTime: string; // e.g. "09:15"
  executionEndTime: string;   // e.g. "15:15"
  productType: ProductType;
  orderType: OrderType;
  capitalAllocated: number;
  maxDailyLoss: number;
  lots: number;
  squareOffOnSlJump?: boolean;
  buyFirstEnforced?: boolean;
  deployedAt?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: UserRole;
  tier: SubscriptionTier;
  virtualBalance: number; // in INR, e.g. 10,00,000
  utilizedMargin: number;
  executionPassword?: string; // Password for confirming live deploy & kill switch
  settings?: UserTradingSettings;
  brokerConnection?: UserBrokerConnection;
  createdAt: string;
  status: 'active' | 'suspended';
}

export type OrderType = 'MARKET' | 'LIMIT';
export type OrderSide = 'BUY' | 'SELL';
export type ProductType = 'MIS' | 'CNC' | 'NRML'; // MIS = Intraday, CNC = Cash delivery, NRML = F&O overnight

export interface FnoConfig {
  contractType: 'CE' | 'PE' | 'FUT';
  strikeOffset: 'ATM' | 'ITM_1' | 'ITM_2' | 'OTM_1' | 'OTM_2';
  strikePrice?: number;
  expiry: string; // e.g. '24-OCT-2024'
  lotSize: number; // Official: 65 for NIFTY, 30 for BANKNIFTY, 60 for FINNIFTY, 20 for SENSEX, 120 for MIDCPNIFTY
  numLots: number;
  quantity?: number;
  inputMode?: 'LOTS' | 'QUANTITY';
}

export interface IndicatorConfig {
  type: 'EMA' | 'SMA' | 'RSI' | 'MACD' | 'SUPERTREND' | 'VWAP' | 'BOLLINGER';
  period: number;
  period2?: number; // for MACD or EMA2
  multiplier?: number; // for Supertrend or Bollinger
}

export interface RuleCondition {
  id: string;
  indicatorA: string; // e.g. 'EMA_9', 'RSI_14', 'PRICE'
  operator: 'CROSSES_ABOVE' | 'CROSSES_BELOW' | 'GREATER_THAN' | 'LESS_THAN' | 'EQUALS';
  indicatorB: string; // e.g. 'EMA_21', 'VALUE_60', 'VWAP'
  thresholdValue?: number;
}

export type StrategyType = 
  | 'MULTI_LEG_OPTIONS' 
  | 'ORB_BREAKOUT' 
  | 'INDICATOR_CROSSOVER' 
  | 'PRICE_ACTION' 
  | 'TIME_BASED';

export type StrikeSelectionType = 
  | 'ATM' 
  | 'ITM_1' | 'ITM_2' | 'ITM_3' | 'ITM_4' | 'ITM_5'
  | 'OTM_1' | 'OTM_2' | 'OTM_3' | 'OTM_4' | 'OTM_5'
  | 'PREMIUM_CLOSEST'  // e.g. Sell INR 25 options
  | 'DELTA_CLOSEST'    // e.g. 0.30 Delta
  | 'POINTS_OFFSET';

export type ExpiryType = 'CURRENT_WEEKLY' | 'NEXT_WEEKLY' | 'CURRENT_MONTHLY' | 'NEXT_MONTHLY';

export interface StrategyOptionLeg {
  id: string;
  name?: string;
  action: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE' | 'FUT';
  expiryType: ExpiryType; // e.g. NEXT_WEEKLY for "current +1 expiry"
  strikeSelection: StrikeSelectionType;
  targetPremium?: number; // e.g. 25 for "Sell INR 25 options"
  targetDelta?: number;
  strikePrice?: number; // exact strike used when strikeSelection is POINTS_OFFSET
  strikeOffset?: string;
  lots: number;
  lotSize: number;
  quantity: number;
  stopLossType?: 'POINTS' | 'PERCENT' | 'PREMIUM_PRICE'; // e.g. 'PREMIUM_PRICE' when price increases to 30
  stopLossValue?: number; // e.g. 30
  takeProfitType?: 'POINTS' | 'PERCENT' | 'PREMIUM_PRICE';
  takeProfitValue?: number;
  trailingSlEnabled?: boolean;
  trailingSlValue?: number;
  /** Optional trigger/lock/step model used by the institutional leg builder. */
  trailingSlType?: 'POINTS' | 'PERCENT';
  trailingSlTrigger?: number;
  trailingSlLockAt?: number;
  trailingSlStepGain?: number;
  trailingSlStepTrail?: number;
  reEntryMode?: 'ASAP' | 'RE_COST' | 'RE_EXECUTE' | 'NONE';
  maxReEntries?: number; // e.g. 99 for continuous repeating
}

export interface OrbBreakoutConfig {
  enabled: boolean;
  rangeStartTime: string; // "09:15"
  rangeEndTime: string;   // "09:30"
  referenceCandleTimeframe: '15m' | '5m' | '30m';
  breakoutType: 'HIGH_LOW_BREAKOUT' | 'HIGH_ONLY' | 'LOW_ONLY';
  upperBreakoutAction: 'BUY_CE' | 'BUY_FUT' | 'SELL_PE';
  lowerBreakdownAction: 'BUY_PE' | 'SELL_FUT' | 'SELL_CE';
  strikeOffset: 'ATM' | 'ITM_1' | 'OTM_1';
  lots: number;
  sameDaySquareOff: boolean;
  squareOffTime: string; // "15:15"
}

export interface StrategyAdjustmentRule {
  triggerType: 'ANY_LEG_PRICE_REACHED' | 'PORTFOLIO_MTM_LOSS' | 'PORTFOLIO_MTM_PROFIT' | 'TIME_ELAPSED';
  triggerValue: number; // e.g. 30 for "price increases to 30"
  actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER' | 'SQUARE_OFF_ALL' | 'SQUARE_OFF_LEG' | 'TRAIL_SL';
  reEntryMode: 'ASAP_SAME_RULE' | 'RE_COST' | 'NONE';
  continuousRepeat: boolean; // "continue repeating the same"
  maxRepeats?: number;
}

export type SegmentCategory = 'INDEX_FNO' | 'STOCKS_CASH_FNO';
export type UnderlyingSource = 'CASH' | 'FUTURES';
export type ExecutionProductMode = 'Intraday' | 'BTST' | 'Positional';
export type SquareOffMode = 'PARTIAL' | 'COMPLETE';
export type BreakEvenScope = 'ALL_LEGS' | 'SL_LEGS';
export type OverallRiskType = 'MAX_AMOUNT' | 'PERCENT' | 'POINTS';
export type OverallMomentumType = 'ANY_LEG_PRICE' | 'POINTS_UP' | 'POINTS_DOWN' | 'PERCENT';
export type ReentryModeType = 'RE_ASAP' | 'RE_COST' | 'RE_EXECUTE';
export type TrailingOptionMode = 'LOCK' | 'LOCK_AND_TRAIL' | 'TRAIL_SL';

export interface AlgoBacktestParams {
  segmentTab: SegmentCategory;
  underlyingFrom: UnderlyingSource;
  strategyMode: ExecutionProductMode;
  entryTime: string;
  exitTime: string;
  noReentryAfterEnabled: boolean;
  noReentryAfterTime: string;
  stopMonitoringAfterEnabled: boolean;
  stopMonitoringAfterTime: string;
  squareOffMode: SquareOffMode;
  trailSlToBreakEven: boolean;
  breakEvenScope: BreakEvenScope;
  overallStopLoss: {
    enabled: boolean;
    type: OverallRiskType;
    value: number;
  };
  overallTarget: {
    enabled: boolean;
    type: OverallRiskType;
    value: number;
  };
  overallMomentum: {
    enabled: boolean;
    type: OverallMomentumType;
    value: number;
  };
  overallReentryOnSl: {
    enabled: boolean;
    mode: ReentryModeType;
    maxCount: number;
  };
  overallReentryOnTarget: {
    enabled: boolean;
    mode: ReentryModeType;
    maxCount: number;
  };
  trailingOptions: {
    enabled: boolean;
    mode: TrailingOptionMode;
    ifProfitReaches: number;
    lockProfit: number;
    increaseProfitBy: number;
    trailBy: number;
  };
  startDate: string;
  endDate: string;
}

export interface Strategy {
  id: string;
  name: string;
  description: string;
  segment: MarketSegment;
  symbol: string; // 'NIFTY', 'BANKNIFTY', 'RELIANCE', etc.
  timeframe: '1m' | '5m' | '15m' | '1h' | '1D' | `${number}m` | '30m' | '4h' | '1w';
  productType: ProductType;
  strategyType?: StrategyType;
  promptOriginal?: string;
  promptMeta?: {
    entryTime: string;
    exitTime: string;
    timeZone: 'Asia/Kolkata';
    noReentryAfter?: string;
    stopMonitoringAfter?: string;
    trigger?: {
      value: number;
      operator: 'CROSSES_ABOVE' | 'CROSSES_BELOW' | 'AT_OR_ABOVE';
      source: 'PRICE' | 'OPTION_PREMIUM';
      kind: 'CROSS' | 'THRESHOLD';
      watch: boolean;
    };
  };
  indicators: IndicatorConfig[];
  entryRules: RuleCondition[];
  exitRules: RuleCondition[];
  /** Defaults to OR for strategies saved before rule-combination controls existed. */
  entryRuleLogic?: 'AND' | 'OR';
  /** Defaults to OR so any configured exit condition can close an open position. */
  exitRuleLogic?: 'AND' | 'OR';
  stopLossPercent: number; // e.g. 0.8% or points
  targetPercent: number;   // e.g. 1.6% or points
  trailingStopLossPercent?: number;
  autoSquareOffTime?: string; // '15:15'
  equityShares?: number;
  fnoConfig?: FnoConfig;
  multiLegs?: StrategyOptionLeg[];
  orbConfig?: OrbBreakoutConfig;
  adjustmentRules?: StrategyAdjustmentRule[];
  backtestConfig?: AlgoBacktestParams;
  isPreDeployed?: boolean;
  createdAt: string;
}

export type BotStatus = 'active' | 'paused' | 'stopped';

/** A paper option leg is tied to one exact current contract and quote stream. */
export interface PaperOptionPosition {
  legId: string;
  action: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  expiryFlag: 'W' | 'M';
  securityId: string;
  exchangeSegment: string;
  tradingSymbol: string;
  expiryDate: string;
  strike: number;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  target: number;
  bestPrice?: number;
  entryTime: string;
  quoteUpdatedAt: string;
}

export interface PaperBot {
  id: string;
  strategyId: string;
  strategyName: string;
  userId: string;
  userName: string;
  segment: MarketSegment;
  symbol: string;
  contractDisplay: string; // e.g. 'NIFTY 24500 CE' or 'TATAMOTORS'
  status: BotStatus;
  executionMode?: 'PAPER' | 'LIVE_BROKER';
  executionBroker?: ExecutionBrokerProvider;
  liveConditions?: LiveDeployConditions;
  orderSequenceLog?: string[];
  killedIndividually?: boolean;
  killedAt?: string;
  allocatedCapital: number;
  requiredMargin?: number;
  /** Realized net P&L accumulated by the persistent paper execution engine. */
  realizedPnl?: number;
  /** Highest net open P&L in the current paper position, used by lock/trailing risk. */
  openPnlPeak?: number;
  /** Timestamp of the last server-owned paper execution update. */
  runtimeUpdatedAt?: number;
  /** Timestamp of the latest completed strategy candle processed by the server. */
  lastProcessedCandleAt?: number;
  /** Timestamp of the last user-initiated pause, resume, or stop command. */
  controlUpdatedAt?: number;
  reentriesAfterSl?: number;
  reentriesAfterTarget?: number;
  adjustmentReentries?: number;
  pendingAdjustmentReentry?: boolean;
  currentPnl: number;
  currentPnlPercent: number;
  tradesCount: number;
  winCount: number;
  activePosition?: {
    side: OrderSide;
    entryPrice: number;
    currentPrice: number;
    quantity: number;
    stopLoss: number;
    target: number;
    entryTime: string;
    bestPrice?: number;
  };
  /** Exact contract legs for an open multi-leg F&O paper position. */
  activeOptionPositions?: PaperOptionPosition[];
  createdAt: string;
}

export interface ExecutedTrade {
  id: string;
  botId: string;
  strategyName: string;
  segment: MarketSegment;
  symbol: string;
  contractDisplay: string;
  side: OrderSide;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  grossPnl: number;
  brokerageAndTaxes: number;
  netPnl: number;
  chargeBreakdown?: {
    brokerage: number;
    stt: number;
    exchangeTurnoverCharges: number;
    gst: number;
    sebiCharges: number;
    stampDuty: number;
    totalCharges: number;
    scheduleId?: string;
    usesEstimatedLegacyExchangeRates?: boolean;
  };
  entryTime: string;
  exitTime: string;
  status: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF';
  optionLegs?: Array<{
    legId: string;
    contract: string;
    exitContract?: string;
    action: 'BUY' | 'SELL';
    quantity: number;
    optionType?: 'CE' | 'PE' | 'FUT';
    strike?: number;
    expiryDate?: string;
    entryReferencePrice?: number;
    exitReferencePrice?: number;
    entryPrice: number;
    exitPrice: number;
    grossPnl: number;
    charges: number;
    chargeBreakdown?: ExecutedTrade['chargeBreakdown'];
  }>;
}

export interface BacktestMetrics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number; // percentage
  netProfit: number;
  netProfitPercent: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  averageTradePnl: number;
  grossPnl?: number;
  totalCharges?: number;
  averageWinningTrade?: number;
  averageLosingTrade?: number;
  largestWin?: number;
  largestLoss?: number;
  expectancy?: number;
  rewardRiskRatio?: number;
  maxConsecutiveWins?: number;
  maxConsecutiveLosses?: number;
  averageTradeDurationMinutes?: number;
  dailyPerformance?: Array<{ period: string; netPnl: number; equity: number }>;
  monthlyPerformance?: Array<{ period: string; netPnl: number }>;
  yearlyPerformance?: Array<{ period: string; netPnl: number }>;
  marginRejectionsCount?: number;
  slJumpsTriggered?: number;
  slJumpsWaited?: number;
  buyFirstSequenceApplied?: boolean;
  executionOrderNotes?: string[];
  equityCurve: { timestamp: string; equity: number; drawdown: number }[];
  trades: ExecutedTrade[];
}

export interface AISuggestion {
  id: string;
  segment: MarketSegment;
  symbol: string;
  contractDisplay: string;
  direction: 'BUY' | 'SELL';
  tradeType: 'Swing' | 'Intraday';
  timeHorizon: string; // e.g. '1-3 Days' or 'Session MIS'
  confidenceScore: number; // 0-100
  entryRange: string;
  target1: number;
  target2: number;
  stopLoss: number;
  riskRewardRatio: string;
  technicalThesis: string;
  confluenceFactors: string[];
  status: 'ACTIVE' | 'HIT_TARGET' | 'EXPIRED';
  publishedAt: string;
}

export interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Provider contract label that produced this candle, when applicable. */
  contractSymbol?: string;
  /** Exact option tuple metadata from a stored rolling Dhan candle. */
  underlying?: string;
  optionType?: 'CE' | 'PE';
  expiryCycle?: 'WEEKLY' | 'MONTHLY' | 'UNKNOWN';
  expiryStep?: 0 | 1;
  atmOffset?: number;
  dataSource?: string;
  expiryDate?: string;
  strike?: number;
  underlyingSpot?: number;
  iv?: number;
  openInterest?: number;
}

export type { SimulationTick, SimulationResult } from '../core/backtestEngine';
