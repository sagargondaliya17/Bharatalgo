import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../types/trading';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import { buildDhanOptionContractPlan, buildDhanOptionRows, buildDhanRollingOptionRows, buildDhanRollingOptionRowsWithDiagnostics, formatDhanOptionTxtRow } from './dhanHistoricalOptionEngine';
import { expiryForSession } from './dhanOptionFeasibility';
import { resolveNseIndexOptionExpiry } from './historicalIndexExpiryCalendar';

const contract = (expiryDate: string, optionType: 'CE'|'PE', strike: number, expiryFlag: 'W'|'M' = 'W'): DhanOptionContract => ({
  underlying:'NIFTY',securityId:`${expiryDate}-${optionType}-${strike}`,tradingSymbol:`NIFTY ${expiryDate} ${strike} ${optionType}`,
  expiryDate,expiryFlag,optionType,strike,exchangeSegment:'NSE_FNO',instrument:'OPTIDX',
});
const candle = (time: string, close: number, strike?: number): Candle => ({
  time,timestamp:Date.parse(`${time.replace(' ','T')}:00+05:30`),open:10,high:12,low:9,close,volume:100,
  ...(strike == null ? {} : { strike }),
});

test('expiry resolver refuses to apply a current contract to dates without an archived historical expiry', () => {
  const rows = [contract('2026-11-26','CE',25000),contract('2026-12-03','CE',25000)];
  assert.equal(expiryForSession('2026-11-24','WEEKLY',rows),'2026-11-26');
  assert.equal(expiryForSession('2017-04-03','WEEKLY',rows),null);
  assert.equal(expiryForSession('2026-11-24','WEEKLY',rows,1),'2026-12-03');
});

test('expiry offsets resolve independently for each trading session and roll forward after expiry', () => {
  const expiries=['2026-11-17','2026-11-24','2026-12-01'];
  const contracts=expiries.map(expiry=>contract(expiry,'CE',25000));
  const spots=[candle('2026-11-16 09:15',25000),candle('2026-11-18 09:15',25000)];
  const nearest=buildDhanOptionContractPlan({spotCandles:spots,contracts,cycle:'WEEKLY',optionTypes:['CE'],offsets:[0],strikeInterval:50,expiryStep:0});
  const next=buildDhanOptionContractPlan({spotCandles:spots,contracts,cycle:'WEEKLY',optionTypes:['CE'],offsets:[0],strikeInterval:50,expiryStep:1});
  assert.deepEqual(nearest.contracts.map(row=>row.expiryDate).sort(),['2026-11-17','2026-11-24']);
  assert.deepEqual(next.contracts.map(row=>row.expiryDate).sort(),['2026-11-24','2026-12-01']);
});

test('monthly expiry offsets roll per session across the monthly expiry boundary', () => {
  const expiries=['2026-11-26','2026-12-31','2027-01-28'];
  const contracts=expiries.map(expiry=>contract(expiry,'CE',25000,'M'));
  assert.equal(expiryForSession('2026-11-24','MONTHLY',contracts,0),'2026-11-26');
  assert.equal(expiryForSession('2026-11-24','MONTHLY',contracts,1),'2026-12-31');
  assert.equal(expiryForSession('2026-11-27','MONTHLY',contracts,0),'2026-12-31');
  assert.equal(expiryForSession('2026-11-27','MONTHLY',contracts,1),'2027-01-28');
});

test('contract planning follows a moving ATM and resolves exact CE and PE security IDs', () => {
  const spots = [candle('2026-11-24 09:15',24125),candle('2026-11-24 09:16',24225)];
  const contracts = [
    ...[24050,24100,24150,24200,24250,24300].flatMap(strike => [contract('2026-11-26','CE',strike),contract('2026-11-26','PE',strike)]),
  ];
  const plan = buildDhanOptionContractPlan({ spotCandles:spots,contracts,cycle:'WEEKLY',optionTypes:['CE','PE'],offsets:[-1,0,1],strikeInterval:50 });
  assert.equal(plan.contracts.length,10);
  assert.deepEqual(plan.resolvedSeries.sort(),['CE|-1','CE|0','CE|1','PE|-1','PE|0','PE|1']);
  assert.deepEqual(plan.missingContracts,[]);
});

