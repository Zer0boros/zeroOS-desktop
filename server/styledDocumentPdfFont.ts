import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { PDFDocument, PDFFont } from 'pdf-lib';
import { StyledDocumentError } from './styledDocuments.js';

type DocumentGlyph = { id: number; sourceId: number; codePoints: number[]; advanceWidth: number };
type FontTable = (name: string) => Buffer;
type LoadedFace = { name: string; bytes: Buffer; font: ReturnType<typeof fontFace>; covered: Set<number> };

function alignedLength(size: number) {
  return Math.ceil(size / 4) * 4;
}

function searchParameters(count: number, unit: number) {
  const selector = Math.floor(Math.log2(count));
  const range = 2 ** selector * unit;
  return { range, selector, shift: count * unit - range };
}

function checksum(bytes: Buffer) {
  let value = 0;
  for (let i = 0; i < bytes.length; i += 4) value = (value + bytes.readUInt32BE(i)) >>> 0;
  return value;
}

function encodeTrueType(tables: Record<string, Buffer>) {
  const tags = Object.keys(tables).sort();
  const directorySize = 12 + tags.length * 16;
  const size = tags.reduce((sum, tag) => sum + alignedLength(tables[tag].length), directorySize);
  const font = Buffer.alloc(size);
  font.writeUInt32BE(0x00010000, 0);
  font.writeUInt16BE(tags.length, 4);
  const { range, selector, shift } = searchParameters(tags.length, 16);
  font.writeUInt16BE(range, 6);
  font.writeUInt16BE(selector, 8);
  font.writeUInt16BE(shift, 10);
  let offset = directorySize;
  let head = 0;
  tags.forEach((tag, index) => {
    const table = tables[tag];
    const aligned = alignedLength(table.length);
    const entry = 12 + index * 16;
    font.write(tag, entry, 4, 'ascii');
    table.copy(font, offset);
    font.writeUInt32BE(checksum(font.subarray(offset, offset + aligned)), entry + 4);
    font.writeUInt32BE(offset, entry + 8);
    font.writeUInt32BE(table.length, entry + 12);
    if (tag === 'head') head = offset;
    offset += aligned;
  });
  // The head directory checksum was calculated with checkSumAdjustment = 0.
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, head + 8);
  return font;
}

function fullUnicodeMap(sorted: Array<{ code: number; glyph: number }>) {
  // Format 12 covers full Unicode (BMP + astral planes).
  const format12Length = 16 + sorted.length * 12;
  const format12 = Buffer.alloc(format12Length);
  format12.writeUInt16BE(12, 0);
  format12.writeUInt16BE(0, 2);
  format12.writeUInt32BE(format12Length, 4);
  format12.writeUInt32BE(0, 8);
  format12.writeUInt32BE(sorted.length, 12);
  for (const [index, { code, glyph }] of sorted.entries()) {
    const offset = 16 + index * 12;
    format12.writeUInt32BE(code, offset);
    format12.writeUInt32BE(code, offset + 4);
    format12.writeUInt32BE(glyph, offset + 8);
  }
  return format12;
}

