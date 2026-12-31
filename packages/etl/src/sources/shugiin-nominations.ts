import type { Nomination } from "@seiji-kiroku/shared";
import { tallyMismatch } from "../nominations.ts";
import { idsByDay, kanjiCount, linesOf, namesOf, readMeetings, ShugiinVoteParseError, splitVotes, voteSearchUrl } from "./shugiin-votes.ts";

/**
 * 衆議院本会議の内閣総理大臣の指名。会議録に、得票数と、だれに投票したかの議員全員の氏名が載る。
 * 第200〜222回に 7 日ある（2026-12-31 確認）。決選投票があったのは第215回だけ。
 */
const PHRASE = "内閣総理大臣の指名を行います";
const ANNOUNCED = /内閣総理大臣の指名(?:の決選投票)?(?=を行います)/;
const CAST = /^(.+)君に投票した者の氏名$/;
/** 決選投票の無効票の見出し。得票数の側では「ほかに無効」。 */
const INVALID_CAST = /^決選投票を行うべき二人以外の氏名を記載したもの$/;
const NUMERAL = "([一二三四五六七八九十百千]+)";
const TOTAL = new RegExp(`投票総数は?${NUMERAL}`);
const TALLY = new RegExp(`^(?:(.+)君|(?:ほかに)?(無効|白票))　+${NUMERAL}$`);
const OUTCOME = /[^、。]+君を(?:、[^、。]+、)?本院において内閣総理大臣に指名することに決まりました。/;

export const nominationSearchUrl = (session: number, sessionTo = session): string => voteSearchUrl(session, sessionTo, PHRASE);

export async function fetchShugiinNominations(session: number, onUnread: (e: ShugiinVoteParseError) => void): Promise<Nomination[]> {
  const found = await readMeetings(session, nominationSearchUrl(session), parseNominations, onUnread);
  const ids = idsByDay(found, "n");
  return found.map((n, i) => ({ ...n, id: ids[i] }));
}

export function parseNominations(json: unknown, sourceUrl: string): Nomination[] {
  return splitVotes(json, sourceUrl, ANNOUNCED, CAST).map(({ meeting: { session, date }, during }) => {
    const { speech, speechURL } = during[during.length - 1];
    const text = during.map((s) => s.speech).join("\n");
    const total = TOTAL.exec(text);
    if (!total) throw new ShugiinVoteParseError("議長の報告に投票総数がありません", speechURL);
    const outcome = OUTCOME.exec(speech)?.[0];
    const nomination: Nomination = {
      id: "", house: "shugiin", session, date, title: ANNOUNCED.exec(during[0].speech)![0], total: kanjiCount(total[1]),
      tallies: linesOf(text).flatMap((line) => {
        const [, name, other, count] = TALLY.exec(line) ?? [];
        return count ? [{ ballot: name?.replace(/　/g, "") ?? other, count: kanjiCount(count) }] : [];
      }),
      votes: parseBallots(speech), ...(outcome ? { outcomeText: outcome } : {}), sourceUrl: speechURL,
    };
    const mismatch = tallyMismatch(nomination);
    if (mismatch) throw new ShugiinVoteParseError(mismatch, speechURL);
    return nomination;
  });
}

function parseBallots(speech: string): Nomination["votes"] {
  const votes: Nomination["votes"] = [];
  let ballot: string | undefined;
  for (const line of linesOf(speech)) {
    const head = INVALID_CAST.test(line) ? "無効" : CAST.exec(line)?.[1];
    if (head) { ballot = head; continue; }
    if (!ballot) continue;
    if (!/君$/.test(line)) break;
    const to = ballot;
    votes.push(...namesOf(line).map((nameText) => ({ memberId: "", nameText, group: "", ballot: to })));
  }
  return votes;
}
