import test from 'node:test';
import assert from 'node:assert/strict';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import { buildDhanOptionFeasibility, expiryForSession, indexOptionCycleUnavailableReason, isSupportedDhanIndexOptionSymbol } from './dhanOptionFeasibility';
import { groupDhanTradingDateRanges } from './dhanService';

const today = '2026-11-19';
const session = '2026-11-18';
const offsets = Array.from({length:41},(_,index)=>index-20);
const contracts: DhanOptionContract[] = offsets.flatMap(offset => (['CE','PE'] as const).map(optionType => {
  const strike=25000+offset*50;
  return {underlying:'NIFTY',securityId:`${optionType}-${strike}`,tradingSymbol:`NIFTY-Dec2026-${strike}-${optionType}`,
    expiryDate:'2026-12-01',expiryFlag:'W',optionType,strike,exchangeSegment:'NSE_FNO',instrument:'OPTIDX'};
}));

test('Dhan historical option workflow accepts supported index products and rejects unrelated symbols', () => {
  assert.equal(isSupportedDhanIndexOptionSymbol('NIFTY'), true);
  assert.equal(isSupportedDhanIndexOptionSymbol('BANKNIFTY'), true);
  assert.equal(isSupportedDhanIndexOptionSymbol('nifty'), true);
  assert.equal(isSupportedDhanIndexOptionSymbol('RELIANCE'), false);
});

test('NSE weekly-option discontinuation dates prevent unsupported expiry requests',()=>{
  assert.equal(indexOptionCycleUnavailableReason('BANKNIFTY','WEEKLY','2024-11-13'),null);
  assert.match(indexOptionCycleUnavailableReason('BANKNIFTY','WEEKLY','2024-11-14')||'',/final expiry on 2024-11-13/);
  assert.equal(indexOptionCycleUnavailableReason('FINNIFTY','WEEKLY','2024-11-19'),null);
  assert.match(indexOptionCycleUnavailableReason('FINNIFTY','WEEKLY','2024-11-20')||'',/final expiry on 2024-11-19/);
  assert.equal(indexOptionCycleUnavailableReason('MIDCPNIFTY','WEEKLY','2024-11-18'),null);
  assert.match(indexOptionCycleUnavailableReason('MIDCPNIFTY','WEEKLY','2024-11-19')||'',/final expiry on 2024-11-18/);
  assert.equal(indexOptionCycleUnavailableReason('BANKNIFTY','MONTHLY','2026-11-18'),null);
  assert.equal(indexOptionCycleUnavailableReason('NIFTY','WEEKLY','2026-11-18'),null);
  assert.equal(indexOptionCycleUnavailableReason('SENSEX','WEEKLY','2026-11-18'),null);
});

test('post-discontinuation BANKNIFTY weekly requests are unavailable while monthly remains eligible',()=>{
  const date='2026-11-18';
  const weekly=report({symbol:'BANKNIFTY',startDate:date,endDate:date});
  assert.equal(weekly.canDownload,false);
  assert.deepEqual(weekly.cycleUnavailableDates,[date]);
  assert.ok(weekly.warnings.some(warning=>warning.includes('were discontinued')));
  const monthly=report({symbol:'BANKNIFTY',startDate:date,endDate:date,cycle:'MONTHLY'});
  assert.equal(monthly.canDownload,true);
  assert.deepEqual(monthly.cycleUnavailableDates,[]);
});

function report(overrides:Partial<Parameters<typeof buildDhanOptionFeasibility>[0]> = {}) {
  return buildDhanOptionFeasibility({symbol:'NIFTY',startDate:session,endDate:session,interval:'1m',cycle:'WEEKLY',mode:'HYBRID',
    offsets,optionTypes:['CE'],strikeInterval:50,spotByTime:new Map([[`${session} 09:15`,25000]]),contracts,authStatus:200,
    rollingProbeStatus:200,rollingProbeCandles:700,activeContractProbeStatus:200,activeContractProbeCandles:350,
    expiredContractProbeStatus:null,estimate:{rollingRequests:21,individualRequests:40,secondsPerRequest:.3},today,...overrides});
}

