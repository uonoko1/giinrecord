import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { localNameKey, matchBySubsequence, matchBySurnamePrefix, unmatchedReason } from "../src/sources/local/name-match.ts";
import { DATA } from "./published-data.ts";

/**
 * Issue #722: **#711 が「名簿の氏名を 1 文字、同じ議会に実在する別の漢字に差し替えると
 * 16 件が別人に決まる」と測った**（母数 120,010）。**その 16 件に機序があるかを測る。**
 *
 * ## なぜこの検査が要るか
 *
 * **「別人の記録が出る」は利用者から検出できない**（#569）。
 * **だが「1 文字変えたら別人になる組み合わせが存在する」だけでは、実害があるとは言えない。**
 * **実データで起こりうる変化でそうなるかが問題である。**
 *
 * `WORKING_AGREEMENT.md` が実測した **氏名が壊れる 4 機序**（#569 / #529 / #617 / #670）で測る:
 *
 *   1/3. 1 文字欠落（異体字セレクタで幅 0、BMP 外文字が描画命令ごと欠落）
 *   2.   字体違い（名簿と PDF で別コードポイントの同字）
 *   4.   別の字に化ける（滋賀 `辻` → `□`）
 *
 * **実測（2026-09-09）: 3 機序とも「別人に決まる」は 0 件。**
 *
 * ## なぜ母数も固定するか
 *
 * **「別人 0 件」だけを見ると、測る対象が消えても通る**（#714 の「検算が空回り」、#705 の `EDGE` 6.0 の実例）。
 * **母数（当てた変化の総数）と「本人に決まった数」も一緒に見る。**
 *
 * ## 名簿は本番 data/ を読む
 *
 * **合成した名簿で測ると「実データで起こりうるか」を測ったことにならない。**
 * **名簿は選挙・辞職で動くので、母数は幅で見る。**
 * **特に「別人 0 件」が崩れたら、それは実データで別人の記録が出る経路が開いたということである。**
 */


type Member = { id: string; name: string; assemblyId?: string; current: boolean };

const roster = (): Map<string, { id: string; name: string }[]> => {
  const all = JSON.parse(readFileSync(join(DATA, "members", "index.json"), "utf8")) as Member[];
  const locals = all.filter((m) => typeof m.assemblyId === "string" && m.assemblyId.startsWith("pref-") && m.current);
  const byAssembly = new Map<string, { id: string; name: string }[]>();
  for (const m of locals) {
    const list = byAssembly.get(m.assemblyId!) ?? [];
    list.push({ id: m.id, name: m.name });
    byAssembly.set(m.assemblyId!, list);
  }
  return byAssembly;
};

/** 鳥取だけ突合規則が違う（姓の前方一致）。県ごとの規則をそのまま使う。 */
const matcherFor = (assemblyId: string) => (assemblyId === "pref-31" ? matchBySurnamePrefix : matchBySubsequence);

/** 各議員のキーに `mutate` を当て、その県の規則で引き直した結果を数える。 */
const measure = (mutate: (key: string[], i: number) => string | null) => {
  let total = 0, self = 0, other = 0, none = 0;
  const wrong: string[] = [];
  for (const [assemblyId, members] of roster()) {
    const match = matcherFor(assemblyId);
    for (const m of members) {
      const key = [...localNameKey(m.name)];
      for (let i = 0; i < key.length; i++) {
        const mutated = mutate(key, i);
        if (mutated === null) continue;
        total++;
        const r = match(mutated, members);
        if (r.memberId === "") { none++; continue; }
        if (r.memberId === m.id) { self++; continue; }
        other++;
        wrong.push(`${assemblyId} ${m.name} → ${mutated} → ${members.find((x) => x.id === r.memberId)?.name}`);
      }
    }
  }
  return { total, self, other, none, wrong };
};

/** 測ったときの名簿（2026-12-31、16 議会・665 人）の字数。名簿は選挙・辞職で動くので、母数は 1 割の幅で見る */
const MEASURED_TOTAL = 2641;
const assertMeasuring = (total: number, label: string): void =>
  assert.ok(Math.abs(total - MEASURED_TOTAL) <= MEASURED_TOTAL * 0.1, `${label}: 母数が ${MEASURED_TOTAL} → ${total} に飛んだ（名簿が読めていない）`);

/**
 * **`total` は名簿の氏名から作るので、県が誰かを載せ替えれば動く。**
 * **実際に起きた**: **2026-09-23 に滋賀が 44 → 42 人になり 1,793 → 1,786 通りになった。**
 *
 * **本丸は `total` ではなく `wrong` が空であること**——
 * **「別人に決まる経路が無い」は、名簿が動いても保たれていなければならない。**
 * **だから `total` は幅で、`wrong` は空で固定する。**
 */
