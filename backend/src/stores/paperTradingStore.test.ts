import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { getPaperTradingState, listPaperTradingStates, readPaperRuntimeCandles, savePaperRuntimeCandle, savePaperTradingState, savePaperTradingStateAndHalt, setPaperEngineHalted } from './paperTradingStore';

test('paper state is durable across opens and isolated by authenticated owner ID', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-paper-state-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const a = savePaperTradingState('usr_a', [], []);
    const b = savePaperTradingState('usr_b', [], []);
    assert.deepEqual(getPaperTradingState('usr_a')?.bots, a.bots);
    assert.deepEqual(getPaperTradingState('usr_b')?.tradeHistory, b.tradeHistory);
    assert.notEqual(getPaperTradingState('usr_a')?.updatedAt, undefined);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, false);
    assert.throws(() => getPaperTradingState('usr_a OR 1=1'), /valid authenticated owner ID/);
    setPaperEngineHalted('usr_a', true);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, true);
    assert.equal(listPaperTradingStates().find((item) => item.userId === 'usr_a')?.state.engineHalted, true);
    savePaperTradingState('usr_a', [], []);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, true);
    setPaperEngineHalted('usr_a', false);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, false);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('sampled paper candles persist separately with explicit source and symbol isolation', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-paper-candles-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const candle = { time: '2026-01-05 09:15', timestamp: Date.UTC(2026, 0, 5, 3, 45), open: 100, high: 101, low: 99, close: 100.5, volume: 0 };
    savePaperRuntimeCandle('reliance', candle);
    savePaperRuntimeCandle('RELIANCE', { ...candle, close: 100.75 });
    assert.deepEqual(readPaperRuntimeCandles('RELIANCE').map((item) => ({ ...item })), [{ ...candle, symbol: 'RELIANCE', close: 100.75, source: 'dhan-live-quote-sample' }]);
    assert.deepEqual(readPaperRuntimeCandles('TCS'), []);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('paper state writes wait for a concurrent SQLite writer instead of failing with database locked', async () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-paper-lock-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  let worker: Worker | undefined;
  try {
    process.chdir(tempDirectory);
    savePaperTradingState('usr_a', [], []);
    const workerSource = `
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(workerData.databasePath);
      db.exec('BEGIN IMMEDIATE;');
      parentPort.postMessage('locked');
      setTimeout(() => { db.exec('COMMIT;'); db.close(); parentPort.postMessage('released'); }, 300);
    `;
    worker = new Worker(workerSource, { eval: true, workerData: { databasePath: path.join(tempDirectory, 'data', 'paper_trading.sqlite') } });
    await new Promise<void>((resolve, reject) => {
      worker!.once('message', (message) => message === 'locked' ? resolve() : reject(new Error('writer lock was not acquired')));
      worker!.once('error', reject);
    });
    const startedAt = Date.now();
    const saved = savePaperTradingState('usr_a', [{ id: 'bot-after-lock' } as any], []);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(saved.bots[0].id, 'bot-after-lock');
    assert.ok(elapsedMs >= 200, `expected the second writer to wait for the first; waited ${elapsedMs}ms`);
    assert.equal(getPaperTradingState('usr_a')?.bots[0].id, 'bot-after-lock');
  } finally {
    if (worker) await worker.terminate();
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('paper kill-switch state and engine halt persist atomically', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-paper-halt-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const original = { id: 'before' } as any;
    savePaperTradingState('usr_a', [original], []);
    const bot = { id: 'stopped', status: 'stopped' } as any;
    const db = new DatabaseSync(path.join(tempDirectory, 'data', 'paper_trading.sqlite'));
    db.exec(`CREATE TRIGGER reject_paper_halt BEFORE INSERT ON paper_runtime_control
      BEGIN SELECT RAISE(ABORT, 'forced halt write failure'); END;`);
    db.close();
    assert.throws(() => savePaperTradingStateAndHalt('usr_a', [bot], []), /forced halt write failure/);
    assert.deepEqual(getPaperTradingState('usr_a')?.bots, [original]);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, false);

    const cleanDb = new DatabaseSync(path.join(tempDirectory, 'data', 'paper_trading.sqlite'));
    cleanDb.exec('DROP TRIGGER reject_paper_halt;');
    cleanDb.close();
    const saved = savePaperTradingStateAndHalt('usr_a', [bot], []);
    assert.deepEqual(saved, { bots: [bot], tradeHistory: [], updatedAt: saved.updatedAt, engineHalted: true });
    assert.deepEqual(getPaperTradingState('usr_a')?.bots, [bot]);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, true);

    const circular: any = { id: 'invalid' };
    circular.self = circular;
    assert.throws(() => savePaperTradingStateAndHalt('usr_a', [circular], []), /circular/i);
    assert.deepEqual(getPaperTradingState('usr_a')?.bots, [bot]);
    assert.equal(getPaperTradingState('usr_a')?.engineHalted, true);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
