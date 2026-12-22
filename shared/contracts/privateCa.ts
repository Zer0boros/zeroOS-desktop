/** 205 S8-e (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §9.3, D6; Owner L252): "Save certificate".
 *  Host-local Mac admin GET only. It returns the public root certificate of zeroOS's own private CA (Caddy's
 *  <workspace>/private-ca/pki/authorities/local/root.crt) and its SHA-256 fingerprint; never root.key. */
export const PRIVATE_CA_CERTIFICATE_ENDPOINT='/identity/private-ca-certificate';
/** certificate: the exact root.crt text (PEM). sha256: the certificate's SHA-256 fingerprint (of its DER bytes), AA:BB:… form. */
export type PrivateCaCertificate={certificate:string;sha256:string};
/** The file name the browser saves (Windows opens .crt files in its certificate installer). */
export const PRIVATE_CA_FILE_NAME='zeroOS-certificate.crt';
/** Implementer decision (no gate string): the refusal line; Caddy makes root.crt the first time zeroOS runs after Set up. */
export const PRIVATE_CA_UNAVAILABLE="zeroOS couldn't read its certificate. It is made the first time zeroOS runs after Set up. Turn zeroOS on, then press Save certificate again. Nothing was changed.";
