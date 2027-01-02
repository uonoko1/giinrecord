import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, beforeEach, expect } from "vitest";
import { takeOutsideConnections } from "../../scripts/test/offline";
import { kept } from "./app/lib/kept";
import { installGlobalLeakGuard } from "./app/test-tools/global-leak-guard";

installGlobalLeakGuard(cleanup);
// テストの画面はどれも履歴の key が "default" なので、前のテストで打った言葉に「戻った」ことになる。
beforeEach(() => kept.clear());
afterAll(() => expect(takeOutsideConnections(), "テストから外へ出ようとした（保存した応答か差し替えを使うこと）").toEqual([]));
