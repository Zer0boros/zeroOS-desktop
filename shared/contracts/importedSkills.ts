export type ImportedSkillRow = { id: string; name: string; enabled: boolean };
export type ImportedSkillPreview = { token: string; sha256: string; name: string; text: string; entries: string[] };
export type ImportedSkillAction =
  | { action: 'preview' }
  | { action: 'activate'; token: string; sha256: string }
  | { action: 'discard-preview'; token: string }
  | { action: 'set-enabled'; id: string; enabled: boolean }
  | { action: 'remove'; id: string };
export type ImportedSkillView = { skills: ImportedSkillRow[]; preview?: ImportedSkillPreview };
