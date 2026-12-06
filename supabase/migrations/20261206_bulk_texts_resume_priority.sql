-- Bulk texts: carry on after the credits run out, and who goes first (6 Dec 2026, owner: "if the SMS finish, it should
-- stop ... whenever we credit or buy another SMS, then it should go ... continue from where we stop"; "the people who
-- has bought the most order, the SMS will go to them first").
--
-- Topping up while a send runs needs nothing: Vynfy simply keeps taking texts. When the credits run out, Vynfy refuses
-- texts (a refused text costs nothing); after 5 refusals in a row the send pauses itself (pause_reason 'refused',
-- paused_at) and the master account gets a phone alert. While paused like that, every 10 minutes inside the sending
-- hours it tries ONE text again. As soon as Vynfy takes any text of the send again (that try, or a retry of a refused
-- text), it carries on by itself from where it stopped and sends "Bulk text continued". Numbers that were refused are
-- put back in the line (bulk_sms_requeue_refused), so nobody is skipped because the credits ran out. Resume by hand
-- does the same. The 5-in-a-row count only looks at texts since the last resume (resumed_at), so old refusals never
-- pause it again.
--
-- Order: filters.order_by 'most_orders' (default: most orders first, then most spent, then most recent) or 'recent'
-- (most recent buyers first). The preview lists people in that order, and the send goes in that order.

alter table phase1.sms_campaigns add column if not exists paused_at timestamptz;
alter table phase1.sms_campaigns add column if not exists resumed_at timestamptz;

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
    if coalesce(nullif(f->>'order_by', ''), 'most_orders') not in ('most_orders', 'recent') then raise exception 'bad'; end if;
    o := o || jsonb_build_object('order_by', coalesce(nullif(f->>'order_by', ''), 'most_orders'));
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

-- Numbers of a send that Vynfy refused and never took go back in the line (the old queue row keeps its record under
-- a new key, so the number can be queued again in its turn).
create or replace function phase1.bulk_sms_requeue_refused(p_campaign uuid)
returns int language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_n int;
begin
  with refused as (
    select n.id as nid, q.id as qid from phase1.sms_campaign_numbers n join phase1.sms_queue q on q.id = n.queue_id
    where n.campaign_id = p_campaign and q.status = 'failed'
      and not exists (select 1 from phase1.service_sms s where s.queue_id = q.id and s.accepted)
  ), renamed as (
    update phase1.sms_queue q set dedupe_key = q.dedupe_key || ':refused:' || q.id from refused r where q.id = r.qid returning q.id
  )
  update phase1.sms_campaign_numbers n set queue_id = null, queued_at = null from refused r where n.id = r.nid;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function phase1.bulk_sms_alert_masters(p_key text, p_title text, p_body text)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare a record;
begin
  for a in select user_id from phase1.admin_users where is_active and role = 'master' loop
    perform phase1.push_enqueue('alert', left(p_key, 100) || ':' || a.user_id, p_title, p_body, '/admin/sms/bulk', null, null, a.user_id);
  end loop;
end $$;

create or replace function phase1.bulk_sms_drip()
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare c phase1.sms_campaigns; r phase1.sms_campaign_numbers; h int := extract(hour from now() at time zone 'Africa/Accra');
        v_reason text; v_qid bigint; v_skips int := 0; v_try boolean := false;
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
    -- Paused because Vynfy refused texts: once it takes any text of this send again, carry on by itself.
    if exists (select 1 from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
               where n.campaign_id = c.id and s.accepted and s.sent_at > coalesce(c.paused_at, c.created_at)) then
      perform phase1.bulk_sms_requeue_refused(c.id);
      update phase1.sms_campaigns set status = 'running', pause_reason = null, resumed_at = now(), next_at = now(), updated_at = now() where id = c.id;
      perform phase1.bulk_sms_alert_masters('bulk_continued:' || c.id || ':' || extract(epoch from now())::bigint, 'Bulk text continued',
        'The SMS provider is taking texts again, so the bulk text carries on from where it stopped.');
      return 'continued';
    end if;
    -- Otherwise try one text every 10 minutes, inside the sending hours, once nothing of this send is still going out.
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
    -- Five refusals in a row since the last resume: stop and tell the owner (Vynfy out of credits, or a sender problem).
    if (select count(*) from (select s.accepted from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
                              where n.campaign_id = c.id and s.sent_at > coalesce(c.resumed_at, c.created_at)
                              order by s.id desc limit 5) z where not z.accepted) >= 5 then
      update phase1.sms_campaigns set status = 'paused', pause_reason = 'refused', paused_at = now(), next_at = now() + interval '10 minutes', updated_at = now() where id = c.id;
      perform phase1.bulk_sms_alert_masters('bulk_paused:' || c.id || ':' || extract(epoch from now())::bigint, 'Bulk text paused',
        'The SMS provider refused 5 texts in a row, most likely no credits left. Top up Vynfy: it tries again every 10 minutes and carries on by itself. You can also press Resume on Admin > SMS > Bulk texts.');
      return 'auto_paused';
    end if;
  end if;
  loop
    select * into r from phase1.sms_campaign_numbers where campaign_id = c.id and queue_id is null and skipped is null order by id limit 1 for update skip locked;
    if not found then
      if v_try then return 'paused_nothing_to_try'; end if;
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
  update phase1.sms_campaigns set next_at = now() + case when v_try then interval '10 minutes' else make_interval(secs => c.gap_seconds) end, updated_at = now() where id = c.id;
  perform net.http_post(url := 'https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/service-pay', body := '{"action":"run"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-yiego-internal-secret', (select value from phase1.internal_secrets where key = 'cron')),
    timeout_milliseconds := 30000);
  return case when v_try then 'paused_trying_one' else 'queued' end;
