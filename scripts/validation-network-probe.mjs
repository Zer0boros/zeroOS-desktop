import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import process from "node:process";

const denied = new Set(["EACCES", "EPERM"]);
// TEST-NET-1 is reserved for documentation. No DNS or real service is used.
const externalAddress = [192, 0, 2, 1].join(".");

function connect(target) {
  return new Promise((resolve) => {
    const socket = net.createConnection(target);
    const done = (result) => { socket.destroy(); resolve(result); };
    socket.setTimeout(1_000, () => done("timeout"));
    socket.once("connect", () => done("connected"));
    socket.once("error", (error) => done(error.code));
  });
}

async function testListener(target, check) {
  const listener = net.createServer((socket) => socket.end());
  try {
    listener.listen(target);
    await once(listener, "listening");
    await check(listener.address());
  } finally {
    listener.close();
  }
}

async function assertExternalRefused() {
  assert.ok(denied.has(await connect({ host: externalAddress, port: 9 })),
    "The OS must refuse a non-loopback address before a connection can leave the sandbox.");
}

if (process.argv[2] === "deny") {
  assert.ok(denied.has(await connect({ host: "127.0.0.1", port: 9 })), "The OS must refuse the outbound loopback connect.");
  await assertExternalRefused();
  const listener = net.createServer();
  try {
    listener.listen(0, "127.0.0.1");
    try {
      await once(listener, "listening");
      assert.fail("The OS must refuse a loopback listener in the build profile.");
    } catch (error) {
      assert.ok(denied.has(error.code), "The OS must deny the listener.");
    }
  } finally {
    listener.close();
  }
  process.stdout.write("PASS: macOS denied loopback and non-loopback connects and listener bind in the build profile.\n");
} else if (process.argv[2] === "loopback") {
  await testListener({ host: "127.0.0.1", port: 0 }, async ({ port }) => {
    assert.equal(await connect({ host: "127.0.0.1", port }), "connected", "The fixture TCP loopback must work.");
  });
  await assertExternalRefused();
  // Keep AF_UNIX test paths short and independent of the native build tools.
  const root = await fs.mkdtemp("/private/tmp/zeroos-network-probe-");
  try {
    const socket = path.join(root, "listener.sock");
    await testListener({ path: socket }, async (address) => {
      assert.equal(await connect({ path: address }), "connected", "The private Unix socket must work.");
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
  process.stdout.write("PASS: the loopback profile allowed ephemeral TCP and local Unix fixtures and denied a non-loopback connect.\n");
} else {
  throw new Error("Select an exact validation network probe.");
}
