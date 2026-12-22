import assert from "node:assert/strict";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

import { createAssetsService } from "./assets.js";
import { IMAGE_PROMPT_MAX_CODE_UNITS } from "./imagePrompt.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "x06-image-prompt-"));
const persistedAssets = createAssetsService(async () => root);
const providerPrompts: string[] = [];
const providerOutputs: string[] = [];
let providerFailure = false;
let imageAvailable = false;
let outputBytes = 0;
let begun = 0;
let ended = 0;

const assetFacade = {
  assertGeneratedIdentityAvailable: (id: string, filename: string) => persistedAssets.assertGeneratedIdentityAvailable(id, filename),
  recordGenerated: (input: Parameters<typeof persistedAssets.recordGenerated>[0]) => persistedAssets.recordGenerated(input),
};

mock.module(new URL("./modelProvider.ts", import.meta.url).href, {
  namedExports: { localMlxProvider: { status: () => ({ imageAvailable }), image: async (prompt: string, output: string, size: { width: number; height: number }) => {
    providerPrompts.push(prompt);
    providerOutputs.push(output);
    if (providerFailure) throw new Error("synthetic Image provider failure");
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, "synthetic PNG bytes");
    if (outputBytes) await fs.truncate(output, outputBytes);
    return { ok: true, imagePath: output, width: size.width, height: size.height };
  } } },
});
mock.module(new URL("./config.ts", import.meta.url).href, {
  namedExports: { ...(await import("./config.js")), readConfig: async () => ({ dataRoot: root }) },
});
mock.module(new URL("./assets.ts", import.meta.url).href, {
  namedExports: { assets: assetFacade },
});
mock.module(new URL("./supervisor.ts", import.meta.url).href, {
  namedExports: { ...(await import("./supervisor.js")),
    canAcceptAIRequests: () => true,
    status: () => ({ lifecycle: "ready" }),
    beginAIRequest: () => { begun += 1; return true; },
    endAIRequest: () => { ended += 1; },
  },
});
const { generate: handle } = await import("./routes/aiRuntime.js");

async function imageRequest(prompt: unknown, dimensions: Record<string, unknown> = {}) {
  const sent: Array<{ status: number; body: any }> = [];
  await handle({
    req: { method: "POST" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/ai-runtime/image"),
    sessionSecret: "synthetic",
    readJson: async () => ({ prompt, ...dimensions }),
    streamUpload: async () => 0,
    sendJson: (_response, status, body) => sent.push({ status, body }),
  });
  assert.equal(sent.length, 1);
  return sent[0];
}

test('the capability menu advertises the active renderer and screens its largest preset against host RAM', async () => {
  const { handleControl } = await import('./routes/models.js');
  const capabilities = async () => {
    let reply: any;
    await handleControl({
      req: { method: 'GET' } as IncomingMessage, res: {} as ServerResponse,
      url: new URL('http://synthetic/ai-runtime/capabilities'), sessionSecret: 'synthetic',
      readJson: async () => ({}), streamUpload: async () => 0,
      sendJson: (_res, code, body) => { assert.equal(code, 200); reply = body; },
    });
    return reply.data.image;
  };
  const inactive = await capabilities();
  assert.deepEqual(inactive.sizes, []);
  assert.equal(inactive.defaultSize, null);
  imageAvailable = true;
  try {
    const active = await capabilities();
    assert.match(active.modelLabel, /FLUX/);
    assert.deepEqual(active.defaultSize, { width: 1024, height: 1024 });
    const large = active.sizes.find((size: {width: number}) => size.width === 3840);
    assert.equal(large.height, 2160);
    assert.equal(large.fitsHost, os.totalmem() >= 40 * 1024 ** 3);
  } finally { imageAvailable = false; }
});

test('Imagine uses the renderer default and preserves the existing Chat image default', async () => {
  const imagine = await imageRequest('An apple', { imageContext: 'conversation' });
  assert.equal(imagine.body.asset.width, 1024);
  assert.equal(imagine.body.asset.height, 1024);
  const chat = await imageRequest('An apple');
  assert.equal(chat.body.asset.width, 512);
  assert.equal(chat.body.asset.height, 512);
});

test('Imagine keeps supported large dimensions exact or explains an unsupported request before generation', async () => {
  for (const [width, height] of [[1536, 1024], [2048, 1152], [3840, 2160], [1280, 832]]) {
    const reply = await imageRequest('A red apple on a plate', { width, height });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.asset.width, width);
    assert.equal(reply.body.asset.height, height);
  }
  const before = providerPrompts.length;
  for (const size of [{width:4112,height:2160},{width:1023,height:768},{width:null,height:512}]) {
    const reply = await imageRequest('A red apple on a plate',size);
    assert.equal(reply.status, 400);
    assert.equal(reply.body.code, 'ZEROOS-IMAGE-SIZE-001');
  }
  assert.equal(providerPrompts.length, before);
});

