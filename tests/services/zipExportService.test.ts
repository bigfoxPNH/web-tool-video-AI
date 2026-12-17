import { describe, expect, it } from 'vitest';

import {
  buildBatchZipBlob,
  crc32,
  createZipArchive,
  formatBatchZipFileName,
} from '../../src/services/zipExportService';

interface ParsedLocalEntry {
  name: string;
  compressionMethod: number;
  crc32: number;
  size: number;
  payload: Uint8Array;
}

function parseLocalEntries(bytes: Uint8Array): {
  entries: ParsedLocalEntry[];
  eocdEntryCount: number;
  centralDirSigFound: boolean;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries: ParsedLocalEntry[] = [];
  let offset = 0;

  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const compressionMethod = view.getUint16(offset + 8, true);
    const entryCrc = view.getUint32(offset + 14, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    const payload = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.push({
      name,
      compressionMethod,
      crc32: entryCrc,
      size: compressedSize,
      payload,
    });
    offset = dataStart + compressedSize;
  }

  const centralDirSigFound =
    offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x02014b50;

  // Locate End of Central Directory record at the tail (22 bytes, no comment).
  const eocdOffset = bytes.length - 22;
  const eocdSig = view.getUint32(eocdOffset, true);
  expect(eocdSig).toBe(0x06054b50);
  const eocdEntryCount = view.getUint16(eocdOffset + 10, true);

  return { entries, eocdEntryCount, centralDirSigFound };
}

describe('zipExportService (TASK-016)', () => {
  it('computes the standard IEEE 802.3 CRC32 checksum accurately', () => {
    const checkBytes = new TextEncoder().encode('123456789');
    expect(crc32(checkBytes)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
  });

  it('formats batch zip filenames as batch-videos-YYYYMMDD-HHmm.zip', () => {
    const date = new Date(2026, 11, 17, 9, 5); // 2026-12-17 09:05 local
    expect(formatBatchZipFileName(date)).toBe('batch-videos-20261217-0905.zip');
  });

  it('produces a valid PKZIP Store archive with PK\\x03\\x04 headers, multiple videos, and batch-manifest.json', async () => {
    const video1 = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])], {
      type: 'video/webm',
    });
    const video2 = new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])], {
      type: 'video/mp4',
    });
    const manifestJson = JSON.stringify({ contractVersion: '2.0.0', total: 2 });

    const result = await buildBatchZipBlob({
      manifestJson,
      files: [
        { fileName: 'clip_01.webm', blob: video1 },
        { fileName: 'clip_02.mp4', blob: video2 },
      ],
      date: new Date(2026, 4, 3, 14, 30),
    });

    expect(result.fileName).toBe('batch-videos-20260503-1430.zip');
    expect(result.fileCount).toBe(2);
    expect(result.blob.type).toBe('application/zip');

    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    // PK\x03\x04 local file header magic bytes
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const parsed = parseLocalEntries(bytes);
    expect(parsed.centralDirSigFound).toBe(true);
    expect(parsed.eocdEntryCount).toBe(3);
    expect(parsed.entries.map((entry) => entry.name)).toEqual([
      'clip_01.webm',
      'clip_02.mp4',
      'batch-manifest.json',
    ]);

    for (const entry of parsed.entries) {
      expect(entry.compressionMethod).toBe(0); // Store mode
      expect(entry.crc32).toBe(crc32(entry.payload));
    }

    const manifestPayload = new TextDecoder().decode(parsed.entries[2]!.payload);
    expect(JSON.parse(manifestPayload)).toEqual({ contractVersion: '2.0.0', total: 2 });
  });

  it('deduplicates colliding entry names safely', async () => {
    const zip = await createZipArchive([
      { name: 'video.webm', data: 'first' },
      { name: 'video.webm', data: 'second' },
    ]);
    const parsed = parseLocalEntries(new Uint8Array(await zip.arrayBuffer()));
    expect(parsed.entries.map((e) => e.name)).toEqual(['video.webm', 'video_2.webm']);
  });
});
