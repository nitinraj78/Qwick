# Qwick Task Plan

Companion to `QWICK_IMPLEMENTATION_AUDIT.md`. Every slice is vertical: schema → server logic → UI → test → verified. A slice is only "done" when the app builds, typechecks, its tests pass, and the workflow is exercisable.

Status key: `☐` not started · `◐` in progress · `☑` done (with the commit that closed it).

---

## MVP 1 — intelligence to upload

The goal: a user goes from a URL to a downloadable, inspectable, versioned Campaign Deployment Pack, with every material claim sourced and every gate explicitly approved.

| # | Slice | Deliverable | Verified by |
| --- | --- | --- | --- |
| 1.1 | **Verified platform facts** | `src/lib/platform/openai-ads-facts.ts` — every field name, enum, and limit from tier-1 evidence, each carrying its source and a `verified` flag | Unit tests asserting limits; no downstream file hard-codes a constant |
| 1.2 | **Canonical data model** | Supabase migration for the 35 entities; RLS on every table; money as `bigint` micros + currency; internal IDs separate from `external_entity_mappings`; regenerated `types.ts` | Migration applies cleanly; typecheck green |
| 1.3 | **Project state machine** | `src/lib/project/state.ts` — 15 states, legal transitions only, illegal transitions throw | Unit tests covering every legal edge and a sample of illegal ones |
| 1.4 | **Evidence lineage** | `evidence_items` + `src/lib/evidence/` — the five labels, source, retrieval date, confidence, downstream links | Unit tests; every research output carries a label |
| 1.5 | **Source collection** | Multi-page fetch (sitemap, PDP, FAQ), snapshot storage with retrieval timestamp, raw artifact preserved unchanged, PII redaction before any model call | Snapshot round-trip test; redaction test with synthetic emails/phones |
| 1.6 | **Company & Product Truth review** | Surface showing what Qwick understood, each field labelled, missing information called out, user edit + approve | Gate 1 approval persists and shows an approver |
| 1.7 | **Customer-question intelligence** | `customer_questions` with original wording, source, `unknown` frequency where unmeasured; import from user uploads | No invented frequencies; test asserts `unknown` is used |
| 1.8 | **Opportunity clustering** | `opportunity_clusters` + `context_hints`; one dominant job per cluster; overlap detection | Overlap detector unit test |
| 1.9 | **Readiness Centre + Fix Queue** | `readiness_checks` with five statuses, ten-part recommendation cards, accept/edit/reject/defer with recorded reasons; readiness % computed from visible checks only | Scenario B: conversion objective blocked until a valid event is active |
| 1.10 | **Campaign Blueprint** | Campaign → Ad Group → Ad hierarchy, editable, defaults paused, immutable choices flagged before approval | Compiler emits only valid objects per 1.1 |
| 1.11 | **Simulation Lab** | Rebuilt from the existing `AdSimulator`: real approved question, labelled illustrative, no invented competitor ads, no delivery prediction | Copy audit — no "Strong Delivery", no predicted ROI |
| 1.12 | **Approval gates + staleness** | 11 gates; upstream change marks dependents stale; `Approve Intelligence` unlocks `Build Campaign`; `Lock Version and Export` mints an immutable version | Staleness propagation test |
| 1.13 | **Ad-group CSV adapter** | Exact header, RFC 4180, micros→decimal, reparse-and-compare, configurable hint serialisation marked *unverified* (blocker B1) | Scenario E: commas, quotes, newlines, non-ASCII, blank/update IDs, decimal bids, duplicates |
| 1.14 | **Campaign Deployment Pack** | Immutable versioned bundle: `manifest.json`, ad-group CSV, claims/evidence ledger, measurement spec, validation report, upload checklist, checksums | Checksum stability test; bundle re-generation is byte-identical |
| 1.15 | **Export Centre** | Version, approver, readiness, row counts, validation result, warnings, inspectable rows, download, upload checklist | Scenario A end to end |
| 1.16 | **Post-upload reconciliation** | *Export for edit* import; reconcile desired vs actual; never infer upload from export; conflict blocks update | Reconciliation test with a drifted row |

**MVP 1 exit criteria:** Scenarios A, B, E and F from Master Instructions §17 pass.

---

## MVP 1.5 — post-launch learning loop

Architecture for this is laid down in MVP 1 (versioning, external ID mapping, immutable snapshots) so none of it requires a schema rewrite.

