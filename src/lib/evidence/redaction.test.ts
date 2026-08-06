import { describe, expect, it } from "vitest";
import {
  PiiLeakError,
  assertRedacted,
  redactForModel,
  redactPii,
  type RedactOptions,
} from "./redaction";

const OPTS: RedactOptions = { salt: "project_abc" };
const kinds = (text: string) => redactPii(text, OPTS).findings.map((f) => f.kind);

describe("emails", () => {
  it("redacts an address out of a support ticket", () => {
    const { text, containsPii } = redactPii(
      "Customer wrote from jane.doe+orders@example.co.uk asking about sizing",
      OPTS,
    );
    expect(containsPii).toBe(true);
    expect(text).not.toContain("jane.doe");
    expect(text).not.toContain("example.co.uk");
    expect(text).toMatch(/\[email:[a-z0-9]{7}\]/);
  });

  it("gives the same address the same token, so repeat contact stays visible", () => {
    const { text } = redactPii("a@b.com asked, then a@b.com asked again", OPTS);
    const tokens = [...text.matchAll(/\[email:[a-z0-9]+\]/g)].map((m) => m[0]);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toBe(tokens[1]);
  });

  it("treats casing as the same person", () => {
    const a = redactPii("Jane@Example.com", OPTS).findings[0]?.token;
    const b = redactPii("jane@example.com", OPTS).findings[0]?.token;
    expect(a).toBe(b);
  });

  it("gives different projects different tokens for the same address", () => {
    const a = redactPii("a@b.com", { salt: "project_one" }).findings[0]?.token;
    const b = redactPii("a@b.com", { salt: "project_two" }).findings[0]?.token;
    expect(a).not.toBe(b);
  });

  it("gives different people different tokens", () => {
    const a = redactPii("a@b.com", OPTS).findings[0]?.token;
    const b = redactPii("c@d.com", OPTS).findings[0]?.token;
    expect(a).not.toBe(b);
  });
});

describe("phone numbers", () => {
  it.each([
    "+1 (555) 123-4567",
    "+44 20 7946 0958",
    "555-123-4567",
    "+91 98765 43210",
    "020 7946 0958",
  ])("redacts %s", (phone) => {
    const { text, containsPii } = redactPii(`call me on ${phone} tomorrow`, OPTS);
    expect(containsPii).toBe(true);
    expect(text).not.toContain(phone);
  });

  it("does not eat a price", () => {
    expect(kinds("The glove costs $44.00 and shipping is $5.50")).not.toContain("phone");
  });

  // Dates have the same digit count and separators as phone numbers, and they
  // carry real meaning in customer evidence, so redacting one corrupts the
  // record silently. Every common ordering must survive.
  it.each(["2026-08-06", "06/08/2026", "8/6/26", "2026.08.06", "06-08-2026"])(
    "does not eat the date %s",
    (date) => {
      expect(kinds(`Ordered on ${date} and it arrived late`)).not.toContain("phone");
    },
  );

  it("still redacts a phone number that sits next to a date", () => {
    const { text } = redactPii("On 2026-08-06 they called from +1 (415) 555-0132", OPTS);
    expect(text).toContain("2026-08-06");
    expect(text).not.toContain("555-0132");
  });

  it("does not eat a bare order number", () => {
    // No separators and no leading + — far more likely an identifier.
    expect(kinds("Order 100234567 shipped")).not.toContain("phone");
  });

  it("does not eat a short quantity", () => {
    expect(kinds("I bought 2 packs of 12-24 gloves")).not.toContain("phone");
  });
});

describe("payment data", () => {
  it("redacts a Luhn-valid card number", () => {
    const { text, findings } = redactPii("card 4111 1111 1111 1111 was declined", OPTS);
    expect(findings.map((f) => f.kind)).toContain("credit_card");
    expect(text).not.toContain("4111");
  });

  it("leaves a Luhn-invalid digit run alone as a card", () => {
    expect(kinds("reference 1234 5678 1234 5678")).not.toContain("credit_card");
  });

  it("redacts an IBAN", () => {
    const { text, findings } = redactPii("paid from GB82 WEST 1234 5698 7654 32", OPTS);
    expect(findings.map((f) => f.kind)).toContain("iban");
    expect(text).not.toContain("WEST");
  });
});

