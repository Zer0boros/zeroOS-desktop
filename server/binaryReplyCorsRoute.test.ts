import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import type { RouteContext } from "./routes/types.js";

// Data services are stubbed; the HTTP reply is written by the REAL route handlers
// (server/routes/assets.ts and server/routes/biovault.ts) onto a real ServerResponse.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5qkAAAAASUVORK5CYII=", "base64");
mock.module(new URL("./assets.ts", import.meta.url).href, { namedExports: { assets: {
  file: async (id: string) => ({ bytes: png, asset: { id, filename: "synthetic.png" } }),
  snapshot: async () => ({ schemaVersion: 2, assets: [], pendingDeletes: [], history: [] }), list: async () => [], pendingCleanups: async () => [],
} } });
mock.module(new URL("./conversations.ts", import.meta.url).href, { namedExports: { loadWorkspace: async (access: string) => ({ workspace: { access, conversations: [] } }) } });
mock.module(new URL("./biovault.ts", import.meta.url).href, { namedExports: { bioVault: { document: async () => ({ doc: { originalName: "lab.pdf" }, bytes: Buffer.from("%PDF-synthetic") }) } } });
mock.module(new URL("./appleHealth.ts", import.meta.url).href, { namedExports: { appleHealth: { ecgFile: async () => ({ meta: { name: "ecg.csv" }, bytes: Buffer.from("t,v\n0,1\n") }) } } });
mock.module(new URL("./modelProvider.ts", import.meta.url).href, { namedExports: { localMlxProvider: {} } });
mock.module(new URL("./supervisor.ts", import.meta.url).href, { namedExports: { canAcceptAIRequests: () => true } });
const assetsRoute = (await import("./routes/assets.js")).handle;
const bioRoute = (await import("./routes/biovault.js")).handle;
// The production session gate (server/index.ts:182-191) runs before every route; composed here unchanged.
const { requiresSession, validateSessionCredential, SESSION_COOKIE_NAME } = await import("./requestGuard.js");
const SECRET = "synthetic-session-secret";
const signedIn = { Cookie: `${SESSION_COOKIE_NAME}=${SECRET}` };

async function serve() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (requiresSession(url.pathname, req.method ?? "")) {
      const session = validateSessionCredential(req.headers, SECRET);
      if (!session.ok) { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, code: "ZEROOS-SESSION-001" })); return; }
    }
    const context: RouteContext = { req, res, url, sessionSecret: SECRET, readJson: async () => ({}), streamUpload: async () => 0,
      sendJson: (r, status, body) => { r.writeHead(status, { "Content-Type": "application/json" }); r.end(JSON.stringify(body)); } };
    if (!(await assetsRoute(context)) && !(await bioRoute(context))) { res.writeHead(404); res.end(); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const { port } = server.address() as import("node:net").AddressInfo;
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }) };
}

for (const origin of ["http://127.0.0.1:8080", "http://127.0.0.1:8090"]) {
  test(`real binary routes allow a credentialed fetch from ${origin}`, async () => {
    const host = await serve();
    try {
      for (const path of ["/assets/asset_img_synthetic", "/assets/asset_img_synthetic?download=1"]) {
        const response = await fetch(host.base + path, { headers: { Origin: origin, ...signedIn } });
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get("access-control-allow-credentials"), "true", `${path} must allow credentials`);
        assert.equal(response.headers.get("access-control-allow-origin"), origin, `${path} must echo the trusted Origin`);
        assert.match(response.headers.get("vary") ?? "", /Origin/, path);
        assert.notEqual(response.headers.get("access-control-allow-origin"), "*", path);
        assert.ok((await response.arrayBuffer()).byteLength > 0, path);
      }
    } finally { await host.close(); }
  });
}

// Owner t990u (the lead's call, 09:11 CET): BioVault is not part of ZER0. Its downloads stay 8080-only with credentials.
test("BioVault downloads grant credentialed CORS to the Mac web (8080) only, never to ZER0 (8090)", async () => {
  const host = await serve();
  try {
    for (const path of ["/biovault/documents/doc_synthetic", "/biovault/ecg/ecg_synthetic"]) {
      const mac = await fetch(host.base + path, { headers: { Origin: "http://127.0.0.1:8080", ...signedIn } });
      assert.equal(mac.headers.get("access-control-allow-origin"), "http://127.0.0.1:8080", path);
      assert.equal(mac.headers.get("access-control-allow-credentials"), "true", path);
      await mac.arrayBuffer();
      const zer0 = await fetch(host.base + path, { headers: { Origin: "http://127.0.0.1:8090", ...signedIn } });
      assert.notEqual(zer0.headers.get("access-control-allow-origin"), "http://127.0.0.1:8090", `${path}: no grant to ZER0`);
      await zer0.arrayBuffer();
    }
  } finally { await host.close(); }
});

test("an untrusted Origin is never echoed by a real binary route", async () => {
  const host = await serve();
  try {
    const response = await fetch(host.base + "/assets/asset_img_synthetic", { headers: { Origin: "https://attacker.invalid", ...signedIn } });
    assert.notEqual(response.headers.get("access-control-allow-origin"), "https://attacker.invalid");
    assert.notEqual(response.headers.get("access-control-allow-origin"), "*");
    // Same as sendJson: the grant stays pinned to the trusted Mac origin, so the browser refuses the attacker's read.
    assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:8080");
    await response.arrayBuffer();
  } finally { await host.close(); }
});

test("an unauthenticated request from a trusted Origin gets no bytes from a real binary route", async () => {
  const host = await serve();
  try {
    for (const path of ["/assets/asset_img_synthetic", "/assets/asset_img_synthetic?download=1", "/biovault/documents/doc_synthetic", "/biovault/ecg/ecg_synthetic"]) {
      for (const headers of [{ Origin: "http://127.0.0.1:8080" }, { Origin: "http://127.0.0.1:8080", Cookie: `${SESSION_COOKIE_NAME}=wrong-secret-of-same-size!` }] as Record<string, string>[]) {
        const response = await fetch(host.base + path, { headers });
        assert.equal(response.status, 401, path);
        assert.notEqual(response.headers.get("access-control-allow-origin"), "*", path);
        const body = Buffer.from(await response.arrayBuffer());
        assert.ok(!body.includes(png) && !body.includes(Buffer.from("%PDF-synthetic")), `${path}: no bytes without a session`);
      }
    }
  } finally { await host.close(); }
});

test("the identity test host's synthetic asset uses the real route's header source and adds no CORS header of its own", () => {
  const fake = readFileSync(new URL("./testSupport/identityHost.ts", import.meta.url), "utf8");
  const line = fake.split("\n").find(l => l.includes("/assets/synthetic"))!;
  assert.match(line, /binaryReplyCorsHeaders\(req,res\)/);
  assert.doesNotMatch(line, /'Access-Control-Allow-(Credentials|Origin)'/);
  for (const route of ["./routes/assets.ts"]) {
    const source = readFileSync(new URL(route, import.meta.url), "utf8");
    assert.doesNotMatch(source, /"Access-Control-Allow-(Credentials|Origin)"/, `${route} must take CORS headers from binaryReplyCorsHeaders only`);
  }
});
