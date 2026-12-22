const TOOL_TIERS = new Map<string, BuildToolTier>([
  ['coding.project.search', 'approved-reads'],
  ['coding.draft.list', 'approved-reads'],
  ['coding.draft.read', 'approved-reads'],
  ['coding.draft.status', 'approved-reads'],
  ['coding.draft.diff', 'approved-reads'],
  ['coding.draft.create', 'isolated-edits'],
  ['coding.draft.write', 'isolated-edits'],
  ['coding.draft.edit', 'isolated-edits'],
  ['coding.draft.run-check', 'sealed-checks'],
]);

type BuildToolTier = 'approved-reads' | 'isolated-edits' | 'sealed-checks';

/** Policy can narrow a registered capability. It cannot create an executor or a grant. */
export function decideBuildTool(capability: string, folderApproved: boolean, tier: BuildToolTier): 'allow' | 'ask' | 'deny' {
  const registeredTier = TOOL_TIERS.get(capability);
  if (!registeredTier || registeredTier !== tier) return 'deny';
  return folderApproved ? 'allow' : 'ask';
}

export function decideBuildReadTool(capability: string, folderApproved: boolean) {
  return decideBuildTool(capability, folderApproved, 'approved-reads');
}
