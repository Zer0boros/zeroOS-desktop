type Library = Pick<typeof import('./modelLibrary.js'),
  'getSelectedMediaModels'|'captureMediaRequest'|'resolveMediaSelection'|'refreshMediaAvailability'>;
let library: Library | undefined;

/** The API composition root supplies the same library used by the Models route. */
export function bindMediaModelLibrary(selected: Library) {
  if (library) throw Error('The active model library was already configured.');
  library = selected;
}

export function captureMediaRequest(role: 'vision'|'image') {
  return library?.captureMediaRequest(role);
}

export function getSelectedMediaModels(): ReturnType<Library['getSelectedMediaModels']> {
  return library?.getSelectedMediaModels() ?? {};
}

export function refreshMediaAvailability(): ReturnType<Library['refreshMediaAvailability']> {
  return library?.refreshMediaAvailability() ?? Promise.resolve({});
}

export async function resolveMediaSelection(role: 'vision'|'image') {
  if (!library) throw Error('Media model settings are unavailable.');
  return library.resolveMediaSelection(role);
}