/** Unicode cmap. PDF text extraction uses ToUnicode independently of these outlines. */
function subsetCharacterMap(mappings: Array<{ code: number; glyph: number }>) {
  const sorted = [...mappings].sort((a, b) => a.code - b.code);
  const bmpRows = sorted.filter(row => row.code <= 0xfffe);
  bmpRows.push({ code: 0xffff, glyph: 0 });
  const segmentSize = bmpRows.length * 2;
  const format4Length = 16 + bmpRows.length * 8;
  // Format 4 has a 16-bit byte length. When it cannot represent the entire
  // subset, give both platforms the complete 32-bit map, including BMP glyphs.
  if (format4Length > 0xffff) {
    const header = Buffer.alloc(20);
    header.writeUInt16BE(2, 2);
    header.writeUInt16BE(0, 4); header.writeUInt16BE(4, 6); header.writeUInt32BE(header.length, 8);
    header.writeUInt16BE(3, 12); header.writeUInt16BE(10, 14); header.writeUInt32BE(header.length, 16);
    return Buffer.concat([header, fullUnicodeMap(sorted)]);
  }
  const format4 = Buffer.alloc(format4Length);
  format4.writeUInt16BE(4, 0);
  format4.writeUInt16BE(format4Length, 2);
  format4.writeUInt16BE(segmentSize, 6);
  const { range, selector, shift } = searchParameters(bmpRows.length, 2);
  format4.writeUInt16BE(range, 8);
  format4.writeUInt16BE(selector, 10);
  format4.writeUInt16BE(shift, 12);
  for (const [index, { code, glyph }] of bmpRows.entries()) {
    const offset = index * 2;
    format4.writeUInt16BE(code, 14 + offset);
    format4.writeUInt16BE(code, 16 + segmentSize + offset);
    format4.writeUInt16BE((glyph - code) & 0xffff, 16 + 2 * segmentSize + offset);
  }

  const hasNonBmp = sorted.some(row => row.code > 0xffff);
  if (!hasNonBmp) {
    const header = Buffer.alloc(20);
    header.writeUInt16BE(2, 2);
    header.writeUInt16BE(0, 4); // Unicode platform
    header.writeUInt16BE(3, 6); // Unicode BMP
    header.writeUInt32BE(header.length, 8);
    header.writeUInt16BE(3, 12); // Windows platform
    header.writeUInt16BE(1, 14); // Unicode BMP
    header.writeUInt32BE(header.length, 16);
    return Buffer.concat([header, format4]);
  }

  const format12 = fullUnicodeMap(sorted);
  const header = Buffer.alloc(36);
  header.writeUInt16BE(4, 2);
  const f4Offset = header.length;
  const f12Offset = header.length + format4.length;
  // Records must be sorted by (platformID, encodingID).
  header.writeUInt16BE(0, 4); header.writeUInt16BE(3, 6); header.writeUInt32BE(f4Offset, 8);
  header.writeUInt16BE(0, 12); header.writeUInt16BE(4, 14); header.writeUInt32BE(f12Offset, 16);
  header.writeUInt16BE(3, 20); header.writeUInt16BE(1, 22); header.writeUInt32BE(f4Offset, 24);
  header.writeUInt16BE(3, 28); header.writeUInt16BE(10, 30); header.writeUInt32BE(f12Offset, 32);
  return Buffer.concat([header, format4, format12]);
}

function remapCompositeGlyph(glyph: Buffer, includeComponent: (originalId: number) => number) {
  if (!glyph.length || glyph.readInt16BE(0) >= 0) return;
  let offset = 10;
  for (;;) {
    const flags = glyph.readUInt16BE(offset);
    glyph.writeUInt16BE(includeComponent(glyph.readUInt16BE(offset + 2)), offset + 2);
    if (!(flags & 0x0020)) break; // MORE_COMPONENTS.
    offset += 4 + ((flags & 0x0001) ? 4 : 2); // Component header and its two arguments.
    if (flags & 0x0008) offset += 2; // One scale.
    else if (flags & 0x0040) offset += 4; // Independent X and Y scales.
    else if (flags & 0x0080) offset += 8; // Two-by-two transform.
  }
}

