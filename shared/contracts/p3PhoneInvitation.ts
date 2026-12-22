/** Mac host producer only. Phone consumes the unchanged sealed ZOI1 package. */
import type {RegisteredPrincipal} from './registeredPrincipals.js';
export const P3_PHONE_INVITATION_ENDPOINT='/identity/p3-invitation';
export type P3PhoneInvitationRequest=Readonly<{targetId:RegisteredPrincipal;accountRevision:number;remoteRevision:number;configurationSha256:string;recordSha256:string;authKey:string;keyUntil:number}>;
/** 205 S8-c: Add iPhone with a saved invite client. No key: the server mints it; providerFingerprint names the client in use. */
export type P3PhoneInvitationMintRequest=Readonly<{targetId:RegisteredPrincipal;accountRevision:number;remoteRevision:number;configurationSha256:string;recordSha256:string;providerFingerprint:string}>;
export type P3PhoneInvitationResult={status:'not-created'|'unknown'|'prepared-but-undelivered'}|{status:'prepared';targetId:RegisteredPrincipal;invitation:{id:string;text:string;passphrase:string;expiresAt:number;keyUntil:number}};
