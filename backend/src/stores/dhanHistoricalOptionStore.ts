import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';
import { isVerifiedDhanRollingContractIdentity } from './historicalIndexExpiryCalendar';

export type DhanOptionContract = {
  underlying: string; securityId: string; tradingSymbol: string; expiryDate: string; expiryFlag: 'W' | 'M';
  optionType: 'CE' | 'PE'; strike: number; exchangeSegment: string; instrument: 'OPTIDX' | 'OPTSTK';
};

export type DhanHistoricalOptionRow = {
  underlying: string; securityId: string; expiryDate: string; expiryCycle?: 'WEEKLY'|'MONTHLY'|'UNKNOWN'; optionType: 'CE' | 'PE'; strike: number;
  atmOffset: number; expiryStep?: 0|1; timestamp: number; time: string; interval: string;
  open: number; high: number; low: number; close: number; volume: number; underlyingSpot: number;
  impliedVolatilityPercent?: number;
  dataSource: 'dhan-individual' | 'dhan-rolling' | 'fyers-expired'; downloadJobId: string; providerContractId?: string;
};

const initializedDatabasePaths = new Set<string>();

function openDb() {
  const filePath = getDataFilePath('dhan_historical_options.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec(`PRAGMA busy_timeout=10000;
    PRAGMA journal_mode=WAL;`);
  if (initializedDatabasePaths.has(filePath)) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS dhan_instrument_master_snapshots (
      snapshot_id TEXT PRIMARY KEY, captured_at TEXT NOT NULL, source_hash TEXT NOT NULL, contract_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dhan_option_contracts (
      snapshot_id TEXT NOT NULL, underlying TEXT NOT NULL, security_id TEXT NOT NULL, trading_symbol TEXT NOT NULL,
      expiry_date TEXT NOT NULL, expiry_flag TEXT NOT NULL, option_type TEXT NOT NULL, strike REAL NOT NULL,
      exchange_segment TEXT NOT NULL, instrument TEXT NOT NULL,
      PRIMARY KEY(snapshot_id,security_id),
      FOREIGN KEY(snapshot_id) REFERENCES dhan_instrument_master_snapshots(snapshot_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_dhan_contract_lookup
      ON dhan_option_contracts(underlying,expiry_date,option_type,strike);
    CREATE TABLE IF NOT EXISTS dhan_historical_option_candles (
      underlying TEXT NOT NULL, security_id TEXT NOT NULL, expiry_date TEXT NOT NULL,
      option_type TEXT NOT NULL, strike REAL NOT NULL, atm_offset INTEGER NOT NULL, expiry_step INTEGER NOT NULL DEFAULT 0,
      expiry_cycle TEXT NOT NULL DEFAULT 'UNKNOWN',
      timestamp INTEGER NOT NULL, time TEXT NOT NULL, interval TEXT NOT NULL,
      open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
      implied_volatility_percent REAL,
      underlying_spot REAL NOT NULL, data_source TEXT NOT NULL, download_job_id TEXT NOT NULL,
      provider_contract_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(underlying,expiry_date,option_type,strike,interval,timestamp,expiry_cycle)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS dhan_historical_option_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,underlying TEXT NOT NULL,expiry_date TEXT NOT NULL,expiry_cycle TEXT NOT NULL DEFAULT 'UNKNOWN',expiry_step INTEGER NOT NULL DEFAULT 0,option_type TEXT NOT NULL,
      strike REAL NOT NULL,interval TEXT NOT NULL,timestamp INTEGER NOT NULL,existing_source TEXT NOT NULL,
      incoming_source TEXT NOT NULL,existing_ohlcv TEXT NOT NULL,incoming_ohlcv TEXT NOT NULL,recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dhan_historical_option_roll
      ON dhan_historical_option_candles(underlying,interval,timestamp,option_type,atm_offset);
    CREATE INDEX IF NOT EXISTS idx_dhan_historical_option_export_job
      ON dhan_historical_option_candles(download_job_id,underlying,interval,time,expiry_date,option_type,strike);
    CREATE TABLE IF NOT EXISTS dhan_option_download_tasks (
      job_id TEXT NOT NULL, task_key TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(job_id,task_key)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS dhan_historical_option_gaps (
      underlying TEXT NOT NULL,interval TEXT NOT NULL,expiry_cycle TEXT NOT NULL,expiry_step INTEGER NOT NULL,
      option_type TEXT NOT NULL,atm_offset INTEGER NOT NULL,timestamp INTEGER NOT NULL,expected_time TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('unresolved','resolved')),attempts INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,last_job_id TEXT NOT NULL,first_seen_at TEXT NOT NULL,last_seen_at TEXT NOT NULL,resolved_at TEXT,
      PRIMARY KEY(underlying,interval,expiry_cycle,expiry_step,option_type,atm_offset,timestamp)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_dhan_option_gaps_range
      ON dhan_historical_option_gaps(underlying,interval,expiry_cycle,expiry_step,expected_time,status,option_type,atm_offset);
    CREATE TABLE IF NOT EXISTS dhan_historical_option_coverage (
      underlying TEXT NOT NULL, interval TEXT NOT NULL, expiry_cycle TEXT NOT NULL, expiry_step INTEGER NOT NULL,
      option_type TEXT NOT NULL, atm_offset INTEGER NOT NULL, range_from TEXT NOT NULL, range_to TEXT NOT NULL,
      PRIMARY KEY(underlying,interval,expiry_cycle,expiry_step,option_type,atm_offset,range_from,range_to)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS dhan_option_master_probe_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, attempted_at TEXT NOT NULL, endpoint TEXT NOT NULL,
      request_json TEXT NOT NULL, http_status INTEGER, error_code TEXT, message TEXT, candle_count INTEGER,
      contract_state TEXT NOT NULL
    );`);
  const probeColumns = db.prepare('PRAGMA table_info(dhan_option_master_probe_log)').all() as Array<{ name: string }>;
  if (!probeColumns.some(column => column.name === 'candle_count')) db.exec('ALTER TABLE dhan_option_master_probe_log ADD COLUMN candle_count INTEGER');
  const candleColumns = db.prepare('PRAGMA table_info(dhan_historical_option_candles)').all() as Array<{name:string}>;
  if(!candleColumns.some(column=>column.name==='expiry_step')) {
    db.exec('ALTER TABLE dhan_historical_option_candles ADD COLUMN expiry_step INTEGER NOT NULL DEFAULT 0');
  }
  if (!candleColumns.some(column=>column.name==='provider_contract_id')) {
    db.exec("ALTER TABLE dhan_historical_option_candles ADD COLUMN provider_contract_id TEXT NOT NULL DEFAULT ''");
  }
  if (!candleColumns.some(column=>column.name==='implied_volatility_percent')) {
    db.exec('ALTER TABLE dhan_historical_option_candles ADD COLUMN implied_volatility_percent REAL');
  }
  if (!candleColumns.some(column=>column.name==='expiry_cycle')) {
    try { db.exec(`BEGIN IMMEDIATE;
      DROP INDEX IF EXISTS idx_dhan_historical_option_roll;
      DROP INDEX IF EXISTS idx_dhan_historical_option_export_job;
      CREATE TABLE dhan_historical_option_candles_cycle_migration (
        underlying TEXT NOT NULL, security_id TEXT NOT NULL, expiry_date TEXT NOT NULL,
        option_type TEXT NOT NULL, strike REAL NOT NULL, atm_offset INTEGER NOT NULL, expiry_step INTEGER NOT NULL DEFAULT 0,
        expiry_cycle TEXT NOT NULL DEFAULT 'UNKNOWN', timestamp INTEGER NOT NULL, time TEXT NOT NULL, interval TEXT NOT NULL,
        open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
        implied_volatility_percent REAL,
        underlying_spot REAL NOT NULL, data_source TEXT NOT NULL, download_job_id TEXT NOT NULL,
        provider_contract_id TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(underlying,expiry_date,option_type,strike,interval,timestamp,expiry_cycle)
      ) WITHOUT ROWID;
      INSERT INTO dhan_historical_option_candles_cycle_migration
        (underlying,security_id,expiry_date,option_type,strike,atm_offset,expiry_step,expiry_cycle,timestamp,time,interval,
         open,high,low,close,volume,implied_volatility_percent,underlying_spot,data_source,download_job_id,provider_contract_id)
      SELECT underlying,security_id,expiry_date,option_type,strike,atm_offset,expiry_step,'UNKNOWN',timestamp,time,interval,
        open,high,low,close,volume,implied_volatility_percent,underlying_spot,data_source,download_job_id,provider_contract_id
      FROM dhan_historical_option_candles;
      DROP TABLE dhan_historical_option_candles;
      ALTER TABLE dhan_historical_option_candles_cycle_migration RENAME TO dhan_historical_option_candles;
      CREATE INDEX IF NOT EXISTS idx_dhan_historical_option_roll
        ON dhan_historical_option_candles(underlying,interval,timestamp,option_type,atm_offset,expiry_cycle,expiry_step);
      CREATE INDEX IF NOT EXISTS idx_dhan_historical_option_export_job
        ON dhan_historical_option_candles(download_job_id,underlying,interval,time,expiry_date,option_type,strike);
      COMMIT;`); }
    catch (error) { try { db.exec('ROLLBACK'); } catch {} db.close(); throw error; }
  }
  const conflictColumns=new Set((db.prepare('PRAGMA table_info(dhan_historical_option_conflicts)').all() as Array<{name:string}>).map(column=>column.name));
  if(!conflictColumns.has('expiry_cycle'))db.exec("ALTER TABLE dhan_historical_option_conflicts ADD COLUMN expiry_cycle TEXT NOT NULL DEFAULT 'UNKNOWN'");
  if(!conflictColumns.has('expiry_step'))db.exec('ALTER TABLE dhan_historical_option_conflicts ADD COLUMN expiry_step INTEGER NOT NULL DEFAULT 0');
  const requiredConflictColumns=['underlying','expiry_date','option_type','strike','interval','timestamp','existing_source','incoming_source','existing_ohlcv','incoming_ohlcv','recorded_at'];
  const missingConflictColumns=requiredConflictColumns.filter(column=>!conflictColumns.has(column));
  if(missingConflictColumns.length)throw new Error(`Historical option conflict table schema is incompatible; missing columns: ${missingConflictColumns.join(', ')}`);
  // Read-only production EXPLAIN showed this request path scanning the entire
  // conflict archive; match the range and exact filters used by conflict counts.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dhan_historical_option_conflict_lookup
    ON dhan_historical_option_conflicts(underlying,interval,timestamp,expiry_cycle,expiry_step,option_type,strike,expiry_date)`);
  initializedDatabasePaths.add(filePath);
  return db;
}

export function storeDhanOptionMasterSnapshot(sourceHash: string, capturedAt: string, contracts: DhanOptionContract[]) {
  const snapshotId = `${capturedAt.slice(0, 10)}_${sourceHash.slice(0, 16)}`;
  const db = openDb();
  try {
    if (db.prepare('SELECT 1 FROM dhan_instrument_master_snapshots WHERE snapshot_id=?').get(snapshotId)) return snapshotId;
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT OR IGNORE INTO dhan_instrument_master_snapshots(snapshot_id,captured_at,source_hash,contract_count) VALUES(?,?,?,?)')
      .run(snapshotId,capturedAt,sourceHash,contracts.length);
    const insert = db.prepare('INSERT OR IGNORE INTO dhan_option_contracts VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const c of contracts) insert.run(snapshotId,c.underlying,c.securityId,c.tradingSymbol,c.expiryDate,c.expiryFlag,c.optionType,c.strike,c.exchangeSegment,c.instrument);
    db.exec('COMMIT');
    return snapshotId;
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  finally { db.close(); }
}

export function readDhanOptionContracts(underlying: string, expiryDate?: string): DhanOptionContract[] {
  const db = openDb();
  try {
    const rows = (expiryDate
      ? db.prepare(`SELECT c.underlying,c.security_id AS securityId,c.trading_symbol AS tradingSymbol,c.expiry_date AS expiryDate,
          c.expiry_flag AS expiryFlag,c.option_type AS optionType,c.strike,c.exchange_segment AS exchangeSegment,c.instrument
          FROM dhan_option_contracts c JOIN dhan_instrument_master_snapshots s USING(snapshot_id)
          WHERE c.underlying=? AND c.expiry_date=? ORDER BY s.captured_at DESC`).all(underlying,expiryDate)
      : db.prepare(`SELECT c.underlying,c.security_id AS securityId,c.trading_symbol AS tradingSymbol,c.expiry_date AS expiryDate,
          c.expiry_flag AS expiryFlag,c.option_type AS optionType,c.strike,c.exchange_segment AS exchangeSegment,c.instrument
          FROM dhan_option_contracts c JOIN dhan_instrument_master_snapshots s USING(snapshot_id)
          WHERE c.underlying=? ORDER BY s.captured_at DESC`).all(underlying)) as unknown as DhanOptionContract[];
    const unique = new Map<string,DhanOptionContract>();
    for (const row of rows) unique.set(`${row.expiryDate}|${row.optionType}|${row.strike}`, unique.get(`${row.expiryDate}|${row.optionType}|${row.strike}`) || row);
    return [...unique.values()];
  } finally { db.close(); }
}

export function latestDhanOptionMasterStatus(underlying: string) {
  const db = openDb();
  try {
    const snapshot = db.prepare(`SELECT s.snapshot_id AS snapshotId,s.captured_at AS capturedAt,s.source_hash AS sourceHash,
      COUNT(c.security_id) AS contracts FROM dhan_instrument_master_snapshots s LEFT JOIN dhan_option_contracts c USING(snapshot_id)
      WHERE c.underlying=? GROUP BY s.snapshot_id ORDER BY s.captured_at DESC LIMIT 1`).get(underlying) as any;
    const expired = db.prepare(`SELECT COUNT(DISTINCT security_id) AS contracts FROM dhan_option_contracts
      WHERE underlying=? AND expiry_date < date('now')`).get(underlying) as any;
    const history = db.prepare(`SELECT COUNT(DISTINCT s.snapshot_id) AS snapshotCount,
      MIN(s.captured_at) AS firstCapturedAt,MAX(s.captured_at) AS lastCapturedAt,
      MIN(c.expiry_date) AS firstExpiry,MAX(c.expiry_date) AS lastExpiry
      FROM dhan_instrument_master_snapshots s JOIN dhan_option_contracts c USING(snapshot_id)
      WHERE c.underlying=?`).get(underlying) as any;
    return { snapshot: snapshot || null, archivedExpiredContractIds: expired?.contracts || 0,
      historicalAvailability: { snapshotCount: history?.snapshotCount || 0, firstCapturedAt: history?.firstCapturedAt || null,
        lastCapturedAt: history?.lastCapturedAt || null, firstExpiry: history?.firstExpiry || null, lastExpiry: history?.lastExpiry || null } };
  } finally { db.close(); }
}

export type DhanHistoricalOptionCoverage = {
  underlying:string; interval:string; expiryCycle:'WEEKLY'|'MONTHLY'; expiryStep:0|1;
  optionType:'CE'|'PE'; atmOffset:number; rangeFrom:string; rangeTo:string;
};

export function storeDhanHistoricalOptionRows(rows: DhanHistoricalOptionRow[], coverage?: DhanHistoricalOptionCoverage, options: { insertOnly?: boolean } = {}) {
  if (!rows.length && !coverage) return 0;
  const db = openDb();
  try {
    db.exec('BEGIN IMMEDIATE');
    // Keep the fresh-download path to one SQLite write per candle. The old
    // SELECT-before-UPSERT did a second index lookup for every new minute bar;
    // only collide with existing rows when a repeat download needs conflict
    // comparison and metadata refresh.
    const insert = db.prepare(`INSERT INTO dhan_historical_option_candles
      (underlying,security_id,expiry_date,option_type,strike,atm_offset,expiry_step,expiry_cycle,timestamp,time,interval,open,high,low,close,volume,implied_volatility_percent,underlying_spot,data_source,download_job_id,provider_contract_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(underlying,expiry_date,option_type,strike,interval,timestamp,expiry_cycle) DO NOTHING`);
    const update = db.prepare(`UPDATE dhan_historical_option_candles SET
      security_id=?,atm_offset=?,expiry_step=?,time=?,open=?,high=?,low=?,close=?,volume=?,implied_volatility_percent=?,
      underlying_spot=?,data_source=?,download_job_id=?,provider_contract_id=?
      WHERE underlying=? AND expiry_date=? AND option_type=? AND strike=? AND interval=? AND timestamp=? AND expiry_cycle=?`);
    const existing = db.prepare(`SELECT open,high,low,close,volume,data_source AS dataSource,atm_offset AS atmOffset,underlying_spot AS underlyingSpot FROM dhan_historical_option_candles
      WHERE underlying=? AND expiry_date=? AND option_type=? AND strike=? AND interval=? AND timestamp=? AND expiry_cycle=?`);
    const correctRollingMapping=db.prepare(`UPDATE dhan_historical_option_candles SET atm_offset=?,underlying_spot=?,provider_contract_id=?
      WHERE underlying=? AND expiry_date=? AND option_type=? AND strike=? AND interval=? AND timestamp=? AND expiry_cycle=?`);
    const conflict = db.prepare(`INSERT INTO dhan_historical_option_conflicts(underlying,expiry_date,expiry_cycle,expiry_step,option_type,strike,interval,timestamp,
      existing_source,incoming_source,existing_ohlcv,incoming_ohlcv,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    if(coverage)db.prepare(`INSERT OR IGNORE INTO dhan_historical_option_coverage
      (underlying,interval,expiry_cycle,expiry_step,option_type,atm_offset,range_from,range_to) VALUES(?,?,?,?,?,?,?,?)`)
      .run(coverage.underlying,coverage.interval,coverage.expiryCycle,coverage.expiryStep,coverage.optionType,coverage.atmOffset,coverage.rangeFrom,coverage.rangeTo);
    for (const row of rows) {
      const expiryCycle=row.expiryCycle||'UNKNOWN';
      const inserted=insert.run(row.underlying,row.securityId,row.expiryDate,row.optionType,row.strike,row.atmOffset,row.expiryStep??0,expiryCycle,row.timestamp,row.time,row.interval,row.open,row.high,row.low,row.close,row.volume,row.impliedVolatilityPercent??null,row.underlyingSpot,row.dataSource,row.downloadJobId,row.providerContractId||'');
      if(Number(inserted.changes)===0){
        const prior=existing.get(row.underlying,row.expiryDate,row.optionType,row.strike,row.interval,row.timestamp,expiryCycle) as any;
        if(options.insertOnly){
          // Keep stored OHLCV immutable, but repair a stale offset/spot mapping
          // when a fresh Dhan rolling response proves the same contract's ATM.
          if(prior?.dataSource==='dhan-rolling'&&row.dataSource==='dhan-rolling'&&Number(prior.atmOffset)!==row.atmOffset){
            correctRollingMapping.run(row.atmOffset,row.underlyingSpot,row.providerContractId||'',row.underlying,row.expiryDate,row.optionType,row.strike,row.interval,row.timestamp,expiryCycle);
          }
          continue;
        }
        if(prior&&(prior.open!==row.open||prior.high!==row.high||prior.low!==row.low||prior.close!==row.close||prior.volume!==row.volume)){
          conflict.run(row.underlying,row.expiryDate,expiryCycle,row.expiryStep??0,row.optionType,row.strike,row.interval,row.timestamp,prior.dataSource,row.dataSource,
            JSON.stringify({open:prior.open,high:prior.high,low:prior.low,close:prior.close,volume:prior.volume}),
            JSON.stringify({open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume}),new Date().toISOString());
        }
        update.run(row.securityId,row.atmOffset,row.expiryStep??0,row.time,row.open,row.high,row.low,row.close,row.volume,row.impliedVolatilityPercent??null,
          row.underlyingSpot,row.dataSource,row.downloadJobId,row.providerContractId||'',row.underlying,row.expiryDate,row.optionType,row.strike,row.interval,row.timestamp,expiryCycle);
      }
    }
    const resolveGap=db.prepare(`UPDATE dhan_historical_option_gaps SET status='resolved',resolved_at=?,last_seen_at=?
      WHERE underlying=? AND interval=? AND expiry_cycle=? AND expiry_step=? AND option_type=? AND atm_offset=? AND timestamp=? AND status='unresolved'`);
    const now=new Date().toISOString();
    for(const row of rows)resolveGap.run(now,now,row.underlying,row.interval,row.expiryCycle||'UNKNOWN',row.expiryStep??0,row.optionType,row.atmOffset,row.timestamp);
    db.exec('COMMIT');
    return rows.length;
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  finally { db.close(); }
}

export type DhanHistoricalOptionGapInput={underlying:string;interval:string;expiryCycle:'WEEKLY'|'MONTHLY';expiryStep:0|1;
  optionType:'CE'|'PE';atmOffset:number;jobId:string;reason:string;missing:Array<{timestamp:number;time:string}>};

/** Persist exact missing rolling-series timestamps and provider/job evidence without guessing a concrete contract expiry. */
export function recordDhanHistoricalOptionGaps(input:DhanHistoricalOptionGapInput):number{
  return recordDhanHistoricalOptionGapBatch([input]);
}

export function recordDhanHistoricalOptionGapBatch(inputs:readonly DhanHistoricalOptionGapInput[]):number{
  const reports=inputs.filter(input=>input.missing.length>0);
  const total=reports.reduce((count,input)=>count+input.missing.length,0);
  if(!total)return 0;
  const db=openDb();const now=new Date().toISOString();
  try{
    db.exec('BEGIN IMMEDIATE');
    const upsert=db.prepare(`INSERT INTO dhan_historical_option_gaps
      (underlying,interval,expiry_cycle,expiry_step,option_type,atm_offset,timestamp,expected_time,status,attempts,reason,last_job_id,first_seen_at,last_seen_at,resolved_at)
      VALUES(?,?,?,?,?,?,?,?,'unresolved',1,?,?,?, ?,NULL)
      ON CONFLICT(underlying,interval,expiry_cycle,expiry_step,option_type,atm_offset,timestamp) DO UPDATE SET
        expected_time=excluded.expected_time,status='unresolved',attempts=dhan_historical_option_gaps.attempts+1,
        reason=excluded.reason,last_job_id=excluded.last_job_id,last_seen_at=excluded.last_seen_at,resolved_at=NULL`);
    for(const input of reports)for(const gap of input.missing)upsert.run(input.underlying,input.interval,input.expiryCycle,input.expiryStep,input.optionType,input.atmOffset,
      gap.timestamp,gap.time,input.reason.slice(0,1000),input.jobId,now,now);
    db.exec('COMMIT');return total;
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
  finally{db.close()}
}

export function listDhanHistoricalOptionGaps(input:{underlying:string;from:string;to:string;interval:string;expiryCycle?:'WEEKLY'|'MONTHLY';expiryStep?:0|1;
  offsets?:number[];optionTypes?:Array<'CE'|'PE'>;status?:'unresolved'|'resolved'}):Array<{underlying:string;interval:string;expiryCycle:string;expiryStep:number;
    optionType:'CE'|'PE';atmOffset:number;timestamp:number;time:string;status:'unresolved'|'resolved';attempts:number;reason:string;jobId:string;
    firstSeenAt:string;lastSeenAt:string;resolvedAt:string|null}>{
  const db=openDb();
  try{
    const conditions=['underlying=?','interval=?','timestamp BETWEEN ? AND ?'];
    const values:Array<string|number>=[input.underlying,input.interval,Date.parse(`${input.from}T00:00:00+05:30`),Date.parse(`${input.to}T23:59:59.999+05:30`)];
    if(input.expiryCycle){conditions.push('expiry_cycle=?');values.push(input.expiryCycle)}
    if(input.expiryStep!==undefined){conditions.push('expiry_step=?');values.push(input.expiryStep)}
    if(input.offsets){conditions.push(`atm_offset IN (${input.offsets.map(()=>'?').join(',')||'NULL'})`);values.push(...input.offsets)}
    if(input.optionTypes){conditions.push(`option_type IN (${input.optionTypes.map(()=>'?').join(',')||'NULL'})`);values.push(...input.optionTypes)}
    if(input.status){conditions.push('status=?');values.push(input.status)}
    return db.prepare(`SELECT underlying,interval,expiry_cycle AS expiryCycle,expiry_step AS expiryStep,option_type AS optionType,
      atm_offset AS atmOffset,timestamp,expected_time AS time,status,attempts,reason,last_job_id AS jobId,
      first_seen_at AS firstSeenAt,last_seen_at AS lastSeenAt,resolved_at AS resolvedAt
      FROM dhan_historical_option_gaps WHERE ${conditions.join(' AND ')} ORDER BY timestamp,option_type,atm_offset`).all(...values) as any[];
  }finally{db.close()}
}

export function summarizeDhanHistoricalOptionGaps(input:{underlying:string;from:string;to:string;interval:string;expiryCycle?:'WEEKLY'|'MONTHLY';expiryStep?:0|1;
  offsets?:number[];optionTypes?:Array<'CE'|'PE'>;status?:'unresolved'|'resolved'}):Array<{date:string;optionType:'CE'|'PE';atmOffset:number;status:string;
    gapCount:number;totalAttempts:number;maxAttempts:number;lastAttemptAt:string;reasons:string|null;lastJobId:string}>{
  const db=openDb();
  try{
    const conditions=['underlying=?','interval=?','timestamp BETWEEN ? AND ?'];
    const values:Array<string|number>=[input.underlying,input.interval,Date.parse(`${input.from}T00:00:00+05:30`),Date.parse(`${input.to}T23:59:59.999+05:30`)];
    if(input.expiryCycle){conditions.push('expiry_cycle=?');values.push(input.expiryCycle)}
    if(input.expiryStep!==undefined){conditions.push('expiry_step=?');values.push(input.expiryStep)}
    if(input.offsets){conditions.push(`atm_offset IN (${input.offsets.map(()=>'?').join(',')||'NULL'})`);values.push(...input.offsets)}
    if(input.optionTypes){conditions.push(`option_type IN (${input.optionTypes.map(()=>'?').join(',')||'NULL'})`);values.push(...input.optionTypes)}
    if(input.status){conditions.push('status=?');values.push(input.status)}
    return db.prepare(`SELECT substr(expected_time,1,10) AS date,option_type AS optionType,atm_offset AS atmOffset,status,
      COUNT(*) AS gapCount,SUM(attempts) AS totalAttempts,MAX(attempts) AS maxAttempts,MAX(last_seen_at) AS lastAttemptAt,
      GROUP_CONCAT(DISTINCT reason) AS reasons,MAX(last_job_id) AS lastJobId
      FROM dhan_historical_option_gaps WHERE ${conditions.join(' AND ')}
      GROUP BY substr(expected_time,1,10),option_type,atm_offset,status ORDER BY date,option_type,atm_offset`).all(...values) as any[];
  }finally{db.close()}
}

/** Remove only the selected rolling index-option rows so admins can force a clean re-collection. */
export function deleteDhanHistoricalOptionRows(input:{underlying:string;from:string;to:string;expiryCycle:'WEEKLY'|'MONTHLY';expiryStep:0|1;offsets:number[];optionTypes:Array<'CE'|'PE'>}){
  const db=openDb();
  try{
    db.exec('BEGIN IMMEDIATE');
    const deleted=db.prepare(`DELETE FROM dhan_historical_option_candles
      WHERE underlying=? AND time>=? AND time<=? AND interval='1m' AND expiry_cycle=? AND expiry_step=?
        AND atm_offset IN (${input.offsets.map(()=>'?').join(',')||'NULL'})
        AND option_type IN (${input.optionTypes.map(()=>'?').join(',')||'NULL'})`)
      .run(input.underlying,input.from+' 00:00',input.to+' 23:59',input.expiryCycle,input.expiryStep,...input.offsets,...input.optionTypes);
    db.prepare(`UPDATE dhan_historical_option_gaps SET status='unresolved',reason='Stored candle deleted by administrator; collection is required.',resolved_at=NULL
      WHERE underlying=? AND interval='1m' AND expiry_cycle=? AND expiry_step=? AND expected_time>=? AND expected_time<=?
        AND atm_offset IN (${input.offsets.map(()=>'?').join(',')||'NULL'})
        AND option_type IN (${input.optionTypes.map(()=>'?').join(',')||'NULL'})`)
      .run(input.underlying,input.expiryCycle,input.expiryStep,input.from+' 00:00',input.to+' 23:59',...input.offsets,...input.optionTypes);
    // Coverage ranges are hints; removing overlapping hints prevents legacy
    // range coverage from masking the now-deleted candles during recollection.
    db.prepare(`DELETE FROM dhan_historical_option_coverage WHERE underlying=? AND interval='1m' AND expiry_cycle=? AND expiry_step=?
      AND atm_offset IN (${input.offsets.map(()=>'?').join(',')||'NULL'}) AND option_type IN (${input.optionTypes.map(()=>'?').join(',')||'NULL'})
      AND range_to>=? AND range_from<=?`).run(input.underlying,input.expiryCycle,input.expiryStep,...input.offsets,...input.optionTypes,input.from,input.to);
    db.exec('COMMIT');
    return Number(deleted.changes);
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
  finally{db.close()}
}

export function listDhanHistoricalOptionCoverage(input:{underlying:string;interval:string;expiryCycle:'WEEKLY'|'MONTHLY';expiryStep:0|1;optionType:'CE'|'PE';atmOffset:number}){
  const db=openDb();
  try{return db.prepare(`SELECT range_from AS "from",range_to AS "to" FROM dhan_historical_option_coverage
    WHERE underlying=? AND interval=? AND expiry_cycle=? AND expiry_step=? AND option_type=? AND atm_offset=? ORDER BY range_from`)
    .all(input.underlying,input.interval,input.expiryCycle,input.expiryStep,input.optionType,input.atmOffset) as Array<{from:string;to:string}>;}
  finally{db.close();}
}

export type DhanHistoricalOptionFilter = {
  underlying: string; from: string; to: string; interval: string; offsets?: number[]; optionTypes?: string[];
  strikes?: number[];
  expiryDate?: string; expiryDates?: string[]; expiryCycle?: 'WEEKLY'|'MONTHLY'|'UNKNOWN'; expiryStep?:0|1; securityIds?: string[]; downloadJobId?: string; month?: string; strike?: number;
  validatedOnly?: boolean; identityStatus?:'verified'|'unverified';
};

const verifiedRollingSelectors=['WEEKLY_1','WEEKLY_2','WEEKLY_3','MONTHLY_1','MONTHLY_2','MONTHLY_3'];
const verifiedRollingIdentitySql=`(data_source='dhan-rolling' AND security_id='' AND expiry_step IN (0,1) AND (${verifiedRollingSelectors.map(selector=>
  `${selector.startsWith('WEEKLY')?"expiry_cycle='WEEKLY'":"expiry_cycle IN ('WEEKLY','MONTHLY')"} AND provider_contract_id='DHAN_ROLLING_CONTRACT_V1:NSE_CALENDAR_INFERENCE_V1:'||underlying||':'||expiry_cycle||':'||expiry_step||':'||expiry_date||':PROVIDER_${selector}:'||expiry_cycle||':'||expiry_step||':'||option_type||':'||atm_offset`
).join(' OR ')}))`;
const validExactOptionRowSql = `open>0 AND high>=open AND high>=close AND low>0 AND low<=open AND low<=close AND close>0 AND volume>=0 AND underlying_spot>0 AND ((data_source='dhan-individual' AND security_id<>'') OR (data_source='fyers-expired' AND provider_contract_id<>'') OR ${verifiedRollingIdentitySql})`;
const exactContractIdentitySql = `expiry_date NOT LIKE 'ROLLING_%' AND expiry_cycle IN ('WEEKLY','MONTHLY') AND ${validExactOptionRowSql}`;

export function isVerifiedDhanHistoricalOptionRow(row: Pick<DhanHistoricalOptionRow,
  'underlying'|'time'|'expiryDate'|'expiryStep'|'expiryCycle'|'optionType'|'atmOffset'|'dataSource'|'securityId'|'providerContractId'|'open'|'high'|'low'|'close'|'volume'|'underlyingSpot'>): boolean {
  const rollingIdentity=(row.dataSource==='dhan-rolling'&&(row.expiryCycle==='WEEKLY'||row.expiryCycle==='MONTHLY')&&
    (row.optionType==='CE'||row.optionType==='PE')&&isVerifiedDhanRollingContractIdentity({
      sessionDate:row.time.slice(0,10),symbol:row.underlying,cycle:row.expiryCycle,expiryStep:row.expiryStep??0,
      optionType:row.optionType,atmOffset:row.atmOffset,expiryDate:row.expiryDate,providerContractId:row.providerContractId,
    }));
  return !row.expiryDate.startsWith('ROLLING_') && (row.expiryCycle==='WEEKLY'||row.expiryCycle==='MONTHLY') &&
    row.open>0 && row.high>=row.open && row.high>=row.close && row.low>0 && row.low<=row.open && row.low<=row.close && row.close>0 && row.volume>=0 && row.underlyingSpot>0 &&
    ((row.dataSource==='dhan-individual' && row.securityId!=='') || (row.dataSource==='fyers-expired' && Boolean(row.providerContractId)) || rollingIdentity);
}

function historicalOptionWhere(params: DhanHistoricalOptionFilter) {
  const { underlying,from,to,interval,offsets,optionTypes,expiryDate,expiryDates,expiryCycle,expiryStep,securityIds,downloadJobId,month,strike,strikes,validatedOnly,identityStatus } = params;
  const conditions = ['underlying=?','timestamp BETWEEN ? AND ?','interval=?'];
  const values: Array<string|number> = [underlying,Date.parse(`${from}T00:00:00+05:30`),Date.parse(`${to}T23:59:59.999+05:30`),interval];
  if (offsets?.length && strikes?.length) {
    conditions.push(`(atm_offset IN (${offsets.map(() => '?').join(',')}) OR strike IN (${strikes.map(() => '?').join(',')}))`);
    values.push(...offsets,...strikes);
  } else if (offsets) { conditions.push(`atm_offset IN (${offsets.map(() => '?').join(',') || 'NULL'})`); values.push(...offsets); }
  else if (strikes) { conditions.push(`strike IN (${strikes.map(() => '?').join(',') || 'NULL'})`); values.push(...strikes); }
  if (optionTypes) { conditions.push(`option_type IN (${optionTypes.map(() => '?').join(',') || 'NULL'})`); values.push(...optionTypes); }
  if (expiryDate) { conditions.push('expiry_date=?'); values.push(expiryDate); }
  if (expiryDates) { conditions.push(`expiry_date IN (${expiryDates.map(() => '?').join(',') || 'NULL'})`); values.push(...expiryDates); }
  if (expiryCycle) { conditions.push('expiry_cycle=?'); values.push(expiryCycle); }
  if (expiryStep !== undefined) { conditions.push('expiry_step=?'); values.push(expiryStep); }
  if (securityIds) { conditions.push(`security_id IN (${securityIds.map(() => '?').join(',') || 'NULL'})`); values.push(...securityIds); }
  if (downloadJobId) { conditions.push('download_job_id=?'); values.push(downloadJobId); }
  if (month) { conditions.push('substr(time,1,7)=?'); values.push(month); }
  if (strike !== undefined) { conditions.push('strike=?'); values.push(strike); }
  if (validatedOnly || identityStatus==='verified') conditions.push(exactContractIdentitySql);
  else if (identityStatus==='unverified') conditions.push(`NOT (${exactContractIdentitySql})`);
  return { conditions, values };
}

const historicalOptionSelect = `SELECT underlying,security_id AS securityId,expiry_date AS expiryDate,option_type AS optionType,
  strike,atm_offset AS atmOffset,expiry_step AS expiryStep,expiry_cycle AS expiryCycle,timestamp,time,interval,open,high,low,close,volume,
  implied_volatility_percent AS impliedVolatilityPercent,
  underlying_spot AS underlyingSpot,data_source AS dataSource,download_job_id AS downloadJobId,
  provider_contract_id AS providerContractId
  FROM dhan_historical_option_candles`;

export function readDhanHistoricalOptionRows(params: DhanHistoricalOptionFilter) {
  const { conditions, values } = historicalOptionWhere(params);
  const db = openDb();
  try {
    return db.prepare(`${historicalOptionSelect} WHERE ${conditions.join(' AND ')} ORDER BY expiry_date,time,strike,option_type`).all(...values) as unknown as DhanHistoricalOptionRow[];
  } finally { db.close(); }
}

/** Return the normalized dataset identity used by an options backtest run. */
export function summarizeDhanHistoricalOptionDataset(params: DhanHistoricalOptionFilter) {
  const { conditions, values } = historicalOptionWhere(params);
  const db = openDb();
  try {
    const row = db.prepare(`SELECT COUNT(*) AS bars,MIN(time) AS firstTime,MAX(time) AS lastTime,
      COUNT(DISTINCT data_source) AS providerCount,COUNT(DISTINCT download_job_id) AS jobCount
      FROM dhan_historical_option_candles WHERE ${conditions.join(' AND ')}`).get(...values) as any;
    const providers = db.prepare(`SELECT data_source AS dataSource,COUNT(*) AS bars FROM dhan_historical_option_candles
      WHERE ${conditions.join(' AND ')} GROUP BY data_source ORDER BY data_source`).all(...values) as Array<{dataSource:string;bars:number}>;
    const jobs = db.prepare(`SELECT download_job_id AS downloadJobId,COUNT(*) AS bars FROM dhan_historical_option_candles
      WHERE ${conditions.join(' AND ')} GROUP BY download_job_id ORDER BY download_job_id`).all(...values) as Array<{downloadJobId:string;bars:number}>;
    return { bars:Number(row?.bars||0),firstTime:row?.firstTime||null,lastTime:row?.lastTime||null,providers,jobs };
  } finally { db.close(); }
}

/** Enrich the day summary with the same minute × series grid used by the gap analyzer. */
export function reconcileDhanOptionDayCompleteness<T extends {date:string}>(
  days:T[], minuteAudit:Array<{date:string;expectedMinutes:number;missingSeriesCandles:number;missingCommonMinuteCount:number;unresolvedSeriesRows:number}>,
  expectedSeries:number, notApplicableDates:readonly string[]=[]
) {
  const auditByDate=new Map(minuteAudit.map(row=>[row.date,row]));
  return days.map(day=>{
    const audit=auditByDate.get(day.date);
    if(!audit)return {...day,status:notApplicableDates.includes(day.date)?'not-applicable':'calendar-unknown'};
    const expectedCandles=audit.expectedMinutes*expectedSeries;
    const missingSeriesCandles=audit.missingSeriesCandles;
    return {...day,expectedMinutes:audit.expectedMinutes,expectedCandles,
      presentCandles:Math.max(0,expectedCandles-missingSeriesCandles),missingSeriesCandles,
      missingCommonMinuteCount:audit.missingCommonMinuteCount,unresolvedSeriesRows:audit.unresolvedSeriesRows,
      status:missingSeriesCandles>0?'partial':audit.unresolvedSeriesRows>0?'identity-unresolved':'complete'};
  });
}

export function countDhanHistoricalOptionConflicts(params:DhanHistoricalOptionFilter){
  const {underlying,from,to,interval,optionTypes,expiryDate,expiryDates,expiryCycle,expiryStep,strike}=params;const db=openDb();
  const conditions=['underlying=?','timestamp BETWEEN ? AND ?','interval=?'];
  const values:Array<string|number>=[underlying,Date.parse(`${from}T00:00:00+05:30`),Date.parse(`${to}T23:59:59.999+05:30`),interval];
  if(optionTypes){conditions.push(`option_type IN (${optionTypes.map(()=>'?').join(',')||'NULL'})`);values.push(...optionTypes);}
  if(expiryDate){conditions.push('expiry_date=?');values.push(expiryDate);}
  if(expiryDates){conditions.push(`expiry_date IN (${expiryDates.map(()=>'?').join(',')||'NULL'})`);values.push(...expiryDates);}
  if(expiryCycle){conditions.push('expiry_cycle=?');values.push(expiryCycle);}
  if(expiryStep!==undefined){conditions.push('expiry_step=?');values.push(expiryStep);}
  if(strike!==undefined){conditions.push('strike=?');values.push(strike);}
  try{return Number((db.prepare(`SELECT COUNT(*) AS count FROM dhan_historical_option_conflicts WHERE ${conditions.join(' AND ')}`).get(...values) as any)?.count||0);}
  finally{db.close();}
}

export function summarizeDhanHistoricalOptionCoverage(params: DhanHistoricalOptionFilter) {
  const { conditions, values } = historicalOptionWhere(params);
  const db = openDb();
  try {
    return db.prepare(`SELECT option_type AS optionType,atm_offset AS atmOffset,COUNT(*) AS bars,
      MIN(time) AS firstTime,MAX(time) AS lastTime
      FROM dhan_historical_option_candles WHERE ${conditions.join(' AND ')}
      GROUP BY option_type,atm_offset ORDER BY option_type,atm_offset`).all(...values) as Array<{
        optionType: 'CE'|'PE'; atmOffset: number; bars: number; firstTime: string; lastTime: string;
      }>;
  } finally { db.close(); }
}

export type DhanHistoricalOptionExportGroup = { expiryDate: string; optionType: 'CE'|'PE'; strike: number; month: string; bars: number; identityStatus:'verified'|'unverified' };

export function listDhanHistoricalOptionExportGroups(params: DhanHistoricalOptionFilter, options:{includeUnverified?:boolean}={}): DhanHistoricalOptionExportGroup[] {
  const { conditions, values } = historicalOptionWhere({...params,validatedOnly:!options.includeUnverified});
  const db = openDb();
  try {
    const identity=options.includeUnverified?`CASE WHEN ${exactContractIdentitySql} THEN 'verified' ELSE 'unverified' END`:`'verified'`;
    return db.prepare(`SELECT expiry_date AS expiryDate,option_type AS optionType,strike,substr(time,1,7) AS month,
      ${identity} AS identityStatus,COUNT(*) AS bars
      FROM dhan_historical_option_candles WHERE ${conditions.join(' AND ')}
      GROUP BY expiry_date,option_type,strike,substr(time,1,7),identityStatus ORDER BY identityStatus,expiry_date,month,strike,option_type`).all(...values) as unknown as DhanHistoricalOptionExportGroup[];
  } finally { db.close(); }
}

export async function* streamDhanHistoricalOptionRows(params: DhanHistoricalOptionFilter): AsyncGenerator<DhanHistoricalOptionRow> {
  const { conditions, values } = historicalOptionWhere(params);
  const db = openDb();
  try {
    const statement = db.prepare(`${historicalOptionSelect} WHERE ${conditions.join(' AND ')} ORDER BY expiry_date,time,strike,option_type`);
    for (const row of statement.iterate(...values) as IterableIterator<DhanHistoricalOptionRow>) yield row;
  } finally { db.close(); }
}

export function recordDhanOptionProbe(params: { endpoint: string; request: Record<string,unknown>; status: number | null; errorCode?: string | null; message?: string | null; candleCount?: number; contractState: string }) {
  const db = openDb();
  try { db.prepare(`INSERT INTO dhan_option_master_probe_log(attempted_at,endpoint,request_json,http_status,error_code,message,candle_count,contract_state)
    VALUES(?,?,?,?,?,?,?,?)`).run(new Date().toISOString(),params.endpoint,JSON.stringify(params.request),params.status,params.errorCode || null,
      params.message || null,params.candleCount ?? null,params.contractState); }
  finally { db.close(); }
}

export function getDhanOptionProbeLogs(limit = 20) {
  const db = openDb();
  try { return db.prepare(`SELECT attempted_at AS attemptedAt,endpoint,request_json AS request,http_status AS status,
    error_code AS errorCode,message,candle_count AS candleCount,contract_state AS contractState FROM dhan_option_master_probe_log ORDER BY id DESC LIMIT ?`).all(limit); }
  finally { db.close(); }
}

export function getCompletedDhanOptionTasks(jobId: string): Set<string> {
  const db = openDb();
  try { return new Set((db.prepare("SELECT task_key FROM dhan_option_download_tasks WHERE job_id=? AND status='complete'").all(jobId) as any[]).map(row => String(row.task_key))); }
  finally { db.close(); }
}

export function updateDhanOptionTask(jobId: string, taskKey: string, status: 'running'|'complete'|'failed', error: string | null = null) {
  const db = openDb();
  try { db.prepare(`INSERT INTO dhan_option_download_tasks(job_id,task_key,status,attempts,error,updated_at) VALUES(?,?,?,1,?,?)
    ON CONFLICT(job_id,task_key) DO UPDATE SET status=excluded.status,
      attempts=dhan_option_download_tasks.attempts+CASE WHEN excluded.status='running' THEN 1 ELSE 0 END,
      error=excluded.error,updated_at=excluded.updated_at`)
    .run(jobId,taskKey,status,error,Date.now()); }
  finally { db.close(); }
}

export function getDhanOptionTaskFailures(jobId: string) {
  const db = openDb();
  try { return db.prepare("SELECT task_key AS taskKey,error FROM dhan_option_download_tasks WHERE job_id=? AND status='failed' ORDER BY task_key").all(jobId) as Array<{taskKey:string;error:string}>; }
  finally { db.close(); }
}

export function getUnfinishedDhanOptionTasks(limit=100) {
  const db=openDb();
  try{return db.prepare(`SELECT job_id AS jobId,task_key AS taskKey,status,attempts,error,updated_at AS updatedAt
    FROM dhan_option_download_tasks WHERE status IN ('pending','running','failed') ORDER BY updated_at DESC LIMIT ?`)
    .all(Math.max(1,Math.min(500,Math.floor(limit)))) as Array<{jobId:string;taskKey:string;status:string;attempts:number;error:string|null;updatedAt:number}>;}
  finally{db.close();}
}

/** Mark running task records orphaned by cancelled/terminal export jobs as failed, without refreshing their retention age. */
export function markOrphanedDhanOptionTasks(activeJobIds:readonly string[]):number{
  const db=openDb();
  try{
    const result=activeJobIds.length
      ?db.prepare(`UPDATE dhan_option_download_tasks SET status='failed',error='Parent export job is no longer active.'
          WHERE status='running' AND job_id NOT IN (${activeJobIds.map(()=>'?').join(',')})`).run(...activeJobIds)
      :db.prepare("UPDATE dhan_option_download_tasks SET status='failed',error='Parent export job is no longer active.' WHERE status='running'").run();
    return Number(result.changes);
  }finally{db.close();}
}

/** Read-only, day-level coverage for the admin options database calendar. */
export function getDhanOptionDatabaseOverview(input: {
  underlying: string; from: string; to: string; interval: string; expiryCycle?: 'WEEKLY'|'MONTHLY'; expiryStep?: 0|1;
  offsetBelow?: number; offsetAbove?: number;
}) {
  const db = openDb();
  try {
    const args: Array<string|number> = [input.underlying, input.from, input.to, input.interval];
    const filters = ['underlying=?', 'substr(time,1,10) BETWEEN ? AND ?', 'interval=?'];
    if (input.expiryCycle) { filters.push('expiry_cycle=?'); args.push(input.expiryCycle); }
    if (input.expiryStep !== undefined) { filters.push('expiry_step=?'); args.push(input.expiryStep); }
    const below=Math.max(0,input.offsetBelow??20),above=Math.max(0,input.offsetAbove??20);
    filters.push('atm_offset BETWEEN ? AND ?');args.push(-below,above);
    filters.push("option_type IN ('CE','PE')");
    const where = filters.join(' AND ');
    const days = db.prepare(`SELECT substr(time,1,10) AS date,COUNT(*) AS bars,
      COUNT(DISTINCT option_type || ':' || atm_offset) AS series,
      COUNT(DISTINCT expiry_date) AS expiries,COUNT(DISTINCT data_source) AS sources,
      MIN(time) AS firstTime,MAX(time) AS lastTime
      FROM dhan_historical_option_candles WHERE ${where} GROUP BY substr(time,1,10) ORDER BY date`).all(...args) as Array<any>;
    const totals = db.prepare(`SELECT COUNT(*) AS bars,COUNT(DISTINCT expiry_date) AS expiries,
      COUNT(DISTINCT download_job_id) AS jobs,COUNT(DISTINCT data_source) AS sources,
      MIN(time) AS firstTime,MAX(time) AS lastTime,
      SUM(CASE WHEN open<=0 OR high<=0 OR low<=0 OR close<=0 OR high<low OR volume<0 OR underlying_spot<=0 THEN 1 ELSE 0 END) AS invalidRows,
      SUM(CASE WHEN expiry_cycle='UNKNOWN' OR expiry_date LIKE 'ROLLING_%' OR data_source='dhan-rolling' THEN 1 ELSE 0 END) AS unresolvedRows
      FROM dhan_historical_option_candles WHERE underlying=? AND interval=?`).get(input.underlying,input.interval) as any;
    const conflicts = db.prepare(`SELECT COUNT(*) AS count FROM dhan_historical_option_conflicts WHERE underlying=? AND interval=?
      AND timestamp BETWEEN ? AND ?`).get(input.underlying,input.interval,Date.parse(`${input.from}T00:00:00+05:30`),Date.parse(`${input.to}T23:59:59.999+05:30`)) as any;
    const quickCheck = String((db.prepare('PRAGMA quick_check').get() as any)?.quick_check || 'unknown');
    const expectedSeries = (Math.max(0,input.offsetBelow ?? 20) + Math.max(0,input.offsetAbove ?? 20) + 1) * 2;
    return {
      symbol: input.underlying, interval: input.interval, range: { from: input.from, to: input.to },
      expectedSeries, days: days.map(day => ({ ...day, bars: Number(day.bars), series: Number(day.series),
        expiries: Number(day.expiries), sources: Number(day.sources), status: Number(day.series) >= expectedSeries ? 'complete' : 'partial' })),
      database: { quickCheck, ...totals, bars: Number(totals?.bars || 0), expiries: Number(totals?.expiries || 0), jobs: Number(totals?.jobs || 0),
        sources: Number(totals?.sources || 0), invalidRows: Number(totals?.invalidRows || 0), unresolvedRows: Number(totals?.unresolvedRows || 0),
        conflictsInRange: Number(conflicts?.count || 0) },
    };
  } finally { db.close(); }
}
