"""Explicit engineering preparation of one new uninstalled plain Coding workspace."""
import argparse
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile

import desktop_release
import identity_selection
import identity_setup
import preview_identity
import qualification
from checkpoint_binding import correspondence
from owned_runtime import resolve_owned_node
from restore_promotion import verify_reader_release

ROOT = Path(__file__).resolve().parents[1]

def checked_pair(pair, profile_file, account, slot=preview_identity.CODING):
    pair = qualification.real(pair, account['uid'], 'directory')
    if pair == Path('/Applications') or Path('/Applications') in pair.parents:
        raise ValueError('An uninstalled pair is required')
    profile = desktop_release.load_profile(qualification.real(profile_file, account['uid'], 'file'))
    if slot not in preview_identity.PLAIN_SLOTS or preview_identity.package_slot(profile) != slot:
        raise ValueError('Only the separately built plain Coding preview can be prepared')
    policy = profile['identity']
    identity_selection.bound_account(policy, account=account)
    desktop_release.verify_product_source(ROOT, profile)
    spec = importlib.util.spec_from_file_location('coding_preview_pair', ROOT/'native/zeroos/build-paired.py')
    verifier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verifier)
    verifier.verify_matched_pair(pair, profile, require_signed_preview=True)
    release = pair/'releases'/profile['releaseID']
    inventory = release.parent/(profile['releaseID']+'.inventory.json')
    digest = desktop_release.sha(inventory)
    if digest != desktop_release.sha(pair/'release-inventory.json'):
        raise ValueError('Signed reader and matched release inventories differ')
    verify_reader_release(release, digest, profiles=release/'scripts/release-profiles')
    if identity_selection.policy(release) != policy:
        raise ValueError('Signed backend account policy differs')
    return release

def prepare(pair, profile_file, slot=preview_identity.CODING):
    account = qualification.actual_account()
    home = qualification.real(account['home'], account['uid'], 'directory')
    if slot not in preview_identity.PLAIN_SLOTS: raise ValueError("Unknown plain preview slot")
    namespace = home/slot.namespace
    if os.path.lexists(namespace):
        raise ValueError('Coding preview namespace is already occupied; preparation cannot be repeated')
    release = checked_pair(pair, profile_file, account, slot)
    executable = resolve_owned_node(release)
    # Atomic create. Anything left after a failure stays unavailable for adoption.
    namespace.mkdir(mode=0o700)
    info = namespace.lstat()
    previous_umask = os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix='zeroos-coding-prepare-') as isolated:
            env = {'PATH':'/usr/bin:/bin:/usr/sbin:/sbin', 'HOME':isolated, 'TMPDIR':isolated,
                   'TSX_DISABLE_CACHE':'1', 'LANG':'C', 'LC_ALL':'C'}
            subprocess.run([executable, '--import', str(release/'node_modules/tsx/dist/loader.mjs'),
                            '--input-type=module','--eval',
                            "import {prepareEmptyWorkspace} from './scripts/coding-preview-workspace.mjs'; await prepareEmptyWorkspace(...process.argv.slice(1))",
                            str(namespace),str(info.st_dev),str(info.st_ino)], env=env, cwd=release, stdin=subprocess.DEVNULL, check=True)
        pending = qualification.real(namespace/'pending-config'/'config.json', account['uid'], 'file')
        checkpoint = namespace/'first-use-checkpoint'
        root = namespace/'data'
        identity_setup.coding_checkpoint({'workspaceParent':str(namespace)},str(checkpoint))
        copied = qualification.real(checkpoint/'.zeroos'/'config.json', account['uid'], 'file')
        if pending.read_bytes()!=copied.read_bytes() or identity_selection.read_json(pending)!={'dataRoot':str(root),'layoutVersion':1}:
            raise ValueError('Prepared selection and checkpoint differ')
        identity_setup.require_blank_coding_contents(root, account['uid'])
        correspondence(root, checkpoint/'ZeroOS', True)
        if (info.st_dev,info.st_ino) != (namespace.stat().st_dev,namespace.stat().st_ino):
            raise ValueError('Claimed workspace changed before publication')
        config = namespace/'.zeroos'
        config.mkdir(mode=0o700)
        # Exclusive publication: selection refuses multiply-linked config files,
        # including a crash between the link and removal of its pending name.
        os.link(pending, config/'config.json', follow_symlinks=False)
        pending.unlink()
        pending.parent.rmdir()
        selected = identity_selection.select(release)
        identity_setup.require_blank_coding_root(selected)
        identity_setup.checkpoint_selection(selected, str(checkpoint), None)
        return checkpoint
    finally:
        os.umask(previous_umask)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pair', type=Path, required=True)
    parser.add_argument('--profile', type=Path, required=True)
    parser.add_argument('--first-user', action='store_true')
    args = parser.parse_args()
    print(prepare(args.pair, args.profile, preview_identity.FIRST_USER if args.first_user else preview_identity.CODING))
