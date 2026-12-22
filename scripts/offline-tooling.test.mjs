import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OFFLINE_TOOLING_ENV } from "./offline-tooling.mjs";
import { createIsolatedRun, runCommand, validationCommands } from "./validate-safe.mjs";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceExtension = /\.(?:sh|command|py|mjs|cjs|js|ts|tsx|swift|ya?ml)$/;
const programPath = String.raw`(?:[./\w-]+/)?`;
const runners = String.raw`(?:npx|pnpx|bunx|corepack)`;
const extension = String.raw`(?:\.(?:c?js|cmd|exe))?`;
const runnerProgram = programPath + runners + extension;
const program = programPath + String.raw`(?:npm(?:-cli)?(?:@[\w.-]+)?|pnpm|yarn|` + runners + ")" + extension;
const space = String.raw`(?:[ \t]|\\t)`;
const subcommand = String.raw`(?:ci|init|i|install|run(?:-script)?|x|exec|dlx|test|audit|publish|pack|update|version)(?=\s|\\[trn]|['"\x60]|$)`;
const xargs = String.raw`xargs(?:[ \t]+(?:-(?:[nPsL][ \t]*\d+|I[ \t]*(?:\{\}|\S+)|[0rpt])+))*`;
const nice = String.raw`nice(?:[ \t]+(?:-n[ \t]+-?\d+|-\d+))?`;
const env = String.raw`env(?:[ \t]+(?:-[i0]+|--(?:ignore-environment|null)|(?:-u|--unset)[ \t]+[\w_]+|--unset=[\w_]+))*`;
const stdbuf = String.raw`stdbuf(?:[ \t]+(?:-[ioe][ \t]*[0L0-9KMGT]+|--(?:input|output|error)=[0L0-9KMGT]+))*`;
const timeout = String.raw`timeout(?:[ \t]+(?:--(?:foreground|preserve-status|verbose)|-(?:k|s)[ \t]*[\w.-]+|--(?:kill-after|signal)=[\w.-]+))*[ \t]+\d+(?:\.\d+)?[smhd]?`;
const caffeinate = String.raw`caffeinate(?:[ \t]+(?:-[dimsu]+|-[tw][ \t]*\d+))*`;
const arch = String.raw`arch(?:[ \t]+(?:-(?:arm64e?|x86_64h?|i386)|-arch[ \t]+[\w_]+))*`;
const wrapper = String.raw`(?:(?:command(?:[ \t]+-p)?|exec|sudo|time|nohup|if|then|elif|else|while|until|do|!|[\w_]+=[^\s]+|`
  + [xargs, nice, env, stdbuf, timeout, caffeinate, arch].join("|") + String.raw`)[ \t]+)*`;
const quote = String.raw`['"\x60]`;
const programLiteral = new RegExp("(" + quote + ")[ \\t]*" + wrapper + program
  + "(?=" + space + "+(?:" + subcommand + String.raw`|--)|\1\s*,\s*(?:\[\s*)?` + quote + "(?:" + subcommand + "|--))", "i");
const directRunner = new RegExp("(" + quote + ")" + runnerProgram
  + "(?:" + space + String.raw`+|\1\s*,\s*(?:\[\s*)?` + quote + ")", "i");
const boundRunner = new RegExp(String.raw`\b[\w$]+\s*=\s*(` + quote + ")" + runnerProgram + String.raw`\1`, "i");
const launcher = String.raw`\b(?:(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?|fork|popen|Popen|subprocess\.(?:run|call|check_call|check_output)|os\.exec\w*)\s*\(\s*|arguments\s*=\s*)(?:\[\s*)?`;
const launchedLiteral = new RegExp(launcher + "(" + quote + ")" + program + String.raw`\1`, "i");
const launchedAlias = new RegExp(launcher + String.raw`([\w$]+)(?![\w$.])`, "gi");
const programBinding = new RegExp(String.raw`\b([\w$]+)\s*=\s*(` + quote + ")" + program + String.raw`\2`, "gi");
const shellCommand = new RegExp(String.raw`(?:^|[;&|(){}]|\$\(|(?<![\w-])run:\s*)[ \t]*`
  + wrapper + String.raw`(?:node[ \t]+)?(?:` + program + String.raw`(?=[ \t\r\n;&|)}]|$)|(['"\x60])` + program + String.raw`\1(?=[ \t]+[^ \t\r\n]))`, "im");

