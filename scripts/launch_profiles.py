"""Closed service roles shared by launcher startup and diagnostic capture."""
from dataclasses import dataclass

@dataclass(frozen=True)
class LaunchProfile:
    name: str
    roles: tuple
    ports: tuple

_PROFILES = {
    'development': LaunchProfile('development', ('api', 'ui'), (8787, 8080, 8090)),
    'packaged-backend': LaunchProfile('packaged-backend', ('api',), (8787,)),
    'packaged-desktop': LaunchProfile('packaged-desktop', ('api', 'ui'), (8787, 8080, 8090)),
}

def launch_profile(name='development'):
    if not isinstance(name, str) or name not in _PROFILES:
        raise ValueError('Unknown closed launch profile')
    return _PROFILES[name]
