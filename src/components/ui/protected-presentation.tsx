import {createContext} from 'react';
/** Presentation-only custody. Context crosses React portals; recovery UI outside this provider stays usable. */
export const ProtectedPresentation = createContext(false);
