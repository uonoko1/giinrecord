import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import iconv from "iconv-lite";
import { LOCAL_SOURCES, type LocalSource } from "../src/local-assemblies.ts";
import { runKeepingPublished } from "../src/local-published-sessions.ts";
import { runAkita } from "../src/sources/local/akita/index.ts";
import { runAomori } from "../src/sources/local/aomori/index.ts";
import { runGunma } from "../src/sources/local/gunma/index.ts";
import { runKochi } from "../src/sources/local/kochi/index.ts";
import { runKumamoto } from "../src/sources/local/kumamoto/index.ts";
import { runMie } from "../src/sources/local/mie/index.ts";
import { runMiyagi } from "../src/sources/local/miyagi/index.ts";
import { runNara } from "../src/sources/local/nara/index.ts";
import { runOita } from "../src/sources/local/oita/index.ts";
import { runOkinawa } from "../src/sources/local/okinawa/index.ts";
import { runSaga } from "../src/sources/local/saga/index.ts";
import { runShiga } from "../src/sources/local/shiga/index.ts";
import { runShimane } from "../src/sources/local/shimane/index.ts";
import { DISTRICT_PAGES } from "../src/sources/local/shimane/roster.ts";
import { runTokushima } from "../src/sources/local/tokushima/index.ts";
import { runTottori } from "../src/sources/local/tottori/index.ts";
import { runYamanashi } from "../src/sources/local/yamanashi/index.ts";
import "./pdf-once.ts";

/**
 * 年が替わった直後の県のサイト。保存してある実物のページに令和9年の欄を足して、取得部を通しで流す。
 * どの形でも、公開済みの会期と採決を保ったまま成功する。読み方が合わなくなったページは、これまでどおり止まる。
 */
type Pages = Record<string, string>;
interface Fetcher { text(url: string): Promise<string>; textShiftJis(url: string): Promise<string>; bytes(url: string): Promise<Buffer> }
interface Prefecture {
  run: (opts: { sessions: number; fetchedAt: string; fetcher: Fetcher }) => ReturnType<LocalSource["run"]>;
  sessions: number;
  /** 票の無い会期も `sessions` の 1 つに数える県。既定の `sessions` は 10 以上なので、1 つ使われても広げ直しで戻る */
  countsEmpty?: true;
  /** 県のページと PDF（URL → フィクスチャの名前か、その場で書いた HTML） */
  site: Pages;
  /** 年が替わったあとの形。名前 → 差し替えるページの HTML */
  newYear: Record<string, Pages>;
  /** 読み方が合わなくなった形。名前 → [HTML, 例外の文言] */
  broken?: Record<string, [Pages, RegExp]>;
}

const read = (file: string): Buffer => readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
const html = (file: string): string => (file.startsWith("shiga/") ? iconv.decode(read(file), "Shift_JIS") : read(file).toString("utf-8"));
/** `anchor` の直前に `added` を足す */
function before(file: string, anchor: string, added: string): string {
  const page = html(file);
  const at = page.indexOf(anchor);
  assert.ok(at >= 0, `${file} に ${anchor} が無い`);
  return page.slice(0, at) + added + page.slice(at);
}

function fetcherOf(site: Pages, replaced: Pages): Fetcher {
  const page = async (url: string): Promise<string> => replaced[url] ?? (site[url]?.startsWith("<") ? site[url] : site[url] ? html(site[url]) : assert.fail(`HTTP 404 ${url}`));
  return { text: page, textShiftJis: page, bytes: async (url) => (site[url] ? read(site[url]) : assert.fail(`HTTP 404 ${url}`)) };
}

const AKITA = "https://pref.akita.gsl-service.net/doc";
const AOMORI = "https://www.pref.aomori.lg.jp/soshiki/gikai";
const GUNMA = "https://www.pref.gunma.jp";
const KOCHI = "https://gikai.pref.kochi.lg.jp";
const KUMAMOTO = "https://www.pref.kumamoto.jp";
const MIE = "https://www.pref.mie.lg.jp";
const MIYAGI = "https://www.pref.miyagi.jp";
const NARA = "https://www.pref.nara.lg.jp";
const OITA = "https://www.pref.oita.jp";
const OKINAWA = "https://www.pref.okinawa.lg.jp";
const SAGA = "https://www.pref.saga.lg.jp/gikai";
const SHIGA = "https://www.shigaken-gikai.jp";
const SHIMANE = "https://www.pref.shimane.lg.jp/gikai";
const TOKUSHIMA = "https://www.pref.tokushima.lg.jp";
const TOTTORI = "https://www.pref.tottori.lg.jp";
const YAMANASHI = "https://www.pref.yamanashi.jp";