function createTrueTypeSubset(table: FontTable, optionalTable: (name: string) => Buffer | undefined, metricCount: number) {
  const requestedIds = new Map<number, number>();
  const requestedSources = [0]; // TrueType glyph zero is .notdef and is never a PDF text code.
  const mappings: Array<{ code: number; glyph: number }> = [];
  return {
    cff: false,
    includeGlyph(glyph: DocumentGlyph) {
      const existing = requestedIds.get(glyph.id);
      if (existing !== undefined) return existing;
      const id = requestedSources.push(glyph.sourceId) - 1;
      requestedIds.set(glyph.id, id);
      mappings.push({ code: glyph.id, glyph: id });
      return id;
    },
    encodeStream() {
      const head = Buffer.from(table('head'));
      const hhea = Buffer.from(table('hhea'));
      const maxp = Buffer.from(table('maxp'));
      const originalMetrics = table('hmtx');
      const originalLocations = table('loca');
      const originalOutlines = table('glyf');
      const glyphCount = maxp.readUInt16BE(4);
      const longLocations = head.readInt16BE(50) === 1;
      const originalLocation = (id: number) => longLocations
        ? originalLocations.readUInt32BE(id * 4)
        : originalLocations.readUInt16BE(id * 2) * 2;
      const sourceIds = [...requestedSources];
      const remapped = new Map(sourceIds.map((original, id) => [original, id]));
      const includeComponent = (original: number) => {
        const existing = remapped.get(original);
        if (existing !== undefined) return existing;
        const id = sourceIds.push(original) - 1;
        remapped.set(original, id);
        return id;
      };

      // Allocate all PDF text glyph IDs first. Component outlines follow them
      // without leaving gaps in pdf-lib's widths and ToUnicode mapping.
      const outlines: Buffer[] = [];
      const locations = [0];
      for (const original of sourceIds) {
        if (original >= glyphCount) throw new Error('The bundled PDF font has an invalid outline.');
        const glyph = Buffer.from(originalOutlines.subarray(originalLocation(original), originalLocation(original + 1)));
        remapCompositeGlyph(glyph, includeComponent);
        outlines.push(glyph);
        locations.push(locations.at(-1)! + glyph.length);
      }
      const offsets = Buffer.alloc(locations.length * 4);
      locations.forEach((offset, index) => offsets.writeUInt32BE(offset, index * 4));
      const metrics = Buffer.alloc(sourceIds.length * 4);
      sourceIds.forEach((original, id) => {
        const advance = Math.min(original, metricCount - 1) * 4;
        const bearing = original < metricCount ? original * 4 + 2 : metricCount * 4 + (original - metricCount) * 2;
        metrics.writeUInt16BE(originalMetrics.readUInt16BE(advance), id * 4);
        metrics.writeInt16BE(originalMetrics.readInt16BE(bearing), id * 4 + 2);
      });
      head.writeUInt32BE(0, 8);
      head.writeInt16BE(1, 50);
      hhea.writeUInt16BE(sourceIds.length, 34);
      maxp.writeUInt16BE(sourceIds.length, 4);
      const post = Buffer.from(table('post').subarray(0, 32));
      post.writeUInt32BE(0x00030000, 0); // No original glyph-name offsets in the subset.
      const subsetTables: Record<string, Buffer> = {
        head, hhea, maxp, post, hmtx: metrics, loca: offsets, glyf: Buffer.concat(outlines), cmap: subsetCharacterMap(mappings),
        'OS/2': table('OS/2'), name: table('name'),
      };
      for (const hintTable of ['cvt ', 'fpgm', 'prep'] as const) {
        const bytes = optionalTable(hintTable);
        if (bytes) subsetTables[hintTable] = bytes;
      }
      return Readable.from([encodeTrueType(subsetTables)]);
    },
  };
}

