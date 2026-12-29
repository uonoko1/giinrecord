import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import iconv from "iconv-lite";
import type { Bill, BillSummary } from "@seiji-kiroku/shared";
import { parseShugiinBill, toBillSummary } from "../src/sources/shugiin-bills.ts";
import {
  allReferralCommittees, countedReferralPeriods, isKnownReferralCommittee,
  referralAllowlistCoversDate, referralCommitteeAllowlist,
} from "../src/sources/bill-referral-committees.ts";
import { billReferralViolations, unknownReferrals } from "../src/bill-referral-check.ts";

/**
 * 付託先の許可リスト（#1133 / 利用者の判断 2026-09-30「推測で入れたくないので強制力を持たせて」）。
 *
 * **denylist では、列挙に無い値が委員会名として素通りする。**
 * **実際に素通りした**（`審査省略要求` 2 件）。**allowlist なら「値の集合」については全部と言える。**
 *
 * ここが固定するのは 3 つ:
 *   1. 許可リストの **数**（2019年以降 26/29・1998年 25/18・異なり 65）——表が黙って増減したら落ちる
 *   2. **知らない値が止まる**（委員会名として出ない・data/ に書けない）
 *   3. **いま在る名前は全部通る**（偽陽性が無い。これが無いと使えない）
 */
const fixture = (name: string) => iconv.decode(readFileSync(new URL(`./fixtures/${name}.htm`, import.meta.url)), "Shift_JIS");
const BASE = "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian";
const keika = (id: string) => `${BASE}/keika/${id}.htm`;
const bill = (id: string) => parseShugiinBill(fixture(`shugiin-keika-${id}`), keika(id));

/** 数えた 2 つの時期の、代表的な日付（許可リストはこの日付で引く）。 */
const MODERN = "2026-03-05"; // 第195〜221回の窓（2019-10-04 〜 2026-07-23）
const OLD = "1998-03-11";    // 第142回の窓（1997-06-17 〜 1998-06-18）

/**
 * 経過ページの **衆議院付託委員会のセルだけ** を別の値に差し替えた HTML を返す。
 * **件名などに同じ語が出るので、素朴な `replace` では欄が変わらない**
 * （`1DE1582` の件名には「外務公務員」があり、`"外務"` の置換はそちらに当たる。実際に踏んだ）。
 */
function withShugiinReferral(id: string, committee: string): string {
  const html = fixture(`shugiin-keika-${id}`);
  const out = html.replace(
    /(衆議院付託年月日／衆議院付託委員会<\/span><\/TD>[\s\S]*?／\s*)([^<\s][^<]*?)(<\/span><\/TD>)/,
    `$1${committee}$3`,
  );
  assert.notEqual(out, html, `${id}: 付託先のセルを差し替えられていない`);
  return out;
}

