"""Offline guard for scripts/private-connection-setup.mjs on the installed production build (REMOTE-SECTION-INIT-CONTRACT §3.1-3.3).

Selection runs first (identity_selection.select on this release: account, backend pin, marker, workspace, layout), because in an
installed release qualification.configuration_directory refuses until selection ran (FIX-B1). Then a clean OFF
(restore_promotion.require_clean_off: last-session.json in the bound configuration directory) and no zeroOS service on the
product ports. Then it takes identity-maintenance.lock (created if absent, as identity_setup does) and every existing launcher and
installation lock, each flock exclusive non-blocking (a --dry-run creates no lock file), and HOLDS them until its stdin closes (the setup step closes it when done).
Prints one JSON line: {"ok":true,...} once held, or {"ok":false,"reason":...}. Never prints the home, a Team ID or a store id.
"""
import fcntl,json,os,stat,sys
from pathlib import Path

PORTS=(8080,8787,8090)

def lock_paths(selected,release):
    import restore_promotion as rp
    home=Path(selected['home']);releases=home/rp.SUPPORT/'releases'
    existing=sorted(releases.glob('*/.zeroos-runtime/launcher.lock')) if releases.is_dir() else []
    own=Path(selected['configurationDirectory'])/'identity-maintenance.lock'
    others=[Path(release)/'.zeroos-runtime/launcher.lock',*existing,home/rp.SUPPORT/'installation.lock']
    return own,[p for i,p in enumerate(others) if p not in others[:i]]

def take(path,uid,create,held):
    flags=os.O_RDWR|os.O_NOFOLLOW|(os.O_CREAT if create else 0)
    try:fd=os.open(path,flags,0o600)
    except FileNotFoundError:
        if create:raise
        return  # no lock file: nobody holds it
    held.append(fd);info=os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=uid or info.st_nlink!=1:raise ValueError('A zeroOS lock file is not a private regular file ('+path.name+')')
    try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:raise ValueError('zeroOS or another maintenance step holds '+path.name+'; quit zeroOS and wait for it to finish')

def guard(release,*,dry_run=False,select=None,clean_off=None,services_absent=None):
    import identity_selection as selection
    import restore_promotion as rp
    selected=(select or selection.select)(release)
    if selected.get('mode')!='production-required' or selected.get('scope')!='production' or selected.get('personalAccess') is None or selected.get('personalPreview') is not None:
        raise ValueError('This release is not the installed production build with phone access')
    marker=Path(selected['configurationDirectory'])/'last-session.json'
    info=marker.lstat() if os.path.lexists(marker) else None
    if info is None or not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_uid!=os.getuid():
        raise ValueError('zeroOS has not recorded a clean OFF (last-session.json is missing or not a regular file); start and quit zeroOS once')
    (clean_off or rp.require_clean_off)(Path(selected['home']))
    (services_absent or rp.require_services_absent)(PORTS)
    held=[]
    try:
        own,others=lock_paths(selected,release)
        take(own,os.getuid(),not dry_run,held)  # a dry run creates nothing
        for p in others:take(p,os.getuid(),False,held)
    except BaseException:
        for fd in held:os.close(fd)
        raise
    return selected,held

def main(argv):
    import restore_promotion as rp
    if len(argv) not in (1,2) or argv[1:] not in ([],['--dry-run']):
        print(json.dumps({'ok':False,'reason':'Expected the release folder [--dry-run]'}),flush=True);return 2
    try:
        selected,held=guard(Path(argv[0]),dry_run=argv[1:]==['--dry-run'])
    except (OSError,ValueError,KeyError,TypeError,rp.PromotionError) as error:
        print(json.dumps({'ok':False,'reason':str(error).split('\n')[0][:200]}),flush=True);return 1
    print(json.dumps({'ok':True,'workspace':selected.get('workspace'),'locks':len(held)}),flush=True)
    sys.stdin.read()  # hold every lock until the setup step closes our stdin (or exits)
    return 0

if __name__=='__main__':
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    sys.exit(main(sys.argv[1:]))
