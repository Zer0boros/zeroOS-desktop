"""Prevent steady-state code from deriving the actual login from signed policy metadata."""
import ast
import os
from pathlib import Path
import tempfile
import unittest


CREDENTIAL_FIELDS = {'uid', 'account', 'home'}
POLICY_READERS = {'policy', 'identity_policy', 'validate_policy', 'production_policy'}
LEGACY_ONLY = {
    # Release tooling reads the pinned private predecessor solely to reject its data in a public file.
    ('installer_release_publication.py', '_private_terms'),
    ('identity_selection.py', '_validate_legacy_policy'),
    ('identity_selection.py', '_preview_account'),
    ('qualification.py', 'validate_policy'),  # ZeroOSQualification has its own schema.
    ('qualification.py', 'context'),
    ('qualification.py', 'config_path'),
}


def field(access):
    if isinstance(access, ast.Subscript):
        key = access.slice
        if isinstance(key, ast.Index):  # Python 3.9 also accepts the older AST shape.
            key = key.value
        return key.value if isinstance(key, ast.Constant) else None
    if (isinstance(access, ast.Call) and isinstance(access.func, ast.Attribute) and access.func.attr == 'get'
            and access.args and isinstance(access.args[0], ast.Constant)):
        return access.args[0].value
    return None


NESTED_SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
POLICY_NAMES = {'policy', 'identity', 'p', 'v'}


def policy_reads(path):
    def inspect(scope, label, inherited):
        if (path.name, label) in LEGACY_ONLY:
            return
        nodes, scopes = [], []

        def collect(node):
            nodes.append(node)
            for child in ast.iter_child_nodes(node):
                if isinstance(child, NESTED_SCOPES):
                    scopes.append(child)
                else:
                    collect(child)

        collect(scope)
        names = inherited | POLICY_NAMES

        def from_policy(expression):
            if isinstance(expression, ast.Name):
                return expression.id in names
            if field(expression) == 'identity':
                return True
            if isinstance(expression, ast.NamedExpr):
                return from_policy(expression.value)
            if isinstance(expression, ast.Call):
                target = expression.func
                return ((isinstance(target, ast.Name) and target.id in POLICY_READERS)
                        or (isinstance(target, ast.Attribute) and target.attr in POLICY_READERS))
            return False

        def bind(target, expression):
            if isinstance(target, ast.Name) and from_policy(expression):
                names.add(target.id)
            elif (isinstance(target, (ast.Tuple, ast.List)) and isinstance(expression, (ast.Tuple, ast.List))
                    and len(target.elts) == len(expression.elts)):
                for part, value in zip(target.elts, expression.elts):
                    bind(part, value)

        while True:
            before = len(names)
            for node in nodes:
                if isinstance(node, ast.Assign):
                    for target in node.targets:
                        bind(target, node.value)
                elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)):
                    bind(node.target, node.value)
                elif isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension)):
                    if isinstance(node.iter, (ast.GeneratorExp, ast.ListComp, ast.SetComp)):
                        bind(node.target, node.iter.elt)
                    elif isinstance(node.iter, (ast.Tuple, ast.List, ast.Set)):
                        for element in node.iter.elts:
                            bind(node.target, element)
            if len(names) == before:
                break
        for read in nodes:
            if field(read) in CREDENTIAL_FIELDS:
                value = read.value if isinstance(read, ast.Subscript) else read.func.value
                if from_policy(value):
                    yield path.name, label, read.lineno
        for nested in scopes:
            yield from inspect(nested, getattr(nested, 'name', '<lambda>'), names)

    module = ast.parse(path.read_bytes(), filename=path.name)
    yield from inspect(module, '<module>', set())


def scan(directory):
    return sorted(row for path in directory.glob('*.py')
                  if not path.name.endswith('.test.py') and path.name != 'login_binding.py'
                  for row in policy_reads(path))


class PolicyReadBoundary(unittest.TestCase):
    def test_steady_state_modules_have_no_package_login_reads(self):
        self.assertEqual(scan(Path(__file__).parent), [])

    def test_policy_reads_in_all_modules_and_binding_forms(self):
        cases = {
            'unlisted_parameter': "def inspect(policy): return policy['home']",
            'new_module': "def inspect(identity): return identity.get('uid')",
            'module_scope': "alias = profile['identity']; result = alias['account']",
            'lambda': "reader = lambda policy: policy['uid']",
            'tuple_assignment': "def inspect(profile):\n    alias, unused = profile['identity'], 0\n    return alias['uid']",
            'iteration': "def inspect(profiles):\n    for alias in (p['identity'] for p in profiles):\n        return alias['home']",
            'assignment_expression': "def inspect(profile):\n    if (alias := profile['identity']): return alias['account']",
        }
        with tempfile.TemporaryDirectory(prefix='zeroos-policy-scan-') as scratch:
            for name, source in cases.items():
                (Path(scratch)/f'{name}.py').write_text(source)
            self.assertEqual([file for file, _, _ in scan(Path(scratch))],
                             sorted(f'{name}.py' for name in cases))

    def test_exact_611d069_is_the_negative_control(self):
        legacy = os.environ.get('ZEROOS_LOGIN_POLICY_LEGACY_SCRIPTS')
        if not legacy:
            with tempfile.TemporaryDirectory(prefix='zeroos-policy-scan-') as scratch:
                source = Path(scratch)/'synthetic.py'
                source.write_text('def inspect(profile):\n    alias = profile[\"identity\"]\n    return alias.get(\"account\"), alias[\"home\"]\n')
                self.assertEqual(len(scan(Path(scratch))), 2)
            return
        expected = {
            ('identity_selection.py', 'validate_policy'), ('identity_selection.py', '_select'),
            ('installer_apply.py', '_verify_recovery_destination'), ('installer_fresh.py', 'verified_inputs'),
            ('installer_plan.py', '_inspect_pair'), ('installer_production_issuer.py', '_packages'),
            ('native_installation.py', 'qualification_destination'), ('prepare-coding-preview.py', 'checked_pair'),
            ('qualification.py', 'production_context'),
        }
        self.assertTrue(expected <= {(file, scope) for file, scope, _ in scan(Path(legacy))})


if __name__ == '__main__':
    unittest.main()
