/** Ordinary settings and telemetry require a current management proof for listing users. */
import {authorizePersonalManagement} from './permissions.js';
import type {IdentityTicket} from './identity.js';

export type SuperGate = (ticket: IdentityTicket) => boolean;
export const rb3SuperGate: SuperGate = (ticket) => {
  try { return authorizePersonalManagement(ticket, 'users.list').allowed === true; } catch { return false; }
};
