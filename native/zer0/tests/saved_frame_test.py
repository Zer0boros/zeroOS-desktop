"""Hidden actual AppKit restoration regression; child trap cannot kill the runner.

Run with --evidence DIR to retain compile and per-scenario outputs. Preferences
are replaced in-process by SavedFrameTests before AppKit construction, not by HOME.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import resource
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location('release_builder', ROOT / 'native/zer0/build-release.py')
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)

def run(evidence):
    evidence.mkdir(parents=True, exist_ok=True)
    results = []
    for name in ['home', 'tmp', 'config', 'cache', 'data', 'state']:
        (evidence / name).mkdir(exist_ok=True)
    env = os.environ.copy()
    env.update(HOME=str(evidence / 'home'), TMPDIR=str(evidence / 'tmp') + '/',
               XDG_CONFIG_HOME=str(evidence / 'config'), XDG_CACHE_HOME=str((evidence / 'cache').resolve()),
               XDG_DATA_HOME=str(evidence / 'data'), XDG_STATE_HOME=str(evidence / 'state'))
    def no_core(): resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    binary = evidence / 'saved-frame'
    command = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-g', '-Onone',
               '-module-cache-path', str((evidence / 'cache').resolve()),
               *[str(ROOT / 'native/zer0' / p) for p in builder.APP_SOURCES if p != 'ZER0App.swift'],
               str(ROOT / 'native/zer0/tests/SavedFrameTests.swift'),
               '-framework', 'AppKit', '-framework', 'WebKit', '-framework', 'Speech', '-framework', 'AVFoundation',
               '-o', str(binary)]
    for name, args in [('compile', command)] + [(s, [str(binary), s]) for s in ['none', 'normal', 'minimum', 'smaller', 'repeat']]:
        with (evidence / (name + '.stdout.log')).open('wb') as out, (evidence / (name + '.stderr.log')).open('wb') as err:
            result = subprocess.run(args, env=env, stdout=out, stderr=err, preexec_fn=no_core, timeout=300)
        results.append(dict(name=name, args=args, exitCode=result.returncode))
        (evidence / 'results.json').write_text(json.dumps(results, indent=2) + '\n')
        print(name, result.returncode, flush=True)
        if result.returncode: return 1
    return 0

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', type=Path)
    args = parser.parse_args()
    if args.evidence:
        raise SystemExit(run(args.evidence.resolve()))
    with tempfile.TemporaryDirectory(prefix='zer0-saved-frame-') as root:
        raise SystemExit(run(Path(root)))
