# Qwick Implementation Audit

**Repository:** `nitinraj78/Qwick` (branch `main`, HEAD `f6966e5`)
**Audited:** 6 August 2026
**Method:** full read of every tracked source file (8,105 LOC across 56 `.tsx` / 19 `.ts` / 1 `.sql`), clean `npm ci`, `tsc --noEmit`, `eslint`, and a production `vite build`; plus first-hand review of 23 ChatGPT Ads Manager screenshots, the supplied ad-group CSV template, the 48-slide B2C playbook, and the current `developers.openai.com/ads` reference documentation.

**Browser cross-check.** The claims in §4 about static and mocked content were originally made by reading source. They have since been confirmed against the running application with Playwright (`tests/e2e/audit-crosscheck.py`, 22 assertions). Where a claim below is browser-verified it is marked **[browser]**. The same script run against `main` and against the MVP1 branch produced **identical results on all 22 checks with zero page errors on both**, which is the evidence for "no existing behaviour changed".

Every claim below is labelled:

- **[fact]** — read directly from the repository, a screenshot, or official OpenAI documentation.
- **[inference]** — my reading of the evidence; not directly stated.
- **[missing]** — required by the Master Instructions and absent, with no evidence either way.

---

## 1. Current stack and architecture

**[fact]** The application is a Lovable-generated TanStack Start project (`.lovable/project.json` → template `tanstack_start_ts_current`; `AGENTS.md` warns against rewriting published history because commits sync back into the Lovable editor).

| Layer | Technology |
| --- | --- |
| Framework | TanStack Start 1.168 on TanStack Router 1.170, file-based routing |
| UI | React 19.2, Tailwind CSS 4.2, shadcn/ui (new-york), Radix primitives, lucide icons |
| Build | Vite 8.1 via `@lovable.dev/vite-tanstack-config`, Nitro 3 beta, Cloudflare Workers target |
| Data | Supabase (`supabase-js` 2.112), project ref `zomwoegjtsxhzpynjbun` |
| AI | Vercel AI SDK 7 (`ai`, `@ai-sdk/openai-compatible`) pointed at **Gemini** via its OpenAI-compatible endpoint |
| Validation | Zod 3.24 |
| Server RPC | `createServerFn` from `@tanstack/react-start` |

**[fact]** `src/server.ts` wraps the Start server entry to normalise a specific h3 failure mode: h3 swallows in-handler throws into a JSON 500 with body `{"unhandled":true,"message":"HTTPError"}`, which `try/catch` never catches. The wrapper detects that body shape and renders a real HTML error page. This is careful, non-obvious work and must be preserved.

**[fact]** `src/start.ts` re-adds `createCsrfMiddleware` explicitly — defining `start.ts` opts out of Start's automatic CSRF install, and the file documents that. It also registers `attachSupabaseAuth` as global function middleware.

**[fact]** Build is green: `tsc --noEmit` exits 0; `npm run build` succeeds and emits a Nitro/Cloudflare worker bundle.
**[fact]** `npm run lint` reports **354 errors, 7 warnings**, all `prettier/prettier` formatting, overwhelmingly in the Lovable-generated `src/integrations/supabase/*` files. Zero are correctness rules.

---

## 2. Existing pages, routes and workflows

**[fact]** Four routes exist, all public and unauthenticated:

| Route | File | Purpose |
| --- | --- | --- |
| `/` | `routes/index.tsx` | Landing page. URL input → navigates to `/report`. |
| `/report?url=&refresh=` | `routes/report.tsx` | Runs the staged pipeline, renders progress then the report. |
| `/r/$slug` | `routes/r.$slug.tsx` | Server-loaded shared/permalinked report with OG meta. |
| `__root` | `routes/__root.tsx` | Shell, 404 and error boundaries, font/CSS links. |

**[fact]** The single end-to-end workflow is: paste URL → cache lookup → Stage 1 (business + competitors + 8 probe queries) → Stage 2 (live probes) → Stages 3–5 in parallel (conversations, growth, ads) → persist → shareable slug.

---

## 3. What currently works

These are real, functioning features and none of them should be broken.

