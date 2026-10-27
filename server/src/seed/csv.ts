/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, commas and line breaks inside quotes, BOM, CRLF). */
export interface CsvRecord {
  line: number; // 1-based line number where the record starts
  fields: string[];
}

export function parseCsv(text: string): CsvRecord[] {
  const src = text.replace(/^﻿/, '');
  const records: CsvRecord[] = [];
  let field = '';
  let fields: string[] = [];
  let inQuotes = false;
  let line = 1;
  let startLine = 1;
  let touched = false; // anything seen on the current record

  const endField = () => {
    fields.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (fields.some((f) => f.trim() !== '')) records.push({ line: startLine, fields });
    fields = [];
    touched = false;
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }
    if (!touched) {
      startLine = line;
      touched = true;
    }
    if (ch === '"' && field === '') inQuotes = true;
    else if (ch === ',') endField();
    else if (ch === '\r') continue;
    else if (ch === '\n') {
      endRecord();
      line += 1;
    } else field += ch;
  }
  if (inQuotes) throw new Error(`CSV: unterminated quote starting on line ${startLine}`);
  if (touched || field !== '' || fields.length > 0) endRecord();
  return records;
}
