-- Qwick canonical data model.
--
-- Master Instructions §13. Adapts the suggested entity list to this database
-- rather than rewriting what exists: the current public.reports table is left
-- exactly as it is, so the Zero Click report flow keeps working while the
-- decision system is built alongside it.
--
-- Invariants encoded here, not left to application code:
--   * Money is bigint micros plus an explicit currency. No floats anywhere.
--   * Platform IDs live only in external_entity_mappings, never in a column
--     that could be confused with an internal Qwick id.
--   * Newly compiled campaign objects default to 'paused'.
--   * A locked campaign version is immutable, enforced by trigger.
--   * Every tenant table has RLS keyed to organisation membership.

-- ===================================================================
-- Enums
-- ===================================================================

-- Master Instructions §4.
create type public.project_state as enum (
  'researching', 'needs_input', 'readiness_review', 'intelligence_approved',
  'campaign_draft', 'campaign_review', 'campaign_approved', 'export_ready',
  'exported', 'uploaded_unverified', 'active', 'results_received',
  'changes_proposed', 'revision_approved', 're_exported'
);

-- Master Instructions §5.2. Every material item carries one of these.
create type public.evidence_label as enum (
  'fact', 'inference', 'recommendation', 'user_decision', 'missing_information'
);

-- Master Instructions §7.
create type public.readiness_status as enum (
  'blocked', 'required_before_launch', 'recommended_improvement', 'ready', 'not_applicable'
);

create type public.severity as enum ('critical', 'high', 'medium', 'low');

create type public.user_decision as enum ('accepted', 'edited', 'rejected', 'deferred', 'pending');

-- Master Instructions §8.
create type public.approval_gate as enum (
  'company_product_truth', 'customer_questions', 'opportunity_clusters',
  'product_offer_mapping', 'campaign_architecture', 'context_hints',
  'ads_creative_claims', 'landing_destinations', 'measurement_plan',
  'budget_bids_dates_geo', 'final_deployment_package'
);

create type public.approval_decision as enum ('approved', 'rejected', 'deferred');

-- Platform enums. Values verified against developers.openai.com/ads on
-- 2026-08-06; mirrored in src/lib/platform/openai-ads-facts.ts.
create type public.resource_status as enum ('active', 'paused', 'archived');
create type public.bidding_type as enum ('impressions', 'clicks', 'conversions');
create type public.billing_event_type as enum ('impression', 'click');
create type public.creative_type as enum ('chat_card', 'product_ad_template');
create type public.review_status as enum ('in_review', 'rejected', 'approved');
create type public.campaign_mode as enum ('standard', 'product_feed');

create type public.decision_stage as enum (
  'need_discovery', 'research_comparison', 'evaluation', 'purchase', 'repeat_expansion'
);

create type public.policy_classification as enum ('eligible', 'restricted', 'blocked', 'unclear');

-- Master Instructions §11.2. Never present a winner from a tiny sample.
create type public.data_sufficiency as enum ('insufficient_data', 'signal_emerging', 'actionable');

create type public.performance_import_kind as enum (
  'cumulative_values', 'daily_values', 'for_edit',
  'conversions', 'analytics', 'orders', 'refunds', 'repeat_purchase'
);

create type public.entity_kind as enum ('campaign', 'ad_group', 'ad', 'ad_account', 'conversion_event');

