/**
 * Build-time path enumeration, Node only. Lives outside react-router.config.ts so a new route can add
 * its paths without editing the shared config.
 */
import { nominationPath } from "./nominations";
import { assemblyPaths, localRollCallPaths, memberPaths, movedRollCallPaths, readNominations, rollCallPaths } from "./data-files";

export const STATIC_PATHS = ["/", "/about", "/coverage", "/terms", "/privacy"];

/**
 * The catch-all route（`route("*", …)`）has no real path, so this one is guaranteed not to exist. Its HTML
 * becomes the 404 body in `deploy/nginx/site.conf`（#610）. It must stay out of `prerenderPaths`, which
 * scripts/sitemap.ts publishes as-is: the noindex not-found page must not be in the sitemap（#325）.
 */
export const NOT_FOUND_PRERENDER_PATH = "/__not-found";

/** Every path the sitemap lists. */
export async function prerenderPaths(dataDir: string): Promise<string[]> {
  const [members, assemblies, rollcalls, nominations, localRollcalls] = await Promise.all([memberPaths(dataDir), assemblyPaths(dataDir), rollCallPaths(dataDir), readNominations(dataDir), localRollCallPaths(dataDir)]);
  return [...STATIC_PATHS, ...members, ...assemblies, ...rollcalls, ...nominations.map(nominationPath), ...localRollcalls];
}

/** What react-router.config.ts prerenders: the sitemap paths plus pages kept out of the sitemap, a roll call's old URL（#1024）and the not-found page. */
export async function buildPrerenderPaths(dataDir: string): Promise<string[]> {
  return [...(await prerenderPaths(dataDir)), ...(await movedRollCallPaths(dataDir)), NOT_FOUND_PRERENDER_PATH];
}
