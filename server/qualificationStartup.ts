// Entry-only validation, before importing owners. Offline read-only qualification
// tools retain their existing synthetic HOME and explicit staged-root contract.
import { selectQualification } from './qualification.js';
export const qualification = selectQualification();

import {selectRequiredIdentity} from './identitySelection.js';
export const requiredIdentity=selectRequiredIdentity();
