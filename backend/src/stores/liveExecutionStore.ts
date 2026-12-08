import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';
import { validateDhanOrderRequest, type DhanOrderRequest, type DhanOrderStatus } from './dhanExecutionAdapter';

export type LiveOrderIntentStatus =
  | 'PREVIEW' | 'CONFIRMED' | 'DISPATCHING' | 'UNKNOWN'
  | 'PENDING' | 'PART_TRADED' | 'TRADED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

export interface LiveOrderIntent {
  id: string;
  userId: string;
  strategyId: string;
  groupId?: string;
  idempotencyKey: string;
  correlationId: string;
  request: DhanOrderRequest;
  requestHash: string;
  status: LiveOrderIntentStatus;
  brokerOrderId?: string;
  filledQuantity: number;
  averageFillPrice?: number;
  errorCode?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  groupOrder?: number;
}

export interface LiveOrderEvent {
  eventId: number;
  intentId: string;
  status: LiveOrderIntentStatus;
  filledQuantity: number;
  averageFillPrice?: number;
  eventCode?: string;
  createdAt: number;
}

export interface LiveExecutionControl {
  halted: boolean;
  updatedAt: number;
  eventCode?: 'USER_HALTED' | 'USER_ENABLED';
}

const PREVIEW_TTL_MS = 2 * 60_000;
const STATUSES = new Set<LiveOrderIntentStatus>([
  'PREVIEW', 'CONFIRMED', 'DISPATCHING', 'UNKNOWN', 'PENDING', 'PART_TRADED', 'TRADED', 'REJECTED', 'CANCELLED', 'EXPIRED',
]);
const TERMINAL = new Set<LiveOrderIntentStatus>(['TRADED', 'REJECTED', 'CANCELLED', 'EXPIRED']);
const initializedDatabasePaths = new Set<string>();

