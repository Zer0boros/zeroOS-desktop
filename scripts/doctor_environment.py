"""Opt-in OFF host/app observations; trusted requirements remain in existing source owners."""
import ast
import os
from pathlib import Path
import plistlib
import pwd
import re
import stat
import subprocess
from xml.parsers.expat import ExpatError

import bundle_signing
import environment_contract
import native_installation
import rollback_kit
from zeroos_doctor import ROOT, CONTRACT, CheckFailure, real_path, contained_link, inspect_inventory


APPLICATIONS = Path('/Applications')


def check(scope, status, code, **details):
    return dict(scope=scope, status=status, code=code, **details)


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,2}', value):
        raise ValueError('Version unavailable')
    parts = tuple(int(part) for part in value.split('.'))
    return parts + (0,) * (3 - len(parts))


def requirements(value, expected):
    """Read literal native Info.plist floors from the two already SHA-bound builders."""
    floors = []
    for key in ('controllerBuilder', 'viewerBuilder'):
        source = ROOT / value['sources'][key]['path']
        tree = ast.parse(source.read_text(encoding='utf-8'))
        values = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Dict):
                for field, literal in zip(node.keys, node.values):
                    if isinstance(field, ast.Constant) and field.value == 'LSMinimumSystemVersion':
                        values.add(ast.literal_eval(literal))
        if len(values) != 1:
            raise ValueError('Native minimum OS authority ambiguous')
        floor = values.pop()
        version(floor)
        floors.append(floor)
    if floors[0] != floors[1]:
        raise ValueError('Native minimum OS authorities disagree')
    return dict(platform=expected['node']['platform'], architecture=expected['node']['architecture'], minMacOS=floors[0])


def inspect_host(required, platform_info=None):
    scope = 'host-compatibility'
    try:
        observed = rollback_kit.platform_tuple() if platform_info is None else platform_info
        if not isinstance(observed, dict) or not all(isinstance(observed.get(k), str) for k in ('platform', 'architecture')):
            return check(scope, 'UNKNOWN', 'HOST_OBSERVATION_UNAVAILABLE')
        if observed['platform'] != required['platform']:
            return check(scope, 'FAIL', 'HOST_PLATFORM_MISMATCH')
        if observed['architecture'] != required['architecture']:
            return check(scope, 'FAIL', 'HOST_ARCHITECTURE_MISMATCH')
        try:
            actual = version(observed.get('ProductVersion'))
        except ValueError:
            return check(scope, 'UNKNOWN', 'HOST_VERSION_UNAVAILABLE')
        if actual < version(required['minMacOS']):
            return check(scope, 'FAIL', 'MACOS_TOO_OLD')
        return check(scope, 'PASS', 'HOST_COMPATIBLE', requirements=required,
                     observed={k: observed[k] for k in ('platform', 'architecture', 'ProductVersion')})
    except (OSError, subprocess.SubprocessError, ValueError):
        return check(scope, 'UNKNOWN', 'HOST_OBSERVATION_UNAVAILABLE')


def inspect_account(uid=None, home=None, environment_home=None):
    scope = 'host-account'
    try:
        uid = os.getuid() if uid is None else uid
        if type(uid) is not int:
            return check(scope, 'UNKNOWN', 'UID_UNAVAILABLE'), None
        if uid <= 0:
            return check(scope, 'FAIL', 'UID_FORBIDDEN'), None
        home = pwd.getpwuid(uid).pw_dir if home is None else home
        home = real_path(home, 'directory', 'HOME_MISSING')
        env_home = os.environ.get('HOME') if environment_home is None else environment_home
        if not env_home:
            return check(scope, 'FAIL', 'HOME_MISSING'), None
        if not Path(env_home).is_absolute() or Path(env_home) != home:
            return check(scope, 'FAIL', 'HOME_MISMATCH'), None
        return check(scope, 'PASS', 'ACCOUNT_VERIFIED', uid=uid, homeAuthority='uid-passwd'), home
    except CheckFailure as error:
        code = {'PATH_SYMLINK': 'HOME_SYMLINK', 'PATH_TYPE_MISMATCH': 'HOME_TYPE_MISMATCH'}.get(error.code, error.code)
        return check(scope, 'FAIL', code), None
    except KeyError:
        return check(scope, 'UNKNOWN', 'HOME_UNAVAILABLE'), None
    except OSError:
        return check(scope, 'UNKNOWN', 'HOME_UNREADABLE'), None
    except (TypeError, ValueError):
        return check(scope, 'UNKNOWN', 'HOME_UNAVAILABLE'), None


def bundle_topology(root):
    """Metadata only; stop escaping links before a plist read or OS signature verification."""
    bundle_directory(root, root)


def bundle_directory(root, directory):
    with os.scandir(directory) as entries:
        for entry in entries:
            path = Path(entry.path)
            item = entry.stat(follow_symlinks=False)
            if stat.S_ISLNK(item.st_mode):
                contained_link(root, path)
            elif stat.S_ISDIR(item.st_mode):
                bundle_directory(root, path)
            elif not stat.S_ISREG(item.st_mode):
                raise CheckFailure('APP_PATH_INVALID')


