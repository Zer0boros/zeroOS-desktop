"""REVIEW2 L7: package-source.sh leaves secrets, private keys and private configuration out of the zip.

Runs the real script. On a Mac it uses rsync and zip. Where either is missing, minimal stand-ins
implement the same exclusions (basename patterns and directory-only patterns ending in a slash)
and store source files and relative symlinks under the zeroOS archive root.
"""
import os, shutil, stat, struct, subprocess, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / 'package-source.sh'

RSYNC_SHIM = r'''#!/usr/bin/env python3
import fnmatch, os, re, shutil, sys
args = sys.argv[1:]; patterns = []; paths = []
i = 0
while i < len(args):
    a = args[i]
    if a == '--exclude': patterns.append(args[i + 1]); i += 2; continue
    if a.startswith('-'): i += 1; continue
    paths.append(a); i += 1
src, dst = paths
def excluded(rel, is_dir):
    for p in patterns:
        if p.endswith('/') and not is_dir: continue
        p = p.rstrip('/')
        if p.startswith('/'):
            # rsync: anchored at the transfer root; '*' and '?' never cross '/'; [..] classes as in fnmatch.
            g = ''.join('[^/]*' if c == '*' else '[^/]' if c == '?' else c if c in '[]' else re.escape(c) for c in p[1:])
            if re.fullmatch(g, rel): return True
            continue
        # rsync: an unanchored pattern with a '/' matches the trailing components at any directory boundary.
        parts = rel.split('/')
        if '/' in p and any(fnmatch.fnmatchcase('/'.join(parts[k:]), p) for k in range(len(parts))): return True
        if '/' not in p and fnmatch.fnmatchcase(os.path.basename(rel), p): return True
    return False
for top, dirs, files in os.walk(src):
    rel_top = os.path.relpath(top, src)
    rel = lambda n: n if rel_top == '.' else os.path.join(rel_top, n)
    dirs[:] = [d for d in dirs if not excluded(rel(d), True)]
    os.makedirs(os.path.join(dst, '' if rel_top == '.' else rel_top), exist_ok=True)
    for f in files:
        source = os.path.join(top, f)
        if excluded(rel(f), False):
            continue
        destination = os.path.join(dst, rel(f))
        if os.path.islink(source):
            link = os.readlink(source)
            if '--safe-links' in args and (os.path.isabs(link) or os.path.commonpath(
                    [os.path.realpath(src), os.path.realpath(source)]) != os.path.realpath(src)):
                continue
            os.symlink(link, destination)
        else:
            shutil.copy2(source, destination)
'''
ZIP_SHIM = r'''#!/usr/bin/env python3
import os, stat, sys, zipfile
out, src = [a for a in sys.argv[1:] if not a.startswith('-')]
parent = os.path.dirname(os.path.abspath(src))
with zipfile.ZipFile(out, 'w') as z:
    for top, dirs, files in os.walk(src):
        for f in files:
            path = os.path.join(top, f)
            name = os.path.relpath(path, parent)
            if os.path.islink(path):
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = (stat.S_IFLNK | 0o777) << 16
                z.writestr(entry, os.readlink(path))
            else:
                z.write(path, name)
'''

PLANTED = [
    'server/fixtures/practicalArchives/common-32.zip', 'server/fixtures/practicalArchives/sample.rar',
    '.ENV.test', 'nested/another.PEM', 'cert.Key', 'Receipts/export.json', 'RELATIVE-Home/notes.txt',
    'iOS/Phone.swift', 'native/IOS/App.swift', 'iPhone/Client.swift', 'Build/app.bin',
    'Phone.xcodeproj/project.pbxproj', 'App.xcworkspace/contents.xcworkspacedata',
    'native/Test.ipa', 'archives/Standalone.xcarchive', 'archives/Build.xcarchive/file.txt', 'dev/.NETRC', 'id_RSA',
    'receipts/sample.txt', 'relative-home/state.txt',
    '.env', '.env.local', 'server/.env.production', 'deploy/signing.pem', 'deploy/tls.key',
    'native/dist-cert.p12', 'native/AuthKey_TEST.p8', 'native/identity.pfx', 'native/build.keychain-db',
    'native/zeroos/DeviceKey.xcconfig', 'native/zer0/Local.xcconfig', 'native/Development.mobileprovision',
    'home/.ssh/id_ed25519', 'home/.ssh/id_rsa.pub', '.npmrc', 'nested/.npmrc', '.netrc',
    'src/._app.ts', 'unpacked/__MACOSX/._info',
    '.zeroos/owner.json', 'config/secrets/token.txt', 'config/.secrets/api.txt', 'state/private/vault.json',
]
KEPT = ['server/fixtures/practicalArchives/SYNTHETIC.json', 'src/zer0/build/BuildWorkspace.tsx', 'src/app.ts', 'src/tool.sh', 'server/index.ts', 'docs/environment.md', 'scripts/package-source.sh']


