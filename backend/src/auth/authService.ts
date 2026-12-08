import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

function scryptAsync(password: string, salt: Buffer, keyLength: number, options: { N: number; r: number; p: number; maxmem: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, key) => error ? reject(error) : resolve(key as Buffer));
  });
}
const SESSION_COOKIE = 'algotrade_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 12;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_COST = 1 << 15;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLEL = 1;
const initializedAuthDatabasePaths = new Set<string>();

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'trader' | 'admin';
  tier: 'free' | 'pro' | 'elite';
}

function openAuthDatabase(): DatabaseSync {
  const filePath = getDataFilePath('auth.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec('PRAGMA foreign_keys = ON;');
  if (initializedAuthDatabasePaths.has(filePath)) return db;
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash BLOB NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('trader','admin')),
      tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free','pro','elite')),
      created_at TEXT NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS broker_link_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      broker TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewed')),
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_broker_link_requests_status ON broker_link_requests(status, created_at);
    `);
    initializedAuthDatabasePaths.add(filePath);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

async function hashPassword(password: string): Promise<Buffer> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_COST, r: SCRYPT_BLOCK_SIZE, p: SCRYPT_PARALLEL, maxmem: 64 * 1024 * 1024,
  }) as Buffer;
  return Buffer.concat([Buffer.from([1]), salt, key]);
}

async function verifyPassword(password: string, encoded: Uint8Array): Promise<boolean> {
  const record = Buffer.from(encoded);
  if (record.length !== 1 + 16 + SCRYPT_KEY_LENGTH || record[0] !== 1) return false;
  const salt = record.subarray(1, 17);
  const expected = record.subarray(17);
  const actual = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_COST, r: SCRYPT_BLOCK_SIZE, p: SCRYPT_PARALLEL, maxmem: 64 * 1024 * 1024,
  }) as Buffer;
  return timingSafeEqual(expected, actual);
}

function hashSession(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser(row: any): AuthUser {
  return { id: row.id, name: row.name, email: row.email, role: row.role, tier: row.tier };
}

function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

function parseSessionToken(cookieHeader = ''): string | null {
  const match = cookieHeader.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(`${SESSION_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(SESSION_COOKIE.length + 1)) : null;
}

export function getSessionUser(cookieHeader?: string): AuthUser | null {
  const token = parseSessionToken(cookieHeader);
  if (!token) return null;
  const db = openAuthDatabase();
  try {
    const row = db.prepare(`
      SELECT u.id, u.name, u.email, u.role, u.tier
      FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0
    `).get(hashSession(token), Date.now());
    return row ? publicUser(row) : null;
  } finally { db.close(); }
}

export async function verifySessionPassword(cookieHeader: string | undefined, password: string): Promise<boolean> {
  const token = parseSessionToken(cookieHeader);
  if (!token) return false;
  const db = openAuthDatabase();
  try {
    const row: any = db.prepare(`
      SELECT u.password_hash FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0
    `).get(hashSession(token), Date.now());
    return Boolean(row && await verifyPassword(password, row.password_hash));
  } finally { db.close(); }
}

export async function changeSessionPassword(cookieHeader: string | undefined, currentPassword: string, newPassword: string): Promise<void> {
  if (newPassword.length < 12 || newPassword.length > 128) throw new Error('Use a password between 12 and 128 characters.');
  const token = parseSessionToken(cookieHeader);
  if (!token) throw new Error('Sign in again before changing your password.');
  const db = openAuthDatabase();
  try {
    const row: any = db.prepare(`
      SELECT u.id, u.password_hash FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0
    `).get(hashSession(token), Date.now());
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) throw new Error('Current password is incorrect.');
    db.prepare('UPDATE auth_users SET password_hash = ? WHERE id = ?').run(await hashPassword(newPassword), row.id);
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?').run(row.id, hashSession(token));
  } finally { db.close(); }
}

async function issueSession(userId: string, secure: boolean) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const db = openAuthDatabase();
  try {
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(hashSession(token), userId, now + SESSION_MAX_AGE_SECONDS * 1000, new Date(now).toISOString());
  } finally { db.close(); }
  return sessionCookie(token, secure);
}

export async function registerAccount(input: { name: string; email: string; password: string }, secure: boolean) {
  const name = input.name.trim().replace(/\s+/g, ' ');
  const email = normalizeEmail(input.email);
  if (name.length < 2 || name.length > 80) throw new Error('Enter a name between 2 and 80 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid email address.');
  if (input.password.length < 12 || input.password.length > 128) throw new Error('Use a password between 12 and 128 characters.');

  const passwordHash = await hashPassword(input.password);
  const user: AuthUser = { id: `usr_${randomBytes(16).toString('hex')}`, name, email, role: 'trader', tier: 'free' };
  const db = openAuthDatabase();
  try {
    db.prepare(`INSERT INTO auth_users (id, name, email, password_hash, role, tier, created_at)
      VALUES (?, ?, ?, ?, 'trader', 'free', ?)`)
      .run(user.id, user.name, user.email, passwordHash, new Date().toISOString());
  } catch (error: any) {
    if (String(error?.message || '').includes('UNIQUE')) throw new Error('An account with this email already exists.');
    throw error;
  } finally { db.close(); }
  return { user, cookie: await issueSession(user.id, secure) };
}

