import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { attachDhanClientId, buildDhanRollingOptionRequest, dateChunks, dhanAtmStrike, dhanOptionStrikeInterval, fetchDhanIndividualOptionCandles, filterDhanIntradaySessionCandles, generateDhanStrikeLadder, getDhanSummary, describeDhanAuthenticationFailure, parseDhanCandleResponse, resolveDhanOptionContract } from './dhanService';

it('Dhan parser retains the complete exchange-published Muhurat session window',()=>{
  const rows=Array.from({length:82},(_,index)=>{
    const timestamp=Date.parse('2026-11-08T14:19:00+05:30')+index*60_000;
    return {timestamp:Math.floor(timestamp/1000),open:100,high:102,low:99,close:101,volume:10};
  });
  const body={timestamp:rows.map(row=>row.timestamp),open:rows.map(row=>row.open),high:rows.map(row=>row.high),
    low:rows.map(row=>row.low),close:rows.map(row=>row.close),volume:rows.map(row=>row.volume)};
  const parsed=parseDhanCandleResponse(body,'1m',undefined,'NIFTY');
  assert.equal(parsed.candles.length,80);
  assert.equal(parsed.candles[0].time,'2026-11-08 14:20');
  assert.equal(parsed.candles.at(-1)?.time,'2026-11-08 15:39');
  assert.equal(parsed.diagnostics.outOfSessionRows,2);
  assert.equal(filterDhanIntradaySessionCandles(parsed.candles,'1m','NIFTY').length,80);
});

it('Dhan option normalization keeps the 15:30–15:39 NSE bars introduced in August 2026',()=>{
  const timestamps=['2026-11-05T15:30:00+05:30','2026-11-05T15:39:00+05:30'].map(time=>Date.parse(time)/1000);
  const body={timestamp:timestamps,open:[10,11],high:[11,12],low:[9,10],close:[10.5,11.5],volume:[1,2]};
  const spot=parseDhanCandleResponse(body,'1m',undefined,'NIFTY');
  const options=parseDhanCandleResponse(body,'1m','rolling-series','NIFTY','INDEX_OPTIONS');
  assert.equal(spot.candles.length,0);
  assert.equal(spot.diagnostics.outOfSessionRows,2);
  assert.deepEqual(options.candles.map(candle=>candle.time),['2026-11-05 15:30','2026-11-05 15:39']);
  assert.equal(options.diagnostics.outOfSessionRows,0);
});

describe('Dhan runtime environment credentials', () => {
  it('replaces a cached session when the environment token is updated without restarting the process', () => {
    const oldClient = process.env.DHAN_CLIENT_ID;
    const oldToken = process.env.DHAN_ACCESS_TOKEN;
    try {
      process.env.DHAN_CLIENT_ID = '111111111';
      process.env.DHAN_ACCESS_TOKEN = 'first-test-token-value-long-enough';
      assert.match(getDhanSummary().clientId, /^111/);
      process.env.DHAN_CLIENT_ID = '222222222';
      process.env.DHAN_ACCESS_TOKEN = 'second-test-token-value-long-enough';
      const summary = getDhanSummary();
      assert.match(summary.clientId, /^222/);
      assert.match(summary.accessToken, /^sec/);
    } finally {
      if (oldClient == null) delete process.env.DHAN_CLIENT_ID; else process.env.DHAN_CLIENT_ID = oldClient;
      if (oldToken == null) delete process.env.DHAN_ACCESS_TOKEN; else process.env.DHAN_ACCESS_TOKEN = oldToken;
      getDhanSummary();
    }
  });

  it('reports expired tokens distinctly and identifies Dhan authentication failures', () => {
    const oldClient = process.env.DHAN_CLIENT_ID;
    const oldToken = process.env.DHAN_ACCESS_TOKEN;
    try {
      const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now()/1000)-60 })).toString('base64url');
      process.env.DHAN_CLIENT_ID = '333333333';
      process.env.DHAN_ACCESS_TOKEN = `header.${payload}.signature`;
      const summary = getDhanSummary();
      assert.equal(summary.tokenExpired, true);
      assert.equal(summary.automaticRenewal, false);
      assert.match(summary.message, /expired/i);
      assert.match(String(describeDhanAuthenticationFailure(new Error('Dhan failed (HTTP 401, DH-901)'))), /Data Manager/);
      assert.equal(describeDhanAuthenticationFailure(new Error('Dhan failed (HTTP 429, DH-904)')), null);
    } finally {
      if (oldClient == null) delete process.env.DHAN_CLIENT_ID; else process.env.DHAN_CLIENT_ID = oldClient;
      if (oldToken == null) delete process.env.DHAN_ACCESS_TOKEN; else process.env.DHAN_ACCESS_TOKEN = oldToken;
      getDhanSummary();
    }
  });
});

