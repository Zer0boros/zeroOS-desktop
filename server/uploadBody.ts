import fs from "node:fs/promises";
import type http from "node:http";
import {createHash} from "node:crypto";
import {checkIdentityBody} from "./identityHttp.js";

export async function streamUpload(req: http.IncomingMessage, destination: string, maxBytes = 400 * 1024 * 1024, checkAdmission?: () => void) {
  checkAdmission?.();
  const handle = await fs.open(destination, "w", 0o600);
  let bytes = 0;
  const digest = createHash("sha256");
  try {
    for await (const chunk of req) {
      checkAdmission?.();
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > maxBytes) throw new Error("Apple Health export exceeds the 400 MB local API limit.");
      digest.update(buffer);
      await handle.writeFile(buffer);
    }
    if (!req.complete) throw new Error("Apple Health upload was truncated.");
    checkAdmission?.();
    checkIdentityBody(req, digest.digest("hex"));
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!bytes) throw new Error("Apple Health export is empty.");
  return bytes;
}
