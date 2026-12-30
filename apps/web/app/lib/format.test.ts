import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatYearMonth } from "./format";

describe("formatDate", () => {
  it("ISO 日付を 2026.07.24 にする（タイムゾーン変換はしない）", () => {
    expect(formatDate("2026-07-24")).toBe("2026.07.24");
  });
  it("日時が付いていても日付だけにする", () => {
    expect(formatDate("2026-08-22T06:00:00+09:00")).toBe("2026.08.22");
  });
  it("日付でない文字列はそのまま返す", () => {
    expect(formatDate("不明")).toBe("不明");
    expect(formatDate("")).toBe("");
  });
});

describe("formatDateTime", () => {
  it("UTC（末尾 Z）の取得日時は日本時間にする。日付も変わる", () => {
    expect(formatDateTime("2026-12-29T21:02:47.431Z")).toBe("2026.12.30 06:02");
    expect(formatDateTime("2026-12-29T14:59:59Z")).toBe("2026.12.29 23:59");
  });
  it("日本時間で書かれた日時はそのまま", () => {
    expect(formatDateTime("2026-08-22T06:00:00+09:00")).toBe("2026.08.22 06:00");
  });
  it("時刻の無い日付は日付だけ", () => {
    expect(formatDateTime("2026-08-22")).toBe("2026.08.22");
  });
  it("日付でない文字列はそのまま返す", () => {
    expect(formatDateTime("未取得")).toBe("未取得");
  });
});

describe("formatYearMonth", () => {
  it("2028-07-25 → 2028.07", () => {
    expect(formatYearMonth("2028-07-25")).toBe("2028.07");
  });
  it("日付でない文字列はそのまま返す", () => {
    expect(formatYearMonth("不明")).toBe("不明");
  });
});
