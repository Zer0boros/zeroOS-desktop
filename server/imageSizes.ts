import klein from '../shared/flux2-klein-image-sizes.json' with { type: 'json' };
import zImage from '../shared/z-image-turbo-sizes.json' with { type: 'json' };

export function imageSizesForProfile(profile?: string) {
  return profile === zImage.profile ? zImage : klein;
}
