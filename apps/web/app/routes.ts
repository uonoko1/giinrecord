import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { type RouteConfig, type RouteConfigEntry, index, layout, route } from "@react-router/dev/routes";
import { defaultDataDir } from "./lib/data-files";

const dataExists = (...segments: string[]) => existsSync(path.join(defaultDataDir(), ...segments));

function hasAnyLocalRollCalls(): boolean {
  const root = path.join(defaultDataDir(), "assemblies");
  try {
    return readdirSync(root, { withFileTypes: true }).some((e) => e.isDirectory() && existsSync(path.join(root, e.name, "rollcalls", "index.json")));
  } catch {
    return false;
  }
}

/** Routes with a build-time `loader` must be prerendered under `ssr:false`, so each exists only when its data does. */
const whenData = (present: boolean, ...routes: RouteConfigEntry[]) => (present ? routes : []);

export default [
  layout("routes/screen.tsx", [
    index("routes/home.tsx"),
    route("about", "routes/about.tsx"),
    // loader は議案 1 件ずつの JSON にしかない氏名を数える。STATIC_PATHS で必ず prerender されるので ssr:false でも置ける
    route("coverage", "routes/coverage.tsx"),
    route("terms", "routes/terms.tsx"),
    route("privacy", "routes/privacy.tsx"),
    route("members", "routes/members.tsx"),
    route("compare", "routes/compare.tsx"), // クエリ依存で prerender しない（SPA fallback）・noindex
    // loader 無し（index.json をバンドル）なのでデータが無くても在る
    route("assemblies", "routes/assemblies.tsx"),
    route("assemblies/:id", "routes/assembly.tsx"),
    ...whenData(dataExists("members", "index.json"), route("members/:id", "routes/member.tsx")),
    ...whenData(dataExists("rollcalls", "index.json"), route("rollcalls/:session?", "routes/rollcalls.tsx"), route("rollcalls/:session/:id", "routes/rollcall.tsx")),
    ...whenData(dataExists("nominations.json"), route("nominations/:id", "routes/nomination.tsx")),
    // 地方の採決は国会の /rollcalls に混ぜない。あちらは回次の「数」で切り、地方の会期 id は数ではない（docs/DATA_CONTRACT.md「地方議会の採決の URL」）
    ...whenData(
      dataExists("assemblies", "index.json") && hasAnyLocalRollCalls(),
      route("assemblies/:assemblyId/rollcalls", "routes/local-rollcalls.tsx"),
      route("assemblies/:assemblyId/rollcalls/:id", "routes/local-rollcall.tsx"),
    ),
    // 必ず最後（前に置くと実在ルートを飲み込む）。nginx はこの本文を 404 で返す（deploy/nginx/site.conf の try_files … =404 + error_page）。noindex
    route("*", "routes/not-found.tsx"),
  ]),
] satisfies RouteConfig;
