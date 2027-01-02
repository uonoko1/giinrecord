import { useState } from "react";
import { isRouteErrorResponse, Link, useLocation, useMatches, useRevalidator, useRouteError } from "react-router";

/** 無いページをアドレスから直接開くと 404 の本文が届き、React Router は status ではなく、そこに記録が無いというこの文で知らせる。 */
const NO_RECORD = /^No result found for routeId /;

export const isMissing = (error: unknown) => (isRouteErrorResponse(error) ? error.status === 404 : error instanceof Error && NO_RECORD.test(error.message));

/** 画面の移動に失敗したとき。無いページ（404）のほかは、通信が途切れただけかもしれないので、その場で読み直せるようにする。 */
export function LoadError() {
  const missing = isMissing(useRouteError());
  // 記録は届いたのに描けなかったのは、前のリリースのプログラムが新しい記録を読んだとき。ページごと読み直さないと直らない
  const broken = useMatches().at(-1)?.loaderData !== undefined;
  const { key } = useLocation();
  return (
    <main className="load-error">
      <p className="load-error__site">議員レコード</p>
      {missing ? <Missing /> : broken ? <Broken /> : <NotLoaded key={key} />}
      <Link className="load-error__action" to="/" reloadDocument={broken}>
        トップへ戻る
      </Link>
    </main>
  );
}

function Missing() {
  return (
    <div role="alert">
      <h1>ページが見つかりません</h1>
      <p>このページは、いまのサイトにはありません。</p>
      <Link className="load-error__action" to="/members">
        議員一覧から探す
      </Link>
    </div>
  );
}

function Broken() {
  return (
    <>
      <div role="alert">
        <h1>ページを表示できませんでした</h1>
        <p>サイトが新しくなって、開いたままの画面と合わなくなったのかもしれません。</p>
      </div>
      <button type="button" className="load-error__action" onClick={() => window.location.reload()}>
        もう一度読み込む
      </button>
    </>
  );
}

/** ページごと読み直すと、圏外ではブラウザの画面に替わり、打った言葉（`lib/kept.ts`）も消える。 */
function NotLoaded() {
  const { revalidate, state } = useRevalidator();
  const [retried, setRetried] = useState(false);
  const retry = async () => {
    await revalidate();
    setRetried(true);
  };
  return (
    <>
      <div role="alert">
        <h1>ページを読み込めませんでした</h1>
        <p>通信が途切れたか、サイトが一時的に応答していません。電波の届く場所で、もう一度読み込んでください。</p>
      </div>
      <button type="button" className="load-error__action" onClick={retry}>
        {state === "loading" ? "読み込んでいます…" : "もう一度読み込む"}
      </button>
      <p role="status">{retried && state === "idle" && "まだ読み込めません。少し待ってから、もう一度押してください。"}</p>
    </>
  );
}
