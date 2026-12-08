import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { buildDhanRollingOptionRequest, dhanRollingExpiryCode, fetchDhanExpiredOptionCandles, fetchDhanHistoricalCandles, fetchDhanHistoricalCandlesCached, probeDhanRollingOptionHistory } from './dhanService';
import { readDhanOptionContracts } from './dhanHistoricalOptionStore';
import { writeFnoOptionSeries } from './fnoTimeSeriesStore';

test('rolling-options retrieval uses the official underlying ID, exact offset, and returned strike/spot arrays', async () => {
  const priorCwd = process.cwd(); const temp = fs.mkdtempSync(path.join(os.tmpdir(),'dhan-rolling-api-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  const oldClient = process.env.DHAN_CLIENT_ID; const oldToken = process.env.DHAN_ACCESS_TOKEN;
  const originalFetch = globalThis.fetch;
  process.chdir(temp); process.env.DHAN_CLIENT_ID = '123456789'; process.env.DHAN_ACCESS_TOKEN = 'mock-valid-token-for-test-only';
  const requests: Array<{ url:string; body:any }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('api-scrip-master.csv')) return { ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
      'NIFTY,NIFTY-26NOV2026-24150-CE,NIFTY 26NOV2026 24150 CE,NSE,D,OPTIDX,24150,2026-11-26,24150,CE,W',
    ].join('\n') } as Response;
    const body = JSON.parse(String(init?.body || '{}')); requests.push({url,body});
    const responseTime = Math.floor(Date.parse(`${body.fromDate}T09:15:00+05:30`)/1000);
    return { ok:true,status:200,json:async()=>({data:{ce:null,pe:{timestamp:[responseTime],open:[100],high:[105],low:[98],close:[102],volume:[2300],strike:[24100],spot:[24125],iv:[18],oi:[50000]}}}) } as Response;
  }) as typeof fetch;
  try {
    const candles = await fetchDhanExpiredOptionCandles('NIFTY',{id:'mock-leg',optionType:'PE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM-1'},
      '2026-11-23','2026-11-23','1m',['2026-11-23']);
    assert.equal(requests.length,1);
    assert.match(requests[0].url,/\/v2\/charts\/rollingoption$/);
    assert.equal(requests[0].body.securityId,'13');
    assert.equal(requests[0].body.strike,'ATM-1');
    assert.equal(requests[0].body.drvOptionType,'PUT');
    assert.equal(requests[0].body.expiryCode,1);
    assert.equal(requests[0].body.expiryFlag,'MONTH','the month-end contract fills this weekly rolling window');
    assert.equal(requests[0].body.toDate,'2026-11-24');
    assert.equal(candles.length,1);
    assert.equal(candles[0].strike,24100);
    assert.equal(candles[0].underlyingSpot,24125);
    assert.equal(candles[0].close,102);
    const cached=await fetchDhanExpiredOptionCandles('NIFTY',{id:'mock-leg',optionType:'PE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM-1'},
      '2026-11-23','2026-11-23','1m',['2026-11-23']);
    assert.equal(requests.length,1,'a repeated query reuses the stored API response');
    assert.deepEqual(cached.map(candle=>candle.close),[102]);
    await fetchDhanExpiredOptionCandles('NIFTY',{id:'mock-leg',optionType:'PE',expiryType:'NEXT_WEEKLY',strikeSelection:'ATM-1'},
      '2026-11-23','2026-11-23','1m',['2026-11-23']);
    assert.equal(requests.length,2,'next expiry data uses a separate series cache');
    assert.equal(requests[1].body.expiryFlag,'WEEK');
    assert.equal(requests[1].body.expiryCode,2,'the expiring monthly contract occupies WEEK code 1 on Nov 23');
    await probeDhanRollingOptionHistory('NIFTY','2026-11-23',undefined,1,'MONTHLY');
    assert.equal(requests[2].body.expiryFlag,'MONTH');
    assert.equal(requests[2].body.expiryCode,2);
    const twoSessionResult=await fetchDhanExpiredOptionCandles('NIFTY',{id:'mock-leg',optionType:'PE',expiryType:'NEXT_WEEKLY',strikeSelection:'ATM-1'},
      '2026-11-25','2026-11-26','1m',['2026-11-25','2026-11-26']);
    assert.equal(requests[3].body.fromDate,'2026-11-25');
    assert.equal(requests[3].body.toDate,'2026-11-26','each missing session uses an exclusive next-day end date');
    assert.equal(requests[4].body.fromDate,'2026-11-26','the next missing session gets its own request');
    assert.equal(requests[4].body.toDate,'2026-11-27');
    assert.deepEqual(twoSessionResult.map(candle=>candle.time.slice(0,10)),['2026-11-25','2026-11-26']);
    assert.equal(readDhanOptionContracts('NIFTY').find(contract => contract.securityId === '24150')?.expiryDate,'2026-11-26');
  } finally {
    globalThis.fetch = originalFetch; restoreDataDirectory(); process.chdir(priorCwd); fs.rmSync(temp,{recursive:true,force:true});
    if (oldClient == null) delete process.env.DHAN_CLIENT_ID; else process.env.DHAN_CLIENT_ID = oldClient;
    if (oldToken == null) delete process.env.DHAN_ACCESS_TOKEN; else process.env.DHAN_ACCESS_TOKEN = oldToken;
  }
});

