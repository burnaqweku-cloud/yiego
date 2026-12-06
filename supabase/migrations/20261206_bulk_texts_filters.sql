-- Bulk texts: filters (6 Dec 2026, owner: "What if number that bought from us for just for one time they never buy
-- again? ... I want it like fully detailed."). Two audiences:
--   own_customers  everyone with an order delivered on our own site (bulk_sms_audience: never agents, store customers,
--                  admins, or a number with an order on its way), narrowed by: times bought (min/max), last bought
--                  within / not for N days, first bought since a date, network bought, total spent, account or guest.
--   agents         main agents by plan status: active, lapsed (plan ran out) or awaiting_payment (approved, never paid).
--                  Never sub-agents (they only know their parent's store) or admins.
-- Both can leave out anyone our texts reached (sms_queue, sent) in the last N days. The page previews the exact list
-- (admin_bulk_sms_preview) and the send snapshots it (admin_bulk_sms_begin), most recent buyers first. Just before each
-- text the number is checked again (bulk_sms_skip_for): still not an agent / no order on its way; for "once only" and
-- "not bought for N days" sends, not bought again since the send started; for agents, still in the chosen group.

alter table phase1.sms_campaigns add column if not exists filters jsonb not null default '{}'::jsonb;

-- Only known filters with sane values; anything else is refused as filters_invalid.
create or replace function phase1.bulk_sms_clean_filters(p_audience text, p_filters jsonb)
returns jsonb language plpgsql immutable set search_path to 'phase1', 'public' as $$
declare f jsonb := case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end; o jsonb := '{}'::jsonb;
        k text; lim numeric; n numeric; nets text[];
begin
  begin
    if nullif(f->>'skip_texted_days', '') is not null then
      n := (f->>'skip_texted_days')::numeric;
      if n < 1 or n > 365 or n <> trunc(n) then raise exception 'bad'; end if;
      o := o || jsonb_build_object('skip_texted_days', n::int);
    end if;
    if p_audience = 'agents' then
      o := o || jsonb_build_object('agent_status', coalesce(nullif(f->>'agent_status', ''), 'active'));
      if (o->>'agent_status') not in ('active', 'lapsed', 'awaiting_payment') then raise exception 'bad'; end if;
      return o;
    end if;
    foreach k in array array['min_orders', 'max_orders', 'last_within_days', 'last_before_days'] loop
      if nullif(f->>k, '') is not null then
        n := (f->>k)::numeric; lim := case when k like '%orders' then 100000 else 3650 end;
        if n < 1 or n > lim or n <> trunc(n) then raise exception 'bad'; end if;
        o := o || jsonb_build_object(k, n::int);
      end if;
    end loop;
    if (o->>'min_orders')::int > (o->>'max_orders')::int then raise exception 'bad'; end if;
    if nullif(f->>'min_spent', '') is not null then
      n := (f->>'min_spent')::numeric;
      if n < 0 or n > 10000000 then raise exception 'bad'; end if;
      if n > 0 then o := o || jsonb_build_object('min_spent', round(n, 2)); end if;
    end if;
    if nullif(f->>'first_since', '') is not null then o := o || jsonb_build_object('first_since', (f->>'first_since')::date); end if;
    if jsonb_typeof(f->'networks') = 'array' then
      nets := array(select distinct lower(x) from jsonb_array_elements_text(f->'networks') x);
      if exists (select 1 from unnest(nets) x where x not in ('mtn', 'telecel', 'airteltigo')) then raise exception 'bad'; end if;
      if cardinality(nets) between 1 and 2 then o := o || jsonb_build_object('networks', to_jsonb(nets)); end if;
    end if;
    if coalesce(nullif(f->>'who', ''), 'any') not in ('any', 'account', 'guest') then raise exception 'bad'; end if;
    if f->>'who' in ('account', 'guest') then o := o || jsonb_build_object('who', f->>'who'); end if;
    return o;
  exception when others then
    raise exception 'filters_invalid';
  end;
end $$;

-- The people a send goes to, with what the page shows about each.
create or replace function phase1.bulk_sms_people(p_audience text, p_filters jsonb default '{}'::jsonb)
returns table (phone text, p9 text, orders int, spent numeric, first_at timestamptz, last_at timestamptz, networks text[], account boolean, agent_status text)
language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
#variable_conflict use_column
declare f jsonb := phase1.bulk_sms_clean_filters(p_audience, p_filters);
        v_min int := (f->>'min_orders')::int; v_max int := (f->>'max_orders')::int;
        v_within int := (f->>'last_within_days')::int; v_before int := (f->>'last_before_days')::int;
        v_since date := (f->>'first_since')::date; v_spent numeric := (f->>'min_spent')::numeric;
        v_who text := coalesce(f->>'who', 'any'); v_skip int := (f->>'skip_texted_days')::int;
        v_nets text[] := case when f ? 'networks' then array(select jsonb_array_elements_text(f->'networks')) end;
        v_status text := coalesce(f->>'agent_status', 'active');
begin
  if p_audience = 'own_customers' then
    return query
    with buys as (
      select right(regexp_replace(coalesce(case when o.user_id is not null then nullif(pr.phone, '') end, nullif(o.guest_phone, ''), o.recipient_phone, ''), '\D', '', 'g'), 9) as p9,
             o.user_id, o.amount, o.paid_at, lower(nw.name) as net
      from phase1.orders o left join phase1.profiles pr on pr.id = o.user_id left join phase1.networks nw on nw.id = o.network_id
      where o.agent_id is null and o.api_client_id is null and o.paid_at is not null and o.status::text = 'delivered'
    ), base as (select a.p9 from phase1.bulk_sms_audience('own_customers') a),
    texted as (
      select distinct right(regexp_replace(q.phone, '\D', '', 'g'), 9) as p9 from phase1.sms_queue q
      where v_skip is not null and q.status = 'sent' and q.sent_at > now() - make_interval(days => v_skip)
    ), per as (
      select b.p9, count(*)::int as orders, sum(b.amount) as spent, min(b.paid_at) as first_at, max(b.paid_at) as last_at,
             array_agg(distinct b.net) filter (where b.net is not null) as nets, bool_or(b.user_id is not null) as account
      from buys b join base on base.p9 = b.p9 group by b.p9
    )
    select '0' || per.p9, per.p9, per.orders, per.spent, per.first_at, per.last_at, per.nets, per.account, null::text from per
    where (v_min is null or per.orders >= v_min) and (v_max is null or per.orders <= v_max)
      and (v_within is null or per.last_at >= now() - make_interval(days => v_within))
      and (v_before is null or per.last_at < now() - make_interval(days => v_before))
      and (v_since is null or per.first_at >= v_since::timestamp at time zone 'Africa/Accra')
      and (v_spent is null or per.spent >= v_spent)
      and (v_who = 'any' or (v_who = 'account' and per.account) or (v_who = 'guest' and not per.account))
      and (v_nets is null or per.nets && v_nets)
      and not exists (select 1 from texted t where t.p9 = per.p9);
  elsif p_audience = 'agents' then
    return query
    with texted as (
      select distinct right(regexp_replace(q.phone, '\D', '', 'g'), 9) as p9 from phase1.sms_queue q
      where v_skip is not null and q.status = 'sent' and q.sent_at > now() - make_interval(days => v_skip)
    )
    select distinct on (x.p9) '0' || x.p9, x.p9, null::int, null::numeric, null::timestamptz, null::timestamptz, null::text[], true, x.status
    from (select right(regexp_replace(coalesce(nullif(a.contact_phone, ''), pr.phone, ''), '\D', '', 'g'), 9) as p9, a.status::text as status
          from phase1.agents a left join phase1.profiles pr on pr.id = a.user_id
          where a.parent_agent_id is null and a.status::text = v_status
            and not exists (select 1 from phase1.admin_users au where au.user_id = a.user_id)) x
    where x.p9 ~ '^[25][0-9]{8}$' and not exists (select 1 from texted t where t.p9 = x.p9)
    order by x.p9;
  else
    raise exception 'audience_unknown';
  end if;
end $$;

-- Checked just before each text of a send.
create or replace function phase1.bulk_sms_skip_for(p_campaign phase1.sms_campaigns, p_p9 text)
returns text language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
declare v text;
begin
  if p_campaign.audience = 'agents' then
    if not exists (select 1 from phase1.agents a left join phase1.profiles pr on pr.id = a.user_id
                   where a.parent_agent_id is null and a.status::text = coalesce(p_campaign.filters->>'agent_status', 'active')
                     and right(regexp_replace(coalesce(nullif(a.contact_phone, ''), pr.phone, ''), '\D', '', 'g'), 9) = p_p9) then
      return 'not_in_group_now';
    end if;
    return null;
  end if;
  v := phase1.bulk_sms_skip_reason(p_p9);
  if v is not null then return v; end if;
  if (p_campaign.filters ? 'max_orders' or p_campaign.filters ? 'last_before_days') and exists (
       select 1 from phase1.orders o left join phase1.profiles pr on pr.id = o.user_id
       where o.paid_at > p_campaign.created_at and o.agent_id is null and o.api_client_id is null
         and right(regexp_replace(coalesce(case when o.user_id is not null then nullif(pr.phone, '') end, nullif(o.guest_phone, ''), o.recipient_phone, ''), '\D', '', 'g'), 9) = p_p9) then
    return 'bought_since';
  end if;
  return null;
end $$;

create or replace function phase1.bulk_sms_drip()
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare c phase1.sms_campaigns; r phase1.sms_campaign_numbers; h int := extract(hour from now() at time zone 'Africa/Accra');
        v_reason text; v_qid bigint; v_skips int := 0;
begin
  select * into c from phase1.sms_campaigns where status in ('running', 'paused') order by created_at limit 1 for update skip locked;
  if not found then
    if not exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then
      perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'bulk-sms-drip';
      return 'idle';
    end if;
    return 'busy';
  end if;
  if c.status = 'paused' then return 'paused'; end if;
  if h < c.from_hour or h >= c.to_hour then return 'outside_hours'; end if;
  if c.next_at > now() then return 'gap'; end if;
  if exists (select 1 from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id
             where n.campaign_id = c.id and q.status = 'pending' and q.attempts = 0) then return 'waiting'; end if;
  loop
    select * into r from phase1.sms_campaign_numbers where campaign_id = c.id and queue_id is null and skipped is null order by id limit 1 for update skip locked;
    if not found then
      if not exists (select 1 from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id where n.campaign_id = c.id and q.status = 'pending') then
        update phase1.sms_campaigns set status = 'done', finished_at = now(), updated_at = now() where id = c.id;
        return 'done';
      end if;
      return 'last_ones_going';
    end if;
    v_reason := phase1.bulk_sms_skip_for(c, r.p9);
    exit when v_reason is null;
    update phase1.sms_campaign_numbers set skipped = v_reason where id = r.id;
    v_skips := v_skips + 1;
    if v_skips >= 25 then return 'skipped'; end if;
  end loop;
  insert into phase1.sms_queue (kind, phone, message, sender, dedupe_key)
    values ('bulk', r.phone, c.message, c.sender, 'bulk:' || c.id || ':' || r.p9)
    on conflict (dedupe_key) do nothing returning id into v_qid;
  if v_qid is null then select id into v_qid from phase1.sms_queue where dedupe_key = 'bulk:' || c.id || ':' || r.p9; end if;
  update phase1.sms_campaign_numbers set queue_id = v_qid, queued_at = now() where id = r.id;
  update phase1.sms_campaigns set next_at = now() + make_interval(secs => c.gap_seconds), updated_at = now() where id = c.id;
  perform net.http_post(url := 'https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/service-pay', body := '{"action":"run"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-yiego-internal-secret', (select value from phase1.internal_secrets where key = 'cron')),
    timeout_milliseconds := 30000);
  return 'queued';
end $$;

create or replace function phase1.admin_bulk_sms_setup()
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  return jsonb_build_object('senders', to_jsonb(phase1.bulk_sms_senders()),
    'audiences', jsonb_build_array(
      jsonb_build_object('id', 'own_customers', 'count', (select count(*) from phase1.bulk_sms_audience('own_customers'))),
      jsonb_build_object('id', 'agents', 'count', (select count(*) from phase1.bulk_sms_people('agents', '{"agent_status":"active"}'::jsonb)),
        'counts', (select jsonb_object_agg(s, (select count(*) from phase1.bulk_sms_people('agents', jsonb_build_object('agent_status', s))))
                   from unnest(array['active', 'lapsed', 'awaiting_payment']) s))));
end $$;

-- The exact list a send with these filters would go to (count + a page of rows, most recent buyers first).
create or replace function phase1.admin_bulk_sms_preview(p_audience text, p_filters jsonb, p_limit int default 20, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
declare v_f jsonb;
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  if p_audience not in ('own_customers', 'agents') then raise exception 'audience_unknown'; end if;
  v_f := phase1.bulk_sms_clean_filters(p_audience, p_filters);
  return (
    with p as (select * from phase1.bulk_sms_people(p_audience, v_f))
    select jsonb_build_object('count', (select count(*) from p), 'filters', v_f,
      'rows', coalesce((select jsonb_agg(to_jsonb(x) - 'p9' order by x.last_at desc nulls last, x.phone)
        from (select * from p order by last_at desc nulls last, phone limit least(greatest(coalesce(p_limit, 20), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb)));
end $$;

create or replace function phase1.admin_bulk_sms_begin(p_message text, p_sender text, p_audience text, p_filters jsonb, p_gap int default 30, p_from_hour int default 8, p_to_hour int default 20)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_msg text := btrim(coalesce(p_message, '')); v_problem text; v_id uuid; v_n int; v_f jsonb;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  v_problem := phase1.bulk_sms_text_problem(v_msg);
  if v_problem is not null then raise exception 'text_problem:%', v_problem; end if;
  if p_sender is null or not (p_sender = any (phase1.bulk_sms_senders())) then raise exception 'sender_unknown'; end if;
  if p_audience is null or p_audience not in ('own_customers', 'agents') then raise exception 'audience_unknown'; end if;
  v_f := phase1.bulk_sms_clean_filters(p_audience, p_filters);
  if p_gap is null or p_gap < 10 or p_gap > 600 then raise exception 'gap_invalid'; end if;
  if p_from_hour is null or p_to_hour is null or p_from_hour < 0 or p_to_hour > 24 or p_to_hour <= p_from_hour then raise exception 'hours_invalid'; end if;
  if exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then raise exception 'one_already_running'; end if;
  insert into phase1.sms_campaigns (message, sender, audience, filters, gap_seconds, from_hour, to_hour, created_by)
    values (v_msg, p_sender, p_audience, v_f, p_gap, p_from_hour, p_to_hour, auth.uid()) returning id into v_id;
  insert into phase1.sms_campaign_numbers (campaign_id, phone, p9)
    select v_id, a.phone, a.p9 from phase1.bulk_sms_people(p_audience, v_f) a order by a.last_at desc nulls last, a.p9 on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'no_numbers'; end if;
  update phase1.sms_campaigns set total = v_n where id = v_id;
  perform phase1.bulk_sms_timer_on();
  return v_id;
end $$;

-- Older copies of the page: the same send with no filters.
create or replace function phase1.admin_bulk_sms_start(p_message text, p_sender text, p_audience text, p_gap int default 30, p_from_hour int default 8, p_to_hour int default 20)
returns uuid language sql security definer set search_path to 'phase1', 'public' as $$
  select phase1.admin_bulk_sms_begin(p_message, p_sender, p_audience, '{}'::jsonb, p_gap, p_from_hour, p_to_hour);
$$;

revoke execute on function phase1.bulk_sms_people(text, jsonb), phase1.bulk_sms_skip_for(phase1.sms_campaigns, text) from public, anon, authenticated;
revoke execute on function phase1.admin_bulk_sms_preview(text, jsonb, int, int), phase1.admin_bulk_sms_begin(text, text, text, jsonb, int, int, int) from public, anon;
grant execute on function phase1.admin_bulk_sms_preview(text, jsonb, int, int), phase1.admin_bulk_sms_begin(text, text, text, jsonb, int, int, int) to authenticated, service_role;
