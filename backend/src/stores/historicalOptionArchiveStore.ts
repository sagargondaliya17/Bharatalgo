import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { DHAN_INDEX_OPTION_SYMBOLS } from './dhanOptionFeasibility';
import { getDataDirectory, getDataFilePath } from './dataDirectory';

export type HistoricalOptionImport = {
  id: string; ownerId: string; filePath: string; fileName: string; symbol: string; status: 'queued' | 'running' | 'complete' | 'failed';
  phase: string; progress: number; total: number; rowsImported: number; rowsSkipped: number;
  rowsMapped: number; updatedAt: number; error: string | null;
};

export type HistoricalOptionRow = {
  symbol: string; optionType: 'CE' | 'PE'; strike: number; tradingDate: string; time: string;
  timestamp: number; underlyingSpot: number | null; offset: number | null;
  open: number; high: number; low: number; close: number; volume: number; sourceFile: string;
};

const initializedDatabasePaths = new Set<string>();

function openDb() {
  const filePath = getDataFilePath('historical_options.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout=10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS historical_option_candles (
      symbol TEXT NOT NULL, option_type TEXT NOT NULL, strike INTEGER NOT NULL,
      trading_date TEXT NOT NULL, time TEXT NOT NULL, timestamp INTEGER NOT NULL,
      underlying_spot REAL, strike_offset INTEGER,
      open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
      source_file TEXT NOT NULL,
      PRIMARY KEY(symbol,option_type,strike,timestamp)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_historical_option_series
      ON historical_option_candles(symbol,trading_date,option_type,strike_offset);
    CREATE TABLE IF NOT EXISTS historical_option_import_jobs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, file_path TEXT NOT NULL, file_name TEXT NOT NULL,
      status TEXT NOT NULL, phase TEXT NOT NULL, progress INTEGER NOT NULL, total INTEGER NOT NULL,
      rows_imported INTEGER NOT NULL, rows_skipped INTEGER NOT NULL, rows_mapped INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, error TEXT, symbol TEXT NOT NULL DEFAULT 'NIFTY'
    );`);
  const candleColumns = db.prepare('PRAGMA table_info(historical_option_candles)').all() as Array<{ name: string; notnull: number }>;
  if (candleColumns.some(column => ['underlying_spot','strike_offset'].includes(column.name) && column.notnull === 1)) {
    db.exec(`BEGIN IMMEDIATE;
      DROP INDEX IF EXISTS idx_historical_option_series;
      ALTER TABLE historical_option_candles RENAME TO historical_option_candles_old;
      CREATE TABLE historical_option_candles (
        symbol TEXT NOT NULL, option_type TEXT NOT NULL, strike INTEGER NOT NULL,
        trading_date TEXT NOT NULL, time TEXT NOT NULL, timestamp INTEGER NOT NULL,
        underlying_spot REAL, strike_offset INTEGER,
        open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
        source_file TEXT NOT NULL, PRIMARY KEY(symbol,option_type,strike,timestamp)
      ) WITHOUT ROWID;
      INSERT INTO historical_option_candles SELECT * FROM historical_option_candles_old;
      DROP TABLE historical_option_candles_old;
      CREATE INDEX idx_historical_option_series ON historical_option_candles(symbol,trading_date,option_type,strike_offset);
      COMMIT;`);
  }
  const importColumns = db.prepare('PRAGMA table_info(historical_option_import_jobs)').all() as Array<{ name: string }>;
  if (!importColumns.some(column => column.name === 'rows_mapped')) db.exec('ALTER TABLE historical_option_import_jobs ADD COLUMN rows_mapped INTEGER NOT NULL DEFAULT 0');
  if (!importColumns.some(column => column.name === 'symbol')) db.exec("ALTER TABLE historical_option_import_jobs ADD COLUMN symbol TEXT NOT NULL DEFAULT 'NIFTY'");
  initializedDatabasePaths.add(filePath);
  return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function mapImport(row: any): HistoricalOptionImport {
  return { id: row.id, ownerId: row.owner_id, filePath: row.file_path, fileName: row.file_name, symbol: row.symbol || 'NIFTY',
    status: row.status, phase: row.phase, progress: row.progress, total: row.total,
    rowsImported: row.rows_imported, rowsSkipped: row.rows_skipped, rowsMapped: row.rows_mapped,
    updatedAt: row.updated_at, error: row.error };
}

export function createHistoricalOptionImport(ownerId: string, fileName: string, extension: 'zip' | 'txt', symbol = 'NIFTY') {
  const normalizedSymbol = symbol.trim().toUpperCase();
  if (!(DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(normalizedSymbol)) throw new Error('Unsupported historical index option symbol.');
  const db = openDb(); const id = `imp_${randomBytes(16).toString('hex')}`;
  const filePath = getDataFilePath('option_archive_uploads',`${id}.${extension}`); const now = Date.now();
  try {
    db.prepare(`INSERT INTO historical_option_import_jobs(id,owner_id,file_path,file_name,status,phase,progress,total,rows_imported,rows_skipped,rows_mapped,updated_at,error,symbol)
      VALUES(?,?,?,?,'queued','Upload saved',0,0,0,0,0,?,NULL,?)`).run(id, ownerId, filePath, fileName.slice(0, 180), now, normalizedSymbol);
    return getHistoricalOptionImport(id, ownerId)!;
  } finally { db.close(); }
}

export function getHistoricalOptionImport(id: string, ownerId: string): HistoricalOptionImport | null {
  const db = openDb();
  try { const row = db.prepare('SELECT * FROM historical_option_import_jobs WHERE id=? AND owner_id=?').get(id, ownerId); return row ? mapImport(row) : null; }
  finally { db.close(); }
}

export function listRecoverableHistoricalOptionImports(): HistoricalOptionImport[] {
  const db = openDb();
  try { return (db.prepare("SELECT * FROM historical_option_import_jobs WHERE status IN ('queued','running') ORDER BY updated_at").all() as any[]).map(mapImport); }
  finally { db.close(); }
}

export function updateHistoricalOptionImport(id: string, ownerId: string, patch: Partial<Pick<HistoricalOptionImport, 'status' | 'phase' | 'progress' | 'total' | 'rowsImported' | 'rowsSkipped' | 'rowsMapped' | 'updatedAt' | 'error'>>) {
  const columns: Record<string, string> = { status: 'status', phase: 'phase', progress: 'progress', total: 'total', rowsImported: 'rows_imported', rowsSkipped: 'rows_skipped', rowsMapped: 'rows_mapped', updatedAt: 'updated_at', error: 'error' };
  const entries = Object.entries(patch).filter(([key]) => columns[key]);
  if (!entries.length) return;
  const db = openDb();
  try { db.prepare(`UPDATE historical_option_import_jobs SET ${entries.map(([key]) => `${columns[key]}=?`).join(',')} WHERE id=? AND owner_id=?`).run(...entries.map(([,value]) => value ?? null), id, ownerId); }
  finally { db.close(); }
}

export function storeHistoricalOptionRows(rows: HistoricalOptionRow[]) {
  if (!rows.length) return;
  const db = openDb();
  try {
    db.exec('BEGIN IMMEDIATE');
    const insert = db.prepare(`INSERT INTO historical_option_candles VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(symbol,option_type,strike,timestamp) DO UPDATE SET
      trading_date=excluded.trading_date,time=excluded.time,underlying_spot=excluded.underlying_spot,
      strike_offset=excluded.strike_offset,open=excluded.open,high=excluded.high,low=excluded.low,
      close=excluded.close,volume=excluded.volume,source_file=excluded.source_file`);
    for (const row of rows) insert.run(row.symbol,row.optionType,row.strike,row.tradingDate,row.time,row.timestamp,row.underlyingSpot,row.offset,row.open,row.high,row.low,row.close,row.volume,row.sourceFile);
    db.exec('COMMIT');
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  finally { db.close(); }
}

export function readHistoricalOptionRows(symbol: string, from: string, to: string, offsets: number[], optionTypes: string[]) {
  if (!offsets.length || !optionTypes.length) return [] as HistoricalOptionRow[];
  const db = openDb();
  try {
    return db.prepare(`SELECT symbol,option_type AS optionType,strike,trading_date AS tradingDate,time,timestamp,
      underlying_spot AS underlyingSpot,strike_offset AS offset,open,high,low,close,volume,source_file AS sourceFile
      FROM historical_option_candles WHERE symbol=? AND trading_date BETWEEN ? AND ?
      AND strike_offset IN (${offsets.map(() => '?').join(',')}) AND option_type IN (${optionTypes.map(() => '?').join(',')})
      ORDER BY trading_date,time,strike,option_type`).all(symbol,from,to,...offsets,...optionTypes) as unknown as HistoricalOptionRow[];
  } finally { db.close(); }
}

export function countUnmappedHistoricalOptionRows(symbol: string, from: string, to: string, optionTypes: string[]) {
  if (!optionTypes.length) return 0;
  const db = openDb();
  try {
    const row = db.prepare(`SELECT COUNT(*) AS rows FROM historical_option_candles WHERE symbol=?
      AND trading_date BETWEEN ? AND ? AND strike_offset IS NULL
      AND option_type IN (${optionTypes.map(() => '?').join(',')})`).get(symbol,from,to,...optionTypes) as { rows: number };
    return row.rows;
  } finally { db.close(); }
}

export function historicalOptionArchiveStatus(symbol = 'NIFTY') {
  const normalizedSymbol = symbol.trim().toUpperCase();
  if (!(DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(normalizedSymbol)) throw new Error('Unsupported historical index option symbol.');
  const db = openDb();
  try {
    const candles = db.prepare(`SELECT COUNT(*) AS rows,SUM(CASE WHEN strike_offset IS NOT NULL THEN 1 ELSE 0 END) AS mappedRows,
      MIN(trading_date) AS firstDate,MAX(trading_date) AS lastDate,
      MIN(CASE WHEN strike_offset IS NOT NULL THEN trading_date END) AS mappedFirstDate,
      MAX(CASE WHEN strike_offset IS NOT NULL THEN trading_date END) AS mappedLastDate,
      MIN(strike_offset) AS minMappedOffset,MAX(strike_offset) AS maxMappedOffset,
      COUNT(DISTINCT source_file) AS sourceFiles FROM historical_option_candles WHERE symbol=?`).get(normalizedSymbol) as any;
    const imports = db.prepare(`SELECT id,file_name AS fileName,symbol,status,phase,progress,total,rows_imported AS rowsImported,
      rows_skipped AS rowsSkipped,rows_mapped AS rowsMapped,error FROM historical_option_import_jobs WHERE symbol=? ORDER BY updated_at DESC LIMIT 1`).get(normalizedSymbol) as any;
    return { symbol: normalizedSymbol, ...candles, latestImport: imports || null };
  } finally { db.close(); }
}