end $$;

create or replace function phase1.admin_bulk_sms_set(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  if p_action = 'pause' then
    update phase1.sms_campaigns set status = 'paused', pause_reason = null, paused_at = now(), updated_at = now() where id = p_id and status = 'running';
  elsif p_action = 'resume' then
    update phase1.sms_campaigns set status = 'running', pause_reason = null, resumed_at = now(), next_at = now(), updated_at = now() where id = p_id and status = 'paused';
    if found then perform phase1.bulk_sms_requeue_refused(p_id); perform phase1.bulk_sms_timer_on(); end if;
  elsif p_action = 'stop' then
    update phase1.sms_campaigns set status = 'stopped', finished_at = now(), updated_at = now() where id = p_id and status in ('running', 'paused');
    if found then
      update phase1.sms_queue q set status = 'paused' from phase1.sms_campaign_numbers n
        where n.campaign_id = p_id and n.queue_id = q.id and q.status = 'pending' and q.attempts = 0;
      return;
    end if;
  else
    raise exception 'action_unknown';
  end if;
  if not found then raise exception 'not_changed'; end if;
end $$;

create or replace function phase1.admin_bulk_sms_preview(p_audience text, p_filters jsonb, p_limit int default 20, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
declare v_f jsonb; v_most boolean;
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  if p_audience not in ('own_customers', 'agents') then raise exception 'audience_unknown'; end if;
  v_f := phase1.bulk_sms_clean_filters(p_audience, p_filters);
  v_most := p_audience = 'own_customers' and coalesce(v_f->>'order_by', 'most_orders') = 'most_orders';
  return (
    with p as (select * from phase1.bulk_sms_people(p_audience, v_f)),
    ranked as (select p.*, row_number() over (order by case when v_most then p.orders end desc nulls last, case when v_most then p.spent end desc nulls last,
                                                        p.last_at desc nulls last, p.phone) as place from p)
    select jsonb_build_object('count', (select count(*) from p), 'filters', v_f,
      'rows', coalesce((select jsonb_agg(to_jsonb(x) - 'p9' order by x.place)
        from (select * from ranked order by place limit least(greatest(coalesce(p_limit, 20), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb)));
end $$;

create or replace function phase1.admin_bulk_sms_begin(p_message text, p_sender text, p_audience text, p_filters jsonb, p_gap int default 30, p_from_hour int default 8, p_to_hour int default 20)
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
  if p_from_hour is null or p_to_hour is null or p_from_hour < 0 or p_to_hour > 24 or p_to_hour <= p_from_hour then raise exception 'hours_invalid'; end if;
  if exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then raise exception 'one_already_running'; end if;
  insert into phase1.sms_campaigns (message, sender, audience, filters, gap_seconds, from_hour, to_hour, created_by)
    values (v_msg, p_sender, p_audience, v_f, p_gap, p_from_hour, p_to_hour, auth.uid()) returning id into v_id;
  -- Numbers are sent in id order, so they are added in the order chosen.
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

revoke execute on function phase1.bulk_sms_requeue_refused(uuid), phase1.bulk_sms_alert_masters(text, text, text) from public, anon, authenticated;
