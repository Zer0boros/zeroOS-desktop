#!/usr/bin/env python3
"""Install order end-to-end rehearsal (69120, lead AAB 12:24 CET): the REAL package layout, a fresh HOME.

Builds the release package the way the release does, from a clean clone of one commit:
  release_profile_mint.mint -> phone-release-package.package -> build_matched (assemble_release, release-inventory,
  paired manifest) -> native_installation.prepare (local signing) -> <OUT-PKG>/package
then, exactly in the official order and with the documented commands:
  install dry run + apply BEFORE setup (both must refuse alike: no workspace)
  U28 setup dry run, then real run, from "$PKG/releases/<id>" with --from the aside folder (pinned model + MLX venv)
  install dry run, then --apply --confirm-off (dry-run targets must equal the published slots)
  Recall ON in the installed runtime (selection, readConfig layout 2, approval verifies), admission fallback,
  and a pin-mismatch HOME (refused, nothing moved).
Only macOS-only pieces are stubbed; every stub is printed in the transcript (STUBS). Never touches the real HOME,
~/.zeroos, keychains or signing; never downloads. Exit 0 and "E2E RESULT: PASS" only if every assertion holds.
Usage: install-order-e2e.py [--commit REV] [--mutant PATCH] [--transcript FILE] [--node-modules DIR] [--keep]"""
import argparse,hashlib,json,os,shlex,shutil,stat,subprocess,sys,tempfile,textwrap,time
from pathlib import Path

REPO=Path(__file__).resolve().parents[1]
RELEASE_ID='zeroos-rb3-install-order-e2e-b69120'
BUILD_VERSION='69120'
WORKSPACE='zeroos-qualification'
STAMP='20261101-1216'
# The Recall pin of server/semanticExecution.ts (205 S6, gate docs/architecture-gates/2026-12-07-205-recall-e5.md).
REVISION='614241f622f53c4eeff9890bdc4f31cfecc418b3'
MODEL_DIRECTORY='multilingual-e5-small-'+REVISION
FACTORY_PIN='1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477'
WEIGHTS=b'synthetic Recall model weights (the real 470 MB file cannot be made or downloaded here)\n'
STUBS=[
 'runtime/node/bin/node: shell wrapper that runs this box\'s node (Linux) with --import <fixture>/node-preload.mjs; the pinned macOS node v24.19.0 cannot run here (resolve_owned_node: platform/arch/sha check replaced by an existence/regular/executable check).',
 'node-preload.mjs: os.userInfo().homedir/username = the temp HOME/"synthetic" (account database), and a load hook that swaps the factory Recall model weights pin literal in server/semanticExecution.ts for the sha256 of the synthetic weights (release bytes unchanged).',
 'runtime/python/Python3.framework/Versions/3.9/bin/python3.9 (+ Python3, Python.app): shell wrapper to this box\'s python3 with pwd.getpwuid patched (pw_dir = temp HOME, pw_name = "synthetic"); -E -s -B honoured as -B; PYTHON_PINS set to the stub bytes.',
 'MLX runtime: a real venv made with box python3 -m venv --without-pip at ~/zeroos-qualification/data/runtime/mlx, with empty stub packages mlx, mlx_lm, transformers (no MLX on Linux).',
 'Recall model: synthetic model.safetensors/config/tokenizer files (pin swapped, see node-preload); the real Recall model bytes are not on this box.',
 'Frontend: a 3-file synthetic frontend (index.html, zer0.html, app.js) instead of the vite build (validate-safe-build.mjs); manifest, digest and helper checks are the real ones. native/frontend/zeroos-frontend helper and the coding observer are stub bytes.',
 'compile_build_gate / compile_volume_identity / controller and viewer Swift builds / icon: stub bytes and placeholder app bundles (Info.plist, Resources JSON, the committed key helper binary in ZER0.app/Contents/Helpers).',
 'Signing: LocalSigner.seal, bundle_signing.verify_app/seal_app, local_signing.verify_signed/verify_hardened and the codesign step of key_helper_pin are no-ops; the committed helper pin, its byte/cdhash checks and the out-of-band identity are real.',
 'Destination: /Applications is mapped to <fixture>/Applications (deployment_destination), and --applications is passed explicitly.',
 'First Start and clean quit (controller, launcher, ports, Mac-only) and the in-app iPhone and browser setup (205 S8: Connect iPhone access, Home network Set up): not exercised here; step 7 checks only what Setup leaves (store born with the remote section, no profile).',
 'Account: qualification.actual_account / identity_selection.actual_account see pwd patched to the temp HOME (uid = this box user).',
]

class Fail(Exception):pass
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()

class Run:
 def __init__(self,transcript):self.lines=[];self.transcript=transcript;self.failures=[];self.checks=0
 def log(self,*text):
  for t in text:
   for line in str(t).splitlines() or ['']:self.lines.append(line);print(line,flush=True)
 def check(self,ok,what):
  self.checks+=1;self.log(('  CHECK PASS: ' if ok else '  CHECK FAIL: ')+what)
  if not ok:self.failures.append(what)
  return ok
 def sh(self,cmd,*,cwd,env,shown=None,timeout=600,stdin=None):
  self.log('','$ '+(shown or ' '.join(shlex.quote(str(c)) for c in cmd))+'    # cwd '+str(cwd))
  r=subprocess.run([str(c) for c in cmd],cwd=cwd,env=env,capture_output=True,text=True,timeout=timeout,input=stdin if stdin is not None else '')
  out=(r.stdout+r.stderr).rstrip()
  if out:self.log(textwrap.indent(out,'  '))
  self.log(f'  exit={r.returncode}')
  return r
 def save(self):
  if self.transcript:Path(self.transcript).write_text('\n'.join(self.lines)+'\n')

