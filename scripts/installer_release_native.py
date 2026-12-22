"""Attended stage-2 native signing and deterministic stage-3 packaging slots."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat

from installer_owned_python import _MAGIC

MACH_MAGICS = _MAGIC | {"feedface", "cefaedfe"}
from installer_runtime_members import NODE_PACKAGING_SLOTS, P3_NOTICE_PATH, build_only_member, release_tool_member

NODE = 'runtime/node/bin/node'
ESBUILD = 'node_modules/@esbuild/darwin-arm64/bin/esbuild'
PACKAGE = 'node_modules/@esbuild/darwin-arm64'
ARCHIVE = 'runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper'
CONSTANTS, MANIFEST, ARCHIVE_LOCK = NODE_PACKAGING_SLOTS
NODE_INPUT = '27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'
ESBUILD_INPUT = '10b6243df618d374bb2d5c9cfbe7052e1405f6aa4e53a6164f11a91b9f2e1384'
PACKAGE_INPUT = '1b905c4ea3518651764b723d304bdca762ee5178682464cd2f5680ea7f39865d'
GET_TASK = 'com.apple.security.get-task-allow'
SUPPLIER_ENTITLEMENTS = {name:True for name in (GET_TASK,'com.apple.security.cs.allow-dyld-environment-variables',
    'com.apple.security.cs.allow-jit','com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-executable-page-protection','com.apple.security.cs.disable-library-validation')}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def native_pin(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW),'rb') as leaf:
        first=os.fstat(leaf.fileno())
        require(stat.S_ISREG(first.st_mode) and first.st_nlink==1 and not first.st_mode&0o022
                and first.st_uid in (0,os.getuid()) and 0<first.st_size<=1024**3,'Unsafe native leaf.')
        h=hashlib.sha256()
        for block in iter(lambda:leaf.read(1024*1024),b''):
            h.update(block)
        stamp=lambda st:(st.st_dev,st.st_ino,st.st_mode,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
        require(stamp(first)==stamp(os.fstat(leaf.fileno()))==stamp(path.lstat()),'Native leaf changed during measurement.')
    return h.hexdigest(),first.st_size


def digest(data):
    return hashlib.sha256(data).hexdigest()


def constants(node, esbuild, package):
    pins={'RELEASE_NODE_SHA256':node,'RELEASE_ESBUILD_SHA256':esbuild,'RELEASE_ESBUILD_PACKAGE_SHA256':package}
    require(all(re.fullmatch('[a-f0-9]{64}',p) for p in pins.values()),'Invalid native release digest.')
    return ''.join(f"export const {name} = '{pin}';\n" for name,pin in pins.items()).encode()


def package_digest(rows):
    """Match inspectDependencySource's ordered directory traversal on this pinned, link-free npm package."""
    records={r['path']:r for r in rows if r['path']==PACKAGE or r['path'].startswith(PACKAGE+'/')}
    children={}
    for path in records:
        children.setdefault(path.rpartition('/')[0],[]).append(path)
    state=hashlib.sha256()
    def visit(path):
        row=records[path]
        relative=path[len(PACKAGE):].lstrip('/')
        values=[relative,row['mode']]
        if row['type']=='directory':
            values.append('dir')
        else:
            require(row['type']=='file','Unexpected native package member kind.')
            values.extend((row['bytes'],row['sha256']))
        state.update(json.dumps(values,separators=(',',':'),ensure_ascii=False).encode())
        for child in sorted(children.get(path,())):
            require(child.rsplit('/',1)[1]!='node_modules','Unexpected nested native package.')
            visit(child)
    visit(PACKAGE)
    return state.hexdigest()


