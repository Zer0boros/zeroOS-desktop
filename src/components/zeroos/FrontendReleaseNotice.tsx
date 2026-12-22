import React, { useEffect, useState } from "react";
import { frontendReleaseChanged, frontendReleaseFingerprint, type FrontendSurface } from "../../lib/zeroos/frontendRelease";
import "./frontendReleaseNotice.css";

const releaseSources = (root: ParentNode) => Array.from(
  root.querySelectorAll('script[type="module"][src], link[rel="stylesheet"][href]'),
  asset => asset.getAttribute("src") ?? asset.getAttribute("href") ?? "",
);

export function FrontendReleaseNotice({ surface }: { surface: FrontendSurface }) {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  useEffect(() => {
    const { origin } = window.location;
    const current = frontendReleaseFingerprint(releaseSources(document), origin, surface);
    if (!current) return; // Development pages have no hashed release entry.
    const entryPage = new URL(surface === "zeroOS" ? "/index.html" : "/zer0.html", origin);
    let request: AbortController | undefined;
    let updated = false;

    async function check() {
      if (request || updated || document.visibilityState !== "visible" || !current) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 5_000);
      try {
        const response = await fetch(entryPage, {
          cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal,
        });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) return;
        // Template contents are inert. No scripts, images, or other resources in the fetched page are loaded.
        const template = document.createElement("template");
        template.innerHTML = await response.text();
        if (!controller.signal.aborted && frontendReleaseChanged(current, releaseSources(template.content), origin, surface)) {
          updated = true;
          setUpdateAvailable(true);
        }
      } catch {
        // A restart or interrupted check isn't evidence of a new release.
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
      }
    }

    void check();
    const poll = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      request?.abort();
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [surface]);

  return updateAvailable ? (
    <div className="zero-frontend-release-notice">
      <span role="status">New version available. Reload when you’re ready.</span>
      <button type="button" onClick={() => window.location.reload()}>Reload</button>
      <button type="button" onClick={() => setUpdateAvailable(false)}>Later</button>
    </div>
  ) : null;
}