test('weekly expiry resolution allows a monthly/holiday gap while refusing unrelated historical contracts', () => {
  assert.equal(expiryForSession('2026-11-19','WEEKLY',contracts),'2026-12-01');
  assert.equal(expiryForSession('2017-04-03','WEEKLY',contracts),null);
});

test('ATM ±20 feasibility reports 41 CE, 41 PE and 82 total series separately from stored candles', () => {
  const result=report({optionTypes:['CE','PE']});
  assert.equal(result.canDownload,true);
  assert.equal(result.partial,false);
  assert.equal(result.seriesCoverage.bySide.CE.requested,41);
  assert.equal(result.seriesCoverage.bySide.PE.requested,41);
  assert.equal(result.seriesCoverage.total.requested,82);
  assert.equal(result.seriesCoverage.total.fullyCovered,82);
  assert.equal(result.candleCoverage.actualBars,0);
  assert.equal(result.candleCoverage.percent,0);
  assert.equal(result.expectedRequests,61);
  assert.equal(result.coverageBands.inner.bySide.CE.series,21);
  assert.equal(result.coverageBands.inner.bySide.PE.series,21);
  assert.equal(result.coverageBands.outer.bySide.CE.series,20);
  assert.equal(result.coverageBands.outer.bySide.PE.series,20);
});

test('HTTP 200 with no candles is not a verified source and cannot unlock download', () => {
  const result=report({activeContractProbeStatus:204,activeContractProbeCandles:0,rollingProbeStatus:204,rollingProbeCandles:0,
    authStatus:204,estimate:{rollingRequests:0,individualRequests:0}});
  assert.equal(result.canDownload,false);
  assert.equal(result.api.activeContractVerified,false);
  assert.equal(result.api.rollingVerified,false);
  assert.equal(result.coveragePercent,0);
});

test('cached request coverage with no stored candles and no pending requests does not enable an empty download', () => {
  const result=report({estimate:{rollingRequests:0,individualRequests:0,cachedRequests:42}});
  assert.equal(result.expectedRequests,0);
  assert.equal(result.candleCoverage.actualBars,0);
  assert.equal(result.canDownload,false);
});

test('old selected dates list each missing CE/PE requirement instead of attributing it to the API age limit', () => {
  const oldDate='2017-03-14';
  const result=buildDhanOptionFeasibility({symbol:'NIFTY',startDate:oldDate,endDate:oldDate,interval:'1m',cycle:'WEEKLY',mode:'HYBRID',
    offsets,optionTypes:['CE','PE'],strikeInterval:50,spotByTime:new Map([[`${oldDate} 09:15`,8700]]),contracts,authStatus:200,
    rollingProbeStatus:200,rollingProbeCandles:700,activeContractProbeStatus:200,activeContractProbeCandles:350,
    expiredContractProbeStatus:null,estimate:{rollingRequests:0,individualRequests:0},today});
  assert.equal(result.canDownload,false);
  assert.equal(result.diagnostic.expectedContracts,82);
  assert.equal(result.diagnostic.missingContracts.length,82);
  assert.ok(result.diagnostic.missingContracts.every(item=>item.reason?.includes('instrument-master')));
  assert.equal(result.instrumentMaster.archivedExpiredContractIds,0);
});

