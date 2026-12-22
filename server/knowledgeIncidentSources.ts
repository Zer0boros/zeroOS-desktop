// Only the canonical incident index may extend the explicit Project Knowledge roots.
// This parses its two tables, never links in admitted incident bodies.
export function incidentProjectKnowledgePaths(index: string): string[] {
  if (!/^# zeroOS Incident Register\s*$/m.test(index) && !/^## (Ongoing|Fixed)\s*$/m.test(index)) return [];
  const result: string[] = [];
  const ids = new Set<string>();
  const sections = new Set<string>();
  let section: "ongoing" | "fixed" | undefined;
  let fenced = false;
  const invalid = () => new Error("Project Knowledge incident index contains a malformed or unsafe required link.");
  for (const line of index.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (/^## /.test(line)) {
      section = line === "## Ongoing" ? "ongoing" : line === "## Fixed" ? "fixed" : undefined;
      if (section) {
        if (sections.has(section)) throw invalid();
        sections.add(section);
      }
      continue;
    }
    if (section && line.trim().startsWith("|")) {
      const cells = line.trim().split("|").slice(1, -1).map((cell) => cell.trim());
      if (cells[0] === "ID" || cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
      const id = cells[0];
      if (!line.trim().endsWith("|") || cells.length !== (section === "ongoing" ? 4 : 5)
        || !/^[A-Z]-?\d{2}$/.test(id) || ids.has(id)) throw invalid();
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(cells.at(-1)!);
      const target = `incidents/${section}/${id}.md`;
      if (!link || link[1].trim() !== id || link[2] !== target) throw invalid();
      ids.add(id);
      result.push(`docs/${target}`);
    } else if (/legacy/i.test(line) && /\[/.test(line)) {
      // The index's explicit legacy-history link is the sole non-table expansion.
      const links = [...line.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)]
        .filter((match) => /legacy/i.test(match[1]) || /legacy/i.test(match[2]));
      if (links.length !== 1) throw invalid();
      for (const link of links) {
        if (link[2] !== "incidents/legacy.md" || result.includes("docs/incidents/legacy.md")) throw invalid();
        result.push("docs/incidents/legacy.md");
      }
    } else if (section && /\]\(|^\s*\|/.test(line)) {
      throw invalid();
    }
  }
  // Legacy monolithic documents retain their old source behavior.
  if ((sections.size || /^# zeroOS Incident Register\s*$/m.test(index)) && sections.size !== 2) throw invalid();
  return result;
}
