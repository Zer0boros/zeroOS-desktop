/** Owner t519u (2026-10-30): Users & Access on this Mac (admin only). One session unlock covers every change
 *  Sensitive grants and permanent user deletion require fresh local authentication; blocking needs none. */
import type {PromptFilterView} from './promptFilterFeedback.js';
import type {PersonalStorageLimitMb} from './personalStorage.js';
import type {ManagedPerson,FeatureKey} from './personalManagement.js';
export const HOST_USERS_ACCESS_ENDPOINT='/identity/users-access';
export type HostSuperDevice={id:string;state:'pending'|'active'|'revoked';status:'pending'|'active'|'revoked'|'expired'|'cancelled';signedIn:boolean;readBack:string;expiresAt:number};
export type HostUsersAccessView={version:1;badResponseVersion?:1;serverNow:number;reviewMs:number;revision:number;origin:string;
 owner:{promptFilter?:PromptFilterView;blocked:boolean;revision:number;credentials:HostSuperDevice[];invitations:{id:string;state:'prepared'|'spent'|'revoked';expiresAt:number}[]};
 people:(ManagedPerson & {storageLimitMb?:PersonalStorageLimitMb;promptFilter?:PromptFilterView})[]};
export type HostUsersAccessAction=
 |{action:'invite';displayName:string}
 |{action:'invite';targetId:string;accountRevision:number;remoteRevision:number}
 |{action:'cancel';targetId:string;accountRevision:number;remoteRevision:number;invitationId:string}
 |{action:'approve';targetId:string;accountRevision:number;remoteRevision:number;credentialId:string;readBack:string}
 |{action:'decline';targetId:string;accountRevision:number;remoteRevision:number;credentialId:string}
 |{action:'block'|'revoke-sessions';targetId:string;accountRevision:number;remoteRevision:number}
 |{action:'delete-user';targetId:string;accountRevision:number;remoteRevision:number}
 // RB3 L3: sign out ONE approved device (its credential is revoked); covered by the session unlock. Device ids: Helper2's GET /identity/users-access/devices.
 |{action:'revoke-device';targetId:string;accountRevision:number;remoteRevision:number;credentialId:string}
 |{action:'unblock';targetId:string}
 // RB3 L3. set-super ON, set-power ON and set-invite ON need a fresh native authentication (server-enforced); OFF is covered by the session unlock.
 // rb3-r4 (Owner ruling 6): set-invite = the person's "Can invite" switch; ON only for an active Super ('<id>: allow invite', fresh);
 // OFF '<id>: disallow invite' (session unlock). Turning Super off, or blocking the person, clears it.
 |{action:'set-super';targetId:string;accountRevision:number;remoteRevision:number;rolesRevision:number;super:boolean}
 |{action:'set-power';targetId:string;accountRevision:number;remoteRevision:number;rolesRevision:number;canPower:boolean}
 |{action:'set-invite';targetId:string;accountRevision:number;remoteRevision:number;rolesRevision:number;canInvite:boolean}
 |{action:'set-prompt-filter';targetId:string;accountRevision:number;filterRevision:number;on:boolean}
 |{action:'set-storage-limit';targetId:string;accountRevision:number;remoteRevision:number;rolesRevision:number;storageLimitMb:PersonalStorageLimitMb}
 |{action:'set-feature';targetId:string;accountRevision:number;remoteRevision:number;rolesRevision:number;feature:FeatureKey;on:boolean}
 |{action:'disconnect-all'};
export type HostUsersAccessOutcome={status:'confirmed';targetId?:string;invitation?:{id:string;secret:string;code?:string;expiresAt:number}};
