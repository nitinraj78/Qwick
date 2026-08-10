#!/usr/bin/env python3
"""
Browser evidence for the results-import screen.

Every previous UI slice shipped on a typecheck. This one is exercised: a real
Chromium loads the component, uploads three real Ads Manager export shapes, and
asserts what the user actually sees — including the refusals, which are the
part most likely to be quietly dropped in a refactor.

Run:
    npx vite --config tests/e2e/harness/vite.config.ts --port 5199 --strictPort &
    python3 tests/e2e/results-import.py

--strictPort is not optional. A dev server left running on a vacated port will
happily answer, and you will test the wrong build. That has already happened
once in this project.
"""

import json
import os
import sys
import tempfile

from playwright.sync_api import sync_playwright

import utils.transport
import utils.session
URL = os.environ.get("HARNESS_URL", "http://localhost:5199/")

TINY = (
    "date,campaign_id,ad_group_id,adgroup_name,impressions,clicks,spend,conversions\r\n"
    "2026-08-01,c_1,ag_1,Awareness|KP on arms,900,12,48.00,0\r\n"
)

CUMULATIVE = (
    "campaign_id,ad_group_id,adgroup_name,impressions,clicks,spend,conversions\r\n"
    "c_1,ag_1,Awareness|Rough skin,10000,200,800.00,0\r\n"
    "c_1,ag_2,Consideration|Compare,10000,180,700.00,4\r\n"
    "c_1,ag_3,Decision|Buy,10000,10,40.00,0\r\n"
)

NO_CONVERSION_COLUMN = (
    "campaign_id,ad_group_id,adgroup_name,impressions,clicks,spend\r\n"
    "c_1,ag_1,Awareness|Rough skin,10000,200,800.00\r\n"
)

# The owner's real campaign export, byte for byte.
REAL_CAMPAIGN = (
    "campaign_id,campaign_name,campaign_status,impressions,clicks,conversions,spend,ctr,cpc,cpm,"
    "budget_amount,budget_type,start_time,end_time,created_at\r\n"
    '"cmpn_6a69472b9e3c8195bd10d58055f170d1","Campaign 1 Test","paused","5703","58","0","210.86",'
    '"0.0102","3.64","36.97","50.00","daily","2026-07-29T00:14:11Z","","2026-07-29T00:19:55Z"\r\n'
)

FOR_EDIT = (
    "ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints\r\n"
    'ag_1,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Awareness | KP on arms,4.00,'
    '"bumps on the back of my arms"\r\n'
    'ag_2,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Research | How to treat KP,4.00,'
    '"how do i smooth rough arms"\r\n'
    'ag_3,cmpn_6a69472b9e3c8195bd10d58055f170d1,Campaign 1 Test,Decision | Where to buy,4.00,'
    '"where can I buy a keratosis mitt"\r\n'
)

results = []


def check(name, ok, detail=""):
    results.append({"check": name, "pass": bool(ok), "detail": detail})


def upload(page, body, filename):
    path = os.path.join(tempfile.mkdtemp(), filename)
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(body)
    page.set_input_files('input[type="file"]', path)
    page.wait_for_timeout(400)
    return path