def extra_field_tags(data):
    tags = set()
    while data:
        tag, size = struct.unpack_from('<HH', data)
        tags.add(tag)
        data = data[4 + size:]
    return tags


class PackageSourceExcludesSecrets(unittest.TestCase):
    @unittest.skipUnless(shutil.which("git"), "Git required for checkout export")
    def test_checkout_exports_only_committed_bytes(self):
        with tempfile.TemporaryDirectory(prefix='source-commit-') as d:
            work = Path(d)
            repo = work / 'working copy'
            (repo / 'scripts').mkdir(parents=True)
            script = repo / 'scripts/package-source.sh'
            shutil.copy2(SCRIPT, script)
            # SLE-217 #60 (MED-3): package-source.sh runs the privacy gate, so the fixture repo carries the scanner files.
            for scanner in ('repository-privacy-gate.mjs', 'repository-privacy.mjs', 'repository-privacy-fixtures.json'):
                if (SCRIPT.parent / scanner).exists(): shutil.copy2(SCRIPT.parent / scanner, repo / 'scripts' / scanner)
            env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
            shims = work / 'bin'
            shims.mkdir()
            for name, body in (('rsync', RSYNC_SHIM), ('zip', ZIP_SHIM)):
                if shutil.which(name) is None:
                    (shims / name).write_text(body)
                    (shims / name).chmod(0o755)
            env.update(PATH=f'{shims}{os.pathsep}{env.get("PATH", "")}', TMPDIR=str(work),
                       GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
            def git(*args):
                subprocess.run(['git', '-C', str(repo), *args], env=env, check=True, capture_output=True)
            git('init', '-q')
            (repo / '.gitignore').write_text('receipts/\nrelative-home/\n')
            (repo / 'source.ts').write_text('reviewed')
            (repo / 'test.pem').write_text('synthetic')
            for rel in ('ios/Client.swift', 'Build/file', 'Phone.xcodeproj/project.pbxproj'):
                (repo / rel).parent.mkdir(exist_ok=True)
                (repo / rel).write_text('synthetic')
                git('add', '--', rel)
            git('add', '--', '.gitignore', 'source.ts', 'test.pem', 'scripts/package-source.sh')
            env.update(GIT_AUTHOR_DATE='2023-01-02T12:34:56Z', GIT_COMMITTER_DATE='2023-01-02T12:34:56Z')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
            (repo / 'source.ts').write_text('unreviewed')
            git('add', '--', 'source.ts')
            for rel in ['receipts/sample.txt', 'relative-home/demo', 'local-notes.txt', 'Phone.xcodeproj/project.pbxproj']:
                path = repo / rel
                path.parent.mkdir(exist_ok=True)
                path.write_text('synthetic')
            output = work / 'test.zip'
            subprocess.run(['/bin/sh', str(script), str(output)], env=env, check=True,
                           capture_output=True, timeout=60)
            with zipfile.ZipFile(output) as bundle:
                self.assertEqual(bundle.read('zeroOS/source.ts'), b'reviewed')
                if shutil.which('zip'):
                    expected = bundle.getinfo('zeroOS/scripts/package-source.sh').date_time
                    for entry in ('zeroOS/', 'zeroOS/.npmrc', 'zeroOS/.zeroos-source-package'):
                        self.assertEqual(bundle.getinfo(entry).date_time, expected, entry)
                self.assertFalse(any(bundle.read(i) == b'synthetic' for i in bundle.infolist()))

            # A redirected repository can point at an unrelated checkout.
            previous = output.read_bytes()
            (repo / '.git').rename(work / 'metadata')
            (repo / '.git').symlink_to(work / 'metadata', target_is_directory=True)
            for flags in ([], ['--reviewed-snapshot']):
                result = subprocess.run(['/bin/sh', str(script), *flags, str(output)], env=env,
                                        capture_output=True, timeout=60)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(output.read_bytes(), previous)

    def test_planted_secrets_are_absent_and_source_is_present(self):
        with tempfile.TemporaryDirectory(prefix='review2-l7-') as d:
            work = Path(d); repo = work / 'repo'; shims = work / 'bin'; shims.mkdir()
            for rel in PLANTED + KEPT:
                path = repo / rel; path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('PLANTED-PRIVATE\n' if rel in PLANTED else 'source\n')
            # Linked worktrees can carry a node_modules symlink rather than a directory.
            outside = work / 'private-development-files'
            outside.mkdir()
            credential = outside / 'private-dependency.txt'
            credential.write_text('PLANTED-PRIVATE\n')
            (repo / 'node_modules').symlink_to(outside, target_is_directory=True)
            (repo / 'development-file').symlink_to('../' + credential.relative_to(repo.parent).as_posix())
            (repo / 'src/node_modules').symlink_to('app.ts')
            (repo / 'src/source-link.ts').symlink_to('app.ts')
            shutil.copy2(SCRIPT, repo / 'scripts/package-source.sh')
            # SLE-217 #60 (MED-3): package-source.sh runs the privacy gate, so the fixture repo carries the scanner files.
            for scanner in ('repository-privacy-gate.mjs', 'repository-privacy.mjs', 'repository-privacy-fixtures.json'):
                if (SCRIPT.parent / scanner).exists(): shutil.copy2(SCRIPT.parent / scanner, repo / 'scripts' / scanner)
            for name, body in (('rsync', RSYNC_SHIM), ('zip', ZIP_SHIM)):
                if shutil.which(name) is None:
                    (shims / name).write_text(body); (shims / name).chmod(0o755)
            (repo / 'src/tool.sh').chmod(0o755)
            if os.uname().sysname == 'Darwin':
                # Supply deterministic Mac metadata at the stage consumed by the real archiver.
                # rsync can drop input xattrs, while the host can add its own to freshly copied files.
                wrapper = shims / 'zip'
                wrapper.write_text('#!/bin/sh\nset -eu\n/usr/bin/xattr -w local.zeroos.export-test PLANTED-PRIVATE zeroOS/src/app.ts\n'
                                   'exec /usr/bin/zip "$@"\n')
                wrapper.chmod(0o755)
            out = work / 'out' / 'source.zip'
            out.parent.mkdir()
            with zipfile.ZipFile(out, 'w') as previous:
                previous.writestr('old-private-entry', b'earlier export')
            env = dict(os.environ, PATH=f'{shims}{os.pathsep}{os.environ.get("PATH", "")}', TMPDIR=str(work))
            # No Git provenance means no implicit directory export, even if
            # an older archive is already at the destination.
            command = ['/bin/sh', str(repo / 'scripts/package-source.sh')]
            refused = subprocess.run([*command, str(out)], env=env, capture_output=True, timeout=60)
            self.assertNotEqual(refused.returncode, 0)
            with zipfile.ZipFile(out) as previous:
                self.assertEqual(previous.read('old-private-entry'), b'earlier export')
            marker = repo / '.zeroos-source-package'
            for value in (None, b'not a package', b'{"sourcePackage":1}'+bytes([0])):
                if value is not None:
                    marker.write_bytes(value)
                refused = subprocess.run([*command, '--reviewed-snapshot', str(out)], env=env,
                                         capture_output=True, timeout=60)
                self.assertNotEqual(refused.returncode, 0)
                with zipfile.ZipFile(out) as previous:
                    self.assertEqual(previous.read('old-private-entry'), b'earlier export')
            marker.write_text('{"sourcePackage":1}\n')
            result = subprocess.run([*command, '--reviewed-snapshot', str(out)], env=env,
                                    capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            names = {n for n in zipfile.ZipFile(out).namelist() if not n.endswith('/')}
            self.assertNotIn('zeroOS/node_modules', names)
            self.assertNotIn('zeroOS/development-file', names)
            self.assertNotIn('zeroOS/src/node_modules', names)
            for rel in KEPT:
                self.assertIn(f'zeroOS/{rel}', names)
            leaked = sorted(rel for rel in PLANTED if rel != '.npmrc' and f'zeroOS/{rel}' in names)
            self.assertEqual(leaked, [], 'private material entered the source package')
            with zipfile.ZipFile(out) as archive:
                self.assertFalse(any('__MACOSX' in Path(n).parts or Path(n).name.startswith('._')
                                     for n in archive.namelist()), 'source ZIP contains Mac filesystem sidecars')
                self.assertNotIn('old-private-entry', archive.namelist())
                # ZIP readers normally report only central fields. The per-file header can also carry UID/GID.
                with out.open('rb') as raw:
                    for entry in archive.infolist():
                        raw.seek(entry.header_offset)
                        header = raw.read(30)
                        self.assertEqual(header[:4], b'PK\x03\x04')
                        name_length, extra_length = struct.unpack_from('<HH', header, 26)
                        raw.seek(name_length, os.SEEK_CUR)
                        tags = extra_field_tags(entry.extra) | extra_field_tags(raw.read(extra_length))
                        self.assertFalse(tags & {0x000d, 0x5855, 0x7855, 0x7875}, 'ZIP contains Unix owner metadata')
                tool = archive.getinfo('zeroOS/src/tool.sh')
                self.assertEqual(stat.S_IMODE(tool.external_attr >> 16), 0o755)
                self.assertEqual(archive.read(tool), b'source\n')
                source_link = archive.getinfo('zeroOS/src/source-link.ts')
                self.assertTrue(stat.S_ISLNK(source_link.external_attr >> 16))
                self.assertEqual(archive.read(source_link), b'app.ts')
                self.assertEqual(archive.read('zeroOS/.npmrc'), b'offline=true\nupdate-notifier=false\naudit=false\n'
                                 b'fund=false\nregistry=http://127.0.0.1:9/\n')
                for n in names:
                    self.assertNotIn(b'PLANTED-PRIVATE', archive.read(n), n)


if __name__ == '__main__':
    unittest.main()