1. **[fact] Staged, progressively-rendered analysis.** `useStagedReport` runs five server functions in sequence/parallel, patching a `PartialReport` so the page paints as each agent lands. It carries a `runId` guard so a URL change abandons the stale run.
2. **[fact] Genuine measurement, not model self-report.** `stageProbe` sends 8 neutral, brand-free category questions to the model with no brand context, then string-matches the answer for brand tokens (company name, domain, domain root) and each competitor name. `measuredMentionRate` is computed from answers that actually returned text. Downstream prompts receive this as an `evidenceBlock` labelled "ground truth — do not contradict it", and `stageGrowth` is instructed to keep `aiVisibility` within 10 points of it. **This is the one genuine evidence-lineage mechanism already in the codebase** and it is the right pattern to generalise.
3. **[fact] Report caching and sharing.** `findFreshReport` returns a stored report for a normalised URL within 7 days; `saveReport` mints a slug; `/r/$slug` renders it server-side with per-report OG tags.
4. **[fact] Rate-limit-aware model queue.** All model calls funnel through `serialize()`, a global one-at-a-time queue with a configurable `MODEL_MIN_INTERVAL_MS` (default 6,500 ms) — written because a full report is ~11 calls and the free Gemini tier meters per minute.
5. **[fact] Unusually good AI failure diagnosis.** `findApiError` walks `cause`/`lastError`/`errors` (RetryError hides the real failure outside the cause chain); `structuredOnce` distinguishes transport failure from a 200 that produced no content, logs finish reason and reasoning-token usage, and salvages a schema miss by regex-extracting the first `{...}` and re-parsing.
6. **[fact] Interactive ad simulator.** `AdSimulator` lets a user type any prompt, get a simulated sponsored card with six 0–100 scores, and generate an "optimized variation" that is scored against the original with a delta.
7. **[fact] Coherent design system.** `src/styles.css` defines a complete semantic OKLCH token set — dark terminal surface, electric-lime `--primary`, amber `--accent` — plus `panel`, `label-mono`, `grid-backdrop`, `glow-orb`, `scanline` utilities and a Space Grotesk / DM Sans / JetBrains Mono type stack. `primitives.tsx` supplies `Panel`, `Meter`, `Stars`, `Chip`, `Field`. **This is the visual language to preserve and extend.**

---

## 4. What is static, mocked, incomplete or broken

**[fact] [browser] Hard-coded marketing numbers on the landing page.** `routes/index.tsx` renders a fixed "72/100" Zero Click Score and fixed sub-metrics (24/61/18/42/55), plus three hard-coded context hints with star ratings. Confirmed in the DOM on a page that has never been given a URL, so nothing on it can be data. Ten agent cards render (`Agent 01`–`Agent 10`).

**[fact] [browser] The "ten agents" progress UI is theatre.** `PHASE_STEP` in `routes/report.tsx` maps four pipeline phases onto a ten-row checklist (`cache:0, business:0, probe:1, agents:3`). Rows 4–10 never light up independently; there are five server stages, not ten agents. The server-rendered `/report` HTML contains all ten checklist rows and the heading "Ten agents are reading the market".

**[fact] [browser] Hero copy overstates the pipeline.** The landing page states the product "asks hundreds of buyer questions to AI assistants". The code sends **eight** live probes and asks the model to assert twelve conversations.

**[fact] [browser] Failure handling is sound.** With no Supabase or model credentials, `/report?url=…` fails into a visible "Analysis failed" panel with a working "Try again" button rather than a blank page or a hang; `/report` with no URL prompts for one; an unknown route renders the 404. No uncaught page errors occur on any route.

**[fact] [browser] `/r/$slug` returns HTTP 500, not 404, when Supabase is unconfigured.** The error boundary renders "Report unavailable" correctly, but the status code reports an infrastructure failure as a page failure, and the Supabase configuration error — including the missing variable names — is logged to the **browser** console because `client.ts` is client-side. No secret is exposed, but the surface should be quieter.

**[fact] Fabricated quantities are structurally required by the schemas.** `BASE_SYSTEM` ends with **"Never leave arrays empty."** Combined with the Zod schemas, the model is compelled to invent:
- `Competitor.aiVisibility` — a 0–100 "how often an AI names them" score with no measurement behind it.
- `IntentCluster.share` — percentages instructed to "sum to about 100".
- `RoiEstimate.potentialSearchesPerMonth`, `estimatedTrafficPerMonth`, `estimatedRevenueOpportunity` — invented volume and revenue.
- `AdScores` (six 0–100 scores) and `ZeroClickScore.authority` / `brandRecall` / `competitorShare` — no evidence path.
- `CompetitorAd.headline` / `cta` — invented competitor creative attributed to named real companies.

