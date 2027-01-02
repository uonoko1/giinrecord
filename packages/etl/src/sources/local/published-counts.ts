import type { LocalVote } from "@seiji-kiroku/shared";

/**
 * 凡例の説明が無い `○` `×` を、県が公表した人数の欄（「賛成」「反対」の見出し）で読む。
 * 両方の数が欄と一致する行だけ読む。同数の行は、`○` と `×` の意味が逆でも一致するので読まない。
 */
export function readByPublishedCounts(cells: readonly string[], counts: { yes: number; no: number } | undefined): (raw: string) => LocalVote | undefined {
  const count = (mark: string) => cells.filter((c) => c === mark).length;
  if (!counts || counts.yes === counts.no || count("○") !== counts.yes || count("×") !== counts.no) return () => undefined;
  return (raw) => {
    if (raw === "○") return { raw, legend: "賛成", mapped: "賛成" };
    if (raw === "×") return { raw, legend: "反対", mapped: "反対" };
    return undefined;
  };
}
