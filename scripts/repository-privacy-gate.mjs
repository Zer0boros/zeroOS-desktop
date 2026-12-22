// SLE-217 finding #60 (MED-3): privacy gate used by scripts/package-source.sh before the ZIP is created.
// Scans the staged package exactly as the repository privacy test does. Prints counts only, never values.
import { readFile } from "node:fs/promises";
import { auditRepositoryPrivacy } from "./repository-privacy.mjs";
const root = process.argv[2];
if (!root) { console.error("Usage: repository-privacy-gate.mjs <staged package root>"); process.exit(2); }
try {
  const reviewed = JSON.parse(await readFile(new URL("./repository-privacy-fixtures.json", import.meta.url), "utf8"));
  const result = await auditRepositoryPrivacy(root, reviewed);
  const hits = Object.entries(result.counts).filter(([, n]) => n > 0);
  if (hits.length) {
    console.error("Privacy scan found unreviewed private identifiers: " + hits.map(([k, n]) => k + " " + n).join(", ") + ". No package was written.");
    process.exit(1);
  }
  console.error("Privacy scan passed: " + result.scanned + " staged files.");
} catch (error) {
  console.error("Privacy scan could not complete: " + (error instanceof Error ? error.message : "unknown error") + ". No package was written.");
  process.exit(1);
}
