// Explicit macOS smoke. The three product paths start real sandboxed Python
// children against stub libraries. No model asset or package is acquired.
// S6 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md R6, K2): the Recall worker runs its real MLX-only encoder
// against stand-ins for mlx.core and tokenizers; torch and transformers are blocked, never stubbed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// S6 [K2]: in every child of this smoke, importing a library that the 205 runtime does not ship for Recall raises.
// transformers stays discoverable by find_spec only, because the main worker's preflight probe requires it.
const IMPORT_BLOCKER = `class _ZeroOSBlocked:
    BLOCKED = {"torch", "transformers", "huggingface_hub", "sentence_transformers"}
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] not in self.BLOCKED:
            return None
        import importlib.machinery
        return importlib.machinery.ModuleSpec(name, self)
    def create_module(self, spec):
        raise ImportError("blocked in the zeroOS sandbox smoke: " + spec.name)
    def exec_module(self, module):
        raise ImportError("blocked in the zeroOS sandbox smoke: " + module.__name__)
sys.meta_path.insert(0, _ZeroOSBlocked())`;

// Shape-only stand-in for mlx.core: enough for the real encoder's load checks and forward pass; values are fixed.
const MLX_CORE_STUB = `import json, struct
float32, int32, int64 = "float32", "int32", "int64"
def _rows(items):
    for item in items:
        if isinstance(item, array) and item.rows is not None:
            return item.rows
    return None
class array:
    def __init__(self, value=None, dtype=None, shape=None, rows=None):
        if shape is None:
            dims, current = [], value
            while isinstance(current, (list, tuple)):
                dims.append(len(current))
                current = current[0] if current else None
            shape = tuple(dims)
            rows = shape[0] if shape else None
        self.shape, self.dtype, self.rows = tuple(shape), dtype or float32, rows
    def _new(self, *others):
        return array(shape=(), rows=_rows((self,) + others))
    __add__ = __radd__ = __sub__ = __rsub__ = __mul__ = __rmul__ = __truediv__ = __rtruediv__ = __matmul__ = __gt__ = _new
    def __getitem__(self, key):
        return self._new(key) if isinstance(key, array) else self._new()
    T = property(lambda self: self._new())
    def reshape(self, *_): return self._new()
    def transpose(self, *_): return self._new()
    def astype(self, *_): return self._new()
    def tolist(self): return [[1.0] + [0.0] * 383 for _ in range(self.rows or 0)]
class _Truth:
    def item(self): return True
def _op(*items, **_): return array(shape=(), rows=_rows(items))
mean = square = rsqrt = sqrt = erf = softmax = sum = maximum = where = _op
def eval(*_): return None
def array_equal(*_): return _Truth()
def arange(n): return array(shape=(n,), dtype=int32)
def default_device(): return "fixture-cpu"
def load(file):
    with open(file, "rb") as handle:
        size = struct.unpack("<Q", handle.read(8))[0]
        header = json.loads(handle.read(size))
    return {name: array(shape=info["shape"], dtype=float32 if info["dtype"] == "F32" else int64)
            for name, info in header.items() if name != "__metadata__"}
`;
const TOKENIZERS_STUB = `class _Encoding:
    def __init__(self, ids): self.ids = ids
class Tokenizer:
    max_length = None
    @staticmethod
    def from_file(file):
        with open(file, "rb") as handle:
            handle.read()
        return Tokenizer()
    def no_padding(self): pass
    def enable_truncation(self, max_length): self.max_length = max_length
    def token_to_id(self, token): return {"<pad>": 1}.get(token)
    def encode_batch(self, texts): return [_Encoding(([0] + [5] * len(text.split()) + [2])[:self.max_length]) for text in texts]
`;
/** A folder shaped like the pinned e5 model: its JSON files with the real values, and a header-only safetensors file. */
async function writeRecallModelFixture(model: string) {
  const hidden = 384, json = (value: unknown) => JSON.stringify(value);
  await fs.mkdir(path.join(model,"1_Pooling"),{recursive:true,mode:0o700});
  await fs.writeFile(path.join(model,"config.json"),json({architectures:["BertModel"],model_type:"bert",hidden_size:hidden,num_hidden_layers:12,
    num_attention_heads:12,intermediate_size:1536,hidden_act:"gelu",layer_norm_eps:1e-12,max_position_embeddings:512,type_vocab_size:2,
    vocab_size:250037,position_embedding_type:"absolute",pad_token_id:0}));
  await fs.writeFile(path.join(model,"1_Pooling/config.json"),json({word_embedding_dimension:hidden,pooling_mode_cls_token:false,
    pooling_mode_mean_tokens:true,pooling_mode_max_tokens:false,pooling_mode_mean_sqrt_len_tokens:false}));
  await fs.writeFile(path.join(model,"modules.json"),json([{idx:0,name:"0",path:"",type:"fixture.Transformer"},
    {idx:1,name:"1",path:"1_Pooling",type:"fixture.Pooling"},{idx:2,name:"2",path:"2_Normalize",type:"fixture.Normalize"}]));
  await fs.writeFile(path.join(model,"sentence_bert_config.json"),json({max_seq_length:512,do_lower_case:false}));
  await fs.writeFile(path.join(model,"special_tokens_map.json"),json({pad_token:"<pad>"}));
  await fs.writeFile(path.join(model,"tokenizer_config.json"),json({pad_token:"<pad>"}));
  await fs.writeFile(path.join(model,"tokenizer.json"),"{}");
  await fs.writeFile(path.join(model,"sentencepiece.bpe.model"),"fixture");
  const header: Record<string,{dtype:string;shape:number[];data_offsets:[number,number]}> = {};
  const add = (name: string, shape: number[], dtype = "F32") => { header[name] = {dtype,shape,data_offsets:[0,0]}; };
  add("embeddings.word_embeddings.weight",[250037,hidden]); add("embeddings.position_embeddings.weight",[512,hidden]);
  add("embeddings.token_type_embeddings.weight",[2,hidden]); add("embeddings.position_ids",[1,512],"I64");
  add("embeddings.LayerNorm.weight",[hidden]); add("embeddings.LayerNorm.bias",[hidden]);
  add("pooler.dense.weight",[hidden,hidden]); add("pooler.dense.bias",[hidden]);
  for (let layer = 0; layer < 12; layer++) {
    const p = `encoder.layer.${layer}.`;
    for (const name of ["attention.self.query","attention.self.key","attention.self.value","attention.output.dense"]) {
      add(p+name+".weight",[hidden,hidden]); add(p+name+".bias",[hidden]);
    }
    for (const name of ["attention.output.LayerNorm","output.LayerNorm"]) { add(p+name+".weight",[hidden]); add(p+name+".bias",[hidden]); }
    add(p+"intermediate.dense.weight",[1536,hidden]); add(p+"intermediate.dense.bias",[1536]);
    add(p+"output.dense.weight",[hidden,1536]); add(p+"output.dense.bias",[hidden]);
  }
  assert.equal(Object.keys(header).length,200);
  const bytes = Buffer.from(json(header));
  const length = Buffer.alloc(8); length.writeBigUInt64LE(BigInt(bytes.length));
  await fs.writeFile(path.join(model,"model.safetensors"),Buffer.concat([length,bytes]));
}

