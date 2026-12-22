import path from "node:path";
import {
  ZEROOS_LAYOUT,
  type ZeroOSLayoutDir,
} from "./dataRoot.js";

export function expandUserPath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "~") return process.env.HOME ?? "";
  if (trimmed.startsWith("~/")) {
    return path.join(process.env.HOME ?? "", trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function rootPath(root: string, dir: ZeroOSLayoutDir): string {
  return path.join(expandUserPath(root), dir);
}

export function layoutPaths(root: string): Record<ZeroOSLayoutDir, string> {
  return Object.fromEntries(
    ZEROOS_LAYOUT.map((dir) => [dir, rootPath(root, dir)]),
  ) as Record<ZeroOSLayoutDir, string>;
}
