import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { DatabaseSync } from 'node:sqlite';
import { createHistoricalOptionImport, getHistoricalOptionImport, historicalOptionArchiveStatus, readHistoricalOptionRows, storeHistoricalOptionRows } from './historicalOptionArchiveStore';

test('legacy archive storage keeps imported rows and status separated by index', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-option-archive-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const niftyImport = createHistoricalOptionImport('owner', 'nifty.zip', 'zip');
    const bankImport = createHistoricalOptionImport('owner', 'bank.zip', 'zip', 'BANKNIFTY');
    assert.equal(niftyImport.symbol, 'NIFTY');
    assert.equal(bankImport.symbol, 'BANKNIFTY');
    assert.throws(() => createHistoricalOptionImport('owner', 'stock.zip', 'zip', 'RELIANCE'), /Unsupported/);

    storeHistoricalOptionRows([{
      symbol: 'BANKNIFTY', optionType: 'CE', strike: 52500, tradingDate: '2026-01-02', time: '09:15',
      timestamp: Date.parse('2026-01-02T03:45:00Z'), underlyingSpot: 52490, offset: 1,
      open: 120, high: 125, low: 118, close: 123, volume: 500, sourceFile: 'CE 52500.txt',
    }]);

    assert.equal(readHistoricalOptionRows('BANKNIFTY', '2026-01-02', '2026-01-02', [1], ['CE']).length, 1);
    assert.equal(readHistoricalOptionRows('NIFTY', '2026-01-02', '2026-01-02', [1], ['CE']).length, 0);
    assert.equal(historicalOptionArchiveStatus('BANKNIFTY').rows, 1);
    assert.equal(historicalOptionArchiveStatus('BANKNIFTY').latestImport.symbol, 'BANKNIFTY');
    assert.equal(historicalOptionArchiveStatus('NIFTY').rows, 0);
    assert.throws(() => historicalOptionArchiveStatus('RELIANCE'), /Unsupported/);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('adds the index field to existing archive import jobs without changing their NIFTY identity', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-option-archive-migration-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const dataDirectory = path.join(tempDirectory, 'data');
    fs.mkdirSync(dataDirectory, { recursive: true });
    const db = new DatabaseSync(path.join(dataDirectory, 'historical_options.sqlite'));
    db.exec(`CREATE TABLE historical_option_import_jobs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, file_path TEXT NOT NULL, file_name TEXT NOT NULL,
      status TEXT NOT NULL, phase TEXT NOT NULL, progress INTEGER NOT NULL, total INTEGER NOT NULL,
      rows_imported INTEGER NOT NULL, rows_skipped INTEGER NOT NULL, rows_mapped INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, error TEXT
    );
    INSERT INTO historical_option_import_jobs VALUES
      ('imp_old','owner','old.zip','old.zip','complete','Done',1,1,10,0,10,1000,NULL);`);
    db.close();

    const job = getHistoricalOptionImport('imp_old', 'owner');
    assert.equal(job?.status, 'complete');
    assert.equal(job?.symbol, 'NIFTY');
    assert.equal(job?.fileName, 'old.zip');
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
