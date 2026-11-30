import type { Claim, ClaimSource } from '../domain/types.js';

export interface PaperSection {
  heading: string;
  number?: string;
  text: string;
  start_line: number;
  end_line: number;
}

export interface PaperTable {
  caption: string;
  columns: string[];
  rows: string[][];
  line: number;
}

export interface PaperStructure {
  title: string;
  abstract: string;
  sections: PaperSection[];
  tables: PaperTable[];
  figures: string[];
}

export interface EvidenceIndexEntry {
  quote: string;
  section: string;
  table?: string;
  figure?: string;
  line: number;
}

const SECTION_HEADING = /^(?:(\d+(?:\.\d+)*)\s+)?([A-Z][A-Za-z0-9 ,:&()\-–—]{3,80})$/;
const NUMBERED_HEADING = /^(\d+(?:\.\d+)*)\s+(.+)$/;
const TABLE_CAPTION = /^(?:Table|TABLE|表)\s*([\dA-Z]+)[:.]\s*(.+)$/;
const FIGURE_CAPTION = /^(?:Figure|FIGURE|Fig\.?|图)\s*([\dA-Z]+)[:.]?\s*(.+)$/;

export function parsePaperStructure(text: string): PaperStructure {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !/^abstract$/i.test(trimmed)) { title = trimmed.replace(/^#+\s*/, ''); break; }
  }
  const abstract = extractAbstract(lines);
  const sections = extractSections(lines);
  const tables = extractTables(lines);
  const figures = lines
    .map((line, index) => ({ line: line.trim(), index }))
    .filter((entry) => FIGURE_CAPTION.test(entry.line))
    .map((entry) => entry.line);
  return { title, abstract, sections, tables, figures };
}

function extractAbstract(lines: string[]): string {
  const start = lines.findIndex((line) => /^(?:#+\s*)?abstract$/i.test(line.trim()));
  if (start < 0) return '';
  const collected: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (isSectionHeading(line)) break;
    if (line) collected.push(line);
    if (collected.length > 20) break;
  }
  return collected.join(' ');
}

function isSectionHeading(line: string): boolean {
  if (/^#{1,6}\s+\S/.test(line)) return true;
  return SECTION_HEADING.test(line) || NUMBERED_HEADING.test(line) || /^(appendix\s+[a-z])$/i.test(line);
}

function extractSections(lines: string[]): PaperSection[] {
  const sections: PaperSection[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (!line || line.length > 90) continue;
    const numbered = NUMBERED_HEADING.exec(line);
    const appendix = /^(appendix\s+[a-z])\s*:?\s*(.*)$/i.exec(line);
    const markdown = /^#{1,6}\s+(.+)$/.exec(line);
    if (!numbered && !appendix && !markdown) continue;
    const heading = markdown ? markdown[1]!.trim() : line;
    const headingNumber = numbered?.[1] ?? /^(\d+(?:\.\d+)*)\s+/.exec(heading)?.[1];
    const body: string[] = [];
    let end = index;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const next = lines[cursor]!.trim();
      if (next && isSectionHeading(next)) { end = cursor - 1; break; }
      if (next) body.push(next);
      end = cursor;
    }
    sections.push({
      heading,
      ...(headingNumber ? { number: headingNumber } : {}),
      text: body.join(' '),
      start_line: index + 1,
      end_line: end + 1,
    });
    index = end;
  }
  return sections;
}

function extractTables(lines: string[]): PaperTable[] {
  const tables: PaperTable[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const caption = TABLE_CAPTION.exec(lines[index]!.trim());
    if (!caption) continue;
    const captionText = `Table ${caption[1]}: ${caption[2]!.trim()}`;
    let headerIndex = -1;
    for (let cursor = index + 1; cursor < Math.min(lines.length, index + 6); cursor += 1) {
      if (lines[cursor]!.includes('|')) { headerIndex = cursor; break; }
    }
    if (headerIndex < 0) continue;
    const columns = lines[headerIndex]!.split('|').map((cell) => cell.trim()).filter(Boolean);
    const rows: string[][] = [];
    for (let cursor = headerIndex + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor]!.trim();
      if (!line.includes('|')) break;
      if (/^[-:| ]+$/.test(line)) continue;
      rows.push(line.split('|').map((cell) => cell.trim()).filter(Boolean));
    }
    tables.push({ caption: captionText, columns, rows, line: index + 1 });
    index += rows.length;
  }
  return tables;
}

