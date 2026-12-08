import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isolateTestDataDirectory } from './testDataDirectory';
import { getFnoDailyApiUsage, readFnoOptionSeries, reserveFnoDailyApiRequest, writeFnoOptionSeriesSegments } from './fnoTimeSeriesStore';
import { getFyersExpiredFnoQuotaStatus, reserveFyersExpiredHistoryQuotaRequest } from './fyersService';

test('daily FYERS expired-history quota is persisted, enforced, and resets by IST date', () => {
  const priorCwd = process.cwd();
  const previousLimit = process.env.FYERS_EXPIRED_FNO_DAILY_LIMIT;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fyers-daily-quota-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  process.chdir(temp);
  process.env.FYERS_EXPIRED_FNO_DAILY_LIMIT = '2';
  try {
    assert.deepEqual(reserveFnoDailyApiRequest('fyers-expired-fno-intraday', '2026-11-19', 2),
      { allowed:true,used:1,remaining:1 });
    assert.deepEqual(reserveFnoDailyApiRequest('fyers-expired-fno-intraday', '2026-11-19', 2),
      { allowed:true,used:2,remaining:0 });
    assert.deepEqual(reserveFnoDailyApiRequest('fyers-expired-fno-intraday', '2026-11-19', 2),
      { allowed:false,used:2,remaining:0 });
    assert.equal(getFnoDailyApiUsage('fyers-expired-fno-intraday', '2026-11-19'), 2);
    assert.equal(reserveFnoDailyApiRequest('fyers-expired-fno-intraday', '2026-11-20', 2).used, 1);
    const status = getFyersExpiredFnoQuotaStatus(Date.parse('2026-11-19T12:00:00Z'));
    assert.equal(status.limit, 2);
    assert.equal(status.used, 2);
    assert.equal(status.remaining, 0);
    assert.equal(status.usageDate, '2026-11-19');
    const nextDateAtNoonIst=Date.parse('2026-11-21T06:30:00Z');
    assert.deepEqual(reserveFyersExpiredHistoryQuotaRequest(nextDateAtNoonIst),{allowed:true,used:1,remaining:1});
    assert.deepEqual(reserveFyersExpiredHistoryQuotaRequest(nextDateAtNoonIst),{allowed:true,used:2,remaining:0});
    assert.throws(()=>reserveFyersExpiredHistoryQuotaRequest(nextDateAtNoonIst),/daily request limit reached \(2\/2\); resume after/);
  } finally {
    restoreDataDirectory();
    process.chdir(priorCwd);
    fs.rmSync(temp, { recursive:true, force:true });
    if (previousLimit == null) delete process.env.FYERS_EXPIRED_FNO_DAILY_LIMIT;
    else process.env.FYERS_EXPIRED_FNO_DAILY_LIMIT = previousLimit;
  }
});

test('market-series writes wait for a writer in another process and retain the committed candles', async () => {
  const originalCwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fno-market-lock-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  let lockProcess: ReturnType<typeof spawn> | undefined;
  let lockAcquired = false;
  try {
    process.chdir(temp);
    const existing = { time:'2026-01-05 09:15', timestamp:Date.parse('2026-01-05T03:45:00Z'), open:100, high:101, low:99, close:100.5, volume:10 };
    writeFnoOptionSeriesSegments('TEST:LOCK', '1m', [{ rangeFrom:'2026-01-05', rangeTo:'2026-01-05', candles:[existing] }]);
    const databasePath = path.join(temp, 'data', 'fno_market.sqlite');
    const lockScript = [
      "const { DatabaseSync } = require('node:sqlite');",
      'const db = new DatabaseSync(process.argv[1]);',
      "db.exec('BEGIN IMMEDIATE;');",
      "process.stdout.write('locked\\n');",
      "setTimeout(() => { db.exec('COMMIT;'); db.close(); }, 300);",
    ].join(' ');
    lockProcess = spawn(process.execPath, ['-e', lockScript, databasePath], { stdio:['ignore','pipe','inherit'] });
    await new Promise<void>((resolve, reject) => {
      let output = '';
      lockProcess!.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('locked')) resolve();
      });
      lockProcess!.once('error', reject);
      lockProcess!.once('exit', (code) => code === 0 ? undefined : reject(new Error(`SQLite lock process exited with ${code}`)));
    });
    lockAcquired = true;

    const next = { ...existing, time:'2026-01-05 09:16', timestamp:existing.timestamp + 60_000, close:100.75 };
    const startedAt = Date.now();
    writeFnoOptionSeriesSegments('TEST:LOCK', '1m', [{ rangeFrom:'2026-01-05', rangeTo:'2026-01-05', candles:[next] }]);
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs >= 200, `expected the SQLite writer to wait for the process lock; waited ${elapsedMs}ms`);
    assert.deepEqual(readFnoOptionSeries('TEST:LOCK', '1m', '2026-01-05', '2026-01-05').candles.map((candle) => candle.timestamp),
      [existing.timestamp, next.timestamp]);
  } finally {
    if (lockProcess) {
      if (!lockAcquired && lockProcess.exitCode === null) lockProcess.kill();
      if (lockProcess.exitCode === null) await new Promise<void>((resolve) => lockProcess!.once('exit', () => resolve()));
    }
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(temp, { recursive:true, force:true });
  }
});
