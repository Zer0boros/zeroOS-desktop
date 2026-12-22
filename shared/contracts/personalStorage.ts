/** Per-person decoded payload byte policy used by Mac administration and both Personal stores. */
export const PERSONAL_STORAGE_DEFAULT_MB = 200;
export const PERSONAL_STORAGE_MIN_MB = 5;
export const PERSONAL_STORAGE_MAX_MB = 2000;
export const PERSONAL_STORAGE_MB_BYTES = 1_000_000;
export type PersonalStorageLimitMb = number | null;
export type PersonalStorageUsage = Readonly<{usedBytes:number;limitBytes:number|null}>;

export function isPersonalStorageLimitMb(value:unknown):value is PersonalStorageLimitMb {
  return value===null||typeof value==='number'&&Number.isInteger(value)&&value>=PERSONAL_STORAGE_MIN_MB&&value<=PERSONAL_STORAGE_MAX_MB;
}

export function personalStorageLimitBytes(limit:PersonalStorageLimitMb|undefined):number|null {
  return limit===null?null:(limit??PERSONAL_STORAGE_DEFAULT_MB)*PERSONAL_STORAGE_MB_BYTES;
}
