// Test-only CLI helpers for the bounded room CSS contract; no rendering or services.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import postcss, { type Root, type Rule } from "postcss";

export function loadCss(file: string): Root {
  const css = postcss.parse(fs.readFileSync(file, "utf8"));
  css.walkAtRules("import", rule => {
    const local = rule.params.match(/^"(\.[^"]+\.css)"$/)?.[1];
    if (local) rule.replaceWith(loadCss(path.resolve(path.dirname(file), local)).nodes);
  });
  return css;
}

// Bounded CSS evaluator: parse actual CSS through PostCSS, apply relevant exact
// root/HTML/scoped selectors using layer/specificity/source order, resolve var()
// with nested fallbacks, then inherit computed values rather than expressions.
// Color-mix/calc arithmetic stays unchanged for comparison; no browser claims.
export function declarations(css: Root, light: boolean, scope?: string): Record<string, string> {
  const winners = new Map<string, { rank: number; value: string }>();
  if (!scope) css.walkAtRules("theme", rule => {
    rule.each(node => {
      if (node.type === "decl") winners.set(node.prop, { rank: 0, value: node.value.trim() });
    });
  });
  css.walkRules((rule: Rule) => {
    let layer = 2;
    for (let parent = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
      if (parent.type === "atrule") {
        if (parent.name === "theme") layer = 0;
        else if (parent.name === "layer") layer = 1;
        else return;
      }
    }
    const matching = rule.selectors.filter(selector => scope ? scope.split("+").includes(selector) :
      selector === ":root" || selector === "html" || (light && selector === 'html[data-theme="light"]'));
    if (!matching.length && !(layer === 0 && !scope)) return;
    const specificity = Math.max(0, ...matching.map(selector => selector === 'html[data-theme="light"]' ? 11 : selector === "html" ? 1 : 10));
    const rank = layer * 100 + specificity;
    rule.each(node => {
      if (node.type !== "decl") return;
      if (!node.prop.startsWith("--") && node.prop !== "color-scheme" && node.prop !== "transition") return;
      const previous = winners.get(node.prop);
      if (!previous || rank >= previous.rank) winners.set(node.prop, { rank, value: node.value.trim() });
    });
  });
  return Object.fromEntries([...winners].map(([name, winner]) => [name, winner.value]));
}

export function resolve(value: string, vars: Record<string, string>, stack: string[] = []): string {
  const start = value.indexOf("var(");
  if (start < 0) return value;
  let end = start + 4; let depth = 1; let comma = -1;
  for (; end < value.length && depth > 0; end++) {
    if (value[end] === "(") depth++;
    if (value[end] === ")") depth--;
    if (value[end] === "," && depth === 1 && comma < 0) comma = end;
  }
  assert.equal(depth, 0, "balanced CSS var() expression");
  const name = value.slice(start + 4, comma < 0 ? end - 1 : comma).trim();
  assert.ok(!stack.includes(name), "no custom-property cycle: " + [...stack, name].join(" -> "));
  const replacement = vars[name] ?? (comma < 0 ? undefined : value.slice(comma + 1, end - 1).trim());
  assert.notEqual(replacement, undefined, "defined custom property: " + name);
  const expanded = resolve(replacement!, vars, [...stack, name]);
  return resolve(value.slice(0, start) + expanded + value.slice(end), vars, stack);
}

export function computedProperties(css: Root, light: boolean, inputs: Record<string, string> = {}, day?: number, scope?: string, names?: readonly string[]) {
  const root: Record<string, string> = { ...declarations(css, light), ...inputs, ...(day === undefined ? {} : { "--zero-day": String(day) }) };
  const keys = names ?? Object.keys(root);
  const inherited = Object.fromEntries(keys.filter(name => root[name] !== undefined).map(name => [name, resolve(root[name], root)]));
  if (!scope) return inherited;
  const local = { ...inherited, ...declarations(css, light, scope), ...inputs };
  return Object.fromEntries(keys.filter(name => local[name] !== undefined).map(name => [name, resolve(local[name], local)]));
}