describe("許可リストの母数（#1133）", () => {
  test("2019年以降は 衆 26・参 29、1998年は 衆 25・参 18、合わせて異なり 65", () => {
    // 第195〜221回: data/ の 1,941 件 / 第142回: kaiji142.htm の 241 件／第222回: kaiji222.htm の 88 件（どれも全数・失敗 0）
    assert.equal(referralCommitteeAllowlist(MODERN, "shugiin").length, 26);
    assert.equal(referralCommitteeAllowlist(MODERN, "sangiin").length, 29);
    assert.equal(referralCommitteeAllowlist(OLD, "shugiin").length, 25);
    assert.equal(referralCommitteeAllowlist(OLD, "sangiin").length, 18);
    assert.equal(allReferralCommittees().length, 65);
  });

  test("数えていない時期の許可リストは空（何も通さない）", () => {
    for (const date of ["1999-01-01", "2005-06-01", "2019-10-03", "1998-06-19"]) {
      assert.deepEqual(referralCommitteeAllowlist(date, "shugiin"), [], date);
      assert.deepEqual(referralCommitteeAllowlist(date, "sangiin"), [], date);
    }
  });

  test("回次・院ごとの表に重複が無い（同じ名前を 2 回書いていない）", () => {
    for (const date of [MODERN, OLD]) {
      for (const house of ["shugiin", "sangiin"] as const) {
        const list = referralCommitteeAllowlist(date, house);
        assert.equal(new Set(list).size, list.length, `${date} ${house}`);
      }
    }
  });

  test("2019年以降は 衆と参で名前が違う（両院に出るのは 15。26 + 29 - 15 = 40）", () => {
    const sh = new Set(referralCommitteeAllowlist(MODERN, "shugiin"));
    const sa = new Set(referralCommitteeAllowlist(MODERN, "sangiin"));
    const both = [...sh].filter((c) => sa.has(c));
    assert.equal(both.length, 15);
    assert.equal([...sh].filter((c) => !sa.has(c)).length, 11);
    assert.equal([...sa].filter((c) => !sh.has(c)).length, 14);
  });

  test("空文字を許可していない（表の作り方を間違えると入りうる）", () => {
    for (const date of [MODERN, OLD]) {
      for (const house of ["shugiin", "sangiin"] as const) {
        assert.equal(referralCommitteeAllowlist(date, house).includes(""), false, `${date} ${house}`);
        assert.equal(isKnownReferralCommittee(date, house, ""), false, `${date} ${house}`);
      }
    }
  });

  test("「審査省略」系は許可リストに入っていない（委員会ではない）", () => {
    for (const house of ["shugiin", "sangiin"] as const) {
      for (const v of ["審査省略", "審査省略要求"]) {
        assert.equal(isKnownReferralCommittee(MODERN, house, v), false, `${house} ${v}`);
      }
    }
  });
});

describe("許可リスト: いま在る名前は全部通る（偽陽性が無いこと。#1133）", () => {
  test("表に在る 98 件（26+29+25+18）が、その時期・その院で 1 つ残らず通る", () => {
    let n = 0;
    for (const date of [MODERN, OLD]) {
      for (const house of ["shugiin", "sangiin"] as const) {
        for (const c of referralCommitteeAllowlist(date, house)) {
          assert.equal(isKnownReferralCommittee(date, house, c), true, `${date} ${house} ${c}`);
          n++;
        }
      }
    }
    assert.equal(n, 98);
  });

  test("数えた窓の中ならどの日でも表がそのまま引ける（日付で穴が開いていない）", () => {
    for (const date of ["2019-10-04", "2020-06-01", "2023-01-15", "2026-07-23"]) {
      assert.equal(referralCommitteeAllowlist(date, "shugiin").length, 26, date);
      assert.equal(isKnownReferralCommittee(date, "shugiin", "内閣"), true, date);
    }
    for (const date of ["1997-06-17", "1998-01-12", "1998-06-18"]) {
      assert.equal(referralCommitteeAllowlist(date, "shugiin").length, 25, date);
      assert.equal(isKnownReferralCommittee(date, "shugiin", "大蔵"), true, date);
    }
  });

  test("fixture の経過ページから出た付託先は、1 つ残らず許可リストに在る", () => {
    const ids = readdirSync(new URL("./fixtures/", import.meta.url))
      .filter((f) => f.startsWith("shugiin-keika-") && f.endsWith(".htm"))
      .map((f) => f.slice("shugiin-keika-".length, -".htm".length));
    assert.ok(ids.length >= 10, `経過ページの fixture が少なすぎる: ${ids.length}`);
    let checked = 0;
    for (const id of ids) {
      const b = bill(id);
      for (const [key, house] of [["shugiinPreliminary", "shugiin"], ["shugiin", "shugiin"], ["sangiinPreliminary", "sangiin"], ["sangiin", "sangiin"]] as const) {
        const c = b.referral?.[key]?.committee;
        if (c === undefined) continue;
        // **その欄の付託日で**照合する（1998 年の fixture を現在の表で通してしまわない）
        const date = b.referral?.[key]?.date;
        assert.ok(date !== undefined, `${id} ${key}: 委員会名があるのに付託日が無い`);
        assert.equal(isKnownReferralCommittee(date, house, c), true, `${id}(${date}) ${key}: ${c} が許可リストに無い`);
        checked++;
      }
    }
    assert.ok(checked >= 10, `付託先のある欄が少なすぎる: ${checked}`);
  });

  test("第222回にできた参議院の特別委員会が、実ページから委員会名として出る（参の欄でだけ通る）", () => {
    const name = "消費税・支援金法案に関する特別";
    const b = bill("1DE342E");
    assert.deepEqual(b.referral?.sangiin, { date: "2026-11-11", committee: name });
    assert.deepEqual(toBillSummary(b).referredCommittees, [{ house: "shugiin", committee: "財務金融" }, { house: "sangiin", committee: name }]);
    assert.equal(isKnownReferralCommittee("2026-11-11", "shugiin", name), false);
  });

  test("院をまたいだ名前は、その院でだけ通る（衆の外務は参では通らない）", () => {
    assert.equal(isKnownReferralCommittee(MODERN, "shugiin", "外務"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "外務"), false);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "外交防衛"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "shugiin", "外交防衛"), false);
    assert.equal(isKnownReferralCommittee(MODERN, "shugiin", "財務金融"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "財務金融"), false);
    assert.equal(isKnownReferralCommittee(MODERN, "shugiin", "文部科学"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "文部科学"), false);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "文教科学"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "shugiin", "文教科学"), false);
  });
});

