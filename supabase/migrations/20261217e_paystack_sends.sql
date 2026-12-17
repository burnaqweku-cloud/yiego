-- "Send money" from the Paystack balance (17 Dec 2026, owner: "Let's say I want to send someone money, I can just create it
-- from my admin panel"; owner approved the picture). Master admin (two-step) only, through edge function
-- agent-payout-paystack (send_preview / send_money). Same rules as agent payouts: one fixed reference per send
-- (dysend_<id without dashes>), never sent twice, paid only on Paystack's own "success", approved by the approval link
-- only while in flight. What it is for decides the books.

create table if not exists phase1.paystack_sends (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  momo_number text not null,
  momo_network text not null check (momo_network in ('mtn', 'telecel', 'at')),
  amount numeric not null check (amount > 0),
  purpose text not null check (purpose in ('supplier_topup', 'expense', 'to_bank', 'to_bank2', 'owner_withdrawal')),
  supplier_code text,
  note text,
  resolved_name text,
  state text not null default 'sending' check (state in ('sending', 'pending', 'otp', 'success', 'failed', 'reversed')),
  transfer_code text,
  recipient_code text,
  fee numeric,
  message text,
  entry_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table phase1.paystack_sends enable row level security;
drop policy if exists paystack_sends_admin_read on phase1.paystack_sends;
create policy paystack_sends_admin_read on phase1.paystack_sends for select to authenticated using (phase1.caller_is_admin());
revoke all on phase1.paystack_sends from anon;
grant select on phase1.paystack_sends to authenticated;

-- Create the send (before anything goes to Paystack). Refuses the same number + amount again within 3 minutes unless the
-- earlier one failed, so a double tap can never send twice.
create or replace function phase1.paystack_send_create(p_number text, p_network text, p_amount numeric, p_purpose text,
  p_supplier text, p_note text, p_resolved_name text, p_by uuid)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_id uuid := gen_random_uuid(); v_ref text; v_amt numeric := round(coalesce(p_amount, 0), 2);
begin
  if p_by is null or not exists (select 1 from phase1.admin_users where user_id = p_by and is_active and role = 'master') then raise exception 'master_admin_required'; end if;
  if p_number !~ '^0[2-5][0-9]{8}$' then raise exception 'bad_number'; end if;
  if p_network not in ('mtn', 'telecel', 'at') then raise exception 'bad_network'; end if;
  if v_amt <= 0 then raise exception 'bad_amount'; end if;
  if p_purpose not in ('supplier_topup', 'expense', 'to_bank', 'to_bank2', 'owner_withdrawal') then raise exception 'bad_purpose'; end if;
  if p_purpose = 'supplier_topup' and not exists (select 1 from phase1.finance_accounts where code = 'float_' || coalesce(p_supplier, '')) then raise exception 'bad_supplier'; end if;
  if p_purpose in ('expense', 'owner_withdrawal') and length(trim(coalesce(p_note, ''))) < 3 then raise exception 'note_required'; end if;
  if exists (select 1 from phase1.paystack_sends where momo_number = p_number and amount = v_amt and state not in ('failed', 'reversed')
             and created_at > now() - interval '3 minutes') then
    raise exception 'just_sent: You just sent % to %. Check "Sent by you" before sending again.', v_amt, p_number;
  end if;
  v_ref := 'dysend_' || replace(v_id::text, '-', '');
  insert into phase1.paystack_sends (id, reference, momo_number, momo_network, amount, purpose, supplier_code, note, resolved_name, created_by)
  values (v_id, v_ref, p_number, p_network, v_amt, p_purpose, case when p_purpose = 'supplier_topup' then p_supplier end,
    nullif(left(trim(coalesce(p_note, '')), 200), ''), p_resolved_name, p_by);
  insert into phase1.audit_logs (actor_user_id, action, target_type, after_value)
  values (p_by, 'paystack_send_created', 'paystack_send', jsonb_build_object('id', v_id, 'reference', v_ref, 'number', p_number, 'network', p_network, 'amount', v_amt, 'purpose', p_purpose, 'supplier', p_supplier, 'name', p_resolved_name));
  return jsonb_build_object('id', v_id, 'reference', v_ref, 'amount', v_amt);
end $function$;

create or replace function phase1.paystack_send_recipient(p_reference text, p_recipient text)
returns boolean language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  update phase1.paystack_sends set recipient_code = p_recipient, updated_at = now()
  where reference = p_reference and state = 'sending' and (recipient_code is null or recipient_code = p_recipient);
  return found;
end $function$;

create or replace function phase1.paystack_send_result(p_reference text, p_state text, p_transfer_code text default null,
  p_recipient_code text default null, p_fee numeric default null, p_message text default null)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare s phase1.paystack_sends; v_charge numeric; v_to text; v_label text; v_entry uuid; v_settled boolean := false;
begin
  if p_state not in ('sending', 'pending', 'otp', 'success', 'failed', 'reversed') then raise exception 'bad_state'; end if;
  select * into s from phase1.paystack_sends where reference = p_reference for update;
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'unknown_reference'); end if;
  if s.state in ('success', 'failed', 'reversed') and not (s.state = 'success' and p_state = 'reversed') then
    return jsonb_build_object('ok', true, 'unchanged', true, 'state', s.state);
  end if;
  if s.state = p_state and p_state <> 'success' then
    update phase1.paystack_sends set transfer_code = coalesce(p_transfer_code, transfer_code), recipient_code = coalesce(p_recipient_code, recipient_code), updated_at = now() where id = s.id;
    return jsonb_build_object('ok', true, 'unchanged', true, 'state', s.state);
  end if;
  update phase1.paystack_sends set state = p_state, transfer_code = coalesce(p_transfer_code, transfer_code),
    recipient_code = coalesce(p_recipient_code, recipient_code), fee = coalesce(p_fee, fee), message = coalesce(left(p_message, 300), message), updated_at = now()
  where id = s.id;
  if p_state = 'success' then
    v_charge := round(coalesce(p_fee, 1.00), 2);
    v_to := case s.purpose when 'supplier_topup' then 'float_' || s.supplier_code when 'expense' then 'other_expenses'
      when 'to_bank' then 'bank' when 'to_bank2' then 'bank2' else 'outside_funding' end;
    v_label := case s.purpose when 'supplier_topup' then 'Supplier top-up (' || s.supplier_code || ')' when 'expense' then 'Business expense'
      when 'to_bank' then 'Moved to bank' when 'to_bank2' then 'Moved to bank 2' else 'Taken out by the owner' end;
    v_entry := phase1.finance_post('paystack_send', s.id::text, now(), s.amount,
      jsonb_build_array(jsonb_build_object('account', v_to, 'amount', s.amount),
        jsonb_build_object('account', 'paystack_payout_fees', 'amount', v_charge),
        jsonb_build_object('account', 'paystack_balance', 'amount', -(s.amount + v_charge))),
      'manual', case when s.purpose = 'supplier_topup' then (select id from phase1.suppliers where code = s.supplier_code) end,
      v_label || ' from Paystack balance to ' || s.momo_number || coalesce(' (' || s.resolved_name || ')', '') || coalesce(' · ' || s.note, ''),
      jsonb_build_object('purpose', s.purpose, 'reference', s.reference, 'transfer_code', p_transfer_code, 'paystack_charge', v_charge, 'number', s.momo_number), s.created_by);
    update phase1.paystack_sends set entry_id = v_entry where id = s.id;
    v_settled := true;
    perform phase1.payout_owner_alert('paystack_send_paid:' || s.id, 'Money sent by Paystack',
      'Sent GH₵' || trim(to_char(s.amount, 'FM999999990.00')) || ' to ' || coalesce(s.resolved_name, s.momo_number) || ' · ' || s.momo_number || ' (' || v_label || ').');
  elsif p_state in ('failed', 'reversed') and s.state = 'success' then
    perform phase1.payout_owner_alert('paystack_send_reversed:' || s.id, 'Paystack reversed a send',
      'GH₵' || trim(to_char(s.amount, 'FM999999990.00')) || ' to ' || s.momo_number || ' came back to the Paystack balance after it was paid. Check it before sending again.');
  elsif p_state in ('failed', 'reversed') then
    perform phase1.payout_owner_alert('paystack_send_failed:' || s.id, 'Paystack send failed',
      'Paystack could not send GH₵' || trim(to_char(s.amount, 'FM999999990.00')) || ' to ' || s.momo_number || coalesce(': ' || left(p_message, 120), '') || '. Nothing left the balance.');
  end if;
  return jsonb_build_object('ok', true, 'state', p_state, 'settled', v_settled, 'id', s.id);
end $function$;

-- The approval link: our agent payouts AND our own sends, nothing else.
create or replace function phase1.paystack_transfer_approve(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare
  v_ref text := nullif(trim(coalesce(p_payload->>'reference', '')), '');
  v_amount numeric;
  v_recipient text := nullif(trim(coalesce(p_payload->>'recipient', p_payload->'recipient'->>'recipient_code', '')), '');
  v_currency text := upper(coalesce(p_payload->>'currency', 'GHS'));
  v_state text; v_created timestamptz; v_amt numeric; v_rcp text; v_what text;
  v_ok boolean := false; v_reason text;
begin
  begin v_amount := (p_payload->>'amount')::numeric; exception when others then v_amount := null; end;
  select state, created_at, amount, recipient_code, 'withdrawal ' || payout_id into v_state, v_created, v_amt, v_rcp, v_what
  from phase1.agent_payout_transfers where reference = v_ref;
  if v_state is null then
    select state, created_at, amount, recipient_code, 'send ' || id into v_state, v_created, v_amt, v_rcp, v_what
    from phase1.paystack_sends where reference = v_ref;
  end if;
  if v_ref is null then v_reason := 'no reference';
  elsif v_state is null then v_reason := 'not one of our payouts';
  elsif v_state not in ('sending', 'pending', 'otp') then v_reason := 'payout is ' || v_state;
  elsif v_created < now() - interval '1 hour' then v_reason := 'payout attempt too old';
  elsif v_amount is null or v_amount <> round(v_amt * 100) then v_reason := 'amount differs';
  elsif v_currency <> 'GHS' then v_reason := 'currency ' || v_currency;
  elsif v_rcp is null or v_recipient is null or v_recipient <> v_rcp then v_reason := 'recipient differs';
  else v_ok := true; v_reason := 'matches ' || v_what;
  end if;
  insert into phase1.paystack_transfer_approvals (reference, approved, reason, amount, recipient) values (v_ref, v_ok, v_reason, v_amount, v_recipient);
  if not v_ok then
    perform phase1.payout_owner_alert('paystack_transfer_refused:' || coalesce(v_ref, gen_random_uuid()::text), 'Paystack payout refused',
      'A transfer from the Paystack balance was refused by our approval check (' || v_reason || ')' || coalesce(', reference ' || v_ref, '')
      || '. If you did not start it from Admin → Payments, someone may have our Paystack key.');
  end if;
  return jsonb_build_object('approve', v_ok, 'reason', v_reason);
end $function$;

-- Paystack's transfer webhooks wake the sender for our sends too.
create or replace function phase1.paystack_transfer_event_trigger()
returns trigger language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  if new.provider = 'paystack' and new.event_type in ('transfer.success', 'transfer.failed', 'transfer.reversed')
     and (new.provider_reference like 'dypo\_%' or new.provider_reference like 'dysend\_%') then
    perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'verify', 'reference', new.provider_reference));
  end if;
  return new;
