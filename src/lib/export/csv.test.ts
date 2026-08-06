import { describe, expect, it } from "vitest";
import {
  CRLF,
  CsvParseError,
  escapeField,
  needsQuoting,
  parseCsv,
  parseCsvWithHeader,
  serializeCsv,
} from "./csv";

describe("needsQuoting", () => {
  it("leaves plain fields bare", () => {
    expect(needsQuoting("Summer 2026")).toBe(false);
    expect(needsQuoting("")).toBe(false);
  });

  it("quotes the RFC 4180 special characters", () => {
    expect(needsQuoting("a,b")).toBe(true);
    expect(needsQuoting('say "hi"')).toBe(true);
    expect(needsQuoting("line\nbreak")).toBe(true);
    expect(needsQuoting("carriage\rreturn")).toBe(true);
  });

  it("quotes fields whose leading or trailing whitespace is meaningful", () => {
    expect(needsQuoting(" leading")).toBe(true);
    expect(needsQuoting("trailing ")).toBe(true);
  });
});

describe("escapeField", () => {
  it("doubles embedded quotes", () => {
    expect(escapeField('say "hi"')).toBe('"say ""hi"""');
  });

  it("wraps a field containing a comma", () => {
    expect(escapeField("dry skin, flaky skin")).toBe('"dry skin, flaky skin"');
  });
});

describe("serializeCsv", () => {
  it("terminates records with CRLF", () => {
    expect(serializeCsv([["a", "b"]])).toBe(`a,b${CRLF}`);
  });

  it("writes a header and one body row", () => {
    expect(
      serializeCsv([
        ["h1", "h2"],
        ["v1", "v2"],
      ]),
    ).toBe(`h1,h2${CRLF}v1,v2${CRLF}`);
  });
});

describe("parseCsv", () => {
  it("round-trips every awkward character class", () => {
    const rows = [
      ["id", "name", "hints"],
      ["ag_1", 'Bag "Pro", 2026', "commuting by bike\nrain protection"],
      ["ag_2", "Крем för hud 護膚 💧", "keratosis pilaris (KP), strawberry legs"],
      ["", "  padded  ", ""],
    ];
    expect(parseCsv(serializeCsv(rows))).toEqual(rows);
  });

  it("preserves a newline inside a quoted field as data", () => {
    const parsed = parseCsv('a,"one\ntwo"\r\n');
    expect(parsed).toEqual([["a", "one\ntwo"]]);
  });

  it("accepts LF-only line endings from re-saved exports", () => {
    expect(parseCsv("a,b\nc,d\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("accepts CR-only line endings", () => {
    expect(parseCsv("a,b\rc,d\r")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("keeps a final record that has no trailing newline", () => {
    expect(parseCsv("a,b\r\nc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("preserves empty trailing fields", () => {
    expect(parseCsv("a,,\r\n")).toEqual([["a", "", ""]]);
  });

  it("strips a UTF-8 BOM so the first header name still matches", () => {
    expect(parseCsv("﻿ad_group_id,campaign_id\r\n")).toEqual([["ad_group_id", "campaign_id"]]);
  });

  it("returns nothing for an empty document", () => {
    expect(parseCsv("")).toEqual([]);
  });

  it("rejects an unterminated quoted field rather than guessing", () => {
    expect(() => parseCsv('a,"unclosed\r\n')).toThrow(CsvParseError);
  });

  it("rejects a quote in the middle of an unquoted field", () => {
    expect(() => parseCsv('a,bad"quote\r\n')).toThrow(CsvParseError);
  });

  it("reports where the failure was", () => {
    try {
      parseCsv('a,b\r\nc,"unclosed');
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(CsvParseError);
      expect((error as CsvParseError).line).toBe(2);
    }
  });
});

describe("parseCsvWithHeader", () => {
  it("keys records by header name", () => {
    const { header, records } = parseCsvWithHeader("a,b\r\n1,2\r\n");
    expect(header).toEqual(["a", "b"]);
    expect(records).toEqual([{ a: "1", b: "2" }]);
  });

  it("fills missing trailing columns with empty strings", () => {
    const { records } = parseCsvWithHeader("a,b,c\r\n1\r\n");
    expect(records).toEqual([{ a: "1", b: "", c: "" }]);
  });

  it("handles a header-only file", () => {
    const { header, records } = parseCsvWithHeader("a,b\r\n");
    expect(header).toEqual(["a", "b"]);
    expect(records).toEqual([]);
  });
});
