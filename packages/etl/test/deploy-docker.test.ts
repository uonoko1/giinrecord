import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Issue #85: web は nginx コンテナ（docker compose）で配信し、共用 VPS のホスト nginx は proxy_pass + TLS だけにする。
// 受け入れ基準「セキュリティヘッダ・CSP・キャッシュが現状と同一（diff をテスト）」を、
// 旧 server block（deploy/nginx-seiji-kiroku.conf, Sprint 1〜5 で本番運用）の値をここに固定して検証する。
// Issue #939: staging（web-staging, 127.0.0.1:8083, /var/www/giinrecord/staging）を同じ site.conf で足し、
// main push → staging 自動、production は release.yml の手動リリース（#659: 承認は置いていない）。
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const uncommented = (s: string) =>
  s
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

/**
 * Issue #570: YAML のステップ順序を `indexOf` / `lastIndexOf` で見ると、行頭コメント（`# ...`）に
 * 同じ文字列を書くだけで壊れる——`indexOf` は「最初の一致」を返すので、本物のステップより前に
 * コメントで同じ語を書けば「先に実行される」ことになり、逆に本物のステップより前に別のダミーの
 * コメント（無関係な語）を置くだけでも、後ろの本物の位置がずれて誤判定になりうる。
 *
 * `uncommented()`（このファイル既存、#513 の stripComments と同型）は行を丸ごと落とすため、
 * 削った行数・文字数ぶんだけ後続の文字位置がずれる。既存のテストは `job.slice(indexOf(a), indexOf(b))`
 * のように**位置そのもの**を使って元の生テキストを切り出し、その中身を `assert.match` している
 * （#570 の受け入れ確認で実測：行を落とす方式のまま `slice` に使うと位置がずれて別の assertion が落ちた）。
 * そこで、コメント行を**削除**せず**同じ文字数のまま無害な文字（スペース）に潰す**——
 * 行数はもちろん、文字ごとの位置（インデックス）も元の文字列と 1 対 1 のまま変わらないので、
 * ここで得た位置を元の生テキストにそのまま使って `slice` できる。
 */
