import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

export interface DhanStoredCredentials {
  clientId: string;
  accessToken: string;
  tokenExpiresAt?: string;
}

export interface BrokerConnectionStatus {
  provider: 'dhan';
  credentialsStored: boolean;
  isConnected: boolean;
  clientIdMasked?: string;
  tokenExpiresAt?: string;
  tokenExpired: boolean;
  updatedAt?: number;
}

const initializedDatabasePaths = new Set<string>();

function openDatabase(): DatabaseSync {
  const filePath = getDataFilePath('broker_connections.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 10000;');
  if (initializedDatabasePaths.has(filePath)) return db;
  try {
    db.exec('PRAGMA journal_mode = WAL;');
  const version = Number((db.prepare('PRAGMA user_version').get() as any)?.user_version || 0);
  if (version > 1) {
    throw new Error('Broker connection database schema is newer than this application supports.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS broker_connections (
    user_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK(provider='dhan'),
    ciphertext BLOB NOT NULL,
    iv BLOB NOT NULL,
    auth_tag BLOB NOT NULL,
    client_id_masked TEXT NOT NULL,
    token_expires_at TEXT,
    verified_at TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) WITHOUT ROWID;`);
    if (version === 0) db.exec('PRAGMA user_version = 1;');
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

function encryptionKey(input?: string): Buffer {
  const raw = input ?? process.env.BROKER_CREDENTIALS_ENCRYPTION_KEY ?? '';
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw new Error('Set a 32-byte BROKER_CREDENTIALS_ENCRYPTION_KEY before storing broker credentials.');
  return Buffer.from(raw, 'hex');
}

export function brokerCredentialEncryptionConfigured(): boolean {
  try { encryptionKey(); return true; } catch { return false; }
}

function maskClientId(clientId: string): string {
  return `••••${clientId.slice(-4)}`;
}

function normalizeCredentials(credentials: DhanStoredCredentials, allowExpired = false): DhanStoredCredentials {
  const clientId = String(credentials?.clientId || '').trim();
  const accessToken = String(credentials?.accessToken || '').trim();
  const tokenExpiresAt = credentials?.tokenExpiresAt;
  if (!/^\d{5,15}$/.test(clientId)) throw new Error('Dhan client ID must contain 5–15 digits.');
  if (accessToken.length < 20 || accessToken.length > 16_384 || /\s/.test(accessToken)) throw new Error('Dhan access token format is invalid.');
  if (tokenExpiresAt !== undefined && (!Number.isFinite(Date.parse(tokenExpiresAt)) || (!allowExpired && Date.parse(tokenExpiresAt) <= Date.now()))) {
    throw new Error('Dhan token expiry must be a future timestamp.');
  }
  return { clientId, accessToken, ...(tokenExpiresAt ? { tokenExpiresAt } : {}) };
}

export function saveDhanCredentials(userId: string, input: DhanStoredCredentials, keyOverride?: string): BrokerConnectionStatus {
  assertUserId(userId);
  const credentials = normalizeCredentials(input);
  const key = encryptionKey(keyOverride);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${userId}:dhan:v1`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const updatedAt = Date.now();
  const db = openDatabase();
  try {
    db.prepare(`INSERT INTO broker_connections(user_id,provider,ciphertext,iv,auth_tag,client_id_masked,token_expires_at,verified_at,updated_at)
      VALUES(?,'dhan',?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET provider='dhan',ciphertext=excluded.ciphertext,iv=excluded.iv,
        auth_tag=excluded.auth_tag,client_id_masked=excluded.client_id_masked,token_expires_at=excluded.token_expires_at,
        verified_at=excluded.verified_at,updated_at=excluded.updated_at`)
      .run(userId, ciphertext, iv, authTag, maskClientId(credentials.clientId), credentials.tokenExpiresAt || null, new Date(updatedAt).toISOString(), updatedAt);
  } finally { db.close(); }
  return {
    provider: 'dhan', credentialsStored: true, isConnected: true,
    clientIdMasked: maskClientId(credentials.clientId),
    ...(credentials.tokenExpiresAt ? { tokenExpiresAt: credentials.tokenExpiresAt } : {}),
    tokenExpired: false, updatedAt,
  };
}

export function getDhanCredentials(userId: string, keyOverride?: string): DhanStoredCredentials | null {
  assertUserId(userId);
  const key = encryptionKey(keyOverride);
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT ciphertext,iv,auth_tag FROM broker_connections WHERE user_id=? AND provider=\'dhan\'').get(userId) as any;
    if (!row) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.iv));
    decipher.setAAD(Buffer.from(`${userId}:dhan:v1`));
    decipher.setAuthTag(Buffer.from(row.auth_tag));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]).toString('utf8');
    return normalizeCredentials(JSON.parse(plaintext), true);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Set a 32-byte')) throw error;
    throw new Error('Stored broker credentials could not be decrypted. Check the server encryption key.');
  } finally { db.close(); }
}

export function getBrokerConnectionStatus(userId: string, now = Date.now()): BrokerConnectionStatus {
  assertUserId(userId);
  const db = openDatabase();
  try {
    const row = db.prepare('SELECT client_id_masked,token_expires_at,updated_at FROM broker_connections WHERE user_id=? AND provider=\'dhan\'').get(userId) as any;
    if (!row) return { provider: 'dhan', credentialsStored: false, isConnected: false, tokenExpired: false };
    const tokenExpiresAt = typeof row.token_expires_at === 'string' ? row.token_expires_at : undefined;
    const tokenExpired = Boolean(tokenExpiresAt && Date.parse(tokenExpiresAt) <= now);
    return {
      provider: 'dhan', credentialsStored: true, isConnected: !tokenExpired,
      clientIdMasked: String(row.client_id_masked), ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
      tokenExpired, updatedAt: Number(row.updated_at),
    };
  } finally { db.close(); }
}

export function deleteBrokerCredentials(userId: string): boolean {
  assertUserId(userId);
  const db = openDatabase();
  try {
    return Number(db.prepare('DELETE FROM broker_connections WHERE user_id=?').run(userId).changes) > 0;
  } finally { db.close(); }
}
