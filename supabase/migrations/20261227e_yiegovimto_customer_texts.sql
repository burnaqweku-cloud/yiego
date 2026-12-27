-- Customer texts on the new sender ID, our own customers only (27 Dec 2026, owner "Switch it on"). Vynfy approved
-- "YiegoVimto" (it matches the registered business name; "Dyverify" stopped delivering on 25 Dec). Agents' customers must
-- never see our name, and "Yiego" is our name, so they get no texts from now on: store order texts are switched off
-- (sms_settings.store_orders_enabled false, which notify-mtn-verified-sms already obeys) and verified follow-ups for a
-- number that belongs to a store are skipped ('store_customer'). Everything else uses YiegoVimto.
update phase1.sms_settings set sender_id = 'YiegoVimto', services_sender = 'YiegoVimto', store_orders_enabled = false, updated_at = now() where id = true;

create or replace function phase1.verified_followup_drip()
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare r record; h int := extract(hour from now() at time zone 'Africa/Accra'); v_msg text;
begin
  if h < 8 or h >= 20 then return 'night'; end if;
  if not coalesce((select (value->>'enabled')::boolean from phase1.site_settings where key = 'verified_followups'), false) then return 'off'; end if;
  if exists (select 1 from phase1.sms_queue where kind in ('verified_followup', 'number_verified') and status = 'pending') then return 'waiting'; end if;
  for r in select * from phase1.verified_followups where queued_at is null and skipped is null and due_at <= now() order by due_at, id limit 1 for update skip locked loop
    -- A store's customer: no text in our name (sender YiegoVimto), ever.
    if r.store_slug is not null then
      update phase1.verified_followups set skipped = 'store_customer' where p9 = r.p9 and queued_at is null and skipped is null and store_slug is not null; return 'skipped';
    end if;
    if exists (select 1 from phase1.orders o where right(regexp_replace(coalesce(o.recipient_phone, ''), '\D', '', 'g'), 9) = r.p9
                 and o.payment_status::text = 'succeeded' and coalesce(o.paid_at, o.created_at) > r.base_at) then
      update phase1.verified_followups set skipped = 'bought_since' where p9 = r.p9 and queued_at is null and skipped is null; return 'skipped';
    end if;
    if exists (select 1 from phase1.agents a left join phase1.profiles p on p.id = a.user_id
                 where right(regexp_replace(coalesce(a.contact_phone, ''), '\D', '', 'g'), 9) = r.p9 or right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 9) = r.p9) then
      update phase1.verified_followups set skipped = 'agent' where p9 = r.p9 and queued_at is null and skipped is null; return 'skipped';
    end if;
    v_msg := case r.stage
               when 3 then 'Your number is verified and ready. Your next order goes through instantly. Order now: '
               when 7 then 'Time to buy again? Your number is verified, so your order arrives in minutes. Order now: '
               else 'Running low? Your number is verified, so every order goes through instantly. Buy again: ' end || 'datayego.com';
    insert into phase1.sms_queue (kind, phone, message, sender, dedupe_key) values ('verified_followup', r.phone, v_msg, 'YiegoVimto', 'vfu:' || r.stage || ':' || r.p9)
      on conflict (dedupe_key) do nothing;
    update phase1.verified_followups set queued_at = now(), message = v_msg where id = r.id;
    perform net.http_post(url := 'https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/service-pay', body := '{"action":"run"}'::jsonb,
      headers := jsonb_build_object('Content-Type','application/json','x-yiego-internal-secret',(select value from phase1.internal_secrets where key = 'cron')), timeout_milliseconds := 30000);
    return 'queued';
  end loop;
  return 'nothing_due';
end $function$;

update phase1.site_settings set value = coalesce(value, '{}'::jsonb) || '{"enabled": true}'::jsonb, updated_at = now() where key = 'verified_followups';

insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value, reason)
values ('ee745975-fe04-494f-b2eb-7e29bf42fe1f', 'sms_sender_changed', 'sms',
  jsonb_build_object('sender_id', 'Dyverify', 'services_sender', 'Dyservice', 'store_orders_enabled', true, 'verified_followups', false),
  jsonb_build_object('sender_id', 'YiegoVimto', 'services_sender', 'YiegoVimto', 'store_orders_enabled', false, 'verified_followups', true, 'store_customers', 'no texts'),
  'Owner, 27 Dec 2026: switch customer texts to YiegoVimto for our own customers; store customers get no texts');
