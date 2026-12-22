// PRODUCT-05 candidate r02, R01-L4: every rule added to personal/personal.css after the aab9c7ff prefix is
// scoped to the phone layout (html[data-layout="phone"]) or to the desktop layout toggle, and the prefix is unchanged.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";

const css = fs.readFileSync(new URL("../personal/personal.css", import.meta.url), "utf8");
const MARKER = "\n/* ===== PRODUCT-05B phone layout";
const BASE_PREFIX_SHA256 = "473add755c1819b7f4e7f065b9514c1b0045fd0e6feb19ad4cc45e1199b92be8";
const PHONE = 'html[data-layout="phone"]';
const DESKTOP_TOGGLE = /^html\[data-layout="desktop"\] \.layout-toggle(:[a-z-]+)?$/;

function splitTop(list: string): string[] {
  const out: string[] = []; let depth = 0; let cur = "";
  for (const ch of list) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  return [...out, cur.trim()].filter(Boolean);
}
/** Selectors of every style rule, descending into conditional at-rules; @keyframes steps are not selectors. */
function selectors(source: string, at = ""): { at: string; selector: string }[] {
  const s = source.replace(/\/\*[\s\S]*?\*\//g, ""); const out: { at: string; selector: string }[] = []; let i = 0;
  while (i < s.length) {
    const open = s.indexOf("{", i); if (open < 0) { assert.equal(s.slice(i).trim(), "", "trailing text outside a rule"); break; }
    const prelude = s.slice(i, open).trim(); let depth = 1; let k = open + 1;
    while (depth) { assert.ok(k < s.length, `unbalanced braces after ${prelude}`); if (s[k] === "{") depth++; else if (s[k] === "}") depth--; k++; }
    const body = s.slice(open + 1, k - 1);
    if (/^@keyframes\b/.test(prelude)) { /* steps */ } else if (prelude.startsWith("@")) out.push(...selectors(body, prelude));
    else out.push(...splitTop(prelude).map((selector) => ({ at, selector })));
    i = k;
  }
  return out;
}

test("05C-r02 L4 desktop prefix of personal.css is byte-identical to aab9c7ff", () => {
  const cut = css.indexOf(MARKER);
  assert.ok(cut > 0, "phone section marker present");
  assert.equal(crypto.createHash("sha256").update(css.slice(0, cut)).digest("hex"), BASE_PREFIX_SHA256);
});

test("05C-r02 L4 every rule after the prefix is scoped to html[data-layout=phone] or the desktop layout toggle", () => {
  const added = selectors(css.slice(css.indexOf(MARKER)));
  assert.ok(added.length > 100, `parsed ${added.length} selectors`);
  const leaks = added.filter(({ selector }) => !(selector === PHONE || selector.startsWith(`${PHONE} `) || selector.startsWith(`${PHONE}:`) || selector.startsWith(`${PHONE}[`) || DESKTOP_TOGGLE.test(selector)));
  assert.deepEqual(leaks, []);
});

test("05C-r02 L4 the scope check catches an unscoped rule (self-test)", () => {
  const leaky = selectors('html[data-layout="phone"] a{color:red} @media (pointer:coarse){button{min-height:44px}} :is(html[data-layout="phone"] p, b){x:y}');
  assert.deepEqual(leaky.map((r) => r.selector), ['html[data-layout="phone"] a', "button", ':is(html[data-layout="phone"] p, b)']);
});
