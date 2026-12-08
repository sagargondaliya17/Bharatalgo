/** Local SQLite time-series cache for verified broker option candles. */
import { DatabaseSync } from 'node:sqlite';
import { Candle } from '../types/trading';
import { getDataFilePath } from './dataDirectory';

interface CoverageRange {
  from: string;
  to: string;
}

interface CachedSeriesResult {
  covered: boolean;
  candles: Candle[];
}

function databasePath(): string {
  return getDataFilePath('fno_market.sqlite');
}

const initializedDatabasePaths = new Set<string>();

function openDatabase(): DatabaseSync {
  const filePath = databasePath();
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);
  if (initializedDatabasePaths.has(filePath)) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS fno_option_candles (
      contract_symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      time TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'fyers-api-v3',
      PRIMARY KEY (contract_symbol, interval, timestamp)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fno_option_coverage (
      contract_symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      range_from TEXT NOT NULL,
      range_to TEXT NOT NULL,
      PRIMARY KEY (contract_symbol, interval, range_from, range_to)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fno_expiry_dates (
      underlying_symbol TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      contract_type TEXT NOT NULL,
      PRIMARY KEY (underlying_symbol, expiry_date, contract_type)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fno_expiry_coverage (
      underlying_symbol TEXT NOT NULL,
      range_from TEXT NOT NULL,
      range_to TEXT NOT NULL,
      PRIMARY KEY (underlying_symbol, range_from, range_to)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fno_expired_contracts (
      underlying_symbol TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      contract_symbol TEXT NOT NULL,
      contract_type TEXT NOT NULL,
      PRIMARY KEY (underlying_symbol, expiry_date, contract_symbol)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fno_api_daily_usage (
      service TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      request_count INTEGER NOT NULL,
      PRIMARY KEY (service, usage_date)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_fno_option_timestamp
      ON fno_option_candles (contract_symbol, interval, timestamp);
  `);
  initializedDatabasePaths.add(filePath);
  return db;
}

/** Atomically consume one locally tracked provider request from a daily quota. */
export function reserveFnoDailyApiRequest(service: string, usageDate: string, limit: number) {
  if (!Number.isInteger(limit) || limit <= 0) return { allowed: true, used: 0, remaining: Number.POSITIVE_INFINITY };
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const current = db.prepare('SELECT request_count AS used FROM fno_api_daily_usage WHERE service=? AND usage_date=?')
      .get(service, usageDate) as { used: number } | undefined;
    const used = Number(current?.used || 0);
    if (used >= limit) {
      db.exec('COMMIT');
      return { allowed: false, used, remaining: 0 };
    }
    const next = used + 1;
    db.prepare(`INSERT INTO fno_api_daily_usage(service,usage_date,request_count) VALUES(?,?,?)
      ON CONFLICT(service,usage_date) DO UPDATE SET request_count=excluded.request_count`).run(service, usageDate, next);
    db.exec('COMMIT');
    return { allowed: true, used: next, remaining: limit - next };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
    throw error;
  } finally { db.close(); }
}

export function getFnoDailyApiUsage(service: string, usageDate: string) {
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT request_count AS used FROM fno_api_daily_usage WHERE service=? AND usage_date=?')
      .get(service, usageDate) as { used: number } | undefined;
    return Number(row?.used || 0);
  } finally { db.close(); }
}

/** Confirm the shared market-history database accepts a read without scanning candle tables. */
export function checkFnoTimeSeriesDatabase(): { available: true } {
  const db = openDatabase();
  try {
    db.prepare('SELECT 1 AS ok').get();
    return { available: true };
  } finally { db.close(); }
}

function isoToEpoch(iso: string, endOfDay = false): number {
  return Date.parse(`${iso}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
}

function nextDayIso(iso: string): string {
  return new Date(isoToEpoch(iso) + 86400000).toISOString().slice(0, 10);
}

function mergeCoverage(ranges: CoverageRange[]): CoverageRange[] {
  const sorted = [...ranges].sort((a, b) => a.from.localeCompare(b.from));
  const merged: CoverageRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= nextDayIso(last.to)) {
      if (range.to > last.to) last.to = range.to;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/** Returns bars and whether the cache fully covers the requested calendar window. */
export function readFnoOptionSeries(
  contractSymbol: string,
  interval: string,
  rangeFrom: string,
  rangeTo: string
): CachedSeriesResult {
  const db = openDatabase();
  try {
    const ranges = db.prepare(
      'SELECT range_from AS "from", range_to AS "to" FROM fno_option_coverage WHERE contract_symbol = ? AND interval = ?'
    ).all(contractSymbol.toUpperCase(), interval.toLowerCase()) as unknown as CoverageRange[];
    const covered = ranges.some((range) => range.from <= rangeFrom && range.to >= rangeTo);
    const candles = db.prepare(`
      SELECT timestamp, time, open, high, low, close, volume, contract_symbol AS contractSymbol
      FROM fno_option_candles
      WHERE contract_symbol = ? AND interval = ? AND timestamp BETWEEN ? AND ?
      ORDER BY timestamp ASC
    `).all(
      contractSymbol.toUpperCase(),
      interval.toLowerCase(),
      isoToEpoch(rangeFrom),
      isoToEpoch(rangeTo, true)
    ) as unknown as Candle[];
    return { covered, candles };
  } finally {
    db.close();
  }
}

export function listFnoOptionCoverageRanges(contractSymbol: string, interval: string): CoverageRange[] {
  const db = openDatabase();
  try {
    return db.prepare('SELECT range_from AS "from",range_to AS "to" FROM fno_option_coverage WHERE contract_symbol=? AND interval=? ORDER BY range_from')
      .all(contractSymbol.toUpperCase(),interval.toLowerCase()) as unknown as CoverageRange[];
  } finally { db.close(); }
}

/** Store multiple windows in one transaction while preserving each window's coverage boundary. */
export function writeFnoOptionSeriesSegments(
  contractSymbol: string,
  interval: string,
  segments: Array<{ rangeFrom:string; rangeTo:string; candles:Candle[] }>,
  provider = 'fyers-api-v3'
): void {
  if(!segments.length)return;
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const symbol = contractSymbol.toUpperCase();
    const resolution = interval.toLowerCase();
    const insertCandle = db.prepare(`
      INSERT INTO fno_option_candles
        (contract_symbol, interval, timestamp, time, open, high, low, close, volume, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(contract_symbol, interval, timestamp) DO UPDATE SET
        time = excluded.time, open = excluded.open, high = excluded.high,
        low = excluded.low, close = excluded.close, volume = excluded.volume,
        source = excluded.source
    `);
    for (const segment of segments) for (const candle of segment.candles) {
      insertCandle.run(symbol, resolution, candle.timestamp, candle.time,
        candle.open, candle.high, candle.low, candle.close, candle.volume, provider);
    }

    const existing = db.prepare(
      'SELECT range_from AS "from", range_to AS "to" FROM fno_option_coverage WHERE contract_symbol = ? AND interval = ?'
    ).all(symbol, resolution) as unknown as CoverageRange[];
    const merged = mergeCoverage([...existing, ...segments.map(({rangeFrom,rangeTo})=>({from:rangeFrom,to:rangeTo}))]);
    db.prepare('DELETE FROM fno_option_coverage WHERE contract_symbol = ? AND interval = ?').run(symbol, resolution);
    const insertRange = db.prepare(
      'INSERT INTO fno_option_coverage (contract_symbol, interval, range_from, range_to) VALUES (?, ?, ?, ?)'
    );
    for (const range of merged) insertRange.run(symbol, resolution, range.from, range.to);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
    throw err;
  } finally {
    db.close();
  }
}

/** Store candles and mark the successfully queried window, including valid no-data responses. */
export function writeFnoOptionSeries(
  contractSymbol: string,
  interval: string,
  rangeFrom: string,
  rangeTo: string,
  candles: Candle[],
  provider = 'fyers-api-v3'
): void {
  writeFnoOptionSeriesSegments(contractSymbol,interval,[{rangeFrom,rangeTo,candles}],provider);
}

export function readFnoExpiryDates(
  underlyingSymbol: string,
  rangeFrom: string,
  rangeTo: string
): { covered: boolean; optionExpiries: string[] } {
  const db = openDatabase();
  try {
    const symbol = underlyingSymbol.toUpperCase();
    const ranges = db.prepare(
      'SELECT range_from AS "from", range_to AS "to" FROM fno_expiry_coverage WHERE underlying_symbol = ?'
    ).all(symbol) as unknown as CoverageRange[];
    const covered = ranges.some((range) => range.from <= rangeFrom && range.to >= rangeTo);
    const rows = db.prepare(`
      SELECT expiry_date FROM fno_expiry_dates
      WHERE underlying_symbol = ? AND contract_type = 'options' AND expiry_date BETWEEN ? AND ?
      ORDER BY expiry_date
    `).all(symbol, rangeFrom, rangeTo) as Array<{ expiry_date: string }>;
    return { covered, optionExpiries: rows.map((row) => row.expiry_date) };
  } finally {
    db.close();
  }
}

export function writeFnoExpiryDates(
  underlyingSymbol: string,
  rangeFrom: string,
  rangeTo: string,
  optionExpiries: string[]
): void {
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const symbol = underlyingSymbol.toUpperCase();
    const insert = db.prepare(
      "INSERT OR IGNORE INTO fno_expiry_dates (underlying_symbol, expiry_date, contract_type) VALUES (?, ?, 'options')"
    );
    for (const expiry of optionExpiries) insert.run(symbol, expiry);
    const ranges = db.prepare(
      'SELECT range_from AS "from", range_to AS "to" FROM fno_expiry_coverage WHERE underlying_symbol = ?'
    ).all(symbol) as unknown as CoverageRange[];
    const merged = mergeCoverage([...ranges, { from: rangeFrom, to: rangeTo }]);
    db.prepare('DELETE FROM fno_expiry_coverage WHERE underlying_symbol = ?').run(symbol);
    const insertRange = db.prepare(
      'INSERT INTO fno_expiry_coverage (underlying_symbol, range_from, range_to) VALUES (?, ?, ?)'
    );
    for (const range of merged) insertRange.run(symbol, range.from, range.to);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
    throw err;
  } finally {
    db.close();
  }
}

export function readFnoExpiredContracts(underlyingSymbol: string, expiryDate: string): string[] | null {
  const db = openDatabase();
  try {
    const symbol = underlyingSymbol.toUpperCase();
    const rows = db.prepare(`
      SELECT contract_symbol FROM fno_expired_contracts
      WHERE underlying_symbol = ? AND expiry_date = ? ORDER BY contract_symbol
    `).all(symbol, expiryDate) as Array<{ contract_symbol: string }>;
    return rows.length ? rows.map((row) => row.contract_symbol) : null;
  } finally {
    db.close();
  }
}

export function writeFnoExpiredContracts(
  underlyingSymbol: string,
  expiryDate: string,
  optionContracts: string[]
): void {
  const db = openDatabase();
  try {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO fno_expired_contracts
        (underlying_symbol, expiry_date, contract_symbol, contract_type)
      VALUES (?, ?, ?, 'options')
    `);
    for (const contract of optionContracts) insert.run(underlyingSymbol.toUpperCase(), expiryDate, contract);
  } finally {
    db.close();
  }
}
