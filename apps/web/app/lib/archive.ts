/**
 * Bulk download of `data/` as one reproducible ZIP (Issue #49, free tier only).
 *
 * Written with node:zlib alone so the build has no extra dependency. The output is
 * byte-for-byte deterministic for the same input: entries are sorted by path (byte
 * order), every mtime is the fixed DOS epoch 1980-01-01 00:00, and deflate runs at a
 * fixed level. Build-time only (scripts/build-archive.ts); never shipped to the browser.
 *
 * Limits: plain ZIP (no ZIP64) — fine for < 4 GiB and < 65535 entries. Exceeding either throws.
 */
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import type { DatasetMeta } from "./data-contract";
import { ARCHIVE_NAME, ARCHIVE_PATH, REPO_URL } from "./archive-path";

export { ARCHIVE_NAME, ARCHIVE_PATH };
export const ARCHIVE_README = "README.txt";

export interface ZipEntry {
  /** posix relative path inside the archive, e.g. `members/index.json` */
  path: string;
  data: Buffer;
}

/** DOS date for 1980-01-01: (year-1980)<<9 | month<<5 | day */
const FIXED_DOS_DATE = (0 << 9) | (1 << 5) | 1;
const FIXED_DOS_TIME = 0;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** also written as "version made by": MS-DOS, 2.0 */
const VERSION_NEEDED = 20;
/** general purpose flag bit 11: file names are UTF-8 */
const FLAG_UTF8 = 0x0800;
const MAX_ENTRIES = 0xffff;
const MAX_SIZE = 0xffffffff;

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

function assertSafePath(p: string): void {
  if (p === "" || p.startsWith("/") || p.split("/").some((seg) => seg === "" || seg === "." || seg === "..") || p.includes("\\")) {
    throw new Error(`archive: unsafe entry path ${JSON.stringify(p)}`);
  }
}

function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

interface EncodedEntry {
  name: Buffer;
  method: number;
  crc: number;
  /** bytes as stored: deflated only when that is smaller */
  body: Buffer;
  size: number;
}

function encodeEntry(e: ZipEntry): EncodedEntry {
  const deflated = deflateRawSync(e.data, { level: 9 });
  const useDeflate = deflated.length < e.data.length;
  const body = useDeflate ? deflated : e.data;
  if (e.data.length > MAX_SIZE || body.length > MAX_SIZE) throw new Error(`archive: entry too large for ZIP: ${e.path}`);
  return {
    name: Buffer.from(e.path, "utf8"),
    method: useDeflate ? METHOD_DEFLATE : METHOD_STORE,
    crc: crc32(e.data),
    body,
    size: e.data.length,
  };
}

/** The run of fields the local header (from byte 4) and the central header (from byte 6) share, in the same order. */
function writeSharedFields(header: Buffer, at: number, entry: EncodedEntry): void {
  header.writeUInt16LE(VERSION_NEEDED, at);
  header.writeUInt16LE(FLAG_UTF8, at + 2);
  header.writeUInt16LE(entry.method, at + 4);
  header.writeUInt16LE(FIXED_DOS_TIME, at + 6);
  header.writeUInt16LE(FIXED_DOS_DATE, at + 8);
  header.writeUInt32LE(entry.crc, at + 10);
  header.writeUInt32LE(entry.body.length, at + 14);
  header.writeUInt32LE(entry.size, at + 18);
  header.writeUInt16LE(entry.name.length, at + 22);
}

// Buffer.alloc zero-fills, so every field not written below (extra and comment lengths,
// disk numbers, file attributes) is 0.

function localHeader(entry: EncodedEntry): Buffer {
  const header = Buffer.alloc(30 + entry.name.length);
  header.writeUInt32LE(LOCAL_SIG, 0);
  writeSharedFields(header, 4, entry);
  entry.name.copy(header, 30);
  return header;
}

function centralHeader(entry: EncodedEntry, localOffset: number): Buffer {
  const header = Buffer.alloc(46 + entry.name.length);
  header.writeUInt32LE(CENTRAL_SIG, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  writeSharedFields(header, 6, entry);
  header.writeUInt32LE(localOffset, 42);
  entry.name.copy(header, 46);
  return header;
}

function endOfCentralDirectory(count: number, centralSize: number, centralOffset: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  return eocd;
}

/** Build a ZIP file in memory. Pure: same entries (in any order) → same bytes. */
export function buildZip(entries: ZipEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => compareBytes(a.path, b.path));
  const seen = new Set<string>();
  for (const e of sorted) {
    assertSafePath(e.path);
    if (seen.has(e.path)) throw new Error(`archive: duplicate entry path ${JSON.stringify(e.path)}`);
    seen.add(e.path);
  }
  if (sorted.length > MAX_ENTRIES) throw new Error(`archive: too many entries (${sorted.length} > ${MAX_ENTRIES}); ZIP64 not supported`);

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of sorted.map(encodeEntry)) {
    const local = localHeader(entry);
    centrals.push(centralHeader(entry, offset));
    locals.push(local, entry.body);
    offset += local.length + entry.body.length;
  }

  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  if (offset + centralSize > MAX_SIZE) throw new Error("archive: total size exceeds ZIP limit; ZIP64 not supported");
  return Buffer.concat([...locals, ...centrals, endOfCentralDirectory(sorted.length, centralSize, offset)]);
}

export interface ZipDirectoryEntry {
  path: string;
  method: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  /** absolute offset of the compressed bytes within the ZIP */
  dataOffset: number;
}

