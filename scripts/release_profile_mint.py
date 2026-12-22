"""U16 (RB3 phone): mint a schema-3 required-production-Identity release profile. Reads git objects and the qualified closure
only; writes one fresh file. No signing, network, keychain, home or service effects. The profile shape is frozen in
handoff/rb3-phone/PROFILE-SCHEMA3-FROZEN.md and is validated by desktop_release.validate_profile before it is written."""
import argparse,hashlib,json,os,subprocess,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import desktop_release as dr
from self_fix_source import git as offline_git

def verify_update_source_history(source, previous, target):
    """Prove ancestry of the two verified product pins, even when packaging files differ."""
    source = Path(source).resolve(strict=True)
    try:
        top = offline_git(source, 'rev-parse', '--show-toplevel').decode().rstrip('\n')
        if Path(top).resolve() != source:
            raise ValueError('The update source history must be checked in the packaging checkout.')
        grafts = offline_git(source, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts').decode().rstrip('\n')
        if os.path.lexists(grafts) and Path(grafts).stat().st_size:
            raise ValueError('The update source history must use unmodified Git parent records.')
        for profile in (previous, target):
            commit = profile['productCommit']
            kind = offline_git(source, 'cat-file', '-t', commit).strip()
            tree = offline_git(source, 'rev-parse', '--verify', commit + '^{tree}').strip()
            if kind != b'commit' or tree != profile['productTree'].encode('ascii'):
                raise ValueError('The update source history does not match the pinned commit and tree.')
        try:
            offline_git(source, 'merge-base', '--is-ancestor', previous['productCommit'], target['productCommit'])
        except subprocess.CalledProcessError as error:
            if error.returncode == 1:
                raise ValueError('The update candidate does not descend from the signed predecessor in the available Git history.') from None
            raise
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError('The update source history is unavailable. Use the complete engineering checkout.') from error

def product_hashes(source,commit):
    """Same set and digest as desktop_release.verify_product_source, computed from git objects (worktree independent)."""
    entries=subprocess.check_output(['git','ls-tree','-rz',commit],cwd=source).decode().split('\0');hashes={}
    for entry in entries:
        if not entry:continue
        metadata,path=entry.split('\t',1);mode,kind,blob=metadata.split()
        if dr.excluded_from_product_inventory(path):continue
        if kind!='blob' or mode not in ('100644','100755'):raise ValueError('Product source unavailable: '+path)
        data=subprocess.check_output(['git','cat-file','blob',blob],cwd=source)
        hashes[path]=hashlib.sha256(data).hexdigest()
    return hashes

def mint(source,commit,qualified,release_id,build_version,workspace,personal_access=False,personal_replies=False,*,official_signing=None):
    """B1 (FROZEN v2): workspace is the profile-bound data location under home (device round: the U28 root 'zeroos-qualification');
    it is required and never defaulted, so a minted production profile can never select ~/.zeroos."""
    from identity_selection import valid_workspace
    if not valid_workspace(workspace):raise ValueError('Invalid production workspace binding')  # FROZEN v3: refused before any git or file work
    source=Path(source).resolve(strict=True);qualified=Path(qualified).resolve(strict=True)
    if personal_replies and not personal_access:raise ValueError('Replies require personal access')
    commit=subprocess.check_output(['git','rev-parse','--verify',commit+'^{commit}'],cwd=source,text=True).strip()
    tree=subprocess.check_output(['git','rev-parse',commit+'^{tree}'],cwd=source,text=True).strip()
    hashes=product_hashes(source,commit);frontend=dr.resolve_frontend(qualified)
    profile={'schema':3,'releaseID':release_id,'productCommit':commit,'productTree':tree,'frontendDigest':frontend['digest'],
             'launcherSha256':hashes['scripts/launcher.py'],'controllerIntentsSha256':hashes['scripts/controller_intents.py'],
             'productInventorySha256':dr.source_inventory_digest(hashes),'buildVersion':str(build_version),
             'qualifiedInventorySha256':dr.sha(qualified.parent/'release-inventory.json'),'frontendHelperSha256':dr.sha(frontend['helper']),
             'identity':{'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':workspace}}
    if personal_access:profile['personalAccess']={'schema':1,'address':'127.0.0.1',**({'personalReplies':True} if personal_replies else {})}
    if int(build_version)>=69204:
        from installer_owned_signed_python import measure_signed_python
        profile['ownedPython']=measure_signed_python(qualified,official_signing)
    profile=dr.validate_profile(profile)
    dr.verify_product_source(source,profile)  # The packaging worktree must be exactly the commit.
    dr.verify_qualified(qualified,profile)
    return profile

def main(argv=None):
    a=argparse.ArgumentParser(description=__doc__)
    for name in ('source','commit','qualified','release-id','workspace','output'):a.add_argument('--'+name,required=True)
    a.add_argument('--build-version',required=True)
    a.add_argument('--official-signing',type=Path,help='Independent public signing descriptor for build 69204 and later')
    a.add_argument('--personal-access',action='store_true');a.add_argument('--personal-replies',action='store_true')
    v=a.parse_args(argv);output=Path(v.output)
    if output.exists() or output.is_symlink():raise SystemExit('Fresh output path required')
    profile=mint(v.source,v.commit,v.qualified,v.release_id,v.build_version,v.workspace,v.personal_access,v.personal_replies,official_signing=json.loads(v.official_signing.read_bytes()) if v.official_signing else None)
    fd=os.open(output,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o644)
    with os.fdopen(fd,'w') as f:f.write(json.dumps(profile,sort_keys=True,indent=2)+'\n')
    print(json.dumps({'releaseID':profile['releaseID'],'productCommit':profile['productCommit'],'personalAccess':'personalAccess' in profile}))

if __name__=='__main__':main()
