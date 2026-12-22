/** REVIEW2 L4 (server half): the launcher's session secret is read exactly once and removed from process.env, so no
 *  child the API later starts (recall worker, Backup scripts, Tailscale CLI, MLX runtime, smartctl, execFile helpers)
 *  inherits it. Nothing else in server/ reads it; the launcher passes it only to the API child. */
export const LAUNCHER_SESSION_ENV = "ZEROOS_LAUNCHER_SESSION";
export function takeLauncherSession(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[LAUNCHER_SESSION_ENV];
  delete env[LAUNCHER_SESSION_ENV];
  return value || undefined;
}
