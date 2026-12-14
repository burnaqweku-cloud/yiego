-- 14 Dec 2026. ALREADY LIVE on the external Supabase project (applied directly); this file is the record. Do not run it.
-- (1) Agents can cancel their own withdrawal while it is still waiting ('requested'); (2) the admin side locks the row so a
-- cancel and Paid/Reject can never both win; (3) security: finance_assert_admin now checks the CALLER, like finance_assert_master.

alter type phase1.agent_payout_status add value if not exists 'cancelled';

create or replace function phase1.agent_cancel_payout(p_payout_id uuid)
returns jsonb language plpgsql security definer set search_path to ''
as $$
declare g record; po record; v_who text; v_body text; m record; v_bal numeric;
begin
  select * into g from phase1.agents where user_id = auth.uid();
  if g.id is null then raise exception 'not_an_agent'; end if;
  select * into po from phase1.agent_payouts where id = p_payout_id and agent_id = g.id for update;
  if po.id is null then raise exception 'payout_not_found'; end if;
  if po.status::text <> 'requested' then raise exception 'cannot_cancel:%', po.status; end if;
  update phase1.agent_payouts set status = 'cancelled', note = 'Cancelled by you', reviewed_at = now() where id = po.id;
  perform phase1.agent_ledger_post(g.id, 'credit', 'adjustment', po.amount, po.id::text || ':cancelled', 'Withdrawal cancelled; earnings returned');
  select earnings_balance into v_bal from phase1.agents where id = g.id;
  begin
    v_who := coalesce(nullif(trim(g.store_name), ''), g.slug, 'An agent');
    v_body := v_who || ' cancelled their withdrawal of GH₵' || trim(to_char(po.amount, 'FM999999990.00'))
      || ' to ' || coalesce(po.momo_number, 'their MoMo') || '. Do not send it; the money is back in their earnings.';
    for m in select u.user_id from phase1.admin_users u where u.role = 'master' and u.is_active loop
      perform phase1.push_enqueue('payout_request', 'payout_cancelled:' || po.id || ':' || m.user_id, 'Withdrawal cancelled',
        v_body, '/admin/agents/payouts', null, null, m.user_id);
    end loop;
  exception when others then null; -- a notification problem never blocks the cancel
  end;
  return jsonb_build_object('id', po.id, 'amount', po.amount, 'earnings_balance', v_bal);
end $$;
revoke all on function phase1.agent_cancel_payout(uuid) from public, anon;
grant execute on function phase1.agent_cancel_payout(uuid) to authenticated;

-- admin_settle_agent_payout: same as 20261205_agent_payout_moolre.sql except (a) `select ... for update` on the payout row,
-- (b) right after it:
--   if po.status::text = 'cancelled' then raise exception 'agent_cancelled: The agent cancelled this withdrawal at % (Ghana time) and the money is back in their earnings. Do not send it.', to_char(po.reviewed_at at time zone 'Africa/Accra', 'HH24:MI on DD Mon'); end if;

-- Security: finance_assert_admin(p_actor) only checked that p_actor was a master admin, not that the caller was that admin.
-- Its 18 callers (admin_settle_agent_payout, admin_set_network_supplier, admin_save_announcement, admin_save_promo,
-- finance_reverse, finance_record_payout, ...) are executable by any signed-in user, so anyone who knew the master admin's
-- user id (visible to agents as reviewed_by on their withdrawals) could act as the admin. Now the same caller check as
-- finance_assert_master: signed-in user must be p_actor with aal2; server key and internal calls unchanged.
create or replace function phase1.finance_assert_admin(p_actor uuid) returns void language plpgsql security definer set search_path to phase1, public
as $$
begin
  if p_actor is null or not exists (select 1 from phase1.admin_users where user_id=p_actor and is_active and role='master') then raise exception 'master_admin_required'; end if;
  if not phase1.caller_is_admin(p_actor, true) then raise exception 'master_admin_required'; end if;
end $$;
