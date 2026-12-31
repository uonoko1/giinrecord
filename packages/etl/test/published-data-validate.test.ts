import { AWAITING_REFETCH } from "../src/local-bill-number.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Assembly, MemberSummary } from "@seiji-kiroku/shared";
import { validateDataset } from "../src/dataset.ts";
import { DATA, LOCAL_PREFS, measuredRollCalls, publishedMeta, publishedRollCalls, rosterSizeIsPlausible } from "./published-data.ts";
import type { LocalPref } from "./published-data.ts";

/**
 * **コミット済みの `data/` に、不変条件の検査をそのまま当てる**（Issue #855）。
 *
 * ## 何が問題だったか
 *
 * **`validateLocalAssemblies` / `validateDataset` は在ったが、誰も本番のデータに当てていなかった。**
 * 呼び出し元は ETL の CLI（`local-cli.ts` / `cli.ts`。**データを書き出した直後**に呼ぶ）と、
 * 県ごとの `*-run.test.ts`（**その県ぶんの一時ディレクトリ**に対して呼ぶ）だけだった。
 * **どちらも「今 ETL が書いたもの」しか見ない。** **コミットされた `data/` は、その後誰も見ていない。**
 *
 * **これは机上の穴ではない。同じ日に 2 件、「コミット済み `data/` にだけ在るずれ」が見つかっている:**
 *
 * | # | ずれ | どう見つかったか |
 * |---|---|---|
 * | #851 | `rollcalls/index.json` の行が原本と 7 件食い違っていた | **PO が本番を測って（誤った理由で）偶然気づいた** |
 * | #829 | 秋田の `counts` が 7 件欠けていた | **#819 の測定で偶然気づいた** |
 *
 * **どちらも検査は在った。当てていなかっただけである。**
 *
 * ## なぜ ETL の出力時の検査では足りないか
 *
 * **ETL が書いてから本番に出るまでに、人が `data/` を触る経路がある**——
 * **#840 は実際に原本と `meta.json` を手で直し、`index.json` を古いまま本番に出した**
 * （公表されている人数が「公表記録にありません」と表示された。利用者から検出できない虚偽）。
 * **書いた瞬間だけ見る検査は、書いた後に起きたずれを一度も見ない。**
 *
 * ## なぜ etl のテストに置くか（ci.yml の step ではなく）
 *
 * **既存の形がこれだから**——`akita-published-data.test.ts` / `saga-published-data.test.ts` /
 * `local-count-mismatches.test.ts` / `local-rollcall-index.test.ts` /
 * `local-name-broken.test.ts` は、いずれも `packages/etl/test/` から本番 `data/` を読み直している。
 * **`ci.yml` に本番データを読む step は 1 つも無い。** 新しい形を増やす理由が無い。
 *
 * **ただし「テストの中の検査は、そのテストが走らなくなったことを言えない」**（#504）ので、
 * **このファイルが走っていることの要求は別のファイルに置く**——
 * `test-file-inventory.test.ts` が `packages/etl/test/*.test.ts` の本数の下限を持ち、
 * `ci.yml` の「Test file count floor」step がその外側からもう一度数えている。
 *
 * ## 実行時間（#812 が CI の所要時間を見ているので測った）
 *
 * **単体で測った時間（ローカル、ページキャッシュが温まった状態、n=3）:**
 * `validateLocalAssemblies` 2,708 / 2,696 / 2,610 ms、`validateDataset` 7,206 / 7,015 / 7,328 ms。
 * **合わせて約 10 秒の直列時間**である。
 *
 * **だが `pnpm --filter @seiji-kiroku/etl test` の所要時間は動かない。**
 * `node --test` は 134 本のファイルを並列に走らせるので、**10 秒の 1 本は他の仕事に隠れる。**
 * **交互に測った実測（WITH / WITHOUT を続けて 3 組）:**
 * 79.1 / 80.4（−1.3 秒）、80.5 / 80.4（＋0.1 秒）、159.0 / 154.3（＋4.7 秒。両方遅く、機械が混んでいた）。
 * **中央値の差は ＋0.1 秒——測定の揺れの中である。**
 *
 * **#812 が CI の所要時間を見ているので書いておく: これは CI を目に見えて遅くしない。**
 * **最初に 1 回だけ測ったときは ＋34 秒に見えたが、それは自分が並列に走らせていた別の測定との
 * 取り合いだった**（交互に測り直して消えた）。**1 回の測定を数字として出さないこと。**
 */

