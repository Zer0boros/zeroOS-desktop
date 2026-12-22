"""Read-only OFF-mode installed inventory verification; no lifecycle or health claims."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat

import environment_contract
import native_installation
from rollback_kit import inventory_digest


ROOT = Path(__file__).resolve().parents[1]
CONTRACT = ROOT / 'scripts/environment-contracts/installed-run56-v1.json'
SCOPE = 'installed-inventory-only'


class CheckFailure(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def real_path(path, kind, missing):
    """Reject symlink ancestors before opening or listing a selected path."""
    path = Path(os.path.abspath(path))
    for part in [*reversed(path.parents), path]:
        try:
            item = part.lstat()
        except FileNotFoundError:
            raise CheckFailure(missing)
        if stat.S_ISLNK(item.st_mode):
            raise CheckFailure('PATH_SYMLINK')
        wanted = stat.S_ISREG if part == path and kind == 'file' else stat.S_ISDIR
        if not wanted(item.st_mode):
            raise CheckFailure('PATH_TYPE_MISMATCH')
    return native_installation.regular(path) if kind == 'file' else native_installation.directory(path)


def contained_link(root, path):
    """Resolve relative links one component at a time, never touching an outside target."""
    pending = list(path.relative_to(root).parts)
    parts = []
    links = 0
    while pending:
        part = pending.pop(0)
        if part == '.':
            continue
        if part == '..':
            if not parts:
                raise CheckFailure('SYMLINK_ESCAPE')
            parts.pop()
            continue
        candidate = root.joinpath(*parts, part)
        try:
            item = candidate.lstat()
        except FileNotFoundError:
            raise CheckFailure('SYMLINK_INVALID')
        if stat.S_ISLNK(item.st_mode):
            target = Path(os.readlink(candidate))
            links += 1
            if target.is_absolute():
                raise CheckFailure('SYMLINK_ESCAPE')
            if links > 40:
                raise CheckFailure('SYMLINK_INVALID')
            pending = list(target.parts) + pending
        else:
            parts.append(part)


def operational_spec(name, rows):
    """Closed topology from launcher.py, raw_log_retention.py and CPython's cache writer.

    tuple: category, directory, private. Contents of operational files are opaque.
    Every shipped entry is checked separately even inside these trees.
    """
    runtime = '.zeroos-runtime/'
    if name.startswith(runtime):
        leaf = name[len(runtime):]
        if leaf in ('launcher.lock', 'launcher.pid', 'api.pid', 'ui.pid',
                    'startup-timing.log', 'api-startup.log', 'ui-startup.log'):
            return '.zeroos-runtime', False, False
        # 206 route 2: the name service child's status and its "found before" memory (scripts/zeroos_dns.py),
        # each with its atomic-replace temporary.
        if leaf in ('private-dns.json', 'private-dns-seen.json') or re.fullmatch(r'\.private-dns(?:-seen)?\.json\.[0-9]{1,10}\.tmp', leaf):
            return '.zeroos-runtime', False, False
        if leaf in ('raw-launch-attempts', 'startup-captures'):
            return '.zeroos-runtime', True, leaf == 'raw-launch-attempts'
        attempt = r'attempt-(-?(?:0|[1-9][0-9]*))-[A-Za-z0-9_-]{1,64}'
        raw = 'raw-launch-attempts/'
        if leaf.startswith(raw):
            tail = leaf[len(raw):]
            if tail == 'latest.json' or re.fullmatch(r'\.latest\.json\.[A-Za-z0-9_-]{1,64}\.tmp', tail):
                return '.zeroos-runtime', False, True
            if re.fullmatch(attempt, tail):
                return '.zeroos-runtime', True, True
            if re.fullmatch(attempt + r'/(api-tail|ui-tail)', tail):
                return '.zeroos-runtime', True, True
            if re.fullmatch(attempt + r'/(api\.log|ui\.log|attempt\.json|\.attempt\.json\.[A-Za-z0-9_-]{1,64}\.tmp|(api-tail|ui-tail)/[0-9]{20}\.raw)', tail):
                return '.zeroos-runtime', False, True
        if re.fullmatch(r'startup-captures/attempt-[a-z0-9_]{8}', leaf):
            return '.zeroos-runtime', True, True
        if re.fullmatch(r'startup-captures/attempt-[a-z0-9_]{8}/(launcher|api|ui)\.jsonl', leaf):
            return '.zeroos-runtime', False, False
    if name == 'server/__pycache__':
        return 'server/__pycache__', True, False
    match = re.fullmatch(r'server/__pycache__/([A-Za-z_][A-Za-z0-9_]*)\.cpython-[0-9]{2,3}(?:\.opt-[12])?\.pyc', name)
    if match and rows.get('server/' + match[1] + '.py', {}).get('type') == 'file':
        return 'server/__pycache__', False, False
    return None


def proof_rows(data):
    value = json.loads(data)
    environment_contract.object_fields(value, ('schema', 'files', 'digest'))
    rows = value['files']
    if type(value['schema']) is not int or value['schema'] != 1 or not isinstance(rows, list) or not rows:
        raise ValueError('Invalid inventory proof')
    if inventory_digest(rows) != environment_contract.digest(value['digest']):
        raise ValueError('Inventory digest differs')
    paths = {}
    for row in rows:
        environment_contract.object_fields(row, ('path', 'type', 'mode', 'bytes'), ('sha256', 'target'))
        name = row['path']
        if (not isinstance(name, str) or (name != '.' and
                (not name or any(p in ('', '.', '..') for p in name.split('/')) or name.startswith('/')))
                or name in paths or row['type'] not in ('file', 'directory', 'symlink')
                or type(row['mode']) is not int or not 0 <= row['mode'] <= 0o7777):
            raise ValueError('Invalid inventory row')
        if row['type'] != 'directory':
            environment_contract.digest(row.get('sha256'))
        if row['type'] == 'symlink' and not isinstance(row.get('target'), str):
            raise ValueError('Invalid inventory link')
        paths[name] = row
    if paths.get('.', {}).get('type') != 'directory':
        raise ValueError('Missing root inventory row')
    return paths


def preflight_runtime(root, rows):
    """Metadata-only post-use topology; existing immutable_runtime checks shipped bytes."""
    extras = {'.zeroos-runtime': 0, 'server/__pycache__': 0}
    count = 0
    def visit(directory):
        nonlocal count
        with os.scandir(directory) as entries:
            for entry in entries:
                count += 1
                if count > len(rows) + 10000:
                    raise CheckFailure('RUNTIME_INVENTORY_BOUND')
                path = Path(entry.path)
                name = path.relative_to(root).as_posix()
                item = entry.stat(follow_symlinks=False)
                if stat.S_ISLNK(item.st_mode):
                    contained_link(root, path)
                if name not in rows:
                    spec = operational_spec(name, rows)
                    if spec is None:
                        raise CheckFailure('UNEXPECTED_RUNTIME_CONTENT')
                    category, directory_expected, private = spec
                    wanted = stat.S_ISDIR if directory_expected else stat.S_ISREG
                    mode = stat.S_IMODE(item.st_mode)
                    if (not wanted(item.st_mode) or item.st_uid != os.getuid()
                            or (not directory_expected and item.st_nlink != 1)
                            or mode & (0o7000 if directory_expected else 0o7111)
                            or (private and mode != (0o700 if directory_expected else 0o600))):
                        raise CheckFailure('UNSAFE_OPERATIONAL_ARTIFACT')
                    extras[category] += 1
                elif rows[name]['type'] == 'file' and stat.S_ISREG(item.st_mode) and item.st_nlink != 1:
                    raise CheckFailure('IMMUTABLE_RUNTIME_MISMATCH')
                elif rows[name]['type'] == 'directory' and not stat.S_ISDIR(item.st_mode):
                    raise CheckFailure('IMMUTABLE_RUNTIME_MISMATCH')
                if stat.S_ISDIR(item.st_mode):
                    visit(path)
    visit(root)
    return extras


def inspect_inventory(profile, *, home=None, contract=None):
    """Synthetic seams are Python-only; CLI always uses the trusted checkout and UID home."""
    result = {'schema': 1, 'scope': SCOPE, 'mode': 'off-inventory',
              'offState': 'OWNER_PRECONDITION_NOT_OBSERVED'}
    if profile != 'installed':
        return dict(result, status='FAIL', code='UNSUPPORTED_PROFILE')
    try:
        value = environment_contract.read_json(CONTRACT) if contract is None else contract
        expected = environment_contract.validate_contract(value, 'installed', ROOT)
    except (OSError, ValueError, TypeError, RecursionError):
        return dict(result, status='FAIL', code='CONTRACT_INVALID')
    identifier = expected['releaseID']
    anchor = expected['runtimeInventorySha256']
    result.update(releaseID=identifier, runtimeInventorySha256=anchor)
    try:
        if home is None:
            home = pwd.getpwuid(os.getuid()).pw_dir
        home = real_path(home, 'directory', 'INSTALLATION_PATH_MISSING')
        releases = home / native_installation.SUPPORT / 'releases'
        proof = real_path(releases / (identifier + '.inventory.json'), 'file', 'PROOF_MISSING')
        if proof.stat().st_size > 16 * 1024 * 1024:
            raise CheckFailure('PROOF_INVALID')
        data = proof.read_bytes()
        if hashlib.sha256(data).hexdigest() != anchor:
            raise CheckFailure('PROOF_FINGERPRINT_MISMATCH')
        try:
            rows = proof_rows(data)
        except (ValueError, TypeError, KeyError):
            raise CheckFailure('PROOF_INVALID')
        root = real_path(releases / identifier, 'directory', 'RUNTIME_MISSING')
        extras = preflight_runtime(root, rows)
        backend = environment_contract.read_json(real_path(root / 'backend-release.json', 'file', 'RUNTIME_ENTRY_MISSING'))
        profile_path = value['sources']['releaseProfile']['path']
        release = environment_contract.read_json(real_path(root / profile_path, 'file', 'RUNTIME_ENTRY_MISSING'))
        if (not isinstance(backend, dict) or not isinstance(release, dict)
                or backend.get('releaseID') != identifier or release.get('releaseID') != identifier):
            raise CheckFailure('RELEASE_ID_MISMATCH')
        if hashlib.sha256((root / profile_path).read_bytes()).hexdigest() != value['sources']['releaseProfile']['sha256']:
            raise CheckFailure('RELEASE_PROFILE_MISMATCH')
        try:
            native_installation.immutable_runtime(root, proof)
        except native_installation.InstallationError:
            raise CheckFailure('IMMUTABLE_RUNTIME_MISMATCH')
        if 'shared/contracts/contentLayout.json' in rows or 'content-layout-capabilities.json' in rows:
            from content_layout import reader_capability
            result['contentReader']=reader_capability(root)
        if proof.read_bytes() != data:
            return dict(result, status='UNKNOWN', code='INVENTORY_CHANGED_DURING_CHECK')
        return dict(result, status='PASS', code='INVENTORY_VERIFIED',
                    inventoryEntries=len(rows), operationalExtras=extras)
    except CheckFailure as error:
        return dict(result, status='FAIL', code=error.code)
    except FileNotFoundError:
        return dict(result, status='FAIL', code='RUNTIME_ENTRY_MISSING')
    except KeyError:
        return dict(result, status='UNKNOWN', code='HOME_UNAVAILABLE')
    except (OSError, RecursionError):
        return dict(result, status='UNKNOWN', code='INVENTORY_UNREADABLE')
    except (ValueError, TypeError):
        return dict(result, status='FAIL', code='RUNTIME_METADATA_INVALID')


def exit_code(result):
    return {'PASS': 0, 'WARN': 0, 'FAIL': 1, 'UNKNOWN': 3}[result['status']]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', choices=('installed',), required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--environment', action='store_true', help='Opt in to OFF host and installed application checks')
    mode.add_argument('--ready', action='store_true', help='Opt in to attributed READY endpoint observations')
    mode.add_argument('--release-preflight', action='store_true', help='Current-source/installed post-use/OFF report; unobserved release prerequisites stay UNKNOWN')
    mode.add_argument('--history', action='store_true', help='Read bounded existing operational history only')
    parser.add_argument('--map', action='store_true', help='Present source-declared topology; observe only with an explicit supported mode')
    parser.add_argument('--map-file', type=Path, help='Explicit versioned checkout map; source-only, without observation modes')
    parser.add_argument('--include-inventory', action='store_true', help='Also run the accepted inventory checker with --environment')
    parser.add_argument('--release-package', type=Path, help='Pristine package for independently pinned qualification preflight')
    parser.add_argument('--release-package-sha', help='Independently verified installation-package.json SHA256')
    parser.add_argument('--key-helper-identity', help='Previously recorded helper SHA256:CDHash')
    args = parser.parse_args()
    if any((args.release_package, args.release_package_sha, args.key_helper_identity)) and not args.release_preflight:
        parser.error('Release trust arguments require --release-preflight')
    if bool(args.release_package) != bool(args.release_package_sha):
        parser.error('--release-package and --release-package-sha are required together')
    if args.map_file is not None and (not args.map or args.environment or args.ready or args.history or args.release_preflight or args.include_inventory):
        parser.error('--map-file requires --map alone, without observation modes')
    if args.include_inventory and not args.environment:
        parser.error('--include-inventory requires --environment')
    if args.map:
        if args.history or args.release_preflight:
            parser.error('--map does not project historical records as component states')
        from system_map import inspect_map, render_map
        options = dict(observation_mode='ready' if args.ready else 'environment' if args.environment else None,
                       include_inventory=args.include_inventory)
        if args.map_file is not None:
            options['map_path'] = args.map_file
        result = inspect_map(args.profile, **options)
        print(render_map(result))
        return exit_code(result)
    if args.release_preflight:
        from release_preflight import inspect_release_preflight
        result = inspect_release_preflight(package=args.release_package, package_sha=args.release_package_sha, expected_helper=args.key_helper_identity)
    elif args.history:
        from doctor_history import inspect_history
        result = inspect_history(args.profile)
    elif args.ready:
        from doctor_ready import inspect_ready
        result = inspect_ready(args.profile)
    elif args.environment:
        from doctor_environment import inspect_environment
        result = inspect_environment(args.profile, include_inventory=args.include_inventory)
    else:
        result = inspect_inventory(args.profile)
    print(json.dumps(result, sort_keys=True, indent=2))
    return exit_code(result)


if __name__ == '__main__':
    raise SystemExit(main())