test('row mapping uses the strike relative to the matching spot timestamp, and TXT follows the reference format', () => {
  const call = contract('2026-11-26','CE',24150);
  const first = candle('2026-11-24 09:15',12,24150);
  const second = candle('2026-11-24 09:16',13,24150);
  const spotByTimestamp = new Map([[first.timestamp,24125],[second.timestamp,24225]]);
  const rows = buildDhanOptionRows({ candles:[first,second],contract:call,spotByTimestamp,strikeInterval:50,offsets:[1,-1],interval:'1m',jobId:'test-job',dataSource:'dhan-individual' });
  assert.deepEqual(rows.map(row => row.atmOffset),[1,-1]);
  assert.deepEqual(rows.map(row => row.expiryStep),[0,0]);
  assert.equal(formatDhanOptionTxtRow(rows[0]),'CE 24150,2026/11/24,09:15,10,12,9,12,100');
  assert.deepEqual(buildDhanOptionRows({ candles:[first],contract:call,spotByTimestamp:new Map(),strikeInterval:50,offsets:[0],interval:'1m',jobId:'test-job',dataSource:'dhan-individual' }),[]);
});

test('Dhan historical option mappings preserve archived implied volatility in percent units', () => {
  const rowCandle = { ...candle('2026-11-24 09:15', 22, 24150), iv: 18 };
  const optionContract = contract('2026-11-26', 'CE', 24150);
  const rows = buildDhanOptionRows({ candles: [rowCandle], contract: optionContract, spotByTimestamp: new Map([[rowCandle.timestamp, 24125]]),
    strikeInterval: 50, offsets: [1], interval: '1m', jobId: 'iv-job', dataSource: 'dhan-individual' });
  assert.equal(rows[0].impliedVolatilityPercent, 18);
  const rolling = buildDhanRollingOptionRows({ candles: [rowCandle], underlying: 'NIFTY', optionType: 'CE', requestedOffset: 1,
    spotByTimestamp: new Map([[rowCandle.timestamp, 24125]]), strikeInterval: 50, interval: '1m', jobId: 'iv-rolling', cycle: 'WEEKLY' });
  assert.equal(rolling[0].impliedVolatilityPercent, 18);
});

test('rolling strike offsets use Dhan lower-ATM tie resolution and the spot paired with the option candle',()=>{
  const candleWithProviderSpot={...candle('2026-11-24 09:15',101,24150),underlyingSpot:24125};
  const rows=buildDhanRollingOptionRows({candles:[candleWithProviderSpot],underlying:'NIFTY',optionType:'CE',requestedOffset:1,
    spotByTimestamp:new Map([[candleWithProviderSpot.timestamp,24225]]),strikeInterval:50,interval:'1m',jobId:'spot-alignment',cycle:'WEEKLY'});
  assert.equal(rows.length,1);
  assert.equal(rows[0].underlyingSpot,24125);
  assert.equal(rows[0].atmOffset,1);
});

test('Dhan rolling rows retain requested ATM offsets when spot is exactly between strikes',()=>{
  const rowCandle={...candle('2026-11-12 09:29',101,25450),underlyingSpot:25325};
  const result=buildDhanRollingOptionRowsWithDiagnostics({candles:[rowCandle],underlying:'NIFTY',optionType:'PE',requestedOffset:3,
    spotByTimestamp:new Map(),strikeInterval:50,interval:'1m',jobId:'half-step-tie',cycle:'WEEKLY'});
  assert.equal(result.offsetMismatch,0);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].atmOffset,3);
});

test('rolling row normalization reports exactly why provider candles were dropped',()=>{
  const valid=candle('2026-11-24 09:15',101,24150);
  const noSpot=candle('2026-11-24 09:16',102,24150);
  const noStrike={...candle('2026-11-24 09:17',103),underlyingSpot:24125};
  const wrongOffset={...candle('2026-11-24 09:18',104,24200),underlyingSpot:24125};
  const result=buildDhanRollingOptionRowsWithDiagnostics({candles:[valid,noSpot,noStrike,wrongOffset],underlying:'NIFTY',optionType:'CE',requestedOffset:1,
    spotByTimestamp:new Map([[valid.timestamp,24125],[noStrike.timestamp,24125]]),strikeInterval:50,interval:'1m',jobId:'diagnostics',cycle:'WEEKLY'});
  assert.equal(result.rows.length,1);
  assert.deepEqual({inputCandles:result.inputCandles,missingSpot:result.missingSpot,invalidStrike:result.invalidStrike,offsetMismatch:result.offsetMismatch},
    {inputCandles:4,missingSpot:1,invalidStrike:1,offsetMismatch:1});
});