function usesPackageManager(source) {
  const commands = source.replace(/\\\r?\n/g, "")
    .replace(/^[ \t]*(?:\/\/|#).*$/gm, "")
    .replace(/([=(,:][ \t]*)\/(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[dgimsuvy]*(?=[),.;\s]|$)/g, "$1");
  if (programLiteral.test(commands) || directRunner.test(commands) || boundRunner.test(commands)
    || launchedLiteral.test(commands) || shellCommand.test(commands)) return true;
  const aliases = new Set([...commands.matchAll(programBinding)].map(match => match[1]));
  return aliases.size > 0 && [...commands.matchAll(launchedAlias)].some(match => aliases.has(match[1]));
}

async function scriptFiles(directory, recursive = true) {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  const all = await Promise.all(entries.map((entry) => {
    const name = path.join(directory, entry.name);
    if (recursive && entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") return scriptFiles(name);
    const extensionless = !entry.name.startsWith(".") && path.extname(entry.name) === "";
    return entry.isFile() && (sourceExtension.test(name) || extensionless) ? [name] : [];
  }));
  return all.flat();
}

test("repository build and test entrypoints run local files without invoking a package manager", async () => {
  const manager = "npm";
  assert.ok(usesPackageManager(`spawn('/usr/bin/${manager}', ['exec', 'eslint']);`));
  assert.ok(usesPackageManager(`set -e\nexec ${manager} run build`));
  assert.ok(usesPackageManager(`run: env CI=1 ${manager} test`));
  assert.ok(usesPackageManager("local_test && " + "npx" + " compiler"));
  assert.ok(usesPackageManager(`node node_modules/${manager}/bin/${manager}-cli.js exec eslint`));
  for (const command of [
    'spawn("npm x tsx");', 'spawn("npm i example");', 'run("pnpm", ["dlx", "example"]);',
    'result=$(npm x eslint)', 'echo hello | npm i example', 'sudo npm exec prettier',
    'time npm x tsx', 'if npm i example; then true; fi', 'cat fixture | pnpm exec eslint',
    'yarn dlx prettier', 'echo hello && bunx tsx', 'corepack pnpm dlx example',
    'env CI=1 sudo time npm install example', 'exec "/usr/bin/npm" "i" example',
    'printf "%s" fixture | xargs -0 -r npm exec local', 'xargs -n1 pnpx eslint',
    'nohup nice -n 5 command -p npm@10 exec eslint', 'nice -5 npm@9.2.0 x eslint',
    '{ command -p npm test; }', 'echo okay && { pnpx eslint; }',
    'n' + 'p\\\n' + 'm exec eslint', 'nh=okay command -p npx \\\n    eslint',
    'spawnSync("pnpx", ["lint"]);', 'execFile("/usr/bin/npm");',
    "subprocess.run(['npx','tsc'])", 'arguments = ["npx", "tsc"]',
    'const npm="npm"; spawn(npm,["x","tsc"])', '["bunx","tsc"]', 'x="npx"', String.raw`"npm\tx"`,
    'subprocess.call(["npm", "help"])', 'subprocess.check_call(["pnpm", "help"])',
    'subprocess.check_output(["yarn", "help"])', 'os.execvp("npm", ["npm", "help"])',
    'fork("npm-cli.js")', 'process.arguments = ["npm", "help"]',
    'env -i PATH=/example/bin npm exec eslint', 'stdbuf -oL -e0 npm test',
    'timeout --foreground 10s npx tsc', 'caffeinate -dimsu bunx tsc', 'arch -arm64 npm exec tsc',
    'echo "$(timeout -k 2s 30s env -i caffeinate -i arch -x86_64 pnpm dlx local)"',
    'spawn("env -i stdbuf --output=L npm test")',
  ]) assert.equal(usesPackageManager(command), true, command);
  assert.equal(usesPackageManager('assert.doesNotMatch(source, /test:server|npm run verify/);'), false);
  for (const text of ['console.log("npm");', "The string 'npm' is documentation.", 'const plain = "npm";',
    'let packageManagers = ["npm","pnpm","yarn"];', 'const heading = "Use npm only in tutorials";',
    'env -i node ./local-check.mjs', 'timeout 20s caffeinate -i arch -arm64 ./local-tool']) {
    assert.equal(usesPackageManager(text), false, text);
  }
  const directories = ["scripts", "native", "server", "client", "src", "test", "personal", "shared", ".github"];
  const candidates = (await Promise.all(directories.map((name) => scriptFiles(path.join(repository, name))))).flat();
  candidates.push(...await scriptFiles(repository, false));
  const violations = (await Promise.all(candidates.filter((filename) => filename !== fileURLToPath(import.meta.url)).map(async (filename) => {
    const contents = await fs.readFile(filename);
    return !contents.includes(0) && usesPackageManager(contents.toString("utf8")) ? [path.relative(repository, filename)] : [];
  }))).flat();
  const scripts = JSON.parse(await fs.readFile(path.join(repository, "package.json"), "utf8")).scripts;
  for (const [name, command] of Object.entries(scripts)) {
    if (usesPackageManager(command)) violations.push(`package.json scripts.${name}`);
  }
  assert.deepEqual(violations.sort(), []);
});

test("extensionless helper scripts are included in the package manager audit", async (t) => {
  const isolated = await createIsolatedRun(repository);
  t.after(isolated.cleanup);
  const helper = path.join(isolated.root, "build-helper");
  await fs.writeFile(helper, "#!/bin/sh\nresult=$(pnpm dlx tsx)\n");
  const candidates = await scriptFiles(isolated.root, false);
  assert.deepEqual(candidates, [helper]);
  assert.ok(usesPackageManager(await fs.readFile(helper, "utf8")));
});

test("repository and exported source configs use the same offline policy", async () => {
  const keys = Object.entries(OFFLINE_TOOLING_ENV).filter(([name]) => name.startsWith("NPM_CONFIG_"));
  const values = keys.map(([name, value]) => `${name.slice("NPM_CONFIG_".length).toLowerCase().replaceAll("_", "-")}=${value}`).sort();
  const config = await fs.readFile(path.join(repository, ".npmrc"), "utf8");
  assert.deepEqual(config.trim().split("\n").sort(), values);
  const exporter = await fs.readFile(path.join(repository, "scripts/package-source.sh"), "utf8");
  assert.ok(exporter.includes("--exclude '.npmrc'"));
  assert.ok(exporter.includes(`<<'EOF'\n${config}EOF\n`));
  const pipConfig = await fs.readFile(path.join(repository, "pip.conf"), "utf8");
  assert.match(pipConfig, /^no-index = true$/m);
  assert.match(pipConfig, /^disable-pip-version-check = true$/m);
  assert.match(pipConfig, /^find-links = \.\/wheelhouse$/m);
});

test("a real fixture child receives the enforced offline policy with an allowlisted receipt and captured stderr", async (t) => {
  const isolated = await createIsolatedRun(repository);
  t.after(isolated.cleanup);
  const report = `const names = ${JSON.stringify(Object.keys(OFFLINE_TOOLING_ENV))};
console.log(JSON.stringify(Object.fromEntries(names.map(name => [name, process.env[name]]))));
if (process.env.npm_config_offline || process.env.PIP_FIND_LINKS) process.exit(1);
console.error('synthetic receipt stderr');`;
  const conflicting = { npm_config_offline: "false", NPM_CONFIG_REGISTRY: "https://example.invalid", PIP_FIND_LINKS: "https://example.invalid" };
  const spec = { name: "offline-policy-probe", command: process.execPath, args: ["--eval", report], env: conflicting, timeoutMs: 10_000 };
  const result = await runCommand(spec, { cwd: isolated.root, env: { ...isolated.env, SYNTHETIC_SECRET: "must-not-enter-receipt" },
    evidenceDir: isolated.evidenceDir, forwardOutput: false });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.offlineEnvironment, OFFLINE_TOOLING_ENV);
  assert.equal(JSON.stringify(result).includes("must-not-enter-receipt"), false);
  assert.deepEqual(JSON.parse(await fs.readFile(result.stdoutPath, "utf8")), OFFLINE_TOOLING_ENV);
  assert.equal(await fs.readFile(result.stderrPath, "utf8"), "synthetic receipt stderr\n");
});

test("missing TypeScript and ESLint fail directly with no package resolution fallback", async (t) => {
  const isolated = await createIsolatedRun(repository);
  t.after(isolated.cleanup);
  const phases = validationCommands(isolated.root, isolated, []).filter(({ name }) => ["typecheck-client", "lint"].includes(name));
  assert.equal(phases.length, 2);
  for (const spec of phases) {
    assert.equal(spec.command, process.execPath);
    // The missing-file probe inherits this test's own network boundary.
    const result = await runCommand({ ...spec, networkIsolation: undefined }, {
      cwd: isolated.root, env: isolated.env, evidenceDir: isolated.evidenceDir, forwardOutput: false,
    });
    assert.equal(result.exitCode, 1);
    assert.match(await fs.readFile(result.stderrPath, "utf8"), /MODULE_NOT_FOUND/);
    assert.equal(await fs.readFile(result.stdoutPath, "utf8"), "");
  }
});
