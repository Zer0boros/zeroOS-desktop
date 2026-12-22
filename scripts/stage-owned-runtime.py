#!/usr/bin/env python3
"""Explicit offline provisioning into an already copied, external test release."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from owned_runtime import resolve_owned_node

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--release', required=True, type=Path)
parser.add_argument('--input', required=True, type=Path)
parser.add_argument('--notice', required=True, type=Path, help='Node distribution LICENSE including third-party notices')
args = parser.parse_args()
root = args.release.resolve(strict=True)
source_root = Path(__file__).resolve().parent.parent
if root == source_root or source_root in root.parents:
    parser.error('stage only an external copied release, never this source checkout')
manifest = json.loads((root / 'runtime-manifest.json').read_text())
# Nothing is executed until input bytes match the copied release manifest.
if hashlib.sha256(args.input.read_bytes()).hexdigest() != manifest['sha256']:
    parser.error('input runtime hash mismatch; nothing staged')
notice = args.notice.read_bytes()
if not notice:
    parser.error('distribution notice is empty')
destination = root / manifest['executable']
if destination.is_absolute() and (root not in destination.parents or '..' in destination.parts):
    parser.error('invalid release executable location')
if destination.exists() or destination.is_symlink():
    parser.error('runtime already exists; this helper never updates a release')
destination.parent.mkdir(parents=True, exist_ok=True)
if destination.parent.resolve() != destination.parent:
    parser.error('runtime directory must be release owned')
with tempfile.NamedTemporaryFile(prefix='.node-stage-', dir=destination.parent, delete=False) as temp:
    staged = Path(temp.name)
try:
    shutil.copyfile(args.input, staged)
    staged.chmod(0o755)
    if hashlib.sha256(staged.read_bytes()).hexdigest() != manifest['sha256']:
        parser.error('copied runtime hash mismatch')
    # No replacement of a concurrently provisioned executable.
    import os
    os.link(staged, destination)
finally:
    staged.unlink()
node = resolve_owned_node(root)
identity = json.loads(subprocess.check_output([node, '-p', 'JSON.stringify({version:process.version,platform:process.platform,architecture:process.arch})'], text=True, env={'PATH':'/usr/bin:/bin'}))
if any(identity[key] != manifest[key] for key in identity):
    parser.error('qualified runtime metadata mismatch; staged evidence retained')
(destination.parent.parent / 'LICENSE').write_bytes(notice)
(destination.parent.parent / 'PROVENANCE.json').write_text(json.dumps({'manifest':manifest,'noticeSha256':hashlib.sha256(notice).hexdigest(),'provisioning':'explicit offline copy; no startup provisioning'},indent=2)+'\n')
print(json.dumps({'executable':node, **identity, 'sha256':manifest['sha256']}))