// These offsets describe fixed, bundled TrueType (glyf/loca) faces. This reader
// never accepts font files supplied in a document or otherwise by a caller.
function fontFace(bytes: Buffer, postscriptName: string) {
  const u16 = (offset: number) => bytes.readUInt16BE(offset);
  const i16 = (offset: number) => bytes.readInt16BE(offset);
  const u32 = (offset: number) => bytes.readUInt32BE(offset);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let index = 0; index < u16(4); index++) {
    const offset = 12 + index * 16;
    tables.set(bytes.toString('ascii', offset, offset + 4), { offset: u32(offset + 8), length: u32(offset + 12) });
  }
  const tableEntry = (name: string) => {
    const entry = tables.get(name);
    if (!entry) throw new Error('The bundled PDF font is incomplete.');
    return entry;
  };
  const table = (name: string) => {
    const { offset, length } = tableEntry(name);
    return bytes.subarray(offset, offset + length);
  };
  const optionalTable = (name: string) => {
    const entry = tables.get(name);
    return entry ? bytes.subarray(entry.offset, entry.offset + entry.length) : undefined;
  };
  const head = tableEntry('head').offset;
  const hhea = tableEntry('hhea').offset;
  const hmtx = tableEntry('hmtx').offset;
  const cmap = tableEntry('cmap').offset;
  const horizontalMetricsCount = u16(hhea + 34);
  let format4 = 0;
  let format12 = 0;
  for (let index = 0; index < u16(cmap + 2); index++) {
    const entry = cmap + 4 + index * 8;
    const platform = u16(entry);
    const encoding = u16(entry + 2);
    const offset = cmap + u32(entry + 4);
    const fmt = u16(offset);
    if (fmt === 4 && ((platform === 3 && encoding === 1) || (platform === 0 && encoding === 3))) {
      if (!format4 || platform === 3) format4 = offset;
    }
    if (fmt === 12 && ((platform === 3 && encoding === 10) || (platform === 0 && encoding === 4))) {
      if (!format12 || platform === 3) format12 = offset;
    }
  }
  if (!format4 && !format12) throw new Error('The bundled PDF font has no Unicode character map.');

  const glyphs = new Map<number, DocumentGlyph>();
  const addGlyph = (code: number, id: number) => {
    if (!id || glyphs.has(code)) return;
    glyphs.set(code, { id: code, sourceId: id, codePoints: [code], advanceWidth: u16(hmtx + Math.min(id, horizontalMetricsCount - 1) * 4) });
  };

  if (format12) {
    // TrueType cmap format 12 covers full Unicode (BMP + astral planes).
    // Explicit bounds checks: the 16-byte subtable header and every 12-byte group must lie
    // inside both the declared subtable length and the font file.
    const invalid = () => new Error('The bundled PDF font has an invalid Unicode character map.');
    if (format12 + 16 > bytes.length) throw invalid();
    const subtableLength = u32(format12 + 4);
    if (subtableLength < 16 || format12 + subtableLength > bytes.length) throw invalid();
    const groupCount = u32(format12 + 12);
    const groupsEnd = 16 + groupCount * 12;
    if (groupsEnd > subtableLength || format12 + groupsEnd > bytes.length) throw invalid();
    for (let index = 0; index < groupCount; index++) {
      const group = format12 + 16 + index * 12;
      const start = u32(group);
      const end = Math.min(0x10ffff, u32(group + 4));
      const startGlyph = u32(group + 8);
      for (let code = start; code <= end; code++) {
        addGlyph(code, startGlyph + (code - start));
      }
    }
  }

  if (format4) {
    // TrueType cmap format 4 stores BMP segments with either an ID delta or an ID array.
    const segmentBytes = u16(format4 + 6);
    const ends = format4 + 14;
    const starts = ends + segmentBytes + 2;
    const deltas = starts + segmentBytes;
    const ranges = deltas + segmentBytes;
    for (let offset = 0; offset < segmentBytes; offset += 2) {
      const delta = i16(deltas + offset);
      const range = u16(ranges + offset);
      const start = u16(starts + offset);
      const end = Math.min(0xfffe, u16(ends + offset));
      for (let code = start; code <= end; code++) {
        const value = range ? u16(ranges + offset + range + (code - start) * 2) : code;
        const id = range && !value ? 0 : (value + delta) & 0xffff;
        addGlyph(code, id);
      }
    }
  }

  const glyphForCodePoint = (code: number) => {
    const glyph = glyphs.get(code);
    if (!glyph) throw new Error('The bundled PDF font does not contain this glyph.');
    return glyph;
  };
  // Visible replacement marker: TrueType glyph 0 (.notdef, normally a hollow box) with its own
  // hmtx advance. Its PDF text code is U+FFFD, so ToUnicode extraction reads back U+FFFD.
  const notdefGlyph: DocumentGlyph = { id: NOTDEF_MARKER_CODE_POINT, sourceId: 0, codePoints: [NOTDEF_MARKER_CODE_POINT], advanceWidth: u16(hmtx) };
  return {
    postscriptName,
    unitsPerEm: u16(head + 18), ascent: i16(hhea + 4), descent: i16(hhea + 6), italicAngle: 0,
    bbox: { minX: i16(head + 36), minY: i16(head + 38), maxX: i16(head + 40), maxY: i16(head + 42) },
    cff: false, post: { isFixedPitch: false }, head: { macStyle: { italic: false } }, 'OS/2': { sFamilyClass: i16(tableEntry('OS/2').offset + 30) >> 8 },
    characterSet: Array.from(glyphs.keys()), glyphForCodePoint,
    createSubset: () => createTrueTypeSubset(table, optionalTable, horizontalMetricsCount),
    layout: (text: string) => ({ glyphs: Array.from(text, character => {
      const code = character.codePointAt(0)!;
      return code === NOTDEF_MARKER_CODE_POINT ? notdefGlyph : glyphForCodePoint(code);
    }) }),
  };
}

