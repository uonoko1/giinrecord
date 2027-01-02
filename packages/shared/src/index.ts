/**
 * Shared data model for 議員レコード.
 * Every record carries `sourceUrl` — the primary source it was transcribed from.
 * The site renders facts only; nothing here encodes an evaluation.
 */

export type House = "sangiin" | "shugiin";

/* ---------- 議会（Assembly、Issue #156。docs/research/local-assemblies.md「DATA_CONTRACT 拡張の素案」を正式化） ---------- */

/**
 * 議会の階層。`House` は国会の院の意味のまま残し（既存 JSON の後方互換）、地方議会は `House` を増やさず Assembly で表す。
 * national: 国会（参議院・衆議院）、prefectural: 都道府県議会、municipal: 市区町村議会。
 */
export type AssemblyKind = "national" | "prefectural" | "municipal";

/** 国会の2議会の id。`diet-${House}`。 */
export type DietAssemblyId = "diet-sangiin" | "diet-shugiin";

/**
 * 議会 id。国会は `diet-sangiin` / `diet-shugiin`、都道府県は `pref-{団体コード上2桁}`（例 pref-04 宮城）、
 * 市区町村は `city-{団体コード5桁}`（例 city-33100 岡山市）。団体コードは `districts/municipalities.json` の code と同じ体系。
 * URL は `/assemblies/{assemblyId}/`。
 */
export type AssemblyId = DietAssemblyId | `pref-${string}` | `city-${string}`;

/** `data/assemblies/index.json` の1行。名称・出典は議会の公式サイトの原文。評価は持たない。 */
export interface Assembly {
  id: AssemblyId;
  kind: AssemblyKind;
  /** 議会の名称（例「参議院」「宮城県議会」「岡山市議会」） */
  name: string;
  /** 都道府県の団体コード上2桁（prefectural / municipal のとき）。national には無い */
  prefCode?: string;
  /** 議会の公式ページ（名簿・会議結果の入口）。地方議会のレコードはこのホストを sourceUrl に持つ */
  sourceUrl: string;
}

/**
 * Stable internal id. Never derived from name (names change).
 * 参院は名簿のプロフィール id（例 "m_000123"）、衆院は "h_" 接頭辞の id（例 "h_000123"、#71）。接頭辞で院が分かる。
 */
export type MemberId = string; // e.g. "m_000123" (参院), "h_000123" (衆院)。地方議会は "p_{prefCode}_…"（#156）で id 空間を分ける

export interface Member {
  id: MemberId;
  name: string;        // 公式表記（例: "藤川 政人"）。通称使用者は通称（投票ページの表記と一致）
  legalName?: string;  // 通称使用者の本名（名簿の "[本名]" 行）。通称と同じなら省略
  kana: string;        // ふりがな
  house: House;
  /** 所属議会（#156）。国会の名簿パーサは付けず、集約（buildDataset）が house から `diet-{house}` を補う。地方議会の名簿は必ず付ける */
  assemblyId?: AssemblyId;
  /** Membership periods; a member can move between groups/houses. */
  terms: MemberTerm[];
  /** 衆院だけ。議員一覧で確かめた会派の変更（新しい順）。`terms` の会派はその回次の最後のものなので、ある日の会派はこれで決める */
  groupChanges?: GroupChange[];
  /** 最新回次の名簿に載っているか（辞職・任期満了で名簿から消えた人は false）。回次をまたいで統合したときに付く。 */
  current?: boolean;
  /** 衆院の元職だけ。最後に載っていた議員一覧の「…現在」の日付（ISO）。在職の終わりの日ではない（#1045） */
  lastListedAsOf?: string;
  /** 衆院の元職だけ。名簿から外れた理由と日を一次資料で確かめられた人にだけ付く（#1045） */
  departure?: MemberDeparture;
  sourceUrl: string;   // 衆参の議員一覧・プロフィール
  /** 本人のページ。国会は参院だけ（名簿の氏名のリンク先）で、元職のページは参院が消すので開けない。個人のページの無い地方議会では名簿の URL（`sourceUrl` と同じ） */
  profileUrl?: string;
}

/** 会派の変更。変わった日そのものは公表されないので、前後の「確かめた日」を持つ。間の日の会派は決められない。 */
export interface GroupChange {
  from: string;
  to: string;
  /** `from` に居たと確かめた最後の日（ISO。議員一覧の「…現在」か会議録の発言の日）。確かめた日が無ければ省略 */
  lastSeen?: string;
  /** `to` に居たと確かめた最初の日（同上） */
  firstSeen: string;
}

/** 名簿から外れた理由と日。`reasonText` は一次資料の語。 */
export interface MemberDeparture {
  date: string;        // ISO date
  reasonText: string;
  sourceName: string;
  sourceUrl: string;
}

/** Lightweight row for `data/members/index.json` (search / list). See docs/DATA_CONTRACT.md. */
export interface MemberSummary {
  id: MemberId;
  name: string;
  kana: string;
  house: House;
  /** 所属議会（`assemblies/index.json` の id。国会は `diet-{house}`）。#156 */
  assemblyId: AssemblyId;
  group: string;       // 名簿上の会派表記（参院は略称）
  district: string;
  termEnd?: string;    // ISO date
  /** 最新回次の名簿に載っているか。false は元職（辞職・任期満了）。事実であって評価ではない。 */
  current: boolean;
  counts: { rollcalls: number; bills: number; speeches: number; questions: number };
}

export interface MemberTerm {
  house: House;
  group: string;       // 会派（例: "自由民主党・無所属の会"）
  district: string;    // 選挙区（例: "愛知", "比例"）
  from: string;        // ISO date
  to?: string;         // ISO date, undefined = current
  sessionFrom: number; // 国会回次
  sessionTo?: number;
  /** 当選回数（衆院名簿「当選回数」列。参院名簿には無い）。その院での回数の数値 */
  timesElected?: number;
  /** 当選回数欄の原文が数値だけでないとき（例「1（参2）」= 他院での当選を併記）。数値だけなら省略 */
  timesElectedText?: string;
}

export type BillKind = "閣法" | "衆法" | "参法" | "予算" | "条約" | "承認" | "決議" | "その他";

/**
 * 議案（衆参の議案情報から）。`data/bills/{session}/{id}.json`（docs/DATA_CONTRACT.md）。
 * 氏名・会派名・議決はすべて議案ページの原文。`shugiinGroupStance` だけが会派単位の記録（推定）で、
 * 個人の賛否を表すものではない。RollCall には入れない。
 */