/**
 * **母数**（#757）。**「何件見たか」を出さない検査は、0 件を見て緑になっても同じ顔をする。**
 *
 * ## **これは理屈ではない。実際に `validateDataset` が素通りする形がある。**
 *
 * **実測 2026-09-14**: **青森（pref-02）を「整合したまま」丸ごと消した**——
 * `assemblies/index.json` の行、`members/index.json` の 46 行、その detail、
 * `members/by-assembly.json` の行、`assemblies/pref-02/` を**まとめて**落とした。
 * **残ったデータは内部的に完全に整合しているので、`validateDataset` の違反は 0 件のまま緑だった。**
 * **落ちたのはこのテストだけである**（議会が 13 → 12）。
 *
 * **「1 県ぶんの記録が丸ごと消えても誰も言わない」は、まさに「記録が出ない」側の事故である。**
 * **`data/` を丸ごと空にしたときも `validateLocalAssemblies` は `[]` を返す**（違反が無いのは本当だから）。
 *
 * **議会の数は「ちょうど」で固定する**——**県が増えたらここが落ちて、数え直しを強制する。**
 * **採決とセルの数は測った範囲（`published-data.ts` の `MEASURED`）で固定する**——**会期が増えても動かず、過去の採決が消えたら落ちる。**
 *
 * **実測 2026-09-20**（`data/` を直に数えた値。**#901 で三重だけ会期を 2 → 4 にした**:
 * **採決 1,369 → 1,737（+368、三重）→ 1,785（+48、徳島）→ 1,902（+117、高知）/
 * セル 58,057 → 75,615 → 77,397（+1,782、徳島）→ 81,534（+4,137、高知）。**
 * **動いたのは `pref-24` だけで、他の 10 議会は 1 バイトも変わっていない**）。
 */