def inspect_application(key, app, identity, expected, required, value):
    scope = 'installed-' + key + '-identity'
    try:
        app = real_path(app, 'directory', 'APP_MISSING')
        bundle_topology(app)
        info = plistlib.loads(real_path(app / 'Contents/Info.plist', 'file', 'APP_METADATA_MISSING').read_bytes())
        if not isinstance(info, dict) or info.get('CFBundlePackageType') != 'APPL':
            raise CheckFailure('APP_METADATA_INVALID')
        for field, wanted, code in (('CFBundleIdentifier', identity, 'APP_IDENTIFIER_MISMATCH'),
                                    ('CFBundleVersion', expected['buildVersion'], 'APP_BUILD_VERSION_MISMATCH'),
                                    ('LSMinimumSystemVersion', required['minMacOS'], 'APP_MINIMUM_OS_MISMATCH')):
            if info.get(field) != wanted:
                raise CheckFailure(code)
        name = 'zeroos-controller.json' if key == 'controller' else 'zer0-release.json'
        binding_file = real_path(app / 'Contents/Resources' / name, 'file', 'APP_BINDING_MISSING')
        if binding_file.stat().st_size > 4096:
            raise CheckFailure('APP_BINDING_INVALID')
        binding = environment_contract.read_json(binding_file)
        fields = {'schema', 'releaseID', 'frontendDigest'}
        if key == 'controller':
            fields.update(('layout', 'runtimeInventorySha256', 'backendManifestSha256',
                           'controllerIntentsSha256', 'controllerStartupSha256'))
        try:
            environment_contract.object_fields(binding, fields)
            if type(binding['schema']) is not int or binding['schema'] != 2:
                raise ValueError('Binding schema invalid')
            for field in fields - {'schema', 'releaseID', 'layout'}:
                environment_contract.digest(binding[field])
        except (ValueError, TypeError):
            raise CheckFailure('APP_BINDING_INVALID')
        if binding['releaseID'] != expected['releaseID']:
            raise CheckFailure('APP_RELEASE_ID_MISMATCH')
        if binding['frontendDigest'] != expected['frontendDigest']:
            raise CheckFailure('APP_FRONTEND_DIGEST_MISMATCH')
        if key == 'controller':
            if binding['layout'] != 'application-support':
                raise CheckFailure('APP_BINDING_INVALID')
            if binding['runtimeInventorySha256'] != expected['runtimeInventorySha256']:
                raise CheckFailure('CONTROLLER_PROOF_BINDING_MISMATCH')
            if binding['controllerIntentsSha256'] != value['sources']['controllerIntents']['sha256']:
                raise CheckFailure('CONTROLLER_INTENTS_BINDING_MISMATCH')
        try:
            bundle_signing.verify_app(app)
        except subprocess.CalledProcessError:
            return check(scope, 'FAIL', 'SIGNATURE_VERIFICATION_FAILED')
        except (OSError, subprocess.SubprocessError):
            return check(scope, 'UNKNOWN', 'SIGNATURE_UNAVAILABLE')
        return check(scope, 'PASS', 'APPLICATION_VERIFIED', application=app.name,
                     signatureAssurance='STRICT_INTEGRITY_ONLY_NOT_NOTARIZATION')
    except CheckFailure as error:
        code = {'PATH_SYMLINK': 'APP_SYMLINK', 'PATH_TYPE_MISMATCH': 'APP_PATH_INVALID',
                'SYMLINK_ESCAPE': 'APP_SYMLINK_ESCAPE', 'SYMLINK_INVALID': 'APP_SYMLINK_INVALID'}.get(error.code, error.code)
        return check(scope, 'FAIL', code)
    except (OSError, RecursionError):
        return check(scope, 'UNKNOWN', 'APP_METADATA_UNREADABLE')
    except (ValueError, TypeError, plistlib.InvalidFileException, ExpatError):
        return check(scope, 'FAIL', 'APP_METADATA_INVALID')


def inspect_environment(profile, *, include_inventory=False, home=None, uid=None,
                        environment_home=None, platform_info=None, applications=None, contract=None):
    """All location/observation overrides are Python-only synthetic seams, never CLI discovery."""
    result = dict(schema=1, mode='off-environment', offState='OWNER_PRECONDITION_NOT_OBSERVED',
                  scope='off-environment-and-inventory' if include_inventory else 'off-environment-only')
    checks = {}
    try:
        if profile != 'installed':
            raise ValueError('Explicit installed profile required')
        value = environment_contract.read_json(CONTRACT) if contract is None else contract
        expected = environment_contract.validate_contract(value, profile, ROOT)
        required = requirements(value, expected)
    except (OSError, ValueError, TypeError, SyntaxError):
        checks['contract'] = check('expected-source-identity-only', 'FAIL', 'CONTRACT_INVALID')
    else:
        result['releaseID'] = expected['releaseID']
        checks['host'] = inspect_host(required, platform_info)
        checks['account'], selected_home = inspect_account(uid, home, environment_home)
        for key, name, identity in zip(('controller', 'viewer'), native_installation.APPS, native_installation.IDENTIFIERS):
            checks[key] = (inspect_application(key, (APPLICATIONS if applications is None else Path(applications)) / name,
                                               identity, expected, required, value)
                           if selected_home is not None else check('installed-' + key + '-identity', 'UNKNOWN', 'ACCOUNT_UNVERIFIED'))
        if include_inventory:
            checks['inventory'] = (inspect_inventory(profile, home=selected_home, contract=value) if selected_home is not None
                                   else check('installed-inventory-only', 'UNKNOWN', 'ACCOUNT_UNVERIFIED'))
    statuses = {item['status'] for item in checks.values()}
    status = 'FAIL' if 'FAIL' in statuses else 'UNKNOWN' if 'UNKNOWN' in statuses else 'PASS'
    code = {'FAIL': 'ENVIRONMENT_CHECK_FAILED', 'UNKNOWN': 'ENVIRONMENT_CHECK_UNKNOWN', 'PASS': 'ENVIRONMENT_VERIFIED'}[status]
    return dict(result, status=status, code=code, checks=checks)
