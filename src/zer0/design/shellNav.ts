/**
 * zeroOS shell navigation model (RB3 B1, A 19:50). Framework-free and import-free so the phone bundle (allow-listed in
 * scripts/build-personal.mjs) and the Mac React shell can share it. Visuals live in ./shell.css.
 *
 * Who sees what follows ROLES-ACCESS-MATRIX: a User gets Chat (with History & Search) and Projects; a Super also gets
 * Users & Access, System status (telemetry) and Settings. Rows a person may not use are not rendered at all (no
 * disabled teasers, no "coming later" rows). X review L-7: 'Sessions & security' and 'Remote access'
 * were dropped from "This Mac" on the phone. The role is decided by the server: here it is only `super` when the
 * verified /context carries the management projection.
 */
export type ShellRole = 'user' | 'super';
export type ShellPlace = 'chat' | 'history' | 'projects' | 'users' | 'telemetry' | 'settings';
export interface ShellNavItem { readonly place: ShellPlace; readonly label: string; readonly group: 'work' | 'admin'; readonly roles: readonly ShellRole[] }
const BOTH: readonly ShellRole[] = Object.freeze(['user', 'super']), SUPER: readonly ShellRole[] = Object.freeze(['super']);
/** Labels match the Mac zeroOS sidebar wording. Order is the drawer/sidebar order. */
export const SHELL_NAV: readonly ShellNavItem[] = Object.freeze(([
 { place: 'chat', label: 'Chat', group: 'work', roles: BOTH },
 { place: 'history', label: 'History & Search', group: 'work', roles: BOTH },
 { place: 'projects', label: 'Projects', group: 'work', roles: BOTH },
 { place: 'users', label: 'Users & Access', group: 'admin', roles: SUPER },
 { place: 'telemetry', label: 'System status', group: 'admin', roles: SUPER },
 { place: 'settings', label: 'Settings', group: 'admin', roles: SUPER },
] as ShellNavItem[]).map(item => Object.freeze(item)));
export const SHELL_GROUP_LABELS: Readonly<Record<ShellNavItem['group'], string>> = Object.freeze({ work: 'Workspace', admin: 'This Mac' });
/** The rows `role` may use, in order. Unknown roles get the User set (the closed default). */
export function navFor(role: ShellRole): readonly ShellNavItem[] {
 const r: ShellRole = role === 'super' ? 'super' : 'user';
 return SHELL_NAV.filter(item => item.roles.includes(r));
}
export function mayUse(role: ShellRole, place: ShellPlace): boolean { return navFor(role).some(item => item.place === place); }
/** Same breakpoint as --zs-wide in ./shell.css: at or above it the sidebar is a fixed column, below it a drawer. */
export const SHELL_WIDE_QUERY = '(min-width: 768px)';
