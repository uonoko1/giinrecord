/**
 * 会期 index を読むときの母数（#895）。
 *
 * 会期 index のパーサは、条件に合わない行を例外ではなく `continue` で飛ばしていた。
 * 宮城で 7 本（#871）、鳥取で 25 会期（#873）が、例外もテストの赤も出ないまま見えていなかった。
 * 「記録が出ない」「別の記録が出る」のどちらでもなく、記録が在ることに気づいていない状態である。
 *
 * 落とすこと自体は禁じない（公表の無い会期・ページ送り・アンカーだけの `<a>` は落とす）。
 * 禁じるのは、落としたことが見えないこと。理由ごとの件数をテストが固定するので、
 * `continue` が 1 本増えれば数が動いて赤になる。
 *
 * 各県のパーサは `tally` を任意の引数で受ける。渡さなければ出力は変わらない。
 */

/** 「その他」は置かない。新しい形は、ここに名前を足して初めて落とせる。 */
export type DropReason =
  /** 会期の見出し・リンク文言の形に当たらない（宮城の `令和元年` と ASCII `(` はここに落ちていた） */
  | "not-a-session"
  /** 会期だが、賛否・表決の資料へのリンクが無い（公表の無い会期・会期中） */
  | "no-vote-link"
  /** 会期だが、個人別の表決ではない範囲（青森の第275回より前） */
  | "before-personal-votes"
  /** ページ送り・アンカーだけの `<a>` など、会期の候補ですらない */
  | "not-a-candidate";

export interface DroppedCandidate {
  /** 見出し・リンク文言の原文（推定しない） */
  readonly text: string;
  readonly reason: DropReason;
}

/** 1 つの index ページ（または 1 段）ぶんの母数。 */
export class SessionTally {
  #taken = 0;
  readonly #dropped: DroppedCandidate[] = [];

  take(): void {
    this.#taken++;
  }

  drop(text: string, reason: DropReason): void {
    this.#dropped.push({ text, reason });
  }

  get seen(): number {
    return this.#taken + this.#dropped.length;
  }

  get taken(): number {
    return this.#taken;
  }

  get dropped(): readonly DroppedCandidate[] {
    return this.#dropped;
  }

  /** 件数が 0 の理由は載せない。 */
  reasons(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of this.#dropped) out[d.reason] = (out[d.reason] ?? 0) + 1;
    return out;
  }

  /** `候補 92 / 採った 76 / 落とした 16（no-vote-link 16）` */
  line(): string {
    const entries = Object.entries(this.reasons());
    const detail = entries.length === 0 ? "" : `（${entries.map(([k, v]) => `${k} ${v}`).join(", ")}）`;
    return `候補 ${this.seen} / 採った ${this.#taken} / 落とした ${this.#dropped.length}${detail}`;
  }

  /** ページが複数段ある県（佐賀・秋田・滋賀）で、段ごとの母数を足し込む。 */
  absorb(other: SessionTally): void {
    this.#taken += other.taken;
    this.#dropped.push(...other.dropped);
  }
}
