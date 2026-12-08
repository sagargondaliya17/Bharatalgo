import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

export type OptionSnapshotRow = {
  capturedAt: string; symbol: string; expiry: string; underlyingPrice: number;
  strike: number; offset: number; optionType: string; securityId: string;
  lastPrice: number; bid: number; ask: number; volume: number; openInterest: number;
  impliedVolatility: number; delta: number; gamma: number; theta: number; vega: number;
};

const initializedDatabasePaths = new Set<string>();

function openDb() {
  const filePath = getDataFilePath('option_snapshots.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout=10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS option_snapshots (
      captured_at TEXT NOT NULL, symbol TEXT NOT NULL, expiry TEXT NOT NULL, underlying_price REAL NOT NULL,
      strike REAL NOT NULL, strike_offset INTEGER NOT NULL, option_type TEXT NOT NULL, security_id TEXT NOT NULL,
      last_price REAL NOT NULL, bid REAL NOT NULL, ask REAL NOT NULL, volume REAL NOT NULL, open_interest REAL NOT NULL,
      implied_volatility REAL NOT NULL, delta REAL NOT NULL, gamma REAL NOT NULL, theta REAL NOT NULL, vega REAL NOT NULL,
      PRIMARY KEY(captured_at,symbol,expiry,strike,option_type));
      CREATE TABLE IF NOT EXISTS option_snapshot_config (config_key TEXT PRIMARY KEY, config_value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_option_snapshots_date ON option_snapshots(symbol,expiry,captured_at);`);
    initializedDatabasePaths.add(filePath);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function getOptionSnapshotCollectorConfig(): { symbol: string; expiry: string; intervalMinutes: 1 | 5; running: boolean; offsetBelow: number; offsetAbove: number } | null {
  const db = openDb();
  try {
    const row = db.prepare('SELECT config_value AS value FROM option_snapshot_config WHERE config_key=?').get('collector') as { value: string } | undefined;
    if (!row) return null;
    try {
      const config = JSON.parse(row.value);
      return ['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'].includes(config.symbol) &&
        /^\d{4}-\d{2}-\d{2}$/.test(config.expiry) && Number.isFinite(Date.parse(`${config.expiry}T00:00:00Z`)) &&
        [1,5].includes(config.intervalMinutes) && typeof config.running === 'boolean' &&
        Number.isInteger(config.offsetBelow) && config.offsetBelow >= 0 && config.offsetBelow <= 100 &&
        Number.isInteger(config.offsetAbove) && config.offsetAbove >= 0 && config.offsetAbove <= 100
        ? config : null;
    } catch { return null; }
  } finally { db.close(); }
}

export function saveOptionSnapshotCollectorConfig(config: { symbol: string; expiry: string; intervalMinutes: 1 | 5; running: boolean; offsetBelow: number; offsetAbove: number }) {
  const db = openDb();
  try { db.prepare('INSERT OR REPLACE INTO option_snapshot_config(config_key,config_value) VALUES(?,?)').run('collector', JSON.stringify(config)); }
  finally { db.close(); }
}

export function saveOptionSnapshot(rows: OptionSnapshotRow[]) {
  if (!rows.length) return 0;
  const db = openDb();
  try {
    const insert = db.prepare(`INSERT OR REPLACE INTO option_snapshots VALUES (${Array(18).fill('?').join(',')})`);
    db.exec('BEGIN IMMEDIATE');
    for (const r of rows) insert.run(r.capturedAt,r.symbol,r.expiry,r.underlyingPrice,r.strike,r.offset,r.optionType,r.securityId,r.lastPrice,r.bid,r.ask,r.volume,r.openInterest,r.impliedVolatility,r.delta,r.gamma,r.theta,r.vega);
    db.exec('COMMIT'); return rows.length;
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { db.close(); }
}

export function readOptionSnapshots(symbol: string, from: string, to: string, offsets?: number[], optionTypes?: string[]) {
  const db = openDb();
  try {
    const lower = new Date(Date.parse(`${from}T00:00:00Z`) - 330 * 60_000).toISOString();
    const upper = new Date(Date.parse(`${to}T23:59:59.999Z`) - 330 * 60_000).toISOString();
    let sql = `SELECT captured_at AS capturedAt,symbol,expiry,underlying_price AS underlyingPrice,strike,
    strike_offset AS offset,option_type AS optionType,security_id AS securityId,last_price AS lastPrice,bid,ask,volume,
    open_interest AS openInterest,implied_volatility AS impliedVolatility,delta,gamma,theta,vega
    FROM option_snapshots WHERE symbol=? AND captured_at>=? AND captured_at<=?`;
    const params: Array<string | number> = [symbol, lower, upper];
    if (offsets) { sql += ` AND strike_offset IN (${offsets.map(() => '?').join(',') || 'NULL'})`; params.push(...offsets); }
    if (optionTypes) { sql += ` AND option_type IN (${optionTypes.map(() => '?').join(',') || 'NULL'})`; params.push(...optionTypes); }
    sql += ' ORDER BY captured_at,strike,option_type';
    return db.prepare(sql).all(...params) as unknown as OptionSnapshotRow[];
  }
  finally { db.close(); }
}

export function optionSnapshotStatus(symbol?: string) {
  const db = openDb();
  try {
    const where = symbol ? 'WHERE symbol=?' : '';
    const params = symbol ? [symbol] : [];
    const summary = db.prepare(`SELECT COUNT(*) AS rows,MIN(captured_at) AS firstCapture,MAX(captured_at) AS lastCapture,COUNT(DISTINCT captured_at) AS captures FROM option_snapshots ${where}`).get(...params) as any;
    return summary;
  } finally { db.close(); }
}