This directly violates Master Instructions §5.2 ("Never invent … review counts, ratings, … competitor claims") and §14 ("Never promise … clicks, conversions, or ROI"). **This is the single largest product-contract breach in the codebase.**

**[fact] No evidence lineage.** Nothing is labelled `fact` / `inference` / `recommendation` / `user_decision` / `missing_information`. `LiveProbe` is the only sourced object and it is not modelled as evidence.

**[fact] No campaign objects at all.** There is no Account, Campaign, Ad Group, or Ad entity anywhere in the codebase. `ContextHint` exists only as `{hint, audience, strength}` — a display string with a star rating, not an ad-group-level array attached to a campaign object.

**[fact] No CSV import or export of any kind.** No CSV parser, no serialiser, no download handler. `git grep -i csv` over `src/` returns nothing.

**[fact] No approvals, no versioning, no state machine.** No project state, no approval gates, no staleness propagation, no immutable versions, no diffs, no rollback.

**[fact] No results ingestion, diagnostics, or recommendations.** Nothing post-launch exists.

**[fact] Auth is scaffolding only.** `attachSupabaseAuth` attaches a bearer token when a session exists and `requireSupabaseAuth` can validate one, but **no route or server function uses `requireSupabaseAuth`**, there is no sign-in UI, and no table has an owner column. Every server function is effectively anonymous.

**[fact] `persistReport` accepts `z.object({ report: z.any() })`.** Any caller can write an arbitrary JSON blob into the `reports` table through the service-role client. **[inference]** This is an unauthenticated write path to the database and should be treated as a security defect, not just a validation gap.

**[fact] The saved report is cast, not validated.** `useStagedReport` does `const complete = merged as Report` after `Promise.all` — if any downstream stage failed to populate its keys the cast still succeeds and a structurally incomplete report is persisted.

**[fact] `getSharedReport` is a `GET` server function reading via `supabaseAdmin` (service role), bypassing RLS.** It happens to be safe today only because the RLS policy is "publicly readable".

**[fact] Model vendor scrubbing is cosmetic.** `scrub()` regex-replaces `gemini|google` with `model` in error strings only.

**[fact] Prompt asks for 8 probe queries but the runtime caps arrays at ≤10 and slices to 8** — consistent, but the "hundreds of questions" claim in the README and landing copy is **[fact]** not what the code does (8 live probes, 12 model-asserted conversations).

---

## 5. Current database schema and missing entities

**[fact]** The entire schema is one table, created in `supabase/migrations/20260804112447_*.sql`:

```
public.reports(
  id uuid pk default gen_random_uuid(),
  slug text not null unique,
  url text not null,
  normalized_url text not null,
  company_name text,
  score integer,
  report jsonb not null,
  created_at timestamptz not null default now()
)
index reports_normalized_url_created_at_idx (normalized_url, created_at desc)
RLS enabled; policy "Saved reports are publicly readable" → SELECT to anon, authenticated USING (true)
GRANT SELECT to anon, authenticated; GRANT ALL to service_role
```

**[fact]** The whole report is an opaque `jsonb` blob. Nothing inside it is queryable, joinable, versionable, or approvable.

**[missing]** Against the Master Instructions §13 canonical entity list, **34 of 35 entities do not exist**. Only a loose analogue of `source_snapshots` exists (the `siteDigest` string inside the blob).

Missing, grouped by the slice that needs them:

- *Tenancy & lifecycle:* `organizations`, `projects`, `ad_accounts`, `campaign_versions`, `approvals`, `change_events`
- *Evidence:* `source_artifacts`, `source_snapshots`, `evidence_items`, `policy_rulesets`, `policy_findings`
- *Catalogue:* `products`, `product_variants`, `landing_destinations`
- *Intelligence:* `customer_questions`, `opportunity_clusters`, `context_hints`
- *Measurement:* `conversion_sources`, `conversion_events`
- *Readiness:* `readiness_checks`, `recommendations`
- *Campaign:* `campaigns`, `ad_groups`, `ads`, `creative_assets`, `external_entity_mappings`
- *Export:* `export_bundles`, `export_rows`
- *Learning:* `performance_imports`, `performance_snapshots`, `performance_daily_facts`, `diagnoses`, `experiments`, `change_proposals`

**[fact]** No money is stored anywhere. No currency, no micros, no timezone context.

---

## 6. Current AI/research pipeline and prompts

**[fact]** One model, one alias: `MODEL = "gemini-flash-latest"` (deliberately floating so a retired version cannot 404 the app), `reasoningEffort: "low"` because the large schemas otherwise consume the whole response on reasoning.