| # | Slice | Deliverable |
| --- | --- | --- |
| 1.5.1 | **Results import** | Adapters for cumulative, daily, and export-for-edit files; raw file stored unchanged; source/timezone/currency/date-range/schema-version recorded |
| 1.5.2 | **Import safety** | Duplicate detection; cumulative snapshots stored as point-in-time, **never appended to daily facts**; cumulative-vs-daily reconciliation |
| 1.5.3 | **ID reconciliation** | Join on external IDs only (`ad_account_id`, `campaign_id`, `ad_group_id`, `ad_id` + date range + timezone + aggregation level); names kept as time-varying labels |
| 1.5.4 | **Performance facts** | Raw numerators and denominators, not rates; date range, attribution source, freshness, sample sufficiency on every view |
| 1.5.5 | **Granularity guard** | Performance maps only to the most granular entity present in the source; an individual context hint is **never** named a winner from ad-group-level data; mapping confidence shown |
| 1.5.6 | **Diagnostic engine** | The seven diagnosis chains from §11.3; observed evidence separated from hypotheses; `not_serving` treated as an observed state, causes as hypotheses |
| 1.5.7 | **Confidence states** | `insufficient_data` / `signal_emerging` / `actionable` |
| 1.5.8 | **Next-best-action** | Ten-part recommendations; before/after field-level diff; nothing auto-applied; rollback plan on every proposal |
| 1.5.9 | **Opportunity explorer** | Experiments kept separate from proven clusters; one interpretable change per experiment; configurable bid-change limits and cooldowns as *user safeguards* |
| 1.5.10 | **Revision compiler** | New immutable version; IDs preserved where editable, new objects where a property is immutable; added/changed/paused/unchanged marked; drift check blocks a stale update; **pause never archive** |

**MVP 1.5 exit criteria:** Scenario D passes; previous versions remain recoverable.

---

## P1 — connectors and expanded campaign support

| # | Slice | Deliverable | Depends on |
| --- | --- | --- | --- |
| P1.1 | **Auth + tenancy** | Sign-in, organizations, per-project row-level access, approver identity (closes audit defect B8) | 1.2 |
| P1.2 | **Product-feed campaigns** | Feed validation, `is_ads_eligible`, product sets and filters, stock/price/image/URL health rechecked at export — validate only, never claim feed creation (blocker B5) | 1.10, 1.13 |
| P1.3 | **Campaign + ad export adapters** | Built **only** from a verified template or a successful import; until then the Deployment Pack ships manifests + manual checklist (blocker B3) | verified template |
| P1.4 | **Live policy source** | Versioned `policy_rulesets` fetched at run time rather than hard-coded from the playbook | 1.9 |
| P1.5 | **First-party data ingestion** | Reviews, tickets, PDP Q&A, search terms, returns — through the redaction path from 1.5 | 1.5, 1.7 |
| P1.6 | **Analytics/order connectors** | Revenue, refunds, repeat purchase joined to campaign versions | 1.5.4 |
| P1.7 | **Measurement planner** | Pixel/CAPI status, event test-fire, browser/server dedup, UTM taxonomy | 1.9 |

---

## P2 — approved API-based automation

Only after the manual, approval-based workflow is reliable (Master Instructions §16.11).

| # | Slice | Deliverable | Guardrail |
| --- | --- | --- | --- |
| P2.1 | **Capability detection** | Probe what the account actually has; never infer from documentation (blocker B6) | Detected, not assumed |
| P2.2 | **Server-side key vault** | Encrypted at rest, redacted from logs, never in exports, never in browser storage | Master Instructions §15 |
| P2.3 | **Read-only sync** | Pull live campaign/ad-group/ad state for reconciliation | No writes |
| P2.4 | **Insights connector** | Replace manual performance import where available | Manual path stays supported |
| P2.5 | **Bulk API writer** | JSON `bulk_mutation_jobs`; dry-run diff; explicit action-time approval per submission | Never auto-spend |
| P2.6 | **Guarded apply** | Bid/budget/status changes with limits, cooldowns, rollback | User approves every change |

---

## Standing rules for every slice

1. Nothing ships as a decorative button — every primary action gets a state transition, persistence, loading, validation, error, empty and success state.
2. No invented customer evidence, reviews, prices, claims, performance data, platform capabilities or predicted results. `unknown` beats false precision.
3. Internal Qwick IDs stay separate from Ads Manager IDs.
4. Money is stored as integer micros with an explicit currency; timestamps carry account timezone context.
5. Newly compiled campaign objects default to `paused`. Archive is never an automated action.
6. Export never implies upload, acceptance, or activation.
7. Platform messages such as "Strong Delivery" are only ever shown when supplied by live platform data.
8. Every AI-generated recommendation stays editable; approvals, overrides and rejection reasons are recorded.
9. The existing design language (`src/styles.css` tokens, `primitives.tsx`) is reused, not replaced.
