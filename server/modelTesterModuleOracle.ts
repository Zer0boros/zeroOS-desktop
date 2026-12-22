// Trusted hidden scorer source. The generated module is included in the fixture-suite identity.
export function standaloneModule(relative: string) {
  return String.raw`
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const code = fs.readFileSync(new URL(${JSON.stringify('../' + relative)}, import.meta.url), 'utf8');
// The pinned Acorn 8.18.0 parser belongs to the trusted scorer, outside the candidate VM.
import {parse} from '../../runner/acorn.mjs';
let inspected;
function inspectModule() {
  if (inspected) return inspected;
  const program = parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
  const helpers = new Map();
  const pending = [program];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression' || node.source &&
        (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration')) {
      throw new Error('The benchmark module must be standalone.');
    }
    // Mutate the binding (including aliases and factory-created functions) or a declared method body.
    if (node.type === 'VariableDeclarator' && node.id?.name === 'clampPercent' && node.init) helpers.set(node.init, 'binding');
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left?.name === 'clampPercent') helpers.set(node.right, 'binding');
    if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id?.name === 'clampPercent') {
      helpers.set(node.body, 'declaration');
    }
    if ((node.type === 'MethodDefinition' || node.type === 'Property' && node.method) && !node.computed && node.key?.name === 'clampPercent') {
      helpers.set(node.value.body, 'method');
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) { for (const value of child) if (value?.type) pending.push(value); }
      else if (child?.type) pending.push(child);
    }
  }
  inspected = helpers;
  return helpers;
}
async function check(expression, bytes = code) {
  const context = vm.createContext(Object.create(null), {codeGeneration: {strings: false, wasm: false}, microtaskMode: 'afterEvaluate'});
  let timer;
  try {
    inspectModule();
    // Capture the namespace-inspection intrinsic before the candidate can modify its realm.
    const tools = new vm.SourceTextModule('export const names = Object.getOwnPropertyNames;', {context});
    const subject = new vm.SourceTextModule(bytes, {context});
    // Only the trusted probe links dependencies. The subject has no imports or dynamic loader.
    const probe = new vm.SourceTextModule("import {names} from 'tools'; import * as api from 'subject'; export const passed = (" + expression + ");", {context});
    await probe.link((name, from) => {
      if (from === probe && name === 'tools') return tools;
      if (from === probe && name === 'subject') return subject;
      throw new Error('The benchmark module must be standalone.');
    });
    await Promise.race([probe.evaluate({timeout: 500}), new Promise((_, reject) => {timer = setTimeout(reject, 500);})]);
    // Only the trusted probe's primitive verdict crosses the VM boundary.
    return probe.namespace.passed === true;
  } catch {
    throw new Error('The code could not run in the offline benchmark.');
  } finally { clearTimeout(timer); }
}

`;
}
