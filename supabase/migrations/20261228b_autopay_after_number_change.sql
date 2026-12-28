-- 28 Dec 2026 (owner): "Let auto paying the agent work even if they change their payout number".
-- Moolre auto-pay no longer holds a withdrawal because the payout number changed in the last 24 hours (the Paystack
-- side drops the same rule in agent-payout-paystack/rules.ts). The owner is still alerted when a number changes,
-- and the name check (names on the MoMo vs the name the agent gave) still applies before anything is sent.
CREATE OR REPLACE FUNCTION phase1.agent_payout_moolre_auto_begin(p_payout uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare po phase1.agent_payouts; s jsonb := phase1.payout_settings(); v_max numeric := coalesce((s->>'max_auto')::numeric, 200); v_reason text; v_num text; v_req bigint;
begin
  select * into po from phase1.agent_payouts where id = p_payout;
  if po.id is null or po.status::text <> 'requested' or po.ps_state is not null then return 'skip'; end if;
  if exists (select 1 from phase1.moolre_name_checks where payout_id = po.id) or exists (select 1 from phase1.moolre_sends where payout_id = po.id) then return 'skip'; end if;
  v_num := phase1.moolre_momo_normal(po.momo_number);
  v_reason := case
    when po.momo_network is null or po.momo_network not in ('mtn', 'telecel', 'at') then 'No MoMo network chosen.'
    when v_num is null then 'The payout number is not a MoMo number.'
    when coalesce(po.net, 0) <= 0 then 'Nothing to send.'
    when po.net > v_max then 'Above the auto-pay limit of GH₵' || to_char(v_max, 'FM999990.00') || '.'
    when phase1.moolre_credentials()->>'account' is null then 'Moolre is not set up.'
  end;
  if v_reason is not null then perform phase1.agent_payout_moolre_hold(po.id, v_reason); return 'held'; end if;
  v_req := phase1.moolre_validate_request(v_num, po.momo_network);
  insert into phase1.moolre_name_checks (momo_number, momo_network, request_id, requested_by, payout_id) values (v_num, po.momo_network, v_req, null, po.id);
  return 'checking';
end $function$;
