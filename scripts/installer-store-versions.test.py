"""205 C9: an apps-only Update never converts household data.

Two checks hold the 205-A store formats. A change of either fails with the C9 reason: a store format change needs its
own architecture gate (and its own data conversion), never a silent edit.

1. Named constants: the store-format constants in `constants` of installer-store-versions-205.test.json are compared
   by name with the source.
2. Inline literals (review B6-F1, B6c-1, B6c-2): every persisted format version under server/, shared/, scripts/ and
   native/ (phone custody, content layout, identity remote store, the session marker, Memory, BioVault, Health,
   Personal schema 9, assets, backup info, installer floor history, the apps-update request, the launcher, the update
   policy, the maintenance journal, native Library records and every other inline check) is pinned per file in
   `inventory`. A changed, added or removed literal in any file, or a new file with such a literal, fails. The
   inventory is `literals_of` over every regular file under the roots, minus the excluded paths listed with their
   reasons in the JSON. It pins five spellings: (1) a number or number list after a version key, also after `)`, `']`
   and `??` (`Number(value.version)>=3`, `value['schema'] == 1`, `layoutVersion??1`); (2) a quoted number after a
   version key (`backupSchemaVersion:'3'`); (3) a quoted format tag ending in vN (`'device-key-v2'`,
   `'zeroos.research.v1'`, `root/'v2'`, `'...-v1.json'`); (4) a version checked against a list
   (`[1,2].includes(v.version)`, Python `version in (1, 2)`); (5) ternary branch numbers and a leading
   Math.max/min number on the same line as a version key assignment (`schemaVersion: c?7:c2?6:5`,
   `schemaVersion:Math.max(5, ...)`). The pattern 1 inventory alone, reproducibly, from the source root:

     /usr/bin/grep -rnoE "\\b[[:alnum:]_]*([Vv]ersion|VERSION|[Ss]chema|SCHEMA)\\b['\\"]?[])]?[[:space:]]*(===|!==|==|!=|<=|>=|[?][?]|=|:|<|>)[[:space:]]*(\\[[[:space:]0-9,]*\\]|[0-9]+)" server shared scripts native

   minus the excluded paths. `python3 -I -B scripts/installer-store-versions.test.py --print-inventory` prints the
   per-file list; `--regenerate` rewrites the JSON from the tree (runbook: rebaseline at the final 205-A commit). The
   scan pins every production match, also wire-only ones: a grep cannot tell a stored record from a message, so it
   over-covers rather than miss a store. Links and other non-regular entries under the roots fail (never skipped),
   and no scanned file may import an excluded path (TypeScript/JavaScript relative imports and Python imports;
   review B6c-4).

   Limits, stated plainly: personal/ (the App Store phone app, not part of 205-A/B/C) and src/ (browser state, never
   canonical durable authority) are outside the roots. A write version chosen by an expression is pinned only in the
   five spellings above: a value computed in a variable without a version key on its line (identityFormat.ts
   `const event = ... ? 10 : ...`), a later Math.max/min argument (`Math.min(x.schemaVersion,7)`) or a version built
   from a template string is covered only through the pinned top-version constants (IDENTITY_FORMAT_VERSION,
   CONVERSATION_SCHEMA_VERSIONS) and the readers' own range checks. A shape change under an unchanged version (a
   field added to, removed from or renamed in a durable record) is outside any literal pin: the apps-only gate forbids
   it between 205-A and 205-B/C, and the signed A -> B -> C matrix with 205-A reading B-written data is its proof.
   Swift and Go tests are excluded by folder and suffix; the import check does not parse Swift or Go.

The JSON is bound to BASELINE_SHA256 in this file (review B6-F2), so an edit of the list (a coordinated source and
JSON change included) fails until this constant is changed in the same reviewed commit.
"""
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
PINNED = Path(__file__).with_name('installer-store-versions-205.test.json')
# SHA-256 of the exact bytes of installer-store-versions-205.test.json (205-A baseline, 7 December 2026; S4 adds the
# derived integrity cache's FORMAT_VERSION under docs/architecture-gates/2026-12-06-205-start-stop-speed.md; B6c-1/2
# add scripts/ and native/ and the quoted, tag, list and expression spellings). Regenerated again at the final 205-A
# commit (runbook). S6 (docs/architecture-gates/2026-12-07-205-recall-e5.md) edits only the two Recall entries:
# semanticExecution.ts (e5 pin: the encoder tag replaces the old model tag; one more approval-manifest schemaVersion:1
# for the release pin) and the new semanticRecallEncoder.py (encoder tag). SEMANTIC_INDEX_VERSION stays 2.
# The installer Remove gate (docs/architecture-gates/2026-12-07-205-installer-remove.md) edits three entries, no
# store format: the Remove scope tag replaces the unreachable remove-before-setup tag (installer_finder_remove.py,
# installer_fresh_coordinator.py), and installer_setup_shape.py mirrors the existing Setup writers' formats read-only.
# 205 S8-a (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md D1/D2b) edits four entries, no data conversion: a
# Personal access release births the Identity store with the empty remote section, so qualification.py and
# installer_setup_shape.py accept that birth shape too; privateConnection.ts adds the server-built fixed profile (version:1);
# install-order-e2e.py step 7 checks that birth (schemaVersion==3) instead of running the removed Terminal profile steps.
# The 205 seed gate (docs/architecture-gates/2026-12-07-205-restore-schema3-seed.md) edits one entry, no store format:
# portable_restore.py's first-use check also accepts that schema-3 birth (schemaVersion==3 replaces schemaVersion!=2).
# 205 S8-c (docs/architecture-gates/2026-12-07-205-add-iphone-mint.md, lead 26: schema bump accepted, Owner L226 item 9) edits
# eight entries and the IDENTITY_FORMAT_VERSION constant (10 -> 11): the new deviceKeyMints section (new file
# identityDeviceKeyMints.ts, version:1 and version===1; identity.ts its parser gate observedVersion===11 and one more
# version:1 writer); the Identity readers that allow-list versions gain 11 (content_layout.py, private_connection.py,
# restore_promotion.py, restoreQualification.ts protected-v11) and enrolledAuthority.ts names 10 explicitly. A store
# moves to 11 only on its first Add iPhone mint write; no data conversion runs.
# 210 reworded the version:2 example in the Coding routing prompt. The response schema and parser
# both require version 2.
# 211 adds transient FINAL and READ examples in codingBuild.ts for the existing version 2
# tool protocol. No persisted shape, reader or writer changes.
# 213 adds a distinct digest domain for newly approved text model inventories.
# Older approvals retain their original interpretation and are never upgraded on read.
BASELINE_SHA256 = 'db15a39ba13ad5cb190fb1625c9db76001018f14db53d9c917f53ba7a18197aa'
BASELINE = '205-A baseline'
GATES = 'docs/architecture-gates/'
REASON = 'a store format change needs its own architecture gate (205 C9: updates never convert data)'
VERSION_KEY = r"""\b(\w*(?:[Vv]ersion|VERSION|[Ss]chema|SCHEMA))\b['"]?[\])]?"""
# 1. A number or a number list after a version key (also `Number(value.version)>=3`, `value['schema'] == 1`, `?? 1`).
INVENTORY_PATTERN = re.compile(VERSION_KEY+r"""\s*(===|!==|==|!=|<=|>=|\?\?|=|:|<|>)\s*"""
                               r"""(\[\s*\d+(?:\s*,\s*\d+)*\s*\]|\d+)""")
