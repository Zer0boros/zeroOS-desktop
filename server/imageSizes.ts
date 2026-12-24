import klein from '../shared/flux2-klein-image-sizes.json' with { type: 'json' };
import zImage from '../shared/z-image-turbo-sizes.json' with { type: 'json' };
import profiles from '../shared/media-model-profiles.json' with { type: 'json' };

const GiB = 1024 ** 3;
const weightBytes = (profile: typeof profiles[number]) =>
  profile.files.reduce((n, file) => n + (file.file.endsWith('.safetensors') ? file.bytes : 0), 0);
export const supportsLocalTransformer = (profile?: string) =>
  profile === klein.profile || profile === zImage.profile;
const baseline = weightBytes(profiles.find(row => row.id === klein.profile)!);
const preview = profiles.filter(row => row.role === 'image' && row.previewKlein);

// Estimate the largest standard preset using the existing Klein budget plus the
// extra resident weights. This is a preflight estimate, not a measured peak.
export function previewImageMemoryBytes(profile: string, local = false) {
  const row = local && supportsLocalTransformer(profile)
    ? profiles.find(p => p.id === profile) : preview.find(p => p.id === profile);
  if (!row) return undefined;
  const weights = weightBytes(row);
  const budget = profile === zImage.profile ? zImage : klein;
  const standard = budget.estimatedBaseGiB + budget.estimatedGiBPerMebiPixel * budget.standardMaxSide ** 2 / 1024 ** 2;
  const extra = local ? 0 : weights - baseline;
  return Math.ceil(Math.max(standard * GiB + extra, weights * 1.15 + 2 * GiB));
}

export function imageSizesForProfile(profile?: string) {
  if (profile === undefined || profile === klein.profile) return klein;
  if (profile === zImage.profile) return zImage;
  const variant = preview.find(row => row.id === profile)?.previewKlein;
  if (!variant) throw new Error('Choose a supported Imagine model in Settings → Models.');
  const maxSide = klein.standardMaxSide;
  return {...klein, profile, maxSide,
    modelLabel: `FLUX.2 Klein ${variant.parametersB}B (${variant.bits}-bit, experimental)`,
    presets:klein.presets.filter(size => Math.max(size.width, size.height) <= maxSide)};
}