test("#722 機序 1/3（1 文字欠落）: 別人に決まる例は無い", () => {
  const r = measure((key, i) => [...key.slice(0, i), ...key.slice(i + 1)].join(""));
  // 2026-09-13 に滋賀（pref-25、#741）の 44 名が入って 1,123 → 1,297（8 議会・329 名）、
  // **同日に青森（pref-02、#750）の 46 名が入って 1,297 → 1,479（9 議会・375 名）**になった。
  // **さらに秋田（pref-05、#759）の 41 名が入って 1,479 → 1,642（10 議会・416 名）**になった。
  // **2026-09-13 に佐賀（pref-41、#768）の 37 名が入って 1,642 → 1,793（11 議会・453 名）**になった。
  // **2026-09-23 に滋賀の名簿が 44 → 42 人になって 1,793 → 1,786（11 議会・451 名）**——
  // **県が `白井 幸則` と `九里 学` を名簿から外した**（#901 で広げたからではない）。
  // **母数が減っても `wrong` は空のままである。**
  // **2026-12-29 に山梨（pref-19、#782）の 35 名と沖縄（pref-47、#774）の 46 名が入って 2,110（13 議会・532 名）**になった。`wrong` は空のまま。
  // **同じ日に大分（pref-44、#780）の 42 名が入って 2,419（14 議会・574 名）**になった。`wrong` は空のまま。
  // **佐賀は「一次資料どうしが 1 文字違いで食い違う」議会**（`猪村利恵子`/`猪村理恵子`、
  // `桃崎祐介`/`桃崎裕介`）**なので、1 文字欠落で別人に寄る経路が開いていないかが特に効く。**
  // **測り直した結果、佐賀を入れても `wrong` は空のままである**（other 0）。
  // **母数が増えても `wrong` が空のままであること**——**「別人に決まる経路が無い」は、
  // 名簿が増えるほど当たりにくくなる主張なので、増えた後でこそ意味がある。**
  // **測り直した結果、別人に決まる経路は 1 つも開いていない**（other 0 / wrong []）。
  // **青森は `櫛引ユキ子` が 3 通りに壊れる議会**（#749）なので、ここが 0 であることが特に効く。
  assertMeasuring(r.total, "1 文字欠落");
  assert.deepEqual(r.wrong, [], "**実データで起こりうる欠落で別人に決まる経路が開いた**（#569）");
  // 実測 1,667 / 1,786 = 93%。**「誰にも寄せない実装」で wrong が空になるのを防ぐ**
  assert.ok(r.self / r.total > 0.9, `本人に決まる割合が落ちた（${r.self} / ${r.total}）`);
  assert.equal(r.self + r.none, r.total, "母数の検算");
});

test("#722 機序 4（別の字に化ける）: 別人に決まらず、全件 brokenGlyph として落ちる", () => {
  // 滋賀の実例は `□`(U+25A1)。同じ形になりうる代替文字も測る（#680 は □ しか見ていない）
  for (const replacement of ["□", "◇", "■", "?", "�"]) {
    const r = measure((key, i) => [...key.slice(0, i), replacement, ...key.slice(i + 1)].join(""));
    assertMeasuring(r.total, replacement);
    assert.deepEqual(r.wrong, [], `**${replacement} に化けて別人に決まる経路が開いた**`);
    assert.equal(r.none, r.total, `${replacement} は全件 unmatched に落ちるはず`);
    // #680 の守り: 「名簿に無い」ではなく「字が化けた」と区別できること
    for (const [assemblyId, members] of roster()) {
      const sample = [...localNameKey(members[0].name)];
      const broken = [replacement, ...sample.slice(1)].join("");
      assert.equal(unmatchedReason(broken, members), "brokenGlyph",
        `${assemblyId} で ${replacement} が brokenGlyph と判定されない（#680 の守りが効いていない）`);
    }
  }
});

test("#722 16 件が要求する字の置換は、どの正規化でも同一にならない（＝機序が無い）", () => {
  // #711 が挙げた 16 件の (元の字 → 置換後の字)。
  // **異体字でも似た字形でもないことを固定する**——ここが崩れたら「機序の無い置換」という結論が変わる。
  const pairs: [string, string][] = [
    ["啓", "二"], ["啓", "伸"], ["啓", "克"], ["啓", "宗"],
    ["克", "宗"], ["宗", "克"], ["喜", "津"], ["津", "喜"],
    ["信", "延"], ["信", "良"], ["絢", "信"], ["絢", "芳"],
    ["晋", "理"], ["晋", "絵"], ["美", "雅"], ["雅", "美"],
  ];
  assert.equal(pairs.length, 16, "16 件を全部並べること");
  for (const [a, b] of pairs) {
    assert.notEqual(a.normalize("NFC"), b.normalize("NFC"), `${a} と ${b} が NFC で同一`);
    assert.notEqual(a.normalize("NFKC"), b.normalize("NFKC"), `${a} と ${b} が NFKC で同一`);
    assert.notEqual(localNameKey(a), localNameKey(b), `${a} と ${b} が ITAIJI で畳まれる（＝畳みすぎ。#636）`);
  }
});

test("#722 #711 の sourceConflict は、寄ってしまった 16 件には届かない（範囲の記録）", () => {
  // **`unmatchedReason` は 16 件すべてを sourceConflict と判定するが、
  // `local-assemblies.ts` はそれを unmatched に落ちたものにしか呼ばない。**
  // 16 件は matchBySubsequence が先に別人を返すので unmatched に入らない。
  // **これは #711 の欠陥ではない**（#711 は「寄せられなかった氏名」の PBI だった）。
  // ここが変わったら（＝寄る前に見るようになったら）、この test を消してよい。
  // 名簿は 2026-12-31 の宮城の 2 人で固定する。生きた名簿だと、どちらかが議員を辞めただけで赤くなる。
  const miyagi = [{ id: "p_04_meibo_takahashika", name: "高橋 克也" }, { id: "p_04_syuya", name: "高橋 宗也" }];
  const m = matchBySubsequence("高橋克也", miyagi);
  assert.notEqual(m.memberId, "", "「高橋克也」は今も誰かに寄る（寄らなくなったら状況が変わった）");
  assert.equal(unmatchedReason("高橋克也", miyagi), "sourceConflict",
    "unmatchedReason 自体は食い違いだと判定できる（呼ばれていないだけ）");
});
