import json, os, sys, tempfile
from playwright.sync_api import sync_playwright

ORDERS = (
    "Name,Created at,Currency,Total,Refunded Amount,qk_campaign_id,qk_ad_group_id,qk_ad_id,oppref\r\n"
    "#1001,2026-08-01,USD,49.90,0.00,cmpn_1,ag_decision,ad_1,opp_aaa\r\n"
    "#1002,2026-08-01,USD,24.95,24.95,cmpn_1,ag_decision,ad_1,opp_bbb\r\n"
    "#1003,2026-08-02,USD,19.99,0.00,cmpn_1,ag_awareness,ad_2,opp_ccc\r\n"
    "#1004,2026-08-02,USD,74.85,0.00,,,,\r\n"
)
NO_IDS = "Name,Currency,Total\r\n#1,USD,10.00\r\n"

res = []
def check(n, ok, d=""): res.append({"check": n, "pass": bool(ok), "detail": d})

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/opt/pw-browsers/chromium")
    pg = b.new_page(viewport={"width": 1280, "height": 1400})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto("http://localhost:5199/?c=attribution", wait_until="networkidle")
    t = lambda: pg.inner_text("body").lower()

    check("mounts", "connect spend to actual sales" in t())
    check("says why it matters", "everything else on this page is an assumption" in t())
    check("ships a placeholder warning with no pixel id", "records nothing" in t())
    check("shows the pixel snippet", "bzrcdn.openai.com/sdk/oaiq.min.js" in t())
    check("shows the standard purchase event", "order_created" in t())
    check("shows the url template with oppref", "{oppref}" in t())
    check("refuses to state an attribution window", "would be invented" in t())

    pg.get_by_label("Pixel ID").fill("px_dermasuri_001")
    pg.get_by_label("Landing URL").fill("https://dermasuri.com/products/mitt")
    pg.wait_for_timeout(300)
    body = t()
    check("substitutes the real pixel id", "px_dermasuri_001" in body and "<your-pixel-id>" not in body)
    check("builds the full destination url", "dermasuri.com/products/mitt?qk_campaign_id=" in body)

    # server step is collapsed (not blocking) -- open it
    pg.get_by_text("Send the same order server-side", exact=False).click()
    pg.wait_for_timeout(300)
    body = t()
    check("reads the api key from env, never inline", "process.env.openai_ads_api_key" in body)
    check("hashes the email", "email_sha256: sha256(order.email)" in body)
    check("posts to the documented endpoint", "bzr.openai.com/v1/events?pid=px_dermasuri_001" in body)

    # GTM is the default: tag, trigger, data layer, publish.
    check("defaults to google tag manager", "google tag manager" in body)
    check("names the tag type and trigger", "custom html" in body and "all pages" in body)
    check("reads values from data layer variables", "{{dlv - order total}}" in body)
    check("adds the publish step", "publish the container" in body)
    check("calls unpublished the commonest gtm mistake", "left unpublished" in body)
    check("verifies through gtm preview", "gtm preview" in body)

    # switching to theme code changes the instructions, not the intent
    pg.get_by_label("Install via").select_option("theme_code")
    pg.wait_for_timeout(300)
    body = t()
    check("theme code path tells shopify where to paste", "theme.liquid" in body)
    pg.get_by_label("Shop platform").select_option("woocommerce")
    pg.wait_for_timeout(300)
    body = t()
    check("adapts to woocommerce", "woocommerce_thankyou" in body and "theme.liquid" not in body)
    pg.get_by_label("Install via").select_option("gtm")
    pg.wait_for_timeout(300)

    def upload(csv, name):
        p = os.path.join(tempfile.mkdtemp(), name)
        open(p, "w", newline="").write(csv)
        pg.set_input_files('input[aria-label="Orders export"]', p)
        pg.wait_for_timeout(400)

    upload(NO_IDS, "plain.csv")
    body = t()
    check("says the export is not set up yet", "no ad identifier column" in body)
    check("does not claim ads produced nothing", "would invent attribution" in body)

    upload(ORDERS, "orders.csv")
    body = t()
    check("attributes revenue per ad group", "ag_decision" in body and "74.85" in body)
    check("nets refunds out", "49.90" in body and "24.95" in body)
    check("keeps unattributed orders separate", "carry no ad identifier" in body)
    check("reconciles platform against shop", "does the platform agree" in body)
    check("diagnoses double counting", "counted twice" in body or "look better than it is" in body)
    check("diagnoses blocked tracking", "doing better than the platform" in body)
    check("never sums the two sources", "never added together" in body)
    check("no console errors", not errs, "; ".join(errs[:3]))
    b.close()

print(json.dumps(res, indent=1))
bad = [r for r in res if not r["pass"]]
print(f"\n{len(res)-len(bad)}/{len(res)} passed")
for r in bad: print("FAIL:", r["check"], r["detail"])
sys.exit(1 if bad else 0)
