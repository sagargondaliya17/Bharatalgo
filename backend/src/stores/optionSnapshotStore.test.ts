import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import test from 'node:test';
import { getOptionSnapshotCollectorConfig, optionSnapshotStatus, readOptionSnapshots, saveOptionSnapshot, saveOptionSnapshotCollectorConfig, OptionSnapshotRow } from './optionSnapshotStore.ts';

test('stores and retrieves an index option-chain snapshot within India-local date bounds', () => {
  const originalCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-option-snapshots-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDir);
  try {
    process.chdir(tempDir);
    const row: OptionSnapshotRow = {
      capturedAt: '2026-11-18T04:30:00.000Z', symbol: 'NIFTY', expiry: '2026-11-26',
      underlyingPrice: 26000, strike: 26000, offset: 0, optionType: 'CE', securityId: '123',
      lastPrice: 100, bid: 99, ask: 101, volume: 1234, openInterest: 4567,
      impliedVolatility: 12, delta: 0.5, gamma: 0.01, theta: -2, vega: 3,
    };
    assert.equal(saveOptionSnapshot([row, { ...row, strike: 27500, offset: 30 }, { ...row, strike: 27550, offset: 31 }]), 3);
    const rows = readOptionSnapshots('NIFTY', '2026-11-18', '2026-11-18');
    assert.equal(rows.length, 3);
    assert.equal(rows[0].strike, 26000);
    assert.equal(rows[0].offset, 0);
    assert.deepEqual(readOptionSnapshots('NIFTY', '2026-11-18', '2026-11-18', [30], ['CE']).map(item => item.offset), [30]);
    assert.equal(optionSnapshotStatus('NIFTY').captures, 1);
    saveOptionSnapshotCollectorConfig({ symbol: 'NIFTY', expiry: '2026-11-26', intervalMinutes: 5, running: true, offsetBelow: 30, offsetAbove: 40 });
    assert.deepEqual(getOptionSnapshotCollectorConfig(), { symbol: 'NIFTY', expiry: '2026-11-26', intervalMinutes: 5, running: true, offsetBelow: 30, offsetAbove: 40 });
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
