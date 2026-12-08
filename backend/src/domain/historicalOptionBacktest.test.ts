import test from 'node:test';
import assert from 'node:assert/strict';
import { expiryForStoredSession, filterVerifiedOptionContractCandles, findMissingExpectedCandles, findMissingExpectedTimestamps, selectStoredOptionCandlesForLeg } from './historicalOptionBacktest';
import { generateSimulationTimeline } from './backtestEngine';
import type { Strategy,Candle } from '../types/trading';
import { calculateBlackScholes } from './blackScholes';
import { expectedNseSessionCandles } from './nseTradingSessions';
import { dhanRollingContractIdentity } from './historicalIndexExpiryCalendar';

const base = { time:'2024-01-02 09:15',timestamp:1704186900000,expiryDate:'2024-01-04',optionType:'CE',atmOffset:0,
  open:100,high:102,low:99,close:101,volume:20,dataSource:'fyers-expired',underlyingSpot:22001,strike:22000 };

test('expected-minute audit reports exact missing timestamps without inferring coverage from row counts',()=>{
  assert.deepEqual(findMissingExpectedTimestamps([3,1,2,2],[3,1]),[2]);
  assert.deepEqual(findMissingExpectedTimestamps([3,1,2],[3,1,2]),[]);
  const session=expectedNseSessionCandles(['2026-11-02']);
  assert.equal(session.length,375);
  assert.deepEqual(findMissingExpectedTimestamps(session.map(candle=>candle.timestamp),session.filter((_,index)=>index!==5).map(candle=>candle.timestamp)),
    [session[5].timestamp]);
});

test('missing-candle audit retains exact expected IST candle rows in chronological order',()=>{
  const session=expectedNseSessionCandles(['2026-11-02']);
  const [expected,middle,later]=session;
  const missing=findMissingExpectedCandles([later,expected,middle],[middle.timestamp]);
  assert.deepEqual(missing,[expected,later]);
});

test('stored option selection matches strike, side, expiry and spot timestamp',()=>{
  const result=selectStoredOptionCandlesForLeg({rows:[base,{...base,strike:22050},{...base,optionType:'PE'},{...base,expiryDate:'2024-01-11'}],
    spotCandles:[{time:base.time,timestamp:base.timestamp,open:22001,high:22005,low:21999,close:22001,volume:100}],
    strikeInterval:50,offset:0,optionType:'CE',expectedExpiryAt:()=>base.expiryDate});
  assert.equal(result.length,1);
  assert.equal(result[0].strike,22000);
  assert.equal(result[0].expiryDate,'2024-01-04');
});

test('legacy calendar-only Dhan rolling rows are excluded without provider selector provenance',()=>{
  const timestamp=Date.parse('2026-11-12T09:29:00+05:30');
  const expiryDate='2026-11-17';
  const providerContractId=`DHAN_ROLLING_INFERRED:NSE_CALENDAR_INFERENCE_V1:NIFTY:WEEKLY:0:${expiryDate}:WEEKLY:0:PE:3`;
  const row={...base,time:'2026-11-12 09:29',timestamp,optionType:'PE',atmOffset:3,strike:25450,underlyingSpot:25325,
    expiryDate,expiryCycle:'WEEKLY' as const,expiryStep:0,dataSource:'dhan-rolling',providerContractId};
  const spot:Candle={time:row.time,timestamp,open:25325,high:25325,low:25325,close:25325,volume:1};
  const result=selectStoredOptionCandlesForLeg({rows:[row],spotCandles:[spot],strikeInterval:50,offset:3,optionType:'PE',
    expiryCycle:'WEEKLY',expiryStep:0,expectedExpiryAt:()=>expiryDate});
  assert.deepEqual(result,[]);
});