describe("other identifiers", () => {
  it("redacts a US social security number", () => {
    const { text } = redactPii("SSN 123-45-6789 on file", OPTS);
    expect(text).not.toContain("123-45-6789");
  });

  it("redacts an IPv4 address", () => {
    expect(kinds("request from 192.168.10.42")).toContain("ip_address");
  });

  it("ignores a version string that looks like an IP", () => {
    expect(kinds("running v300.500.900.400")).not.toContain("ip_address");
  });

  it("redacts credentials embedded in a URL", () => {
    const { text, findings } = redactPii(
      "connect to https://admin:hunter2@db.internal/orders please",
      OPTS,
    );
    expect(findings.map((f) => f.kind)).toContain("url_credentials");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("admin");
  });
});

describe("text that must survive intact", () => {
  it("leaves a clean customer question untouched", () => {
    const question = "Does this work on keratosis pilaris, or just on dry legs?";
    const { text, containsPii } = redactPii(question, OPTS);
    expect(containsPii).toBe(false);
    expect(text).toBe(question);
  });

  it("preserves surrounding words so the sentence still reads", () => {
    const { text } = redactPii("Email jane@example.com about the KP question", OPTS);
    expect(text).toMatch(/^Email \[email:[a-z0-9]+\] about the KP question$/);
  });

  it("handles an empty string", () => {
    expect(redactPii("", OPTS)).toEqual({ text: "", findings: [], containsPii: false });
  });

  it("handles text with no PII at all", () => {
    expect(redactPii("no personal data here", OPTS).containsPii).toBe(false);
  });
});

describe("overlapping matches", () => {
  it("does not double-redact a phone number inside an email-like string", () => {
    const { findings } = redactPii("reach 555-123-4567 or a@b.com", OPTS);
    // Exactly two findings, and they do not overlap.
    expect(findings).toHaveLength(2);
    expect(findings[0]!.end).toBeLessThanOrEqual(findings[1]!.start);
  });

  it("reports offsets into the original text, in order", () => {
    const { findings } = redactPii("a@b.com then c@d.com", OPTS);
    expect(findings[0]!.start).toBe(0);
    expect(findings[1]!.start).toBeGreaterThan(findings[0]!.end);
  });

  it("redacts every occurrence, not just the first", () => {
    const { text } = redactPii("a@b.com c@d.com e@f.com", OPTS);
    expect(text).not.toMatch(/@(b|d|f)\.com/);
  });
});

describe("the gate", () => {
  it("throws when raw PII would reach a model", () => {
    expect(() => assertRedacted("contact jane@example.com", OPTS)).toThrow(PiiLeakError);
  });

  it("names what it found so the failure is actionable", () => {
    try {
      assertRedacted("jane@example.com on +1 555-123-4567", OPTS);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as PiiLeakError).kinds).toContain("email");
      expect((error as Error).message).toMatch(/never reach an LLM/);
    }
  });

  it("passes clean text through", () => {
    expect(() => assertRedacted("Does this work on dry skin?", OPTS)).not.toThrow();
  });

  it("passes already-redacted text through, so redaction is idempotent", () => {
    const once = redactPii("jane@example.com asked", OPTS).text;
    expect(() => assertRedacted(once, OPTS)).not.toThrow();
    expect(redactPii(once, OPTS).text).toBe(once);
  });

  it("redactForModel returns text that is safe by construction", () => {
    const safe = redactForModel("jane@example.com called +1 555-123-4567", OPTS);
    expect(safe).not.toContain("jane@example.com");
    expect(() => assertRedacted(safe, OPTS)).not.toThrow();
  });
});

describe("a realistic support ticket", () => {
  it("strips every identifier while keeping the complaint legible", () => {
    const ticket = [
      "From: Maria Sanchez <maria.sanchez@gmail.com>",
      "Phone: +1 (415) 555-0132",
      "Order 100234567, paid with card 4111 1111 1111 1111",
      "",
      "The glove arrived but it's too rough for my daughter's eczema.",
      "Can I return it? I bought it for keratosis pilaris on her arms.",
    ].join("\n");

    const { text, findings, containsPii } = redactPii(ticket, OPTS);

    expect(containsPii).toBe(true);
    const found = new Set(findings.map((f) => f.kind));
    expect(found.has("email")).toBe(true);
    expect(found.has("phone")).toBe(true);
    expect(found.has("credit_card")).toBe(true);

    expect(text).not.toContain("maria.sanchez@gmail.com");
    expect(text).not.toContain("415");
    expect(text).not.toContain("4111");

    // The part Qwick actually needs is untouched.
    expect(text).toContain("too rough for my daughter's eczema");
    expect(text).toContain("keratosis pilaris");
    // The order number is not PII and stays, so the ticket can be reconciled.
    expect(text).toContain("100234567");
    expect(() => assertRedacted(text, OPTS)).not.toThrow();
  });
});
