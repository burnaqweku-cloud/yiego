-- 28 Dec 2026: the payment watch kept alerting "Moolre payments are failing" every hour after the owner
-- switched Moolre off (it looks back 12 hours). When Moolre is off, it is still checked and recorded,
-- but no alert is sent. Everything else is unchanged.
CREATE OR REPLACE FUNCTION phase1.payment_guard_run()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
declare p text; v_last timestamptz; v_attempts int; v_payers int; v_live text; v_live_since timestamptz; v_switched boolean; v_title text; v_body text; a record; v_out jsonb := '[]'::jsonb;
  v_moolre_mode text;
begin
  select value->>'provider', updated_at into v_live, v_live_since from phase1.site_settings where key = 'payment_gateway';
  select coalesce(value->>'mode', 'off') into v_moolre_mode from phase1.site_settings where key = 'moolre';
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
    if p = 'moolre' and coalesce(v_moolre_mode, 'off') = 'off' then continue; end if;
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
end $function$;
