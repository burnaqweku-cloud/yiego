-- The payment guard counts Kora's failed tries only from the moment Kora was last switched on (owner, 10 Dec 2026:
-- he switched Kora on at 12:43 Lagos and the 12:45 check switched it straight back, counting 12 tries from 10:27-11:35
-- that morning, because the window ran from Kora's last success (3 Dec), capped at 12 hours). Each switch-on now
-- starts from zero: 10 failed tries from 6 payers after it are needed to switch back to Paystack.
-- The switch-on time is payment_gateway.updated_at while its provider is 'kora' (the row holds only the provider).
create or replace function phase1.payment_guard_run()
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare p text; v_last timestamptz; v_attempts int; v_payers int; v_live text; v_live_since timestamptz; v_switched boolean; v_title text; v_body text; a record; v_out jsonb := '[]'::jsonb;
begin
  select value->>'provider', updated_at into v_live, v_live_since from phase1.site_settings where key = 'payment_gateway';
  foreach p in array array['paystack','kora','moolre'] loop
    select max(coalesce(i.verified_at, i.updated_at)) into v_last from phase1.payment_intents i where i.provider::text = p and i.status = 'succeeded';
    select count(*), count(distinct coalesce(i.user_id::text, i.order_id::text, i.id::text)) into v_attempts, v_payers
      from phase1.payment_intents i
      where i.provider::text = p and i.status <> 'succeeded'
        and i.created_at > greatest(coalesce(v_last, 'epoch'), now() - interval '12 hours',
                                    case when p = 'kora' and v_live = 'kora' then coalesce(v_live_since, 'epoch') else 'epoch'::timestamptz end)
        and i.created_at < now() - interval '3 minutes';
    v_out := v_out || jsonb_build_object('provider', p, 'attempts', v_attempts, 'payers', v_payers, 'last_ok', v_last);
    if v_attempts < 10 or v_payers < 6 then continue; end if;
    if p = 'kora' and v_live <> 'kora' then continue; end if;
    v_switched := false;
    if p = 'kora' and v_live = 'kora' then
      update phase1.site_settings set value = jsonb_set(value, '{provider}', '"paystack"'), updated_at = now() where key = 'payment_gateway';
      v_switched := true; v_live := 'paystack';
    end if;
    v_title := case when v_switched then 'Kora is failing: switched to Paystack' else initcap(p) || ' payments are failing' end;
    v_body := v_attempts || ' payment attempts and none went through since ' || coalesce(to_char(v_last at time zone 'Africa/Accra', 'DD Mon HH24:MI'), 'a long time') || ' (Ghana time).'
      || case when v_switched then ' New payments now go through Paystack.' when p = v_live or p = 'paystack' or p = 'moolre' then ' Customers may be unable to pay. Check now.' else '' end;
    for a in select user_id from phase1.admin_users where is_active loop
      perform phase1.push_enqueue('alert', 'guard:' || p || ':' || to_char(now(), 'YYYYMMDDHH24') || ':' || a.user_id, v_title, v_body, '/admin/finance', null, null, a.user_id);
    end loop;
  end loop;
  insert into phase1.site_settings (key, value, updated_at) values ('payment_guard', jsonb_build_object('checked_at', now(), 'gateways', v_out), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  return v_out;
end $$;
