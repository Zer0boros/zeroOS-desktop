import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const dependencyDirectory = "node_modules";

function dependencyTarget(root: string) {
  const modules = path.join(root, dependencyDirectory);
  const resolved = existsSync(modules) ? realpathSync(modules) : modules;
  return path.basename(resolved) === dependencyDirectory ? resolved : undefined;
}

/** Keep the Vite dev file boundary independent of the repository root. */
export function frontendDevFilePolicy(root: string) {
  const entries = ["index.html", "zer0.html", "src", "shared", "personal", "public", "client/personalClient.ts"];
  // Disposable source checkouts may use the exact existing dependency directory.
  const modules = dependencyTarget(root);
  return {
    strict: true,
    allow: [...entries.map(entry => path.join(root, entry)), ...(modules ? [modules] : [])],
    deny: [
      ".env", ".env.*", "*.{crt,pem,key}", "**/.git/**",
      "**/docs/**", "**/server/**", "**/scripts/**", "**/native/**", "**/fixtures/**",
      "**/*.{test,spec,fixture}.*", "**/package-lock.json",
    ],
  };
}

/** Vite's lexical file allowlist must not admit a linked repository file. */
export function frontendDevLinks(): Plugin {
  return {
    name: "zeroos-frontend-dev-links",
    configureServer(server) {
      const root = realpathSync(server.config.root);
      const modules = dependencyTarget(root);
      const modulePrefix = path.join(root, dependencyDirectory) + path.sep;
      server.middlewares.use((req, res, next) => {
        let pathname: string;
        try { pathname = decodeURIComponent((req.url ?? "").split("?")[0]); }
        catch { return next(); } // Vite handles malformed URLs.
        if (!pathname.startsWith("/")) return next();
        const target = pathname.startsWith("/@fs/")
          ? path.resolve(path.parse(root).root, pathname.slice("/@fs/".length))
          : path.resolve(root, `.${pathname}`);
        try {
          const physical = realpathSync(target);
          // Permit the pinned dependency directory itself to be linked in an
          // isolated checkout. An additional link within it is still refused.
          if (physical === target || (modules && target.startsWith(modulePrefix)
            && physical === path.join(modules, target.slice(modulePrefix.length)))) return next();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return next();
        }
        res.writeHead(403, { "Cache-Control": "no-store" });
        res.end();
      });
    },
  };
}
