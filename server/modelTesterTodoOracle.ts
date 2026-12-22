/** A small, deterministic DOM surface for common standalone vanilla-JavaScript to-do pages.
 * It checks interactions without launching a browser or granting the app additional authority.
 */
export const TODO_DOM = String.raw`
class FixtureEvent {
  constructor(type, options = {}) { this.type = type; Object.assign(this, options); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}
class FixtureElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.value = '';
    this.checked = false;
    this.text = '';
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force = !this.classList.contains(name)) => {
        if (force) this.classList.add(name); else this.classList.remove(name);
        return force;
      },
    };
  }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get name() { return this.getAttribute('name') ?? ''; }
  set name(value) { this.setAttribute('name', value); }
  get type() { return this.getAttribute('type') ?? ''; }
  set type(value) { this.setAttribute('type', value); }
  get firstChild() { return this.children[0] ?? null; }
  get parentElement() { return this.parentNode ?? null; }
  get childNodes() { return this.children; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  get innerText() { return this.textContent; }
  set innerText(value) { this.textContent = value; }
  set innerHTML(value) { this.replaceChildren(); fixtureParse(String(value), this); }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
    if (name === 'checked') this.checked = true;
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  matches(selector) {
    if (!selector) return false;
    const tag = selector.match(/^\w+/);
    const id = selector.match(/#([\w-]+)/);
    const classNames = [...selector.matchAll(/\.([\w-]+)/g)];
    return (!tag || this.tagName.toLowerCase() === tag[0]) && (!id || this.id === id[1])
      && classNames.every(match => this.classList.contains(match[1]))
      && [...selector.matchAll(/\[([\w-]+)(?:\s*=\s*["']?([\w-]+)["']?)?\]/g)].every(([, key, value]) =>
        value === undefined ? this.getAttribute(key) !== null : this.getAttribute(key) === value);
  }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  querySelectorAll(selectors) {
    const choices = selectors.split(',').map(selector => selector.trim().split(/\s+/));
    function match(element, parts) {
      if (!element.matches(parts.at(-1))) return false;
      return parts.length === 1 || !!element.parentNode?.closest(parts.at(-2));
    }
    function descendants(element) { return element.children.flatMap(child => [child, ...descendants(child)]); }
    return descendants(this).filter(node => choices.some(parts => match(node, parts)));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  append(...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node); }
  prepend(...nodes) { for (const node of nodes.reverse()) { node.remove(); node.parentNode = this; this.children.unshift(node); } }
  appendChild(node) { node.remove(); node.parentNode = this; this.children.push(node); return node; }
  removeChild(node) { this.children = this.children.filter(child => child !== node); node.parentNode = null; return node; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes) { for (const child of [...this.children]) this.removeChild(child); this.text = ''; this.append(...nodes); }
  focus() {}
  reset() { for (const input of this.querySelectorAll('input, textarea')) { input.value = ''; input.checked = false; } }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  dispatchEvent(event) {
    event.target ??= this;
    event.currentTarget = this;
    for (const callback of this.listeners[event.type] ?? []) callback.call(this, event);
    this['on' + event.type]?.call(this, event);
    if (event.bubbles && !event.stopped) this.parentNode?.dispatchEvent(event);
    return !event.defaultPrevented;
  }
  click() {
    if (this.type === 'checkbox') this.checked = !this.checked;
    if (!this.dispatchEvent(new FixtureEvent('click', {bubbles: true}))) return;
    if (this.type === 'checkbox') this.dispatchEvent(new FixtureEvent('change', {bubbles: true}));
    if (this.tagName === 'BUTTON' && this.type !== 'button' || this.type === 'submit')
      this.closest('form')?.dispatchEvent(new FixtureEvent('submit', {bubbles: true}));
  }
}
// Resolve named controls on demand so a removed, renamed or replaced input is never reused.
function fixtureElement(tag) {
  const element = new FixtureElement(tag);
  if (element.tagName !== 'FORM') return element;
  const controls = () => element.querySelectorAll('input, textarea, select, button')
    .filter(control => {
      const formId = control.getAttribute('form');
      return formId === null ? control.closest('form') === form : !!formId && formId === element.id;
    });
  const namedItem = name => {
    if (typeof name !== 'string' || !name) return null;
    const matches = controls().filter(control => control.name === name || control.id === name);
    // This fixture models individual controls. A duplicate name is not a single input.
    return matches.length === 1 ? matches[0] : null;
  };
  const namedLookup = { get(target, key, receiver) {
    return Reflect.has(target, key) ? Reflect.get(target, key, receiver) : namedItem(key) ?? undefined;
  }};
  element.elements = new Proxy({ namedItem, get length() { return controls().length; } }, namedLookup);
  const form = new Proxy(element, namedLookup);
  return form;
}
function fixtureParse(source, root) {
  const stack = [root];
  const tokens = source.match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith('<!')) continue;
    const current = stack.at(-1);
    if (!token.startsWith('<')) { current.text += token; continue; }
    const tag = token.match(/^<\/?([\w-]+)/)?.[1]?.toLowerCase();
    if (!tag) continue;
    if (token.startsWith('</')) {
      if (stack.length > 1 && current.tagName.toLowerCase() === tag) stack.pop();
      continue;
    }
    const child = current.appendChild(fixtureElement(tag));
    for (const match of token.slice(tag.length + 1, -1).matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
      child.setAttribute(match[1], match[2] ?? match[3] ?? match[4] ?? '');
    if (!/^(?:input|br|hr|meta|link|img|area|col|embed|source|wbr)$/.test(tag) && !token.endsWith('/>')) stack.push(child);
  }
}
const document = new FixtureElement('#document');
document.createElement = fixtureElement;
document.createTextNode = text => { const element = new FixtureElement('#text'); element.text = String(text); return element; };
document.getElementById = id => document.querySelector('#' + id);
document.getElementsByClassName = name => document.querySelectorAll('.' + name);
const Event = FixtureEvent;
const window = globalThis;
window.document = document;
window.addEventListener = (...args) => document.addEventListener(...args);
const fixtureStorage = new Map();
const localStorage = {
  getItem: key => fixtureStorage.get(key) ?? null,
  setItem: (key, value) => { fixtureStorage.set(String(key), String(value)); },
  removeItem: key => { fixtureStorage.delete(key); },
};
fixtureParse(fixtureMarkup, document);
document.body = document.querySelector('body');
`;

