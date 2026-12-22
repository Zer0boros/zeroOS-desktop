export const GENERATED_DOCUMENT_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export type GeneratedDocumentFormat = keyof typeof GENERATED_DOCUMENT_MIME;
export const GENERATED_DOCUMENT_LABELS: Record<GeneratedDocumentFormat, string> = {
  pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint',
};
export type GeneratedDocument = {
  name: string;
  format: GeneratedDocumentFormat;
  sizeBytes: number;
  sha256: string;
  data: string;
};
export type GeneratedDocumentReference = Omit<GeneratedDocument, 'data'> & { storage: 'library-v1' };
export type GeneratedDocumentEntry = GeneratedDocument | GeneratedDocumentReference;
export const GENERATED_DOCUMENT_BYTES = 512 * 1024;
export const GENERATED_PDF_BYTES = 2 * 1024 * 1024;
export function generatedDocumentByteLimit(format: GeneratedDocumentFormat) {
  return format === 'pdf' ? GENERATED_PDF_BYTES : GENERATED_DOCUMENT_BYTES;
}
export const DOCUMENT_MAC_HANDOFF = 'Open zeroOS on your Mac to create this document.';

const creationVerb = /^(?:(?:please|hey zeroos)\b[\s,]+)?(?:(?:can|could|would) you\s+)?(?:create|make|write|generate|draft|prepare|design|put together|build|produce|export)\s+/i;
// File conversions need an explicit subject and target. Keep the Coding
// verb set separate so "turn that into ..." cannot start a software Build.
const conversionRequest = /^(?:(?:please|hey zeroos)\b[\s,]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:turn|convert|put|save|export|give me|make|send me)\s+(?:(?:this|that|it|these|the above)|(?:(?:this|that|your|our|my|the)\s+)(?:(?:previous|last|above|earlier)\s+)?(?:answer|reply|response|summary|text|conversation|chat|report|table|data|results|notes))\s+(?:in|into|to|as)\s+(?:(?:a|an|the)\s+)?(?:downloadable\s+)?(?=(?:pdf|docx|word|xlsx|excel|pptx|powerpoint)\b)/i;
const followupVerb = /^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:give me|summari[sz]e (?:that|this|it|the above) (?:as|in))\s+(?=(?:(?:a|an|the)\s+)?(?:pdf|docx|word|xlsx|excel|pptx|powerpoint)\b)/i;
const outputInFormat = /\bin\s+(?:an?\s+)?(pdf|docx|word|xlsx|excel|pptx|powerpoint)\s+format\b/i;
const formatName = /(?<![\w.-])(pdf|docx|word|xlsx|excel|pptx|powerpoint)\b/i;
const explicitFormat = /\bas\s+(?:an?\s+)?(pdf|docx|word|xlsx|excel|pptx|powerpoint)\b/i;
const softwareDeliverable = /\b(?:apps?|websites?|webpages?|pages?|programs?|scripts?|generators?|readers?|editors?|converters?|viewers?|tools?|functions?|components?|dashboards?|buttons?|parsers?|mergers?|renderers?|wrappers?|grids?|cli|index\.html)\b/i;
const pageCount = /\b(?:\d+|single|one|two|three|four|five|six|seven|eight|nine|ten)[ -]pages?\b/gi;
const wordCount = /\b(?:\d+|single|one|two|three|four|five|six|seven|eight|nine|ten)[ -]words?\b/gi;
const descriptionClause = /\s+(?:with|about|covering|explaining|showing|using|containing|from|for|of|on|as|so that|that|which|based on)\b/i;
// Output-only suffixes must not broaden Coding's software-intent rules.
const fileDescription = /\s+(?:please|but|including|without|summari[sz]ing|comparing|titled|named|illustrating|describing|outlining)\b|,\s*(?:please|include|add|show|insert|with)\b|[.!?]\s+/i;
const documentDeliverable = /\b(?:documents?|files?|reports?|memos?|briefs?|summar(?:y|ies)|sheets?|spreadsheets?|workbooks?|decks?|slides?|presentations?|agendas?|letters?|guides?|handouts?|invoices?|proposals?|checklists?|tables?)\b/i;

function isDocumentTarget(match: RegExpExecArray | null): match is RegExpExecArray {
  if (!match) return false;
  const following = match.input.slice(match.index + match[0].length);
  // A bare lowercase "word" in ordinary prose can mean a single word.
  if (/^\s*[.!?,;:]?\s*$/.test(following)) return match[0] !== 'word';
  if (match[0] !== 'word' && (descriptionClause.exec(following)?.index === 0 || fileDescription.exec(following)?.index === 0)) return true;
  if (/^(?:\s*:\s+|\s+again(?:\s|[.!?,;:]|$)|\s+format(?:\s|[.!?,;:]|$))/i.test(following)) return true;
  const noun = /^\s+([a-z]+)(?=$|[\s.!?,;:])/i.exec(following)?.[1];
  return noun !== undefined && documentDeliverable.test(noun);
}