const FALLBACK_FONT_SPECS = [
  { file: 'NotoSans-Regular.ttf', name: 'NotoSans' },
  { file: 'NotoSansMath-Regular.ttf', name: 'NotoSansMath' },
  { file: 'NotoEmoji-Regular.ttf', name: 'NotoEmoji' },
  { file: 'NotoSansJP-Regular.ttf', name: 'NotoSansJP' },
  { file: 'NotoSansSC-Regular.ttf', name: 'NotoSansSC' },
  { file: 'NotoSansTC-Regular.ttf', name: 'NotoSansTC' },
  { file: 'NotoSansKR-Regular.ttf', name: 'NotoSansKR' },
] as const;

/** User-facing message for any bundled document font failure. Never contains local paths. */
export const PDF_FONT_UNAVAILABLE_MESSAGE = "PDF export isn't working. Contact your Admin.";
/** U+FFFD REPLACEMENT CHARACTER: drawn as the .notdef box and read back as U+FFFD. */
export const NOTDEF_MARKER_CODE_POINT = 0xfffd;

type FontFailureCode = 'PDF_FONT_LOAD_FAILED' | 'PDF_FONT_INTEGRITY_FAILED';

class BundledFontFailure extends Error {
  constructor(readonly code: FontFailureCode, readonly label: string, readonly reason: string) {
    super(`${code} ${label} ${reason}`);
  }
}

function fontFailure(error: unknown, label: string): BundledFontFailure {
  if (error instanceof BundledFontFailure) return error;
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return new BundledFontFailure('PDF_FONT_LOAD_FAILED', label, 'is missing');
  if (typeof code === 'string') return new BundledFontFailure('PDF_FONT_LOAD_FAILED', label, 'could not be read');
  return new BundledFontFailure('PDF_FONT_INTEGRITY_FAILED', label, 'is unparseable');
}

/** Logs the cause and action without any local filesystem path, then throws the controlled error. */
function throwControlledFontError(failure: BundledFontFailure): never {
  console.error(`[${failure.code}] Bundled document font ${failure.label} ${failure.reason}. ` +
    'Action: reinstall or restore the bundled server/document-fonts files (including SHA256SUMS) from a trusted zeroOS copy, then retry PDF export.');
  throw new StyledDocumentError(PDF_FONT_UNAVAILABLE_MESSAGE);
}

const fontDirectory = () => new URL('./document-fonts/', import.meta.url);

let checksumsCache: Promise<Map<string, string>> | undefined;
async function loadChecksums(): Promise<Map<string, string>> {
  let text: string;
  try {
    text = await readFile(new URL('SHA256SUMS', fontDirectory()), 'utf8');
  } catch (error) {
    throw fontFailure(error, 'SHA256SUMS');
  }
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const match = /^([0-9a-f]{64}) [ *]([^/\\]+)$/.exec(line);
    if (!match) throw new BundledFontFailure('PDF_FONT_INTEGRITY_FAILED', 'SHA256SUMS', 'is unparseable');
    sums.set(match[2], match[1]);
  }
  return sums;
}

async function readVerifiedFont(file: string): Promise<Buffer> {
  const sums = await (checksumsCache ??= loadChecksums().catch(error => { checksumsCache = undefined; throw error; }));
  const expected = sums.get(file);
  if (!expected) throw new BundledFontFailure('PDF_FONT_INTEGRITY_FAILED', file, 'has no recorded SHA-256 checksum');
  let bytes: Buffer;
  try {
    bytes = await readFile(new URL(file, fontDirectory()));
  } catch (error) {
    throw fontFailure(error, file);
  }
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new BundledFontFailure('PDF_FONT_INTEGRITY_FAILED', file, 'does not match its recorded SHA-256 checksum');
  }
  return bytes;
}

async function loadFace(file: string, name: string): Promise<LoadedFace> {
  const bytes = await readVerifiedFont(file);
  try {
    const font = fontFace(bytes, name);
    return { name, bytes, font, covered: new Set(font.characterSet) };
  } catch (error) {
    throw fontFailure(error, file);
  }
}