describe('Dhan option contract planning', () => {
  it('derives the strike interval from actual contracts and builds a dynamic 41-strike ladder', () => {
    const strikeInterval = dhanOptionStrikeInterval([25000,25050,25100,25200].map((strike,index) => ({
      underlying:'NIFTY',securityId:String(index),tradingSymbol:`NIFTY-${strike}-CE`,expiryDate:'2026-11-23',
      expiryFlag:'W' as const,optionType:'CE' as const,strike,exchangeSegment:'NSE_FNO',instrument:'OPTIDX' as const,
    })));
    assert.equal(strikeInterval,50);
    const first = generateDhanStrikeLadder(24125,strikeInterval!);
    const moved = generateDhanStrikeLadder(24225,strikeInterval!);
    assert.equal(first.length,41);
    assert.deepEqual([first[0].strike,first[20].strike,first[40].strike],[23100,24100,25100]);
    assert.deepEqual([moved[0].strike,moved[20].strike,moved[40].strike],[23200,24200,25200]);
    assert.equal(first[20].offset,0);
    assert.equal(dhanAtmStrike(25325,50),25300,'exact half-step spot ties use Dhan’s lower ATM strike');
    assert.equal(dhanAtmStrike(25326,50),25350,'a spot above the tie rounds to the higher strike');
  });

  it('resolves only exact exchange-master contracts for side, strike, and expiry', () => {
    const contract = { underlying:'NIFTY',securityId:'12345',tradingSymbol:'NIFTY-23NOV-25000-CE',expiryDate:'2026-11-23',
      expiryFlag:'W' as const,optionType:'CE' as const,strike:25000,exchangeSegment:'NSE_FNO',instrument:'OPTIDX' as const };
    assert.equal(resolveDhanOptionContract([contract],'2026-11-23','CE',25000),contract);
    assert.equal(resolveDhanOptionContract([contract],'2026-11-23','PE',25000),null);
    assert.equal(resolveDhanOptionContract([contract],'2026-11-30','CE',25000),null);
  });
});

describe('Dhan rolling option request contract', () => {
  it('includes the client id in POST bodies, as required by the official SDK transport', () => {
    assert.deepEqual(attachDhanClientId({ securityId: '13' }, 'client-123'), {
      securityId: '13', dhanClientId: 'client-123',
    });
  });

  it('uses the support-confirmed rolling endpoint expiry enum and includes all supported fields', () => {
    const request = buildDhanRollingOptionRequest({
      exchangeSegment: 'NSE_FNO', interval: '5', securityId: 13, instrument: 'OPTIDX',
      expiry: { expiryFlag: 'WEEK', expiryCode: 1 }, strike: 'ATM+1', optionType: 'PE',
      fromDate: '2026-01-01', toDate: '2026-01-31',
    });
    assert.equal(request.interval, 5);
    assert.equal(request.securityId, '13');
    assert.equal(request.expiryCode, 1);
    assert.equal(request.expiryFlag, 'WEEK');
    assert.equal(request.drvOptionType, 'PUT');
    assert.deepEqual(request.requiredData, ['open', 'high', 'low', 'close', 'iv', 'volume', 'strike', 'oi', 'spot']);
    for (const key of ['exchangeSegment', 'interval', 'securityId', 'instrument', 'expiryFlag', 'expiryCode', 'strike', 'drvOptionType', 'requiredData', 'fromDate', 'toDate']) {
      assert.ok(Object.hasOwn(request, key), `missing ${key}`);
    }
  });

  it('preserves next monthly expiry code', () => {
    const request = buildDhanRollingOptionRequest({
      exchangeSegment: 'NSE_FNO', interval: '1', securityId: 13, instrument: 'OPTIDX',
      expiry: { expiryFlag: 'MONTH', expiryCode: 2 }, strike: 'ATM', optionType: 'CE',
      fromDate: '2026-01-01', toDate: '2026-01-02',
    });
    assert.equal(request.expiryCode, 2);
    assert.equal(request.drvOptionType, 'CALL');
  });

  it('splits date ranges into inclusive single-day windows without gaps', () => {
    assert.deepEqual(dateChunks('2026-11-10', '2026-11-12', 1), [
      { from: '2026-11-10', to: '2026-11-10' },
      { from: '2026-11-11', to: '2026-11-11' },
      { from: '2026-11-12', to: '2026-11-12' },
    ]);
  });
});

