"""Seatbelt for throwaway children that cannot inherit a network policy."""

from pathlib import Path


def loopback_job_arguments(arguments):
    source = Path(__file__)
    if source.parent in (Path('/embedded'),Path('/embedded/scripts')):
        # The signed fixture embeds the bytes from the same committed profile.
        from validation_network_profile import LOOPBACK_TEST_PROFILE
        profile = LOOPBACK_TEST_PROFILE
    else:
        profile = source.resolve().with_name('loopback-test-network.sb').read_text(encoding='utf8')
    return ['/usr/bin/sandbox-exec', '-p', profile, *arguments]


def deny_build_arguments(arguments, *, read_only=False):
    source = Path(__file__)
    if source.parent in (Path('/embedded'),Path('/embedded/scripts')):
        from validation_network_profile import DENY_BUILD_NETWORK_PROFILE
        profile = DENY_BUILD_NETWORK_PROFILE
    else:
        profile = source.resolve().with_name('deny-build-network.sb').read_text(encoding='utf8')
    if read_only:
        profile += '\n(deny file-write*)\n(deny process-fork)\n'
    return ['/usr/bin/sandbox-exec', '-p', profile, *arguments]
