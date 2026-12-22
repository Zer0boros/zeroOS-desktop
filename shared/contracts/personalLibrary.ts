/** The Personal Library transfers opaque documents. The server generates every document ID. */
export const LIBRARY_LIMITS = Object.freeze({ documentBytes: 512 * 1024, documents: 32, totalBytes: 8 * 1024 * 1024 });
export type PersonalDocumentInfo = { id: string; name: string; sizeBytes: number; canDelete?:true };

export function isPersonalDocumentId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

export function isPersonalDocumentName(name: unknown): name is string {
  return typeof name === 'string' && !!name.trim() && name !== '.' && name !== '..' &&
    new TextEncoder().encode(name).byteLength <= 255 && !/[\\/\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
}
