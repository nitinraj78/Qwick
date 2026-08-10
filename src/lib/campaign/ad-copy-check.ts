/**
 * Ad copy validation, applied before a plan claims to be ready.
 *
 * Written after a real generated plan was inspected and three faults were
 * found in one file:
 *
 * 1. The character count was appended INTO the field — `Deep Exfoliating Body
 *    Scrub Glove (33 chars)`. The annotation was meant to help a client see
 *    what needed trimming; instead it made the copy 44 characters and would
 *    have shipped the words "(33 chars)" into a live ad.
 * 2. One body was 111 characters against a 100 limit. The file printed
 *    "111 chars" next to it and called the plan ready anyway: the length was
 *    measured and then not checked.
 * 3. The copy contained "500,000+ customers", "guaranteed authentic" and
 *    "Save 20%" — a review count, an authenticity guarantee and a price
 *    promise, none of them traceable to anything.
 *
 * So this separates the copy from its measurement, checks the measurement
 * against the platform fact, and flags claims that need a source before the
 * ad can run. It does not rewrite copy — Qwick does not write ads — it refuses
 * to call unrunnable copy ready.
 */

import { AD_BODY_LENGTH, AD_TITLE_LENGTH, checkLength } from "@/lib/platform/openai-ads-facts";

export type CopyIssue = {
  kind: "too_long" | "too_short" | "annotation_leak" | "needs_proof";
  field: "title" | "body";
  /** Blocks the ad from running as written. */
  blocking: boolean;
  message: string;
};

export type CheckedAdCopy = {
  title: string;
  body: string;
  titleChars: number;
  bodyChars: number;
  titleStatus: "ok" | "over" | "under";
  bodyStatus: "ok" | "over" | "under";
  issues: CopyIssue[];
  /** False when any blocking issue exists. */
  runnable: boolean;
};

/**
 * A count Qwick itself appended, leaking into the value it was describing.
 * Stripped rather than silently accepted, so the real length is checked.
 */
const ANNOTATION = /\s*\((\d+)\s*chars?\)\s*$/i;

/**
 * Claims that need a source before they can run.
 *
 * Deliberately broad and deliberately non-blocking-by-default only where the
 * claim is vague: a specific number or a guarantee is a factual assertion the
 * advertiser must be able to evidence, and Master Instructions §7.1 requires
 * every price, award, rating and review-count claim to be verified.
 */
const CLAIM_PATTERNS: { pattern: RegExp; what: string; blocking: boolean }[] = [
  {
    pattern: /\b\d[\d,.]*\s*\+?\s*(customers|users|reviews|sold|people|orders)\b/i,
    what: "a customer or review count",
    blocking: true,
  },
  { pattern: /\b\d+(\.\d+)?\s*%/, what: "a percentage or discount", blocking: true },
  { pattern: /\bguarantee(d|s)?\b/i, what: "a guarantee", blocking: true },
  {
    pattern: /\b(no\.?\s*1|#1|number one|best|world'?s leading|most (popular|trusted))\b/i,
    what: "a superlative or ranking",
    blocking: true,
  },
  {
    pattern: /\b(clinically|dermatologist|doctor)[- ]?(proven|tested|recommended|approved)\b/i,
    what: "a clinical or professional endorsement",
    blocking: true,
  },
  {
    pattern: /\b(award[- ]winning|certified|patented)\b/i,
    what: "an award, certification or patent",
    blocking: true,
  },
  {
    pattern: /\b(free shipping|next[- ]day|same[- ]day|overnight)\b/i,
    what: "a shipping promise",
    blocking: true,
  },
];

function claimIssues(field: "title" | "body", value: string): CopyIssue[] {
  const out: CopyIssue[] = [];
  for (const c of CLAIM_PATTERNS) {
    const m = value.match(c.pattern);
    if (!m) continue;
    out.push({
      kind: "needs_proof",
      field,
      blocking: c.blocking,
      message: `"${m[0].trim()}" is ${c.what}. It cannot run until you can point at where the number or claim comes from — Qwick did not verify it and will not vouch for it.`,
    });
  }
  return out;
}

export function checkAdCopy(rawTitle: string, rawBody: string): CheckedAdCopy {
  const issues: CopyIssue[] = [];

  const titleLeak = ANNOTATION.exec(rawTitle);
  const bodyLeak = ANNOTATION.exec(rawBody);
  const title = rawTitle.replace(ANNOTATION, "").trim();
  const body = rawBody.replace(ANNOTATION, "").trim();

  for (const [field, leak] of [
    ["title", titleLeak],
    ["body", bodyLeak],
  ] as const) {
    if (leak) {
      issues.push({
        kind: "annotation_leak",
        field,
        blocking: true,
        message: `The ${field} ends with "${leak[0].trim()}" — a character count that belongs beside the copy, not inside it. Left in, those words would appear in the live ad and the real length would be wrong by ${leak[0].trim().length} characters.`,
      });
    }
  }

  const titleChars = [...title].length;
  const bodyChars = [...body].length;

  const tv = checkLength("title", title, AD_TITLE_LENGTH.value);
  const bv = checkLength("body", body, AD_BODY_LENGTH.value);

  if (tv) {
    issues.push({
      kind: titleChars > AD_TITLE_LENGTH.value.max ? "too_long" : "too_short",
      field: "title",
      blocking: true,
      message: `Title is ${titleChars} characters. The platform allows ${AD_TITLE_LENGTH.value.min}–${AD_TITLE_LENGTH.value.max}, so this ad cannot run as written.`,
    });
  }
  if (bv) {
    issues.push({
      kind: bodyChars > AD_BODY_LENGTH.value.max ? "too_long" : "too_short",
      field: "body",
      blocking: true,
      message: `Body is ${bodyChars} characters against a limit of ${AD_BODY_LENGTH.value.max}. Trim ${Math.max(0, bodyChars - AD_BODY_LENGTH.value.max)} characters.`,
    });
  }

  issues.push(...claimIssues("title", title), ...claimIssues("body", body));

  return {
    title,
    body,
    titleChars,
    bodyChars,
    titleStatus: tv ? (titleChars > AD_TITLE_LENGTH.value.max ? "over" : "under") : "ok",
    bodyStatus: bv ? (bodyChars > AD_BODY_LENGTH.value.max ? "over" : "under") : "ok",
    issues,
    runnable: !issues.some((i) => i.blocking),
  };
}
