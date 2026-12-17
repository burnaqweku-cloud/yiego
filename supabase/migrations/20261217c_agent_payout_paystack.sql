-- Agent withdrawals sent by Paystack Transfers (17 Dec 2026, owner: "I'm tired of these sending money one by one").
-- The owner tops up the Paystack balance; edge function agent-payout-paystack sends each withdrawal to the agent's MoMo
-- from it. Rules:
--  * One Paystack reference per attempt, fixed before anything is sent: dypo_<payout id without dashes>, then _2, _3 ...
--    A new attempt is only allowed when the previous one is conclusively failed or reversed (Paystack also refuses a
--    reference twice), so one withdrawal can never be paid twice.
--  * While Paystack has it (sending / pending / otp), nobody can mark it paid, reject it, or move it to another number.
--  * Paid only when Paystack itself says success (checked against Paystack's API, never trusted from a webhook body).
--  * Auto-pay is OFF until the owner switches it on (site_settings agent_payout_paystack.auto).
--  * Books: paid from 'paystack_balance' (Finance reads Paystack's live balance) and the charge to paystack_payout_fees;
--    the bank is never touched.

-- 1. Where each payout stands with Paystack -----------------------------------------------------------------------
alter table phase1.agent_payouts
  add column if not exists ps_state text,
  add column if not exists ps_message text,
  add column if not exists ps_updated_at timestamptz;
alter table phase1.agent_payouts drop constraint if exists agent_payouts_ps_state_check;
alter table phase1.agent_payouts add constraint agent_payouts_ps_state_check
  check (ps_state is null or ps_state in ('held', 'sending', 'pending', 'otp', 'success', 'failed', 'reversed'));
alter table phase1.agent_payouts drop constraint if exists agent_payouts_paid_from_check;
alter table phase1.agent_payouts add constraint agent_payouts_paid_from_check
  check (paid_from = any (array['bank', 'kora', 'moolre', 'paystack']));

-- Every attempt, one row each (history and the reference lock).
create table if not exists phase1.agent_payout_transfers (
  id bigserial primary key,
  payout_id uuid not null references phase1.agent_payouts(id),
  attempt int not null,
  reference text not null unique,
  amount numeric not null,
  momo_number text not null,
  momo_network text not null,
  resolved_name text,
  state text not null default 'sending' check (state in ('sending', 'pending', 'otp', 'success', 'failed', 'reversed')),
  transfer_code text,
  recipient_code text,
  fee numeric,
  message text,
  auto boolean not null default false,
  by_user uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (payout_id, attempt)
);
alter table phase1.agent_payout_transfers enable row level security;
drop policy if exists agent_payout_transfers_admin_read on phase1.agent_payout_transfers;
create policy agent_payout_transfers_admin_read on phase1.agent_payout_transfers for select to authenticated using (phase1.caller_is_admin());
revoke all on phase1.agent_payout_transfers from anon;
grant select on phase1.agent_payout_transfers to authenticated;

-- 2. Books ---------------------------------------------------------------------------------------------------------
insert into phase1.finance_accounts (code, name, kind, sort_order) values
  ('paystack_balance', 'Paystack balance (for payouts)', 'asset', 10),
  ('paystack_payout_fees', 'Paystack payout charges', 'expense', 51)
on conflict (code) do nothing;

insert into phase1.site_settings (key, value) values ('agent_payout_paystack', '{"auto": false, "max_auto": 200, "low_balance": 100}'::jsonb)
on conflict (key) do nothing;

-- Owner alert (push kind 'alert', master accounts only).
create or replace function phase1.payout_owner_alert(p_dedupe text, p_title text, p_body text)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare m record;
begin
  for m in select u.user_id from phase1.admin_users u where u.role = 'master' and u.is_active loop
    perform phase1.push_enqueue('alert', p_dedupe || ':' || m.user_id, p_title, p_body, '/admin/agents/payouts', null, null, m.user_id);
  end loop;
exception when others then null; -- an alert never blocks money work
end $function$;

-- 3. Claim: the lock taken before anything is sent ------------------------------------------------------------------
create or replace function phase1.agent_payout_paystack_claim(p_payout uuid, p_by uuid, p_auto boolean, p_resolved_name text)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare po phase1.agent_payouts; v_prev phase1.agent_payout_transfers; v_attempt int; v_ref text;
begin
  select * into po from phase1.agent_payouts where id = p_payout for update;
  if po.id is null then raise exception 'payout_not_found'; end if;
  if po.status::text not in ('requested', 'approved') then raise exception 'payout_not_open: this withdrawal is %', po.status; end if;
  if po.ps_state in ('sending', 'pending', 'otp', 'success') then raise exception 'already_with_paystack: %', po.ps_state; end if;
  if p_auto and po.ps_state is not null then raise exception 'auto_once: auto-pay only tries a withdrawal once'; end if;
  if po.momo_network is null or po.momo_network not in ('mtn', 'telecel', 'at') then raise exception 'network_missing'; end if;
  if coalesce(po.net, 0) <= 0 then raise exception 'nothing_to_send'; end if;
  select * into v_prev from phase1.agent_payout_transfers where payout_id = po.id order by attempt desc limit 1;
  if v_prev.id is not null and v_prev.state not in ('failed', 'reversed') then raise exception 'previous_attempt_open: %', v_prev.state; end if;
  v_attempt := coalesce(v_prev.attempt, 0) + 1;
  v_ref := 'dypo_' || replace(po.id::text, '-', '') || case when v_attempt > 1 then '_' || v_attempt else '' end;
  insert into phase1.agent_payout_transfers (payout_id, attempt, reference, amount, momo_number, momo_network, resolved_name, auto, by_user)
  values (po.id, v_attempt, v_ref, po.net, po.momo_number, po.momo_network, p_resolved_name, coalesce(p_auto, false), p_by);
  -- Approved, so the agent can no longer cancel it while Paystack sends it.
  update phase1.agent_payouts set status = 'approved', reviewed_by = coalesce(reviewed_by, p_by), reviewed_at = coalesce(reviewed_at, now()),
    ps_state = 'sending', ps_message = null, ps_updated_at = now()
  where id = po.id;
  return jsonb_build_object('reference', v_ref, 'attempt', v_attempt, 'amount', po.net, 'number', po.momo_number, 'network', po.momo_network, 'agent_id', po.agent_id);
end $function$;

-- Auto-pay declined: wait for the owner, with the reason.
create or replace function phase1.agent_payout_paystack_hold(p_payout uuid, p_reason text)
returns boolean language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  update phase1.agent_payouts set ps_state = 'held', ps_message = left(p_reason, 300), ps_updated_at = now()
  where id = p_payout and status::text in ('requested', 'approved') and ps_state is null;
  return found;
end $function$;

-- 4. What Paystack said ---------------------------------------------------------------------------------------------
create or replace function phase1.agent_payout_paystack_result(p_reference text, p_state text, p_transfer_code text default null,
  p_recipient_code text default null, p_fee numeric default null, p_message text default null)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare t phase1.agent_payout_transfers; po phase1.agent_payouts; v_latest int; v_charge numeric; v_who text; v_settled boolean := false;
begin
  if p_state not in ('sending', 'pending', 'otp', 'success', 'failed', 'reversed') then raise exception 'bad_state'; end if;
  select * into t from phase1.agent_payout_transfers where reference = p_reference for update;
  if t.id is null then return jsonb_build_object('ok', false, 'error', 'unknown_reference'); end if;
  select * into po from phase1.agent_payouts where id = t.payout_id for update;
  select coalesce(nullif(trim(store_name), ''), slug, 'An agent') into v_who from phase1.agents where id = po.agent_id;
  -- A conclusive answer never changes, except success later reversed by Paystack.
  if t.state in ('success', 'failed', 'reversed') and not (t.state = 'success' and p_state = 'reversed') then
    return jsonb_build_object('ok', true, 'unchanged', true, 'state', t.state, 'payout_status', po.status);
  end if;
  if t.state = p_state and p_state not in ('success') then
    update phase1.agent_payout_transfers set transfer_code = coalesce(p_transfer_code, transfer_code), recipient_code = coalesce(p_recipient_code, recipient_code), updated_at = now() where id = t.id;
    return jsonb_build_object('ok', true, 'unchanged', true, 'state', t.state, 'payout_status', po.status);
  end if;
  update phase1.agent_payout_transfers set state = p_state, transfer_code = coalesce(p_transfer_code, transfer_code),
    recipient_code = coalesce(p_recipient_code, recipient_code), fee = coalesce(p_fee, fee), message = coalesce(left(p_message, 300), message), updated_at = now()
  where id = t.id;
  select max(attempt) into v_latest from phase1.agent_payout_transfers where payout_id = po.id;

  if p_state = 'success' then
    v_charge := round(coalesce(p_fee, 1.00), 2);
    if po.status::text in ('requested', 'approved') then
      update phase1.agent_payouts set status = 'paid', paid_at = now(), paid_reference = coalesce(p_transfer_code, p_reference),
        paid_from = 'paystack', paid_charge = v_charge, ps_state = 'success', ps_message = null, ps_updated_at = now(),
        reviewed_by = coalesce(reviewed_by, t.by_user), reviewed_at = coalesce(reviewed_at, now())
      where id = po.id;
      perform phase1.finance_post('agent_payout', po.id::text, now(), po.amount,
        jsonb_build_array(jsonb_build_object('account', 'owed_to_agents', 'amount', po.amount),
          jsonb_build_object('account', 'paystack_balance', 'amount', -(po.net + v_charge)),
          jsonb_build_object('account', 'paystack_payout_fees', 'amount', v_charge),
          jsonb_build_object('account', 'agent_payout_fees', 'amount', -po.fee)),
        'auto', null, 'Agent payout to ' || po.momo_number || ' from Paystack balance (' || coalesce(p_transfer_code, p_reference) || ')',
        jsonb_build_object('agent_id', po.agent_id, 'fee', po.fee, 'paid_from', 'paystack', 'paystack_charge', v_charge,
          'reference', p_reference, 'transfer_code', p_transfer_code, 'auto', t.auto), t.by_user);
      v_settled := true;
      if t.auto then
        perform phase1.payout_owner_alert('payout_paystack_paid:' || po.id, 'Agent paid by Paystack',
          'Sent GH₵' || trim(to_char(po.net, 'FM999999990.00')) || ' to ' || v_who || ' · ' || po.momo_number || coalesce(' (' || t.resolved_name || ')', '') || '.');
      end if;
    else
      perform phase1.payout_owner_alert('payout_paystack_odd:' || t.reference, 'Check a Paystack payout',
        'Paystack paid GH₵' || trim(to_char(t.amount, 'FM999999990.00')) || ' to ' || t.momo_number || ' (' || v_who || '), but that withdrawal was already ' || po.status || '. Check it.');
    end if;
  elsif p_state in ('failed', 'reversed') and t.state = 'success' then
    -- Paystack reversed money that was already marked paid: the books are left for the owner to decide.
    update phase1.agent_payouts set ps_state = 'reversed', ps_message = left(coalesce(p_message, 'Reversed by Paystack after it was paid'), 300), ps_updated_at = now() where id = po.id;
    perform phase1.payout_owner_alert('payout_paystack_reversed_paid:' || t.reference, 'Paystack reversed a paid payout',
      'GH₵' || trim(to_char(t.amount, 'FM999999990.00')) || ' to ' || t.momo_number || ' (' || v_who || ') came back to the Paystack balance after it was marked paid. Check with the agent before paying again.');
  elsif t.attempt = v_latest and po.status::text in ('requested', 'approved') then
    update phase1.agent_payouts set ps_state = p_state, ps_message = left(p_message, 300), ps_updated_at = now() where id = po.id;
    if p_state in ('failed', 'reversed') then
      perform phase1.payout_owner_alert('payout_paystack_failed:' || t.reference, 'Paystack payout failed',
        'Paystack could not pay GH₵' || trim(to_char(t.amount, 'FM999999990.00')) || ' to ' || v_who || ' · ' || t.momo_number || coalesce(': ' || left(p_message, 120), '') || '. It is back on Waiting.');
    elsif p_state = 'otp' then
      perform phase1.payout_owner_alert('payout_paystack_otp:' || t.reference, 'Paystack is asking for an OTP',
        'Paystack held GH₵' || trim(to_char(t.amount, 'FM999999990.00')) || ' to ' || v_who || ' for an OTP. Turn off "Confirm transfers before sending" in Paystack.');
    end if;
  end if;
  return jsonb_build_object('ok', true, 'state', p_state, 'settled', v_settled, 'payout_id', po.id, 'agent_id', po.agent_id);
end $function$;

-- 5. Owner switches and top-ups --------------------------------------------------------------------------------------
create or replace function phase1.admin_set_payout_paystack(p_auto boolean)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_old jsonb; v_new jsonb;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'not_allowed'; end if;
  select value into v_old from phase1.site_settings where key = 'agent_payout_paystack';
  v_new := coalesce(v_old, '{"max_auto": 200, "low_balance": 100}'::jsonb) || jsonb_build_object('auto', coalesce(p_auto, false));
  -- Auto-pay only picks up requests made after it was switched on, never the ones already waiting.
  if coalesce(p_auto, false) and not coalesce((v_old->>'auto')::boolean, false) then v_new := v_new || jsonb_build_object('auto_since', now()); end if;
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('agent_payout_paystack', v_new, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value)
  values (auth.uid(), 'agent_payout_paystack_auto', 'site_settings', v_old, v_new);
  return v_new;
end $function$;

-- Money put into the Paystack balance (from the bank, bank 2, or new money from outside).
create or replace function phase1.finance_paystack_topup(p_amount numeric, p_from text, p_occurred_at timestamptz default now(), p_note text default null)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_label text;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'not_allowed'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'invalid_amount'; end if;
  if p_from not in ('bank', 'bank2', 'outside_funding') then raise exception 'invalid_source'; end if;
  v_label := case p_from when 'bank' then 'the bank' when 'bank2' then 'bank 2' else 'outside money' end;
  return phase1.finance_post('paystack_topup', 'paystack_topup:' || gen_random_uuid(), coalesce(p_occurred_at, now()), round(p_amount, 2),
    jsonb_build_array(jsonb_build_object('account', 'paystack_balance', 'amount', round(p_amount, 2)),
      jsonb_build_object('account', p_from, 'amount', -round(p_amount, 2))),
    'manual', null, 'Top-up to Paystack balance from ' || v_label || coalesce(' · ' || nullif(trim(p_note), ''), ''),
    jsonb_build_object('from', p_from), auth.uid());
end $function$;

-- 6. Guards on the existing paths -------------------------------------------------------------------------------------
-- Manual mark paid / reject wait while Paystack has it.
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('phase1.admin_settle_agent_payout(uuid,uuid,text,text,text)'::regprocedure);
  if position('paystack_in_progress' in v_def) = 0 then
    v_def := replace(v_def,
      $a$  if p_action = 'reject' and po.status in ('requested', 'approved') then$a$,
      $a$  if po.ps_state in ('sending', 'pending', 'otp') and p_action in ('paid', 'reject') then raise exception 'paystack_in_progress: Paystack is sending this withdrawal. Wait for it to finish.'; end if;
  if p_action = 'reject' and po.status in ('requested', 'approved') then$a$);
    if position('paystack_in_progress' in v_def) = 0 then raise exception 'admin_settle_agent_payout text not found'; end if;
    execute v_def;
  end if;
  -- A changed payout number does not move a withdrawal Paystack is sending.
  v_def := pg_get_functiondef('phase1.agent_payout_number_apply(uuid,text,text,text,uuid,text)'::regprocedure);
  if position('ps_state' in v_def) = 0 then
    v_def := replace(v_def,
      $a$  where agent_id = a.id and status in ('requested', 'approved');$a$,
      $a$  where agent_id = a.id and status in ('requested', 'approved') and (ps_state is null or ps_state in ('held', 'failed', 'reversed'));$a$);
    if position('ps_state' in v_def) = 0 then raise exception 'agent_payout_number_apply text not found'; end if;
    execute v_def;
  end if;
end $do$;

-- 7. Wake the sender -------------------------------------------------------------------------------------------------
create or replace function phase1.agent_payout_paystack_call(p_body jsonb)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  perform net.http_post(url := 'https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/agent-payout-paystack', body := p_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-yiego-internal-secret', (select value from phase1.internal_secrets where key = 'cron')),
    timeout_milliseconds := 45000);
end $function$;

-- New withdrawal request + auto-pay on: try it.
create or replace function phase1.agent_payout_paystack_auto_trigger()
returns trigger language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  if new.status::text = 'requested' and coalesce((select (value->>'auto')::boolean from phase1.site_settings where key = 'agent_payout_paystack'), false) then
    perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'auto', 'payoutId', new.id));
  end if;
  return new;