describe("許可リスト: 知らない値は止まる（#1133）", () => {
  /** **許可リストに無い「65 番目」**を作る。実在の委員会名に見えるが、全数調査に出ていない。 */
  const UNKNOWN = [
    "科学技術・イノベーション推進特別委員会", // 「委員会」を足しただけ。許可リストは付けない形で持つ
    "外交",                                   // 言い換え
    "こども家庭",                             // ありそうだが記録に無い
    "情報監視審査会",                         // 実在の審査会だが付託先としての記録が無い
    "審査省略の要求",                         // 「審査省略要求」の別表記
    "",                                       // 空
    "　",                                     // 全角空白だけ
    "未分類",
    "その他",
  ];

  test("65 番目の値は、どの院でも通らない（9 形 × 2 院 = 18 通り）", () => {
    let n = 0;
    for (const house of ["shugiin", "sangiin"] as const) {
      for (const v of UNKNOWN) {
        assert.equal(isKnownReferralCommittee(MODERN, house, v), false, `${house} ${JSON.stringify(v)} が通ってしまう`);
        n++;
      }
    }
    assert.equal(n, 18);
  });

  test("パーサ: 知らない値は committee にならず unknownText に入る（黙って捨てない）", () => {
    // 実ページの HTML の**付託先のセルだけ**を知らない値にする
    // （素朴に "外務" を置換すると、件名の「外務公務員」に当たって欄が変わらない。実際に踏んだ）
    const b = parseShugiinBill(withShugiinReferral("1DE1582", "宇宙開発特別"), keika("1DE1582"));
    assert.equal(b.referral?.shugiin?.committee, undefined, "知らない値が committee として出ている");
    assert.equal(b.referral?.shugiin?.unknownText, "宇宙開発特別");
    // 日付は読めているので残る（値が 1 つ知らないだけで欄ごと消さない）
    assert.equal(b.referral?.shugiin?.date, "2026-03-06");
  });

  test("一覧: 知らない値は bills/index.json に載らない（data/ に推測が入らない）", () => {
    const row = toBillSummary(parseShugiinBill(withShugiinReferral("1DE1582", "宇宙開発特別"), keika("1DE1582")));
    assert.deepEqual(row.referredCommittees, [{ house: "sangiin", committee: "外交防衛" }]);
  });

  /**
   * **`referral` 側の検査**（`dataset.ts` の `referral.{key}.committee`）を名指しする。
   * **`/not recorded in the source/` だけでは足りない**——**一覧の行を見るループも同じ語で違反を出す**
   * ので、どちらが出したのか区別できない（#1136 レビューが見つけた相乗りと同じ型）。
   * **`referral.shugiin.committee` まで含めて照合する。**
   */
  test("検査: 知らない値が referral に在れば違反として止まる（CI が赤くなる）", () => {
    const b: Bill = { id: "221-閣法-3", session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("1DE14D6"), referral: { shugiin: { date: "2026-03-05", committee: "宇宙開発特別" } } };
    const s: BillSummary = { id: b.id, session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl, referredCommittees: [{ house: "shugiin", committee: "宇宙開発特別" }] };
    const v = billReferralViolations("bills/221/x.json", "bills/index.json[0]", b, s);
    assert.equal(v.filter((m) => /referral\.shugiin\.committee "宇宙開発特別" is not recorded/.test(m)).length, 1, JSON.stringify(v));
  });

  test("検査: 院を取り違えた値も止まる（参の名前が衆の欄に在る）", () => {
    const b: Bill = { id: "221-閣法-3", session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("1DE14D6"), referral: { shugiin: { date: "2026-03-05", committee: "外交防衛" } } };
    const s: BillSummary = { id: b.id, session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl, referredCommittees: [{ house: "shugiin", committee: "外交防衛" }] };
    const v = billReferralViolations("bills/221/x.json", "bills/index.json[0]", b, s);
    // 「参の名前だから衆では通らない」を出しているのが referral 側であることを名指しする
    assert.equal(v.filter((m) => /referral\.shugiin\.committee "外交防衛" is not recorded/.test(m)).length, 1, JSON.stringify(v));
  });

  /**
   * **一覧の行を単独で見るループ**（`dataset.ts` の `referredCommittees[i]`）を測る。
   *
   * **`notDeepEqual(..., [])` では足りない。** この形は**導出との突き合わせ**
   * （`referredCommittees does not match`）も必ず出すので、**ループを黙らせても緑のままになる**
   * ——`assert` が通った理由が別の検査だったことに気づけない
   * （#1136 のレビューが同じ型の相乗りを 1 件見つけた。**これはその近所でもう 1 件見つけたもの**）。
   *
   * **だから「どのメッセージが出たか」を名指しする。**
   * 2 件出るのが正しい: ループの 1 件＋導出の食い違いの 1 件。
   */
  test("検査: 一覧だけに知らない値を書いても止まる（ループが出す 1 件を名指しする）", () => {
    const b: Bill = { id: "221-閣法-3", session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("1DE14D6") };
    const s: BillSummary = { id: b.id, session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl, referredCommittees: [{ house: "shugiin", committee: "宇宙開発特別" }] };
    const v = billReferralViolations("bills/221/x.json", "bills/index.json[0]", b, s);
    // 一覧の行を単独で見るループが出す 1 件（これが本題）
    const byLoop = v.filter((m) => /referredCommittees\[0\] "宇宙開発特別" is not recorded/.test(m));
    assert.equal(byLoop.length, 1, `ループの違反が 1 件であること: ${JSON.stringify(v)}`);
    // 導出との突き合わせも別に出る（この 2 件は別の検査なので、片方で他方を代用しない）
    assert.equal(v.filter((m) => /referredCommittees does not match/.test(m)).length, 1);
    assert.equal(v.length, 2, JSON.stringify(v));
  });

  test("検査: 9 形すべてが止まる（母数つき。通ったものが 1 つでもあれば落ちる）", () => {
    let stopped = 0;
    for (const v of UNKNOWN) {
      const b: Bill = { id: "221-閣法-3", session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("1DE14D6"), referral: { shugiin: { committee: v } } };
      const s: BillSummary = { id: b.id, session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl, referredCommittees: [{ house: "shugiin", committee: v }] };
      if (billReferralViolations("bills/221/x.json", "bills/index.json[0]", b, s).length > 0) stopped++;
    }
    assert.equal(stopped, UNKNOWN.length, `${UNKNOWN.length} 形のうち止まったのは ${stopped} 形`);
  });
});

