-- Bulk texts: credits (6 Dec 2026, owner: "do we have something that also shows the estimate of what it will cost us,
-- how many ... SMS token"). One plain text of at most 160 characters costs one Vynfy credit, so a send costs one
-- credit per number. The page shows that beside the credits Vynfy says are left (sms_settings.credits_remaining,
-- written from every Vynfy send reply: the order texts already did it, service-pay v16 does it for queued texts too).
-- If Vynfy refuses 5 texts of a send in a row (most likely no credits left), the send pauses itself and the master
-- account gets a phone alert, instead of going through the whole list with nothing delivered.

alter table phase1.sms_campaigns add column if not exists pause_reason text;

create or replace function phase1.bulk_sms_drip()
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare c phase1.sms_campaigns; r phase1.sms_campaign_numbers; h int := extract(hour from now() at time zone 'Africa/Accra');
        v_reason text; v_qid bigint; v_skips int := 0; a record;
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
  -- Five refusals in a row: stop here and tell the owner (Vynfy out of credits, or a sender problem).
  if (select count(*) from (select s.accepted from phase1.sms_campaign_numbers n join phase1.service_sms s on s.queue_id = n.queue_id
                            where n.campaign_id = c.id order by s.id desc limit 5) z where not z.accepted) >= 5 then
    update phase1.sms_campaigns set status = 'paused', pause_reason = 'refused', updated_at = now() where id = c.id;
    for a in select user_id from phase1.admin_users where is_active and role = 'master' loop
      perform phase1.push_enqueue('alert', 'bulk_paused:' || c.id || ':' || a.user_id, 'Bulk text paused',
        'The SMS provider refused 5 texts in a row, most likely no credits left. Top up Vynfy, then press Resume on Admin > SMS > Bulk texts.',
        '/admin/sms/bulk', null, null, a.user_id);
    end loop;
    return 'auto_paused';
  end if;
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

create or replace function phase1.admin_bulk_sms_set(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'master_required'; end if;
  if p_action = 'pause' then
    update phase1.sms_campaigns set status = 'paused', pause_reason = null, updated_at = now() where id = p_id and status = 'running';
  elsif p_action = 'resume' then
    update phase1.sms_campaigns set status = 'running', pause_reason = null, next_at = now(), updated_at = now() where id = p_id and status = 'paused';
    if found then perform phase1.bulk_sms_timer_on(); end if;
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

create or replace function phase1.admin_bulk_sms_setup()
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, false) then raise exception 'admin_required'; end if;
  return jsonb_build_object('senders', to_jsonb(phase1.bulk_sms_senders()),
    'credits', (select jsonb_build_object('remaining', s.credits_remaining, 'updated_at', s.credits_updated_at) from phase1.sms_settings s limit 1),
    'audiences', jsonb_build_array(
      jsonb_build_object('id', 'own_customers', 'count', (select count(*) from phase1.bulk_sms_audience('own_customers'))),
      jsonb_build_object('id', 'agents', 'count', (select count(*) from phase1.bulk_sms_people('agents', '{"agent_status":"active"}'::jsonb)),
        'counts', (select jsonb_object_agg(s, (select count(*) from phase1.bulk_sms_people('agents', jsonb_build_object('agent_status', s))))
                   from unnest(array['active', 'lapsed', 'awaiting_payment']) s))));
end $$;
