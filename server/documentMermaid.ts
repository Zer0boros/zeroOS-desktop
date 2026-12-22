/** The document renderer imports an inert, linear flowchart subset. It never evaluates Mermaid directives or callbacks. */
export function mermaidFlowSteps(value: unknown): Array<{ label: string }> {
  if (typeof value !== 'string' || value.length > 1500) throw new Error('Unsupported Mermaid flowchart.');
  const [header, ...edges] = value.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!/^(?:flowchart|graph) (?:TD|TB|LR)$/.test(header) || edges.length < 1 || edges.length > 5)
    throw new Error('Use a Mermaid flowchart with two to six connected steps.');
  const node = '([a-zA-Z][a-zA-Z0-9_]{0,23})(?:\\["?([^<>\\[\\]`";\\x00-\\x1f]{1,60})"?\\])?';
  const link = new RegExp(`^${node}\\s*-->\\s*${node}$`);
  const labels = new Map<string, string>();
  const steps: string[] = [];
  for (const line of edges) {
    const match = link.exec(line);
    if (!match || match[1] === match[3] || (steps.length && steps.at(-1) !== match[1]) || steps.includes(match[3])) throw new Error('Use a single linear Mermaid flowchart.');
    if (match[2]) labels.set(match[1], match[2].trim());
    if (match[4]) labels.set(match[3], match[4].trim());
    if (!steps.length) steps.push(match[1]);
    steps.push(match[3]);
  }
  return steps.map(id => ({ label: labels.get(id) || id }));
}
