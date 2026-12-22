"""Test-only source reader assembly. No signing, installation, service, or download.
Uses existing pinned Node and lock-matched dependencies. This fixture's synthetic
release profile exercises production verification; it is NOT a native release.
"""
import hashlib,io,json,os,shutil,subprocess,sys,tarfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import desktop_release,rollback_kit

def assemble(parent,node,modules,revision="HEAD"):
 parent=Path(parent).resolve();assert str(parent).startswith('/private/tmp/')
 node=Path(node);modules=Path(modules).resolve();pin=json.loads((ROOT/'runtime-manifest.json').read_text())
 assert hashlib.sha256(node.read_bytes()).hexdigest()==pin['sha256'],'Existing exact pinned Node required'
 assert (modules/'tsx/dist/loader.mjs').is_file()
 commit=subprocess.check_output(['git','rev-parse',revision],cwd=ROOT,text=True).strip();tree=subprocess.check_output(['git','rev-parse',revision+'^{tree}'],cwd=ROOT,text=True).strip()
 reader=parent/('c14-synthetic-'+commit[:7]);reader.mkdir(parents=True)
 archive=subprocess.check_output(['git','archive',commit],cwd=ROOT)
 with tarfile.open(fileobj=io.BytesIO(archive)) as tar:tar.extractall(reader)
 shutil.copytree(modules,reader/'node_modules',symlinks=True)
 target=reader/pin['executable'];target.parent.mkdir(parents=True);shutil.copy2(node,target)
 python=reader/'runtime/python/Python3.framework/Versions/3.9/bin/python3.9'
 python.parent.mkdir(parents=True,exist_ok=True)
 python.write_text('#!/bin/sh\nexec /usr/bin/python3 "$@"\n');python.chmod(0o755)
 (reader/'.zeroos-runtime').mkdir(exist_ok=True)
 sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
 names=subprocess.check_output(['git','ls-tree','-rz','--name-only',revision],cwd=ROOT).decode().split('\0');hashes={n:sha(reader/n) for n in names if n and (reader/n).is_file()}
 (reader/'product-source-inventory.json').write_text(json.dumps(hashes))
 profile={'schema':1,'releaseID':reader.name,'productCommit':commit,'productTree':tree,'frontendDigest':hashlib.sha256(b'SYNTHETIC NO FRONTEND').hexdigest(),'launcherSha256':sha(reader/'scripts/launcher.py'),'controllerIntentsSha256':sha(reader/'scripts/controller_intents.py'),'productInventorySha256':desktop_release.source_inventory_digest(hashes),'buildVersion':'1'}
 (reader/'backend-release.json').write_text(json.dumps({'releaseID':reader.name}))
 (reader/'scripts/release-profiles'/f'{reader.name}.json').write_text(json.dumps(profile))
 # Frozen fixture reader: Python cannot create cache files in this tree. Operational
 # launcher directory remains writable, as allowed by immutable_runtime.
 for p in sorted(reader.rglob('*'),key=lambda p:len(p.parts),reverse=True):
  if not p.is_symlink() and '.zeroos-runtime' not in p.parts:p.chmod(p.stat().st_mode&~0o222)
 reader.chmod(0o500)
 proof=reader.parent/(reader.name+'.inventory.json');proof.write_text(json.dumps({'schema':1,'files':rollback_kit.inventory(reader)}))
 result={'reader':str(reader),'inventorySHA256':sha(proof),'sourceCommit':commit,'sourceTree':tree,'ownedNodeSHA256':pin['sha256'],'ownedNodeVersion':pin['version'],'kind':'synthetic source reader, no native release qualification'}
 (parent/'reader.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
if __name__=='__main__':assemble(*sys.argv[1:])
