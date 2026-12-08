import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateIndianCharges,
  calculateOptionStrike,
  estimateOptionPremium,
  calculateBacktestMetrics,
  canUserDeployBot,
  LOT_SIZES,
  resolveFnoContractDetails,
  createStrategyFromSuggestion,
} from './calculations.ts';

test('Indian brokerage and STT calculations for Equity MIS', () => {
  const result = calculateIndianCharges({
    segment: 'EQUITY',
    buyPrice: 1000,
    sellPrice: 1050,
    quantity: 100,
    productType: 'MIS'
  });

  assert.equal(result.grossPnl, 5000);
  assert.ok(result.totalCharges > 0);
  assert.ok(result.netPnl < result.grossPnl);
  assert.ok(result.brokerage > 0);
  assert.ok(result.stt > 0);
});

test('Indian brokerage for F&O Options charges flat fee and STT on sell turnover', () => {
  const result = calculateIndianCharges({
    segment: 'FNO',
    isOptions: true,
    buyPrice: 120,
    sellPrice: 160,
    quantity: 50 // 2 lots of NIFTY 25
  });

  assert.equal(result.grossPnl, 2000);
  assert.equal(result.brokerage, 40); // 20 buy + 20 sell
  assert.ok(result.stt > 0);
  assert.ok(result.netPnl > 1800 && result.netPnl < 2000);
});

test('F&O option charges use the NSE schedule effective on each order date', () => {
  const beforeRevision = calculateIndianCharges({
    segment: 'FNO', isOptions: true, buyPrice: 100, sellPrice: 120, quantity: 65,
    buyDate: '2026-03-31', sellDate: '2026-03-31', brokeragePerOrder: 20,
  });
  const afterRevision = calculateIndianCharges({
    segment: 'FNO', isOptions: true, buyPrice: 100, sellPrice: 120, quantity: 65,
    buyDate: '2026-04-01', sellDate: '2026-04-01', brokeragePerOrder: 20,
  });

  assert.equal(beforeRevision.stt, 7.8); // 0.10% seller-side premium STT
  assert.equal(afterRevision.stt, 11.7); // 0.15% from 2026-04-01
  assert.equal(afterRevision.exchangeTurnoverCharges, 5.01); // ₹35.03 per lakh on both sides
  assert.equal(afterRevision.stampDuty, 0.2); // 0.003% buyer-side premium stamp duty
  assert.equal(afterRevision.brokerage, 40);
  assert.match(afterRevision.scheduleId || '', /STT_2026_04/);
});

test('F&O charges calculate the buyer and seller levies on their own dates', () => {
  const result = calculateIndianCharges({
    segment: 'FNO', isOptions: true, buyPrice: 80, sellPrice: 100, quantity: 65,
    buyDate: '2026-04-01', sellDate: '2026-03-31', brokeragePerOrder: 10,
  });

  assert.equal(result.stt, 6.5); // Entry sale is still taxed at the pre-April rate.
  assert.equal(result.stampDuty, 0.16); // Exit purchase uses the April 1 buyer duty.
  assert.equal(result.brokerage, 20);
  assert.match(result.scheduleId || '', /STT_PRE_2026_04/);
  assert.match(result.scheduleId || '', /STT_2026_04/);
});

test('F&O Option strike calculation accurately computes ATM, ITM, and OTM strikes', () => {
  // NIFTY spot = 24820, step = 50. ATM = 24800
  const atmCe = calculateOptionStrike('NIFTY', 24820, 'CE', 'ATM');
  assert.equal(atmCe, 24800);

  const itmCe = calculateOptionStrike('NIFTY', 24820, 'CE', 'ITM_1');
  assert.equal(itmCe, 24750); // In the money for CE is lower strike

  const otmCe = calculateOptionStrike('NIFTY', 24820, 'CE', 'OTM_1');
  assert.equal(otmCe, 24850); // Out of the money for CE is higher strike

  const itmPe = calculateOptionStrike('NIFTY', 24820, 'PE', 'ITM_1');
  assert.equal(itmPe, 24850); // In the money for PE is higher strike
});

