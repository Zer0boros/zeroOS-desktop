#!/usr/bin/env python3
"""Build a temporary unsigned development bundle. Never launch or install it."""
import argparse
import importlib.util
import json
from pathlib import Path
import plistlib
import platform
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
def appearance_entries(path):
    # The native allowlist is generated from the one real zeroOS collection, never maintained separately.
    source = path.read_text()
    marker = 'export const APPEARANCES ='
    if marker not in source:
        raise ValueError('Appearance collection declaration unavailable')
    collection, _ = json.JSONDecoder().raw_decode(source.split(marker, 1)[1].lstrip())
    if not isinstance(collection, list) or not collection:
        raise ValueError('Appearance collection must be a nonempty JSON array')
    ids = [entry.get('id') if isinstance(entry, dict) else None for entry in collection]
    if any(not isinstance(value, str) or not value for value in ids) or len(set(ids)) != len(ids) or 'steel' not in ids:
        raise ValueError('Appearance collection IDs must be unique, with the accepted Metallic default')
    names = [entry.get('name') for entry in collection]
    if any(not isinstance(value, str) or not value for value in names):
        raise ValueError('Appearance collection display names must be nonempty')
    return [{'id': entry['id'], 'name': entry['name']} for entry in collection]

def appearance_ids(path):
    return [entry['id'] for entry in appearance_entries(path)]

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--frontend-manifest',type=Path,required=True)
parser.add_argument('--output-parent', type=Path, default=Path(tempfile.gettempdir()))
args = parser.parse_args()
out = Path(tempfile.mkdtemp(prefix='zer0-run11-dev-', dir=args.output_parent))
app = out / 'ZER0.app'
mac = app / 'Contents/MacOS'
mac.mkdir(parents=True)
(app / 'Contents/Resources').mkdir()
manifest=json.loads(args.frontend_manifest.read_text())
if not isinstance(manifest.get('digest'),str) or len(manifest['digest'])!=64: raise ValueError('Expected frontend digest required')
(app / 'Contents/Resources/zer0-release.json').write_text(json.dumps(dict(schema=2,releaseID='zer0-development',frontendDigest=manifest['digest'])))
info = {'CFBundleIdentifier':'local.zeroos.zer0.development', 'CFBundleName':'ZER0', 'CFBundleDisplayName':'ZER0',
        'CFBundleExecutable':'ZER0', 'CFBundlePackageType':'APPL', 'CFBundleVersion':'11', 'CFBundleShortVersionString':'0.1',
        'LSMinimumSystemVersion':'13.0', 'NSPrincipalClass':'NSApplication', 'NSHighResolutionCapable':True,
        'ZER0AppearanceIDs':appearance_ids(root / 'src/lib/zeroos/appearance.ts'),
        'ZER0Appearances':appearance_entries(root / 'src/lib/zeroos/appearance.ts'),
        'NSMicrophoneUsageDescription':'ZER0 uses the microphone only while your explicitly started local dictation is active. Audio is processed on this computer and is not saved.',
        'NSSpeechRecognitionUsageDescription':'ZER0 converts microphone input into editable draft text using installed English speech recognition that runs on this computer. No cloud fallback or automatic Send.',
        # Web content can reach the existing HTTP loopback origin; navigation remains exact-origin gated.
        'NSAppTransportSecurity':{'NSAllowsLocalNetworking':True, 'NSAllowsArbitraryLoadsInWebContent':True}}
with (app / 'Contents/Info.plist').open('wb') as f:
    plistlib.dump(info, f)
spec=importlib.util.spec_from_file_location('zer0_release_artwork',root/'native/zer0/build-release.py')
artwork=importlib.util.module_from_spec(spec);spec.loader.exec_module(artwork)
artwork.compile_swift(['assets/render-icon.swift'],out/'render-icon',out/'icon-cache','ZER0Icon',['AppKit'])
artwork.build_dock_artwork(out/'render-icon',app/'Contents/Resources')
subprocess.run(['/usr/bin/xcrun','swiftc','-swift-version','5','-target',platform.machine()+'-apple-macos13.0','-O','-module-cache-path',str(out/'module-cache'),
                '-framework','AppKit','-framework','WebKit','-framework','Speech','-framework','AVFoundation','-framework','UserNotifications',
                *[str(root/'native/zer0'/s) for s in ['FrontendHost.swift','ReleaseLocation.swift','ConnectionDiagnostics.swift','SessionHost.swift','QuitPolicy.swift','DockPresentation.swift','DockActivityBridge.swift','DockKeepAwake.swift','DockNotifications.swift','DictationPolicy.swift','LocalDictation.swift','DictationBridge.swift','ThemePresentation.swift','ApplicationMenus.swift','ChromePresentation.swift','PairingKeyStore.swift','PairingKeyBridge.swift','CodingDeveloperTools.swift','WindowHost.swift','InstallerQuitRequest.swift','ZER0App.swift']],
                '-o',str(mac/'ZER0')], check=True)
print(app)
