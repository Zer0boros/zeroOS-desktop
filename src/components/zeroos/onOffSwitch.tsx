/** The app's on/off switch: the per-person Imagine, BioVault, Super (and other) switches on Users & Access, and Network's
 *  Advanced control (t2062u). Moved here unchanged from UsersAccessBoard. Its look (.ua-switch in usersAccess.css) applies
 *  inside [data-users-access] or a .zero-on-off scope. A plain function (not a component) so the tree can be inspected without a DOM. */
export function sw(on:boolean,label:string,onClick:()=>void,disabled:boolean,cls=''){return <button type="button" className={`ua-switch ${cls}`} role="switch" aria-checked={on} aria-label={label} onClick={onClick} disabled={disabled}/>;}