// Recognise a direct conversion of the preceding file. A named document may
// also request one bar or pie chart in the PDF. The Chat route supplies the
// source file. A pronoun with a chart keeps the existing general file route.
const plainConversion = /^(?:(?:please|now|ok(?:ay)?|hey\s+zeroos)\b[\s,!.]*){0,3}(?:(?:can|could|would)\s+you\s+)?(?:please\b[\s,]*)?(?:turn|convert|change|make|export|save|put)\s+(?<subject>(?:this|that|it)(?:\s+(?:document|file|doc))?|the\s+(?:document|file|doc))\s+(?:(?:in|into|to|as)\s+)?(?:(?:a|an)\s+)?(?<format>pdf|docx|word)(?:\s+(?:document|file|version))?(?<chartSuffix>\s+with\s+(?:(?:a|an)\s+)?(?:table\s+and\s+(?:(?:a|an)\s+)?)?(?:bar|pie)[ -]chart(?:\s+instead)?)?(?:,?\s+please)?[\s.!?]*$/i;
// A pronoun can already trigger the general PDF generator. For either
// wording the server must check chart values against the preceding Word file.
/** Only an explicit chart edit of the immediately preceding generated PDF. */
export function pdfChartRevision(text:string):'pie'|'bar'|undefined {
  const match=/^(?:please\s+)?(?:change|switch|convert)\s+(?:that|this|the)\s+pdf\s+(?:back\s+)?to\s+(?:a\s+)?(bar|pie)[ -]chart(?:\s+(?:and\s+keep\s+(?:all\s+)?(?:counts and labels|labels and counts)|with\s+the\s+same\s+data))?[.!]?$/i.exec(text.trim());
  return match ? (match[1].toLowerCase()==='pie'?'pie':'bar') : undefined;
}

export function chartPdfConversion(text: string): boolean {
  const match = plainConversion.exec(text.trim())?.groups;
  return !!match?.chartSuffix && match.format.toLowerCase() === 'pdf';
}

const wordPdfPrefix = /^(?:please\s+)?(?:convert|export|turn|save)\s+(?:(?:the|my)\s+(?:previous|last)\s+(?:word\s+)?|(?:this|that|the)\s+word\s+)(?:document|file)\s+(?:to|as|into)\s+(?:a\s+)?pdf(?:\s+file)?/i;
function previousWordToPdf(text: string): boolean {
  if (text.length > 512) return false;
  const command = wordPdfPrefix.exec(text);
  if (!command) return false;
  const tail = text.slice(command[0].length);
  if (/^[.!]?$/.test(tail)) return true;
  const clause = /^[.,]\s+(?:keep|preserve|keeping|preserving)\s+([^.!?]+)[.!]?$/i.exec(tail);
  if (!clause) return false;
  const fields = clause[1].split(/,\s+(?:and\s+)?|\s+and\s+/i);
  return fields.every(field => /^(?:all )?(?:the )?(?:same )?(?:title|tables?|charts?|(?:pie|bar) chart|labels?|counts?|units?|data)$/i.test(field));
}

export function plainConversionFormat(text: string): 'pdf' | 'docx' | undefined {
  // A preservation clause is not a second action. Match only an explicit
  // previous-document conversion. The caller still requires a preceding DOCX.
  if (previousWordToPdf(text.trim())) return 'pdf';
  const match = plainConversion.exec(text.trim())?.groups;
  if (!match) return undefined;
  const pdf = match.format.toLowerCase() === 'pdf';
  if (match.chartSuffix && (!pdf || !/\b(?:document|file|doc)$/i.test(match.subject))) return undefined;
  return pdf ? 'pdf' : 'docx';
}