export interface Bill {
  id: string;          // `{提出回次}-{種別原文}-{番号}`（例 "221-衆法-1"）。番号の無い議案（決算・承諾など）は番号の代わりに、載った回次のうち最も早い経過ページの id
  /** 番号の無い議案が、後の回次の経過ページから持っていた id（#1644）。以前のデータの id からこの議案を引ける。無ければ省略 */
  mergedIds?: string[];
  session: number;     // 提出回次
  kind: BillKind;
  /** 議案情報の種別の原文（例「決算」「ＮＨＫ決算」「承諾」）。kind に対応が無く その他 にしたとき原文を残す。kind と同じなら省略 */
  kindText?: string;
  number?: number;
  title: string;
  /** この議案ページを公開している院（sourceUrl のドメインと一致） */
  house: House;
  submitters?: MemberId[];   // 議員立法の提出者（事実。名簿に名寄せできた人だけ）
  supporters?: MemberId[];   // 議員立法の賛成者（事実。名簿に名寄せできた人だけ）
  submitterText?: string;    // 「議案提出者」欄の原文（例: "落合　貴之君外四名", "内閣", "国土交通委員長"）
  /** 「議案提出者一覧」の氏名（原文から「君」を除いたもの。事実）。欄が無い（閣法・参法）なら省略 */
  submitterNames?: string[];
  /** 「議案提出の賛成者」の氏名（同上）。欄はあるが空なら [] */
  supporterNames?: string[];
  /** 「議案提出会派」（原文の会派名） */
  submitterGroups?: string[];
  /** 議案受理年月日（各院）。ISO */
  received?: { shugiin?: string; sangiin?: string };
  /** 一覧ページの「審議状況」の原文（例「成立」「衆議院で閉会中審査」「本院議了」） */
  status?: string;
  /** 各院の審議結果の原文（可決・否決・修正・承認・閉会中審査 …）と公布日・法律番号 */
  result?: { sangiin?: string; shugiin?: string; promulgated?: string; lawNumber?: string };
  /**
   * 【推定】衆議院審議時の会派態度（経過ページ「衆議院審議時会派態度／賛成会派／反対会派」の原文）。
   * 衆議院の本会議で議員ごとの賛否が記録されるのは記名投票だけなので、ほかの採決の個人の賛否はここから推定するしかない。事実（参院の個人票）とは型で分ける。
   */
  shugiinGroupStance?: ShugiinGroupStance;
  /** 付託の記録（#1133）。経過ページの「○議院付託年月日／○議院付託委員会」の原文。欄が空なら省略 */
  referral?: BillReferral;
  sourceUrl: string;
}

/**
 * 議案が **どこに付託されたと記録されているか**（#1133）。**分野ではない。**
 *
 * **私たちは分野を判定しない。** 一次資料（衆院 経過ページ）の
 * 「衆議院付託年月日／衆議院付託委員会」などの欄に **書かれている文字列をそのまま**持つ。
 * 「環境影響評価法だから環境分野」のような読み替えはしない。
 *
 * **院ごとに分ける。** 同じ議案でも衆と参で記録されている名前が違う
 * （実測: 所得税法等改正案は衆「財務金融」・参「財政金融」、条約は衆「外務」・参「外交防衛」）。
 * **どちらかに寄せると、一次資料に無い名前をその院に付けることになる**ので寄せない。
 *
 * **予備付託は本付託と別の欄**として持つ（ページも別の行に書いている）。混ぜると
 * 「予算」に 2 回付託されたように見える。
 */
export interface BillReferral {
  shugiinPreliminary?: BillReferralEntry;
  shugiin?: BillReferralEntry;
  sangiinPreliminary?: BillReferralEntry;
  sangiin?: BillReferralEntry;
}

/**
 * 付託の 1 欄分（#1133）。「日付 ／ 付託先」の原文を分けたもの。
 *
 * **`committee` は一次資料の文字列そのまま。** 「委員会」の語を足さない
 * （実測: ページは「外務」「決算行政監視」「政治改革に関する特別」と書く。「外務委員会」とは書かない）。
 * 常任委員会・特別委員会・審査会（「憲法審査会」）をページが区別していないので、私たちも区別しない。
 *
 * **`noteText` は付託先の位置に書かれた、付託先でない文言**（実測: 「審査省略」）。
 * **これを `committee` に入れてはいけない**——「審査省略委員会に付託された」という事実は存在しない。
 * 委員会付託を省略したという記録なので、原文のまま別の欄に置く。
 */
export interface BillReferralEntry {
  /** 付託年月日（ISO）。欄が空なら省略 */
  date?: string;
  /**
   * 付託先の原文。**その回次・その院で実際に記録されていたと数えた名前だけ**が入る
   * （`packages/etl/src/sources/bill-referral-committees.ts` の許可リスト）。
   * **数えていない値はここに入らない**（`unknownText` へ）。
   */
  committee?: string;
  /** 付託先の位置に書かれた、**委員会でないと数えて分かっている**文言の原文（「審査省略」「審査省略要求」） */
  noteText?: string;
  /**
   * 付託先の位置に書かれた、**まだ数えていない**値の原文（#1133）。
   *
   * **これは「委員会名」ではない。** 新しい委員会かもしれないし、欄の切り出しの誤りかもしれない。
   * **どちらか分からないので委員会名としては出さない**（`BillSummary.referredCommittees` に載らず、
   * `validateDataset` が違反にする）。**原文は捨てない**——記録が在ったことは事実なので残す。
   *
   * **この欄に値が入るのは、私たちの表が一次資料に追いついていないときだけ**である。
   * 入っていたら、全数を数え直して許可リストを直す（`docs/research/bill-referral.md` の 8 節）。
   */
  unknownText?: string;
}

/** 会派単位の態度（推定の材料）。会派名は原文。`unanimous` はページが「全会一致」と書いているときだけ true（反対会派が空でも推論しない）。 */
export interface ShugiinGroupStance {
  /** 「衆議院審議時会派態度」の原文（多数・少数・全会一致） */
  stanceText: string;
  yes: string[];
  no: string[];
  unanimous?: boolean;
  /** 同じページの「衆議院審議終了年月日」（ISO）。本会議で議決した日。欄が空なら省略 */
  date?: string;
}

/** Row of `data/bills/index.json`（議案一覧用）. */
export interface BillSummary {
  id: string;
  session: number;
  kind: BillKind;
  house: House;
  title: string;
  status?: string;
  /**
   * 付託先として **記録されている** 名前（#1133）。**分野ではない。**
   *
   * **本付託だけ**（予備付託は `Bill.referral` に在る。一覧で二重に数えないため）。
   * **付託先でない文言（「審査省略」）は入らない。** 記録が無い議案はこの欄ごと持たない
   * （**「分野なし」という値は持たない**——「分野が無い」と「読めなかった」を値で混ぜない）。
   * 並びは 衆 → 参 の順で、院ごとに原文のまま（衆「財務金融」／参「財政金融」を統一しない）。
   */
  referredCommittees?: BillReferredCommittee[];
  sourceUrl: string;
}

/** `BillSummary.referredCommittees` の 1 件（#1133）。どの院の記録かを必ず持つ（院で名前が違うため）。 */
export interface BillReferredCommittee {
  house: House;
  /** 一次資料の原文。「委員会」を足さない */
  committee: string;
}

/**
 * Row of `data/bills/by-session.json`（#411）: 院・回次ごとの議案の件数。`bills/index.json` から機械的に導く。
 * `/coverage` は議案の `house` と `session` しか使わないのに全件（gzip 55KB）を読んでいたので、
 * 件数だけの集計を別ファイルにした。件数が 0 の (house, session) の行は書かない（行が無い＝0 件）。
 */
export interface BillSessionCount {
  house: House;
  session: number;
  /** その院・回次の `bills/index.json` の行数（1 以上） */
  count: number;
}

