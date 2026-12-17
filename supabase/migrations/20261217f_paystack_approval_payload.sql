-- Paystack transfer approval: read the transfer wherever it sits in Paystack's request (17 Dec 2026).
-- The first real request (the owner's GH₵200 send, dysend_63236a4c…) was refused "no reference": Paystack does not
-- publish the approval request's shape and the reference was not at the top level or under "data". The check now
-- looks for the transfer object anywhere in the request (top level, data, an array, transfers[]) and keeps the raw
-- request in paystack_transfer_approvals.payload so the shape can be seen. A request carrying several different
-- references is refused (we never send bulk transfers). Our reference is found under any key name; the recipient
-- code is checked wherever it sits, and when the request carries none (a number id only) the reference (unique at
-- Paystack, made from our own row id before sending) and the amount decide. The transfer webhook trigger now wakes verify for every
-- transfer.* event (transfer.rejected / transfer.blocked too), not only success/failed/reversed.

alter table phase1.paystack_transfer_approvals add column if not exists payload jsonb;

create or replace function phase1.paystack_transfer_approve(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare
  t jsonb;
  v_refs int;
  v_ref text; v_amount numeric; v_recipient text; v_currency text;
  v_state text; v_created timestamptz; v_amt numeric; v_rcp text; v_what text;
  v_ok boolean := false; v_reason text;
begin
  -- Our reference wherever it sits (under any key name), else any "reference" (logged, then refused).
  v_ref := jsonb_path_query_first(p_payload, 'lax $.** ? (@.type() == "string" && @ like_regex "^dy(po|send)_[0-9a-f]{32}(_[0-9]+)?$")') #>> '{}';
  if v_ref is null then
    v_ref := jsonb_path_query_first(p_payload, 'strict $.**.reference ? (@.type() == "string")') #>> '{}';
  end if;
  v_ref := nullif(trim(coalesce(v_ref, '')), '');
  -- The transfer: the object holding that reference.
  if v_ref is not null then
    t := jsonb_path_query_first(p_payload, 'lax $.** ? (@.type() == "object" && @.* == $r)', jsonb_build_object('r', v_ref));
  end if;
  -- Every different reference in the request (ours by pattern, and any "reference" field).
  select count(distinct r) into v_refs from (
    select x #>> '{}' r from jsonb_path_query(p_payload, 'strict $.**.reference ? (@.type() == "string")') x
    union select x #>> '{}' from jsonb_path_query(p_payload, 'lax $.** ? (@.type() == "string" && @ like_regex "^dy(po|send)_")') x) z;
  begin v_amount := (t->>'amount')::numeric; exception when others then v_amount := null; end;
  -- The recipient code (RCP_…) wherever it sits in the transfer (string, recipient.recipient_code, recipient_code).
  -- Paystack may give the recipient as its number id only; then the reference (unique at Paystack, made from our
  -- own row id before sending) and the amount decide, and the log says so.
  v_recipient := nullif(trim(coalesce(
    case when jsonb_typeof(t->'recipient') = 'string' then t->>'recipient' end,
    t->'recipient'->>'recipient_code', t->>'recipient_code',
    jsonb_path_query_first(t, 'lax $.** ? (@.type() == "string" && @ like_regex "^RCP_")') #>> '{}', '')), '');
  v_currency := upper(coalesce(t->>'currency', t->'recipient'->>'currency', 'GHS'));

  if v_ref is not null then
    select state, created_at, amount, recipient_code, 'withdrawal ' || payout_id into v_state, v_created, v_amt, v_rcp, v_what
    from phase1.agent_payout_transfers where reference = v_ref;
    if v_state is null then
      select state, created_at, amount, recipient_code, 'send ' || id into v_state, v_created, v_amt, v_rcp, v_what
      from phase1.paystack_sends where reference = v_ref;
    end if;
  end if;

  if v_ref is null then v_reason := 'no reference';
  elsif v_refs > 1 then v_reason := 'several transfers in one request';
  elsif v_state is null then v_reason := 'not one of our payouts';
  elsif v_state not in ('sending', 'pending', 'otp') then v_reason := 'payout is ' || v_state;
  elsif v_created < now() - interval '1 hour' then v_reason := 'payout attempt too old';
  elsif v_amount is null or v_amount <> round(v_amt * 100) then v_reason := 'amount differs';
  elsif v_currency <> 'GHS' then v_reason := 'currency ' || v_currency;
  elsif v_rcp is null then v_reason := 'recipient not saved';
  elsif v_recipient is not null and v_recipient <> v_rcp then v_reason := 'recipient differs';
  else v_ok := true; v_reason := 'matches ' || v_what || case when v_recipient is null then ' (no recipient code in request)' else '' end;
  end if;

  insert into phase1.paystack_transfer_approvals (reference, approved, reason, amount, recipient, payload)
  values (v_ref, v_ok, v_reason, v_amount, v_recipient, p_payload);
  if not v_ok then
    perform phase1.payout_owner_alert('paystack_transfer_refused:' || coalesce(v_ref, gen_random_uuid()::text), 'Paystack payout refused',
      'A transfer from the Paystack balance was refused by our approval check (' || v_reason || ')' || coalesce(', reference ' || v_ref, '')
      || '. If you did not start it from Admin → Payments, someone may have our Paystack key.');
  end if;
  return jsonb_build_object('approve', v_ok, 'reason', v_reason);
end $$;
revoke all on function phase1.paystack_transfer_approve(jsonb) from public, anon, authenticated;
grant execute on function phase1.paystack_transfer_approve(jsonb) to service_role;

create or replace function phase1.paystack_transfer_event_trigger()
returns trigger language plpgsql security definer set search_path = phase1, public as $$
begin
  if new.provider = 'paystack' and new.event_type like 'transfer.%'
     and (new.provider_reference like 'dypo\_%' or new.provider_reference like 'dysend\_%') then
    perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'verify', 'reference', new.provider_reference));
  end if;
  return new;
exception when others then return new;
end $$;