describe('Dhan candle response integrity diagnostics', () => {
  it('refuses to silently truncate misaligned provider OHLCV arrays', () => {
    assert.throws(() => parseDhanCandleResponse({timestamp:[1795501500,1795501560],open:[10],high:[11,11],low:[9,9],close:[10,10],volume:[1,1]},'1m'),
      /misaligned required OHLCV arrays \(timestamp=2, open=1, high=2, low=2, close=2, volume=2\)/);
  });

  it('reports invalid, duplicate, out-of-session and optional-array issues separately', () => {
    const at915=Math.floor(Date.parse('2026-11-25T09:15:00+05:30')/1000);
    const at916=at915+60;
    const atNight=Math.floor(Date.parse('2026-11-25T16:00:00+05:30')/1000);
    const parsed=parseDhanCandleResponse({timestamp:[at915,at916,at916,atNight,0,at916+60],open:[10,10,10,10,0,10],high:[11,11,11,11,0,11],
      low:[9,9,9,9,0,9],close:[10,10,10,10,0,0],volume:[1,1,1,1,0,1],strike:[100,100],spot:[200,200,200,200,200,200]},'1m');
    assert.equal(parsed.candles.length,3);
    assert.deepEqual(parsed.diagnostics,{providerTimestamps:6,parsedOhlcvCandles:4,invalidOhlcvRows:2,invalidTimestampRows:1,invalidPriceRows:1,
      invalidVolumeRows:0,inconsistentOhlcRows:0,outOfSessionRows:1,duplicateTimestamps:1,optionalArrayLengthMismatches:['strike=2/6']});
  });
});

describe('Dhan individual option history HTTP behavior', () => {
  it('reads active contract OHLCV and reports expired-contract rejection without fabricating candles', async () => {
    const originalFetch = globalThis.fetch;
    const oldClient = process.env.DHAN_CLIENT_ID;
    const oldToken = process.env.DHAN_ACCESS_TOKEN;
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dhan-individual-history-'));
    const restoreDataDirectory = isolateTestDataDirectory(temp);
    process.env.DHAN_CLIENT_ID = '123456789';
    process.env.DHAN_ACCESS_TOKEN = 'mock-valid-token-for-test-only';
    const requests: Array<{ url:string; body:any }> = [];
    const testRun = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const activeId = `active-security-${testRun}`;
    const expiredId = `expired-security-${testRun}`;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); const body = JSON.parse(String(init?.body || '{}'));
      requests.push({ url,body });
      if (body.securityId === expiredId) return {
        ok:false,status:401,statusText:'Unauthorized',json:async()=>({errorCode:'DH-901',remarks:'mock expired credential'}),
      } as Response;
      return {
        ok:true,status:200,statusText:'OK',json:async()=>({timestamp:[Math.floor(Date.parse('2026-11-25T09:15:00+05:30')/1000)],open:[10.1],high:[11.2],low:[9.8],close:[10.9],volume:[1234]}),
      } as Response;
    }) as typeof fetch;
    const active = { underlying:'NIFTY',securityId:activeId,tradingSymbol:'NIFTY-ACTIVE-CE',expiryDate:'2026-11-26',expiryFlag:'W' as const,optionType:'CE' as const,strike:24150,exchangeSegment:'NSE_FNO',instrument:'OPTIDX' as const };
    const expired = { ...active,securityId:expiredId,tradingSymbol:'NIFTY-EXPIRED-CE',expiryDate:'2026-10-29' };
    try {
      const candles = await fetchDhanIndividualOptionCandles(active,'2026-11-25','2026-11-25','1m');
      assert.equal(candles.length,1);
      assert.equal(candles[0].close,10.9);
      assert.match(requests[0].url,/\/v2\/charts\/intraday$/);
      assert.equal(requests[0].body.securityId,activeId);
      assert.equal(requests[0].body.dhanClientId,'123456789');
      await assert.rejects(fetchDhanIndividualOptionCandles(expired,'2026-10-28','2026-10-28','1m'),/HTTP 401/);
      assert.equal(requests[1].body.securityId,expiredId);
    } finally {
      globalThis.fetch = originalFetch;
      if (oldClient == null) delete process.env.DHAN_CLIENT_ID; else process.env.DHAN_CLIENT_ID = oldClient;
      if (oldToken == null) delete process.env.DHAN_ACCESS_TOKEN; else process.env.DHAN_ACCESS_TOKEN = oldToken;
      restoreDataDirectory();
      fs.rmSync(temp,{recursive:true,force:true});
    }
  });
});