/**
 * Row of `data/members/by-assembly.json`（#441）: 議会ごとの議員の人数。`members/index.json` から機械的に導く。
 * `/`・`/assemblies`・`/coverage` は「議会ごとに何人か」しか使わないのに全件（gzip 40KB）を読んでいたので、
 * 人数だけの集計を別ファイルにした。行は `assemblyId` の昇順（決定的な並び）。
 *
 * **`current` と `total` の 2 つを持つ理由**（この違いは意図的。片方だけにしないこと）:
 * - `current`: `current !== false` の行数。「今この議会にいる人数」。`/` と `/assemblies` はこちらを出す
 *   （元職を足すと参議院が 307 名になり**定数248を超える**。#351/#355）。
 * - `total`: その議会の全行数（元職を含む）。「何を収録しているか」なので `/coverage` はこちらを出す。
 *
 * 0 人の議会の行は書かない（行が無い＝0 人）。
 */
export interface MemberAssemblyCount {
  assemblyId: AssemblyId;
  /** `current !== false` の行数（現職）。0 以上（全員元職なら 0 になりうる） */
  current: number;
  /** その議会の `members/index.json` の行数（元職を含む）。1 以上 */
  total: number;
}

export type VoteValue = "賛成" | "反対" | "投票なし";

/**
 * 地方議会の表決値（#156）。国会の `VoteValue` には触れず、凡例（○×議欠－棄白、簡易／起立 …）を**原文のまま**保持する。
 * - `raw`: 表決結果表のセルの原文（例「○」「×」「欠」「－」「議」）。
 * - `legend`: その議会の凡例での意味の原文（例「賛成」「反対」「欠席」「議場に不在」「議長」「棄権」「白票」）。
 * - `mapped`: 国会の VoteValue に機械的に対応づけられるときだけ（○→賛成、×→反対、欠席・退席・除斥・議長など「票を投じていない」ことが凡例から読めるとき→投票なし）。
 *   凡例から読めなければ省略し、推定しない。表示は必ず raw と legend を添え、mapped だけを出さない（欠席と棄権を区別している事実を消さない）。
 */
export interface LocalVote {
  raw: string;
  legend: string;
  mapped?: VoteValue;
}

/** 本会議の採決のうち、議員ごとの票が公表されたもの 1 件。 */
export interface RollCall {
  id: string;          // 参院 "221-0724-v001"、衆院 "221-0313-h001"
  /** 衆議院の記名投票（会議録から）だけに付く。無ければ参議院 */
  house?: "shugiin";
  session: number;
  date: string;        // ISO date
  title: string;       // 案件名（原文）
  /** 参院 議案情報の議案ページ（議案要旨・提出法律案・経過）。ETL がその回次の議案情報を取得した採決で、1 件に決まるものだけ */
  billUrl?: string;
  /** 衆院だけ。採決にかかった議案（`Bill.id`）。件名・回次・受理日で 1 件に決まるものだけ */
  billIds?: string[];
  /** 衆院は無効票を含む総数なので、yes + no より多いことがある */
  totals: { total: number; yes: number; no: number };
  /** Per-group tallies as published (事実). 衆院の会議録には会派が無いので空 */
  groups: { group: string; size: number; yes: number; no: number }[];
  /** Per-member votes (事実). 衆院の `group` は空文字（会議録に会派が無い） */
  votes: { memberId: MemberId; nameText: string; group: string; value: VoteValue }[];
  sourceUrl: string;
}

/**
 * 内閣総理大臣の指名の投票 1 回分（`nominations.json` の 1 行）。決選投票は別の 1 回。
 * 賛否ではなく、だれの氏名を書いたかの記録なので、`RollCall` にも賛否の集計にも入れない。
 */
export interface Nomination {
  id: string;          // 参院は投票結果 PDF の名前 "221-0218-v001"、衆院 "221-0218-n001"
  house: House;
  session: number;
  date: string;        // ISO date
  title: string;       // 原文（例「内閣総理大臣の指名（１回目の投票）」）
  /** 投票総数 */
  total: number;
  /** 公表された得票（事実。公表の順）。`ballot` は氏名、または「無効」「白票」 */
  tallies: { ballot: string; count: number }[];
  /** 議員ごとの投票（事実。公表の順）。氏名の載っていない議員は、理由が書かれていないので行を作らない。衆院の `group` は空文字 */
  votes: { memberId: MemberId; nameText: string; group: string; ballot: string }[];
  /** 結果について一次資料に書かれた文（原文）。書かれていなければ省略 */
  outcomeText?: string;
  sourceUrl: string;
}

export interface Speech {
  id: string;          // NDL speechID
  session: number;     // 会議録の回次（API の session）
  memberId?: MemberId;
  speakerText: string;
  group?: string;
  position?: string;
  house: House;
  meeting: string;     // 会議名
  date: string;
  excerpt: string;     // 冒頭の抜粋（要約はしない）
  chars: number;
  sourceUrl: string;   // 会議録の該当発言URL
}

/**
 * 質問主意書（衆参の質問答弁情報から。Issue #106）。事実のみ: 提出者・件名・提出日・答弁書受領日・本文URL はページの原文。
 * 衆院は経過ページ（itdb_shitsumon.nsf/html/shitsumon/{回次}{番号3桁}.htm、Shift_JIS）、参院は詳細ページ（joho1/kousei/syuisyo/{回次}/meisai/m{回次}{番号3桁}.htm）。
 * ファイルには書かず、名寄せ済みの提出者の timeline（QuestionEntry）にだけなる。
 */
export interface Question {
  /** `{回次}-{house}-{番号}`（例 "221-shugiin-1", "221-sangiin-12"）。衆参で番号が独立なので house を含める */
  id: string;
  session: number;
  number: number;
  house: House;
  title: string;
  /** 提出日（衆院「質問主意書提出年月日」／参院「提出日」）。ISO */
  date: string;
  /** 提出者欄の原文（例「緒方 林太郎君」）。全角空白は半角1つに寄せる */
  submitterText: string;
  /** 提出者の氏名（原文から「君」を除いたもの）。両院とも現行ページでは1人 */
  submitterNames: string[];
  /** 名簿に名寄せできた提出者（memberId）。できなければ省略 */
  submitters?: MemberId[];
  /** 衆院 経過ページの「会派名」（原文。同姓同名の分離に使う）。参院の詳細ページには無い */
  group?: string;
  /** 衆院 一覧・経過ページの「経過状況」の原文（例「答弁受理」）。参院には無い */
  status?: string;
  /** 答弁書受領日（衆院「答弁書受領年月日」／参院「答弁書受領日」）。ISO。空欄なら省略（推定しない） */
  answerDate?: string;
  /** 質問本文（HTML）の URL */
  questionUrl?: string;
  /** 答弁本文（HTML）の URL。答弁書が無ければ省略 */
  answerUrl?: string;
  /** 衆院 経過ページ／参院 詳細ページ */
  sourceUrl: string;
}

/**
 * 出典が「どの院の、どんな記録のために引いたか」（#339）。
 * 議員ページはこれで出典を絞る——衆院議員のページに参院の議員一覧を出さないため。
 * `house: "both"` は院をまたぐ出典。**最初の実例は `cabinet`（官邸の閣僚等名簿、#1152）**
 * ——**大臣・副大臣・大臣政務官は衆参どちらからも出る**ので、名簿 1 ページに両院の議員が載っている
 * （実測 2026-09-30: 134 行のうち 衆 103 / 参 31）。
 */
