/** Source-only registered text profile. IDs are issued by Identity, never display names or paths. */
export type RegisteredPrincipal = `person_${string}`;
export type ContentPrincipal = 'studio'|RegisteredPrincipal;
export const REGISTERED_PROFILE = 'personal-text-projects-v1' as const;
export const REGISTERED_LIMITS = Object.freeze({identityBytes:8*1024*1024,descriptorBytes:1024*1024,accounts:16384,pageSize:64});
export function isRegisteredPrincipal(value:unknown):value is RegisteredPrincipal{return typeof value==='string'&&/^person_[a-f0-9]{32}$/.test(value);}
export function isPersonalPrincipal(value:unknown):value is RegisteredPrincipal{return isRegisteredPrincipal(value);}
export function isPartitionId(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);}
