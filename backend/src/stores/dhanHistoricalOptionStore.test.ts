import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { DatabaseSync } from 'node:sqlite';
import { readDhanHistoricalOptionRows, listDhanHistoricalOptionExportGroups, streamDhanHistoricalOptionRows, readDhanOptionContracts, storeDhanHistoricalOptionRows, storeDhanOptionMasterSnapshot, getCompletedDhanOptionTasks, updateDhanOptionTask, countDhanHistoricalOptionConflicts, summarizeDhanHistoricalOptionCoverage, summarizeDhanHistoricalOptionDataset, recordDhanHistoricalOptionGaps, summarizeDhanHistoricalOptionGaps, listDhanHistoricalOptionGaps, deleteDhanHistoricalOptionRows, reconcileDhanOptionDayCompleteness } from './dhanHistoricalOptionStore';
import { dhanRollingContractIdentity } from './historicalIndexExpiryCalendar';

test('daily calendar status is reconciled from the same minute × series grid as the analyzer',()=>{
  const days=[{date:'2026-11-05',bars:16_044,series:42,status:'complete'},
    {date:'2026-11-02',bars:16_168,series:42,status:'complete'},
    {date:'2026-11-06',bars:16_170,series:42,status:'complete'}];
  const audit=[
    {date:'2026-11-05',expectedMinutes:385,missingSeriesCandles:126,missingCommonMinuteCount:3,unresolvedSeriesRows:16_044},
    {date:'2026-11-02',expectedMinutes:385,missingSeriesCandles:2,missingCommonMinuteCount:0,unresolvedSeriesRows:16_168},
    {date:'2026-11-06',expectedMinutes:385,missingSeriesCandles:0,missingCommonMinuteCount:0,unresolvedSeriesRows:0},
  ];
  const reconciled=reconcileDhanOptionDayCompleteness(days,audit,42);
  assert.deepEqual(reconciled.map(day=>[day.status,day.expectedCandles,day.presentCandles,day.missingSeriesCandles]),[
    ['partial',16_170,16_044,126],['partial',16_170,16_168,2],['complete',16_170,16_170,0],
  ]);
  assert.equal(reconcileDhanOptionDayCompleteness(days,[],42,['2026-11-05'])[0].status,'not-applicable');
  assert.equal(reconcileDhanOptionDayCompleteness(days,[{...audit[2],unresolvedSeriesRows:15_750}],42)[2].status,'identity-unresolved');
});