def derived_slots(source, approved, post):
    before={r['path']:r for r in approved}
    after={r['path']:r for r in post}
    selected={k:v for k,v in before.items() if k==PACKAGE or k.startswith(PACKAGE+'/')}
    final={k:v for k,v in after.items() if k==PACKAGE or k.startswith(PACKAGE+'/')}
    require(selected.keys()==final.keys() and {k for k in selected if selected[k]!=final[k]}=={ESBUILD},
            'The signed esbuild package must change in exactly one executable.')
    frame=selected[ESBUILD]
    require(final[ESBUILD]=={**frame,'sha256':final[ESBUILD]['sha256'],'bytes':final[ESBUILD]['bytes']},
            'Unexpected esbuild mode or member type.')
    require(before[NODE]['sha256']==NODE_INPUT and frame['sha256']==ESBUILD_INPUT and package_digest(approved)==PACKAGE_INPUT,
            'Supplier Node or esbuild package differs.')
    templates={k:(source/k).read_bytes() for k in (MANIFEST,CONSTANTS,ARCHIVE_LOCK)}
    require(all(before[name]['sha256']==digest(data) for name,data in templates.items()),
            'Qualified templates differ from approved Git product bytes.')
    require(templates[CONSTANTS]==constants(NODE_INPUT,ESBUILD_INPUT,PACKAGE_INPUT),'Unexpected Coding digest template.')
    values={CONSTANTS:constants(after[NODE]['sha256'],after[ESBUILD]['sha256'],package_digest(post))}
    for name,key,path in ((MANIFEST,'sha256',NODE),(ARCHIVE_LOCK,'helperSha256',ARCHIVE)):
        original=templates[name]
        old=before[path]['sha256']
        require(json.loads(original)[key]==old and original.count(old.encode())==1,'Native manifest template differs.')
        values[name]=original.replace(old.encode(),after[path]['sha256'].encode())
    return values


def check_personal_suppliers(source, hashes, profile, approved):
    from desktop_release import P3_NAMES, p3_artifact_pins
    from personal_preview import CADDY_SHA
    if 'personalAccess' not in profile or int(profile['buildVersion']) < 69204:
        return
    pins = p3_artifact_pins(source,hashes,profile['productInventorySha256'])
    require(pins is not None and set(pins)==set(P3_NAMES)|{'zeroos-p3-enroll'},
            'The selected release requires all four supplier P3 pins.')
    rows = {row['path']:row for row in approved}
    for name,pin in {**pins,'personal-caddy':CADDY_SHA}.items():
        row = rows.get('.zeroos-runtime/'+name,{})
        require(row.get('type')=='file' and row.get('mode')==0o700 and row.get('sha256')==pin,
                'A selected Personal executable differs from its published supplier pin.')


def native_plan(qualified, rows):
    from desktop_release import excluded_from_runtime
    plan={}
    for row in rows:
        path=row['path']
        if row['type']!='file' or path.startswith('runtime/python/') or release_tool_member(path):
            continue
        if path == P3_NOTICE_PATH:
            require(not build_only_member(path, row=row), 'The P3 supplier notice differs from the pinned documentation.')
            continue  # This supplier evidence is never a native signing input.
        if not path.startswith(('runtime/','node_modules/')) and excluded_from_runtime(path):
            continue
        if path.startswith(('.zeroos-runtime/coding-build-gate-','.zeroos-runtime/zeroos-volume-identity-')):
            continue  # These two final helpers are compiled and signed separately from approved sources.
        with os.fdopen(os.open(qualified/path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW),'rb') as leaf:
            st=os.fstat(leaf.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_size==row['bytes'],'Native-plan member size differs.')
            prefix=leaf.read(4)
            measured=hashlib.sha256(prefix)
            for block in iter(lambda:leaf.read(1024*1024),b''):
                measured.update(block)
            require(measured.hexdigest()==row['sha256'],'Native-plan member bytes differ from approval.')
            magic=prefix.hex()
        if magic in MACH_MAGICS:
            plan[path]=row
    require({NODE,ESBUILD,ARCHIVE,'native/frontend/zeroos-frontend'}<=plan.keys(),'Required native release input absent.')
    return plan


def node_entitlements(path,tools):
    require(native_pin(path)[0]==NODE_INPUT,'Supplier Node bytes differ.')
    tools._run('/usr/bin/codesign','--verify','--strict','--architecture','arm64',
               '-R=anchor apple generic and certificate leaf[subject.OU] = "HX7739G8FX"',str(path))
    ent=plistlib.loads(tools._run('/usr/bin/codesign','--display','--entitlements','-','--xml',str(path)))
    require(ent.keys()==SUPPLIER_ENTITLEMENTS.keys() and all(v is True for v in ent.values()),'Supplier Node entitlements differ.')
    return {k:v for k,v in ent.items() if k!=GET_TASK}


