import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { requireMaintenanceFixtureRoot } from "./installer-fixture-scope.mjs";

const release = "fixture-release";
const inventory = "a".repeat(64);
const transaction = "b".repeat(32);
const stampBytes = JSON.stringify({ release, transaction, token: "c".repeat(64) }) + "\n";
const stamp = createHash("sha256").update(stampBytes).digest("hex");

async function fixture(context, { expireOpen = false, ownedRuntime = false } = {}) {
  const root = await fs.mkdtemp("/private/tmp/zeroos-maintenance-test-");
  requireMaintenanceFixtureRoot(root);
  const config = path.join(root, "config");
  const data = path.join(root, "data");
  const scripts = path.join(root, "scripts");
  const server = path.join(root, "server");
  const python = path.join(root, "runtime/python/bin");
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  await Promise.all([config, data, scripts, server].map(directory => fs.mkdir(directory, { recursive: true, mode: 0o700 })));
  const entry = path.join(scripts, "maintenance-api-installed-entry.mjs");
  await fs.copyFile(new URL("./maintenance-api-installed-entry.mjs", import.meta.url), entry);
  let peerCheck = '';
  if (ownedRuntime) {
    const source = process.env.ZEROOS_QUALIFICATION_PYTHON ??
      path.resolve(path.dirname(process.execPath), '../../python');
    const destination = path.dirname(python);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const scriptsDir = fileURLToPath(new URL('.', import.meta.url));
    execFileSync('/usr/bin/python3', ['-I', '-B', '-c', [
      'import shutil, sys; sys.path.insert(0, sys.argv[1])',
      'from installer_owned_projection import PRE_SIGN_PIN',
      'from rollback_kit import inventory, inventory_digest',
      'shutil.copytree(sys.argv[2], sys.argv[3], symlinks=True)',
      'if inventory_digest(inventory(sys.argv[3])) != PRE_SIGN_PIN: raise ValueError("Invalid owned test projection")',
    ].join('\n'), scriptsDir, source, destination]);
    peerCheck = [
      'from pathlib import Path',
      'expected = Path(__file__).resolve().parents[1] / "runtime/python/Python.framework/Versions/3.12/bin/python3.12"',
      'assert sys.version_info[:3] == (3, 12, 14) and Path(sys.executable).samefile(expected)',
      'assert sys.flags.ignore_environment and sys.flags.no_user_site and sys.flags.dont_write_bytecode',
    ].join('\n');
  } else {
    await fs.mkdir(python, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(python, "zeroos-python"), '#!/bin/sh\nexec /usr/bin/python3 "$@"\n', {mode:0o700});
  }
  await fs.writeFile(path.join(scripts, "installer-api-peer.py"),
    `import sys\n${peerCheck}\nif sys.argv[1:3] != ${JSON.stringify([release, inventory])}: raise SystemExit(1)\n`);
  await fs.writeFile(path.join(server, "identitySelection.ts"), `
    const root = ${JSON.stringify(data)};
    export function requiredIdentityBinding() {
      return { selection: { scope: "production", root }, assertRoot(value) {
        if (value !== root) throw new Error("fixture root changed");
      } };
    }
  `);
  await fs.writeFile(path.join(server, "identity.ts"), "export const readIdentityCheckpoint = () => true;\n");
  await fs.writeFile(path.join(server, "maintenanceApiStartup.ts"), `
    import http from "node:http";
    import { once } from "node:events";
    export async function listenStagedInstalledApi(_release, _inventory, proof) {
      let admitted = false;
      const server = http.createServer((_request, response) => {
        response.writeHead(admitted ? 200 : 503);
        response.end();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const facts = { pid: process.pid, address: "127.0.0.1", port: server.address().port };
      const close = async () => {
        if (!server.listening) return;
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      };
      process.once("SIGTERM", close);
      return { facts, close, async open() {
        if (!await proof.authorize(facts) || !await proof.verifyDurableOpen(facts)) {
          throw new Error("fixture refused to open");
        }
        admitted = true;
      } };
    }
  `);
  const args = [];
  if (expireOpen) {
    const clock = path.join(root, "expiry-clock.mjs");
    await fs.writeFile(clock, `
      const original = globalThis.setTimeout;
      globalThis.setTimeout = (callback, duration, ...args) => {
        if (duration === 180_000) {
          process.stderr.write("observed 180000 ms Open deadline\\n");
          return original(callback, 100, ...args);
        }
        return original(callback, duration, ...args);
      };
    `);
    args.push("--import", clock);
  }
  const child = spawn(process.execPath, [...args, entry, release, inventory, transaction, stamp, "3"], {
    cwd: root,
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: root, TMPDIR: root },
    stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  const finished = once(child, "close");
  const socket = child.stdio[3];
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { diagnostics += chunk; });
  const reader = createInterface({ input: socket })[Symbol.asyncIterator]();
  context.after(async () => {
    socket.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await finished;
  });
  const read = async kind => {
    const line = await reader.next();
    assert.equal(line.done, false, diagnostics || `closed before ${kind}`);
    const reply = JSON.parse(line.value);
    assert.equal(reply.kind, kind, diagnostics);
    return reply;
  };
  const send = kind => socket.write(JSON.stringify({ kind, release, inventory, transaction, stamp }) + "\n");
  const initial = await read("closed");
  assert.equal(initial.address, "127.0.0.1");
  assert.equal(initial.pid, child.pid);
  const status = () => new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port: initial.port, agent: false }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("error", reject);
    request.setTimeout(2000, () => request.destroy(new Error("fixture listener timed out")));
  });
  return {
    send, read, status, finished,
    closeOwner: () => socket.destroy(),
    diagnostics: () => diagnostics,
    writeStamp: bytes => fs.writeFile(path.join(data, `.zeroos-maintenance-door-${transaction}`), bytes, { flag: "wx", mode: 0o600 }),
    controlDoors: path.join(root, "Library/Application Support/zeroOS/installer-cutover/doors"),
    writeControlStamp: async bytes => {
      const doors = path.join(root, "Library/Application Support/zeroOS/installer-cutover/doors");
      await fs.mkdir(doors, { recursive: true, mode: 0o700 });
      await fs.chmod(doors, 0o700);
      await fs.writeFile(path.join(doors, `.zeroos-maintenance-door-${transaction}`), bytes, { flag: "wx", mode: 0o600 });
    },
  };
}

