"""Remove only a Mac validator fixture with a held directory descriptor."""
import os
from pathlib import Path
import re
import stat
import sys


def main():
    # The caller holds this directory open from creation, even across a rename.
    directory = os.fstat(3)
    name, = sys.argv[1:]
    if (sys.platform != 'darwin' or not re.fullmatch(r'zeroos-validate-safe-[A-Za-z0-9]{6}', name)
            or not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid()
            or directory.st_mode & 0o077):
        raise ValueError('Unrecognized validation fixture.')
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from installer_retention import _remove
    from installer_retention_custody import open_parent
    with open_parent(Path('/private/tmp')) as parent:
        if (directory.st_dev != os.fstat(parent).st_dev
                or not os.path.samestat(os.stat(name, dir_fd=parent, follow_symlinks=False), directory)):
            raise ValueError('The validation fixture changed.')
        _remove(parent, name, directory.st_dev, held=3)


if __name__ == '__main__':
    main()
