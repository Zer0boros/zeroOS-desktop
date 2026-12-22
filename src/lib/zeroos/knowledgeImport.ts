/**
 * 206 fix 5 (Owner, plan item 5): every chosen file is tried, one at a time, and the screen lists in plain words
 * what was and was not imported. One file that cannot be read no longer stops the rest of the batch.
 */
export type KnowledgeImportRefusal = { name: string; reason: string; advice: string };
export type KnowledgeImportOutcome = {
  imported: string[];
  notImported: KnowledgeImportRefusal[];
};

/**
 * Review F5: the server's and the browser's refusal texts in plain words, each with a next step that can work for
 * that reason (L306). Unknown texts get a general reason; raw technical text is never shown.
 */
const PLAIN_REASONS: ReadonlyArray<[RegExp, string, string]> = [
  // 206 integration (delta review B, D-M1): the texts of the PDF path the Library import uses
  // (server/knowledgePdfPages.ts and knowledgePdfPages.jxa).
  [/support up to 128 pages|exceeds 128 pages/i,
    "This PDF has more than 128 pages.", "Split it into smaller PDFs, then import those."],
  [/encrypted or unreadable pdf/i,
    "This PDF is password-protected or damaged.", "Save a copy without a password, or check that it opens on this Mac, then import it again."],
  [/pdf reading timed out/i,
    "Reading this PDF took too long.", "Import it again when the Mac is less busy, or split it into smaller PDFs."],
  [/too little extractable text|no usable text chunks/i,
    "This file has too little text to import.", "Add more text to it, or put it in a longer document, then import that."],
  [/encrypted pdf/i,
    "This PDF is password-protected.", "Save a copy without a password, then import that."],
  [/no extractable text|pdfkit could not open|no pages could be read/i,
    "zeroOS could not find any readable text in this PDF.", "Open it to check that its pages show text, then import it again."],
  [/unsupported library source type/i,
    "zeroOS cannot import this kind of file.", "Use a PDF, Word (DOCX), text, Markdown, CSV, JSON or HTML file."],
  [/limited to 25 mb/i,
    "This file is larger than 25 MB.", "Split it into smaller files, then import those."],
  [/character limit|character output limit/i,
    "This file has too much text to import in one piece.", "Split it into smaller files, then import those."],
  [/is empty|file data is required/i,
    "This file is empty.", "Choose a file that has text in it."],
  // D-M2: "changed while opening/reading" is the file itself, not the Library.
  [/changed while (opening|reading)/i,
    "This file changed while it was being read.", "Import it again."],
  [/stale|changed (during|before)|choose it again|send again/i,
    "The Library changed while this file was being imported.", "Import it again."],
  [/valid base64|could not (read|encode) the file/i,
    "zeroOS could not read this file.", "Check that the file opens on this Mac, then import it again."],
  [/failed to fetch|fetch failed|load failed|networkerror/i,
    "zeroOS did not answer.", "Make sure zeroOS is running, then import the file again."],
];

export function plainImportRefusal(name: string, error: unknown): KnowledgeImportRefusal {
  const message = error instanceof Error ? error.message : "";
  for (const [pattern, reason, advice] of PLAIN_REASONS) {
    if (pattern.test(message)) return { name, reason, advice };
  }
  return { name, reason: "zeroOS could not import this file.",
    advice: "Try once more. If it fails again, save it as a PDF or text file and import that." };
}

export async function importKnowledgeBatch<F extends { name: string }>(
  files: readonly F[],
  importOne: (file: F) => Promise<unknown>,
): Promise<KnowledgeImportOutcome> {
  const outcome: KnowledgeImportOutcome = { imported: [], notImported: [] };
  for (const file of files) {
    try {
      await importOne(file);
      outcome.imported.push(file.name);
    } catch (error) {
      outcome.notImported.push(plainImportRefusal(file.name, error));
    }
  }
  return outcome;
}

const files = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

/** Short title for the result; the lists name each file. */
export function knowledgeImportTitle(outcome: KnowledgeImportOutcome): string {
  const total = outcome.imported.length + outcome.notImported.length;
  if (!outcome.notImported.length) return total === 1 ? "The file was imported." : `All ${files(total)} were imported.`;
  if (!outcome.imported.length) return total === 1 ? "The file was not imported." : `None of the ${files(total)} were imported.`;
  return `${outcome.imported.length} of ${files(total)} were imported.`;
}
