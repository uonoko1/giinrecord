import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Member, MemberId, MemberSummary } from "@seiji-kiroku/shared";
import { fetchText, fetchTextOr404 } from "./fetch.ts";
import { stableJson } from "./json.ts";
import { CABINET_HISTORY_FILE, matchPastCabinets, readCabinetHistory, type CabinetHistory, type RejectReason } from "./match-past-cabinets.ts";
import { indexByName, normalizeName } from "./match-votes.ts";
import { CABINET } from "./sources/kantei-cabinet.ts";
import { fetchPastCabinets } from "./sources/kantei-past-cabinets.ts";
import { parseSangiinProfile, parseShugiinProfile, sangiinProfileUrls, shugiinProfileUrls, type MemberProfile } from "./sources/member-profiles.ts";
import { memberListUrl } from "./sources/sangiin-members.ts";
import { ROSTER_PAGES, memberListUrl as shugiinMemberListUrl } from "./sources/shugiin-members.ts";

/**
 * 歴代内閣の役職（#1141）を data/cabinets/history.json に書く。
 *
 * 日次の ETL からは呼ばない。終わった内閣の名簿は変わらないので、内閣が代わったときと総選挙・通常選挙のあとに手で流す。
 * 日次の ETL（cli.ts）は書かれたファイルを読むだけで、歴代のページを取りに行かない。
 * Usage: pnpm etl:cabinet-history
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));
const readJson = async <T>(rel: string): Promise<T> => JSON.parse(await readFile(`${DATA}${rel}`, "utf8")) as T;

const index = (await readJson<MemberSummary[]>("members/index.json")).filter((m) => m.house !== undefined);
const members = await Promise.all(index.map((m) => readJson<Member>(`members/${m.id}.json`)));
const { sessions } = await readJson<{ sessions: number[] }>("meta.json");

const terms = await fetchPastCabinets(CABINET);

// プロフィールは、氏名が名簿に現れた議員の分だけ取る。
const named = indexByName(members);
const wanted = new Set(terms.flatMap((t) => t.lists).flatMap((l) => l.posts).flatMap((p) => (p.name ? named.get(normalizeName(p.name)) ?? [] : [])).map((m) => m.id));
const profiles = new Map<MemberId, MemberProfile>();
const load = async (urls: ReadonlyMap<MemberId, string>, encoding: "utf-8" | "shift_jis", parse: (html: string, url: string) => MemberProfile): Promise<void> => {
  for (const [id, url] of urls) {
    if (!wanted.has(id)) continue;
    // 名簿にリンクが在ってもページが無いことがある（404）。裏付けが無いので結びつけない側に倒れる。
    const html = await fetchTextOr404(url, encoding, { noCache: true });
    if (html === undefined) console.warn(`profile not found: ${id} ${url}`);
    else profiles.set(id, parse(html, url));
  }
};
const sangiinList = memberListUrl(Math.max(...sessions));
await load(sangiinProfileUrls(await fetchText(sangiinList, "utf-8", { noCache: true }), sangiinList), "utf-8", parseSangiinProfile);
for (const url of ROSTER_PAGES.map(shugiinMemberListUrl)) {
  await load(shugiinProfileUrls(await fetchText(url, "shift_jis", { noCache: true }), url), "shift_jis", parseShugiinProfile);
}

const history: CabinetHistory = { fetchedAt: new Date().toISOString(), ...matchPastCabinets(terms, members, profiles, (await readCabinetHistory(DATA)).resolved) };
await mkdir(`${DATA}cabinets`, { recursive: true });
await writeFile(`${DATA}${CABINET_HISTORY_FILE}`, stableJson(history));

const t = history.tally;
console.log(`past cabinets: ${new Set(terms.map((x) => x.cabinet)).size}/${CABINET} pages, ${terms.length} cabinets (改造を含む)`);
console.log(`  ${t.total} rows = ${t.resolved} resolved + ${t.unresolved} unresolved + ${t.notOnRoster} not on roster + ${t.outOfScope} 補佐官 + ${t.current} current cabinet`);
const reasons = new Map<RejectReason | "name-is-image" | "several", number>();
for (const u of history.unresolved) {
  const key = u.candidates.length === 0 ? "name-is-image" : u.candidates.length > 1 ? "several" : u.candidates[0].reason;
  reasons.set(key, (reasons.get(key) ?? 0) + 1);
}
console.log(`  unresolved: ${[...reasons].map(([k, n]) => `${k} ${n}`).join(", ")}`);
console.log(`  profiles: ${profiles.size} of ${wanted.size} members whose name appears`);
const without = history.cabinets.filter((c) => c.listed.副大臣 === null).map((c) => c.cabinet);
console.log(`  副大臣・大臣政務官の名簿が無い（0 人ではない）: 第${Math.min(...without)}代〜第${Math.max(...without)}代`);