test('rolling rows store an exchange-rule-resolved expiry with explicit provenance',()=>{
  const option=candle('2026-11-05 09:15',101,24050);
  const resolved=resolveNseIndexOptionExpiry('2026-11-05','NIFTY','WEEKLY',0);
  assert.ok(resolved);
  const rows=buildDhanRollingOptionRows({candles:[{...option,underlyingSpot:24125}],underlying:'NIFTY',optionType:'CE',requestedOffset:-1,
    spotByTimestamp:new Map(),strikeInterval:50,interval:'1m',jobId:'expiry-map',cycle:'WEEKLY',expiryStep:0,
    expiryForTimestamp:()=>resolved});
  assert.equal(rows.length,1);
  assert.equal(rows[0].expiryDate,'2026-11-09');
  assert.match(rows[0].providerContractId||'',/^DHAN_ROLLING_CONTRACT_V1:NSE_CALENDAR_INFERENCE_V1:NIFTY:WEEKLY:0:2026-11-09:PROVIDER_WEEKLY_1:/);
});

test('Dhan rolling candles are stored without historical Security IDs when the current master has no matching expiry', () => {
  const rowCandle=candle('2017-03-14 09:15',421,8750);
  const rows=buildDhanRollingOptionRows({candles:[rowCandle],underlying:'NIFTY',optionType:'CE',requestedOffset:1,
    spotByTimestamp:new Map([[rowCandle.timestamp,8700]]),strikeInterval:50,interval:'1m',jobId:'historical-job',cycle:'WEEKLY',contracts:[]});
  assert.equal(rows.length,1);
  assert.equal(rows[0].securityId,'');
  assert.equal(rows[0].expiryDate,'ROLLING_WEEKLY_0');
  assert.equal(rows[0].expiryStep,0);
  assert.equal(rows[0].providerContractId,'DHAN_ROLLING:WEEKLY:0:CE:1');
  assert.equal(rows[0].atmOffset,1);
  assert.equal(formatDhanOptionTxtRow(rows[0]),'CE 8750,2017/03/14,09:15,10,12,9,421,100');
  assert.equal(buildDhanRollingOptionRows({candles:[rowCandle],underlying:'NIFTY',optionType:'CE',requestedOffset:2,
    spotByTimestamp:new Map([[rowCandle.timestamp,8700]]),strikeInterval:50,interval:'1m',jobId:'historical-job',cycle:'WEEKLY',contracts:[]}).length,0);
});

test('rolling rows keep next-expiry provenance separate from nearest-expiry rows', () => {
  const rowCandle=candle('2017-03-14 09:15',421,8750);
  const rows=buildDhanRollingOptionRows({candles:[rowCandle],underlying:'NIFTY',optionType:'CE',requestedOffset:1,
    spotByTimestamp:new Map([[rowCandle.timestamp,8700]]),strikeInterval:50,interval:'1m',jobId:'historical-job',cycle:'WEEKLY',contracts:[],expiryStep:1});
  assert.equal(rows.length,1);
  assert.equal(rows[0].expiryDate,'ROLLING_WEEKLY_1');
  assert.equal(rows[0].expiryStep,1);
  assert.equal(rows[0].providerContractId,'DHAN_ROLLING:WEEKLY:1:CE:1');
});

test('rolling response never gets a concrete expiry guessed from the current instrument master',()=>{
  const rowCandle=candle('2026-11-16 09:15',421,8750);
  const rows=buildDhanRollingOptionRows({candles:[rowCandle],underlying:'NIFTY',optionType:'CE',requestedOffset:1,
    spotByTimestamp:new Map([[rowCandle.timestamp,8700]]),strikeInterval:50,interval:'1m',jobId:'no-guessed-expiry',cycle:'WEEKLY',
    contracts:[contract('2026-12-01','CE',8750)]});
  assert.equal(rows[0].expiryDate,'ROLLING_WEEKLY_0');
  assert.equal(rows[0].securityId,'');
  assert.equal(rows[0].providerContractId,'DHAN_ROLLING:WEEKLY:0:CE:1');
});
