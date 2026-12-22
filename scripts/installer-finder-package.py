"""Package a signed, private Finder update for its enrolled recipient."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

from installer_finder_delivery import CARRIER, IDENTIFIER, META, PAYLOAD, SHORTCUT, resolve
from installer_issuer_runtime import ISSUER_APP, ISSUER_ID, real_directory
from installer_update_policy import allows_scoped_update
from native_installation import verify_package, verify_update_package_form


def run(*args):
    subprocess.run(list(map(str, args)), check=True, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def check_sources(incoming, previous):
    manifests = []
    for package in (incoming, previous):
        root, pin, helper = package
        root = real_directory(root)
        manifest = verify_package(root, pin, helper)
        verify_update_package_form(root, manifest)
        manifests.append(manifest)
    current, prior = manifests
    if (incoming[2] != previous[2] or incoming[1] == previous[1]
            or prior['releaseProfile']['identity'] != current['releaseProfile']['identity']
            or current.get('localSigning') != prior.get('localSigning')
            or not allows_scoped_update(incoming[0], previous, current, prior)):
        raise ValueError('These releases do not form a currently authorized update for this computer.')
    return current['releaseProfile']['buildVersion'], prior['releaseProfile']['buildVersion']


def write_layout(folder, incoming, previous):
    payload = folder/PAYLOAD
    payload.mkdir(mode=0o700, parents=True)
    for role, package in (('incoming', incoming), ('previous', previous)):
        run('/usr/bin/ditto', '--norsrc', '--noextattr', '--noacl', package[0], payload/role)
    (folder/SHORTCUT).symlink_to(Path(PAYLOAD)/'incoming'/ISSUER_APP)
    bundle = payload/CARRIER
    (bundle/'Contents').mkdir(mode=0o700, parents=True)
    info = {**META, 'IncomingManifestSHA256': incoming[1], 'PreviousManifestSHA256': previous[1],
            'KeyHelperIdentity': incoming[2]}
    (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    return bundle


def package_bytes(root):
    return sum(item.lstat().st_size for item in root.rglob('*') if item.is_symlink() or item.is_file())


def assemble(incoming, previous, signer, destination):
    if not isinstance(signer, str) or not re.fullmatch(r'[0-9A-Fa-f]{40}', signer):
        raise ValueError('Use the verified Developer ID Application certificate fingerprint for this issuer.')
    destination = Path(destination).absolute()
    parent = real_directory(destination.parent)
    if (destination.suffix != '.zip' or os.path.lexists(destination)
            or any(parent == item[0] or item[0] in parent.parents for item in (incoming, previous))):
        raise ValueError('Choose a new private ZIP outside both input packages.')
    target, before = check_sources(incoming, previous)
    requirement = ('anchor apple generic and certificate leaf = H"' + signer.upper() + '" and '
                   'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "' + ISSUER_ID + '"')
    run('/usr/bin/codesign', '--verify', '--strict', '-R='+requirement, incoming[0]/ISSUER_APP)
    sizes = [package_bytes(package[0]) for package in (incoming, previous)]
    # The staging folder, archive and round-trip extraction coexist until publication.
    if shutil.disk_usage(parent).free < 3*sum(sizes) + 256*1024**2:
        raise ValueError('Free more disk space to package and verify both releases.')
    with tempfile.TemporaryDirectory(prefix='.zeroos-private-delivery-', dir=parent) as temporary:
        stage = Path(temporary)
        folder = stage/('zeroOS Update '+target)
        bundle = write_layout(folder, incoming, previous)
        run('/usr/bin/codesign', '--sign', signer, '--identifier', IDENTIFIER, '--timestamp=none', bundle)
        archive = stage/'delivery.zip'
        run('/usr/bin/ditto', '-c', '-k', '--norsrc', '--keepParent', folder, archive)
        archive.chmod(0o600)
        extracted = stage/'unpacked'
        run('/usr/bin/ditto', '-x', '-k', archive, extracted)
        opened = extracted/folder.name
        final_incoming, final_previous = resolve(opened/PAYLOAD/'incoming', signer)
        if ((opened/SHORTCUT).resolve(strict=True) != final_incoming[0]/ISSUER_APP
                or not (opened/SHORTCUT).is_symlink()
                or {entry.name for entry in opened.iterdir()} != {PAYLOAD, SHORTCUT}
                or (final_incoming[1:], final_previous[1:]) != (incoming[1:], previous[1:])
                or check_sources(final_incoming, final_previous) != (target, before)):
            raise ValueError('The extracted Finder update does not match the two verified inputs.')
        digest = sha256()
        with archive.open('rb') as stream:
            for data in iter(lambda: stream.read(1024*1024), b''):
                digest.update(data)
        result = {'from': before, 'to': target, 'previousPackageBytes': sizes[1], 'incomingPackageBytes': sizes[0],
                  'archiveBytes': archive.stat().st_size, 'archiveSHA256': digest.hexdigest(), 'recipient': 'enrolled computer'}
        os.link(archive, destination)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for prefix in ('incoming', 'previous'):
        parser.add_argument('--'+prefix, required=True, type=Path)
        parser.add_argument('--'+prefix+'-sha', required=True)
        parser.add_argument('--'+prefix+'-helper', required=True)
    parser.add_argument('--issuer-certificate-sha1', required=True)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        result = assemble((args.incoming.absolute(), args.incoming_sha, args.incoming_helper),
                          (args.previous.absolute(), args.previous_sha, args.previous_helper),
                          args.issuer_certificate_sha1, args.output)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, 'Private update delivery refused: '+str(error)+'\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