exception when others then return new;
end $function$;

-- The "Sent by you" list.
create or replace function phase1.admin_paystack_sends(p_limit int default 30)
returns table (id uuid, momo_number text, momo_network text, amount numeric, purpose text, supplier_name text, note text,
  resolved_name text, state text, message text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'phase1', 'public' as $function$
begin
  if not phase1.caller_is_admin() then raise exception 'not_allowed'; end if;
  return query select s.id, s.momo_number, s.momo_network, s.amount, s.purpose, sp.name, s.note, s.resolved_name, s.state, s.message, s.created_at
  from phase1.paystack_sends s left join phase1.suppliers sp on sp.code = s.supplier_code
  order by s.created_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100);
end $function$;

revoke all on function phase1.paystack_send_create(text, text, numeric, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function phase1.paystack_send_recipient(text, text) from public, anon, authenticated;
revoke all on function phase1.paystack_send_result(text, text, text, text, numeric, text) from public, anon, authenticated;
grant execute on function phase1.paystack_send_create(text, text, numeric, text, text, text, text, uuid) to service_role;
grant execute on function phase1.paystack_send_recipient(text, text) to service_role;
grant execute on function phase1.paystack_send_result(text, text, text, text, numeric, text) to service_role;
revoke all on function phase1.admin_paystack_sends(int) from public, anon;
grant execute on function phase1.admin_paystack_sends(int) to authenticated;
