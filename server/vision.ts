import { createHash } from "node:crypto";

export const MAX_VISION_IMAGES = 4;
export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VISION_PAYLOAD_BYTES = 20 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export type VisionImage = {
  name: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  dataUrl: string;
};

function invalid(message: string): never {
  throw new Error(`Vision attachment rejected: ${message}`);
}

function cleanName(value: unknown): string {
  const name = String(value ?? "image").replace(/[\\/\u0000-\u001f]/g, "_").trim();
  return (name || "image").slice(0, 180);
}

function decodeDataUrl(value: unknown): { mimeType: string; data: Buffer; dataUrl: string } {
  if (typeof value !== "string" || value.length === 0) invalid("image data is missing");
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\r\n]+)$/i.exec(value);
  if (!match) invalid("only base64 image data URLs are accepted");

  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) invalid(`${mimeType} is not supported by Vision v1`);

  const encoded = match[2].replace(/\s/g, "");
  if (encoded.length % 4 !== 0 || !/^[a-z0-9+/]*={0,2}$/i.test(encoded)) {
    invalid("image data is not valid base64");
  }
  const data = Buffer.from(encoded, "base64");
  if (data.length === 0) invalid("image data is empty");
  return { mimeType, data, dataUrl: `data:${mimeType};base64,${encoded}` };
}

function hasExpectedSignature(mimeType: string, data: Buffer): boolean {
  if (mimeType === "image/jpeg") return data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mimeType === "image/png") return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mimeType === "image/gif") return data.subarray(0, 4).toString("ascii") === "GIF8";
  if (mimeType === "image/webp") return data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}

export function parseVisionImages(value: unknown): VisionImage[] {
  if (!Array.isArray(value) || value.length === 0) invalid("at least one image is required");
  if (value.length > MAX_VISION_IMAGES) invalid(`at most ${MAX_VISION_IMAGES} images may be sent per request`);

  let totalBytes = 0;
  return value.map((candidate) => {
    if (!candidate || typeof candidate !== "object") invalid("image entry is malformed");
    const item = candidate as Record<string, unknown>;
    const decoded = decodeDataUrl(item.dataUrl);
    if (!hasExpectedSignature(decoded.mimeType, decoded.data)) invalid(`${decoded.mimeType} failed its file signature check`);
    if (decoded.data.length > MAX_VISION_IMAGE_BYTES) invalid(`each image must be ${MAX_VISION_IMAGE_BYTES / (1024 * 1024)} MB or smaller`);
    totalBytes += decoded.data.length;
    if (totalBytes > MAX_VISION_PAYLOAD_BYTES) invalid(`the total image payload must be ${MAX_VISION_PAYLOAD_BYTES / (1024 * 1024)} MB or smaller`);

    return {
      name: cleanName(item.name),
      mimeType: decoded.mimeType,
      bytes: decoded.data.length,
      sha256: createHash("sha256").update(decoded.data).digest("hex"),
      dataUrl: decoded.dataUrl,
    };
  });
}