function openDatabase(): DatabaseSync {
  const filePath = getDataFilePath('live_execution.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
  db.exec('PRAGMA journal_mode = WAL;');
  const version = Number((db.prepare('PRAGMA user_version').get() as any)?.user_version || 0);
  if (version > 4) {
    throw new Error('Live execution database schema is newer than this application supports.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS live_order_intents (
    intent_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    group_id TEXT NOT NULL DEFAULT '',
    group_order INTEGER,
    idempotency_key TEXT NOT NULL,
    correlation_id TEXT NOT NULL UNIQUE,
    request_json TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PREVIEW','CONFIRMED','DISPATCHING','UNKNOWN','PENDING','PART_TRADED','TRADED','REJECTED','CANCELLED','EXPIRED')),
    broker_order_id TEXT,
    filled_quantity INTEGER NOT NULL DEFAULT 0,
    average_fill_price REAL,
    error_code TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE(user_id,idempotency_key),
    UNIQUE(user_id,broker_order_id)
  );
  CREATE INDEX IF NOT EXISTS idx_live_intents_user_status ON live_order_intents(user_id,status,updated_at DESC);
  CREATE TABLE IF NOT EXISTS live_order_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    intent_id TEXT NOT NULL REFERENCES live_order_intents(intent_id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    filled_quantity INTEGER NOT NULL,
    average_fill_price REAL,
    event_code TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_live_order_events_intent ON live_order_events(user_id,intent_id,event_id);
  CREATE TABLE IF NOT EXISTS live_execution_controls (
    user_id TEXT PRIMARY KEY,
    halted INTEGER NOT NULL CHECK(halted IN (0,1)),
    updated_at INTEGER NOT NULL,
    event_code TEXT NOT NULL CHECK(event_code IN ('USER_HALTED','USER_ENABLED'))
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS live_execution_control_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    halted INTEGER NOT NULL CHECK(halted IN (0,1)),
    event_code TEXT NOT NULL CHECK(event_code IN ('USER_HALTED','USER_ENABLED')),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_live_control_events_user ON live_execution_control_events(user_id,event_id DESC);`);
  const columns = db.prepare('PRAGMA table_info(live_order_intents)').all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'group_id')) {
    db.exec("ALTER TABLE live_order_intents ADD COLUMN group_id TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === 'group_order')) {
    // Legacy groups have no trustworthy preview order. Keep NULL so dispatch
    // requires a fresh preview instead of guessing from random intent IDs.
    db.exec('ALTER TABLE live_order_intents ADD COLUMN group_order INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_live_intents_user_group ON live_order_intents(user_id,group_id,status);');
  if (version < 2) db.exec('PRAGMA user_version = 2;');
  if (version < 3) db.exec('PRAGMA user_version = 3;');
  if (version < 4) db.exec('PRAGMA user_version = 4;');
  initializedDatabasePaths.add(filePath);
  return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error('An authenticated account ID is required.');
}

function readIntent(row: any): LiveOrderIntent {
  return {
    id: String(row.intent_id), userId: String(row.user_id), strategyId: String(row.strategy_id),
    ...(typeof row.group_id === 'string' && row.group_id ? { groupId: row.group_id } : {}),
    ...(Number.isInteger(row.group_order) && row.group_order >= 0 ? { groupOrder: Number(row.group_order) } : {}),
    idempotencyKey: String(row.idempotency_key), correlationId: String(row.correlation_id),
    request: JSON.parse(String(row.request_json)), requestHash: String(row.request_hash),
    status: String(row.status) as LiveOrderIntentStatus,
    ...(typeof row.broker_order_id === 'string' ? { brokerOrderId: row.broker_order_id } : {}),
    filledQuantity: Number(row.filled_quantity),
    ...(Number.isFinite(row.average_fill_price) ? { averageFillPrice: Number(row.average_fill_price) } : {}),
    ...(typeof row.error_code === 'string' ? { errorCode: row.error_code } : {}),
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), expiresAt: Number(row.expires_at),
  };
}

function selectIntent(db: DatabaseSync, userId: string, intentId: string): LiveOrderIntent | null {
  const row = db.prepare('SELECT * FROM live_order_intents WHERE user_id=? AND intent_id=?').get(userId, intentId) as any;
  return row ? readIntent(row) : null;
}

function recordEvent(db: DatabaseSync, intent: LiveOrderIntent, eventCode?: string): void {
  db.prepare(`INSERT INTO live_order_events(user_id,intent_id,status,filled_quantity,average_fill_price,event_code,created_at)
    VALUES(?,?,?,?,?,?,?)`)
    .run(intent.userId, intent.id, intent.status, intent.filledQuantity, intent.averageFillPrice ?? null, eventCode || null, intent.updatedAt);
}

export function createLiveOrderPreview(input: {
  userId: string;
  strategyId: string;
  groupId?: string;
  idempotencyKey: string;
  request: Omit<DhanOrderRequest, 'correlationId'>;
}, now = Date.now()): { intent: LiveOrderIntent; previewHash: string; created: boolean } {
  assertUserId(input.userId);
  if (typeof input.strategyId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.strategyId)) throw new Error('A saved strategy ID is required for an order preview.');
  if (input.groupId !== undefined && !/^lopg_[a-f0-9]{32}$/.test(input.groupId)) throw new Error('Invalid live preview group ID.');
  if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{12,96}$/.test(input.idempotencyKey)) throw new Error('A valid idempotency key is required.');
  const correlationId = `alg-${randomBytes(12).toString('hex')}`;
  const request: DhanOrderRequest = { ...input.request, correlationId };
  validateDhanOrderRequest(request);
  const hashPayload = input.groupId
    ? { strategyId: input.strategyId, groupId: input.groupId, request: { ...request, correlationId: '' } }
    : { strategyId: input.strategyId, request: { ...request, correlationId: '' } };
  const requestHash = createHash('sha256').update(JSON.stringify(hashPayload)).digest('hex');
  const previewHash = createHash('sha256').update(`${input.userId}:${input.strategyId}:${input.idempotencyKey}:${requestHash}`).digest('hex');
  const db = openDatabase();
  try {
    const existing = db.prepare('SELECT * FROM live_order_intents WHERE user_id=? AND idempotency_key=?').get(input.userId, input.idempotencyKey) as any;
    if (existing) {
      const intent = readIntent(existing);
      if (intent.requestHash !== requestHash) throw new Error('This idempotency key is already bound to a different order preview.');
      return { intent, previewHash, created: false };
    }
    const id = `loi_${randomBytes(18).toString('hex')}`;
    const intent: LiveOrderIntent = {
      id, userId: input.userId, strategyId: input.strategyId, ...(input.groupId ? { groupId: input.groupId } : {}), idempotencyKey: input.idempotencyKey,
      correlationId, request, requestHash, status: 'PREVIEW', filledQuantity: 0,
      createdAt: now, updatedAt: now, expiresAt: now + PREVIEW_TTL_MS,
    };
    db.prepare(`INSERT INTO live_order_intents(intent_id,user_id,strategy_id,group_id,idempotency_key,correlation_id,request_json,request_hash,status,
      broker_order_id,filled_quantity,average_fill_price,error_code,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,'PREVIEW',NULL,0,NULL,NULL,?,?,?)`)
      .run(id, input.userId, input.strategyId, input.groupId || '', input.idempotencyKey, correlationId, JSON.stringify(request), requestHash, now, now, intent.expiresAt);
    recordEvent(db, intent, 'PREVIEW_CREATED');
    return { intent, previewHash, created: true };
  } finally { db.close(); }
}

export function createLiveOrderPreviewGroup(input: {
  userId: string;
  strategyId: string;
  groupId: string;
  orders: Array<{ idempotencyKey: string; request: Omit<DhanOrderRequest, 'correlationId'> }>;
}, now = Date.now()): { groupId: string; previews: Array<{ intent: LiveOrderIntent; previewHash: string; created: boolean }> } {
  assertUserId(input.userId);
  if (typeof input.strategyId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.strategyId)) throw new Error('A saved strategy ID is required for an order preview.');
  if (!/^lopg_[a-f0-9]{32}$/.test(input.groupId)) throw new Error('Invalid live preview group ID.');
  if (!Array.isArray(input.orders) || input.orders.length < 1 || input.orders.length > 6) throw new Error('A preview group must contain one to six order legs.');
  const keys = new Set<string>();
  const prepared = input.orders.map((item) => {
    if (typeof item.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{12,96}$/.test(item.idempotencyKey) || keys.has(item.idempotencyKey)) {
      throw new Error('Each preview leg requires a unique valid idempotency key.');
    }
    keys.add(item.idempotencyKey);
    const correlationId = `alg-${randomBytes(12).toString('hex')}`;
    const request: DhanOrderRequest = { ...item.request, correlationId };
    validateDhanOrderRequest(request);
    const requestHash = createHash('sha256').update(JSON.stringify({ strategyId: input.strategyId, groupId: input.groupId,
      request: { ...request, correlationId: '' } })).digest('hex');
    const previewHash = createHash('sha256').update(`${input.userId}:${input.strategyId}:${item.idempotencyKey}:${requestHash}`).digest('hex');
    return { idempotencyKey: item.idempotencyKey, correlationId, request, requestHash, previewHash };
  });

  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const existing = prepared.map((item) => db.prepare('SELECT * FROM live_order_intents WHERE user_id=? AND idempotency_key=?')
      .get(input.userId, item.idempotencyKey) as any);
    if (existing.some(Boolean)) {
      if (!existing.every(Boolean)) throw new Error('This preview group is only partially present; create a fresh preview key.');
      const groupCount = Number((db.prepare('SELECT COUNT(*) AS count FROM live_order_intents WHERE user_id=? AND group_id=?')
        .get(input.userId, input.groupId) as any)?.count || 0);
      if (groupCount !== prepared.length) throw new Error('This preview group is only partially present; create a fresh preview key.');
      const previews = existing.map((row: any, index: number) => {
        const intent = readIntent(row);
        const expected = prepared[index];
        if (intent.groupId !== input.groupId || intent.groupOrder !== index || intent.strategyId !== input.strategyId || intent.requestHash !== expected.requestHash) {
          throw new Error('This preview group key is already bound to different order details.');
        }
        return { intent, previewHash: expected.previewHash, created: false };
      });
      db.exec('COMMIT;');
      return { groupId: input.groupId, previews };
    }
    const priorGroup = db.prepare('SELECT 1 AS found FROM live_order_intents WHERE user_id=? AND group_id=? LIMIT 1').get(input.userId, input.groupId);
    if (priorGroup) throw new Error('This preview group ID is already bound to another request.');
    const previews = prepared.map((item, orderIndex) => {
      const id = `loi_${randomBytes(18).toString('hex')}`;
      const intent: LiveOrderIntent = {
        id, userId: input.userId, strategyId: input.strategyId, groupId: input.groupId,
        groupOrder: orderIndex,
        idempotencyKey: item.idempotencyKey, correlationId: item.correlationId, request: item.request,
        requestHash: item.requestHash, status: 'PREVIEW', filledQuantity: 0,
        createdAt: now, updatedAt: now, expiresAt: now + PREVIEW_TTL_MS,
      };
      db.prepare(`INSERT INTO live_order_intents(intent_id,user_id,strategy_id,group_id,group_order,idempotency_key,correlation_id,request_json,request_hash,status,
        broker_order_id,filled_quantity,average_fill_price,error_code,created_at,updated_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,'PREVIEW',NULL,0,NULL,NULL,?,?,?)`)
        .run(id, input.userId, input.strategyId, input.groupId, orderIndex, item.idempotencyKey, item.correlationId, JSON.stringify(item.request), item.requestHash, now, now, intent.expiresAt);
      recordEvent(db, intent, 'PREVIEW_CREATED');
      return { intent, previewHash: item.previewHash, created: true };
    });
    db.exec('COMMIT;');
    return { groupId: input.groupId, previews };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function confirmLiveOrderPreviewGroup(input: {
  userId: string;
  groupId: string;
  confirmationText: string;
  previews: Array<{ intentId: string; previewHash: string }>;
}, now = Date.now()): LiveOrderIntent[] {
  assertUserId(input.userId);
  if (!/^lopg_[a-f0-9]{32}$/.test(input.groupId)) throw new Error('Invalid live preview group ID.');
  if (input.confirmationText !== 'PLACE THIS LIVE STRATEGY') throw new Error('Explicit live strategy confirmation text did not match.');
  if (!Array.isArray(input.previews) || input.previews.length < 1 || input.previews.length > 6) throw new Error('All strategy preview legs are required for confirmation.');
  const suppliedIds = new Set(input.previews.map((preview) => preview.intentId));
  if (suppliedIds.size !== input.previews.length) throw new Error('Duplicate strategy preview leg supplied.');
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const rows = db.prepare('SELECT * FROM live_order_intents WHERE user_id=? AND group_id=? ORDER BY group_order,created_at,intent_id')
      .all(input.userId, input.groupId) as any[];
    if (!rows.length || rows.length !== input.previews.length) throw new Error('The complete live strategy preview group was not found for this account.');
    const byId = new Map(input.previews.map((preview) => [preview.intentId, preview.previewHash]));
    const intents = rows.map(readIntent);
    if (intents.some((intent, index) => intent.groupOrder !== index)) {
      throw new Error('This preview group has no verified leg order. Create a fresh strategy preview before confirming.');
    }
    for (const intent of intents) {
      if (!suppliedIds.has(intent.id)) throw new Error('The complete live strategy preview group is required.');
      if (intent.status !== 'PREVIEW') throw new Error(`Strategy preview cannot be confirmed from ${intent.status}.`);
      if (intent.expiresAt <= now) throw new Error('A strategy preview expired. Create a fresh preview before confirming.');
      const expected = createHash('sha256').update(`${input.userId}:${intent.strategyId}:${intent.idempotencyKey}:${intent.requestHash}`).digest('hex');
      if (byId.get(intent.id) !== expected) throw new Error('A strategy preview changed. Review the entire strategy again before confirming.');
    }
    db.prepare("UPDATE live_order_intents SET status='CONFIRMED',updated_at=? WHERE user_id=? AND group_id=? AND status='PREVIEW'")
      .run(now, input.userId, input.groupId);
    const confirmed = rows.map((row) => selectIntent(db, input.userId, String(row.intent_id))!);
    for (const intent of confirmed) recordEvent(db, intent, 'USER_CONFIRMED_STRATEGY_GROUP');
    db.exec('COMMIT;');
    return confirmed;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function getLiveOrderIntent(userId: string, intentId: string): LiveOrderIntent | null {
  assertUserId(userId);
  if (typeof intentId !== 'string' || !/^loi_[a-f0-9]{36}$/.test(intentId)) return null;
  const db = openDatabase();
  try { return selectIntent(db, userId, intentId); }
  finally { db.close(); }
}

export function listLiveOrderIntents(userId: string, limit = 100): LiveOrderIntent[] {
  assertUserId(userId);
  const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(500, limit)) : 100;
  const db = openDatabase();
  try {
    return (db.prepare('SELECT * FROM live_order_intents WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(userId, safeLimit) as any[]).map(readIntent);
  } finally { db.close(); }
}

export function listLiveOrderIntentGroup(userId: string, groupId: string): LiveOrderIntent[] {
  assertUserId(userId);
  if (!/^lopg_[a-f0-9]{32}$/.test(groupId)) throw new Error('Invalid live preview group ID.');
  const db = openDatabase();
  try {
    return (db.prepare('SELECT * FROM live_order_intents WHERE user_id=? AND group_id=? ORDER BY group_order,created_at,intent_id')
      .all(userId, groupId) as any[]).map(readIntent);
  } finally { db.close(); }
}

/** Live order dispatch starts halted for every account until the user explicitly enables it. */
export function getLiveExecutionControl(userId: string): LiveExecutionControl {
  assertUserId(userId);
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT halted,updated_at,event_code FROM live_execution_controls WHERE user_id=?').get(userId) as any;
    return row
      ? { halted: Boolean(row.halted), updatedAt: Number(row.updated_at), eventCode: row.event_code as LiveExecutionControl['eventCode'] }
      : { halted: true, updatedAt: 0 };
  } finally { db.close(); }
}

/** Persist a user-authorized live kill-switch state change with an account audit event. */
export function setLiveExecutionHalted(userId: string, halted: boolean, now = Date.now()): LiveExecutionControl {
  assertUserId(userId);
  if (typeof halted !== 'boolean' || !Number.isSafeInteger(now) || now < 0) throw new Error('Invalid live execution control state.');
  const eventCode = halted ? 'USER_HALTED' : 'USER_ENABLED';
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    db.prepare(`INSERT INTO live_execution_controls(user_id,halted,updated_at,event_code) VALUES(?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET halted=excluded.halted,updated_at=excluded.updated_at,event_code=excluded.event_code`)
      .run(userId, halted ? 1 : 0, now, eventCode);
    db.prepare('INSERT INTO live_execution_control_events(user_id,halted,event_code,created_at) VALUES(?,?,?,?)')
      .run(userId, halted ? 1 : 0, eventCode, now);
    db.exec('COMMIT;');
    return { halted, updatedAt: now, eventCode };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function listLiveOrderEvents(userId: string, intentId: string): LiveOrderEvent[] {
  assertUserId(userId);
  const db = openDatabase();
  try {
    return (db.prepare('SELECT e.* FROM live_order_events e JOIN live_order_intents i ON i.intent_id=e.intent_id WHERE e.user_id=? AND i.user_id=? AND e.intent_id=? ORDER BY e.event_id')
      .all(userId, userId, intentId) as any[]).map((row) => ({
        eventId: Number(row.event_id), intentId: String(row.intent_id), status: String(row.status) as LiveOrderIntentStatus,
        filledQuantity: Number(row.filled_quantity), ...(Number.isFinite(row.average_fill_price) ? { averageFillPrice: Number(row.average_fill_price) } : {}),
        ...(typeof row.event_code === 'string' ? { eventCode: row.event_code } : {}), createdAt: Number(row.created_at),
      }));
  } finally { db.close(); }
}

export function confirmLiveOrderIntent(input: {
  userId: string; intentId: string; previewHash: string; confirmationText: string;
}, now = Date.now()): LiveOrderIntent {
  assertUserId(input.userId);
  if (input.confirmationText !== 'PLACE THIS LIVE ORDER') throw new Error('Explicit live order confirmation text did not match.');
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const current = selectIntent(db, input.userId, input.intentId);
    if (!current) throw new Error('Live order preview was not found for this account.');
    if (current.status !== 'PREVIEW') throw new Error('Live order preview has already been confirmed or consumed.');
    if (current.expiresAt <= now) throw new Error('Live order preview expired. Create a fresh preview before confirming.');
    const expected = createHash('sha256').update(`${input.userId}:${current.strategyId}:${current.idempotencyKey}:${current.requestHash}`).digest('hex');
    if (input.previewHash !== expected) throw new Error('Live order preview changed. Review it again before confirming.');
    db.prepare(`UPDATE live_order_intents SET status='CONFIRMED',updated_at=? WHERE user_id=? AND intent_id=? AND status='PREVIEW'`).run(now, input.userId, input.intentId);
    const confirmed = selectIntent(db, input.userId, input.intentId)!;
    recordEvent(db, confirmed, 'USER_CONFIRMED');
    db.exec('COMMIT;');
    return confirmed;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

/** Atomically claims a confirmed intent; DISPATCHING/UNKNOWN intents must be reconciled, never resent. */
export function claimLiveOrderIntent(userId: string, intentId: string, now = Date.now()): LiveOrderIntent {
  assertUserId(userId);
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const current = selectIntent(db, userId, intentId);
    if (!current) throw new Error('Live order intent was not found for this account.');
    if (current.status !== 'CONFIRMED') throw new Error(`Live order intent cannot be dispatched from ${current.status}.`);
    if (current.expiresAt <= now) {
      db.prepare(`UPDATE live_order_intents SET status='EXPIRED',updated_at=? WHERE user_id=? AND intent_id=? AND status='CONFIRMED'`)
        .run(now, userId, intentId);
      const expired = selectIntent(db, userId, intentId)!;
      recordEvent(db, expired, 'CONFIRMED_PREVIEW_EXPIRED_BEFORE_DISPATCH');
      db.exec('COMMIT;');
      return expired;
    }
    const control = db.prepare('SELECT halted FROM live_execution_controls WHERE user_id=?').get(userId) as { halted?: number } | undefined;
    if (!control || Number(control.halted) !== 0) throw new Error('The live order kill switch is active for this account.');
    db.prepare(`UPDATE live_order_intents SET status='DISPATCHING',updated_at=? WHERE user_id=? AND intent_id=? AND status='CONFIRMED'`).run(now, userId, intentId);
    const claimed = selectIntent(db, userId, intentId)!;
    recordEvent(db, claimed, 'DISPATCH_STARTED');
    db.exec('COMMIT;');
    return claimed;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

function assertCanUpdate(intent: LiveOrderIntent, status: LiveOrderIntentStatus, filledQuantity: number, averageFillPrice?: number): void {
  if (!STATUSES.has(status)) throw new Error('Invalid broker order status.');
  if (!Number.isSafeInteger(filledQuantity) || filledQuantity < intent.filledQuantity || filledQuantity > intent.request.quantity) throw new Error('Broker fill quantity is invalid or moved backwards.');
  if (averageFillPrice !== undefined && (!Number.isFinite(averageFillPrice) || averageFillPrice < 0)) throw new Error('Broker average fill price is invalid.');
  if (TERMINAL.has(intent.status) && status !== intent.status) throw new Error('A terminal broker order state cannot be changed.');
  if (intent.status === 'PREVIEW' || intent.status === 'CONFIRMED') throw new Error('An undispatched order cannot receive a broker update.');
}

export function recordLiveBrokerOrderUpdate(input: {
  userId: string; intentId: string; brokerOrderId: string; brokerStatus: DhanOrderStatus;
  filledQuantity: number; averageFillPrice?: number;
}, now = Date.now()): LiveOrderIntent {
  assertUserId(input.userId);
  if (!/^\d{1,32}$/.test(input.brokerOrderId)) throw new Error('Invalid broker order ID.');
  const status: LiveOrderIntentStatus = input.brokerStatus === 'TRANSIT' || input.brokerStatus === 'PENDING'
    ? 'PENDING'
    : input.brokerStatus;
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const current = selectIntent(db, input.userId, input.intentId);
    if (!current) throw new Error('Live order intent was not found for this account.');
    assertCanUpdate(current, status, input.filledQuantity, input.averageFillPrice);
    db.prepare(`UPDATE live_order_intents SET status=?,broker_order_id=?,filled_quantity=?,average_fill_price=?,error_code=NULL,updated_at=?
      WHERE user_id=? AND intent_id=?`)
      .run(status, input.brokerOrderId, input.filledQuantity, input.averageFillPrice ?? null, now, input.userId, input.intentId);
    const updated = selectIntent(db, input.userId, input.intentId)!;
    recordEvent(db, updated, 'BROKER_STATUS');
    db.exec('COMMIT;');
    return updated;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function markLiveOrderUnknown(userId: string, intentId: string, now = Date.now()): LiveOrderIntent {
  assertUserId(userId);
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const current = selectIntent(db, userId, intentId);
    if (!current) throw new Error('Live order intent was not found for this account.');
    if (!['DISPATCHING', 'UNKNOWN'].includes(current.status)) throw new Error(`Cannot mark ${current.status} intent as uncertain.`);
    db.prepare(`UPDATE live_order_intents SET status='UNKNOWN',updated_at=? WHERE user_id=? AND intent_id=?`).run(now, userId, intentId);
    const updated = selectIntent(db, userId, intentId)!;
    recordEvent(db, updated, 'BROKER_RESPONSE_UNCERTAIN');
    db.exec('COMMIT;');
    return updated;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}

export function markLiveOrderRejected(userId: string, intentId: string, safeErrorCode: string, now = Date.now()): LiveOrderIntent {
  assertUserId(userId);
  if (!/^[A-Z0-9_-]{1,48}$/.test(safeErrorCode)) throw new Error('Invalid safe broker error code.');
  const db = openDatabase();
  try {
    db.exec('BEGIN IMMEDIATE;');
    const current = selectIntent(db, userId, intentId);
    if (!current) throw new Error('Live order intent was not found for this account.');
    if (!['CONFIRMED', 'DISPATCHING', 'UNKNOWN'].includes(current.status)) throw new Error(`Cannot reject ${current.status} intent.`);
    db.prepare(`UPDATE live_order_intents SET status='REJECTED',error_code=?,updated_at=? WHERE user_id=? AND intent_id=?`).run(safeErrorCode, now, userId, intentId);
    const updated = selectIntent(db, userId, intentId)!;
    recordEvent(db, updated, safeErrorCode);
    db.exec('COMMIT;');
    return updated;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* transaction may not have begun */ }
    throw error;
  } finally { db.close(); }
}
