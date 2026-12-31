const ASSET_URL_PREFIX = /^(?:https?:\/\/asset\.localhost\/|asset:\/\/localhost\/)/i;

type FileUrlConverter = (path: string) => string;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizeReaderFontUrl(url: string, convertFileSrc: FileUrlConverter): string {
  const outerPrefix = url.match(ASSET_URL_PREFIX)?.[0];
  if (!outerPrefix) return url;
  const nestedUrl = decode(url.slice(outerPrefix.length));
  const nestedPrefix = nestedUrl.match(ASSET_URL_PREFIX)?.[0];
  if (!nestedPrefix) return url;
  const sourcePath = decode(nestedUrl.slice(nestedPrefix.length));
  return sourcePath ? convertFileSrc(sourcePath) : url;
}

export function normalizeReaderFontStyleUrls(document: Document, convertFileSrc: FileUrlConverter): void {
  for (const style of document.querySelectorAll("style")) {
    const css = style.textContent;
    if (!css || !css.includes("%3A")) continue;
    style.textContent = css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (match, quote: string, url: string) => {
      const normalized = normalizeReaderFontUrl(url, convertFileSrc);
      return normalized === url ? match : `url(${quote}${normalized}${quote})`;
    });
  }
}
