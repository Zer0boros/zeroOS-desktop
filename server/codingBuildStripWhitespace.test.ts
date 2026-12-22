import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, fixture, fs, path, git, responses, calls } from './codingBuild.fixture.js';

// Loop fix (2): Build writes strip trailing spaces/tabs, and whatever is left is
// advisory evidence that never refuses FINAL.
const { stripTrailingWhitespace, projectRelativeText } = await import('./codingBuild.js');
const build = (projectId: string) => coding.createCodingBuildTask({ projectId, prompt: 'Build a synthetic candidate and check it.' });
const read = (task: { worktreePath?: string }, rel: string) => fs.readFile(path.join(task.worktreePath!, rel), 'utf8');
const whitespace = (task: { evidence: { label: string; ok: boolean; detail: string }[] }) => task.evidence.find(e => e.label === 'Candidate whitespace')!;

test('strip keeps LF/CRLF endings and leading indentation, and counts changed lines', () => {
  assert.deepEqual(stripTrailingWhitespace('a/b.js', 'a  \r\n\tb\t\r\nc \t\nd\n  e  '), { text: 'a\r\n\tb\r\nc\nd\n  e', lines: 4 });
  assert.deepEqual(stripTrailingWhitespace('a/b.html', 'clean\r\n'), { text: 'clean\r\n', lines: 0 });
  // A CRLF last line, alone or as the end of a range, is stripped before its \r.
  assert.deepEqual(stripTrailingWhitespace('a/b.js', 'x\t\r\n'), { text: 'x\r\n', lines: 1 });
  assert.deepEqual(stripTrailingWhitespace('a/b.js', 'a \r\nb \r\nc \r\n', 4, 6), { text: 'a \r\nb\r\nc \r\n', lines: 1 });
  // Space-before-tab indentation is not trailing whitespace and stays (advisory).
  assert.deepEqual(stripTrailingWhitespace('a/b.js', '  \tx;\n'), { text: '  \tx;\n', lines: 0 });
  // Whitespace-only lines keep their bytes (advisory, as before).
  assert.deepEqual(stripTrailingWhitespace('a/b.js', 'x;\n  \t \n\t\r\ny; \n'), { text: 'x;\n  \t \n\t\r\ny;\n', lines: 1 });
});

test('strip leaves exempt formats and binary-looking text untouched', () => {
  for (const file of ['a/README.md', 'a/n.MARKDOWN', 'a/p.mdx', 'a/x.patch', 'a/x.diff', 'a/t.csv', 'a/t.tsv', 'a/i.png', 'a/f.woff2'])
    assert.deepEqual(stripTrailingWhitespace(file, 'line  \nnext \t\n'), { text: 'line  \nnext \t\n', lines: 0 }, file);
  assert.deepEqual(stripTrailingWhitespace('a/b.txt', 'x  \n\0y  \n'), { text: 'x  \n\0y  \n', lines: 0 });
});

test('strip over a range touches only the lines that overlap it', () => {
  const text = 'keep  \nnew  \nkeep  \n', from = text.indexOf('new'), to = from + 'new  \n'.length;
  assert.deepEqual(stripTrailingWhitespace('a/b.js', text, from, to), { text: 'keep  \nnew\nkeep  \n', lines: 1 });
  // An empty replacement joins at one line; only that line is touched.
  assert.deepEqual(stripTrailingWhitespace('a/b.js', 'a  \nb  \nc  \n', 4, 4), { text: 'a  \nb\nc  \n', lines: 1 });
});

