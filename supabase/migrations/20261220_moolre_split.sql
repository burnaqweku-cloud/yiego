-- Moolre "Split" (20 Dec 2026, owner: "5gb above goes to moolre and below to paystack ... split by money not gb";
-- "I should turn it on, turn it off anytime I want"; Paystack does not pay out at weekends, Moolre pays instantly, and
-- that money is needed for supplier top-ups, while small payments lose 11%+ to Moolre's GH₵0.50 minimum).
-- site_settings 'moolre' {"mode": off | split | everyone | admins | master, "split_from": <GH₵>}. In 'split' mode a
-- payment of split_from or more (the amount the customer pays, our price + 4%) goes to Moolre, a smaller one to the
-- usual gateway. Customers still pay only our price + 4% on Moolre (moolreAsk / moolre_ask are unchanged).
-- moolre_on_for gains p_amount (default null): callers deployed before this pass no amount, so in 'split' mode they
-- keep the usual gateway; the payment functions redeployed with this change pass the amount they are about to charge.

drop function if exists phase1.moolre_on_for(uuid);
create function phase1.moolre_on_for(p_user uuid, p_amount numeric default null)
returns boolean language sql stable security definer set search_path = '' as $$
  select case coalesce(s.value->>'mode', 'off')
    when 'everyone' then true
    when 'split' then p_amount is not null and p_amount >= coalesce((s.value->>'split_from')::numeric, 20)
    when 'admins' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active)
    when 'master' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active and a.role = 'master')
    else false end
  from (select (select value from phase1.site_settings where key = 'moolre') as value) s
$$;
revoke all on function phase1.moolre_on_for(uuid, numeric) from public, anon, authenticated;
grant execute on function phase1.moolre_on_for(uuid, numeric) to service_role;

-- Older copies of the site ask this without an amount: in 'split' mode it says no, so they use the usual checkout.
create or replace function phase1.my_moolre_checkout()
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and phase1.moolre_on_for(auth.uid(), null)
$$;

-- The site asks with the amount the buyer is about to pay (our price + 4%).
create or replace function phase1.my_moolre_checkout_for(p_amount numeric)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and phase1.moolre_on_for(auth.uid(), p_amount)
$$;
revoke all on function phase1.my_moolre_checkout_for(numeric) from public, anon;
grant execute on function phase1.my_moolre_checkout_for(numeric) to authenticated, service_role;

create or replace function phase1.admin_moolre_mode()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb := (select value from phase1.site_settings where key = 'moolre');
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  return jsonb_build_object('mode', coalesce(v->>'mode', 'off'), 'split_from', coalesce((v->>'split_from')::numeric, 20),
    'is_master', phase1.caller_is_admin(null, true));
end $$;

drop function if exists phase1.master_set_moolre_mode(text);
create function phase1.master_set_moolre_mode(p_mode text, p_split_from numeric default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_before jsonb := (select value from phase1.site_settings where key = 'moolre'); v_from numeric; v_after jsonb;
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'master_admin_required'; end if;
  if p_mode not in ('off', 'split', 'everyone', 'admins', 'master') then raise exception 'mode_invalid'; end if;
  v_from := round(coalesce(p_split_from, (v_before->>'split_from')::numeric, 20), 2);
  if v_from < 1 or v_from > 10000 then raise exception 'split_from_invalid'; end if;
  v_after := jsonb_build_object('mode', p_mode, 'split_from', v_from);
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('moolre', v_after, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value, reason)
  values (auth.uid(), 'moolre_mode_changed', 'site_settings', v_before, v_after, 'Finance → Payment gateway → Moolre');
  return v_after;
end $$;
revoke all on function phase1.master_set_moolre_mode(text, numeric) from public, anon;
grant execute on function phase1.master_set_moolre_mode(text, numeric) to authenticated, service_role;