test('Dhan rolling candles are usable when returned strike and expiry selector resolve one exact contract tuple',()=>{
  const timestamp=Date.parse('2026-11-12T09:29:00+05:30');
  const expiryDate='2026-11-17';
  const providerContractId=dhanRollingContractIdentity({sessionDate:'2026-11-12',symbol:'NIFTY',cycle:'WEEKLY',expiryStep:0,optionType:'PE',atmOffset:3});
  assert.ok(providerContractId);
  const row={...base,underlying:'NIFTY',time:'2026-11-12 09:29',timestamp,optionType:'PE',atmOffset:3,strike:25450,underlyingSpot:25325,
    expiryDate,expiryCycle:'WEEKLY' as const,expiryStep:0 as const,dataSource:'dhan-rolling',providerContractId};
  const spot:Candle={time:row.time,timestamp,open:25325,high:25325,low:25325,close:25325,volume:1};
  const result=selectStoredOptionCandlesForLeg({rows:[row],spotCandles:[spot],strikeInterval:50,offset:3,optionType:'PE',expiryCycle:'WEEKLY',expiryStep:0,
    expectedExpiryAt:()=>expiryDate});
  assert.equal(result.length,1);
  assert.equal(result[0].strike,25450);
  assert.equal(result[0].expiryDate,expiryDate);
  const verified=filterVerifiedOptionContractCandles({candles:result,expectedStrikeAt:()=>25450,expectedExpiryAt:()=>expiryDate});
  assert.equal(verified.length,1);
});

test('ambiguous duplicate contracts at a timestamp are excluded',()=>{
  const result=selectStoredOptionCandlesForLeg({rows:[base,{...base,close:104}],
    spotCandles:[{time:base.time,timestamp:base.timestamp,open:22001,high:22005,low:21999,close:22001,volume:100}],
    strikeInterval:50,offset:0,optionType:'CE',expectedExpiryAt:()=>base.expiryDate});
  assert.deepEqual(result,[]);
});

test('exact strike selection matches the configured contract without substituting a rolling ATM strike',()=>{
  const exact={...base,strike:21900,providerContractId:'NIFTY 2024-01-04 CE 21900'};
  const rolling={...base,strike:22000,providerContractId:'NIFTY 2024-01-04 CE 22000'};
  const result=selectStoredOptionCandlesForLeg({rows:[exact,rolling],spotCandles:[],strikeInterval:50,offset:0,exactStrike:21900,
    optionType:'CE',expectedExpiryAt:()=>base.expiryDate});
  assert.equal(result.length,1);
  assert.equal(result[0].strike,21900);
  assert.equal(result[0].contractSymbol,exact.providerContractId);
});

test('exact strike selection excludes duplicate rows for the selected contract',()=>{
  const exact={...base,strike:21900};
  const result=selectStoredOptionCandlesForLeg({rows:[exact,{...exact,close:104}],spotCandles:[],strikeInterval:50,offset:0,exactStrike:21900,
    optionType:'CE',expectedExpiryAt:()=>base.expiryDate});
  assert.deepEqual(result,[]);
});

test('historical closest-premium selection chooses the nearest archived candidate at each timestamp', () => {
  const result = selectStoredOptionCandlesForLeg({ rows: [
    { ...base, close: 102, strike: 22000 }, { ...base, close: 31, strike: 22050 }, { ...base, close: 55, strike: 21950 },
  ], spotCandles: [],
  strikeInterval: 50, offset: 0, optionType: 'CE', expectedExpiryAt: () => base.expiryDate,
  selection: { type: 'PREMIUM_CLOSEST', targetPremium: 30 } });
  assert.equal(result.length, 1);
  assert.equal(result[0].strike, 22050);
  assert.equal(result[0].close, 31);
});