def text(page):
    # inner_text is CSS-transformed: labels styled uppercase come back
    # uppercase regardless of the source. Compare case-insensitively.
    return page.inner_text("body").lower()


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path="/opt/pw-browsers/chromium")
        page = browser.new_page(viewport={"width": 1280, "height": 1400})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL, wait_until="networkidle")

        check("component mounts", "did it work" in text(page))
        check("empty state names all three export kinds",
              all(k in text(page) for k in ["cumulative values", "daily values", "export for edit"]))

        # --- 12 clicks: the product's most important refusal.
        upload(page, TINY, "daily.csv")
        t = text(page)
        check("detects a daily export", "daily values" in t)
        check("detects ad-group granularity", "ad group level" in t)
        check("says an ad-group file cannot name a hint", "context hint" in t and "cannot" in t)
        check("refuses to judge 12 clicks", "not enough data" in t)
        check("tells the user to change nothing", "change nothing" in t)
        check("still reports cost per click", "cost per click" in t and "4.00" in t)
        check("withholds the conversion rate", "not measured" in t)

        # --- economics turn a cost into a verdict.
        page.get_by_label("Avg order value").fill("20")
        page.get_by_label("Gross margin %").fill("40")
        page.get_by_label("Site conv. rate %").fill("3")
        page.wait_for_timeout(300)
        t = text(page)
        check("catches a click costing more than it is worth", "0.24" in t)
        check("refuses to fix it with a bid", "do not raise the bid" in t)

        # --- a cumulative snapshot is not daily facts.
        upload(page, CUMULATIVE, "cumulative.csv")
        t = text(page)
        check("detects a cumulative export", "cumulative values" in t)
        check("warns a snapshot is not daily facts", "double-count" in t)
        check("compares inside the account, not to a benchmark",
              "inside your account" in t and "no published benchmark" in t)
        check("every recommendation carries a rollback", "rollback" in t)
        check("says Qwick will not apply the change", "will not apply" in t)

        # --- the same file twice must not be counted twice.
        upload(page, CUMULATIVE, "cumulative-again.csv")
        check("blocks a duplicate import", "double-count every row" in text(page))

        # --- no conversion column means unmeasured, not zero.
        upload(page, NO_CONVERSION_COLUMN, "noconv.csv")
        t = text(page)
        check("distinguishes unmeasured from zero conversions",
              "no conversion column" in t or "not measured" in t)
        check("blocks on missing measurement", "stops everything else" in t)

        # --- the owner's own campaign, and the file it can hand back.
        upload(page, REAL_CAMPAIGN, "campaigns.csv")
        page.get_by_label("Avg order value").fill("20")
        page.get_by_label("Gross margin %").fill("40")
        page.get_by_label("Site conv. rate %").fill("3")
        page.wait_for_timeout(400)
        t = text(page)
        check("reads campaign_status, not just status", "not_serving" not in t)
        check("refuses to blame the page for 0 of 58", "not yet evidence of anything" in t)
        check("quotes the expected order count", "1.7 orders" in t)
        check("offers the change list", "download the change list" in t)
        check("explains why a report cannot be uploaded back",
              "calculated by the platform" in t)
        check("asks for the export-for-edit file", "choose your export for edit" in t)

        # dropping the for-edit file produces a real diff and a download
        page.set_input_files('input[aria-label="Export for edit"]',
                             (lambda p: (open(p, "w", newline="").write(FOR_EDIT), p)[1])(
                                 os.path.join(tempfile.mkdtemp(), "for-edit.csv")))
        page.wait_for_timeout(400)
        t = text(page)
        check("offers a deployment pack, not just a change list",
              "download deployment pack v1" in t)
        check("does not claim there are no ad groups to write",
              "no ad groups to write" not in t)
        check("says the pack carries the measurement setup",
              "measurement setup to install first" in t)
        check("shows a before/after diff", "4.00" in t)
        check("offers a versioned upload file", "ad-groups-v1.csv" in t)
        # The funnel actually reaches the file: awareness 0.12, research 0.18,
        # buying intent 0.36 -- three different bids, not one flat number.
        check("bids awareness lowest", "0.12" in t)
        check("bids research in the middle", "0.18" in t)
        check("bids buying intent highest", "0.36" in t)
        check("labels the stage weighting an assumption", "declared assumption" in t)
        check("proposes a budget split across the funnel",
              "where the budget should sit" in t)
        check("designs a one-variable experiment", "test one thing at a time" in t
              and "stop rule" in t)

        check("no console errors", not errors, "; ".join(errors[:3]))
        browser.close()

    print(json.dumps(results, indent=2))
    failed = [r for r in results if not r["pass"]]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    for r in failed:
        print(f"FAIL: {r['check']} {r['detail']}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
