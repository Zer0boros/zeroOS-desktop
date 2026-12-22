import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApprovedRuntimeModel } from "../mlxRuntime.js";

export function workerSnapshot(dir: string): ApprovedRuntimeModel {
  // Use the real admission pipe with a synthetic snapshot, as in mlxTransport.
  const modelSnapshot = "a".repeat(40);
  const modelPath = path.join(realpathSync(dir), "snapshots", modelSnapshot);
  mkdirSync(modelPath, { recursive: true });
  writeFileSync(path.join(modelPath, "config.json"), '{"model_type":"synthetic"}');
  writeFileSync(path.join(modelPath, "model.safetensors"), "fixture");
  const modelFingerprint = execFileSync("python3", ["-B", "-c",
    "import sys; from omlx.modelPin import snapshot_fingerprint; print(snapshot_fingerprint(sys.argv[1]))", modelPath],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" }).trim();
  return { model: "synthetic/builtin-model", modelSnapshot, modelPath, modelFingerprint, locatorKind: "hf-snapshot" };
}