const MIE_DISTRICTS = ["08094011308", "08095011309", "08097011311", "08098011312", "08100011314", "08101011315", "08102011316", "08103011317", "08104011318", "08105011319", "08106011320", "08107011321", "08109011323", "08110011324", "08111011325"];
const mieIndex = `${MIE}/KENGIKAI/07976009017.htm`;
const mieYear = (rest: string): Pages => ({ [mieIndex]: before("mie/07976009017.htm", "<h2>令和８年定例会</h2>", `<h2>令和９年定例会</h2>${rest}`) });
const MIE_VOTES = "<h3>議員別の賛否等の状況</h3>";

const miyagiIndex = `${MIYAGI}/site/kengikai/kakohonkaigi.html`;
const miyagiYear = (rest: string): string => before("miyagi/kakohonkaigi.html", "<h2>令和8年2月定例会（第399回）</h2>", `<h2>令和9年2月定例会（第403回）</h2>${rest}`);

const sagaIndex = `${SAGA}/list01707.html`;
const sagaYear = (body: string): Pages => ({
  [sagaIndex]: before("saga/index.html", '<div class="midashi"><a href="list06635.html">令和8年</a></div>', '<div class="midashi"><a href="list09000.html">令和9年</a></div>'),
  [`${SAGA}/list09000.html`]: body,
});
const sagaBody = (inner: string): string => `<div class="RightArea"><h1 class="classTitle">令和9年</h1>${inner}</div>`;

const shimaneSaikin = `${SHIMANE}/ugoki/saikin/`;
const shimaneMoved = { [`${SHIMANE}/ugoki/gikai_kako/`]: before("shimane/gikai_kako.html", "<h3", '<p><a href="/gikai/ugoki/saikin/r0806/">令和８年６月定例会（第４９９回）</a></p>') };
const shimaneRecent = (inner: string): string => `<div id="page-content"><h2>最近の定例会の概要</h2>${inner}</div>`;

const tokushimaIndex = `${TOKUSHIMA}/gikai/honkaigi/gaiyou/`;
const tokushimaYear = (figure: string): Pages => ({
  [tokushimaIndex]: `<h2>令和9年 定例会の概要</h2><a href="/gikai/honkaigi/gaiyou/r08/">令和8年 定例会の概要</a>${figure}`,
  [`${tokushimaIndex}r08/`]: html("tokushima/gaiyou.html"),
});
const tokushimaFigure = (links: string): string => `<figure><figcaption>2月 定例会</figcaption><ul><li><a href="/gikai/honkaigi/r09/1/">議案等</a></li>${links}</ul></figure>`;

const tottoriYear = (link: string): string => before("tottori/87621.htm", '<h2', `<h2>◆令和９年</h2><p>${link}</p>`);
const tottoriFebruary = tottoriYear('<a href="/331302.htm">2月定例会</a>');
const tottoriResults = (inner: string): Pages => ({
  [`${TOTTORI}/87621.htm`]: tottoriFebruary, [`${TOTTORI}/331302.htm`]: '<a href="/331999.htm">議案等の議決結果</a>',
  [`${TOTTORI}/331999.htm`]: `<h1>令和9年2月定例会の議決結果</h1><div id="ContentPane">${inner}</div>`,
});

const okinawaIndex = `${OKINAWA}/kensei/gikai/1016839/index.html`;
const okinawaYear = (year: string, session = ""): Pages => ({
  [okinawaIndex]: before("okinawa/index.html", '<li', '<li><a href="../../../kensei/gikai/1016839/1050000/index.html">議会情報　令和9年</a></li>'),
  [`${OKINAWA}/kensei/gikai/1016839/1050000/index.html`]: `<article id="content"><ul class="listlink">${year}</ul></article>`,
  [`${OKINAWA}/kensei/gikai/1016839/1050000/1.html`]: `<article id="content">${session}</article>`,
});
const okinawaSession = '<li><a href="1.html">議会情報　令和9年　第1回（2月定例会）</a></li>';
const OKINAWA_VOTES = "<h4>議決状況（議案等に対する議員の賛否状況）</h4>";

