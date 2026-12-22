const NATIVE_CONTROL_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION", "BUTTON", "A", "SUMMARY", "DETAILS"]);
const NATIVE_CONTROL_ROLES = new Set(["textbox", "combobox", "menuitem", "switch", "slider"]);

function targetElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  const node = target as Node;
  return node.nodeType === 1 ? node as Element : node.parentElement;
}

function isNativeControl(target: EventTarget | null, transcript: HTMLElement): boolean {
  for (let element = targetElement(target); element && element !== transcript; element = element.parentElement) {
    if ((element as HTMLElement).isContentEditable || NATIVE_CONTROL_TAGS.has(element.tagName)
      || NATIVE_CONTROL_ROLES.has(element.getAttribute("role") ?? "")) return true;
  }
  return false;
}

export function shouldFocusTranscript(target: EventTarget | null, transcript: HTMLElement): boolean {
  return Boolean(target && transcript.contains(target as Node) && !isNativeControl(target, transcript));
}

export function selectTranscriptMessages(
  event: KeyboardEvent,
  transcript: HTMLElement,
  selection: Selection | null,
  createRange: () => Range,
  prepareSelection: () => void = () => {},
): boolean {
  if (event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== "a"
    || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey
    || !shouldFocusTranscript(event.target, transcript) || !selection) return false;

  prepareSelection();
  const contents = Array.from(transcript.querySelectorAll<HTMLElement>("[data-transcript-message-content]"))
    .filter(node => Boolean(node.textContent?.trim()));
  if (contents.length === 0) {
    selection.removeAllRanges();
    event.preventDefault();
    return true;
  }

  const range = createRange();
  range.setStartBefore(contents[0]);
  range.setEndAfter(contents[contents.length - 1]);
  selection.removeAllRanges();
  selection.addRange(range);
  event.preventDefault();
  return true;
}
