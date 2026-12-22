export type LegacyCategory = 'active' | 'pending' | 'manual' | 'unsafe';
export type BioVaultLegacyInventory = {
  canonical: 'available' | 'unavailable' | 'absent';
  items: Array<{ name: string; bytes: number | null; category: LegacyCategory; reason: string; deletionAvailable: false }>;
};
