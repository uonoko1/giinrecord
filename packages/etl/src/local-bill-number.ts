import type { AssemblyId, LocalRollCall } from "@seiji-kiroku/shared";

/**
 * 議案番号の欄が、その県の書き方になっているか（#1024）。
 *
 * PDF の読み違いは `第号4`・`員派`・`第10号請願・陳情` のような文字列になる。値はあるので、空かどうかの検査では止まらない。
 * 県ごとの番号の形と、県が番号の無い採決に書く原文を持ち、どちらでもないものを違反にする。
 * 違反が出たら原文を画像で見る。県がそう書いていればここに理由つきで足し、読み違いなら読み取りを直す。
 *
 * 桁が入れ替わった番号（`第41号` と `第14号`）は形が正しいので、ここでは見つからない。
 * それは座標をずらす検査（test/bill-number-jitter.test.ts）が見る。
 */
type BillFields = Pick<LocalRollCall, "id" | "assemblyId" | "number" | "kind" | "title">;

/** 県の原文どおりだが、番号の形ではない欄。`where` は種別と件名（`種別 件名`）の条件で、当たる採決だけを通す */
interface PrintedAsIs {
  number: RegExp;
  where?: RegExp;
  reason: string;
}

interface NumberRule {
  shape?: RegExp;
  printed: readonly PrintedAsIs[];
}

const N = "[0-9０-９]+";

const AKITA_KINDS = "議案|認定|報告|請願|意見書案|知事提出議案|知事提出認定|議員提出議案|議員提出意見書案|議員提出決議案|委員会提出議案|委員会提出意見書案|委員会提出決議案";

/** 2026-12-29 の公開データ 6,955 件を、番号の形に合わないものは全部 PDF の画像で見て決めた */
const NUMBER_RULES: Partial<Record<AssemblyId, NumberRule>> = {
  "pref-02": {
    shape: new RegExp(`^((受理番号)?第${N}号|№${N})$`),
    printed: [{ number: /^協議・調整$/, where: /協議又は調整を行うための場/, reason: "番号の欄まで 1 つのセルで「協議・調整」と書く" }],
  },
  "pref-04": {
    shape: new RegExp(`^${N}(の${N})?$`),
    printed: [
      { number: /^$/, where: /^(決議案|発議案) /, reason: "種別と番号が 1 つのセルで、「決議案」「発議案」とだけ書く" },
      { number: /^※$/, where: /動議$/, reason: "議員が出した動議の印。種別の欄に「※は議員提出」と書く" },
    ],
  },
  "pref-05": { shape: new RegExp(`^(${AKITA_KINDS})第${N}([-－]${N})?号$`), printed: [] },
  "pref-10": {
    shape: new RegExp(`^[議承]?${N}$`),
    printed: [{ number: /^$/, where: /年度群馬県.+決算(の認定について)?$/, reason: "決算の認定は、番号と件名の欄が 1 つに結合されている" }],
  },
  "pref-19": { shape: new RegExp(`^([議同承認諮]?第${N}号|第${N}-${N}号)$`), printed: [] },
  "pref-24": {
    shape: new RegExp(`^第${N}号$`),
    printed: [
      { number: new RegExp(`^${N}号$`), where: /^意見書案 /, reason: "「意見書案３号」と、「第」を書かない" },
      { number: new RegExp(`^第${N}案$`), where: /^意見書 /, reason: "「意見書第26案」と書く" },
    ],
  },
  "pref-25": { printed: [{ number: /^$/, reason: "番号の欄が無く、件名に「議第86号を承認すべき…」と書く" }] },
  "pref-29": {
    shape: new RegExp(`^[議報諮]?第${N}号$`),
    printed: [{ number: /^－?$/, where: /に対する(修正案|附帯決議（案）)$/, reason: "修正案と附帯決議は、番号の欄が空か「－」" }],
  },
  "pref-31": {
    shape: new RegExp(`^((${N}月定例会)?(議案)?第${N}号|${N}年-${N}|${N}-${N})$`),
    printed: [
      { number: /^[附付]帯意見$/, where: /（議案第.+関係）$/, reason: "議案に付けた意見で、番号の欄に「附帯意見」「付帯意見」と書く" },
      { number: /^$/, where: / 決算認定に係る指摘事項/, reason: "決算への指摘事項は番号の欄が空" },
    ],
  },
  "pref-32": {
    shape: new RegExp(`^(議員提出|承認|認定|請願)?第${N}号$`),
    printed: [
      { number: /^ー$/, where: /^(正副議長辞職にかかる表決|その他表決) /, reason: "議案以外の表決の表は、番号の欄が「ー」" },
      { number: /^(所管事務|付託事件)の調査に関する(常任|特別)委員長報告$/, where: /^委員長報告 /, reason: "委員長報告の採決は、番号の欄に報告の名前を書く" },
      { number: /^$/, where: /^議案 (常任|議会運営)委員の選任について$/, reason: "令和7年5月臨時会の委員の選任は、番号の欄が空" },
    ],
  },
  "pref-36": {
    shape: new RegExp(`^第${N}号$`),
    printed: [
      { number: new RegExp(`^${N}年${N}月定例会提出分$`), where: /決算の認定について$/, reason: "前の定例会に出た決算を「５年９月定例会提出分」と書く" },
      { number: /^〃$/, where: /決算の認定について$/, reason: "決算の 2 件目からは「〃」（上の行と同じ）" },
      { number: new RegExp(`^${N}号?$`), where: /^請願 /, reason: "請願の表に「11」「1７号」と、「第」を書かない回がある" },
      { number: /^-?$/, where: /動議$/, reason: "動議は番号の欄が空か「-」" },
    ],
  },
  "pref-39": {
    shape: new RegExp(`^(議発第${N}号|(${N})?報?第${N}号|請第${N}(-${N})?号)$`),
    printed: [],
  },
  "pref-41": {
    shape: new RegExp(`^([甲乙議]第${N}号議案|意第${N}号意見書案|請第${N}号請願|決第${N}号決議案|修第${N}号修正案)$`),
    printed: [{ number: /^－$/, where: /再議に付し|に対する附帯決議（案）$/, reason: "再議と附帯決議は、番号の欄が「－」" }],
  },
  "pref-43": { shape: new RegExp(`^請?第${N}号$`), printed: [] },
  "pref-44": { shape: new RegExp(`^((議員提出|委員会提出)?第${N}号議案|第${N}号報告|(継続)?請願${N})$`), printed: [] },
  "pref-47": {
    shape: new RegExp(`^((令和${N}年第${N}回議会)?(認定第${N}号|[甲乙]第${N}号議案)|(議員提出議案|諮問)第${N}号|(請願|陳情)(令和${N}年)?第${N}号(の${N})?)$`),
    printed: [
      { number: new RegExp(`^甲第${N}号議案(議員提出修正案|委員会修正案(（.+に関連する修正部分）)?|（(修正部分を除く)?原案）)$`), reason: "修正案の出た予算は、修正案と原案を分けて採り、番号の欄に書き添える" },
      { number: new RegExp(`^(令和${N}年)?第${N}号(の${N})?$`), where: /^陳情 .+陳情$/, reason: "令和7年12月22日の陳情の表は、番号に「陳情」を書かない" },
      { number: /^その他$/, where: /動議$|の調査経費に関する件$/, reason: "動議と調査経費は、番号の欄に「その他」と書く" },
      { number: /^$/, where: /の再議の件$/, reason: "再議の件は番号の欄が空" },
    ],
  },
};