const METRIC_AFTER = /\b(bleu|rouge(?:-l)?|accuracy|f1(?:[-\s]?score)?|auc|precision|recall|loss|mae|rmse|perplexity|psnr|ssim|miou|top-?[15])\b[^0-9+\-.]{0,24}([-+]?(?:\d+\.\d+|\.\d+))/i;
const METRIC_BEFORE = /([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s+(bleu|accuracy|f1(?:[-\s]?score)?|auc|precision|recall|points?|percent|%)/i;
const CONFIG_PATTERNS = [
  /\b(?:heads?|layers?|d_model|hidden|dropout|label smoothing|steps?|epochs?|batch size|warmup)\s*[=:]/i,
  /\b\d+\s+(?:heads?|layers?)\b/i,
  /\bdropout\s*[:=]?\s*0\.\d+/i,
];

export function extractStructuredClaims(text: string): Claim[] {
  const structure = parsePaperStructure(text);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const claims: Claim[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (!line || line.length > 400) continue;
    if (CONFIG_PATTERNS.some((pattern) => pattern.test(line))) continue;
    const match = METRIC_AFTER.exec(line) ?? METRIC_BEFORE.exec(line);
    if (!match) continue;
    const isAfter = METRIC_AFTER.test(line);
    const metric = (isAfter ? match[1] : match[2])!.toLowerCase().replace(/\s+/g, '-');
    const value = Number(isAfter ? match[2] : match[1]);
    if (!Number.isFinite(value)) continue;
    const key = `${metric}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const section = structure.sections.find((item) => index + 1 >= item.start_line && index + 1 <= item.end_line);
    const table = structure.tables.find((item) => index + 1 >= item.line && index + 1 <= item.line + item.rows.length + 2);
    const figure = structure.figures.find((caption) => line.includes(caption.slice(0, 12)));
    const source: ClaimSource = {
      path: '',
      line: index + 1,
      quote: line,
      provenance: 'verified',
      ...(section ? { provenance_reason: `matched in section "${section.heading}"` } : {}),
      ...(table ? { table: table.caption } : {}),
      ...(figure ? { figure } : {}),
    };
    claims.push({
      claim_id: `C${claims.length + 1}`,
      text: line,
      metric,
      expected_value: value,
      tolerance: { abs: defaultTolerance(metric), rel: 0 },
      source,
      selected: false,
    });
  }

  for (const table of structure.tables) {
    if (table.columns.length < 2) continue;
    const metricColumn = table.columns.findIndex((column, index) => index > 0 && /^(bleu|rouge|accuracy|f1|auc|precision|recall|psnr|ssim|miou)/i.test(column));
    const valueColumn = metricColumn >= 0 ? metricColumn : 1;
    const captionMetric = /(bleu|rouge|accuracy|f1|auc|precision|recall|psnr|ssim|miou)/i.exec(table.caption)?.[1];
    const metric = (captionMetric ?? table.columns[valueColumn]!).toLowerCase().replace(/\s+/g, '-');
    for (const row of table.rows) {
      const label = row[0];
      const raw = row[valueColumn];
      const value = Number(raw);
      if (!label || !Number.isFinite(value)) continue;
      const key = `${metric}:${value}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      claims.push({
        claim_id: `C${claims.length + 1}`,
        text: `${table.caption} — ${label}: ${metric} = ${raw}`,
        metric,
        expected_value: value,
        tolerance: { abs: defaultTolerance(metric), rel: 0 },
        source: {
          path: '', line: table.line, quote: `${label} | ${raw}`,
          provenance: 'verified',
          provenance_reason: `matched in "${table.caption}"`,
          table: table.caption,
        },
        selected: false,
      });
    }
  }
  return claims;
}

function defaultTolerance(metric: string): number {
  if (/accuracy|auc|precision|recall|f1|miou|psnr|ssim/i.test(metric)) return 0.01;
  if (/bleu|rouge/i.test(metric)) return 0.5;
  if (/perplexity|loss|mae|rmse/i.test(metric)) return 0.05;
  return 0.01;
}

export function buildClaimEvidenceIndex(text: string, structure: PaperStructure): EvidenceIndexEntry[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const entries: EvidenceIndexEntry[] = [];
  const tableAt = (lineNumber: number): PaperTable | undefined =>
    structure.tables.find((table) => lineNumber >= table.line && lineNumber <= table.line + table.rows.length + 2);
  const sectionAt = (lineNumber: number): PaperSection | undefined =>
    structure.sections.find((section) => lineNumber >= section.start_line && lineNumber <= section.end_line)
    ?? (structure.sections[0] ? { ...structure.sections[0], heading: structure.sections[0]!.heading } : undefined);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    const lineNumber = index + 1;
    const inTable = tableAt(lineNumber);
    const hasMetric = METRIC_AFTER.test(line) || METRIC_BEFORE.test(line);
    if (!line || (!hasMetric && !inTable)) continue;
    const section = sectionAt(lineNumber);
    entries.push({
      quote: line,
      section: section?.heading ?? 'Unsectioned',
      line: lineNumber,
      ...(inTable ? { table: inTable.caption } : {}),
    });
  }
  return entries;
}