import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderLegsBuyFirst,
  buildSequencedOrderPlan,
  estimateStrategyRequiredMargin,
  validateTradeMargin,
  validateLiveDeployEligibility,
  evaluateSlJumpProtection,
  analyzeStrategyDataInterval,
} from './executionGuards';
import { generateSimulationTimeline } from './backtestEngine';
import { Strategy, UserProfile, Candle } from '../types/trading';

const makeEliteUser = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  id: 'u-elite',
  name: 'Vikram Elite',
  email: 'elite@algotrade.in',
  role: 'trader',
  tier: 'elite',
  virtualBalance: 2500000,
  utilizedMargin: 0,
  executionPassword: 'password123',
  brokerConnection: {
    broker: 'fyers',
    clientId: 'FY12345',
    apiKey: 'KEY123',
    apiSecret: 'SEC123',
    isConnected: true,
    adminApproved: true,
    connectionStatus: 'CONNECTED',
    availableLiveMargin: 1500000,
  },
  createdAt: '2026-10-01T09:00:00Z',
  status: 'active',
  ...overrides,
});

const makeIronFlyStrategy = (): Strategy => ({
  id: 'strat-ironfly',
  name: 'NIFTY Iron Fly',
  description: 'Multi-leg Iron Fly with SELL entered before BUY in prompt array',
  segment: 'FNO',
  symbol: 'NIFTY',
  timeframe: '5m',
  productType: 'MIS',
  strategyType: 'MULTI_LEG_OPTIONS',
  indicators: [],
  entryRules: [],
  exitRules: [],
  stopLossPercent: 15,
  targetPercent: 30,
  multiLegs: [
    {
      id: 'sell-ce',
      action: 'SELL',
      optionType: 'CE',
      expiryType: 'CURRENT_WEEKLY',
      strikeSelection: 'ATM',
      targetPremium: 120,
      lots: 2,
      lotSize: 65,
      quantity: 130,
    },
    {
      id: 'sell-pe',
      action: 'SELL',
      optionType: 'PE',
      expiryType: 'CURRENT_WEEKLY',
      strikeSelection: 'ATM',
      targetPremium: 120,
      lots: 2,
      lotSize: 65,
      quantity: 130,
    },
    {
      id: 'buy-ce-wing',
      action: 'BUY',
      optionType: 'CE',
      expiryType: 'CURRENT_WEEKLY',
      strikeSelection: 'OTM_2',
      targetPremium: 25,
      lots: 2,
      lotSize: 65,
      quantity: 130,
    },
    {
      id: 'buy-pe-wing',
      action: 'BUY',
      optionType: 'PE',
      expiryType: 'CURRENT_WEEKLY',
      strikeSelection: 'OTM_2',
      targetPremium: 25,
      lots: 2,
      lotSize: 65,
      quantity: 130,
    },
  ],
  createdAt: '2026-10-01T09:00:00Z',
});

test('Rule 8: Always executes BUY legs strictly before SELL legs', () => {
  const strat = makeIronFlyStrategy();
  const ordered = orderLegsBuyFirst(strat.multiLegs!);
  assert.equal(ordered[0].action, 'BUY');
  assert.equal(ordered[1].action, 'BUY');
  assert.equal(ordered[2].action, 'SELL');
  assert.equal(ordered[3].action, 'SELL');

  const plan = buildSequencedOrderPlan(strat, 24800);
  assert.deepEqual(
    plan.map((p) => p.action),
    ['BUY', 'BUY', 'SELL', 'SELL']
  );
});

test('exact strike legs are shown accurately and used by the margin estimate', () => {
  const strategy = makeIronFlyStrategy();
  strategy.multiLegs = [{
    id: 'exact-short-ce', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
    strikeSelection: 'POINTS_OFFSET', strikePrice: 25200, targetPremium: 100, lots: 1, lotSize: 65, quantity: 65,
  }];
  const plan = buildSequencedOrderPlan(strategy, 25000);
  assert.match(plan[0].label, /strike 25200/);
  const exactMargin = estimateStrategyRequiredMargin(strategy, 25000);
  const atmMargin = estimateStrategyRequiredMargin({
    ...strategy,
    multiLegs: [{ ...strategy.multiLegs![0], strikeSelection: 'ATM', strikePrice: undefined }],
  }, 25000);
  assert.notEqual(exactMargin, atmMargin);
  assert.throws(() => estimateStrategyRequiredMargin({
    ...strategy,
    multiLegs: [{ ...strategy.multiLegs![0], strikePrice: undefined }],
  }, 25000), /valid strike for margin estimation/);
});

test('Rule 7: Insufficient margin blocks both virtual paper and real broker trades', () => {
  const paperReject = validateTradeMargin({
    requiredMargin: 250000,
    availableMargin: 90000,
    tradeKind: 'VIRTUAL_PAPER',
    symbol: 'NIFTY',
  });
  assert.equal(paperReject.allowed, false);
  assert.equal(paperReject.shortfall, 160000);
  assert.match(paperReject.reason || '', /Insufficient Margin/);

  const brokerReject = validateTradeMargin({
    requiredMargin: 500000,
    availableMargin: 320000,
    tradeKind: 'REAL_BROKER',
    symbol: 'BANKNIFTY',
  });
  assert.equal(brokerReject.allowed, false);
  assert.match(brokerReject.reason || '', /Real Broker Trade/);
});