def tree(root,skip=()):
 """{relative: (mode, sha256|link|None, inode)} without following links."""
 out={};root=Path(root)
 if not root.exists():return out
 for d,dirs,files in os.walk(root):
  for n in sorted(dirs+files):
   p=Path(d)/n;rel=str(p.relative_to(root))
   if any(rel==s or rel.startswith(s+'/') for s in skip):continue
   i=p.lstat()
   out[rel]=(stat.S_IMODE(i.st_mode),os.readlink(p) if stat.S_ISLNK(i.st_mode) else (sha(p) if stat.S_ISREG(i.st_mode) else None),i.st_ino)
 return out

# ---------------------------------------------------------------- fixture files
NODE_PRELOAD=r'''
import os from 'node:os';
import {syncBuiltinESMExports,register} from 'node:module';
const real=os.userInfo;
os.userInfo=(...a)=>({...real(...a),homedir:process.env.HOME,username:'synthetic'});
syncBuiltinESMExports();
register(new URL('./pin-hook.mjs',import.meta.url).href,{data:{from:process.env.E2E_FACTORY_PIN,to:process.env.E2E_SYNTHETIC_PIN}});
'''
PIN_HOOK=r'''
let swap;
export function initialize(data){swap=data;}
export async function load(url,context,next){
  const result=await next(url,context);
  if(swap?.from&&swap?.to&&url.endsWith('/server/semanticExecution.ts')&&result.source!=null){
    const text=typeof result.source==='string'?result.source:Buffer.from(result.source).toString('utf8');
    if(!text.includes(swap.from))throw new Error('E2E stub: factory pin literal not found');
    return {...result,source:text.split(swap.from).join(swap.to)};
  }
  return result;
}
'''
PY_SHIM=r'''
import os,pwd,runpy,sys
args=sys.argv[1:]
while args and args[0] in ('-E','-s','-B','-I'):args.pop(0)
sys.dont_write_bytecode=True
home=os.environ['E2E_HOME'];real=pwd.getpwuid
def getpwuid(uid):
    e=real(uid)
    return pwd.struct_passwd(('synthetic',e.pw_passwd,e.pw_uid,e.pw_gid,e.pw_gecos,home,e.pw_shell)) if uid==os.getuid() else e
pwd.getpwuid=getpwuid
if args and args[0]=='-c':
    sys.argv=['-c',*args[2:]];exec(compile(args[1],'<string>','exec'),{'__name__':'__main__'})
else:
    script=args[0];sys.argv=[script,*args[1:]];sys.path.insert(0,os.path.dirname(os.path.abspath(script)))
    runpy.run_path(script,run_name='__main__')
'''
# Applied in every packaging / installer Python process (the "Mac-only" replacements, nothing else).
MACOS_STUBS=r'''
import os,pwd,sys,json,stat
from pathlib import Path
F=Path(os.environ['E2E_FIXTURE']);HOME=os.environ['E2E_HOME']
real_getpwuid=pwd.getpwuid
def getpwuid(uid):
    e=real_getpwuid(uid)
    return pwd.struct_passwd(('synthetic',e.pw_passwd,e.pw_uid,e.pw_gid,e.pw_gecos,HOME,e.pw_shell)) if uid==os.getuid() else e
pwd.getpwuid=getpwuid
import owned_runtime,desktop_release,bundle_signing,local_signing,key_helper_pin,native_installation,personal_preview
pins=json.loads((F/'python-pins.json').read_text())
desktop_release.PYTHON_PINS.update(pins)
def resolve_owned_node(root):
    node=Path(root).resolve()/'runtime/node/bin/node'
    if node.resolve(strict=True)!=node or not stat.S_ISREG(node.stat().st_mode) or not os.access(node,os.X_OK):
        raise owned_runtime.RuntimeProvisioningError('Owned Node provisioning required (E2E stub check)')
    return node
owned_runtime.resolve_owned_node=resolve_owned_node;desktop_release.resolve_owned_node=resolve_owned_node
bundle_signing.verify_app=lambda app,*a,**k:None;bundle_signing.seal_app=lambda app,*a,**k:None
bundle_signing.sections=lambda path:{'e2e':'stub Mach-O sections'}
local_signing.verify_signed=lambda *a,**k:None;local_signing.verify_hardened=lambda *a,**k:None
_vah=key_helper_pin.verify_app_helper
key_helper_pin.verify_app_helper=lambda app,pin,*,codesign=False:_vah(app,pin,codesign=False)
personal_preview.CADDY_SHA=(F/'caddy.sha256').read_text().strip()
_dd=native_installation.deployment_destination
def deployment_destination(*a):
    r=_dd(*a);return F/'Applications' if r==Path('/Applications') else r
native_installation.deployment_destination=deployment_destination
def compile_stub(kind):
    def compile(source,runtime):
        src=Path(source)/('server/native/coding-djob-gate.c' if kind=='coding-build-gate' else 'server/native/zeroos-volume-identity.c')
        fp=desktop_release.sha(src);target=Path(runtime)/(kind+'-'+fp)
        target.write_bytes(b'E2E stub '+kind.encode()+b'\n');target.chmod(0o700)
        return {'path':'.zeroos-runtime/'+target.name,'sha256':desktop_release.sha(target),'sourceSha256':fp}
    return compile
desktop_release.compile_build_gate=compile_stub('coding-build-gate')
desktop_release.compile_volume_identity=compile_stub('zeroos-volume-identity')
'''
PACKAGE_STEP=r'''
import importlib.util,json,os,plistlib,shutil,sys,tempfile
from pathlib import Path
from types import SimpleNamespace
SRC=Path(sys.argv[1]);sys.path.insert(0,str(SRC/'scripts'))
exec(open(os.environ['E2E_FIXTURE']+'/macos_stubs.py').read())
import desktop_release as dr,native_installation as install,key_helper_pin,local_signing,bundle_signing,release_profile_mint as mint
F=Path(os.environ['E2E_FIXTURE']);qualified=F/'closure/release';out=F/'out-pkg'
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,file);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
pkg=load('phone_release_package',SRC/'scripts/phone-release-package.py')
builder=load('installation_pair_builder_e2e',SRC/'native/zeroos/build-paired.py')
commit=sys.argv[2];mode=sys.argv[3] if len(sys.argv)>3 else 'package'
profile_path=F/'release-profile.json'
if profile_path.exists():  # Mac Step 2 runs once; the pre-sign pair and the signed package use the same minted profile
    profile=json.loads(profile_path.read_text());print('reusing the minted profile',profile['releaseID'])
else:
    profile=mint.mint(SRC,commit,qualified,os.environ['E2E_RELEASE_ID'],os.environ['E2E_BUILD'],'synthetic',os.getuid(),os.environ['E2E_HOME'],os.environ['E2E_WORKSPACE'],personal_access=True)
    dr.write_json(profile_path,profile)
    print('minted profile: schema',profile['schema'],'release',profile['releaseID'],'personalAccess','personalAccess' in profile)
helper_pin=key_helper_pin.committed_pin(SRC)
def build_matched(q,output,profile_path,cache=None,*,personal_caddy=None):
    # build-paired.py:173-229, line for line, with only the Mac-only steps stubbed: the vite build (validate-safe-build.mjs),
    # the Swift viewer (build_release), compile_controller, build_icon and seal_app. assemble_release, the release inventory,
    # the Identity policy, the inventory proof, the schema-3 controller binding and verify_matched_pair are the real ones.
    from rollback_kit import inventory as sealed_inventory
    profile=dr.load_profile(profile_path);output=Path(output).resolve()
    if output.exists() or output==SRC or SRC in output.parents:raise ValueError('Fresh external output required')
    dr.verify_product_source(SRC,profile);q=dr.verify_qualified(q,profile=profile)
    from frontend_resources import verify_frontend
    work=Path(tempfile.mkdtemp(prefix='matched-work-',dir=F))
    shutil.copytree(F/'frontend-build',work/'frontend')                       # STUB: vite build output
    built=json.loads((work/'frontend/manifest.json').read_text())
    verify_frontend(work/'frontend/manifest.json',profile['frontendDigest'])  # real
    viewer=work/'viewer/ZER0.app'                                             # STUB: Swift viewer build
    (viewer/'Contents/MacOS').mkdir(parents=True);(viewer/'Contents/Resources').mkdir()
    (viewer/'Contents/MacOS/ZER0').write_bytes(b'E2E stub viewer executable\n');(viewer/'Contents/MacOS/ZER0').chmod(0o755)
    (viewer/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':'local.zeroos.zer0.development','CFBundleExecutable':'ZER0','CFBundlePackageType':'APPL','CFBundleVersion':profile['buildVersion']}))
    dr.write_json(viewer/'Contents/Resources/zer0-release.json',{'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest']})
    helper=viewer/key_helper_pin.HELPER_RELATIVE;helper.parent.mkdir(parents=True);shutil.copy2(SRC/key_helper_pin.SOURCE_BINARY,helper);helper.chmod(0o755)
    output.mkdir(parents=True)
    release=output/'releases'/profile['releaseID']
    binding=dr.assemble_release(SRC,q,work/'frontend',release,profile['releaseID'],profile=profile,personal_caddy=personal_caddy)
    inventory=dr.write_release_inventory(release,output/'release-inventory.json')
    app=output/'zeroOS.app';mac=app/'Contents/MacOS';resources=app/'Contents/Resources';mac.mkdir(parents=True);resources.mkdir()
    info={'CFBundleIdentifier':'local.zeroos.controller.development','CFBundleName':'zeroOS','CFBundleDisplayName':'zeroOS','CFBundleExecutable':'zeroOS','CFBundlePackageType':'APPL','CFBundleVersion':profile['buildVersion']}
    info['ZeroOSIdentity']=dr.native_identity_policy(profile['identity'])
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    viewer_info=plistlib.loads((viewer/'Contents/Info.plist').read_bytes());viewer_info['ZeroOSIdentity']=dr.native_identity_policy(profile['identity']);(viewer/'Contents/Info.plist').write_bytes(plistlib.dumps(viewer_info))
    proof=release.parent/(profile['releaseID']+'.inventory.json');shutil.copy2(output/'release-inventory.json',proof)
    controller_binding={'schema':3,'releaseID':profile['releaseID'],'backendManifestSha256':binding['backendManifestSha256'],'frontendDigest':profile['frontendDigest'],'layout':'paired-sibling',
        'runtimeInventorySha256':dr.sha(proof),'controllerIntentsSha256':dr.sha(release/'scripts/controller_intents.py'),'controllerStartupSha256':dr.sha(release/'scripts/controller_startup.py')}
    dr.write_json(resources/'zeroos-controller.json',controller_binding)
    (mac/'zeroOS').write_bytes(b'E2E stub controller executable\n');(mac/'zeroOS').chmod(0o755)   # STUB: compile_controller, build_icon
    before=bundle_signing.sections(viewer/'Contents/MacOS/ZER0')
    shutil.copytree(viewer,output/'ZER0.app')                                  # (seal_app: stub)
    key_helper_pin.verify_app_helper(output/'ZER0.app',key_helper_pin.committed_pin(SRC),codesign=True)  # real bytes/cdhash; codesign step stubbed
    viewer_tools=load('matched_viewer_builder_e2e',SRC/'native/zer0/build-release.py')
    dr.write_json(output/'viewer-build-manifest.json',{'files':viewer_tools.file_inventory(output/'ZER0.app'),'sectionsUnchanged':before,'signing':'LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization'})
    manifest={'schema':1,**binding,'releaseInventoryDigest':inventory['digest'],'controllerSourceHashes':{p:dr.sha(SRC/p) for p in builder.CONTROLLER_SOURCES},
        'viewerSourceHashes':{('native/zer0/'+p):dr.sha(SRC/'native/zer0'/p) for p in viewer_tools.APP_SOURCES},'releaseProfileSha256':dr.sha(profile_path),'frontendResourceCount':len(built['files']),
        'controllerSignature':'E2E STUB','viewerSignature':'E2E STUB','notarization':'NOT RUN','runtimeExecution':'NOT RUN','layout':'zeroOS.app / ZER0.app / releases/<releaseID>, relocate together'}
    manifest['controllerFiles']=sealed_inventory(app)
    dr.write_json(output/'paired-build-manifest.json',manifest)
    verified=builder.verify_matched_pair(output,profile)                     # real pair verifier (verify_release etc.)
    manifest['releaseVerification']=verified;dr.write_json(output/'paired-build-manifest.json',manifest)
    print('matched pair verified (verify_matched_pair)')
    return output
if mode=='presign':
    # PRE-SIGN (Mac): python3 native/zeroos/build-paired.py --qualified-run20 <closure> --release-profile <profile>
    #   --personal-caddy <caddy> --output <PREP>/presign-pair   (build_matched only: ad-hoc seals, no keychain, no package)
    pair=build_matched(qualified,F/'presign-pair',profile_path,personal_caddy=pkg.caddy_input(F/'caddy'))
    print(json.dumps({'pair':str(pair)}));sys.exit(0)
pkg.load_builder=lambda:SimpleNamespace(build_matched=build_matched)
class Signer:
    def __init__(self,cert):self.public=local_signing.descriptor(cert,helper_pin['certificateSHA1'])
    def seal(self,app,name):pass
pkg.LocalSigner=Signer
profile,result,digest=pkg.package(qualified,profile_path,out,caddy=F/'caddy',release_id=profile['releaseID'],cert_sha256='e'*64)
print(json.dumps({'package':str(result),'packageSHA256':digest,'keyHelperIdentity':helper_pin['sha256']+':'+helper_pin['cdhash']}))
'''
INSTALLER=r'''
import os,sys,runpy
from pathlib import Path
script=Path(sys.argv[1]).resolve();sys.path.insert(0,str(script.parent))
exec(open(os.environ['E2E_FIXTURE']+'/macos_stubs.py').read())
import native_installation as m
sys.argv=[str(script),*sys.argv[2:]]
source=script.read_text();body=source.split("if __name__=='__main__':",1)[1]
import textwrap;exec(compile(textwrap.dedent(body),str(script),'exec'),m.__dict__)  # the CLI block, in the (stubbed) module namespace
'''

