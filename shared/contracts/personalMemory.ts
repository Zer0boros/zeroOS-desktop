export const PERSONAL_MEMORY_LIMITS = Object.freeze({ notes: 256, title: 240, body: 20_000, storeBytes: 1024 * 1024 });
export type PersonalMemoryNote = {
  id: string; title: string; body: string; status: 'active' | 'archived'; createdAt: number; updatedAt: number;
};
export type PersonalMemoryView = { revision: number; memories: PersonalMemoryNote[] };
export type PersonalMemoryChange = { revision: number; memory: PersonalMemoryNote };
export type PersonalMemoryCreate = { title: string; body: string; expectedRevision: number };
export type PersonalMemoryUpdate = PersonalMemoryCreate & { id: string };
export type PersonalMemoryArchive = { id: string; expectedRevision: number };