const shigaYears = before("shiga/years.html", '<li><a href="g07_Congress.asp?Y1=2026">', '<li><a href="g07_Congress.asp?Y1=2027">令和9年度</a></li>');
const shigaYear = (year: string, meeting = ""): Pages => ({
  [`${SHIGA}/voices/g07_Congress.asp?YMSel=9999`]: shigaYears,
  [`${SHIGA}/voices/g07_Congress.asp?Y1=2027`]: "<html><body></body></html>",
  [`${SHIGA}/voices/g07_Congress.asp?Y1=2027&Tmode=0`]: `<html><body>${year}</body></html>`,
  [`${SHIGA}/g07_gian_sanpi.asp?KaigiID=999`]: `<html><body>${meeting}</body></html>`,
});

const gunmaYear = (year: string): Pages => ({
  [`${GUNMA}/site/gikai/list27.html`]: '<div id="main_body"><a href="/site/gikai/y9.html">令和9年</a><a href="/site/gikai/y8.html">令和8年</a></div>',
  [`${GUNMA}/site/gikai/y9.html`]: `<div id="main_body"><h1>令和9年</h1>${year}</div>`,
  [`${GUNMA}/site/gikai/s9.html`]: '<div id="main_body"><h1>令和9年第1回定例会　知事提出議案</h1></div>',
  [`${GUNMA}/site/gikai/y8.html`]: '<div id="main_body"><a href="/site/gikai/s8.html">令和8年第3回定例会　知事提出議案</a></div>',
  [`${GUNMA}/site/gikai/s8.html`]: '<div id="main_body"><h1>令和8年第3回定例会　知事提出議案</h1><a href="/uploaded/attachment/722330.pdf">PDF</a></div>',
});

