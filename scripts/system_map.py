"""Source-declared topology and scoped presentation; never runtime configuration."""
import hashlib
import json
from pathlib import Path
import re

import environment_contract
from zeroos_doctor import ROOT, CONTRACT

MAP_PATH = 'docs/infrastructure/system-map-v1.json'
RELATIONS = ('calls', 'owns', 'observes', 'depends_on')
BINDINGS = {
    'ready': {'supervisor-api': ('api', 'supervisor-health-observation'),
              'frontend': ('frontend', 'frontend-identity-observation')},
    'environment': {'controller': ('controller', 'installed-controller-identity'),
                    'zer0-viewer': ('viewer', 'installed-viewer-identity'),
                    'installed-runtime': ('inventory', 'installed-inventory-only')},
}
CONTEXT = {'host': 'host-compatibility', 'account': 'host-account',
           'contract': 'expected-source-identity-only', 'release': 'release-executable-identity'}


def read_map(map_path=None):
    path = ROOT / MAP_PATH if map_path is None else Path(map_path)
    if not path.is_absolute():
        path = ROOT / path
    if (path.resolve(strict=True) != path or not path.is_file()
            or ROOT / 'docs/infrastructure' not in path.parents):
        raise ValueError('Map must be a regular infrastructure document in this checkout')
    return environment_contract.read_json(path)


def text(value):
    if not isinstance(value, str) or not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError('Invalid map text')
    return value


def validate_map(value, profile, root):
    """Validate documentation citations; executable identities stay in their existing owners."""
    fields = environment_contract.object_fields
    fields(value, ('schema', 'id', 'authority', 'environmentContract', 'sources', 'components', 'relationships'))
    schema = value['schema']
    if (type(schema) is not int or schema not in (1, 2) or value['id'] != 'zeroos-system-map-v' + str(schema)
            or value['authority'] != 'documentation-only' or profile != 'installed'
            or (schema == 1 and value['environmentContract'] != CONTRACT.relative_to(ROOT).as_posix())
            or (schema == 2 and (not isinstance(value['environmentContract'], str) or not re.fullmatch(
                r'scripts/environment-contracts/installed-run[1-9][0-9]*-v2\.json', value['environmentContract'])))):
        raise ValueError('Invalid map identity')
    root = Path(root).resolve(strict=True)
    contract = environment_contract.read_json(root / value['environmentContract'])
    if contract.get('schema') != schema:
        raise ValueError('Map/contract schema mismatch')
    expected = environment_contract.validate_contract(contract, profile, root)
    if schema == 2 and value['environmentContract'] != 'scripts/environment-contracts/installed-' + expected['releaseID'].split('-')[1] + '-v2.json':
        raise ValueError('Map/contract release mismatch')
    expected['launchProfile'] = contract['launchProfile']
    if not isinstance(value['sources'], dict) or not value['sources']:
        raise ValueError('Missing source citations')
    contents = {}
    for relative, fingerprint in value['sources'].items():
        text(relative)
        if Path(relative).is_absolute() or any(p in ('', '.', '..') for p in relative.split('/')):
            raise ValueError('Invalid source citation path')
        path = root / relative
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError('Missing or substituted source')
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != environment_contract.digest(fingerprint):
            raise ValueError('Source citation drift')
        contents[relative] = data.decode('utf-8')
    if not isinstance(value['components'], list) or not value['components']:
        raise ValueError('Missing components')
    ids = set()
    for component in value['components']:
        fields(component, ('id', 'name', 'owner', 'role', 'sources'), ('launch',))
        identifier = text(component['id'])
        if not re.fullmatch('[a-z][a-z0-9-]*', identifier) or identifier in ids:
            raise ValueError('Invalid component identity')
        ids.add(identifier)
        text(component['name'])
        text(component['role'])
        refs = component['sources']
        if (not isinstance(refs, list) or not refs or any(not isinstance(p, str) or p not in contents for p in refs)
                or len(set(refs)) != len(refs) or component['owner'] not in refs):
            raise ValueError('Invalid component owner/citations')
        if 'launch' in component:
            launch = component['launch']
            fields(launch, ('role', 'portSource'))
            owners = {
                'server/index.ts': ('api', r'const PORT = Number\(process\.env\.ZEROOS_API_PORT \?\? ([0-9]+)\)'),
                'native/zer0/FrontendServer.swift': ('ui', r'let listener = try Self\.bindLoopback\(port: ([0-9]+)\)'),
            }
            source = launch['portSource']
            if source not in owners or source not in refs or launch['role'] != owners[source][0]:
                raise ValueError('Role/source ownership drift')
            matches = re.findall(owners[source][1], contents[source])
            if len(matches) != 1 or launch['role'] not in expected['roles']:
                raise ValueError('Role binding unavailable')
            port = expected['ports'][expected['roles'].index(launch['role'])]
            if int(matches[0]) != port:
                raise ValueError('Profile/bind-port drift')
    if not isinstance(value['relationships'], list):
        raise ValueError('Invalid relationships')
    seen = set()
    for edge in value['relationships']:
        fields(edge, ('from', 'relation', 'to', 'evidence'))
        identity = (edge['from'], edge['relation'], edge['to'])
        if edge['from'] not in ids or edge['to'] not in ids or edge['relation'] not in RELATIONS or identity in seen:
            raise ValueError('Invalid relationship reference')
        seen.add(identity)
        evidence = edge['evidence']
        fields(evidence, ('path', 'contains'))
        if evidence['path'] not in contents or text(evidence['contains']) not in contents[evidence['path']]:
            raise ValueError('Relationship evidence drift')
    return value, expected