export type SourceHouse = "sangiin" | "shugiin" | "both";
/**
 * roster=議員一覧 / vote=投票結果 / speech=会議録(発言) / committee=会議録(委員会) /
 * bill=議案情報 / question=質問主意書 / cabinet=官邸の閣僚等名簿（#1152） / nomination=内閣総理大臣の指名の投票
 */
export type SourceKind = "roster" | "vote" | "speech" | "committee" | "bill" | "question" | "cabinet" | "nomination";

export interface DatasetSource {
  name: string;
  url: string;
  fetchedAt: string;
  house: SourceHouse;
  kind: SourceKind;
}

/** `diet-sessions.json` の1行。衆議院「国会会期一覧」に載る回次。 */
export interface DietSession {
  session: number;
  /** 召集日（ISO） */
  convened: string;
}

/** `misfiled-rollcalls.json` の1行。一次資料が載せた回次の会期に日付が無いので、`rollcalls/` に載せない採決。 */
export interface MisfiledRollCall {
  id: string;
  /** 一次資料が載せた回次 */
  session: number;
  date: string;
  title: string;
  sourceUrl: string;
  /** その日付の会期の回次。会期一覧より前の日付なら省略 */
  heldInSession?: number;
}

export interface DatasetMeta {
  fetchedAt: string;   // ISO datetime
  sources: DatasetSource[];
  sessions: number[];
}

/** `data/members/{id}.json`: the member plus every record of theirs, newest first (docs/DATA_CONTRACT.md). */
/**
 * `members/{id}.json`。
 *
 * **`timeline` に `speech` 行は入らない（Issue #242）**。発言は `members/{id}/speeches.json`
 * （`MemberSpeeches`）に分けてあり、議員ページは発言タブを開いたときに実行時 fetch する。
 * 分けた理由は「ファイルを分ける」ためではなく**プリレンダーをやめる**ためで、
 * `ssr: false` のプリレンダーは折りたたんだ回次も含め timeline を全件 HTML に焼き込むので
 * （#263 の実測: HTML は元 JSON の 2.15 倍）、timeline に置いたままでは分割しても転送量が変わらない。
 * 件数は `MemberSummary.counts.speeches` に残るので、発言を取りに行く前でも件数は出せる。
 */
export interface MemberDetail extends Member {
  timeline: TimelineEntry[];
}

/**
 * `members/{id}/speeches.json`（Issue #242）。その議員の発言だけを日付降順（timeline と同じ並び）で持つ。
 * 発言のある議員だけファイルを作る（0 件の議員のファイルは作らない。無い＝0 件）。
 * 行数は `MemberSummary.counts.speeches` と一致する（`validateDataset` の不変条件）。
 */
export interface MemberSpeeches {
  id: MemberId;
  speeches: SpeechEntry[];
}

export type VoteEntry = {
  kind: "vote";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  date: string;
  rollCallId: string;
  title: string;
  value: VoteValue;
  /** 公表された集計をそのまま文字列にしたもの（例: "賛成 150・反対 90"）。可否の判定・評価はしない。 */
  result: string;
  /** その採決でその会派の多数票（賛成票>反対票なら賛成、同数なら undefined）。 */
  groupValue?: VoteValue;
  sourceUrl: string;
};
/** 議員立法でのその人の立場（議案ページの原文に基づく事実）。参法の「発議者」は 提出者。 */
export type BillRole = "提出者" | "賛成者";
export type BillEntry = {
  kind: "bill";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  /** 参議院への提出日（議案ページ「提出日」）。 */
  date: string;
  billId: string;
  title: string;
  role: BillRole;
  /** 議案ページ「発議者」欄の原文（例「打越さく良君 外9名」）。外N名の氏名は公表されていないので、人数の事実だけをここで示す。 */
  submitterText?: string;
  /** 審議状況（議案ページの経過のうち最新のものを「段階名 議決の原文」で）。 */
  status?: string;
  /**
   * 付託の記録（#1377 / S-01）。`billId` の `Bill.referral`（data/bills）をそのまま写したもの。
   * 委員会名は一次資料の原文で、分野への言い換えはしない。欄が 1 つも無い議案は省略（「記録なし」という値は持たない）。
   */
  referral?: BillReferral;
  sourceUrl: string;
};
export type SpeechEntry = {
  kind: "speech";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  date: string;
  speechId: string;
  meeting: string;
  excerpt: string;
  chars: number;
  /** 会議録の speakerPosition をそのまま（例: "議長", "国土交通大臣", "財政金融委員長"）。議員としてではなく役職として行った発言の事実。無ければ省略 */
  position?: string;
  sourceUrl: string;
};
/**
 * 【推定】所属会派の態度（衆院のみ）。衆議院の本会議で議員ごとの賛否が記録されるのは記名投票だけなので、Bill.shugiinGroupStance（経過ページの
 * 「賛成会派／反対会派」の原文）のうち、その議員が議決の日に居た会派が載っている議案だけを行にする。
 * 記録されるのは会派（group）の態度であり、本人の賛否ではない。`estimated: true` を常に持ち、VoteEntry（事実）とは型で分ける。
 */
export type StanceEntry = {
  kind: "stance";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  estimated: true;
  /** 衆議院の議案受理年月日（Bill.received.shugiin）。 */
  date: string;
  billId: string;
  title: string;
  /** その議員が所属していた会派（名簿の正式名称。賛成会派／反対会派の原文と同じ表記）。 */
  group: string;
  /** 会派が「賛成会派」「反対会派」のどちらに載っていたか。 */
  stance: "賛成" | "反対";
  /** 「衆議院審議時会派態度」の原文（多数・少数・全会一致）。 */
  stanceText: string;
  /** 一覧ページの「審議状況」の原文。 */
  status?: string;
  sourceUrl: string;
};
/** 質問主意書の提出（事実。衆参の質問答弁情報から。Issue #106）。date は提出日。 */
export type QuestionEntry = {
  kind: "question";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  date: string;
  questionId: string;
  title: string;
  /** 提出者欄の原文（例「緒方 林太郎君」）。 */
  submitterText?: string;
  /** 衆院「経過状況」の原文（例「答弁受理」）。参院には無い。 */
  status?: string;
  /** 答弁書受領日（ISO）。無ければ省略。 */
  answerDate?: string;
  /** 答弁本文（HTML）の URL。無ければ省略。 */
  answerUrl?: string;
  /** 衆院 経過ページ／参院 詳細ページ。 */
  sourceUrl: string;
};
/**
 * 委員会に発議者として出席した事実（国会会議録の委員会冒頭「出席者」欄の「発議者」。Issue #109）。
 * 載るのは**その日に出席した発議者**であり、参法の発議者全員の一覧ではない（「外N名」の氏名は公表されていない）。
 * よって Bill.submitters / BillEntry（提出者）には絶対に入れず、別種の行として記録する。事実（`estimated: false`）だが、
 * Web は「委員会に発議者として出席」と明示し、提出者とは別の表現にする。
 */
