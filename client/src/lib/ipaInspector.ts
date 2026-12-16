/**
 * Zero-dependency Client-Side IPA Pre-Inspector (`client/src/lib/ipaInspector.ts`)
 *
 * Reads ONLY the ZIP End-of-Central-Directory + Central Directory + `Payload/*.app/Info.plist`
 * using `File.slice()` (never loads a 500MB IPA into iPhone RAM!) and Web Standard
 * `DecompressionStream('deflate-raw')`. Supports BOTH XML plists AND Apple Binary `bplist00`.
 */

import type { ParsedIpaInfo } from '../types/domain';

interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

export async function inspectIpaFile(file: File): Promise<ParsedIpaInfo> {
  const empty: ParsedIpaInfo = {
    displayName: null,
    bundleId: null,
    version: null,
    minOsVersion: null,
    isEncryptedFairPlay: false,
  };

  if (file.size < 22) return empty;

  // 1. Read last up to 65,557 bytes to locate ZIP End-of-Central-Directory (EOCD)
  const tailSize = Math.min(file.size, 65557);
  const tailBuf = await file.slice(file.size - tailSize, file.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return empty;

  const cdSize = tailView.getUint32(eocdOffset + 12, true);
  const cdOffset = tailView.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > file.size || cdSize > 20 * 1024 * 1024) return empty;

  // 2. Scan Central Directory for `Payload/<App>.app/Info.plist` & `SC_Info/`
  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const decoder = new TextDecoder('utf-8');

  let infoPlistEntry: ZipEntryMeta | null = null;
  let hasScInfo = false;
  let pos = 0;

  while (pos + 46 <= cdBuf.byteLength) {
    if (cdView.getUint32(pos, true) !== CD_SIGNATURE) break;
    const compressionMethod = cdView.getUint16(pos + 10, true);
    const compressedSize = cdView.getUint32(pos + 20, true);
    const uncompressedSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const localHeaderOffset = cdView.getUint32(pos + 42, true);

    const nameBytes = new Uint8Array(cdBuf, pos + 46, nameLen);
    const name = decoder.decode(nameBytes);

    if (/^Payload\/[^/]+\.app\/Info\.plist$/i.test(name)) {
      infoPlistEntry = {
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      };
    } else if (/^Payload\/[^/]+\.app\/SC_Info\/.+\.sinf$/i.test(name)) {
      hasScInfo = true;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (!infoPlistEntry || infoPlistEntry.compressedSize > 2 * 1024 * 1024) {
    return { ...empty, isEncryptedFairPlay: hasScInfo };
  }

  // 3. Extract the single Info.plist entry bytes
  const lfhBuf = await file
    .slice(infoPlistEntry.localHeaderOffset, infoPlistEntry.localHeaderOffset + 30)
    .arrayBuffer();
  const lfhView = new DataView(lfhBuf);
  if (lfhView.getUint32(0, true) !== LFH_SIGNATURE) {
    return { ...empty, isEncryptedFairPlay: hasScInfo };
  }

  const lfhNameLen = lfhView.getUint16(26, true);
  const lfhExtraLen = lfhView.getUint16(28, true);
  const dataStart = infoPlistEntry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  const compressedBytes = new Uint8Array(
    await file.slice(dataStart, dataStart + infoPlistEntry.compressedSize).arrayBuffer()
  );

  let plistBytes: Uint8Array;
  if (infoPlistEntry.compressionMethod === 0) {
    plistBytes = compressedBytes;
  } else if (infoPlistEntry.compressionMethod === 8 && typeof DecompressionStream !== 'undefined') {
    plistBytes = await inflateRaw(compressedBytes);
  } else {
    return { ...empty, isEncryptedFairPlay: hasScInfo };
  }

  const parsed = parsePlistBytes(plistBytes);
  return {
    displayName: parsed.CFBundleDisplayName || parsed.CFBundleName || null,
    bundleId: parsed.CFBundleIdentifier || null,
    version: parsed.CFBundleShortVersionString || parsed.CFBundleVersion || null,
    minOsVersion: parsed.MinimumOSVersion || null,
    isEncryptedFairPlay: hasScInfo,
  };
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  void writer.write(copy);
  void writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function parsePlistBytes(bytes: Uint8Array): Record<string, string> {
  // Check Apple Binary Plist magic header `bplist00`
  if (
    bytes.length >= 40 &&
    bytes[0] === 0x62 &&
    bytes[1] === 0x70 &&
    bytes[2] === 0x6c &&
    bytes[3] === 0x69 &&
    bytes[4] === 0x73 &&
    bytes[5] === 0x74
  ) {
    return parseBinaryPlistRootStrings(bytes);
  }

  // XML Plist fallback
  const xml = new TextDecoder('utf-8').decode(bytes);
  const out: Record<string, string> = {};
  const keys = [
    'CFBundleDisplayName',
    'CFBundleName',
    'CFBundleIdentifier',
    'CFBundleShortVersionString',
    'CFBundleVersion',
    'MinimumOSVersion',
  ];
  for (const key of keys) {
    const m = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`));
    if (m) out[key] = m[1].trim();
  }
  return out;
}

/**
 * Compact Apple `bplist00` reader extracting top-level string dictionary entries.
 */
function parseBinaryPlistRootStrings(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trailerOffset = bytes.byteLength - 32;
  const offsetIntSize = view.getUint8(trailerOffset + 6);
  const objectRefSize = view.getUint8(trailerOffset + 7);
  const numObjects = Number(view.getBigUint64(trailerOffset + 8, false));
  const topObject = Number(view.getBigUint64(trailerOffset + 16, false));
  const offsetTableOffset = Number(view.getBigUint64(trailerOffset + 24, false));

  if (
    numObjects <= 0 ||
    numObjects > 200000 ||
    offsetTableOffset >= trailerOffset ||
    offsetIntSize < 1 ||
    offsetIntSize > 8 ||
    objectRefSize < 1 ||
    objectRefSize > 8
  ) {
    return {};
  }

  const readUInt = (offset: number, size: number): number => {
    let val = 0;
    for (let i = 0; i < size; i++) {
      val = val * 256 + view.getUint8(offset + i);
    }
    return val;
  };

  const getObjectOffset = (idx: number): number =>
    readUInt(offsetTableOffset + idx * offsetIntSize, offsetIntSize);

  const readLength = (objOffset: number, lowNibble: number): { len: number; dataOffset: number } => {
    if (lowNibble !== 0x0f) return { len: lowNibble, dataOffset: objOffset + 1 };
    const intMarker = view.getUint8(objOffset + 1);
    const intByteCount = 1 << (intMarker & 0x0f);
    return {
      len: readUInt(objOffset + 2, intByteCount),
      dataOffset: objOffset + 2 + intByteCount,
    };
  };

  const readStringAt = (idx: number): string | null => {
    const off = getObjectOffset(idx);
    if (off >= bytes.byteLength) return null;
    const marker = view.getUint8(off);
    const high = marker >> 4;
    const low = marker & 0x0f;
    if (high === 0x05) {
      // ASCII string
      const { len, dataOffset } = readLength(off, low);
      return new TextDecoder('latin1').decode(bytes.subarray(dataOffset, dataOffset + len));
    }
    if (high === 0x06) {
      // UTF-16BE string
      const { len, dataOffset } = readLength(off, low);
      return new TextDecoder('utf-16be').decode(bytes.subarray(dataOffset, dataOffset + len * 2));
    }
    return null;
  };

  const rootOff = getObjectOffset(topObject);
  if (rootOff >= bytes.byteLength) return {};
  const rootMarker = view.getUint8(rootOff);
  if ((rootMarker >> 4) !== 0x0d) return {}; // Not a dict

  const { len: entryCount, dataOffset } = readLength(rootOff, rootMarker & 0x0f);
  const out: Record<string, string> = {};
  const keysStart = dataOffset;
  const valsStart = dataOffset + entryCount * objectRefSize;

  for (let i = 0; i < entryCount; i++) {
    const kRef = readUInt(keysStart + i * objectRefSize, objectRefSize);
    const vRef = readUInt(valsStart + i * objectRefSize, objectRefSize);
    const k = readStringAt(kRef);
    if (!k) continue;
    const v = readStringAt(vRef);
    if (v !== null) out[k] = v;
  }

  return out;
}
