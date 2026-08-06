"""Cross-check the running Qwick app.

Two jobs:
  1. Regression: does the app still behave identically after the MVP1 commits?
     Run against `main` and the branch, then diff the JSON.
  2. Audit verification: several claims in QWICK_IMPLEMENTATION_AUDIT.md were
     made by reading source. Confirm them against the rendered DOM.

Usage: python3 checks.py <base_url> <label> <out.json>
"""

import json
import re
import sys
import urllib.request

from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
LABEL = sys.argv[2]
OUT = sys.argv[3]

results = {"label": LABEL, "checks": {}, "console_errors": [], "page_errors": []}


def record(name, value):
    results["checks"][name] = value
    print(f"  {name}: {value!r}")


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page()
    page.on("console", lambda m: results["console_errors"].append(m.text)
            if m.type == "error" else None)
    page.on("pageerror", lambda e: results["page_errors"].append(str(e)))

    # ---------- Landing page ----------
    resp = page.goto(f"{BASE}/", wait_until="networkidle")
    record("landing_status", resp.status if resp else None)
    record("landing_title", page.title())

    body = page.inner_text("body")
    html = page.content()

    record("hero_present",
           "We tell you how you perform inside AI conversations." in body)

    # Audit claim: the landing Zero Click Score is hard-coded, not data.
    # The page has never been given a URL, so any score on it is static copy.
    record("hardcoded_score_72", bool(re.search(r"\b72\b\s*/\s*100", body.replace("\n", " "))
                                      or "72" in page.inner_text("main")))
    # These labels use `label-mono`, which applies text-transform: uppercase,
    # and inner_text returns the *rendered* casing — compare case-insensitively.
    sub_metrics = ["AI Visibility", "Conversation Coverage", "Competitor Share",
                   "Brand Recall", "Authority"]
    lowered = body.lower()
    record("hardcoded_submetrics_all_present",
           all(m.lower() in lowered for m in sub_metrics))
    record("hardcoded_submetric_values",
           all(v in body for v in ["24%", "61%", "18%", "42%", "55%"]))

    # Audit claim: three hard-coded context hints with star ratings.
    record("hardcoded_hint_founders",
           "Founders trying to raise their first round" in body)
    record("star_glyphs_present", "★" in body)

    # Audit claim: ten agents advertised.
    agent_labels = re.findall(r"Agent\s+\d{2}", body)
    record("agent_cards_count", len(agent_labels))

    record("landing_inputs", page.locator("#url-input").count())
    record("analyze_buttons", page.get_by_role("button", name=re.compile("Analyze")).count())

    page.screenshot(path=f"/tmp/{LABEL}-landing.png", full_page=True)

    # ---------- Navigation from landing ----------
    page.fill("#url-input", "example.com")
    page.get_by_role("button", name="Analyze").first.click()
    page.wait_for_load_state("networkidle")
    record("navigates_to_report", "/report" in page.url)
    record("report_url_carries_query", "url=example.com" in page.url)

    # ---------- Report page: progress UI (from SSR HTML) ----------
    # The pipeline starts in a client effect, so the server-rendered HTML is
    # the progress state. Reading it over plain HTTP verifies the checklist
    # deterministically, with no race against the client taking over.
    ssr = urllib.request.urlopen(f"{BASE}/report?url=example.com", timeout=30).read().decode()

    # Audit claim: a ten-row agent checklist is rendered even though the
    # pipeline has five stages.
    checklist = re.findall(r"(Business Intelligence|Conversation Intelligence|"
                           r"Competitor Discovery|Customer Intent Intelligence|"
                           r"Zero Click Score|Opportunity Engine|AI Ads Readiness|"
                           r"Customer Journey|ROI Engine|AI Ads Simulator)", ssr)
    record("progress_checklist_rows", len(set(checklist)))
    record("progress_claims_ten_agents", "Ten agents are reading the market" in ssr)

    # ---------- Report page: error state ----------
    # With no Supabase/Gemini credentials the first server function must fail
    # into a visible error state rather than a blank page or a hang.
    page.goto(f"{BASE}/report?url=example.com", wait_until="networkidle")
    page.wait_for_timeout(6000)
    report_body = page.inner_text("body")
    record("error_state_shown", "Analysis failed" in report_body)
    record("error_offers_retry",
           page.get_by_role("button", name=re.compile("Try again")).count() > 0)
    page.screenshot(path=f"/tmp/{LABEL}-report.png", full_page=True)

    # ---------- Report page with no URL ----------
    page.goto(f"{BASE}/report", wait_until="networkidle")
    record("empty_report_prompts_for_url",
           "Add a website URL above to run the analysis." in page.inner_text("body"))

    # ---------- 404 ----------
    resp = page.goto(f"{BASE}/definitely-not-a-route", wait_until="networkidle")
    record("notfound_status", resp.status if resp else None)
    record("notfound_renders", "Page not found" in page.inner_text("body"))

    # ---------- Shared report route ----------
    resp = page.goto(f"{BASE}/r/does-not-exist", wait_until="networkidle")
    record("shared_report_status", resp.status if resp else None)
    shared_body = page.inner_text("body")
    record("shared_report_handles_missing",
           "Report not found" in shared_body or "Report unavailable" in shared_body)

    browser.close()

results["console_errors"] = sorted(set(results["console_errors"]))[:10]
results["page_errors"] = sorted(set(results["page_errors"]))[:10]

with open(OUT, "w") as f:
    json.dump(results, f, indent=2, sort_keys=True)
print(f"\nwrote {OUT}")