export type AttendanceEntry = {
  kind: "attendance";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  estimated: false;
  /** 会議の日付。 */
  date: string;
  /** 会議録情報の speechID（例 "122115007X01420260709_000"）。 */
  meetingId: string;
  /** 会議名＋号（例「農林水産委員会 第14号」）。 */
  meeting: string;
  role: "発議者";
  /** 「本日の会議に付した案件」にあった参法（billId は `{回次}-参法-{番号}`、title は原文）。複数あればどの参法の発議者として出席したかは会議録からは分からないので全部残す。 */
  bills: { billId: string; title: string }[];
  /** 会議録の冒頭情報の URL（kokkai.ndl.go.jp/txt/…）。 */
  sourceUrl: string;
};
/**
 * 委員会等に委員長・理事・委員などとして出席した事実（国会会議録の冒頭「出席委員」「出席者」欄。Issue #244）。
 *
 * **在任期間ではない。** 会議録の出席委員欄に書かれているのは「その日、この役職で出席した」という事実だけで、
 * 就任日・退任日は書かれておらず、欠席した日は載らない。したがって `firstDate` から `lastDate` の間ずっと
 * その役職だったとは言えないし、`firstDate` より前・`lastDate` より後に在任していなかったとも言えない。
 * Web は「委員として出席」「出席 N 回（最初 … / 最新 …）」のように**出席の事実**として表示し、
 * 範囲を意味する表記（「〜」「期間」）は使わない（PO の判断、#244）。
 *
 * 1 行 = 1 人 × 1 回次 × 1 委員会 × 1 役職。役職が変われば（委員 → 理事）別の行になる。
 */
export type CommitteeRoleEntry = {
  kind: "committeeRole";
  /** 国会の回次（採決・議案・会議録・質問の回次）。Web の議員ページが回次ごとに折りたたむ（#103）。 */
  session: number;
  estimated: false;
  /** timeline の並びに使う日付＝**出席した最初の会議の日**（`firstDate` と同じ値）。就任日ではない。 */
  date: string;
  /** 委員会等の名前の原文（例「内閣委員会」「憲法審査会」「予算委員会」）。 */
  committee: string;
  /** 出席委員欄の役職の原文（例「委員長」「理事」「委員」「幹事」「会長」「委員長代理理事」）。丸めない。 */
  role: string;
  /** その回次・その委員会・その役職で出席した会議の回数。 */
  meetings: number;
  /** 出席した最初の会議の日付（ISO）。**就任日ではない。** */
  firstDate: string;
  /** 出席した最新の会議の日付（ISO）。**退任日ではない。** */
  lastDate: string;
  /** firstDate の会議録情報の speechID（例 "121714889X02520250620_000"）。 */
  meetingId: string;
  /** firstDate の会議録の冒頭情報の URL（kokkai.ndl.go.jp/txt/…）。一次資料。 */
  sourceUrl: string;
};
/**
 * 大臣・副大臣・大臣政務官として職に在る事実（首相官邸の閣僚等名簿。Issue #1152。取得と名寄せは #1140）。
 *
 * ## なぜ `session` を持たないか（**既存の 7 種別と違う唯一の点**）
 *
 * **大臣の任免は内閣が行うので、国会の回次と結びつかない。** 名簿に書いてあるのは
 * **内閣の発足日**だけで、「第221回国会の大臣」という括りは一次資料に存在しない。
 * **発足日から回次を逆算すると、一次資料に書かれていない値を作ることになる**ので持たない。
 * Web の `groupBySession` は `session` の無い行を「回次不明」に落とす（#103 からある既存の挙動）。
 *
 * ## なぜ終了日を持たないか（`--act-*`＝記録された値 と `--est-*`＝推定された値 の使い分け）
 *
 * - **「いつから」= 内閣の発足日。名簿に書いてある**（記録された値）。
 * - **「いつまで」は名簿に書かれていない**（#1141 の調査）。次の内閣の発足日からの推定は載せない。
 *   終わった内閣の役職は `past` を持ち、名簿に書いてある日付だけを原文で運ぶ。
 *
 * 1 行 = 1 人 × 1 役職。**兼務は別の行になる**（実測 2026-09-30: 赤澤 亮正が最大 7 行）。
 */
export type CabinetRoleEntry = {
  kind: "cabinetRole";
  estimated: false;
  /** timeline の並びに使う日付＝**内閣の発足日**（名簿に書いてある。就任日の推定ではない）。 */
  date: string;
  /** 名簿のページの区分（閣僚等 / 副大臣 / 大臣政務官）。**役職名から導いた分類ではなく、ページの見出しそのもの。** */
  section: "閣僚等" | "副大臣" | "大臣政務官";
  /** 役職名の原文（例「内閣府特命担当大臣（金融）」「兼内閣府副大臣」）。丸めない・言い換えない。 */
  role: string;
  /** 名簿の日付表記の原文（例「令和８年９月１７日発足」）。 */
  effectiveDateText: string;
  /** 内閣の代（名簿 URL に入る。例 105）。 */
  cabinet: number;
  /** 名簿ページの URL。一次資料。現職は www.kantei.go.jp/jp/{代}/meibo/*.html、終わった内閣は jp/rekidainaikaku/{代}.html。 */
  sourceUrl: string;
  /** 終わった内閣の役職（#1141）と、いまの内閣を退任した人の役職だけに在る。無ければ現職。 */
  past?: PastCabinetRole;
};
/**
 * 終わった内閣の役職に付く欄（首相官邸「歴代内閣」。#1141）。どれも名簿の原文。
 *
 * この欄が在る行の `date` は就任日ではなく「その役職に在ったと名簿から言える日」:
 * `periodText` の日付、無ければ `asOfText`、それも無ければ `effectiveDateText`。
 */
export type PastCabinetRole = {
  /** 例「第2次岸田内閣 改造内閣」。 */
  cabinetName: string;
  /** 名簿がいつの断面か（例「令和5年8月4日現在」）。書かれていない内閣もある。 */
  asOfText?: string;
  /** 本人の在任期間（例「令和４年８月１０日～令和４年１１月１１日」）。書かれている行だけ。 */
  periodText?: string;
};
export type TimelineEntry = VoteEntry | BillEntry | SpeechEntry | StanceEntry | QuestionEntry | AttendanceEntry | CommitteeRoleEntry | CabinetRoleEntry;

/** Row of `data/rollcalls/index.json` (採決一覧用). */
/* ---------- 選挙区（data/districts/、Issue #111 / #112） ---------- */

/** `districts/by-zip.json` の値。名簿の district と同じ表記（"東京" / "鳥取・島根"、"東京4" / "北海道12"）。分割市区町村は候補を全部並べる（推定しない）。 */
export interface ZipDistricts {
  sangiin: string[];
  shugiin: string[];
  /** KEN_ALL の都道府県＋市区町村（「東京都千代田区」、団体コード順。複数にまたがる郵便番号は全部）。#120 より前の月次 ETL の出力には無いので省略可。 */
  municipalities?: string[];
}

/** `districts/municipalities.json` の1行（団体コード順）。`split === shugiin.length > 1`。 */
export interface DistrictMunicipality {
  code: string;
  pref: string;
  city: string;
  /** KEN_ALL の読み（全角カタカナ、「サッポロシチュウオウク」）。2027-01 より前の月次 ETL の出力には無い。 */
  prefKana?: string;
  cityKana?: string;
  shugiin: string[];
  split: boolean;
}

