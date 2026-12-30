import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, expect } from "vitest";
import { takeOutsideConnections } from "../../scripts/test/offline";
import { installGlobalLeakGuard } from "./app/test-tools/global-leak-guard";

installGlobalLeakGuard(cleanup);
afterAll(() => expect(takeOutsideConnections(), "テストから外へ出ようとした（保存した応答か差し替えを使うこと）").toEqual([]));