# 2. A quoted number after a version key (review B6c-2: `backupSchemaVersion:'3'`, `backupSchemaVersion=3` in text).
QUOTED_PATTERN = re.compile(VERSION_KEY+r"""\s*(===|!==|==|!=|=|:)\s*(['"])(\d+)\3""")
# 3. A quoted format tag ending in vN (review B6c-2: 'device-key-v2', 'zeroos.research.v1', root/'v2', '...-v1.json').
TAG_PATTERN = re.compile(r"""(['"])((?:[\w.\-/]*[-./])?v\d+(?:\.[A-Za-z]{2,5})?)\1""")
# 4. A version checked against a list: `[1,2].includes(v.version)` and Python `version in (1, 2)`.
INCLUDES_PATTERN = re.compile(r"""(\[\s*\d+(?:\s*,\s*\d+)*\s*\])\.includes\(\s*[\w.?!]*?"""+VERSION_KEY)
IN_PATTERN = re.compile(VERSION_KEY+r"""\s+(not\s+in|in)\s+([\[({]\s*\d+(?:\s*,\s*\d+)*\s*,?\s*[\])}])""")
# 5. A write version chosen by an expression on the same line as its key: `schemaVersion: c ? 7 : c2 ? 6 : 5`,
#    `schemaVersion: Math.max(5, ...)`; each ternary branch number and each leading Math.max/min number is pinned.
ASSIGNED = re.compile(VERSION_KEY+r"""\s*(?::|=(?![=>]))""")
BRANCH = re.compile(r"""\?\s*(\d+)\s*:""")
MATH = re.compile(r"""Math\.(max|min)\(\s*(\d+)\b""")