def write_exec(path,text):
 path=Path(path);path.parent.mkdir(parents=True,exist_ok=True);path.write_text(text);path.chmod(0o755)

def make_fixture(F,commit,node_modules,run,mutant=None):
 src=F/'source'
 run.sh(['git','clone','-q','--shared','--no-checkout',REPO,src],cwd=F,env=os.environ.copy(),shown=f'git clone -q --shared --no-checkout <repo> source')
 r=run.sh(['git','-C',src,'checkout','-q','--detach',commit],cwd=F,env=os.environ.copy())
 if r.returncode:raise Fail('checkout failed')
 commit=subprocess.check_output(['git','-C',src,'rev-parse','HEAD'],text=True).strip()
 run.log(f'product commit {commit}')
 if mutant:
  r=run.sh(['git','-C',src,'apply',Path(mutant).resolve()],cwd=F,env=os.environ.copy(),shown='git apply <mutant> '+Path(mutant).name)
  if r.returncode:raise Fail('mutant does not apply')
  run.sh(['git','-C',src,'-c','user.name=E2E','-c','user.email=installer-fixture@example.invalid','commit','-qam','E2E mutant '+Path(mutant).name],cwd=F,env=os.environ.copy())
  commit=subprocess.check_output(['git','-C',src,'rev-parse','HEAD'],text=True).strip();run.log(f'MUTANT commit {commit} (in the throwaway clone only)')
 (F/'node-preload.mjs').write_text(NODE_PRELOAD);(F/'pin-hook.mjs').write_text(PIN_HOOK);(F/'py_shim.py').write_text(PY_SHIM)
 (F/'macos_stubs.py').write_text(MACOS_STUBS);(F/'package_step.py').write_text(PACKAGE_STEP);(F/'installer.py').write_text(INSTALLER)
 # qualified closure (qualification-package.py output shape)
 q=F/'closure/release';q.mkdir(parents=True)
 for name in ['package-lock.json','runtime-manifest.json','native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift']:
  (q/name).parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src/name,q/name)
 node=shutil.which('node');py=shutil.which('python3')
 write_exec(q/'runtime/node/bin/node',f'#!/bin/sh\n# E2E STUB: Linux node instead of the pinned macOS node\nexec {node} --import {F}/node-preload.mjs "$@"\n')
 fw=q/'runtime/python/Python3.framework/Versions/3.9'
 write_exec(fw/'bin/python3.9',f'#!/bin/sh\n# E2E STUB: box python3 instead of the pinned macOS Python 3.9\nexec {py} -B {F}/py_shim.py "$@"\n')
 write_exec(fw/'Python3',"E2E stub Python3 library\n");write_exec(fw/'Resources/Python.app/Contents/MacOS/Python','#!/bin/sh\nexit 1\n')
 (F/'python-pins.json').write_text(json.dumps({str(p.relative_to(q)):sha(p) for p in [fw/'bin/python3.9',fw/'Python3',fw/'Resources/Python.app/Contents/MacOS/Python']}))
 t0=time.time();run.log('',f'copying node_modules (real copy, as the release does) from {node_modules}')
 subprocess.run(['cp','-a',str(Path(node_modules).resolve())+'/.',str(q/'node_modules')],check=True);run.log(f'  copied in {time.time()-t0:.0f}s')
 obs=q/'.zeroos-runtime';obs.mkdir(mode=0o700);(obs/('coding-recovery-observer-'+sha(src/'server/native/coding-check-helper.c'))).write_bytes(b'E2E stub observer\n')
 (q/'native/frontend').mkdir(parents=True);write_exec(q/'native/frontend/zeroos-frontend','E2E stub frontend helper\n')
 front=F/'frontend-build';front.mkdir();(front/'index.html').write_text('<!doctype html><title>zer0</title>\n');(front/'zer0.html').write_text('<!doctype html><title>zer0</title>\n');(front/'app.js').write_text('console.log("e2e");\n')
 sys.path.insert(0,str(src/'scripts'))
 import frontend_resources
 manifest=frontend_resources.write_manifest(front)
 shutil.copytree(front,q/'frontend')
 (q/'frontend-service.json').write_text(json.dumps({'schema':1,'digest':manifest['digest'],'helperSha256':sha(q/'native/frontend/zeroos-frontend')}))
 import rollback_kit
 rows=rollback_kit.inventory(q);(F/'closure/release-inventory.json').write_text(json.dumps({'schema':1,'files':rows,'digest':rollback_kit.inventory_digest(rows)},sort_keys=True,indent=2)+'\n')
 (F/'caddy').write_bytes(b'E2E stub caddy\n');(F/'caddy').chmod(0o755);(F/'caddy.sha256').write_text(sha(F/'caddy'))
 (F/'Applications').mkdir()
 return src,commit