const CORPUS = {
  assemblies: 18, // assemblies/index.json の全行（国会 2 ＋ 地方 16）
  localAssemblies: 16,
  // 名簿の行数（1,436 = 国会 771 + 地方 665）は選挙・辞職で動くので、下のテストで集計との一致と 1 割の幅を見る
  nationalMemberRows: 771,
  localMemberRows: 665,
  // ここから下は**測った範囲**（`published-data.ts` の `MEASURED`）の数。会期が増えても動かない。
  rollCallFiles: 8220, // assemblies/*/rollcalls/**/*.json（index.json を除く）。**#901 で三重 365 → 733、徳島 105 → 153、高知 104 → 221、秋田 157 → 785、奈良 125 → 180、宮城 133 → 584、青森 113 → 611**、滋賀 14 → 163。山梨 576（#782）、沖縄 716（#774）、大分 532（#780）、熊本 1,079（#781）、群馬 717（#769）
  voteCells: 361189, // その採決ファイルの votes[] の合計。**#901 で三重 17,032 → 34,590、徳島 3,780 → 5,562、高知 3,744 → 7,881、秋田 6,437 → 32,022、奈良 5,000 → 7,200、宮城 7,448 → 33,815、青森 5,111 → 29,015**、滋賀 604 → 6,886。山梨 20,796（#782）、沖縄 33,599（#774）、大分 22,795（#780）、熊本 51,741（#781）、群馬 34,037（#769）
  // ## **`blankNumber*` / `resultAbsent*` は `local-rollcall.tsx` の docblock が主張している母数**（#1038）
  //
  // **コメントに書いただけの数は誰も守らない。** **実測 2026-09-25**:
  // **レビュアーが docblock の数を `pref-02: 99` / `計 999` とでたらめに変えても、web の 1,379 件が全部緑だった**
  // （`apps/web/app/routes/local-rollcall.tsx` の `・・` の説明。**コメントなので当然だが、つまり `data/` が動けば黙ってずれる**）。
  // **ここに載せるのは、上の `#855 母数` のループが既に全採決ファイルを `JSON.parse` しているから**——**追加の走査は 0 本である。**
  //
  // **赤くなったら、まず「県が公表 PDF の様式を変えた」を疑うこと**。
  // **`number` は一次資料の議案番号の欄で、空なのは「原本に書かれていない」という事実である**——
  // **ETL が正しく県を増やしたときにも、様式の違う県が入ればここは動く。**
  // **直すのは実装ではなくこの数**——**`data/` を作り直し、どの議会が何件動いたかをコミットメッセージに書く。**
  // **「赤いから」と検査を緩めないこと**（#943）。**議会ごとの内訳を持っているのは、
  // 合計だけだと内訳が入れ替わっても（167 + 3 が 168 + 2 になっても 170）気づかないからである。**
  blankNumberByAssembly: { "pref-04": 4, "pref-10": 76, "pref-25": 163, "pref-31": 3, "pref-47": 2 } as Record<string, number>,
  blankNumber: 248, // 上の内訳の合計（4 + 76 + 163 + 3 + 2）。群馬の 76 件は決算の認定で、番号と件名の欄が 1 つに結合されている（#769）。沖縄の 2 件は予算の「再議の件」で、県の表に番号が無い（#774）。青森の 2 件は読み違いで、#1024 で番号が入った。秋田の 2 件も読み違いで、取り直しを待っているので数えない（`AWAITING_REFETCH`）。**`・・` が出ていたページの数**（#1011 の実測）
  // **`resultAbsent: true` の採決**。**`blankNumber` の部分集合である**——
  // **内訳は 245（`number` 空だけ）+ 3（`number` 空 かつ `resultAbsent`）= 248。**
  // **これが崩れると docblock の「別の母数だが部分集合」という説明が嘘になる**ので、
  // 下で `resultAbsentWithNumber` を 0 に固定して「はみ出しが無い」ことを別に測っている。
  // **`shiga-published-data.test.ts` も `absent.length === 3` を持っているが、あちらは滋賀だけを見る**——
  // **滋賀以外に `resultAbsent` が生えても、あちらは緑のままである**（#1029）。**ここは 16 議会を横断して数える。**
  //
  // ## **合計だけでは「すべて滋賀」を守れない**（#1053）
  //
  // **`local-rollcall.tsx` の docblock は「3 件、すべて滋賀」と書いている。**
  // **合計 3 を固定しても、滋賀で 1 件減って他県で 1 件生えれば合計は 3 のままである**——
  // **実測 2026-09-27**（`data/` に変異を当てて測った）:
  // **滋賀の `議長辞職の件` から `resultAbsent` を外し、青森（pref-02）の `number` が空の 1 件を
  // `result: "" + resultAbsent: true` にする**と（**合計 3 のまま／`blankNumberByAssembly` も 1 件も動かない／
  // `resultAbsentWithNumber` も 0 のまま**）、**内訳を持たない状態の母数テストは緑で通った**
  // （**`rollcalls/index.json` まで同期させて `validateDataset` の違反も 0 件にした変異でも、
  // 修正前は `ℹ pass 3 / ℹ fail 0` で本丸まで緑だった**。#1053 のレビューの実測）。
  //
  // **`shiga-published-data.test.ts` はこの入れ替えを検出する**——**あちらの `absent.length === 3` は
  // 滋賀が 1 件失えば落ちるので、同じ変異の下で `actual: 2 / expected: 3`（`pass 8 / fail 1`）になる**
  // （**実測 2026-09-27**）。**反応するのは滋賀側の 3 → 2 にだけで、他県に生えたことは見えていない。**
  //
  // **それでも横断の内訳をここに置く理由は 2 つある**（どちらも実測 2026-09-27）:
  // 1. **あちらは `{ skip: !hasData }` で、`pref-25/meta.json` が無いと黙って skip する**——
  //    **`meta.json` を退かすと `ℹ skipped 9`（pass 0 / fail 0）で緑の顔をする。**
  //    **同じ状態でこのテストは skip せず走る**（`ℹ tests 1 / pass 1 / skipped 0`）。
  //    **「検出できる検査」と「走ることが保証されている検査」は別物である。**
  // 2. **診断が狭い。** あちらは「滋賀が 2 になった」しか言わないが、
  //    **ここの内訳は `{ 'pref-02': 1, 'pref-25': 2 }` と、どの議会が動いたかを名指しする。**
  //
  // **だから議会ごとの内訳で固定する**（`blankNumberByAssembly` と同じ形。#1038/#1051）。
  // **実測 2026-09-27: 3 件はすべて `pref-25`（滋賀）の 2025 年 4 月招集会議**——
  // `特別委員会改編動議` / `議第98号（人事案件）` / `議長辞職の件`。**3 件とも `number` も `result` も空である。**
  //
  // **赤くなったら、まず「別の県も議決結果の欄を空で出すようになった」を疑うこと**。
  // **それは新しい事実であって不具合ではない**——**直すのは実装ではなくこの数と
  // `local-rollcall.tsx` の docblock の「すべて滋賀」である。**
  resultAbsentByAssembly: { "pref-25": 3 } as Record<string, number>,
  // **合計。内訳から導くので、`data/` に対しては内訳と二重の検査である**（`blankNumber` と同じ形）。
  // **正直に書いておく: 合計の `assert` を丸ごと削る変異は落ちなかった**（**実測 2026-09-27。等価変異**——
  // **内訳の `deepEqual` が既に全部の数を固定しているから**）。**残っている仕事は「この 2 つのキーが
  // 食い違ったら落ちる」ことだけで、そこは効いている**（**実測 2026-09-27: ここを 4 にすると
  // `actual: 3 / expected: 4` で落ちた**）。**残す理由は、docblock が主張しているのが「3 件」という
  // 合計の形だからである**（人が読む数と検査の数を一致させておく）。
  resultAbsent: 3,
  resultAbsentWithNumber: 0, // `resultAbsent` を持つのに `number` が空でない採決。**0 でなくなったら部分集合が崩れている**
};

