/**
 * PRODUCT-05D (Helper2): access and connection views for the Personal phone layout.
 *
 * Pure module: no network, no storage, no globals. It never guesses why a request failed. personalClient clears the
 * session on any refusal, so the page cannot tell an expired session, an unreachable Mac and a stopped zeroOS
 * apart. The stopped screen therefore renders only from an authoritative PowerObservation; no such source exists
 * yet, so in practice a failure shows "Can't reach zeroOS" (content hidden), never "stopped".
 */
import { SESSION_POLICY_COPY, type PowerObservation, type ViewDocument, type ViewElement } from './capabilityView';

/** Approved stopped copy (05D brief). Verbatim; do not edit. */
export const STOPPED_TITLE = 'zeroOS has been stopped.';
export const STOPPED_BODY = "Previously saved chats remain available. An unfinished reply or unsent draft may not have been saved. Please contact the admin if you have questions. You can use zeroOS again once it's started.";

export const UNREACHABLE_TITLE = 'Can’t reach zeroOS';
export const UNREACHABLE_BODY = 'Content is hidden while zeroOS can’t confirm this session. Try again when this phone can reach this Mac.';

export const REMOTE_ACCESS_COPY = 'This phone uses a private connection to this Mac. New devices are added from the Users & Access page on this Mac.';
export { SESSION_POLICY_COPY };

/** Sign-in line: only what the page itself knows (the signed-in content is showing or not). */
export function signInLine(signedIn: boolean): string {
 return signedIn ? 'zeroOS: signed in' : 'zeroOS: not signed in';
}
/** Connection line: "connected" is claimed only after a verified reply has arrived. */
export function connectionLine(replyConfirmed: boolean): string {
 return replyConfirmed ? 'Connected to this Mac' : 'Connection not confirmed yet';
}

/** True only for an authoritative "stopped" observation. Anything else (null, non-authoritative, other state) is false. */
export function isAuthoritativelyStopped(observation: PowerObservation | null | undefined): boolean {
 return !!observation && observation.authoritative === true && observation.state === 'stopped';
}

const make = (doc: ViewDocument, tag: string, className: string, text?: string) => {
 const node = doc.createElement(tag); node.className = className; if (text !== undefined) node.textContent = text; return node;
};

/**
 * Render the stopped screen into `root` only from an authoritative stopped observation. Otherwise `root` is emptied and
 * hidden, and false is returned. The copy is the approved text, verbatim.
 */
export function renderStopped(doc: ViewDocument, root: ViewElement, observation: PowerObservation | null | undefined): boolean {
 if (!isAuthoritativelyStopped(observation)) { root.replaceChildren(); root.hidden = true; return false; }
 root.className = 'stopped-screen';
 root.setAttribute('role', 'status');
 root.replaceChildren(make(doc, 'h2', 'stopped-title', STOPPED_TITLE), make(doc, 'p', 'stopped-body', STOPPED_BODY));
 root.hidden = false;
 return true;
}

/** Render (or clear) the "Can't reach zeroOS" panel. */
export function renderUnreachable(doc: ViewDocument, root: ViewElement, unreachable: boolean): boolean {
 if (!unreachable) { root.replaceChildren(); root.hidden = true; return false; }
 root.className = 'hidden-content';
 root.setAttribute('role', 'status');
 root.replaceChildren(make(doc, 'h2', 'hidden-content-title', UNREACHABLE_TITLE), make(doc, 'p', 'hidden-content-body', UNREACHABLE_BODY));
 root.hidden = false;
 return true;
}

/** Sessions & security text: the real server policy (30 min idle / 12 h absolute), not the mockup's 1 h / 24 h. */
export function renderSessionPolicy(doc: ViewDocument, root: ViewElement): void {
 root.replaceChildren(make(doc, 'p', 'session-policy', SESSION_POLICY_COPY), make(doc, 'p', 'session-signout', 'Sign out from the menu when you are done on this phone.'));
}

/** Remote access: static text only. No add-device control on the phone. */
export function renderRemoteAccess(doc: ViewDocument, root: ViewElement): void {
 root.replaceChildren(make(doc, 'p', 'remote-access', REMOTE_ACCESS_COPY));
}
