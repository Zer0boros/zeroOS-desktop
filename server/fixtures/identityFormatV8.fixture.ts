/** Historical format refusal frontier, grounded in server/identityFormat.ts at a7eab7c. */
const IDENTITY_FORMAT_VERSION = 8 as const;
const IDENTITY_FORMAT_NEWER = 'identity-format-newer';
class IdentityFormatNewer extends Error {
  constructor(readonly observed: number) { super(IDENTITY_FORMAT_NEWER); }
}
export function assertIdentityFormatSupported(value: unknown) {
  const version = (value as {schemaVersion?: unknown} | null)?.schemaVersion;
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > IDENTITY_FORMAT_VERSION) throw new IdentityFormatNewer(version);
}