test('historical closest-delta selection derives delta from archived IV and fails closed without it', () => {
  const spot = 22001;
  const ivRows = [
    { ...base, strike: 22000, impliedVolatilityPercent: 14 },
    { ...base, strike: 22050, impliedVolatilityPercent: 28 },
  ];
  const expiryTimestamp = Date.parse(`${base.expiryDate}T15:30:00+05:30`);
  const targetDelta = calculateBlackScholes(spot, 22050, (expiryTimestamp - base.timestamp) / (365 * 24 * 60 * 60 * 1000), 0.28, 0.065, 'CE').delta;
  const input = { rows: ivRows, spotCandles: [],
    strikeInterval: 50, offset: 0, optionType: 'CE' as const, expectedExpiryAt: () => base.expiryDate,
    selection: { type: 'DELTA_CLOSEST' as const, targetDelta } };
  const selected = selectStoredOptionCandlesForLeg(input);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].strike, 22050);
  assert.equal(selected[0].iv, 28);
  assert.deepEqual(selectStoredOptionCandlesForLeg({ ...input, rows: [{ ...ivRows[0], impliedVolatilityPercent: undefined }, { ...ivRows[1], impliedVolatilityPercent: undefined }] }), []);
});

test('contract validation drops candles with missing, mismatched strike, or mismatched expiry metadata',()=>{
  const candles=[
    {...base},
    {...base,strike:21950},
    {...base,expiryDate:undefined},
    {...base,strike:undefined},
    {...base,expiryDate:'2024-01-11'},
  ];
  const result=filterVerifiedOptionContractCandles({candles,expectedStrikeAt:()=>22000,expectedExpiryAt:()=>base.expiryDate});
  assert.equal(result.length,1);
  assert.equal(result[0].strike,22000);
  assert.equal(result[0].expiryDate,base.expiryDate);
});

test('stored historical contracts resolve nearest and next expiries as dates roll past an expiry',()=>{
  const rows = [
    { ...base, time:'2026-11-16 09:15', expiryDate:'2026-11-17', expiryStep:0 as const, expiryCycle:'WEEKLY' as const, dataSource:'fyers-expired' },
    { ...base, time:'2026-11-16 09:15', expiryDate:'2026-11-24', expiryStep:1 as const, expiryCycle:'WEEKLY' as const, dataSource:'fyers-expired' },
    { ...base, time:'2026-11-18 09:15', expiryDate:'2026-11-24', expiryStep:0 as const, expiryCycle:'WEEKLY' as const, dataSource:'fyers-expired' },
    { ...base, time:'2026-11-18 09:15', expiryDate:'2026-12-01', expiryStep:1 as const, expiryCycle:'WEEKLY' as const, dataSource:'fyers-expired' },
    { ...base, time:'2026-11-16 09:15', expiryDate:'2026-11-24', expiryStep:0 as const, expiryCycle:'MONTHLY' as const, dataSource:'fyers-expired' },
    { ...base, time:'2026-11-16 09:15', expiryDate:'2026-12-29', expiryStep:1 as const, expiryCycle:'MONTHLY' as const, dataSource:'fyers-expired' },
  ];
  assert.equal(expiryForStoredSession('2026-11-16','WEEKLY',0,rows), '2026-11-17');
  assert.equal(expiryForStoredSession('2026-11-16','WEEKLY',1,rows), '2026-11-24');
  assert.equal(expiryForStoredSession('2026-11-18','WEEKLY',0,rows), '2026-11-24');
  assert.equal(expiryForStoredSession('2026-11-18','WEEKLY',1,rows), '2026-12-01');
  assert.equal(expiryForStoredSession('2026-11-16','MONTHLY',0,rows), '2026-11-24');
  assert.equal(expiryForStoredSession('2026-11-16','MONTHLY',1,rows), '2026-12-29');
});

test('contract verification fails closed without an expected expiry and rejects rolling expiry markers',()=>{
  const candle: Candle = { ...base, strike: 22000, expiryDate: '2026-01-08' };
  assert.deepEqual(filterVerifiedOptionContractCandles({candles:[candle],expectedStrikeAt:()=>22000,expectedExpiryAt:()=>null}), []);
  const rolling: Candle = { ...candle, expiryDate: 'ROLLING_WEEKLY_1', contractSymbol: 'DHAN_ROLLING:WEEKLY:1:CE:0' };
  assert.deepEqual(filterVerifiedOptionContractCandles({candles:[rolling],expectedStrikeAt:()=>22000,expectedExpiryAt:()=>base.expiryDate,
    rollingExpiryMarker:'ROLLING_WEEKLY_1'}), []);
  assert.deepEqual(filterVerifiedOptionContractCandles({candles:[{...rolling,contractSymbol:'NIFTY CE 22000'}],expectedStrikeAt:()=>22000,
    expectedExpiryAt:()=>null,rollingExpiryMarker:'ROLLING_WEEKLY_1'}), []);
  assert.deepEqual(filterVerifiedOptionContractCandles({candles:[{...candle,contractSymbol:'DHAN_ROLLING:WEEKLY:0:CE:0'}],expectedStrikeAt:()=>22000,
    expectedExpiryAt:()=>base.expiryDate}),[],'a rolling response stays unresolved even if an old row carries a guessed concrete expiry');
});