describe("許可リスト: 実データは違反ゼロ（偽陽性が無いことの確認。#1133）", () => {
  test("fixture の経過ページ全部を data/ に書いても違反が出ない", () => {
    const ids = readdirSync(new URL("./fixtures/", import.meta.url))
      .filter((f) => f.startsWith("shugiin-keika-") && f.endsWith(".htm"))
      .map((f) => f.slice("shugiin-keika-".length, -".htm".length));
    for (const id of ids) {
      const b = bill(id);
      assert.deepEqual(billReferralViolations(`bills/${b.session}/${b.id}.json`, "bills/index.json[0]", b, toBillSummary(b)), [], id);
    }
  });
});

describe("許可リスト: 数えていない時期は止まる（#1133）", () => {
  test("数えた期間は 2 つ。1998年は閉じた窓、現在の表は上限なし", () => {
    const periods = countedReferralPeriods();
    assert.equal(periods.length, 2);
    assert.deepEqual(periods[0], { from: "1997-06-17", to: "1998-06-18", countedFrom: periods[0]!.countedFrom });
    assert.equal(periods[1]?.from, "2019-10-04");
    // **上限を置かない**（置くと日次 ETL のたびに窓を伸ばす手作業になる。止めるのは名前であって日付ではない）
    assert.equal(periods[1]?.to, undefined);
  });

  test("数えた最後の付託日（2026-07-23）より後も通る——上限を置いていない", () => {
    // 上限を置くと「次の国会で付託された議案が、正しい名前でも全部止まる」ことになる
    for (const date of ["2026-07-24", "2026-12-31", "2030-01-01"]) {
      assert.equal(referralAllowlistCoversDate(date), true, date);
      assert.equal(isKnownReferralCommittee(date, "shugiin", "内閣"), true, date);
    }
  });

  test("上限が無くても新しい委員会は止まる（止めるのは名前であって日付ではない）", () => {
    // 次の省庁再編で新しい委員会ができたら、その名前が表に無いので止まる
    for (const date of ["2026-07-24", "2030-01-01"]) {
      assert.equal(isKnownReferralCommittee(date, "shugiin", "こども家庭"), false, date);
      assert.equal(isKnownReferralCommittee(date, "shugiin", "大蔵"), false, `${date} 大蔵（1998年の名前）`);
    }
  });

  test("数えていない時期は、正しい委員会名でも通らない（表に根拠が無いので）", () => {
    // 1998-06-19 〜 2019-10-03 の約 21 年（省庁再編を挟む）を数えていない
    for (const date of ["1998-06-19", "1999-01-01", "2005-06-01", "2015-03-10", "2019-10-03"]) {
      assert.equal(referralAllowlistCoversDate(date), false, date);
      assert.equal(isKnownReferralCommittee(date, "shugiin", "内閣"), false, `${date} 内閣`);
      assert.equal(isKnownReferralCommittee(date, "sangiin", "予算"), false, `${date} 予算`);
    }
  });

  test("窓の端はちょうど含む（off-by-one が無い）", () => {
    for (const date of ["1997-06-17", "1998-06-18", "2019-10-04", "2026-07-23"]) {
      assert.equal(referralAllowlistCoversDate(date), true, date);
    }
    // 1998年の窓は閉じている。現在の表は下限だけ
    for (const date of ["1997-06-16", "1998-06-19", "2019-10-03"]) {
      assert.equal(referralAllowlistCoversDate(date), false, date);
    }
  });

  test("1998年の旧称は1998年でだけ通る（現在の時期では通らない）", () => {
    // 2001 年の省庁再編の前後で委員会が別物。どちらも原文で、統合しない
    for (const [house, name] of [["shugiin", "大蔵"], ["shugiin", "逓信"], ["sangiin", "国民福祉"], ["sangiin", "労働・社会政策"]] as const) {
      assert.equal(isKnownReferralCommittee(OLD, house, name), true, `1998 ${house} ${name}`);
      assert.equal(isKnownReferralCommittee(MODERN, house, name), false, `2026 ${house} ${name}`);
    }
  });

  test("現在の名前は1998年では通らない（当時は存在しない）", () => {
    for (const [house, name] of [["shugiin", "財務金融"], ["shugiin", "厚生労働"], ["sangiin", "外交防衛"], ["sangiin", "財政金融"]] as const) {
      assert.equal(isKnownReferralCommittee(MODERN, house, name), true, `2026 ${house} ${name}`);
      assert.equal(isKnownReferralCommittee(OLD, house, name), false, `1998 ${house} ${name}`);
    }
  });

  test("中黒の有無を正規化していない（`外交・防衛` と `外交防衛` は別の名前）", () => {
    // 参議院は 1998 年に「外交・防衛」、2019 年以降は「外交防衛」と記録している。どちらも原文
    assert.equal(isKnownReferralCommittee(OLD, "sangiin", "外交・防衛"), true);
    assert.equal(isKnownReferralCommittee(OLD, "sangiin", "外交防衛"), false);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "外交防衛"), true);
    assert.equal(isKnownReferralCommittee(MODERN, "sangiin", "外交・防衛"), false);
    for (const [a, b] of [["財政・金融", "財政金融"], ["文教・科学", "文教科学"], ["経済・産業", "経済産業"]] as const) {
      assert.equal(isKnownReferralCommittee(OLD, "sangiin", a), true, a);
      assert.equal(isKnownReferralCommittee(MODERN, "sangiin", b), true, b);
      assert.equal(isKnownReferralCommittee(MODERN, "sangiin", a), false, `${a} が現在の時期で通る`);
    }
  });

  test("検査: 数えていない時期の付託は、正しい名前でも違反になる", () => {
    const b: Bill = { id: "150-閣法-1", session: 150, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("X"), referral: { shugiin: { date: "2000-01-01", committee: "内閣" } } };
    const s: BillSummary = { id: b.id, session: 150, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl, referredCommittees: [{ house: "shugiin", committee: "内閣" }] };
    assert.match(billReferralViolations("bills/150/x.json", "bills/index.json[0]", b, s).join("\n"), /2000-01-01/);
  });

  /**
   * **日付の無い `committee` を止めているのは `dataset.ts` の `e.date !== undefined &&` である。**
   *
   * **この検査は「予備付託の欄」で測る。** 本付託で測ると**別の検査に相乗りしてしまい、
   * ガードを外しても落ちない**（2026-09-30 の #1136 レビューが実測。**外して 61/61 緑だった**）:
   *   - `referredCommittees` を埋めると、**一覧の行を単独で見るループ**（`dataset.ts` の
   *     `referredCommittees[i]`）が日付を引けずに違反を出す
   *   - 埋めないと、**原本から導き直して突き合わせる検査**が `does not match` を出す
   *
   * **予備付託はどちらにも触らない**（一覧に載らないので導出にも現れない）ので、
   * **違反がちょうど 1 件**になり、その 1 件はガードからしか出ない。
   * **だから件数まで固定する**——`assert.match` だけだと、また別の検査の文字列を拾いうる。
   */
  test("検査: 日付の無い committee も止まる（予備付託で測る。他の検査に相乗りしない）", () => {
    const b: Bill = { id: "221-閣法-3", session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: keika("X"), referral: { shugiinPreliminary: { committee: "内閣" } } };
    // 一覧は空。予備付託は一覧に載らないので、これが原本と一致した状態である
    const s: BillSummary = { id: b.id, session: 221, kind: "閣法", house: "shugiin", title: "T", sourceUrl: b.sourceUrl };
    const v = billReferralViolations("bills/221/x.json", "bills/index.json[0]", b, s);
    assert.equal(v.length, 1, `ガードだけが出す 1 件であること: ${JSON.stringify(v)}`);
    assert.match(v[0]!, /referral\.shugiinPreliminary\.committee/);
    assert.match(v[0]!, /no date/);
    // 同じ形で日付を足せば違反は消える（この検査が日付だけを見ていることの裏。恒真でない）
    const ok: Bill = { ...b, referral: { shugiinPreliminary: { date: "2026-03-05", committee: "内閣" } } };
    assert.deepEqual(billReferralViolations("bills/221/x.json", "bills/index.json[0]", ok, s), []);
  });

  /**
   * **パーサ側のガード**（`shugiin-bills.ts` の `date !== undefined &&`）も別に測る。
   * **検査側だけ直しても、パーサのガードは無検査のまま残る。**
   *
   * 実ページの付託欄から**日付だけを消す**（委員会名は残す）。
   * 素の実装は「照合できないので committee にしない」＝ `unknownText` に入れる。
   */
  test("パーサ: 日付の無い付託先は committee にならない（日付だけを消して測る）", () => {
    const html = fixture("shugiin-keika-1DE1582").replace(
      /(衆議院付託年月日／衆議院付託委員会<\/span><\/TD>\s*<TD[^>]*>(?:<span[^>]*>)?\s*)令和 8年 3月 6日/,
      "$1",
    );
    const b = parseShugiinBill(html, keika("1DE1582"));
    assert.equal(b.referral?.shugiin?.date, undefined, "日付の削除が当たっていない");
    assert.equal(b.referral?.shugiin?.committee, undefined, "日付が無いのに committee として出ている");
    assert.equal(b.referral?.shugiin?.unknownText, "外務");
    // 一覧にも載らない
    assert.deepEqual(toBillSummary(b).referredCommittees, [{ house: "sangiin", committee: "外交防衛" }]);
  });

  test("パーサ: 数えていない時期では委員会名を出さず unknownText に入れる", () => {
    // 第142回の fixture の**付託日だけ**を、数えていない時期に書き換える（平成10年 → 平成12年）
    const html = fixture("shugiin-keika-5516").replace(
      /(衆議院付託年月日／衆議院付託委員会<\/span><\/TD>[\s\S]*?)平成10年/,
      "$1平成12年",
    );
    const b = parseShugiinBill(html, keika("5516"));
    assert.equal(b.referral?.shugiin?.date, "2000-03-11", "付託日の書き換えが当たっていない");
    assert.equal(b.referral?.shugiin?.committee, undefined);
    assert.equal(b.referral?.shugiin?.unknownText, "内閣");
    // 参の欄は 1998 年のままなので、そちらは通る（**欄ごとに日付で判定している**ことの確認）
    assert.equal(b.referral?.sangiin?.committee, "労働・社会政策");
    assert.deepEqual(toBillSummary(b).referredCommittees, [{ house: "sangiin", committee: "労働・社会政策" }]);
  });

  test("運営側への知らせ: 未確認の付託先だけを、議案 id・欄・原文で挙げる", () => {
    const unknown = parseShugiinBill(withShugiinReferral("1DE1582", "新しい特別"), keika("1DE1582"));
    assert.deepEqual(unknownReferrals(unknown), [`${unknown.id} shugiin "新しい特別"`]);
    const note = parseShugiinBill(withShugiinReferral("1DE1582", "審査省略"), keika("1DE1582"));
    assert.deepEqual(unknownReferrals(note), [], "「審査省略」は数えて分かっている文言");
    assert.deepEqual(unknownReferrals(bill("1DE1582")), []);
  });
});
