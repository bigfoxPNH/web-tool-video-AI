/**
 * TASK-016: Pure TypeScript PKZIP Exporter (Store Mode / Method 0 + IEEE CRC32).
 *
 * Bundles completed batch video Blobs + `batch-manifest.json` into a single
 * standard `.zip` archive (`batch-videos-YYYYMMDD-HHmm.zip`) with zero external
 * dependencies and zero recompression overhead (videos are already compressed).
 *
 * Pure TypeScript service: no React, no Ant Design.
 */

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const UTF8_GENERAL_PURPOSE_FLAG = 0x0800;
const VERSION_NEEDED_TO_EXTRACT = 20;
const VERSION_MADE_BY = 20;
const COMPRESSION_METHOD_STORE = 0;

// Precomputed standard IEEE 802.3 CRC32 lookup table (polynomial 0xEDB88320).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

/** Computes standard unsigned 32-bit IEEE CRC32 checksum. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | Blob | string;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function sanitizeZipEntryName(rawName: string): string {
  return rawName
    .replace(/\\/gu, '/')
    .replace(/^\/+/u, '')
    .replace(/\.\.\//gu, '')
    .trim();
}

function deduplicateName(name: string, used: Set<string>): string {
  const clean = sanitizeZipEntryName(name) || 'file.bin';
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  const dotIdx = clean.lastIndexOf('.');
  const base = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
  const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';
  let counter = 2;
  while (used.has(`${base}_${counter}${ext}`)) {
    counter += 1;
  }
  const candidate = `${base}_${counter}${ext}`;
  used.add(candidate);
  return candidate;
}

async function resolveEntryBytes(data: Uint8Array | Blob | string): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  const buffer = await data.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Formats the canonical batch ZIP filename: `batch-videos-YYYYMMDD-HHmm.zip`.
 */
export function formatBatchZipFileName(date: Date = new Date()): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  return `batch-videos-${yyyy}${mm}${dd}-${hh}${min}.zip`;
}

/**
 * Creates a standard PKZIP archive (Store mode / method 0 + CRC32) from arbitrary
 * byte/Blob/string entries and returns a downloadable `Blob` (`application/zip`).
 */
export async function createZipArchive(
  entries: readonly ZipEntryInput[],
  options: { date?: Date } = {},
): Promise<Blob> {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosDateTime(options.date ?? new Date());
  const usedNames = new Set<string>();

  const localParts: Uint8Array<ArrayBuffer>[] = [];
  const centralParts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let centralDirSize = 0;

  for (const entry of entries) {
    const fileName = deduplicateName(entry.name, usedNames);
    const nameBytes = encoder.encode(fileName);
    const payload = await resolveEntryBytes(entry.data);
    const checksum = crc32(payload);
    const size = payload.byteLength;

    // 1. Local File Header (30 bytes + filename)
    const localHeader = new ArrayBuffer(30 + nameBytes.byteLength);
    const localView = new DataView(localHeader);
    localView.setUint32(0, LOCAL_FILE_HEADER_SIG, true);
    localView.setUint16(4, VERSION_NEEDED_TO_EXTRACT, true);
    localView.setUint16(6, UTF8_GENERAL_PURPOSE_FLAG, true);
    localView.setUint16(8, COMPRESSION_METHOD_STORE, true);
    localView.setUint16(10, dosTime, true);
    localView.setUint16(12, dosDate, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, size, true);
    localView.setUint32(22, size, true);
    localView.setUint16(26, nameBytes.byteLength, true);
    localView.setUint16(28, 0, true); // extra field length
    new Uint8Array(localHeader, 30).set(nameBytes);

    // 2. Central Directory File Header (46 bytes + filename)
    const centralHeader = new ArrayBuffer(46 + nameBytes.byteLength);
    const centralView = new DataView(centralHeader);
    centralView.setUint32(0, CENTRAL_DIR_HEADER_SIG, true);
    centralView.setUint16(4, VERSION_MADE_BY, true);
    centralView.setUint16(6, VERSION_NEEDED_TO_EXTRACT, true);
    centralView.setUint16(8, UTF8_GENERAL_PURPOSE_FLAG, true);
    centralView.setUint16(10, COMPRESSION_METHOD_STORE, true);
    centralView.setUint16(12, dosTime, true);
    centralView.setUint16(14, dosDate, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, size, true);
    centralView.setUint32(24, size, true);
    centralView.setUint16(28, nameBytes.byteLength, true);
    centralView.setUint16(30, 0, true); // extra field length
    centralView.setUint16(32, 0, true); // file comment length
    centralView.setUint16(34, 0, true); // disk number start
    centralView.setUint16(36, 0, true); // internal file attributes
    centralView.setUint32(38, 0, true); // external file attributes
    centralView.setUint32(42, offset, true); // relative offset of local header
    new Uint8Array(centralHeader, 46).set(nameBytes);

    const payloadCopy = new Uint8Array(new ArrayBuffer(size));
    payloadCopy.set(payload);

    localParts.push(new Uint8Array(localHeader), payloadCopy);
    centralParts.push(new Uint8Array(centralHeader));

    offset += localHeader.byteLength + size;
    centralDirSize += centralHeader.byteLength;
  }

  // 3. End of Central Directory Record (22 bytes)
  const eocd = new ArrayBuffer(22);
  const eocdView = new DataView(eocd);
  eocdView.setUint32(0, END_OF_CENTRAL_DIR_SIG, true);
  eocdView.setUint16(4, 0, true); // disk number
  eocdView.setUint16(6, 0, true); // disk where central dir starts
  eocdView.setUint16(8, entries.length, true); // entries on this disk
  eocdView.setUint16(10, entries.length, true); // total entries
  eocdView.setUint32(12, centralDirSize, true);
  eocdView.setUint32(16, offset, true); // offset of start of central directory
  eocdView.setUint16(20, 0, true); // comment length

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
    type: 'application/zip',
  });
}

/**
 * Bundles all completed video Blobs plus `batch-manifest.json` into one `.zip` archive.
 */
export async function buildBatchZipBlob(params: {
  manifestJson: string;
  files: ReadonlyArray<{ fileName: string; blob: Blob }>;
  date?: Date;
}): Promise<{ blob: Blob; fileName: string; fileCount: number }> {
  const entries: ZipEntryInput[] = [
    ...params.files.map((item) => ({ name: item.fileName, data: item.blob })),
    { name: 'batch-manifest.json', data: params.manifestJson },
  ];
  const blob = await createZipArchive(entries, { date: params.date });
  return {
    blob,
    fileName: formatBatchZipFileName(params.date),
    fileCount: params.files.length,
  };
}
