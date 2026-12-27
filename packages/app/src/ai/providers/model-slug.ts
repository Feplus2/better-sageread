/** OpenRouter 路由后缀不改变所选模型。保留未知的冒号后缀（例如本地 Ollama 标签）。 */
export function modelSlug(modelId: string): string {
  const id = modelId.toLowerCase();
  const slug = id.slice(id.indexOf("/") + 1);
  return slug.replace(/(?::(?:free|tee|batch|online|exacto|nitro|floor))+$/, "");
}

export function stripModelDate(slug: string): string {
  return slug.replace(/-(\d{4}-\d{2}-\d{2}|\d{8}|\d{6})$/, "");
}
