import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

export type SqliteAvailability = 'available' | 'unavailable';

/** Check an existing SQLite file without creating it or running schema migrations. */
export function checkSqliteDatabaseFile(fileName: string): SqliteAvailability {
  let db: DatabaseSync | undefined;
  try {
    const filePath = getDataFilePath(fileName);
    if (!fs.existsSync(filePath)) return 'unavailable';
    db = new DatabaseSync(filePath);
    db.exec('PRAGMA busy_timeout = 10000;');
    const result = db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    return result?.ok === 1 ? 'available' : 'unavailable';
  } catch {
    return 'unavailable';
  } finally {
    db?.close();
  }
}
