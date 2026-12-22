import { zipFixture } from './chatZipFixture.js';

/** Synthetic readable code only; sizes mirror the five-file installed observation. */
export function practicalSourceEntries() {
  return [
    ['src/AttachmentFileCard.tsx', 1_700], ['src/Composer.tsx', 16_400],
    ['src/ChatPane.tsx', 20_500], ['client/fileCards.test.ts', 7_900],
    ['client/pipeline.test.ts', 30_000],
  ].map(([name, size], index) => {
    const start = `export const FILE_${index}_START = true;\n`;
    const end = `\nexport const FILE_${index}_END = true;`;
    const line = `export function read${index}(value: string): string { return value.trim(); }\n`;
    const length = Number(size) - start.length - end.length;
    const text = start + line.repeat(Math.ceil(length / line.length)).slice(0, length) + end;
    return { name: String(name), bytes: Buffer.from(text), method: 8 };
  });
}
export function practicalSourceZip() { return zipFixture(practicalSourceEntries()); }
