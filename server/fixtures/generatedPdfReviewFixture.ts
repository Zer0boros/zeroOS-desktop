import type { StyledDocument, StyledDocumentBlock } from '../styledDocuments.js';

/** A synthetic six-page PDF with three charts of each type. */
export function generatedPdfReviewFixture(): StyledDocument {
  return {
    title: 'Știință și învățare → Raport al măsurătorilor',
    subtitle: 'Șase capitole, trei grafice cu bare și trei grafice circulare',
    blocks: Array.from({ length: 6 }, (_, index): StyledDocumentBlock[] => {
      const section = index + 1;
      const isPie = index % 2 !== 0;
      return [
        { kind: 'heading', text: `Capitolul ${section} · Rezultate și învățare` },
        { kind: 'paragraph', text: Array.from({ length: 25 }, (_, line) =>
          `Observația ${line + 1}: măsurăm șase țări și cântărim → rezultate.`).join('\n') },
        { kind: 'chart', ...(isPie ? { style: 'pie' } : {}), title: `Grafic ${section} · Schimbarea zilnică`, values: [
          { label: 'București', value: isPie ? 6 : -5 }, { label: 'Timișoara', value: 12 }, { label: 'Cluj', value: 7 },
        ] },
      ];
    }).flat(),
  };
}
