// 205 S6 model tests (M1, M2): the real semanticRecall.ts spawns the real worker and MLX encoder through the product
// network isolation, on the development route (approval file written for a private clone of the pinned folder).
// Opt-in only. Inputs, read-only, by environment:
//   ZEROOS_RECALL_E5_MODEL_DIR    the pinned multilingual-e5-small folder (revision 614241f6...)
//   ZEROOS_RECALL_E5_PYTHON       an interpreter of a runtime built from server/mlx-offline-component.json
//   ZEROOS_RECALL_E5_EVIDENCE_DIR where measurements are written (optional)
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const inputs = {
  model: process.env.ZEROOS_RECALL_E5_MODEL_DIR?.trim() ?? "",
  python: process.env.ZEROOS_RECALL_E5_PYTHON?.trim() ?? "",
  evidence: process.env.ZEROOS_RECALL_E5_EVIDENCE_DIR?.trim() ?? "",
};
export const notRun = !inputs.model || !inputs.python
  ? "NOT RUN: set ZEROOS_RECALL_E5_MODEL_DIR and ZEROOS_RECALL_E5_PYTHON (pinned e5 folder and an MLX runtime interpreter)" : false;

export type Observed = { ok: boolean; vectors?: number[][]; error?: string };
export async function modelHarness() {
  const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s6-model-")));
  const home = path.join(top, "home");
  process.env.HOME = home;
  delete process.env.ZEROOS_RELEASE_MLX_PYTHON;
  const pin = await import("./semanticExecution.js");
  const model = path.join(top, "models", "recall", pin.SEMANTIC_MODEL_DIRECTORY);
  await fs.mkdir(path.dirname(model), { recursive: true });
  // A private clone (APFS clone where possible): the K1 cases rename it away and overwrite its weights in place; the input folder is never changed.
  await fs.cp(inputs.model, model, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const python = path.join(home, "ZeroOS", "runtime", "mlx", "bin", "python");
  await fs.mkdir(path.dirname(python), { recursive: true });
  await fs.symlink(inputs.python, python);
  process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = model;
  const approvalStarted = performance.now();
  const executionIdentity = await pin.admitExecutionAssets(model);
  const approvalMs = performance.now() - approvalStarted;
  const semantic = await import("./semanticRecall.js");
  const { ordinaryOperations } = await import("./ordinaryOperations.js");
  const replies: Observed[] = [];
  // Runs once, just before the next embedding request reaches a worker (after ready and the Supervisor's after-ready check).
  let beforeNextEmbed: (() => void) | undefined;
  // Pass-through spawn hook that only observes the worker's replies.
  semantic.setSemanticRecallTestHooksForTests({
    spawn: (command, args, options) => {
      const child = spawn(command, args, options);
      const write = child.stdin.write.bind(child.stdin) as (...parts: unknown[]) => boolean;
      child.stdin.write = ((...parts: unknown[]) => {
        const run = beforeNextEmbed;
        if (run && String(parts[0]).includes('"texts"')) { beforeNextEmbed = undefined; run(); }
        return write(...parts);
      }) as typeof child.stdin.write;
      let buffer = "";
      child.stdout.on("data", chunk => {
        buffer += String(chunk);
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line) { try { replies.push(JSON.parse(line)); } catch { /* the product parser decides */ } }
        }
      });
      return child;
    },
  });
  semantic.openSemanticAdmission();
  ordinaryOperations.open("off");
  const dataRoot = path.join(home, "ZeroOS");
  const indexFile = path.join(dataRoot, "conversations", "semantic-index-user.json");
  const lastQueryVector = () => {
    const reply = [...replies].reverse().find(item => item.ok && item.vectors?.length === 1);
    if (!reply) throw new Error("no query vector was observed");
    return reply.vectors![0];
  };
  const indexVectors = async () => {
    const index = JSON.parse(await fs.readFile(indexFile, "utf8")) as { entries: Array<{ messageId: string; embedding: number[] }>; model: unknown };
    return { model: index.model, byId: new Map(index.entries.map(entry => [entry.messageId, entry.embedding])) };
  };
  const runtime = () => {
    const versions = execFileSync(inputs.python, ["-I", "-B", "-c",
      "import sys, json, mlx.core as mx, tokenizers, numpy, safetensors; print(json.dumps({'python': sys.version.split()[0], 'mlx': mx.__version__, 'tokenizers': tokenizers.__version__, 'numpy': numpy.__version__, 'safetensors': safetensors.__version__, 'device': str(mx.default_device())}))"],
    { encoding: "utf8" });
    return { ...JSON.parse(versions), interpreter: inputs.python };
  };
  const cleanup = async () => {
    await semantic.shutdownSemanticRuntime().catch(() => undefined);
    semantic.setSemanticRecallTestHooksForTests();
    await fs.rm(top, { recursive: true, force: true });
  };
  const armBeforeNextEmbed = (action: () => void) => { beforeNextEmbed = action; };
  return { top, home, model, python, pin, semantic, replies, executionIdentity, approvalMs, indexFile, lastQueryVector, indexVectors, runtime, cleanup, armBeforeNextEmbed };
}

export function dot(a: number[], b: number[]): number { return a.reduce((sum, value, i) => sum + value * b[i], 0); }
export function norm(a: number[]): number { return Math.sqrt(dot(a, a)); }
export function cosine(a: number[], b: number[]): number { return dot(a, b) / (norm(a) * norm(b)); }
export function maxAbsDiff(a: number[], b: number[]): number { return a.reduce((max, value, i) => Math.max(max, Math.abs(value - b[i])), 0); }
export async function sha256File(file: string | URL): Promise<string> { return createHash("sha256").update(await fs.readFile(file)).digest("hex"); }
export async function writeEvidence(name: string, value: unknown): Promise<string | undefined> {
  if (!inputs.evidence) return undefined;
  await fs.mkdir(inputs.evidence, { recursive: true });
  const file = path.join(inputs.evidence, name);
  await fs.writeFile(file, JSON.stringify(value, null, 1) + "\n");
  return file;
}
