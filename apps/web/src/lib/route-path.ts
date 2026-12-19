"use client";
import { createContext, useContext } from "react";
import { usePathname } from "next/navigation";

// Components keep building and parsing the id form ("canonical")
// /workspaces/<id>/projects/<id>/...; the address bar shows /w/<slug>/p/<slug>/...
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const canonicalRoute = new RegExp(
  `^/workspaces/(${uuid})(?:/projects/(${uuid}))?(?=[/?#]|$)(.*)$`,
  "i",
);
// Any segment is accepted here; one that is no known slug renders "missing".
const slugRoute = /^\/w\/([^/?#]+)(?:\/p\/([^/?#]+))?(?=[/?#]|$)(.*)$/;

export function parseCanonicalRoute(path: string) {
  const match = path.match(canonicalRoute);
  if (!match) return null;
  const [, workspaceId = "", projectId, rest = ""] = match;
  return {
    workspaceId: workspaceId.toLowerCase(),
    projectId: projectId?.toLowerCase(),
    rest,
  };
}

export function parseSlugRoute(path: string) {
  const match = path.match(slugRoute);
  if (!match) return null;
  const [, workspace = "", project, rest = ""] = match;
  return { workspace, project, rest };
}

export type SlugMaps = {
  /** workspace id → slug */
  workspaces: ReadonlyMap<string, string>;
  /** project id → slug, for projectWorkspace only */
  projects: ReadonlyMap<string, string>;
  projectWorkspace: string;
};

/** Id path → slug path; unknown ids keep the id path, which redirects. */
export function prettyPath(path: string, maps: SlugMaps) {
  const route = parseCanonicalRoute(path);
  const workspace = route && maps.workspaces.get(route.workspaceId);
  if (!route || !workspace) return path;
  if (!route.projectId) return `/w/${workspace}${route.rest}`;
  const project =
    route.workspaceId === maps.projectWorkspace &&
    maps.projects.get(route.projectId);
  return project ? `/w/${workspace}/p/${project}${route.rest}` : path;
}

export const RouteContext = createContext<{
  canonical: string;
  href: (path: string) => string;
} | null>(null);

const identity = (path: string) => path;

/** The current path in id form, whatever the address bar shows. */
export function useCanonicalPath() {
  const pathname = usePathname();
  return useContext(RouteContext)?.canonical ?? pathname;
}

/** Turns an id path into the path to link to. */
export function useHref() {
  return useContext(RouteContext)?.href ?? identity;
}

export function useRouteIds() {
  const route = parseCanonicalRoute(useCanonicalPath());
  return {
    workspaceId: route?.workspaceId ?? "",
    projectId: route?.projectId ?? "",
  };
}
