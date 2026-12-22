"""Release-local Node identity. No discovery, installation or fallback."""
import hashlib
import json
import os
from pathlib import Path
import platform
import stat
import sys

class RuntimeProvisioningError(RuntimeError):
    pass

def resolve_owned_node(root):
    root = Path(root).resolve()
    def refuse(reason):
        raise RuntimeProvisioningError('Owned Node provisioning required: '+reason+'. Stage the runtime matching runtime-manifest.json offline; no fallback or child launch.')
    try:
        manifest = json.loads((root / 'runtime-manifest.json').read_text())
    except (OSError, ValueError):
        refuse('runtime manifest unavailable')
    keys = {'schema', 'version', 'platform', 'architecture', 'sha256', 'executable'}
    if not isinstance(manifest, dict) or set(manifest) != keys or manifest['schema'] != 1:
        refuse('runtime manifest invalid')
    expected_arch = {'arm64':'arm64', 'aarch64':'arm64', 'x86_64':'x64'}.get(platform.machine())
    if manifest['platform'] != sys.platform or manifest['architecture'] != expected_arch:
        refuse('runtime platform/architecture mismatch')
    rel = manifest['executable']
    if not isinstance(rel, str) or not rel or Path(rel).is_absolute() or any(p in ('', '.', '..') for p in rel.split('/')):
        refuse('runtime executable location invalid')
    node = root / rel
    try:
        resolved = node.resolve(strict=True)
        if resolved != node or not resolved.is_relative_to(root):
            refuse('runtime executable must be a release-owned regular file')
        item = node.stat()
        if not stat.S_ISREG(item.st_mode) or not os.access(node, os.X_OK):
            refuse('runtime executable unavailable')
        digest = hashlib.sha256(node.read_bytes()).hexdigest()
    except OSError:
        refuse('runtime missing')
    if not isinstance(manifest['version'], str) or not manifest['version'].startswith('v'):
        refuse('runtime version invalid')
    if digest != manifest['sha256']:
        refuse('runtime hash mismatch')
    # The qualified executable hash binds version/architecture without executing
    # an unvalidated runtime to ask it about itself.
    return str(node)

if __name__ == '__main__':
    try:
        print(resolve_owned_node(Path(__file__).resolve().parent.parent))
    except RuntimeProvisioningError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