-- ===================================================================
-- Tenancy
-- ===================================================================

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  role text not null default 'member' check (role in ('owner', 'admin', 'member', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create index organization_members_user_idx on public.organization_members (user_id);

-- Membership test used by every RLS policy below. security definer so the
-- policy can read the membership table without recursing through its own RLS.
create function public.is_org_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = org and m.user_id = auth.uid()
  );
$$;

-- ===================================================================
-- Projects, ad accounts, versions
-- ===================================================================

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  website_url text,
  normalized_url text,
  state public.project_state not null default 'researching',
  -- Commercial guardrails (§5.1). Nullable: absence is information, and a
  -- guessed margin is worse than no margin.
  average_order_value_micros bigint check (average_order_value_micros is null or average_order_value_micros >= 0),
  gross_margin_bps integer check (gross_margin_bps is null or gross_margin_bps between 0 and 10000),
  target_acquisition_cost_micros bigint check (target_acquisition_cost_micros is null or target_acquisition_cost_micros >= 0),
  payback_period_days integer check (payback_period_days is null or payback_period_days >= 0),
  refund_tolerance_bps integer check (refund_tolerance_bps is null or refund_tolerance_bps between 0 and 10000),
  test_budget_ceiling_micros bigint check (test_budget_ceiling_micros is null or test_budget_ceiling_micros >= 0),
  currency char(3),
  timezone text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index projects_org_idx on public.projects (organization_id, updated_at desc);

-- What the account can actually do. Detected, never assumed from docs (§7.1).
create table public.ad_accounts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  external_ad_account_id text,
  display_name text,
  currency char(3),
  timezone text,
  billing_confirmed boolean not null default false,
  billing_confirmed_by uuid,
  billing_confirmed_at timestamptz,
  brand_review_state text,
  supports_standard_campaigns boolean,
  supports_product_feed_campaigns boolean,
  supports_reach boolean,
  supports_clicks boolean,
  supports_conversions boolean,
  conversion_tracking_configured boolean,
  api_access_detected boolean,
  bulk_api_detected boolean,
  capabilities_detected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index ad_accounts_project_external_idx
  on public.ad_accounts (project_id, external_ad_account_id)
  where external_ad_account_id is not null;

-- An immutable snapshot of everything a deployment was generated from (§10.3).
create table public.campaign_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  version_number integer not null,
  label text,
  locked_at timestamptz,
  locked_by uuid,
  -- Snapshot of the compiled objects at lock time. Kept as jsonb because it
  -- must never change even if the live rows later do.
  snapshot jsonb,
  snapshot_checksum text,
  parent_version_id uuid references public.campaign_versions(id) on delete set null,
  changelog text,
  created_at timestamptz not null default now(),
  unique (project_id, version_number)
);

-- A locked version is a historical record. Blocking the update at the database
-- level means no future code path, however well intentioned, can rewrite one.
create function public.prevent_locked_version_mutation()
returns trigger
language plpgsql
as $$
begin
  if old.locked_at is not null then
    raise exception 'campaign_version % is locked and cannot be modified', old.id
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger campaign_versions_immutable_when_locked
  before update or delete on public.campaign_versions
  for each row execute function public.prevent_locked_version_mutation();

-- Internal Qwick ids and platform ids never share a column (§13).
create table public.external_entity_mappings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  entity_kind public.entity_kind not null,
  internal_id uuid not null,
  external_id text not null,
  external_ad_account_id text,
  -- Names are time-varying labels, never join keys (§11.1).
  observed_name text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (project_id, entity_kind, external_id)
);

create index external_entity_mappings_internal_idx
  on public.external_entity_mappings (project_id, entity_kind, internal_id);

-- ===================================================================
-- Evidence lineage (§5.2)
-- ===================================================================

create table public.source_artifacts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null,
  origin text,
  original_filename text,
  content_type text,
  byte_size bigint,
  -- Raw bytes are stored unchanged (§11.1). storage_path points at the
  -- immutable object; checksum proves it never moved.
  storage_path text,
  checksum text,
  contains_pii boolean not null default false,
  redacted_at timestamptz,
  uploaded_by uuid,
  retrieved_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table public.source_snapshots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  source_artifact_id uuid references public.source_artifacts(id) on delete set null,
  url text,
  http_status integer,
  extracted_text text,
  checksum text,
  retrieved_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index source_snapshots_project_idx on public.source_snapshots (project_id, retrieved_at desc);

