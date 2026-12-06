-- Bulk texts in groups (6 Dec 2026, owner: "someone ... sent like 70,000 messages ... not even up to 12 hours ... check the
-- API for bulk"). Vynfy's send takes a list of numbers in one request and queues and reports each number itself, so a send
-- can go out in groups: batch_size numbers in one request, one group every gap_seconds (50 a minute by default on the page).
-- Every number still has its own sms_queue row (kind 'bulk', the same dedupe key as before) and its own service_sms record
-- (all with the group's job id), so the checks before each text, sent / delivered per number, refusals, the self-pause and
-- the carry-on after a top-up all work as before. A group is the sms_queue rows sharing sms_queue.batch; only service-pay's
-- group path (bulk_sms_claim_group) picks those, never the one-text-at-a-time claim. batch_size 1 is the old way (no batch,
-- one text every gap_seconds).
--
-- Guards:
--   * a group is never bigger than the credits Vynfy last said we have (sms_settings.credits_remaining, when under an hour
--     old), so a top-up that runs short ends the send on the last texts instead of refusing a whole group;
--   * if fewer than 70% of the texts with a final report were delivered (at least 50 reports, counted since the send started
--     or last slowed), the group size halves by itself and the master account is told ("Bulk text slowed down"); at 1 it is
--     the old one-at-a-time way.

alter table phase1.sms_queue add column if not exists batch text;
create index if not exists sms_queue_batch_pending_idx on phase1.sms_queue (batch) where batch is not null and status = 'pending';
alter table phase1.sms_campaigns add column if not exists batch_size int not null default 1;
alter table phase1.sms_campaigns add column if not exists slowed_at timestamptz;
alter table phase1.sms_campaigns drop constraint if exists sms_campaigns_batch_size_check;
alter table phase1.sms_campaigns add constraint sms_campaigns_batch_size_check check (batch_size between 1 and 200);

-- The one-at-a-time claim, unchanged except that it never takes a row that belongs to a group.
create or replace function phase1.service_outbox_claim()
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v jsonb; q jsonb; s phase1.sms_settings;
begin
  perform phase1.service_sweep();
  select * into s from phase1.sms_settings where id = true;
  with picked as (update phase1.service_outbox x set attempts = attempts + 1, claimed_until = now() + interval '4 minutes'
    where x.status = 'pending' and x.attempts < 3 and (x.claimed_until is null or x.claimed_until < now()) returning x.order_id)
  select coalesce(jsonb_agg(phase1.service_order_json(o) || jsonb_build_object('id', o.id, 'email', coalesce(o.guest_email, (select email from auth.users u where u.id = o.user_id)), 'user_id', o.user_id)), '[]'::jsonb) into v
  from picked join phase1.service_orders o on o.id = picked.order_id;
  with due as (select x.id from phase1.sms_queue x
    where x.status = 'pending' and x.batch is null and x.attempts < 3 and (x.claimed_until is null or x.claimed_until < now()) and (x.not_before is null or x.not_before <= now())
    order by coalesce(x.not_before, x.created_at), x.id limit 3 for update skip locked),
  picked as (update phase1.sms_queue x set attempts = attempts + 1, claimed_until = now() + interval '4 minutes' from due where x.id = due.id returning x.id, x.phone, x.message, x.sender)
  select coalesce(jsonb_agg(to_jsonb(picked)), '[]'::jsonb) into q from picked;
  return jsonb_build_object('deliver', v, 'queue', q,
    'sms', jsonb_build_object('enabled', coalesce(s.services_enabled, false), 'sender', coalesce(s.services_sender, 'Dyservice')),
    'check', coalesce((select jsonb_agg(o.pay_reference) from phase1.service_orders o where o.paid_at is null and o.pay_reference is not null and o.status in ('awaiting_payment','expired') and o.created_at between now() - interval '3 hours' and now() - interval '90 seconds'), '[]'::jsonb));
end $$;

-- Refused numbers go back in the line, but never one whose group got no clear answer (it may have been sent).
create or replace function phase1.bulk_sms_requeue_refused(p_campaign uuid)
returns int language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_n int;
begin
  with refused as (
    select n.id as nid, q.id as qid from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id
    where n.campaign_id = p_campaign and q.status = 'failed' and q.result is distinct from 'unclear'
      and not exists (select 1 from phase1.service_sms s where s.queue_id = q.id and s.accepted)
  ), renamed as (
    update phase1.sms_queue q set dedupe_key = q.dedupe_key || ':refused:' || q.id from refused r where q.id = r.qid returning q.id
  )
  update phase1.sms_campaign_numbers n set queue_id = null, queued_at = null from refused r where n.id = r.nid;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- One group, held for 4 minutes like any queued text, so two runs can never send it twice.
create or replace function phase1.bulk_sms_claim_group()
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_batch text; q jsonb;
begin
  select x.batch into v_batch from phase1.sms_queue x
   where x.batch is not null and x.status = 'pending' and x.attempts < 3 and (x.claimed_until is null or x.claimed_until < now()) and (x.not_before is null or x.not_before <= now())
   order by x.id limit 1 for update skip locked;
  if v_batch is null then return null; end if;
  with picked as (update phase1.sms_queue x set attempts = attempts + 1, claimed_until = now() + interval '4 minutes'
     where x.batch = v_batch and x.status = 'pending' and x.attempts < 3 and (x.claimed_until is null or x.claimed_until < now())
     returning x.id, x.phone, x.message, x.sender)
  select jsonb_agg(to_jsonb(picked) order by picked.id) into q from picked;
  return jsonb_build_object('batch', v_batch, 'rows', coalesce(q, '[]'::jsonb));
end $$;

-- What sms_queue_done does, for every row of a group at once. 'unclear' (no clear answer from the provider: it may have
-- taken the group) is final at once and never sent again by itself, not even by the carry-on after a top-up.
create or replace function phase1.bulk_sms_group_done(p_ids bigint[], p_result text)
returns void language sql security definer set search_path to 'phase1', 'public' as $$
  update phase1.sms_queue set status = case when p_result = 'sent' then 'sent' when p_result = 'unclear' or attempts >= 3 then 'failed' else 'pending' end,
    result = p_result, sent_at = now(), claimed_until = null where id = any(p_ids) $$;

-- Delivery reports for many texts in one call: [{id, delivery, reason, raw}].
create or replace function phase1.service_sms_report_many(p_rows jsonb)
returns int language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare x jsonb; n int := 0;
begin
  for x in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    perform phase1.service_sms_report((x->>'id')::bigint, x->>'delivery', x->>'reason', x->'raw');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function phase1.bulk_sms_drip()
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare c phase1.sms_campaigns; r phase1.sms_campaign_numbers; h int := extract(hour from now() at time zone 'Africa/Accra');
        v_reason text; v_qid bigint; v_skips int := 0; v_try boolean := false; v_size int; v_got int := 0; v_batch text; v_none boolean := false;
        v_credits int; v_cred_at timestamptz; v_ok int; v_bad int; v_new int;
begin
  select * into c from phase1.sms_campaigns where status in ('running', 'paused') order by created_at limit 1 for update skip locked;
  if not found then
    if not exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then
      perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'bulk-sms-drip';
      return 'idle';
    end if;
    return 'busy';
  end if;
  if c.status = 'paused' then
    if c.pause_reason is distinct from 'refused' then return 'paused'; end if;
    if exists (select 1 from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
               where n.campaign_id = c.id and s.accepted and s.sent_at > coalesce(c.paused_at, c.created_at)) then
      perform phase1.bulk_sms_requeue_refused(c.id);
      update phase1.sms_campaigns set status = 'running', pause_reason = null, resumed_at = now(), next_at = now(), updated_at = now() where id = c.id;
      perform phase1.bulk_sms_alert_masters('bulk_continued:' || c.id || ':' || extract(epoch from now())::bigint, 'Bulk text continued',
        'The SMS provider is taking texts again, so the bulk text carries on from where it stopped.');
      return 'continued';
    end if;
    if h < c.from_hour or h >= c.to_hour or c.next_at > now() then return 'paused_waiting'; end if;
    if exists (select 1 from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id
               where n.campaign_id = c.id and q.status = 'pending') then return 'paused_retrying'; end if;
    perform phase1.bulk_sms_requeue_refused(c.id);
    v_try := true;
  else
    if h < c.from_hour or h >= c.to_hour then return 'outside_hours'; end if;
    if c.next_at > now() then return 'gap'; end if;
    if exists (select 1 from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id
               where n.campaign_id = c.id and q.status = 'pending' and q.attempts = 0) then return 'waiting'; end if;
    if (select count(*) from (select s.accepted from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
                              where n.campaign_id = c.id and s.sent_at > coalesce(c.resumed_at, c.created_at)
                              order by s.id desc limit 5) z where not z.accepted) >= 5 then
      update phase1.sms_campaigns set status = 'paused', pause_reason = 'refused', paused_at = now(), next_at = now() + interval '10 minutes', updated_at = now() where id = c.id;
      perform phase1.bulk_sms_alert_masters('bulk_paused:' || c.id || ':' || extract(epoch from now())::bigint, 'Bulk text paused',
        'The SMS provider refused 5 texts in a row, most likely no credits left. Top up Vynfy: it tries again every 10 minutes and carries on by itself. You can also press Resume on Admin > SMS > Bulk texts.');
      return 'auto_paused';
    end if;
    -- Groups: fewer than 70% of the reported texts delivered (50 reports at least) and the group size halves.
    if c.batch_size > 1 then
      select count(*) filter (where s.delivery = 'delivered'), count(*) filter (where s.delivery = 'not_delivered') into v_ok, v_bad
        from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
       where n.campaign_id = c.id and s.accepted and s.sent_at > coalesce(c.slowed_at, c.created_at);
      if v_ok + v_bad >= 50 and v_ok < 0.7 * (v_ok + v_bad) then
        v_new := greatest(1, c.batch_size / 2);
        update phase1.sms_campaigns set batch_size = v_new, slowed_at = now(), updated_at = now() where id = c.id;
        perform phase1.bulk_sms_alert_masters('bulk_slowed:' || c.id || ':' || extract(epoch from now())::bigint, 'Bulk text slowed down',
          'Only ' || round(100.0 * v_ok / (v_ok + v_bad)) || '% of the texts reported so far were delivered, so it now sends ' ||
          case when v_new = 1 then 'one text at a time.' else v_new || ' at a time.' end);
        c.batch_size := v_new;
      end if;
    end if;
  end if;
  v_size := case when v_try then 1 else greatest(1, c.batch_size) end;
  -- Never a group bigger than the credits Vynfy last told us about.
  select s.credits_remaining, s.credits_updated_at into v_credits, v_cred_at from phase1.sms_settings s where s.id = true;
  if v_size > 1 and v_credits is not null and v_cred_at > now() - interval '1 hour' then v_size := greatest(1, least(v_size, v_credits)); end if;
  loop
    exit when v_got >= v_size;
    select * into r from phase1.sms_campaign_numbers where campaign_id = c.id and queue_id is null and skipped is null order by id limit 1 for update skip locked;
    if not found then v_none := true; exit; end if;
    v_reason := phase1.bulk_sms_skip_for(c, r.p9);
    if v_reason is not null then
      update phase1.sms_campaign_numbers set skipped = v_reason where id = r.id;
      v_skips := v_skips + 1;
      exit when v_skips >= 500;
      continue;
    end if;
    -- A group's rows share a batch key (unique per group); a one-text send has none and goes the old way.
    if v_batch is null and c.batch_size > 1 and not v_try then
      v_batch := 'bulkgrp:' || c.id || ':' || r.id || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    end if;
    insert into phase1.sms_queue (kind, phone, message, sender, dedupe_key, batch)
      values ('bulk', r.phone, c.message, c.sender, 'bulk:' || c.id || ':' || r.p9, v_batch)
      on conflict (dedupe_key) do nothing returning id into v_qid;
    if v_qid is null then select id into v_qid from phase1.sms_queue where dedupe_key = 'bulk:' || c.id || ':' || r.p9; end if;
    update phase1.sms_campaign_numbers set queue_id = v_qid, queued_at = now() where id = r.id;
    v_got := v_got + 1;
  end loop;
  if v_got = 0 then
    if not v_none then return 'skipped'; end if;
    if v_try then return 'paused_nothing_to_try'; end if;
    if not exists (select 1 from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id where n.campaign_id = c.id and q.status = 'pending') then
      update phase1.sms_campaigns set status = 'done', finished_at = now(), updated_at = now() where id = c.id;
      return 'done';
    end if;
    return 'last_ones_going';
  end if;
  update phase1.sms_campaigns set next_at = now() + case when v_try then interval '10 minutes' else make_interval(secs => c.gap_seconds) end, updated_at = now() where id = c.id;
  perform net.http_post(url := 'https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/service-pay', body := '{"action":"run"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-yiego-internal-secret', (select value from phase1.internal_secrets where key = 'cron')),
    timeout_milliseconds := 30000);
  return case when v_try then 'paused_trying_one' when v_got > 1 then 'queued_' || v_got else 'queued' end;
end $$;

-- The start takes the group size (1 = one at a time, as before; the page sends 50 or 100 with a 60-second gap).
drop function if exists phase1.admin_bulk_sms_begin(text, text, text, jsonb, int, int, int);
create or replace function phase1.admin_bulk_sms_begin(p_message text, p_sender text, p_audience text, p_filters jsonb, p_gap int default 30, p_from_hour int default 8, p_to_hour int default 20, p_batch int default 1)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_msg text := btrim(coalesce(p_message, '')); v_problem text; v_id uuid; v_n int; v_f jsonb; v_most boolean;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  v_problem := phase1.bulk_sms_text_problem(v_msg);
  if v_problem is not null then raise exception 'text_problem:%', v_problem; end if;
  if p_sender is null or not (p_sender = any (phase1.bulk_sms_senders())) then raise exception 'sender_unknown'; end if;
  if p_audience is null or p_audience not in ('own_customers', 'agents') then raise exception 'audience_unknown'; end if;
  v_f := phase1.bulk_sms_clean_filters(p_audience, p_filters);
  v_most := p_audience = 'own_customers' and coalesce(v_f->>'order_by', 'most_orders') = 'most_orders';
  if p_gap is null or p_gap < 10 or p_gap > 600 then raise exception 'gap_invalid'; end if;
  if p_batch is null or p_batch < 1 or p_batch > 200 then raise exception 'batch_invalid'; end if;
  if p_batch > 1 and p_gap < 30 then raise exception 'gap_invalid'; end if;
  if p_from_hour is null or p_to_hour is null or p_from_hour < 0 or p_to_hour > 24 or p_to_hour <= p_from_hour then raise exception 'hours_invalid'; end if;
  if exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then raise exception 'one_already_running'; end if;
  insert into phase1.sms_campaigns (message, sender, audience, filters, gap_seconds, from_hour, to_hour, batch_size, created_by)
    values (v_msg, p_sender, p_audience, v_f, p_gap, p_from_hour, p_to_hour, p_batch, auth.uid()) returning id into v_id;
  insert into phase1.sms_campaign_numbers (campaign_id, phone, p9)
    select v_id, a.phone, a.p9 from phase1.bulk_sms_people(p_audience, v_f) a
    order by case when v_most then a.orders end desc nulls last, case when v_most then a.spent end desc nulls last, a.last_at desc nulls last, a.p9
    on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'no_numbers'; end if;
  update phase1.sms_campaigns set total = v_n where id = v_id;
  perform phase1.bulk_sms_timer_on();
  return v_id;
end $$;

revoke execute on function phase1.bulk_sms_claim_group(), phase1.bulk_sms_group_done(bigint[], text), phase1.service_sms_report_many(jsonb) from public, anon, authenticated;
revoke execute on function phase1.admin_bulk_sms_begin(text, text, text, jsonb, int, int, int, int) from public, anon;
grant execute on function phase1.admin_bulk_sms_begin(text, text, text, jsonb, int, int, int, int) to authenticated;
