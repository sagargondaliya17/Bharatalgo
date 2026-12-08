import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { fetchDhanExpiredOptionCandles } from './dhanService';
import { expectedIndexSessionCandles } from './nseTradingSessions';
import { storeDhanHistoricalOptionRows, type DhanHistoricalOptionRow } from './dhanHistoricalOptionStore';

test('a covered but partial Muhurat session is fetched again through its final minute', async () => {
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-muhurat-repair-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  const oldClient=process.env.DHAN_CLIENT_ID;const oldToken=process.env.DHAN_ACCESS_TOKEN;const originalFetch=globalThis.fetch;
  process.chdir(temp);process.env.DHAN_CLIENT_ID='876543210';process.env.DHAN_ACCESS_TOKEN='muhurat-repair-mock-token-value';
  const expected=expectedIndexSessionCandles('NIFTY',['2026-11-08']);
  const partialRows:DhanHistoricalOptionRow[]=expected.slice(0,70).map(candle=>({
    underlying:'NIFTY',securityId:'',expiryDate:'ROLLING_WEEKLY_0',optionType:'PE',strike:24250,atmOffset:3,expiryStep:0,
    expiryCycle:'WEEKLY',timestamp:candle.timestamp,time:candle.time,interval:'1m',open:100,high:101,low:99,close:100,volume:1,
    underlyingSpot:24100,dataSource:'dhan-rolling',downloadJobId:'partial-fixture',providerContractId:'DHAN_ROLLING:WEEKLY:0:PE:3',
  }));
  storeDhanHistoricalOptionRows(partialRows,{underlying:'NIFTY',interval:'1m',expiryCycle:'WEEKLY',expiryStep:0,
    optionType:'PE',atmOffset:3,rangeFrom:'2026-11-08',rangeTo:'2026-11-08'});
  const requests:any[]=[];
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    if(String(input).includes('api-scrip-master.csv'))return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    const body=JSON.parse(String(init?.body||'{}'));requests.push(body);
    const times=expected.map(candle=>Math.floor(candle.timestamp/1000));
    const prices=times.map(()=>100);
    return {ok:true,status:200,json:async()=>({data:{ce:null,pe:{timestamp:times,open:prices,high:prices.map(value=>value+1),
      low:prices.map(value=>value-1),close:prices,volume:prices.map(()=>1),strike:prices.map(()=>24250),spot:prices.map(()=>24100)}}})} as Response;
  }) as typeof fetch;
  try{
    const fetched=await fetchDhanExpiredOptionCandles('NIFTY',{id:'muhurat-repair',optionType:'PE',expiryType:'CURRENT_WEEKLY',strikeSelection:'ATM+3'},
      '2026-11-08','2026-11-08','1m',['2026-11-08'],undefined,expected);
    const timestamps=new Set(fetched.map(candle=>candle.timestamp));
    assert.equal(requests.length,1,'the saved date marker must not suppress a minute-level gap retry');
    assert.equal(requests[0].fromDate,'2026-11-08');
    assert.equal(requests[0].toDate,'2026-11-09','the rolling endpoint end date is exclusive');
    assert.equal(fetched.length,80);
    assert.ok(expected.every(candle=>timestamps.has(candle.timestamp)));
    assert.equal(fetched.at(-1)?.time,'2026-11-08 15:39');
  }finally{
    globalThis.fetch=originalFetch;restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});