test('normalized option history, streamed export grouping, and completed tasks persist idempotently', async () => {
  const priorCwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dhan-option-store-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  try {
    process.chdir(temp);
    const contract = { underlying:'NIFTY',securityId:'exact-101',tradingSymbol:'NIFTY26NOV24150CE',expiryDate:'2026-11-26',
      expiryFlag:'W' as const,optionType:'CE' as const,strike:24150,exchangeSegment:'NSE_FNO',instrument:'OPTIDX' as const };
    storeDhanOptionMasterSnapshot('feedhash','2026-11-24T12:00:00.000Z',[contract]);
    assert.equal(readDhanOptionContracts('NIFTY')[0].securityId,'exact-101');
    const row = { underlying:'NIFTY',securityId:'',expiryDate:'2026-11-26',optionType:'CE' as const,strike:24150,
      atmOffset:0,expiryStep:1 as const,expiryCycle:'WEEKLY' as const,timestamp:1795501500000,time:'2026-11-24 09:15',interval:'1m',open:10,high:12,low:9,close:11,
      volume:100,impliedVolatilityPercent:18,underlyingSpot:24125,dataSource:'fyers-expired' as const,downloadJobId:'job-a',
      providerContractId:'NSE:NIFTY26NOV24150CE' };
    storeDhanHistoricalOptionRows([row]);
    storeDhanHistoricalOptionRows([{ ...row,close:11.25,atmOffset:-2 }]);
    assert.equal(countDhanHistoricalOptionConflicts({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'}),1);
    assert.equal(summarizeDhanHistoricalOptionCoverage({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'}).length,1);
    assert.equal(summarizeDhanHistoricalOptionDataset({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'}).bars,1);
    const rows = readDhanHistoricalOptionRows({ underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',offsets:[-2],optionTypes:['CE'] });
    assert.equal(rows.length,1);
    assert.equal(rows[0].close,11.25);
    assert.equal(rows[0].downloadJobId,'job-a');
    assert.equal(rows[0].providerContractId,'NSE:NIFTY26NOV24150CE');
    assert.equal(rows[0].expiryStep,1,'the selected expiry offset persists with each historical candle');
    assert.equal(rows[0].expiryCycle,'WEEKLY','the expiry cycle persists with each historical candle');
    assert.equal(rows[0].impliedVolatilityPercent,18,'the historical volatility source is preserved for delta-based contract selection');
    assert.equal(countDhanHistoricalOptionConflicts({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',expiryCycle:'WEEKLY'}),1);
    assert.equal(countDhanHistoricalOptionConflicts({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',expiryCycle:'MONTHLY'}),0);
    storeDhanHistoricalOptionRows([{ ...row, expiryCycle:'MONTHLY', atmOffset:-2, close:10.75 }]);
    const cycleRows = readDhanHistoricalOptionRows({ underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',offsets:[-2],optionTypes:['CE'] });
    assert.equal(cycleRows.length,2,'the same exact contract can belong to distinct weekly and monthly rolling series');
    const filter = { underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',offsets:[-2],optionTypes:['CE'],expiryCycle:'WEEKLY' as const,
      expiryDates:['2026-11-26'],downloadJobId:'job-a' };
    const groups = listDhanHistoricalOptionExportGroups(filter);
    assert.equal(groups.length,1);
    assert.equal(groups[0].expiryDate,'2026-11-26');
    assert.equal(groups[0].optionType,'CE');
    assert.equal(groups[0].strike,24150);
    assert.equal(groups[0].month,'2026-11');
    assert.equal(groups[0].bars,1);
    const groupsWithoutCurrentMasterExpiry = listDhanHistoricalOptionExportGroups({
      underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m',offsets:[-2],optionTypes:['CE'],expiryCycle:'WEEKLY',downloadJobId:'job-a',
    });
    assert.equal(groupsWithoutCurrentMasterExpiry.length,1,'provider contract rows export without a current Dhan-master expiry filter');
    const streamed = [];
    for await (const item of streamDhanHistoricalOptionRows(filter)) streamed.push(item);
    assert.equal(streamed.length,1);
    assert.equal(streamed[0].atmOffset,-2);
    updateDhanOptionTask('job-a','individual|exact-101','running');
    updateDhanOptionTask('job-a','individual|exact-101','complete');
    assert.deepEqual([...getCompletedDhanOptionTasks('job-a')],['individual|exact-101']);
  } finally {
    restoreDataDirectory();
    process.chdir(priorCwd);
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('historical option and conflict tables expose the timestamp columns used by queries',()=>{
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-option-schema-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  try{
    process.chdir(temp);
    storeDhanHistoricalOptionRows([{underlying:'BANKNIFTY',securityId:'',expiryDate:'2026-11-26',optionType:'PE',strike:56000,atmOffset:0,
      timestamp:1795501500000,time:'2026-11-24 09:15',interval:'1m',open:10,high:12,low:9,close:11,volume:100,underlyingSpot:56000,
      dataSource:'fyers-expired',downloadJobId:'schema-job'}]);
    const db=new DatabaseSync(path.join(temp,'data','dhan_historical_options.sqlite'));
    const candleColumns=new Set(db.prepare('PRAGMA table_info(dhan_historical_option_candles)').all().map((column:any)=>column.name));
    const conflictColumns=new Set(db.prepare('PRAGMA table_info(dhan_historical_option_conflicts)').all().map((column:any)=>column.name));
    const conflictIndexes=new Set(db.prepare('PRAGMA index_list(dhan_historical_option_conflicts)').all().map((index:any)=>index.name));db.close();
    assert.ok(candleColumns.has('time'));assert.ok(candleColumns.has('timestamp'));assert.ok(candleColumns.has('expiry_step'));assert.ok(candleColumns.has('expiry_cycle'));assert.ok(candleColumns.has('implied_volatility_percent'));assert.ok(conflictColumns.has('timestamp'));assert.ok(conflictColumns.has('expiry_cycle'));assert.equal(conflictColumns.has('time'),false);
    assert.equal(countDhanHistoricalOptionConflicts({underlying:'BANKNIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'}),0);
    assert.ok(conflictIndexes.has('idx_dhan_historical_option_conflict_lookup'),'conflict count lookups receive the additive range index');
  }finally{restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});}
});

test('provider timestamp gaps remain auditable across retries, resolve on a stored candle, and reopen after deletion',()=>{
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-option-gap-ledger-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  try{
    process.chdir(temp);
    const timestamp=Date.parse('2026-11-05T09:15:00+05:30');
    const gap={timestamp,time:'2026-11-05 09:15'};
    const request={underlying:'NIFTY',interval:'1m',expiryCycle:'WEEKLY' as const,expiryStep:0 as const,optionType:'CE' as const,
      atmOffset:-7,jobId:'gap-job',reason:'Dhan returned HTTP 200 but omitted this expected timestamp.',missing:[gap,
        {timestamp:timestamp+60_000,time:'2026-11-05 09:16'}]};
    recordDhanHistoricalOptionGaps(request);
    recordDhanHistoricalOptionGaps({...request,reason:'Retry returned the same partial session.'});
    let summary=summarizeDhanHistoricalOptionGaps({underlying:'NIFTY',from:'2026-11-05',to:'2026-11-05',interval:'1m',
      expiryCycle:'WEEKLY',expiryStep:0,offsets:[-7],optionTypes:['CE'],status:'unresolved'});
    assert.equal(summary.length,1);assert.equal(summary[0].gapCount,2);assert.equal(summary[0].totalAttempts,4);assert.equal(summary[0].maxAttempts,2);
    storeDhanHistoricalOptionRows([{underlying:'NIFTY',securityId:'',expiryDate:'ROLLING_WEEKLY_0',optionType:'CE',strike:24100,atmOffset:-7,
      expiryStep:0,expiryCycle:'WEEKLY',timestamp,time:'2026-11-05 09:15',interval:'1m',open:100,high:101,low:99,close:100,
      volume:10,underlyingSpot:24125,dataSource:'dhan-rolling',downloadJobId:'gap-job',providerContractId:'DHAN_ROLLING:WEEKLY:0:CE:-7'}]);
    const rows=listDhanHistoricalOptionGaps({underlying:'NIFTY',from:'2026-11-05',to:'2026-11-05',interval:'1m',expiryCycle:'WEEKLY',expiryStep:0,offsets:[-7],optionTypes:['CE']});
    assert.equal(rows.find(row=>row.timestamp===timestamp)?.status,'resolved');
    assert.equal(rows.find(row=>row.timestamp===timestamp+60_000)?.status,'unresolved');
    summary=summarizeDhanHistoricalOptionGaps({underlying:'NIFTY',from:'2026-11-05',to:'2026-11-05',interval:'1m',
      expiryCycle:'WEEKLY',expiryStep:0,offsets:[-7],optionTypes:['CE'],status:'unresolved'});
    assert.equal(summary[0].gapCount,1,'only the actually persisted timestamp leaves the unresolved ledger');
    deleteDhanHistoricalOptionRows({underlying:'NIFTY',from:'2026-11-05',to:'2026-11-05',expiryCycle:'WEEKLY',expiryStep:0,offsets:[-7],optionTypes:['CE']});
    summary=summarizeDhanHistoricalOptionGaps({underlying:'NIFTY',from:'2026-11-05',to:'2026-11-05',interval:'1m',
      expiryCycle:'WEEKLY',expiryStep:0,offsets:[-7],optionTypes:['CE'],status:'unresolved'});
    assert.equal(summary[0].gapCount,2,'a deliberate candle deletion reopens its matching expected-timestamp gap');
  }finally{restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});}
});

test('expiry-cycle schema migration preserves legacy candles and marks their cycle unknown',()=>{
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-option-cycle-migration-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  try{
    process.chdir(temp);fs.mkdirSync(path.join(temp,'data'),{recursive:true});
    const db=new DatabaseSync(path.join(temp,'data','dhan_historical_options.sqlite'));
    db.exec(`CREATE TABLE dhan_historical_option_candles (
      underlying TEXT NOT NULL, security_id TEXT NOT NULL, expiry_date TEXT NOT NULL, option_type TEXT NOT NULL,
      strike REAL NOT NULL, atm_offset INTEGER NOT NULL, expiry_step INTEGER NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL, time TEXT NOT NULL, interval TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL,
      low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL, underlying_spot REAL NOT NULL,
      data_source TEXT NOT NULL, download_job_id TEXT NOT NULL, provider_contract_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(underlying,expiry_date,option_type,strike,interval,timestamp)
    ) WITHOUT ROWID;
    INSERT INTO dhan_historical_option_candles VALUES('NIFTY','id','2026-11-26','CE',24150,0,1,1795501500000,
      '2026-11-24 09:15','1m',10,12,9,11,100,24125,'fyers-expired','old-job','NSE:NIFTY26NOV24150CE');`);
    db.exec(`CREATE TABLE dhan_historical_option_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,underlying TEXT NOT NULL,expiry_date TEXT NOT NULL,option_type TEXT NOT NULL,
      strike REAL NOT NULL,interval TEXT NOT NULL,timestamp INTEGER NOT NULL,existing_source TEXT NOT NULL,
      incoming_source TEXT NOT NULL,existing_ohlcv TEXT NOT NULL,incoming_ohlcv TEXT NOT NULL,recorded_at TEXT NOT NULL
    );`);
    db.close();
    storeDhanHistoricalOptionRows([{underlying:'NIFTY',securityId:'',expiryDate:'2026-11-26',optionType:'CE',strike:24150,
      atmOffset:0,expiryStep:1,expiryCycle:'WEEKLY',timestamp:1795501560000,time:'2026-11-24 09:16',interval:'1m',open:11,high:13,
      low:10,close:12,volume:100,underlyingSpot:24125,dataSource:'fyers-expired',downloadJobId:'new-job'}]);
    const rows=readDhanHistoricalOptionRows({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'});
    assert.equal(rows.length,2);
    assert.equal(rows.find(row=>row.downloadJobId==='old-job')?.expiryCycle,'UNKNOWN');
    assert.equal(rows.find(row=>row.downloadJobId==='old-job')?.close,11);
    assert.equal(rows.find(row=>row.downloadJobId==='old-job')?.impliedVolatilityPercent,null,'legacy candles remain intact and explicitly lack IV');
    assert.equal(rows.find(row=>row.downloadJobId==='new-job')?.expiryCycle,'WEEKLY');
    const schema=new DatabaseSync(path.join(temp,'data','dhan_historical_options.sqlite'));
    const conflictColumns=new Set(schema.prepare('PRAGMA table_info(dhan_historical_option_conflicts)').all().map((column:any)=>column.name));
    schema.close();
    assert.ok(conflictColumns.has('expiry_cycle'));
    assert.ok(conflictColumns.has('expiry_step'));
  }finally{restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});}
});

test('concrete expiry rows do not silently delete separate unresolved rolling rows',()=>{
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-option-expiry-preserve-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  try{
    process.chdir(temp);
    const common={underlying:'NIFTY',securityId:'',optionType:'CE' as const,strike:24150,atmOffset:0,expiryStep:0 as const,expiryCycle:'WEEKLY' as const,
      timestamp:1795501500000,time:'2026-11-24 09:15',interval:'1m',open:10,high:12,low:9,close:11,volume:100,underlyingSpot:24125,
      dataSource:'dhan-rolling' as const,downloadJobId:'job',providerContractId:'DHAN_ROLLING:WEEKLY:0:CE:0'};
    storeDhanHistoricalOptionRows([{...common,expiryDate:'ROLLING_WEEKLY_0'}]);
    storeDhanHistoricalOptionRows([{...common,expiryDate:'2026-11-24',providerContractId:'NSE:NIFTY26NOV24150CE'}]);
    const rows=readDhanHistoricalOptionRows({underlying:'NIFTY',from:'2026-11-24',to:'2026-11-24',interval:'1m'});
    assert.deepEqual(rows.map(row=>row.expiryDate).sort(),['2026-11-24','ROLLING_WEEKLY_0']);
  }finally{restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});}
});

test('validated archives include Dhan rolling rows with exact request and calendar identity',async()=>{
  const priorCwd=process.cwd();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dhan-option-archive-validation-'));
  const restoreDataDirectory=isolateTestDataDirectory(temp);
  try{
    process.chdir(temp);
    const base={underlying:'NIFTY',expiryDate:'2026-11-23',optionType:'CE' as const,expiryStep:0 as const,expiryCycle:'WEEKLY' as const,
      timestamp:Date.parse('2026-11-23T09:15:00+05:30'),time:'2026-11-23 09:15',interval:'1m',open:10,high:12,low:9,close:11,volume:100,underlyingSpot:24125};
    storeDhanHistoricalOptionRows([{...base,securityId:'NIFTY-EXACT',strike:24150,atmOffset:0,dataSource:'fyers-expired',downloadJobId:'archive-test',providerContractId:'NSE:NIFTYCE24150'}]);
    storeDhanHistoricalOptionRows([{...base,securityId:'',strike:24200,atmOffset:1,dataSource:'dhan-rolling',downloadJobId:'archive-test',providerContractId:'DHAN_ROLLING:WEEKLY:0:CE:1'}]);
    const requestIdentity=dhanRollingContractIdentity({sessionDate:'2026-11-23',symbol:'NIFTY',cycle:'WEEKLY',expiryStep:0,optionType:'CE',atmOffset:2});
    assert.ok(requestIdentity);
    storeDhanHistoricalOptionRows([{...base,securityId:'',strike:24250,atmOffset:2,dataSource:'dhan-rolling',downloadJobId:'archive-test',providerContractId:requestIdentity}]);
    const filter={underlying:'NIFTY',from:'2026-11-23',to:'2026-11-23',interval:'1m',expiryCycle:'WEEKLY' as const,expiryStep:0 as const,offsets:[0,1,2],optionTypes:['CE']};
    assert.equal(summarizeDhanHistoricalOptionDataset(filter).bars,3);
    const groups=listDhanHistoricalOptionExportGroups(filter);
    assert.equal(groups.length,2);
    assert.equal(groups[0].strike,24150);
    assert.equal(groups[1].strike,24250);
    const allGroups=listDhanHistoricalOptionExportGroups(filter,{includeUnverified:true});
    assert.equal(allGroups.reduce((sum,group)=>sum+group.bars,0),3,'database ZIP grouping must retain rolling rows');
    assert.equal(allGroups.filter(group=>group.identityStatus==='verified').reduce((sum,group)=>sum+group.bars,0),2);
    assert.equal(allGroups.filter(group=>group.identityStatus==='unverified').reduce((sum,group)=>sum+group.bars,0),1);
    const archived=[];
    for await(const row of streamDhanHistoricalOptionRows({...filter,validatedOnly:true}))archived.push(row);
    assert.equal(archived.length,2);
    assert.deepEqual(archived.map(row=>row.dataSource).sort(),['dhan-rolling','fyers-expired']);
    const unverified=[];
    for await(const row of streamDhanHistoricalOptionRows({...filter,identityStatus:'unverified'}))unverified.push(row);
    assert.equal(unverified.length,1,'legacy rows without request identity remain available only in the labelled unverified ZIP section');
  }finally{restoreDataDirectory();process.chdir(priorCwd);fs.rmSync(temp,{recursive:true,force:true});}
});