def safe_check(value, scope):
    """Display only stable codes and the existing scope, never incidental private details."""
    if (not isinstance(value, dict) or value.get('scope') != scope or value.get('status') not in ('PASS', 'FAIL', 'UNKNOWN')
            or not isinstance(value.get('code'), str) or not re.fullmatch('[A-Z][A-Z0-9_]{0,79}', value['code'])):
        return dict(scope=scope, status='UNKNOWN', code='MAP_OBSERVATION_INVALID')
    return {key: value[key] for key in ('scope', 'status', 'code')}


def project(value, expected, observation_mode=None, observation=None):
    rows, context = [], []
    invalid = False
    checks = observation.get('checks', {}) if observation is not None else {}
    for component in value['components']:
        row = dict(component, status='NOT_OBSERVED', checks=[])
        binding = BINDINGS.get(observation_mode, {}).get(component['id'])
        if binding and binding[0] in checks:
            item = safe_check(checks[binding[0]], binding[1])
            row.update(status=item['status'], checks=[item])
            invalid |= item['code'] == 'MAP_OBSERVATION_INVALID'
        if 'launch' in row:
            row['declaredPort'] = expected['ports'][expected['roles'].index(row['launch']['role'])]
        rows.append(row)
    for key, scope in CONTEXT.items():
        if key in checks:
            item = safe_check(checks[key], scope)
            context.append(item)
            invalid |= item['code'] == 'MAP_OBSERVATION_INVALID'
    summary = None if observation is None else dict(mode=observation_mode, status=observation['status'], code=observation['code'])
    status = 'UNKNOWN' if invalid else observation['status'] if observation is not None else 'PASS'
    return dict(schema=value['schema'], mode='system-map', scope='source-declared-topology-only', status=status,
                code='MAP_OBSERVATION_INVALID' if invalid else observation['code'] if observation is not None else 'SYSTEM_MAP_VERIFIED',
                assurance='SCOPED_CHECKS_NOT_COMPONENT_OR_SYSTEM_HEALTH',
                sourceValidation=dict(status='PASS', code='SYSTEM_MAP_VERIFIED'),
                expected=dict(releaseID=expected['releaseID'], launchProfile=expected['launchProfile'],
                              roles=expected['roles'], ports=expected['ports']),
                observation=summary, contextChecks=context, components=rows, relationships=value['relationships'])