**[fact]** Two system prompts:
- `BASE_SYSTEM` — "customer-intelligence engine that measures how a business performs inside AI assistant conversations… Every field must be grounded in the supplied website content and your knowledge of the market. **Never leave arrays empty.**"
- `AD_SYSTEM` — "qwick.ai's AI-Ads Simulator… The question is the targeting signal… You grade honestly and are willing to give low scores."

**[fact]** Site ingestion is a single `fetch` with a 20 s timeout, regex tag-stripping, truncated to 14,000 chars (2,500 kept as `siteDigest`). No sitemap, no PDP crawl, no FAQ discovery, no robots.txt handling, no structured data extraction, no retrieval date recorded.

**[fact]** Five prompt stages map to the ten advertised agents as: Stage 1 → Agents 1+3, Stage 2 → live probes, Stage 3 → Agents 2/4/8, Stage 4 → Agents 5/6/7/9, Stage 5 → Agent 10.

**[fact]** Prompt-level grounding does exist and is good where present: `evidenceBlock()` injects measured outcomes as "ground truth — do not contradict it", `mentionRate` is force-set to the measured value, and `aiVisibility` is constrained to ±10 of it.

**[missing]** No PII redaction path — required by §5.1 before any first-party customer data (reviews, tickets, chat logs) can be ingested. Today no such data can be uploaded at all, so nothing leaks; the gap becomes live the moment uploads are added.

**[missing]** No policy ruleset, no claim verification, no category classification.

---

## 7. Current CSV import/export implementation

**[fact] None exists.** There is no CSV code in the repository.

**[fact] The supplied template is header-only** — 72 bytes, one line, no data rows:

```
ad_group_id,campaign_id,campaign_name,adgroup_name,max_bid,context_hints
```

**[fact] What the screenshots prove about the export side.** With a campaign and ad group selected, the **Export** menu on the Ad groups tab offers exactly three options: **Export cumulative values**, **Export daily values**, **Export for edit**. This is direct confirmation that the three import adapters the Master Instructions require (§11.1) correspond to real, user-reachable exports.

**[fact] What is *not* proven — the `context_hints` serialisation.** This is the critical open question and the evidence is genuinely contradictory:

- In the Advertiser API, `context_hints` is a **JSON `string[]`** (documented example: `["shoes", "spring fashion"]`).
- In one Ads Manager screenshot the field is a textarea containing a single **comma-separated** line: *"Body exfoliation, removing dead skin, smooth skin routines, dry skin, flaky skin, rough skin texture, keratosis pilaris (KP), strawberry legs, …"*
- In another screenshot the same field contains **newline-separated** entries: *"…lipstick / mascara / shampoo / general skincare"* on separate lines.
- The Bulk API documentation explicitly states it uses **JSON payloads only** and documents **no CSV headers at all**.

**[inference]** The UI textarea is free text and both separators are user-typed conventions, not a schema. Therefore **no CSV serialisation of multiple hints can honestly be called verified.** Per Master Instructions §10.1 the serialisation must stay configurable and the adapter must not be marked production-ready until a real Ads Manager import round-trip confirms it. This audit records that as an explicit blocker (§10 below).

---

## 8. Gap analysis against the Master Instructions

Coverage of the 16 required product surfaces (§12):

| # | Surface | State |
| --- | --- | --- |
| 1 | Project onboarding | **Partial** — URL-first input exists; no capability intake, no uploads, no project record |
| 2 | Company & offer intelligence | **Partial** — sourced understanding exists; no source labels, no missing-information tracking |
| 3 | Customer-question library | **Absent** — questions are model-asserted display strings with no evidence, filters or approval |
| 4 | Opportunity map | **Absent** — `IntentCluster` has no job, product, destination or KPI |
| 5 | Readiness centre | **Absent** — `AdsReadiness` is a boolean + prose, not five statuses with ten-part cards |
| 6 | Simulation lab | **Partial** — `AdSimulator` is close in spirit but unlabelled and inventing competitor ads |
| 7 | Campaign architecture | **Absent** |
| 8 | Ad studio | **Absent** |
| 9 | Measurement planner | **Absent** |
| 10 | Approval centre | **Absent** |
| 11 | Export centre | **Absent** |
| 12 | Results import | **Absent** |
| 13 | Performance intelligence | **Absent** |
| 14 | Next best action | **Absent** |
| 15 | Opportunity explorer | **Absent** |
| 16 | Version history | **Absent** |

