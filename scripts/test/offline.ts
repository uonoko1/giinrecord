import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * テストから外へ出る通信を失敗させ、出ようとしたテストファイルを赤くする。
 *
 * 失敗させるだけでは足りない。取得の失敗を受け止めて先へ進むコードなら、外へ出たまま緑になる。
 * だから行き先を `OFFLINE_LOG` に書き、テストのプロセスが終わるときに 1 件でも在れば落とす。
 * 子プロセスには環境変数で同じ仕組みが届く。
 *
 * git だけは止めない。`commit-trailer-identity.test.ts` が、この repo 自身の origin に main の位置を聞く。
 */
const inherited = process.env.OFFLINE_LOG;
const log = inherited ?? join(tmpdir(), `offline-${process.pid}-${Date.now()}.log`);

type Target = { host?: string; port?: number | string; path?: string };

/** `connect` は `(options)`・`(port, host)`・`(path)` と、正規化した配列の 4 通りで呼ばれる。 */
function targetOf(args: unknown[]): Target {
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === "object" && first !== null) return first as Target;
  if (typeof first === "string" && Number.isNaN(Number(first))) return { path: first };
  return { port: first as number, host: typeof second === "string" ? second : undefined };
}

const isThisMachine = ({ host, path }: Target): boolean =>
  Boolean(path) || !host || /^(localhost|127\.[\d.]+|::1|::ffff:127\.[\d.]+)$/i.test(host);

const connect = Socket.prototype.connect as (this: Socket, ...args: unknown[]) => Socket;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  const target = targetOf(args);
  if (isThisMachine(target)) return connect.apply(this, args);
  const to = `${target.host}:${target.port}`;
  appendFileSync(log, `${to}\n`);
  return this.destroy(new Error(`テストから外へ出ようとした: ${to}`));
} as typeof Socket.prototype.connect;

/** このプロセスと子プロセスが出ようとした行き先。読んだら空にする。 */
export function takeOutsideConnections(): string[] {
  if (!existsSync(log)) return [];
  const seen = readFileSync(log, "utf8").trim().split("\n");
  rmSync(log);
  return [...new Set(seen)];
}

// `node --test` の親は、ファイルごとのプロセスに自分の記録を渡さない（どのファイルが出たか分からなくなる）
const isRunner = process.execArgv.includes("--test");
if (inherited === undefined && !isRunner) {
  process.env.OFFLINE_LOG = log;
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`.trim();
  process.env.PATH = `${join(import.meta.dirname, "offline-bin")}${delimiter}${process.env.PATH ?? ""}`;
  process.on("exit", () => {
    const seen = takeOutsideConnections();
    if (seen.length === 0) return;
    process.exitCode = 1;
    console.error(`テストから外へ出ようとした（保存した応答か差し替えを使うこと）: ${seen.join(", ")}`);
  });
}
