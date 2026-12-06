-- Bulk texts (6 Dec 2026, owner: "once I run it, I can leave my admin panel, I can see the status ... sent ... delivered").
-- Admin -> SMS -> Bulk texts. One text to a whole audience, one number at a time with a gap (30 s by default), only
-- inside the sending hours (Ghana time), run by the database so the page can be closed. Each number gets it once
-- (sms_campaign_numbers is unique per send, sms_queue.dedupe_key 'bulk:<send>:<number>'). The texts go out through
-- the usual queue (sms_queue -> service-pay -> service_sms with the provider's delivery report), so "sent" and
-- "delivered" are the same figures as everywhere else. Starting, pausing and stopping need the owner (master, two-step).

create table if not exists phase1.sms_campaigns (
  id uuid primary key default gen_random_uuid(),
  message text not null,
  sender text not null,
  audience text not null,
  gap_seconds int not null default 30 check (gap_seconds between 10 and 600),
  from_hour int not null default 8 check (from_hour between 0 and 23),
  to_hour int not null default 20 check (to_hour between 1 and 24),
  status text not null default 'running' check (status in ('running', 'paused', 'stopped', 'done')),
  total int not null default 0,
  next_at timestamptz not null default now(),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check (to_hour > from_hour)
);
-- One send at a time: two at once would halve the gap.
create unique index if not exists sms_campaigns_one_active on phase1.sms_campaigns ((true)) where status in ('running', 'paused');

create table if not exists phase1.sms_campaign_numbers (
  id bigserial primary key,
  campaign_id uuid not null references phase1.sms_campaigns(id) on delete cascade,
  phone text not null,
  p9 text not null,
  queue_id bigint references phase1.sms_queue(id) on delete set null,
  queued_at timestamptz,
  skipped text,
  unique (campaign_id, p9)
);
create index if not exists sms_campaign_numbers_next on phase1.sms_campaign_numbers (campaign_id, id) where queue_id is null and skipped is null;
create index if not exists sms_campaign_numbers_queue on phase1.sms_campaign_numbers (queue_id) where queue_id is not null;

alter table phase1.sms_campaigns enable row level security;
alter table phase1.sms_campaign_numbers enable row level security;
revoke all on phase1.sms_campaigns, phase1.sms_campaign_numbers from anon, authenticated;

-- Why a text would not reach the phone, or null when it is fine. Networks accept these and never deliver them (tested
-- 13-20 Nov 2026): data, bundle, airtime, network names, GB/MB sizes, links, exam names. "datayego.com" is fine.
-- Keep in step with src/lib/bulkSms.ts (textProblem).
create or replace function phase1.bulk_sms_text_problem(p_text text)
returns text language plpgsql immutable set search_path to 'phase1', 'public' as $$
declare t text := coalesce(p_text, ''); m text[];
begin
  if btrim(t) = '' then return 'empty'; end if;
  if t ~ '[^\x20-\x7E\n]' then return 'special_characters'; end if;
  if length(t) > 160 then return 'too_long'; end if;
  m := regexp_match(t, '\m(data|bundles?|airtime|mtn|telecel|vodafone|airteltigo|airtel|tigo|wassce|waec|bece)\M', 'i');
  if m is not null then return 'word:' || lower(m[1]); end if;
  m := regexp_match(t, '(^|[^a-z])((gb|mb))\M', 'i');
  if m is not null then return 'word:' || upper(m[2]); end if;
  if t ~* '(https?://|www\.)' then return 'word:link'; end if;
  if t ~* 'results? checker' then return 'word:results checker'; end if;
  return null;
end $$;

-- The people a send can go to. 'own_customers': everyone who had an order delivered on our own site (not an agent's
-- store, not the API), texted on the buyer's own number (account phone, else the guest's contact number, else the
-- number that received it). Never agents (by account or number), store customers (profiles.home_store_id), admins,
-- or a number with a paid order still on its way.
create or replace function phase1.bulk_sms_audience(p_audience text)
returns table (phone text, p9 text) language sql stable security definer set search_path to 'phase1', 'public' as $$
  with buys as (
    select right(regexp_replace(coalesce(case when o.user_id is not null then nullif(pr.phone, '') end, nullif(o.guest_phone, ''), o.recipient_phone, ''), '\D', '', 'g'), 9) as p9, o.user_id
    from phase1.orders o left join phase1.profiles pr on pr.id = o.user_id
    where p_audience = 'own_customers' and o.agent_id is null and o.api_client_id is null and o.paid_at is not null and o.status::text = 'delivered'
  ), left_out_users as (
    select a.user_id from phase1.agents a where a.user_id is not null
    union select p.id from phase1.profiles p where p.home_store_id is not null
    union select au.user_id from phase1.admin_users au
  ), left_out_numbers as (
    select right(regexp_replace(x, '\D', '', 'g'), 9) as p9
    from phase1.agents a left join phase1.profiles p on p.id = a.user_id, unnest(array[a.contact_phone, a.momo_number, p.phone]) x
    where x is not null
    union
    select right(regexp_replace(x, '\D', '', 'g'), 9)
    from phase1.orders o left join phase1.profiles p on p.id = o.user_id, unnest(array[o.recipient_phone, o.guest_phone, p.phone]) x
    where o.is_open and o.paid_at is not null and o.status::text not in ('delivered', 'refunded', 'cancelled') and x is not null
  )
  select distinct '0' || b.p9, b.p9 from buys b
  where b.p9 ~ '^[25][0-9]{8}$'
    and (b.user_id is null or not exists (select 1 from left_out_users u where u.user_id = b.user_id))
    and not exists (select 1 from left_out_numbers n where n.p9 = b.p9)
