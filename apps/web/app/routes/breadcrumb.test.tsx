import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly, LocalRollCall, MemberDetail, RollCall } from "../lib/data-contract";
import localMember from "../test-fixtures/assemblies/member-local.json";
import localRollCallFixture from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/2026-06/pref-31-2026-06-20260629-知事提案-第10号.json";
import shugiin from "../test-fixtures/member-shugiin.json";
import rollCallFixture from "../test-fixtures/rollcall.json";
import { meta as homeMeta } from "./home";
import { LocalRollCallPage, meta as localRollCallMeta } from "./local-rollcall";
import { MemberPage, meta as memberMeta } from "./member";
import { meta as rollCallMeta, RollCallPage } from "./rollcall";

const assemblyOf = (id: string, name: string): Assembly => ({ id, name, kind: "prefectural", prefCode: id.slice(-2), sourceUrl: "https://example.test/" }) as Assembly;
const rollCall = rollCallFixture as unknown as RollCall;
const localRollCall = localRollCallFixture as unknown as LocalRollCall;
const tottori = assemblyOf("pref-31", "鳥取県議会");
const miyagi = assemblyOf("pref-04", "宮城県議会");
const member = (detail: unknown, assembly: Assembly | null) => ({ data: { detail: detail as MemberDetail, meta: null, assembly }, page: <MemberPage detail={detail as MemberDetail} meta={null} assembly={assembly} /> });

const location = { pathname: "/x" };
const pages: Record<string, { tags: unknown; page: ReactElement }> = {
  衆院議員: { tags: memberMeta({ data: member(shugiin, null).data, location } as never), page: member(shugiin, null).page },
  県議: { tags: memberMeta({ data: member(localMember, miyagi).data, location } as never), page: member(localMember, miyagi).page },
  国会の採決: { tags: rollCallMeta({ data: { rollCall, outcome: {}, meta: null }, location } as never), page: <RollCallPage rollCall={rollCall} districts={[]} outcome={{}} meta={null} /> },
  県議会の採決: { tags: localRollCallMeta({ data: { rollCall: localRollCall, assembly: tottori, meta: null }, location } as never), page: <LocalRollCallPage rollCall={localRollCall} assembly={tottori} meta={null} /> },
};

const jsonLd = (tags: unknown) => (tags as Record<string, unknown>[]).flatMap((t) => ("script:ld+json" in t ? [t["script:ld+json"] as Record<string, never>] : []));

describe("パンくずの構造化データは、ページに見えているものだけを書く", () => {
  for (const [name, { tags, page }] of Object.entries(pages)) {
    it(`${name}: 親は表紙にあるリンクの文字と行き先、末尾は見出し`, () => {
      const [list, ...rest] = jsonLd(tags);
      expect(rest).toEqual([]);
      expect(list).toMatchObject({ "@type": "BreadcrumbList" });
      const [parent, self] = list!["itemListElement"] as { position: number; name: string; item?: string }[];
      render(<MemoryRouter>{page}</MemoryRouter>);
      expect(screen.getByRole("link", { name: parent!.name })).toHaveAttribute("href", parent!.item);
      expect(self).toEqual({ "@type": "ListItem", position: 2, name: screen.getByRole("heading", { level: 1 }).textContent });
    });
  }
});

it("トップだけが、サイト名の構造化データを持つ", () => {
  expect(jsonLd(homeMeta({ location: { pathname: "/" } } as never))).toEqual([{ "@context": "https://schema.org", "@type": "WebSite", name: "議員レコード", url: "/" }]);
});