Against the fifteen project states (§4): **zero implemented**.
Against the eleven approval gates (§8): **zero implemented**.
Against the six acceptance scenarios (§17): **none pass**.

**Summary [inference]:** Qwick today is a well-engineered single-shot *report generator*. The Master Instructions describe a *decision and compilation system*. The overlap is Phase A research (partially, with fabrication) and a rough Phase D simulation. Phases B, C, E, F and G — the parts that turn evidence into an approved, exportable, learnable campaign — are entirely unbuilt. The good news is that the two hardest things to retrofit, a real measurement primitive and a coherent design system, both already exist.

---

## 9. Recommended implementation sequence

Ordered so that each slice is independently testable and nothing later has to unpick anything earlier.

1. **Verified platform-facts module** — encode only what §18-tier-1 evidence supports (field names, enums, limits, micros), with each constant carrying its source. Everything downstream validates against this.
2. **Canonical data model** — the 35 entities, RLS-isolated, money in integer micros with currency, external IDs separated from internal Qwick IDs, `campaign_versions` immutable.
3. **Project state machine + evidence lineage** — 15 states with legal transitions; `evidence_items` with the five labels; approval records with staleness propagation.
4. **Ad-group CSV adapter + round-trip validator** — exact header, RFC 4180, micros→decimal, reparse-and-compare before download, configurable hint serialisation marked *unverified*.
5. **Research → question inventory → clustering**, rewritten to emit evidence-labelled objects and `unknown` instead of invented numbers.
6. **Readiness engine + fix queue.**
7. **Campaign compiler + Simulation Lab + approval gates.**
8. **Campaign Deployment Pack + Export Centre.**
9. **Export-for-edit reconciliation.**
10. **Results import → performance facts → diagnostics → recommendations → revision compiler.**

**[inference] Deviation from the Master Instructions' own order:** I put the platform-facts module *before* the data model (the Instructions list schema adapters second). Reason: the canonical model's column types and constraints — `max_bid_micros` as `bigint`, `billing_event_type` as an enum of exactly `impression|click`, title `varchar(50)` — are all decided by verified platform facts. Establishing them first stops the schema encoding a guess.

---

## 10. Blockers and unverified Ads Manager assumptions

### B1 — `context_hints` CSV serialisation is unverified *(blocking for "production-ready" export)*
Evidence is contradictory (§7). Mitigation: implement serialisation behind a configuration flag with comma / newline / semicolon / JSON-array strategies, default to newline, label the adapter `unverified`, and require a real Ads Manager import before promoting it. **Resolution needs one round-trip test in a live ad account.**

### B2 — Create-mode blank IDs are unverified *(blocking)*
The supplied header leads with `ad_group_id` and `campaign_id`. Whether the importer accepts blank IDs to mean "create" or requires an *Export for edit* file as the base is undocumented. **Resolution: run one Export for edit and inspect the actual returned headers.**

### B3 — No campaign or ad CSV template exists *(blocking for full-campaign export)*
**[fact]** The supplied CSV carries no budget, objective, schedule, geography, conversion goal, ad title, body, destination or image. **[fact]** The Bulk API documents no CSV at all — JSON only, and it is "in limited preview and enabled per ad account". Per §10.2 Qwick must **not** invent schemas. Consequence: the deliverable is a **Campaign Deployment Pack** in which the ad-group CSV is one verified-shape file and campaign/ad configuration ships as human-readable manifests plus a step-by-step manual entry checklist, explicitly labelled as such.

### B4 — "Strong Delivery" must never be reproduced
**[fact]** Screenshot evidence shows Ads Manager rendering a green **"Strong Delivery"** meter with "Your bid is likely competitive for this ad group." Master Instructions §8 forbids Qwick reproducing this unless supplied by live platform data. Qwick's own bid view must be labelled a recommendation.

### B5 — Product feeds cannot be created through the public API
**[fact]** Official docs: *"The public Advertiser API does not provide endpoints to create a feed connection, list linked feeds, or upload a catalog file. This Ads catalog transfer uses SFTP."* Qwick may validate a feed; it must not claim it can create or upload one (§17 Scenario C).

### B6 — Bulk API availability is per-account
**[fact]** "Limited preview and enabled per ad account… isn't included in the downloadable OpenAPI spec." Qwick must treat bulk/API access as a *detected capability*, never assumed from documentation (§7.1).