test("installed API stays closed past the old deadline until the issuer opens the committed release", { timeout: 50_000 }, async context => {
  const api = await fixture(context);
  api.send("prepare");
  await api.read("prepared");
  assert.equal(await api.status(), 503);
  await api.writeStamp(stampBytes);
  // Simulate the issuer's checked publication after the durable stamp.
  await wait(34_000);
  assert.equal(await api.status(), 503);
  api.send("open");
  await api.read("open");
  assert.equal(await api.status(), 200);
  api.closeOwner();
  assert.deepEqual(await api.finished, [0, null]);
  await assert.rejects(api.status(), { code: "ECONNREFUSED" });
});

test("installed API prepares with owned CPython 3.12.14 and retires before Open when the issuer disconnects", { timeout: 10_000 }, async context => {
  const api = await fixture(context, { ownedRuntime: true });
  api.send("prepare");
  await api.read("prepared");
  api.closeOwner();
  assert.deepEqual(await api.finished, [1, null]);
  await assert.rejects(api.status(), { code: "ECONNREFUSED" });
});

test("installed API refuses after the bounded Open deadline", { timeout: 10_000 }, async context => {
  const api = await fixture(context, { expireOpen: true });
  api.send("prepare");
  await api.read("prepared");
  await api.read("refused");
  assert.deepEqual(await api.finished, [1, null]);
  assert.match(api.diagnostics(), /^observed 180000 ms Open deadline\n$/m);
  await assert.rejects(api.status(), { code: "ECONNREFUSED" });
});

test("installed API refuses Open without the matching private durable stamp", { timeout: 10_000 }, async context => {
  const api = await fixture(context);
  api.send("prepare");
  await api.read("prepared");
  await api.writeStamp(stampBytes.replace("c".repeat(64), "d".repeat(64)));
  api.send("open");
  await api.read("refused");
  assert.deepEqual(await api.finished, [1, null]);
  await assert.rejects(api.status(), { code: "ECONNREFUSED" });
});

test("installed API opens an apps-only Update from its control-storage stamp", { timeout: 10_000 }, async context => {
  const api = await fixture(context);
  api.send("prepare");
  await api.read("prepared");
  await api.writeControlStamp(stampBytes);
  api.send("open");
  await api.read("open");
  assert.equal(await api.status(), 200);
  api.closeOwner();
  assert.deepEqual(await api.finished, [0, null]);
});

test("installed API refuses Open when the control stamp differs, whatever the data root holds", { timeout: 10_000 }, async context => {
  for (const control of [stampBytes.replace("c".repeat(64), "d".repeat(64)), stampBytes]) {
    const api = await fixture(context);
    api.send("prepare");
    await api.read("prepared");
    await api.writeControlStamp(control);
    await api.writeStamp(stampBytes);
    api.send("open");
    await api.read("refused");
    assert.deepEqual(await api.finished, [1, null]);
  }
});

test("installed API refuses a control stamp outside private installer-owned storage", { timeout: 10_000 }, async context => {
  // Review R4 (mutant N3): the control-storage folder itself must be a private directory, not a link.
  const changes = [
    doors => fs.chmod(doors, 0o750),
    async doors => {
      await fs.rename(doors, doors + "-elsewhere");
      await fs.symlink(doors + "-elsewhere", doors);
    },
  ];
  for (const change of changes) {
    const api = await fixture(context);
    api.send("prepare");
    await api.read("prepared");
    await api.writeControlStamp(stampBytes);
    await change(api.controlDoors);
    api.send("open");
    await api.read("refused");
    assert.deepEqual(await api.finished, [1, null]);
  }
});