def make_home(F,name):
 """A fresh HOME (no ~/.zeroos, no workspace) plus the morning's aside folder, made the way step 6d makes it."""
 home=F/name;home.mkdir(mode=0o700)
 return home,make_aside(home,STAMP)

def make_aside(home,stamp,*,model_ok=True):
 old=home/WORKSPACE;data=old/'data';(old/'.zeroos').mkdir(parents=True,mode=0o700)
 (old/'.zeroos/config.json').write_text(json.dumps({'dataRoot':str(data),'layoutVersion':1}))
 (data/'conversations').mkdir(parents=True);(data/'conversations/morning-chat.json').write_text('{"old":"personal data, never migrated"}\n')
 (data/'identity').mkdir();(data/'identity/store.json').write_text('{"old":"identity"}\n')
 venv=data/'runtime/mlx'
 subprocess.run([sys.executable,'-m','venv','--without-pip',str(venv)],check=True)
 site=next(venv.glob('lib/python3*/site-packages'))
 for pkg in ('mlx','mlx_lm','transformers'):(site/pkg).mkdir();(site/pkg/'__init__.py').write_text('# E2E stub package\n')
 model=data/'models/recall'/MODEL_DIRECTORY;model.mkdir(parents=True)
 (model/'model.safetensors').write_bytes(WEIGHTS if model_ok else WEIGHTS+b'changed\n')
 for n,v in [('config.json','{"hidden_size":384}\n'),('tokenizer.json','{"e2e":true}\n'),('tokenizer_config.json','{}\n'),('1_Pooling/config.json','{"pooling_mode_mean_tokens":true}\n')]:
  (model/n).parent.mkdir(parents=True,exist_ok=True);(model/n).write_text(v)
 aside=home/(WORKSPACE+'.pre-rb3-'+stamp)
 os.rename(old,aside)  # step 6d: mv -n ~/zeroos-qualification ~/zeroos-qualification.pre-rb3-<stamp>
 return aside

