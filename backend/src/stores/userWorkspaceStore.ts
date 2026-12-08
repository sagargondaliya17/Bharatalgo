import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';
import type { Strategy, UserTradingSettings } from '../types/trading';

export interface PersistedUserWorkspaceState {
  strategies: Strategy[];
  settings: UserTradingSettings;
  updatedAt: number;
}

const initializedDatabasePaths = new Set<string>();

function openDatabase(): DatabaseSync {
  const filePath = getDataFilePath('user_workspace.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec('PRAGMA journal_mode = WAL;');
  const version = Number((db.prepare('PRAGMA user_version').get() as any)?.user_version || 0);
  if (version > 1) {
    throw new Error('User workspace database version ' + version + ' is newer than this application supports.');
  }
  db.exec('CREATE TABLE IF NOT EXISTS user_workspace_state (user_id TEXT PRIMARY KEY, state_version INTEGER NOT NULL, strategies_json TEXT NOT NULL, settings_json TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;');
  if (version === 0) db.exec('PRAGMA user_version = 1;');
    initializedDatabasePaths.add(filePath);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('A valid authenticated owner ID is required.');
  }
}

export function getUserWorkspaceState(userId: string): PersistedUserWorkspaceState | null {
  assertUserId(userId);
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT state_version, strategies_json, settings_json, updated_at FROM user_workspace_state WHERE user_id=?').get(userId) as any;
    if (!row) return null;
    if (row.state_version !== 1) throw new Error('User workspace state has an unsupported schema version.');
    return { strategies: JSON.parse(row.strategies_json), settings: JSON.parse(row.settings_json), updatedAt: row.updated_at };
  } finally {
    db.close();
  }
}

export function saveUserWorkspaceState(userId: string, strategies: Strategy[], settings: UserTradingSettings): PersistedUserWorkspaceState {
  assertUserId(userId);
  if (!Array.isArray(strategies) || strategies.length > 250) throw new Error('Workspace can contain at most 250 strategies.');
  const strategiesJson = JSON.stringify(strategies);
  const settingsJson = JSON.stringify(settings);
  if (strategiesJson.length + settingsJson.length > 900_000) throw new Error('Workspace state is too large to save.');
  const updatedAt = Date.now();
  const db = openDatabase();
  try {
    db.prepare('INSERT INTO user_workspace_state(user_id,state_version,strategies_json,settings_json,updated_at) VALUES(?,1,?,?,?) ON CONFLICT(user_id) DO UPDATE SET state_version=1,strategies_json=excluded.strategies_json,settings_json=excluded.settings_json,updated_at=excluded.updated_at')
      .run(userId, strategiesJson, settingsJson, updatedAt);
  } finally {
    db.close();
  }
  return { strategies, settings, updatedAt };
}
