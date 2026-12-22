/** Source-only P3 HTTP contract. The constructor-selected handler is not production-wired.
 * All objects are closed at decoding. Bytes/crypto are fixed in deviceKey.vectors.json;
 * this file declares shapes, not another validator or authority owner. */
export type P3BootstrapProof={v:1;serverId:string;browserKey:string;at:number;nonce:string;body:string;signature:string};
export type P3AuthRequestByPath={
 '/enroll/begin':{kind:'device-key';invitation:string;browserKey:string};
 '/enroll/finish':{kind:'device-key';id:string;publicKey:string;signature:string};
 '/login/begin':{kind:'device-key';credentialId:string};
 '/login/finish':{kind:'device-key';id:string;signature:string};
};
export type P3AuthDataByPath={
 '/enroll/begin':{id:string;challenge:string;credentialId:string;expiresAt:number;serverId:string};
 '/enroll/finish':{credentialId:string;readBack:string;compareCode:string;expiresAt:number};
 '/login/begin':{id:string;challenge:string;nonce:string;expiresAt:number;serverId:string};
 '/login/finish':{sessionId:string;expiresAt:number};
};
export type P3AuthReply<Path extends keyof P3AuthDataByPath>={ok:true;data:P3AuthDataByPath[Path]};
/** checkedAt deliberately retains the existing status endpoint's ISO8601 string. */
export type P3EnrollmentReply={ok:true;data:{status:'pending'|'declined'|'expired';checkedAt:string}|{status:'approved';checkedAt:string;credentialId:string}};
export type P3ContextServer=Readonly<{serverId:string;origin:string;caPins:Readonly<{current:string}>}>;
export type P3GenericRefusal={ok:false;error:{message:'Personal request unavailable.'}};
export type P3IdentityRefusal={ok:false;code:'ZEROOS-IDENTITY-001'|'ZEROOS-IDENTITY-005';error:{message:string}};
export type P3EnrollmentRefusal={ok:false;code:'ZEROOS-ENROLL-401'|'ZEROOS-ENROLL-401-CLOCK'|'ZEROOS-ENROLL-404'|'ZEROOS-ENROLL-429'|'ZEROOS-ENROLL-503';error:{message:string}};
/** Shared content/feature/business replies retain their existing contracts. No typed key-deletion error is emitted. */
export const P3_HTTP=Object.freeze({bootstrapHeader:'x-zeroos-bootstrap',cookie:'__Host-zeroos_personal',authBodyBytes:8192,bootstrapHeaderChars:2048,requestProofHeaderChars:1200,enrollmentHeaderChars:4096});
