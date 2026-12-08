import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { inflateRawSync } from 'node:zlib';
import { STRIKE_STEPS } from './calculations';
import { DHAN_INDEX_OPTION_SYMBOLS } from './dhanOptionFeasibility';
import { getDataFilePath } from './dataDirectory';
import {
  getHistoricalOptionImport,
  HistoricalOptionRow,
  listRecoverableHistoricalOptionImports,
  storeHistoricalOptionRows,
  updateHistoricalOptionImport,
} from './historicalOptionArchiveStore';

type ZipEntry = { name: string; body: Buffer };
type ParsedTextRow = { optionType: 'CE' | 'PE'; strike: number; tradingDate: string; time: string; open: number; high: number; low: number; close: number; volume: number };

function zipEntries(buffer: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { end = i; break; }
  }
  if (end < 0) throw new Error('The ZIP archive is missing its directory record.');
  const entryCount = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  let cursor = buffer.readUInt32LE(end + 16);
  if (entryCount === 0xffff || directorySize === 0xffffffff || cursor === 0xffffffff || cursor + directorySize > buffer.length) {
    throw new Error('ZIP64 archives are not supported yet.');
  }
  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('The ZIP archive has an invalid directory entry.');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    if ((flags & 1) !== 0) throw new Error('Password-protected ZIP archives are not supported.');
    if (uncompressedSize > 80 * 1024 * 1024) throw new Error(`ZIP entry ${name} is too large to import safely.`);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > 100 * 1024 * 1024) throw new Error('A ZIP archive may not expand beyond 100 MB per nesting level.');
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP entry ${name} has an invalid data record.`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error(`ZIP entry ${name} is truncated.`);
    const compressed = buffer.subarray(dataStart, dataEnd);
    const body = method === 0 ? Buffer.from(compressed) : method === 8 ? inflateRawSync(compressed, { maxOutputLength: 80 * 1024 * 1024 }) : null;
    if (!body) throw new Error(`ZIP compression method ${method} is not supported.`);
    if (body.length !== uncompressedSize) throw new Error(`ZIP entry ${name} failed its size check.`);
    entries.push({ name, body });
  }
  return entries;
}

function eachTextLine(body: Buffer, visit: (line: string) => void) {
  const text = body.toString('utf8');
  const expression = /[^\r\n]+/g;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(text))) visit(match[0]);
}

export function parseHistoricalOptionTextLine(line: string): ParsedTextRow | null {
  const match = /^\s*(CE|PE)\s+(\d+)\s*,\s*(\d{4})\/(\d{2})\/(\d{2})\s*,\s*(\d{2}:\d{2})\s*,\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*$/i.exec(line);
  if (!match) return null;
  const [, rawType, rawStrike, year, month, day, time, ...numbers] = match;
  const tradingDate = `${year}-${month}-${day}`;
  const dateValue = Date.parse(`${tradingDate}T${time}:00+05:30`);
  const [open, high, low, close, volume] = numbers.map(Number);
  if (!Number.isFinite(dateValue) || new Date(dateValue).toISOString().slice(0, 10) !== tradingDate ||
      ![open, high, low, close, volume].every(Number.isFinite) || volume < 0) return null;
  return { optionType: rawType.toUpperCase() as 'CE' | 'PE', strike: Number(rawStrike), tradingDate, time, open, high, low, close, volume };
}

async function visitTextFiles(buffer: Buffer, fileName: string, visit: (name: string, body: Buffer) => Promise<void>) {
  if (fileName.toLowerCase().endsWith('.txt')) { await visit(path.basename(fileName), buffer); return; }
  const outer = zipEntries(buffer);
  const supportedOuter = outer.filter(entry => entry.name.toLowerCase().endsWith('.txt') || entry.name.toLowerCase().endsWith('.zip'));
  if (!supportedOuter.length) throw new Error('The ZIP file contains no .txt option history files.');
  for (const entry of supportedOuter) {
    if (entry.name.toLowerCase().endsWith('.txt')) await visit(entry.name, entry.body);
    else {
      for (const nested of zipEntries(entry.body)) {
        if (nested.name.toLowerCase().endsWith('.txt')) await visit(`${path.basename(entry.name)}/${nested.name}`, nested.body);
      }
    }
  }
}

function contractFromFilename(fileName: string): { optionType: 'CE' | 'PE'; strike: number } | null {
  const match = /(?:^|[\\/])(CE|PE)\s*(\d+)\.txt$/i.exec(fileName);
  return match ? { optionType: match[1].toUpperCase() as 'CE' | 'PE', strike: Number(match[2]) } : null;
}

async function scanArchiveDates(buffer: Buffer, fileName: string) {
  let first = '9999-12-31'; let last = '0000-01-01'; let textFiles = 0;
  await visitTextFiles(buffer, fileName, async (_name, body) => {
    textFiles++;
    eachTextLine(body, line => {
      const row = parseHistoricalOptionTextLine(line);
      if (!row) return;
      if (row.tradingDate < first) first = row.tradingDate;
      if (row.tradingDate > last) last = row.tradingDate;
    });
  });
  if (first === '9999-12-31') throw new Error('No valid CE/PE OHLCV rows were found. Expected lines like “CE 8700,2017/03/14,09:15,open,high,low,close,volume”.');
  return { first, last, textFiles };
}

export async function loadUnderlyingSpotMap(from: string, to: string, symbol = 'NIFTY'): Promise<Map<string, number>> {
  const normalizedSymbol = symbol.trim().toUpperCase();
  if (!(DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(normalizedSymbol)) throw new Error('Unsupported historical index option symbol.');
  const filePath = getDataFilePath('market_cache', `${normalizedSymbol}_1m.json`);
  if (!fs.existsSync(filePath)) throw new Error(`Import requires cached ${normalizedSymbol} 1-minute spot history to calculate historical ATM offsets.`);
  const lines = readline.createInterface({ input: fs.createReadStream(filePath, { encoding: 'utf8' }), crlfDelay: Infinity });
  const spots = new Map<string, number>();
  let insideCandles = false;
  let objectLines: string[] | null = null;
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!insideCandles) { if (trimmed.startsWith('"candles"')) insideCandles = true; continue; }
    if (!objectLines) {
      if (trimmed.startsWith(']')) break;
      if (trimmed === '{') objectLines = ['{'];
      continue;
    }
    objectLines.push(trimmed.startsWith('}') ? trimmed.replace(/,$/, '') : line);
    if (!trimmed.startsWith('}')) continue;
    try {
      const candle = JSON.parse(objectLines.join('\n')) as { time?: string; close?: number };
      if (candle.time && candle.time.slice(0, 10) >= from && candle.time.slice(0, 10) <= to && Number.isFinite(candle.close)) spots.set(candle.time, candle.close!);
    } catch { /* ignore malformed cache entries */ }
    objectLines = null;
  }
  lines.close();
  if (!spots.size) throw new Error(`No cached ${normalizedSymbol} 1-minute spot bars overlap the archive range ${from} to ${to}.`);
  return spots;
}

export function nearestIndexAtm(spot: number, symbol: string) {
  const normalizedSymbol = symbol.trim().toUpperCase();
  const step = STRIKE_STEPS[normalizedSymbol];
  if (!(DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(normalizedSymbol) || !Number.isFinite(step) || step <= 0) {
    throw new Error(`No supported strike interval is configured for ${normalizedSymbol || 'the selected index'}.`);
  }
  return Math.floor(spot / step + 0.5) * step;
}

/** Kept for existing integrations and tests that explicitly map NIFTY rows. */
export function nearestNiftyAtm(spot: number) { return nearestIndexAtm(spot, 'NIFTY'); }

const activeImports = new Set<string>();
export async function runHistoricalOptionImport(id: string, ownerId: string) {
  let job = getHistoricalOptionImport(id, ownerId);
  if (!job || activeImports.has(id) || job.status === 'complete' || job.status === 'failed') return;
  activeImports.add(id);
  try {
    const symbol = job.symbol.trim().toUpperCase();
    const strikeStep = STRIKE_STEPS[symbol];
    if (!(DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(symbol) || !Number.isFinite(strikeStep) || strikeStep <= 0) {
      throw new Error(`Historical option import does not support ${symbol || 'the selected index'}.`);
    }
    if (!fs.existsSync(job.filePath)) throw new Error('Uploaded source file is missing; upload it again to restart the import.');
    const source = fs.readFileSync(job.filePath);
    updateHistoricalOptionImport(id, ownerId, { status: 'running', phase: `Checking option rows and matching ${symbol} spot history`, updatedAt: Date.now(), progress: 0, total: 0, error: null });
    const coverage = await scanArchiveDates(source, job.fileName);
    updateHistoricalOptionImport(id, ownerId, { phase: `Loading matching ${symbol} 1-minute spot bars`, total: coverage.textFiles, updatedAt: Date.now() });
    const spots = await loadUnderlyingSpotMap(coverage.first, coverage.last, symbol);
    let progress = 0; let imported = 0; let mapped = 0; let skipped = 0;
    await visitTextFiles(source, job.fileName, async (name, body) => {
      const expectedContract = contractFromFilename(name);
      const batch: HistoricalOptionRow[] = [];
      let importedForFile = 0;
      let pendingSkipped = 0;
      eachTextLine(body, line => {
        const row = parseHistoricalOptionTextLine(line);
        if (!line.trim()) return;
        if (!row || (expectedContract && (row.optionType !== expectedContract.optionType || row.strike !== expectedContract.strike))) { pendingSkipped++; return; }
        const spot = spots.get(`${row.tradingDate} ${row.time}`);
        const offset = spot == null ? null : (row.strike - nearestIndexAtm(spot, symbol)) / strikeStep;
        if (offset != null && !Number.isInteger(offset)) { pendingSkipped++; return; }
        batch.push({ symbol, optionType: row.optionType, strike: row.strike, tradingDate: row.tradingDate,
          time: row.time, timestamp: Date.parse(`${row.tradingDate}T${row.time}:00+05:30`), underlyingSpot: spot ?? null,
          offset, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume, sourceFile: name });
        importedForFile++;
        if (offset != null) mapped++;
        if (batch.length === 5000) { storeHistoricalOptionRows(batch.splice(0, batch.length)); }
      });
      if (batch.length) storeHistoricalOptionRows(batch);
      imported += importedForFile;
      skipped += pendingSkipped;
      progress++;
      updateHistoricalOptionImport(id, ownerId, { phase: `Imported ${name}`, progress, total: coverage.textFiles, rowsImported: imported, rowsSkipped: skipped, rowsMapped: mapped, updatedAt: Date.now() });
      if (progress % 5 === 0) await new Promise(resolve => setImmediate(resolve));
    });
    if (!imported) throw new Error('No valid archived option rows were found.');
    updateHistoricalOptionImport(id, ownerId, { status: 'complete', phase: `${mapped.toLocaleString()} rows mapped to ATM offsets`, progress: coverage.textFiles, total: coverage.textFiles, rowsImported: imported, rowsSkipped: skipped, rowsMapped: mapped, updatedAt: Date.now(), error: null });
  } catch (error) {
    updateHistoricalOptionImport(id, ownerId, { status: 'failed', phase: 'Import failed', updatedAt: Date.now(), error: error instanceof Error ? error.message : 'Historical option import failed.' });
  } finally { activeImports.delete(id); }
}

export function resumeHistoricalOptionImports() {
  for (const job of listRecoverableHistoricalOptionImports()) {
    setTimeout(() => { void runHistoricalOptionImport(job.id, job.ownerId); }, 0).unref();
  }
}