/** `districts/meta.json`（日次の meta.json とは別）。 */
export interface DistrictsMeta {
  fetchedAt: string;
  /** 基準日: KEN_ALL の更新日／区割り改定法の施行日（2022-12-28） */
  asOf: { kenAll: string; shugiinDistricts: string };
  sources: { name: string; url: string; fetchedAt: string }[];
  counts: { zips: number; municipalities: number; shugiinDistricts: number; splitMunicipalities: number };
  splitMunicipalities: { code: string; pref: string; city: string; shugiin: string[] }[];
}

export interface RollCallSummary {
  id: string;
  /** 衆議院の記名投票だけに付く。無ければ参議院 */
  house?: "shugiin";
  session: number;
  date: string;
  title: string;
  totals: { total: number; yes: number; no: number };
  result: string;
  sourceUrl: string;
}

/* ---------- 地方議会のレコード（Issue #157 / #158。最初の議会は宮城県議会 pref-04） ---------- */

/**
 * 地方議会の議員（名簿の原文）。国会と同じ `data/members/index.json` の1行（docs/DATA_CONTRACT.md「地方議会の Web 表示が読む形」）。
 * 国会の MemberSummary と違い `house`（国会の院）は持たず、`counts` は rollcalls だけ（議案・発言・質問主意書は取得していない）。
 * Web は `assemblyId` が `diet-` で始まらないことで地方議員と判定する（`house` は見ない）。
 * id は `p_{prefCode}_{名簿のプロフィールページの slug}`（例 `p_04_meibo_yuzuki`）。氏名からは作らない。
 */
export interface LocalMember {
  id: MemberId;
  assemblyId: AssemblyId;
  /** 名簿の表記（例「柚木 貴光」） */
  name: string;
  /** 名簿のふりがな（例「ゆずき たかみつ」） */
  kana: string;
  /** 名簿（会派別）の会派の正式名称の原文 */
  group: string;
  /** 名簿（選挙区別）の選挙区の原文 */
  district: string;
  /** 名簿のプロフィールページ */
  profileUrl: string;
  /** 名簿に載っている。false は元職（前は載っていて、いまは載っていない）。表決 PDF にだけ出る氏名は members には入れず unmatched.json に載せる */
  current: boolean;
  /** 名簿ページの掲載日（ISO）。名簿の as-of。元職は、最後に載っていた名簿のもの */
  asOf: string;
  /** 元職だけ。その人が載っている名簿を最後に取得した日（JST）。辞めた日ではない */
  lastListedOn?: string;
  /** 元職だけ。その人が載っていない名簿を最初に取得した日（JST） */
  unlistedOn?: string;
  /** いまの名簿から作った id が `id` と違うときだけ、その id。高知の議席番号のように、改選で名簿の id が別の人のものになる県がある */
  rosterId?: string;
  /** 公開を始めたあとに名簿へ載った人だけ。その人がまだ載っていない名簿を最後に取得した日（JST）。この日までの票は付けない */
  notListedOn?: string;
  /** 名簿ページ（議会の公式ホスト） */
  sourceUrl: string;
  counts: { rollcalls: number };
}

/**
 * 地方議員の所属（名簿の掲載日時点の会派・選挙区）。国会の MemberTerm（院・回次・任期）に当たる情報は名簿に無いので持たない。
 * Web の議員ページは `terms` の先頭の行の `group` / `district` を表示する。
 */
export interface LocalMemberTerm {
  group: string;
  district: string;
  /** 名簿の掲載日（ISO） */
  asOf: string;
}

/** 地方議会の議員ページ用（国会と同じ `data/members/{id}.json`）: 議員＋所属＋その人の表決の行（新しい順）。 */
export interface LocalMemberDetail extends LocalMember {
  terms: LocalMemberTerm[];
  timeline: LocalVoteEntry[];
}

/**
 * 地方議会の表決の1行（事実、#158）。`members/{id}.json` の timeline。国会の VoteEntry（value: VoteValue）とは kind で分ける。
 * `vote` は凡例付きの原文（LocalVote）で、国会の値に丸めない。`sessionLabel`・`method`・`result` は議会の公表の原文。
 */
export type LocalVoteEntry = {
  kind: "localVote";
  date: string;
  rollCallId: string;
  title: string;
  vote: LocalVote;
  /** 会期の原文（例「令和7年11月定例会（第398回）」） */
  sessionLabel: string;
  /** 表決方法の原文（例「起立」「簡易」）。無ければ省略 */
  method?: string;
  /** 議決結果の原文（例「可決」）。無ければ省略 */
  result?: string;
  /** 表決結果の PDF／HTML（その議会の公式ホスト） */
  sourceUrl: string;
};

/** `data/assemblies/{assemblyId}/sessions.json` の1行（その議会の会期一覧、新しい順。#158）。 */
export interface AssemblySession {
  /** 議会内で一意（宮城は通算回次「398」） */
  id: string;
  /** 会期の原文（例「令和7年11月定例会（第398回）」） */
  label: string;
  /** その会期の最終議決日（ISO） */
  date: string;
  /** その会期の表決件数 */
  rollcalls: number;
  /** 会期の表決結果ページ */
  sourceUrl: string;
  /** 取得日時（ISO） */
  fetchedAt: string;
}

/** 表決方法（PDF の原文と、その PDF の凡例での意味の原文。例 raw「簡易」legend「簡易表決(異議の有無を諮る)」）。 */
export interface LocalVoteMethod {
  raw: string;
  legend: string;
}

/**
 * 地方議会の本会議の表決（議案1件）。`data/assemblies/{assemblyId}/rollcalls/{sessionId}/{id}.json`。
 * すべて表決 PDF の原文。id は `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案種別}-{議案番号}`（同じ会期に議決日が複数あっても一意）。
 */
