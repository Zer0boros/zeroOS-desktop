import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const componentRoot = path.join(process.cwd(), "src/components/zeroos");
const moduleRoot = path.join(componentRoot, "biovault");

test("BioVault keeps its public entrypoint and tab composition stable", async () => {
  const entry = await fs.readFile(path.join(componentRoot, "BioVault.tsx"), "utf8");
  assert.match(entry, /export \{ BioVaultView \} from "\.\/biovault\/BioVaultView"/);

  const expectedModules = [
    "BioVaultView.tsx",
    "Body.tsx",
    "BodyTab.tsx",
    "ChangeDetail.tsx",
    "Documents.tsx",
    "Health.tsx",
    "Labs.tsx",
    "Medications.tsx",
    "RecentChanges.tsx",
    "Timeline.tsx",
    "Trends.tsx",
    "shared.tsx",
    "types.ts",
  ];
  for (const file of expectedModules) {
    await fs.access(path.join(moduleRoot, file));
  }

  const view = await fs.readFile(path.join(moduleRoot, "BioVaultView.tsx"), "utf8");
  for (const tab of ["timeline", "changes", "health", "body", "labs", "meds", "files", "trends"]) {
    assert.match(view, new RegExp(`tab === "${tab}"`));
  }
  for (const invariant of ["authoritativeWeight", "recentTimelineChanges", "durable.importAppleHealth"]) {
    assert.match(view, new RegExp(invariant.replace(/[.]/gu, "\\.")));
  }
  const timeline = await fs.readFile(path.join(moduleRoot, "Timeline.tsx"), "utf8");
  assert.match(timeline, /formatWhen/);
  assert.match(timeline, /sourceLabel/);
  const documents = await fs.readFile(path.join(moduleRoot, "Documents.tsx"), "utf8");
  assert.match(documents, /documentUrl/);
});