def sign_qualified(release, qualified, approved, out):
    plan=native_plan(qualified,approved)
    result={}
    for name,row in plan.items():
        dest=out/'qualified-native'/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(qualified/name,dest)
        dest.chmod(0o700)
        require(native_pin(dest)==(row['sha256'],row['bytes']),'Approved native source changed before signing.')
        ent=node_entitlements(dest,release.tools) if name==NODE else None
        if ent is None:
            observation=release.tools.sign_runtime_leaf(dest,release.inputs)
        else:
            from installer_release_freeze import sign_runtime_leaf
            observation=sign_runtime_leaf(release.tools,dest,release.inputs,entitlements=ent)
        dest.chmod(row['mode'])
        pin,size=native_pin(dest)
        require(observation['sha256']==pin and observation['team']==release.inputs['expected'].team
                and re.fullmatch('[a-f0-9]{40}',observation['cdhash']),'Final native identity differs.')
        result[name]=dict(**observation,preSHA256=row['sha256'],bytes=size)
    return result


def overlay(release, before, copied, approved, previous, evidence):
    from rollback_kit import inventory
    from installed_controller_handoff import code_directory_hash
    plan=native_plan(before,approved)
    require(set(evidence)==set(plan),'Signed native plan differs from approved source.')
    source=Path(release.inputs['sourceCheckout'])
    old={r['path']:r for r in inventory(copied)}
    for name,row in plan.items():
        record=evidence[name]
        signed=previous/'qualified-native'/name
        dest=copied/name
        require(set(record)=={'preSHA256','sha256','bytes','cdhash','team'} and old[name]==row
                and record['preSHA256']==row['sha256'] and record['team']==release.inputs['expected'].team
                and native_pin(signed)==(record['sha256'],record['bytes']) and code_directory_hash(signed)==record['cdhash'],
                'Stage 2 signed leaf differs from its custody receipt.')
        shutil.copyfile(signed,dest)
        dest.chmod(row['mode'])
        old[name]={**row,'sha256':record['sha256'],'bytes':record['bytes']}
    slots=derived_slots(source,approved,list(old.values()))
    service=json.loads((copied/'frontend-service.json').read_bytes())
    require(service['helperSha256']==plan['native/frontend/zeroos-frontend']['sha256'],'Frontend service source pin differs.')
    service['helperSha256']=evidence['native/frontend/zeroos-frontend']['sha256']
    # frontend-service.json is already regenerated by desktop_release during ordinary assembly.
    for name,data in {**slots,'frontend-service.json':(json.dumps(service,sort_keys=True,indent=2)+'\n').encode()}.items():
        require(name in old and old[name]['type']=='file','Derived slot is absent from qualification.')
        (copied/name).write_bytes(data)
        old[name]={**old[name],'bytes':len(data),'sha256':digest(data)}
    actual=inventory(copied)
    require({r['path']:r for r in actual}==old,'A non-plan qualified row changed during native projection.')
    return actual,slots


def verify_native_closure(root, rows, receipt):
    """Match every shipped Mach-O to a signed stage-2 observation at its final path."""
    pins={path:item['sha256'] for path,item in receipt['native'].items()}
    pins.update({path:item['postSHA256'] for path,item in receipt['python']['members'].items()})
    pins.update({row['path']:row['sha256'] for row in receipt['compiled'].values()})
    pins.update({'ai-runtime/'+name:item['sha256'] for name,item in receipt['aiMembers'].items()})
    observed={}
    for row in rows:
        if row['type']!='file':
            continue
        name=row['path']
        with (root/name).open('rb') as leaf:
            if leaf.read(4).hex() in MACH_MAGICS:
                observed[name]=row['sha256']
    require(observed==pins,'Final native closure differs from the stage-2 signed leaf map.')