def inspect_map(profile, *, observation_mode=None, include_inventory=False, map_path=None):
    base = dict(schema=1, mode='system-map', scope='source-declared-topology-only', observation=None,
                components=[], relationships=[], contextChecks=[])
    try:
        value, expected = validate_map(read_map(map_path), profile, ROOT)
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        return dict(base, status='FAIL', code='SYSTEM_MAP_INVALID', sourceValidation=dict(status='FAIL', code='SYSTEM_MAP_INVALID'))
    if (observation_mode not in (None, 'ready', 'environment') or (include_inventory and observation_mode != 'environment')
            or (map_path is not None and (observation_mode is not None or include_inventory))):
        return dict(base, status='FAIL', code='UNSUPPORTED_MAP_OBSERVATION',
                    sourceValidation=dict(status='PASS', code='SYSTEM_MAP_VERIFIED'))
    observation = None
    if observation_mode == 'ready':
        from doctor_ready import inspect_ready
        observation = inspect_ready(profile)
    elif observation_mode == 'environment':
        from doctor_environment import inspect_environment
        observation = inspect_environment(profile, include_inventory=include_inventory)
    if observation is not None:
        wanted_mode = 'ready-observation' if observation_mode == 'ready' else 'off-environment'
        if (not isinstance(observation, dict) or observation.get('mode') != wanted_mode
                or observation.get('status') not in ('PASS', 'FAIL', 'UNKNOWN') or not isinstance(observation.get('checks'), dict)
                or not isinstance(observation.get('code'), str) or not re.fullmatch('[A-Z][A-Z0-9_]{0,79}', observation['code'])):
            return dict(base, status='UNKNOWN', code='MAP_OBSERVATION_INVALID',
                        sourceValidation=dict(status='PASS', code='SYSTEM_MAP_VERIFIED'))
    return project(value, expected, observation_mode, observation)


def render_map(result):
    lines = ['zeroOS System Map v%s (documentation/observation only)' % result['schema'],
             'Source verification: %s [%s]' % (result['sourceValidation']['status'], result['sourceValidation']['code']),
             'Component states below are scoped checks, never overall health.']
    if 'expected' in result:
        expected = result['expected']
        lines.append('Expected release: %s (Environment Contract)' % expected['releaseID'])
        lines.append('Launch profile: %s; %s (launch_profiles source)' %
                     (expected['launchProfile'], '; '.join('%s=%s' % pair for pair in zip(expected['roles'], expected['ports']))))
    observed = result['observation']
    lines.append('Observation: NOT_OBSERVED' if observed is None else 'Observation: %s / %s [%s]' %
                 (observed['mode'], result['status'], result['code']))
    if not result['components']:
        lines.append('Result: %s [%s]' % (result['status'], result['code']))
    for row in result['components']:
        lines.extend(['', '%s (%s): %s' % (row['id'], row['name'], row['status']),
                      '  Owner: %s' % row['owner'], '  Role: %s' % row['role']])
        if 'declaredPort' in row:
            lines.append('  Profile role/port: %s/%s' % (row['launch']['role'], row['declaredPort']))
        for item in row['checks']:
            lines.append('  Check: %s / %s [%s]' % (item['scope'], item['status'], item['code']))
    if result['contextChecks']:
        lines.append('\nExisting observation preconditions:')
        lines.extend('  %s: %s [%s]' % (c['scope'], c['status'], c['code']) for c in result['contextChecks'])
    if result['relationships']:
        lines.append('\nSource-declared relationships:')
        lines.extend('  %s --%s--> %s [%s]' % (e['from'], e['relation'], e['to'], e['evidence']['path'])
                     for e in result['relationships'])
    return '\n'.join(lines)
