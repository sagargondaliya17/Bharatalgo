import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isolateTestDataDirectory } from './testDataDirectory';
import { checkSqliteDatabaseFile } from './sqliteHealth';

test('SQLite health checks report missing, readable, and corrupt files without creating a missing database', () => {
  const originalCwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-health-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  try {
    process.chdir(temp);
    assert.equal(checkSqliteDatabaseFile('missing.sqlite'), 'unavailable');
    assert.equal(fs.existsSync(path.join(temp, 'data', 'missing.sqlite')), false);

    const healthyPath = path.join(temp, 'data', 'healthy.sqlite');
    const db = new DatabaseSync(healthyPath);
    db.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY);');
    db.close();
    assert.equal(checkSqliteDatabaseFile('healthy.sqlite'), 'available');

    fs.writeFileSync(path.join(temp, 'data', 'corrupt.sqlite'), 'not a SQLite database');
    assert.equal(checkSqliteDatabaseFile('corrupt.sqlite'), 'unavailable');
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(temp, { recursive:true, force:true });
  }
});