export function generatedDocumentFormat(text: string): GeneratedDocumentFormat | undefined {
  // Keep this lead-in local to documents. Coding also uses creationVerb.
  const command = text.trim().replace(/^(?:please[, \t]+)?now,?[ \t]+/i, '');
  const body = command.replace(/^((?:(?:please|hey zeroos)\b[\s,]+)?(?:can|could|would) you\s+)please[,\s]+/i, '$1');
  // Word is the input format. Never fall back to creating a new Word file
  // when a PDF conversion lacks a source or has an unsupported extra action.
  if (wordPdfPrefix.test(body)) return undefined;
  const verb = conversionRequest.exec(body) ?? followupVerb.exec(body) ?? creationVerb.exec(body);
  if (!verb) return undefined;
  // A second, excluded format must neither create an export nor displace
  // the requested one. Other exclusions such as "without charts" stay intact.
  const excludedTarget = /(?:^|[,;]\s*|\s+)(?:but\s+)?(?:not|no|without|instead of|rather than)\s+(?=(?:(?:as|in|to)\s+)?(?:(?:a|an|the)\s+)?(?:downloadable\s+)?(?:pdf|docx|word|xlsx|excel|pptx|powerpoint)\b)/i;
  const request = body.slice(verb[0].length).split(/\r?\n/, 1)[0].split(excludedTarget, 1)[0];
  if (/^(?:(?:me|us)\s+)?(?:(?:an?|the|some|this)\s+)?(?:hero\s+)?images?\b/i.test(request)) return undefined;
  const deliverable = request.split(descriptionClause, 1)[0].split(fileDescription, 1)[0];
  if (softwareDeliverable.test(deliverable.replace(pageCount, '')) || /^(?:me\s+)?(?:some\s+)?(?:source\s+)?code\b/i.test(deliverable) ||
      /\b(?:parses|exports\s+to)\b/i.test(deliverable) ||
      /^\s+(?:that|which)\s+(?:parses|exports(?:\s+to)?)\b/i.test(request.slice(deliverable.length))) return undefined;
  const direct = formatName.exec(deliverable.replace(wordCount, ''));
  const formatMatch = isDocumentTarget(direct) ? direct : documentDeliverable.test(deliverable)
    ? explicitFormat.exec(request) ?? outputInFormat.exec(request) : null;
  if (!isDocumentTarget(formatMatch)) return undefined;
  const named = formatMatch[1].toLowerCase();
  if (named.startsWith('word')) return 'docx';
  if (named === 'excel') return 'xlsx';
  if (named === 'powerpoint') return 'pptx';
  return named as GeneratedDocumentFormat;
}

export function zer0BuildIntent(text: string): boolean {
  const request = text.trim().split(/\r?\n/, 1)[0];
  if (/^(?:an?\s+)?(?:simple\s+)?hello[ -]world\s+html\s+(?:web\s*)?page(?:\s+with\s+[^.!?;:]+)?[.!]?$/i.test(request)) return true;
  // Accept short software briefs with a stated purpose. Arbitrary leading verbs,
  // prose pages and questions do not become briefs just because they mention a site.
  if (/^(?:an?\s+)?(?:(?:simple|small|basic|static|responsive|one-page|single-page)\s+)?(?:(?:landing|home|web|html|contact|portfolio)\s+page|(?:(?:web|mobile|desktop|todo|recipe)\s+)?app|(?:portfolio\s+)?(?:web)?site)\s+for\s+[^.!?;:]{2,100}[.!]?$/i.test(request)) return true;
  const editVerb = /^(?:(?:please|hey zer0)\b[\s,]+)?(?:(?:can|could|would) you\s+)?(?:implement|code|add|edit|update|fix|change|modify|rename)\s+/i;
  const edit = editVerb.exec(request);
  const direct = creationVerb.exec(request) ?? edit;
  if (!direct) return false;
  const requestedOutput = request.slice(direct[0].length);
  if (generatedDocumentFormat(`Create ${requestedOutput}`)) return false;
  const target = requestedOutput.split(/[:;]/, 1)[0].split(descriptionClause, 1)[0].trim();
  if (/^(?:(?:me|us)\s+)?(?:about|how|why|what|(?:(?:the|this|that|an?)\s+)?(?:sentence|paragraph|text|phrase))\b/i.test(target)) return false;
  const explicitPage = (edit || /\b(?:create|make|build|design)\s+$/i.test(direct[0])) &&
    /(?:^|\b(?:to|in)\s+)(?:(?:me|us)\s+)?(?:an?|the|my|our|this|that)\s+pages?[.!?]?$/i.test(target);
  // A concrete target is the requested software noun or a named project file, not a keyword in its description.
  return !!explicitPage || /\b(?:apps?|games?|websites?|webpages?|(?:web|html|landing|home|hello[ -]world) pages?|programs?|scripts?|dashboards?|parsers?|mergers?|cli)[.!?]?$/i.test(target) ||
    /\b[\w-]+\.(?:[cm]?js|jsx|tsx?|css|html?|json|md|py|rs|swift|sql)\b/i.test(target);
}

export function generatedDocumentName(title: string, format: GeneratedDocumentFormat): string {
  const normalized = title.trim().normalize('NFKD').toLowerCase();
  const suffix = `.${format}`;
  // A title may repeat its own extension (for example "Survey.docx.docx"). Remove every trailing copy so the
  // file name carries the extension exactly once and never as part of the stem.
  let base = normalized;
  while (base.endsWith(suffix)) base = base.slice(0, -suffix.length).trimEnd();
  const stem = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '');
  return `${stem || 'document'}.${format}`;
}

export type GeneratedDocumentLocation = Readonly<{
  experience: 'zeroos' | 'zer0';
  conversationId: string;
  messageId: string;
}>;
export type GeneratedDocumentListItem = GeneratedDocumentLocation & Omit<GeneratedDocument, 'data'> & { createdAt: number; workbenchAvailable?: true };
