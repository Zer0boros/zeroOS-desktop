import { personalImageEligibility, personalImageEngineState, personalImageAIRuntime, OptionalModelCapacityError } from './mlxRuntime.js';
import { PersonalRuntimeUnavailableError } from '../shared/contracts/personalReply.js';
import { beginAIRequest, canAcceptAIRequests, endAIRequest } from './supervisor.js';
import { PersonalImagineUnavailableError, PersonalImagineCapacityError, type PersonalImageEngine } from './personalImagine.js';

/** Host composition only. Cold image requests reuse the runtime's optional-load owner. */
export const residentPersonalImageEngine: PersonalImageEngine = {
  ready() {
    return canAcceptAIRequests() && personalImageEligibility();
  },
  state() { return canAcceptAIRequests() ? personalImageEngineState() : 'idle'; },
  async generate(prompt, signal, check) {
    signal.throwIfAborted();
    check();
    if (!beginAIRequest('Personal image')) throw new PersonalImagineUnavailableError("Image generation isn't working. Contact your Admin.");
    try {
      return await personalImageAIRuntime(prompt, signal, check);
    } catch (error) {
      signal.throwIfAborted();
      check();
      if (error instanceof PersonalRuntimeUnavailableError) throw error;
      if (error instanceof OptionalModelCapacityError) throw new PersonalImagineCapacityError();
      throw new PersonalImagineUnavailableError("Image generation isn't working. Contact your Admin.");
    } finally {
      endAIRequest();
    }
  },
};
