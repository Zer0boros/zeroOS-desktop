"""One path grammar for the installer’s disposable test roots."""
import json
import os
from pathlib import Path
import re
import pwd
import stat


TREE = Path('/private/tmp')
OWNER_LAB_DIRECTORY = Path('Library/Application Support/zeroOS-Installer-Qualification')
OWNER_LAB_MARKER = 'owner-lab.json'
COMPONENT_ROOT = re.compile(r'zeroos-component-test-[A-Za-z0-9_-]{6,60}\Z')
MAINTENANCE_ROOT = re.compile(r'zeroos-maintenance-test-[A-Za-z0-9_-]{6,50}\Z')
MAINTENANCE_CUSTODY_ROOT = re.compile(r'zeroos-maintenance-test-[a-f0-9]{16}\Z')
PROJECTION_ROOT = re.compile(r'zeroos-(?:validate-safe|launcher-projection)-[A-Za-z0-9_-]{6,50}\Z')


def _test_root(value, pattern, *, parent=TREE):
    root = Path(value)
    if os.fspath(value) != str(root) or root.parent != parent or not pattern.fullmatch(root.name) or os.getuid() == 0:
        raise ValueError('Choose the private disposable test root.')
    entry = root.lstat()
    if (root.resolve(strict=True) != root or not stat.S_ISDIR(entry.st_mode)
            or stat.S_IMODE(entry.st_mode) != 0o700 or entry.st_uid != os.getuid()):
        raise ValueError('The disposable test root is unavailable or unsafe.')
    return root


def component_test_root(value):
    return _test_root(value, COMPONENT_ROOT)


def maintenance_test_root(value):
    return _test_root(value, MAINTENANCE_ROOT)


def owner_qualification_parent():
    parent = Path(pwd.getpwuid(os.getuid()).pw_dir)/OWNER_LAB_DIRECTORY
    return _test_root(parent,re.compile(re.escape(parent.name)),parent=parent.parent)

def owner_qualification_run(value):
    parent = owner_qualification_parent()
    return _test_root(value,MAINTENANCE_CUSTODY_ROOT,parent=parent)


def owner_qualification_case_parent(value):
    parent = Path(value)
    run = owner_qualification_run(parent.parent)
    return _test_root(parent,re.compile('cases'),parent=run)


def maintenance_custody_test_root(value):
    parent = Path(value).parent
    if parent!=TREE:
        parent = owner_qualification_case_parent(parent)
    return _test_root(value,MAINTENANCE_CUSTODY_ROOT,parent=parent)


def projection_test_root(value):
    return _test_root(value, PROJECTION_ROOT)


def _scope_swift(name, pattern, parent=TREE):
    grammar = r'\A' + pattern.pattern.removesuffix(r'\Z') + r'\z'
    return ('// Generated from the disposable fixture root rules.\n'
            f'enum {name} {{\n'
            f'    static let parent = {json.dumps(str(parent))}\n'
            f'    static let name = {json.dumps(grammar)}\n'
            '}\n')


def component_scope_swift():
    """Generate the Swift/ICU spelling of the same closed component root grammar."""
    return _scope_swift('ComponentScopeRules', COMPONENT_ROOT)


def maintenance_custody_scope_swift(*, owner_cases=None):
    """Generate the rules used by the component and signed custody fixture checks."""
    parent = TREE if owner_cases is None else owner_qualification_case_parent(owner_cases)
    return component_scope_swift() + _scope_swift('MaintenanceCustodyScopeRules', MAINTENANCE_CUSTODY_ROOT,parent)


def scope_names_javascript():
    """Encode the name rules consumed by the Node fixture guards."""
    names = {key: rule.pattern.removesuffix(r'\Z')
             for key, rule in (('maintenance', MAINTENANCE_ROOT), ('projection', PROJECTION_ROOT))}
    return 'const scopeNames = Object.freeze(' + json.dumps(names, separators=(',', ':')) + ');'