test('Option premium estimation yields positive extrinsic value', () => {
  const premium = estimateOptionPremium(24800, 24800, 'CE', 3, 0.14);
  assert.ok(premium > 20 && premium < 300);
});

test('Backtest metrics engine accurately computes win rate, net profit, and max drawdown', () => {
  const initialCapital = 100000;
  const sampleTrades = [
    { netPnl: 5000 },
    { netPnl: -2000 },
    { netPnl: 8000 },
    { netPnl: -1000 },
    { netPnl: 4000 },
  ];

  const metrics = calculateBacktestMetrics(initialCapital, sampleTrades);

  assert.equal(metrics.totalTrades, 5);
  assert.equal(metrics.winningTrades, 3);
  assert.equal(metrics.losingTrades, 2);
  assert.equal(metrics.winRate, 60.0);
  assert.equal(metrics.netProfit, 14000);
  assert.equal(metrics.profitFactor, Number((17000 / 3000).toFixed(2))); // 5.67
  assert.equal(metrics.averageTradePnl, 2800); // 14000 / 5
  assert.ok(metrics.equityCurve.length === 6);
  assert.equal(metrics.equityCurve[metrics.equityCurve.length - 1].equity, 114000);
});

test('backtest returns daily Sharpe and calendar summaries from trade exit dates', () => {
  const intraday = [
    { netPnl: 100, grossPnl: 110, brokerageAndTaxes: 10, entryTime: '2026-10-01 09:35 IST', exitTime: '2026-10-01 09:45 IST' },
    { netPnl: -20, grossPnl: -10, brokerageAndTaxes: 10, entryTime: '2026-10-01 10:00 IST', exitTime: '2026-10-01 10:20 IST' },
    { netPnl: -50, grossPnl: -40, brokerageAndTaxes: 10, entryTime: '2026-10-02 09:35 IST', exitTime: '2026-10-02 09:55 IST' },
    { netPnl: 100, grossPnl: 110, brokerageAndTaxes: 10, entryTime: '2026-11-03 09:35 IST', exitTime: '2026-11-03 10:05 IST' },
  ];
  const metrics = calculateBacktestMetrics(10000, intraday);
  const dailyConsolidated = calculateBacktestMetrics(10000, [
    { netPnl: 80, exitTime: '2026-10-01 10:20 IST' },
    { netPnl: -50, exitTime: '2026-10-02 09:55 IST' },
    { netPnl: 100, exitTime: '2026-11-03 10:05 IST' },
  ]);
  assert.equal(metrics.dailyPerformance.length, 3);
  assert.deepEqual(metrics.monthlyPerformance, [
    { period: '2026-10', netPnl: 30 },
    { period: '2026-11', netPnl: 100 },
  ]);
  assert.deepEqual(metrics.yearlyPerformance, [{ period: '2026', netPnl: 130 }]);
  assert.equal(metrics.sharpeRatio, dailyConsolidated.sharpeRatio);
  assert.equal(metrics.grossPnl, 170);
  assert.equal(metrics.totalCharges, 40);
  assert.equal(metrics.expectancy, 32.5);
  assert.equal(metrics.averageWinningTrade, 100);
  assert.equal(metrics.averageLosingTrade, -35);
  assert.equal(metrics.largestWin, 100);
  assert.equal(metrics.largestLoss, -50);
  assert.equal(metrics.rewardRiskRatio, 2.86);
  assert.equal(metrics.maxConsecutiveWins, 1);
  assert.equal(metrics.maxConsecutiveLosses, 2);
  assert.equal(metrics.averageTradeDurationMinutes, 20);
  assert.equal(metrics.dailyPerformance.at(-1)?.equity, 10130);
});

test('resolveFnoContractDetails computes strike, estimated premium and quantity with official lot size', () => {
  const fnoConfig = {
    contractType: 'CE' as const,
    strikeOffset: 'ATM' as const,
    lotSize: 65,
    numLots: 2,
  };
  const details = resolveFnoContractDetails('NIFTY', 24800, fnoConfig);
  assert.equal(details.contractDisplay, 'NIFTY 24800 CE');
  assert.ok(details.initialPrice > 0);
  assert.equal(details.quantity, 130);
});

