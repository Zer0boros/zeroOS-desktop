export type FrontendSurface = "zeroOS" | "zer0";

export function frontendReleaseFingerprint(sources: readonly string[], origin: string, surface: FrontendSurface): string | null {
  const pattern = new RegExp('^/assets/' + surface + '-[A-Za-z0-9_-]+\\.(?:js|css)$');
  const assets = sources.flatMap(source => {
    try {
      const url = new URL(source, origin);
      return url.origin === origin && pattern.test(url.pathname) ? [url.pathname] : [];
    } catch {
      return [];
    }
  });
  return assets.filter(asset => asset.endsWith(".js")).length === 1 ? assets.join("\n") : null;
}

export function frontendReleaseChanged(current: string, sources: readonly string[], origin: string, surface: FrontendSurface): boolean {
  const latest = frontendReleaseFingerprint(sources, origin, surface);
  return latest !== null && latest !== current;
}
