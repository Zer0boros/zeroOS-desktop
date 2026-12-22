import { fixtureCrc } from './chatZipFixture.js';

type Entry = { name: string; bytes: Buffer };
const u32 = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
function vint(value: number): Buffer {
  const bytes: number[] = [];
  do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value);
  return Buffer.from(bytes);
}

/** Test-only stored members; no compression, passwords, links or execution.
 * RAR5 layout: https://www.rarlab.com/technote.htm
 */
export function sourceTextRarFixture(format: 'rar4' | 'rar5', entries: Entry[]): Buffer {
  if (format === 'rar5') {
    const block = (body: Buffer) => {
      const header = Buffer.concat([vint(body.length), body]);
      return Buffer.concat([u32(fixtureCrc(header)), header]);
    };
    return Buffer.concat([
      Buffer.from('526172211a070100', 'hex'), block(Buffer.from([1, 0, 0])),
      ...entries.flatMap(({ name, bytes }) => {
        const filename = Buffer.from(name);
        const header = Buffer.concat([Buffer.from([2, 2]), vint(bytes.length), Buffer.from([4]),
          vint(bytes.length), vint(0o100644), u32(fixtureCrc(bytes)), Buffer.from([0, 1]), vint(filename.length), filename]);
        return [block(header), bytes];
      }),
      block(Buffer.from([5, 0, 0])),
    ]);
  }
  const block = (type: number, flags: number, body: Buffer) => {
    const header = Buffer.alloc(7 + body.length);
    header[2] = type; header.writeUInt16LE(flags, 3); header.writeUInt16LE(header.length, 5); body.copy(header, 7);
    header.writeUInt16LE(fixtureCrc(header.subarray(2)) & 65535, 0);
    return header;
  };
  return Buffer.concat([
    Buffer.from('526172211a0700', 'hex'), block(0x73, 0, Buffer.alloc(6)),
    ...entries.flatMap(({ name, bytes }) => {
      const filename = Buffer.from(name); const body = Buffer.alloc(25 + filename.length);
      body.writeUInt32LE(bytes.length, 0); body.writeUInt32LE(bytes.length, 4); body[8] = 3;
      body.writeUInt32LE(fixtureCrc(bytes), 9); body[17] = 20; body[18] = 0x30;
      body.writeUInt16LE(filename.length, 19); body.writeUInt32LE(0o100644, 21); filename.copy(body, 25);
      return [block(0x74, 0x8000, body), bytes];
    }),
    block(0x7b, 0, Buffer.alloc(0)),
  ]);
}
