import {requiredIdentityBinding} from './identitySelection.js';
// Evaluated before production owners. No browser/environment enable switch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const release = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export type Qualification = { root: string; home: string; uid: number; configurationDirectory?: string };
export function qualificationCommand(action: 'check' | 'prepare' | 'finish'): unknown {
  const python = path.join(release, 'runtime/python/bin/zeroos-python');
  return JSON.parse(execFileSync(python, ['-E', '-s', '-B', path.join(release, 'scripts/qualification.py'), action], {encoding:'utf8'}));
}
const marker = path.join(release, 'qualification-build.json');
let qualification: Qualification | null = null;
export function selectQualification(): Qualification | null {
  qualification = fs.lstatSync(marker, {throwIfNoEntry:false}) !== undefined ? qualificationCommand('check') as Qualification : null;
  return qualification;
}
export function assertQualificationRoot(root: string): void {
  requiredIdentityBinding()?.assertRoot(root);
  if (qualification) {
    if (root !== qualification.root) throw new Error('Qualification root changes are refused.');
  }
}

export function qualificationConfigurationDirectory(home = os.homedir()): string {
  const required=requiredIdentityBinding();if(required)return required.configurationDirectory(home);
  if (qualification?.configurationDirectory) {
    if (home !== qualification.home) throw new Error('Qualification configuration account changed.');
    return qualification.configurationDirectory;
  }
  // RB3 phone B1: an installed Identity/Personal release that is not bound never falls back to ~/.zeroos.
  if (installedIdentityRelease()) throw new Error('Installed Identity release is not selected; no ~/.zeroos default is permitted.');
  return path.join(home, '.zeroos');
}

/** True when this runtime is a packaged Identity/Personal release (mirrors scripts/qualification.py installed_identity_release). */
export function installedIdentityRelease(root = release): boolean {
  return ['identity-build.json', 'personal-access.json', 'personal-preview.json'].some(name => fs.lstatSync(path.join(root, name), {throwIfNoEntry:false}) !== undefined);
}

export function qualificationDataRoot(): string | null {
  const required=requiredIdentityBinding();
  if(required){required.assertRoot(required.selection.root);return required.selection.root;}
  return qualification?.root ?? null;
}

/** Only the verified package selection can change the default workspace parent. */
export function qualificationWorkspaceParent(home = os.homedir()): string {
  const required=requiredIdentityBinding();if(required){required.configurationDirectory(home);return required.selection.workspaceParent;}
  return qualification?.configurationDirectory
    ? path.dirname(qualificationConfigurationDirectory(home)) : home;
}
