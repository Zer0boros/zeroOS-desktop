import { userInfo } from 'node:os';
import type { IdentityTicket } from './identity.js';
import type { RequiredRootBinding } from './identitySelection.js';
import { importedSkillsConfigurationGuard } from './importedSkillsAdmission.js';
import { TRUSTED_UI_ORIGIN } from './requestGuard.js';

/** A verified, check-only capability for the two local Settings routes. */
export function modelLibraryAdminAdmission(origin: string | undefined, ticket?: IdentityTicket,
  binding?: RequiredRootBinding | null) {
  const session = ticket?.session;
  if (origin !== TRUSTED_UI_ORIGIN || !ticket || !binding || binding.selection.scope !== 'production'
      || session?.context !== 'admin' || session.audience !== 'host-local' || session.hostCeiling !== 'admin') {
    return undefined;
  }
  const checkConfiguration = importedSkillsConfigurationGuard(binding);
  return {
    sessionId: session.id,
    check: () => {
      if (!ticket.valid()) throw new Error('Model settings access ended.');
      binding.configurationDirectory(userInfo().homedir);
      checkConfiguration();
    },
  };
}