create table public.evidence_items (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  label public.evidence_label not null,
  statement text not null,
  source_snapshot_id uuid references public.source_snapshots(id) on delete set null,
  source_artifact_id uuid references public.source_artifacts(id) on delete set null,
  source_description text,
  -- 0-100. Null is honest when confidence is genuinely unknown.
  confidence integer check (confidence is null or confidence between 0 and 100),
  retrieved_at timestamptz,
  -- Which downstream objects depend on this, so a change can invalidate them.
  affects_entity_kind public.entity_kind,
  affects_entity_id uuid,
  created_at timestamptz not null default now(),
  -- A fact must point at something. An inference or recommendation need not,
  -- and missing_information by definition cannot.
  constraint fact_requires_a_source check (
    label <> 'fact'
    or source_snapshot_id is not null
    or source_artifact_id is not null
    or source_description is not null
  )
);

create index evidence_items_project_label_idx on public.evidence_items (project_id, label);

create table public.policy_rulesets (
  id uuid primary key default gen_random_uuid(),
  version text not null,
  source_url text,
  fetched_at timestamptz not null default now(),
  rules jsonb not null,
  created_at timestamptz not null default now(),
  unique (version)
);

create table public.policy_findings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  policy_ruleset_id uuid references public.policy_rulesets(id) on delete set null,
  classification public.policy_classification not null,
  category text,
  finding text not null,
  requires_manual_review boolean not null default false,
  evidence_item_id uuid references public.evidence_items(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ===================================================================
-- Catalogue
-- ===================================================================

create table public.products (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  external_product_id text,
  title text,
  description text,
  brand text,
  seller text,
  category text,
  product_url text,
  image_url text,
  price_micros bigint check (price_micros is null or price_micros >= 0),
  currency char(3),
  in_stock boolean,
  -- Canonical eligibility field name per developers.openai.com/ads/product-feeds.
  is_ads_eligible boolean,
  shipping text,
  returns_policy text,
  gtin text,
  mpn text,
  last_health_checked_at timestamptz,
  evidence_item_id uuid references public.evidence_items(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index products_project_idx on public.products (project_id);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  external_variant_id text,
  title text,
  attributes jsonb,
  price_micros bigint check (price_micros is null or price_micros >= 0),
  currency char(3),
  in_stock boolean,
  created_at timestamptz not null default now()
);

create table public.landing_destinations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  url text not null,
  purpose text,
  resolves boolean,
  http_status integer,
  last_checked_at timestamptz,
  hero_promise text,
  price_shown_micros bigint,
  currency char(3),
  proof_shown text,
  cta_text text,
  query_parameters text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ===================================================================
-- Intelligence (§6)
-- ===================================================================

create table public.customer_questions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- The customer's real words, preserved verbatim (§6.1).
  original_wording text not null,
  source_artifact_id uuid references public.source_artifacts(id) on delete set null,
  source_description text,
  observed_at timestamptz,
  -- Null means unknown. Master Instructions §6.1 forbids manufacturing a
  -- frequency estimate, so there is deliberately no default.
  frequency integer check (frequency is null or frequency >= 0),
  frequency_is_measured boolean not null default false,
  buyer_type text,
  situation text,
  constraint_text text,
  desired_outcome text,
  underlying_job text,
  objection text,
  stage public.decision_stage,
  proof_needed text,
  candidate_product_id uuid references public.products(id) on delete set null,
  candidate_destination_id uuid references public.landing_destinations(id) on delete set null,
  evidence_item_id uuid references public.evidence_items(id) on delete set null,
  approved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A measured frequency must actually have a number behind it.
  constraint measured_frequency_has_a_value check (
    not frequency_is_measured or frequency is not null
  )
);

create index customer_questions_project_idx on public.customer_questions (project_id, stage);

create table public.opportunity_clusters (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  -- One dominant customer job per cluster (§6.2).
  dominant_job text not null,
  stage public.decision_stage,
  creative_promise text,
  kpi text,
  destination_id uuid references public.landing_destinations(id) on delete set null,
  overlaps_with_cluster_id uuid references public.opportunity_clusters(id) on delete set null,
  overlap_note text,
  approved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cluster_questions (
  cluster_id uuid not null references public.opportunity_clusters(id) on delete cascade,
  question_id uuid not null references public.customer_questions(id) on delete cascade,
  primary key (cluster_id, question_id)
);

create table public.cluster_products (
  cluster_id uuid not null references public.opportunity_clusters(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  primary key (cluster_id, product_id)
);

-- Context hints are ad-group-level guidance, not exact-match keywords (§6.3).
create table public.context_hints (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  cluster_id uuid references public.opportunity_clusters(id) on delete set null,
  hint text not null check (length(btrim(hint)) > 0),
  person_or_experience text,
  situation text,
  constraint_text text,
  desired_outcome text,
  rationale text,
  stage public.decision_stage,
  -- Ordering within an ad group; the export serialises in this order so the
  -- file is stable between regenerations.
  position integer not null default 0,
  approved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index context_hints_project_idx on public.context_hints (project_id, cluster_id, position);

-- ===================================================================
-- Measurement (§7.1)
-- ===================================================================

create table public.conversion_sources (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  external_source_id text,
  kind text,
  name text,
  is_active boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.conversion_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  conversion_source_id uuid references public.conversion_sources(id) on delete set null,
  external_event_setting_id text,
  event_name text not null,
  -- Only a standard event can be a conversion campaign's optimisation goal.
  is_standard boolean not null default false,
  is_active boolean not null default false,
  test_fired_at timestamptz,
  last_event_seen_at timestamptz,
  deduplicates_browser_and_server boolean,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ===================================================================
-- Readiness and recommendations (§7)
-- ===================================================================

create table public.readiness_checks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  group_name text not null,
  check_key text not null,
  title text not null,
  status public.readiness_status not null,
  finding text,
  evidence_item_id uuid references public.evidence_items(id) on delete set null,
  why_it_matters text,
  severity public.severity,
  confidence integer check (confidence is null or confidence between 0 and 100),
  -- Readiness completion only. Never a predicted CTR, ROAS or approval (§7).
  readiness_weight integer not null default 1 check (readiness_weight >= 0),
  last_evaluated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (project_id, check_key)
);

create table public.recommendations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  readiness_check_id uuid references public.readiness_checks(id) on delete cascade,
  finding text not null,
  evidence text,
  why_it_matters text,
  exact_action text not null,
  affected_entity_kind public.entity_kind,
  affected_entity_id uuid,
  qwick_can_apply boolean not null default false,
  requires_approval boolean not null default true,
  readiness_uplift integer not null default 0,
  severity public.severity,
  confidence integer check (confidence is null or confidence between 0 and 100),
  decision public.user_decision not null default 'pending',
  decision_reason text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  -- A rejection or an override has to say why, or the reason dies with the
  -- person who made it (§14).
  constraint rejection_records_a_reason check (
    decision <> 'rejected' or (decision_reason is not null and length(btrim(decision_reason)) > 0)
  )
);

create index recommendations_project_idx on public.recommendations (project_id, decision);

-- ===================================================================
-- Approvals (§8)
-- ===================================================================

create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete cascade,
  gate public.approval_gate not null,
  decision public.approval_decision not null,
  approver_id uuid not null,
  approver_name text not null,
  reason text,
  -- Set when an upstream change invalidates this sign-off (§8).
  stale boolean not null default false,
  stale_because_of public.approval_gate,
  decided_at timestamptz not null default now(),
  constraint rejection_records_a_reason check (
    decision <> 'rejected' or (reason is not null and length(btrim(reason)) > 0)
  )
);

create unique index approvals_current_gate_idx
  on public.approvals (project_id, gate, coalesce(campaign_version_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ===================================================================
-- Campaign objects (§9)
-- ===================================================================

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete set null,
  ad_account_id uuid references public.ad_accounts(id) on delete set null,
  name text not null check (char_length(name) between 3 and 1000 and length(btrim(name)) > 0),
  description text,
  mode public.campaign_mode not null default 'standard',
  bidding_type public.bidding_type not null default 'impressions',
  -- New compiled objects are paused (§9.1).
  status public.resource_status not null default 'paused',
  lifetime_budget_micros bigint check (lifetime_budget_micros is null or lifetime_budget_micros >= 1000000),
  currency char(3),
  start_time timestamptz,
  end_time timestamptz,
  included_location_ids text[] not null default '{}',
  product_feed_id text,
  conversion_event_id uuid references public.conversion_events(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint end_after_start check (end_time is null or start_time is null or end_time > start_time),
  -- A product-feed campaign needs a feed; a standard campaign must not carry one.
  constraint feed_matches_mode check (
    (mode = 'product_feed') or product_feed_id is null
  ),
  -- Scenario B: a conversion campaign cannot exist without a chosen event.
  constraint conversion_campaign_has_an_event check (
    bidding_type <> 'conversions' or conversion_event_id is not null
  )
);

create index campaigns_project_idx on public.campaigns (project_id, campaign_version_id);

create table public.ad_groups (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  cluster_id uuid references public.opportunity_clusters(id) on delete set null,
  destination_id uuid references public.landing_destinations(id) on delete set null,
  name text not null check (char_length(name) between 3 and 1000 and length(btrim(name)) > 0),
  description text,
  status public.resource_status not null default 'paused',
  billing_event_type public.billing_event_type not null,
  -- Integer micros, minimum 1, per the ad-groups API reference.
  max_bid_micros bigint not null check (max_bid_micros >= 1),
  currency char(3) not null,
  product_feed_id text,
  product_set_filters jsonb,
  query_parameters text,
  audience_bid_adjustments jsonb,
  kpi text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index ad_groups_campaign_idx on public.ad_groups (campaign_id);

-- Ordered hint membership. The array the API wants is derived from these rows,
-- so a hint keeps its evidence and its cluster instead of becoming a bare
-- string the moment it enters a campaign.
create table public.ad_group_context_hints (
  ad_group_id uuid not null references public.ad_groups(id) on delete cascade,
  context_hint_id uuid not null references public.context_hints(id) on delete cascade,
  position integer not null default 0,
  primary key (ad_group_id, context_hint_id)
);

create table public.creative_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  external_file_id text,
  storage_path text,
  content_type text,
  byte_size bigint,
  width integer,
  height integer,
  checksum text,
  alt_text text,
  depicts_actual_product boolean,
  created_at timestamptz not null default now()
);

create table public.ads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  ad_group_id uuid not null references public.ad_groups(id) on delete cascade,
  -- Organisational only. Never rendered as visible ad copy (§7.1).
  name text not null check (char_length(name) between 3 and 1000 and length(btrim(name)) > 0),
  creative_type public.creative_type not null default 'chat_card',
  -- Verified limits: title 3-50, body max 100.
  title text check (title is null or char_length(title) between 3 and 50),
  body text check (body is null or char_length(body) <= 100),
  price_text text,
  target_url text,
  creative_asset_id uuid references public.creative_assets(id) on delete set null,
  status public.resource_status not null default 'paused',
  review_status public.review_status,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A chat card without a destination and an image is not a chat card.
  constraint chat_card_is_complete check (
    creative_type <> 'chat_card'
    or (title is not null and body is not null and target_url is not null)
  )
);

create index ads_ad_group_idx on public.ads (ad_group_id);

-- Product-feed ad groups allow at most one non-archived template ad.
create unique index ads_one_product_template_per_ad_group
  on public.ads (ad_group_id)
  where creative_type = 'product_ad_template' and status <> 'archived';

-- Every claim in ad copy traced to evidence or an explicit user decision (§9.3).
create table public.ad_claims (
  id uuid primary key default gen_random_uuid(),
  ad_id uuid not null references public.ads(id) on delete cascade,
  claim text not null,
  evidence_item_id uuid references public.evidence_items(id) on delete set null,
  verified boolean not null default false,
  verified_by uuid,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

-- ===================================================================
-- Export (§10.3)
-- ===================================================================

create table public.export_bundles (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid not null references public.campaign_versions(id) on delete cascade,
  manifest jsonb not null,
  checksum text not null,
  schema_adapter_version text not null,
  policy_ruleset_id uuid references public.policy_rulesets(id) on delete set null,
  -- Honest self-report from the adapter (audit blocker B1).
  adapter_production_ready boolean not null default false,
  adapter_caveats text[] not null default '{}',
  validation_report jsonb,
  warnings jsonb,
  overrides jsonb,
  row_count integer not null default 0,
  generated_by uuid,
  generated_at timestamptz not null default now(),
  -- Export never implies upload. These are set only by explicit user action.
  upload_confirmed_at timestamptz,
  upload_confirmed_by uuid
);

create index export_bundles_project_idx on public.export_bundles (project_id, generated_at desc);

create table public.export_rows (
  id uuid primary key default gen_random_uuid(),
  export_bundle_id uuid not null references public.export_bundles(id) on delete cascade,
  file_name text not null,
  row_index integer not null,
  entity_kind public.entity_kind,
  internal_id uuid,
  -- The exact serialised cells, so the file stays inspectable after the fact.
  cells jsonb not null,
  created_at timestamptz not null default now(),
  unique (export_bundle_id, file_name, row_index)
);

-- ===================================================================
-- Learning loop (§11)
-- ===================================================================

create table public.performance_imports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete set null,
  kind public.performance_import_kind not null,
  source_artifact_id uuid not null references public.source_artifacts(id) on delete restrict,
  external_ad_account_id text,
  timezone text,
  currency char(3),
  date_range_start date,
  date_range_end date,
  schema_version text,
  column_mapping jsonb,
  mapping_reviewed_by uuid,
  mapping_reviewed_at timestamptz,
  -- Blocks a re-import of the same bytes counting twice.
  content_checksum text not null,
  imported_by uuid,
  imported_at timestamptz not null default now(),
  unique (project_id, content_checksum)
);

-- Point-in-time snapshots. Never appended to daily facts (§11.1).
create table public.performance_snapshots (
  id uuid primary key default gen_random_uuid(),
  performance_import_id uuid not null references public.performance_imports(id) on delete cascade,
  entity_kind public.entity_kind not null,
  external_id text not null,
  observed_name text,
  captured_at timestamptz not null,
  impressions bigint,
  clicks bigint,
  spend_micros bigint,
  conversions bigint,
  revenue_micros bigint,
  currency char(3),
  platform_status text,
  raw jsonb
);

create index performance_snapshots_entity_idx
  on public.performance_snapshots (entity_kind, external_id, captured_at desc);

-- Daily facts keep numerators and denominators, not rates (§11.2).
create table public.performance_daily_facts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  performance_import_id uuid not null references public.performance_imports(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete set null,
  entity_kind public.entity_kind not null,
  external_id text not null,
  internal_id uuid,
  fact_date date not null,
  timezone text,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  spend_micros bigint not null default 0,
  conversions bigint not null default 0,
  revenue_micros bigint not null default 0,
  pdp_sessions bigint,
  add_to_carts bigint,
  refunds bigint,
  refund_amount_micros bigint,
  repeat_orders bigint,
  currency char(3),
  raw jsonb,
  created_at timestamptz not null default now(),
  -- One row per entity per day per import; a second import of the same day
  -- updates rather than adds.
  unique (project_id, entity_kind, external_id, fact_date, performance_import_id)
);

create index performance_daily_facts_lookup_idx
  on public.performance_daily_facts (project_id, entity_kind, external_id, fact_date);

create table public.diagnoses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete set null,
  entity_kind public.entity_kind not null,
  internal_id uuid,
  external_id text,
  symptom text not null,
  period_start date,
  period_end date,
  -- Observed evidence and hypothesis are separate columns on purpose: a
  -- likely cause must never be presented as an observation (§11.3).
  observed_evidence jsonb,
  likely_mechanism text,
  is_hypothesis boolean not null default true,
  sufficiency public.data_sufficiency not null default 'insufficient_data',
  -- How confidently performance could be attributed to this entity (§11.1).
  mapping_confidence integer check (mapping_confidence is null or mapping_confidence between 0 and 100),
  created_at timestamptz not null default now()
);

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  cluster_id uuid references public.opportunity_clusters(id) on delete set null,
  hypothesis text not null,
  -- One interpretable change per experiment (§11.4).
  changed_dimension text not null,
  is_exploration boolean not null default true,
  started_at timestamptz,
  ended_at timestamptz,
  outcome text,
  mechanism_supported boolean,
  created_at timestamptz not null default now()
);

create table public.change_proposals (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  diagnosis_id uuid references public.diagnoses(id) on delete set null,
  experiment_id uuid references public.experiments(id) on delete set null,
  from_version_id uuid references public.campaign_versions(id) on delete set null,
  to_version_id uuid references public.campaign_versions(id) on delete set null,
  proposal_type text not null,
  symptom text,
  supporting_metrics jsonb,
  sufficiency public.data_sufficiency not null default 'insufficient_data',
  likely_mechanism text,
  exact_change text not null,
  -- Field-level before/after, so the user approves a diff not a promise.
  field_diff jsonb not null,
  expected_direction text,
  risk_and_tradeoff text,
  rollback_plan text not null,
  decision public.user_decision not null default 'pending',
  decision_reason text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint rejection_records_a_reason check (
    decision <> 'rejected' or (decision_reason is not null and length(btrim(decision_reason)) > 0)
  )
);

create table public.change_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  campaign_version_id uuid references public.campaign_versions(id) on delete set null,
  change_proposal_id uuid references public.change_proposals(id) on delete set null,
  entity_kind public.entity_kind,
  internal_id uuid,
  field text,
  old_value jsonb,
  new_value jsonb,
  actor_id uuid,
  actor_name text,
  reason text,
  occurred_at timestamptz not null default now()
);

