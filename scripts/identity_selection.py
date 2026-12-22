"""Closed package policy and local Identity selection. Reads only; never initializes.

Production always uses the actual passwd account. Explicit account fixtures are
pure-test callers, never command-line/environment identity overrides.
"""
import hashlib,json,os,re,sys
from pathlib import Path
from qualification import actual_account,real
_selected=None
# RB3 phone B1 (audit 4e6e914; PROFILE-SCHEMA3-FROZEN v2): schema-3 production carries its data location in the profile as
# identity.workspace, one directory name under the bound home. Config is <home>/<workspace>/.zeroos/config.json and its dataRoot
# lies inside <home>/<workspace>. For the device round it is the U28 fresh-setup root 'zeroos-qualification'. No ~/.zeroos default.
WORKSPACE_PATTERN='[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
# FROZEN v3 (audit N-R2; the lead's call, AppArchitect): names the Owner's home already uses are never a workspace. Compared
# case-insensitively (APFS is case-insensitive). Any dot-prefixed name is refused too (the pattern also excludes it).
RESERVED_WORKSPACES=frozenset({'zeroos','library','applications','desktop','documents','downloads','movies','music','pictures','public','sites','.trash'})
# 206 fix 8 (gate 2026-12-08-206-data-folder-name; Owner L291 Q3): the data folder ~/ZeroOS, in exactly this spelling, is the
# one reserved name a build may bind. The installer never writes into a ZeroOS that was already there. Mirrored in
# server/identitySelection.ts and native/zer0/QualificationGuard.swift.
DATA_FOLDER='ZeroOS'
def valid_workspace(w):
    """True only for a FROZEN v3 production workspace: one directory name under home, never reserved, preview or dot-prefixed."""
    return isinstance(w,str) and not w.startswith('.') and re.fullmatch(WORKSPACE_PATTERN,w) is not None \
        and not w.casefold().startswith('zeroos-p2-preview-') and (w==DATA_FOLDER or w.casefold() not in RESERVED_WORKSPACES)

def validate_policy(value):
    """Parse signed package metadata separately from local login admission."""
    if type(value) is not dict or type(value.get('schema')) is not int:
        raise ValueError('Invalid Identity release policy')
    if value['schema'] == 1:
        return _validate_legacy_policy(value)
    fields = {'schema', 'mode', 'scope', 'binding', 'namespace', 'workspace'}
    if (value['schema'] != 2 or set(value) != fields or value['mode'] != 'production-required'
            or value['scope'] != 'production' or value['namespace'] is not None
            or not valid_workspace(value['workspace'])):
        raise ValueError('Invalid Identity release policy')
    binding = value['binding']
    if type(binding) is not str or binding != 'login-record-v1':
        if type(binding) is str and re.fullmatch(r'login-record-v(?:[2-9]|[1-9][0-9]+)', binding):
            raise ValueError('This zeroOS is older than the setup on this Mac.')
        raise ValueError('Invalid Identity login binding')
    return dict(value)


def _validate_legacy_policy(v):
    keys={'schema','mode','scope','account','uid','home','namespace'}
    # Production (only) adds the profile-bound workspace; the preview key set is unchanged.
    if isinstance(v,dict) and v.get('scope')=='production':keys=keys|{'workspace'}
    if not isinstance(v,dict) or set(v)!=keys or type(v['schema']) is not int or v['schema']!=1 or v['mode']!='production-required':raise ValueError('Invalid Identity release policy')
    if type(v['uid']) is not int or v['uid']<=0 or not isinstance(v['account'],str) or not re.fullmatch('[A-Za-z0-9_-]+',v['account']):raise ValueError('Invalid Identity account binding')
    if not isinstance(v['home'],str) or not v['home'].startswith('/') or str(Path(v['home']))!=v['home'] or '..' in Path(v['home']).parts or '\0' in v['home']:raise ValueError('Invalid Identity home binding')
    if v['scope']=='production':
        if v['namespace'] is not None:raise ValueError('Production has no preview namespace')
        w=v['workspace']
        if not valid_workspace(w):
            raise ValueError('Invalid production workspace binding')
    elif v['scope']=='preview':
        if not isinstance(v['namespace'],str) or not re.fullmatch('zeroos-p2-preview-[A-Za-z0-9_-]{1,64}',v['namespace']):raise ValueError('Invalid disposable preview namespace')
    else:raise ValueError('Unknown Identity storage scope')
    return dict(v)

def bound_account(value, *, account=None):
    """Match the current Mac login to the local record, or to a disposable preview."""
    policy = validate_policy(value)
    login = actual_account() if account is None else account
    if policy['schema'] == 2:
        from login_binding import expected_record, read

        expected = expected_record(login, policy['workspace'])
        if expected['uid'] != os.getuid() or expected['uid'] != os.geteuid():
            raise ValueError('Identity selection requires the actual Mac login.')
        read(expected)
        return login
    return _preview_account(policy, login)


def _preview_account(policy, login):
    if policy['schema'] != 1 or policy['scope'] != 'preview':
        raise ValueError('This zeroOS was built for one fixed login. Use the zeroOS installer to update it.')
    if login != {'uid': policy['uid'], 'username': policy['account'], 'home': policy['home']}:
        raise ValueError('Actual account differs from Identity package')
    return login


def read_json(p,limit=65536):
    if p.is_symlink() or not p.is_file() or p.stat().st_size>limit:raise ValueError('Missing or invalid package metadata')
    def unique(items):
        result={}
        for k,v in items:
            if k in result:raise ValueError('Duplicate metadata field')
            result[k]=v
        return result
    return json.loads(p.read_text(),object_pairs_hook=unique)

