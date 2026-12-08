import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { getDataFilePath } from './dataDirectory';

export type ExportJobStatus = 'queued' | 'running' | 'complete' | 'downloading' | 'failed' | 'downloaded' | 'cancelled';
export type ExportJob = {
  id: string; ownerId: string; status: ExportJobStatus; phase: string; progress: number; total: number;
  startedAt: number; updatedAt: number; estimatedRemainingMs: number | null; outputPath: string | null;
  error: string | null; params: Record<string, unknown>;
};

const initializedDatabasePaths = new Set<string>();

function openDb() {
  const filePath = getDataFilePath('admin_export_jobs.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout=10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS admin_export_jobs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, status TEXT NOT NULL, phase TEXT NOT NULL,
      progress INTEGER NOT NULL, total INTEGER NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      estimated_remaining_ms INTEGER, output_path TEXT, error TEXT, params_json TEXT NOT NULL)`);
    initializedDatabasePaths.add(filePath);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function mapRow(row: any): ExportJob {
  return { id: row.id, ownerId: row.owner_id, status: row.status, phase: row.phase, progress: row.progress,
    total: row.total, startedAt: row.started_at, updatedAt: row.updated_at,
    estimatedRemainingMs: row.estimated_remaining_ms, outputPath: row.output_path, error: row.error,
    params: JSON.parse(row.params_json) };
}

function canonicalJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.entries(input as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalize(item)]));
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}

/** Reuse an identical active job for this account; completed jobs remain rerunnable. */
export function createOrReuseActiveExportJob(ownerId: string, params: Record<string, unknown>): { job: ExportJob; reused: boolean } {
  if (typeof ownerId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(ownerId)) throw new Error('An authenticated export owner is required.');
  const db = openDb();
  const now = Date.now();
  const requested = canonicalJson(params);
  try {
    db.exec('BEGIN IMMEDIATE;');
    const active = db.prepare("SELECT * FROM admin_export_jobs WHERE owner_id=? AND status IN ('queued','running') ORDER BY started_at")
      .all(ownerId) as any[];
    const duplicate = active.find((row) => canonicalJson(JSON.parse(String(row.params_json))) === requested);
    if (duplicate) {
      db.exec('COMMIT;');
      return { job: mapRow(duplicate), reused: true };
    }
    const id = `exp_${randomBytes(16).toString('hex')}`;
    db.prepare(`INSERT INTO admin_export_jobs(id,owner_id,status,phase,progress,total,started_at,updated_at,estimated_remaining_ms,output_path,error,params_json)
      VALUES(?,?,'queued','Queued',0,0,?,?,NULL,NULL,NULL,?)`).run(id, ownerId, now, now, JSON.stringify(params));
    const created = db.prepare('SELECT * FROM admin_export_jobs WHERE id=? AND owner_id=?').get(id, ownerId) as any;
    db.exec('COMMIT;');
    return { job: mapRow(created), reused: false };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function createExportJob(ownerId: string, params: Record<string, unknown>) {
  const db = openDb(); const now = Date.now(); const id = `exp_${randomBytes(16).toString('hex')}`;
  try {
    db.prepare(`INSERT INTO admin_export_jobs(id,owner_id,status,phase,progress,total,started_at,updated_at,estimated_remaining_ms,output_path,error,params_json)
      VALUES(?,?,'queued','Queued',0,0,?,?,NULL,NULL,NULL,?)`).run(id, ownerId, now, now, JSON.stringify(params));
    return getExportJob(id, ownerId)!;
  } finally { db.close(); }
}

export function getExportJob(id: string, ownerId: string): ExportJob | null {
  const db = openDb();
  try { const row = db.prepare('SELECT * FROM admin_export_jobs WHERE id=? AND owner_id=?').get(id, ownerId); return row ? mapRow(row) : null; }
  finally { db.close(); }
}

export function updateExportJob(id: string, ownerId: string, patch: Partial<Omit<ExportJob, 'id' | 'ownerId' | 'params'>>): void {
  const columns: Record<string, string> = { status:'status', phase:'phase', progress:'progress', total:'total', startedAt:'started_at', updatedAt:'updated_at', estimatedRemainingMs:'estimated_remaining_ms', outputPath:'output_path', error:'error' };
  const entries = Object.entries(patch).filter(([key]) => columns[key]);
  if (!entries.length) return;
  const db = openDb();
  try { db.prepare(`UPDATE admin_export_jobs SET ${entries.map(([key]) => `${columns[key]}=?`).join(',')} WHERE id=? AND owner_id=?`).run(...entries.map(([,value]) => value ?? null), id, ownerId); }
  finally { db.close(); }
}

export function listRecoverableExportJobs(): ExportJob[] {
  const db = openDb();
  try { return (db.prepare("SELECT * FROM admin_export_jobs WHERE status IN ('queued','running') ORDER BY started_at").all() as any[]).map(mapRow); }
  finally { db.close(); }
}
