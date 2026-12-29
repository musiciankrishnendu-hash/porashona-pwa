/**
 * Hardened ZIP Engine v3.2.1 for পড়াশোনা
 * - Enforces entry count limit, archive size limit, and total decompressed byte budget
 * - Validates central directory & local header offsets/bounds, CRC-32 checksums, uncompressed lengths
 * - Rejects duplicate entry names and path traversal (.., absolute paths, backslashes)
 */
import { loadJsZip } from './vendor-loader.js';

const MAX_ARCHIVE_BYTES = 260 * 1024 * 1024;      // 260 MB compressed cap
const MAX_EXPANDED_BYTES = 350 * 1024 * 1024;     // 350 MB expanded cap
const MAX_ENTRIES = 2000;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toUint8(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return new TextEncoder().encode(JSON.stringify(data));
}

function assertSafeEntryPath(name) {
  if (
    !name ||
    typeof name !== 'string' ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    name.split('/').some((seg) => seg === '..')
  ) {
    throw new Error(`Unsafe ZIP entry path rejected: ${name}`);
  }
}

function buildNativeZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = toUint8(entry.data);
    const crc = crc32(dataBytes);

    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lh, 30).set(nameBytes);

    localParts.push(new Uint8Array(lh), dataBytes);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);

    centralParts.push(new Uint8Array(ch));
    offset += 30 + nameBytes.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const p of centralParts) cdSize += p.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: 'application/zip' });
}

async function inflateRawBounded(rawBytes, expectedSize, maxOutputBytes, entryName) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support bounded ZIP decompression. Update Chrome/Edge/Safari before restoring backups.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const reader = new Blob([rawBytes]).stream().pipeThrough(ds).getReader();
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > maxOutputBytes) {
    throw new Error(`ZIP entry \"${entryName}\" declares an invalid expanded size.`);
  }
  const output = new Uint8Array(expectedSize);
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxOutputBytes || total > expectedSize) {
        await reader.cancel('ZIP expansion limit exceeded');
        throw new Error(`ZIP entry \"${entryName}\" exceeds its declared or remaining decompression budget.`);
      }
      output.set(value, total - value.byteLength);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  if (total !== expectedSize) throw new Error(`ZIP entry \"${entryName}\" size does not match its central-directory declaration.`);
  return output;
}

async function readNativeZip(arrayBuffer) {
  if (arrayBuffer.byteLength < 22 || arrayBuffer.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error(`ZIP archive size out of allowed bounds (${Math.round(arrayBuffer.byteLength / 1024)} KB).`);
  }
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder();

  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('Invalid ZIP archive (missing End of Central Directory).');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (totalEntries > MAX_ENTRIES) {
    throw new Error(`ZIP archive exceeds maximum allowed entry count (${MAX_ENTRIES}).`);
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new Error('Invalid ZIP archive: central directory bounds exceed file size.');
  }

  const files = new Map();
  let totalExpanded = 0;
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > eocdPos || view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupt central directory entry.');
    }
    const flags = view.getUint16(ptr + 8, true);
    const method = view.getUint16(ptr + 10, true);
    const expectedCrc = view.getUint32(ptr + 16, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);

    if (flags & 0x0001) throw new Error('Encrypted ZIP entries are not supported.');
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('ZIP64 archives are not supported by the safe restore reader.');
    }
    if (ptr + 46 + nameLen + extraLen + commentLen > eocdPos) {
      throw new Error('Invalid ZIP archive: central directory entry overflows archive.');
    }
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    assertSafeEntryPath(name);
    if (files.has(name)) throw new Error(`Invalid ZIP archive: duplicate entry "${name}".`);

    totalExpanded += uncompSize;
    if (totalExpanded > MAX_EXPANDED_BYTES) {
      throw new Error('ZIP archive exceeds maximum allowed uncompressed size (350 MB).');
    }

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: corrupt local file header for "${name}".`);
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + lNameLen));
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if ((localFlags & 0x0001) || localMethod !== method || localName !== name) {
      throw new Error(`ZIP local/central header mismatch for "${name}".`);
    }
    if (dataStart + compSize > cdOffset) {
      throw new Error(`Invalid ZIP archive: entry data out of bounds for "${name}".`);
    }
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let outBytes;
    if (method === 0) {
      outBytes = new Uint8Array(rawSlice);
    } else if (method === 8) {
      outBytes = await inflateRawBounded(rawSlice, uncompSize, MAX_EXPANDED_BYTES - (totalExpanded - uncompSize), name);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}".`);
    }

    if (outBytes.length !== uncompSize) {
      throw new Error(`ZIP integrity check failed: size mismatch for "${name}".`);
    }
    if (crc32(outBytes) !== expectedCrc) {
      throw new Error(`ZIP integrity check failed: CRC-32 mismatch for "${name}".`);
    }

    files.set(name, outBytes);
  }
  if (ptr !== cdOffset + cdSize) throw new Error('Invalid ZIP archive: central directory size mismatch.');
  return files;
}

export async function createZipArchive(entries) {
  const JSZip = await loadJsZip();
  if (JSZip) {
    const zip = new JSZip();
    for (const e of entries) zip.file(e.name, toUint8(e.data));
    return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
  return buildNativeZip(entries);
}

export async function extractZipArchive(fileOrBuffer) {
  const buf = fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
  if (buf.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error('Backup ZIP exceeds maximum allowed size (260 MB).');
  }
  // Always use the bounded native reader for restore. JSZip's async extraction
  // allocates the full expanded entry before an application-level size check.
  return await readNativeZip(buf);
}