const maskComments = (s: string) =>
  s
    .split("\n")
    .map((l) => (/^\s*#/.test(l) ? " ".repeat(l.length) : l))
    .join("\n");

/** YAML のステップ順序判定専用の `indexOf`。コメント行はマスクした本文で探す（#570）。位置は元の文字列と一致する。 */
const orderIndexOf = (s: string, needle: string) => maskComments(s).indexOf(needle);
/** YAML のステップ順序判定専用の `lastIndexOf`。コメント行はマスクした本文で探す（#570）。位置は元の文字列と一致する。 */
const orderLastIndexOf = (s: string, needle: string) => maskComments(s).lastIndexOf(needle);

const siteConf = read("deploy/nginx/site.conf");
const hostProxy = read("deploy/nginx-host-proxy.conf");
const compose = read("deploy/docker-compose.yml");
const setup = uncommented(read("deploy/vps-setup.sh"));
/** heredoc 本文（nginx 設定・案内メッセージ）を除いた、実際に実行されるシェル行 */
const setupCode = setup.replace(/<<'?(\w+)'?\n[\s\S]*?\n\1\n/g, "");
const ci = read(".github/workflows/ci.yml");
const deploySite = read(".github/workflows/deploy-site.yml");
// #1137: ビルドは deploy-site.yml から出して、secrets を渡さない別の再利用ワークフローに移した
// （`DEPLOY_*` は repository secret なので、同じ workflow の中で job を割っても `secrets` 文脈は分かれない）。
const buildSite = read(".github/workflows/build-site.yml");
const deployStaging = read(".github/workflows/deploy-staging.yml");
const release = read(".github/workflows/release.yml");
const deployData = read(".github/workflows/deploy-data.yml");

/**
 * 旧 deploy/nginx-seiji-kiroku.conf の add_header 行（順序・値とも同一であること）＋ #939 の X-Robots-Tag。
 * #168: フォントを自サイト配信にしたので CSP から fonts.googleapis.com / fonts.gstatic.com を外し、font-src 'self'。
 * #194: script-src に 'unsafe-inline'。React Router のプリレンダリング HTML は inline <script>（hydration context・themeInit）を
 * 持ち、内容がページ・ビルドごとに変わるためハッシュ方式は不可。'self' だけだと本番でクライアント JS が一切動かなかった。
 * #482: Permissions-Policy を追加。**このかたまりは 4 か所に複製されている**——server 階層と、
 * 独自の add_header（Cache-Control）を持つ 3 つの location（/assets/ /data/ /fonts/）。
 * nginx の add_header は継承されず、ある階層に1つでもあれば外側は全部無効になるので、複製しないと
 * JS・CSS・JSON・フォントにヘッダが1つも付かない（#482 以前の本番が実際にそうだった）。
 */
const EXPECTED_HEADERS = [
  "add_header X-Content-Type-Options nosniff always;",
  "add_header X-Frame-Options DENY always;",
  "add_header Referrer-Policy strict-origin-when-cross-origin always;",
  `add_header Content-Security-Policy "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'self'" always;`,
  // #482: 使っていないと数えた 17 個のブラウザ機能を空 allowlist で閉じる（数え方は PR に）。
  `add_header Permissions-Policy "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), usb=(), xr-spatial-tracking=()" always;`,
  // #939: "" on production hosts (nginx omits add_header with an empty value), "noindex, nofollow" for staging.giinrecord.jp
  "add_header X-Robots-Tag $robots_tag always;",
];

/** add_header の**かたまり**が現れる回数。#482 以降は 4（server + Cache-Control を持つ 3 location）。 */
const HEADER_BLOCKS = 4;

/**
 * nginx 設定を**ディレクティブ単位**に切る。#499 まではここが `conf.split("\n")` で、
 * **行を先に切ってから** add_header を探していた。nginx にとって改行はただの空白なので、
 *
 *     location /downloads/ {
 *         add_header
 *           X-Multi "yes";
 *     }
 *
 * は完全に合法（`nginx -t` は通り、**実際に X-Multi だけが出て、外側のセキュリティヘッダ 6 個が
 * 全部消える**——docker で配信して確認した・#499）。行を先に切る数え方はこれを**原理的に**拾えず、
 * 旧版・#489 版とも **0 と数えて 40/40 pass** していた（#482 の本番バグと同じ経路が全レイヤ素通り）。
 *
 * だから改行に頼らず、nginx と同じ切り方をする:
 *  - `#` から行末まではコメント。**ただしクォートの中は除く**（CSP の値に `#` は無いが、将来入りうる）。
 *    コメントはディレクティブの**途中**にも書ける（`add_header # x` + 改行 + `X-Foo "1";` は合法。実機確認済み）。
 *  - `"` `'` の中では `;` `{` `}` `#` はただの文字（`add_header X-Val "a;b";` は 1 つのディレクティブ。実機確認済み）。
 *  - ディレクティブは `;` で終わる。`{` `}` はブロックの境目で、やはりディレクティブを切る。
 * 返すのは「空白を1個に潰した」1 行表現。**改行やインデントの違いで見逃さない**ためで、
 * これにより上の複数行 add_header は `add_header X-Multi "yes";` として数えられる。
 */
function directives(conf: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < conf.length; i++) {
    const c = conf[i];
    if (quote) {
      cur += c;
      if (c === "\\") {
        cur += conf[++i] ?? "";
      } else if (c === quote) {
        quote = "";
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "#") {
      while (i < conf.length && conf[i] !== "\n") i++;
      cur += " ";
    } else if (c === ";") {
      out.push(cur + ";");
      cur = "";
    } else if (c === "{" || c === "}") {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out.map((d) => d.replace(/\s+/g, " ").trim()).filter((d) => d !== "" && d !== ";");
}

/**
 * add_header のディレクティブ（Cache-Control を**除いた**もの）。#489: 除外は「ヘッダ名がちょうど
 * Cache-Control」だけに限る。以前は `!/Cache-Control/`（行全体の部分一致）で、
 * `add_header X-Cache-Control-Debug "on";` のような**別のヘッダ**まで数えなかった。数え落とすと、
 * その location で継承が消えているのに総数が合ってしまい**検査が黙って通る**
 * （#486 のレビューが 39/39 pass を実測）。逆に除き足りない（Cache-Control を数えてしまう）場合は
 * 総数が増えて落ちるだけなので、**迷ったら数える側**に倒している。
 * #499: 行分割をやめて directives() を通すので、改行・タブ・インデント・途中コメント・
 * 1 行に複数（`;` 区切り）のどれも同じ形に正規化されてから数える。
 */
function headerLines(conf: string): string[] {
  return directives(conf).filter(
    (d) => /^add_header\s/.test(d) && !/^add_header\s+"?Cache-Control"?["\s;]/i.test(d),
  );
}

// #489: **この検査器自身のテスト。** headerLines() は「Cache-Control **だけ**を除く」係で、
// 除きすぎると（＝ add_header なのに数えない）**継承の罠が発火しているのに総数が合ってしまう**。
// 実際 #486 のレビューで `add_header X-Cache-Control-Debug "on";` を持つ location が 39/39 pass した
// （部分一致 `!/Cache-Control/` がヘッダ**名**に Cache-Control を含む行まで除いていた）。
// 除き方が足りない場合（＝ Cache-Control を数えてしまう）は総数が増えて**落ちる**ので、
// 「取りこぼす」より「余分に数える」側に倒す。以下の 11 通りは nginx（docker）で実際に配信して
// 「その書き方が本当に効く」ことを確かめた上で並べている（#489 の PR に実測を書いた）。
test("headerLines(): Cache-Control だけを除き、他の add_header は書き方が変わっても数え落とさない（検査器自身のテスト・#489）", () => {
  // 除くべきもの（Cache-Control 本体。nginx が実際に Cache-Control として配信する書き方）
  for (const l of [
    `add_header Cache-Control "public, max-age=3600";`,
    "add_header Cache-Control public;", // 値にクォート無し（空白が無ければ合法）
    `add_header  Cache-Control  "x";`, // 空白が複数
    `add_header\tCache-Control\t"x";`, // タブ区切り
    `add_header "Cache-Control" "x";`, // ヘッダ名をクォート
    `add_header cache-control "x";`, // ヘッダ名が小文字
    `add_header Cache-Control "x" always;`, // always 付き
  ]) {
    assert.deepEqual(headerLines(l), [], `Cache-Control として除くべき: ${JSON.stringify(l)}`);
  }
  // 数えるべきもの（Cache-Control ではない add_header。1つでもあれば外側の継承が全部消える）
  for (const l of [
    `add_header X-Cache-Control-Debug "on";`, // #489 の本体: 名前に Cache-Control を含むだけ
    `add_header X-Foo "cache-control is fun";`, // 値に含むだけ
    `add_header Cache-Control-Foo "x";`, // 前方一致するが別のヘッダ
    `add_header X-Foo "bar";`,
  ]) {
    assert.equal(headerLines(l).length, 1, `数えるべき add_header: ${JSON.stringify(l)}`);
  }
  // インデントは無視する（site.conf は location 内で 8 スペース）
  assert.equal(headerLines(`        add_header X-Foo "bar";`).length, 1);
  // 1 行に 2 つ（nginx は ; 区切りで複数ディレクティブを 1 行に書ける。実機で両方出ることを確認済み）
  assert.equal(headerLines(`add_header X-One "1"; add_header X-Two "2";`).length, 2, "1 行 2 つを 1 つと数えない");
  assert.equal(headerLines(`add_header X-One "1"; add_header Cache-Control "x";`).length, 1, "1 行 2 つのうち Cache-Control だけ除く");
  // add_header ではないディレクティブは数えない（expires だけの location は継承を壊さないので誤検出しない）
  assert.deepEqual(headerLines("expires 1h;\nmore_set_headers \"X-Foo: bar\";\nproxy_set_header X-Foo bar;"), []);
});

// #499: **改行をまたぐ add_header。** nginx にとって改行はただの空白なので下は全部合法で、
// **実際に配信され、その location の外側の add_header を全部消す**（docker で確認した。PR に実測）。
// #499 以前の headerLines() は `split("\n")` を先にしていたので、これらを**全部 0 と数えた**——
// site.conf に足しても 40/40 pass、nginx-headers.test.sh も 13/0 で、**全レイヤ素通り**だった。
test("headerLines(): 改行をまたぐ add_header を数え落とさない（#499 の本体・全レイヤ素通りの経路）", () => {
  // 数えるべきもの。どれも nginx が受理し、実際にヘッダを出す（実機確認済み）
  for (const [name, conf] of [
    ["ディレクティブ名の直後で改行", 'add_header\n  X-Multi "yes";'],
    ["名前と値の間で改行", 'add_header X-Multi\n  "yes";'],
    ["値の前後で改行 + 名前がクォート", 'add_header\n  "X-Quoted-Name"\n  "4";'],
    ["always だけ次の行", 'add_header X-Multi "yes"\n  always;'],
    ["タブとスペースの混在で改行", 'add_header\t\n\t X-Multi\t"yes";'],
    ["途中にコメントを挟む", 'add_header # なぜ足したか\n  X-Comment "3";'],
    ["1 行に 2 つ + 2 つ目が改行をまたぐ", 'add_header X-One "1"; add_header\n    X-Two "2";'],
  ] as const) {
    assert.equal(headerLines(conf).length, name.startsWith("1 行に 2 つ") ? 2 : 1, `数えるべき: ${name}`);
  }
  // 数えた結果は「空白を潰した 1 行」に正規化されている（EXPECTED_HEADERS と比べられる形）
  assert.deepEqual(headerLines('add_header\n  X-Multi\n  "yes"\n  always;'), ['add_header X-Multi "yes" always;']);
  // 改行をまたぐ Cache-Control は**除く**（除きすぎを避けるための対称の確認）
  assert.deepEqual(headerLines('add_header\n  Cache-Control "public, max-age=1";'), []);
  assert.deepEqual(headerLines('add_header\n  "Cache-Control"\n  "x";'), []);
  // クォートの中の `;` はディレクティブの終わりではない（実機で X-Val: a;b が出る）
  assert.deepEqual(headerLines('add_header X-Val "a;b";'), ['add_header X-Val "a;b";']);
  // クォートの中の `{` `}` `#` もただの文字
  assert.deepEqual(headerLines('add_header X-Braces "{}";'), ['add_header X-Braces "{}";']);
  assert.deepEqual(headerLines('add_header X-Hash "a#b";'), ['add_header X-Hash "a#b";']);
  // コメント行の中の add_header は数えない（site.conf は add_header を解説するコメントを大量に持つ）
  assert.deepEqual(headerLines('# add_header X-Comment "no";'), []);
  assert.deepEqual(headerLines('    #   add_header X-Frame-Options DENY always;'), []);
  // ブロックの境目でディレクティブは切れる（`}` の直後に書いても混ざらない）
  assert.equal(headerLines('location /a/ { add_header X-A "1"; }\nlocation /b/ { add_header X-B "2"; }').length, 2);
});

// #499 の補足（PR #497 本文の表 #4 の訂正）:
// PR #497 の本文は「タブ区切りの add_header を Issue 案が**数える（過検出）**」と書いたが、**誤り**。
// 実測は「**除外**」——旧版も Issue 案も `startsWith("add_header ")`（末尾は**スペース**）に
// 落ちるため、`add_header\tCache-Control\t"x";` を**丸ごと弾いていた**。
// 過検出（＝余分に数えて落ちる）は安全側だが、除外は**危険側**（継承が消えているのに総数が合う）。
// #489 で `/^add_header\s/` にしたので現在は数える。上の「タブとスペースの混在で改行」がその固定。
test("headerLines(): タブ区切りの add_header を数える（#497 本文の表 #4 の訂正・#499）", () => {
  assert.equal(headerLines('add_header\tX-Foo\t"bar";').length, 1, "タブ区切りは危険側の除外だった。数えること");
  assert.deepEqual(headerLines('add_header\tCache-Control\t"x";'), [], "Cache-Control はタブ区切りでも除く");
});

test("site.conf: セキュリティヘッダと CSP は旧 server block と完全一致（+ staging 用 X-Robots-Tag・#482 の複製 4 か所）", () => {
  const lines = headerLines(siteConf);
  // 4 か所とも同じ順序・同じ値であること（1 か所だけ直して他を忘れる、が一番ありそうな壊れ方）
  assert.equal(lines.length, EXPECTED_HEADERS.length * HEADER_BLOCKS, "add_header のかたまりは server + 3 location の 4 つ");
  for (let i = 0; i < HEADER_BLOCKS; i++) {
    assert.deepEqual(lines.slice(i * EXPECTED_HEADERS.length, (i + 1) * EXPECTED_HEADERS.length), EXPECTED_HEADERS, `${i + 1} 番目のかたまり`);
  }
});

// #482: 独自の add_header を持つ location は、セキュリティヘッダを**自分でも**持っていなければならない
// （持たないと外側が消えて、そのパスだけ丸腰になる）。実際に配信して確かめるのは deploy/test/nginx-headers.test.sh。
test("site.conf: Cache-Control を足す location は、セキュリティヘッダも自前で持つ（add_header は継承されない・#482）", () => {
  const blocks = siteConf.match(/location [^{]*\{[^}]*\}/g) ?? [];
  const withCacheControl = blocks.filter((b) => /add_header Cache-Control/.test(b));
  assert.equal(withCacheControl.length, 3, "/assets/ /data/ /fonts/");
  for (const b of withCacheControl) {
    const name = b.slice(0, b.indexOf("{"));
    for (const h of EXPECTED_HEADERS) {
      assert.ok(b.includes(h), `${name.trim()} に ${h.slice(0, 40)}… が無い`);
    }
  }
});

// Issue 386: Server ヘッダに nginx のバージョンと OS が出ていた（`nginx/1.18.0 (Ubuntu)`）。
// このプロジェクトはサーバー情報をリポジトリに書かないルールを敷いているのに、HTTP ヘッダで配っていた。
test("site.conf: server_tokens off でバージョンを出さない（Issue 386）", () => {
  assert.match(siteConf, /^server_tokens off;$/m);
});

test("site.conf: staging.giinrecord.jp 宛てだけ X-Robots-Tag: noindex, nofollow（Host で判定。同じ conf を両コンテナで使う）", () => {
  assert.match(siteConf, /map \$host \$robots_tag \{\s*default "";\s*staging\.giinrecord\.jp "noindex, nofollow";\s*\}/);
});

// Rename #192（議員レコード / giinrecord.jp）: 旧ドメインは 1 年以上維持し、パスを保って新ドメインへ 301。
test("site.conf: www と旧ドメイン（gikailog.jp / www.gikailog.jp / staging.gikailog.jp）は 301、apex は default_server が配信する", () => {
  assert.match(siteConf, /server_name www\.giinrecord\.jp;\s*return 301 https:\/\/giinrecord\.jp\$request_uri;/);
  assert.match(siteConf, /server_name gikailog\.jp www\.gikailog\.jp;\s*return 301 https:\/\/giinrecord\.jp\$request_uri;/);
  assert.match(siteConf, /server_name staging\.gikailog\.jp;\s*return 301 https:\/\/staging\.giinrecord\.jp\$request_uri;/);
  assert.match(siteConf, /listen 80 default_server;/);
  assert.doesNotMatch(siteConf, /server_name giinrecord\.jp[ ;]/, "the new apex must be served by default_server, not redirected");
});

test("site.conf: キャッシュ方針は旧 server block と同一（/assets/ immutable 1年、/data/ 1時間）", () => {
  // #482 でセキュリティヘッダの複製が間に入ったので、location 名と Cache-Control の隣接は見ない（値だけ固定する）
  assert.match(siteConf, /add_header Cache-Control "public, max-age=31536000, immutable";/);
  assert.match(siteConf, /add_header Cache-Control "public, max-age=3600";/);
});

test("site.conf: CSP はどの外部ホストも許可しない（#168 フォント自サイト配信。第三者送信ゼロ）", () => {
  const csp = headerLines(siteConf).find((l) => /Content-Security-Policy/.test(l)) ?? "";
  assert.doesNotMatch(csp, /https?:\/\//);
  assert.match(csp, /font-src 'self'/);
});

// Issue #194: 'self' だけの script-src は React Router の inline <script>（hydration context）を遮断し、検索・郵便番号・テーマ・
// 比較が全部動かなかった。inline は許可、外部ホスト・eval は不許可のまま。
test("site.conf: script-src は 'self' 'unsafe-inline'（inline hydration script を通す）。unsafe-eval や外部ホストは無い（#194）", () => {
  const csp = headerLines(siteConf).find((l) => /Content-Security-Policy/.test(l)) ?? "";
  assert.match(csp, /script-src 'self' 'unsafe-inline';/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test("ci.yml: docker-web は URL smoke の後に Playwright（chromium）の browser-check を 8081 に対して実行する（#194）", () => {
  const job = ci.slice(ci.indexOf("  docker-web:"));
  // #1254: `pnpm --filter web exec playwright install --with-deps chromium` は
  // **`scripts/ci/playwright-deps.sh` に移した**（apt のミラー障害でこの step だけが
  // 20 分の timeout-minutes を食い切り、job が無言で cancelled になっていた。実測 1132s / 1152s）。
  // **ここが見るのは「chromium を入れる step が在ること」で、入れ方そのものはスクリプトが持つ。**
  // **スクリプトの側にその逐語が在ることを、この場で確かめる**（指す先が空になったら落ちるように。
  // メモリの `fixtures-and-prose-drift-from-reality`: 指している先は実物から読む）。
  assert.match(job, /bash scripts\/ci\/playwright-deps\.sh --cache-hit /);
  const depsScript = read("scripts/ci/playwright-deps.sh");
  assert.match(depsScript, /playwright install --with-deps chromium/, "cache-miss 側で chromium を入れる");
  assert.match(depsScript, /playwright install-deps chromium/, "cache-hit 側で OS の依存を入れる");
  assert.match(job, /actions\/cache@[\s\S]*?ms-playwright/, "chromium download is cached");
  assert.match(job, /browser-check -- --url http:\/\/127\.0\.0\.1:8081/);
  assert.ok(
    orderIndexOf(job, "smoke -- --url http://127.0.0.1:8081") < orderIndexOf(job, "browser-check -- --url"),
    "browser-check runs after the URL smoke",
  );
});

test("site.conf: /fonts/ は 1 週間キャッシュ（ハッシュ無しのファイル名なので immutable にはしない）", () => {
  // #482: セキュリティヘッダの複製が location 名と Cache-Control の間に入ったので隣接は見ない（値だけ固定）
  assert.match(siteConf, /add_header Cache-Control "public, max-age=604800";/);
});

// Issue #325: 存在しない URL が 200 を返していた（try_files の最後が /__spa-fallback.html だったため、
// タイプミスの議員 URL も外部の古いリンクも「中身のあるページ」として索引されうる）。
// 直し方は「try_files の最後を =404 にし、error_page 404 で fallback の本文を 404 のまま返す」。
// ただし /compare（#104）はクエリ依存でプリレンダーされないので、明示的に 200 で fallback を返す location が要る。
// Issue #610: 404 の本文は /__spa-fallback.html（ルート `/` だけの殻。JS 無しでは「読み込んでいます…」のまま）
// ではなく、catch-all をプリレンダーした /__not-found/index.html にした——JS 無しでも「見つかりません」が読める。
test("site.conf: プリレンダー済みは try_files、未知のパスは =404（本文は not-found ページ、ステータスは 404 のまま #325 / #610）", () => {
  const code = uncommented(siteConf);
  assert.match(code, /location \/ \{\s*try_files \$uri \$uri\/index\.html =404;/, "try_files の最後は =404");
  assert.doesNotMatch(code, /try_files [^;]*\/__spa-fallback\.html;/, "try_files で fallback に落とすと 200 になる（/compare の明示 location 以外）");
  assert.match(code, /error_page 404 \/__not-found\/index\.html;/, "404 の本文は catch-all のプリレンダー済み HTML（#610: JS 無しでも読める）");
  // Issue #746: **`location =`（完全一致）では足りない。** `try_files $uri $uri/index.html` が
  // `/__not-found` を `/__not-found/index.html` に内部解決し、`internal` は外部からの要求しか拒まないので
  // **`/__not-found` と `/__not-found/` が 200 のまま残った**（2026-09-13 の本番実測）。
  // `^~` は `location /` より優先されるので `try_files` 自体が走らない = 綴り違いごと塞げる。
  assert.match(
    code,
    /location \^~ \/__not-found \{[^}]*internal;/,
    "not-found は prefix ごと internal（#746: `=` だと /__not-found が try_files に拾われて 200 になる）",
  );
  assert.doesNotMatch(
    code,
    /location = \/__not-found\/index\.html \{/,
    "#746: 完全一致の location に戻すと /__not-found と /__not-found/ が 200 に戻る",
  );
  assert.match(code, /location = \/__spa-fallback\.html \{[^}]*internal;/, "/compare 専用の SPA shell も直接取得させない");
  assert.match(code, /gzip_types text\/css application\/javascript application\/json image\/svg\+xml application\/octet-stream;/);
});

// Issue #104: /compare はクエリ依存でプリレンダーしない。#325 で未知パスを 404 にしたので、
// /compare だけは「fallback の本文を 200 で返す」location を明示しないと壊れる。
test("site.conf: /compare はプリレンダー無しでも 200（クエリ依存の SPA ページ #104 / #325）", () => {
  const code = uncommented(siteConf);
  const block = code.match(/location = \/compare \{[\s\S]*?\n {4}\}/)?.[0];
  assert.ok(block, "location = /compare がある");
  assert.match(block, /try_files \/__spa-fallback\.html =404;/, "fallback の本文をそのまま 200 で返す（rewrite ではなく try_files。=404 は shell が消えたときの保険）");
  assert.doesNotMatch(block, /return 404/, "/compare を無条件に 404 にしてはいけない");
  // `=` の完全一致であること: `location /compare {` だと /compare/anything まで 200 になる
  assert.match(code, /location = \/compare \{/, "前方一致ではなく完全一致");
});

// Issue #325: 設定ファイルの文字列（上の 2 件）と、合成 docroot での実機検査（deploy/test/nginx-404.test.sh）に加えて、
// **本物のビルド成果物**に対して CI が curl で確かめる。合成 docroot は「プリレンダー済みページの形」を真似ただけで、
// 本物のビルドが同じ形をしている保証は無い（prerender.ts が変われば変わる）。docker-web は artifact の
// build/client をそのまま配信しているので、そこで叩くのが最後の砦になる。
test("ci.yml: docker-web は本物のビルドに対して、未知パスが 404・プリレンダー済みと /compare が 200 であることを curl で確かめる（#325）", () => {
  const job = ci.slice(ci.indexOf("  docker-web:"));
  const step = job.slice(orderIndexOf(job, "Not found (#325)"), orderIndexOf(job, "Legacy domain 301"));
  assert.ok(step.length > 0, "Not found (#325) のステップがある");
  // プリレンダー済み: 退行していないこと
  for (const p of ["/", "/members/", "/coverage/", "/assemblies/", "/rollcalls/"]) {
    assert.match(step, new RegExp(`expect ${p.replace(/\//g, "\\/")}\\s+200`), `${p} が 200 であることを確かめる`);
  }
  // 実在の議員 id は data/ から取る（ハードコードした id は data の作り直しで消える）
  assert.match(step, /MEMBER=\$\(basename/, "議員 id はビルド成果物から取る");
  assert.match(step, /expect "\/members\/\$MEMBER\/"\s+200/);
  // #104: プリレンダー無しの実在ルート
  assert.match(step, /expect '\/compare\?m=[^']*'\s+200/, "/compare が 200 であることを確かめる");
  // #325: 存在しないパス
  assert.match(step, /expect \/this-does-not-exist\/\s+404/);
  assert.match(step, /expect \/__spa-fallback\.html\s+404/, "fallback を直接は取れない");
  assert.match(step, /expect \/__not-found\/index\.html\s+404/, "#610: not-found の HTML も直接は取れない");
  // Issue #746: 綴り違い（末尾なし・スラッシュ付き）も本物のビルドに対して見る。
  // 本番では index.html だけが 404 で、この 2 つが 200 のまま残っていた。
  assert.match(step, /expect \/__not-found\s+404/, "#746: 末尾なしも直接は取れない");
  assert.match(step, /expect \/__not-found\/\s+404/, "#746: スラッシュ付きも直接は取れない");
  // 404 の本文（ステータスだけ 404 で中身は出す）
  assert.match(step, /lang="ja"/);
  assert.match(step, /noindex/);
  assert.match(step, /Hey developer/, "開発者向けメッセージが出ていないことを確かめる");
  // #610: curl は JS を実行しない。だから curl の応答は JS 無効の利用者が見るものと一致する。
  assert.match(step, /見つかりません/, "JS を実行しない curl でも「見つかりません」が読めることを確かめる（#610）");
  // #610: fallback は /compare と共有の仕組みなので、正常なページに 404 の文言が混ざっていないことも見る
  assert.match(step, /compare_body/, "/compare 側にも「見つかりません」が漏れていないかを確かめるステップがある（#610）");
  assert.ok(
    orderIndexOf(job, "Not found (#325)") > orderIndexOf(job, "docker compose -f deploy/docker-compose.yml up"),
    "コンテナを起動した後で叩く",
  );
});

// Issue #570: 上の3つの順序判定（本ファイル内、ci.yml 2箇所・deploy-site.yml 1箇所）は素の `indexOf` で書かれており、
// コメントに同じ文字列を書くと「最初の一致」がコメント側にずれて偽陽性になる。#556 の担当者が実測で踏んだ
// （コメントに `pnpm build` と書いたら既存テストが落ちた）。ここでは実際に ci.yml / deploy-site.yml の本文へ
// コメントを注入して、3箇所すべてで再現すること・orderIndexOf / orderLastIndexOf に変えれば直ること・
// 順序を本当に入れ替えたときは変わらず落ちること（回帰しないこと）を確かめる。
test("#570: indexOf によるステップ順序判定は、行頭コメントに同じ文字列を書くと偽陽性になる（現象の再現）", () => {
  // 1. ci.yml 1箇所目: browser-check を smoke より前に「言及」するコメントを docker-web の直後に置く
  const ciWithEarlyComment = ci.replace(
    "  docker-web:\n",
    "  docker-web:\n    # mentions browser-check -- --url before the real smoke step (#570 repro)\n",
  );
  const job1 = ciWithEarlyComment.slice(ciWithEarlyComment.indexOf("  docker-web:"));
  assert.ok(
    !(job1.indexOf("smoke -- --url http://127.0.0.1:8081") < job1.indexOf("browser-check -- --url")),
    "素の indexOf はコメントのせいで「smoke が先」の判定が崩れる（このテストは崩れることを確認するので反転させている）",
  );

  // 2. ci.yml 2箇所目: 「Not found (#325)」を docker compose up より前に言及するコメント
  const ciWithEarlyComment2 = ci.replace(
    "  docker-web:\n",
    '  docker-web:\n    # placeholder mentioning "Not found (#325)" before docker compose up (#570 repro)\n',
  );
  const job2 = ciWithEarlyComment2.slice(ciWithEarlyComment2.indexOf("  docker-web:"));
  assert.ok(
    !(job2.indexOf("Not found (#325)") > job2.indexOf("docker compose -f deploy/docker-compose.yml up")),
    "素の indexOf はコメントのせいで「起動後に叩く」の判定が崩れる",
  );

  // 3. build-site.yml: checkout / pnpm build のあいだに overlay があるかの判定
  //    （#1137 でビルドを deploy-site.yml から build-site.yml に移したので、対象がこちらになった）
  const buildSiteWithComment = buildSite.replace(
    "  build:\n",
    "  build:\n    # note: pnpm build happens here, mentioning actions/checkout too (#570 repro)\n",
  );
  const overlayAt = buildSiteWithComment.lastIndexOf("released-ref.sh overlay");
  assert.ok(
    !(overlayAt > buildSiteWithComment.indexOf("actions/checkout") && overlayAt < buildSiteWithComment.indexOf("pnpm build")),
    "素の indexOf はコメントのせいで「checkout の後・build の前」の判定が崩れる",
  );
});

test("#570: orderIndexOf / orderLastIndexOf はコメントを除いた本文で見るので、同じコメントを書いても崩れない", () => {
  const ciWithEarlyComment = ci.replace(
    "  docker-web:\n",
    "  docker-web:\n    # mentions browser-check -- --url before the real smoke step (#570 repro)\n",
  );
  const job1 = ciWithEarlyComment.slice(orderIndexOf(ciWithEarlyComment, "  docker-web:"));
  assert.ok(
    orderIndexOf(job1, "smoke -- --url http://127.0.0.1:8081") < orderIndexOf(job1, "browser-check -- --url"),
    "コメントを除いた本文で見れば、smoke が先であることは崩れない",
  );

  const ciWithEarlyComment2 = ci.replace(
    "  docker-web:\n",
    '  docker-web:\n    # placeholder mentioning "Not found (#325)" before docker compose up (#570 repro)\n',
  );
  const job2 = ciWithEarlyComment2.slice(orderIndexOf(ciWithEarlyComment2, "  docker-web:"));
  assert.ok(
    orderIndexOf(job2, "Not found (#325)") > orderIndexOf(job2, "docker compose -f deploy/docker-compose.yml up"),
    "コメントを除いた本文で見れば、起動後に叩くことは崩れない",
  );

  // #1137: 対象は build-site.yml（ビルドの順序を見る検査なので、ビルドが在るファイルを見る）
  const buildSiteWithComment = buildSite.replace(
    "  build:\n",
    "  build:\n    # note: pnpm build happens here, mentioning actions/checkout too (#570 repro)\n",
  );
  const overlayAt = orderLastIndexOf(buildSiteWithComment, "released-ref.sh overlay");
  assert.ok(
    overlayAt > orderIndexOf(buildSiteWithComment, "actions/checkout") && overlayAt < orderIndexOf(buildSiteWithComment, "pnpm build"),
    "コメントを除いた本文で見れば、checkout の後・build の前であることは崩れない",
  );
});

test("#570: orderIndexOf は偽陰性にならない――本当に順序を逆にすれば、先頭にコメントを書いても検出できる", () => {
  // 本当に browser-check を smoke より前に実行するよう入れ替え、さらにジョブ先頭へ
  // 「smoke -- --url ...」に見えるダミーコメントを置いて indexOf を騙そうとする。
  const smokeStep =
    "      - name: Smoke (URL mode, production container) — served pages, SPA fallback, security headers and cache policy\n" +
    "        run: pnpm --filter web smoke -- --url http://127.0.0.1:8081\n";
  const browserCheckStep =
    "      - name: Browser check (#194) — no console error / CSP violation on /, /members/, /rollcalls/, a member page; members search filters; and (#479) the records are readable with JavaScript disabled\n" +
    "        run: pnpm --filter web browser-check -- --url http://127.0.0.1:8081\n";
  assert.ok(ci.includes(smokeStep) && ci.includes(browserCheckStep), "fixture the test relies on must still exist verbatim in ci.yml");

  let reversed = ci.replace(browserCheckStep, "");
  reversed = reversed.replace(smokeStep, browserCheckStep + smokeStep);
  reversed = reversed.replace(
    "  docker-web:\n",
    "  docker-web:\n    # smoke -- --url http://127.0.0.1:8081 (fake comment trying to fool indexOf, #570 repro)\n",
  );

  const job = reversed.slice(orderIndexOf(reversed, "  docker-web:"));
  assert.ok(
    !(orderIndexOf(job, "smoke -- --url http://127.0.0.1:8081") < orderIndexOf(job, "browser-check -- --url")),
    "本当に順序が逆なら、コメントを除いても「smoke が先」という誤った判定を返してはいけない（偽陰性が無いこと）",
  );
});

// Issue #189: the container nginx must not log requests at all (the default combined format writes the User-Agent
// to stdout / docker logs, contradicting the privacy policy). Only the host nginx keeps its IP-less "noip" log.
test("site.conf: access_log off を server 全体に（既定 combined 形式は User-Agent を docker logs に残す #189）", () => {
  const code = uncommented(siteConf);
  const main = code.slice(code.indexOf("listen 80 default_server"));
  const server = main.slice(0, main.indexOf("location /"));
  assert.match(server, /^\s*access_log off;$/m, "access_log off at server level, not only in /__health");
  assert.doesNotMatch(code, /access_log\s+\/|log_format/, "no access log file anywhere in the container conf");
});

test("docker-compose: json-file の logging に max-size / max-file の上限（古い docker logs はローテーションで消える #189）", () => {
  assert.match(compose, /^x-web: &web\n(?:.*\n)*?\s+logging:\n\s+driver: json-file\n\s+options:\n\s+max-size: "\d+[kmg]"\n\s+max-file: "\d+"/m);
});

test("ホスト proxy: 自サイトの server block ごとに error_log（crit のみ。接続元 IP は診断ログに短期間だけ残る #189）", () => {
  const code = uncommented(hostProxy);
  const lines = code.match(/^\s*error_log \/var\/log\/nginx\/LOG_NAME\.error\.log crit;$/gm) ?? [];
  assert.equal(lines.length, 2, "one error_log per server block (:80 and :443)");
  const fromScript = setup.match(/^\s*error_log \/var\/log\/nginx\/LOG_NAME\.error\.log crit;$/gm) ?? [];
  assert.ok(fromScript.length >= 3, "template (2 blocks) + bootstrap block in vps-setup.sh");
  assert.match(setup, /^ensure_error_log\(\)/m, "certbot-managed confs get the line inserted idempotently");
});

test("ホスト nginx は proxy_pass http://127.0.0.1:PORT（vps-setup.sh が 8081/8083 を埋める）だけで、静的配信をしない", () => {
  const code = uncommented(hostProxy);
  assert.match(code, /proxy_pass http:\/\/127\.0\.0\.1:PORT;/);
  assert.match(code, /access_log \/var\/log\/nginx\/LOG_NAME\.access\.log noip;/);
  assert.doesNotMatch(code, /^\s*root\s/m);
  assert.doesNotMatch(code, /try_files/);
});

// #387: 「ホストはヘッダを付けない」（元は add_header 全部を禁じていた）の唯一の例外が HSTS。
// **TLS を終端しているのはホストだけ**なので、コンテナからは付けようがない
// （コンテナは 127.0.0.1 の平文で受けており、ブラウザが見ているのが https かを知らない）。
// それ以外のヘッダは今もコンテナ側（deploy/nginx/site.conf）の担当。
// この検査を「add_header を全部禁止」に戻すと HSTS が消えるので、**例外を1つだけ**にして固定する。
test("ホスト nginx が付けるヘッダは HSTS だけ（TLS 終端がホストにしか無いため。#387）", () => {
  const code = uncommented(hostProxy);
  const headers = code.match(/^\s*add_header\s+(\S+)/gm) ?? [];
  const names = headers.map((h) => h.trim().split(/\s+/)[1]);
  assert.deepEqual(names, ["Strict-Transport-Security"], "HSTS 以外のヘッダはコンテナ側の担当");
});

test("docker-compose: nginx:alpine を 127.0.0.1:8081 にだけ公開し、サイトは読み取り専用 bind mount、healthcheck と restart あり", () => {
  assert.match(compose, /image: nginx:[\d.]*-?alpine/);
  assert.match(compose, /"127\.0\.0\.1:8081:80"/);
  assert.doesNotMatch(compose, /"0\.0\.0\.0:|^\s*- "8081:80"/m);
  assert.match(compose, /:\/usr\/share\/nginx\/html:ro/);
  assert.match(compose, /\.\/nginx\/site\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro/);
  assert.match(compose, /healthcheck:/);
  assert.match(compose, /restart: unless-stopped/);
});

test("docker-compose: 本番は /var/www/giinrecord/site（rsync 先は不変）、ローカルは SITE_DIR で apps/web/build/client", () => {
  assert.match(compose, /\$\{SITE_DIR:-\/var\/www\/giinrecord\/site\}/);
});

test("docker-compose: web-staging は 127.0.0.1:8083 だけに公開し、/var/www/giinrecord/staging を同じ site.conf で読み取り専用配信する", () => {
  const at = compose.indexOf("web-staging:");
  assert.ok(at > 0, "web-staging service missing");
  const staging = compose.slice(at);
  // image / healthcheck / restart / logging come from the shared `x-web` anchor (same as `web`)
  assert.match(compose, /^x-web: &web\n\s+image: nginx:[\d.]*-?alpine/m);
  assert.match(staging, /<<: \*web/);
  assert.match(staging, /"127\.0\.0\.1:8083:80"/);
  assert.match(staging, /\$\{STAGING_SITE_DIR:-\/var\/www\/giinrecord\/staging\}:\/usr\/share\/nginx\/html:ro/);
  assert.match(staging, /\.\/nginx\/site\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro/);
  assert.doesNotMatch(compose, /"0\.0\.0\.0:|^\s*- "8083:80"/m);
});

test("vps-setup.sh: 何もインストールせず docker を実行もしない。ubuntu に docker 権限を与えない", () => {
  assert.doesNotMatch(setupCode, /apt-get|apt |curl |snap install|get\.docker/);
  assert.doesNotMatch(setupCode, /usermod|gpasswd/);
  assert.doesNotMatch(setupCode, /docker/);
});

test("vps-setup.sh: ホスト proxy の server block を書き、web root を作り、docker compose の手順を表示する", () => {
  assert.match(setup, /proxy_pass http:\/\/127\.0\.0\.1:PORT;/);
  assert.match(setup, /\/var\/www\/giinrecord\/site/);
  assert.match(setup, /docker compose -f .*docker-compose\.yml up -d/);
  assert.doesNotMatch(setup, /^\s*root \/var\/www/m, "host nginx must not serve the files directly");
});

test("vps-setup.sh と nginx-host-proxy.conf の server block は同一（ファイルが仕様、スクリプトが写し）", () => {
  const fromScript = setup.match(/<<'CONF'\n([\s\S]*?)\nCONF\n/g);
  assert.ok(fromScript && fromScript.length >= 1, "heredoc CONF not found");
  const blocks = fromScript.map((h) => h.replace(/^<<'CONF'\n/, "").replace(/\nCONF\n$/, ""));
  const expected = uncommented(hostProxy).trim();
  assert.ok(
    blocks.some((b) => uncommented(b).trim() === expected),
    "vps-setup.sh heredoc must match deploy/nginx-host-proxy.conf",
  );
});

// Issue #939: vps-setup.sh <domain> [port] — 8081 = production (giinrecord.conf, site/), 8083 = staging (giinrecord-staging.conf, staging/).
// deploy/test/render-host-proxy.sh は同じ関数で server block を stdout に描くだけ（root 不要）。
test("vps-setup.sh: port 8083 なら staging の conf 名・web root・ログ名（8081 が既定）。置換後に placeholder が残らない", () => {
  assert.match(setupCode, /PORT="\$\{2:-8081\}"/);
  assert.match(setup, /8081\)\s*NAME=giinrecord;\s*SITE_DIR=\/var\/www\/giinrecord\/site/);
  assert.match(setup, /8083\)\s*NAME=giinrecord-staging;\s*SITE_DIR=\/var\/www\/giinrecord\/staging/);
  assert.match(setup, /SITE_CONF=\/etc\/nginx\/sites-available\/\$NAME\.conf/);
  const render = (domain: string, port: string) => {
    const r = spawnSync("bash", [resolve(root, "deploy/test/render-host-proxy.sh"), domain, port], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const prod = render("giinrecord.jp", "8081");
  assert.match(prod, /server_name giinrecord\.jp www\.giinrecord\.jp;/);
  assert.match(prod, /proxy_pass http:\/\/127\.0\.0\.1:8081;/);
  assert.match(prod, /access_log \/var\/log\/nginx\/giinrecord\.access\.log noip;/);
  const staging = render("staging.giinrecord.jp", "8083");
  assert.match(staging, /server_name staging\.giinrecord\.jp;/);
  assert.doesNotMatch(staging, /www\./);
  assert.match(staging, /proxy_pass http:\/\/127\.0\.0\.1:8083;/);
  assert.match(staging, /access_log \/var\/log\/nginx\/giinrecord-staging\.access\.log noip;/);
  for (const out of [prod, staging]) assert.doesNotMatch(out, /\bPORT\b|LOG_NAME|\bDOMAIN\b|SERVER_NAMES|CF_GATE/);
  // Issue #163: only the staging 443 location / is gated (Cloudflare ranges + Cf-Access-Jwt-Assertion); production is open
  assert.match(staging, /include \/etc\/nginx\/snippets\/giinrecord-cloudflare-allow\.conf;/);
  assert.match(staging, /if \(\$http_cf_access_jwt_assertion = ""\) \{ return 403; \}/);
  assert.doesNotMatch(prod, /cloudflare|cf_access|403/);
  assert.match(hostProxy, /^CF_GATE$/m, "the template keeps the CF_GATE placeholder in the 443 location /");
  const bad = spawnSync("bash", [resolve(root, "deploy/test/render-host-proxy.sh"), "x.example", "9000"], { encoding: "utf8" });
  assert.notEqual(bad.status, 0, "unknown port must be rejected");
});

test("vps-setup.sh は shellcheck と bash -n を通る", () => {
  const n = spawnSync("bash", ["-n", resolve(root, "deploy/vps-setup.sh")], { encoding: "utf8" });
  assert.equal(n.status, 0, n.stderr);
  const sc = spawnSync("shellcheck", [resolve(root, "deploy/vps-setup.sh")], { encoding: "utf8" });
  if (sc.error) return; // shellcheck not installed locally; CI runs it
  assert.equal(sc.status, 0, sc.stdout);
});

test("ci.yml: docker compose config → up → URL モード smoke を 8081 と 8083 の両方で、staging の X-Robots-Tag も検査する", () => {
  assert.match(ci, /docker compose -f deploy\/docker-compose\.yml config/);
  assert.match(ci, /docker compose -f deploy\/docker-compose\.yml up -d/);
  assert.match(ci, /smoke -- --url http:\/\/127\.0\.0\.1:8081/);
  assert.match(ci, /smoke -- --url http:\/\/127\.0\.0\.1:8083/);
  assert.match(ci, /STAGING_SITE_DIR:/);
  assert.match(ci, /Host: staging\.giinrecord\.jp/);
  assert.match(ci, /x-robots-tag: noindex, nofollow/i);
});

// Issue #939: main push → staging（自動）、production は release.yml（workflow_dispatch + environment production）。
// Issue #659: 承認（required reviewers）は 3 つの environment とも置いていない（2026-09-08 実測で protection_rules は `[]`）。
// 日次データは deploy-data.yml が staging と production の両方へ流す（bot のマージは push イベントを起こさない）。
test("deploy-site.yml: 再利用ワークフロー。environment / site_origin / target_dir / ref を入力で受け、docker を呼ばない", () => {
  assert.match(deploySite, /workflow_call:/);
  for (const input of ["environment", "site_origin", "target_dir", "ref"]) assert.match(deploySite, new RegExp(`^\\s+${input}:`, "m"), input);
  assert.match(deploySite, /environment: \$\{\{ inputs\.environment \}\}/);
  // #1137: `SITE_ORIGIN` を env に置くのはビルドする側（build-site.yml）。deploy-site.yml は
  // それを input として受け取り、そのまま渡すだけである。
  assert.match(deploySite, /site_origin: \$\{\{ inputs\.site_origin \}\}/);
  assert.match(buildSite, /SITE_ORIGIN: \$\{\{ inputs\.site_origin \}\}/);
  assert.match(deploySite, /ref: \$\{\{ inputs\.ref \}\}/);
  assert.match(deploySite, /rsync -az --delete-after --exclude '\.well-known'/);
  assert.match(deploySite, /\/var\/www\/giinrecord\/\$TARGET_DIR\//);
  assert.match(deploySite, /TARGET_DIR: \$\{\{ inputs\.target_dir \}\}/);
  assert.doesNotMatch(uncommented(deploySite), /docker/);
  assert.doesNotMatch(uncommented(buildSite), /docker/);
  // #1137: rsync するのは deploy-site.yml だけ。ビルドする側は VPS に触らない。
  assert.doesNotMatch(uncommented(buildSite), /rsync/);
});

test("deploy-staging.yml: main への push で environment staging、SITE_ORIGIN=https://staging.giinrecord.jp、rsync 先 staging", () => {
  assert.match(deployStaging, /push:\s*\n\s*branches: \[main\]/);
  assert.match(deployStaging, /uses: \.\/\.github\/workflows\/deploy-site\.yml/);
  assert.match(deployStaging, /environment: staging/);
  assert.match(deployStaging, /site_origin: https:\/\/staging\.giinrecord\.jp/);
  assert.match(deployStaging, /target_dir: staging/);
  assert.doesNotMatch(deployStaging, /production/);
});

test("release.yml: workflow_dispatch（入力 ref、既定 main）だけで起動し、environment production へ rsync 先 site", () => {
  assert.match(release, /workflow_dispatch:/);
  assert.doesNotMatch(release, /^\s*push:/m);
  assert.doesNotMatch(release, /^\s*schedule:/m);
  assert.match(release, /^\s+ref:\s*\n(\s+\w+:[^\n]*\n)*?\s+default: main$/m);
  assert.match(release, /environment: production\s*$/m);
  assert.match(release, /site_origin: \$\{\{ vars\.SITE_ORIGIN \}\}/);
  assert.match(release, /target_dir: site/);
  assert.match(release, /ref: \$\{\{ inputs\.ref \}\}/);
});

/**
 * Issue #659: `deploy.md` は 2 か所で「`production` は required reviewers で承認待ちになる」と書いていたが、
 * **実際には 3 つの environment とも protection_rules が `[]` で、承認なしで本番に出る**
 * （2026-09-08 に `gh api repos/uonoko1/giinrecord/environments` で実測。全 3,256 run 中 `?status=waiting` は 0）。
 *
 * この食い違いは 2 つの実害を出した:
 *   1. 「Release は人間の承認が要る」と読んだ結果、**69 コミット分リリースが遅れた**
 *   2. 「承認があるから安全」という誤った安心（実際の守りは CI の必須 4 件だけ）
 *
 * environment の保護ルールは**リポジトリの中身ではない**ので、ここからは直接検証できない。
 * 検証できるのは「文書とワークフローが、置いていない実態と矛盾する約束をしていないか」だけである。
 * だから**約束の文言そのもの**を禁じる（実態を変えるときは、この行も一緒に直すことになる）。
 */
test("#659: 承認待ちを約束する記述が docs / workflow に残っていない（実態は protection_rules なし）", () => {
  const files = [
    "docs/ops/deploy.md",
    "docs/ops/etl.md",
    "README.md",
    "deploy/README.md",
    ".github/workflows/release.yml",
    ".github/workflows/deploy-site.yml",
    ".github/workflows/deploy-data.yml",
  ];
  // denylist ではなく allowlist にする。
  //
  // 最初は「`required reviewers =` を禁じる」という denylist で書いたが、変異テストで**4 件すり抜けた**
  // （`required reviewers approve` / `required reviewers が設定されている` / `NO required reviewers` /
  // `secrets + reviewers`）。禁じたい言い回しを列挙する方式では、言い換えを全部は塞げない。
  //
  // そこで **`reviewers` という語が出てくる行を全部拾い、そのうち「置いていない」と明示している行だけを
  // 許す**形にした。新しい言い回しで「承認が要る」と書けば、それは許可リストに載っていないので落ちる。
  const ALLOWED = [
    // 「置いていない」と否定している行だけを許す（日本語・英語の両方）。
    /置いていない|置かない/,
    /承認待ちにはならない|承認待ちは無い|承認は無い|承認なし/,
    /(no|without|neither|never)\s/i,
    /reviewers は[^。]*(無い|ない|置か)/,
    // 「もし将来置くなら」という条件形（実態の主張ではない）
    /将来|later|if .* reviewers/i,
    // 「protection_rules は空だ」と実測を書いている行（`protection_rules` を含むだけでは許さない——
    // 変異テストで、対処欄に `protection_rules` を書いた行がそれだけで素通りした）
    /protection_rules[^\n]*(\[\]|`\[\]`|なし|空)/,
  ];
  const offenders: string[] = [];
  for (const f of files) {
    for (const [i, line] of read(f).split("\n").entries()) {
      if (!/reviewers|承認待ち|Review deployments/i.test(line)) continue;
      if (ALLOWED.some((re) => re.test(line))) continue;
      offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `承認（required reviewers）があるかのように読める行が残っている。実態は protection_rules なし:\n${offenders.join("\n")}`,
  );
});

test("#659: Release の CLI 起動コマンドが docs にある（フル SHA を渡す形。短縮 SHA は checkout が解決できない）", () => {
  const deployMd = read("docs/ops/deploy.md");
  // `--ref main`（ワークフロー定義の出どころ）と `-f ref=`（リリースする ref）は別物。両方要る。
  assert.match(deployMd, /gh workflow run release\.yml --ref main -f ref=\$\(git rev-parse origin\/main\)/);
  // `--short` を書くと 20 行上に書いてある罠（#939 の checkout 失敗）をそのまま踏む。
  assert.doesNotMatch(deployMd, /git rev-parse --short origin\/main\)/);
  assert.match(read("README.md"), /gh workflow run release\.yml --ref main -f ref=/);
  // link-check.yml（#646、週1）も手で走らせられる。入力は無いので `--ref main` だけ。
  assert.match(deployMd, /gh workflow run link-check\.yml --ref main/);
  assert.match(read(".github/workflows/link-check.yml"), /^\s*workflow_dispatch:\s*$/m);
});

test("deploy-data.yml: workflow_dispatch（etl.yml / districts.yml から）で staging と production-data の両方へ main を配る", () => {
  assert.match(deployData, /workflow_dispatch:/);
  assert.match(deployData, /environment: staging/);
  assert.match(deployData, /environment: production-data/);
  assert.match(deployData, /target_dir: staging/);
  assert.match(deployData, /target_dir: site/);
  assert.doesNotMatch(deployData, /environment: production\s*$/m, "the data path must stay on production-data, separate from the release path");
  for (const f of [".github/workflows/etl.yml", ".github/workflows/districts.yml"]) {
    assert.match(read(f), /gh workflow run deploy-data\.yml --ref main/, `${f} must dispatch deploy-data.yml`);
    assert.doesNotMatch(read(f), /gh workflow run deploy\.yml/, `${f} still dispatches the removed deploy.yml`);
  }
});

// Issue #134: production の日次データは「最後にリリースした ref のコード + main の data/」。release.yml が成功時にタグ
// `released` を動かし、deploy-data.yml はそれを resolve して deploy-site.yml に ref として渡し、data_ref: main で overlay する。
test("release.yml: 成功時だけ GITHUB_TOKEN（contents: write）で refs/tags/released を released sha へ動かす", () => {
  assert.match(release, /^\s+released-tag:\s*\n\s+(#[^\n]*\n\s+)*needs: production$/m, "runs after (and only on success of) the production job");
  assert.match(release, /contents: write/);
  assert.match(release, /needs\.production\.outputs\.sha/);
  assert.match(release, /refs\/tags\/released/);
  // #1137: **この 1 行はファイル全体を見ていた。** `secrets: inherit` をやめて DEPLOY_* を
  // 名指しで渡すようにしたので、`production` job（`deploy-site.yml` を呼ぶ側）には
  // `DEPLOY_SSH_KEY:` の行が在る。**守りたいのは「`released-tag` job が鍵を持たないこと」**
  // なので、その job の本文だけを見る（ファイル全体で禁じると、渡す側の 1 行で落ちてしまう）。
  const tagJob = release.slice(release.indexOf("  released-tag:"));
  assert.doesNotMatch(tagJob, /DEPLOY_/, "the tag job must not touch the deploy key");
  // `production` job のほうは、鍵を**渡す**だけで自分では使わない（`uses:` の job なので step が無い）
  const prodJob = release.slice(release.indexOf("  production:"), release.indexOf("  released-tag:"));
  assert.match(prodJob, /DEPLOY_SSH_KEY: \$\{\{ secrets\.DEPLOY_SSH_KEY \}\}/, "#1137: 名指しで渡す形になっていない");
  assert.doesNotMatch(prodJob, /secrets: inherit/, "#1137: inherit は宣言していない secret まで流す");
});

test("deploy-site.yml: data_ref 入力（既定空）で released-ref.sh overlay を呼び、ビルドした sha を output に出す", () => {
  // #1137: `data_ref` の入口は deploy-site.yml のまま（呼び出し元の契約）。overlay を**実行する**のは
  // ビルド側（build-site.yml）に移った。両方を見る——入口だけ見ると渡し忘れに気づけない。
  assert.match(deploySite, /^\s+data_ref:\s*\n(\s+\w+:[^\n]*\n)*?\s+default: ""$/m);
  assert.match(deploySite, /data_ref: \$\{\{ inputs\.data_ref \}\}/, "#1137: deploy-site.yml が data_ref をビルド側に渡していない");
  assert.match(buildSite, /^\s+data_ref:\s*\n(\s+\w+:[^\n]*\n)*?\s+default: ""$/m);
  assert.match(buildSite, /scripts\/ci\/released-ref\.sh overlay "\$DATA_REF"/);
  assert.match(buildSite, /DATA_REF: \$\{\{ inputs\.data_ref \}\}/);
  // #1137: `pnpm build` する job と deploy 鍵を持つ job を割ったので、`sha` を出すのは
  // **ビルド側（`build`）**になった（checkout して HEAD を読むのはそちらだけ）。
  // **この 1 行は綴りしか見ていない。** 束縛が step の出力まで辿れることは
  // workflow-released-chain.test.ts と workflow-deploy-split.test.ts が構造で見ている。
  assert.match(deploySite, /^\s+sha:\s*\n\s+description:[^\n]*\n\s+value: \$\{\{ jobs\.build\.outputs\.sha \}\}$/m);
  // #1137: overlay / checkout / build は build-site.yml の側に在る
  const overlayAt = orderLastIndexOf(buildSite, "released-ref.sh overlay");
  assert.ok(
    overlayAt > orderIndexOf(buildSite, "actions/checkout") && overlayAt < orderIndexOf(buildSite, "pnpm build"),
    "overlay runs after checkout and before the build",
  );
});

test("deploy-data.yml: staging は main、production は released-ref.sh resolve の ref + data_ref: main", () => {
  const staging = deployData.slice(deployData.indexOf("  staging:"), deployData.indexOf("  production:"));
  assert.match(staging, /ref: main/);
  assert.doesNotMatch(staging, /data_ref/);
  const production = deployData.slice(deployData.indexOf("  production:"));
  // Issue #1017: **この 1 行は「`ref:` に何と書いてあるか」しか見ていない。**
  // `needs: resolve` の行だけを消すと文字列はそのまま残るので通ってしまい、
  // `needs.resolve.outputs.ref` は**空文字**に解決されて main が本番に出る（#134 違反）。
  // 実測（2026-09-25）: `needs: resolve` を消した状態で
  // deploy-docker.test.ts + workflow-deploy-data-push.test.ts の 51 件が 51/51 緑だった。
  // **鎖（needs → outputs → with.ref）そのものを見る検査は workflow-needs-resolve.test.ts にある。**
  assert.match(production, /ref: \$\{\{ needs\.resolve\.outputs\.ref \}\}/);
  assert.match(production, /data_ref: main/);
  assert.match(deployData, /scripts\/ci\/released-ref\.sh resolve/);
});

test("released-ref.sh: resolve / overlay のテスト（scripts/ci/test/released-ref.test.sh）が通る", () => {
  const r = spawnSync("bash", [resolve(root, "scripts/ci/test/released-ref.test.sh")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("staging-setup.sh: 1 回だけの root 作業のテスト（deploy/test/staging-setup.test.sh）が通る", () => {
  const r = spawnSync("bash", [resolve(root, "deploy/test/staging-setup.test.sh")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// Issue #119: 改名（seiji-kiroku → giinrecord）の追従。パス・conf 名・project name は新名で、go-live.sh は旧環境を移行する。
test("compose project / パス / nginx conf / 計測 cron はすべて giinrecord 名", () => {
  assert.match(compose, /^name: giinrecord$/m);
  assert.match(setup, /\/etc\/nginx\/sites-available\/\$NAME\.conf/);
  assert.match(setup, /\/etc\/nginx\/conf\.d\/giinrecord-noip-log\.conf/);
  assert.match(deploySite, /\/var\/www\/giinrecord\//);
  const analytics = read("deploy/analytics/vps-analytics-setup.sh");
  assert.match(analytics, /\/etc\/cron\.d\/giinrecord-analytics/);
  assert.match(analytics, /\/usr\/local\/lib\/giinrecord-analytics/);
  assert.match(analytics, /\/var\/log\/nginx\/giinrecord\.access\.log/);
  for (const f of [
    "deploy/go-live.sh",
    "deploy/staging-setup.sh",
    "deploy/vps-setup.sh",
    "deploy/docker-compose.yml",
    "deploy/nginx-host-proxy.conf",
    ".github/workflows/deploy-site.yml",
    ".github/workflows/deploy-staging.yml",
    ".github/workflows/release.yml",
    ".github/workflows/deploy-data.yml",
  ]) {
    // go-live.sh は移行元として OLD=seiji-kiroku を 1 箇所だけ持つ
    const code = uncommented(read(f)).replace(/^OLD=seiji-kiroku$/m, "");
    assert.doesNotMatch(code, /seiji-kiroku/, `${f} still references the old name`);
  }
});

test("go-live.sh: 旧パス移行のテスト（deploy/test/go-live.test.sh）が通る", () => {
  const r = spawnSync("bash", [resolve(root, "deploy/test/go-live.test.sh")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("docker compose config が通る（docker がある環境のみ）", () => {
  const r = spawnSync("docker", ["compose", "-f", resolve(root, "deploy/docker-compose.yml"), "config", "--quiet"], {
    encoding: "utf8",
    env: { ...process.env, SITE_DIR: resolve(root, "apps/web/build/client"), STAGING_SITE_DIR: resolve(root, "apps/web/build/client") },
  });
  if (r.error) return;
  assert.equal(r.status, 0, r.stderr);
});
