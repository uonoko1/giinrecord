import { Link } from "react-router";
import { formatDate } from "../lib/format";
import { useKeptState } from "../lib/kept";
import { QUESTION_TITLES_PATH, type QuestionTitle } from "../lib/question-titles";
import { HOUSE_NAME } from "../lib/rollcall";
import { searchTitles, type TitleHits } from "../lib/title-search";
import { useSearchedList } from "../lib/use-searched-list";
import { MoreButton } from "./MoreButton";

/** 1 件が 4 行あり、下に地方議会の表決が続くので、ほかの欄の 10 件より短くたたむ。 */
const FOLD = 5;
const SECTION_ID = "questions";

export type QuestionHits = (TitleHits<QuestionTitle> & { query: string; all: readonly QuestionTitle[] }) | "idle" | "loading" | "failed";

/** 国会議員の質問主意書のうち、件名が検索に一致するもの。 */
export function useQuestionHits(query: string): QuestionHits {
  const all = useSearchedList<QuestionTitle[]>(QUESTION_TITLES_PATH, query);
  if (query.trim() === "") return "idle";
  return typeof all === "string" ? all : { ...searchTitles(all, query, (q) => q.title), query, all };
}

const num = (n: number) => n.toLocaleString("ja-JP");

/** 検索欄のすぐ下の 1 行。一致した採決が多いと、質問主意書の欄は何画面も下になる。どの状態でも 1 行にして、読み終えたときに下を動かさない。 */
export function QuestionJump({ found }: { found: QuestionHits }) {
  return (
    <p className="note" aria-live="polite">
      {jumpText(found)}
    </p>
  );
}

function jumpText(found: QuestionHits) {
  if (found === "idle") return "国会議員の質問主意書も、件名でさがせます。";
  if (found === "loading") return "質問主意書をさがしています。";
  if (found === "failed") return "質問主意書の一覧は、取得に失敗しました。";
  if (found.hits.length === 0) return `質問主意書は 0 件（${firstSessions(found.all).map(({ house, from }) => `${SHORT_NAME[house]}第${from}回`).join("、")}から）`;
  return <a href={`#${SECTION_ID}`}>国会議員の質問主意書 {num(found.hits.length)} 件を見る ↓</a>;
}

/** 採決一覧の検索の続き。賛否ではないので、採決の一覧にも件数にも混ぜない。 */
export function QuestionHitList({ found }: { found: QuestionHits }) {
  const [expandedFor, setExpandedFor] = useKeptState<string | undefined>("questions expanded", undefined);
  if (typeof found === "string" || found.hits.length === 0) return null;
  const { hits, split, query, all } = found;
  const rows = expandedFor === query ? hits : hits.slice(0, FOLD);
  return (
    <section id={SECTION_ID} className="rollcalls-unrecorded" aria-labelledby="question-hits">
      <h2 id="question-hits" className="rollcall-group-name">
        国会議員の質問
      </h2>
      <p>
        質問主意書は、国会議員が文書で出し、内閣が文書で答える質問です。採決ではないので、賛否はありません。委員会や本会議で口頭でした質問は入っていません。
      </p>
      <p>
        収録している {num(all.length)} 件（{firstSessions(all).map(({ house, from }) => `${HOUSE_NAME[house]}は第${from}回国会から`).join("、")}）のうち、件名が{split ? `「${query}」を語に区切ると` : `「${query}」に`}一致した {num(hits.length)} 件を、新しい順に並べます。
      </p>
      <ul>
        {rows.map((q) => (
          <li key={`${q.id} ${q.memberId}`}>
            <span className="rollcalls-unrecorded-title">{q.title}</span>
            <span>
              提出した議員 <Link to={`/members/${q.memberId}`}>{q.member}</Link>（{HOUSE_NAME[q.house]}）
            </span>
            <span className="num">{factsOf(q).join(" ・ ")}</span>
            <span>
              <a href={q.sourceUrl} target="_blank" rel="noopener noreferrer">
                質問主意書（{HOUSE_NAME[q.house]}のページ）
              </a>
              {q.answerUrl && (
                <>
                  {" ・ "}
                  <a href={q.answerUrl} target="_blank" rel="noopener noreferrer">
                    内閣の答弁（本文）
                  </a>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <MoreButton key={query} opened={expandedFor === query} hidden={hits.length - rows.length} unit="件" className="rollcalls" onExpand={() => setExpandedFor(query)} />
    </section>
  );
}

function factsOf({ date, session, jointSubmitters, answerDate }: QuestionTitle): string[] {
  return [`${formatDate(date)} 提出`, `第${session}回国会`, jointSubmitters && `提出者 ${jointSubmitters}`, answerDate && `答弁書受領 ${formatDate(answerDate)}`].filter((s): s is string => Boolean(s));
}

const SHORT_NAME = { sangiin: "参院", shugiin: "衆院" } as const;

/** 院ごとに、収録しているいちばん古い回次。それより前の質問は「無い」のではなく、載せていない。 */
function firstSessions(all: readonly QuestionTitle[]): { house: QuestionTitle["house"]; from: number }[] {
  return (["sangiin", "shugiin"] as const)
    .map((house) => ({ house, from: Math.min(...all.filter((q) => q.house === house).map((q) => q.session)) }))
    .filter(({ from }) => Number.isFinite(from));
}