/**
 * 読み違いとわかっているが、まだ直せない採決（id の全体）。秋田県議会のサイトが robots.txt に 503 を返しており（#1683）、
 * PDF を取り直して確かめられない。次に取り込めた回に正しい番号で書き直され、ここは当たらなくなる。
 */
export const AWAITING_REFETCH: ReadonlySet<string> = new Set([
  "pref-05-2023-07-06-20230706-員会提出意見書案第2号",
  "pref-05-2023-10-05-20231005-員会提出意見書案第7号",
  "pref-05-2024-03-19-20240319-員会提出意見書案第1号",
  "pref-05-2024-10-04-20241004-員会提出意見書案第3号",
  "pref-05-2024-12-20-20241220-員会提出意見書案第6号",
  "pref-05-2025-03-06-20250306-請願第16-1号ハタハタ激減に対する秋田県の対応について",
  "pref-05-2025-03-06-20250306-請願第16-2号ハタハタ激減に対する秋田県の対応について",
  "pref-05-2025-10-03-20251003-員会提出意見書案第1号",
  "pref-05-2026-07-03-20260703-員会提出意見書案第6号",
  "pref-05-2026-10-07-20261007-員会提出意見書案第7号",
]);

/** 番号の欄が県の書き方に合わなければ、その理由を返す */
export function billNumberProblem(rc: BillFields): string | undefined {
  const rule = NUMBER_RULES[rc.assemblyId];
  if (!rule) return `議案番号の形が決まっていない議会（local-bill-number.ts の NUMBER_RULES に ${rc.assemblyId} を足す）`;
  if (rule.shape?.test(rc.number) || AWAITING_REFETCH.has(rc.id)) return undefined;
  const asIs = `${rc.kind} ${rc.title}`;
  if (rule.printed.some((p) => p.number.test(rc.number) && (p.where?.test(asIs) ?? true))) return undefined;
  return `議案番号 ${JSON.stringify(rc.number)} が ${rc.assemblyId} の書き方に合わない（読み違いの疑い。原文を見て決める。#1024）`;
}