/** Read the central directory of a (non-ZIP64, comment-less) ZIP. Used by tests and the smoke check. */
export function readZipDirectory(zip: Buffer): ZipDirectoryEntry[] {
  const eocdAt = zip.length - 22;
  if (eocdAt < 0 || zip.readUInt32LE(eocdAt) !== EOCD_SIG) throw new Error("archive: end of central directory not found");
  const count = zip.readUInt16LE(eocdAt + 10);
  let pos = zip.readUInt32LE(eocdAt + 16);
  const out: ZipDirectoryEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(pos) !== CENTRAL_SIG) throw new Error(`archive: bad central directory entry at ${pos}`);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    const localOffset = zip.readUInt32LE(pos + 42);
    const localNameLen = zip.readUInt16LE(localOffset + 26);
    const localExtraLen = zip.readUInt16LE(localOffset + 28);
    out.push({
      path: zip.toString("utf8", pos + 46, pos + 46 + nameLen),
      method: zip.readUInt16LE(pos + 10),
      dosTime: zip.readUInt16LE(pos + 12),
      dosDate: zip.readUInt16LE(pos + 14),
      crc32: zip.readUInt32LE(pos + 16),
      compressedSize: zip.readUInt32LE(pos + 20),
      uncompressedSize: zip.readUInt32LE(pos + 24),
      dataOffset: localOffset + 30 + localNameLen + localExtraLen,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Every regular file under `dataDir` (recursively) as archive entries; empty when the dir is absent. */
export async function collectDataFiles(dataDir: string): Promise<ZipEntry[]> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(dataDir, { recursive: true, withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: ZipEntry[] = [];
  for (const d of dirents) {
    if (!d.isFile()) continue;
    const abs = path.join(d.parentPath, d.name);
    out.push({ path: path.relative(dataDir, abs).split(path.sep).join("/"), data: await readFile(abs) });
  }
  return out;
}

/** Assemble the archive: all of data/ (incl. data/LICENSE) plus README.txt. */
export async function buildDataArchive(dataDir: string): Promise<{ zip: Buffer; dataFileCount: number }> {
  const files = await collectDataFiles(dataDir);
  const metaFile = files.find((f) => f.path === "meta.json");
  const meta = metaFile ? (JSON.parse(metaFile.data.toString("utf8")) as DatasetMeta) : undefined;
  const zip = buildZip([...files, { path: ARCHIVE_README, data: Buffer.from(archiveReadme(meta), "utf8") }]);
  return { zip, dataFileCount: files.length };
}

export interface ArchiveExpectation {
  /** number of files under data/ at smoke time; the archive must hold exactly these + README.txt */
  dataFileCount: number;
  maxBytes: number;
}

/** Smoke check for the built archive. Pure; returns failure messages (empty = OK). */
export function checkArchive(zip: Buffer | undefined, expected: ArchiveExpectation): string[] {
  if (zip === undefined) return [`missing archive: ${ARCHIVE_PATH}`];
  if (zip.length > expected.maxBytes) return [`archive size: ${zip.length} bytes exceeds limit ${expected.maxBytes}`];
  let dir: ZipDirectoryEntry[];
  try {
    dir = readZipDirectory(zip);
  } catch (err) {
    return [`archive unreadable: ${(err as Error).message}`];
  }
  const failures: string[] = [];
  const want = expected.dataFileCount + 1;
  if (dir.length !== want) failures.push(`archive entries: expected ${want} (${expected.dataFileCount} data files + README), got ${dir.length}`);
  const paths = new Set(dir.map((e) => e.path));
  for (const required of ["LICENSE", ARCHIVE_README]) {
    if (!paths.has(required)) failures.push(`archive missing entry: ${required}`);
  }
  return failures;
}

/** README.txt placed at the archive root: licence, attribution, sources, fetch time. Facts only. */
export function archiveReadme(meta: DatasetMeta | undefined): string {
  const lines = [
    "議員レコード (giinrecord) データ一括アーカイブ",
    "==========================================",
    "",
    "このアーカイブは、参議院・衆議院・国立国会図書館が公開する公式記録を整形した JSON です。",
    "評価・採点・推薦は含みません。各記録は sourceUrl で一次資料を指します。",
    "ファイル構成は docs/DATA_CONTRACT.md を参照してください。",
    `${REPO_URL}/blob/main/docs/DATA_CONTRACT.md`,
    "",
    "ライセンス / License",
    "--------------------",
    "Creative Commons Attribution 4.0 International (CC BY 4.0)",
    "https://creativecommons.org/licenses/by/4.0/",
    "詳細は同梱の LICENSE を参照。",
    "",
    "帰属表示 / Attribution",
    "----------------------",
    `「議員レコード (giinrecord)」 ${REPO_URL}`,
    "一次資料：参議院・衆議院・国立国会図書館。引用する際は各記録の sourceUrl も併記してください。",
    "",
  ];
  if (meta) {
    lines.push("取得時刻 / Fetched at", "----------------------", meta.fetchedAt, "");
    lines.push(`収録回次 / Sessions: ${meta.sessions.join(", ")}`, "");
    lines.push("出典 / Sources", "---------------");
    for (const s of meta.sources) lines.push(`- ${s.name}`, `  ${s.url}`, `  fetchedAt: ${s.fetchedAt}`);
    lines.push("");
  }
  return lines.join("\n");
}
