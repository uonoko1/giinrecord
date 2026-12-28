import { inflateRawSync } from "node:zlib";

// 日本郵便の ken_all.zip（KEN_ALL.CSV 1 本、deflate）を展開するためだけの読み出し。
// Node には unzip が無く、依存を増やさないために central directory を末尾から読む。
const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const MAX_ZIP_COMMENT = 0xffff;
const CENTRAL_SIGNATURE = 0x02014b50;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_SIZE = 30;
const STORED = 0;
const DEFLATE = 8;

type CentralEntry = { name: string; method: number; compressedSize: number; localOffset: number };

/** 対応するのは圧縮方式 0（無圧縮）と 8（deflate）だけ。それ以外・壊れたファイルは失敗する。 */
export function unzipEntry(zip: Buffer, entryName: string): Buffer {
  const eocd = findEocd(zip);
  const entryCount = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < entryCount; i++) {
    if (zip.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new Error(`zip: bad central directory entry at ${offset}`);
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + CENTRAL_HEADER_SIZE, offset + CENTRAL_HEADER_SIZE + nameLen);
    names.push(name);
    if (name === entryName) return readEntryData(zip, { name, method, compressedSize, localOffset });
    offset += CENTRAL_HEADER_SIZE + nameLen + extraLen + commentLen;
  }
  throw new Error(`zip: entry ${entryName} not found (entries: ${names.join(", ")})`);
}

function readEntryData(zip: Buffer, entry: CentralEntry): Buffer {
  const { name, method, compressedSize, localOffset } = entry;
  if (zip.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw new Error(`zip: bad local header for ${name}`);
  // ローカルヘッダの名前長・extra 長は central directory と一致するとは限らないので、ここで読み直す。
  const start = localOffset + LOCAL_HEADER_SIZE + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
  const data = zip.subarray(start, start + compressedSize);
  if (method === STORED) return Buffer.from(data);
  if (method === DEFLATE) return inflateRawSync(data);
  throw new Error(`zip: unsupported compression method ${method} for ${name}`);
}

// EOCD は末尾にあり、後ろに続くのは最大 0xffff バイトのコメントだけ。
function findEocd(zip: Buffer): number {
  for (let i = zip.length - EOCD_SIZE; i >= Math.max(0, zip.length - EOCD_SIZE - MAX_ZIP_COMMENT); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  throw new Error("zip: end of central directory not found (not a zip file?)");
}
