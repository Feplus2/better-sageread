import { useProviderStore } from "@/store/provider-store";
import { type SearchProvider, useWebSearchStore } from "@/store/web-search-store";

type WebState = ReturnType<typeof useWebSearchStore.getState>;

/** 仅内置 DeepSeek + 官方 HTTPS 端点可以双向借用密钥。绝不按名称、模型名或 URL 子串匹配。 */
export function isOfficialDeepseek(provider?: ModelProvider): boolean {
  if (provider?.provider !== "deepseek" || !provider.baseUrl) return false;
  try {
    const url = new URL(provider.baseUrl);
    return url.origin === "https://api.deepseek.com" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** 两个保管箱槽位各自优先，缺省才借用。不复制到另一个槽位，改地址、清除或轮换立即生效。 */
export function effectiveModelKey(provider: ModelProvider | undefined, web = useWebSearchStore.getState()) {
  return (
    provider?.apiKey?.trim() || (web.desktopWebTools && isOfficialDeepseek(provider) ? web.deepseekKey.trim() : "")
  );
}

export function resolveWebAccess(web: WebState, model?: ModelProvider) {
  const official = web.desktopWebTools && isOfficialDeepseek(model);
  const hasSearchKey = Boolean(web.deepseekKey.trim());
  const hasModelKey = Boolean(official && model?.apiKey?.trim());
  const useModelKey = !hasSearchKey && hasModelKey;
  const configured = hasSearchKey || hasModelKey;
  const enabled = web.desktopWebTools
    ? configured && web.deepseekEnabled !== false
    : web.enabledProviders.includes("deepseek");
  const providers: SearchProvider[] = web.enabledProviders.filter((p) => p !== "deepseek");
  if (enabled) providers.push("deepseek");
  return {
    official,
    hasSearchKey,
    hasModelKey,
    configured,
    useModelKey,
    enabled,
    providers,
    active:
      web.desktopWebTools && web.activeProvider === "deepseek" && !enabled ? ("builtin" as const) : web.activeProvider,
    toolsAvailable: web.desktopWebTools && enabled,
    desktop: web.desktopWebTools,
  };
}

export function getWebAccess() {
  return resolveWebAccess(
    useWebSearchStore.getState(),
    useProviderStore.getState().modelProviders.find((p) => p.provider === "deepseek"),
  );
}

export function useWebAccess() {
  const model = useProviderStore((s) => s.modelProviders.find((p) => p.provider === "deepseek"));
  return resolveWebAccess(useWebSearchStore(), model);
}
