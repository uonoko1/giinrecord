import { Link } from "react-router";
import { SHUGIIN_VOTES_NOTE } from "../../lib/shugiin-votes-note";

/** デザインキャンバス「このデータについて」の本文をそのまま使う。 */
const FACTS = [
  {
    kind: "事実",
    title: "参議院の記名・押しボタン投票",
    body: "議員本人が押したボタンの記録。参議院公式サイト「本会議投票結果」をそのまま転記。この投票方式は1998年（第142回国会）に始まりました。",
  },
  {
    kind: "事実",
    title: "衆議院の記名投票",
    body: SHUGIIN_VOTES_NOTE + "会議録の「可とする議員」を賛成、「否とする議員」を反対として転記します。会議録に会派は書かれていないので、載せていません。",
  },
  {
    kind: "事実",
    title: "法案の提出者・賛成者、本会議と委員会の発言",
    body: "衆参の議案情報と国会会議録検索システムより。発言は本会議に加えて委員会（分科会・審査会・連合審査会・公聴会・調査会を含む）も収録し、会議名は会議録の原文のまま出します。要約せず、原文へのリンクと冒頭の抜粋のみ。",
  },
  {
    // 推定を挟まないので事実の側（#358, #128）。
    kind: "事実",
    title: "地方議会の表決",
    body: "各議会が公表している「議員ごとの表決」の一次資料（多くは PDF）から転記。議員ごとの賛否が公表されている議会だけを収録しています。会議名・議案名は原文のまま出します。",
  },
  {
    kind: "推定",
    title: "衆議院の会派の態度",
    body: "議員ごとの賛否が記録されない採決については、議員ページで、議案情報に載った所属会派の態度を「会派の態度（推定）」として表示し、個人の賛否とは断定しません。",
  },
] as const;

export function FactsSection() {
  return (
    <section className="section" aria-labelledby="facts-heading">
      <h2 id="facts-heading" className="section__title">
        何が事実で、何が推定か
      </h2>
      {FACTS.map((f) => (
        <article key={f.title} className="card">
          <div className="card__head">
            <span className={`tag ${f.kind === "事実" ? "tag--fact" : "tag--estimate"}`}>{f.kind}</span>
            <span>{f.title}</span>
          </div>
          <p className="card__body">{f.body}</p>
        </article>
      ))}
      {/* 回次・会期・件数はデータから数えた /coverage だけに置き、ここには書かない（#218） */}
      <p className="note">
        入っている議会・回次・会期と件数は<Link to="/coverage">収録範囲</Link>にあります。
      </p>
      {/* 衆院の名簿は「現在」の 1 枚しかなく、紐づく範囲の説明は実数つきで /coverage に 1 つだけ置く（#251） */}
      <p className="note">
        衆議院の提出法案・質問主意書・発言が議員ページに紐づく範囲は
        <Link to="/coverage#coverage-shugiin-roster-heading">収録範囲「衆議院の記録が議員ページに紐づく範囲」</Link>にあります。
      </p>
    </section>
  );
}