/**
 * **母数を先に測る。** **これが落ちたら、下の「違反 0 件」は意味を失っている**
 * （痩せたディレクトリを見て緑になっているのかもしれない。上の docblock の青森の実測）。
 */
test("#855 母数: コミット済み data/ に 16 議会・8,220 採決・361,189 セル・1,436 名簿行がある（#1038: `number` 空 248・`resultAbsent` 3 も同じループで数える。#1053: どちらも議会ごとの内訳で固定する）", async () => {
  // 共有の入口が、コミット済みの data/ を指していること（差し替えは SEIJI_DATA_DIR を渡したときだけ）
  assert.equal(DATA, process.env.SEIJI_DATA_DIR ?? fileURLToPath(new URL("../../../data/", import.meta.url)));
  const assemblies = JSON.parse(await readFile(join(DATA, "assemblies/index.json"), "utf-8")) as Assembly[];
  const members = JSON.parse(await readFile(join(DATA, "members/index.json"), "utf-8")) as MemberSummary[];
  const local = assemblies.filter((a) => a.kind !== "national");
  assert.equal(assemblies.length, CORPUS.assemblies);
  assert.equal(local.length, CORPUS.localAssemblies);
  const localRows = members.filter((m) => m.assemblyId !== undefined && !m.assemblyId.startsWith("diet-"));
  const seated = localRows.filter((m) => m.current).length;
  const byAssembly = JSON.parse(await readFile(join(DATA, "members/by-assembly.json"), "utf-8")) as { total: number }[];
  assert.equal(members.length, byAssembly.reduce((n, a) => n + a.total, 0), "members/index.json の行数と by-assembly.json の合計");
  assert.equal(seated, LOCAL_PREFS.reduce((n, p) => n + publishedMeta(p).counts.members, 0), "地方議員の現職の行数と各 meta.json の合計");
  assert.ok(rosterSizeIsPlausible(seated, CORPUS.localMemberRows), `地方議員の現職の行数（${seated}）`);
  // 国会の行には元職が残るので、選挙のたびに増えて減らない。増え過ぎは、現職が定数を超えるか、同じ人が別の id で 2 行になる形で見る
  const national = members.filter((m) => m.house !== undefined);
  assert.ok(national.length >= CORPUS.nationalMemberRows * 0.9, `国会議員の行数（${national.length}）`);
  for (const [house, seats] of [["sangiin", 248], ["shugiin", 465]] as const) {
    const now = national.filter((m) => m.house === house && m.current).length;
    assert.ok(now <= seats, `${house} の現職（${now}）が定数（${seats}）を超えている`);
  }
  const people = new Set(national.map((m) => `${m.house} ${m.name} ${m.kana}`));
  assert.ok(national.length - people.size < 10, `同じ院・氏名・かなの行が ${national.length - people.size} 組ある。議員の id の作り方が変わっていないか`);
  let files = 0;
  let cells = 0;
  // **#1038: `local-rollcall.tsx` の docblock が主張している母数を、このループのついでに数える**（新しい走査を足さない）
  const blankNumberByAssembly: Record<string, number> = {};
  const resultAbsentByAssembly: Record<string, number> = {};
  let resultAbsentWithNumber = 0;
  for (const a of local) {
    const pref = a.id as LocalPref;
    // **部分集合であることは全会期で見る**
    resultAbsentWithNumber += publishedRollCalls(pref).filter((rc) => rc.resultAbsent === true && rc.number !== "").length;
    for (const rc of measuredRollCalls(pref)) {
      files++;
      cells += rc.votes.length;
      if (rc.number === "" && !AWAITING_REFETCH.has(rc.id)) blankNumberByAssembly[a.id] = (blankNumberByAssembly[a.id] ?? 0) + 1;
      if (rc.resultAbsent === true) {
        resultAbsentByAssembly[a.id] = (resultAbsentByAssembly[a.id] ?? 0) + 1;
      }
    }
  }
  assert.equal(files, CORPUS.rollCallFiles);
  assert.equal(cells, CORPUS.voteCells);
  // **狭い診断から順に当てる。** **`assert` は最初の1本で止まるので、順番が「何が起きたか」を決める**
  // （**実測 2026-09-27**: 内訳の `deepEqual` を先に置いていたとき、`resultAbsent` のファイルの `number` を
  // 埋める変異を当てても**内訳のほうが先に落ち、部分集合が崩れたことは画面に出なかった**）。
  //
  // **部分集合であること**——**`resultAbsent` を持つのに `number` が空でないものが出たら、docblock の説明が嘘になる**
  assert.equal(resultAbsentWithNumber, CORPUS.resultAbsentWithNumber, "`resultAbsent` を持つのに `number` が空でない採決");
  // **議会ごとの内訳を、合計より先に当てる**（#1053）。**合計だけでは「すべて滋賀」を守れない**——
  // **滋賀で 1 件減って他県で 1 件生えても合計は 3 のままである**（上の CORPUS の実測 2026-09-27）。
  // **合計より先に置くのは、内訳のほうが狭い診断だから**——**どの議会が動いたかが画面に出る。**
  // **合計が動いたときも、内訳の diff がそのまま「どこで動いたか」を名指しする**ので、合計が後ろでも困らない。
  assert.deepEqual(resultAbsentByAssembly, CORPUS.resultAbsentByAssembly, "`resultAbsent: true` の採決の議会ごとの内訳（合計が同じままでも入れ替わりを捕まえる）");
  const resultAbsent = Object.values(resultAbsentByAssembly).reduce((s, n) => s + n, 0);
  assert.equal(resultAbsent, CORPUS.resultAbsent, "`resultAbsent: true` の採決（16 議会を横断して数える）");
  // **議会ごとの内訳で固定する**——**合計だけだと、議会をまたいで 1 件動いても（171 + 3 → 172 + 2）緑のままになる**
  assert.deepEqual(blankNumberByAssembly, CORPUS.blankNumberByAssembly, "`number` が空の採決（`・・` が出ていたページ）の議会ごとの内訳");
  const blankNumber = Object.values(blankNumberByAssembly).reduce((s, n) => s + n, 0);
  assert.equal(blankNumber, CORPUS.blankNumber, "その合計");
});

