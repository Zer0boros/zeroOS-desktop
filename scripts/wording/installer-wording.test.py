#!/usr/bin/python3
"""RM wording sweep (217): installer user-visible strings must not call the computer "Mac" or "device".

Scans string literals (Objective-C/Swift @"...", Python '...', "..." and docstrings are excluded only
when they are module/function docstrings is NOT attempted: comments are skipped, docstrings count only
if listed) in the sweep files below.
Flags "Mac" used as a word for the computer (including "this Mac", "your Mac", "Mac account", "Mac login"),
and "device" as a word. Allows "macOS", path/identifier uses (Contents/MacOS, fileHandleWithNullDevice),
comment lines, "macOS" (allowed for an OS version or an OS permission), and lines listed in ALLOWED (non-user-visible or heading anchors).
Exit 1 when any in-scope line is flagged. Lines in REVIEW are listed, not failed (meaning needs a decision).
"""
import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = [
    'native/zeroos/InstallerFinder.m',
    'native/zeroos/InstallerPublicCheck.m',
    'native/zeroos/InstallerPublicPresenter.m',
    'native/zeroos/InstallerPublicOuter.m',
    'native/zeroos/tests/InstallerPublicInstallCancelWindowTests.m',
    'scripts/installer-public-finder-check.test.py',
    'scripts/installer-public-install-cancel.test.py',
    'scripts/installer_fresh.py',
    'scripts/installer_plan.py',
    'scripts/installer_finder.py',
    'scripts/installer_transaction.py',
    'scripts/installer_apply.py',
    'scripts/installer-transaction.test.py',
    'scripts/installer-apps-update.test.py',
    'scripts/installer-plan.test.py',
    'scripts/installer_apps_update.py',
    'docs/FAQ.md',
]
# Wording sweep part 2: more installer Python files (docstrings are not user-visible and are skipped)
# and the whole of docs/FAQ.md, prose included.
PART2 = [
    'scripts/installer_production_issuer.py',
    'scripts/installer_update_policy.py',
    'scripts/installer_finder_delivery.py',
    'scripts/installer_finder_remove.py',
    'scripts/installer_fresh_coordinator.py',
    'scripts/installer_missing_apps_admission.py',
    'scripts/installer_release_description.py',
    'scripts/installer_runtime_package.py',
    'scripts/installer_model_library_selection.py',
    'scripts/installer_enrollment.py',
    'scripts/installer-finder-package.py',
    'scripts/installer_release_command.py',
    'scripts/installer-owner-qualification.py',
    'scripts/launcher.py',  # launcher wording
]
# Not user-visible or awaiting a decision, by (file, exact substring).
PART2_ALLOWED = {
    ('scripts/installer_update_policy.py', "b'zeroOS local update Mac v1"),  # hash domain separator, not shown
}
PART2_REVIEW = set()  # Coordinator ruling: the :98 recipient label 'enrolled Mac' is in scope and fails
# Lines that are not user-visible text or are anchors, by (file, exact substring).
ALLOWED = {
    ('scripts/installer-public-finder-check.test.py', "## Install on a Mac"),
    ('scripts/installer-public-finder-check.test.py', 'clean Mac'),
    ('scripts/installer-apps-update.test.py', 'running on this Mac'),
    ('scripts/installer_apply.py', '"""Apply an independently pinned'),
    ('scripts/installer_apply.py', '"""Interactive confirmation'),
    ('scripts/installer_transaction.py', 'devices'),
    ('native/zeroos/InstallerPublicPresenter.m', 'lastPathComponent isEqual:@\"Install zeroOS.app\"'),
    ('scripts/installer_plan.py', 'device-width'),
}
# Unclear meaning: reported for a decision, not failed.
REVIEW = set()

LITERAL = re.compile(r'@"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\'|"((?:[^"\\]|\\.)*)"')
MAC = re.compile(r'\bMacs?\b')
DEVICE = re.compile(r'\bdevices?\b', re.I)


def comment_free(line, suffix):
    s = line.lstrip()
    if s.startswith('//') or (suffix == '.py' and s.startswith('#')):
        return ''
    return line


def main():
    hits, review = [], []
    for name in FILES:
        path = ROOT/name
        suffix = path.suffix
        for number, raw in enumerate(path.read_text().splitlines(), 1):
            line = comment_free(raw, suffix)
            if not line.strip():
                continue
            if suffix == '.md':
                # Only quoted installer messages (### "...") must match the new text; other FAQ prose is out of scope.
                texts = re.findall(r'"([^"]*)"', line) if line.lstrip().startswith('###') else []
            else:
                texts = [next(g for g in m.groups() if g is not None) for m in LITERAL.finditer(line)]
            for text in texts:
                found = []
                if MAC.search(text):
                    found.append('Mac')
                if DEVICE.search(text) and 'device-width' not in text:
                    found.append('device')
                if re.search(r'\bStudio\b', text):
                    found.append('Studio')
                if not found:
                    continue
                if any(f == name and sub in raw for f, sub in ALLOWED):
                    continue
                hits.append((name, number, found, text.strip()))
    review = []
    for name in PART2:
        source = (ROOT/name).read_text()
        lines = source.splitlines()
        tree = ast.parse(source)
        docstrings = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body \
                    and isinstance(node.body[0], ast.Expr) and isinstance(getattr(node.body[0], 'value', None), ast.Constant) \
                    and isinstance(node.body[0].value.value, str):
                docstrings.add(id(node.body[0].value))
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Constant) and isinstance(node.value, str)) or id(node) in docstrings:
                continue
            text = node.value
            found = [w for w, rx in (('Mac', MAC), ('device', DEVICE)) if rx.search(text)]
            if 'device-width' in text and found == ['device']:
                continue
            if re.search(r'\bStudio\b', text):
                found.append('Studio')
            if not found:
                continue
            span = '\n'.join(lines[node.lineno-1:node.end_lineno])
            if any(f == name and sub in span for f, sub in PART2_ALLOWED):
                continue
            if any(f == name and sub in span for f, sub in PART2_REVIEW):
                review.append((name, node.lineno, found, text.strip()))
                continue
            hits.append((name, node.lineno, found, text.strip()))
    for number, raw in enumerate((ROOT/'docs/FAQ.md').read_text().splitlines(), 1):
        if raw.lstrip().startswith('###'):
            continue  # quoted installer messages are already checked above
        found = [w for w, rx in (('Mac', MAC), ('device', DEVICE)) if rx.search(raw)]
        if re.search(r'\bStudio\b', raw):
            found.append('Studio')
        if found:
            hits.append(('docs/FAQ.md', number, found, raw.strip()))
    for name, number, found, text in review:
        print(f'REVIEW {name}:{number} {found}: {text[:170]}')
    for name, number, found, text in hits:
        print(f'HIT {name}:{number} {found}: {text[:170]}')
    print(f'WORDING hits={len(hits)}')
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
