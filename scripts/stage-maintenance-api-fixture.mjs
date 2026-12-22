import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { requireProjectionFixtureRoot } from "./installer-fixture-scope.mjs";

const here = fileURLToPath(import.meta.url);
const sourceDirectories = ["server", "shared", "scripts", "src", "personal"];
const sourceExtension = /\.(?:tsx?|mts|mjs|cjs|js|json)$/;

function readSourceConfig(filename) {
  if (!fs.lstatSync(filename).isFile()) throw new Error("Expected a regular source file for the staged API configuration.");
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const original = fs.fstatSync(fd);
    if (!original.isFile() || original.size < 1 || original.size > 1024 * 1024) {
      throw new Error("Expected a bounded regular source file for the staged API configuration.");
    }
    const bytes = Buffer.alloc(original.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    const unchanged = info => info.dev === original.dev && info.ino === original.ino && info.mode === original.mode
      && info.size === original.size && info.mtimeMs === original.mtimeMs && info.ctimeMs === original.ctimeMs;
    if (offset !== bytes.length || !unchanged(fs.fstatSync(fd)) || !unchanged(fs.lstatSync(filename))) {
      throw new Error("The staged API source configuration changed while it was read.");
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

/** Copy the runnable source into a new private directory, without release selectors or user files. */
export function stageMaintenanceApiFixture(repository, destination) {
  const parent = path.dirname(destination);
  const name = path.basename(destination);
  const matched = /^api-source(?:-[a-z0-9]+)?/.exec(name)?.[0];
  if (matched !== name || destination !== path.join(parent, name)) {
    throw new Error("The staged API source needs a fresh private qualification folder.");
  }
  requireProjectionFixtureRoot(parent);
  const source = fs.realpathSync(repository);

  const dependencies = fs.realpathSync(path.join(source, "node_modules"));
  const configs = ["package.json", "tsconfig.json", "tsconfig.server.json"]
    .map(name => [name, readSourceConfig(path.join(source, name))]);
  fs.mkdirSync(destination, { mode: 0o700 });
  for (const name of sourceDirectories) {
    fs.cpSync(path.join(source, name), path.join(destination, name), {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter(candidate) {
        const info = fs.lstatSync(candidate);
        return !path.basename(candidate).startsWith(".")
          && (info.isDirectory() || info.isFile() && sourceExtension.test(candidate));
      },
    });
  }
  for (const [name, bytes] of configs) {
    fs.writeFileSync(path.join(destination, name), bytes, { flag: "wx", mode: 0o600 });
  }
  fs.symlinkSync(dependencies, path.join(destination, "node_modules"), "dir");
}

if (path.resolve(process.argv[1] ?? "") === here) {
  if (process.argv.length !== 3) throw new Error("Supply one private API qualification destination.");
  stageMaintenanceApiFixture(path.dirname(path.dirname(here)), process.argv[2]);
}