/**
 * **本丸。** **コミット済みの `data/` そのもの**に不変条件を当てる。
 *
 * ## **なぜ `validateDataset` 1 つで、`validateLocalAssemblies` を別に呼ばないか**
 *
 * **`validateDataset` は `validateLocalAssemblies` を内側で呼んでいる**
 * （`packages/etl/src/dataset.ts` の末尾: `v.push(...(await validateLocalAssemblies(dir)))`）。
 * **書いている途中は 2 つ別々に呼んでいたが、変異を当てて初めて気づいた**——
 * `rollcalls/index.json` の `counts` を 1 つ壊したら、**2 つのテストが同じ 1 件の違反で落ちた。**
 * **同じ仕事を 2 回している**（地方のぶんだけ実測 2.6–2.7 秒の二重払い）。
 *
 * **だから 1 回だけ呼ぶ。** **`validateDataset` は厳密な上位集合**である——
 * 地方議会の不変条件（`validateLocalAssemblies`）に加えて、
 * `assemblies/index.json` の全行・`members/index.json` の全行・
 * `members/by-assembly.json` ↔ `members/index.json` の集計・国会議員の detail まで見る。
 * **#853 の担当者が「`assemblies/index.json` と `members/index.json` は未調査」と書いた部分は、
 * これで当たっている。**
 *
 * **違反の一覧をそのまま出す**（件数だけだと、何が起きたのか読めない）。
 *
 * **実測 2026-09-14: 0 件。** **「今は綺麗」であって「今後も綺麗」ではない**——
 * **#851 / #829 のずれは、この検査を当てていれば当日中に赤くなっていた**
 * （変異で確かめた: #851 と同じ形——`rollcalls/index.json` の `counts.yes` を 38 → 37 にする——を
 * 当てると、`assemblies/pref-05/rollcalls/index.json[0] (…提出意見書案第6号):
 * rollcalls/ の原本と食い違っている（原本が正）` と名指しして落ちる）。
 */