def literals_of(text):
    """Every pinned literal of one file, as 'key op value' strings with their counts."""
    found = Counter(key+operator+re.sub(r'\s+', '', value) for key, operator, value in INVENTORY_PATTERN.findall(text))
    found.update(key+operator+"'"+number+"'" for key, operator, _, number in QUOTED_PATTERN.findall(text))
    found.update('tag:'+tag for _, tag in TAG_PATTERN.findall(text))
    found.update(re.sub(r'\s+', '', values)+'.includes('+key+')' for values, key in INCLUDES_PATTERN.findall(text))
    found.update(key+' '+re.sub(r'\s+', ' ', operator)+' '+re.sub(r'\s+', '', values)
                 for key, operator, values in IN_PATTERN.findall(text))
    for line in text.splitlines():
        for match in ASSIGNED.finditer(line):
            rest = line[match.end():]
            found.update(match.group(1)+':?'+number+':' for number in BRANCH.findall(rest))
            found.update(match.group(1)+':Math.'+name+'('+number for name, number in MATH.findall(rest))
    return found


def declared(source, name):
    """Every top-level `const NAME = <JSON literal> [as const];` of one source file, parsed."""
    pattern = re.compile(r'^(?:export\s+)?const\s+' + re.escape(name) + r'\s*=\s*(.+?)(?:\s+as\s+const)?\s*;\s*$', re.M)
    values = []
    for match in pattern.finditer(source):
        try:
            values.append(json.loads(match.group(1)))
        except ValueError:
            values.append(('unparsed', match.group(1)))
    return values


def compare(root, pinned):
    """The plain reasons the source at root differs from the pinned list; empty when they match."""
    failures = []
    for entry in pinned['constants']:
        label = '%s %s' % (entry['file'], entry['name'])
        path = Path(root)/entry['file']
        if not path.is_file():
            failures.append('%s: the file is missing; %s.' % (label, REASON))
            continue
        values = declared(path.read_text(encoding='utf-8'), entry['name'])
        if len(values) != 1:
            failures.append('%s: expected one declaration, found %d; %s.' % (label, len(values), REASON))
        elif values[0] != entry['value']:
            failures.append('%s changed from %s to %s; %s.' % (label, json.dumps(entry['value']), json.dumps(values[0]), REASON))
    return failures


def walk(root, inventory):
    """Every entry under the inventory roots as (name, path, excluded). A link or another non-regular entry, also a
    linked root, is reported to the caller (review B6c-4), never skipped."""
    excluded = [re.compile(row['pattern']) for row in inventory['excluded']]
    for top in inventory['roots']:
        base = Path(root)/top
        if base.is_symlink() or not base.is_dir():
            yield top, base, None
            continue
        for path in sorted(base.rglob('*')):
            name = path.relative_to(root).as_posix()
            if path.is_symlink() or not (path.is_file() or path.is_dir()):
                yield name, path, None
            elif path.is_file():
                yield name, path, any(pattern.search(name) for pattern in excluded)


def scan(root, inventory, refused=None):
    """Every inline version literal under the inventory roots, per file, minus the excluded paths. Links and other
    non-regular entries go to `refused` (compare_inventory fails on them)."""
    found = {}
    for name, path, excluded in walk(root, inventory):
        if excluded is None:
            if refused is not None:
                refused.append(name)
            continue
        if excluded:
            continue
        literals = literals_of(path.read_bytes().decode('utf-8', 'replace'))
        if literals:
            found[name] = dict(sorted(literals.items()))
    return found


