import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// Checked against the Python installer fixture rules by installer-fixture-scope.test.py.
const scopeNames = Object.freeze({"maintenance":"zeroos-maintenance-test-[A-Za-z0-9_-]{6,50}","projection":"zeroos-(?:validate-safe|launcher-projection)-[A-Za-z0-9_-]{6,50}"});
const parent = "/private/tmp";
const maintenanceName = new RegExp("^" + scopeNames.maintenance);
const projectionName = new RegExp("^" + scopeNames.projection);
const refusal = () => new Error("Choose the private disposable test root.");

function matchesRoot(value, pattern) {
  if (typeof value !== "string") return false;
  const name = path.basename(value);
  return value === path.join(parent, name) && pattern.exec(name)?.[0] === name;
}

export function matchesMaintenanceFixtureRoot(value) {
  return matchesRoot(value, maintenanceName);
}

export function requirePrivateFixtureDirectory(directory) {
  const uid = process.getuid?.();
  if (!uid) throw refusal();
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700
      || realpathSync(directory) !== directory) throw refusal();
}

export function requireMaintenanceFixtureRoot(root) {
  if (!matchesMaintenanceFixtureRoot(root)) throw refusal();
  requirePrivateFixtureDirectory(root);
}

export function requireProjectionFixtureRoot(root) {
  if (!matchesRoot(root, projectionName)) throw refusal();
  requirePrivateFixtureDirectory(root);
}
