export const RUNTIME_COMPONENTS = ['mlx', 'omlx'] as const;
export type RuntimeComponent = typeof RUNTIME_COMPONENTS[number];
export type RuntimeVersion = { package: 'mlx' | 'mlx-lm' | 'omlx'; version: string };

export type RuntimePrerequisite = {
  component: RuntimeComponent;
  state: 'detected' | 'verified' | 'missing' | 'unavailable';
  versions: RuntimeVersion[];
  mediaLibraries?: Partial<Record<'mlx-vlm' | 'mflux', string>>;
  detectedAt: string | null;
};

export type RuntimeReleaseCheck = {
  installed: RuntimePrerequisite;
  approvedVersions: RuntimeVersion[];
  comparison: 'matches' | 'differs' | 'unknown';
};
