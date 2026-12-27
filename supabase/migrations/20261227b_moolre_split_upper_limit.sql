-- Moolre takes only payments below GH₵100 (27 Dec 2026, owner "Yes"). Since Moolre went back on (25 Dec 09:00 Lagos) no
-- payment of GH₵100 or more went through Moolre except one (1 of 9 orders, 0 of 10 wallet top-ups; over GH₵200: 0 of 15
-- ever), most never reaching Moolre at all. In split mode a payment of split_to or more goes to the usual gateway
-- (Paystack). The amount is the same one moolre_on_for already gets from every checkout, so no function is redeployed.
create or replace function phase1.moolre_on_for(p_user uuid, p_amount numeric default null::numeric)
returns boolean language sql stable security definer set search_path to '' as $function$
  select case coalesce(s.value->>'mode', 'off')
    when 'everyone' then true
    when 'split' then p_amount is not null and p_amount >= coalesce((s.value->>'split_from')::numeric, 20)
      and (s.value->>'split_to' is null or p_amount < (s.value->>'split_to')::numeric)
    when 'admins' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active)
    when 'master' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active and a.role = 'master')
    else false end
  from (select (select value from phase1.site_settings where key = 'moolre') as value) s
$function$;

-- The Finance switch keeps the upper limit when the mode is changed there.
create or replace function phase1.master_set_moolre_mode(p_mode text, p_split_from numeric default null::numeric)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_before jsonb := (select value from phase1.site_settings where key = 'moolre'); v_from numeric; v_after jsonb;
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'master_admin_required'; end if;
  if p_mode not in ('off', 'split', 'everyone', 'admins', 'master') then raise exception 'mode_invalid'; end if;
  v_from := round(coalesce(p_split_from, (v_before->>'split_from')::numeric, 20), 2);
  if v_from < 1 or v_from > 10000 then raise exception 'split_from_invalid'; end if;
  v_after := jsonb_build_object('mode', p_mode, 'split_from', v_from)
    || case when v_before ? 'split_to' then jsonb_build_object('split_to', v_before->'split_to') else '{}'::jsonb end;
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('moolre', v_after, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value, reason)
  values (auth.uid(), 'moolre_mode_changed', 'site_settings', v_before, v_after, 'Finance → Payment gateway → Moolre');
  return v_after;
end $function$;

do $do$
declare v_before jsonb := (select value from phase1.site_settings where key = 'moolre'); v_after jsonb;
begin
  v_after := coalesce(v_before, '{}'::jsonb) || jsonb_build_object('split_to', 100);
  update phase1.site_settings set value = v_after, updated_at = now() where key = 'moolre';
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value, reason)
  values ('ee745975-fe04-494f-b2eb-7e29bf42fe1f', 'moolre_mode_changed', 'site_settings', v_before, v_after,
    'Owner, 27 Dec 2026: payments of GH₵100 and above go to Paystack, not Moolre');
end $do$;