export interface LocalRollCall {
  id: string;
  assemblyId: AssemblyId;
  /** 議会内で一意な会期の id（宮城は通算回次「398」） */
  sessionId: string;
  /** 会期の原文（例「令和7年11月定例会（第398回）」） */
  sessionLabel: string;
  /** 議決日（ISO） */
  date: string;
  /** 議案種別の原文（「知事提出議案」「発議案」「意見書案」「請願」…） */
  kind: string;
  /** 議案等番号の原文（「132」「398の1」「第１号」）。徳島の番号の無い行（動議）は番号欄の原文「-」 */
  number: string;
  /** 件名の原文 */
  title: string;
  /** 表決方法（PDF にその欄があるときだけ。宮城はあり、徳島は無い＝推定しない） */
  method?: LocalVoteMethod;
  /** 委員会審査結果の原文（「可決」「－」「-」。徳島の PDF にだけある欄） */
  committeeResult?: string;
  /**
   * 付託先委員会の原文（島根の「付託委員会」欄。#221）。1 議案が複数の委員会に付託されることがある
   * （予算案は 4 常任委員会すべて）ので配列で、PDF の並び順のまま全部残す（1 つに丸めない）。
   * 委員会付託を省略した議案はその欄の原文（島根は「ー」）だけが入る。欄の無い議会では省略
   */
  referredCommittees?: string[];
  /** 議決結果の原文（「可決」「否決」「採択」…）。**一次資料のその欄が空なら空**（`resultAbsent` を参照） */
  result: string;
  /**
   * 議決結果の欄の原文が「〃」（上の行と同じ）だったときだけ、その原文（#1609。高知）。`result` は上の行から継いだ結果。
   * `result` も「〃」なら、上の行の結果が件名と合わず継がなかった行。
   */
  resultRaw?: string;
  /**
   * **一次資料の議決結果の欄が空だったこと**（#901）。**付けたときだけ `result: ""` を契約が通す。**
   *
   * **「読めなかった」ではなく「書かれていない」。** 滋賀 `Kg835_0425sanpi2.pdf` の 1 ページ目に
   * **`議決結果` の列見出しはあるが、3 行とも値が 1 文字も無い**（同じ本の 2 ページ目の行には `承認` がある。実測）。
   *
   * **`counts` は読めているので「賛成多数だから可決」と埋めることはできるが、埋めない**——
   * **可否を多数決から推論しない**（docs/DATA_CONTRACT.md）。**推論した文字列を県の公表値として出せば、
   * 利用者からは「県がそう書いた」と見分けがつかない**（#569）。
   *
   * **空を無条件に通さないのは、他の議会で読み取りが壊れたときに黙って通らないため**
   * （11 議会 3,683 採決のうち `result` が空なのはこの 3 件だけ。実測）。
   */
  resultAbsent?: true;
/** PDF の出席者数・表決者数・賛成者数・反対者数（公表値。votes から数え直さない）。その欄が無い PDF（徳島）では省略。出席者数を公表しない議会（鳥取）・表決者数を公表しない議会（島根）ではその欄を省略 */
  counts?: { present?: number; voting?: number; yes: number; no: number; /** 閉会中の継続審査とした人数。その欄がある議会（熊本。#781）の、0 でない行だけ */ continued?: number };
  /** 人数の欄がそろって数字ではない行の原文（鳥取の令和5年6月定例会の 2 件「不採択24」。#1273。山梨の反対者数が空欄の行。#782）。counts は付けない */
  countsRaw?: string;
  /**
   * 賛否の対象の原文（表の節見出し。鳥取「議案に対する賛否」「委員長報告に対する賛否」。#184）。
   * 請願・陳情の賛否が「委員長報告（不採択 など）に対する賛否」である議会で、○ を請願そのものへの賛成と読ませないために残す。PDF に無ければ省略。
   * 山梨・沖縄・大分の請願は、対象が書かれていないという事実を書く（#782、#774、#780）
   */
  voteSubject?: string;
  /** 委員長報告の原文（請願・陳情の行。鳥取「不採択」「研究留保」「趣旨採択（措置済）」）。無ければ省略 */
  committeeReport?: string;
  /** 各議員の表決（PDF の列順）。memberId は名簿に名寄せできたときだけ（できなければ ""。unmatched.json に載る） */
  votes: { memberId: MemberId; nameText: string; group: string; value: LocalVote }[];
  /** PDF の何ページ目か（1 始まり） */
  page: number;
  /** 表決 PDF の URL */
  sourceUrl: string;
}

/** `rollcalls/index.json` の1行（採決一覧用）。votes を除いた LocalRollCall。 */
export type LocalRollCallSummary = Omit<LocalRollCall, "votes">;