$$;

-- Checked again just before each text: the number may have become an agent's, or have an order on its way, since the send started.
create or replace function phase1.bulk_sms_skip_reason(p_p9 text)
returns text language sql stable security definer set search_path to 'phase1', 'public' as $$
  select case
    when exists (select 1 from phase1.agents a left join phase1.profiles p on p.id = a.user_id
                 where right(regexp_replace(coalesce(a.contact_phone, ''), '\D', '', 'g'), 9) = p_p9
                    or right(regexp_replace(coalesce(a.momo_number, ''), '\D', '', 'g'), 9) = p_p9
                    or right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 9) = p_p9) then 'agent'
    when exists (select 1 from phase1.orders o
                 where o.is_open and o.paid_at is not null and o.status::text not in ('delivered', 'refunded', 'cancelled')
                   and (right(regexp_replace(coalesce(o.recipient_phone, ''), '\D', '', 'g'), 9) = p_p9
                     or right(regexp_replace(coalesce(o.guest_phone, ''), '\D', '', 'g'), 9) = p_p9)) then 'order_on_its_way'
  end
$$;

-- Sender names a send may use: ones our texts already go out with (an unknown one would be refused by the provider).
create or replace function phase1.bulk_sms_senders()
returns text[] language sql stable security definer set search_path to 'phase1', 'public' as $$
  select coalesce(array_agg(distinct s order by s), array['Dyverify']) from (
    select 'Dyverify'::text as s
    union select services_sender from phase1.sms_settings where services_sender is not null
    union select agents_sender from phase1.sms_settings where agents_sender is not null
    union select distinct sender from phase1.sms_queue where sender is not null and created_at > now() - interval '60 days'
  ) x where s ~ '^[A-Za-z0-9]{3,11}$'
$$;

-- Where one number of a send stands.
create or replace function phase1.bulk_sms_state(p_skipped text, p_queue_id bigint, p_campaign_status text, p_queue_status text, p_delivery text)
returns text language sql immutable as $$
  select case
    when p_skipped is not null then 'skipped'
    when p_queue_id is null then case when p_campaign_status = 'stopped' then 'stopped' else 'waiting' end
    when p_queue_status = 'paused' then 'stopped'
    when p_queue_status = 'pending' then 'sending'
    when p_queue_status = 'failed' then 'failed'
    when p_delivery = 'delivered' then 'delivered'
    when p_delivery in ('not_delivered', 'failed') then 'not_delivered'
    else 'sent'
  end
$$;

create or replace view phase1.sms_campaign_number_states with (security_invoker = true) as
  select n.id, n.campaign_id, n.phone, n.p9, n.queued_at, n.skipped, q.sent_at, d.delivery, d.delivery_reason,
         phase1.bulk_sms_state(n.skipped, n.queue_id, c.status, q.status, d.delivery) as state
  from phase1.sms_campaign_numbers n
  join phase1.sms_campaigns c on c.id = n.campaign_id
  left join phase1.sms_queue q on q.id = n.queue_id
  left join lateral (select s.delivery, s.delivery_reason from phase1.service_sms s where s.queue_id = n.queue_id order by s.accepted desc, s.id desc limit 1) d on true;
revoke all on phase1.sms_campaign_number_states from anon, authenticated;

-- The timer's work, every 5 seconds while a send is running or paused (it switches itself off when none is). Queues
-- the next number only when the gap has passed, it is sending hours, and the previous text has left the queue, so a
-- slow or stopped sender never builds a pile that goes out in a burst.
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
    v_reason := phase1.bulk_sms_skip_reason(r.p9);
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

create or replace function phase1.bulk_sms_timer_on()
returns void language sql security definer set search_path to 'phase1', 'public' as $$
  select cron.schedule('bulk-sms-drip', '5 seconds', 'select phase1.bulk_sms_drip()');
$$;

-- What the page needs before a send: sender names and how many numbers each audience has.
create or replace function phase1.admin_bulk_sms_setup()
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  return jsonb_build_object('senders', to_jsonb(phase1.bulk_sms_senders()),
    'audiences', jsonb_build_array(jsonb_build_object('id', 'own_customers', 'count', (select count(*) from phase1.bulk_sms_audience('own_customers')))));
end $$;