JS_CODE = ('.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs')
JS_IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bnew\s+URL\s*\(\s*)"""
                       r"""(['"`])(\.{1,2}/[^'"`\n]+)\1""")
PY_IMPORT = re.compile(r"""^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w.]+(?:[ \t]*,[ \t]*[\w.]+)*))""", re.M)


def _stem(name):
    for suffix in JS_CODE:
        if name.endswith(suffix):
            return name[:-len(suffix)]
    return name


def excluded_imports(root, inventory):
    """Review B6c-4: no scanned (production) file imports an excluded path. TypeScript/JavaScript relative imports,
    dynamic imports, require and `new URL(..., import.meta.url)` are resolved; Python imports are matched by module
    name. Returns 'importer -> excluded' rows."""
    entries = [(name, path, excluded) for name, path, excluded in walk(root, inventory) if excluded is not None]
    js = {_stem(name): name for name, _, excluded in entries if excluded and name.endswith(JS_CODE)}
    py = {Path(name).stem: name for name, _, excluded in entries
          if excluded and name.endswith('.py') and Path(name).stem.isidentifier()}
    rows = []
    for name, path, excluded in entries:
        if excluded:
            continue
        if name.endswith(JS_CODE):
            text = path.read_bytes().decode('utf-8', 'replace')
            for _, specifier in JS_IMPORT.findall(text):
                target = _stem(os.path.normpath(os.path.join(os.path.dirname(name), specifier.split('?')[0])))
                if target in js:
                    rows.append('%s -> %s' % (name, js[target]))
        elif name.endswith('.py'):
            text = path.read_bytes().decode('utf-8', 'replace')
            for single, many in PY_IMPORT.findall(text):
                for module in (single,) if single else re.split(r'[ \t]*,[ \t]*', many):
                    if module.split('.')[-1] in py:
                        rows.append('%s -> %s' % (name, py[module.split('.')[-1]]))
    return sorted(set(rows))


def compare_inventory(root, pinned):
    """The plain reasons the inline literals at root differ from the pinned inventory; empty when they match."""
    expected = {entry['file']: entry['literals'] for entry in pinned['inventory']['files']}
    refused = []
    found = scan(root, pinned['inventory'], refused)
    failures = ['%s: a link or other non-regular entry under the C9 roots is refused, never skipped; %s.' % (name, REASON)
                for name in refused]
    failures += ['%s: a production file imports an excluded (test-only) path; %s.' % (row, REASON)
                 for row in excluded_imports(root, pinned['inventory'])]
    for name in sorted(set(expected) | set(found)):
        if name not in found:
            failures.append('%s: its pinned version literals are gone; %s.' % (name, REASON))
        elif name not in expected:
            failures.append('%s: new version literals %s are not in the C9 inventory; %s.'
                            % (name, json.dumps(found[name]), REASON))
        elif found[name] != expected[name]:
            changed = sorted(set(found[name].items()) ^ set(expected[name].items()))
            failures.append('%s: version literals changed %s; %s.' % (name, json.dumps(changed), REASON))
    return failures


def baseline_failures(raw):
    """The pinned list must be exactly the reviewed one: its bytes are bound to BASELINE_SHA256."""
    digest = sha256(raw).hexdigest()
    if digest == BASELINE_SHA256:
        return []
    return ['installer-store-versions-205.test.json is %s, not the reviewed %s; an edit of the C9 list changes '
            'BASELINE_SHA256 in the same reviewed commit; %s.' % (digest, BASELINE_SHA256, REASON)]


class StoreVersionTests(unittest.TestCase):
    def setUp(self):
        self.raw = PINNED.read_bytes()
        self.pinned = json.loads(self.raw)

    def test_named_store_versions_match_the_pinned_205_a_list(self):
        failures = compare(ROOT, self.pinned)
        self.assertEqual(failures, [], '\n'.join(failures))

    def test_pinned_list_is_closed_and_names_its_limit(self):
        self.assertEqual(set(self.pinned), {'schema', 'purpose', 'updateRule', 'constants', 'inventory'})
        self.assertEqual(self.pinned['schema'], 2)
        keys = [(entry['file'], entry['name']) for entry in self.pinned['constants']]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertGreaterEqual(len(keys), 11)
        inventory = self.pinned['inventory']
        self.assertEqual(set(inventory), {'roots', 'excluded', 'files'})
        self.assertEqual(inventory['roots'], ['server', 'shared', 'scripts', 'native'])
        self.assertTrue(inventory['excluded'] and all(set(row) == {'pattern', 'reason'} and row['reason']
                                                      for row in inventory['excluded']))
        files = [entry['file'] for entry in inventory['files']]
        self.assertEqual(files, sorted(set(files)))
        self.assertGreaterEqual(len(files), 150)
        for entry in self.pinned['constants'] + inventory['files']:
            with self.subTest(entry=entry['file']+' '+entry.get('name', '')):
                self.assertEqual(set(entry), {'file', 'name', 'value', 'since'} if 'name' in entry
                                 else {'file', 'literals', 'since'})
                # A deliberate change cites the gate that authorizes it; the gate document must exist.
                since = entry['since']
                self.assertTrue(since == BASELINE or (since.startswith(GATES) and since.endswith('.md')
                                                       and (ROOT/since).is_file()), since)

    def test_a_changed_missing_or_duplicated_constant_fails_with_the_c9_reason(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-store-versions-')
        self.addCleanup(scratch.cleanup)
        copy = Path(scratch.name)
        for entry in self.pinned['constants']:
            (copy/entry['file']).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/entry['file'], copy/entry['file'])
        self.assertEqual(compare(copy, self.pinned), [])

        def edit(name, old, new):
            path = copy/name
            text = path.read_text(encoding='utf-8')
            self.assertEqual(text.count(old), 1)
            path.write_text(text.replace(old, new), encoding='utf-8')
        edit('server/semanticRecall.ts', 'SEMANTIC_INDEX_VERSION = 2 as const;', 'SEMANTIC_INDEX_VERSION = 3 as const;')
        edit('shared/contracts/conversationSchema.ts', '[1, 2, 3, 4, 5, 6, 7] as const;', '[1, 2, 3, 4, 5, 6, 7, 8] as const;')
        edit('server/projects.ts', 'const SCHEMA_VERSION = 3 as const;', 'const SCHEMA_VERSION_RENAMED = 3 as const;')
        edit('server/knowledge.ts', 'const SCHEMA_VERSION = 1 as const;',
             'const SCHEMA_VERSION = 1 as const;\nconst SCHEMA_VERSION = 2 as const;')
        failures = compare(copy, self.pinned)
        self.assertEqual(len(failures), 4, failures)
        self.assertTrue(all(REASON in failure for failure in failures))
        self.assertTrue(any('server/semanticRecall.ts SEMANTIC_INDEX_VERSION changed from 2 to 3' in f for f in failures))
        self.assertTrue(any('CONVERSATION_SCHEMA_VERSIONS changed' in failure for failure in failures))
        self.assertTrue(any('server/projects.ts SCHEMA_VERSION: expected one declaration, found 0' in f for f in failures))
        self.assertTrue(any('server/knowledge.ts SCHEMA_VERSION: expected one declaration, found 2' in f for f in failures))
        (copy/'server/dataRoot.ts').unlink()
        self.assertTrue(any('server/dataRoot.ts LAYOUT_VERSION: the file is missing' in f for f in compare(copy, self.pinned)))

    def test_every_inline_version_literal_matches_the_pinned_inventory(self):
        # B6-F1: the inventory is the whole scan, not a hand-picked list; the stores the review named are in it.
        failures = compare_inventory(ROOT, self.pinned)
        self.assertEqual(failures, [], '\n'.join(failures))
        pinned = {entry['file']: entry['literals'] for entry in self.pinned['inventory']['files']}
        self.assertEqual(pinned['server/p3Custody.ts'].get('schema===1'), 1)
        self.assertEqual(pinned['server/p3InvitationCustody.ts'].get('version===1'), 2)
        self.assertIn('version!==2', pinned['server/contentLayout.ts'])
        self.assertIn('version===5', pinned['server/identityRemoteStore.ts'])
        self.assertIn('schemaVersion===1', pinned['server/stateIntegrity.ts'])
        for name in ('server/memory.ts', 'server/personalBioVault.ts', 'server/appleHealthGeneration.ts',
                     'server/assets.ts', 'server/continuity.ts', 'server/agentSessions.ts', 'server/modelLibrary.ts',
                     'server/ordinarySettings.ts', 'server/conversations.ts', 'server/codingWorkspace.ts', 'server/backup.ts'):
            with self.subTest(name=name):
                self.assertTrue(pinned.get(name))

    def test_a_changed_new_or_removed_inline_literal_fails_with_the_c9_reason(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-store-literals-')
        self.addCleanup(scratch.cleanup)
        copy = Path(scratch.name)
        for top in self.pinned['inventory']['roots']:
            shutil.copytree(ROOT/top, copy/top, symlinks=True)
        self.assertEqual(compare_inventory(copy, self.pinned), [])

        def edit(name, old, new):
            path = copy/name
            text = path.read_text(encoding='utf-8')
            self.assertEqual(text.count(old), 1, name)
            path.write_text(text.replace(old, new), encoding='utf-8')
        edits = {'server/p3Custody.ts': ('x.schema===1&&', 'x.schema===2&&'),
                 'server/p3InvitationCustody.ts': ("'networkRequirements'])&&v.version===1&&", "'networkRequirements'])&&v.version===2&&"),
                 'server/contentLayout.ts': ('||m.version!==2||', '||m.version!==3||'),
                 'server/identityRemoteStore.ts': ("if(value.version===5&&c?.kind==='device-key-v2')",
                                                   "if(value.version===6&&c?.kind==='device-key-v2')"),
                 'server/stateIntegrity.ts': ('item.schemaVersion === 1 &&', 'item.schemaVersion === 2 &&')}
        for name, (old, new) in edits.items():
            edit(name, old, new)
        (copy/'server/newHouseholdStore.ts').write_text('export const record = { formatVersion: 1 };\n', encoding='utf-8')
        (copy/'server/continuity.ts').write_text('export {};\n', encoding='utf-8')
        # A test-only file is outside the inventory by its listed exclusion.
        (copy/'server/newHouseholdStore.test.ts').write_text('const x = { version: 9 };\n', encoding='utf-8')
        failures = compare_inventory(copy, self.pinned)
        self.assertEqual(len(failures), 7, failures)
        self.assertTrue(all(REASON in failure for failure in failures))
        for name in edits:
            with self.subTest(name=name):
                self.assertTrue(any(failure.startswith(name+': version literals changed') for failure in failures))
        self.assertTrue(any(f.startswith('server/newHouseholdStore.ts: new version literals') for f in failures))
        self.assertTrue(any(f.startswith('server/continuity.ts: its pinned version literals are gone') for f in failures))

    def test_the_pinned_list_is_bound_to_the_reviewed_baseline_digest(self):
        # B6-F2: the baseline is held outside the editable JSON.
        self.assertEqual(baseline_failures(self.raw), [])
        # A coordinated edit (source and JSON value changed together, 'since' left at the baseline) fails here.
        edited = json.loads(self.raw)
        entry = next(row for row in edited['inventory']['files'] if row['file'] == 'server/p3Custody.ts')
        entry['literals'] = {**entry['literals'], 'schema===2': 1}
        del entry['literals']['schema===1']
        failures = baseline_failures(json.dumps(edited, indent=2).encode())
        self.assertEqual(len(failures), 1)
        self.assertIn('BASELINE_SHA256', failures[0])
        self.assertEqual(len(baseline_failures(self.raw+b'\n')), 1)

    def test_scripts_and_native_durable_formats_are_pinned(self):
        # Review B6c-1: scripts/ and native/ write durable formats that 205-A reads after a rollback (backup info,
        # floor history, apps-update request, launcher, update policy, maintenance journal, native records).
        inventory = self.pinned['inventory']
        self.assertEqual(inventory['roots'], ['server', 'shared', 'scripts', 'native'])
        patterns = {row['pattern'] for row in inventory['excluded']}
        for pattern in ('^native/(.+/)?tests/', '_test\\.go$'):
            self.assertIn(pattern, patterns)
        pinned = {entry['file']: entry['literals'] for entry in inventory['files']}
        for name, literal in (('scripts/backup-zeroos-data.sh', 'backup_schema=4'),
                              ('scripts/backup-zeroos-data.sh', 'backup_schema==3'),
                              ('scripts/installer_floor_history.py', 'tag:v2'),
                              ('scripts/installer_enrolled_floor_writer.py', 'schema==3'),
                              ('scripts/launcher.py', 'schema=1'),
                              ('scripts/installer_update_policy.py', 'schema:1'),
                              ('scripts/installer_maintenance_engine.py', 'journal_schema=1'),
                              ('native/zeroos/RememberedKeys.swift', 'version==1'),
                              ('server/backupCapture.ts', "backupSchemaVersion:'3'"),
                              ('server/identityRemoteStore.ts', 'tag:device-key-v2')):
            with self.subTest(name=name, literal=literal):
                self.assertIn(literal, pinned.get(name, {}))
        self.assertTrue(any(name.startswith('scripts/installer_apps_update') for name in pinned))
        # The limit sentence names exactly what stays out.
        for words in ('personal/', 'src/', 'expression', 'shape'):
            self.assertIn(words, __doc__)

    def test_the_review_probes_fail_c9(self):
        # Review B6c-2: every spelling the review proved unpinned now fails; a probe a grep cannot see is a stated
        # limit in the docstring (identityFormat.ts `? 10 :` sits in a variable without a version key).
        probes = [('server/backupCapture.ts', "backupSchemaVersion:'3'", "backupSchemaVersion:'5'"),
                  ('server/identityRemoteStore.ts', "'device-key-v2'", "'device-key-v3'"),
                  ('server/conversations.ts', '?7:', '?8:'),
                  ('server/identityRemoteStore.ts', 'Number(value.version)>=3', 'Number(value.version)>=6'),
                  ('server/contentLayout.ts', '[1,2].includes(v.version', '[1,2,3].includes(v.version'),
                  ('server/conversations.ts', 'Math.max(5,', 'Math.max(6,'),
                  ('server/backupConfiguration.ts', '(parsed.layoutVersion??1)', '(parsed.layoutVersion??2)'),
                  ('scripts/installer_floor_history.py', "root/'v2'", "root/'v3'"),
                  ('scripts/installer_update_policy.py', "'schema': 1", "'schema': 2")]
        # Only the probed files are copied, with their pinned rows, so each probe runs the real compare quickly.
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-store-probes-')
        self.addCleanup(scratch.cleanup)
        copy = Path(scratch.name)
        names = sorted({name for name, _, _ in probes})
        for name in names:
            (copy/name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/name, copy/name)
        inventory = self.pinned['inventory']
        pinned = {'inventory': {**inventory, 'files': [row for row in inventory['files'] if row['file'] in names]}}
        self.assertEqual(len(pinned['inventory']['files']), len(names))
        for top in inventory['roots']:
            (copy/top).mkdir(exist_ok=True)
        self.assertEqual(compare_inventory(copy, pinned), [])
        for name, old, new in probes:
            with self.subTest(name=name, probe=old):
                path = copy/name
                original = path.read_bytes()
                text = original.decode('utf-8')
                self.assertIn(old, text)
                path.write_text(text.replace(old, new, 1), encoding='utf-8')
                try:
                    failures = compare_inventory(copy, pinned)
                finally:
                    path.write_bytes(original)
                self.assertTrue(any(failure.startswith(name+': version literals changed') for failure in failures),
                                failures)

    def test_links_are_refused_and_no_production_file_imports_an_excluded_path(self):
        # Review B6c-4: a link under the roots fails instead of being skipped; the exclusions are checked claims.
        self.assertEqual(excluded_imports(ROOT, self.pinned['inventory']), [])
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-store-links-')
        self.addCleanup(scratch.cleanup)
        copy = Path(scratch.name)
        (copy/'server').mkdir()
        (copy/'shared').mkdir()
        (copy/'server/store.ts').write_text('export const record = { formatVersion: 1 };\n')
        (copy/'server/load.worker.ts').write_text('export const record = { formatVersion: 7 };\n')
        (copy/'server/support_test.py').write_text('SCHEMA = 7\n')
        (copy/'server/load.test.ts').write_text("import './load.worker.js';\n")
        inventory = {'roots': ['server', 'shared'], 'excluded': self.pinned['inventory']['excluded'],
                     'files': [{'file': 'server/store.ts', 'literals': {'formatVersion:1': 1}, 'since': BASELINE}]}
        pinned = {'inventory': inventory}
        self.assertEqual(compare_inventory(copy, pinned), [])
        (copy/'server/linked.ts').symlink_to('store.ts')
        (copy/'server/linked-folder').symlink_to(copy/'shared', target_is_directory=True)
        failures = compare_inventory(copy, pinned)
        self.assertEqual(len(failures), 2, failures)
        self.assertTrue(all('a link or other non-regular entry' in f and REASON in f for f in failures))
        self.assertEqual({f.split(':')[0] for f in failures}, {'server/linked.ts', 'server/linked-folder'})
        (copy/'server/linked.ts').unlink()
        (copy/'server/linked-folder').unlink()
        os.rmdir(copy/'shared')
        (copy/'shared').symlink_to(copy/'server', target_is_directory=True)
        self.assertEqual([f.split(':')[0] for f in compare_inventory(copy, pinned)], ['shared'])
        (copy/'shared').unlink()
        (copy/'shared').mkdir()
        importers = {'server/a.ts': "import { record } from './load.worker.js';\n",
                     'server/b.ts': "const worker = new URL('./load.worker.ts', import.meta.url);\n",
                     'server/c.ts': "const m = await import('./load.worker');\n",
                     'server/d.py': 'from support_test import SCHEMA\n'}
        for name, text in importers.items():
            (copy/name).write_text(text)
        rows = excluded_imports(copy, inventory)
        self.assertEqual(rows, ['server/a.ts -> server/load.worker.ts', 'server/b.ts -> server/load.worker.ts',
                                'server/c.ts -> server/load.worker.ts', 'server/d.py -> server/support_test.py'])
        failures = compare_inventory(copy, pinned)
        self.assertEqual(len(failures), 4, failures)
        self.assertTrue(all('imports an excluded (test-only) path' in f for f in failures))


def encoded(pinned):
    """The exact layout of installer-store-versions-205.test.json: one line per constant, exclusion and file."""
    row = lambda value: json.dumps(value, ensure_ascii=False)
    inventory = pinned['inventory']
    lines = ['{', '  "schema": %s,' % row(pinned['schema']), '  "purpose": %s,' % row(pinned['purpose']),
             '  "updateRule": %s,' % row(pinned['updateRule']), '  "constants": [',
             ',\n'.join('    '+row(entry) for entry in pinned['constants']), '  ],', '  "inventory": {',
             '    "roots": %s,' % row(inventory['roots']), '    "excluded": [',
             ',\n'.join('      '+row(entry) for entry in inventory['excluded']), '    ],', '    "files": [',
             ',\n'.join('      '+row(entry) for entry in inventory['files']), '    ]', '  }', '}']
    return ('\n'.join(lines)+'\n').encode('utf-8')


def regenerated(root, pinned):
    """The pinned list with its inventory rescanned at root. An unchanged entry keeps its 'since'; a new or changed
    one gets the 205-A baseline and, after 205-A, must cite its gate by hand (see updateRule)."""
    refused = []
    found = scan(root, pinned['inventory'], refused)
    if refused or excluded_imports(root, pinned['inventory']):
        raise SystemExit('Refused: links or excluded imports under the C9 roots; run the tests for the reasons.')
    since = {entry['file']: (entry['literals'], entry['since']) for entry in pinned['inventory']['files']}
    files = [{'file': name, 'literals': literals,
              'since': since[name][1] if since.get(name, (None,))[0] == literals else BASELINE}
             for name, literals in sorted(found.items())]
    return {**pinned, 'inventory': {**pinned['inventory'], 'files': files}}


if __name__ == '__main__':
    if sys.argv[1:] == ['--print-inventory']:
        pinned = json.loads(PINNED.read_text(encoding='utf-8'))
        rows = [{'file': name, 'literals': literals, 'since': BASELINE}
                for name, literals in scan(ROOT, pinned['inventory']).items()]
        print(json.dumps(rows, indent=2))
    elif sys.argv[1:] == ['--regenerate']:
        # Rebaseline (runbook): rewrite the JSON from the current tree, print the digest for BASELINE_SHA256.
        raw = encoded(regenerated(ROOT, json.loads(PINNED.read_text(encoding='utf-8'))))
        PINNED.write_bytes(raw)
        print('BASELINE_SHA256 = %r' % sha256(raw).hexdigest())
    else:
        unittest.main()
