"""Names reserved for engine evidence in the installation support directory."""

import os

FLOOR = 'installer-engine-floor-v1.json'
WITNESSES = 'installer-engine-floor-witnesses-v1'


def floor_evidence_present(parent_fd):
    """Any named entry counts, including a dangling link or an empty directory."""
    for name in (FLOOR, WITNESSES):
        try:
            os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        return True
    return any(name.startswith(FLOOR + '.') for name in os.listdir(parent_fd))


def require_no_floor_evidence(parent_fd):
    if floor_evidence_present(parent_fd):
        raise ValueError('Earlier installer files are present.')