test('stored option selection excludes unresolved rolling and unknown-cycle candles',()=>{
  const exact={...base,expiryCycle:'WEEKLY' as const};
  const rolling={...exact,expiryDate:'2024-01-04',dataSource:'dhan-rolling'};
  const unknown={...exact,expiryCycle:'UNKNOWN' as const};
  const result=selectStoredOptionCandlesForLeg({rows:[rolling,unknown,exact],spotCandles:[],strikeInterval:50,offset:0,exactStrike:22000,
    optionType:'CE',expiryCycle:'WEEKLY',expectedExpiryAt:()=>base.expiryDate,rollingExpiryMarker:'ROLLING_WEEKLY_0'});
  assert.equal(result.length,1);
  assert.equal(result[0].expiryDate,base.expiryDate);
});

test('Dhan rolling identity requires the exact calendar and provider expiry selector',()=>{
  const providerContractId='DHAN_ROLLING_INFERRED:NSE_CALENDAR_INFERENCE_V1:NIFTY:WEEKLY:0:2026-11-09:WEEKLY:0:CE:0';
  const exactProviderContractId=dhanRollingContractIdentity({sessionDate:'2026-11-05',symbol:'NIFTY',cycle:'WEEKLY',expiryStep:0,optionType:'CE',atmOffset:0});
  assert.ok(exactProviderContractId);
  const resolved={...base,time:'2026-11-05 09:15',timestamp:Date.parse('2026-11-05T09:15:00+05:30'),expiryDate:'2026-11-09',dataSource:'dhan-rolling',
    underlying:'NIFTY',expiryStep:0,expiryCycle:'WEEKLY' as const,providerContractId};
  const selected=selectStoredOptionCandlesForLeg({rows:[resolved],spotCandles:[],strikeInterval:50,offset:0,exactStrike:22000,optionType:'CE',
    expiryCycle:'WEEKLY',expiryStep:0,expectedExpiryAt:()=> '2026-11-09'});
  assert.deepEqual(selected,[]);
  const exact={...resolved,providerContractId:exactProviderContractId};
  const candle:Candle={...exact,contractSymbol:exactProviderContractId};
  const exactSelected=selectStoredOptionCandlesForLeg({rows:[exact],spotCandles:[],strikeInterval:50,offset:0,exactStrike:22000,optionType:'CE',
    expiryCycle:'WEEKLY',expiryStep:0,expectedExpiryAt:()=> '2026-11-09'});
  assert.equal(exactSelected.length,1);
  assert.equal(filterVerifiedOptionContractCandles({candles:[candle],expectedStrikeAt:()=>22000,expectedExpiryAt:()=> '2026-11-09'}).length,1);
  const enriched={...candle,underlying:'NIFTY',optionType:'CE' as const,expiryCycle:'WEEKLY' as const,expiryStep:0 as const,atmOffset:0};
  assert.equal(filterVerifiedOptionContractCandles({candles:[enriched],expectedStrikeAt:()=>22000,expectedExpiryAt:()=> '2026-11-09'}).length,1);
  assert.deepEqual(filterVerifiedOptionContractCandles({candles:[enriched],expectedStrikeAt:()=>22000,expectedExpiryAt:()=> '2026-11-17'}),[]);
});

