import { zipFixture, type ZipFixtureEntry } from './chatZipFixture.js';
// Exact synthetic ditto archive from installed acceptance; SHA-256
// 146869f817c7e890710021757dfbf9c38a9729d039e899ca97706f3f4d15ef6d
// Frozen bytes make the regression independent of Downloads, clocks and ditto versions.
export const preservedMacZip = () => Buffer.from(
  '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',
  'base64',
);

export function unixExtra(local = false): Buffer {
  const field = Buffer.alloc(local ? 16 : 12);
  field.writeUInt16LE(0x5855); field.writeUInt16LE(local ? 12 : 8, 2);
  field.writeUInt32LE(1700000000, 4); field.writeUInt32LE(1700000001, 8);
  if (local) { field.writeUInt16LE(501, 12); field.writeUInt16LE(20, 14); }
  return field;
}
export function syntheticMacZip() {
  const metadata = { extra: unixExtra(), localExtra: unixExtra(true), dos: 0x4000 };
  const directory = (name: string): ZipFixtureEntry => ({ ...metadata, name, bytes: Buffer.alloc(0), mode: 0x41ed, flags: 0 });
  const file = (name: string, text: string): ZipFixtureEntry => ({ ...metadata, name, bytes: Buffer.from(text), method: 8, flags: 8, descriptor: 'signed' });
  return zipFixture([
    directory('documents/'), file('documents/notes.txt', 'The notes answer is lantern.'),
    directory('__MACOSX/'), directory('__MACOSX/documents/'),
    file('__MACOSX/documents/._notes.txt', 'RESOURCE_METADATA_MUST_NOT_REACH_MODEL'),
    file('documents/data.json', '{"archiveAnswer":"saffron"}'),
    file('__MACOSX/documents/._data.json', 'RESOURCE_METADATA_MUST_NOT_REACH_MODEL'),
  ]);
}
