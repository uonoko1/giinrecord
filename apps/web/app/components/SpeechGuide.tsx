import { KeptDetails } from "./KeptDetails";

const KOKKAI_SEARCH_URL = "https://kokkai.ndl.go.jp/";

/**
 * 話題について発言した議員のさがし方。収録しているのは発言の冒頭 200 字だけで、それを検索すると「発言していない」と読み違えるので、
 * 全文をさがせる公式サイトへ送る。公式サイトは言葉入りのリンクを受け付けない。受け付けても、打った言葉は外へ渡さない。
 */
export function SpeechGuide({ query }: { query: string }) {
  const words = query.trim();
  return (
    <KeptDetails name="speech guide" className="speech-guide">
      <summary>国会での発言はここに出ません。さがし方を見る</summary>
      <p>
        このサイトに載せている発言は冒頭の 200 字までなので、言葉ではさがせません。<strong>ここで見つからなくても、発言が無いとは言えません。</strong>
      </p>
      <p>
        全文は、国立国会図書館の
        <a href={KOKKAI_SEARCH_URL} target="_blank" rel="noopener noreferrer">
          国会会議録検索システム
        </a>
        でさがせます。開いたら、キーワードの欄に{words === "" ? "言葉" : `「${words}」`}を打って検索してください。出てきた会議の「該当箇所を展開」を押すと、発言した人の名前と、発言へのリンクが出ます。ここで打った言葉は、向こうには送りません。
      </p>
      <p>国会議員でない人（政府の職員など）の発言も出ます。開かれたばかりの会議は、まだ載っていないことがあります。</p>
    </KeptDetails>
  );
}