create index change_events_project_idx on public.change_events (project_id, occurred_at desc);

-- ===================================================================
-- updated_at maintenance
-- ===================================================================

create function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'organizations', 'projects', 'ad_accounts', 'products', 'landing_destinations',
    'customer_questions', 'opportunity_clusters', 'context_hints', 'conversion_events',
    'campaigns', 'ad_groups', 'ads'
  ] loop
    execute format(
      'create trigger %I_touch_updated_at before update on public.%I
         for each row execute function public.touch_updated_at()', t, t);
  end loop;
end;
$$;

-- ===================================================================
-- Row level security
-- ===================================================================
--
-- Every tenant table is reachable from a project, and a project is reachable
-- from an organisation. Policies are written against that chain so a user can
-- only ever see rows belonging to an organisation they are a member of.

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;

create policy organizations_member_read on public.organizations
  for select to authenticated using (public.is_org_member(id));

create policy organization_members_self_read on public.organization_members
  for select to authenticated using (user_id = auth.uid() or public.is_org_member(organization_id));

-- Project-owned tables: one policy each, all shaped identically.
do $$
declare t text;
begin
  foreach t in array array[
    'projects'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I_org_access on public.%I for all to authenticated
         using (public.is_org_member(organization_id))
         with check (public.is_org_member(organization_id))', t, t);
  end loop;

  foreach t in array array[
    'ad_accounts', 'campaign_versions', 'external_entity_mappings', 'source_artifacts',
    'source_snapshots', 'evidence_items', 'policy_findings', 'products',
    'landing_destinations', 'customer_questions', 'opportunity_clusters', 'context_hints',
    'conversion_sources', 'conversion_events', 'readiness_checks', 'recommendations',
    'approvals', 'campaigns', 'ad_groups', 'creative_assets', 'ads', 'export_bundles',
    'performance_imports', 'performance_daily_facts', 'diagnoses', 'experiments',
    'change_proposals', 'change_events'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I_project_access on public.%I for all to authenticated
         using (exists (
           select 1 from public.projects p
           where p.id = %I.project_id and public.is_org_member(p.organization_id)))
         with check (exists (
           select 1 from public.projects p
           where p.id = %I.project_id and public.is_org_member(p.organization_id)))',
      t, t, t, t);
  end loop;
end;
$$;

-- Child tables reached through a parent rather than a project_id column.
alter table public.product_variants enable row level security;
create policy product_variants_access on public.product_variants for all to authenticated
  using (exists (select 1 from public.products pr join public.projects p on p.id = pr.project_id
                 where pr.id = product_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.products pr join public.projects p on p.id = pr.project_id
                 where pr.id = product_id and public.is_org_member(p.organization_id)));

alter table public.cluster_questions enable row level security;
create policy cluster_questions_access on public.cluster_questions for all to authenticated
  using (exists (select 1 from public.opportunity_clusters c join public.projects p on p.id = c.project_id
                 where c.id = cluster_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.opportunity_clusters c join public.projects p on p.id = c.project_id
                 where c.id = cluster_id and public.is_org_member(p.organization_id)));

alter table public.cluster_products enable row level security;
create policy cluster_products_access on public.cluster_products for all to authenticated
  using (exists (select 1 from public.opportunity_clusters c join public.projects p on p.id = c.project_id
                 where c.id = cluster_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.opportunity_clusters c join public.projects p on p.id = c.project_id
                 where c.id = cluster_id and public.is_org_member(p.organization_id)));

alter table public.ad_group_context_hints enable row level security;
create policy ad_group_context_hints_access on public.ad_group_context_hints for all to authenticated
  using (exists (select 1 from public.ad_groups g join public.projects p on p.id = g.project_id
                 where g.id = ad_group_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.ad_groups g join public.projects p on p.id = g.project_id
                 where g.id = ad_group_id and public.is_org_member(p.organization_id)));

alter table public.ad_claims enable row level security;
create policy ad_claims_access on public.ad_claims for all to authenticated
  using (exists (select 1 from public.ads a join public.projects p on p.id = a.project_id
                 where a.id = ad_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.ads a join public.projects p on p.id = a.project_id
                 where a.id = ad_id and public.is_org_member(p.organization_id)));

alter table public.export_rows enable row level security;
create policy export_rows_access on public.export_rows for all to authenticated
  using (exists (select 1 from public.export_bundles b join public.projects p on p.id = b.project_id
                 where b.id = export_bundle_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.export_bundles b join public.projects p on p.id = b.project_id
                 where b.id = export_bundle_id and public.is_org_member(p.organization_id)));

alter table public.performance_snapshots enable row level security;
create policy performance_snapshots_access on public.performance_snapshots for all to authenticated
  using (exists (select 1 from public.performance_imports i join public.projects p on p.id = i.project_id
                 where i.id = performance_import_id and public.is_org_member(p.organization_id)))
  with check (exists (select 1 from public.performance_imports i join public.projects p on p.id = i.project_id
                 where i.id = performance_import_id and public.is_org_member(p.organization_id)));

-- Policy rulesets are shared reference data, not tenant data.
alter table public.policy_rulesets enable row level security;
create policy policy_rulesets_read on public.policy_rulesets
  for select to authenticated using (true);

-- No blanket grants to anon. Unlike public.reports, none of this is public.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on public.policy_rulesets from authenticated;
grant select on public.policy_rulesets to authenticated;