test("#855 本番 data/: 不変条件の違反が 0 件（validateDataset ＝ 国会側 ＋ validateLocalAssemblies）", async () => {
  const v = await validateDataset(DATA);
  assert.deepEqual(v, [], `コミット済み data/ が不変条件に違反している（${v.length} 件）`);
});

/**
 * **上のテストが本当に地方議会ぶんも見ていることを、別の根拠で固定する**（#774「独立でも互いの代わりにならない」）。
 *
 * **`validateDataset` の中の 1 行（`v.push(...(await validateLocalAssemblies(dir)))`）が消えると、
 * 上のテストは地方議会を 1 件も見なくなるのに緑のままになる**
 * **実測 2026-09-14**（その行を `/* removed *\/` に置き換えて測った）:
 * **上のテストは 0 件のまま緑で通り、落ちたのはこのテストだけだった。**
 * **地方議会の検査が丸ごと走らなくなったのに、「違反 0 件」は何も言わない**——
 * **違反が 0 なのは本当だから**（見ていないものからは違反が出ない）。
 * **ここはソースを読んで、その 1 行が在ることを固定する**——**呼ばれていることの根拠を、
 * 「違反が 0 だった」以外の場所から取る。**
 */
test("#855 validateDataset は validateLocalAssemblies を今も呼んでいる（呼ばなくなっても上のテストは緑のままなので）", async () => {
  const src = await readFile(fileURLToPath(new URL("../src/dataset.ts", import.meta.url)), "utf-8");
  assert.ok(
    src.includes("v.push(...(await validateLocalAssemblies(dir)))"),
    "dataset.ts が validateLocalAssemblies を呼んでいない。呼ばなくなると、上のテストは地方議会を 1 件も見ずに緑になる（#855）",
  );
});
