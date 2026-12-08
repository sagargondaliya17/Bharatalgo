import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { makeZip } from './zipArchive';

test('ZIP writer stores UTF-8 archive paths and exact TXT content', () => {
  const content = Buffer.from('CE 24150,2025/01/01,09:15,120.5,125,118,122.5,15000\r\n','utf8');
  const zip = makeZip([{ name:'FY2024-25/EXP_2025-01-30/CE 24150.txt',body:content }]);
  assert.equal(zip.readUInt32LE(0),0x04034b50);
  const nameLength = zip.readUInt16LE(26); const extraLength = zip.readUInt16LE(28);
  const name = zip.subarray(30,30+nameLength).toString('utf8');
  const compressedLength = zip.readUInt32LE(18);
  const compressedStart = 30 + nameLength + extraLength;
  assert.equal(name,'FY2024-25/EXP_2025-01-30/CE 24150.txt');
  assert.deepEqual(inflateRawSync(zip.subarray(compressedStart,compressedStart+compressedLength)),content);
  assert.equal(zip.readUInt32LE(zip.length-22),0x06054b50);
});
