"""Private release-folder check for the signing sitting.

205 X14/X15/X22 (Owner L216, L217, L226): the sitting has no typed name list and the build runs no
dependency content scan, so only the private-folder check remains here.
"""
import os
import stat


def require(condition):
    if not condition:
        raise ValueError('The private signing release folder differs.')


def private_folder(folder):
    info = folder.lstat()
    require(folder.resolve(strict=True) == folder and stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700)
