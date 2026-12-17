-- Paystack transfer approval link (17 Dec 2026, owner "Go ahead"; Paystack support: with the transfer OTP off, "consider
-- implementing the Transfers Approval feature"). Before any transfer leaves the Paystack balance, Paystack POSTs the
-- transfer's payload (reference, amount, recipient, ...) to edge function paystack-transfer-approval; it answers 200
-- (approve) only when this function says so, else 400 (reject). A stolen secret key can then not send money anywhere:
-- the transfer must be one of OUR withdrawals in flight, same reference, same amount in pesewas, same recipient code.

create table if not exists phase1.paystack_transfer_approvals (
  id bigserial primary key,
  reference text,
  approved boolean not null,
  reason text,
  amount numeric,
  recipient text,
  created_at timestamptz not null default now()
);
alter table phase1.paystack_transfer_approvals enable row level security;
drop policy if exists paystack_transfer_approvals_admin_read on phase1.paystack_transfer_approvals;
create policy paystack_transfer_approvals_admin_read on phase1.paystack_transfer_approvals for select to authenticated using (phase1.caller_is_admin());
revoke all on phase1.paystack_transfer_approvals from anon;
grant select on phase1.paystack_transfer_approvals to authenticated;

-- The sender records the recipient code BEFORE it asks Paystack for the transfer, so the approval can check it.
create or replace function phase1.agent_payout_paystack_recipient(p_reference text, p_recipient text)
returns boolean language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  update phase1.agent_payout_transfers set recipient_code = p_recipient, updated_at = now()
  where reference = p_reference and state = 'sending' and (recipient_code is null or recipient_code = p_recipient);
  return found;
end $function$;

create or replace function phase1.paystack_transfer_approve(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare
  v_ref text := nullif(trim(coalesce(p_payload->>'reference', '')), '');
  v_amount numeric;
  v_recipient text := nullif(trim(coalesce(p_payload->>'recipient', p_payload->'recipient'->>'recipient_code', '')), '');
  v_currency text := upper(coalesce(p_payload->>'currency', 'GHS'));
  t phase1.agent_payout_transfers;
  v_ok boolean := false; v_reason text;
begin
  begin v_amount := (p_payload->>'amount')::numeric; exception when others then v_amount := null; end;
  select * into t from phase1.agent_payout_transfers where reference = v_ref;
  if v_ref is null then v_reason := 'no reference';
  elsif t.id is null then v_reason := 'not one of our payouts';
  elsif t.state not in ('sending', 'pending', 'otp') then v_reason := 'payout is ' || t.state;
  elsif t.created_at < now() - interval '1 hour' then v_reason := 'payout attempt too old';
  elsif v_amount is null or v_amount <> round(t.amount * 100) then v_reason := 'amount differs';
  elsif v_currency <> 'GHS' then v_reason := 'currency ' || v_currency;
  elsif t.recipient_code is null or v_recipient is null or v_recipient <> t.recipient_code then v_reason := 'recipient differs';
  else v_ok := true; v_reason := 'matches withdrawal ' || t.payout_id;
  end if;
  insert into phase1.paystack_transfer_approvals (reference, approved, reason, amount, recipient) values (v_ref, v_ok, v_reason, v_amount, v_recipient);
  if not v_ok then
    perform phase1.payout_owner_alert('paystack_transfer_refused:' || coalesce(v_ref, gen_random_uuid()::text), 'Paystack payout refused',
      'A transfer from the Paystack balance was refused by our approval check (' || v_reason || ')' || coalesce(', reference ' || v_ref, '')
      || '. If you did not start it from Admin → Payments, someone may have our Paystack key.');
  end if;
  return jsonb_build_object('approve', v_ok, 'reason', v_reason);
end $function$;

revoke all on function phase1.agent_payout_paystack_recipient(text, text) from public, anon, authenticated;
revoke all on function phase1.paystack_transfer_approve(jsonb) from public, anon, authenticated;
grant execute on function phase1.agent_payout_paystack_recipient(text, text) to service_role;
grant execute on function phase1.paystack_transfer_approve(jsonb) to service_role;
