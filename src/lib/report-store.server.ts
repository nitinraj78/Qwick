import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import type { Report } from "./report-types";
import { normalizeStoredReport } from "./report/normalize";

const FRESH_FOR_MS = 7 * 24 * 60 * 60 * 1000;

export function normalizeUrlKey(raw: string) {
  const trimmed = raw.trim();
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const u = new URL(withProtocol);
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const path = u.pathname.replace(/\/+$/, "");
  return `${host}${path}`;
}

function randomSuffix() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function makeSlug(url: string) {
  const base = normalizeUrlKey(url)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${base || "report"}-${randomSuffix()}`;
}

export async function saveReport(report: Report): Promise<{ slug: string }> {
  const slug = makeSlug(report.url);
  const { error } = await supabaseAdmin.from("reports").insert({
    slug,
    url: report.url,
    normalized_url: normalizeUrlKey(report.url),
    company_name: report.business.companyName,
    // null when no signal had a measurement behind it. Storing 0 would
    // read as a measured zero.
    score: report.score.total === null ? null : Math.round(report.score.total),
    report: report as unknown as Json,
  });
  if (error) throw new Error(error.message);
  return { slug };
}

export async function getReportBySlug(
  slug: string,
): Promise<{ slug: string; report: Report; createdAt: string } | null> {
  const { data, error } = await supabaseAdmin
    .from("reports")
    .select("slug, report, created_at")
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    slug: data.slug,
    report: normalizeStoredReport(data.report),
    createdAt: data.created_at,
  };
}

export async function findFreshReport(
  rawUrl: string,
): Promise<{ slug: string; report: Report; createdAt: string } | null> {
  let key: string;
  try {
    key = normalizeUrlKey(rawUrl);
  } catch {
    return null;
  }
  const since = new Date(Date.now() - FRESH_FOR_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("reports")
    .select("slug, report, created_at")
    .eq("normalized_url", key)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    slug: data.slug,
    report: normalizeStoredReport(data.report),
    createdAt: data.created_at,
  };
}