const worker = fileURLToPath(new URL("./mlxRuntimeWorker.py",import.meta.url));
const repository = path.dirname(path.dirname(worker));
const markerNames = ["backend-release.json","identity-build.json","personal-access.json",
  "personal-preview.json","qualification-build.json"];

async function setup(t: test.TestContext) {
  assert.equal(process.platform,"darwin","This smoke exercises the real macOS worker policy.");
  for (const name of markerNames) {
    await assert.rejects(fs.lstat(path.join(repository,name)),{code:"ENOENT"});
  }
  const root = await fs.mkdtemp("/private/tmp/zeroos-mlx-smoke-");
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const home = path.join(root,"home"), temporary = path.join(root,"tmp");
  const model = path.join(home,"ZeroOS/models/recall/stub-model");
  const runtime = path.join(home,"ZeroOS/runtime/mlx");
  await Promise.all([temporary,model,path.join(runtime,"bin")].map(dir => fs.mkdir(dir,{recursive:true,mode:0o700})));
  // Every downstream lookup runs from this source process's private HOME.
  const saved = {...process.env};
  const privateKey = (key: string) => /^(?:PYTHON|HF_|HUGGINGFACE_|TRANSFORMERS_|SENTENCE_TRANSFORMERS_|ZEROOS_|XDG_)/.test(key);
  for (const key of Object.keys(process.env).filter(privateKey)) delete process.env[key];
  Object.assign(process.env,{HOME:home,TMPDIR:temporary,XDG_CONFIG_HOME:path.join(root,"config"),
    XDG_DATA_HOME:path.join(root,"data"),XDG_CACHE_HOME:path.join(root,"cache"),
    HF_HOME:path.join(root,"huggingface"),ZEROOS_RECALL_EMBEDDING_MODEL_DIR:model,ZEROOS_MAIN_MODEL:"fixture-mlx"});
  t.after(() => {
    for (const key of Object.keys(process.env).filter(privateKey)) delete process.env[key];
    for (const [key,value] of Object.entries(saved)) {
      if (value !== undefined && (privateKey(key)||key==="HOME"||key==="TMPDIR")) process.env[key] = value;
    }
    for (const key of ["HOME","TMPDIR"]) if (saved[key]===undefined) delete process.env[key];
  });

  const base = await fs.realpath("/opt/homebrew/bin/python3.12");
  const version = execFileSync(base,["-I","-S","-B","-c","import sys; print('%d.%d' % sys.version_info[:2])"],
    {encoding:"utf8",env:{PATH:"/usr/bin:/bin"}}).trim();
  assert.equal(version,"3.12","The smoke uses the already available local Python 3.12.");
  const site = path.join(runtime,`lib/python${version}/site-packages`);
  await fs.mkdir(path.join(site,"mlx"),{recursive:true,mode:0o700});
  const python = path.join(runtime,"bin/python");
  await fs.symlink(base,python);
  await fs.writeFile(path.join(runtime,"pyvenv.cfg"),
    `home = ${path.dirname(base)}\ninclude-system-site-packages = false\nversion = ${version}\n`);
  await writeRecallModelFixture(model);
  await fs.writeFile(path.join(site,"mlx/__init__.py"),"");
  // S6 [K2]: only mlx.core and tokenizers are stand-ins (listed shipped distributions). The real Recall worker and its
  // real MLX-only encoder run against them; the stand-ins answer shapes, not numbers.
  await fs.writeFile(path.join(site,"mlx/core.py"),MLX_CORE_STUB);
  await fs.writeFile(path.join(site,"tokenizers.py"),TOKENIZERS_STUB);
  await fs.writeFile(path.join(site,"mlx_lm.py"),"");

  let connections = 0;
  const listener = net.createServer(socket => { connections++; socket.end(); });
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(() => new Promise<void>((resolve,reject) => listener.close(error => error ? reject(error) : resolve())));
  const address = listener.address();
  assert.ok(address&&typeof address==="object");
  const accepted = once(listener,"connection");
  const control = net.createConnection(address.port,"127.0.0.1");
  try { await Promise.all([accepted,once(control,"connect")]); }
  finally { control.destroy(); }
  assert.equal(connections,1);

  const marker = path.join(root,"sandbox-marker");
  // Venv startup loads this private module even in isolated mode. The marker
  // proves denial in the same child whose normal protocol we verify below.
  await fs.writeFile(path.join(site,"zeroos_sandbox_smoke.pth"),"import zeroos_sandbox_smoke\n");
  await fs.writeFile(path.join(site,"zeroos_sandbox_smoke.py"),`import errno, socket, sys
from pathlib import Path
${IMPORT_BLOCKER}
marker = Path(${JSON.stringify(marker)})
try:
    with socket.socket() as probe:
        probe.settimeout(1)
        probe.connect(('127.0.0.1', ${address.port}))
except OSError as error:
    if error.errno in (errno.EPERM, errno.EACCES):
        marker.write_text('connection denied\\n')
    else:
        marker.write_text(f'unexpected socket result: {error.errno}\\n')
else:
    marker.write_text('connection allowed\\n')
`);
  return {python,model,version,marker,connectionCount:()=>connections};
}