test('real option leg candles price the trade and preserve contract details',()=>{
  const strategy:Strategy={id:'real-options',name:'Real option fixture',description:'',segment:'FNO',symbol:'NIFTY',timeframe:'1m',
    productType:'MIS',strategyType:'MULTI_LEG_OPTIONS',indicators:[],entryRules:[],exitRules:[],stopLossPercent:1.5,targetPercent:3,createdAt:'2026-01-01T00:00:00Z',multiLegs:[
      {id:'ce',action:'SELL',optionType:'CE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM',lots:1,lotSize:65,quantity:65},
      {id:'pe',action:'SELL',optionType:'PE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM',lots:1,lotSize:65,quantity:65},
    ],backtestConfig:{segmentTab:'INDEX_FNO',underlyingFrom:'CASH',strategyMode:'Intraday',entryTime:'09:15',exitTime:'09:20',
      noReentryAfterEnabled:false,noReentryAfterTime:'14:45',stopMonitoringAfterEnabled:false,stopMonitoringAfterTime:'15:14',squareOffMode:'COMPLETE',
      trailSlToBreakEven:false,breakEvenScope:'ALL_LEGS',overallStopLoss:{enabled:false,type:'MAX_AMOUNT',value:0},overallTarget:{enabled:false,type:'MAX_AMOUNT',value:0},
      overallMomentum:{enabled:false,type:'ANY_LEG_PRICE',value:0},overallReentryOnSl:{enabled:false,mode:'RE_ASAP',maxCount:0},
      overallReentryOnTarget:{enabled:false,mode:'RE_ASAP',maxCount:0},trailingOptions:{enabled:false,mode:'LOCK',ifProfitReaches:0,lockProfit:0,increaseProfitBy:0,trailBy:0},
      startDate:'2026-01-05',endDate:'2026-01-05'}};
  const start=Date.parse('2026-01-05T09:15:00+05:30');
  const underlying:Candle[]=Array.from({length:12},(_,i)=>({time:new Date(start+i*60000).toISOString(),timestamp:start+i*60000,open:22000,high:22001,low:21999,close:22000,volume:1}));
  const option=(leg:string,initial:number):Candle[]=>underlying.map((bar,i)=>({time:bar.time,timestamp:bar.timestamp,open:initial+i,high:initial+i+0.2,low:initial+i-0.2,close:initial+i,volume:10,
    strike:22000,expiryDate:'2026-01-08',contractSymbol:`NIFTY ${leg} 22000`}));
  const result=generateSimulationTimeline(strategy,underlying,{optionCandlesByLeg:{ce:option('CE',100),pe:option('PE',80)},requireRealFnoData:true,slippagePercent:0});
  assert.ok(result.metrics.totalTrades>0);
  const trade=result.metrics.trades[0];
  assert.equal(trade.optionLegs?.length,2);
  assert.equal(trade.optionLegs?.[0].entryPrice,101);
  assert.equal(trade.optionLegs?.[0].exitPrice,111);
  assert.equal(trade.grossPnl, -1300);
  assert.equal(trade.quantity, 130);
  assert.equal(trade.optionLegs?.[0].quantity, 65);
  assert.equal(trade.chargeBreakdown?.totalCharges, trade.brokerageAndTaxes);
  assert.equal(trade.netPnl, Number((trade.grossPnl - trade.brokerageAndTaxes).toFixed(2)));
  assert.equal(result.executionAssumptions.bidAskQuotesAvailable, false);
  assert.equal(result.executionAssumptions.syntheticFnoFixtureOnly, false);
  assert.throws(() => generateSimulationTimeline(strategy, underlying), /real contract candles/);

  const longStrategy: Strategy = { ...strategy, multiLegs: [{ ...strategy.multiLegs![0], action: 'BUY' }] };
  const longResult = generateSimulationTimeline(longStrategy, underlying, {
    optionCandlesByLeg: { ce: option('CE', 100) },
    slippagePercent: 0.1,
    bidAskSpreadPercent: 0.2,
  });
  const longTrade = longResult.metrics.trades[0];
  assert.equal(longTrade.optionLegs?.[0].entryPrice, 101.2);
  assert.equal(longTrade.optionLegs?.[0].exitPrice, 110.78);
  assert.equal(longTrade.optionLegs?.[0].grossPnl, 622.7);
  assert.equal(longTrade.grossPnl, longTrade.optionLegs?.[0].grossPnl);
  const longCharges = longTrade.chargeBreakdown!;
  assert.equal(longTrade.brokerageAndTaxes, longCharges.brokerage
    + longCharges.stt
    + longCharges.exchangeTurnoverCharges
    + longCharges.gst
    + longCharges.sebiCharges
    + longCharges.stampDuty);
  assert.equal(longTrade.netPnl, Number((longTrade.grossPnl - longTrade.brokerageAndTaxes).toFixed(2)));
});

