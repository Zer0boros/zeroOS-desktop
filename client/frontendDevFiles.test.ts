import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { createServer as createViteServer } from "vite";
import { frontendDevFilePolicy, frontendDevLinks } from "../scripts/frontendDevFiles.js";

test("dev Vite serves both app entries and frontend sources while refusing repository-only files", async t => {
  const root = await mkdtemp("/private/tmp/zeroos-dev-files-");
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["src", "shared", "personal", "client", "docs", "scripts", "server"]) {
    await mkdir(path.join(root, folder));
  }
  const allowed = {
    "index.html": "<html><body>Admin fixture</body></html>",
    "zer0.html": "<html><body>Coding fixture</body></html>",
    "src/view.js": "export const view = 'frontend-only';",
    "shared/shape.js": "export const shape = 'shared-frontend';",
    "personal/surface.js": "export const surface = 'personal-frontend';",
    "client/personalClient.ts": "export const client = 'personal-client';",
  };
  const denied = ["docs/private.txt", "scripts/private.txt", "server/private.txt", "private.txt",
    "client/other.test.ts", "src/.env.fixture", "src/check.test.ts"];
  for (const [name, body] of Object.entries(allowed)) await writeFile(path.join(root, name), body);
  for (const name of denied) await writeFile(path.join(root, name), "private fixture text");
  await symlink("../docs/private.txt", path.join(root, "src/linked-doc.txt"));
  const dependencyRoot = path.join(root, "local-dependencies", "node_modules");
  const packageRoot = path.join(dependencyRoot, "frontend-fixture-dep");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(path.join(packageRoot, "package.json"), JSON.stringify({ name: "frontend-fixture-dep", type: "module", exports: "./index.js" }));
  await writeFile(path.join(packageRoot, "index.js"), "export const marker = 'local-dependency-fixture';");
  await symlink(dependencyRoot, path.join(root, "node_modules"));
  await writeFile(path.join(root, "src/dependency.js"), "export { marker } from 'frontend-fixture-dep';");

  const vite = await createViteServer({
    root, configFile: false, logLevel: "silent", appType: "mpa", publicDir: false,
    plugins: [frontendDevLinks()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, fs: frontendDevFilePolicy(root) },
  });
  const listener = createHttpServer(vite.middlewares);
  t.after(async () => {
    listener.closeAllConnections();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await vite.close();
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;

  for (const [name, body] of Object.entries(allowed)) {
    const response = await fetch(`${origin}/${name}`);
    assert.equal(response.status, 200, `frontend request for ${name}`);
    const match = name.endsWith(".html") ? body.replace(/<[^>]+>/g, "") : body.split("'")[1];
    assert.ok((await response.text()).includes(match), `frontend payload for ${name}`);
  }
  const importer = await fetch(`${origin}/src/dependency.js`);
  assert.equal(importer.status, 200, "frontend entry with a local dependency");
  const dependencyUrl = /\bfrom\s+["'](\/[^"']+)["']/.exec(await importer.text())?.[1];
  assert.ok(dependencyUrl, "Vite emitted a local dependency URL");
  const dependency = await fetch(origin + dependencyUrl);
  assert.equal(dependency.status, 200, "local dependency response");
  assert.ok((await dependency.text()).includes("local-dependency-fixture"));
  for (const name of denied) {
    const response = await fetch(`${origin}/${name}`);
    assert.ok([403, 404].includes(response.status), `blocked dev request for ${name} (${response.status})`);
    assert.ok(!(await response.text()).includes("private fixture text"));
  }
  assert.equal((await fetch(`${origin}/src/linked-doc.txt`)).status, 403);
});