test('Rules 4 & 5: Live deploy gates Elite tier, Admin broker approval, Broker toggle ON, and password', () => {
  const strat = makeIronFlyStrategy();

  // Free/Pro rejected
  const proCheck = validateLiveDeployEligibility({
    user: makeEliteUser({ tier: 'pro' }),
    strategy: strat,
    spotPrice: 24800,
    algoEngineHalted: false,
  });
  assert.equal(proCheck.allowed, false);
  assert.equal(proCheck.code, 'UPGRADE_ELITE_REQUIRED');

  // Unapproved broker prompts user to contact admin & connect broker
  const adminPendingCheck = validateLiveDeployEligibility({
    user: makeEliteUser({
      brokerConnection: {
        broker: 'fyers',
        clientId: 'FY1',
        apiKey: 'K',
        apiSecret: 'S',
        isConnected: true,
        adminApproved: false,
        connectionStatus: 'PENDING_ADMIN',
        availableLiveMargin: 1000000,
      },
    }),
    strategy: strat,
    spotPrice: 24800,
    algoEngineHalted: false,
  });
  assert.equal(adminPendingCheck.allowed, false);
  assert.equal(adminPendingCheck.code, 'CONTACT_ADMIN_CONNECT_BROKER');

  // Toggle OFF blocks execution even if admin approved
  const toggleOffCheck = validateLiveDeployEligibility({
    user: makeEliteUser({
      brokerConnection: {
        broker: 'fyers',
        clientId: 'FY1',
        apiKey: 'K',
        apiSecret: 'S',
        isConnected: false,
        adminApproved: true,
        connectionStatus: 'DISCONNECTED',
        availableLiveMargin: 1000000,
      },
    }),
    strategy: strat,
    spotPrice: 24800,
    algoEngineHalted: false,
  });
  assert.equal(toggleOffCheck.allowed, false);
  assert.equal(toggleOffCheck.code, 'BROKER_CONNECTION_OFF');

  // Invalid password rejected
  const badPass = validateLiveDeployEligibility({
    user: makeEliteUser(),
    strategy: strat,
    spotPrice: 24800,
    algoEngineHalted: false,
    requirePasswordCheck: true,
    password: 'wrong-password',
  });
  assert.equal(badPass.allowed, false);
  assert.equal(badPass.code, 'INVALID_PASSWORD');

  // Valid Elite user + connected + password -> allowed with BUY-first plan
  const valid = validateLiveDeployEligibility({
    user: makeEliteUser(),
    strategy: strat,
    spotPrice: 24800,
    algoEngineHalted: false,
    requirePasswordCheck: true,
    password: 'password123',
  });
  assert.equal(valid.allowed, true);
  assert.equal(valid.sequencedOrders?.[0].action, 'BUY');
});

test('Rule 2: SL Jumped setting toggles between Market Square-Off and Waiting Limit', () => {
  const gappedCandle: Candle = {
    time: '2026-11-10',
    timestamp: Date.now(),
    open: 94.0,
    high: 96.0,
    low: 92.0,
    close: 93.0,
    volume: 100000,
  };

  const marketExit = evaluateSlJumpProtection({
    side: 'BUY',
    stopLossPrice: 100,
    candle: gappedCandle,
    squareOffOnSlJump: true,
  });
  assert.equal(marketExit.triggered, true);
  assert.equal(marketExit.jumpedPastStop, true);
  assert.equal(marketExit.actionTaken, 'MARKET_SQUARE_OFF');

  const limitWait = evaluateSlJumpProtection({
    side: 'BUY',
    stopLossPrice: 100,
    candle: gappedCandle,
    squareOffOnSlJump: false,
  });
  assert.equal(limitWait.triggered, false);
  assert.equal(limitWait.jumpedPastStop, true);
  assert.equal(limitWait.actionTaken, 'LIMIT_ORDER_PENDING');
});

test('Rule 7 & 8 in Backtest Engine: Blocks underfunded entries cleanly', () => {
  const candles: Candle[] = Array.from({ length: 20 }, (_, i) => ({
    time: `2026-10-${String(i + 1).padStart(2, '0')}`,
    timestamp: Date.now() + i * 86400000,
    open: 24800,
    high: 24950,
    low: 24750,
    close: 24850 + i * 10,
    volume: 500000,
  }));

  const res = generateSimulationTimeline(makeIronFlyStrategy(), candles, {
    initialCapital: 500, // Deliberately way below required NIFTY margin
    enforceMarginCheck: true,
    allowSyntheticFnoFixtures: true,
  });

  assert.equal(res.metrics.totalTrades, 0);
  assert.ok((res.metrics.marginRejectionsCount || 0) > 0);
  assert.equal(res.metrics.buyFirstSequenceApplied, true);
});

test('Rule 10: Admin interval diagnostics detects missing cache and horizon clamps', () => {
  const horizonDiag = analyzeStrategyDataInterval({
    strategy: { id: 's1', name: 'ORB NIFTY', symbol: 'NIFTY', segment: 'FNO' },
    interval: '15m',
    range: '1y',
    dataBroker: 'fyers',
    fyersConfigured: true,
    cacheMeta: null,
  });
  assert.equal(horizonDiag.errorCode, 'INTRADAY_HORIZON_EXCEEDED');
  assert.equal(horizonDiag.status, 'DEGRADED');

  const missingDiag = analyzeStrategyDataInterval({
    strategy: { id: 's2', name: 'Swing TCS', symbol: 'TCS', segment: 'EQUITY' },
    interval: '1d',
    range: '1y',
    dataBroker: 'yahoo',
    fyersConfigured: false,
    cacheMeta: null,
  });
  assert.equal(missingDiag.errorCode, 'MISSING_CACHE_FILE');
  assert.equal(missingDiag.status, 'DATA_UNAVAILABLE');
});