test('Dhan rolling-options DH-905 is surfaced and identical request is not repeated', async () => {
  const priorCwd = process.cwd(); const temp = fs.mkdtempSync(path.join(os.tmpdir(),'dhan-expiry0-reject-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  const oldClient = process.env.DHAN_CLIENT_ID; const oldToken = process.env.DHAN_ACCESS_TOKEN;
  const originalFetch = globalThis.fetch;
  process.chdir(temp); process.env.DHAN_CLIENT_ID = '987654321'; process.env.DHAN_ACCESS_TOKEN = 'another-mock-valid-token-for-test';
  const rollingRequests: any[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url=String(input);
    if (url.includes('api-scrip-master.csv')) return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    const body=JSON.parse(String(init?.body||'{}')); rollingRequests.push(body);
    return {ok:false,status:400,statusText:'Bad Request',json:async()=>({errorCode:'DH-905',remarks:'expiryCode is required'})} as Response;
  }) as typeof fetch;
  const run=()=>fetchDhanExpiredOptionCandles('NIFTY',{id:'current-week',optionType:'CE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM'},
    '2026-11-24','2026-11-24','1m',['2026-11-24']);
  try {
    await assert.rejects(run(),/rolling-option history with DH-905/);
    assert.equal(rollingRequests.length,1);
    await assert.rejects(run(),/exact rolling-options request with DH-905/);
    assert.equal(rollingRequests.length,1,'do not issue the same invalid request repeatedly during the server session');
  } finally {
    globalThis.fetch=originalFetch; restoreDataDirectory(); process.chdir(priorCwd); fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});

test('rolling-options expiry mapping is support-confirmed and endpoint-specific for near, next, and far', () => {
  assert.equal(dhanRollingExpiryCode(0),1);
  assert.equal(dhanRollingExpiryCode(1),2);
  assert.equal(dhanRollingExpiryCode(2),3);
  for (const [underlying,securityId] of [['NIFTY','13'],['BANKNIFTY','25']] as const) {
    for (const [step,code] of [[0,1],[1,2],[2,3]] as const) {
      for (const expiryFlag of ['WEEK','MONTH'] as const) {
        const request=buildDhanRollingOptionRequest({exchangeSegment:'NSE_FNO',interval:'1',securityId,instrument:'OPTIDX',
          expiry:{expiryFlag,expiryCode:dhanRollingExpiryCode(step)},strike:'ATM',optionType:'CE',fromDate:'2026-11-02',toDate:'2026-11-03'});
        assert.equal(request.expiryCode,code,`${underlying} ${expiryFlag} step ${step}`);
        assert.equal(request.expiryFlag,expiryFlag);
        assert.equal(request.securityId,securityId);
      }
    }
  }
  assert.throws(() => dhanRollingExpiryCode(3 as 0),/expiry step/);
  assert.throws(()=>buildDhanRollingOptionRequest({exchangeSegment:'NSE_FNO',interval:'1',securityId:'13',instrument:'OPTIDX',
    expiry:{expiryFlag:'WEEK',expiryCode:1},strike:'ATM',optionType:'CE',fromDate:'2026-02-30',toDate:'2026-03-01'}),/Invalid Dhan rolling-options request/);
});

test('invalid rolling-options expiry input is rejected before any HTTP request', async () => {
  await assert.rejects(fetchDhanExpiredOptionCandles('NIFTY',{id:'bad',optionType:'CE',expiryType:'INVALID',strikeSelection:'ATM'},
    '2026-11-24','2026-11-24','1m',['2026-11-24']),/Unsupported Dhan rolling-options expiry selection/);
});

test('completed underlying history is reused from the SQLite time-series cache on repeat backtests', async () => {
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-spot-cache-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  const oldClient=process.env.DHAN_CLIENT_ID;const oldToken=process.env.DHAN_ACCESS_TOKEN;const originalFetch=globalThis.fetch;
  process.chdir(temp);process.env.DHAN_CLIENT_ID='444444444';process.env.DHAN_ACCESS_TOKEN='spot-cache-mock-token-value';
  let candleRequests=0;
  const timestamp=Math.floor(Date.parse('2026-11-25T09:15:00+05:30')/1000);
  globalThis.fetch=(async(input:RequestInfo|URL)=>{
    const url=String(input);
    if(url.includes('api-scrip-master.csv'))return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    candleRequests++;
    return {ok:true,status:200,json:async()=>({timestamp:[timestamp],open:[24000],high:[24010],low:[23990],close:[24005],volume:[100]})} as Response;
  }) as typeof fetch;
  try{
    const first=await fetchDhanHistoricalCandlesCached('NIFTY','1m','2026-11-25','2026-11-25');
    const second=await fetchDhanHistoricalCandlesCached('NIFTY','1m','2026-11-25','2026-11-25');
    assert.equal(first.length,1);assert.equal(second.length,1);assert.equal(second[0].close,24005);
    assert.equal(candleRequests,1,'second backtest should read completed spot candles from SQLite');
  }finally{
    globalThis.fetch=originalFetch;restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});

test('partial underlying coverage downloads only missing dates and keeps stored candles', async () => {
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-spot-gaps-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  const oldClient=process.env.DHAN_CLIENT_ID;const oldToken=process.env.DHAN_ACCESS_TOKEN;const originalFetch=globalThis.fetch;
  process.chdir(temp);process.env.DHAN_CLIENT_ID='555555555';process.env.DHAN_ACCESS_TOKEN='spot-gap-mock-token-value';
  const storedTime=Date.parse('2026-11-25T09:15:00+05:30');
  const fetchedTime=Date.parse('2026-11-26T09:15:00+05:30');
  writeFnoOptionSeries('DHAN_SPOT:NIFTY','1m','2026-11-25','2026-11-25',[{time:'2026-11-25 09:15',timestamp:storedTime,open:24000,high:24001,low:23999,close:24000,volume:1}],'test-fixture');
  const requestBodies:any[]=[];
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(input);
    if(url.includes('api-scrip-master.csv'))return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    requestBodies.push(JSON.parse(String(init?.body||'{}')));
    return {ok:true,status:200,json:async()=>({timestamp:[Math.floor(fetchedTime/1000)],open:[24010],high:[24011],low:[24009],close:[24010],volume:[1]})} as Response;
  }) as typeof fetch;
  try{
    const candles=await fetchDhanHistoricalCandlesCached('NIFTY','1m','2026-11-25','2026-11-26');
    assert.deepEqual(requestBodies.map(body=>body.fromDate),['2026-11-26 09:15:00']);
    assert.equal(candles.length,2);
    assert.deepEqual(candles.map(candle=>candle.close),[24000,24010]);
  }finally{
    globalThis.fetch=originalFetch;restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});

test('malformed historical provider payload is reported with sanitized response details and is not retried', async () => {
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-invalid-candles-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  const oldClient=process.env.DHAN_CLIENT_ID;const oldToken=process.env.DHAN_ACCESS_TOKEN;const originalFetch=globalThis.fetch;
  process.chdir(temp);process.env.DHAN_CLIENT_ID='666666666';process.env.DHAN_ACCESS_TOKEN='malformed-response-test-token';
  let candleRequests=0;
  globalThis.fetch=(async(input:RequestInfo|URL)=>{
    if(String(input).includes('api-scrip-master.csv'))return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    candleRequests++;
    return {ok:true,status:200,json:async()=>({status:'success',errorCode:'NO_DATA',remarks:'No candles for this session'})} as Response;
  }) as typeof fetch;
  try{
    await assert.rejects(fetchDhanHistoricalCandles('NIFTY','1m','2026-11-25','2026-11-25'),/status success, code NO_DATA, detail: No candles for this session/);
    assert.equal(candleRequests,1,'invalid OHLC response is not retried as a transient failure');
  }finally{
    globalThis.fetch=originalFetch;restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});
