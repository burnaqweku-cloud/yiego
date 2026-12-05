-- Agent payouts sent from the Moolre balance (5 Dec 2026, owner: "is Moolre among the payment options to pay agents,
-- and build it like the way Kora works"). Like Kora: Finance reads Moolre's live balance, which already went down by the
-- payout and Moolre's charge, so marking it paid only clears what we owe the agent and books moolre_held / moolre_fees
-- in our records. The bank is never touched.

alter table phase1.agent_payouts drop constraint if exists agent_payouts_paid_from_check;
alter table phase1.agent_payouts add constraint agent_payouts_paid_from_check check (paid_from = any (array['bank', 'kora', 'moolre']));

create or replace function phase1.admin_set_agent_payout_source(p_payout_id uuid, p_from text, p_charge numeric default 0)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'not_allowed'; end if;
  if p_from not in ('bank', 'kora', 'moolre') then raise exception 'invalid_source'; end if;
  if coalesce(p_charge, 0) < 0 or (p_from = 'bank' and coalesce(p_charge, 0) <> 0) then raise exception 'invalid_charge'; end if;
  update phase1.agent_payouts set paid_from = p_from, paid_charge = round(coalesce(p_charge, 0), 2) where id = p_payout_id and status in ('requested', 'approved');
  if not found then raise exception 'payout_not_open'; end if;
end $function$;

create or replace function phase1.admin_settle_agent_payout(p_actor uuid, p_payout_id uuid, p_action text, p_reference text default null, p_note text default null)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare po record; v_held text; v_fees text; v_charge numeric; v_label text;
begin
  perform phase1.finance_assert_admin(p_actor);
  select * into po from phase1.agent_payouts where id = p_payout_id; if po.id is null then raise exception 'payout_not_found'; end if;
  if p_action = 'reject' and po.status in ('requested', 'approved') then
    update phase1.agent_payouts set status = 'rejected', note = p_note, reviewed_by = p_actor, reviewed_at = now() where id = po.id;
    perform phase1.agent_ledger_post(po.agent_id, 'credit', 'adjustment', po.amount, po.id::text || ':rejected', 'Payout rejected; earnings returned');
  elsif p_action = 'approve' and po.status = 'requested' then
    update phase1.agent_payouts set status = 'approved', reviewed_by = p_actor, reviewed_at = now() where id = po.id;
  elsif p_action = 'paid' and po.status in ('requested', 'approved') then
    update phase1.agent_payouts set status = 'paid', paid_at = now(), paid_reference = p_reference, reviewed_by = coalesce(reviewed_by, p_actor), reviewed_at = coalesce(reviewed_at, now()) where id = po.id;
    -- Paid from the bank, or by a MoMo payout from the Kora or Moolre balance (that gateway's own charge comes off its
    -- balance too, which Finance reads live: records only, never the bank).
    v_held := case po.paid_from when 'kora' then 'kora_held' when 'moolre' then 'moolre_held' else 'bank' end;
    v_fees := case po.paid_from when 'moolre' then 'moolre_fees' else 'kora_fees' end;
    v_charge := case when po.paid_from in ('kora', 'moolre') then coalesce(po.paid_charge, 0) else 0 end;
    v_label := case po.paid_from when 'kora' then ' from Kora' when 'moolre' then ' from Moolre' else '' end;
    perform phase1.finance_post('agent_payout', po.id::text, now(), po.amount,
      jsonb_build_array(jsonb_build_object('account', 'owed_to_agents', 'amount', po.amount),
        jsonb_build_object('account', v_held, 'amount', -(po.net + v_charge)),
        jsonb_build_object('account', v_fees, 'amount', v_charge),
        jsonb_build_object('account', 'agent_payout_fees', 'amount', -po.fee)),
      'manual', null, 'Agent payout to ' || po.momo_number || v_label || coalesce(' (' || p_reference || ')', ''),
      jsonb_build_object('agent_id', po.agent_id, 'fee', po.fee, 'paid_from', po.paid_from,
        'kora_charge', case when po.paid_from = 'kora' then v_charge else 0 end,
        'moolre_charge', case when po.paid_from = 'moolre' then v_charge else 0 end), p_actor);
  else raise exception 'invalid_transition';
  end if;
end $function$;
