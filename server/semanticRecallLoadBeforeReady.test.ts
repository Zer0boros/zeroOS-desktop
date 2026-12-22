// 205 S6 R5b (gate docs/architecture-gates/2026-12-07-205-recall-e5.md K1): the real Recall worker loads its model once,
// before it reports ready, and opens no file under the model folder afterwards. The real worker runs beside a stub
// encoder module (standard library only) that reads every model file in load() and records every file the process opens.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

const STUB_ENCODER = `import os, sys
DIMENSION = 384
MAX_TOKENS = 512
ENCODER = "zeroos-mlx-bert-v1"
LOG = os.environ["ZEROOS_S6_OPEN_LOG"]
STATE = {"phase": "import"}
def _audit(event, args):
    if event == "open" and args and isinstance(args[0], str) and not args[0].startswith(LOG):
        with open(LOG, "a") as handle:
            handle.write(STATE["phase"] + "\\t" + os.path.realpath(args[0]) + "\\n")
sys.addaudithook(_audit)
class Encoder:
    def __init__(self, model_dir):
        self.model_dir = model_dir
        self.data = None
    def load(self):
        STATE["phase"] = "load"
        data = {}
        for root, _dirs, files in os.walk(self.model_dir):
            for name in files:
                with open(os.path.join(root, name), "rb") as handle:
                    data[name] = handle.read()
        self.data = data
        STATE["phase"] = "ready"
    def embed(self, texts):
        assert self.data is not None
        return [[1.0] + [0.0] * 383 for _ in texts]
`;

async function fixture(t: test.TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s6-load-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const code = path.join(root, "code"), model = path.join(root, "model"), log = path.join(root, "opens.log");
  await fs.mkdir(path.join(model, "1_Pooling"), { recursive: true });
  await fs.mkdir(code);
  await fs.copyFile(new URL("./semanticRecallWorker.py", import.meta.url), path.join(code, "semanticRecallWorker.py"));
  await fs.writeFile(path.join(code, "semanticRecallEncoder.py"), STUB_ENCODER);
  for (const name of ["config.json", "tokenizer.json", "model.safetensors", "1_Pooling/config.json"]) await fs.writeFile(path.join(model, name), "synthetic " + name);
  const child = spawn("/usr/bin/python3", ["-I", "-B", path.join(code, "semanticRecallWorker.py")], {
    stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: root, ZEROOS_RECALL_EMBEDDING_MODEL_DIR: model, ZEROOS_S6_OPEN_LOG: log },
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let next = 1;
  const request = async (payload: Record<string, unknown>) => {
    const id = next++;
    child.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
    const { value } = await lines.next();
    const reply = JSON.parse(String(value));
    assert.equal(reply.id, id);
    return reply;
  };
  const opened = async () => (await fs.readFile(log, "utf8")).trim().split("\n").map(line => line.split("\t") as [string, string]);
  return { child, model, request, opened };
}

test("after ready, renaming the model folder away does not stop embedding", async (t) => {
  const worker = await fixture(t);
  const ready = await worker.request({ command: "ready" });
  assert.deepEqual({ ok: ready.ok, ready: ready.ready, dimension: ready.dimension, maxTokens: ready.maxTokens, encoder: ready.encoder },
    { ok: true, ready: true, dimension: 384, maxTokens: 512, encoder: "zeroos-mlx-bert-v1" });
  await fs.rename(worker.model, worker.model + "-moved");
  const reply = await worker.request({ texts: ["passage: after the folder moved", "query: still answers"] });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.vectors.length, 2);
});

test("the worker opens no file under the model folder after ready", async (t) => {
  const worker = await fixture(t);
  assert.equal((await worker.request({ command: "ready" })).ok, true);
  for (let i = 0; i < 3; i++) assert.equal((await worker.request({ texts: ["passage: text " + i] })).ok, true);
  assert.equal((await worker.request({ command: "ready" })).ok, true, "a second ready does not reload");
  worker.child.stdin.end();
  await once(worker.child, "exit");
  const opens = await worker.opened();
  const underModel = opens.filter(([, file]) => file.startsWith(worker.model + path.sep));
  assert.equal(underModel.filter(([phase]) => phase === "load").length, 4, "every model file was read during load");
  assert.deepEqual(underModel.filter(([phase]) => phase !== "load"), [], "nothing under the model folder was opened after load");
});
