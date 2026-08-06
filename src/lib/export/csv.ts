/**
 * RFC 4180 CSV serialisation and parsing.
 *
 * Deliberately dependency-free and total: the ad-group export is the one
 * artifact a user uploads into a system that spends money, so its encoding
 * cannot depend on a library's edge-case interpretation. Everything here is
 * pure, so the export adapter can reparse its own output and compare it field
 * by field against the source objects before a download is allowed.
 */

/** RFC 4180 §2.1: records are terminated by CRLF. */
export const CRLF = "\r\n";

const BOM = "﻿";

export type CsvParseOptions = {
  /**
   * Strip a leading UTF-8 BOM. Ads Manager exports opened and re-saved in
   * Excel commonly acquire one; silently treating it as part of the first
   * header name would break every column match.
   */
  stripBom?: boolean;
};

export class CsvParseError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly column: number,
  ) {
    super(`${message} (line ${line}, column ${column})`);
    this.name = "CsvParseError";
  }
}

/**
 * True when a field cannot be written bare.
 *
 * Beyond the RFC's comma / quote / CR / LF, leading or trailing whitespace is
 * also quoted: it survives a strict parser unquoted, but spreadsheet round
 * trips routinely eat it, and a silently trimmed context hint is a silently
 * changed campaign.
 */
export function needsQuoting(field: string): boolean {
  if (field === "") return false;
  if (/[",\r\n]/.test(field)) return true;
  return field !== field.trim();
}

/** Quote and escape a single field per RFC 4180 §2.5–2.7. */
export function escapeField(field: string): string {
  if (!needsQuoting(field)) return field;
  return `"${field.replace(/"/g, '""')}"`;
}

/** Serialise rows (including the header row) into an RFC 4180 document. */
export function serializeCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeField).join(",")).join(CRLF) + CRLF;
}

/**
 * Parse an RFC 4180 document into rows of raw strings.
 *
 * Accepts CRLF, LF and CR line endings outside quoted fields, because real
 * exports come back through editors that rewrite them. Inside a quoted field
 * every line ending is preserved verbatim — a newline inside a context hint is
 * data, not structure.
 */
export function parseCsv(input: string, options: CsvParseOptions = {}): string[][] {
  let text = input;
  if (options.stripBom !== false && text.startsWith(BOM)) text = text.slice(BOM.length);
  if (text === "") return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldWasQuoted = false;
  let line = 1;
  let column = 1;
  let sawAnyContent = false;

  const endField = () => {
    row.push(field);
    field = "";
    fieldWasQuoted = false;
  };

  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    sawAnyContent = true;

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
          column += 2;
          continue;
        }
        inQuotes = false;
        column++;
        continue;
      }
      field += char;
      if (char === "\n") {
        line++;
        column = 1;
      } else {
        column++;
      }
      continue;
    }

    if (char === '"') {
      if (field !== "") {
        throw new CsvParseError("quote in the middle of an unquoted field", line, column);
      }
      if (fieldWasQuoted) {
        throw new CsvParseError("stray text after a closing quote", line, column);
      }
      inQuotes = true;
      fieldWasQuoted = true;
      column++;
      continue;
    }

    if (char === ",") {
      endField();
      column++;
      continue;
    }

    if (char === "\r" || char === "\n") {
      endRow();
      if (char === "\r" && text[i + 1] === "\n") i++;
      line++;
      column = 1;
      continue;
    }

    field += char;
    column++;
  }

  if (inQuotes) {
    throw new CsvParseError("unterminated quoted field", line, column);
  }

  // A trailing record separator closes the last row; anything else means the
  // file ended mid-record and that record is still real.
  if (field !== "" || row.length > 0) endRow();
  else if (rows.length === 0 && sawAnyContent) endRow();

  return rows;
}

/** Parse into objects keyed by the header row. Header order is preserved. */
export function parseCsvWithHeader(
  input: string,
  options: CsvParseOptions = {},
): { header: string[]; records: Record<string, string>[] } {
  const rows = parseCsv(input, options);
  if (rows.length === 0) return { header: [], records: [] };
  const [header = [], ...body] = rows;
  const records = body.map((row) => {
    const record: Record<string, string> = {};
    header.forEach((name, index) => {
      record[name] = row[index] ?? "";
    });
    return record;
  });
  return { header, records };
}
