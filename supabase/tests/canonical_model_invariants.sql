\set ON_ERROR_STOP on
set client_min_messages to notice;

-- Seed a minimal tenant graph (as superuser, so RLS is bypassed for setup).
insert into public.organizations (id, name) values ('11111111-1111-1111-1111-111111111111','Acme');
insert into public.projects (id, organization_id, name, currency, timezone)
  values ('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','Dermasuri','USD','America/Los_Angeles');
insert into public.campaign_versions (id, project_id, version_number)
  values ('33333333-3333-3333-3333-333333333333','22222222-2222-2222-2222-222222222222',1);

do $$
declare failures text[] := '{}';
  procedure_ok boolean;
begin
  -- 1. A locked campaign version cannot be modified.
  update public.campaign_versions set locked_at = now() where id='33333333-3333-3333-3333-333333333333';
  begin
    update public.campaign_versions set label='tampered' where id='33333333-3333-3333-3333-333333333333';
    failures := array_append(failures, 'locked campaign_version was modifiable');
  exception when restrict_violation then null;
  end;
  begin
    delete from public.campaign_versions where id='33333333-3333-3333-3333-333333333333';
    failures := array_append(failures, 'locked campaign_version was deletable');
  exception when restrict_violation then null;
  end;

  -- 2. A conversion campaign cannot exist without a conversion event.
  begin
    insert into public.campaigns (project_id, name, bidding_type)
      values ('22222222-2222-2222-2222-222222222222','Conversion no event','conversions');
    failures := array_append(failures, 'conversion campaign accepted without an event');
  exception when check_violation then null;
  end;

  -- 3. Budget below one whole currency unit is rejected.
  begin
    insert into public.campaigns (project_id, name, lifetime_budget_micros)
      values ('22222222-2222-2222-2222-222222222222','Too cheap', 999999);
    failures := array_append(failures, 'sub-minimum lifetime budget accepted');
  exception when check_violation then null;
  end;

  -- 4. A standard campaign must not carry a product feed id.
  begin
    insert into public.campaigns (project_id, name, mode, product_feed_id)
      values ('22222222-2222-2222-2222-222222222222','Standard with feed','standard','feed_1');
    failures := array_append(failures, 'standard campaign accepted a product feed id');
  exception when check_violation then null;
  end;

  -- 5. Names shorter than 3 characters are rejected.
  begin
    insert into public.campaigns (project_id, name) values ('22222222-2222-2222-2222-222222222222','ab');
    failures := array_append(failures, 'two-character campaign name accepted');
  exception when check_violation then null;
  end;

  -- Valid campaign for the rest of the checks; must default to paused.
  insert into public.campaigns (id, project_id, name)
    values ('44444444-4444-4444-4444-444444444444','22222222-2222-2222-2222-222222222222','Summer 2026');
  if (select status from public.campaigns where id='44444444-4444-4444-4444-444444444444') <> 'paused' then
    failures := array_append(failures, 'new campaign did not default to paused');
  end if;

  -- 6. Ad group bid must be at least 1 micro.
  begin
    insert into public.ad_groups (project_id, campaign_id, name, billing_event_type, max_bid_micros, currency)
      values ('22222222-2222-2222-2222-222222222222','44444444-4444-4444-4444-444444444444','Zero bid','click',0,'USD');
    failures := array_append(failures, 'zero bid accepted');
  exception when check_violation then null;
  end;

  insert into public.ad_groups (id, project_id, campaign_id, name, billing_event_type, max_bid_micros, currency)
    values ('55555555-5555-5555-5555-555555555555','22222222-2222-2222-2222-222222222222','44444444-4444-4444-4444-444444444444','Bike commuter bags','click',4000000,'USD');
  if (select status from public.ad_groups where id='55555555-5555-5555-5555-555555555555') <> 'paused' then
    failures := array_append(failures, 'new ad group did not default to paused');
  end if;

  -- 7. Ad title over 50 characters is rejected.
  begin
    insert into public.ads (project_id, ad_group_id, name, title, body, target_url)
      values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','Long title', repeat('x',51),'body','https://x.com');
    failures := array_append(failures, '51-character ad title accepted');
  exception when check_violation then null;
  end;

  -- 8. Ad body over 100 characters is rejected.
  begin
    insert into public.ads (project_id, ad_group_id, name, title, body, target_url)
      values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','Long body','Title here', repeat('y',101),'https://x.com');
    failures := array_append(failures, '101-character ad body accepted');
  exception when check_violation then null;
  end;

  -- 9. A chat card without a destination is rejected.
  begin
    insert into public.ads (project_id, ad_group_id, name, title, body)
      values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','No link','Title here','Body here');
    failures := array_append(failures, 'chat card accepted without a target url');
  exception when check_violation then null;
  end;

  insert into public.ads (project_id, ad_group_id, name, title, body, target_url)
    values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','Suggested ad','We Do Exfoliation Better','Reveal softer, smoother skin with our exfoliating glove.','https://www.dermasuri.com/');

  -- 10. At most one non-archived product template ad per ad group.
  insert into public.ads (project_id, ad_group_id, name, creative_type)
    values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','Template A','product_ad_template');
  begin
    insert into public.ads (project_id, ad_group_id, name, creative_type)
      values ('22222222-2222-2222-2222-222222222222','55555555-5555-5555-5555-555555555555','Template B','product_ad_template');
    failures := array_append(failures, 'second product template ad accepted in the same ad group');
  exception when unique_violation then null;
  end;

  -- 11. A rejection must carry a reason.
  begin
    insert into public.approvals (project_id, gate, decision, approver_id, approver_name)
      values ('22222222-2222-2222-2222-222222222222','company_product_truth','rejected', gen_random_uuid(),'Alice');
    failures := array_append(failures, 'rejection accepted without a reason');
  exception when check_violation then null;
  end;

  -- 12. A fact must point at a source.
  begin
    insert into public.evidence_items (project_id, label, statement)
      values ('22222222-2222-2222-2222-222222222222','fact','Prices start at $29');
    failures := array_append(failures, 'sourceless fact accepted');
  exception when check_violation then null;
  end;
  -- An inference legitimately has no source.
  insert into public.evidence_items (project_id, label, statement)
    values ('22222222-2222-2222-2222-222222222222','inference','Likely sells direct to consumer');
  insert into public.evidence_items (project_id, label, statement)
    values ('22222222-2222-2222-2222-222222222222','missing_information','Gross margin not provided');

  -- 13. A measured question frequency must have a number.
  begin
    insert into public.customer_questions (project_id, original_wording, frequency_is_measured)
      values ('22222222-2222-2222-2222-222222222222','Does this work on KP?', true);
    failures := array_append(failures, 'measured frequency accepted with no value');
  exception when check_violation then null;
  end;
  -- Unknown frequency is the honest default and must be allowed.
  insert into public.customer_questions (project_id, original_wording)
    values ('22222222-2222-2222-2222-222222222222','Does this work on keratosis pilaris?');

  -- 14. Duplicate performance imports of the same bytes are blocked.
  insert into public.source_artifacts (id, project_id, kind)
    values ('66666666-6666-6666-6666-666666666666','22222222-2222-2222-2222-222222222222','ads_manager_export');
  insert into public.performance_imports (project_id, kind, source_artifact_id, content_checksum)
    values ('22222222-2222-2222-2222-222222222222','daily_values','66666666-6666-6666-6666-666666666666','sha256:abc');
  begin
    insert into public.performance_imports (project_id, kind, source_artifact_id, content_checksum)
      values ('22222222-2222-2222-2222-222222222222','daily_values','66666666-6666-6666-6666-666666666666','sha256:abc');
    failures := array_append(failures, 'duplicate performance import accepted');
  exception when unique_violation then null;
  end;

  -- 15. The raw imported artifact cannot be deleted while an import cites it.
  begin
    delete from public.source_artifacts where id='66666666-6666-6666-6666-666666666666';
    failures := array_append(failures, 'raw import artifact was deletable');
  exception when foreign_key_violation then null;
  end;

  if array_length(failures,1) > 0 then
    raise exception 'INVARIANT FAILURES: %', array_to_string(failures, ' | ');
  end if;
  raise notice 'ALL INVARIANTS HELD';
end;
$$;

-- 16. Every new table has RLS enabled.
select case when count(*) = 0 then 'RLS OK'
            else 'RLS MISSING ON: ' || string_agg(relname, ', ') end as rls_check
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind='r' and not c.relrowsecurity and c.relname <> 'reports';

-- 17. The pre-existing reports table is untouched.
select case when count(*) = 8 then 'REPORTS TABLE INTACT' else 'REPORTS TABLE CHANGED' end
from information_schema.columns where table_schema='public' and table_name='reports';

select 'TABLES CREATED: ' || count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind='r';