export async function loginAccount(emailInput: string, password: string, secure: boolean) {
  const email = normalizeEmail(emailInput);
  const db = openAuthDatabase();
  try {
    const row: any = db.prepare('SELECT * FROM auth_users WHERE email = ? AND disabled = 0').get(email);
    if (!row || !(await verifyPassword(password, row.password_hash))) throw new Error('Email or password is incorrect.');
    return { user: publicUser(row), cookie: await issueSession(row.id, secure) };
  } finally { db.close(); }
}

export function destroySession(cookieHeader?: string): void {
  const token = parseSessionToken(cookieHeader);
  if (!token) return;
  const db = openAuthDatabase();
  try { db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashSession(token)); }
  finally { db.close(); }
}

function requireSession(cookieHeader: string | undefined, role?: AuthUser['role']): AuthUser {
  const user = getSessionUser(cookieHeader);
  if (!user || (role && user.role !== role)) throw new Error(role ? 'Administrator authentication is required.' : 'Sign in to continue.');
  return user;
}

export function createBrokerLinkRequest(cookieHeader: string | undefined, broker: string) {
  const user = requireSession(cookieHeader);
  const allowed = new Set(['dhan', 'zerodha', 'fyers', 'upstox', 'angelone', 'kotak', '5paisa', 'aliceblue']);
  if (!allowed.has(broker)) throw new Error('Select a supported Indian broker.');
  const db = openAuthDatabase();
  try {
    const existing: any = db.prepare("SELECT id FROM broker_link_requests WHERE user_id = ? AND status = 'pending'").get(user.id);
    if (existing) return { id: existing.id, broker, status: 'pending' };
    const id = `blr_${randomBytes(12).toString('hex')}`;
    db.prepare('INSERT INTO broker_link_requests (id, user_id, broker, created_at) VALUES (?, ?, ?, ?)')
      .run(id, user.id, broker, new Date().toISOString());
    return { id, broker, status: 'pending' };
  } finally { db.close(); }
}

export function listBrokerLinkRequests(cookieHeader: string | undefined) {
  requireSession(cookieHeader, 'admin');
  const db = openAuthDatabase();
  try {
    return db.prepare(`SELECT r.id, r.broker, r.status, r.created_at AS createdAt, r.reviewed_at AS reviewedAt,
      u.id AS userId, u.name AS userName, u.email AS userEmail
      FROM broker_link_requests r JOIN auth_users u ON u.id = r.user_id
      ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC`).all();
  } finally { db.close(); }
}

export function markBrokerLinkRequestReviewed(cookieHeader: string | undefined, id: string) {
  requireSession(cookieHeader, 'admin');
  const db = openAuthDatabase();
  try {
    const result = db.prepare("UPDATE broker_link_requests SET status = 'reviewed', reviewed_at = ? WHERE id = ? AND status = 'pending'")
      .run(new Date().toISOString(), id);
    return Number(result.changes) > 0;
  } finally { db.close(); }
}

export function setAccountTier(cookieHeader: string | undefined, userId: string, tier: string) {
  requireSession(cookieHeader, 'admin');
  if (!['free', 'pro', 'elite'].includes(tier)) throw new Error('Select a valid account tier.');
  const db = openAuthDatabase();
  try {
    const result = db.prepare('UPDATE auth_users SET tier = ? WHERE id = ? AND role = \'trader\'').run(tier, userId);
    return Number(result.changes) > 0;
  } finally { db.close(); }
}

export function listAccounts(cookieHeader: string | undefined): AuthUser[] {
  requireSession(cookieHeader, 'admin');
  const db = openAuthDatabase();
  try {
    return db.prepare("SELECT id, name, email, role, tier FROM auth_users WHERE role = 'trader' AND disabled = 0 ORDER BY created_at DESC")
      .all().map((row) => publicUser(row));
  } finally { db.close(); }
}

export async function bootstrapAdminFromEnvironment(): Promise<void> {
  const email = normalizeEmail(process.env.ADMIN_EMAIL || '');
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email && !password) return;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12) {
    throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) to bootstrap the administrator.');
  }
  const db = openAuthDatabase();
  try {
    const existing = db.prepare('SELECT id FROM auth_users WHERE email = ?').get(email);
    if (existing) return;
    const adminId = `adm_${randomBytes(16).toString('hex')}`;
    db.prepare(`INSERT INTO auth_users (id, name, email, password_hash, role, tier, created_at)
      VALUES (?, 'Portal Administrator', ?, ?, 'admin', 'elite', ?)`)
      .run(adminId, email, await hashPassword(password), new Date().toISOString());
  } finally { db.close(); }
}

export { SESSION_MAX_AGE_SECONDS };
