import { createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';

export type StreamingZipEntry = {
  name: string;
  source: Buffer | string | Readable | AsyncIterable<string | Buffer>;
};

async function assertCompleteZip(outputPath: string, expectedEntries: number): Promise<void> {
  const file = await open(outputPath, 'r');
  try {
    const fileSize = (await file.stat()).size;
    const tailLength = Math.min(fileSize, 22 + 0xffff);
    if (tailLength < 22) throw new Error('ZIP archive is incomplete: end record is missing.');

    const tail = Buffer.alloc(tailLength);
    const tailRead = await file.read(tail, 0, tailLength, fileSize - tailLength);
    if (tailRead.bytesRead !== tailLength) throw new Error('ZIP archive is incomplete: could not read its end record.');

    let endOffset = -1;
    for (let offset = tail.length - 22; offset >= 0; offset--) {
      if (tail.readUInt32LE(offset) !== 0x06054b50) continue;
      const commentLength = tail.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === tail.length) {
        endOffset = fileSize - tailLength + offset;
        break;
      }
    }
    if (endOffset < 0) throw new Error('ZIP archive is incomplete: end-of-central-directory record is missing.');

    const endRecord = Buffer.alloc(22);
    const endRead = await file.read(endRecord, 0, endRecord.length, endOffset);
    if (endRead.bytesRead !== endRecord.length) throw new Error('ZIP archive is incomplete: end record is truncated.');
    if (endRecord.readUInt16LE(4) !== 0 || endRecord.readUInt16LE(6) !== 0) {
      throw new Error('ZIP archive is invalid: multi-disk archives are unsupported.');
    }

    let entryCount = endRecord.readUInt16LE(10);
    if (endRecord.readUInt16LE(8) !== entryCount) throw new Error('ZIP archive is invalid: entry counts differ across disks.');
    let centralSize = endRecord.readUInt32LE(12);
    let centralOffset = endRecord.readUInt32LE(16);
    let centralEnd = endOffset;

    if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      const locatorOffset = endOffset - 20;
      if (locatorOffset < 0) throw new Error('ZIP archive is incomplete: ZIP64 locator is missing.');
      const locator = Buffer.alloc(20);
      const locatorRead = await file.read(locator, 0, locator.length, locatorOffset);
      if (locatorRead.bytesRead !== locator.length || locator.readUInt32LE(0) !== 0x07064b50 || locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) {
        throw new Error('ZIP archive is incomplete: ZIP64 locator is missing or invalid.');
      }
      const zip64OffsetBig = locator.readBigUInt64LE(8);
      if (zip64OffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP archive is invalid: ZIP64 directory offset is too large.');
      const zip64Offset = Number(zip64OffsetBig);
      const zip64Record = Buffer.alloc(56);
      const zip64Read = await file.read(zip64Record, 0, zip64Record.length, zip64Offset);
      if (zip64Read.bytesRead !== zip64Record.length || zip64Record.readUInt32LE(0) !== 0x06064b50 || zip64Record.readBigUInt64LE(4) < 44n) {
        throw new Error('ZIP archive is incomplete: ZIP64 end record is missing or invalid.');
      }
      if (zip64Offset + 12 + Number(zip64Record.readBigUInt64LE(4)) !== locatorOffset) {
        throw new Error('ZIP archive is invalid: ZIP64 end record length does not match its locator.');
      }
      if (zip64Record.readUInt32LE(16) !== 0 || zip64Record.readUInt32LE(20) !== 0) {
        throw new Error('ZIP archive is invalid: multi-disk ZIP64 archives are unsupported.');
      }
      const countBig = zip64Record.readBigUInt64LE(32);
      const countOnDiskBig = zip64Record.readBigUInt64LE(24);
      const sizeBig = zip64Record.readBigUInt64LE(40);
      const offsetBig = zip64Record.readBigUInt64LE(48);
      if (countOnDiskBig !== countBig) throw new Error('ZIP archive is invalid: ZIP64 entry counts differ across disks.');
      if ([countBig, sizeBig, offsetBig].some(value => value > BigInt(Number.MAX_SAFE_INTEGER))) {
        throw new Error('ZIP archive is invalid: ZIP64 directory values are too large.');
      }
      entryCount = Number(countBig);
      centralSize = Number(sizeBig);
      centralOffset = Number(offsetBig);
      centralEnd = zip64Offset;
    }

    if (entryCount !== expectedEntries || centralOffset + centralSize !== centralEnd) {
      throw new Error('ZIP archive is incomplete: central-directory size or entry count does not match.');
    }

    let cursor = centralOffset;
    for (let index = 0; index < entryCount; index++) {
      const header = Buffer.alloc(46);
      const headerRead = await file.read(header, 0, header.length, cursor);
      if (headerRead.bytesRead !== header.length || header.readUInt32LE(0) !== 0x02014b50) {
        throw new Error('ZIP archive is incomplete: a central-directory entry is missing or invalid.');
      }
      cursor += 46 + header.readUInt16LE(28) + header.readUInt16LE(30) + header.readUInt16LE(32);
      if (cursor > centralEnd) throw new Error('ZIP archive is incomplete: central-directory entry exceeds its declared size.');
    }
    if (cursor !== centralEnd) throw new Error('ZIP archive is incomplete: central-directory length does not match its entries.');
  } finally {
    await file.close();
  }
}

export async function writeStreamingZip(outputPath: string, entries: StreamingZipEntry[]): Promise<void> {
  const names = new Set<string>();
  for (const entry of entries) {
    const name = entry.name.replaceAll('\\', '/');
    if (!name || names.has(name)) throw new Error(`ZIP archive has an empty or duplicate entry name: ${name || '(empty)'}`);
    names.add(name);
  }

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const output = createWriteStream(outputPath);
  const writing = pipeline(archive, output);
  // Source streams may fail before archive.finalize() settles. Attach a
  // rejection handler immediately to avoid a transient unhandled rejection;
  // awaiting the original promise below still propagates the failure.
  void writing.catch(() => undefined);
  let rejectSourceFailure!: (error: Error) => void;
  const sourceFailure = new Promise<never>((_, reject) => { rejectSourceFailure = reject; });
  void sourceFailure.catch(() => undefined);
  try {
    for (const entry of entries) {
      const source = Buffer.isBuffer(entry.source) || typeof entry.source === 'string'
        ? entry.source
        : entry.source instanceof Readable ? entry.source : Readable.from(entry.source);
      if(source instanceof Readable){
        // A cancellation check inside an async-generator source becomes a
        // Readable 'error'. Race it against finalization so cancellation both
        // rejects promptly and never becomes an unhandled process-level error.
        source.once('error',(error)=>{
          const failure = error instanceof Error ? error : new Error(String(error));
          rejectSourceFailure(failure);
          archive.abort();
          if (!output.destroyed) output.destroy();
        });
      }
      archive.append(source, { name: entry.name.replaceAll('\\', '/') });
    }
    await Promise.race([
      (async () => { await archive.finalize(); await writing; })(),
      sourceFailure,
    ]);
    await assertCompleteZip(outputPath, entries.length);
  } catch (error) {
    archive.abort();
    output.destroy();
    await writing.catch(() => undefined);
    await rm(outputPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
