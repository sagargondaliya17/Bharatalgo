import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';
import type { Candle, ExecutedTrade, PaperBot } from '../types/trading';

export interface PersistedPaperTradingState {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  updatedAt: number;
  engineHalted: boolean;
}

export interface PaperRuntimeCandle extends Candle {
  symbol: string;
  source: 'dhan-live-quote-sample';
}

const initializedDatabasePaths = new Set<string>();

function openDatabase(): DatabaseSync {
  const filePath = getDataFilePath('paper_trading.sqlite');
  const db = new DatabaseSync(filePath);
  // Paper runtime writes and user controls share this database. Give a concurrent
  // writer time to finish instead of failing the HTTP paper action immediately.
  // Set this before journal_mode/schema access because those can contend too.
  db.exec('PRAGMA busy_timeout = 10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    const version = Number((db.prepare('PRAGMA user_version').get() as any)?.user_version || 0);
    if (version > 3) {
      throw new Error(`Paper trading database version ${version} is newer than this application supports.`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS paper_trading_state (
      user_id TEXT PRIMARY KEY,
      state_version INTEGER NOT NULL,
      bots_json TEXT NOT NULL,
      trade_history_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    ) WITHOUT ROWID;`);
    db.exec(`CREATE TABLE IF NOT EXISTS paper_runtime_candles (
      symbol TEXT NOT NULL, timestamp INTEGER NOT NULL, time TEXT NOT NULL,
      open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
      source TEXT NOT NULL CHECK(source='dhan-live-quote-sample'),
      PRIMARY KEY(symbol,timestamp)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_paper_runtime_symbol_time ON paper_runtime_candles(symbol,timestamp);`);
    if (version < 2) db.exec('PRAGMA user_version = 2;');
    db.exec(`CREATE TABLE IF NOT EXISTS paper_runtime_control (
      user_id TEXT PRIMARY KEY,
      engine_halted INTEGER NOT NULL DEFAULT 0 CHECK(engine_halted IN (0,1)),
      updated_at INTEGER NOT NULL
    ) WITHOUT ROWID;`);
    if (version < 3) db.exec('PRAGMA user_version = 3;');
    initializedDatabasePaths.add(filePath);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function assertOwnerId(userId: string): void {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('A valid authenticated owner ID is required.');
  }
}

export function getPaperTradingState(userId: string): PersistedPaperTradingState | null {
  assertOwnerId(userId);
  const db = openDatabase();
  try {
    const row = db.prepare(`SELECT p.state_version, p.bots_json, p.trade_history_json, p.updated_at,
      COALESCE(c.engine_halted,0) AS engine_halted, COALESCE(c.updated_at,0) AS control_updated_at
      FROM paper_trading_state p LEFT JOIN paper_runtime_control c ON c.user_id=p.user_id WHERE p.user_id = ?`).get(userId) as any;
    const control = db.prepare('SELECT engine_halted,updated_at FROM paper_runtime_control WHERE user_id=?').get(userId) as any;
    if (!row && !control) return null;
    if (row && row.state_version !== 1) throw new Error('Paper trading state has an unsupported schema version.');
    return {
      bots: row ? JSON.parse(row.bots_json) : [],
      tradeHistory: row ? JSON.parse(row.trade_history_json) : [],
      updatedAt: Math.max(Number(row?.updated_at || 0), Number(control?.updated_at || 0)),
      engineHalted: Boolean(control?.engine_halted ?? row?.engine_halted ?? 0),
    };
  } finally {
    db.close();
  }
}

/** Internal execution-worker access; HTTP routes must continue to scope state by authenticated owner. */
export function listPaperTradingStates(): Array<{ userId: string; state: PersistedPaperTradingState }> {
  const db = openDatabase();
  try {
    const rows = db.prepare(`SELECT p.user_id, p.state_version, p.bots_json, p.trade_history_json,
      MAX(p.updated_at,COALESCE(c.updated_at,0)) AS updated_at,
      COALESCE(c.engine_halted,0) AS engine_halted FROM paper_trading_state p
      LEFT JOIN paper_runtime_control c ON c.user_id=p.user_id ORDER BY p.user_id`).all() as any[];
    return rows.map((row) => {
      if (row.state_version !== 1) throw new Error(`Paper trading state for ${row.user_id} has an unsupported schema version.`);
      return {
        userId: row.user_id,
        state: { bots: JSON.parse(row.bots_json), tradeHistory: JSON.parse(row.trade_history_json), updatedAt: row.updated_at, engineHalted: Boolean(row.engine_halted) },
      };
    });
  } finally {
    db.close();
  }
}

export function savePaperTradingState(userId: string, bots: PaperBot[], tradeHistory: ExecutedTrade[]): PersistedPaperTradingState {
  assertOwnerId(userId);
  const { botsJson, tradeHistoryJson } = serializePaperState(bots, tradeHistory);
  const updatedAt = Date.now();
  const db = openDatabase();
  try {
    db.prepare(`INSERT INTO paper_trading_state(user_id,state_version,bots_json,trade_history_json,updated_at)
      VALUES(?,1,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET state_version=1,bots_json=excluded.bots_json,
        trade_history_json=excluded.trade_history_json,updated_at=excluded.updated_at`)
      .run(userId, botsJson, tradeHistoryJson, updatedAt);
  } finally {
    db.close();
  }
  return { bots, tradeHistory, updatedAt, engineHalted: isPaperEngineHalted(userId) };
}

function serializePaperState(bots: PaperBot[], tradeHistory: ExecutedTrade[]) {
  if (!Array.isArray(bots) || bots.length > 100 || !Array.isArray(tradeHistory) || tradeHistory.length > 5000) {
    throw new Error('Paper state must contain at most 100 bots and 5,000 trades.');
  }
  const botsJson = JSON.stringify(bots);
  const tradeHistoryJson = JSON.stringify(tradeHistory);
  if (botsJson.length + tradeHistoryJson.length > 900_000) throw new Error('Paper trading state is too large to save.');
  return { botsJson, tradeHistoryJson };
}

/** Persist kill-switch bot changes and the account halt flag in one transaction. */
export function savePaperTradingStateAndHalt(userId: string, bots: PaperBot[], tradeHistory: ExecutedTrade[]): PersistedPaperTradingState {
  assertOwnerId(userId);
  const { botsJson, tradeHistoryJson } = serializePaperState(bots, tradeHistory);
  const updatedAt = Date.now();
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    db.prepare(`INSERT INTO paper_trading_state(user_id,state_version,bots_json,trade_history_json,updated_at)
      VALUES(?,1,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET state_version=1,bots_json=excluded.bots_json,
        trade_history_json=excluded.trade_history_json,updated_at=excluded.updated_at`)
      .run(userId, botsJson, tradeHistoryJson, updatedAt);
    db.prepare(`INSERT INTO paper_runtime_control(user_id,engine_halted,updated_at) VALUES(?,1,?)
      ON CONFLICT(user_id) DO UPDATE SET engine_halted=1,updated_at=excluded.updated_at`)
      .run(userId, updatedAt);
    db.exec('COMMIT;');
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
  return { bots, tradeHistory, updatedAt, engineHalted: true };
}

export function isPaperEngineHalted(userId: string): boolean {
  assertOwnerId(userId);
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT engine_halted FROM paper_runtime_control WHERE user_id=?').get(userId) as { engine_halted: number } | undefined;
    return row?.engine_halted === 1;
  } finally { db.close(); }
}

export function setPaperEngineHalted(userId: string, halted: boolean): number {
  assertOwnerId(userId);
  if (typeof halted !== 'boolean') throw new Error('Paper engine halt state must be boolean.');
  const updatedAt = Date.now();
  const db = openDatabase();
  try {
    db.prepare(`INSERT INTO paper_runtime_control(user_id,engine_halted,updated_at) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET engine_halted=excluded.engine_halted,updated_at=excluded.updated_at`)
      .run(userId, halted ? 1 : 0, updatedAt);
  } finally { db.close(); }
  return updatedAt;
}

function assertMarketSymbol(symbol: string): void {
  if (typeof symbol !== 'string' || !/^[A-Z0-9._-]{1,32}$/.test(symbol)) throw new Error('A valid paper market symbol is required.');
}

export function savePaperRuntimeCandle(symbol: string, candle: Candle): void {
  const normalizedSymbol = symbol.trim().toUpperCase();
  assertMarketSymbol(normalizedSymbol);
  if (!Number.isFinite(candle.timestamp) || candle.timestamp <= 0 || !candle.time ||
      ![candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite) ||
      candle.open <= 0 || candle.low <= 0 || candle.high < Math.max(candle.open,candle.close) ||
      candle.low > Math.min(candle.open,candle.close) || candle.volume < 0) {
    throw new Error('Paper runtime candle is invalid.');
  }
  const db = openDatabase();
  try {
    db.prepare(`INSERT INTO paper_runtime_candles(symbol,timestamp,time,open,high,low,close,volume,source)
      VALUES(?,?,?,?,?,?,?,?,'dhan-live-quote-sample')
      ON CONFLICT(symbol,timestamp) DO UPDATE SET time=excluded.time,open=excluded.open,high=excluded.high,
        low=excluded.low,close=excluded.close,volume=excluded.volume`)
      .run(normalizedSymbol,candle.timestamp,candle.time,candle.open,candle.high,candle.low,candle.close,candle.volume);
    db.prepare(`DELETE FROM paper_runtime_candles WHERE symbol=? AND timestamp NOT IN
      (SELECT timestamp FROM paper_runtime_candles WHERE symbol=? ORDER BY timestamp DESC LIMIT 10000)`)
      .run(normalizedSymbol,normalizedSymbol);
  } finally {
    db.close();
  }
}

export function readPaperRuntimeCandles(symbol: string, limit = 10000): PaperRuntimeCandle[] {
  const normalizedSymbol = symbol.trim().toUpperCase();
  assertMarketSymbol(normalizedSymbol);
  const safeLimit = Number.isInteger(limit) ? Math.max(1,Math.min(10000,limit)) : 10000;
  const db = openDatabase();
  try {
    const rows = db.prepare(`SELECT symbol,time,timestamp,open,high,low,close,volume,source FROM
      (SELECT symbol,time,timestamp,open,high,low,close,volume,source FROM paper_runtime_candles
       WHERE symbol=? ORDER BY timestamp DESC LIMIT ?)
      ORDER BY timestamp`).all(normalizedSymbol,safeLimit) as Record<string, unknown>[];
    return rows.map((row) => ({
      symbol: String(row.symbol), time: String(row.time), timestamp: Number(row.timestamp),
      open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
      volume: Number(row.volume), source: 'dhan-live-quote-sample' as const,
    }));
  } finally {
    db.close();
  }
}