create or replace function phase1.admin_bulk_sms_start(p_message text, p_sender text, p_audience text, p_gap int default 30, p_from_hour int default 8, p_to_hour int default 20)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_msg text := btrim(coalesce(p_message, '')); v_problem text; v_id uuid; v_n int;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  v_problem := phase1.bulk_sms_text_problem(v_msg);
  if v_problem is not null then raise exception 'text_problem:%', v_problem; end if;
  if p_sender is null or not (p_sender = any (phase1.bulk_sms_senders())) then raise exception 'sender_unknown'; end if;
  if p_audience is distinct from 'own_customers' then raise exception 'audience_unknown'; end if;
  if p_gap is null or p_gap < 10 or p_gap > 600 then raise exception 'gap_invalid'; end if;
  if p_from_hour is null or p_to_hour is null or p_from_hour < 0 or p_to_hour > 24 or p_to_hour <= p_from_hour then raise exception 'hours_invalid'; end if;
  if exists (select 1 from phase1.sms_campaigns where status in ('running', 'paused')) then raise exception 'one_already_running'; end if;
  insert into phase1.sms_campaigns (message, sender, audience, gap_seconds, from_hour, to_hour, created_by)
    values (v_msg, p_sender, p_audience, p_gap, p_from_hour, p_to_hour, auth.uid()) returning id into v_id;
  insert into phase1.sms_campaign_numbers (campaign_id, phone, p9)
    select v_id, a.phone, a.p9 from phase1.bulk_sms_audience(p_audience) a order by a.p9 on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'no_numbers'; end if;
  update phase1.sms_campaigns set total = v_n where id = v_id;
  perform phase1.bulk_sms_timer_on();
  return v_id;
end $$;

create or replace function phase1.admin_bulk_sms_set(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  if p_action = 'pause' then
    update phase1.sms_campaigns set status = 'paused', updated_at = now() where id = p_id and status = 'running';
  elsif p_action = 'resume' then
    update phase1.sms_campaigns set status = 'running', next_at = now(), updated_at = now() where id = p_id and status = 'paused';
    if found then perform phase1.bulk_sms_timer_on(); end if;
  elsif p_action = 'stop' then
    update phase1.sms_campaigns set status = 'stopped', finished_at = now(), updated_at = now() where id = p_id and status in ('running', 'paused');
    if found then
      -- A text queued but not picked up yet is held back, so nothing more goes out.
      update phase1.sms_queue q set status = 'paused' from phase1.sms_campaign_numbers n
        where n.campaign_id = p_id and n.queue_id = q.id and q.status = 'pending' and q.attempts = 0;
      return;
    end if;
  else
    raise exception 'action_unknown';
  end if;
  if not found then raise exception 'not_changed'; end if;
end $$;

-- The latest sends with where each one stands.
create or replace function phase1.admin_bulk_sms_list()
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  return coalesce((
    select jsonb_agg(x order by x->>'created_at' desc) from (
      select to_jsonb(c) - 'created_by' || jsonb_build_object('counts', coalesce((
        select jsonb_object_agg(s.state, s.n) from (select state, count(*) n from phase1.sms_campaign_number_states where campaign_id = c.id group by state) s), '{}'::jsonb),
        'hour_now', extract(hour from now() at time zone 'Africa/Accra')::int) as x
      from phase1.sms_campaigns c order by c.created_at desc limit 20
    ) l), '[]'::jsonb);
end $$;

create or replace function phase1.admin_bulk_sms_numbers(p_id uuid, p_state text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  return jsonb_build_object(
    'total', (select count(*) from phase1.sms_campaign_number_states where campaign_id = p_id and (p_state is null or state = p_state)),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('phone', s.phone, 'state', s.state, 'queued_at', s.queued_at, 'sent_at', s.sent_at, 'skipped', s.skipped, 'reason', s.delivery_reason) order by s.queued_at desc nulls last, s.id)
      from (select * from phase1.sms_campaign_number_states where campaign_id = p_id and (p_state is null or state = p_state)
            order by queued_at desc nulls last, id limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) s), '[]'::jsonb));
end $$;

revoke execute on function phase1.bulk_sms_audience(text), phase1.bulk_sms_skip_reason(text), phase1.bulk_sms_senders(),
  phase1.bulk_sms_drip(), phase1.bulk_sms_timer_on() from public, anon, authenticated;
revoke execute on function phase1.admin_bulk_sms_setup(), phase1.admin_bulk_sms_start(text, text, text, int, int, int),
  phase1.admin_bulk_sms_set(uuid, text), phase1.admin_bulk_sms_list(), phase1.admin_bulk_sms_numbers(uuid, text, int, int) from public, anon;
grant execute on function phase1.admin_bulk_sms_setup(), phase1.admin_bulk_sms_start(text, text, text, int, int, int),
  phase1.admin_bulk_sms_set(uuid, text), phase1.admin_bulk_sms_list(), phase1.admin_bulk_sms_numbers(uuid, text, int, int) to authenticated, service_role;
