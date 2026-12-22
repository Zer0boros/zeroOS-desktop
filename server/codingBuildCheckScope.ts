/** Names of the root inputs used by the closed TypeScript/React recipes. */
export const typeScriptCheckFiles = ['package.json', 'package-lock.json', 'tsconfig.json', 'test.test.mjs'] as const;

export function editedCheckInputs(paths: readonly string[]): string[] {
  // The qualified default macOS filesystem can resolve a case variant of the same root file.
  const inputs = new Set<string>(typeScriptCheckFiles);
  return [...new Set(paths.filter(path => inputs.has(path.toLowerCase())))].sort();
}

export function changedCheckInputsNote(paths: readonly string[]): string {
  return paths.length ? `This draft changes check inputs (${paths.join(', ')}). These results depend on the edited inputs.` : '';
}

export function describeCheckScope<T extends {label:string;detail:string}>(row:T, note:string):T {
  if (!note || !['TypeScript', 'TypeScript unavailable', 'React tests', 'React tests unavailable'].includes(row.label) ||
      row.detail.endsWith(note)) return row;
  return {...row, detail: row.detail + ' ' + note};
}
