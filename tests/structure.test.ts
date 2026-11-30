import { describe, expect, it } from 'vitest';
import { buildClaimEvidenceIndex, extractStructuredClaims, parsePaperStructure } from '../src/tools/structure.js';

const PAPER = `Attention Is All You Need
Anonymous authors
Abstract
We propose the Transformer. On WMT 2014 English-to-German translation, the big model achieves 28.4 BLEU.

3 Model Architecture
The model uses multi-head attention with 8 heads and d_model = 512.

Table 1: BLEU scores on WMT 2014.
Model        | EN-DE | EN-FR
Big          | 28.4  | 41.8
Base         | 27.3  | 38.1

Figure 1: The Transformer architecture.

4 Training
We train for 100,000 steps with dropout 0.1 and label smoothing 0.1. The base model reaches 25.8 BLEU.

Appendix A
Hyperparameters are listed in Table 3.
`;

describe('structured paper parsing', () => {
  it('splits a paper into sections with numbered headings', () => {
    const structure = parsePaperStructure(PAPER);
    expect(structure.sections.map((section) => section.heading)).toEqual(['3 Model Architecture', '4 Training', 'Appendix A']);
    expect(structure.sections[0]?.text).toContain('multi-head attention');
    expect(structure.abstract).toContain('28.4 BLEU');
  });

  it('extracts markdown tables into structured rows', () => {
    const structure = parsePaperStructure(PAPER);
    expect(structure.tables).toHaveLength(1);
    expect(structure.tables[0]?.caption).toContain('BLEU scores');
    expect(structure.tables[0]?.columns).toEqual(['Model', 'EN-DE', 'EN-FR']);
    expect(structure.tables[0]?.rows[0]).toEqual(['Big', '28.4', '41.8']);
  });

  it('extracts claim candidates with page, section, and table/figure evidence locators', () => {
    const claims = extractStructuredClaims(PAPER);
    const bleu = claims.find((claim) => claim.metric === 'bleu' && claim.expected_value === 28.4);
    expect(bleu?.text).toContain('28.4 BLEU');
    expect(bleu?.source.quote).toContain('28.4 BLEU');
    expect(bleu?.source.provenance).toBe('verified');
    const tableClaim = claims.find((claim) => claim.source.table);
    expect(tableClaim?.source.table).toContain('Table 1');
  });

  it('keeps configuration statements separate from measurable claims', () => {
    const claims = extractStructuredClaims(PAPER);
    expect(claims.some((claim) => claim.text.includes('multi-head attention with 8 heads'))).toBe(false);
  });

  it('builds an evidence index that links every quote to a section', () => {
    const structure = parsePaperStructure(PAPER);
    const index = buildClaimEvidenceIndex(PAPER, structure);
    expect(index.length).toBeGreaterThan(0);
    expect(index.every((entry) => entry.section)).toBe(true);
  });
});