exception when others then return new; -- never blocks a withdrawal request
end $function$;
drop trigger if exists zz_agent_payouts_paystack_auto_trg on phase1.agent_payouts;
create trigger zz_agent_payouts_paystack_auto_trg after insert on phase1.agent_payouts for each row execute function phase1.agent_payout_paystack_auto_trigger();

-- Paystack's transfer webhook (stored by paystack-webhook in payment_events): re-check that reference with Paystack.
create or replace function phase1.paystack_transfer_event_trigger()
returns trigger language plpgsql security definer set search_path to 'phase1', 'public' as $function$
begin
  if new.provider = 'paystack' and new.event_type in ('transfer.success', 'transfer.failed', 'transfer.reversed')
     and new.provider_reference like 'dypo\_%' then
    perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'verify', 'reference', new.provider_reference));
  end if;
  return new;
exception when others then return new; -- never blocks the payment webhook
end $function$;
drop trigger if exists zz_payment_events_paystack_transfer_trg on phase1.payment_events;
create trigger zz_payment_events_paystack_transfer_trg after insert or update on phase1.payment_events for each row execute function phase1.paystack_transfer_event_trigger();

-- Service role only for the money functions.
revoke all on function phase1.agent_payout_paystack_claim(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke all on function phase1.agent_payout_paystack_hold(uuid, text) from public, anon, authenticated;
revoke all on function phase1.agent_payout_paystack_result(text, text, text, text, numeric, text) from public, anon, authenticated;
revoke all on function phase1.payout_owner_alert(text, text, text) from public, anon, authenticated;
revoke all on function phase1.agent_payout_paystack_call(jsonb) from public, anon, authenticated;
grant execute on function phase1.agent_payout_paystack_claim(uuid, uuid, boolean, text) to service_role;
grant execute on function phase1.agent_payout_paystack_hold(uuid, text) to service_role;
grant execute on function phase1.agent_payout_paystack_result(text, text, text, text, numeric, text) to service_role;
grant execute on function phase1.payout_owner_alert(text, text, text) to service_role;
revoke all on function phase1.admin_set_payout_paystack(boolean) from public, anon;
revoke all on function phase1.finance_paystack_topup(numeric, text, timestamptz, text) from public, anon;
grant execute on function phase1.admin_set_payout_paystack(boolean) to authenticated;
grant execute on function phase1.finance_paystack_topup(numeric, text, timestamptz, text) to authenticated;

-- 8. Every 5 minutes: re-check anything Paystack has not answered, and pick up auto-pay requests a wake-up missed.
select cron.unschedule('agent-payout-paystack-sweep') where exists (select 1 from cron.job where jobname = 'agent-payout-paystack-sweep');
select cron.schedule('agent-payout-paystack-sweep', '*/5 * * * *', $c$select phase1.agent_payout_paystack_call('{"action": "sweep"}'::jsonb)$c$);