const PREFECTURES: Record<string, Prefecture> = {
  akita: {
    run: runAkita, sessions: 6,
    site: {
      [`${AKITA}/2018042300017/`]: "akita/giin.html", [`${AKITA}/2018051000199/`]: "akita/hub.html", [`${AKITA}/2018051000205/`]: "akita/years.html",
      [`${AKITA}/2026021300064/`]: "akita/year-2026021300064.html", [`${AKITA}/2026021300064/file_contents/080319.pdf`]: "akita/080319.pdf",
    },
    newYear: Object.fromEntries(Object.entries({ "空の欄": "", "採決の PDF がまだ無い": "<p>2月議会 日程はこちら</p><a href=\"file_contents/nittei.pdf\">日程</a>" }).map(([name, body]) => [name, {
      [`${AKITA}/2018051000199/`]: before("akita/hub.html", "<p", '<p><a href="/doc/2027010400001/#R9">令和9年</a></p>'),
      [`${AKITA}/2027010400001/`]: `<h1>定例会・臨時会の概要【令和9年】</h1><article class="contentGpArticleDoc">${body}</article>`,
    }])),
  },
  aomori: {
    run: runAomori, sessions: 6,
    site: {
      [`${AOMORI}/giin-kaiha.html`]: "aomori/giin-kaiha.html", [`${AOMORI}/giin-senkyoku.html`]: "aomori/giin-senkyoku.html",
      [`${AOMORI}/katsudo-shinsakekka.html`]: "aomori/katsudo-shinsakekka.html", [`${AOMORI}/files/322teirei_sanpi.pdf`]: "aomori/322teirei_sanpi.pdf",
    },
    newYear: Object.fromEntries(Object.entries({
      "空の欄": '<h3>令和9年2月第329回定例会</h3>',
      "採決の PDF がまだ無い": '<h3>令和9年2月第329回定例会</h3><div class="textleft"><a href="files/329_giinhatugian.pdf">議員提出議案の内容</a></div>',
    }).map(([name, body]) => [name, { [`${AOMORI}/katsudo-shinsakekka.html`]: before("aomori/katsudo-shinsakekka.html", "<h3", body) }])),
  },
  gunma: {
    run: runGunma, sessions: 1, countsEmpty: true,
    site: { [`${GUNMA}/site/gikai/25704.html`]: "gunma/roster.html", [`${GUNMA}/uploaded/attachment/722330.pdf`]: "gunma/722330.pdf" },
    newYear: { "空の欄": gunmaYear(""), "採決の PDF がまだ無い": gunmaYear('<a href="/site/gikai/s9.html">令和9年第1回定例会　知事提出議案</a>') },
  },
  kochi: {
    run: runKochi, sessions: 1,
    site: { [`${KOCHI}/member/categories/`]: "kochi/member-categories.html", [`${KOCHI}/activity/decision.html`]: "kochi/decision.html", [`${KOCHI}/_files/00156424/0806.pdf`]: "kochi/0806.pdf" },
    newYear: { "採決の PDF がまだ無い": { [`${KOCHI}/activity/decision.html`]: before("kochi/decision.html", "<body", "<p>令和９年２月定例会議決結果一覧（準備中）</p>") } },
  },
  kumamoto: {
    run: runKumamoto, sessions: 4, countsEmpty: true,
    site: {
      [`${KUMAMOTO}/site/gikai/51859.html`]: "kumamoto/roster.html", [`${KUMAMOTO}/site/gikai/list4-16.html`]: "kumamoto/index.html",
      [`${KUMAMOTO}/site/gikai/257839.html`]: "kumamoto/session-r8-02.html", [`${KUMAMOTO}/uploaded/attachment/302534.pdf`]: "kumamoto/302534.pdf",
      ...Object.fromEntries([284769, 278301, 269212].map((n) => [`${KUMAMOTO}/site/gikai/${n}.html`, '<div id="main_body"></div>'])),
    },
    newYear: { "採決の PDF がまだ無い": {
      [`${KUMAMOTO}/site/gikai/list4-16.html`]: before("kumamoto/index.html", "<li", '<li><a href="/site/gikai/290000.html">令和9年2月定例会 知事提出議案等</a></li>'),
      [`${KUMAMOTO}/site/gikai/290000.html`]: '<div id="main_body"><h1>令和9年2月定例会 知事提出議案等</h1><a href="/uploaded/attachment/1.pdf">議案第1号</a></div>',
    } },
  },
  mie: {
    run: runMie, sessions: 1,
    site: {
      [`${MIE}/KENGIKAI/08089011294.htm`]: "mie/meibo-50on.htm", [`${MIE}/KENGIKAI/08096011310.htm`]: "mie/meibo-senkyoku.htm", [mieIndex]: "mie/07976009017.htm",
      ...Object.fromEntries(MIE_DISTRICTS.map((d) => [`${MIE}/KENGIKAI/${d}.htm`, `mie/senkyoku-${d}.htm`])),
      ...Object.fromEntries(["001235880", "001242584", "001249930", "001256778", "001263901"].map((p) => [`${MIE}/common/content/${p}.pdf`, `mie/${p}.pdf`])),
    },
    newYear: {
      "見出しだけ": mieYear(""),
      "空の欄": mieYear(`${MIE_VOTES}<ul></ul>`),
      "空の欄（一覧も無い）": mieYear(MIE_VOTES),
      "採決の PDF がまだ無い": mieYear(`<ul><li><a href="/KENGIKAI/1.htm">令和９年１月１９日</a></li></ul>${MIE_VOTES}<ul><li></li></ul>`),
    },
    broken: {
      "PDF が一覧の外に在る": [mieYear(`${MIE_VOTES}<ul></ul><p><a href="/common/content/1.pdf">令和９年１月</a></p>`), /has no links/],
      "票の載った会期より古い会期の欄が空": [{ [mieIndex]: html("mie/07976009017.htm").replace(/(<h2>令和７年定例会<\/h2>[\s\S]*?議員別の賛否等の状況<\/h3>\s*)<ul[\s\S]*?<\/ul>/, "$1<ul></ul>") }, /令和７年定例会.*has no links/],
    },
  },
  miyagi: {
    run: runMiyagi, sessions: 1,
    site: {
      ...Object.fromEntries(["kaiha", "kubetu", "gojuuon"].map((p) => [`${MIYAGI}/site/kengikai/18meibo-${p}.html`, `miyagi/18meibo-${p}.html`])),
      [miyagiIndex]: "miyagi/kakohonkaigi.html", [`${MIYAGI}/site/kengikai/hyoketu080318.html`]: "miyagi/hyoketu080318.html",
      [`${MIYAGI}/documents/63622/syuusei_hyouketsu080318.pdf`]: "miyagi/syuusei_hyouketsu080318.pdf",
    },
    newYear: {
      "空の欄": { [miyagiIndex]: miyagiYear("<ul></ul>") },
      "空の欄（一覧も無い）": { [miyagiIndex]: miyagiYear("") },
      "採決へのリンクがまだ無い": { [miyagiIndex]: miyagiYear('<ul><li><a href="/site/kengikai/honkaigi-nittei403.html">日程</a></li></ul>') },
      "採決の PDF がまだ無い": {
        [miyagiIndex]: miyagiYear('<ul><li><a href="/site/kengikai/hyoketu090318.html">各議員の表決状況</a></li></ul>'),
        [`${MIYAGI}/site/kengikai/hyoketu090318.html`]: '<div id="tmp_contents"><h1>各議員の表決状況</h1><p>準備中</p></div>',
      },
    },
    broken: {
      "リンクが一覧の外に在る": [{ [miyagiIndex]: miyagiYear('<p><a href="/site/kengikai/hyoketu090318.html">各議員の表決状況</a></p>') }, /no link list/],
      "票の載った会期より古い会期に PDF が無い": [{ [`${MIYAGI}/site/kengikai/hyoketu071217.html`]: '<div id="tmp_contents"><h1>各議員の表決状況</h1></div>' }, /but a newer session does/],
    },
  },
  nara: {
    run: runNara, sessions: 1,
    site: {
      [`${NARA}/n161/52534.html`]: "nara/52534.html", [`${NARA}/n161/18579.html`]: "nara/18579.html", [`${NARA}/n161/p114029.html`]: "nara/p114029.html",
      [`${NARA}/documents/24098/20260702_giinbetsu_hyoketsu.pdf`]: "nara/20260702_giinbetsu_hyoketsu.pdf",
    },
    newYear: { "採決の PDF がまだ無い": {
      [`${NARA}/n161/18579.html`]: html("nara/18579.html").replace('<div id="tmp_contents">', '$&<p><a href="/n161/p115000.html">令和9年2月定例会の概要</a></p>'),
      [`${NARA}/n161/p115000.html`]: '<div id="tmp_contents"><h1>令和9年2月定例会の概要</h1></div>',
    } },
  },
  oita: {
    run: runOita, sessions: 1, countsEmpty: true,
    site: {
      [`${OITA}/site/gikai/giin-senkyokubetsu.html`]: "oita/roster.html", [`${OITA}/site/gikai/list10000-10040.html`]: "oita/index.html", [`${OITA}/site/gikai/giantokekka-kako.html`]: "oita/past-index.html",
      [`${OITA}/site/gikai/teishutugiantokextuka8-4.html`]: "oita/session-2026-4.html", [`${OITA}/uploaded/attachment/2283350.pdf`]: "oita/2283350.pdf",
      [`${OITA}/site/gikai/teishutugiantokextuka8-3.html`]: '<div id="main_a"><h1>令和８年第３回定例会</h1></div>',
    },
    newYear: {
      "空の欄": { [`${OITA}/site/gikai/giantokekka-kako.html`]: before("oita/past-index.html", "<tr>", "<tr><td>令和９年</td><td></td><td></td><td></td><td></td><td></td></tr>") },
      "採決の PDF がまだ無い": {
        [`${OITA}/site/gikai/list10000-10040.html`]: before("oita/index.html", '<span class="article_title">', '<span class="article_title"><a href="/site/gikai/teishutugiantokextuka9-1.html">令和９年第１回定例会（提出議案と議決結果）</a></span>'),
        [`${OITA}/site/gikai/teishutugiantokextuka9-1.html`]: '<div id="main_a"><h1>令和９年第１回定例会</h1></div>',
      },
    },
  },
  okinawa: {
    run: runOkinawa, sessions: 1,
    site: {
      [`${OKINAWA}/kensei/gikai/1017039/1029763/1029769.html`]: "okinawa/roster.html", [okinawaIndex]: "okinawa/index.html", [`${OKINAWA}/kensei/gikai/1016839/1037683/index.html`]: "okinawa/year-r8.html",
      [`${OKINAWA}/kensei/gikai/1016839/1037683/1039367.html`]: "okinawa/session-r8-2.html", ...Object.fromEntries([1041820, 1041602].map((n) => [`${OKINAWA}/kensei/gikai/1016839/1037683/${n}.html`, '<article id="content"></article>'])),
      [`${OKINAWA}/_res/projects/default_project/_page_/001/039/367/0713_sanpi02.pdf`]: "okinawa/0713_sanpi02.pdf",
    },
    newYear: {
      "空の欄": okinawaYear(""),
      "採決の見出しがまだ無い": okinawaYear(okinawaSession, "<h2>会期日程</h2>"),
      "採決の見出しだけ": okinawaYear(okinawaSession, `${OKINAWA_VOTES}<h3>委員会提出議案</h3><ul><li><a href="1.pdf">議案</a></li></ul>`),
      "採決の一覧が空": okinawaYear(okinawaSession, `${OKINAWA_VOTES}<ul class="listlink"></ul>`),
    },
    broken: { "PDF が一覧の外に在る": [okinawaYear(okinawaSession, `${OKINAWA_VOTES}<p><a href="1.pdf">知事提出議案</a></p>`), /後に一覧が無い/] },
  },
  saga: {
    run: runSaga, sessions: 1,
    site: Object.fromEntries(Object.entries({
      "kiji00366725/index.html": "roster.html", "list01707.html": "index.html", "list06635.html": "year-r8.html", "list06636.html": "category-r8-teirei.html", "list06670.html": "category-r8-rinji.html",
      "list06680.html": "session-r8-06.html", "list06701.html": "session-r8-09.html", "list06732.html": "gian-r8-09.html", "kiji003119791/index.html": "gian-r8-06.html",
      "kiji003119791/3_119791_394982_up_cda325jj.pdf": "3_119791_394982_up_cda325jj.pdf",
    }).map(([url, file]) => [`${SAGA}/${url}`, `saga/${file}`])),
    newYear: {
      "空の欄": sagaYear(sagaBody("")),
      "種別だけ": { ...sagaYear(sagaBody('<a href="list09001.html">定例会</a>')), [`${SAGA}/list09001.html`]: sagaBody("") },
      "採決の PDF がまだ無い": {
        ...sagaYear(sagaBody('<a href="list09001.html">定例会</a>')), [`${SAGA}/list09001.html`]: sagaBody('<a href="list09002.html">令和9年2月定例会</a>'), [`${SAGA}/list09002.html`]: sagaBody(""),
      },
    },
    broken: {
      "本文が無い": [sagaYear("<main>令和9年</main>"), /種別ページへのリンクが読めない/],
      "種別の名前が変わった": [sagaYear(sagaBody('<a href="list09001.html">本会議</a>')), /種別ページへのリンクが読めない/],
    },
  },
  shiga: {
    run: runShiga, sessions: 1, countsEmpty: true,
    site: {
      [`${SHIGA}/g07_giinlistP.asp`]: "shiga/giinlist.html", [`${SHIGA}/voices/g07_Congress.asp?YMSel=9999`]: "shiga/years.html",
      [`${SHIGA}/voices/g07_Congress.asp?Y1=2026`]: "shiga/year-2026.html", [`${SHIGA}/voices/g07_Congress.asp?Y1=2026&Tmode=0`]: "shiga/year-2026-t0.html", [`${SHIGA}/g07_gian_sanpi.asp?KaigiID=256`]: "shiga/kaigi-256.html", [`${SHIGA}/g07_gian_sanpi.asp?KaigiID=258`]: "<html><body></body></html>",
      [`${SHIGA}/voices/GikaiDoc/attach/Congress/Kg907_sanpi-080810-1.pdf`]: "shiga/Kg907_sanpi-080810-1.pdf",
    },
    newYear: {
      "空の欄": shigaYear(""),
      "採決へのリンクがまだ無い": shigaYear("<h2>令和9年　2月定例会議</h2><ul><li>日程</li></ul>"),
      "採決の PDF がまだ無い": shigaYear('<h2>令和9年　2月定例会議</h2><ul><li><a href="../g07_gian_sanpi.asp?KaigiID=999">賛否状況</a></li></ul>'),
    },
  },
  shimane: {
    run: runShimane, sessions: 1,
    site: {
      [`${SHIMANE}/gaido/meibo/tiku.html`]: "shimane/meibo-tiku.html", ...Object.fromEntries(DISTRICT_PAGES.map((d) => [`https://www.pref.shimane.lg.jp${d.path}`, `shimane/meibo-${d.slug}.html`])),
      [shimaneSaikin]: "shimane/saikin.html", [`${SHIMANE}/ugoki/gikai_kako/`]: "shimane/gikai_kako.html", [`${shimaneSaikin}r0806/`]: "shimane/r0806.html",
      [`${shimaneSaikin}r0806/index.data/r0806_giinbetu_kekka.pdf`]: "shimane/r0806_giinbetu_kekka.pdf", [`${shimaneSaikin}r0806/index.data/r0806_giketu_kekka.pdf`]: "shimane/r0806_giketu_kekka.pdf",
      [`${SHIMANE}/ugoki/petition/`]: "shimane/petition.html", [`${SHIMANE}/ugoki/petition/index.data/seigan_R5-R8_R8.11.pdf`]: "shimane/seigan_r5-r8.pdf",
    },
    newYear: {
      "「最近」が空": { ...shimaneMoved, [shimaneSaikin]: shimaneRecent("") },
      "採決の PDF がまだ無い": {
        ...shimaneMoved, [shimaneSaikin]: shimaneRecent('<p><a href="/gikai/ugoki/saikin/r0902/">令和９年２月定例会（第５０２回）の概要</a></p>'),
        [`${shimaneSaikin}r0902/`]: '<div id="page-content"><h1>令和９年２月定例会の概要</h1></div>',
      },
    },
    broken: {
      "「最近」の会期の文言が読めない": [{ ...shimaneMoved, [shimaneSaikin]: shimaneRecent('<p><a href="/gikai/ugoki/saikin/r0902/">２月定例会のあらまし</a></p>') }, /no sessions found/],
      "「最近」が別のページ": [{ ...shimaneMoved, [shimaneSaikin]: '<div id="page-content"><h2>お知らせ</h2></div>' }, /no sessions found/],
      "「過去」が空": [{ [`${SHIMANE}/ugoki/gikai_kako/`]: '<div id="page-content"><h2>過去の定例会の概要</h2></div>' }, /no sessions found/],
    },
  },
  tokushima: {
    run: runTokushima, sessions: 1,
    site: {
      [`${TOKUSHIMA}/gikai/giin/kaihabetu/`]: "tokushima/giin-kaihabetu.html", [`${TOKUSHIMA}/gikai/giin/senkyoku/`]: "tokushima/giin-senkyoku.html", [tokushimaIndex]: "tokushima/gaiyou.html",
      [`${TOKUSHIMA}/gikai/honkaigi/r08/7314697/`]: "tokushima/7314697.html", [`${TOKUSHIMA}/file/attachment/1064407.pdf`]: "tokushima/1064407.pdf",
    },
    newYear: {
      "空の欄": tokushimaYear(""),
      "採決へのリンクがまだ無い": tokushimaYear(tokushimaFigure("")),
      "採決の PDF がまだ無い": {
        ...tokushimaYear(tokushimaFigure('<li><a href="/gikai/honkaigi/r09/2/">各議員の表決態度（審議の結果）</a></li>')),
        [`${TOKUSHIMA}/gikai/honkaigi/r09/2/`]: "<h1>令和9年2月定例会 各議員の表決態度(審議の結果）</h1>",
      },
    },
    broken: {
      "採決へのリンクの文言が変わった": [tokushimaYear(tokushimaFigure('<li><a href="/gikai/honkaigi/r09/2/">議員別の賛否</a></li>')), /expected exactly one/],
      "票の載った会期より古い会期に、採決へのリンクが無い": [{ [tokushimaIndex]: html("tokushima/gaiyou.html").replace(/<li[^>]*><a href="[^"]*7310454\/"[^>]*>[^<]*<\/a><\/li>/, "") }, /expected exactly one/],
      "票の載った会期より古い会期に PDF が無い": [{ [`${TOKUSHIMA}/gikai/honkaigi/r08/7310454/`]: "<h1>令和8年2月定例会 各議員の表決態度(審議の結果）</h1>" }, /but a newer session does/],
    },
  },
  tottori: {
    run: runTottori, sessions: 1,
    site: {
      [`${TOTTORI}/75928.htm`]: "tottori/75928.htm", [`${TOTTORI}/87621.htm`]: "tottori/87621.htm", [`${TOTTORI}/329482.htm`]: "tottori/329482.htm", [`${TOTTORI}/328133.htm`]: "tottori/328133.htm", [`${TOTTORI}/328150.htm`]: "tottori/328150.htm", [`${TOTTORI}/326488.htm`]: "tottori/326488.htm",
      [`${TOTTORI}/secure/1422217/R8.6giketsukekka0629.pdf`]: "tottori/R8.6giketsukekka0629.pdf", [`${TOTTORI}/secure/1422216/R8.6.29_seiganchinjogiketsukekka.pdf`]: "tottori/R8.6.29_seiganchinjogiketsukekka.pdf",
      [`${TOTTORI}/secure/1422215/r8.6.29giketsukekka.pdf`]: "tottori/R8.6.29_giinteishutsugian_giketsukekka.pdf", [`${TOTTORI}/secure/1422215/R8.6.29%20giinteishutsugian_giketsukekka.pdf`]: "tottori/R8.6.29_giinteishutsugian_giketsukekka.pdf",
    },
    newYear: {
      "空の欄": { [`${TOTTORI}/87621.htm`]: tottoriYear("") },
      "議決結果へのリンクがまだ無い": { [`${TOTTORI}/87621.htm`]: tottoriFebruary, [`${TOTTORI}/331302.htm`]: '<div id="ContentPane"><h2>議事日程（案）</h2></div>' },
      "採決の PDF がまだ無い": tottoriResults('<a href="/secure/1/R9.2gian01.pdf">議案第１～２号（補正予算関係）</a>'),
    },
    broken: {
      "議決結果のリンクに議決日が無い": [tottoriResults('<a href="/secure/1/a.pdf">可決 (pdf:418KB)</a>'), /議決日が無い/],
      "票の載った会期より古い会期に PDF が無い": [{ [`${TOTTORI}/326506.htm`]: '<h1>令和8年2月定例会の議決結果</h1><div id="ContentPane"></div>' }, /but a newer session does/],
    },
  },
  yamanashi: {
    run: runYamanashi, sessions: 1, countsEmpty: true,
    site: {
      [`${YAMANASHI}/gikaisom/kaihabetu_meibo.html`]: "yamanashi/kaiha.html", [`${YAMANASHI}/gikaisom/senkyokubetu_meibo.html`]: "yamanashi/senkyo.html", [`${YAMANASHI}/gikaisom/teireikainaiyo_index.html`]: "yamanashi/index.html",
      [`${YAMANASHI}/gikaisom/r8/teireikainaiyou_0812.html`]: "yamanashi/session-r8-12.html", [`${YAMANASHI}/documents/128311/sanpiichiran_1217.pdf`]: "yamanashi/sanpiichiran_1217.pdf",
    },
    newYear: { "採決の PDF がまだ無い": {
      [`${YAMANASHI}/gikaisom/teireikainaiyo_index.html`]: html("yamanashi/index.html").replace('<div id="tmp_contents">', '$&<p><a href="/gikaisom/r9/teireikainaiyou_0902.html">令和9年2月定例会</a></p>'),
      [`${YAMANASHI}/gikaisom/r9/teireikainaiyou_0902.html`]: '<div id="tmp_contents"><h1>令和9年2月定例会</h1></div>',
    } },
  },
};

const FETCHED_AT = "2027-01-04T20:00:00.000Z";
const run = (name: string, replaced: Pages, published: { id: string; rollcalls: number }[] = [], extra = 0) => {
  const { run: fetchAll, sessions, site } = PREFECTURES[name];
  const source: LocalSource = { ...LOCAL_SOURCES[name], run: (opts) => fetchAll({ ...opts, fetcher: fetcherOf(site, replaced) }) };
  return runKeepingPublished(source, published, { sessions: sessions + extra, fetchedAt: FETCHED_AT });
};

test("年明け: 公開している県をすべて確かめている", () => {
  assert.deepEqual(Object.keys(PREFECTURES).sort(), Object.keys(LOCAL_SOURCES).sort());
});

for (const [name, { newYear, countsEmpty, broken = {} }] of Object.entries(PREFECTURES)) {
  test(`年明け: ${name}: 令和9年の採決がまだ無くても、公開済みの採決を保って成功する`, async (t) => {
    // 群馬のページは作り物なので、欄の無い形も差し替えで作る
    const base = name === "gunma" ? { ...gunmaYear(""), [`${GUNMA}/site/gikai/list27.html`]: '<div id="main_body"><a href="/site/gikai/y8.html">令和8年</a></div>' } : {};
    const before = await run(name, base);
    const published = before.sessions.map((s) => ({ id: s.sessionId, rollcalls: s.rollcalls }));
    assert.ok(published.length > 0 && published.every((s) => s.rollcalls > 0));
    for (const [shape, pages] of Object.entries(newYear)) {
      await t.test(shape, async () => {
        const after = await run(name, pages, published, countsEmpty ? 1 : 0);
        assert.deepEqual(after.rollCalls, before.rollCalls);
        assert.deepEqual(after.sessions, before.sessions);
      });
    }
  });
  for (const [shape, [pages, message]] of Object.entries(broken)) {
    test(`年明け: ${name}: ${shape}なら止まる`, async () => { await assert.rejects(run(name, pages, [], 1), message); });
  }
}