test('rolling expired history remains available without an archived option Security ID', () => {
  const oldDate='2025-11-18';
  const rollingOffsets=Array.from({length:21},(_,index)=>index-10);
  const result=buildDhanOptionFeasibility({symbol:'NIFTY',startDate:oldDate,endDate:oldDate,interval:'1m',cycle:'WEEKLY',mode:'HYBRID',
    offsets:rollingOffsets,optionTypes:['CE','PE'],strikeInterval:50,spotByTime:new Map([[`${oldDate} 09:15`,25000]]),contracts:[],authStatus:200,
    rollingProbeStatus:200,rollingProbeCandles:750,activeContractProbeStatus:200,activeContractProbeCandles:374,
    expiredContractProbeStatus:null,estimate:{rollingRequests:42,individualRequests:0},today});
  assert.equal(result.diagnostic.matchedContracts,0);
  assert.equal(result.canDownload,true);
  assert.equal(result.partial,false);
  assert.equal(result.seriesCoverage.bySide.CE.fullyCovered,21);
  assert.equal(result.seriesCoverage.bySide.PE.fullyCovered,21);
  assert.equal(result.seriesCoverage.bySide.CE.masterUnavailable,21);
  assert.equal(result.seriesCoverage.total.requested,42);
  assert.equal(result.expectedRequests,42);
});

test('FYERS config adds only expired outer ATM ±11 to ±20 source coverage and keeps candles separately unverified', () => {
  const oldDate='2025-11-18';
  const targetOffsets=Array.from({length:41},(_,index)=>index-20);
  const result=buildDhanOptionFeasibility({symbol:'NIFTY',startDate:oldDate,endDate:oldDate,interval:'1m',cycle:'WEEKLY',mode:'HYBRID',
    offsets:targetOffsets,optionTypes:['CE','PE'],strikeInterval:50,spotByTime:new Map([[`${oldDate} 09:15`,25000]]),contracts:[],authStatus:200,
    rollingProbeStatus:200,rollingProbeCandles:750,activeContractProbeStatus:204,activeContractProbeCandles:0,
    expiredContractProbeStatus:null,fyersConfigured:true,estimate:{rollingRequests:42,fyersRequests:80},today});
  assert.equal(result.seriesCoverage.total.requested,82);
  assert.equal(result.coverageBands.inner.bySide.CE.sourceFull,21);
  assert.equal(result.coverageBands.outer.bySide.CE.sourceFull,20);
  assert.equal(result.coverageBands.outer.bySide.PE.sourceFull,20);
  assert.equal(result.coverageBands.outer.actualBars,0,'configured FYERS is not counted as stored OHLCV');
  assert.equal(result.api.fyersExpiredVerified,false,'configured credentials are not an API candle probe');
  assert.equal(result.partial,true,'unprobed FYERS requests require partial acknowledgement');
  assert.equal(result.expectedRequests,122);
  const unavailable=buildDhanOptionFeasibility({symbol:'NIFTY',startDate:oldDate,endDate:oldDate,interval:'1m',cycle:'WEEKLY',mode:'HYBRID',
    offsets:targetOffsets,optionTypes:['CE','PE'],strikeInterval:50,spotByTime:new Map([[`${oldDate} 09:15`,25000]]),contracts:[],authStatus:200,
    rollingProbeStatus:200,rollingProbeCandles:750,activeContractProbeStatus:204,activeContractProbeCandles:0,
    expiredContractProbeStatus:null,fyersConfigured:false,estimate:{rollingRequests:42},today});
  assert.equal(unavailable.seriesCoverage.bySide.CE.unavailable,20);
  assert.equal(unavailable.canDownload,true,'verified inner Dhan data still permits an acknowledged partial archive');
  assert.equal(unavailable.partial,true);
});

test('rolling request grouping pairs adjacent sessions and leaves weekend-separated dates independent', () => {
  assert.deepEqual(groupDhanTradingDateRanges(['2026-11-17','2026-11-18','2026-11-20','2026-11-23']),[
    {from:'2026-11-17',to:'2026-11-18',sessions:['2026-11-17','2026-11-18']},
    {from:'2026-11-20',to:'2026-11-20',sessions:['2026-11-20']},
    {from:'2026-11-23',to:'2026-11-23',sessions:['2026-11-23']},
  ]);
});