test('WRITE strips trailing whitespace, keeps CRLF, reports it, and FINAL passes', async () => {
  const f = await fixture();
  responses.push({ action: 'WRITE', path: 'src/index.html', text: '<!doctype html>  \r\n<p>Hi</p>\t\r\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(await read(task, 'src/index.html'), '<!doctype html>\r\n<p>Hi</p>\r\n');
  const result = JSON.parse(calls[1].at(-1)!.content).result;
  // B5: the quick checks ride along with the step result.
  assert.deepEqual(result, { bytes: Buffer.byteLength('<!doctype html>\r\n<p>Hi</p>\r\n'), trailingWhitespaceRemovedLines: 2, checks: { passed: true } });
  assert.equal(whitespace(task).ok, true);
});

test('Markdown keeps its hard-break spaces; the leftover is advisory and does not block FINAL', async () => {
  const f = await fixture(), text = '# Notes\nfirst line  \nsecond line\n';
  responses.push({ action: 'CREATE', path: 'src/NOTES.md', text }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(calls.length, 2);
  assert.equal(await read(task, 'src/NOTES.md'), text);
  assert.equal(JSON.parse(calls[1].at(-1)!.content).result.trailingWhitespaceRemovedLines, undefined);
  assert.equal(whitespace(task).ok, true);
  assert.match(whitespace(task).detail, /^Advisory, does not block: .*src\/NOTES\.md:2/);
  assert.ok(task.evidence.every(e => e.ok));
});

test('space-before-tab is advisory and does not block FINAL', async () => {
  const f = await fixture(), text = 'function f() {\n  \treturn 1;\n}\n';
  responses.push({ action: 'CREATE', path: 'src/tab.js', text }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(await read(task, 'src/tab.js'), text);
  assert.match(whitespace(task).detail, /Advisory.*src\/tab\.js:2/);
});

test('binary file types are written byte-for-byte', async () => {
  const f = await fixture(), text = 'GIF89a  \n\t \n';
  responses.push({ action: 'CREATE', path: 'src/pixel.gif', text }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(await read(task, 'src/pixel.gif'), text);
});

test('EDIT matches the stored file, strips only the replaced lines, and keeps CRLF', async () => {
  const f = await fixture();
  // An existing project file with trailing spaces the Build did not write.
  await fs.writeFile(path.join(f.repo, 'src/old.js'), 'const a = 1;  \r\nconst b = 2;\r\nconst c = 3;  \r\n');
  await git(f.repo, 'add', '.'); await git(f.repo, 'commit', '-m', 'old');
  // B19 re-read rule: an existing file is READ before it is edited.
  responses.push({ action: 'READ', path: 'src/old.js' }, { action: 'EDIT', path: 'src/old.js', search: 'const b = 2;', replace: 'const b = 20;   ' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(await read(task, 'src/old.js'), 'const a = 1;  \r\nconst b = 20;\r\nconst c = 3;  \r\n');
  assert.equal(JSON.parse(calls[2].at(-1)!.content).result.trailingWhitespaceRemovedLines, 1);
  // Untouched lines keep their trailing spaces; the whitespace check passes (it is
  // advisory, and its existing pattern does not look before a CR anyway).
  assert.equal(whitespace(task).ok, true);
});

test('EDIT whose search still carries stripped trailing whitespace matches the stored text', async () => {
  const f = await fixture();
  responses.push({ action: 'WRITE', path: 'src/app.js', text: 'let x = 1;  \nlet y = 2;\n' },
    { action: 'EDIT', path: 'src/app.js', search: 'let x = 1;  \n', replace: 'let x = 10;\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]), [['WRITE', 'confirmed'], ['EDIT', 'confirmed'], ['FINAL', 'confirmed']]);
  assert.equal(await read(task, 'src/app.js'), 'let x = 10;\nlet y = 2;\n');
});

test('EDIT with a missing or ambiguous search is still refused', async () => {
  const f = await fixture();
  responses.push({ action: 'WRITE', path: 'src/app.js', text: 'a;\na;\n' },
    { action: 'EDIT', path: 'src/app.js', search: 'a;  ', replace: 'b;' }, { action: 'EDIT', path: 'src/app.js', search: 'zzz', replace: 'b;' },
    { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome, s.summary.split(':')[0]]).slice(1, 3),
    [['EDIT', 'refused', 'BUILD_EDIT_MATCH_NOT_UNIQUE'], ['EDIT', 'refused', 'BUILD_EDIT_MATCH_NOT_UNIQUE']]);
  assert.equal(await read(task, 'src/app.js'), 'a;\na;\n');
});

test('reason text shows project-relative paths or file names, never a full local path', () => {
  const root = '/private/var/folders/xy/T/zeroos-worktree-1';
  assert.equal(projectRelativeText(`Node syntax · src/a.js: Command failed: /usr/local/bin/node --check ${root}/src/a.js ${root}/src/a.js:1`, root),
    'Node syntax · src/a.js: Command failed: node --check src/a.js src/a.js:1');
  assert.equal(projectRelativeText('see /Users/someone/Projects/app/src/index.html:3 and ~/x/y.js', root), 'see index.html:3 and y.js');
  assert.equal(projectRelativeText('HTML script syntax · app/index.html: line 6, 1/2, a / b, https://example.invalid/x'),
    'HTML script syntax · app/index.html: line 6, 1/2, a / b, https://example.invalid/x');
});

test('a stopped Build reason has no absolute path, even for a Node syntax failure', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/bad.js', text: 'const bad = ;\n' }, ...Array.from({ length: 3 }, () => ({ action: 'FINAL', summary: 'Ready.' })));
  const task = await build(f.project.id);
  assert.equal(task.status, 'failed');
  assert.equal(task.error!.why, 'BUILD_FINAL_CHECKS_FAILED');
  assert.match(task.error!.what, /Node syntax · src\/bad\.js/);
  assert.doesNotMatch(task.error!.what, /(^|[\s(])(\/|~\/)\S/);
  assert.ok(!task.error!.what.includes(task.worktreePath!) && !task.error!.what.includes(f.repo));
});

test('EDIT whose exact search is ambiguous is refused, never retried without its trailing spaces', async () => {
  // An existing project file (not written by the Build) holds both forms.
  const text = 'ab \nc\nab \nc\nab\nc\n', g = await fixture();
  await fs.writeFile(path.join(g.repo, 'src/data.js'), text); await git(g.repo, 'add', '.'); await git(g.repo, 'commit', '-m', 'data');
  responses.push({ action: 'READ', path: 'src/data.js' }, { action: 'EDIT', path: 'src/data.js', search: 'ab \nc', replace: 'X\nc' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(g.project.id);
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome, s.summary.split(':')[0]])[1], ['EDIT', 'refused', 'BUILD_EDIT_MATCH_NOT_UNIQUE']);
  assert.equal(await read(task, 'src/data.js'), text);
});

test('EDIT keeps spaces at the very end of the search: no mid-word edit', async () => {
  const f = await fixture();
  responses.push({ action: 'WRITE', path: 'src/app.js', text: 'const foobar = 1;\n' },
    { action: 'EDIT', path: 'src/app.js', search: 'foo ', replace: 'baz ' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome, s.summary.split(':')[0]])[1], ['EDIT', 'refused', 'BUILD_EDIT_MATCH_NOT_UNIQUE']);
  assert.equal(await read(task, 'src/app.js'), 'const foobar = 1;\n');
});

test('EDIT with an exact but repeated search is refused as before', async () => {
  const f = await fixture();
  responses.push({ action: 'WRITE', path: 'src/app.js', text: 'x = 1;\nx = 1;\n' },
    { action: 'EDIT', path: 'src/app.js', search: 'x = 1;', replace: 'x = 2;' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome, s.summary.split(':')[0]])[1], ['EDIT', 'refused', 'BUILD_EDIT_MATCH_NOT_UNIQUE']);
  assert.equal(await read(task, 'src/app.js'), 'x = 1;\nx = 1;\n');
});

test('reason text: worktree paths with spaces, file:// URLs and Windows drive paths', () => {
  const root = '/Users/First Last/zeroOS work/worktree 1';
  assert.equal(projectRelativeText(`Node syntax · src/a b.js: ${root}/src/a b.js:1 failed`, root), 'Node syntax · src/a b.js: src/a b.js:1 failed');
  assert.equal(projectRelativeText('at file:///Users/someone/app/src/index.html:3:7 and FILE://host/share/x.js'), 'at index.html:3:7 and x.js');
  assert.equal(projectRelativeText('at C:\\Users\\someone\\app\\src\\index.js:3 and d:\\x.js'), 'at index.js:3 and x.js');
  assert.equal(projectRelativeText('HTML script syntax · src/index.html: Unexpected token ):'), 'HTML script syntax · src/index.html: Unexpected token ):');
});
