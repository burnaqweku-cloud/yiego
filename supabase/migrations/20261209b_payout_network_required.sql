-- Apply only after the site with the MoMo network picker is published (owner, 9 Dec 2026): from then on a withdrawal
-- is refused until the agent has said which network their payout MoMo number is on. Before the publish, agents on the
-- old page would have no way to set it.
create or replace function phase1.agent_request_payout(p_amount numeric)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare g record; plan jsonb; v_min numeric; v_rate numeric; v_feemin numeric; v_fee numeric; v_id uuid;
begin
  select * into g from phase1.agents where user_id=auth.uid(); if g.id is null then raise exception 'not_an_agent'; end if;
  if g.momo_number is null then raise exception 'momo_number_missing'; end if;
  if g.momo_network is null then raise exception 'momo_network_missing'; end if;
  select value into plan from phase1.site_settings where key='agent_plan';
  v_min := (plan->>'payout_minimum')::numeric; v_rate := (plan->>'payout_fee_rate')::numeric; v_feemin := (plan->>'payout_fee_minimum')::numeric;
  if p_amount < v_min then raise exception 'below_minimum:%', v_min; end if;
  if p_amount > g.earnings_balance then raise exception 'insufficient_earnings'; end if;
  if exists (select 1 from phase1.agent_payouts where agent_id=g.id and status in ('requested','approved')) then raise exception 'payout_already_pending'; end if;
  v_fee := greatest(round(p_amount * v_rate, 2), v_feemin);
  insert into phase1.agent_payouts (agent_id, amount, fee, net, momo_number, momo_name, momo_network) values (g.id, p_amount, v_fee, p_amount - v_fee, g.momo_number, g.momo_name, g.momo_network) returning id into v_id;
  perform phase1.agent_ledger_post(g.id, 'debit', 'payout', p_amount, v_id::text, 'Payout requested (held)');
  return jsonb_build_object('id', v_id, 'amount', p_amount, 'fee', v_fee, 'net', p_amount - v_fee);
end $$;
