export const PERSONAL_BIOVAULT_LIMITS = Object.freeze({measurements:512, quantity:1000, storeBytes:1024*1024});
export type PersonalBioMeasurement = {id:string;kg:number;date:string;time?:string;createdAt:number};
export type PersonalBioVaultView = {revision:number;heightCm:number|null;weightKg:number|null;measurements:PersonalBioMeasurement[]};
export type PersonalBioVaultProfile = {expectedRevision:number;heightCm:number|null};
export type PersonalBioVaultMeasurement = {expectedRevision:number;kg:number;date:string;time?:string};
