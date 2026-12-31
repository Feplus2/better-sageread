export const MOBILE_BACK_PRIORITY = {
  READER_AUX: 100,
  SELECTION: 200,
  OVERLAY: 300,
  FULLSCREEN_COMPOSER: 400,
} as const;

export type MobileRouteBackOrigins = {
  providersOrigin?: string | null;
  providerDetailOrigin?: string | null;
  statisticsOrigin?: string | null;
  trashOrigin?: string | null;
};

export type MobileRouteBackAction = { kind: "navigate"; path: string } | { kind: "exit" };

export function sortMobileBackHandlers<T extends { priority: number }>(handlers: readonly T[]): T[] {
  return handlers
    .map((handler, index) => ({ handler, index }))
    .sort((a, b) => b.handler.priority - a.handler.priority || a.index - b.index)
    .map(({ handler }) => handler);
}

export function resolveMobileRouteBack(pathname: string, origins: MobileRouteBackOrigins): MobileRouteBackAction {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  if (path.startsWith("/settings/providers/")) {
    return { kind: "navigate", path: origins.providerDetailOrigin || "/settings/providers" };
  }
  if (path === "/settings/providers") {
    return { kind: "navigate", path: origins.providersOrigin || "/settings" };
  }

  if (path.startsWith("/settings/search/")) return { kind: "navigate", path: "/settings/search" };
  if (path.startsWith("/settings/")) return { kind: "navigate", path: "/settings" };
  if (path === "/settings") return { kind: "navigate", path: "/" };
  if (path === "/statistics") {
    return { kind: "navigate", path: origins.statisticsOrigin || "/" };
  }
  if (path === "/trash") return { kind: "navigate", path: origins.trashOrigin || "/" };
  if (path === "/") return { kind: "exit" };
  return { kind: "navigate", path: "/" };
}