def env_for(F,home):
 # A fresh Mac account: no inherited zeroOS, XDG or model-cache overrides (validate-safe sets several of them).
 e={k:v for k,v in os.environ.items() if not k.startswith(('npm_','NODE_OPTIONS','ZEROOS_','XDG_','HF_','HUGGINGFACE_','TRANSFORMERS_'))}
 tmp=F/('tmp-'+home.name);tmp.mkdir(exist_ok=True)
 e.update(HOME=str(home),TMPDIR=str(tmp),E2E_HOME=str(home),E2E_FIXTURE=str(F),E2E_FACTORY_PIN=FACTORY_PIN,E2E_SYNTHETIC_PIN=hashlib.sha256(WEIGHTS).hexdigest(),
          E2E_RELEASE_ID=RELEASE_ID,E2E_BUILD=BUILD_VERSION,E2E_WORKSPACE=WORKSPACE,PYTHONDONTWRITEBYTECODE='1')
 return e

def main():
 a=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
 a.add_argument('--commit',default='HEAD');a.add_argument('--transcript');a.add_argument('--keep',action='store_true')
 a.add_argument('--node-modules',default=str(REPO/'node_modules'))
 a.add_argument('--mutant',help='a patch applied to the clone after checkout (mutation testing of the key checks)')
 args=a.parse_args()
 run=Run(args.transcript)
 base=Path(tempfile.mkdtemp(prefix='install-order-e2e-')).resolve();F=base
 run.log('# Install order E2E rehearsal (real package layout, fresh HOME)',f'started {time.strftime("%Y-%m-%d %H:%M:%S %Z")}','fixture <F> = '+str(F),'','STUBS (macOS-only pieces; everything else is the real code):',*['  - '+s for s in STUBS])
 try:
  src,commit=make_fixture(F,args.commit,args.node_modules,run,args.mutant)
  home,aside=make_home(F,'home')
  env=env_for(F,home)
  run.log('','## 1. PRE-SIGN: the unsigned schema-3 release (build-paired.py --release-profile: build_matched only, ad-hoc seals, no keychain)')
  r=run.sh([sys.executable,'-B',F/'package_step.py',src,commit,'presign'],cwd=src,env=env,shown='python3 native/zeroos/build-paired.py --qualified-run20 <closure> --release-profile <profile> --personal-caddy <caddy> --output <PREP>/presign-pair   [Mac-only build steps stubbed]')
  if r.returncode:raise Fail('pre-sign pair build failed')
  PAIR=Path(json.loads(r.stdout.strip().splitlines()[-1])['pair']);PRE=PAIR/'releases'/RELEASE_ID
  run.check((PRE/'identity-build.json').is_file() and (PRE/'backend-release.json').is_file() and (PRE/'scripts/qualification-setup.mjs').is_file() and not (PAIR/'installation-package.json').exists(),'pre-sign release: identity-build.json, backend-release.json, scripts/; NOT an installation package')
  closure=F/'closure/release'
  run.check(not (closure/'identity-build.json').exists() and not (closure/'scripts').exists(),'the Step 1 closure itself is runtime inputs only (no scripts/, no identity-build.json): setup cannot run from it')
  pre_before=tree(PAIR)
  setup=lambda dry,h=home,e=env,asd=aside,R=PRE:run.sh([R/'runtime/node/bin/node','--import',R/'node_modules/tsx/dist/loader.mjs',R/'scripts/qualification-setup.mjs',*(['--dry-run'] if dry else []),'--from',asd],cwd=R,env=e,
     shown='"$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" "$REL/scripts/qualification-setup.mjs" '+('--dry-run ' if dry else '')+'--from "$HOME/zeroos-qualification.pre-rb3-$T"   [REL = <PREP>/presign-pair/releases/<id>]')
  home_before=tree(home)

  run.log('','## 2b. Pin mismatch: an aside model whose weights differ from the pin is never reused (second aside folder, same HOME)')
  bad=make_aside(home,'20261101-1100',model_ok=False);before2=tree(home)
  m1=setup(True,asd=bad);m2=setup(False,asd=bad)
  for r_,what in [(m1,'dry run'),(m2,'real run')]:
   run.check(r_.returncode==1 and 'is not the expected factory version' in r_.stderr,f'{what} refuses: Recall model is not the factory version')
  run.check(tree(home)==before2,'nothing created, moved or changed in HOME (no workspace, mismatched model stays in its aside folder)')
  home_before=tree(home)

  run.log('','## 3. PRE-SIGN U28 setup dry run from the unsigned release')
  s1=setup(True)
  run.check(s1.returncode==0 and 'Dry run complete: nothing was created, moved or changed.' in s1.stdout,'setup dry run completes (no load-time configuration refusal)')
  run.check('Check MLX runtime: created for this exact path' in s1.stdout,'MLX runtime: created for this exact path')
  run.check('Recall approval: will be written for the moved model (Recall on by default' in s1.stdout or 'will be copied to' in s1.stdout,'Recall approval planned (Recall ON by default)')
  run.check(tree(home)==home_before,'dry run changed nothing in HOME')

  run.log('','## 4. PRE-SIGN U28 setup (real run) from the unsigned release')
  aside_before=tree(aside);moved_rel=['data/runtime/mlx','data/models/recall/'+MODEL_DIRECTORY]
  inode={m:(aside/m).lstat().st_ino for m in moved_rel}
  s2=setup(False)
  out=s2.stdout
  run.check(s2.returncode==0 and out.rstrip().endswith('Fresh setup complete.'),'real setup completes')
  for line in ['Layout 2:   content-layout.json, .zeroos-root.json and config.json created fresh','Synthetic Identity initialized. No service or app started.','Moved MLX runtime:','Moved Recall model:','runtime preflight OK']:
   run.check(line in out,'output has: '+line)
  new=home/WORKSPACE
  cfg=json.loads((new/'.zeroos/config.json').read_text()) if (new/'.zeroos/config.json').is_file() else {}
  run.check(cfg=={'dataRoot':str(new/'data'),'layoutVersion':2},'config.json = {dataRoot: ~/zeroos-qualification/data, layoutVersion: 2}')
  run.check((new/'.zeroos/semantic-recall-approval.json').is_file() and stat.S_IMODE((new/'.zeroos/semantic-recall-approval.json').stat().st_mode)==0o600,'Recall approval written (0600)')
  run.check(not (new/'data/conversations/morning-chat.json').exists() and (new/'data/identity/store.json').is_file() and json.loads((new/'data/identity/store.json').read_text()).get('old') is None,'R19: fresh data (old conversations/Identity not migrated)')
  for m in moved_rel:run.check((new/m).exists() and (new/m).lstat().st_ino==inode[m] and not (aside/m).exists(),f'R22: {m} moved by rename (same inode), not copied')
  after=tree(aside)
  run.check(after=={k:v for k,v in aside_before.items() if not any(k==m or k.startswith(m+'/') for m in moved_rel)},'aside folder: everything else unchanged (nothing deleted)')
  run.check((new/'data/runtime/mlx').exists() and tree(new/'data/runtime/mlx')=={k[len('data/runtime/mlx/'):]:v for k,v in aside_before.items() if k.startswith('data/runtime/mlx/')},'MLX runtime bytes unchanged after the move')
  run.check(not (home/'.zeroos').exists(),'no ~/.zeroos created')
  run.check(tree(PAIR)==pre_before,'the pre-sign release is byte-identical after running setup from it')
  ws_after_setup=tree(new) if new.exists() else None

  run.log('','## 5a. SIGN and package (phone-release-package.package: a second build_matched, then prepare with the signer)')
  r=run.sh([sys.executable,'-B',F/'package_step.py',src,commit,'package'],cwd=src,env=env,shown='python3 scripts/phone-release-package.py ... (release_profile_mint reused, build_matched, prepare)   [signer stubbed]')
  if r.returncode:raise Fail('packaging failed')
  info=json.loads(r.stdout.strip().splitlines()[-1]);PKG=Path(info['package']);SHA=info['packageSHA256'];HID=info['keyHelperIdentity']
  REL=PKG/'releases'/RELEASE_ID
  run.check(sorted(p.name for p in PKG.iterdir())==['ZER0.app','installation-package.json','release-inventory.json','releases','zeroOS.app'],'package layout: ZER0.app, zeroOS.app, releases/<id>, release-inventory.json, installation-package.json')
  run.check((REL/'identity-build.json').is_file() and (REL/'personal-access.json').is_file() and (REL/'backend-release.json').is_file(),'release carries identity-build.json, personal-access.json, backend-release.json (a COPY, not a link to the repo)')
  run.check(not (REL/'server').is_symlink() and (REL/'node_modules').is_dir() and not (REL/'node_modules').is_symlink(),'server/ and node_modules/ are real copies inside the release')
  run.check(all((REL/n).read_bytes()==(PRE/n).read_bytes() for n in ('identity-build.json','personal-access.json','backend-release.json','scripts/qualification-setup.mjs','scripts/qualification.py','scripts/identity_selection.py')),'the signed package release has the same Identity policy, backend release, Personal access and setup code as the pre-sign release')
  run.check(new.exists() and tree(new)==ws_after_setup,'packaging did not touch the workspace')
  pkg_before=tree(PKG)
  install=lambda apply,h=home,e=env:run.sh([sys.executable,'-B',F/'installer.py',src/'scripts/native_installation.py','--package',PKG,'--package-sha',SHA,'--key-helper-identity',HID,*(['--apply','--confirm-off'] if apply else []),'--owner-uid',str(os.getuid()),'--applications',F/'Applications'],
     cwd=src,env=e,shown='python3 scripts/native_installation.py --package "$PKG" --package-sha <SHA> --key-helper-identity <HELPER-ID> '+('--apply --confirm-off ' if apply else '')+'--owner-uid "$(id -u)"   [+ --applications <F>/Applications: stub]')
  msg0=lambda r:(r.stdout+r.stderr).strip().splitlines()[-1:]

  run.log('','## 2. Install without setup (wrong order): the dry run must refuse exactly like --apply  [the E2E workspace is moved aside for this check, then back]')
  hidden=home/(WORKSPACE+'.e2e-hidden')
  if new.exists():os.rename(new,hidden)
  hb=tree(home)
  d0=install(False);a0=install(True)
  run.check(a0.returncode==1 and 'Installation refused:' in a0.stderr and WORKSPACE in a0.stderr,'apply without a workspace refuses (workspace/config missing)')
  run.check(d0.returncode==a0.returncode and msg0(d0)==msg0(a0),'dry run agrees with apply (same exit, same refusal)')
  run.check(tree(home)==hb and not any((F/'Applications').iterdir()),'nothing written to HOME or Applications')
  if hidden.exists():os.rename(hidden,new)

  run.log('','## 2c. Apply-only refusals are seen by the dry run too (read-only probe): a held installation lock, an unwritable Applications')
  support=home/'Library/Application Support/zeroOS';support.mkdir(parents=True,exist_ok=True);lockf=support/'installation.lock'
  import fcntl
  fd=os.open(lockf,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
  hb=tree(home)
  try:d3=install(False);a3=install(True)
  finally:os.close(fd)
  run.check(a3.returncode==1 and 'Another installation transaction owns the lock' in a3.stderr,'apply refuses while another transaction holds the installation lock')
  run.check(d3.returncode==1 and msg0(d3)==msg0(a3),'dry run refuses the same way (the lock is only test-locked and released)')
  run.check(tree(home)==hb and not any((F/'Applications').iterdir()),'nothing written by either')
  (F/'Applications').chmod(0o555)
  try:d4=install(False);a4=install(True)
  finally:(F/'Applications').chmod(0o755)
  run.check(a4.returncode==1 and 'Permission denied' in a4.stderr,'apply refuses: no write permission in Applications (staging, U23)')
  run.check(d4.returncode==1 and 'Cannot create the staging folder' in d4.stderr,'dry run refuses too: no write permission in Applications')
  run.check(not any((F/'Applications').iterdir()),'nothing staged in Applications')

  run.log('','## 5. POST-SIGN: install dry run (every apply check), then apply')
  d1=install(False)
  ok=run.check(d1.returncode==0,'install dry run passes after setup')
  targets=json.loads(d1.stdout) if ok else {}
  a1=install(True)
  run.check(a1.returncode==0,'install apply passes')
  receipt=json.loads(Path(a1.stdout.strip().splitlines()[-1]).read_text()) if a1.returncode==0 else {}
  run.check(receipt.get('state')=='installed' and receipt.get('releaseID')==RELEASE_ID and sorted(receipt.get('published',[]))==sorted(targets),'receipt: installed, all dry-run targets published')
  run.check(bool(targets) and all(Path(p).exists() for p in targets.values()),'every dry-run target path now exists (dry run and apply agree)')
  d2=install(False)
  run.check(d2.returncode==1 and 'Existing/conflicting/partial installation' in d2.stderr,'a second dry run refuses like a second apply would (targets exist)')
  run.check(tree(PKG)==pkg_before,'the signed package is byte-identical after the dry runs and the apply')
  runtime=Path(targets.get('runtime',F/'missing'))

  run.log('','## 6. Recall ON in the installed runtime (first-start selection, layout 2, approval verifies)')
  probe='''await import('./server/qualificationStartup.ts');const c=await import('./server/config.ts');const s=await import('./server/semanticExecution.ts');const r=await import('./server/semanticRecall.ts');
const cfg=await c.readConfig();const id=await s.verifyExecutionAssets(r.semanticModelPath());console.log(JSON.stringify({layoutVersion:cfg.layoutVersion,dataRoot:cfg.dataRoot,approval:s.semanticApprovalPath(),recall:'ON',identity:id.slice(0,12)}));'''
  p=run.sh([runtime/'runtime/node/bin/node','--import',runtime/'node_modules/tsx/dist/loader.mjs','--input-type=module','--eval',probe],cwd=runtime,env=env,shown='"$RUNTIME/runtime/node/bin/node" --import tsx --eval <select; readConfig; verifyExecutionAssets(semanticModelPath())>')
  v=json.loads(p.stdout.strip().splitlines()[-1]) if p.returncode==0 else {}
  run.check(v.get('recall')=='ON' and v.get('layoutVersion')==2 and v.get('dataRoot')==str(new/'data') and v.get('approval')==str(new/'.zeroos/semantic-recall-approval.json'),'R23: Recall ON (the approval verifies against the moved model) in the installed release; config layout 2 in the bound workspace')
  run.log('','## 6b. Recall admission fallback (approval moved aside, never deleted; admitted again from the installed release)')
  appr=new/'.zeroos/semantic-recall-approval.json';kept=new/'.zeroos/semantic-recall-approval.e2e-moved-aside.json';os.rename(appr,kept)
  ad=run.sh([runtime/'runtime/node/bin/node','--import',runtime/'node_modules/tsx/dist/loader.mjs',runtime/'scripts/admit-semantic-recall.ts','--approve-installed-recall-model'],cwd=runtime,env=env,shown='"$RUNTIME/runtime/node/bin/node" --import tsx scripts/admit-semantic-recall.ts --approve-installed-recall-model')
  run.check(ad.returncode==0 and appr.is_file() and json.loads(appr.read_text())==json.loads(kept.read_text()),'admission writes the same approval into the selected workspace')
  run.check(not (home/'.zeroos').exists(),'still no ~/.zeroos')

  run.log('','## 7. iPhone and browser setup need no Terminal step (205 S8-a D1/D4): the store was born with the remote section; no profile at install')
  # docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8: Setup on a release that carries personal-access.json
  # births the Identity store with the empty remote section; the private connection profile is published later, in the app
  # (Connect iPhone access, or Network > Home network > Set up), never by a script. Those in-app steps need the running
  # Supervisor and a person's confirmation: NOT exercised by this stubbed E2E.
  store=json.loads((new/'data/identity/store.json').read_text())
  run.check(store.get('schemaVersion')==3 and isinstance(store.get('remote'),dict) and store['remote'].get('credentials')==[] and store['remote'].get('invitations')==[],'D1: Identity store born with the empty remote section (schemaVersion 3)')
  cfg=json.loads((new/'.zeroos/config.json').read_text())
  run.check(cfg=={'dataRoot':str(new/'data'),'layoutVersion':2},'D1: no privateConnection profile written at install')
  run.log('  [not run here] in-app Connect iPhone access / Home network Set up (need the running Supervisor and a person)')
  p2=run.sh([runtime/'runtime/node/bin/node','--import',runtime/'node_modules/tsx/dist/loader.mjs','--input-type=module','--eval',probe],cwd=runtime,env=env,shown='(again) select; readConfig; verifyExecutionAssets')
  v2=json.loads(p2.stdout.strip().splitlines()[-1]) if p2.returncode==0 else {}
  run.check(v2.get('recall')=='ON' and v2.get('layoutVersion')==2,'R23: Recall still ON after step 7')
  run.check(not (home/'.zeroos').exists(),'still no ~/.zeroos')

 except Exception as e:  # recorded in the transcript, never hidden
  import traceback
  run.failures.append('aborted: '+repr(e));run.log('ABORT: '+repr(e),traceback.format_exc())
 finally:
  run.log('',f'checks: {run.checks}, failed: {len(run.failures)}')
  for f in run.failures:run.log('  FAILED: '+f)
  run.log('E2E RESULT: '+('PASS' if not run.failures and run.checks>0 else 'FAIL'))
  run.save()
  if args.keep:run.log('kept '+str(F))
  else:shutil.rmtree(F,ignore_errors=True)
 sys.exit(0 if not run.failures and run.checks>0 else 1)

if __name__=='__main__':main()
