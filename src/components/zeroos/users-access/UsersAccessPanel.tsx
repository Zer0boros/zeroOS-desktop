import type {ManagementContext,PersonalUsersAccessApi} from '../../../../shared/contracts/personalManagement';
import {mountPersonalUsersAccess,type UsersAccessExtras} from '@/lib/zeroos/personalUsersAccessView';
import { useEffect, useRef } from "react";

/** The shared People board; transport must be the verified client. Server PE still owns every action. rb1b: the unreachable local panel was removed. */
/** `invite`: the verified /context `capabilities.invite` (Owner ruling 6); only exactly true shows Invite. */
export function UsersAccessPanel(props:{management?:{context:ManagementContext;api:PersonalUsersAccessApi;origin:string;extras?:UsersAccessExtras};invite?:boolean}){
 return props.management?<PersonalManagementPanel {...props.management} invite={props.invite===true}/>:null;
}
/** Connection05 (X L-1): management requires the selected, verified origin; there is no Legacy fallback. */
export function selectedManagementOrigin(origin:unknown):string|null{if(typeof origin!=='string')return null;try{const u=new URL(origin);return u.protocol==='https:'&&u.origin===origin?origin:null;}catch{return null;}}
function PersonalManagementPanel({context,api,origin,extras,invite}:{context:ManagementContext;api:PersonalUsersAccessApi;origin:string;extras?:UsersAccessExtras;invite?:boolean}){
 const selected=selectedManagementOrigin(origin);const root=useRef<HTMLDivElement>(null);useEffect(()=>{if(!root.current||!selected)return;const view=mountPersonalUsersAccess(root.current,api,undefined,undefined,selected,extras);view.setContext(context,invite===true);return ()=>view.destroy();},[context,api,selected,extras,invite]);
 if(!selected)return <p role="status" className="personal-users-access">People management is unavailable without the selected connection.</p>;
 return <div ref={root} className="personal-users-access"/>;
}
