import type { Assembly, DatasetMeta } from "@seiji-kiroku/shared";
import type { Dataset } from "./dataset";

/** dataset.ts のうち、議会の一覧と取得の記録だけ。採決の一覧（約 175 KB、圧縮後 約 29 KB）を使わない画面はこちらを読む。 */
const metaFiles = import.meta.glob<DatasetMeta>("../../../../data/meta.json", { eager: true, import: "default" });
const assemblyFiles = import.meta.glob<Assembly[]>("../../../../data/assemblies/index.json", { eager: true, import: "default" });

export type AssemblyIndex = Pick<Dataset, "meta" | "assemblies">;

/** ファイルが無ければ undefined（dataset.ts と同じ） */
export const assemblyIndex: AssemblyIndex = { meta: Object.values(metaFiles)[0], assemblies: Object.values(assemblyFiles)[0] };