test("native MLX, Recall and preflight complete work inside the product network sandbox",{timeout:45_000},async t => {
  const fixture = await setup(t);
  const proveDenial = async () => {
    assert.equal(await fs.readFile(fixture.marker,"utf8"),"connection denied\n");
    assert.equal(fixture.connectionCount(),1,"only the unsandboxed loopback control reached the listener");
    await fs.unlink(fixture.marker);
  };
  await t.test("direct MLX worker answers its actual health frame",async () => {
    const { createAIRuntime } = await import("./mlxRuntime.js");
    const runtime = createAIRuntime();
    try {
      const status = await runtime.startAIRuntime();
      assert.equal(status.state,"ready");
      assert.equal(status.device,"fixture-cpu");
      assert.equal(status.loaded,false);
      await proveDenial();
    } finally { assert.equal((await runtime.stopAIRuntime(1000)).state,"stopped"); }
  });
  await t.test("Recall worker starts and embeds while torch and transformers imports are blocked",async () => {
    const recall = await import("./semanticRecall.js");
    const { ordinaryOperations } = await import("./ordinaryOperations.js");
    const content = "synthetic recall smoke";
    // Only the local model asset approval is stubbed. The Python worker, the real encoder, the real process launch,
    // wire protocol and index serialization all execute; any torch/transformers import in that child raises.
    recall.setSemanticRecallTestHooksForTests({modelAvailability:async () => ({available:true as const,executionIdentity:"a".repeat(64)})});
    try {
      assert.equal(recall.semanticModelPath(),fixture.model);
      recall.openSemanticAdmission();
      ordinaryOperations.open("off");
      const status = await recall.indexWorkspace("user",[{conversationId:"test-thread",conversationTitle:"Synthetic",
        messageId:"test-message",role:"user",createdAt:1,content,fingerprint:createHash("sha256").update(content).digest("hex")}]);
      assert.equal(status.available,true);
      assert.equal(status.indexedMessages,1);
      const result = await recall.search("user",content);
      assert.equal(result.hits[0]?.messageId,"test-message");
      await proveDenial();
    } finally {
      await recall.shutdownSemanticRuntime();
      recall.setSemanticRecallTestHooksForTests();
    }
  });
  await t.test("the real worker refuses unprefixed text",async () => {
    const { mlxNetworkIsolatedCommand, MLX_OFFLINE_ENV } = await import("./mlxNetworkIsolation.js");
    const recallWorker = fileURLToPath(new URL("./semanticRecallWorker.py",import.meta.url));
    const [command,args] = mlxNetworkIsolatedCommand(fixture.python,["-B",recallWorker]);
    const child = spawn(command,args,{stdio:["pipe","pipe","pipe"],env:{...process.env,...MLX_OFFLINE_ENV,ZEROOS_RECALL_EMBEDDING_MODEL_DIR:fixture.model}});
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const ask = async (request: Record<string,unknown>) => {
      child.stdin.write(JSON.stringify(request)+"\n");
      return JSON.parse(String((await lines.next()).value));
    };
    try {
      assert.equal((await ask({id:1,command:"ready"})).ok,true);
      const refused = await ask({id:2,texts:["no prefix here"]});
      assert.equal(refused.ok,false);
      assert.match(refused.error,/must start with 'query: ' or 'passage: '/);
      const mixed = await ask({id:3,texts:["passage: fine","also no prefix"]});
      assert.equal(mixed.ok,false,"one unprefixed text refuses the whole request");
      const accepted = await ask({id:4,texts:["query: fine","passage: fine"]});
      assert.equal(accepted.ok,true,accepted.error);
      assert.equal(accepted.vectors.length,2);
    } finally { child.stdin.end(); if (child.exitCode===null) await once(child,"exit"); }
    await proveDenial();
  });
  await t.test("preflight discovers the existing interpreter and its local stub modules",async () => {
    const { runRuntimePreflight } = await import("./runtimePreflight.js");
    const result = await runRuntimePreflight({pythonPath:fixture.python,workerPath:worker,rootAuthority:"selected"});
    assert.deepEqual(result,{ok:true,warnings:[],probed:true,pythonVersion:fixture.version});
    await proveDenial();
  });
});