test('real option backtest applies lock-and-step trailing on the next bar and fills at the configured stop', () => {
  const start = Date.parse('2026-01-05T03:45:00+00:00');
  const underlying: Candle[] = Array.from({ length: 12 }, (_, i) => ({
    time: `2026-01-05 09:${String(15 + i).padStart(2, '0')}`, timestamp: start + i * 60_000,
    open: 22000, high: 22001, low: 21999, close: 22000, volume: 1,
  }));
  const optionPrices = [100, 100, 100, 80, 70, 92, 92, 92, 92, 92, 92, 92];
  const option: Candle[] = underlying.map((bar, i) => {
    const close = optionPrices[i];
    return { ...bar, open: close, high: i === 5 ? 97 : close + 2, low: close - 2, close,
      strike: 22000, expiryDate: '2026-01-08', contractSymbol: 'NIFTY CE 22000' };
  });
  const strategy: Strategy = {
    id: 'real-trailing', name: 'Real option trailing fixture', description: '', segment: 'FNO', symbol: 'NIFTY', timeframe: '1m',
    productType: 'MIS', strategyType: 'MULTI_LEG_OPTIONS', indicators: [], entryRules: [], exitRules: [], stopLossPercent: 0, targetPercent: 0,
    createdAt: '2026-01-01T00:00:00Z',
    multiLegs: [{ id: 'ce', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65,
      trailingSlEnabled: true, trailingSlType: 'PERCENT', trailingSlTrigger: 15, trailingSlLockAt: 0, trailingSlStepGain: 10, trailingSlStepTrail: 5 }],
    backtestConfig: { segmentTab: 'INDEX_FNO', underlyingFrom: 'CASH', strategyMode: 'Intraday', entryTime: '09:15', exitTime: '09:25',
      noReentryAfterEnabled: false, noReentryAfterTime: '14:45', stopMonitoringAfterEnabled: false, stopMonitoringAfterTime: '15:14', squareOffMode: 'COMPLETE',
      trailSlToBreakEven: false, breakEvenScope: 'ALL_LEGS', overallStopLoss: { enabled: false, type: 'MAX_AMOUNT', value: 0 }, overallTarget: { enabled: false, type: 'MAX_AMOUNT', value: 0 },
      overallMomentum: { enabled: false, type: 'ANY_LEG_PRICE', value: 0 }, overallReentryOnSl: { enabled: false, mode: 'RE_ASAP', maxCount: 0 },
      overallReentryOnTarget: { enabled: false, mode: 'RE_ASAP', maxCount: 0 }, trailingOptions: { enabled: false, mode: 'LOCK', ifProfitReaches: 0, lockProfit: 0, increaseProfitBy: 0, trailBy: 0 },
      startDate: '2026-01-05', endDate: '2026-01-05' },
  };
  const result = generateSimulationTimeline(strategy, underlying, { optionCandlesByLeg: { ce: option }, requireRealFnoData: true, slippagePercent: 0 });
  const trade = result.metrics.trades[0];
  assert.ok(trade);
  assert.equal(trade.status, 'SL_HIT');
  assert.equal(trade.exitTime, underlying[5].time);
  assert.equal(trade.optionLegs?.[0].exitReferencePrice, 95);
  assert.equal(trade.optionLegs?.[0].exitPrice, 95);
  assert.equal(trade.grossPnl, 325);
  assert.equal(result.engineVersion, '1.1.0');
  assert.equal(result.metrics.equityCurve.at(-1)?.timestamp, underlying.at(-1)?.time);
  assert.equal(result.metrics.equityCurve.at(-1)?.equity, Number((result.initialCapital + result.metrics.netProfit).toFixed(2)));
});