### B7 — Supabase migrations cannot be applied from this session
**[fact]** The repo targets Supabase project `zomwoegjtsxhzpynjbun`; the Supabase credentials available here expose a different, unrelated account. Migrations are therefore delivered as versioned files in `supabase/migrations/` — the correct repo-native form — and must be applied by the project owner (Lovable Cloud or `supabase db push`) before the new surfaces have a backing store.

### B8 — Unauthenticated write path exists today *(security)*
**[fact]** `persistReport` validates only `z.any()` and writes through the service-role client with no auth check. Any new tenant-scoped table must not follow this pattern; all new tables get RLS with an owner column, and new mutating server functions must go through `requireSupabaseAuth`.

### B9 — Provided GitHub PAT is now in conversation history *(security, action required by you)*
The token supplied to grant repo access should be revoked once this work is merged.

---

## Verified platform facts used by this plan

Recorded here so later slices cite a source rather than a memory. Tier-1 evidence only (official docs + screenshots).

**Campaign** — `name` 3–1000 chars · `status` `active|paused|archived` · `mode` `null` (standard) or `product_feed` · `bidding_type` `impressions|clicks|conversions` (default impressions) · `budget.lifetime_spend_limit_micros` min 1,000,000 · `start_time`/`end_time` Unix ints · `targeting.locations.include[].id` · `conversion_event_setting_ids[]`, exactly one active standard setting for conversion bidding.

**Ad group** — `name` 3–1000 chars · `status` `active|paused|archived` · `context_hints` `string[]`, *"free-form audience or placement hints"* · `bidding_config.billing_event_type` `impression|click` · `bidding_config.max_bid_micros` integer ≥ 1 (micros = millionths of the currency unit) · `product_set.product_feed_id` must match the campaign's feed · `product_set.filters[].operator` `in|gt|gte|lt|lte`.

**Ad** — `name` 3–1000 chars · `status` `active|paused|archived` · `review_status` `in_review|rejected|approved` (read-only) · `creative.type` `chat_card|product_ad_template` · `creative.title` **3–50 chars** · `creative.body` **max 100 chars** · `creative.target_url` and `creative.file_id` required for `chat_card` · at most one non-archived `product_ad_template` ad per product-feed ad group · **archiving cannot be reversed**.

**Conversion campaigns** — `billing_event_type` must be `click`; `max_bid_micros` is a **CPA** bid for oCPC, not CPC; custom events cannot be the optimisation goal.

**Product feeds** — canonical eligibility field is **`is_ads_eligible`** (not `is_ads_enabled`; legacy `is_eligible_ads` accepted); feed connections are Ads Manager + SFTP only.

**API** — `Authorization: Bearer $OPENAI_ADS_API_KEY`, keys scoped per ad account; 600 req/min per endpoint, 1,200 req/min per account, bulk job creation 10 per 10 s.

**Ads Manager UI (screenshots)** — nav Overview / Campaigns / Tools (Change History, Conversions, Audiences, Feeds) / Billing (Overview, Activity, Documents, Settings) / Settings (General, Users) · tabs Campaigns / Ad groups / Ads · Create menu: Create campaign, Create ad group, Create ad, **Upload bulk** · campaign wizard steps: Create Campaign → Create Ad Group & Ads → Review · campaign name min 3 chars · Bid strategy radio: **Maximize results** or **Manual: Max CPC** · Ad fields: Ad Name, Title (counter `24/50`), Description (counter `84/100`, warning *"Copy may be truncated in some placements."*), Link, Image, **Landing page query parameters** with supported template values `{campaign_id}`, `{ad_group_id}`, `{ad_id}`, `{ad_account_id}`, `{oppref}` · ad-group Advanced → **Audience bid adjustments** (multiplier, requires a published audience) · Export menu: cumulative values / daily values / **for edit** · observed status value **"Not serving"** · account Settings carry **Timezone** and **API Keys** · Billing carries **Currency** and billing type *Postpaid autopay*.

**Playbook (tier-5 heuristics — never encoded as platform rules)** — one campaign per decision stage; 6–10 ad groups per campaign; one ad group = one shopper job; a context hint is a 1–2 sentence description of a shopper moment; funnel benchmarks (PDP 55–70%, add-to-cart 15–25%); 28-point pre-launch checklist; category fast-fail list (alcohol/tobacco, recreational drugs & THC, gambling, adult & dating, counterfeit, political → hard reject; supplements → restricted/manual review). These inform defaults and copy only, and are checked against the live policy source at run time.
