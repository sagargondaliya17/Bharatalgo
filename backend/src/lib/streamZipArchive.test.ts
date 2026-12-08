import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import { writeStreamingZip } from './streamZipArchive';

function readZipEntries(zip: Buffer) {
  let end = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 22 - 0xffff); offset--) {
    if (zip.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  assert.notEqual(end, -1, 'ZIP end record exists');
  let count = zip.readUInt16LE(end + 10);
  let centralOffset = zip.readUInt32LE(end + 16);
  if (centralOffset === 0xffffffff) {
    const zip64Locator = end - 20;
    assert.equal(zip.readUInt32LE(zip64Locator), 0x07064b50);
    const zip64End = Number(zip.readBigUInt64LE(zip64Locator + 8));
    count = Number(zip.readBigUInt64LE(zip64End + 32));
    centralOffset = Number(zip.readBigUInt64LE(zip64End + 48));
  }
  const entries = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(centralOffset), 0x02014b50);
    const compressedSize = zip.readUInt32LE(centralOffset + 20);
    const nameLength = zip.readUInt16LE(centralOffset + 28);
    const extraLength = zip.readUInt16LE(centralOffset + 30);
    const commentLength = zip.readUInt16LE(centralOffset + 32);
    const localOffset = zip.readUInt32LE(centralOffset + 42);
    const name = zip.toString('utf8', centralOffset + 46, centralOffset + 46 + nameLength);
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.set(name, inflateRawSync(zip.subarray(dataStart, dataStart + compressedSize)).toString('utf8'));
    centralOffset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test('streamed ZIP writes async sources and keeps nested archive paths readable', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dhan-stream-zip-'));
  const outputPath = path.join(directory, 'archive.zip');
  try {
    async function* rows() { yield 'CE 24150,2025/01/01,09:15,120.5'; yield ',125,118,122.5,15000\r\n'; }
    await writeStreamingZip(outputPath, [
      { name: 'FY2024-25/2025-01-January/EXP_2025-01-30/CE 24150.txt', source: rows() },
      { name: 'metadata.csv', source: 'File,ATMOffset\r\nCE 24150.txt,0\r\n' },
    ]);
    const contents = readZipEntries(await readFile(outputPath));
    assert.equal(contents.get('FY2024-25/2025-01-January/EXP_2025-01-30/CE 24150.txt'),
      'CE 24150,2025/01/01,09:15,120.5,125,118,122.5,15000\r\n');
    assert.equal(contents.get('metadata.csv'), 'File,ATMOffset\r\nCE 24150.txt,0\r\n');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('streamed ZIP propagates a cancelled async source without leaving a partial archive', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dhan-stream-zip-cancel-'));
  const outputPath = path.join(directory, 'cancelled.zip');
  try {
    async function* cancelledRows() {
      yield 'first row\r\n';
      throw new Error('Dhan archive export cancelled.');
    }

    await assert.rejects(
      writeStreamingZip(outputPath, [{ name: 'rows.txt', source: cancelledRows() }]),
      /Dhan archive export cancelled\./,
    );
    await assert.rejects(readFile(outputPath), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
