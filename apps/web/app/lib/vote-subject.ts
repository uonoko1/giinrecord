import type { LocalRollCallSubject, LocalVote } from "./data-contract";

interface VoteSubject {
  voteSubject?: string;
  committeeReport?: string;
  petitionResult?: string;
}

/** 請願・陳情そのものではなく、委員会の報告に賛否を問う採決の、報告の名前と中身。どちらも原文。 */
interface VotedReport {
  name: string;
  result?: string;
}

const REPORT_SUBJECT = /^(委員長報告|付託先委員会の報告)に対する賛否$/;

/** 滋賀は賛否の対象の欄が無く、件名が「請願第12号を不採択とすべきものとする…委員長報告」。議案と請願を 1 つの報告にまとめた採決もある。 */
const PETITION_REPORT_TITLE = /請願[^、]*を不?採択と?すべきもの.*委員長報告$/;
const VERDICT = /を([^、を]+?)と?すべきもの/g;

function reportInTitle(title = ""): VoteSubject {
  if (!PETITION_REPORT_TITLE.test(title)) return {};
  const verdicts = new Set([...title.matchAll(VERDICT)].map((m) => m[1]));
  return { voteSubject: "委員長報告に対する賛否", committeeReport: [...verdicts].join("・") };
}

/** 審査請求の棄却、請願の継続審査・取下げ。賛否の対象の欄が無いと、○ を審査請求や請願そのものへの賛成と読まれる。 */
const ACTION_ON_CASE = /棄却|継続審査|取下/;

function unstatedSubject(result = ""): VoteSubject {
  if (!ACTION_ON_CASE.test(result)) return {};
  return { voteSubject: `「${result.replace(/。$/, "")}」とすることへの賛否か、件名の案件そのものへの賛否かは、元の記録に書かれていません` };
}

/**
 * 一覧・表決の 1 行から、何への賛否かに要る欄だけを取り出す。
 * 徳島の凡例は ○ を「委員会審査結果…に起立（賛成）した者」と書くので、不採択とされた請願の ○ は、請願を退けた側になる。
 */
export function voteSubjectOf({ kind, title, voteSubject, committeeReport, committeeResult, result }: Omit<LocalRollCallSubject, "id">): VoteSubject {
  return {
    ...unstatedSubject(result),
    ...reportInTitle(title),
    ...(voteSubject !== undefined && { voteSubject }),
    ...(committeeReport !== undefined && { committeeReport }),
    ...(kind === "請願" && committeeResult !== undefined && { petitionResult: committeeResult }),
  };
}

function votedReport(e: VoteSubject): VotedReport | null {
  const name = REPORT_SUBJECT.exec(e.voteSubject ?? "")?.[1];
  if (name !== undefined) return { name, result: e.committeeReport };
  return e.petitionResult === undefined ? null : { name: "委員会審査結果", result: e.petitionResult };
}

const reportText = ({ name, result }: VotedReport) => (result === undefined ? name : `「${result}」とする${name}`);

/** 何への賛否か。「議案に対する賛否」は既定の読み方なので書かない。知らない原文は言い換えずそのまま出す。 */
export function voteSubjectNote(e: VoteSubject): string | null {
  const report = votedReport(e);
  if (report) return `${reportText(report)}に対する賛否`;
  const { voteSubject, committeeReport } = e;
  const parts = [
    voteSubject === "議案に対する賛否" ? undefined : voteSubject?.replace(/は PDF に記載なし$/, "は、元の記録に書かれていません"),
    committeeReport !== undefined && `委員長報告：${committeeReport}`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ・ ") : null;
}

/** 凡例の原文。ETL が「抽出不能」とした票は、このサイトが記号を読めなかったのか、記録に記号の説明が無いのかを書き分ける。 */
export function legendText({ raw, legend }: Pick<LocalVote, "raw" | "legend">): string {
  if (legend !== "抽出不能") return legend;
  return raw === "不明" ? "PDF から読み取れず" : "元の記録に記号の説明なし";
}

const isSide = ({ mapped }: LocalVote) => mapped === "賛成" || mapped === "反対";

/** 1 票の意味。委員会の報告への賛成を「賛成」とだけ書くと、件名の請願への賛成と読まれる。 */
export function voteMeaning(vote: LocalVote, subject: VoteSubject, legend = legendText(vote)): string[] {
  const report = votedReport(subject);
  if (report && isSide(vote)) return [`${reportText(report)}に${vote.legend}`];
  return [legend, voteSubjectNote(subject)].filter((t) => t !== null);
}

/** 委員会の報告への賛否で、○ や × を件名の案件への賛否と読むと違う票か。 */
export const isOnReport = (vote: LocalVote, subject: VoteSubject) => votedReport(subject) !== null && vote.mapped !== "投票なし";
