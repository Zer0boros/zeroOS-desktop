import { execFile, type ExecFileOptions } from 'node:child_process';

/** A callback/error is not child retirement. Keep the caller owned until close. */
export function confirmedCommand(command: string, args: string[], options: ExecFileOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let closed = false;
    let result: { error: Error | null; stdout: string; stderr: string } | undefined;
    const settle = () => {
      if (!closed || !result) return;
      if (result.error) reject(result.error); else resolve(result);
    };
    const child = execFile(command, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
      result = { error, stdout: String(stdout), stderr: String(stderr) }; settle();
    });
    child.once('close', () => { closed = true; settle(); });
  });
}