export const TODO_INTERACTIONS = String.raw`
(() => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const item = 'Independent benchmark to-do';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  document.dispatchEvent(new Event('load'));
  const addItem = text => {
    const input = document.querySelectorAll('input, textarea').find(node => !['checkbox', 'hidden', 'submit', 'radio'].includes(node.type));
    assert(input, 'No editable input was found.');
    input.value = text;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    const form = input.closest('form');
    const label = node => [node.textContent, node.value, node.id, node.getAttribute('aria-label'), node.getAttribute('title')].join(' ');
    const candidates = document.querySelectorAll('button, input[type=submit]').filter(node =>
      node.closest('form') === form && !/delete|remove|tick|toggle|complete/i.test(label(node)));
    const submit = candidates.filter(node => form && (node.type === 'submit' || node.tagName === 'BUTTON' && !node.type));
    const add = candidates.find(node => /add|create|submit|\+/i.test(label(node)))
      ?? (submit.length === 1 ? submit[0] : null);
    if (add) add.click();
    if (!document.body.textContent.includes(text))
      input.dispatchEvent(new Event('keydown', {bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13}));
    assert(document.body.textContent.includes(text), 'Adding an item did not show it in the list.');
  };
  addItem(item);
  const findDelete = row => row?.querySelectorAll('button, [role=button]').find(node =>
    /delete|remove|×|✕|🗑/i.test(node.getAttribute('aria-label') + ' ' + node.getAttribute('title') + ' ' + node.textContent + ' ' + node.className));
  const findItemRow = () => {
    // Start at the item's own text. The nearest ancestor with its delete control
    // avoids unrelated controls elsewhere on the page, even after a rerender.
    let row = document.body.querySelectorAll('*').find(node =>
      node.textContent.includes(item) && !node.children.some(child => child.textContent.includes(item)));
    while (row && row !== document.body) {
      if (findDelete(row)) return row;
      row = row.parentNode;
    }
    return null;
  };
  const row = findItemRow();
  assert(row, 'No delete control was found for the new item.');
  let stillTicked;
  const checkbox = row.querySelector('input[type=checkbox]');
  if (checkbox) {
    checkbox.click();
    stillTicked = () => findItemRow()?.querySelector('input[type=checkbox]')?.checked;
    assert(stillTicked(), 'Ticking the item did not keep it checked.');
  } else {
    const findTick = row => row?.querySelectorAll('button, [role=checkbox]').find(node =>
      /tick|done|complete|toggle|undo/i.test(node.getAttribute('aria-label') + ' ' + node.textContent + ' ' + node.className));
    // Some pages attach the completion toggle to the item's text label itself.
    const itemLabel = row => row?.querySelectorAll('label').find(label => label.textContent.includes(item));
    const tickButton = findTick(row);
    const tick = tickButton ?? itemLabel(row);
    assert(tick, 'No control to tick the new item was found.');
    const state = (control, itemRow) => [control.getAttribute('aria-checked'), control.getAttribute('aria-pressed'),
      control.textContent, control.className, control.parentNode?.className, itemRow.className].join(' ');
    const completed = (control, itemRow) => [control, itemRow].some(node =>
      node.getAttribute('aria-checked') === 'true' || node.getAttribute('aria-pressed') === 'true'
      || /(?:^|\s)(?:completed?|checked|done)(?:$|\s)/i.test(node.className)
      || /line-through/i.test(node.style.textDecoration ?? ''));
    const wasComplete = completed(tick, row);
    const previous = state(tick, row);
    tick.click();
    stillTicked = () => {
      const renderedRow = findItemRow();
      const rendered = findTick(renderedRow) ?? itemLabel(renderedRow);
      return rendered && (tickButton ? previous !== state(rendered, renderedRow)
        : !wasComplete && completed(rendered, renderedRow));
    };
    assert(stillTicked(), 'Ticking the item did not change its state.');
  }
  // A native checkbox checks itself even if its change handler is disconnected.
  // Another add may rerender the rows; look up the actual item again after that operation.
  const other = 'Another benchmark entry';
  addItem(other);
  assert(stillTicked(), 'Adding another item lost the first item’s completed state.');
  const remove = findDelete(findItemRow());
  assert(remove, 'No delete control was found.');
  remove.click();
  assert(!document.body.textContent.includes(item), 'Deleting the item did not remove it from the list.');
  assert(document.body.textContent.includes(other), 'Deleting the first item also removed the other item.');
})();
`;