test("large output reopens through its verified asset without duplicating all bytes in conversation history", async () => {
  outputBytes = 10 * 1024 * 1024;
  try {
    for (let index = 0; index < 5; index++) {
      const { status, body } = await imageRequest("A large landscape", { width: 3840, height: 2160 });
      assert.equal(status, 200);
      assert.equal(body.imageUrl, undefined);
      const reopened = await createAssetsService(async () => root).file(body.asset.id);
      assert.equal(reopened.asset.width, 3840);
      assert.equal(reopened.bytes.byteLength, outputBytes);
    }
  } finally {
    outputBytes = 0;
  }
});

test("accepted prompt forms reach the provider and durable asset metadata unchanged", async () => {
  const prompts = [
    "a normal short prompt",
    "first line\nsecond line",
    "first line\r\nsecond line",
    "subject\twith detail",
    "  preserve leading and trailing whitespace  ",
    "Unicode café 雪景 🌌",
  ];

  for (const prompt of prompts) {
    const call = providerPrompts.length;
    const response = await imageRequest(prompt);
    assert.equal(response.status, 200);
    assert.equal(providerPrompts[call], prompt);
    assert.equal(response.body.asset.prompt, prompt);
    const reloaded = await createAssetsService(async () => root).list();
    assert.equal(reloaded.find((asset) => asset.id === response.body.asset.id)?.prompt, prompt);
  }
});

test("the exact length boundary persists and one code unit over is rejected before generation", async () => {
  const exact = `p${"x".repeat(IMAGE_PROMPT_MAX_CODE_UNITS - 1)}`;
  assert.equal(exact.length, IMAGE_PROMPT_MAX_CODE_UNITS);
  const accepted = await imageRequest(exact);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.asset.prompt, exact);

  const calls = providerPrompts.length;
  const rejected = await imageRequest(`${exact}x`);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, "ZEROOS-IMAGE-PROMPT-001");
  assert.equal(providerPrompts.length, calls);
});

test("NUL, forbidden controls, and whitespace-only input are rejected before generation", async () => {
  for (const prompt of ["nul\u0000byte", "control\u0001byte", "delete\u007fbyte", "c1\u0085byte", " \t\r\n "]) {
    const calls = providerPrompts.length;
    const response = await imageRequest(prompt);
    assert.equal(response.status, 400);
    assert.equal(providerPrompts.length, calls);
  }
});

test("the asset service independently applies the same exact prompt contract", async () => {
  const generated = path.join(root, "assets", "generated");
  await fs.mkdir(generated, { recursive: true });
  await fs.writeFile(path.join(generated, "asset_img_direct.png"), "direct synthetic PNG");
  const accepted = "  direct\r\nasset\tprompt Ω  ";
  const asset = await persistedAssets.recordGenerated({
    id: "asset_img_direct",
    prompt: accepted,
    filename: "generated/asset_img_direct.png",
  });
  assert.equal(asset.prompt, accepted);
  assert.equal((await createAssetsService(async () => root).file(asset.id)).asset.prompt, accepted);

  await fs.writeFile(path.join(generated, "asset_img_control.png"), "invalid synthetic PNG");
  await assert.rejects(persistedAssets.recordGenerated({
    id: "asset_img_control",
    prompt: "forbidden\u0000control",
    filename: "generated/asset_img_control.png",
  }), /Invalid asset prompt/);
  assert.equal((await persistedAssets.list()).some((item) => item.id === "asset_img_control"), false);
});

test("provider failure does not persist or claim a successful asset", async () => {
  const count = (await persistedAssets.list()).length;
  providerFailure = true;
  try {
    const response = await imageRequest("provider failure fixture");
    assert.equal(response.status, 500);
    assert.equal(response.body.ok, false);
    assert.equal((await persistedAssets.list()).length, count);
  } finally {
    providerFailure = false;
  }
});

test("metadata failure removes generated bytes and does not claim a successful asset", async () => {
  const count = (await persistedAssets.list()).length;
  const assetsRoot = path.join(root, "assets");
  await fs.chmod(assetsRoot, 0o500);
  let response: Awaited<ReturnType<typeof imageRequest>>;
  let output: string;
  try {
    response = await imageRequest("metadata failure fixture");
    output = providerOutputs.at(-1)!;
  } finally {
    await fs.chmod(assetsRoot, 0o700);
  }
  assert.equal(response.status, 500);
  assert.equal(response.body.ok, false);
  assert.equal((await persistedAssets.list()).length, count);
  await assert.rejects(fs.stat(output), /ENOENT/);
});

test.after(async () => {
  assert.equal(begun, ended);
  await fs.rm(root, { recursive: true, force: true });
});