test('createStrategyFromSuggestion converts AISuggestion into deployable Strategy with official lot size', () => {
  const suggestion = {
    symbol: 'NIFTY',
    segment: 'FNO' as const,
    tradeType: 'Intraday',
    confidenceScore: 88,
    technicalThesis: 'Bullish breakout above VWAP',
    contractDisplay: 'NIFTY 24800 CE',
  };
  const strat = createStrategyFromSuggestion(suggestion);
  assert.equal(strat.symbol, 'NIFTY');
  assert.equal(strat.segment, 'FNO');
  assert.equal(strat.fnoConfig?.contractType, 'CE');
  assert.equal(strat.fnoConfig?.numLots, 2);
  assert.equal(strat.fnoConfig?.lotSize, 65);
  assert.equal(strat.fnoConfig?.quantity, 130);
  assert.ok(strat.indicators.length >= 2);
});

test('Subscription tier bot limits and 3-box capabilities enforce Free, Pro, and Quant Elite restrictions', () => {
  assert.equal(canUserDeployBot(0, 'free').allowed, true);
  assert.equal(canUserDeployBot(1, 'free').allowed, true);
  assert.equal(canUserDeployBot(2, 'free').allowed, false);
  assert.ok(canUserDeployBot(2, 'free').reason?.includes('Starter Free tier is limited'));

  assert.equal(canUserDeployBot(2, 'pro').allowed, true);
  assert.equal(canUserDeployBot(9, 'pro').allowed, true);
  assert.equal(canUserDeployBot(10, 'pro').allowed, false);

  assert.equal(canUserDeployBot(25, 'elite').allowed, true);
});

test('Lot sizes strictly adhere to official SEBI / NSE rules for indices and stocks', () => {
  assert.equal(LOT_SIZES['NIFTY'], 65);
  assert.equal(LOT_SIZES['BANKNIFTY'], 30);
  assert.equal(LOT_SIZES['FINNIFTY'], 60);
  assert.equal(LOT_SIZES['SENSEX'], 20);
  assert.equal(LOT_SIZES['MIDCPNIFTY'], 120);
  assert.equal(LOT_SIZES['RELIANCE'], 250);
  assert.equal(LOT_SIZES['HDFCBANK'], 550);
  assert.equal(LOT_SIZES['TCS'], 175);
  assert.equal(LOT_SIZES['SBIN'], 750);
});

test('getOfficialNseLotSize handles Cash Equity (1 share) vs F&O derivatives correctly', () => {
  import('./calculations.ts').then((mod) => {
    assert.equal(mod.getOfficialNseLotSize('RELIANCE', 'EQUITY'), 1);
    assert.equal(mod.getOfficialNseLotSize('TCS', 'EQUITY'), 1);
    assert.equal(mod.getOfficialNseLotSize('NIFTY', 'FNO'), 65);
    assert.equal(mod.getOfficialNseLotSize('BANKNIFTY', 'FNO'), 30);
    assert.equal(mod.getOfficialNseLotSize('FINNIFTY', 'FNO'), 60);
    assert.equal(mod.getOfficialNseLotSize('SENSEX', 'FNO'), 20);
    assert.equal(mod.getOfficialNseLotSize('MIDCPNIFTY', 'FNO'), 120);
  });
});

test('calculateQuantityAndLots synchronizes Lots and Quantity bidirectionally', () => {
  import('./calculations.ts').then((mod) => {
    // 2 lots of NIFTY (lotSize = 65) => 130 quantity
    const fromLots = mod.calculateQuantityAndLots(2, 'LOTS', 65);
    assert.equal(fromLots.lots, 2);
    assert.equal(fromLots.quantity, 130);

    // 130 quantity of NIFTY => 2 lots
    const fromQty = mod.calculateQuantityAndLots(130, 'QUANTITY', 65);
    assert.equal(fromQty.lots, 2);
    assert.equal(fromQty.quantity, 130);

    // Cash equity (lotSize = 1): 50 quantity => 50 lots, 50 quantity
    const cashEq = mod.calculateQuantityAndLots(50, 'QUANTITY', 1);
    assert.equal(cashEq.lots, 50);
    assert.equal(cashEq.quantity, 50);
  });
});
