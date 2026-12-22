import { deflateSync } from 'node:zlib';

const colors = [[8, 108, 112], [114, 165, 154], [198, 119, 80], [41, 74, 94], [158, 133, 190], [150, 112, 52]] as const;
export const documentGraphicColors = colors.map(color => color.map(x => x.toString(16).padStart(2, '0')).join(''));
const white = [255, 255, 255];

function chunk(name: string, data: Buffer) {
  const output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length);
  output.write(name, 4, 'ascii');
  data.copy(output, 8);
  let crc = 0xffffffff;
  for (const byte of output.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4);
  return output;
}

function raster(width: number, height: number, pixel: (x: number, y: number) => readonly number[]) {
  const data = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = pixel(x + .5, y + .5);
    const offset = y * (width * 3 + 1) + x * 3 + 1;
    data[offset] = color[0]; data[offset + 1] = color[1]; data[offset + 2] = color[2];
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}

export function pieGraphic(points: ReadonlyArray<{ value: number }>) {
  const sum = points.reduce((total, point) => total + point.value, 0);
  let running = 0;
  const edges = points.map(point => (running += point.value) / sum);
  // Keep the same proportions while embedding over 2 pixels per display unit even in Excel.
  return raster(480, 480, (x, y) => {
    const dx = x - 240, dy = y - 240;
    const r2 = dx * dx + dy * dy;
    if (r2 > 212 * 212) return white;
    const turn = (Math.atan2(dx, -dy) / (Math.PI * 2) + 1) % 1;
    return colors[Math.max(0, edges.findIndex(edge => turn < edge)) % colors.length];
  });
}

type Point = readonly [number, number];
type Face = { points: Point[]; color: readonly number[] };
function inside(points: Point[], x: number, y: number) {
  let result = false;
  let prior = points.at(-1)!;
  for (const next of points) {
    if ((prior[1] > y) !== (next[1] > y) && x < (next[0] - prior[0]) * (y - prior[1]) / (next[1] - prior[1]) + prior[0]) result = !result;
    prior = next;
  }
  return result;
}

/** Data-only isometric component illustration in a fixed layout. */
export function isometricGraphic(count: number) {
  const faces: Face[] = [{ points: [[24, 121], [157, 154], [346, 87], [209, 55]], color: [229, 240, 237] }];
  for (let i = 0; i < count; i++) {
    const x = 39 + i * 63, y = 70 + i * 11, height = 23 + (i % 3) * 12;
    const a: Point = [x, y], b: Point = [x + 40, y + 13], c: Point = [x + 71, y + 1], d: Point = [x + 31, y - 12];
    const dark = colors[i % colors.length];
    const light = dark.map(part => Math.round((part + 255) / 2));
    const mid = dark.map(part => Math.round((part * 3 + 255) / 4));
    faces.push({ points: [a, b, c, d], color: light },
      { points: [a, b, [b[0], b[1] + height], [a[0], a[1] + height]], color: mid },
      { points: [b, c, [c[0], c[1] + height], [b[0], b[1] + height]], color: dark });
  }
  faces.reverse();
  return raster(380, 185, (x, y) => faces.find(face => inside(face.points, x, y))?.color ?? white);
}