/** `data/assemblies/{assemblyId}/meta.json`。取得日時・出典・対象会期・件数（不明セル数を含む）。 */
export interface LocalAssemblyMeta {
  assemblyId: AssemblyId;
  fetchedAt: string;
  sources: { name: string; url: string; fetchedAt: string }[];
  /** 名簿の掲載日（ISO） */
  rosterAsOf: string;
  /** 対象会期。pdfUrl はその会期の表決 PDF（採決日ごとに PDF が分かれる議会（徳島）は最初の 1 本。全部は pdfUrls） */
  sessions: { sessionId: string; sessionLabel: string; sourceUrl: string; pdfUrl: string; pdfUrls?: string[]; rollcalls: number; unknownCells: number }[];
  /** `members` はいまの名簿の人数（元職を含まない） */
  counts: { members: number; rollcalls: number; cells: number; unknownCells: number; unmatchedNames: number };
  /**
   * **読めなかった一次資料**（滋賀 #741 が最初）。**「公表されていない」と区別するために書く。**
   * 滋賀には**文字層の無い画像 PDF が 3 本ある**（#680 が 147 本を走査して名指しした）。
   * そこに賛否は公表されているのに、**機械では読めない**。
   * 何も書かないと「その日の採決は無かった」と読めてしまうので、URL と理由を残す。
   * **理由は推定しない**（例外のメッセージをそのまま写す）。読める議会では省略。
   * `sessionLabel` は会期の原文。どの会期が抜けているかを `/coverage` に出すため（#1273。会期を渡さない議会は省略）。
   */
  unreadableSources?: { url: string; reason: string; sessionLabel?: string }[];
  /**
   * **字が落ちたまま名簿に寄った氏名**（青森 #750 が最初）。
   *
   * **`matchBySubsequence` は「名簿の氏名に PDF の氏名が順序どおり含まれる」ときに寄せる**ので、
   * **PDF 側で字が 1 つ落ちていても本人に寄る。** それ自体は正しい（#617／#648）が、
   * **落ちたことが記録のどこにも残らない。**
   *
   * 青森の実例（#749 が 56 本で数えた機序 ②）: **第300・301回で `櫛引ユキ子` の `櫛` が
   * 文字層に無い**（`w=0` のアイテムすら無く、PUA も 0 個なので `〓` にもならない）。
   * **読めた氏名は `引 ユキ子` になるが、`nonNameCharacters`・`conflictingRosterNames`・
   * `unmatchedReason` の 3 つすべてを素通りし、`unmatched.json` にも載らない**
   * （長さが違うので「1 文字違い」に当たらない）。
   *
   * **今の名簿では別人にならない**（#749 の実測で 182 通り中 0 件）。
   * **だが壊れた読みが名簿側に入ると、以後の欠落がそこへ吸い込まれる**（86 個を名簿代わりにすると 2/346）。
   * **だから「寄せた」という事実と「何が落ちたか」を残す。** 寄せ方は変えない（#569 のまま）。
   * 字が落ちていない議会では省略。
   */
  lossyNameMatches?: { nameText: string; memberId: MemberId; rosterName: string; rollCalls: number }[];
  /**
   * **記号の数と公表値（`counts`）が食い違った採決**（山梨 #782／#811 が最初。**#826 で 11 県すべてが通る 1 か所に移した**）。
   *
   * **PDF には行ごとに賛成者数・反対者数の欄がある**（記号の列とは別の欄＝別の原文）。
   * **数が食い違えば、記号の取りこぼし・二重取りがあるということ**なので、
   * **5 県（宮城・鳥取・島根・佐賀・高知）は取得の検算としてこれを突き合わせてきた。**
   *
   * **だが食い違いには「取りこぼし」以外の原因がある。**
   * **山梨には、公表された賛成者数に議長の `〇` が入っていない行が 2 つある**（再議→否決の行）。
   * **佐賀にも同じ事象の行が実在するが、佐賀では議長を数えているので合っている**（#825 の実測）。
   * **つまり「規則」ではなく「県ごとの慣行」で、同じ事象でも数え方が違う。**
   *
   * **だから食い違いを例外で止めない**（止めると、正しい記録まで出なくなる＝#569 の「記録が出ない」側）。
   * **記録は出したうえで、食い違ったという事実だけを件数として残す**（#811 の PO の判断）。
   *
   * **書くのは事実だけ**: 数えた数・公表された数・採決の id。
   * **どちらが正しいかは書かない**（我々には分からない。推測は評価である）。
   * **`counts` は数え直さない**（`rollcalls/{id}.json` の `counts` は公表値のまま）。
   * 食い違いの無い議会では省略。
   */
  countMismatches?: { rollCallId: string; counted: { yes: number; no: number }; published: { yes: number; no: number } }[];
  /**
   * **上の突き合わせの母数**（#757。**「0 件」と「1 件も見ていない」は違う**ので、食い違いが 0 でも必ず出す）。
   *   - `rows`: その議会の採決の総数
   *   - `checked`: 実際に突き合わせた採決の数
   *   - `noCounts`: **賛成者数・反対者数が PDF にそろっていない**ので突き合わせられなかった数（奈良・徳島は欄が無く、秋田は反対者数が空の行がある）
   *   - `unreadableCells`: **凡例が引けなかったセルがある**ので突き合わせられなかった数。そのセル次第で公表値に合いうる行だけで、
   *     全部どちらに転んでも合わない行は食い違いに数える（#1120）
   */
  countChecked: { rows: number; checked: number; noCounts: number; unreadableCells: number };
  /**
   * **会期ごとに「その名簿がその会期をどれだけ写しているか」**（Issue #951。**会期が 1 つでも必ず出す**。#757）。
   *
   * ## **なぜ要るか**——**一般選挙の境をまたぐと、票が今の名簿に黙って寄る**
   *
   * **地方の名簿は「今の名簿」1 枚しか公表されていない**（`LocalMemberTerm` は `asOf` しか持たない）。
   * **`--sessions` を広げて一般選挙の境をまたぐと、その頃の議員の氏名が今の名簿に当たりうる**
   * ——**再選した本人でも、同姓同名の別人でも、出力は 1 バイトも違わない**（#569 の重いほう）。
   *
   * **既存の守りは 4 つとも捕まえない**（#951 の表。実測で確かめた）:
   * **#928（`rosterAsOf` の窓）は境の直前なら 1 任期の内側／`unmatched` は寄ってしまうので出ない／
   * `lossyNameMatches` は字が落ちていない／`sourceConflict` は一次資料どうしが食い違っていない。**
   *
   * **奈良で境をまたいだ場合、1,656 / 2,952 票（56.1%）が痕跡ゼロで今の名簿に寄る**（#950 の実測）。
   *
   * ## **何を書くか**——**事実だけ。誰と誰が入れ替わったかは書かない**
   *
   *   - `sessionId` / `date`: その会期と、その会期の最終議決日
   *   - `rollcalls` / `votes`: **母数**（#757。下の件数はこれを見ないと読めない）
   *   - `rosterSeen`: **名簿の議員のうち、その会期の票に現れた人数**
   *   - `rosterAbsent`: **名簿の議員のうち、その会期の票に 1 度も現れなかった人数**
   *     （`rosterSeen + rosterAbsent` = `meta.counts.members`）
   *   - `unmatchedNames` / `unmatchedVotes`: **その会期で、いまの名簿に無い氏名の数と票数**（元職を含む）
   *   - `seatsChanged`: **`min(rosterAbsent, unmatchedNames)`**——
   *     **その会期と名簿の間で、確実に持ち主が変わっている席の数。**
   *     **「名簿に居るのにこの会期に居ない人」と「この会期に居るのに名簿に無い氏名」が
   *     同時にあるとき、その分だけ席が入れ替わっている**という事実だけを言う。
   *     **誰が誰に替わったかは書かない**（それは推定であり、#569 の禁じる側）。
   *
   * ## **これは「境だ」とは言わない**——**言えるのは「名簿とどれだけ違うか」まで**
   *
   * **一般選挙の日付を外から持ち込まない**（一次資料は表決 PDF と名簿だけ）。
   * **`seatsChanged` が大きい理由は、選挙かもしれないし、まとまった辞職かもしれない。**
   * **我々のデータからは区別できないので、区別したふりをしない。**
   *
   * **実測（2026-12-29、本番 `data/` の 16 議会 / 195 会期 / 8,220 採決 / 361,189 票）:
   * `seatsChanged` の最大は 5（滋賀 2023-05臨時 〜 2024-09 の 8 会期。母数 42 人）で、**
   * **10 以上は 0 件である**（#951 の測定。**「数えていない」ではなく「数えて 0」**）。
   *
   * **⚠ 「0 件」を「境が無い」と読まないこと**（#990 / #1007）——
   * **11 県の境を測り直すと、測れた 8 県のうち 2 県（秋田 9・佐賀 4）の境が線 10 の下にある。**
   * **数の出どころは `packages/etl/src/local-assemblies.ts` の `SEATS_CHANGED_FLAG` の docblock。**
   */
  sessionRosterCoverage: {
    sessionId: string;
    date: string;
    rollcalls: number;
    votes: number;
    rosterSeen: number;
    rosterAbsent: number;
    unmatchedNames: number;
    unmatchedVotes: number;
    seatsChanged: number;
  }[];
}

/** 表決 PDF の氏名のうち名簿に名寄せできなかったもの（`unmatched.json`）。運用者が確認する。 */
export interface LocalUnmatchedName {
  nameText: string;
  group: string;
  rollCallIds: string[];
  /** 名簿で候補になった議員（姓だけの表記で同姓が 2 人以上いたとき。鳥取 #184）。ETL は選ばない。候補が無ければ省略 */
  candidates?: { id: MemberId; name: string }[];
  /**
   * 名寄せできなかった理由が分かるとき（#680／#711）。省略なら理由は不明
   * （＝これまでどおり「名簿に無い氏名」。名簿が古い／会期の途中で入れ替わった 等）。
   *   - `"brokenGlyph"`: PDF の中で氏名の字が壊れている（#680）
   *   - `"sourceConflict"`: 一次資料どうしが氏名で食い違っている（#711。名簿と 1 文字だけ違う）
   * どちらも**そうであるという事実だけ**を言う。**元の字も正しい表記も推定しない**（#569／#674）。
   */
  reason?: "brokenGlyph" | "sourceConflict";
}

/** 法律の名称と略称。略称は e-Gov法令検索が公表した文字のまま。公表されていなければ空。 */
export interface LawName {
  lawId: string;
  title: string;
  abbreviations: string[];
  /** いまと違う名称。古い順。改正で名称が変わっていなければ省く。 */
  formerTitles?: FormerLawTitle[];
}

export interface FormerLawTitle {
  title: string;
  /** その名称だった版の法令履歴ID（`{lawId}_{施行日}_{改正した法令のID}`）。 */
  revisionId: string;
}

/** `data/laws/abbreviations.json`。日次の ETL は触らない。`pnpm etl:law-abbreviations` が書く。 */
export interface LawAbbreviations {
  source: { name: string; url: string; license: string; licenseUrl: string; note: string; fetchedAt: string };
  laws: LawName[];
}