def policy(release):
    release=Path(release);marker=release/'identity-build.json';backend=release/'backend-release.json'
    manifest=read_json(backend) if backend.exists() or backend.is_symlink() else {}
    digest=manifest.get('identityPolicySha256')
    present=marker.exists() or marker.is_symlink()
    if digest is None:
        if present:raise ValueError('Unbound Identity policy')
        return None
    if not isinstance(digest,str) or not re.fullmatch('[0-9a-f]{64}',digest):raise ValueError('Invalid Identity policy digest')
    value=read_json(marker)
    if hashlib.sha256(marker.read_bytes()).hexdigest()!=digest:raise ValueError('Identity policy binding changed')
    if (release/'qualification-build.json').exists() or (release/'qualification-build.json').is_symlink():raise ValueError('Conflicting Identity release profiles')
    return validate_policy(value)

def _select(release,*,account=None,check_layout=True):
    global _selected
    if account is None:_selected=None
    p=policy(release)
    from personal_preview import select as select_personal,select_access
    backend=read_json(Path(release)/'backend-release.json') if (Path(release)/'backend-release.json').exists() else {}
    personal=select_personal(release,p or {},backend)
    access=select_access(release,p or {},backend)
    if personal is not None and access is not None:raise ValueError('Conflicting Personal package selections')
    if p is None:
        from qualification import select as qualification_select
        q=qualification_select(release,account=account)
        return {'mode':'qualification',**q} if q else {'mode':'legacy-disabled'}
    login = bound_account(p, account=account)
    uid = login['uid']
    # RB3 phone B1: schema-3 production takes its workspace from the pinned profile (identity.workspace under the bound home),
    # never ~/.zeroos and never a constant. A missing workspace refuses; nothing is created or defaulted.
    home=real(login['home'],uid,'directory');base=home/p['namespace'] if p['scope']=='preview' else home/p['workspace']
    if p['scope']=='production' and not (base.is_dir() and not base.is_symlink()):raise ValueError('Bound production workspace is missing; no default is permitted')
    real(base,uid,'directory')
    if base/'.zeroos'==home/'.zeroos':raise ValueError('Required Identity never binds the canonical configuration')
    config=real(base/'.zeroos',uid,'directory')
    from external_data_root import assert_no_pending, check as check_external_root
    assert_no_pending(config)
    file=real(config/'config.json',uid,'file');v=read_json(file)
    from private_connection import configuration, binding
    configuration(v)
    root=Path(v['dataRoot']);external=v.get('externalRoot')
    if not root.is_absolute() or str(root)!=v['dataRoot'] or '..' in root.parts or root==home or root==Path('/'):raise ValueError('Required data root is invalid')
    if config==root or config in root.parents or root in config.parents:raise ValueError('Required root overlaps configuration')
    if p['scope']=='preview' and base not in root.parents:raise ValueError('Preview root escapes its package namespace')
    if external is not None:
        if p['scope']!='production' or base in root.parents:raise ValueError('External data root requires production scope')
        checked=check_external_root(root,external,uid,release=release)
    elif p['scope']=='production' and base not in root.parents:raise ValueError('Production root escapes its bound workspace')
    binding(v,root)
    from content_layout import assert_selected_layout
    if check_layout or external is not None:
        layout=assert_selected_layout(root,v['layoutVersion'])
        if external is not None and layout['storeId']!=external['storeId']:raise ValueError('External data folder store was replaced')
    # Missing roots remain unavailable for separately owned recovery, never defaulted.
    ancestor=root
    while not ancestor.exists() and not ancestor.is_symlink():ancestor=ancestor.parent
    real(ancestor,uid,'directory')
    result={**p,'uid':uid,'account':login['username'],'home':login['home'],'root':str(root),'configurationDirectory':str(config),'workspaceParent':str(base),'configSha256':hashlib.sha256(file.read_bytes()).hexdigest(),'configIdentity':[file.stat().st_dev,file.stat().st_ino],'rootIdentity':[root.stat().st_dev,root.stat().st_ino] if root.exists() else None}
    if external is not None:
        if result['rootIdentity']!=[checked.st_dev,checked.st_ino]:raise ValueError('External data folder changed during selection')
        result['externalRoot']=external
    if personal is not None:result['personalPreview']=personal
    if access is not None:result['personalAccess']=access
    if account is None:_selected=result
    return result

def select(release,*,account=None):
    return _select(release,account=account)

def select_stopped_recovery(release,*,account=None):
    """Fixed offline worker only: bind account/config/namespace despite partial root.

    This grants no content/startup authority. The existing offline worker must still
    hold retirement locks, validate the exact journal and obtain fresh native Apply.
    Ordinary selection retains coherent-layout refusal; no CLI switch is exposed.
    """
    return _select(release,account=account,check_layout=False)


def selected_configuration(home):
    if _selected:
        if str(home)!=_selected['home']:raise ValueError('Identity configuration account changed')
        return Path(_selected['configurationDirectory'])
    return None

if __name__=='__main__':
    try:
        if sys.argv[1:]!=['check']:raise ValueError('Expected check')
        print(json.dumps(select(Path(__file__).resolve().parents[1])))
    except (OSError,ValueError,KeyError,TypeError) as error:
        print('Identity selection refused: '+str(error),file=sys.stderr);sys.exit(1)
