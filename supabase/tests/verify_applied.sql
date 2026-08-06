-- Read-only verification that the canonical model migration actually applied.
--
-- Safe to run against production: it only reads the catalog. It writes nothing,
-- creates nothing, and touches no application data.
--
-- Paste into the Supabase SQL editor and run. Every row should read PASS.
-- Any FAIL row names exactly what is missing.

with expected_tables(name) as (
  values
    ('organizations'), ('organization_members'), ('projects'), ('ad_accounts'),
    ('campaign_versions'), ('external_entity_mappings'), ('source_artifacts'),
    ('source_snapshots'), ('evidence_items'), ('policy_rulesets'), ('policy_findings'),
    ('products'), ('product_variants'), ('landing_destinations'), ('customer_questions'),
    ('opportunity_clusters'), ('cluster_questions'), ('cluster_products'), ('context_hints'),
    ('conversion_sources'), ('conversion_events'), ('readiness_checks'), ('recommendations'),
    ('approvals'), ('campaigns'), ('ad_groups'), ('ad_group_context_hints'),
    ('creative_assets'), ('ads'), ('ad_claims'), ('export_bundles'), ('export_rows'),
    ('performance_imports'), ('performance_snapshots'), ('performance_daily_facts'),
    ('diagnoses'), ('experiments'), ('change_proposals'), ('change_events')
),
expected_enums(name) as (
  values
    ('project_state'), ('evidence_label'), ('readiness_status'), ('severity'),
    ('user_decision'), ('approval_gate'), ('approval_decision'), ('resource_status'),
    ('bidding_type'), ('billing_event_type'), ('creative_type'), ('review_status'),
    ('campaign_mode'), ('decision_stage'), ('policy_classification'),
    ('data_sufficiency'), ('performance_import_kind'), ('entity_kind')
),
expected_constraints(name) as (
  values
    ('conversion_campaign_has_an_event'), ('chat_card_is_complete'),
    ('fact_requires_a_source'), ('measured_frequency_has_a_value'),
    ('feed_matches_mode'), ('end_after_start')
),
live_tables as (
  select c.relname, c.relrowsecurity
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
),
checks as (
  -- 1. every expected table exists
  select 1 as ord, 'tables created' as check_name,
         case when count(*) = 0 then 'PASS' else 'FAIL' end as status,
         case when count(*) = 0 then (select count(*)::text || ' of 39 present' from expected_tables e join live_tables l on l.relname = e.name)
              else 'missing: ' || string_agg(name, ', ') end as detail
  from (select name from expected_tables except select relname from live_tables) missing

  union all
  -- 2. RLS is on for every one of them
  select 2, 'row level security enabled',
         case when count(*) = 0 then 'PASS' else 'FAIL' end,
         case when count(*) = 0 then 'all 39 tables protected'
              else 'RLS OFF on: ' || string_agg(relname, ', ') end
  from live_tables l
  where l.relname in (select name from expected_tables) and not l.relrowsecurity

  union all
  -- 3. each has at least one policy (RLS on with no policy denies everything)
  select 3, 'policies present',
         case when count(*) = 0 then 'PASS' else 'FAIL' end,
         case when count(*) = 0 then 'every table has at least one policy'
              else 'no policy on: ' || string_agg(name, ', ') end
  from expected_tables e
  where not exists (
    select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = e.name
  )

  union all
  -- 4. enums
  select 4, 'enum types created',
         case when count(*) = 0 then 'PASS' else 'FAIL' end,
         case when count(*) = 0 then 'all 18 enums present'
              else 'missing: ' || string_agg(name, ', ') end
  from (
    select name from expected_enums
    except
    select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typtype = 'e'
  ) missing_enums

  union all
  -- 5. the constraints that carry the product rules
  select 5, 'product-rule constraints',
         case when count(*) = 0 then 'PASS' else 'FAIL' end,
         case when count(*) = 0 then 'all 6 present'
              else 'missing: ' || string_agg(name, ', ') end
  from (
    select name from expected_constraints
    except
    select conname from pg_constraint
  ) missing_constraints

  union all
  -- 6. locked versions are immutable
  select 6, 'locked-version immutability trigger',
         case when count(*) = 1 then 'PASS' else 'FAIL' end,
         case when count(*) = 1 then 'campaign_versions_immutable_when_locked installed'
              else 'trigger NOT installed - locked versions are editable' end
  from pg_trigger where tgname = 'campaign_versions_immutable_when_locked'

  union all
  -- 7. the RLS helper every policy depends on
  select 7, 'is_org_member() helper',
         case when count(*) = 1 then 'PASS' else 'FAIL' end,
         case when count(*) = 1 then 'installed' else 'MISSING - every policy will error' end
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'is_org_member'

  union all
  -- 8. nothing new is exposed to anonymous users
  select 8, 'no anon grants on new tables',
         case when count(*) = 0 then 'PASS' else 'FAIL' end,
         case when count(*) = 0 then 'anon has no access to any new table'
              else 'anon can reach: ' || string_agg(distinct table_name, ', ') end
  from information_schema.role_table_grants
  where grantee = 'anon' and table_schema = 'public'
    and table_name in (select name from expected_tables)

  union all
  -- 9. the pre-existing report flow is untouched
  select 9, 'public.reports intact',
         case when count(*) = 8 then 'PASS' else 'FAIL' end,
         count(*)::text || ' columns (expected 8)'
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports'
)
select check_name, status, detail from checks order by ord;
