/** Users & Access on this Mac (RB3, mockup A-v2): People, Requests, Invites and Activity in one board.
 *  The old Access rules table, Recovery tab, own-devices panel and shared DOM board are gone (RB3-PLAN C3). */
import {UsersAccessBoard} from './UsersAccessBoard';
import {MacAccessHoldReview} from './HoldReview';

export type LocalSessionStatus = "checking" | "authenticated" | "unavailable";
/** `localSession` is accepted for existing callers; the board reads its own server view. */
export function UsersAccessWorkspace(_props:{localSession?:LocalSessionStatus}={}){return <><MacAccessHoldReview/><UsersAccessBoard/></>;}
