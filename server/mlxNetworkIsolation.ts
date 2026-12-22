import path from "node:path";

export const MLX_OFFLINE_ENV = Object.freeze({
  HF_HUB_OFFLINE: "1",
  TRANSFORMERS_OFFLINE: "1",
  HF_HUB_DISABLE_TELEMETRY: "1",
  DO_NOT_TRACK: "1",
  PIP_NO_INDEX: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
});

// Workers use pipes and local files. Keep the existing filesystem and Metal
// permissions while the system denies network operations, including loopback.
const MLX_NETWORK_POLICY = "(version 1)\n(allow default)\n(deny network*)\n";

export function mlxNetworkIsolatedCommand(python: string, args: readonly string[]): [string, string[]] {
  if (!path.isAbsolute(python)) throw new Error("The local MLX interpreter path is unavailable.");
  return ["/usr/bin/sandbox-exec", ["-p", MLX_NETWORK_POLICY, python, ...args]];
}