test('real option adjustment rule squares off the basket when a leg reaches its trigger',()=>{
  const strategy: Strategy = {
    id: 'adjustment', name: 'Adjustment fixture', description: '', segment: 'FNO', symbol: 'NIFTY', timeframe: '1m',
    productType: 'MIS', strategyType: 'MULTI_LEG_OPTIONS', indicators: [], entryRules: [], exitRules: [],
    stopLossPercent: 1.5, targetPercent: 3, createdAt: '2026-01-01T00:00:00Z',
    multiLegs: [{ id: 'ce', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM', lots: 1, lotSize: 65, quantity: 65 }],
    adjustmentRules: [{ triggerType: 'ANY_LEG_PRICE_REACHED', triggerValue: 104.1, actionOnTrigger: 'SQUARE_OFF_ALL', reEntryMode: 'NONE', continuousRepeat: false }],
    backtestConfig: {
      segmentTab: 'INDEX_FNO', underlyingFrom: 'CASH', strategyMode: 'Intraday', entryTime: '09:15', exitTime: '09:20',
      noReentryAfterEnabled: false, noReentryAfterTime: '14:45', stopMonitoringAfterEnabled: false, stopMonitoringAfterTime: '15:14', squareOffMode: 'COMPLETE',
      trailSlToBreakEven: false, breakEvenScope: 'ALL_LEGS', overallStopLoss: { enabled: false, type: 'MAX_AMOUNT', value: 0 }, overallTarget: { enabled: false, type: 'MAX_AMOUNT', value: 0 },
      overallMomentum: { enabled: false, type: 'ANY_LEG_PRICE', value: 0 }, overallReentryOnSl: { enabled: false, mode: 'RE_ASAP', maxCount: 0 },
      overallReentryOnTarget: { enabled: false, mode: 'RE_ASAP', maxCount: 0 }, trailingOptions: { enabled: false, mode: 'LOCK', ifProfitReaches: 0, lockProfit: 0, increaseProfitBy: 0, trailBy: 0 },
      startDate: '2026-01-05', endDate: '2026-01-05',
    },
  };
  const start = Date.parse('2026-01-05T09:15:00+05:30');
  const underlying: Candle[] = Array.from({ length: 12 }, (_, i) => ({ time: new Date(start + i * 60000).toISOString(), timestamp: start + i * 60000, open: 22000, high: 22001, low: 21999, close: 22000, volume: 1 }));
  const options: Candle[] = underlying.map((bar, i) => ({ time: bar.time, timestamp: bar.timestamp, open: 100 + i, high: 100 + i + 0.2, low: 100 + i - 0.2, close: 100 + i, volume: 10, strike: 22000, expiryDate: '2026-01-08', contractSymbol: 'NIFTY CE 22000' }));
  const result = generateSimulationTimeline(strategy, underlying, { optionCandlesByLeg: { ce: options }, requireRealFnoData: true, slippagePercent: 0 });
  const trade = result.metrics.trades[0];
  assert.ok(trade);
  assert.equal(trade.status, 'SQUARED_OFF');
  assert.equal(trade.exitTime, underlying[4].time);
  assert.throws(() => generateSimulationTimeline({
    ...strategy,
    adjustmentRules: [{ ...strategy.adjustmentRules![0], triggerValue: 0 }],
  }, underlying, { optionCandlesByLeg: { ce: options }, requireRealFnoData: true }), /positive finite value/);
  assert.throws(() => generateSimulationTimeline({
    ...strategy,
    adjustmentRules: [{ ...strategy.adjustmentRules![0], maxRepeats: 1001 }],
  }, underlying, { optionCandlesByLeg: { ce: options }, requireRealFnoData: true }), /whole number from 0 to 1,000/);
});
