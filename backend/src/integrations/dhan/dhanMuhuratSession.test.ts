import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { fetchDhanHistoricalCandles } from './dhanService';

test('Dhan spot history requests use the full exchange-published Muhurat session window', async () => {
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-muhurat-hours-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  const oldClient=process.env.DHAN_CLIENT_ID;const oldToken=process.env.DHAN_ACCESS_TOKEN;const originalFetch=globalThis.fetch;
  process.chdir(temp);process.env.DHAN_CLIENT_ID='765432109';process.env.DHAN_ACCESS_TOKEN='muhurat-window-mock-token-value';
  let requestBody:any;
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    if(String(input).includes('api-scrip-master.csv'))return {ok:true,status:200,text:async()=>[
      'SM_SYMBOL_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_SMST_SECURITY_ID,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_FLAG',
      'NIFTY,NIFTY,Nifty 50,NSE,I,INDEX,13,,,,',
    ].join('\n')} as Response;
    requestBody=JSON.parse(String(init?.body||'{}'));
    return {ok:true,status:200,json:async()=>({timestamp:[],open:[],high:[],low:[],close:[],volume:[]})} as Response;
  }) as typeof fetch;
  try{
    await fetchDhanHistoricalCandles('NIFTY','1m','2026-11-08','2026-11-08');
    assert.equal(requestBody.fromDate,'2026-11-08 14:20:00');
    assert.equal(requestBody.toDate,'2026-11-08 15:40:00');
  }finally{
    globalThis.fetch=originalFetch;restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});
    if(oldClient==null)delete process.env.DHAN_CLIENT_ID;else process.env.DHAN_CLIENT_ID=oldClient;
    if(oldToken==null)delete process.env.DHAN_ACCESS_TOKEN;else process.env.DHAN_ACCESS_TOKEN=oldToken;
  }
});