let primaryFacesCache: Promise<LoadedFace[]> | undefined;
let fallbackFacesCache: Promise<LoadedFace[]> | undefined;

async function loadPrimaryFaces(): Promise<LoadedFace[]> {
  return Promise.all((['Regular', 'Bold'] as const).map(style =>
    loadFace(`LiberationSans-${style}.ttf`, style === 'Regular' ? 'LiberationSans' : 'LiberationSans-Bold')));
}

async function loadFallbackFaces(): Promise<LoadedFace[]> {
  // Every bundled fallback face must be present, match its checksum, and parse. A missing or
  // damaged face is never skipped, so text can never silently fall through or disappear.
  const loaded: LoadedFace[] = [];
  for (const spec of FALLBACK_FONT_SPECS) loaded.push(await loadFace(spec.file, spec.name));
  return loaded;
}

export type EmbeddedPdfFontEntry = { font: PDFFont; covered: Set<number> };
export type EmbeddedDocumentFonts = {
  normal: EmbeddedPdfFontEntry;
  bold: EmbeddedPdfFontEntry;
  fallbacks: EmbeddedPdfFontEntry[];
};

export async function embedDocumentUnicodeFonts(pdf: PDFDocument, contentIdentity: string): Promise<EmbeddedDocumentFonts> {
  let primary: LoadedFace[];
  let allFallbacks: LoadedFace[];
  try {
    primary = await (primaryFacesCache ??= loadPrimaryFaces().catch(error => { primaryFacesCache = undefined; throw error; }));

    // Determine which code points in the document are missing from the primary faces
    // so only the needed fallback faces are embedded into this PDF. Fallback faces are
    // loaded (and verified) lazily, only when some code point needs them.
    const primaryUnion = new Set<number>([...primary[0].covered, ...primary[1].covered]);
    const missing = new Set<number>();
    for (const ch of Array.from(contentIdentity)) {
      const cp = ch.codePointAt(0)!;
      if (cp !== NOTDEF_MARKER_CODE_POINT && !primaryUnion.has(cp)) missing.add(cp);
    }
    allFallbacks = [];
    if (missing.size > 0) {
      allFallbacks = await (fallbackFacesCache ??= loadFallbackFaces().catch(error => { fallbackFacesCache = undefined; throw error; }));
    }
    return await embedFaces(pdf, contentIdentity, primary, allFallbacks, missing);
  } catch (error) {
    throwControlledFontError(fontFailure(error, 'files'));
  }
}

async function embedFaces(pdf: PDFDocument, contentIdentity: string, primary: LoadedFace[], allFallbacks: LoadedFace[], missing: Set<number>): Promise<EmbeddedDocumentFonts> {
  const neededFallbacks: LoadedFace[] = [];
  if (missing.size > 0) {
    for (const face of allFallbacks) {
      let used = false;
      for (const cp of missing) {
        if (face.covered.has(cp)) {
          used = true;
          missing.delete(cp);
        }
      }
      if (used) neededFallbacks.push(face);
      if (missing.size === 0) break;
    }
  }
  const activeFaces = [...primary, ...neededFallbacks];
  // The adapter only exposes the bundled TrueType faces. pdf-lib owns the
  // PDF font dictionaries and emits the searchable ToUnicode map.
  const fontKit = {
    create: (bytes: Uint8Array) => {
      const face = activeFaces.find(face => face.bytes === bytes);
      if (!face) throw new Error('The bundled PDF font could not be identified.');
      return face.font;
    },
  };
  pdf.registerFontkit(fontKit as unknown as Parameters<PDFDocument['registerFontkit']>[0]);
  const embed = async (face: LoadedFace): Promise<EmbeddedPdfFontEntry> => {
    const hash = createHash('sha256').update(contentIdentity).update(face.name).digest();
    const tag = Array.from(hash.subarray(0, 6), value => String.fromCharCode(65 + value % 26)).join('');
    const font = await pdf.embedFont(face.bytes, { subset: true, customName: `${tag}+${face.name}` });
    return { font, covered: face.covered };
  };
  const [normal, bold, ...fallbacks] = await Promise.all(activeFaces.map(embed));
  return { normal, bold, fallbacks };
}
